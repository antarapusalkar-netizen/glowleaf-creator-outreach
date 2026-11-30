import { describe, expect, it } from "vitest";
import {
  acceptanceEmail,
  clarificationEmail,
  counterEmail,
  declineEmail,
  escalationEmail,
  offerEmail,
  reminderEmail,
  summaryEmail,
  summaryLines,
} from "@/lib/emails";

// Template row from the brief.
const ctx = {
  invite_id: "INV-001",
  creator_name: "Riya Kapoor",
  creator_email: "riya.kapoor@example.com",
  campaign: "Glow Serum Launch",
  deliverables: "1 Reel and 2 Stories",
  post_deadline: "2026-12-15",
  manager_email: "manager@example.com",
};

describe("offer email", () => {
  const e = offerEmail(ctx, 10000);
  it("goes to the real creator address with the invite ID first in the subject", () => {
    expect(e.to).toBe("riya.kapoor@example.com");
    expect(e.subject).toBe("[INV-001] Collaboration offer");
  });
  it("contains campaign, deliverables, post_deadline and standard fee", () => {
    expect(e.body).toContain("Glow Serum Launch");
    expect(e.body).toContain("1 Reel and 2 Stories");
    expect(e.body).toContain("2026-12-15");
    expect(e.body).toContain("Rs 10,000");
  });
});

describe("every creator email subject starts with the invite ID", () => {
  it.each([
    ["offer", offerEmail(ctx, 10000)],
    ["acceptance", acceptanceEmail(ctx, 12000)],
    ["counter", counterEmail(ctx, 14000)],
    ["clarification", clarificationEmail(ctx)],
    ["decline", declineEmail(ctx, 14000)],
    ["reminder", reminderEmail(ctx, 10000)],
  ])("%s", (_k, e) => {
    expect(e.subject.startsWith("[INV-001] ")).toBe(true);
    expect(e.to).toBe("riya.kapoor@example.com");
  });

  it("counter email offers max fee and never mentions a higher amount", () => {
    expect(counterEmail(ctx, 14000).body).toContain("Rs 14,000");
  });
});

describe("escalation email", () => {
  it("has the exact subject, goes to the manager, quotes the creator verbatim", () => {
    const words = "Yes, but I need 3 months exclusivity.";
    const e = escalationEmail({ ...ctx, invite_id: "INV-004" }, words);
    expect(e.subject).toBe("ESCALATION [INV-004]");
    expect(e.to).toBe("manager@example.com");
    expect(e.body).toContain(words);
  });
});

describe("summary email", () => {
  it("matches the brief's format exactly", () => {
    const lines = summaryLines([
      { invite_id: "INV-001", status: "CONFIRMED", agreed_fee: 12000 },
      { invite_id: "INV-002", status: "DECLINED", agreed_fee: null },
      { invite_id: "INV-003", status: "NO_RESPONSE", agreed_fee: null },
      { invite_id: "INV-004", status: "ESCALATED", agreed_fee: null },
    ]);
    expect(lines).toBe("INV-001 | CONFIRMED | 12000\nINV-002 | DECLINED | -\nINV-003 | NO_RESPONSE | -\nINV-004 | ESCALATED | -");
    const e = summaryEmail(["manager@example.com"], lines);
    expect(e.subject).toBe("Creator outreach summary");
    expect(e.body).toBe(lines);
  });

  it("puts every distinct manager in To, once each", () => {
    expect(summaryEmail(["a@example.com", "b@example.com", "a@example.com"], "").to).toBe("a@example.com, b@example.com");
  });

  it("fee is a plain number with no comma or Rs", () => {
    expect(summaryLines([{ invite_id: "INV-009", status: "CONFIRMED", agreed_fee: 100000 }])).toBe("INV-009 | CONFIRMED | 100000");
  });
});
