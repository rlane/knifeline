# Knifeline — Web-Based Woodworking CAD Design Document

- **Status:** v1 Design Specification
- **Target Browser:** Google Chrome (Desktop)
- **Architecture:** Pure client-side SPA (React + TypeScript + Three.js), zero backend
- **Deployment:** Static GitHub Pages (`.github/workflows/pages.yml`) or self-hosted Docker (multi-stage Nginx static container on port `8000`) via Docker Compose

---

## 1. Overview & Guiding Principles

**Knifeline** is a lightweight, browser-based woodworking CAD tool designed for turning dimensional lumber and plywood sheet goods into buildable workshop plans. Rather than forcing heavy 3D BREP feature trees, Knifeline pairs a lightweight 2D parametric layout sketcher with how woodworkers actually work in the shop:

1. **Sketch & Layout in 2D (`Drawing [W]`):** Sketch elevations, joinery profiles, and overall dimensions on an infinite zoomable imperial grid with points, polylines, circles, parametric rectangles, construction geometry (`Q`), **`Pocket [U]`** region depth annotations (partial inch / variable-bound depth or `Through` cutout with diagonal hatching and `↓ depth` pills), and text notes — powered by a pure-TypeScript 2D geometric constraint solver (16 constraint kinds including `Collinear` and `Midpoint`), Onshape-style click-to-place **`Dimension [D]`** (driving, with live cursor preview, `Tab` Angle ↔ Distance toggle, `R` Diameter ↔ Radius toggle, and immediate inline value entry) and non-driving cyan **`Measure [M]`**, a streamlined **9-tool geometric `Constraint [K]` submode** (including unified `Coincident [C]` and `Midpoint [O]`), segment-oriented angle arcs, symbol-only geometric badges and draggable dimension badges (non-pickable during drawing/picking), bidirectional sidebar ↔ canvas hover highlighting, and one-click **`Export (X)`** synthesis of convex, orthogonal concave, holed, depth-tagged, side-elevation (`1x`/`2x`, `Flat`/`On Edge`), and wide **`Plywood`** (`1/4"`, `1/2"`, `3/4"`, `23/32"`, or custom thickness up to `48" × 96"`) shapes directly into Cut DSL.
2. **Cut Stock into Parts (`Cut Editor [E]`):** Start with a piece of dimensional lumber (e.g., an 8' `2x4` or `1x10`) or an exact-thickness plywood sheet (`stock plywood 3/4"`, `stock plywood 1/4" 2'x4'`), write short line-by-line cutting instructions (crosscuts, rip cuts, miters, bevels, 90° board rolls, negative-offset corner chamfers/dog-ears, plus joinery **`dado`**, **`groove`**, and **`cutout`** instructions) backed by a real-time **17-rule plywood-aware Safety, Tool-Capacity, Structural & Best-Practice Linter** (`lintGutter()`, hover tooltips with Fix suggestions, collapsible warnings bar with project-wide `Mute`/`Reset`, and `# knifeline-ignore` directives), and immediately visualize the resulting 3D parts (warm pine grain for lumber, distinct pale Baltic birch veneer for plywood, including non-convex joinery via convex-cell CSG) from a crisp top-down view with full 3D orbiting.
3. **Assemble in 3D (`Assembly [A]`):** Instantiate as many copies of those parts as needed, switch seamlessly between Perspective and Orthographic cameras, move parts freely (`XZ` drag, `Shift` to move vertically, `Ctrl` on camera screen plane, plus zero-rotation `Auto-Mate` snapping), rotate them, align faces or Shift-gated edges with a command-first 2-click workflow (`Parallel`, `Mate`, `Flush`, plus opt-in Vim-style `Constraint [K]` permanent constraints), inspect distances and angles with `Measure (D)`, and see exact 3D overlaps continuously highlighted in red crosshatching via cell-level SAT interference detection (accurately clearing interlocking dados, half-laps, notches, and bridle joints).
4. **Generate Shop Plans (`Cut List & PDF [L]`):** Group dimensional lumber pieces from each `stock` command into indivisible Stock Units that preserve shared angled cuts onto standard 8' boards (stepping up to `10'`–`16'` only when needed), pack plywood sheet-goods parts via a **kerf-aware 2D guillotine sheet optimizer** onto `4'×8'`, `2'×4'`, `5'×5'`, or custom sheets with an optional **`Allow 90° sheet rotation`** toggle (`settings.allowSheetRotation`), render true-shape 1D board & proportional 2D sheet diagrams with **dashed joinery overlays**, and export a printable multi-view PDF plan with detailed, self-contained checkboxed per-cut and sheet-breakdown checklists.

### Guiding Principles

- **Simplicity in feature set and code:** Prefer clean, self-contained math (~150 lines of convex half-space splitting, exact convex polygon distance, and pairwise convex intersection) over heavy WASM CAD kernels or fragile CSG libraries.
- **Instant feedback:** Every keystroke in the cut editor updates the 3D preview and live-propagates changes to all assembly instances, while always-on interference detection flags physical overlaps immediately as parts move.
- **Local-first ownership:** Projects live as single, human-readable `.knifeline.json` files saved and loaded directly from the user's filesystem via Chrome's File System Access API (with a clean `New` project lifecycle and automatic browser fallback).

### v1 Scope vs. Explicit Non-Goals

| In Scope (v1) | Out of Scope (v1 Non-Goals) |
| --- | --- |
| 2D parametric Drawing mode (`W`) with infinite imperial grid, points/polylines/circles/rectangles/text, construction geometry (`Q`), **`Pocket [U]`** region depth annotations, 16 geometric & dimensional constraints including `Collinear` & `Midpoint` (Levenberg-Marquardt solver, Onshape-style click-to-place `Dimension [D]` & `Measure [M]`, plus 9-tool geometric `Constraint [K]` submode with unified `Coincident [C]`), segment-oriented angle arcs, symbol-only geometric badges, draggable badges, and one-click **`Export (X)`** shape-to-Cut-DSL synthesis (`1x`/`2x`/`Plywood`, `Flat`/`On Edge`, convex + orthogonal concave + interior holes + depth-tagged joinery) | 3D sketch extrusions/lofts, curved or non-orthogonal angled concave 2D exports, or BREP feature trees |
| US nominal dimensional lumber (`1x2`–`6x6`), custom rectangular stock (`W × T`), and **plywood sheet goods** (`stock plywood <thickness> [<W>x<L>]`, default `4'×8'`, plus `2'×4'`, `5'×5'`, custom) with distinct 3D Baltic birch finish | Non-guillotine CNC/freeform curved nesting |
| Planar cuts (crosscuts, rip cuts, miters, bevels, compound miters, negative-offset dog-ear trims) + orthogonal/angled joinery (`dado`, `groove`, `cutout`, rabbets, half-laps, bridle slots, mortises) via convex-cell CSG | Curved cuts, round drilled holes, or organic sculpted surfaces |
| Command-first 3D positioning (`XZ` drag, `Shift` vertical `Y`, `Ctrl` screen plane, zero-rotation `Auto-Mate`), rotation, grid/angle snap, `Persp \| Ortho` toggle | Full kinematic linkage solvers |
| Single-shot **Parallel (P)**, **Mate (M)**, and **Flush (F)** alignments + opt-in **Permanent Assembly Constraints (`K` submode)**, exact 3D **Measure (D)** tool, and always-on cell-level SAT 3D interference overlay | Over-constrained 3D algebraic sketch solvers |
| Imperial units (`8'`, `3 1/2"`, `3.5"`) + configurable kerf (default `1/8"`) | First-class metric UI toggle (deferred; internal math is unit-agnostic) |
| Stock-unit-preserving 1D kerf-aware lumber optimizer (8' default) + **2D guillotine plywood sheet packer** (`Allow 90° sheet rotation`), true-shape 1D board & 2D sheet diagrams with dashed joinery overlays, & multi-page PDF export with detailed self-contained per-cut & sheet-breakdown checklists | Side-by-side multi-lane lumber rip nesting, cloud sync, accounts, or server-side rendering |

---

## 2. User Workflow & UI Mockups

The application is organized into four top-level workspace modes accessible from a persistent top bar: **Drawing (`W`)**, **Cut Editor (`E`)**, **Assembly (`A`)**, and **Cut List & PDF (`L`)**.

```mermaid
flowchart LR
    W["1. Drawing (W)\n(2D Parametric Sketch + Constraints & Export)"] -->|Export (X) Cut DSL| A["2. Cut Editor (E)\n(Textual DSL + Top-Down 3D Preview)"]
    A -->|Defines reusable Parts| B["3. 3D Assembly (A)\n(Command-First Move, Align, Measure & Interference)"]
    B -->|Counts all Part Instances| C["4. Cut List & PDF (L)\n(Stock-Unit 1D Packing + True-Shape Diagrams + Checklists)"]
    A -.->|Live-updates geometry| B
    D["Local .knifeline.json\n(Chrome FS Access API)"] <-->|New / Open / Ctrl+S| W
    D <-->|New / Open / Ctrl+S| A
    D <-->|New / Open / Ctrl+S| B
```

### 2.1 Screen 1 — 2D Parametric Drawing View (`W`)

**Layout & Interactions:**
- **Top Bar:** Places **`Drawing [W]`** first in the 4-mode switcher (`Drawing [W] | Cut Editor [E] | Assembly [A] | Cut List & PDF [L]`), supporting global single-key `W`/`E`/`A`/`L` shortcuts whenever focus is outside text inputs, CodeMirror, and modal dialogs.
- **Left Sidebar (`~300px`, Constraints & Measurements):**
  - **Solver Status & History:** Displays live solver status (`Solved` in green or `Conflict (N)` in red), geometry/constraint counts, and scoped Drawing **`Undo (Ctrl+Z)`** / **`Redo (Ctrl+Shift+Z)`** buttons.
  - **Scrollable Constraints & Measurements List:** Lists every constraint with a color-coded badge (`Constraint` amber `#E08E45`, `Measure` cyan `#38BDF8`, `Conflict` red `#EF4444`), constraint kind, optional monospace **Cut Editor variable badge** (e.g. `L1`, `A1`, `frame_w`), entity tags (`S1`, `P1 · P2`, `C1` — using `S1`/`S2`… for line segments so entity tags never collide visually with exported `L1`/`A1` Cut Editor variables), live formatted Imperial value (`formatInches(v, 16)` plus muted 3-decimal inches like `(37.573")` whenever a length/distance/radius/diameter is not an exact `1/16"` multiple, with exact decimals in hover tooltips on both sidebar values and canvas badges; angles to `0.1°` or `0.01°` precision), click-to-edit inline input (accepting Imperial fractions like `31 3/4"`, `2' 6"`, decimals, and angles `15°`), one-click **Driving ↔ Measure** toggle for dimensional constraints, and delete (`×`, or pressing **`Delete` / `Backspace`** whenever a constraint is selected). Named dimensions also display their variable prefix directly on canvas badges (e.g. `L1: 37 9/16"`).
  - **Bidirectional Hover Highlighting:** Hovering a sidebar row highlights the row, glows the corresponding canvas dimension/glyph badge, and halos every referenced entity (`getConstraintReferencedEntityIds`); hovering any canvas constraint badge highlights both the canvas visual and its matching sidebar row.
  - **Compact Selection Panel & Variable Naming:** Summarizes the selected entity/entities (exposing a **Construction (`Q`)** dashed toggle for lines/circles, an inline text editor for text annotations, and a Delete action) — or, when a sidebar constraint/measurement row is selected, displays a live-validated **Variable Name (Cut Editor)** input (with inline error feedback for invalid identifiers, reserved keywords, or duplicates and a quick Clear `×` button) that links that dimension live into the Cut Editor.
- **Main Zoomable 2D SVG Canvas:**
  - **Adaptive Imperial Grid & Navigation:** Infinite world-inch grid (`+X` right, `+Y` up) with minor/major lines, origin X/Y axes, adaptive grid step badge, and live fractional-inch cursor `(X, Y)` readout. Scroll wheel zooms centered on cursor world coordinates; Middle-drag, Right-drag, `Space+Left-drag`, or empty-canvas Left-drag in `Select (V)` pans smoothly. Pan and zoom state (`drawingCamera`) is preserved across workspace mode switches (`W`/`E`/`A`/`L`) within a session and resets cleanly to auto-fit whenever a new, opened, or Gallery project loads.
  - **Top-Right Controls:** **`Home (0)`** (fits drawing bounds or resets default origin view), **Grid Snap** toggle + step selector (`1/16"`–`1"`), **`Construction (Q)`** toggle, and **`?`** button opening **`DrawingHelpModal`** (`Drawing Keyboard Shortcuts`, also toggled via `?`). Non-driving measurements are created directly via the **`Measure [M]`** tool (no redundant Measure Mode HUD toggle).
  - **Draw Tools & Auto-Snapping:** `Select (V)` (live solver-constrained dragging of points, lines, circles, text, and constraint/measurement badges with 1 undo snapshot per drag gesture + `Shift+Click` multi-select), `Point (P)`, `Line (S)` (polyline chaining with live length/angle rubber-band preview; **`Enter` or double-click** finishes the current chain while keeping `Line` active without creating a zero-length segment, whereas **`Esc`** immediately exits `Line` back to `Select`), `Circle (C)` (center + perimeter preview), `Rectangle (R)` (2-corner 4-line parametric rectangle with automatic H/V constraints and live `W × H` preview), and `Text (T)` (inline placement & double-click editing). Automatic snap priority: **(1) existing points (`12px`)** sharing `pointId`s for connected geometry > **(2) existing line segments (`9px`)** showing a cyan diamond on-line indicator and atomically attaching a driving `point-on-line` constraint in a single undo snapshot > **(3) Grid Snap**.
  - **Uniform Dock, Onshape-Style Smart Dimension (`D`) & Measure (`M`), Pocket Depth (`U`), and 9-Constraint Geometric `K` Submode:** In normal mode, the bottom floating dock presents a single clean, uniformly styled row (`Select [V]`, `Point [P]`, `Line [S]`, `Circle [C]`, `Rect [R]`, `Text [T]`, **`Dimension [D]`**, **`Measure [M]`**, **`Constraint [K]`**, **`Pocket [U]`**, `Export [X]`) with neutral dark styling and amber active states. Clicking **`Pocket [U]`** (or pressing **`U`**) lets users click inside any closed planar region to tag a `DrawingRegionDepth` entry (`edgeIds`: canonical sorted `DrawingLine` IDs forming the loop; `depth: number | 'through'`; optional `varName` bound to any named Drawing length variable) via an anchored popover (`Partial Depth` vs `Through Cutout`). Tagged regions render with crisp diagonal SVG hatching (amber for partial pockets, cyan for through cutouts) and centered `↓ <depth>` / `↓ <varName> (<depth>)` / `↓ Through` pills, persisted in `.knifeline.json` (`drawing.regionDepths`). Both **`Dimension [D]`** (driving, amber) and **`Measure [M]`** (non-driving, cyan) share a live-preview click-to-place state machine: click a line (places `Length` on empty-canvas click with cursor `labelOffset`, or default offset on `Enter` / re-clicking the same line; clicking a 2nd line/point switches to 2-entity mode), click a circle (defaults to `Diameter`, **`R`** toggles `Diameter (Ø)` ↔ `Radius (R)`), or pick 2 entities (`point+point` → `Distance`, `point+line` → `Distance`, `line+line` → auto `Distance` if parallel within `0.1°` else `Angle`, with **`Tab`** toggling `Angle` ↔ `Distance` so near-parallel sketched lines can be distance-constrained in one step). Live dimension lines, extension lines, arcs, and value pills track the cursor smoothly until placed via empty-canvas click (storing `labelOffset` in a single undo snapshot) or `Enter`, then return cleanly to `Select`; driving `Dimension [D]` immediately opens the pre-selected canvas inline value input so users can type `32"` or `45` + `Enter` right away (or `Esc` to keep the current value). Pressing **`K`** (or clicking **`Constraint [K]`**) **clears any active selection** and switches the dock into **Geometric Constraint Submode**, revealing ONLY the **9 pure geometric constraints** (`Parallel [P]`, `Perp [T]`, `Horiz [H]`, `Vert [V]`, `Collinear [I]`, unified **`Coincident [C]`** matching 2 points → `coincident`, point+line → `point-on-line`, or point+circle → `point-on-circle`, **`Midpoint [O]`** locking a point at a line's exact midpoint, `Equal [E]`, `Fix [F]`) plus an `Esc / Space` exit chip. While in Constraint Submode (or picking for a constraint), global `W`/`E`/`A`/`L` workspace switches remain guarded so chords like `k` + `e` (Equal), `k` + `i` (Collinear), `k` + `c` (Coincident), and `k` + `o` (Midpoint) never leave Drawing mode; applying a constraint or pressing `Esc` / `Space` (without activating Space-pan) returns cleanly to normal `Select` mode.
  - **Symbol-Only Geometric Badges, Segment-Oriented Angle Arcs, Draggable Badges & Non-Pickable Picking:** Non-dimensional geometric constraint badges on the SVG canvas render crisp **symbol-only `<svg>` icons** (`ConstraintGlyphSvg` for Parallel, Perpendicular, Horizontal, Vertical, Collinear, Coincident, Midpoint, Point-on-Line, Point-on-Circle, Equal, and Anchor Fix — never text abbreviations like `PL`, `PC`, `T`, `H`, `V`, `Co`, `Fix`) inside compact `22 × 18 px` pills with full human-readable `<title>` tooltips. Angle math and SVG arc rendering (`resolveSegmentAngleRays`) always orient unit rays along the actual segment bodies (`[0°, 180°]` independent of draw direction, placing subtle dashed ray extensions only when the intersection vertex lies outside a segment). In `Select (V)` mode (outside Constraint Submode), every constraint and measurement badge is draggable (`> 3px` threshold, 1 undo snapshot per drag gesture, persisted via world-inch `labelOffset`), dynamically extending witness lines on linear/distance dimensions, expanding/leading angle arcs, and adding crisp dashed leaders back to base anchors on geometric/radial pills (`> 0.3"`). Plain click selects a badge in the sidebar and double-click opens inline value editing. Outside `Select (V)` (during drawing, `Dimension (D)`, `Measure (M)`, Constraint Submode/picking, `Pocket (U)`, or `Export (X)`), all canvas badges receive `pointer-events: none` so they never intercept clicks or hover over geometry underneath.
  - **Drawing → Cut Editor Parametric Shape & Joinery Export (`Export (X)`):** Activating **`Export (X)`** turns the canvas into a closed-region picker (hint pill `Click inside a closed shape to export to Cut Editor · Esc to cancel`). Moving the pointer over the drawing extracts bounded planar faces via `hitTestDrawingExportTarget` + `analyzeExportTarget` and highlights the hovered region in translucent amber (`#E08E45`) with a stock & dimension pill (e.g. `2x4 · 37 9/16" × 3 1/2"` or `1x10 · 24" × 9 1/4"`) for valid shapes, or dashed translucent red (`#EF4444`) with `Unsupported · click for details` for unsupported shapes/circles. Clicking a valid closed shape — supporting **convex polygons, axis-aligned orthogonal concave notches/L-shapes, interior rectangular through-holes/slots, and `Pocket [U]` depth-tagged dado/groove/pocket regions** (automatically merging adjacent solid faces across partial pockets into the full parent board) — opens the **`Export to Cut Editor`** modal (`role="dialog"`, `aria-modal="true"`) with:
    - **Stock Thickness (`2x (1 1/2")` / `1x (3/4")` / `Plywood`)** and **`Flat` / `On Edge (Side Profile)`** orientation toggles: when **`Plywood`** is selected (or automatically chosen when a closed panel exceeds `11 1/4"` lumber width and fits within a `48" × 96"` sheet), a **Sheet Thickness** picker offers `1/4"`, `1/2"`, `3/4"` (default), `23/32"`, or custom imperial input and exports flat `stock plywood <thickness>` DSL with `On Edge` orientation disabled. For `1x`/`2x` lumber profiles whose height matches nominal `0.75"` or `1.5"`, toggling **`On Edge`** with target width selector `2x4`–`2x12` or `1x4`–`1x12` converts side-elevation top/bottom U-notches and interior slots into `dado`, `roll 180` + `dado`, and `roll 90` + `cutout` commands with zero depth tags required.
    - Auto-focused unique **Part Name** field (`suggestUniquePartName` + live `isValidPartName` validation), metadata summary strip, **Drawing Variables Created** strip (`L1`/`A1`), and live read-only **Generated Cut DSL Preview** (`stock`, optional `rip`, `trim`, `crosscut`, `dado`, `groove`, `cutout`, `roll`). Confirming commits anchored variables into Drawing, appends the Cut DSL block to `cutScript`, re-evaluates immediately, resets `drawingTool` to `'select'`, and switches to Cut Editor (`E`). Clicking an unsupported shape (non-orthogonal angled concave notches, curved circles, width exceeding `48"` plywood sheet / `2x12` lumber, length exceeding `16'` lumber / `8'` plywood, or miter exceeding `±84°`) opens the **`Unsupported Shape`** error dialog (`role="alertdialog"`, `aria-modal="true"`) while keeping the user in Drawing mode. Global mode-switch shortcuts (`W`/`E`/`A`/`L`) are suppressed whenever either dialog is open.

### 2.2 Screen 2 — Cut Editor (`E`)

![Knifeline Cut Editor UI Mockup](./mockups/01-cut-editor.jpg)

**Layout & Interactions:**
- **Top Bar:** Inline-editable project title / file indicator (`sawhorse.knifeline.json`, amber dirty dot, and subtle `Saving…` / `Saved` autosave status), **`New`**, **`Open`**, **`Save`**, **`Save As`**, and **`Gallery`** actions (with `New` placed immediately before `Open` and **`Gallery`** immediately to the right of `Save As`; clicking `New` resets immediately when clean or opens an Escape-isolated unsaved-changes confirmation modal when `isDirty`; clicking **`Gallery`** opens the scrollable **`Project Gallery`** ARIA modal showcasing **7 complete beginner-safe parametric showcase projects** — **Stackable Sawhorse** (`30"` tall `2x4` I-beam with parallel `15°` beveled legs and 4 symmetric gussets on 3 boards), **Parametric Shop Table** (`48" × 24" × 34"` laminated jack-stud `2x4` corner legs, doubled solid tabletop with `2"` overhang, center cross-braces & lower shelf), **Z-Brace Barn Gate** (`36" × 42"` portrait half-lap `2x4` gate with 6 vertical `1x6` pickets & live `L1`/`A1 = 35.23°` compression brace), **Splayed Step Stool** (`18" × 10" × 10 1/2"` non-tipping `19.2" × 10"` stance with 10° splay, inside-lapped stretchers & upper cleats), **Dado & Rabbet Bookshelf** (`24" × 9 1/4" × 36"` `1x10` casework with textbook `1/4"` dados & top rabbet, ripped `8 5/8"` shelves, recessed `1/4"` plywood back panel & `1x3` toe kick), **Half-Lap Workbench Frame** (`47 1/2" × 23 1/2" × 31 3/4"` stiff on-edge upper & lower `2x4` frames housed in 2-sided corner-notched `4x4` legs with On-Edge exportable Drawing), and **Bridle-Joint Wall Frame** (`24" × 30"` S4S `2x2` thirds-rule corner bridle joints & centered through mortise-and-tenon stretcher) — that load cleanly across Drawing, Cut Editor, 3D Assembly & Cut List with auto-fitted Drawing framing), a compact amber-bordered one-click **`Reconnect <fileName>`** button (with dismiss `×`) whenever a persisted disk file handle needs permission re-grant on reload, mode switcher (`Drawing [W] | Cut Editor [E] | Assembly [A] | Cut List & PDF [L]` — supporting global single-key `W`/`E`/`A`/`L` shortcuts whenever focus is outside text inputs, CodeMirror, and modal dialogs), and a top-right **Preferences gear button** (`aria-label="Preferences"`) opening the **`Preferences`** ARIA modal (`PreferencesModal`, dismissible via `Escape`, backdrop click, `×`, or `Done`) split into **Project Settings** (*Saved with this project*: per-project Saw Blade Kerf preset pills `1/8"`, `3/32"`, `1/16"` + custom fractional/decimal input) and **Shop Tool Limits** (*Saved in this browser for all projects* in `localStorage`: default kerf for new projects, max miter/bevel angles, max miter saw crosscut width, square/bevel blade cut depths, max router cut depth, min safe square/angled crosscut lengths, min safe rip width, and **Reset Shop Limits to Defaults**).
- **Left Pane (~38% width) — Cut Script Editor:**
  - Header with **`Cut Script`** title and **`? Syntax Help`** button (also toggled via the **`?`** shortcut outside CodeMirror, inputs, and other modals) opening a scrollable ARIA reference dialog (`DslHelpModal`, dismissible via `×`, `Close`, backdrop click, `Escape`, or pressing `?` again) covering all 9 commands (including `roll`, `dado`, `groove`, and `cutout`), remainder-stays-active `as <name>[, <remainder>]` naming and `_`/`_prefix` discard rules, measurement & angle formats, **Variables & Arithmetic** (`<name> = <expr>`, `+ - * /`, `(...)`, unary `+/-`, plus live-linked Drawing variables, unit safety, and collision rules), the full US S4S nominal lumber table + custom `TxW` stock, and quick worked examples.
  - **Drawing Variables Bar:** Whenever named measurable constraints/measurements exist in the 2D Drawing (`L1`, `A1`, or custom names), a compact strip directly above the editor displays each live variable as a clickable pill (`L1 = 37 9/16" (37.573")`, `A1 = 52.67°`) that inserts the identifier at the active CodeMirror cursor and focuses the editor (showing an amber `Drawing conflicted — values may be approximate` badge whenever the Drawing solver has conflicts).
  - Monospace editor (CodeMirror 6 minimal bundle) with line numbers, **`@codemirror/lint` `lintGutter()`** markers, syntax highlighting (distinguishing primary commands, modifiers including `as`, variable definitions and arithmetic operators, stock profiles, measurements, `_`/`_prefix` discards, and part/variable identifiers), inline wavy red error / wavy amber warning / dotted cyan info underlines with rich hover tooltips (category pill, rule code, **Fix** suggestion, and one-click **Mute rule** action), expanded red errors banner (`cut-diagnostics-banner`) whenever syntax/geometry errors exist, collapsible amber/cyan **Warnings & Tips bar** (`cut-warnings-bar` displaying `N Warning(s)` / `N Tip(s)`, `Show`/`Hide`, click-to-jump, per-rule `Mute`, `Muted (N) · Reset`), and `Esc` to blur/defocus the editor so global shortcuts (`A`, `L`, `0`–`3`, `?`) work immediately.
  - **Cursor-Synced Preview:** Placing the caret on any cut instruction highlights that exact cutting plane in translucent amber in the 3D viewport along with its distance and angle callout.
  - **Resulting Parts Tray (bottom-left):** Lists every named surviving part emitted by the script with its computed overall length and end-cut angles. Discarded offcuts (named `_`, prefixed with `_`, or left anonymous) remain inspectable as muted pieces in the 3D stock preview without cluttering the Resulting Parts tray and are excluded from the Assembly Parts Library.
- **Right Pane (~62% width) — 3D Stock Viewport:**
  - **Camera Views (`Home (0)` | `Top (1)` | `Front (2)` | `Right (3)`), Session Camera Persistence & Orbit Pivot Indicator:** Initial framing (instant on mount when no saved session camera exists), **`Home (0)`**, and **`Top (1)`** orient the camera top-down (`+Y` looking down onto `XZ` with a tiny `+1e-3` Z offset so `camera.up = (0, 1, 0)` keeps grain running left-to-right along `+X` and width top-to-bottom along `+Z` while preserving smooth full-3D `OrbitControls` orbiting). Top-right **`Home | Top | Front | Right`** segmented controls (with `Home` placed directly before `Top`, bound to `0`/`1`/`2`/`3` shortcuts whenever focus is outside CodeMirror, inputs, and modals) smoothly transition over **`300 ms`** (cubic ease-out with spherical direction interpolation, cancelled immediately on user orbit/pan/zoom) to **`Home (0)`**, **`Top (1)`**, **`Front (2)`** (`+Z` looking at board edges so bevel angles through thickness read clearly), and **`Right (3)`** (`+X` looking straight down the grain). All 8 bounding-box corners are projected into view space so every stock board fits cleanly with padding. The exact 3D camera pose (`cutEditorCamera`) persists across workspace mode switches within a session and automatically resets on new, opened, or Gallery project loads. A subtle, small translucent non-raycastable sphere (`#E08E45`, `opacity: 0.35`, `depthWrite: false`) tracks `OrbitControls.target` every frame at a constant apparent screen radius (`~5px`, clamped to `[0.08, 3.0]"`).
  - Displays each dimensional lumber `stock` block with warm pine grain shading and each `stock plywood` sheet with a distinct warm pale **Baltic birch procedural veneer texture** (`src/viewport/woodTexture.ts`, shared across Cut Editor, Assembly, and PDF Isometric renders) plus crisp edge outlines; multiple `stock` declarations are automatically laid out side-by-side along `+Z` with generous spacing so boards and sheets never overlap.
  - **Exploded / Assembled Toggle:** `Exploded` (default) propagates collision-free cumulative `explodeOffset` vectors along each cut normal down the split tree (keeping mixed crosscut + rip trees cleanly separated); `Assembled` closes gaps down to exact kerf width.
  - Clicking a piece in 3D highlights the DSL line that produced it and shows its actual cross-section (`T × W × L`) and line number in the bottom-left readout pill.

### 2.3 Screen 3 — 3D Assembly View (`A`)

![Knifeline 3D Assembly View UI Mockup](./mockups/02-assembly-view.jpg)

**Layout & Interactions:**
- **Left Sidebar (`Parts Library` + `Constraints`):**
  - **Parts Library (top scrollable section):** Displays each kept part defined in the Cut Editor with a lightweight deterministic isometric SVG thumbnail, stock profile, length, angle note, current instance count in the assembly (`×4`), and a `+ Add` button (clicking spawns an instance resting cleanly on the floor with `worldMinY = 0` at a clear open-floor position `>= 4"` away from every existing part with zero overlap; dragging drops onto the floor grid, automatically shifting to the nearest clear floor spot `>= 4"` away if dropped onto an occupied area).
  - **Permanent Constraints Panel (bottom scrollable section):** Lists opt-in permanent Assembly constraints recorded via the Vim-style **`Constraint [K]`** submode, with count badge, status pill (`Solved` emerald / `Broken` amber / `Conflict` red), per-row order number, kind badge (`Parallel`, `Mate`, `Flush`, `Edge Mate`), color-coded moving → anchor labels (`#E08E45` → `#38BDF8`), inline broken/conflict warnings, and per-row Move Up (`↑`), Move Down (`↓`), Swap Direction (`⇄`), and Delete (`×`) actions (each pushing 1 scoped Assembly undo snapshot). Hovering any row immediately highlights the resolved moving face/edge in warm amber (`#E08E45`) and anchor face/edge in crisp cyan (`#38BDF8`) directly inside the 3D scene (`AssemblyScene.setConstraintHighlight`, non-pickable overlay group at `renderOrder = 6`).
- **Center 3D Viewport:**
  - **Orbit / Pan / Zoom & Camera Controls:** Standard CAD mouse controls (Right-drag or Left-drag on empty space / Alt+Left-drag to orbit, Middle-drag to pan, Scroll to zoom), with a subtle small translucent non-raycastable orbit pivot sphere (`#E08E45`, `opacity: 0.35`, `depthWrite: false`) marking `OrbitControls.target` at a constant apparent screen size across Perspective and Orthographic zoom levels. The floor grid is explicitly **non-raycastable** (`raycast = () => {}`) so users can orbit beneath `Y = 0` to pick underside faces without occlusion. Top-right controls provide `Undo`, `Redo`, a **`Persp | Ortho`** projection toggle (switching between `PerspectiveCamera` and `OrthographicCamera` with zero zoom jump), a **`Home | Top | Front | Right | Normal`** camera view group (with `Home` directly before `Top`, bound to `0` Home 3/4 view, `1` Top, `2` Front, `3` Right, and **`N` Look Normal to Face** outside inputs/modals; interactive view changes smoothly animate over **`300 ms`** cubic ease-out while initial mount framing stays instant, cancelling immediately on user orbit/pan/zoom/projection toggle), an **`Explode [X]`** toggle (temporarily separating parts radially + pairwise AABB clearance to expose hidden mating faces and edges without altering true coordinates), Onshape-style temporary part hiding (**`Y`** fades the hovered part under the cursor to a **10% opacity translucent click-through ghost** with immediate re-raycast so repeated `Y` taps peel away overlapping boards without moving the mouse, **`Shift+Y`** restores hidden parts LIFO — both working seamlessly during idle, active tools, and `K` permanent constraint submode without cancelling the tool, accompanied by a compact top-right **`Hidden N`** show-all chip that appears only while `>= 1` part is hidden and never alters constraints, Assembly Health, Overall Dimensions, or exports), a **`Dims [B]`** toggle (showing/hiding the live 3D Overall Dimensions bounding-box extension lines, arrows, and projected screen-space `L` / `W` / `H` CAD pills alongside the compact top-right `L × W × H` HUD readout — ephemeral UI state defaulting to enabled), a compact **`Health [H]`** diagnostics pill (emerald `Health ✓` when zero errors/warnings with optional sky-blue tip count, amber warning count, or red error+warning count; clicking or pressing **`H`** toggles the floating 3-bucket **Assembly Health** popover with interactive 3D hover overlays and click-to-select), plus a compact **`?`** keyboard-shortcuts help button (also toggled via **`?`** outside inputs and other modals) opening the scrollable **`Assembly Keyboard Shortcuts`** ARIA dialog (`AssemblyHelpModal`, dismissible via `×`, `Close`, backdrop click, `Escape`, or `?`) listing every tool, permanent constraint submode (`K` + `P`/`M`/`F`), camera & overlay (including `B` Overall Dimensions and `H` Assembly Health), editing, and workspace shortcut. Clicking **`Normal`** (or pressing `N`) enters single-click face picking (amber hover overlay + outward normal arrow, hint pill `Normal View: Click a face to look straight at it (Esc/Space to cancel)`); clicking any face transitions the camera target to that part's displayed world center (including active Explode offset) aligned along the face's outward normal (applying a `+1e-3` Z tilt on horizontal `±Y` faces for gimbal-free orbiting) while strictly retaining current camera distance and orthographic frustum half-height, then exits immediately.
  - **Command-First Interaction Flow & Vim-Style `K` Submode:** The assembly viewport defaults to **idle / select mode** (`activeTool: null`) with an uncluttered canvas (no idle hint banner is rendered until a tool or Constraint submode is active) where clicking a part selects it and dragging orbits cleanly without accidental part movement. Press a single-key shortcut (`G`, `R`, `P`, `M`, `F`, `D`, `K`) or click a button in the unified dark CAD bottom dock (converged with Drawing mode's sleek dark dock styling and lowered `<kbd>` badges) to activate a command. In **Normal Mode**, `Parallel [P]`, `Mate [M]`, and `Flush [F]` execute **single-shot** one-time alignments without recording permanent constraints. Pressing **`K`** (or clicking **`Constraint [K]`**) enters the **Vim-style Permanent Constraint Submode**, suppressing global `W`/`E`/`A`/`L` mode switches, replacing the Normal dock with ONLY **`Parallel [P]`**, **`Mate [M]`**, **`Flush [F]`**, and an **`Esc / Space`** exit chip, and displaying a crisp amber top HUD banner (`Permanent Constraint Mode (K): Press Parallel (P), Mate (M), or Flush (F) · Esc / Space to cancel`). Pressing `P`, `M`, or `F` inside `K` submode activates that tool in permanent mode (`permanent: true`): picking 2 faces (or `Shift+Click` 2 edges for `Mate`) applies the alignment, records a persistent geometric constraint in `assemblyConstraints`, replays all constraints, and exits back to Normal Mode. Pressing **`Escape`**, **`Space`**, or clicking empty canvas (`< 5px` pointer travel — never fired after an orbit drag) cancels the active command or exits Constraint submode back to Normal Mode.
  - **Always-On 3D Interference Overlay:** Any physical overlap between placed parts is continuously computed and rendered directly on top of the solid geometry as a red diagonal crosshatched volume (`#EF4444`) with red edge outlines (`depthTest: false`, non-raycastable), giving immediate visual warning of unintended collisions without obstructing picking or dragging. The interference mesh is automatically hidden while **`Explode [X]`** is active so exploded views remain clean and uncluttered, reappearing immediately when un-exploded.
  - **Bottom Floating CAD Tool Dock:**
    - `Move [G]` — enables direct part dragging: `Left-drag` moves horizontally across the `XZ` plane (preserving elevation `Y`), **`Shift + Left-drag`** locks movement to the vertical `Y` axis with a dashed drop line to `Y = 0` and live `ΔY` badge, and **`Ctrl + Left-drag`** moves the part on the true camera-parallel screen plane through the grab point (`Screen Plane (XY)` in Front view, `Screen Plane (XZ)` in Top view, `Screen Plane (YZ)` in Right view, or `Screen Plane (3D)` at oblique angles) with live badge feedback (toggling `Shift` or `Ctrl` mid-drag re-anchors with zero jump, with `Shift` taking precedence when both are held). Also exposes the **Move Assist `Auto-Mate`** section in the right sidebar.
    - `Rotate [R]` — attaches a 3-axis world-space `TransformControls` orbit gizmo centered on the selected part's bounding-box center, obeying Angle Snap.
    - `Parallel [P]` — single-shot 2-click command: click **Face A** (amber, moving part) then **Face B** (cyan, target part) to immediately align Face A parallel to Face B choosing whichever direction (`+nB` or `-nB`) requires the smaller rotation angle (`resolveParallelMode`, `<= 90°`) with minimum-dimension rotation and no translation, pushing 1 undo snapshot and returning to idle. Displays a brief 4-second non-blocking **`Made parallel — Flip 180°`** toast to toggle cleanly between opposing and co-directional with one click.
    - `Mate [M]` — single-shot 2-click command supporting both **face-to-face** and **Shift-gated edge-to-edge** mating (hint pill `Mate: Click 2 faces · Shift+Click 2 edges · Esc/Space to cancel`). Without `Shift`, hovering and clicking anywhere on a part — even directly on an edge — **always** highlights and picks the **Face**, never an edge. Holding **`Shift`** switches hover live between Face ↔ Edge without moving the mouse, highlighting the nearest logical edge within `14px` (4px amber `LineSegments2` + endpoint dots + `Edge A` badge). Picking **Face A → Face B** aligns Face A opposing Face B (`nA = -nB`, face-to-face) and translates along `nB` into direct contact. **`Shift+Click` Edge A → `Shift+Click` Edge B** (while `Edge A` is picked, releasing `Shift` suppresses face hover and prompts `Edge A selected on <part> — hold Shift and click Edge B on another part`; holding `Shift` snaps strictly to edges on other instances within `14px`, highlighted in cyan) translates with **strictly zero rotation** so parallel edges become collinear/coincident with zero longitudinal sliding (or snaps closest points for non-parallel edges with a brief non-blocking toast). Both push 1 undo snapshot and return immediately to idle.
    - `Flush [F]` — single-shot 2-click command: clicking **Face B** immediately aligns Face A co-directional with Face B (`nA = +nB`, same-side outer faces) and translates coplanar along `nB` without flipping, pushing 1 undo snapshot and returning to idle.
    - `Measure [D]` — 2-click inspection tool supporting both same-part and cross-part face pairs. Once Face A and Face B are picked, renders a persistent amber-to-cyan dashed 3D dimension line with endpoint witness dots (or a cyan contact marker at `0"`) and opens the **Face Measurement** readout card displaying exact **Closest Distance** (fractional to `1/32"` + decimal inches, or `0" (Touching)`) and **Angle** (acute dihedral plane angle `0°–90°` + supplementary angle, or `0° (Parallel · opposing / co-directional)`). Stays active until cancelled (`Esc`, `Space`, `Clear`, or empty-canvas click) or until the user clicks another piece (which exits Measure and selects that piece). Pressing `D` or clicking `Measure [D]` while picks/results are shown clears picks and immediately starts a fresh measurement.
    - `Paint [C]` — multi-face per-instance paint & wood-stain brush opening the floating **Face Paint** panel (`assembly-paint-panel`) with a native `#rrggbb` color picker, a `0%–100%` **Translucency** slider (`0% · Solid Paint` opaque finish ↔ `Wood Stain` / `Light Wash` blending over lumber or birch-plywood wood grain ↔ `100% · Bare`), a **`Bare Wood`** clear toggle to strip paint back to bare wood, a dynamic **Project Colors** row listing every unique `(color, translucency)` finish currently used in the project for 1-click reuse, and classic woodworking paint & stain **Presets**. Clicking a face paints (or clears) **all coplanar sub-faces on that oriented plane** of that single instance (so flat faces on dadoed/grooved boards never paint in striped patches, and other instances of the same part stay untouched) while keeping Paint mode active for continuous multi-face painting (works seamlessly with Right-Click Face Picking and `Y`/`Shift+Y` temporary hiding). Exits cleanly via `Enter`, `Escape`, `Space`, `C`, `Done`, or switching to any other tool.
    - `Constraint [K]` — enters the Vim-style **Permanent Constraint Submode**, revealing ONLY `Parallel [P]`, `Mate [M]`, `Flush [F]`, and `Esc / Space`. Completing a 2-click face pair (or `Shift+Click` edge pair in `Mate`) records a permanent `AssemblyConstraint` that automatically replays whenever Drawing variables, Cut Script dimensions/angles, or anchor transforms change.
- **Right Sidebar (`Inspector`):**
  - Displays the selected instance's editable label (e.g., `leg #4`) and clickable parent part link back to the Cut Editor (or amber `Part missing in Cut Editor` warning badge if temporarily orphaned by a DSL edit).
  - **Move Assist (`Auto-Mate`, shown when `Move (G)` is active):** Prominent `< 1/4"` **`Auto-Mate`** button that snaps the selected part to nearby already-parallel faces across up to 3 linearly independent axes (both mates and flushes) with `< 1/4"` total translation and strictly zero rotation, showing a 4-second inline feedback pill (`Snapped 1 mate, 1 flush (3/16")` or `No parallel faces within 1/4"`).
  - Numeric inputs for Position (`X, Y, Z`, accepting positive/negative fractional inches like `-14 1/2"`) and Rotation (`X, Y, Z` in degrees).
  - **Snapping Controls:** Toggle + increment selectors for Grid Snap (`1/16"`, `1/8"`, `1/4"`, `1/2"`, `1"`) and Angle Snap (`15°`, `5°`, `1°`).
  - Instance actions: **`Drop to Floor (Y=0)`**, **`Duplicate (Ctrl+D)`**, and **`Delete Instance`** (`Del`/`Backspace`).

### 2.4 Screen 4 — Cut List & PDF Export (`L`)

![Knifeline Cut List and PDF Export UI Mockup](./mockups/03-cutlist-pdf-preview.jpg)

**Layout & Interactions:**
- **Left / Main Column (`Optimized Cut List & Shopping List`):**
  - **Header Overall Dimensions Badge & Sheet Rotation Toggle:** Displays the assembled overall footprint (`Overall (L × W × H)`) in fractional inches (with dual fraction + 3-decimal inches in its hover tooltip) alongside the **`Export PDF Plan`** action; whenever plywood sheet plans exist, also shows an **`Allow 90° sheet rotation`** checkbox (`settings.allowSheetRotation`, tooltip *"Ignore plywood face grain direction to pack parts more tightly"*) that immediately re-packs all sheet layouts and refreshes the live PDF preview.
  - **Summary KPI Cards:** Raw lumber & sheet-goods shopping list (e.g., `3 × 2x4 @ 8'-0"` for lumber and `1× 3/4" Plywood · 4'×8' sheet` / `1× 1/4" Plywood · 2'×4' panel` for plywood, with linear feet and square-foot totals), overall Material Yield % with progress bar (area-weighted when both lumber and sheets are present), and active Saw Kerf (`1/8"` + part, board, and sheet counts).
  - **True-Shape 1D Board Cutting Diagrams:** Scaled horizontal boards (`0"` to `96"`, or `120"`/`144"`/`168"`/`192"` when an oversized stock unit requires a longer board) with proportional tick rulers, recessed diagonal-hatched waste tracks, exact **top-down 2D convex hull cut shapes** (`\` positive miters, `/` negative miters, `/ \` triangles, 5-sided dog-ear pentagons) with dashed inner bevel crease lines, **dashed joinery overlays** (`joineryOverlays` for dados, grooves, rabbets, angled half-laps, and through/partial cutouts), centroid/chord-aware labels, dark kerf bars, and diagonal-hatched offcut remainders. Hovering any segment shows exact tape-measure start/end stops and end-cut angles.
  - **2D Plywood Sheet Diagrams (`cutList.sheetPlans`):** Dedicated section rendering each `SheetCutPlan` with header (`Sheet #1 — 3/4" Plywood (4'×8' sheet)`), utilization/waste pill, and grain status badge (`Grain locked` / `90° rotation allowed`), a proportional top-down 2D SVG diagram with outer X/Z dimensions (`8'-0"` × `4'-0"`), face-grain arrow along `+X`, diagonal-hatched offcut waste, warm birch placed parts using their actual `outline2D` polygons + dashed `joinery2D` dado/groove/cutout lines + part name / `L × W` labels (`↻` when rotated 90°), dashed amber rip / cyan crosscut guillotine cut paths, and an ordered checkboxed **Sheet Breakdown Steps** checklist (`☐ Rip ... → partName`, `☐ Crosscut ... → partName`, plus post-cut trim & joinery steps).
  - **Parts Schedule Table:** Summarizes every unique part instantiated in the assembly (`Part`, `Qty`, `Stock`, `Length`, `End Cuts`, including any secondary/dog-ear trims).
- **Right Column (`PDF Print Preview`):**
  - Displays the **actual generated `jsPDF` document** inside Chrome's native PDF viewer (`<iframe src={pdfBlobUrl}>`), regenerated immediately on tab entry (with a 250 ms debounce on live edits) or via a manual Refresh button. This guarantees 100% WYSIWYG parity between preview and download with **zero duplicated layout code**.
  - Primary **`Export PDF Plan`** button downloads `<project-name>-plan.pdf` directly from the generated plan.

### 2.5 2D Parametric Solver, Constraints & Shape-to-Cut-DSL Export (`src/drawing/`)

The 2D Drawing engine lives in pure, zero-dependency TypeScript modules (`src/drawing/geometry.ts`, `src/drawing/solver.ts`, and `src/drawing/exportToCutDsl.ts`):

- **Entities:** `DrawingPoint` (`x, y` inches), `DrawingLine` (`p1Id, p2Id, construction?`), `DrawingCircle` (`centerId, radius, construction?`), `DrawingText` (`x, y, text`), and optional `DrawingRegionDepth` (`id, edgeIds, depth: number | 'through', varName?` — canonical sorted `DrawingLine` IDs identifying a closed region for `Pocket [U]` depth annotations). Connected geometry shares `pointId`s directly so dragging any corner updates every incident segment smoothly.
- **16 Constraint Kinds:**
  - *Dimensional (toggleable Driving ↔ non-driving `driven: true` Measurement):* `length` (line or 2 points), `distance` (2 points, point-to-line, or 2 lines compiled as paired signed `point-line-distance` rows keeping both lines parallel and separated by target distance), `angle` (2 lines, `[0°, 180°]`), `radius` (circle), `diameter` (circle).
  - *Geometric (rendered with symbol-only SVG canvas badges):* `parallel`, `perpendicular`, `collinear`, `horizontal`, `vertical`, `coincident`, `midpoint` (2 residual rows locking $p_x - \frac{a_x+b_x}{2} = 0$ and $p_y - \frac{a_y+b_y}{2} = 0$), `fix` (locks point `(x, y)`), `equal` (2 lines or 2 circles), `point-on-line` (created via unified `Coincident [C]` or auto line-snap), `point-on-circle` (created via unified `Coincident [C]`).
- **Component-Isolated Minimal-Deviation Levenberg-Marquardt Solver (`solveDrawing`):**
  - Partitions the drawing into independent connected components over shared points and driving constraints (`!c.driven`) so solving or dragging one sketch cluster never perturbs unrelated geometry elsewhere on the canvas.
  - Within each active component, compiles driving constraints into analytical residual equations $r(x) = 0$ and exact dense analytical Jacobians $J(x)$ over point coordinates and circle radii, pairing weak minimum-deviation stay anchors (`STAY_ANCHOR_WEIGHT`, refined via `STAY_ANCHOR_REFINE_WEIGHT` and exact projection polish) with damped Levenberg-Marquardt $(J^T J + \lambda I)\,\Delta x = -J^T r$ via Gaussian elimination with partial pivoting so free degrees of freedom move by the minimum Euclidean distance needed to satisfy constraints cleanly without unexpected jumping or flipping.
  - **Soft Drag Targets (`DrawingDragTarget[]`):** Interactive mouse dragging appends low-weight pull residuals (`weight = 0.05`) so hard driving constraints stay strictly satisfied while free degrees of freedom follow the pointer smoothly in real time.
  - **Non-Driving Measurements (`driven: true`):** Excluded from solver equations so they never over-constrain or conflict, while `evaluateConstraintValue` continuously updates their live values after every solve or drag.
  - **Conflict Detection:** After convergence, each driving constraint's residual is checked against `CONFLICT_TOLERANCE = 1e-3`; any violated constraints populate `drawingSolve.conflictedIds` and flip status to `'conflicted'`, flagging both the sidebar pill (`Conflict (N)`) and the offending rows/canvas badges in red (`#EF4444`).
  - **Cascading Entity Cleanup (`deleteDrawingEntities`):** Deleting a point removes dependent lines/circles; deleting a line/circle cleans up orphaned endpoints/centers while preserving shared and standalone points; any constraint referencing a removed entity is automatically purged. Pressing `Delete` or `Backspace` while a constraint is selected deletes that constraint cleanly (with scoped Drawing undo).
- **Planar Region Extraction & Cut DSL Synthesis (`src/drawing/exportToCutDsl.ts`):**
  - **`extractPlanarRegions` & `hitTestDrawingExportTarget`:** Collects non-construction line segments, splits at pairwise intersections, T-junctions, and collinear overlaps, deduplicates vertices within `1e-4"`, prunes degree-1 dangling edges, and traces all minimal bounded CCW faces via directed half-edge planar subdivision, recording canonical sorted `edgeIds` for every face, interior closed-face polygons (`interiorHoles`), and non-construction circles (`kind: 'circle'`).
  - **`analyzeExportTarget` (`1x`/`2x`/`Plywood`, `Flat`/`On Edge`, Joinery) & Self-Verification:** Supports convex polygons, axis-aligned orthogonal concave notches/L-shapes, interior rectangular through-holes/slots, and `Pocket [U]` depth-tagged regions (merging solid faces adjacent to partial pockets into their parent board while preserving variable-bound `varName` depths). Supports `thicknessFamily: '2x' | '1x' | 'plywood'` (`1.5"`, `0.75"`, or exact `plywoodThickness` defaulting to `0.75"` on a `48" × 96"` sheet) and `orientation: 'flat' | 'on-edge'` (`On Edge` disabled for plywood; for `1x`/`2x` side-elevation profiles emits `dado`, `roll 180` + `dado`, and `roll 90` + `cutout` directly without depth tags). Auto-falls back to `plywood` in the Drawing UI when a panel exceeds `11 1/4"` lumber width but fits within `48" × 96"`. Rejects non-orthogonal angled concave notches, circles, widths exceeding `48"` plywood / `11 1/4"` lumber, lengths exceeding `8'` plywood / `16'` lumber, and miter angles exceeding `±84°`. Round-trip self-verifies the generated script through `evaluateCutScript` (asserting 0 diagnostics, exact dimensions, and exact 3D volume match).
  - **Part Name Helpers (`suggestUniquePartName`, `isValidPartName`):** Suggests collision-free identifiers (`drawing_part_1`, `drawing_part_2`, …) and validates proposed names against Cut DSL identifier syntax, reserved keywords, `_` discard prefixes, and names already defined in `cutScript`.

---

## 3. Textual Cut DSL Specification

The Cut DSL is intentionally tiny, imperative, and line-oriented so users can write a project in seconds without learning a programming language.

### 3.1 Measurements & Stock Presets

**Measurement Parsing (Imperial Default):**
All lengths are parsed into IEEE-754 floating-point inches (supporting optional leading `-` sign for Inspector inputs, negative `trim` offsets, and negative angles, while rejecting zero denominators like `1/0"` with a syntax error):
- Feet: `8'`, `8.5'` → `96.0`, `102.0`
- Inches & decimals: `32"`, `3.5"`, `32`, `12in` → `32.0`, `3.5`, `32.0`, `12.0`
- Fractions & mixed numbers: `1/8"`, `3 1/2"`, `3-1/2"`, `-14 1/2"` → `0.125`, `3.5`, `3.5`, `-14.5`
- Feet + inches: `8' 4 1/2"`, `8'-4 1/2"` → `100.5`
- **Angles:** `15`, `-15°`, `15deg`, `15 deg` → `15.0` / `-15.0` degrees (strictly within `(-85°, +85°)` to prevent degenerate cuts).

**Variables & Basic Arithmetic (`<name> = <expr>`):**
Numeric variables and inline arithmetic expressions (`src/dsl/expr.ts`) are evaluated sequentially top-to-bottom and accepted in any length or angle argument across `stock`, `trim`, `crosscut`, `rip`, and `roll`:
- **Assignment:** `<name> = <expr>` binds a valid identifier (not a reserved DSL keyword) to a numeric value; re-assigning a variable updates its value for subsequent lines.
- **Operators & Precedence:** Supports `+`, `-`, `*`, `/`, grouping parentheses `(...)`, and unary `+`/`-` with standard precedence (`*`/`/` before `+`/`-`, left-associative). Imperial lengths, fractions, unitless multipliers, and variables can be freely combined (e.g., `apron_len = table_w - 2 * leg_w`, `stock 2x4 (table_w + 4')`, `cut_ang = 30 / 2`).
- **Spacing Disambiguation:** Spaces around `-` denote subtraction (`8' - 6"` → `90"`, `3 - 1/2"` → `2.5"`), whereas tight hyphens preserve compound imperial literals (`8'-6"` → `102"`, `3-1/2"` → `3.5"`).
- **Linked Drawing Variables & Unit Safety:** Named measurable constraints and measurements from the 2D Drawing (`extractDrawingVariables`, e.g. `L1`, `A1`, `frame_w`) are injected as unit-tagged external variables (`'length' | 'angle'`), automatically re-evaluating `cutScript` and updating 3D Assembly & Cut List whenever the Drawing changes. Length variables only evaluate in length contexts and angle variables only in angle contexts (mixing lengths and angles throws `Cannot mix length and angle values`). Declaring a local script variable with the same name as a Drawing variable is rejected with a collision diagnostic (`collides with a Drawing variable`).
- **Error Diagnostics:** Undefined variable references (`Undefined variable "<name>"`), Drawing-variable name collisions, mixed length/angle arithmetic, division by zero, mismatched parentheses, disallowed unit suffixes in angle/length contexts, and reserved variable names produce inline line-numbered diagnostics without crashing prior valid lines.

**Nominal-to-Actual Dimensional Lumber Table (US S4S):**

| Nominal | Actual (`T × W`) | Nominal | Actual (`T × W`) | Nominal | Actual (`T × W`) |
| --- | --- | --- | --- | --- | --- |
| `1x2` | `0.75" × 1.5"` | `2x2` | `1.5" × 1.5"` | `4x4` | `3.5" × 3.5"` |
| `1x3` | `0.75" × 2.5"` | `2x3` | `1.5" × 2.5"` | `4x6` | `3.5" × 5.5"` |
| `1x4` | `0.75" × 3.5"` | `2x4` | `1.5" × 3.5"` | `6x6` | `5.5" × 5.5"` |
| `1x6` | `0.75" × 5.5"` | `2x6` | `1.5" × 5.5"` | | |
| `1x8` | `0.75" × 7.25"` | `2x8` | `1.5" × 7.25"` | | |
| `1x10` | `0.75" × 9.25"` | `2x10` | `1.5" × 9.25"` | | |
| `1x12` | `0.75" × 11.25"` | `2x12` | `1.5" × 11.25"` | | |

Custom rectangular stock is declared directly as `<thickness>x<width>` (e.g., `stock 1.25"x4.5" 8'`, `stock 1.25"x4.5"` defaulting to `8'`, or `stock 3/4"x5-1/2" 6'`).

**Plywood Sheet Goods (`stock plywood <thickness> [<W>x<L>] [as <name>]`):**
- Declares an exact-thickness sheet (`material: 'plywood'`, **no hidden nominal shrinkage** — `3/4"` is exact `0.75"`, `23/32"` is exact `0.71875"`, `1/4"` is exact `0.25"`).
- Optional sheet size `<W>x<L>` sets width along `+Z` and length along `+X` (face grain direction); defaults to **`4'x8'`** (`48" × 96"`). Common presets include `stock plywood 3/4"`, `stock plywood 1/4" 2'x4'`, `stock plywood 1/2" 5'x5'`, and `stock plywood 23/32" 24"x48"`.
- Supports all standard Cut DSL commands (`rip`, `crosscut`, `trim`, `dado`, `groove`, `cutout`, `roll`, `select`), renders with a distinct pale Baltic birch texture in 3D, and routes automatically into the 2D guillotine sheet packer in Cut List & PDF.

### 3.2 Stock Local Coordinate Convention

During Cut Editor evaluation, every newly declared board starts axis-aligned with its grain along `+X`:
- **`+X` (Length):** `0` (left end) to `L` (right end), along the wood grain.
- **`+Y` (Thickness):** `0` (bottom face) to `T` (top wide face), e.g., `1.5"` for a `2x4`.
- **`+Z` (Width):** `0` (back edge) to `W` (front edge), e.g., `3.5"` for a `2x4`.

*(Note: Once emitted as a reusable `ConvexPart` for the Assembly View, its vertices are re-zeroed around its bounding-box center — see Section 4.1.)*

### 3.3 DSL Commands, Result Naming (`as`), Active Piece & Discard (`_`)

Comments start with `#`. Blank lines are ignored. One command per line.

**Piece Lifecycle, Active Piece, Result Naming (`as`), and Discard (`_`) Rules:**
- **Remainder always stays active:** `crosscut` and `rip` consume the active piece, split it into a cut piece (`outA`) and a remainder (`outB`), and **always keep the remainder (`outB`) active** for the next instruction. This makes sequential cutting natural without extra sigils or temporary remainder variables.
- **Optional `as <name>[, <remainder>]` output clause:**
  - **Omitted `as`** (e.g., `crosscut 6"` or `rip 1"`): discards the cut piece as scrap (`_`) and keeps the anonymous remainder active.
  - **1-name `as <name>`** (e.g., `crosscut 32" miter 15 as leg`): names the cut piece `leg` and keeps the anonymous remainder active.
  - **2-name `as <name>, <remainder>`** (e.g., `crosscut 32" as leg, rest` or `rip 2 1/2" as _strip, wide_rem`): names **both** pieces and keeps `<remainder>` active, so you can `select` either piece to work on next.
- **Switching pieces with `select <name>`:** Sets any live named piece (including `_prefix` intermediate pieces like `_strip`) as the active piece for subsequent cuts. Selecting `_` or an already-consumed piece is a **static error**. Calling any command that requires an active piece (`roll`, `trim`, `crosscut`, `rip`) before declaring a `stock` is a **static error**.
- **`trim`, `roll`, `dado`, `groove`, and `cutout` preserve the active piece:** Whether the active piece is anonymous (an unnamed `stock` or remainder) or named (`stock ... as rail`, `select leg`, or a named remainder from `as a, rem`), all five in-place operations update the piece and leave it active. All three joinery instructions (`dado`, `groove`, `cutout`) cut into the active top face (`+Y` in saw space, respecting cumulative `rollDeg`), subtract a convex volume via convex-cell CSG, and record structured `JoineryFeatureMeta` for Cut List dashed overlays and self-contained PDF shop steps.
- **90° Board Rolling (`roll [<deg>]`):** `roll [<deg>]` rotates the active piece's cumulative saw orientation around the grain axis (`+X`) by an integer multiple of `90°` (defaulting to `90°` when `<deg>` is omitted; accepting e.g. `90`, `-90`, `180`, `270`, `90°`, `90deg`; non-multiples like `roll 45` are rejected with a static error `roll angle must be a multiple of 90°`). Both outputs of a subsequent `crosscut` or `rip` inherit the parent piece's `rollDeg`. To keep the Cut Editor preview easy to read, the board stays visually flat in stock space while subsequent saw planes rotate around `X` by `R_X(-rollDeg)` — enabling 4-sided pyramid post caps, on-edge miters, and thickness resawing (`roll` + `rip <thickness>`) while emitting explicit `Roll 90°` / `Roll -90°` / `Roll 180°` steps in the PDF cut checklist.
- **Negative `trim` Distances (Corner Chamfers & Dog-Ears):** `trim <left|right> <dist>` accepts `dist < 0` when combined with a non-zero `miter` or `bevel` angle. Because the cut plane is anchored at `minX + dist` (for `left`) or `maxX - dist` (for `right`), a negative offset shifts the long-point anchor outside the board so the angled blade clips only a corner chamfer, dog-ear, or partial end bevel — for example, `trim left -2.5" miter 45` on a `2x4` (`3.5"` wide) clips a `1" × 1"` dog-ear off one corner while leaving the remaining `2.5"` end square. Passing `dist < 0` with `0°` miter and `0°` bevel is a **static error** (`Negative trim distance requires a non-zero miter or bevel angle`); if the negative-offset plane misses the polyhedron entirely (`status === 'unchanged'`), the evaluator emits a **runtime warning** (`trim cut misses the piece (no material removed)`).
- **Surviving parts vs. discarded pieces:** Only final surviving leaf pieces with a non-`_` name at the end of the script are emitted to the Assembly Parts Library & Cut List. Any piece named bare `_` (reusable without duplicate-name errors), prefixed with `_` (e.g., `_strip`, `_offcut` — still selectable for intermediate cuts!), or left unnamed (anonymous `stock` or remainder) is excluded from the Assembly Parts Library & Cut List while remaining visible muted in the Cut Editor 3D preview.
- Duplicate non-`_` surviving part names (on the same line or across lines) are rejected with an inline diagnostic error.

| Command | Syntax | Behavior |
| --- | --- | --- |
| **Variable** | `<name> = <expr>` | Evaluates an arithmetic expression (supporting `+`, `-`, `*`, `/`, `(...)`, unary `+/-`, imperial lengths, angles, and previously defined variables) and binds `<name>` for subsequent lines. |
| **Stock** | `stock <nominal \| TxW> [<length_expr>] [as <name>]` | Creates a new rectangular board (defaulting to `8'` / `96"` when `<length_expr>` is omitted, with `rollDeg = 0`) and sets it as the **active piece** (anonymous if `as <name>` is omitted). |
| **Select** | `select <name>` | Sets an existing live named piece (including `_prefix` intermediates) as the **active piece** for subsequent cuts. |
| **Roll** | `roll [<deg_expr>]` | Requires an active piece. Increments the active piece's roll around the grain axis (`+X`) by an integer multiple of `90°` (default `90°`) while **maintaining the same active piece**. Keeps the board flat in Cut Editor preview and rotates subsequent saw cut planes by `R_X(-rollDeg)` (enabling 4-sided pyramids, on-edge miters, and resaw thickness rips). |
| **Trim** | `trim <left\|right> <dist_expr> [miter <deg_expr>] [bevel <deg_expr>]` | Requires an active piece. Cuts `dist` inward (measured by **long-point overall extent**) from the `left` (`minX`) or `right` (`maxX`) end in place, discarding the trimmed sliver (with kerf) and **maintaining the same active piece**. Supports `0"` to angle an end without shortening it, and **negative `dist`** with non-zero `miter`/`bevel` for corner chamfers, dog-ears, or partial end bevels. |
| **Crosscut** | `crosscut <dist_expr> [from left\|right] [miter <deg_expr>] [bevel <deg_expr>] [as <name>[, <remainder>]]` | Requires an active piece. Consumes it and splits across the grain so the cut piece (`outA`) has exact **long-point length `dist`** from the `left` (default) or `right` end, deducting full `kerf` strictly from the remainder (`outB`). Both outputs inherit the active piece's `rollDeg`, and the **remainder always stays active**. Omit `as` to discard the cut piece, pass `as <name>` to name it, or `as <name>, <remainder>` to name both. |
| **Rip** | `rip <width_expr> [from front\|back] [bevel <deg_expr>] [as <name>[, <remainder>]]` | Requires an active piece. Consumes it and splits lengthwise along the grain so the cut piece (`outA`) has exact long-point span `width` from the `front` (default) or `back` saw edge (splitting width along `Z` at `0°`/`180°` roll, or resawing thickness along `Y` at `90°`/`270°` roll), deducting full `kerf` strictly from the remainder (`outB`). Both outputs inherit `rollDeg`, and the **remainder always stays active** with the same optional `as <name>[, <remainder>]` clause as `crosscut`. |
| **Dado** | `dado <pos_expr> width <w_expr> depth <d_expr> [from left\|right] [miter <deg_expr>]` | Requires an active piece (preserved in place). Cuts a full-width cross-grain channel into the active top face (respecting `roll`) starting `<pos>` inward from `left` (default) or `right`. Use `0"` for an end rabbet or half-lap shoulder, or `miter <deg>` for an angled cross half-lap (exact perpendicular channel width `<w>`). |
| **Groove** | `groove <pos_expr> width <w_expr> depth <d_expr> [from back\|front]` | Requires an active piece (preserved in place). Cuts a full-length channel running with the grain into the active top face (respecting `roll`) starting `<pos>` from the `back` (default) or `front` edge. Use `0"` for an edge rabbet (such as a cabinet back-panel rabbet). |
| **Cutout** | `cutout x <x_expr> [from left\|right] z <z_expr> [from back\|front] size <dx_expr> <dz_expr> [depth <d_expr>]` | Requires an active piece (preserved in place). Removes a rectangular notch, corner cutout, mortise, or through-slot from the active top face (respecting `roll`). Omit `depth` for a **through** cutout through full thickness, or specify `depth <d>` for a stopped pocket; combine with `roll 90` to cut bridle-joint fork slots on the board edge. |

**Explicit Half-Space Ownership (Cut Piece `<name>` vs `<remainder>`):**
- `crosscut ... from left` (default): cut piece = left (`minX` side), remainder = right (`maxX` side).
- `crosscut ... from right`: cut piece = right (`maxX` side), remainder = left (`minX` side).
- `rip ... from front` (default): cut piece = front (`maxZ` side), remainder = back (`minZ` side).
- `rip ... from back`: cut piece = back (`minZ` side), remainder = front (`maxZ` side).

### 3.4 Worked Example (Sawhorse)

```text
# Sawhorse top beam, legs, and braces from 2x4 stock
stock 2x4 8'
trim left 1/4"
crosscut 32" miter 15 as leg
crosscut 36" as top_beam
crosscut 14" as brace

# Angle the opposite end of the leg parallel to the first cut (0" long-point trim)
select leg
trim left 0" miter 15

# Gussets from 1x6 stock
stock 1x6 4'
crosscut 10" miter 45 as gusset
select gusset
trim left 0" miter -45
```

No throwaway remainder variables (`rem1`, `rem2`) are needed: the remainder stays active automatically across consecutive cuts, the unnamed tail offcut after `brace` is discarded automatically, and `select leg` / `select gusset` re-select those named parts for in-place `trim` operations — leaving **only** the 4 intended parts (`leg`, `top_beam`, `brace`, `gusset`) in the Assembly Parts Library.

Using `_prefix` intermediate strips and negative `trim` distances, ripped blanks and corner chamfers read just as cleanly:

```text
# Rip an intermediate strip (_strip is excluded from Parts Library & Cut List, but selectable)
stock 1x6 4'
rip 2 1/2" as _strip, wide_rem
select _strip
crosscut 10" miter 45 as gusset
select gusset
trim left 0" miter -45

# Dog-ear chamfer example on a 2x4 (clips a 1" × 1" corner)
stock 2x4 4'
crosscut 24" as rail
select rail
trim left -2.5" miter 45
```

### 3.5 Parser, Static Checks, Evaluator & Mid-Edit Resilience

```
DSL Text ──▶ Line Tokenizer ──▶ AST Statements + Static Active-Piece Check
                                       │
                                       ▼
                           Sequential Evaluator
                       (calls Convex Half-Space Split)
                                       │
                                       ▼
      { parts: Map<name, ConvexPart>, previewParts: ConvexPart[],
        cutPlanes: CutPlaneMeta[], diagnostics: Diagnostic[] }
```

- **Static & Runtime Diagnostics:** Static checks immediately flag missing active piece (e.g., `crosscut requires an active piece; declare 'stock' or 'select' a piece first`), invalid `as` clauses (empty name or more than two comma-separated names), negative `trim` distance with `0°` miter and `0°` bevel, unknown or already-consumed `select` targets, and duplicate surviving non-`_` part names. Runtime checks flag bounds errors (e.g., `crosscut 40" exceeds remaining length 28 3/4"`) and miss warnings on negative-offset trims. All diagnostics report exact 1-based line numbers while preserving geometry produced by prior valid lines.
- **Orphan Protection During Editing:** Assembly instances reference `partId`. If a transient typo or length increase temporarily invalidates or omits a part in the DSL, existing Assembly instances are **never deleted** — they retain their last valid cached `ConvexPart` geometry and display an amber warning badge (`Part missing in Cut Editor`) until the script is fixed.

### 3.6 Cut Editor Safety, Tool-Capacity, Structural & Best-Practice Linter (`src/dsl/cutLint.ts`)

During evaluation, `evaluateCutScript` collects lightweight `CutAuditEvent`s (`stock`, `stock-summary`, `trim`, `crosscut`, `rip`, `dado`, `groove`, `cutout`) and runs `lintCutEvents(events, script, mutedLintRules, shopPreferences)` to emit **non-blocking** `warning` and `info` diagnostics without ever invalidating parts or blocking 3D Assembly / Cut List export. Tool-capacity and minimum-piece thresholds are configurable per browser in the **Preferences** modal (`ShopPreferences`, saved in `localStorage` under `knifeline:shop-preferences:v1`, with beginner-safe defaults and one-click reset):

| Category | Rule Code | Severity | Beginner-Safe Trigger & Shop Fix |
| --- | --- | --- | --- |
| **Tool Capacity** | `miter-exceeds-saw-stop` | `warning` | `\|miter\| > 45°` — exceeds standard miter-saw stop; adjust ≤ `45°` or use a miter sled/jig. |
| **Tool Capacity** | `bevel-exceeds-saw-stop` | `warning` | `\|bevel\| > 45°` — exceeds standard `45°` blade tilt; keep ≤ `45°` or `roll 90` on edge. |
| **Tool Capacity** | `crosscut-exceeds-saw-width` | `warning` | Angled miter cut span `W / cos(α) > 5 1/2"` (typical 10" non-sliding miter saw cap; square crosscuts exempt). |
| **Tool Capacity** | `crosscut-exceeds-blade-depth` | `warning` | Vertical cut depth `T / cos(β) > 3.55"` square or `> 3.25"` beveled (exceeds single-pass 10" saw depth). |
| **Tool Capacity** | `joinery-exceeds-router-depth` | `warning` | Non-through dado/groove/pocket `> 1"` deep (compact router plunge cap) or through cutout `> 2 1/4"` deep (jigsaw/router reach). |
| **Tool Capacity** | `interior-cutout-corners` | `info` | Enclosed interior cutout requires plunge start (jigsaw/router) and chiseling rounded corners square. |
| **Safety** | `end-grain-deep-slot` | `warning` | End-grain bridle fork slot (touching an end with both Z cheeks) `> 2"` long or `> 2 1/4"` deep — severe table-saw kickback hazard. |
| **Safety** | `tiny-crosscut-piece` | `warning` | Crosscut producing a piece `< 2"` (square) or `< 3"` (`\|miter\|` or `\|bevel\| > 15°`) — pinch/hand-proximity hazard. |
| **Safety** | `thin-rip-sliver` | `warning` | Rip leaving either side `< 1/2"` wide — can drop into throat plate or pinch between blade and fence. |
| **Safety** | `resaw-tall-stock` | `warning` | `roll 90`/`270` thickness rip with vertical stock height `> 2 1/2"` — bandsaw or two opposing `roll 180` passes advised. |
| **Safety** | `acute-wedge-offcut` | `warning` / `info` | `warning` on steep trim `\|miter\| > 45°`; `info` on small `< 1"` dog-ear chamfer offcut that can snag on a miter saw. |
| **Structural** | `thin-remaining-wall` | `warning` | Non-zero remaining wall `< 3/8"` beside a dado, groove, or cutout (0" open rabbets/notches exempt). |
| **Structural** | `joinery-exceeds-third-depth` | `warning` | Narrow housing dado (`w ≤ 1.25·T`) or groove `> 36%` of thickness, or any non-through pocket `> 55%` of thickness (wide 50% interlocking `2x4` half-laps exempt). |
| **Structural** | `dado-severs-groove-lip` | `warning` | Full-width dado at least as deep as a same-face near-edge groove (`wall < 3/4"`), severing its retaining lip. |
| **Practice** | `compound-cut-caution` | `info` | Simultaneous `\|miter\| > 15°` and `\|bevel\| > 15°` — shrinks throat clearance and is easy to flip backwards. |
| **Practice** | `no-end-trim-margin` | `warning` | `8'`+ stock with kept parts, no `trim`, and `< 1/2"` unused length — leaves no allowance to square factory ends. |
| **Practice** | `rip-long-stock-first` | `info` | Ripping stock `≥ 72"` long before crosscutting parts `≤ 48"` — rough-crosscut blanks oversized first to reduce bow/crook. |

- **Plywood-Aware Linter Rules:** When auditing `stock plywood` sheets (`stockProfile.material === 'plywood'`), solid-lumber-specific assumptions adapt cleanly: `no-end-trim-margin` and `rip-long-stock-first` exempt sheet goods (since plywood sheets are factory-square and routinely ripped into panel strips first), `crosscut-exceeds-saw-width` notes track-saw / table-saw crosscut sled guidance for wide panels, and structural thickness/joinery rules remain active against the exact sheet thickness.
- **Suppression & Persistence:** Users can silence any rule per line with inline comments (`# knifeline-ignore` / `# knifeline-ignore all`, or `# knifeline-ignore code1 code2 -- optional reason`), or project-wide via the one-click **Mute** button in the warnings list or hover tooltip (stored in `project.settings.mutedLintRules?: string[]` in `.knifeline.json` and restored via **Reset**). Neither inline ignores nor `mutedLintRules` ever hide syntax or geometry `error` diagnostics.

---

## 4. 3D Geometry Engine (Convex Half-Space Splitting & Convex-Cell CSG)

Knifeline builds all solid woodworking parts in pure TypeScript with zero WASM/OpenCASCADE dependencies. Standard planar cuts (`crosscut`, `rip`, `trim`) produce single convex polyhedra via half-space splitting; joinery operations (`dado`, `groove`, `cutout`) subtract convex volumes from existing cells via **convex-cell CSG (`subtractConvexVolumeFromPart`)**, producing a watertight outer boundary mesh (`faces`) backed by an exact disjoint convex-cell decomposition (`cells: ConvexCell[]`). This invariant powers cut evaluation, exact polygon measurement, and exact non-convex cell-level interference computation.

### 4.1 Core Data Model & Canonical Part Origin

```ts
export interface CutMeta {
  lineNumber: number;
  kind: 'crosscut' | 'rip' | 'trim' | 'dado' | 'groove' | 'cutout';
  miterDeg: number;
  bevelDeg: number;
  /** Which side of the kept piece this cut face sits on */
  side?: 'left' | 'right' | 'front' | 'back';
  /** Exact requested cut distance/offset in inches (may be negative for dog-ear trims) */
  distance?: number;
  /** Cumulative 90° board roll around grain axis X active when this cut was made */
  rollDeg?: 0 | 90 | 180 | 270;
}

export interface ConvexCell {
  faces: Face[];
}

export interface JoineryFeatureMeta {
  kind: 'dado' | 'groove' | 'cutout';
  lineNumber: number;
  xMin: number; xMax: number; zMin: number; zMax: number;
  depth: number;
  isThrough: boolean;
  miterDeg: number;
  rollDeg: number;
  /** Full self-contained shop instruction text for PDF checklist */
  stepDescription: string;
}

export interface Face {
  id: string;                 // Ephemeral logical face ID per evaluation (not persisted)
  normal: Vec3;               // Unit outward normal in part-local coordinates
  vertices: Vec3[];           // Counter-clockwise ordered coplanar polygon vertices
  centroid: Vec3;             // Area-weighted polygon centroid
  origin: 'stock' | 'cut';
  cutMeta?: CutMeta;
}

export interface ConvexPart {
  id: string;                 // Part name from DSL (or internal preview ID)
  stockProfile: StockProfile; // e.g., { label: '2x4', thickness: 1.5, width: 3.5, isNominal: true }
  faces: Face[];              // Guaranteed watertight outer boundary faces, centered at (0,0,0)
  cells?: ConvexCell[];       // Disjoint convex-cell decomposition for non-convex joinery parts
  joineryFeatures?: JoineryFeatureMeta[]; // Recorded joinery metadata for Cut List & PDF
  // Exact dimensions in original stock grain frame (X=length, Y=thickness, Z=width)
  dimensions: { length: number; thickness: number; width: number };
  // Stock-space placement & exploded vector used by CutPreviewScene & Stock-Unit optimizer
  previewTransform: { stockCenter: Vec3; explodeOffset: Vec3 };
  sourceLine?: number;        // 1-based DSL line that produced/named this piece
  stockIndex?: number;        // 0-based stock board index for multi-stock layout & grouping
  discarded?: boolean;        // True for `_`, `_name`, or anonymous preview-only pieces
}
```

- **Convex-Cell Subtraction (`subtractConvexVolumeFromPart`):** To subtract a convex cutting volume $V = \bigcap_i H_i$ (a dado channel, groove, or cutout box) from a part's cells, each cell is sequentially clipped against the half-space complements $\overline{H_i}$ (keeping disjoint exterior slabs $C \cap \overline{H_i}$ and continuing on the interior overlap $C \cap H_i$). Any planar `crosscut`/`rip`/`trim` on a multi-cell part clips every cell independently. After subtraction, shared internal cell-to-cell faces are culled (`extractOuterBoundaryFaces`) so `part.faces` contains strictly the watertight outer shell with zero interior z-fighting, while `part.cells` preserves exact convex cells for SAT interference and volume calculation.

- **Re-Zeroed Part Origin:** After evaluation finishes, each emitted `ConvexPart` has its vertices translated by `-stockCenter` so its local `(0, 0, 0)` is its **axis-aligned bounding-box center** `(cx, cy, cz)`. This ensures:
  1. Rotating any part in Assembly spins cleanly around its center (never orbiting at a 32" radius).
  2. Editing an upstream `trim` or earlier piece on a shared board never shifts already-placed downstream parts in the Assembly.
  3. `previewTransform.stockCenter` and `stockIndex` preserve each piece's exact stock-local placement for both the Cut Editor viewport and the Cut List's Stock-Unit grouping.
- **Exploded Preview Propagation:** Every split node recursively computes collision-free cumulative `explodeOffset` shifts along its cut normal across left and right subtrees, so boards with both `crosscut` and `rip` operations explode cleanly without pieces colliding.

### 4.2 Half-Space Split Algorithm (~150 Lines of TypeScript)

Given a convex polyhedron and a cut plane $\Pi = (\hat{n}, d)$ where $\hat{n}$ points from `<partA>` (the measured/kept side) into `<partB>` (the remainder side), and saw kerf $k$:

- **Shop Stop-Block Kerf Semantics:**
  - **`<partA>` (measured side)** is clipped strictly at the exact requested plane: $\hat{n} \cdot p \le d$. Thus `crosscut 32"` produces an **exact `32.000"`** part — never `31 15/16"`.
  - **`<partB>` (remainder side)** absorbs the full saw kerf $k$ perpendicular to the blade: $\hat{n} \cdot p \ge d + k$.
  - **`trim`** clips the active piece at $\hat{n}_{\text{keep}} \cdot p \le d_{\text{keep}}$ (removing `dist` from the trimmed end, with the blade kerf falling inside the discarded waste sliver).

For each half-space clip ($\hat{n}_{\text{out}} \cdot p \le d_{\text{clip}}$, with epsilon $\epsilon = 10^{-6}$):

1. **Coplanar / No-Op Guard:**
   - Classify all polyhedron vertices by signed distance $s_i = \hat{n}_{\text{out}} \cdot v_i - d_{\text{clip}}$.
   - If every vertex satisfies $s_i \le \epsilon$, the entire piece already lies on the kept side — return `status: 'unchanged'` with the original polyhedron (prevents duplicate coplanar faces on `trim left 0"` with `0°` angles, and lets the evaluator emit a warning when a negative-offset `trim` misses the piece).
   - If every vertex satisfies $s_i \ge -\epsilon$, the resulting half is empty (`status: 'empty'`, emitting a bounds diagnostic).
2. **Clip Existing Faces (Sutherland-Hodgman):**
   - For each face, skip/drop it if all of its vertices lie on the cut plane ($|s_i| \le \epsilon$ for all vertices) — it will be replaced cleanly by the new cap face without creating duplicate coplanar faces.
   - Otherwise clip the face polygon against $s \le 0$; whenever an edge crosses zero, emit $p = v_a + \frac{-s_a}{s_b - s_a}(v_b - v_a)$ and record $p$ into `capPoints`.
   - Keep only faces with $\ge 3$ vertices after deduplicating adjacent vertices within $\epsilon$.
3. **Build Right-Handed Cut Cap Face:**
   - Deduplicate `capPoints` within $\epsilon$; if $\ge 3$ unique points remain, compute their centroid $c$.
   - Build a strictly **right-handed** orthonormal basis $(\hat{u}, \hat{v})$ on the cut plane:
     - Pick arbitrary non-parallel reference $\hat{r}$ (`(0,1,0)` if $|\hat{n}_{\text{out}} \cdot (0,1,0)| < 0.9$, else `(1,0,0)`).
     - $\hat{u} = \text{normalize}(\hat{r} \times \hat{n}_{\text{out}})$, and **$\hat{v} = \hat{n}_{\text{out}} \times \hat{u}$** (guarantees $\hat{u} \times \hat{v} = +\hat{n}_{\text{out}}$, outward CCW winding!).
   - Sort `capPoints` by $\operatorname{atan2}((p - c) \cdot \hat{v},\; (p - c) \cdot \hat{u})$ and append the new `Face` with `origin: 'cut'`, full `cutMeta` (including `side` and `distance`), and area-weighted centroid.

### 4.3 Long-Point Cut Anchoring & Compound Angle Normals

**Compound Miter Saw Normal Convention:**
- For a **crosscut** (`miter` $\alpha$ = turntable angle across the wide face around `Y`; `bevel` $\beta$ = blade tilt through thickness around `Z`):
  $$\hat{n}_{\text{cut}} = R_Y(\alpha) \cdot R_Z(\beta) \cdot (1, 0, 0)^T = (\cos\alpha\cos\beta,\; \sin\beta,\; -\sin\alpha\cos\beta)$$
  *(Already unit length; models a standard compound miter saw where apparent bevel on the face edge is $\operatorname{atan}(\tan\beta / \cos\alpha)$.)*
  Flip sign to $-\hat{n}_{\text{cut}}$ when cutting `from right`.
- For a **rip cut** (`bevel` $\beta$ around grain axis `X`):
  $$\hat{n}_{\text{rip}} = R_X(\beta) \cdot (0, 0, 1)^T = (0,\; \sin\beta,\; \cos\beta)$$
  Flip sign to $-\hat{n}_{\text{rip}}$ when cutting `from front` (so `<partA>` is the `maxZ` front side).
- **Flat-Board Roll Rotation (`rollDeg ∈ {0, 90, 180, 270}`):** Because boards stay visually flat in stock space during Cut Editor preview, every saw cut plane normal is rotated into flat-board stock coordinates by `rotateVecAroundX(sawNormal, -rollDeg)` (using exact integer `cos`/`sin` values for multiples of `90°` to avoid floating-point drift):
  - For `crosscut` and `trim`, `boardNormal = R_X(-rollDeg) · sawNormal` anchored along `'x'`. Four `trim left -1 3/4" miter 45` cuts separated by `roll` on a `4x4` hit all four distinct faces (`+Z`, `+Y`, `-Z`, `-Y`) and meet cleanly at the exact center apex `(0, 1.75", 1.75")`.
  - For `rip`, `boardNormal = R_X(-rollDeg) · sawRipNormal`: at `0°` (`front` → `maxZ - w`, `back` → `minZ + w`) and `180°` (`front` → `minZ + w`, `back` → `maxZ - w`) cuts anchor along `'z'`; at `90°` (saw `+Z` maps to board `+Y`, so `front` → `maxY - w`, `back` → `minY + w`) and `270°` (saw `+Z` maps to board `-Y`, so `front` → `minY + w`, `back` → `maxY - w`) cuts anchor along `'y'` (`anchorCutPlane(..., 'y', targetY)`) to resaw board thickness. Every cut face records `cutMeta.rollDeg = piece.rollDeg`.

**Continuous Long-Point Anchoring (Seamless across Positive, Zero, and Negative `trim` Offsets):**
To guarantee that `<partA>` has an exact **long-point overall extent** equal to `dist` (matching shop tape-measure measurements and the Cut List Optimizer's `cutLength`):
- For `crosscut <dist> from left` (or `trim left <dist>`): let $x_{\text{start}} = \min_{v \in \text{piece}} v.x$. Place the cut plane so its **maximum X intersection** across the piece's cross-section equals $x_{\text{target}} = x_{\text{start}} + \text{dist}$:
  $$d = \max_{v \in \text{cross-section corners at } x_{\text{target}}} (\hat{n}_{\text{cut}} \cdot v)$$
  When `dist = 0"` on `trim left 0" miter 15`, $x_{\text{target}} = x_{\text{start}}$ and the plane passes smoothly through the exact leading corner(s) at `minX` with zero discontinuity. When `dist < 0` with a non-zero angle (e.g., `trim left -2.5" miter 45` on a `2x4`), $x_{\text{target}}$ lies outside `minX` so only the angled sweep across the board's width/thickness intersects the corner, cleanly producing a dog-ear chamfer.
- Symmetrically for `from right` (`trim right`): let $x_{\text{start}} = \max_{v \in \text{piece}} v.x$, $x_{\text{target}} = x_{\text{start}} - \text{dist}$, and anchor $d$ at the extreme vertex of the cross-section at $x_{\text{target}}$ along $-\hat{n}_{\text{cut}}$.
- Symmetrically for `rip <width> from front|back`: anchor $d$ so the long-point width of `<partA>` along `Z` equals `width`.

### 4.4 Bridging Logical Faces to Three.js Rendering & Picking

When converting `ConvexPart` to a `THREE.BufferGeometry`:
- Each convex `Face` with $m$ vertices is fan-triangulated into $m - 2$ triangles: `(v0, v1, v2), (v0, v2, v3), ...`.
- Store a parallel array `triangleToFaceId: string[]` on `mesh.userData`.
- When Three.js `Raycaster` hits triangle `hit.faceIndex`, `mesh.userData.triangleToFaceId[hit.faceIndex]` resolves the exact logical `Face` in $O(1)$ time.
- Highlighting Face A or Face B renders a translucent overlay polygon (`THREE.Mesh` with `polygonOffset`) and perimeter loop directly from `face.vertices`, plus a `THREE.ArrowHelper` starting at `face.centroid` (area-weighted) along `face.normal`.
- Rendered wireframe creases and pickable logical edges (`extractPartCreaseEdges` / `buildPartEdgesGeometry`) cancel coplanar cell-split seams on non-convex joinery parts via 2D plane-group edge merging and signed-winding sweep-line cancellation (handling arbitrary T-junctions and partial overlaps), so flat board faces opposite dados, grooves, and cutouts render cleanly without internal lines across Assembly View, Cut Editor, and PDF exports.

---

## 5. 3D Assembly Interaction, Alignment, Measurement & Interference

### 5.1 Coordinate System, Instance Model & Dual-Camera Projection

- **World Space:** Right-handed Y-up (`X/Z` = workshop floor at `Y = 0`, `+Y` = vertical up).
- **Assembly Instance:**
  ```ts
  export interface FacePaint {
    color: string;        // Normalized lowercase "#rrggbb"
    translucency: number; // 0 = solid opaque paint, 0.5 = wood stain, 1 = bare wood
  }

  export interface PartInstance {
    id: string;                // UUID
    label: string;             // e.g., "leg #4"
    partId: string;            // References ConvexPart.id from Cut Editor
    position: [number, number, number];       // World-space inches (of part center)
    quaternion: [number, number, number, number]; // [x, y, z, w]
    facePaints?: Record<string, FacePaint>;   // Optional per-face paint/stain map
  }
  ```
- Storing rotation as a **unit quaternion** avoids gimbal lock when combining arbitrary rotations with face-alignment operations. Euler angles (`XYZ` degrees) are derived on the fly strictly for Inspector display/edits.
- Newly spawned instances (via both Parts Library `+ Add` clicks and viewport drag-and-drop) are placed by `findClearFloorSpawnPosition`: they compute their world-space `minY` and offset `position.y += -minY` so they rest cleanly on the floor (`worldMinY === 0`), and ensure every existing instance in the assembly has at least `4"` horizontal `XZ` AABB Euclidean clearance (`Math.hypot(gapX, gapZ) >= 4"`), guaranteeing both `>= 4"` 3D clearance and zero geometric overlap. If the preferred floor position (origin `[0, 0, 0]` for `+ Add`, or the dropped floor point for drag-and-drop) is already clear, it is used directly; otherwise the nearest clear floor position around the preferred point (preferring `+Z` front on ties) is selected. The Inspector's **`Drop to Floor (Y=0)`** button applies the same vertical `minY = 0` offset after any rotation.
- **Perspective / Orthographic Projection Toggle (`Persp | Ortho`), Standard Camera Views (`Home (0)` / `Top (1)` / `Front (2)` / `Right (3)` / `Normal (N)`), Session Camera Persistence, 300ms Smooth Camera Transitions & Orbit Pivot Sphere:** `AssemblyScene` maintains a paired `THREE.PerspectiveCamera` and `THREE.OrthographicCamera` sharing a single `activeCamera` reference used by `OrbitControls`, `TransformControls`, raycasting, dragging, and badge projection. Switching from perspective to orthographic computes `halfH = (dist * tan(fov / 2)) / perspZoom` at `orbitControls.target` and sets `left/right/top/bottom` accordingly; switching back restores the equivalent camera distance from `currentHalfH / tan(fov / 2)`. The active camera pose, target, projection mode (`perspective` | `orthographic`), and orthographic frustum half-height (`assemblyCamera`) are persisted in session store state across mode switches (`W`/`E`/`A`/`L`) and restored cleanly on return without overwriting with an auto-fit jump, resetting automatically when a new, opened, or Gallery project loads. Shared 8-corner view-space framing (`src/viewport/cameraPresets.ts`) powers **`Top (1)`** (`+Y` with `+1e-3` Z offset so `OrbitControls` stays gimbal-free with `+X` right and `+Z` down), **`Front (2)`** (`+Z` with `+X` right, `+Y` up), and **`Right (3)`** (`+X` with `-Z` right, `+Y` up) across both Assembly (respecting active `Explode (X)` bounds and synchronizing both `PerspectiveCamera` and `OrthographicCamera` frustums) and Cut Editor (`CutPreviewScene`). **`Look Normal to Face (N)`** (`activeTool: 'look-normal'`) highlights hovered logical faces with an amber overlay + outward normal arrow and transitions the camera target to the picked part's displayed world center along the face's outward world normal (`applyHorizontalGimbalGuard` tilting `|normal.y| > 0.999` by `+1e-3` along `+Z`) while strictly retaining current camera distance and effective orthographic frustum half-height. Pure transition math (`src/viewport/cameraTransitions.ts`) drives **`300 ms`** cubic ease-out (`1 - (1 - t)^3`) interpolation of target, spherical unit direction (with deterministic perpendicular orbit axis fallback for exact `180°` antiparallel flips), camera distance, and orthographic frustum half-height across both `AssemblyScene` and `CutPreviewScene` (initial mount framing remains instant with `animate: false`; any user orbit/pan/zoom, pointerdown, wheel, projection toggle, or new view command immediately cancels an in-flight transition, and `OrbitControls` damping is flushed cleanly on every frame so there is zero drift after settle). Viewport resize and **`Home (0)`** (`resetView()`) synchronize both cameras so toggling projection never causes a zoom jump. Both interactive 3D viewports (`AssemblyScene` and `CutPreviewScene`, never `PdfRenderer`) render a subtle translucent non-raycastable sphere (`src/viewport/orbitPivot.ts`: `SphereGeometry(1, 20, 14)`, `MeshBasicMaterial` `#E08E45`, `opacity: 0.35`, `depthWrite: false`, `raycast = () => {}`) positioned at `OrbitControls.target` each frame and scaled dynamically to `0.012 × halfFrustumHeight` (`~5px` screen radius, clamped to `[0.08, 3.0]"`), excluded from bounding-box framing and disposed cleanly on unmount.
- **Assembly Explode View (`Explode (X)` / `computeAssemblyExplodeOffsets`):** Toggling **`Explode (X)`** (button or `X` shortcut, ephemeral `assemblyExploded` viewport state that is never persisted to `.knifeline.json` and never alters Cut List / PDF output) computes deterministic display-only offsets (`Vec3`) without mutating `PartInstance.position`: radial outward expansion from the overall assembly centroid (`0.55 * (p_i - C)` with deterministic `+Y`/golden-angle fallback for centroid-coincident parts), followed by an iterative pairwise AABB separation pass (`minGap = 2.5"`) with floor clamping (`displayMinY >= 0`) so tightly mated joints open clean gaps exposing every hidden face and edge. Face/edge highlights, `ArrowHelper`s, floating screen badges, and `Measure (D)` 3D witness lines render at displayed coordinates while every editing/inspection action (`Move`, `Rotate`, `Parallel`, `Mate`, `Flush`, `Auto-Mate`, and `Measure` distance/angle readouts, tagged `(assembled)`) operates strictly on the true assembled `PartInstance` coordinates.

### 5.2 Command-First UX & Dragging (`XZ` Floor Plane / `Shift`-Y Vertical / `Ctrl` Screen Plane)

- **Command-First State Machine:** `activeTool: AssemblyTool | null` starts at `null` (idle/select mode). Clicking a part while idle selects it; dragging on the canvas orbits freely. Activating a tool (`G` Move, `R` Rotate, `P` Parallel, `M` Mate, `F` Flush, `D` Measure, `C` Paint, `N` Look Normal, or `K → P/M/F/I` permanent constraints) enters that mode until the user cancels (`Escape`, `Space`, `Enter` for Paint, or empty-canvas click with `< 5px` pointer travel) or completes a 2-face alignment (`P`/`M`/`F`) or 1-click `Fix (I)` toggle, which automatically applies and returns `activeTool` to `null`.
- **Per-Instance Face Painting & Wood Stain Blending (`Paint [C]`):** Clicking a face in Paint mode (`paintInstanceFace`) collects every coplanar sub-face on that exact oriented plane (`collectCoplanarFaceIds`: `dot > 0.9999`, `|d1 - d2| < 1e-4`) so dadoed/grooved flat board faces paint cleanly as one surface, pushes 1 Assembly undo snapshot, and updates `inst.facePaints` on only that instance while keeping `activeTool === 'paint'` active. `buildPartGeometryWithPaints` emits multi-material `BufferGeometry` groups (material index `0` = bare wood, `1..K` = deduplicated `(color, translucency)` finishes) with part-origin planar UVs for seamless grain across coplanar sub-faces. `createPaintedWoodTexture` and the shared `WoodPaintMaterialCache` (`src/viewport/woodTexture.ts`, reused by both `AssemblyScene` and `PdfRenderer`) blend paint over procedural lumber or Baltic birch plywood textures using an opaque multiply + source-over wash (zero alpha-sorting artifacts, solid micro-textured finish at `0%`, crisp wood stain at `1%–99%`, bare wood at `100%` or in Clear mode). Temporary hiding (`Y`) overrides `mesh.material` cleanly with the 10% ghost material and restores painted material arrays on unhide.
- **Right-Click Face & Edge Picking Menu (`PickMenuCandidate` & `AssemblyScene.setPickMenuPreview`):** A clean right-click (`< 5px` pointer travel on `pointerup`, strictly preserving right-drag `OrbitControls` orbiting) opens a floating picking menu (`data-testid="assembly-pick-menu"`) in idle mode and across all Assembly tools (`Move`, `Rotate`, `Parallel`, `Mate`, `Flush`, `Fix`, `Measure`, `Normal`). Holding `Shift` switches from faces to crease edges (`Shift + Right-Click`).
  - **Candidate Collection (`queryPickMenuCandidatesAtClient`):** Evaluates every instance at its currently displayed world transform (assembled or `Explode [X]`) in both Perspective and Orthographic cameras. Face mode intersects the world ray against all logical `part.faces` with `backfaceCulling = false` (capturing front, back, and deeply occluded faces) plus nearby faces within `12px` screen radius, tagging `facing` (`front` | `back`), `occluded`, cut origin (`Miter 15° cut`, `Dado floor`, `End cut`, etc.), and world orientation (`Top`, `Bottom`, `Front`, `Back`, `Left`, `Right`, `Angled`). Edge mode collects crease edges within `14px` screen radius, sorted by proximity and front-to-back depth with axis/length labels.
  - **Offset Layout & X-Ray 3D Normal Arrow Preview:** The menu automatically offsets `+28px X, +18px Y` from the click point (flipping left/up near viewport edges) so it never covers the hovered 3D geometry. Hovering any entry renders a non-pickable x-ray preview (`depthTest: false`, `renderOrder = 8–9`): sky-blue translucent face fill + perimeter `LineLoop` plus a camera-distance-scaled amber-gold 3D outward-normal arrow (`base sphere + shaft + cone`), or a thick `LineSegments2` + endpoint spheres for edges. Left-clicking an item dispatches it to the active tool (`pickFace`, `pickEdge`, `lookNormalToFace`, `applyFixToolToInstance`, or `selectInstance`); right-clicking the menu itself, pressing `Escape` (without cancelling the active tool), left-clicking outside, orbiting/zooming, or switching tools dismisses the menu and disposes the 3D preview.
- **Horizontal Drag (`Move (G)`, default):**
  1. On pointer-down on a part, compute ray-mesh hit point $p_0$ and record starting position $P_0$.
  2. Intersect cursor ray with horizontal plane $\Pi_{\text{horiz}} : y = p_0.y$.
  3. **Grazing-Angle Guard:** If the ray-plane intersection parameter $t \le 0$ or $|\text{ray.dir}.y| < 0.05$ (camera nearly level with the floor), ignore the unstable intersection (and clamp per-drag delta) so the part can never teleport behind the camera or to infinity.
  4. Apply displacement $\Delta = (p_t.x - p_0.x,\; 0,\; p_t.z - p_0.z)$ to $P_0$ (snapped to Grid Snap step $s$ if enabled).
- **Vertical Drag (`Shift` held — seamless mid-drag toggling):**
  1. Re-anchor $(p_0, P_0)$ on **both** modifier `keydown` **and** `keyup` mid-drag so switching between `XZ`, `Shift` vertical, and `Ctrl` screen-plane movement never jumps (`Shift` takes precedence if both `Shift` and `Ctrl` are held).
  2. Define a vertical drag plane $\Pi_{\text{vert}}$ through $p_0$ with horizontal camera-facing normal:
     - Let $h = (\text{camFwd}.x,\; 0,\; \text{camFwd}.z)$.
     - **Top-Down Guard:** If $\|h\| < 10^{-3}$ (looking straight down), fall back to $\hat{n}_{\text{cam}} = \text{normalize}(\text{camRight} \times (0, 1, 0))$ (or `(0, 0, 1)`), eliminating any `0/0` `NaN` corruption.
     - Otherwise $\hat{n}_{\text{cam}} = h / \|h\|$.
  3. Intersect cursor ray with $\Pi_{\text{vert}}$ (rejecting $t \le 0$), apply only $\Delta = (0,\; p_t.y - p_0.y,\; 0)$ (grid-snapped if enabled), and draw a dashed vertical drop line + floor ring to `Y = 0` with a live `ΔY` badge.
- **Camera Screen-Plane Drag (`Ctrl` held — `src/viewport/dragMath.ts`):**
  1. Define the camera-parallel screen plane $\Pi_{\text{screen}}$ passing through grab point $p_0$ with unit normal $\hat{n}_{\text{screen}} = \text{computeScreenDragPlaneNormal}(\text{camFwd})$:
     - **Principal-Axis Snap Tolerance ($0.15^\circ$):** If $|\text{camFwd}_k| \ge \cos(0.15^\circ)$ for any principal axis $k \in \{X, Y, Z\}$ (capturing the `Top` preset's $+10^{-3}$ Z gimbal-safety offset at $\approx 0.057^\circ$), snap $\hat{n}_{\text{screen}}$ to that exact unit principal axis so **Top** strictly locks $\Delta Y = 0$ (`Screen Plane (XZ)`), **Front** strictly locks $\Delta Z = 0$ (`Screen Plane (XY)`), and **Right** strictly locks $\Delta X = 0$ (`Screen Plane (YZ)`).
     - At any oblique camera angle $> 0.15^\circ$, use the exact normalized $\text{camFwd}$ (`Screen Plane (3D)`), tracking 1:1 parallel to the screen across `X`, `Y`, and `Z`.
  2. Intersect the cursor ray (in either Perspective or Orthographic projection, respecting active `Explode (X)` offsets) with $\Pi_{\text{screen}}$ (rejecting $t \le 0$), project $(p_t - p_0)$ strictly perpendicular to $\hat{n}_{\text{screen}}$, and clamp excessive deltas.
  3. **Selective Grid Snap:** When Grid Snap is enabled, snap resulting world coordinates strictly on axes that have non-zero movement on $\Pi_{\text{screen}}$ (leaving locked perpendicular axes untouched even if off-grid: `Y` untouched in Top, `Z` untouched in Front, `X` untouched in Right; snapping all three `X, Y, Z` at oblique angles).
  4. Suppress `OrbitControls` (`controls.enabled = false` + capture-phase `stopImmediatePropagation`) and `contextmenu` during active `Ctrl+Drag`, and display a compact live `Screen Plane (XY|XZ|YZ|3D)` indicator badge.

### 5.3 Explicit Alignment Tools: `Parallel`, `Mate`, and `Flush`

Given **Face A** on Moving Instance $M$ (world outward normal $\hat{n}_A$, area-weighted world centroid $c_A$) and **Face B** on Target Instance $T$ (world outward normal $\hat{n}_B$, world centroid $c_B$):

#### Core Minimal-Dimension Rotation Helper: `computeShortestArcRotation(nA, targetDir, options?)`
Computes the minimal-dimension quaternion $q_{\Delta} \in SO(3)$ taking $\hat{n}_A \mapsto \hat{t}$ with **zero unwanted roll/twist** and full respect for already-satisfied constraints:
- **Locked-Normal 1-DOF Rotation (`options.lockedNormals`):** When the moving part already satisfies a prior constraint locking a face normal $\hat{u}_{\text{lock}}$ (and $\hat{n}_A \cdot \hat{u}_{\text{lock}} \approx \hat{t} \cdot \hat{u}_{\text{lock}}$), rotates strictly around $\hat{u}_{\text{lock}}$ (1 degree of freedom) so adding a second constraint never breaks or twists the first.
- **Clean 180° Flip (`d < -1 + 1e-6`):** Prefers a clean perpendicular principal axis (choosing a locked normal if perpendicular, else the part's world-space principal axes or world `+Y` for horizontal boards so boards spin cleanly flat rather than flipping upside down).
- **Single-Axis Angled Alignment (`options.localAxes`):** When aligning two angled/mitered faces where a single clean rotation around one of the part's world-space principal axes (or world axis) achieves $\hat{n}_A \mapsto \hat{t}$ within `125°`, prefers that clean single-axis turn over an oblique compound tilt.
- **Shortest-Arc Fallback:** Otherwise uses the unique geodesic shortest-arc rotation $\hat{u} = \text{normalize}(\hat{n}_A \times \hat{t})$, $\theta = \arccos(\operatorname{clamp}(\hat{n}_A \cdot \hat{t}, -1, 1))$, $q_{\Delta} = \operatorname{AxisAngle}(\hat{u}, \theta)$ (or Identity when $d > 1 - 10^{-6}$).
- **Pivot around Face A's centroid** $c_A$ (rotates in place without swinging across the scene):
  $$q_{\text{new}} = \text{normalize}(q_{\Delta} \cdot q_{\text{old}}), \qquad P_{\text{new}} = c_A + q_{\Delta} \cdot (P_{\text{old}} - c_A)$$

#### Three Immediate 2-Click User Tools

| Tool | Target Normal $\hat{t}$ | Translation Along $\hat{n}_B$ | Workshop Use Case |
| --- | --- | --- | --- |
| **`Parallel (P)`** | Nearest parallel (`resolveParallelMode`: $+\hat{n}_B$ if $\hat{n}_A \cdot \hat{n}_B \ge 0$ else $-\hat{n}_B$); 4s **`Flip 180°`** toast toggles between $-\hat{n}_B$ and $+\hat{n}_B$ | None | Match two faces' angle with the smallest rotation while keeping current separation |
| **`Mate (M)`** | Face pair: Opposing ($-\hat{n}_B$, face-to-face); Edge pair: **Zero rotation** | Face pair: $\Delta P = \big((c_B - c_A') \cdot \hat{n}_B\big)\,\hat{n}_B$; Edge pair: pure perpendicular shift or closest-point snap | Butt a leg against a beam, join apron to leg, or align two parallel miter/corner edges coincident without twisting |
| **`Flush (F)`** | Co-directional ($+\hat{n}_B$, same-side) | $\Delta P = \big((c_B - c_A') \cdot \hat{n}_B\big)\,\hat{n}_B$ | Align two outer faces flush on the same plane without flipping |

Clicking Face B (or `Shift+Click`ing Edge B) on a different part immediately executes the alignment, pushes a single undo snapshot, selects the moved part, and clears both `activeTool` and active picks. Translation in face-to-face **Mate** and **Flush** is strictly along $\hat{n}_B$, so the moving part experiences zero lateral sliding parallel to Face B.

#### Edge-to-Edge Coincident Mating (`extractPartEdges` & `mateEdges` inside `Mate (M)`)
To align corners or angled edges cleanly without altering part orientation — while guaranteeing edges never accidentally steal face clicks — `extractPartEdges(part)` deduplicates undirected polygon edges across a `ConvexPart` within `1e-5"` into deterministic `PartEdge` segments (`id`, `start`, `end`, `midpoint`, `direction`, `length`). Logical edges are **strictly Shift-gated** across `Mate (M)` and every other tool (`AssemblyScene` tracks `shiftHeld` live via `keydown`/`keyup`/`window blur` and pointer `event.shiftKey`, immediately re-running hover hit-testing at the last pointer coordinates when `Shift` changes so Face ↔ Edge highlights toggle live without moving the mouse). Without `Shift`, clicking near an edge always selects the Face; when the user **`Shift+Click`s Edge A** on Moving Instance $M$ (snapping within `14px`) and **`Shift+Click`s Edge B** on Target Instance $T$ (strictly targeting other instances' edges within `14px` while `Shift` is held; without `Shift`, face hover is suppressed and the prompt instructs `Edge A selected on <part> — hold Shift and click Edge B on another part`), `mateEdges(moving, edgeA, target, edgeB)` transforms both edges into world space and translates $M$ with **strictly zero rotation** (`result.instance.quaternion` identical to `moving.quaternion`):
- **Parallel edges ($|\hat{d}_A \cdot \hat{d}_B| \ge \cos 0.5^\circ$):** Computes $w = \text{mid}_B - \text{mid}_A$ and applies the pure perpendicular translation $\Delta P = w - (w \cdot \hat{d}_B)\,\hat{d}_B$, making the two edge lines strictly collinear/coincident with minimum displacement and zero longitudinal sliding along the edge (`parallel: true`).
- **Non-parallel edges ($|\hat{d}_A \cdot \hat{d}_B| < \cos 0.5^\circ$):** Computes exact closest points $(q_A, q_B)$ on the two 3D line segments (`closestPointsOnSegments`) and translates by $\Delta P = q_B - q_A$ so the segments meet at their closest point without rotating (`parallel: false`), displaying a brief non-blocking toast (`"Edges aren't parallel — snapped closest points without rotating"`).

### 5.4 Move-Mode Zero-Rotation `Auto-Mate` (`autoMateInstance`)

When positioning parts with `Move (G)`, woodworkers often drag a part close to its final home and want it to snap cleanly against all adjacent faces simultaneously without twisting or spinning. **`autoMateInstance(moving, parts, allInstances, maxDistance = 0.25)`** in `src/geometry/alignment.ts` performs a strictly **translation-only** multi-axis snap:

1. **Candidate Collection:** Compare every face $A$ on `moving` against every face $B$ on every other instance:
   - Require normals to be already parallel within $0.5^\circ$ ($|\hat{n}_A \cdot \hat{n}_B| \ge \cos 0.5^\circ$).
   - Require signed plane offset $|\delta| = |(c_B - c_A) \cdot \hat{n}_B| < 0.25"$ **and** exact 3D face-to-face polygon distance (`measureFaces`) $< 0.25"$ (preventing snaps to distant coplanar faces across the workshop).
   - Classify $\hat{n}_A \cdot \hat{n}_B < 0$ as `'mate'` and $> 0$ as `'flush'`.
2. **Greedy Linearly Independent Multi-Axis Solve (up to 3 Axes):**
   - Sort candidates by smallest $|\delta|$ (breaking ties in favor of `'mate'` over `'flush'`, then smallest 3D face distance).
   - Iteratively accept up to 3 candidates whose target normals are linearly independent ($|\hat{n}_i \cdot \hat{n}_0| \le 0.999$ for axis 2; $|\hat{n}_2 \cdot \text{normalize}(\hat{n}_0 \times \hat{n}_1)| \ge 0.05$ for axis 3).
   - At each step, solve the exact minimum-norm linear system $\hat{n}_i \cdot \Delta P = \delta_i$ (locking already-coplanar constraints with $|\delta| \le 10^{-5}"$ to `0` so previously mated axes never drift).
   - Accept the constraint only if the combined translation satisfies $\|\Delta P\| < 0.25"$.
3. **Output:** Applies $P_{\text{new}} = P_{\text{old}} + \Delta P$ with `quaternion` strictly untouched, pushes 1 undo snapshot when $\|\Delta P\| > 10^{-6}"$, and returns counts of applied mates/flushes plus `totalMoveDistance` for inline feedback in the Move Assist sidebar.

### 5.5 Exact 3D Face Measurement Tool (`Measure (D)`)

`measureFaces(faceA, instA, faceB, instB)` in `src/geometry/measurement.ts` computes the exact 3D geometric relationship between any two convex polygon faces (on the same part or across different parts):

- **Angles:**
  - Outward normal angle: $\theta_{\text{normal}} = \arccos(\operatorname{clamp}(\hat{n}_A \cdot \hat{n}_B, -1, 1)) \in [0^\circ, 180^\circ]$.
  - Acute dihedral plane angle: $\theta_{\text{plane}} = \arccos(|\hat{n}_A \cdot \hat{n}_B|) \in [0^\circ, 90^\circ]$ (with supplementary angle $180^\circ - \theta_{\text{plane}}$ shown in the UI).
  - Parallel classification (within $0.05^\circ$): `'codirectional'`, `'opposing'`, or `'none'`.
- **Exact Closest Euclidean Distance & Witness Points (`pointA`, `pointB`):**
  1. **Polygon–Polygon Overlap / Line Intersection:** For non-parallel planes, intersects both polygon boundaries with the opposite plane along $\hat{n}_A \times \hat{n}_B$ and finds closest points on the resulting collinear segments. For strictly parallel planes, projects both convex polygons into Plane A's 2D orthonormal basis, clips via 2D Sutherland-Hodgman (`clipConvexPolygon2D`), and uses the overlap centroid to produce a centered perpendicular witness pair.
  2. **Vertex-to-Face Orthogonal Projections:** Projects every vertex of A onto Plane B (and vice versa) and checks inclusion via CCW inward edge half-planes (`isPointInConvexPolygon`).
  3. **All Edge-to-Edge 3D Segment Pairs:** Evaluates exact 3D segment–segment closest points across all edge pairs (choosing overlap midpoints for parallel overlapping edges).
  4. **Zero-Distance Snapping:** Distances $\le 10^{-10}"$ snap cleanly to exact `0"` with shared midpoint witness.
- **3D Visuals & Lifecycle:** Renders an amber-to-cyan dashed 3D `THREE.Line` (`depthTest: false`, non-raycastable) between `pointA` and `pointB` with spherical witness dots (or a single cyan contact dot when touching). Stays active after picking two faces until cancelled (`Esc`, `Space`, `Clear`, empty-canvas click) or until clicking another piece (which exits Measure and selects that piece); pressing `D` or clicking `Measure (D)` while picks/results are shown clears picks and immediately starts a new measurement.

### 5.6 Always-On 3D Convex-Cell SAT Interference Overlay (`src/geometry/interference.ts`)

Because every placed part is represented as one or more disjoint watertight convex cells (`getPartCells(part)`), exact solid interference between any pair of instances — including non-convex dadoed, half-lapped, notched, and bridle-jointed boards — is computed in pure TypeScript with zero false positives:

1. **Shrunk-AABB Broad-Phase:** Precompute world-space AABBs for all instances (and per-cell world AABBs for multi-cell parts) and skip any part or cell pair whose axis overlaps do not strictly exceed `INTERFERENCE_AABB_EPS = 1e-3"` — immediately rejecting separated, mated, flush, or cleanly interlocking joints in $O(1)$.
2. **Cell-Level SAT & Sequential Half-Space Clipping:** For candidate overlapping cell pairs $(C_A, C_B)$, run a Separating Axis Test (SAT) across face normals and edge cross-products to cull disjoint pairs fast, then clip Cell $A$ sequentially through every outward world half-space of Cell $B$ using `clipPartByHalfSpace`.
3. **Volume Filter:** Compute exact overlap cell volume via the divergence theorem (`computePartVolume`) and discard grazing/coplanar/edge-only contacts with `volume <= INTERFERENCE_VOLUME_EPS` (`1e-4` cu in). This guarantees **zero false positives** on flush/mated joints, shelves seated inside dados/rabbets, interlocking half-laps, and tenons seated inside bridle forks.
4. **Always-On Rendering:** `AssemblyScene` rebuilds the interference overlay group on every scene sync, assigning uniform world-space triplanar/box UVs (`applyWorldBoxUVs`) to each overlap mesh, rendering a seamlessly tileable `#EF4444` diagonal crosshatch texture over a translucent red fill plus `#EF4444` edge outlines (`depthTest: false`, `depthWrite: false`, `renderOrder: 20–21`, `raycast = NOOP_RAYCAST`).

### 5.7 Opt-In Permanent Assembly Constraints (`src/assembly/constraints.ts`)

Normal-mode `Parallel [P]`, `Mate [M]`, and `Flush [F]` remain fast single-shot alignments that never mutate `assemblyConstraints`. When a user wants joints to update automatically across parametric Drawing or Cut Script edits, entering the Vim-style **`Constraint [K]`** submode (`K` + `P`/`M`/`F`/`I`) records an ordered `AssemblyConstraint` (`parallel`, `mate`, `flush`, `mate-edge`, or `fix`) persisted in `assembly.constraints` (optional in `schemaVersion: 1`):

- **Fix Anchor Constraints (`kind: 'fix'`, `K → I` or Inspector `Fix Position` / `Fixed` toggle):** Anchors a part instance during constraint replay without blocking manual repositioning (`Move`, `Rotate`, `Inspector` inputs, `Drop to Floor`, `Auto-Mate`). During replay, fixed instances act as stationary anchor roots: BFS anchor-distance routing (`computeFixedAnchorDistances`) automatically moves the less-anchored part toward the fixed anchor chain — so manually moving a fixed anchor drags every dependent constrained part along with it, while adding or replaying a constraint where a fixed part is picked first keeps the fixed part stationary. Constraints linking two fixed parts that are not already satisfied are flagged `'conflict'`.
- **Geometric Face & Edge Signatures:** Because `Face.id` is ephemeral across Cut Script re-evaluations, each face/edge constraint stores resilient part-local geometric signatures (`AssemblyFaceSignature` with `origin`, `localNormal`, `localCentroid`, and normalized bbox centroid; `AssemblyEdgeSignature` with `localStart`, `localEnd`, `localMidpoint`, and normalized bbox midpoint). `resolveFaceSignature` matches the best face with $\hat{n} \cdot \hat{n}_{\text{sig}} \ge 0.85$ (surviving length changes, line-number shifts, and up to ~31° miter/bevel edits, breaking ties by `origin` and normalized bbox centroid); `resolveEdgeSignature` matches the best edge with $|\hat{d} \cdot \hat{d}_{\text{sig}}| \ge 0.85$ and closest perpendicular normalized midpoint.
- **Deterministic Multi-Pass Replay (`replayAssemblyConstraints`):** Runs up to 6 passes in list order whenever Drawing variables change, Cut Script re-evaluates, an instance moves/rotates/drops/auto-mates, or constraints are added/reordered/swapped/toggled/deleted, stopping early once $\max \|\Delta P\| < 10^{-4}"$ and $\max \|\Delta q\| < 10^{-4}$. Missing instances, parts, faces, or edges are marked `'broken'`; non-converging cycles or mutually contradictory constraints (including unsatisfied fixed-to-fixed pairs) are marked `'conflict'`. Deleting an instance prunes constraints referencing it, and scoped Assembly undo/redo snapshots both `instances` and `assemblyConstraints` atomically.
- **Sidebar & 3D Hover Highlight:** The left sidebar `CONSTRAINTS` panel displays overall solve status (`Solved` / `Broken` / `Conflict`), per-row reorder (`↑`/`↓`), direction swap (`⇄`, omitted for `Fix`), and delete (`×`), while hovering any row invokes `AssemblyScene.setConstraintHighlight` to highlight the moving face/edge in warm amber (`#E08E45`) and anchor face/edge in crisp cyan (`#38BDF8`), or an emerald translucent shell + edge outline (`#10B981`) for `Fix` constraints.

### 5.8 Fastener-Agnostic Assembly Health Checks (`src/geometry/assemblyHealth.ts`)

Because Knifeline models exact watertight 3D polyhedra, grain direction (`local +X`), joinery features (`dado`, `groove`, `cutout`), and stock profiles — without modeling screws, glue, brackets, or live loads — `analyzeAssemblyHealth(parts, instances)` in `src/geometry/assemblyHealth.ts` runs in `< 10 ms` on true **assembled** transforms (even while `Explode [X]` is active) using a strict confidence hierarchy that avoids false-positive nagging while catching real geometric and structural defects:

- **Tier A — Purely Geometric & Physical Facts (`error` / `warning`):**
  - **Solid Interference (`interference`, Red):** Cell-pair solid overlap `> 1e-4 in³` via `computeAssemblyInterferences`.
  - **Floating / Disconnected Parts (`floating-part`, Amber):** Contact-graph (`dist <= 0.05"`) components hovering above `assemblyMinY + 0.05"`.
  - **Unintended Gaps & Angled Wedge Gaps (`wedge-gap`, `narrow-gap`, Amber):** End-grain faces meeting at `5°–35°` with a `>= 0.08"` wedge gap, or opposing parallel faces separated by `0.02"–0.35"` across `>= 0.25 in²` (respecting `1/2"` drawer-slide clearances and uniform slat/picket arrays).
  - **Blocked & Unused Joinery Channels (`blocked-joinery` Amber / `unused-joinery` Sky-Blue Tip):** 6-plane world OBB clipping against neighbor cells detecting boards blocking across a dado/groove or joinery channels with no seated mating part.
  - **Static Tip-Over Envelope & Compact Overhang (`tip-over-com`, `compact-overhang`, Amber):** Exact signed-tetrahedra uniform-density Center of Mass projected against the 2D XZ convex hull of floor-contact vertices (`y <= minY + 1/16"`), plus compact-stool (`H <= 24"`, base `<= 24"`) top overhang detection (`> 1/4"`) while permitting normal table overhangs.
  - **Rocking / Tilted Feet (`rocking-foot`, Amber):** One of `>= 3` floor legs hovering `1/16"–3/4"` above `minY`, or bottom foot faces tilted `> 5°` off horizontal.
  - **Unsupported Spans, Cross-Grain Cantilevers & Mid-Span Beam Notching (`long-unsupported-span`, `cross-grain-cantilever`, `mid-span-notch`, Amber):** Clear unsupported spans exceeding `28"` (`1x`) or `40"` (`2x`), cross-grain overhangs `> 2.0"`, or `>= 35%` vertical depth notches in the middle `50%` of a `>= 16"` unsupported span.
- **Tier B — Contact-Graph & Grain-Physics Advisories (`warning` / `info`, fastener-honest phrasing):**
  - **End-Grain Butt Joints (`hard-to-fasten-butt` Amber / `end-grain-butt` Sky-Blue Tip):** Unbacked end-grain contacts with no interlocking joinery or nearby cleat (`<= 4"`), upgraded to amber when geometry leaves no clean screw path (deep mating board `> 3"`, narrow `< 1.25"` face, or flush mitered butt).
  - **Shear-Only Gravity Load Path (`shear-only-load`, Sky-Blue Tip):** Elevated horizontal members (`y > 6"`, `L >= 10"`) unreachable from the floor via direct vertical wood-on-wood bearing contacts.
  - **Racking / Unbraced Frames (`racking-risk`, Amber):** Slender unbraced legs (`H / w > 10`, `H >= 12"`) or open 4-bar / thin-wall box frames in XY or ZY projection lacking a lower stretcher, diagonal brace, or shear back panel.
  - **Diagonal Brace Angle & Hinge-Side Tip (`shallow-diagonal-brace` Amber / `single-brace-hinge-tip` Sky-Blue Tip):** Diagonal frame braces `< 42°` or `> 72°` from horizontal, plus compression hinge-side reminder on single-brace frames.
  - **Cross-Grain Wood Movement (`cross-grain-movement`, Sky-Blue Tip):** Perpendicular grain contact spanning `>= 8"` across solid-wood stock (`isNominal` or `t >= 5/8"`, automatically exempting dimensionally stable `material === 'plywood'` panels), advising slotted holes or Z-clips when both parts are solid wood.
  - **Plywood-Aware Span & Shear Stability:** Plywood shelves and panels (`material === 'plywood'`) use sheet-goods stiffness thresholds in `long-unsupported-span` and are recognized as rigid shear diaphragms that prevent `racking-risk` on casework backs (e.g., `Dado & Rabbet Bookshelf`) and sheet tabletops/shelves (e.g., `Parametric Shop Table`).
- **Non-Intrusive Assembly HUD & On-Hover 3D Overlays (`AssemblyView.tsx` & `AssemblyScene.ts`):**
  - Top-right **`Health [H]`** pill right next to `Dims [B]` (`Health ✓` emerald when 0 errors & 0 warnings, with subtle sky-blue `· N` tip indicator when tips exist; amber count for warnings; red count for errors).
  - Floating **Assembly Health Popover** (`H` to toggle, `Esc` to close when idle, displaying an `(assembled)` tag when `Explode [X]` is active) grouped into 3 collapsible buckets: **Interference** *(Red, expanded)*, **Geometry & Stability** *(Amber, expanded)*, and **Joinery & Craft Tips** *(Sky-Blue, collapsed by default)*.
  - **Interactive 3D Hover Highlights (`AssemblyScene.setHealthHighlight`):** Zero persistent viewport clutter — hovering any issue card renders ONLY that issue's non-pickable (`NOOP_RAYCAST`, `renderOrder = 7`) severity-colored overlay (translucent shell + crisp edge outlines following each offending part's current displayed transform, plus assembled world-space highlight polygons, thick gap/plumb-bob segments with endpoint spheres, cavity prism faces, or point markers). Clicking any issue card immediately selects the primary offending `PartInstance` in the Inspector.

---

## 6. Cut-List Optimization Engine (1D Stock-Unit Lumber + 2D Guillotine Plywood Sheets)

The Cut List answers one practical question: *"What raw lumber and plywood sheets should I buy at the store, and where do I make each cut to waste the least wood — without breaking apart lumber pieces that share angled cuts, and using real table-saw / track-saw guillotine cuts for sheet goods?"*

### 6.1 Demand Collection, End-Cut Metadata & True Top-Down Outlines

- Walk every `PartInstance` currently placed in the **Assembly** (ignoring unused parts or `_`-discarded offcuts in the Cut Editor).
- For each unique instantiated `ConvexPart`:
  - Extract `stockProfile` (e.g., `2x4`), quantized `cutLength = round5(dimensions.length)` (to eliminate IEEE-754 boundary jitter), and `cutWidth = dimensions.width`.
  - **Primary Left/Right End Cuts & Secondary Trims:** Select the primary left (`normal.x < -0.1`) and right (`normal.x > +0.1`) end faces preferring non-negative `origin === 'cut'` faces with largest `|normal.x|` (excluding negative-offset trims so dog-ears and 4-sided pyramid trims never hide the primary square end cut). Any additional angled/chamfer cut faces on the left or right ends are preserved in `secondaryTrims` (with their `rollDeg`) and appended to the Parts Schedule summary (e.g., `Square / 45° miter (+left -2 1/2" 45°M)`).
  - **True Top-Down 2D Shape (`extractTopDownOutline`) & Joinery Overlays (`JoineryOverlay2D[]`):** Project all 3D vertices onto top-down `(X, Z)` (`x ∈ [0, cutLength]` in inches, `z ∈ [0, 1]` normalized across board width) and compute the exact 2D convex hull via Andrew's monotone chain (`outline: OutlinePoint2D[]`). For any cut face tilted through thickness (`|face.normal.y| > 1e-3`, capturing both beveled end cuts and `90°`-rolled miters), collect interior edges of that cut face strictly inside the hull as `bevelLines: BevelLine2D[]` for dashed crease rendering. Every recorded `JoineryFeatureMeta` (`dado`, `groove`, `cutout`) is projected into `joineryOverlays: JoineryOverlay2D[]` (`xMin/xMax`, normalized `zMin/zMax`, `isThrough`, optional `miterDeg`) for crisp dashed overlays on both 1D SVG and PDF board diagrams.
- **Strictly 1D Demand Grouping:** Group demand by `(stockProfile.label, rippedWidthBucket, rippedThicknessBucket)`. Unripped parts group by nominal size (`2x4`, `1x6`). Width-ripped and thickness-resawn (`roll` + `rip`) parts are grouped separately and labeled clearly on the board header and schedule (e.g., `2x4 (rip to 1 1/2")`, `2x4 (rip to 3/4" thick)`) without side-by-side multi-lane nesting in v1.

### 6.2 Indivisible Stock-Unit Grouping

Woodworkers frequently cut multiple parts consecutively from one `stock` block so adjacent miters nest diagonally and share a single saw cut (e.g., two opposing 45° pieces or sequential mitered rails). To preserve that shop intent:

- Within each demand group, parts sharing the same `stockIndex` (and overlapping Z-lane for ripped groups) are sorted in exact stock-local `X` order and assembled into indivisible **Stock Units** (one unit per matched set of instance copies, up to the maximum instance count in that stock bucket).
- **Shared-Cut Preservation vs. Gap Compaction:**
  - When consecutive active parts in a Stock Unit are adjacent in the original stock (`stockGap <= interKerf + 1e-3"`), their exact relative DSL offset is preserved (`preservesStockOffsetFromPrev = true`), keeping diagonally nested shared miter/bevel cuts intact and allowing the PDF checklist to deduplicate the shared saw pass.
  - When intermediate pieces from that `stock` were omitted or not instantiated in the Assembly (`stockGap > interKerf + 1e-3"`), the empty gap is compacted down to exact projected kerf `max(prev.rightKx, next.leftKx)` so no air is wasted.
- The 1D bin-packing solver optimizes placement of **Stock Units** onto purchased boards rather than splitting a stock unit's pieces across unrelated boards.

### 6.3 Standard Board Length Policy & 1D Cutting-Stock Solver

- **Default raw board length:** `8'` (`96"`).
- **Oversized unit promotion:** If any Stock Unit has `length > 96"`, the bin containing that oversized unit selects from `[120", 144", 168", 192"]` (`10'`, `12'`, `14'`, `16'`), minimizing total purchased linear inches (e.g., `[100", 40"]` buys one `12'` board = `144"` rather than `10' + 8'` = `216"`). Bins with only `<= 96"` units remain strictly `8'` (`96"`). Units `> 192"` fall back to `Math.ceil(unitLength)` with a custom-length warning banner.
- **Conservative Angled-Kerf Projection:** For saw blade kerf $k$ (default `0.125"`), an angled end cut $(\alpha, \beta)$ consumes a projected width along the grain of:
  $$k_x(\alpha, \beta) = \frac{k}{\cos\alpha \cdot \cos\beta}$$
  (e.g., `0.125"` for square cuts, `0.177"` for a `45°` miter). Between adjacent Stock Units $[U_1, \dots, U_m]$ on a board, the inter-unit kerf is $\max(k_x(U_i^{\text{right}}),\; k_x(U_{i+1}^{\text{left}}))$, and a non-zero offcut tail deducts one trailing $k_x(U_m^{\text{right}})$. Fit comparisons use tolerance $\epsilon = 10^{-4}"$.
- **Solver Algorithm:**
  1. **Small groups ($n \le 14$ Stock Units):** Pruned **Branch-and-Bound** minimizing `(totalLinearInches, boardCount)` with identical-item and bin-state symmetry breaking and a hard **`50,000`-node / `10 ms` budget** (gracefully falling back to BFD + 2-opt if budget is reached).
  2. **Larger groups ($n > 14$ Stock Units):** **Best-Fit Decreasing (BFD)** followed by a fast **2-opt bin-swap / consolidation pass**.
- **Output & Per-Cut Shop Steps (`BoardCutPlan` + `BoardCutStep[]`):** Each board outputs ordered `BoardCutSegment[]` (including `start`, `end`, `kerfAfter`, `outline`, `bevelLines`, and `joineryOverlays`) plus an execution-ordered `steps: BoardCutStep[]` list (`rip`, `roll`, `trim`, `square`, `crosscut`, `dado`, `groove`, `cutout`, `use-full`) where:
  - Width-ripped and thickness-resawn boards begin with board-level rip steps (`Rip board to <W> wide` or `Roll 90°` → `Rip to <T> thick`, noting any rip bevel).
  - Whenever a rip or angled cut step requires a different `rollDeg` from the current board/piece orientation, an explicit checkboxed `kind: 'roll'` step is emitted immediately before that cut using the shortest `90°` turn (`Roll 90°`, `Roll -90°`, or `Roll 180°`).
  - Contiguous segments inside a Stock Unit that share an identical cut plane (matching angle and `rollDeg`) omit the redundant left-end trim/square step.
  - Secondary and negative-offset trims (such as dog-ear chamfers and 4-sided rolled pyramid trims) and joinery operations (`dado`, `groove`, `cutout`) are emitted as explicit, self-contained WinAnsi-safe checklist steps on the severed piece (e.g., `End rabbet 3/4" wide x 3/8" deep at left end (top face)`, `Dado 3/4" wide x 3/8" deep at 11 3/4" from left end (top face, full width)`, `Groove 1/4" wide x 3/8" deep at 3/8" from back edge (top face, full length)`, `Cutout 3 1/2" x 1/2" through at 0" from left, 1/2" from back (back edge (after Roll 90 deg))`).
  - `finishedPartId` is set **only** on the final non-roll cut step that completes each finished piece (never on a `roll` step).

### 6.4 2D Kerf-Aware Guillotine Plywood Sheet Packer (`cutList.sheetPlans`)

Instantiated parts whose `stockProfile.material === 'plywood'` bypass the 1D board packer and route into a dedicated **2D recursive guillotine sheet packer** inside `src/cutlist/optimizer.ts`:

- **Sheet Grouping:** Groups plywood demand by `(thickness, sheetWidth, sheetLength)` (preserving declared sheet dimensions such as `4'×8'`, `2'×4'`, `5'×5'`, or custom `<W>x<L>`).
- **Kerf-Aware Guillotine Splits:** Every cut is a true edge-to-edge **guillotine rip** (parallel to face grain `+X`) or **guillotine crosscut** (across grain `+Z`) deducting exact saw kerf $k$ between adjacent sub-rectangles, guaranteeing every layout can actually be cut on a table saw or track saw.
- **Face Grain Locking vs. `Allow 90° sheet rotation` (`settings.allowSheetRotation`):** By default (`allowSheetRotation: false`), parts preserve their authored face-grain alignment along `+X` (`Grain locked`). Enabling **`Allow 90° sheet rotation`** lets the packer test both `0°` and `90°` orientations (`rotated: true`, marked `↻` in SVG and `[90°]` in PDF) to minimize sheet count and waste area. Parts that only fit on their sheet when rotated 90° fall back automatically with a clear optimizer notice.
- **Structured Outputs (`SheetCutPlan`):** Emits `placedParts: SheetPlacedPart[]` (with coordinates `(x, z, length, width)`, `rotated`, transformed `outline2D`, and transformed `joinery2D`), `cutLines: SheetCutLine[]` (ordered rip and crosscut segments), `cutSteps: SheetCutStep[]` (step-by-step rip, crosscut, trim, and joinery instructions), area yield/waste metrics, and sheet-goods BOM entries (`1× 3/4" Plywood · 4'×8' sheet`). Overall `overallYieldPercent` uses area-weighted yield across boards and sheets whenever both are present.

---

## 7. Client-Side PDF Export Pipeline

PDF generation runs 100% in Chrome with zero server calls using **`jsPDF`** combined with a **singleton offscreen `THREE.WebGLRenderer`**.

### 7.1 Singleton Offscreen Renderer & Precision View Framing

To prevent Chrome WebGL context exhaustion (`webglcontextlost` after 8–16 contexts) and guarantee crisp shop prints on white paper:

1. Maintain **one lazy singleton** offscreen `THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })` (reused across live previews and exports; temporary cloned geometries/materials are explicitly `.dispose()`d after every capture).
2. Clone assembly meshes with print-friendly materials (and shared `WoodPaintMaterialCache` + `buildPartGeometryWithPaints` whenever `instance.facePaints` is present, disposed cleanly after capture):
   - **Isometric view:** Light warm pine fill (`#E8C69B`) for dimensional lumber, pale Baltic birch procedural veneer (`createBirchPlywoodTexture`) for `material === 'plywood'` parts, and Lambert-shaded painted/stained wood finishes for painted faces, with soft directional shading + `polygonOffset` (prevents z-fighting on mated faces) + crisp screen-space `2px` dark outlines via Three.js `LineSegments2` / `LineMaterial`.
   - **Front, Side, and Top orthographic views:** White/off-white architectural line-art fill for bare wood and matching painted/stained wood finishes on painted faces (`polygonOffset: true`) + crisp `2px` `#1E293B` `LineSegments2` outlines (high contrast, minimal printer toner).
3. **Exact 8-Corner View-Space Framing & Unified Orthographic Scale:**
   - Transform all 8 corners of the assembly's world `Box3` into each camera's view space to compute exact projected extents `(spanU, spanV)` — preventing corner clipping on cubic/tall assemblies in the isometric view.
   - Compute a **single unified orthographic scale** (`max(spanU, spanV)` across Front, Side, and Top views with 15% margin) so all three orthographic views print at the exact same physical scale on Page 1.
   - Return each view's exact normalized screen-space bounding box `[minU, maxU, minV, maxV]` alongside the PNG data URL so `jsPDF` draws pixel-aligned, axis-labeled vector dimension arrows (`L:`, `W:`, `H:` in fractional inches, with non-exact 3-decimal callouts when off the `1/16"` grid) strictly clamped inside each orthographic viewport cell border.

### 7.2 Multi-Page PDF Structure (US Letter `8.5" × 11"`)

| Page | Contents |
| --- | --- |
| **Page 1 — Assembly Plan** | Title block (Project Name, Date, Saw Kerf, Overall Dimensions `L × W × H`), 2×2 grid of **Isometric**, **Front**, **Side**, and **Top** views with unified orthographic scale and cell-clamped, axis-labeled (`L:`, `W:`, `H:`) vector dimension callouts. |
| **Page 2 — Shopping List & Parts Schedule** | KPI summary strip (Raw Lumber & Sheet Goods Total, Material Yield % bar, Saw Kerf & Parts count), custom-length/optimizer notices if any, **Shopping List (BOM)** table (showing linear lengths for lumber and `4'×8' sheet` / `2'×4' panel` + sq ft for plywood), and **Parts Schedule** table (`Part`, `Qty`, `Stock`, `Cut Length`, `End Cuts`, including secondary trims) with automatic page continuation. |
| **Page 3+ — True-Shape 1D Board Cutting Diagrams & Per-Cut Checklists** | Dynamically paginated board cards (`planBoardDiagramPages`): each board renders a proportional `0"`–`boardLength` tick ruler, recessed hatched raw-board waste track, **true-shape vector polygons** (`doc.lines` from `seg.outline`) with dashed `bevelLines` (for bevels and `90°`-rolled miters), **dashed `joineryOverlays`** (warm shaded for partial dados/grooves/pockets, cool slate shaded for through cutouts, skewed parallelograms for angled miter dados), and centroid/chord-aware labels, dark kerf bars, and hatched offcut remainders — followed immediately beneath the bar by an **expanded per-cut checklist** where every physical cut, roll, and joinery pass sits on its own line with a crisp `0.095"` vector checkbox (`rip`, `roll` — `Roll 90°` / `Roll -90°` / `Roll 180°`, `trim`, `square`, `crosscut`, secondary/negative trims, deduplicated shared cuts, and self-contained `End rabbet` / `Dado` / `Edge rabbet` / `Groove` / `Cutout` steps), appending bold amber `-> <piece>` **only** on the non-roll cut that completes a finished piece. If a single board's checklist exceeds the page height, it flows cleanly onto a `Board #N ... (continued)` (`Steps X–Y of Z`) continuation card. |
| **Subsequent Pages (when plywood is used) — 2D Plywood Sheet Diagrams** | Dynamically paginated 2D sheet cards (`planSheetDiagramPages`): each sheet renders a proportional top-down vector diagram with outer `X`/`Z` dimensions, face-grain arrow, hatched waste/offcut area, pale birch placed parts using exact `outline2D` polygons + dashed `joinery2D` overlays + centered name & `L × W` dimensions (`[90°]` when rotated), dashed amber rip / blue crosscut guillotine breakdown paths, compact legend, and a checkboxed step-by-step **Sheet Breakdown Checklist** with automatic `(continued)` pagination. |

Screen 3 embeds `doc.output('bloburl')` directly into Chrome's native PDF `<iframe src={blobUrl}>` for zero-duplication WYSIWYG print preview (revoking prior object URLs on regenerate and unmount to avoid memory leaks).

---

## 8. Project Persistence & Lifecycle (Chrome Filesystem API)

Projects are stored as a single, human-readable JSON file (`.knifeline.json`) directly on the user's computer.

### 8.1 File Format (`schemaVersion: 1`)

```json
{
  "schemaVersion": 1,
  "name": "Sawhorse",
  "settings": {
    "units": "imperial",
    "kerf": 0.125,
    "gridSnap": { "enabled": true, "step": 0.125 },
    "angleSnap": { "enabled": true, "stepDeg": 15 }
  },
  "cutScript": "# Legs & I-beam crossmembers (2 legs share one 15° bevel cut + 1 crossmember per 8' board)\nstock 2x4\ncrosscut 31 3/4\" bevel 15 as leg_a\ncrosscut 31 3/4\" as leg_b\ncrosscut 32 1/2\" as crossmember\n\n# Trapezoidal leg gussets (9-1/4\" long point, opposite 15° miters across the 3-1/2\" face)\nstock 2x4\ntrim left 0\" miter -15\ncrosscut 9 3/8\" miter 15 as gusset",
  "assembly": {
    "instances": [
      {
        "id": "0ae8815c-7148-45f3-b3f0-7147404ebc37",
        "label": "crossmember #1",
        "partId": "crossmember",
        "position": [0, 26.265, 0],
        "quaternion": [0, 0, 0, 1]
      }
    ]
  },
  "drawing": {
    "points": [
      { "id": "pt-1", "x": 0, "y": 0 },
      { "id": "pt-2", "x": 24, "y": 0 }
    ],
    "lines": [
      { "id": "ln-1", "p1Id": "pt-1", "p2Id": "pt-2" }
    ],
    "circles": [],
    "texts": [
      { "id": "tx-1", "x": 12, "y": 2, "text": "Front rail elevation" }
    ],
    "constraints": [
      { "id": "cn-1", "kind": "horizontal", "entityIds": ["ln-1"] },
      { "id": "cn-2", "kind": "length", "entityIds": ["ln-1"], "value": 24 }
    ],
    "gridSnap": { "enabled": true, "step": 0.125 }
  }
}
```

*(Note: `settings.mutedLintRules`, `settings.allowSheetRotation`, `assembly.instances[].facePaints`, `drawing`, `drawing.regionDepths`, and `assembly.constraints` are all optional in `schemaVersion: 1` for full backward compatibility — existing `.knifeline.json` files without them load cleanly with no muted lint rules, grain-locked plywood packing, bare wood finishes, an empty 2D Drawing document, zero pocket depth tags, and zero permanent assembly constraints, and hybrid autosave persists all settings, Face Paints, Drawing, Pocket Depth, and permanent Assembly constraint edits automatically.)*

### 8.2 Project Lifecycle & Chrome Save / Load UX

- **New (`New` button immediately before `Open`):** Calls `newProject()`, resetting the workspace to a clean blank project (`name: "Untitled"`, `fileName: null`, `fileHandle: null`, `isDirty: false`, starter script `# New project\nstock 2x4 8'\n`, empty assembly instances, cleared undo/redo history, returning to `Cut Editor`), persisting the blank session to browser storage, and clearing any saved IndexedDB file handle. When `isDirty` is `true`, clicking `New` opens an ARIA confirmation dialog (`Create New Project? — Unsaved changes will be lost`) whose `Escape` handler calls `preventDefault()` + `stopPropagation()` so dismissing the dialog never leaks `Escape` to Assembly tools or other views.
- **Open (`Ctrl+O`):** Calls `window.showOpenFilePicker({ types: [{ description: 'Knifeline Project', accept: { 'application/json': ['.json'] } }] })`. *(Note: Chromium rejects multi-dot extensions like `.knifeline.json` inside `accept`, so `accept` uses `['.json']` while `suggestedName` uses `'project.knifeline.json'`.)* Stores the returned `FileSystemFileHandle` in memory and in IndexedDB (`knifeline-storage` / `handles` / `last-file-handle`), and updates the browser autosave snapshot.
- **Save (`Ctrl+S`):** If a `FileSystemFileHandle` is already open, writes directly in place (`createWritable()` → `write(JSON.stringify(project, null, 2))` → `close()`) with zero download dialog spam. Otherwise invokes `window.showSaveFilePicker({ suggestedName: 'project.knifeline.json', types: [{ description: 'Knifeline Project', accept: { 'application/json': ['.json'] } }] })`, persists the handle to IndexedDB, and refreshes the browser autosave snapshot.
- **Save As (`Ctrl+Shift+S`):** Always prompts `showSaveFilePicker` and updates both the active handle and the IndexedDB last-handle record.
- **Hybrid Autosave (`src/storage/autosave.ts`):**
  - **Browser Storage Drafts (`localStorage`, `knifeline:autosave:v1`):** Debounced (`~400 ms`) on every project edit — plus immediate updates on `Open`, `Save`, and `New`, and synchronous flush on `beforeunload`/`pagehide` — so drafts survive reloads and accidental tab closures even before saving to disk. An untouched first-time boot of the Sawhorse demo does **not** overwrite browser storage.
  - **Direct-to-Disk Autosave (`~1500 ms` debounce):** Whenever an active `FileSystemFileHandle` is attached and `isDirty` is `true`, Knifeline debounces direct writes to the `.knifeline.json` file using a per-handle write serialization lock and coalesced in-flight flush loop so two `createWritable()` calls never overlap and mid-write edits are never dropped. On success, `isDirty` clears, the browser snapshot marks `hasUnsavedDiskChanges: false`, and the Top Bar reflects `Saving…` → `Saved`.
- **Automatic Reopen & One-Click `Reconnect`:**
  - On startup (`hydrateFromAutosave()`), Knifeline **synchronously** restores the last `localStorage` snapshot before the first render so returning users land directly where they left off with zero flash of the default starter project (while first-time visitors boot directly into the floor-standing 11-part `30"` stackable I-beam Sawhorse from `src/defaults/defaultSawhorse.knifeline.json` — `4 × leg`, `3 × crossmember`, `4 × gusset`, optimizing to `3 × 2x4 @ 8'-0"`).
  - Asynchronously, Knifeline inspects IndexedDB for the last `FileSystemFileHandle`:
    - If `queryPermission({ mode: 'read' }) === 'granted'`, it silently reloads the latest file from disk (when no unsaved local draft exists) and attaches `fileHandle` immediately if `'readwrite'` is also granted (flushing any unsaved local draft edits immediately to disk).
    - If permission is `'prompt'`, it keeps the restored browser snapshot active and displays a compact amber-bordered **`Reconnect <fileName>`** button (with dismiss `×`) in the Top Bar; clicking it calls `requestPermission({ mode: 'readwrite' })` and syncs cleanly (flushing local edits if dirty, or reloading fresh from disk if clean).
    - If permission is `'denied'` or the disk file no longer exists (`NotFoundError`), the stale IndexedDB handle is silently cleared while keeping the restored browser snapshot safely loaded.
- **Dirty State & Fallback Safety:** Any edit sets `isDirty = true` (reflected by the amber dot in the top bar and the `New` confirmation guard; `beforeunload` only blocks navigation if browser autosave fails while dirty). Includes a graceful fallback to `<input type="file" accept=".json">` / Blob download when File System Access is unavailable (e.g., plain HTTP LAN origin — see Section 10 note).

---

## 9. Software Architecture & Tech Stack

### 9.1 Minimal Dependency Stack

| Layer | Choice | Rationale |
| --- | --- | --- |
| Build & UI | **Vite + React 19 + TypeScript + Tailwind CSS** | Fast HMR, zero-config static production bundle, clean styling. |
| State & Undo/Redo | **Zustand** (scoped Assembly & Drawing history stacks) | Tiny (~1 KB), clean selectors outside React for Three.js & SVG. `Ctrl+Z` / `Ctrl+Shift+Z` routes to CodeMirror when the DSL editor has focus, to Zustand's Drawing history in Drawing mode, and to Assembly history in Assembly mode — zero undo collisions. |
| 3D Rendering | **Three.js (direct, no R3F)** | Direct imperative control over dual `Persp`/`Ortho` cameras, custom face raycasting, `LineSegments2` print outlines, drag/`Shift`-drag planes, 3D measurement/interference overlays, and singleton offscreen PDF snapshots. |
| Code Editor | **CodeMirror 6** (minimal view + state) | Line numbers, custom Cut DSL syntax highlighting, active-line cursor sync, inline lint diagnostics, native text undo/redo. |
| PDF Export | **jsPDF** | Battle-tested pure-JS vector + image PDF generation, no WASM required. |
| Testing | **Vitest + Playwright (Chromium)** | Vitest for fast pure-TS unit & headless pipeline tests; Playwright + SwiftShader WebGL for real Chrome E2E, PDF export, and container smoke tests. |

### 9.2 Repository & Module Structure

```text
woodworking/
├── .github/
│   └── workflows/
│       └── pages.yml             # GitHub Actions CI & GitHub Pages deployment (VITE_BASE_PATH=/knifeline/)
├── Dockerfile
├── docker-compose.yml
├── nginx.conf
├── package.json
├── scripts/
│   └── smoke-container.sh        # Production Nginx container smoke test (/healthz, gzip, cache, SPA)
├── e2e/
│   └── knifeline.spec.ts         # Playwright Chromium + SwiftShader WebGL E2E journeys
├── docs/
│   ├── design-doc.md
│   └── mockups/
│       ├── 01-cut-editor.jpg
│       ├── 02-assembly-view.jpg
│       └── 03-cutlist-pdf-preview.jpg
└── src/
    ├── main.tsx
    ├── App.tsx
    ├── types.ts                  # Canonical shared TS interfaces (CutMeta, ConvexPart, BoardCutStep, ...)
    ├── defaults/
    │   ├── defaultSawhorse.knifeline.json  # First-run 11-part 30" stackable I-beam Sawhorse starter project
    │   ├── defaultProject.ts     # Typed default starter project loader & floor-elevation helper
    │   ├── gallery.ts            # 7 complete beginner-safe parametric showcase projects
    │   └── gallery.test.ts       # Full-pipeline verification of all 7 gallery projects (Drawing, DSL, Assembly, Cut List)
    ├── assembly/
    │   ├── constraints.ts        # Opt-in permanent Assembly constraints (face/edge signatures & multi-pass replay)
    │   └── constraints.test.ts
    ├── store/
    │   ├── projectStore.ts       # Single Zustand store, command-first state, mutedLintRules, scoped Assembly & Drawing undo/redo
    │   └── projectStore.test.ts
    ├── drawing/
    │   ├── geometry.ts           # 2D sketch entities, parametric rectangle, constraint evaluation/anchors & cascading delete
    │   ├── solver.ts             # Analytical-Jacobian Levenberg-Marquardt 2D constraint solver & conflict detection
    │   ├── solver.test.ts
    │   ├── exportToCutDsl.ts     # Planar region extraction, Pocket Depth (U), On-Edge 1x/2x joinery Cut DSL synthesis
    │   └── exportToCutDsl.test.ts
    ├── dsl/
    │   ├── units.ts              # Imperial fraction parser (+/-) & formatter (e.g. 3 1/2")
    │   ├── units.test.ts
    │   ├── expr.ts               # Recursive-descent arithmetic expression & variable evaluator (+, -, *, /, ())
    │   ├── expr.test.ts
    │   ├── lumber.ts             # US S4S nominal-to-actual lookup table, custom TxW & plywood sheet profile parser
    │   ├── parser.ts             # Tokenizer, AST parser (variables, expressions, stock plywood, as clauses, negative trim, dado/groove/cutout), static checker
    │   ├── parser.test.ts
    │   ├── cutLint.ts            # 17-rule plywood-aware Cut Editor safety, tool-capacity, structural & practice linter + # knifeline-ignore parser
    │   ├── cutLint.test.ts
    │   └── evaluator.ts          # Sequential AST evaluator -> parts, previewParts, cutPlanes, diagnostics (errors + lint)
    ├── geometry/
    │   ├── halfSpace.ts          # Convex polyhedron planar split, right-handed cap, volume (~150 LOC)
    │   ├── halfSpace.test.ts
    │   ├── meshBuilder.ts        # ConvexPart -> Three.js BufferGeometry + clean plane-merged crease edges + triangleToFaceId
    │   ├── meshBuilder.test.ts
    │   ├── alignment.ts          # Shortest-arc Parallel/Mate/Flush + zero-rotation Auto-Mate solver
    │   ├── alignment.test.ts
    │   ├── measurement.ts        # Exact 3D convex polygon closest distance, witness points & angles
    │   ├── measurement.test.ts
    │   ├── interference.ts       # Shrunk-AABB + sequential half-space 3D overlap volume detection
    │   ├── interference.test.ts
    │   ├── assemblyHealth.ts     # Fastener-agnostic Tier A/B structural, stability & joinery Assembly Health engine
    │   └── assemblyHealth.test.ts
    ├── viewport/
    │   ├── cameraPresets.ts      # Shared 8-corner Top/Front/Right framing math (Persp + Ortho)
    │   ├── cameraPresets.test.ts
    │   ├── cameraTransitions.ts  # 300ms cubic ease-out spherical camera transition & Look-Normal pose math
    │   ├── cameraTransitions.test.ts
    │   ├── orbitPivot.ts         # Subtle translucent orbit pivot sphere synced to OrbitControls.target
    │   ├── orbitPivot.test.ts
    │   ├── dragMath.ts           # Pure Ctrl+drag camera screen-plane normal, axis lock & grid snap math
    │   ├── dragMath.test.ts
    │   ├── woodTexture.ts        # Shared warm pine lumber & pale Baltic birch plywood procedural CanvasTexture generators
    │   ├── CutPreviewScene.ts    # Cut Editor 3D scene (smooth Top/Front/Right views, multi-stock, exploded, cut plane, pine & birch textures)
    │   ├── AssemblyScene.ts      # Assembly 3D scene (Persp/Ortho, smooth Home/Top/Front/Right/Normal, XZ/Shift-Y/Ctrl-screen drag, face picker, Measure, Interference, Health hover overlays, pine & birch textures)
    │   └── PdfRenderer.ts        # Singleton offscreen 4-view capture + 8-corner framing (pine & birch isometric materials)
    ├── cutlist/
    │   ├── optimizer.ts          # Stock-Unit 1D lumber grouping + 2D kerf-aware guillotine plywood sheet packer, true-shape outlines, cut steps
    │   └── optimizer.test.ts
    ├── pdf/
    │   ├── exportPdf.ts          # Multi-page Letter PDF composer + 1D board & 2D plywood sheet diagrams + checklists -> Blob URL
    │   └── exportPdf.test.ts
    ├── storage/
    │   ├── fileSystem.ts         # Chrome File System Access API (.json accept), serialized handle I/O & fallback
    │   ├── fileSystem.test.ts
    │   ├── autosave.ts           # localStorage draft snapshots, IndexedDB last-handle store & permission helpers
    │   └── autosave.test.ts
    ├── integration/
    │   └── pipeline.test.ts      # Headless full-pipeline Vitest integration suite
    └── ui/
        ├── TopBar.tsx            # Brand, inline title, New/Open/Save/Save As/Gallery, 4-mode tabs (W/E/A/L), Kerf popover
        ├── GalleryModal.tsx      # Accessible Project Gallery dialog loading showcase projects across all modes
        ├── DrawingView.tsx       # 2D parametric SVG canvas, symbol badges, constraints/measurements sidebar, bidirectional hover highlight
        ├── DrawingExportModal.tsx # Export-to-Cut-Editor modal (2x / 1x / Plywood thickness picker, Flat/On-Edge, live DSL preview)
        ├── DrawingHelpModal.tsx  # Accessible Drawing keyboard shortcuts modal (toggled via ? button/shortcut)
        ├── CutEditorView.tsx     # CodeMirror 6 editor, diagnostics, Resulting Parts tray, 3D preview
        ├── DslHelpModal.tsx      # Accessible Cut DSL syntax reference modal (toggled via ? shortcut)
        ├── AssemblyHelpModal.tsx # Accessible Assembly keyboard shortcuts modal (toggled via ? button/shortcut)
        ├── AssemblyView.tsx      # Parts Library, Constraints sidebar, command-first toolbar, Health HUD & popover, Measure card, Move Assist Inspector
        └── CutListView.tsx       # KPI cards, true-shape 1D board & 2D plywood sheet SVG diagrams, 90° rotation toggle, schedule, native PDF iframe
```

### 9.3 Data Flow

```mermaid
flowchart TD
    DrawDoc["2D Drawing Document\n(projectStore.drawing)"] --> DrawSolver["drawing/solver.ts\n+ drawing/geometry.ts"]
    DrawSolver --> DrawUI["DrawingView\n(Zoomable SVG Canvas, Constraints Sidebar & Measurements)"]
    DSL["DSL Text\n(projectStore.cutScript)"] --> Eval["dsl/evaluator.ts\n+ geometry/halfSpace.ts"]
    Eval --> Parts["Derived Parts Map\n(Centered ConvexPart + CutMeta + Logical Faces)"]
    Eval --> Diags["Line Diagnostics &\nActive Cut Plane"]
    Parts --> CutScene["CutPreviewScene\n(Top-Down Home, Multi-Stock & Exploded Parts)"]
    Parts --> AssmScene["AssemblyScene\n(Persp/Ortho, Drag, Face Picker)"]
    Inst["Assembly Instances\n(projectStore.instances)"] --> AssmScene
    Parts --> GeomTools["geometry/alignment.ts\ngeometry/measurement.ts\ngeometry/interference.ts\ngeometry/assemblyHealth.ts"]
    Inst --> GeomTools
    GeomTools --> AssmScene
    Parts --> Opt["cutlist/optimizer.ts\n(Stock-Unit Grouping + True Outlines)"]
    Inst --> Opt
    Opt --> Plans["1D BoardCutPlan[], BoardCutStep[] & BOM"]
    Plans --> CutUI["CutListView\n(True-Shape SVG Diagrams + Native PDF iframe)"]
    Plans --> PDF["pdf/exportPdf.ts\n+ Singleton PdfRenderer"]
    Inst --> PDF
```

---

## 10. Deployment (Docker/Nginx & GitHub Pages)

Knifeline compiles to static HTML/JS/CSS that can be hosted either on GitHub Pages via GitHub Actions or in a minimal self-hosted Nginx Docker container (~25 MB final image) listening on port `8000`. Run `docker compose up --build` to build and serve the production SPA locally at `http://localhost:8080` (override the host port with `KNIFELINE_PORT`).

### 10.1 Multi-Stage `Dockerfile`

```dockerfile
# Stage 1: Build static SPA
FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# Stage 2: Serve with lightweight Nginx
FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:8000/healthz || exit 1
```

### 10.2 `nginx.conf`

```nginx
server {
    listen 8000;
    server_name _;
    root /usr/share/nginx/html;
    index index.html;

    gzip on;
    gzip_vary on;
    gzip_types text/plain text/css text/javascript application/javascript application/json image/svg+xml;

    location = /healthz {
        access_log off;
        default_type text/plain;
        return 200 "ok\n";
    }

    # Long-term immutable cache for Vite hashed assets
    location /assets/ {
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    # SPA fallback (never cache index.html across redeploys)
    location / {
        add_header Cache-Control "no-cache";
        try_files $uri $uri/ /index.html;
    }
}
```

### 10.3 `docker-compose.yml`

```yaml
services:
  knifeline:
    build:
      context: .
      dockerfile: Dockerfile
    image: knifeline-cad:latest
    container_name: knifeline-cad
    restart: unless-stopped
    ports:
      - "${KNIFELINE_PORT:-8080}:8000"
```

> **Note on Chrome File System Access API over HTTP:** Chrome enables `window.showOpenFilePicker` / `showSaveFilePicker` on `https://` origins and `http://localhost`. If accessing a self-hosted instance over a LAN address via plain HTTP, Chrome restricts the File System Access API unless the origin is served over HTTPS (e.g., behind a TLS reverse proxy) or added to `chrome://flags/#unsafely-treat-insecure-origin-as-secure`. Knifeline's storage layer automatically detects `typeof window.showSaveFilePicker === 'function'` and seamlessly falls back to standard file-picker upload and JSON download so saving/loading always works regardless of origin.

### 10.4 GitHub Pages Static Deployment (`.github/workflows/pages.yml`)

Because Knifeline is a pure client-side SPA with zero backend, it also deploys directly to GitHub Pages over HTTPS (which enables Chrome's File System Access API out of the box):

- **Configurable Vite Base Path:** `vite.config.ts` sets `base: process.env.VITE_BASE_PATH ?? '/'`, keeping `/` as the default for local dev, Docker/Nginx, and `scripts/smoke-container.sh` while allowing subpath deployments such as `/knifeline/`.
- **GitHub Actions Workflow:** `.github/workflows/pages.yml` triggers on pushes to `master` / `main` and `workflow_dispatch` with `permissions: { contents: read, pages: write, id-token: write }` and `concurrency: { group: pages, cancel-in-progress: false }`.
  - **`build` job (`ubuntu-latest`, Node 22):** runs `npm ci`, `npm run typecheck`, `npm test`, and `VITE_BASE_PATH=/knifeline/ npm run build`, then uploads `dist/` via `actions/upload-pages-artifact@v3`.
  - **`deploy` job (`environment: github-pages`):** publishes the artifact via `actions/deploy-pages@v4`.
- **Repository Configuration:** Under **Settings → Pages → Build and deployment**, set **Source** to **GitHub Actions**.

---

## 11. Implementation Roadmap & Testing Plan

### Phased Build Plan

| Milestone | Scope | Exit Criteria |
| --- | --- | --- |
| **M1 — Cut DSL & Convex Engine** | Units/fraction parser (`+/-`, div-by-zero guard), lumber presets, DSL parser/static checker/evaluator (remainder-stays-active `as <name>[, <remainder>]` binding, `_` / `_prefix` discard convention, negative-offset `trim` chamfers/dog-ears, long-point anchoring, stop-block kerf, full `CutMeta`), `halfSpace.ts` convex splitter + origin re-zeroing, Cut Editor UI with CodeMirror 6, `? Syntax Help` modal, `Home (0)` / `Top (1)` / `Front (2)` / `Right (3)` 3D preview views, multi-stock exploded tree & cursor-synced cut plane. | Typing the sawhorse DSL renders exact `32.0"` mitered parts from a top-down view, snaps cleanly to Home/Top/Front/Right views via toolbar or `0`/`1`/`2`/`3`, supports 0/1/2-name `as` bindings and negative `trim` dog-ears, catches static active-piece errors, hides `_` remainders, and re-evaluates in `< 5 ms`. |
| **M2 — 3D Assembly, Alignment, Measure & Interference** | Parts Library with SVG thumbnails, floor-resting non-overlapping (`>= 4"` clear) spawning, command-first interaction (`activeTool: null` default, `Esc`/`Space`/empty-click cancel), `Persp \| Ortho` camera toggle, **`Home | Top | Front | Right`** camera view presets (`0`/`1`/`2`/`3` shortcuts, 8-corner framing in both Persp and Ortho), **`Explode (X)`** display-only view for picking hidden faces/edges, safe `XZ` drag + `Shift`-drag vertical `Y` + **`Ctrl`-drag camera screen-plane movement** (with `0.15°` principal-axis snap, selective grid snap, and mid-drag modifier re-anchoring), Rotate gizmo, Grid/Angle snap, non-raycastable floor, 2-click immediate **Parallel (P)** (with 4s `Flip 180°` toast), **Mate (M)** (face-to-face & zero-rotation edge-to-edge), & **Flush (F)**, Move-mode zero-rotation **`Auto-Mate`**, exact 3D **`Measure (D)`**, always-on red crosshatched 3D interference overlay, Inspector (`Drop to Floor`), scoped Undo/Redo, orphan-part protection. | User can assemble the full sawhorse, spawn new parts onto clear floor with `>= 4"` clearance and zero overlap, snap to Home/Top/Front/Right views in Perspective or Orthographic mode, move parts freely on `XZ`, vertical `Y` (`Shift`), or camera screen plane (`Ctrl`) across cardinal and oblique views, explode the assembly with `X` to pick hidden mating faces/edges without mutating true positions, align faces or edges in 2 clicks, auto-mate nearby parts without rotation, measure face distances/angles, detect 3D overlaps with zero false positives, and edit DSL dimensions live. |
| **M3 — Stock-Unit Cut List & PDF Export** | Stock-unit-grouped 1D demand aggregation preserving shared angled cuts while compacting omitted gaps, conservative angled-cut X-kerf, `8'`/`10'`–`16'` optimization with `50k`-node cutoff, true top-down 2D convex hull outlines + inner bevel creases, expanded per-cut `BoardCutStep[]`, Cut List UI with true-shape SVG diagrams, singleton offscreen 4-view Three.js renderer (8-corner framing + unified ortho scale + `LineSegments2`), `jsPDF` multi-page export with dynamically paginated per-cut checkboxed checklists + native Chrome PDF `<iframe>` preview. | Preview and exported PDF match 100% WYSIWYG with crisp `2px` outlines, aligned vector dimension lines, BOM, Parts Schedule, true-shape board diagrams, and complete checkboxed cut steps. |
| **M4 — Persistence, Hybrid Autosave, Auto-Reopen & Docker Packaging** | `.knifeline.json` schema validation, `New` project button + Escape-isolated dirty confirmation modal, Chrome FS Access API (`accept: ['.json']`, `Ctrl+S` in-place save) + fallback, hybrid autosave (`localStorage` `400 ms` drafts + `beforeunload`/`pagehide` flush, debounced `1500 ms` serialized direct-to-disk autosave), automatic reopen on startup with IndexedDB handle persistence and one-click `Reconnect <fileName>`, editable project title & kerf popover, port `8000` `Dockerfile`, `nginx.conf`, `docker-compose.yml`, and container smoke test. | `scripts/smoke-container.sh` passes against the `:8000` Nginx container and full create → edit → autosave → reload/reconnect → save → export PDF workflows pass in Chromium. |

### Verification & Unit Test Strategy (Vitest)

All critical CAD math and state logic live in pure, headless TypeScript modules decoupled from React and WebGL, making deterministic testing fast and comprehensive:
- **`solver.test.ts` & `exportToCutDsl.test.ts`:** 2D Levenberg-Marquardt solver convergence across all 16 constraint kinds (`length`, `distance`, `angle`, `parallel`, `perpendicular`, `collinear`, `horizontal`, `vertical`, `coincident`, `midpoint`, `fix`, `radius`, `diameter`, `equal`, `point-on-line`, `point-on-circle`), segment-oriented angle evaluation & solving (`resolveSegmentAngleRays`) independent of draw order across acute/obtuse/T/X junctions, non-driving `driven: true` measurements excluded from solver residuals, soft drag-target solving, over-constrained conflict detection (`conflictedIds`), parametric rectangle creation, cascading `deleteDrawingEntities` cleanup, planar region extraction with T-junctions/holes/circles, automatic `2x2`–`2x12` Cut DSL synthesis with round-trip evaluation verification (including diagonal `2x4` braces, mitered trapezoids, dog-ear chamfers, and ripped parts), and part-name validation.
- **`gallery.test.ts` & `cutLint.test.ts`:** End-to-end headless verification of all 7 beginner-safe Project Gallery showcase projects (`sawhorse`, `shop-table`, `z-brace-gate`, `step-stool`, `dado-bookshelf`, `half-lap-frame`, `bridle-joint-frame`), asserting valid `.knifeline.json` schemas, Drawing solver convergence (`status === 'solved'`, 0 conflicts), Cut DSL evaluation with linked Drawing variables (0 errors and expected minimal shop diagnostics across all 7 projects), 3D Assembly non-orphan instances with 0 physical interferences and expected overall bounding dimensions, kerf-aware 1D Cut List optimization, plus full unit coverage of all 17 Tier-1 Cut Linter rules, `# knifeline-ignore` (all and per-code), and project-wide `mutedLintRules` (confirming syntax/runtime errors are never hidden).
- **`units.test.ts`:** Positive/negative fractional parsing (`-14 1/2"`, `8' 4 1/4"`, `1/8"`), zero-denominator rejection (`1/0"`), round-trip formatting to nearest `1/16"` / `1/32"`.
- **`expr.test.ts` & `parser.test.ts`:** Recursive-descent arithmetic expressions (`+`, `-`, `*`, `/`, `(...)`, unary `+/-`, precedence, feet/inch hyphen spacing disambiguation, division-by-zero & undefined-variable diagnostics), sequential variable assignments and re-assignments (`<name> = <expr>` usable across `stock`, `trim`, `crosscut`, `rip`, `roll`), optional `stock` length defaulting to `8'` (`96"`) for nominal and custom `TxW` stock (with/without `as <name>`), `roll [<deg>]` (90° default & signed multiples, non-90° rejection, missing active piece, 4x4 pyramid post cap exact 4 faces / Euler `V-E+F=2` / volume / apex, and `2x4` resaw thickness rip), remainder-stays-active output binding (omitted `as` discard, `as <name>`, `as <name>, <remainder>`, and selectable `_prefix` intermediates), negative `trim` distance with non-zero vs. `0°` angles and runtime miss warnings, `trim` & `roll` preserving active piece, `_` discard reuse, duplicate-name rejection, and `CutMeta` (`side`, `distance`, `rollDeg`) accuracy.
- **`halfSpace.test.ts`:** Watertightness (Euler characteristic $V - E + F = 2$ for every split polyhedron), stop-block accuracy (`crosscut 32"` produces exact `32.0"` `<partA>` and `L - 32 - k` `<partB>`), volume conservation ($\text{vol}(A) + \text{vol}(B) + \text{vol}(\text{kerf}) = \text{vol}(\text{orig})$), coplanar no-op split (`trim left 0"` at `0°`), outward CCW cap normals, continuous long-point anchoring for compound miters, and centered local origin.
- **`alignment.test.ts`:** `Mate` asserts $\hat{n}_A' \cdot (-\hat{n}_B) > 1 - 10^{-6}$ and zero signed plane distance; `extractPartEdges` deterministic deduplication and `mateEdges` zero-rotation parallel coincident snapping (zero perpendicular distance, zero longitudinal sliding) and non-parallel closest-point snapping (`parallel: false`); `Flush` asserts $\hat{n}_A' \cdot (+\hat{n}_B) > 1 - 10^{-6}$ without flipping nearly-aligned parts; zero extraneous twist around $\hat{n}_A$; horizontal-board 180° flip uses world `Y` axis; `autoMateInstance` multi-axis mate/flush solving up to 3 linearly independent axes, `< 1/4"` proximity & displacement enforcement, and strictly zero rotation; `computeAssemblyExplodeOffsets` zero-offset single part, face-to-face mated boxes, identical-center overlap handling (no `NaN`), floor clamping (`displayMinY >= 0`), and full 9-part Sawhorse pairwise separation (`>= 2"` gap, zero AABB overlap).
- **`measurement.test.ts`:** Exact 3D convex polygon distance across parallel overlapping faces, offset faces, skew edges, touching/coplanar faces (`0"`), mitered faces (`0°–90°` dihedral + normal angles), and same-part vs. cross-part pairs.
- **`interference.test.ts` & `assemblyHealth.test.ts`:** Exact overlap polyhedron and volume for intersecting boxes/mitered parts, shrunk-AABB broad-phase rejection (`1e-3"`), volume-threshold filtering (`1e-4` cu in), zero false positives on mated/flush faces and all 7 Gallery assemblies, plus full positive/negative unit coverage of all Tier A & Tier B Assembly Health rules (`interference`, `floating-part`, `wedge-gap`, `narrow-gap`, `blocked-joinery`, `unused-joinery`, `tip-over-com`, `compact-overhang`, `rocking-foot`, `long-unsupported-span`, `cross-grain-cantilever`, `mid-span-notch`, `hard-to-fasten-butt`, `end-grain-butt`, `shear-only-load`, `racking-risk`, `shallow-diagonal-brace`, `single-brace-hinge-tip`, `cross-grain-movement`) and zero-warning verification across all 7 upgraded Gallery projects.
- **`optimizer.test.ts`:** Stock-unit grouping preserving shared mitered cuts and compacting omitted intermediate gaps, true top-down 2D convex hull polygons (`outline`) and inner `bevelLines` (including `90°`-rolled miters), `BoardCutStep[]` generation (explicit `Roll 90°`/`Roll -90°`/`Roll 180°` steps, thickness resawing, shared-cut deduplication, secondary/negative trims, `finishedPartId` placement), `8'` default packing optimality, kerf boundary cases, angled-cut projected kerf (`k / cos(45°) = 0.177"`), oversized board stepping (`10'`–`16'`), `ε = 1e-4"` FP tolerance, and `50,000`-node B&B fallback latency.
- **`exportPdf.test.ts`:** Multi-page PDF composition, axis-labeled (`L:`, `W:`, `H:`) orthographic dimension annotations with non-exact decimal callouts clamped strictly inside viewport cell borders, BOM/schedule tables, true-shape vector board diagrams, dynamic vertical pagination + `(continued)` overflow cards, checkboxed per-cut checklists (including `Roll 90°` steps on rolled pieces), and `-> <piece>` completion markers.
- **`cameraPresets.test.ts`, `cameraTransitions.test.ts` & `orbitPivot.test.ts`:** Canonical unit directions (`+Y` with `+1e-3` Z offset, `+Z`, `+X`), camera screen-right/screen-up axes, exact 8-corner NDC containment for both `PerspectiveCamera` and `OrthographicCamera` across tall, wide, and exploded bounding boxes, `300 ms` cubic ease-out endpoints (`t=0` exact start, `t=1` exact end), spherical unit-length midpoints including exact `180°` antiparallel flips, strict distance/orthoHalfHeight preservation in `computeLookNormalPose`, horizontal-face gimbal guard (`|normal.y| > 0.999` → `+1e-3` Z tilt), and translucent orbit pivot sphere properties (non-raycastable no-op, dynamic screen-size scaling across Perspective/Orthographic zoom levels, `[0.08, 3.0]"` clamping, and target tracking).
- **`dragMath.test.ts`:** `computeScreenDragPlaneNormal` principal-axis snapping within `0.15°` (including Top preset's `+1e-3` Z offset), exact oblique normal preservation, `getScreenDragPlaneLabel` (`XY`/`XZ`/`YZ`/`3D`), and `computeScreenPlaneTargetPosition` strict locked-axis preservation (leaving off-grid locked coords untouched) plus selective Grid Snap across Top, Front, Right, and oblique 45° views.
- **`projectStore.test.ts`, `fileSystem.test.ts` & `autosave.test.ts`:** Non-overlapping `>= 4"` floor-resting spawn placement (empty assembly, repeated `+ Add` spawns, occupied vs. open drag-drop), ephemeral `assemblyExploded` toggle/reset without dirtying or persisting to `.knifeline.json`, command-first tool lifecycle (including `Mate (M)` edge-to-edge zero-rotation apply, non-parallel feedback toast, undo, and Escape cancel), Measure pick/restart/exit transitions, `newProject()` reset state, scoped undo/redo snapshots, orphan-part cache preservation, `.knifeline.json` schema validation / round-trip serialization, `localStorage` snapshot validation & corrupt-storage recovery, IndexedDB handle persistence, permission states (`granted`/`prompt`/`denied`), serialized per-handle disk writes, coalesced in-flight `flushDiskAutosave()`, startup `hydrateFromAutosave()`, and `reconnectLastFile()`.

### Integration & End-to-End Testing Strategy

Integration testing is layered into three tiers so most regressions are caught in `< 1 s` without a browser, while real Chrome, WebGL, and Nginx container behavior are verified end-to-end:

1. **Headless Core-Pipeline Integration Tests (`src/integration/pipeline.test.ts`, Vitest, `< 1 s`):**
   - Wires the full headless pipeline (`DSL → parser/static checker → evaluator + halfSpace → alignment → optimizer → .knifeline.json round-trip → jsPDF`) using complete project fixtures (Sawhorse, `> 8'` bench, ripped frame) with stubbed 1×1 PNGs for the WebGL view capture step.
   - Verifies watertight centered parts, multi-step `Mate` + `Flush` world-space coplanarity on mitered joints, orphan-part preservation during transient DSL typos, exact BOM/kerf/non-overlap invariants, `.knifeline.json` serialization fidelity, and valid multi-page `%PDF-` output containing expected BOM/schedule/checklist text.

2. **Real-Browser E2E & WebGL Tests (`e2e/knifeline.spec.ts`, Playwright + Headless Chromium):**
   - Runs against Chromium with software WebGL (`--use-gl=angle --use-angle=swiftshader`, requiring no GPU in CI) covering six user journeys with zero uncaught errors or `webglcontextlost` events:
     - **Journey 1 — Cut Editor & Static Diagnostics:** Verify top-down Home camera (`+Y` onto `XZ`), `Home | Top | Front | Right` camera view controls & `0`/`1`/`2`/`3` shortcuts (aligning along `+Y`/`+Z`/`+X`, preserving smooth orbiting, and suppressed while typing digits inside CodeMirror or open modals), subtle translucent orbit pivot sphere tracking `OrbitControls.target` across panning and `0` reset, `? Syntax Help` modal open/dismiss (verifying `as <name>[, <remainder>]` docs), CodeMirror DSL editing (0-name, 1-name, and 2-name `as` bindings + `select` + `trim`), Resulting Parts tray, `_` hiding, static active-piece errors, and non-blank WebGL rendering.
     - **Journey 2 — 3D Assembly Command-First UX, Dragging, Alignment, Ortho, Explode, Auto-Mate & Interference:** Verify global `E`/`A`/`L` mode shortcuts (and suppression inside CodeMirror/inputs), idle default (`activeTool: null` with no idle hint box rendered), spawning (`worldMinY === 0`), `Move (G)` `XZ`, mid-drag `Shift` vertical `Y`, and **`Ctrl+Drag` camera screen-plane movement** across Front (`XY`, `ΔZ === 0`), Right (`YZ`, `ΔX === 0`), Top (`XZ`, `ΔY === 0`), and oblique isometric (`3D` with Grid Snap) views, `Persp | Ortho` projection switching, `Home | Top | Front | Right` camera view buttons & `0`/`1`/`2`/`3` shortcuts in both Perspective and Orthographic modes (including subtle orbit pivot sphere visibility/scaling/target tracking across middle-drag panning and `0` reset, smooth subsequent orbiting, and suppression inside inputs), **`Explode (X)`** toggle & shortcut (separating displayed positions while keeping true Inspector coordinates intact, picking hidden faces/edges for `Measure (D)` and `Mate (M)` while exploded, and restoring assembled positions on un-explode), immediate 2-click `Parallel (P)` (+ `Flip 180°` toast), `Mate (M)` (both face-to-face — verifying clicking an edge point without `Shift` always picks a face — and Shift-gated zero-rotation edge-to-edge via live Face ↔ Edge `Shift` hover switching and `Shift+Click` on Edge A & Edge B using `__knifelineAssemblyTest.projectEdgeToScreen`), and `Flush (F)`, Move-mode `Auto-Mate`, always-on interference overlay detection/clearing, Inspector readouts, and scoped `Ctrl+Z` undo/redo using deterministic test helpers (`__knifelineAssemblyTest.projectFaceToScreen`, `projectEdgeToScreen`, `getCameraDirection`, `getOrbitPivotInfo`, `isExploded`, `getDisplayedPosition`, etc.).
     - **Journey 3 — Cut List, Native PDF Preview, Export & Repeated Tab Switching:** Verify Shopping List KPIs and true-shape SVG board diagrams match assembly counts, assert `<iframe src="blob:...">` preview loads, capture the Playwright download from **Export PDF Plan** (valid `%PDF-` header & page count), and switch tabs repeatedly to confirm zero `webglcontextlost` warnings.
     - **Journey 4A & 4B — Chrome Filesystem Persistence (Both Paths):** Mock `window.showOpenFilePicker` / `window.showSaveFilePicker` via `page.addInitScript` (asserting `accept` passes only `['.json']`) to verify `Save → Edit → Open`, and separately remove `window.showSaveFilePicker` to verify the HTTP `<input type="file">` / Blob download fallback.
     - **Journey 5 — New Project Confirmation & Assembly `Measure (D)` Tool:** Verify `New` button dirty confirmation modal (including Escape isolation and confirmed reset to blank `Untitled` project), `Measure (D)` 2-face distance/angle readout & 3D dimension line, pressing `D` / clicking `Measure (D)` to restart fresh, and clicking a 3rd piece or `Esc` to exit.
     - **Journey 10 — Hybrid Autosave & Automatic Reopen:** Verify first-time default Sawhorse boot, browser autosave restoring edited script + title + assembly seamlessly across `page.reload()` without clicking Save, debounced direct-to-disk autosave updating a mocked `FileSystemFileHandle` and clearing dirty state automatically, and persisted IndexedDB handle reconnection (`queryPermission() === 'prompt'` → compact `Reconnect <fileName>` pill → `requestPermission({ mode: 'readwrite' })` → cleared pill & synced file).
     - **Journey 11 — Look Normal to Face (`N`) & 300ms Smooth Camera Transitions:** Verify `Normal` button & `N` shortcut activation/hint pill/cancellation (`Esc`/`Space`), picking an angled 15° splayed leg face smoothly transitions (`~300 ms`) `cameraTarget` to the part center and `cameraDirection` to the face outward normal while strictly retaining `cameraDistance` and deselecting immediately, horizontal top-face gimbal guard in Orthographic mode, and targeting exploded displayed part centers when `Explode (X)` is active.
     - **Journey 12 — `?` Keyboard Shortcut & Assembly Keyboard Shortcuts Modal:** Verify `?` toggles `DslHelpModal` in Cut Editor (suppressed while typing `?` inside CodeMirror) and toggles `AssemblyHelpModal` via both the top-right `?` button and `?` shortcut in Assembly (dismissible via `Escape` and `?`, suppressed inside text inputs).
     - **Journey 13 — `Escape` Blurs Cut Editor CodeMirror:** Verify pressing `Escape` inside CodeMirror blurs `.cm-content` cleanly so global shortcuts (`W`, `A`, `L`, `?`) fire immediately without inserting characters.
     - **Journey 14 — 2D Parametric Drawing Mode:** Verify `Drawing [W]` sits first before `Cut Editor [E]`, `W` switches to Drawing mode, drawing a parametric rectangle, lines, circle, and text annotation, applying driving constraints (`Length`, `Parallel`, `Angle`) with solver geometry verification and inline Imperial editing (`24"`), adding a non-driving cyan `Measure` readout that updates live without constraining the solver, **bidirectional hover highlighting** (hovering a sidebar row highlights the canvas badge `data-highlighted="true"`, and hovering a canvas badge highlights the sidebar row `data-highlighted="true"`), scoped `Ctrl+Z` Drawing undo, `?` toggling `DrawingHelpModal`, and `page.reload()` restoring the Drawing seamlessly via hybrid autosave.
     - **Journey 15 — Diagonal `2x4` Brace Construction:** Verify snap-to-line (`On Line` auto-constraint), line-to-line `Distance` (`3 1/2"`), construction perpendicular square-cut reference line, and exact driven Imperial fraction + decimal (`37 9/16" (37.573")`) and miter angle (`52.67°`) readouts.
     - **Journey 16 — Drawing → Cut Editor Shape Export:** Verify activating **`Export (X)`**, hover region overlay, clicking inside a constrained diagonal `2x4` brace to open the **`Export to Cut Editor`** preview modal (`2x4`, `37.573"`, live Cut DSL preview, duplicate-name validation), exporting `diag_brace` straight into Cut Editor (0 diagnostics, `diag_brace` chip + available in Assembly Parts Library), and verifying **`Unsupported Shape`** error dialogs for oversized (`14" × 20"` > `2x12`), concave L-shape (reflex corner), and circle targets.
     - **Journey 17 — Cut DSL Variables & Arithmetic + Overall Dimensions Annotations:** Verify Assembly live 3D Overall Dimensions projected `L` / `W` / `H` pills and HUD `L × W × H` readout on the default Sawhorse, toggling via `B` shortcut and `Dims (B)` button, `AssemblyHelpModal` documenting `B`, Cut List `Overall (L × W × H)` summary badge matching Assembly dimensions, Cut Editor `DslHelpModal` documenting `Variables & Arithmetic`, evaluating parametric Cut DSL variables and arithmetic (`apron_len = table_w - 2 * leg_w`, `cut_ang = 30 / 2`, `stock 2x4 (table_w + 4')`) to produce `apron` (`41"`, `15°` miter) with 0 diagnostics, and reporting inline `Undefined variable` diagnostics on unknown variable names.
     - **Journey 18 — Drawing UX v2 (Draggable Badges, Segment-Oriented Angles, Vim `k`-Submode, `Collinear [I]`, Uniform Dock & Non-Pickable Badges):** Verify single-row uniform normal dock (`Dimension [D]`, `Measure [M]` & `Constraint [K]` matching neutral dark styling with hidden constraint buttons and `Construction [Q]`), Vim `k` Constraint Submode showing the 9 pure geometric constraints (including unified `Coincident [C]` and `Midpoint [O]`) and exiting cleanly via `Space` and `Escape`, `k` + `i` (`Collinear`) solving two unaligned segments onto one infinite line and auto-returning to normal mode, `k` + `e` (`Equal`) staying inside Drawing mode without switching to Cut Editor, segment-oriented angles reading exact `45.0°` (reversed draw direction) and obtuse `120.0°` V-corners via click-to-place `Measure [M]`, non-pickable badges (`pointer-events: none` during `Dimension (D)`, `Measure (M)`, and `Constraint (K)` so clicks over a badge hit geometry underneath), and dragging dimension badges with 1-step `Ctrl+Z` undo.
     - **Journey 19 — Drawing UX Polish & Project Gallery:** Verify redundant `Measure Mode` HUD toggle is absent, `Line (S)` tool `Enter` and double-click end the chain while staying in `Line` (with zero-length duplicate prevention) whereas `Escape` exits to `Select`, pressing `k` clears active selection and displays unified `Coincident [C]` + `Midpoint [O]` without separate `On Line`/`On Circ` or dimensional buttons, unified `Coincident [C]` creates `point-on-line` and `point-on-circle` constraints, `Midpoint [O]` snaps a point to exact `(p1 + p2) / 2` (`solved`), geometric constraint badges render `<svg>` symbol icons with zero letter `<text>`, and top-bar **`Gallery`** button opens `GalleryModal` with all 7 showcase projects — verifying **Parametric Shop Table** (`Solved` with `table_w`/`table_d`/`table_h`, `48" × 24" × 34"` 3D Assembly with 0 interferences) and **Splayed Step Stool** (`Solved` with `midpoint` and `collinear` symbol badges).
     - **Journey 20 — Unified Smart Dimension (`D`), Click-to-Place Measure (`M`) & 9-Constraint Geometric Submode (`K`):** Verify normal dock displays uniformly styled `Dimension [D]`, `Measure [M]`, and `Constraint [K]`; verify `K` submode renders ONLY the 9 geometric constraints (`Parallel`, `Perp`, `Horiz`, `Vert`, `Collinear`, `Coincident`, `Midpoint`, `Equal`, `Fix`); verify `D` click-to-place `Length` with non-zero `labelOffset` and immediate inline value editing (`24"`), `D` 2-line `Angle` (`60°`), `D` 2 slightly-angled lines + `Tab` toggle to `Distance` (`3 1/2"`, solving lines parallel), `D` circle + `R` toggle from default `Diameter` to `Radius` (`4"`), and `M` click-to-place driven cyan 2-point `Distance` with non-zero `labelOffset`.
     - **Journey 21 — Assembly Vim `k`-Submode & Opt-In Permanent Constraints:** Verify Normal mode alignments stay single-shot, `K` submode records permanent `Mate`/`Flush` constraints in the sidebar with 3D hover highlight, reorder/swap/delete/undo, live parametric replay when Drawing variables change, and persistence across reload.
     - **Journey 22 — Joinery (`dado`, `groove`, `cutout`), `Pocket [U]` & On-Edge `1x`/`2x` Export, Dashed Cut List & 3 Joinery Gallery Projects:** Verify `Pocket [U]` depth hatching & `1x10` dado export, all 7 Gallery cards, `dado-bookshelf` dashed SVG & PDF checklist steps (`End rabbet`, `Dado`, `Groove`), `half-lap-frame` On-Edge export & 0-interference Assembly, and `bridle-joint-frame` 0-interference Assembly.
     - **Journey 23 — Cut Editor Safety & Tool-Capacity Warnings + Upgraded Gallery Visual Verification:** Verify multi-warning Cut DSL script renders 0 red errors (`cut-diagnostics-banner` hidden), displays amber collapsible `cut-warnings-bar` expanding `cut-warnings-list` with steep miter (`55°`), deep dado (`1/2"` in `3/4"`), and thin rip sliver (`1/4"`) warnings + Fix suggestions, verifies `Mute` → `Muted (1)` + `Reset` restoration, verifies inline `# knifeline-ignore miter-exceeds-saw-stop` suppression, and verifies all 7 upgraded Gallery projects load with 0 errors and 0 Assembly interferences.
     - **Journey 24 — Assembly Health Checks:** Verify clean emerald `Health ✓` HUD pill on Stackable Sawhorse and Parametric Shop Table with 0 always-on 3D overlays, toggle floating 3-bucket `Assembly Health` popover via `H` and close via `Escape`, verify `AssemblyHelpModal` documents `H`, trigger live `interference` (red) and `floating-part` (amber) issues via Inspector edits, assert live pill & popover updates, hover issue card to verify 3D `setHealthHighlight` overlay mounts and clears on mouseleave, click issue card to select offending part in Inspector, verify `(assembled)` badge during `Explode [X]`, and verify collapsed-by-default sky-blue `Joinery & Craft Tips` bucket expands on Z-Brace Barn Gate.
     - **Journey 25 — Preferences Modal, Cut Editor Cleanup, Per-Mode Camera Restoration, Drawing `S1` Labels & `Delete` Constraint:** Verify top-right gear button (`preferences-button`) opens `preferences-modal` (replacing the old Imperial/Kerf pill) with live project kerf updates, live `Max Miter Angle` warning clearance, and `Reset Shop Limits to Defaults`; verify Cut Editor shows `Warning`/`Warnings` with no `DSL` badge and no offcuts list under `Resulting Parts`; verify switching across `Cut Editor` → `Assembly` (with Orthographic projection) → `Drawing` (pan & zoom) → back restores each mode's exact previous camera; and verify Drawing line segments label as `S1`/`S2`… (never `L1`) while `Delete` and `Backspace` delete the selected constraint.
     - **Journey 27 — Onshape-Style `Y` / `Shift+Y` Temporary Part Hiding:** Verify `assembly-hidden-pill` is absent initially, hovering overlapping Sawhorse parts and pressing `Y` twice without moving the mouse fades two parts in sequence into 10% opacity click-through ghosts (`Hidden 1` → `Hidden 2`, `opacity: 0.1`, `depthWrite: false`, shadow-free, click-through selection to solid boards behind, skipped by raycasting & pick-menu queries while Overall Dimensions stay unchanged), pressing `Shift+Y` during `Mate [M]` and `K` permanent constraint submode restores parts LIFO to solid opacity without cancelling the active tool/submode, clicking `Hidden N` restores all hidden parts at once, and `AssemblyHelpModal` documents `Y` and `Shift+Y`.

3. **Production Container Smoke Test (`scripts/smoke-container.sh`, Docker Parity):**
   - Builds and runs the multi-stage Nginx image (`docker compose up --build -d`) and verifies:
     - `GET /healthz` → `200 ok`
     - `GET /` → `200`, `Cache-Control: no-cache`, `Content-Encoding: gzip`
     - `GET /assets/<hash>.js` → `200`, `Cache-Control: public, immutable`
     - `GET /nonexistent-spa-route` → `200` returning `index.html` (`<div id="root">`)

---

## 12. Planned Git Commit Sequence

Each commit is scoped to keep the tree compiling and passing tests at every step:

### Setup & Docs
1. `docs: add Knifeline design document and UI mockups` — Commit `docs/design-doc.md` and `docs/mockups/*.jpg`.
2. `chore: scaffold Vite + React + TypeScript + Tailwind + Vitest app` — Initialize `package.json`, `tsconfig.json`, Vite/Tailwind/Vitest configs, `.gitignore`, `src/types.ts`, and the base `App.tsx` shell with the 3-mode top bar.

### M1 — Cut DSL & Convex Engine
3. `feat(dsl): add imperial unit parser/formatter and US nominal lumber table` — `src/dsl/units.ts`, `src/dsl/lumber.ts`, and `units.test.ts`.
4. `feat(geometry): implement convex half-space splitter and Three.js mesh builder` — `src/geometry/halfSpace.ts` (stop-block kerf, coplanar guard, right-handed cap winding, area-weighted centroids, volume computation, local origin centering), `src/geometry/meshBuilder.ts`, and `halfSpace.test.ts`.
5. `feat(dsl): implement Cut DSL parser, static active-piece checker, and evaluator` — `src/dsl/parser.ts`, `src/dsl/evaluator.ts` (`stock`, `select`, `trim` including negative-offset dog-ears, `crosscut`, `rip`, remainder-stays-active `as <name>[, <remainder>]` output binding, `_`/`_prefix` discard, long-point anchoring, full `CutMeta`, cumulative `explodeOffset`), and `parser.test.ts`.
6. `feat(cut-editor): add Cut Editor UI with CodeMirror 6, Syntax Help modal, and top-down 3D preview` — `projectStore.ts`, `CutPreviewScene.ts` (top-down Home camera, multi-stock `+Z` layout, cursor-synced cut plane, Exploded/Assembled toggle), `CutEditorView.tsx`, `DslHelpModal.tsx`, and Resulting Parts tray.

### M2 — 3D Assembly, Alignment, Measurement & Interference
7. `feat(geometry): implement shortest-arc alignment, zero-rotation Auto-Mate, 3D measurement, and interference detection` — `src/geometry/alignment.ts` (`Parallel`, `Mate`, `Flush`, `autoMateInstance`), `src/geometry/measurement.ts` (`measureFaces`), `src/geometry/interference.ts` (`computeAssemblyInterferences`), and unit tests (`alignment.test.ts`, `measurement.test.ts`, `interference.test.ts`).
8. `feat(assembly): build command-first 3D Assembly viewport with Persp/Ortho toggle, dragging, and interference overlay` — `AssemblyScene.ts` (idle/select default, dual `Persp`/`Ortho` cameras, floor-resting spawn, grazing-angle & top-down drag guards, mid-drag Shift re-anchor, non-raycastable floor grid, rotate gizmo, always-on red crosshatched interference overlay), Parts Library sidebar, and Inspector (`Move Assist` Auto-Mate, `Drop to Floor`, numeric inputs, Grid/Angle snap, Duplicate/Delete).
9. `feat(assembly): add 2-click alignment, Measure (D) tool, and scoped undo/redo` — Face highlight overlays + normal arrows, immediate 2-click `Parallel`/`Mate`/`Flush` (+ 4s `Flip 180°` toast), `Measure (D)` 3D dashed dimension line & readout card (with fresh-restart on `D` / toolbar click), scoped `Ctrl+Z` / `Ctrl+Shift+Z` history, and orphan-part preservation during transient DSL errors.

### M3 — Stock-Unit Cut List & PDF Export
10. `feat(cutlist): implement stock-unit 1D kerf-aware optimizer, true-shape outlines, and per-cut steps` — `src/cutlist/optimizer.ts` (Stock-Unit grouping preserving shared angled cuts, `extractTopDownOutline` + `bevelLines`, conservative `k / (cos α cos β)` angled kerf, `8'`/`10'`–`16'` stepping, 50k-node B&B + BFD/2-opt fallback, `BoardCutStep[]` generation) and `optimizer.test.ts`.
11. `feat(pdf): add singleton offscreen 4-view renderer and jsPDF plan generator with per-cut checklists` — `src/viewport/PdfRenderer.ts` (8-corner framing, unified orthographic scale, `polygonOffset`, `LineSegments2` 2px edges), `src/pdf/exportPdf.ts` (Assembly Views, BOM, Parts Schedule, true-shape vector 1D board diagrams, dynamically paginated checkboxed per-cut checklists), and `exportPdf.test.ts`.
12. `feat(cutlist-ui): add Cut List view with true-shape SVG diagrams and native PDF preview` — `CutListView.tsx` (KPI cards, true-shape SVG board diagrams with recessed waste track and bevel creases, Parts Schedule table, `<iframe src={blobUrl}>` WYSIWYG preview, Export PDF button).

### M4 — Persistence, Integration Tests & Docker Deployment
13. `feat(storage): add New project workflow, Chrome File System Access persistence, fallback, and project settings UI` — `src/storage/fileSystem.ts` (`accept: ['.json']`, in-place `Ctrl+S`, dirty-state guard, file-input/Blob fallback), `TopBar.tsx` (`New` button + Escape-isolated confirmation modal, inline-editable project title, Kerf settings popover), `fileSystem.test.ts`, and `projectStore.test.ts`.
14. `test(integration): add headless pipeline tests and Playwright Chromium E2E suite` — `src/integration/pipeline.test.ts` plus `e2e/knifeline.spec.ts` SwiftShader WebGL journeys (Cut Editor, Assembly/Command-First/Auto-Mate/Ortho/Interference, Cut List/PDF export, Save/Load paths, and New Project/Measure).
15. `chore(deploy): add port-8000 Dockerfile, nginx.conf, docker-compose, and container smoke test` — Multi-stage Nginx build on `:8000` (`/healthz`, gzip, `no-cache` on `index.html`), `docker-compose.yml`, and `scripts/smoke-container.sh`.
