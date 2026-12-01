// GET/POST /api/cron/tick — the timer. Called every 5 minutes by cron-job.org and once a day by Vercel cron (backup).
// Needs the header "Authorization: Bearer <CRON_SECRET>" (Vercel cron sends it automatically when CRON_SECRET is set).
import { json, safe } from "@/lib/api";
import { runCheck } from "@/lib/automation";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(req: Request) {
  const secret = process.env.CRON_SECRET;
  return !!secret && req.headers.get("authorization") === `Bearer ${secret}`;
}

const handler = safe(async (req: Request) => {
  if (!process.env.CRON_SECRET) return json({ ok: false, message: "CRON_SECRET is not configured on the server." }, 500);
  if (!authorized(req)) return json({ ok: false, message: "Not allowed." }, 401);
  return json(await runCheck());
});

export const GET = handler;
export const POST = handler;
