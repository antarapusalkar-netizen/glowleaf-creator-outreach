import { describe, expect, it } from "vitest";
import { parseFee } from "@/lib/fees";
import { decideReply, decideSilence, describe as describeStatus, initialState, type InvitationState, type ReplyClassification } from "@/lib/rules";

// Template creator from the brief: standard 10,000, max 14,000.
const fresh = () => initialState(10000, 14000);
const reply = (intent: ReplyClassification["intent"], fee: number | string | null = null, wants = false): ReplyClassification => ({
  intent,
  fee: typeof fee === "string" ? parseFee(fee) : fee,
  wantsExclusivityOrAdRights: wants,
});
const run = (s: InvitationState, ...replies: ReplyClassification[]) => {
  let state = s;
  const out = [];
  for (const r of replies) {
    const d = decideReply(state, r);
    out.push(d);
    state = d.next;
  }
  return { state, decisions: out };
};

describe("first offer", () => {
  it("is the creator's standard_fee", () => {
    expect(fresh().offered_fee).toBe(10000);
    expect(fresh().status).toBe("AWAITING_REPLY");
  });
});

describe("fee rules", () => {
  it("plain yes → CONFIRMED at the standard fee we offered", () => {
    const d = decideReply(fresh(), reply("agree"));
    expect(d.next.status).toBe("CONFIRMED");
    expect(d.next.agreed_fee).toBe(10000);
    expect(d.email).toEqual({ kind: "acceptance", fee: 10000 });
  });

  it('asks "12k" (above standard, within max) → agree at 12,000', () => {
    const d = decideReply(fresh(), reply("counter", "12k"));
    expect(d.next.status).toBe("CONFIRMED");
    expect(d.next.agreed_fee).toBe(12000);
    expect(d.email).toEqual({ kind: "acceptance", fee: 12000 });
  });

  it('asks "Rs 13,000" → agree; reason matches the brief example', () => {
    const d = decideReply(fresh(), reply("counter", "Rs 13,000"));
    expect(d.next.agreed_fee).toBe(13000);
    expect(d.reason).toContain("asked 13,000, max is 14,000, so agreed at 13,000");
  });

  it("asks exactly max_fee → agree at max", () => {
    const d = decideReply(fresh(), reply("counter", 14000));
    expect(d.next).toMatchObject({ status: "CONFIRMED", agreed_fee: 14000 });
  });

  it("above max → come back ONCE with max_fee, status still open", () => {
    const d = decideReply(fresh(), reply("counter", "18k"));
    expect(d.next.status).toBe("AWAITING_REPLY");
    expect(d.next.offered_fee).toBe(14000);
    expect(d.next.max_fee_offered).toBe(true);
    expect(d.email).toEqual({ kind: "counter", fee: 14000 });
  });

  it("above max, then accepts our max → CONFIRMED at 14,000 (never above max)", () => {
    const { state } = run(fresh(), reply("counter", "18k"), reply("agree"));
    expect(state).toMatchObject({ status: "CONFIRMED", agreed_fee: 14000 });
  });

  it("above max twice → polite no, DECLINED, never above max", () => {
    const { state, decisions } = run(fresh(), reply("counter", "18k"), reply("counter", "16k"));
    expect(state.status).toBe("DECLINED");
    expect(state.agreed_fee).toBeNull();
    expect(decisions[1].email).toEqual({ kind: "decline" });
    expect(decisions.every((d) => !d.email?.fee || d.email.fee <= 14000)).toBe(true);
  });

  it("above max, then a lower ask within max → agree at that fee", () => {
    const { state } = run(fresh(), reply("counter", "20k"), reply("counter", "13.5k"));
    expect(state).toMatchObject({ status: "CONFIRMED", agreed_fee: 13500 });
  });

  it('"yes, for 20k" (agree with a fee above max) is treated as an above-max ask', () => {
    const d = decideReply(fresh(), reply("agree", "20k"));
    expect(d.next.status).toBe("AWAITING_REPLY");
    expect(d.email).toEqual({ kind: "counter", fee: 14000 });
  });

  it("audience size or other offers cannot move us above max (fee is all that counts)", () => {
    const { state } = run(fresh(), reply("counter", 25000), reply("counter", 25000));
    expect(state.status).toBe("DECLINED");
  });

  it("agrees to a fee below standard → CONFIRMED at the lower fee (user decision)", () => {
    const d = decideReply(fresh(), reply("agree", "8k"));
    expect(d.next).toMatchObject({ status: "CONFIRMED", agreed_fee: 8000 });
  });

  it("CONFIRMED is never reached without a specific fee", () => {
    for (const intent of ["agree", "counter", "decline", "exclusivity", "unclear", "unsubscribe"] as const) {
      const d = decideReply(fresh(), reply(intent));
      if (d.next.status === "CONFIRMED") expect(d.next.agreed_fee).toBeTypeOf("number");
    }
  });
});

describe("reply rules", () => {
  it("exclusivity → ESCALATED, escalation drafted, nothing agreed", () => {
    const d = decideReply(fresh(), reply("exclusivity"));
    expect(d.next.status).toBe("ESCALATED");
    expect(d.next.agreed_fee).toBeNull();
    expect(d.email).toEqual({ kind: "escalation" });
  });

  it('"yes, but with exclusivity" → ESCALATED, not CONFIRMED', () => {
    const d = decideReply(fresh(), reply("agree", null, true));
    expect(d.next.status).toBe("ESCALATED");
  });

  it('"12k and I want to reuse it in ads" → ESCALATED, not agreed', () => {
    const d = decideReply(fresh(), reply("counter", "12k", true));
    expect(d.next.status).toBe("ESCALATED");
    expect(d.next.agreed_fee).toBeNull();
  });

  it("unclear → ask once; unclear again → treated as a no", () => {
    const { state, decisions } = run(fresh(), reply("unclear"), reply("unclear"));
    expect(decisions[0].email).toEqual({ kind: "clarification" });
    expect(decisions[0].next.status).toBe("AWAITING_REPLY");
    expect(decisions[1].email).toBeNull();
    expect(state.status).toBe("DECLINED");
  });

  it("unclear, then a clear yes → CONFIRMED", () => {
    const { state } = run(fresh(), reply("unclear"), reply("agree"));
    expect(state).toMatchObject({ status: "CONFIRMED", agreed_fee: 10000 });
  });

  it('"can you pay more?" with no amount → asks once for clarification', () => {
    const d = decideReply(fresh(), reply("counter", null));
    expect(d.email).toEqual({ kind: "clarification" });
  });

  it("decline → DECLINED, no email", () => {
    const d = decideReply(fresh(), reply("decline"));
    expect(d.next.status).toBe("DECLINED");
    expect(d.email).toBeNull();
  });

  it("unsubscribe → DECLINED, no email, and never another email", () => {
    const d = decideReply(fresh(), reply("unsubscribe"));
    expect(d.next).toMatchObject({ status: "DECLINED", unsubscribed: true });
    expect(d.email).toBeNull();
    const later = decideSilence(d.next, { waitingSince: new Date(0), now: new Date(), reminderWaitMinutes: 1, noReplyWaitMinutes: 1, force: true });
    expect(later.email).toBeNull();
  });

  it("replies after settlement change nothing", () => {
    const confirmed = decideReply(fresh(), reply("agree")).next;
    const d = decideReply(confirmed, reply("counter", "13k"));
    expect(d.changed).toBe(false);
    expect(d.next).toEqual(confirmed);
  });
});

describe("no reply: one reminder, then NO_RESPONSE", () => {
  const t0 = new Date("2026-12-01T10:00:00Z");
  const mins = (m: number) => new Date(t0.getTime() + m * 60000);

  it("clock does not start until the offer is actually sent", () => {
    const d = decideSilence(fresh(), { waitingSince: null, now: mins(9999), reminderWaitMinutes: 60, noReplyWaitMinutes: 60 });
    expect(d.changed).toBe(false);
  });

  it("before the wait time → nothing", () => {
    expect(decideSilence(fresh(), { waitingSince: t0, now: mins(59), reminderWaitMinutes: 60, noReplyWaitMinutes: 60 }).changed).toBe(false);
  });

  it("after the wait time → one reminder; after another wait → NO_RESPONSE", () => {
    const r1 = decideSilence(fresh(), { waitingSince: t0, now: mins(60), reminderWaitMinutes: 60, noReplyWaitMinutes: 60 });
    expect(r1.email).toEqual({ kind: "reminder" });
    expect(r1.next.status).toBe("AWAITING_REPLY");
    const r2 = decideSilence(r1.next, { waitingSince: mins(60), now: mins(120), reminderWaitMinutes: 60, noReplyWaitMinutes: 60 });
    expect(r2.next.status).toBe("NO_RESPONSE");
    expect(r2.email).toBeNull();
  });

  it('"Send reminder now" drafts the reminder immediately, but cannot be used twice to skip waiting', () => {
    const r1 = decideSilence(fresh(), { waitingSince: t0, now: mins(1), reminderWaitMinutes: 1440, noReplyWaitMinutes: 1440, force: true });
    expect(r1.email).toEqual({ kind: "reminder" });
    const r2 = decideSilence(r1.next, { waitingSince: mins(1), now: mins(2), reminderWaitMinutes: 1440, noReplyWaitMinutes: 1440, force: true });
    expect(r2.changed).toBe(false);
  });

  it("the two waits are separate: 45 min before the reminder, then 60 min before NO_RESPONSE", () => {
    const w = { reminderWaitMinutes: 45, noReplyWaitMinutes: 60 };
    expect(decideSilence(fresh(), { waitingSince: t0, now: mins(44), ...w }).changed).toBe(false);
    const r1 = decideSilence(fresh(), { waitingSince: t0, now: mins(45), ...w });
    expect(r1.email).toEqual({ kind: "reminder" });
    expect(r1.reason).toBe("No reply after 45 minutes, so one reminder drafted.");
    // reminder sent at minute 46: NO_RESPONSE only 60 minutes after that, not 45
    expect(decideSilence(r1.next, { waitingSince: mins(46), now: mins(46 + 45), ...w }).changed).toBe(false);
    expect(decideSilence(r1.next, { waitingSince: mins(46), now: mins(46 + 59), ...w }).changed).toBe(false);
    const r2 = decideSilence(r1.next, { waitingSince: mins(46), now: mins(46 + 60), ...w });
    expect(r2.next.status).toBe("NO_RESPONSE");
    expect(r2.reason).toBe("Still no reply 1 hour after the one reminder, so marked NO_RESPONSE; will not contact again.");
  });

  it("checking twice never drafts a second reminder", () => {
    const r1 = decideSilence(fresh(), { waitingSince: t0, now: mins(60), reminderWaitMinutes: 60, noReplyWaitMinutes: 60 });
    const r2 = decideSilence(r1.next, { waitingSince: mins(60), now: mins(61), reminderWaitMinutes: 60, noReplyWaitMinutes: 60 });
    expect(r2.email).toBeNull();
  });
});

describe("plain-English status", () => {
  it("describes each state", () => {
    expect(describeStatus(fresh(), true)).toBe("Email not sent yet: it goes out automatically unless test mode holds it or sending is paused.");
    expect(describeStatus(fresh(), false)).toBe("Offer of Rs 10,000 sent; waiting for reply.");
    expect(describeStatus({ ...fresh(), status: "CONFIRMED", agreed_fee: 12000 }, false)).toBe("Confirmed at Rs 12,000.");
  });
});
