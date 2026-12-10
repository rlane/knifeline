import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { ConvexPart, CutMeta, PartInstance, StockProfile, Vec3 } from '../types.ts';
import {
  anchorCutPlane,
  centerPartOrigin,
  clipPartByHalfSpace,
  computeBoundingBox,
  computeCrosscutNormal,
  computePartVolume,
  computePolygonArea,
  createBoxPart,
  splitPartByPlane,
  subtractConvexVolumeFromPart,
  vec3,
  vecDistSq,
  vecDot,
  vecNeg,
} from './halfSpace.ts';
import type { HalfSpacePlane } from './halfSpace.ts';
import {
  INTERFERENCE_AABB_EPS,
  INTERFERENCE_VOLUME_EPS,
  computeAssemblyInterferences,
  computePairInterference,
  transformPartToWorld,
} from './interference.ts';
import { buildPartGeometry } from './meshBuilder.ts';

const PROFILE_2X4: StockProfile = {
  label: '2x4',
  thickness: 1.5,
  width: 3.5,
  isNominal: true,
};

function makeInstance(
  id: string,
  partId: string,
  position: [number, number, number] = [0, 0, 0],
  quaternion: [number, number, number, number] = [0, 0, 0, 1],
): PartInstance {
  return {
    id,
    label: id,
    partId,
    position,
    quaternion,
  };
}

function quatFromAxisAngle(
  ax: number,
  ay: number,
  az: number,
  angleDeg: number,
): [number, number, number, number] {
  const q = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(ax, ay, az).normalize(),
    (angleDeg * Math.PI) / 180,
  );
  return [q.x, q.y, q.z, q.w];
}

/**
 * Verify topological watertightness:
 *  - Euler characteristic V - E + F = 2
 *  - Every directed edge (u -> v) has an exact opposite twin (v -> u)
 *  - Every face has strictly positive outward CCW winding matching face.normal
 *  - Every vertex lies on its face plane
 */
function assertWatertightConvexPolyhedron(part: ConvexPart, tol = 1e-4): void {
  const uniqueVerts: Vec3[] = [];
  const getVertIndex = (p: Vec3): number => {
    const tolSq = tol * tol;
    for (let i = 0; i < uniqueVerts.length; i++) {
      if (vecDistSq(uniqueVerts[i], p) <= tolSq) return i;
    }
    uniqueVerts.push(p);
    return uniqueVerts.length - 1;
  };

  const directedEdges = new Map<string, number>();
  const undirectedEdges = new Set<string>();

  expect(part.faces.length).toBeGreaterThanOrEqual(4);

  for (const face of part.faces) {
    expect(face.vertices.length).toBeGreaterThanOrEqual(3);
    const area = computePolygonArea(face.vertices, face.normal);
    expect(area).toBeGreaterThan(1e-6);

    const planeD = vecDot(face.normal, face.vertices[0]);
    for (const v of face.vertices) {
      expect(Math.abs(vecDot(face.normal, v) - planeD)).toBeLessThan(1e-4);
    }

    const indices = face.vertices.map(getVertIndex);
    for (let i = 0; i < indices.length; i++) {
      const a = indices[i];
      const b = indices[(i + 1) % indices.length];
      expect(a).not.toBe(b);
      const dirKey = `${a}->${b}`;
      directedEdges.set(dirKey, (directedEdges.get(dirKey) ?? 0) + 1);
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      undirectedEdges.add(`${lo}-${hi}`);
    }
  }

  for (const [edge, count] of directedEdges.entries()) {
    expect(count).toBe(1);
    const [a, b] = edge.split('->');
    expect(directedEdges.get(`${b}->${a}`)).toBe(1);
  }

  const V = uniqueVerts.length;
  const E = undirectedEdges.size;
  const F = part.faces.length;
  expect(V - E + F).toBe(2);
}

describe('3D convex interference volume detection', () => {
  it('exports expected broad-phase and volume epsilon constants', () => {
    expect(INTERFERENCE_AABB_EPS).toBe(1e-3);
    expect(INTERFERENCE_VOLUME_EPS).toBe(1e-4);
  });

  it('transforms part vertices, outward normals, and centroids into world space accurately', () => {
    const localBox = centerPartOrigin(createBoxPart('box', PROFILE_2X4, 10));
    const quat = quatFromAxisAngle(0, 1, 0, 90);
    const inst = makeInstance('i1', 'box', [12, 5, -3], quat);

    const worldBox = transformPartToWorld(localBox, inst);
    assertWatertightConvexPolyhedron(worldBox);
    expect(computePartVolume(worldBox)).toBeCloseTo(10 * 1.5 * 3.5, 6);

    const bbox = computeBoundingBox(worldBox.faces);
    // Rotating 10 (X) x 1.5 (Y) x 3.5 (Z) by 90 deg around Y swaps X and Z extents
    expect(bbox.size.x).toBeCloseTo(3.5, 6);
    expect(bbox.size.y).toBeCloseTo(1.5, 6);
    expect(bbox.size.z).toBeCloseTo(10, 6);
    expect(bbox.center.x).toBeCloseTo(12, 6);
    expect(bbox.center.y).toBeCloseTo(5, 6);
    expect(bbox.center.z).toBeCloseTo(-3, 6);

    // Check against THREE.Vector3.applyQuaternion reference
    const threeQ = new THREE.Quaternion(...quat);
    const threePos = new THREE.Vector3(12, 5, -3);
    for (let i = 0; i < localBox.faces.length; i++) {
      const lf = localBox.faces[i];
      const wf = worldBox.faces[i];
      const refN = new THREE.Vector3(lf.normal.x, lf.normal.y, lf.normal.z).applyQuaternion(threeQ);
      const refC = new THREE.Vector3(lf.centroid.x, lf.centroid.y, lf.centroid.z)
        .applyQuaternion(threeQ)
        .add(threePos);
      expect(wf.normal.x).toBeCloseTo(refN.x, 9);
      expect(wf.normal.y).toBeCloseTo(refN.y, 9);
      expect(wf.normal.z).toBeCloseTo(refN.z, 9);
      expect(wf.centroid.x).toBeCloseTo(refC.x, 9);
      expect(wf.centroid.y).toBeCloseTo(refC.y, 9);
      expect(wf.centroid.z).toBeCloseTo(refC.z, 9);
    }
  });

  it('returns [] for separated parts (both axis-aligned and AABB-overlapping rotated boards)', () => {
    const board = centerPartOrigin(createBoxPart('board', PROFILE_2X4, 24));
    const parts = new Map<string, ConvexPart>([['board', board]]);

    // Axis-aligned separated
    const a = makeInstance('a', 'board', [0, 0, 0]);
    const b = makeInstance('b', 'board', [30, 0, 0]);
    expect(computeAssemblyInterferences(parts, [a, b])).toEqual([]);

    // Two parallel 45-degree rotated boards offset perpendicular to their length by 5" (> 3.5" width):
    // Their world AABBs overlap significantly, yet the 3D solids are separated by 1.5"!
    const q45 = quatFromAxisAngle(0, 1, 0, 45);
    const offset = 5 / Math.SQRT2;
    const r1 = makeInstance('r1', 'board', [0, 0, 0], q45);
    const r2 = makeInstance('r2', 'board', [offset, 0, offset], q45);
    expect(computePairInterference(board, r1, board, r2)).toBeNull();
    expect(computeAssemblyInterferences(parts, [r1, r2])).toEqual([]);
  });

  it('returns [] for mated / face-to-face touching parts (zero false positives)', () => {
    const board = centerPartOrigin(createBoxPart('board', PROFILE_2X4, 12));
    const parts = new Map<string, ConvexPart>([['board', board]]);

    // End-to-end exact contact along X (maxX of a === minX of b === 6)
    const a = makeInstance('a', 'board', [0, 0, 0]);
    const b = makeInstance('b', 'board', [12, 0, 0]);
    expect(computeAssemblyInterferences(parts, [a, b])).toEqual([]);

    // Stacked face-to-face along Y (exact contact + tiny 1e-5" floating-point drift)
    const bottom = makeInstance('bottom', 'board', [0, 0, 0]);
    const topExact = makeInstance('top-exact', 'board', [0, 1.5, 0]);
    const topDrift = makeInstance('top-drift', 'board', [0, 1.5 - 1e-5, 0]);
    expect(computePairInterference(board, bottom, board, topExact)).toBeNull();
    expect(computePairInterference(board, bottom, board, topDrift)).toBeNull();

    // Mated face-to-face at 35-degree rotation so world AABBs DO overlap!
    const angle = 35;
    const rad = (angle * Math.PI) / 180;
    const q35 = quatFromAxisAngle(0, 1, 0, angle);
    // Local +Z axis rotated by +35 deg around Y is (sin 35, 0, cos 35)
    const m1 = makeInstance('m1', 'board', [0, 0, 0], q35);
    const m2 = makeInstance(
      'm2',
      'board',
      [3.5 * Math.sin(rad), 0, 3.5 * Math.cos(rad)],
      q35,
    );
    expect(computePairInterference(board, m1, board, m2)).toBeNull();
    expect(computeAssemblyInterferences(parts, [m1, m2])).toEqual([]);
  });

  it('returns [] for coplanar flush edge-touching parts', () => {
    const board = centerPartOrigin(createBoxPart('board', PROFILE_2X4, 10));
    const parts = new Map<string, ConvexPart>([['board', board]]);

    // Touching only along the shared edge (x = 5, y = 0.75)
    const a = makeInstance('a', 'board', [0, 0, 0]);
    const b = makeInstance('b', 'board', [10, 1.5, 0]);
    expect(computeAssemblyInterferences(parts, [a, b])).toEqual([]);

    // Rotated 45 deg around Z so AABBs overlap while parts only touch along a single shared edge
    const q45z = quatFromAxisAngle(0, 0, 1, 45);
    const c = Math.SQRT1_2;
    // Rotate (10, 1.5, 0) by 45 deg around Z
    const dx = 10 * c - 1.5 * c;
    const dy = 10 * c + 1.5 * c;
    const ra = makeInstance('ra', 'board', [0, 0, 0], q45z);
    const rb = makeInstance('rb', 'board', [dx, dy, 0], q45z);
    expect(computePairInterference(board, ra, board, rb)).toBeNull();
  });

  it('computes exact overlap volume and watertight V-E+F=2 polyhedron for overlapping axis-aligned boxes', () => {
    const box = centerPartOrigin(createBoxPart('box', PROFILE_2X4, 10));
    // boxA covers x:[0, 10], y:[0, 1.5], z:[0, 3.5]
    const instA = makeInstance('inst-a', 'box', [5, 0.75, 1.75]);
    // boxB covers x:[7, 17], y:[0.5, 2.0], z:[1.0, 4.5]
    const instB = makeInstance('inst-b', 'box', [12, 1.25, 2.75]);

    // Exact overlap box: x:[7, 10] (dx=3), y:[0.5, 1.5] (dy=1.0), z:[1.0, 3.5] (dz=2.5)
    const expectedVol = 3 * 1.0 * 2.5;
    const overlap = computePairInterference(box, instA, box, instB);

    expect(overlap).not.toBeNull();
    expect(overlap!.instanceIdA).toBe('inst-a');
    expect(overlap!.instanceIdB).toBe('inst-b');
    expect(overlap!.volume).toBeCloseTo(expectedVol, 6);
    assertWatertightConvexPolyhedron(overlap!.overlapPart);

    const bbox = computeBoundingBox(overlap!.overlapPart.faces);
    expect(bbox.min.x).toBeCloseTo(7, 6);
    expect(bbox.max.x).toBeCloseTo(10, 6);
    expect(bbox.min.y).toBeCloseTo(0.5, 6);
    expect(bbox.max.y).toBeCloseTo(1.5, 6);
    expect(bbox.min.z).toBeCloseTo(1.0, 6);
    expect(bbox.max.z).toBeCloseTo(3.5, 6);

    // Symmetry check: (B, A) yields identical volume
    const reverse = computePairInterference(box, instB, box, instA);
    expect(reverse).not.toBeNull();
    expect(reverse!.volume).toBeCloseTo(expectedVol, 6);

    // Full containment: small box completely inside big box
    const smallProfile: StockProfile = { label: '1x1', thickness: 1, width: 1 };
    const smallBox = centerPartOrigin(createBoxPart('small', smallProfile, 2));
    const smallInst = makeInstance('inst-small', 'small', [5, 0.75, 1.75]);
    const contained = computePairInterference(smallBox, smallInst, box, instA);
    expect(contained).not.toBeNull();
    expect(contained!.volume).toBeCloseTo(2 * 1 * 1, 6);
    assertWatertightConvexPolyhedron(contained!.overlapPart);
  });

  it('computes analytically exact overlap volume for crossing rotated boards (45 deg) and compound mitered boards', () => {
    // 1) Two 24" 2x4 boards crossing at 45 degrees in the XZ plane:
    // Exact intersection is a vertical rhombic prism of height T=1.5 and base area W^2 / sin(45 deg)
    const board = centerPartOrigin(createBoxPart('board', PROFILE_2X4, 24));
    const inst1 = makeInstance('b1', 'board', [4, 2, -1], [0, 0, 0, 1]);
    const inst2 = makeInstance('b2', 'board', [4, 2, -1], quatFromAxisAngle(0, 1, 0, 45));

    const expectedRhombusVol =
      (PROFILE_2X4.thickness * PROFILE_2X4.width * PROFILE_2X4.width) / Math.sin(Math.PI / 4);
    const crossOverlap = computePairInterference(board, inst1, board, inst2);

    expect(crossOverlap).not.toBeNull();
    expect(crossOverlap!.volume).toBeCloseTo(expectedRhombusVol, 5);
    assertWatertightConvexPolyhedron(crossOverlap!.overlapPart);

    // 2) Compound 30-deg miter + 15-deg bevel split with kerf=0:
    // Mated -> null; shifted along board grain by delta=1.0" -> exact volume delta * T * W
    const stock = createBoxPart('stock', PROFILE_2X4, 24);
    const nCut = computeCrosscutNormal(30, 15, 'left');
    const dCut = anchorCutPlane(stock, nCut, 'x', 12);
    const { partA, partB } = splitPartByPlane(stock, nCut, dCut, 0);
    expect(partA).not.toBeNull();
    expect(partB).not.toBeNull();

    const centeredA = centerPartOrigin(partA!);
    const centeredB = centerPartOrigin(partB!);

    // Rotate both pieces by an arbitrary 3D orientation and translate in world space
    const worldRot = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(0.35, -0.6, 0.25, 'XYZ'),
    );
    const worldQuat: [number, number, number, number] = [
      worldRot.x,
      worldRot.y,
      worldRot.z,
      worldRot.w,
    ];
    const originShift = new THREE.Vector3(10, 5, -7);

    const posA = new THREE.Vector3(
      centeredA.previewTransform.stockCenter.x,
      centeredA.previewTransform.stockCenter.y,
      centeredA.previewTransform.stockCenter.z,
    )
      .applyQuaternion(worldRot)
      .add(originShift);
    const posBMated = new THREE.Vector3(
      centeredB.previewTransform.stockCenter.x,
      centeredB.previewTransform.stockCenter.y,
      centeredB.previewTransform.stockCenter.z,
    )
      .applyQuaternion(worldRot)
      .add(originShift);

    const instMiterA = makeInstance('miter-a', 'a', [posA.x, posA.y, posA.z], worldQuat);
    const instMiterBMated = makeInstance(
      'miter-b-mated',
      'b',
      [posBMated.x, posBMated.y, posBMated.z],
      worldQuat,
    );

    // Perfectly mated compound miter+bevel joint -> zero false positives
    expect(computePairInterference(centeredA, instMiterA, centeredB, instMiterBMated)).toBeNull();

    // Push B by delta=1.0" into A along local -X (rotated into world space)
    const delta = 1.0;
    const shiftWorld = new THREE.Vector3(-delta, 0, 0).applyQuaternion(worldRot);
    const posBOverlap = posBMated.clone().add(shiftWorld);
    const instMiterBOverlap = makeInstance(
      'miter-b-overlap',
      'b',
      [posBOverlap.x, posBOverlap.y, posBOverlap.z],
      worldQuat,
    );

    const miterOverlap = computePairInterference(
      centeredA,
      instMiterA,
      centeredB,
      instMiterBOverlap,
    );
    expect(miterOverlap).not.toBeNull();
    // By Cavalieri's principle, overlap volume is exactly delta * T * W
    expect(miterOverlap!.volume).toBeCloseTo(
      delta * PROFILE_2X4.thickness * PROFILE_2X4.width,
      5,
    );
    assertWatertightConvexPolyhedron(miterOverlap!.overlapPart);
  });

  it('produces valid non-empty Three.js BufferGeometry via buildPartGeometry(overlap.overlapPart)', () => {
    const board = centerPartOrigin(createBoxPart('board', PROFILE_2X4, 16));
    const instA = makeInstance('a', 'board', [0, 0, 0], [0, 0, 0, 1]);
    const instB = makeInstance('b', 'board', [2, 0.25, 0.5], quatFromAxisAngle(0, 1, 0, 30));

    const overlap = computePairInterference(board, instA, board, instB);
    expect(overlap).not.toBeNull();

    const { geometry, triangleToFaceId } = buildPartGeometry(overlap!.overlapPart);
    const posAttr = geometry.getAttribute('position');
    const normAttr = geometry.getAttribute('normal');

    expect(posAttr).toBeDefined();
    expect(normAttr).toBeDefined();
    expect(posAttr.count).toBeGreaterThanOrEqual(12); // At least 4 triangles (tetrahedron)
    expect(posAttr.count).toBe(triangleToFaceId.length * 3);
    expect(normAttr.count).toBe(posAttr.count);
    expect(geometry.boundingBox).not.toBeNull();
    expect(geometry.boundingSphere).not.toBeNull();
    expect(geometry.boundingSphere!.radius).toBeGreaterThan(0);

    // Ensure all vertex coordinates are finite
    for (let i = 0; i < posAttr.count; i++) {
      expect(Number.isFinite(posAttr.getX(i))).toBe(true);
      expect(Number.isFinite(posAttr.getY(i))).toBe(true);
      expect(Number.isFinite(posAttr.getZ(i))).toBe(true);
    }

    geometry.dispose();
  });

  it('detects zero interferences on a cleanly mated sawhorse (beam + 4 mitered legs) and detects exact clash when a leg intrudes', () => {
    // Build pure sawhorse geometry (no projectStore dependency):
    // - Horizontal 2x4 beam (36" long along X, standing on edge or flat: flat 1.5" thick in Y, 3.5" wide in Z)
    // - Four 15-deg parallel-mitered 2x4 legs splayed outward at 15 deg from vertical,
    //   mated cleanly against the underside of the beam (y = beamBottomY).
    const beam = centerPartOrigin(createBoxPart('beam', PROFILE_2X4, 36));

    // Create a 30" leg with 15-deg miter cuts on both ends (parallel parallelogram ends)
    const rawLeg = createBoxPart('leg', PROFILE_2X4, 30);
    const leftKeepOut = vecNeg(computeCrosscutNormal(15, 0, 'left'));
    const leftD = anchorCutPlane(rawLeg, leftKeepOut, 'x', 0);
    const trimmedLeft = clipPartByHalfSpace(rawLeg, leftKeepOut, leftD).part!;
    const rightKeepOut = computeCrosscutNormal(15, 0, 'left');
    const rightD = anchorCutPlane(trimmedLeft, rightKeepOut, 'x', 30);
    const leg = centerPartOrigin(clipPartByHalfSpace(trimmedLeft, rightKeepOut, rightD).part!);
    assertWatertightConvexPolyhedron(leg);

    const parts = new Map<string, ConvexPart>([
      ['beam', beam],
      ['leg', leg],
    ]);

    // Stand each leg upright (+X -> +Y via +90 deg around Z) and splay by +/-15 deg around Z
    // so the 15-deg mitered top face sits horizontal (parallel to the beam underside)!
    // Wait: miter normal is in XZ plane, so rotate local Z->X (splay in XY) by first rotating -90 around X
    // (bringing local +Z to +Y and local +Y to -Z), or simply splay legs in the YZ plane:
    // Rotate +90 around Z puts leg length (+X) along +Y and width (+Z) along +Z;
    // Rotate +15 around X splays the leg in YZ while tilting the miter cut? Let's place legs cleanly via their exact world bbox!
    const qLegLeft = new THREE.Quaternion()
      .setFromAxisAngle(new THREE.Vector3(0, 0, 1), (75 * Math.PI) / 180)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
    const qLegRight = new THREE.Quaternion()
      .setFromAxisAngle(new THREE.Vector3(0, 0, 1), (105 * Math.PI) / 180)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2));

    const leftQuat: [number, number, number, number] = [
      qLegLeft.x,
      qLegLeft.y,
      qLegLeft.z,
      qLegLeft.w,
    ];
    const rightQuat: [number, number, number, number] = [
      qLegRight.x,
      qLegRight.y,
      qLegRight.z,
      qLegRight.w,
    ];

    // Compute leg world height so top sits cleanly at y = 28.0 (beam underside)
    const sampleLeft = transformPartToWorld(leg, makeInstance('tmp', 'leg', [0, 0, 0], leftQuat));
    const sampleBbox = computeBoundingBox(sampleLeft.faces);
    const beamBottomY = 28.0;
    const legCenterY = beamBottomY - sampleBbox.max.y;

    const beamInst = makeInstance('beam-1', 'beam', [0, beamBottomY + 0.75, 0]);
    const legInstances: PartInstance[] = [
      makeInstance('leg-fl', 'leg', [-12, legCenterY, 1.0], leftQuat),
      makeInstance('leg-bl', 'leg', [-12, legCenterY, -1.0], leftQuat),
      makeInstance('leg-fr', 'leg', [12, legCenterY, 1.0], rightQuat),
      makeInstance('leg-br', 'leg', [12, legCenterY, -1.0], rightQuat),
    ];

    // Also include a dangling instance referencing an unknown partId to verify graceful skip
    const danglingInst = makeInstance('missing-1', 'non-existent-part', [0, 0, 0]);

    const cleanInterferences = computeAssemblyInterferences(parts, [
      beamInst,
      ...legInstances,
      danglingInst,
    ]);
    expect(cleanInterferences).toEqual([]);

    // Now push leg-fl upward by 0.5" into the beam -> exactly 1 interference between beam-1 and leg-fl
    const intrudingInstances: PartInstance[] = [
      beamInst,
      makeInstance('leg-fl', 'leg', [-12, legCenterY + 0.5, 1.0], leftQuat),
      legInstances[1],
      legInstances[2],
      legInstances[3],
    ];

    const clashResults = computeAssemblyInterferences(parts, intrudingInstances);
    expect(clashResults).toHaveLength(1);
    expect(clashResults[0].instanceIdA).toBe('beam-1');
    expect(clashResults[0].instanceIdB).toBe('leg-fl');
    expect(clashResults[0].volume).toBeGreaterThan(0.5);
    assertWatertightConvexPolyhedron(clashResults[0].overlapPart);

    const { geometry } = buildPartGeometry(clashResults[0].overlapPart);
    expect(geometry.getAttribute('position').count).toBeGreaterThan(0);
    geometry.dispose();
  });
});

function makeBoxPlanes(
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  zMin: number,
  zMax: number,
): HalfSpacePlane[] {
  return [
    { normal: vec3(-1, 0, 0), d: -xMin },
    { normal: vec3(1, 0, 0), d: xMax },
    { normal: vec3(0, -1, 0), d: -yMin },
    { normal: vec3(0, 1, 0), d: yMax },
    { normal: vec3(0, 0, -1), d: -zMin },
    { normal: vec3(0, 0, 1), d: zMax },
  ];
}

function applyWorldTransform(
  inst: PartInstance,
  worldQuat: THREE.Quaternion,
  worldOffset: THREE.Vector3,
): PartInstance {
  const pos = new THREE.Vector3(...inst.position).applyQuaternion(worldQuat).add(worldOffset);
  const q = worldQuat.clone().multiply(new THREE.Quaternion(...inst.quaternion));
  return {
    ...inst,
    position: [pos.x, pos.y, pos.z],
    quaternion: [q.x, q.y, q.z, q.w],
  };
}

describe('non-convex convex-cell 3D interference detection (joinery)', () => {
  const dadoMeta: CutMeta = { lineNumber: 3, kind: 'dado', miterDeg: 0, bevelDeg: 0 };
  const cutoutMeta: CutMeta = { lineNumber: 4, kind: 'cutout', miterDeg: 0, bevelDeg: 0 };

  it('dado joint: 3/4" shelf seated flush inside 3/4" x 3/8" dado -> 0 interferences; shifted 0.05" deeper -> 1 interference', () => {
    const rawSide = createBoxPart('side', PROFILE_2X4, 24);
    const dadoedSide = centerPartOrigin(
      subtractConvexVolumeFromPart(
        rawSide,
        makeBoxPlanes(10, 10.75, 1.125, 2.0, -1, 4.5),
        dadoMeta,
      ).part!,
    );
    expect(dadoedSide.cells).toBeDefined();

    const shelfProfile: StockProfile = { label: '1x4', thickness: 0.75, width: 3.5 };
    const shelf = centerPartOrigin(createBoxPart('shelf', shelfProfile, 12));

    const parts = new Map<string, ConvexPart>([
      ['side', dadoedSide],
      ['shelf', shelf],
    ]);

    // Dado in centered side local coords: x in [-2, -1.25], y in [0.375, 0.75], z in [-1.75, 1.75]
    // Rotate shelf +90 deg around Z so 12" length stands along +Y and 0.75" thickness runs along X
    const qShelf = quatFromAxisAngle(0, 0, 1, 90);
    const sideInst = makeInstance('side-1', 'side', [0, 0, 0], [0, 0, 0, 1]);
    const shelfFlush = makeInstance('shelf-1', 'shelf', [-1.625, 6.375, 0], qShelf);

    // Axis-aligned flush dado -> 0 interferences
    expect(computePairInterference(dadoedSide, sideInst, shelf, shelfFlush)).toBeNull();
    expect(computeAssemblyInterferences(parts, [sideInst, shelfFlush])).toEqual([]);

    // Arbitrary 3D rotation of the entire joint (so cell AABBs overlap!) -> still 0 interferences
    const rot3D = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, -0.55, 0.3, 'XYZ'));
    const shift3D = new THREE.Vector3(5, 3, -4);
    const sideRot = applyWorldTransform(sideInst, rot3D, shift3D);
    const shelfRot = applyWorldTransform(shelfFlush, rot3D, shift3D);
    expect(computeAssemblyInterferences(parts, [sideRot, shelfRot])).toEqual([]);

    // Shift shelf 0.05" deeper into dado floor -> exactly 1 interference with exact volume
    const shelfDeep = makeInstance('shelf-1', 'shelf', [-1.625, 6.375 - 0.05, 0], qShelf);
    const clashes = computeAssemblyInterferences(parts, [sideInst, shelfDeep]);
    expect(clashes).toHaveLength(1);
    expect(clashes[0].instanceIdA).toBe('side-1');
    expect(clashes[0].instanceIdB).toBe('shelf-1');
    expect(clashes[0].volume).toBeCloseTo(0.75 * 0.05 * 3.5, 5);
    assertWatertightConvexPolyhedron(clashes[0].overlapPart);
  });

  it('half-lap joint: two 2x4s with 3/4" end half-laps mated face-to-face -> 0 interferences; shifted 0.1" closer -> 1 interference', () => {
    const rawBoard = createBoxPart('lap', PROFILE_2X4, 24);
    // Remove top half (y in [0.75, 1.5]) over left 3.5" end (x in [0, 3.5])
    const lapBoard = centerPartOrigin(
      subtractConvexVolumeFromPart(
        rawBoard,
        makeBoxPlanes(-1, 3.5, 0.75, 2.0, -1, 4.5),
        cutoutMeta,
      ).part!,
    );
    expect(lapBoard.cells).toBeDefined();

    const parts = new Map<string, ConvexPart>([['lap', lapBoard]]);

    // Board A occupies world [0, 24] x [0, 1.5] x [0, 3.5]; lap pocket at [0, 3.5] x [0.75, 1.5] x [0, 3.5]
    const instA = makeInstance('lap-a', 'lap', [12, 0.75, 1.75], [0, 0, 0, 1]);

    // Board B flipped upside-down (180 deg around X) and rotated -90 deg around Y:
    // occupies world [0, 3.5] x [0, 1.5] x [0, 24], with tongue at [0, 3.5] x [0.75, 1.5] x [0, 3.5]
    const qB = new THREE.Quaternion()
      .setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI));
    const quatB: [number, number, number, number] = [qB.x, qB.y, qB.z, qB.w];
    const instBMated = makeInstance('lap-b', 'lap', [1.75, 0.75, 12], quatB);

    // Mated face-to-face -> 0 interferences
    expect(computeAssemblyInterferences(parts, [instA, instBMated])).toEqual([]);

    // Rotated 3D assembly -> still 0 interferences
    const rot3D = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.3, 0.7, 0.2, 'XYZ'));
    const shift3D = new THREE.Vector3(-3, 8, 2);
    expect(
      computeAssemblyInterferences(parts, [
        applyWorldTransform(instA, rot3D, shift3D),
        applyWorldTransform(instBMated, rot3D, shift3D),
      ]),
    ).toEqual([]);

    // Shift Board B 0.1" down into Board A's lap cheek -> exactly 1 interference (volume = 3.5 * 3.5 * 0.1)
    const instBClashY = makeInstance('lap-b', 'lap', [1.75, 0.65, 12], quatB);
    const clashY = computeAssemblyInterferences(parts, [instA, instBClashY]);
    expect(clashY).toHaveLength(1);
    expect(clashY[0].volume).toBeCloseTo(3.5 * 3.5 * 0.1, 5);

    // Shift Board B 0.1" closer along -Z into Board A's shoulder -> exactly 1 interference (volume = 3.5 * 0.75 * 0.1)
    const instBClashZ = makeInstance('lap-b', 'lap', [1.75, 0.75, 11.9], quatB);
    const clashZ = computeAssemblyInterferences(parts, [instA, instBClashZ]);
    expect(clashZ).toHaveLength(1);
    expect(clashZ[0].volume).toBeCloseTo(3.5 * 0.75 * 0.1, 5);
  });

  it('bridle joint: 2x4 bridle tenon (1/2" center tongue) seated inside 2x4 bridle fork (1/2" center slot) -> 0 interferences; shifted -> 1 interference', () => {
    // Bridle fork: 24" 2x4 with 1/2" center slot removed at x in [0, 3.5], y in [0.5, 1.0]
    const rawFork = createBoxPart('fork', PROFILE_2X4, 24);
    const fork = centerPartOrigin(
      subtractConvexVolumeFromPart(
        rawFork,
        makeBoxPlanes(-1, 3.5, 0.5, 1.0, -1, 4.5),
        cutoutMeta,
      ).part!,
    );

    // Bridle tenon: 24" 2x4 with upper cheek (y in [1.0, 1.5]) and lower cheek (y in [0, 0.5]) removed at x in [0, 3.5]
    const rawTenon = createBoxPart('tenon', PROFILE_2X4, 24);
    const tenonHalf = subtractConvexVolumeFromPart(
      rawTenon,
      makeBoxPlanes(-1, 3.5, 1.0, 2.0, -1, 4.5),
      cutoutMeta,
    ).part!;
    const tenon = centerPartOrigin(
      subtractConvexVolumeFromPart(
        tenonHalf,
        makeBoxPlanes(-1, 3.5, -1, 0.5, -1, 4.5),
        cutoutMeta,
      ).part!,
    );

    expect(fork.cells).toBeDefined();
    expect(tenon.cells).toBeDefined();

    const parts = new Map<string, ConvexPart>([
      ['fork', fork],
      ['tenon', tenon],
    ]);

    // Fork at world [0, 24] x [0, 1.5] x [0, 3.5]; slot at [0, 3.5] x [0.5, 1.0] x [0, 3.5]
    const forkInst = makeInstance('fork-1', 'fork', [12, 0.75, 1.75], [0, 0, 0, 1]);

    // Tenon rotated -90 deg around Y: occupies [0, 3.5] x [0, 1.5] x [0, 24], tongue at [0, 3.5] x [0.5, 1.0] x [0, 3.5]
    const qTenon = quatFromAxisAngle(0, 1, 0, -90);
    const tenonSeated = makeInstance('tenon-1', 'tenon', [1.75, 0.75, 12], qTenon);

    // Cleanly seated bridle joint -> 0 interferences
    expect(computeAssemblyInterferences(parts, [forkInst, tenonSeated])).toEqual([]);

    // Rotated 3D assembly -> still 0 interferences
    const rot3D = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.25, 0.65, -0.4, 'XYZ'));
    const shift3D = new THREE.Vector3(2, -1, 6);
    expect(
      computeAssemblyInterferences(parts, [
        applyWorldTransform(forkInst, rot3D, shift3D),
        applyWorldTransform(tenonSeated, rot3D, shift3D),
      ]),
    ).toEqual([]);

    // Shift tenon 0.1" into fork shoulder along -Z (hits BOTH upper & lower cheeks -> 2 overlap cells merged into 1 InterferenceVolume!)
    const tenonClash = makeInstance('tenon-1', 'tenon', [1.75, 0.75, 11.9], qTenon);
    const clashes = computeAssemblyInterferences(parts, [forkInst, tenonClash]);
    expect(clashes).toHaveLength(1);
    expect(clashes[0].volume).toBeCloseTo(3.5 * 1.0 * 0.1, 5);
    expect(computePartVolume(clashes[0].overlapPart)).toBeCloseTo(3.5 * 1.0 * 0.1, 5);

    const { geometry } = buildPartGeometry(clashes[0].overlapPart);
    expect(geometry.getAttribute('position').count).toBeGreaterThan(0);
    geometry.dispose();
  });
});
