// The JSON shape the dashboard and the HTTP endpoint both return for one batch.
import { getSql } from "./db";
import { loadBatch } from "./batches";
import { summaryLines } from "./emails";
import { describe, isSettled, type FinalStatus, type InvitationState, type Status } from "./rules";
import { blockedReason } from "./send";
import { appState } from "./settings";

const LABEL = { draft: "Draft", sent: "Sent", failed: "Failed", held: "Held" } as const;

export async function batchView(batchId: string) {
  const data = await loadBatch(batchId);
  if (!data) return null;
  const { batch, invitations, emails, events } = data;
  const simulated = batch.mode === "simulated";
  const replies = await getSql()`
    SELECT id, invite_id, body, source, received_at, processed_at, error FROM replies WHERE batch_id = ${batchId} ORDER BY received_at`;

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
      delivery_note:
        e.state !== "sent"
          ? null
          : simulated
            ? `SIMULATED: marked as sent, nothing delivered (would go to ${e.to_address})`
            : e.gmail_message_id
              ? `Sent via Gmail to ${e.delivered_to ?? e.to_address}`
              : `Delivered to test inbox, would go to ${e.to_address}`, // older uploads sent before Gmail automation
      delivered_to: e.delivered_to as string | null,
      sent_at: e.sent_at,
      last_error: e.last_error as string | null,
      edited: e.edited_at !== null,
      blocked_reason:
        e.state === "sent"
          ? null
          : simulated
            ? "SIMULATED batch: this email is never delivered."
            : blockedReason({ kind: e.kind, invite_status: inv?.status, unsubscribed: inv?.unsubscribed, creator_name: inv?.creator_name }),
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
      delivery_problem: (i.delivery_problem as string | null) ?? null,
    };
  });

  const summary = drafts.find((d) => d.kind === "summary") ?? null;

  // Timeline per invitation: creator replies, every decision/event with its reason, and every email drafted.
  // rank keeps reply → decision → drafted email in order when they share a timestamp.
  const source = (s: string) => (s === "simulated" ? "SIMULATED reply" : s === "email" ? "Email reply" : "Reply pasted in Reply tester");
  const timeline: Record<string, { at: string; rank: number; type: string; text: string }[]> = {};
  const add = (inviteId: string | null, at: string, rank: number, type: string, text: string) => {
    if (!inviteId) return;
    (timeline[inviteId] ??= []).push({ at, rank, type, text });
  };
  for (const r of replies) add(r.invite_id, r.received_at, 0, "reply", `${source(r.source)}: "${r.body}"`);
  for (const e of events) add(e.invite_id, e.at, 1, e.kind, e.message);
  for (const d of drafts) if (d.kind !== "offer") add(d.invite_id, d.created_at, 2, "drafted", `Drafted "${d.subject}" to ${d.to}.`);
  for (const list of Object.values(timeline)) {
    list.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime() || a.rank - b.rank);
  }

  // Messages in the app's conversations that were not from the creator (the app did not act on them).
  const unmatched = (await getSql()`
    SELECT gmail_message_id, invite_id, from_address, subject, snippet, seen_at FROM gmail_messages
    WHERE batch_id = ${batchId} AND outcome = 'unmatched' ORDER BY seen_at`).map((u) => ({
    gmail_message_id: u.gmail_message_id as string,
    invite_id: u.invite_id as string,
    from: u.from_address as string,
    subject: u.subject as string | null,
    snippet: u.snippet as string | null,
    seen_at: u.seen_at as string,
  }));

  // Replies whose OpenAI reading failed and can be retried.
  const failed_replies = replies
    .filter((r) => r.processed_at === null && r.error)
    .map((r) => ({ id: r.id as string, invite_id: r.invite_id as string, body: r.body as string, error: r.error as string }));

  // Results in the exact summary format, once every invitation is settled.
  const allSettled = statuses.length > 0 && statuses.every((s) => isSettled(s.status));
  const results = {
    ready: allSettled,
    text: allSettled
      ? summaryLines(statuses.map((s) => ({ invite_id: s.invite_id, status: s.status as FinalStatus, agreed_fee: s.agreed_fee })))
      : null,
  };

  return {
    ok: batch.is_valid as boolean,
    simulated,
    automation: { ...(await appState()), automated: batch.automated as boolean },
    results,
    timeline: Object.fromEntries(Object.entries(timeline).map(([k, v]) => [k, v.map(({ at, type, text }) => ({ at, type, text }))])),
    failed_replies,
    unmatched,
    batch: {
      id: batch.id as string,
      file_name: batch.file_name as string,
      uploaded_at: batch.created_at,
      mode: batch.mode as string,
      valid: batch.is_valid as boolean,
      reminder_wait_minutes: batch.reminder_wait_minutes as number,
      no_reply_wait_minutes: batch.no_reply_wait_minutes as number,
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
