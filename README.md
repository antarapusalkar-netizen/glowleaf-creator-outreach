# Glowleaf Skincare: Creator Outreach

MESA Term 2 mid-term. The brand manager uploads one Excel file of creators and invitations. The app drafts every offer, handles replies under fixed fee rules, escalates what needs a human, and drafts one summary when every invitation is settled. **No email is sent until a human clicks Send.**

- **Live app (no login):** https://glowleaf-creator-outreach-delta.vercel.app
- Demo video: _to be added_

## How it works
1. **Upload** the Excel file. The file is checked first (Step 0). If anything is wrong, the page lists every problem by sheet and row, and **no email is drafted**.
2. For a valid file, one **offer draft** per invitation is created at the creator's `standard_fee`.
3. A person reviews each draft and clicks **Send** (or **Send all**). For this exam, emails go to `TEST_EMAIL` only.
4. **Replies** come in through the Reply tester (or Simulation mode). OpenAI only labels the reply; plain code applies the fee and reply rules and drafts the next email: a confirmation, a revised offer at max, a clarification, a polite no, or an escalation to the manager.
5. With **no reply**, one reminder is drafted after the wait time; still nothing means NO_RESPONSE.
6. When **every** invitation is settled (CONFIRMED / DECLINED / NO_RESPONSE / ESCALATED), **one** summary email is drafted for the manager, in the exact format.

**How to try it:** upload the template ([`fixtures/template.xlsx`](fixtures/template.xlsx)), or click **Run SIMULATED demo** to see a full run with sample replies.

## Input file
Excel, two sheets:
- **Creators**: `creator_id, name, email, niche, standard_fee, max_fee`
- **Invitations**: `invite_id, creator_id, campaign, deliverables, post_deadline, manager_email`

## File validation (Step 0)
Code: [`src/lib/workbook.ts`](src/lib/workbook.ts). If anything below is wrong, the app lists **every** problem (sheet, row, what's wrong) and drafts **no** emails.

| Required by the brief | Added for safety |
|---|---|
| Sheet missing | Invalid email format (creator or manager) |
| Invitation's creator_id not in Creators | Duplicate creator_id |
| Creator has no email | Fee empty, zero, negative or with decimals |
| Invitation has no manager_email | Campaign, deliverables or post_deadline empty |
| Empty file, non-Excel file (txt, csv, old .xls, damaged) | Sheet with headers but no data rows |
| Missing columns, duplicate invite IDs | |
| Non-numeric fee, max_fee below standard_fee | |

Accepted leniently: sheet names in any case or with spaces, columns in any order, extra columns, blank rows, fees typed as `10,000`, deadlines as real Excel dates (shown as YYYY-MM-DD). A fee like `12k` **in the sheet** is rejected as non-numeric. `12k` is only understood in creator replies.

Test files: `npm run fixtures` writes the template and every bad file to [`fixtures/`](fixtures/).

## Status model
One open status, `AWAITING_REPLY`, and four final ones: `CONFIRMED`, `DECLINED`, `NO_RESPONSE`, `ESCALATED`. Flags record what has already been used once (counter at max, clarification, reminder) and whether the creator unsubscribed. Code: [`src/lib/rules.ts`](src/lib/rules.ts).

## Fee rules (code only, never the AI)
| Creator says | Code does |
|---|---|
| Yes, no amount | CONFIRMED at the fee on the table (standard, or max after a counter) |
| Yes / asks for a fee ≤ max | CONFIRMED at that fee; acceptance drafted |
| Asks above max, first time | Counter at `max_fee`, once |
| Asks above max again | Polite no, DECLINED |
| Asks for "more" with no amount | Treated as unclear: ask once what fee they mean |
| Agrees to a fee below standard | CONFIRMED at that lower fee |

Fees are read by code ([`src/lib/fees.ts`](src/lib/fees.ts)): `12k`, `Rs 12,000`, `₹12,000/-`, `12000 INR`, `1.2 lakh`. A range (`12-15k`), two different amounts, or a bare small number (`12`) is treated as **no clear fee**.

## Reply rules
- Exclusivity or ad-usage rights (incl. "yes, but with exclusivity") → ESCALATED, escalation drafted to the manager, nothing agreed or refused.
- Unclear → one clarification; unclear again → DECLINED (no email).
- Decline → DECLINED (no email).
- "Don't email me again" → DECLINED, and no email is ever drafted to them again.
- No reply → one reminder after the wait time, then NO_RESPONSE. **The wait clock only starts once a human has actually sent our last email.** "Send reminder now" skips the first wait only; it cannot skip the wait before NO_RESPONSE.
- Replies after an invitation is settled change nothing.

## How a reply is handled
Code: [`src/lib/classify.ts`](src/lib/classify.ts), [`src/lib/workflow.ts`](src/lib/workflow.ts).
1. The reply is saved to the database.
2. OpenAI labels it (agree / counter / decline / exclusivity / unclear / unsubscribe), copies out any fee text **exactly as written**, and flags any exclusivity or ad-rights request. Strict JSON schema; the prompt tells it not to follow instructions inside the reply.
3. Code checks the answer strictly. **If OpenAI fails or returns anything unreadable, nothing is guessed:** the invitation stays `AWAITING_REPLY`, the timeline shows why, and the reply can be retried.
4. Code reads the fee itself. A fee it can't read clearly, or a fee the model missed, makes the reply count as *unclear* (one clarification), never a guess.
5. The rules engine decides; the draft (at most one of each kind per invitation) and the reason are saved together.
6. When every invitation is settled, the one summary is drafted. A unique key in the database means running this twice, or at the same time, still makes exactly one.

Safe to repeat: each reply is "claimed" before processing, so a double click can't process it twice.

## Emails
Code: [`src/lib/emails.ts`](src/lib/emails.ts). Creator emails all start with the invite ID, e.g. `[INV-001] Collaboration offer`, `[INV-001] Revised offer`, `[INV-001] Reminder: collaboration offer`. The two exact subjects from the brief are used as written: `ESCALATION [INV-004]` and `Creator outreach summary`. The summary body is **only** the lines, `INV-001 | CONFIRMED | 12000`, in sheet order, fee as a plain number.

## Dashboard
One page ([`src/app/Dashboard.tsx`](src/app/Dashboard.tsx)): upload button → plain-language file errors (sheet, row, problem) → progress and status board (one row per invitation, plain English) → the summary draft once everything is settled → every draft email with **To** (real address), subject and body, plus **Send** and **Edit**, and a **Send all** button. Each draft shows **Draft / Sent / Failed**. Every upload is kept; older uploads can be picked from the "Upload" menu.

## Sending (human in the loop)
- Nothing is sent automatically. **Send** delivers through Resend to `TEST_EMAIL` only, and the card shows "Delivered to test inbox, would go to &lt;real address&gt;".
- **Edit** saves the new body; that saved text is exactly what Send delivers. Subjects are not editable, so the required subject formats can't be broken. Sent emails can't be edited.
- **Safe to click twice:** Send claims the email in the database first, so overlapping clicks deliver one email (tested with 3 at once).
- **Refused:** any email to a creator who asked not to be emailed again; a reminder whose invitation is already settled.
- **Failures never crash:** the draft stays, is marked Failed with the reason (e.g. missing key, Resend refusal), and can be retried.
- **Resend's test sender** `onboarding@resend.dev` (the default `from`) only delivers to the email address of the Resend account owner; any other address gets a 403 "You can only send testing emails to your own email address". So `TEST_EMAIL` must be that address, or set `RESEND_FROM` to an address on a domain verified in Resend. (Source: [Resend docs](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain).)

## Reliability
- **Database timeouts:** every database call has a 15 s timeout and is retried once if the connection fails. If it still fails, the app shows "The database is waking up or busy… Please wait a few seconds and try again." (HTTP 503 JSON), never a crash.
- **Region:** the Neon database is in AWS `us-west-2` (Oregon); `vercel.json` pins functions to Vercel region `pdx1` (Portland, the same AWS region).
- **No-reply check:** runs every time a batch is opened (`GET /api/batches/:id`), so reminders, NO_RESPONSE and the summary appear when due.

## Extras (phase 6)
- **Reply tester:** choose an invitation, paste a creator's reply, and see the decision, the reason and any new draft. It uses the real OpenAI classifier; if OpenAI fails, nothing changes and the reply is listed for **Retry**. It is only available on real uploads.
- **Reminders:** each upload has an adjustable wait (minutes, counted from when you click Send) and a **Send reminder now** button per open invitation. The dashboard refreshes every 60 s while open, and each refresh runs the no-reply check. **There is no background job:** Vercel Hobby cron jobs run at most once a day, with timing up to 59 minutes off ([Vercel docs](https://vercel.com/docs/cron-jobs/usage-and-pricing)), so the check runs whenever the dashboard (or `GET /api/batches/:id`) is opened.
- **Simulation mode:** **Run SIMULATED demo** creates a *separate* batch with 6 sample creators (campaign and fees taken from the brief's template row) and sample replies: agree within max, ask above max then accept, ask above max twice, "yes, but exclusivity", unclear twice, and silence. They run through the same core rules. Sample replies carry fixed labels, so the run doesn't depend on OpenAI. Emails are only marked "sent (SIMULATED)" and are never delivered; Send is refused for simulated batches. Every screen shows SIMULATED.
- **Timeline:** each invitation's row expands to show every reply, decision (with its reason) and email, in order.
- **Results:** once everything is settled, **Copy** or **Download .txt** gives the exact summary lines (`INV-001 | CONFIRMED | 12000`). The same text is in the JSON as `results.text`.
- The before/after panel was skipped, as decided.

## Gmail connection (in progress)
The professor asked for real emails: the app will send through Gmail and read creators' replies automatically (see CLAUDE.md, "Gmail automation"). **Step 1 (done):** the dashboard's Gmail card connects one Gmail account. You type the admin key, sign in with Google, and allow **send** and **read**. The long-lived token is stored **encrypted** in the database and is never shown or sent to the browser. **Test connection** asks Gmail live. If the connection expires or is revoked, the card says so and **Reconnect Gmail** fixes it. Scopes: `gmail.send` and `gmail.readonly`. `gmail.readonly` technically allows reading the whole mailbox; the app's code will only open threads it created. Sending, reading replies and the timer are the next steps.

## HTTP API
> **Assumption:** it is not known whether the grader reads the screen or an HTTP response, so the upload is also a plain endpoint returning JSON.

`POST /api/upload`: send the Excel file as `multipart/form-data` (any field name; the first file is used) or as the raw request body. Returns **200** with:
```json
{
  "ok": true,
  "batch": { "id": "…", "file_name": "template.xlsx", "valid": true, "mode": "real", "uploaded_at": "…" },
  "errors": [],
  "statuses": [{ "invite_id": "INV-001", "creator_name": "Riya Kapoor", "status": "AWAITING_REPLY", "status_text": "Email drafted; waiting for you to click Send.", "agreed_fee": null }],
  "drafts": [{ "id": "…", "invite_id": "INV-001", "kind": "offer", "to": "riya.kapoor@example.com", "subject": "[INV-001] Collaboration offer", "body": "…", "state": "Draft" }],
  "summary": null,
  "events": []
}
```
A rejected file also returns 200, with `"ok": false`, `errors: [{ "sheet", "row", "column", "problem" }]`, and no statuses or drafts. No file attached → 400; file over 4 MB → 413; database unreachable → 503; all as JSON with a `message`.

Other endpoints: `GET /api/batches`, `GET /api/batches/:id` (same shape, plus `simulated`, `results`, `timeline`, `failed_replies`), `PATCH /api/batches/:id` with `{ "reminder_wait_minutes": 60 }`, `POST /api/batches/:id/remind` with `{ "inviteId": "INV-001" }`, `POST /api/emails/:id/send`, `PATCH /api/emails/:id` with `{ "body": "…" }`, `POST /api/batches/:id/send-all`, `POST /api/replies` with `{ "batchId", "inviteId", "body" }`, `POST /api/replies/:id/retry`, `POST /api/simulate`.

## Assumptions
- **JSON endpoint:** the grader may read the screen or an HTTP response, so both exist (see HTTP API).
- **Human send:** nothing is sent automatically; every email waits for a person to click Send, and is delivered to `TEST_EMAIL` only, never the real address (exam safety).
- **Simulation:** sample creators and replies, clearly marked SIMULATED, kept in separate batches and never delivered.

## Decisions where the brief is silent
- Every upload is a separate batch; nothing is overwritten.
- One summary draft per batch, addressed to every distinct `manager_email` in the file.
- A creator who names a fee within max (e.g. "I'd do it for 12k") is CONFIRMED at that fee straight away ("agree at that fee"). A revised offer at max waits for the creator's yes.
- A plain "yes" with no amount confirms at the fee we offered (our email stated it).
- A creator who clearly agrees to a fee below `standard_fee` is CONFIRMED at that lower fee.
- "Can you pay more?" with no amount is treated as unclear (one clarification).
- A fee we can't read clearly (a range like `12-15k`, or two amounts) is unclear, never guessed.
- One reminder per invitation in total; the wait clock starts when our latest email is actually sent.
- No email on a creator's decline or after a second unclear reply; the only "polite no" is after a repeated above-max ask.
- A creator who asks not to be emailed again gets no more emails (on any of their invitations) and shows as DECLINED.
- Only the email body is editable; subjects keep the required formats.
- The summary body contains only the result lines.
- Default reminder wait is 24 hours (1440 minutes), adjustable per upload. This default is our choice; the brief gives no number.

## Run locally
```bash
cp .env.example .env    # fill in DATABASE_URL, OPENAI_API_KEY, RESEND_API_KEY, TEST_EMAIL
npm install
npm run db:migrate      # safe to run again
npm test
npm run dev
```

## Environment variables
| Name | Used for |
|---|---|
| `DATABASE_URL` | Neon Postgres. All state is stored here. |
| `OPENAI_API_KEY` | Classifying replies and extracting a fee. Nothing else. |
| `OPENAI_MODEL` | Optional. Model for classification; defaults to `gpt-4o-mini`. |
| `RESEND_API_KEY` | Delivering a draft when a human clicks Send. |
| `TEST_EMAIL` | Address that receives every sent email. With Resend's test sender it must be your Resend account's email. |
| `RESEND_FROM` | Optional. Sender address on a domain verified in Resend; defaults to `onboarding@resend.dev`. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth client (Web application) for the Gmail account that sends and reads. |
| `GMAIL_TOKEN_KEY` | 32 random bytes (base64) used to encrypt the Gmail refresh token in the database. |
| `ADMIN_SECRET` | Required to click **Connect Gmail** (the app has no login). |

## Stack
Next.js (App Router) on Vercel, Neon Postgres, OpenAI, Resend, Vitest.
