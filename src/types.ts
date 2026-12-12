/**
 * Canonical shared TypeScript interfaces for Knifeline CAD.
 * Derived directly from docs/design-doc.md (Sections 3, 4, 5, 6, 8).
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type StockMaterial = 'lumber' | 'plywood';

export interface StockProfile {
  /** Nominal label (e.g. "2x4"), custom dimension label (e.g. '1.25"x4.5"'), or plywood (e.g. '3/4" plywood') */
  label: string;
  /** Actual thickness along stock +Y in inches (e.g. 1.5 for 2x4, 0.75 for 3/4" plywood) */
  thickness: number;
  /** Actual width along stock +Z in inches (e.g. 3.5 for 2x4, 48 for 4'x8' plywood) */
  width: number;
  /** True when matched from the US S4S nominal dimensional lumber table */
  isNominal?: boolean;
  /** Stock material category ('lumber' | 'plywood'); omitted defaults to 'lumber' */
  material?: StockMaterial;
}

export interface CutMeta {
  /** 1-based line number in the DSL script */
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

export interface Face {
  /** Ephemeral logical face ID per evaluation (not persisted) */
  id: string;
  /** Unit outward normal in part-local coordinates */
  normal: Vec3;
  /** Counter-clockwise ordered coplanar polygon vertices */
  vertices: Vec3[];
  /** Area-weighted polygon centroid */
  centroid: Vec3;
  origin: 'stock' | 'cut';
  cutMeta?: CutMeta;
}

export interface PartEdge {
  /** Deterministic logical edge ID derived from deduplicated polyhedron edges */
  id: string;
  /** First endpoint in part-local coordinates */
  start: Vec3;
  /** Second endpoint in part-local coordinates */
  end: Vec3;
  /** Midpoint in part-local coordinates */
  midpoint: Vec3;
  /** Unit direction vector from start toward end in part-local coordinates */
  direction: Vec3;
  /** Edge length in inches */
  length: number;
}

export interface ConvexCell {
  faces: Face[];
}

export interface JoineryFeatureMeta {
  kind: 'dado' | 'groove' | 'cutout';
  lineNumber: number;
  /** Stock-local axis-aligned extents along grain X and flat width Z (for board diagram overlays) */
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
  /** Cut depth in inches */
  depth: number;
  isThrough: boolean;
  miterDeg: number;
  rollDeg: number;
  /** Full self-contained shop instruction text for PDF checklist */
  stepDescription: string;
}

export interface ConvexPart {
  /** Part name from DSL (or internal preview ID for discarded/anonymous pieces) */
  id: string;
  /** Source lumber cross-section profile */
  stockProfile: StockProfile;
  /** Guaranteed watertight outer boundary faces, centered around (0, 0, 0) */
  faces: Face[];
  /** Convex-cell decomposition for non-convex parts (if omitted, part is a single cell `{ faces: part.faces }`) */
  cells?: ConvexCell[];
  /** Recorded joinery features (dados, grooves, cutouts) for Cut List diagrams & PDF steps */
  joineryFeatures?: JoineryFeatureMeta[];
  /** Exact dimensions in original stock grain frame (X=length, Y=thickness, Z=width) */
  dimensions: {
    length: number;
    thickness: number;
    width: number;
  };
  /** Stock-space placement & exploded vector used strictly by CutPreviewScene */
  previewTransform: {
    stockCenter: Vec3;
    explodeOffset: Vec3;
  };
  /** 1-based DSL line number that produced/named this piece */
  sourceLine?: number;
  /** 0-based stock board index for multi-stock Cut Editor layout */
  stockIndex?: number;
  /** Original raw stock length in inches (e.g. 96 for 8' board or 4'x8' sheet, 48 for 2'x4' sheet) */
  stockLength?: number;
  /** True for `_`, `_name`, or anonymous pieces shown only in Cut Editor preview */
  discarded?: boolean;
}

export interface FacePaint {
  /** Normalized lowercase 6-digit hex color string (e.g. "#26466d") */
  color: string;
  /** Translucency factor in [0, 1]: 0 = solid opaque paint, 0.5 = wood stain/wash, 1 = bare wood */
  translucency: number;
}

export interface PartInstance {
  /** Stable instance UUID */
  id: string;
  /** User-facing instance label (e.g. "leg #4") */
  label: string;
  /** References ConvexPart.id from the Cut Editor */
  partId: string;
  /** World-space position of the part bounding-box center in inches */
  position: [number, number, number];
  /** Unit orientation quaternion [x, y, z, w] */
  quaternion: [number, number, number, number];
  /** Optional per-face paint/stain finishes keyed by logical face ID */
  facePaints?: Record<string, FacePaint>;
}

export interface GridSnapSettings {
  enabled: boolean;
  /** Snap step in inches (e.g. 0.0625, 0.125, 0.25, 0.5, 1) */
  step: number;
}

export interface AngleSnapSettings {
  enabled: boolean;
  /** Snap increment in degrees (e.g. 15, 5, 1) */
  stepDeg: number;
}

export interface ProjectSettings {
  units: 'imperial';
  /** Saw blade kerf width in inches (default 0.125) */
  kerf: number;
  gridSnap: GridSnapSettings;
  angleSnap: AngleSnapSettings;
  /** Optional list of project-wide muted Cut Editor lint rule codes */
  mutedLintRules?: string[];
  /** When true, plywood parts may rotate 90° on sheet goods ignoring face grain direction (default false) */
  allowSheetRotation?: boolean;
}

export interface ShopPreferences {
  /** Default saw blade kerf width in inches for new projects (default 0.125) */
  defaultKerf: number;
  /** Max miter saw stop angle in degrees before warning (default 45) */
  miterStopMaxDeg: number;
  /** Max blade bevel tilt angle in degrees before warning (default 45) */
  bevelStopMaxDeg: number;
  /** Max angled crosscut width span in inches (default 5.5) */
  miterSawWidthCap: number;
  /** Max single-pass square vertical blade cut depth in inches (default 3.55) */
  bladeDepthSquareCap: number;
  /** Max single-pass beveled vertical blade cut depth in inches (default 3.25) */
  bladeDepthBevelCap: number;
  /** Max non-through router/joinery depth in inches (default 1.0) */
  routerDepthCap: number;
  /** Min safe square crosscut piece length in inches (default 2.0) */
  tinyCrosscutSquareMin: number;
  /** Min safe angled crosscut piece length in inches (default 3.0) */
  tinyCrosscutAngledMin: number;
  /** Min safe rip width / sliver in inches (default 0.5) */
  thinRipSliverMin: number;
}

export interface SavedCamera3DState {
  position: [number, number, number];
  target: [number, number, number];
  projection?: 'perspective' | 'orthographic';
  /** Effective orthographic frustum half-height in world inches (preserved across Ortho zoom) */
  orthoHalfHeight?: number;
}

export interface SavedDrawingCameraState {
  panX: number;
  panY: number;
  zoom: number;
}

export interface DrawingPoint {
  id: string;
  x: number;
  y: number;
}

export interface DrawingLine {
  id: string;
  p1Id: string;
  p2Id: string;
  construction?: boolean;
}

export interface DrawingCircle {
  id: string;
  centerId: string;
  radius: number;
  construction?: boolean;
}

export interface DrawingText {
  id: string;
  x: number;
  y: number;
  text: string;
}

export type DrawingConstraintKind =
  | 'length'
  | 'distance'
  | 'angle'
  | 'parallel'
  | 'perpendicular'
  | 'collinear'
  | 'horizontal'
  | 'vertical'
  | 'coincident'
  | 'fix'
  | 'radius'
  | 'diameter'
  | 'equal'
  | 'point-on-line'
  | 'point-on-circle'
  | 'midpoint';

export interface DrawingConstraint {
  id: string;
  kind: DrawingConstraintKind;
  entityIds: string[];
  value?: number;
  x?: number;
  y?: number;
  driven?: boolean;
  name?: string;
  labelOffset?: { dx: number; dy: number };
}

export interface DrawingVariable {
  name: string;
  value: number;
  unit: 'length' | 'angle';
  constraintId: string;
  driven: boolean;
}

export interface DrawingRegionDepth {
  id: string;
  /** Canonical sorted DrawingLine IDs forming the closed loop */
  edgeIds: string[];
  /** Partial pocket depth in inches, or 'through' for a full-thickness cutout */
  depth: number | 'through';
  /** Optional named Drawing variable driving the depth */
  varName?: string;
}

export interface DrawingDocument {
  points: DrawingPoint[];
  lines: DrawingLine[];
  circles: DrawingCircle[];
  texts: DrawingText[];
  constraints: DrawingConstraint[];
  gridSnap: GridSnapSettings;
  regionDepths?: DrawingRegionDepth[];
}

export type DrawingTool =
  | 'select'
  | 'point'
  | 'line'
  | 'circle'
  | 'rectangle'
  | 'text'
  | 'dimension'
  | 'measure'
  | 'pocket'
  | 'export'
  | DrawingConstraintKind;

export interface DrawingDragTarget {
  pointId: string;
  x: number;
  y: number;
  weight?: number;
}

export interface DrawingSolveResult {
  doc: DrawingDocument;
  status: 'solved' | 'conflicted';
  maxResidual: number;
  constraintResiduals: Record<string, number>;
  conflictedIds: string[];
}

export type AssemblyConstraintKind =
  | 'parallel'
  | 'mate'
  | 'flush'
  | 'mate-edge'
  | 'fix';

export interface AssemblyFaceSignature {
  instanceId: string;
  faceId?: string;
  origin: 'stock' | 'cut';
  localNormal: [number, number, number];
  localCentroid: [number, number, number];
  /** Normalized position of centroid within part bbox [-1, 1] per axis for robust tie-breaking across length changes */
  localNormalizedCentroid?: [number, number, number];
}

export interface AssemblyEdgeSignature {
  instanceId: string;
  localStart: [number, number, number];
  localEnd: [number, number, number];
  localMidpoint: [number, number, number];
  localNormalizedMidpoint?: [number, number, number];
}

export type AssemblyConstraint =
  | {
      id: string;
      kind: 'parallel' | 'mate' | 'flush';
      source: AssemblyFaceSignature;
      target: AssemblyFaceSignature;
      parallelMode?: 'opposing' | 'codirectional';
    }
  | {
      id: string;
      kind: 'mate-edge';
      source: AssemblyEdgeSignature;
      target: AssemblyEdgeSignature;
    }
  | {
      id: string;
      kind: 'fix';
      instanceId: string;
    };

export interface AssemblyConstraintStatus {
  status: 'ok' | 'broken' | 'conflict';
  message?: string;
}

export interface ProjectFile {
  schemaVersion: 1;
  name: string;
  settings: ProjectSettings;
  cutScript: string;
  assembly: {
    instances: PartInstance[];
    constraints?: AssemblyConstraint[];
  };
  drawing?: DrawingDocument;
}

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export type DiagnosticCategory =
  | 'syntax'
  | 'geometry'
  | 'safety'
  | 'tool-capacity'
  | 'structural'
  | 'practice';

export interface Diagnostic {
  /** 1-based line number in the DSL script */
  lineNumber: number;
  message: string;
  severity: DiagnosticSeverity;
  /** Stable machine-readable lint rule code (e.g. "miter-exceeds-saw-stop") */
  code?: string;
  /** Semantic diagnostic category for UI grouping & badges */
  category?: DiagnosticCategory;
  /** Actionable shop fix suggestion */
  suggestion?: string;
  /** Optional 1-based start column */
  column?: number;
  /** Optional 1-based end column */
  endColumn?: number;
}

export interface CutPlaneMeta {
  /** 1-based DSL line number */
  lineNumber: number;
  /** 0-based stock board index for multi-stock +Z layout */
  stockIndex: number;
  kind: 'crosscut' | 'rip' | 'trim' | 'dado' | 'groove' | 'cutout';
  /** Unit normal of the cut plane in stock-local coordinates */
  normal: Vec3;
  /** Plane constant d in (normal · p = d), stock-local coordinates */
  distance: number;
  /** Visual anchor point on the cut plane in stock-local coordinates */
  center: Vec3;
  /** Cumulative explode offset matching the cut gap in Exploded view */
  explodeOffset: Vec3;
  /** Suggested visual plane quad dimensions in inches */
  size: {
    width: number;
    height: number;
  };
  /** User-requested distance in inches for callout display */
  measuredDistance: number;
  miterDeg: number;
  bevelDeg: number;
  /** Optional formatted callout label, e.g. '32" · 15° miter' */
  label?: string;
}

export interface EvaluationResult {
  /** Surviving named non-discarded parts exposed to the Assembly Parts Library */
  parts: Map<string, ConvexPart>;
  /** All final leaf pieces (kept + discarded + anonymous) for Cut Editor 3D preview */
  previewParts: ConvexPart[];
  /** Cut plane overlays keyed by DSL line number for cursor-synced preview */
  cutPlanes: CutPlaneMeta[];
  /** Static and runtime diagnostics with 1-based line numbers */
  diagnostics: Diagnostic[];
}

export interface EndCutSpec {
  miterDeg: number;
  bevelDeg: number;
  isSquare: boolean;
  /** Shop-readable description, e.g. "Square", "15° miter", "30° bevel" */
  label: string;
}

export interface OutlinePoint2D {
  /** Longitudinal position in inches [0, cutLength] along the segment */
  x: number;
  /** Normalized board-width position [0, 1] (0 = top edge minZ, 1 = bottom edge maxZ) */
  z: number;
}

export interface BevelLine2D {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
}

export interface JoineryOverlay2D {
  kind: 'dado' | 'groove' | 'cutout';
  /** Longitudinal start in inches [0, cutLength] along the segment */
  xMin: number;
  /** Longitudinal end in inches [0, cutLength] along the segment */
  xMax: number;
  /** Normalized board-width start [0, 1] (0 = top edge minZ, 1 = bottom edge maxZ) */
  zMin: number;
  /** Normalized board-width end [0, 1] */
  zMax: number;
  /** True when the joinery cuts all the way through board thickness */
  isThrough: boolean;
  /** Optional miter angle in degrees (non-zero for angled dados) */
  miterDeg?: number;
}

export interface BoardCutSegment {
  partId: string;
  instanceId?: string;
  /** Tape-measure start coordinate from board 0" end in inches */
  start: number;
  /** Tape-measure end coordinate from board 0" end in inches */
  end: number;
  /** Exact long-point length along grain in inches */
  cutLength: number;
  /** Projected kerf width k_x consumed immediately after this cut in inches */
  kerfAfter: number;
  leftEnd: EndCutSpec;
  rightEnd: EndCutSpec;
  /** Optional top-down 2D convex hull polygon of the cut piece (x in [0, cutLength], z in [0, 1]) */
  outline?: OutlinePoint2D[];
  /** Optional dashed inner crease lines for beveled end cuts (x in [0, cutLength], z in [0, 1]) */
  bevelLines?: BevelLine2D[];
  /** Optional dashed top-down joinery overlays (dados, grooves, cutouts) */
  joineryOverlays?: JoineryOverlay2D[];
}

export interface BoardCutStep {
  kind:
    | 'rip'
    | 'crosscut'
    | 'trim'
    | 'square'
    | 'roll'
    | 'use-full'
    | 'dado'
    | 'groove'
    | 'cutout';
  /** Clean single-line cut instruction (WinAnsi-safe for jsPDF Helvetica) */
  description: string;
  /** Set ONLY on the final cut that produces a finished piece */
  finishedPartId?: string;
  partId: string;
}

export interface BoardCutPlan {
  /** 1-based board display index */
  boardIndex: number;
  /** Demand group key (e.g. "2x4" or "2x4@1.5") */
  groupKey: string;
  stockProfile: StockProfile;
  /** Present when parts on this board are ripped narrower than stockProfile.width */
  rippedWidth?: number;
  /** Present when parts on this board are resawn thinner than stockProfile.thickness */
  rippedThickness?: number;
  /** Human-readable header label (e.g. '2x4' or '2x4 (rip to 1 1/2")') */
  headerLabel: string;
  /** Purchased raw board length in inches (96, 120, 144, 168, 192, or custom) */
  boardLength: number;
  /** True if part length exceeded 192" and required a custom length fallback */
  isCustomLength: boolean;
  segments: BoardCutSegment[];
  /** Individual physical shop cuts in execution order */
  steps: BoardCutStep[];
  /** Total linear inches consumed by segments and kerfs */
  usedLength: number;
  /** Remaining usable offcut tail length in inches */
  offcutLength: number;
  /** Material yield percentage (0–100) for this board */
  yieldPercent: number;
}

export interface SheetPlacedPart {
  partId: string;
  partName: string;
  /** 1-based copy index for multiple instances of the same part */
  copyIndex: number;
  /** Left edge X coordinate on the sheet in inches [0, sheetLength] */
  x: number;
  /** Top edge Z coordinate on the sheet in inches [0, sheetWidth] */
  z: number;
  /** Placed X span on the sheet in inches (equals part width if rotated) */
  length: number;
  /** Placed Z span on the sheet in inches (equals part length if rotated) */
  width: number;
  /** True if rotated 90° relative to sheet face grain (X) */
  rotated: boolean;
  /** Optional top-down 2D convex hull polygon in placed-part frame (x in [0, length], z normalized in [0, 1] across width) */
  outline2D?: OutlinePoint2D[];
  /** Optional dashed top-down joinery overlays in placed-part frame (xMin/xMax in [0, length], zMin/zMax normalized in [0, 1] across width) */
  joinery2D?: JoineryOverlay2D[];
  leftCut?: EndCutSpec;
  rightCut?: EndCutSpec;
}

export interface SheetCutLine {
  orientation: 'rip' | 'crosscut';
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  /** Cut coordinate in sheet inches (Z for 'rip', X for 'crosscut') */
  position: number;
  label: string;
}

export interface SheetCutStep {
  id: string;
  text: string;
  kind: 'rip' | 'crosscut' | 'trim' | 'joinery';
  resultingPartName?: string;
}

export interface SheetCutPlan {
  /** 1-based sheet display index */
  sheetIndex: number;
  stockProfile: StockProfile;
  /** Sheet length along face grain (X) in inches (e.g. 96 for 4'×8') */
  sheetLength: number;
  /** Sheet width across grain (Z) in inches (e.g. 48 for 4'×8') */
  sheetWidth: number;
  /** Human-readable sheet label (e.g. "4'×8' sheet", "2'×4' panel", "5'×5' sheet") */
  sheetLabel: string;
  placedParts: SheetPlacedPart[];
  cutLines: SheetCutLine[];
  cutSteps: SheetCutStep[];
  /** Sum of placed part areas in square inches */
  usedArea: number;
  /** Total sheet area (sheetLength * sheetWidth) in square inches */
  totalArea: number;
  /** Unused sheet area in square inches */
  wasteArea: number;
  /** Unused area percentage (0–100) */
  wastePercent: number;
  /** Whether 90° grain rotation was permitted during packing */
  grainRotationAllowed: boolean;
}

export interface BomEntry {
  stockLabel: string;
  boardLength: number;
  /** Formatted feet-inches label (e.g. "8'-0\"") or sheet label (e.g. "4'×8' sheet") */
  boardLengthLabel: string;
  quantity: number;
  rippedNote?: string;
  isCustomLength?: boolean;
  material?: StockMaterial;
  sheetWidth?: number;
  sheetLength?: number;
}

export interface PartsScheduleRow {
  partId: string;
  quantity: number;
  stockLabel: string;
  rippedWidth?: number;
  rippedThickness?: number;
  cutLength: number;
  leftEnd: EndCutSpec;
  rightEnd: EndCutSpec;
  /** Combined shop-readable end-cut summary, e.g. "Square / 15° miter" */
  endCutsLabel: string;
}

export interface CutListResult {
  kerf: number;
  boards: BoardCutPlan[];
  sheetPlans: SheetCutPlan[];
  bom: BomEntry[];
  schedule: PartsScheduleRow[];
  totalPartLength: number;
  totalBoardLength: number;
  overallYieldPercent: number;
  warnings: string[];
}

export type AppMode = 'drawing' | 'cut-editor' | 'assembly' | 'cut-list';

export type AssemblyTool =
  | 'move'
  | 'rotate'
  | 'parallel'
  | 'mate'
  | 'flush'
  | 'fix'
  | 'measure'
  | 'paint'
  | 'look-normal';

export type PickMenuCandidate =
  | {
      kind: 'face';
      instanceId: string;
      faceId: string;
      partLabel: string;
      faceLabel: string;
      facing: 'front' | 'back';
      occluded: boolean;
      distance: number;
      screenDistancePx: number;
    }
  | {
      kind: 'edge';
      instanceId: string;
      edgeId: string;
      partLabel: string;
      edgeLabel: string;
      occluded: boolean;
      distance: number;
      screenDistancePx: number;
    };

export type ProjectionMode = 'perspective' | 'orthographic';

export type CameraViewPreset = 'top' | 'front' | 'right';

export type AssemblyHealthSeverity = 'error' | 'warning' | 'info';
export type AssemblyHealthCategory = 'interference' | 'geometry' | 'stability' | 'joinery';

export interface AssemblyHealthHighlight {
  /** World-space polygon quad/patch to highlight (e.g., contact patch or floor hull) */
  polygon?: Vec3[];
  /** Optional world-space segment/bracket (e.g., gap line or CoM plumb-bob) */
  segment?: [Vec3, Vec3];
  /** Optional world-space OBB corners or cavity center + extents for blocked/unused channel */
  cavityFaces?: Vec3[][];
  /** Optional world-space point marker (e.g., CoM dot or floating part centroid) */
  point?: Vec3;
}

export interface AssemblyHealthIssue {
  id: string;
  code: string;
  severity: AssemblyHealthSeverity;
  category: AssemblyHealthCategory;
  title: string;
  message: string;
  suggestion: string;
  instanceIds: string[];
  highlight?: AssemblyHealthHighlight;
}

export interface AssemblyHealthReport {
  issues: AssemblyHealthIssue[];
  errorCount: number;
  warningCount: number;
  infoCount: number;
}
