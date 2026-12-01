// Step 2: automatic sending through Gmail (fake Gmail, real database). Deletes only its own batches.
import "dotenv/config";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createBatch } from "@/lib/batches";
import { getSql } from "@/lib/db";
import { editDraft, processOutbox, sendDraft } from "@/lib/send";
import { setPaused } from "@/lib/settings";
import { runSimulation } from "@/lib/simulate";
import { batchView } from "@/lib/view";
import { parseWorkbook } from "@/lib/workbook";
import { handleReply } from "@/lib/workflow";
import { FakeGmail, factoryFor } from "./fake-gmail";
import { GOOD, TEMPLATE_CREATOR, TEMPLATE_INVITE, buildWorkbook, creators, invites, withInvite } from "./fixtures";

const created: string[] = [];
const ENV = { SEND_MODE: undefined as string | undefined, TEST_ALLOWLIST: "riya.kapoor@example.com, manager@example.com" };
const saved: Record<string, string | undefined> = {};
const label = (intent: "agree" | "counter" | "unsubscribe" | "decline", fee_text: string | null = null) => async () => ({
  intent,
  fee_text,
  wants_exclusivity_or_ad_rights: false,
});

async function newBatch(file?: Uint8Array) {
  const res = await createBatch(await parseWorkbook(file ?? (await GOOD[0].build()), "x.xlsx"), "vitest-gmail-send.xlsx");
  created.push(res.batchId);
  return res.batchId;
}
const emailsOf = async (b: string) => (await batchView(b))!.drafts;
const offerOf = async (b: string) => (await emailsOf(b)).find((d) => d.kind === "offer")!;

describe.skipIf(!process.env.DATABASE_URL)("step 2: sending through Gmail", { timeout: 90000 }, () => {
  beforeAll(async () => {
    for (const [k, v] of Object.entries(ENV)) {
      saved[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await setPaused(false);
  });
  afterEach(async () => {
    process.env.TEST_ALLOWLIST = ENV.TEST_ALLOWLIST;
    delete process.env.SEND_MODE;
    await setPaused(false); // never leave the real app paused
  });
  afterAll(async () => {
    for (const k of Object.keys(ENV)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    if (created.length) await getSql()`DELETE FROM batches WHERE id = ANY(${created}::uuid[])`;
  });

  it("test mode is the default: an address NOT on TEST_ALLOWLIST is held, never sent", async () => {
    process.env.TEST_ALLOWLIST = "someone.else@example.com";
    const g = new FakeGmail();
    const b = await newBatch();
    const r = await processOutbox(b, factoryFor(g));
    expect(r).toMatchObject({ sent: 0, held: 1 });
    expect(g.sent).toHaveLength(0);
    expect(await offerOf(b)).toMatchObject({ state: "Held" });
    const events = (await batchView(b))!.events.map((e) => e.message).join("\n");
    expect(events).toMatch(/Held: test mode is on and riya.kapoor@example.com is not on TEST_ALLOWLIST/);
    // checking again does not send and does not repeat the event
    await processOutbox(b, factoryFor(g));
    expect(g.sent).toHaveLength(0);
    expect((await batchView(b))!.events.filter((e) => e.kind === "held")).toHaveLength(1);
  });

  it("an allowlisted address is sent via Gmail to the REAL address; the thread ID is saved", async () => {
    const g = new FakeGmail();
    const b = await newBatch();
    expect(await processOutbox(b, factoryFor(g))).toMatchObject({ sent: 1 });
    expect(g.sent).toHaveLength(1);
    expect(g.sent[0]).toMatchObject({ to: "riya.kapoor@example.com", subject: "[INV-001] Collaboration offer", requestedThread: null });
    expect(g.sent[0].text).toContain("Rs 10,000");
    expect(g.sent[0].rawFrom).toBeNull(); // no sender name of our own: Gmail uses the account's own name
    expect(g.sent[0].text).toContain("Glowleaf Skincare"); // the brand stays in the sign-off
    const [row] = await getSql()`SELECT gmail_thread_id, gmail_message_id, state FROM emails WHERE batch_id = ${b} AND kind = 'offer'`;
    expect(row).toMatchObject({ state: "sent", gmail_thread_id: g.sent[0].threadId, gmail_message_id: g.sent[0].id });
    expect(await offerOf(b)).toMatchObject({ state: "Sent", delivery_note: "Sent via Gmail to riya.kapoor@example.com" });
  });

  it("checking twice, or three sends at once, sends ONE email", async () => {
    const g = new FakeGmail();
    const b = await newBatch();
    const d = await offerOf(b);
    await Promise.all([sendDraft(d.id, factoryFor(g)), sendDraft(d.id, factoryFor(g)), processOutbox(b, factoryFor(g))]);
    await processOutbox(b, factoryFor(g));
    expect(g.sent).toHaveLength(1);
  });

  it("Pause all sending: nothing goes out while paused; it all goes when un-paused", async () => {
    const g = new FakeGmail();
    const b = await newBatch();
    await setPaused(true);
    expect(await processOutbox(b, factoryFor(g))).toMatchObject({ sent: 0, message: "Sending is paused. Nothing was sent." });
    expect((await sendDraft((await offerOf(b)).id, factoryFor(g))).message).toMatch(/paused/);
    expect(g.sent).toHaveLength(0);
    expect(await offerOf(b)).toMatchObject({ state: "Draft" });
    await setPaused(false);
    expect(await processOutbox(b, factoryFor(g))).toMatchObject({ sent: 1 });
  });

  it("a failed send is retried automatically up to 3 times, then waits for a manual retry", async () => {
    const g = new FakeGmail();
    g.failSends = 5;
    const b = await newBatch();
    for (let i = 0; i < 5; i++) await processOutbox(b, factoryFor(g));
    expect(g.calls.filter((c) => c.startsWith("send"))).toHaveLength(3);
    expect(await offerOf(b)).toMatchObject({ state: "Failed", last_error: "Gmail refused the request (fake failure)." });
    g.failSends = 0;
    expect((await sendDraft((await offerOf(b)).id, factoryFor(g))).state).toBe("Sent"); // manual Retry still works
  });

  it("Gmail not connected → Failed with a clear reason, no crash", async () => {
    const b = await newBatch();
    const notConnected = async () => {
      throw new Error("Gmail is not connected yet.");
    };
    expect(await processOutbox(b, notConnected)).toMatchObject({ failed: 1 });
    expect(await offerOf(b)).toMatchObject({ state: "Failed", last_error: "Gmail is not connected yet." });
  });

  it("a creator who asked not to be emailed is never emailed again", async () => {
    const g = new FakeGmail();
    const file = await buildWorkbook([creators(TEMPLATE_CREATOR), invites(TEMPLATE_INVITE, withInvite({ 0: "INV-002" }))]);
    const b = await newBatch(file);
    await handleReply(b, "INV-001", "Please stop emailing me", "manual", label("unsubscribe"));
    await processOutbox(b, factoryFor(g));
    expect(g.sentTo("riya.kapoor@example.com")).toHaveLength(0);
    expect(g.sentTo("manager@example.com")).toHaveLength(1); // only the summary to the manager
  });

  it("a response goes into the creator's reply thread, answering their message", async () => {
    const g = new FakeGmail();
    const b = await newBatch();
    await processOutbox(b, factoryFor(g));
    const offer = g.sent[0];
    const incoming = g.reply(offer.threadId, "Riya <riya.kapoor@example.com>", "I'd do it for 12k");
    await getSql()`UPDATE invitations SET reply_thread_id = ${incoming.threadId}, last_inbound_message_id = ${incoming.headers["message-id"]} WHERE batch_id = ${b}`;
    await handleReply(b, "INV-001", "I'd do it for 12k", "manual", label("counter", "12k"));
    await processOutbox(b, factoryFor(g));
    const acceptance = g.sent.find((s) => s.subject.startsWith("[INV-001] Confirmed"))!;
    expect(acceptance).toMatchObject({ requestedThread: offer.threadId, inReplyTo: incoming.headers["message-id"] });
  });

  it("the summary is sent exactly once, to the manager, with the exact format", async () => {
    const g = new FakeGmail();
    const b = await newBatch();
    await processOutbox(b, factoryFor(g));
    await handleReply(b, "INV-001", "yes", "manual", label("agree"));
    await processOutbox(b, factoryFor(g));
    await processOutbox(b, factoryFor(g));
    const summaries = g.sent.filter((s) => s.subject === "Creator outreach summary");
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({ to: "manager@example.com", text: "INV-001 | CONFIRMED | 10000" });
    expect(g.sent.map((s) => s.subject)).toEqual(["[INV-001] Collaboration offer", "[INV-001] Confirmed: Glow Serum Launch", "Creator outreach summary"]);
  });

  it("live mode (SEND_MODE=live) sends to addresses that are not on the allowlist", async () => {
    process.env.TEST_ALLOWLIST = "";
    process.env.SEND_MODE = "live";
    const g = new FakeGmail();
    const b = await newBatch();
    expect(await processOutbox(b, factoryFor(g))).toMatchObject({ sent: 1, held: 0 });
  });

  it("held emails go out when the address is allowlisted later", async () => {
    process.env.TEST_ALLOWLIST = "";
    const g = new FakeGmail();
    const b = await newBatch();
    await processOutbox(b, factoryFor(g));
    expect(await offerOf(b)).toMatchObject({ state: "Held" });
    process.env.TEST_ALLOWLIST = ENV.TEST_ALLOWLIST;
    await processOutbox(b, factoryFor(g));
    expect(await offerOf(b)).toMatchObject({ state: "Sent" });
  });

  it("an edited email is sent with the edited text", async () => {
    const g = new FakeGmail();
    await setPaused(true);
    const b = await newBatch();
    const d = await offerOf(b);
    expect((await editDraft(d.id, d.body + "\n\nPS: loved your last reel")).ok).toBe(true);
    await setPaused(false);
    await processOutbox(b, factoryFor(g));
    expect(g.sent[0].text).toContain("PS: loved your last reel");
  });

  it("SIMULATED uploads and older (pre-automation) uploads are never sent", async () => {
    const g = new FakeGmail();
    const sim = await runSimulation();
    created.push(sim);
    const old = await newBatch();
    await getSql()`UPDATE batches SET automated = false WHERE id = ${old}`;
    await processOutbox(sim, factoryFor(g));
    await processOutbox(old, factoryFor(g));
    expect(g.sent).toHaveLength(0);
    const simEmail = (await emailsOf(sim)).find((d) => d.state !== "Sent")!;
    expect((await sendDraft(simEmail.id, factoryFor(g))).message).toMatch(/SIMULATED/);
  });
});
