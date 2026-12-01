// POST /api/batches/:id/remind  { inviteId } — "Send reminder now": drafts the one reminder immediately
// (it still has to be sent by a person). The core rule decides; this only skips the first wait.
import { json, safe } from "@/lib/api";
import { isUuid } from "@/lib/ids";
import { batchMode } from "@/lib/simulate";
import { runSilenceCheck } from "@/lib/workflow";

export const dynamic = "force-dynamic";

export const POST = safe(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!isUuid(id) || !(await batchMode(id))) return json({ ok: false, message: "Upload not found." }, 404);
  let inviteId: unknown;
  try {
    inviteId = ((await req.json()) as { inviteId?: unknown }).inviteId;
  } catch {
    inviteId = undefined;
  }
  if (typeof inviteId !== "string" || !inviteId) return json({ ok: false, message: "Choose an invitation." }, 400);
  const [r] = await runSilenceCheck(id, { inviteId, force: true });
  if (!r) return json({ ok: false, message: `${inviteId} is already settled, so no reminder is needed.` });
  return json({ ok: r.changed, message: r.reason });
});
