// The adapter recordings in recordings/: every line can be read, and the files are the ones that were searched for a VIN by hand.
import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const dir = new URL("../recordings/", import.meta.url);
// A VIN can hide in any answer, so no pattern proves a file clean. Changed or new file: decode every answer, then put its sum here.
const CHECKED = {
  "honda-civic-2007-can29-check.txt": "c59543d59ff6338dcf061ccd7819f2eac251ac33d345f8c6831edd38d54cdf9e",
  "honda-civic-2007-can29-live.txt": "d6d21211081a2013345211173dc79175deab619a14de89999c2ec3985af1d1db",
  "mazda-b3000-2003-j1850-mode06.txt": "659305b852e7041b901be69c29bbc35900bef3c8682db646000e4f5ea82912ae",
  "toyota-camry-2017-can11.txt": "4dd3e7514999ffb3effc6bdd391fe777f7dd910ac2c9d51e1b9819d8c17d5924",
};

test("each recording is whole, only reads and has no VIN but the test one", () => {
  const files = readdirSync(dir);
  assert.deepEqual(files.sort(), Object.keys(CHECKED));
  for (const f of files) {
    assert.equal(createHash("sha256").update(readFileSync(new URL(f, dir))).digest("hex"), CHECKED[f], `${f} changed since it was searched`);
    const lines = readFileSync(new URL(f, dir), "utf8").trimEnd().split("\n");
    let asked = "", last = 0;
    lines.forEach((line, i) => {
      const [, time, way, said] = line.match(/^(-|\d+\.\d{3}) ([<>]) ([ -~]+)$/) ?? assert.fail(`${f}:${i + 1}`);
      assert.equal(way, i % 2 ? "<" : ">", `${f}:${i + 1} turns alternate`);
      if (time !== "-") { assert.ok(Number(time) >= last, `${f}:${i + 1} time`); last = Number(time); }
      if (way === ">") asked = said;
      assert.match(asked, /^(AT|ST|0[12367A]|090[0246])/, `${f}:${i + 1} only reads`);
      // Mode 09 info 02 is the VIN: only frame numbers, its header bytes, ones and padding may be left.
      if (way === "<" && asked.startsWith("0902"))
        for (const frame of said.split("\\r").filter((x) => x && x !== ">")) assert.match(frame, /^(18DAF1..|7E.)(1014490201|2[12])(31)+(00|55|AA)*$/, `${f}:${i + 1}`);
    });
  }
});
