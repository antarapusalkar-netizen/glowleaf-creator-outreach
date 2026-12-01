// POST /api/check — the dashboard's "check now" (also called when the dashboard opens and every 60 s while open).
// Public, but cheap: it does nothing if the last check is under a minute old, and only one check runs at a time.
import { json, safe } from "@/lib/api";
import { runCheckIfStale } from "@/lib/automation";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const POST = safe(async () => json(await runCheckIfStale(60)));
