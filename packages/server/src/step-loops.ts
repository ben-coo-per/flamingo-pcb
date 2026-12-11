/**
 * 2D loops with true arcs, shared by the STEP solids (step.ts) and the
 * region normalizer (step-region.ts). Units mm, y-up.
 */

import type { Point } from "@flamingo/engine";

export interface Arc {
  center: Point;
  cw: boolean;
}
/** One loop vertex; `arc` makes the edge to the NEXT vertex a circular arc. */
export interface Seg {
  a: Point;
  arc?: Arc;
}
/** Closed loop; the last vertex's edge returns to the first. */
export type Loop = Seg[];

export const TWO_PI = 2 * Math.PI;

export function sub(a: Point, b: Point): Point {
  return { x: a.x - b.x, y: a.y - b.y };
}
export function dist2(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Sweep angle (0, 2π] from a to b about center in the arc's direction; a≈b is a full circle. */
export function arcSweep(a: Point, b: Point, arc: Arc): number {
  const a0 = Math.atan2(a.y - arc.center.y, a.x - arc.center.x);
  const a1 = Math.atan2(b.y - arc.center.y, b.x - arc.center.x);
  const sweep = (((arc.cw ? a0 - a1 : a1 - a0) % TWO_PI) + TWO_PI) % TWO_PI;
  return sweep < 1e-9 ? TWO_PI : sweep;
}

export function arcMid(a: Point, b: Point, arc: Arc): Point {
  const r = dist2(a, arc.center);
  const ang =
    Math.atan2(a.y - arc.center.y, a.x - arc.center.x) +
    (arc.cw ? -1 : 1) * (arcSweep(a, b, arc) / 2);
  return {
    x: arc.center.x + r * Math.cos(ang),
    y: arc.center.y + r * Math.sin(ang),
  };
}

export function lineLoop(pts: Point[]): Loop {
  return pts.map((a) => ({ a }));
}

/** Circle as two CCW semicircles (a full-circle edge would share its two vertices). */
export function circleLoop(c: Point, r: number): Loop {
  const ccw = { center: c, cw: false };
  return [
    { a: { x: c.x + r, y: c.y }, arc: ccw },
    { a: { x: c.x - r, y: c.y }, arc: ccw },
  ];
}

/** Stadium: two straight sides + two semicircular caps (CCW). */
export function capsuleLoop(s: Point, e: Point, r: number): Loop {
  const len = dist2(s, e);
  if (len < 2 * GRID) return circleLoop(s, r); // shorter than the vertex grid: a dot
  const d = { x: (e.x - s.x) / len, y: (e.y - s.y) / len };
  const n = { x: -d.y * r, y: d.x * r };
  return [
    { a: sub(s, n) },
    { a: sub(e, n), arc: { center: e, cw: false } },
    { a: { x: e.x + n.x, y: e.y + n.y } },
    { a: { x: s.x + n.x, y: s.y + n.y }, arc: { center: s, cw: false } },
  ];
}

/** Stroked circular arc: outer arc, end cap, inner arc, start cap. */
export function arcStrokeLoop(
  start: Point,
  end: Point,
  center: Point,
  cw: boolean,
  hw: number,
): Loop {
  const r = dist2(start, center);
  if (r - hw <= 0.02) return circleLoop(center, r + hw); // stroke (nearly) wider than the arc radius: the disk is the stroke
  // Normalize to a CCW arc S→E about center.
  const [S, E] = cw ? [end, start] : [start, end];
  const u = (p: Point, k: number): Point => ({
    x: center.x + (p.x - center.x) * k,
    y: center.y + (p.y - center.y) * k,
  });
  const ko = (r + hw) / r;
  const ki = (r - hw) / r;
  return [
    { a: u(S, ko), arc: { center, cw: false } }, // outer arc S→E
    { a: u(E, ko), arc: { center: E, cw: false } }, // end cap
    { a: u(E, ki), arc: { center, cw: true } }, // inner arc E→S
    { a: u(S, ki), arc: { center: S, cw: false } }, // start cap
  ];
}

/** Signed area (CCW positive), arcs' circular segments included. */
export function loopArea(loop: Loop): number {
  let s = 0;
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i];
    const q = loop[(i + 1) % loop.length];
    s += p.a.x * q.a.y - q.a.x * p.a.y;
    if (p.arc) {
      const r = dist2(p.a, p.arc.center);
      const th = arcSweep(p.a, q.a, p.arc);
      s += (p.arc.cw ? -1 : 1) * r * r * (th - Math.sin(th));
    }
  }
  return s / 2;
}

export function reverseLoop(loop: Loop): Loop {
  const n = loop.length;
  return loop.map((_, i) => {
    const s = loop[(n - i) % n]; // vertex
    const prev = loop[(n - i - 1) % n]; // edge that led into it, now leaving it
    return prev.arc
      ? { a: s.a, arc: { center: prev.arc.center, cw: !prev.arc.cw } }
      : { a: s.a };
  });
}

/** The STEP vertex grid (see `fmt`): two points are one vertex when they snap to the same grid point. */
export const GRID = 1e-4;

export function snapPt(p: Point): Point {
  return { x: Math.round(p.x / GRID) * GRID, y: Math.round(p.y / GRID) * GRID };
}

export function samePt(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

/**
 * Snap vertices to the STEP grid, drop consecutive duplicates (incl. a
 * repeated closing point) and degenerate loops. A dropped vertex hands its
 * outgoing edge (arc or line) to the vertex it collapsed into.
 */
export function cleanLoop(loop: Loop): Loop {
  const out: Loop = [];
  for (const s of loop) {
    const a = snapPt(s.a);
    const last = out[out.length - 1];
    if (last && samePt(last.a, a)) {
      out[out.length - 1] = s.arc ? { a: last.a, arc: s.arc } : { a: last.a };
      continue;
    }
    out.push(s.arc ? { a, arc: s.arc } : { a });
  }
  while (out.length > 1 && samePt(out[0].a, out[out.length - 1].a)) out.pop();
  const minVerts = out.some((s) => s.arc) ? 2 : 3;
  return out.length >= minVerts ? out : [];
}

/** STEP real: 4 decimals (0.1µm). Vertices are identified by this text, so geometry snaps to the same grid. */
export function fmt(n: number): string {
  let s = n.toFixed(4); // 0.1µm — keeps arc end vertices inside the 1µm uncertainty
  if (s.includes(".")) s = s.replace(/0+$/, "");
  if (s === "-0." || s === "-0") s = "0.";
  if (!s.includes(".")) s += ".";
  return s;
}
