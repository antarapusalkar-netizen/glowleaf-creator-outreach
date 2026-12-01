// An in-memory Gmail for tests. Records what the app sends; tests add creator replies, auto-replies and bounces.
import type { GmailClient, GmailMessage } from "@/lib/gmail";

export type SentMail = { rawFrom: string | null; id: string; threadId: string; to: string; subject: string; text: string; inReplyTo: string | null; requestedThread: string | null };

let counter = 0;
const nextId = (p: string) => `${p}${++counter}-${Date.now().toString(36)}`;

function decodeRaw(raw: string) {
  const full = Buffer.from(raw, "base64url").toString("utf8");
  const [head, body] = full.split("\r\n\r\n");
  const headers: Record<string, string> = {};
  for (const line of head.split("\r\n")) {
    const i = line.indexOf(":");
    headers[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim();
  }
  let subject = headers["subject"] ?? "";
  const enc = subject.match(/^=\?UTF-8\?B\?(.+)\?=$/);
  if (enc) subject = Buffer.from(enc[1], "base64").toString("utf8");
  return { headers, subject, text: Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8") };
}

export class FakeGmail implements GmailClient {
  email = "outreach.app@example.com";
  sent: SentMail[] = [];
  messages = new Map<string, GmailMessage>();
  calls: string[] = []; // every API call, to prove the inbox is never listed
  failSends = 0; // make the next N sends fail
  private clock = Date.now();

  private add(m: Omit<GmailMessage, "internalDate">) {
    const msg = { ...m, internalDate: ++this.clock };
    this.messages.set(msg.id, msg);
    return msg;
  }

  async send(raw: string, threadId?: string | null) {
    this.calls.push(`send thread=${threadId ?? "new"}`);
    if (this.failSends > 0) {
      this.failSends--;
      throw new Error("Gmail refused the request (fake failure).");
    }
    const d = decodeRaw(raw);
    const id = nextId("sent-");
    const tid = threadId ?? nextId("thread-");
    const messageId = `<${id}@mail.gmail.com>`;
    this.add({ id, threadId: tid, labelIds: ["SENT"], headers: { from: this.email, to: d.headers["to"], subject: d.subject, "message-id": messageId }, text: d.text });
    this.sent.push({ rawFrom: d.headers["from"] ?? null, id, threadId: tid, to: d.headers["to"], subject: d.subject, text: d.text, inReplyTo: d.headers["in-reply-to"] ?? null, requestedThread: threadId ?? null });
    return { id, threadId: tid };
  }

  async getThread(threadId: string) {
    this.calls.push(`getThread ${threadId}`);
    return [...this.messages.values()].filter((m) => m.threadId === threadId).sort((a, b) => a.internalDate - b.internalDate);
  }

  /** Loose like real Gmail search: ignores brackets/case, so the app must re-check exactly. */
  async search(query: string) {
    this.calls.push(`search ${query}`);
    const subj = (query.match(/subject:"\[([^\]]+)\]"/)?.[1] ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const from = (query.match(/from:(\S+)/)?.[1] ?? "").toLowerCase();
    return [...this.messages.values()]
      .filter((m) => !m.labelIds.includes("SENT"))
      .filter((m) => (m.headers["subject"] ?? "").toLowerCase().replace(/[^a-z0-9]/g, "").includes(subj))
      .filter((m) => (m.headers["from"] ?? "").toLowerCase().includes(from.split("@")[0]))
      .map((m) => m.id);
  }

  async getMessage(id: string, format: "full" | "metadata") {
    this.calls.push(`getMessage ${id} ${format}`);
    const m = this.messages.get(id);
    if (!m) throw new Error("not found");
    return format === "metadata" ? { ...m, text: "" } : m;
  }

  // ---- test helpers: mail arriving in the mailbox ----
  reply(threadId: string, from: string, text: string, extra: Record<string, string> = {}) {
    const first = [...this.messages.values()].find((m) => m.threadId === threadId);
    return this.add({
      id: nextId("in-"),
      threadId,
      labelIds: ["INBOX"],
      headers: { from, subject: `Re: ${first?.headers["subject"] ?? ""}`, "message-id": `<${nextId("mid-")}@creator.example>`, ...extra },
      text,
    });
  }

  newEmail(from: string, subject: string, text: string) {
    return this.add({ id: nextId("in-"), threadId: nextId("thread-"), labelIds: ["INBOX"], headers: { from, subject, "message-id": `<${nextId("mid-")}@x>` }, text });
  }

  sentTo(addr: string) {
    return this.sent.filter((s) => s.to.toLowerCase().includes(addr.toLowerCase()));
  }
}

export const factoryFor = (g: FakeGmail) => async () => g;
