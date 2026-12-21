// describeGrid (console) agrees with projDef (viewer) on which grids a deck
// can draw. The console refusing a grid the viewer draws is an annoyance; the
// console ACCEPTING one the viewer refuses is a project that cannot render.
//
//   node tools/verify_grid.mjs
import { readFileSync } from "node:fs";
import { describeGrid } from "../dashboard/lib/geo.js";

const src = readFileSync(new URL("./build_present.py", import.meta.url), "utf8");
const named = src.match(/const PROJ_NAMED=\{[\s\S]*?\};/)[0];
const fn = src.match(/function projDef\(code\)\{[\s\S]*?\n\}/)[0];
const projDef = new Function(`${named}\n${fn}\nreturn projDef;`)();

let pass = 0, fail = 0;
const codes = [];
for (let c = 1; c <= 40000; c++) codes.push(c);
for (const c of codes) {
  const viewer = projDef(c) !== null, consoleOk = describeGrid(c).ok;
  if (viewer === consoleOk) pass++;
  else { fail++; if (fail <= 10) console.log(`  FAIL EPSG ${c}: viewer ${viewer}, console ${consoleOk}`); }
}
const blank = describeGrid("");
blank === null ? pass++ : (fail++, console.log("  FAIL empty input should be null (no default)"));
console.log(`${pass} agree, ${fail} disagree`);
process.exit(fail ? 1 : 0);
