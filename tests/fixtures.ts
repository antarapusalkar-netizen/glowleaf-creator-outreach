// Builds the template workbook and one broken workbook per bad-file case.
// Used by the tests and by `npm run fixtures` (writes them to fixtures/ for manual testing).
import ExcelJS from "exceljs";

type Cell = string | number | Date | null;
type SheetSpec = { name: string; rows: Cell[][] };

export const CREATOR_HEADER = ["creator_id", "name", "email", "niche", "standard_fee", "max_fee"];
export const INVITE_HEADER = ["invite_id", "creator_id", "campaign", "deliverables", "post_deadline", "manager_email"];

// Exactly the template example row from the brief.
export const TEMPLATE_CREATOR: Cell[] = ["C001", "Riya Kapoor", "riya.kapoor@example.com", "Skincare", 10000, 14000];
export const TEMPLATE_INVITE: Cell[] = ["INV-001", "C001", "Glow Serum Launch", "1 Reel and 2 Stories", "2026-12-15", "manager@example.com"];

// A second test creator so cross-row cases (duplicates, unknown ids) can be built. Test data only.
const C002: Cell[] = ["C002", "Test Creator Two", "creator.two@example.com", "Skincare", 8000, 11000];
const INV002: Cell[] = ["INV-002", "C002", "Glow Serum Launch", "1 Reel", "2026-12-15", "manager@example.com"];

export async function buildWorkbook(sheets: SheetSpec[]): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name);
    for (const r of s.rows) ws.addRow(r);
  }
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

const creators = (...rows: Cell[][]) => ({ name: "Creators", rows: [CREATOR_HEADER, ...rows] });
const invites = (...rows: Cell[][]) => ({ name: "Invitations", rows: [INVITE_HEADER, ...rows] });
const withCreator = (patch: Record<number, Cell>) => TEMPLATE_CREATOR.map((v, i) => (i in patch ? patch[i] : v));
const withInvite = (patch: Record<number, Cell>) => TEMPLATE_INVITE.map((v, i) => (i in patch ? patch[i] : v));

export type Fixture = { file: string; description: string; build: () => Promise<Uint8Array> };

// Size test: 15 made-up test creators in the template's format (fees, campaign etc. copied from the template row).
const pad = (n: number) => String(n).padStart(3, "0");
const SIZE_CREATORS: Cell[][] = Array.from({ length: 15 }, (_, i) => [
  `C${pad(i + 1)}`, `Test Creator ${i + 1}`, `test.creator${i + 1}@example.com`, "Skincare", 10000, 14000,
]);
const SIZE_INVITES: Cell[][] = Array.from({ length: 15 }, (_, i) => withInvite({ 0: `INV-${pad(i + 1)}`, 1: `C${pad(i + 1)}` }));

export const GOOD: Fixture[] = [
  { file: "template.xlsx", description: "Template from the brief (1 creator, 1 invitation)", build: () => buildWorkbook([creators(TEMPLATE_CREATOR), invites(TEMPLATE_INVITE)]) },
  { file: "size-15.xlsx", description: "15 made-up test creators and 15 invitations", build: () => buildWorkbook([creators(...SIZE_CREATORS), invites(...SIZE_INVITES)]) },
];

export const BAD: Fixture[] = [
  { file: "bad-missing-invitations-sheet.xlsx", description: "Invitations sheet missing", build: () => buildWorkbook([creators(TEMPLATE_CREATOR)]) },
  { file: "bad-missing-creators-sheet.xlsx", description: "Creators sheet missing", build: () => buildWorkbook([invites(TEMPLATE_INVITE)]) },
  { file: "bad-unknown-creator.xlsx", description: "Invitation names a creator_id not in Creators", build: () => buildWorkbook([creators(TEMPLATE_CREATOR), invites(withInvite({ 1: "C999" }))]) },
  { file: "bad-creator-no-email.xlsx", description: "Creator has no email", build: () => buildWorkbook([creators(withCreator({ 2: null })), invites(TEMPLATE_INVITE)]) },
  { file: "bad-no-manager-email.xlsx", description: "Invitation has no manager_email", build: () => buildWorkbook([creators(TEMPLATE_CREATOR), invites(withInvite({ 5: null }))]) },
  { file: "bad-empty-workbook.xlsx", description: "Both sheets present but empty", build: () => buildWorkbook([{ name: "Creators", rows: [] }, { name: "Invitations", rows: [] }]) },
  { file: "bad-header-only.xlsx", description: "Headers but no data rows", build: () => buildWorkbook([creators(), invites()]) },
  { file: "bad-missing-columns.xlsx", description: "Creators sheet missing max_fee and email columns", build: () => buildWorkbook([{ name: "Creators", rows: [["creator_id", "name", "niche", "standard_fee"], ["C001", "Riya Kapoor", "Skincare", 10000]] }, invites(TEMPLATE_INVITE)]) },
  { file: "bad-duplicate-invite-ids.xlsx", description: "Same invite_id twice", build: () => buildWorkbook([creators(TEMPLATE_CREATOR, C002), invites(TEMPLATE_INVITE, withInvite({ 1: "C002" }))]) },
  { file: "bad-non-numeric-fee.xlsx", description: "standard_fee is text", build: () => buildWorkbook([creators(withCreator({ 4: "ten thousand" })), invites(TEMPLATE_INVITE)]) },
  { file: "bad-max-below-standard.xlsx", description: "max_fee lower than standard_fee", build: () => buildWorkbook([creators(withCreator({ 5: 9000 })), invites(TEMPLATE_INVITE)]) },
];

// Not Excel at all: raw bytes, not workbooks.
export const NOT_EXCEL: { file: string; description: string; bytes: Uint8Array }[] = [
  { file: "empty.xlsx", description: "0-byte file", bytes: new Uint8Array() },
  { file: "notes.txt", description: "Plain text file", bytes: new TextEncoder().encode("hello, this is not a spreadsheet") },
  { file: "creators.csv", description: "CSV instead of Excel", bytes: new TextEncoder().encode(CREATOR_HEADER.join(",") + "\nC001,Riya Kapoor,riya.kapoor@example.com,Skincare,10000,14000\n") },
  { file: "old.xls", description: "Old binary .xls format", bytes: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]) },
  { file: "broken.xlsx", description: "Zip header but corrupted content", bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8]) },
];

export { C002, INV002, withCreator, withInvite, creators, invites };
