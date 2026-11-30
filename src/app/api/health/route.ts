// GET /api/health — confirms the app can reach the database. Never throws to the client.
import { NextResponse } from "next/server";
import { getSql } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const sql = getSql();
    const rows = await sql`SELECT count(*)::int AS batches FROM batches`;
    return NextResponse.json({ ok: true, database: "connected", batches: rows[0].batches });
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown error";
    return NextResponse.json({ ok: false, database: "unreachable", error: message }, { status: 503 });
  }
}
