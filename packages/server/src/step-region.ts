/**
 * Turn the 2D regions the STEP exporter extrudes into valid simple polygons
 * with holes before they become prisms.
 *
 * A prism's walls share their vertical edges with each other, one per loop
 * vertex. If a loop touches itself or another loop at a vertex (a zone fill
 * pinched between two clearances, a polygon pad whose outline doubles back,
 * two overlapping drills, a stroke whose ends overlap), the vertical edge at
 * that vertex is shared by four faces and the shell is not a manifold solid.
 *
 * `normalizeRegion` checks a region first. A simple region keeps its true
 * arcs. Otherwise the offending loops are flattened to polygons, resolved
 * with Clipper (difference, optional clip, a tiny inward offset that opens
 * every pinch, strictly-simple union), and split into one region per
 * resulting outer. Loops that took no part in the problem are put back as
 * arcs. `clip` limits the region to a polygon (silkscreen to the board).
 */

import ClipperLib from "clipper-lib";
import type { Point } from "@flamingo/engine";
import { pointInPolygon } from "@flamingo/engine";
import type { Loop } from "./step-loops.js";
import {
  GRID,
  arcSweep,
  cleanLoop,
  dist2,
  lineLoop,
  loopArea,
  reverseLoop,
} from "./step-loops.js";

export interface Region {
  /** CCW. */
  outer: Loop;
  /** CW, disjoint, strictly inside `outer`. */
  holes: Loop[];
}

/** Max chord sag when an arc is flattened (mm). */
const SAG = 5e-4;
/** Two loops closer than this count as touching (mm): 20 grid steps. */
const TOUCH = 20 * GRID;
/** Inward offset that opens pinch points in the polygon path (mm). */
const PINCH_EPS = 5e-3;
/** Clipper works in integers: 1e6/mm = 1nm. */
const S = 1e6;
/** Regions smaller than this are dropped (mm²). */
const MIN_AREA = 1e-6;

/** Loop → polygon; arcs become chords with at most SAG sag. */
export function flattenLoop(loop: Loop): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < loop.length; i++) {
    const s = loop[i];
    out.push(s.a);
    if (!s.arc) continue;
    const b = loop[(i + 1) % loop.length].a;
    const c = s.arc.center;
    const r = dist2(s.a, c);
    const sweep = arcSweep(s.a, b, s.arc);
    const step = r > SAG ? 2 * Math.acos(1 - SAG / r) : Math.PI / 2;
    const n = Math.max(2, Math.ceil(sweep / step));
    const a0 = Math.atan2(s.a.y - c.y, s.a.x - c.x);
    const dir = s.arc.cw ? -1 : 1;
    for (let k = 1; k < n; k++) {
      const t = a0 + (dir * sweep * k) / n;
      out.push({ x: c.x + r * Math.cos(t), y: c.y + r * Math.sin(t) });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Simplicity check
// ---------------------------------------------------------------------------

interface SegRef {
  ring: number;
  /** Index of the loop vertex whose edge this chord belongs to. */
  edge: number;
  /** Chord index within the ring (cyclic). */
  k: number;
  a: Point;
  b: Point;
}

function segDist(p: Point, q: Point, a: Point, b: Point): number {
  const cross = (o: Point, u: Point, v: Point) =>
    (u.x - o.x) * (v.y - o.y) - (u.y - o.y) * (v.x - o.x);
  const d1 = cross(a, b, p);
  const d2 = cross(a, b, q);
  const d3 = cross(p, q, a);
  const d4 = cross(p, q, b);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0)))
    return 0;
  const pd = (x: Point, u: Point, v: Point): number => {
    const dx = v.x - u.x;
    const dy = v.y - u.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x.x - u.x) * dx + (x.y - u.y) * dy) / l2)) : 0;
    return Math.hypot(x.x - (u.x + t * dx), x.y - (u.y + t * dy));
  };
  return Math.min(pd(p, a, b), pd(q, a, b), pd(a, p, q), pd(b, p, q));
}

/**
 * Rings (outer first) that take part in a defect: a vertex used twice, two
 * loops touching or crossing, a loop crossing itself, a hole outside the
 * outer or inside another hole. Empty when the region is simple.
 */
export function regionDefects(rings: Loop[], why?: string[]): Set<number> {
  const bad = new Set<number>();
  // 1. A vertex position used twice anywhere in the region.
  const seen = new Map<string, number>();
  rings.forEach((ring, ri) => {
    for (const s of ring) {
      const key = `${s.a.x},${s.a.y}`;
      const other = seen.get(key);
      if (other !== undefined) {
        why?.push(`vertex ${key} in rings ${other} and ${ri}`);
        bad.add(other);
        bad.add(ri);
      } else seen.set(key, ri);
    }
  });

  // 2. Chords closer than TOUCH (other rings) or crossing (same ring).
  const flat: SegRef[][] = rings.map((ring, ri) => {
    const segs: SegRef[] = [];
    let k = 0;
    for (let i = 0; i < ring.length; i++) {
      const end = ring[(i + 1) % ring.length].a;
      const path = ring[i].arc ? flattenLoop([ring[i], { a: end }]).slice(0, -1) : [ring[i].a];
      for (let j = 0; j < path.length; j++) {
        const a = path[j];
        const b = j + 1 < path.length ? path[j + 1] : end;
        segs.push({ ring: ri, edge: i, k: k++, a, b });
      }
    }
    return segs;
  });
  const all = flat.flat();
  if (all.length === 0) return bad;
  const test = (p: SegRef, q: SegRef): void => {
    if (bad.has(p.ring) && bad.has(q.ring)) return;
    if (p.ring !== q.ring) {
      if (segDist(p.a, p.b, q.a, q.b) < TOUCH) {
        why?.push(`rings ${p.ring} and ${q.ring} touch`);
        bad.add(p.ring);
        bad.add(q.ring);
      }
      return;
    }
    // Same ring: neighbouring chords share an end; only a proper crossing,
    // or a near-touch between chords of non-adjacent loop edges, counts.
    const n = flat[p.ring].length;
    const gap = Math.min(Math.abs(p.k - q.k), n - Math.abs(p.k - q.k));
    if (gap <= 1) return;
    const d = segDist(p.a, p.b, q.a, q.b);
    if (d === 0) {
      why?.push(`ring ${p.ring} crosses itself`);
      bad.add(p.ring);
      return;
    }
    // A near-touch inside one ring is a pinch only at vertex-grid scale: pour
    // outlines carry 1µm zigzags at union seams that are valid geometry.
    if (d >= 2 * GRID) return;
    const ringLen = rings[p.ring].length;
    const eGap = Math.min(Math.abs(p.edge - q.edge), ringLen - Math.abs(p.edge - q.edge));
    if (eGap > 1) {
      why?.push(`ring ${p.ring} pinches: chords ${p.k} and ${q.k}, ${d.toExponential(2)} apart`);
      bad.add(p.ring);
    }
  };
  // Uniform grid sized to the typical chord; long chords go in a list of
  // their own and are tested against everything by bounding box.
  const ext = all.map((s) => Math.max(Math.abs(s.b.x - s.a.x), Math.abs(s.b.y - s.a.y))).sort((x, y) => x - y);
  const cell = Math.min(2, Math.max(0.02, 2 * ext[ext.length >> 1]));
  const range = (s: SegRef) => ({
    x0: Math.floor((Math.min(s.a.x, s.b.x) - TOUCH) / cell),
    x1: Math.floor((Math.max(s.a.x, s.b.x) + TOUCH) / cell),
    y0: Math.floor((Math.min(s.a.y, s.b.y) - TOUCH) / cell),
    y1: Math.floor((Math.max(s.a.y, s.b.y) + TOUCH) / cell),
  });
  const grid = new Map<string, number[]>();
  const ranges = all.map(range);
  const big: number[] = [];
  all.forEach((_, i) => {
    const r = ranges[i];
    if ((r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1) > 64) {
      big.push(i);
      return;
    }
    for (let x = r.x0; x <= r.x1; x++)
      for (let y = r.y0; y <= r.y1; y++) {
        const key = `${x},${y}`;
        const list = grid.get(key);
        if (list) list.push(i);
        else grid.set(key, [i]);
      }
  });
  for (const [key, list] of grid) {
    const [cx, cy] = key.split(",").map(Number);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const p = ranges[list[i]];
        const q = ranges[list[j]];
        // Test each pair once: in the first cell both cover.
        if (Math.max(p.x0, q.x0) !== cx || Math.max(p.y0, q.y0) !== cy) continue;
        if (p.x1 < q.x0 || q.x1 < p.x0 || p.y1 < q.y0 || q.y1 < p.y0) continue;
        test(all[list[i]], all[list[j]]);
      }
    }
  }
  const bigSet = new Set(big);
  for (const i of big) {
    const p = all[i];
    const lo = { x: Math.min(p.a.x, p.b.x) - TOUCH, y: Math.min(p.a.y, p.b.y) - TOUCH };
    const hi = { x: Math.max(p.a.x, p.b.x) + TOUCH, y: Math.max(p.a.y, p.b.y) + TOUCH };
    for (let j = 0; j < all.length; j++) {
      if (j === i || (bigSet.has(j) && j < i)) continue;
      const q = all[j];
      if (Math.max(q.a.x, q.b.x) < lo.x || Math.min(q.a.x, q.b.x) > hi.x) continue;
      if (Math.max(q.a.y, q.b.y) < lo.y || Math.min(q.a.y, q.b.y) > hi.y) continue;
      test(p, q);
    }
  }

  // 3. Holes must lie inside the outer and outside each other (no crossings
  // remain among rings that passed step 2, so one point per ring decides).
  const polys = rings.map(flattenLoop);
  for (let h = 1; h < rings.length; h++) {
    if (bad.has(h)) continue;
    const p = polys[h][0];
    if (!pointInPolygon(p, polys[0])) {
      why?.push(`hole ${h} outside the outer`);
      bad.add(h);
      bad.add(0);
      continue;
    }
    for (let g = 1; g < rings.length; g++) {
      if (g !== h && pointInPolygon(p, polys[g])) {
        why?.push(`hole ${h} inside hole ${g}`);
        bad.add(h);
        bad.add(g);
      }
    }
  }
  return bad;
}

// ---------------------------------------------------------------------------
// Polygon path (Clipper)
// ---------------------------------------------------------------------------

function toPath(pts: Point[]): ClipperLib.Path {
  return pts.map((p) => ({ X: Math.round(p.x * S), Y: Math.round(p.y * S) }));
}

function fromPath(path: ClipperLib.Path): Point[] {
  return path.map((p) => ({ x: p.X / S, y: p.Y / S }));
}

function orientPath(path: ClipperLib.Path, positive: boolean): ClipperLib.Path {
  return ClipperLib.Clipper.Orientation(path) === positive ? path : path.slice().reverse();
}

/**
 * Resolve outer − holes (∩ clip) into strictly simple polygons with holes.
 * Inputs may self-intersect or overlap; NonZero filling decides.
 */
function clipperRegions(outer: Point[][], holes: Point[][], clip?: Point[]): Region[] {
  const c = new ClipperLib.Clipper();
  // Union each input loop with itself under NonZero, so a self-overlapping
  // loop (a stroke whose caps overlap) counts once whatever its winding.
  const unionOf = (loops: Point[][]): ClipperLib.Paths => {
    const u = new ClipperLib.Clipper();
    for (const l of loops) u.AddPath(toPath(l), ClipperLib.PolyType.ptSubject, true);
    const out: ClipperLib.Paths = [];
    u.Execute(ClipperLib.ClipType.ctUnion, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
    return out;
  };
  const subj = unionOf(outer.map((o) => (polyArea(o) < 0 ? o.slice().reverse() : o)));
  const cut = unionOf(holes.map((h) => (polyArea(h) < 0 ? h.slice().reverse() : h)));
  let body: ClipperLib.Paths = [];
  c.AddPaths(subj, ClipperLib.PolyType.ptSubject, true);
  if (cut.length) c.AddPaths(cut, ClipperLib.PolyType.ptClip, true);
  c.Execute(ClipperLib.ClipType.ctDifference, body, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  if (clip) {
    const k = new ClipperLib.Clipper();
    k.AddPaths(body, ClipperLib.PolyType.ptSubject, true);
    k.AddPath(orientPath(toPath(clip), true), ClipperLib.PolyType.ptClip, true);
    const out: ClipperLib.Paths = [];
    k.Execute(ClipperLib.ClipType.ctIntersection, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
    body = out;
  }
  // Shrink a hair: every pinch vertex opens into a gap of about 2·PINCH_EPS.
  const off = new ClipperLib.ClipperOffset(2, 0.25 * S * SAG);
  off.AddPaths(body, ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
  const shrunk: ClipperLib.Paths = [];
  off.Execute(shrunk, -PINCH_EPS * S);
  const cleaned = ClipperLib.Clipper.CleanPolygons(shrunk, 3 * GRID * S);
  const final = new ClipperLib.Clipper();
  final.StrictlySimple = true;
  final.AddPaths(cleaned, ClipperLib.PolyType.ptSubject, true);
  const tree = new ClipperLib.PolyTree();
  final.Execute(ClipperLib.ClipType.ctUnion, tree, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  const regions: Region[] = [];
  for (const ex of ClipperLib.JS.PolyTreeToExPolygons(tree)) {
    let o = cleanLoop(lineLoop(fromPath(ex.outer)));
    if (o.length === 0) continue;
    if (loopArea(o) < 0) o = reverseLoop(o);
    if (loopArea(o) < MIN_AREA) continue;
    const hs = ex.holes
      .map((h) => cleanLoop(lineLoop(fromPath(h))))
      .filter((h) => h.length > 0 && Math.abs(loopArea(h)) > MIN_AREA / 10)
      .map((h) => (loopArea(h) > 0 ? reverseLoop(h) : h));
    regions.push({ outer: o, holes: hs });
  }
  return regions;
}

function polyArea(pts: Point[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    s += p.x * q.y - q.x * p.y;
  }
  return s / 2;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export interface Clip {
  poly: Point[];
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
}

export function makeClip(poly: Point[]): Clip {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { poly, bbox: { minX, minY, maxX, maxY } };
}

/** 'in' when the region lies inside the clip polygon, 'out' when it misses it, else 'cross'. */
function clipRelation(outer: Loop, clip: Clip): "in" | "out" | "cross" {
  const pts = flattenLoop(outer);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const b = clip.bbox;
  if (maxX < b.minX || minX > b.maxX || maxY < b.minY || minY > b.maxY) return "out";
  // Any clip edge near the region's bbox decides by exact test.
  const cp = clip.poly;
  for (let i = 0; i < cp.length; i++) {
    const a = cp[i];
    const c = cp[(i + 1) % cp.length];
    if (Math.max(a.x, c.x) < minX || Math.min(a.x, c.x) > maxX) continue;
    if (Math.max(a.y, c.y) < minY || Math.min(a.y, c.y) > maxY) continue;
    for (let j = 0; j < pts.length; j++) {
      if (segDist(a, c, pts[j], pts[(j + 1) % pts.length]) < GRID) return "cross";
    }
  }
  return pointInPolygon(pts[0], cp) ? "in" : "out";
}

/**
 * One extrusion region (outer + holes, any orientation) → zero or more
 * simple regions, optionally clipped to `clip`.
 */
export function normalizeRegion(outerIn: Loop, holesIn: Loop[], clip?: Clip): Region[] {
  let outer = cleanLoop(outerIn);
  if (outer.length === 0) return [];
  if (loopArea(outer) < 0) outer = reverseLoop(outer);
  if (loopArea(outer) < MIN_AREA) return [];
  const holes = holesIn
    .map(cleanLoop)
    .filter((h) => h.length > 0)
    .map((h) => (loopArea(h) > 0 ? reverseLoop(h) : h));

  const rel = clip ? clipRelation(outer, clip) : "in";
  if (rel === "out") return [];
  const rings = [outer, ...holes];
  const bad = regionDefects(rings);
  if (bad.size === 0 && rel === "in") return [{ outer, holes }];

  // Flatten the outer and the holes in trouble; keep the rest as arcs.
  bad.add(0);
  const flatHoles = holes.filter((_, i) => bad.has(i + 1)).map(flattenLoop);
  const keep = holes.filter((_, i) => !bad.has(i + 1));
  const pieces = clipperRegions([flattenLoop(outer)], flatHoles, rel === "cross" ? clip!.poly : undefined);
  if (keep.length === 0) return pieces;
  // Put each kept arc hole back into the piece whose material holds it.
  for (const h of keep) {
    const p = flattenLoop(h)[0];
    const piece = pieces.find(
      (r) => pointInPolygon(p, flattenLoop(r.outer)) && !r.holes.some((g) => pointInPolygon(p, flattenLoop(g))),
    );
    if (!piece) continue; // fell in a gap the polygon path opened
    const trial = [piece.outer, ...piece.holes, h];
    if (regionDefects(trial).size === 0) piece.holes.push(h);
    else {
      // The hole now touches the reshaped outer: resolve this piece again.
      const redo = clipperRegions([flattenLoop(piece.outer)], [...piece.holes, h].map(flattenLoop));
      pieces.splice(pieces.indexOf(piece), 1, ...redo);
    }
  }
  return pieces;
}
