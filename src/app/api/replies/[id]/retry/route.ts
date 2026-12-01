// POST /api/replies/:id/retry — re-reads a reply whose OpenAI call failed earlier.
import { json, safe } from "@/lib/api";
import { getSql } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { batchView } from "@/lib/view";
import { processReply } from "@/lib/workflow";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const POST = safe(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!isUuid(id)) return json({ ok: false, message: "Reply not found." }, 404);
  const [row] = await getSql()`SELECT batch_id FROM replies WHERE id = ${id}`;
  if (!row) return json({ ok: false, message: "Reply not found." }, 404);
  const result = await processReply(id);
  return json({ ...result, view: await batchView(row.batch_id) });
});
