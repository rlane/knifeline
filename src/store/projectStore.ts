import { Quaternion, Vector3 } from 'three';
import { create } from 'zustand';
import { DEFAULT_KERF, evaluateCutScript, SAWHORSE_DSL } from '../dsl/evaluator';
import {
  alignFacesParallel,
  autoMateInstance,
  DEFAULT_SPAWN_CLEARANCE,
  dropInstanceToFloor,
  extractPartEdges,
  findClearFloorSpawnPosition,
  flipParallelFace,
  flushFaces,
  mateEdges,
  mateFaces,
  type AutoMateResult,
} from '../geometry/alignment';
export { DEFAULT_SPAWN_CLEARANCE, findClearFloorSpawnPosition };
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
  AssemblyTool,
  ConvexPart,
  EvaluationResult,
  Face,
  GridSnapSettings,
  PartEdge,
  PartInstance,
  ProjectFile,
  ProjectSettings,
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

export interface InstanceTransformPatch {
  label?: string;
  position?: [number, number, number];
  quaternion?: [number, number, number, number];
}

export interface ProjectStoreState {
  // Project metadata & persistence
  name: string;
  fileName: string | null;
  fileHandle: FileSystemFileHandle | null;
  isDirty: boolean;
  lastStorageError: string | null;

  // Settings & workspace state
  settings: ProjectSettings;
  cutScript: string;
  mode: AppMode;
  activeCursorLine: number;
  cutPreviewExploded: boolean;

  // Derived Cut DSL evaluation & orphan-part cache
  evaluation: EvaluationResult;
  partCache: Map<string, ConvexPart>;

  // Assembly state
  instances: PartInstance[];
  selectedInstanceId: string | null;
  activeTool: AssemblyTool | null;
  assemblyExploded: boolean;
  facePickA: FacePick | null;
  facePickB: FacePick | null;
  edgePickA: EdgePick | null;
  lastParallelPair: ParallelFlipContext | null;
  mateFeedback: MateFeedbackToast | null;

  // Scoped Assembly undo/redo history
  past: PartInstance[][];
  future: PartInstance[][];

  // Derived lookup helpers
  isPartOrphaned: (partId: string) => boolean;
  getResolvedPart: (partId: string) => ConvexPart | undefined;

  // Project & Cut Editor actions
  setCutScript: (script: string) => void;
  setProjectName: (name: string) => void;
  setKerf: (kerf: number) => void;
  setGridSnap: (patch: Partial<GridSnapSettings>) => void;
  setAngleSnap: (patch: Partial<AngleSnapSettings>) => void;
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
  deleteSelectedInstance: () => void;
  dropSelectedToFloor: () => void;
  autoMateSelectedInstance: () => AutoMateResult | null;

  // Tool & face-alignment actions
  setActiveTool: (tool: AssemblyTool | null) => void;
  toggleTool: (tool: AssemblyTool) => void;
  setAssemblyExploded: (exploded: boolean) => void;
  toggleAssemblyExploded: () => void;
  cancelActiveCommand: (deselectInstance?: boolean) => void;
  pickFace: (instanceId: string, faceId: string) => void;
  pickEdge: (instanceId: string, edgeId: string) => void;
  clearFacePicks: () => void;
  applyFaceAlignment: (action: AlignmentAction) => boolean;
  flipLastParallel: () => boolean;
  clearLastParallelPair: () => void;
  clearMateFeedback: () => void;

  // Scoped Assembly undo/redo
  pushAssemblySnapshot: () => void;
  undoAssembly: () => void;
  redoAssembly: () => void;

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
}

const MAX_UNDO_HISTORY = 100;
const DEFAULT_PROJECT_NAME = 'Sawhorse';
const DEFAULT_FILE_NAME = `sawhorse${PROJECT_FILE_EXTENSION}`;
const NEW_PROJECT_DSL = `# New project\nstock 2x4 8'\n`;

export function createDefaultSettings(): ProjectSettings {
  return {
    units: 'imperial',
    kerf: DEFAULT_KERF,
    gridSnap: { enabled: true, step: 0.125 },
    angleSnap: { enabled: true, stepDeg: 15 },
  };
}

function cloneInstance(inst: PartInstance): PartInstance {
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
  };
}

function cloneInstances(instances: PartInstance[]): PartInstance[] {
  return instances.map(cloneInstance);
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

function quatTuple(q: Quaternion): [number, number, number, number] {
  const n = q.clone().normalize();
  return [
    n.x === 0 ? 0 : n.x,
    n.y === 0 ? 0 : n.y,
    n.z === 0 ? 0 : n.z,
    n.w === 0 ? 0 : n.w,
  ];
}

function computeWorldBounds(
  instance: PartInstance,
  part: ConvexPart,
): { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number } {
  const q = new Quaternion(
    instance.quaternion[0],
    instance.quaternion[1],
    instance.quaternion[2],
    instance.quaternion[3],
  ).normalize();
  const pos = new Vector3(
    instance.position[0],
    instance.position[1],
    instance.position[2],
  );
  const v = new Vector3();
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const face of part.faces) {
    for (const vertex of face.vertices) {
      v.set(vertex.x, vertex.y, vertex.z).applyQuaternion(q).add(pos);
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
      if (v.z < minZ) minZ = v.z;
      if (v.z > maxZ) maxZ = v.z;
    }
  }

  return { minX, maxX, minY, maxY, minZ, maxZ };
}

/**
 * Builds a clean, realistic pre-assembled Sawhorse resting on the workshop floor (`Y = 0`):
 * - 1 × `top_beam` (standing on edge, 36" long along X)
 * - 4 × `leg` (splayed 15° outward in ±Z with 15° mitered feet sitting flat on `Y = 0`)
 * - 2 × `brace` (horizontal cross-braces spanning between front & back leg pairs)
 * - 2 × `gusset` (triangular end gussets under the top beam)
 */
export function createDefaultSawhorseInstances(
  parts: Map<string, ConvexPart>,
): PartInstance[] {
  const topBeamPart = parts.get('top_beam');
  const legPart = parts.get('leg');
  const bracePart = parts.get('brace');
  const gussetPart = parts.get('gusset');

  if (!topBeamPart || !legPart) {
    return [];
  }

  const instances: PartInstance[] = [];
  const deg = Math.PI / 180;

  // Leg rotation:
  // 1) Rz(+90°): local +X (grain) -> +Y, local +Y (1.5" thickness) -> -X, local +Z (3.5" width) -> +Z.
  // 2) Rx(+15°): tilts grain toward +Z as it rises and rotates the 15° miter end-cut normal
  //    (cos 15°, 0, -sin 15°) to exact world (0, +1, 0) so the mitered foot sits flat on Y = 0!
  const qRz90 = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 90 * deg);
  const qRx15 = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 15 * deg);
  const qRy180 = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 180 * deg);

  const qLegNegZ = qRx15.clone().multiply(qRz90).normalize();
  const qLegPosZ = qRy180.clone().multiply(qLegNegZ).normalize();

  // Compute exact floor-resting height and top-face Z extent of the rotated leg
  const probeLeg = dropInstanceToFloor(
    {
      id: 'probe',
      label: 'probe',
      partId: 'leg',
      position: [0, 0, 0],
      quaternion: quatTuple(qLegNegZ),
    },
    legPart,
  );
  const probeBounds = computeWorldBounds(probeLeg, legPart);
  const legHeight = probeBounds.maxY;

  // Top beam stands on edge (3.5" tall along Y, 1.5" wide along Z, 36" long along X)
  const qTopBeam = new Quaternion().setFromAxisAngle(
    new Vector3(1, 0, 0),
    90 * deg,
  );
  const beamThickness = topBeamPart.dimensions.thickness; // 1.5" (becomes Z width)
  const beamWidth = topBeamPart.dimensions.width; // 3.5" (becomes Y height)
  const beamCenterY = Math.max(beamWidth / 2, legHeight - beamWidth / 2);

  instances.push({
    id: 'sawhorse-top-beam-1',
    label: 'top_beam #1',
    partId: 'top_beam',
    position: [0, beamCenterY, 0],
    quaternion: quatTuple(qTopBeam),
  });

  // Compute leg center Z so the top inner edge of each leg meets the side face of top_beam
  // at Z = ±(beamThickness / 2).
  // For probeLeg centered at Z = 0, its maxZ vertex sits near the top inner corner.
  const legCenterZOffset = probeBounds.maxZ + beamThickness / 2;
  const legXOffset = Math.max(
    6,
    topBeamPart.dimensions.length / 2 - legPart.dimensions.thickness * 2.5,
  ); // 14.25" for a 36" beam

  const legConfigs: Array<{
    id: string;
    label: string;
    x: number;
    z: number;
    q: Quaternion;
  }> = [
    {
      id: 'sawhorse-leg-1',
      label: 'leg #1',
      x: -legXOffset,
      z: -legCenterZOffset,
      q: qLegNegZ,
    },
    {
      id: 'sawhorse-leg-2',
      label: 'leg #2',
      x: -legXOffset,
      z: legCenterZOffset,
      q: qLegPosZ,
    },
    {
      id: 'sawhorse-leg-3',
      label: 'leg #3',
      x: legXOffset,
      z: -legCenterZOffset,
      q: qLegNegZ,
    },
    {
      id: 'sawhorse-leg-4',
      label: 'leg #4',
      x: legXOffset,
      z: legCenterZOffset,
      q: qLegPosZ,
    },
  ];

  for (const cfg of legConfigs) {
    const legInst = dropInstanceToFloor(
      {
        id: cfg.id,
        label: cfg.label,
        partId: 'leg',
        position: [cfg.x, 0, cfg.z],
        quaternion: quatTuple(cfg.q),
      },
      legPart,
    );
    instances.push(legInst);
  }

  // Horizontal braces spanning between front and back legs at each end
  if (bracePart) {
    // Rotate brace so 14" length runs along Z, 3.5" width runs along Y (vertical), 1.5" thickness along X
    const qBrace = new Quaternion()
      .setFromAxisAngle(new Vector3(0, 1, 0), 90 * deg)
      .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 90 * deg))
      .normalize();
    const braceY = Math.max(bracePart.dimensions.width / 2, legHeight * 0.36);
    const braceX = legXOffset - legPart.dimensions.thickness;

    instances.push(
      {
        id: 'sawhorse-brace-1',
        label: 'brace #1',
        partId: 'brace',
        position: [-braceX, braceY, 0],
        quaternion: quatTuple(qBrace),
      },
      {
        id: 'sawhorse-brace-2',
        label: 'brace #2',
        partId: 'brace',
        position: [braceX, braceY, 0],
        quaternion: quatTuple(qBrace),
      },
    );
  }

  // Triangular 1x6 gussets mounted on the outer face of each leg pair beneath the beam
  if (gussetPart) {
    // Local gusset: 10" base along X, 0.75" thickness along Y, 5" height along Z.
    // Rotate Ry(90°) * Rx(-90°): local X -> -Z (base along Z), local Y -> -X (thickness along X), local Z -> +Y (apex up).
    const qGusset = new Quaternion()
      .setFromAxisAngle(new Vector3(0, 1, 0), 90 * deg)
      .multiply(
        new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -90 * deg),
      )
      .normalize();

    const probeGussetBounds = computeWorldBounds(
      {
        id: 'probe-gusset',
        label: 'probe-gusset',
        partId: 'gusset',
        position: [0, 0, 0],
        quaternion: quatTuple(qGusset),
      },
      gussetPart,
    );
    const beamBottomY = beamCenterY - beamWidth / 2;
    const gussetX =
      legXOffset +
      probeBounds.maxX -
      probeGussetBounds.minX;
    const gussetY = Math.max(
      -probeGussetBounds.minY,
      beamBottomY - probeGussetBounds.maxY,
    );

    instances.push(
      {
        id: 'sawhorse-gusset-1',
        label: 'gusset #1',
        partId: 'gusset',
        position: [-gussetX, gussetY, 0],
        quaternion: quatTuple(qGusset),
      },
      {
        id: 'sawhorse-gusset-2',
        label: 'gusset #2',
        partId: 'gusset',
        position: [gussetX, gussetY, 0],
        quaternion: quatTuple(qGusset),
      },
    );
  }

  return instances;
}

function buildInitialState() {
  const settings = createDefaultSettings();
  const evaluation = evaluateCutScript(SAWHORSE_DSL, { kerf: settings.kerf });
  const instances = createDefaultSawhorseInstances(evaluation.parts);
  const partCache = mergePartCache(new Map(), evaluation.parts, instances);

  return {
    name: DEFAULT_PROJECT_NAME,
    fileName: DEFAULT_FILE_NAME as string | null,
    fileHandle: null as FileSystemFileHandle | null,
    isDirty: false,
    lastStorageError: null as string | null,
    settings,
    cutScript: SAWHORSE_DSL,
    mode: 'cut-editor' as AppMode,
    activeCursorLine: 1,
    cutPreviewExploded: true,
    evaluation,
    partCache,
    instances,
    selectedInstanceId: null as string | null,
    activeTool: null as AssemblyTool | null,
    assemblyExploded: false,
    facePickA: null as FacePick | null,
    facePickB: null as FacePick | null,
    edgePickA: null as EdgePick | null,
    lastParallelPair: null as ParallelFlipContext | null,
    mateFeedback: null as MateFeedbackToast | null,
    past: [] as PartInstance[][],
    future: [] as PartInstance[][],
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
  past: PartInstance[][],
  snapshot: PartInstance[],
): PartInstance[][] {
  const next = [...past, cloneInstances(snapshot)];
  if (next.length > MAX_UNDO_HISTORY) {
    return next.slice(next.length - MAX_UNDO_HISTORY);
  }
  return next;
}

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

  setCutScript: (script: string) => {
    set((state) => {
      const evaluation = evaluateCutScript(script, {
        kerf: state.settings.kerf,
      });
      const partCache = mergePartCache(
        state.partCache,
        evaluation.parts,
        state.instances,
      );
      return {
        cutScript: script,
        evaluation,
        partCache,
        isDirty: true,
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
      isDirty: true,
    }));
  },

  setKerf: (kerf: number) => {
    if (!Number.isFinite(kerf) || kerf <= 0) return;
    set((state) => {
      const nextSettings: ProjectSettings = {
        ...state.settings,
        kerf,
      };
      const evaluation = evaluateCutScript(state.cutScript, { kerf });
      const partCache = mergePartCache(
        state.partCache,
        evaluation.parts,
        state.instances,
      );
      return {
        settings: nextSettings,
        evaluation,
        partCache,
        isDirty: true,
      };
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
        isDirty: true,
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
        isDirty: true,
      };
    });
  },

  setMode: (mode: AppMode) => {
    set({ mode });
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
      past: pushPast(state.past, state.instances),
      future: [],
    }));
  },

  undoAssembly: () => {
    set((state) => {
      if (state.past.length === 0) return state;
      const previous = state.past[state.past.length - 1];
      const nextPast = state.past.slice(0, -1);
      const nextFuture = [...state.future, cloneInstances(state.instances)];
      const restored = cloneInstances(previous);
      const ids = new Set(restored.map((i) => i.id));

      return {
        instances: restored,
        past: nextPast,
        future: nextFuture,
        selectedInstanceId:
          state.selectedInstanceId && ids.has(state.selectedInstanceId)
            ? state.selectedInstanceId
            : null,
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
        isDirty: true,
      };
    });
  },

  redoAssembly: () => {
    set((state) => {
      if (state.future.length === 0) return state;
      const next = state.future[state.future.length - 1];
      const nextFuture = state.future.slice(0, -1);
      const nextPast = pushPast(state.past, state.instances);
      const restored = cloneInstances(next);
      const ids = new Set(restored.map((i) => i.id));

      return {
        instances: restored,
        past: nextPast,
        future: nextFuture,
        selectedInstanceId:
          state.selectedInstanceId && ids.has(state.selectedInstanceId)
            ? state.selectedInstanceId
            : null,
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
        isDirty: true,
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

    set((curr) => ({
      past: pushPast(curr.past, curr.instances),
      future: [],
      instances: [...curr.instances, floorInstance],
      selectedInstanceId: floorInstance.id,
      isDirty: true,
    }));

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

      return {
        instances: nextInstances,
        ...(recordHistory
          ? {
              past: pushPast(state.past, state.instances),
              future: [],
            }
          : {}),
        isDirty: true,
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
    };

    set((curr) => ({
      past: pushPast(curr.past, curr.instances),
      future: [],
      instances: [...curr.instances, duplicated],
      selectedInstanceId: duplicated.id,
      isDirty: true,
    }));

    return duplicated;
  },

  deleteSelectedInstance: () => {
    set((state) => {
      if (!state.selectedInstanceId) return state;
      const targetId = state.selectedInstanceId;
      if (!state.instances.some((inst) => inst.id === targetId)) return state;

      const nextInstances = state.instances.filter(
        (inst) => inst.id !== targetId,
      );
      const partCache = mergePartCache(
        state.partCache,
        state.evaluation.parts,
        nextInstances,
      );

      return {
        past: pushPast(state.past, state.instances),
        future: [],
        instances: nextInstances,
        partCache,
        selectedInstanceId: null,
        facePickA:
          state.facePickA?.instanceId === targetId ? null : state.facePickA,
        facePickB:
          state.facePickB?.instanceId === targetId ? null : state.facePickB,
        edgePickA:
          state.edgePickA?.instanceId === targetId ? null : state.edgePickA,
        isDirty: true,
      };
    });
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

      return {
        past: pushPast(state.past, state.instances),
        future: [],
        instances: nextInstances,
        isDirty: true,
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

        return {
          past: pushPast(curr.past, curr.instances),
          future: [],
          instances: nextInstances,
          selectedInstanceId: result.instance.id,
          isDirty: true,
        };
      });
    }

    return result;
  },

  setActiveTool: (tool: AssemblyTool | null) => {
    set((state) => {
      if (tool === state.activeTool) {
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
        facePickA: null,
        facePickB: null,
        edgePickA: null,
        lastParallelPair: null,
        mateFeedback: null,
      };
    });
  },

  toggleTool: (tool: AssemblyTool) => {
    set((state) => {
      if (state.activeTool === tool) {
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
          facePickA: null,
          facePickB: null,
          edgePickA: null,
          lastParallelPair: null,
          mateFeedback: null,
        };
      }
      return {
        activeTool: tool,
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
      facePickA: null,
      facePickB: null,
      edgePickA: null,
      lastParallelPair: null,
      mateFeedback: null,
      selectedInstanceId: deselectInstance ? null : state.selectedInstanceId,
    }));
  },

  pickFace: (instanceId: string, faceId: string) => {
    set((state) => {
      const tool = state.activeTool;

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
        const target = state.instances.find((inst) => inst.id === instanceId);
        if (movingIdx === -1 || !target) {
          return {
            activeTool: null,
            facePickA: null,
            facePickB: null,
            edgePickA: null,
          };
        }

        const moving = state.instances[movingIdx];
        const movingPart =
          state.evaluation.parts.get(moving.partId) ??
          state.partCache.get(moving.partId);
        const targetPart =
          state.evaluation.parts.get(target.partId) ??
          state.partCache.get(target.partId);

        const faceA = findPartFace(movingPart, state.facePickA.faceId);
        const faceB = findPartFace(targetPart, faceId);
        if (!faceA || !faceB) {
          return {
            activeTool: null,
            facePickA: null,
            facePickB: null,
            edgePickA: null,
          };
        }

        let aligned: PartInstance;
        if (tool === 'parallel') {
          aligned = alignFacesParallel(moving, faceA, target, faceB, 'opposing');
        } else if (tool === 'mate') {
          aligned = mateFaces(moving, faceA, target, faceB);
        } else {
          aligned = flushFaces(moving, faceA, target, faceB);
        }

        const nextInstances = state.instances.slice();
        nextInstances[movingIdx] = aligned;

        return {
          past: pushPast(state.past, state.instances),
          future: [],
          instances: nextInstances,
          selectedInstanceId: aligned.id,
          activeTool: null,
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
          isDirty: true,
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
      const target = state.instances.find((inst) => inst.id === instanceId);
      if (movingIdx === -1 || !target) {
        return {
          activeTool: null,
          facePickA: null,
          facePickB: null,
          edgePickA: null,
        };
      }

      const moving = state.instances[movingIdx];
      const movingPart =
        state.evaluation.parts.get(moving.partId) ??
        state.partCache.get(moving.partId);
      const targetPart =
        state.evaluation.parts.get(target.partId) ??
        state.partCache.get(target.partId);

      const edgeA = findPartEdge(movingPart, state.edgePickA.edgeId);
      const edgeB = findPartEdge(targetPart, edgeId);
      if (!edgeA || !edgeB) {
        return {
          activeTool: null,
          facePickA: null,
          facePickB: null,
          edgePickA: null,
        };
      }

      const result = mateEdges(moving, edgeA, target, edgeB);
      const nextInstances = state.instances.slice();
      nextInstances[movingIdx] = result.instance;

      return {
        past: pushPast(state.past, state.instances),
        future: [],
        instances: nextInstances,
        selectedInstanceId: result.instance.id,
        activeTool: null,
        facePickA: null,
        facePickB: null,
        edgePickA: null,
        lastParallelPair: null,
        mateFeedback: result.parallel
          ? null
          : {
              message:
                "Edges aren't parallel — snapped closest points without rotating",
              id: (state.mateFeedback?.id ?? 0) + 1,
            },
        isDirty: true,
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

    const flipped = flipParallelFace(moving, faceA, target, faceB);

    set((curr) => {
      const idx = curr.instances.findIndex((inst) => inst.id === moving.id);
      if (idx === -1) return curr;
      const nextInstances = curr.instances.slice();
      nextInstances[idx] = flipped;
      return {
        past: pushPast(curr.past, curr.instances),
        future: [],
        instances: nextInstances,
        selectedInstanceId: flipped.id,
        lastParallelPair: curr.lastParallelPair
          ? {
              ...curr.lastParallelPair,
              id: curr.lastParallelPair.id + 1,
            }
          : null,
        isDirty: true,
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

    let aligned: PartInstance;
    switch (action) {
      case 'parallel':
        aligned = alignFacesParallel(moving, faceA, target, faceB, 'opposing');
        break;
      case 'flip':
        aligned = flipParallelFace(moving, faceA, target, faceB);
        break;
      case 'mate':
        aligned = mateFaces(moving, faceA, target, faceB);
        break;
      case 'flush':
        aligned = flushFaces(moving, faceA, target, faceB);
        break;
    }

    set((curr) => {
      const idx = curr.instances.findIndex((inst) => inst.id === moving.id);
      if (idx === -1) return curr;
      const nextInstances = curr.instances.slice();
      nextInstances[idx] = aligned;

      return {
        past: pushPast(curr.past, curr.instances),
        future: [],
        instances: nextInstances,
        selectedInstanceId: aligned.id,
        isDirty: true,
      };
    });

    return true;
  },

  getProjectFile: (): ProjectFile => {
    const state = get();
    return {
      schemaVersion: PROJECT_SCHEMA_VERSION,
      name: state.name,
      settings: {
        units: state.settings.units,
        kerf: state.settings.kerf,
        gridSnap: { ...state.settings.gridSnap },
        angleSnap: { ...state.settings.angleSnap },
      },
      cutScript: state.cutScript,
      assembly: {
        instances: cloneInstances(state.instances),
      },
    };
  },

  loadProjectFile: (
    project: ProjectFile,
    fileName: string,
    handle: FileSystemFileHandle | null,
  ) => {
    const evaluation = evaluateCutScript(project.cutScript, {
      kerf: project.settings.kerf,
    });
    const loadedInstances = cloneInstances(project.assembly.instances);
    const partCache = mergePartCache(new Map(), evaluation.parts, loadedInstances);

    set({
      name: project.name,
      fileName,
      fileHandle: handle,
      isDirty: false,
      lastStorageError: null,
      settings: {
        units: project.settings.units,
        kerf: project.settings.kerf,
        gridSnap: { ...project.settings.gridSnap },
        angleSnap: { ...project.settings.angleSnap },
      },
      cutScript: project.cutScript,
      activeCursorLine: 1,
      evaluation,
      partCache,
      instances: loadedInstances,
      selectedInstanceId: null,
      activeTool: null,
      assemblyExploded: false,
      facePickA: null,
      facePickB: null,
      edgePickA: null,
      lastParallelPair: null,
      mateFeedback: null,
      past: [],
      future: [],
    });
  },

  openProject: async () => {
    try {
      const result = await openProjectFromDisk();
      if (!result) return false;
      get().loadProjectFile(result.project, result.fileName, result.handle);
      return true;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to open project file.';
      set({ lastStorageError: message });
      return false;
    }
  },

  saveProject: async (forceSaveAs = false) => {
    try {
      const state = get();
      const project = state.getProjectFile();
      const result = await saveProjectToDisk(
        project,
        state.fileHandle,
        forceSaveAs,
      );
      if (!result) return false;
      set({
        fileName: result.fileName,
        fileHandle: result.handle,
        isDirty: false,
        lastStorageError: null,
      });
      return true;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to save project file.';
      set({ lastStorageError: message });
      return false;
    }
  },

  newProject: () => {
    const settings = createDefaultSettings();
    const evaluation = evaluateCutScript(NEW_PROJECT_DSL, {
      kerf: settings.kerf,
    });
    set({
      name: 'Untitled',
      fileName: null,
      fileHandle: null,
      isDirty: false,
      lastStorageError: null,
      settings,
      cutScript: NEW_PROJECT_DSL,
      mode: 'cut-editor',
      activeCursorLine: 1,
      cutPreviewExploded: true,
      evaluation,
      partCache: new Map<string, ConvexPart>(),
      instances: [],
      selectedInstanceId: null,
      activeTool: null,
      assemblyExploded: false,
      facePickA: null,
      facePickB: null,
      edgePickA: null,
      lastParallelPair: null,
      mateFeedback: null,
      past: [],
      future: [],
    });
  },

  resetProject: () => {
    set(buildInitialState());
  },
}));
