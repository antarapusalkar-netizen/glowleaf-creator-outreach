// GET /api/batches — every upload, newest first (each upload is its own batch).
import { json, safe } from "@/lib/api";
import { listBatches } from "@/lib/view";

export const dynamic = "force-dynamic";

export const GET = safe(async () => json({ ok: true, batches: await listBatches() }));
