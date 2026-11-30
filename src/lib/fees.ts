// Reads a fee the way a creator writes it: "12k", "Rs 12,000", "₹12,000/-", "12000 INR", "1.2 lakh".
// Returns whole rupees, or null when the amount is missing or ambiguous (e.g. a range "12-15k").
// Pure code; the AI model never decides the number.

const DATES = /\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/g;
const CURRENCY =/(₹|\brs\.?|\binr\b|\brupees?\b|\/-)/gi;

// number, optional unit. Units: k / thousand, lakh / lac / l.
const AMOUNT = /(\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(k|thousand|lakhs?|lacs?|l)?\b/gi;

export function parseFee(input: string | number | null | undefined): number | null {
  if (input === null || input === undefined) return null;
  if (typeof input === "number") return Number.isFinite(input) && input > 0 ? Math.round(input) : null;

  const s = input
    .toLowerCase()
    .replace(DATES, " ") // "2026-12-15" or "15/12/2026" is a date, not a fee
    .replace(CURRENCY, " ");
  const amounts: number[] = [];
  for (const m of s.matchAll(AMOUNT)) {
    const n = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(n)) continue;
    const unit = (m[2] ?? "").toLowerCase();
    let value = n;
    if (unit === "k" || unit === "thousand") value = n * 1000;
    else if (unit.startsWith("lakh") || unit.startsWith("lac") || unit === "l") value = n * 100000;
    else if (n < 1000) continue; // a bare "12" or "2 reels" is not a fee
    amounts.push(Math.round(value));
  }

  // "12-15k": the first number has no unit but is followed by a dash and a k-amount → a range.
  if (/\d\s*(-|–|to)\s*\d+(\.\d+)?\s*(k|thousand|lakhs?|lacs?|l)\b/i.test(s)) return null;

  const distinct = [...new Set(amounts)];
  return distinct.length === 1 ? distinct[0] : null;
}

/** Indian grouping, e.g. 100000 → "1,00,000". */
export function formatINR(n: number): string {
  return n.toLocaleString("en-IN");
}
