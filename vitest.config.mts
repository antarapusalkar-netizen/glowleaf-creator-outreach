import { defineConfig } from "vitest/config";
import { existsSync, readFileSync } from "node:fs";
import { parse } from "dotenv";
import { fileURLToPath } from "node:url";

// Tests must NEVER touch the live database (the live app sends real email and runs a timer).
// They use TEST_DATABASE_URL from .env.test (a separate Neon branch). Without it, database tests are skipped.
const file = existsSync(".env.test") ? parse(readFileSync(".env.test")) : {};
const live = existsSync(".env") ? parse(readFileSync(".env")).DATABASE_URL : undefined;
const testDb = file.TEST_DATABASE_URL ?? "";
const host = (u?: string) => (u ? new URL(u).host : "");
if (testDb && live && host(testDb) === host(live)) {
  throw new Error("TEST_DATABASE_URL points at the LIVE database. Refusing to run tests.");
}

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["tests/**/*.test.ts"],
    fileParallelism: false, // tests share one (test) database and its Pause switch
    env: { DATABASE_URL: testDb, SEND_MODE: "" }, // set before tests load, so dotenv cannot override it with the live URL
  },
});
