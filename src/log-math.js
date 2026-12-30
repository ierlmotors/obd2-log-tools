// What the log viewer works out from a log (see log-parse.js): the fuel trim table, what it points to, the text for a forum,
// and the points to draw. No DOM, so node --test can run it.

export const ROLE_NAMES = {
  rpm: "Engine speed", speed: "Road speed", stft1: "Short trim, bank 1", ltft1: "Long trim, bank 1", stft2: "Short trim, bank 2", ltft2: "Long trim, bank 2",
  maf: "Air flow", coolant: "Coolant", load: "Engine load", throttle: "Throttle", iat: "Intake air", map: "Manifold pressure", timing: "Ignition timing", loop: "Fuel system status",
};

export const WARM = 70; // °C. A cold engine is fuelled on purpose, so its trims say nothing.
export const FAR = 10; // %. The guide: a total within about ±10 % is generally considered normal.
export const MIN_ROWS = 10; // a band with fewer readings that stand on their own (see `readings`) gets no number
export const TO_GRAMS = { "g/s": 1, "g/sec": 1, "gm/s": 1, "gm/sec": 1, "lb/min": 453.59237 / 60, "kg/h": 1 / 3.6, "kg/hr": 1 / 3.6 };
const BANDS = {
  maf: { edges: [0, 3, 6, 10, 20, 40, Infinity], unit: "g/s" },
  load: { edges: [0, 20, 40, 60, 80, Infinity], unit: "%" },
};
export const bandLabel = (from, to, unit) => (from === 0 ? `Under ${to} ${unit}` : to === Infinity ? `${from} ${unit} and up` : `${from} to ${to} ${unit}`);

export const NO_TRIMS = "The table needs the short and the long fuel trim of a bank, in percent. This log does not have both. A short trim that reads 0 from start to end counts as missing.";

export const ABSURD = "Most fuel trims in this file are more than 60 % off. That is more likely how the app saved them than what the engine did, so there is no table.";

/**
 * Walks a column forward: the last value at or before a time, or NaN when that is older than `oldest` seconds or from before a
 * stop of the recording (`joins`): a warm engine an hour ago says nothing about this start.
 */
export function follow(col, oldest, joins = []) {
  let i = 0, value = NaN, at = -Infinity, j = 0, start = -Infinity;
  return (t) => {
    for (; i < col.t.length && col.t[i] <= t; i++) if (col.v[i] === col.v[i]) { value = col.v[i]; at = col.t[i]; }
    while (j < joins.length && joins[j] <= t) start = joins[j++];
    return at >= start && t - at <= oldest ? value : NaN;
  };
}

/**
 * A column at the moment another reading was taken. Apps that ask for one reading after the other can be seconds late, and by then
 * the engine does something else. So: a value within a second, or the last one (5 s) when the next one is in the same `place`.
 */
export function beside(col, place, joins = []) {
  const known = [];
  for (let i = 0; i < col.t.length; i++) if (col.v[i] === col.v[i]) known.push(i);
  let k = 0, j = 0, start = -Infinity;
  return (t) => {
    while (k < known.length && col.t[known[k]] <= t) k++;
    while (j < joins.length && joins[j] <= t) start = joins[j++];
    const a = known[k - 1], b = known[k];
    const since = a !== undefined && col.t[a] >= start ? t - col.t[a] : Infinity, until = b !== undefined && col.t[b] < (joins[j] ?? Infinity) ? col.t[b] - t : Infinity;
    if (since <= 1.001) return col.v[a];
    if (until <= 1.001) return col.v[b];
    return since <= 5 && until <= 5 && place(col.v[a]) === place(col.v[b]) ? col.v[a] : NaN;
  };
}

const APART = { maf: [1, 0.1], load: [5, 0.1], rpm: [100, 0.05], stft1: [3, 0], ltft1: [3, 0], stft2: [3, 0], ltft2: [3, 0] };
/** Two columns of one kind that disagree: which one is right is not ours to guess. Gives the sentence, or null. */
export function clash(log, roles) {
  for (const twin of log.columns) {
    if (!roles.includes(twin.twin) || !APART[twin.twin]) continue;
    const first = log.columns.find((c) => c.role === twin.twin), [least, part] = APART[twin.twin];
    const grams = (c) => (twin.twin === "maf" ? TO_GRAMS[c.unit.toLowerCase()] : 1), at = beside(first, () => 0, log.joins);
    let both = 0, off = 0;
    for (let i = 0; i < twin.t.length; i++) {
      const x = at(twin.t[i]) * grams(first), y = twin.v[i] * grams(twin);
      if (x !== x || y !== y) continue;
      both++;
      if (Math.abs(x - y) > Math.max(least, part * Math.abs(x))) off++;
    }
    if (off > both / 5) return `This log has two columns for the same reading (${ROLE_NAMES[twin.twin].toLowerCase()}) and they disagree, so there is no table.`;
  }
  return null;
}

/** Short plus long. Beyond 60 % either way it is not a trim: apps save "no answer" as 99.2 or -100. */
export const total = (short, long) => (Math.abs(short) > 60 || Math.abs(long) > 60 ? NaN : short + long);

/**
 * Counts the readings that stand on their own: at most one a second, and only when something changed since the last one. An app that
 * asks the car slowly, or lost it, writes its last answer into many rows. Forty copies of one trim are one reading.
 */
export function readings() {
  let n = 0, at = -Infinity, last = [];
  return {
    add(t, values) {
      if (t - at < 0.999 || values.every((v, i) => Object.is(v, last[i]))) return;
      n++; at = t; last = values;
    },
    get enough() { return n >= MIN_ROWS; },
  };
}

/**
 * Total trim (short + long) per bank, averaged by air flow or, without one, by engine load. Warm rows with the engine running
 * only. A row is one reading of the short trim, with the air flow of that moment (see `beside`); the other values are the last
 * ones read, at most 5 s before. Gives { by, warm, used, apart, banks, bands: [{ label, rows, trims }] }, or { reason } when there is no honest table.
 */
export function trimTable(log) {
  const col = Object.fromEntries(log.columns.filter((c) => c.role).map((c) => [c.role, c]));
  const banks = [1, 2].filter((b) => col[`stft${b}`] && col[`ltft${b}`]);
  if (!banks.length) return { reason: NO_TRIMS };
  const by = col.maf ? "maf" : col.load ? "load" : null;
  if (!by) return { reason: "The table needs air flow (MAF) with its unit, or engine load in percent. This log has neither." };
  const two = clash(log, [by, "rpm", ...banks.flatMap((b) => [`stft${b}`, `ltft${b}`])]);
  if (two) return { reason: two };
  const fahrenheit = /^°?f$/i.test(col.coolant?.unit), warm = fahrenheit || /^°?c$/i.test(col.coolant?.unit);
  const base = col[`stft${banks[0]}`], { edges, unit } = BANDS[by];
  const last = (c, oldest = 5) => follow(c, oldest, log.joins), rpm = col.rpm && last(col.rpm), ect = warm && last(col.coolant, 120);
  const pairs = banks.map((b) => [beside(col[`stft${b}`], Math.round, log.joins), last(col[`ltft${b}`])]);
  const sums = edges.slice(1).map(() => ({ rows: 0, sum: banks.map(() => 0), n: banks.map(() => 0), seen: banks.map(readings) }));
  const factor = by === "maf" ? TO_GRAMS[col.maf.unit.toLowerCase()] : 1;
  const x = beside(col[by], (v) => edges.findIndex((e) => v * factor < e), log.joins);
  let used = 0, junk = 0, apart = 0;
  for (let i = 0; i < base.t.length; i++) {
    if (base.v[i] !== base.v[i]) continue;
    const t = base.t[i], flow = x(t) * factor, speed = rpm ? rpm(t) : 1, turning = speed > 0;
    const celsius = ect && (fahrenheit ? (ect(t) - 32) / 1.8 : ect(t));
    const both = pairs.map(([short, long]) => [short(t), long(t)]), totals = both.map(([short, long]) => total(short, long));
    if (!turning || (ect && !(celsius >= WARM))) continue;
    if (!(flow >= 0)) { apart++; continue; }
    if (Number.isNaN(totals[0])) { if (!both[0].some(Number.isNaN)) junk++; continue; }
    const band = sums[edges.findIndex((e) => flow < e) - 1];
    used++;
    band.rows++;
    totals.forEach((v, b) => { if (v === v) { band.sum[b] += v; band.n[b]++; band.seen[b].add(t, [flow, speed, ...both[b]]); } });
  }
  if (junk > used) return { reason: ABSURD };
  if (!used && apart) return { reason: `No fuel trim in this log has ${by === "maf" ? "an air flow" : "an engine load"} reading from the same second, so there is no table. Log fewer readings at once.` };
  if (!used) return { reason: ect ? "No row has a warm engine (coolant at 70 °C, 158 °F, or more) together with fuel trims and air flow or load, so there is no table." : "No row has fuel trims and air flow or load together, so there is no table." };
  const all = sums.reduce((s, b) => s + b.sum[0], 0) / used;
  if (Math.abs(all) > 60) return { reason: ABSURD };
  const real = banks.map((_, b) => b).filter((b) => sums.some((s) => s.n[b])); // a car without a bank 2 may answer "no data" for it
  return {
    by, warm, used, apart, banks: real.map((b) => banks[b]),
    bands: sums.map((s, i) => ({ label: bandLabel(edges[i], edges[i + 1], unit), rows: s.rows, trims: real.map((b) => (s.seen[b].enough ? s.sum[b] / s.n[b] : null)) })).filter((b) => b.rows),
  };
}

const GUIDE = "/obd2-data-logging";
/** What the pattern usually points to, in the guide's words. Each paragraph is a list of plain text and [text, link]. */
export function explain(table) {
  const { bands, banks, by } = table, flow = by === "maf" ? "air flow" : "engine load";
  const far = (x) => Math.abs(x) > FAR;
  const perBank = banks.map((_, b) => bands.map((band) => band.trims[b]).filter((x) => x !== null));
  if (Math.max(...perBank.map((p) => p.length)) < 2) return [[`At most one band has enough rows, so there is no pattern to read yet. The guide says `, ["how to drive a useful log", GUIDE], "."]];
  if (!perBank.flat().some(far)) return [["Every band with enough rows is within about ±10 %. That is generally considered normal. ", ["How to read fuel trims", GUIDE]]];

  const out = [];
  const worst = perBank.reduce((a, p) => (Math.max(...p.map(Math.abs)) > Math.max(...a.map(Math.abs)) ? p : a), [0]);
  const low = worst[0], high = worst.at(-1);
  if (far(low) && !far(high)) {
    out.push(low > 0
      ? [`The computer adds fuel at low ${flow} and is close to normal higher up. That points toward something that matters most at low air flow, such as unmetered air. `, ["What to look at for a lean code (P0171)", "/codes/p0171"]]
      : [`The computer takes fuel away at low ${flow} and is close to normal higher up. A small, steady amount of extra fuel looks like that: big when the engine breathes little, lost when it breathes a lot. So does an air flow sensor that reads too high at idle. `, ["The same pattern, read step by step", GUIDE]]);
  } else if (far(high) && (!far(low) || low * high > 0)) {
    out.push([`The total is ${far(low) ? "off at low and at high" : "off at high"} ${flow}. Off everywhere, or worse under load, points toward fuel delivery or air metering. `, ["What to look at for an air flow code (P0101)", "/codes/p0101"]]);
  } else {
    out.push(["The total goes past ±10 % in at least one band, but not in a pattern the guide describes. ", ["How to read fuel trims", GUIDE]]);
  }
  if (banks.length === 2) {
    const both = bands.filter((b) => b.trims.every((x) => x !== null)).map((b) => b.trims);
    const alone = [0, 1].filter((b) => both.some((t) => far(t[b])) && !both.some((t) => far(t[1 - b])) && both.some((t) => far(t[b]) && Math.abs(t[0] - t[1]) > 5));
    if (alone.length) out.push([`Only bank ${banks[alone[0]]} is far out. The cause is usually on that side of the engine.`]);
    else if (both.length && both.every(([a, b]) => Math.abs(a - b) <= 4)) out.push(["Both banks move together. That points to something both sides share, not one side of the engine."]);
  }
  out.push(["One log rarely names a bad part. It tells you where to look."]);
  return out;
}

/** 898 -> "14:58", 3661 -> "1:01:01"; with `tenths` "14:58.3". */
export function clock(seconds, tenths) {
  const s = tenths ? Math.round(seconds * 10) / 10 : Math.round(seconds);
  const two = (x) => String(x).padStart(2, "0"), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  const rest = tenths ? (s % 60).toFixed(1).padStart(4, "0") : two(s % 60);
  return h ? `${h}:${two(m)}:${rest}` : `${m}:${rest}`;
}

/** How long, how many rows and how often, in words. */
export function lengthText(log) {
  const step = log.long ? log.seconds / log.rows : log.step;
  const often = step >= 1 ? `one every ${Number(step.toFixed(1))} s` : `${Number((1 / step).toFixed(step > 0.1 ? 1 : 0))} per second`;
  return { length: clock(log.seconds), rows: log.rows.toLocaleString("en-US"), often: step > 0 ? often : "" };
}

export const signed = (x) => `${x.toFixed(1) === "-0.0" ? "0.0" : x > 0 && x.toFixed(1) !== "0.0" ? `+${x.toFixed(1)}` : x.toFixed(1)} %`;

/**
 * A summary to paste in a forum. Column names come from the file and can hold anything (a name, a VIN), so only readings we know
 * are listed, in our words. No file name, date or place: the viewer does not even keep them.
 */
export function forumText(log, table) {
  const { length, rows, often } = lengthText(log);
  const roles = new Set(log.columns.map((c) => c.role)), known = Object.keys(ROLE_NAMES).filter((r) => roles.has(r) && !r.includes("tft")).map((r) => ROLE_NAMES[r].toLowerCase());
  const trimmed = [1, 2].filter((b) => roles.has(`stft${b}`));
  if (trimmed.length) known.push(`fuel trims bank ${trimmed.join(" and ")}`);
  // GPS readings are not even counted.
  const other = log.columns.filter((c) => !c.role && !/gps|altitude|bearing|position accuracy/i.test(c.name)).length;
  const out = [`OBD2 log: ${length} long, ${rows} ${log.long ? "values" : "rows"}${often && `, ${often}`}`];
  const list = known.join(", ") + (other ? `${known.length ? " and " : ""}${other} ${known.length ? "more" : "readings"}` : "");
  if (list) out.push(`Readings: ${list}`);
  if (table.bands) {
    const width = 16, cell = (x) => (x === null ? "too few" : signed(x)).padStart(10);
    out.push("", `Total fuel trim (short + long), ${table.warm ? "warm engine only" : "no coolant reading with its unit, cold rows may be in"}`);
    out.push(`${(table.by === "maf" ? "Air flow" : "Engine load").padEnd(width)}${"Rows".padStart(6)}${table.banks.map((b) => `Bank ${b}`.padStart(10)).join("")}`);
    for (const b of table.bands) out.push(`${b.label.padEnd(width)}${String(b.rows).padStart(6)}${b.trims.map(cell).join("")}`);
  }
  out.push("", "Made with ierlmotors.com/obd2-log-viewer");
  return out.join("\n");
}

/** The first index whose time is at or after `t`. */
export function indexAt(times, t) {
  let lo = 0, hi = times.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] < t) lo = mid + 1; else hi = mid; }
  return lo;
}

/** The value nearest to a time, or NaN when none is within `within` seconds. */
export function valueAt({ t, v }, at, within) {
  const i = indexAt(t, at);
  let a = i - 1, b = i;
  while (a >= 0 && v[a] !== v[a] && at - t[a] <= within) a--;
  while (b < t.length && v[b] !== v[b] && t[b] - at <= within) b++;
  const da = a >= 0 ? at - t[a] : Infinity, db = b < t.length ? t[b] - at : Infinity;
  return Math.min(da, db) > within ? NaN : da <= db ? v[a] : v[b];
}

/**
 * The points to draw between two times on `width` pixels: x and y by turns, NaN NaN where the line breaks (a stop, or more than
 * `gap` seconds without a value). Per pixel it keeps the first, lowest, highest and last value, so no spike is lost.
 */
export function thin({ t, v }, from, to, width, joins, gap) {
  const start = Math.max(0, indexAt(t, from) - 1), end = Math.min(t.length, indexAt(t, to) + 1);
  const perPixel = (to - from) / width, dense = end - start > width * 4, out = [];
  let last = -Infinity, join = 0, pixel = NaN, x = 0, first = 0, min = 0, max = 0, final = 0;
  const flush = () => { if (pixel === pixel) { out.push(x, first); if (min !== first) out.push(x, min); if (max !== first) out.push(x, max); if (final !== max) out.push(x, final); } pixel = NaN; };
  for (let i = start; i < end; i++) {
    const y = v[i], at = t[i];
    if (y !== y) continue;
    while (join < joins.length && joins[join] <= last) join++;
    const broken = last !== -Infinity && (at - last > gap || (join < joins.length && joins[join] < at));
    last = at;
    if (!dense) { if (broken) out.push(NaN, NaN); out.push(at, y); continue; }
    const p = Math.floor((at - from) / perPixel);
    if (broken || p !== pixel) { flush(); if (broken) out.push(NaN, NaN); pixel = p; x = at; first = min = max = final = y; continue; }
    if (y < min) min = y;
    if (y > max) max = y;
    final = y;
  }
  flush();
  return Float64Array.from(out);
}
