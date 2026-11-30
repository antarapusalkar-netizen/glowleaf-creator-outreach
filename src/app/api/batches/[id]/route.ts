// GET /api/batches/:id — statuses, errors and drafts for one batch.
// Also runs the no-reply check first, so reminders / NO_RESPONSE / the summary appear when due.
import { json, safe } from "@/lib/api";
import { isUuid } from "@/lib/ids";
import { batchView } from "@/lib/view";
import { runSilenceCheck } from "@/lib/workflow";

export const dynamic = "force-dynamic";

export const GET = safe(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!isUuid(id)) return json({ ok: false, message: "Batch not found." }, 404);
  await runSilenceCheck(id);
  const view = await batchView(id);
  return view ? json(view) : json({ ok: false, message: "Batch not found." }, 404);
});
