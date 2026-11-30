# Glowleaf Skincare: Creator Outreach

MESA Term 2 mid-term. The brand manager uploads one Excel file of creators and invitations. The app drafts every offer, handles replies under fixed fee rules, escalates what needs a human, and drafts one summary when every invitation is settled. **No email is sent until a human clicks Send.**

> Status: **Phase 4 (reply handling, reminder, escalation, summary) done.** Later sections are placeholders, filled in as each phase is built and tested.

- Live app: _TBD (phase 7)_
- Demo video: _TBD_

## How it works
_TBD (phases 2-6)._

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

## HTTP API
_TBD (phase 5)._ **Assumption:** the upload is also exposed as a plain HTTP endpoint returning JSON, because it is not known whether the grader reads the screen or a response.

## Decisions and assumptions
- Every upload is a separate batch; nothing is overwritten.
- One summary draft per batch, addressed to every distinct `manager_email` in the file.
- A creator who clearly agrees to a fee below `standard_fee` is CONFIRMED at that lower fee.
- A creator who asks not to be emailed again gets no more emails and shows as DECLINED.
- Sent emails go to `TEST_EMAIL`, not the creator's real address (exam safety).
- Default reminder wait is 24 hours (1440 minutes). This is a placeholder default, adjustable in the app.

## Run locally
```bash
cp .env.example .env    # fill in the four values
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
| `TEST_EMAIL` | Address that receives every sent email. |

## Stack
Next.js (App Router) on Vercel, Neon Postgres, OpenAI, Resend, Vitest.
