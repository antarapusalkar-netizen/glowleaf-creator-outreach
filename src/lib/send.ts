// Automatic sending through Gmail (Gmail automation, step 2).
// Safety, in this order: simulated uploads never send → creators who unsubscribed never get email →
// "Pause all sending" holds everything → TEST MODE (default) only delivers to TEST_ALLOWLIST, anything else is "held".
// Each email is claimed in the database before sending, so it can never go out twice.
import { getSql } from "./db";
import { buildRaw, realGmail, type GmailClient } from "./gmail";
import { isUuid } from "./ids";
import { isPaused, mayDeliver, sendMode } from "./settings";

export type GmailFactory = () => Promise<GmailClient>;
export const defaultGmail: GmailFactory = () => realGmail();

const MANAGER_KINDS = ["escalation", "summary"];
export const MAX_AUTO_ATTEMPTS = 3;

export type SendResult = { ok: boolean; state: "Draft" | "Sent" | "Failed" | "Held"; message: string };

/** Why this email must not be sent, or null if it may be sent. */
export function blockedReason(e: { kind: string; invite_status?: string | null; unsubscribed?: boolean | null; creator_name?: string | null }) {
  if (MANAGER_KINDS.includes(e.kind)) return null;
  if (e.unsubscribed) return `${e.creator_name || "This creator"} asked not to be emailed again, so this will not be sent.`;
  if (e.kind === "reminder" && e.invite_status && e.invite_status !== "AWAITING_REPLY") {
    return `Not needed any more: the invitation is already ${e.invite_status}.`;
  }
  return null;
}

const LABEL = { draft: "Draft", sent: "Sent", failed: "Failed", held: "Held" } as const;

async function loadEmail(emailId: string) {
  const sql = getSql();
  const rows = await sql`
    SELECT e.*, b.mode AS batch_mode, i.status AS invite_status, i.unsubscribed, i.reply_thread_id, i.last_inbound_message_id,
           c.name AS creator_name,
           (SELECT o.gmail_thread_id FROM emails o WHERE o.batch_id = e.batch_id AND o.invite_id = e.invite_id AND o.kind = 'offer') AS offer_thread_id
    FROM emails e
    JOIN batches b ON b.id = e.batch_id
    LEFT JOIN invitations i ON i.batch_id = e.batch_id AND i.invite_id = e.invite_id
    LEFT JOIN creators c ON c.batch_id = i.batch_id AND c.creator_id = i.creator_id
    WHERE e.id = ${emailId}`;
  return rows[0] ?? null;
}

export async function sendDraft(emailId: string, getGmail: GmailFactory = defaultGmail): Promise<SendResult> {
  if (!isUuid(emailId)) return { ok: false, state: "Draft", message: "Email not found." };
  const sql = getSql();
  const e = await loadEmail(emailId);
  if (!e) return { ok: false, state: "Draft", message: "Email not found." };
  const now = LABEL[e.state as keyof typeof LABEL];
  if (e.state === "sent") return { ok: true, state: "Sent", message: `Already sent to ${e.delivered_to ?? e.to_address}.` };
  if (e.batch_mode === "simulated") return { ok: false, state: now, message: "SIMULATED batch: emails are never delivered." };

  const blocked = blockedReason(e as { kind: string });
  if (blocked) return { ok: false, state: now, message: blocked };
  if (await isPaused()) return { ok: false, state: now, message: "Sending is paused. Nothing was sent." };

  const allowed = mayDeliver(e.to_address);
  if (!allowed.ok) {
    const changed = await sql`UPDATE emails SET state = 'held' WHERE id = ${emailId} AND state <> 'held' AND state <> 'sent' RETURNING 1`;
    const message = `Held: test mode is on and ${allowed.blocked.join(", ")} ${allowed.blocked.length > 1 ? "are" : "is"} not on TEST_ALLOWLIST. Not sent.`;
    if (changed.length) await sql`INSERT INTO events (batch_id, invite_id, kind, message) VALUES (${e.batch_id}, ${e.invite_id}, 'held', ${`"${e.subject}": ${message}`})`;
    return { ok: false, state: "Held", message };
  }

  // Claim: a second call while this one runs (or after it finished) finds nothing to claim.
  const [claimed] = await sql`
    UPDATE emails SET sending_at = now(), attempts = attempts + 1
    WHERE id = ${emailId} AND state <> 'sent' AND (sending_at IS NULL OR sending_at < now() - interval '2 minutes')
    RETURNING attempts, subject, body, to_address`;
  if (!claimed) return { ok: true, state: now, message: "This email is already being sent." };

  // Creator emails after the offer go into the creator's latest reply thread (or the offer's thread).
  const creatorFollowUp = !MANAGER_KINDS.includes(e.kind) && e.kind !== "offer";
  const threadId: string | null = creatorFollowUp ? (e.reply_thread_id ?? e.offer_thread_id ?? null) : null;
  const inReplyTo: string | null = creatorFollowUp ? (e.last_inbound_message_id ?? null) : null;

  let sent: { id: string; threadId: string };
  try {
    const gmail = await getGmail();
    sent = await gmail.send(buildRaw({ from: gmail.email, to: claimed.to_address, subject: claimed.subject, text: claimed.body, inReplyTo }), threadId);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error while sending.";
    await sql.transaction([
      sql`UPDATE emails SET state = 'failed', last_error = ${message}, sending_at = NULL WHERE id = ${emailId}`,
      sql`INSERT INTO events (batch_id, invite_id, kind, message) VALUES (${e.batch_id}, ${e.invite_id}, 'send_failed',
          ${`Send failed for "${claimed.subject}" (attempt ${claimed.attempts}): ${message} It will be retried automatically up to ${MAX_AUTO_ATTEMPTS} times.`})`,
    ]);
    return { ok: false, state: "Failed", message: `Send failed: ${message}` };
  }

  const note = `Sent via Gmail to ${claimed.to_address}${sendMode() === "test" ? " (test mode: on TEST_ALLOWLIST)" : ""}`;
  await sql.transaction([
    sql`UPDATE emails SET state = 'sent', sent_at = now(), sending_at = NULL, last_error = NULL, delivered_to = ${claimed.to_address},
          gmail_message_id = ${sent.id}, gmail_thread_id = ${sent.threadId} WHERE id = ${emailId}`,
    sql`INSERT INTO events (batch_id, invite_id, kind, message) VALUES (${e.batch_id}, ${e.invite_id}, 'sent', ${`${note}: "${claimed.subject}".`})`,
  ]);
  return { ok: true, state: "Sent", message: `${note}.` };
}

/**
 * Sends everything that is waiting (real, valid uploads only). Used after upload, after replies, by the timer and "Send all".
 * Failed emails are retried automatically up to MAX_AUTO_ATTEMPTS; held emails are re-checked (they go out only in live mode).
 */
export async function processOutbox(batchId: string | null = null, getGmail: GmailFactory = defaultGmail) {
  if (await isPaused()) return { ok: true, sent: 0, failed: 0, held: 0, skipped: 0, message: "Sending is paused. Nothing was sent." };
  const sql = getSql();
  const rows = await sql`
    SELECT e.id FROM emails e JOIN batches b ON b.id = e.batch_id
    WHERE b.mode = 'real' AND b.is_valid AND b.automated AND e.state <> 'sent'
      AND (e.state <> 'failed' OR e.attempts < ${MAX_AUTO_ATTEMPTS})
      AND (${batchId}::uuid IS NULL OR e.batch_id = ${batchId}::uuid)
    ORDER BY e.created_at, e.invite_id`;
  let client: Promise<GmailClient> | null = null;
  const once: GmailFactory = () => (client ??= getGmail());
  let sent = 0,
    failed = 0,
    held = 0,
    skipped = 0;
  for (const r of rows) {
    const res = await sendDraft(r.id, once);
    if (res.ok && res.state === "Sent" && res.message.startsWith("Sent")) sent++;
    else if (res.state === "Failed") failed++;
    else if (res.state === "Held") held++;
    else skipped++;
  }
  return { ok: failed === 0, sent, failed, held, skipped, message: `${sent} sent, ${failed} failed, ${held} held (test mode), ${skipped} not sent.` };
}

/** "Send all" for one upload. */
export const sendAll = (batchId: string, getGmail: GmailFactory = defaultGmail) => processOutbox(batchId, getGmail);

/** Edit saves the new body; that saved text is exactly what is sent. Sent emails can't be edited. */
export async function editDraft(emailId: string, body: unknown) {
  if (!isUuid(emailId)) return { ok: false, message: "Email not found." };
  if (typeof body !== "string" || body.trim() === "") return { ok: false, message: "The email text can't be empty." };
  if (body.length > 20000) return { ok: false, message: "The email text is too long." };
  const sql = getSql();
  const rows = await sql`
    UPDATE emails SET body = ${body}, edited_at = now() WHERE id = ${emailId} AND state <> 'sent' AND sending_at IS NULL
    RETURNING batch_id, invite_id, subject`;
  if (!rows.length) return { ok: false, message: "This email was already sent (or is being sent), so it can't be edited." };
  await sql`INSERT INTO events (batch_id, invite_id, kind, message) VALUES (${rows[0].batch_id}, ${rows[0].invite_id}, 'edited',
    ${`Manager edited "${rows[0].subject}" before sending.`})`;
  return { ok: true, message: "Saved. This text is what will be sent." };
}
