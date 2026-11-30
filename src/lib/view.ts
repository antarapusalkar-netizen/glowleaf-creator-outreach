// The JSON shape the dashboard and the HTTP endpoint both return for one batch.
import { getSql } from "./db";
import { loadBatch } from "./batches";
import { describe, type InvitationState, type Status } from "./rules";
import { blockedReason } from "./send";

const LABEL = { draft: "Draft", sent: "Sent", failed: "Failed" } as const;

export async function batchView(batchId: string) {
  const data = await loadBatch(batchId);
  if (!data) return null;
  const { batch, invitations, emails, events } = data;

  const byInvite = new Map(invitations.map((i) => [i.invite_id, i]));
  const drafts = emails.map((e) => {
    const inv = e.invite_id ? byInvite.get(e.invite_id) : undefined;
    return {
      id: e.id as string,
      invite_id: e.invite_id as string | null,
      kind: e.kind as string,
      to: e.to_address as string,
      subject: e.subject as string,
      body: e.body as string,
      state: LABEL[e.state as keyof typeof LABEL],
      delivery_note: e.state === "sent" ? `Delivered to test inbox, would go to ${e.to_address}` : null,
      delivered_to: e.delivered_to as string | null,
      sent_at: e.sent_at,
      last_error: e.last_error as string | null,
      edited: e.edited_at !== null,
      blocked_reason: e.state === "sent" ? null : blockedReason({ kind: e.kind, invite_status: inv?.status, unsubscribed: inv?.unsubscribed, creator_name: inv?.creator_name }),
      created_at: e.created_at,
    };
  });

  const statuses = invitations.map((i) => {
    const state: InvitationState = {
      status: i.status as Status,
      standard_fee: i.standard_fee,
      max_fee: i.max_fee,
      offered_fee: i.offered_fee ?? i.standard_fee,
      agreed_fee: i.agreed_fee,
      max_fee_offered: i.max_fee_offered,
      clarification_asked: i.clarification_asked,
      reminder_sent: i.reminder_sent_at !== null,
      unsubscribed: i.unsubscribed,
    };
    const unsent = drafts.some((d) => d.invite_id === i.invite_id && d.state !== "Sent" && !d.blocked_reason && !["escalation", "summary"].includes(d.kind));
    return {
      invite_id: i.invite_id as string,
      creator_id: i.creator_id as string,
      creator_name: i.creator_name as string,
      creator_email: i.creator_email as string,
      campaign: i.campaign as string,
      deliverables: i.deliverables as string,
      post_deadline: i.post_deadline as string,
      standard_fee: i.standard_fee as number,
      max_fee: i.max_fee as number,
      status: i.status as string,
      status_text: describe(state, unsent),
      agreed_fee: i.agreed_fee as number | null,
    };
  });

  const summary = drafts.find((d) => d.kind === "summary") ?? null;
  return {
    ok: batch.is_valid as boolean,
    batch: {
      id: batch.id as string,
      file_name: batch.file_name as string,
      uploaded_at: batch.created_at,
      mode: batch.mode as string,
      valid: batch.is_valid as boolean,
      reminder_wait_minutes: batch.reminder_wait_minutes as number,
      all_settled_at: batch.all_settled_at,
    },
    errors: batch.errors as { sheet: string; row: number | null; column: string | null; problem: string }[],
    statuses,
    drafts,
    summary,
    events: events.map((e) => ({ at: e.at, invite_id: e.invite_id, kind: e.kind, message: e.message })),
  };
}

export async function listBatches() {
  const sql = getSql();
  return sql`SELECT id, file_name, created_at AS uploaded_at, mode, is_valid AS valid FROM batches ORDER BY created_at DESC LIMIT 50`;
}
