// Step 5: end-to-end scenarios through the full check (send → read reply → decide → send response), with a fake Gmail.
// OpenAI is replaced by a stand-in that only accepts the EXACT stripped reply text (so leftover quoted text fails the test).
import "dotenv/config";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { runCheck } from "@/lib/automation";
import { createBatch } from "@/lib/batches";
import type { Classifier, RawClassification } from "@/lib/classify";
import { getSql } from "@/lib/db";
import { setPaused } from "@/lib/settings";
import { batchView } from "@/lib/view";
import { parseWorkbook } from "@/lib/workbook";
import { FakeGmail, factoryFor } from "./fake-gmail";
import { buildWorkbook, creators, invites, TEMPLATE_INVITE, withCreator } from "./fixtures";

const created: string[] = [];
const MIN = 60000;
const later = (m: number) => new Date(Date.now() + m * MIN);
const L = (intent: RawClassification["intent"], fee_text: string | null = null, wants = false): RawClassification => ({ intent, fee_text, wants_exclusivity_or_ad_rights: wants });
const QUOTE = "\n\nOn Mon, 1 Dec 2026 at 10:00, Glowleaf Skincare <outreach.app@example.com> wrote:\n> We would love to work with you.\n> Fee: Rs 10,000\n> Please reply";

// What a reader (OpenAI) would say for each exact reply text. Anything else → error (nothing guessed).
const LABELS: Record<string, RawClassification> = {
  "I'd do it for 12k": L("counter", "12k"),
  "20k, my audience is huge": L("counter", "20k"),
  "Still 20k. Final.": L("counter", "20k"),
  "18k please": L("counter", "18k"),
  "Ok, 14k works.": L("agree", "14k"),
  "I want 3 months exclusivity.": L("exclusivity"),
  "Yes, but I want exclusivity": L("agree", null, true),
  "hmm maybe, depends": L("unclear"),
  "not sure tbh": L("unclear"),
  "Please don't email me again.": L("unsubscribe"),
  "Sorry for the delay - yes, I'm in!": L("agree"),
  "Yes, 12k works for me.": L("agree", "12k"),
};
function reader(): Classifier & { seen: string[] } {
  const seen: string[] = [];
  const fn = (async (text: string) => {
    seen.push(text);
    const l = LABELS[text];
    if (!l) throw new Error(`unexpected text: ${JSON.stringify(text)}`);
    return l;
  }) as Classifier & { seen: string[] };
  fn.seen = seen;
  return fn;
}

type Ctx = { g: FakeGmail; b: string; email: string; who: string; thread: string; c: ReturnType<typeof reader>; check: (minutesLater?: number) => Promise<unknown> };
async function start(): Promise<Ctx> {
  const email = `creator.${Math.random().toString(36).slice(2, 8)}@example.com`;
  process.env.TEST_ALLOWLIST = `${email}, manager@example.com`;
  const file = await buildWorkbook([creators(withCreator({ 2: email })), invites(TEMPLATE_INVITE)]);
  const res = await createBatch(await parseWorkbook(file, "x.xlsx"), "vitest-scenarios.xlsx");
  created.push(res.batchId);
  const g = new FakeGmail();
  const c = reader();
  const check = (m = 0) => runCheck({ getGmail: factoryFor(g), classifier: c, batchId: res.batchId, now: later(m) });
  await check();
  return { g, b: res.batchId, email, who: `Riya Kapoor <${email}>`, thread: g.sent[0].threadId, c, check };
}
const st = async (x: Ctx) => (await batchView(x.b))!.statuses[0];
const subjects = (x: Ctx) => x.g.sent.map((s) => s.subject);
const toCreator = (x: Ctx) => x.g.sentTo(x.email);

describe.skipIf(!process.env.DATABASE_URL)("step 5: end-to-end scenarios with a fake Gmail", { timeout: 180000 }, () => {
  const saved = process.env.TEST_ALLOWLIST;
  beforeAll(async () => {
    await setPaused(false);
    await getSql()`UPDATE app_state SET lock_until = NULL WHERE id = 1`;
  });
  afterEach(async () => {
    await setPaused(false);
    await getSql()`UPDATE app_state SET lock_until = NULL WHERE id = 1`;
  });
  afterAll(async () => {
    process.env.TEST_ALLOWLIST = saved;
    if (created.length) await getSql()`DELETE FROM batches WHERE id = ANY(${created}::uuid[])`;
  });

  it("offer: subject starts with [INV-001], sent to the creator's real address, standard fee", async () => {
    const x = await start();
    expect(x.g.sent).toHaveLength(1);
    expect(x.g.sent[0]).toMatchObject({ to: x.email, subject: "[INV-001] Collaboration offer" });
    expect(x.g.sent[0].text).toMatch(/Fee: Rs 10,000/);
  });

  it("quoted text: only the new words are read; '12k' → CONFIRMED 12,000 and the confirmation is sent", async () => {
    const x = await start();
    x.g.reply(x.thread, x.who, "Yes, 12k works for me." + QUOTE);
    await x.check();
    expect(x.c.seen).toEqual(["Yes, 12k works for me."]);
    expect(await st(x)).toMatchObject({ status: "CONFIRMED", agreed_fee: 12000 });
    expect(subjects(x)).toContain("[INV-001] Confirmed: Glow Serum Launch");
  });

  it('"12k" (within max) → CONFIRMED at 12,000', async () => {
    const x = await start();
    x.g.reply(x.thread, x.who, "I'd do it for 12k");
    await x.check();
    expect(await st(x)).toMatchObject({ status: "CONFIRMED", agreed_fee: 12000 });
    expect(x.g.sent.find((s) => s.subject === "[INV-001] Confirmed: Glow Serum Launch")!.text).toContain("Rs 12,000");
    expect(x.g.sent.at(-1)).toMatchObject({ subject: "Creator outreach summary", text: "INV-001 | CONFIRMED | 12000" });
  });

  it("above max → ONE revised offer at max (14,000); never above", async () => {
    const x = await start();
    x.g.reply(x.thread, x.who, "20k, my audience is huge");
    await x.check();
    expect(await st(x)).toMatchObject({ status: "AWAITING_REPLY" });
    const counter = x.g.sent.find((s) => s.subject === "[INV-001] Revised offer")!;
    expect(counter.text).toContain("Rs 14,000");
    expect(x.g.sent.map((s) => s.text).join("\n")).not.toMatch(/20,000/);
  });

  it("above max, then accepts 14k → CONFIRMED at 14,000", async () => {
    const x = await start();
    x.g.reply(x.thread, x.who, "18k please");
    await x.check();
    x.g.reply(x.thread, x.who, "Ok, 14k works.");
    await x.check();
    expect(await st(x)).toMatchObject({ status: "CONFIRMED", agreed_fee: 14000 });
  });

  it("repeated above-max → polite no, DECLINED; nothing above max is ever offered", async () => {
    const x = await start();
    x.g.reply(x.thread, x.who, "20k, my audience is huge");
    await x.check();
    x.g.reply(x.thread, x.who, "Still 20k. Final.");
    await x.check();
    expect(await st(x)).toMatchObject({ status: "DECLINED", agreed_fee: null });
    expect(subjects(x)).toEqual(expect.arrayContaining(["[INV-001] Revised offer", "[INV-001] Thank you", "Creator outreach summary"]));
    expect(x.g.sent.find((s) => s.subject === "Creator outreach summary")!.text).toBe("INV-001 | DECLINED | -");
  });

  it("exclusivity → ESCALATED; escalation sent to the manager with subject exactly 'ESCALATION [INV-001]'", async () => {
    const x = await start();
    x.g.reply(x.thread, x.who, "I want 3 months exclusivity.");
    await x.check();
    expect(await st(x)).toMatchObject({ status: "ESCALATED" });
    const esc = x.g.sent.find((s) => s.subject === "ESCALATION [INV-001]")!;
    expect(esc.to).toBe("manager@example.com");
    expect(esc.text).toContain("I want 3 months exclusivity.");
    expect(toCreator(x)).toHaveLength(1); // nothing agreed or refused to the creator
  });

  it('"yes, but I want exclusivity" → ESCALATED, not CONFIRMED', async () => {
    const x = await start();
    x.g.reply(x.thread, x.who, "Yes, but I want exclusivity");
    await x.check();
    expect(await st(x)).toMatchObject({ status: "ESCALATED", agreed_fee: null });
    expect(subjects(x)).toContain("ESCALATION [INV-001]");
  });

  it("unclear, then unclear again → ONE clarification, then DECLINED", async () => {
    const x = await start();
    x.g.reply(x.thread, x.who, "hmm maybe, depends");
    await x.check();
    expect(subjects(x).filter((s) => s === "[INV-001] Quick question about your reply")).toHaveLength(1);
    x.g.reply(x.thread, x.who, "not sure tbh");
    await x.check();
    expect(await st(x)).toMatchObject({ status: "DECLINED" });
    expect(subjects(x).filter((s) => s.includes("Quick question"))).toHaveLength(1);
  });

  it('"please don\'t email me again" → DECLINED, and never emailed again (not even a reminder)', async () => {
    const x = await start();
    x.g.reply(x.thread, x.who, "Please don't email me again.");
    await x.check();
    expect(await st(x)).toMatchObject({ status: "DECLINED" });
    await x.check(500);
    await x.check(1000);
    expect(toCreator(x)).toHaveLength(1); // only the original offer
    expect(x.g.sent.find((s) => s.subject === "Creator outreach summary")!.text).toBe("INV-001 | DECLINED | -");
  });

  it("auto-reply and bounce are ignored; the creator's real reply after them still counts", async () => {
    const x = await start();
    x.g.reply(x.thread, x.who, "I am out of office until Monday.", { "auto-submitted": "auto-replied", subject: "Automatic reply: [INV-001] Collaboration offer" });
    x.g.reply(x.thread, "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", "Delivery incomplete");
    await x.check();
    expect(x.c.seen).toHaveLength(0);
    expect(await st(x)).toMatchObject({ status: "AWAITING_REPLY", delivery_problem: expect.any(String) });
    x.g.reply(x.thread, x.who, "I'd do it for 12k");
    await x.check();
    expect(await st(x)).toMatchObject({ status: "CONFIRMED", agreed_fee: 12000 });
  });

  it("duplicates: the same message seen by thread AND by the fallback search, over several checks, is handled once", async () => {
    const x = await start();
    x.g.reply(x.thread, x.who, "hmm maybe, depends"); // subject "Re: [INV-001] …" from the creator → also matches the fallback
    await x.check();
    await x.check();
    await Promise.all([x.check(), x.check()]);
    expect(x.c.seen).toEqual(["hmm maybe, depends"]);
    expect(subjects(x).filter((s) => s.includes("Quick question"))).toHaveLength(1);
    expect(await st(x)).toMatchObject({ status: "AWAITING_REPLY" }); // still one clarification asked, not treated as a second unclear
  });

  it("two replies arrive before one check → handled in order (18k then 14k → CONFIRMED 14,000)", async () => {
    const x = await start();
    x.g.reply(x.thread, x.who, "18k please");
    x.g.reply(x.thread, x.who, "Ok, 14k works.");
    await x.check();
    expect(x.c.seen).toEqual(["18k please", "Ok, 14k works."]);
    expect(await st(x)).toMatchObject({ status: "CONFIRMED", agreed_fee: 14000 });
  });

  it("late reply after NO_RESPONSE → ignored, nothing sent to the creator, summary unchanged", async () => {
    const x = await start();
    await x.check(46); // reminder
    await x.check(46 + 61); // NO_RESPONSE + summary
    expect(await st(x)).toMatchObject({ status: "NO_RESPONSE" });
    const before = x.g.sent.length;
    x.g.reply(x.thread, x.who, "Sorry for the delay - yes, I'm in!");
    await x.check(200);
    expect(await st(x)).toMatchObject({ status: "NO_RESPONSE" });
    expect(x.g.sent.length).toBe(before);
    const ev = (await batchView(x.b))!.events.map((e) => e.message).join("\n");
    expect(ev).toMatch(/already settled as NO_RESPONSE; no change/);
  });

  it("test mode: a creator not on TEST_ALLOWLIST gets nothing; everything is Held", async () => {
    process.env.TEST_ALLOWLIST = "";
    const file = await buildWorkbook([creators(withCreator({ 2: "real.creator@mesa.example" })), invites(TEMPLATE_INVITE)]);
    const res = await createBatch(await parseWorkbook(file, "x.xlsx"), "vitest-scenarios.xlsx");
    created.push(res.batchId);
    const g = new FakeGmail();
    await runCheck({ getGmail: factoryFor(g), classifier: reader(), batchId: res.batchId });
    expect(g.sent).toHaveLength(0);
    expect((await batchView(res.batchId))!.drafts[0].state).toBe("Held");
  });

  it("a bad file sends nothing (validation untouched)", async () => {
    const g = new FakeGmail();
    const file = await buildWorkbook([creators(withCreator({ 5: 9000 })), invites(TEMPLATE_INVITE)]); // max below standard
    const res = await createBatch(await parseWorkbook(file, "bad.xlsx"), "vitest-scenarios-bad.xlsx");
    created.push(res.batchId);
    expect(res.ok).toBe(false);
    await runCheck({ getGmail: factoryFor(g), classifier: reader(), batchId: res.batchId });
    expect(g.sent).toHaveLength(0);
  });
});
