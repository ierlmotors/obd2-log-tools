// The drive logs in logs/: they open, they say what the README says, and they hold nothing about a person or a place.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseLog } from "../src/log-parse.js";
import { trimTable } from "../src/log-math.js";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const files = readdirSync(at("../logs")).filter((f) => f.endsWith(".csv"));
const cli = (...args) => spawnSync(process.execPath, [at("../cli.js"), ...args], { encoding: "utf8" });

test("no VIN, place, date or clock time in any log", () => {
  assert.equal(files.length, 4);
  for (const f of files) {
    const text = readFileSync(at(`../logs/${f}`), "utf8"), head = text.slice(0, text.indexOf("\n"));
    assert.doesNotMatch(head, /\bvin\b|latitude|longitude|altitude|bearing|gps_|date|clock/i, f);
    assert.doesNotMatch(text, /[A-HJ-NPR-Z0-9]{17}|20\d\d-\d\d|\d:\d\d/, f);
    assert.match(text, /^t_s,/, f);
    assert.match(text.split("\n")[1], /^0\.000,/, `${f}: the time starts at 0`);
  }
});

test("every log opens and gives a trim table", () => {
  for (const f of files) {
    const table = trimTable(parseLog(readFileSync(at(`../logs/${f}`), "utf8")));
    assert.ok(table.bands, `${f}: ${table.reason}`);
    assert.equal(table.by, f.startsWith("honda") ? "load" : "maf", f);
  }
});

test("the idle log: bank 1 trim is about 20 points lower with the purge valve closed", () => {
  const [head, ...rows] = readFileSync(at("../logs/mazda-b3000-2003-idle.csv"), "utf8").trim().split("\n").map((l) => l.split(","));
  const cell = (r, name) => (r[head.indexOf(name)] === "" ? NaN : +r[head.indexOf(name)]);
  const mean = (from, to) => {
    const some = rows.filter((r) => cell(r, "t_s") >= from && cell(r, "t_s") < to).map((r) => cell(r, "stft_b1_pct") + cell(r, "ltft_b1_pct")).filter((x) => !Number.isNaN(x));
    return some.reduce((a, x) => a + x, 0) / some.length;
  };
  const open = mean(546, 705), closed = mean(725, 767);
  assert.ok(Math.abs(open - 8.8) < 0.5 && Math.abs(closed + 10.9) < 0.5, `${open.toFixed(1)} open, ${closed.toFixed(1)} closed`);
});

test("the command line: tables for a log, plain words and exit code 1 for a bad file", () => {
  const out = execFileSync(process.execPath, [at("../cli.js"), at("../logs/mazda-b3000-2003-drive.csv")], { encoding: "utf8" });
  assert.match(out, /3 to 6 g\/s +149 +-11\.9 % +-12\.5 %/);
  assert.match(out, /3 to 6 g\/s +122 +-12\.2 % +-12\.8 %/);
  const bad = cli(at("../package.json")), none = cli(at("../nothing.csv"));
  assert.equal(bad.status, 1); assert.match(bad.stderr, /^[A-Z].*\.\n$/);
  assert.equal(none.status, 1); assert.match(none.stderr, /ENOENT/);
  assert.equal(cli().status, 2);
});

test("the command line says what it assumed or left out", () => {
  const dir = mkdtempSync(join(tmpdir(), "obd2-log-")), file = join(dir, "log.csv");
  try {
    writeFileSync(file, `time,rpm,state,Coolant (°C),MAF (g/s),STFT B1 (%),LTFT B1 (%)\n${Array.from({ length: 30 }, (_, i) => `${i * 1000},${900 + i},on,30,4,1,0`).join("\n")}\nend,,,,,,`);
    const out = cli(file).stdout;
    assert.match(out, /time column gives no unit.*seconds/);
    assert.match(out, /stopped and went on again 29 times/);
    assert.match(out, /1 line without a time/);
    assert.match(out, /hold words and not numbers: 1 column\b/);
    assert.doesNotMatch(cli(at("../logs/toyota-camry-2017-drive.csv")).stdout, /Note:/);
  } finally { rmSync(dir, { recursive: true }); }
});
