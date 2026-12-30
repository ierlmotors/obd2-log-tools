// Run: node --test
// Reading other apps' CSV logs, the fuel trim table and the text to copy.
// The small logs below are written by hand in the shape each app saves.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LogError, MAX_COLUMNS, createReader, encodingOf, parseLog } from "../src/log-parse.js";
import { clock, explain, forumText, thin, trimTable, valueAt } from "../src/log-math.js";
import { mafTable } from "../src/maf-math.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const near = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);
const by = (log, role) => log.columns.find((c) => c.role === role);
const named = (log, name) => log.columns.find((c) => c.name === name);
const values = (col) => [...col.v].map((x) => (Number.isNaN(x) ? null : Math.round(x * 1000) / 1000));
const kind = (text) => { try { parseLog(text); } catch (e) { assert.ok(e instanceof LogError, String(e)); return e.kind; } return "opened"; };
const rows = (n, line) => Array.from({ length: n }, (_, i) => line(i)).join("\n");

const drive = parseLog(read("../logs/mazda-b3000-2003-drive.csv"));

test("our own drive gives exactly the trim table the logging guide prints", () => {
  const table = trimTable(drive);
  assert.equal(table.by, "maf");
  assert.deepEqual(table.bands.map((b) => [b.label, b.rows, b.trims[0].toFixed(1), b.trims[1].toFixed(1)]), [
    ["3 to 6 g/s", 149, "-11.9", "-12.5"],
    ["6 to 10 g/s", 27, "-5.2", "-4.9"],
    ["10 to 20 g/s", 41, "-3.4", "-3.6"],
    ["20 to 40 g/s", 103, "-2.1", "-1.3"],
    ["40 g/s and up", 20, "1.1", "0.7"],
  ]);
});

test("our own drive: length, rows, units from the column names, nothing about the car or the place", () => {
  assert.equal(drive.rows, 340);
  assert.equal(clock(drive.seconds), "14:58");
  near(drive.step, 2.6, 0.3);
  assert.deepEqual([by(drive, "rpm").unit, by(drive, "speed").unit, by(drive, "coolant").unit, by(drive, "maf").unit, by(drive, "stft1").unit], ["rpm", "km/h", "°C", "g/s", "%"]);
  assert.equal(by(drive, "rpm").v[0], 2554.75);
  assert.ok(!drive.columns.some((c) => c.name.startsWith("map")), "empty columns are left out");
  assert.doesNotMatch(read("../logs/mazda-b3000-2003-drive.csv"), /[A-HJ-NPR-Z0-9]{17}|latitude|longitude|gps_|vin/i);
});

test("our own drive reads as the guide reads it", () => {
  const text = explain(trimTable(drive)).flat().map((p) => (typeof p === "string" ? p : p[0])).join(" ");
  assert.match(text, /small, steady amount of extra fuel/);
  assert.match(text, /Both banks move together/);
});

test("Torque Pro: repeated header, '-' for missing, text dates, GPS position dropped", () => {
  const head = "GPS Time, Device Time, Longitude, Latitude,GPS Speed (Meters/second),Engine Coolant Temperature(°C),Engine RPM(rpm),Air Fuel Ratio(Commanded)(:1),Speed (OBD)(km/h)";
  const log = parseLog([
    head,
    "Wed Aug 05 18:57:56 GMT+01:00 2026,05-ago.-2026 23:59:58.500,-79.5,43.1,0.0,87.5,1728,-,0",
    "Wed Aug 05 18:57:57 GMT+01:00 2026,05-ago.-2026 23:59:59.500,-79.5,43.1,0.0,-,1700,14.7,3",
    head,
    "-,06-ago.-2026 00:00:00.500,-,-,-,88,1650,-,12",
  ].join("\r\n"));
  assert.equal(log.rows, 3);
  assert.deepEqual([...log.columns[0].t], [0, 1, 2]);
  assert.deepEqual(values(by(log, "coolant")), [87.5, null, 88]);
  assert.deepEqual([by(log, "speed").name, by(log, "speed").unit, by(log, "coolant").unit], ["Speed (OBD)", "km/h", "°C"]);
  assert.equal(log.columns.filter((c) => /l(at|ong)itude/i.test(c.name)).length, 0);
  assert.equal(log.hidden, 2);
  assert.doesNotMatch(JSON.stringify(log.columns.map((c) => [...c.v])), /43\.1|79\.5/);
});

test("Torque Pro: a repeated header with other columns after a stop starts a second recording", () => {
  const log = parseLog(["Device Time, Engine RPM(rpm)", "01-Jan-2026 10:00:00.000,800", "01-Jan-2026 10:00:01.000,900", "Device Time, Speed (OBD)(mph), Engine RPM(rpm)",
    "01-Jan-2026 12:00:00.000,30,2000", "01-Jan-2026 12:00:01.000,31,2100"].join("\n"));
  assert.deepEqual(values(by(log, "rpm")), [800, 900, 2000, 2100]);
  assert.deepEqual(values(by(log, "speed")), [null, null, 30, 31]);
  assert.equal(log.joins.length, 1);
  assert.equal(log.seconds, 2); // the two hours in between are not part of the log
});

test("clock times: am and pm, ISO, and the mm:ss.s a spreadsheet leaves behind", () => {
  const t = (...stamps) => [...parseLog(`Time,Engine RPM(rpm)\n${stamps.map((s) => `${s},800`).join("\n")}`).columns[0].t].map((x) => Math.round(x * 1000) / 1000);
  assert.deepEqual(t("11:59:59 AM", "12:00:01 PM", "12:00:02.5 PM"), [0, 2, 3.5]);
  assert.deepEqual(t("2026-10-03T11:29:13.5+02:00", "2026-10-03T11:29:15+02:00"), [0, 1.5]);
  assert.deepEqual(t("59:58.7", "59:59.7", "00:00.7"), [0, 1, 2]);
  assert.deepEqual(t("10:00:02.0", "10:00:01.9", "10:00:03.0").length, 3); // a clock set back a little is not a new day
  assert.ok(t("10:00:02.0", "10:00:01.9", "10:00:03.0")[2] < 2);
  assert.deepEqual(t("1700000000000", "1700000000500"), [0, 0.5]);
});

test("Car Scanner: one value per line, each reading keeps its own times", () => {
  const log = parseLog(['\ufeff"SECONDS";"PID";"VALUE";"UNITS";"LATITUDE";"LONGTITUDE";', '"100.25";"Engine RPM";"751";"rpm";"43.1";"-79.5";', '"100.25";"Engine RPM x1000";"0.8";"rpm";"43.1";"-79.5";',
    '"100.5";"Short term fuel % trim - Bank 1";"-3,125";"%";"43.1";"-79.5";', '"101";"Engine coolant temperature";"40";"℃";"43.1";"-79.5";', '"102.25";"Engine RPM";"800";"rpm";"43.1";"-79.5";'].join("\r\n"));
  assert.equal(log.long, true);
  assert.deepEqual([...by(log, "rpm").t], [0, 2]);
  assert.deepEqual(values(by(log, "rpm")), [751, 800]);
  assert.deepEqual([by(log, "coolant").unit, by(log, "coolant").t[0]], ["°C", 0.75]);
  assert.deepEqual(values(by(log, "stft1")), [-3.125]);
  assert.equal(log.rows, 5);
  assert.match(forumText(log, trimTable(log)), /^OBD2 log: 0:02 long, 5 values, 2\.5 per second$/m);
});

test("OBD Fusion and OBDLink: comment lines first, commas inside no quotes, mph, °F and lb/min", () => {
  const log = parseLog(["\ufeff# StartTime = 05/08/2026 05:07:24.6705 PM", "# FuelCalculationMethod = MassAirFlow",
    "Time (sec), Engine coolant temperature (°F), Vehicle speed (MPH), Engine RPM (RPM), Mass air flow rate (lb/min), Short term fuel % trim - Bank 1 (%), Long term fuel % trim - Bank 1 (%), O2 voltage (Bank 1  Sensor 1) (V), Latitude (deg)",
    "0.000,192.2,0.6213712,671.25,0.5,1.5,2.5,0.4,43.1", "1.035,192.2,0.6213712,671.25,0.5,1.5,2.5,0.4,43.1"].join("\r\n"));
  assert.deepEqual([by(log, "coolant").unit, by(log, "speed").unit, by(log, "maf").unit], ["°F", "MPH", "lb/min"]);
  assert.deepEqual([by(log, "stft1").name, by(log, "ltft1").name], ["Short term fuel % trim - Bank 1", "Long term fuel % trim - Bank 1"]);
  assert.ok(named(log, "O2 voltage (Bank 1  Sensor 1)"));
  near(log.columns[0].t[1], 1.035);
});

test("FORScan: semicolons, milliseconds, values held between updates, words left out by name", () => {
  const log = parseLog(["time(ms);MISFIRE;ECT(°C);RPM(1/min);SHRTFT1(%);LONGFT1(%);O2S12(V)", "0;No;-;-;-;-;-", "72;No;96;1100;-1,5;0,78;-0,01", "150;No;96;1105;-1,5;0,78;-0,01"].join("\n"));
  near(log.columns[0].t[2], 0.15, 1e-6);
  assert.deepEqual(values(by(log, "stft1")), [null, -1.5, -1.5]);
  assert.deepEqual([by(log, "rpm").unit, by(log, "ltft1").name], ["1/min", "LONGFT1"]);
  assert.deepEqual(log.words, ["MISFIRE"]);
});

test("RomRaider: msec, units after a footnote star, Subaru names for the trims", () => {
  const log = parseLog(["Time (msec),A/F Correction #1 (%),A/F Learning #1 (%),Engine Load* (g/rev),Engine Speed (rpm),Intake Air Temperature (F),Mass Airflow (g/s),Mass Airflow Sensor Voltage (V)",
    "0,0.78,-3.91,0.33,1342,50,7.57,1.58", "86,0.78,-3.91,0.33,1359,50,7.57,1.56"].join("\n"));
  assert.deepEqual(["stft1", "ltft1", "rpm", "maf"].map((r) => by(log, r)?.name), ["A/F Correction #1", "A/F Learning #1", "Engine Speed", "Mass Airflow"]);
  assert.equal(by(log, "load"), undefined, "load in g/rev is not load in %");
  assert.deepEqual([named(log, "Engine Load*").unit, named(log, "Intake Air Temperature").unit], ["g/rev", "F"]);
});

test("HP Tuners: sections before the table, units on a line of their own", () => {
  const log = parseLog(["HP Tuners CSV Log File", "Version: 1.0", "", "[Log Information]", "Creation Time: 01/11/2022 12:21:13 pm", "Notes: ", "", "[Channel Information]", "0,12,16,7,6,51,31001",
    "Offset,Engine RPM (SAE),Mass Airflow (SAE),Long Term Fuel Trim Bank 1 (SAE),Short Term Fuel Trim Bank 1 (SAE),Engine Coolant Temp (SAE),AEM - AFR", "s,rpm,g/s,%,%,°C,", "", "[Channel Data]",
    "868.855,2719.8,4.97,-0.78125,13.28125,99,12.061", "868.881,2716,4.92,-0.78125,13.28125,99,12.1"].join("\r\n"));
  assert.equal(log.rows, 2);
  assert.equal(log.skipped, 0);
  assert.deepEqual([by(log, "rpm").unit, by(log, "maf").unit, by(log, "coolant").unit, named(log, "AEM - AFR").unit], ["rpm", "g/s", "°C", ""]);
  near(log.columns[0].t[1], 0.026, 1e-6);
  near(by(log, "ltft1").v[0], -0.78125);
});

test("plain CSV: tabs, semicolons with decimal commas, thousands, old Mac line ends, two columns of one name", () => {
  const tab = parseLog("time\tRPM\tspeed (mph)\n0\t800\t0,5\n1\t1.250,5\t1,5\n");
  assert.deepEqual(values(by(tab, "rpm")), [800, 1250.5]);
  assert.deepEqual(values(by(tab, "speed")), [0.5, 1.5]);
  const quoted = parseLog('Time (s),"Engine RPM (rpm)",X (a)\n0.5,"1,250",2.5\n1.5,"1,300.5",2.5\n');
  assert.deepEqual(values(by(quoted, "rpm")), [1250, 1300.5]);
  assert.deepEqual(values(parseLog('Time (s),"Boost ""A"", psi"\n0,"1,5"\n1,"2,25"').columns[0]), [1.5, 2.25]);
  const mac = parseLog("time (s),a,a\r0,1,2\r1,3,4\r");
  assert.deepEqual(mac.columns.map((c) => c.name), ["a", "a (2)"]);
  assert.equal(mac.rows, 2);
});

test("a time column without a unit is taken as seconds, and the page is told", () => {
  assert.equal(parseLog("time,rpm\n0,800\n1,900").noTimeUnit, true);
  assert.equal(parseLog("time (ms),rpm\n0,800\n1000,900").noTimeUnit, false);
  assert.equal(parseLog("Uhr,rpm\n10:00:00,800\n10:00:01,900").rows, 2); // an unknown name is fine when it holds clock times
});

test("a log cut off in the middle of its last line loses only that line", () => {
  assert.deepEqual(values(parseLog("time (s),rpm,speed (km/h)\n0,800,5\n1,900,6\n2,85").columns[0]), [800, 900]);
});

test("empty files, other files and files without a time column get a kind of their own", () => {
  assert.equal(kind(""), "empty");
  assert.equal(kind(" \r\n\r\n"), "empty");
  assert.equal(kind("PK\u0003\u0004\u0000\u0000\u0000xl/workbook.xml"), "workbook");
  assert.equal(kind("\u0000\u0001\u0002binary\u0000,\n"), "not-text");
  assert.equal(kind("Dear diary,\ntoday I drove, a lot, and it was fine.\nBye"), "no-time");
  assert.equal(kind("RPM,Speed\n800,0\n900,5"), "no-time");
  assert.equal(kind("time (s),rpm\n"), "no-rows");
  assert.equal(kind("time (s),rpm\n0,800"), "no-rows"); // one row is no graph
  assert.equal(kind("time (s),state\n0,on\n1,off"), "no-numbers");
  assert.equal(kind(`time (s),rpm,speed\n${rows(20, (i) => `${i},800,5,12,5`)}`), "comma-clash");
});

test("a header with HTML in it stays plain text", () => {
  const evil = '<img src=x onerror="alert(1)">';
  const log = parseLog(`time (s),"${evil.replaceAll('"', '""')}",rpm\n0,1,800\n1,2,900`);
  assert.equal(log.columns[0].name, evil);
  assert.doesNotMatch(forumText(log, trimTable(log)), /img|alert/);
});

test("a header with thousands of columns is cut to what the page can hold", () => {
  const log = parseLog(`time (s),${rows(5000, (i) => `c${i}`).replaceAll("\n", ",")}\n0,${"1,".repeat(5000)}\n1,${"2,".repeat(5000)}`);
  assert.equal(log.columns.length, MAX_COLUMNS);
});

test("the reader gives the same log however the file is cut into pieces", () => {
  const text = read("../logs/mazda-b3000-2003-drive.csv").replaceAll("\n", "\r\n");
  const reader = createReader();
  for (let i = 0; i < text.length; i += 777) reader.push(text.slice(i, i + 777));
  const log = reader.end();
  assert.equal(log.rows, 340);
  assert.deepEqual(trimTable(log), trimTable(drive));
});

test("encodings: UTF-8 with and without BOM, UTF-16, and the old Windows one that ° often comes in", () => {
  assert.equal(encodingOf(new TextEncoder().encode("ECT(°C)")), "utf-8");
  assert.equal(encodingOf(Uint8Array.of(0xff, 0xfe, 0x41, 0)), "utf-16le");
  assert.equal(encodingOf(Uint8Array.of(0x45, 0x43, 0x54, 0xb0, 0x43)), "windows-1252");
  assert.equal(encodingOf(new TextEncoder().encode("ECT(°").slice(0, 5)), "utf-8"); // cut inside a letter
});

const trims = (n, { ect = 90, unit = "°C", maf = (i) => (i % 2 ? 4 : 30), mafUnit = "g/s", b1 = () => 1, b2, rpm = (i) => 900 + (i % 3) } = {}) => parseLog([
  `time (s),Engine RPM(rpm),Engine Coolant Temperature(${unit}),Mass Air Flow Rate(${mafUnit}),Fuel Trim Bank 1 Short Term(%),Fuel Trim Bank 1 Long Term(%)${b2 ? ",Fuel Trim Bank 2 Short Term(%),Fuel Trim Bank 2 Long Term(%)" : ""}`,
  rows(n, (i) => [i, rpm(i), typeof ect === "function" ? ect(i) : ect, maf(i), b1(i), 0, ...(b2 ? [b2(i), 0] : [])].join()),
].join("\n"));
const said = (log) => explain(trimTable(log)).flat().map((p) => (typeof p === "string" ? p : p[0])).join(" ");

test("the trim table counts warm rows only, with the engine running, and says when it can't tell", () => {
  const warm = trimTable(trims(100, { ect: (i) => (i < 40 ? 50 : 90) }));
  assert.equal(warm.used, 60);
  assert.equal(warm.warm, true);
  assert.equal(trimTable(trims(100, { ect: (i) => (i < 40 ? 140 : 190), unit: "°F" })).used, 60);
  assert.equal(trimTable(trims(100, { rpm: (i) => (i < 40 ? 0 : 800) })).used, 60);
  assert.equal(trimTable(trims(100, { unit: "x" })).warm, false, "a temperature without a known unit is not guessed");
  assert.match(trimTable(trims(100, { ect: 40 })).reason, /warm/);
});

test("the trim table turns lb/min and kg/h into g/s, and refuses an air flow without a unit", () => {
  assert.equal(trimTable(trims(100, { maf: () => 0.6, mafUnit: "lb/min" })).bands[0].label, "3 to 6 g/s"); // 4.5 g/s
  assert.equal(trimTable(trims(100, { maf: () => 14.4, mafUnit: "kg/h" })).bands[0].label, "3 to 6 g/s"); // 4 g/s
  assert.ok(trimTable(trims(100, { mafUnit: "x" })).reason);
});

test("engine load stands in when there is no air flow", () => {
  const log = parseLog(`time (s),rpm,Engine Coolant Temperature(°C),Engine Load(%),SHRTFT1(%),LONGFT1(%)\n${rows(60, (i) => `${i},${900 + (i % 3)},90,${i % 2 ? 22 : 65},2,3`)}`);
  const table = trimTable(log);
  assert.equal(table.by, "load");
  assert.deepEqual(table.bands.map((b) => [b.label, b.rows, b.trims[0]]), [["20 to 40 %", 30, 5], ["60 to 80 %", 30, 5]]);
});

test("a band with too few rows gives no number", () => {
  const table = trimTable(trims(60, { maf: (i) => (i < 9 ? 50 : 4) }));
  assert.deepEqual(table.bands.map((b) => [b.label, b.rows, b.trims[0]]), [["3 to 6 g/s", 51, 1], ["40 g/s and up", 9, null]]);
  // 40 rows a second: ten rows are a quarter of a second, too short to mean anything
  const fast = parseLog(`time (s),rpm,ECT(°C),Mass Airflow (g/s),STFT1(%),LTFT1(%)\n${rows(600, (i) => `${i / 40},${900 + (i % 3)},90,${i < 20 ? 50 : 4},1,1`)}`);
  assert.deepEqual(trimTable(fast).bands.map((b) => b.trims[0]), [2, null]);
});

/** Rows written `rate` times a second by an app that asks the car only every `every` seconds and repeats its answers in between. */
const held = (seconds, rate, every, cells) => parseLog(["Time (s),Engine RPM (rpm),Coolant (°C),MAF (g/s),Fuel Trim Bank 1 Short Term (%),Fuel Trim Bank 1 Long Term (%)",
  ...Array.from({ length: seconds * rate }, (_, i) => [i / rate, ...cells(Math.floor(i / rate / every))].join())].join("\n"));
const nothing = (table) => !table.bands || table.bands.every((b) => b.trims.every((x) => x === null));

test("one answer repeated in many rows is one reading, not a table", () => {
  for (const every of [2, 6, 9]) {
    const log = held(120, 20, every, (n) => (n === 5 ? [1500, 90, 8, 12.5, 6.25] : [1500 + (n % 3), 90, 4, n % 2, 0]));
    for (const table of [trimTable(log), mafTable(log)]) assert.equal(table.bands.find((b) => b.label === "6 to 10 g/s").trims[0], null, `every ${every} s`);
  }
  assert.ok(nothing(trimTable(held(60, 10, 60, () => [1500, 90, 8, 12.5, 6.25]))), "an app that lost the car and goes on writing");
  assert.equal(trimTable(held(60, 10, 1, (n) => [1500 + (n % 3), 90, 8, 2, 1])).bands[0].trims[0], 3, "one answer a second for a minute is enough");
});

test("a changing engine speed is seen through repeated answers", () => {
  const swing = (every) => (n) => { const far = Math.abs(((n * every) % 12) - 6); return [1000 + far * 300, 90, 5 + far * 8, 8 - far * 3, 0]; };
  for (const every of [1, 2, 3]) assert.ok(nothing(mafTable(held(120, 10, every, swing(every)))), `every ${every} s`);
});

test("99.2 and -100 % mean no answer and stay out of the averages", () => {
  for (const junk of [99.21875, -100]) {
    const log = trims(100, { maf: () => 8, b1: (i) => (i % 10 ? 2 : junk) });
    assert.deepEqual([trimTable(log).bands[0].trims[0], mafTable(log).bands[0].trims[0], mafTable(log).left.junk], [2, 2, 10]);
  }
  const noBank2 = trims(60, { b2: () => 99.21875 });
  assert.deepEqual([trimTable(noBank2).banks, mafTable(noBank2).banks], [[1], [1]], "a car that answers so for a bank it does not have");
});

test("a warm reading from before a stop does not count for the next start", () => {
  const log = parseLog(`time (s),Engine RPM(rpm),Engine Coolant Temperature(°C),Mass Air Flow Rate(g/s),STFT1(%),LTFT1(%)\n${rows(80, (i) => (i < 40 ? `${i},${900 + (i % 3)},90,8,1,0` : `${i + 4000},${900 + (i % 3)},,8,25,0`))}`);
  assert.equal(log.joins.length, 1);
  assert.deepEqual([trimTable(log).used, trimTable(log).bands[0].trims[0], mafTable(log).used], [40, 1, 40]);
});

test("columns that only look like the trims are left alone, wherever they stand", () => {
  for (const name of ["SHRTFT11 (%)", "SHRTFT12 (%)", "STFT B1S2 (%)", "Short term fuel trim target (%)", "Total short+long trim B1 (%)", "Fuel Trim STFT+LTFT total (%)", "Commanded MAF (g/s)", "EGR MAF (g/s)",
    "Long Term Fuel Trim Cell", "Long Term Fuel Trim Learned Cells (%)", "Target coolant temp (°C)", "Transmission coolant temp (°C)", "Engine RPM rate (rpm/s)", "Engine speed setpoint (rpm)"]) {
    const log = parseLog(`time (s),${name},Engine RPM(rpm),Engine Coolant Temperature(°C),Mass Air Flow Rate(g/s),STFT1(%),LTFT1(%)\n${rows(60, (i) => `${i},50,${900 + (i % 3)},90,8,1,1`)}`);
    assert.equal(log.columns[0].role, undefined, name);
    assert.deepEqual(trimTable(log).bands.map((b) => [b.label, b.trims[0]]), [["6 to 10 g/s", 2]], name);
  }
  const two = parseLog(`time (s),Fuel Trim Short 2 (%),Fuel Trim Long 2 (%),Fuel Trim Short 1 (%),Fuel Trim Long 1 (%)\n${rows(5, (i) => `${i},20,0,1,1`)}`);
  assert.deepEqual(two.columns.map((c) => c.role), ["stft2", "ltft2", "stft1", "ltft1"]);
});

/** One value per line, as Car Scanner writes it: every `round` seconds the air flow, the engine speed and, `late` seconds on, the trims. */
const asked = (rounds, round, late, state) => parseLog(['"SECONDS";"PID";"VALUE";"UNITS"', ...Array.from({ length: rounds }, (_, i) => {
  const t = i * round, line = (at, pid, value, unit) => `"${at.toFixed(2)}";"${pid}";"${value}";"${unit}"`;
  return [line(t, "MAF air flow rate", state(t).flow, "g/sec"), line(t + 0.05, "Engine RPM", 2000 + (i % 3), "rpm"),
    line(t + late, "Short term fuel % trim - Bank 1", state(t + late).trim, "%"), line(t + late + 0.05, "Long term fuel % trim - Bank 1", 0, "%")].join("\n");
})].join("\n"));

test("a trim read seconds after the air flow is not put down to that air flow", () => {
  const swing = (length) => (t) => (Math.floor(t / length) % 2 ? { flow: 30, trim: -8 } : { flow: 8, trim: 12 });
  for (const [round, late] of [[4, 2.9], [4, 2], [5, 2.5], [1, 0.3]]) {
    const log = asked(400, round, late, swing(11));
    for (const table of [trimTable(log), mafTable(log)]) {
      const at = (label) => table.bands.find((b) => b.label.startsWith(label)).trims[0];
      const wrong = Math.max(Math.abs(at("6 to") - 12), Math.abs((table.bands.find((b) => /^(20|30) to 40/.test(b.label)).trims[0]) + 8));
      assert.ok(wrong < 1, `round ${round} s, trim ${late} s late: ${wrong} off`);
    }
    if (round > 1) assert.ok(trimTable(log).apart > 50 && mafTable(log).left.apart > 50, "and the rows left out are counted");
  }
  assert.match(trimTable(asked(100, 9, 4, swing(9))).reason, /from the same second/);
  assert.equal(trimTable(asked(100, 4, 2.9, (t) => ({ flow: 8 + (t % 1), trim: 5 }))).bands[0].trims[0], 5, "a slow app is fine while the air flow stays in its band");
});

test("two columns of one kind: used when they agree, no table when they do not", () => {
  const two = (name, value) => parseLog(`time (s),Engine RPM (rpm),Mass Air Flow Rate (g/s),STFT1 (%),LTFT1 (%),${name}\n${rows(60, (i) => `${i},${900 + (i % 3)},8,1,1,${value(i)}`)}`);
  for (const [name, value] of [["Mass Airflow (g/s)", () => 8.2], ["Mass Air Flow Rate (g/s)", () => 8], ["MAF (kg/h)", () => 28.8], ["MAF (g/s)", () => 0], ["Engine RPM (SAE) (rpm)", () => 940], ["Load (%)", () => 30]]) {
    for (const table of [trimTable(two(name, value)), mafTable(two(name, value))]) assert.equal(table.bands?.[0].trims[0], 2, `${name}: ${table.reason}`);
  }
  for (const [name, value] of [["Mass Air Flow Rate (g/s)", () => 37], ["MAF (kg/h)", () => 8], ["Short term fuel trim bank 1 (%)", () => 15]]) {
    for (const table of [trimTable(two(name, value)), mafTable(two(name, value))]) assert.match(table.reason ?? "", /two columns for the same reading/, name);
  }
});

test("a VIN inside a column name is not shown; ordinary long names are", () => {
  const names = (...n) => parseLog(`time (s),${n.join()}\n${rows(5, (i) => [i, ...n.map(() => i)].join())}`).columns.map((c) => c.name);
  assert.deepEqual(names("My car 1FTYR14U1XTA12345 rpm", "log_1ftyr14u1xta12345_load", "EngineTempSensor1", "12345678901234567", "SHRTFT11 raw"), ["My car (VIN) rpm", "log_(VIN)_load", "EngineTempSensor1", "12345678901234567", "SHRTFT11 raw"]);
});

test("our first logs named the trims without a unit", () => {
  const log = parseLog(`t_s,rpm,maf_gps,stft1,ltft1,stft2,ltft2\n${rows(40, (i) => `${i},${705 + (i % 3)},3.59,16.41,-14.06,14.06,-13.28`)}`);
  assert.deepEqual([trimTable(log).banks, trimTable(log).bands[0].trims.map((x) => x.toFixed(2))], [[1, 2], ["2.35", "0.78"]]);
});

test("names of FORScan, Techstream and sensor-style air flow; a dot after a zero is a decimal point", () => {
  const roles = (head) => parseLog(`${head}\n${rows(5, (i) => `${i},1500,90,8,2,3,30`)}`).columns.map((c) => c.role).join();
  assert.equal(roles("time(s),RPM.OBDII(1/min),ECT.OBDII(°C),MAF.OBDII(g/s),SHRTFT1.OBDII(%),LONGFT1.OBDII(%),LOAD.OBDII(%)"), "rpm,coolant,maf,stft1,ltft1,load");
  assert.equal(roles("Time (s),Engine Speed (rpm),Coolant Temp (°C),MAF (gm/s),Short FT #1 (%),Long FT #1 (%),Calculate Load (%)"), "rpm,coolant,maf,stft1,ltft1,load");
  for (const name of ["Mass air flow sensor A (g/s)", "Mass Air Flow Sensor (g/s)", "Air flow rate (MAF) (g/s)"]) assert.equal(parseLog(`Time (s),${name}\n${rows(5, (i) => `${i},8`)}`).columns[0].role, "maf", name);
  const log = parseLog(`Time (s);RPM (rpm);MAF (g/s);Wert\n${rows(5, (i) => `${i}.250;1500.000;8.125;12,5`).replace("1.250", "0.250")}`);
  assert.deepEqual(log.columns.map((c) => c.v[0]), [1500, 8.125, 12.5]);
});

test("trims no engine can have are not averaged into a table", () => {
  assert.match(trimTable(trims(60, { b1: () => 90 })).reason, /60 %/);
});

test("the sentences follow the guide, for each pattern", () => {
  assert.match(said(trims(60, { b1: () => 4 })), /generally considered normal/);
  assert.match(said(trims(60, { b1: (i) => (i % 2 ? 18 : 2) })), /unmetered air/);
  assert.match(said(trims(60, { b1: (i) => (i % 2 ? -18 : -2) })), /extra fuel/);
  assert.match(said(trims(60, { b1: () => 18 })), /fuel delivery or air metering/);
  assert.match(said(trims(60, { b1: (i) => (i % 2 ? 2 : 18) })), /fuel delivery or air metering/);
  assert.match(said(trims(60, { b1: () => 18, b2: () => 1 })), /Only bank 1 is far out/);
  assert.match(said(trims(60, { b1: () => 18, b2: () => 17 })), /Both banks move together/);
  assert.match(said(trims(60, { maf: () => 4, b1: () => 18 })), /one band/);
  const links = explain(trimTable(drive)).flat().filter((p) => Array.isArray(p)).map((p) => p[1]);
  for (const l of links) assert.match(l, /^\/(obd2-data-logging|codes\/p\d{4})$/);
});

test("the text for a forum has the facts and nothing about the person", () => {
  const text = forumText(drive, trimTable(drive));
  assert.match(text, /^OBD2 log: 14:58 long, 340 rows, one every 2\.\d s$/m);
  assert.match(text, /^3 to 6 g\/s +149 +-11\.9 % +-12\.5 %$/m);
  assert.match(text, /Made with ierlmotors\.com\/obd2-log-viewer$/);
  assert.match(text, /^Readings: engine speed, road speed, air flow, .*fuel trims bank 1 and 2 and 8 more$/m);
  // Column names come from the file, so the text only uses our own words for readings we know, and a count for the rest.
  const log = parseLog("time (s),Engine RPM(rpm),Anna's car 1HGCM82633A004352 (%),GPS Speed (km/h),Altitude (m)\n0,800,1,2,3\n1,900,1,2,3");
  const plain = forumText(log, trimTable(log));
  assert.match(plain, /engine speed and 1 more/);
  assert.doesNotMatch(plain, /Anna|1HG|gps|altitude/i);
});

test("thinning for the graph keeps every spike and breaks the line at a stop", () => {
  const n = 100000, t = Float64Array.from({ length: n }, (_, i) => i / 10), v = new Float32Array(n).fill(800);
  v[54321] = 6500; v[77777] = 0;
  const line = thin({ t, v }, 0, n / 10, 600, [], 60);
  const ys = [...line].filter((_, i) => i % 2);
  assert.ok(line.length <= 600 * 8 + 8);
  assert.ok(ys.includes(6500) && ys.includes(0));
  const gap = thin({ t: Float64Array.of(0, 1, 500, 501), v: Float32Array.of(1, 2, 3, 4) }, 0, 501, 600, [], 60);
  assert.deepEqual([...gap].map((x) => (Number.isNaN(x) ? null : x)), [0, 1, 1, 2, null, null, 500, 3, 501, 4]);
  const join = thin({ t: Float64Array.of(0, 1, 2, 3), v: Float32Array.of(1, NaN, 3, 4) }, 0, 3, 600, [1.5], 60);
  assert.equal([...join].filter(Number.isNaN).length, 2);
});

test("the value at a moment is the nearest one, and none when nothing is near", () => {
  const col = { t: Float64Array.of(0, 1, 2, 100), v: Float32Array.of(5, NaN, 7, 9) };
  assert.equal(valueAt(col, 0.9, 10), 5);
  assert.equal(valueAt(col, 1.2, 10), 7);
  assert.ok(Number.isNaN(valueAt(col, 50, 10)));
  assert.equal(valueAt(col, 101, 10), 9);
});

test("500,000 rows (about 50 MB) are read in time and in small steps", () => {
  const head = "Device Time,Engine RPM(rpm),Engine Coolant Temperature(°C),Mass Air Flow Rate(g/s),Fuel Trim Bank 1 Short Term(%),Fuel Trim Bank 1 Long Term(%),Speed (OBD)(km/h),Engine Load(%),Throttle(%),Intake(°C),A(x),B(x),C(x)\n";
  const two = (x) => String(x).padStart(2, "0");
  const line = (i) => `03-Oct-2026 ${two(Math.floor(i / 36000) % 24)}:${two(Math.floor(i / 600) % 60)}:${two(Math.floor(i / 10) % 60)}.${i % 10}00,${800 + (i % 3000)}.25,${85 + (i % 5)},${3 + (i % 50)}.12345,${(i % 9) - 4}.6875,-3.90625,${i % 120},${i % 100}.19607925,-,31,0.12345678,12.3456789,-1.25\n`;
  const parts = Array.from({ length: 50 }, (_, p) => rows(10000, (i) => line(p * 10000 + i).trimEnd()) + "\n");
  assert.ok(parts.reduce((n, p) => n + p.length, 0) > 48e6);
  const start = performance.now();
  const reader = createReader();
  reader.push(head);
  let longest = 0;
  for (const p of parts) { const s = performance.now(); reader.push(p); longest = Math.max(longest, performance.now() - s); }
  const log = reader.end();
  const table = trimTable(log);
  const ms = performance.now() - start;
  assert.equal(log.rows, 500000);
  assert.equal(table.used, 500000);
  console.log(`500,000 rows: ${Math.round(ms)} ms, longest step ${Math.round(longest)} ms`);
  assert.ok(ms < 20000, `${ms} ms`); // the CI runner has one slow core; about 2 s on a laptop
});

test("a coolant unit in words is a temperature too, so a cold engine stays out", () => {
  for (const [unit, cold, hot] of [["degC", 30, 90], ["deg C", 30, 90], ["Celsius", 30, 90], ["ºC", 30, 90], ["degF", 90, 190], ["deg F", 90, 190], ["Fahrenheit", 90, 190]]) {
    assert.match(trimTable(trims(60, { unit, ect: cold })).reason ?? "a table", /warm engine/, unit);
    assert.equal(trimTable(trims(60, { unit, ect: hot })).warm, true, unit);
  }
  const bare = parseLog(`time (s),rpm,Coolant,MAF (g/s),STFT B1 (%),LTFT B1 (%)\n${rows(30, (i) => `${i},${900 + i},30,4,1,0`)}`);
  assert.match(forumText(bare, trimTable(bare)), /no coolant reading with its unit, cold rows may be in/);
});

test("short names for position and a VIN after an underscore are not read; sideways g and long trims are", () => {
  const log = parseLog("time (s),Lat,Lon (deg),lng,gps_lat,GPS Long,Latitud,vehicle_vin,Lat G (g),Long FT #1 (%),Short FT #1 (%)\n0,1,2,3,4,5,6,7,8,9,10\n1,1,2,3,4,5,6,7,8,9,11");
  assert.deepEqual(log.columns.map((c) => c.name), ["Lat G", "Long FT #1", "Short FT #1"]);
  assert.equal(log.hidden, 7);
});
