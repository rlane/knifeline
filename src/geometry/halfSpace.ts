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

import type { ConvexPart, CutMeta, Face, StockProfile, Vec3 } from '../types.ts';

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
 * Compute exact signed volume of a closed CCW polyhedron via the divergence theorem.
 */
export function computePartVolume(part: ConvexPart): number {
  if (part.faces.length === 0 || part.faces[0].vertices.length === 0) {
    return 0;
  }
  const ref = part.faces[0].vertices[0];
  let vol6 = 0;
  for (const face of part.faces) {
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
function buildRightHandedPlaneBasis(nOut: Vec3): { u: Vec3; v: Vec3 } {
  const ref =
    Math.abs(vecDot(nOut, vec3(0, 1, 0))) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0);
  const u = vecNormalize(vecCross(ref, nOut));
  const v = vecCross(nOut, u);
  return { u, v };
}

/**
 * Clip a convex polyhedron against the half-space:
 *   outwardNormal · p <= planeDist
 *
 * Implements:
 * 1. Coplanar / no-op guard (returns original unchanged if all vertices satisfy s <= EPS)
 * 2. Empty guard (returns null if all vertices satisfy s >= -EPS)
 * 3. 3-state Sutherland-Hodgman face clipping with coplanar face deduplication
 * 4. Strictly right-handed CCW cut cap construction with area-weighted centroid
 */
export function clipPartByHalfSpace(
  part: ConvexPart,
  outwardNormal: Vec3,
  planeDist: number,
  cutMeta?: CutMeta,
): ClipResult {
  const nOut = vecNormalize(outwardNormal);

  // 1. Classify all vertices globally
  let minS = Infinity;
  let maxS = -Infinity;
  for (const face of part.faces) {
    for (const v of face.vertices) {
      const s = vecDot(nOut, v) - planeDist;
      if (s < minS) minS = s;
      if (s > maxS) maxS = s;
    }
  }

  // Coplanar / no-op guard: entire piece is already on the kept side
  if (maxS <= GEOM_EPS) {
    return { status: 'unchanged', part };
  }

  // Empty guard: entire piece lies on or outside the cut plane
  if (minS >= -GEOM_EPS) {
    return { status: 'empty', part: null };
  }

  // 2. Clip each existing face with 3-state Sutherland-Hodgman
  const newFaces: Face[] = [];
  const capPoints: Vec3[] = [];

  for (const face of part.faces) {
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

  if (newFaces.length < 4) {
    return { status: 'empty', part: null };
  }

  const bbox = computeBoundingBox(newFaces);
  const clippedPart: ConvexPart = {
    ...part,
    faces: newFaces,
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

  return { status: 'clipped', part: clippedPart };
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
 * sits at local (0, 0, 0), while recording `previewTransform.stockCenter`
 * and exact `dimensions` in the stock grain frame.
 */
export function centerPartOrigin(part: ConvexPart): ConvexPart {
  const bbox = computeBoundingBox(part.faces);
  const c = bbox.center;

  const centeredFaces: Face[] = part.faces.map((face, idx) => {
    const shiftedVerts = face.vertices.map((v) => vecSub(v, c));
    return {
      ...face,
      id: `f${idx}`,
      vertices: shiftedVerts,
      centroid: computePolygonCentroid(shiftedVerts, face.normal),
    };
  });

  return {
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
}
