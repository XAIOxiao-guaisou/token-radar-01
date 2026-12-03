// Token Radar — entrypoint: snapshot in, board + dashboard + dossier out.
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <kit>/input/snapshot.json
//
// Writes board.json, data.js, dashboard/, screenshots/ and dossier.json
// into the output directory. Node 22.18+ required, standard library
// only, no network. Run it twice and every file is byte-identical.

import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSnapshot, buildRadar, selfCheck, MODEL } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const repoRoot = dirname(fileURLToPath(import.meta.url));

function argValue(name: string): string | undefined {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === `--${name}` && i + 1 < argv.length) return argv[i + 1];
    if (a.startsWith(`--${name}=`)) return a.slice(name.length + 3);
  }
  return undefined;
}

const inputPath =
  argValue('input') ??
  join(repoRoot, '..', 'token-radar-01-kit', 'input', 'snapshot.json');
const outDir = resolve(process.env.MAKEFUN_OUTPUT_DIR ?? 'out');

const snapshot = parseSnapshot(readFileSync(inputPath, 'utf8'));
const { board, data } = buildRadar(snapshot, MODEL);
selfCheck(board, data, snapshot);

mkdirSync(outDir, { recursive: true });
mkdirSync(join(outDir, 'dashboard'), { recursive: true });
mkdirSync(join(outDir, 'screenshots'), { recursive: true });

// The ranked board, one compact JSON object plus a trailing newline.
writeFileSync(
  join(outDir, 'board.json'),
  JSON.stringify({ rows: board }) + '\n',
  'utf8',
);

// The dashboard's data beside the page: one assignment, same shape.
writeFileSync(
  join(outDir, 'data.js'),
  'window.RADAR=' + JSON.stringify(data) + ';\n',
  'utf8',
);

// The static page and the three screenshots, copied whole.
const dashboardOut = join(outDir, 'dashboard');
rmSync(dashboardOut, { recursive: true, force: true });
cpSync(join(repoRoot, 'dashboard'), dashboardOut, { recursive: true });
const shotsOut = join(outDir, 'screenshots');
rmSync(shotsOut, { recursive: true, force: true });
cpSync(join(repoRoot, 'screenshots'), shotsOut, { recursive: true });

// The dossier: the dashboard's source plus the screenshots, canonical.
const dossier = buildDossier(outDir, { text_max_bytes: 65536 });
writeFileSync(join(outDir, 'dossier.json'), dossier);

const dashBytes = ['index.html', 'app.css', 'app.js'].reduce(
  (n, f) => n + statSync(join(dashboardOut, f)).size,
  0,
);
console.log(`token-radar: ${board.length} rows, rank 1 ${board[0]!.name} ${board[0]!.implied_value_usd}`);
console.log(`board.json ${statSync(join(outDir, 'board.json')).size} bytes, data.js ${statSync(join(outDir, 'data.js')).size} bytes`);
console.log(`dashboard source ${dashBytes} bytes (${65536 - dashBytes} bytes of headroom)`);
console.log(`dossier.json ${statSync(join(outDir, 'dossier.json')).size} bytes -> ${outDir}`);
