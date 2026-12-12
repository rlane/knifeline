import { Quaternion, Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createFaceSignature,
  generateAssemblyConstraintId,
} from '../assembly/constraints';
import { optimizeCutList } from '../cutlist/optimizer';
import {
  analyzeExportTarget,
  hitTestDrawingExportTarget,
} from '../drawing/exportToCutDsl';
import { createEmptyDrawing, createParametricRectangle } from '../drawing/geometry';
import { solveDrawing } from '../drawing/solver';
import { DEFAULT_SHOP_PREFERENCES } from '../dsl/cutLint';
import { extractPartEdges, getWorldEdgeFrame, getWorldFaceFrame } from '../geometry/alignment';
import { computeAssemblyInterferences } from '../geometry/interference';
import {
  AUTOSAVE_HANDLE_STORE,
  AUTOSAVE_LAST_HANDLE_KEY,
  AUTOSAVE_STORAGE_KEY,
  loadAutosaveSnapshot,
  saveAutosaveSnapshot,
  saveLastFileHandle,
  type FileHandlePermissionMode,
  type FileHandlePermissionState,
} from '../storage/autosave';
import { serializeProject } from '../storage/fileSystem';
import type { ConvexPart, PartInstance, ProjectFile } from '../types';
import {
  createDefaultSawhorseInstances,
  DEFAULT_SPAWN_CLEARANCE,
  findClearFloorSpawnPosition,
  SHOP_PREFERENCES_STORAGE_KEY,
  useProjectStore,
} from './projectStore';

function getWorldBounds(instance: PartInstance, part: ConvexPart) {
  const q = new Quaternion(...instance.quaternion).normalize();
  const pos = new Vector3(...instance.position);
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

function getWorldMinY(instance: PartInstance, part: ConvexPart): number {
  return getWorldBounds(instance, part).minY;
}

function getHorizontalAabbClearance(
  a: PartInstance,
  partA: ConvexPart,
  b: PartInstance,
  partB: ConvexPart,
): number {
  const ba = getWorldBounds(a, partA);
  const bb = getWorldBounds(b, partB);
  const gapX = Math.max(0, ba.minX - bb.maxX, bb.minX - ba.maxX);
  const gapZ = Math.max(0, ba.minZ - bb.maxZ, bb.minZ - ba.maxZ);
  return Math.hypot(gapX, gapZ);
}

describe('projectStore', () => {
  beforeEach(() => {
    useProjectStore.getState().resetProject();
  });

  it('initializes with evaluated stackable I-beam Sawhorse DSL and a floor-resting default Sawhorse assembly', () => {
    const state = useProjectStore.getState();

    expect(state.name).toBe('Sawhorse');
    expect(state.fileName).toBe('sawhorse.knifeline.json');
    expect(state.isDirty).toBe(false);
    expect(state.activeTool).toBeNull();
    expect(state.settings.kerf).toBe(0.125);
    expect(state.evaluation.diagnostics).toHaveLength(0);
    expect(Array.from(state.evaluation.parts.keys()).sort()).toEqual([
      'crossmember',
      'gusset',
      'leg',
    ]);

    // 3 crossmembers + 4 unified legs + 4 symmetric gussets = 11 instances
    expect(state.instances).toHaveLength(11);
    const counts = new Map<string, number>();
    for (const inst of state.instances) {
      counts.set(inst.partId, (counts.get(inst.partId) ?? 0) + 1);
    }
    expect(counts.get('crossmember')).toBe(3);
    expect(counts.get('leg')).toBe(4);
    expect(counts.get('gusset')).toBe(4);

    // Every leg rests cleanly on the floor Y = 0 and all other parts are > 0
    for (const inst of state.instances) {
      const part = state.evaluation.parts.get(inst.partId)!;
      const minY = getWorldMinY(inst, part);
      if (inst.partId === 'leg') {
        expect(minY).toBeCloseTo(0, 5);
      } else {
        expect(minY).toBeGreaterThan(0);
      }
    }

    // Default Sawhorse assembly starts with ZERO 3D geometric interferences
    const interferences = computeAssemblyInterferences(
      state.evaluation.parts,
      state.instances,
    );
    expect(interferences).toEqual([]);

    // Cut list optimizes cleanly to 3 × 2x4 @ 8'-0"
    const cutList = optimizeCutList(
      state.evaluation.parts,
      state.instances,
      state.settings.kerf,
    );
    expect(cutList.bom).toEqual([
      {
        stockLabel: '2x4',
        boardLength: 96,
        boardLengthLabel: "8'-0\"",
        quantity: 3,
      },
    ]);

    // Helper creates the same deterministic count directly
    const built = createDefaultSawhorseInstances(state.evaluation.parts);
    expect(built).toHaveLength(11);
  });

  it('preserves orphaned assembly instances and cached geometry during transient DSL typos', () => {
    const store = useProjectStore.getState();
    const originalLeg = store.evaluation.parts.get('leg');
    expect(originalLeg).toBeDefined();
    expect(store.isPartOrphaned('leg')).toBe(false);

    // Introduce a DSL edit that drops `leg`
    store.setCutScript(`stock 2x4 8'\ncrosscut 32" as crossmember\n`);

    const afterTypo = useProjectStore.getState();
    expect(afterTypo.isDirty).toBe(true);
    expect(afterTypo.evaluation.parts.has('leg')).toBe(false);
    expect(afterTypo.isPartOrphaned('leg')).toBe(true);
    // All 4 leg instances remain untouched
    expect(
      afterTypo.instances.filter((inst) => inst.partId === 'leg'),
    ).toHaveLength(4);
    // Last-valid geometry is still cached and resolvable
    const cachedLeg = afterTypo.getResolvedPart('leg');
    expect(cachedLeg).toBeDefined();
    expect(cachedLeg?.dimensions.length).toBeCloseTo(29.9073, 3);

    // Fix the DSL — leg recovers and is no longer orphaned
    afterTypo.setCutScript(
      `stock 2x4 8'\ncrosscut 30" bevel 15 as leg\ncrosscut 32" as crossmember\n`,
    );
    const recovered = useProjectStore.getState();
    expect(recovered.isPartOrphaned('leg')).toBe(false);
    expect(recovered.getResolvedPart('leg')?.dimensions.length).toBeCloseTo(
      30,
      4,
    );
  });

  it('spawns new instances resting on Y = 0 and supports duplicate, drop-to-floor, delete, and scoped undo/redo', () => {
    const store = useProjectStore.getState();
    const initialCount = store.instances.length;

    // Spawn a new crossmember onto clear open floor
    const spawned = store.spawnInstance('crossmember', [40, 25, 30]);
    expect(spawned).not.toBeNull();
    const crossmemberPart = useProjectStore
      .getState()
      .evaluation.parts.get('crossmember')!;
    expect(getWorldMinY(spawned!, crossmemberPart)).toBeCloseTo(0, 5);
    expect(spawned!.position[0]).toBe(40);
    expect(spawned!.position[2]).toBe(30);
    expect(useProjectStore.getState().instances).toHaveLength(initialCount + 1);
    expect(useProjectStore.getState().selectedInstanceId).toBe(spawned!.id);

    // Move upward then Drop to Floor
    useProjectStore.getState().updateInstanceTransform(spawned!.id, {
      position: [40, 18, 30],
    });
    expect(
      useProjectStore
        .getState()
        .instances.find((i) => i.id === spawned!.id)!.position[1],
    ).toBe(18);

    useProjectStore.getState().dropSelectedToFloor();
    const dropped = useProjectStore
      .getState()
      .instances.find((i) => i.id === spawned!.id)!;
    expect(getWorldMinY(dropped, crossmemberPart)).toBeCloseTo(0, 5);

    // Duplicate
    const dup = useProjectStore.getState().duplicateSelectedInstance();
    expect(dup).not.toBeNull();
    expect(useProjectStore.getState().instances).toHaveLength(initialCount + 2);

    // Delete duplicated instance
    useProjectStore.getState().deleteSelectedInstance();
    expect(useProjectStore.getState().instances).toHaveLength(initialCount + 1);
    expect(useProjectStore.getState().selectedInstanceId).toBeNull();

    // Undo delete -> duplicated instance returns
    useProjectStore.getState().undoAssembly();
    expect(useProjectStore.getState().instances).toHaveLength(initialCount + 2);

    // Redo delete -> removed again
    useProjectStore.getState().redoAssembly();
    expect(useProjectStore.getState().instances).toHaveLength(initialCount + 1);
  });

  it('auto-applies Mate / Flush / Parallel on 2nd face click, immediately deselects command & faces, and supports Flip 180° + undo', () => {
    const store = useProjectStore.getState();
    const part = store.evaluation.parts.get('crossmember')!;
    const a = store.spawnInstance('crossmember', [0, 0, 0])!;
    const b = store.spawnInstance('crossmember', [45, 4, 3])!;

    const plusXFace = part.faces.find((f) => f.normal.x > 0.9)!;
    const minusXFace = part.faces.find((f) => f.normal.x < -0.9)!;
    expect(plusXFace).toBeDefined();
    expect(minusXFace).toBeDefined();

    // Command-first Mate: 1st face sets facePickA, 2nd face immediately applies & clears command + faces
    store.setActiveTool('mate');
    store.pickFace(a.id, plusXFace.id);
    expect(useProjectStore.getState().facePickA).toEqual({
      instanceId: a.id,
      faceId: plusXFace.id,
    });
    expect(useProjectStore.getState().activeTool).toBe('mate');

    const pastBeforeMate = useProjectStore.getState().past.length;
    useProjectStore.getState().pickFace(b.id, minusXFace.id);

    const afterMate = useProjectStore.getState();
    expect(afterMate.activeTool).toBeNull();
    expect(afterMate.facePickA).toBeNull();
    expect(afterMate.facePickB).toBeNull();
    expect(afterMate.past.length).toBe(pastBeforeMate + 1);
    expect(afterMate.selectedInstanceId).toBe(a.id);

    const matedA = afterMate.instances.find((i) => i.id === a.id)!;
    const targetB = afterMate.instances.find((i) => i.id === b.id)!;
    const frameA = getWorldFaceFrame(plusXFace, matedA);
    const frameB = getWorldFaceFrame(minusXFace, targetB);

    // Opposing normals & zero signed plane distance
    const dot =
      frameA.normal.x * frameB.normal.x +
      frameA.normal.y * frameB.normal.y +
      frameA.normal.z * frameB.normal.z;
    expect(dot).toBeLessThan(-1 + 1e-5);
    const planeDist =
      (frameA.centroid.x - frameB.centroid.x) * frameB.normal.x +
      (frameA.centroid.y - frameB.centroid.y) * frameB.normal.y +
      (frameA.centroid.z - frameB.centroid.z) * frameB.normal.z;
    expect(planeDist).toBeCloseTo(0, 5);

    // Command-first Flush: 2nd face immediately applies co-directional (+nB) on same plane & deselects
    useProjectStore.getState().setActiveTool('flush');
    useProjectStore.getState().pickFace(a.id, plusXFace.id);
    useProjectStore.getState().pickFace(b.id, minusXFace.id);

    const afterFlush = useProjectStore.getState();
    expect(afterFlush.activeTool).toBeNull();
    expect(afterFlush.facePickA).toBeNull();
    expect(afterFlush.facePickB).toBeNull();

    const flushedA = afterFlush.instances.find((i) => i.id === a.id)!;
    const flushedFrameA = getWorldFaceFrame(plusXFace, flushedA);
    const flushDot =
      flushedFrameA.normal.x * frameB.normal.x +
      flushedFrameA.normal.y * frameB.normal.y +
      flushedFrameA.normal.z * frameB.normal.z;
    expect(flushDot).toBeGreaterThan(1 - 1e-5);

    // Undo restores mated position
    useProjectStore.getState().undoAssembly();
    const afterUndo = useProjectStore
      .getState()
      .instances.find((i) => i.id === a.id)!;
    expect(afterUndo.position[0]).toBeCloseTo(matedA.position[0], 5);

    // Command-first Parallel auto-applies opposing, clears command, and supports non-blocking Flip 180°
    useProjectStore.getState().setActiveTool('parallel');
    useProjectStore.getState().pickFace(a.id, plusXFace.id);
    useProjectStore.getState().pickFace(b.id, minusXFace.id);
    expect(useProjectStore.getState().activeTool).toBeNull();
    expect(useProjectStore.getState().lastParallelPair).not.toBeNull();

    expect(useProjectStore.getState().flipLastParallel()).toBe(true);
    const flippedA = useProjectStore
      .getState()
      .instances.find((i) => i.id === a.id)!;
    const flippedFrameA = getWorldFaceFrame(plusXFace, flippedA);
    const flipDot =
      flippedFrameA.normal.x * frameB.normal.x +
      flippedFrameA.normal.y * frameB.normal.y +
      flippedFrameA.normal.z * frameB.normal.z;
    expect(flipDot).toBeGreaterThan(1 - 1e-5);
  });

  it('re-evaluates DSL on kerf change and round-trips ProjectFile cleanly', () => {
    const store = useProjectStore.getState();
    store.setProjectName('Workbench Frame');
    store.setKerf(0.09375); // 3/32"
    store.setGridSnap({ step: 0.25 });
    store.setAngleSnap({ stepDeg: 5 });

    const file: ProjectFile = useProjectStore.getState().getProjectFile();
    expect(file.schemaVersion).toBe(1);
    expect(file.name).toBe('Workbench Frame');
    expect(file.settings.kerf).toBeCloseTo(0.09375, 6);
    expect(file.settings.gridSnap.step).toBe(0.25);
    expect(file.settings.angleSnap.stepDeg).toBe(5);
    expect(useProjectStore.getState().fileName).toBe(
      'workbench-frame.knifeline.json',
    );

    // Load into store and verify clean non-dirty state
    useProjectStore.getState().resetProject();
    useProjectStore
      .getState()
      .loadProjectFile(file, 'workbench-frame.knifeline.json', null);

    const loaded = useProjectStore.getState();
    expect(loaded.isDirty).toBe(false);
    expect(loaded.name).toBe('Workbench Frame');
    expect(loaded.settings.kerf).toBeCloseTo(0.09375, 6);
    expect(loaded.instances).toHaveLength(file.assembly.instances.length);
  });

  it('resets cleanly to a blank Untitled project via newProject()', () => {
    const store = useProjectStore.getState();
    store.setProjectName('Custom Table');
    store.setMode('assembly');
    store.spawnInstance('crossmember', [5, 0, 5]);
    store.setActiveTool('measure');
    const firstInst = useProjectStore.getState().instances[0];
    const firstPart = useProjectStore
      .getState()
      .getResolvedPart(firstInst.partId)!;
    useProjectStore.getState().pickFace(firstInst.id, firstPart.faces[0].id);
    useProjectStore.getState().pickFace(firstInst.id, firstPart.faces[1].id);
    expect(useProjectStore.getState().isDirty).toBe(true);
    expect(useProjectStore.getState().past.length).toBeGreaterThan(0);

    useProjectStore.getState().newProject();

    const blank = useProjectStore.getState();
    expect(blank.name).toBe('Untitled');
    expect(blank.fileName).toBeNull();
    expect(blank.fileHandle).toBeNull();
    expect(blank.isDirty).toBe(false);
    expect(blank.cutScript).toBe("# New project\nstock 2x4 8'\n");
    expect(blank.mode).toBe('cut-editor');
    expect(blank.instances).toEqual([]);
    expect(blank.partCache.size).toBe(0);
    expect(blank.past).toEqual([]);
    expect(blank.future).toEqual([]);
    expect(blank.selectedInstanceId).toBeNull();
    expect(blank.activeTool).toBeNull();
    expect(blank.facePickA).toBeNull();
    expect(blank.facePickB).toBeNull();
    expect(blank.evaluation.diagnostics).toHaveLength(0);
    expect(blank.evaluation.previewParts).toHaveLength(1);
  });

  it('supports Measure lifecycle (stays active on 2nd pick, cancels on 3rd piece click) and cancelActiveCommand', () => {
    const store = useProjectStore.getState();
    const beam = store.instances.find((i) => i.partId === 'crossmember')!;
    const leg = store.instances.find((i) => i.partId === 'leg')!;
    const beamPart = store.evaluation.parts.get('crossmember')!;
    const legPart = store.evaluation.parts.get('leg')!;
    expect(beamPart.faces.length).toBeGreaterThanOrEqual(3);

    // Alignment tools still replace Face A on same-instance click instead of self-aligning
    store.setActiveTool('mate');
    store.pickFace(beam.id, beamPart.faces[0].id);
    store.pickFace(beam.id, beamPart.faces[1].id);
    expect(useProjectStore.getState().activeTool).toBe('mate');
    expect(useProjectStore.getState().facePickA).toEqual({
      instanceId: beam.id,
      faceId: beamPart.faces[1].id,
    });
    expect(useProjectStore.getState().facePickB).toBeNull();

    // Measure tool allows picking two distinct faces on the SAME instance and stays active
    useProjectStore.getState().setActiveTool('measure');
    useProjectStore.getState().pickFace(beam.id, beamPart.faces[0].id);
    // Clicking the identical face again keeps it as Face A without setting Face B
    useProjectStore.getState().pickFace(beam.id, beamPart.faces[0].id);
    expect(useProjectStore.getState().facePickB).toBeNull();

    // Picking a different face on the same instance sets Face B and stays in Measure
    useProjectStore.getState().pickFace(beam.id, beamPart.faces[1].id);
    expect(useProjectStore.getState().activeTool).toBe('measure');
    expect(useProjectStore.getState().facePickA).toEqual({
      instanceId: beam.id,
      faceId: beamPart.faces[0].id,
    });
    expect(useProjectStore.getState().facePickB).toEqual({
      instanceId: beam.id,
      faceId: beamPart.faces[1].id,
    });

    // Clicking a 3rd piece while both Measure faces are picked cancels Measure and selects that piece
    useProjectStore.getState().pickFace(leg.id, legPart.faces[0].id);
    expect(useProjectStore.getState().activeTool).toBeNull();
    expect(useProjectStore.getState().facePickA).toBeNull();
    expect(useProjectStore.getState().facePickB).toBeNull();
    expect(useProjectStore.getState().selectedInstanceId).toBe(leg.id);

    // Switching tool clears face picks, and cancelActiveCommand clears command + optional selection
    useProjectStore.getState().setActiveTool('measure');
    useProjectStore.getState().pickFace(beam.id, beamPart.faces[0].id);
    useProjectStore.getState().pickFace(leg.id, legPart.faces[0].id);
    expect(useProjectStore.getState().activeTool).toBe('measure');

    useProjectStore.getState().cancelActiveCommand(false);
    expect(useProjectStore.getState().activeTool).toBeNull();
    expect(useProjectStore.getState().facePickA).toBeNull();
    expect(useProjectStore.getState().facePickB).toBeNull();
    expect(useProjectStore.getState().selectedInstanceId).toBe(beam.id);

    useProjectStore.getState().setActiveTool('move');
    useProjectStore.getState().cancelActiveCommand(true);
    expect(useProjectStore.getState().activeTool).toBeNull();
    expect(useProjectStore.getState().selectedInstanceId).toBeNull();
  });

  it('restarts Measure cleanly via setActiveTool("measure") and toggleTool("measure") when face picks exist', () => {
    const store = useProjectStore.getState();
    const beam = store.instances.find((i) => i.partId === 'crossmember')!;
    const leg = store.instances.find((i) => i.partId === 'leg')!;
    const beamPart = store.evaluation.parts.get('crossmember')!;
    const legPart = store.evaluation.parts.get('leg')!;

    // Activate Measure and pick 2 faces so results are displayed
    store.setActiveTool('measure');
    useProjectStore.getState().pickFace(beam.id, beamPart.faces[0].id);
    useProjectStore.getState().pickFace(leg.id, legPart.faces[0].id);
    expect(useProjectStore.getState().activeTool).toBe('measure');
    expect(useProjectStore.getState().facePickA).not.toBeNull();
    expect(useProjectStore.getState().facePickB).not.toBeNull();

    // Pressing D again (setActiveTool('measure')) clears both picks and keeps activeTool === 'measure'
    useProjectStore.getState().setActiveTool('measure');
    expect(useProjectStore.getState().activeTool).toBe('measure');
    expect(useProjectStore.getState().facePickA).toBeNull();
    expect(useProjectStore.getState().facePickB).toBeNull();

    // Pressing D again when only Face A is picked also clears Face A and keeps Measure active
    useProjectStore.getState().pickFace(beam.id, beamPart.faces[1].id);
    expect(useProjectStore.getState().facePickA).toEqual({
      instanceId: beam.id,
      faceId: beamPart.faces[1].id,
    });
    expect(useProjectStore.getState().facePickB).toBeNull();
    useProjectStore.getState().setActiveTool('measure');
    expect(useProjectStore.getState().activeTool).toBe('measure');
    expect(useProjectStore.getState().facePickA).toBeNull();
    expect(useProjectStore.getState().facePickB).toBeNull();

    // Immediately picking 2 fresh faces produces a new measurement
    useProjectStore.getState().pickFace(beam.id, beamPart.faces[0].id);
    useProjectStore.getState().pickFace(beam.id, beamPart.faces[1].id);
    expect(useProjectStore.getState().facePickA).toEqual({
      instanceId: beam.id,
      faceId: beamPart.faces[0].id,
    });
    expect(useProjectStore.getState().facePickB).toEqual({
      instanceId: beam.id,
      faceId: beamPart.faces[1].id,
    });

    // Clicking the Measure (D) toolbar button (toggleTool('measure')) with results displayed
    // clears picks and keeps activeTool === 'measure' instead of toggling off
    useProjectStore.getState().toggleTool('measure');
    expect(useProjectStore.getState().activeTool).toBe('measure');
    expect(useProjectStore.getState().facePickA).toBeNull();
    expect(useProjectStore.getState().facePickB).toBeNull();

    // Clicking Measure (D) toolbar button with only Face A picked also restarts Measure
    useProjectStore.getState().pickFace(leg.id, legPart.faces[0].id);
    expect(useProjectStore.getState().facePickA).not.toBeNull();
    useProjectStore.getState().toggleTool('measure');
    expect(useProjectStore.getState().activeTool).toBe('measure');
    expect(useProjectStore.getState().facePickA).toBeNull();
    expect(useProjectStore.getState().facePickB).toBeNull();

    // Clicking Measure (D) toolbar button when NO faces are picked toggles Measure off to null
    useProjectStore.getState().toggleTool('measure');
    expect(useProjectStore.getState().activeTool).toBeNull();
    expect(useProjectStore.getState().facePickA).toBeNull();
    expect(useProjectStore.getState().facePickB).toBeNull();

    // Other tools still toggle on and off cleanly via toggleTool
    useProjectStore.getState().toggleTool('move');
    expect(useProjectStore.getState().activeTool).toBe('move');
    useProjectStore.getState().toggleTool('move');
    expect(useProjectStore.getState().activeTool).toBeNull();
  });

  it('autoMateSelectedInstance snaps parallel faces within 1/4" with a single undo snapshot', () => {
    const store = useProjectStore.getState();
    const crossmember = store.evaluation.parts.get('crossmember')!;
    const len = crossmember.dimensions.length; // 32.5"

    // Spawn two crossmembers: anchor at (0, 0.75, 40), then position mover 1/8" away in X and 1/8" offset in Z
    const anchor = store.spawnInstance('crossmember', [0, 0, 40])!;
    const mover = store.spawnInstance('crossmember', [0, 0, 55])!;
    useProjectStore.getState().updateInstanceTransform(
      mover.id,
      { position: [len + 0.125, mover.position[1], 40.125] },
      false,
    );
    useProjectStore.getState().selectInstance(mover.id);

    const pastBefore = useProjectStore.getState().past.length;
    const result = useProjectStore.getState().autoMateSelectedInstance();
    expect(result).not.toBeNull();
    expect(result!.applied).toBe(true);
    expect(result!.matesApplied).toBe(1);
    expect(result!.flushesApplied).toBe(1);
    expect(useProjectStore.getState().past.length).toBe(pastBefore + 1);

    const snapped = useProjectStore
      .getState()
      .instances.find((i) => i.id === mover.id)!;
    expect(snapped.position[0]).toBeCloseTo(anchor.position[0] + len, 5);
    expect(snapped.position[2]).toBeCloseTo(anchor.position[2], 5);

    // Calling Auto-Mate again when already snapped is a no-op and pushes no undo snapshot
    const pastAfterSnap = useProjectStore.getState().past.length;
    const noopResult = useProjectStore.getState().autoMateSelectedInstance();
    expect(noopResult).not.toBeNull();
    expect(noopResult!.applied).toBe(false);
    expect(useProjectStore.getState().past.length).toBe(pastAfterSnap);

    // Undo restores the pre-snap offset in one step
    useProjectStore.getState().undoAssembly();
    const restored = useProjectStore
      .getState()
      .instances.find((i) => i.id === mover.id)!;
    expect(restored.position[0]).toBeCloseTo(len + 0.125, 5);
    expect(restored.position[2]).toBeCloseTo(40.125, 5);
  });

  it('spawns into an empty assembly at (0, yFloor, 0) with worldMinY === 0', () => {
    const store = useProjectStore.getState();
    store.newProject();
    useProjectStore
      .getState()
      .setCutScript(`stock 2x4\ncrosscut 24" as rail\n`);

    const state = useProjectStore.getState();
    expect(state.instances).toHaveLength(0);
    const railPart = state.evaluation.parts.get('rail')!;

    // Verify helper directly
    const directPos = findClearFloorSpawnPosition(
      railPart,
      [],
      state.evaluation.parts,
    );
    expect(directPos[0]).toBe(0);
    expect(directPos[1]).toBeCloseTo(0.75, 6);
    expect(directPos[2]).toBe(0);

    const spawned = state.spawnInstance('rail');
    expect(spawned).not.toBeNull();
    expect(spawned!.position[0]).toBe(0);
    expect(spawned!.position[2]).toBe(0);
    expect(getWorldMinY(spawned!, railPart)).toBeCloseTo(0, 6);
  });

  it('spawns repeatedly (+ Add 5 times onto default Sawhorse) on Y=0 with >= 4" clearance and zero interferences', () => {
    const partCycle = [
      'crossmember',
      'leg',
      'leg',
      'gusset',
      'crossmember',
    ] as const;

    for (const partId of partCycle) {
      const before = useProjectStore.getState();
      const prevInstances = before.instances.slice();
      const spawned = before.spawnInstance(partId);
      expect(spawned).not.toBeNull();

      const after = useProjectStore.getState();
      const spawnedPart = after.evaluation.parts.get(partId)!;

      // Always rests cleanly on floor Y = 0
      expect(getWorldMinY(spawned!, spawnedPart)).toBeCloseTo(0, 5);

      // Every previously existing instance is >= 4" away in horizontal XZ AABB Euclidean distance
      for (const existing of prevInstances) {
        const existingPart = after.evaluation.parts.get(existing.partId)!;
        const dist = getHorizontalAabbClearance(
          spawned!,
          spawnedPart,
          existing,
          existingPart,
        );
        expect(dist).toBeGreaterThanOrEqual(DEFAULT_SPAWN_CLEARANCE - 1e-5);
      }

      // Zero 3D geometric interferences across the entire assembly
      expect(
        computeAssemblyInterferences(after.evaluation.parts, after.instances),
      ).toEqual([]);
    }
  });

  it('shifts drag-drop spawns onto occupied spots to nearest clear floor spot >= 4" away while preserving open-floor drops', () => {
    const state = useProjectStore.getState();
    const gussetPart = state.evaluation.parts.get('gusset')!;

    // 1. Open floor drop (>= 4" clear of the Sawhorse) lands at exact dropped (x, z)
    const openPos: [number, number, number] = [45, 0, 28];
    const openDrop = state.spawnInstance('gusset', openPos);
    expect(openDrop).not.toBeNull();
    expect(openDrop!.position[0]).toBeCloseTo(45, 6);
    expect(openDrop!.position[2]).toBeCloseTo(28, 6);
    expect(getWorldMinY(openDrop!, gussetPart)).toBeCloseTo(0, 6);

    // 2. Drop onto an occupied spot right on top of the Sawhorse shifts to nearest clear floor spot >= 4" away
    const beforeOccupied = useProjectStore.getState();
    const prevInstances = beforeOccupied.instances.slice();
    const occupiedDrop = beforeOccupied.spawnInstance('gusset', [12, 0, 2]);
    expect(occupiedDrop).not.toBeNull();

    // Must have moved away from (12, *, 2)
    expect(
      Math.hypot(
        occupiedDrop!.position[0] - 12,
        occupiedDrop!.position[2] - 2,
      ),
    ).toBeGreaterThan(1);
    expect(getWorldMinY(occupiedDrop!, gussetPart)).toBeCloseTo(0, 6);

    const afterOccupied = useProjectStore.getState();
    for (const existing of prevInstances) {
      const existingPart = afterOccupied.evaluation.parts.get(existing.partId)!;
      const dist = getHorizontalAabbClearance(
        occupiedDrop!,
        gussetPart,
        existing,
        existingPart,
      );
      expect(dist).toBeGreaterThanOrEqual(DEFAULT_SPAWN_CLEARANCE - 1e-5);
    }
    expect(
      computeAssemblyInterferences(
        afterOccupied.evaluation.parts,
        afterOccupied.instances,
      ),
    ).toEqual([]);
  });

  it('supports zero-rotation edge-to-edge Mate (M) with immediate apply, undo, non-parallel toast, and cancel', () => {
    const store = useProjectStore.getState();
    const crossmemberPart = store.evaluation.parts.get('crossmember')!;
    const edges = extractPartEdges(crossmemberPart);
    const longTopFrontEdge = edges.find(
      (e) => Math.abs(e.direction.x) > 0.99 && e.start.y > 0 && e.start.z > 0,
    )!;
    const longTopBackEdge = edges.find(
      (e) => Math.abs(e.direction.x) > 0.99 && e.start.y > 0 && e.start.z < 0,
    )!;
    expect(longTopFrontEdge).toBeDefined();
    expect(longTopBackEdge).toBeDefined();

    // Spawn two crossmembers separated in X, Y, Z with distinct rotations around X so their +X edges remain parallel
    const a = store.spawnInstance('crossmember', [35, 0, 30])!;
    const b = store.spawnInstance('crossmember', [80, 0, 45])!;
    const qTilted = new Quaternion().setFromAxisAngle(
      new Vector3(1, 0, 0),
      (20 * Math.PI) / 180,
    );
    useProjectStore.getState().updateInstanceTransform(
      a.id,
      {
        position: [35, 10, 30],
        quaternion: [qTilted.x, qTilted.y, qTilted.z, qTilted.w],
      },
      false,
    );

    const aBefore = useProjectStore
      .getState()
      .instances.find((i) => i.id === a.id)!;
    const bTarget = useProjectStore
      .getState()
      .instances.find((i) => i.id === b.id)!;

    // 1. Cancel clears edgePickA cleanly
    useProjectStore.getState().setActiveTool('mate');
    useProjectStore.getState().pickEdge(a.id, longTopFrontEdge.id);
    expect(useProjectStore.getState().edgePickA).toEqual({
      instanceId: a.id,
      edgeId: longTopFrontEdge.id,
    });
    expect(useProjectStore.getState().activeTool).toBe('mate');

    useProjectStore.getState().cancelActiveCommand(false);
    expect(useProjectStore.getState().activeTool).toBeNull();
    expect(useProjectStore.getState().edgePickA).toBeNull();

    // 2. Parallel edge-to-edge mate: immediately applies, pushes 1 undo snapshot, preserves rotation, deselects tool & picks
    useProjectStore.getState().setActiveTool('mate');
    useProjectStore.getState().pickEdge(a.id, longTopFrontEdge.id);
    // Picking another edge on the same instance replaces Edge A instead of mating with itself
    useProjectStore.getState().pickEdge(a.id, longTopBackEdge.id);
    expect(useProjectStore.getState().edgePickA).toEqual({
      instanceId: a.id,
      edgeId: longTopBackEdge.id,
    });
    useProjectStore.getState().pickEdge(a.id, longTopFrontEdge.id);

    const pastBefore = useProjectStore.getState().past.length;
    useProjectStore.getState().pickEdge(b.id, longTopBackEdge.id);

    const afterEdgeMate = useProjectStore.getState();
    expect(afterEdgeMate.activeTool).toBeNull();
    expect(afterEdgeMate.edgePickA).toBeNull();
    expect(afterEdgeMate.facePickA).toBeNull();
    expect(afterEdgeMate.mateFeedback).toBeNull();
    expect(afterEdgeMate.past.length).toBe(pastBefore + 1);
    expect(afterEdgeMate.selectedInstanceId).toBe(a.id);

    const aAfter = afterEdgeMate.instances.find((i) => i.id === a.id)!;
    // Strictly zero rotation
    expect(aAfter.quaternion).toEqual(aBefore.quaternion);
    // Zero longitudinal sliding along X
    expect(aAfter.position[0]).toBeCloseTo(aBefore.position[0], 6);

    // Parallel edges are now strictly collinear (same Y and Z world coordinates)
    const worldA = getWorldEdgeFrame(longTopFrontEdge, aAfter);
    const worldB = getWorldEdgeFrame(longTopBackEdge, bTarget);
    expect(worldA.midpoint.y).toBeCloseTo(worldB.midpoint.y, 6);
    expect(worldA.midpoint.z).toBeCloseTo(worldB.midpoint.z, 6);

    // 3. Undo restores pre-mate position in one step
    useProjectStore.getState().undoAssembly();
    const aUndone = useProjectStore
      .getState()
      .instances.find((i) => i.id === a.id)!;
    expect(aUndone.position[0]).toBeCloseTo(aBefore.position[0], 6);
    expect(aUndone.position[1]).toBeCloseTo(aBefore.position[1], 6);
    expect(aUndone.position[2]).toBeCloseTo(aBefore.position[2], 6);

    // 4. Non-parallel edges snap closest points without rotating and set non-blocking toast message
    const zEdgeB = edges.find((e) => Math.abs(e.direction.z) > 0.99)!;
    useProjectStore.getState().setActiveTool('mate');
    useProjectStore.getState().pickEdge(a.id, longTopFrontEdge.id);
    useProjectStore.getState().pickEdge(b.id, zEdgeB.id);

    const afterSkew = useProjectStore.getState();
    expect(afterSkew.activeTool).toBeNull();
    expect(afterSkew.edgePickA).toBeNull();
    expect(afterSkew.mateFeedback?.message).toBe(
      "Edges aren't parallel — snapped closest points without rotating",
    );
    const aSkewAfter = afterSkew.instances.find((i) => i.id === a.id)!;
    expect(aSkewAfter.quaternion).toEqual(aBefore.quaternion);
  });

  it('tracks ephemeral assemblyExploded state without dirtying or persisting to ProjectFile, and resets on newProject/loadProjectFile', () => {
    const initial = useProjectStore.getState();
    expect(initial.assemblyExploded).toBe(false);
    expect(initial.isDirty).toBe(false);
    const originalPositions = initial.instances.map((inst) => [...inst.position]);

    initial.toggleAssemblyExploded();
    expect(useProjectStore.getState().assemblyExploded).toBe(true);
    expect(useProjectStore.getState().isDirty).toBe(false);
    // True instance positions remain untouched
    useProjectStore.getState().instances.forEach((inst, idx) => {
      expect(inst.position).toEqual(originalPositions[idx]);
    });

    // Not persisted to .knifeline.json ProjectFile
    const savedFile = useProjectStore.getState().getProjectFile();
    expect('assemblyExploded' in savedFile).toBe(false);
    expect('assemblyExploded' in savedFile.assembly).toBe(false);

    // Explicit setter works both ways
    useProjectStore.getState().setAssemblyExploded(false);
    expect(useProjectStore.getState().assemblyExploded).toBe(false);
    useProjectStore.getState().setAssemblyExploded(true);
    expect(useProjectStore.getState().assemblyExploded).toBe(true);

    // Resets to false on loadProjectFile
    useProjectStore
      .getState()
      .loadProjectFile(savedFile, 'sawhorse.knifeline.json', null);
    expect(useProjectStore.getState().assemblyExploded).toBe(false);

    // Resets to false on newProject
    useProjectStore.getState().setAssemblyExploded(true);
    expect(useProjectStore.getState().assemblyExploded).toBe(true);
    useProjectStore.getState().newProject();
    expect(useProjectStore.getState().assemblyExploded).toBe(false);
  });

  it('tracks ephemeral showAssemblyDimensions toggle (default true) without dirtying or persisting to ProjectFile, and resets on load/newProject', () => {
    const initial = useProjectStore.getState();
    expect(initial.showAssemblyDimensions).toBe(true);
    expect(initial.isDirty).toBe(false);

    initial.toggleAssemblyDimensions();
    expect(useProjectStore.getState().showAssemblyDimensions).toBe(false);
    expect(useProjectStore.getState().isDirty).toBe(false);

    useProjectStore.getState().toggleAssemblyDimensions();
    expect(useProjectStore.getState().showAssemblyDimensions).toBe(true);
    expect(useProjectStore.getState().isDirty).toBe(false);

    // Explicit setter works both ways without dirtying
    useProjectStore.getState().setShowAssemblyDimensions(false);
    expect(useProjectStore.getState().showAssemblyDimensions).toBe(false);
    expect(useProjectStore.getState().isDirty).toBe(false);

    // Not persisted to .knifeline.json ProjectFile
    const savedFile = useProjectStore.getState().getProjectFile();
    expect('showAssemblyDimensions' in savedFile).toBe(false);
    expect('showAssemblyDimensions' in savedFile.assembly).toBe(false);

    // Resets to true on loadProjectFile
    useProjectStore
      .getState()
      .loadProjectFile(savedFile, 'sawhorse.knifeline.json', null);
    expect(useProjectStore.getState().showAssemblyDimensions).toBe(true);

    // Resets to true on newProject
    useProjectStore.getState().setShowAssemblyDimensions(false);
    expect(useProjectStore.getState().showAssemblyDimensions).toBe(false);
    useProjectStore.getState().newProject();
    expect(useProjectStore.getState().showAssemblyDimensions).toBe(true);
  });

  it('activates, toggles, cancels, and deselects look-normal on face pick while preserving selection', () => {
    const store = useProjectStore.getState();
    const beam = store.instances.find((i) => i.partId === 'crossmember')!;
    const beamPart = store.getResolvedPart('crossmember')!;
    const firstFace = beamPart.faces[0];

    store.selectInstance(beam.id);
    store.toggleTool('look-normal');
    expect(useProjectStore.getState().activeTool).toBe('look-normal');

    // Toggling look-normal again turns it off
    useProjectStore.getState().toggleTool('look-normal');
    expect(useProjectStore.getState().activeTool).toBeNull();

    // Activating and picking a face immediately clears activeTool & picks without modifying selection or dirty state
    useProjectStore.getState().toggleTool('look-normal');
    expect(useProjectStore.getState().activeTool).toBe('look-normal');
    useProjectStore.getState().pickFace(beam.id, firstFace.id);

    const afterPick = useProjectStore.getState();
    expect(afterPick.activeTool).toBeNull();
    expect(afterPick.facePickA).toBeNull();
    expect(afterPick.facePickB).toBeNull();
    expect(afterPick.selectedInstanceId).toBe(beam.id);
    expect(afterPick.isDirty).toBe(false);
  });
});

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function createMemoryIndexedDB() {
  const stores = new Map<string, Map<string, unknown>>();
  const mockIdb = {
    open(_name: string, _version?: number) {
      const request: {
        result: unknown;
        error: unknown;
        onupgradeneeded: null | (() => void);
        onsuccess: null | (() => void);
        onerror: null | (() => void);
      } = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      const db = {
        objectStoreNames: {
          contains: (storeName: string) => stores.has(storeName),
        },
        createObjectStore: (storeName: string) => {
          if (!stores.has(storeName)) {
            stores.set(storeName, new Map());
          }
          return {};
        },
        transaction: (storeName: string) => {
          const map = stores.get(storeName) ?? new Map<string, unknown>();
          const tx: {
            oncomplete: null | (() => void);
            onerror: null | (() => void);
            onabort: null | (() => void);
            objectStore: () => {
              put: (val: unknown, key: string) => { onerror: null | (() => void) };
              get: (key: string) => {
                result: unknown;
                onsuccess: null | (() => void);
                onerror: null | (() => void);
              };
              delete: (key: string) => { onerror: null | (() => void) };
            };
          } = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore: () => ({
              put: (val: unknown, key: string) => {
                map.set(key, val);
                queueMicrotask(() => tx.oncomplete?.());
                return { onerror: null };
              },
              get: (key: string) => {
                const req = {
                  result: map.get(key),
                  onsuccess: null as null | (() => void),
                  onerror: null as null | (() => void),
                };
                queueMicrotask(() => req.onsuccess?.());
                return req;
              },
              delete: (key: string) => {
                map.delete(key);
                queueMicrotask(() => tx.oncomplete?.());
                return { onerror: null };
              },
            }),
          };
          return tx;
        },
        close: vi.fn(),
      };
      queueMicrotask(() => {
        request.result = db;
        request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  } as unknown as IDBFactory;

  return { mockIdb, stores };
}

function makeSampleProjectFile(name: string, lengthIn = 40): ProjectFile {
  return {
    schemaVersion: 1,
    name,
    settings: {
      units: 'imperial',
      kerf: 0.125,
      gridSnap: { enabled: true, step: 0.125 },
      angleSnap: { enabled: true, stepDeg: 15 },
    },
    cutScript: `stock 2x4 8'\ncrosscut ${lengthIn}" as beam\n`,
    assembly: {
      instances: [
        {
          id: 'beam-1',
          label: 'beam #1',
          partId: 'beam',
          position: [2, 0.75, 4],
          quaternion: [0, 0, 0, 1],
        },
      ],
    },
  };
}

function makeMockDiskHandle(options: {
  name: string;
  initialText: string;
  readPerm?: FileHandlePermissionState;
  writePerm?: FileHandlePermissionState;
  requestPerm?: FileHandlePermissionState;
  missingFile?: boolean;
}) {
  let content = options.initialText;
  let readPerm: FileHandlePermissionState = options.readPerm ?? 'granted';
  let writePerm: FileHandlePermissionState = options.writePerm ?? 'granted';

  const queryPermission = vi.fn(
    async (desc?: { mode?: FileHandlePermissionMode }) =>
      desc?.mode === 'readwrite' ? writePerm : readPerm,
  );
  const requestPermission = vi.fn(
    async (_desc?: { mode?: FileHandlePermissionMode }) => {
      const next = options.requestPerm ?? 'granted';
      if (next === 'granted') {
        readPerm = 'granted';
        writePerm = 'granted';
      } else if (next === 'denied') {
        readPerm = 'denied';
        writePerm = 'denied';
      }
      return next;
    },
  );
  const getFile = vi.fn(async () => {
    if (options.missingFile) {
      const err = new Error('File not found');
      err.name = 'NotFoundError';
      throw err;
    }
    return {
      name: options.name,
      text: async () => content,
    };
  });
  const createWritable = vi.fn(async () => {
    let staged = '';
    return {
      write: async (chunk: string) => {
        staged += chunk;
      },
      close: async () => {
        content = staged;
      },
      abort: async () => {},
    };
  });

  const handle = {
    kind: 'file',
    name: options.name,
    getFile,
    createWritable,
    queryPermission,
    requestPermission,
  } as unknown as FileSystemFileHandle;

  return {
    handle,
    queryPermission,
    requestPermission,
    getFile,
    createWritable,
    getContent: () => content,
    setContent: (next: string) => {
      content = next;
    },
  };
}

describe('projectStore hybrid autosave & automatic reopen', () => {
  const originalLocalStorage = globalThis.localStorage;
  const originalIndexedDB = globalThis.indexedDB;

  let storage: Storage;
  let idbStores: Map<string, Map<string, unknown>>;

  beforeEach(() => {
    storage = createMemoryStorage();
    const idb = createMemoryIndexedDB();
    idbStores = idb.stores;

    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'indexedDB', {
      value: idb.mockIdb,
      configurable: true,
      writable: true,
    });

    useProjectStore.getState().resetProject();
  });

  afterEach(() => {
    useProjectStore.getState().resetProject();
    if (originalLocalStorage === undefined) {
      delete (globalThis as Record<string, unknown>).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', {
        value: originalLocalStorage,
        configurable: true,
        writable: true,
      });
    }
    if (originalIndexedDB === undefined) {
      delete (globalThis as Record<string, unknown>).indexedDB;
    } else {
      Object.defineProperty(globalThis, 'indexedDB', {
        value: originalIndexedDB,
        configurable: true,
        writable: true,
      });
    }
  });

  it('keeps default Sawhorse demo untouched on first-time boot without writing localStorage', async () => {
    await useProjectStore.getState().hydrateFromAutosave();

    const state = useProjectStore.getState();
    expect(state.name).toBe('Sawhorse');
    expect(state.hasPersistedSession).toBe(false);
    expect(state.isDirty).toBe(false);
    expect(state.pendingReconnect).toBeNull();
    expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).toBeNull();
  });

  it('synchronously restores localStorage autosave snapshot on boot and is idempotent', async () => {
    const draft = makeSampleProjectFile('Draft Cabinet', 44);
    saveAutosaveSnapshot({
      project: draft,
      fileName: 'draft-cabinet.knifeline.json',
      savedAt: 1700000001000,
      hasUnsavedDiskChanges: true,
    });

    // Synchronous portion runs immediately before awaiting the returned promise
    const promise = useProjectStore.getState().hydrateFromAutosave();
    const immediate = useProjectStore.getState();
    expect(immediate.name).toBe('Draft Cabinet');
    expect(immediate.fileName).toBe('draft-cabinet.knifeline.json');
    expect(immediate.isDirty).toBe(true);
    expect(immediate.hasPersistedSession).toBe(true);
    expect(immediate.evaluation.parts.get('beam')?.dimensions.length).toBeCloseTo(
      44,
      4,
    );

    await promise;

    // Second call is idempotent and does not clobber subsequent edits
    useProjectStore.getState().setProjectName('Edited After Hydrate');
    await useProjectStore.getState().hydrateFromAutosave();
    expect(useProjectStore.getState().name).toBe('Edited After Hydrate');
  });

  it('silently reloads latest file from disk and attaches handle when readwrite permission is granted and local snapshot is clean', async () => {
    const staleSnapshot = makeSampleProjectFile('Shop Table', 36);
    const freshDisk = makeSampleProjectFile('Shop Table (Disk Newer)', 48);

    saveAutosaveSnapshot({
      project: staleSnapshot,
      fileName: 'shop-table.knifeline.json',
      savedAt: 1700000001000,
      hasUnsavedDiskChanges: false,
    });

    const mock = makeMockDiskHandle({
      name: 'shop-table.knifeline.json',
      initialText: serializeProject(freshDisk),
      readPerm: 'granted',
      writePerm: 'granted',
    });
    await saveLastFileHandle(mock.handle);

    await useProjectStore.getState().hydrateFromAutosave();

    const state = useProjectStore.getState();
    expect(state.name).toBe('Shop Table (Disk Newer)');
    expect(state.evaluation.parts.get('beam')?.dimensions.length).toBeCloseTo(
      48,
      4,
    );
    expect(state.fileHandle).toBe(mock.handle);
    expect(state.pendingReconnect).toBeNull();
    expect(state.isDirty).toBe(false);
    expect(state.autosaveStatus).toBe('saved');
    expect(loadAutosaveSnapshot()?.project.name).toBe('Shop Table (Disk Newer)');
  });

  it('flushes unsaved local edits immediately to disk on boot when readwrite permission is already granted', async () => {
    const diskOld = makeSampleProjectFile('Bench', 30);
    const localNewer = makeSampleProjectFile('Bench Draft', 42);

    saveAutosaveSnapshot({
      project: localNewer,
      fileName: 'bench.knifeline.json',
      savedAt: 1700000002000,
      hasUnsavedDiskChanges: true,
    });

    const mock = makeMockDiskHandle({
      name: 'bench.knifeline.json',
      initialText: serializeProject(diskOld),
      readPerm: 'granted',
      writePerm: 'granted',
    });
    await saveLastFileHandle(mock.handle);

    await useProjectStore.getState().hydrateFromAutosave();

    const state = useProjectStore.getState();
    expect(state.name).toBe('Bench Draft');
    expect(state.fileHandle).toBe(mock.handle);
    expect(state.isDirty).toBe(false);
    expect(state.autosaveStatus).toBe('saved');
    expect(JSON.parse(mock.getContent()).name).toBe('Bench Draft');
    expect(loadAutosaveSnapshot()?.hasUnsavedDiskChanges).toBe(false);
  });

  it('sets pendingReconnect when permission is prompt and syncs cleanly on reconnectLastFile()', async () => {
    const saved = makeSampleProjectFile('Cabinet', 34);
    const diskUpdated = makeSampleProjectFile('Cabinet v2', 50);

    saveAutosaveSnapshot({
      project: saved,
      fileName: 'cabinet.knifeline.json',
      savedAt: 1700000003000,
      hasUnsavedDiskChanges: false,
    });

    const mock = makeMockDiskHandle({
      name: 'cabinet.knifeline.json',
      initialText: serializeProject(diskUpdated),
      readPerm: 'prompt',
      writePerm: 'prompt',
      requestPerm: 'granted',
    });
    await saveLastFileHandle(mock.handle);

    await useProjectStore.getState().hydrateFromAutosave();

    const beforeReconnect = useProjectStore.getState();
    expect(beforeReconnect.name).toBe('Cabinet');
    expect(beforeReconnect.fileHandle).toBeNull();
    expect(beforeReconnect.pendingReconnect).toEqual({
      handle: mock.handle,
      fileName: 'cabinet.knifeline.json',
    });

    const reconnected = await useProjectStore.getState().reconnectLastFile();
    expect(reconnected).toBe(true);
    expect(mock.requestPermission).toHaveBeenCalledWith({ mode: 'readwrite' });

    const afterReconnect = useProjectStore.getState();
    expect(afterReconnect.name).toBe('Cabinet v2');
    expect(afterReconnect.fileHandle).toBe(mock.handle);
    expect(afterReconnect.pendingReconnect).toBeNull();
    expect(afterReconnect.isDirty).toBe(false);
    expect(afterReconnect.autosaveStatus).toBe('saved');
  });

  it('flushes dirty local edits when reconnecting a pending handle', async () => {
    const localDirty = makeSampleProjectFile('Dirty Desk', 46);
    const diskOld = makeSampleProjectFile('Old Desk', 36);

    saveAutosaveSnapshot({
      project: localDirty,
      fileName: 'desk.knifeline.json',
      savedAt: 1700000004000,
      hasUnsavedDiskChanges: true,
    });

    const mock = makeMockDiskHandle({
      name: 'desk.knifeline.json',
      initialText: serializeProject(diskOld),
      readPerm: 'prompt',
      writePerm: 'prompt',
      requestPerm: 'granted',
    });
    await saveLastFileHandle(mock.handle);

    await useProjectStore.getState().hydrateFromAutosave();
    expect(useProjectStore.getState().isDirty).toBe(true);
    expect(useProjectStore.getState().pendingReconnect?.fileName).toBe(
      'desk.knifeline.json',
    );

    const ok = await useProjectStore.getState().reconnectLastFile();
    expect(ok).toBe(true);

    const state = useProjectStore.getState();
    expect(state.name).toBe('Dirty Desk');
    expect(state.fileHandle).toBe(mock.handle);
    expect(state.pendingReconnect).toBeNull();
    expect(state.isDirty).toBe(false);
    expect(JSON.parse(mock.getContent()).name).toBe('Dirty Desk');
  });

  it('silently clears stale IndexedDB handles on denied permission or NotFoundError while keeping browser snapshot safe', async () => {
    const localSnapshot = makeSampleProjectFile('Kept Snapshot', 38);
    saveAutosaveSnapshot({
      project: localSnapshot,
      fileName: 'deleted.knifeline.json',
      savedAt: 1700000005000,
      hasUnsavedDiskChanges: false,
    });

    // Case 1: permission denied
    const deniedMock = makeMockDiskHandle({
      name: 'deleted.knifeline.json',
      initialText: serializeProject(localSnapshot),
      readPerm: 'denied',
      writePerm: 'denied',
    });
    await saveLastFileHandle(deniedMock.handle);

    await useProjectStore.getState().hydrateFromAutosave();
    expect(useProjectStore.getState().name).toBe('Kept Snapshot');
    expect(useProjectStore.getState().pendingReconnect).toBeNull();
    expect(useProjectStore.getState().lastStorageError).toBeNull();
    expect(
      idbStores.get(AUTOSAVE_HANDLE_STORE)?.get(AUTOSAVE_LAST_HANDLE_KEY),
    ).toBeUndefined();

    // Case 2: file deleted on disk (NotFoundError)
    useProjectStore.getState().resetProject();
    const missingMock = makeMockDiskHandle({
      name: 'missing.knifeline.json',
      initialText: '',
      readPerm: 'granted',
      writePerm: 'granted',
      missingFile: true,
    });
    await saveLastFileHandle(missingMock.handle);

    await useProjectStore.getState().hydrateFromAutosave();
    expect(useProjectStore.getState().name).toBe('Kept Snapshot');
    expect(useProjectStore.getState().fileHandle).toBeNull();
    expect(useProjectStore.getState().lastStorageError).toBeNull();
    expect(
      idbStores.get(AUTOSAVE_HANDLE_STORE)?.get(AUTOSAVE_LAST_HANDLE_KEY),
    ).toBeUndefined();
  });

  it('coalesces concurrent edits during in-flight flushDiskAutosave without dropping edits or falsely clearing isDirty', async () => {
    let releaseFirstWrite!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    let writeCount = 0;
    let diskContent = '';

    const handle = {
      kind: 'file',
      name: 'coalesce.knifeline.json',
      getFile: vi.fn(),
      createWritable: vi.fn(async () => {
        writeCount += 1;
        const callIndex = writeCount;
        let buf = '';
        return {
          write: async (data: string) => {
            if (callIndex === 1) {
              await firstGate;
            }
            buf = data;
          },
          close: async () => {
            diskContent = buf;
          },
          abort: async () => {},
        };
      }),
    } as unknown as FileSystemFileHandle;

    useProjectStore
      .getState()
      .loadProjectFile(
        makeSampleProjectFile('Initial', 30),
        'coalesce.knifeline.json',
        handle,
      );

    useProjectStore.getState().setProjectName('Edit One');
    const flushPromise = useProjectStore.getState().flushDiskAutosave();

    // Wait a tick so write #1 is in-flight
    await Promise.resolve();
    expect(useProjectStore.getState().autosaveStatus).toBe('saving');

    // Make a second edit while write #1 is still in progress
    useProjectStore.getState().setProjectName('Edit Two');
    releaseFirstWrite();

    const ok = await flushPromise;
    expect(ok).toBe(true);
    expect(writeCount).toBe(2);
    expect(JSON.parse(diskContent).name).toBe('Edit Two');
    expect(useProjectStore.getState().isDirty).toBe(false);
    expect(useProjectStore.getState().autosaveStatus).toBe('saved');
  });

  it('persists blank project and clears IndexedDB handle on newProject(), without leaking on resetProject()', async () => {
    const mock = makeMockDiskHandle({
      name: 'old.knifeline.json',
      initialText: serializeProject(makeSampleProjectFile('Old')),
    });
    await saveLastFileHandle(mock.handle);

    useProjectStore.getState().newProject();
    // Wait a tick for async clearLastFileHandle microtask
    await new Promise((r) => setTimeout(r, 0));

    expect(loadAutosaveSnapshot()?.project.name).toBe('Untitled');
    expect(loadAutosaveSnapshot()?.fileName).toBeNull();
    expect(
      idbStores.get(AUTOSAVE_HANDLE_STORE)?.get(AUTOSAVE_LAST_HANDLE_KEY),
    ).toBeUndefined();

    // resetProject() clears in-memory state without touching localStorage
    storage.clear();
    useProjectStore.getState().resetProject();
    expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).toBeNull();
  });
});

describe('projectStore 2D parametric drawing mode', () => {
  beforeEach(() => {
    useProjectStore.getState().resetProject();
  });

  it('starts in cut-editor mode with a blank 2D drawing canvas on default Sawhorse and newProject()', () => {
    const initial = useProjectStore.getState();
    expect(initial.mode).toBe('cut-editor');
    expect(initial.drawing.points).toEqual([]);
    expect(initial.drawing.lines).toEqual([]);
    expect(initial.drawing.circles).toEqual([]);
    expect(initial.drawing.texts).toEqual([]);
    expect(initial.drawing.constraints).toEqual([]);
    expect(initial.drawing.gridSnap).toEqual({ enabled: true, step: 0.125 });
    expect(initial.drawingTool).toBe('select');
    expect(initial.drawingSolve.status).toBe('solved');

    // Add geometry then reset via newProject()
    initial.addDrawingRectangle(0, 0, 12, 8);
    expect(useProjectStore.getState().drawing.lines).toHaveLength(4);
    expect(useProjectStore.getState().isDirty).toBe(true);

    useProjectStore.getState().newProject();
    const fresh = useProjectStore.getState();
    expect(fresh.drawing.points).toEqual([]);
    expect(fresh.drawing.lines).toEqual([]);
    expect(fresh.drawing.constraints).toEqual([]);
    expect(fresh.drawingPast).toEqual([]);
    expect(fresh.drawingFuture).toEqual([]);
  });

  it('supports drawing primitives, constraints, driven measurements, live drag, construction toggle, deletion, undo/redo, and dirty/editRevision tracking', () => {
    const store = useProjectStore.getState();
    const rev0 = store.editRevision;

    // UI selection/tool actions do not dirty the project
    store.setDrawingTool('line');
    store.setDrawingSelectedIds([]);
    store.setDrawingHoveredConstraintId(null);
    expect(useProjectStore.getState().drawingTool).toBe('line');
    expect(useProjectStore.getState().editRevision).toBe(rev0);
    expect(useProjectStore.getState().isDirty).toBe(false);

    // Grid snap update bumps editRevision & marks dirty
    store.setDrawingGridSnap({ step: 0.25 });
    expect(useProjectStore.getState().drawing.gridSnap.step).toBe(0.25);
    expect(useProjectStore.getState().isDirty).toBe(true);
    expect(useProjectStore.getState().editRevision).toBe(rev0 + 1);

    // Add parametric rectangle & fix corner + set driving width & height
    const rect = useProjectStore.getState().addDrawingRectangle(0, 0, 10, 6);
    const [pBL, pBR, , pTL] = rect.pointIds;
    const [bottomLine, , , leftLine] = rect.lineIds;

    const fixC = useProjectStore.getState().addDrawingConstraint({
      kind: 'fix',
      entityIds: [pBL],
      x: 0,
      y: 0,
    });
    expect(fixC).not.toBeNull();

    const widthC = useProjectStore.getState().addDrawingConstraint({
      kind: 'length',
      entityIds: [bottomLine],
      value: 20,
    });
    expect(widthC).not.toBeNull();

    let state = useProjectStore.getState();
    expect(state.drawingSolve.status).toBe('solved');
    expect(state.drawing.points.find((p) => p.id === pBR)!.x).toBeCloseTo(20, 5);

    // Driven measurement records live readout without altering geometry
    const heightMeas = useProjectStore.getState().addDrawingConstraint({
      kind: 'length',
      entityIds: [leftLine],
      driven: true,
    });
    expect(heightMeas).not.toBeNull();
    expect(heightMeas!.driven).toBe(true);
    expect(heightMeas!.value).toBeCloseTo(6, 5);

    // Toggle driven -> driving, then update constraint value to 12 -> rectangle height solves to 12!
    useProjectStore.getState().toggleDrawingConstraintDriven(heightMeas!.id);
    expect(
      useProjectStore
        .getState()
        .drawing.constraints.find((c) => c.id === heightMeas!.id)?.driven,
    ).toBeUndefined();

    useProjectStore.getState().updateDrawingConstraintValue(heightMeas!.id, 12);
    state = useProjectStore.getState();
    expect(state.drawing.points.find((p) => p.id === pTL)!.y).toBeCloseTo(12, 5);

    // Undo restores height back to 6; Redo brings back 12
    useProjectStore.getState().undoDrawing();
    expect(
      useProjectStore
        .getState()
        .drawing.points.find((p) => p.id === pTL)!.y,
    ).toBeCloseTo(6, 5);
    useProjectStore.getState().redoDrawing();
    expect(
      useProjectStore
        .getState()
        .drawing.points.find((p) => p.id === pTL)!.y,
    ).toBeCloseTo(12, 5);

    // Add standalone point, line (reusing point), circle, text + updateText + toggleConstruction
    const pt = useProjectStore.getState().addDrawingPoint(30, 0);
    const ln = useProjectStore.getState().addDrawingLine(pt.id, { x: 40, y: 0 });
    expect(ln).not.toBeNull();
    const ci = useProjectStore.getState().addDrawingCircle({ x: 50, y: 10 }, 4);
    expect(ci).not.toBeNull();
    const tx = useProjectStore.getState().addDrawingText(5, 5, 'Initial');
    useProjectStore.getState().updateDrawingText(tx.id, 'Updated label');
    expect(
      useProjectStore.getState().drawing.texts.find((t) => t.id === tx.id)?.text,
    ).toBe('Updated label');

    useProjectStore.getState().toggleDrawingConstruction([ln!.id, ci!.id]);
    expect(
      useProjectStore.getState().drawing.lines.find((l) => l.id === ln!.id)
        ?.construction,
    ).toBe(true);
    expect(
      useProjectStore.getState().drawing.circles.find((c) => c.id === ci!.id)
        ?.construction,
    ).toBe(true);

    // Live constrained drag with pushDrawingSnapshot() + undo
    useProjectStore.getState().deleteDrawingConstraint(heightMeas!.id);
    const revBeforeDrag = useProjectStore.getState().editRevision;
    useProjectStore.getState().pushDrawingSnapshot();
    useProjectStore
      .getState()
      .dragDrawingPoints([{ pointId: pTL, x: 0, y: 15 }], false);
    expect(useProjectStore.getState().editRevision).toBe(revBeforeDrag + 1);
    expect(
      useProjectStore.getState().drawing.points.find((p) => p.id === pTL)!.y,
    ).toBeCloseTo(15, 5);
    // Width stays locked at 20 during drag!
    expect(
      useProjectStore.getState().drawing.points.find((p) => p.id === pBR)!.x,
    ).toBeCloseTo(20, 5);

    // Delete selected entities cascades cleanly
    useProjectStore.getState().setDrawingSelectedIds([ci!.id, tx.id]);
    useProjectStore.getState().deleteSelectedDrawingEntities();
    expect(useProjectStore.getState().drawing.circles).toHaveLength(0);
    expect(useProjectStore.getState().drawing.texts).toHaveLength(0);
    expect(useProjectStore.getState().drawingSelectedIds).toEqual([]);
  });

  it('persists drawing via getProjectFile() and restores legacy ProjectFiles lacking drawing cleanly', () => {
    const store = useProjectStore.getState();
    store.addDrawingRectangle(0, 0, 18, 9);
    store.addDrawingText(9, 4.5, 'Front panel');

    const saved = useProjectStore.getState().getProjectFile();
    expect(saved.drawing).toBeDefined();
    expect(saved.drawing!.lines).toHaveLength(4);
    expect(saved.drawing!.texts).toHaveLength(1);

    // Round-trip load restores drawing cleanly
    useProjectStore.getState().newProject();
    expect(useProjectStore.getState().drawing.lines).toHaveLength(0);
    useProjectStore
      .getState()
      .loadProjectFile(saved, 'sawhorse.knifeline.json', null);
    expect(useProjectStore.getState().drawing.lines).toHaveLength(4);
    expect(useProjectStore.getState().drawing.texts[0].text).toBe('Front panel');
    expect(useProjectStore.getState().isDirty).toBe(false);

    // Loading a legacy ProjectFile with no drawing field defaults cleanly to an empty drawing
    const legacy = makeSampleProjectFile('Legacy Project', 36);
    expect(legacy.drawing).toBeUndefined();
    useProjectStore
      .getState()
      .loadProjectFile(legacy, 'legacy.knifeline.json', null);
    expect(useProjectStore.getState().drawing.points).toEqual([]);
    expect(useProjectStore.getState().drawing.lines).toEqual([]);
    expect(useProjectStore.getState().drawingSolve.status).toBe('solved');
  });

  it('atomically attaches point-on-line constraints on snapped point/line/circle/rectangle creation in a single undo snapshot', () => {
    const store = useProjectStore.getState();
    const baseLine = store.addDrawingLine({ x: 0, y: 0 }, { x: 20, y: 0 })!;
    expect(baseLine).not.toBeNull();
    useProjectStore.getState().addDrawingConstraint({
      kind: 'fix',
      entityIds: [baseLine.p1Id],
      x: 0,
      y: 0,
    });
    useProjectStore.getState().addDrawingConstraint({
      kind: 'fix',
      entityIds: [baseLine.p2Id],
      x: 20,
      y: 0,
    });

    // 1. Snapped point on line
    const past0 = useProjectStore.getState().drawingPast.length;
    const constraintsBefore0 = useProjectStore.getState().drawing.constraints.length;
    const snappedPt = useProjectStore
      .getState()
      .addDrawingPoint(5, 0.5, { onLineId: baseLine.id });
    expect(useProjectStore.getState().drawingPast.length).toBe(past0 + 1);
    expect(
      useProjectStore
        .getState()
        .drawing.constraints.some(
          (c) =>
            c.kind === 'point-on-line' &&
            c.entityIds.includes(snappedPt.id) &&
            c.entityIds.includes(baseLine.id),
        ),
    ).toBe(true);
    // Solver projects point directly onto fixed base line (y -> 0)
    expect(
      useProjectStore
        .getState()
        .drawing.points.find((p) => p.id === snappedPt.id)!.y,
    ).toBeCloseTo(0, 5);

    // Single undo removes both the point and its point-on-line constraint
    useProjectStore.getState().undoDrawing();
    expect(useProjectStore.getState().drawing.constraints).toHaveLength(
      constraintsBefore0,
    );
    expect(
      useProjectStore
        .getState()
        .drawing.points.some((p) => p.id === snappedPt.id),
    ).toBe(false);

    // 2. Snapped line endpoint on line
    const past1 = useProjectStore.getState().drawingPast.length;
    const lineSnap = useProjectStore
      .getState()
      .addDrawingLine({ x: 2, y: 10 }, { x: 8, y: 0 }, false, {
        endOnLineId: baseLine.id,
      })!;
    expect(useProjectStore.getState().drawingPast.length).toBe(past1 + 1);
    expect(
      useProjectStore
        .getState()
        .drawing.constraints.some(
          (c) =>
            c.kind === 'point-on-line' &&
            c.entityIds.includes(lineSnap.p2Id) &&
            c.entityIds.includes(baseLine.id),
        ),
    ).toBe(true);

    // 3. Snapped circle center on line
    const past2 = useProjectStore.getState().drawingPast.length;
    const circleSnap = useProjectStore
      .getState()
      .addDrawingCircle({ x: 12, y: 0 }, 3, false, {
        centerOnLineId: baseLine.id,
      })!;
    expect(useProjectStore.getState().drawingPast.length).toBe(past2 + 1);
    expect(
      useProjectStore
        .getState()
        .drawing.constraints.some(
          (c) =>
            c.kind === 'point-on-line' &&
            c.entityIds.includes(circleSnap.centerId) &&
            c.entityIds.includes(baseLine.id),
        ),
    ).toBe(true);

    // 4. Snapped rectangle corner on line
    const past3 = useProjectStore.getState().drawingPast.length;
    const rectSnap = useProjectStore
      .getState()
      .addDrawingRectangle(14, 0, 18, 4, false, {
        startOnLineId: baseLine.id,
      });
    expect(useProjectStore.getState().drawingPast.length).toBe(past3 + 1);
    expect(
      useProjectStore
        .getState()
        .drawing.constraints.some(
          (c) =>
            c.kind === 'point-on-line' &&
            c.entityIds.includes(rectSnap.pointIds[0]) &&
            c.entityIds.includes(baseLine.id),
        ),
    ).toBe(true);
    expect(useProjectStore.getState().drawingSolve.status).toBe('solved');
  });

  it('appendCutScriptBlock appends DSL cleanly with blank-line separation, re-evaluates parts, resets drawingTool, and switches to cut-editor', () => {
    const store = useProjectStore.getState();
    store.setMode('drawing');
    store.setDrawingTool('export');
    expect(useProjectStore.getState().mode).toBe('drawing');
    expect(useProjectStore.getState().drawingTool).toBe('export');

    const block = [
      '# Exported from Drawing: exported_brace',
      'stock 2x4',
      'crosscut 24" as exported_brace',
    ].join('\n');

    useProjectStore.getState().appendCutScriptBlock(block);

    const after = useProjectStore.getState();
    expect(after.mode).toBe('cut-editor');
    expect(after.drawingTool).toBe('select');
    expect(after.isDirty).toBe(true);
    expect(after.cutScript).toContain('\n\n# Exported from Drawing: exported_brace');
    expect(after.evaluation.diagnostics).toHaveLength(0);
    expect(after.evaluation.parts.has('exported_brace')).toBe(true);
    expect(after.evaluation.parts.get('exported_brace')!.dimensions.length).toBeCloseTo(
      24,
      3,
    );

    // Appending onto an empty cutScript avoids a leading blank line
    useProjectStore.getState().setCutScript('   ');
    useProjectStore.getState().setMode('drawing');
    useProjectStore.getState().setDrawingTool('export');
    useProjectStore.getState().appendCutScriptBlock(block);
    const afterEmpty = useProjectStore.getState();
    expect(afterEmpty.cutScript.startsWith('# Exported from Drawing: exported_brace')).toBe(
      true,
    );
    expect(afterEmpty.mode).toBe('cut-editor');
    expect(afterEmpty.drawingTool).toBe('select');
  });

  it('exposes named Drawing constraints to Cut Editor and updates evaluation.parts live on Drawing edits', () => {
    const store = useProjectStore.getState();
    store.newProject();

    // Draw a parametric 24" x 3.5" rectangle and constrain its length
    const rect = useProjectStore.getState().addDrawingRectangle(0, 0, 24, 3.5);
    const [pBL] = rect.pointIds;
    const [bottomLine] = rect.lineIds;
    useProjectStore.getState().addDrawingConstraint({
      kind: 'fix',
      entityIds: [pBL],
      x: 0,
      y: 0,
    });
    const lenConstraint = useProjectStore.getState().addDrawingConstraint({
      kind: 'length',
      entityIds: [bottomLine],
      value: 24,
    })!;

    // Track selectedDrawingConstraintId
    useProjectStore.getState().setSelectedDrawingConstraintId(lenConstraint.id);
    expect(useProjectStore.getState().selectedDrawingConstraintId).toBe(lenConstraint.id);

    // Reject invalid and reserved names
    expect(
      useProjectStore.getState().setDrawingConstraintName(lenConstraint.id, 'stock').ok,
    ).toBe(false);
    expect(
      useProjectStore.getState().setDrawingConstraintName(lenConstraint.id, '1bad').ok,
    ).toBe(false);

    // Name the constraint `beam_len`
    const named = useProjectStore
      .getState()
      .setDrawingConstraintName(lenConstraint.id, 'beam_len');
    expect(named).toEqual({ ok: true });
    expect(useProjectStore.getState().drawingVariables).toEqual([
      expect.objectContaining({
        name: 'beam_len',
        value: expect.closeTo(24, 5),
        unit: 'length',
        constraintId: lenConstraint.id,
        driven: false,
      }),
    ]);

    // Reference `beam_len` in Cut Editor
    useProjectStore
      .getState()
      .setCutScript('stock 2x4 8\'\ncrosscut beam_len as main_beam\n');
    expect(useProjectStore.getState().evaluation.diagnostics).toEqual([]);
    expect(
      useProjectStore.getState().evaluation.parts.get('main_beam')!.dimensions.length,
    ).toBeCloseTo(24, 4);

    // Edit the Drawing constraint value 24" -> 36" -> evaluation.parts updates automatically!
    useProjectStore
      .getState()
      .updateDrawingConstraintValue(lenConstraint.id, 36);
    expect(useProjectStore.getState().drawingVariables[0].value).toBeCloseTo(36, 4);
    expect(useProjectStore.getState().evaluation.diagnostics).toEqual([]);
    expect(
      useProjectStore.getState().evaluation.parts.get('main_beam')!.dimensions.length,
    ).toBeCloseTo(36, 4);

    // Undo restores 24" in both Drawing and Cut Editor parts
    useProjectStore.getState().undoDrawing();
    expect(
      useProjectStore.getState().evaluation.parts.get('main_beam')!.dimensions.length,
    ).toBeCloseTo(24, 4);

    // Redo restores 36"
    useProjectStore.getState().redoDrawing();
    expect(
      useProjectStore.getState().evaluation.parts.get('main_beam')!.dimensions.length,
    ).toBeCloseTo(36, 4);

    // Clearing the name removes the Drawing variable and surfaces Undefined variable in Cut Editor
    const cleared = useProjectStore
      .getState()
      .setDrawingConstraintName(lenConstraint.id, '');
    expect(cleared).toEqual({ ok: true });
    expect(useProjectStore.getState().drawingVariables).toEqual([]);
    expect(useProjectStore.getState().evaluation.diagnostics).toHaveLength(1);
    expect(useProjectStore.getState().evaluation.diagnostics[0].message).toContain(
      'Undefined variable "beam_len"',
    );
  });

  it('emits an error diagnostic when a Cut Script variable collides with a Drawing variable', () => {
    useProjectStore.getState().newProject();
    const rect = useProjectStore.getState().addDrawingRectangle(0, 0, 28, 3.5);
    const [bottomLine] = rect.lineIds;
    useProjectStore.getState().addDrawingConstraint({
      kind: 'length',
      entityIds: [bottomLine],
      value: 28,
      name: 'L1',
    });

    useProjectStore.getState().setCutScript(`
L1 = 10"
stock 2x4 8'
crosscut L1 as collided_part
`);

    const state = useProjectStore.getState();
    expect(state.evaluation.diagnostics).toHaveLength(1);
    expect(state.evaluation.diagnostics[0]).toMatchObject({
      lineNumber: 2,
      severity: 'error',
      message:
        'Variable "L1" collides with a Drawing variable; rename either the Drawing variable or the script variable',
    });
    // External Drawing value (28") is preserved and not overwritten by the colliding script line
    expect(
      state.evaluation.parts.get('collided_part')!.dimensions.length,
    ).toBeCloseTo(28, 4);
  });

  it('appendCutScriptBlock atomically commits updatedDrawing with L1/A1 and re-evaluates cleanly on subsequent Drawing edits', () => {
    useProjectStore.getState().newProject();
    useProjectStore.getState().setCutScript('');

    // Build diagonal 2x4 brace in a 32" x 20" opening
    const rect = createParametricRectangle(createEmptyDrawing(), 0, 0, 32, 20);
    const doc = rect.doc;
    const [pBL, , pTR] = rect.pointIds;
    const [bottomLine, , topLine, leftLine] = rect.lineIds;
    doc.points.push({ id: 'pB1', x: 6, y: 0 }, { id: 'pT1', x: 26, y: 20 });
    doc.lines.push(
      { id: 'brace-bot', p1Id: pBL, p2Id: 'pB1' },
      { id: 'brace-right', p1Id: 'pB1', p2Id: pTR },
      { id: 'brace-top', p1Id: pTR, p2Id: 'pT1' },
      { id: 'brace-left', p1Id: 'pT1', p2Id: pBL },
    );
    doc.constraints.push(
      { id: 'fix-bl', kind: 'fix', entityIds: [pBL], x: 0, y: 0 },
      { id: 'open-w', kind: 'length', entityIds: [bottomLine], value: 32 },
      { id: 'open-h', kind: 'length', entityIds: [leftLine], value: 20 },
      { id: 'pol-b1', kind: 'point-on-line', entityIds: ['pB1', bottomLine] },
      { id: 'pol-t1', kind: 'point-on-line', entityIds: ['pT1', topLine] },
      { id: 'brace-width', kind: 'distance', entityIds: ['brace-left', 'brace-right'], value: 3.5 },
    );
    const solved = solveDrawing(doc);
    expect(solved.status).toBe('solved');

    const hit = hitTestDrawingExportTarget(solved.doc, 16, 10);
    expect(hit?.kind).toBe('polygon');
    const analysis = analyzeExportTarget(hit!, solved.doc, '');
    expect(analysis.ok).toBe(true);
    if (!analysis.ok) return;

    const dsl = analysis.buildDsl('diag_brace');
    useProjectStore
      .getState()
      .appendCutScriptBlock(dsl, analysis.updatedDrawing);

    const afterExport = useProjectStore.getState();
    expect(afterExport.mode).toBe('cut-editor');
    expect(afterExport.drawingTool).toBe('select');
    expect(afterExport.drawingPast.length).toBe(1);
    expect(afterExport.drawingVariables.map((v) => v.name)).toEqual(['L1', 'A1']);
    expect(afterExport.evaluation.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const expectedL32 = Math.sqrt(32 * 32 + 20 * 20 - 3.5 * 3.5);
    expect(
      afterExport.evaluation.parts.get('diag_brace')!.dimensions.length,
    ).toBeCloseTo(expectedL32, 2);

    // Edit opening width 32" -> 40" in the store -> diag_brace updates live!
    useProjectStore.getState().updateDrawingConstraintValue('open-w', 40);
    const afterEdit = useProjectStore.getState();
    expect(afterEdit.evaluation.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const expectedL40 = Math.sqrt(40 * 40 + 20 * 20 - 3.5 * 3.5);
    expect(
      afterEdit.evaluation.parts.get('diag_brace')!.dimensions.length,
    ).toBeCloseTo(expectedL40, 2);

    // Round-trip through getProjectFile -> loadProjectFile preserves Drawing variables and evaluates cleanly
    const saved = afterEdit.getProjectFile();
    useProjectStore.getState().newProject();
    useProjectStore.getState().loadProjectFile(saved, 'brace.knifeline.json', null);
    const reloaded = useProjectStore.getState();
    expect(reloaded.evaluation.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(reloaded.drawingVariables.map((v) => v.name)).toEqual(['L1', 'A1']);
    expect(
      reloaded.evaluation.parts.get('diag_brace')!.dimensions.length,
    ).toBeCloseTo(expectedL40, 2);
  });

  it('supports collinear constraints, setDrawingConstraintLabelOffset (live & undoable), and drawingConstraintSubmode lifecycle', () => {
    const store = useProjectStore.getState();
    expect(store.drawingConstraintSubmode).toBe(false);

    // Toggling drawingConstraintSubmode does not dirty the project
    const rev0 = store.editRevision;
    store.setDrawingConstraintSubmode(true);
    expect(useProjectStore.getState().drawingConstraintSubmode).toBe(true);
    expect(useProjectStore.getState().isDirty).toBe(false);
    expect(useProjectStore.getState().editRevision).toBe(rev0);

    // Selecting a constraint tool preserves drawingConstraintSubmode
    useProjectStore.getState().setDrawingTool('collinear');
    expect(useProjectStore.getState().drawingTool).toBe('collinear');
    expect(useProjectStore.getState().drawingConstraintSubmode).toBe(true);

    // Selecting any non-constraint tool resets drawingConstraintSubmode to false
    useProjectStore.getState().setDrawingTool('line');
    expect(useProjectStore.getState().drawingConstraintSubmode).toBe(false);

    useProjectStore.getState().setDrawingConstraintSubmode(true);
    useProjectStore.getState().setDrawingTool('select');
    expect(useProjectStore.getState().drawingConstraintSubmode).toBe(false);

    useProjectStore.getState().setDrawingConstraintSubmode(true);
    useProjectStore.getState().setDrawingTool('measure');
    expect(useProjectStore.getState().drawingConstraintSubmode).toBe(false);

    // setMode resets drawingConstraintSubmode to false
    useProjectStore.getState().setDrawingConstraintSubmode(true);
    useProjectStore.getState().setMode('drawing');
    expect(useProjectStore.getState().drawingConstraintSubmode).toBe(false);

    // Add two lines, fix line 1 on y = 0, and apply a 'collinear' constraint
    const l1 = useProjectStore.getState().addDrawingLine({ x: 0, y: 0 }, { x: 10, y: 0 })!;
    const l2 = useProjectStore.getState().addDrawingLine({ x: 14, y: 3 }, { x: 24, y: 6 })!;
    useProjectStore.getState().addDrawingConstraint({
      kind: 'fix',
      entityIds: [l1.p1Id],
      x: 0,
      y: 0,
    });
    useProjectStore.getState().addDrawingConstraint({
      kind: 'fix',
      entityIds: [l1.p2Id],
      x: 10,
      y: 0,
    });
    const colC = useProjectStore.getState().addDrawingConstraint({
      kind: 'collinear',
      entityIds: [l1.id, l2.id],
    });
    expect(colC).not.toBeNull();
    expect(colC!.kind).toBe('collinear');

    const solvedState = useProjectStore.getState();
    expect(solvedState.drawingSolve.status).toBe('solved');
    expect(solvedState.drawingSolve.maxResidual).toBeLessThan(1e-7);
    expect(solvedState.drawing.points.find((p) => p.id === l2.p1Id)!.y).toBeCloseTo(0, 6);
    expect(solvedState.drawing.points.find((p) => p.id === l2.p2Id)!.y).toBeCloseTo(0, 6);

    // setDrawingConstraintLabelOffset: smooth live dragging (pushUndo = false default) after pushDrawingSnapshot
    const pastLenBefore = useProjectStore.getState().drawingPast.length;
    const revBeforeOffset = useProjectStore.getState().editRevision;
    useProjectStore.getState().pushDrawingSnapshot();
    expect(useProjectStore.getState().drawingPast.length).toBe(pastLenBefore + 1);

    useProjectStore
      .getState()
      .setDrawingConstraintLabelOffset(colC!.id, { dx: 18, dy: -12 });
    useProjectStore
      .getState()
      .setDrawingConstraintLabelOffset(colC!.id, { dx: 24, dy: -16 });

    const afterLiveOffset = useProjectStore.getState();
    expect(afterLiveOffset.drawingPast.length).toBe(pastLenBefore + 1); // no extra snapshots during live drag
    expect(afterLiveOffset.editRevision).toBe(revBeforeOffset + 2);
    expect(afterLiveOffset.isDirty).toBe(true);
    expect(
      afterLiveOffset.drawing.constraints.find((c) => c.id === colC!.id)?.labelOffset,
    ).toEqual({ dx: 24, dy: -16 });

    // Undo restores undefined labelOffset
    useProjectStore.getState().undoDrawing();
    expect(
      useProjectStore
        .getState()
        .drawing.constraints.find((c) => c.id === colC!.id)?.labelOffset,
    ).toBeUndefined();

    // Redo brings back { dx: 24, dy: -16 }
    useProjectStore.getState().redoDrawing();
    expect(
      useProjectStore
        .getState()
        .drawing.constraints.find((c) => c.id === colC!.id)?.labelOffset,
    ).toEqual({ dx: 24, dy: -16 });

    // Explicit pushUndo = true records undo entry and undefined clears labelOffset
    const pastBeforeClear = useProjectStore.getState().drawingPast.length;
    useProjectStore
      .getState()
      .setDrawingConstraintLabelOffset(colC!.id, undefined, true);
    expect(useProjectStore.getState().drawingPast.length).toBe(pastBeforeClear + 1);
    expect(
      useProjectStore
        .getState()
        .drawing.constraints.find((c) => c.id === colC!.id)?.labelOffset,
    ).toBeUndefined();

    // Non-finite offset is safely ignored
    const revBeforeNaN = useProjectStore.getState().editRevision;
    useProjectStore
      .getState()
      .setDrawingConstraintLabelOffset(colC!.id, { dx: Number.NaN, dy: 5 });
    expect(useProjectStore.getState().editRevision).toBe(revBeforeNaN);

    // newProject() and loadProjectFile() both reset drawingConstraintSubmode to false
    const snapshotFile = useProjectStore.getState().getProjectFile();
    useProjectStore.getState().setDrawingConstraintSubmode(true);
    useProjectStore.getState().newProject();
    expect(useProjectStore.getState().drawingConstraintSubmode).toBe(false);

    useProjectStore.getState().setDrawingConstraintSubmode(true);
    useProjectStore
      .getState()
      .loadProjectFile(snapshotFile, 'collinear.knifeline.json', null);
    expect(useProjectStore.getState().drawingConstraintSubmode).toBe(false);
    expect(
      useProjectStore.getState().drawing.constraints.some((c) => c.kind === 'collinear'),
    ).toBe(true);
  });

  it('clears drawingSelectedIds and selectedDrawingConstraintId when entering Constraint submode, and solves midpoint constraints', () => {
    const line = useProjectStore
      .getState()
      .addDrawingLine({ x: 0, y: 0 }, { x: 16, y: 8 })!;
    const pt = useProjectStore.getState().addDrawingPoint(2, 14);
    const fix1 = useProjectStore.getState().addDrawingConstraint({
      kind: 'fix',
      entityIds: [line.p1Id],
      x: 0,
      y: 0,
    })!;
    useProjectStore.getState().addDrawingConstraint({
      kind: 'fix',
      entityIds: [line.p2Id],
      x: 16,
      y: 8,
    });

    // Pre-select entities and a constraint before entering Constraint submode
    useProjectStore.getState().setDrawingSelectedIds([line.id, pt.id]);
    useProjectStore.getState().setSelectedDrawingConstraintId(fix1.id);
    expect(useProjectStore.getState().drawingSelectedIds).toEqual([line.id, pt.id]);
    expect(useProjectStore.getState().selectedDrawingConstraintId).toBe(fix1.id);

    // Entering Constraint submode clears both entity and constraint selections
    useProjectStore.getState().setDrawingConstraintSubmode(true);
    expect(useProjectStore.getState().drawingConstraintSubmode).toBe(true);
    expect(useProjectStore.getState().drawingSelectedIds).toEqual([]);
    expect(useProjectStore.getState().selectedDrawingConstraintId).toBeNull();

    // Selecting 'midpoint' tool stays inside Constraint submode
    useProjectStore.getState().setDrawingTool('midpoint');
    expect(useProjectStore.getState().drawingTool).toBe('midpoint');
    expect(useProjectStore.getState().drawingConstraintSubmode).toBe(true);

    // Applying 'midpoint' constraint snaps point to exact midpoint (8, 4)
    const midC = useProjectStore.getState().addDrawingConstraint({
      kind: 'midpoint',
      entityIds: [pt.id, line.id],
    });
    expect(midC).not.toBeNull();
    expect(midC!.kind).toBe('midpoint');
    const solved = useProjectStore.getState();
    expect(solved.drawingSolve.status).toBe('solved');
    expect(solved.drawingSolve.maxResidual).toBeLessThan(1e-7);
    const solvedPt = solved.drawing.points.find((p) => p.id === pt.id)!;
    expect(solvedPt.x).toBeCloseTo(8, 6);
    expect(solvedPt.y).toBeCloseTo(4, 6);

    // Round-trips cleanly via getProjectFile / loadProjectFile
    const file = useProjectStore.getState().getProjectFile();
    useProjectStore.getState().newProject();
    useProjectStore.getState().loadProjectFile(file, 'midpoint.knifeline.json', null);
    expect(
      useProjectStore.getState().drawing.constraints.some((c) => c.kind === 'midpoint'),
    ).toBe(true);
  });

  it('persists initial labelOffset in addDrawingConstraint within a single undo snapshot', () => {
    const line = useProjectStore
      .getState()
      .addDrawingLine({ x: 0, y: 0 }, { x: 18, y: 0 })!;
    const pastBefore = useProjectStore.getState().drawingPast.length;

    const created = useProjectStore.getState().addDrawingConstraint({
      kind: 'length',
      entityIds: [line.id],
      value: 18,
      labelOffset: { dx: 2.5, dy: 4.25 },
    });
    expect(created).not.toBeNull();
    expect(created!.labelOffset).toEqual({ dx: 2.5, dy: 4.25 });

    const afterAdd = useProjectStore.getState();
    expect(afterAdd.drawingPast.length).toBe(pastBefore + 1);
    expect(
      afterAdd.drawing.constraints.find((c) => c.id === created!.id)?.labelOffset,
    ).toEqual({ dx: 2.5, dy: 4.25 });

    // Single undo removes both the constraint and its initial labelOffset
    useProjectStore.getState().undoDrawing();
    expect(
      useProjectStore
        .getState()
        .drawing.constraints.some((c) => c.id === created!.id),
    ).toBe(false);

    // Redo restores the constraint with its exact initial labelOffset
    useProjectStore.getState().redoDrawing();
    expect(
      useProjectStore
        .getState()
        .drawing.constraints.find((c) => c.id === created!.id)?.labelOffset,
    ).toEqual({ dx: 2.5, dy: 4.25 });

    // Non-finite labelOffset values are safely ignored on creation
    const withNaN = useProjectStore.getState().addDrawingConstraint({
      kind: 'length',
      entityIds: [line.id],
      driven: true,
      labelOffset: { dx: Number.NaN, dy: 3 },
    });
    expect(withNaN).not.toBeNull();
    expect(withNaN!.labelOffset).toBeUndefined();

    // Selecting 'dimension' tool exits Constraint submode cleanly
    useProjectStore.getState().setDrawingConstraintSubmode(true);
    useProjectStore.getState().setDrawingTool('dimension');
    expect(useProjectStore.getState().drawingTool).toBe('dimension');
    expect(useProjectStore.getState().drawingConstraintSubmode).toBe(false);
  });

  it('end-to-end parametric reactivity: editing Drawing variable span (30" -> 42") replays permanent Assembly mate constraints so leg_2 slides +12" right with 0 interferences', () => {
    const store = useProjectStore.getState();
    store.newProject();

    // 1. Drawing variable span = 30"
    const line = useProjectStore
      .getState()
      .addDrawingLine({ x: 0, y: 0 }, { x: 30, y: 0 })!;
    useProjectStore.getState().addDrawingConstraint({
      kind: 'fix',
      entityIds: [line.p1Id],
      x: 0,
      y: 0,
    });
    useProjectStore.getState().addDrawingConstraint({
      kind: 'horizontal',
      entityIds: [line.id],
    });
    const spanConstraint = useProjectStore.getState().addDrawingConstraint({
      kind: 'length',
      entityIds: [line.id],
      value: 30,
      name: 'span',
    })!;
    expect(spanConstraint).not.toBeNull();

    // 2. Cut Script referencing Drawing variable `span`
    useProjectStore
      .getState()
      .setCutScript(
        `stock 2x4 8'\ncrosscut span as beam\ncrosscut 28" as leg\n`,
      );
    const eval30 = useProjectStore.getState().evaluation;
    expect(eval30.diagnostics).toHaveLength(0);
    expect(eval30.parts.get('beam')!.dimensions.length).toBeCloseTo(30, 4);

    // 3. Spawn leg_1 (anchor), beam, and leg_2 in Assembly
    const leg1 = useProjectStore.getState().spawnInstance('leg', [0, 0, 0])!;
    const beam = useProjectStore.getState().spawnInstance('beam', [40, 0, 0])!;
    const leg2 = useProjectStore.getState().spawnInstance('leg', [90, 0, 0])!;

    const legPart = useProjectStore.getState().evaluation.parts.get('leg')!;
    const beamPart = useProjectStore.getState().evaluation.parts.get('beam')!;
    const legPlusX = legPart.faces.find((f) => f.normal.x > 0.99)!;
    const legMinusX = legPart.faces.find((f) => f.normal.x < -0.99)!;
    const beamPlusX = beamPart.faces.find((f) => f.normal.x > 0.99)!;
    const beamMinusX = beamPart.faces.find((f) => f.normal.x < -0.99)!;

    // Permanently mate beam(-X) to leg_1(+X), and leg_2(-X) to beam(+X)
    useProjectStore.getState().addAssemblyConstraint({
      id: generateAssemblyConstraintId(),
      kind: 'mate',
      source: createFaceSignature(beam.id, beamPart, beamMinusX),
      target: createFaceSignature(leg1.id, legPart, legPlusX),
    });
    useProjectStore.getState().addAssemblyConstraint({
      id: generateAssemblyConstraintId(),
      kind: 'mate',
      source: createFaceSignature(leg2.id, legPart, legMinusX),
      target: createFaceSignature(beam.id, beamPart, beamPlusX),
    });

    const beforeEdit = useProjectStore.getState();
    const leg2BeforeX = beforeEdit.instances.find((i) => i.id === leg2.id)!
      .position[0];
    expect(
      computeAssemblyInterferences(
        beforeEdit.evaluation.parts,
        beforeEdit.instances,
      ),
    ).toEqual([]);

    // 4. Edit `span` in Drawing from 30" to 42"
    useProjectStore
      .getState()
      .updateDrawingConstraintValue(spanConstraint.id, 42);

    const afterEdit = useProjectStore.getState();
    expect(afterEdit.evaluation.parts.get('beam')!.dimensions.length).toBeCloseTo(
      42,
      4,
    );
    const leg2AfterX = afterEdit.instances.find((i) => i.id === leg2.id)!
      .position[0];
    expect(leg2AfterX - leg2BeforeX).toBeCloseTo(12, 4);

    // Every constraint is ok and assembly has ZERO interferences
    for (const c of afterEdit.assemblyConstraints) {
      expect(afterEdit.assemblyConstraintResults[c.id]?.status).toBe('ok');
    }
    expect(
      computeAssemblyInterferences(
        afterEdit.evaluation.parts,
        afterEdit.instances,
      ),
    ).toEqual([]);
  });

  it('replays permanent constraints on live anchor/child drag, Cut Script edits, reorder/swap, deleteInstance cleanup, permanent K-submode picks, undo/redo, and save/load', () => {
    const store = useProjectStore.getState();
    store.newProject();
    useProjectStore
      .getState()
      .setCutScript(`stock 2x4 8'\ncrosscut 20" as block\n`);

    const a = useProjectStore.getState().spawnInstance('block', [0, 0, 0])!;
    const b = useProjectStore.getState().spawnInstance('block', [50, 0, 0])!;
    const part = useProjectStore.getState().evaluation.parts.get('block')!;
    const plusX = part.faces.find((f) => f.normal.x > 0.99)!;
    const minusX = part.faces.find((f) => f.normal.x < -0.99)!;

    // Entering Constraint submode clears selectedInstanceId
    useProjectStore.getState().selectInstance(a.id);
    expect(useProjectStore.getState().selectedInstanceId).toBe(a.id);
    useProjectStore.getState().setAssemblyConstraintSubmode(true);
    expect(useProjectStore.getState().assemblyConstraintSubmode).toBe(true);
    expect(useProjectStore.getState().selectedInstanceId).toBeNull();

    // Picking permanent mate via setAssemblyTool records permanent constraint on 2nd face click
    useProjectStore.getState().setAssemblyTool('mate', { permanent: true });
    expect(useProjectStore.getState().assemblyToolIsPermanent).toBe(true);
    useProjectStore.getState().pickFace(b.id, minusX.id);
    useProjectStore.getState().pickFace(a.id, plusX.id);

    let st = useProjectStore.getState();
    expect(st.activeTool).toBeNull();
    expect(st.assemblyToolIsPermanent).toBe(false);
    expect(st.assemblyConstraintSubmode).toBe(false);
    expect(st.assemblyConstraints).toHaveLength(1);
    const cId = st.assemblyConstraints[0].id;
    expect(st.assemblyConstraintResults[cId]?.status).toBe('ok');
    expect(st.instances.find((i) => i.id === b.id)!.position[0]).toBeCloseTo(
      20,
      4,
    );

    // Dragging anchor A by +10 on X pulls child B live by +10 on X
    useProjectStore.getState().updateInstanceTransform(a.id, {
      position: [10, 0.75, 0],
    });
    st = useProjectStore.getState();
    expect(st.instances.find((i) => i.id === b.id)!.position[0]).toBeCloseTo(
      30,
      4,
    );

    // Dragging child B by (+5 X, +4 Z) keeps it locked to A's mate plane (X=30) while sliding along Z=4!
    useProjectStore.getState().updateInstanceTransform(b.id, {
      position: [35, 0.75, 4],
    });
    st = useProjectStore.getState();
    const bAfterSlide = st.instances.find((i) => i.id === b.id)!;
    expect(bAfterSlide.position[0]).toBeCloseTo(30, 4);
    expect(bAfterSlide.position[2]).toBeCloseTo(4, 4);

    // Swap constraint direction: now A moves onto B
    useProjectStore.getState().swapAssemblyConstraintDirection(cId);
    st = useProjectStore.getState();
    const swappedFirst = st.assemblyConstraints[0];
    expect(swappedFirst.kind).toBe('mate');
    if (swappedFirst.kind !== 'fix') {
      expect(swappedFirst.source.instanceId).toBe(a.id);
      expect(swappedFirst.target.instanceId).toBe(b.id);
    }

    // Move B to X=50 -> now A follows B to X=30!
    useProjectStore.getState().updateInstanceTransform(b.id, {
      position: [50, 0.75, 4],
    });
    st = useProjectStore.getState();
    expect(st.instances.find((i) => i.id === a.id)!.position[0]).toBeCloseTo(
      30,
      4,
    );

    // Edit Cut Script to grow block from 20" to 26" -> A automatically adjusts by -6" to keep mating B!
    useProjectStore
      .getState()
      .setCutScript(`stock 2x4 8'\ncrosscut 26" as block\n`);
    st = useProjectStore.getState();
    expect(st.instances.find((i) => i.id === a.id)!.position[0]).toBeCloseTo(
      24,
      4,
    );

    // Round-trip through getProjectFile / loadProjectFile preserves constraints
    const exported = useProjectStore.getState().getProjectFile();
    expect(exported.assembly.constraints).toHaveLength(1);
    useProjectStore.getState().newProject();
    expect(useProjectStore.getState().assemblyConstraints).toEqual([]);
    useProjectStore
      .getState()
      .loadProjectFile(exported, 'constrained.knifeline.json', null);
    expect(useProjectStore.getState().assemblyConstraints).toHaveLength(1);
    expect(
      useProjectStore.getState().assemblyConstraintResults[cId]?.status,
    ).toBe('ok');

    // Add a 2nd constraint (flush top) and verify moveAssemblyConstraint reorder + hovered state + undo/redo
    const topFace = useProjectStore
      .getState()
      .evaluation.parts.get('block')!
      .faces.find((f) => f.normal.y > 0.99)!;
    const c2Id = generateAssemblyConstraintId();
    useProjectStore.getState().addAssemblyConstraint({
      id: c2Id,
      kind: 'flush',
      source: createFaceSignature(
        a.id,
        useProjectStore.getState().evaluation.parts.get('block')!,
        topFace,
      ),
      target: createFaceSignature(
        b.id,
        useProjectStore.getState().evaluation.parts.get('block')!,
        topFace,
      ),
    });
    expect(
      useProjectStore.getState().assemblyConstraints.map((c) => c.id),
    ).toEqual([cId, c2Id]);

    useProjectStore.getState().setHoveredAssemblyConstraintId(c2Id);
    expect(useProjectStore.getState().hoveredAssemblyConstraintId).toBe(c2Id);

    useProjectStore.getState().moveAssemblyConstraint(c2Id, 'up');
    expect(
      useProjectStore.getState().assemblyConstraints.map((c) => c.id),
    ).toEqual([c2Id, cId]);

    // Undo reorder restores [cId, c2Id]
    useProjectStore.getState().undoAssembly();
    expect(
      useProjectStore.getState().assemblyConstraints.map((c) => c.id),
    ).toEqual([cId, c2Id]);
    // Redo reorder puts [c2Id, cId] back
    useProjectStore.getState().redoAssembly();
    expect(
      useProjectStore.getState().assemblyConstraints.map((c) => c.id),
    ).toEqual([c2Id, cId]);

    // deleteInstance removes referencing constraints cleanly & clears hovered ID, and Undo restores both!
    useProjectStore.getState().deleteInstance(b.id);
    st = useProjectStore.getState();
    expect(st.instances.some((i) => i.id === b.id)).toBe(false);
    expect(st.assemblyConstraints).toEqual([]);
    expect(st.hoveredAssemblyConstraintId).toBeNull();

    useProjectStore.getState().undoAssembly();
    st = useProjectStore.getState();
    expect(st.instances.some((i) => i.id === b.id)).toBe(true);
    expect(st.assemblyConstraints).toHaveLength(2);

    // deleteAssemblyConstraint removes one constraint cleanly
    useProjectStore.getState().deleteAssemblyConstraint(c2Id);
    expect(
      useProjectStore.getState().assemblyConstraints.map((c) => c.id),
    ).toEqual([cId]);

    // setMode clears assemblyConstraintSubmode and assemblyToolIsPermanent
    useProjectStore.getState().setAssemblyConstraintSubmode(true);
    useProjectStore.getState().setAssemblyTool('flush', { permanent: true });
    useProjectStore.getState().setMode('cut-editor');
    expect(useProjectStore.getState().assemblyConstraintSubmode).toBe(false);
    expect(useProjectStore.getState().assemblyToolIsPermanent).toBe(false);
  });

  it('replays converged permanent constraints on undoAssembly/redoAssembly after a Cut Script dimension edit', () => {
    const store = useProjectStore.getState();
    store.newProject();
    useProjectStore
      .getState()
      .setCutScript(`stock 2x4 8'\ncrosscut 20" as block\n`);

    const a = useProjectStore.getState().spawnInstance('block', [0, 0, 0])!;
    const b = useProjectStore.getState().spawnInstance('block', [50, 0, 0])!;
    const part20 = useProjectStore.getState().evaluation.parts.get('block')!;
    const plusX = part20.faces.find((f) => f.normal.x > 0.99)!;
    const minusX = part20.faces.find((f) => f.normal.x < -0.99)!;

    // Permanently mate B(-X) onto A(+X) -> A at 0, B at 20
    const cid = generateAssemblyConstraintId();
    useProjectStore.getState().addAssemblyConstraint({
      id: cid,
      kind: 'mate',
      source: createFaceSignature(b.id, part20, minusX),
      target: createFaceSignature(a.id, part20, plusX),
    });
    expect(
      useProjectStore.getState().instances.find((i) => i.id === b.id)!
        .position[0],
    ).toBeCloseTo(20, 4);

    // Move anchor A to X=10 (captures snapshot with A=0, B=20 for 20" block; now A=10, B=30)
    useProjectStore.getState().updateInstanceTransform(a.id, {
      position: [10, 0.75, 0],
    });
    expect(
      useProjectStore.getState().instances.find((i) => i.id === b.id)!
        .position[0],
    ).toBeCloseTo(30, 4);

    // Edit Cut Script to lengthen block from 20" to 26" -> A=10, B=36
    useProjectStore
      .getState()
      .setCutScript(`stock 2x4 8'\ncrosscut 26" as block\n`);
    expect(
      useProjectStore.getState().instances.find((i) => i.id === b.id)!
        .position[0],
    ).toBeCloseTo(36, 4);

    // Undo Assembly move -> restores A=0 and replays mate onto 26" block so B=26 (zero interference!)
    useProjectStore.getState().undoAssembly();
    const afterUndo = useProjectStore.getState();
    expect(afterUndo.instances.find((i) => i.id === a.id)!.position[0]).toBeCloseTo(
      0,
      4,
    );
    expect(afterUndo.instances.find((i) => i.id === b.id)!.position[0]).toBeCloseTo(
      26,
      4,
    );
    expect(afterUndo.assemblyConstraintResults[cid]?.status).toBe('ok');
    expect(
      computeAssemblyInterferences(
        afterUndo.evaluation.parts,
        afterUndo.instances,
      ),
    ).toEqual([]);

    // Redo Assembly move -> restores A=10 and keeps B=36 with zero interference
    useProjectStore.getState().redoAssembly();
    const afterRedo = useProjectStore.getState();
    expect(afterRedo.instances.find((i) => i.id === a.id)!.position[0]).toBeCloseTo(
      10,
      4,
    );
    expect(afterRedo.instances.find((i) => i.id === b.id)!.position[0]).toBeCloseTo(
      36,
      4,
    );
    expect(
      computeAssemblyInterferences(
        afterRedo.evaluation.parts,
        afterRedo.instances,
      ),
    ).toEqual([]);
  });

  it('sets, deduplicates, removes, undoes/redoes, and auto-prunes drawing regionDepths on line deletion', () => {
    const store = useProjectStore.getState();
    store.newProject();

    const rect = useProjectStore.getState().addDrawingRectangle(0, 0, 12, 4);
    const [lBottom, lRight, lTop, lLeft] = rect.lineIds;
    const unsortedEdges = [lLeft, lBottom, lTop, lRight];
    const sortedEdges = [...unsortedEdges].sort();

    // Set partial pocket depth (with unsorted edgeIds -> canonicalized & sorted)
    const created = useProjectStore
      .getState()
      .setDrawingRegionDepth(unsortedEdges, 0.375, 'dado_d');
    expect(created).not.toBeNull();
    expect(created!.edgeIds).toEqual(sortedEdges);
    expect(created!.depth).toBe(0.375);
    expect(created!.varName).toBe('dado_d');
    expect(useProjectStore.getState().isDirty).toBe(true);
    expect(useProjectStore.getState().drawing.regionDepths).toHaveLength(1);

    // Setting again on the same loop (different order) deduplicates in place
    const updated = useProjectStore
      .getState()
      .setDrawingRegionDepth([lRight, lTop, lBottom, lLeft], 'through');
    expect(updated).not.toBeNull();
    expect(updated!.id).toBe(created!.id);
    expect(updated!.depth).toBe('through');
    expect(updated!.varName).toBeUndefined();
    expect(useProjectStore.getState().drawing.regionDepths).toHaveLength(1);

    // Undo restores partial depth 0.375 + varName; Redo restores 'through'
    useProjectStore.getState().undoDrawing();
    expect(useProjectStore.getState().drawing.regionDepths?.[0]).toMatchObject({
      id: created!.id,
      depth: 0.375,
      varName: 'dado_d',
    });
    useProjectStore.getState().redoDrawing();
    expect(useProjectStore.getState().drawing.regionDepths?.[0]).toMatchObject({
      id: created!.id,
      depth: 'through',
    });

    // Deleting one line in the loop auto-prunes the regionDepth (and undo restores both!)
    useProjectStore.getState().setDrawingSelectedIds([lTop]);
    useProjectStore.getState().deleteSelectedDrawingEntities();
    expect(useProjectStore.getState().drawing.regionDepths).toEqual([]);

    useProjectStore.getState().undoDrawing();
    expect(useProjectStore.getState().drawing.regionDepths).toHaveLength(1);

    // Explicit removeDrawingRegionDepth removes it and supports undo
    useProjectStore.getState().removeDrawingRegionDepth(created!.id);
    expect(useProjectStore.getState().drawing.regionDepths).toEqual([]);
    useProjectStore.getState().undoDrawing();
    expect(useProjectStore.getState().drawing.regionDepths).toHaveLength(1);
  });

  it('supports muteLintRule, unmuteAllLintRules, and persists mutedLintRules across save/load', () => {
    const store = useProjectStore.getState();
    store.setCutScript(`stock 2x4 8'\ncrosscut 24" miter 55 as brace\n`);

    const beforeMute = useProjectStore.getState();
    expect(
      beforeMute.evaluation.diagnostics.some(
        (d) => d.code === 'miter-exceeds-saw-stop',
      ),
    ).toBe(true);
    expect(
      beforeMute.evaluation.diagnostics.some(
        (d) => d.code === 'crosscut-exceeds-saw-width',
      ),
    ).toBe(true);

    // Muting one rule suppresses only that rule and marks dirty
    beforeMute.muteLintRule('miter-exceeds-saw-stop');
    const afterMute = useProjectStore.getState();
    expect(afterMute.settings.mutedLintRules).toEqual(['miter-exceeds-saw-stop']);
    expect(
      afterMute.evaluation.diagnostics.some(
        (d) => d.code === 'miter-exceeds-saw-stop',
      ),
    ).toBe(false);
    expect(
      afterMute.evaluation.diagnostics.some(
        (d) => d.code === 'crosscut-exceeds-saw-width',
      ),
    ).toBe(true);

    // Round-trip through getProjectFile -> loadProjectFile preserves mutedLintRules
    const saved = afterMute.getProjectFile();
    expect(saved.settings.mutedLintRules).toEqual(['miter-exceeds-saw-stop']);
    useProjectStore.getState().newProject();
    expect(useProjectStore.getState().settings.mutedLintRules).toBeUndefined();

    useProjectStore.getState().loadProjectFile(saved, 'muted.knifeline.json', null);
    const reloaded = useProjectStore.getState();
    expect(reloaded.settings.mutedLintRules).toEqual(['miter-exceeds-saw-stop']);
    expect(
      reloaded.evaluation.diagnostics.some(
        (d) => d.code === 'miter-exceeds-saw-stop',
      ),
    ).toBe(false);

    // Resetting all muted rules restores all shop warnings
    reloaded.unmuteAllLintRules();
    const afterReset = useProjectStore.getState();
    expect(afterReset.settings.mutedLintRules).toBeUndefined();
    expect(
      afterReset.evaluation.diagnostics.some(
        (d) => d.code === 'miter-exceeds-saw-stop',
      ),
    ).toBe(true);
  });

  it('keeps assemblyHealth and hoveredAssemblyHealthId synced across transforms, undo/redo, delete, and newProject', () => {
    const initial = useProjectStore.getState();
    // Default Sawhorse project has 0 errors and 0 warnings
    expect(initial.assemblyHealth.errorCount).toBe(0);
    expect(initial.assemblyHealth.warningCount).toBe(0);
    expect(initial.hoveredAssemblyHealthId).toBeNull();

    // Start a fresh 2-board assembly to test live sync
    initial.newProject();
    expect(useProjectStore.getState().assemblyHealth.issues).toEqual([]);

    useProjectStore
      .getState()
      .setCutScript(`stock 2x4 8'\ncrosscut 20" as board\n`);
    const a = useProjectStore.getState().spawnInstance('board', [0, 0.75, 0]);
    const b = useProjectStore.getState().spawnInstance('board', [30, 0.75, 0]);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(useProjectStore.getState().assemblyHealth.errorCount).toBe(0);
    expect(useProjectStore.getState().assemblyHealth.warningCount).toBe(0);

    // Move B to overlap A -> A1 interference error appears immediately
    useProjectStore
      .getState()
      .updateInstanceTransform(b!.id, { position: [5, 0.75, 0] }, true);
    const withOverlap = useProjectStore.getState();
    expect(withOverlap.assemblyHealth.errorCount).toBe(1);
    const overlapIssue = withOverlap.assemblyHealth.issues.find(
      (i) => i.code === 'interference',
    );
    expect(overlapIssue).toBeDefined();

    // Set hoveredAssemblyHealthId to that issue
    withOverlap.setHoveredAssemblyHealthId(overlapIssue!.id);
    expect(useProjectStore.getState().hoveredAssemblyHealthId).toBe(
      overlapIssue!.id,
    );

    // Undo clears the interference AND clears stale hoveredAssemblyHealthId
    useProjectStore.getState().undoAssembly();
    const afterUndo = useProjectStore.getState();
    expect(afterUndo.assemblyHealth.errorCount).toBe(0);
    expect(afterUndo.hoveredAssemblyHealthId).toBeNull();

    // Redo restores the interference error
    useProjectStore.getState().redoAssembly();
    expect(useProjectStore.getState().assemblyHealth.errorCount).toBe(1);

    // Lift B into mid-air disconnected from A -> A2 floating-part warning
    useProjectStore
      .getState()
      .updateInstanceTransform(b!.id, { position: [30, 10, 0] }, true);
    const floating = useProjectStore.getState();
    expect(floating.assemblyHealth.errorCount).toBe(0);
    expect(floating.assemblyHealth.warningCount).toBe(1);
    expect(
      floating.assemblyHealth.issues.some((i) => i.code === 'floating-part'),
    ).toBe(true);

    // dropSelectedToFloor drops B back onto floor -> warning resolves
    floating.selectInstance(b!.id);
    useProjectStore.getState().dropSelectedToFloor();
    expect(useProjectStore.getState().assemblyHealth.warningCount).toBe(0);

    // Deleting instance syncs cleanly
    useProjectStore.getState().deleteInstance(b!.id);
    expect(useProjectStore.getState().assemblyHealth.errorCount).toBe(0);
    expect(useProjectStore.getState().assemblyHealth.warningCount).toBe(0);

    // setDrawingConstraintName re-evaluates cutScript and syncs assemblyHealth immediately
    useProjectStore.getState().newProject();
    const line = useProjectStore
      .getState()
      .addDrawingLine({ x: 0, y: 0 }, { x: 24, y: 0 });
    expect(line).not.toBeNull();
    const lenConstraint = useProjectStore.getState().addDrawingConstraint({
      kind: 'length',
      entityIds: [line!.id],
      value: 24,
    });
    expect(lenConstraint).not.toBeNull();
    // Script uses fallback 10" when `beam_l` is not yet defined, or 24" once named `beam_l`
    useProjectStore
      .getState()
      .setCutScript(`stock 2x4 8'\ncrosscut beam_l as plank\n`);
    // Before naming `beam_l`, fall back to a valid script with 10" plank, spawn 2 planks 14" apart (no overlap)
    useProjectStore
      .getState()
      .setCutScript(`stock 2x4 8'\ncrosscut 10" as plank\n`);
    const p1 = useProjectStore.getState().spawnInstance('plank', [0, 0.75, 0]);
    const p2 = useProjectStore.getState().spawnInstance('plank', [14, 0.75, 0]);
    expect(p1).not.toBeNull();
    expect(p2).not.toBeNull();
    expect(useProjectStore.getState().assemblyHealth.errorCount).toBe(0);

    // Switch script to reference `beam_l` (currently undefined -> cached 10" planks still non-overlapping)
    useProjectStore
      .getState()
      .setCutScript(`stock 2x4 8'\ncrosscut beam_l as plank\n`);
    expect(useProjectStore.getState().assemblyHealth.errorCount).toBe(0);

    // Naming the 24" drawing constraint `beam_l` grows both planks to 24" (centers 14" apart -> 10" overlap!)
    const renameRes = useProjectStore
      .getState()
      .setDrawingConstraintName(lenConstraint!.id, 'beam_l');
    expect(renameRes.ok).toBe(true);
    expect(useProjectStore.getState().assemblyHealth.errorCount).toBe(1);
    expect(
      useProjectStore
        .getState()
        .assemblyHealth.issues.some((i) => i.code === 'interference'),
    ).toBe(true);
  });

  it('persists app-wide shopPreferences in localStorage, live-reevaluates warnings, and seeds newProject kerf', () => {
    const storageMap = new Map<string, string>();
    const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storageMap.set(k, v);
        },
        removeItem: (k: string) => {
          storageMap.delete(k);
        },
        clear: () => {
          storageMap.clear();
        },
      },
    });

    try {
      useProjectStore.getState().resetProject();
      expect(useProjectStore.getState().shopPreferences).toEqual(
        DEFAULT_SHOP_PREFERENCES,
      );

      // Script with 52° miter triggers miter-exceeds-saw-stop under default 45° stop
      useProjectStore
        .getState()
        .setCutScript(`stock 2x4 8'\ncrosscut 24" miter 52 as brace\n`);
      expect(
        useProjectStore
          .getState()
          .evaluation.diagnostics.some((d) => d.code === 'miter-exceeds-saw-stop'),
      ).toBe(true);

      // Mark clean via loadProjectFile so we can verify updateShopPreferences does NOT dirty project
      const savedFile = useProjectStore.getState().getProjectFile();
      useProjectStore
        .getState()
        .loadProjectFile(savedFile, 'test.knifeline.json', null);
      expect(useProjectStore.getState().isDirty).toBe(false);

      // Updating shopPreferences persists to localStorage and live-reevaluates warnings without dirtying
      useProjectStore.getState().updateShopPreferences({
        miterStopMaxDeg: 60,
        defaultKerf: 0.09375,
      });
      expect(useProjectStore.getState().isDirty).toBe(false);
      expect(useProjectStore.getState().shopPreferences.miterStopMaxDeg).toBe(60);
      expect(useProjectStore.getState().shopPreferences.defaultKerf).toBeCloseTo(
        0.09375,
        6,
      );
      expect(
        useProjectStore
          .getState()
          .evaluation.diagnostics.some((d) => d.code === 'miter-exceeds-saw-stop'),
      ).toBe(false);

      // Stored in localStorage under canonical key
      const raw = storageMap.get(SHOP_PREFERENCES_STORAGE_KEY);
      expect(raw).toBeTruthy();
      expect(JSON.parse(raw!).miterStopMaxDeg).toBe(60);

      // Per-project settings.kerf stays unchanged on current project, while newProject() uses defaultKerf
      expect(useProjectStore.getState().settings.kerf).toBeCloseTo(0.125, 6);
      useProjectStore.getState().newProject();
      expect(useProjectStore.getState().settings.kerf).toBeCloseTo(0.09375, 6);

      // Reloading a project file with custom kerf preserves that project's kerf
      useProjectStore
        .getState()
        .loadProjectFile(savedFile, 'test.knifeline.json', null);
      expect(useProjectStore.getState().settings.kerf).toBeCloseTo(0.125, 6);

      // Corrupt localStorage falls back safely on fresh initialization
      storageMap.set(SHOP_PREFERENCES_STORAGE_KEY, '{not-valid-json');
      useProjectStore.getState().resetProject();
      expect(useProjectStore.getState().shopPreferences).toEqual(
        DEFAULT_SHOP_PREFERENCES,
      );

      // resetShopPreferences restores defaults and re-triggers warning live
      useProjectStore
        .getState()
        .setCutScript(`stock 2x4 8'\ncrosscut 24" miter 52 as brace\n`);
      useProjectStore.getState().updateShopPreferences({ miterStopMaxDeg: 60 });
      expect(
        useProjectStore
          .getState()
          .evaluation.diagnostics.some((d) => d.code === 'miter-exceeds-saw-stop'),
      ).toBe(false);
      useProjectStore.getState().resetShopPreferences();
      expect(useProjectStore.getState().shopPreferences).toEqual(
        DEFAULT_SHOP_PREFERENCES,
      );
      expect(
        useProjectStore
          .getState()
          .evaluation.diagnostics.some((d) => d.code === 'miter-exceeds-saw-stop'),
      ).toBe(true);
    } finally {
      if (prevStorage) {
        Object.defineProperty(globalThis, 'localStorage', prevStorage);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
      useProjectStore.getState().resetProject();
    }
  });

  it('tracks session-only camera states across mode switches without persisting to ProjectFile and resets on project transitions', () => {
    useProjectStore.getState().resetProject();
    expect(useProjectStore.getState().cutEditorCamera).toBeNull();
    expect(useProjectStore.getState().assemblyCamera).toBeNull();
    expect(useProjectStore.getState().drawingCamera).toBeNull();

    useProjectStore.getState().setCutEditorCamera({
      position: [12, 24, 36],
      target: [1, 2, 3],
      projection: 'perspective',
    });
    useProjectStore.getState().setAssemblyCamera({
      position: [-40, 30, 50],
      target: [0, 10, 0],
      projection: 'orthographic',
    });
    useProjectStore.getState().setDrawingCamera({
      panX: 120,
      panY: -45,
      zoom: 1.75,
    });

    // Preserved across mode switches
    useProjectStore.getState().setMode('assembly');
    useProjectStore.getState().setMode('drawing');
    useProjectStore.getState().setMode('cut-editor');
    expect(useProjectStore.getState().cutEditorCamera).toEqual({
      position: [12, 24, 36],
      target: [1, 2, 3],
      projection: 'perspective',
    });
    expect(useProjectStore.getState().assemblyCamera).toEqual({
      position: [-40, 30, 50],
      target: [0, 10, 0],
      projection: 'orthographic',
    });
    expect(useProjectStore.getState().drawingCamera).toEqual({
      panX: 120,
      panY: -45,
      zoom: 1.75,
    });

    // NOT written to ProjectFile
    const file = useProjectStore.getState().getProjectFile();
    expect('cutEditorCamera' in file).toBe(false);
    expect('assemblyCamera' in file).toBe(false);
    expect('drawingCamera' in file).toBe(false);

    // Reset to null on loadProjectFile
    useProjectStore
      .getState()
      .loadProjectFile(file, 'reloaded.knifeline.json', null);
    expect(useProjectStore.getState().cutEditorCamera).toBeNull();
    expect(useProjectStore.getState().assemblyCamera).toBeNull();
    expect(useProjectStore.getState().drawingCamera).toBeNull();

    // Reset to null on newProject
    useProjectStore.getState().setCutEditorCamera({
      position: [5, 5, 5],
      target: [0, 0, 0],
    });
    useProjectStore.getState().setAssemblyCamera({
      position: [6, 6, 6],
      target: [0, 0, 0],
    });
    useProjectStore.getState().setDrawingCamera({ panX: 1, panY: 2, zoom: 3 });
    useProjectStore.getState().newProject();
    expect(useProjectStore.getState().cutEditorCamera).toBeNull();
    expect(useProjectStore.getState().assemblyCamera).toBeNull();
    expect(useProjectStore.getState().drawingCamera).toBeNull();
  });

  it('uses nearest parallel mode (storing resolved parallelMode) and lockedNormals when adding a second constraint', () => {
    useProjectStore.getState().newProject();
    useProjectStore
      .getState()
      .setCutScript(`stock 2x4 8'\ncrosscut 24" as board\n`);
    const board = useProjectStore.getState().evaluation.parts.get('board')!;
    const topFace = board.faces.find((f) => f.normal.y > 0.99)!;
    const frontFace = board.faces.find((f) => f.normal.z > 0.99)!;
    const rightFace = board.faces.find((f) => f.normal.x > 0.99)!;

    const target = useProjectStore.getState().spawnInstance('board', [0, 0.75, 0])!;
    const moving = useProjectStore.getState().spawnInstance('board', [30, 0.75, 0])!;

    // 1. Permanent parallel on already co-directional top faces -> stores parallelMode: 'codirectional' and never flips!
    useProjectStore.getState().setActiveTool('parallel', { permanent: true });
    useProjectStore.getState().pickFace(moving.id, topFace.id);
    useProjectStore.getState().pickFace(target.id, topFace.id);

    const stateAfterPar = useProjectStore.getState();
    expect(stateAfterPar.assemblyConstraints).toHaveLength(1);
    const parC = stateAfterPar.assemblyConstraints[0];
    expect(parC.kind).toBe('parallel');
    if (parC.kind === 'parallel') {
      expect(parC.parallelMode).toBe('codirectional');
    }
    const movingAfterPar = stateAfterPar.instances.find((i) => i.id === moving.id)!;
    expect(getWorldFaceFrame(topFace, movingAfterPar).normal.y).toBeCloseTo(1, 5);

    // 2. Now constrain front face flush (+Z), then apply one-shot mate on rightFace -> rightFace (180° flip).
    // Because frontFace (+Z) is locked by permanent constraint, the 180° flip rotates around +Z
    // instead of world Y, keeping frontFace flush (+Z)!
    useProjectStore.getState().deleteAssemblyConstraint(parC.id);
    useProjectStore.getState().setActiveTool('flush', { permanent: true });
    useProjectStore.getState().pickFace(moving.id, frontFace.id);
    useProjectStore.getState().pickFace(target.id, frontFace.id);

    useProjectStore.getState().setActiveTool('mate', { permanent: true });
    useProjectStore.getState().pickFace(moving.id, rightFace.id);
    useProjectStore.getState().pickFace(target.id, rightFace.id);

    const finalState = useProjectStore.getState();
    const finalMoving = finalState.instances.find((i) => i.id === moving.id)!;
    expect(getWorldFaceFrame(frontFace, finalMoving).normal.z).toBeCloseTo(1, 5);
    expect(getWorldFaceFrame(rightFace, finalMoving).normal.x).toBeCloseTo(-1, 5);
    expect(
      Object.values(finalState.assemblyConstraintResults).every(
        (r) => r.status === 'ok',
      ),
    ).toBe(true);
  });

  it('supports Fix constraints: toggleInstanceFixed, applyFixToolToInstance, manual reposition of fixed anchor, permanent pick orientation, both-fixed conflict, delete pruning, and undo/redo', () => {
    useProjectStore.getState().newProject();
    useProjectStore
      .getState()
      .setCutScript(`stock 2x4 8'\ncrosscut 20" as block\n`);
    const part = useProjectStore.getState().evaluation.parts.get('block')!;
    const plusX = part.faces.find((f) => f.normal.x > 0.99)!;
    const minusX = part.faces.find((f) => f.normal.x < -0.99)!;
    const topFace = part.faces.find((f) => f.normal.y > 0.99)!;

    const a = useProjectStore.getState().spawnInstance('block', [0, 0.75, 0])!;
    const b = useProjectStore.getState().spawnInstance('block', [50, 0.75, 0])!;
    const c = useProjectStore.getState().spawnInstance('block', [100, 0.75, 0])!;

    // 1. toggleInstanceFixed fixes A without duplicates and records ok status
    expect(useProjectStore.getState().isInstanceFixed(a.id)).toBe(false);
    useProjectStore.getState().toggleInstanceFixed(a.id);
    expect(useProjectStore.getState().isInstanceFixed(a.id)).toBe(true);
    expect(
      useProjectStore
        .getState()
        .assemblyConstraints.filter((cn) => cn.kind === 'fix'),
    ).toHaveLength(1);

    // Direct addAssemblyConstraint with duplicate fix for A is ignored (at most 1 fix per instance)
    useProjectStore.getState().addAssemblyConstraint({
      id: generateAssemblyConstraintId(),
      kind: 'fix',
      instanceId: a.id,
    });
    expect(
      useProjectStore
        .getState()
        .assemblyConstraints.filter((cn) => cn.kind === 'fix'),
    ).toHaveLength(1);

    // swapAssemblyConstraintDirection on a fix constraint is a safe no-op
    const fixId = useProjectStore.getState().assemblyConstraints[0].id;
    const pastLenBeforeSwap = useProjectStore.getState().past.length;
    useProjectStore.getState().swapAssemblyConstraintDirection(fixId);
    expect(useProjectStore.getState().past.length).toBe(pastLenBeforeSwap);

    // 2. Permanent mate where Pick A is FIXED (a) and Pick B is UNFIXED (b):
    //    a stays stationary at X=0, b moves to X=20, and constraint is oriented b -> a!
    const aPosBefore = [
      ...useProjectStore.getState().instances.find((i) => i.id === a.id)!
        .position,
    ];
    useProjectStore.getState().setAssemblyConstraintSubmode(true);
    useProjectStore.getState().setActiveTool('mate', { permanent: true });
    useProjectStore.getState().pickFace(a.id, plusX.id);
    useProjectStore.getState().pickFace(b.id, minusX.id);

    let st = useProjectStore.getState();
    expect(st.activeTool).toBeNull();
    expect(st.assemblyConstraintSubmode).toBe(false);
    expect(st.instances.find((i) => i.id === a.id)!.position).toEqual(
      aPosBefore,
    );
    expect(st.instances.find((i) => i.id === b.id)!.position[0]).toBeCloseTo(
      20,
      4,
    );
    const mateC = st.assemblyConstraints.find((cn) => cn.kind === 'mate')!;
    expect(mateC).toBeDefined();
    if (mateC.kind === 'mate') {
      expect(mateC.source.instanceId).toBe(b.id);
      expect(mateC.target.instanceId).toBe(a.id);
    }

    // 3. Manual transform on fixed anchor A IS allowed and drags dependent part B along on replay!
    useProjectStore.getState().updateInstanceTransform(a.id, {
      position: [15, 0.75, 0],
    });
    st = useProjectStore.getState();
    expect(st.instances.find((i) => i.id === a.id)!.position[0]).toBeCloseTo(
      15,
      4,
    );
    expect(st.instances.find((i) => i.id === b.id)!.position[0]).toBeCloseTo(
      35,
      4,
    );

    // 4. applyFixToolToInstance via K -> I fixes C and exits fix tool cleanly
    useProjectStore.getState().setAssemblyConstraintSubmode(true);
    useProjectStore.getState().setActiveTool('fix', { permanent: true });
    expect(useProjectStore.getState().activeTool).toBe('fix');
    expect(useProjectStore.getState().assemblyToolIsPermanent).toBe(true);
    useProjectStore.getState().applyFixToolToInstance(c.id);
    st = useProjectStore.getState();
    expect(st.isInstanceFixed(c.id)).toBe(true);
    expect(st.activeTool).toBeNull();
    expect(st.assemblyToolIsPermanent).toBe(false);
    expect(st.assemblyConstraintSubmode).toBe(false);

    // 5. Permanent mate between TWO fixed parts (A at X=15, C at X=100):
    //    Neither moves, constraint is appended, and replay records 'conflict'!
    const aPosPreConflict = [
      ...st.instances.find((i) => i.id === a.id)!.position,
    ];
    const cPosPreConflict = [
      ...st.instances.find((i) => i.id === c.id)!.position,
    ];
    useProjectStore.getState().setAssemblyConstraintSubmode(true);
    useProjectStore.getState().setActiveTool('mate', { permanent: true });
    useProjectStore.getState().pickFace(a.id, plusX.id);
    useProjectStore.getState().pickFace(c.id, minusX.id);

    st = useProjectStore.getState();
    expect(st.instances.find((i) => i.id === a.id)!.position).toEqual(
      aPosPreConflict,
    );
    expect(st.instances.find((i) => i.id === c.id)!.position).toEqual(
      cPosPreConflict,
    );
    const conflictMate = st.assemblyConstraints[st.assemblyConstraints.length - 1];
    expect(st.assemblyConstraintResults[conflictMate.id]?.status).toBe(
      'conflict',
    );

    // Satisfied constraint between two fixed parts (A and C both at Y=0.75 -> flush top) records 'ok' with zero move
    useProjectStore.getState().setAssemblyConstraintSubmode(true);
    useProjectStore.getState().setActiveTool('flush', { permanent: true });
    useProjectStore.getState().pickFace(a.id, topFace.id);
    useProjectStore.getState().pickFace(c.id, topFace.id);
    st = useProjectStore.getState();
    const okFlush = st.assemblyConstraints[st.assemblyConstraints.length - 1];
    expect(st.assemblyConstraintResults[okFlush.id]?.status).toBe('ok');

    // 6. Permanent mate-edge where Pick A is fixed (A) and Pick B is unfixed (B):
    //    A stays stationary, B moves, constraint stored as source=B -> target=A
    const edges = extractPartEdges(part);
    const edgeFront = edges.find(
      (e) =>
        Math.abs(e.direction.x) > 0.99 &&
        e.midpoint.y > 0.5 &&
        e.midpoint.z > 1.0,
    )!;
    const edgeBack = edges.find(
      (e) =>
        Math.abs(e.direction.x) > 0.99 &&
        e.midpoint.y > 0.5 &&
        e.midpoint.z < -1.0,
    )!;
    useProjectStore.getState().updateInstanceTransform(b.id, {
      position: [35, 0.75, 10],
    });
    const aPosBeforeEdge = [
      ...useProjectStore.getState().instances.find((i) => i.id === a.id)!
        .position,
    ];
    useProjectStore.getState().setAssemblyConstraintSubmode(true);
    useProjectStore.getState().setActiveTool('mate', { permanent: true });
    useProjectStore.getState().pickEdge(a.id, edgeFront.id);
    useProjectStore.getState().pickEdge(b.id, edgeBack.id);
    st = useProjectStore.getState();
    expect(st.instances.find((i) => i.id === a.id)!.position).toEqual(
      aPosBeforeEdge,
    );
    const edgeC = st.assemblyConstraints.find((cn) => cn.kind === 'mate-edge')!;
    expect(edgeC).toBeDefined();
    if (edgeC.kind === 'mate-edge') {
      expect(edgeC.source.instanceId).toBe(b.id);
      expect(edgeC.target.instanceId).toBe(a.id);
    }

    // 7. Deleting fixed instance C prunes its fix constraint (and all constraints referencing C),
    //    and undo restores both C and its fix constraint!
    useProjectStore.getState().deleteInstance(c.id);
    st = useProjectStore.getState();
    expect(st.isInstanceFixed(c.id)).toBe(false);
    expect(
      st.assemblyConstraints.some(
        (cn) => cn.kind === 'fix' && cn.instanceId === c.id,
      ),
    ).toBe(false);

    useProjectStore.getState().undoAssembly();
    st = useProjectStore.getState();
    expect(st.instances.some((i) => i.id === c.id)).toBe(true);
    expect(st.isInstanceFixed(c.id)).toBe(true);

    // 8. toggleInstanceFixed unfixes A, and undo/redo toggles it back and forth cleanly
    useProjectStore.getState().toggleInstanceFixed(a.id);
    expect(useProjectStore.getState().isInstanceFixed(a.id)).toBe(false);
    useProjectStore.getState().undoAssembly();
    expect(useProjectStore.getState().isInstanceFixed(a.id)).toBe(true);
    useProjectStore.getState().redoAssembly();
    expect(useProjectStore.getState().isInstanceFixed(a.id)).toBe(false);
  });

  it('tracks ephemeral hiddenInstanceIds LIFO stack (Y / Shift+Y), prunes on delete/undo, and resets on load/newProject', () => {
    const initial = useProjectStore.getState();
    expect(initial.hiddenInstanceIds).toEqual([]);
    expect(initial.isDirty).toBe(false);
    expect(initial.past.length).toBe(0);
    expect(initial.unhideLastInstance()).toBeNull();

    const [instA, instB, instC] = initial.instances;
    expect(instA).toBeDefined();
    expect(instB).toBeDefined();
    expect(instC).toBeDefined();
    const healthBefore = initial.assemblyHealth;

    // Ignores unknown instance IDs without dirtying
    initial.hideInstance('does-not-exist');
    expect(useProjectStore.getState().hiddenInstanceIds).toEqual([]);
    expect(useProjectStore.getState().isDirty).toBe(false);

    // Appends valid IDs in LIFO order and ignores duplicates
    useProjectStore.getState().hideInstance(instA.id);
    useProjectStore.getState().hideInstance(instB.id);
    useProjectStore.getState().hideInstance(instA.id);
    useProjectStore.getState().hideInstance(instC.id);

    let st = useProjectStore.getState();
    expect(st.hiddenInstanceIds).toEqual([instA.id, instB.id, instC.id]);
    expect(st.isDirty).toBe(false);
    expect(st.past.length).toBe(0);
    expect(st.assemblyHealth).toEqual(healthBefore);

    // Never serialized to .knifeline.json ProjectFile
    const savedFile = st.getProjectFile();
    expect('hiddenInstanceIds' in savedFile).toBe(false);
    expect('hiddenInstanceIds' in savedFile.assembly).toBe(false);

    // unhideLastInstance pops strictly LIFO
    expect(useProjectStore.getState().unhideLastInstance()).toBe(instC.id);
    expect(useProjectStore.getState().hiddenInstanceIds).toEqual([
      instA.id,
      instB.id,
    ]);
    expect(useProjectStore.getState().unhideLastInstance()).toBe(instB.id);
    expect(useProjectStore.getState().hiddenInstanceIds).toEqual([instA.id]);
    expect(useProjectStore.getState().unhideLastInstance()).toBe(instA.id);
    expect(useProjectStore.getState().hiddenInstanceIds).toEqual([]);
    expect(useProjectStore.getState().unhideLastInstance()).toBeNull();
    expect(useProjectStore.getState().isDirty).toBe(false);

    // showAllHiddenInstances restores all at once without dirtying
    useProjectStore.getState().hideInstance(instA.id);
    useProjectStore.getState().hideInstance(instB.id);
    expect(useProjectStore.getState().hiddenInstanceIds).toEqual([
      instA.id,
      instB.id,
    ]);
    useProjectStore.getState().showAllHiddenInstances();
    expect(useProjectStore.getState().hiddenInstanceIds).toEqual([]);
    expect(useProjectStore.getState().isDirty).toBe(false);

    // deleteInstance prunes deleted ID from hiddenInstanceIds while keeping others
    useProjectStore.getState().hideInstance(instA.id);
    useProjectStore.getState().hideInstance(instB.id);
    useProjectStore.getState().deleteInstance(instA.id);
    expect(useProjectStore.getState().hiddenInstanceIds).toEqual([instB.id]);

    // Undo removing a spawned hidden instance prunes its stale ID cleanly
    const spawned = useProjectStore.getState().spawnInstance('gusset')!;
    expect(spawned).not.toBeNull();
    useProjectStore.getState().hideInstance(spawned.id);
    expect(useProjectStore.getState().hiddenInstanceIds).toEqual([
      instB.id,
      spawned.id,
    ]);
    useProjectStore.getState().undoAssembly();
    expect(useProjectStore.getState().hiddenInstanceIds).toEqual([instB.id]);

    // loadProjectFile resets hiddenInstanceIds to []
    useProjectStore
      .getState()
      .loadProjectFile(savedFile, 'sawhorse.knifeline.json', null);
    expect(useProjectStore.getState().hiddenInstanceIds).toEqual([]);

    // newProject resets hiddenInstanceIds to []
    const loadedFirst = useProjectStore.getState().instances[0];
    useProjectStore.getState().hideInstance(loadedFirst.id);
    expect(useProjectStore.getState().hiddenInstanceIds).toEqual([
      loadedFirst.id,
    ]);
    useProjectStore.getState().newProject();
    expect(useProjectStore.getState().hiddenInstanceIds).toEqual([]);
  });

  it('wires settings.allowSheetRotation, updates cutList live, and persists cleanly in ProjectFile', () => {
    const store = useProjectStore.getState();
    store.newProject();
    store.setProjectName('Cabinet Doors');
    store.setCutScript(
      [
        'stock plywood 3/4"',
        'rip 26" as _strip, _',
        'select _strip',
        'crosscut 40" as door',
      ].join('\n'),
    );
    store.spawnInstance('door');
    store.spawnInstance('door');
    store.spawnInstance('door');

    // Default allowSheetRotation is falsy -> grain-locked -> 2 sheets
    expect(Boolean(useProjectStore.getState().settings.allowSheetRotation)).toBe(false);
    const lockedCutList = useProjectStore.getState().getCutList();
    expect(lockedCutList.sheetPlans).toHaveLength(2);
    expect(lockedCutList.sheetPlans[0].grainRotationAllowed).toBe(false);

    // Enable rotation -> immediately recomputes to 1 sheet!
    useProjectStore.getState().setAllowSheetRotation(true);
    expect(useProjectStore.getState().settings.allowSheetRotation).toBe(true);
    expect(useProjectStore.getState().isDirty).toBe(true);
    const rotatedCutList = useProjectStore.getState().getCutList();
    expect(rotatedCutList.sheetPlans).toHaveLength(1);
    expect(rotatedCutList.sheetPlans[0].grainRotationAllowed).toBe(true);

    // Preserved across muteLintRule / unmuteAllLintRules
    useProjectStore.getState().muteLintRule('tiny-crosscut-piece');
    useProjectStore.getState().unmuteAllLintRules();
    expect(useProjectStore.getState().settings.allowSheetRotation).toBe(true);

    // Persists cleanly in getProjectFile() -> serializeProject() -> loadProjectFile()
    const saved = useProjectStore.getState().getProjectFile();
    expect(saved.settings.allowSheetRotation).toBe(true);
    const json = serializeProject(saved);
    expect(json).toContain('"allowSheetRotation": true');

    useProjectStore.getState().newProject();
    expect(Boolean(useProjectStore.getState().settings.allowSheetRotation)).toBe(false);

    useProjectStore
      .getState()
      .loadProjectFile(JSON.parse(json) as ProjectFile, 'cabinet-doors.knifeline.json', null);
    expect(useProjectStore.getState().settings.allowSheetRotation).toBe(true);
    expect(useProjectStore.getState().getCutList().sheetPlans).toHaveLength(1);
  });

  it('supports per-instance face painting, coplanar dado sub-face grouping, clear mode, undo/redo, duplicateInstance, and persistence', () => {
    const store = useProjectStore.getState();
    store.newProject();
    store.setCutScript(
      [
        "stock 1x10 8'",
        'crosscut 36" as upright',
        'select upright',
        'dado 10" width 3/4" depth 1/4"',
        'dado 22" width 3/4" depth 1/4"',
      ].join('\n'),
    );

    const inst1 = store.spawnInstance('upright')!;
    const inst2 = store.spawnInstance('upright')!;
    const part = useProjectStore.getState().getResolvedPart('upright')!;

    // Bottom flat face (-Y) is split into multiple coplanar sub-faces by the two dados
    const backSubFaces = part.faces.filter((f) => f.normal.y < -0.999);
    expect(backSubFaces.length).toBeGreaterThan(1);

    // Activate Paint tool, pick solid navy, paint one sub-face on inst1
    useProjectStore.getState().toggleTool('paint');
    expect(useProjectStore.getState().activeTool).toBe('paint');

    useProjectStore.getState().setPaintColor('#26466D');
    useProjectStore.getState().setPaintTranslucency(0);
    useProjectStore.getState().paintInstanceFace(inst1.id, backSubFaces[0].id);

    // Paint tool MUST remain active after painting for multi-face workflows!
    expect(useProjectStore.getState().activeTool).toBe('paint');
    expect(useProjectStore.getState().isDirty).toBe(true);

    // All coplanar back sub-faces on inst1 are painted, while inst2 remains completely bare!
    const afterPaint1 = useProjectStore
      .getState()
      .instances.find((i) => i.id === inst1.id)!;
    const afterPaint2 = useProjectStore
      .getState()
      .instances.find((i) => i.id === inst2.id)!;

    expect(afterPaint1.facePaints).toBeDefined();
    for (const f of backSubFaces) {
      expect(afterPaint1.facePaints![f.id]).toEqual({
        color: '#26466d',
        translucency: 0,
      });
    }
    expect(afterPaint2.facePaints).toBeUndefined();

    // Paint a side face with 50% walnut wood stain
    const sideFace = part.faces.find((f) => f.normal.z > 0.999)!;
    useProjectStore.getState().selectProjectPaint('#5c3a21', 0.5);
    useProjectStore.getState().paintInstanceFace(inst1.id, sideFace.id);

    const afterStain = useProjectStore
      .getState()
      .instances.find((i) => i.id === inst1.id)!;
    expect(afterStain.facePaints![sideFace.id]).toEqual({
      color: '#5c3a21',
      translucency: 0.5,
    });

    // duplicateSelectedInstance clones facePaints independently
    useProjectStore.getState().selectInstance(inst1.id);
    const dup = useProjectStore.getState().duplicateSelectedInstance()!;
    expect(dup.facePaints).toEqual(afterStain.facePaints);
    expect(dup.facePaints).not.toBe(afterStain.facePaints);

    // Clear mode removes all coplanar sub-faces back to bare wood on inst1 without affecting dup
    useProjectStore.getState().setPaintClearMode(true);
    useProjectStore.getState().paintInstanceFace(inst1.id, backSubFaces[0].id);
    const afterClear = useProjectStore
      .getState()
      .instances.find((i) => i.id === inst1.id)!;
    for (const f of backSubFaces) {
      expect(afterClear.facePaints?.[f.id]).toBeUndefined();
    }
    expect(afterClear.facePaints?.[sideFace.id]).toEqual({
      color: '#5c3a21',
      translucency: 0.5,
    });
    const dupStillPainted = useProjectStore
      .getState()
      .instances.find((i) => i.id === dup.id)!;
    expect(dupStillPainted.facePaints?.[backSubFaces[0].id]).toEqual({
      color: '#26466d',
      translucency: 0,
    });

    // Undo restores the cleared back face; Redo re-clears it
    useProjectStore.getState().undoAssembly();
    const afterUndo = useProjectStore
      .getState()
      .instances.find((i) => i.id === inst1.id)!;
    expect(afterUndo.facePaints?.[backSubFaces[0].id]).toEqual({
      color: '#26466d',
      translucency: 0,
    });

    useProjectStore.getState().redoAssembly();
    const afterRedo = useProjectStore
      .getState()
      .instances.find((i) => i.id === inst1.id)!;
    expect(afterRedo.facePaints?.[backSubFaces[0].id]).toBeUndefined();

    // Round-trip through getProjectFile -> serializeProject -> loadProjectFile
    const saved = useProjectStore.getState().getProjectFile();
    const json = serializeProject(saved);
    useProjectStore.getState().newProject();
    useProjectStore
      .getState()
      .loadProjectFile(JSON.parse(json) as ProjectFile, 'painted.knifeline.json', null);
    const reloaded = useProjectStore
      .getState()
      .instances.find((i) => i.id === inst1.id)!;
    expect(reloaded.facePaints?.[sideFace.id]).toEqual({
      color: '#5c3a21',
      translucency: 0.5,
    });
  });
});
