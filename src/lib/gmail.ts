// Gmail client (plain fetch) + pure helpers for building and reading messages.
// The app ONLY opens threads it created (threads.get by saved ID) and runs ONE narrow search per open invitation
// (exact [INV-xxx] in the subject AND from the creator's address). It never lists or browses the inbox.
import { getAccessToken } from "./gmail-account";
import { GoogleError } from "./google";

const API = "https://gmail.googleapis.com/gmail/v1/users/me";

export type GmailMessage = {
  id: string;
  threadId: string;
  labelIds: string[];
  internalDate: number;
  headers: Record<string, string>; // lower-cased names
  text: string; // decoded plain text ("" for metadata-only reads)
};

export interface GmailClient {
  email: string; // the connected address
  send(raw: string, threadId?: string | null): Promise<{ id: string; threadId: string }>;
  getThread(threadId: string): Promise<GmailMessage[]>;
  search(query: string): Promise<string[]>;
  getMessage(id: string, format: "full" | "metadata"): Promise<GmailMessage>;
}

// ---------- building an email ----------
const encodeHeader = (v: string) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, "utf8").toString("base64")}?=`);

// No From header on purpose: Gmail fills it with the connected account's own name and address, exactly like an email
// written by hand. A brand name on a personal address ("Glowleaf Skincare <someone@school>") looks spoofed to spam filters.
export function buildRaw(m: { to: string; subject: string; text: string; inReplyTo?: string | null }): string {
  const headers = [
    `To: ${m.to}`,
    `Subject: ${encodeHeader(m.subject)}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
  ];
  if (m.inReplyTo) headers.push(`In-Reply-To: ${m.inReplyTo}`, `References: ${m.inReplyTo}`);
  const body = (Buffer.from(m.text, "utf8").toString("base64").match(/.{1,76}/g) ?? []).join("\r\n");
  return Buffer.from(`${headers.join("\r\n")}\r\n\r\n${body}`, "utf8").toString("base64url");
}

// ---------- reading a message ----------
type Part = { mimeType?: string; headers?: { name: string; value: string }[]; body?: { data?: string }; parts?: Part[] };

function findPart(p: Part | undefined, mime: string): string | null {
  if (!p) return null;
  if (p.mimeType === mime && p.body?.data) return Buffer.from(p.body.data, "base64url").toString("utf8");
  for (const c of p.parts ?? []) {
    const f = findPart(c, mime);
    if (f !== null) return f;
  }
  return null;
}

const htmlToText = (h: string) =>
  h
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "") // quoted earlier email
    .replace(/<(br|\/p|\/div)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

export function parseMessage(raw: { id: string; threadId: string; labelIds?: string[]; internalDate?: string; payload?: Part }): GmailMessage {
  const headers: Record<string, string> = {};
  for (const h of raw.payload?.headers ?? []) {
    const k = h.name.toLowerCase();
    if (!(k in headers)) headers[k] = h.value;
  }
  const plain = findPart(raw.payload, "text/plain");
  const html = plain === null ? findPart(raw.payload, "text/html") : null;
  return {
    id: raw.id,
    threadId: raw.threadId,
    labelIds: raw.labelIds ?? [],
    internalDate: Number(raw.internalDate ?? 0),
    headers,
    text: (plain ?? (html ? htmlToText(html) : "")).replace(/\r\n/g, "\n"),
  };
}

/** "Riya <Riya@Example.com>" → "riya@example.com" */
export function addressOf(from: string | undefined): string {
  if (!from) return "";
  const m = from.match(/<([^>]+)>/);
  return (m ? m[1] : from).trim().toLowerCase();
}

/** Keeps only what the creator wrote: cuts the quoted earlier email and the signature. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let cut = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    const next = (lines[i + 1] ?? "").trim();
    const isQuoteHeader =
      /^On\b.*\bwrote:$/i.test(l) || // Gmail / Apple Mail, one line
      (/^On\b/i.test(l) && /\bwrote:$/i.test(next)) || // the same, wrapped onto two lines
      /^-{2,}\s*Original Message\s*-{2,}$/i.test(l) || // Outlook
      /^_{5,}$/.test(l) || // Outlook separator line
      (/^From:\s/i.test(l) && lines.slice(i + 1, i + 4).some((x) => /^(Sent|Date):\s/i.test(x.trim()))) || // Outlook header block
      l === "--"; // signature delimiter "-- "
    if (isQuoteHeader) {
      cut = i;
      break;
    }
  }
  return lines
    .slice(0, cut)
    .filter((l) => !l.trimStart().startsWith(">"))
    .join("\n")
    .trim();
}

export function isAutoReply(m: GmailMessage): boolean {
  const h = m.headers;
  const auto = (h["auto-submitted"] ?? "").toLowerCase();
  if (auto && auto !== "no") return true;
  if (h["x-autoreply"] || h["x-autorespond"] || h["x-autoresponse"]) return true;
  if (/^(auto_reply|bulk|junk)$/i.test((h["precedence"] ?? "").trim())) return true;
  return /^(automatic reply|auto[- ]?reply|autoreply|out of (the )?office)\b/i.test((h["subject"] ?? "").trim());
}

export function isBounce(m: GmailMessage): boolean {
  const from = addressOf(m.headers["from"]);
  if (/^(mailer-daemon|postmaster)@/i.test(from)) return true;
  return /multipart\/report/i.test(m.headers["content-type"] ?? "") && /delivery-status/i.test(m.headers["content-type"] ?? "");
}

/** Exact re-check for the narrow fallback search (Gmail's own search is not exact). */
export function exactFallbackMatch(m: GmailMessage, inviteId: string, creatorEmail: string): boolean {
  const subjectHasId = new RegExp(`\\[${inviteId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]`).test(m.headers["subject"] ?? "");
  return subjectHasId && addressOf(m.headers["from"]) === creatorEmail.trim().toLowerCase();
}

export const fallbackQuery = (inviteId: string, creatorEmail: string) => `subject:"[${inviteId}]" from:${creatorEmail} newer_than:14d`;

// ---------- the real client ----------
export async function realGmail(fetchFn: typeof fetch = fetch): Promise<GmailClient> {
  const { accessToken, email } = await getAccessToken(fetchFn);
  const call = async (path: string, init?: RequestInit) => {
    let res: Response;
    try {
      res = await fetchFn(`${API}${path}`, { ...init, headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" } });
    } catch {
      throw new GoogleError("Could not reach Gmail.");
    }
    const j = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { message?: string } };
    if (!res.ok) throw new GoogleError(`Gmail refused the request (${j.error?.message ?? res.status}).`);
    return j;
  };
  return {
    email: email.toLowerCase(),
    async send(raw, threadId) {
      const j = await call("/messages/send", { method: "POST", body: JSON.stringify(threadId ? { raw, threadId } : { raw }) });
      return { id: String(j.id), threadId: String(j.threadId) };
    },
    async getThread(threadId) {
      const j = await call(`/threads/${encodeURIComponent(threadId)}?format=full`);
      return ((j.messages as Parameters<typeof parseMessage>[0][]) ?? []).map(parseMessage);
    },
    async search(query) {
      const j = await call(`/messages?maxResults=20&q=${encodeURIComponent(query)}`);
      return ((j.messages as { id: string }[]) ?? []).map((m) => m.id);
    },
    async getMessage(id, format) {
      const q = format === "metadata" ? "format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date" : "format=full";
      return parseMessage((await call(`/messages/${encodeURIComponent(id)}?${q}`)) as Parameters<typeof parseMessage>[0]);
    },
  };
}
