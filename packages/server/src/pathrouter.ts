/**
 * Native path router (packages/router, Rust).
 *
 * Joins the disconnected groups of the nets it is given, shortest gap first,
 * around all other copper, pads, holes, keepouts and the board edge, on any
 * subset of layers. It does not rip anything up: existing copper is fixed, and
 * a net already joined (pours counted) is left alone. Same input, same output,
 * whatever the thread count.
 *
 * It is a small CLI (`flamingo-router`): one JSON request on stdin, one JSON
 * response on stdout. A separate process rather than a Node addon so that it
 * builds with plain cargo (no Node ABI or Electron rebuild to match), can be
 * killed when it overruns, and can be driven by anything that can write JSON
 * -- the board is a few MB at most, so the pipe costs milliseconds.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Board, LayerId, OpError, Point, Track, Via } from '@flamingo/engine';
import { withPourFills } from '@flamingo/engine';
import type { Doc } from './document.js';

export interface PathRouterRequest {
  /** Nets to complete. */
  nets: string[];
  /** Layers new tracks may use (default: every copper layer of the board). */
  layers?: LayerId[];
  /** Track width, mm (default: each net's class trackWidth). Narrowed at pads thinner than it. */
  width?: number;
  /** Via drill / pad diameter, mm (default: each net's class). */
  viaDrill?: number;
  viaDiameter?: number;
  /** Copper clearance, mm (default: each net's class clearance). The larger of this and an obstacle's class clearance applies, plus `slack`. */
  clearance?: number;
  /** Extra kept on top of every clearance, mm (default 0.02). */
  slack?: number;
  /** Copper to board edge, mm (default 0.3). */
  edgeClearance?: number;
  /** Search grid, mm (default 0.1). */
  grid?: number;
  /** Whole-call time limit, ms (default 60000). */
  timeLimitMs?: number;
  /** Nodes one search may expand before giving up (default 4000000). */
  nodeLimit?: number;
  /** Worker threads (default: all cores). The result does not depend on it. */
  threads?: number;
}

export interface PathRouterFailure {
  pin?: string;
  from?: Point;
  reason: 'no-path' | 'node-limit' | 'time-limit' | 'start-blocked' | 'no-target' | string;
  detail?: string;
  /** The closest the search got to copper it could have landed on. */
  nearest?: { x: number; y: number; layer: string; distance: number };
}

export interface PathRouterNetResult {
  net: string;
  status: 'complete' | 'already-complete' | 'incomplete' | 'unknown-net';
  groupsBefore?: number;
  groupsAfter?: number;
  joins?: number;
  failures?: PathRouterFailure[];
}

export interface PathRouterResult {
  tracks: Omit<Track, 'id'>[];
  vias: Omit<Via, 'id'>[];
  nets: PathRouterNetResult[];
  stats?: { ms?: number; nodesExpanded?: number; threads?: number; timedOut?: boolean };
}

/** Injected like RouteRunner so tests can stand in for the binary. */
export interface PathRouter {
  /** Null when usable, else why not (binary missing...). */
  unavailable(): string | null;
  /** `board` must carry zone fills if pours are to count as connections. */
  run(board: Board, req: PathRouterRequest): Promise<PathRouterResult>;
}

const BIN = process.platform === 'win32' ? 'flamingo-router.exe' : 'flamingo-router';

/** FLAMINGO_ROUTER_BIN, else the crate's release build next to this package. */
export function findRouterBinary(): string | null {
  const env = process.env.FLAMINGO_ROUTER_BIN;
  if (env) return existsSync(env) ? env : null;
  const here = dirname(fileURLToPath(import.meta.url)); // packages/server/{src,dist}
  for (const p of [
    join(here, '..', '..', 'router', 'target', 'release', BIN),
    join(here, '..', 'bin', BIN),
  ]) {
    if (existsSync(p)) return p;
  }
  return null;
}

const MISSING =
  'the native path router is not built. Build it with "npm run build -w @flamingo/router" ' +
  '(needs cargo, or docker with the rust image), or point FLAMINGO_ROUTER_BIN at a flamingo-router binary.';

export function runPathRouterBinary(bin: string, board: Board, req: PathRouterRequest): Promise<PathRouterResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let errOut = '';
    // The router stops itself at timeLimitMs; this only catches one that hangs.
    const graceMs = (req.timeLimitMs ?? 60_000) + 30_000;
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      child.kill('SIGKILL');
    }, graceMs);
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (errOut = (errOut + d).slice(-4000)));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`path router could not start (${bin}): ${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (killed) return reject(new Error(`path router did not answer within ${Math.round(graceMs / 1000)} s and was stopped; nothing was applied`));
      if (code !== 0) return reject(new Error(`path router failed (exit ${code}): ${errOut.trim() || 'no message'}`));
      try {
        const res = JSON.parse(out) as PathRouterResult;
        if (!Array.isArray(res.tracks) || !Array.isArray(res.vias) || !Array.isArray(res.nets)) throw new Error('missing tracks/vias/nets');
        resolve(res);
      } catch (e) {
        reject(new Error(`path router returned an unreadable answer: ${e instanceof Error ? e.message : String(e)}`));
      }
    });
    child.stdin.on('error', () => undefined); // a router that exits early reports through 'close'
    child.stdin.end(JSON.stringify({ board, ...req }));
  });
}

export const defaultPathRouter: PathRouter = {
  unavailable: () => (findRouterBinary() ? null : MISSING),
  run: (board, req) => {
    const bin = findRouterBinary();
    if (!bin) return Promise.reject(new Error(MISSING));
    return runPathRouterBinary(bin, board, req);
  },
};

export interface CompleteNetsOptions extends Omit<PathRouterRequest, 'nets'> {
  /** Nets to complete (default: every net that is still split). */
  nets?: string[];
  /** Lock the copper laid, so later autoroute calls keep it (default false). */
  lock?: boolean;
}

export interface CompleteNetsResult extends PathRouterResult {
  tracksAdded: number;
  viasAdded: number;
  /** Nets still split afterwards, with the router's reasons. */
  incomplete: PathRouterNetResult[];
}

/**
 * Join the loose parts of `nets` on `doc` with the path router and apply the
 * copper as one undo step. Pours are filled on a working copy first so a pad
 * joined through its pour counts as joined.
 */
export async function runCompleteNets(doc: Doc, router: PathRouter, opts: CompleteNetsOptions = {}): Promise<CompleteNetsResult> {
  const { nets: netsOpt, lock, ...req } = opts;
  const board = doc.board;
  const unknown = (netsOpt ?? []).filter((n) => !board.nets.some((x) => x.name === n));
  if (unknown.length > 0) throw new Error(`Unknown net(s): ${unknown.join(', ')}`);
  const nets = netsOpt && netsOpt.length > 0 ? netsOpt : board.nets.filter((n) => n.pins.length >= 2).map((n) => n.name);
  const res = await router.run(withPourFills(board), { ...req, nets });
  if (res.tracks.length > 0 || res.vias.length > 0) {
    const mark = <T extends object>(it: T): T => (lock ? { ...it, locked: true } : it);
    const r = doc.apply({ op: 'addTracks', tracks: res.tracks.map(mark), vias: res.vias.map(mark) });
    if (!r.ok) throw new Error((r as OpError).error);
  }
  return {
    ...res,
    tracksAdded: res.tracks.length,
    viasAdded: res.vias.length,
    incomplete: res.nets.filter((n) => n.status === 'incomplete' || n.status === 'unknown-net'),
  };
}

function fmtFailure(f: PathRouterFailure): string {
  const where = f.pin ?? (f.from ? `(${f.from.x}, ${f.from.y})` : 'a group');
  const near = f.nearest ? `, got within ${f.nearest.distance.toFixed(2)} mm at (${f.nearest.x}, ${f.nearest.y}) on ${f.nearest.layer}` : '';
  return `${where}: ${f.detail ?? f.reason}${near}`;
}

/** The human summary the complete_nets tool reports. */
export function formatCompleteNetsSummary(r: CompleteNetsResult): string {
  const done = r.nets.filter((n) => n.status === 'complete').length;
  const already = r.nets.filter((n) => n.status === 'already-complete').length;
  const lines = [
    `Joined ${done} net(s) with ${r.tracksAdded} tracks and ${r.viasAdded} vias; ${already} already complete; ${r.incomplete.length} not finished` +
      (r.stats?.ms !== undefined ? ` (${r.stats.ms} ms)` : '') +
      (r.stats?.timedOut ? '. The time limit was reached' : '') +
      '.',
  ];
  for (const n of r.incomplete) {
    if (n.status === 'unknown-net') lines.push(`  ${n.net}: no such net`);
    else for (const f of n.failures ?? [{ reason: 'not joined' }]) lines.push(`  ${n.net}: ${fmtFailure(f)}`);
  }
  return lines.join('\n');
}
