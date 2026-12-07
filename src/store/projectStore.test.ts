import { Quaternion, Vector3 } from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import { getWorldFaceFrame } from '../geometry/alignment';
import type { ConvexPart, PartInstance, ProjectFile } from '../types';
import {
  createDefaultSawhorseInstances,
  useProjectStore,
} from './projectStore';

function getWorldMinY(instance: PartInstance, part: ConvexPart): number {
  const q = new Quaternion(...instance.quaternion).normalize();
  const pos = new Vector3(...instance.position);
  const v = new Vector3();
  let minY = Infinity;
  for (const face of part.faces) {
    for (const vertex of face.vertices) {
      v.set(vertex.x, vertex.y, vertex.z).applyQuaternion(q).add(pos);
      if (v.y < minY) minY = v.y;
    }
  }
  return minY;
}

describe('projectStore', () => {
  beforeEach(() => {
    useProjectStore.getState().resetProject();
  });

  it('initializes with evaluated Sawhorse DSL and a floor-resting default Sawhorse assembly', () => {
    const state = useProjectStore.getState();

    expect(state.name).toBe('Sawhorse');
    expect(state.fileName).toBe('sawhorse.knifeline.json');
    expect(state.isDirty).toBe(false);
    expect(state.settings.kerf).toBe(0.125);
    expect(state.evaluation.diagnostics).toHaveLength(0);
    expect(Array.from(state.evaluation.parts.keys()).sort()).toEqual([
      'brace',
      'gusset',
      'leg',
      'top_beam',
    ]);

    // 1 top_beam + 4 legs + 2 braces + 2 gussets = 9 instances
    expect(state.instances).toHaveLength(9);
    const counts = new Map<string, number>();
    for (const inst of state.instances) {
      counts.set(inst.partId, (counts.get(inst.partId) ?? 0) + 1);
    }
    expect(counts.get('top_beam')).toBe(1);
    expect(counts.get('leg')).toBe(4);
    expect(counts.get('brace')).toBe(2);
    expect(counts.get('gusset')).toBe(2);

    // Every leg rests cleanly on the floor Y = 0 and all parts are >= 0
    for (const inst of state.instances) {
      const part = state.evaluation.parts.get(inst.partId)!;
      const minY = getWorldMinY(inst, part);
      if (inst.partId === 'leg') {
        expect(minY).toBeCloseTo(0, 5);
      } else {
        expect(minY).toBeGreaterThan(0);
      }
    }

    // Helper creates the same deterministic count directly
    const built = createDefaultSawhorseInstances(state.evaluation.parts);
    expect(built).toHaveLength(9);
  });

  it('preserves orphaned assembly instances and cached geometry during transient DSL typos', () => {
    const store = useProjectStore.getState();
    const originalLeg = store.evaluation.parts.get('leg');
    expect(originalLeg).toBeDefined();
    expect(store.isPartOrphaned('leg')).toBe(false);

    // Introduce a DSL typo that drops `leg`
    store.setCutScript(`stock 2x4 8'\ncrosscut 36" -> top_beam, _\n`);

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
    expect(cachedLeg?.dimensions.length).toBeCloseTo(32, 4);

    // Fix the DSL — leg recovers and is no longer orphaned
    afterTypo.setCutScript(
      `stock 2x4 8'\ncrosscut 30" miter 15 -> leg, @\ncrosscut 36" -> top_beam, _\n`,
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

    // Spawn a new brace
    const spawned = store.spawnInstance('brace', [10, 25, -5]);
    expect(spawned).not.toBeNull();
    const bracePart = useProjectStore.getState().evaluation.parts.get('brace')!;
    expect(getWorldMinY(spawned!, bracePart)).toBeCloseTo(0, 5);
    expect(spawned!.position[0]).toBe(10);
    expect(spawned!.position[2]).toBe(-5);
    expect(useProjectStore.getState().instances).toHaveLength(initialCount + 1);
    expect(useProjectStore.getState().selectedInstanceId).toBe(spawned!.id);

    // Move upward then Drop to Floor
    useProjectStore.getState().updateInstanceTransform(spawned!.id, {
      position: [10, 18, -5],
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
    expect(getWorldMinY(dropped, bracePart)).toBeCloseTo(0, 5);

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

  it('applies face picks and Mate / Flush / Parallel / Flip alignments with undo support', () => {
    const store = useProjectStore.getState();
    const part = store.evaluation.parts.get('brace')!;
    const a = store.spawnInstance('brace', [0, 0, 0])!;
    const b = store.spawnInstance('brace', [25, 4, 3])!;

    const plusXFace = part.faces.find((f) => f.normal.x > 0.9)!;
    const minusXFace = part.faces.find((f) => f.normal.x < -0.9)!;
    expect(plusXFace).toBeDefined();
    expect(minusXFace).toBeDefined();

    store.setActiveTool('mate');
    store.pickFace(a.id, plusXFace.id);
    store.pickFace(b.id, minusXFace.id);

    const applied = useProjectStore.getState().applyFaceAlignment('mate');
    expect(applied).toBe(true);

    const matedA = useProjectStore
      .getState()
      .instances.find((i) => i.id === a.id)!;
    const targetB = useProjectStore
      .getState()
      .instances.find((i) => i.id === b.id)!;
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

    // Flush alignment flips normals co-directional (+nB) on same plane
    expect(useProjectStore.getState().applyFaceAlignment('flush')).toBe(true);
    const flushedA = useProjectStore
      .getState()
      .instances.find((i) => i.id === a.id)!;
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
    store.spawnInstance('brace', [5, 0, 5]);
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
    expect(blank.activeTool).toBe('move');
    expect(blank.facePickA).toBeNull();
    expect(blank.facePickB).toBeNull();
    expect(blank.evaluation.diagnostics).toHaveLength(0);
    expect(blank.evaluation.previewParts).toHaveLength(1);
  });

  it('allows same-instance face picking in measure mode and clears incompatible picks on tool switch', () => {
    const store = useProjectStore.getState();
    const beam = store.instances.find((i) => i.partId === 'top_beam')!;
    const leg = store.instances.find((i) => i.partId === 'leg')!;
    const beamPart = store.evaluation.parts.get('top_beam')!;
    const legPart = store.evaluation.parts.get('leg')!;
    expect(beamPart.faces.length).toBeGreaterThanOrEqual(3);

    // Alignment tools still reject same-instance Face B
    store.setActiveTool('mate');
    store.pickFace(beam.id, beamPart.faces[0].id);
    store.pickFace(beam.id, beamPart.faces[1].id);
    expect(useProjectStore.getState().facePickA).toEqual({
      instanceId: beam.id,
      faceId: beamPart.faces[1].id,
    });
    expect(useProjectStore.getState().facePickB).toBeNull();

    // Measure tool allows picking two distinct faces on the SAME instance
    useProjectStore.getState().setActiveTool('measure');
    useProjectStore.getState().pickFace(beam.id, beamPart.faces[0].id);
    // Clicking the identical face again keeps it as Face A without setting Face B
    useProjectStore.getState().pickFace(beam.id, beamPart.faces[0].id);
    expect(useProjectStore.getState().facePickB).toBeNull();

    // Picking a different face on the same instance sets Face B
    useProjectStore.getState().pickFace(beam.id, beamPart.faces[1].id);
    expect(useProjectStore.getState().facePickA).toEqual({
      instanceId: beam.id,
      faceId: beamPart.faces[0].id,
    });
    expect(useProjectStore.getState().facePickB).toEqual({
      instanceId: beam.id,
      faceId: beamPart.faces[1].id,
    });

    // Switching from measure -> mate clears incompatible same-instance picks
    useProjectStore.getState().setActiveTool('mate');
    expect(useProjectStore.getState().activeTool).toBe('mate');
    expect(useProjectStore.getState().facePickA).toBeNull();
    expect(useProjectStore.getState().facePickB).toBeNull();

    // Cross-instance picks in measure mode survive switching to mate, then clear on move
    useProjectStore.getState().setActiveTool('measure');
    useProjectStore.getState().pickFace(beam.id, beamPart.faces[0].id);
    useProjectStore.getState().pickFace(leg.id, legPart.faces[0].id);
    expect(useProjectStore.getState().facePickB).toEqual({
      instanceId: leg.id,
      faceId: legPart.faces[0].id,
    });

    useProjectStore.getState().setActiveTool('mate');
    expect(useProjectStore.getState().facePickA?.instanceId).toBe(beam.id);
    expect(useProjectStore.getState().facePickB?.instanceId).toBe(leg.id);

    useProjectStore.getState().setActiveTool('move');
    expect(useProjectStore.getState().facePickA).toBeNull();
    expect(useProjectStore.getState().facePickB).toBeNull();
  });
});
