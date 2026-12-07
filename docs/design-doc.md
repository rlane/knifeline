# Knifeline — Web-Based Woodworking CAD Design Document

- **Status:** Draft (v1 Design — Post-Review Revision)
- **Target Browser:** Google Chrome (Desktop)
- **Architecture:** Pure client-side SPA (React + TypeScript + Three.js), zero backend
- **Deployment:** Self-hosted Docker (multi-stage Nginx static container) via Docker Compose

---

## 1. Overview & Guiding Principles

**Knifeline** is a lightweight, browser-based woodworking CAD tool designed for turning dimensional lumber into buildable workshop plans. Rather than replicating full parametric mechanical CAD (sketches, constraint solvers, BREP kernels), Knifeline mirrors how woodworkers actually think in the shop:

1. **Cut Stock into Parts (Textual DSL):** Start with a piece of lumber (e.g., an 8' `2x4`), write short line-by-line cutting instructions (crosscuts, rip cuts, miters, bevels), and immediately visualize the resulting 3D parts.
2. **Assemble in 3D:** Instantiate as many copies of those parts as needed, drag them around (`Shift` to move vertically), rotate them, and snap faces parallel, mated (face-to-face), or flush (coplanar) with two clicks — no constraint graph or solver required.
3. **Generate Shop Plans (Cut List + PDF):** Automatically pack all assembled parts onto standard 8' dimensional lumber (stepping up to longer boards only when a part exceeds 8'), minimizing raw lumber waste while accounting for saw kerf, and export a printable multi-view PDF plan.

### Guiding Principles

- **Simplicity in feature set and code:** Prefer clean, self-contained math (~150 lines of convex half-space splitting) over heavy WASM CAD kernels or fragile CSG libraries.
- **Instant feedback:** Every keystroke in the cut editor updates the 3D preview and live-propagates changes to all assembly instances.
- **Local-first ownership:** Projects live as single, human-readable `.knifeline.json` files saved and loaded directly from the user's filesystem via Chrome's File System Access API.

### v1 Scope vs. Explicit Non-Goals

| In Scope (v1) | Out of Scope (v1 Non-Goals) |
| --- | --- |
| US nominal dimensional lumber (`1x2`–`6x6`) + custom rectangular stock (`W × T`) | Sheet goods (`4x8` plywood/MDF) & 2D nesting |
| Planar cuts: straight crosscuts, rip cuts, miters, bevels, compound miters | Dados, rabbets, notches, mortises, drilled holes, curved cuts |
| Free 3D positioning (`XZ` drag, `Shift` vertical `Y`), rotation, grid/angle snap | Parametric assembly constraints, mate graphs, or kinematic solvers |
| One-shot **Parallel Faces**, **Mate Faces** (face-to-face), and **Flush Faces** (same-side coplanar) | Persistent face mates that re-solve after edits |
| Imperial units (`8'`, `3 1/2"`, `3.5"`) + configurable kerf (default `1/8"`) | First-class metric UI toggle (deferred; internal math is unit-agnostic) |
| Strictly 1D kerf-aware cut-list optimizer (8' default) & multi-page PDF export | Side-by-side multi-lane rip nesting, cloud sync, accounts, or server-side rendering |

---

## 2. User Workflow & UI Mockups

The application is organized into three top-level workspace modes accessible from a persistent top bar: **Cut Editor**, **Assembly**, and **Cut List & PDF**.

```mermaid
flowchart LR
    A["1. Cut Editor\n(Textual DSL + 3D Stock Preview)"] -->|Defines reusable Parts| B["2. 3D Assembly\n(Instantiate, Drag, Rotate, Align Faces)"]
    B -->|Counts all Part Instances| C["3. Cut List & PDF\n(1D 8' Board Packing + Multi-View PDF)"]
    A -.->|Live-updates geometry| B
    D["Local .knifeline.json\n(Chrome FS Access API)"] <-->|Open / Ctrl+S| A
    D <-->|Open / Ctrl+S| B
```

### 2.1 Screen 1 — Cut Editor

![Knifeline Cut Editor UI Mockup](./mockups/01-cut-editor.jpg)

**Layout & Interactions:**
- **Top Bar:** Inline-editable project title / file indicator (`sawhorse.knifeline.json` + saved/dirty badge), `Open` and `Save` actions, mode switcher (`Cut Editor | Assembly | Cut List & PDF`), and a clickable project settings pill (`Imperial (in) · Kerf 1/8"`) that opens a compact popover for selecting saw kerf (`1/8"`, `3/32"`, `1/16"`, or custom fractional/decimal width).
- **Left Pane (~38% width) — Textual DSL Editor:**
  - Monospace editor (CodeMirror 6 minimal bundle) with line numbers, syntax highlighting, and inline error underlines/messages.
  - **Cursor-Synced Preview:** Placing the caret on any cut instruction highlights that exact cutting plane in translucent amber in the 3D viewport along with its distance and angle callout.
  - **Resulting Parts Tray (bottom-left):** Lists every named part emitted by the script with its computed overall length and end-cut angles. Discarded offcuts (named `_` or prefixed with `_`, e.g., `_offcut`, `_rem`) appear muted and are excluded from the Assembly Parts Library.
- **Right Pane (~62% width) — 3D Stock Viewport:**
  - Displays each `stock` block in isometric perspective with warm wood shading and crisp edge outlines; multiple `stock` declarations are automatically laid out side-by-side along `+Z` with generous spacing so boards never overlap.
  - **Exploded / Assembled Toggle & Reset View:** `Exploded` (default) propagates a cumulative `explodeOffset` along each cut normal down the split tree (keeping mixed crosscut + rip trees cleanly separated); `Assembled` closes gaps down to exact kerf width. A `Reset View (Home)` button re-frames all stock boards.
  - Clicking a piece in 3D highlights the line that produced it and shows its actual cross-section and length in the bottom-left readout pill.

### 2.2 Screen 2 — 3D Assembly View

![Knifeline 3D Assembly View UI Mockup](./mockups/02-assembly-view.jpg)

**Layout & Interactions:**
- **Left Sidebar (`Parts Library`):** Displays each kept part defined in the Cut Editor with a mini isometric thumbnail, stock profile, length, current instance count in the assembly (`×4`), and a `+ Add` button (clicking spawns an instance resting cleanly on the floor with `worldMinY = 0`; dragging drops directly onto the floor grid).
- **Center 3D Viewport:**
  - **Orbit / Pan / Zoom:** Standard CAD mouse controls (Right-drag or Alt+Left-drag to orbit, Middle-drag to pan, Scroll to zoom), plus a `Reset View (Home)` toolbar button. The floor grid is explicitly **non-raycastable** (`raycast = () => {}`) so users can orbit beneath `Y = 0` to pick underside faces without occlusion.
  - **Direct Part Dragging:**
    - `Left-drag` on a selected part moves it horizontally across the `XZ` plane (preserving its current elevation `Y`).
    - **`Shift + Left-drag`** locks movement to the vertical `Y` axis, showing a dashed vertical guide line and live `ΔY` readout. Pressing or releasing `Shift` mid-drag re-anchors cleanly with zero jump.
  - **Bottom Floating Tool Bar:**
    - `Move (G)` — direct drag + optional XYZ translate handles.
    - `Rotate (R)` — 3-axis orbit gizmo centered on the part's bounding-box center, obeying Angle Snap.
    - `Parallel (P)` — aligns **Face A** (amber, moving part) parallel to **Face B** (cyan, target part) with minimum rotation and no translation; includes `Flip 180°` toggle between opposing and co-directional.
    - `Mate (M)` — aligns **Face A** opposing **Face B** (`nA = -nB`, face-to-face) and snaps them into direct contact.
    - `Flush (F)` — aligns **Face A** co-directional with **Face B** (`nA = +nB`, same-side outer faces) and snaps them coplanar without ever flipping the part upside down.
  - **Contextual Alignment Popover:** Appears once Face A and Face B are picked, allowing one-click **Make Parallel**, **Flip 180°**, **Mate (Face-to-Face)**, or **Flush (Same-Side)**.
- **Right Sidebar (`Inspector`):**
  - Displays the selected instance's editable label (e.g., `leg #4`) and parent part link (or warning badge if the parent part is temporarily missing due to a DSL edit).
  - Numeric inputs for Position (`X, Y, Z`, accepting positive/negative fractional inches like `-14 1/2"`) and Rotation (`X, Y, Z` in degrees).
  - **Snapping Controls:** Toggle + increment selectors for Grid Snap (`1/16"`, `1/8"`, `1/4"`, `1/2"`, `1"`) and Angle Snap (`15°`, `5°`, `1°`).
  - Instance actions: **`Drop to Floor (Y=0)`**, `Duplicate (Ctrl+D)`, and `Delete (Del)`.

### 2.3 Screen 3 — Cut List & PDF Export

![Knifeline Cut List and PDF Export UI Mockup](./mockups/03-cutlist-pdf-preview.jpg)

**Layout & Interactions:**
- **Left / Main Column (`Optimized Cut List & Shopping List`):**
  - **Summary KPI Cards:** Raw lumber shopping list (`3 × 2x4 @ 8'-0"`, `1 × 1x6 @ 8'-0"`), overall Material Yield % with progress bar, and active Saw Kerf (`1/8"`).
  - **1D Board Cutting Diagrams:** Scaled horizontal boards (`0"` to `96"`, or `120"`/`144"`/`168"`/`192"` if a longer board is required) showing each packed cut segment with part name, exact length, end-cut badge, kerf lines, and hatched offcut remainder.
  - **Parts Schedule Table:** Summarizes every unique part instantiated in the assembly (`Part`, `Qty`, `Stock`, `Cut Length`, `End Cuts`).
- **Right Column (`PDF Print Preview`):**
  - Displays the **actual generated `jsPDF` document** inside Chrome's native PDF viewer (`<iframe src={pdfBlobUrl}>`), regenerated on tab entry or via a manual Refresh button. This guarantees 100% WYSIWYG parity between preview and download with **zero duplicated layout code**.
  - Top-right primary **`Export PDF Plan`** button downloads `<project-name>-plan.pdf` directly from the generated blob.

---

## 3. Textual Cut DSL Specification

The Cut DSL is intentionally tiny, imperative, and line-oriented so users can write a project in seconds without learning a programming language.

### 3.1 Measurements & Stock Presets

**Measurement Parsing (Imperial Default):**
All lengths are parsed into IEEE-754 floating-point inches (supporting optional leading `-` sign for Inspector inputs and negative angles, and rejecting zero denominators like `1/0"` with a syntax error):
- Feet: `8'` → `96.0`
- Inches & decimals: `32"`, `3.5"`, `32` → `32.0`, `3.5`, `32.0`
- Fractions & mixed numbers: `1/8"`, `3 1/2"`, `3-1/2"`, `-14 1/2"` → `0.125`, `3.5`, `3.5`, `-14.5`
- Feet + inches: `8' 4 1/2"` → `100.5`
- Angles: `15`, `-15°`, `15deg` → `15.0` / `-15.0` degrees (clamped to `(-85°, +85°)` to prevent degenerate cuts).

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

Custom rectangular stock is declared directly as `<thickness>x<width>` (e.g., `stock 1.25"x4.5" 8'`).

### 3.2 Stock Local Coordinate Convention

During Cut Editor evaluation, every newly declared board starts axis-aligned with its grain along `+X`:
- **`+X` (Length):** `0` (left end) to `L` (right end), along the wood grain.
- **`+Y` (Thickness):** `0` (bottom face) to `T` (top wide face), e.g., `1.5"` for a `2x4`.
- **`+Z` (Width):** `0` (back edge) to `W` (front edge), e.g., `3.5"` for a `2x4`.

*(Note: Once emitted as a reusable `ConvexPart` for the Assembly View, its vertices are re-zeroed around its bounding-box center — see Section 4.1.)*

### 3.3 DSL Commands, Explicit Active Piece (`@` / `@<name>`) & Discard (`_`)

Comments start with `#`. Blank lines are ignored. One command per line.

**Piece Lifecycle, Active Piece (`@` / `@<name>`), and Discard (`_`) Rules:**
- **Explicit active-piece handoff (`@` and `@<name>`):** `crosscut` and `rip` consume the active piece and produce two outputs (`-> <outA>, <outB>`), where each output is one of:
  - `<name>` — a named part (not active)
  - `_` / `_<name>` — a discarded piece (not active)
  - `@` — the new **anonymous active piece**
  - `@<name>` — a **named active piece** that both assigns the resulting piece to `<name>` and immediately selects it as the active piece (shorthand for naming + `select <name>`). Using `@_<name>` (e.g., `@_temp`) creates a discarded named active piece; bare `@_` is a static error (use `@` for an anonymous active piece).
  - Examples:
    - `crosscut 32" miter 15 -> leg, @` names the first piece `leg` and makes the second piece the new anonymous active piece.
    - `crosscut 32" miter 15 -> @, x` makes the first piece the new anonymous active piece and names the second piece `x`.
    - `crosscut 10" miter 45 -> @gusset, _` names the first piece `gusset` **and** keeps it active so a following `trim left 0" miter -45` operates directly on `gusset` without a separate `select gusset`.
    - `crosscut 32" -> leg, @rest` names `rest` and makes it active; if a subsequent `crosscut` or `rip` splits it, `rest` is consumed just like any other active piece.
  - At most **one** output per split may be active (`@` or `@<name>`): `-> @, @`, `-> @a, @b`, `-> @a, @`, and `-> @, @b` are all **static errors**.
  - If **neither** output is active (e.g., `crosscut 14" -> brace, _`), the active piece is cleared (`none`). Calling any command that requires an active piece (`trim`, `crosscut`, `rip`) while no active piece is set is a **static error**.
- **`trim` preserves the active piece:** Whether the active piece is anonymous (`@` or unnamed `stock`) or named (`@gusset` / `select leg` / `stock ... as rail`), `trim` mutates it in place and leaves it active.
- **Surviving parts vs. discarded pieces:** Only final surviving leaf pieces with a non-`_` name at the end of the script are emitted to the Assembly Parts Library. Any piece named bare `_` (reusable without duplicate-name errors), prefixed with `_` (e.g., `_offcut`, `@_temp`), or left anonymous (`@` / unnamed `stock`) is excluded from the Assembly Parts Library (while still visible in the Cut Editor 3D preview).
- Duplicate non-`_` surviving part names (including `@foo` paired with `foo` on the same line or across lines) are rejected with an inline diagnostic error.

| Command | Syntax | Behavior |
| --- | --- | --- |
| **Stock** | `stock <nominal \| TxW> <length> [as <name>]` | Creates a new rectangular board and sets it as the **active piece** (anonymous if `as <name>` is omitted). |
| **Select** | `select <name>` | Sets an existing named piece as the **active piece** for subsequent cuts. |
| **Trim** | `trim <left\|right> <dist> [miter <deg>] [bevel <deg>]` | Requires an active piece. Cuts `dist` inward (measured by **long-point overall extent**) from the `left` (`minX`) or `right` (`maxX`) end in place, discarding the trimmed sliver and **maintaining the same active piece**. Also accepts a **negative `dist`** when combined with a non-zero `miter` or `bevel` so the plane starts outside the board to cut corner chamfers, dog-ears, or partial end bevels (e.g., `trim left -2.5" miter 45` on a `2x4` clips a `1"` dog-ear; emits a warning if the cut misses the piece entirely). |
| **Crosscut** | `crosscut <dist> [from left\|right] [miter <deg>] [bevel <deg>] -> <outA>, <outB>` | Requires an active piece. Consumes it and splits across the grain so `<outA>` has exact **long-point length `dist`** from the `left` (default) or `right` end, deducting full `kerf` strictly from `<outB>`. Sets the active piece to whichever output is `@` or `@<name>`, or clears it (`none`) if neither output is active. |
| **Rip** | `rip <width> [from front\|back] [bevel <deg>] -> <outA>, <outB>` | Requires an active piece. Consumes it and splits lengthwise along the grain so `<outA>` has exact width `width` from the `front` (`maxZ`, default) or `back` (`minZ`) edge, deducting full `kerf` strictly from `<outB>`. Sets the active piece to whichever output is `@` or `@<name>`, or clears it (`none`) if neither output is active. |

**Explicit Half-Space Ownership (`<outA>` vs `<outB>`):**
- `crosscut ... from left` (default): `<outA>` = left piece (`minX` side), `<outB>` = right remainder (`maxX` side).
- `crosscut ... from right`: `<outA>` = right piece (`maxX` side), `<outB>` = left remainder (`minX` side).
- `rip ... from front` (default): `<outA>` = front piece (`maxZ` side), `<outB>` = back remainder (`minZ` side).
- `rip ... from back`: `<outA>` = back piece (`minZ` side), `<outB>` = front remainder (`maxZ` side).

### 3.4 Worked Example (Sawhorse)

```text
# Sawhorse top beam, legs, and braces from 2x4 stock
stock 2x4 8'
trim left 1/4"
crosscut 32" miter 15 -> leg, @
crosscut 36" -> top_beam, @
crosscut 14" -> brace, _

# Angle the opposite end of the leg parallel to the first cut (0" long-point trim)
select leg
trim left 0" miter 15

# Gussets from 1x6 stock
stock 1x6 4'
crosscut 10" miter 45 -> gusset, _
select gusset
trim left 0" miter -45
```

No throwaway remainder variables (`rem1`, `rem2`) are needed: `@` explicitly hands the remainder forward to the next cut, `crosscut 14" -> brace, _` clears the active piece and discards the tail offcut, and `select leg` / `select gusset` re-select those named parts for in-place `trim` operations — leaving **only** the 4 intended parts (`leg`, `top_beam`, `brace`, `gusset`) in the Assembly Parts Library.

Using the `@<name>` active-binding shortcut, the gusset block can also be written without an explicit `select`:

```text
stock 1x6 4'
crosscut 10" miter 45 -> @gusset, _
trim left 0" miter -45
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
           { parts: Map<name, PartDef>, cutPlanes: CutPlaneMeta[], diagnostics: Diagnostic[] }
```

- **Static & Runtime Diagnostics:** Static checks immediately flag missing active piece (e.g., `Line 7: crosscut requires an active piece; previous split did not bind '@' or '@name'`), double active outputs (`-> @, @`, `-> @a, @b`, `-> @a, @`), invalid `@_` / `@<name>` targets, unknown `select` targets, and duplicate non-`_` part names. Runtime checks flag bounds errors (e.g., `Line 5: crosscut 40" exceeds remaining length 28 3/4"`). All diagnostics report exact line numbers while preserving geometry produced by prior valid lines.
- **Orphan Protection During Editing:** Assembly instances reference `partId`. If a transient typo or length increase temporarily invalidates or omits a part in the DSL, existing Assembly instances are **never deleted** — they retain their last valid cached `ConvexPart` geometry and display a subtle amber warning badge (`Part missing in Cut Editor`) until the script is fixed.

---

## 4. 3D Geometry Engine (Convex Half-Space Splitting)

Because v1 supports rectangular stock and planar cuts only, **every valid woodworking part is strictly a convex polyhedron**. Exploiting this invariant eliminates the need for OpenCASCADE/WASM or general CSG mesh booleans.

### 4.1 Core Data Model & Canonical Part Origin

```ts
export interface Face {
  id: string;                 // Ephemeral logical face ID per evaluation (not persisted)
  normal: Vec3;               // Unit outward normal in part-local coordinates
  vertices: Vec3[];           // Counter-clockwise ordered coplanar polygon vertices
  centroid: Vec3;             // Area-weighted polygon centroid
  origin: 'stock' | 'cut';
  cutMeta?: {
    lineNumber: number;
    kind: 'crosscut' | 'rip' | 'trim';
    miterDeg: number;
    bevelDeg: number;
  };
}

export interface ConvexPart {
  id: string;                 // Part name from DSL
  stockProfile: StockProfile; // e.g., { label: '2x4', thickness: 1.5, width: 3.5 }
  faces: Face[];              // Guaranteed watertight convex polyhedron, centered at (0,0,0)
  // Exact dimensions in original stock grain frame (X=length, Y=thickness, Z=width)
  dimensions: { length: number; thickness: number; width: number };
  // Stock-space placement & exploded vector used strictly by CutPreviewScene
  previewTransform: { stockCenter: Vec3; explodeOffset: Vec3 };
}
```

- **Re-Zeroed Part Origin:** After evaluation finishes, each emitted `ConvexPart` has its vertices translated by `-stockCenter` so its local `(0, 0, 0)` is its **axis-aligned bounding-box center** `(cx, cy, cz)`. This ensures:
  1. Rotating any part in Assembly spins cleanly around its center (never orbiting at a 32" radius).
  2. Editing an upstream `trim` or earlier piece on a shared board never shifts already-placed downstream parts in the Assembly.
- **Exploded Preview Propagation:** Every split node accumulates `explodeOffset` on its two children (`±0.5 * gap * n_cut`, propagated to all descendants), so boards with both `crosscut` and `rip` operations explode cleanly without pieces colliding.

### 4.2 Half-Space Split Algorithm (~150 Lines of TypeScript)

Given a convex polyhedron and a cut plane $\Pi = (\hat{n}, d)$ where $\hat{n}$ points from `<partA>` (the measured/kept side) into `<partB>` (the remainder side), and saw kerf $k$:

- **Shop Stop-Block Kerf Semantics:**
  - **`<partA>` (measured side)** is clipped strictly at the exact requested plane: $\hat{n} \cdot p \le d$. Thus `crosscut 32"` produces an **exact `32.000"`** part — never `31 15/16"`.
  - **`<partB>` (remainder side)** absorbs the full saw kerf $k$ perpendicular to the blade: $\hat{n} \cdot p \ge d + k$.
  - **`trim`** clips the active piece at $\hat{n} \cdot p \ge d$ (removing exactly `dist` from the trimmed end, with the blade kerf falling inside the discarded waste sliver).

For each half-space clip ($\hat{n}_{\text{out}} \cdot p \le d_{\text{clip}}$, with epsilon $\epsilon = 10^{-6}$):

1. **Coplanar / No-Op Guard:**
   - Classify all polyhedron vertices by signed distance $s_i = \hat{n}_{\text{out}} \cdot v_i - d_{\text{clip}}$.
   - If every vertex satisfies $s_i \le \epsilon$, the entire piece already lies on the kept side — return the original polyhedron unchanged (prevents duplicate coplanar faces on `trim left 0"` with `0°` angles).
   - If every vertex satisfies $s_i \ge -\epsilon$, the resulting half is empty (emit a bounds diagnostic).
2. **Clip Existing Faces (Sutherland-Hodgman):**
   - For each face, skip/drop it if all of its vertices lie on the cut plane ($|s_i| \le \epsilon$ for all vertices) — it will be replaced cleanly by the new cap face without creating duplicate coplanar faces.
   - Otherwise clip the face polygon against $s \le 0$; whenever an edge crosses zero, emit $p = v_a + \frac{-s_a}{s_b - s_a}(v_b - v_a)$ and record $p$ into `capPoints`.
   - Keep only faces with $\ge 3$ vertices after deduplicating adjacent vertices within $\epsilon$.
3. **Build Right-Handed Cut Cap Face:**
   - Deduplicate `capPoints` within $\epsilon$; if $\ge 3$ unique points remain, compute their centroid $c$.
   - Build a strictly **right-handed** orthonormal basis $(\hat{u}, \hat{v})$ on the cut plane:
     - Pick arbitrary non-parallel reference $\hat{r}$ (`(0,1,0)` if $|\hat{n}_{\text{out}} \cdot (0,1,0)| < 0.9$, else `(1,0,0)`).
     - $\hat{u} = \text{normalize}(\hat{r} \times \hat{n}_{\text{out}})$, and **$\hat{v} = \hat{n}_{\text{out}} \times \hat{u}$** (guarantees $\hat{u} \times \hat{v} = +\hat{n}_{\text{out}}$, outward CCW winding!).
   - Sort `capPoints` by $\operatorname{atan2}((p - c) \cdot \hat{v},\; (p - c) \cdot \hat{u})$ and append the new `Face` with `origin: 'cut'` and area-weighted centroid.

### 4.3 Long-Point Cut Anchoring & Compound Angle Normals

**Compound Miter Saw Normal Convention:**
- For a **crosscut** (`miter` $\alpha$ = turntable angle across the wide face around `Y`; `bevel` $\beta$ = blade tilt through thickness around `Z`):
  $$\hat{n}_{\text{cut}} = R_Y(\alpha) \cdot R_Z(\beta) \cdot (1, 0, 0)^T = (\cos\alpha\cos\beta,\; \sin\beta,\; -\sin\alpha\cos\beta)$$
  *(Already unit length; models a standard compound miter saw where apparent bevel on the face edge is $\operatorname{atan}(\tan\beta / \cos\alpha)$.)*
  Flip sign to $-\hat{n}_{\text{cut}}$ when cutting `from right`.
- For a **rip cut** (`bevel` $\beta$ around grain axis `X`):
  $$\hat{n}_{\text{rip}} = R_X(\beta) \cdot (0, 0, 1)^T = (0,\; \sin\beta,\; \cos\beta)$$
  Flip sign to $-\hat{n}_{\text{rip}}$ when cutting `from front` (so `<partA>` is the `maxZ` front side).

**Continuous Long-Point Anchoring (No `dist = 0"` Discontinuity):**
To guarantee that `<partA>` has an exact **long-point overall extent** equal to `dist` (matching shop tape-measure measurements and the Cut List Optimizer's `cutLength`):
- For `crosscut <dist> from left` (or `trim left <dist>`): let $x_{\text{start}} = \min_{v \in \text{piece}} v.x$. Place the cut plane so its **maximum X intersection** across the piece's cross-section equals $x_{\text{target}} = x_{\text{start}} + \text{dist}$:
  $$d = \max_{v \in \text{cross-section corners at } x_{\text{target}}} (\hat{n}_{\text{cut}} \cdot v)$$
  When `dist = 0"` on `trim left 0" miter 15`, $x_{\text{target}} = x_{\text{start}}$ and the plane passes smoothly through the exact leading corner(s) at `minX` with zero discontinuity as `dist → 0`!
- Symmetrically for `from right` (`trim right`): let $x_{\text{start}} = \max_{v \in \text{piece}} v.x$, $x_{\text{target}} = x_{\text{start}} - \text{dist}$, and anchor $d$ at the extreme vertex of the cross-section at $x_{\text{target}}$ along $-\hat{n}_{\text{cut}}$.
- Symmetrically for `rip <width> from front|back`: anchor $d$ so the long-point width of `<partA>` along `Z` equals `width`.

### 4.4 Bridging Logical Faces to Three.js Rendering & Picking

When converting `ConvexPart` to a `THREE.BufferGeometry`:
- Each convex `Face` with $m$ vertices is fan-triangulated into $m - 2$ triangles: `(v0, v1, v2), (v0, v2, v3), ...`.
- Store a parallel array `triangleToFaceId: string[]` on `mesh.userData`.
- When Three.js `Raycaster` hits triangle `hit.faceIndex`, `mesh.userData.triangleToFaceId[hit.faceIndex]` resolves the exact logical `Face` in $O(1)$ time.
- Highlighting Face A or Face B renders a translucent overlay polygon (`THREE.Mesh` with `polygonOffset`) directly from `face.vertices`, plus a `THREE.ArrowHelper` starting at `face.centroid` (area-weighted) along `face.normal`.

---

## 5. 3D Assembly Interaction & Face Alignment Math

### 5.1 Coordinate System & Instance Model

- **World Space:** Right-handed Y-up (`X/Z` = workshop floor at `Y = 0`, `+Y` = vertical up).
- **Assembly Instance:**
  ```ts
  export interface PartInstance {
    id: string;                // UUID
    label: string;             // e.g., "leg #4"
    partId: string;            // References ConvexPart.id from Cut Editor
    position: [number, number, number];       // World-space inches (of part center)
    quaternion: [number, number, number, number]; // [x, y, z, w]
  }
  ```
- Storing rotation as a **unit quaternion** avoids gimbal lock when combining arbitrary rotations with face-alignment operations. Euler angles (`XYZ` degrees) are derived on the fly strictly for Inspector display/edits.
- Newly spawned instances compute their world-space `minY` and offset `position.y += -minY` so they spawn resting cleanly on `Y = 0`. The Inspector's **`Drop to Floor (Y=0)`** button applies the same offset after any rotation.

### 5.2 Dragging (`XZ` Floor Plane) & `Shift`-Dragging (Vertical `Y`)

- **Horizontal Drag (default):**
  1. On pointer-down on a part, compute ray-mesh hit point $p_0$ and record starting position $P_0$.
  2. Intersect cursor ray with horizontal plane $\Pi_{\text{horiz}} : y = p_0.y$.
  3. **Grazing-Angle Guard:** If the ray-plane intersection parameter $t \le 0$ or $|\text{ray.dir}.y| < 0.05$ (camera nearly level with the floor), ignore the unstable intersection (or clamp per-frame step) so the part can never teleport behind the camera or to infinity.
  4. Apply displacement $\Delta = (p_t.x - p_0.x,\; 0,\; p_t.z - p_0.z)$ to $P_0$ (snapped to Grid Snap step $s$ if enabled).
- **Vertical Drag (`Shift` held — seamless mid-drag toggling):**
  1. Re-anchor $(p_0, P_0)$ on **both** `Shift` keydown **and** `Shift` keyup mid-drag so switching between horizontal and vertical movement never jumps.
  2. Define a vertical drag plane $\Pi_{\text{vert}}$ through $p_0$ with horizontal camera-facing normal:
     - Let $h = (\text{camFwd}.x,\; 0,\; \text{camFwd}.z)$.
     - **Top-Down Guard:** If $\|h\| < 10^{-3}$ (looking straight down), fall back to $\hat{n}_{\text{cam}} = \text{normalize}(\text{camRight} \times (0, 1, 0))$ (or `(0, 0, 1)`), eliminating any `0/0` `NaN` corruption.
     - Otherwise $\hat{n}_{\text{cam}} = h / \|h\|$.
  3. Intersect cursor ray with $\Pi_{\text{vert}}$ (rejecting $t \le 0$), apply only $\Delta = (0,\; p_t.y - p_0.y,\; 0)$ (grid-snapped if enabled), and draw a dashed vertical drop line to `Y = 0` with an elevation badge.

### 5.3 Explicit Alignment Tools: `Parallel`, `Mate`, and `Flush`

Given **Face A** on Moving Instance $M$ (world outward normal $\hat{n}_A$, area-weighted world centroid $c_A$) and **Face B** on Target Instance $T$ (world outward normal $\hat{n}_B$, world centroid $c_B$):

#### Core Shortest-Arc Rotation Helper: `alignNormal(nA, targetDir)`
Computes the unique minimum-geodesic-angle quaternion $q_{\Delta} \in SO(3)$ taking $\hat{n}_A \mapsto \hat{t}$ with **zero roll/twist around the face normal** (minimum possible effect on all other axes):
- $d = \operatorname{clamp}(\hat{n}_A \cdot \hat{t},\; -1,\; 1)$.
- If $d > 1 - 10^{-6}$: $q_{\Delta} = \text{Identity}$.
- If $d < -1 + 10^{-6}$ (exact 180° antiparallel): choose a clean spin axis perpendicular to $\hat{n}_A$:
  - If $|\hat{n}_A \cdot (0, 1, 0)| < 0.1$ (a vertical face on a horizontal board): use **$\hat{u} = (0, 1, 0)$** directly (spins the board flat on the floor rather than flipping it upside down!).
  - Otherwise: pick $\hat{r} = (0, 1, 0)$ if $|\hat{n}_A \cdot (0, 1, 0)| < 0.9$, else $(1, 0, 0)$, and set $\hat{u} = \text{normalize}(\hat{n}_A \times \hat{r})$.
  - $q_{\Delta} = \operatorname{AxisAngle}(\hat{u}, \pi)$.
- General case: $\hat{u} = \text{normalize}(\hat{n}_A \times \hat{t})$, $\theta = \arccos(d)$, $q_{\Delta} = \operatorname{AxisAngle}(\hat{u}, \theta)$.
- **Pivot around Face A's centroid** $c_A$ (rotates in place without swinging across the scene):
  $$q_{\text{new}} = \text{normalize}(q_{\Delta} \cdot q_{\text{old}}), \qquad P_{\text{new}} = c_A + q_{\Delta} \cdot (P_{\text{old}} - c_A)$$

#### Three Unambiguous User Tools

| Tool | Target Normal $\hat{t}$ | Translation Along $\hat{n}_B$ | Workshop Use Case |
| --- | --- | --- | --- |
| **`Parallel (P)`** | Default $-\hat{n}_B$; **`Flip 180°`** toggles between $-\hat{n}_B$ and $+\hat{n}_B$ | None | Match two faces' angle while keeping current separation |
| **`Mate (M)`** | Opposing ($-\hat{n}_B$, face-to-face) | $\Delta P = \big((c_B - c_A') \cdot \hat{n}_B\big)\,\hat{n}_B$ | Butt a leg against a beam, join apron to leg |
| **`Flush (F)`** | Co-directional ($+\hat{n}_B$, same-side) | $\Delta P = \big((c_B - c_A') \cdot \hat{n}_B\big)\,\hat{n}_B$ | Align two outer faces flush on the same plane without flipping |

Because translation in both **Mate** and **Flush** is strictly along $\hat{n}_B$, the moving part experiences zero lateral sliding parallel to Face B.

---

## 6. Cut-List Optimization Engine (Strictly 1D)

The Cut List answers one practical question: *"What raw lumber should I buy at the store, and where do I make each cut to waste the least wood?"*

### 6.1 Demand Collection & End-Cut Metadata

- Walk every `PartInstance` currently placed in the **Assembly** (ignoring unused parts or `_`-discarded offcuts in the Cut Editor).
- For each instance, extract from its `ConvexPart`:
  - `stockProfile` (e.g., `2x4`)
  - `cutLength` $= \text{dimensions.length}$ (rounded to nearest $10^{-5}"$ to eliminate IEEE-754 boundary jitter)
  - `cutWidth` $= \text{dimensions.width}$
  - **Left & Right End Cuts:** Find the face with `normal.x < -0.1` (left end) and `normal.x > +0.1` (right end), preferring `origin === 'cut'` with largest `|normal.x|`. Record exact `(miterDeg, bevelDeg)` and format unambiguously for shop reading (e.g., `Square / 15° miter` instead of mixing `90°` and `15°`).
- **Strictly 1D Grouping (v1 Simplicity):** Group demand items by `(stockProfile.label, rippedWidthBucket)`. Unripped parts group cleanly by nominal size (`2x4`, `1x6`). Ripped parts are grouped by their ripped width and labeled clearly on the board header (e.g., `2x4 (rip to 1 1/2")`) without side-by-side multi-lane nesting in v1.

### 6.2 Standard Board Length Policy

- **Default raw board length:** `8'` (`96"`).
- **Oversized part promotion:** If any part has `cutLength > 96"`, the bin containing that oversized part is allowed to select from `[minFitLen .. 192"]` among standard lengths `[120", 144", 168", 192"]` (`10'`, `12'`, `14'`, `16'`), minimizing total purchased linear inches (e.g., `[100", 40"]` buys one `12'` board = `144"` rather than `10' + 8'` = `216"`). Bins with only `<= 96"` parts remain strictly `8'` (`96"`). Parts `> 192"` fall back to `ceil(cutLength)` with a custom-length warning banner.

### 6.3 1D Cutting-Stock Solver (Conservative Angled-Kerf Aware)

For a saw blade of kerf width $k$ (default `0.125"`), an angled end cut $(\alpha, \beta)$ consumes a projected width along the grain of:
$$k_x(\alpha, \beta) = \frac{k}{\cos\alpha \cdot \cos\beta}$$
(e.g., `0.125"` for square cuts, `0.177"` for a `45°` miter).

- **Used length of a board** holding ordered pieces $[P_1, \dots, P_m]$:
  $$U = \sum_{i=1}^{m} L_i + \sum_{i=1}^{m-1} \max\!\big(k_x(P_i^{\text{right}}),\; k_x(P_{i+1}^{\text{left}})\big)$$
  *(Guarantees left-to-right cutting never gouges into the next piece's layout mark; if a non-zero offcut tail remains, one additional $k_x(P_m^{\text{right}})$ is deducted before reporting the offcut length.)*
- **Fit comparisons** use tolerance $\epsilon = 10^{-4}"$ so trig-derived exact fits (`96.00000000000001"`) never falsely spill onto an extra board.
- **Algorithm:**
  1. **Small groups ($n \le 14$):** Pruned **Branch-and-Bound** minimizing `(totalLinearInches, boardCount)` with symmetry breaking and a hard **`50,000`-node / `10 ms` budget** (gracefully falling back to BFD+2-opt if budget is reached so the UI never freezes).
  2. **Larger groups ($n > 14$):** **Best-Fit Decreasing (BFD)** followed by a fast **2-opt bin-swap / consolidation pass**.
- **Output:** Ordered `BoardCutPlan[]` containing each board's nominal size, standard length, ordered cuts with exact tape-measure start/end coordinates from `0"`, kerf intervals, offcut length, and overall Material Yield %.

---

## 7. Client-Side PDF Export Pipeline

PDF generation runs 100% in Chrome with zero server calls using **`jsPDF`** combined with a **singleton offscreen `THREE.WebGLRenderer`**.

### 7.1 Singleton Offscreen Renderer & Precision View Framing

To prevent Chrome WebGL context exhaustion (`webglcontextlost` after 8–16 contexts) and guarantee crisp shop prints on white paper:

1. Maintain **one lazy singleton** offscreen `THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })` (reused across live previews and exports; temporary cloned geometries/materials are explicitly `.dispose()`d after every capture).
2. Clone assembly meshes with print-friendly materials:
   - **Isometric view:** Light warm pine fill (`#E8C69B`) with soft directional shading + `polygonOffset` (prevents z-fighting on mated faces) + crisp screen-space `2px` dark outlines via Three.js `LineSegments2` / `LineMaterial`.
   - **Front, Side, and Top orthographic views:** White/off-white architectural line-art fill (`polygonOffset: true`) + crisp `2px` `#1E293B` `LineSegments2` outlines (high contrast, minimal printer toner).
3. **Exact 8-Corner View-Space Framing & Unified Orthographic Scale:**
   - Transform all 8 corners of the assembly's world `Box3` into each camera's view space to compute exact projected extents `(spanU, spanV)` — preventing corner clipping on cubic/tall assemblies in the isometric view.
   - Compute a **single unified orthographic scale** (`max(spanU, spanV)` across Front, Side, and Top views with 15% margin) so all three orthographic views print at the exact same physical scale on Page 1.
   - Return each view's exact normalized screen-space bounding box `[minU, maxU, minV, maxV]` alongside the PNG data URL so `jsPDF` draws pixel-aligned vector dimension arrows (`L`, `W`, `H` in fractional inches) flush with the rendered part edges.

### 7.2 Multi-Page PDF Structure (US Letter `8.5" × 11"`)

| Page | Contents |
| --- | --- |
| **Page 1 — Assembly Plan** | Title block (Project Name, Date, Overall Dimensions `L × W × H`, Kerf), 2×2 grid of **Isometric**, **Front**, **Side**, and **Top** views with unified orthographic scale and vector dimension callouts. |
| **Page 2 — Shopping List & Parts Schedule** | **Raw Lumber BOM** (grouped count of `8'` and any longer boards + total linear feet & material yield %), followed by the **Parts Schedule Table** (`Part`, `Qty`, `Stock`, `Cut Length`, `End Cuts`). |
| **Page 3+ — 1D Board Cutting Diagrams** | Vector-drawn horizontal cutting diagrams for every raw board (`5–6` boards per page), scaled proportionally with `0"`–`96"` tick ruler, part names, exact fractional cut lengths, end-cut indicators, kerf marks, and hatched offcut remainders. |

Screen 3 embeds `doc.output('bloburl')` directly into Chrome's native PDF `<iframe src={blobUrl}>` for zero-duplication WYSIWYG print preview (revoking prior object URLs on regenerate to avoid memory leaks).

---

## 8. Project Persistence (Chrome Filesystem API)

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
  "cutScript": "# Sawhorse top beam, legs, and braces from 2x4 stock\nstock 2x4 8'\n...",
  "assembly": {
    "instances": [
      {
        "id": "inst-1",
        "label": "top_beam #1",
        "partId": "top_beam",
        "position": [0, 28.25, 0],
        "quaternion": [0, 0, 0, 1]
      }
    ]
  }
}
```

### 8.2 Chrome Save / Load UX

- **Open (`Ctrl+O`):** Calls `window.showOpenFilePicker({ types: [{ description: 'Knifeline Project', accept: { 'application/json': ['.json'] } }] })`. *(Note: Chromium rejects multi-dot extensions like `.knifeline.json` inside `accept`, so `accept` uses `['.json']` while `suggestedName` uses `'project.knifeline.json'`.)* Stores the returned `FileSystemFileHandle` in memory.
- **Save (`Ctrl+S`):** If a `FileSystemFileHandle` is already open, writes directly in place (`createWritable()` → `write(JSON.stringify(project, null, 2))` → `close()`) with zero download dialog spam. Otherwise invokes `window.showSaveFilePicker({ suggestedName: 'project.knifeline.json', types: [{ description: 'Knifeline Project', accept: { 'application/json': ['.json'] } }] })`.
- **Save As (`Ctrl+Shift+S`):** Always prompts `showSaveFilePicker` and updates the active handle.
- **Dirty State & Safety:** Any edit sets `isDirty = true` (reflected in the top bar and `window.onbeforeunload` warning). Includes a graceful fallback to `<input type="file" accept=".json">` / Blob download when File System Access is unavailable (e.g., plain HTTP LAN origin — see Section 10 note).

---

## 9. Software Architecture & Tech Stack

### 9.1 Minimal Dependency Stack

| Layer | Choice | Rationale |
| --- | --- | --- |
| Build & UI | **Vite + React 19 + TypeScript + Tailwind CSS** | Fast HMR, zero-config static production bundle, clean styling. |
| State & Undo/Redo | **Zustand** (scoped Assembly history stack) | Tiny (~1 KB), clean selectors outside React for Three.js. `Ctrl+Z` / `Ctrl+Shift+Z` routes to CodeMirror when the DSL editor has focus and to Zustand's Assembly history otherwise — zero undo collisions. |
| 3D Rendering | **Three.js (direct, no R3F)** | Direct imperative control over custom face raycasting, `LineSegments2` print outlines, drag/`Shift`-drag planes, and singleton offscreen PDF snapshots. |
| Code Editor | **CodeMirror 6** (minimal view + state) | Line numbers, active-line cursor sync, inline error diagnostics, native text undo/redo. |
| PDF Export | **jsPDF** | Battle-tested pure-JS vector + image PDF generation, no WASM required. |
| Testing | **Vitest + Playwright (Chromium)** | Vitest for fast pure-TS unit & headless pipeline tests; Playwright + SwiftShader WebGL for real Chrome E2E, PDF export, and container smoke tests. |

### 9.2 Repository & Module Structure

```text
woodworking/
├── Dockerfile
├── docker-compose.yml
├── nginx.conf
├── package.json
├── docs/
│   ├── design-doc.md
│   └── mockups/
│       ├── 01-cut-editor.jpg
│       ├── 02-assembly-view.jpg
│       └── 03-cutlist-pdf-preview.jpg
└── src/
    ├── main.tsx
    ├── App.tsx
    ├── store/
    │   └── projectStore.ts       # Single Zustand store + scoped Assembly undo/redo
    ├── dsl/
    │   ├── units.ts              # Imperial fraction parser (+/-) & formatter (e.g. 3 1/2")
    │   ├── lumber.ts             # US nominal-to-actual lookup table
    │   ├── parser.ts             # Line tokenizer + AST parser
    │   └── evaluator.ts          # Executes AST -> Map<partId, ConvexPart> + diagnostics
    ├── geometry/
    │   ├── halfSpace.ts          # Convex polyhedron planar split + right-handed cap (~150 LOC)
    │   ├── meshBuilder.ts        # ConvexPart -> Three.js BufferGeometry + triangleToFaceId
    │   └── alignment.ts          # Shortest-arc Parallel, Mate (-nB), & Flush (+nB) math
    ├── viewport/
    │   ├── CutPreviewScene.ts    # Cut Editor 3D scene (multi-stock layout, exploded tree, cut plane)
    │   ├── AssemblyScene.ts      # Assembly 3D scene (XZ/Shift-Y drag, rotate, face picker)
    │   └── PdfRenderer.ts        # Singleton offscreen 4-view capture + 8-corner framing
    ├── cutlist/
    │   └── optimizer.ts          # Strictly 1D demand grouping, 8'/10'-16' policy, B&B/BFD solver
    ├── pdf/
    │   └── exportPdf.ts          # Multi-page Letter PDF composer via jsPDF -> Blob URL
    ├── storage/
    │   └── fileSystem.ts         # Chrome File System Access API (.json accept) + fallback
    └── ui/
        ├── TopBar.tsx
        ├── CutEditorView.tsx
        ├── AssemblyView.tsx
        └── CutListView.tsx
```

### 9.3 Data Flow

```mermaid
flowchart TD
    DSL["DSL Text\n(projectStore.cutScript)"] --> Eval["dsl/evaluator.ts\n+ geometry/halfSpace.ts"]
    Eval --> Parts["Derived Parts Map\n(Centered ConvexPart + Logical Faces)"]
    Eval --> Diags["Line Diagnostics &\nActive Cut Plane"]
    Parts --> CutScene["CutPreviewScene\n(Multi-Stock & Exploded Parts)"]
    Parts --> AssmScene["AssemblyScene\n(Instantiated Meshes + Face Picker)"]
    Inst["Assembly Instances\n(projectStore.instances)"] --> AssmScene
    Parts --> Opt["cutlist/optimizer.ts"]
    Inst --> Opt
    Opt --> Plans["1D BoardCutPlan[] & BOM"]
    Plans --> CutUI["CutListView\n(1D Diagrams + Native PDF iframe)"]
    Plans --> PDF["pdf/exportPdf.ts\n+ Singleton PdfRenderer"]
    Inst --> PDF
```

---

## 10. Docker & Nginx Self-Hosted Deployment

Knifeline compiles to static HTML/JS/CSS served by Nginx in a minimal Docker container (~25 MB final image). Run `docker compose up --build` to build and serve the production SPA locally at `http://localhost:8080` (override the host port with `KNIFELINE_PORT`).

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
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1/healthz || exit 1
```

### 10.2 `nginx.conf`

```nginx
server {
    listen 80;
    server_name _;
    root /usr/share/nginx/html;
    index index.html;

    gzip on;
    gzip_types text/plain text/css text/javascript application/javascript application/json image/svg+xml;

    location = /healthz {
        access_log off;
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
      - "${KNIFELINE_PORT:-8080}:80"
```

> **Note on Chrome File System Access API over HTTP:** Chrome enables `window.showOpenFilePicker` / `showSaveFilePicker` on `https://` origins and `http://localhost`. If accessing a self-hosted instance over a LAN address via plain HTTP, Chrome restricts the File System Access API unless the origin is served over HTTPS (e.g., behind a TLS reverse proxy) or added to `chrome://flags/#unsafely-treat-insecure-origin-as-secure`. Knifeline's storage layer automatically detects `typeof window.showSaveFilePicker === 'function'` and seamlessly falls back to standard file-picker upload and JSON download so saving/loading always works regardless of origin.

---

## 11. Implementation Roadmap & Testing Plan

### Phased Build Plan

| Milestone | Scope | Exit Criteria |
| --- | --- | --- |
| **M1 — Cut DSL & Convex Engine** | Units/fraction parser (`+/-`, div-by-zero guard), lumber presets, DSL parser/static checker/evaluator (`@` active-piece binding, `_` discard convention, long-point anchoring, stop-block kerf), `halfSpace.ts` convex splitter + origin re-zeroing, Cut Editor UI with CodeMirror 6 + multi-stock 3D exploded preview & cursor-synced cut plane. | Typing the sawhorse DSL renders exact `32.0"` mitered parts, catches missing active piece statically, hides `_` remainders, and re-evaluates in `< 5 ms`. |
| **M2 — 3D Assembly & Face Alignment** | Parts Library, floor-resting spawning, safe `XZ` drag + `Shift`-drag vertical `Y` (mid-drag re-anchor + top-down/grazing guards), Rotate gizmo, Grid/Angle snap, non-raycastable floor, logical-face picking, **Parallel (P)**, **Mate (M)**, & **Flush (F)** tools, Inspector (`Drop to Floor`), scoped Undo/Redo, orphan-part protection. | User can assemble the full sawhorse, mate legs to the top beam and flush outer faces in 2 clicks without flipping, and edit DSL dimensions live. |
| **M3 — Cut List & PDF Export** | Strictly 1D demand aggregation, conservative angled-cut X-kerf, `8'`/`10'`–`16'` optimization with `50k`-node cutoff, Cut List UI with scaled SVG 1D diagrams, singleton offscreen 4-view Three.js renderer (8-corner framing + unified ortho scale + `LineSegments2`), `jsPDF` multi-page export + native Chrome PDF `<iframe>` preview. | Preview and exported PDF match 100% WYSIWYG with crisp `2px` outlines, aligned vector dimension lines, BOM, Parts Table, and kerf-accurate 1D board layouts. |
| **M4 — Persistence & Docker Packaging** | `.knifeline.json` schema validation, Chrome FS Access API (`accept: ['.json']`, `Ctrl+S` in-place save) + fallback, editable project title & kerf popover, `Dockerfile`, `nginx.conf`, `docker-compose.yml`, smoke test in Chrome. | `docker compose up --build` serves the production bundle on port `8080` and passes full create → save → reload → export PDF workflow. |

### Verification & Unit Test Strategy (Vitest)

All critical CAD math lives in pure, headless TypeScript modules decoupled from React and WebGL, making deterministic testing trivial:
- **`units.test.ts`:** Positive/negative fractional parsing (`-14 1/2"`, `8' 4 1/4"`, `1/8"`), zero-denominator rejection (`1/0"`), round-trip formatting to nearest `1/16"`.
- **`parser.test.ts`:** Static active-piece tracking (`-> leg, @` vs `-> @, x`), static error when calling `trim`/`crosscut`/`rip` with no active piece or using `-> @, @`, `trim` preserving active piece, `_` discard reuse, and duplicate-name rejection.
- **`halfSpace.test.ts`:** Watertightness (Euler characteristic $V - E + F = 2$ for every split polyhedron), stop-block accuracy (`crosscut 32"` produces exact `32.0"` `<partA>` and `L - 32 - k` `<partB>`), volume conservation ($\text{vol}(A) + \text{vol}(B) + \text{vol}(\text{kerf}) = \text{vol}(\text{orig})$), coplanar no-op split (`trim left 0"` at `0°`), outward CCW cap normals, continuous long-point anchoring for compound miters, and centered local origin.
- **`alignment.test.ts`:** `Mate` asserts $\hat{n}_A' \cdot (-\hat{n}_B) > 1 - 10^{-6}$ and zero signed plane distance; `Flush` asserts $\hat{n}_A' \cdot (+\hat{n}_B) > 1 - 10^{-6}$ without flipping nearly-aligned parts; zero extraneous twist around $\hat{n}_A$; horizontal-board 180° flip uses world `Y` axis.
- **`optimizer.test.ts`:** `8'` default packing optimality, kerf boundary cases (three `32"` pieces + two `1/8"` kerfs = `96.25"` spills to a second `8'` board), angled-cut projected kerf (`k / cos(45°) = 0.177"`), oversized board stepping (`[100", 40"]` packs onto one `12'` board), `ε = 1e-4"` FP tolerance, and `50,000`-node B&B fallback latency (`< 15 ms`).

### Integration Testing Strategy

Integration testing is layered into three tiers so most regressions are caught in `< 1 s` without a browser, while real Chrome, WebGL, and Nginx container behavior are verified end-to-end:

1. **Headless Core-Pipeline Integration Tests (Vitest, `< 1 s`):**
   - Wires the full headless pipeline (`DSL → parser/static checker → evaluator + halfSpace → alignment → optimizer → .knifeline.json round-trip → jsPDF`) using complete project fixtures (Sawhorse, `> 8'` bench, ripped frame) with stubbed 1×1 PNGs for the WebGL view capture step.
   - Verifies watertight centered parts, multi-step `Mate` + `Flush` world-space coplanarity on mitered joints, orphan-part preservation during transient DSL typos, exact BOM/kerf/non-overlap invariants, `.knifeline.json` serialization fidelity, and valid multi-page `%PDF-` output containing expected BOM/schedule text.

2. **Real-Browser E2E & WebGL Tests (Playwright + Headless Chromium):**
   - Runs against Chromium with software WebGL (`--use-gl=angle --use-angle=swiftshader`, requiring no GPU in CI) covering four core user journeys:
     - **Cut Editor & Static Diagnostics:** Edit the sawhorse DSL in CodeMirror → verify Resulting Parts tray (`leg`, `top_beam`, `brace`, `gusset`), `_` hiding, static active-piece error when `@` is omitted before a subsequent cut, and non-blank WebGL rendering with zero console/WebGL errors.
     - **3D Assembly, Dragging & Alignment:** Spawn parts (asserting `worldMinY === 0`), test `XZ` drag and mid-drag `Shift` vertical `Y` drag, execute `Mate (M)` and `Flush (F)`, verify Inspector transform readouts, and verify scoped `Ctrl+Z` undo/redo. Uses a lightweight test-only helper (`projectFaceToScreen(instanceId, faceIndex)`) to click exact projected face coordinates deterministically instead of brittle hardcoded pixels.
     - **Cut List, Native PDF Preview & Export:** Verify Shopping List KPIs and SVG 1D board diagrams match assembly counts, assert the `<iframe src="blob:...">` preview loads, capture the Playwright download from **Export PDF Plan** (valid `%PDF-` header & page count), and switch tabs repeatedly to confirm zero `webglcontextlost` warnings.
     - **Chrome Filesystem Persistence (Both Paths):** Mock `window.showOpenFilePicker` / `window.showSaveFilePicker` via `page.addInitScript` (asserting `accept` passes only `['.json']`) to verify `Save → Reset → Open`, and separately delete `window.showSaveFilePicker` to verify the HTTP `<input type="file">` / Blob download fallback.
   - **Targeted Visual Regression (Optional):** Run `toMatchSnapshot()` strictly on the 4 isolated PNGs produced by `PdfRenderer` (Isometric, Front, Side, Top) for the fixed sawhorse fixture to catch `LineSegments2` stroke weight, `polygonOffset` z-fighting, or orthographic framing regressions without flaky full-page UI diffs.

3. **Production Container Smoke Test (Docker Parity):**
   - Builds and runs the multi-stage Nginx image (`docker compose up --build -d`) and verifies:
     - `GET /healthz` → `200 ok`
     - `GET /` → `200`, `Cache-Control: no-cache`, gzip enabled
     - `GET /assets/<hash>.js` → `200`, `Cache-Control: public, immutable`
     - `GET /any-spa-path` → falls back to `index.html`
   - Runs the Playwright E2E suite against `http://localhost:8080` to validate the exact containerized production bundle before deployment.

---

## 12. Planned Git Commit Sequence

Each commit is scoped to keep the tree compiling and passing tests at every step:

### Setup & Docs
1. `docs: add Knifeline design document and UI mockups` — Commit `docs/design-doc.md` and `docs/mockups/*.jpg`.
2. `chore: scaffold Vite + React + TypeScript + Tailwind + Vitest app` — Initialize `package.json`, `tsconfig.json`, Vite/Tailwind/Vitest configs, `.gitignore`, and the base `App.tsx` shell with the 3-mode top bar.

### M1 — Cut DSL & Convex Engine
3. `feat(dsl): add imperial unit parser/formatter and US nominal lumber table` — `src/dsl/units.ts`, `src/dsl/lumber.ts`, and `units.test.ts`.
4. `feat(geometry): implement convex half-space splitter and Three.js mesh builder` — `src/geometry/halfSpace.ts` (stop-block kerf, coplanar guard, right-handed cap winding, area-weighted centroids, local origin centering), `src/geometry/meshBuilder.ts`, and `halfSpace.test.ts`.
5. `feat(dsl): implement Cut DSL parser, static active-piece checker, and evaluator` — `src/dsl/parser.ts`, `src/dsl/evaluator.ts` (`stock`, `select`, `trim`, `crosscut`, `rip`, `@` active-piece handoff, `_` discard, long-point anchoring, cumulative `explodeOffset`), and `parser.test.ts`.
6. `feat(cut-editor): add Cut Editor UI with CodeMirror 6 and 3D exploded stock preview` — `projectStore.ts`, `CutPreviewScene.ts` (multi-stock `+Z` layout, cursor-synced cut plane, Exploded/Assembled toggle, Reset View), `CutEditorView.tsx`, and Resulting Parts tray.

### M2 — 3D Assembly & Face Alignment
7. `feat(alignment): implement shortest-arc Parallel, Mate, and Flush math` — `src/geometry/alignment.ts` (opposing `-nB`, co-directional `+nB`, horizontal-board Y-axis 180° flip, Face A centroid pivot) and `alignment.test.ts`.
8. `feat(assembly): build 3D Assembly viewport with XZ/Shift-Y drag, rotate gizmo, and snapping` — `AssemblyScene.ts` (floor-resting spawn, grazing-angle & top-down drag guards, mid-drag Shift re-anchor, non-raycastable floor grid, Grid/Angle snap), Parts Library sidebar, and Inspector (`Drop to Floor`, numeric inputs, Duplicate/Delete).
9. `feat(assembly): add logical-face picking, Parallel/Mate/Flush tools, and scoped undo/redo` — Face highlight overlays + normal arrows, alignment popover, scoped `Ctrl+Z` / `Ctrl+Shift+Z` history, and orphan-part preservation during transient DSL errors.

### M3 — Cut List & PDF Export
10. `feat(cutlist): implement strictly 1D kerf-aware cut-list optimizer` — `src/cutlist/optimizer.ts` (demand grouping, end-cut metadata, conservative `k / (cos α cos β)` angled kerf, `8'`/`10'`–`16'` stepping, 50k-node B&B + BFD/2-opt fallback) and `optimizer.test.ts`.
11. `feat(pdf): add singleton offscreen 4-view renderer and jsPDF plan generator` — `src/viewport/PdfRenderer.ts` (8-corner framing, unified orthographic scale, `polygonOffset`, `LineSegments2` 2px edges) and `src/pdf/exportPdf.ts` (Assembly Views, BOM, Parts Schedule, and vector 1D board cutting diagrams).
12. `feat(cutlist-ui): add Cut List view with 1D SVG board diagrams and native PDF preview` — `CutListView.tsx` (KPI cards, scaled SVG board diagrams, Parts Schedule table, `<iframe src={blobUrl}>` WYSIWYG preview, Export PDF button).

### M4 — Persistence, Integration Tests & Docker Deployment
13. `feat(storage): add Chrome File System Access persistence, fallback, and project settings UI` — `src/storage/fileSystem.ts` (`accept: ['.json']`, in-place `Ctrl+S`, dirty-state guard, file-input/Blob fallback), inline-editable project title, and Kerf settings popover.
14. `test(integration): add headless pipeline tests and Playwright Chromium E2E suite` — Vitest end-to-end project fixtures plus Playwright SwiftShader WebGL journeys (Cut Editor, Assembly/Alignment, Cut List/PDF export, and Save/Load paths).
15. `chore(deploy): add Dockerfile, nginx.conf, docker-compose, and container smoke test` — Multi-stage Nginx build (`/healthz`, gzip, `no-cache` on `index.html`), `docker-compose.yml`, and container smoke test.
