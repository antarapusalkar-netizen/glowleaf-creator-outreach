// The one connected Gmail account, stored in Postgres. The refresh token is encrypted (key only in env).
import { getSql } from "./db";
import {
  GoogleError,
  buildAuthUrl,
  decryptSecret,
  encryptSecret,
  exchangeCode,
  gmailProfile,
  hashState,
  newState,
  refreshAccessToken,
} from "./google";

type FetchFn = typeof fetch;

/** Starts a connection: stores a one-time state (10 minutes) and returns Google's consent URL. */
export async function startConnect(redirectUri: string) {
  const state = newState();
  const sql = getSql();
  await sql`DELETE FROM oauth_states WHERE created_at < now() - interval '1 hour'`;
  await sql`INSERT INTO oauth_states (state_hash) VALUES (${hashState(state)})`;
  return buildAuthUrl(state, redirectUri);
}

/** Google redirected back: check state, swap code for tokens, read the address, save encrypted. */
export async function finishConnect(code: string, state: string, redirectUri: string, fetchFn: FetchFn = fetch) {
  const sql = getSql();
  const used = await sql`
    DELETE FROM oauth_states WHERE state_hash = ${hashState(state)} AND created_at > now() - interval '10 minutes' RETURNING 1`;
  if (!used.length) throw new GoogleError("This sign-in link has expired or was already used. Please click Connect Gmail again.", "bad_state");

  const { refreshToken, accessToken } = await exchangeCode(code, redirectUri, fetchFn);
  const email = await gmailProfile(accessToken, fetchFn);
  await sql`
    INSERT INTO gmail_account (id, email, refresh_token_enc, connected_at, last_ok_at, last_error)
    VALUES (1, ${email}, ${encryptSecret(refreshToken)}, now(), now(), NULL)
    ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, refresh_token_enc = EXCLUDED.refresh_token_enc,
      connected_at = now(), last_ok_at = now(), last_error = NULL`;
  return email;
}

/** A fresh access token for the connected account. Records the error if the connection is dead. */
export async function getAccessToken(fetchFn: FetchFn = fetch): Promise<{ accessToken: string; email: string }> {
  const sql = getSql();
  const [row] = await sql`SELECT email, refresh_token_enc FROM gmail_account WHERE id = 1`;
  if (!row) throw new GoogleError("Gmail is not connected yet.", "reconnect_needed");
  try {
    const accessToken = await refreshAccessToken(decryptSecret(row.refresh_token_enc), fetchFn);
    await sql`UPDATE gmail_account SET last_ok_at = now(), last_error = NULL WHERE id = 1`;
    return { accessToken, email: row.email };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown Gmail error.";
    await sql`UPDATE gmail_account SET last_error = ${message} WHERE id = 1`;
    throw err;
  }
}

/** What the dashboard shows. check=true makes a live call to Gmail. Never returns a token. */
export async function gmailStatus(check = false, fetchFn: FetchFn = fetch) {
  const sql = getSql();
  const [row] = await sql`SELECT email, connected_at, last_ok_at, last_error FROM gmail_account WHERE id = 1`;
  const configured = !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GMAIL_TOKEN_KEY && process.env.ADMIN_SECRET);
  if (!row) return { ok: true, configured, connected: false as const };
  let liveCheck: { ok: boolean; message: string } | null = null;
  if (check) {
    try {
      const { accessToken } = await getAccessToken(fetchFn);
      const email = await gmailProfile(accessToken, fetchFn);
      liveCheck = { ok: true, message: `Gmail answered: connected as ${email}.` };
    } catch (err) {
      liveCheck = { ok: false, message: err instanceof Error ? err.message : "Gmail check failed." };
    }
  }
  const [fresh] = await sql`SELECT last_ok_at, last_error FROM gmail_account WHERE id = 1`;
  return {
    ok: true,
    configured,
    connected: true as const,
    email: row.email as string,
    connected_at: row.connected_at as string,
    last_ok_at: fresh.last_ok_at as string | null,
    last_error: fresh.last_error as string | null,
    live_check: liveCheck,
  };
}
