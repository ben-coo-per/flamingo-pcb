/**
 * STEP solids must be valid manifold solids: every edge of a CLOSED_SHELL
 * used by exactly two faces in opposite senses, the faces one connected set.
 * Covers the three ways the HD export broke that (pinched copper/silk
 * regions, component meshes with several lumps or open surfaces, silk past
 * the board edge) and, when OpenCascade is available, reloads an export and
 * runs BRepCheck on every solid.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseBoard } from "@flamingo/engine";
import type { Board, ComponentInst, Point } from "@flamingo/engine";
import { closedShellProblem, exportStep, exportStepDetail } from "../src/step.js";
import { normalizeRegion, regionDefects } from "../src/step-region.js";
import { lineLoop, circleLoop, loopArea } from "../src/step-loops.js";
import { partitionMesh } from "../src/step-mesh.js";
import type { V3 } from "../src/step-mesh.js";
import type { MeshGroup } from "../src/objmesh.js";

// ---------------------------------------------------------------------------
// An independent check of the written file
// ---------------------------------------------------------------------------

interface ShellReport {
  name: string;
  kind: "solid" | "sheet";
  problem: string | null;
}

/** Parse the STEP text and check every CLOSED_SHELL's edge use and connectivity. */
function checkStepShells(step: string): ShellReport[] {
  const ent = new Map<number, string>();
  for (const m of step.matchAll(/^#(\d+)=(.*);$/gm)) ent.set(Number(m[1]), m[2]);
  const refs = (s: string) => [...s.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
  const out: ShellReport[] = [];
  for (const [, body] of ent) {
    const solid = /^MANIFOLD_SOLID_BREP\('([^']*)',#(\d+)\)/.exec(body);
    const sheet = /^SHELL_BASED_SURFACE_MODEL\('([^']*)',\(#(\d+)\)\)/.exec(body);
    const hit = solid ?? sheet;
    if (!hit) continue;
    const shell = ent.get(Number(hit[2]))!;
    if (sheet) {
      out.push({ name: hit[1], kind: "sheet", problem: shell.startsWith("OPEN_SHELL") ? null : "not an OPEN_SHELL" });
      continue;
    }
    if (!shell.startsWith("CLOSED_SHELL")) {
      out.push({ name: hit[1], kind: "solid", problem: "not a CLOSED_SHELL" });
      continue;
    }
    const faces = refs(shell).map((f) => {
      const edges: { id: number; fwd: boolean }[] = [];
      const face = ent.get(f)!;
      const faceRefs = refs(face.slice(0, face.lastIndexOf("#")));
      for (const b of faceRefs) {
        const loop = ent.get(refs(ent.get(b)!)[0])!;
        for (const oe of refs(loop)) {
          const m = /ORIENTED_EDGE\('',\*,\*,#(\d+),\.(T|F)\.\)/.exec(ent.get(oe)!)!;
          edges.push({ id: Number(m[1]), fwd: m[2] === "T" });
        }
      }
      return edges;
    });
    out.push({ name: hit[1], kind: "solid", problem: closedShellProblem(faces) });
  }
  return out;
}

function expectAllValid(step: string): ShellReport[] {
  const shells = checkStepShells(step);
  const bad = shells.filter((s) => s.problem);
  expect(bad.map((s) => `${s.name}: ${s.problem}`)).toEqual([]);
  return shells;
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function rect(x0: number, y0: number, x1: number, y1: number): Point[] {
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

function cube(x: number, y: number, z: number, s: number): V3[][] {
  const v = (i: number, j: number, k: number): V3 => ({ x: x + i * s, y: y + j * s, z: z + k * s });
  const quad = (a: V3, b: V3, c: V3, d: V3): V3[][] => [
    [a, b, c],
    [a, c, d],
  ];
  return [
    ...quad(v(0, 0, 0), v(0, 1, 0), v(1, 1, 0), v(1, 0, 0)), // bottom (outward -z)
    ...quad(v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1)), // top
    ...quad(v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1)), // front
    ...quad(v(1, 1, 0), v(0, 1, 0), v(0, 1, 1), v(1, 1, 1)), // back
    ...quad(v(0, 1, 0), v(0, 0, 0), v(0, 0, 1), v(0, 1, 1)), // left
    ...quad(v(1, 0, 0), v(1, 1, 0), v(1, 1, 1), v(1, 0, 1)), // right
  ];
}

const FIXTURE = fileURLToPath(
  new URL("../../engine/test/fixtures/blinker-routed.flamingo", import.meta.url),
);

/**
 * The routed blinker (zones, vias, tracks, arcs in the outline) plus each
 * failure the HD export used to write: a pad whose polygon touches itself, a
 * silk line running off the board edge, and a component model with two
 * lumps, a stray open surface, a doubled face and a lump wound inside out.
 */
function hazardBoard(): { board: Board; models: Map<string, MeshGroup[]> } {
  const board = parseBoard(readFileSync(FIXTURE, "utf8"));
  const fig8: ComponentInst = {
    refdes: "TP9",
    footprint: {
      name: "fig8-pad",
      pads: [
        {
          number: "1",
          shape: "polygon",
          at: { x: 0, y: 0 },
          rotation: 0,
          size: { w: 2, h: 2 },
          // Two squares meeting at one corner: one outline through the same vertex twice.
          polygon: [
            { x: -1, y: -1 },
            { x: 0, y: -1 },
            { x: 0, y: 0 },
            { x: 1, y: 0 },
            { x: 1, y: 1 },
            { x: 0, y: 1 },
            { x: 0, y: 0 },
            { x: -1, y: 0 },
          ],
          layer: "top",
        },
      ],
      silk: [],
      courtyard: [],
    },
    at: { x: 14, y: 3 },
    rotation: 0,
    side: "top",
    fields: {},
  } as ComponentInst;
  board.components.push(fig8);
  const bb = board.outline.flatMap((s) => [s.start, s.end]);
  const maxX = Math.max(...bb.map((p) => p.x));
  const midY = (Math.max(...bb.map((p) => p.y)) + Math.min(...bb.map((p) => p.y))) / 2;
  board.silkLines.push({
    id: "silk-off-edge",
    layer: "B.Silk",
    start: { x: maxX - 3, y: midY },
    end: { x: maxX + 2, y: midY },
    width: 0.15,
  });

  const u1 = board.components.find((c) => c.refdes === "U1")!;
  const { x, y } = u1.at;
  const inside = cube(x + 2, y, 1.6, 0.5).map((t) => [t[0], t[2], t[1]]); // wound inside out
  const loose: V3[][] = [
    [
      { x: x - 2, y, z: 1.7 },
      { x: x - 1, y, z: 1.7 },
      { x: x - 1, y: y + 1, z: 1.7 },
    ],
  ];
  const lumpA = cube(x - 1, y - 1, 1.6, 1);
  const models = new Map<string, MeshGroup[]>([
    [
      "U1",
      [
        {
          color: [0.1, 0.1, 0.1],
          tris: [...lumpA, lumpA[0], ...inside, ...loose] as MeshGroup["tris"],
        },
      ],
    ],
  ]);
  return { board, models };
}

// ---------------------------------------------------------------------------
// Region normalization
// ---------------------------------------------------------------------------

describe("normalizeRegion", () => {
  it("keeps a simple region with true arcs as it is", () => {
    const regions = normalizeRegion(lineLoop(rect(0, 0, 10, 10)), [circleLoop({ x: 5, y: 5 }, 1)]);
    expect(regions).toHaveLength(1);
    expect(regions[0].holes[0].some((s) => s.arc)).toBe(true);
  });

  it("splits an outline that touches itself at a vertex", () => {
    const fig8 = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 2, y: 2 },
      { x: 1, y: 2 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    expect(regionDefects([lineLoop(fig8)]).size).toBe(1);
    const regions = normalizeRegion(lineLoop(fig8), []);
    expect(regions).toHaveLength(2);
    for (const r of regions) {
      expect(regionDefects([r.outer, ...r.holes]).size).toBe(0);
      expect(loopArea(r.outer)).toBeGreaterThan(0.97); // shrunk 5µm a side to open the pinch
    }
  });

  it("opens a hole that touches the outer, and holes that touch each other", () => {
    const outer = lineLoop(rect(0, 0, 10, 10));
    const touchOuter = lineLoop([
      { x: 0, y: 5 },
      { x: 2, y: 4 },
      { x: 2, y: 6 },
    ]);
    const a = lineLoop(rect(4, 4, 5, 5));
    const b = lineLoop(rect(5, 5, 6, 6)); // shares a corner with a
    expect(regionDefects([outer, touchOuter, a, b]).size).toBeGreaterThan(0);
    const regions = normalizeRegion(outer, [touchOuter, a, b]);
    expect(regions.length).toBeGreaterThan(0);
    for (const r of regions) expect(regionDefects([r.outer, ...r.holes]).size).toBe(0);
  });

  it("merges overlapping drills and keeps the drills clear of them as arcs", () => {
    const outer = lineLoop(rect(0, 0, 10, 10));
    const regions = normalizeRegion(outer, [
      circleLoop({ x: 3, y: 3 }, 0.5),
      circleLoop({ x: 3.6, y: 3 }, 0.5), // overlaps the first
      circleLoop({ x: 8, y: 8 }, 0.5),
    ]);
    expect(regions).toHaveLength(1);
    expect(regions[0].holes).toHaveLength(2);
    expect(regions[0].holes.some((h) => h.some((s) => s.arc))).toBe(true);
    expect(regionDefects([regions[0].outer, ...regions[0].holes]).size).toBe(0);
  });

  it("clips to a polygon and drops what lies outside it", () => {
    const clip = { poly: rect(0, 0, 10, 10), bbox: { minX: 0, minY: 0, maxX: 10, maxY: 10 } };
    const crossing = normalizeRegion(lineLoop(rect(8, 4, 12, 5)), [], clip);
    expect(crossing).toHaveLength(1);
    for (const s of crossing[0].outer) expect(s.a.x).toBeLessThanOrEqual(10);
    expect(normalizeRegion(lineLoop(rect(11, 4, 12, 5)), [], clip)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Mesh partition
// ---------------------------------------------------------------------------

describe("partitionMesh", () => {
  it("splits lumps, orients them outward and keeps open surfaces apart", () => {
    const a = cube(0, 0, 0, 1);
    const inverted = cube(5, 0, 0, 1).map((t) => [t[0], t[2], t[1]]);
    const loose: V3[][] = [
      [
        { x: 10, y: 0, z: 0 },
        { x: 11, y: 0, z: 0 },
        { x: 10, y: 1, z: 0 },
      ],
    ];
    const pieces = partitionMesh([...a, ...inverted, a[3], ...loose]);
    const closed = pieces.filter((p) => p.closed);
    expect(closed).toHaveLength(2);
    expect(pieces.filter((p) => !p.closed)).toHaveLength(1);
    for (const p of closed) {
      let vol = 0;
      for (const [u, v, w] of p.tris)
        vol += (u.x * (v.y * w.z - v.z * w.y) - u.y * (v.x * w.z - v.z * w.x) + u.z * (v.x * w.y - v.y * w.x)) / 6;
      expect(vol).toBeCloseTo(1, 6);
    }
  });

  it("drops an opposite-wound doubled wall so two touching lumps become one solid", () => {
    const a = cube(0, 0, 0, 1);
    // b's left face is a's right face (same triangles), wound the other way.
    const b = cube(1, 0, 0, 1);
    b.splice(8, 2, ...a.slice(10, 12).map((t) => [t[0], t[2], t[1]]));
    const pieces = partitionMesh([...a, ...b]);
    expect(pieces.filter((p) => p.closed)).toHaveLength(1);
    expect(pieces).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

describe("closedShellProblem", () => {
  it("reports edges used once, used twice the same way, and disconnected faces", () => {
    expect(closedShellProblem([[{ id: 1, fwd: true }], [{ id: 1, fwd: false }]])).toBeNull();
    expect(closedShellProblem([[{ id: 1, fwd: true }]])).toMatch(/1 of 1 edges/);
    expect(closedShellProblem([[{ id: 1, fwd: true }], [{ id: 1, fwd: true }]])).toMatch(/2 forward/);
    expect(
      closedShellProblem([
        [{ id: 1, fwd: true }],
        [{ id: 1, fwd: false }],
        [{ id: 2, fwd: true }],
        [{ id: 2, fwd: false }],
      ]),
    ).toMatch(/2 disconnected/);
  });
});

describe("STEP export shells", () => {
  it("writes only valid closed shells for the blocks export", () => {
    const { board } = hazardBoard();
    expectAllValid(exportStep(board));
  });

  it("writes only valid closed shells for the HD export, pieces named and coloured", () => {
    const { board, models } = hazardBoard();
    const step = exportStepDetail(board, models);
    const shells = expectAllValid(step);
    // U1's model: the cube (with its doubled face dropped) and the inside-out cube are solids, the loose triangle a surface.
    expect(shells.filter((s) => s.name === "U1" && s.kind === "solid")).toHaveLength(2);
    expect(shells.filter((s) => s.name === "U1" && s.kind === "sheet")).toHaveLength(1);
    expect(step).toContain("MANIFOLD_SURFACE_SHAPE_REPRESENTATION");
    // Every piece carries a colour.
    const styled = [...step.matchAll(/STYLED_ITEM\('',\(#\d+\),#(\d+)\)/g)].map((m) => Number(m[1]));
    const items = [...step.matchAll(/^#(\d+)=(MANIFOLD_SOLID_BREP|SHELL_BASED_SURFACE_MODEL)\(/gm)].map((m) => Number(m[1]));
    expect(new Set(styled)).toEqual(new Set(items));
    // The figure-8 pad became two solids.
    expect(shells.filter((s) => s.name === "TP9.1")).toHaveLength(2);
  });

  it("clips silkscreen to the board outline", () => {
    const { board, models } = hazardBoard();
    const step = exportStepDetail(board, models);
    const maxX = Math.max(...board.outline.flatMap((s) => [s.start.x, s.end.x]));
    // Silk sits above the copper (top) or below it (bottom); check every point at a silk height.
    const silkZ = new Set(["1.647", "-0.047"]);
    for (const m of step.matchAll(/CARTESIAN_POINT\('',\(([-\d.]+),([-\d.]+),([-\d.]+)\)\)/g)) {
      if (!silkZ.has(m[3])) continue;
      expect(Number(m[1])).toBeLessThanOrEqual(maxX + 1e-3);
    }
  });
});

// ---------------------------------------------------------------------------
// OpenCascade reload (skipped when no python with cadquery-ocp is found)
// ---------------------------------------------------------------------------

function occPython(): string | null {
  for (const py of [process.env.FLAMINGO_OCC_PYTHON, "python3"]) {
    if (!py) continue;
    try {
      execFileSync(py, ["-c", "import OCP"], { stdio: "ignore" });
      return py;
    } catch {
      // not this one
    }
  }
  return null;
}

const PY = occPython();

describe.skipIf(!PY)("STEP export reloads as valid solids in OpenCascade", () => {
  const script = fileURLToPath(new URL("../scripts/occ-check-step.py", import.meta.url));
  const check = (step: string) => {
    const dir = mkdtempSync(join(tmpdir(), "flamingo-step-"));
    try {
      const file = join(dir, "board.step");
      writeFileSync(file, step);
      return JSON.parse(execFileSync(PY!, [script, file], { encoding: "utf8" })) as {
        solids: number;
        invalid: number[];
        freeShells: number;
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it(
    "HD export: every solid passes BRepCheck and the solid count matches",
    () => {
      const { board, models } = hazardBoard();
      const step = exportStepDetail(board, models);
      const written = (step.match(/MANIFOLD_SOLID_BREP\(/g) ?? []).length;
      const sheets = (step.match(/SHELL_BASED_SURFACE_MODEL\(/g) ?? []).length;
      const r = check(step);
      expect(r.invalid).toEqual([]);
      expect(r.solids).toBe(written);
      expect(r.freeShells).toBe(sheets);
    },
    120_000,
  );

  it(
    "blocks export: every solid passes BRepCheck",
    () => {
      const step = exportStep(hazardBoard().board);
      const r = check(step);
      expect(r.invalid).toEqual([]);
      expect(r.solids).toBe((step.match(/MANIFOLD_SOLID_BREP\(/g) ?? []).length);
    },
    120_000,
  );
});
