// Send / Edit against the real Neon DB with a stand-in sender (no Resend call). Deletes only its own batches.
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBatch } from "@/lib/batches";
import { getSql } from "@/lib/db";
import { editDraft, resendSender, sendAll, sendDraft, SendError, type Sender } from "@/lib/send";
import { batchView } from "@/lib/view";
import { parseWorkbook } from "@/lib/workbook";
import { handleReply } from "@/lib/workflow";
import { BAD, GOOD, TEMPLATE_CREATOR, TEMPLATE_INVITE, buildWorkbook, creators, invites, withInvite } from "./fixtures";

const created: string[] = [];
const outbox: { to: string; subject: string; text: string; idempotencyKey: string }[] = [];
const okSender: Sender = async (m) => {
  await new Promise((r) => setTimeout(r, 300)); // slow enough that a double click overlaps
  outbox.push(m);
};
const failingSender: Sender = async () => {
  throw new SendError("Resend refused the email: test failure");
};

async function newBatch(file?: Uint8Array) {
  const res = await createBatch(await parseWorkbook(file ?? (await GOOD[0].build()), "x.xlsx"), "vitest-send.xlsx");
  created.push(res.batchId);
  return res.batchId;
}
const offerOf = async (b: string) => (await batchView(b))!.drafts.find((d) => d.kind === "offer")!;

describe.skipIf(!process.env.DATABASE_URL)("sending (real database, stand-in sender)", { timeout: 60000 }, () => {
  const savedTest = process.env.TEST_EMAIL;
  beforeAll(() => {
    process.env.TEST_EMAIL = "test-inbox@example.com";
  });
  afterAll(async () => {
    process.env.TEST_EMAIL = savedTest;
    if (created.length) await getSql()`DELETE FROM batches WHERE id = ANY(${created}::uuid[])`;
  });

  it("Send delivers to TEST_EMAIL only, and says where it would have gone", async () => {
    const b = await newBatch();
    const d = await offerOf(b);
    expect(d.state).toBe("Draft");
    const r = await sendDraft(d.id, okSender);
    expect(r).toMatchObject({ ok: true, state: "Sent", message: "Delivered to test inbox, would go to riya.kapoor@example.com." });
    const last = outbox.at(-1)!;
    expect(last.to).toBe("test-inbox@example.com");
    expect(last.subject).toBe("[INV-001] Collaboration offer");
    const after = await offerOf(b);
    expect(after).toMatchObject({ state: "Sent", to: "riya.kapoor@example.com", delivery_note: "Delivered to test inbox, would go to riya.kapoor@example.com" });
  });

  it("double click: two Sends at the same time deliver ONE email", async () => {
    const b = await newBatch();
    const d = await offerOf(b);
    const before = outbox.length;
    const results = await Promise.all([sendDraft(d.id, okSender), sendDraft(d.id, okSender), sendDraft(d.id, okSender)]);
    expect(outbox.length - before).toBe(1);
    // Exactly one click delivered; the others were told "already being sent" or "already sent".
    expect(results.filter((r) => r.message.startsWith("Delivered"))).toHaveLength(1);
    expect(results.filter((r) => /already/i.test(r.message))).toHaveLength(2);
    await sendDraft(d.id, okSender); // a later click after it is sent
    expect(outbox.length - before).toBe(1);
  });

  it("a failed send keeps the draft visible as Failed, then Retry works", async () => {
    const b = await newBatch();
    const d = await offerOf(b);
    const r = await sendDraft(d.id, failingSender);
    expect(r).toMatchObject({ ok: false, state: "Failed" });
    expect(r.message).toMatch(/test failure.*retry/);
    const failed = await offerOf(b);
    expect(failed).toMatchObject({ state: "Failed", last_error: "Resend refused the email: test failure" });
    expect(failed.body).toContain("Glow Serum Launch");
    expect((await sendDraft(d.id, okSender)).state).toBe("Sent");
  });

  it("missing TEST_EMAIL or Resend key → Failed with a clear reason, no crash", async () => {
    const b = await newBatch();
    const d = await offerOf(b);
    process.env.TEST_EMAIL = "";
    const r = await sendDraft(d.id, okSender);
    process.env.TEST_EMAIL = "test-inbox@example.com";
    expect(r).toMatchObject({ ok: false, state: "Failed" });
    expect(r.message).toMatch(/TEST_EMAIL is not configured/);

    const savedKey = process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_KEY;
    const r2 = await sendDraft(d.id, resendSender);
    if (savedKey !== undefined) process.env.RESEND_API_KEY = savedKey;
    expect(r2.message).toMatch(/RESEND_API_KEY is missing/);
  });

  it("Edit saves the text, and the edited text is exactly what is sent; sent emails can't be edited", async () => {
    const b = await newBatch();
    const d = await offerOf(b);
    const newBody = d.body + "\n\nPS: we loved your last skincare reel!";
    expect((await editDraft(d.id, newBody)).ok).toBe(true);
    expect((await editDraft(d.id, "   ")).ok).toBe(false);
    await sendDraft(d.id, okSender);
    expect(outbox.at(-1)!.text).toBe(newBody);
    expect((await editDraft(d.id, "changed after send")).ok).toBe(false);
  });

  it("Send refuses a creator who asked not to be emailed again", async () => {
    const file = await buildWorkbook([creators(TEMPLATE_CREATOR), invites(TEMPLATE_INVITE, withInvite({ 0: "INV-002" }))]);
    const b = await newBatch(file);
    await handleReply(b, "INV-001", "Please stop emailing me", "manual", async () => ({ intent: "unsubscribe", fee_text: null, wants_exclusivity_or_ad_rights: false }));
    const view = (await batchView(b))!;
    const before = outbox.length;
    for (const d of view.drafts.filter((x) => x.kind === "offer")) {
      expect(d.blocked_reason).toMatch(/asked not to be emailed again/);
      const r = await sendDraft(d.id, okSender);
      expect(r.ok).toBe(false);
      expect(r.message).toMatch(/asked not to be emailed again/);
    }
    expect(outbox.length).toBe(before);
    // The summary to the manager is still allowed.
    const summary = view.drafts.find((x) => x.kind === "summary")!;
    expect(summary.blocked_reason).toBeNull();
    expect((await sendDraft(summary.id, okSender)).state).toBe("Sent");
  });

  it("Send all sends every allowed draft once; running it again sends nothing new", async () => {
    const file = await buildWorkbook([creators(TEMPLATE_CREATOR), invites(TEMPLATE_INVITE, withInvite({ 0: "INV-002" }))]);
    const b = await newBatch(file);
    const before = outbox.length;
    expect(await sendAll(b, okSender)).toMatchObject({ sent: 2, failed: 0 });
    expect(await sendAll(b, okSender)).toMatchObject({ sent: 0 });
    expect(outbox.length - before).toBe(2);
  });

  it("the summary draft appears in the view once everything is settled", async () => {
    const b = await newBatch();
    expect((await batchView(b))!.summary).toBeNull();
    await handleReply(b, "INV-001", "yes for 12k", "manual", async () => ({ intent: "counter", fee_text: "12k", wants_exclusivity_or_ad_rights: false }));
    const v = (await batchView(b))!;
    expect(v.summary).toMatchObject({ subject: "Creator outreach summary", body: "INV-001 | CONFIRMED | 12000", to: "manager@example.com", state: "Draft" });
    expect(v.statuses[0]).toMatchObject({ status: "CONFIRMED", status_text: "Confirmed at Rs 12,000." });
  });

  it("bad file view: ok=false, errors listed, no statuses, no drafts", async () => {
    const bad = BAD.find((f) => f.file === "bad-max-below-standard.xlsx")!;
    const b = await newBatch(await bad.build());
    const v = (await batchView(b))!;
    expect(v.ok).toBe(false);
    expect(v.errors[0]).toMatchObject({ sheet: "Creators", row: 2 });
    expect(v.statuses).toHaveLength(0);
    expect(v.drafts).toHaveLength(0);
  });

  it("unknown or malformed email id → clear message, no crash", async () => {
    expect(await sendDraft("not-a-uuid", okSender)).toMatchObject({ ok: false, message: "Email not found." });
    expect(await sendDraft("00000000-0000-0000-0000-000000000000", okSender)).toMatchObject({ ok: false, message: "Email not found." });
    expect((await editDraft("nope", "x")).ok).toBe(false);
  });
});
