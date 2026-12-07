import { Quaternion, Vector3 } from 'three';
import type { Face, PartInstance, Vec3 } from '../types';

export interface FaceMeasurement {
  /** Exact closest 3D Euclidean distance in inches (>= 0) */
  distance: number;
  /** Closest witness point on Face A (world space) */
  pointA: Vec3;
  /** Closest witness point on Face B (world space) */
  pointB: Vec3;
  /** Acute dihedral/plane angle in [0, 90] (0° = parallel, 90° = perpendicular) */
  planeAngleDeg: number;
  /** Angle between outward normals in [0, 180] (0° = co-directional, 180° = opposing) */
  normalAngleDeg: number;
  /** Parallel classification based on outward normals */
  parallelKind: 'none' | 'codirectional' | 'opposing';
}

interface WorldPolygon {
  normal: Vector3;
  origin: Vector3;
  vertices: Vector3[];
}

interface Vec2 {
  x: number;
  y: number;
}

const EPSILON = 1e-12;
const POINT_IN_POLY_EPS = 1e-9;
const PLANE_TOUCH_EPS = 1e-10;
const PARALLEL_PLANE_SIN_EPS = 1e-10;
const PARALLEL_SEG_SIN_SQ_EPS = 1e-20;
const ZERO_DIST_SNAP_EPS = 1e-10;
const CENTERED_TIE_EPS = 1e-10;
const PARALLEL_ANGLE_TOL_DEG = 0.05;
const RAD_TO_DEG = 180 / Math.PI;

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

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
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

function signedAreaAlongNormal(vertices: Vector3[], normal: Vector3): number {
  if (vertices.length < 3) return 0;
  const v0 = vertices[0];
  const e1 = new Vector3();
  const e2 = new Vector3();
  const cross = new Vector3();
  let sum = 0;

  for (let i = 1; i < vertices.length - 1; i++) {
    e1.subVectors(vertices[i], v0);
    e2.subVectors(vertices[i + 1], v0);
    cross.crossVectors(e1, e2);
    sum += cross.dot(normal);
  }

  return 0.5 * sum;
}

function deriveNormalFromVertices(vertices: Vector3[]): Vector3 {
  const n = new Vector3();
  if (vertices.length < 3) return n.set(0, 1, 0);
  const v0 = vertices[0];
  const e1 = new Vector3();
  const e2 = new Vector3();
  const cross = new Vector3();
  for (let i = 1; i < vertices.length - 1; i++) {
    e1.subVectors(vertices[i], v0);
    e2.subVectors(vertices[i + 1], v0);
    cross.crossVectors(e1, e2);
    n.add(cross);
  }
  if (n.lengthSq() > EPSILON) {
    return n.normalize();
  }
  return n.set(0, 1, 0);
}

function getWorldPolygon(face: Face, instance: PartInstance): WorldPolygon {
  const q = toNormalizedQuaternion(instance.quaternion);
  const pos = new Vector3(
    instance.position[0],
    instance.position[1],
    instance.position[2],
  );

  const rawVertices: Vector3[] = [];
  for (const v of face.vertices) {
    const worldV = new Vector3(v.x, v.y, v.z).applyQuaternion(q).add(pos);
    if (
      rawVertices.length === 0 ||
      worldV.distanceToSquared(rawVertices[rawVertices.length - 1]) > EPSILON
    ) {
      rawVertices.push(worldV);
    }
  }
  if (
    rawVertices.length > 1 &&
    rawVertices[0].distanceToSquared(rawVertices[rawVertices.length - 1]) <=
      EPSILON
  ) {
    rawVertices.pop();
  }

  let normal = new Vector3(
    face.normal.x,
    face.normal.y,
    face.normal.z,
  ).applyQuaternion(q);
  if (normal.lengthSq() > EPSILON) {
    normal.normalize();
  } else {
    normal = deriveNormalFromVertices(rawVertices);
  }

  // Ensure working polygon winding is CCW when viewed from +normal
  if (
    rawVertices.length >= 3 &&
    signedAreaAlongNormal(rawVertices, normal) < 0
  ) {
    rawVertices.reverse();
  }

  const origin = new Vector3();
  if (rawVertices.length > 0) {
    for (const v of rawVertices) {
      origin.add(v);
    }
    origin.divideScalar(rawVertices.length);
  } else {
    origin
      .set(face.centroid.x, face.centroid.y, face.centroid.z)
      .applyQuaternion(q)
      .add(pos);
  }

  return {
    normal,
    origin,
    vertices: rawVertices,
  };
}

/**
 * Checks whether a point `p` (already lying on `poly`'s plane) is inside or on
 * the boundary of the CCW convex polygon `poly`.
 */
function isPointInConvexPolygon(p: Vector3, poly: WorldPolygon): boolean {
  const verts = poly.vertices;
  const n = verts.length;
  if (n < 3) return false;

  const edge = new Vector3();
  const inward = new Vector3();
  const rel = new Vector3();

  for (let i = 0; i < n; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    edge.subVectors(b, a);
    const edgeLen = edge.length();
    if (edgeLen <= EPSILON) continue;

    // For CCW vertices around +normal, (normal × edge) points inward.
    inward.crossVectors(poly.normal, edge);
    rel.subVectors(p, a);
    const signedDist = rel.dot(inward) / edgeLen;
    if (signedDist < -POINT_IN_POLY_EPS) {
      return false;
    }
  }

  return true;
}

/**
 * Computes exact closest points `(q1, q2)` between 3D line segments `[p1, q1]` and `[p2, q2]`.
 * For overlapping parallel segments, chooses the midpoint of their shared overlap.
 */
export function closestPointsOnSegments(
  p1: Vector3,
  q1: Vector3,
  p2: Vector3,
  q2: Vector3,
): [Vector3, Vector3] {
  const d1 = new Vector3().subVectors(q1, p1);
  const d2 = new Vector3().subVectors(q2, p2);
  const r = new Vector3().subVectors(p1, p2);

  const a = d1.dot(d1);
  const e = d2.dot(d2);
  const f = d2.dot(r);

  if (a <= EPSILON && e <= EPSILON) {
    return [p1.clone(), p2.clone()];
  }
  if (a <= EPSILON) {
    const t = clamp01(f / e);
    return [p1.clone(), p2.clone().addScaledVector(d2, t)];
  }
  const c = d1.dot(r);
  if (e <= EPSILON) {
    const s = clamp01(-c / a);
    return [p1.clone().addScaledVector(d1, s), p2.clone()];
  }

  const b = d1.dot(d2);
  const cross = new Vector3().crossVectors(d1, d2);
  const denom = cross.lengthSq();

  let s: number;
  let t: number;

  if (denom <= PARALLEL_SEG_SIN_SQ_EPS * a * e) {
    const sP2 = -c / a;
    const sQ2 = (b - c) / a;
    const minS2 = Math.min(sP2, sQ2);
    const maxS2 = Math.max(sP2, sQ2);
    const oMin = Math.max(0, minS2);
    const oMax = Math.min(1, maxS2);

    if (oMin <= oMax) {
      s = 0.5 * (oMin + oMax);
      t = clamp01((b * s + f) / e);
    } else if (maxS2 < 0) {
      s = 0;
      t = clamp01(f / e);
    } else {
      s = 1;
      t = clamp01((b + f) / e);
    }
  } else {
    const sNum = new Vector3().crossVectors(cross, d2).dot(r);
    s = clamp01(sNum / denom);
    const tNom = b * s + f;

    if (tNom < 0) {
      t = 0;
      s = clamp01(-c / a);
    } else if (tNom > e) {
      t = 1;
      s = clamp01((b - c) / a);
    } else {
      t = tNom / e;
    }
  }

  return [
    p1.clone().addScaledVector(d1, s),
    p2.clone().addScaledVector(d2, t),
  ];
}

/**
 * Collects all points where `poly`'s boundary touches or crosses the plane `(planeOrigin, planeNormal)`.
 * Every returned point lies strictly on `poly`'s boundary (hence inside `poly`).
 */
function intersectPolygonBoundaryWithPlane(
  poly: WorldPolygon,
  planeOrigin: Vector3,
  planeNormal: Vector3,
): Vector3[] {
  const verts = poly.vertices;
  const n = verts.length;
  if (n === 0) return [];

  const signedDists = verts.map((v) =>
    new Vector3().subVectors(v, planeOrigin).dot(planeNormal),
  );
  const pts: Vector3[] = [];

  for (let i = 0; i < n; i++) {
    const v0 = verts[i];
    const s0 = signedDists[i];
    if (Math.abs(s0) <= PLANE_TOUCH_EPS) {
      pts.push(v0.clone());
    }

    if (n === 1) continue;
    const j = (i + 1) % n;
    if (n === 2 && i === 1) continue;

    const v1 = verts[j];
    const s1 = signedDists[j];

    if ((s0 < 0 && s1 > 0) || (s0 > 0 && s1 < 0)) {
      const t = s0 / (s0 - s1);
      pts.push(new Vector3().lerpVectors(v0, v1, t));
    }
  }

  return pts;
}

function extremeSegmentAlongDir(
  points: Vector3[],
  dir: Vector3,
): [Vector3, Vector3] {
  let minProj = Infinity;
  let maxProj = -Infinity;
  let minPt = points[0];
  let maxPt = points[0];

  for (const p of points) {
    const proj = p.dot(dir);
    if (proj < minProj) {
      minProj = proj;
      minPt = p;
    }
    if (proj > maxProj) {
      maxProj = proj;
      maxPt = p;
    }
  }

  return [minPt, maxPt];
}

function buildPlaneBasis(normal: Vector3): [Vector3, Vector3] {
  const ref =
    Math.abs(normal.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  const u = new Vector3().crossVectors(ref, normal).normalize();
  const v = new Vector3().crossVectors(normal, u).normalize();
  return [u, v];
}

function signedArea2D(poly: Vec2[]): number {
  let area2 = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area2 += a.x * b.y - b.x * a.y;
  }
  return 0.5 * area2;
}

function cross2D(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

/**
 * Clips a CCW 2D convex polygon `subject` against a CCW 2D convex polygon `clip`
 * using Sutherland-Hodgman half-plane clipping.
 */
function clipConvexPolygon2D(subject: Vec2[], clip: Vec2[]): Vec2[] {
  let output = subject.slice();

  for (let i = 0; i < clip.length; i++) {
    if (output.length === 0) break;
    const a = clip[i];
    const b = clip[(i + 1) % clip.length];
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const abLen = Math.hypot(abx, aby);
    if (abLen <= EPSILON) continue;

    const input = output;
    output = [];

    const signedSide = (p: Vec2): number =>
      cross2D(abx, aby, p.x - a.x, p.y - a.y) / abLen;

    for (let j = 0; j < input.length; j++) {
      const s = input[j];
      const e = input[(j + 1) % input.length];
      const sDist = signedSide(s);
      const eDist = signedSide(e);
      const sIn = sDist >= -POINT_IN_POLY_EPS;
      const eIn = eDist >= -POINT_IN_POLY_EPS;

      if (eIn) {
        if (!sIn) {
          const denom = sDist - eDist;
          if (Math.abs(denom) > EPSILON) {
            const t = clamp01(sDist / denom);
            output.push({
              x: s.x + t * (e.x - s.x),
              y: s.y + t * (e.y - s.y),
            });
          }
        }
        output.push(e);
      } else if (sIn) {
        const denom = sDist - eDist;
        if (Math.abs(denom) > EPSILON) {
          const t = clamp01(sDist / denom);
          output.push({
            x: s.x + t * (e.x - s.x),
            y: s.y + t * (e.y - s.y),
          });
        }
      }
    }
  }

  // Deduplicate consecutive coincident vertices
  const deduped: Vec2[] = [];
  for (const p of output) {
    if (
      deduped.length === 0 ||
      Math.hypot(
        p.x - deduped[deduped.length - 1].x,
        p.y - deduped[deduped.length - 1].y,
      ) > 1e-10
    ) {
      deduped.push(p);
    }
  }
  if (
    deduped.length > 1 &&
    Math.hypot(
      deduped[0].x - deduped[deduped.length - 1].x,
      deduped[0].y - deduped[deduped.length - 1].y,
    ) <= 1e-10
  ) {
    deduped.pop();
  }

  return deduped;
}

function centroid2D(poly: Vec2[]): Vec2 {
  if (poly.length >= 3) {
    let area2 = 0;
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const k = a.x * b.y - b.x * a.y;
      area2 += k;
      cx += (a.x + b.x) * k;
      cy += (a.y + b.y) * k;
    }
    if (Math.abs(area2) > 1e-12) {
      return { x: cx / (3 * area2), y: cy / (3 * area2) };
    }
  }

  let sx = 0;
  let sy = 0;
  for (const p of poly) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / poly.length, y: sy / poly.length };
}

function getPolygonEdges(poly: WorldPolygon): Array<[Vector3, Vector3]> {
  const verts = poly.vertices;
  const n = verts.length;
  if (n === 0) {
    return [[poly.origin, poly.origin]];
  }
  if (n === 1) {
    return [[verts[0], verts[0]]];
  }
  if (n === 2) {
    return [[verts[0], verts[1]]];
  }
  const edges: Array<[Vector3, Vector3]> = [];
  for (let i = 0; i < n; i++) {
    edges.push([verts[i], verts[(i + 1) % n]]);
  }
  return edges;
}

/**
 * Computes the exact 3D minimum Euclidean distance, closest witness points, and
 * dihedral/normal angles between two convex polygon faces in world space.
 */
export function measureFaces(
  faceA: Face,
  instA: PartInstance,
  faceB: Face,
  instB: PartInstance,
): FaceMeasurement {
  const polyA = getWorldPolygon(faceA, instA);
  const polyB = getWorldPolygon(faceB, instB);

  // Angle metrics between outward normals and planes
  const rawDot = polyA.normal.dot(polyB.normal);
  const clampedDot = clamp(rawDot, -1, 1);
  const normalAngleDeg = Math.acos(clampedDot) * RAD_TO_DEG;
  const planeAngleDeg = Math.acos(clamp(Math.abs(clampedDot), 0, 1)) * RAD_TO_DEG;

  const parallelKind: FaceMeasurement['parallelKind'] =
    normalAngleDeg < PARALLEL_ANGLE_TOL_DEG
      ? 'codirectional'
      : normalAngleDeg > 180 - PARALLEL_ANGLE_TOL_DEG
        ? 'opposing'
        : 'none';

  let bestDistSq = Infinity;
  let bestA = polyA.origin.clone();
  let bestB = polyB.origin.clone();

  const consider = (a: Vector3, b: Vector3): void => {
    const dSq = a.distanceToSquared(b);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestA = a.clone();
      bestB = b.clone();
    }
  };

  let preferredCentered: { a: Vector3; b: Vector3; dist: number } | null = null;

  // Step 1: Polygon-polygon intersection (non-parallel plane-line overlap OR parallel/coplanar 2D overlap)
  const normalCross = new Vector3().crossVectors(polyA.normal, polyB.normal);
  const normalCrossLen = normalCross.length();

  if (normalCrossLen > PARALLEL_PLANE_SIN_EPS) {
    const lineDir = normalCross.divideScalar(normalCrossLen);
    const ptsA = intersectPolygonBoundaryWithPlane(
      polyA,
      polyB.origin,
      polyB.normal,
    );
    const ptsB = intersectPolygonBoundaryWithPlane(
      polyB,
      polyA.origin,
      polyA.normal,
    );

    if (ptsA.length > 0 && ptsB.length > 0) {
      const [a0, a1] = extremeSegmentAlongDir(ptsA, lineDir);
      const [b0, b1] = extremeSegmentAlongDir(ptsB, lineDir);
      const [qA, qB] = closestPointsOnSegments(a0, a1, b0, b1);
      consider(qA, qB);
      const d = qA.distanceTo(qB);
      if (d <= ZERO_DIST_SNAP_EPS) {
        preferredCentered = { a: qA, b: qB, dist: d };
      }
    }
  } else if (polyA.vertices.length >= 3 && polyB.vertices.length >= 3) {
    // Strictly parallel planes: project both convex polygons onto Plane A's 2D basis
    // and clip to find exact overlap (coplanar overlap OR centered parallel witness).
    const [u, v] = buildPlaneBasis(polyA.normal);
    const to2D = (p: Vector3): Vec2 => {
      const rel = new Vector3().subVectors(p, polyA.origin);
      return { x: rel.dot(u), y: rel.dot(v) };
    };

    const polyA2D = polyA.vertices.map(to2D);
    const polyB2D = polyB.vertices.map(to2D);
    if (signedArea2D(polyA2D) < 0) polyA2D.reverse();
    if (signedArea2D(polyB2D) < 0) polyB2D.reverse();

    const overlap2D = clipConvexPolygon2D(polyA2D, polyB2D);
    if (overlap2D.length > 0) {
      const c2 = centroid2D(overlap2D);
      const pA = polyA.origin
        .clone()
        .addScaledVector(u, c2.x)
        .addScaledVector(v, c2.y);
      const signedDistToB = new Vector3()
        .subVectors(pA, polyB.origin)
        .dot(polyB.normal);
      const pB = pA.clone().addScaledVector(polyB.normal, -signedDistToB);

      if (
        isPointInConvexPolygon(pA, polyA) &&
        isPointInConvexPolygon(pB, polyB)
      ) {
        consider(pA, pB);
        preferredCentered = { a: pA, b: pB, dist: pA.distanceTo(pB) };
      }
    }
  }

  // Step 2: Vertex-to-face orthogonal projections (both directions)
  const vertsA = polyA.vertices.length > 0 ? polyA.vertices : [polyA.origin];
  const vertsB = polyB.vertices.length > 0 ? polyB.vertices : [polyB.origin];

  if (polyB.vertices.length >= 3) {
    for (const vA of vertsA) {
      const signedDist = new Vector3()
        .subVectors(vA, polyB.origin)
        .dot(polyB.normal);
      const projB = vA.clone().addScaledVector(polyB.normal, -signedDist);
      if (isPointInConvexPolygon(projB, polyB)) {
        consider(vA, projB);
      }
    }
  }

  if (polyA.vertices.length >= 3) {
    for (const vB of vertsB) {
      const signedDist = new Vector3()
        .subVectors(vB, polyA.origin)
        .dot(polyA.normal);
      const projA = vB.clone().addScaledVector(polyA.normal, -signedDist);
      if (isPointInConvexPolygon(projA, polyA)) {
        consider(projA, vB);
      }
    }
  }

  // Step 3: All edge-to-edge 3D segment pairs
  const edgesA = getPolygonEdges(polyA);
  const edgesB = getPolygonEdges(polyB);
  for (const [a0, a1] of edgesA) {
    for (const [b0, b1] of edgesB) {
      const [qA, qB] = closestPointsOnSegments(a0, a1, b0, b1);
      consider(qA, qB);
    }
  }

  let bestDist = Math.sqrt(bestDistSq);

  // Prefer the centered parallel/intersection witness when it achieves the exact global minimum
  if (
    preferredCentered !== null &&
    preferredCentered.dist <= bestDist + CENTERED_TIE_EPS
  ) {
    bestA = preferredCentered.a;
    bestB = preferredCentered.b;
    bestDist = preferredCentered.dist;
  }

  if (bestDist <= ZERO_DIST_SNAP_EPS) {
    const mid = new Vector3().addVectors(bestA, bestB).multiplyScalar(0.5);
    const shared = toVec3(mid);
    return {
      distance: 0,
      pointA: shared,
      pointB: { ...shared },
      planeAngleDeg: cleanZero(planeAngleDeg),
      normalAngleDeg: cleanZero(normalAngleDeg),
      parallelKind,
    };
  }

  return {
    distance: cleanZero(bestDist),
    pointA: toVec3(bestA),
    pointB: toVec3(bestB),
    planeAngleDeg: cleanZero(planeAngleDeg),
    normalAngleDeg: cleanZero(normalAngleDeg),
    parallelKind,
  };
}
