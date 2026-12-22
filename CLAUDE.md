# Flamingo — notes for Claude Code

Flamingo is prompt-first PCB CAD you drive over MCP. This file is for a future
Claude Code session working **in** this repo or **using** Flamingo to design a
board. See `README.md` for the human-facing overview and
`docs/superpowers/specs/2026-07-16-flamingo-design.md` for the full design spec.

## Running the server

```bash
npm install && npm run build
node packages/server/dist/cli.js serve board.flamingo   # prints "Flamingo v0.1.0 serving …"
```

- Serves the live UI at `http://localhost:4242`, streams board changes over
  `/ws`, and exposes the MCP endpoint at `/mcp`.
- `.mcp.json` (repo root) wires the `flamingo` MCP server to `/mcp` — its **43
  tools are available only while the server is running**. Start the server
  first, then use the tools.
- Port override: `FLAMINGO_PORT`. Autoroute timeout override:
  `FLAMINGO_ROUTE_TIMEOUT_MS` (default 300000).

## Design workflow (tool names)

`prompt → parts → place → connect → route → drc → export`

1. **Choose parts.** `parts_search` then `parts_get`. Always `parts_get` before
   wiring a part — it lists the real pad numbers you'll reference.
   `datasheet_get` downloads the part's datasheet PDF (global cache
   `~/.flamingo/datasheets/`, plus a copy into the board's `datasheets/` dir) —
   read it before stating any specs.
2. **Lay out.** `new_board` (2/4/6 layers) → `set_board_outline` (rect with
   `cornerRadius`, polygon, or raw path) → `place_component` / `move_component`.
   `place_builtin` adds parts with no LCSC number: solder jumpers (open, or
   bridged by a cuttable copper link) and test points (SMD pad, or
   through-hole with `test-point-th`). `set_do_not_place`
   (or `place_component dnp: true`) keeps a part's footprint but leaves it out
   of the BOM and CPL.
3. **Connect.** `connect_pins` (net + `REFDES.PAD` refs) builds nets.
   `create_net_class` + `assign_net_class` set track width / clearance / via
   sizes per net.
4. **Board features.** `add_zone` (copper pour), `add_mounting_hole`,
   `add_silk_text`, `add_keepout`. `remove_item` by id.
5. **Route.** `autoroute` (Freerouting; `passes`, optional `nets`).
   `complete_nets` joins loose pads to their net (native path router).
   `unroute` / `get_ratsnest` to iterate. See "Routing" below for what each
   one will and will not touch.
6. **Check.** `run_drc` returns violations as data (never a tool error).
   `run_erc` checks the circuit: power pins, floating inputs, decoupling,
   LED/diode polarity, ESP32-S3 straps, USB-C CC. Fix its errors before export;
   record a deliberate exception in `board.checkWaivers` with a reason.
7. **Export.** `export_fab` writes `gerbers.zip` + `bom.csv` + `cpl.csv` +
   `checks.json` (+ `board.render.svg`) for JLCPCB, gated on DRC and ERC.
   `flamingo check board.flamingo` runs the same checks headless.

`screenshot` renders a PNG whenever you want to see the board. `get_board_state`
/ `describe_connections` give text summaries. `undo` / `redo` walk the op log.

## Panels (several boards fabricated as one piece)

A **panel** is a `.plamingo` file next to the boards that places copies
("instances") of one or more board files on one fabrication panel. See "Panels
and order cost" in `README.md` for every tool and the matching `flamingo panel`
CLI commands. It is served in one of two ways:

- `flamingo serve combo.plamingo`: like a board file, on its own. The panel
  view is at `http://localhost:4242`, and `/mcp` has the 26 panel tools and
  **no board tools**. The file is created if it is missing.
- `flamingo serve board.flamingo --panel combo.plamingo`: the board's server
  with the panel added. All 69 tools at one `/mcp`; the panel view is at
  `/panel`. Use this when one session designs boards and panelizes them.

Two servers on one machine need two ports (`FLAMINGO_PORT`); `.mcp.json` points
at 4242.

`boards + quantities → quote_order → panel_apply_scenario → panel_check → export_panel_fab`

1. `panel_new`, then `panel_add_board` per board with `needed` (assembled
   boards that must be delivered) and optionally `niceToHave`.
2. `quote_order` ranks the ways to order them and itemizes every fee.
   `panel_apply_scenario id=...` loads a scenario's panel. Or build the panel
   by hand: `panel_add_instance`, then `panel_arrange`.
3. `panel_check` returns findings as data. Errors gate `export_panel_fab`
   (`waive: true` overrides).
4. `panel_screenshot` to look at it; `export_panel_fab` to write the fileset.

Conventions:

- **Instance ids** are `<board key><n>`: `S1`, `M3`. Merged BOM/CPL designators
  are `<instance>_<refdes>`: `S1_U2`. Positions are the bottom-left corner of
  the instance's bounding box, mm, y-up; rotations are 0/90/180/270.
- **Every amount marked `~` is an estimate.** Say so when you quote it. Fees
  and limits live in `packages/panel/config/*.json` with a source URL and a
  `verified` flag each; bare-board prices are always estimates.
- **Never call JLCPCB's quote or order endpoints**, and never place an order.
  The cost model works from the local fee table only.
- A panel refers to boards by path + content hash. After editing a board that
  is on a panel, `panel_check` reports it stale until `panel_refresh_boards`.
- Panel support is opt-in in `startServer({ panel: true })`; the CLI turns it
  on. `panelOnly: true` is the server of a panel file.
- The panel server polls its boards' file times, so a board saved by another
  server shows up as stale within about two seconds.

## Conventions

- **Units & axes:** millimetres, **y-up**. Rotations are degrees CCW.
- **Pin refs:** `REFDES.PAD`, e.g. `U1.14`, `R1.1`. Pad numbers are strings and
  come straight from the LCSC footprint (they can be names like `A6`, `B4A9`,
  not just `1..N`).
- **Net classes:** every net belongs to a class (default `default`:
  0.25mm track, 0.2mm clearance, 0.3/0.6mm via). Assign power/signal classes to
  override. Clearance for a pad/track pair is `max(rule floor, either net's
  class clearance)`.
- **DRC ruleset** is chosen by layer count (`jlcpcb-2l/4l/6l`, in
  `packages/engine/src/drc/rules.ts`); the 2-layer copper-clearance floor is
  0.127mm.
- **Component `value` is the bare value only** (`4.7k`, `100nF`, `SGM3732`) —
  it becomes the BOM Comment, and JLCPCB flags one LCSC part appearing under
  different Comments. Per-instance context ("I2C pull-up on SDA", "warm
  channel") goes in `role`, which never reaches the BOM. Enforced by the
  `bom-comment-conflict` DRC check.

## Stock check (part of DRC)

- `run_drc` and `export_fab` check **live JLCPCB assembly stock** (jlcpcb.com
  parts library — the stock that matters for JLC assembly; not LCSC retail and
  not the stale EasyEDA `stock` field) for every placed part with an LCSC id.
- `stock-out` (stock < quantity the board needs) is a **gating violation** —
  export refuses just like a geometry violation; `waiveDrc: true` waives it.
- `stock-low` (< 100 boards buildable) and `stock-unknown` (part not in the
  JLC library, or lookup failed) are **non-gating advisories** — printed in
  the report, never blocking, so network failures can't brick an export.
- Lookups are cached in memory for 10 min; `FLAMINGO_STOCK_CHECK=off`
  disables the check entirely.

## DRC, zones, and export (important)

- **DRC gates export.** `export_fab` fills all copper zones (`fillAllZones`) and
  runs the full ruleset on that *filled* board; it refuses to write files on any
  violation. Pass `waiveDrc: true` to override (waived violations are reported).
- **`run_drc` also checks the filled board.** Zones are filled on a working
  copy first (the live doc's stored zones and the undo log are untouched), so
  its report matches the export gate exactly -- no zone-outline noise. The
  browser overlay may still show stale markers if the UI last ran DRC before a
  fill; trust the tool report.

## parts_search caveat

Search is **keyword/relevance-ranked, not parametric.** An exact or near-exact
MPN (`0603WAF1002T5E`) or a specific LCSC id works far better than a parametric
query like `"10k 0603"`. Prefer known-good LCSC ids when you have them, and
always confirm stock + pads with `parts_get` before placing.

## Routing: what touches what

- **Locked copper.** Tracks and vias carry an optional `locked` flag. It is
  set on anything added with `add_track` / `add_via` (pass `locked: false` to
  opt out) and on tracks drawn in the UI; router output is unlocked.
  `set_locked` changes it per item id, per net or for the whole board.
  `unroute` keeps locked copper unless `includeLocked: true`.
- **`autoroute` touches only the nets it is given** (all nets when none are
  named): the first pass, the escape-width retry, the widen pass. Other nets'
  copper is an obstacle and nothing else. It never rips up or widens locked
  copper. A net that has locked copper is not sent to Freerouting; its missing
  connections are routed at class width by the path router. A net whose pour
  already joins every pad is not routed at all.
- **`rerouteOnly`** on `autoroute`: `{ nets }` redoes those nets; `{ region:
  { x0, y0, x1, y1 } }` rips up only the unlocked copper inside the rectangle
  and rejoins the nets it belonged to, leaving the rest of their copper where
  it is; both together limit the rectangle to those nets.
- **`complete_nets`** (`POST /api/complete`) never removes anything. For each
  net it joins the disconnected groups, shortest gap first, around all other
  copper, pads, holes, keepouts and the edge, on the `layers` given (default
  all), at `width` (default class width, narrowed at thin pads). It reports,
  for each net it could not finish, the reason and the nearest approach. Same
  board in, same copper out, whatever the thread count. It is a Rust binary
  (`packages/router`, `flamingo-router`: JSON on stdin, JSON on stdout);
  `npm run build` builds it with cargo, or with docker's `rust` image when
  there is no cargo. `FLAMINGO_ROUTER_BIN` points at a binary elsewhere.
- **Pours count as connections** everywhere a net is asked "are you routed?":
  `get_ratsnest`, `get_board_state`, the autoroute pipeline and `run_drc` all
  give the same answer (pours are filled on a working copy; a 100 mm 4-layer
  board takes about 2 s).
- **Stitching vias** are checked against other nets' copper on every layer
  they pass through, via keepouts and drilled holes, not only the two pours.
- **A failed autoroute changes nothing.** The pipeline works on a copy and
  commits once (one undo step). If Freerouting hits the timeout (`timeoutMs`
  per call, else `FLAMINGO_ROUTE_TIMEOUT_MS`) the call fails with the pass it
  reached and how many connections were left; raise the timeout or lower
  `passes`. Reaching the pass limit with nets still split is not an error:
  they are in the reply as unrouted.
- **Repeatable builds.** Item ids are derived from the item's content, so the
  same ops give the same file. Freerouting (2.6.0) gives the same routes for
  the same DSN; its run time varies with CPU load, its result does not. It
  runs on one thread by default (`threads` per call, `FLAMINGO_ROUTE_THREADS`).

## Freerouting requirements

`autoroute` needs a **Java runtime** on `PATH`/`JAVA_HOME` (`brew install
openjdk` on macOS). `freerouting.jar` is auto-downloaded to
`~/.flamingo/freerouting.jar` on first use. Routing a real board can take a
minute or more — be patient and don't assume a hang.

## Caches

- Part footprints/info: `~/.flamingo/parts/` (EasyEDA API responses).
- `freerouting.jar`: `~/.flamingo/freerouting.jar`.

## Build & test

```bash
npm run build   # tsc per package + vite build for the ui
npm test        # vitest run across all packages
npx tsx packages/server/scripts/e2e-esp32.ts   # real end-to-end pipeline check
npx tsx packages/server/scripts/e2e-panel.ts   # panel pipeline: two boards, 1 + 5, quote, export
npx tsx packages/server/scripts/verify-panel-ui.ts   # panel view in headless Chromium
```

The E2E script drives only the public MCP tools against a real server with live
parts and real Freerouting, then validates the exported Gerbers with tracespace
and checks the BOM/CPL — it must exit 0.
