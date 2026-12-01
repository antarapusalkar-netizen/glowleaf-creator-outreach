// GET /api/sending — mode, Pause, last check. POST { paused } — the "Pause all sending" switch.
// No admin key (owner's decision 2026-12-01): anyone with the page can pause or resume; the page asks to confirm a pause.
import { json, safe } from "@/lib/api";
import { appState, setPaused } from "@/lib/settings";

export const dynamic = "force-dynamic";

export const GET = safe(async () => json({ ok: true, ...(await appState()) }));

export const POST = safe(async (req: Request) => {
  let input: { paused?: unknown } = {};
  try {
    input = await req.json();
  } catch {
    input = {};
  }
  if (typeof input.paused !== "boolean") return json({ ok: false, message: 'Send { "paused": true } or { "paused": false }.' }, 400);
  await setPaused(input.paused);
  return json({ ok: true, ...(await appState()), message: input.paused ? "All sending is paused. Emails wait as Queued." : "Sending is on again." });
});
