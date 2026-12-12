/**
 * Fastener-Agnostic Assembly Structural & Geometric Health Diagnostics Engine.
 *
 * Pure TypeScript (zero Three.js runtime dependencies). Always evaluates on
 * assembled world transforms (`instance.position`, `instance.quaternion`) in
 * < 10 ms for typical 5–40 part woodworking assemblies.
 *
 * Implements the 3-tier epistemological model:
 * - Tier A (Errors & Warnings): Purely geometric & physical facts (interference,
 *   floating components, wedge & narrow gaps, blocked/unused joinery channels,
 *   exact CoM tip-over envelope & compact overhang, rocking/tilted feet,
 *   long unsupported spans, cross-grain cantilevers, mid-span beam notching).
 * - Tier B (Warnings & Tips): Contact-graph & grain-physics advisories with
 *   fastener-honest phrasing (bare/hard-to-fasten end-grain butts, shear-only
 *   gravity load paths, racking / unbraced portal frames, diagonal brace angle
 *   & hinge-side compression tip, cross-grain wood movement).
 */

import type {
  AssemblyHealthCategory,
  AssemblyHealthHighlight,
  AssemblyHealthIssue,
  AssemblyHealthReport,
  AssemblyHealthSeverity,
  ConvexPart,
  CutMeta,
  Face,
  PartInstance,
  Vec3,
} from '../types.ts';
import {
  buildRightHandedPlaneBasis,
  computeBoundingBox,
  computePolygonArea,
  intersectConvexPolygons2D,
  rotateVecAroundX,
  signedArea2D,
  vec3,
  vecAdd,
  vecCross,
  vecDistSq,
  vecDot,
  vecLength,
  vecNeg,
  vecNormalize,
  vecScale,
  vecSub,
  type Vec2,
} from './halfSpace.ts';
import {
  buildWorldCellEntries,
  clipWorldCellAgainstHalfSpaces,
  computeAssemblyInterferences,
  computeFacesAABB,
  normalizeQuat,
  rotateVecByQuat,
  transformPoint,
  type InterferenceVolume,
  type QuatTuple,
  type WorldAABB,
  type WorldCellEntry,
  type WorldHalfSpace,
} from './interference.ts';

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

// Thresholds from the Assembly Health design specification
const TOUCH_DIST_TOL = 0.05;
const FLOOR_CONTACT_TOL = 0.0625; // 1/16"
const BROAD_PHASE_MARGIN = 0.40;
const PARALLEL_OPPOSING_DOT = -0.985;
const WEDGE_MIN_DEG = 5;
const WEDGE_MAX_DEG = 35;
const WEDGE_MIN_GAP_MAX = 0.05;
const WEDGE_MAX_GAP_MIN = 0.08;
const WEDGE_MIN_AREA = 0.15;
const NARROW_GAP_MIN = 0.02;
const NARROW_GAP_MAX = 0.35;
const NARROW_GAP_MIN_AREA = 0.25;
const CAVITY_INTERSECT_VOL_MIN = 0.002;
const CAVITY_BLOCK_WIDTH_MARGIN = 0.25;
const BRIDGING_PROXIMITY = 4.0;

// ---------------------------------------------------------------------------
// Internal World Snapshot Structures
// ---------------------------------------------------------------------------

interface WorldFace {
  face: Face;
  worldNormal: Vec3;
  worldVertices: Vec3[];
  worldCentroid: Vec3;
  planeD: number;
  area: number;
  aabb: WorldAABB;
}

interface WorldInstance {
  idx: number;
  instance: PartInstance;
  part: ConvexPart;
  q: QuatTuple;
  pos: readonly [number, number, number];
  /** Local +X (grain), +Y (thickness), +Z (width) rotated to world space */
  worldAxes: {
    x: Vec3;
    y: Vec3;
    z: Vec3;
  };
  worldFaces: WorldFace[];
  aabb: WorldAABB;
  worldCells: WorldCellEntry[];
  volume: number;
  com: Vec3;
}

interface ContactPatch {
  idxA: number;
  idxB: number;
  faceA: WorldFace;
  faceB: WorldFace;
  area: number;
  gap: number;
  polygon3D: Vec3[];
  centroid: Vec3;
}

interface NarrowGapCandidate {
  idxA: number;
  idxB: number;
  faceA: WorldFace;
  faceB: WorldFace;
  area: number;
  gap: number;
  polygon3D: Vec3[];
  segA: Vec3;
  segB: Vec3;
}

interface WedgeGapCandidate {
  endIdx: number;
  targetIdx: number;
  endFace: WorldFace;
  targetFace: WorldFace;
  angleDeg: number;
  dMin: number;
  dMax: number;
  area: number;
  segTarget: Vec3;
  segEnd: Vec3;
}

interface CavityOBB {
  ownerIdx: number;
  kind: 'dado' | 'groove' | 'cutout';
  lineNumber: number;
  cutMeta: CutMeta;
  /** World-space orthonormal basis: u=channel length, w=channel width, d=depth mouth */
  uWorld: Vec3;
  wWorld: Vec3;
  dWorld: Vec3;
  uMin: number;
  uMax: number;
  wMin: number;
  wMax: number;
  dMin: number;
  dMax: number;
  channelLength: number;
  channelWidth: number;
  channelDepth: number;
  isEnclosedInterior: boolean;
  aabb: WorldAABB;
  halfSpaces: WorldHalfSpace[];
  cavityFaces: Vec3[][];
  worldYMin: number;
  worldYMax: number;
  worldCenter: Vec3;
}

// ---------------------------------------------------------------------------
// Formatting Helpers
// ---------------------------------------------------------------------------

function fmtIn(val: number): string {
  const abs = Math.abs(val);
  const rounded = Math.round(abs * 100) / 100;
  if (Math.abs(rounded - Math.round(rounded)) < 0.005) {
    return `${Math.round(rounded)}"`;
  }
  return `${rounded.toFixed(2).replace(/0$/, '')}"`;
}

function fmtDeg(val: number): string {
  return `${Math.round(val * 10) / 10}°`;
}

function fmtVol(val: number): string {
  if (val >= 1) return `${val.toFixed(2)} in³`;
  if (val >= 0.01) return `${val.toFixed(3)} in³`;
  return `${val.toFixed(4)} in³`;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function pairKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function aabbsWithinMargin(a: WorldAABB, b: WorldAABB, margin: number): boolean {
  return (
    a.maxX + margin >= b.minX &&
    b.maxX + margin >= a.minX &&
    a.maxY + margin >= b.minY &&
    b.maxY + margin >= a.minY &&
    a.maxZ + margin >= b.minZ &&
    b.maxZ + margin >= a.minZ
  );
}

function computePointsAABB(pts: readonly Vec3[]): WorldAABB {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.z < minZ) minZ = p.z;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    if (p.z > maxZ) maxZ = p.z;
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function polygonCentroid2D(poly: readonly Vec2[]): Vec2 {
  const n = poly.length;
  if (n === 0) return { x: 0, y: 0 };
  if (n < 3) {
    let sx = 0;
    let sy = 0;
    for (const p of poly) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / n, y: sy / n };
  }
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const cross = a.x * b.y - b.x * a.y;
    area2 += cross;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  if (Math.abs(area2) <= 1e-12) {
    let sx = 0;
    let sy = 0;
    for (const p of poly) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / n, y: sy / n };
  }
  const inv = 1 / (3 * area2);
  return { x: cx * inv, y: cy * inv };
}

// ---------------------------------------------------------------------------
// Exact Signed-Tetrahedra Cell Volume & Center of Mass
// ---------------------------------------------------------------------------

function computeCellVolumeAndCom(faces: readonly Face[]): { volume: number; com: Vec3 } {
  if (faces.length === 0 || faces[0].vertices.length === 0) {
    return { volume: 0, com: vec3(0, 0, 0) };
  }
  const ref = faces[0].vertices[0];
  let vol6 = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;

  for (const face of faces) {
    const verts = face.vertices;
    if (verts.length < 3) continue;
    const a = vecSub(verts[0], ref);
    for (let i = 1; i < verts.length - 1; i++) {
      const b = vecSub(verts[i], ref);
      const c = vecSub(verts[i + 1], ref);
      const tet6 = vecDot(a, vecCross(b, c));
      vol6 += tet6;
      cx += tet6 * (a.x + b.x + c.x) * 0.25;
      cy += tet6 * (a.y + b.y + c.y) * 0.25;
      cz += tet6 * (a.z + b.z + c.z) * 0.25;
    }
  }

  if (Math.abs(vol6) <= 1e-12) {
    return { volume: 0, com: ref };
  }

  return {
    volume: vol6 / 6,
    com: {
      x: ref.x + cx / vol6,
      y: ref.y + cy / vol6,
      z: ref.z + cz / vol6,
    },
  };
}

// ---------------------------------------------------------------------------
// Step 1: Build World Snapshot
// ---------------------------------------------------------------------------

function buildWorldInstances(
  parts: ReadonlyMap<string, ConvexPart>,
  instances: readonly PartInstance[],
): WorldInstance[] {
  const result: WorldInstance[] = [];

  for (const instance of instances) {
    const part = parts.get(instance.partId);
    if (!part || part.faces.length < 4) continue;

    const q = normalizeQuat(instance.quaternion);
    const pos = instance.position;

    const worldFaces: WorldFace[] = [];
    for (const face of part.faces) {
      if (face.vertices.length < 3) continue;
      const worldNormal = vecNormalize(rotateVecByQuat(face.normal, q));
      const worldVertices = face.vertices.map((v) => transformPoint(v, q, pos));
      const worldCentroid = transformPoint(face.centroid, q, pos);
      const aabb = computePointsAABB(worldVertices);
      const area = Math.abs(computePolygonArea(worldVertices, worldNormal));
      worldFaces.push({
        face,
        worldNormal,
        worldVertices,
        worldCentroid,
        planeD: vecDot(worldNormal, worldCentroid),
        area,
        aabb,
      });
    }

    if (worldFaces.length < 4) continue;
    const outerAABB = computeFacesAABB(
      worldFaces.map((wf) => ({
        ...wf.face,
        normal: wf.worldNormal,
        vertices: wf.worldVertices,
        centroid: wf.worldCentroid,
      })),
    );
    if (!outerAABB) continue;

    const worldCells = buildWorldCellEntries(part, instance);
    let totalVol = 0;
    let wx = 0;
    let wy = 0;
    let wz = 0;
    for (const wc of worldCells) {
      const { volume, com } = computeCellVolumeAndCom(wc.cell.faces);
      if (volume > 0) {
        totalVol += volume;
        wx += volume * com.x;
        wy += volume * com.y;
        wz += volume * com.z;
      }
    }

    const com =
      totalVol > 1e-9
        ? vec3(wx / totalVol, wy / totalVol, wz / totalVol)
        : vec3(
            (outerAABB.minX + outerAABB.maxX) * 0.5,
            (outerAABB.minY + outerAABB.maxY) * 0.5,
            (outerAABB.minZ + outerAABB.maxZ) * 0.5,
          );

    result.push({
      idx: result.length,
      instance,
      part,
      q,
      pos,
      worldAxes: {
        x: vecNormalize(rotateVecByQuat(vec3(1, 0, 0), q)),
        y: vecNormalize(rotateVecByQuat(vec3(0, 1, 0), q)),
        z: vecNormalize(rotateVecByQuat(vec3(0, 0, 1), q)),
      },
      worldFaces,
      aabb: outerAABB,
      worldCells,
      volume: totalVol,
      com,
    });
  }

  return result;
}

// ---------------------------------------------------------------------------
// Distance / Proximity Helpers (for A2 fallback & Bridging Checks)
// ---------------------------------------------------------------------------

function pointToSegmentDistSq(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = vecSub(b, a);
  const lenSq = vecDot(ab, ab);
  if (lenSq <= 1e-12) return vecDistSq(p, a);
  const t = clamp(vecDot(vecSub(p, a), ab) / lenSq, 0, 1);
  const proj = vecAdd(a, vecScale(ab, t));
  return vecDistSq(p, proj);
}

function segmentToSegmentDistSq(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3): number {
  const d1 = vecSub(q1, p1);
  const d2 = vecSub(q2, p2);
  const r = vecSub(p1, p2);
  const a = vecDot(d1, d1);
  const e = vecDot(d2, d2);
  const f = vecDot(d2, r);
  let s = 0;
  let t = 0;

  if (a <= 1e-12 && e <= 1e-12) return vecDistSq(p1, p2);
  if (a <= 1e-12) {
    t = clamp(f / e, 0, 1);
  } else {
    const c = vecDot(d1, r);
    if (e <= 1e-12) {
      s = clamp(-c / a, 0, 1);
    } else {
      const b = vecDot(d1, d2);
      const denom = a * e - b * b;
      s = denom !== 0 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clamp((b - c) / a, 0, 1);
      }
    }
  }
  const c1 = vecAdd(p1, vecScale(d1, s));
  const c2 = vecAdd(p2, vecScale(d2, t));
  return vecDistSq(c1, c2);
}

function pointToPolygonDistSq(p: Vec3, face: WorldFace): number {
  const signedDist = vecDot(face.worldNormal, p) - face.planeD;
  const proj = vecSub(p, vecScale(face.worldNormal, signedDist));

  // Check if proj lies inside convex face polygon
  let inside = true;
  const verts = face.worldVertices;
  const n = verts.length;
  for (let i = 0; i < n; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    const edge = vecSub(b, a);
    const toP = vecSub(proj, a);
    if (vecDot(vecCross(edge, toP), face.worldNormal) < -1e-5) {
      inside = false;
      break;
    }
  }
  if (inside) {
    return signedDist * signedDist;
  }

  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const dSq = pointToSegmentDistSq(p, verts[i], verts[(i + 1) % n]);
    if (dSq < best) best = dSq;
  }
  return best;
}

function pointInsideCell(p: Vec3, cell: WorldCellEntry, tol: number): boolean {
  for (const hs of cell.halfSpaces) {
    if (vecDot(hs.normal, p) - hs.offset > tol) return false;
  }
  return true;
}

function instancesTouchWithin(a: WorldInstance, b: WorldInstance, maxDist: number): boolean {
  if (!aabbsWithinMargin(a.aabb, b.aabb, maxDist)) return false;
  const maxDistSq = maxDist * maxDist;

  // 1. Check vertices of A against cells/faces of B and vice versa
  for (const wfA of a.worldFaces) {
    if (!aabbsWithinMargin(wfA.aabb, b.aabb, maxDist)) continue;
    for (const v of wfA.worldVertices) {
      for (const cB of b.worldCells) {
        if (pointInsideCell(v, cB, maxDist)) return true;
      }
      for (const wfB of b.worldFaces) {
        if (!aabbsWithinMargin(wfA.aabb, wfB.aabb, maxDist)) continue;
        if (pointToPolygonDistSq(v, wfB) <= maxDistSq) return true;
      }
    }
  }

  for (const wfB of b.worldFaces) {
    if (!aabbsWithinMargin(wfB.aabb, a.aabb, maxDist)) continue;
    for (const v of wfB.worldVertices) {
      for (const cA of a.worldCells) {
        if (pointInsideCell(v, cA, maxDist)) return true;
      }
      for (const wfA of a.worldFaces) {
        if (!aabbsWithinMargin(wfA.aabb, wfB.aabb, maxDist)) continue;
        if (pointToPolygonDistSq(v, wfA) <= maxDistSq) return true;
      }
    }
  }

  // 2. Check edge-to-edge proximity for crossing/mitered corners
  for (const wfA of a.worldFaces) {
    if (!aabbsWithinMargin(wfA.aabb, b.aabb, maxDist)) continue;
    const vA = wfA.worldVertices;
    for (const wfB of b.worldFaces) {
      if (!aabbsWithinMargin(wfA.aabb, wfB.aabb, maxDist)) continue;
      const vB = wfB.worldVertices;
      for (let i = 0; i < vA.length; i++) {
        const a1 = vA[i];
        const a2 = vA[(i + 1) % vA.length];
        for (let j = 0; j < vB.length; j++) {
          const b1 = vB[j];
          const b2 = vB[(j + 1) % vB.length];
          if (segmentToSegmentDistSq(a1, a2, b1, b2) <= maxDistSq) {
            return true;
          }
        }
      }
    }
  }

  return false;
}

/** Test if a 3D line segment [p0, p1] intersects a convex cell strictly inside */
function segmentIntersectsCell(p0: Vec3, p1: Vec3, cell: WorldCellEntry): boolean {
  let tMin = 0;
  let tMax = 1;
  const dir = vecSub(p1, p0);
  for (const hs of cell.halfSpaces) {
    const num = hs.offset - vecDot(hs.normal, p0);
    const denom = vecDot(hs.normal, dir);
    if (Math.abs(denom) <= 1e-9) {
      if (num < -1e-4) return false;
    } else if (denom > 0) {
      const t = num / denom;
      if (t < tMax) tMax = t;
    } else {
      const t = num / denom;
      if (t > tMin) tMin = t;
    }
    if (tMin > tMax + 1e-5) return false;
  }
  return tMax >= tMin - 1e-5;
}

// ---------------------------------------------------------------------------
// Step 2: 2D Contact Patch, Narrow Gap & Wedge Gap Extraction
// ---------------------------------------------------------------------------

function extractPairGeometry(worldInstances: readonly WorldInstance[]): {
  contacts: ContactPatch[];
  narrowGaps: NarrowGapCandidate[];
  wedgeGaps: WedgeGapCandidate[];
} {
  const contacts: ContactPatch[] = [];
  const narrowGaps: NarrowGapCandidate[] = [];
  const wedgeGaps: WedgeGapCandidate[] = [];

  const cosMinWedge = Math.cos(WEDGE_MIN_DEG * DEG_TO_RAD); // ~0.99619
  const cosMaxWedge = Math.cos(WEDGE_MAX_DEG * DEG_TO_RAD); // ~0.81915

  const testWedgeDirection = (
    endInst: WorldInstance,
    endFace: WorldFace,
    targetInst: WorldInstance,
    targetFace: WorldFace,
    dot: number,
  ) => {
    if (Math.abs(endFace.face.normal.x) <= 0.85) return;
    const negDot = -dot;
    if (negDot < cosMaxWedge || negDot > cosMinWedge) return;

    const originB = targetFace.worldCentroid;
    const { u: uB, v: vB } = buildRightHandedPlaneBasis(targetFace.worldNormal);
    const projToB = (p: Vec3): Vec2 => {
      const rel = vecSub(p, originB);
      return { x: vecDot(rel, uB), y: vecDot(rel, vB) };
    };

    const polyA = endFace.worldVertices.map(projToB);
    const polyB = targetFace.worldVertices.map(projToB);
    const overlap2D = intersectConvexPolygons2D(polyA, polyB);
    if (!overlap2D) return;
    const area = Math.abs(signedArea2D(overlap2D));
    if (area < WEDGE_MIN_AREA) return;

    // Measure perpendicular distance from targetFace to endFace plane across overlap vertices
    let dMin = Infinity;
    let dMax = -Infinity;
    let worstPB = originB;
    let worstPA = originB;
    const nA = endFace.worldNormal;
    const nB = targetFace.worldNormal;

    for (const pt of overlap2D) {
      const pB = vecAdd(originB, vecAdd(vecScale(uB, pt.x), vecScale(vB, pt.y)));
      // Ray pB + t * nB intersects plane nA · p = dA
      const t = (endFace.planeD - vecDot(nA, pB)) / dot;
      if (t < dMin) dMin = t;
      if (t > dMax) {
        dMax = t;
        worstPB = pB;
        worstPA = vecAdd(pB, vecScale(nB, t));
      }
    }

    if (dMin < -0.02 || dMin > WEDGE_MIN_GAP_MAX) return;
    if (dMax < WEDGE_MAX_GAP_MIN) return;

    const angleDeg = Math.acos(clamp(negDot, -1, 1)) * RAD_TO_DEG;
    wedgeGaps.push({
      endIdx: endInst.idx,
      targetIdx: targetInst.idx,
      endFace,
      targetFace,
      angleDeg,
      dMin,
      dMax,
      area,
      segTarget: worstPB,
      segEnd: worstPA,
    });
  };

  for (let i = 0; i < worldInstances.length; i++) {
    const A = worldInstances[i];
    for (let j = i + 1; j < worldInstances.length; j++) {
      const B = worldInstances[j];
      if (!aabbsWithinMargin(A.aabb, B.aabb, BROAD_PHASE_MARGIN)) continue;

      for (const fA of A.worldFaces) {
        if (!aabbsWithinMargin(fA.aabb, B.aabb, BROAD_PHASE_MARGIN)) continue;
        for (const fB of B.worldFaces) {
          if (!aabbsWithinMargin(fA.aabb, fB.aabb, BROAD_PHASE_MARGIN)) continue;

          const dot = vecDot(fA.worldNormal, fB.worldNormal);

          if (dot < PARALLEL_OPPOSING_DOT) {
            // Fast plane-distance reject before 2D projection & polygon clipping:
            // For nearly anti-parallel faces, check signed separation along fA.worldNormal.
            const quickSep = vecDot(
              fA.worldNormal,
              vecSub(fB.worldCentroid, fA.worldCentroid),
            );
            if (quickSep >= -0.5 && quickSep <= BROAD_PHASE_MARGIN + 0.5) {
              // Opposing parallel face pair
              const originA = fA.worldCentroid;
              const { u, v } = buildRightHandedPlaneBasis(fA.worldNormal);
              const project = (p: Vec3): Vec2 => {
                const rel = vecSub(p, originA);
                return { x: vecDot(rel, u), y: vecDot(rel, v) };
              };

              const polyA = fA.worldVertices.map(project);
              const polyB = fB.worldVertices.map(project);
              const overlap2D = intersectConvexPolygons2D(polyA, polyB);
              if (overlap2D) {
                const area = Math.abs(signedArea2D(overlap2D));
                if (area >= 0.01) {
                  // Compute signed gap along fA.worldNormal across overlap vertices
                  let minGap = Infinity;
                  let maxGap = -Infinity;
                  const polygon3D: Vec3[] = [];
                  for (const pt of overlap2D) {
                    const pA = vecAdd(originA, vecAdd(vecScale(u, pt.x), vecScale(v, pt.y)));
                    polygon3D.push(pA);
                    const t = (fB.planeD - vecDot(fB.worldNormal, pA)) / dot;
                    if (t < minGap) minGap = t;
                    if (t > maxGap) maxGap = t;
                  }

                  const c2 = polygonCentroid2D(overlap2D);
                  const pACenter = vecAdd(originA, vecAdd(vecScale(u, c2.x), vecScale(v, c2.y)));
                  const centerGap = (fB.planeD - vecDot(fB.worldNormal, pACenter)) / dot;

                  if (centerGap >= -0.02 && centerGap <= TOUCH_DIST_TOL && minGap >= -0.03 && maxGap <= 0.06) {
                    contacts.push({
                      idxA: i,
                      idxB: j,
                      faceA: fA,
                      faceB: fB,
                      area,
                      gap: Math.max(0, centerGap),
                      polygon3D,
                      centroid: pACenter,
                    });
                  } else if (
                    centerGap > NARROW_GAP_MIN &&
                    centerGap < NARROW_GAP_MAX &&
                    minGap > 0.015 &&
                    maxGap < 0.38 &&
                    area >= NARROW_GAP_MIN_AREA
                  ) {
                    const pBCenter = vecAdd(pACenter, vecScale(fA.worldNormal, centerGap));
                    narrowGaps.push({
                      idxA: i,
                      idxB: j,
                      faceA: fA,
                      faceB: fB,
                      area,
                      gap: centerGap,
                      polygon3D,
                      segA: pACenter,
                      segB: pBCenter,
                    });
                  }
                }
              }
            }
          }

          // Independently test candidate wedge gaps across full 5°–35° range
          // (including 5°–9.9° where -dot overlaps PARALLEL_OPPOSING_DOT)
          if (dot <= -cosMaxWedge && dot >= -cosMinWedge) {
            testWedgeDirection(A, fA, B, fB, dot);
            testWedgeDirection(B, fB, A, fA, dot);
          }
        }
      }
    }
  }

  return { contacts, narrowGaps, wedgeGaps };
}

// ---------------------------------------------------------------------------
// Step 3: Cavity OBB Extraction (for A4a, A4b, A7c)
// ---------------------------------------------------------------------------

function extractCavityOBBs(worldInstances: readonly WorldInstance[]): CavityOBB[] {
  const cavities: CavityOBB[] = [];

  for (const wi of worldInstances) {
    // Group joinery faces by (kind, lineNumber)
    const groups = new Map<string, { kind: 'dado' | 'groove' | 'cutout'; lineNumber: number; cutMeta: CutMeta; faces: WorldFace[] }>();
    for (const wf of wi.worldFaces) {
      const meta = wf.face.cutMeta;
      if (!meta) continue;
      if (meta.kind !== 'dado' && meta.kind !== 'groove' && meta.kind !== 'cutout') continue;
      const key = `${meta.kind}:${meta.lineNumber}`;
      let g = groups.get(key);
      if (!g) {
        g = { kind: meta.kind, lineNumber: meta.lineNumber, cutMeta: meta, faces: [] };
        groups.set(key, g);
      }
      g.faces.push(wf);
    }

    if (groups.size === 0) continue;
    const localBbox = computeBoundingBox(wi.part.faces);

    for (const g of groups.values()) {
      const rollDeg = g.cutMeta.rollDeg ?? 0;
      const miterDeg = g.cutMeta.miterDeg ?? 0;

      // Local orthonormal basis: u=channel length, w=channel width, d=cut mouth depth
      let uLocal: Vec3;
      let wLocal: Vec3;
      const dLocal = vecNormalize(rotateVecAroundX(vec3(0, 1, 0), -rollDeg));

      if (g.kind === 'dado') {
        const rad = miterDeg * DEG_TO_RAD;
        const wSaw = vec3(Math.cos(rad), 0, -Math.sin(rad));
        const uSaw = vec3(Math.sin(rad), 0, Math.cos(rad));
        wLocal = vecNormalize(rotateVecAroundX(wSaw, -rollDeg));
        uLocal = vecNormalize(rotateVecAroundX(uSaw, -rollDeg));
      } else {
        // groove or cutout
        uLocal = vec3(1, 0, 0);
        wLocal = vecNormalize(rotateVecAroundX(vec3(0, 0, 1), -rollDeg));
      }

      // Compute local extents of cavity faces along (uLocal, wLocal, dLocal)
      let uMin = Infinity;
      let uMax = -Infinity;
      let wMin = Infinity;
      let wMax = -Infinity;
      let dMin = Infinity;
      let dMax = -Infinity;

      let hasPosU = false;
      let hasNegU = false;
      let hasPosW = false;
      let hasNegW = false;

      for (const wf of g.faces) {
        const ln = wf.face.normal;
        const nu = vecDot(ln, uLocal);
        const nw = vecDot(ln, wLocal);
        if (nu > 0.7) hasPosU = true;
        if (nu < -0.7) hasNegU = true;
        if (nw > 0.7) hasPosW = true;
        if (nw < -0.7) hasNegW = true;

        for (const v of wf.face.vertices) {
          const pu = vecDot(v, uLocal);
          const pw = vecDot(v, wLocal);
          const pd = vecDot(v, dLocal);
          if (pu < uMin) uMin = pu;
          if (pu > uMax) uMax = pu;
          if (pw < wMin) wMin = pw;
          if (pw > wMax) wMax = pw;
          if (pd < dMin) dMin = pd;
          if (pd > dMax) dMax = pd;
        }
      }

      const channelLength = uMax - uMin;
      const channelWidth = wMax - wMin;
      const channelDepth = dMax - dMin;
      if (channelLength <= 0.02 || channelWidth <= 0.02 || channelDepth <= 0.02) {
        continue;
      }

      // Check if an interior enclosed cutout (walls on all 4 sides and strictly inside board perimeter)
      let partUMin = Infinity;
      let partUMax = -Infinity;
      let partWMin = Infinity;
      let partWMax = -Infinity;
      for (const x of [localBbox.min.x, localBbox.max.x]) {
        for (const y of [localBbox.min.y, localBbox.max.y]) {
          for (const z of [localBbox.min.z, localBbox.max.z]) {
            const p = vec3(x, y, z);
            const pu = vecDot(p, uLocal);
            const pw = vecDot(p, wLocal);
            if (pu < partUMin) partUMin = pu;
            if (pu > partUMax) partUMax = pu;
            if (pw < partWMin) partWMin = pw;
            if (pw > partWMax) partWMax = pw;
          }
        }
      }

      const isEnclosedInterior =
        g.kind === 'cutout' &&
        hasPosU &&
        hasNegU &&
        hasPosW &&
        hasNegW &&
        uMin > partUMin + 0.05 &&
        uMax < partUMax - 0.05 &&
        wMin > partWMin + 0.05 &&
        wMax < partWMax - 0.05;

      // Build 8 corners in local space and transform to world space
      const localCorner = (uVal: number, wVal: number, dVal: number): Vec3 =>
        vecAdd(vecAdd(vecScale(uLocal, uVal), vecScale(wLocal, wVal)), vecScale(dLocal, dVal));

      const c000 = transformPoint(localCorner(uMin, wMin, dMin), wi.q, wi.pos);
      const c100 = transformPoint(localCorner(uMax, wMin, dMin), wi.q, wi.pos);
      const c110 = transformPoint(localCorner(uMax, wMax, dMin), wi.q, wi.pos);
      const c010 = transformPoint(localCorner(uMin, wMax, dMin), wi.q, wi.pos);
      const c001 = transformPoint(localCorner(uMin, wMin, dMax), wi.q, wi.pos);
      const c101 = transformPoint(localCorner(uMax, wMin, dMax), wi.q, wi.pos);
      const c111 = transformPoint(localCorner(uMax, wMax, dMax), wi.q, wi.pos);
      const c011 = transformPoint(localCorner(uMin, wMax, dMax), wi.q, wi.pos);

      const corners = [c000, c100, c110, c010, c001, c101, c111, c011];
      const aabb = computePointsAABB(corners);

      const uWorld = vecNormalize(rotateVecByQuat(uLocal, wi.q));
      const wWorld = vecNormalize(rotateVecByQuat(wLocal, wi.q));
      const dWorld = vecNormalize(rotateVecByQuat(dLocal, wi.q));

      const uWMin = vecDot(c000, uWorld);
      const uWMax = vecDot(c100, uWorld);
      const wWMin = vecDot(c000, wWorld);
      const wWMax = vecDot(c010, wWorld);
      const dWMin = vecDot(c000, dWorld);
      const dWMax = vecDot(c001, dWorld);

      const halfSpaces: WorldHalfSpace[] = [
        { normal: uWorld, offset: Math.max(uWMin, uWMax) },
        { normal: vecNeg(uWorld), offset: -Math.min(uWMin, uWMax) },
        { normal: wWorld, offset: Math.max(wWMin, wWMax) },
        { normal: vecNeg(wWorld), offset: -Math.min(wWMin, wWMax) },
        { normal: dWorld, offset: Math.max(dWMin, dWMax) },
        { normal: vecNeg(dWorld), offset: -Math.min(dWMin, dWMax) },
      ];

      const cavityFaces: Vec3[][] = [
        [c000, c100, c110, c010], // dMin
        [c001, c011, c111, c101], // dMax
        [c000, c001, c101, c100], // wMin
        [c010, c110, c111, c011], // wMax
        [c000, c010, c011, c001], // uMin
        [c100, c101, c111, c110], // uMax
      ];

      const worldCenter = vecScale(vecAdd(c000, c111), 0.5);

      cavities.push({
        ownerIdx: wi.idx,
        kind: g.kind,
        lineNumber: g.lineNumber,
        cutMeta: g.cutMeta,
        uWorld,
        wWorld,
        dWorld,
        uMin: Math.min(uWMin, uWMax),
        uMax: Math.max(uWMin, uWMax),
        wMin: Math.min(wWMin, wWMax),
        wMax: Math.max(wWMin, wWMax),
        dMin: Math.min(dWMin, dWMax),
        dMax: Math.max(dWMin, dWMax),
        channelLength,
        channelWidth,
        channelDepth,
        isEnclosedInterior,
        aabb,
        halfSpaces,
        cavityFaces,
        worldYMin: aabb.minY,
        worldYMax: aabb.maxY,
        worldCenter,
      });
    }
  }

  return cavities;
}

// ---------------------------------------------------------------------------
// Step 4: 2D Convex Hull (Andrew's Monotone Chain) & Signed Distance Outside
// ---------------------------------------------------------------------------

function computeConvexHull2D(points: readonly Vec2[]): Vec2[] {
  if (points.length <= 1) return points.slice();
  // Snap coordinates to 1e-6" to prevent 1e-15 quaternion rotation jitter
  // from misordering collinear vertical/horizontal edge vertices
  const snap = (v: number) => Math.round(v * 1e6) / 1e6;
  const snapped = points.map((p) => ({ x: snap(p.x), y: snap(p.y) }));
  const sorted = snapped.sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));

  // Deduplicate near-identical points
  const unique: Vec2[] = [];
  for (const p of sorted) {
    if (
      unique.length === 0 ||
      Math.hypot(p.x - unique[unique.length - 1].x, p.y - unique[unique.length - 1].y) > 1e-5
    ) {
      unique.push(p);
    }
  }
  if (unique.length <= 2) return unique;

  const cross = (o: Vec2, a: Vec2, b: Vec2) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Vec2[] = [];
  for (const p of unique) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-9) {
      lower.pop();
    }
    lower.push(p);
  }

  const upper: Vec2[] = [];
  for (let i = unique.length - 1; i >= 0; i--) {
    const p = unique[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-9) {
      upper.pop();
    }
    upper.push(p);
  }

  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/**
 * Signed distance of 2D point `p` outside a CCW convex polygon `hull`.
 * Returns `<= 0` when inside or on boundary, `> 0` when outside,
 * along with the closest boundary point for highlight visualization.
 */
function signedDistanceOutsideHull2D(
  p: Vec2,
  hull: readonly Vec2[],
): { dist: number; closestOnHull: Vec2 } {
  const n = hull.length;
  if (n === 0) return { dist: 0, closestOnHull: p };
  if (n === 1) {
    return { dist: Math.hypot(p.x - hull[0].x, p.y - hull[0].y), closestOnHull: hull[0] };
  }
  if (n === 2) {
    const a = hull[0];
    const b = hull[1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 1e-12 ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1) : 0;
    const closest = { x: a.x + t * dx, y: a.y + t * dy };
    return { dist: Math.hypot(p.x - closest.x, p.y - closest.y), closestOnHull: closest };
  }

  // Check if strictly inside all CCW half-planes
  let maxHalfPlaneDist = -Infinity;
  for (let i = 0; i < n; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % n];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len = Math.hypot(ex, ey);
    if (len <= 1e-9) continue;
    // Right-hand outward normal of CCW edge
    const nx = ey / len;
    const ny = -ex / len;
    const d = (p.x - a.x) * nx + (p.y - a.y) * ny;
    if (d > maxHalfPlaneDist) maxHalfPlaneDist = d;
  }

  if (maxHalfPlaneDist <= 0) {
    return { dist: maxHalfPlaneDist, closestOnHull: p };
  }

  // Outside: exact Euclidean distance to nearest edge segment
  let bestDistSq = Infinity;
  let bestPt = hull[0];
  for (let i = 0; i < n; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 1e-12 ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1) : 0;
    const cx = a.x + t * dx;
    const cy = a.y + t * dy;
    const dSq = (p.x - cx) * (p.x - cx) + (p.y - cy) * (p.y - cy);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestPt = { x: cx, y: cy };
    }
  }
  return { dist: Math.sqrt(bestDistSq), closestOnHull: bestPt };
}

// ---------------------------------------------------------------------------
// Interval Helpers (for A7a / A7c / B3)
// ---------------------------------------------------------------------------

interface Interval1D {
  min: number;
  max: number;
}

function mergeIntervals(intervals: readonly Interval1D[], tol = 0.05): Interval1D[] {
  if (intervals.length === 0) return [];
  const sorted = intervals.slice().sort((a, b) => a.min - b.min);
  const merged: Interval1D[] = [{ min: sorted[0].min, max: sorted[0].max }];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const last = merged[merged.length - 1];
    if (cur.min <= last.max + tol) {
      if (cur.max > last.max) last.max = cur.max;
    } else {
      merged.push({ min: cur.min, max: cur.max });
    }
  }
  return merged;
}

function projectInstanceExtents(wi: WorldInstance, axis: Vec3): Interval1D {
  let min = Infinity;
  let max = -Infinity;
  for (const wf of wi.worldFaces) {
    for (const v of wf.worldVertices) {
      const p = vecDot(v, axis);
      if (p < min) min = p;
      if (p > max) max = p;
    }
  }
  return { min, max };
}

function projectPointsExtents(pts: readonly Vec3[], axis: Vec3): Interval1D {
  let min = Infinity;
  let max = -Infinity;
  for (const v of pts) {
    const p = vecDot(v, axis);
    if (p < min) min = p;
    if (p > max) max = p;
  }
  return { min, max };
}

function faceMinWidthInPlane(wf: WorldFace, wi: WorldInstance): number {
  // Compute minimum extent across face's 2D bounding axes aligned with local axes orthogonal to face normal
  const n = wf.worldNormal;
  const candidateAxes = [wi.worldAxes.x, wi.worldAxes.y, wi.worldAxes.z].filter(
    (ax) => Math.abs(vecDot(ax, n)) < 0.8,
  );
  if (candidateAxes.length >= 2) {
    let minSpan = Infinity;
    for (const ax of candidateAxes) {
      // Project axis onto face plane
      const proj = vecSub(ax, vecScale(n, vecDot(ax, n)));
      const len = vecLength(proj);
      if (len < 0.2) continue;
      const u = vecScale(proj, 1 / len);
      const ext = projectPointsExtents(wf.worldVertices, u);
      const span = ext.max - ext.min;
      if (span < minSpan) minSpan = span;
    }
    if (Number.isFinite(minSpan)) return minSpan;
  }
  const { u, v } = buildRightHandedPlaneBasis(n);
  const extU = projectPointsExtents(wf.worldVertices, u);
  const extV = projectPointsExtents(wf.worldVertices, v);
  return Math.min(extU.max - extU.min, extV.max - extV.min);
}

// ---------------------------------------------------------------------------
// Main Diagnostics Entry Point
// ---------------------------------------------------------------------------

export function analyzeAssemblyHealth(
  parts: ReadonlyMap<string, ConvexPart>,
  instances: readonly PartInstance[],
  existingInterferences?: readonly InterferenceVolume[],
): AssemblyHealthReport {
  const issues: AssemblyHealthIssue[] = [];
  let issueCounter = 0;

  const pushIssue = (
    code: string,
    severity: AssemblyHealthSeverity,
    category: AssemblyHealthCategory,
    title: string,
    message: string,
    suggestion: string,
    instanceIds: string[],
    highlight?: AssemblyHealthHighlight,
  ) => {
    issueCounter += 1;
    issues.push({
      id: `${code}:${issueCounter}:${instanceIds.join(',')}`,
      code,
      severity,
      category,
      title,
      message,
      suggestion,
      instanceIds,
      ...(highlight ? { highlight } : {}),
    });
  };

  if (instances.length === 0) {
    return { issues, errorCount: 0, warningCount: 0, infoCount: 0 };
  }

  const worldInstances = buildWorldInstances(parts, instances);
  if (worldInstances.length === 0) {
    return { issues, errorCount: 0, warningCount: 0, infoCount: 0 };
  }

  const instById = new Map<string, WorldInstance>();
  let assemblyMinY = Infinity;

  for (const wi of worldInstances) {
    instById.set(wi.instance.id, wi);
    if (wi.aabb.minY < assemblyMinY) assemblyMinY = wi.aabb.minY;
  }

  // -------------------------------------------------------------------------
  // A1: 3D Solid Interference ('error')
  // -------------------------------------------------------------------------
  const interferences =
    existingInterferences ?? computeAssemblyInterferences(parts, instances);
  const interferingPairs = new Set<string>();

  for (const iv of interferences) {
    const wiA = instById.get(iv.instanceIdA);
    const wiB = instById.get(iv.instanceIdB);
    if (wiA && wiB) {
      interferingPairs.add(pairKey(wiA.idx, wiB.idx));
    }
    const labelA = wiA?.instance.label ?? iv.instanceIdA;
    const labelB = wiB?.instance.label ?? iv.instanceIdB;
    pushIssue(
      'interference',
      'error',
      'interference',
      'Solid Interference',
      `${labelA} and ${labelB} overlap by ${fmtVol(iv.volume)}.`,
      'Reposition or trim one part, or cut matching joinery so the two solids no longer occupy the same space.',
      [iv.instanceIdA, iv.instanceIdB],
    );
  }

  // -------------------------------------------------------------------------
  // Shared Geometry Extraction (Contacts, Narrow Gaps, Wedge Gaps, Cavities)
  // -------------------------------------------------------------------------
  const { contacts, narrowGaps, wedgeGaps } = extractPairGeometry(worldInstances);
  const cavities = extractCavityOBBs(worldInstances);

  // Index contacts by instance and by pair
  const contactsByInst: ContactPatch[][] = worldInstances.map(() => []);
  const contactsByPair = new Map<string, ContactPatch[]>();
  const adjacency: Set<number>[] = worldInstances.map(() => new Set<number>());

  for (const cp of contacts) {
    contactsByInst[cp.idxA].push(cp);
    contactsByInst[cp.idxB].push(cp);
    const key = pairKey(cp.idxA, cp.idxB);
    let list = contactsByPair.get(key);
    if (!list) {
      list = [];
      contactsByPair.set(key, list);
    }
    list.push(cp);
    adjacency[cp.idxA].add(cp.idxB);
    adjacency[cp.idxB].add(cp.idxA);
  }

  // Also connect interfering pairs and edge/vertex-touching pairs (dist <= 0.05")
  for (const iv of interferences) {
    const wiA = instById.get(iv.instanceIdA);
    const wiB = instById.get(iv.instanceIdB);
    if (wiA && wiB) {
      adjacency[wiA.idx].add(wiB.idx);
      adjacency[wiB.idx].add(wiA.idx);
    }
  }
  for (let i = 0; i < worldInstances.length; i++) {
    for (let j = i + 1; j < worldInstances.length; j++) {
      if (adjacency[i].has(j)) continue;
      if (instancesTouchWithin(worldInstances[i], worldInstances[j], TOUCH_DIST_TOL)) {
        adjacency[i].add(j);
        adjacency[j].add(i);
      }
    }
  }

  // -------------------------------------------------------------------------
  // A2: Floating / Disconnected Parts ('warning')
  // -------------------------------------------------------------------------
  const floatingInstIndices = new Set<number>();

  if (worldInstances.length > 1) {
    const visited = new Uint8Array(worldInstances.length);
    const components: number[][] = [];
    for (let i = 0; i < worldInstances.length; i++) {
      if (visited[i]) continue;
      const comp: number[] = [];
      const queue = [i];
      visited[i] = 1;
      while (queue.length > 0) {
        const cur = queue.shift()!;
        comp.push(cur);
        for (const nxt of adjacency[cur]) {
          if (!visited[nxt]) {
            visited[nxt] = 1;
            queue.push(nxt);
          }
        }
      }
      components.push(comp);
    }

    const hasFloorComponent = components.some((comp) =>
      comp.some((idx) => worldInstances[idx].aabb.minY <= assemblyMinY + TOUCH_DIST_TOL),
    );

    if (components.length > 1 && hasFloorComponent) {
      for (const comp of components) {
        let compMinY = Infinity;
        let compMinX = Infinity;
        let compMaxX = -Infinity;
        let compMinZ = Infinity;
        let compMaxZ = -Infinity;
        for (const idx of comp) {
          const bb = worldInstances[idx].aabb;
          if (bb.minY < compMinY) compMinY = bb.minY;
          if (bb.minX < compMinX) compMinX = bb.minX;
          if (bb.maxX > compMaxX) compMaxX = bb.maxX;
          if (bb.minZ < compMinZ) compMinZ = bb.minZ;
          if (bb.maxZ > compMaxZ) compMaxZ = bb.maxZ;
        }
        const hoverGap = compMinY - assemblyMinY;
        if (hoverGap > TOUCH_DIST_TOL) {
          for (const idx of comp) floatingInstIndices.add(idx);
          const ids = comp.map((idx) => worldInstances[idx].instance.id);
          const labels = comp.map((idx) => worldInstances[idx].instance.label);
          const cx = (compMinX + compMaxX) * 0.5;
          const cz = (compMinZ + compMaxZ) * 0.5;
          const desc =
            labels.length === 1
              ? `${labels[0]} is disconnected and hovering ${fmtIn(hoverGap)} above the floor.`
              : `${labels.length} parts (${labels.slice(0, 3).join(', ')}${labels.length > 3 ? '…' : ''}) form a disconnected floating sub-assembly ${fmtIn(hoverGap)} above the floor.`;
          pushIssue(
            'floating-part',
            'warning',
            'stability',
            'Floating Part',
            desc,
            'Mate or move the floating part(s) so they connect solidly to the main assembly or rest on the floor.',
            ids,
            {
              segment: [vec3(cx, compMinY, cz), vec3(cx, assemblyMinY, cz)],
            },
          );
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // A3a: Angled Wedge Gap ('warning')
  // -------------------------------------------------------------------------
  const bestWedgeByPair = new Map<string, WedgeGapCandidate>();
  for (const wg of wedgeGaps) {
    const key = pairKey(wg.endIdx, wg.targetIdx);
    if (interferingPairs.has(key)) continue;
    const prev = bestWedgeByPair.get(key);
    if (!prev || wg.dMax > prev.dMax) {
      bestWedgeByPair.set(key, wg);
    }
  }

  for (const wg of bestWedgeByPair.values()) {
    const endInst = worldInstances[wg.endIdx];
    const targetInst = worldInstances[wg.targetIdx];
    pushIssue(
      'wedge-gap',
      'warning',
      'geometry',
      'Angled Wedge Gap',
      `${endInst.instance.label} meets ${targetInst.instance.label} at a ${fmtDeg(wg.angleDeg)} angle, leaving a ${fmtIn(wg.dMax)} wedge gap.`,
      `Add a matching ${fmtDeg(wg.angleDeg)} bevel or miter cut to ${endInst.instance.label} so the end grain seats flush.`,
      [endInst.instance.id, targetInst.instance.id],
      {
        segment: [wg.segTarget, wg.segEnd],
      },
    );
  }

  // -------------------------------------------------------------------------
  // A3b: Parallel Narrow Gap ('warning')
  // -------------------------------------------------------------------------
  // Helper: check if gap (A, B) belongs to a uniform >= 3 coplanar slat/picket array
  const isUniformSlatArrayGap = (cand: NarrowGapCandidate): boolean => {
    const A = worldInstances[cand.idxA];
    const B = worldInstances[cand.idxB];
    const dimA = A.part.dimensions;
    const dimB = B.part.dimensions;
    if (
      Math.abs(dimA.length - dimB.length) > 0.15 ||
      Math.abs(dimA.thickness - dimB.thickness) > 0.1 ||
      Math.abs(dimA.width - dimB.width) > 0.15
    ) {
      return false;
    }
    // Check parallel orientation (all 3 axes aligned/anti-aligned)
    if (
      Math.abs(vecDot(A.worldAxes.x, B.worldAxes.x)) < 0.985 ||
      Math.abs(vecDot(A.worldAxes.y, B.worldAxes.y)) < 0.985 ||
      Math.abs(vecDot(A.worldAxes.z, B.worldAxes.z)) < 0.985
    ) {
      return false;
    }

    const dir = cand.faceA.worldNormal;
    const centerA = vec3(
      (A.aabb.minX + A.aabb.maxX) * 0.5,
      (A.aabb.minY + A.aabb.maxY) * 0.5,
      (A.aabb.minZ + A.aabb.maxZ) * 0.5,
    );

    const peers: Array<{ idx: number; minP: number; maxP: number }> = [];
    for (const W of worldInstances) {
      const dimW = W.part.dimensions;
      if (
        Math.abs(dimA.length - dimW.length) > 0.15 ||
        Math.abs(dimA.thickness - dimW.thickness) > 0.1 ||
        Math.abs(dimA.width - dimW.width) > 0.15
      ) {
        continue;
      }
      if (
        Math.abs(vecDot(A.worldAxes.x, W.worldAxes.x)) < 0.985 ||
        Math.abs(vecDot(A.worldAxes.y, W.worldAxes.y)) < 0.985 ||
        Math.abs(vecDot(A.worldAxes.z, W.worldAxes.z)) < 0.985
      ) {
        continue;
      }
      const centerW = vec3(
        (W.aabb.minX + W.aabb.maxX) * 0.5,
        (W.aabb.minY + W.aabb.maxY) * 0.5,
        (W.aabb.minZ + W.aabb.maxZ) * 0.5,
      );
      const diff = vecSub(centerW, centerA);
      const along = vecDot(diff, dir);
      const perp = vecSub(diff, vecScale(dir, along));
      if (vecLength(perp) > 0.25) continue;

      const ext = projectInstanceExtents(W, dir);
      peers.push({ idx: W.idx, minP: ext.min, maxP: ext.max });
    }

    if (peers.length < 3) return false;
    peers.sort((p, q) => p.minP - q.minP);

    const gaps: number[] = [];
    let containsPair = false;
    for (let k = 0; k < peers.length - 1; k++) {
      const g = peers[k + 1].minP - peers[k].maxP;
      if (g <= 0.015 || g > 1.5) return false;
      gaps.push(g);
      if (
        (peers[k].idx === cand.idxA && peers[k + 1].idx === cand.idxB) ||
        (peers[k].idx === cand.idxB && peers[k + 1].idx === cand.idxA)
      ) {
        containsPair = true;
      }
    }
    if (!containsPair || gaps.length < 2) return false;
    const minG = Math.min(...gaps);
    const maxG = Math.max(...gaps);
    return maxG - minG <= 0.125;
  };

  // Helper: check if gap is bridged flush by a spacer part C occupying the space between segA and segB
  const isBridgedBySpacer = (cand: NarrowGapCandidate): boolean => {
    const dir = cand.faceA.worldNormal;
    const pStart = vecAdd(cand.segA, vecScale(dir, 0.005));
    const pEnd = vecSub(cand.segB, vecScale(dir, 0.005));
    const segAABB = computePointsAABB([cand.segA, cand.segB]);

    for (const C of worldInstances) {
      if (C.idx === cand.idxA || C.idx === cand.idxB) continue;
      if (!aabbsWithinMargin(C.aabb, segAABB, 0.02)) continue;
      for (const cell of C.worldCells) {
        if (segmentIntersectsCell(pStart, pEnd, cell)) {
          return true;
        }
      }
    }
    return false;
  };

  const bestNarrowGapByPair = new Map<string, NarrowGapCandidate>();
  for (const ng of narrowGaps) {
    const key = pairKey(ng.idxA, ng.idxB);
    if (interferingPairs.has(key)) continue;
    if (bestWedgeByPair.has(key)) continue;
    // Skip if A and B already touch solidly elsewhere (e.g., stepped lap or recessed rabbet lip)
    if (contactsByPair.has(key)) continue;
    if (isUniformSlatArrayGap(ng)) continue;
    if (isBridgedBySpacer(ng)) continue;

    const prev = bestNarrowGapByPair.get(key);
    if (!prev || ng.area > prev.area) {
      bestNarrowGapByPair.set(key, ng);
    }
  }

  for (const ng of bestNarrowGapByPair.values()) {
    const A = worldInstances[ng.idxA];
    const B = worldInstances[ng.idxB];
    pushIssue(
      'narrow-gap',
      'warning',
      'geometry',
      'Unintended Narrow Gap',
      `${A.instance.label} and ${B.instance.label} have a ${fmtIn(ng.gap)} parallel gap across ${ng.area.toFixed(1)} in².`,
      'Use Mate or adjust part length/position so the two faces seat flush, or insert a spacer if intentional.',
      [A.instance.id, B.instance.id],
      {
        polygon: ng.polygon3D,
        segment: [ng.segA, ng.segB],
      },
    );
  }

  // -------------------------------------------------------------------------
  // A4a & A4b: Blocked & Unused Joinery Channels ('warning' / 'info')
  // -------------------------------------------------------------------------
  interface CavityOccupancy {
    cavity: CavityOBB;
    seatedIdxs: number[];
    blockingIdxs: number[];
  }

  const cavityOccupancies: CavityOccupancy[] = [];
  // Track which parts are seated in at least one cavity of each owner
  const seatedInOwnerCavities = new Map<string, Set<number>>(); // `${ownerIdx}:${partIdx}` -> set of cavity indices

  for (let cIdx = 0; cIdx < cavities.length; cIdx++) {
    const cav = cavities[cIdx];
    const seatedIdxs: number[] = [];
    const blockingIdxs: number[] = [];

    for (const B of worldInstances) {
      if (B.idx === cav.ownerIdx) continue;
      if (!aabbsWithinMargin(B.aabb, cav.aabb, 0.001)) continue;

      let intersectVol = 0;
      let intUMin = Infinity;
      let intUMax = -Infinity;

      for (const cellB of B.worldCells) {
        if (!aabbsWithinMargin(cellB.aabb, cav.aabb, 0.001)) continue;
        const hit = clipWorldCellAgainstHalfSpaces(cellB.cell, cav.halfSpaces);
        if (hit && hit.volume > 1e-6) {
          intersectVol += hit.volume;
          for (const f of hit.cell.faces) {
            for (const v of f.vertices) {
              const pu = vecDot(v, cav.uWorld);
              if (pu < intUMin) intUMin = pu;
              if (pu > intUMax) intUMax = pu;
            }
          }
        }
      }

      if (intersectVol <= CAVITY_INTERSECT_VOL_MIN) continue;

      const extW = projectInstanceExtents(B, cav.wWorld);
      const spanW = extW.max - extW.min;
      const overlapU = Number.isFinite(intUMin) ? Math.max(0, intUMax - intUMin) : 0;

      if (
        (cav.kind === 'groove' || cav.kind === 'dado') &&
        spanW > cav.channelWidth + CAVITY_BLOCK_WIDTH_MARGIN &&
        overlapU < 0.5 * cav.channelLength
      ) {
        blockingIdxs.push(B.idx);
      } else {
        seatedIdxs.push(B.idx);
        const sk = `${cav.ownerIdx}:${B.idx}`;
        let set = seatedInOwnerCavities.get(sk);
        if (!set) {
          set = new Set<number>();
          seatedInOwnerCavities.set(sk, set);
        }
        set.add(cIdx);
      }
    }

    cavityOccupancies.push({ cavity: cav, seatedIdxs, blockingIdxs });
  }

  for (let cIdx = 0; cIdx < cavityOccupancies.length; cIdx++) {
    const { cavity, seatedIdxs, blockingIdxs } = cavityOccupancies[cIdx];
    const owner = worldInstances[cavity.ownerIdx];

    // Filter out intentional crossing-joinery (e.g. a back panel seated in a rear groove
    // passing the rear end of a dado that already has its own seated shelf)
    const trueBlockers = blockingIdxs.filter((bIdx) => {
      if (seatedIdxs.length > 0) {
        const otherSeated = seatedInOwnerCavities.get(`${cavity.ownerIdx}:${bIdx}`);
        if (otherSeated && otherSeated.size > 0) {
          return false;
        }
      }
      return true;
    });

    if (trueBlockers.length > 0 && (cavity.kind === 'groove' || cavity.kind === 'dado')) {
      const blockerLabels = trueBlockers.map((idx) => worldInstances[idx].instance.label);
      const blockerIds = trueBlockers.map((idx) => worldInstances[idx].instance.id);
      pushIssue(
        'blocked-joinery',
        'warning',
        'joinery',
        'Blocked Joinery Channel',
        `${blockerLabels.join(', ')} crosses across the ${fmtIn(cavity.channelWidth)} ${cavity.kind} on ${owner.instance.label}, blocking the channel.`,
        `Rip or shorten ${blockerLabels[0]} so it stops clear of the ${cavity.kind}, or adjust the ${cavity.kind} offset.`,
        [owner.instance.id, ...blockerIds],
        {
          cavityFaces: cavity.cavityFaces,
        },
      );
    }

    // A4b: Unused groove or enclosed interior cutout
    if (
      seatedIdxs.length === 0 &&
      (cavity.kind === 'groove' || (cavity.kind === 'cutout' && cavity.isEnclosedInterior))
    ) {
      const featureName = cavity.kind === 'groove' ? 'groove' : 'interior cutout';
      pushIssue(
        'unused-joinery',
        'info',
        'joinery',
        'Unused Joinery Cavity',
        `The ${fmtIn(cavity.channelWidth)} ${featureName} on ${owner.instance.label} has no seated mating part in the assembly.`,
        `Seat a mating panel or tenon into the ${featureName}, or remove the unused cut from the Cut Editor script.`,
        [owner.instance.id],
        {
          cavityFaces: cavity.cavityFaces,
        },
      );
    }
  }

  // -------------------------------------------------------------------------
  // A5a & A5b: Floor Support Convex Hull, Exact CoM Tip-Over & Compact Overhang
  // -------------------------------------------------------------------------
  const floorPts2D: Vec2[] = [];
  for (const wi of worldInstances) {
    if (floatingInstIndices.has(wi.idx)) continue;
    if (wi.aabb.minY > assemblyMinY + FLOOR_CONTACT_TOL) continue;
    for (const wf of wi.worldFaces) {
      for (const v of wf.worldVertices) {
        if (v.y <= assemblyMinY + FLOOR_CONTACT_TOL) {
          floorPts2D.push({ x: v.x, y: v.z });
        }
      }
    }
  }

  const floorHull2D = computeConvexHull2D(floorPts2D);
  const floorHull3D: Vec3[] = floorHull2D.map((p) => vec3(p.x, assemblyMinY + 0.02, p.y));

  // Compute exact CoM over grounded (non-floating) components only
  let groundedVolume = 0;
  let comX = 0;
  let comY = 0;
  let comZ = 0;
  let groundedMaxY = assemblyMinY;
  const groundedInstIds: string[] = [];
  for (const wi of worldInstances) {
    if (floatingInstIndices.has(wi.idx)) continue;
    groundedInstIds.push(wi.instance.id);
    if (wi.aabb.maxY > groundedMaxY) groundedMaxY = wi.aabb.maxY;
    if (wi.volume > 0) {
      groundedVolume += wi.volume;
      comX += wi.volume * wi.com.x;
      comY += wi.volume * wi.com.y;
      comZ += wi.volume * wi.com.z;
    }
  }
  if (groundedVolume > 1e-9) {
    comX /= groundedVolume;
    comY /= groundedVolume;
    comZ /= groundedVolume;
  }
  const groundedH = groundedMaxY - assemblyMinY;

  if (floorHull2D.length >= 1 && groundedH > 1.0 && groundedVolume > 1e-9) {
    // A5a: Static Tip-Over (CoM outside floor support convex hull)
    const com2D: Vec2 = { x: comX, y: comZ };
    const { dist: comOutsideDist } = signedDistanceOutsideHull2D(com2D, floorHull2D);
    if (comOutsideDist > 0.05) {
      pushIssue(
        'tip-over-com',
        'warning',
        'stability',
        'Static Tip-Over Risk',
        `Center of mass falls ${fmtIn(comOutsideDist)} outside the floor support footprint — the assembly will tip under its own weight.`,
        'Widen the base stance, splay the legs outward, or shift heavy overhanging members back over the footprint.',
        groundedInstIds,
        {
          polygon: floorHull3D.length >= 3 ? floorHull3D : undefined,
          segment: [vec3(comX, comY, comZ), vec3(comX, assemblyMinY, comZ)],
        },
      );
    }

    // A5b: Compact Overhang (and excessive table overhang)
    if (groundedInstIds.length >= 2 && groundedH >= 4.0 && floorHull2D.length >= 3) {
      let hullMinX = Infinity;
      let hullMaxX = -Infinity;
      let hullMinZ = Infinity;
      let hullMaxZ = -Infinity;
      for (const p of floorHull2D) {
        if (p.x < hullMinX) hullMinX = p.x;
        if (p.x > hullMaxX) hullMaxX = p.x;
        if (p.y < hullMinZ) hullMinZ = p.y;
        if (p.y > hullMaxZ) hullMaxZ = p.y;
      }
      const baseSpan = Math.max(hullMaxX - hullMinX, hullMaxZ - hullMinZ);
      const isCompact = groundedH <= 24.0 && baseSpan <= 24.0;
      const overhangLimit = isCompact ? 0.25 : Math.max(6.0, 0.25 * baseSpan);

      let totalTopArea = 0;
      let maxOverhang = 0;
      let worstTopPt: Vec3 | null = null;
      let worstHullPt: Vec3 | null = null;
      const offendingTopIds = new Set<string>();

      for (const wi of worldInstances) {
        if (floatingInstIndices.has(wi.idx)) continue;
        for (const wf of wi.worldFaces) {
          if (wf.worldNormal.y <= 0.9) continue;
          if (wf.worldCentroid.y < assemblyMinY + 0.65 * groundedH) continue;
          totalTopArea += wf.area;

          for (const v of wf.worldVertices) {
            const { dist, closestOnHull } = signedDistanceOutsideHull2D({ x: v.x, y: v.z }, floorHull2D);
            if (dist > overhangLimit) {
              offendingTopIds.add(wi.instance.id);
              if (dist > maxOverhang) {
                maxOverhang = dist;
                worstTopPt = v;
                worstHullPt = vec3(closestOnHull.x, v.y, closestOnHull.y);
              }
            }
          }
        }
      }

      if (totalTopArea >= 24.0 && maxOverhang > overhangLimit && worstTopPt && worstHullPt) {
        pushIssue(
          'compact-overhang',
          'warning',
          'stability',
          isCompact ? 'Compact Top Overhang Tip Hazard' : 'Excessive Top Overhang',
          isCompact
            ? `Top surface overhangs the base footprint by ${fmtIn(maxOverhang)} on a compact (${fmtIn(groundedH)} tall) assembly — stepping or pressing near the edge can tip it.`
            : `Top surface overhangs the base footprint by ${fmtIn(maxOverhang)} (exceeding ${fmtIn(overhangLimit)} stability margin).`,
          isCompact
            ? 'Splay the legs outward or trim the top so the base footprint encloses the top surface.'
            : 'Move the legs closer to the outer edges or add outrigger supports beneath the overhang.',
          Array.from(offendingTopIds),
          {
            polygon: floorHull3D,
            segment: [worstHullPt, worstTopPt],
          },
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // A6: Rocking / Tilted Feet ('warning')
  // -------------------------------------------------------------------------
  const hasUndersideSupportNearBottom = (wi: WorldInstance): boolean => {
    for (const cp of contactsByInst[wi.idx]) {
      const myFace = cp.idxA === wi.idx ? cp.faceA : cp.faceB;
      if (myFace.worldNormal.y < -0.5 && cp.centroid.y <= wi.aabb.minY + 0.5) {
        return true;
      }
    }
    return false;
  };

  const isLegLikeFoot = (wi: WorldInstance): boolean => {
    if (floatingInstIndices.has(wi.idx)) return false;
    const height = wi.aabb.maxY - wi.aabb.minY;
    const minDim = Math.min(wi.part.dimensions.thickness, wi.part.dimensions.width);
    if (height < 4.0 || minDim <= 0.4) return false;
    // Vertical or splayed leg (grain within ~53° of vertical)
    return Math.abs(wi.worldAxes.x.y) > 0.6;
  };

  const nearFloorLegs = worldInstances.filter(
    (wi) => isLegLikeFoot(wi) && wi.aabb.minY <= assemblyMinY + 0.75,
  );
  const groundedLegs = nearFloorLegs.filter(
    (wi) => wi.aabb.minY <= assemblyMinY + FLOOR_CONTACT_TOL,
  );

  // A6a: Hovering short leg among >= 3 near-floor legs
  if (nearFloorLegs.length >= 3 && groundedLegs.length >= 2) {
    for (const leg of nearFloorLegs) {
      const dy = leg.aabb.minY - assemblyMinY;
      if (dy > FLOOR_CONTACT_TOL && dy <= 0.75 && !hasUndersideSupportNearBottom(leg)) {
        const cx = (leg.aabb.minX + leg.aabb.maxX) * 0.5;
        const cz = (leg.aabb.minZ + leg.aabb.maxZ) * 0.5;
        pushIssue(
          'rocking-foot',
          'warning',
          'stability',
          'Rocking / Short Foot',
          `${leg.instance.label} hovers ${fmtIn(dy)} above the floor while ${groundedLegs.length} other legs touch down, causing a wobble.`,
          `Trim or lower ${leg.instance.label} (or level the mating leg lengths) so all feet share the same floor plane.`,
          [leg.instance.id],
          {
            segment: [vec3(cx, leg.aabb.minY, cz), vec3(cx, assemblyMinY, cz)],
          },
        );
      }
    }
  }

  // A6b: Floor-contacting leg whose bottommost downward face tilts > 5° off horizontal
  for (const leg of groundedLegs) {
    let bestBottomFace: WorldFace | null = null;
    for (const wf of leg.worldFaces) {
      if (wf.worldNormal.y >= -0.3) continue;
      const touchesFloor = wf.worldVertices.some(
        (v) => v.y <= assemblyMinY + FLOOR_CONTACT_TOL,
      );
      if (!touchesFloor) continue;
      if (!bestBottomFace || wf.worldNormal.y < bestBottomFace.worldNormal.y) {
        bestBottomFace = wf;
      }
    }
    if (bestBottomFace && Math.abs(bestBottomFace.worldNormal.y + 1) > 0.004) {
      const tiltDeg =
        Math.acos(clamp(-bestBottomFace.worldNormal.y, -1, 1)) * RAD_TO_DEG;
      pushIssue(
        'rocking-foot',
        'warning',
        'stability',
        'Tilted Foot Face',
        `The bottom foot of ${leg.instance.label} tilts ${fmtDeg(tiltDeg)} off horizontal, resting on a sharp edge instead of flat on the floor.`,
        `Add a matching ${fmtDeg(tiltDeg)} bevel or miter cut to the bottom of ${leg.instance.label} so the foot sits flat.`,
        [leg.instance.id],
        {
          polygon: bestBottomFace.worldVertices,
        },
      );
    }
  }

  // -------------------------------------------------------------------------
  // A7a, A7b, A7c: Unsupported Plank Spans, Cross-Grain Cantilever & Beam Notching
  // -------------------------------------------------------------------------
  const cavitiesByOwner = new Map<number, CavityOBB[]>();
  for (const c of cavities) {
    let list = cavitiesByOwner.get(c.ownerIdx);
    if (!list) {
      list = [];
      cavitiesByOwner.set(c.ownerIdx, list);
    }
    list.push(c);
  }

  // Helper: detect if flat board A is laminated face-to-face with another flat board B
  const getEffectiveThickness = (wi: WorldInstance): number => {
    let effT = wi.part.dimensions.thickness;
    const topArea = wi.part.dimensions.length * wi.part.dimensions.width;
    if (topArea <= 1e-4) return effT;

    const areaByNeighbor = new Map<number, number>();
    for (const cp of contactsByInst[wi.idx]) {
      const otherIdx = cp.idxA === wi.idx ? cp.idxB : cp.idxA;
      const other = worldInstances[otherIdx];
      if (Math.abs(other.worldAxes.y.y) <= 0.85) continue;
      const myFace = cp.idxA === wi.idx ? cp.faceA : cp.faceB;
      if (Math.abs(myFace.worldNormal.y) <= 0.85) continue;
      areaByNeighbor.set(otherIdx, (areaByNeighbor.get(otherIdx) ?? 0) + cp.area);
    }
    for (const [otherIdx, area] of areaByNeighbor.entries()) {
      if (area >= 0.7 * topArea) {
        effT += worldInstances[otherIdx].part.dimensions.thickness;
      }
    }
    return effT;
  };

  for (const wi of worldInstances) {
    if (floatingInstIndices.has(wi.idx)) continue;

    const isHorizontalGrain = Math.abs(wi.worldAxes.x.y) < 0.25;
    const isFlatBoard = Math.abs(wi.worldAxes.y.y) > 0.85;
    const uAxis = wi.worldAxes.x;
    const wAxis = wi.worldAxes.z;
    const boardU = projectInstanceExtents(wi, uAxis);
    const boardW = projectInstanceExtents(wi, wAxis);

    // Collect underside & end support intervals along grain axis `uAxis`
    if (isFlatBoard && wi.aabb.minY > 2.0) {
      const supportIntervalsU: Interval1D[] = [];
      const undersideIntervalsW: Interval1D[] = [];
      const undersideIntervalsU: Interval1D[] = [];

      for (const cp of contactsByInst[wi.idx]) {
        const myFace = cp.idxA === wi.idx ? cp.faceA : cp.faceB;
        const otherIdx = cp.idxA === wi.idx ? cp.idxB : cp.idxA;
        const other = worldInstances[otherIdx];

        if (myFace.worldNormal.y < -0.7) {
          const extU = projectPointsExtents(cp.polygon3D, uAxis);
          const extW = projectPointsExtents(cp.polygon3D, wAxis);
          supportIntervalsU.push(extU);
          undersideIntervalsU.push(extU);
          undersideIntervalsW.push(extW);
        } else if (
          Math.abs(myFace.face.normal.x) > 0.7 &&
          (Math.abs(other.worldAxes.x.y) > 0.6 || other.aabb.minY < wi.aabb.minY - 0.5)
        ) {
          supportIntervalsU.push(projectPointsExtents(cp.polygon3D, uAxis));
        }
      }

      // A7a: Long unsupported clear span
      const mergedU = mergeIntervals(supportIntervalsU, 0.05);
      if (mergedU.length >= 2) {
        let maxClearSpan = 0;
        let worstStart = 0;
        let worstEnd = 0;
        for (let k = 0; k < mergedU.length - 1; k++) {
          const gap = mergedU[k + 1].min - mergedU[k].max;
          if (gap > maxClearSpan) {
            maxClearSpan = gap;
            worstStart = mergedU[k].max;
            worstEnd = mergedU[k + 1].min;
          }
        }

        const effT = getEffectiveThickness(wi);
        const spanLimit = effT <= 0.85 ? 28.0 : effT <= 1.6 ? 40.0 : Infinity;
        if (maxClearSpan > spanLimit) {
          const midW = (boardW.min + boardW.max) * 0.5;
          const posVec = vec3(wi.pos[0], wi.pos[1], wi.pos[2]);
          const baseOrigin = vecSub(
            posVec,
            vecAdd(
              vecScale(uAxis, vecDot(posVec, uAxis)),
              vecScale(wAxis, vecDot(posVec, wAxis)),
            ),
          );
          const p1 = vecAdd(
            baseOrigin,
            vecAdd(vecScale(uAxis, worstStart), vecScale(wAxis, midW)),
          );
          const p2 = vecAdd(
            baseOrigin,
            vecAdd(vecScale(uAxis, worstEnd), vecScale(wAxis, midW)),
          );
          p1.y = wi.aabb.minY;
          p2.y = wi.aabb.minY;

          pushIssue(
            'long-unsupported-span',
            'warning',
            'stability',
            'Long Unsupported Span',
            `${wi.instance.label} (${fmtIn(effT)} thick) spans ${fmtIn(maxClearSpan)} between supports (threshold ${fmtIn(spanLimit)}), risking noticeable sag under load.`,
            'Add a center divider, underside cleat/apron, or thicker stock to shorten the unsupported span.',
            [wi.instance.id],
            {
              segment: [p1, p2],
            },
          );
        }
      }

      // A7b: Cross-grain cantilever (> 2.0" perpendicular to grain past outermost underside support)
      // Skip for plywood (cross-laminated sheet goods do not split along a single cross-grain plane)
      if (
        wi.part.stockProfile.material !== 'plywood' &&
        wi.part.dimensions.width >= 3.0 &&
        undersideIntervalsW.length > 0
      ) {
        let supWMin = Infinity;
        let supWMax = -Infinity;
        for (const iv of undersideIntervalsW) {
          if (iv.min < supWMin) supWMin = iv.min;
          if (iv.max > supWMax) supWMax = iv.max;
        }
        const overhangNeg = supWMin - boardW.min;
        const overhangPos = boardW.max - supWMax;
        const maxOverhangW = Math.max(overhangNeg, overhangPos);

        // Check if continuously supported along length (e.g., beam flange on full-length web)
        const mergedUnderU = mergeIntervals(undersideIntervalsU, 0.05);
        let coveredLen = 0;
        for (const iv of mergedUnderU) coveredLen += iv.max - iv.min;
        const boardLen = boardU.max - boardU.min;
        const fullLengthSupport = boardLen > 1e-4 && coveredLen >= 0.9 * boardLen;

        // Allow up to 2.0" cross-grain overhang; if not fully supported along length, flag > 2.0"
        // (and even with full-length support, flag extreme > 3.5" unbraced cross-grain overhang)
        if (maxOverhangW > 2.01 && (!fullLengthSupport || maxOverhangW > 3.5)) {
          const midU = (boardU.min + boardU.max) * 0.5;
          const isNegSide = overhangNeg >= overhangPos;
          const wFrom = isNegSide ? supWMin : supWMax;
          const wTo = isNegSide ? boardW.min : boardW.max;
          const posVec = vec3(wi.pos[0], wi.pos[1], wi.pos[2]);
          const baseOrigin = vecSub(
            posVec,
            vecAdd(
              vecScale(uAxis, vecDot(posVec, uAxis)),
              vecScale(wAxis, vecDot(posVec, wAxis)),
            ),
          );
          const pFrom = vecAdd(
            baseOrigin,
            vecAdd(vecScale(uAxis, midU), vecScale(wAxis, wFrom)),
          );
          const pTo = vecAdd(
            baseOrigin,
            vecAdd(vecScale(uAxis, midU), vecScale(wAxis, wTo)),
          );
          pFrom.y = wi.aabb.minY;
          pTo.y = wi.aabb.minY;

          pushIssue(
            'cross-grain-cantilever',
            'warning',
            'stability',
            'Cross-Grain Cantilever',
            `${wi.instance.label} cantilevers ${fmtIn(maxOverhangW)} across the grain past its underside supports — short cross-grain overhangs can split or tip under edge loads.`,
            'Add a wider cleat/stretcher underneath or widen the support frame toward the board edges.',
            [wi.instance.id],
            {
              segment: [pFrom, pTo],
            },
          );
        }
      }
    }

    // A7c: Mid-span beam notching (dado/cutout removing >= 35% of vertical depth in middle 50% of span >= 16")
    if (isHorizontalGrain && wi.aabb.minY > 1.0 && wi.part.dimensions.length >= 16.0) {
      const myCavities = (cavitiesByOwner.get(wi.idx) ?? []).filter(
        (c) => c.kind === 'dado' || c.kind === 'cutout',
      );
      if (myCavities.length > 0) {
        const vertDepth = wi.aabb.maxY - wi.aabb.minY;
        const beamSupportsU: Interval1D[] = [];
        for (const cp of contactsByInst[wi.idx]) {
          const myFace = cp.idxA === wi.idx ? cp.faceA : cp.faceB;
          const otherIdx = cp.idxA === wi.idx ? cp.idxB : cp.idxA;
          const other = worldInstances[otherIdx];
          // Only vertical/floor-bearing supports (not floating horizontal cross-rails sitting inside the notch)
          const otherIsSupport =
            Math.abs(other.worldAxes.x.y) > 0.6 || other.aabb.minY < wi.aabb.minY - 2.0;
          if (!otherIsSupport) continue;
          if (myFace.worldNormal.y < -0.7 || Math.abs(myFace.face.normal.x) > 0.7) {
            beamSupportsU.push(projectPointsExtents(cp.polygon3D, uAxis));
          }
        }
        const mergedBeamSup = mergeIntervals(beamSupportsU, 0.05);
        for (const cav of myCavities) {
          // A vertical-depth-reducing notch must either enter from top/bottom (|dWorld.y| > 0.7)
          // or be a through-cutout piercing >= 90% of the beam's horizontal thickness.
          // Shallow side-face dados on an on-edge beam leave full vertical bending depth intact.
          let effectiveVertRemoved = 0;
          if (Math.abs(cav.dWorld.y) > 0.7) {
            effectiveVertRemoved = cav.channelDepth;
          } else {
            const beamExtAlongCut = projectInstanceExtents(wi, cav.dWorld);
            const beamSpanAlongCut = beamExtAlongCut.max - beamExtAlongCut.min;
            if (beamSpanAlongCut > 1e-4 && cav.channelDepth >= 0.9 * beamSpanAlongCut) {
              effectiveVertRemoved = cav.worldYMax - cav.worldYMin;
            }
          }
          if (vertDepth <= 1e-4 || effectiveVertRemoved < 0.35 * vertDepth) continue;

          const cavU = vecDot(cav.worldCenter, uAxis);
          let inMidSpan = false;
          let matchedSpanLen = 0;

          for (let k = 0; k < mergedBeamSup.length - 1; k++) {
            const sStart = mergedBeamSup[k].max;
            const sEnd = mergedBeamSup[k + 1].min;
            const spanLen = sEnd - sStart;
            if (
              spanLen >= 16.0 &&
              cavU >= sStart + 0.25 * spanLen &&
              cavU <= sEnd - 0.25 * spanLen
            ) {
              inMidSpan = true;
              matchedSpanLen = spanLen;
              break;
            }
          }

          if (inMidSpan) {
            const pct = Math.round((effectiveVertRemoved / vertDepth) * 100);
            pushIssue(
              'mid-span-beam-notch',
              'warning',
              'stability',
              'Mid-Span Beam Notch',
              `A ${cav.kind} removes ${pct}% of ${wi.instance.label}'s vertical depth near the middle of a ${fmtIn(matchedSpanLen)} unsupported span, severely weakening bending strength.`,
              'Orient the beam on edge, move the joint near a support leg, or reduce notch depth below 25% of vertical depth.',
              [wi.instance.id],
              {
                cavityFaces: cav.cavityFaces,
              },
            );
          }
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // B1a & B1b: End-Grain Butt Joint ('info') / Hard-to-Fasten Butt ('warning')
  // -------------------------------------------------------------------------
  const minDistPointToPolygon = (p: Vec3, poly: readonly Vec3[]): number => {
    let bestSq = Infinity;
    for (const v of poly) {
      const dSq = vecDistSq(p, v);
      if (dSq < bestSq) bestSq = dSq;
    }
    return Math.sqrt(bestSq);
  };

  const hasBridgingMemberWithin = (
    idxA: number,
    idxB: number,
    jointCenter: Vec3,
    radius: number,
  ): boolean => {
    for (const C of worldInstances) {
      if (C.idx === idxA || C.idx === idxB) continue;
      const patchesAC = contactsByPair.get(pairKey(idxA, C.idx));
      if (!patchesAC || patchesAC.length === 0) continue;
      const patchesBC = contactsByPair.get(pairKey(idxB, C.idx));
      if (!patchesBC || patchesBC.length === 0) continue;

      const closeA = patchesAC.some(
        (cp) =>
          Math.sqrt(vecDistSq(jointCenter, cp.centroid)) <= radius ||
          minDistPointToPolygon(jointCenter, cp.polygon3D) <= radius,
      );
      if (!closeA) continue;
      const closeB = patchesBC.some(
        (cp) =>
          Math.sqrt(vecDistSq(jointCenter, cp.centroid)) <= radius ||
          minDistPointToPolygon(jointCenter, cp.polygon3D) <= radius,
      );
      if (closeB) return true;
    }
    return false;
  };

  for (const [key, pairPatches] of contactsByPair.entries()) {
    if (interferingPairs.has(key)) continue;
    if (pairPatches.length === 0) continue;

    const idxA = pairPatches[0].idxA;
    const idxB = pairPatches[0].idxB;
    const A = worldInstances[idxA];
    const B = worldInstances[idxB];

    // Check if any contact face has joinery (dado/groove/cutout)
    const hasJoineryFace = pairPatches.some((cp) => {
      const kA = cp.faceA.face.cutMeta?.kind;
      const kB = cp.faceB.face.cutMeta?.kind;
      return (
        kA === 'dado' ||
        kA === 'groove' ||
        kA === 'cutout' ||
        kB === 'dado' ||
        kB === 'groove' ||
        kB === 'cutout'
      );
    });
    if (hasJoineryFace) continue;

    // Check if there are >= 2 non-parallel contact faces between A & B (interlocking / shouldered)
    let hasNonParallel = false;
    const refNorm = pairPatches[0].faceA.worldNormal;
    for (let k = 1; k < pairPatches.length; k++) {
      if (Math.abs(vecDot(refNorm, pairPatches[k].faceA.worldNormal)) < 0.9) {
        hasNonParallel = true;
        break;
      }
    }
    if (hasNonParallel) continue;

    // Evaluate both directions (A's end grain -> B, and B's end grain -> A)
    const isFlushMiterFace = (wf: WorldFace): boolean => {
      if (wf.face.origin !== 'cut') return false;
      const miter = Math.abs(wf.face.cutMeta?.miterDeg ?? 0);
      return miter >= 10 && miter <= 45 && Math.abs(wf.face.normal.x) > 0.55;
    };

    const allAEndGrain = pairPatches.every(
      (cp) => Math.abs(cp.faceA.face.normal.x) > 0.85 || isFlushMiterFace(cp.faceA),
    );
    const allBEndGrain = pairPatches.every(
      (cp) => Math.abs(cp.faceB.face.normal.x) > 0.85 || isFlushMiterFace(cp.faceB),
    );

    if (!allAEndGrain && !allBEndGrain) continue;

    // Pick largest contact patch for highlight & centroid
    let mainPatch = pairPatches[0];
    for (const cp of pairPatches) {
      if (cp.area > mainPatch.area) mainPatch = cp;
    }

    // Check bridging cleat/gusset/apron/panel within 4"
    if (hasBridgingMemberWithin(idxA, idxB, mainPatch.centroid, BRIDGING_PROXIMITY)) {
      continue;
    }

    // Check B1b upgrade criteria for applicable end-grain direction(s)
    const evalDirection = (
      _endInst: WorldInstance,
      endFace: WorldFace,
      mateInst: WorldInstance,
      mateFace: WorldFace,
    ): { hardReason: string | null } => {
      // 1. Flush in-plane mitered butt (10°–45°) with no backing
      if (isFlushMiterFace(endFace) && isFlushMiterFace(mateFace)) {
        const miter = Math.abs(endFace.face.cutMeta?.miterDeg ?? 0);
        return {
          hardReason: `flush ${fmtDeg(miter)} mitered end-grain butt with no backing cleat or spline`,
        };
      }
      // 2. Mating board depth along outward normal > 3.0" (no clean straight screw path)
      const extAlongNormal = projectInstanceExtents(mateInst, endFace.worldNormal);
      const mateDepth = extAlongNormal.max - extAlongNormal.min;
      if (mateDepth > 3.01) {
        return {
          hardReason: `fasteners would have to drive through ${fmtIn(mateDepth)} of ${mateInst.instance.label} into end grain`,
        };
      }
      // 3. Mating face < 1.25" wide (split-prone thin edge)
      const mateFaceWidth = faceMinWidthInPlane(mateFace, mateInst);
      if (mateFaceWidth < 1.25 - 1e-3) {
        return {
          hardReason: `narrow ${fmtIn(mateFaceWidth)} mating edge on ${mateInst.instance.label} is prone to splitting when screwed`,
        };
      }
      return { hardReason: null };
    };

    let chosenEnd = A;
    let chosenMate = B;
    let hardReason: string | null = null;

    if (allAEndGrain && allBEndGrain) {
      const resA = evalDirection(A, mainPatch.faceA, B, mainPatch.faceB);
      const resB = evalDirection(B, mainPatch.faceB, A, mainPatch.faceA);
      if (resA.hardReason) {
        chosenEnd = A;
        chosenMate = B;
        hardReason = resA.hardReason;
      } else if (resB.hardReason) {
        chosenEnd = B;
        chosenMate = A;
        hardReason = resB.hardReason;
      }
    } else if (allAEndGrain) {
      chosenEnd = A;
      chosenMate = B;
      hardReason = evalDirection(A, mainPatch.faceA, B, mainPatch.faceB).hardReason;
    } else {
      chosenEnd = B;
      chosenMate = A;
      hardReason = evalDirection(B, mainPatch.faceB, A, mainPatch.faceA).hardReason;
    }

    if (hardReason) {
      pushIssue(
        'hard-to-fasten-butt',
        'warning',
        'joinery',
        'Hard-to-Fasten End-Grain Butt',
        `${chosenEnd.instance.label} meets ${chosenMate.instance.label} in an unbacked end-grain butt joint (${hardReason}).`,
        'Reinforce with interlocking joinery (dado, half-lap, mortise-and-tenon), a backing cleat/gusset, or metal brackets/pocket screws.',
        [chosenEnd.instance.id, chosenMate.instance.id],
        {
          polygon: mainPatch.polygon3D,
        },
      );
    } else {
      pushIssue(
        'end-grain-butt',
        'info',
        'joinery',
        'Bare End-Grain Butt Joint',
        `${chosenEnd.instance.label} meets ${chosenMate.instance.label} on bare end grain with no interlocking joinery or nearby cleat.`,
        'Glue alone is weak in end grain — reinforce with joinery (dado/lap/tenon), a bridging cleat, or mechanical fasteners.',
        [chosenEnd.instance.id, chosenMate.instance.id],
        {
          polygon: mainPatch.polygon3D,
        },
      );
    }
  }

  // -------------------------------------------------------------------------
  // B2: Shear-Only Gravity Load Path ('info')
  // -------------------------------------------------------------------------
  const bearingAdj: Set<number>[] = worldInstances.map(() => new Set<number>());
  for (const cp of contacts) {
    // If faceA points downward (wNA.y < -0.7), B directly bears A vertically
    if (cp.faceA.worldNormal.y < -0.7) {
      bearingAdj[cp.idxB].add(cp.idxA);
    }
    // If faceB points downward (wNB.y < -0.7), A directly bears B vertically
    if (cp.faceB.worldNormal.y < -0.7) {
      bearingAdj[cp.idxA].add(cp.idxB);
    }
  }

  const verticallySupported = new Uint8Array(worldInstances.length);
  const bfsQueue: number[] = [];
  for (const wi of worldInstances) {
    if (wi.aabb.minY <= assemblyMinY + FLOOR_CONTACT_TOL) {
      verticallySupported[wi.idx] = 1;
      bfsQueue.push(wi.idx);
    }
  }
  while (bfsQueue.length > 0) {
    const cur = bfsQueue.shift()!;
    for (const nxt of bearingAdj[cur]) {
      if (!verticallySupported[nxt]) {
        verticallySupported[nxt] = 1;
        bfsQueue.push(nxt);
      }
    }
  }

  for (const wi of worldInstances) {
    if (floatingInstIndices.has(wi.idx)) continue;
    if (verticallySupported[wi.idx]) continue;
    const isHorizontal = Math.abs(wi.worldAxes.x.y) < 0.25;
    if (!isHorizontal) continue;
    if (wi.aabb.minY <= assemblyMinY + 6.0) continue;
    if (wi.part.dimensions.length < 10.0) continue;

    pushIssue(
      'shear-only-load',
      'info',
      'stability',
      'Shear-Only Gravity Load Path',
      `Vertical load on ${wi.instance.label} has no direct wood-on-wood bearing path to the floor and rides on fasteners in shear.`,
      'Consider adding direct vertical wood-on-wood bearing (a cleat, dado, rabbet, or notched jack-stud leg) if heavy loads are expected.',
      [wi.instance.id],
    );
  }

  // -------------------------------------------------------------------------
  // B4a & B4b: Diagonal Brace Angle ('warning') & Single-Brace Hinge Tip ('info')
  // -------------------------------------------------------------------------
  interface DiagonalBraceInfo {
    wi: WorldInstance;
    angleDeg: number;
    plane: 'XY' | 'ZY' | 'other';
  }
  const diagonalBraces: DiagonalBraceInfo[] = [];

  for (const wi of worldInstances) {
    if (floatingInstIndices.has(wi.idx)) continue;
    if (wi.part.dimensions.length < 10.0) continue;

    const sinTheta = Math.abs(wi.worldAxes.x.y);
    const angleDeg = Math.asin(clamp(sinTheta, 0, 1)) * RAD_TO_DEG;
    if (angleDeg <= 15.0 || angleDeg >= 75.0) continue;

    // Exclude floor-standing splayed legs (touching floor with nothing under bottom)
    const touchesFloor = wi.aabb.minY <= assemblyMinY + FLOOR_CONTACT_TOL;
    if (touchesFloor && !hasUndersideSupportNearBottom(wi)) continue;

    // Must connect to at least 2 frame members (rails/stiles/pickets)
    if (adjacency[wi.idx].size < 2) continue;

    // Determine primary vertical plane of the diagonal brace
    const horizX = Math.abs(wi.worldAxes.x.x);
    const horizZ = Math.abs(wi.worldAxes.x.z);
    const plane: 'XY' | 'ZY' | 'other' =
      horizX > 3 * horizZ ? 'XY' : horizZ > 3 * horizX ? 'ZY' : 'other';

    diagonalBraces.push({ wi, angleDeg, plane });

    if (angleDeg < 42.0) {
      const thrustRatio = (1 / Math.tan(angleDeg * DEG_TO_RAD)).toFixed(2);
      pushIssue(
        'shallow-diagonal-brace',
        'warning',
        'stability',
        'Shallow Diagonal Brace Angle',
        `${wi.instance.label} sits at ${fmtDeg(angleDeg)} from horizontal (< 42°), generating ${thrustRatio}× outward lateral thrust against the frame.`,
        'Steepen the diagonal brace to 45°–65° from horizontal (or split into two stacked braced bays) for strong compression stiffness.',
        [wi.instance.id],
      );
    } else if (angleDeg > 72.0) {
      pushIssue(
        'shallow-diagonal-brace',
        'warning',
        'stability',
        'Overly Steep Diagonal Brace',
        `${wi.instance.label} sits at ${fmtDeg(angleDeg)} from horizontal (> 72°), providing weak horizontal racking resistance.`,
        'Aim for a 45°–65° diagonal brace angle from horizontal.',
        [wi.instance.id],
      );
    }
  }

  // B4b: Single-brace hinge-side compression tip
  if (diagonalBraces.length === 1) {
    const brace = diagonalBraces[0];
    pushIssue(
      'single-brace-hinge-tip',
      'info',
      'joinery',
      'Single-Brace Compression Orientation',
      `${brace.wi.instance.label} is a single diagonal brace (${fmtDeg(brace.angleDeg)} from horizontal).`,
      'If this is a gate or hinged door, mount the hinges on the stile where the bottom of the diagonal brace meets so gravity loads the brace in compression.',
      [brace.wi.instance.id],
    );
  }

  // -------------------------------------------------------------------------
  // B3a & B3b: Racking / Unbraced Portal Frame ('warning') in XY and ZY
  // -------------------------------------------------------------------------
  const checkRackingInPlane = (plane: 'XY' | 'ZY') => {
    const hAxis = plane === 'XY' ? vec3(1, 0, 0) : vec3(0, 0, 1);
    const depthAxis = plane === 'XY' ? vec3(0, 0, 1) : vec3(1, 0, 0);
    const getHMin = (bb: WorldAABB) => (plane === 'XY' ? bb.minX : bb.minZ);
    const getHMax = (bb: WorldAABB) => (plane === 'XY' ? bb.maxX : bb.maxZ);
    const getDMin = (bb: WorldAABB) => (plane === 'XY' ? bb.minZ : bb.minX);
    const getDMax = (bb: WorldAABB) => (plane === 'XY' ? bb.maxZ : bb.maxX);

    // Check if there is a diagonal brace active in this plane
    const hasDiagonalInPlane = diagonalBraces.some(
      (b) => b.plane === plane || b.plane === 'other',
    );
    if (hasDiagonalInPlane) return;

    // Identify floor-standing vertical posts/legs/sides
    const verticalLegs = worldInstances.filter((wi) => {
      if (floatingInstIndices.has(wi.idx)) return false;
      if (wi.aabb.minY > assemblyMinY + FLOOR_CONTACT_TOL) return false;
      const h = wi.aabb.maxY - wi.aabb.minY;
      if (h < 12.0) return false;
      // Exclude thin back/shear panels oriented parallel to this plane
      const depthThick = getDMax(wi.aabb) - getDMin(wi.aabb);
      const inPlaneW = getHMax(wi.aabb) - getHMin(wi.aabb);
      if (depthThick <= 0.6 && inPlaneW >= 8.0) return false;
      return Math.abs(wi.worldAxes.x.y) > 0.9;
    });

    if (verticalLegs.length === 0) return;

    // Identify horizontal rails/stretchers/aprons/shelves running along `hAxis`
    const horizTies = worldInstances.filter((wi) => {
      if (floatingInstIndices.has(wi.idx)) return false;
      const inPlaneSpan = getHMax(wi.aabb) - getHMin(wi.aabb);
      const vertSpan = wi.aabb.maxY - wi.aabb.minY;
      return inPlaneSpan >= 8.0 && vertSpan < inPlaneSpan * 0.6 && Math.abs(wi.worldAxes.x.y) < 0.25;
    });

    // Skip planar wall frames / gates in their thin out-of-plane direction
    // (where there are no horizontal ties along hAxis and legs don't span >= 8" apart)
    let legCenterMinH = Infinity;
    let legCenterMaxH = -Infinity;
    for (const leg of verticalLegs) {
      const c = (getHMin(leg.aabb) + getHMax(leg.aabb)) * 0.5;
      if (c < legCenterMinH) legCenterMinH = c;
      if (c > legCenterMaxH) legCenterMaxH = c;
    }
    if (horizTies.length === 0 && legCenterMaxH - legCenterMinH < 8.0) {
      return;
    }

    // Helper: check if a shear panel covers >= 40% of the bay between two H bounds and Y bounds
    const hasShearPanelInBay = (
      h0: number,
      h1: number,
      y0: number,
      y1: number,
      dMin: number,
      dMax: number,
    ): boolean => {
      const bayArea = (h1 - h0) * (y1 - y0);
      if (bayArea <= 1e-4) return false;
      let coveredArea = 0;

      for (const wi of worldInstances) {
        if (floatingInstIndices.has(wi.idx)) continue;
        // Must overlap bay in depth (within 2")
        if (getDMax(wi.aabb) < dMin - 2.0 || getDMin(wi.aabb) > dMax + 2.0) continue;
        // Must have a large face parallel to this plane (normal along depthAxis)
        const parallelFaceArea = wi.worldFaces
          .filter((wf) => Math.abs(vecDot(wf.worldNormal, depthAxis)) > 0.85)
          .reduce((acc, wf) => Math.max(acc, wf.area), 0);
        if (parallelFaceArea < 12.0) continue;

        const ovH = Math.max(0, Math.min(getHMax(wi.aabb), h1) - Math.max(getHMin(wi.aabb), h0));
        const ovY = Math.max(0, Math.min(wi.aabb.maxY, y1) - Math.max(wi.aabb.minY, y0));
        // Only count members that span a substantial vertical fraction (>= 35% of bay height)
        if (ovY >= 0.35 * (y1 - y0) && ovH >= 2.0) {
          coveredArea += ovH * ovY;
        }
      }
      return coveredArea >= 0.4 * bayArea;
    };

    // Helper: compute effective in-plane width of a vertical leg (merging face-to-face laminated leg pairs)
    const effectiveLegWidthInPlane = (leg: WorldInstance): number => {
      let minH = getHMin(leg.aabb);
      let maxH = getHMax(leg.aabb);
      const legH = leg.aabb.maxY - leg.aabb.minY;

      for (const cp of contactsByInst[leg.idx]) {
        const otherIdx = cp.idxA === leg.idx ? cp.idxB : cp.idxA;
        const other = worldInstances[otherIdx];
        if (Math.abs(other.worldAxes.x.y) <= 0.9) continue;
        const extY = projectPointsExtents(cp.polygon3D, vec3(0, 1, 0));
        if (extY.max - extY.min >= 0.45 * legH) {
          minH = Math.min(minH, getHMin(other.aabb));
          maxH = Math.max(maxH, getHMax(other.aabb));
        }
      }
      return maxH - minH;
    };

    // Helper: find horizontal ties connected to a vertical leg in this plane
    const tiesForLeg = (leg: WorldInstance): WorldInstance[] => {
      const connected: WorldInstance[] = [];
      for (const tie of horizTies) {
        if (adjacency[leg.idx].has(tie.idx)) {
          connected.push(tie);
          continue;
        }
        // Also check through laminated leg partner
        for (const nIdx of adjacency[leg.idx]) {
          const n = worldInstances[nIdx];
          if (Math.abs(n.worldAxes.x.y) > 0.9 && adjacency[nIdx].has(tie.idx)) {
            connected.push(tie);
            break;
          }
        }
      }
      return connected;
    };

    // Compute overall assembly bay in this plane for shear panel check
    let allHMin = Infinity;
    let allHMax = -Infinity;
    let allYMin = Infinity;
    let allYMax = -Infinity;
    let allDMin = Infinity;
    let allDMax = -Infinity;
    for (const leg of verticalLegs) {
      allHMin = Math.min(allHMin, getHMin(leg.aabb));
      allHMax = Math.max(allHMax, getHMax(leg.aabb));
      allYMin = Math.min(allYMin, leg.aabb.minY);
      allYMax = Math.max(allYMax, leg.aabb.maxY);
      allDMin = Math.min(allDMin, getDMin(leg.aabb));
      allDMax = Math.max(allDMax, getDMax(leg.aabb));
    }

    const planeHasShearPanel =
      allHMax - allHMin >= 8.0 &&
      hasShearPanelInBay(allHMin, allHMax, allYMin, allYMax, allDMin, allDMax);
    if (planeHasShearPanel) return;

    // B3a: Slender unbraced floor-standing leg (H_unbraced >= 12", H_unbraced / w > 10, no lower stretcher)
    const slenderLegs: Array<{ leg: WorldInstance; hUnbraced: number; width: number }> = [];
    for (const leg of verticalLegs) {
      const legH = leg.aabb.maxY - leg.aabb.minY;
      const effW = effectiveLegWidthInPlane(leg);
      if (effW <= 1e-4) continue;

      const ties = tiesForLeg(leg);
      // Check if leg has a lower stretcher (below 55% height, above 1.5" from floor) AND an upper tie
      const hasLowerStretcher = ties.some((t) => {
        const cy = (t.aabb.minY + t.aabb.maxY) * 0.5;
        return cy >= assemblyMinY + 1.5 && cy <= assemblyMinY + 0.55 * legH;
      });
      const hasUpperTie = ties.some((t) => {
        const cy = (t.aabb.minY + t.aabb.maxY) * 0.5;
        return cy > assemblyMinY + 0.55 * legH;
      });

      // Compute largest unbraced vertical span on the leg
      const tieIntervalsY: Interval1D[] = [
        { min: leg.aabb.minY, max: leg.aabb.minY + 0.05 },
      ];
      for (const t of ties) {
        tieIntervalsY.push({ min: t.aabb.minY, max: t.aabb.maxY });
      }
      const mergedY = mergeIntervals(tieIntervalsY, 0.05);
      let maxUnbraced = 0;
      for (let k = 0; k < mergedY.length - 1; k++) {
        const gap = mergedY[k + 1].min - mergedY[k].max;
        if (gap > maxUnbraced) maxUnbraced = gap;
      }
      if (mergedY.length <= 1) {
        maxUnbraced = legH;
      }

      // If no lower stretcher AND unbraced height >= 12" AND slenderness > 10 -> B3a
      if (!hasLowerStretcher && maxUnbraced >= 12.0 && maxUnbraced / effW > 10.0) {
        // Also ensure this leg isn't just a standalone pole without an upper structure unless truly tall
        if (hasUpperTie || verticalLegs.length >= 2) {
          slenderLegs.push({ leg, hUnbraced: maxUnbraced, width: effW });
        }
      }
    }

    if (slenderLegs.length > 0) {
      const worst = slenderLegs.reduce((a, b) =>
        b.hUnbraced / b.width > a.hUnbraced / a.width ? b : a,
      );
      const ratio = (worst.hUnbraced / worst.width).toFixed(1);
      pushIssue(
        'racking-risk',
        'warning',
        'stability',
        `Racking Risk (${plane} Plane)`,
        `${slenderLegs.length === 1 ? worst.leg.instance.label : `${slenderLegs.length} legs`} have ${fmtIn(worst.hUnbraced)} of unbraced height on a ${fmtIn(worst.width)} wide face (${ratio}:1 slenderness) in the ${plane} plane with no lower stretcher, diagonal brace, or shear panel.`,
        'Add lower stretchers/shelf, a diagonal brace, a shear back panel, or thicker laminated legs to prevent side-to-side racking.',
        slenderLegs.map((s) => s.leg.instance.id),
      );
      return;
    }

    // B3b: Open 4-bar vertical frame (or thin-wall cabinet box) with zero diagonal / shear panel / intermediate rail
    // Group vertical legs by depth plane (within 4") to find coplanar vertical frames
    const checkedPairs = new Set<string>();
    for (let i = 0; i < verticalLegs.length; i++) {
      const L1 = verticalLegs[i];
      for (let j = i + 1; j < verticalLegs.length; j++) {
        const L2 = verticalLegs[j];
        // Must overlap in depth (same vertical frame plane)
        if (getDMax(L1.aabb) < getDMin(L2.aabb) - 1.0 || getDMax(L2.aabb) < getDMin(L1.aabb) - 1.0) {
          continue;
        }
        const leftLeg = getHMin(L1.aabb) <= getHMin(L2.aabb) ? L1 : L2;
        const rightLeg = leftLeg === L1 ? L2 : L1;
        const bayW = getHMin(rightLeg.aabb) - getHMax(leftLeg.aabb);
        if (bayW < 10.0) continue;

        const bayYMin = Math.max(leftLeg.aabb.minY, rightLeg.aabb.minY);
        const bayYMax = Math.min(leftLeg.aabb.maxY, rightLeg.aabb.maxY);
        const bayH = bayYMax - bayYMin;
        if (bayH < 12.0) continue;

        const bayDMin = Math.min(getDMin(leftLeg.aabb), getDMin(rightLeg.aabb));
        const bayDMax = Math.max(getDMax(leftLeg.aabb), getDMax(rightLeg.aabb));

        // Find horizontal rails bridging BOTH leftLeg and rightLeg in this plane
        const bridgingRails = horizTies.filter(
          (t) =>
            (adjacency[leftLeg.idx].has(t.idx) ||
              Array.from(adjacency[leftLeg.idx]).some(
                (n) => Math.abs(worldInstances[n].worldAxes.x.y) > 0.9 && adjacency[n].has(t.idx),
              )) &&
            (adjacency[rightLeg.idx].has(t.idx) ||
              Array.from(adjacency[rightLeg.idx]).some(
                (n) => Math.abs(worldInstances[n].worldAxes.x.y) > 0.9 && adjacency[n].has(t.idx),
              )) &&
            getHMax(t.aabb) - getHMin(t.aabb) >= bayW * 0.8,
        );

        if (bridgingRails.length < 2) continue;

        // Check bay-specific shear panel
        if (
          hasShearPanelInBay(
            getHMin(leftLeg.aabb),
            getHMax(rightLeg.aabb),
            bayYMin,
            bayYMax,
            bayDMin,
            bayDMax,
          )
        ) {
          continue;
        }

        // Check if this is a thin-wall unbraced box (e.g. 3/4" bookshelf without a back panel)
        const minLegW = Math.min(
          effectiveLegWidthInPlane(leftLeg),
          effectiveLegWidthInPlane(rightLeg),
        );
        const isThinWallBox = minLegW < 1.25 && bayH >= 18.0;

        // Check if rails include an intermediate rail/double-rail (3+ distinct vertical levels)
        const railLevels = mergeIntervals(
          bridgingRails.map((r) => ({ min: r.aabb.minY, max: r.aabb.maxY })),
          1.0,
        );
        const hasIntermediateRail = railLevels.length >= 3;

        // Check if corners form a heavy-duty workbench/table frame (thick legs >= 2.75"
        // such as 4x4s or laminated jack-stud 2x4s + stiff >= 3.0" tall on-edge upper & lower rail levels)
        const hasHeavyMomentFrame =
          minLegW >= 2.75 &&
          railLevels.every((lv) => lv.max - lv.min >= 3.0);

        const isUnbracedFourBar =
          !hasIntermediateRail && !hasHeavyMomentFrame && railLevels.length === 2;

        if (isThinWallBox || isUnbracedFourBar) {
          const pk = pairKey(leftLeg.idx, rightLeg.idx);
          if (checkedPairs.has(pk)) continue;
          checkedPairs.add(pk);

          const bayIds = [
            leftLeg.instance.id,
            rightLeg.instance.id,
            ...bridgingRails.map((r) => r.instance.id),
          ];
          const reason = isThinWallBox
            ? `Open ${fmtIn(bayW)} × ${fmtIn(bayH)} box with ${fmtIn(minLegW)} thin sides in the ${plane} plane has no back/shear panel or diagonal brace.`
            : `Open 4-bar ${fmtIn(bayW)} × ${fmtIn(bayH)} frame in the ${plane} plane lacks a diagonal brace, shear panel, or intermediate rail.`;
          pushIssue(
            'racking-risk',
            'warning',
            'stability',
            `Racking Risk (${plane} Frame)`,
            reason,
            'Add a back shear panel (e.g., 1/4" plywood in a rear groove), a diagonal brace, or stiff corner-notched stretchers.',
            Array.from(new Set(bayIds)),
          );
          return;
        }
      }
    }
    void hAxis;
  };

  checkRackingInPlane('XY');
  checkRackingInPlane('ZY');

  // -------------------------------------------------------------------------
  // B5: Cross-Grain Wood Movement ('info')
  // -------------------------------------------------------------------------
  for (const [key, pairPatches] of contactsByPair.entries()) {
    if (interferingPairs.has(key)) continue;
    if (pairPatches.length === 0) continue;

    const A = worldInstances[pairPatches[0].idxA];
    const B = worldInstances[pairPatches[0].idxB];

    // Check perpendicular grain directions
    if (Math.abs(vecDot(A.worldAxes.x, B.worldAxes.x)) >= 0.25) continue;

    // Skip when either part is plywood (cross-laminated sheet goods are dimensionally stable)
    if (
      A.part.stockProfile.material === 'plywood' ||
      B.part.stockProfile.material === 'plywood'
    ) {
      continue;
    }

    // Both must be solid-like stock (isNominal === true or thickness >= 5/8")
    const aSolidLike =
      A.part.stockProfile.isNominal === true || A.part.dimensions.thickness >= 0.625 - 1e-4;
    const bSolidLike =
      B.part.stockProfile.isNominal === true || B.part.dimensions.thickness >= 0.625 - 1e-4;
    if (!aSolidLike || !bSolidLike) continue;

    // Cross-grain conflict span: contact spanning along A's rigid grain across B's moving width,
    // OR along B's rigid grain across A's moving width
    const allPts: Vec3[] = [];
    for (const cp of pairPatches) {
      for (const v of cp.polygon3D) allPts.push(v);
    }
    if (allPts.length === 0) continue;

    const extAlongA = projectPointsExtents(allPts, A.worldAxes.x);
    const extAlongB = projectPointsExtents(allPts, B.worldAxes.x);
    const spanAlongA = extAlongA.max - extAlongA.min;
    const spanAlongB = extAlongB.max - extAlongB.min;
    const maxConflictSpan = Math.max(spanAlongA, spanAlongB);

    if (maxConflictSpan >= 8.0) {
      let mainPatch = pairPatches[0];
      for (const cp of pairPatches) {
        if (cp.area > mainPatch.area) mainPatch = cp;
      }
      pushIssue(
        'cross-grain-movement',
        'info',
        'joinery',
        'Cross-Grain Wood Movement',
        `${A.instance.label} and ${B.instance.label} meet with perpendicular grain across ${fmtIn(maxConflictSpan)} — if both parts are solid wood (ignore for plywood/MDF), seasonal humidity expansion can cause splitting or bowing.`,
        'Allow cross-grain seasonal movement using elongated/slotted screw holes, figure-8 fasteners, or tabletop Z-clips instead of rigid glue across the full width.',
        [A.instance.id, B.instance.id],
        {
          polygon: mainPatch.polygon3D,
        },
      );
    }
  }

  // Sort issues by severity (error -> warning -> info) preserving stable order within severity
  const severityRank: Record<AssemblyHealthSeverity, number> = {
    error: 0,
    warning: 1,
    info: 2,
  };
  issues.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);

  let errorCount = 0;
  let warningCount = 0;
  let infoCount = 0;
  for (const issue of issues) {
    if (issue.severity === 'error') errorCount += 1;
    else if (issue.severity === 'warning') warningCount += 1;
    else infoCount += 1;
  }

  return {
    issues,
    errorCount,
    warningCount,
    infoCount,
  };
}
