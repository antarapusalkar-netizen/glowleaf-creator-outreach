// GET /api/google/status[?check=1] — is Gmail connected, as whom, last error. ?check=1 asks Gmail live.
import { json, safe } from "@/lib/api";
import { gmailStatus } from "@/lib/gmail-account";

export const dynamic = "force-dynamic";

export const GET = safe(async (req: Request) => {
  const check = new URL(req.url).searchParams.get("check") === "1";
  return json(await gmailStatus(check));
});
