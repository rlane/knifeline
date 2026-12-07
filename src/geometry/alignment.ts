import { Quaternion, Vector3 } from 'three';
import type { ConvexPart, Face, PartInstance, Vec3 } from '../types';
import { measureFaces } from './measurement';

export interface WorldFaceFrame {
  normal: Vec3;
  centroid: Vec3;
}

export type ParallelMode = 'opposing' | 'codirectional';

export interface AutoMateResult {
  instance: PartInstance;
  applied: boolean;
  matesApplied: number;
  flushesApplied: number;
  totalMoveDistance: number;
  matchedConstraints: Array<{
    kind: 'mate' | 'flush';
    targetInstanceId: string;
    faceIdA: string;
    faceIdB: string;
    delta: number;
  }>;
}

const PARALLEL_DOT_THRESHOLD = 1 - 1e-6;
const ANTIPARALLEL_DOT_THRESHOLD = -1 + 1e-6;
const HORIZONTAL_FACE_Y_THRESHOLD = 0.1;
const UP_REF_FALLBACK_THRESHOLD = 0.9;
const EPSILON = 1e-12;
const AUTO_MATE_PARALLEL_COS = Math.cos((0.5 * Math.PI) / 180);
const AUTO_MATE_LOCKED_EPS = 1e-5;
const AUTO_MATE_MOVE_EPS = 1e-6;
const AUTO_MATE_DELTA_TIE_EPS = 1e-9;
const AUTO_MATE_PARALLEL_NORMAL_DOT = 0.999;
const AUTO_MATE_TRIPLE_NORMAL_SIN = 0.05;

function cleanZero(value: number): number {
  return value === 0 ? 0 : value;
}

function toVec3(v: Vector3): Vec3 {
  return {
    x: cleanZero(v.x),
    y: cleanZero(v.y),
    z: cleanZero(v.z),
  };
}

function toVec3Tuple(v: Vector3): [number, number, number] {
  return [cleanZero(v.x), cleanZero(v.y), cleanZero(v.z)];
}

function toQuatTuple(q: Quaternion): [number, number, number, number] {
  return [cleanZero(q.x), cleanZero(q.y), cleanZero(q.z), cleanZero(q.w)];
}

function toNormalizedQuaternion(
  q: [number, number, number, number],
): Quaternion {
  const quat = new Quaternion(q[0], q[1], q[2], q[3]);
  if (quat.lengthSq() < EPSILON) {
    return new Quaternion(0, 0, 0, 1);
  }
  return quat.normalize();
}

/**
 * Transforms a face's local unit outward normal and area-weighted centroid into world space.
 */
export function getWorldFaceFrame(
  face: Face,
  instance: PartInstance,
): WorldFaceFrame {
  const q = toNormalizedQuaternion(instance.quaternion);
  const pos = new Vector3(
    instance.position[0],
    instance.position[1],
    instance.position[2],
  );

  const worldNormal = new Vector3(
    face.normal.x,
    face.normal.y,
    face.normal.z,
  ).applyQuaternion(q);
  if (worldNormal.lengthSq() > EPSILON) {
    worldNormal.normalize();
  }

  const worldCentroid = new Vector3(
    face.centroid.x,
    face.centroid.y,
    face.centroid.z,
  )
    .applyQuaternion(q)
    .add(pos);

  return {
    normal: toVec3(worldNormal),
    centroid: toVec3(worldCentroid),
  };
}

/**
 * Computes the unique minimum-geodesic-angle unit quaternion mapping `nA` to `targetDir`
 * with zero roll/twist around `nA`.
 *
 * - Already-parallel (`d > 1 - 1e-6`): returns identity `[0, 0, 0, 1]`.
 * - Exact 180° antiparallel (`d < -1 + 1e-6`): spins around world Y `(0, 1, 0)` directly
 *   (orthogonalized if `nA` has a tiny non-zero Y component) when `|nA · Y| < 0.1` so
 *   horizontal boards spin flat on the floor rather than flipping upside down.
 */
export function computeShortestArcRotation(
  nA: Vec3,
  targetDir: Vec3,
): [number, number, number, number] {
  const a = new Vector3(nA.x, nA.y, nA.z);
  const t = new Vector3(targetDir.x, targetDir.y, targetDir.z);

  if (a.lengthSq() < EPSILON || t.lengthSq() < EPSILON) {
    return [0, 0, 0, 1];
  }

  a.normalize();
  t.normalize();

  const d = Math.max(-1, Math.min(1, a.dot(t)));

  if (d > PARALLEL_DOT_THRESHOLD) {
    return [0, 0, 0, 1];
  }

  if (d < ANTIPARALLEL_DOT_THRESHOLD) {
    const worldY = new Vector3(0, 1, 0);
    const aDotY = a.dot(worldY);
    let axis: Vector3;

    if (Math.abs(aDotY) < HORIZONTAL_FACE_Y_THRESHOLD) {
      if (Math.abs(aDotY) < EPSILON) {
        axis = worldY;
      } else {
        axis = worldY.clone().addScaledVector(a, -aDotY).normalize();
      }
    } else {
      const ref =
        Math.abs(aDotY) < UP_REF_FALLBACK_THRESHOLD
          ? worldY
          : new Vector3(1, 0, 0);
      axis = new Vector3().crossVectors(a, ref).normalize();
    }

    const q = new Quaternion().setFromAxisAngle(axis, Math.PI).normalize();
    return toQuatTuple(q);
  }

  const axis = new Vector3().crossVectors(a, t).normalize();
  const angle = Math.acos(d);
  const q = new Quaternion().setFromAxisAngle(axis, angle).normalize();
  return toQuatTuple(q);
}

/**
 * Aligns `faceA` on `moving` parallel to `faceB` on `target` (`opposing` -> `-nB`,
 * `codirectional` -> `+nB`) using shortest-arc rotation pivoted around Face A's
 * world centroid `cA` so the part rotates in place.
 */
export function alignFacesParallel(
  moving: PartInstance,
  faceA: Face,
  target: PartInstance,
  faceB: Face,
  mode: ParallelMode,
): PartInstance {
  const frameA = getWorldFaceFrame(faceA, moving);
  const frameB = getWorldFaceFrame(faceB, target);

  const targetDir: Vec3 =
    mode === 'opposing'
      ? { x: -frameB.normal.x, y: -frameB.normal.y, z: -frameB.normal.z }
      : frameB.normal;

  const qDeltaTuple = computeShortestArcRotation(frameA.normal, targetDir);
  const qDelta = new Quaternion(
    qDeltaTuple[0],
    qDeltaTuple[1],
    qDeltaTuple[2],
    qDeltaTuple[3],
  );
  const qOld = toNormalizedQuaternion(moving.quaternion);
  const qNew = qDelta.clone().multiply(qOld).normalize();

  const cA = new Vector3(
    frameA.centroid.x,
    frameA.centroid.y,
    frameA.centroid.z,
  );
  const pOld = new Vector3(
    moving.position[0],
    moving.position[1],
    moving.position[2],
  );
  const pNew = pOld.sub(cA).applyQuaternion(qDelta).add(cA);

  return {
    ...moving,
    position: toVec3Tuple(pNew),
    quaternion: toQuatTuple(qNew),
  };
}

/**
 * Toggles a parallel alignment between opposing (`-nB`) and co-directional (`+nB`),
 * rotating 180° around Face A's world centroid.
 */
export function flipParallelFace(
  moving: PartInstance,
  faceA: Face,
  target: PartInstance,
  faceB: Face,
): PartInstance {
  const frameA = getWorldFaceFrame(faceA, moving);
  const frameB = getWorldFaceFrame(faceB, target);
  const dot =
    frameA.normal.x * frameB.normal.x +
    frameA.normal.y * frameB.normal.y +
    frameA.normal.z * frameB.normal.z;

  const nextMode: ParallelMode = dot >= 0 ? 'opposing' : 'codirectional';
  return alignFacesParallel(moving, faceA, target, faceB, nextMode);
}

function translateFaceToTargetPlane(
  aligned: PartInstance,
  faceA: Face,
  target: PartInstance,
  faceB: Face,
): PartInstance {
  const frameA = getWorldFaceFrame(faceA, aligned);
  const frameB = getWorldFaceFrame(faceB, target);

  const signedDist =
    (frameB.centroid.x - frameA.centroid.x) * frameB.normal.x +
    (frameB.centroid.y - frameA.centroid.y) * frameB.normal.y +
    (frameB.centroid.z - frameA.centroid.z) * frameB.normal.z;

  return {
    ...aligned,
    position: [
      cleanZero(aligned.position[0] + signedDist * frameB.normal.x),
      cleanZero(aligned.position[1] + signedDist * frameB.normal.y),
      cleanZero(aligned.position[2] + signedDist * frameB.normal.z),
    ],
  };
}

/**
 * Mates `faceA` on `moving` face-to-face against `faceB` on `target`:
 * opposing (`-nB`) shortest-arc alignment followed by pure normal-axis translation
 * along `nB` so the two faces touch with zero lateral sliding.
 */
export function mateFaces(
  moving: PartInstance,
  faceA: Face,
  target: PartInstance,
  faceB: Face,
): PartInstance {
  const aligned = alignFacesParallel(moving, faceA, target, faceB, 'opposing');
  return translateFaceToTargetPlane(aligned, faceA, target, faceB);
}

/**
 * Flushes `faceA` on `moving` coplanar with `faceB` on `target` on the same side:
 * co-directional (`+nB`) shortest-arc alignment followed by pure normal-axis translation
 * along `nB` without flipping parts upside down.
 */
export function flushFaces(
  moving: PartInstance,
  faceA: Face,
  target: PartInstance,
  faceB: Face,
): PartInstance {
  const aligned = alignFacesParallel(
    moving,
    faceA,
    target,
    faceB,
    'codirectional',
  );
  return translateFaceToTargetPlane(aligned, faceA, target, faceB);
}

/**
 * Translates an instance vertically along world `Y` so its lowest world-space
 * vertex rests cleanly on the workshop floor (`minY === 0`).
 */
export function dropInstanceToFloor(
  instance: PartInstance,
  part: ConvexPart,
): PartInstance {
  const q = toNormalizedQuaternion(instance.quaternion);
  const v = new Vector3();
  let minLocalRotatedY = Infinity;

  for (const face of part.faces) {
    for (const vertex of face.vertices) {
      v.set(vertex.x, vertex.y, vertex.z).applyQuaternion(q);
      if (v.y < minLocalRotatedY) {
        minLocalRotatedY = v.y;
      }
    }
  }

  if (!Number.isFinite(minLocalRotatedY)) {
    return {
      ...instance,
      position: [
        instance.position[0],
        instance.position[1],
        instance.position[2],
      ],
      quaternion: [
        instance.quaternion[0],
        instance.quaternion[1],
        instance.quaternion[2],
        instance.quaternion[3],
      ],
    };
  }

  return {
    ...instance,
    position: [
      instance.position[0],
      cleanZero(-minLocalRotatedY),
      instance.position[2],
    ],
    quaternion: [
      instance.quaternion[0],
      instance.quaternion[1],
      instance.quaternion[2],
      instance.quaternion[3],
    ],
  };
}

interface AutoMateCandidate {
  kind: 'mate' | 'flush';
  targetInstanceId: string;
  faceIdA: string;
  faceIdB: string;
  normal: Vector3;
  delta: number;
  faceDist: number;
}

function cloneInstance(instance: PartInstance): PartInstance {
  return {
    ...instance,
    position: [
      instance.position[0],
      instance.position[1],
      instance.position[2],
    ],
    quaternion: [
      instance.quaternion[0],
      instance.quaternion[1],
      instance.quaternion[2],
      instance.quaternion[3],
    ],
  };
}

function isLinearlyIndependentNormal(
  candidate: Vector3,
  locked: Vector3[],
): boolean {
  if (locked.length === 0) return true;
  if (locked.length === 1) {
    return Math.abs(candidate.dot(locked[0])) <= AUTO_MATE_PARALLEL_NORMAL_DOT;
  }
  if (locked.length === 2) {
    const cross = new Vector3().crossVectors(locked[0], locked[1]);
    const crossLen = cross.length();
    if (crossLen <= EPSILON) return false;
    cross.divideScalar(crossLen);
    return Math.abs(candidate.dot(cross)) >= AUTO_MATE_TRIPLE_NORMAL_SIN;
  }
  return false;
}

/**
 * Solves `normals[i] · ΔP = rhs[i]` for the minimum-norm translation `ΔP`
 * across 1, 2, or 3 linearly independent unit normals.
 */
function solveMinimumNormTranslation(
  normals: Vector3[],
  rhs: number[],
): Vector3 | null {
  const k = normals.length;
  if (k === 1) {
    return normals[0].clone().multiplyScalar(rhs[0]);
  }
  if (k === 2) {
    const c = normals[0].dot(normals[1]);
    const det = 1 - c * c;
    if (Math.abs(det) <= EPSILON) return null;
    const alpha = (rhs[0] - c * rhs[1]) / det;
    const beta = (rhs[1] - c * rhs[0]) / det;
    return new Vector3()
      .addScaledVector(normals[0], alpha)
      .addScaledVector(normals[1], beta);
  }
  if (k === 3) {
    const [n0, n1, n2] = normals;
    const c12 = new Vector3().crossVectors(n1, n2);
    const c20 = new Vector3().crossVectors(n2, n0);
    const c01 = new Vector3().crossVectors(n0, n1);
    const det = n0.dot(c12);
    if (Math.abs(det) <= EPSILON) return null;
    return new Vector3()
      .addScaledVector(c12, rhs[0])
      .addScaledVector(c20, rhs[1])
      .addScaledVector(c01, rhs[2])
      .divideScalar(det);
  }
  return null;
}

/**
 * Translation-only multi-axis Auto-Mate snap: finds already-parallel nearby faces
 * on other instances (strictly within `maxDistance` in both plane offset and 3D face
 * proximity) and solves up to 3 linearly independent mate/flush constraints without
 * rotating the moving part or exceeding `maxDistance` total displacement.
 */
export function autoMateInstance(
  moving: PartInstance,
  parts: Map<string, ConvexPart>,
  allInstances: PartInstance[],
  maxDistance = 0.25,
): AutoMateResult {
  const noop = (): AutoMateResult => ({
    instance: cloneInstance(moving),
    applied: false,
    matesApplied: 0,
    flushesApplied: 0,
    totalMoveDistance: 0,
    matchedConstraints: [],
  });

  if (!Number.isFinite(maxDistance) || maxDistance <= 0) {
    return noop();
  }

  const movingPart = parts.get(moving.partId);
  if (!movingPart || movingPart.faces.length === 0) {
    return noop();
  }

  const movingFrames = movingPart.faces.map((face) => ({
    face,
    frame: getWorldFaceFrame(face, moving),
  }));

  const candidates: AutoMateCandidate[] = [];

  for (const other of allInstances) {
    if (other.id === moving.id) continue;
    const otherPart = parts.get(other.partId);
    if (!otherPart || otherPart.faces.length === 0) continue;

    const otherFrames = otherPart.faces.map((face) => ({
      face,
      frame: getWorldFaceFrame(face, other),
    }));

    for (const a of movingFrames) {
      const nA = a.frame.normal;
      const cA = a.frame.centroid;

      for (const b of otherFrames) {
        const nB = b.frame.normal;
        const cB = b.frame.centroid;

        const dot = nA.x * nB.x + nA.y * nB.y + nA.z * nB.z;
        if (Math.abs(dot) < AUTO_MATE_PARALLEL_COS) continue;

        const delta =
          (cB.x - cA.x) * nB.x + (cB.y - cA.y) * nB.y + (cB.z - cA.z) * nB.z;
        if (Math.abs(delta) >= maxDistance) continue;

        const faceDist = measureFaces(a.face, moving, b.face, other).distance;
        if (faceDist >= maxDistance) continue;

        candidates.push({
          kind: dot < 0 ? 'mate' : 'flush',
          targetInstanceId: other.id,
          faceIdA: a.face.id,
          faceIdB: b.face.id,
          normal: new Vector3(nB.x, nB.y, nB.z).normalize(),
          delta,
          faceDist,
        });
      }
    }
  }

  if (candidates.length === 0) {
    return noop();
  }

  candidates.sort((a, b) => {
    const absA = Math.abs(a.delta);
    const absB = Math.abs(b.delta);
    if (Math.abs(absA - absB) > AUTO_MATE_DELTA_TIE_EPS) {
      return absA - absB;
    }
    if (a.kind !== b.kind) {
      return a.kind === 'mate' ? -1 : 1;
    }
    return a.faceDist - b.faceDist;
  });

  const lockedNormals: Vector3[] = [];
  const lockedRhs: number[] = [];
  const accepted: AutoMateCandidate[] = [];
  let bestDeltaP = new Vector3(0, 0, 0);

  for (const candidate of candidates) {
    if (lockedNormals.length >= 3) break;
    if (!isLinearlyIndependentNormal(candidate.normal, lockedNormals)) continue;

    const rhsVal =
      Math.abs(candidate.delta) <= AUTO_MATE_LOCKED_EPS ? 0 : candidate.delta;
    const nextNormals = [...lockedNormals, candidate.normal];
    const nextRhs = [...lockedRhs, rhsVal];
    const solved = solveMinimumNormTranslation(nextNormals, nextRhs);
    if (!solved) continue;

    if (solved.length() >= maxDistance) continue;

    lockedNormals.push(candidate.normal);
    lockedRhs.push(rhsVal);
    accepted.push(candidate);
    bestDeltaP = solved;
  }

  const totalMoveDistance = bestDeltaP.length();
  if (totalMoveDistance <= AUTO_MATE_MOVE_EPS) {
    return noop();
  }

  const nonTrivial = accepted.filter(
    (c) => Math.abs(c.delta) > AUTO_MATE_LOCKED_EPS,
  );
  let matesApplied = 0;
  let flushesApplied = 0;
  const matchedConstraints: AutoMateResult['matchedConstraints'] = [];

  for (const c of nonTrivial) {
    if (c.kind === 'mate') {
      matesApplied++;
    } else {
      flushesApplied++;
    }
    matchedConstraints.push({
      kind: c.kind,
      targetInstanceId: c.targetInstanceId,
      faceIdA: c.faceIdA,
      faceIdB: c.faceIdB,
      delta: cleanZero(c.delta),
    });
  }

  return {
    instance: {
      ...moving,
      position: [
        cleanZero(moving.position[0] + bestDeltaP.x),
        cleanZero(moving.position[1] + bestDeltaP.y),
        cleanZero(moving.position[2] + bestDeltaP.z),
      ],
      quaternion: [
        moving.quaternion[0],
        moving.quaternion[1],
        moving.quaternion[2],
        moving.quaternion[3],
      ],
    },
    applied: true,
    matesApplied,
    flushesApplied,
    totalMoveDistance: cleanZero(totalMoveDistance),
    matchedConstraints,
  };
}
