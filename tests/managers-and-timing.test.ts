// F2: an upload whose invitations have DIFFERENT manager emails. F3: a late reply restarts the reply clock.
// Full check with a fake Gmail and a stand-in for OpenAI's labels. Real database; deletes only its own batches.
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
import { buildWorkbook, creators, invites, withCreator, withInvite } from "./fixtures";

const created: string[] = [];
const MIN = 60000;
const later = (m: number) => new Date(Date.now() + m * MIN);
const L = (intent: RawClassification["intent"], fee_text: string | null = null, wants = false): RawClassification => ({ intent, fee_text, wants_exclusivity_or_ad_rights: wants });
const LABELS: Record<string, RawClassification> = {
  "I want 3 months exclusivity.": L("exclusivity"),
  "I'd do it for 12k": L("counter", "12k"),
  "20k, my audience is huge": L("counter", "20k"),
};
const reader: Classifier = async (text) => {
  const l = LABELS[text];
  if (!l) throw new Error(`unexpected text: ${JSON.stringify(text)}`);
  return l;
};
const rnd = () => Math.random().toString(36).slice(2, 8);

describe.skipIf(!process.env.DATABASE_URL)("F2 two managers, F3 late reply and the clock", { timeout: 180000 }, () => {
  const saved = process.env.TEST_ALLOWLIST;
  const savedMode = process.env.SEND_MODE;
  beforeAll(async () => {
    delete process.env.SEND_MODE;
    await setPaused(false);
    await getSql()`UPDATE app_state SET lock_until = NULL WHERE id = 1`;
  });
  afterEach(async () => {
    await setPaused(false);
    await getSql()`UPDATE app_state SET lock_until = NULL WHERE id = 1`;
  });
  afterAll(async () => {
    process.env.TEST_ALLOWLIST = saved;
    if (savedMode === undefined) delete process.env.SEND_MODE;
    else process.env.SEND_MODE = savedMode;
    if (created.length) await getSql()`DELETE FROM batches WHERE id = ANY(${created}::uuid[])`;
  });

  async function twoManagerBatch(allowM2: boolean) {
    const r = rnd();
    const c1 = `creator1.${r}@example.com`,
      c2 = `creator2.${r}@example.com`,
      m1 = `manager.one.${r}@example.com`,
      m2 = `manager.two.${r}@example.com`;
    process.env.TEST_ALLOWLIST = [c1, c2, m1, ...(allowM2 ? [m2] : [])].join(", ");
    const file = await buildWorkbook([
      creators(withCreator({ 0: "C001", 2: c1 }), withCreator({ 0: "C002", 1: "Second Creator", 2: c2 })),
      invites(withInvite({ 0: "INV-001", 1: "C001", 5: m1 }), withInvite({ 0: "INV-002", 1: "C002", 5: m2 })),
    ]);
    const res = await createBatch(await parseWorkbook(file, "x.xlsx"), "vitest-two-managers.xlsx");
    created.push(res.batchId);
    const g = new FakeGmail();
    const check = (m = 0) => runCheck({ getGmail: factoryFor(g), classifier: reader, batchId: res.batchId, now: later(m) });
    await check(); // both offers out
    const t1 = g.sent.find((s) => s.to === c1)!.threadId;
    const t2 = g.sent.find((s) => s.to === c2)!.threadId;
    return { g, b: res.batchId, c1, c2, m1, m2, t1, t2, check };
  }

  it("F2: each escalation goes only to its own invitation's manager; the one summary goes to BOTH managers", async () => {
    const x = await twoManagerBatch(true);
    x.g.reply(x.t1, `One <${x.c1}>`, "I want 3 months exclusivity.");
    x.g.reply(x.t2, `Two <${x.c2}>`, "I'd do it for 12k");
    await x.check();

    const escalations = x.g.sent.filter((s) => s.subject.startsWith("ESCALATION"));
    expect(escalations).toHaveLength(1);
    expect(escalations[0]).toMatchObject({ subject: "ESCALATION [INV-001]", to: x.m1 }); // not m2
    expect(x.g.sentTo(x.m2).filter((s) => s.subject.startsWith("ESCALATION"))).toHaveLength(0);

    const summaries = x.g.sent.filter((s) => s.subject === "Creator outreach summary");
    expect(summaries).toHaveLength(1);
    expect(summaries[0].to).toBe(`${x.m1}, ${x.m2}`);
    expect(summaries[0].text).toBe("INV-001 | ESCALATED | -\nINV-002 | CONFIRMED | 12000");

    await x.check(300); // checking again never re-sends
    expect(x.g.sent.filter((s) => s.subject === "Creator outreach summary")).toHaveLength(1);
  });

  it("F2: in test mode the summary is held unless EVERY manager on it is allowlisted", async () => {
    const x = await twoManagerBatch(false); // manager two not allowlisted
    x.g.reply(x.t1, `One <${x.c1}>`, "I'd do it for 12k");
    x.g.reply(x.t2, `Two <${x.c2}>`, "I'd do it for 12k");
    await x.check();
    expect(x.g.sent.filter((s) => s.subject === "Creator outreach summary")).toHaveLength(0);
    const summary = (await batchView(x.b))!.summary!;
    expect(summary).toMatchObject({ state: "Held", to: `${x.m1}, ${x.m2}` });
  });

  it("F3: a late reply restarts the clock: offer at 0, reply at 100 min → revised offer; reminder 45 min AFTER that; NO_RESPONSE 60 min after the reminder", async () => {
    const r = rnd();
    const c = `late.${r}@example.com`;
    process.env.TEST_ALLOWLIST = `${c}, manager@example.com`;
    const file = await buildWorkbook([creators(withCreator({ 2: c })), invites(withInvite({}))]);
    const res = await createBatch(await parseWorkbook(file, "x.xlsx"), "vitest-late-reply.xlsx");
    created.push(res.batchId);
    const b = res.batchId;
    const g = new FakeGmail();
    const check = (m = 0) => runCheck({ getGmail: factoryFor(g), classifier: reader, batchId: b, now: later(m) });
    await check();
    // Pretend the offer went out 100 minutes ago and the creator answers only now (a late reply).
    await getSql()`UPDATE emails SET sent_at = now() - interval '100 minutes' WHERE batch_id = ${b} AND kind = 'offer'`;
    g.reply(g.sent[0].threadId, `Late <${c}>`, "20k, my audience is huge");
    await check(); // reply read → revised offer at max sent now; no reminder although the offer is 100 min old
    const subjects = () => g.sent.map((s) => s.subject);
    expect(subjects()).toEqual(["[INV-001] Collaboration offer", "[INV-001] Revised offer"]);

    await check(44);
    expect(subjects()).not.toContain("[INV-001] Reminder: collaboration offer"); // clock restarted at the revised offer
    await check(46);
    expect(subjects()).toContain("[INV-001] Reminder: collaboration offer");
    // The no-reply clock starts when the reminder was actually SENT (real time, just now), not at "minute 46".
    await check(59);
    expect((await batchView(b))!.statuses[0].status).toBe("AWAITING_REPLY");
    await check(61);
    expect((await batchView(b))!.statuses[0].status).toBe("NO_RESPONSE");
    // ≈ 100 + 45 + 60 = 205 minutes from the offer: past the 2-hour expectation, by design (no 2-hour rule).
    expect(g.sent.filter((s) => s.subject === "Creator outreach summary")).toHaveLength(1);
  });
});
