// The check (Gmail automation, step 4). Run by the outside timer every 5 minutes, by the Vercel daily cron (backup)
// and when the dashboard is opened. One check at a time (database lock). Order:
//   1) read new replies (and answer them by the rules)  2) reminders / NO_RESPONSE by the adjustable waits
//   3) send everything waiting (responses, reminders, escalations, the one summary) — Pause and test mode apply.
import { openAIClassifier, type Classifier } from "./classify";
import { getSql } from "./db";
import type { GmailClient } from "./gmail";
import { readReplies } from "./inbox";
import { defaultGmail, processOutbox, type GmailFactory } from "./send";
import { acquireCheckLock, appState, releaseCheckLock } from "./settings";
import { runSilenceCheck } from "./workflow";

export type CheckDeps = { getGmail?: GmailFactory; classifier?: Classifier; now?: Date; batchId?: string | null };

export async function runCheck(deps: CheckDeps = {}) {
  const getGmail = deps.getGmail ?? defaultGmail;
  if (!(await acquireCheckLock())) return { ok: true, skipped: true, message: "Another check is already running." };

  const notes: string[] = [];
  const errors: string[] = [];
  try {
    // Gmail once for the whole check. If it is not connected, reminders are still decided; sending waits.
    let gmail: GmailClient | null = null;
    try {
      gmail = await getGmail();
    } catch (err) {
      errors.push(`Gmail: ${err instanceof Error ? err.message : "not available"}`);
    }

    if (gmail) {
      const r = await readReplies(gmail, deps.classifier ?? openAIClassifier, { batchId: deps.batchId ?? null });
      notes.push(`${r.replies} repl${r.replies === 1 ? "y" : "ies"} read, ${r.ignored} ignored, ${r.unmatched} unmatched`);
    }

    const open = await getSql()`
      SELECT DISTINCT i.batch_id FROM invitations i JOIN batches b ON b.id = i.batch_id
      WHERE b.mode = 'real' AND b.automated AND i.status = 'AWAITING_REPLY'
        AND (${deps.batchId ?? null}::uuid IS NULL OR i.batch_id = ${deps.batchId ?? null}::uuid)`;
    let changed = 0;
    for (const { batch_id } of open) changed += (await runSilenceCheck(batch_id, { now: deps.now })).filter((x) => x.changed).length;
    notes.push(`${changed} reminder/no-response change(s)`);

    if (gmail) {
      const g = gmail;
      const s = await processOutbox(deps.batchId ?? null, async () => g);
      notes.push(s.message);
    } else {
      notes.push("nothing sent (Gmail not available)");
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : "Unknown error during the check.");
  } finally {
    await releaseCheckLock(notes.join("; "), errors.length ? errors.join(" | ") : null);
  }
  return { ok: errors.length === 0, skipped: false, message: notes.join("; "), errors };
}

/** For the dashboard: run a check only if the last one is older than maxAgeSeconds (so opening the page is cheap). */
export async function runCheckIfStale(maxAgeSeconds = 60, deps: CheckDeps = {}) {
  const st = await appState();
  const age = st.last_check_at ? (Date.now() - new Date(st.last_check_at).getTime()) / 1000 : Infinity;
  if (age < maxAgeSeconds) return { ok: true, skipped: true, message: `Last check was ${Math.round(age)} s ago.` };
  return runCheck(deps);
}
