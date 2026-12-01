// F4: the HTTP routes themselves — the upload endpoint (JSON) and the Reply tester's live-mode lock. Real database.
// No real Gmail or OpenAI is called: test mode holds every email (empty allowlist) and the refused reply never reaches OpenAI.
import "dotenv/config";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { POST as repliesPOST } from "@/app/api/replies/route";
import { POST as sendingPOST } from "@/app/api/sending/route";
import { POST as uploadPOST } from "@/app/api/upload/route";
import { getSql } from "@/lib/db";
import { setPaused } from "@/lib/settings";
import { BAD, GOOD } from "./fixtures";

const created: string[] = [];
const saved = { SEND_MODE: process.env.SEND_MODE, TEST_ALLOWLIST: process.env.TEST_ALLOWLIST };

async function upload(body: BodyInit, headers: Record<string, string> = {}) {
  const res = await uploadPOST(new Request("http://x/api/upload", { method: "POST", body, headers }));
  const json = await res.json();
  if (json?.batch?.id) created.push(json.batch.id);
  return { status: res.status, json };
}
const form = (bytes: Uint8Array, name: string) => {
  const f = new FormData();
  f.append("file", new File([new Uint8Array(bytes)], name));
  return f;
};

describe.skipIf(!process.env.DATABASE_URL)("routes: upload endpoint and Reply tester lock", { timeout: 120000 }, () => {
  beforeAll(async () => {
    delete process.env.SEND_MODE; // test mode
    process.env.TEST_ALLOWLIST = ""; // nobody allowlisted → every email is Held, nothing reaches Gmail
    await setPaused(false);
  });
  afterEach(() => {
    delete process.env.SEND_MODE;
  });
  afterAll(async () => {
    if (saved.SEND_MODE === undefined) delete process.env.SEND_MODE;
    else process.env.SEND_MODE = saved.SEND_MODE;
    process.env.TEST_ALLOWLIST = saved.TEST_ALLOWLIST;
    if (created.length) await getSql()`DELETE FROM batches WHERE id = ANY(${created}::uuid[])`;
  });

  it("POST /api/upload with the template → 200 JSON with statuses and the offer email (held in test mode)", async () => {
    const { status, json } = await upload(form(await GOOD[0].build(), "template.xlsx"));
    expect(status).toBe(200);
    expect(json).toMatchObject({ ok: true, errors: [], batch: { file_name: "template.xlsx", valid: true } });
    expect(json.statuses).toEqual([expect.objectContaining({ invite_id: "INV-001", status: "AWAITING_REPLY" })]);
    expect(json.drafts).toEqual([
      expect.objectContaining({ kind: "offer", to: "riya.kapoor@example.com", subject: "[INV-001] Collaboration offer", state: "Held" }),
    ]);
    expect(json.automation).toMatchObject({ mode: "test" });
  });

  it("POST /api/upload with a bad file → 200 JSON, ok=false, sheet/row/problem, no statuses, no emails", async () => {
    const bad = BAD.find((f) => f.file === "bad-no-manager-email.xlsx")!;
    const { status, json } = await upload(form(await bad.build(), bad.file));
    expect(status).toBe(200);
    expect(json.ok).toBe(false);
    expect(json.errors[0]).toMatchObject({ sheet: "Invitations", row: 2, column: "manager_email" });
    expect(json.errors[0].problem).toMatch(/has no manager_email/);
    expect(json.statuses).toEqual([]);
    expect(json.drafts).toEqual([]);
  });

  it("POST /api/upload with a non-Excel file → 200 JSON with a clear File error", async () => {
    const { status, json } = await upload(form(new TextEncoder().encode("hello"), "notes.txt"));
    expect(status).toBe(200);
    expect(json.errors[0]).toMatchObject({ sheet: "File", problem: expect.stringMatching(/not an Excel file/) });
  });

  it("POST /api/upload with no file attached → 400 JSON, no crash", async () => {
    const f = new FormData();
    f.append("note", "no file here");
    const { status, json } = await upload(f);
    expect(status).toBe(400);
    expect(json.errors[0].problem).toMatch(/No file was attached/);
  });

  it("POST /api/upload with the raw file as the body (not a form) also works", async () => {
    const { status, json } = await upload(new Uint8Array(await GOOD[0].build()), { "content-type": "application/octet-stream", "x-file-name": "raw.xlsx" });
    expect(status).toBe(200);
    expect(json).toMatchObject({ ok: true, batch: { file_name: "raw.xlsx" } });
  });

  it("Pause / Resume works without any key; a bad body is refused with a clear message", async () => {
    const post = (body: unknown) => sendingPOST(new Request("http://x/api/sending", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    const paused = await post({ paused: true });
    expect(paused.status).toBe(200);
    expect(await paused.json()).toMatchObject({ ok: true, paused: true });
    const resumed = await post({ paused: false });
    expect(await resumed.json()).toMatchObject({ ok: true, paused: false });
    expect((await post({ paused: "yes" })).status).toBe(400);
  });

  it("Reply tester is REFUSED on a real upload in live mode; nothing is stored or changed", async () => {
    const { json } = await upload(form(await GOOD[0].build(), "template.xlsx"));
    const batchId = json.batch.id;
    process.env.SEND_MODE = "live";
    const res = await repliesPOST(
      new Request("http://x/api/replies", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ batchId, inviteId: "INV-001", body: "I'd do it for 12k" }) }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).message).toMatch(/only works in test mode or on SIMULATED uploads/);
    const [{ n }] = await getSql()`SELECT count(*)::int AS n FROM replies WHERE batch_id = ${batchId}`;
    expect(n).toBe(0);
    const [inv] = await getSql()`SELECT status FROM invitations WHERE batch_id = ${batchId}`;
    expect(inv.status).toBe("AWAITING_REPLY");
  });
});
