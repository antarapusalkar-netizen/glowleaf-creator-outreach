// POST /api/emails/:id/send — the Send button. Delivers to TEST_EMAIL only. Safe to click twice.
import { json, safe } from "@/lib/api";
import { sendDraft } from "@/lib/send";

export const dynamic = "force-dynamic";

export const POST = safe(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  return json(await sendDraft(id));
});
