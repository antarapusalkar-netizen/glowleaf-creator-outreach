// Step 4: the check (timer), the two adjustable waits, the lock and the timer's secret. Fake Gmail, real database.
import "dotenv/config";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { GET as cronGET } from "@/app/api/cron/tick/route";
import { runCheck, runCheckIfStale } from "@/lib/automation";
import { createBatch } from "@/lib/batches";
import { getSql } from "@/lib/db";
import { appState, setPaused } from "@/lib/settings";
import { batchView } from "@/lib/view";
import { parseWorkbook } from "@/lib/workbook";
import { setWaits } from "@/lib/workflow";
import { FakeGmail, factoryFor } from "./fake-gmail";
import { buildWorkbook, creators, invites, TEMPLATE_INVITE, withCreator } from "./fixtures";

const created: string[] = [];
const MIN = 60000;
const later = (m: number) => new Date(Date.now() + m * MIN);
const noOpenAI = async () => {
  throw new Error("no replies expected in this test");
};

async function newBatch() {
  const email = `riya.${Math.random().toString(36).slice(2, 8)}@example.com`;
  process.env.TEST_ALLOWLIST = `${email}, manager@example.com`;
  const file = await buildWorkbook([creators(withCreator({ 2: email })), invites(TEMPLATE_INVITE)]);
  const res = await createBatch(await parseWorkbook(file, "x.xlsx"), "vitest-automation.xlsx");
  created.push(res.batchId);
  return res.batchId;
}
const status = async (b: string) => (await batchView(b))!.statuses[0].status;
const unlock = () => getSql()`UPDATE app_state SET lock_until = NULL WHERE id = 1`;

describe.skipIf(!process.env.DATABASE_URL)("step 4: the check, waits, lock and timer", { timeout: 180000 }, () => {
  const savedAllow = process.env.TEST_ALLOWLIST;
  const savedCron = process.env.CRON_SECRET;
  beforeAll(async () => {
    await setPaused(false);
    await unlock();
  });
  afterEach(async () => {
    await setPaused(false);
    await unlock();
  });
  afterAll(async () => {
    process.env.TEST_ALLOWLIST = savedAllow;
    if (savedCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = savedCron;
    if (created.length) await getSql()`DELETE FROM batches WHERE id = ANY(${created}::uuid[])`;
  });

  it("new uploads start with the default waits: 45 minutes, then 60 minutes", async () => {
    const b = await newBatch();
    expect((await batchView(b))!.batch).toMatchObject({ reminder_wait_minutes: 45, no_reply_wait_minutes: 60 });
  });

  it("silence: offer sent → reminder after 45 min → NO_RESPONSE 60 min after the reminder → summary sent exactly once", async () => {
    const g = new FakeGmail();
    const b = await newBatch();
    const deps = { getGmail: factoryFor(g), classifier: noOpenAI, batchId: b };
    await runCheck(deps);
    expect(g.sent.map((s) => s.subject)).toEqual(["[INV-001] Collaboration offer"]);

    await runCheck({ ...deps, now: later(44) });
    expect(g.sent).toHaveLength(1);
    await runCheck({ ...deps, now: later(46) });
    expect(g.sent.map((s) => s.subject)).toEqual(["[INV-001] Collaboration offer", "[INV-001] Reminder: collaboration offer"]);
    expect(await status(b)).toBe("AWAITING_REPLY");

    // the no-reply clock starts when the reminder was SENT (just now), so 46 min later is too early
    await runCheck({ ...deps, now: later(46) });
    expect(await status(b)).toBe("AWAITING_REPLY");
    await runCheck({ ...deps, now: later(61) });
    expect(await status(b)).toBe("NO_RESPONSE");
    const summary = g.sent.filter((s) => s.subject === "Creator outreach summary");
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({ to: "manager@example.com", text: "INV-001 | NO_RESPONSE | -" });

    await runCheck({ ...deps, now: later(200) });
    await runCheck({ ...deps, now: later(400) });
    expect(g.sent.filter((s) => s.subject === "Creator outreach summary")).toHaveLength(1);
    expect(g.sent.filter((s) => s.subject.includes("Reminder"))).toHaveLength(1);
  });

  it("the waits are adjustable (minutes or hours) and the check uses the new values", async () => {
    const g = new FakeGmail();
    const b = await newBatch();
    expect(await setWaits(b, { reminder_wait_minutes: 120, no_reply_wait_minutes: 180 })).toMatchObject({ ok: true, reminder_wait_minutes: 120, no_reply_wait_minutes: 180 });
    expect((await setWaits(b, { reminder_wait_minutes: 0 })).ok).toBe(false);
    expect((await setWaits(b, { no_reply_wait_minutes: 1.5 })).ok).toBe(false);
    const deps = { getGmail: factoryFor(g), classifier: noOpenAI, batchId: b };
    await runCheck(deps);
    await runCheck({ ...deps, now: later(100) });
    expect(g.sent.filter((s) => s.subject.includes("Reminder"))).toHaveLength(0);
    await runCheck({ ...deps, now: later(121) });
    expect(g.sent.filter((s) => s.subject.includes("Reminder"))).toHaveLength(1);
  });

  it("only one check runs at a time", async () => {
    const g = new FakeGmail();
    const b = await newBatch();
    const deps = { getGmail: factoryFor(g), classifier: noOpenAI, batchId: b };
    const results = await Promise.all([runCheck(deps), runCheck(deps), runCheck(deps)]);
    expect(results.filter((r) => r.skipped)).toHaveLength(2);
    expect(g.sent).toHaveLength(1);
  });

  it("records 'last check' and skips a dashboard check if the last one is under a minute old", async () => {
    const g = new FakeGmail();
    const b = await newBatch();
    await runCheck({ getGmail: factoryFor(g), classifier: noOpenAI, batchId: b });
    const st = await appState();
    expect(Date.now() - new Date(st.last_check_at!).getTime()).toBeLessThan(MIN);
    expect(st.last_check_note).toMatch(/sent/);
    expect(await runCheckIfStale(60, { getGmail: factoryFor(g), batchId: b })).toMatchObject({ skipped: true });
  });

  it("Gmail not connected: reminders are still decided, nothing is sent, the error is shown", async () => {
    const g = new FakeGmail();
    const b = await newBatch();
    await runCheck({ getGmail: factoryFor(g), classifier: noOpenAI, batchId: b }); // offer sent while connected
    const broken = async () => {
      throw new Error("The Gmail connection has expired or was revoked. Please reconnect Gmail.");
    };
    const r = await runCheck({ getGmail: broken, classifier: noOpenAI, batchId: b, now: later(46) });
    expect(r.ok).toBe(false);
    expect((await appState()).last_check_error).toMatch(/reconnect Gmail/);
    const reminder = (await batchView(b))!.drafts.find((d) => d.kind === "reminder")!;
    expect(reminder.state).toBe("Draft"); // decided, waiting to be sent
    await runCheck({ getGmail: factoryFor(g), classifier: noOpenAI, batchId: b, now: later(47) });
    expect(g.sent.filter((s) => s.subject.includes("Reminder"))).toHaveLength(1);
  });

  it("Pause holds everything, including reminders and the summary", async () => {
    const g = new FakeGmail();
    const b = await newBatch();
    await setPaused(true);
    await runCheck({ getGmail: factoryFor(g), classifier: noOpenAI, batchId: b });
    expect(g.sent).toHaveLength(0);
    await setPaused(false);
    await runCheck({ getGmail: factoryFor(g), classifier: noOpenAI, batchId: b });
    expect(g.sent).toHaveLength(1);
  });

  it("the timer URL needs its own secret", async () => {
    delete process.env.CRON_SECRET;
    expect((await cronGET(new Request("http://x/api/cron/tick"))).status).toBe(500);
    process.env.CRON_SECRET = "test-cron-secret";
    expect((await cronGET(new Request("http://x/api/cron/tick"))).status).toBe(401);
    expect((await cronGET(new Request("http://x/api/cron/tick", { headers: { authorization: "Bearer wrong" } }))).status).toBe(401);
  });
});
