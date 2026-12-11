import { Quaternion, Vector3 } from 'three';
import type { ConvexPart, Face, PartEdge, PartInstance, Vec3 } from '../types';
import { closestPointsOnSegments, measureFaces } from './measurement';

export interface WorldFaceFrame {
  normal: Vec3;
  centroid: Vec3;
}

export interface WorldEdgeFrame {
  start: Vec3;
  end: Vec3;
  midpoint: Vec3;
  direction: Vec3;
  length: number;
}

export interface MateEdgesResult {
  instance: PartInstance;
  parallel: boolean;
  translationDistance: number;
}

export type ParallelMode = 'opposing' | 'codirectional' | 'nearest';

export interface AlignmentRotationOptions {
  /** World-space unit normals of faces on `moving` already locked by prior constraints */
  lockedNormals?: Vec3[];
  /** Part's current world-space local principal axes (derived from `moving.quaternion`) */
  localAxes?: Vec3[];
}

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
const TRANSLATION_ZERO_EPS = 1e-7;
const AXIS_ORTHO_EPS = 1e-4;
const AXIS_ALIGNED_DOT = 0.9995;
const LOCKED_PROJ_MIN = 1e-4;
const SINGLE_AXIS_PROJ_MIN = 0.05;
const MAX_SINGLE_AXIS_ANGLE_RAD = (125 * Math.PI) / 180;
const SINGLE_AXIS_ANGLE_TIE_EPS = 1e-5;
const AUTO_MATE_PARALLEL_COS = Math.cos((0.5 * Math.PI) / 180);
const EDGE_MATE_PARALLEL_COS = Math.cos((0.5 * Math.PI) / 180);
const EDGE_DEDUPE_EPS = 1e-5;
const AUTO_MATE_LOCKED_EPS = 1e-5;
const AUTO_MATE_MOVE_EPS = 1e-6;
const AUTO_MATE_DELTA_TIE_EPS = 1e-9;
const AUTO_MATE_PARALLEL_NORMAL_DOT = 0.999;
const AUTO_MATE_TRIPLE_NORMAL_SIN = 0.05;
export const DEFAULT_SPAWN_CLEARANCE = 4;
const SPAWN_CLEARANCE_EPS = 1e-6;
const SPAWN_DIST_TIE_EPS = 1e-4;
const SPAWN_LINE_DEDUPE_EPS = 1e-3;
const SPAWN_PAIRWISE_MAX_OBSTACLES = 30;
const SPAWN_RING_DIRECTIONS = 16;
const EXPLODE_RADIAL_FACTOR = 0.55;
const EXPLODE_CENTROID_EPS = 1e-3;
const EXPLODE_CENTROID_FALLBACK_DIST = 4;
const EXPLODE_MIN_GAP = 2.5;
const EXPLODE_GAP_MARGIN = 1e-3;
const EXPLODE_MAX_ITERS = 12;
const EXPLODE_GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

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
 * Resolves a `ParallelMode` (`'opposing' | 'codirectional' | 'nearest'`) against
 * two world-space face normals so already co-directional faces never flip 180°.
 */
export function resolveParallelMode(
  nA: Vec3,
  nB: Vec3,
  mode: ParallelMode,
): 'opposing' | 'codirectional' {
  if (mode === 'opposing' || mode === 'codirectional') {
    return mode;
  }
  const dot = nA.x * nB.x + nA.y * nB.y + nA.z * nB.z;
  return dot > 1e-6 ? 'codirectional' : 'opposing';
}

function getInstanceLocalAxes(
  quaternion: [number, number, number, number],
): Vec3[] {
  const q = toNormalizedQuaternion(quaternion);
  return [
    toVec3(new Vector3(1, 0, 0).applyQuaternion(q).normalize()),
    toVec3(new Vector3(0, 1, 0).applyQuaternion(q).normalize()),
    toVec3(new Vector3(0, 0, 1).applyQuaternion(q).normalize()),
  ];
}

function normalizeCandidateVectors(vectors?: readonly Vec3[]): Vector3[] {
  if (!vectors || vectors.length === 0) return [];
  const out: Vector3[] = [];
  for (const v of vectors) {
    const vec = new Vector3(v.x, v.y, v.z);
    if (vec.lengthSq() > EPSILON) {
      out.push(vec.normalize());
    }
  }
  return out;
}

function trySingleAxisRotation(
  a: Vector3,
  t: Vector3,
  axis: Vector3,
  minProjLen: number,
  maxAbsAngle?: number,
): { quat: Quaternion; absAngle: number } | null {
  if (axis.lengthSq() < EPSILON) return null;
  const u = axis.clone().normalize();
  const aProj = a.dot(u);
  const tProj = t.dot(u);
  if (Math.abs(aProj - tProj) >= AXIS_ORTHO_EPS) {
    return null;
  }

  const aPerp = a.clone().addScaledVector(u, -aProj);
  const tPerp = t.clone().addScaledVector(u, -tProj);
  if (aPerp.length() <= minProjLen || tPerp.length() <= minProjLen) {
    return null;
  }
  aPerp.normalize();
  tPerp.normalize();

  const sinA = u.dot(new Vector3().crossVectors(aPerp, tPerp));
  const cosA = Math.max(-1, Math.min(1, aPerp.dot(tPerp)));
  const angle = Math.atan2(sinA, cosA);
  const absAngle = Math.abs(angle);
  if (maxAbsAngle !== undefined && absAngle > maxAbsAngle + 1e-9) {
    return null;
  }

  const quat = new Quaternion().setFromAxisAngle(u, angle).normalize();
  const rotatedDot = a.clone().applyQuaternion(quat).dot(t);
  if (rotatedDot < 1 - 1e-3) {
    return null;
  }
  return { quat, absAngle };
}

function isIdentityQuatTuple(q: [number, number, number, number]): boolean {
  return (
    Math.abs(q[0]) < EPSILON &&
    Math.abs(q[1]) < EPSILON &&
    Math.abs(q[2]) < EPSILON &&
    Math.abs(Math.abs(q[3]) - 1) < EPSILON
  );
}

/**
 * Computes a minimal-dimension unit quaternion mapping `nA` to `targetDir`:
 *
 * - Already-aligned (`d > 1 - 1e-6`): returns exact identity `[0, 0, 0, 1]`.
 * - Locked normals (`options.lockedNormals`): prefers an exact 1-DOF rotation around an
 *   already-locked face normal so existing constraints remain strictly preserved.
 * - Exact 180° antiparallel (`d < -1 + 1e-6`): chooses a clean orthogonal rotation axis
 *   (locked normal -> world Y for vertical faces -> orthogonalized world Y for slightly
 *   beveled horizontal boards -> world X/Z -> part local principal axis -> fallback).
 * - Angled faces: keeps shortest-arc when its axis already aligns with a world cardinal or
 *   part local principal axis; otherwise tests pure 1-axis world/local rotations (`<= 125°`)
 *   to avoid oblique multi-axis twisting before falling back to shortest-arc.
 */
export function computeShortestArcRotation(
  nA: Vec3,
  targetDir: Vec3,
  options?: AlignmentRotationOptions,
): [number, number, number, number] {
  const a = new Vector3(nA.x, nA.y, nA.z);
  const t = new Vector3(targetDir.x, targetDir.y, targetDir.z);

  if (a.lengthSq() < EPSILON || t.lengthSq() < EPSILON) {
    return [0, 0, 0, 1];
  }

  a.normalize();
  t.normalize();

  const d = Math.max(-1, Math.min(1, a.dot(t)));

  // 1. Zero-op short-circuit
  if (d > PARALLEL_DOT_THRESHOLD) {
    return [0, 0, 0, 1];
  }

  const lockedVecs = normalizeCandidateVectors(options?.lockedNormals);
  const localVecs = normalizeCandidateVectors(options?.localAxes);
  const worldY = new Vector3(0, 1, 0);
  const worldX = new Vector3(1, 0, 0);
  const worldZ = new Vector3(0, 0, 1);

  // 2. Preserve locked normals via exact 1-DOF rotation (handles both angled & 180° flips)
  if (lockedVecs.length > 0) {
    let bestLocked: { quat: Quaternion; absAngle: number } | null = null;
    for (const nL of lockedVecs) {
      const candidate = trySingleAxisRotation(a, t, nL, LOCKED_PROJ_MIN);
      if (
        candidate &&
        (!bestLocked ||
          candidate.absAngle < bestLocked.absAngle - SINGLE_AXIS_ANGLE_TIE_EPS)
      ) {
        bestLocked = candidate;
      }
    }
    if (bestLocked) {
      return toQuatTuple(bestLocked.quat);
    }
  }

  // 3. Clean 180° antiparallel flip
  if (d < ANTIPARALLEL_DOT_THRESHOLD) {
    let axis: Vector3 | null = null;

    // (a) Locked normal orthogonal to nA
    for (const nL of lockedVecs) {
      const dotNL = nL.dot(a);
      if (Math.abs(dotNL) < AXIS_ORTHO_EPS) {
        axis = nL.clone().addScaledVector(a, -dotNL).normalize();
        break;
      }
    }

    const aDotY = a.dot(worldY);

    // (b) Exact vertical face -> spin flat around world Y
    if (!axis && Math.abs(aDotY) < AXIS_ORTHO_EPS) {
      axis = worldY.clone();
    }

    // (c) Slightly beveled horizontal-board vertical face -> keep board right-side up
    if (!axis && Math.abs(aDotY) < HORIZONTAL_FACE_Y_THRESHOLD) {
      let bestLocalUp: { vec: Vector3; yAlign: number } | null = null;
      for (const localAxis of localVecs) {
        const dotLocal = localAxis.dot(a);
        const yAlign = Math.abs(localAxis.dot(worldY));
        if (Math.abs(dotLocal) < AXIS_ORTHO_EPS && yAlign > 0.9) {
          if (!bestLocalUp || yAlign > bestLocalUp.yAlign) {
            bestLocalUp = {
              vec: localAxis.clone().addScaledVector(a, -dotLocal).normalize(),
              yAlign,
            };
          }
        }
      }
      axis =
        bestLocalUp?.vec ??
        worldY.clone().addScaledVector(a, -aDotY).normalize();
    }

    // (d) World cardinal axes orthogonal to nA (X, Z)
    if (!axis) {
      for (const cardinal of [worldX, worldZ]) {
        const dotC = cardinal.dot(a);
        if (Math.abs(dotC) < AXIS_ORTHO_EPS) {
          axis = cardinal.clone().addScaledVector(a, -dotC).normalize();
          break;
        }
      }
    }

    // (e) Part local principal axis orthogonal to nA (preferring closest to world Y)
    if (!axis && localVecs.length > 0) {
      let bestLocal: { vec: Vector3; yAlign: number } | null = null;
      for (const localAxis of localVecs) {
        const dotLocal = localAxis.dot(a);
        if (Math.abs(dotLocal) < AXIS_ORTHO_EPS) {
          const yAlign = Math.abs(localAxis.dot(worldY));
          if (!bestLocal || yAlign > bestLocal.yAlign) {
            bestLocal = {
              vec: localAxis.clone().addScaledVector(a, -dotLocal).normalize(),
              yAlign,
            };
          }
        }
      }
      if (bestLocal) {
        axis = bestLocal.vec;
      }
    }

    // (f) Fallback
    if (!axis) {
      const ref =
        Math.abs(aDotY) < UP_REF_FALLBACK_THRESHOLD ? worldY : worldX;
      axis = new Vector3().crossVectors(a, ref).normalize();
    }

    const q = new Quaternion().setFromAxisAngle(axis, Math.PI).normalize();
    return toQuatTuple(q);
  }

  // 4. Non-antiparallel rotation: prefer clean 1-axis world/local rotation over oblique 3D twist
  const shortestAxis = new Vector3().crossVectors(a, t).normalize();
  const shortestAngle = Math.acos(d);

  const cardinalAxes = [worldY, worldX, worldZ];
  const allPrincipalAxes = [...cardinalAxes, ...localVecs];
  const alreadySingleAxis = allPrincipalAxes.some(
    (axis) => Math.abs(shortestAxis.dot(axis)) > AXIS_ALIGNED_DOT,
  );

  if (!alreadySingleAxis) {
    let bestSingle: {
      quat: Quaternion;
      absAngle: number;
      isCardinal: boolean;
    } | null = null;

    for (let i = 0; i < allPrincipalAxes.length; i++) {
      const axis = allPrincipalAxes[i];
      const isCardinal = i < cardinalAxes.length;
      const candidate = trySingleAxisRotation(
        a,
        t,
        axis,
        SINGLE_AXIS_PROJ_MIN,
        MAX_SINGLE_AXIS_ANGLE_RAD,
      );
      if (!candidate) continue;

      if (
        !bestSingle ||
        candidate.absAngle < bestSingle.absAngle - SINGLE_AXIS_ANGLE_TIE_EPS ||
        (Math.abs(candidate.absAngle - bestSingle.absAngle) <=
          SINGLE_AXIS_ANGLE_TIE_EPS &&
          isCardinal &&
          !bestSingle.isCardinal)
      ) {
        bestSingle = {
          quat: candidate.quat,
          absAngle: candidate.absAngle,
          isCardinal,
        };
      }
    }

    if (bestSingle) {
      return toQuatTuple(bestSingle.quat);
    }
  }

  const q = new Quaternion()
    .setFromAxisAngle(shortestAxis, shortestAngle)
    .normalize();
  return toQuatTuple(q);
}

/**
 * Aligns `faceA` on `moving` parallel to `faceB` on `target` (`opposing` -> `-nB`,
 * `codirectional` -> `+nB`, `nearest` -> closest without unnecessary 180° flip)
 * using minimal-dimension rotation pivoted around Face A's world centroid `cA`.
 */
export function alignFacesParallel(
  moving: PartInstance,
  faceA: Face,
  target: PartInstance,
  faceB: Face,
  mode: ParallelMode,
  options?: AlignmentRotationOptions,
): PartInstance {
  const frameA = getWorldFaceFrame(faceA, moving);
  const frameB = getWorldFaceFrame(faceB, target);

  const resolvedMode = resolveParallelMode(frameA.normal, frameB.normal, mode);
  const targetDir: Vec3 =
    resolvedMode === 'opposing'
      ? { x: -frameB.normal.x, y: -frameB.normal.y, z: -frameB.normal.z }
      : frameB.normal;

  const dot =
    frameA.normal.x * targetDir.x +
    frameA.normal.y * targetDir.y +
    frameA.normal.z * targetDir.z;
  if (dot > PARALLEL_DOT_THRESHOLD) {
    return {
      ...moving,
      position: [moving.position[0], moving.position[1], moving.position[2]],
      quaternion: [
        moving.quaternion[0],
        moving.quaternion[1],
        moving.quaternion[2],
        moving.quaternion[3],
      ],
    };
  }

  const rotOptions: AlignmentRotationOptions = {
    lockedNormals: options?.lockedNormals,
    localAxes: options?.localAxes ?? getInstanceLocalAxes(moving.quaternion),
  };
  const qDeltaTuple = computeShortestArcRotation(
    frameA.normal,
    targetDir,
    rotOptions,
  );
  if (isIdentityQuatTuple(qDeltaTuple)) {
    return {
      ...moving,
      position: [moving.position[0], moving.position[1], moving.position[2]],
      quaternion: [
        moving.quaternion[0],
        moving.quaternion[1],
        moving.quaternion[2],
        moving.quaternion[3],
      ],
    };
  }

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
  options?: AlignmentRotationOptions,
): PartInstance {
  const frameA = getWorldFaceFrame(faceA, moving);
  const frameB = getWorldFaceFrame(faceB, target);
  const dot =
    frameA.normal.x * frameB.normal.x +
    frameA.normal.y * frameB.normal.y +
    frameA.normal.z * frameB.normal.z;

  const nextMode: ParallelMode = dot >= 0 ? 'opposing' : 'codirectional';
  return alignFacesParallel(moving, faceA, target, faceB, nextMode, options);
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

  if (Math.abs(signedDist) < TRANSLATION_ZERO_EPS) {
    return {
      ...aligned,
      position: [
        aligned.position[0],
        aligned.position[1],
        aligned.position[2],
      ],
      quaternion: [
        aligned.quaternion[0],
        aligned.quaternion[1],
        aligned.quaternion[2],
        aligned.quaternion[3],
      ],
    };
  }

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
 * opposing (`-nB`) minimal-dimension alignment followed by pure normal-axis translation
 * along `nB` so the two faces touch with zero lateral sliding.
 */
export function mateFaces(
  moving: PartInstance,
  faceA: Face,
  target: PartInstance,
  faceB: Face,
  options?: AlignmentRotationOptions,
): PartInstance {
  const aligned = alignFacesParallel(
    moving,
    faceA,
    target,
    faceB,
    'opposing',
    options,
  );
  return translateFaceToTargetPlane(aligned, faceA, target, faceB);
}

function compareVec3(a: Vec3, b: Vec3, eps = EDGE_DEDUPE_EPS): number {
  if (Math.abs(a.x - b.x) > eps) return a.x - b.x;
  if (Math.abs(a.y - b.y) > eps) return a.y - b.y;
  if (Math.abs(a.z - b.z) > eps) return a.z - b.z;
  return 0;
}

function pointsNear(a: Vec3, b: Vec3, eps = EDGE_DEDUPE_EPS): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= eps;
}

/**
 * Extracts deterministically ordered, deduplicated undirected polygon edges
 * from a `ConvexPart` (merging shared half-edges within `1e-5"`).
 */
export function extractPartEdges(part: ConvexPart): PartEdge[] {
  const unique: Array<{ start: Vec3; end: Vec3 }> = [];

  for (const face of part.faces) {
    const verts = face.vertices;
    const n = verts.length;
    if (n < 2) continue;

    for (let i = 0; i < n; i++) {
      const a = verts[i];
      const b = verts[(i + 1) % n];
      const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      if (len <= EDGE_DEDUPE_EPS) continue;

      const [start, end] = compareVec3(a, b) <= 0 ? [a, b] : [b, a];

      let duplicate = false;
      for (let j = 0; j < unique.length; j++) {
        const existing = unique[j];
        if (
          (pointsNear(start, existing.start) && pointsNear(end, existing.end)) ||
          (pointsNear(start, existing.end) && pointsNear(end, existing.start))
        ) {
          duplicate = true;
          break;
        }
      }

      if (!duplicate) {
        unique.push({
          start: { x: cleanZero(start.x), y: cleanZero(start.y), z: cleanZero(start.z) },
          end: { x: cleanZero(end.x), y: cleanZero(end.y), z: cleanZero(end.z) },
        });
      }
    }
  }

  unique.sort((a, b) => {
    const cmpStart = compareVec3(a.start, b.start);
    if (cmpStart !== 0) return cmpStart;
    return compareVec3(a.end, b.end);
  });

  return unique.map(({ start, end }, idx) => {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const dz = end.z - start.z;
    const length = Math.hypot(dx, dy, dz);
    const invLen = length > EPSILON ? 1 / length : 0;

    return {
      id: `edge-${idx}`,
      start,
      end,
      midpoint: {
        x: cleanZero(0.5 * (start.x + end.x)),
        y: cleanZero(0.5 * (start.y + end.y)),
        z: cleanZero(0.5 * (start.z + end.z)),
      },
      direction: {
        x: cleanZero(dx * invLen),
        y: cleanZero(dy * invLen),
        z: cleanZero(dz * invLen),
      },
      length: cleanZero(length),
    };
  });
}

/**
 * Transforms a part-local `PartEdge` into world space using `instance`'s transform.
 */
export function getWorldEdgeFrame(
  edge: PartEdge,
  instance: PartInstance,
): WorldEdgeFrame {
  const q = toNormalizedQuaternion(instance.quaternion);
  const pos = new Vector3(
    instance.position[0],
    instance.position[1],
    instance.position[2],
  );

  const start = new Vector3(edge.start.x, edge.start.y, edge.start.z)
    .applyQuaternion(q)
    .add(pos);
  const end = new Vector3(edge.end.x, edge.end.y, edge.end.z)
    .applyQuaternion(q)
    .add(pos);
  const midpoint = new Vector3().addVectors(start, end).multiplyScalar(0.5);
  const diff = new Vector3().subVectors(end, start);
  const length = diff.length();
  const direction =
    length > EPSILON ? diff.divideScalar(length) : new Vector3(1, 0, 0);

  return {
    start: toVec3(start),
    end: toVec3(end),
    midpoint: toVec3(midpoint),
    direction: toVec3(direction),
    length: cleanZero(length),
  };
}

/**
 * Mates `edgeA` on `moving` against `edgeB` on `target` with **strictly ZERO rotation**:
 * - If parallel (`|dA · dB| >= cos(0.5°)`): applies the pure perpendicular shift
 *   `ΔP = w - (w · dB) * dB` (with `w = midB - midA`), making the two edge lines
 *   strictly collinear/coincident with minimum translation and zero longitudinal sliding.
 * - If non-parallel (`|dA · dB| < cos(0.5°)`): computes exact closest points `(qA, qB)`
 *   on the two 3D line segments and translates by `ΔP = qB - qA` so the edges touch at
 *   their closest point without rotating.
 */
export function mateEdges(
  moving: PartInstance,
  edgeA: PartEdge,
  target: PartInstance,
  edgeB: PartEdge,
): MateEdgesResult {
  const worldA = getWorldEdgeFrame(edgeA, moving);
  const worldB = getWorldEdgeFrame(edgeB, target);

  const dA = new Vector3(
    worldA.direction.x,
    worldA.direction.y,
    worldA.direction.z,
  );
  const dB = new Vector3(
    worldB.direction.x,
    worldB.direction.y,
    worldB.direction.z,
  );

  if (dA.lengthSq() > EPSILON) dA.normalize();
  if (dB.lengthSq() > EPSILON) dB.normalize();

  const parallel = Math.abs(dA.dot(dB)) >= EDGE_MATE_PARALLEL_COS;
  let deltaP: Vector3;

  if (parallel) {
    const w = new Vector3(
      worldB.midpoint.x - worldA.midpoint.x,
      worldB.midpoint.y - worldA.midpoint.y,
      worldB.midpoint.z - worldA.midpoint.z,
    );
    const along = w.dot(dB);
    deltaP = w.addScaledVector(dB, -along);
  } else {
    const startA = new Vector3(worldA.start.x, worldA.start.y, worldA.start.z);
    const endA = new Vector3(worldA.end.x, worldA.end.y, worldA.end.z);
    const startB = new Vector3(worldB.start.x, worldB.start.y, worldB.start.z);
    const endB = new Vector3(worldB.end.x, worldB.end.y, worldB.end.z);
    const [qA, qB] = closestPointsOnSegments(startA, endA, startB, endB);
    deltaP = new Vector3().subVectors(qB, qA);
  }

  return {
    instance: {
      ...moving,
      position: [
        cleanZero(moving.position[0] + deltaP.x),
        cleanZero(moving.position[1] + deltaP.y),
        cleanZero(moving.position[2] + deltaP.z),
      ],
      quaternion: [
        moving.quaternion[0],
        moving.quaternion[1],
        moving.quaternion[2],
        moving.quaternion[3],
      ],
    },
    parallel,
    translationDistance: cleanZero(deltaP.length()),
  };
}

/**
 * Flushes `faceA` on `moving` coplanar with `faceB` on `target` on the same side:
 * co-directional (`+nB`) minimal-dimension alignment followed by pure normal-axis translation
 * along `nB` without flipping parts upside down.
 */
export function flushFaces(
  moving: PartInstance,
  faceA: Face,
  target: PartInstance,
  faceB: Face,
  options?: AlignmentRotationOptions,
): PartInstance {
  const aligned = alignFacesParallel(
    moving,
    faceA,
    target,
    faceB,
    'codirectional',
    options,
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

interface HorizontalAABB {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface LocalPartBounds extends HorizontalAABB {
  minY: number;
  maxY: number;
}

function computeLocalPartBounds(part: ConvexPart): LocalPartBounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const face of part.faces) {
    for (const v of face.vertices) {
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
      if (v.z < minZ) minZ = v.z;
      if (v.z > maxZ) maxZ = v.z;
    }
  }

  if (!Number.isFinite(minX)) {
    return { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 };
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

function computeInstanceHorizontalBounds(
  instance: PartInstance,
  part: ConvexPart,
): HorizontalAABB | null {
  const q = toNormalizedQuaternion(instance.quaternion);
  const pos = new Vector3(
    instance.position[0],
    instance.position[1],
    instance.position[2],
  );
  const v = new Vector3();

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const face of part.faces) {
    for (const vertex of face.vertices) {
      v.set(vertex.x, vertex.y, vertex.z).applyQuaternion(q).add(pos);
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.z < minZ) minZ = v.z;
      if (v.z > maxZ) maxZ = v.z;
    }
  }

  if (!Number.isFinite(minX)) return null;
  return { minX, maxX, minZ, maxZ };
}

function horizontalAabbDistance(a: HorizontalAABB, b: HorizontalAABB): number {
  const gapX = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const gapZ = Math.max(0, a.minZ - b.maxZ, b.minZ - a.maxZ);
  return Math.hypot(gapX, gapZ);
}

function addUniqueCoord(coords: number[], value: number): void {
  if (!Number.isFinite(value)) return;
  for (let i = 0; i < coords.length; i++) {
    if (Math.abs(coords[i] - value) <= SPAWN_LINE_DEDUPE_EPS) {
      return;
    }
  }
  coords.push(value);
}

/**
 * Finds a deterministic floor-resting world position `[x, yFloor, z]` for a newly
 * spawned part (with identity orientation `[0, 0, 0, 1]`) such that:
 * - `worldMinY === 0` (matching `dropInstanceToFloor`), and
 * - Every existing instance in `existingInstances` has horizontal `XZ` AABB Euclidean
 *   clearance `Math.hypot(gapX, gapZ) >= minClearance` (default `4"`), guaranteeing
 *   both `>= 4"` 3D Euclidean clearance and zero geometric overlap.
 *
 * Uses `preferredPos`'s `(x, z)` directly when already clear; otherwise selects the
 * closest clear floor position around `preferredPos` (preferring `+Z` front, then `+X`
 * on distance ties).
 */
export function findClearFloorSpawnPosition(
  part: ConvexPart,
  existingInstances: PartInstance[],
  parts: Map<string, ConvexPart>,
  preferredPos: [number, number, number] = [0, 0, 0],
  minClearance = DEFAULT_SPAWN_CLEARANCE,
): [number, number, number] {
  const local = computeLocalPartBounds(part);
  const floorY = cleanZero(-local.minY);
  const prefX = cleanZero(Number.isFinite(preferredPos[0]) ? preferredPos[0] : 0);
  const prefZ = cleanZero(Number.isFinite(preferredPos[2]) ? preferredPos[2] : 0);
  const clearance =
    Number.isFinite(minClearance) && minClearance > 0 ? minClearance : 0;

  const obstacles: HorizontalAABB[] = [];
  for (const inst of existingInstances) {
    const instPart = parts.get(inst.partId);
    if (!instPart || instPart.faces.length === 0) continue;
    const bounds = computeInstanceHorizontalBounds(inst, instPart);
    if (bounds) {
      obstacles.push(bounds);
    }
  }

  const threshold = clearance - SPAWN_CLEARANCE_EPS;
  const isClear = (cx: number, cz: number): boolean => {
    const candidate: HorizontalAABB = {
      minX: cx + local.minX,
      maxX: cx + local.maxX,
      minZ: cz + local.minZ,
      maxZ: cz + local.maxZ,
    };
    for (const obs of obstacles) {
      if (horizontalAabbDistance(candidate, obs) < threshold) {
        return false;
      }
    }
    return true;
  };

  if (obstacles.length === 0 || isClear(prefX, prefZ)) {
    return [prefX, floorY, prefZ];
  }

  let best: { x: number; z: number; dist: number; distSq: number } | null = null;

  const tryCandidate = (cx: number, cz: number): void => {
    const x = cleanZero(cx);
    const z = cleanZero(cz);
    const dx = x - prefX;
    const dz = z - prefZ;
    const distSq = dx * dx + dz * dz;
    const dist = Math.sqrt(distSq);

    if (best !== null && dist > best.dist + SPAWN_DIST_TIE_EPS) {
      return;
    }
    if (!isClear(x, z)) {
      return;
    }

    if (best === null || dist < best.dist - SPAWN_DIST_TIE_EPS) {
      best = { x, z, dist, distSq };
      return;
    }

    // Deterministic tie-breaker: prefer +Z (front toward camera), then +X (right)
    const bestDz = best.z - prefZ;
    if (dz > bestDz + SPAWN_DIST_TIE_EPS) {
      best = { x, z, dist, distSq };
    } else if (Math.abs(dz - bestDz) <= SPAWN_DIST_TIE_EPS) {
      const bestDx = best.x - prefX;
      if (dx > bestDx + SPAWN_DIST_TIE_EPS) {
        best = { x, z, dist, distSq };
      }
    }
  };

  // Compute overall assembly union AABB so cardinal outside placements are always guaranteed valid
  const union: HorizontalAABB = {
    minX: Infinity,
    maxX: -Infinity,
    minZ: Infinity,
    maxZ: -Infinity,
  };
  for (const obs of obstacles) {
    if (obs.minX < union.minX) union.minX = obs.minX;
    if (obs.maxX > union.maxX) union.maxX = obs.maxX;
    if (obs.minZ < union.minZ) union.minZ = obs.minZ;
    if (obs.maxZ > union.maxZ) union.maxZ = obs.maxZ;
  }

  const boxes: HorizontalAABB[] = [...obstacles, union];
  const diagClearance = clearance / Math.SQRT2;
  const xLines: number[] = [prefX];
  const zLines: number[] = [prefZ];

  for (const b of boxes) {
    const xPos = b.maxX + clearance - local.minX;
    const xNeg = b.minX - clearance - local.maxX;
    const zPos = b.maxZ + clearance - local.minZ;
    const zNeg = b.minZ - clearance - local.maxZ;
    const centerX = (b.minX + b.maxX) / 2;
    const centerZ = (b.minZ + b.maxZ) / 2;

    // Cardinal candidates aligned with preferredPos
    tryCandidate(prefX, zPos);
    tryCandidate(prefX, zNeg);
    tryCandidate(xPos, prefZ);
    tryCandidate(xNeg, prefZ);

    // Cardinal candidates aligned with obstacle center
    tryCandidate(centerX, zPos);
    tryCandidate(centerX, zNeg);
    tryCandidate(xPos, centerZ);
    tryCandidate(xNeg, centerZ);

    // Corner / diagonal candidates right outside box corners
    tryCandidate(xPos, zPos);
    tryCandidate(xNeg, zPos);
    tryCandidate(xPos, zNeg);
    tryCandidate(xNeg, zNeg);

    const xPosDiag = b.maxX + diagClearance - local.minX;
    const xNegDiag = b.minX - diagClearance - local.maxX;
    const zPosDiag = b.maxZ + diagClearance - local.minZ;
    const zNegDiag = b.minZ - diagClearance - local.maxZ;
    tryCandidate(xPosDiag, zPosDiag);
    tryCandidate(xNegDiag, zPosDiag);
    tryCandidate(xPosDiag, zNegDiag);
    tryCandidate(xNegDiag, zNegDiag);

    if (obstacles.length <= SPAWN_PAIRWISE_MAX_OBSTACLES) {
      addUniqueCoord(xLines, xPos);
      addUniqueCoord(xLines, xNeg);
      addUniqueCoord(zLines, zPos);
      addUniqueCoord(zLines, zNeg);
    }
  }

  // Pairwise boundary intersections find tight L-shaped clear pockets
  if (obstacles.length <= SPAWN_PAIRWISE_MAX_OBSTACLES) {
    for (const x of xLines) {
      for (const z of zLines) {
        tryCandidate(x, z);
      }
    }
  }

  // Expanding concentric rings around preferredPos up to current best distance
  const maxRingRadius = best !== null ? (best as { dist: number }).dist : 200;
  const ringStep = Math.max(1, clearance / 2);
  for (let r = ringStep; r < maxRingRadius - SPAWN_DIST_TIE_EPS; r += ringStep) {
    for (let i = 0; i < SPAWN_RING_DIRECTIONS; i++) {
      // Start at angle = pi/2 (+Z front) and sweep around
      const theta = Math.PI / 2 - (2 * Math.PI * i) / SPAWN_RING_DIRECTIONS;
      tryCandidate(prefX + r * Math.cos(theta), prefZ + r * Math.sin(theta));
    }
    if (best !== null && r >= (best as { dist: number }).dist) {
      break;
    }
  }

  if (best !== null) {
    const chosen = best as { x: number; z: number };
    return [chosen.x, floorY, chosen.z];
  }

  // Guaranteed fallback strictly in front of the entire assembly
  return [prefX, floorY, cleanZero(union.maxZ + clearance - local.minZ)];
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

interface WorldAABB3D {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

function computeInstanceWorldBounds3D(
  instance: PartInstance,
  part: ConvexPart | undefined,
): WorldAABB3D {
  const px = instance.position[0];
  const py = instance.position[1];
  const pz = instance.position[2];

  if (!part || part.faces.length === 0) {
    return { minX: px, maxX: px, minY: py, maxY: py, minZ: pz, maxZ: pz };
  }

  const q = toNormalizedQuaternion(instance.quaternion);
  const pos = new Vector3(px, py, pz);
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

  if (!Number.isFinite(minX)) {
    return { minX: px, maxX: px, minY: py, maxY: py, minZ: pz, maxZ: pz };
  }

  return { minX, maxX, minY, maxY, minZ, maxZ };
}

/**
 * Computes pure display-only 3D explode offsets (`Vec3`) per assembly instance
 * without mutating `PartInstance.position`:
 * - Returns `[0, 0, 0]` when `instances.length <= 1`.
 * - Expands radially outward from the overall assembly centroid (`offset = 0.55 * (p - C)`),
 *   assigning deterministic `+Y` / golden-angle `4"` separation vectors for any parts sitting
 *   at the exact centroid (`||p - C|| <= 1e-3`).
 * - Runs a deterministic pairwise AABB separation pass (target `minGap = 2.5"`) so tightly
 *   mated adjacent parts open clean visible gaps exposing hidden faces and edges.
 * - Guarantees no exploded part sinks below the workshop floor (`displayMinY >= 0`).
 */
export function computeAssemblyExplodeOffsets(
  parts: Map<string, ConvexPart>,
  instances: PartInstance[],
): Map<string, Vec3> {
  const result = new Map<string, Vec3>();
  const n = instances.length;
  if (n === 0) return result;

  if (n === 1) {
    result.set(instances[0].id, { x: 0, y: 0, z: 0 });
    return result;
  }

  const baseBounds: WorldAABB3D[] = new Array(n);
  const basePos: Vector3[] = new Array(n);
  const baseCenter: Vector3[] = new Array(n);
  const centroid = new Vector3(0, 0, 0);

  for (let i = 0; i < n; i++) {
    const inst = instances[i];
    const bounds = computeInstanceWorldBounds3D(inst, parts.get(inst.partId));
    baseBounds[i] = bounds;
    const pos = new Vector3(
      inst.position[0],
      inst.position[1],
      inst.position[2],
    );
    basePos[i] = pos;
    baseCenter[i] = new Vector3(
      0.5 * (bounds.minX + bounds.maxX),
      0.5 * (bounds.minY + bounds.maxY),
      0.5 * (bounds.minZ + bounds.maxZ),
    );
    centroid.add(pos);
  }
  centroid.divideScalar(n);

  // 1. Radial outward expansion from overall assembly centroid
  const offsets: Vector3[] = new Array(n);
  let centroidFallbackIdx = 0;

  for (let i = 0; i < n; i++) {
    const v = new Vector3().subVectors(basePos[i], centroid);
    let offset: Vector3;
    if (v.length() <= EXPLODE_CENTROID_EPS) {
      if (centroidFallbackIdx === 0) {
        offset = new Vector3(0, EXPLODE_CENTROID_FALLBACK_DIST, 0);
      } else {
        const theta = centroidFallbackIdx * EXPLODE_GOLDEN_ANGLE;
        const elevY = 0.35;
        const horiz = Math.sqrt(1 - elevY * elevY);
        offset = new Vector3(
          horiz * Math.cos(theta),
          elevY,
          horiz * Math.sin(theta),
        ).multiplyScalar(EXPLODE_CENTROID_FALLBACK_DIST);
      }
      centroidFallbackIdx++;
    } else {
      offset = v.multiplyScalar(EXPLODE_RADIAL_FACTOR);
    }

    if (baseBounds[i].minY + offset.y < 0) {
      offset.y = -baseBounds[i].minY;
    }
    offsets[i] = offset;
  }

  // 2. Deterministic pairwise AABB separation pass (minGap = 2.5")
  const targetGap = EXPLODE_MIN_GAP + EXPLODE_GAP_MARGIN;
  const gapThreshold = EXPLODE_MIN_GAP - 1e-4;

  for (let iter = 0; iter < EXPLODE_MAX_ITERS; iter++) {
    let anySeparated = false;

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const bi = baseBounds[i];
        const bj = baseBounds[j];
        const oi = offsets[i];
        const oj = offsets[j];

        const aMinX = bi.minX + oi.x;
        const aMaxX = bi.maxX + oi.x;
        const aMinY = bi.minY + oi.y;
        const aMaxY = bi.maxY + oi.y;
        const aMinZ = bi.minZ + oi.z;
        const aMaxZ = bi.maxZ + oi.z;

        const bMinX = bj.minX + oj.x;
        const bMaxX = bj.maxX + oj.x;
        const bMinY = bj.minY + oj.y;
        const bMaxY = bj.maxY + oj.y;
        const bMinZ = bj.minZ + oj.z;
        const bMaxZ = bj.maxZ + oj.z;

        const gapX = Math.max(0, aMinX - bMaxX, bMinX - aMaxX);
        const gapY = Math.max(0, aMinY - bMaxY, bMinY - aMaxY);
        const gapZ = Math.max(0, aMinZ - bMaxZ, bMinZ - aMaxZ);
        if (Math.hypot(gapX, gapY, gapZ) >= gapThreshold) {
          continue;
        }

        const dcX = baseCenter[j].x + oj.x - (baseCenter[i].x + oi.x);
        const dcY = baseCenter[j].y + oj.y - (baseCenter[i].y + oi.y);
        const dcZ = baseCenter[j].z + oj.z - (baseCenter[i].z + oi.z);

        // Compute minimum single-axis separation direction and distance
        const axisSep = (
          dcComp: number,
          sepPos: number,
          sepNeg: number,
        ): { sign: number; need: number } => {
          if (dcComp > 1e-6) return { sign: 1, need: targetGap - sepPos };
          if (dcComp < -1e-6) return { sign: -1, need: targetGap - sepNeg };
          return sepPos >= sepNeg
            ? { sign: 1, need: targetGap - sepPos }
            : { sign: -1, need: targetGap - sepNeg };
        };

        const sx = axisSep(dcX, bMinX - aMaxX, aMinX - bMaxX);
        const sy = axisSep(dcY, bMinY - aMaxY, aMinY - bMaxY);
        const sz = axisSep(dcZ, bMinZ - aMaxZ, aMinZ - bMaxZ);

        // Deterministic tie-breaker: prefer Y, then X, then Z
        let bestAxis: 0 | 1 | 2 = 1;
        let bestSign = sy.sign;
        let tAxis = sy.need;
        if (sx.need < tAxis - 1e-6) {
          bestAxis = 0;
          bestSign = sx.sign;
          tAxis = sx.need;
        }
        if (sz.need < tAxis - 1e-6) {
          bestAxis = 2;
          bestSign = sz.sign;
          tAxis = sz.need;
        }

        let dirX = bestAxis === 0 ? bestSign : 0;
        let dirY = bestAxis === 1 ? bestSign : 0;
        let dirZ = bestAxis === 2 ? bestSign : 0;
        let pushDist = Math.max(0, tAxis);

        const dcLen = Math.hypot(dcX, dcY, dcZ);
        if (dcLen > 1e-4) {
          const ux = dcX / dcLen;
          const uy = dcY / dcLen;
          const uz = dcZ / dcLen;

          let tU = Infinity;
          if (ux > 1e-4) tU = Math.min(tU, (targetGap - (bMinX - aMaxX)) / ux);
          else if (ux < -1e-4)
            tU = Math.min(tU, (targetGap - (aMinX - bMaxX)) / -ux);

          if (uy > 1e-4) tU = Math.min(tU, (targetGap - (bMinY - aMaxY)) / uy);
          else if (uy < -1e-4)
            tU = Math.min(tU, (targetGap - (aMinY - bMaxY)) / -uy);

          if (uz > 1e-4) tU = Math.min(tU, (targetGap - (bMinZ - aMaxZ)) / uz);
          else if (uz < -1e-4)
            tU = Math.min(tU, (targetGap - (aMinZ - bMaxZ)) / -uz);

          if (Number.isFinite(tU) && tU > 0 && tU <= pushDist * 1.75) {
            dirX = ux;
            dirY = uy;
            dirZ = uz;
            pushDist = tU;
          }
        }

        if (!Number.isFinite(pushDist) || pushDist <= 0) {
          continue;
        }

        const halfX = 0.5 * pushDist * dirX;
        const halfY = 0.5 * pushDist * dirY;
        const halfZ = 0.5 * pushDist * dirZ;

        oi.x -= halfX;
        oj.x += halfX;
        oi.z -= halfZ;
        oj.z += halfZ;

        // Preserve floor constraint (displayMinY >= 0) without losing vertical separation
        if (halfY >= 0) {
          const availDownI = Math.max(0, bi.minY + oi.y);
          const moveDownI = Math.min(halfY, availDownI);
          const moveUpJ = 2 * halfY - moveDownI;
          oi.y -= moveDownI;
          oj.y += moveUpJ;
        } else {
          const absHalfY = -halfY;
          const availDownJ = Math.max(0, bj.minY + oj.y);
          const moveDownJ = Math.min(absHalfY, availDownJ);
          const moveUpI = 2 * absHalfY - moveDownJ;
          oj.y -= moveDownJ;
          oi.y += moveUpI;
        }

        anySeparated = true;
      }
    }

    if (!anySeparated) {
      break;
    }
  }

  for (let i = 0; i < n; i++) {
    const oi = offsets[i];
    if (baseBounds[i].minY + oi.y < 0) {
      oi.y = -baseBounds[i].minY;
    }
    result.set(instances[i].id, {
      x: cleanZero(oi.x),
      y: cleanZero(oi.y),
      z: cleanZero(oi.z),
    });
  }

  return result;
}
