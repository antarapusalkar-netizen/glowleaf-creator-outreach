// GET /api/sending — mode, Pause, last check. POST { adminKey, paused } — the "Pause all sending" switch (admin key needed).
import { json, safe } from "@/lib/api";
import { adminKeyMatches } from "@/lib/google";
import { appState, setPaused } from "@/lib/settings";

export const dynamic = "force-dynamic";

export const GET = safe(async () => json({ ok: true, ...(await appState()) }));

export const POST = safe(async (req: Request) => {
  let input: { adminKey?: unknown; paused?: unknown } = {};
  try {
    input = await req.json();
  } catch {
    input = {};
  }
  if (!adminKeyMatches(input.adminKey)) return json({ ok: false, message: "Wrong admin key." }, 403);
  if (typeof input.paused !== "boolean") return json({ ok: false, message: 'Send { "paused": true } or { "paused": false }.' }, 400);
  await setPaused(input.paused);
  return json({ ok: true, ...(await appState()), message: input.paused ? "All sending is paused. Emails wait as Queued." : "Sending is on again." });
});
