// The MAF check (/maf-scaling-calculator): total fuel trim by air flow, from the rows of a log where a trim says something
// about the air flow reading. It measures and nothing more: no corrected table for an engine computer comes out of here.
// No DOM, so node --test can run it.
import { ABSURD, FAR, NO_TRIMS, TO_GRAMS, WARM, bandLabel, beside, clash, explain, follow, lengthText, readings, signed, total } from "./log-math.js";

// The limits our app uses for the same job.
const STEADY = 150; // rpm per second. Faster than that, the readings of one row belong to different moments.
const OPEN_LOAD = 80; // %. From here on the engine computer may stop correcting (open loop).
const RUNNING = 400; // rpm
const EDGES = [0, 3, 6, 10, 15, 20, 30, 40, 60, 80, Infinity]; // g/s

/**
 * Walks a column forward: the places of the last value at a time, of one at least a second before it and of one after it. With
 * `other` it looks on, up to 10 s, for a value that differs: an app may repeat its last answer for seconds.
 */
function around({ t, v }, other) {
  let i = 0;
  return (at) => {
    while (i + 1 < t.length && t[i + 1] <= at) i++;
    let here = i;
    while (here > 0 && v[here] !== v[here] && at - t[here] <= 5) here--;
    const reach = (way) => {
      let far = here;
      for (let j = here + way; j >= 0 && j < t.length && Math.abs(t[j] - t[here]) <= 10; j += way) {
        if (v[j] !== v[j]) continue;
        far = j;
        if (Math.abs(t[j] - t[here]) >= 1 && !(other && v[j] === v[here])) break;
      }
      return far;
    };
    return [reach(-1), here, reach(1)];
  };
}
/** The fastest change around a moment, per second; NaN when there is nothing to compare with. */
function pace(col) {
  const near = around(col, true), { t, v } = col;
  return (at) => {
    const [a, here, b] = near(at), rates = [a, b].filter((k) => k !== here).map((k) => Math.abs(v[k] - v[here]) / Math.abs(t[k] - t[here]));
    return rates.length ? Math.max(...rates) : NaN;
  };
}
/** Whether a column reads exactly 0 all around a moment. */
function zero(col) {
  const near = around(col);
  return (at) => {
    const [a, , b] = near(at);
    for (let k = a; k <= b; k++) if (col.v[k] !== 0 && col.v[k] === col.v[k]) return false;
    return true;
  };
}

/** The middle half: a quarter of the values lies below it, a quarter above. */
function middleHalf(values) {
  const sorted = Float64Array.from(values).sort(), last = sorted.length - 1;
  return [sorted[Math.floor(last / 4)], sorted[Math.ceil((last * 3) / 4)]];
}

/**
 * Total trim (short + long) per bank by air flow, in g/s. A row is one reading of the short trim, with the air flow of that
 * moment (see `beside`); the other values are the last ones read, at most 5 s before. Gives { by, banks, warm, status, load, used, left, bands: [{ label, rows, trims, spread }] }, where
 * `left` counts the rows that say nothing about the sensor, or { reason, left } when there is no honest table.
 */
export function mafTable(log) {
  const col = Object.fromEntries(log.columns.filter((c) => c.role).map((c) => [c.role, c]));
  const banks = [1, 2].filter((b) => col[`stft${b}`] && col[`ltft${b}`]);
  if (!col.maf) return { reason: "This check needs the air flow reading (MAF) with its unit, and this log has none. Some engines have no air flow sensor and report manifold pressure instead. The check does not work on those." };
  if (!banks.length) return { reason: NO_TRIMS };
  if (!col.rpm) return { reason: "This check needs the engine speed, to tell steady driving from speeding up and slowing down. This log does not have it." };
  const two = clash(log, ["maf", "rpm", ...banks.flatMap((b) => [`stft${b}`, `ltft${b}`])]);
  if (two) return { reason: two };
  const fahrenheit = /^°?f$/i.test(col.coolant?.unit), warm = fahrenheit || /^°?c$/i.test(col.coolant?.unit);
  const base = col[`stft${banks[0]}`], factor = TO_GRAMS[col.maf.unit.toLowerCase()];
  const last = (c, oldest = 5) => follow(c, oldest, log.joins);
  const flow = beside(col.maf, (v) => EDGES.findIndex((e) => v * factor < e), log.joins), rpm = last(col.rpm), ect = warm && last(col.coolant, 120), load = col.load && last(col.load), loop = col.loop && last(col.loop);
  const change = pace(col.rpm), still = banks.map((b) => zero(col[`stft${b}`]));
  const pairs = banks.map((b) => [beside(col[`stft${b}`], Math.round, log.joins), last(col[`ltft${b}`])]);
  const left = { stopped: 0, cold: 0, open: 0, moving: 0, still: 0, junk: 0, apart: 0 }, found = EDGES.slice(1).map(() => ({ rows: 0, totals: banks.map(() => []), seen: banks.map(readings) }));
  let used = 0;
  for (let i = 0; i < base.t.length; i++) {
    if (base.v[i] !== base.v[i]) continue;
    const t = base.t[i], grams = flow(t) * factor, turning = rpm(t), celsius = ect && (fahrenheit ? (ect(t) - 32) / 1.8 : ect(t));
    const both = pairs.map(([short, long]) => [short(t), long(t)]), totals = both.map(([short, long]) => total(short, long)), state = loop && loop(t), full = load && load(t) >= OPEN_LOAD;
    const moving = !(change(t) <= STEADY), stuck = still.map((is) => is(t)).every(Boolean);
    if (turning !== turning) continue;
    if (!(grams >= 0)) { left.apart++; continue; }
    if (!totals.some((x) => x === x)) { if (both.some((x) => !x.some(Number.isNaN))) left.junk++; continue; }
    // Where the log says whether the loop is closed, that counts. Where it does not: high load, or a short trim standing at 0.
    const why = turning < RUNNING ? "stopped" : ect && !(celsius >= WARM) ? "cold" : (loop ? state !== 2 && state !== 16 : full) ? "open" : moving ? "moving" : !loop && stuck ? "still" : null;
    if (why) { left[why]++; continue; }
    const band = found[EDGES.findIndex((e) => grams < e) - 1];
    used++;
    band.rows++;
    totals.forEach((x, b) => { if (x === x) { band.totals[b].push(x); band.seen[b].add(t, [grams, turning, ...both[b]]); } });
  }
  if (left.junk > used) return { reason: ABSURD, left, status: Boolean(loop) };
  if (!used) return { reason: "No row of this log is left to check.", left, status: Boolean(loop) };
  const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length, real = banks.map((_, b) => b).filter((b) => found.some((f) => f.totals[b].length)), all = found.flatMap((b) => b.totals[real[0]]);
  if (Math.abs(mean(all)) > 60) return { reason: ABSURD };
  return {
    by: "maf", banks: real.map((b) => banks[b]), warm, status: Boolean(loop), load: Boolean(load), used, left,
    bands: found.map((b, i) => ({
      label: bandLabel(EDGES[i], EDGES[i + 1], "g/s"), rows: b.rows,
      trims: real.map((k) => (b.seen[k].enough ? mean(b.totals[k]) : null)), spread: real.map((k) => (b.seen[k].enough ? middleHalf(b.totals[k]) : null)),
    })).filter((b) => b.rows),
  };
}

/** Which rows did not count, and why, in one sentence; empty when all did. */
export function leftOut({ left = {}, status }) {
  const words = {
    stopped: "with the engine not running", cold: "with a cold engine (coolant under 70 °C, 158 °F, or not read yet)", open: status ? "with the engine not in closed loop" : "at 80 % engine load or more",
    moving: "with the engine speed changing by more than 150 rpm in a second", still: "where the short trim stood still at 0", junk: "with a fuel trim beyond 60 %, which means the car gave no answer",
    apart: "with no air flow reading from the same second",
  };
  const parts = Object.entries(left).filter(([, n]) => n).map(([why, n]) => `${n.toLocaleString("en-US")} ${n === 1 ? "row" : "rows"} ${words[why]}`);
  return parts.length ? `Left out: ${parts.join(", ")}.` : "";
}

/** What the bands mean, as paragraphs of plain text and [text, link]. Never that a sensor is bad. */
export function meaning(table) {
  const { bands, banks } = table, mean = (b) => b.trims.reduce((a, x) => a + x, 0) / b.trims.length;
  const known = bands.filter((b) => b.trims.every((x) => x !== null));
  // One sensor for the whole engine moves both banks, so a band counts only when both are out the same way.
  const list = (way) => known.filter((b) => b.trims.every((x) => x * way > FAR));
  const say = (some) => some.map((b, i) => (i < some.length - 1 ? b.label.replace(/ g\/s$/, "") : b.label)).join(", ").replace(/, ([^,]*)$/, " and $1");
  const out = [];
  for (const [way, word, amount] of [[1, "low", "more"], [-1, "high", "less"]]) {
    const some = list(way);
    if (!some.length) continue;
    const sizes = some.map((b) => Math.round(Math.abs(mean(b)))), from = Math.min(...sizes), to = Math.max(...sizes);
    out.push([`If the air flow sensor were the only thing wrong, it would read too ${word} at ${say(some)}: there the engine used about ${from === to ? from : `${from} to ${to}`} % ${amount} fuel than the reading asked for${banks.length === 2 ? ", on both banks" : ""}.`]);
  }
  return [...out, ...explain(table)];
}

/** The short and the long trim typed by hand: { total, say } or only { say } when they are not two trims. */
export function byHand(short, long) {
  const [a, b] = [short, long].map((x) => {
    const n = x.trim().replace(/\s*%$/, "").replace(",", ".").replace("−", "-");
    return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(n) ? +n : NaN;
  });
  if (Number.isNaN(a) || Number.isNaN(b)) return { say: [["Type both numbers as your scan tool shows them, with the minus sign when there is one."]] };
  if (Math.abs(a) > 100 || Math.abs(b) > 100) return { say: [["A fuel trim lies between −100 and +100 %."]] };
  const total = Math.round((a + b) * 10) / 10, size = Math.abs(total);
  if (size <= FAR) return { total, say: [["That is within about ±10 %, which is generally considered normal."]] };
  return { total, say: [total > 0
    ? [`The engine computer adds about ${size} % fuel, because it sees a lean mixture. An air leak, too little fuel and an air flow sensor that reads too low all look like this. `, ["What to look at for a lean code (P0171)", "/codes/p0171"]]
    : [`The engine computer takes about ${size} % of the fuel away, because it sees a rich mixture. Too much fuel and an air flow sensor that reads too high both look like this. `, ["What to look at for a rich code (P0172)", "/codes/p0172"]]] };
}

/** The table to paste in a forum. Like the viewer's text it holds nothing from the file but numbers. */
export function mafText(log, table) {
  const { length, rows, often } = lengthText(log), cell = (x) => (x === null ? "too few" : signed(x)).padStart(10);
  return [
    `Air flow check from an OBD2 log: ${length} long, ${rows} ${log.long ? "values" : "rows"}${often && `, ${often}`}`,
    `Total fuel trim (short + long), ${table.warm ? "warm engine, " : ""}steady engine speed, ${table.status ? "closed loop" : table.load ? "under 80 % load" : "engine load not known"}: ${table.used.toLocaleString("en-US")} rows`,
    "",
    `${"Air flow".padEnd(16)}${"Rows".padStart(6)}${table.banks.map((b) => `Bank ${b}`.padStart(10)).join("")}`,
    ...table.bands.map((b) => `${b.label.padEnd(16)}${String(b.rows).padStart(6)}${b.trims.map(cell).join("")}`),
    "", "Made with ierlmotors.com/maf-scaling-calculator",
  ].join("\n");
}
