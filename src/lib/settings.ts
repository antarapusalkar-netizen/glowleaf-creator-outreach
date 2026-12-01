// Sending safety settings: test mode (default) with TEST_ALLOWLIST, the Pause switch, and the check lock.
import { getSql } from "./db";

/** TEST MODE is the default. Live mode only when SEND_MODE=live is set on the server (user's "go live"). */
export function sendMode(): "test" | "live" {
  return process.env.SEND_MODE === "live" ? "live" : "test";
}

export function allowlist(): string[] {
  return (process.env.TEST_ALLOWLIST ?? "")
    .split(/[,\s;]+/)
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean);
}

export const splitAddresses = (to: string) =>
  to
    .split(",")
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean);

/** In test mode every recipient must be on the allowlist; in live mode anything goes. */
export function mayDeliver(to: string): { ok: true } | { ok: false; blocked: string[] } {
  if (sendMode() === "live") return { ok: true };
  const list = allowlist();
  const blocked = splitAddresses(to).filter((a) => !list.includes(a));
  return blocked.length ? { ok: false, blocked } : { ok: true };
}

export async function isPaused(): Promise<boolean> {
  const [row] = await getSql()`SELECT paused FROM app_state WHERE id = 1`;
  return !!row?.paused;
}

export async function setPaused(paused: boolean) {
  await getSql()`INSERT INTO app_state (id, paused) VALUES (1, ${paused}) ON CONFLICT (id) DO UPDATE SET paused = EXCLUDED.paused`;
}

/** One check at a time across the whole app (cron, dashboard, manual). Returns false if another check is running. */
export async function acquireCheckLock(seconds = 120): Promise<boolean> {
  const rows = await getSql()`
    UPDATE app_state SET lock_until = now() + make_interval(secs => ${seconds})
    WHERE id = 1 AND (lock_until IS NULL OR lock_until < now()) RETURNING 1`;
  return rows.length > 0;
}

export async function releaseCheckLock(note: string | null, error: string | null) {
  await getSql()`UPDATE app_state SET lock_until = NULL, last_check_at = now(), last_check_note = ${note}, last_check_error = ${error} WHERE id = 1`;
}

export async function appState() {
  const [row] = await getSql()`SELECT paused, last_check_at, last_check_note, last_check_error FROM app_state WHERE id = 1`;
  return {
    mode: sendMode(),
    allowlist_count: allowlist().length,
    paused: !!row?.paused,
    last_check_at: (row?.last_check_at as string | null) ?? null,
    last_check_note: (row?.last_check_note as string | null) ?? null,
    last_check_error: (row?.last_check_error as string | null) ?? null,
  };
}
