// POST /api/batches/:id/send-all — "Send all": send everything waiting for this upload now (sending is automatic anyway; Pause and test mode apply).
import { json, safe } from "@/lib/api";
import { isUuid } from "@/lib/ids";
import { sendAll } from "@/lib/send";
import { batchMode } from "@/lib/simulate";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const POST = safe(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!isUuid(id)) return json({ ok: false, message: "Batch not found." }, 404);
  if ((await batchMode(id)) === "simulated") return json({ ok: false, message: "SIMULATED batch: emails are never delivered." });
  return json(await sendAll(id));
});
