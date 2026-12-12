import { create } from 'zustand';
import {
  cloneAssemblyConstraint,
  cloneAssemblyConstraints,
  computeFixedAnchorDistances,
  createEdgeSignature,
  createFaceSignature,
  generateAssemblyConstraintId,
  pruneConstraintsForDeletedInstance,
  replayAssemblyConstraints,
  resolveFaceSignature,
  swapAssemblyConstraint,
} from '../assembly/constraints';
import { optimizeCutList } from '../cutlist/optimizer';
import {
  createDefaultProjectSettings,
  createDefaultSawhorseInstances,
  DEFAULT_FILE_NAME,
  DEFAULT_PROJECT_NAME,
  DEFAULT_SAWHORSE_DSL,
} from '../defaults/defaultProject';
import {
  canonicalizeRegionEdgeIds,
  cloneDrawingDocument,
  createEmptyDrawing,
  createParametricRectangle,
  deleteDrawingEntities,
  DRAWING_CONSTRAINT_KIND_SET,
  evaluateConstraintValue,
  extractDrawingVariables,
  generateDrawingId,
  getRegionEdgeKey,
  isMeasurableConstraintKind,
  validateDrawingVariableName,
  type ParametricRectangleResult,
} from '../drawing/geometry';
import { evaluateDrawingSolveStatus, solveDrawing } from '../drawing/solver';
import {
  DEFAULT_SHOP_PREFERENCES,
  resolveShopPreferences,
} from '../dsl/cutLint';
import { evaluateCutScript } from '../dsl/evaluator';
import type { ExternalVariable } from '../dsl/expr';
export { createDefaultSawhorseInstances };
import {
  alignFacesParallel,
  autoMateInstance,
  DEFAULT_SPAWN_CLEARANCE,
  dropInstanceToFloor,
  extractPartEdges,
  findClearFloorSpawnPosition,
  flipParallelFace,
  flushFaces,
  getWorldFaceFrame,
  mateEdges,
  mateFaces,
  resolveParallelMode,
  type AutoMateResult,
} from '../geometry/alignment';
import { analyzeAssemblyHealth } from '../geometry/assemblyHealth';
import { collectCoplanarFaceIds } from '../geometry/meshBuilder';
export { DEFAULT_SPAWN_CLEARANCE, findClearFloorSpawnPosition };
import {
  clearLastFileHandle,
  loadAutosaveSnapshot,
  loadLastFileHandle,
  queryHandlePermission,
  readProjectFromHandle,
  requestHandlePermission,
  saveAutosaveSnapshot,
  saveLastFileHandle,
  writeProjectToHandle,
} from '../storage/autosave';
import {
  openProjectFromDisk,
  PROJECT_FILE_EXTENSION,
  PROJECT_SCHEMA_VERSION,
  saveProjectToDisk,
  slugifyProjectName,
} from '../storage/fileSystem';
import type {
  AngleSnapSettings,
  AppMode,
  AssemblyConstraint,
  AssemblyConstraintStatus,
  AssemblyHealthReport,
  AssemblyTool,
  ConvexPart,
  CutListResult,
  DrawingCircle,
  DrawingConstraint,
  DrawingDocument,
  DrawingDragTarget,
  DrawingLine,
  DrawingPoint,
  DrawingRegionDepth,
  DrawingSolveResult,
  DrawingText,
  DrawingTool,
  DrawingVariable,
  EvaluationResult,
  Face,
  FacePaint,
  GridSnapSettings,
  PartEdge,
  PartInstance,
  ProjectFile,
  ProjectSettings,
  SavedCamera3DState,
  SavedDrawingCameraState,
  ShopPreferences,
  Vec3,
} from '../types';

export interface FacePick {
  instanceId: string;
  faceId: string;
}

export interface EdgePick {
  instanceId: string;
  edgeId: string;
}

export interface MateFeedbackToast {
  message: string;
  id: number;
}

export interface ParallelFlipContext {
  facePickA: FacePick;
  facePickB: FacePick;
  id: number;
}

export type AlignmentAction = 'parallel' | 'flip' | 'mate' | 'flush';

export type AutosaveStatus = 'idle' | 'saving' | 'saved' | 'error';

export interface PendingReconnectHandle {
  handle: FileSystemFileHandle;
  fileName: string;
}

export interface InstanceTransformPatch {
  label?: string;
  position?: [number, number, number];
  quaternion?: [number, number, number, number];
}

export interface AssemblySnapshot {
  instances: PartInstance[];
  constraints: AssemblyConstraint[];
}

export interface ProjectStoreState {
  // Project metadata & persistence
  name: string;
  fileName: string | null;
  fileHandle: FileSystemFileHandle | null;
  isDirty: boolean;
  lastStorageError: string | null;
  autosaveStatus: AutosaveStatus;
  pendingReconnect: PendingReconnectHandle | null;
  hasPersistedSession: boolean;
  editRevision: number;

  // Settings & workspace state
  settings: ProjectSettings;
  shopPreferences: ShopPreferences;
  cutScript: string;
  mode: AppMode;
  activeCursorLine: number;
  cutPreviewExploded: boolean;

  // Session-only camera persistence (not written to .knifeline.json)
  projectLoadId: number;
  cutEditorCamera: SavedCamera3DState | null;
  assemblyCamera: SavedCamera3DState | null;
  drawingCamera: SavedDrawingCameraState | null;

  // Derived Cut DSL evaluation & orphan-part cache
  evaluation: EvaluationResult;
  partCache: Map<string, ConvexPart>;

  // Assembly state
  instances: PartInstance[];
  assemblyConstraints: AssemblyConstraint[];
  assemblyConstraintResults: Record<string, AssemblyConstraintStatus>;
  assemblyConstraintSubmode: boolean;
  assemblyToolIsPermanent: boolean;
  hoveredAssemblyConstraintId: string | null;
  assemblyHealth: AssemblyHealthReport;
  hoveredAssemblyHealthId: string | null;
  selectedInstanceId: string | null;
  activeTool: AssemblyTool | null;
  assemblyExploded: boolean;
  showAssemblyDimensions: boolean;
  hiddenInstanceIds: string[];
  facePickA: FacePick | null;
  facePickB: FacePick | null;
  edgePickA: EdgePick | null;
  lastParallelPair: ParallelFlipContext | null;
  mateFeedback: MateFeedbackToast | null;

  // Session-only Assembly face paint brush state (not persisted to .knifeline.json)
  paintColor: string;
  paintTranslucency: number;
  paintClearMode: boolean;

  // Scoped Assembly undo/redo history
  past: AssemblySnapshot[];
  future: AssemblySnapshot[];

  // 2D Parametric Drawing state
  drawing: DrawingDocument;
  drawingSolve: DrawingSolveResult;
  drawingVariables: DrawingVariable[];
  drawingTool: DrawingTool;
  drawingConstraintSubmode: boolean;
  drawingSelectedIds: string[];
  drawingHoveredConstraintId: string | null;
  selectedDrawingConstraintId: string | null;
  drawingPast: DrawingDocument[];
  drawingFuture: DrawingDocument[];

  // Derived lookup helpers
  isPartOrphaned: (partId: string) => boolean;
  getResolvedPart: (partId: string) => ConvexPart | undefined;
  isInstanceFixed: (instanceId: string) => boolean;
  getCutList: () => CutListResult;

  // Project & Cut Editor actions
  setCutScript: (script: string) => void;
  appendCutScriptBlock: (
    dslBlock: string,
    updatedDrawing?: DrawingDocument,
  ) => void;
  setProjectName: (name: string) => void;
  setKerf: (kerf: number) => void;
  setAllowSheetRotation: (allow: boolean) => void;
  updateShopPreferences: (patch: Partial<ShopPreferences>) => void;
  resetShopPreferences: () => void;
  setCutEditorCamera: (cam: SavedCamera3DState | null) => void;
  setAssemblyCamera: (cam: SavedCamera3DState | null) => void;
  setDrawingCamera: (cam: SavedDrawingCameraState | null) => void;
  setGridSnap: (patch: Partial<GridSnapSettings>) => void;
  setAngleSnap: (patch: Partial<AngleSnapSettings>) => void;
  muteLintRule: (code: string) => void;
  unmuteAllLintRules: () => void;
  setMode: (mode: AppMode) => void;
  setActiveCursorLine: (line: number) => void;
  setCutPreviewExploded: (exploded: boolean) => void;
  clearStorageError: () => void;

  // Assembly instance actions
  selectInstance: (id: string | null) => void;
  spawnInstance: (
    partId: string,
    position?: [number, number, number],
  ) => PartInstance | null;
  updateInstanceTransform: (
    id: string,
    patch: InstanceTransformPatch,
    recordHistory?: boolean,
  ) => void;
  duplicateSelectedInstance: () => PartInstance | null;
  deleteInstance: (id: string) => void;
  deleteSelectedInstance: () => void;
  dropSelectedToFloor: () => void;
  autoMateSelectedInstance: () => AutoMateResult | null;

  // Permanent Assembly Constraint actions
  setAssemblyConstraintSubmode: (open: boolean) => void;
  addAssemblyConstraint: (constraint: AssemblyConstraint) => void;
  deleteAssemblyConstraint: (id: string) => void;
  moveAssemblyConstraint: (id: string, direction: 'up' | 'down') => void;
  swapAssemblyConstraintDirection: (id: string) => void;
  toggleInstanceFixed: (instanceId: string) => void;
  applyFixToolToInstance: (instanceId: string) => void;
  setHoveredAssemblyConstraintId: (id: string | null) => void;
  setHoveredAssemblyHealthId: (id: string | null) => void;

  // Tool & face-alignment actions
  setActiveTool: (
    tool: AssemblyTool | null,
    options?: { permanent?: boolean },
  ) => void;
  setAssemblyTool: (
    tool: AssemblyTool | null,
    options?: { permanent?: boolean },
  ) => void;
  toggleTool: (
    tool: AssemblyTool,
    options?: { permanent?: boolean },
  ) => void;
  setAssemblyExploded: (exploded: boolean) => void;
  toggleAssemblyExploded: () => void;
  setShowAssemblyDimensions: (show: boolean) => void;
  toggleAssemblyDimensions: () => void;
  hideInstance: (instanceId: string) => void;
  unhideLastInstance: () => string | null;
  showAllHiddenInstances: () => void;
  cancelActiveCommand: (deselectInstance?: boolean) => void;
  pickFace: (instanceId: string, faceId: string) => void;
  pickEdge: (instanceId: string, edgeId: string) => void;
  clearFacePicks: () => void;
  applyFaceAlignment: (action: AlignmentAction) => boolean;
  flipLastParallel: () => boolean;
  clearLastParallelPair: () => void;
  clearMateFeedback: () => void;

  // Assembly face painting actions
  setPaintColor: (color: string) => void;
  setPaintTranslucency: (translucency: number) => void;
  setPaintClearMode: (clear: boolean) => void;
  selectProjectPaint: (color: string, translucency: number) => void;
  paintInstanceFace: (instanceId: string, faceId: string) => void;

  // Scoped Assembly undo/redo
  pushAssemblySnapshot: () => void;
  undoAssembly: () => void;
  redoAssembly: () => void;

  // 2D Parametric Drawing actions
  setDrawingTool: (tool: DrawingTool) => void;
  setDrawingConstraintSubmode: (open: boolean) => void;
  setDrawingSelectedIds: (ids: string[]) => void;
  setDrawingHoveredConstraintId: (id: string | null) => void;
  setSelectedDrawingConstraintId: (id: string | null) => void;
  setDrawingConstraintName: (
    constraintId: string,
    name: string | undefined,
  ) => { ok: boolean; error?: string };
  setDrawingConstraintLabelOffset: (
    constraintId: string,
    labelOffset: { dx: number; dy: number } | undefined,
    pushUndo?: boolean,
  ) => void;
  setDrawingGridSnap: (patch: Partial<GridSnapSettings>) => void;
  addDrawingPoint: (
    x: number,
    y: number,
    options?: { onLineId?: string },
  ) => DrawingPoint;
  addDrawingLine: (
    p1: { x: number; y: number } | string,
    p2: { x: number; y: number } | string,
    construction?: boolean,
    options?: { startOnLineId?: string; endOnLineId?: string },
  ) => DrawingLine | null;
  addDrawingCircle: (
    center: { x: number; y: number } | string,
    radius: number,
    construction?: boolean,
    options?: { centerOnLineId?: string },
  ) => DrawingCircle | null;
  addDrawingRectangle: (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    construction?: boolean,
    options?: { startOnLineId?: string; endOnLineId?: string },
  ) => ParametricRectangleResult;
  addDrawingText: (x: number, y: number, text: string) => DrawingText;
  updateDrawingText: (
    id: string,
    patch: string | { text?: string; x?: number; y?: number },
  ) => void;
  toggleDrawingConstruction: (entityIds: string[]) => void;
  addDrawingConstraint: (
    input: Omit<DrawingConstraint, 'id'> & { id?: string },
  ) => DrawingConstraint | null;
  updateDrawingConstraintValue: (id: string, value: number) => void;
  toggleDrawingConstraintDriven: (id: string) => void;
  deleteDrawingConstraint: (id: string) => void;
  setDrawingRegionDepth: (
    edgeIds: string[],
    depth: number | 'through',
    varName?: string,
  ) => DrawingRegionDepth | null;
  removeDrawingRegionDepth: (id: string) => void;
  deleteSelectedDrawingEntities: () => void;
  dragDrawingPoints: (
    dragTargets: DrawingDragTarget[],
    recordHistory?: boolean,
  ) => void;
  undoDrawing: () => void;
  redoDrawing: () => void;
  pushDrawingSnapshot: () => void;

  // Persistence actions
  getProjectFile: () => ProjectFile;
  loadProjectFile: (
    project: ProjectFile,
    fileName: string,
    handle: FileSystemFileHandle | null,
  ) => void;
  openProject: () => Promise<boolean>;
  saveProject: (forceSaveAs?: boolean) => Promise<boolean>;
  newProject: () => void;
  resetProject: () => void;
  hydrateFromAutosave: () => Promise<void>;
  reconnectLastFile: () => Promise<boolean>;
  dismissPendingReconnect: () => void;
  flushBrowserAutosave: () => boolean;
  flushDiskAutosave: () => Promise<boolean>;
}

const MAX_UNDO_HISTORY = 100;
const NEW_PROJECT_DSL = `# New project\nstock 2x4 8'\n`;
const DEFAULT_PAINT_COLOR = '#26466d';
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function normalizePaintColor(color: string): string {
  const trimmed = color.trim().toLowerCase();
  return HEX_COLOR_RE.test(trimmed) ? trimmed : DEFAULT_PAINT_COLOR;
}

function clampPaintTranslucency(translucency: number): number {
  if (!Number.isFinite(translucency)) return 0;
  const clamped = Math.max(0, Math.min(1, translucency));
  return Math.round(clamped * 1000) / 1000;
}

function cloneFacePaints(
  facePaints?: Record<string, FacePaint>,
): Record<string, FacePaint> | undefined {
  if (!facePaints) return undefined;
  const entries = Object.entries(facePaints);
  if (entries.length === 0) return undefined;
  const cloned: Record<string, FacePaint> = {};
  for (const [faceId, paint] of entries) {
    cloned[faceId] = {
      color: paint.color,
      translucency: paint.translucency,
    };
  }
  return cloned;
}
export const SHOP_PREFERENCES_STORAGE_KEY = 'knifeline:shop-preferences:v1';
let nextProjectLoadId = 1;
const EMPTY_ASSEMBLY_HEALTH: AssemblyHealthReport = {
  issues: [],
  errorCount: 0,
  warningCount: 0,
  infoCount: 0,
};

function loadShopPreferencesFromStorage(): ShopPreferences {
  try {
    if (typeof localStorage === 'undefined') {
      return { ...DEFAULT_SHOP_PREFERENCES };
    }
    const raw = localStorage.getItem(SHOP_PREFERENCES_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_SHOP_PREFERENCES };
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { ...DEFAULT_SHOP_PREFERENCES };
    }
    return resolveShopPreferences(parsed as Partial<ShopPreferences>);
  } catch {
    return { ...DEFAULT_SHOP_PREFERENCES };
  }
}

function saveShopPreferencesToStorage(prefs: ShopPreferences): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SHOP_PREFERENCES_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore SSR / private-mode / quota errors safely
  }
}

function collectSatisfiedConstraintNormals(
  instanceId: string,
  instances: readonly PartInstance[],
  evalParts: ReadonlyMap<string, ConvexPart>,
  partCache: ReadonlyMap<string, ConvexPart>,
  constraints: readonly AssemblyConstraint[],
): Vec3[] {
  if (constraints.length === 0) return [];
  const moving = instances.find((inst) => inst.id === instanceId);
  if (!moving) return [];
  const movingPart = evalParts.get(moving.partId) ?? partCache.get(moving.partId);
  if (!movingPart) return [];

  const normals: Vec3[] = [];
  const addUnique = (n: Vec3) => {
    const len = Math.hypot(n.x, n.y, n.z);
    if (!Number.isFinite(len) || len <= 1e-9) return;
    const u: Vec3 = { x: n.x / len, y: n.y / len, z: n.z / len };
    for (const existing of normals) {
      if (Math.abs(existing.x * u.x + existing.y * u.y + existing.z * u.z) > 0.9999) {
        return;
      }
    }
    normals.push(u);
  };

  const validInstanceIds = new Set(instances.map((inst) => inst.id));
  const distToFixed = computeFixedAnchorDistances(constraints, validInstanceIds);

  for (const c of constraints) {
    if (c.kind === 'fix' || c.kind === 'mate-edge') continue;
    if (c.source.instanceId === c.target.instanceId) continue;

    const dSource = distToFixed.get(c.source.instanceId) ?? Infinity;
    const dTarget = distToFixed.get(c.target.instanceId) ?? Infinity;
    const moveTarget = dSource < dTarget;

    let movingSig = c.source;
    let anchorSig = c.target;
    if (moveTarget) {
      if (c.target.instanceId !== instanceId) continue;
      movingSig = c.target;
      anchorSig = c.source;
    } else {
      if (c.source.instanceId !== instanceId) continue;
    }

    const target = instances.find((inst) => inst.id === anchorSig.instanceId);
    if (!target) continue;
    const targetPart = evalParts.get(target.partId) ?? partCache.get(target.partId);
    if (!targetPart) continue;

    const srcFace = resolveFaceSignature(movingPart, movingSig);
    const tgtFace = resolveFaceSignature(targetPart, anchorSig);
    if (!srcFace || !tgtFace) continue;

    const frameA = getWorldFaceFrame(srcFace, moving);
    const frameB = getWorldFaceFrame(tgtFace, target);
    const dot =
      frameA.normal.x * frameB.normal.x +
      frameA.normal.y * frameB.normal.y +
      frameA.normal.z * frameB.normal.z;

    let satisfied = false;
    if (c.kind === 'mate') {
      satisfied = dot < -1 + 1e-3;
    } else if (c.kind === 'flush') {
      satisfied = dot > 1 - 1e-3;
    } else if (c.kind === 'parallel') {
      if (c.parallelMode === 'opposing') {
        satisfied = dot < -1 + 1e-3;
      } else if (c.parallelMode === 'codirectional') {
        satisfied = dot > 1 - 1e-3;
      } else {
        satisfied = Math.abs(dot) > 1 - 1e-3;
      }
    }

    if (satisfied) {
      addUnique(frameA.normal);
    }
  }

  return normals;
}

export function createDefaultSettings(): ProjectSettings {
  return createDefaultProjectSettings();
}

function cloneInstance(inst: PartInstance): PartInstance {
  const facePaints = cloneFacePaints(inst.facePaints);
  return {
    id: inst.id,
    label: inst.label,
    partId: inst.partId,
    position: [inst.position[0], inst.position[1], inst.position[2]],
    quaternion: [
      inst.quaternion[0],
      inst.quaternion[1],
      inst.quaternion[2],
      inst.quaternion[3],
    ],
    ...(facePaints ? { facePaints } : {}),
  };
}

function cloneInstances(instances: PartInstance[]): PartInstance[] {
  return instances.map(cloneInstance);
}

function cloneSnapshot(
  instances: PartInstance[],
  constraints: AssemblyConstraint[],
): AssemblySnapshot {
  return {
    instances: cloneInstances(instances),
    constraints: cloneAssemblyConstraints(constraints),
  };
}

function buildResolvedPartsMap(
  evalParts: ReadonlyMap<string, ConvexPart>,
  partCache: ReadonlyMap<string, ConvexPart>,
): Map<string, ConvexPart> {
  const map = new Map<string, ConvexPart>(partCache);
  for (const [id, part] of evalParts.entries()) {
    map.set(id, part);
  }
  return map;
}

function computeAssemblyHealthPatch(
  evalParts: ReadonlyMap<string, ConvexPart>,
  partCache: ReadonlyMap<string, ConvexPart>,
  instances: readonly PartInstance[],
  prevHoveredId: string | null,
): {
  assemblyHealth: AssemblyHealthReport;
  hoveredAssemblyHealthId: string | null;
} {
  if (instances.length === 0) {
    return {
      assemblyHealth: EMPTY_ASSEMBLY_HEALTH,
      hoveredAssemblyHealthId: null,
    };
  }
  const resolvedParts = buildResolvedPartsMap(evalParts, partCache);
  const assemblyHealth = analyzeAssemblyHealth(resolvedParts, instances);
  const hoveredAssemblyHealthId =
    prevHoveredId && assemblyHealth.issues.some((i) => i.id === prevHoveredId)
      ? prevHoveredId
      : null;
  return { assemblyHealth, hoveredAssemblyHealthId };
}

function applyAssemblyConstraintsIfAny(
  instances: PartInstance[],
  evalParts: ReadonlyMap<string, ConvexPart>,
  partCache: ReadonlyMap<string, ConvexPart>,
  constraints: readonly AssemblyConstraint[],
): {
  instances: PartInstance[];
  assemblyConstraintResults: Record<string, AssemblyConstraintStatus>;
} {
  if (constraints.length === 0) {
    return {
      instances,
      assemblyConstraintResults: {},
    };
  }
  const resolvedParts = buildResolvedPartsMap(evalParts, partCache);
  const replay = replayAssemblyConstraints(instances, resolvedParts, constraints);
  return {
    instances: replay.instances,
    assemblyConstraintResults: replay.results,
  };
}

function isPermanentCapableTool(tool: AssemblyTool | null): boolean {
  return (
    tool === 'parallel' ||
    tool === 'mate' ||
    tool === 'flush' ||
    tool === 'fix'
  );
}

function hasFixConstraint(
  constraints: readonly AssemblyConstraint[],
  instanceId: string,
): boolean {
  return constraints.some(
    (c) => c.kind === 'fix' && c.instanceId === instanceId,
  );
}

function buildToggleFixPatch(
  state: ProjectStoreState,
  instanceId: string,
): Partial<ProjectStoreState> | null {
  const existingFixIds = new Set<string>();
  for (const c of state.assemblyConstraints) {
    if (c.kind === 'fix' && c.instanceId === instanceId) {
      existingFixIds.add(c.id);
    }
  }

  let nextConstraints: AssemblyConstraint[];
  if (existingFixIds.size > 0) {
    nextConstraints = state.assemblyConstraints.filter(
      (c) => !existingFixIds.has(c.id),
    );
  } else {
    if (!state.instances.some((inst) => inst.id === instanceId)) {
      return null;
    }
    const newFix: AssemblyConstraint = {
      id: generateAssemblyConstraintId(),
      kind: 'fix',
      instanceId,
    };
    nextConstraints = [...state.assemblyConstraints, newFix];
  }

  const replayed = applyAssemblyConstraintsIfAny(
    state.instances,
    state.evaluation.parts,
    state.partCache,
    nextConstraints,
  );

  return {
    past: pushPast(state.past, state.instances, state.assemblyConstraints),
    future: [],
    assemblyConstraints: nextConstraints,
    instances: replayed.instances,
    assemblyConstraintResults: replayed.assemblyConstraintResults,
    hoveredAssemblyConstraintId:
      state.hoveredAssemblyConstraintId &&
      existingFixIds.has(state.hoveredAssemblyConstraintId)
        ? null
        : state.hoveredAssemblyConstraintId,
    ...computeAssemblyHealthPatch(
      state.evaluation.parts,
      state.partCache,
      replayed.instances,
      state.hoveredAssemblyHealthId,
    ),
    ...markDirty(state),
  };
}

function generateInstanceId(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  return `inst-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function nextInstanceLabel(partId: string, instances: PartInstance[]): string {
  let maxIndex = 0;
  const prefix = `${partId} #`;
  for (const inst of instances) {
    if (inst.partId === partId) {
      if (inst.label.startsWith(prefix)) {
        const parsed = Number.parseInt(inst.label.slice(prefix.length), 10);
        if (Number.isFinite(parsed) && parsed > maxIndex) {
          maxIndex = parsed;
        }
      } else {
        maxIndex = Math.max(maxIndex, 1);
      }
    }
  }
  return `${partId} #${maxIndex + 1}`;
}

function mergePartCache(
  prevCache: Map<string, ConvexPart>,
  nextParts: Map<string, ConvexPart>,
  instances: PartInstance[],
): Map<string, ConvexPart> {
  const merged = new Map<string, ConvexPart>();

  // Always include every currently valid part from the latest evaluation.
  for (const [id, part] of nextParts.entries()) {
    merged.set(id, part);
  }

  // Retain last-valid geometry for any partId still referenced by an assembly instance
  // so transient DSL errors never delete or corrupt placed instances.
  const referencedIds = new Set(instances.map((inst) => inst.partId));
  for (const partId of referencedIds) {
    if (!merged.has(partId)) {
      const cached = prevCache.get(partId);
      if (cached) {
        merged.set(partId, cached);
      }
    }
  }

  return merged;
}

function drawingVariablesToExternalVars(
  vars: readonly DrawingVariable[],
): Map<string, ExternalVariable> {
  const map = new Map<string, ExternalVariable>();
  for (const v of vars) {
    map.set(v.name, { value: v.value, unit: v.unit });
  }
  return map;
}

function haveExternalVarValuesChanged(
  prev: readonly DrawingVariable[],
  next: readonly DrawingVariable[],
): boolean {
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) {
    if (
      prev[i].name !== next[i].name ||
      prev[i].unit !== next[i].unit ||
      Math.abs(prev[i].value - next[i].value) > 1e-9
    ) {
      return true;
    }
  }
  return false;
}

function syncDrawingEvaluation(
  state: ProjectStoreState,
  solve: DrawingSolveResult,
): {
  drawing: DrawingDocument;
  drawingSolve: DrawingSolveResult;
  drawingVariables: DrawingVariable[];
  evaluation?: EvaluationResult;
  partCache?: Map<string, ConvexPart>;
  instances?: PartInstance[];
  assemblyConstraintResults?: Record<string, AssemblyConstraintStatus>;
  assemblyHealth?: AssemblyHealthReport;
  hoveredAssemblyHealthId?: string | null;
} {
  const nextDrawingVariables = extractDrawingVariables(solve.doc);
  if (
    !haveExternalVarValuesChanged(state.drawingVariables, nextDrawingVariables)
  ) {
    return {
      drawing: solve.doc,
      drawingSolve: solve,
      drawingVariables: nextDrawingVariables,
    };
  }

  const evaluation = evaluateCutScript(state.cutScript, {
    kerf: state.settings.kerf,
    externalVars: drawingVariablesToExternalVars(nextDrawingVariables),
    mutedLintRules: state.settings.mutedLintRules,
    shopPreferences: state.shopPreferences,
  });
  const partCache = mergePartCache(
    state.partCache,
    evaluation.parts,
    state.instances,
  );
  if (state.assemblyConstraints.length > 0) {
    const replayed = applyAssemblyConstraintsIfAny(
      state.instances,
      evaluation.parts,
      partCache,
      state.assemblyConstraints,
    );
    return {
      drawing: solve.doc,
      drawingSolve: solve,
      drawingVariables: nextDrawingVariables,
      evaluation,
      partCache,
      instances: replayed.instances,
      assemblyConstraintResults: replayed.assemblyConstraintResults,
      ...computeAssemblyHealthPatch(
        evaluation.parts,
        partCache,
        replayed.instances,
        state.hoveredAssemblyHealthId,
      ),
    };
  }
  return {
    drawing: solve.doc,
    drawingSolve: solve,
    drawingVariables: nextDrawingVariables,
    evaluation,
    partCache,
    ...computeAssemblyHealthPatch(
      evaluation.parts,
      partCache,
      state.instances,
      state.hoveredAssemblyHealthId,
    ),
  };
}

function buildInitialState() {
  const shopPreferences = loadShopPreferencesFromStorage();
  const settings = createDefaultSettings();
  const drawing = createEmptyDrawing();
  const drawingSolve = evaluateDrawingSolveStatus(drawing);
  const drawingVariables = extractDrawingVariables(drawing);
  const evaluation = evaluateCutScript(DEFAULT_SAWHORSE_DSL, {
    kerf: settings.kerf,
    externalVars: drawingVariablesToExternalVars(drawingVariables),
    mutedLintRules: settings.mutedLintRules,
    shopPreferences,
  });
  const instances = createDefaultSawhorseInstances(evaluation.parts);
  const partCache = mergePartCache(new Map(), evaluation.parts, instances);
  const healthPatch = computeAssemblyHealthPatch(
    evaluation.parts,
    partCache,
    instances,
    null,
  );

  return {
    name: DEFAULT_PROJECT_NAME,
    fileName: DEFAULT_FILE_NAME as string | null,
    fileHandle: null as FileSystemFileHandle | null,
    isDirty: false,
    lastStorageError: null as string | null,
    autosaveStatus: 'idle' as AutosaveStatus,
    pendingReconnect: null as PendingReconnectHandle | null,
    hasPersistedSession: false,
    editRevision: 0,
    settings,
    shopPreferences,
    cutScript: DEFAULT_SAWHORSE_DSL,
    mode: 'cut-editor' as AppMode,
    activeCursorLine: 1,
    cutPreviewExploded: true,
    projectLoadId: nextProjectLoadId++,
    cutEditorCamera: null as SavedCamera3DState | null,
    assemblyCamera: null as SavedCamera3DState | null,
    drawingCamera: null as SavedDrawingCameraState | null,
    evaluation,
    partCache,
    instances,
    assemblyConstraints: [] as AssemblyConstraint[],
    assemblyConstraintResults: {} as Record<string, AssemblyConstraintStatus>,
    assemblyConstraintSubmode: false,
    assemblyToolIsPermanent: false,
    hoveredAssemblyConstraintId: null as string | null,
    ...healthPatch,
    selectedInstanceId: null as string | null,
    activeTool: null as AssemblyTool | null,
    assemblyExploded: false,
    showAssemblyDimensions: true,
    hiddenInstanceIds: [] as string[],
    facePickA: null as FacePick | null,
    facePickB: null as FacePick | null,
    edgePickA: null as EdgePick | null,
    lastParallelPair: null as ParallelFlipContext | null,
    mateFeedback: null as MateFeedbackToast | null,
    paintColor: DEFAULT_PAINT_COLOR,
    paintTranslucency: 0,
    paintClearMode: false,
    past: [] as AssemblySnapshot[],
    future: [] as AssemblySnapshot[],
    drawing,
    drawingSolve,
    drawingVariables,
    drawingTool: 'select' as DrawingTool,
    drawingConstraintSubmode: false,
    drawingSelectedIds: [] as string[],
    drawingHoveredConstraintId: null as string | null,
    selectedDrawingConstraintId: null as string | null,
    drawingPast: [] as DrawingDocument[],
    drawingFuture: [] as DrawingDocument[],
  };
}

function findPartFace(part: ConvexPart | undefined, faceId: string): Face | undefined {
  if (!part) return undefined;
  return part.faces.find((face) => face.id === faceId);
}

function findPartEdge(part: ConvexPart | undefined, edgeId: string): PartEdge | undefined {
  if (!part) return undefined;
  return extractPartEdges(part).find((edge) => edge.id === edgeId);
}

function pushPast(
  past: AssemblySnapshot[],
  instances: PartInstance[],
  constraints: AssemblyConstraint[],
): AssemblySnapshot[] {
  const next = [...past, cloneSnapshot(instances, constraints)];
  if (next.length > MAX_UNDO_HISTORY) {
    return next.slice(next.length - MAX_UNDO_HISTORY);
  }
  return next;
}

function pushDrawingPast(
  past: DrawingDocument[],
  snapshot: DrawingDocument,
): DrawingDocument[] {
  const next = [...past, cloneDrawingDocument(snapshot)];
  if (next.length > MAX_UNDO_HISTORY) {
    return next.slice(next.length - MAX_UNDO_HISTORY);
  }
  return next;
}

function collectDrawingAllIds(doc: DrawingDocument): Set<string> {
  const ids = new Set<string>();
  for (const p of doc.points) ids.add(p.id);
  for (const l of doc.lines) ids.add(l.id);
  for (const c of doc.circles) ids.add(c.id);
  for (const t of doc.texts) ids.add(t.id);
  for (const cn of doc.constraints) ids.add(cn.id);
  return ids;
}

function markDirty(state: ProjectStoreState) {
  return {
    isDirty: true,
    hasPersistedSession: true,
    editRevision: state.editRevision + 1,
    autosaveStatus:
      state.autosaveStatus === 'saving'
        ? ('saving' as AutosaveStatus)
        : ('idle' as AutosaveStatus),
  };
}

function buildLoadedProjectPatch(
  project: ProjectFile,
  fileName: string | null,
  handle: FileSystemFileHandle | null,
  options: {
    isDirty: boolean;
    autosaveStatus: AutosaveStatus;
    pendingReconnect: PendingReconnectHandle | null;
    hasPersistedSession: boolean;
  },
  shopPreferences: ShopPreferences,
) {
  const loadedDrawing = project.drawing
    ? cloneDrawingDocument(project.drawing)
    : createEmptyDrawing();
  const drawingSolve = evaluateDrawingSolveStatus(loadedDrawing);
  const drawingVariables = extractDrawingVariables(loadedDrawing);
  const evaluation = evaluateCutScript(project.cutScript, {
    kerf: project.settings.kerf,
    externalVars: drawingVariablesToExternalVars(drawingVariables),
    mutedLintRules: project.settings.mutedLintRules,
    shopPreferences,
  });
  const loadedInstances = cloneInstances(project.assembly.instances);
  const loadedConstraints = cloneAssemblyConstraints(
    project.assembly.constraints ?? [],
  );
  const partCache = mergePartCache(new Map(), evaluation.parts, loadedInstances);
  const replayed = applyAssemblyConstraintsIfAny(
    loadedInstances,
    evaluation.parts,
    partCache,
    loadedConstraints,
  );
  const healthPatch = computeAssemblyHealthPatch(
    evaluation.parts,
    partCache,
    replayed.instances,
    null,
  );

  return {
    name: project.name,
    fileName,
    fileHandle: handle,
    isDirty: options.isDirty,
    lastStorageError: null as string | null,
    autosaveStatus: options.autosaveStatus,
    pendingReconnect: options.pendingReconnect,
    hasPersistedSession: options.hasPersistedSession,
    editRevision: 0,
    settings: {
      units: project.settings.units,
      kerf: project.settings.kerf,
      gridSnap: { ...project.settings.gridSnap },
      angleSnap: { ...project.settings.angleSnap },
      ...(project.settings.mutedLintRules && project.settings.mutedLintRules.length > 0
        ? { mutedLintRules: [...project.settings.mutedLintRules] }
        : {}),
      ...(project.settings.allowSheetRotation !== undefined
        ? { allowSheetRotation: Boolean(project.settings.allowSheetRotation) }
        : {}),
    },
    cutScript: project.cutScript,
    activeCursorLine: 1,
    projectLoadId: nextProjectLoadId++,
    cutEditorCamera: null as SavedCamera3DState | null,
    assemblyCamera: null as SavedCamera3DState | null,
    drawingCamera: null as SavedDrawingCameraState | null,
    evaluation,
    partCache,
    instances: replayed.instances,
    assemblyConstraints: loadedConstraints,
    assemblyConstraintResults: replayed.assemblyConstraintResults,
    assemblyConstraintSubmode: false,
    assemblyToolIsPermanent: false,
    hoveredAssemblyConstraintId: null as string | null,
    ...healthPatch,
    selectedInstanceId: null as string | null,
    activeTool: null as AssemblyTool | null,
    assemblyExploded: false,
    showAssemblyDimensions: true,
    hiddenInstanceIds: [] as string[],
    facePickA: null as FacePick | null,
    facePickB: null as FacePick | null,
    edgePickA: null as EdgePick | null,
    lastParallelPair: null as ParallelFlipContext | null,
    mateFeedback: null as MateFeedbackToast | null,
    paintColor: DEFAULT_PAINT_COLOR,
    paintTranslucency: 0,
    paintClearMode: false,
    past: [] as AssemblySnapshot[],
    future: [] as AssemblySnapshot[],
    drawing: loadedDrawing,
    drawingSolve,
    drawingVariables,
    drawingTool: 'select' as DrawingTool,
    drawingConstraintSubmode: false,
    drawingSelectedIds: [] as string[],
    drawingHoveredConstraintId: null as string | null,
    selectedDrawingConstraintId: null as string | null,
    drawingPast: [] as DrawingDocument[],
    drawingFuture: [] as DrawingDocument[],
  };
}

function getErrorName(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'name' in err) {
    return String((err as { name?: unknown }).name ?? '');
  }
  return '';
}

let sessionGeneration = 0;
let hasHydrated = false;
let hydrationPromise: Promise<void> | null = null;
let activeDiskAutosave: Promise<boolean> | null = null;

export const useProjectStore = create<ProjectStoreState>((set, get) => ({
  ...buildInitialState(),

  isPartOrphaned: (partId: string) => {
    const state = get();
    return !state.evaluation.parts.has(partId);
  },

  getResolvedPart: (partId: string) => {
    const state = get();
    return state.evaluation.parts.get(partId) ?? state.partCache.get(partId);
  },

  isInstanceFixed: (instanceId: string) => {
    return hasFixConstraint(get().assemblyConstraints, instanceId);
  },

  getCutList: (): CutListResult => {
    const state = get();
    const resolved = new Map<string, ConvexPart>(state.partCache);
    for (const [id, part] of state.evaluation.parts.entries()) {
      resolved.set(id, part);
    }
    return optimizeCutList(resolved, state.instances, state.settings.kerf, {
      allowSheetRotation: Boolean(state.settings.allowSheetRotation),
    });
  },

  setCutScript: (script: string) => {
    set((state) => {
      const evaluation = evaluateCutScript(script, {
        kerf: state.settings.kerf,
        externalVars: drawingVariablesToExternalVars(state.drawingVariables),
        mutedLintRules: state.settings.mutedLintRules,
        shopPreferences: state.shopPreferences,
      });
      const partCache = mergePartCache(
        state.partCache,
        evaluation.parts,
        state.instances,
      );
      const replayed =
        state.assemblyConstraints.length > 0
          ? applyAssemblyConstraintsIfAny(
              state.instances,
              evaluation.parts,
              partCache,
              state.assemblyConstraints,
            )
          : null;
      const finalInstances = replayed ? replayed.instances : state.instances;
      return {
        cutScript: script,
        evaluation,
        partCache,
        ...(replayed ? replayed : {}),
        ...computeAssemblyHealthPatch(
          evaluation.parts,
          partCache,
          finalInstances,
          state.hoveredAssemblyHealthId,
        ),
        ...markDirty(state),
      };
    });
  },

  appendCutScriptBlock: (dslBlock: string, updatedDrawing?: DrawingDocument) => {
    const trimmedBlock = dslBlock.trim();
    if (!trimmedBlock) return;
    set((state) => {
      const existing = state.cutScript.trimEnd();
      const nextScript =
        existing.length > 0
          ? `${existing}\n\n${trimmedBlock}\n`
          : `${trimmedBlock}\n`;

      if (updatedDrawing) {
        const cloned = cloneDrawingDocument(updatedDrawing);
        const solve = evaluateDrawingSolveStatus(cloned);
        const nextDrawingVariables = extractDrawingVariables(solve.doc);
        const validIds = collectDrawingAllIds(solve.doc);
        const evaluation = evaluateCutScript(nextScript, {
          kerf: state.settings.kerf,
          externalVars: drawingVariablesToExternalVars(nextDrawingVariables),
          mutedLintRules: state.settings.mutedLintRules,
          shopPreferences: state.shopPreferences,
        });
        const partCache = mergePartCache(
          state.partCache,
          evaluation.parts,
          state.instances,
        );
        const replayed =
          state.assemblyConstraints.length > 0
            ? applyAssemblyConstraintsIfAny(
                state.instances,
                evaluation.parts,
                partCache,
                state.assemblyConstraints,
              )
            : null;
        const finalInstances = replayed ? replayed.instances : state.instances;
        return {
          drawingPast: pushDrawingPast(state.drawingPast, state.drawing),
          drawingFuture: [],
          drawing: solve.doc,
          drawingSolve: solve,
          drawingVariables: nextDrawingVariables,
          drawingSelectedIds: state.drawingSelectedIds.filter((id) =>
            validIds.has(id),
          ),
          drawingHoveredConstraintId:
            state.drawingHoveredConstraintId &&
            validIds.has(state.drawingHoveredConstraintId)
              ? state.drawingHoveredConstraintId
              : null,
          selectedDrawingConstraintId:
            state.selectedDrawingConstraintId &&
            validIds.has(state.selectedDrawingConstraintId)
              ? state.selectedDrawingConstraintId
              : null,
          cutScript: nextScript,
          evaluation,
          partCache,
          ...(replayed ? replayed : {}),
          ...computeAssemblyHealthPatch(
            evaluation.parts,
            partCache,
            finalInstances,
            state.hoveredAssemblyHealthId,
          ),
          drawingTool: 'select' as DrawingTool,
          drawingConstraintSubmode: false,
          assemblyConstraintSubmode: false,
          assemblyToolIsPermanent: false,
          mode: 'cut-editor' as AppMode,
          ...markDirty(state),
        };
      }

      const evaluation = evaluateCutScript(nextScript, {
        kerf: state.settings.kerf,
        externalVars: drawingVariablesToExternalVars(state.drawingVariables),
        mutedLintRules: state.settings.mutedLintRules,
        shopPreferences: state.shopPreferences,
      });
      const partCache = mergePartCache(
        state.partCache,
        evaluation.parts,
        state.instances,
      );
      const replayed =
        state.assemblyConstraints.length > 0
          ? applyAssemblyConstraintsIfAny(
              state.instances,
              evaluation.parts,
              partCache,
              state.assemblyConstraints,
            )
          : null;
      const finalInstances = replayed ? replayed.instances : state.instances;
      return {
        cutScript: nextScript,
        evaluation,
        partCache,
        ...(replayed ? replayed : {}),
        ...computeAssemblyHealthPatch(
          evaluation.parts,
          partCache,
          finalInstances,
          state.hoveredAssemblyHealthId,
        ),
        drawingTool: 'select' as DrawingTool,
        drawingConstraintSubmode: false,
        assemblyConstraintSubmode: false,
        assemblyToolIsPermanent: false,
        mode: 'cut-editor' as AppMode,
        ...markDirty(state),
      };
    });
  },

  setProjectName: (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    set((state) => ({
      name: trimmed,
      fileName: state.fileHandle
        ? state.fileName
        : `${slugifyProjectName(trimmed)}${PROJECT_FILE_EXTENSION}`,
      ...markDirty(state),
    }));
  },

  setKerf: (kerf: number) => {
    if (!Number.isFinite(kerf) || kerf <= 0) return;
    set((state) => {
      const nextSettings: ProjectSettings = {
        ...state.settings,
        kerf,
      };
      const evaluation = evaluateCutScript(state.cutScript, {
        kerf,
        externalVars: drawingVariablesToExternalVars(state.drawingVariables),
        mutedLintRules: state.settings.mutedLintRules,
        shopPreferences: state.shopPreferences,
      });
      const partCache = mergePartCache(
        state.partCache,
        evaluation.parts,
        state.instances,
      );
      const replayed =
        state.assemblyConstraints.length > 0
          ? applyAssemblyConstraintsIfAny(
              state.instances,
              evaluation.parts,
              partCache,
              state.assemblyConstraints,
            )
          : null;
      const finalInstances = replayed ? replayed.instances : state.instances;
      return {
        settings: nextSettings,
        evaluation,
        partCache,
        ...(replayed ? replayed : {}),
        ...computeAssemblyHealthPatch(
          evaluation.parts,
          partCache,
          finalInstances,
          state.hoveredAssemblyHealthId,
        ),
        ...markDirty(state),
      };
    });
  },

  setAllowSheetRotation: (allow: boolean) => {
    const next = Boolean(allow);
    set((state) => {
      if (Boolean(state.settings.allowSheetRotation) === next) {
        return state;
      }
      const nextSettings: ProjectSettings = {
        ...state.settings,
        allowSheetRotation: next,
      };
      return {
        settings: nextSettings,
        ...markDirty(state),
      };
    });
  },

  updateShopPreferences: (patch: Partial<ShopPreferences>) => {
    set((state) => {
      const nextPrefs = resolveShopPreferences({
        ...state.shopPreferences,
        ...patch,
      });
      saveShopPreferencesToStorage(nextPrefs);
      const evaluation = evaluateCutScript(state.cutScript, {
        kerf: state.settings.kerf,
        externalVars: drawingVariablesToExternalVars(state.drawingVariables),
        mutedLintRules: state.settings.mutedLintRules,
        shopPreferences: nextPrefs,
      });
      return {
        shopPreferences: nextPrefs,
        evaluation,
      };
    });
  },

  resetShopPreferences: () => {
    set((state) => {
      const nextPrefs = { ...DEFAULT_SHOP_PREFERENCES };
      saveShopPreferencesToStorage(nextPrefs);
      const evaluation = evaluateCutScript(state.cutScript, {
        kerf: state.settings.kerf,
        externalVars: drawingVariablesToExternalVars(state.drawingVariables),
        mutedLintRules: state.settings.mutedLintRules,
        shopPreferences: nextPrefs,
      });
      return {
        shopPreferences: nextPrefs,
        evaluation,
      };
    });
  },

  setCutEditorCamera: (cam: SavedCamera3DState | null) => {
    set({
      cutEditorCamera: cam
        ? {
            position: [cam.position[0], cam.position[1], cam.position[2]],
            target: [cam.target[0], cam.target[1], cam.target[2]],
            ...(cam.projection ? { projection: cam.projection } : {}),
            ...(cam.orthoHalfHeight !== undefined
              ? { orthoHalfHeight: cam.orthoHalfHeight }
              : {}),
          }
        : null,
    });
  },

  setAssemblyCamera: (cam: SavedCamera3DState | null) => {
    set({
      assemblyCamera: cam
        ? {
            position: [cam.position[0], cam.position[1], cam.position[2]],
            target: [cam.target[0], cam.target[1], cam.target[2]],
            ...(cam.projection ? { projection: cam.projection } : {}),
            ...(cam.orthoHalfHeight !== undefined
              ? { orthoHalfHeight: cam.orthoHalfHeight }
              : {}),
          }
        : null,
    });
  },

  setDrawingCamera: (cam: SavedDrawingCameraState | null) => {
    set({
      drawingCamera: cam
        ? { panX: cam.panX, panY: cam.panY, zoom: cam.zoom }
        : null,
    });
  },

  setGridSnap: (patch: Partial<GridSnapSettings>) => {
    set((state) => {
      const nextStep =
        patch.step !== undefined &&
        Number.isFinite(patch.step) &&
        patch.step > 0
          ? patch.step
          : state.settings.gridSnap.step;
      return {
        settings: {
          ...state.settings,
          gridSnap: {
            enabled: patch.enabled ?? state.settings.gridSnap.enabled,
            step: nextStep,
          },
        },
        ...markDirty(state),
      };
    });
  },

  setAngleSnap: (patch: Partial<AngleSnapSettings>) => {
    set((state) => {
      const nextStepDeg =
        patch.stepDeg !== undefined &&
        Number.isFinite(patch.stepDeg) &&
        patch.stepDeg > 0
          ? patch.stepDeg
          : state.settings.angleSnap.stepDeg;
      return {
        settings: {
          ...state.settings,
          angleSnap: {
            enabled: patch.enabled ?? state.settings.angleSnap.enabled,
            stepDeg: nextStepDeg,
          },
        },
        ...markDirty(state),
      };
    });
  },

  muteLintRule: (code: string) => {
    const normalized = code.trim();
    if (!normalized) return;
    set((state) => {
      const existing = state.settings.mutedLintRules ?? [];
      if (existing.includes(normalized)) return state;
      const nextMuted = [...existing, normalized];
      const nextSettings: ProjectSettings = {
        ...state.settings,
        mutedLintRules: nextMuted,
      };
      const evaluation = evaluateCutScript(state.cutScript, {
        kerf: nextSettings.kerf,
        externalVars: drawingVariablesToExternalVars(state.drawingVariables),
        mutedLintRules: nextMuted,
        shopPreferences: state.shopPreferences,
      });
      return {
        settings: nextSettings,
        evaluation,
        ...markDirty(state),
      };
    });
  },

  unmuteAllLintRules: () => {
    set((state) => {
      if (
        !state.settings.mutedLintRules ||
        state.settings.mutedLintRules.length === 0
      ) {
        return state;
      }
      const nextSettings: ProjectSettings = {
        units: state.settings.units,
        kerf: state.settings.kerf,
        gridSnap: { ...state.settings.gridSnap },
        angleSnap: { ...state.settings.angleSnap },
        ...(state.settings.allowSheetRotation !== undefined
          ? { allowSheetRotation: state.settings.allowSheetRotation }
          : {}),
      };
      const evaluation = evaluateCutScript(state.cutScript, {
        kerf: nextSettings.kerf,
        externalVars: drawingVariablesToExternalVars(state.drawingVariables),
        shopPreferences: state.shopPreferences,
      });
      return {
        settings: nextSettings,
        evaluation,
        ...markDirty(state),
      };
    });
  },

  setMode: (mode: AppMode) => {
    set({
      mode,
      drawingConstraintSubmode: false,
      assemblyConstraintSubmode: false,
      assemblyToolIsPermanent: false,
    });
  },

  setActiveCursorLine: (line: number) => {
    const normalized = Math.max(1, Math.floor(line));
    set({ activeCursorLine: normalized });
  },

  setCutPreviewExploded: (exploded: boolean) => {
    set({ cutPreviewExploded: exploded });
  },

  setAssemblyExploded: (exploded: boolean) => {
    set({ assemblyExploded: exploded });
  },

  toggleAssemblyExploded: () => {
    set((state) => ({ assemblyExploded: !state.assemblyExploded }));
  },

  setShowAssemblyDimensions: (show: boolean) => {
    set({ showAssemblyDimensions: show });
  },

  toggleAssemblyDimensions: () => {
    set((state) => ({ showAssemblyDimensions: !state.showAssemblyDimensions }));
  },

  hideInstance: (instanceId: string) => {
    set((state) => {
      if (!state.instances.some((inst) => inst.id === instanceId)) {
        return state;
      }
      if (state.hiddenInstanceIds.includes(instanceId)) {
        return state;
      }
      return {
        hiddenInstanceIds: [...state.hiddenInstanceIds, instanceId],
      };
    });
  },

  unhideLastInstance: () => {
    const current = get().hiddenInstanceIds;
    if (current.length === 0) return null;
    const restoredId = current[current.length - 1];
    set({
      hiddenInstanceIds: current.slice(0, -1),
    });
    return restoredId;
  },

  showAllHiddenInstances: () => {
    if (get().hiddenInstanceIds.length === 0) return;
    set({ hiddenInstanceIds: [] });
  },

  clearStorageError: () => {
    set({ lastStorageError: null });
  },

  selectInstance: (id: string | null) => {
    set((state) => {
      if (state.activeTool === 'measure' && state.facePickA && state.facePickB) {
        return {
          activeTool: null,
          facePickA: null,
          facePickB: null,
          selectedInstanceId: id,
        };
      }
      return { selectedInstanceId: id };
    });
  },

  pushAssemblySnapshot: () => {
    set((state) => ({
      past: pushPast(state.past, state.instances, state.assemblyConstraints),
      future: [],
    }));
  },

  undoAssembly: () => {
    set((state) => {
      if (state.past.length === 0) return state;
      const previous = state.past[state.past.length - 1];
      const nextPast = state.past.slice(0, -1);
      const nextFuture = [
        ...state.future,
        cloneSnapshot(state.instances, state.assemblyConstraints),
      ];
      const restoredInstances = cloneInstances(previous.instances);
      const restoredConstraints = cloneAssemblyConstraints(previous.constraints);
      const ids = new Set(restoredInstances.map((i) => i.id));
      const constraintIds = new Set(restoredConstraints.map((c) => c.id));
      const replay =
        restoredConstraints.length > 0
          ? replayAssemblyConstraints(
              restoredInstances,
              buildResolvedPartsMap(state.evaluation.parts, state.partCache),
              restoredConstraints,
            )
          : null;
      const finalInstances =
        replay && replay.converged ? replay.instances : restoredInstances;
      const results = replay ? replay.results : {};

      return {
        instances: finalInstances,
        assemblyConstraints: restoredConstraints,
        assemblyConstraintResults: results,
        hoveredAssemblyConstraintId:
          state.hoveredAssemblyConstraintId &&
          constraintIds.has(state.hoveredAssemblyConstraintId)
            ? state.hoveredAssemblyConstraintId
            : null,
        ...computeAssemblyHealthPatch(
          state.evaluation.parts,
          state.partCache,
          finalInstances,
          state.hoveredAssemblyHealthId,
        ),
        past: nextPast,
        future: nextFuture,
        selectedInstanceId:
          state.selectedInstanceId && ids.has(state.selectedInstanceId)
            ? state.selectedInstanceId
            : null,
        hiddenInstanceIds: state.hiddenInstanceIds.filter((id) => ids.has(id)),
        facePickA:
          state.facePickA && ids.has(state.facePickA.instanceId)
            ? state.facePickA
            : null,
        facePickB:
          state.facePickB && ids.has(state.facePickB.instanceId)
            ? state.facePickB
            : null,
        edgePickA:
          state.edgePickA && ids.has(state.edgePickA.instanceId)
            ? state.edgePickA
            : null,
        lastParallelPair: null,
        mateFeedback: null,
        ...markDirty(state),
      };
    });
  },

  redoAssembly: () => {
    set((state) => {
      if (state.future.length === 0) return state;
      const next = state.future[state.future.length - 1];
      const nextFuture = state.future.slice(0, -1);
      const nextPast = pushPast(
        state.past,
        state.instances,
        state.assemblyConstraints,
      );
      const restoredInstances = cloneInstances(next.instances);
      const restoredConstraints = cloneAssemblyConstraints(next.constraints);
      const ids = new Set(restoredInstances.map((i) => i.id));
      const constraintIds = new Set(restoredConstraints.map((c) => c.id));
      const replay =
        restoredConstraints.length > 0
          ? replayAssemblyConstraints(
              restoredInstances,
              buildResolvedPartsMap(state.evaluation.parts, state.partCache),
              restoredConstraints,
            )
          : null;
      const finalInstances =
        replay && replay.converged ? replay.instances : restoredInstances;
      const results = replay ? replay.results : {};

      return {
        instances: finalInstances,
        assemblyConstraints: restoredConstraints,
        assemblyConstraintResults: results,
        hoveredAssemblyConstraintId:
          state.hoveredAssemblyConstraintId &&
          constraintIds.has(state.hoveredAssemblyConstraintId)
            ? state.hoveredAssemblyConstraintId
            : null,
        ...computeAssemblyHealthPatch(
          state.evaluation.parts,
          state.partCache,
          finalInstances,
          state.hoveredAssemblyHealthId,
        ),
        past: nextPast,
        future: nextFuture,
        selectedInstanceId:
          state.selectedInstanceId && ids.has(state.selectedInstanceId)
            ? state.selectedInstanceId
            : null,
        hiddenInstanceIds: state.hiddenInstanceIds.filter((id) => ids.has(id)),
        facePickA:
          state.facePickA && ids.has(state.facePickA.instanceId)
            ? state.facePickA
            : null,
        facePickB:
          state.facePickB && ids.has(state.facePickB.instanceId)
            ? state.facePickB
            : null,
        edgePickA:
          state.edgePickA && ids.has(state.edgePickA.instanceId)
            ? state.edgePickA
            : null,
        lastParallelPair: null,
        mateFeedback: null,
        ...markDirty(state),
      };
    });
  },

  spawnInstance: (partId: string, position?: [number, number, number]) => {
    const state = get();
    const part =
      state.evaluation.parts.get(partId) ?? state.partCache.get(partId);
    if (!part) return null;

    const resolvedParts = new Map<string, ConvexPart>();
    for (const inst of state.instances) {
      if (!resolvedParts.has(inst.partId)) {
        const resolved =
          state.evaluation.parts.get(inst.partId) ??
          state.partCache.get(inst.partId);
        if (resolved) {
          resolvedParts.set(inst.partId, resolved);
        }
      }
    }

    const spawnPos = findClearFloorSpawnPosition(
      part,
      state.instances,
      resolvedParts,
      position ?? [0, 0, 0],
      DEFAULT_SPAWN_CLEARANCE,
    );

    const baseInstance: PartInstance = {
      id: generateInstanceId(),
      label: nextInstanceLabel(partId, state.instances),
      partId,
      position: spawnPos,
      quaternion: [0, 0, 0, 1],
    };

    const floorInstance = dropInstanceToFloor(baseInstance, part);

    set((curr) => {
      const nextInstances = [...curr.instances, floorInstance];
      return {
        past: pushPast(curr.past, curr.instances, curr.assemblyConstraints),
        future: [],
        instances: nextInstances,
        selectedInstanceId: floorInstance.id,
        ...computeAssemblyHealthPatch(
          curr.evaluation.parts,
          curr.partCache,
          nextInstances,
          curr.hoveredAssemblyHealthId,
        ),
        ...markDirty(curr),
      };
    });

    return floorInstance;
  },

  updateInstanceTransform: (
    id: string,
    patch: InstanceTransformPatch,
    recordHistory = true,
  ) => {
    set((state) => {
      const idx = state.instances.findIndex((inst) => inst.id === id);
      if (idx === -1) return state;

      const current = state.instances[idx];
      const updated: PartInstance = {
        ...current,
        label: patch.label !== undefined ? patch.label : current.label,
        position: patch.position
          ? [patch.position[0], patch.position[1], patch.position[2]]
          : current.position,
        quaternion: patch.quaternion
          ? [
              patch.quaternion[0],
              patch.quaternion[1],
              patch.quaternion[2],
              patch.quaternion[3],
            ]
          : current.quaternion,
      };

      const nextInstances = state.instances.slice();
      nextInstances[idx] = updated;

      const hasTransformChange =
        patch.position !== undefined || patch.quaternion !== undefined;
      const replayed =
        hasTransformChange && state.assemblyConstraints.length > 0
          ? applyAssemblyConstraintsIfAny(
              nextInstances,
              state.evaluation.parts,
              state.partCache,
              state.assemblyConstraints,
            )
          : null;

      const finalInstances = replayed ? replayed.instances : nextInstances;
      return {
        instances: finalInstances,
        ...(replayed
          ? { assemblyConstraintResults: replayed.assemblyConstraintResults }
          : {}),
        ...computeAssemblyHealthPatch(
          state.evaluation.parts,
          state.partCache,
          finalInstances,
          state.hoveredAssemblyHealthId,
        ),
        ...(recordHistory
          ? {
              past: pushPast(
                state.past,
                state.instances,
                state.assemblyConstraints,
              ),
              future: [],
            }
          : {}),
        ...markDirty(state),
      };
    });
  },

  duplicateSelectedInstance: () => {
    const state = get();
    if (!state.selectedInstanceId) return null;
    const source = state.instances.find(
      (inst) => inst.id === state.selectedInstanceId,
    );
    if (!source) return null;

    const duplicatedFacePaints = cloneFacePaints(source.facePaints);
    const duplicated: PartInstance = {
      id: generateInstanceId(),
      label: nextInstanceLabel(source.partId, state.instances),
      partId: source.partId,
      position: [
        source.position[0] + 2,
        source.position[1],
        source.position[2] + 2,
      ],
      quaternion: [
        source.quaternion[0],
        source.quaternion[1],
        source.quaternion[2],
        source.quaternion[3],
      ],
      ...(duplicatedFacePaints ? { facePaints: duplicatedFacePaints } : {}),
    };

    set((curr) => {
      const nextInstances = [...curr.instances, duplicated];
      return {
        past: pushPast(curr.past, curr.instances, curr.assemblyConstraints),
        future: [],
        instances: nextInstances,
        selectedInstanceId: duplicated.id,
        ...computeAssemblyHealthPatch(
          curr.evaluation.parts,
          curr.partCache,
          nextInstances,
          curr.hoveredAssemblyHealthId,
        ),
        ...markDirty(curr),
      };
    });

    return duplicated;
  },

  deleteInstance: (targetId: string) => {
    set((state) => {
      if (!state.instances.some((inst) => inst.id === targetId)) return state;

      const nextInstances = state.instances.filter(
        (inst) => inst.id !== targetId,
      );
      const nextConstraints = pruneConstraintsForDeletedInstance(
        state.assemblyConstraints,
        targetId,
      );
      const partCache = mergePartCache(
        state.partCache,
        state.evaluation.parts,
        nextInstances,
      );
      const replayed = applyAssemblyConstraintsIfAny(
        nextInstances,
        state.evaluation.parts,
        partCache,
        nextConstraints,
      );
      const remainingConstraintIds = new Set(nextConstraints.map((c) => c.id));

      return {
        past: pushPast(state.past, state.instances, state.assemblyConstraints),
        future: [],
        instances: replayed.instances,
        assemblyConstraints: nextConstraints,
        assemblyConstraintResults: replayed.assemblyConstraintResults,
        hoveredAssemblyConstraintId:
          state.hoveredAssemblyConstraintId &&
          remainingConstraintIds.has(state.hoveredAssemblyConstraintId)
            ? state.hoveredAssemblyConstraintId
            : null,
        ...computeAssemblyHealthPatch(
          state.evaluation.parts,
          partCache,
          replayed.instances,
          state.hoveredAssemblyHealthId,
        ),
        partCache,
        selectedInstanceId:
          state.selectedInstanceId === targetId
            ? null
            : state.selectedInstanceId,
        hiddenInstanceIds: state.hiddenInstanceIds.filter(
          (id) => id !== targetId,
        ),
        facePickA:
          state.facePickA?.instanceId === targetId ? null : state.facePickA,
        facePickB:
          state.facePickB?.instanceId === targetId ? null : state.facePickB,
        edgePickA:
          state.edgePickA?.instanceId === targetId ? null : state.edgePickA,
        ...markDirty(state),
      };
    });
  },

  deleteSelectedInstance: () => {
    const selectedId = get().selectedInstanceId;
    if (!selectedId) return;
    get().deleteInstance(selectedId);
  },

  dropSelectedToFloor: () => {
    set((state) => {
      if (!state.selectedInstanceId) return state;
      const idx = state.instances.findIndex(
        (inst) => inst.id === state.selectedInstanceId,
      );
      if (idx === -1) return state;

      const current = state.instances[idx];
      const part =
        state.evaluation.parts.get(current.partId) ??
        state.partCache.get(current.partId);
      if (!part) return state;

      const dropped = dropInstanceToFloor(current, part);
      const nextInstances = state.instances.slice();
      nextInstances[idx] = dropped;

      const replayed =
        state.assemblyConstraints.length > 0
          ? applyAssemblyConstraintsIfAny(
              nextInstances,
              state.evaluation.parts,
              state.partCache,
              state.assemblyConstraints,
            )
          : null;

      const finalInstances = replayed ? replayed.instances : nextInstances;
      return {
        past: pushPast(state.past, state.instances, state.assemblyConstraints),
        future: [],
        instances: finalInstances,
        ...(replayed
          ? { assemblyConstraintResults: replayed.assemblyConstraintResults }
          : {}),
        ...computeAssemblyHealthPatch(
          state.evaluation.parts,
          state.partCache,
          finalInstances,
          state.hoveredAssemblyHealthId,
        ),
        ...markDirty(state),
      };
    });
  },

  autoMateSelectedInstance: () => {
    const state = get();
    if (!state.selectedInstanceId) return null;
    const selected = state.instances.find(
      (inst) => inst.id === state.selectedInstanceId,
    );
    if (!selected) return null;

    const resolvedParts = new Map<string, ConvexPart>();
    for (const inst of state.instances) {
      if (!resolvedParts.has(inst.partId)) {
        const part =
          state.evaluation.parts.get(inst.partId) ??
          state.partCache.get(inst.partId);
        if (part) {
          resolvedParts.set(inst.partId, part);
        }
      }
    }

    const result = autoMateInstance(
      selected,
      resolvedParts,
      state.instances,
      0.25,
    );

    if (result.applied) {
      set((curr) => {
        const idx = curr.instances.findIndex((inst) => inst.id === selected.id);
        if (idx === -1) return curr;
        const nextInstances = curr.instances.slice();
        nextInstances[idx] = result.instance;

        const replayed =
          curr.assemblyConstraints.length > 0
            ? applyAssemblyConstraintsIfAny(
                nextInstances,
                curr.evaluation.parts,
                curr.partCache,
                curr.assemblyConstraints,
              )
            : null;

        const finalInstances = replayed ? replayed.instances : nextInstances;
        return {
          past: pushPast(curr.past, curr.instances, curr.assemblyConstraints),
          future: [],
          instances: finalInstances,
          ...(replayed
            ? { assemblyConstraintResults: replayed.assemblyConstraintResults }
            : {}),
          ...computeAssemblyHealthPatch(
            curr.evaluation.parts,
            curr.partCache,
            finalInstances,
            curr.hoveredAssemblyHealthId,
          ),
          selectedInstanceId: result.instance.id,
          ...markDirty(curr),
        };
      });
    }

    return result;
  },

  setAssemblyConstraintSubmode: (open: boolean) => {
    if (open) {
      set({
        assemblyConstraintSubmode: true,
        selectedInstanceId: null,
      });
    } else {
      set({
        assemblyConstraintSubmode: false,
        assemblyToolIsPermanent: false,
      });
    }
  },

  addAssemblyConstraint: (constraint: AssemblyConstraint) => {
    set((state) => {
      if (
        constraint.kind === 'fix' &&
        hasFixConstraint(state.assemblyConstraints, constraint.instanceId)
      ) {
        return state;
      }
      const nextConstraints = [
        ...state.assemblyConstraints,
        cloneAssemblyConstraint(constraint),
      ];
      const replayed = applyAssemblyConstraintsIfAny(
        state.instances,
        state.evaluation.parts,
        state.partCache,
        nextConstraints,
      );
      return {
        past: pushPast(state.past, state.instances, state.assemblyConstraints),
        future: [],
        assemblyConstraints: nextConstraints,
        instances: replayed.instances,
        assemblyConstraintResults: replayed.assemblyConstraintResults,
        ...computeAssemblyHealthPatch(
          state.evaluation.parts,
          state.partCache,
          replayed.instances,
          state.hoveredAssemblyHealthId,
        ),
        ...markDirty(state),
      };
    });
  },

  deleteAssemblyConstraint: (id: string) => {
    set((state) => {
      if (!state.assemblyConstraints.some((c) => c.id === id)) return state;
      const nextConstraints = state.assemblyConstraints.filter(
        (c) => c.id !== id,
      );
      const replayed = applyAssemblyConstraintsIfAny(
        state.instances,
        state.evaluation.parts,
        state.partCache,
        nextConstraints,
      );
      return {
        past: pushPast(state.past, state.instances, state.assemblyConstraints),
        future: [],
        assemblyConstraints: nextConstraints,
        instances: replayed.instances,
        assemblyConstraintResults: replayed.assemblyConstraintResults,
        hoveredAssemblyConstraintId:
          state.hoveredAssemblyConstraintId === id
            ? null
            : state.hoveredAssemblyConstraintId,
        ...computeAssemblyHealthPatch(
          state.evaluation.parts,
          state.partCache,
          replayed.instances,
          state.hoveredAssemblyHealthId,
        ),
        ...markDirty(state),
      };
    });
  },

  moveAssemblyConstraint: (id: string, direction: 'up' | 'down') => {
    set((state) => {
      const idx = state.assemblyConstraints.findIndex((c) => c.id === id);
      if (idx === -1) return state;
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= state.assemblyConstraints.length) {
        return state;
      }

      const nextConstraints = cloneAssemblyConstraints(
        state.assemblyConstraints,
      );
      const tmp = nextConstraints[idx];
      nextConstraints[idx] = nextConstraints[targetIdx];
      nextConstraints[targetIdx] = tmp;

      const replayed = applyAssemblyConstraintsIfAny(
        state.instances,
        state.evaluation.parts,
        state.partCache,
        nextConstraints,
      );
      return {
        past: pushPast(state.past, state.instances, state.assemblyConstraints),
        future: [],
        assemblyConstraints: nextConstraints,
        instances: replayed.instances,
        assemblyConstraintResults: replayed.assemblyConstraintResults,
        ...computeAssemblyHealthPatch(
          state.evaluation.parts,
          state.partCache,
          replayed.instances,
          state.hoveredAssemblyHealthId,
        ),
        ...markDirty(state),
      };
    });
  },

  swapAssemblyConstraintDirection: (id: string) => {
    set((state) => {
      const idx = state.assemblyConstraints.findIndex((c) => c.id === id);
      if (idx === -1) return state;
      if (state.assemblyConstraints[idx].kind === 'fix') return state;

      const nextConstraints = cloneAssemblyConstraints(
        state.assemblyConstraints,
      );
      nextConstraints[idx] = swapAssemblyConstraint(nextConstraints[idx]);

      const replayed = applyAssemblyConstraintsIfAny(
        state.instances,
        state.evaluation.parts,
        state.partCache,
        nextConstraints,
      );
      return {
        past: pushPast(state.past, state.instances, state.assemblyConstraints),
        future: [],
        assemblyConstraints: nextConstraints,
        instances: replayed.instances,
        assemblyConstraintResults: replayed.assemblyConstraintResults,
        ...computeAssemblyHealthPatch(
          state.evaluation.parts,
          state.partCache,
          replayed.instances,
          state.hoveredAssemblyHealthId,
        ),
        ...markDirty(state),
      };
    });
  },

  toggleInstanceFixed: (instanceId: string) => {
    set((state) => {
      const patch = buildToggleFixPatch(state, instanceId);
      return patch ?? state;
    });
  },

  applyFixToolToInstance: (instanceId: string) => {
    set((state) => {
      const patch = buildToggleFixPatch(state, instanceId);
      const exitToolPatch = {
        activeTool: null as AssemblyTool | null,
        assemblyToolIsPermanent: false,
        assemblyConstraintSubmode: false,
        facePickA: null as FacePick | null,
        facePickB: null as FacePick | null,
        edgePickA: null as EdgePick | null,
        lastParallelPair: null as ParallelFlipContext | null,
        mateFeedback: null as MateFeedbackToast | null,
      };
      if (!patch) {
        return exitToolPatch;
      }
      return {
        ...patch,
        ...exitToolPatch,
        selectedInstanceId: instanceId,
      };
    });
  },

  setHoveredAssemblyConstraintId: (id: string | null) => {
    set({ hoveredAssemblyConstraintId: id });
  },

  setHoveredAssemblyHealthId: (id: string | null) => {
    set({ hoveredAssemblyHealthId: id });
  },

  setActiveTool: (
    tool: AssemblyTool | null,
    options?: { permanent?: boolean },
  ) => {
    const permanent =
      (tool === 'fix' || Boolean(options?.permanent)) &&
      isPermanentCapableTool(tool);
    set((state) => {
      if (
        tool === state.activeTool &&
        permanent === state.assemblyToolIsPermanent
      ) {
        if (
          tool === 'measure' &&
          (state.facePickA !== null || state.facePickB !== null)
        ) {
          return {
            facePickA: null,
            facePickB: null,
            edgePickA: null,
          };
        }
        return state;
      }
      return {
        activeTool: tool,
        assemblyToolIsPermanent: permanent,
        assemblyConstraintSubmode: permanent
          ? state.assemblyConstraintSubmode
          : false,
        facePickA: null,
        facePickB: null,
        edgePickA: null,
        lastParallelPair: null,
        mateFeedback: null,
      };
    });
  },

  setAssemblyTool: (
    tool: AssemblyTool | null,
    options?: { permanent?: boolean },
  ) => {
    get().setActiveTool(tool, options);
  },

  toggleTool: (tool: AssemblyTool, options?: { permanent?: boolean }) => {
    const permanent =
      (tool === 'fix' || Boolean(options?.permanent)) &&
      isPermanentCapableTool(tool);
    set((state) => {
      if (
        state.activeTool === tool &&
        state.assemblyToolIsPermanent === permanent
      ) {
        if (
          tool === 'measure' &&
          (state.facePickA !== null || state.facePickB !== null)
        ) {
          return {
            facePickA: null,
            facePickB: null,
            edgePickA: null,
          };
        }
        return {
          activeTool: null,
          assemblyToolIsPermanent: false,
          facePickA: null,
          facePickB: null,
          edgePickA: null,
          lastParallelPair: null,
          mateFeedback: null,
        };
      }
      return {
        activeTool: tool,
        assemblyToolIsPermanent: permanent,
        assemblyConstraintSubmode: permanent
          ? state.assemblyConstraintSubmode
          : false,
        facePickA: null,
        facePickB: null,
        edgePickA: null,
        lastParallelPair: null,
        mateFeedback: null,
      };
    });
  },

  cancelActiveCommand: (deselectInstance = false) => {
    set((state) => ({
      activeTool: null,
      assemblyToolIsPermanent: false,
      assemblyConstraintSubmode: false,
      facePickA: null,
      facePickB: null,
      edgePickA: null,
      lastParallelPair: null,
      mateFeedback: null,
      selectedInstanceId: deselectInstance ? null : state.selectedInstanceId,
    }));
  },

  setPaintColor: (color: string) => {
    set({
      paintColor: normalizePaintColor(color),
      paintClearMode: false,
    });
  },

  setPaintTranslucency: (translucency: number) => {
    set({
      paintTranslucency: clampPaintTranslucency(translucency),
      paintClearMode: false,
    });
  },

  setPaintClearMode: (clear: boolean) => {
    set({ paintClearMode: Boolean(clear) });
  },

  selectProjectPaint: (color: string, translucency: number) => {
    set({
      paintColor: normalizePaintColor(color),
      paintTranslucency: clampPaintTranslucency(translucency),
      paintClearMode: false,
    });
  },

  paintInstanceFace: (instanceId: string, faceId: string) => {
    set((state) => {
      const idx = state.instances.findIndex((inst) => inst.id === instanceId);
      if (idx === -1) return state;

      const current = state.instances[idx];
      const part =
        state.evaluation.parts.get(current.partId) ??
        state.partCache.get(current.partId);
      if (!part) return state;

      const coplanarIds = collectCoplanarFaceIds(part, faceId);
      if (coplanarIds.length === 0) return state;

      const prevPaints = current.facePaints ?? {};
      const nextPaints: Record<string, FacePaint> = { ...prevPaints };
      const shouldClear =
        state.paintClearMode || state.paintTranslucency >= 0.999;

      let changed = false;
      if (shouldClear) {
        for (const id of coplanarIds) {
          if (Object.prototype.hasOwnProperty.call(nextPaints, id)) {
            delete nextPaints[id];
            changed = true;
          }
        }
      } else {
        const nextPaint: FacePaint = {
          color: normalizePaintColor(state.paintColor),
          translucency: clampPaintTranslucency(state.paintTranslucency),
        };
        for (const id of coplanarIds) {
          const existing = nextPaints[id];
          if (
            !existing ||
            existing.color !== nextPaint.color ||
            Math.abs(existing.translucency - nextPaint.translucency) > 1e-6
          ) {
            nextPaints[id] = { ...nextPaint };
            changed = true;
          }
        }
      }

      if (!changed) return state;

      const hasAnyPaint = Object.keys(nextPaints).length > 0;
      const updated: PartInstance = {
        id: current.id,
        label: current.label,
        partId: current.partId,
        position: [
          current.position[0],
          current.position[1],
          current.position[2],
        ],
        quaternion: [
          current.quaternion[0],
          current.quaternion[1],
          current.quaternion[2],
          current.quaternion[3],
        ],
        ...(hasAnyPaint ? { facePaints: nextPaints } : {}),
      };

      const nextInstances = state.instances.slice();
      nextInstances[idx] = updated;

      return {
        past: pushPast(state.past, state.instances, state.assemblyConstraints),
        future: [],
        instances: nextInstances,
        ...markDirty(state),
      };
    });
  },

  pickFace: (instanceId: string, faceId: string) => {
    if (get().activeTool === 'paint') {
      get().paintInstanceFace(instanceId, faceId);
      return;
    }
    set((state) => {
      const tool = state.activeTool;

      // Fix constraint tool (`K` -> `I`): toggle Fix on the clicked part and exit tool.
      if (tool === 'fix') {
        const patch = buildToggleFixPatch(state, instanceId);
        const exitToolPatch = {
          activeTool: null as AssemblyTool | null,
          assemblyToolIsPermanent: false,
          assemblyConstraintSubmode: false,
          facePickA: null as FacePick | null,
          facePickB: null as FacePick | null,
          edgePickA: null as EdgePick | null,
          lastParallelPair: null as ParallelFlipContext | null,
          mateFeedback: null as MateFeedbackToast | null,
        };
        if (!patch) {
          return exitToolPatch;
        }
        return {
          ...patch,
          ...exitToolPatch,
          selectedInstanceId: instanceId,
        };
      }

      // Look Normal to Face (`N`): camera animation runs in AssemblyScene;
      // immediately exit the command and clear any picks while preserving selection.
      if (tool === 'look-normal') {
        return {
          activeTool: null,
          facePickA: null,
          facePickB: null,
          edgePickA: null,
        };
      }

      // Measure tool lifecycle:
      // 1st click -> Face A
      // 2nd click -> Face B (stays active)
      // 3rd click on any piece -> cancels Measure & selects that piece
      if (tool === 'measure') {
        if (state.facePickA && state.facePickB) {
          return {
            activeTool: null,
            facePickA: null,
            facePickB: null,
            selectedInstanceId: instanceId,
          };
        }

        if (!state.facePickA) {
          return {
            facePickA: { instanceId, faceId },
            facePickB: null,
            selectedInstanceId: instanceId,
          };
        }

        if (
          state.facePickA.instanceId === instanceId &&
          state.facePickA.faceId === faceId
        ) {
          return {
            facePickA: { instanceId, faceId },
            selectedInstanceId: instanceId,
          };
        }

        return {
          facePickB: { instanceId, faceId },
        };
      }

      // Command-first alignment tools (parallel, mate, flush):
      // 1st click -> Face A
      // 2nd click on same instance -> replaces Face A
      // 2nd click on different instance -> IMMEDIATELY apply, push undo, and deselect command & faces
      if (tool === 'parallel' || tool === 'mate' || tool === 'flush') {
        // Once Edge A is picked in Mate mode, Pick 2 strictly targets edges on other parts
        if (tool === 'mate' && state.edgePickA !== null) {
          return state;
        }

        if (!state.facePickA || state.facePickA.instanceId === instanceId) {
          return {
            facePickA: { instanceId, faceId },
            facePickB: null,
            edgePickA: null,
            selectedInstanceId: instanceId,
          };
        }

        const movingIdx = state.instances.findIndex(
          (inst) => inst.id === state.facePickA!.instanceId,
        );
        const targetIdx = state.instances.findIndex(
          (inst) => inst.id === instanceId,
        );
        if (movingIdx === -1 || targetIdx === -1) {
          return {
            activeTool: null,
            assemblyToolIsPermanent: false,
            assemblyConstraintSubmode: false,
            facePickA: null,
            facePickB: null,
            edgePickA: null,
          };
        }

        const moving = state.instances[movingIdx];
        const target = state.instances[targetIdx];
        const movingPart =
          state.evaluation.parts.get(moving.partId) ??
          state.partCache.get(moving.partId);
        const targetPart =
          state.evaluation.parts.get(target.partId) ??
          state.partCache.get(target.partId);

        const faceA = findPartFace(movingPart, state.facePickA.faceId);
        const faceB = findPartFace(targetPart, faceId);
        if (!faceA || !faceB || !movingPart || !targetPart) {
          return {
            activeTool: null,
            assemblyToolIsPermanent: false,
            assemblyConstraintSubmode: false,
            facePickA: null,
            facePickB: null,
            edgePickA: null,
          };
        }

        if (state.assemblyToolIsPermanent) {
          const movingFixed = hasFixConstraint(
            state.assemblyConstraints,
            moving.id,
          );
          const targetFixed = hasFixConstraint(
            state.assemblyConstraints,
            target.id,
          );
          const nextInstances = state.instances.slice();
          let resolvedParallelMode: 'opposing' | 'codirectional' | undefined;
          let sourceInst = moving;
          let sourcePart = movingPart;
          let sourceFace = faceA;
          let anchorInst = target;
          let anchorPart = targetPart;
          let anchorFace = faceB;
          let nextSelectedId = moving.id;

          if (movingFixed && targetFixed) {
            // Both parts are fixed: do not move either; append constraint and let replay record ok/conflict.
            if (tool === 'parallel') {
              const frameA = getWorldFaceFrame(faceA, moving);
              const frameB = getWorldFaceFrame(faceB, target);
              resolvedParallelMode = resolveParallelMode(
                frameA.normal,
                frameB.normal,
                'nearest',
              );
            }
          } else {
            // If Pick 1 is fixed and Pick 2 is unfixed, orient source=unfixed -> target=fixed
            // so the fixed anchor never jumps and the sidebar shows unfixed -> fixed.
            const effMovingIdx = movingFixed ? targetIdx : movingIdx;
            if (movingFixed) {
              sourceInst = target;
              sourcePart = targetPart;
              sourceFace = faceB;
              anchorInst = moving;
              anchorPart = movingPart;
              anchorFace = faceA;
            }

            const lockedNormals = collectSatisfiedConstraintNormals(
              sourceInst.id,
              state.instances,
              state.evaluation.parts,
              state.partCache,
              state.assemblyConstraints,
            );
            const rotOpts =
              lockedNormals.length > 0 ? { lockedNormals } : undefined;

            let aligned: PartInstance;
            if (tool === 'parallel') {
              const frameSrc = getWorldFaceFrame(sourceFace, sourceInst);
              const frameTgt = getWorldFaceFrame(anchorFace, anchorInst);
              resolvedParallelMode = resolveParallelMode(
                frameSrc.normal,
                frameTgt.normal,
                'nearest',
              );
              aligned = alignFacesParallel(
                sourceInst,
                sourceFace,
                anchorInst,
                anchorFace,
                resolvedParallelMode,
                rotOpts,
              );
            } else if (tool === 'mate') {
              aligned = mateFaces(
                sourceInst,
                sourceFace,
                anchorInst,
                anchorFace,
                rotOpts,
              );
            } else {
              aligned = flushFaces(
                sourceInst,
                sourceFace,
                anchorInst,
                anchorFace,
                rotOpts,
              );
            }
            nextInstances[effMovingIdx] = aligned;
            nextSelectedId = aligned.id;
          }

          const newConstraint: AssemblyConstraint = {
            id: generateAssemblyConstraintId(),
            kind: tool,
            source: createFaceSignature(sourceInst.id, sourcePart, sourceFace),
            target: createFaceSignature(anchorInst.id, anchorPart, anchorFace),
            ...(tool === 'parallel' && resolvedParallelMode
              ? { parallelMode: resolvedParallelMode }
              : {}),
          };
          const nextConstraints = [...state.assemblyConstraints, newConstraint];
          const replayed = applyAssemblyConstraintsIfAny(
            nextInstances,
            state.evaluation.parts,
            state.partCache,
            nextConstraints,
          );
          return {
            past: pushPast(
              state.past,
              state.instances,
              state.assemblyConstraints,
            ),
            future: [],
            instances: replayed.instances,
            assemblyConstraints: nextConstraints,
            assemblyConstraintResults: replayed.assemblyConstraintResults,
            ...computeAssemblyHealthPatch(
              state.evaluation.parts,
              state.partCache,
              replayed.instances,
              state.hoveredAssemblyHealthId,
            ),
            selectedInstanceId: nextSelectedId,
            activeTool: null,
            assemblyToolIsPermanent: false,
            assemblyConstraintSubmode: false,
            facePickA: null,
            facePickB: null,
            edgePickA: null,
            mateFeedback: null,
            lastParallelPair: null,
            ...markDirty(state),
          };
        }

        const lockedNormals = collectSatisfiedConstraintNormals(
          moving.id,
          state.instances,
          state.evaluation.parts,
          state.partCache,
          state.assemblyConstraints,
        );
        const rotOpts =
          lockedNormals.length > 0 ? { lockedNormals } : undefined;

        let aligned: PartInstance;
        if (tool === 'parallel') {
          const frameA = getWorldFaceFrame(faceA, moving);
          const frameB = getWorldFaceFrame(faceB, target);
          const resolvedParallelMode = resolveParallelMode(
            frameA.normal,
            frameB.normal,
            'nearest',
          );
          aligned = alignFacesParallel(
            moving,
            faceA,
            target,
            faceB,
            resolvedParallelMode,
            rotOpts,
          );
        } else if (tool === 'mate') {
          aligned = mateFaces(moving, faceA, target, faceB, rotOpts);
        } else {
          aligned = flushFaces(moving, faceA, target, faceB, rotOpts);
        }

        const nextInstances = state.instances.slice();
        nextInstances[movingIdx] = aligned;

        const replayed =
          state.assemblyConstraints.length > 0
            ? applyAssemblyConstraintsIfAny(
                nextInstances,
                state.evaluation.parts,
                state.partCache,
                state.assemblyConstraints,
              )
            : null;

        const finalInstances = replayed ? replayed.instances : nextInstances;
        return {
          past: pushPast(
            state.past,
            state.instances,
            state.assemblyConstraints,
          ),
          future: [],
          instances: finalInstances,
          ...(replayed
            ? { assemblyConstraintResults: replayed.assemblyConstraintResults }
            : {}),
          ...computeAssemblyHealthPatch(
            state.evaluation.parts,
            state.partCache,
            finalInstances,
            state.hoveredAssemblyHealthId,
          ),
          selectedInstanceId: aligned.id,
          activeTool: null,
          assemblyToolIsPermanent: false,
          facePickA: null,
          facePickB: null,
          edgePickA: null,
          mateFeedback: null,
          lastParallelPair:
            tool === 'parallel'
              ? {
                  facePickA: { ...state.facePickA },
                  facePickB: { instanceId, faceId },
                  id: (state.lastParallelPair?.id ?? 0) + 1,
                }
              : null,
          ...markDirty(state),
        };
      }

      // No face-picking command active: just select the clicked piece
      return {
        selectedInstanceId: instanceId,
      };
    });
  },

  pickEdge: (instanceId: string, edgeId: string) => {
    set((state) => {
      if (state.activeTool === 'fix') {
        const patch = buildToggleFixPatch(state, instanceId);
        const exitToolPatch = {
          activeTool: null as AssemblyTool | null,
          assemblyToolIsPermanent: false,
          assemblyConstraintSubmode: false,
          facePickA: null as FacePick | null,
          facePickB: null as FacePick | null,
          edgePickA: null as EdgePick | null,
          lastParallelPair: null as ParallelFlipContext | null,
          mateFeedback: null as MateFeedbackToast | null,
        };
        if (!patch) {
          return exitToolPatch;
        }
        return {
          ...patch,
          ...exitToolPatch,
          selectedInstanceId: instanceId,
        };
      }

      if (state.activeTool !== 'mate') {
        return {
          selectedInstanceId: instanceId,
        };
      }

      // Once Face A is picked in Mate mode, Pick 2 strictly targets faces
      if (state.facePickA !== null) {
        return state;
      }

      if (!state.edgePickA || state.edgePickA.instanceId === instanceId) {
        return {
          edgePickA: { instanceId, edgeId },
          facePickA: null,
          facePickB: null,
          selectedInstanceId: instanceId,
        };
      }

      const movingIdx = state.instances.findIndex(
        (inst) => inst.id === state.edgePickA!.instanceId,
      );
      const targetIdx = state.instances.findIndex(
        (inst) => inst.id === instanceId,
      );
      if (movingIdx === -1 || targetIdx === -1) {
        return {
          activeTool: null,
          assemblyToolIsPermanent: false,
          assemblyConstraintSubmode: false,
          facePickA: null,
          facePickB: null,
          edgePickA: null,
        };
      }

      const moving = state.instances[movingIdx];
      const target = state.instances[targetIdx];
      const movingPart =
        state.evaluation.parts.get(moving.partId) ??
        state.partCache.get(moving.partId);
      const targetPart =
        state.evaluation.parts.get(target.partId) ??
        state.partCache.get(target.partId);

      const edgeA = findPartEdge(movingPart, state.edgePickA.edgeId);
      const edgeB = findPartEdge(targetPart, edgeId);
      if (!edgeA || !edgeB || !movingPart || !targetPart) {
        return {
          activeTool: null,
          assemblyToolIsPermanent: false,
          assemblyConstraintSubmode: false,
          facePickA: null,
          facePickB: null,
          edgePickA: null,
        };
      }

      if (state.assemblyToolIsPermanent) {
        const movingFixed = hasFixConstraint(
          state.assemblyConstraints,
          moving.id,
        );
        const targetFixed = hasFixConstraint(
          state.assemblyConstraints,
          target.id,
        );
        const nextInstances = state.instances.slice();
        let sourceInst = moving;
        let sourcePart = movingPart;
        let sourceEdge = edgeA;
        let anchorInst = target;
        let anchorPart = targetPart;
        let anchorEdge = edgeB;
        let nextSelectedId = moving.id;
        let mateFeedback: MateFeedbackToast | null = null;

        if (!(movingFixed && targetFixed)) {
          const effMovingIdx = movingFixed ? targetIdx : movingIdx;
          if (movingFixed) {
            sourceInst = target;
            sourcePart = targetPart;
            sourceEdge = edgeB;
            anchorInst = moving;
            anchorPart = movingPart;
            anchorEdge = edgeA;
          }
          const result = mateEdges(
            sourceInst,
            sourceEdge,
            anchorInst,
            anchorEdge,
          );
          nextInstances[effMovingIdx] = result.instance;
          nextSelectedId = result.instance.id;
          mateFeedback = result.parallel
            ? null
            : {
                message:
                  "Edges aren't parallel — snapped closest points without rotating",
                id: (state.mateFeedback?.id ?? 0) + 1,
              };
        }

        const newConstraint: AssemblyConstraint = {
          id: generateAssemblyConstraintId(),
          kind: 'mate-edge',
          source: createEdgeSignature(
            sourceInst.id,
            sourcePart,
            sourceEdge.start,
            sourceEdge.end,
          ),
          target: createEdgeSignature(
            anchorInst.id,
            anchorPart,
            anchorEdge.start,
            anchorEdge.end,
          ),
        };
        const nextConstraints = [...state.assemblyConstraints, newConstraint];
        const replayed = applyAssemblyConstraintsIfAny(
          nextInstances,
          state.evaluation.parts,
          state.partCache,
          nextConstraints,
        );
        return {
          past: pushPast(
            state.past,
            state.instances,
            state.assemblyConstraints,
          ),
          future: [],
          instances: replayed.instances,
          assemblyConstraints: nextConstraints,
          assemblyConstraintResults: replayed.assemblyConstraintResults,
          ...computeAssemblyHealthPatch(
            state.evaluation.parts,
            state.partCache,
            replayed.instances,
            state.hoveredAssemblyHealthId,
          ),
          selectedInstanceId: nextSelectedId,
          activeTool: null,
          assemblyToolIsPermanent: false,
          assemblyConstraintSubmode: false,
          facePickA: null,
          facePickB: null,
          edgePickA: null,
          lastParallelPair: null,
          mateFeedback,
          ...markDirty(state),
        };
      }

      const result = mateEdges(moving, edgeA, target, edgeB);
      const nextInstances = state.instances.slice();
      nextInstances[movingIdx] = result.instance;

      const mateFeedback = result.parallel
        ? null
        : {
            message:
              "Edges aren't parallel — snapped closest points without rotating",
            id: (state.mateFeedback?.id ?? 0) + 1,
          };

      const replayed =
        state.assemblyConstraints.length > 0
          ? applyAssemblyConstraintsIfAny(
              nextInstances,
              state.evaluation.parts,
              state.partCache,
              state.assemblyConstraints,
            )
          : null;

      const finalInstances = replayed ? replayed.instances : nextInstances;
      return {
        past: pushPast(state.past, state.instances, state.assemblyConstraints),
        future: [],
        instances: finalInstances,
        ...(replayed
          ? { assemblyConstraintResults: replayed.assemblyConstraintResults }
          : {}),
        ...computeAssemblyHealthPatch(
          state.evaluation.parts,
          state.partCache,
          finalInstances,
          state.hoveredAssemblyHealthId,
        ),
        selectedInstanceId: result.instance.id,
        activeTool: null,
        assemblyToolIsPermanent: false,
        facePickA: null,
        facePickB: null,
        edgePickA: null,
        lastParallelPair: null,
        mateFeedback,
        ...markDirty(state),
      };
    });
  },

  clearFacePicks: () => {
    set({ facePickA: null, facePickB: null, edgePickA: null });
  },

  flipLastParallel: () => {
    const state = get();
    const pair = state.lastParallelPair;
    if (!pair) return false;
    if (pair.facePickA.instanceId === pair.facePickB.instanceId) return false;

    const movingIdx = state.instances.findIndex(
      (inst) => inst.id === pair.facePickA.instanceId,
    );
    const target = state.instances.find(
      (inst) => inst.id === pair.facePickB.instanceId,
    );
    if (movingIdx === -1 || !target) return false;

    const moving = state.instances[movingIdx];
    const movingPart =
      state.evaluation.parts.get(moving.partId) ??
      state.partCache.get(moving.partId);
    const targetPart =
      state.evaluation.parts.get(target.partId) ??
      state.partCache.get(target.partId);

    const faceA = findPartFace(movingPart, pair.facePickA.faceId);
    const faceB = findPartFace(targetPart, pair.facePickB.faceId);
    if (!faceA || !faceB) return false;

    const lockedNormals = collectSatisfiedConstraintNormals(
      moving.id,
      state.instances,
      state.evaluation.parts,
      state.partCache,
      state.assemblyConstraints,
    );
    const flipped = flipParallelFace(
      moving,
      faceA,
      target,
      faceB,
      lockedNormals.length > 0 ? { lockedNormals } : undefined,
    );

    set((curr) => {
      const idx = curr.instances.findIndex((inst) => inst.id === moving.id);
      if (idx === -1) return curr;
      const nextInstances = curr.instances.slice();
      nextInstances[idx] = flipped;
      const replayed =
        curr.assemblyConstraints.length > 0
          ? applyAssemblyConstraintsIfAny(
              nextInstances,
              curr.evaluation.parts,
              curr.partCache,
              curr.assemblyConstraints,
            )
          : null;
      const finalInstances = replayed ? replayed.instances : nextInstances;
      return {
        past: pushPast(curr.past, curr.instances, curr.assemblyConstraints),
        future: [],
        instances: finalInstances,
        ...(replayed
          ? { assemblyConstraintResults: replayed.assemblyConstraintResults }
          : {}),
        ...computeAssemblyHealthPatch(
          curr.evaluation.parts,
          curr.partCache,
          finalInstances,
          curr.hoveredAssemblyHealthId,
        ),
        selectedInstanceId: flipped.id,
        lastParallelPair: curr.lastParallelPair
          ? {
              ...curr.lastParallelPair,
              id: curr.lastParallelPair.id + 1,
            }
          : null,
        ...markDirty(curr),
      };
    });

    return true;
  },

  clearLastParallelPair: () => {
    set({ lastParallelPair: null });
  },

  clearMateFeedback: () => {
    set({ mateFeedback: null });
  },

  applyFaceAlignment: (action: AlignmentAction) => {
    const state = get();
    if (!state.facePickA || !state.facePickB) return false;
    if (state.facePickA.instanceId === state.facePickB.instanceId) return false;

    const movingIdx = state.instances.findIndex(
      (inst) => inst.id === state.facePickA!.instanceId,
    );
    const target = state.instances.find(
      (inst) => inst.id === state.facePickB!.instanceId,
    );
    if (movingIdx === -1 || !target) return false;

    const moving = state.instances[movingIdx];
    const movingPart =
      state.evaluation.parts.get(moving.partId) ??
      state.partCache.get(moving.partId);
    const targetPart =
      state.evaluation.parts.get(target.partId) ??
      state.partCache.get(target.partId);

    const faceA = findPartFace(movingPart, state.facePickA.faceId);
    const faceB = findPartFace(targetPart, state.facePickB.faceId);
    if (!faceA || !faceB) return false;

    const lockedNormals = collectSatisfiedConstraintNormals(
      moving.id,
      state.instances,
      state.evaluation.parts,
      state.partCache,
      state.assemblyConstraints,
    );
    const rotOpts = lockedNormals.length > 0 ? { lockedNormals } : undefined;

    let aligned: PartInstance;
    switch (action) {
      case 'parallel':
        aligned = alignFacesParallel(
          moving,
          faceA,
          target,
          faceB,
          'nearest',
          rotOpts,
        );
        break;
      case 'flip':
        aligned = flipParallelFace(moving, faceA, target, faceB, rotOpts);
        break;
      case 'mate':
        aligned = mateFaces(moving, faceA, target, faceB, rotOpts);
        break;
      case 'flush':
        aligned = flushFaces(moving, faceA, target, faceB, rotOpts);
        break;
    }

    set((curr) => {
      const idx = curr.instances.findIndex((inst) => inst.id === moving.id);
      if (idx === -1) return curr;
      const nextInstances = curr.instances.slice();
      nextInstances[idx] = aligned;
      const replayed =
        curr.assemblyConstraints.length > 0
          ? applyAssemblyConstraintsIfAny(
              nextInstances,
              curr.evaluation.parts,
              curr.partCache,
              curr.assemblyConstraints,
            )
          : null;

      const finalInstances = replayed ? replayed.instances : nextInstances;
      return {
        past: pushPast(curr.past, curr.instances, curr.assemblyConstraints),
        future: [],
        instances: finalInstances,
        ...(replayed
          ? { assemblyConstraintResults: replayed.assemblyConstraintResults }
          : {}),
        ...computeAssemblyHealthPatch(
          curr.evaluation.parts,
          curr.partCache,
          finalInstances,
          curr.hoveredAssemblyHealthId,
        ),
        selectedInstanceId: aligned.id,
        ...markDirty(curr),
      };
    });

    return true;
  },

  setDrawingTool: (tool: DrawingTool) => {
    if (DRAWING_CONSTRAINT_KIND_SET.has(tool)) {
      set({ drawingTool: tool });
    } else {
      set({ drawingTool: tool, drawingConstraintSubmode: false });
    }
  },

  setDrawingConstraintSubmode: (open: boolean) => {
    if (open) {
      set({
        drawingConstraintSubmode: true,
        drawingSelectedIds: [],
        selectedDrawingConstraintId: null,
      });
    } else {
      set({ drawingConstraintSubmode: false });
    }
  },

  setDrawingSelectedIds: (ids: string[]) => {
    set({ drawingSelectedIds: [...ids] });
  },

  setDrawingHoveredConstraintId: (id: string | null) => {
    set({ drawingHoveredConstraintId: id });
  },

  setSelectedDrawingConstraintId: (id: string | null) => {
    set({ selectedDrawingConstraintId: id });
  },

  setDrawingConstraintName: (
    constraintId: string,
    name: string | undefined,
  ): { ok: boolean; error?: string } => {
    const state = get();
    const idx = state.drawing.constraints.findIndex(
      (c) => c.id === constraintId,
    );
    if (idx === -1) {
      return { ok: false, error: 'Constraint not found.' };
    }
    const target = state.drawing.constraints[idx];
    if (!isMeasurableConstraintKind(target.kind)) {
      return {
        ok: false,
        error: 'Only measurable constraints can be named as variables.',
      };
    }

    const check = validateDrawingVariableName(
      name ?? '',
      state.drawing,
      constraintId,
    );
    if (!check.valid) {
      return { ok: false, error: check.error };
    }

    const prevName = target.name?.trim() ?? '';
    if (prevName === check.normalized) {
      return { ok: true };
    }

    set((curr) => {
      const cIdx = curr.drawing.constraints.findIndex(
        (c) => c.id === constraintId,
      );
      if (cIdx === -1) return curr;

      const nextDoc = cloneDrawingDocument(curr.drawing);
      if (check.normalized.length === 0) {
        delete nextDoc.constraints[cIdx].name;
      } else {
        nextDoc.constraints[cIdx].name = check.normalized;
      }

      const solve = evaluateDrawingSolveStatus(nextDoc);
      const nextDrawingVariables = extractDrawingVariables(solve.doc);
      const evaluation = evaluateCutScript(curr.cutScript, {
        kerf: curr.settings.kerf,
        externalVars: drawingVariablesToExternalVars(nextDrawingVariables),
        mutedLintRules: curr.settings.mutedLintRules,
        shopPreferences: curr.shopPreferences,
      });
      const partCache = mergePartCache(
        curr.partCache,
        evaluation.parts,
        curr.instances,
      );
      const replayed =
        curr.assemblyConstraints.length > 0
          ? applyAssemblyConstraintsIfAny(
              curr.instances,
              evaluation.parts,
              partCache,
              curr.assemblyConstraints,
            )
          : null;

      const finalInstances = replayed ? replayed.instances : curr.instances;
      return {
        drawingPast: pushDrawingPast(curr.drawingPast, curr.drawing),
        drawingFuture: [],
        drawing: solve.doc,
        drawingSolve: solve,
        drawingVariables: nextDrawingVariables,
        evaluation,
        partCache,
        ...(replayed ? replayed : {}),
        ...computeAssemblyHealthPatch(
          evaluation.parts,
          partCache,
          finalInstances,
          curr.hoveredAssemblyHealthId,
        ),
        ...markDirty(curr),
      };
    });

    return { ok: true };
  },

  setDrawingConstraintLabelOffset: (
    constraintId: string,
    labelOffset: { dx: number; dy: number } | undefined,
    pushUndo = false,
  ) => {
    if (
      labelOffset !== undefined &&
      (!Number.isFinite(labelOffset.dx) || !Number.isFinite(labelOffset.dy))
    ) {
      return;
    }
    set((state) => {
      const idx = state.drawing.constraints.findIndex(
        (c) => c.id === constraintId,
      );
      if (idx === -1) return state;

      const nextDoc = cloneDrawingDocument(state.drawing);
      const target = nextDoc.constraints[idx];
      if (labelOffset === undefined) {
        delete target.labelOffset;
      } else {
        target.labelOffset = { dx: labelOffset.dx, dy: labelOffset.dy };
      }

      return {
        ...(pushUndo
          ? {
              drawingPast: pushDrawingPast(state.drawingPast, state.drawing),
              drawingFuture: [],
            }
          : {}),
        drawing: nextDoc,
        drawingSolve: { ...state.drawingSolve, doc: nextDoc },
        ...markDirty(state),
      };
    });
  },

  setDrawingGridSnap: (patch: Partial<GridSnapSettings>) => {
    set((state) => {
      const nextStep =
        patch.step !== undefined &&
        Number.isFinite(patch.step) &&
        patch.step > 0
          ? patch.step
          : state.drawing.gridSnap.step;
      const nextDoc = cloneDrawingDocument(state.drawing);
      nextDoc.gridSnap = {
        enabled: patch.enabled ?? state.drawing.gridSnap.enabled,
        step: nextStep,
      };
      return {
        drawing: nextDoc,
        drawingSolve: { ...state.drawingSolve, doc: nextDoc },
        ...markDirty(state),
      };
    });
  },

  pushDrawingSnapshot: () => {
    set((state) => ({
      drawingPast: pushDrawingPast(state.drawingPast, state.drawing),
      drawingFuture: [],
    }));
  },

  undoDrawing: () => {
    set((state) => {
      if (state.drawingPast.length === 0) return state;
      const previous = state.drawingPast[state.drawingPast.length - 1];
      const nextPast = state.drawingPast.slice(0, -1);
      const nextFuture = [
        ...state.drawingFuture,
        cloneDrawingDocument(state.drawing),
      ];
      const restored = cloneDrawingDocument(previous);
      const solve = evaluateDrawingSolveStatus(restored);
      const validIds = collectDrawingAllIds(solve.doc);
      const synced = syncDrawingEvaluation(state, solve);
      return {
        ...synced,
        drawingPast: nextPast,
        drawingFuture: nextFuture,
        drawingSelectedIds: state.drawingSelectedIds.filter((id) =>
          validIds.has(id),
        ),
        drawingHoveredConstraintId:
          state.drawingHoveredConstraintId &&
          validIds.has(state.drawingHoveredConstraintId)
            ? state.drawingHoveredConstraintId
            : null,
        selectedDrawingConstraintId:
          state.selectedDrawingConstraintId &&
          validIds.has(state.selectedDrawingConstraintId)
            ? state.selectedDrawingConstraintId
            : null,
        ...markDirty(state),
      };
    });
  },

  redoDrawing: () => {
    set((state) => {
      if (state.drawingFuture.length === 0) return state;
      const next = state.drawingFuture[state.drawingFuture.length - 1];
      const nextFuture = state.drawingFuture.slice(0, -1);
      const nextPast = pushDrawingPast(state.drawingPast, state.drawing);
      const restored = cloneDrawingDocument(next);
      const solve = evaluateDrawingSolveStatus(restored);
      const validIds = collectDrawingAllIds(solve.doc);
      const synced = syncDrawingEvaluation(state, solve);
      return {
        ...synced,
        drawingPast: nextPast,
        drawingFuture: nextFuture,
        drawingSelectedIds: state.drawingSelectedIds.filter((id) =>
          validIds.has(id),
        ),
        drawingHoveredConstraintId:
          state.drawingHoveredConstraintId &&
          validIds.has(state.drawingHoveredConstraintId)
            ? state.drawingHoveredConstraintId
            : null,
        selectedDrawingConstraintId:
          state.selectedDrawingConstraintId &&
          validIds.has(state.selectedDrawingConstraintId)
            ? state.selectedDrawingConstraintId
            : null,
        ...markDirty(state),
      };
    });
  },

  addDrawingPoint: (
    x: number,
    y: number,
    options?: { onLineId?: string },
  ) => {
    const point: DrawingPoint = {
      id: generateDrawingId('pt'),
      x: Number.isFinite(x) ? x : 0,
      y: Number.isFinite(y) ? y : 0,
    };
    let resolvedPoint: DrawingPoint = point;
    set((state) => {
      const nextDoc = cloneDrawingDocument(state.drawing);
      nextDoc.points.push({ ...point });
      const hasOnLine =
        Boolean(options?.onLineId) &&
        nextDoc.lines.some((l) => l.id === options?.onLineId);
      if (hasOnLine && options?.onLineId) {
        nextDoc.constraints.push({
          id: generateDrawingId('cn'),
          kind: 'point-on-line',
          entityIds: [point.id, options.onLineId],
        });
      }
      const solve = hasOnLine
        ? solveDrawing(nextDoc)
        : evaluateDrawingSolveStatus(nextDoc);
      const solvedPt = solve.doc.points.find((p) => p.id === point.id);
      if (solvedPt) resolvedPoint = { ...solvedPt };
      const synced = syncDrawingEvaluation(state, solve);
      return {
        drawingPast: pushDrawingPast(state.drawingPast, state.drawing),
        drawingFuture: [],
        ...synced,
        ...markDirty(state),
      };
    });
    return resolvedPoint;
  },

  addDrawingLine: (
    p1: { x: number; y: number } | string,
    p2: { x: number; y: number } | string,
    construction?: boolean,
    options?: { startOnLineId?: string; endOnLineId?: string },
  ) => {
    const state = get();
    const nextDoc = cloneDrawingDocument(state.drawing);
    const pointIds = new Set(nextDoc.points.map((p) => p.id));
    const existingLineIds = new Set(nextDoc.lines.map((l) => l.id));

    let p1Id: string;
    let p1Created = false;
    if (typeof p1 === 'string') {
      if (!pointIds.has(p1)) return null;
      p1Id = p1;
    } else {
      const created: DrawingPoint = {
        id: generateDrawingId('pt'),
        x: Number.isFinite(p1.x) ? p1.x : 0,
        y: Number.isFinite(p1.y) ? p1.y : 0,
      };
      nextDoc.points.push(created);
      pointIds.add(created.id);
      p1Id = created.id;
      p1Created = true;
    }

    let p2Id: string;
    let p2Created = false;
    if (typeof p2 === 'string') {
      if (!pointIds.has(p2)) return null;
      p2Id = p2;
    } else {
      const created: DrawingPoint = {
        id: generateDrawingId('pt'),
        x: Number.isFinite(p2.x) ? p2.x : 0,
        y: Number.isFinite(p2.y) ? p2.y : 0,
      };
      nextDoc.points.push(created);
      pointIds.add(created.id);
      p2Id = created.id;
      p2Created = true;
    }

    if (p1Id === p2Id) return null;

    const line: DrawingLine = {
      id: generateDrawingId('ln'),
      p1Id,
      p2Id,
    };
    if (construction) line.construction = true;
    nextDoc.lines.push(line);

    if (
      p1Created &&
      options?.startOnLineId &&
      existingLineIds.has(options.startOnLineId)
    ) {
      nextDoc.constraints.push({
        id: generateDrawingId('cn'),
        kind: 'point-on-line',
        entityIds: [p1Id, options.startOnLineId],
      });
    }
    if (
      p2Created &&
      options?.endOnLineId &&
      existingLineIds.has(options.endOnLineId)
    ) {
      nextDoc.constraints.push({
        id: generateDrawingId('cn'),
        kind: 'point-on-line',
        entityIds: [p2Id, options.endOnLineId],
      });
    }

    const solve = solveDrawing(nextDoc);
    set((curr) => ({
      drawingPast: pushDrawingPast(curr.drawingPast, curr.drawing),
      drawingFuture: [],
      ...syncDrawingEvaluation(curr, solve),
      ...markDirty(curr),
    }));
    return { ...line };
  },

  addDrawingCircle: (
    center: { x: number; y: number } | string,
    radius: number,
    construction?: boolean,
    options?: { centerOnLineId?: string },
  ) => {
    if (!Number.isFinite(radius) || radius <= 0) return null;
    const state = get();
    const nextDoc = cloneDrawingDocument(state.drawing);
    const pointIds = new Set(nextDoc.points.map((p) => p.id));
    const existingLineIds = new Set(nextDoc.lines.map((l) => l.id));

    let centerId: string;
    let centerCreated = false;
    if (typeof center === 'string') {
      if (!pointIds.has(center)) return null;
      centerId = center;
    } else {
      const created: DrawingPoint = {
        id: generateDrawingId('pt'),
        x: Number.isFinite(center.x) ? center.x : 0,
        y: Number.isFinite(center.y) ? center.y : 0,
      };
      nextDoc.points.push(created);
      centerId = created.id;
      centerCreated = true;
    }

    const circle: DrawingCircle = {
      id: generateDrawingId('ci'),
      centerId,
      radius,
    };
    if (construction) circle.construction = true;
    nextDoc.circles.push(circle);

    if (
      centerCreated &&
      options?.centerOnLineId &&
      existingLineIds.has(options.centerOnLineId)
    ) {
      nextDoc.constraints.push({
        id: generateDrawingId('cn'),
        kind: 'point-on-line',
        entityIds: [centerId, options.centerOnLineId],
      });
    }

    const solve = solveDrawing(nextDoc);
    set((curr) => ({
      drawingPast: pushDrawingPast(curr.drawingPast, curr.drawing),
      drawingFuture: [],
      ...syncDrawingEvaluation(curr, solve),
      ...markDirty(curr),
    }));
    return { ...circle };
  },

  addDrawingRectangle: (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    construction?: boolean,
    options?: { startOnLineId?: string; endOnLineId?: string },
  ) => {
    const state = get();
    const existingLineIds = new Set(state.drawing.lines.map((l) => l.id));
    const created = createParametricRectangle(
      state.drawing,
      x1,
      y1,
      x2,
      y2,
      construction,
    );
    // Map (x1, y1) and (x2, y2) to their exact corner indices in [pBL, pBR, pTR, pTL]
    const startIdx =
      x1 <= x2
        ? y1 <= y2
          ? 0
          : 3
        : y1 <= y2
          ? 1
          : 2;
    const endIdx = (startIdx + 2) % 4;
    if (options?.startOnLineId && existingLineIds.has(options.startOnLineId)) {
      created.doc.constraints.push({
        id: generateDrawingId('cn'),
        kind: 'point-on-line',
        entityIds: [created.pointIds[startIdx], options.startOnLineId],
      });
    }
    if (options?.endOnLineId && existingLineIds.has(options.endOnLineId)) {
      created.doc.constraints.push({
        id: generateDrawingId('cn'),
        kind: 'point-on-line',
        entityIds: [created.pointIds[endIdx], options.endOnLineId],
      });
    }
    const solve = solveDrawing(created.doc);
    set((curr) => ({
      drawingPast: pushDrawingPast(curr.drawingPast, curr.drawing),
      drawingFuture: [],
      ...syncDrawingEvaluation(curr, solve),
      ...markDirty(curr),
    }));
    return {
      ...created,
      doc: solve.doc,
    };
  },

  addDrawingText: (x: number, y: number, text: string) => {
    const note: DrawingText = {
      id: generateDrawingId('tx'),
      x: Number.isFinite(x) ? x : 0,
      y: Number.isFinite(y) ? y : 0,
      text,
    };
    set((state) => {
      const nextDoc = cloneDrawingDocument(state.drawing);
      nextDoc.texts.push({ ...note });
      const solve = evaluateDrawingSolveStatus(nextDoc);
      return {
        drawingPast: pushDrawingPast(state.drawingPast, state.drawing),
        drawingFuture: [],
        drawing: solve.doc,
        drawingSolve: solve,
        ...markDirty(state),
      };
    });
    return note;
  },

  updateDrawingText: (
    id: string,
    patch: string | { text?: string; x?: number; y?: number },
  ) => {
    set((state) => {
      const idx = state.drawing.texts.findIndex((t) => t.id === id);
      if (idx === -1) return state;

      const nextDoc = cloneDrawingDocument(state.drawing);
      const target = nextDoc.texts[idx];
      if (typeof patch === 'string') {
        target.text = patch;
      } else {
        if (patch.text !== undefined) target.text = patch.text;
        if (patch.x !== undefined && Number.isFinite(patch.x)) target.x = patch.x;
        if (patch.y !== undefined && Number.isFinite(patch.y)) target.y = patch.y;
      }

      const solve = evaluateDrawingSolveStatus(nextDoc);
      return {
        drawingPast: pushDrawingPast(state.drawingPast, state.drawing),
        drawingFuture: [],
        drawing: solve.doc,
        drawingSolve: solve,
        ...markDirty(state),
      };
    });
  },

  toggleDrawingConstruction: (entityIds: string[]) => {
    if (entityIds.length === 0) return;
    set((state) => {
      const targetSet = new Set(entityIds);
      const matchedLines = state.drawing.lines.filter((l) =>
        targetSet.has(l.id),
      );
      const matchedCircles = state.drawing.circles.filter((c) =>
        targetSet.has(c.id),
      );
      if (matchedLines.length === 0 && matchedCircles.length === 0) {
        return state;
      }

      const allCurrentlyConstruction =
        matchedLines.every((l) => Boolean(l.construction)) &&
        matchedCircles.every((c) => Boolean(c.construction));
      const nextFlag = !allCurrentlyConstruction;

      const nextDoc = cloneDrawingDocument(state.drawing);
      for (const l of nextDoc.lines) {
        if (targetSet.has(l.id)) {
          if (nextFlag) {
            l.construction = true;
          } else {
            delete l.construction;
          }
        }
      }
      for (const c of nextDoc.circles) {
        if (targetSet.has(c.id)) {
          if (nextFlag) {
            c.construction = true;
          } else {
            delete c.construction;
          }
        }
      }

      const solve = evaluateDrawingSolveStatus(nextDoc);
      return {
        drawingPast: pushDrawingPast(state.drawingPast, state.drawing),
        drawingFuture: [],
        drawing: solve.doc,
        drawingSolve: solve,
        ...markDirty(state),
      };
    });
  },

  addDrawingConstraint: (
    input: Omit<DrawingConstraint, 'id'> & { id?: string },
  ) => {
    const state = get();
    if (!input.entityIds || input.entityIds.length === 0) return null;

    const validEntityIds = new Set<string>([
      ...state.drawing.points.map((p) => p.id),
      ...state.drawing.lines.map((l) => l.id),
      ...state.drawing.circles.map((c) => c.id),
    ]);
    if (!input.entityIds.every((eid) => validEntityIds.has(eid))) {
      return null;
    }

    const constraint: DrawingConstraint = {
      id: input.id ?? generateDrawingId('cn'),
      kind: input.kind,
      entityIds: [...input.entityIds],
    };

    if (input.driven) {
      constraint.driven = true;
    }

    if (
      input.labelOffset !== undefined &&
      Number.isFinite(input.labelOffset.dx) &&
      Number.isFinite(input.labelOffset.dy)
    ) {
      constraint.labelOffset = {
        dx: input.labelOffset.dx,
        dy: input.labelOffset.dy,
      };
    }

    if (input.name !== undefined && isMeasurableConstraintKind(input.kind)) {
      const check = validateDrawingVariableName(input.name, state.drawing);
      if (check.valid && check.normalized.length > 0) {
        constraint.name = check.normalized;
      }
    }

    if (input.kind === 'fix') {
      const pt = state.drawing.points.find((p) => p.id === input.entityIds[0]);
      constraint.x =
        input.x !== undefined && Number.isFinite(input.x)
          ? input.x
          : (pt?.x ?? 0);
      constraint.y =
        input.y !== undefined && Number.isFinite(input.y)
          ? input.y
          : (pt?.y ?? 0);
    } else {
      if (input.x !== undefined && Number.isFinite(input.x)) {
        constraint.x = input.x;
      }
      if (input.y !== undefined && Number.isFinite(input.y)) {
        constraint.y = input.y;
      }
    }

    if (input.value !== undefined && Number.isFinite(input.value)) {
      constraint.value = input.value;
    } else if (isMeasurableConstraintKind(input.kind)) {
      const currentVal = evaluateConstraintValue(state.drawing, constraint);
      if (currentVal !== null && Number.isFinite(currentVal)) {
        constraint.value = currentVal;
      }
    }

    const nextDoc = cloneDrawingDocument(state.drawing);
    nextDoc.constraints.push(constraint);

    const solve = solveDrawing(nextDoc);
    set((curr) => ({
      drawingPast: pushDrawingPast(curr.drawingPast, curr.drawing),
      drawingFuture: [],
      ...syncDrawingEvaluation(curr, solve),
      ...markDirty(curr),
    }));

    return (
      solve.doc.constraints.find((c) => c.id === constraint.id) ?? constraint
    );
  },

  updateDrawingConstraintValue: (id: string, value: number) => {
    if (!Number.isFinite(value)) return;
    set((state) => {
      const idx = state.drawing.constraints.findIndex((c) => c.id === id);
      if (idx === -1) return state;

      const existing = state.drawing.constraints[idx];
      if (
        (existing.kind === 'radius' || existing.kind === 'diameter') &&
        value <= 0
      ) {
        return state;
      }
      if (
        (existing.kind === 'length' || existing.kind === 'distance') &&
        value < 0
      ) {
        return state;
      }
      if (existing.kind === 'angle' && (value < 0 || value > 180)) {
        return state;
      }

      const nextDoc = cloneDrawingDocument(state.drawing);
      nextDoc.constraints[idx].value = value;
      const solve = solveDrawing(nextDoc);

      return {
        drawingPast: pushDrawingPast(state.drawingPast, state.drawing),
        drawingFuture: [],
        ...syncDrawingEvaluation(state, solve),
        ...markDirty(state),
      };
    });
  },

  toggleDrawingConstraintDriven: (id: string) => {
    set((state) => {
      const idx = state.drawing.constraints.findIndex((c) => c.id === id);
      if (idx === -1) return state;

      const nextDoc = cloneDrawingDocument(state.drawing);
      const target = nextDoc.constraints[idx];
      const nextDriven = !Boolean(target.driven);
      if (nextDriven) {
        target.driven = true;
      } else {
        delete target.driven;
        if (
          target.value === undefined &&
          isMeasurableConstraintKind(target.kind)
        ) {
          const measured = evaluateConstraintValue(nextDoc, target);
          if (measured !== null && Number.isFinite(measured)) {
            target.value = measured;
          }
        }
      }

      const solve = solveDrawing(nextDoc);
      return {
        drawingPast: pushDrawingPast(state.drawingPast, state.drawing),
        drawingFuture: [],
        ...syncDrawingEvaluation(state, solve),
        ...markDirty(state),
      };
    });
  },

  deleteDrawingConstraint: (id: string) => {
    set((state) => {
      if (!state.drawing.constraints.some((c) => c.id === id)) return state;
      const nextDoc = cloneDrawingDocument(state.drawing);
      nextDoc.constraints = nextDoc.constraints.filter((c) => c.id !== id);
      const solve = solveDrawing(nextDoc);
      return {
        drawingPast: pushDrawingPast(state.drawingPast, state.drawing),
        drawingFuture: [],
        ...syncDrawingEvaluation(state, solve),
        drawingSelectedIds: state.drawingSelectedIds.filter(
          (sid) => sid !== id,
        ),
        drawingHoveredConstraintId:
          state.drawingHoveredConstraintId === id
            ? null
            : state.drawingHoveredConstraintId,
        selectedDrawingConstraintId:
          state.selectedDrawingConstraintId === id
            ? null
            : state.selectedDrawingConstraintId,
        ...markDirty(state),
      };
    });
  },

  setDrawingRegionDepth: (
    edgeIds: string[],
    depth: number | 'through',
    varName?: string,
  ) => {
    const canonical = canonicalizeRegionEdgeIds(edgeIds);
    if (canonical.length === 0) return null;
    if (
      depth !== 'through' &&
      (typeof depth !== 'number' || !Number.isFinite(depth) || depth <= 0)
    ) {
      return null;
    }

    const state = get();
    const validLineIds = new Set(state.drawing.lines.map((l) => l.id));
    if (!canonical.every((id) => validLineIds.has(id))) {
      return null;
    }

    const trimmedVar =
      typeof varName === 'string' && varName.trim().length > 0
        ? varName.trim()
        : undefined;
    const key = getRegionEdgeKey(canonical);

    const nextDoc = cloneDrawingDocument(state.drawing);
    const list = nextDoc.regionDepths ? [...nextDoc.regionDepths] : [];
    const existingIdx = list.findIndex(
      (rd) => getRegionEdgeKey(rd.edgeIds) === key,
    );

    let saved: DrawingRegionDepth;
    if (existingIdx !== -1) {
      saved = {
        id: list[existingIdx].id,
        edgeIds: canonical,
        depth,
        ...(trimmedVar && depth !== 'through' ? { varName: trimmedVar } : {}),
      };
      list[existingIdx] = saved;
    } else {
      saved = {
        id: generateDrawingId('rd'),
        edgeIds: canonical,
        depth,
        ...(trimmedVar && depth !== 'through' ? { varName: trimmedVar } : {}),
      };
      list.push(saved);
    }
    nextDoc.regionDepths = list;

    set((curr) => ({
      drawingPast: pushDrawingPast(curr.drawingPast, curr.drawing),
      drawingFuture: [],
      drawing: nextDoc,
      drawingSolve: { ...curr.drawingSolve, doc: nextDoc },
      ...markDirty(curr),
    }));

    return { ...saved, edgeIds: [...saved.edgeIds] };
  },

  removeDrawingRegionDepth: (id: string) => {
    set((state) => {
      const existing = state.drawing.regionDepths;
      if (!existing || !existing.some((rd) => rd.id === id)) {
        return state;
      }
      const nextDoc = cloneDrawingDocument(state.drawing);
      nextDoc.regionDepths = (nextDoc.regionDepths ?? []).filter(
        (rd) => rd.id !== id,
      );
      return {
        drawingPast: pushDrawingPast(state.drawingPast, state.drawing),
        drawingFuture: [],
        drawing: nextDoc,
        drawingSolve: { ...state.drawingSolve, doc: nextDoc },
        ...markDirty(state),
      };
    });
  },

  deleteSelectedDrawingEntities: () => {
    set((state) => {
      if (state.drawingSelectedIds.length === 0) return state;
      const nextDoc = deleteDrawingEntities(
        state.drawing,
        state.drawingSelectedIds,
      );
      const solve = solveDrawing(nextDoc);
      const validIds = collectDrawingAllIds(solve.doc);
      return {
        drawingPast: pushDrawingPast(state.drawingPast, state.drawing),
        drawingFuture: [],
        ...syncDrawingEvaluation(state, solve),
        drawingSelectedIds: [],
        drawingHoveredConstraintId:
          state.drawingHoveredConstraintId &&
          validIds.has(state.drawingHoveredConstraintId)
            ? state.drawingHoveredConstraintId
            : null,
        selectedDrawingConstraintId:
          state.selectedDrawingConstraintId &&
          validIds.has(state.selectedDrawingConstraintId)
            ? state.selectedDrawingConstraintId
            : null,
        ...markDirty(state),
      };
    });
  },

  dragDrawingPoints: (
    dragTargets: DrawingDragTarget[],
    recordHistory = false,
  ) => {
    if (dragTargets.length === 0) return;
    set((state) => {
      const solve = solveDrawing(state.drawing, dragTargets);
      return {
        ...(recordHistory
          ? {
              drawingPast: pushDrawingPast(state.drawingPast, state.drawing),
              drawingFuture: [],
            }
          : {}),
        ...syncDrawingEvaluation(state, solve),
        ...markDirty(state),
      };
    });
  },

  getProjectFile: (): ProjectFile => {
    const state = get();
    const assembly: ProjectFile['assembly'] = {
      instances: cloneInstances(state.instances),
    };
    if (state.assemblyConstraints.length > 0) {
      assembly.constraints = cloneAssemblyConstraints(
        state.assemblyConstraints,
      );
    }
    return {
      schemaVersion: PROJECT_SCHEMA_VERSION,
      name: state.name,
      settings: {
        units: state.settings.units,
        kerf: state.settings.kerf,
        gridSnap: { ...state.settings.gridSnap },
        angleSnap: { ...state.settings.angleSnap },
        ...(state.settings.mutedLintRules && state.settings.mutedLintRules.length > 0
          ? { mutedLintRules: [...state.settings.mutedLintRules] }
          : {}),
        ...(state.settings.allowSheetRotation !== undefined
          ? { allowSheetRotation: Boolean(state.settings.allowSheetRotation) }
          : {}),
      },
      cutScript: state.cutScript,
      assembly,
      drawing: cloneDrawingDocument(state.drawing),
    };
  },

  loadProjectFile: (
    project: ProjectFile,
    fileName: string,
    handle: FileSystemFileHandle | null,
  ) => {
    sessionGeneration += 1;
    const shopPreferences = get().shopPreferences;
    set(
      buildLoadedProjectPatch(
        project,
        fileName,
        handle,
        {
          isDirty: false,
          autosaveStatus: 'saved',
          pendingReconnect: null,
          hasPersistedSession: true,
        },
        shopPreferences,
      ),
    );
  },

  openProject: async () => {
    try {
      const result = await openProjectFromDisk();
      if (!result) return false;
      get().loadProjectFile(result.project, result.fileName, result.handle);
      saveAutosaveSnapshot({
        project: get().getProjectFile(),
        fileName: result.fileName,
        savedAt: Date.now(),
        hasUnsavedDiskChanges: false,
      });
      if (result.handle) {
        void saveLastFileHandle(result.handle);
      } else {
        void clearLastFileHandle();
      }
      return true;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to open project file.';
      set({ lastStorageError: message });
      return false;
    }
  },

  saveProject: async (forceSaveAs = false) => {
    const state = get();
    const targetSession = sessionGeneration;
    const targetRevision = state.editRevision;
    const project = state.getProjectFile();
    set({ autosaveStatus: 'saving' });

    try {
      const result = await saveProjectToDisk(
        project,
        state.fileHandle,
        forceSaveAs,
      );
      if (!result) {
        if (sessionGeneration === targetSession) {
          set((curr) => ({
            autosaveStatus: curr.isDirty ? 'idle' : 'saved',
          }));
        }
        return false;
      }

      if (sessionGeneration !== targetSession) {
        return true;
      }

      const stillSameRevision = get().editRevision === targetRevision;
      set({
        fileName: result.fileName,
        fileHandle: result.handle,
        pendingReconnect: null,
        isDirty: !stillSameRevision,
        autosaveStatus: stillSameRevision ? 'saved' : 'idle',
        hasPersistedSession: true,
        lastStorageError: null,
      });

      saveAutosaveSnapshot({
        project: get().getProjectFile(),
        fileName: result.fileName,
        savedAt: Date.now(),
        hasUnsavedDiskChanges: !stillSameRevision,
      });

      if (result.handle) {
        void saveLastFileHandle(result.handle);
      } else {
        void clearLastFileHandle();
      }

      return true;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to save project file.';
      if (sessionGeneration === targetSession) {
        set({
          autosaveStatus: 'error',
          lastStorageError: message,
        });
      }
      return false;
    }
  },

  newProject: () => {
    sessionGeneration += 1;
    const shopPreferences = get().shopPreferences;
    const settings: ProjectSettings = {
      ...createDefaultSettings(),
      kerf: shopPreferences.defaultKerf,
    };
    const evaluation = evaluateCutScript(NEW_PROJECT_DSL, {
      kerf: settings.kerf,
      mutedLintRules: settings.mutedLintRules,
      shopPreferences,
    });
    const emptyDrawing = createEmptyDrawing();
    const emptyDrawingSolve = evaluateDrawingSolveStatus(emptyDrawing);
    set({
      name: 'Untitled',
      fileName: null,
      fileHandle: null,
      isDirty: false,
      lastStorageError: null,
      autosaveStatus: 'idle',
      pendingReconnect: null,
      hasPersistedSession: true,
      editRevision: 0,
      settings,
      cutScript: NEW_PROJECT_DSL,
      mode: 'cut-editor',
      activeCursorLine: 1,
      cutPreviewExploded: true,
      projectLoadId: nextProjectLoadId++,
      cutEditorCamera: null,
      assemblyCamera: null,
      drawingCamera: null,
      evaluation,
      partCache: new Map<string, ConvexPart>(),
      instances: [],
      assemblyConstraints: [],
      assemblyConstraintResults: {},
      assemblyConstraintSubmode: false,
      assemblyToolIsPermanent: false,
      hoveredAssemblyConstraintId: null,
      assemblyHealth: EMPTY_ASSEMBLY_HEALTH,
      hoveredAssemblyHealthId: null,
      selectedInstanceId: null,
      activeTool: null,
      assemblyExploded: false,
      showAssemblyDimensions: true,
      hiddenInstanceIds: [],
      facePickA: null,
      facePickB: null,
      edgePickA: null,
      lastParallelPair: null,
      mateFeedback: null,
      paintColor: DEFAULT_PAINT_COLOR,
      paintTranslucency: 0,
      paintClearMode: false,
      past: [],
      future: [],
      drawing: emptyDrawing,
      drawingSolve: emptyDrawingSolve,
      drawingVariables: [],
      drawingTool: 'select',
      drawingConstraintSubmode: false,
      drawingSelectedIds: [],
      drawingHoveredConstraintId: null,
      selectedDrawingConstraintId: null,
      drawingPast: [],
      drawingFuture: [],
    });

    saveAutosaveSnapshot({
      project: get().getProjectFile(),
      fileName: null,
      savedAt: Date.now(),
      hasUnsavedDiskChanges: false,
    });
    void clearLastFileHandle();
  },

  resetProject: () => {
    sessionGeneration += 1;
    hasHydrated = false;
    hydrationPromise = null;
    activeDiskAutosave = null;
    set(buildInitialState());
  },

  hydrateFromAutosave: () => {
    if (hasHydrated) {
      return hydrationPromise ?? Promise.resolve();
    }
    hasHydrated = true;

    const sessionAtStart = sessionGeneration;

    // 1. Synchronously restore browser autosave snapshot (zero flash of default Sawhorse)
    const snapshot = loadAutosaveSnapshot();
    if (snapshot) {
      set(
        buildLoadedProjectPatch(
          snapshot.project,
          snapshot.fileName,
          null,
          {
            isDirty: snapshot.hasUnsavedDiskChanges,
            autosaveStatus: snapshot.hasUnsavedDiskChanges ? 'idle' : 'saved',
            pendingReconnect: null,
            hasPersistedSession: true,
          },
          get().shopPreferences,
        ),
      );
    }

    const revisionAfterSnapshot = get().editRevision;

    // 2. Asynchronously check IndexedDB for the last FileSystemFileHandle
    const run = (async () => {
      const handle = await loadLastFileHandle();
      if (!handle || sessionGeneration !== sessionAtStart) {
        return;
      }

      const readPerm = await queryHandlePermission(handle, 'read');
      if (sessionGeneration !== sessionAtStart) {
        return;
      }

      if (readPerm === 'denied') {
        await clearLastFileHandle();
        return;
      }

      if (readPerm === 'prompt') {
        set({
          pendingReconnect: {
            handle,
            fileName: snapshot?.fileName ?? handle.name,
          },
        });
        return;
      }

      // readPerm === 'granted'
      const writePerm = await queryHandlePermission(handle, 'readwrite');
      if (sessionGeneration !== sessionAtStart) {
        return;
      }

      const userEditedSinceBoot = get().editRevision !== revisionAfterSnapshot;
      const hasLocalUnsavedChanges =
        Boolean(snapshot?.hasUnsavedDiskChanges) || userEditedSinceBoot;

      if (!snapshot || !hasLocalUnsavedChanges) {
        try {
          const { project, fileName } = await readProjectFromHandle(handle);
          if (
            sessionGeneration !== sessionAtStart ||
            get().editRevision !== revisionAfterSnapshot
          ) {
            return;
          }

          const canWrite = writePerm === 'granted';
          set(
            buildLoadedProjectPatch(
              project,
              fileName,
              canWrite ? handle : null,
              {
                isDirty: false,
                autosaveStatus: 'saved',
                pendingReconnect: canWrite ? null : { handle, fileName },
                hasPersistedSession: true,
              },
              get().shopPreferences,
            ),
          );

          saveAutosaveSnapshot({
            project,
            fileName,
            savedAt: Date.now(),
            hasUnsavedDiskChanges: false,
          });
        } catch {
          // Stale/deleted file (e.g. NotFoundError) or corrupt disk file:
          // silently clear the stale handle while keeping the restored browser snapshot safe.
          await clearLastFileHandle();
        }
        return;
      }

      // Local snapshot has unsaved draft changes: keep local snapshot active and attach/flush if writable
      const resolvedFileName = get().fileName ?? handle.name;
      if (writePerm === 'granted') {
        set({
          fileHandle: handle,
          fileName: resolvedFileName,
          pendingReconnect: null,
          hasPersistedSession: true,
        });
        await get().flushDiskAutosave();
      } else if (writePerm === 'prompt') {
        set({
          fileHandle: null,
          pendingReconnect: {
            handle,
            fileName: resolvedFileName,
          },
        });
      } else {
        await clearLastFileHandle();
      }
    })();

    hydrationPromise = run;
    return run;
  },

  reconnectLastFile: async () => {
    const pending = get().pendingReconnect;
    if (!pending) return false;

    const { handle } = pending;
    const sessionAtStart = sessionGeneration;
    const revAtStart = get().editRevision;

    const perm = await requestHandlePermission(handle, 'readwrite');
    if (sessionGeneration !== sessionAtStart) {
      return false;
    }

    if (perm === 'denied') {
      set({ pendingReconnect: null });
      await clearLastFileHandle();
      return false;
    }

    if (perm !== 'granted') {
      return false;
    }

    const curr = get();
    if (curr.isDirty) {
      set({
        fileHandle: handle,
        fileName: handle.name || curr.fileName,
        pendingReconnect: null,
        hasPersistedSession: true,
        lastStorageError: null,
      });
      await saveLastFileHandle(handle);
      return get().flushDiskAutosave();
    }

    try {
      const { project, fileName } = await readProjectFromHandle(handle);
      if (sessionGeneration !== sessionAtStart) {
        return false;
      }

      if (get().editRevision !== revAtStart) {
        set({
          fileHandle: handle,
          fileName,
          pendingReconnect: null,
          hasPersistedSession: true,
          lastStorageError: null,
        });
        await saveLastFileHandle(handle);
        return get().flushDiskAutosave();
      }

      set(
        buildLoadedProjectPatch(
          project,
          fileName,
          handle,
          {
            isDirty: false,
            autosaveStatus: 'saved',
            pendingReconnect: null,
            hasPersistedSession: true,
          },
          get().shopPreferences,
        ),
      );
      saveAutosaveSnapshot({
        project,
        fileName,
        savedAt: Date.now(),
        hasUnsavedDiskChanges: false,
      });
      await saveLastFileHandle(handle);
      return true;
    } catch (err) {
      if (sessionGeneration !== sessionAtStart) {
        return false;
      }
      const errName = getErrorName(err);
      if (errName === 'NotFoundError' || errName === 'NotAllowedError') {
        set({ pendingReconnect: null });
        await clearLastFileHandle();
        return false;
      }
      const message =
        err instanceof Error ? err.message : 'Failed to reconnect project file.';
      set({ lastStorageError: message });
      return false;
    }
  },

  dismissPendingReconnect: () => {
    set({ pendingReconnect: null });
  },

  flushBrowserAutosave: () => {
    const state = get();
    const project = state.getProjectFile();
    const ok = saveAutosaveSnapshot({
      project,
      fileName: state.fileName,
      savedAt: Date.now(),
      hasUnsavedDiskChanges: state.isDirty,
    });
    if (ok && !state.hasPersistedSession) {
      set({ hasPersistedSession: true });
    }
    return ok;
  },

  flushDiskAutosave: async () => {
    const initial = get();
    if (!initial.fileHandle || !initial.isDirty) {
      return false;
    }

    if (activeDiskAutosave) {
      return activeDiskAutosave;
    }

    const run = (async (): Promise<boolean> => {
      let wroteAny = false;
      while (true) {
        const curr = get();
        const handle = curr.fileHandle;
        if (!handle || !curr.isDirty) {
          return wroteAny;
        }

        const targetSession = sessionGeneration;
        const targetRevision = curr.editRevision;
        const project = curr.getProjectFile();

        set({ autosaveStatus: 'saving' });

        try {
          const result = await writeProjectToHandle(handle, project);
          wroteAny = true;

          const after = get();
          if (
            sessionGeneration !== targetSession ||
            after.fileHandle !== handle
          ) {
            return wroteAny;
          }

          if (after.editRevision === targetRevision) {
            set({
              fileName: result.fileName,
              isDirty: false,
              autosaveStatus: 'saved',
              hasPersistedSession: true,
              lastStorageError: null,
            });
            saveAutosaveSnapshot({
              project,
              fileName: result.fileName,
              savedAt: Date.now(),
              hasUnsavedDiskChanges: false,
            });
            return true;
          }
          // A newer edit arrived while writing; loop to flush latest state
        } catch (err) {
          const after = get();
          if (
            sessionGeneration !== targetSession ||
            after.fileHandle !== handle
          ) {
            return false;
          }
          const errName = getErrorName(err);
          if (errName === 'NotAllowedError' || errName === 'SecurityError') {
            set({
              fileHandle: null,
              pendingReconnect: {
                handle,
                fileName: after.fileName ?? handle.name,
              },
              autosaveStatus: 'error',
            });
            return false;
          }
          const message =
            err instanceof Error
              ? err.message
              : 'Failed to autosave project file.';
          set({
            autosaveStatus: 'error',
            lastStorageError: message,
          });
          return false;
        }
      }
    })();

    activeDiskAutosave = run;
    try {
      return await run;
    } finally {
      if (activeDiskAutosave === run) {
        activeDiskAutosave = null;
      }
    }
  },
}));
