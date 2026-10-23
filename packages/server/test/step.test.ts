import { describe, it, expect } from "vitest";
import { newBoard } from "@flamingo/engine";
import type { Board } from "@flamingo/engine";
import { exportStep, exportStepDetail } from "../src/step.js";
import type { MeshGroup } from "../src/objmesh.js";

function rectBoard(): Board {
  const board = newBoard("steptest", 2);
  board.outline = [
    { type: "line", start: { x: 0, y: 0 }, end: { x: 30, y: 0 } },
    { type: "line", start: { x: 30, y: 0 }, end: { x: 30, y: 20 } },
    { type: "line", start: { x: 30, y: 20 }, end: { x: 0, y: 20 } },
    { type: "line", start: { x: 0, y: 20 }, end: { x: 0, y: 0 } },
  ];
  board.holes.push({
    id: "h1",
    at: { x: 5, y: 5 },
    drill: 2.2,
    padDiameter: 4,
    plated: false,
  });
  return board;
}

describe("exportStep", () => {
  it("emits a structurally sound AP214 advanced-brep file with the board solid", () => {
    const step = exportStep(rectBoard());
    expect(step.startsWith("ISO-10303-21;")).toBe(true);
    expect(step).toContain("FILE_SCHEMA(('AUTOMOTIVE_DESIGN");
    expect(step).toContain("MANIFOLD_SOLID_BREP('steptest'");
    expect(step).toContain("CLOSED_SHELL");
    expect(step).toContain("SHAPE_DEFINITION_REPRESENTATION");
    expect(step.trim().endsWith("END-ISO-10303-21;")).toBe(true);

    // Every #n reference must point at a defined entity (ids are 1..max).
    const defined = new Set(
      [...step.matchAll(/^#(\d+)=/gm)].map((m) => Number(m[1])),
    );
    const referenced = [...step.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
    for (const ref of referenced) expect(defined.has(ref)).toBe(true);

    // Prism = 2 caps + 4 walls, plus the mounting hole's two half-cylinders.
    expect([...step.matchAll(/ADVANCED_FACE/g)].length).toBe(8);
    expect([...step.matchAll(/CYLINDRICAL_SURFACE/g)].length).toBe(2);
    expect([...step.matchAll(/CIRCLE\(/g)].length).toBe(4);
    // Caps and walls share edges: 12 prism edges + 4 arcs + 2 hole verticals.
    expect([...step.matchAll(/EDGE_CURVE/g)].length).toBe(18);
  });

  it("puts the origin at the board's centre and mid-plane by default", () => {
    const step = exportStep(rectBoard());
    const pts = [...step.matchAll(/CARTESIAN_POINT\('',\(([-\d.]+),([-\d.]+),([-\d.]+)\)\)/g)].map((m) => [
      Number(m[1]),
      Number(m[2]),
      Number(m[3]),
    ]);
    expect(pts.length).toBeGreaterThan(8);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const zs = pts.map((p) => p[2]);
    // The 30×20×1.6 board spans -15..15, -10..10 and -0.8..0.8 (plus the
    // writer's own (0,0,0) world origin, which sits inside those ranges).
    expect(Math.min(...xs)).toBe(-15);
    expect(Math.max(...xs)).toBe(15);
    expect(Math.min(...ys)).toBe(-10);
    expect(Math.max(...ys)).toBe(10);
    expect(Math.min(...zs)).toBe(-0.8);
    expect(Math.max(...zs)).toBe(0.8);
    // The mounting hole at (5,5) lands at (-10,-5): its cylinder axis point.
    expect(step).toContain("CARTESIAN_POINT('',(-10.,-5.,");
  });

  it("keeps raw board coordinates with origin: corner", () => {
    const step = exportStep(rectBoard(), { origin: "corner" });
    const pts = [...step.matchAll(/CARTESIAN_POINT\('',\(([-\d.]+),([-\d.]+),([-\d.]+)\)\)/g)].map((m) => [
      Number(m[1]),
      Number(m[2]),
      Number(m[3]),
    ]);
    expect(Math.min(...pts.map((p) => p[0]))).toBe(0);
    expect(Math.max(...pts.map((p) => p[0]))).toBe(30);
    expect(Math.max(...pts.map((p) => p[2]))).toBe(1.6);
    expect(step).toContain("CARTESIAN_POINT('',(5.,5.,");
  });

  it("handles a board without an outline by emitting no solids", () => {
    const step = exportStep(newBoard("empty", 2));
    expect(step).toContain("SHAPE_REPRESENTATION");
    expect(step).not.toContain("MANIFOLD_SOLID_BREP");
  });
});

describe("exportStepDetail", () => {
  it("emits copper, silk, and mesh solids with presentation colors", () => {
    const board = rectBoard();
    board.tracks.push({
      id: "t1",
      net: "N1",
      layer: "F.Cu",
      width: 0.25,
      seg: { type: "line", start: { x: 2, y: 2 }, end: { x: 20, y: 2 } },
    });
    board.silkLines.push({
      id: "s1",
      layer: "F.Silk",
      start: { x: 2, y: 18 },
      end: { x: 20, y: 18 },
      width: 0.15,
    });
    board.silk.push({
      id: "st1",
      layer: "F.Silk",
      at: { x: 15, y: 10 },
      text: "HELLO",
      height: 1,
      rotation: 0,
    });
    board.components.push({
      refdes: "U9",
      lcsc: "C0",
      footprint: {
        name: "test-fp",
        lcsc: "C0",
        pads: [
          {
            number: "1",
            shape: "rect",
            at: { x: 0, y: 0 },
            rotation: 0,
            size: { w: 1, h: 1 },
            layer: "top",
          },
        ],
        silk: [],
        courtyard: [],
      },
      at: { x: 10, y: 10 },
      rotation: 0,
      side: "top",
      fields: {},
    });

    // One fake world-placed mesh group standing in for a component model.
    const models = new Map<string, MeshGroup[]>([
      [
        "U9",
        [
          {
            color: [0.1, 0.2, 0.3],
            tris: [
              [
                { x: 1, y: 1, z: 1.6 },
                { x: 2, y: 1, z: 1.6 },
                { x: 1, y: 2, z: 2.6 },
              ],
            ],
          },
        ],
      ],
    ]);

    const step = exportStepDetail(board, models);
    expect(step).toContain("MANIFOLD_SOLID_BREP('steptest'");
    expect(step).toContain("MANIFOLD_SOLID_BREP('F.Cu'"); // track copper
    expect(step).toContain("MANIFOLD_SOLID_BREP('F.Silk'"); // stroked silk (line + text)
    expect(step).toContain("MANIFOLD_SOLID_BREP('U9'"); // the mesh solid
    expect(step).toContain("COLOUR_RGB");
    expect(step).toContain("STYLED_ITEM");
    expect(step).toContain(
      "MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION",
    );

    // Reference integrity: every #n reference must point at a defined entity.
    const defined = new Set(
      [...step.matchAll(/^#(\d+)=/gm)].map((m) => Number(m[1])),
    );
    const referenced = [...step.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
    for (const ref of referenced) expect(defined.has(ref)).toBe(true);
  });
});
