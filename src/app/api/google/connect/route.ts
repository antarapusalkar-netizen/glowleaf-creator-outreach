// POST /api/google/connect  { adminKey } — returns Google's consent URL. Protected by ADMIN_SECRET
// because the app has no login: without it, anyone could connect their own Gmail.
import { json, safe } from "@/lib/api";
import { startConnect } from "@/lib/gmail-account";
import { GoogleError, adminKeyMatches } from "@/lib/google";

export const dynamic = "force-dynamic";

export const POST = safe(async (req: Request) => {
  let adminKey: unknown;
  try {
    adminKey = ((await req.json()) as { adminKey?: unknown }).adminKey;
  } catch {
    adminKey = undefined;
  }
  if (!process.env.ADMIN_SECRET) return json({ ok: false, message: "ADMIN_SECRET is not configured on the server." }, 500);
  if (!adminKeyMatches(adminKey)) return json({ ok: false, message: "Wrong admin key." }, 403);
  try {
    const url = await startConnect(new URL("/api/google/callback", req.url).toString());
    return json({ ok: true, url });
  } catch (err) {
    if (err instanceof GoogleError) return json({ ok: false, message: err.message }, 500);
    throw err;
  }
});
