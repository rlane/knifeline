/**
 * Exact Pairwise 3D Convex & Non-Convex (Convex-Cell) Interference Volume Detection.
 *
 * Computes exact watertight intersection polyhedra in world coordinates using:
 * 1. Fast shrunk outer-AABB broad-phase filter (`INTERFERENCE_AABB_EPS`)
 * 2. Per-cell world AABB broad-phase filter across all cell pairs `(cellA, cellB)`
 * 3. Sequential convex half-space clipping (`clipCellByHalfSpace`) and
 *    divergence-theorem volume evaluation (`INTERFERENCE_VOLUME_EPS`)
 * 4. Exact outer-face extraction (`extractOuterFaces`) for multi-cell overlap volumes
 */

import type { ConvexCell, ConvexPart, Face, PartInstance, Vec3 } from '../types.ts';
import {
  clipCellByHalfSpace,
  computeBoundingBox,
  computeCellVolume,
  extractOuterFaces,
  getPartCells,
  vecDot,
  vecNormalize,
} from './halfSpace.ts';

export interface InterferenceVolume {
  instanceIdA: string;
  instanceIdB: string;
  /** Exact intersection polyhedron (single- or multi-cell) in WORLD coordinates */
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

/** Per-cell minimum volume threshold to ignore degenerate zero-volume slivers */
const CELL_OVERLAP_VOLUME_EPS = 1e-7;

export type QuatTuple = readonly [number, number, number, number];

const QUAT_EPS = 1e-12;

export interface WorldAABB {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface WorldHalfSpace {
  normal: Vec3;
  offset: number;
}

export interface WorldCellEntry {
  cell: ConvexCell;
  aabb: WorldAABB;
  halfSpaces: WorldHalfSpace[];
}

export function normalizeQuat(q: readonly [number, number, number, number]): QuatTuple {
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

export function rotateVecByQuat(v: Vec3, q: QuatTuple): Vec3 {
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

export function transformPoint(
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

export function computeWorldAABB(part: ConvexPart, instance: PartInstance): WorldAABB | null {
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

export function computeFacesAABB(faces: readonly Face[]): WorldAABB | null {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const face of faces) {
    for (const v of face.vertices) {
      if (v.x < minX) minX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.z < minZ) minZ = v.z;
      if (v.x > maxX) maxX = v.x;
      if (v.y > maxY) maxY = v.y;
      if (v.z > maxZ) maxZ = v.z;
    }
  }

  if (!Number.isFinite(minX)) {
    return null;
  }

  return { minX, minY, minZ, maxX, maxY, maxZ };
}

export function aabbsOverlap(a: WorldAABB, b: WorldAABB, eps: number): boolean {
  return (
    a.maxX - b.minX > eps &&
    b.maxX - a.minX > eps &&
    a.maxY - b.minY > eps &&
    b.maxY - a.minY > eps &&
    a.maxZ - b.minZ > eps &&
    b.maxZ - a.minZ > eps
  );
}

export function transformFacesToWorld(
  faces: readonly Face[],
  q: QuatTuple,
  pos: readonly [number, number, number],
): Face[] {
  return faces.map((face) => {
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
}

export function extractHalfSpacesFromWorldFaces(worldFaces: readonly Face[]): WorldHalfSpace[] {
  const planes: WorldHalfSpace[] = [];
  for (const face of worldFaces) {
    if (face.vertices.length === 0) continue;
    const offset = vecDot(face.normal, face.vertices[0]);
    planes.push({ normal: face.normal, offset });
  }
  return planes;
}

export function buildWorldCellEntries(
  part: ConvexPart,
  instance: PartInstance,
): WorldCellEntry[] {
  const q = normalizeQuat(instance.quaternion);
  const pos = instance.position;
  const cells = getPartCells(part);
  const entries: WorldCellEntry[] = [];

  for (const cell of cells) {
    if (cell.faces.length < 4) continue;
    const worldFaces = transformFacesToWorld(cell.faces, q, pos);
    const aabb = computeFacesAABB(worldFaces);
    if (!aabb) continue;
    const halfSpaces = extractHalfSpacesFromWorldFaces(worldFaces);
    if (halfSpaces.length < 4) continue;
    entries.push({
      cell: { faces: worldFaces },
      aabb,
      halfSpaces,
    });
  }

  return entries;
}

/**
 * Transform all face vertices, outward normals, centroids, and convex cells of
 * a ConvexPart into world coordinates using `instance.position` and `instance.quaternion`.
 */
export function transformPartToWorld(
  part: ConvexPart,
  instance: PartInstance,
): ConvexPart {
  const q = normalizeQuat(instance.quaternion);
  const pos = instance.position;

  const worldFaces = transformFacesToWorld(part.faces, q, pos);
  const worldCells =
    part.cells && part.cells.length > 0
      ? part.cells.map((cell) => ({ faces: transformFacesToWorld(cell.faces, q, pos) }))
      : undefined;

  const bbox = computeBoundingBox(worldFaces);

  const result: ConvexPart = {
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

  if (worldCells) {
    result.cells = worldCells;
  }

  return result;
}

export function clipWorldCellAgainstHalfSpaces(
  worldCellA: ConvexCell,
  halfSpacesB: readonly WorldHalfSpace[],
): { cell: ConvexCell; volume: number } | null {
  if (worldCellA.faces.length < 4 || halfSpacesB.length < 4) {
    return null;
  }

  let clipped: ConvexCell = worldCellA;

  for (const plane of halfSpacesB) {
    const res = clipCellByHalfSpace(clipped, plane.normal, plane.offset);
    if (res.status === 'empty' || res.cell === null) {
      return null;
    }
    clipped = res.cell;
  }

  const volume = computeCellVolume(clipped.faces);
  if (volume <= CELL_OVERLAP_VOLUME_EPS) {
    return null;
  }

  return { cell: clipped, volume };
}

function intersectWorldCellEntries(
  cellsA: readonly WorldCellEntry[],
  templatePartA: ConvexPart,
  instIdA: string,
  cellsB: readonly WorldCellEntry[],
  instIdB: string,
): InterferenceVolume | null {
  const overlapCells: ConvexCell[] = [];
  let totalVolume = 0;

  for (const cA of cellsA) {
    for (const cB of cellsB) {
      if (!aabbsOverlap(cA.aabb, cB.aabb, INTERFERENCE_AABB_EPS)) {
        continue;
      }
      const hit = clipWorldCellAgainstHalfSpaces(cA.cell, cB.halfSpaces);
      if (hit !== null) {
        overlapCells.push(hit.cell);
        totalVolume += hit.volume;
      }
    }
  }

  if (overlapCells.length === 0 || totalVolume <= INTERFERENCE_VOLUME_EPS) {
    return null;
  }

  const outerFaces = extractOuterFaces(overlapCells);
  if (outerFaces.length < 4) {
    return null;
  }

  const bbox = computeBoundingBox(outerFaces);
  const { cells: _oldCells, joineryFeatures: _oldJoinery, ...rest } = templatePartA;
  const overlapPart: ConvexPart = {
    ...rest,
    id: `interference:${instIdA}:${instIdB}`,
    faces: outerFaces,
    dimensions: {
      length: bbox.size.x,
      thickness: bbox.size.y,
      width: bbox.size.z,
    },
    previewTransform: {
      stockCenter: bbox.center,
      explodeOffset: { x: 0, y: 0, z: 0 },
    },
  };

  if (overlapCells.length > 1) {
    overlapPart.cells = overlapCells;
  }

  return {
    instanceIdA: instIdA,
    instanceIdB: instIdB,
    overlapPart,
    volume: totalVolume,
  };
}

/**
 * Compute exact 3D interference volume between two placed part instances
 * (supporting both single-cell convex parts and multi-cell non-convex joinery parts).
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

  const cellsA = buildWorldCellEntries(partA, instA);
  const cellsB = buildWorldCellEntries(partB, instB);

  return intersectWorldCellEntries(cellsA, partA, instA.id, cellsB, instB.id);
}

/**
 * Compute all pairwise 3D interferences across an assembly of instances.
 * Precomputes outer world AABBs once, lazily decomposes into world cells only for
 * broad-phase overlapping pairs, and tests every `(cellA, cellB)` pair.
 */
export function computeAssemblyInterferences(
  parts: ReadonlyMap<string, ConvexPart>,
  instances: readonly PartInstance[],
): InterferenceVolume[] {
  interface ResolvedEntry {
    instance: PartInstance;
    part: ConvexPart;
    aabb: WorldAABB;
    worldCells?: WorldCellEntry[];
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

      if (!entryA.worldCells) {
        entryA.worldCells = buildWorldCellEntries(entryA.part, entryA.instance);
      }
      if (!entryB.worldCells) {
        entryB.worldCells = buildWorldCellEntries(entryB.part, entryB.instance);
      }

      const overlap = intersectWorldCellEntries(
        entryA.worldCells,
        entryA.part,
        entryA.instance.id,
        entryB.worldCells,
        entryB.instance.id,
      );
      if (overlap !== null) {
        results.push(overlap);
      }
    }
  }

  return results;
}
