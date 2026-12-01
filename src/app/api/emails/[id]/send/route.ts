// POST /api/emails/:id/send — send (or retry) one email now via Gmail. Pause and test mode still apply. Safe to click twice.
import { json, safe } from "@/lib/api";
import { isUuid } from "@/lib/ids";
import { sendDraft } from "@/lib/send";
import { emailBatchMode } from "@/lib/simulate";

export const dynamic = "force-dynamic";

export const POST = safe(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (isUuid(id) && (await emailBatchMode(id)) === "simulated") {
    return json({ ok: false, state: "Draft", message: "SIMULATED batch: emails are never delivered." });
  }
  return json(await sendDraft(id));
});
