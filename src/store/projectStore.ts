import { create } from 'zustand';
import {
  createDefaultProjectSettings,
  createDefaultSawhorseInstances,
  DEFAULT_FILE_NAME,
  DEFAULT_PROJECT_NAME,
  DEFAULT_SAWHORSE_DSL,
} from '../defaults/defaultProject';
import { evaluateCutScript } from '../dsl/evaluator';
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
  mateEdges,
  mateFaces,
  type AutoMateResult,
} from '../geometry/alignment';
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
  hydrateFromAutosave: () => Promise<void>;
  reconnectLastFile: () => Promise<boolean>;
  dismissPendingReconnect: () => void;
  flushBrowserAutosave: () => boolean;
  flushDiskAutosave: () => Promise<boolean>;
}

const MAX_UNDO_HISTORY = 100;
const NEW_PROJECT_DSL = `# New project\nstock 2x4 8'\n`;

export function createDefaultSettings(): ProjectSettings {
  return createDefaultProjectSettings();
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

function buildInitialState() {
  const settings = createDefaultSettings();
  const evaluation = evaluateCutScript(DEFAULT_SAWHORSE_DSL, {
    kerf: settings.kerf,
  });
  const instances = createDefaultSawhorseInstances(evaluation.parts);
  const partCache = mergePartCache(new Map(), evaluation.parts, instances);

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
    cutScript: DEFAULT_SAWHORSE_DSL,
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
) {
  const evaluation = evaluateCutScript(project.cutScript, {
    kerf: project.settings.kerf,
  });
  const loadedInstances = cloneInstances(project.assembly.instances);
  const partCache = mergePartCache(new Map(), evaluation.parts, loadedInstances);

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
    },
    cutScript: project.cutScript,
    activeCursorLine: 1,
    evaluation,
    partCache,
    instances: loadedInstances,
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
        ...markDirty(state),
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
        ...markDirty(state),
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

    set((curr) => ({
      past: pushPast(curr.past, curr.instances),
      future: [],
      instances: [...curr.instances, floorInstance],
      selectedInstanceId: floorInstance.id,
      ...markDirty(curr),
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
      ...markDirty(curr),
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
        ...markDirty(state),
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

        return {
          past: pushPast(curr.past, curr.instances),
          future: [],
          instances: nextInstances,
          selectedInstanceId: result.instance.id,
          ...markDirty(curr),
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
        ...markDirty(curr),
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
    sessionGeneration += 1;
    set(
      buildLoadedProjectPatch(project, fileName, handle, {
        isDirty: false,
        autosaveStatus: 'saved',
        pendingReconnect: null,
        hasPersistedSession: true,
      }),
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
      autosaveStatus: 'idle',
      pendingReconnect: null,
      hasPersistedSession: true,
      editRevision: 0,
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
        buildLoadedProjectPatch(snapshot.project, snapshot.fileName, null, {
          isDirty: snapshot.hasUnsavedDiskChanges,
          autosaveStatus: snapshot.hasUnsavedDiskChanges ? 'idle' : 'saved',
          pendingReconnect: null,
          hasPersistedSession: true,
        }),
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
        buildLoadedProjectPatch(project, fileName, handle, {
          isDirty: false,
          autosaveStatus: 'saved',
          pendingReconnect: null,
          hasPersistedSession: true,
        }),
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
