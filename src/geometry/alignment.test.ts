import { describe, expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from 'three';
import { DEFAULT_SAWHORSE_DSL } from '../defaults/defaultProject';
import { evaluateCutScript } from '../dsl/evaluator';
import { createDefaultSawhorseInstances } from '../store/projectStore';
import type { ConvexPart, Face, PartInstance, Vec3 } from '../types';
import {
  alignFacesParallel,
  autoMateInstance,
  computeAssemblyExplodeOffsets,
  computeShortestArcRotation,
  dropInstanceToFloor,
  extractPartEdges,
  flipParallelFace,
  flushFaces,
  getWorldEdgeFrame,
  getWorldFaceFrame,
  mateEdges,
  mateFaces,
} from './alignment';
import { closestPointsOnSegments } from './measurement';

const EPS = 1e-6;

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function length(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

function quatFromEulerDeg(
  rx: number,
  ry: number,
  rz: number,
): [number, number, number, number] {
  const deg = Math.PI / 180;
  const q = new Quaternion().setFromEuler(
    new Euler(rx * deg, ry * deg, rz * deg, 'XYZ'),
  );
  return [q.x, q.y, q.z, q.w];
}

function applyQuat(q: [number, number, number, number], v: Vec3): Vec3 {
  const out = new Vector3(v.x, v.y, v.z).applyQuaternion(
    new Quaternion(q[0], q[1], q[2], q[3]),
  );
  return { x: out.x, y: out.y, z: out.z };
}

/** Builds a centered rectangular box ConvexPart (length along X, thickness along Y, width along Z). */
function makeBoxPart(
  id: string,
  lengthX: number,
  thicknessY: number,
  widthZ: number,
): ConvexPart {
  const hx = lengthX / 2;
  const hy = thicknessY / 2;
  const hz = widthZ / 2;

  const faces: Face[] = [
    {
      id: 'right',
      normal: { x: 1, y: 0, z: 0 },
      centroid: { x: hx, y: 0, z: 0 },
      vertices: [
        { x: hx, y: -hy, z: -hz },
        { x: hx, y: hy, z: -hz },
        { x: hx, y: hy, z: hz },
        { x: hx, y: -hy, z: hz },
      ],
      origin: 'stock',
    },
    {
      id: 'left',
      normal: { x: -1, y: 0, z: 0 },
      centroid: { x: -hx, y: 0, z: 0 },
      vertices: [
        { x: -hx, y: -hy, z: hz },
        { x: -hx, y: hy, z: hz },
        { x: -hx, y: hy, z: -hz },
        { x: -hx, y: -hy, z: -hz },
      ],
      origin: 'stock',
    },
    {
      id: 'top',
      normal: { x: 0, y: 1, z: 0 },
      centroid: { x: 0, y: hy, z: 0 },
      vertices: [
        { x: -hx, y: hy, z: -hz },
        { x: -hx, y: hy, z: hz },
        { x: hx, y: hy, z: hz },
        { x: hx, y: hy, z: -hz },
      ],
      origin: 'stock',
    },
    {
      id: 'bottom',
      normal: { x: 0, y: -1, z: 0 },
      centroid: { x: 0, y: -hy, z: 0 },
      vertices: [
        { x: -hx, y: -hy, z: hz },
        { x: -hx, y: -hy, z: -hz },
        { x: hx, y: -hy, z: -hz },
        { x: hx, y: -hy, z: hz },
      ],
      origin: 'stock',
    },
    {
      id: 'front',
      normal: { x: 0, y: 0, z: 1 },
      centroid: { x: 0, y: 0, z: hz },
      vertices: [
        { x: -hx, y: -hy, z: hz },
        { x: hx, y: -hy, z: hz },
        { x: hx, y: hy, z: hz },
        { x: -hx, y: hy, z: hz },
      ],
      origin: 'stock',
    },
    {
      id: 'back',
      normal: { x: 0, y: 0, z: -1 },
      centroid: { x: 0, y: 0, z: -hz },
      vertices: [
        { x: hx, y: -hy, z: -hz },
        { x: -hx, y: -hy, z: -hz },
        { x: -hx, y: hy, z: -hz },
        { x: hx, y: hy, z: -hz },
      ],
      origin: 'stock',
    },
  ];

  return {
    id,
    stockProfile: {
      label: '2x4',
      thickness: thicknessY,
      width: widthZ,
      isNominal: true,
    },
    faces,
    dimensions: { length: lengthX, thickness: thicknessY, width: widthZ },
    previewTransform: {
      stockCenter: { x: hx, y: hy, z: hz },
      explodeOffset: { x: 0, y: 0, z: 0 },
    },
  };
}

function faceById(part: ConvexPart, id: string): Face {
  const f = part.faces.find((face) => face.id === id);
  if (!f) throw new Error(`Missing face ${id}`);
  return f;
}

function makeInstance(
  id: string,
  partId: string,
  position: [number, number, number] = [0, 0, 0],
  quaternion: [number, number, number, number] = [0, 0, 0, 1],
): PartInstance {
  return { id, label: `${partId} #1`, partId, position, quaternion };
}

function computeWorldMinY(instance: PartInstance, part: ConvexPart): number {
  const q = new Quaternion(...instance.quaternion).normalize();
  let minY = Infinity;
  for (const face of part.faces) {
    for (const vertex of face.vertices) {
      const w = new Vector3(vertex.x, vertex.y, vertex.z).applyQuaternion(q);
      const y = instance.position[1] + w.y;
      if (y < minY) minY = y;
    }
  }
  return minY;
}

describe('getWorldFaceFrame', () => {
  it('transforms face normal and centroid through rotation and translation', () => {
    const board = makeBoxPart('beam', 36, 1.5, 3.5);
    const rightFace = faceById(board, 'right'); // normal (+1,0,0), centroid (18,0,0)

    // Rotate +90° around Y: local +X -> world -Z
    const instance = makeInstance(
      'inst-1',
      'beam',
      [10, 5, -2],
      quatFromEulerDeg(0, 90, 0),
    );
    const frame = getWorldFaceFrame(rightFace, instance);

    expect(frame.normal.x).toBeCloseTo(0, 10);
    expect(frame.normal.y).toBeCloseTo(0, 10);
    expect(frame.normal.z).toBeCloseTo(-1, 10);

    expect(frame.centroid.x).toBeCloseTo(10, 10);
    expect(frame.centroid.y).toBeCloseTo(5, 10);
    expect(frame.centroid.z).toBeCloseTo(-20, 10);
  });

  it('normalizes slightly non-unit quaternions defensively', () => {
    const board = makeBoxPart('beam', 10, 1.5, 3.5);
    const topFace = faceById(board, 'top');
    const instance = makeInstance('inst-1', 'beam', [0, 0, 0], [0, 0, 0, 2]);
    const frame = getWorldFaceFrame(topFace, instance);

    expect(length(frame.normal)).toBeCloseTo(1, 12);
    expect(frame.normal).toEqual({ x: 0, y: 1, z: 0 });
  });
});

describe('computeShortestArcRotation', () => {
  it('returns identity when normals are already parallel (d > 1 - 1e-6)', () => {
    const qExact = computeShortestArcRotation(
      { x: 0, y: 1, z: 0 },
      { x: 0, y: 1, z: 0 },
    );
    expect(qExact).toEqual([0, 0, 0, 1]);

    // Tiny angle whose dot product > 1 - 1e-6 (angle ~ 0.0005 rad -> cos ≈ 1 - 1.25e-7)
    const tiny = 5e-4;
    const qTiny = computeShortestArcRotation(
      { x: 1, y: 0, z: 0 },
      { x: Math.cos(tiny), y: Math.sin(tiny), z: 0 },
    );
    expect(qTiny).toEqual([0, 0, 0, 1]);
  });

  it('produces minimum geodesic rotation with zero extraneous twist around nA', () => {
    const nA = new Vector3(0.3, 0.7, -0.6).normalize();
    const target = new Vector3(-0.5, 0.2, 0.8).normalize();

    const qTuple = computeShortestArcRotation(
      { x: nA.x, y: nA.y, z: nA.z },
      { x: target.x, y: target.y, z: target.z },
    );
    const q = new Quaternion(...qTuple);

    // Unit quaternion
    expect(q.length()).toBeCloseTo(1, 12);

    // Maps nA to targetDir accurately
    const rotated = nA.clone().applyQuaternion(q);
    expect(rotated.dot(target)).toBeGreaterThan(1 - 1e-12);

    // Exact minimum geodesic angle
    const expectedAngle = Math.acos(nA.dot(target));
    const actualAngle = 2 * Math.acos(Math.min(1, Math.abs(q.w)));
    expect(actualAngle).toBeCloseTo(expectedAngle, 10);

    // Zero twist/roll around nA: vector part of q is strictly orthogonal to nA
    const qAxisPart = new Vector3(q.x, q.y, q.z);
    expect(Math.abs(qAxisPart.dot(nA))).toBeLessThan(1e-12);

    // Axis perpendicular to the (nA, target) plane is completely invariant
    const planeNormal = new Vector3().crossVectors(nA, target).normalize();
    const rotatedPlaneNormal = planeNormal.clone().applyQuaternion(q);
    expect(rotatedPlaneNormal.distanceTo(planeNormal)).toBeLessThan(1e-12);
  });

  it('uses world Y axis for 180° antiparallel vertical faces on horizontal boards', () => {
    const nA: Vec3 = { x: 0.6, y: 0, z: 0.8 };
    const targetDir: Vec3 = { x: -0.6, y: 0, z: -0.8 };
    const qTuple = computeShortestArcRotation(nA, targetDir);

    // Quaternion for 180° around world Y is [0, 1, 0, 0]
    expect(Math.abs(qTuple[0])).toBeLessThan(1e-12);
    expect(Math.abs(qTuple[1])).toBeCloseTo(1, 12);
    expect(Math.abs(qTuple[2])).toBeLessThan(1e-12);
    expect(Math.abs(qTuple[3])).toBeLessThan(1e-12);

    // Board stays right-side up (world +Y maps to +Y), while nA maps to -nA
    const mappedUp = applyQuat(qTuple, { x: 0, y: 1, z: 0 });
    expect(mappedUp.y).toBeCloseTo(1, 12);
    const mappedNormal = applyQuat(qTuple, nA);
    expect(dot(mappedNormal, targetDir)).toBeGreaterThan(1 - 1e-12);
  });

  it('handles slightly beveled horizontal-board faces (0 < |nA·Y| < 0.1) at 180° without flipping upside down', () => {
    // 5° bevel end face on a horizontal board: sin(5°) ≈ 0.087 < 0.1
    const angleRad = (5 * Math.PI) / 180;
    const nA: Vec3 = { x: Math.cos(angleRad), y: Math.sin(angleRad), z: 0 };
    const targetDir: Vec3 = { x: -nA.x, y: -nA.y, z: 0 };

    const qTuple = computeShortestArcRotation(nA, targetDir);
    const mappedNormal = applyQuat(qTuple, nA);
    const mappedUp = applyQuat(qTuple, { x: 0, y: 1, z: 0 });

    // Exact antiparallel inversion still holds
    expect(dot(mappedNormal, targetDir)).toBeGreaterThan(1 - 1e-12);
    // Board remains right-side up (world +Y stays pointing strongly upward, NOT -1)
    expect(mappedUp.y).toBeGreaterThan(0.95);
    // Zero twist around nA
    const qAxisPart: Vec3 = { x: qTuple[0], y: qTuple[1], z: qTuple[2] };
    expect(Math.abs(dot(qAxisPart, nA))).toBeLessThan(1e-12);
  });

  it('handles 180° antiparallel horizontal faces (+Y -> -Y) cleanly without NaN', () => {
    const qTuple = computeShortestArcRotation(
      { x: 0, y: 1, z: 0 },
      { x: 0, y: -1, z: 0 },
    );
    expect(qTuple.every(Number.isFinite)).toBe(true);
    const mapped = applyQuat(qTuple, { x: 0, y: 1, z: 0 });
    expect(dot(mapped, { x: 0, y: -1, z: 0 })).toBeGreaterThan(1 - 1e-12);
  });
});

describe('alignFacesParallel and flipParallelFace', () => {
  it('pivots around Face A world centroid so Face A stays fixed in space', () => {
    const leg = makeBoxPart('leg', 32, 1.5, 3.5);
    const beam = makeBoxPart('beam', 36, 1.5, 3.5);

    const moving = makeInstance(
      'leg-1',
      'leg',
      [20, 12, 8],
      quatFromEulerDeg(25, -35, 18),
    );
    const target = makeInstance(
      'beam-1',
      'beam',
      [-10, 28, 4],
      quatFromEulerDeg(10, 40, -12),
    );

    const faceA = faceById(leg, 'right'); // 16" away from leg center!
    const faceB = faceById(beam, 'bottom');

    const beforeA = getWorldFaceFrame(faceA, moving);
    const beforeB = getWorldFaceFrame(faceB, target);

    const aligned = alignFacesParallel(moving, faceA, target, faceB, 'opposing');
    const afterA = getWorldFaceFrame(faceA, aligned);

    // Normals are opposing
    expect(dot(afterA.normal, { x: -beforeB.normal.x, y: -beforeB.normal.y, z: -beforeB.normal.z }))
      .toBeGreaterThan(1 - EPS);

    // Face A world centroid is strictly invariant (pivoted in place)
    expect(length(sub(afterA.centroid, beforeA.centroid))).toBeLessThan(1e-10);

    // Original moving instance was not mutated
    expect(moving.position).toEqual([20, 12, 8]);
  });

  it('flipParallelFace toggles cleanly between opposing and codirectional and spins horizontal boards flat', () => {
    const boardA = makeBoxPart('boardA', 24, 1.5, 3.5);
    const boardB = makeBoxPart('boardB', 24, 1.5, 3.5);

    const moving = makeInstance('a-1', 'boardA', [15, 0.75, 0], [0, 0, 0, 1]);
    const target = makeInstance('b-1', 'boardB', [0, 0.75, 0], [0, 0, 0, 1]);

    const faceA = faceById(boardA, 'right'); // +X
    const faceB = faceById(boardB, 'left'); // -X (already opposing faceA!)
    const topA = faceById(boardA, 'top');

    const cABefore = getWorldFaceFrame(faceA, moving).centroid;
    const nB = getWorldFaceFrame(faceB, target).normal;

    // First flip: opposing -> codirectional
    const flipped1 = flipParallelFace(moving, faceA, target, faceB);
    const frame1 = getWorldFaceFrame(faceA, flipped1);
    const top1 = getWorldFaceFrame(topA, flipped1);

    expect(dot(frame1.normal, nB)).toBeGreaterThan(1 - EPS);
    expect(length(sub(frame1.centroid, cABefore))).toBeLessThan(1e-10);
    // Horizontal board spun flat on Y — top face STILL points +Y!
    expect(top1.normal.y).toBeCloseTo(1, 10);

    // Second flip: codirectional -> opposing
    const flipped2 = flipParallelFace(flipped1, faceA, target, faceB);
    const frame2 = getWorldFaceFrame(faceA, flipped2);
    const top2 = getWorldFaceFrame(topA, flipped2);

    expect(dot(frame2.normal, { x: -nB.x, y: -nB.y, z: -nB.z })).toBeGreaterThan(
      1 - EPS,
    );
    expect(length(sub(frame2.centroid, cABefore))).toBeLessThan(1e-10);
    expect(top2.normal.y).toBeCloseTo(1, 10);
  });
});

describe('mateFaces', () => {
  it('aligns nA opposing nB with zero signed plane distance and zero lateral sliding', () => {
    const leg = makeBoxPart('leg', 32, 1.5, 3.5);
    const beam = makeBoxPart('beam', 36, 1.5, 3.5);

    const moving = makeInstance(
      'leg-1',
      'leg',
      [14, 10, 6],
      quatFromEulerDeg(20, 35, -50),
    );
    const target = makeInstance(
      'beam-1',
      'beam',
      [0, 28, 0],
      quatFromEulerDeg(15, -25, 10),
    );

    const faceA = faceById(leg, 'right');
    const faceB = faceById(beam, 'bottom');

    const beforeA = getWorldFaceFrame(faceA, moving);
    const frameB = getWorldFaceFrame(faceB, target);

    const mated = mateFaces(moving, faceA, target, faceB);
    const afterA = getWorldFaceFrame(faceA, mated);

    // Opposing normals: nA' · (-nB) > 1 - 1e-6
    const negNB: Vec3 = {
      x: -frameB.normal.x,
      y: -frameB.normal.y,
      z: -frameB.normal.z,
    };
    expect(dot(afterA.normal, negNB)).toBeGreaterThan(1 - EPS);

    // Signed plane distance === 0
    const signedPlaneDist = dot(sub(afterA.centroid, frameB.centroid), frameB.normal);
    expect(Math.abs(signedPlaneDist)).toBeLessThan(1e-10);

    // Zero lateral sliding: centroid displacement is strictly along nB
    const deltaC = sub(afterA.centroid, beforeA.centroid);
    const alongNB = dot(deltaC, frameB.normal);
    const lateral: Vec3 = {
      x: deltaC.x - alongNB * frameB.normal.x,
      y: deltaC.y - alongNB * frameB.normal.y,
      z: deltaC.z - alongNB * frameB.normal.z,
    };
    expect(length(lateral)).toBeLessThan(1e-10);

    // Idempotent when called again
    const matedAgain = mateFaces(mated, faceA, target, faceB);
    expect(matedAgain.position[0]).toBeCloseTo(mated.position[0], 10);
    expect(matedAgain.position[1]).toBeCloseTo(mated.position[1], 10);
    expect(matedAgain.position[2]).toBeCloseTo(mated.position[2], 10);
  });

  it('mates a 15° mitered leg end flush against the underside of a horizontal beam', () => {
    const beam = makeBoxPart('top_beam', 36, 1.5, 3.5);
    const beamInst = makeInstance('beam-1', 'top_beam', [0, 30, 0], [0, 0, 0, 1]);
    const beamBottom = faceById(beam, 'bottom'); // world normal (0, -1, 0), y = 29.25

    // Mitered leg: vertical along local X, top end face cut at 15° around Z
    const miterRad = (15 * Math.PI) / 180;
    const miterEndFace: Face = {
      id: 'miter_top',
      normal: { x: Math.cos(miterRad), y: Math.sin(miterRad), z: 0 },
      centroid: { x: 16, y: 0, z: 0 },
      vertices: [],
      origin: 'cut',
      cutMeta: { lineNumber: 3, kind: 'crosscut', miterDeg: 15, bevelDeg: 0 },
    };

    // Stand leg approximately upright (rotated +90° around Z so local +X points +Y)
    const legInst = makeInstance(
      'leg-1',
      'leg',
      [12, 16, 0],
      quatFromEulerDeg(0, 0, 90),
    );

    const mated = mateFaces(legInst, miterEndFace, beamInst, beamBottom);
    const afterEnd = getWorldFaceFrame(miterEndFace, mated);

    // Mitered end normal now points straight +Y (opposing beam bottom -Y)
    expect(dot(afterEnd.normal, { x: 0, y: 1, z: 0 })).toBeGreaterThan(1 - EPS);
    // End centroid lies exactly on beam underside y = 29.25
    expect(afterEnd.centroid.y).toBeCloseTo(29.25, 10);
    // Local +Z (width direction) has zero twist — still points world +Z
    const localZInWorld = applyQuat(mated.quaternion, { x: 0, y: 0, z: 1 });
    expect(localZInWorld.z).toBeCloseTo(1, 10);
  });
});

describe('flushFaces', () => {
  it('aligns nA codirectional with nB and snaps coplanar without flipping nearly-aligned parts', () => {
    const boardA = makeBoxPart('boardA', 24, 1.5, 3.5);
    const boardB = makeBoxPart('boardB', 36, 1.5, 3.5);

    // boardA is tilted by only 5° from boardB and offset in Y and X
    const moving = makeInstance(
      'a-1',
      'boardA',
      [10, 4, 5],
      quatFromEulerDeg(3, 0, 4),
    );
    const target = makeInstance('b-1', 'boardB', [0, 10, 0], [0, 0, 0, 1]);

    const topA = faceById(boardA, 'top');
    const topB = faceById(boardB, 'top');
    const beforeA = getWorldFaceFrame(topA, moving);
    const frameB = getWorldFaceFrame(topB, target);

    const flushed = flushFaces(moving, topA, target, topB);
    const afterA = getWorldFaceFrame(topA, flushed);

    // Co-directional normals: nA' · (+nB) > 1 - 1e-6
    expect(dot(afterA.normal, frameB.normal)).toBeGreaterThan(1 - EPS);

    // Signed plane distance === 0 (outer top faces lie on exact same plane y = 10.75)
    const signedDist = dot(sub(afterA.centroid, frameB.centroid), frameB.normal);
    expect(Math.abs(signedDist)).toBeLessThan(1e-10);
    expect(afterA.centroid.y).toBeCloseTo(10.75, 10);

    // Did NOT flip 180° upside down — local +X still points ~+X, not -X
    const localX = applyQuat(flushed.quaternion, { x: 1, y: 0, z: 0 });
    expect(localX.x).toBeGreaterThan(0.99);

    // Zero lateral sliding in XZ plane
    expect(afterA.centroid.x).toBeCloseTo(beforeA.centroid.x, 10);
    expect(afterA.centroid.z).toBeCloseTo(beforeA.centroid.z, 10);
  });

  it('preserves a prior Mate when followed by a perpendicular Flush', () => {
    const leg = makeBoxPart('leg', 24, 1.5, 3.5);
    const beam = makeBoxPart('beam', 36, 1.5, 3.5);

    const beamInst = makeInstance('beam-1', 'beam', [0, 25, 0], [0, 0, 0, 1]);
    // Leg rotated upright (+90° around Z) and offset in X/Y/Z
    const legInst = makeInstance(
      'leg-1',
      'leg',
      [10, 10, 8],
      quatFromEulerDeg(0, 0, 90),
    );

    const legEnd = faceById(leg, 'right'); // points +Y when rotated +90° Z
    const legFront = faceById(leg, 'front'); // points +Z
    const beamBottom = faceById(beam, 'bottom'); // points -Y
    const beamFront = faceById(beam, 'front'); // points +Z

    // Step 1: Mate leg end to beam underside
    const mated = mateFaces(legInst, legEnd, beamInst, beamBottom);
    // Step 2: Flush leg front face with beam front face
    const matedAndFlushed = flushFaces(mated, legFront, beamInst, beamFront);

    const finalEnd = getWorldFaceFrame(legEnd, matedAndFlushed);
    const finalFront = getWorldFaceFrame(legFront, matedAndFlushed);
    const targetBottom = getWorldFaceFrame(beamBottom, beamInst);
    const targetFront = getWorldFaceFrame(beamFront, beamInst);

    // Both Mate AND Flush invariants hold simultaneously
    expect(dot(finalEnd.normal, { x: -targetBottom.normal.x, y: -targetBottom.normal.y, z: -targetBottom.normal.z }))
      .toBeGreaterThan(1 - EPS);
    expect(Math.abs(dot(sub(finalEnd.centroid, targetBottom.centroid), targetBottom.normal)))
      .toBeLessThan(1e-10);

    expect(dot(finalFront.normal, targetFront.normal)).toBeGreaterThan(1 - EPS);
    expect(Math.abs(dot(sub(finalFront.centroid, targetFront.centroid), targetFront.normal)))
      .toBeLessThan(1e-10);
  });
});

describe('dropInstanceToFloor', () => {
  it('drops a floating horizontal 2x4 so world minY === 0 while preserving X, Z, and rotation', () => {
    const board = makeBoxPart('rail', 36, 1.5, 3.5);
    const floating = makeInstance('r-1', 'rail', [12, 24.5, -7], [0, 0, 0, 1]);

    const dropped = dropInstanceToFloor(floating, board);

    expect(dropped.position[0]).toBe(12);
    expect(dropped.position[1]).toBeCloseTo(0.75, 12);
    expect(dropped.position[2]).toBe(-7);
    expect(dropped.quaternion).toEqual([0, 0, 0, 1]);
    expect(computeWorldMinY(dropped, board)).toBeCloseTo(0, 12);
    // Does not mutate input
    expect(floating.position[1]).toBe(24.5);
  });

  it('computes exact world minY === 0 for a rotated board on edge and at compound angles', () => {
    const board = makeBoxPart('leg', 32, 1.5, 3.5);

    // Standing on 3.5" edge (rotated 90° around X)
    const onEdge = makeInstance(
      'l-1',
      'leg',
      [5, -10, 3],
      quatFromEulerDeg(90, 0, 0),
    );
    const droppedEdge = dropInstanceToFloor(onEdge, board);
    expect(droppedEdge.position[1]).toBeCloseTo(1.75, 10);
    expect(computeWorldMinY(droppedEdge, board)).toBeCloseTo(0, 12);

    // Arbitrary compound 3D rotation
    const tilted = makeInstance(
      'l-2',
      'leg',
      [-4, 100, 9],
      quatFromEulerDeg(33, -47, 19),
    );
    const droppedTilted = dropInstanceToFloor(tilted, board);
    expect(droppedTilted.position[0]).toBe(-4);
    expect(droppedTilted.position[2]).toBe(9);
    expect(droppedTilted.quaternion).toEqual(tilted.quaternion);
    expect(computeWorldMinY(droppedTilted, board)).toBeCloseTo(0, 12);
  });
});

describe('autoMateInstance', () => {
  it('simultaneously snaps a mate (0.15" gap) and a flush (0.10" proud) in one call with zero rotation', () => {
    const boardA = makeBoxPart('boardA', 10, 1.5, 3.5);
    const boardB = makeBoxPart('boardB', 10, 1.5, 3.5);
    const parts = new Map<string, ConvexPart>([
      ['boardA', boardA],
      ['boardB', boardB],
    ]);

    const target = makeInstance('b-1', 'boardB', [0, 0, 0], [0, 0, 0, 1]);
    // 0.15" gap between moving.left (5.15) and target.right (5.0),
    // and 0.10" proud between moving.top (0.85) and target.top (0.75)
    const moving = makeInstance('a-1', 'boardA', [10.15, 0.1, 0], [0, 0, 0, 1]);

    const result = autoMateInstance(moving, parts, [target, moving]);

    expect(result.applied).toBe(true);
    expect(result.matesApplied).toBe(1);
    expect(result.flushesApplied).toBe(1);
    expect(result.matchedConstraints).toHaveLength(2);
    expect(result.totalMoveDistance).toBeCloseTo(Math.hypot(0.15, 0.1), 10);
    expect(result.totalMoveDistance).toBeLessThan(0.25);

    // Exact snapped position, strictly zero rotation, original not mutated
    expect(result.instance.position[0]).toBeCloseTo(10, 10);
    expect(result.instance.position[1]).toBeCloseTo(0, 10);
    expect(result.instance.position[2]).toBeCloseTo(0, 10);
    expect(result.instance.quaternion).toEqual(moving.quaternion);
    expect(moving.position).toEqual([10.15, 0.1, 0]);

    // Idempotent once already snapped
    const second = autoMateInstance(result.instance, parts, [
      target,
      result.instance,
    ]);
    expect(second.applied).toBe(false);
    expect(second.matesApplied).toBe(0);
    expect(second.flushesApplied).toBe(0);
    expect(second.totalMoveDistance).toBe(0);
    expect(second.matchedConstraints).toEqual([]);
  });

  it('rejects faces at or beyond the 0.25" threshold (0.26" gap and exact 0.25" boundary)', () => {
    const board = makeBoxPart('board', 10, 1.5, 3.5);
    const parts = new Map<string, ConvexPart>([['board', board]]);

    const target = makeInstance('b-1', 'board', [0, 0, 0], [0, 0, 0, 1]);
    const gap026 = makeInstance('a-1', 'board', [10.26, 0, 0], [0, 0, 0, 1]);
    const gap025 = makeInstance('a-2', 'board', [10.25, 0, 0], [0, 0, 0, 1]);

    const res026 = autoMateInstance(gap026, parts, [target, gap026]);
    expect(res026.applied).toBe(false);
    expect(res026.matesApplied).toBe(0);
    expect(res026.flushesApplied).toBe(0);
    expect(res026.totalMoveDistance).toBe(0);
    expect(res026.matchedConstraints).toEqual([]);
    expect(res026.instance.position).toEqual([10.26, 0, 0]);

    const res025 = autoMateInstance(gap025, parts, [target, gap025]);
    expect(res025.applied).toBe(false);
    expect(res025.totalMoveDistance).toBe(0);
    expect(res025.instance.position).toEqual([10.25, 0, 0]);
  });

  it('rejects rotated faces (5° and 0.6° off parallel) and never rotates the moving part', () => {
    const board = makeBoxPart('board', 10, 1.5, 3.5);
    const parts = new Map<string, ConvexPart>([['board', board]]);

    const target = makeInstance('b-1', 'board', [0, 0, 0], [0, 0, 0, 1]);

    const rotated5 = makeInstance(
      'a-1',
      'board',
      [10.1, 0, 0],
      quatFromEulerDeg(0, 5, 0),
    );
    const res5 = autoMateInstance(rotated5, parts, [target, rotated5]);
    expect(res5.applied).toBe(false);
    expect(res5.matesApplied).toBe(0);
    expect(res5.flushesApplied).toBe(0);
    expect(res5.instance.quaternion).toEqual(rotated5.quaternion);
    expect(res5.instance.position).toEqual(rotated5.position);

    const rotated06 = makeInstance(
      'a-2',
      'board',
      [10.1, 0, 0],
      quatFromEulerDeg(0, 0.6, 0),
    );
    const res06 = autoMateInstance(rotated06, parts, [target, rotated06]);
    expect(res06.applied).toBe(false);
    expect(res06.instance.quaternion).toEqual(rotated06.quaternion);
  });

  it('rejects distant parts on the same plane (30" lateral separation)', () => {
    const board = makeBoxPart('board', 10, 1.5, 3.5);
    const parts = new Map<string, ConvexPart>([['board', board]]);

    const target = makeInstance('b-1', 'board', [0, 0, 0], [0, 0, 0, 1]);
    // Top face is only 0.10" off coplanar, but 30" away laterally along X
    const far = makeInstance('a-1', 'board', [40, 0.1, 0], [0, 0, 0, 1]);

    const result = autoMateInstance(far, parts, [target, far]);
    expect(result.applied).toBe(false);
    expect(result.matesApplied).toBe(0);
    expect(result.flushesApplied).toBe(0);
    expect(result.matchedConstraints).toEqual([]);
    expect(result.instance.position).toEqual([40, 0.1, 0]);
  });

  it('pulls a slight < 0.25" overlap (0.10" penetration) cleanly back out to exact contact', () => {
    const board = makeBoxPart('board', 10, 1.5, 3.5);
    const parts = new Map<string, ConvexPart>([['board', board]]);

    const target = makeInstance('b-1', 'board', [0, 0, 0], [0, 0, 0, 1]);
    // moving.left is at x = 4.9 while target.right is at x = 5.0 (0.10" penetration)
    const overlapping = makeInstance('a-1', 'board', [9.9, 0, 0], [0, 0, 0, 1]);

    const result = autoMateInstance(overlapping, parts, [target, overlapping]);

    expect(result.applied).toBe(true);
    expect(result.matesApplied).toBe(1);
    expect(result.flushesApplied).toBe(0);
    expect(result.totalMoveDistance).toBeCloseTo(0.1, 10);
    expect(result.instance.position[0]).toBeCloseTo(10, 10);
    expect(result.instance.position[1]).toBeCloseTo(0, 10);
    expect(result.instance.position[2]).toBeCloseTo(0, 10);
    expect(result.instance.quaternion).toEqual(overlapping.quaternion);

    const frameA = getWorldFaceFrame(faceById(board, 'left'), result.instance);
    const frameB = getWorldFaceFrame(faceById(board, 'right'), target);
    const residualDelta = dot(sub(frameB.centroid, frameA.centroid), frameB.normal);
    expect(Math.abs(residualDelta)).toBeLessThan(1e-10);
  });

  it('solves a 3-axis corner snap within budget and skips constraints that would push ||ΔP|| >= 0.25"', () => {
    const wall = makeBoxPart('wall', 10, 10, 3.5);
    const floor = makeBoxPart('floor', 10, 1.5, 3.5);
    const block = makeBoxPart('block', 4, 4, 3.5);
    const parts = new Map<string, ConvexPart>([
      ['wall', wall],
      ['floor', floor],
      ['block', block],
    ]);

    // wall.right at x = 0, wall.front at z = 1.75
    const wallInst = makeInstance('wall-1', 'wall', [-5, 5, 0], [0, 0, 0, 1]);
    // floor.top at y = 0, floor.front at z = 1.75
    const floorInst = makeInstance('floor-1', 'floor', [5, -0.75, 0], [0, 0, 0, 1]);

    // Case 1: All 3 axes within combined budget: hypot(0.10, 0.08, 0.09) ≈ 0.1565 < 0.25
    const cornerNear = makeInstance(
      'block-1',
      'block',
      [2.1, 2.08, 0.09],
      [0, 0, 0, 1],
    );
    const res3 = autoMateInstance(cornerNear, parts, [
      wallInst,
      floorInst,
      cornerNear,
    ]);

    expect(res3.applied).toBe(true);
    expect(res3.matesApplied).toBe(2);
    expect(res3.flushesApplied).toBe(1);
    expect(res3.matchedConstraints).toHaveLength(3);
    expect(res3.totalMoveDistance).toBeCloseTo(Math.hypot(0.1, 0.08, 0.09), 10);
    expect(res3.instance.position[0]).toBeCloseTo(2, 10);
    expect(res3.instance.position[1]).toBeCloseTo(2, 10);
    expect(res3.instance.position[2]).toBeCloseTo(0, 10);
    expect(res3.instance.quaternion).toEqual(cornerNear.quaternion);

    // Case 2: 2nd constraint pushes combined ||ΔP|| >= 0.25" (hypot(0.18, 0.19) ≈ 0.2617 >= 0.25)
    // Z is already flush (delta = 0); X mate (0.18) applies, Y mate (0.19) must be skipped!
    const cornerOver2 = makeInstance(
      'block-2',
      'block',
      [2.18, 2.19, 0],
      [0, 0, 0, 1],
    );
    const resOver2 = autoMateInstance(cornerOver2, parts, [
      wallInst,
      floorInst,
      cornerOver2,
    ]);

    expect(resOver2.applied).toBe(true);
    expect(resOver2.matesApplied).toBe(1);
    expect(resOver2.flushesApplied).toBe(0);
    expect(resOver2.totalMoveDistance).toBeCloseTo(0.18, 10);
    expect(resOver2.instance.position[0]).toBeCloseTo(2, 10);
    expect(resOver2.instance.position[1]).toBeCloseTo(2.19, 10);
    expect(resOver2.instance.position[2]).toBeCloseTo(0, 10);

    // Case 3: 3rd constraint pushes combined ||ΔP|| >= 0.25":
    // Z flush (0.10) + X mate (0.18) => hypot(0.10, 0.18) ≈ 0.2059 < 0.25 (accepted),
    // Y mate (0.19) => hypot(0.10, 0.18, 0.19) ≈ 0.2802 >= 0.25 (skipped!)
    const cornerOver3 = makeInstance(
      'block-3',
      'block',
      [2.18, 2.19, 0.1],
      [0, 0, 0, 1],
    );
    const resOver3 = autoMateInstance(cornerOver3, parts, [
      wallInst,
      floorInst,
      cornerOver3,
    ]);

    expect(resOver3.applied).toBe(true);
    expect(resOver3.matesApplied).toBe(1);
    expect(resOver3.flushesApplied).toBe(1);
    expect(resOver3.totalMoveDistance).toBeCloseTo(Math.hypot(0.1, 0.18), 10);
    expect(resOver3.instance.position[0]).toBeCloseTo(2, 10);
    expect(resOver3.instance.position[1]).toBeCloseTo(2.19, 10);
    expect(resOver3.instance.position[2]).toBeCloseTo(0, 10);
  });

  it('preserves an already-mated delta = 0 contact when flushing an orthogonal or angled face', () => {
    const board = makeBoxPart('board', 10, 1.5, 3.5);
    const parts = new Map<string, ConvexPart>([['board', board]]);

    const target = makeInstance('b-1', 'board', [0, 0, 0], [0, 0, 0, 1]);
    // Already mated on X (moving.left === target.right === 5.0), 0.12" proud on Y
    const moving = makeInstance('a-1', 'board', [10, 0.12, 0], [0, 0, 0, 1]);

    const result = autoMateInstance(moving, parts, [target, moving]);

    expect(result.applied).toBe(true);
    expect(result.matesApplied).toBe(0);
    expect(result.flushesApplied).toBe(1);
    expect(result.totalMoveDistance).toBeCloseTo(0.12, 10);
    expect(result.instance.position[0]).toBeCloseTo(10, 10);
    expect(result.instance.position[1]).toBeCloseTo(0, 10);
    expect(result.instance.position[2]).toBeCloseTo(0, 10);

    // Non-orthogonal 2x2 test: already mated on X (n = +X, delta = 0) while a 45° face
    // is 0.10" off — must slide strictly along Y by 0.10 * sqrt(2) so X mate stays delta = 0!
    const invSqrt2 = Math.SQRT1_2;
    const slopedPart: ConvexPart = {
      ...makeBoxPart('sloped', 2, 2, 2),
      faces: [
        faceById(makeBoxPart('sloped', 2, 2, 2), 'left'),
        {
          id: 'miter45',
          normal: { x: -invSqrt2, y: -invSqrt2, z: 0 },
          centroid: { x: 0, y: 0, z: 0 },
          vertices: [
            { x: -1, y: 1, z: -1 },
            { x: 1, y: -1, z: -1 },
            { x: 1, y: -1, z: 1 },
            { x: -1, y: 1, z: 1 },
          ],
          origin: 'cut',
        },
      ],
    };
    const rampTarget: ConvexPart = {
      ...makeBoxPart('ramp', 2, 2, 2),
      faces: [
        {
          id: 'ramp45',
          normal: { x: invSqrt2, y: invSqrt2, z: 0 },
          centroid: { x: 0, y: 0, z: 0 },
          vertices: [
            { x: -1, y: 1, z: 1 },
            { x: 1, y: -1, z: 1 },
            { x: 1, y: -1, z: -1 },
            { x: -1, y: 1, z: -1 },
          ],
          origin: 'cut',
        },
      ],
    };
    const wallPart = makeBoxPart('guideWall', 2, 6, 2);

    const angledParts = new Map<string, ConvexPart>([
      ['sloped', slopedPart],
      ['ramp', rampTarget],
      ['guideWall', wallPart],
    ]);

    // guideWall.right is at x = -1, mating sloped.left (local x = -1 -> world x = -1 when pos.x = 0)
    const guideInst = makeInstance('guide-1', 'guideWall', [-2, 0, 0], [0, 0, 0, 1]);
    // ramp45 passes through (0, 0, 0) with normal (+1/√2, +1/√2, 0)
    const rampInst = makeInstance('ramp-1', 'ramp', [0, 0, 0], [0, 0, 0, 1]);
    // sloped is at (0, 0.10 * sqrt(2), 0): X mate has delta = 0, miter45 has delta = -0.10
    const shiftY = 0.1 * Math.SQRT2;
    const slopedInst = makeInstance('sloped-1', 'sloped', [0, shiftY, 0], [0, 0, 0, 1]);

    const angledRes = autoMateInstance(slopedInst, angledParts, [
      guideInst,
      rampInst,
      slopedInst,
    ]);

    expect(angledRes.applied).toBe(true);
    expect(angledRes.matesApplied).toBe(1);
    expect(angledRes.flushesApplied).toBe(0);
    // Preserved X = 0 mate strictly while sliding along Y by -0.10 * sqrt(2)
    expect(angledRes.instance.position[0]).toBeCloseTo(0, 10);
    expect(angledRes.instance.position[1]).toBeCloseTo(0, 10);
    expect(angledRes.instance.position[2]).toBeCloseTo(0, 10);
    expect(angledRes.totalMoveDistance).toBeCloseTo(shiftY, 10);
  });
});

describe('extractPartEdges and mateEdges', () => {
  it('deterministically deduplicates all 12 undirected edges of a rectangular box', () => {
    const board = makeBoxPart('beam', 36, 1.5, 3.5);
    const edgesA = extractPartEdges(board);
    const edgesB = extractPartEdges(board);

    expect(edgesA).toHaveLength(12);
    expect(edgesA).toEqual(edgesB);

    // Every edge has unit direction, accurate length, and exact midpoint
    let len36 = 0;
    let len15 = 0;
    let len35 = 0;
    for (const edge of edgesA) {
      expect(length(edge.direction)).toBeCloseTo(1, 10);
      expect(edge.midpoint.x).toBeCloseTo(0.5 * (edge.start.x + edge.end.x), 10);
      expect(edge.midpoint.y).toBeCloseTo(0.5 * (edge.start.y + edge.end.y), 10);
      expect(edge.midpoint.z).toBeCloseTo(0.5 * (edge.start.z + edge.end.z), 10);
      if (Math.abs(edge.length - 36) < 1e-6) len36++;
      else if (Math.abs(edge.length - 1.5) < 1e-6) len15++;
      else if (Math.abs(edge.length - 3.5) < 1e-6) len35++;
    }
    expect(len36).toBe(4);
    expect(len15).toBe(4);
    expect(len35).toBe(4);
  });

  it('mates parallel edges strictly coincident with zero rotation and zero longitudinal sliding', () => {
    const boardA = makeBoxPart('boardA', 20, 1.5, 3.5);
    const boardB = makeBoxPart('boardB', 36, 1.5, 3.5);

    // Rotate both boards around X so they share an angled parallel edge direction along X (and test non-identity quaternion preservation!)
    const rotA = quatFromEulerDeg(25, 0, 0);
    const rotB = quatFromEulerDeg(-15, 0, 0);
    const moving = makeInstance('a-1', 'boardA', [12, 8, 6], rotA);
    const target = makeInstance('b-1', 'boardB', [-5, 2, -4], rotB);

    const edgesA = extractPartEdges(boardA);
    const edgesB = extractPartEdges(boardB);

    // Pick a longitudinal (+X) edge on each board
    const edgeA = edgesA.find((e) => Math.abs(e.direction.x) > 0.99 && e.start.y > 0 && e.start.z > 0)!;
    const edgeB = edgesB.find((e) => Math.abs(e.direction.x) > 0.99 && e.start.y > 0 && e.start.z < 0)!;
    expect(edgeA).toBeDefined();
    expect(edgeB).toBeDefined();

    const beforeA = getWorldEdgeFrame(edgeA, moving);
    const worldB = getWorldEdgeFrame(edgeB, target);

    const res = mateEdges(moving, edgeA, target, edgeB);
    expect(res.parallel).toBe(true);
    expect(res.translationDistance).toBeGreaterThan(0);

    // Strictly ZERO rotation: quaternion is identical to moving.quaternion
    expect(res.instance.quaternion).toEqual(moving.quaternion);
    // Input instance is not mutated
    expect(moving.position).toEqual([12, 8, 6]);

    const afterA = getWorldEdgeFrame(edgeA, res.instance);

    // Zero longitudinal sliding along edgeB's direction (+X): X coordinate of midpoint unchanged!
    const deltaMid = sub(afterA.midpoint, beforeA.midpoint);
    expect(Math.abs(dot(deltaMid, worldB.direction))).toBeLessThan(1e-10);
    expect(afterA.midpoint.x).toBeCloseTo(beforeA.midpoint.x, 10);

    // Strictly collinear / coincident: perpendicular distance from both endpoints of edgeA' to line edgeB is 0
    const distPointToLineB = (p: Vec3): number => {
      const v = sub(p, worldB.midpoint);
      const proj = dot(v, worldB.direction);
      const perp: Vec3 = {
        x: v.x - proj * worldB.direction.x,
        y: v.y - proj * worldB.direction.y,
        z: v.z - proj * worldB.direction.z,
      };
      return length(perp);
    };
    expect(distPointToLineB(afterA.start)).toBeLessThan(1e-10);
    expect(distPointToLineB(afterA.end)).toBeLessThan(1e-10);
    expect(distPointToLineB(afterA.midpoint)).toBeLessThan(1e-10);

    // Idempotent when called again
    const again = mateEdges(res.instance, edgeA, target, edgeB);
    expect(again.parallel).toBe(true);
    expect(again.translationDistance).toBeLessThan(1e-10);
    expect(again.instance.position[0]).toBeCloseTo(res.instance.position[0], 10);
    expect(again.instance.position[1]).toBeCloseTo(res.instance.position[1], 10);
    expect(again.instance.position[2]).toBeCloseTo(res.instance.position[2], 10);
  });

  it('snaps non-parallel skew edges at their exact closest points with zero rotation and parallel: false', () => {
    const boardA = makeBoxPart('boardA', 20, 1.5, 3.5);
    const boardB = makeBoxPart('boardB', 20, 1.5, 3.5);

    const rotA = quatFromEulerDeg(0, 15, 0);
    const rotB = quatFromEulerDeg(0, 75, 0); // 60° skew relative to boardA
    const moving = makeInstance('a-1', 'boardA', [2, 10, 3], rotA);
    const target = makeInstance('b-1', 'boardB', [0, 0, 0], rotB);

    const edgeA = extractPartEdges(boardA).find(
      (e) => Math.abs(e.direction.x) > 0.99 && e.start.y > 0 && e.start.z > 0,
    )!;
    const edgeB = extractPartEdges(boardB).find(
      (e) => Math.abs(e.direction.x) > 0.99 && e.start.y > 0 && e.start.z > 0,
    )!;

    const res = mateEdges(moving, edgeA, target, edgeB);
    expect(res.parallel).toBe(false);
    expect(res.translationDistance).toBeGreaterThan(0);

    // Strictly ZERO rotation
    expect(res.instance.quaternion).toEqual(moving.quaternion);

    // After snapping, the two 3D line segments touch at distance === 0
    const afterA = getWorldEdgeFrame(edgeA, res.instance);
    const worldB = getWorldEdgeFrame(edgeB, target);
    const [qA, qB] = closestPointsOnSegments(
      new Vector3(afterA.start.x, afterA.start.y, afterA.start.z),
      new Vector3(afterA.end.x, afterA.end.y, afterA.end.z),
      new Vector3(worldB.start.x, worldB.start.y, worldB.start.z),
      new Vector3(worldB.end.x, worldB.end.y, worldB.end.z),
    );
    expect(qA.distanceTo(qB)).toBeLessThan(1e-10);
  });
});

function computeDisplayedBounds(
  instance: PartInstance,
  part: ConvexPart,
  offset: Vec3,
) {
  const q = new Quaternion(...instance.quaternion).normalize();
  const pos = new Vector3(
    instance.position[0] + offset.x,
    instance.position[1] + offset.y,
    instance.position[2] + offset.z,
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

function aabbGap3D(
  a: ReturnType<typeof computeDisplayedBounds>,
  b: ReturnType<typeof computeDisplayedBounds>,
): number {
  const gx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const gy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
  const gz = Math.max(0, a.minZ - b.maxZ, b.minZ - a.maxZ);
  return Math.hypot(gx, gy, gz);
}

function aabbsOverlap3D(
  a: ReturnType<typeof computeDisplayedBounds>,
  b: ReturnType<typeof computeDisplayedBounds>,
): boolean {
  return (
    a.maxX > b.minX &&
    b.maxX > a.minX &&
    a.maxY > b.minY &&
    b.maxY > a.minY &&
    a.maxZ > b.minZ &&
    b.maxZ > a.minZ
  );
}

describe('computeAssemblyExplodeOffsets', () => {
  it('returns zero offset for a single instance and empty map for zero instances', () => {
    const board = makeBoxPart('board', 24, 1.5, 3.5);
    const parts = new Map<string, ConvexPart>([['board', board]]);

    expect(computeAssemblyExplodeOffsets(parts, []).size).toBe(0);

    const single = makeInstance('only-1', 'board', [5, 0.75, -3], [0, 0, 0, 1]);
    const offsets = computeAssemblyExplodeOffsets(parts, [single]);
    expect(offsets.get('only-1')).toEqual({ x: 0, y: 0, z: 0 });
    expect(single.position).toEqual([5, 0.75, -3]);
  });

  it('separates two face-to-face mated boxes with >= 2" gap, displayMinY >= 0, and zero mutation', () => {
    const board = makeBoxPart('board', 12, 1.5, 3.5);
    const parts = new Map<string, ConvexPart>([['board', board]]);

    // Stacked vertically face-to-face on the workshop floor (minY = 0 and minY = 1.5)
    const bottom = makeInstance('b-1', 'board', [0, 0.75, 0], [0, 0, 0, 1]);
    const top = makeInstance('b-2', 'board', [0, 2.25, 0], [0, 0, 0, 1]);
    const offsets = computeAssemblyExplodeOffsets(parts, [bottom, top]);

    const offBottom = offsets.get('b-1')!;
    const offTop = offsets.get('b-2')!;
    expect(offBottom).toBeDefined();
    expect(offTop).toBeDefined();

    const boundsBottom = computeDisplayedBounds(bottom, board, offBottom);
    const boundsTop = computeDisplayedBounds(top, board, offTop);

    expect(boundsBottom.minY).toBeGreaterThanOrEqual(-1e-6);
    expect(boundsTop.minY).toBeGreaterThanOrEqual(-1e-6);
    expect(aabbsOverlap3D(boundsBottom, boundsTop)).toBe(false);
    expect(aabbGap3D(boundsBottom, boundsTop)).toBeGreaterThanOrEqual(2);

    // Input instances were never mutated
    expect(bottom.position).toEqual([0, 0.75, 0]);
    expect(top.position).toEqual([0, 2.25, 0]);
  });

  it('separates two overlapping / identical-center parts cleanly (>= 2" gap) with no NaN', () => {
    const board = makeBoxPart('board', 10, 1.5, 3.5);
    const parts = new Map<string, ConvexPart>([['board', board]]);

    const a = makeInstance('dup-1', 'board', [0, 0.75, 0], [0, 0, 0, 1]);
    const b = makeInstance('dup-2', 'board', [0, 0.75, 0], [0, 0, 0, 1]);
    const offsets = computeAssemblyExplodeOffsets(parts, [a, b]);

    const offA = offsets.get('dup-1')!;
    const offB = offsets.get('dup-2')!;
    for (const off of [offA, offB]) {
      expect(Number.isFinite(off.x)).toBe(true);
      expect(Number.isFinite(off.y)).toBe(true);
      expect(Number.isFinite(off.z)).toBe(true);
    }

    const boundsA = computeDisplayedBounds(a, board, offA);
    const boundsB = computeDisplayedBounds(b, board, offB);
    expect(boundsA.minY).toBeGreaterThanOrEqual(-1e-6);
    expect(boundsB.minY).toBeGreaterThanOrEqual(-1e-6);
    expect(aabbsOverlap3D(boundsA, boundsB)).toBe(false);
    expect(aabbGap3D(boundsA, boundsB)).toBeGreaterThanOrEqual(2);
  });

  it('separates ALL pairs in the full 11-part default Sawhorse assembly with >= 2" gap, zero AABB overlap, and displayMinY >= 0', () => {
    const evaluated = evaluateCutScript(DEFAULT_SAWHORSE_DSL);
    const instances = createDefaultSawhorseInstances(evaluated.parts);
    expect(instances).toHaveLength(11);

    const originalPositions = instances.map((i) => [...i.position]);
    const offsetsA = computeAssemblyExplodeOffsets(evaluated.parts, instances);
    const offsetsB = computeAssemblyExplodeOffsets(evaluated.parts, instances);

    // Deterministic output & zero mutation of PartInstance.position
    expect(offsetsA).toEqual(offsetsB);
    instances.forEach((inst, idx) => {
      expect(inst.position).toEqual(originalPositions[idx]);
    });

    const displayedBounds = instances.map((inst) => {
      const part = evaluated.parts.get(inst.partId)!;
      const off = offsetsA.get(inst.id)!;
      expect(off).toBeDefined();
      expect(Number.isFinite(off.x)).toBe(true);
      expect(Number.isFinite(off.y)).toBe(true);
      expect(Number.isFinite(off.z)).toBe(true);
      const b = computeDisplayedBounds(inst, part, off);
      expect(b.minY).toBeGreaterThanOrEqual(-1e-6);
      return { id: inst.id, bounds: b };
    });

    for (let i = 0; i < displayedBounds.length; i++) {
      for (let j = i + 1; j < displayedBounds.length; j++) {
        const a = displayedBounds[i];
        const b = displayedBounds[j];
        expect(
          aabbsOverlap3D(a.bounds, b.bounds),
          `Expected zero displayed AABB overlap between ${a.id} and ${b.id}`,
        ).toBe(false);
        expect(
          aabbGap3D(a.bounds, b.bounds),
          `Expected >= 2" gap between ${a.id} and ${b.id}`,
        ).toBeGreaterThanOrEqual(2);
      }
    }
  });
});

describe('minimal-dimension assembly constraints', () => {
  it('ParallelMode "nearest" never flips already co-directional faces and picks closest mode for acute/obtuse angles', () => {
    const board = makeBoxPart('board', 24, 1.5, 3.5);
    const topFace = faceById(board, 'top');
    const target = makeInstance('target', 'board', [0, 0.75, 0], [0, 0, 0, 1]);

    // 1. Already co-directional: exact zero-op (no 180° flip, exact position & quaternion!)
    const movingSame = makeInstance('m1', 'board', [10, 5, 3], [0, 0, 0, 1]);
    const alignedSame = alignFacesParallel(movingSame, topFace, target, topFace, 'nearest');
    expect(alignedSame.position).toEqual([10, 5, 3]);
    expect(alignedSame.quaternion).toEqual([0, 0, 0, 1]);

    // 2. Acute angle (20°): aligns co-directionally (+Y), NOT opposing (-Y)
    const movingAcute = makeInstance('m2', 'board', [10, 5, 0], quatFromEulerDeg(0, 0, 20));
    const alignedAcute = alignFacesParallel(movingAcute, topFace, target, topFace, 'nearest');
    const acuteFrame = getWorldFaceFrame(topFace, alignedAcute);
    expect(acuteFrame.normal.y).toBeCloseTo(1, 6);

    // 3. Obtuse angle (160°): aligns opposing (-Y) by 20°, NOT flipping 160° to +Y
    const movingObtuse = makeInstance('m3', 'board', [10, 5, 0], quatFromEulerDeg(0, 0, 160));
    const alignedObtuse = alignFacesParallel(movingObtuse, topFace, target, topFace, 'nearest');
    const obtuseFrame = getWorldFaceFrame(topFace, alignedObtuse);
    expect(obtuseFrame.normal.y).toBeCloseTo(-1, 6);
  });

  it('zero-op short-circuits return exact unchanged position and quaternion when already aligned/coplanar', () => {
    const board = makeBoxPart('board', 24, 1.5, 3.5);
    const rightFace = faceById(board, 'right');
    const leftFace = faceById(board, 'left');
    const topFace = faceById(board, 'top');

    const a = makeInstance('a', 'board', [0, 0.75, 0], [0, 0, 0, 1]);
    const b = makeInstance('b', 'board', [24, 0.75, 0], [0, 0, 0, 1]);

    // Already mated (right face of A touches left face of B)
    const mated = mateFaces(b, leftFace, a, rightFace);
    expect(mated.position).toEqual([24, 0.75, 0]);
    expect(mated.quaternion).toEqual([0, 0, 0, 1]);

    // Already flush (top of B coplanar with top of A)
    const flushed = flushFaces(b, topFace, a, topFace);
    expect(flushed.position).toEqual([24, 0.75, 0]);
    expect(flushed.quaternion).toEqual([0, 0, 0, 1]);
  });

  it('preserves lockedNormals via exact 1-DOF rotation for both angled faces and 180° flips', () => {
    // 1. 180° flip with locked normal along world Z -> rotates around Z (NOT world Y!)
    const q180 = computeShortestArcRotation(
      { x: 1, y: 0, z: 0 },
      { x: -1, y: 0, z: 0 },
      { lockedNormals: [{ x: 0, y: 0, z: 1 }] },
    );
    const mappedNormal180 = applyQuat(q180, { x: 1, y: 0, z: 0 });
    const mappedLocked180 = applyQuat(q180, { x: 0, y: 0, z: 1 });
    expect(dot(mappedNormal180, { x: -1, y: 0, z: 0 })).toBeGreaterThan(1 - 1e-10);
    expect(dot(mappedLocked180, { x: 0, y: 0, z: 1 })).toBeGreaterThan(1 - 1e-10);

    // 2. Angled face (30° bevel) rotated 90° around locked normal (0, 1, 0):
    // Shortest-arc would tilt the locked normal off +Y, whereas 1-DOF rotation around locked +Y preserves it!
    const rad = (30 * Math.PI) / 180;
    const nA: Vec3 = { x: Math.cos(rad), y: Math.sin(rad), z: 0 };
    const targetDir: Vec3 = { x: 0, y: Math.sin(rad), z: Math.cos(rad) };
    const qAngled = computeShortestArcRotation(nA, targetDir, {
      lockedNormals: [{ x: 0, y: 1, z: 0 }],
    });
    const mappedN = applyQuat(qAngled, nA);
    const mappedLocked = applyQuat(qAngled, { x: 0, y: 1, z: 0 });
    expect(dot(mappedN, targetDir)).toBeGreaterThan(1 - 1e-10);
    expect(dot(mappedLocked, { x: 0, y: 1, z: 0 })).toBeGreaterThan(1 - 1e-10);
  });

  it('avoids oblique multi-axis twist on angled faces by preferring a clean 1-axis world or local rotation', () => {
    // Beveled end face (15° bevel) on a horizontal board: align yaw by 90° around world Y.
    // Shortest-arc would tilt the board off the workshop floor; 1-axis world Y rotation keeps local +Y === (0, 1, 0)!
    const bevelRad = (15 * Math.PI) / 180;
    const nA: Vec3 = { x: Math.cos(bevelRad), y: Math.sin(bevelRad), z: 0 };
    const targetDir: Vec3 = { x: 0, y: Math.sin(bevelRad), z: Math.cos(bevelRad) };

    const qTuple = computeShortestArcRotation(nA, targetDir);
    const mappedN = applyQuat(qTuple, nA);
    const mappedUp = applyQuat(qTuple, { x: 0, y: 1, z: 0 });

    expect(dot(mappedN, targetDir)).toBeGreaterThan(1 - 1e-10);
    // Board stays completely flat on the floor (pure Y rotation, zero X/Z tilt!)
    expect(mappedUp.x).toBeCloseTo(0, 10);
    expect(mappedUp.y).toBeCloseTo(1, 10);
    expect(mappedUp.z).toBeCloseTo(0, 10);

    // Also test clean 1-axis rotation around a tilted part's local principal axis
    const tiltQ = quatFromEulerDeg(30, 0, 0);
    const localAxes: Vec3[] = [
      applyQuat(tiltQ, { x: 1, y: 0, z: 0 }),
      applyQuat(tiltQ, { x: 0, y: 1, z: 0 }),
      applyQuat(tiltQ, { x: 0, y: 0, z: 1 }),
    ];
    // Rotate an angled normal by 60° around local Y axis
    const nLocalStart = applyQuat(tiltQ, {
      x: Math.cos(bevelRad),
      y: Math.sin(bevelRad),
      z: 0,
    });
    const yaw60Local = new Quaternion().setFromAxisAngle(
      new Vector3(localAxes[1].x, localAxes[1].y, localAxes[1].z),
      Math.PI / 3,
    );
    const targetLocalV = new Vector3(
      nLocalStart.x,
      nLocalStart.y,
      nLocalStart.z,
    ).applyQuaternion(yaw60Local);
    const targetLocal: Vec3 = {
      x: targetLocalV.x,
      y: targetLocalV.y,
      z: targetLocalV.z,
    };

    const qLocal = computeShortestArcRotation(nLocalStart, targetLocal, {
      localAxes,
    });
    expect(dot(applyQuat(qLocal, nLocalStart), targetLocal)).toBeGreaterThan(1 - 1e-10);
    // Part's local Y axis remains strictly invariant!
    expect(dot(applyQuat(qLocal, localAxes[1]), localAxes[1])).toBeGreaterThan(1 - 1e-10);
  });

  it('180° flip on tilted board prefers part local principal axis orthogonal to nA closest to world Y', () => {
    const tiltQ = quatFromEulerDeg(25, 0, 20);
    const localX = applyQuat(tiltQ, { x: 1, y: 0, z: 0 });
    const localY = applyQuat(tiltQ, { x: 0, y: 1, z: 0 });
    const localZ = applyQuat(tiltQ, { x: 0, y: 0, z: 1 });
    // Flip localX -> -localX: both localY and localZ are orthogonal to localX, and localY is closest to world Y!
    const q180 = computeShortestArcRotation(
      localX,
      { x: -localX.x, y: -localX.y, z: -localX.z },
      { localAxes: [localX, localY, localZ] },
    );
    expect(dot(applyQuat(q180, localX), { x: -localX.x, y: -localX.y, z: -localX.z })).toBeGreaterThan(1 - 1e-10);
    // localY stays strictly upright (dot === 1), NOT inverted!
    expect(dot(applyQuat(q180, localY), localY)).toBeGreaterThan(1 - 1e-10);
  });
});
