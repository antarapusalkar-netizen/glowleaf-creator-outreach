// Google OAuth + Gmail helpers using plain fetch (no Google library).
// Pure functions: every network call takes a `fetchFn` so tests can use a fake Google.
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const GMAIL_SCOPES = ["https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/gmail.readonly"];
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";

export class GoogleError extends Error {
  constructor(
    message: string,
    public code: "not_configured" | "reconnect_needed" | "google_error" | "bad_state" = "google_error",
  ) {
    super(message);
  }
}

type FetchFn = typeof fetch;

function clientConfig() {
  const id = process.env.GOOGLE_CLIENT_ID;
  const secret = process.env.GOOGLE_CLIENT_SECRET;
  if (!id || !secret) throw new GoogleError("Google is not configured (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET missing).", "not_configured");
  return { id, secret };
}

// ---------- refresh-token encryption (AES-256-GCM; key only in env) ----------
function tokenKey(): Buffer {
  const raw = process.env.GMAIL_TOKEN_KEY;
  if (!raw) throw new GoogleError("GMAIL_TOKEN_KEY is not configured.", "not_configured");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new GoogleError("GMAIL_TOKEN_KEY must be 32 bytes, base64-encoded.", "not_configured");
  return key;
}

export function encryptSecret(plain: string, key = tokenKey()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

export function decryptSecret(sealed: string, key = tokenKey()): string {
  const buf = Buffer.from(sealed, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8");
}

// ---------- admin key (protects Connect, since the app has no login) ----------
export function adminKeyMatches(given: unknown): boolean {
  const expected = process.env.ADMIN_SECRET;
  if (!expected || typeof given !== "string" || !given) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export const newState = () => randomBytes(24).toString("base64url");
export const hashState = (s: string) => createHash("sha256").update(s).digest("hex");

// ---------- OAuth ----------
export function buildAuthUrl(state: string, redirectUri: string): string {
  const { id } = clientConfig();
  const p = new URLSearchParams({
    client_id: id,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPES.join(" "),
    access_type: "offline", // needed for a refresh token
    prompt: "consent", // always show consent so Google returns a refresh token
    include_granted_scopes: "true",
    state,
  });
  return `${AUTH_URL}?${p.toString()}`;
}

async function postToken(body: Record<string, string>, fetchFn: FetchFn) {
  const { id, secret } = clientConfig();
  let res: Response;
  try {
    res = await fetchFn(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...body, client_id: id, client_secret: secret }).toString(),
    });
  } catch {
    throw new GoogleError("Could not reach Google. Please try again.");
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    if (json.error === "invalid_grant") throw new GoogleError("The Gmail connection has expired or was revoked. Please reconnect Gmail.", "reconnect_needed");
    throw new GoogleError(`Google refused the request (${String(json.error ?? res.status)}).`);
  }
  return json;
}

export async function exchangeCode(code: string, redirectUri: string, fetchFn: FetchFn = fetch) {
  const j = await postToken({ code, redirect_uri: redirectUri, grant_type: "authorization_code" }, fetchFn);
  const granted = String(j.scope ?? "").split(" ");
  const missing = GMAIL_SCOPES.filter((s) => !granted.includes(s));
  if (missing.length) throw new GoogleError(`Both Gmail permissions are needed; missing: ${missing.map((m) => m.split("/").pop()).join(", ")}. Please connect again and tick both boxes.`);
  if (typeof j.refresh_token !== "string") throw new GoogleError("Google did not return a long-lived token. Please connect again.");
  return { refreshToken: j.refresh_token, accessToken: String(j.access_token) };
}

export async function refreshAccessToken(refreshToken: string, fetchFn: FetchFn = fetch): Promise<string> {
  const j = await postToken({ refresh_token: refreshToken, grant_type: "refresh_token" }, fetchFn);
  if (typeof j.access_token !== "string") throw new GoogleError("Google did not return an access token.");
  return j.access_token;
}

/** Which Gmail address is connected (needs gmail.readonly). */
export async function gmailProfile(accessToken: string, fetchFn: FetchFn = fetch): Promise<string> {
  let res: Response;
  try {
    res = await fetchFn(`${GMAIL_API}/profile`, { headers: { authorization: `Bearer ${accessToken}` } });
  } catch {
    throw new GoogleError("Could not reach Gmail. Please try again.");
  }
  const j = (await res.json().catch(() => ({}))) as { emailAddress?: string; error?: { message?: string } };
  if (!res.ok || !j.emailAddress) throw new GoogleError(`Gmail refused the request (${j.error?.message ?? res.status}).`);
  return j.emailAddress;
}
