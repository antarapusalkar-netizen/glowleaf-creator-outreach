// The status model and every negotiation decision. Plain code only.
// The AI model only supplies a ReplyClassification (intent + any fee); this file decides what happens.
import { formatINR as inr } from "./fees";

// ---------- status model ----------
// One open status while we wait for the creator, four final ones from the brief.
export const OPEN_STATUS = "AWAITING_REPLY" as const;
export const FINAL_STATUSES = ["CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED"] as const;
export type FinalStatus = (typeof FINAL_STATUSES)[number];
export type Status = typeof OPEN_STATUS | FinalStatus;

export const isSettled = (s: string): s is FinalStatus => (FINAL_STATUSES as readonly string[]).includes(s);

export type InvitationState = {
  status: Status;
  standard_fee: number;
  max_fee: number;
  offered_fee: number; // the fee currently on the table (starts at standard_fee)
  agreed_fee: number | null;
  max_fee_offered: boolean; // we already came back once with max_fee
  clarification_asked: boolean; // we already asked once what they meant
  reminder_sent: boolean; // the one reminder has been used
  unsubscribed: boolean;
};

export type Intent = "agree" | "counter" | "decline" | "exclusivity" | "unclear" | "unsubscribe";

export type ReplyClassification = {
  intent: Intent;
  fee: number | null; // already parsed by code (see fees.ts)
  wantsExclusivityOrAdRights: boolean; // true even for "yes, but with exclusivity"
};

export type EmailKind = "offer" | "acceptance" | "counter" | "clarification" | "decline" | "reminder" | "escalation";

export type Decision = {
  next: InvitationState;
  email: { kind: EmailKind; fee?: number } | null; // what to draft (escalation goes to the manager)
  reason: string; // plain English, shown in the timeline
  changed: boolean; // false when the reply/check had no effect
};

export function initialState(standard_fee: number, max_fee: number): InvitationState {
  return {
    status: OPEN_STATUS,
    standard_fee,
    max_fee,
    offered_fee: standard_fee, // first offer = standard_fee
    agreed_fee: null,
    max_fee_offered: false,
    clarification_asked: false,
    reminder_sent: false,
    unsubscribed: false,
  };
}

// ---------- reply decisions ----------
export function decideReply(s: InvitationState, c: ReplyClassification): Decision {
  const same = (reason: string): Decision => ({ next: s, email: null, reason, changed: false });
  const to = (patch: Partial<InvitationState>, email: Decision["email"], reason: string): Decision => {
    const next = { ...s, ...patch };
    // Never draft anything to a creator who asked not to be emailed. Escalations go to the manager.
    const allowed = email && (email.kind === "escalation" || !next.unsubscribed) ? email : null;
    return { next, email: allowed, reason, changed: true };
  };

  if (isSettled(s.status)) return same(`Reply received after the invitation was already settled as ${s.status}; no change.`);

  if (c.intent === "unsubscribe") {
    return to({ status: "DECLINED", unsubscribed: true }, null, "Creator asked not to be emailed again, so no more emails; marked DECLINED.");
  }

  if (c.wantsExclusivityOrAdRights || c.intent === "exclusivity") {
    return to(
      { status: "ESCALATED" },
      { kind: "escalation" },
      "Creator asked for exclusivity or ad-usage rights, which are not in the brief; not agreed or refused, escalated to the manager.",
    );
  }

  if (c.intent === "decline") return to({ status: "DECLINED" }, null, "Creator declined.");

  if (c.intent === "agree" && c.fee === null) {
    return to(
      { status: "CONFIRMED", agreed_fee: s.offered_fee },
      { kind: "acceptance", fee: s.offered_fee },
      `Creator said yes to our offer of ${inr(s.offered_fee)}, so confirmed at ${inr(s.offered_fee)}.`,
    );
  }

  if ((c.intent === "agree" || c.intent === "counter") && c.fee !== null) return decideFee(s, c.fee, c.intent);

  if (c.intent === "counter") {
    // Asked for more but named no amount: we cannot apply the fee rules without a number.
    return askOnceOrNo(s, "Creator asked for a different fee but named no amount");
  }

  return askOnceOrNo(s, "Reply was unclear");
}

function decideFee(s: InvitationState, fee: number, intent: "agree" | "counter"): Decision {
  const to = (patch: Partial<InvitationState>, email: Decision["email"], reason: string): Decision => ({
    next: { ...s, ...patch },
    email,
    reason,
    changed: true,
  });
  const verb = intent === "agree" ? "agreed at" : "asked";

  if (fee <= s.offered_fee) {
    return to(
      { status: "CONFIRMED", agreed_fee: fee },
      { kind: "acceptance", fee },
      `Creator ${verb} ${inr(fee)}, which is within our offer of ${inr(s.offered_fee)}, so confirmed at ${inr(fee)}.`,
    );
  }
  if (fee <= s.max_fee) {
    return to(
      { status: "CONFIRMED", agreed_fee: fee, offered_fee: fee },
      { kind: "acceptance", fee },
      `Creator ${verb} ${inr(fee)}, max is ${inr(s.max_fee)}, so agreed at ${inr(fee)}.`,
    );
  }
  if (!s.max_fee_offered) {
    return to(
      { offered_fee: s.max_fee, max_fee_offered: true },
      { kind: "counter", fee: s.max_fee },
      `Creator ${verb} ${inr(fee)}, above max ${inr(s.max_fee)}, so came back once with ${inr(s.max_fee)}.`,
    );
  }
  return to(
    { status: "DECLINED" },
    { kind: "decline" },
    `Creator still wants ${inr(fee)} after our final offer of ${inr(s.max_fee)}; we cannot go above max, so a polite no.`,
  );
}

function askOnceOrNo(s: InvitationState, what: string): Decision {
  if (!s.clarification_asked) {
    return {
      next: { ...s, clarification_asked: true },
      email: s.unsubscribed ? null : { kind: "clarification" },
      reason: `${what}, so asked once for clarification.`,
      changed: true,
    };
  }
  return {
    next: { ...s, status: "DECLINED" },
    email: null,
    reason: `${what} again after one clarification, so treated as a no.`,
    changed: true,
  };
}

// ---------- silence (no reply) ----------
/**
 * waitingSince = when our latest email to the creator was actually sent (null if not sent yet:
 * the clock only runs once it has actually been sent). force = the "Send reminder now" button.
 */
/** "45 minutes", "2 hours", "1 hour 30 minutes" */
export function formatWait(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const part = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (h && m) return `${part(h, "hour")} ${part(m, "minute")}`;
  return h ? part(h, "hour") : part(m, "minute");
}

export function decideSilence(
  s: InvitationState,
  opts: { waitingSince: Date | null; now: Date; reminderWaitMinutes: number; noReplyWaitMinutes: number; force?: boolean },
): Decision {
  const same = (reason: string): Decision => ({ next: s, email: null, reason, changed: false });
  if (isSettled(s.status)) return same(`Already settled as ${s.status}.`);
  if (!opts.waitingSince) return same("Our last email has not been sent yet, so the reply clock has not started.");

  // Two adjustable waits: before the one reminder, and after it (before NO_RESPONSE).
  const wait = s.reminder_sent ? opts.noReplyWaitMinutes : opts.reminderWaitMinutes;
  const waited = (opts.now.getTime() - opts.waitingSince.getTime()) / 60000;
  const due = opts.force || waited >= wait;
  if (!due) return same(`Waiting for a reply (${Math.floor(waited)} of ${wait} minutes).`);

  if (!s.reminder_sent && !s.unsubscribed) {
    return {
      next: { ...s, reminder_sent: true },
      email: { kind: "reminder" },
      reason: opts.force ? "Manager clicked Send reminder now; one reminder drafted." : `No reply after ${formatWait(opts.reminderWaitMinutes)}, so one reminder drafted.`,
      changed: true,
    };
  }
  // "Send reminder now" never skips the waiting period after the one reminder.
  if (opts.force && waited < wait) return same("The one reminder was already used; waiting before marking no response.");
  return {
    next: { ...s, status: "NO_RESPONSE" },
    email: null,
    reason: `Still no reply ${formatWait(opts.noReplyWaitMinutes)} after the one reminder, so marked NO_RESPONSE; will not contact again.`,
    changed: true,
  };
}

// ---------- plain-English status for the board ----------
export function describe(s: InvitationState, emailWaitingToBeSent: boolean): string {
  switch (s.status) {
    case "CONFIRMED":
      return `Confirmed at Rs ${inr(s.agreed_fee ?? 0)}.`;
    case "DECLINED":
      return s.unsubscribed ? "Declined: asked not to be emailed again." : "Declined.";
    case "NO_RESPONSE":
      return "No response after one reminder.";
    case "ESCALATED":
      return "Needs the manager's decision (asked for terms outside the brief).";
  }
  if (emailWaitingToBeSent) return "Email not sent yet: it goes out automatically unless test mode holds it or sending is paused.";
  if (s.clarification_asked) return "Asked the creator to clarify; waiting for reply.";
  if (s.max_fee_offered) return `Offered our max of Rs ${inr(s.max_fee)}; waiting for reply.`;
  if (s.reminder_sent) return "Reminder sent; waiting for reply.";
  return `Offer of Rs ${inr(s.offered_fee)} sent; waiting for reply.`;
}
