#!/usr/bin/env node
// node cli.js drive.csv: prints what is in an OBD2 log and its fuel trim tables. It reads the file and sends nothing anywhere.
import { readFileSync } from "node:fs";
import { LogError, encodingOf, parseLog } from "./src/log-parse.js";
import { explain, forumText, trimTable } from "./src/log-math.js";
import { leftOut, mafTable, mafText } from "./src/maf-math.js";

const WRONG = {
  empty: "The file is empty.",
  "no-time": "There is no time column, so this does not look like a drive log.",
  workbook: "This is a spreadsheet file. Save it as CSV first.",
  "not-text": "This is not a text file.",
  "comma-clash": "The commas between the columns can't be told from the decimal commas. Export it with semicolons.",
  "no-rows": "There are column names but no rows.",
  "no-numbers": "There is a time column but no column with numbers.",
};
const line = (parts) => parts.map((p) => (typeof p === "string" ? p : `${p[0]} (https://ierlmotors.com${p[1]})`)).join("");
const body = (text) => text.replace(/\n\nMade with .*$/, "");

const file = process.argv[2];
if (!file || file.startsWith("-")) {
  console.log("Usage: node cli.js drive.csv");
  process.exit(file === "--help" || file === "-h" ? 0 : 2);
}
try {
  const bytes = readFileSync(file), log = parseLog(new TextDecoder(encodingOf(bytes)).decode(bytes));
  const trims = trimTable(log), maf = mafTable(log);
  console.log(body(forumText(log, trims)));
  if (trims.bands) for (const p of explain(trims)) console.log(`\n${line(p)}`);
  else console.log(`\n${trims.reason}`);
  if (maf.bands) console.log(`\n${body(mafText(log, maf))}\n${leftOut(maf)}`);
  else if (trims.bands) console.log(`\nNo air flow check: ${maf.reason}`);
} catch (e) {
  if (!(e instanceof LogError) && !e.code) throw e;
  console.error(e instanceof LogError ? WRONG[e.kind] ?? e.kind : `Can't read ${file}: ${e.code}`);
  process.exit(1);
}
