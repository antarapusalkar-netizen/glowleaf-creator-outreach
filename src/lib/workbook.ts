// Reads the uploaded Excel file and validates it (Step 0).
// Pure: no database, no network. Never throws: every problem becomes a plain-language error.
import ExcelJS from "exceljs";

export type Creator = {
  creator_id: string;
  name: string;
  email: string;
  niche: string;
  standard_fee: number;
  max_fee: number;
};

export type Invitation = {
  invite_id: string;
  creator_id: string;
  campaign: string;
  deliverables: string;
  post_deadline: string;
  manager_email: string;
};

export type FileError = {
  sheet: "File" | "Creators" | "Invitations";
  row: number | null; // Excel row number as the manager sees it (header is row 1)
  column: string | null;
  problem: string;
};

export type ParseResult =
  | { ok: true; creators: Creator[]; invitations: Invitation[]; errors: [] }
  | { ok: false; creators: Creator[]; invitations: Invitation[]; errors: FileError[] };

export const CREATOR_COLUMNS = ["creator_id", "name", "email", "niche", "standard_fee", "max_fee"] as const;
export const INVITATION_COLUMNS = [
  "invite_id",
  "creator_id",
  "campaign",
  "deliverables",
  "post_deadline",
  "manager_email",
] as const;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Row = { rowNumber: number; values: Record<string, unknown> };

export async function parseWorkbook(data: ArrayBuffer | Uint8Array | null | undefined, fileName = ""): Promise<ParseResult> {
  const fail = (problem: string): ParseResult => ({
    ok: false,
    creators: [],
    invitations: [],
    errors: [{ sheet: "File", row: null, column: null, problem }],
  });

  const bytes = data instanceof Uint8Array ? data : data ? new Uint8Array(data) : new Uint8Array();
  if (bytes.length === 0) return fail("The file is empty. Please upload the Excel file with the Creators and Invitations sheets.");

  const lower = fileName.toLowerCase();
  // .xlsx files are zip archives and start with "PK".
  const looksLikeXlsx = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!looksLikeXlsx) {
    if (lower.endsWith(".xls")) {
      return fail("This is an old .xls file. Please open it in Excel and save it as .xlsx, then upload again.");
    }
    if (lower.endsWith(".csv")) {
      return fail("This is a CSV file. Please upload an Excel (.xlsx) file with two sheets: Creators and Invitations.");
    }
    return fail("This is not an Excel file. Please upload an .xlsx file with two sheets: Creators and Invitations.");
  }

  const wb = new ExcelJS.Workbook();
  try {
    // exceljs's types expect a Node Buffer; a Uint8Array works at runtime.
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
  } catch {
    return fail("The file could not be opened as an Excel workbook. It may be damaged or a different file type. Please re-save it as .xlsx and try again.");
  }

  const errors: FileError[] = [];
  const creatorsSheet = findSheet(wb, "Creators");
  const invitesSheet = findSheet(wb, "Invitations");
  const sheetNames = wb.worksheets.map((s) => `"${s.name}"`).join(", ") || "none";
  if (!creatorsSheet) {
    errors.push({ sheet: "File", row: null, column: null, problem: `The "Creators" sheet is missing. Sheets found: ${sheetNames}.` });
  }
  if (!invitesSheet) {
    errors.push({ sheet: "File", row: null, column: null, problem: `The "Invitations" sheet is missing. Sheets found: ${sheetNames}.` });
  }
  if (!creatorsSheet || !invitesSheet) return { ok: false, creators: [], invitations: [], errors };

  const creatorRows = readSheet(creatorsSheet, "Creators", CREATOR_COLUMNS, errors);
  const inviteRows = readSheet(invitesSheet, "Invitations", INVITATION_COLUMNS, errors);
  if (!creatorRows || !inviteRows) return { ok: false, creators: [], invitations: [], errors };

  // ---- Creators ----
  const creators: Creator[] = [];
  const creatorsById = new Map<string, Creator>();
  const creatorFirstRow = new Map<string, number>();
  for (const { rowNumber, values } of creatorRows) {
    const err = (column: string | null, problem: string) =>
      errors.push({ sheet: "Creators", row: rowNumber, column, problem });

    const creator_id = text(values.creator_id);
    const email = text(values.email);
    if (!creator_id) err("creator_id", "creator_id is empty.");
    if (!email) err("email", `Creator ${creator_id || "(no id)"} has no email address, so they cannot be contacted.`);
    else if (!EMAIL_RE.test(email)) err("email", `"${email}" is not a valid email address.`);

    const standard = fee(values.standard_fee);
    const max = fee(values.max_fee);
    if (typeof standard === "string") err("standard_fee", `standard_fee ${standard}`);
    if (typeof max === "string") err("max_fee", `max_fee ${max}`);
    if (typeof standard === "number" && typeof max === "number" && max < standard) {
      err("max_fee", `max_fee (${fmt(max)}) is lower than standard_fee (${fmt(standard)}). max_fee must be the same or higher.`);
    }

    if (creator_id) {
      const first = creatorFirstRow.get(creator_id);
      if (first !== undefined) {
        err("creator_id", `Creator ID ${creator_id} appears twice (rows ${first} and ${rowNumber}). Each creator must be listed once.`);
        continue;
      }
      creatorFirstRow.set(creator_id, rowNumber);
    }

    if (creator_id && email && typeof standard === "number" && typeof max === "number") {
      const c: Creator = { creator_id, name: text(values.name), email, niche: text(values.niche), standard_fee: standard, max_fee: max };
      creators.push(c);
      creatorsById.set(creator_id, c);
    }
  }

  // ---- Invitations ----
  const invitations: Invitation[] = [];
  const inviteFirstRow = new Map<string, number>();
  for (const { rowNumber, values } of inviteRows) {
    const err = (column: string | null, problem: string) =>
      errors.push({ sheet: "Invitations", row: rowNumber, column, problem });

    const invite_id = text(values.invite_id);
    const creator_id = text(values.creator_id);
    const manager_email = text(values.manager_email);
    const campaign = text(values.campaign);
    const deliverables = text(values.deliverables);
    const post_deadline = dateText(values.post_deadline);
    const label = invite_id || "this invitation";

    if (!invite_id) err("invite_id", "invite_id is empty.");
    else {
      const first = inviteFirstRow.get(invite_id);
      if (first !== undefined) err("invite_id", `Invite ID ${invite_id} appears twice (rows ${first} and ${rowNumber}). Each invite ID must be unique.`);
      else inviteFirstRow.set(invite_id, rowNumber);
    }

    if (!creator_id) err("creator_id", `${label} has no creator_id.`);
    else if (!creatorFirstRow.has(creator_id)) {
      err("creator_id", `${label} is for creator ${creator_id}, but there is no creator ${creator_id} in the Creators sheet.`);
    }

    if (!manager_email) err("manager_email", `${label} has no manager_email, so nobody can receive escalations or the summary.`);
    else if (!EMAIL_RE.test(manager_email)) err("manager_email", `"${manager_email}" is not a valid email address.`);

    if (!campaign) err("campaign", `${label} has no campaign name.`);
    if (!deliverables) err("deliverables", `${label} has no deliverables.`);
    if (!post_deadline) err("post_deadline", `${label} has no post_deadline.`);

    if (invite_id && creator_id && manager_email && campaign && deliverables && post_deadline) {
      invitations.push({ invite_id, creator_id, campaign, deliverables, post_deadline, manager_email });
    }
  }

  if (errors.length > 0) return { ok: false, creators, invitations, errors };
  return { ok: true, creators, invitations, errors: [] };
}

// ---------- helpers ----------

function findSheet(wb: ExcelJS.Workbook, name: string) {
  const want = name.toLowerCase();
  return wb.worksheets.find((s) => s.name.trim().toLowerCase() === want);
}

function readSheet(
  sheet: ExcelJS.Worksheet,
  sheetName: "Creators" | "Invitations",
  required: readonly string[],
  errors: FileError[],
): Row[] | null {
  // Header = first non-empty row.
  let headerRowNumber = 0;
  const colIndex = new Map<string, number>();
  for (let r = 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const cells: string[] = [];
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      cells[col] = text(cell.value).toLowerCase().replace(/\s+/g, "_");
    });
    if (cells.some(Boolean)) {
      headerRowNumber = r;
      cells.forEach((h, col) => {
        if (h && !colIndex.has(h)) colIndex.set(h, col);
      });
      break;
    }
  }

  if (headerRowNumber === 0) {
    errors.push({ sheet: sheetName, row: null, column: null, problem: `The "${sheetName}" sheet is empty. It needs a header row and at least one row of data.` });
    return null;
  }

  const missing = required.filter((c) => !colIndex.has(c));
  if (missing.length > 0) {
    errors.push({
      sheet: sheetName,
      row: headerRowNumber,
      column: null,
      problem: `The "${sheetName}" sheet is missing ${missing.length === 1 ? "column" : "columns"}: ${missing.join(", ")}. Expected columns: ${required.join(", ")}.`,
    });
    return null;
  }

  const rows: Row[] = [];
  for (let r = headerRowNumber + 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const values: Record<string, unknown> = {};
    let any = false;
    for (const c of required) {
      const v = cellValue(row.getCell(colIndex.get(c)!).value);
      values[c] = v;
      if (v !== null && v !== undefined && String(v).trim() !== "") any = true;
    }
    if (any) rows.push({ rowNumber: r, values }); // fully blank rows are skipped
  }

  if (rows.length === 0) {
    errors.push({ sheet: sheetName, row: null, column: null, problem: `The "${sheetName}" sheet has a header but no data rows.` });
    return null;
  }
  return rows;
}

// Unwraps exceljs cell shapes: rich text, hyperlinks (emails often are), formulas, errors.
function cellValue(v: ExcelJS.CellValue): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  if (typeof v === "object") {
    const o = v as unknown as Record<string, unknown>;
    if ("error" in o) return { cellError: String(o.error) };
    if ("result" in o) return cellValue(o.result as ExcelJS.CellValue);
    if ("richText" in o && Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((t) => t.text).join("");
    if ("text" in o) {
      const t = o.text;
      if (typeof t === "string") return t;
      if (t && typeof t === "object" && "richText" in (t as object)) return cellValue(t as ExcelJS.CellValue);
    }
    if ("hyperlink" in o) return String(o.hyperlink).replace(/^mailto:/i, "");
    return null;
  }
  return v;
}

function text(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return isoDate(v);
  if (typeof v === "object") return ""; // cell errors like #N/A
  return String(v).trim();
}

// Fee in the sheet: a positive whole number. Accepts 10000 and "10,000". Anything else is an error.
// Returns a number, or a string describing the problem.
function fee(v: unknown): number | string {
  if (v === null || v === undefined || (typeof v === "string" && v.trim() === "")) return "is empty.";
  if (typeof v === "object" && !(v instanceof Date)) return "has a spreadsheet error instead of a number.";
  let n: number;
  if (typeof v === "number") n = v;
  else {
    const s = String(v).trim();
    if (!/^\d{1,3}(,\d{2,3})*$|^\d+$/.test(s)) return `"${s}" is not a number. Please enter a plain number like 10000.`;
    n = Number(s.replace(/,/g, ""));
  }
  if (!Number.isFinite(n)) return "is not a number.";
  if (!Number.isInteger(n)) return `${n} must be a whole number of rupees.`;
  if (n <= 0) return `${n} must be more than 0.`;
  return n;
}

function dateText(v: unknown): string {
  if (v instanceof Date) return isoDate(v);
  return text(v);
}

// exceljs reads Excel dates as UTC midnight; use UTC parts so the date never shifts by timezone.
function isoDate(d: Date): string {
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
}

function fmt(n: number) {
  return n.toLocaleString("en-IN");
}
