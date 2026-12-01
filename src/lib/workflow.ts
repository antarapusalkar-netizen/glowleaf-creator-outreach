// Reply handling, reminders, escalations and the summary. Reads/writes Postgres only.
// Every decision comes from rules.ts; this file just loads state, applies the decision and drafts emails.
// Safe to repeat: each draft has a unique dedupe key, and each reply is claimed before processing.
import { ClassifyError, openAIClassifier, toReplyClassification, type Classifier } from "./classify";
import { getSql } from "./db";
import {
  acceptanceEmail,
  clarificationEmail,
  counterEmail,
  declineEmail,
  escalationEmail,
  reminderEmail,
  summaryEmail,
  summaryLines,
  type DraftEmail,
} from "./emails";
import { decideReply, decideSilence, isSettled, type Decision, type FinalStatus, type InvitationState, type Status } from "./rules";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const MANAGER_KINDS = ["escalation", "summary"];

async function loadInvitation(batchId: string, inviteId: string): Promise<Row | null> {
  const sql = getSql();
  const rows = await sql`
    SELECT i.*, c.name AS creator_name, c.email AS creator_email, c.standard_fee, c.max_fee
    FROM invitations i JOIN creators c ON c.batch_id = i.batch_id AND c.creator_id = i.creator_id
    WHERE i.batch_id = ${batchId} AND i.invite_id = ${inviteId}`;
  return rows[0] ?? null;
}

function toState(r: Row): InvitationState {
  return {
    status: r.status as Status,
    standard_fee: r.standard_fee,
    max_fee: r.max_fee,
    offered_fee: r.offered_fee ?? r.standard_fee,
    agreed_fee: r.agreed_fee,
    max_fee_offered: r.max_fee_offered,
    clarification_asked: r.clarification_asked,
    reminder_sent: r.reminder_sent_at !== null,
    unsubscribed: r.unsubscribed,
  };
}

function buildDraft(r: Row, email: NonNullable<Decision["email"]>, creatorWords: string): DraftEmail {
  const ctx = {
    invite_id: r.invite_id,
    creator_name: r.creator_name,
    creator_email: r.creator_email,
    campaign: r.campaign,
    deliverables: r.deliverables,
    post_deadline: r.post_deadline,
    manager_email: r.manager_email,
  };
  switch (email.kind) {
    case "acceptance":
      return acceptanceEmail(ctx, email.fee!);
    case "counter":
      return counterEmail(ctx, email.fee!);
    case "clarification":
      return clarificationEmail(ctx);
    case "decline":
      return declineEmail(ctx, r.max_fee);
    case "reminder":
      return reminderEmail(ctx, r.offered_fee ?? r.standard_fee);
    case "escalation":
      return escalationEmail(ctx, creatorWords);
    default:
      throw new Error(`Unexpected email kind ${email.kind}`);
  }
}

/** Writes the decision: invitation state, the draft (at most one per kind per invitation), and a timeline event. */
async function applyDecision(batchId: string, r: Row, d: Decision, creatorWords = "", kind = "decision") {
  const sql = getSql();
  const n = d.next;
  const settled = isSettled(n.status);
  const queries = [
    sql`UPDATE invitations SET
          status = ${n.status}, agreed_fee = ${n.agreed_fee}, offered_fee = ${n.offered_fee},
          max_fee_offered = ${n.max_fee_offered}, clarification_asked = ${n.clarification_asked},
          unsubscribed = ${n.unsubscribed},
          reminder_sent_at = CASE WHEN ${n.reminder_sent} AND reminder_sent_at IS NULL THEN now() ELSE reminder_sent_at END,
          settled_at = CASE WHEN ${settled} AND settled_at IS NULL THEN now() ELSE settled_at END
        WHERE batch_id = ${batchId} AND invite_id = ${r.invite_id} AND status = 'AWAITING_REPLY'`,
    sql`INSERT INTO events (batch_id, invite_id, kind, message) VALUES (${batchId}, ${r.invite_id}, ${kind}, ${d.reason})`,
  ];
  if (d.email) {
    const e = buildDraft(r, d.email, creatorWords);
    queries.push(sql`
      INSERT INTO emails (batch_id, invite_id, kind, dedupe_key, to_address, subject, body)
      VALUES (${batchId}, ${r.invite_id}, ${e.kind}, ${`${e.kind}:${r.invite_id}`}, ${e.to}, ${e.subject}, ${e.body})
      ON CONFLICT (batch_id, dedupe_key) DO NOTHING`);
  }
  await sql.transaction(queries);
}

export type ReplyResult =
  | { ok: true; replyId: string; status: string; reason: string }
  | { ok: false; retryable: boolean; replyId?: string; status?: string; message: string };

/** A creator reply comes in (Reply tester or Simulation). Stored first, then processed. */
export async function handleReply(
  batchId: string,
  inviteId: string,
  body: string,
  source: "manual" | "simulated" | "email",
  classifier: Classifier = openAIClassifier,
): Promise<ReplyResult> {
  const text = (body ?? "").trim();
  if (!text) return { ok: false, retryable: false, message: "The reply is empty. Paste the creator's reply and try again." };
  const inv = await loadInvitation(batchId, inviteId);
  if (!inv) return { ok: false, retryable: false, message: `Invitation ${inviteId} was not found in this batch.` };

  const sql = getSql();
  const [reply] = await sql`
    INSERT INTO replies (batch_id, invite_id, body, source) VALUES (${batchId}, ${inviteId}, ${text}, ${source}) RETURNING id`;
  return processReply(reply.id, classifier);
}

/** Processes a stored reply. Used for the first attempt and for "Retry" after an OpenAI failure. */
export async function processReply(replyId: string, classifier: Classifier = openAIClassifier): Promise<ReplyResult> {
  const sql = getSql();
  // Claim the reply so a double click / repeated call can never process it twice.
  const [reply] = await sql`UPDATE replies SET processed_at = now(), error = NULL WHERE id = ${replyId} AND processed_at IS NULL RETURNING *`;
  if (!reply) {
    const [existing] = await sql`SELECT r.*, i.status FROM replies r JOIN invitations i USING (batch_id, invite_id) WHERE r.id = ${replyId}`;
    if (!existing) return { ok: false, retryable: false, message: "Reply not found." };
    return { ok: true, replyId, status: existing.status, reason: "This reply was already processed; nothing changed." };
  }

  const batchId: string = reply.batch_id;
  const inv = (await loadInvitation(batchId, reply.invite_id))!;
  if (isSettled(inv.status)) {
    const reason = `Reply received after ${inv.invite_id} was already settled as ${inv.status}; no change.`;
    await sql`INSERT INTO events (batch_id, invite_id, kind, message) VALUES (${batchId}, ${inv.invite_id}, 'reply_ignored', ${reason})`;
    return { ok: true, replyId, status: inv.status, reason };
  }

  let raw;
  try {
    raw = await classifier(reply.body);
  } catch (err) {
    const message = err instanceof ClassifyError ? err.message : `Unexpected error while reading the reply: ${err instanceof Error ? err.message : "unknown"}`;
    // Release the claim so Retry works. Status is NOT changed; nothing is guessed.
    await sql.transaction([
      sql`UPDATE replies SET processed_at = NULL, error = ${message} WHERE id = ${replyId}`,
      sql`INSERT INTO events (batch_id, invite_id, kind, message) VALUES (${batchId}, ${inv.invite_id}, 'classify_failed',
          ${`Could not read this reply automatically (${message}). Status unchanged: still AWAITING_REPLY. Use Retry.`})`,
    ]);
    return { ok: false, retryable: true, replyId, status: inv.status, message };
  }

  const rc = toReplyClassification(raw, reply.body);
  await sql`UPDATE replies SET classification = ${JSON.stringify({ raw, used: rc })}::jsonb WHERE id = ${replyId}`;
  const d = decideReply(toState(inv), rc);
  await applyDecision(batchId, inv, d, reply.body, "reply");
  if (d.next.unsubscribed) await stopEmailingCreator(batchId, inv.creator_id, inv.invite_id);
  await maybeDraftSummary(batchId);
  return { ok: true, replyId, status: d.next.status, reason: d.reason };
}

/** "Don't email me again" covers every invitation for that creator in this batch. */
async function stopEmailingCreator(batchId: string, creatorId: string, fromInvite: string) {
  const sql = getSql();
  const others = await sql`
    UPDATE invitations SET unsubscribed = true,
      status = CASE WHEN status = 'AWAITING_REPLY' THEN 'DECLINED' ELSE status END,
      settled_at = COALESCE(settled_at, now())
    WHERE batch_id = ${batchId} AND creator_id = ${creatorId} AND invite_id <> ${fromInvite}
    RETURNING invite_id`;
  for (const o of others) {
    await sql`INSERT INTO events (batch_id, invite_id, kind, message) VALUES (${batchId}, ${o.invite_id}, 'unsubscribed',
      ${`Creator asked (on ${fromInvite}) not to be emailed again, so no more emails here either; marked DECLINED if it was still open.`})`;
  }
}

/** When our latest email to the creator was actually sent; null if any creator email is still unsent. */
async function waitingSince(batchId: string, inviteId: string): Promise<Date | null> {
  const sql = getSql();
  const rows = await sql`
    SELECT state, sent_at FROM emails
    WHERE batch_id = ${batchId} AND invite_id = ${inviteId} AND NOT (kind = ANY(${MANAGER_KINDS}))`;
  if (rows.length === 0 || rows.some((e) => e.state !== "sent")) return null;
  return new Date(Math.max(...rows.map((e) => new Date(e.sent_at).getTime())));
}

/** Silence check for open invitations: one reminder after the wait, then NO_RESPONSE. force = "Send reminder now". */
export async function runSilenceCheck(batchId: string, opts: { now?: Date; inviteId?: string; force?: boolean } = {}) {
  const sql = getSql();
  const [batch] = await sql`SELECT reminder_wait_minutes, no_reply_wait_minutes FROM batches WHERE id = ${batchId}`;
  if (!batch) return [];
  const open = await sql`SELECT invite_id FROM invitations WHERE batch_id = ${batchId} AND status = 'AWAITING_REPLY' ORDER BY sheet_row`;
  const results: { invite_id: string; changed: boolean; reason: string }[] = [];
  for (const { invite_id } of open) {
    if (opts.inviteId && invite_id !== opts.inviteId) continue;
    const inv = (await loadInvitation(batchId, invite_id))!;
    const d = decideSilence(toState(inv), {
      waitingSince: await waitingSince(batchId, invite_id),
      now: opts.now ?? new Date(),
      reminderWaitMinutes: batch.reminder_wait_minutes,
      noReplyWaitMinutes: batch.no_reply_wait_minutes,
      force: opts.force,
    });
    if (d.changed) await applyDecision(batchId, inv, d, "", "silence");
    results.push({ invite_id, changed: d.changed, reason: d.reason });
  }
  await maybeDraftSummary(batchId);
  return results;
}

/** Drafts THE summary once every invitation is settled. Running it twice (or at the same time) drafts it once. */
export async function maybeDraftSummary(batchId: string): Promise<{ drafted: boolean; reason: string }> {
  const sql = getSql();
  const rows = await sql`SELECT invite_id, status, agreed_fee, manager_email FROM invitations WHERE batch_id = ${batchId} ORDER BY sheet_row`;
  if (rows.length === 0) return { drafted: false, reason: "No invitations in this batch." };
  const open = rows.filter((r) => !isSettled(r.status));
  if (open.length > 0) return { drafted: false, reason: `${open.length} invitation(s) not settled yet.` };

  const e = summaryEmail(
    rows.map((r) => r.manager_email),
    summaryLines(rows.map((r) => ({ invite_id: r.invite_id, status: r.status as FinalStatus, agreed_fee: r.agreed_fee }))),
  );
  const inserted = await sql`
    INSERT INTO emails (batch_id, invite_id, kind, dedupe_key, to_address, subject, body)
    VALUES (${batchId}, NULL, 'summary', 'summary', ${e.to}, ${e.subject}, ${e.body})
    ON CONFLICT (batch_id, dedupe_key) DO NOTHING RETURNING id`;
  if (inserted.length === 0) return { drafted: false, reason: "Summary already drafted." };
  await sql.transaction([
    sql`UPDATE batches SET all_settled_at = COALESCE(all_settled_at, now()) WHERE id = ${batchId}`,
    sql`INSERT INTO events (batch_id, kind, message) VALUES (${batchId}, 'summary_drafted', 'All invitations settled; summary drafted for the manager.')`,
  ]);
  return { drafted: true, reason: "All invitations settled; summary drafted." };
}

/** The two adjustable waits, in minutes (the dashboard lets you type minutes or hours). */
export async function setWaits(batchId: string, waits: { reminder_wait_minutes?: unknown; no_reply_wait_minutes?: unknown }) {
  const ok = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 60 * 24 * 30;
  const r = waits.reminder_wait_minutes;
  const n = waits.no_reply_wait_minutes;
  if (r === undefined && n === undefined) return { ok: false as const, message: "Send reminder_wait_minutes and/or no_reply_wait_minutes." };
  if ((r !== undefined && !ok(r)) || (n !== undefined && !ok(n))) {
    return { ok: false as const, message: "Each wait must be a whole number of minutes, from 1 minute to 30 days." };
  }
  const sql = getSql();
  const rows = await sql`
    UPDATE batches SET reminder_wait_minutes = COALESCE(${(r as number) ?? null}::int, reminder_wait_minutes),
                       no_reply_wait_minutes = COALESCE(${(n as number) ?? null}::int, no_reply_wait_minutes)
    WHERE id = ${batchId} RETURNING reminder_wait_minutes, no_reply_wait_minutes`;
  return rows.length
    ? { ok: true as const, reminder_wait_minutes: rows[0].reminder_wait_minutes as number, no_reply_wait_minutes: rows[0].no_reply_wait_minutes as number }
    : { ok: false as const, message: "Batch not found." };
}

/** Kept for the older API shape: sets only the reminder wait. */
export const setReminderWait = (batchId: string, minutes: number) => setWaits(batchId, { reminder_wait_minutes: minutes });
