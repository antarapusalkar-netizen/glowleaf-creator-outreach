# CLAUDE.md — Glowleaf Skincare Creator Outreach (MESA Term 2 mid-term)

This is an exam, graded by an automated script plus AI. **Do not invent data, features, APIs or numbers.** If something is unclear, ask the user before building it. Build in the phases at the end; after each phase, explain in simple language what changed and stop for the user's OK. **Never claim something works unless it has actually been tested.**

## CONTEXT
Glowleaf is a Mumbai skincare brand running ~4 influencer campaigns a month, each needing 12-15 micro-creators. Today the brand manager emails creators one by one; locking a campaign takes ~9 days and ~1 in 4 deals closes above the approved rate. The owner wants deals closed in a day without the manager being the bottleneck on every fee. The manager uploads the creator list for a campaign and hears back once, with every creator confirmed or clearly accounted for. **The owner expects the summary within two hours of upload** (stated in the original brief; it is an expectation, not a rule — do NOT add a rule that closes invitations at 2 hours).

## HOW IT WILL BE GRADED (design for this)
A script uploads ONLY an Excel file to the live app and checks what the app/dashboard shows. Marks: link opens with no login (10), case tests pass (20), output correct and in the brief's format (15), exceptions handled without crashing (15), demo video (20), public GitHub repo (10), Vercel deployment matching the repo (10). **The app must never crash on bad input.**

## INPUT (exact format, the only test input)
Excel, two sheets.
- Sheet "Creators": creator_id, name, email, niche, standard_fee, max_fee
- Sheet "Invitations": invite_id, creator_id, campaign, deliverables, post_deadline, manager_email

Template example: C001 Riya Kapoor, riya.kapoor@example.com, Skincare, 10000, 14000 / INV-001, C001, Glow Serum Launch, "1 Reel and 2 Stories", 2026-12-15, manager@example.com.
Creators are reachable by email only.

## STEP 0: FILE VALIDATION (before any email is drafted)
If a sheet is missing, an invitation names a creator_id not in Creators, a creator has no email, or an invitation has no manager_email: show the manager a clear message (sheet, row, problem), draft NO creator emails, and keep the app running. Also handle gracefully, with clear messages: empty file, non-Excel file, missing columns, duplicate invite IDs, non-numeric fees, max_fee below standard_fee.

## FEE RULES (enforced in CODE only; the AI model never decides)
- First offer = the creator's standard_fee.
- Asks for more than standard, up to max_fee: agree at that fee.
- Asks for more than max_fee: come back ONCE with max_fee, never above it, whatever they say about audience or other offers. If they still want more: polite no.
- A deal (CONFIRMED) exists only when the creator clearly said yes to a specific fee.
- Fees written like "12k" or "Rs 12,000" must be read correctly.

## REPLY RULES
- Asks for exclusivity or the right to reuse content in ads (not in the brief): neither agree nor refuse. Escalate to the manager. Status ESCALATED. This includes "yes, but with exclusivity".
- Unclear reply: ask once for clarification; if still unclear, treat as a no.
- No reply: ONE reminder; if still none, NO_RESPONSE and never contact again.
- Creator asks not to be emailed again: never draft another email to them (shown as DECLINED in the summary; user's suggestion, the brief is silent).
- OpenAI only classifies a reply (agree / counter with a fee / decline / exclusivity or ad-rights request / unclear / unsubscribe) and extracts any fee. Plain code makes every decision.

## GMAIL AUTOMATION (decided 2026-12-01; REPLACES the human-in-the-loop section below)
The professor asked for real emails: the Excel will contain REAL MESA addresses; the app must email those creators through **Gmail (OAuth)**, read their email replies, and respond **automatically** under the same fee and reply rules (one clarification, one reminder, escalations to the manager_email, one summary). Resend is no longer used for real emails (no domain).
- **Sending is automatic** (user's decision). Keep a **"Pause all sending"** switch (everything queues while paused; NO admin key since 2026-12-01 by the owner's decision, the page asks to confirm a pause; Connect Gmail still needs ADMIN_SECRET) and a **test mode** that only sends to addresses in `TEST_ALLOWLIST` (others are held). Live mode sends to the real addresses in the sheet.
- **Reply tester** only works in test mode and on SIMULATED uploads, so pasted text can never trigger email to a real creator. Simulation mode is unchanged and never sends.
- **Account:** try the MESA Workspace Gmail first (Internal audience); fall back to a personal Gmail (External, Testing → 7-day refresh token).
- **Scopes:** `gmail.send` + `gmail.readonly`. `gmail.readonly` technically allows reading the whole mailbox; the CODE must only ever open threads the app created (thread IDs saved when sending), never list the inbox. Matching order (user's decision 2026-12-01): (1) thread IDs the app saved when sending; (2) fallback: a narrow Gmail search per OPEN invitation for the exact `[INV-xxx]` in the subject AND from the creator's exact address. Gmail search is not exact, so code re-checks headers (From address equals the creator's, Subject contains the exact `[INV-xxx]` token) and acts ONLY on exact matches; non-matches are ignored. What the fallback lets the app see: the IDs of messages that search returns, the From/Subject/Date headers of those messages (to re-check), and the full text only of exact matches.
- **Timer:** an outside timer (cron-job.org) calls a protected endpoint every 5 minutes; the Vercel daily cron stays as a backup; opening the dashboard also runs a check; the dashboard shows "last check: X minutes ago".
- **Waits:** two adjustable settings per upload, in minutes or hours: reminder wait (starting value 45 min) and no-reply wait after the reminder (starting value 60 min). Starting values only; the user will change them after hearing from the professor. Never hardcode 24 hours.
- **Build order, stop after each step for the user's OK:** (1) Gmail connection, (2) sending, (3) reading replies, (4) timer and waits, (5) tests. Testing order: automated tests with a fake Gmail (quoted text, auto-replies, bounces, duplicate messages, "12k", above-max, exclusivity, unclear, "please don't email me again"), then a real test with only 2–3 of the user's own addresses in test mode, then live. Step 1 starts only after the user confirms the Google setup is done.
- **Went live 2026-12-01** (user wrote "go live"): `SEND_MODE=live` set in Vercel production. Gmail connected as the user's MESA Workspace account. The own-address real test (step c) had not been run before going live; a one-address check was run right after.
- OAuth client ID/secret live in Vercel env vars; the refresh token is stored encrypted in the database (key only in Vercel env). Never in the repo.

## HUMAN-IN-THE-LOOP EMAIL (original exam decision — superseded by GMAIL AUTOMATION above)
No email is sent automatically. Every email the system would send appears on the dashboard as a DRAFT showing: To (the real address from the sheet), subject, body, and the invitation it belongs to. Under each draft: "Send" and "Edit" buttons. A "Send all" button is also allowed (user's addition for 12-15 creators). Only when a human clicks Send is the email delivered, via Resend, to the TEST_EMAIL env address (the user's own address), because this is an exam. Show clearly "Delivered to test inbox, would go to <real address>". Mark each draft as Draft / Sent / Failed. A failed send must never crash the app; the draft stays visible and can be retried.

## EMAIL FORMATS
- EVERY email subject starts with the invite ID, e.g. "[INV-001] Collaboration offer".
- Offer email: the campaign, deliverables, post_deadline and the standard fee for that creator.
- Escalation to the manager, one per invitation needing her decision, subject exactly: `ESCALATION [INV-004]` (body: what the creator asked for, in their own words).
- When ALL invitations are settled (CONFIRMED / DECLINED / NO_RESPONSE / ESCALATED), ONE summary email, subject exactly: `Creator outreach summary`. One line per invitation, exactly:
  ```
  INV-001 | CONFIRMED | 12000
  INV-002 | DECLINED | -
  INV-003 | NO_RESPONSE | -
  INV-004 | ESCALATED | -
  ```
- "Settled" means the status is decided, not that an email was sent. The summary is drafted once, never duplicated, even if the check runs twice.

## HOW REPLIES ENTER THE APP (updated 2026-12-01 for Gmail automation)
Real creator replies arrive **by email** and are read automatically on every check (see GMAIL AUTOMATION). Two extra ways remain: (a) the **Reply tester** (paste a reply for a chosen invitation) — only in test mode or on SIMULATED uploads, so pasted text can never email a real creator; (b) **Simulation mode**, clearly labelled SIMULATED everywhere, feeding sample replies (agree, ask for more, above-max, exclusivity, unclear, silence); it never sends. Simulated results are never mixed with real ones. Two adjustable waits (reminder; no reply after the reminder), plus a "Send reminder now" button.
_Original text (replaced): "Real creator inboxes are not part of grading. Replies enter through (a) a Reply tester … and (b) a Simulation mode …"_

## FEATURES (core first; extras must never touch core logic)
Core: file validation, offers, reply handling, escalations, the one summary, all sent automatically through Gmail (test mode / Pause / go-live safety). _(Originally: "human Send"; replaced by Gmail automation.)_
Extras in this order (5 was skipped by the user's decision): (1) live status board, one row per invitation in plain English; (2) per-invitation timeline of every email with the reason for each decision (e.g. "asked 13,000, max 14,000, so agreed"); (3) plain-language file errors; (4) results download/copy in the exact summary format; (5) before/after panel using ONLY real timestamps captured by the app, no invented numbers.

UI: one page, modern and polished, easy for a non-technical manager: one upload button, clear progress, status board, emails below (Draft / Sent / Failed / Held). Also expose the upload as a plain HTTP endpoint returning structured JSON (statuses, errors, drafts), as the user doesn't know whether the grader reads the screen or a response (assumption, marked as such in README).

## STACK AND RULES
Next.js on Vercel, Neon Postgres (all state in the database, nothing in memory, every action safe to repeat), OpenAI, **Gmail API (OAuth)** for sending and reading, an outside timer (cron-job.org) plus Vercel daily cron, GitHub public repo. The app is a public link with no login. Keep secrets in env vars (DATABASE_URL, OPENAI_API_KEY, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GMAIL_TOKEN_KEY, ADMIN_SECRET, CRON_SECRET; settings TEST_ALLOWLIST, SEND_MODE), never in the repo. _(Resend, RESEND_API_KEY and TEST_EMAIL were used before Gmail automation and are no longer used for sending.)_ Short README and a .env.example. Keep code simple and clean; the repo must match what is deployed.

## DECISIONS CONFIRMED BY THE USER (2026-11-30)
1. **Database:** a new Neon project "glowleaf-outreach" created in the user's connected Neon account. DATABASE_URL lives only in local `.env` / Vercel env.
2. **Summary recipients:** still ONE summary draft; every distinct manager_email in the batch goes in its To field.
3. **Fee below standard:** if a creator clearly agrees to a specific fee below standard_fee, CONFIRMED at their lower fee.
4. **Re-upload:** every upload creates a new, separate batch with its own drafts and summary. Nothing is overwritten. Dashboard shows the latest batch; older batches stay selectable.

## PHASES (stop after each for the user's OK)
1. Project setup, database, CLAUDE.md, README skeleton.
2. Excel parsing and full validation with clear errors, tested against the template and against each bad-file case.
3. Offer drafts, status model, fee-rule code with automated tests, including above-max and "12k" cases.
4. Reply handling (OpenAI classification + code decisions), reminder, escalation drafts, summary draft, safe to repeat.
5. Dashboard: upload, status board, drafts with Send/Edit, Resend delivery, failure handling.
6. Reply tester, Simulation mode, timeline, download, before/after panel.
7. Deploy to Vercel, test the live link in a private window, final checklist for all 7 graded items.

## ENGINEERING NOTES (for whoever works on this repo)
- Pure logic (fee rules, fee parsing, validation, decisions) lives in `src/lib/` with no DB or network imports, so it is unit-testable with `npm test` (Vitest).
- Database schema lives in `db/schema.sql`; apply it with `npm run db:migrate`. Every table is created with `IF NOT EXISTS` so the migration is safe to repeat.
- File validation: `src/lib/workbook.ts` (`parseWorkbook`) never throws; it returns `{ ok, creators, invitations, errors[] }` with errors as `{ sheet, row, column, problem }`. If `ok` is false, draft nothing. Extra checks beyond the brief (invalid email format, duplicate creator_id, zero/negative/decimal fee, empty campaign/deliverables/post_deadline) are listed in README. Fees in the SHEET must be plain numbers (`10000` or `10,000`); "12k" parsing is for replies only.
- Test fixtures: `tests/fixtures.ts` builds them; `npm run fixtures` writes them to `fixtures/`. The template fixture uses only the brief's example row.
- Rules engine: `src/lib/rules.ts` (`decideReply`, `decideSilence`) is pure and returns `{ next, email, reason, changed }`. All fee/status logic lives there; never put decisions in the OpenAI prompt or the UI. `src/lib/fees.ts` parses fees; `src/lib/emails.ts` builds every email text; `src/lib/batches.ts` persists batches and offer drafts.
- Phase 3 interpretations (in README): plain "yes" confirms at the fee on the table; "more" with no amount = unclear; one reminder per invitation in total; the wait clock starts at the actual Send time of our latest email; summary body is only the lines; no email on a creator decline or on a second unclear reply.
- DB tests (`tests/db.test.ts`) hit the real Neon DB and delete only the batches they create. Neon can take a few seconds to wake up, hence the 30s timeout; the live app must retry/handle this gracefully (phase 5).
- Phase 4 rules from the user: if OpenAI fails or returns anything unreadable, do NOT guess; keep AWAITING_REPLY, show a clear message, allow Retry (`processReply(replyId)`). Code must never go above max_fee whatever the creator writes (tested, incl. an exhaustive check). Simplest approach only; no new libraries or features beyond this file.
- `src/lib/classify.ts`: OpenAI returns `{intent, fee_text, wants_exclusivity_or_ad_rights}` via strict JSON schema; `parseClassification` rejects anything else; `toReplyClassification` parses the fee with code (unreadable fee, or a fee the model missed → unclear). Tests use a stand-in classifier; the real OpenAI call is only exercised when OPENAI_API_KEY is set.
- `src/lib/workflow.ts`: `handleReply`, `processReply`, `runSilenceCheck` (force = "Send reminder now"), `maybeDraftSummary`, `setReminderWait`. Unsubscribe closes all of that creator's invitations in the batch. Phase 5 Send must refuse to send to an unsubscribed creator.
- Within-max asks: the user said "do what is according to brief" → kept immediate CONFIRMED ("agree at that fee"); a revised offer at max waits for the creator's yes.
- Phase 5: `src/lib/send.ts` (`sendDraft` claims via `sending_at` so double clicks send once; refuses unsubscribed creators and stale reminders; failures → state 'failed' + retry), `src/lib/view.ts` (`batchView` = the JSON shape for UI and API), `src/lib/api.ts` (`safe()` wraps every route; DB unreachable → 503 friendly JSON), `src/lib/db.ts` (15 s timeout + one retry via `neonConfig.fetchFunction`). Only the body is editable (subjects keep the required formats). `vercel.json` pins region `pdx1` = AWS us-west-2 where Neon lives. Don't run `next build` while `next dev` is running (they share `.next`).
- Phase 6 (extras; core lib untouched except view.ts presentation): `src/lib/simulate.ts` (separate mode='simulated' batch, sample creators from the template row, labelled sample replies, emails only marked sent; send routes refuse simulated batches), Reply tester (`POST /api/replies`, real OpenAI classifier, real batches only), reminder controls (`PATCH /api/batches/:id`, `POST /api/batches/:id/remind`), timeline/results/failed_replies built in `view.ts`. No cron: Hobby cron is daily only; the check runs on every batch view and the dashboard refreshes every 60 s. Before/after panel skipped by the user.
- Deployed: Vercel project glowleaf-creator-outreach (connected to the GitHub repo; pushes to main deploy production), region pdx1, URL https://glowleaf-creator-outreach-delta.vercel.app.
- Gmail automation code: `src/lib/google.ts` + `gmail-account.ts` (OAuth, encrypted refresh token), `gmail.ts` (client, MIME, quote stripping, auto-reply/bounce detection, exact fallback re-check), `settings.ts` (SEND_MODE / TEST_ALLOWLIST / Pause / check lock), `send.ts` (outbox: claim → Gmail; held in test mode; 3 auto retries), `inbox.ts` (own threads + narrow fallback; `gmail_messages` table = each Gmail message once), `automation.ts` (`runCheck`: read → silence → send; one at a time). Only `batches.automated = true` uploads (made after the automation existed) are sent/checked. Tests use `tests/fake-gmail.ts`; test files run one at a time (shared DB and Pause switch). `src/lib/db.ts` sets a 2 s per-address connect timeout (laptop → US DB) and retries twice.
- Every write that could be repeated (drafting an email, drafting the summary) is guarded by a unique constraint in the database, not by in-memory checks.
