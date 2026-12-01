// Step 1 (Gmail connection) with a FAKE Google: no real network calls.
import "dotenv/config";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getSql } from "@/lib/db";
import { finishConnect, getAccessToken, gmailStatus, startConnect } from "@/lib/gmail-account";
import { GMAIL_SCOPES, GoogleError, adminKeyMatches, buildAuthUrl, decryptSecret, encryptSecret, exchangeCode } from "@/lib/google";

const ENV = { GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "test-secret", GMAIL_TOKEN_KEY: randomBytes(32).toString("base64"), ADMIN_SECRET: "test-admin" };
const saved: Record<string, string | undefined> = {};
const REDIRECT = "http://localhost:3000/api/google/callback";

/** A fake Google: token endpoint + Gmail profile. */
function fakeGoogle(opts: { scope?: string; refreshToken?: string | null; refreshError?: string; email?: string } = {}) {
  const calls: string[] = [];
  const fn = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("oauth2.googleapis.com/token")) {
      const body = new URLSearchParams(String(init?.body));
      if (body.get("grant_type") === "refresh_token" && opts.refreshError) {
        return new Response(JSON.stringify({ error: opts.refreshError }), { status: 400 });
      }
      return new Response(
        JSON.stringify({
          access_token: "fake-access",
          scope: opts.scope ?? GMAIL_SCOPES.join(" "),
          ...(opts.refreshToken === null ? {} : { refresh_token: opts.refreshToken ?? "fake-refresh-token-123" }),
        }),
        { status: 200 },
      );
    }
    if (u.includes("/gmail/v1/users/me/profile")) return new Response(JSON.stringify({ emailAddress: opts.email ?? "tester@example.com" }), { status: 200 });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { fn, calls };
}

beforeAll(() => {
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
});
afterAll(() => {
  for (const k of Object.keys(ENV)) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("token encryption", () => {
  it("round-trips and never stores the plain token", () => {
    const sealed = encryptSecret("my-refresh-token");
    expect(sealed).not.toContain("my-refresh-token");
    expect(decryptSecret(sealed)).toBe("my-refresh-token");
  });
  it("fails on tampering or a different key", () => {
    const sealed = encryptSecret("abc");
    const tampered = Buffer.from(sealed, "base64");
    tampered[tampered.length - 1] ^= 1;
    expect(() => decryptSecret(tampered.toString("base64"))).toThrow();
    expect(() => decryptSecret(sealed, randomBytes(32))).toThrow();
  });
  it("refuses a missing or wrong-size key", () => {
    const k = process.env.GMAIL_TOKEN_KEY;
    process.env.GMAIL_TOKEN_KEY = Buffer.from("short").toString("base64");
    expect(() => encryptSecret("x")).toThrow(/32 bytes/);
    process.env.GMAIL_TOKEN_KEY = k;
  });
});

describe("admin key and consent URL", () => {
  it("admin key must match exactly", () => {
    expect(adminKeyMatches("test-admin")).toBe(true);
    expect(adminKeyMatches("wrong")).toBe(false);
    expect(adminKeyMatches("")).toBe(false);
    expect(adminKeyMatches(undefined)).toBe(false);
  });
  it("asks for exactly send + readonly, offline, with consent and state", () => {
    const u = new URL(buildAuthUrl("STATE123", REDIRECT));
    expect(u.searchParams.get("scope")!.split(" ").sort()).toEqual([...GMAIL_SCOPES].sort());
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
    expect(u.searchParams.get("state")).toBe("STATE123");
    expect(u.searchParams.get("redirect_uri")).toBe(REDIRECT);
  });
});

describe("code exchange (fake Google)", () => {
  it("accepts when both permissions are granted", async () => {
    const r = await exchangeCode("code", REDIRECT, fakeGoogle().fn);
    expect(r.refreshToken).toBe("fake-refresh-token-123");
  });
  it("rejects when the user unticked a permission", async () => {
    await expect(exchangeCode("code", REDIRECT, fakeGoogle({ scope: GMAIL_SCOPES[0] }).fn)).rejects.toThrow(/missing: gmail.readonly/);
  });
  it("rejects when Google gives no long-lived token", async () => {
    await expect(exchangeCode("code", REDIRECT, fakeGoogle({ refreshToken: null }).fn)).rejects.toThrow(/long-lived/);
  });
  it("a network failure becomes a clear error", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(exchangeCode("code", REDIRECT, down)).rejects.toThrow(/Could not reach Google/);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("connect flow (real database, fake Google)", { timeout: 60000 }, () => {
  // Keep any real connected account safe: save it, and put it back afterwards.
  let realRow: Record<string, unknown> | undefined;
  beforeAll(async () => {
    [realRow] = await getSql()`SELECT * FROM gmail_account WHERE id = 1`;
    await getSql()`DELETE FROM gmail_account WHERE id = 1`;
  });
  afterAll(async () => {
    const sql = getSql();
    await sql`DELETE FROM gmail_account WHERE id = 1`;
    if (realRow) {
      await sql`INSERT INTO gmail_account (id, email, refresh_token_enc, connected_at, last_ok_at, last_error)
                VALUES (1, ${realRow.email as string}, ${realRow.refresh_token_enc as string}, ${realRow.connected_at as string},
                        ${realRow.last_ok_at as string | null}, ${realRow.last_error as string | null})`;
    }
  });

  it("not connected at first", async () => {
    expect(await gmailStatus()).toMatchObject({ connected: false, configured: true });
  });

  it("connects, stores the token encrypted, and a state works only once", async () => {
    const url = new URL(await startConnect(REDIRECT));
    const state = url.searchParams.get("state")!;
    const g = fakeGoogle({ email: "outreach.tester@example.com" });
    expect(await finishConnect("code", state, REDIRECT, g.fn)).toBe("outreach.tester@example.com");

    const [row] = await getSql()`SELECT email, refresh_token_enc FROM gmail_account WHERE id = 1`;
    expect(row.email).toBe("outreach.tester@example.com");
    expect(row.refresh_token_enc).not.toContain("fake-refresh-token-123");
    expect(decryptSecret(row.refresh_token_enc)).toBe("fake-refresh-token-123");

    await expect(finishConnect("code", state, REDIRECT, g.fn)).rejects.toThrow(/expired or was already used/);
    await expect(finishConnect("code", "made-up-state", REDIRECT, g.fn)).rejects.toThrow(GoogleError);

    const s = await gmailStatus(true, g.fn);
    expect(s).toMatchObject({ connected: true, email: "outreach.tester@example.com", last_error: null, live_check: { ok: true } });
    expect(JSON.stringify(s)).not.toMatch(/fake-refresh|fake-access|refresh_token/);
  });

  it("an expired or revoked connection shows 'reconnect' instead of crashing", async () => {
    const dead = fakeGoogle({ refreshError: "invalid_grant" });
    await expect(getAccessToken(dead.fn)).rejects.toMatchObject({ code: "reconnect_needed" });
    const s = await gmailStatus(true, dead.fn);
    expect(s).toMatchObject({ connected: true, live_check: { ok: false } });
    expect((s as { last_error: string }).last_error).toMatch(/expired or was revoked. Please reconnect Gmail/);
  });

  it("an old state (over 10 minutes) is refused", async () => {
    const url = new URL(await startConnect(REDIRECT));
    const state = url.searchParams.get("state")!;
    const { hashState } = await import("@/lib/google");
    await getSql()`UPDATE oauth_states SET created_at = now() - interval '11 minutes' WHERE state_hash = ${hashState(state)}`;
    await expect(finishConnect("code", state, REDIRECT, fakeGoogle().fn)).rejects.toThrow(/expired/);
  });
});
