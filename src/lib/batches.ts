// Saves an uploaded file as a batch and drafts the offer emails. All state is in Postgres.
// Every step is safe to repeat: drafts are guarded by UNIQUE (batch_id, dedupe_key).
import { randomUUID } from "node:crypto";
import { getSql } from "./db";
import { offerEmail } from "./emails";
import { formatINR as inr } from "./fees";
import { OPEN_STATUS } from "./rules";
import type { FileError, ParseResult } from "./workbook";

export type Mode = "real" | "simulated";

export async function createBatch(parsed: ParseResult, fileName: string, mode: Mode = "real") {
  const sql = getSql();
  const batchId = randomUUID();

  if (!parsed.ok) {
    // Keep a record of the rejected file and its problems. No creators, invitations or drafts.
    await sql.transaction([
      sql`INSERT INTO batches (id, file_name, mode, is_valid, errors) VALUES (${batchId}, ${fileName}, ${mode}, false, ${JSON.stringify(parsed.errors)}::jsonb)`,
      sql`INSERT INTO events (batch_id, kind, message) VALUES (${batchId}, 'file_rejected', ${`File "${fileName}" rejected: ${parsed.errors.length} problem(s) found. No emails drafted.`})`,
    ]);
    return { batchId, ok: false as const, errors: parsed.errors };
  }

  const queries = [
    sql`INSERT INTO batches (id, file_name, mode, is_valid, automated) VALUES (${batchId}, ${fileName}, ${mode}, true, ${mode === "real"})`,
    ...parsed.creators.map(
      (c) => sql`INSERT INTO creators (batch_id, creator_id, name, email, niche, standard_fee, max_fee)
                 VALUES (${batchId}, ${c.creator_id}, ${c.name}, ${c.email}, ${c.niche}, ${c.standard_fee}, ${c.max_fee})`,
    ),
    ...parsed.invitations.map((inv, i) => {
      const fee = parsed.creators.find((c) => c.creator_id === inv.creator_id)!.standard_fee;
      return sql`INSERT INTO invitations (batch_id, invite_id, creator_id, campaign, deliverables, post_deadline, manager_email, sheet_row, status, offered_fee)
                 VALUES (${batchId}, ${inv.invite_id}, ${inv.creator_id}, ${inv.campaign}, ${inv.deliverables}, ${inv.post_deadline}, ${inv.manager_email}, ${i + 1}, ${OPEN_STATUS}, ${fee})`;
    }),
    sql`INSERT INTO events (batch_id, kind, message) VALUES (${batchId}, 'file_accepted',
        ${`File "${fileName}" checked: ${parsed.creators.length} creator(s), ${parsed.invitations.length} invitation(s), no problems.`})`,
  ];
  await sql.transaction(queries);
  await ensureOfferDrafts(batchId);
  return { batchId, ok: true as const, errors: [] as FileError[] };
}

/** Drafts one offer per invitation at the creator's standard_fee. Running it again adds nothing. */
export async function ensureOfferDrafts(batchId: string) {
  const sql = getSql();
  const rows = await sql`
    SELECT i.invite_id, i.campaign, i.deliverables, i.post_deadline, i.manager_email,
           c.name AS creator_name, c.email AS creator_email, c.standard_fee, i.unsubscribed
    FROM invitations i JOIN creators c ON c.batch_id = i.batch_id AND c.creator_id = i.creator_id
    WHERE i.batch_id = ${batchId}
    ORDER BY i.sheet_row`;

  let created = 0;
  for (const r of rows) {
    if (r.unsubscribed) continue;
    const e = offerEmail(
      {
        invite_id: r.invite_id,
        creator_name: r.creator_name,
        creator_email: r.creator_email,
        campaign: r.campaign,
        deliverables: r.deliverables,
        post_deadline: r.post_deadline,
        manager_email: r.manager_email,
      },
      r.standard_fee,
    );
    const inserted = await sql`
      INSERT INTO emails (batch_id, invite_id, kind, dedupe_key, to_address, subject, body)
      VALUES (${batchId}, ${r.invite_id}, 'offer', ${`offer:${r.invite_id}`}, ${e.to}, ${e.subject}, ${e.body})
      ON CONFLICT (batch_id, dedupe_key) DO NOTHING
      RETURNING id`;
    if (inserted.length > 0) {
      created++;
      await sql`INSERT INTO events (batch_id, invite_id, kind, message)
                VALUES (${batchId}, ${r.invite_id}, 'offer_drafted', ${`Offer drafted at standard fee Rs ${inr(r.standard_fee)}; it is sent automatically (test mode and Pause apply).`})`;
    }
  }
  return created;
}

/** Everything the dashboard / JSON endpoint needs for one batch. */
export async function loadBatch(batchId: string) {
  const sql = getSql();
  const [batch] = await sql`SELECT * FROM batches WHERE id = ${batchId}`;
  if (!batch) return null;
  const invitations = await sql`
    SELECT i.*, c.name AS creator_name, c.email AS creator_email, c.standard_fee, c.max_fee
    FROM invitations i JOIN creators c ON c.batch_id = i.batch_id AND c.creator_id = i.creator_id
    WHERE i.batch_id = ${batchId} ORDER BY i.sheet_row`;
  const emails = await sql`SELECT * FROM emails WHERE batch_id = ${batchId} ORDER BY created_at, invite_id`;
  const events = await sql`SELECT * FROM events WHERE batch_id = ${batchId} ORDER BY at, id`;
  return { batch, invitations, emails, events };
}
