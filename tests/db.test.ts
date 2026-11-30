// Runs against the real Neon database in DATABASE_URL. Skipped when it is not set.
// Cleans up only the batches it created.
import "dotenv/config";
import { afterAll, describe, expect, it } from "vitest";
import { createBatch, ensureOfferDrafts, loadBatch } from "@/lib/batches";
import { getSql } from "@/lib/db";
import { parseWorkbook } from "@/lib/workbook";
import { BAD, GOOD } from "./fixtures";

const created: string[] = [];

describe.skipIf(!process.env.DATABASE_URL)("database: batch + offer drafts", { timeout: 30000 }, () => {
  afterAll(async () => {
    if (created.length) await getSql()`DELETE FROM batches WHERE id = ANY(${created}::uuid[])`;
  });

  it("template file → one batch, one invitation AWAITING_REPLY, one offer draft", async () => {
    const parsed = await parseWorkbook(await GOOD[0].build(), "template.xlsx");
    const res = await createBatch(parsed, "vitest-template.xlsx");
    created.push(res.batchId);
    expect(res.ok).toBe(true);

    const b = (await loadBatch(res.batchId))!;
    expect(b.batch.is_valid).toBe(true);
    expect(b.batch.mode).toBe("real");
    expect(b.invitations).toHaveLength(1);
    expect(b.invitations[0]).toMatchObject({ invite_id: "INV-001", status: "AWAITING_REPLY", offered_fee: 10000 });
    expect(b.emails).toHaveLength(1);
    expect(b.emails[0]).toMatchObject({
      kind: "offer",
      state: "draft",
      to_address: "riya.kapoor@example.com",
      subject: "[INV-001] Collaboration offer",
      invite_id: "INV-001",
    });
    expect(b.events.map((e) => e.kind)).toEqual(["file_accepted", "offer_drafted"]);
  });

  it("drafting offers again is safe: no duplicates", async () => {
    const parsed = await parseWorkbook(await GOOD[0].build(), "template.xlsx");
    const res = await createBatch(parsed, "vitest-repeat.xlsx");
    created.push(res.batchId);
    expect(await ensureOfferDrafts(res.batchId)).toBe(0);
    expect(await ensureOfferDrafts(res.batchId)).toBe(0);
    const b = (await loadBatch(res.batchId))!;
    expect(b.emails).toHaveLength(1);
  });

  it("uploading the same file twice makes two separate batches (nothing overwritten)", async () => {
    const parsed = await parseWorkbook(await GOOD[0].build(), "template.xlsx");
    const a = await createBatch(parsed, "vitest-a.xlsx");
    const b = await createBatch(parsed, "vitest-b.xlsx");
    created.push(a.batchId, b.batchId);
    expect(a.batchId).not.toBe(b.batchId);
    expect((await loadBatch(a.batchId))!.emails).toHaveLength(1);
    expect((await loadBatch(b.batchId))!.emails).toHaveLength(1);
  });

  it("bad file → batch saved as invalid with its errors, NO drafts, NO invitations", async () => {
    const bad = BAD.find((f) => f.file === "bad-unknown-creator.xlsx")!;
    const parsed = await parseWorkbook(await bad.build(), bad.file);
    const res = await createBatch(parsed, "vitest-bad.xlsx");
    created.push(res.batchId);
    expect(res.ok).toBe(false);
    const b = (await loadBatch(res.batchId))!;
    expect(b.batch.is_valid).toBe(false);
    expect(b.batch.errors[0].problem).toMatch(/no creator C999/);
    expect(b.invitations).toHaveLength(0);
    expect(b.emails).toHaveLength(0);
  });
});
