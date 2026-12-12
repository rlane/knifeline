/**
 * Watertight Convex Polyhedron Half-Space Splitting Engine.
 *
 * Implements:
 * - Axis-aligned stock box creation (`+X` length, `+Y` thickness, `+Z` width)
 * - Sutherland-Hodgman convex planar clipping with coplanar no-op guard
 * - Strictly right-handed outward CCW cut cap triangulation basis (v = n_out × u)
 * - Stop-block kerf semantics (`<outA>` at n·p <= d, `<outB>` at n·p >= d + k)
 * - Compound miter/bevel saw normals and continuous long-point plane anchoring
 * - Area-weighted polygon centroids, exact divergence-theorem volume, and local-origin centering
 */

import type {
  ConvexCell,
  ConvexPart,
  CutMeta,
  Face,
  JoineryFeatureMeta,
  StockProfile,
  Vec3,
} from '../types.ts';

export const GEOM_EPS = 1e-6;

const DEG_TO_RAD = Math.PI / 180;

// ---------------------------------------------------------------------------
// Pure Vec3 helpers
// ---------------------------------------------------------------------------

export function vec3(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

export function vecAdd(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function vecSub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function vecScale(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

export function vecNeg(a: Vec3): Vec3 {
  return { x: -a.x, y: -a.y, z: -a.z };
}

export function vecDot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function vecCross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function vecLengthSq(a: Vec3): number {
  return a.x * a.x + a.y * a.y + a.z * a.z;
}

export function vecLength(a: Vec3): number {
  return Math.sqrt(vecLengthSq(a));
}

export function vecNormalize(a: Vec3): Vec3 {
  const len = vecLength(a);
  if (len <= GEOM_EPS) {
    throw new Error('Cannot normalize zero-length vector');
  }
  return { x: a.x / len, y: a.y / len, z: a.z / len };
}

export function vecDistSq(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

function cleanZero(n: number): number {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

/**
 * Right-handed rotation of `v` around the grain axis `+X` by `deg` degrees:
 *   R_X(θ) · (x, y, z)^T = (x, y cos θ - z sin θ, y sin θ + z cos θ)^T
 *
 * Uses exact integer cos/sin values for multiples of 90° to guarantee zero
 * floating-point drift on 90° board roll operations.
 */
export function rotateVecAroundX(v: Vec3, deg: number): Vec3 {
  const nearestQuarter = Math.round(deg / 90);
  if (Math.abs(deg - nearestQuarter * 90) < 1e-9) {
    const mod = ((nearestQuarter % 4) + 4) % 4;
    switch (mod) {
      case 0:
        return { x: cleanZero(v.x), y: cleanZero(v.y), z: cleanZero(v.z) };
      case 1: // +90°: cos = 0, sin = 1
        return { x: cleanZero(v.x), y: cleanZero(-v.z), z: cleanZero(v.y) };
      case 2: // 180°: cos = -1, sin = 0
        return { x: cleanZero(v.x), y: cleanZero(-v.y), z: cleanZero(-v.z) };
      default: // 270° (-90°): cos = 0, sin = -1
        return { x: cleanZero(v.x), y: cleanZero(v.z), z: cleanZero(-v.y) };
    }
  }
  const rad = deg * DEG_TO_RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return {
    x: cleanZero(v.x),
    y: cleanZero(v.y * c - v.z * s),
    z: cleanZero(v.y * s + v.z * c),
  };
}

// ---------------------------------------------------------------------------
// Polygon & Polyhedron metrics
// ---------------------------------------------------------------------------

export interface BoundingBox3 {
  min: Vec3;
  max: Vec3;
  size: Vec3;
  center: Vec3;
}

export function computeBoundingBox(faces: readonly Face[]): BoundingBox3 {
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
    const zero = vec3(0, 0, 0);
    return { min: zero, max: zero, size: zero, center: zero };
  }

  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    size: { x: maxX - minX, y: maxY - minY, z: maxZ - minZ },
    center: {
      x: (minX + maxX) * 0.5,
      y: (minY + maxY) * 0.5,
      z: (minZ + maxZ) * 0.5,
    },
  };
}

/**
 * Compute polygon signed area along `normal` (positive for CCW winding).
 */
export function computePolygonArea(vertices: readonly Vec3[], normal: Vec3): number {
  if (vertices.length < 3) return 0;
  const v0 = vertices[0];
  let area2 = 0;
  for (let i = 1; i < vertices.length - 1; i++) {
    const e1 = vecSub(vertices[i], v0);
    const e2 = vecSub(vertices[i + 1], v0);
    area2 += vecDot(vecCross(e1, e2), normal);
  }
  return area2 * 0.5;
}

/**
 * Compute the exact area-weighted centroid of a convex planar polygon.
 */
export function computePolygonCentroid(vertices: readonly Vec3[], normal: Vec3): Vec3 {
  if (vertices.length === 0) return vec3(0, 0, 0);
  if (vertices.length < 3) {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const v of vertices) {
      sx += v.x;
      sy += v.y;
      sz += v.z;
    }
    const inv = 1 / vertices.length;
    return { x: sx * inv, y: sy * inv, z: sz * inv };
  }

  const v0 = vertices[0];
  let totalArea = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;

  for (let i = 1; i < vertices.length - 1; i++) {
    const v1 = vertices[i];
    const v2 = vertices[i + 1];
    const e1 = vecSub(v1, v0);
    const e2 = vecSub(v2, v0);
    const triArea = Math.abs(vecDot(vecCross(e1, e2), normal)) * 0.5;
    if (triArea <= 0) continue;
    totalArea += triArea;
    cx += triArea * (v0.x + v1.x + v2.x) / 3;
    cy += triArea * (v0.y + v1.y + v2.y) / 3;
    cz += triArea * (v0.z + v1.z + v2.z) / 3;
  }

  if (totalArea <= GEOM_EPS * GEOM_EPS) {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const v of vertices) {
      sx += v.x;
      sy += v.y;
      sz += v.z;
    }
    const inv = 1 / vertices.length;
    return { x: sx * inv, y: sy * inv, z: sz * inv };
  }

  return {
    x: cx / totalArea,
    y: cy / totalArea,
    z: cz / totalArea,
  };
}

/**
 * Return the convex-cell decomposition of a part. Single-cell parts omit `part.cells`
 * and are represented as `[{ faces: part.faces }]` for 100% backwards compatibility.
 */
export function getPartCells(part: ConvexPart): ConvexCell[] {
  return part.cells && part.cells.length > 0 ? part.cells : [{ faces: part.faces }];
}

/**
 * Compute exact signed volume of a closed CCW polyhedron (or single convex cell)
 * via the divergence theorem.
 */
export function computeCellVolume(faces: readonly Face[]): number {
  if (faces.length === 0 || faces[0].vertices.length === 0) {
    return 0;
  }
  const ref = faces[0].vertices[0];
  let vol6 = 0;
  for (const face of faces) {
    const verts = face.vertices;
    if (verts.length < 3) continue;
    const a = vecSub(verts[0], ref);
    for (let i = 1; i < verts.length - 1; i++) {
      const b = vecSub(verts[i], ref);
      const c = vecSub(verts[i + 1], ref);
      vol6 += vecDot(a, vecCross(b, c));
    }
  }
  return vol6 / 6;
}

/**
 * Compute exact volume of a single-cell or multi-cell ConvexPart by summing
 * the exact signed divergence-theorem volume of all disjoint convex cells.
 */
export function computePartVolume(part: ConvexPart): number {
  let total = 0;
  for (const cell of getPartCells(part)) {
    total += computeCellVolume(cell.faces);
  }
  return total;
}

// ---------------------------------------------------------------------------
// Stock Box Construction
// ---------------------------------------------------------------------------

export interface CreateBoxOptions {
  sourceLine?: number;
  stockIndex?: number;
  discarded?: boolean;
}

/**
 * Create an axis-aligned rectangular stock box in stock-local coordinates:
 *   +X: [0, length]    (along grain)
 *   +Y: [0, thickness] (board thickness)
 *   +Z: [0, width]     (board width)
 */
export function createBoxPart(
  id: string,
  stockProfile: StockProfile,
  length: number,
  options?: CreateBoxOptions,
): ConvexPart {
  if (length <= 0 || stockProfile.thickness <= 0 || stockProfile.width <= 0) {
    throw new Error('Stock dimensions must be strictly positive');
  }

  const L = length;
  const T = stockProfile.thickness;
  const W = stockProfile.width;

  const makeFace = (faceId: string, normal: Vec3, vertices: Vec3[]): Face => ({
    id: faceId,
    normal,
    vertices,
    centroid: computePolygonCentroid(vertices, normal),
    origin: 'stock',
  });

  const faces: Face[] = [
    // Left (-X)
    makeFace('f0', vec3(-1, 0, 0), [
      vec3(0, 0, 0),
      vec3(0, 0, W),
      vec3(0, T, W),
      vec3(0, T, 0),
    ]),
    // Right (+X)
    makeFace('f1', vec3(1, 0, 0), [
      vec3(L, 0, 0),
      vec3(L, T, 0),
      vec3(L, T, W),
      vec3(L, 0, W),
    ]),
    // Bottom (-Y)
    makeFace('f2', vec3(0, -1, 0), [
      vec3(0, 0, 0),
      vec3(L, 0, 0),
      vec3(L, 0, W),
      vec3(0, 0, W),
    ]),
    // Top (+Y)
    makeFace('f3', vec3(0, 1, 0), [
      vec3(0, T, 0),
      vec3(0, T, W),
      vec3(L, T, W),
      vec3(L, T, 0),
    ]),
    // Back (-Z)
    makeFace('f4', vec3(0, 0, -1), [
      vec3(0, 0, 0),
      vec3(0, T, 0),
      vec3(L, T, 0),
      vec3(L, 0, 0),
    ]),
    // Front (+Z)
    makeFace('f5', vec3(0, 0, 1), [
      vec3(0, 0, W),
      vec3(L, 0, W),
      vec3(L, T, W),
      vec3(0, T, W),
    ]),
  ];

  return {
    id,
    stockProfile,
    faces,
    dimensions: {
      length: L,
      thickness: T,
      width: W,
    },
    previewTransform: {
      stockCenter: vec3(L * 0.5, T * 0.5, W * 0.5),
      explodeOffset: vec3(0, 0, 0),
    },
    sourceLine: options?.sourceLine,
    stockIndex: options?.stockIndex,
    stockLength: L,
    discarded: options?.discarded,
  };
}

// ---------------------------------------------------------------------------
// Compound Miter / Bevel Normals & Continuous Long-Point Anchoring
// ---------------------------------------------------------------------------

/**
 * Compound miter saw crosscut normal (Section 4.3):
 *   n_cut = R_Y(α) * R_Z(β) * (1, 0, 0)^T = (cos α cos β, sin β, -sin α cos β)
 *
 * Points from `<outA>` into `<outB>`:
 * - `fromEnd = 'left'`  -> +n_cut (n.x > 0)
 * - `fromEnd = 'right'` -> -n_cut (n.x < 0)
 */
export function computeCrosscutNormal(
  miterDeg: number,
  bevelDeg: number,
  fromEnd: 'left' | 'right' = 'left',
): Vec3 {
  const alpha = miterDeg * DEG_TO_RAD;
  const beta = bevelDeg * DEG_TO_RAD;
  const cosA = Math.cos(alpha);
  const sinA = Math.sin(alpha);
  const cosB = Math.cos(beta);
  const sinB = Math.sin(beta);

  const base = vec3(cosA * cosB, sinB, -sinA * cosB);
  return fromEnd === 'left' ? base : vecNeg(base);
}

/**
 * Rip cut normal (Section 4.3):
 *   n_rip = R_X(β) * (0, 0, 1)^T = (0, sin β, cos β)
 *
 * Points from `<outA>` into `<outB>`:
 * - `fromEdge = 'back'`  -> +n_rip (n.z > 0, `<outA>` is minZ side)
 * - `fromEdge = 'front'` -> -n_rip (n.z < 0, `<outA>` is maxZ side)
 */
export function computeRipNormal(
  bevelDeg: number,
  fromEdge: 'front' | 'back' = 'front',
): Vec3 {
  const beta = bevelDeg * DEG_TO_RAD;
  const base = vec3(0, Math.sin(beta), Math.cos(beta));
  return fromEdge === 'back' ? base : vecNeg(base);
}

/**
 * Continuous long-point plane anchoring (Section 4.3).
 *
 * Given the unit outward normal `keepOutNormal` of the new cut face on the kept
 * piece (`keepOutNormal · p <= dKeep`), returns the plane constant `dKeep` so that
 * the kept piece's extreme long-point extent along `axis` (`'x'` for crosscut/trim,
 * `'z'` for flat rip, `'y'` for 90°/270°-rolled resaw rip) equals `targetCoord`
 * with zero discontinuity as `dist -> 0`.
 */
export function anchorCutPlane(
  part: ConvexPart,
  keepOutNormal: Vec3,
  axis: 'x' | 'y' | 'z',
  targetCoord: number,
): number {
  const bbox = computeBoundingBox(part.faces);
  const ys = [bbox.min.y, bbox.max.y];

  let minDot = Infinity;
  if (axis === 'x') {
    const zs = [bbox.min.z, bbox.max.z];
    for (const y of ys) {
      for (const z of zs) {
        const dotVal = vecDot(keepOutNormal, vec3(targetCoord, y, z));
        if (dotVal < minDot) minDot = dotVal;
      }
    }
  } else if (axis === 'y') {
    const xs = [bbox.min.x, bbox.max.x];
    const zs = [bbox.min.z, bbox.max.z];
    for (const x of xs) {
      for (const z of zs) {
        const dotVal = vecDot(keepOutNormal, vec3(x, targetCoord, z));
        if (dotVal < minDot) minDot = dotVal;
      }
    }
  } else {
    const xs = [bbox.min.x, bbox.max.x];
    for (const x of xs) {
      for (const y of ys) {
        const dotVal = vecDot(keepOutNormal, vec3(x, y, targetCoord));
        if (dotVal < minDot) minDot = dotVal;
      }
    }
  }
  return minDot;
}

// ---------------------------------------------------------------------------
// Sutherland-Hodgman Convex Half-Space Clip & Stop-Block Kerf Split
// ---------------------------------------------------------------------------

export interface ClipResult {
  status: 'clipped' | 'unchanged' | 'empty';
  part: ConvexPart | null;
}

export interface CellClipResult {
  status: 'clipped' | 'unchanged' | 'empty';
  cell: ConvexCell | null;
}

export interface HalfSpacePlane {
  /** Outward unit normal of the box being REMOVED (box interior satisfies normal · p <= d) */
  normal: Vec3;
  d: number;
}

export interface SplitResult {
  partA: ConvexPart | null;
  partB: ConvexPart | null;
  statusA: 'clipped' | 'unchanged' | 'empty';
  statusB: 'clipped' | 'unchanged' | 'empty';
}

function deduplicateAdjacent(points: Vec3[], eps: number): Vec3[] {
  const epsSq = eps * eps;
  const out: Vec3[] = [];
  for (const p of points) {
    if (out.length === 0 || vecDistSq(out[out.length - 1], p) > epsSq) {
      out.push(p);
    }
  }
  while (out.length > 1 && vecDistSq(out[0], out[out.length - 1]) <= epsSq) {
    out.pop();
  }
  return out;
}

function deduplicateUnordered(points: Vec3[], eps: number): Vec3[] {
  const epsSq = eps * eps;
  const unique: Vec3[] = [];
  for (const p of points) {
    let dup = false;
    for (const q of unique) {
      if (vecDistSq(p, q) <= epsSq) {
        dup = true;
        break;
      }
    }
    if (!dup) {
      unique.push(p);
    }
  }
  return unique;
}

function classifyDistance(s: number): -1 | 0 | 1 {
  if (s < -GEOM_EPS) return -1; // strictly inside
  if (s > GEOM_EPS) return 1; // strictly outside
  return 0; // on plane
}

function intersectEdge(a: Vec3, sA: number, b: Vec3, sB: number): Vec3 {
  const t = -sA / (sB - sA);
  return {
    x: a.x + t * (b.x - a.x),
    y: a.y + t * (b.y - a.y),
    z: a.z + t * (b.z - a.z),
  };
}

/**
 * Build a strictly right-handed orthonormal basis (u, v) on the plane with
 * outward normal `nOut`, guaranteeing u × v = +nOut (outward CCW winding).
 */
export function buildRightHandedPlaneBasis(nOut: Vec3): { u: Vec3; v: Vec3 } {
  const ref =
    Math.abs(vecDot(nOut, vec3(0, 1, 0))) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0);
  const u = vecNormalize(vecCross(ref, nOut));
  const v = vecCross(nOut, u);
  return { u, v };
}

/**
 * Clip a single convex cell against the half-space:
 *   outwardNormal · p <= planeDist
 *
 * Implements:
 * 1. Coplanar / no-op guard (returns original unchanged if all vertices satisfy s <= EPS)
 * 2. Empty guard (returns null if all vertices satisfy s >= -EPS)
 * 3. 3-state Sutherland-Hodgman face clipping with coplanar face deduplication
 * 4. Strictly right-handed CCW cut cap construction with area-weighted centroid
 */
export function clipCellByHalfSpace(
  cell: ConvexCell,
  outwardNormal: Vec3,
  planeDist: number,
  cutMeta?: CutMeta,
): CellClipResult {
  const nOut = vecNormalize(outwardNormal);

  // 1. Classify all vertices globally
  let minS = Infinity;
  let maxS = -Infinity;
  for (const face of cell.faces) {
    for (const v of face.vertices) {
      const s = vecDot(nOut, v) - planeDist;
      if (s < minS) minS = s;
      if (s > maxS) maxS = s;
    }
  }

  if (!Number.isFinite(minS)) {
    return { status: 'empty', cell: null };
  }

  // Coplanar / no-op guard: entire cell is already on the kept side
  if (maxS <= GEOM_EPS) {
    return { status: 'unchanged', cell };
  }

  // Empty guard: entire cell lies on or outside the cut plane
  if (minS >= -GEOM_EPS) {
    return { status: 'empty', cell: null };
  }

  // 2. Clip each existing face with 3-state Sutherland-Hodgman
  const newFaces: Face[] = [];
  const capPoints: Vec3[] = [];

  for (const face of cell.faces) {
    const verts = face.vertices;
    const m = verts.length;
    if (m < 3) continue;

    const dists = new Array<number>(m);
    const states = new Array<-1 | 0 | 1>(m);
    let allOnPlane = true;
    let hasStrictInside = false;

    for (let i = 0; i < m; i++) {
      const s = vecDot(nOut, verts[i]) - planeDist;
      const st = classifyDistance(s);
      dists[i] = s;
      states[i] = st;
      if (st !== 0) allOnPlane = false;
      if (st === -1) hasStrictInside = true;
    }

    // Drop faces lying entirely on the cut plane (replaced by new cap face)
    if (allOnPlane) {
      for (const v of verts) {
        capPoints.push(v);
      }
      continue;
    }

    const clipped: Vec3[] = [];
    for (let i = 0; i < m; i++) {
      const next = (i + 1) % m;
      const a = verts[i];
      const b = verts[next];
      const sA = dists[i];
      const sB = dists[next];
      const stA = states[i];
      const stB = states[next];

      if (stA === 0) {
        capPoints.push(a);
      }

      if (stA === -1) {
        if (stB === -1) {
          clipped.push(b);
        } else if (stB === 0) {
          clipped.push(b);
          capPoints.push(b);
        } else {
          const hit = intersectEdge(a, sA, b, sB);
          clipped.push(hit);
          capPoints.push(hit);
        }
      } else if (stA === 0) {
        if (stB === -1) {
          clipped.push(b);
        } else if (stB === 0) {
          clipped.push(b);
          capPoints.push(b);
        }
        // stB === 1: emit nothing
      } else {
        // stA === 1 (outside)
        if (stB === -1) {
          const hit = intersectEdge(a, sA, b, sB);
          clipped.push(hit);
          clipped.push(b);
          capPoints.push(hit);
        } else if (stB === 0) {
          clipped.push(b);
          capPoints.push(b);
        }
        // stB === 1: emit nothing
      }
    }

    if (!hasStrictInside) {
      continue;
    }

    const deduped = deduplicateAdjacent(clipped, GEOM_EPS);
    if (deduped.length >= 3 && Math.abs(computePolygonArea(deduped, face.normal)) > GEOM_EPS * GEOM_EPS) {
      newFaces.push({
        id: `f${newFaces.length}`,
        normal: face.normal,
        vertices: deduped,
        centroid: computePolygonCentroid(deduped, face.normal),
        origin: face.origin,
        cutMeta: face.cutMeta,
      });
    }
  }

  // 3. Build strictly right-handed cut cap face
  const uniqueCap = deduplicateUnordered(capPoints, GEOM_EPS);
  if (uniqueCap.length >= 3) {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const p of uniqueCap) {
      sx += p.x;
      sy += p.y;
      sz += p.z;
    }
    const meanCenter = vec3(sx / uniqueCap.length, sy / uniqueCap.length, sz / uniqueCap.length);
    const { u, v } = buildRightHandedPlaneBasis(nOut);

    const sortedCap = uniqueCap
      .map((p) => {
        const rel = vecSub(p, meanCenter);
        return { p, angle: Math.atan2(vecDot(rel, v), vecDot(rel, u)) };
      })
      .sort((a, b) => a.angle - b.angle)
      .map((item) => item.p);

    const cleanCap = deduplicateAdjacent(sortedCap, GEOM_EPS);
    if (cleanCap.length >= 3 && computePolygonArea(cleanCap, nOut) > GEOM_EPS * GEOM_EPS) {
      newFaces.push({
        id: `f${newFaces.length}`,
        normal: nOut,
        vertices: cleanCap,
        centroid: computePolygonCentroid(cleanCap, nOut),
        origin: 'cut',
        cutMeta,
      });
    }
  }

  if (newFaces.length < 4 || computeCellVolume(newFaces) <= 1e-11) {
    return { status: 'empty', cell: null };
  }

  return { status: 'clipped', cell: { faces: newFaces } };
}

// ---------------------------------------------------------------------------
// Exact 2D Convex Polygon Subtraction & Outer-Face Extraction
// ---------------------------------------------------------------------------

export interface Vec2 {
  x: number;
  y: number;
}

const OUTER_FACE_AREA_EPS = 1e-5;
const COPLANAR_NORMAL_DOT_THRESHOLD = -0.9999;
const COPLANAR_DIST_EPS = 1e-4;
const FAST_REJECT_EPS = 1e-5;
const POLY2D_OVERLAP_AREA_EPS = 1e-8;

export function signedArea2D(poly: readonly Vec2[]): number {
  const n = poly.length;
  if (n < 3) return 0;
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    area2 += a.x * b.y - b.x * a.y;
  }
  return area2 * 0.5;
}

function deduplicateAdjacent2D(points: readonly Vec2[], eps: number): Vec2[] {
  const epsSq = eps * eps;
  const out: Vec2[] = [];
  for (const p of points) {
    if (out.length === 0) {
      out.push(p);
    } else {
      const prev = out[out.length - 1];
      const dx = p.x - prev.x;
      const dy = p.y - prev.y;
      if (dx * dx + dy * dy > epsSq) {
        out.push(p);
      }
    }
  }
  while (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    const dx = first.x - last.x;
    const dy = first.y - last.y;
    if (dx * dx + dy * dy <= epsSq) {
      out.pop();
    } else {
      break;
    }
  }
  return out;
}

/**
 * Clip a CCW convex 2D polygon against the half-space:
 *   nx * x + ny * y <= d
 */
export function clipPolygon2DByHalfSpace(
  poly: readonly Vec2[],
  nx: number,
  ny: number,
  d: number,
): Vec2[] | null {
  const m = poly.length;
  if (m < 3) return null;

  const dists = new Array<number>(m);
  const states = new Array<-1 | 0 | 1>(m);
  let minS = Infinity;
  let maxS = -Infinity;

  for (let i = 0; i < m; i++) {
    const s = nx * poly[i].x + ny * poly[i].y - d;
    dists[i] = s;
    if (s < minS) minS = s;
    if (s > maxS) maxS = s;
    states[i] = classifyDistance(s);
  }

  if (maxS <= GEOM_EPS) {
    return poly as Vec2[];
  }
  if (minS >= -GEOM_EPS) {
    return null;
  }

  const out: Vec2[] = [];
  for (let i = 0; i < m; i++) {
    const next = (i + 1) % m;
    const a = poly[i];
    const b = poly[next];
    const sA = dists[i];
    const sB = dists[next];
    const stA = states[i];
    const stB = states[next];

    if (stA === -1) {
      if (stB === -1 || stB === 0) {
        out.push(b);
      } else {
        const t = -sA / (sB - sA);
        out.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
      }
    } else if (stA === 0) {
      if (stB === -1 || stB === 0) {
        out.push(b);
      }
    } else {
      if (stB === -1) {
        const t = -sA / (sB - sA);
        out.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
        out.push(b);
      } else if (stB === 0) {
        out.push(b);
      }
    }
  }

  const clean = deduplicateAdjacent2D(out, GEOM_EPS);
  if (clean.length < 3 || signedArea2D(clean) <= 1e-10) {
    return null;
  }
  return clean;
}

/**
 * Subtract a CCW convex 2D polygon `polyB` from a CCW convex 2D polygon `polyA`,
 * returning exact disjoint CCW convex 2D polygons whose union is `polyA \ polyB`.
 */
function subtractConvexPolygon2D(polyA: Vec2[], polyB: readonly Vec2[]): Vec2[][] {
  // Build outward unit edge half-spaces of CCW convex polyB (interior satisfies n·p <= d)
  const edges: Array<{ nx: number; ny: number; d: number }> = [];
  const nb = polyB.length;
  for (let i = 0; i < nb; i++) {
    const a = polyB[i];
    const b = polyB[(i + 1) % nb];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len = Math.hypot(ex, ey);
    if (len <= GEOM_EPS) continue;
    // Right-hand normal of CCW edge points outward from polyB
    const nx = ey / len;
    const ny = -ex / len;
    const d = nx * a.x + ny * a.y;
    edges.push({ nx, ny, d });
  }
  if (edges.length < 3) {
    return [polyA];
  }

  // Fast reject: if all vertices of polyA lie on or outside ANY edge of polyB
  for (const edge of edges) {
    let allOutside = true;
    for (const v of polyA) {
      if (edge.nx * v.x + edge.ny * v.y < edge.d - FAST_REJECT_EPS) {
        allOutside = false;
        break;
      }
    }
    if (allOutside) {
      return [polyA];
    }
  }

  // Sequential 2D half-space partition of polyA across edges of polyB
  let rem: Vec2[] | null = polyA;
  const pieces: Vec2[][] = [];

  for (const edge of edges) {
    const outside = clipPolygon2DByHalfSpace(rem, -edge.nx, -edge.ny, -edge.d);
    const inside = clipPolygon2DByHalfSpace(rem, edge.nx, edge.ny, edge.d);
    if (outside !== null && signedArea2D(outside) > POLY2D_OVERLAP_AREA_EPS) {
      pieces.push(outside);
    }
    if (inside === null || signedArea2D(inside) <= POLY2D_OVERLAP_AREA_EPS) {
      // Zero-area overlap -> keep polyA untouched without unnecessary fragmentation
      return [polyA];
    }
    rem = inside;
  }

  // Discard final `rem` (the overlapping region polyA ∩ polyB)
  return pieces;
}

/**
 * Compute the exact 2D intersection of two convex polygons `polyA` and `polyB`.
 * Accepts CW or CCW winding; returns a CCW convex polygon or `null` if disjoint
 * or overlapping with negligible area.
 */
export function intersectConvexPolygons2D(
  polyA: readonly Vec2[],
  polyB: readonly Vec2[],
): Vec2[] | null {
  if (polyA.length < 3 || polyB.length < 3) {
    return null;
  }

  let a = deduplicateAdjacent2D(polyA, GEOM_EPS);
  let b = deduplicateAdjacent2D(polyB, GEOM_EPS);
  if (a.length < 3 || b.length < 3) {
    return null;
  }

  const areaA = signedArea2D(a);
  if (Math.abs(areaA) <= POLY2D_OVERLAP_AREA_EPS) return null;
  if (areaA < 0) a = a.slice().reverse();

  const areaB = signedArea2D(b);
  if (Math.abs(areaB) <= POLY2D_OVERLAP_AREA_EPS) return null;
  if (areaB < 0) b = b.slice().reverse();

  let rem: Vec2[] | null = a;
  const nb = b.length;
  for (let i = 0; i < nb; i++) {
    const p1 = b[i];
    const p2 = b[(i + 1) % nb];
    const ex = p2.x - p1.x;
    const ey = p2.y - p1.y;
    const len = Math.hypot(ex, ey);
    if (len <= GEOM_EPS) continue;
    // Right-hand normal of CCW edge points outward from polyB
    const nx = ey / len;
    const ny = -ex / len;
    const d = nx * p1.x + ny * p1.y;
    rem = clipPolygon2DByHalfSpace(rem, nx, ny, d);
    if (rem === null || signedArea2D(rem) <= POLY2D_OVERLAP_AREA_EPS) {
      return null;
    }
  }

  return rem;
}

interface IndexedFaceMeta {
  cellIndex: number;
  face: Face;
  planeD: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

/**
 * Extract clean exposed outer boundary faces from a disjoint convex-cell decomposition.
 * Removes all internal shared interfaces between adjacent cells using exact 2D convex
 * polygon subtraction on anti-parallel coplanar face pairs.
 */
export function extractOuterFaces(cells: readonly ConvexCell[]): Face[] {
  if (cells.length === 0) {
    return [];
  }
  if (cells.length === 1) {
    return cells[0].faces;
  }

  const allFaces: IndexedFaceMeta[] = [];
  for (let ci = 0; ci < cells.length; ci++) {
    for (const face of cells[ci].faces) {
      if (face.vertices.length < 3) continue;
      let minX = Infinity;
      let minY = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let maxZ = -Infinity;
      for (const v of face.vertices) {
        if (v.x < minX) minX = v.x;
        if (v.y < minY) minY = v.y;
        if (v.z < minZ) minZ = v.z;
        if (v.x > maxX) maxX = v.x;
        if (v.y > maxY) maxY = v.y;
        if (v.z > maxZ) maxZ = v.z;
      }
      allFaces.push({
        cellIndex: ci,
        face,
        planeD: vecDot(face.normal, face.centroid),
        minX,
        minY,
        minZ,
        maxX,
        maxY,
        maxZ,
      });
    }
  }

  const outFaces: Face[] = [];

  for (let i = 0; i < allFaces.length; i++) {
    const a = allFaces[i];
    const fA = a.face;

    // Gather all anti-parallel coplanar faces from OTHER cells whose AABBs touch/overlap
    const opposing: Face[] = [];
    for (let j = 0; j < allFaces.length; j++) {
      const b = allFaces[j];
      if (b.cellIndex === a.cellIndex) continue;

      if (vecDot(fA.normal, b.face.normal) >= COPLANAR_NORMAL_DOT_THRESHOLD) {
        continue;
      }
      if (Math.abs(vecDot(fA.normal, b.face.centroid) - a.planeD) >= COPLANAR_DIST_EPS) {
        continue;
      }
      if (
        a.maxX + COPLANAR_DIST_EPS < b.minX ||
        b.maxX + COPLANAR_DIST_EPS < a.minX ||
        a.maxY + COPLANAR_DIST_EPS < b.minY ||
        b.maxY + COPLANAR_DIST_EPS < a.minY ||
        a.maxZ + COPLANAR_DIST_EPS < b.minZ ||
        b.maxZ + COPLANAR_DIST_EPS < a.minZ
      ) {
        continue;
      }
      opposing.push(b.face);
    }

    if (opposing.length === 0) {
      if (computePolygonArea(fA.vertices, fA.normal) > OUTER_FACE_AREA_EPS) {
        outFaces.push({
          ...fA,
          id: `f${outFaces.length}`,
        });
      }
      continue;
    }

    // Project fA and each opposing fB onto fA's right-handed 2D tangent basis (u × v = +fA.normal)
    const origin = fA.centroid;
    const { u, v } = buildRightHandedPlaneBasis(fA.normal);
    const project = (p: Vec3): Vec2 => {
      const rel = vecSub(p, origin);
      return { x: vecDot(rel, u), y: vecDot(rel, v) };
    };

    let polyA = deduplicateAdjacent2D(fA.vertices.map(project), GEOM_EPS);
    if (polyA.length < 3) continue;
    if (signedArea2D(polyA) < 0) {
      polyA = polyA.slice().reverse();
    }
    if (signedArea2D(polyA) <= OUTER_FACE_AREA_EPS) continue;

    let remaining: Vec2[][] = [polyA];

    for (const fB of opposing) {
      let polyB = deduplicateAdjacent2D(fB.vertices.map(project), GEOM_EPS);
      if (polyB.length < 3) continue;
      if (signedArea2D(polyB) < 0) {
        polyB = polyB.slice().reverse();
      }
      if (signedArea2D(polyB) <= 1e-10) continue;

      const nextRemaining: Vec2[][] = [];
      for (const poly of remaining) {
        const sub = subtractConvexPolygon2D(poly, polyB);
        for (const piece of sub) {
          if (piece.length >= 3 && signedArea2D(piece) > OUTER_FACE_AREA_EPS) {
            nextRemaining.push(piece);
          }
        }
      }
      remaining = nextRemaining;
      if (remaining.length === 0) break;
    }

    // Lift surviving convex 2D polygons back into 3D Faces
    for (const poly of remaining) {
      if (poly.length < 3 || signedArea2D(poly) <= OUTER_FACE_AREA_EPS) continue;
      const verts3D = poly.map((pt) =>
        vecAdd(origin, vecAdd(vecScale(u, pt.x), vecScale(v, pt.y))),
      );
      if (computePolygonArea(verts3D, fA.normal) <= OUTER_FACE_AREA_EPS) continue;
      outFaces.push({
        id: `f${outFaces.length}`,
        normal: fA.normal,
        vertices: verts3D,
        centroid: computePolygonCentroid(verts3D, fA.normal),
        origin: fA.origin,
        cutMeta: fA.cutMeta,
      });
    }
  }

  return outFaces;
}

function clipJoineryFeatures(
  features: readonly JoineryFeatureMeta[] | undefined,
  bbox: BoundingBox3,
): JoineryFeatureMeta[] | undefined {
  if (!features || features.length === 0) {
    return undefined;
  }
  const kept: JoineryFeatureMeta[] = [];
  for (const f of features) {
    const xMin = Math.max(f.xMin, bbox.min.x);
    const xMax = Math.min(f.xMax, bbox.max.x);
    const zMin = Math.max(f.zMin, bbox.min.z);
    const zMax = Math.min(f.zMax, bbox.max.z);
    if (xMax - xMin > 1e-4 && zMax - zMin > 1e-4) {
      kept.push({ ...f, xMin, xMax, zMin, zMax });
    }
  }
  return kept.length > 0 ? kept : undefined;
}

function buildPartFromCells(
  part: ConvexPart,
  cells: ConvexCell[],
  outerFaces: Face[],
  joineryFeatures?: JoineryFeatureMeta[],
): ConvexPart {
  const bbox = computeBoundingBox(outerFaces);
  const { cells: _oldCells, joineryFeatures: _oldJoinery, ...rest } = part;
  const result: ConvexPart = {
    ...rest,
    faces: outerFaces,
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
  if (cells.length > 1) {
    result.cells = cells;
  }
  if (joineryFeatures && joineryFeatures.length > 0) {
    result.joineryFeatures = joineryFeatures;
  }
  return result;
}

/**
 * Exact CSG subtraction of a convex volume (defined as the intersection of half-spaces
 * `plane.normal · p <= plane.d`) from a single-cell or multi-cell `ConvexPart`.
 *
 * Partitions every intersecting convex cell sequentially across `volumePlanes`,
 * discards the interior pocket, and extracts clean outer boundary faces with
 * zero internal shared faces.
 */
export function subtractConvexVolumeFromPart(
  part: ConvexPart,
  volumePlanes: readonly HalfSpacePlane[],
  cutMeta: CutMeta,
): ClipResult {
  if (volumePlanes.length === 0) {
    return { status: 'unchanged', part };
  }

  const planes: HalfSpacePlane[] = volumePlanes.map((p) => {
    const len = vecLength(p.normal);
    if (len <= GEOM_EPS) {
      throw new Error('Cannot normalize zero-length plane normal');
    }
    return {
      normal: { x: p.normal.x / len, y: p.normal.y / len, z: p.normal.z / len },
      d: p.d / len,
    };
  });

  const cells = getPartCells(part);
  const nextCells: ConvexCell[] = [];
  let anyChanged = false;

  for (const cell of cells) {
    // Fast reject: if for ANY plane (n_i, d_i), all vertices of cell satisfy n_i · v >= d_i - 1e-5
    let separated = false;
    for (const plane of planes) {
      let allOutside = true;
      for (const face of cell.faces) {
        for (const v of face.vertices) {
          if (vecDot(plane.normal, v) < plane.d - FAST_REJECT_EPS) {
            allOutside = false;
            break;
          }
        }
        if (!allOutside) break;
      }
      if (allOutside) {
        separated = true;
        break;
      }
    }

    if (separated) {
      nextCells.push(cell);
      continue;
    }

    // Sequential partition across volumePlanes
    let rem: ConvexCell | null = cell;
    const pieces: ConvexCell[] = [];

    for (const plane of planes) {
      const outside = clipCellByHalfSpace(rem, vecNeg(plane.normal), -plane.d, cutMeta);
      const inside = clipCellByHalfSpace(rem, plane.normal, plane.d);

      if (outside.status !== 'empty' && outside.cell !== null) {
        pieces.push(outside.cell);
      }
      if (inside.status === 'empty' || inside.cell === null) {
        rem = null;
        break;
      }
      rem = inside.cell;
    }

    // If cell ∩ volume is empty (or negligible grazing contact), keep original cell unfragmented
    if (rem === null || computeCellVolume(rem.faces) <= 1e-10) {
      nextCells.push(cell);
      continue;
    }

    // Discard final `rem` (cell ∩ removed volume) and keep outside pieces
    anyChanged = true;
    for (const piece of pieces) {
      nextCells.push(piece);
    }
  }

  if (nextCells.length === 0) {
    return { status: 'empty', part: null };
  }

  if (!anyChanged) {
    return { status: 'unchanged', part };
  }

  const outerFaces = extractOuterFaces(nextCells);
  if (outerFaces.length < 4) {
    return { status: 'empty', part: null };
  }

  const bbox = computeBoundingBox(outerFaces);
  const clippedJoinery = clipJoineryFeatures(part.joineryFeatures, bbox);

  return {
    status: 'clipped',
    part: buildPartFromCells(part, nextCells, outerFaces, clippedJoinery),
  };
}

/**
 * Clip a single-cell or multi-cell polyhedron against the half-space:
 *   outwardNormal · p <= planeDist
 *
 * Clips every cell in `getPartCells(part)`, drops empty cells, recomputes
 * exposed outer faces via `extractOuterFaces`, and clips/retains joinery metadata.
 */
export function clipPartByHalfSpace(
  part: ConvexPart,
  outwardNormal: Vec3,
  planeDist: number,
  cutMeta?: CutMeta,
): ClipResult {
  const cells = getPartCells(part);
  const nextCells: ConvexCell[] = [];
  let anyChanged = false;

  for (const cell of cells) {
    const res = clipCellByHalfSpace(cell, outwardNormal, planeDist, cutMeta);
    if (res.status === 'empty' || res.cell === null) {
      anyChanged = true;
      continue;
    }
    if (res.status === 'clipped') {
      anyChanged = true;
    }
    nextCells.push(res.cell);
  }

  if (nextCells.length === 0) {
    return { status: 'empty', part: null };
  }

  if (!anyChanged) {
    return { status: 'unchanged', part };
  }

  const outerFaces = extractOuterFaces(nextCells);
  if (outerFaces.length < 4) {
    return { status: 'empty', part: null };
  }

  const bbox = computeBoundingBox(outerFaces);
  const clippedJoinery = clipJoineryFeatures(part.joineryFeatures, bbox);

  return {
    status: 'clipped',
    part: buildPartFromCells(part, nextCells, outerFaces, clippedJoinery),
  };
}

/**
 * Split a convex polyhedron along plane (planeNormal · p = planeDist) with
 * shop stop-block kerf semantics (Section 4.2):
 *   - `<partA>` (measured side): `planeNormal · p <= planeDist`
 *   - `<partB>` (remainder side): `planeNormal · p >= planeDist + kerf`
 */
export function splitPartByPlane(
  part: ConvexPart,
  planeNormal: Vec3,
  planeDist: number,
  kerf: number,
  cutMeta?: CutMeta,
  cutMetaB?: CutMeta,
): SplitResult {
  const n = vecNormalize(planeNormal);
  const safeKerf = Math.max(0, kerf);

  const resA = clipPartByHalfSpace(part, n, planeDist, cutMeta);
  const resB = clipPartByHalfSpace(part, vecNeg(n), -(planeDist + safeKerf), cutMetaB ?? cutMeta);

  return {
    partA: resA.part,
    partB: resB.part,
    statusA: resA.status,
    statusB: resB.status,
  };
}

/**
 * Re-zero a stock-space ConvexPart so its axis-aligned bounding-box center
 * sits at local (0, 0, 0), translating both `faces` and all `cells` while
 * recording `previewTransform.stockCenter` and exact `dimensions` in the stock grain frame.
 */
export function centerPartOrigin(part: ConvexPart): ConvexPart {
  const bbox = computeBoundingBox(part.faces);
  const c = bbox.center;

  const shiftFaces = (faces: readonly Face[]): Face[] =>
    faces.map((face, idx) => {
      const shiftedVerts = face.vertices.map((v) => vecSub(v, c));
      return {
        ...face,
        id: `f${idx}`,
        vertices: shiftedVerts,
        centroid: computePolygonCentroid(shiftedVerts, face.normal),
      };
    });

  const centeredFaces = shiftFaces(part.faces);
  const centeredCells =
    part.cells && part.cells.length > 0
      ? part.cells.map((cell) => ({ faces: shiftFaces(cell.faces) }))
      : undefined;

  const result: ConvexPart = {
    ...part,
    faces: centeredFaces,
    dimensions: {
      length: bbox.size.x,
      thickness: bbox.size.y,
      width: bbox.size.z,
    },
    previewTransform: {
      stockCenter: c,
      explodeOffset: { ...part.previewTransform.explodeOffset },
    },
  };

  if (centeredCells) {
    result.cells = centeredCells;
  }

  return result;
}
