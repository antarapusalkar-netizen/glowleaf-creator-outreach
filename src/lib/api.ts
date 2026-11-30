// Wraps every API route so nothing ever crashes: errors become a JSON message.
import { NextResponse } from "next/server";
import { DB_UNAVAILABLE_MESSAGE, isDbUnavailable } from "./db";

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}

export function safe<A extends unknown[]>(handler: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await handler(...args);
    } catch (err) {
      console.error(err);
      if (isDbUnavailable(err)) return json({ ok: false, retryable: true, message: DB_UNAVAILABLE_MESSAGE }, 503);
      return json({ ok: false, retryable: true, message: "Something went wrong on our side. Please try again." }, 500);
    }
  };
}
