// Applies db/schema.sql to DATABASE_URL over HTTPS (same driver as the app), one statement at a time.
// Every statement is written to be safe to run again.
import "dotenv/config";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { neon } from "@neondatabase/serverless";

setDefaultAutoSelectFamilyAttemptTimeout(2000); // slow links to the US database (see src/lib/db.ts)

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set (copy .env.example to .env)");
  const sql = neon(url);
  const text = readFileSync(join(process.cwd(), "db", "schema.sql"), "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  const statements = text
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const stmt of statements) await sql.query(stmt);
  const rows = await sql.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name");
  console.log(`Schema applied (${statements.length} statements). Tables:`, rows.map((r) => r.table_name).join(", "));
}

main().catch((err) => {
  console.error("Migration failed:", err.message);
  process.exit(1);
});
