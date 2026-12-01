// Single place that talks to Neon. All app state lives in Postgres; nothing is kept in memory.
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { neon, neonConfig } from "@neondatabase/serverless";

// Node gives each of the database's network addresses only 250 ms to answer by default. From far away (e.g. a laptop
// in India to the US database) that is too short and connections fail with ETIMEDOUT. 2 s fixes it; harmless on Vercel.
setDefaultAutoSelectFamilyAttemptTimeout(2000);

const TIMEOUT_MS = 15000;

// Neon can take a few seconds to wake up. Every query's HTTP call gets a timeout and up to TWO retries
// when the connection itself fails (the query never reached the database).
neonConfig.fetchFunction = async (url: string, init: RequestInit = {}) => {
  for (let attempt = 1; ; attempt++) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    try {
      return await fetch(url, { ...init, signal });
    } catch (err) {
      if (attempt >= 3) throw err;
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
};

export function getSql() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not configured");
  return neon(url);
}

/** True when the database could not be reached (after the retry). */
export function isDbUnavailable(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  return /Error connecting to database|fetch failed|TimeoutError|aborted|DATABASE_URL is not configured/i.test(msg);
}

export const DB_UNAVAILABLE_MESSAGE =
  "The database is waking up or busy and did not answer in time. Nothing is lost. Please wait a few seconds and try again.";
