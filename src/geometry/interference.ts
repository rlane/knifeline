/**
 * Exact Pairwise 3D Convex Interference Volume Detection.
 *
 * Computes exact watertight convex intersection polyhedra in world coordinates
 * using a fast shrunk-AABB broad-phase filter followed by sequential half-space
 * clipping (`clipPartByHalfSpace`) and divergence-theorem volume evaluation.
 */

import type { ConvexPart, Face, PartInstance, Vec3 } from '../types.ts';
import {
  clipPartByHalfSpace,
  computeBoundingBox,
  computePartVolume,
  vecDot,
  vecNormalize,
} from './halfSpace.ts';

export interface InterferenceVolume {
  instanceIdA: string;
  instanceIdB: string;
  /** Exact convex intersection polyhedron in WORLD coordinates */
  overlapPart: ConvexPart;
  /** Overlap volume in cubic inches (> INTERFERENCE_VOLUME_EPS) */
  volume: number;
}

/**
 * Broad-phase AABB overlap tolerance in inches.
 * Shrinking/margining broad-phase AABBs by 0.001" immediately skips merely
 * touching or mated parts.
 */
export const INTERFERENCE_AABB_EPS = 1e-3;

/**
 * Minimum interference volume in cubic inches.
 * Ignores zero-volume grazing, coplanar, or edge/vertex-only contacts.
 */
export const INTERFERENCE_VOLUME_EPS = 1e-4;

type QuatTuple = readonly [number, number, number, number];

const QUAT_EPS = 1e-12;

interface WorldAABB {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

interface WorldHalfSpace {
  normal: Vec3;
  offset: number;
}

function normalizeQuat(q: readonly [number, number, number, number]): QuatTuple {
  const x = q[0];
  const y = q[1];
  const z = q[2];
  const w = q[3];
  const lenSq = x * x + y * y + z * z + w * w;
  if (lenSq < QUAT_EPS) {
    return [0, 0, 0, 1];
  }
  const invLen = 1 / Math.sqrt(lenSq);
  return [x * invLen, y * invLen, z * invLen, w * invLen];
}

function rotateVecByQuat(v: Vec3, q: QuatTuple): Vec3 {
  const qx = q[0];
  const qy = q[1];
  const qz = q[2];
  const qw = q[3];
  const vx = v.x;
  const vy = v.y;
  const vz = v.z;

  // t = 2 * cross(q.xyz, v)
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);

  // v' = v + qw * t + cross(q.xyz, t)
  return {
    x: vx + qw * tx + (qy * tz - qz * ty),
    y: vy + qw * ty + (qz * tx - qx * tz),
    z: vz + qw * tz + (qx * ty - qy * tx),
  };
}

function transformPoint(
  v: Vec3,
  q: QuatTuple,
  pos: readonly [number, number, number],
): Vec3 {
  const r = rotateVecByQuat(v, q);
  return {
    x: r.x + pos[0],
    y: r.y + pos[1],
    z: r.z + pos[2],
  };
}

function computeWorldAABB(part: ConvexPart, instance: PartInstance): WorldAABB | null {
  const q = normalizeQuat(instance.quaternion);
  const qx = q[0];
  const qy = q[1];
  const qz = q[2];
  const qw = q[3];
  const px = instance.position[0];
  const py = instance.position[1];
  const pz = instance.position[2];

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const face of part.faces) {
    for (const v of face.vertices) {
      const vx = v.x;
      const vy = v.y;
      const vz = v.z;
      const tx = 2 * (qy * vz - qz * vy);
      const ty = 2 * (qz * vx - qx * vz);
      const tz = 2 * (qx * vy - qy * vx);
      const wx = vx + qw * tx + (qy * tz - qz * ty) + px;
      const wy = vy + qw * ty + (qz * tx - qx * tz) + py;
      const wz = vz + qw * tz + (qx * ty - qy * tx) + pz;

      if (wx < minX) minX = wx;
      if (wy < minY) minY = wy;
      if (wz < minZ) minZ = wz;
      if (wx > maxX) maxX = wx;
      if (wy > maxY) maxY = wy;
      if (wz > maxZ) maxZ = wz;
    }
  }

  if (!Number.isFinite(minX)) {
    return null;
  }

  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function aabbsOverlap(a: WorldAABB, b: WorldAABB, eps: number): boolean {
  return (
    a.maxX - b.minX > eps &&
    b.maxX - a.minX > eps &&
    a.maxY - b.minY > eps &&
    b.maxY - a.minY > eps &&
    a.maxZ - b.minZ > eps &&
    b.maxZ - a.minZ > eps
  );
}

function extractWorldHalfSpaces(
  part: ConvexPart,
  instance: PartInstance,
): WorldHalfSpace[] {
  const q = normalizeQuat(instance.quaternion);
  const pos = instance.position;
  const planes: WorldHalfSpace[] = [];

  for (const face of part.faces) {
    if (face.vertices.length === 0) continue;
    const normal = vecNormalize(rotateVecByQuat(face.normal, q));
    const v0 = transformPoint(face.vertices[0], q, pos);
    const offset = vecDot(normal, v0);
    planes.push({ normal, offset });
  }

  return planes;
}

/**
 * Transform all face vertices, outward normals, and centroids of a ConvexPart
 * into world coordinates using `instance.position` and `instance.quaternion`.
 */
export function transformPartToWorld(
  part: ConvexPart,
  instance: PartInstance,
): ConvexPart {
  const q = normalizeQuat(instance.quaternion);
  const pos = instance.position;

  const worldFaces: Face[] = part.faces.map((face) => {
    const worldNormal = vecNormalize(rotateVecByQuat(face.normal, q));
    const worldVertices = face.vertices.map((v) => transformPoint(v, q, pos));
    const worldCentroid = transformPoint(face.centroid, q, pos);

    return {
      ...face,
      normal: worldNormal,
      vertices: worldVertices,
      centroid: worldCentroid,
    };
  });

  const bbox = computeBoundingBox(worldFaces);

  return {
    ...part,
    faces: worldFaces,
    dimensions: {
      length: bbox.size.x,
      thickness: bbox.size.y,
      width: bbox.size.z,
    },
    previewTransform: {
      stockCenter: bbox.center,
      explodeOffset: { ...part.previewTransform.explodeOffset },
    },
  };
}

function clipWorldPartAgainstHalfSpaces(
  worldPartA: ConvexPart,
  instIdA: string,
  halfSpacesB: readonly WorldHalfSpace[],
  instIdB: string,
): InterferenceVolume | null {
  if (worldPartA.faces.length < 4 || halfSpacesB.length < 4) {
    return null;
  }

  let clipped: ConvexPart = worldPartA;

  for (const plane of halfSpacesB) {
    const res = clipPartByHalfSpace(clipped, plane.normal, plane.offset);
    if (res.status === 'empty' || res.part === null) {
      return null;
    }
    clipped = res.part;
  }

  const volume = computePartVolume(clipped);
  if (volume <= INTERFERENCE_VOLUME_EPS) {
    return null;
  }

  return {
    instanceIdA: instIdA,
    instanceIdB: instIdB,
    overlapPart: {
      ...clipped,
      id: `interference:${instIdA}:${instIdB}`,
    },
    volume,
  };
}

/**
 * Compute exact 3D convex interference volume between two placed part instances.
 * Returns `null` if the parts are separated, merely touching/mated, or share
 * <= `INTERFERENCE_VOLUME_EPS` cubic inches of overlap.
 */
export function computePairInterference(
  partA: ConvexPart,
  instA: PartInstance,
  partB: ConvexPart,
  instB: PartInstance,
): InterferenceVolume | null {
  if (partA.faces.length < 4 || partB.faces.length < 4) {
    return null;
  }

  const aabbA = computeWorldAABB(partA, instA);
  const aabbB = computeWorldAABB(partB, instB);
  if (!aabbA || !aabbB || !aabbsOverlap(aabbA, aabbB, INTERFERENCE_AABB_EPS)) {
    return null;
  }

  const worldA = transformPartToWorld(partA, instA);
  const halfSpacesB = extractWorldHalfSpaces(partB, instB);

  return clipWorldPartAgainstHalfSpaces(worldA, instA.id, halfSpacesB, instB.id);
}

/**
 * Compute all pairwise 3D convex interferences across an assembly of instances.
 * Precomputes world AABBs once and checks all unordered pairs (i, j) with i < j.
 */
export function computeAssemblyInterferences(
  parts: Map<string, ConvexPart>,
  instances: PartInstance[],
): InterferenceVolume[] {
  interface ResolvedEntry {
    instance: PartInstance;
    part: ConvexPart;
    aabb: WorldAABB;
    worldPart?: ConvexPart;
    halfSpaces?: WorldHalfSpace[];
  }

  const entries: ResolvedEntry[] = [];
  for (const instance of instances) {
    const part = parts.get(instance.partId);
    if (!part || part.faces.length < 4) continue;
    const aabb = computeWorldAABB(part, instance);
    if (!aabb) continue;
    entries.push({ instance, part, aabb });
  }

  const results: InterferenceVolume[] = [];

  for (let i = 0; i < entries.length; i++) {
    const entryA = entries[i];
    for (let j = i + 1; j < entries.length; j++) {
      const entryB = entries[j];
      if (!aabbsOverlap(entryA.aabb, entryB.aabb, INTERFERENCE_AABB_EPS)) {
        continue;
      }

      if (!entryA.worldPart) {
        entryA.worldPart = transformPartToWorld(entryA.part, entryA.instance);
      }
      if (!entryB.halfSpaces) {
        entryB.halfSpaces = extractWorldHalfSpaces(entryB.part, entryB.instance);
      }

      const overlap = clipWorldPartAgainstHalfSpaces(
        entryA.worldPart,
        entryA.instance.id,
        entryB.halfSpaces,
        entryB.instance.id,
      );
      if (overlap !== null) {
        results.push(overlap);
      }
    }
  }

  return results;
}
