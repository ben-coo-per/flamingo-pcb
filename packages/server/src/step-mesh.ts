/**
 * Split a component's triangle mesh into pieces the STEP writer can emit
 * honestly. EasyEDA models are triangle soups: one material group often holds
 * several disconnected lumps, stray open surfaces and doubled faces. Written
 * as one CLOSED_SHELL that is not a manifold solid, and strict importers
 * reject it.
 *
 * `partitionMesh` welds vertices on the STEP vertex grid, drops degenerate and
 * doubled triangles, groups the rest into edge-connected pieces (connected only
 * through edges that exactly two triangles share), orients each piece
 * consistently, and reports whether it is closed: every edge used exactly
 * twice, once in each direction. Closed pieces become solids (outward
 * normals); the rest become open shells.
 */

import { GRID } from "./step-loops.js";

export interface V3 {
  x: number;
  y: number;
  z: number;
}

export interface MeshPiece {
  tris: [V3, V3, V3][];
  closed: boolean;
}

const snap = (n: number): number => Math.round(n / GRID) * GRID;

export function partitionMesh(input: readonly (readonly V3[])[]): MeshPiece[] {
  // Weld on the grid the writer keys vertices by.
  const ids = new Map<string, number>();
  const pts: V3[] = [];
  const vid = (p: V3): number => {
    const q = { x: snap(p.x), y: snap(p.y), z: snap(p.z) };
    const key = `${q.x},${q.y},${q.z}`;
    let i = ids.get(key);
    if (i === undefined) {
      i = pts.length;
      pts.push(q);
      ids.set(key, i);
    }
    return i;
  };

  // Triangles as vertex-id triples; drop degenerate ones and doubled faces.
  // An opposite-wound pair is an internal wall between two lumps: both go,
  // which merges the lumps. A same-wound duplicate keeps one copy.
  const bySet = new Map<string, number[]>();
  const tris: [number, number, number][] = [];
  for (const t of input) {
    if (t.length !== 3) continue;
    const a = vid(t[0]);
    const b = vid(t[1]);
    const c = vid(t[2]);
    if (a === b || b === c || a === c) continue;
    if (triArea2(pts[a], pts[b], pts[c]) < GRID * GRID) continue; // sliver: no plane
    const key = [a, b, c].sort((x, y) => x - y).join(",");
    const list = bySet.get(key);
    if (list) list.push(tris.length);
    else bySet.set(key, [tris.length]);
    tris.push([a, b, c]);
  }
  const dead = new Set<number>();
  for (const list of bySet.values()) {
    if (list.length < 2) continue;
    const sign = (i: number) => cyclicSign(tris[i], tris[list[0]]);
    const pos = list.filter((i) => sign(i) > 0);
    const neg = list.filter((i) => sign(i) < 0);
    const pairs = Math.min(pos.length, neg.length);
    for (let k = 0; k < pairs; k++) {
      dead.add(pos[k]);
      dead.add(neg[k]);
    }
    for (const rest of [pos.slice(pairs), neg.slice(pairs)])
      for (let k = 1; k < rest.length; k++) dead.add(rest[k]);
  }
  const live = tris.map((_, i) => i).filter((i) => !dead.has(i));

  // Undirected edge → the triangles using it.
  const edgeKey = (u: number, v: number) => (u < v ? `${u}-${v}` : `${v}-${u}`);
  const edgeUse = new Map<string, number[]>();
  for (const i of live) {
    const [a, b, c] = tris[i];
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const k = edgeKey(u, v);
      const list = edgeUse.get(k);
      if (list) list.push(i);
      else edgeUse.set(k, [i]);
    }
  }

  // Connected pieces through manifold (2-use) edges, oriented by BFS.
  const flip = new Map<number, boolean>();
  const piece = new Map<number, number>();
  const pieces: { tris: number[]; orientable: boolean }[] = [];
  const dirOf = (t: [number, number, number], u: number, v: number, flipped: boolean): number => {
    // +1 when the (possibly flipped) triangle runs u→v, -1 when v→u.
    for (let k = 0; k < 3; k++) {
      const p = t[k];
      const q = t[(k + 1) % 3];
      if (p === u && q === v) return flipped ? -1 : 1;
      if (p === v && q === u) return flipped ? 1 : -1;
    }
    return 0;
  };
  for (const seed of live) {
    if (piece.has(seed)) continue;
    const id = pieces.length;
    const group = { tris: [seed], orientable: true };
    pieces.push(group);
    piece.set(seed, id);
    flip.set(seed, false);
    const queue = [seed];
    while (queue.length) {
      const i = queue.pop()!;
      const t = tris[i];
      for (const [u, v] of [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]]) {
        const users = edgeUse.get(edgeKey(u, v))!;
        if (users.length !== 2) continue;
        const j = users[0] === i ? users[1] : users[0];
        // Neighbour must run the shared edge the other way.
        const mine = dirOf(t, u, v, flip.get(i)!);
        const want = -mine;
        if (!piece.has(j)) {
          piece.set(j, id);
          flip.set(j, dirOf(tris[j], u, v, false) !== want);
          group.tris.push(j);
          queue.push(j);
        } else if (dirOf(tris[j], u, v, flip.get(j)!) !== want) {
          group.orientable = false; // Möbius-like: no consistent orientation
        }
      }
    }
  }

  const out: MeshPiece[] = [];
  for (const g of pieces) {
    const closed =
      g.orientable &&
      g.tris.every((i) => {
        const [a, b, c] = tris[i];
        return [[a, b], [b, c], [c, a]].every(([u, v]) => edgeUse.get(edgeKey(u, v))!.length === 2);
      });
    let oriented = g.tris.map((i): [V3, V3, V3] => {
      const [a, b, c] = tris[i];
      return flip.get(i) ? [pts[a], pts[c], pts[b]] : [pts[a], pts[b], pts[c]];
    });
    let isClosed = closed;
    if (closed) {
      let vol = 0;
      for (const [p, q, r] of oriented)
        vol += p.x * (q.y * r.z - q.z * r.y) - p.y * (q.x * r.z - q.z * r.x) + p.z * (q.x * r.y - q.y * r.x);
      vol /= 6;
      if (Math.abs(vol) < 1e-9) isClosed = false; // flat, zero-volume shell
      else if (vol < 0) oriented = oriented.map(([p, q, r]) => [p, r, q]);
    }
    out.push({ tris: oriented, closed: isClosed });
  }
  return out;
}

function triArea2(a: V3, b: V3, c: V3): number {
  const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
  const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
}

/** +1 when t is a rotation of ref's vertex order, -1 when it is reversed. */
function cyclicSign(t: [number, number, number], ref: [number, number, number]): number {
  const k = ref.indexOf(t[0]);
  return ref[(k + 1) % 3] === t[1] ? 1 : -1;
}
