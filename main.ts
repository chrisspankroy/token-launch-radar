// token-launch-radar: read the sealed snapshot, fit the market's comps, write the ranked board,
// the page's dataset, the dashboard and screenshots, and the dossier the judge reads.
//
// Node 22, standard library only. Inside the grader's container the snapshot is at /input/snapshot.json
// and everything written goes to /output; outside it, point at a snapshot with --input and stand MAKEFUN_OUTPUT_DIR in for /output:
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
//
// Two runs write the same bytes: every figure is a closed form over the snapshot's own records,
// visited in slug order, with no clock, no randomness and no network.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildBoard,
  buildRadarData,
  dataScript,
  fitComps,
  fitTokenOdds,
  liveRows,
  parseSnapshot,
  validateBoard,
  type Snapshot,
} from "./lib/model.ts";
import { buildDossier } from "./vendor/makefun-board.ts";

const root = fileURLToPath(new URL(".", import.meta.url));

/** The scorer's own caps (reference/gate.json): the text cap shapes the bytes, the rest refuse. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const SCREENSHOT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** One command-line argument: --name value or --name=value, else the fallback. */
function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

/** Copy the regular files of one directory into `to`, skipping dot-names; the names copied, in readdir order. */
function copyTree(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith(".")) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

function main(): void {
  const inputArg = arg("input", "/input");
  const snapshotFile = inputArg.endsWith(".json") ? inputArg : join(inputArg, "snapshot.json");
  if (!existsSync(snapshotFile)) {
    process.stderr.write(`token radar: no snapshot at ${snapshotFile}: pass --input <snapshot.json|dir> or mount the sealed /input\n`);
    process.exit(2);
  }
  const outDir = arg("output", process.env.MAKEFUN_OUTPUT_DIR ?? "/output");

  const snapshot: Snapshot = parseSnapshot(readFileSync(snapshotFile, "utf8"));
  const fit = fitComps(snapshot);
  const odds = fitTokenOdds(snapshot);
  const board = buildBoard(snapshot, fit, odds);
  const live = liveRows(snapshot);

  const issue = validateBoard(board, snapshot);
  if (issue !== null) {
    process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
    process.exit(1);
  }

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "board.json"), `${JSON.stringify({ rows: board })}\n`);
  writeFileSync(join(outDir, "data.js"), dataScript(buildRadarData(snapshot, board, fit, live, odds)));

  copyTree(join(root, "dashboard"), join(outDir, "dashboard"));
  const shots = copyTree(join(root, "screenshots"), join(outDir, "screenshots"));
  if (shots.length < 3) {
    process.stderr.write(`token radar: screenshots/ holds ${shots.length} image(s): hand in 3 — the board, a detail view, a filtered view\n`);
    process.exit(1);
  }
  for (const name of shots) {
    if (!SCREENSHOT_NAME.test(name)) {
      process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
      process.exit(1);
    }
  }

  // The dossier goes last: the scorer rebuilds it from this /output and compares bytes.
  writeFileSync(
    join(outDir, "dossier.json"),
    buildDossier(outDir, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }),
  );

  process.stdout.write(
    `token radar: ${snapshot.protocols.length} protocols, ${fit.n_comps} fitted comps, board of ${board.length} rows ` +
      `(${board.filter((r) => r.watchlist).length} watchlist), ${live.length} live set aside\n`,
  );
  process.stdout.write(
    `token radar: wrote ${join(outDir, "board.json")}, data.js, dashboard/, screenshots/ (${shots.length}) and dossier.json\n`,
  );
}

main();