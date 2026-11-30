import { describe, expect, it } from "vitest";
import { formatINR, parseFee } from "@/lib/fees";

describe("parseFee: reads fees the way creators write them", () => {
  it.each([
    ["12k", 12000],
    ["12K", 12000],
    ["12 k", 12000],
    ["12.5k", 12500],
    ["Rs 12,000", 12000],
    ["Rs. 12,000", 12000],
    ["rs12000", 12000],
    ["₹12,000", 12000],
    ["₹ 12,000/-", 12000],
    ["12000 INR", 12000],
    ["INR 12,000.00", 12000],
    ["12,000 rupees", 12000],
    ["12 thousand", 12000],
    ["1 lakh", 100000],
    ["1.2 lakhs", 120000],
    ["1,00,000", 100000],
    ["I'd want 15k for this", 15000],
    ["Can you do Rs 13,000?", 13000],
    ["12k, i.e. Rs 12,000", 12000],
    [12000, 12000],
  ])("%s → %d", (input, expected) => {
    expect(parseFee(input)).toBe(expected);
  });

  it.each([
    ["", "empty"],
    ["sounds good", "no number"],
    ["12", "bare small number is ambiguous"],
    ["1 Reel and 2 Stories", "deliverable counts are not fees"],
    ["12k-15k", "a range is ambiguous"],
    ["12-15k", "a range is ambiguous"],
    ["between 12,000 and 15,000", "two different amounts"],
  ])("%s → null (%s)", (input) => {
    expect(parseFee(input)).toBeNull();
  });

  it("handles null, undefined and bad numbers", () => {
    expect(parseFee(null)).toBeNull();
    expect(parseFee(undefined)).toBeNull();
    expect(parseFee(NaN)).toBeNull();
    expect(parseFee(-5)).toBeNull();
  });

  it("formats with Indian grouping", () => {
    expect(formatINR(13000)).toBe("13,000");
    expect(formatINR(100000)).toBe("1,00,000");
  });
});
