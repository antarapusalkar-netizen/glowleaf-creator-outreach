import { describe, expect, it } from "vitest";
import { parseWorkbook } from "@/lib/workbook";
import {
  BAD,
  C002,
  CREATOR_HEADER,
  GOOD,
  INV002,
  INVITE_HEADER,
  NOT_EXCEL,
  TEMPLATE_CREATOR,
  TEMPLATE_INVITE,
  buildWorkbook,
  creators,
  invites,
  withCreator,
  withInvite,
} from "./fixtures";

const problems = (r: Awaited<ReturnType<typeof parseWorkbook>>) => r.errors.map((e) => e.problem).join("\n");

describe("template file from the brief", () => {
  it("parses with no errors and exact values", async () => {
    const r = await parseWorkbook(await GOOD[0].build(), "template.xlsx");
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.creators).toEqual([
      { creator_id: "C001", name: "Riya Kapoor", email: "riya.kapoor@example.com", niche: "Skincare", standard_fee: 10000, max_fee: 14000 },
    ]);
    expect(r.invitations).toEqual([
      { invite_id: "INV-001", creator_id: "C001", campaign: "Glow Serum Launch", deliverables: "1 Reel and 2 Stories", post_deadline: "2026-12-15", manager_email: "manager@example.com" },
    ]);
  });

  it("reads a real Excel date cell as YYYY-MM-DD", async () => {
    const file = await buildWorkbook([creators(TEMPLATE_CREATOR), invites(withInvite({ 4: new Date(Date.UTC(2026, 11, 15)) }))]);
    const r = await parseWorkbook(file, "x.xlsx");
    expect(r.ok).toBe(true);
    expect(r.invitations[0].post_deadline).toBe("2026-12-15");
  });

  it("accepts fees written as text with commas, like '10,000'", async () => {
    const file = await buildWorkbook([creators(withCreator({ 4: "10,000", 5: "14,000" })), invites(TEMPLATE_INVITE)]);
    const r = await parseWorkbook(file, "x.xlsx");
    expect(r.ok).toBe(true);
    expect(r.creators[0]).toMatchObject({ standard_fee: 10000, max_fee: 14000 });
  });

  it("tolerates extra columns, different column order, sheet name case and blank rows", async () => {
    const file = await buildWorkbook([
      { name: "creators", rows: [["notes", ...[...CREATOR_HEADER].reverse()], ["x", ...[...TEMPLATE_CREATOR].reverse()], [], ["y", ...[...C002].reverse()]] },
      { name: " Invitations ", rows: [INVITE_HEADER, TEMPLATE_INVITE, INV002] },
    ]);
    const r = await parseWorkbook(file, "x.xlsx");
    expect(r.errors).toEqual([]);
    expect(r.creators.map((c) => c.creator_id)).toEqual(["C001", "C002"]);
    expect(r.invitations).toHaveLength(2);
  });

  it("allows the same creator on two invitations", async () => {
    const file = await buildWorkbook([creators(TEMPLATE_CREATOR), invites(TEMPLATE_INVITE, withInvite({ 0: "INV-002" }))]);
    expect((await parseWorkbook(file, "x.xlsx")).ok).toBe(true);
  });
});

describe("bad files: clear message, nothing valid returned for drafting, never throws", () => {
  const cases: Record<string, { sheet: string; row: number | null; match: RegExp }> = {
    "bad-missing-invitations-sheet.xlsx": { sheet: "File", row: null, match: /"Invitations" sheet is missing/ },
    "bad-missing-creators-sheet.xlsx": { sheet: "File", row: null, match: /"Creators" sheet is missing/ },
    "bad-unknown-creator.xlsx": { sheet: "Invitations", row: 2, match: /no creator C999 in the Creators sheet/ },
    "bad-creator-no-email.xlsx": { sheet: "Creators", row: 2, match: /C001 has no email/ },
    "bad-no-manager-email.xlsx": { sheet: "Invitations", row: 2, match: /INV-001 has no manager_email/ },
    "bad-empty-workbook.xlsx": { sheet: "Creators", row: null, match: /"Creators" sheet is empty/ },
    "bad-header-only.xlsx": { sheet: "Creators", row: null, match: /header but no data rows/ },
    "bad-missing-columns.xlsx": { sheet: "Creators", row: 1, match: /missing columns: email, max_fee/ },
    "bad-duplicate-invite-ids.xlsx": { sheet: "Invitations", row: 3, match: /INV-001 appears twice \(rows 2 and 3\)/ },
    "bad-non-numeric-fee.xlsx": { sheet: "Creators", row: 2, match: /"ten thousand" is not a number/ },
    "bad-max-below-standard.xlsx": { sheet: "Creators", row: 2, match: /max_fee \(9,000\) is lower than standard_fee \(10,000\)/ },
  };

  for (const f of BAD) {
    it(`${f.file}: ${f.description}`, async () => {
      const expected = cases[f.file];
      expect(expected, `no expectation written for ${f.file}`).toBeDefined();
      const r = await parseWorkbook(await f.build(), f.file);
      expect(r.ok).toBe(false);
      const hit = r.errors.find((e) => expected.match.test(e.problem));
      expect(hit, `expected an error matching ${expected.match}, got:\n${problems(r)}`).toBeDefined();
      expect(hit!.sheet).toBe(expected.sheet);
      expect(hit!.row).toBe(expected.row);
    });
  }

  const notExcel: Record<string, RegExp> = {
    "empty.xlsx": /file is empty/,
    "notes.txt": /not an Excel file/,
    "creators.csv": /CSV file/,
    "old.xls": /old \.xls file/,
    "broken.xlsx": /could not be opened as an Excel workbook/,
  };
  for (const f of NOT_EXCEL) {
    it(`${f.file}: ${f.description}`, async () => {
      const r = await parseWorkbook(f.bytes, f.file);
      expect(r.ok).toBe(false);
      expect(r.errors).toHaveLength(1);
      expect(r.errors[0].sheet).toBe("File");
      expect(r.errors[0].problem).toMatch(notExcel[f.file]);
    });
  }

  it("null / undefined input does not throw", async () => {
    expect((await parseWorkbook(null)).ok).toBe(false);
    expect((await parseWorkbook(undefined)).ok).toBe(false);
  });
});

describe("extra row-level checks", () => {
  const run = async (c: unknown[][], i: unknown[][]) =>
    parseWorkbook(await buildWorkbook([creators(...(c as never[][])), invites(...(i as never[][]))]), "x.xlsx");

  it("reports every problem at once, not just the first", async () => {
    const r = await run([withCreator({ 2: null, 4: "abc" })], [withInvite({ 5: null }), withInvite({ 0: "INV-002", 1: "C404" })]);
    expect(r.ok).toBe(false);
    expect(r.errors.length).toBeGreaterThanOrEqual(4);
  });

  it.each([
    ["12k", /"12k" is not a number/],
    [-5000, /must be more than 0/],
    [0, /must be more than 0/],
    [10000.5, /whole number/],
    [null, /standard_fee is empty/],
  ])("standard_fee %s is rejected", async (value, match) => {
    const r = await run([withCreator({ 4: value as never })], [TEMPLATE_INVITE]);
    expect(r.ok).toBe(false);
    expect(problems(r)).toMatch(match);
  });

  it("rejects an invalid creator email", async () => {
    const r = await run([withCreator({ 2: "riya at example" })], [TEMPLATE_INVITE]);
    expect(problems(r)).toMatch(/"riya at example" is not a valid email/);
  });

  it("rejects a duplicate creator_id", async () => {
    const r = await run([TEMPLATE_CREATOR, TEMPLATE_CREATOR], [TEMPLATE_INVITE]);
    expect(problems(r)).toMatch(/Creator ID C001 appears twice \(rows 2 and 3\)/);
  });

  it("rejects missing campaign, deliverables or post_deadline", async () => {
    const r = await run([TEMPLATE_CREATOR], [withInvite({ 2: null, 3: null, 4: null })]);
    expect(problems(r)).toMatch(/no campaign name/);
    expect(problems(r)).toMatch(/no deliverables/);
    expect(problems(r)).toMatch(/no post_deadline/);
  });

  it("does not double-report an invitation whose creator only failed for missing email", async () => {
    const r = await run([withCreator({ 2: null })], [TEMPLATE_INVITE]);
    expect(r.errors).toHaveLength(1);
  });
});
