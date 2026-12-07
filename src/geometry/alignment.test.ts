import { describe, expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from 'three';
import type { ConvexPart, Face, PartInstance, Vec3 } from '../types';
import {
  alignFacesParallel,
  computeShortestArcRotation,
  dropInstanceToFloor,
  flipParallelFace,
  flushFaces,
  getWorldFaceFrame,
  mateFaces,
} from './alignment';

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
