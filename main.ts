// Token Launch Radar entry (Node 22, standard library only).
//
// How the ranking works, in brief: lib/model.ts fits a log-log comps curve
// (market cap against TVL) on the snapshot's own token-bearing protocols,
// reads an implied launch value for every pre-token protocol off that curve,
// and weights it by an empirical launch-odds rate per category-and-age
// cohort, so a row's score is an expected value rather than a raw implied
// cap. The fit is recomputed from the snapshot on every run — nothing about
// the model is hard-coded — and the board carries its own walk-forward and
// leave-one-out validation block, so the numbers below can be checked
// against the snapshot they came from.
//
// Reads the sealed snapshot from /input/snapshot.json (or --input <file|dir>),
// fits the comps model in lib/model.ts from the snapshot's own token-bearing
// protocols, ranks every watchlist protocol plus the strongest early
// pre-token protocols below the floor, and writes:
//   /output/board.json    the ranked board, with model and validation blocks
//   /output/data.js       the same board for the dashboard
//   /output/dashboard/    a copy of this repository's dashboard/
//   /output/screenshots/  a copy of this repository's screenshots/
//   /output/dossier.json  buildDossier from vendor/makefun-board.ts, unmodified
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(
  join(out, 'board.json'),
  `${JSON.stringify({
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: radar.model_version,
    validation: radar.validation,
    audit: radar.audit,
    rows: board,
  })}\n`,
);
writeFileSync(join(out, 'data.js'), dataScript(radar));

/**
 * Copy a directory tree of regular files, skipping dot names at every level.
 *
 * The dashboard and screenshots ship inside this repository and are copied
 * verbatim, so what the judges open is exactly what was reviewed here; the
 * dot-name skip keeps repository bookkeeping (anything under a dot folder,
 * including the make.fun owner claim) out of the published output tree.
 * Returns the repository-relative names of the files copied, which the
 * caller checks against the hand-in requirements before writing the dossier.
 */
function copyTree(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const src = join(from, name);
    const dst = join(to, name);
    if (statSync(src).isDirectory()) {
      copied.push(...copyTree(src, dst).map((n) => `${name}/${n}`));
    } else if (statSync(src).isFile()) {
      copyFileSync(src, dst);
      copied.push(name);
    }
  }
  return copied;
}

const dashFiles = copyTree(join(here, 'dashboard'), join(out, 'dashboard'));
if (!dashFiles.includes('index.html')) {
  process.stderr.write('token radar: dashboard/ holds no index.html\n');
  process.exit(1);
}
const shots = copyTree(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3 || shots.length > 4) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} images: hand in 3 or 4, the board, a detail view and a filtered view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

writeFileSync(
  join(out, 'dossier.json'),
  buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }),
);

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.early_size} early, ${radar.live_size} live shown aside)\n` +
    `token radar: comps fit on ${radar.validation.comps_used} token comps, slope ${radar.validation.slope}, R2 ${radar.validation.r2}, LOO RMSE ${radar.validation.loo_rmse_log} log units\n` +
    `token radar: wrote board.json, data.js, dashboard (${dashFiles.length} files), screenshots (${shots.length} images) and dossier.json under ${out}\n`,
);
