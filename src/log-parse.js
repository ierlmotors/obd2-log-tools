// Reads an OBD2 drive log (CSV from Torque, Car Scanner, FORScan and others) into columns of numbers.
// No DOM and no network: the log viewer runs it in a worker, node --test runs it as it is.

export const MAX_COLUMNS = 400; // more readings than any log we have seen; keeps a broken header from filling the memory
const HEAD_LINES = 100; // the column names are somewhere in these
const STOP = 600; // seconds without a row: the recording was stopped. That time is not part of the log.

/** `kind` says what is wrong with the file; the page has a message for each. */
export class LogError extends Error {
  constructor(kind) { super(kind); this.kind = kind; }
}

const TIME_NAMES = [
  /^device time$/,
  /^(t|time|time ?stamp|date ?time|date\/time|elapsed( time)?|offset|log ?time|seconds|secs?|zeit|uhrzeit|temps|tiempo|hora|tijd|czas)( (s|secs?|seconds|ms|msec|min))?$/,
  /^gps time$/, // last: Torque writes "-" here without a GPS fix
];
const TIME_UNITS = { s: 1, sec: 1, secs: 1, seconds: 1, ms: 1e-3, msec: 1e-3, milliseconds: 1e-3, min: 60, minutes: 60 };
const POSITION = /latitud|longt?itud|(?<![a-z0-9])vin(?![a-z0-9])|^\s*(gps[ _]?)?(lat|lon|lng|long)\s*([([]|$)/i; // never read: the page has no use for where you drove or whose car it is

const VIN = /(?<![a-z0-9])(?=[a-z0-9]*[a-z])[a-hj-npr-z0-9]{13}\d{4}(?![a-z0-9])/gi; // inside a longer column name: on a screenshot it would tell whose car it is

const UNITS = new Set(("c f k degc degf deg degrees rpm mph kph mv v a ma w kw hp ps nm g m km mi mile miles ft feet s sec ms min h hr kpa mpa hpa pa psi " +
  "bar mbar inhg inh2o mmhg hz khz mpg kpl l gal µt afr lambda :1 lb•ft lb-ft ft-lb").split(" "));
const DEGREES = /^(?:[°º]|deg(?:rees)? ?)?(c(?:elsius)?|f(?:ahrenheit)?)$/i; // degC, deg F, Celsius
const isUnit = (u) => DEGREES.test(u) || u.length <= 14 && !/bank|sensor/i.test(u) && (/[%°℃℉/²³λ·]/.test(u) || UNITS.has(u.toLowerCase()));
const OWN_UNITS = { c: "°C", kph: "km/h", pct: "%", gps: "g/s", kpa: "kPa", pa: "Pa", v: "V", ma: "mA", ms: "ms", s: "s" };

/** What a column is, by the names the apps give it. Only the units in `unit` count: load in g/rev is not load in %. */
const SAE = "( \\(sae\\))?$";
const ROLES = [
  ["rpm", new RegExp(`^(engine )?rpm${SAE}|^engine speed${SAE}`)],
  ["speed", new RegExp(`^vehicle speed${SAE}|^speed( \\(obd\\))?$|^vss$`)],
  ["maf", new RegExp(`^mass air ?flow( sensor( a)?)?( rate)?${SAE}|^maf( sensor)?( air ?flow( rate)?)?$|^(mass )?air ?flow rate \\(maf\\)$`), /^(gm?\/s(ec)?|lb\/min|kg\/hr?)$/i],
  ["coolant", new RegExp(`^(engine )?coolant( temp(erature)?)?${SAE}|^ect$`)],
  ["load", new RegExp(`^(calculated? )?(engine )?load( value)?${SAE}|^load_pct$`), /^%$/],
  ["throttle", new RegExp(`^(absolute )?throttle( position)?( ?\\(manifold\\))?${SAE}|^tp$`)],
  ["iat", new RegExp(`^intake air temp(erature)?${SAE}|^iat$`)],
  ["map", new RegExp(`^(intake )?manifold (absolute )?pressure${SAE}|^map$`)],
  ["timing", new RegExp(`^(ignition )?timing( adv(ance)?)?${SAE}|^sparkadv$|^ignition total timing$`)],
  ["loop", /^fuel ?sys(tem)? ?[1a]?( status)?$|^fuel status$/],
];
function roleOf(name, unit) {
  const n = name.toLowerCase().replace(/\.obdii$/, ""); // FORScan names the module: RPM.OBDII
  // Subaru's names, used by RomRaider: A/F correction is the short-term trim, A/F learning the long-term one.
  if (unit === "%" && /trim|^(st|lt|shrt|long)ft|^(short|long) ft\b|^a\/f (correction|learning)/.test(n) && !/sensor|oxygen|\bo2|secondary|cylinder|ft\d\d|\bs\d\b|b\ds\d|target|desired|command|total|cell|\+/.test(n)) {
    const kind = /short|^st|^shrt|correction/.test(n) ? "stft" : /long|^lt|learning/.test(n) ? "ltft" : "";
    const bank = n.match(/bank ?(\d)|\bb(\d)\b|(?:ft|#)(\d)$/)?.slice(1).find(Boolean) ?? n.match(/\b([12])\b(?!.*\b[12]\b)/)?.[1] ?? "1";
    return kind && bank < 3 ? kind + bank : undefined;
  }
  return ROLES.find(([, words, units]) => words.test(n) && (!units || units.test(unit)))?.[0];
}

const LOOP = [0, 1, 2, 4, 8, 16]; // SAE J1979 fuel system status: 2 and 16 are closed loop, 0 is an engine that is off
/** Our own app and some others write the fuel system status in words. */
const loopWord = (cell) => (/^\s*(cl\b|closed)/i.test(cell) ? 2 : /^\s*(ol\b|open)/i.test(cell) ? 4 : NaN);

/** "Engine RPM(rpm)" -> name and unit, as written in the file. A unit is only ever read, never worked out. */
function nameAndUnit(raw, unitCell, own) {
  let name = raw.trim(), unit = (unitCell ?? "").trim();
  const last = name.match(/^(.*\S)\s*[([]([^()[\]]*)[)\]]$/);
  if (!unit && last && (last[2].trim() === "" || isUnit(last[2].trim()))) [, name, unit] = last.map((s) => s.trim());
  if (own) { // our own app: coolant_c, maf_gps
    const [, stem, tail] = name.match(/^(.+)_([a-z]+)$/) ?? [];
    if (OWN_UNITS[tail]) unit = OWN_UNITS[tail];
    name = (OWN_UNITS[tail] ? stem : name).replaceAll("_", " ");
    if (!unit && /^[sl]tft ?b?\d$/.test(name)) unit = "%"; // our first logs did not say so
  }
  if (!unit && /^(engine )?rpm$/i.test(name)) unit = "rpm"; // the name is the unit
  if (unit.length > 1) unit = unit.replace(DEGREES, (_, letter) => `°${letter[0].toUpperCase()}`);
  return { name: name.replace(VIN, "(VIN)").slice(0, 80), unit: unit.replace("℃", "°C").replace("℉", "°F").slice(0, 16) };
}

/** Splits one line; quotes may hold the separator, and "" is a quote. */
function split(line, sep) {
  if (!line.includes('"')) return line.split(sep);
  const out = [];
  for (let i = 0; i <= line.length;) {
    while (line[i] === " ") i++;
    if (line[i] !== '"') {
      const end = line.indexOf(sep, i);
      out.push(line.slice(i, end < 0 ? undefined : end));
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    let end = line.indexOf('"', i + 1);
    while (end >= 0 && line[end + 1] === '"') end = line.indexOf('"', end + 2);
    if (end < 0) end = line.length; // a quote that never closes: take the rest
    const cell = line.slice(i + 1, end);
    out.push(cell.includes('""') ? cell.replaceAll('""', '"') : cell);
    const next = line.indexOf(sep, end + 1);
    if (next < 0) break;
    i = next + 1;
  }
  return out;
}

/**
 * A cell as a number, or NaN. `commaDecimals`: this file writes 12,5 for twelve and a half, so 1.250 is over a thousand.
 * Between commas, "1,250" in quotes is over a thousand unless the file does that; between semicolons or tabs it is 1.25.
 */
function number(cell, commaDecimals, sep) {
  if (cell === "" || cell === "-") return NaN;
  const n = +cell;
  if (n - n === 0) return cell.trim() === "" ? NaN : commaDecimals && /^\s*[-+]?\d{1,3}(\.\d{3})+\s*$/.test(cell) ? +cell.replaceAll(".", "") : n;
  if (!cell.includes(",")) return NaN;
  if (/^\s*[-+]?\d{1,3}(,\d{3})+\.\d+\s*$/.test(cell) || (sep === "," && !commaDecimals && /^\s*[-+]?\d{1,3}(,\d{3})+\s*$/.test(cell))) return +cell.replaceAll(",", "");
  return /^\s*[-+]?[\d.]*,\d+\s*$/.test(cell) ? +cell.replaceAll(".", "").replace(",", ".") : NaN;
}

/** A clock time in seconds and after how many it starts over: 86400, or 3600 for the "59:58.7" a spreadsheet leaves behind. */
function clockTime(cell) {
  const m = cell.match(/(\d{1,2}):(\d\d)(?::(\d\d))?(?:[.,:](\d+))?(?:\s*([ap])\.?m\b)?/i);
  if (!m) return null;
  const part = m[4] ? +`0.${m[4]}` : 0;
  if (!m[3]) return { at: m[1] * 60 + +m[2] + part, over: 3600 };
  const hour = m[5] ? (m[1] % 12) + (/p/i.test(m[5]) ? 12 : 0) : +m[1];
  return { at: hour * 3600 + m[2] * 60 + +m[3] + part, over: 86400 };
}

const timeName = (cell) => cell.replace(/[([].*$/, "").replace(/[_\s]+/g, " ").trim().toLowerCase();
const isTime = (cell) => cell !== undefined && (clockTime(cell) !== null || !Number.isNaN(number(cell)));

/** Finds the line with the column names, the separator, and which column is the time. */
function findHeader(lines) {
  let best = null;
  for (let i = 0; i < lines.length && !best; i++) {
    for (const sep of [";", "\t", ","]) {
      const cells = split(lines[i], sep);
      if (cells.length < 2 || (best && cells.length <= best.cells.length)) continue;
      const below = lines.slice(i + 1, i + 30).map((l) => split(l, sep));
      const holdsTime = (c) => below.some((f) => f.length > 1 && isTime(f[c]));
      for (const words of TIME_NAMES) {
        const col = cells.findIndex((c, k) => words.test(timeName(c)) && (below.length === 0 || holdsTime(k)));
        if (col >= 0) { best = { line: i, sep, cells, col }; break; }
      }
      // No name we know, but a column of clock times: that is the time in any language.
      if (!best && below.length && !cells.some((c) => clockTime(c) || c.trim() === "")) {
        const col = cells.findIndex((_, k) => below.every((f) => f.length < 2 || clockTime(f[k] ?? "")));
        if (col >= 0 && below[0].length > 1) best = { line: i, sep, cells, col };
      }
    }
  }
  return best;
}

/** The middle step between times: how often a row comes. */
function medianStep(t) {
  const every = Math.max(1, Math.floor(t.length / 2000)), steps = [];
  for (let i = 1; i < t.length; i += every) steps.push(t[i] - t[i - 1]);
  return steps.sort((a, b) => a - b)[steps.length >> 1] ?? 0;
}

const bigger = (a, size) => { const b = new a.constructor(size).fill(NaN); b.set(a); return b; };

/** Takes the text in pieces: push(text) as often as needed, then end() gives the log or throws a LogError. */
export function createReader() {
  let rest = "", head = [], header = null, started = false;
  let columns = [], byName = new Map(), slots = [], longCols = null;
  let commaDecimals = false, scale = 1, noTimeUnit = false;
  let time = new Float64Array(1024), rows = 0, skipped = 0, tooWide = 0, hidden = 0;
  let before = NaN, now = 0;
  const joins = [];

  /** Seconds since the first row. Goes past midnight, and leaves out the time between two recordings. */
  function elapsed(cell) {
    let at = number(cell, commaDecimals, header.sep) * scale, over = 0;
    if (Number.isNaN(at)) {
      const c = clockTime(cell);
      if (!c) return NaN;
      ({ at, over } = c);
    }
    if (!Number.isNaN(before)) {
      let step = at - before;
      if (step < 0) step = step > -5 ? 0 : step + over; // a clock set back a little, or past midnight
      if (step < 0 || step > STOP) { joins.push(now + 0.5); step = 1; }
      now += step;
    }
    before = at;
    return now;
  }

  function column(raw, unitCell, own) {
    const key = raw.trim();
    let col = byName.get(key);
    if (!col && columns.length < MAX_COLUMNS) {
      col = { ...nameAndUnit(raw, unitCell, own), v: new Float32Array(longCols ? 64 : time.length).fill(NaN), words: 0 };
      if (longCols) Object.assign(col, { t: new Float64Array(64), n: 0 });
      col.loop = roleOf(col.name, col.unit) === "loop";
      columns.push(col);
      byName.set(key, col);
    }
    return col;
  }

  /** Which column each cell of a row goes to; again when the header comes back with other names. */
  function setSlots(cells, unitCells) {
    const own = cells.includes("t_s"), seen = new Map();
    slots = cells.map((raw, i) => {
      if (i === header.col || raw.trim() === "" || POSITION.test(raw) || TIME_NAMES[2].test(timeName(raw))) return null;
      const times = (seen.get(raw.trim()) ?? 0) + 1;
      seen.set(raw.trim(), times);
      const col = column(times > 1 ? `${raw.trim()}#${times}` : raw, unitCells?.[i], own);
      if (col && times > 1) Object.assign(col, nameAndUnit(raw, unitCells?.[i], own)), col.plain = col.name, col.name += ` (${times})`;
      return col ?? null;
    });
  }

  function start() {
    started = true;
    const lines = head;
    head = [];
    if (lines.length === 0) throw new LogError("empty");
    header = findHeader(lines);
    if (!header) throw new LogError("no-time");
    const { cells, sep, col } = header;
    let next = header.line + 1, unitCells = null;
    const below = split(lines[next] ?? "", sep);
    if (below.length > 1 && !isTime(below[col]) && TIME_UNITS[below[col].trim().toLowerCase()]) { unitCells = below; next++; } // HP Tuners
    const unit = unitCells?.[col] ?? cells[col].match(/[([]\s*([^()[\]]+?)\s*[)\]]/)?.[1] ?? timeName(cells[col]).match(/(\S+)$/)?.[1];
    const data = lines.slice(next).map((l) => split(l, sep)).filter((f) => f.length > 1);
    const cell = data.map((f) => f[col]).find(isTime) ?? "";
    const known = TIME_UNITS[(unit ?? "").trim().toLowerCase()];
    // A bare number this large is a computer's clock, in milliseconds or seconds since 1970.
    scale = known ?? (+cell > 1e11 ? 1e-3 : 1);
    noTimeUnit = !known && !(+cell > 1e9) && !clockTime(cell);
    // 12,5 somewhere and 12.5 nowhere: this file writes decimal commas.
    const dots = data.some((f) => f.some((v) => /^\s*[-+]?0\.\d+\s*$/.test(v))); // 0.250 is never a thousand, so the dot is a decimal point
    const values = data.flatMap((f) => f.filter((_, i) => i !== col && !POSITION.test(cells[i] ?? "")));
    commaDecimals = !dots && values.some((v) => /^\s*[-+]?[\d.]*,\d+\s*$/.test(v)) && !values.some((v) => /^\s*[-+]?[\d,]*\.(\d{1,2}|\d{4,})\s*$/.test(v)) &&
      (sep !== "," || values.some((v) => /,(\d{1,2}|\d{4,})\s*$/.test(v)));
    const names = cells.map((c) => c.trim().toLowerCase());
    hidden = names.filter((c) => POSITION.test(c)).length;
    if (names.includes("pid") && names.includes("value")) longCols = { name: names.indexOf("pid"), value: names.indexOf("value"), unit: names.indexOf("units") }; // Car Scanner
    else setSlots(cells, unitCells);
    for (const l of lines.slice(next)) line(l);
  }

  function line(text) {
    const cells = split(text, header.sep);
    if (cells.length < 2) return; // blank lines and "[Channel Data]"
    if (cells[header.col] === undefined) { skipped++; return; }
    if (cells[header.col].trim() === header.cells[header.col].trim()) { // Torque repeats its header when it goes on in the same file
      if (!longCols) setSlots(cells);
      return;
    }
    const t = elapsed(cells[header.col]);
    if (Number.isNaN(t)) { skipped++; return; }
    if (cells.length - (cells.at(-1).trim() === "" ? 1 : 0) > header.cells.length) tooWide++;
    if (rows === time.length) {
      time = bigger(time, rows * 2);
      if (!longCols) for (const c of columns) c.v = bigger(c.v, rows * 2);
    }
    time[rows] = t;
    if (longCols) { longValue(t, cells); rows++; return; }
    for (let i = 0; i < slots.length; i++) {
      const col = slots[i], cell = cells[i];
      if (!col || cell === undefined) continue;
      let n = number(cell, commaDecimals, header.sep);
      if (n !== n && col.loop) n = loopWord(cell);
      if (n === n) col.v[rows] = n;
      else if (cell.length > 2 || /[a-z]/i.test(cell)) col.words++;
    }
    rows++;
  }

  function longValue(t, cells) {
    const name = cells[longCols.name];
    if (!name || POSITION.test(name)) return;
    const col = column(name, cells[longCols.unit]);
    let n = number(cells[longCols.value] ?? "", commaDecimals, header.sep);
    if (!col) return;
    if (n !== n && col.loop) n = loopWord(cells[longCols.value] ?? "");
    if (n !== n) { col.words++; return; }
    if (col.n === col.v.length) { col.t = bigger(col.t, col.n * 2); col.v = bigger(col.v, col.n * 2); }
    col.t[col.n] = t;
    col.v[col.n++] = n;
  }

  function take(text) {
    if (started) return line(text);
    if (text.trim() !== "") head.push(text);
    if (head.length === HEAD_LINES) start();
  }

  return {
    push(text) {
      if (!started && head.length === 0 && rest === "") {
        text = text.replace(/^\ufeff/, "");
        if (text.startsWith("PK\u0003\u0004")) throw new LogError("workbook");
        if (text.includes("\u0000")) throw new LogError("not-text");
      }
      const lines = (rest + text).split(/\r\n|\n|\r(?!$)/); // a last \r may be half of \r\n
      rest = lines.pop();
      for (const l of lines) take(l);
    },
    end() {
      let last = rest.replace(/\r$/, "");
      if (last !== rest || head.length === 0) { take(last); last = ""; }
      if (!started) start();
      // The file may stop in the middle of a line, and half a number is a wrong number: only a line with all its cells counts.
      if (last && split(last, header.sep).length >= header.cells.length) line(last);
      if (rows > 1 && tooWide > rows / 2) throw new LogError("comma-clash");
      if (rows < 2) throw new LogError("no-rows");
      const shared = time.slice(0, rows), step = medianStep(shared), words = [], full = [], is = new Map();
      for (const c of columns) {
        const col = { name: c.name, unit: c.unit, t: longCols ? c.t.slice(0, c.n) : shared, v: c.v.slice(0, longCols ? c.n : rows), step: 0, count: 0, min: Infinity, max: -Infinity, mean: 0 };
        for (const x of col.v) if (x === x) { col.count++; col.mean += x; if (x < col.min) col.min = x; if (x > col.max) col.max = x; }
        col.mean /= col.count;
        col.step = longCols ? medianStep(col.t) : step;
        is.set(col, roleOf(c.plain ?? c.name, c.unit));
        if (col.count) full.push(col);
        else if (c.words) words.push(c.name);
      }
      if (full.length === 0) throw new LogError("no-numbers");
      // Some apps write 0 all the way for a reading the car does not have, so such a column gets no role. A long trim may be 0.
      for (const col of full) {
        const role = is.get(col), blank = col.min === 0 && col.max === 0;
        if (role === "loop" && !col.v.every((x) => x !== x || LOOP.includes(x))) continue; // some other code: not guessed at
        if (!role || (blank && !role.startsWith("ltft"))) continue;
        if (!full.some((c) => c.role === role)) col.role = role;
        else if (!blank) col.twin = role; // a second column of the same kind: `clash` in log-math.js looks whether they agree
      }
      for (const col of full) if (/^ltft/.test(col.role) && !full.some((c) => c.role === col.role.replace("lt", "st"))) delete col.role;
      return { rows, seconds: now - joins.length, step, long: Boolean(longCols), joins, skipped, hidden, words, noTimeUnit, columns: full };
    },
  };
}

/** The whole text at once. */
export function parseLog(text) {
  const reader = createReader();
  reader.push(text);
  return reader.end();
}

/** What the first bytes of the file say about its letters. */
export function encodingOf(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  try { new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true }); return "utf-8"; } catch { return "windows-1252"; }
}
