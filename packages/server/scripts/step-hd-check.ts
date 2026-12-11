/**
 * Export a board's detail (HD) STEP and reload it with OpenCascade.
 *   npx tsx packages/server/scripts/step-hd-check.ts board.flamingo out.step
 * Needs FLAMINGO_OCC_PYTHON (a python with cadquery-ocp) for the reload.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseBoard } from '@flamingo/engine';
import { exportStepDetail } from '../src/step.js';
import { collectDetailModels } from '../src/http.js';

const [src, out] = process.argv.slice(2);
const board = parseBoard(await readFile(src, 'utf8'));
const t0 = Date.now();
const step = exportStepDetail(board, await collectDetailModels(board));
await writeFile(out, step);
const breps = (step.match(/MANIFOLD_SOLID_BREP\(/g) ?? []).length;
const surfs = (step.match(/SHELL_BASED_SURFACE_MODEL\(/g) ?? []).length;
console.log(`${src}: ${breps} solids, ${surfs} surface models, ${(step.length / 1e6).toFixed(1)} MB, ${Date.now() - t0} ms`);
const py = process.env.FLAMINGO_OCC_PYTHON;
if (py) {
  const script = fileURLToPath(new URL('./occ-check-step.py', import.meta.url));
  console.log(execFileSync(py, [script, out], { encoding: 'utf8', maxBuffer: 1e8 }).trim());
}
