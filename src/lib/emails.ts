// Email text for every draft. Pure functions; nothing here sends anything.
// Every creator email subject starts with the invite ID. The two exact subjects from the brief
// ("ESCALATION [INV-004]" and "Creator outreach summary") are used as written.
import { formatINR as inr } from "./fees";
import type { EmailKind, FinalStatus } from "./rules";

export type DraftEmail = { kind: EmailKind | "summary"; to: string; subject: string; body: string };

type Ctx = {
  invite_id: string;
  creator_name: string;
  creator_email: string;
  campaign: string;
  deliverables: string;
  post_deadline: string;
  manager_email: string;
};

const SIGN_OFF = "Warm regards,\nGlowleaf Skincare";
const hi = (name: string) => `Hi ${name.trim() || "there"},`;

export function offerEmail(c: Ctx, fee: number): DraftEmail {
  return {
    kind: "offer",
    to: c.creator_email,
    subject: `[${c.invite_id}] Collaboration offer`,
    body: [
      hi(c.creator_name),
      `We would love to work with you on our "${c.campaign}" campaign.`,
      `Deliverables: ${c.deliverables}\nPost by: ${c.post_deadline}\nFee: Rs ${inr(fee)}`,
      "Please reply to let us know if this works for you.",
      SIGN_OFF,
    ].join("\n\n"),
  };
}

export function acceptanceEmail(c: Ctx, fee: number): DraftEmail {
  return {
    kind: "acceptance",
    to: c.creator_email,
    subject: `[${c.invite_id}] Confirmed: ${c.campaign}`,
    body: [
      hi(c.creator_name),
      `Thank you! We are confirming the collaboration at Rs ${inr(fee)}.`,
      `Campaign: ${c.campaign}\nDeliverables: ${c.deliverables}\nPost by: ${c.post_deadline}`,
      SIGN_OFF,
    ].join("\n\n"),
  };
}

export function counterEmail(c: Ctx, maxFee: number): DraftEmail {
  return {
    kind: "counter",
    to: c.creator_email,
    subject: `[${c.invite_id}] Revised offer`,
    body: [
      hi(c.creator_name),
      `Thank you for coming back to us. The best we can offer for "${c.campaign}" is Rs ${inr(maxFee)}.`,
      `Deliverables: ${c.deliverables}\nPost by: ${c.post_deadline}`,
      "Please reply to let us know if this works for you.",
      SIGN_OFF,
    ].join("\n\n"),
  };
}

export function clarificationEmail(c: Ctx): DraftEmail {
  return {
    kind: "clarification",
    to: c.creator_email,
    subject: `[${c.invite_id}] Quick question about your reply`,
    body: [
      hi(c.creator_name),
      `Thanks for your reply about "${c.campaign}". We weren't sure what you meant. Could you tell us whether you'd like to go ahead, and if so, at what fee?`,
      SIGN_OFF,
    ].join("\n\n"),
  };
}

export function declineEmail(c: Ctx, maxFee: number): DraftEmail {
  return {
    kind: "decline",
    to: c.creator_email,
    subject: `[${c.invite_id}] Thank you`,
    body: [
      hi(c.creator_name),
      `Thank you for considering "${c.campaign}". Unfortunately we can't go above Rs ${inr(maxFee)} for this campaign, so we won't be able to proceed this time. We hope to work together in future.`,
      SIGN_OFF,
    ].join("\n\n"),
  };
}

export function reminderEmail(c: Ctx, fee: number): DraftEmail {
  return {
    kind: "reminder",
    to: c.creator_email,
    subject: `[${c.invite_id}] Reminder: collaboration offer`,
    body: [
      hi(c.creator_name),
      `Just following up on our offer for "${c.campaign}".`,
      `Deliverables: ${c.deliverables}\nPost by: ${c.post_deadline}\nFee: Rs ${inr(fee)}`,
      "Please reply to let us know if this works for you.",
      SIGN_OFF,
    ].join("\n\n"),
  };
}

/** One per invitation that needs the manager. Body quotes the creator in their own words. */
export function escalationEmail(c: Ctx, creatorWords: string): DraftEmail {
  return {
    kind: "escalation",
    to: c.manager_email,
    subject: `ESCALATION [${c.invite_id}]`,
    body: [
      `${c.creator_name} (${c.creator_email}) asked for something outside the brief on ${c.invite_id} (${c.campaign}). Nothing has been agreed or refused. Your decision is needed.`,
      `Their reply, in their own words:\n"""\n${creatorWords.trim()}\n"""`,
    ].join("\n\n"),
  };
}

/** Exactly one line per invitation: "INV-001 | CONFIRMED | 12000" (fee as a plain number, "-" otherwise). */
export function summaryLines(rows: { invite_id: string; status: FinalStatus; agreed_fee: number | null }[]): string {
  return rows
    .map((r) => `${r.invite_id} | ${r.status} | ${r.status === "CONFIRMED" && r.agreed_fee !== null ? r.agreed_fee : "-"}`)
    .join("\n");
}

export function summaryEmail(managerEmails: string[], lines: string): DraftEmail {
  return {
    kind: "summary",
    to: [...new Set(managerEmails)].join(", "),
    subject: "Creator outreach summary",
    body: lines,
  };
}
