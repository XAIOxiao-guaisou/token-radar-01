// token-radar-01 entrypoint.
//
// Reads the sealed snapshot, prices every rankable pre-token protocol
// with the comparables model, and writes the shipped outputs: the board,
// the page data, a copy of the static dashboard, and the dossier.
//
//   MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
//
// Without --input the snapshot defaults to $MAKEFUN_INPUT_DIR/snapshot.json
// (the grader's /input) and then to the kit's input directory, so the
// entry also runs with no arguments at all.
//
// The outputs are deterministic: two runs on the same snapshot produce
// byte-identical files. Nothing here fetches the network or reads the
// live chain; every figure comes from the snapshot dated 2026-11-14.
import { chmodSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildRadar, MODEL, parseSnapshot, selfCheck } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

function flagValue(name, fallback) {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === `--${name}` && i + 1 < argv.length) return argv[i + 1];
    const prefix = `--${name}=`;
    if (argv[i].startsWith(prefix)) return argv[i].slice(prefix.length);
  }
  return fallback;
}

const inputPath = flagValue('input', process.env.MAKEFUN_INPUT_DIR
  ? join(process.env.MAKEFUN_INPUT_DIR, 'snapshot.json')
  : '../token-radar-01-kit/input/snapshot.json');
const outDir = process.env.MAKEFUN_OUTPUT_DIR || flagValue('output', 'out');
const repoRoot = new URL('.', import.meta.url).pathname;

const snapshotText = readFileSync(inputPath, 'utf8');
const snapshot = parseSnapshot(snapshotText);
const { board, data } = buildRadar(snapshot, MODEL);
selfCheck(board, data, snapshot);

mkdirSync(outDir, { recursive: true });
mkdirSync(join(outDir, 'dashboard'), { recursive: true });
mkdirSync(join(outDir, 'screenshots'), { recursive: true });
// The grader reads /output as another user, so the directories this
// program makes must be readable and enterable by anyone from the moment
// they exist, whatever the umask is. (/output itself is a mount point
// owned by root and must not be chmodded.)
chmodSync(join(outDir, 'dashboard'), 0o755);
chmodSync(join(outDir, 'screenshots'), 0o755);

writeFileSync(join(outDir, 'board.json'), JSON.stringify({ rows: board }) + '\n');
writeFileSync(join(outDir, 'data.js'), 'window.RADAR=' + JSON.stringify(data) + ';\n');
cpSync(join(repoRoot, 'dashboard'), join(outDir, 'dashboard'), { recursive: true });
cpSync(join(repoRoot, 'screenshots'), join(outDir, 'screenshots'), { recursive: true });
writeFileSync(join(outDir, 'dossier.json'), buildDossier(outDir, { text_max_bytes: 65536 }));
// Same mode rule as the directories: every file left in /output must be
// readable by any user before the program exits. (The copied dashboard
// and screenshot files are already world-readable at 0444.)
for (const name of ['board.json', 'data.js', 'dossier.json']) chmodSync(join(outDir, name), 0o644);

const top = board[0];
console.log(`board: ${board.length} rows, rank 1 ${top.name} $${top.implied_value_usd.toLocaleString('en-US')}`);
console.log(`wrote ${outDir}/board.json, ${outDir}/data.js, ${outDir}/dashboard/, ${outDir}/dossier.json`);
