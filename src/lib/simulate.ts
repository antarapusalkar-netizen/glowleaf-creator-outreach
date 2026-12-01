// SIMULATION MODE (extra). Builds a separate batch marked mode='simulated' and feeds sample replies
// through the SAME core code (handleReply, runSilenceCheck, maybeDraftSummary).
// Simulated emails are never delivered: they are only marked "sent (SIMULATED)" so the flow can continue.
// Simulated batches are separate rows, so they can never mix with real ones.
import { createBatch } from "./batches";
import type { Classifier, RawClassification } from "./classify";
import { getSql } from "./db";
import type { ParseResult } from "./workbook";
import { handleReply, runSilenceCheck } from "./workflow";

// Campaign, deliverables, deadline, manager and fees come from the brief's template row.
const T = {
  campaign: "Glow Serum Launch",
  deliverables: "1 Reel and 2 Stories",
  post_deadline: "2026-12-15",
  manager_email: "manager@example.com",
  standard_fee: 10000,
  max_fee: 14000,
};

type Step = { text: string; label: RawClassification };
const lbl = (intent: RawClassification["intent"], fee_text: string | null = null, wants = false): RawClassification => ({
  intent,
  fee_text,
  wants_exclusivity_or_ad_rights: wants,
});

// One sample creator per scenario the brief asks for. Each reply carries its own label, so the
// simulation is repeatable and does not depend on OpenAI (the Reply tester uses the real classifier).
export const SCENARIOS: { name: string; rounds: Step[] }[] = [
  { name: "Agrees within max", rounds: [{ text: "Happy to do it for 12k!", label: lbl("counter", "12k") }] },
  {
    name: "Asks above max, then accepts our max",
    rounds: [
      { text: "I'd need 18k for this, my audience is huge.", label: lbl("counter", "18k") },
      { text: "OK, 14k works for me.", label: lbl("agree", "14k") },
    ],
  },
  {
    name: "Asks above max twice",
    rounds: [
      { text: "My rate is Rs 20,000.", label: lbl("counter", "Rs 20,000") },
      { text: "Still need 20k, sorry.", label: lbl("counter", "20k") },
    ],
  },
  { name: "Yes, but wants exclusivity", rounds: [{ text: "Yes, but I'd want 3 months exclusivity in skincare.", label: lbl("agree", null, true) }] },
  {
    name: "Unclear twice",
    rounds: [
      { text: "Hmm, maybe? Let me think about it.", label: lbl("unclear") },
      { text: "Not sure tbh.", label: lbl("unclear") },
    ],
  },
  { name: "Silence", rounds: [] },
];

function sampleFile(): ParseResult {
  const creators = SCENARIOS.map((_, i) => ({
    creator_id: `SIM-C0${i + 1}`,
    name: `Sample Creator ${i + 1}`,
    email: `sample.creator${i + 1}@example.com`,
    niche: "Skincare",
    standard_fee: T.standard_fee,
    max_fee: T.max_fee,
  }));
  const invitations = SCENARIOS.map((_, i) => ({
    invite_id: `INV-00${i + 1}`,
    creator_id: `SIM-C0${i + 1}`,
    campaign: T.campaign,
    deliverables: T.deliverables,
    post_deadline: T.post_deadline,
    manager_email: T.manager_email,
  }));
  return { ok: true, creators, invitations, errors: [] };
}

/** Marks every unsent creator email in a simulated batch as sent WITHOUT delivering anything. */
async function simulateSending(batchId: string) {
  const sql = getSql();
  const rows = await sql`
    UPDATE emails SET state = 'sent', sent_at = now(), delivered_to = 'SIMULATED (not delivered)'
    FROM batches b
    WHERE emails.batch_id = ${batchId} AND b.id = emails.batch_id AND b.mode = 'simulated'
      AND emails.state <> 'sent' AND emails.kind NOT IN ('escalation', 'summary')
    RETURNING emails.invite_id, emails.subject`;
  for (const r of rows) {
    await sql`INSERT INTO events (batch_id, invite_id, kind, message)
              VALUES (${batchId}, ${r.invite_id}, 'sent', ${`SIMULATED: "${r.subject}" marked as sent. No email was delivered.`})`;
  }
}

export async function runSimulation() {
  const { batchId } = await createBatch(sampleFile(), "SIMULATED sample (6 scenarios)", "simulated");
  const labels = new Map<string, RawClassification>(SCENARIOS.flatMap((s) => s.rounds.map((r) => [r.text, r.label] as const)));
  const simClassifier: Classifier = async (text) => {
    const l = labels.get(text);
    if (!l) throw new Error("Unknown simulated reply");
    return l;
  };

  await simulateSending(batchId);
  const maxRounds = Math.max(...SCENARIOS.map((s) => s.rounds.length));
  for (let round = 0; round < maxRounds; round++) {
    for (const [i, s] of SCENARIOS.entries()) {
      const step = s.rounds[round];
      if (step) await handleReply(batchId, `INV-00${i + 1}`, step.text, "simulated", simClassifier);
    }
    await simulateSending(batchId);
  }

  // Silence: pretend the wait time has passed (only the clock is simulated; the core rule decides).
  const sql = getSql();
  const [w] = await sql`SELECT reminder_wait_minutes, no_reply_wait_minutes FROM batches WHERE id = ${batchId}`;
  const later = (minutes: number) => new Date(Date.now() + (minutes + 1) * 60000);
  await runSilenceCheck(batchId, { now: later(w.reminder_wait_minutes) }); // → one reminder
  await simulateSending(batchId);
  await runSilenceCheck(batchId, { now: later(w.no_reply_wait_minutes) }); // → NO_RESPONSE, then the summary is drafted
  return batchId;
}

export async function batchMode(batchId: string): Promise<string | null> {
  const rows = await getSql()`SELECT mode FROM batches WHERE id = ${batchId}`;
  return rows[0]?.mode ?? null;
}

export async function emailBatchMode(emailId: string): Promise<string | null> {
  const rows = await getSql()`SELECT b.mode FROM emails e JOIN batches b ON b.id = e.batch_id WHERE e.id = ${emailId}`;
  return rows[0]?.mode ?? null;
}
