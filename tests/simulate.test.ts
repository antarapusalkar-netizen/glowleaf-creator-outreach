// Simulation mode against the real Neon DB. Deletes only the batches it creates.
import "dotenv/config";
import { afterAll, describe, expect, it } from "vitest";
import { getSql } from "@/lib/db";
import { batchMode, emailBatchMode, runSimulation } from "@/lib/simulate";
import { batchView } from "@/lib/view";

const created: string[] = [];

describe.skipIf(!process.env.DATABASE_URL)("simulation mode", { timeout: 120000 }, () => {
  afterAll(async () => {
    if (created.length) await getSql()`DELETE FROM batches WHERE id = ANY(${created}::uuid[])`;
  });

  it("runs every scenario to the right outcome in a separate SIMULATED batch, delivering nothing", async () => {
    const id = await runSimulation();
    created.push(id);
    expect(await batchMode(id)).toBe("simulated");
    const v = (await batchView(id))!;
    expect(v.simulated).toBe(true);

    expect(v.statuses.map((s) => [s.invite_id, s.status, s.agreed_fee])).toEqual([
      ["INV-001", "CONFIRMED", 12000], // agrees within max
      ["INV-002", "CONFIRMED", 14000], // above max → our max once → accepts
      ["INV-003", "DECLINED", null], // above max twice → polite no
      ["INV-004", "ESCALATED", null], // yes, but exclusivity
      ["INV-005", "DECLINED", null], // unclear twice
      ["INV-006", "NO_RESPONSE", null], // silence → one reminder → no response
    ]);

    const kinds = (inv: string) => v.drafts.filter((d) => d.invite_id === inv).map((d) => d.kind);
    expect(kinds("INV-002")).toEqual(expect.arrayContaining(["offer", "counter", "acceptance"]));
    expect(kinds("INV-003")).toEqual(expect.arrayContaining(["counter", "decline"]));
    expect(kinds("INV-004")).toContain("escalation");
    expect(kinds("INV-005").filter((k) => k === "clarification")).toHaveLength(1);
    expect(kinds("INV-006").filter((k) => k === "reminder")).toHaveLength(1);

    // Exactly one summary, in the exact format.
    expect(v.drafts.filter((d) => d.kind === "summary")).toHaveLength(1);
    const expected = "INV-001 | CONFIRMED | 12000\nINV-002 | CONFIRMED | 14000\nINV-003 | DECLINED | -\nINV-004 | ESCALATED | -\nINV-005 | DECLINED | -\nINV-006 | NO_RESPONSE | -";
    expect(v.summary!.body).toBe(expected);
    expect(v.results).toEqual({ ready: true, text: expected });

    // Nothing delivered: simulated "sent" emails are marked as such; manager emails stay unsendable drafts.
    const rows = await getSql()`SELECT kind, state, delivered_to FROM emails WHERE batch_id = ${id}`;
    for (const r of rows) {
      if (r.state === "sent") expect(r.delivered_to).toBe("SIMULATED (not delivered)");
    }
    for (const d of v.drafts.filter((x) => x.state !== "Sent")) expect(d.blocked_reason).toMatch(/SIMULATED/);
    expect(await emailBatchMode(v.summary!.id)).toBe("simulated");

    // Timeline shows the reasons, e.g. for INV-002.
    const t = v.timeline["INV-002"].map((e) => e.text).join("\n");
    expect(t).toMatch(/SIMULATED reply: "I'd need 18k/);
    expect(t).toMatch(/asked 18,000, above max 14,000, so came back once with 14,000/);
    expect(t).toMatch(/Drafted "\[INV-002\] Revised offer"/);
  });

  it("two simulations make two separate batches (no mixing, nothing overwritten)", async () => {
    const a = await runSimulation();
    const b = await runSimulation();
    created.push(a, b);
    expect(a).not.toBe(b);
    const [{ n }] = await getSql()`SELECT count(*)::int AS n FROM emails WHERE batch_id = ${a} AND kind = 'summary'`;
    expect(n).toBe(1);
  });
});
