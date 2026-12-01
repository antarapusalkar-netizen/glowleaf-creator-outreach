// POST /api/replies  { batchId, inviteId, body } — the Reply tester. Uses the real OpenAI classifier.
// Allowed only in test mode or on SIMULATED uploads (CLAUDE.md, Gmail automation).
import { json, safe } from "@/lib/api";
import { isUuid } from "@/lib/ids";
import { processOutbox } from "@/lib/send";
import { sendMode } from "@/lib/settings";
import { batchMode } from "@/lib/simulate";
import { batchView } from "@/lib/view";
import { handleReply } from "@/lib/workflow";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const POST = safe(async (req: Request) => {
  let input: { batchId?: unknown; inviteId?: unknown; body?: unknown } = {};
  try {
    input = await req.json();
  } catch {
    return json({ ok: false, message: 'Send JSON like { "batchId": "…", "inviteId": "INV-001", "body": "reply text" }.' }, 400);
  }
  const { batchId, inviteId, body } = input;
  if (typeof batchId !== "string" || !isUuid(batchId)) return json({ ok: false, message: "Choose an upload first." }, 400);
  if (typeof inviteId !== "string" || !inviteId) return json({ ok: false, message: "Choose an invitation." }, 400);
  const mode = await batchMode(batchId);
  if (!mode) return json({ ok: false, message: "Upload not found." }, 404);
  if (mode !== "simulated" && sendMode() !== "test") {
    return json({ ok: false, message: "The Reply tester only works in test mode or on SIMULATED uploads, so pasted text can never email a real creator." }, 400);
  }

  const result = await handleReply(batchId, inviteId, typeof body === "string" ? body : "", "manual");
  if (mode === "real") await processOutbox(batchId).catch((err) => console.error("send after reply failed", err));
  return json({ ...result, view: await batchView(batchId) });
});
