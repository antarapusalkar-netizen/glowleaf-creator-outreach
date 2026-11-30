// Writes the template and every bad test file into fixtures/ so they can be uploaded by hand.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BAD, GOOD, NOT_EXCEL } from "../tests/fixtures";

async function main() {
  const dir = join(process.cwd(), "fixtures");
  mkdirSync(dir, { recursive: true });
  for (const f of [...GOOD, ...BAD]) {
    writeFileSync(join(dir, f.file), await f.build());
    console.log("wrote", f.file, "-", f.description);
  }
  for (const f of NOT_EXCEL) {
    writeFileSync(join(dir, f.file), f.bytes);
    console.log("wrote", f.file, "-", f.description);
  }
}

main();
