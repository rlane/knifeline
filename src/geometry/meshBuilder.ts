/**
 * Converts watertight ConvexPart polyhedra and logical Faces into Three.js
 * BufferGeometries with O(1) triangle-to-faceId lookup for raycast face picking.
 */

import * as THREE from 'three';
import type { ConvexPart, Face, FacePaint, Vec3 } from '../types.ts';
import {
  GEOM_EPS,
  vecAdd,
  vecCross,
  vecDot,
  vecLength,
  vecLengthSq,
  vecNormalize,
  vecScale,
  vecSub,
  vec3,
} from './halfSpace.ts';

export interface PartGeometryBundle {
  geometry: THREE.BufferGeometry;
  triangleToFaceId: string[];
}

export interface PartGeometryWithPaintsBundle extends PartGeometryBundle {
  paintPalette: FacePaint[];
}

export interface PartCreaseSegment {
  start: Vec3;
  end: Vec3;
}

const PLANE_NORMAL_DOT_TOL = 0.9999;
const PLANE_OFFSET_TOL = 1e-4;
const LINE_DIR_DOT_TOL = 0.9999;
const LINE_PERP_TOL = 1e-4;
const ENDPOINT_CLUSTER_TOL = 1e-4;
const MIN_SEGMENT_LEN = 1e-4;
const EDGE_COMPARE_EPS = 1e-5;

function cleanZero(n: number): number {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function cleanVec3(v: Vec3): Vec3 {
  return {
    x: cleanZero(v.x),
    y: cleanZero(v.y),
    z: cleanZero(v.z),
  };
}

function compareVec3(a: Vec3, b: Vec3, eps = EDGE_COMPARE_EPS): number {
  if (Math.abs(a.x - b.x) > eps) return a.x - b.x;
  if (Math.abs(a.y - b.y) > eps) return a.y - b.y;
  if (Math.abs(a.z - b.z) > eps) return a.z - b.z;
  return 0;
}

function clusterSortedValues(rawValues: number[], tol: number): number[] {
  if (rawValues.length === 0) return [];
  const sorted = [...rawValues].sort((a, b) => a - b);
  const clusters: number[] = [];
  let clusterStart = sorted[0];
  let sum = sorted[0];
  let count = 1;

  for (let i = 1; i < sorted.length; i++) {
    const v = sorted[i];
    if (v - clusterStart <= tol) {
      sum += v;
      count++;
    } else {
      clusters.push(sum / count);
      clusterStart = v;
      sum = v;
      count = 1;
    }
  }
  clusters.push(sum / count);
  return clusters;
}

function findNearestClusterIndex(clusters: number[], value: number): number {
  let lo = 0;
  let hi = clusters.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (clusters[mid] < value) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  if (lo > 0 && Math.abs(value - clusters[lo - 1]) < Math.abs(value - clusters[lo])) {
    return lo - 1;
  }
  return lo;
}

/**
 * Extracts clean deduplicated 3D crease edge segments from a `ConvexPart`,
 * eliminating internal coplanar cell-split seams (including arbitrary T-junctions
 * and partial overlaps on non-convex joinery parts like dados, grooves, and cutouts).
 *
 * Algorithm:
 * 1. Group coplanar oriented faces into plane buckets `(normal, d)`.
 * 2. Within each plane bucket, project polygon edges to 2D, bucket by infinite 2D line,
 *    and run a 1D signed-winding sweep-line to cancel overlapping opposite-direction
 *    internal seams (`net === 0`) and merge collinear perimeter sub-segments.
 * 3. Across plane buckets, bucket surviving 3D boundary segments by infinite 3D line
 *    and keep intervals where adjacent planes meet at `>= thresholdDeg` (or unpaired
 *    boundary intervals as a safety fallback), merging contiguous kept intervals.
 */
export function extractPartCreaseEdges(
  part: ConvexPart,
  thresholdDeg: number = 15,
): PartCreaseSegment[] {
  interface PlaneBucket {
    normal: Vec3;
    d: number;
    uAxis: Vec3;
    vAxis: Vec3;
    faces: Face[];
  }

  // 1. Group all part faces into coplanar oriented plane buckets
  const planeBuckets: PlaneBucket[] = [];

  for (const face of part.faces) {
    const verts = face.vertices;
    if (verts.length < 3) continue;

    const nLen = vecLength(face.normal);
    if (nLen <= GEOM_EPS) continue;
    const n = vecScale(face.normal, 1 / nLen);

    let matchedBucket: PlaneBucket | null = null;
    for (let i = 0; i < planeBuckets.length; i++) {
      const bucket = planeBuckets[i];
      if (vecDot(bucket.normal, n) > PLANE_NORMAL_DOT_TOL) {
        let sumD = 0;
        for (let k = 0; k < verts.length; k++) {
          sumD += vecDot(bucket.normal, verts[k]);
        }
        const avgD = sumD / verts.length;
        if (Math.abs(avgD - bucket.d) < PLANE_OFFSET_TOL) {
          matchedBucket = bucket;
          break;
        }
      }
    }

    if (matchedBucket) {
      matchedBucket.faces.push(face);
    } else {
      let sumD = 0;
      for (let k = 0; k < verts.length; k++) {
        sumD += vecDot(n, verts[k]);
      }
      const d = sumD / verts.length;
      const ref =
        Math.abs(vecDot(n, vec3(0, 1, 0))) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0);
      const uAxis = vecNormalize(vecCross(ref, n));
      const vAxis = vecCross(n, uAxis);
      planeBuckets.push({
        normal: n,
        d,
        uAxis,
        vAxis,
        faces: [face],
      });
    }
  }

  // 2. Within each coplanar plane bucket, cancel internal seams via 2D line + 1D winding sweep
  interface PlaneBoundarySegment {
    start: Vec3;
    end: Vec3;
    normal: Vec3;
  }

  interface Line2DBucket {
    dirU: number;
    dirV: number;
    normU: number;
    normV: number;
    offset: number;
    intervals: Array<{ t0: number; t1: number; winding: 1 | -1 }>;
  }

  const planeBoundarySegments: PlaneBoundarySegment[] = [];

  for (const bucket of planeBuckets) {
    const lineBuckets2D: Line2DBucket[] = [];

    for (const face of bucket.faces) {
      const verts = face.vertices;
      const vCount = verts.length;
      const ptsU = new Float64Array(vCount);
      const ptsV = new Float64Array(vCount);

      for (let i = 0; i < vCount; i++) {
        ptsU[i] = vecDot(verts[i], bucket.uAxis);
        ptsV[i] = vecDot(verts[i], bucket.vAxis);
      }

      for (let i = 0; i < vCount; i++) {
        const j = (i + 1) % vCount;
        const au = ptsU[i];
        const av = ptsV[i];
        const bu = ptsU[j];
        const bv = ptsV[j];
        const du = bu - au;
        const dv = bv - av;
        const len = Math.hypot(du, dv);
        if (len <= GEOM_EPS) continue;

        const dirU = du / len;
        const dirV = dv / len;

        let matchedLine: Line2DBucket | null = null;
        for (let k = 0; k < lineBuckets2D.length; k++) {
          const lb = lineBuckets2D[k];
          if (Math.abs(dirU * lb.dirU + dirV * lb.dirV) > LINE_DIR_DOT_TOL) {
            const perpA = Math.abs(au * lb.normU + av * lb.normV - lb.offset);
            const perpB = Math.abs(bu * lb.normU + bv * lb.normV - lb.offset);
            if (perpA < LINE_PERP_TOL && perpB < LINE_PERP_TOL) {
              matchedLine = lb;
              break;
            }
          }
        }

        if (!matchedLine) {
          let cDirU = dirU;
          let cDirV = dirV;
          if (cDirU < -1e-6 || (Math.abs(cDirU) <= 1e-6 && cDirV < 0)) {
            cDirU = -cDirU;
            cDirV = -cDirV;
          }
          const normU = -cDirV;
          const normV = cDirU;
          const offset = 0.5 * ((au + bu) * normU + (av + bv) * normV);
          matchedLine = {
            dirU: cDirU,
            dirV: cDirV,
            normU,
            normV,
            offset,
            intervals: [],
          };
          lineBuckets2D.push(matchedLine);
        }

        const tA = au * matchedLine.dirU + av * matchedLine.dirV;
        const tB = bu * matchedLine.dirU + bv * matchedLine.dirV;
        if (tB > tA + GEOM_EPS) {
          matchedLine.intervals.push({ t0: tA, t1: tB, winding: 1 });
        } else if (tA > tB + GEOM_EPS) {
          matchedLine.intervals.push({ t0: tB, t1: tA, winding: -1 });
        }
      }
    }

    // 1D signed-winding cancellation along each 2D line in this plane
    for (const lb of lineBuckets2D) {
      if (lb.intervals.length === 0) continue;

      const rawT: number[] = [];
      for (const iv of lb.intervals) {
        rawT.push(iv.t0, iv.t1);
      }
      const clusters = clusterSortedValues(rawT, ENDPOINT_CLUSTER_TOL);
      if (clusters.length < 2) continue;

      const delta = new Int32Array(clusters.length);
      for (const iv of lb.intervals) {
        const i0 = findNearestClusterIndex(clusters, iv.t0);
        const i1 = findNearestClusterIndex(clusters, iv.t1);
        if (i1 <= i0) continue;
        delta[i0] += iv.winding;
        delta[i1] -= iv.winding;
      }

      const merged: Array<{ startIdx: number; endIdx: number; sign: 1 | -1 }> = [];
      let net = 0;
      for (let k = 0; k < clusters.length - 1; k++) {
        net += delta[k];
        if (net !== 0) {
          const sign: 1 | -1 = net > 0 ? 1 : -1;
          const prev = merged.length > 0 ? merged[merged.length - 1] : null;
          if (prev && prev.endIdx === k && prev.sign === sign) {
            prev.endIdx = k + 1;
          } else {
            merged.push({ startIdx: k, endIdx: k + 1, sign });
          }
        }
      }

      const basePlanePoint = vecScale(bucket.normal, bucket.d);
      for (const seg of merged) {
        const t0 = clusters[seg.startIdx];
        const t1 = clusters[seg.endIdx];
        if (t1 - t0 <= MIN_SEGMENT_LEN) continue;

        const u0 = lb.offset * lb.normU + t0 * lb.dirU;
        const v0 = lb.offset * lb.normV + t0 * lb.dirV;
        const u1 = lb.offset * lb.normU + t1 * lb.dirU;
        const v1 = lb.offset * lb.normV + t1 * lb.dirV;

        const p0 = vecAdd(
          basePlanePoint,
          vecAdd(vecScale(bucket.uAxis, u0), vecScale(bucket.vAxis, v0)),
        );
        const p1 = vecAdd(
          basePlanePoint,
          vecAdd(vecScale(bucket.uAxis, u1), vecScale(bucket.vAxis, v1)),
        );

        planeBoundarySegments.push({
          start: p0,
          end: p1,
          normal: bucket.normal,
        });
      }
    }
  }

  // 3. Bucket surviving 3D boundary segments across planes & filter by dihedral angle
  interface Line3DBucket {
    origin: Vec3;
    dir: Vec3;
    entries: Array<{ t0: number; t1: number; normal: Vec3 }>;
  }

  const lineBuckets3D: Line3DBucket[] = [];
  const linePerpTolSq = LINE_PERP_TOL * LINE_PERP_TOL;

  for (const seg of planeBoundarySegments) {
    const diff = vecSub(seg.end, seg.start);
    const len = vecLength(diff);
    if (len <= MIN_SEGMENT_LEN) continue;
    const segDir = vecScale(diff, 1 / len);

    let matchedLine: Line3DBucket | null = null;
    for (let i = 0; i < lineBuckets3D.length; i++) {
      const lb = lineBuckets3D[i];
      if (Math.abs(vecDot(segDir, lb.dir)) > LINE_DIR_DOT_TOL) {
        const relA = vecSub(seg.start, lb.origin);
        const projA = vecDot(relA, lb.dir);
        const perpA = vecSub(relA, vecScale(lb.dir, projA));
        if (vecLengthSq(perpA) <= linePerpTolSq) {
          const relB = vecSub(seg.end, lb.origin);
          const projB = vecDot(relB, lb.dir);
          const perpB = vecSub(relB, vecScale(lb.dir, projB));
          if (vecLengthSq(perpB) <= linePerpTolSq) {
            matchedLine = lb;
            break;
          }
        }
      }
    }

    if (!matchedLine) {
      let cDir = segDir;
      if (
        cDir.x < -1e-6 ||
        (Math.abs(cDir.x) <= 1e-6 &&
          (cDir.y < -1e-6 || (Math.abs(cDir.y) <= 1e-6 && cDir.z < 0)))
      ) {
        cDir = vecScale(cDir, -1);
      }
      matchedLine = {
        origin: seg.start,
        dir: cDir,
        entries: [],
      };
      lineBuckets3D.push(matchedLine);
    }

    const tA = vecDot(vecSub(seg.start, matchedLine.origin), matchedLine.dir);
    const tB = vecDot(vecSub(seg.end, matchedLine.origin), matchedLine.dir);
    const t0 = Math.min(tA, tB);
    const t1 = Math.max(tA, tB);
    if (t1 - t0 > MIN_SEGMENT_LEN) {
      matchedLine.entries.push({ t0, t1, normal: seg.normal });
    }
  }

  const cosThreshold = Math.cos((thresholdDeg * Math.PI) / 180);
  const result: PartCreaseSegment[] = [];

  for (const lb of lineBuckets3D) {
    if (lb.entries.length === 0) continue;

    const rawT: number[] = [];
    for (const entry of lb.entries) {
      rawT.push(entry.t0, entry.t1);
    }
    const clusters = clusterSortedValues(rawT, ENDPOINT_CLUSTER_TOL);
    if (clusters.length < 2) continue;

    const snapped: Array<{ i0: number; i1: number; normal: Vec3 }> = [];
    for (const entry of lb.entries) {
      const i0 = findNearestClusterIndex(clusters, entry.t0);
      const i1 = findNearestClusterIndex(clusters, entry.t1);
      if (i1 > i0) {
        snapped.push({ i0, i1, normal: entry.normal });
      }
    }

    const kept: Array<{ startIdx: number; endIdx: number }> = [];
    for (let k = 0; k < clusters.length - 1; k++) {
      const activeNormals: Vec3[] = [];
      for (let e = 0; e < snapped.length; e++) {
        if (snapped[e].i0 <= k && snapped[e].i1 >= k + 1) {
          activeNormals.push(snapped[e].normal);
        }
      }
      if (activeNormals.length === 0) continue;

      let isCrease = activeNormals.length === 1;
      if (!isCrease) {
        for (let a = 0; a < activeNormals.length && !isCrease; a++) {
          for (let b = a + 1; b < activeNormals.length; b++) {
            if (vecDot(activeNormals[a], activeNormals[b]) <= cosThreshold + 1e-6) {
              isCrease = true;
              break;
            }
          }
        }
      }

      if (isCrease) {
        const prev = kept.length > 0 ? kept[kept.length - 1] : null;
        if (prev && prev.endIdx === k) {
          prev.endIdx = k + 1;
        } else {
          kept.push({ startIdx: k, endIdx: k + 1 });
        }
      }
    }

    for (const seg of kept) {
      const t0 = clusters[seg.startIdx];
      const t1 = clusters[seg.endIdx];
      if (t1 - t0 <= MIN_SEGMENT_LEN) continue;

      const p0 = cleanVec3(vecAdd(lb.origin, vecScale(lb.dir, t0)));
      const p1 = cleanVec3(vecAdd(lb.origin, vecScale(lb.dir, t1)));
      const [start, end] = compareVec3(p0, p1) <= 0 ? [p0, p1] : [p1, p0];
      result.push({ start, end });
    }
  }

  result.sort((a, b) => {
    const cmpStart = compareVec3(a.start, b.start);
    if (cmpStart !== 0) return cmpStart;
    return compareVec3(a.end, b.end);
  });

  return result;
}

/**
 * Builds a `THREE.BufferGeometry` containing clean solid crease line segments
 * (`Float32BufferAttribute`, 2 vertices per segment) suitable for `THREE.LineSegments`
 * and `LineSegmentsGeometry.setPositions(...)`.
 */
export function buildPartEdgesGeometry(
  part: ConvexPart,
  thresholdDeg: number = 15,
): THREE.BufferGeometry {
  const segments = extractPartCreaseEdges(part, thresholdDeg);
  const positions = new Float32Array(segments.length * 6);

  for (let i = 0; i < segments.length; i++) {
    const { start, end } = segments[i];
    const base = i * 6;
    positions[base] = start.x;
    positions[base + 1] = start.y;
    positions[base + 2] = start.z;
    positions[base + 3] = end.x;
    positions[base + 4] = end.y;
    positions[base + 5] = end.z;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * Collects all face IDs in `part.faces` that lie on the exact same oriented plane
 * as `faceId` (`dot(n1, n2) > 0.9999` and `|d1 - d2| < 1e-4`), so flat board faces
 * split into multiple convex sub-faces by joinery (e.g. dados/grooves) paint and
 * highlight cleanly as a single continuous surface.
 */
export function collectCoplanarFaceIds(
  part: ConvexPart,
  faceId: string,
): string[] {
  const clickedFace = part.faces.find((f) => f.id === faceId);
  if (!clickedFace) return [];

  const n1Len = vecLength(clickedFace.normal);
  if (n1Len <= GEOM_EPS) return [clickedFace.id];
  const n1 = vecScale(clickedFace.normal, 1 / n1Len);

  let d1: number;
  if (clickedFace.vertices.length > 0) {
    let sum = 0;
    for (let i = 0; i < clickedFace.vertices.length; i++) {
      sum += vecDot(n1, clickedFace.vertices[i]);
    }
    d1 = sum / clickedFace.vertices.length;
  } else {
    d1 = vecDot(n1, clickedFace.centroid);
  }

  const ids: string[] = [];
  for (const face of part.faces) {
    if (face.id === clickedFace.id) {
      ids.push(face.id);
      continue;
    }
    const n2Len = vecLength(face.normal);
    if (n2Len <= GEOM_EPS) continue;
    const n2 = vecScale(face.normal, 1 / n2Len);
    if (vecDot(n1, n2) <= PLANE_NORMAL_DOT_TOL) continue;

    let d2: number;
    if (face.vertices.length > 0) {
      let sum = 0;
      for (let i = 0; i < face.vertices.length; i++) {
        sum += vecDot(n1, face.vertices[i]);
      }
      d2 = sum / face.vertices.length;
    } else {
      d2 = vecDot(n1, face.centroid);
    }

    if (Math.abs(d1 - d2) < PLANE_OFFSET_TOL) {
      ids.push(face.id);
    }
  }

  return ids;
}

/**
 * Fan-triangulate a ConvexPart into a flat-shaded non-indexed THREE.BufferGeometry
 * with material groups for per-face paints/stains:
 * - Material index `0`: bare unpainted wood
 * - Material indices `1..K`: each unique `(color, translucency)` in `paintPalette`
 *
 * When `facePaints` is empty/undefined or matches no faces, returns an ungrouped
 * geometry with `paintPalette: []` (identical to `buildPartGeometry`).
 */
export function buildPartGeometryWithPaints(
  part: ConvexPart,
  facePaints?: Record<string, FacePaint>,
): PartGeometryWithPaintsBundle {
  if (!facePaints || Object.keys(facePaints).length === 0) {
    const base = buildPartGeometry(part);
    return { ...base, paintPalette: [] };
  }

  const paintPalette: FacePaint[] = [];
  const paletteKeyToMatIdx = new Map<string, number>();
  const buckets: Face[][] = [[]]; // bucket 0 = unpainted bare wood

  for (const face of part.faces) {
    if (face.vertices.length < 3) continue;
    const rawPaint = facePaints[face.id];
    let matIdx = 0;
    if (rawPaint && Number.isFinite(rawPaint.translucency)) {
      const clampedTrans =
        Math.round(Math.max(0, Math.min(1, rawPaint.translucency)) * 1000) /
        1000;
      if (clampedTrans < 0.999) {
        const normColor = rawPaint.color.trim().toLowerCase();
        const key = `${normColor}|${clampedTrans.toFixed(3)}`;
        const existing = paletteKeyToMatIdx.get(key);
        if (existing !== undefined) {
          matIdx = existing;
        } else {
          matIdx = paintPalette.length + 1;
          paintPalette.push({ color: normColor, translucency: clampedTrans });
          paletteKeyToMatIdx.set(key, matIdx);
          buckets.push([]);
        }
      }
    }
    buckets[matIdx].push(face);
  }

  if (paintPalette.length === 0) {
    const base = buildPartGeometry(part);
    return { ...base, paintPalette: [] };
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const triangleToFaceId: string[] = [];
  const geometry = new THREE.BufferGeometry();

  let vertexCursor = 0;

  for (let matIdx = 0; matIdx < buckets.length; matIdx++) {
    const facesInBucket = buckets[matIdx];
    const groupStart = vertexCursor;

    for (const face of facesInBucket) {
      const verts = face.vertices;
      if (verts.length < 3) continue;

      const n = face.normal;
      const ref =
        Math.abs(vecDot(n, vec3(0, 1, 0))) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0);
      const uAxis = vecNormalize(vecCross(ref, n));
      const vAxis = vecCross(n, uAxis);
      const v0 = verts[0];

      for (let i = 1; i < verts.length - 1; i++) {
        const tri = [v0, verts[i], verts[i + 1]];
        for (const p of tri) {
          positions.push(p.x, p.y, p.z);
          normals.push(n.x, n.y, n.z);
          // Part-origin planar UVs keep wood grain continuous across coplanar sub-faces
          uvs.push(vecDot(p, uAxis), vecDot(p, vAxis));
        }
        triangleToFaceId.push(face.id);
        vertexCursor += 3;
      }
    }

    const groupCount = vertexCursor - groupStart;
    if (groupCount > 0) {
      geometry.addGroup(groupStart, groupCount, matIdx);
    }
  }

  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.triangleToFaceId = triangleToFaceId;
  geometry.userData.partId = part.id;

  return { geometry, triangleToFaceId, paintPalette };
}

/**
 * Fan-triangulate a ConvexPart into a flat-shaded non-indexed THREE.BufferGeometry
 * with a parallel `triangleToFaceId` array mapping `hit.faceIndex -> face.id`.
 */
export function buildPartGeometry(part: ConvexPart): PartGeometryBundle {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const triangleToFaceId: string[] = [];

  for (const face of part.faces) {
    const verts = face.vertices;
    if (verts.length < 3) continue;

    const n = face.normal;
    // Build deterministic planar UV basis on the face
    const ref = Math.abs(vecDot(n, vec3(0, 1, 0))) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0);
    const uAxis = vecNormalize(vecCross(ref, n));
    const vAxis = vecCross(n, uAxis);
    const v0 = verts[0];

    for (let i = 1; i < verts.length - 1; i++) {
      const tri = [v0, verts[i], verts[i + 1]];
      for (const p of tri) {
        positions.push(p.x, p.y, p.z);
        normals.push(n.x, n.y, n.z);
        const rel = vecSub(p, v0);
        uvs.push(vecDot(rel, uAxis), vecDot(rel, vAxis));
      }
      triangleToFaceId.push(face.id);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.triangleToFaceId = triangleToFaceId;
  geometry.userData.partId = part.id;

  return { geometry, triangleToFaceId };
}

/**
 * Build a THREE.Mesh for a ConvexPart with `userData.triangleToFaceId` and
 * `userData.partId` pre-populated for O(1) raycast face resolution.
 */
export function buildPartMesh(part: ConvexPart, material: THREE.Material): THREE.Mesh {
  const { geometry, triangleToFaceId } = buildPartGeometry(part);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.userData.triangleToFaceId = triangleToFaceId;
  mesh.userData.partId = part.id;
  return mesh;
}

/**
 * Build a fan-triangulated overlay THREE.BufferGeometry for highlighting a single
 * logical Face (used with a translucent polygonOffset material in Assembly view).
 */
export function buildFaceOverlayGeometry(face: Face, normalOffset: number = 0): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const verts = face.vertices;
  const n = face.normal;

  if (verts.length >= 3) {
    const ox = n.x * normalOffset;
    const oy = n.y * normalOffset;
    const oz = n.z * normalOffset;
    const v0 = verts[0];

    for (let i = 1; i < verts.length - 1; i++) {
      const tri = [v0, verts[i], verts[i + 1]];
      for (const p of tri) {
        positions.push(p.x + ox, p.y + oy, p.z + oz);
        normals.push(n.x, n.y, n.z);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.faceId = face.id;

  return geometry;
}
