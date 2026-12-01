// POST /api/upload — upload the Excel file, get back JSON: validation errors, statuses and drafts.
// Accepts multipart/form-data (any field name; the first file is used) or the raw file as the request body.
import { json, safe } from "@/lib/api";
import { createBatch } from "@/lib/batches";
import { processOutbox } from "@/lib/send";
import { batchView } from "@/lib/view";
import { parseWorkbook } from "@/lib/workbook";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BYTES = 4 * 1024 * 1024;

export const POST = safe(async (req: Request) => {
  let bytes: ArrayBuffer | null = null;
  let fileName = "upload.xlsx";
  const type = req.headers.get("content-type") ?? "";

  if (type.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return json({ ok: false, errors: [fileError("The upload could not be read. Please choose the Excel file again.")] }, 400);
    }
    const file = [...form.values()].find((v): v is File => typeof v === "object" && v !== null && "arrayBuffer" in v);
    if (!file) return json({ ok: false, errors: [fileError("No file was attached. Please choose your Excel (.xlsx) file.")] }, 400);
    fileName = file.name || fileName;
    bytes = await file.arrayBuffer();
  } else {
    bytes = await req.arrayBuffer();
    fileName = req.headers.get("x-file-name") || fileName;
  }

  if (bytes.byteLength > MAX_BYTES) {
    return json({ ok: false, errors: [fileError("The file is larger than 4 MB. Please upload only the Creators and Invitations sheets.")] }, 413);
  }

  const parsed = await parseWorkbook(bytes, fileName);
  const { batchId, ok } = await createBatch(parsed, fileName, "real");
  // Automatic sending (Gmail automation). Pause, test mode and the other safety rules decide what actually goes out.
  // A sending problem never fails the upload: the emails stay queued and the timer retries.
  if (ok) await processOutbox(batchId).catch((err) => console.error("send after upload failed", err));
  // 200 even for a rejected file: the request was handled; ok=false and errors[] explain why.
  return json(await batchView(batchId));
});

function fileError(problem: string) {
  return { sheet: "File", row: null, column: null, problem };
}
