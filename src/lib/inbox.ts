// Reading creators' email replies (Gmail automation, step 3).
// The app ONLY opens threads it created (thread IDs saved when it sent creator emails), plus ONE narrow search per
// open invitation: exact [INV-xxx] in the subject AND from the creator's exact address, re-checked in code.
// It never lists or browses the inbox. Every Gmail message is recorded once, so nothing is processed twice.
import { openAIClassifier, type Classifier } from "./classify";
import { getSql } from "./db";
import { addressOf, exactFallbackMatch, fallbackQuery, isAutoReply, isBounce, stripQuoted, type GmailClient, type GmailMessage } from "./gmail";
import { handleReply, processReply } from "./workflow";

const CREATOR_KINDS = ["offer", "acceptance", "counter", "clarification", "decline", "reminder"];

type Inv = { batch_id: string; invite_id: string; status: string; creator_email: string; threads: string[] | null };
type Outcome = "reply" | "own" | "auto_reply" | "bounce" | "unmatched" | "empty" | "not_exact";

export type ReadSummary = { threads: number; searches: number; replies: number; ignored: number; unmatched: number };

/** Claims a Gmail message for processing. Returns false if it was already seen (by this or another check). */
async function claim(m: GmailMessage | { id: string; threadId: string; headers: Record<string, string> }, inv: Inv, outcome: Outcome, via: string, snippet: string | null) {
  const rows = await getSql()`
    INSERT INTO gmail_messages (gmail_message_id, batch_id, invite_id, thread_id, from_address, subject, snippet, outcome, via)
    VALUES (${m.id}, ${inv.batch_id}, ${inv.invite_id}, ${m.threadId}, ${addressOf(m.headers["from"])}, ${m.headers["subject"] ?? null},
            ${snippet}, ${outcome}, ${via})
    ON CONFLICT (gmail_message_id) DO NOTHING RETURNING 1`;
  return rows.length > 0;
}

const event = (inv: Inv, kind: string, message: string) =>
  getSql()`INSERT INTO events (batch_id, invite_id, kind, message) VALUES (${inv.batch_id}, ${inv.invite_id}, ${kind}, ${message})`;

async function handleInbound(m: GmailMessage, inv: Inv, me: string, classifier: Classifier, via: string, sum: ReadSummary) {
  const sql = getSql();
  const from = addressOf(m.headers["from"]);
  const creator = inv.creator_email.trim().toLowerCase();
  let outcome: Outcome;
  if (m.labelIds.includes("SENT") || from === me) outcome = "own";
  else if (isBounce(m)) outcome = "bounce";
  else if (isAutoReply(m)) outcome = "auto_reply";
  else if (from !== creator) outcome = "unmatched";
  else outcome = stripQuoted(m.text) ? "reply" : "empty";

  const text = outcome === "reply" ? stripQuoted(m.text) : "";
  const snippet = outcome === "unmatched" ? stripQuoted(m.text).slice(0, 200) : null;
  if (!(await claim(m, inv, outcome, via, snippet))) return; // already handled once

  switch (outcome) {
    case "own":
      return;
    case "bounce":
      sum.ignored++;
      await sql`UPDATE invitations SET delivery_problem = ${"Gmail could not deliver an email to this address (bounce)."} WHERE batch_id = ${inv.batch_id} AND invite_id = ${inv.invite_id}`;
      return event(inv, "bounce", `Delivery problem: Gmail could not deliver our email to ${inv.creator_email} (bounce message). Not treated as a reply.`);
    case "auto_reply":
      sum.ignored++;
      return event(inv, "auto_reply", `Automatic reply from ${from} (e.g. out of office) ignored; still waiting for a real reply.`);
    case "unmatched":
      sum.unmatched++;
      return event(inv, "unmatched", `A message from ${from || "an unknown sender"} arrived in this conversation but is not from the creator, so the app did not act on it. Shown under Unmatched.`);
    case "empty":
      sum.ignored++;
      return event(inv, "empty_reply", "A reply arrived with no new text (only the quoted earlier email), so it was ignored.");
    case "reply":
      sum.replies++;
      await sql`UPDATE invitations SET reply_thread_id = ${m.threadId}, last_inbound_message_id = ${m.headers["message-id"] ?? null}
                WHERE batch_id = ${inv.batch_id} AND invite_id = ${inv.invite_id}`;
      await handleReply(inv.batch_id, inv.invite_id, text, "email", classifier);
      return;
  }
}

/** Reads new replies for every invitation of recent automated uploads, then retries replies OpenAI could not read before. */
export async function readReplies(gmail: GmailClient, classifier: Classifier = openAIClassifier, opts: { batchId?: string | null } = {}): Promise<ReadSummary> {
  const sql = getSql();
  const sum: ReadSummary = { threads: 0, searches: 0, replies: 0, ignored: 0, unmatched: 0 };
  const me = gmail.email.toLowerCase();
  const invs = (await sql`
    SELECT i.batch_id, i.invite_id, i.status, c.email AS creator_email, b.created_at AS batch_created,
           array_agg(DISTINCT e.gmail_thread_id) FILTER (WHERE e.gmail_thread_id IS NOT NULL) AS threads
    FROM invitations i
    JOIN batches b ON b.id = i.batch_id AND b.mode = 'real' AND b.automated AND b.created_at > now() - interval '14 days'
    JOIN creators c ON c.batch_id = i.batch_id AND c.creator_id = i.creator_id
    JOIN emails e ON e.batch_id = i.batch_id AND e.invite_id = i.invite_id AND e.state = 'sent' AND e.kind = ANY(${CREATOR_KINDS})
    GROUP BY i.batch_id, i.invite_id, i.status, c.email, i.sheet_row, b.created_at
    ORDER BY b.created_at, i.sheet_row`) as (Inv & { batch_created: string })[];

  // The narrow fallback is ambiguous if the same invite ID + creator appears in several uploads (e.g. the same sheet
  // uploaded twice). Only the NEWEST upload uses it; threads are never ambiguous because each belongs to one upload.
  const newest = new Map<string, string>();
  for (const i of invs) newest.set(`${i.invite_id}|${i.creator_email.trim().toLowerCase()}`, i.batch_id); // ordered oldest → newest

  for (const inv of invs) {
    if (opts.batchId && inv.batch_id !== opts.batchId) continue;
    // 1) Threads the app created for this invitation.
    for (const t of inv.threads ?? []) {
      sum.threads++;
      for (const m of await gmail.getThread(t)) await handleInbound(m, inv, me, classifier, "thread", sum);
    }
    // 2) Narrow fallback, only while the invitation is open.
    const [fresh] = await sql`SELECT status FROM invitations WHERE batch_id = ${inv.batch_id} AND invite_id = ${inv.invite_id}`;
    if (fresh?.status !== "AWAITING_REPLY") continue;
    if (newest.get(`${inv.invite_id}|${inv.creator_email.trim().toLowerCase()}`) !== inv.batch_id) continue;
    sum.searches++;
    for (const id of await gmail.search(fallbackQuery(inv.invite_id, inv.creator_email))) {
      const [seen] = await sql`SELECT 1 FROM gmail_messages WHERE gmail_message_id = ${id}`;
      if (seen) continue;
      const meta = await gmail.getMessage(id, "metadata"); // headers only, to re-check exactly
      if (!exactFallbackMatch(meta, inv.invite_id, inv.creator_email)) {
        await claim({ id: meta.id, threadId: meta.threadId, headers: {} }, inv, "not_exact", "fallback", null); // remember, never open
        continue;
      }
      await handleInbound(await gmail.getMessage(id, "full"), inv, me, classifier, "fallback", sum);
    }
  }

  // Replies whose OpenAI reading failed earlier: try again (nothing was guessed meanwhile).
  const retry = await sql`
    SELECT r.id FROM replies r JOIN batches b ON b.id = r.batch_id
    WHERE r.source = 'email' AND r.processed_at IS NULL AND r.error IS NOT NULL AND b.automated`;
  for (const r of retry) await processReply(r.id, classifier);
  return sum;
}
