# Knifeline

**Knifeline** is a browser-based woodworking CAD tool for dimensional lumber. Sketch 2D parametric elevations and joinery layouts, define cuts in a concise textual DSL, assemble parts in 3D, and generate optimized 1D board layouts and printable shop PDF plans — all client-side with zero backend.

**Try it live:** [https://rlane.github.io/knifeline/](https://rlane.github.io/knifeline/)

## Features

- **2D Parametric Drawing Mode (`W`)**
  - Infinite zoomable world-inch SVG grid with cursor-centered scroll zoom, smooth pan, `Home (0)` fit view, adaptive grid step readout, automatic point & snap-to-line snapping (with auto `Point on Line` constraint creation), and configurable Grid Snap (`1/16"`–`1"`).
  - Sketch with **`Select (V)`** (live constrained dragging of geometry and draggable constraint/measurement badges), **`Point (P)`**, **`Line (S)`** (polyline chaining with live length/angle preview; `Enter` or double-click ends the chain while staying in `Line`, `Esc` exits to `Select`), **`Circle (C)`**, **`Rectangle (R)`** (4-line parametric rectangle with auto H/V constraints), **`Text (T)`**, and **`Construction (Q)`** dashed geometry in a single clean, uniformly styled bottom dock.
  - Pure-TypeScript Levenberg-Marquardt constraint solver supporting **16 constraint kinds** exposed through Onshape-style click-to-place **`Dimension [D]`** (driving, with live cursor preview, `Tab` Angle ↔ Distance toggle on 2 lines, `R` Diameter ↔ Radius toggle on circles, and immediate inline value editing), click-to-place non-driving cyan **`Measure [M]`**, and a streamlined **9-tool pure geometric `Constraint [K]` submode** (`Parallel [P]`, `Perp [T]`, `Horiz [H]`, `Vert [V]`, `Collinear [I]`, unified **`Coincident [C]`** for 2 pts / pt+line / pt+circle, **`Midpoint [O]`** for pt+line, `Equal [E]`, `Fix [F]`; `Esc` / `Space` to exit). Entering `Constraint [K]` clears any active selection for fresh command-first picking; geometric canvas badges render crisp **symbol-only SVG icons** (non-pickable during drawing/picking), alongside segment-oriented angle arcs, inline Imperial fraction & decimal readouts, conflict detection, bidirectional sidebar ↔ canvas hover highlighting, sidebar **Variable Name** linking into Cut Editor (shown as monospace badges in the sidebar and on canvas callouts like `L1: 37 9/16"`), and **`?`** shortcuts help.
  - One-click parametric **`Export (X)`** shape-to-Cut-DSL picker: hover and click inside any closed convex shape to automatically select the smallest fitting `2x2`–`2x12` stock, anchor live-linked **`L1`/`A1`** Drawing variables, preview created variables and synthesized parametric Cut DSL (`stock`, `rip`, `trim`, `crosscut`) with part-name validation in the Export modal, append directly into Cut Editor so Drawing edits live-propagate to 3D Assembly & Cut List, or inspect clear **Unsupported Shape** error explanations for concave/slotted, holed, curved, or oversized geometry.

- **Textual Cut DSL & Live 3D Preview (`E`)**
  - Six composable commands: `stock`, `select`, `trim`, `crosscut`, `rip`, and `roll` (90° increments for 4-sided pyramid caps, on-edge miters, and resawing thickness), plus top-to-bottom **variables (`<name> = <expr>`), unit-safe arithmetic expressions** (`+`, `-`, `*`, `/`, `(...)`, unary `+/-`), and a clickable **Drawing Variables** bar exposing live named Drawing dimensions (`L1`, `A1`, custom names) directly above the editor.
  - Built-in US S4S nominal lumber presets (`1x2`–`6x6`) plus custom `T x W` stock, imperial fractional measurements (`8'`, `3 1/2"`, `1/8"`), and configurable saw kerf.
  - Remainder-stays-active cut chaining with optional `as <name>[, <remainder>]` result naming, `_` / `_prefix` discard bindings, compound miters/bevels, and negative-offset `trim` cuts for corner chamfers and dog-ears.
  - Exact convex half-space splitting with cursor-synced 3D cut planes and instant live updates across all assembly instances.

- **3D Assembly Workspace (`A`)**
  - Command-first manipulation with a sleek dark CAD dock converged with Drawing mode (`Move [G]` with `XZ` drag, `Shift`-drag vertical `Y`, `Ctrl`-drag camera screen plane; `Rotate [R]`; grid and angle snap).
  - Single-shot two-click **`Parallel [P]`**, **`Mate [M]`** (face-to-face and zero-rotation `Shift+Click` edge-to-edge), and **`Flush [F]`** alignments in Normal Mode, plus opt-in **Permanent Assembly Constraints** via Vim-style **`Constraint [K]`** submode (`K` + `P`/`M`/`F`, `Esc`/`Space` to cancel) that automatically replay whenever Drawing variables, Cut Script lengths/angles, or anchor parts change — managed in the left sidebar **`CONSTRAINTS`** list with live `Solved`/`Broken`/`Conflict` status, reorder (`↑`/`↓`), direction swap (`⇄`), delete (`×`), and 3D hover highlighting (amber moving face/edge ↔ cyan anchor face/edge), alongside zero-rotation **`Auto-Mate`** snapping in Move mode.
  - Live 3D **Overall Dimensions overlay (`Dims [B]`)** with projected `L` / `W` / `H` bounding-box pills and a compact top-right `L × W × H` HUD readout, exact 3D **`Measure [D]`** face-to-face distance and angle readout, display-only **`Explode [X]`** view for picking hidden faces/edges, **`Persp | Ortho`** toggle with smooth `300ms` **`Home (0)`** / **`Top (1)`** / **`Front (2)`** / **`Right (3)`** / **`Normal (N)`** (look straight at any face) camera transitions, quick **`?`** keyboard-shortcuts help overlay (in Drawing, Cut Editor, and Assembly), and an always-on **red crosshatched interference overlay** highlighting physical overlaps.

- **Stock-Grouped 1D Cut List & Shop PDF Export (`L`)**
  - Groups pieces from the same `stock` sequence into indivisible Stock Units that preserve shared angled cuts, packing onto standard 8' boards (stepping up to 10'–16' only when needed) with kerf-aware accounting, alongside an assembled **Overall (`L × W × H`)** summary badge.
  - True top-down cut-shape board diagrams (with inner bevel creases and waste tracking) and interactive BOM / Parts Schedule.
  - Multi-page printable **PDF shop plans** featuring 4-view assembly drawings with axis-labeled `L:` / `W:` / `H:` orthographic dimension annotations, BOM, Parts Schedule, vector board layouts, and per-cut shop checklists with checkboxes (including explicit `Roll 90°` steps).

- **Project Gallery & Local-First `.knifeline.json` Persistence**
  - One-click top-bar **`Gallery`** modal featuring **4 complete showcase projects** across Drawing, Cut Editor, 3D Assembly & Cut List: **Stackable I-Beam Sawhorse**, **Parametric Shop Table** (`48" × 24" × 30"` with front/side Drawing elevations & live variables), **Z-Brace Barn Gate** (`32" × 20"` opening with solver-computed `L1`/`A1` diagonal brace), and **Splayed Step Stool** (`18" × 12"`, 10° splay showcasing `Midpoint`, `Collinear`, `Coincident`, rip & dog-ear chamfers).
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
