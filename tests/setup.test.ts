// Phase 1 smoke test: the schema file exists and every CREATE is repeatable.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("db/schema.sql", () => {
  const sql = readFileSync("db/schema.sql", "utf8");

  it("creates every table the app needs", () => {
    for (const t of ["batches", "creators", "invitations", "emails", "replies", "events"]) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${t}`);
    }
  });

  it("is safe to run twice (no bare CREATE TABLE/INDEX)", () => {
    expect(sql).not.toMatch(/CREATE (TABLE|INDEX) (?!IF NOT EXISTS)/);
  });

  it("guards drafts against duplicates with a unique key", () => {
    expect(sql).toContain("UNIQUE (batch_id, dedupe_key)");
  });
});
