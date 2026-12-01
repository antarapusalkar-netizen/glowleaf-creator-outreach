// GET /api/google/callback — Google sends the user back here after consent.
// Always redirects to the dashboard with a plain message; never shows a token.
import { NextResponse } from "next/server";
import { finishConnect } from "@/lib/gmail-account";
import { GoogleError } from "@/lib/google";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const back = (params: Record<string, string>) => NextResponse.redirect(new URL(`/?${new URLSearchParams(params)}`, req.url));
  const error = url.searchParams.get("error");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (error) return back({ gmail: "error", reason: error === "access_denied" ? "You cancelled or did not allow access." : `Google said: ${error}` });
  if (!code || !state) return back({ gmail: "error", reason: "Google did not send a sign-in code. Please try again." });
  try {
    const email = await finishConnect(code, state, new URL("/api/google/callback", req.url).toString());
    return back({ gmail: "connected", email });
  } catch (err) {
    console.error(err);
    const reason = err instanceof GoogleError ? err.message : "Something went wrong while connecting Gmail. Please try again.";
    return back({ gmail: "error", reason });
  }
}
