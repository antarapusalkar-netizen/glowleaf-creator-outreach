-- Glowleaf creator outreach schema.
-- Every statement is safe to run again (IF NOT EXISTS), so `npm run db:migrate` can be repeated.

-- One row per uploaded Excel file. Each upload is its own batch; nothing is overwritten.
-- mode = 'real' or 'simulated' so simulated results are never mixed with real ones.
CREATE TABLE IF NOT EXISTS batches (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at             timestamptz NOT NULL DEFAULT now(),
  file_name              text,
  mode                   text NOT NULL DEFAULT 'real' CHECK (mode IN ('real', 'simulated')),
  is_valid               boolean NOT NULL DEFAULT false,
  errors                 jsonb NOT NULL DEFAULT '[]'::jsonb,
  reminder_wait_minutes  integer NOT NULL DEFAULT 1440,
  all_settled_at         timestamptz
);

-- Rows from the "Creators" sheet, scoped to a batch.
CREATE TABLE IF NOT EXISTS creators (
  batch_id      uuid NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  creator_id    text NOT NULL,
  name          text,
  email         text NOT NULL,
  niche         text,
  standard_fee  integer NOT NULL,
  max_fee       integer NOT NULL,
  PRIMARY KEY (batch_id, creator_id)
);

-- Rows from the "Invitations" sheet plus the negotiation state the code tracks.
-- status is decided by plain code only (see src/lib), never by the AI model.
CREATE TABLE IF NOT EXISTS invitations (
  batch_id              uuid NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  invite_id             text NOT NULL,
  creator_id            text NOT NULL,
  campaign              text,
  deliverables          text,
  post_deadline         text,
  manager_email         text NOT NULL,
  sheet_row             integer,
  status                text NOT NULL DEFAULT 'AWAITING_REPLY',
  agreed_fee            integer,
  offered_fee           integer,
  max_fee_offered       boolean NOT NULL DEFAULT false,
  clarification_asked   boolean NOT NULL DEFAULT false,
  reminder_sent_at      timestamptz,
  unsubscribed          boolean NOT NULL DEFAULT false,
  last_outbound_at      timestamptz,
  settled_at            timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (batch_id, invite_id),
  FOREIGN KEY (batch_id, creator_id) REFERENCES creators(batch_id, creator_id)
);

-- Every email the system would send. Nothing is sent until a human clicks Send.
-- dedupe_key + UNIQUE makes drafting safe to repeat (e.g. 'summary', 'offer', 'reminder').
CREATE TABLE IF NOT EXISTS emails (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id       uuid NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  invite_id      text,
  kind           text NOT NULL,
  dedupe_key     text NOT NULL,
  to_address     text NOT NULL,
  subject        text NOT NULL,
  body           text NOT NULL,
  state          text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'sent', 'failed')),
  last_error     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  sent_at        timestamptz,
  UNIQUE (batch_id, dedupe_key)
);

-- Creator replies entered via the Reply tester or Simulation mode.
CREATE TABLE IF NOT EXISTS replies (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id        uuid NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  invite_id       text NOT NULL,
  body            text NOT NULL,
  source          text NOT NULL CHECK (source IN ('manual', 'simulated')),
  classification  jsonb,
  received_at     timestamptz NOT NULL DEFAULT now()
);

-- Timeline: every step with the plain-English reason for each decision.
CREATE TABLE IF NOT EXISTS events (
  id          bigserial PRIMARY KEY,
  batch_id    uuid NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  invite_id   text,
  at          timestamptz NOT NULL DEFAULT now(),
  kind        text NOT NULL,
  message     text NOT NULL
);

CREATE INDEX IF NOT EXISTS emails_batch_idx  ON emails (batch_id, created_at);
CREATE INDEX IF NOT EXISTS replies_batch_idx ON replies (batch_id, invite_id, received_at);
CREATE INDEX IF NOT EXISTS events_batch_idx  ON events (batch_id, invite_id, at);

-- Changes after the first version (safe to repeat on an existing database).
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS sheet_row integer;
ALTER TABLE invitations ALTER COLUMN status SET DEFAULT 'AWAITING_REPLY';
-- Phase 4: a reply is "claimed" when processed; if OpenAI fails it is released with the error so it can be retried.
ALTER TABLE replies ADD COLUMN IF NOT EXISTS processed_at timestamptz;
ALTER TABLE replies ADD COLUMN IF NOT EXISTS error text;
-- Phase 5: sending. sending_at = a send is in progress (makes a double click send one email only).
ALTER TABLE emails ADD COLUMN IF NOT EXISTS sending_at timestamptz;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS delivered_to text;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS edited_at timestamptz;

-- Gmail step 1: the one connected Gmail account (refresh token encrypted with GMAIL_TOKEN_KEY) and one-time sign-in states.
CREATE TABLE IF NOT EXISTS gmail_account (
  id                 integer PRIMARY KEY CHECK (id = 1),
  email              text NOT NULL,
  refresh_token_enc  text NOT NULL,
  connected_at       timestamptz NOT NULL DEFAULT now(),
  last_ok_at         timestamptz,
  last_error         text
);
CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash  text PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Gmail step 2: sending through Gmail. 'held' = not sent because test mode is on and the address is not on TEST_ALLOWLIST.
ALTER TABLE emails DROP CONSTRAINT IF EXISTS emails_state_check;
ALTER TABLE emails ADD CONSTRAINT emails_state_check CHECK (state IN ('draft', 'sent', 'failed', 'held'));
ALTER TABLE emails ADD COLUMN IF NOT EXISTS gmail_message_id text;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS gmail_thread_id text;
-- Where the creator last replied, so our response joins that conversation.
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS reply_thread_id text;
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS last_inbound_message_id text;
-- One row of app-wide state: the Pause switch, the check lock and the last check.
CREATE TABLE IF NOT EXISTS app_state (
  id                integer PRIMARY KEY CHECK (id = 1),
  paused            boolean NOT NULL DEFAULT false,
  lock_until        timestamptz,
  last_check_at     timestamptz,
  last_check_note   text,
  last_check_error  text
);
INSERT INTO app_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
-- Only uploads made after Gmail automation was switched on are sent/checked automatically; older uploads stay as they were.
ALTER TABLE batches ADD COLUMN IF NOT EXISTS automated boolean NOT NULL DEFAULT false;

-- Gmail step 3: reading replies. Every Gmail message the app looks at is recorded once (primary key = Gmail ID),
-- so nothing is ever processed twice. outcome: reply / own / auto_reply / bounce / unmatched / empty / not_exact.
ALTER TABLE replies DROP CONSTRAINT IF EXISTS replies_source_check;
ALTER TABLE replies ADD CONSTRAINT replies_source_check CHECK (source IN ('manual', 'simulated', 'email'));
CREATE TABLE IF NOT EXISTS gmail_messages (
  gmail_message_id  text PRIMARY KEY,
  batch_id          uuid REFERENCES batches(id) ON DELETE CASCADE,
  invite_id         text,
  thread_id         text,
  from_address      text,
  subject           text,
  snippet           text,
  outcome           text NOT NULL,
  via               text,
  seen_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gmail_messages_batch_idx ON gmail_messages (batch_id, outcome);
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS delivery_problem text;

-- Gmail step 4: two adjustable waits per upload (starting values 45 min before the reminder, 60 min after it).
ALTER TABLE batches ADD COLUMN IF NOT EXISTS no_reply_wait_minutes integer NOT NULL DEFAULT 60;
ALTER TABLE batches ALTER COLUMN reminder_wait_minutes SET DEFAULT 45;
