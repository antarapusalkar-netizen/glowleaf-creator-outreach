// PATCH /api/emails/:id  { "body": "..." } — the Edit button. The saved text is what Send delivers.
import { json, safe } from "@/lib/api";
import { editDraft } from "@/lib/send";

export const dynamic = "force-dynamic";

export const PATCH = safe(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  let body: unknown = null;
  try {
    body = ((await req.json()) as { body?: unknown })?.body;
  } catch {
    return json({ ok: false, message: 'Send JSON like { "body": "new text" }.' }, 400);
  }
  return json(await editDraft(id, body));
});
