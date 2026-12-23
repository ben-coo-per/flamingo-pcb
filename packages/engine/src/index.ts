// Re-export types
export type {
  LayerId,
  Point,
  PathSeg,
  Pad,
  SilkItem,
  Footprint,
  FootprintHole,
  SymbolPin,
  PinType,
  ComponentInst,
  Net,
  NetClass,
  Track,
  Via,
  Zone,
  Keepout,
  MountingHole,
  SilkText,
  Dimension,
  SilkLine,
  Board,
} from './types.js';

// Re-export board functions
export { newBoard, serializeBoard, parseBoard } from './board.js';

// Re-export layer functions
export { copperLayersOf, isCopper, padCopperLayers } from './layers.js';

// Re-export geometry functions
export {
  rotate,
  add,
  dist,
  segSegDistance,
  pointSegDistance,
  padWorld,
  padOutline,
  outlineToPolygon,
  bboxOf,
  boardBBox,
  polyIntersects,
  pointInPolygon,
  polyPolyDistance,
  polyGroupDistance,
  polyGroupIntersects,
  expandTrack,
  componentTransformPoints,
  componentTransformRotation,
  isSlot,
  holeSlotCenterline,
  footprintHoles,
  allHoles,
  capsulePolygon,
  tessellateSeg,
  tessellateCircle,
} from './geometry.js';
export type { PolyGroup } from './geometry.js';

// Re-export component silk label placement (single source of truth for the
// refdes label anchor used by the SVG/canvas renderers, gerber legend, DRC)
export {
  componentBodyBBox,
  componentLabelPlacement,
  componentLabelRect,
  COMPONENT_LABEL_HEIGHT_MM,
  COMPONENT_LABEL_GAP_MM,
  COMPONENT_LABEL_CHAR_ADVANCE,
} from './labels.js';
export type { ComponentLabelPlacement, ComponentLabelPosition } from './labels.js';

// Re-export built-in footprints (no LCSC number)
export type { BuiltinFootprintSpec, BuiltinPart } from './builtin.js';
export {
  builtinFootprint,
  isAssembled,
  TEST_POINT_DEFAULT_DIAMETER,
  TEST_POINT_TH_DEFAULT_DIAMETER,
  TEST_POINT_TH_DEFAULT_DRILL,
} from './builtin.js';

// Re-export ops
export type { Op, OpResult, OpError } from './ops.js';
export { applyOp } from './ops.js';

// Re-export connectivity
export type { RatLine, NetIsland, ConnectivityOptions } from './connectivity.js';
export { padAnchor, connectedGroups, netIslands, ratsnest, isFullyRouted, withPourFills, tracksAtPoint, tracksAtPad } from './connectivity.js';

// Re-export track widening
export type { WidenResult } from './widen.js';
export { widenTracks } from './widen.js';

// Re-export reroute (45° path primitives)
export { route45, rubberBandReshape, dragSegmentReshape } from './reroute.js';

// Re-export renderer
export type { RenderOpts, SplitLayers } from './render.js';
export {
  renderSVG,
  LAYER_COLORS,
  LABEL_PADS_LAYER,
  LABEL_NETS_LAYER,
  splitLabelLayers,
  labelFontMm,
  padLabelLayout,
  padNetMap,
  LABEL_FONT_MIN_MM,
  LABEL_FONT_MAX_MM,
} from './render.js';

// Re-export zone fill
export { fillZone, fillAllZones, bufferPolygon } from './zonefill.js';
export type { StitchOptions, StitchPlan } from './stitch.js';
export { planZoneStitching } from './stitch.js';
export type { Region } from './region.js';
export { pointInRegion, trackInRegion } from './region.js';

// Re-export DRC
export type { RuleSet } from './drc/rules.js';
export { RULESETS } from './drc/rules.js';
export type { DrcViolation, CopperItem } from './drc/types.js';
export type { DrcProgress } from './drc/drc.js';
export { runDRC, buildCopperItems, groupFillRings } from './drc/drc.js';

// Electrical checks: shared types, and component values as numbers.
export * from './checks/index.js';
export { parseValue, kindFromRefdes, formatSi } from './values.js';
export type { ParsedValue, ValueUnit, ValueKind } from './values.js';

// ERC: electrical rules on the netlist.
export * from './erc/index.js';

// Netlist-driven logic simulation with invariants.
export * from './logic/index.js';

// SPICE: netlist export from a board, and templates for recurring circuits.
export * from './spice/index.js';
