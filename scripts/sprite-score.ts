// Scores the automatic cutout (subjectMask in src/autosprite.ts) on the picture set in tests/fixtures/cutout/
// (`bun run score:cutout`). Prints each picture's IoU against its truth mask and the keep-whole decision, then the
// means. --json prints the results as JSON, --write-baseline rewrites tests/fixtures/cutout/baseline.json (the
// numbers tests/cutout-score.test.ts pins), --sheet <path> writes a contact sheet PNG: one row per picture in table
// order, its number and IoU, then the input, the truth and ours (the subject at full color, the rest dimmed).
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { subjectMask } from "../src/autosprite.ts";
import { blank, blit, encodePng, resizeArea } from "./lib/png-io.ts";
import { BASELINE_FILE, GROUPS, label, loadSet, scoreSet, shade, summarize, toBaseline } from "./lib/cutout-score.ts";

const ROOT = path.join(import.meta.dirname, "..");
// git-ignored (/screenshots/ in .gitignore)
const DEFAULT_SHEET = path.join(ROOT, "screenshots", "cutout-sheet.png");
// contact sheet: cell height, gap between cells, width of the label column
const CELL_H = 128,
  GAP = 4,
  LABEL_W = 64;

const args = process.argv.slice(2);
const sheetAt = args.indexOf("--sheet");
const sheetPath = sheetAt >= 0 ? path.resolve(args[sheetAt + 1] ?? DEFAULT_SHEET) : null;

const set = loadSet();
// the masks as scored, in set order: the contact sheet draws them instead of cutting every picture a second time
const masks: Uint8Array[] = [];
const scores = scoreSet((img) => {
  const cut = subjectMask(img);
  masks.push(cut.mask);
  return cut;
}, set);
const sum = summarize(scores);

if (args.includes("--json")) console.log(JSON.stringify({ scores, summary: sum }, null, 2));
else {
  console.log("#  name                           group      IoU    whole  expected  ms");
  scores.forEach((s, i) => {
    const mark = s.whole === s.expected_whole ? " " : "!";
    console.log(
      `${String(i + 1).padEnd(3)}${s.name.padEnd(31)}${s.group.padEnd(11)}${s.iou.toFixed(3)}  ` +
        `${String(s.whole).padEnd(6)}${mark}${String(s.expected_whole).padEnd(9)}${Math.round(s.ms)}`,
    );
  });
  console.log(`\nmean IoU ${sum.mean_iou.toFixed(3)}, subject pictures ${sum.subject_mean_iou.toFixed(3)}`);
  for (const g of GROUPS) {
    const v = sum.group_mean_iou[g];
    if (v !== undefined) console.log(`  ${g.padEnd(10)} ${v.toFixed(3)}`);
  }
  console.log(`whole decisions right: ${sum.whole_right}/${sum.total}`);
}

if (args.includes("--write-baseline")) {
  writeFileSync(BASELINE_FILE, JSON.stringify(toBaseline(scores), null, 2) + "\n");
  console.log("wrote", path.relative(ROOT, BASELINE_FILE));
}

if (sheetPath) {
  const cellW = Math.max(...set.map((p) => Math.round((CELL_H * p.img.width) / p.img.height)));
  const sheet = blank(LABEL_W + 3 * (cellW + GAP), set.length * (CELL_H + GAP));
  sheet.data.fill(24);
  for (let p = 3; p < sheet.data.length; p += 4) sheet.data[p] = 255;
  set.forEach((pic, i) => {
    const y = i * (CELL_H + GAP),
      w = Math.round((CELL_H * pic.img.width) / pic.img.height);
    const ours = masks[i];
    if (!ours) throw new Error(`no mask for picture ${i}`);
    const cells = [
      shade(pic.img, new Uint8Array(pic.truth.length).fill(1)),
      shade(pic.img, pic.truth),
      shade(pic.img, ours),
    ];
    cells.forEach((c, k) => blit(sheet, resizeArea(c, w, CELL_H), LABEL_W + k * (cellW + GAP), y));
    label(sheet, String(i + 1), 4, y + 8, 3);
    label(sheet, (scores[i]?.iou ?? 0).toFixed(2), 4, y + 40, 3);
  });
  mkdirSync(path.dirname(sheetPath), { recursive: true });
  writeFileSync(sheetPath, encodePng(sheet));
  console.log("sheet", sheetPath);
}
