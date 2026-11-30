// Human-in-the-loop sending. Nothing is sent unless a person clicks Send.
// Exam safety: every email is delivered to TEST_EMAIL, never to the real address.
import { Resend } from "resend";
import { getSql } from "./db";
import { isUuid } from "./ids";

export class SendError extends Error {}

export type Sender = (m: { to: string; subject: string; text: string; idempotencyKey: string }) => Promise<void>;

/** Resend's test sender only delivers to the Resend account owner's address; set RESEND_FROM for a verified domain. */
export const resendSender: Sender = async (m) => {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new SendError("Resend is not configured (RESEND_API_KEY is missing).");
  const resend = new Resend(key);
  let result;
  try {
    result = await resend.emails.send(
      { from: process.env.RESEND_FROM || "Glowleaf Outreach <onboarding@resend.dev>", to: [m.to], subject: m.subject, text: m.text },
      { idempotencyKey: m.idempotencyKey },
    );
  } catch (err) {
    throw new SendError(`Could not reach Resend: ${err instanceof Error ? err.message : "unknown error"}`);
  }
  if (result.error) throw new SendError(`Resend refused the email: ${result.error.message}`);
};

const MANAGER_KINDS = ["escalation", "summary"];

export type SendResult = { ok: boolean; state: "Draft" | "Sent" | "Failed"; message: string };

/** Why this draft must not be sent, or null if it may be sent. */
export function blockedReason(e: { kind: string; invite_status?: string | null; unsubscribed?: boolean | null; creator_name?: string | null }) {
  if (MANAGER_KINDS.includes(e.kind)) return null;
  if (e.unsubscribed) return `${e.creator_name || "This creator"} asked not to be emailed again, so this will not be sent.`;
  if (e.kind === "reminder" && e.invite_status && e.invite_status !== "AWAITING_REPLY") {
    return `Not needed any more: the invitation is already ${e.invite_status}.`;
  }
  return null;
}

async function loadEmail(emailId: string) {
  const sql = getSql();
  const rows = await sql`
    SELECT e.*, i.status AS invite_status, i.unsubscribed, c.name AS creator_name
    FROM emails e
    LEFT JOIN invitations i ON i.batch_id = e.batch_id AND i.invite_id = e.invite_id
    LEFT JOIN creators c ON c.batch_id = i.batch_id AND c.creator_id = i.creator_id
    WHERE e.id = ${emailId}`;
  return rows[0] ?? null;
}

export async function sendDraft(emailId: string, sender: Sender = resendSender): Promise<SendResult> {
  if (!isUuid(emailId)) return { ok: false, state: "Draft", message: "Email not found." };
  const sql = getSql();
  const e = await loadEmail(emailId);
  if (!e) return { ok: false, state: "Draft", message: "Email not found." };
  if (e.state === "sent") return { ok: true, state: "Sent", message: `Already sent. Delivered to test inbox, would go to ${e.to_address}.` };

  const blocked = blockedReason(e as { kind: string });
  if (blocked) return { ok: false, state: e.state === "failed" ? "Failed" : "Draft", message: blocked };

  // Claim the email. A second click while the first is in progress (or after it finished) finds nothing to claim.
  const [claimed] = await sql`
    UPDATE emails SET sending_at = now(), attempts = attempts + 1
    WHERE id = ${emailId} AND state <> 'sent' AND (sending_at IS NULL OR sending_at < now() - interval '2 minutes')
    RETURNING attempts, subject, body, to_address`;
  if (!claimed) return { ok: true, state: "Draft", message: "This email is already being sent." };

  const testInbox = process.env.TEST_EMAIL;
  try {
    if (!testInbox) throw new SendError("TEST_EMAIL is not configured, so there is no test inbox to deliver to.");
    await sender({ to: testInbox, subject: claimed.subject, text: claimed.body, idempotencyKey: `email-${emailId}-attempt-${claimed.attempts}` });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error while sending.";
    await sql.transaction([
      sql`UPDATE emails SET state = 'failed', last_error = ${message}, sending_at = NULL WHERE id = ${emailId}`,
      sql`INSERT INTO events (batch_id, invite_id, kind, message) VALUES (${e.batch_id}, ${e.invite_id}, 'send_failed',
          ${`Send failed for "${claimed.subject}": ${message} The draft is kept; you can retry.`})`,
    ]);
    return { ok: false, state: "Failed", message: `Send failed: ${message} The draft is kept; you can retry.` };
  }

  const note = `Delivered to test inbox, would go to ${claimed.to_address}`;
  await sql.transaction([
    sql`UPDATE emails SET state = 'sent', sent_at = now(), sending_at = NULL, last_error = NULL, delivered_to = ${testInbox} WHERE id = ${emailId}`,
    sql`INSERT INTO events (batch_id, invite_id, kind, message) VALUES (${e.batch_id}, ${e.invite_id}, 'sent', ${`Sent "${claimed.subject}". ${note}.`})`,
  ]);
  return { ok: true, state: "Sent", message: `${note}.` };
}

/** Edit saves the new body; that saved text is exactly what Send delivers. Sent emails can't be edited. */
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

/** "Send all": sends every draft/failed email in the batch that is allowed, one by one. */
export async function sendAll(batchId: string, sender: Sender = resendSender) {
  const sql = getSql();
  const rows = await sql`SELECT id FROM emails WHERE batch_id = ${batchId} AND state <> 'sent' ORDER BY created_at, invite_id`;
  let sent = 0,
    failed = 0,
    skipped = 0;
  for (const r of rows) {
    const res = await sendDraft(r.id, sender);
    if (res.state === "Sent" && res.ok) sent++;
    else if (res.state === "Failed") failed++;
    else skipped++;
  }
  return { ok: failed === 0, sent, failed, skipped, message: `${sent} sent, ${failed} failed, ${skipped} not sent.` };
}
