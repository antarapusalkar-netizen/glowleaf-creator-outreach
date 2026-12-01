// Step 3: reading replies (fake Gmail, real database). Deletes only its own batches.
import "dotenv/config";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createBatch } from "@/lib/batches";
import type { Classifier, RawClassification } from "@/lib/classify";
import { getSql } from "@/lib/db";
import { exactFallbackMatch, isAutoReply, isBounce, parseMessage, stripQuoted, type GmailMessage } from "@/lib/gmail";
import { readReplies } from "@/lib/inbox";
import { processOutbox } from "@/lib/send";
import { setPaused } from "@/lib/settings";
import { batchView } from "@/lib/view";
import { parseWorkbook } from "@/lib/workbook";
import { FakeGmail, factoryFor } from "./fake-gmail";
import { buildWorkbook, creators, invites, TEMPLATE_INVITE, withCreator } from "./fixtures";

// ---------------- pure helpers ----------------
describe("stripQuoted keeps only what the creator wrote", () => {
  it.each([
    ["Gmail one line", "Yes, 12k works.\n\nOn Mon, 1 Dec 2026 at 10:00, Glowleaf <a@b.com> wrote:\n> Fee: Rs 10,000\n> Please reply", "Yes, 12k works."],
    ["Gmail wrapped", "Ok for 14k\n\nOn Mon, 1 Dec 2026 at 10:00 Glowleaf Skincare <a@b.com>\nwrote:\n> Fee: Rs 10,000", "Ok for 14k"],
    ["Outlook block", "I can do 12000.\n\nFrom: Glowleaf Skincare <a@b.com>\nSent: Monday, 1 December 2026 10:00\nTo: me\nSubject: [INV-001] Collaboration offer\nFee: Rs 10,000", "I can do 12000."],
    ["Outlook original message", "No thanks.\n-----Original Message-----\nFee: Rs 10,000", "No thanks."],
    ["bare > lines", "> Fee: Rs 10,000\nSure, go ahead", "Sure, go ahead"],
    ["signature", "Happy to do it!\n-- \nRiya Kapoor\nCreator | 50k followers", "Happy to do it!"],
    ["only quoted text", "On Mon, 1 Dec 2026, Glowleaf wrote:\n> Fee: Rs 10,000", ""],
  ])("%s", (_n, input, expected) => {
    expect(stripQuoted(input)).toBe(expected);
  });
});

const msg = (headers: Record<string, string>, text = "hi"): GmailMessage => ({ id: "m", threadId: "t", labelIds: ["INBOX"], internalDate: 1, headers, text });

describe("auto-replies and bounces are recognised", () => {
  it("auto-replies", () => {
    expect(isAutoReply(msg({ "auto-submitted": "auto-replied" }))).toBe(true);
    expect(isAutoReply(msg({ "x-autoreply": "yes" }))).toBe(true);
    expect(isAutoReply(msg({ precedence: "auto_reply" }))).toBe(true);
    expect(isAutoReply(msg({ subject: "Out of Office: back Monday" }))).toBe(true);
    expect(isAutoReply(msg({ subject: "Automatic reply: [INV-001] Collaboration offer" }))).toBe(true);
    expect(isAutoReply(msg({ "auto-submitted": "no", subject: "Re: [INV-001] Collaboration offer" }))).toBe(false);
  });
  it("bounces", () => {
    expect(isBounce(msg({ from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>" }))).toBe(true);
    expect(isBounce(msg({ from: "postmaster@school.example" }))).toBe(true);
    expect(isBounce(msg({ from: "x@y.com", "content-type": "multipart/report; report-type=delivery-status" }))).toBe(true);
    expect(isBounce(msg({ from: "riya@example.com" }))).toBe(false);
  });
});

describe("fallback re-check is exact", () => {
  const m = (subject: string, from: string) => msg({ subject, from });
  it.each([
    ["Re: [INV-001] Collaboration offer", "Riya <riya.kapoor@example.com>", true],
    ["[INV-001] question", "RIYA.KAPOOR@EXAMPLE.COM", true],
    ["Re: [INV-0010] Collaboration offer", "riya.kapoor@example.com", false],
    ["Re: INV-001 Collaboration offer", "riya.kapoor@example.com", false],
    ["Re: [INV-001] Collaboration offer", "riya.kapoor@example.co", false],
    ["Re: [INV-001] Collaboration offer", "someone.else@example.com", false],
  ])("%s from %s → %s", (subject, from, ok) => {
    expect(exactFallbackMatch(m(subject, from), "INV-001", "riya.kapoor@example.com")).toBe(ok);
  });
});

describe("Gmail message format is read correctly", () => {
  const b64 = (t: string) => Buffer.from(t, "utf8").toString("base64url");
  it("prefers the plain-text part, decodes base64url, lower-cases header names", () => {
    const m = parseMessage({
      id: "1",
      threadId: "t",
      internalDate: "5",
      payload: {
        mimeType: "multipart/alternative",
        headers: [{ name: "From", value: "Riya <riya@example.com>" }, { name: "Subject", value: "Re: [INV-001] Hi" }],
        parts: [
          { mimeType: "text/plain", body: { data: b64("I'd do it for ₹12,000") } },
          { mimeType: "text/html", body: { data: b64("<p>ignored</p>") } },
        ],
      },
    });
    expect(m).toMatchObject({ internalDate: 5, text: "I'd do it for ₹12,000" });
    expect(m.headers["from"]).toBe("Riya <riya@example.com>");
  });
  it("falls back to HTML without the quoted blockquote", () => {
    const m = parseMessage({ id: "1", threadId: "t", payload: { mimeType: "text/html", body: { data: b64("<div>Yes 12k</div><blockquote>Fee: Rs 10,000</blockquote>") } } });
    expect(m.text.trim()).toBe("Yes 12k");
  });
});

// ---------------- with the database ----------------
const created: string[] = [];
let CREATOR = ""; // a unique creator address per test, so tests can never pick up each other's mail
let CREATOR_EMAIL = "";
const lbl = (intent: RawClassification["intent"], fee_text: string | null = null, wants = false): RawClassification => ({
  intent,
  fee_text,
  wants_exclusivity_or_ad_rights: wants,
});
/** Labels keyed by the EXACT stripped text: if quoted text slipped through, the classifier throws and the test fails. */
function classifierFor(map: Record<string, RawClassification>): Classifier & { seen: string[] } {
  const seen: string[] = [];
  const fn = (async (text: string) => {
    seen.push(text);
    const l = map[text];
    if (!l) throw new Error(`unexpected text given to classifier: ${JSON.stringify(text)}`);
    return l;
  }) as Classifier & { seen: string[] };
  fn.seen = seen;
  return fn;
}

async function sentBatch(g: FakeGmail) {
  CREATOR_EMAIL = `riya.${Math.random().toString(36).slice(2, 8)}@example.com`;
  CREATOR = `Riya Kapoor <${CREATOR_EMAIL}>`;
  process.env.TEST_ALLOWLIST = `${CREATOR_EMAIL}, manager@example.com`;
  const file = await buildWorkbook([creators(withCreator({ 2: CREATOR_EMAIL })), invites(TEMPLATE_INVITE)]);
  const res = await createBatch(await parseWorkbook(file, "x.xlsx"), "vitest-inbox.xlsx");
  created.push(res.batchId);
  await processOutbox(res.batchId, factoryFor(g));
  return { b: res.batchId, offer: g.sent[g.sent.length - 1] };
}
const inv = async (b: string) => (await batchView(b))!.statuses[0];

describe.skipIf(!process.env.DATABASE_URL)("step 3: reading replies", { timeout: 120000 }, () => {
  const saved = process.env.TEST_ALLOWLIST;
  beforeAll(async () => {
    process.env.TEST_ALLOWLIST = "riya.kapoor@example.com, manager@example.com";
    await setPaused(false);
  });
  afterEach(async () => setPaused(false));
  afterAll(async () => {
    process.env.TEST_ALLOWLIST = saved;
    if (created.length) await getSql()`DELETE FROM batches WHERE id = ANY(${created}::uuid[])`;
  });

  it("a reply with quoted text: only the new text is classified; the response is sent in the same conversation", async () => {
    const g = new FakeGmail();
    const { b, offer } = await sentBatch(g);
    g.reply(offer.threadId, CREATOR, "Yes, 12k works for me.\n\nOn Mon, 1 Dec 2026 at 10:00, Glowleaf Skincare <x@y.com> wrote:\n> Fee: Rs 10,000\n> Please reply");
    const c = classifierFor({ "Yes, 12k works for me.": lbl("agree", "12k") });
    expect(await readReplies(g, c, { batchId: b })).toMatchObject({ replies: 1 });
    expect(c.seen).toEqual(["Yes, 12k works for me."]);
    expect(await inv(b)).toMatchObject({ status: "CONFIRMED", agreed_fee: 12000 });
    await processOutbox(b, factoryFor(g));
    const confirm = g.sent.find((s) => s.subject === "[INV-001] Confirmed: Glow Serum Launch")!;
    expect(confirm).toMatchObject({ to: CREATOR_EMAIL, requestedThread: offer.threadId });
    expect(confirm.inReplyTo).toMatch(/@creator.example>$/);
  });

  it("each Gmail message is processed once, even if two checks run at the same time", async () => {
    const g = new FakeGmail();
    const { b, offer } = await sentBatch(g);
    g.reply(offer.threadId, CREATOR, "hmm not sure");
    const c = classifierFor({ "hmm not sure": lbl("unclear") });
    await Promise.all([readReplies(g, c, { batchId: b }), readReplies(g, c, { batchId: b })]);
    await readReplies(g, c, { batchId: b });
    expect(c.seen).toHaveLength(1);
    const [{ n }] = await getSql()`SELECT count(*)::int AS n FROM replies WHERE batch_id = ${b} AND source = 'email'`;
    expect(n).toBe(1);
    expect(await inv(b)).toMatchObject({ status: "AWAITING_REPLY" }); // one clarification, not two "unclear"s
  });

  it("my own sent messages, auto-replies and bounces are ignored (status unchanged)", async () => {
    const g = new FakeGmail();
    const { b, offer } = await sentBatch(g);
    g.reply(offer.threadId, CREATOR, "I'm away until Monday.", { "auto-submitted": "auto-replied", subject: "Automatic reply: [INV-001] Collaboration offer" });
    g.reply(offer.threadId, "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", "Address not found");
    const c = classifierFor({});
    expect(await readReplies(g, c, { batchId: b })).toMatchObject({ replies: 0, ignored: 2 });
    expect(c.seen).toHaveLength(0);
    const v = (await batchView(b))!;
    expect(v.statuses[0]).toMatchObject({ status: "AWAITING_REPLY", delivery_problem: expect.stringMatching(/bounce/) });
    const ev = v.events.map((e) => e.message).join("\n");
    expect(ev).toMatch(/Automatic reply .* ignored/);
    expect(ev).toMatch(/Delivery problem/);
  });

  it("someone else writing in the conversation is shown as Unmatched, not acted on", async () => {
    const g = new FakeGmail();
    const { b, offer } = await sentBatch(g);
    g.reply(offer.threadId, "Riya's Agent <agent@talent.example>", "Riya will do it for 30k.");
    const c = classifierFor({});
    expect(await readReplies(g, c, { batchId: b })).toMatchObject({ unmatched: 1, replies: 0 });
    const v = (await batchView(b))!;
    expect(v.unmatched).toEqual([expect.objectContaining({ invite_id: "INV-001", from: "agent@talent.example", snippet: "Riya will do it for 30k." })]);
    expect(v.statuses[0].status).toBe("AWAITING_REPLY");
  });

  it("fallback: a NEW email with the exact [INV-xxx] from the creator's exact address is processed; near misses are not opened", async () => {
    const g = new FakeGmail();
    const { b } = await sentBatch(g);
    const near1 = g.newEmail(CREATOR, "INV-001 question (no brackets)", "ignore me");
    const near2 = g.newEmail(CREATOR, "[INV-0010] other campaign", "ignore me too");
    const exact = g.newEmail(CREATOR, "[INV-001] about the offer", "Yes, happy to go ahead.");
    const c = classifierFor({ "Yes, happy to go ahead.": lbl("agree") });
    expect(await readReplies(g, c, { batchId: b })).toMatchObject({ replies: 1 });
    expect(await inv(b)).toMatchObject({ status: "CONFIRMED", agreed_fee: 10000 });
    // near misses: only their headers were read (metadata), never their text
    expect(g.calls).toContain(`getMessage ${near1.id} metadata`);
    expect(g.calls).toContain(`getMessage ${near2.id} metadata`);
    expect(g.calls).not.toContain(`getMessage ${near1.id} full`);
    expect(g.calls).not.toContain(`getMessage ${near2.id} full`);
    expect(g.calls).toContain(`getMessage ${exact.id} full`);
  });

  it("same sheet uploaded twice: the narrow fallback only acts for the NEWEST upload", async () => {
    const g = new FakeGmail();
    const first = await sentBatch(g);
    // second upload, same creator + same invite ID
    const file = await buildWorkbook([creators(withCreator({ 2: CREATOR_EMAIL })), invites(TEMPLATE_INVITE)]);
    const second = await createBatch(await parseWorkbook(file, "x.xlsx"), "vitest-inbox-2.xlsx");
    created.push(second.batchId);
    await processOutbox(second.batchId, factoryFor(g));
    g.newEmail(CREATOR, "[INV-001] question", "Yes, happy to go ahead.");
    const c = classifierFor({ "Yes, happy to go ahead.": lbl("agree") });
    await readReplies(g, c, { batchId: first.b });
    expect(c.seen).toHaveLength(0); // older upload does not take it
    await readReplies(g, c, { batchId: second.batchId });
    expect(c.seen).toHaveLength(1);
    expect((await batchView(second.batchId))!.statuses[0].status).toBe("CONFIRMED");
    expect((await batchView(first.b))!.statuses[0].status).toBe("AWAITING_REPLY");
  });

  it("never lists or browses the inbox: only its own threads and the exact narrow search", async () => {
    const g = new FakeGmail();
    const { b, offer } = await sentBatch(g);
    g.newEmail("stranger@example.com", "Totally unrelated", "private stuff");
    await readReplies(g, classifierFor({}), { batchId: b });
    for (const c of g.calls) {
      expect(c).toMatch(/^(send |getThread |getMessage |search subject:"\[INV-\d+\]" from:\S+@\S+ newer_than:14d$)/);
    }
    expect(g.calls).toContain(`getThread ${offer.threadId}`);
    expect(g.calls.some((c) => c.includes("stranger"))).toBe(false);
    const [{ n }] = await getSql()`SELECT count(*)::int AS n FROM gmail_messages WHERE batch_id = ${b} AND from_address = 'stranger@example.com'`;
    expect(n).toBe(0);
  });

  it("if OpenAI fails, nothing is guessed; the next check retries the same reply", async () => {
    const g = new FakeGmail();
    const { b, offer } = await sentBatch(g);
    g.reply(offer.threadId, CREATOR, "Sounds good, go ahead");
    const failing = (async () => {
      throw new Error("OpenAI down");
    }) as Classifier;
    await readReplies(g, failing, { batchId: b });
    expect(await inv(b)).toMatchObject({ status: "AWAITING_REPLY" });
    await readReplies(g, classifierFor({ "Sounds good, go ahead": lbl("agree") }), { batchId: b });
    expect(await inv(b)).toMatchObject({ status: "CONFIRMED" });
  });
});
