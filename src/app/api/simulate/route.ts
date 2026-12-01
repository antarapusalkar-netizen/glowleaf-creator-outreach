// POST /api/simulate — Simulation mode. Creates a NEW batch marked SIMULATED; never touches real batches.
import { json, safe } from "@/lib/api";
import { runSimulation } from "@/lib/simulate";
import { batchView } from "@/lib/view";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const POST = safe(async () => {
  const batchId = await runSimulation();
  return json(await batchView(batchId));
});
