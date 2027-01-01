# obd2-log-tools

Reads the CSV drive logs that OBD2 apps save, and works out total fuel trim (short + long) by air flow.
Comes with four real drive logs and raw recordings of an ELM327 adapter in three cars, free to use in your own project.

This is the code behind two free pages, where your log stays in your browser:
[log viewer](https://ierlmotors.com/obd2-log-viewer) and
[MAF and fuel trim calculator](https://ierlmotors.com/maf-scaling-calculator).

## Try it

You need [Node.js](https://nodejs.org) 22 or newer. There is nothing else to install.

```
git clone https://github.com/ierlmotors/obd2-log-tools
cd obd2-log-tools
node cli.js logs/mazda-b3000-2003-drive.csv
```

```
Air flow          Rows    Bank 1    Bank 2
3 to 6 g/s         149   -11.9 %   -12.5 %
6 to 10 g/s         27    -5.2 %    -4.9 %
10 to 20 g/s        41    -3.4 %    -3.6 %
20 to 40 g/s       103    -2.1 %    -1.3 %
40 g/s and up       20    +1.1 %    +0.7 %

The computer takes fuel away at low air flow and is close to normal higher up.
```

(The output is longer; this is the main table.)

## Which logs it reads

We opened real logs from Torque Pro, Car Scanner ELM OBD2, OBD Fusion, OBDLink, FORScan, RomRaider and HP Tuners.
Those files belong to other people, so they are not here. The tests use small logs written by hand in the same layouts.

It handles tabs, semicolons and decimal commas, a repeated header after a stop, units on their own line, one value per
line, and UTF-8, UTF-16 and Windows text. It skips columns named as a position (latitude, longitude, lat, lon) or a VIN.

A log it can't open is a bug we want to hear about. Open an issue with the header line and two or three rows. **Take out
the VIN and your location first.**

## The logs

All four are from our own vehicles in 2026. They have no VIN, place or date, and the time starts at 0. An empty cell means
the car did not report that reading.

| File | What it is | Good to know |
|---|---|---|
| `mazda-b3000-2003-drive.csv` | 3.0 L V6, 15 minutes, city and highway | Trim is low at idle on both banks. The truck had misfire codes in this period |
| `mazda-b3000-2003-idle.csv` | Same truck, 15 minutes parked, from 51 to 85 °C | Bank 1 trim falls about 20 points when the purge valve closes at 705 s. [The graph](https://ierlmotors.com/fuel-trim-high-at-idle) |
| `toyota-camry-2017-drive.csv` | 2.5 L, 8 minutes | Our healthy example: no codes, normal trim |
| `honda-civic-2005-drive.csv` | 15 minutes, no air flow sensor | Reports manifold pressure, so trim is sorted by engine load. Trim was high that day |

Column names carry the unit: `coolant_c` is °C, `maf_gps` is grams per second, `stft_b1_pct` is short-term trim of bank 1
in percent. Columns ending in `_raw` are the maker's own numbers, not converted.

## Recordings of a real adapter

`recordings/` holds what cheap USB ELM327 copies ("v1.5") and three real cars said to each other. Use them to test your
own OBD2 program without a car. Everything sent to a car only reads.

| File | Car and standard | What is in it |
|---|---|---|
| `toyota-camry-2017-can11.txt` | CAN, 11-bit, 500 kbit/s, engine running | Codes, VIN, calibration and supported readings, then 66 different adapter commands. Shows what a copy refuses (`?`), and the junk it sends right after it is plugged in |
| `honda-civic-2007-can29-check.txt` | CAN, 29-bit, 500 kbit/s, key on, engine off | The search for the right standard (`NO DATA` first), two stored codes, freeze frame and Mode 06. Two computers answer |
| `honda-civic-2007-can29-live.txt` | Same car, key on, engine off | One minute of live readings, about 65 a second |
| `mazda-b3000-2003-j1850-mode06.txt` | J1850 PWM, with headers | Pre-CAN Mode 06, and real `<DATA ERROR` lines. Saved by an older script: no times (`-`), a space where the adapter sent `\r`, and no `>` at the end |

One line is one turn: seconds since the start, `>` for sent to the adapter or `<` for its answer, then the text. `\r` is a
carriage return, `\\` a backslash and `\x81` any other byte. The time is when the first byte went out or came in.

```js
import { readFileSync } from "node:fs";
const text = readFileSync("recordings/honda-civic-2007-can29-check.txt", "utf8");
const turns = [...text.matchAll(/^(\S+) ([<>]) (.*)$/gm)].map(([, seconds, way, said]) => ({ seconds: Number(seconds), sent: way === ">", said }));
```

The VIN in each answer is replaced by seventeen `1`s, which is a valid test VIN. Apart from that and the older Mazda file, every byte
is as it was.

## Use it in your own code

```js
import { parseLog } from "./src/log-parse.js";
import { trimTable } from "./src/log-math.js";
import { mafTable } from "./src/maf-math.js";

const log = parseLog(text);      // { rows, seconds, columns: [{ name, unit, role, t, v }] }
const trims = trimTable(log);    // { by: "maf" or "load", banks, bands } or { reason }
const check = mafTable(log);     // the same by air flow, only from warm, steady rows
```

Plain JavaScript modules, no dependencies. They run in a browser, in a worker and in Node.

## What it won't do

- It doesn't say that a part is bad. It shows where the trim is off, which tells you where to look.
- It doesn't talk to a car, and it doesn't make a corrected table or tune for an engine computer.
  To read codes from a car, use our free [online scanner](https://ierlmotors.com/online-obd2-scanner) (USB ELM327 adapter);
  our paid [desktop app](https://ierlmotors.com/software) records drives to CSV.
- A trim counts for an air flow read within a second of it, or that stayed in the same band around it.
- Two columns of one kind that disagree give no table.
- A band needs 10 separate readings to get a number. Copies of the same row count once, at most one reading a second counts,
  and a trim beyond 60 % is left out, because apps save 99.2 % or -100 % when the car gave no answer.

## Tests

`node --test`

## License

[MIT](LICENSE), for the code, the logs and the recordings. Use them for anything, also in paid products, as long as you keep the
copyright notice.

Made by [IERL Motors](https://ierlmotors.com).
