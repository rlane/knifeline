# Knifeline

**Knifeline** is a browser-based woodworking CAD tool for dimensional lumber and plywood sheet goods. Sketch 2D parametric elevations and joinery layouts, define cuts in a concise textual DSL, assemble parts in 3D, and generate optimized 1D board & 2D plywood sheet layouts and printable shop PDF plans — all client-side with zero backend.

**Try it live:** [https://rlane.github.io/knifeline/](https://rlane.github.io/knifeline/)

## Features

- **2D Parametric Drawing Mode (`W`)**
  - Infinite zoomable world-inch SVG grid with cursor-centered scroll zoom, smooth pan, `Home (0)` fit view, session camera persistence across workspace mode switches, adaptive grid step readout, automatic point & snap-to-line snapping (with auto `Point on Line` constraint creation), and configurable Grid Snap (`1/16"`–`1"`).
  - Sketch with **`Select (V)`** (live constrained dragging of geometry and draggable constraint/measurement badges, plus `Delete`/`Backspace` to remove selected entities or constraints), **`Point (P)`**, **`Line (S)`** (segments tagged `S1`, `S2`, … distinct from exported `L1`/`A1` variables; polyline chaining with live length/angle preview; `Enter` or double-click ends the chain while staying in `Line`, `Esc` exits to `Select`), **`Circle (C)`**, **`Rectangle (R)`** (4-line parametric rectangle with auto H/V constraints), **`Text (T)`**, **`Pocket [U]`** (click any closed interior region to tag partial depth in inches or bound to a named Drawing variable, or `Through` full-thickness cutout — rendered with diagonal hatching and `↓ depth` pills), and **`Construction (Q)`** dashed geometry in a single clean, uniformly styled bottom dock.
  - Pure-TypeScript component-isolated, minimal-deviation Levenberg-Marquardt constraint solver supporting **16 constraint kinds** exposed through Onshape-style click-to-place **`Dimension [D]`** (driving, with live cursor preview, `Tab` Angle ↔ Distance toggle on 2 lines, `R` Diameter ↔ Radius toggle on circles, and immediate inline value entry), click-to-place non-driving cyan **`Measure [M]`**, and a streamlined **9-tool pure geometric `Constraint [K]` submode** (`Parallel [P]`, `Perp [T]`, `Horiz [H]`, `Vert [V]`, `Collinear [I]`, unified **`Coincident [C]`** for 2 pts / pt+line / pt+circle, **`Midpoint [O]`** for pt+line, `Equal [E]`, `Fix [F]`; `Esc` / `Space` to exit). Entering `Constraint [K]` clears any active selection for fresh command-first picking; geometric canvas badges render crisp **symbol-only SVG icons** (non-pickable during drawing/picking), alongside segment-oriented angle arcs, inline Imperial fraction & decimal readouts, conflict detection, bidirectional sidebar ↔ canvas hover highlighting, sidebar **Variable Name** linking into Cut Editor (shown as monospace badges in the sidebar and on canvas callouts like `L1: 37 9/16"`), and **`?`** shortcuts help.
  - One-click parametric **`Export (X)`** shape-to-Cut-DSL picker: hover and click inside any closed shape — supporting **convex polygons, axis-aligned orthogonal concave notches/L-shapes, interior rectangular through-holes/slots, and `Pocket [U]` depth-tagged dados/grooves/pockets** — with **`2x (1 1/2")` / `1x (3/4")` / `Plywood`** (`1/4"`, `1/2"`, `3/4"`, `23/32"`, or custom thickness, auto-selected for panels wider than `11 1/4"` up to `48" × 96"`) stock thickness selection and **`Flat` / `On Edge (Side Profile)`** orientation toggle (automatically emitting `dado`, `groove`, `cutout`, and `roll` commands for side-elevation half-laps or slots with zero depth tags), auto-anchored live-linked **`L1`/`A1`** Drawing variables, part-name validation, and clear **Unsupported Shape** error explanations for non-orthogonal angled concave features, curved circles, or oversized geometry.

- **Textual Cut DSL & Live 3D Preview (`E`)**
  - Nine composable commands: `stock`, `select`, `trim`, `crosscut`, `rip`, `roll` (90° increments for 4-sided pyramid caps, on-edge miters, bridle forks, and resawing thickness), plus full joinery operations **`dado`** (`<pos> width <w> depth <d> [from left|right] [miter <deg>]` for shelf dados, end rabbets, and angled half-laps), **`groove`** (`<pos> width <w> depth <d> [from back|front]` for rear panel grooves and edge rabbets), and **`cutout`** (`x <x> [from left|right] z <z> [from back|front] size <dx> <dz> [depth <d>]` for through/stopped notches, corner cutouts, bridle fork slots, and mortises), alongside top-to-bottom **variables (`<name> = <expr>`), unit-safe arithmetic expressions** (`+`, `-`, `*`, `/`, `(...)`, unary `+/-`), and a clickable **Drawing Variables** bar exposing live named Drawing dimensions (`L1`, `A1`, custom names) directly above the editor.
  - Built-in US S4S nominal lumber presets (`1x2`–`6x6`), custom `T x W` stock, and **exact-thickness plywood sheet goods** (`stock plywood <thickness> [<W>x<L>]`, e.g., `stock plywood 3/4"` defaulting to `4'×8'`, `stock plywood 1/4" 2'x4'`, `stock plywood 23/32"` — rendered with a distinct warm pale **Baltic birch 3D finish** across Cut Editor, Assembly, and PDF), imperial fractional measurements (`8'`, `3 1/2"`, `1/8"`), and configurable saw kerf.
  - Remainder-stays-active cut chaining with optional `as <name>[, <remainder>]` result naming, `_` / `_prefix` discard bindings, compound miters/bevels, and negative-offset `trim` cuts for corner chamfers and dog-ears.
  - Exact **convex-cell CSG geometry** (convex half-space splitting plus non-convex convex-cell volume subtraction with interior-face culling) with cursor-synced 3D cut planes and instant live updates across all assembly instances.
  - **17-Rule Plywood-Aware Cut Editor Safety, Tool-Capacity, Structural & Best-Practice Linter**: live non-blocking warnings and tips rendered in CodeMirror via `lintGutter()` gutter markers, wavy amber / dotted cyan underlines, rich hover tooltips with **Fix** suggestions, and a collapsible bottom **Warnings** bar (`Show`/`Hide`, click-to-jump, project-wide **`Mute` / `Reset`** saved in `.knifeline.json` `settings.mutedLintRules`, and per-line **`# knifeline-ignore [code...]`** comment suppression), with customizable browser-persisted shop tool limits and per-project saw blade kerf in the top-right **Preferences** gear dialog.
  - Clean **Resulting Parts** tray showing kept named parts (while muted offcuts stay inspectable in the 3D stock viewport) and automatic session camera restoration across workspace switches.

- **3D Assembly Workspace (`A`)**
  - Command-first manipulation with a sleek dark CAD dock converged with Drawing mode (`Move [G]` with `XZ` drag, `Shift`-drag vertical `Y`, `Ctrl`-drag camera screen plane; `Rotate [R]`; grid and angle snap).
  - Minimal-dimension two-click **`Parallel [P]`** (nearest parallel alignment with 1-click `Flip 180°`), **`Mate [M]`** (face-to-face and zero-rotation `Shift+Click` edge-to-edge), and **`Flush [F]`** alignments in Normal Mode — respecting already-locked normals (1-DOF rotation), clean 180° flips, and single-axis angled turns — plus opt-in **Permanent Assembly Constraints** via Vim-style **`Constraint [K]`** submode (`K` + `P`/`M`/`F`/`I`, `Esc`/`Space` to cancel) including **`Fix [I]`** part anchors (also toggleable via the Inspector **`Fix Position` / `Fixed`** button; anchors parts during constraint replay while still allowing manual repositioning that carries dependent constrained parts along) that automatically replay whenever Drawing variables, Cut Script lengths/angles, or anchor parts change — managed in the left sidebar **`CONSTRAINTS`** list with live `Solved`/`Broken`/`Conflict` status, reorder (`↑`/`↓`), direction swap (`⇄`), delete (`×`), and 3D hover highlighting (amber moving face/edge ↔ cyan anchor face/edge, emerald shell for `Fix`), alongside zero-rotation **`Auto-Mate`** snapping in Move mode and automatic session camera/projection restoration across workspace switches.
  - **Per-Instance Face Painting & Wood Stains (`Paint [C]`):** Click faces across any assembly instance to apply solid opaque paint (`0%` translucency) or semi-transparent wood stains/washes (`1%–99%`) blended directly over the underlying pine lumber or Baltic birch plywood wood grain (zero alpha-sorting artifacts), automatically grouping coplanar sub-faces on dadoed/grooved boards into one seamless painted surface while leaving other instances untouched. The floating **Face Paint** panel provides a `#rrggbb` color picker, live **Translucency** slider (`Solid Paint` / `Wood Stain` / `Light Wash` / `Bare`), **`Bare Wood`** clear mode, a dynamic **Project Colors** row for 1-click reuse of any `(color, translucency)` finish already in the project, and classic paint & stain presets — staying active for continuous multi-face painting (including via the Right-Click Picking Menu and `Y`/`Shift+Y` hiding), exiting cleanly on `Enter`/`Esc`/`Space`/`C`, persisting in `.knifeline.json` (with undo/redo & `Ctrl+D` duplication), and rendering accurately in PDF assembly views.
  - **Onshape-Style Temporary Part Hiding (`Y` / `Shift+Y`)**: press **`Y`** over any part in Assembly View to fade it temporarily to a **10% opacity translucent click-through ghost** and immediately re-raycast underneath (tap `Y` again without moving the mouse to peel away overlapping boards), **`Shift+Y`** to restore hidden parts in reverse order (LIFO) — working seamlessly across idle, active tools, and `K` constraint submode without cancelling the active command — with a compact **`Hidden N`** click-to-show-all chip that appears only while parts are hidden (session-only; never alters constraints, Assembly Health, Overall Dimensions, or exports).
  - **Right-Click Face & Edge Picking Menu** (`Right-Click` for overlapping/occluded faces, `Shift+Right-Click` for crease edges; right-drag still orbits smoothly): opens an offset dark CAD picker that never obscures the cursor, renders a live x-ray 3D face highlight with a camera-scaled amber-gold **outward-normal orientation arrow** (or thick x-ray edge preview) on hover, dispatches directly into the active alignment/measure/normal/fix/select tool on left-click, and dismisses cleanly on right-clicking the menu or pressing `Escape`.
  - Live 3D **Overall Dimensions overlay (`Dims [B]`)** with projected `L` / `W` / `H` bounding-box pills and a compact top-right `L × W × H` HUD readout, exact 3D **`Measure [D]`** face-to-face distance and angle readout, display-only **`Explode [X]`** view for picking hidden faces/edges, **`Persp | Ortho`** toggle with smooth `300ms` **`Home (0)`** / **`Top (1)`** / **`Front (2)`** / **`Right (3)`** / **`Normal (N)`** (look straight at any face) camera transitions, quick **`?`** keyboard-shortcuts help overlay (in Drawing, Cut Editor, and Assembly), an always-on **cell-level SAT red crosshatched interference overlay** that accurately recognizes interlocking dados, half-laps, notches, and bridle joints with zero false positives, and live fastener-agnostic **Assembly Health Checks (`Health [H]`)** with a compact top-right status pill (`Health ✓` emerald / amber / red), a 3-bucket floating diagnostics popover (**Interference**, **Geometry & Stability**, and collapsed-by-default **Joinery & Craft Tips** covering floating parts, wedge/narrow gaps, blocked/unused joinery channels, static CoM tip-over & compact overhang, rocking/tilted feet, long spans, cross-grain cantilevers, mid-span beam notching, racking frames, diagonal brace angles, end-grain butts, shear-only load paths, and cross-grain movement), interactive **on-hover 3D diagnostic overlays**, and **click-to-select** part focusing.

- **1D Lumber & 2D Plywood Sheet Cut List & Shop PDF Export (`L`)**
  - Groups dimensional lumber pieces from the same `stock` sequence into indivisible Stock Units that preserve shared angled cuts, packing onto standard 8' boards (stepping up to 10'–16' only when needed) with kerf-aware accounting, alongside an assembled **Overall (`L × W × H`)** summary badge.
  - Packs `stock plywood` parts onto `4'×8'`, `2'×4'`, `5'×5'`, or custom sheets via a **2D kerf-aware guillotine sheet optimizer** with an **`Allow 90° sheet rotation`** toggle (`settings.allowSheetRotation`, grain-locked by default), rendering proportional top-down 2D birch sheet diagrams with actual part polygons, dashed joinery overlays, rip/crosscut guillotine cut lines, waste hatching, and ordered **Sheet Breakdown Steps** checklists.
  - True top-down cut-shape board diagrams with inner bevel creases, **dashed joinery overlays** (dados, grooves, rabbets, angled half-laps, and through/partial cutouts), waste tracking, and interactive lumber & sheet-goods BOM / Parts Schedule.
  - Multi-page printable **PDF shop plans** featuring 4-view assembly drawings (with warm pine lumber, pale birch plywood, and per-face painted/stained finishes) and axis-labeled `L:` / `W:` / `H:` orthographic dimension annotations, lumber & sheet-goods BOM, Parts Schedule, vector 1D board layouts & **2D plywood sheet layouts** with dashed joinery overlays, and **detailed self-contained per-cut & sheet-breakdown shop checklists** with checkboxes (explicit `Roll 90°` steps plus complete `End rabbet`, `Dado`, `Groove`, `Edge rabbet`, and `Cutout` dimensions, offsets, faces, and depths).

- **Project Gallery & Local-First `.knifeline.json` Persistence**
  - One-click top-bar **`Gallery`** modal featuring **7 complete beginner-safe showcase projects** across Drawing, Cut Editor, 3D Assembly & Cut List: **Stackable Sawhorse** (`30"` tall `2x4` I-beam with parallel `15°` beveled legs and 4 symmetric opposite-mitered gussets on 3 boards), **Parametric Shop Table** (`48" × 24" × 34"` laminated jack-stud `2x4` corner legs, `3/4"` birch plywood tabletop & lower shelf with `2"` overhang and center cross-braces — 100% straight 90° cuts), **Z-Brace Barn Gate** (`36" × 42"` portrait half-lap `2x4` gate with 6 vertical `1x6` front pickets & solver-computed `L1`/`A1 = 35.23°` compression brace), **Splayed Step Stool** (`18" × 10" × 10 1/2"` non-tipping `19.2" × 10"` stance with 10° splayed `2x4` legs, inside-lapped stretchers, upper cleats & ripped `2x6` treads), **Dado & Rabbet Bookshelf** (`24" × 9 1/4" × 36"` `1x10` casework with textbook `1/4"` 1/3-depth dados & top rabbet, ripped `8 5/8"` shelves, recessed `1/4"` `2'×4'` birch plywood back panel & `1x3` toe kick), **Half-Lap Workbench Frame** (`47 1/2" × 23 1/2" × 31 3/4"` stiff on-edge upper & lower `2x4` frames housed in 2-sided corner-notched `4x4` legs with On-Edge exportable Drawing), and **Bridle-Joint Wall Frame** (`24" × 30"` S4S `2x2` thirds-rule corner bridle joints & centered through mortise-and-tenon stretcher).
  - Human-readable `.knifeline.json` project files saved directly to disk via Chrome's File System Access API (`Ctrl+S` in-place save), with automatic upload/download fallback in other browsers or plain HTTP origins.
  - Continuous hybrid autosave keeps drafts safely in browser storage (with instant reload restoration and zero flash of the demo project) and debounces direct-to-disk autosaves whenever a `.knifeline.json` file is open.
  - Remembers the last opened/saved file handle in IndexedDB so returning sessions automatically reopen your previous project (or offer a one-click **`Reconnect <file>`** pill when Chrome asks to re-grant file permission).

## Cut DSL Quick Examples

### Sawhorse

```text
# Sawhorse top beam, legs, and braces from 2x4 stock
stock 2x4 8'
trim left 1/4"
crosscut 32" miter 15 as leg
crosscut 36" as top_beam
crosscut 14" as brace

# Angle the opposite end of the leg parallel to the first cut
select leg
trim left 0" miter 15

# Gussets from 1x6 stock
stock 1x6 4'
crosscut 10" miter 45 as gusset
select gusset
trim left 0" miter -45
```

### 4x4 Pyramid Post Cap (with `roll` & negative-offset `trim`)

```text
stock 4x4 4'
crosscut 12" as post
select post
trim left -1 3/4" miter 45
roll
trim left -1 3/4" miter 45
roll
trim left -1 3/4" miter 45
roll
trim left -1 3/4" miter 45
```

### Parametric Table Apron (with Variables & Arithmetic)

```text
table_w = 48"
leg_w = 3 1/2"
apron_len = table_w - 2 * leg_w
cut_ang = 30 / 2
stock 2x4 (table_w + 4')
crosscut apron_len miter cut_ang as apron
```

### Bookshelf Upright & Bridle Fork (with `dado`, `groove`, `cutout`, & `roll`)

```text
# 1x10 upright with textbook 1/4" (1/3-depth) end rabbet, shelf dados & rear back-panel groove
stock 1x10 8'
crosscut 36" as upright
select upright
dado 2 1/2" width 3/4" depth 1/4"
dado 13 3/8" width 3/4" depth 1/4"
dado 24 1/4" width 3/4" depth 1/4"
dado 0" width 3/4" depth 1/4" from right
groove 3/8" width 1/4" depth 1/4" from back

# Bookshelf rear back panel from a 2'x4' birch plywood project panel
stock plywood 1/4" 2'x4'
rip 23" as _back_strip
select _back_strip
crosscut 33" as back_panel

# S4S 2x2 stile with rolled thirds-rule 1/2" bridle fork slots & centered through-mortise
stock 2x2 8'
crosscut 30" as stile
select stile
roll 90
cutout x 0" z 1/2" size 1 1/2" 1/2"
cutout x 14 1/4" z 1/2" size 1 1/2" 1/2"
cutout x 0" from right z 1/2" size 1 1/2" 1/2"
roll -90
```

## UI Mockups & Architecture

See [docs/design-doc.md](docs/design-doc.md) for the full technical design specification, Cut DSL reference, geometry math, and cut-list optimization details.

| Cut Editor | 3D Assembly | Cut List & PDF Preview |
| :---: | :---: | :---: |
| [![Cut Editor](docs/mockups/01-cut-editor.jpg)](docs/mockups/01-cut-editor.jpg) | [![3D Assembly](docs/mockups/02-assembly-view.jpg)](docs/mockups/02-assembly-view.jpg) | [![Cut List & PDF Preview](docs/mockups/03-cutlist-pdf-preview.jpg)](docs/mockups/03-cutlist-pdf-preview.jpg) |

## Quick Start

### Local Development

Requires Node.js 22+.

```bash
npm install
npm run dev
```

### Tests & Typechecking

```bash
npm run typecheck   # TypeScript type check (tsc --noEmit)
npm test            # Vitest unit & headless pipeline tests
npm run test:e2e    # Playwright Chromium + WebGL E2E suite
npm run build       # Production typecheck + Vite bundle
```

### GitHub Pages Deployment

The repository includes [`.github/workflows/pages.yml`](.github/workflows/pages.yml), which typechecks, runs unit tests, builds with `VITE_BASE_PATH=/knifeline/`, and publishes `dist/` to GitHub Pages on pushes to `master`/`main` (or manual `workflow_dispatch`). In the GitHub repository settings, enable **Settings → Pages → Build and deployment → Source: GitHub Actions**.

### Docker Self-Hosting

Knifeline builds into a lightweight multi-stage Nginx container listening on port `8000` (mapped to `8080` by default via `docker-compose.yml`):

```bash
docker compose up --build
```

Then open `http://localhost:8080` (override the host port with `KNIFELINE_PORT=9090 docker compose up --build`).

> **Note on Chrome File System Access API:** Chrome enables direct in-place disk saving (`showOpenFilePicker` / `showSaveFilePicker`) on `http://localhost` and `https://` origins. When self-hosting on another machine or LAN address, serve Knifeline behind HTTPS (e.g., a TLS reverse proxy) to use direct disk saving; over plain HTTP, Knifeline automatically falls back to standard file upload and JSON download.

## License

Apache License 2.0 — see [LICENSE](LICENSE).
