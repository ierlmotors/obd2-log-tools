// The MAF check (/maf-scaling-calculator): which rows count, the sums per air flow band, and what the page may and may not say.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseLog } from "../src/log-parse.js";
import { byHand, leftOut, mafTable, mafText, meaning } from "../src/maf-math.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const words = (paragraphs) => paragraphs.map((p) => p.map((x) => (typeof x === "string" ? x : x[0])).join("")).join("\n");

/** A log with one row a second. `row(i)` gives the cells that differ from a warm, steady engine at 12 g/s and +4 % total. */
function log(rows, row = () => ({}), names = {}) {
  const usual = { maf: 12, short: 1, long: 3, coolant: 88, load: 30 };
  const title = { rpm: "Engine RPM(rpm)", maf: "Mass Air Flow Rate(g/s)", short: "Fuel Trim Bank 1 Short Term(%)", long: "Fuel Trim Bank 1 Long Term(%)", coolant: "Engine Coolant Temperature(°C)", load: "Engine Load(%)", ...names };
  const keys = Object.keys(title).filter((k) => title[k]);
  return parseLog([["Time(s)", ...keys.map((k) => title[k])].join(","), ...Array.from({ length: rows }, (_, i) => { const r = { rpm: 2000 + (i % 5), ...usual, ...row(i) }; return [i, ...keys.map((k) => r[k])].join(","); })].join("\n"));
}
const band = (table, label) => table.bands.find((b) => b.label === label);

// Worked out apart from this code, in a Python script that reads the same file (2026-12-24).
test("our own drive: the bands, with only warm, steady rows below 80 % load", () => {
  const table = mafTable(parseLog(read("../logs/mazda-b3000-2003-drive.csv")));
  assert.deepEqual(table.banks, [1, 2]);
  assert.deepEqual(table.bands.map((b) => [b.label, b.rows, ...b.trims.map((x) => x?.toFixed(1) ?? null)]), [
    ["3 to 6 g/s", 122, "-12.2", "-12.8"], ["6 to 10 g/s", 14, "-5.4", "-5.4"], ["10 to 15 g/s", 15, "-4.1", "-4.5"], ["15 to 20 g/s", 18, "-2.9", "-3.1"],
    ["20 to 30 g/s", 46, "-2.6", "-2.4"], ["30 to 40 g/s", 31, "-2.2", "-1.0"], ["40 to 60 g/s", 1, null, null],
  ]);
  assert.deepEqual([table.used, table.left], [247, { stopped: 0, cold: 0, open: 25, moving: 64, still: 4, junk: 0, apart: 0 }]);
  assert.deepEqual(table.bands[0].spread.map((s) => s.map((x) => x.toFixed(1))), [["-14.1", "-10.9"], ["-14.8", "-12.5"]]);
  assert.match(leftOut(table), /25 rows at 80 % engine load or more.*64 rows with the engine speed changing.*4 rows/);
});

test("what counts: warm, running, steady, closed loop", () => {
  assert.equal(mafTable(log(30)).used, 30);
  assert.equal(band(mafTable(log(30)), "10 to 15 g/s").trims[0], 4);
  assert.equal(mafTable(log(30, (i) => ({ coolant: i < 10 ? 60 : 88 }))).left.cold, 10);
  assert.equal(mafTable(log(30, (i) => ({ coolant: i < 10 ? 140 : 190 }), { coolant: "Engine Coolant Temperature(°F)" })).left.cold, 10, "140 °F is cold");
  assert.equal(mafTable(log(30, (i) => (i < 10 ? { rpm: i < 5 ? 0 : 250 } : {}))).left.stopped, 10, "the starter is not the engine running");
  const pull = mafTable(log(30, (i) => ({ rpm: i < 20 ? 2000 : 2000 + (i - 19) * 200 })));
  assert.equal(pull.left.moving, 11, "the ten rows of the pull and the last one before it");
  assert.equal(mafTable(log(30, (i) => ({ rpm: 2000 + (i % 2) * 140 }))).used, 30, "140 rpm a second is steady");
  assert.equal(mafTable(log(30, (i) => (i < 10 ? { load: 80 } : {}))).left.open, 10, "the app's trim coach draws the same line");
  assert.equal(mafTable(log(30, (i) => (i < 10 ? { short: 0 } : {}))).left.still, 9, "a short trim standing still at 0; the row next to a live one counts");
});

test("a log that says when the engine is in closed loop is believed, in codes or in words", () => {
  for (const [name, open, closed] of [["Fuel system 1 status", 4, 2], ["Fuel system 1 status", 1, 16], ["Fuel system status", "Open loop due to load", "Closed loop"]]) {
    const l = log(30, (i) => ({ status: i < 10 ? open : closed, short: i < 20 ? 0 : 1, load: 95 }), { status: name });
    const table = mafTable(l);
    assert.deepEqual([table.status, table.left.open, table.left.still, table.used], [true, 10, 0, 20], `${name} ${open}`);
  }
  const own = parseLog(["t_s,rpm,coolant_c,maf_gps,stft_b1_pct,ltft_b1_pct,fuel_sys", ...Array.from({ length: 30 }, (_, i) => `${i},2000,88,12,1,3,${i < 5 ? "OL-drive" : i < 10 ? "OL-notready" : i < 12 ? "CL-fault" : "CL"}`)].join("\n"));
  assert.deepEqual([mafTable(own).status, mafTable(own).left.open, mafTable(own).used], [true, 10, 20]);
  assert.equal(mafTable(log(30, () => ({ status: 512 }), { status: "Fuel Status" })).status, false, "a code we do not know is not guessed at");
});

test("too few rows give no number, and a log that cannot answer says why", () => {
  const few = mafTable(log(30, (i) => ({ maf: i < 9 ? 5 : 12 })));
  assert.deepEqual([band(few, "3 to 6 g/s").rows, band(few, "3 to 6 g/s").trims[0], band(few, "3 to 6 g/s").spread[0]], [9, null, null]);
  assert.deepEqual(mafTable(log(30, (i) => ({ maf: i < 15 ? 5 : 12 }))).bands.map((b) => [b.label, b.rows]), [["3 to 6 g/s", 15], ["10 to 15 g/s", 15]]);
  assert.match(mafTable(log(30, undefined, { maf: null })).reason, /air flow/i);
  assert.match(mafTable(log(30, undefined, { long: null })).reason, /long fuel trim/i);
  assert.match(mafTable(log(30, undefined, { rpm: null })).reason, /engine speed/i);
  const cold = mafTable(log(30, () => ({ coolant: 40 })));
  assert.match(cold.reason, /no row/i);
  assert.match(leftOut(cold), /30 rows with a cold engine/);
  assert.match(mafTable(log(30, () => ({ long: 90 }))).reason, /60 %/);
});

test("fast logs: steady is judged over a second, not between two rows a moment apart", () => {
  const lines = ["Time(s),Engine RPM(rpm),Mass Air Flow Rate(g/s),Fuel Trim Bank 1 Short Term(%),Fuel Trim Bank 1 Long Term(%)"];
  for (let i = 0; i < 600; i++) lines.push([(i / 30).toFixed(3), 2000 + (i % 2) * 12, 12, 1, 3].join(","));
  assert.ok(mafTable(parseLog(lines.join("\n"))).used > 590, "12 rpm of flicker at 30 rows a second is no acceleration");
});

test("one value per line (Car Scanner): the readings around a trim are found", () => {
  const lines = ["SECONDS;PID;VALUE;UNITS"];
  for (let i = 0; i < 40; i++) lines.push(...[["Engine RPM", 2000 + (i % 5), "rpm"], ["MAF air flow rate", 12, "g/sec"], ["Engine coolant temperature", 88, "℃"], ["Long term fuel % trim - Bank 1", 3, "%"], ["Short term fuel % trim - Bank 1", 1, "%"]].map(([n, v, u], k) => `"${i + k / 10}";"${n}";"${v}";"${u}"`));
  const table = mafTable(parseLog(lines.join("\n")));
  assert.deepEqual(table.bands.map((b) => [b.label, b.trims[0]]), [["10 to 15 g/s", 4]]);
  assert.ok(table.used >= 38);
});

test("air flow in lb/min is worked out in g/s", () => {
  assert.deepEqual(mafTable(log(30, () => ({ maf: 1.6 }), { maf: "Mass Air Flow Rate(lb/min)" })).bands.map((b) => b.label), ["10 to 15 g/s"]);
});

test("the words follow the numbers and never call the sensor bad", () => {
  const say = (row) => words(meaning(mafTable(log(60, (i) => ({ maf: i < 30 ? 5 : 25, ...row(i) })))));
  assert.match(say((i) => ({ long: i < 30 ? -15 : 0 })), /only thing wrong.*too high at 3 to 6 g\/s/);
  assert.match(say(() => ({ long: 18 })), /only thing wrong.*too low at 3 to 6 and 20 to 30 g\/s/);
  assert.match(say(() => ({ long: 2 })), /generally considered normal/);
  assert.doesNotMatch(say(() => ({ long: 2 })), /only thing wrong/);
  const two = { short2: "Fuel Trim Bank 2 Short Term(%)", long2: "Fuel Trim Bank 2 Long Term(%)" };
  const side = words(meaning(mafTable(log(60, (i) => ({ maf: i < 30 ? 5 : 25, long: 18, short2: 1, long2: 1 }), two))));
  assert.match(side, /Only bank 1 is far out/);
  assert.doesNotMatch(side, /only thing wrong/, "one sensor for both banks does not explain one bank");
});

test("by hand: short plus long, and what it means", () => {
  assert.deepEqual([byHand("3.1", "-9.4").total, byHand("0", "0").total], [-6.3, 0].map((x) => byHand(String(x), "0").total));
  assert.match(words(byHand("8", "7").say), /adds about 15 % fuel/);
  assert.match(words(byHand("-2", "-12").say), /takes about 14 % of the fuel away/);
  assert.match(words(byHand("-2", "5").say), /normal/);
  assert.match(words(byHand("5", "5").say), /normal/, "ten is still within ten");
  assert.equal(byHand("5", "").total, undefined);
  assert.equal(byHand("5", "abc").total, undefined);
  assert.match(words(byHand("5", "400").say), /−100/);
  assert.equal(byHand("2,5", "1").total, 3.5, "a decimal comma");
  assert.equal(byHand("3.1%", "-9.4 %").total, -6.3, "scan tools show the percent sign");
  assert.equal(byHand("0x10", "1").total, undefined, "not a number a scan tool shows");
});

test("the text to copy holds the bands and nothing about the person", () => {
  const l = log(30, () => ({ who: 5 }), { who: "Anna 1HGCM82633A004352" }), text = mafText(l, mafTable(l));
  assert.match(text, /10 to 15 g\/s\s+30\s+\+4\.0 %/);
  assert.match(text, /Made with ierlmotors\.com\/maf-scaling-calculator$/);
  assert.doesNotMatch(text, /Anna|1HG/);
});

test("500,000 rows are worked out in time", { timeout: 60000 }, () => {
  const n = 500000, t = Float64Array.from({ length: n }, (_, i) => i / 10);
  const col = (role, unit, f) => ({ role, unit, name: role, t, v: Float32Array.from({ length: n }, (_, i) => f(i)), step: 0.1 });
  const big = { rows: n, seconds: n / 10, step: 0.1, joins: [], columns: [col("rpm", "rpm", (i) => 2000 + 900 * Math.sin(i / 300)), col("maf", "g/s", (i) => 3 + (i % 90)), col("coolant", "°C", () => 88), col("stft1", "%", (i) => (i % 9) - 4), col("ltft1", "%", () => -3), col("stft2", "%", (i) => (i % 7) - 3), col("ltft2", "%", () => -3)] };
  const start = performance.now(), table = mafTable(big), ms = performance.now() - start;
  console.log(`500,000 rows checked: ${ms.toFixed(0)} ms`);
  assert.ok(table.used > 100000 && ms < 10000, `${ms} ms`);
});

test("the text says under 80 % load only when the log has the load", () => {
  const without = parseLog(`time (s),rpm,Coolant (°C),MAF (g/s),STFT B1 (%),LTFT B1 (%)\n${Array.from({ length: 30 }, (_, i) => `${i},${900 + i},90,4,${i % 3},0`).join("\n")}`);
  const said = mafText(without, mafTable(without));
  assert.doesNotMatch(said, /80 % load/);
  assert.match(said, /engine load not known/);
});
