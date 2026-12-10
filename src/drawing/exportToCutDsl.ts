/**
 * Pure-TypeScript 2D Drawing -> Cut DSL export engine.
 *
 * Implements:
 * 1. Planar subdivision & closed bounded CCW region extraction (with pairwise segment
 *    splitting, T-junction handling, collinear simplification, interior hole detection,
 *    and circle hit-testing).
 * 2. Convex polygon validation against Cut DSL capabilities (no curves, holes, concave
 *    slots/notches; fits within 2x2..2x12 width, <= 16' length, and ±84° miter limit).
 * 3. Exact Cut DSL synthesis (`stock`, `rip`, `trim`, `crosscut`) matching the half-space
 *    and continuous long-point anchoring conventions of `src/geometry/halfSpace.ts` and
 *    `src/dsl/evaluator.ts`, with built-in round-trip evaluation self-verification.
 */

import type {
  ConvexPart,
  DrawingConstraint,
  DrawingDocument,
  DrawingLine,
  DrawingPoint,
} from '../types.ts';
import { DEFAULT_KERF, evaluateCutScript } from '../dsl/evaluator.ts';
import type { ExternalVariable } from '../dsl/expr.ts';
import { NOMINAL_LUMBER_TABLE } from '../dsl/lumber.ts';
import { parseCutScript } from '../dsl/parser.ts';
import {
  formatDecimalInches,
  formatInches,
  isExactFractionInch,
  parseLength,
} from '../dsl/units.ts';
import {
  cloneDrawingDocument,
  evaluateConstraintValue,
  extractDrawingVariables,
  generateDrawingId,
  projectPointOntoLine,
} from './geometry.ts';
import { solveDrawing } from './solver.ts';

// ---------------------------------------------------------------------------
// Public Types
// ---------------------------------------------------------------------------

export interface Point2D {
  x: number;
  y: number;
}

export interface PlanarRegion {
  /** Simplified CCW vertices in drawing world coordinates */
  polygon: Point2D[];
  /** Unsigned polygon area in square inches */
  area: number;
  /** Area-weighted centroid in drawing world coordinates */
  centroid: Point2D;
  /** True if another bounded face or disconnected non-construction line lies strictly inside */
  hasHole: boolean;
}

export type ExportHitTarget =
  | {
      kind: 'polygon';
      region: PlanarRegion;
    }
  | {
      kind: 'circle';
      circleId: string;
      center: Point2D;
      radius: number;
      reason: string;
    };

export interface CreatedDrawingVariable {
  name: string;
  value: number;
  unit: 'length' | 'angle';
  description: string;
}

export interface DrawingExportPlan {
  dsl: string;
  updatedDrawing: DrawingDocument;
  createdVariables: CreatedDrawingVariable[];
}

export interface DrawingExportSuccess {
  ok: true;
  /** Original world CCW polygon vertices */
  polygon: Point2D[];
  /** Smallest 2x2..2x12 nominal lumber label that fits */
  stockLabel: string;
  /** Purchased standard board length in inches (96, 120, 144, 168, 192) */
  stockLengthInches: number;
  /** Standard board length label ("8'", "10'", "12'", "14'", "16'") */
  stockLengthLabel: string;
  /** Long-point length along grain in inches */
  partLength: number;
  /** Board width across grain in inches */
  partWidth: number;
  /** Board thickness in inches (1.5 for 2x dimensional lumber) */
  partThickness: number;
  /** True if the board must be ripped narrower than raw stock width */
  needsRip: boolean;
  /** Largest absolute miter angle in degrees across all cuts */
  maxMiterDeg: number;
  /** Live-linked Drawing variables (L1, A1, ...) created when analyzed with a DrawingDocument */
  createdVariables: CreatedDrawingVariable[];
  /** Updated DrawingDocument with anchored L#/A# measurements (present when analyzed with a doc) */
  updatedDrawing?: DrawingDocument;
  /** Generates clean, idiomatic Cut DSL for `partName` (parametric when analyzed with doc) */
  buildDsl: (partName: string) => string;
  /** Builds a complete parametric export plan (DSL + updatedDrawing + createdVariables) */
  buildExportPlan: (
    partName: string,
    existingCutScript: string,
    doc: DrawingDocument,
  ) => DrawingExportPlan;
}

export interface DrawingExportError {
  ok: false;
  polygon?: Point2D[];
  errorTitle: string;
  reasons: string[];
}

export type DrawingExportAnalysis = DrawingExportSuccess | DrawingExportError;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SNAP_EPS = 1e-4;
const MIN_FACE_AREA = 1e-3;
const COLLINEAR_RAD_EPS = 1e-3;
const CONCAVE_CROSS_EPS = 1e-5;
const STRICT_INSIDE_EPS = 1e-3;
const MIN_DIM_INCHES = 0.05;
const GRAIN_PARALLEL_EPS = 1e-4;
const NO_RIP_TOL = 0.01;
const ZERO_MITER_DEG = 0.05;
const MAX_MITER_DEG = 84;
const MAX_STOCK_WIDTH = 11.25;
const MAX_STOCK_LENGTH = 192;
const PART_THICKNESS = 1.5;

const CIRCLE_UNSUPPORTED_REASON =
  'Curved shapes (circles) are not supported in the Cut DSL yet.';

const EXPORT_STOCK_LABELS = [
  '2x2',
  '2x3',
  '2x4',
  '2x6',
  '2x8',
  '2x10',
  '2x12',
] as const;

const STANDARD_STOCK_LENGTHS: ReadonlyArray<{ inches: number; label: string }> = [
  { inches: 96, label: "8'" },
  { inches: 120, label: "10'" },
  { inches: 144, label: "12'" },
  { inches: 168, label: "14'" },
  { inches: 192, label: "16'" },
];

const RESERVED_DSL_KEYWORDS = new Set([
  'stock',
  'select',
  'roll',
  'trim',
  'crosscut',
  'rip',
  'from',
  'miter',
  'bevel',
  'as',
]);

const VALID_PART_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/;

// ---------------------------------------------------------------------------
// 2D Geometry Helpers
// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function dist2D(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function pointToSegmentDistance(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-18) {
    return dist2D(p, a);
  }
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function signedPolygonArea(poly: readonly Point2D[]): number {
  const n = poly.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return 0.5 * sum;
}

function polygonCentroid(poly: readonly Point2D[]): Point2D {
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

function minDistanceToPolygonBoundary(p: Point2D, poly: readonly Point2D[]): number {
  const n = poly.length;
  if (n === 0) return Infinity;
  let minD = Infinity;
  for (let i = 0; i < n; i++) {
    const d = pointToSegmentDistance(p, poly[i], poly[(i + 1) % n]);
    if (d < minD) minD = d;
  }
  return minD;
}

/**
 * Ray-casting point-in-polygon test (works for both convex and concave simple polygons).
 */
function pointInPolygonRayCast(p: Point2D, poly: readonly Point2D[]): boolean {
  const n = poly.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;

    const intersects =
      yi > p.y !== yj > p.y &&
      p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointInPolygonInclusive(p: Point2D, poly: readonly Point2D[], eps: number = SNAP_EPS): boolean {
  if (minDistanceToPolygonBoundary(p, poly) <= eps) {
    return true;
  }
  return pointInPolygonRayCast(p, poly);
}

function pointStrictlyInsidePolygon(
  p: Point2D,
  poly: readonly Point2D[],
  eps: number = STRICT_INSIDE_EPS,
): boolean {
  if (minDistanceToPolygonBoundary(p, poly) <= eps) {
    return false;
  }
  return pointInPolygonRayCast(p, poly);
}

/**
 * True when circle boundary S(center, radius) has at least one point strictly inside `poly`.
 * By the Intermediate Value Theorem on the connected open interior of a simple polygon,
 * S(c, r) intersects interior(P) iff dMin(c, P) < r < dMax(c, P).
 */
function circleBoundaryIntersectsPolygonInterior(
  center: Point2D,
  radius: number,
  poly: readonly Point2D[],
): boolean {
  if (radius <= SNAP_EPS || poly.length < 3) return false;
  const dMin = pointInPolygonInclusive(center, poly, SNAP_EPS)
    ? 0
    : minDistanceToPolygonBoundary(center, poly);
  let dMax = 0;
  for (const v of poly) {
    const d = dist2D(center, v);
    if (d > dMax) dMax = d;
  }
  return radius > dMin + SNAP_EPS && radius < dMax - SNAP_EPS;
}

/**
 * Simplify consecutive collinear vertices (forward turn angle < COLLINEAR_RAD_EPS)
 * and near-duplicate adjacent vertices.
 */
function simplifyCollinearVertices(rawPoly: readonly Point2D[]): Point2D[] {
  let pts = rawPoly.map((p) => ({ x: p.x, y: p.y }));

  // Remove adjacent duplicate vertices
  const deduped: Point2D[] = [];
  for (const p of pts) {
    if (deduped.length === 0 || dist2D(deduped[deduped.length - 1], p) > 1e-6) {
      deduped.push(p);
    }
  }
  while (deduped.length > 1 && dist2D(deduped[0], deduped[deduped.length - 1]) <= 1e-6) {
    deduped.pop();
  }
  pts = deduped;

  let changed = true;
  while (changed && pts.length >= 3) {
    changed = false;
    const nextPts: Point2D[] = [];
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const prev = pts[(i - 1 + n) % n];
      const curr = pts[i];
      const next = pts[(i + 1) % n];

      const d1x = curr.x - prev.x;
      const d1y = curr.y - prev.y;
      const d2x = next.x - curr.x;
      const d2y = next.y - curr.y;
      const l1 = Math.hypot(d1x, d1y);
      const l2 = Math.hypot(d2x, d2y);

      if (l1 <= 1e-7 || l2 <= 1e-7) {
        changed = true;
        continue;
      }

      const dot = d1x * d2x + d1y * d2y;
      const cross = d1x * d2y - d1y * d2x;
      const turnAngle = Math.abs(Math.atan2(cross, dot));
      if (turnAngle < COLLINEAR_RAD_EPS) {
        changed = true;
        continue;
      }
      nextPts.push(curr);
    }
    pts = nextPts;
  }

  return pts;
}

// ---------------------------------------------------------------------------
// 1. Planar Subdivision & Closed Region Detection
// ---------------------------------------------------------------------------

interface RawSegment {
  a: Point2D;
  b: Point2D;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  len: number;
}

interface UndirectedEdge {
  u: number;
  v: number;
}

/**
 * Spatial hash deduplicator for 2D vertices within `SNAP_EPS`.
 */
class VertexDeduplicator {
  readonly vertices: Point2D[] = [];
  private readonly grid = new Map<string, number[]>();
  private readonly cellSize: number;
  private readonly epsSq: number;

  constructor(eps: number = SNAP_EPS) {
    this.cellSize = eps;
    this.epsSq = eps * eps;
  }

  private cellKey(cx: number, cy: number): string {
    return `${cx},${cy}`;
  }

  getOrAdd(p: Point2D): number {
    const cx = Math.floor(p.x / this.cellSize);
    const cy = Math.floor(p.y / this.cellSize);

    let bestIdx = -1;
    let bestDistSq = this.epsSq;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = this.grid.get(this.cellKey(cx + dx, cy + dy));
        if (!bucket) continue;
        for (const idx of bucket) {
          const v = this.vertices[idx];
          const dSq = (v.x - p.x) * (v.x - p.x) + (v.y - p.y) * (v.y - p.y);
          if (dSq <= bestDistSq) {
            bestDistSq = dSq;
            bestIdx = idx;
          }
        }
      }
    }

    if (bestIdx !== -1) {
      return bestIdx;
    }

    const idx = this.vertices.length;
    this.vertices.push({ x: p.x, y: p.y });
    const key = this.cellKey(cx, cy);
    const bucket = this.grid.get(key);
    if (bucket) {
      bucket.push(idx);
    } else {
      this.grid.set(key, [idx]);
    }
    return idx;
  }
}

/**
 * Extracts all minimal bounded CCW planar regions formed by non-construction lines
 * in `doc`, splitting segments at pairwise intersections and T-junctions, simplifying
 * collinear consecutive vertices, and flagging faces that contain interior holes.
 */
export function extractPlanarRegions(doc: DrawingDocument): PlanarRegion[] {
  const pointMap = new Map<string, Point2D>();
  for (const pt of doc.points) {
    pointMap.set(pt.id, { x: pt.x, y: pt.y });
  }

  // 1. Collect non-construction line segments
  const segments: RawSegment[] = [];
  for (const line of doc.lines) {
    if (line.construction) continue;
    const p1 = pointMap.get(line.p1Id);
    const p2 = pointMap.get(line.p2Id);
    if (!p1 || !p2) continue;
    const len = dist2D(p1, p2);
    if (len <= SNAP_EPS) continue;
    segments.push({
      a: p1,
      b: p2,
      minX: Math.min(p1.x, p2.x),
      maxX: Math.max(p1.x, p2.x),
      minY: Math.min(p1.y, p2.y),
      maxY: Math.max(p1.y, p2.y),
      len,
    });
  }

  if (segments.length < 3) {
    return [];
  }

  // 2. Pairwise splitting at intersections, T-junctions, and collinear overlaps
  const splits: number[][] = segments.map(() => [0, 1]);

  const tryProjectEndpoint = (segIdx: number, pt: Point2D): void => {
    const seg = segments[segIdx];
    const dx = seg.b.x - seg.a.x;
    const dy = seg.b.y - seg.a.y;
    const lenSq = dx * dx + dy * dy;
    const tRaw = ((pt.x - seg.a.x) * dx + (pt.y - seg.a.y) * dy) / lenSq;
    const tEps = SNAP_EPS / seg.len;
    if (tRaw < -tEps || tRaw > 1 + tEps) return;
    const tc = clamp(tRaw, 0, 1);
    const px = seg.a.x + tc * dx;
    const py = seg.a.y + tc * dy;
    if (Math.hypot(pt.x - px, pt.y - py) <= SNAP_EPS) {
      splits[segIdx].push(tc);
    }
  };

  for (let i = 0; i < segments.length; i++) {
    const s1 = segments[i];
    const d1x = s1.b.x - s1.a.x;
    const d1y = s1.b.y - s1.a.y;

    for (let j = i + 1; j < segments.length; j++) {
      const s2 = segments[j];
      if (
        s1.maxX + SNAP_EPS < s2.minX ||
        s2.maxX + SNAP_EPS < s1.minX ||
        s1.maxY + SNAP_EPS < s2.minY ||
        s2.maxY + SNAP_EPS < s1.minY
      ) {
        continue;
      }

      // Check T-junctions & collinear overlaps
      tryProjectEndpoint(i, s2.a);
      tryProjectEndpoint(i, s2.b);
      tryProjectEndpoint(j, s1.a);
      tryProjectEndpoint(j, s1.b);

      // Check proper / near-proper segment-segment intersection
      const d2x = s2.b.x - s2.a.x;
      const d2y = s2.b.y - s2.a.y;
      const cross = d1x * d2y - d1y * d2x;
      if (Math.abs(cross) > 1e-9 * s1.len * s2.len) {
        const acx = s2.a.x - s1.a.x;
        const acy = s2.a.y - s1.a.y;
        const t = (acx * d2y - acy * d2x) / cross;
        const u = (acx * d1y - acy * d1x) / cross;
        const tEps = SNAP_EPS / s1.len;
        const uEps = SNAP_EPS / s2.len;
        if (t >= -tEps && t <= 1 + tEps && u >= -uEps && u <= 1 + uEps) {
          const tc = clamp(t, 0, 1);
          const uc = clamp(u, 0, 1);
          const p1x = s1.a.x + tc * d1x;
          const p1y = s1.a.y + tc * d1y;
          const p2x = s2.a.x + uc * d2x;
          const p2y = s2.a.y + uc * d2y;
          if (Math.hypot(p1x - p2x, p1y - p2y) <= SNAP_EPS) {
            splits[i].push(tc);
            splits[j].push(uc);
          }
        }
      }
    }
  }

  // 3. Deduplicate vertices and build unique elementary edges
  const dedup = new VertexDeduplicator(SNAP_EPS);
  const edgeKeys = new Set<string>();
  const allEdges: UndirectedEdge[] = [];

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const ts = splits[i].sort((a, b) => a - b);
    const tEps = SNAP_EPS / seg.len;
    const uniqueTs: number[] = [];
    for (const t of ts) {
      if (uniqueTs.length === 0 || t - uniqueTs[uniqueTs.length - 1] > tEps) {
        uniqueTs.push(t);
      }
    }
    if (uniqueTs.length === 0 || 1 - uniqueTs[uniqueTs.length - 1] > tEps * 0.5) {
      uniqueTs.push(1);
    } else {
      uniqueTs[uniqueTs.length - 1] = 1;
    }

    const dx = seg.b.x - seg.a.x;
    const dy = seg.b.y - seg.a.y;

    for (let k = 0; k < uniqueTs.length - 1; k++) {
      const t0 = uniqueTs[k];
      const t1 = uniqueTs[k + 1];
      const u = dedup.getOrAdd({ x: seg.a.x + t0 * dx, y: seg.a.y + t0 * dy });
      const v = dedup.getOrAdd({ x: seg.a.x + t1 * dx, y: seg.a.y + t1 * dy });
      if (u === v) continue;
      const lo = Math.min(u, v);
      const hi = Math.max(u, v);
      const key = `${lo}:${hi}`;
      if (!edgeKeys.has(key)) {
        edgeKeys.add(key);
        allEdges.push({ u: lo, v: hi });
      }
    }
  }

  const vertices = dedup.vertices;
  if (allEdges.length < 3) {
    return [];
  }

  // 4. Iteratively prune degree-1 dangling edges for clean face tracing
  //    (keep `allEdges` intact for interior disconnected-line hole detection!)
  const adj = new Map<number, Set<number>>();
  for (const e of allEdges) {
    if (!adj.has(e.u)) adj.set(e.u, new Set());
    if (!adj.has(e.v)) adj.set(e.v, new Set());
    adj.get(e.u)!.add(e.v);
    adj.get(e.v)!.add(e.u);
  }

  const queue: number[] = [];
  for (const [v, nbrs] of adj) {
    if (nbrs.size <= 1) queue.push(v);
  }
  while (queue.length > 0) {
    const v = queue.pop()!;
    const nbrs = adj.get(v);
    if (!nbrs || nbrs.size > 1) continue;
    for (const w of nbrs) {
      const wNbrs = adj.get(w);
      if (wNbrs) {
        wNbrs.delete(v);
        if (wNbrs.size === 1) queue.push(w);
      }
    }
    nbrs.clear();
  }

  const cycleEdges: UndirectedEdge[] = [];
  for (const e of allEdges) {
    if (adj.get(e.u)?.has(e.v)) {
      cycleEdges.push(e);
    }
  }

  if (cycleEdges.length < 3) {
    return [];
  }

  // 5. Build directed half-edges sorted CCW around each vertex
  interface HalfEdge {
    id: number;
    from: number;
    to: number;
    twinId: number;
    undirectedIdx: number;
    angle: number;
  }

  const halfEdges: HalfEdge[] = [];
  const outgoing = new Map<number, HalfEdge[]>();

  for (let idx = 0; idx < cycleEdges.length; idx++) {
    const { u, v } = cycleEdges[idx];
    const pu = vertices[u];
    const pv = vertices[v];
    const id0 = halfEdges.length;
    const id1 = id0 + 1;

    const he0: HalfEdge = {
      id: id0,
      from: u,
      to: v,
      twinId: id1,
      undirectedIdx: idx,
      angle: Math.atan2(pv.y - pu.y, pv.x - pu.x),
    };
    const he1: HalfEdge = {
      id: id1,
      from: v,
      to: u,
      twinId: id0,
      undirectedIdx: idx,
      angle: Math.atan2(pu.y - pv.y, pu.x - pv.x),
    };
    halfEdges.push(he0, he1);

    if (!outgoing.has(u)) outgoing.set(u, []);
    if (!outgoing.has(v)) outgoing.set(v, []);
    outgoing.get(u)!.push(he0);
    outgoing.get(v)!.push(he1);
  }

  const posInOutgoing = new Int32Array(halfEdges.length);
  for (const list of outgoing.values()) {
    list.sort((a, b) => a.angle - b.angle);
    for (let i = 0; i < list.length; i++) {
      posInOutgoing[list[i].id] = i;
    }
  }

  // 6. Trace all minimal bounded CCW cycles (keep face interior on left -> previous CCW edge from twin)
  const visited = new Uint8Array(halfEdges.length);
  const regions: PlanarRegion[] = [];

  for (let startId = 0; startId < halfEdges.length; startId++) {
    if (visited[startId]) continue;

    const cycleHalfEdges: HalfEdge[] = [];
    const usedUndirected = new Set<number>();
    let hasBridgeSlit = false;
    let currId = startId;
    let validCycle = true;

    while (!visited[currId]) {
      visited[currId] = 1;
      const he = halfEdges[currId];
      cycleHalfEdges.push(he);
      if (usedUndirected.has(he.undirectedIdx)) {
        hasBridgeSlit = true;
      } else {
        usedUndirected.add(he.undirectedIdx);
      }

      const outList = outgoing.get(he.to);
      if (!outList || outList.length === 0) {
        validCycle = false;
        break;
      }
      const twinPos = posInOutgoing[he.twinId];
      const nextPos = (twinPos - 1 + outList.length) % outList.length;
      currId = outList[nextPos].id;

      if (cycleHalfEdges.length > halfEdges.length + 1) {
        validCycle = false;
        break;
      }
    }

    if (!validCycle || currId !== startId || cycleHalfEdges.length < 3) {
      continue;
    }

    const rawPoly = cycleHalfEdges.map((he) => vertices[he.from]);
    const rawArea = signedPolygonArea(rawPoly);
    if (rawArea <= MIN_FACE_AREA) {
      // Unbounded outer CW face or degenerate sliver
      continue;
    }

    const simplified = simplifyCollinearVertices(rawPoly);
    if (simplified.length < 3) continue;

    const area = signedPolygonArea(simplified);
    if (area <= MIN_FACE_AREA) continue;

    regions.push({
      polygon: simplified,
      area,
      centroid: polygonCentroid(simplified),
      hasHole: hasBridgeSlit,
    });
  }

  // 7. Detect interior holes:
  //    (a) another bounded face strictly inside F, OR
  //    (b) any non-construction elementary edge whose midpoint lies strictly inside F
  for (let i = 0; i < regions.length; i++) {
    const face = regions[i];
    if (face.hasHole) continue;

    // Check against other smaller bounded faces
    for (let j = 0; j < regions.length; j++) {
      if (i === j) continue;
      const other = regions[j];
      if (other.area >= face.area - MIN_FACE_AREA) continue;

      let inside = false;
      for (let k = 0; k < other.polygon.length; k++) {
        const v0 = other.polygon[k];
        const v1 = other.polygon[(k + 1) % other.polygon.length];
        if (
          pointStrictlyInsidePolygon(v0, face.polygon) ||
          pointStrictlyInsidePolygon(
            { x: (v0.x + v1.x) * 0.5, y: (v0.y + v1.y) * 0.5 },
            face.polygon,
          )
        ) {
          inside = true;
          break;
        }
      }
      if (inside) {
        face.hasHole = true;
        break;
      }
    }

    if (face.hasHole) continue;

    // Check against all elementary non-construction edges (catches disconnected lines/slits inside F)
    for (const e of allEdges) {
      const pu = vertices[e.u];
      const pv = vertices[e.v];
      const mid: Point2D = { x: (pu.x + pv.x) * 0.5, y: (pu.y + pv.y) * 0.5 };
      if (pointStrictlyInsidePolygon(mid, face.polygon)) {
        face.hasHole = true;
        break;
      }
    }
  }

  // Sort smallest area first for deterministic ordering
  regions.sort((a, b) => a.area - b.area);
  return regions;
}

/**
 * Hit-tests a click at `(worldX, worldY)` in Drawing space against closed bounded
 * polygon faces and non-construction circles.
 *
 * Picks the smallest-area bounded polygon face containing `(worldX, worldY)`.
 * Returns an explicit unsupported `{ kind: 'circle', ... }` target if the click lands
 * inside a non-construction circle with no smaller polygon face, or if a non-construction
 * circle boundary passes through the clicked polygon face.
 */
export function hitTestDrawingExportTarget(
  doc: DrawingDocument,
  worldX: number,
  worldY: number,
): ExportHitTarget | null {
  const click: Point2D = { x: worldX, y: worldY };
  const pointMap = new Map<string, Point2D>();
  for (const pt of doc.points) {
    pointMap.set(pt.id, { x: pt.x, y: pt.y });
  }

  // Resolve non-construction circles
  const activeCircles: Array<{ id: string; center: Point2D; radius: number }> = [];
  for (const c of doc.circles) {
    if (c.construction) continue;
    const center = pointMap.get(c.centerId);
    if (!center || !Number.isFinite(c.radius) || c.radius <= SNAP_EPS) continue;
    activeCircles.push({ id: c.id, center, radius: c.radius });
  }

  // Find smallest-area bounded polygon face containing click
  const regions = extractPlanarRegions(doc);
  let bestRegion: PlanarRegion | null = null;
  for (const region of regions) {
    if (pointInPolygonInclusive(click, region.polygon, SNAP_EPS)) {
      if (!bestRegion || region.area < bestRegion.area) {
        bestRegion = region;
      }
    }
  }

  // Find smallest-radius non-construction circle containing click
  let bestCircle: { id: string; center: Point2D; radius: number } | null = null;
  for (const c of activeCircles) {
    if (dist2D(click, c.center) <= c.radius + SNAP_EPS) {
      if (!bestCircle || c.radius < bestCircle.radius) {
        bestCircle = c;
      }
    }
  }

  if (bestRegion) {
    // If a non-construction circle boundary passes through the clicked face, report unsupported circle
    for (const c of activeCircles) {
      if (circleBoundaryIntersectsPolygonInterior(c.center, c.radius, bestRegion.polygon)) {
        return {
          kind: 'circle',
          circleId: c.id,
          center: c.center,
          radius: c.radius,
          reason: CIRCLE_UNSUPPORTED_REASON,
        };
      }
    }
    // Also check if a smaller circle contains the click (safety net alongside boundary check)
    if (bestCircle && Math.PI * bestCircle.radius * bestCircle.radius < bestRegion.area) {
      return {
        kind: 'circle',
        circleId: bestCircle.id,
        center: bestCircle.center,
        radius: bestCircle.radius,
        reason: CIRCLE_UNSUPPORTED_REASON,
      };
    }
    return {
      kind: 'polygon',
      region: bestRegion,
    };
  }

  if (bestCircle) {
    return {
      kind: 'circle',
      circleId: bestCircle.id,
      center: bestCircle.center,
      radius: bestCircle.radius,
      reason: CIRCLE_UNSUPPORTED_REASON,
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// 2. Formatting Helpers for Generated Cut DSL
// ---------------------------------------------------------------------------

function formatDslLength(value: number): string {
  if (!Number.isFinite(value) || Math.abs(value) < 5e-4) {
    return '0"';
  }
  if (isExactFractionInch(value)) {
    return formatInches(value);
  }
  return formatDecimalInches(value);
}

function formatDslAngle(deg: number): string {
  if (!Number.isFinite(deg) || Math.abs(deg) < ZERO_MITER_DEG) {
    return '0';
  }
  // Use 3 decimal places for steep angles (> 65°) to keep tan(α) accuracy tight
  const scale = Math.abs(deg) > 65 ? 1000 : 100;
  const rounded = Math.round(deg * scale) / scale;
  const cleaned = Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
  return `${cleaned}`;
}

function formatReadableInch(value: number): string {
  if (isExactFractionInch(value)) {
    return formatInches(value);
  }
  return formatDecimalInches(value, 2);
}

// ---------------------------------------------------------------------------
// 3. 2D Stock-Space Polygon Clipping (for exact running bbox tracking)
// ---------------------------------------------------------------------------

interface StockPoint2D {
  x: number;
  z: number;
}

function computeStockBbox(poly: readonly StockPoint2D[]): {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  return { minX, maxX, minZ, maxZ };
}

/**
 * Clips a 2D convex polygon in stock `(x, z)` coordinates by half-space `nx*x + nz*z <= d`.
 */
function clipStockPolyByHalfSpace(
  poly: readonly StockPoint2D[],
  nx: number,
  nz: number,
  d: number,
): StockPoint2D[] {
  const n = poly.length;
  if (n < 3) return [];

  const eps = 1e-7;
  const out: StockPoint2D[] = [];
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const sa = nx * a.x + nz * a.z - d;
    const sb = nx * b.x + nz * b.z - d;
    const inA = sa <= eps;
    const inB = sb <= eps;

    if (inA && inB) {
      out.push(b);
    } else if (inA && !inB) {
      const t = -sa / (sb - sa);
      out.push({ x: a.x + t * (b.x - a.x), z: a.z + t * (b.z - a.z) });
    } else if (!inA && inB) {
      const t = -sa / (sb - sa);
      out.push({ x: a.x + t * (b.x - a.x), z: a.z + t * (b.z - a.z) });
      out.push(b);
    }
  }

  // Deduplicate adjacent points
  const deduped: StockPoint2D[] = [];
  for (const p of out) {
    if (
      deduped.length === 0 ||
      Math.hypot(p.x - deduped[deduped.length - 1].x, p.z - deduped[deduped.length - 1].z) > 1e-6
    ) {
      deduped.push(p);
    }
  }
  while (
    deduped.length > 1 &&
    Math.hypot(deduped[0].x - deduped[deduped.length - 1].x, deduped[0].z - deduped[deduped.length - 1].z) <= 1e-6
  ) {
    deduped.pop();
  }
  return deduped;
}

function anchorCutPlane2D(
  bbox: { minZ: number; maxZ: number },
  nx: number,
  nz: number,
  targetX: number,
): number {
  return Math.min(nx * targetX + nz * bbox.minZ, nx * targetX + nz * bbox.maxZ);
}

// ---------------------------------------------------------------------------
// 4. Cut Synthesis & Round-Trip Verification
// ---------------------------------------------------------------------------

interface ClassifiedEdge {
  polyEdgeIndex: number;
  side: 'left' | 'right';
  nx: number;
  nz: number;
  d: number;
  midX: number;
  midZ: number;
  miterDeg: number;
  targetX: number;
}

type SynthesizedCutCommand =
  | {
      kind: 'rip';
      widthValue: number;
      widthStr: string;
      target: 'strip' | 'part';
      selectAfter: boolean;
    }
  | {
      kind: 'trim';
      end: 'left' | 'right';
      distValue: number;
      distStr: string;
      miterDeg: number;
      miterStr: string | null;
      polyEdgeIndex: number;
    }
  | {
      kind: 'crosscut';
      distValue: number;
      distStr: string;
      miterDeg: number;
      miterStr: string | null;
      selectAfter: boolean;
      polyEdgeIndex: number | null;
    };

interface OrientationCandidate {
  polygon: Point2D[];
  u: Point2D;
  v: Point2D;
  uCoords: number[];
  vCoords: number[];
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
  backGrainEdgeIndices: number[];
  frontGrainEdgeIndices: number[];
  stockLabel: string;
  stockWidth: number;
  stockLengthInches: number;
  stockLengthLabel: string;
  stockLenSuffix: string;
  stockNeedsName: boolean;
  partLength: number;
  partWidth: number;
  needsRip: boolean;
  maxMiterDeg: number;
  cutCommandCount: number;
  alignedEdgeLength: number;
  backEdgeLength: number;
  mappedPoly: StockPoint2D[];
  commands: SynthesizedCutCommand[];
  buildDsl: (partName: string) => string;
}

/**
 * Checks whether a CCW polygon is strictly convex (no reflex vertex > 180°).
 */
function isConvexCCWPolygon(poly: readonly Point2D[]): boolean {
  const n = poly.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n];
    const curr = poly[i];
    const next = poly[(i + 1) % n];
    const e1x = curr.x - prev.x;
    const e1y = curr.y - prev.y;
    const e2x = next.x - curr.x;
    const e2y = next.y - curr.y;
    const cross = e1x * e2y - e1y * e2x;
    if (cross < -CONCAVE_CROSS_EPS) {
      return false;
    }
    const lenProd = Math.hypot(e1x, e1y) * Math.hypot(e2x, e2y);
    if (lenProd > 1e-12 && cross / lenProd < -1e-4) {
      return false;
    }
  }
  return true;
}

/**
 * Picks the smallest 2x2..2x12 nominal lumber size that can produce width `W`
 * (either directly with no rip within `NO_RIP_TOL`, or ripped with `DEFAULT_KERF` clearance).
 */
function selectStockProfileForWidth(
  W: number,
): { label: string; width: number; needsRip: boolean } | null {
  for (const label of EXPORT_STOCK_LABELS) {
    const dims = NOMINAL_LUMBER_TABLE[label];
    if (!dims) continue;
    const sw = dims.width;
    if (W > sw + 1e-3) continue;
    const needsRip = Math.abs(W - sw) > NO_RIP_TOL;
    if (!needsRip) {
      return { label, width: sw, needsRip: false };
    }
    // Rip requires leaving a non-empty offcut after kerf
    if (W <= sw - DEFAULT_KERF - 0.002) {
      return { label, width: sw, needsRip: true };
    }
  }
  return null;
}

function selectStandardLength(
  minLengthNeeded: number,
): { inches: number; label: string; index: number } | null {
  for (let i = 0; i < STANDARD_STOCK_LENGTHS.length; i++) {
    const entry = STANDARD_STOCK_LENGTHS[i];
    if (minLengthNeeded <= entry.inches + 1e-3) {
      return { ...entry, index: i };
    }
  }
  return null;
}

/**
 * Extracts the top-down `(x, z)` polygon from the `+Y` top face of a `ConvexPart`
 * and shifts it to origin `(0, 0)` for exact shape comparison.
 */
function extractPartTopDownPolygon(part: ConvexPart): {
  poly: StockPoint2D[];
  area: number;
} | null {
  const topFace = part.faces.find((f) => f.normal.y > 0.99);
  if (!topFace || topFace.vertices.length < 3) return null;

  let minX = Infinity;
  let minZ = Infinity;
  for (const v of topFace.vertices) {
    if (v.x < minX) minX = v.x;
    if (v.z < minZ) minZ = v.z;
  }

  const poly: StockPoint2D[] = topFace.vertices.map((v) => ({
    x: v.x - minX,
    z: v.z - minZ,
  }));

  const area = Math.abs(
    signedPolygonArea(poly.map((p) => ({ x: p.x, y: p.z }))),
  );
  return { poly, area };
}

/**
 * Verifies that two 2D polygons in `[0, L] × [0, W]` match within tolerance `tol`
 * (every vertex of A lies within `tol` of B and vice versa), catching any mirror flip
 * or miter angle sign inversion.
 */
function polygonsMatchInStockSpace(
  expected: readonly StockPoint2D[],
  actual: readonly StockPoint2D[],
  tol: number = 0.025,
): boolean {
  const expectedPts: Point2D[] = expected.map((p) => ({ x: p.x, y: p.z }));
  const actualPts: Point2D[] = actual.map((p) => ({ x: p.x, y: p.z }));

  // Ensure both are inside/on each other within `tol`
  for (const p of actualPts) {
    if (!pointInPolygonInclusive(p, expectedPts, tol)) {
      return false;
    }
  }
  for (const p of expectedPts) {
    if (!pointInPolygonInclusive(p, actualPts, tol)) {
      return false;
    }
  }
  return true;
}

/**
 * Synthesizes a candidate Cut DSL plan for a given grain direction `u` (unit vector in drawing space).
 */
function evaluateOrientationCandidate(
  polygon: readonly Point2D[],
  u: Point2D,
): {
  W: number;
  L: number;
  maxMiterDeg: number;
  candidate: OrientationCandidate | null;
} {
  // v = +90° CCW from u in drawing space -> z = maxV - dot(p, v) preserves visual orientation
  const v: Point2D = { x: -u.y, y: u.x };

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;

  const uCoords = new Array<number>(polygon.length);
  const vCoords = new Array<number>(polygon.length);
  for (let i = 0; i < polygon.length; i++) {
    const pu = polygon[i].x * u.x + polygon[i].y * u.y;
    const pv = polygon[i].x * v.x + polygon[i].y * v.y;
    uCoords[i] = pu;
    vCoords[i] = pv;
    if (pu < minU) minU = pu;
    if (pu > maxU) maxU = pu;
    if (pv < minV) minV = pv;
    if (pv > maxV) maxV = pv;
  }

  const L = maxU - minU;
  const W = maxV - minV;

  const mappedPoly: StockPoint2D[] = new Array(polygon.length);
  for (let i = 0; i < polygon.length; i++) {
    mappedPoly[i] = {
      x: uCoords[i] - minU,
      z: maxV - vCoords[i],
    };
  }

  // Classify every edge in stock (x, z) space
  // For CCW drawing vertices mapped to (x, z) with z inverted, outward normal of q_i -> q_{i+1} is (-dz, +dx) / len
  const leftEdges: ClassifiedEdge[] = [];
  const rightEdges: ClassifiedEdge[] = [];
  const backGrainEdgeIndices: number[] = [];
  const frontGrainEdgeIndices: number[] = [];
  let maxMiterDeg = 0;
  let alignedEdgeLength = 0;
  let backEdgeLength = 0;

  for (let i = 0; i < mappedPoly.length; i++) {
    const a = mappedPoly[i];
    const b = mappedPoly[(i + 1) % mappedPoly.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len <= 1e-7) continue;

    const nx = -dz / len;
    const nz = dx / len;
    const d = nx * a.x + nz * a.z;

    if (Math.abs(nx) <= GRAIN_PARALLEL_EPS) {
      alignedEdgeLength += len;
      if (nz < 0) {
        backEdgeLength += len;
        backGrainEdgeIndices.push(i);
      } else {
        frontGrainEdgeIndices.push(i);
      }
      continue;
    }

    const midX = (a.x + b.x) * 0.5;
    const midZ = (a.z + b.z) * 0.5;

    if (nx < 0) {
      const miterDeg = (Math.atan2(nz, -nx) * 180) / Math.PI;
      if (Math.abs(miterDeg) > maxMiterDeg) maxMiterDeg = Math.abs(miterDeg);
      const targetX = (d - Math.min(0, nz * W)) / nx;
      leftEdges.push({ polyEdgeIndex: i, side: 'left', nx, nz, d, midX, midZ, miterDeg, targetX });
    } else {
      const miterDeg = (Math.atan2(-nz, nx) * 180) / Math.PI;
      if (Math.abs(miterDeg) > maxMiterDeg) maxMiterDeg = Math.abs(miterDeg);
      const targetX = (d - Math.min(0, nz * W)) / nx;
      rightEdges.push({ polyEdgeIndex: i, side: 'right', nx, nz, d, midX, midZ, miterDeg, targetX });
    }
  }

  // Validate hard limits for this orientation
  if (
    W < MIN_DIM_INCHES ||
    L < MIN_DIM_INCHES ||
    W > MAX_STOCK_WIDTH + 1e-3 ||
    L > MAX_STOCK_LENGTH + 1e-3 ||
    maxMiterDeg > MAX_MITER_DEG + 1e-6
  ) {
    return { W, L, maxMiterDeg, candidate: null };
  }

  const stockChoice = selectStockProfileForWidth(W);
  if (!stockChoice) {
    return { W, L, maxMiterDeg, candidate: null };
  }

  const initialLenChoice = selectStandardLength(L);
  if (!initialLenChoice) {
    return { W, L, maxMiterDeg, candidate: null };
  }

  // Effective board width in evaluator (matches raw stock width if no rip, or parsed rip width)
  const ripWidthStr = stockChoice.needsRip ? formatDslLength(W) : '';
  const effectiveW = stockChoice.needsRip
    ? parseLength(ripWidthStr)
    : stockChoice.width;

  // Recompute targetX against `effectiveW` so anchoring matches evaluator.ts precisely
  const recalcTargetX = (e: ClassifiedEdge): number =>
    (e.d - Math.min(0, e.nz * effectiveW)) / e.nx;

  const leftCuts = leftEdges
    .map((e) => ({ ...e, targetX: recalcTargetX(e) }))
    .filter((e) => !(Math.abs(e.miterDeg) < ZERO_MITER_DEG && Math.abs(e.targetX) < 1e-3))
    .sort((a, b) => b.targetX - a.targetX);

  const rightCuts = rightEdges
    .map((e) => ({ ...e, targetX: recalcTargetX(e) }))
    .sort((a, b) => a.targetX - b.targetX);

  // Determine stock length and whether to use full board (`as <partName>`) or `crosscut`
  let lenChoice = initialLenChoice;
  let useFullStock = false;

  if (L >= lenChoice.inches - DEFAULT_KERF - 1e-3) {
    if (Math.abs(L - lenChoice.inches) <= NO_RIP_TOL) {
      // Exact standard length (e.g., 8' = 96") -> use full stock without crosscut
      useFullStock = true;
    } else if (lenChoice.index + 1 < STANDARD_STOCK_LENGTHS.length) {
      // Within kerf of standard length -> bump to next standard length for clean crosscut
      const next = STANDARD_STOCK_LENGTHS[lenChoice.index + 1];
      lenChoice = { ...next, index: lenChoice.index + 1 };
    } else {
      // Near 16' max (e.g., 191.95"): use 16' stock + trim right (trim allows < kerf sliver)
      useFullStock = true;
    }
  }

  const S = lenChoice.inches;

  // Decide if primary right cut can be used directly as the crosscut, or if we need
  // a square crosscut at L first (e.g., pointed spear tip whose miter plane extends past S).
  let primaryRightIsCrosscut = false;
  if (!useFullStock && rightCuts.length > 0) {
    const primary = rightCuts[0];
    const rad = (primary.miterDeg * Math.PI) / 180;
    const remMargin =
      (S - primary.targetX) * Math.cos(rad) + effectiveW * Math.abs(Math.sin(rad));
    if (primary.targetX > 1e-3 && remMargin > DEFAULT_KERF + 0.02) {
      primaryRightIsCrosscut = true;
    }
  }

  // Synthesize command sequence while tracking running 2D polygon bbox
  // so multi-cut dog-ears have exact evaluator-matched trim offsets!
  const commands: SynthesizedCutCommand[] = [];

  // Start with the 2D top-down stock rectangle [0, S] x [0, effectiveW]
  let currentPoly: StockPoint2D[] = [
    { x: 0, z: 0 },
    { x: S, z: 0 },
    { x: S, z: effectiveW },
    { x: 0, z: effectiveW },
  ];

  // Determine right-side trims needed after stock/rip/crosscut
  const rightTrimsToEmit: ClassifiedEdge[] = useFullStock
    ? rightCuts.filter(
        (e) => !(Math.abs(e.miterDeg) < ZERO_MITER_DEG && Math.abs(e.targetX - S) <= NO_RIP_TOL),
      )
    : primaryRightIsCrosscut
      ? rightCuts.slice(1)
      : rightCuts;

  const hasPostRipCuts =
    leftCuts.length > 0 || !useFullStock || rightTrimsToEmit.length > 0;

  if (stockChoice.needsRip) {
    commands.push({
      kind: 'rip',
      widthValue: W,
      widthStr: ripWidthStr,
      target: useFullStock ? 'part' : 'strip',
      selectAfter: hasPostRipCuts,
    });
  }

  const applyLeftTrim = (edge: ClassifiedEdge): void => {
    const bbox = computeStockBbox(currentPoly);
    const miterStr =
      Math.abs(edge.miterDeg) >= ZERO_MITER_DEG
        ? formatDslAngle(edge.miterDeg)
        : null;
    const usedAngleRad = ((miterStr ? Number(miterStr) : 0) * Math.PI) / 180;
    const nx = -Math.cos(usedAngleRad);
    const nz = Math.sin(usedAngleRad);

    // Anchor the rounded normal at the edge midpoint so rounding error never scales with board length
    const dRounded = nx * edge.midX + nz * edge.midZ;
    const targetX = (dRounded - Math.min(nz * bbox.minZ, nz * bbox.maxZ)) / nx;
    let dist = targetX - bbox.minX;
    if (Math.abs(dist) < 5e-4) dist = 0;
    // Parser forbids negative trim distance without a miter angle
    if (dist < 0 && !miterStr) dist = 0;

    const distStr = formatDslLength(dist);
    const parsedDist = parseLength(distStr);
    const evalTargetX = bbox.minX + parsedDist;
    const dKeep = anchorCutPlane2D(bbox, nx, nz, evalTargetX);
    currentPoly = clipStockPolyByHalfSpace(currentPoly, nx, nz, dKeep);

    commands.push({
      kind: 'trim',
      end: 'left',
      distValue: dist,
      distStr,
      miterDeg: edge.miterDeg,
      miterStr,
      polyEdgeIndex: edge.polyEdgeIndex,
    });
  };

  const applyRightTrim = (edge: ClassifiedEdge): void => {
    const bbox = computeStockBbox(currentPoly);
    const miterStr =
      Math.abs(edge.miterDeg) >= ZERO_MITER_DEG
        ? formatDslAngle(edge.miterDeg)
        : null;
    const usedAngleRad = ((miterStr ? Number(miterStr) : 0) * Math.PI) / 180;
    const nx = Math.cos(usedAngleRad);
    const nz = -Math.sin(usedAngleRad);

    const dRounded = nx * edge.midX + nz * edge.midZ;
    const targetX = (dRounded - Math.min(nz * bbox.minZ, nz * bbox.maxZ)) / nx;
    let dist = bbox.maxX - targetX;
    if (Math.abs(dist) < 5e-4) dist = 0;
    if (dist < 0 && !miterStr) dist = 0;

    const distStr = formatDslLength(dist);
    const parsedDist = parseLength(distStr);
    const evalTargetX = bbox.maxX - parsedDist;
    const dKeep = anchorCutPlane2D(bbox, nx, nz, evalTargetX);
    currentPoly = clipStockPolyByHalfSpace(currentPoly, nx, nz, dKeep);

    commands.push({
      kind: 'trim',
      end: 'right',
      distValue: dist,
      distStr,
      miterDeg: edge.miterDeg,
      miterStr,
      polyEdgeIndex: edge.polyEdgeIndex,
    });
  };

  // 1. Apply left trims
  for (const lc of leftCuts) {
    applyLeftTrim(lc);
    if (currentPoly.length < 3) {
      return { W, L, maxMiterDeg, candidate: null };
    }
  }

  // 2. Apply crosscut (when not using full stock)
  if (!useFullStock) {
    const bbox = computeStockBbox(currentPoly);
    const selectAfter = rightTrimsToEmit.length > 0;

    if (primaryRightIsCrosscut) {
      const primary = rightCuts[0];
      const miterStr =
        Math.abs(primary.miterDeg) >= ZERO_MITER_DEG
          ? formatDslAngle(primary.miterDeg)
          : null;
      const usedAngleRad = ((miterStr ? Number(miterStr) : 0) * Math.PI) / 180;
      const nx = Math.cos(usedAngleRad);
      const nz = -Math.sin(usedAngleRad);
      const dRounded = nx * primary.midX + nz * primary.midZ;
      const targetX = (dRounded - Math.min(nz * bbox.minZ, nz * bbox.maxZ)) / nx;
      const dist = targetX - bbox.minX;
      const distStr = formatDslLength(dist);
      const parsedDist = parseLength(distStr);
      const evalTargetX = bbox.minX + parsedDist;
      const dCut = anchorCutPlane2D(bbox, nx, nz, evalTargetX);
      currentPoly = clipStockPolyByHalfSpace(currentPoly, nx, nz, dCut);

      commands.push({
        kind: 'crosscut',
        distValue: dist,
        distStr,
        miterDeg: primary.miterDeg,
        miterStr,
        selectAfter,
        polyEdgeIndex: primary.polyEdgeIndex,
      });
    } else {
      // Square crosscut at L first, followed by right trims
      const dist = L - bbox.minX;
      const distStr = formatDslLength(dist);
      const parsedDist = parseLength(distStr);
      const evalTargetX = bbox.minX + parsedDist;
      currentPoly = clipStockPolyByHalfSpace(currentPoly, 1, 0, evalTargetX);

      commands.push({
        kind: 'crosscut',
        distValue: dist,
        distStr,
        miterDeg: 0,
        miterStr: null,
        selectAfter,
        polyEdgeIndex: null,
      });
    }
    if (currentPoly.length < 3) {
      return { W, L, maxMiterDeg, candidate: null };
    }
  }

  // 3. Apply remaining right trims
  for (const rc of rightTrimsToEmit) {
    applyRightTrim(rc);
    if (currentPoly.length < 3) {
      return { W, L, maxMiterDeg, candidate: null };
    }
  }

  const stockLenSuffix = S === 96 ? '' : ` ${lenChoice.label}`;
  const stockNeedsName = useFullStock && !stockChoice.needsRip;

  const buildDsl = (partName: string): string => {
    const lines: string[] = [`# Exported from Drawing: ${partName}`];
    lines.push(
      stockNeedsName
        ? `stock ${stockChoice.label}${stockLenSuffix} as ${partName}`
        : `stock ${stockChoice.label}${stockLenSuffix}`,
    );

    for (const cmd of commands) {
      switch (cmd.kind) {
        case 'rip': {
          const outName = cmd.target === 'strip' ? '_strip' : partName;
          lines.push(`rip ${cmd.widthStr} from back as ${outName}`);
          if (cmd.selectAfter) {
            lines.push(`select ${outName}`);
          }
          break;
        }
        case 'trim': {
          const miterClause = cmd.miterStr ? ` miter ${cmd.miterStr}` : '';
          lines.push(`trim ${cmd.end} ${cmd.distStr}${miterClause}`);
          break;
        }
        case 'crosscut': {
          const miterClause = cmd.miterStr ? ` miter ${cmd.miterStr}` : '';
          lines.push(`crosscut ${cmd.distStr}${miterClause} as ${partName}`);
          if (cmd.selectAfter) {
            lines.push(`select ${partName}`);
          }
          break;
        }
      }
    }
    return lines.join('\n');
  };

  return {
    W,
    L,
    maxMiterDeg,
    candidate: {
      polygon: polygon.map((p) => ({ x: p.x, y: p.y })),
      u,
      v,
      uCoords,
      vCoords,
      minU,
      maxU,
      minV,
      maxV,
      backGrainEdgeIndices,
      frontGrainEdgeIndices,
      stockLabel: stockChoice.label,
      stockWidth: stockChoice.width,
      stockLengthInches: S,
      stockLengthLabel: lenChoice.label,
      stockLenSuffix,
      stockNeedsName,
      partLength: L,
      partWidth: W,
      needsRip: stockChoice.needsRip,
      maxMiterDeg,
      cutCommandCount: commands.length,
      alignedEdgeLength,
      backEdgeLength,
      mappedPoly,
      commands,
      buildDsl,
    },
  };
}

function verifyDslMatchesCandidate(
  dsl: string,
  candidate: OrientationCandidate,
  inputArea: number,
  externalVars?: ReadonlyMap<string, ExternalVariable>,
): boolean {
  const verifyName = 'export_verify_part';
  const evalRes = evaluateCutScript(
    dsl,
    DEFAULT_KERF,
    externalVars ? { externalVars } : undefined,
  );
  if (evalRes.diagnostics.length > 0) {
    return false;
  }

  const part = evalRes.parts.get(verifyName);
  if (!part) {
    return false;
  }

  if (
    Math.abs(part.dimensions.length - candidate.partLength) > 0.02 ||
    Math.abs(part.dimensions.width - candidate.partWidth) > 0.02 ||
    Math.abs(part.dimensions.thickness - PART_THICKNESS) > 0.02
  ) {
    return false;
  }

  const topDown = extractPartTopDownPolygon(part);
  if (!topDown) {
    return false;
  }

  const relAreaErr = Math.abs(topDown.area - inputArea) / Math.max(inputArea, 1e-6);
  if (relAreaErr > 0.01) {
    return false;
  }

  if (!polygonsMatchInStockSpace(candidate.mappedPoly, topDown.poly, 0.025)) {
    return false;
  }

  return true;
}

/**
 * Self-verifies a candidate by evaluating its generated Cut DSL through `evaluateCutScript`
 * and confirming 0 diagnostics, matching dimensions (`<= 0.02"`), matching top-down area
 * (`<= 1%`), and exact un-mirrored 2D top-down polygon correspondence.
 */
function selfVerifyCandidate(
  candidate: OrientationCandidate,
  inputArea: number,
): boolean {
  const dsl = candidate.buildDsl('export_verify_part');
  return verifyDslMatchesCandidate(dsl, candidate, inputArea);
}

// ---------------------------------------------------------------------------
// 4b. Parametric Drawing Variable Anchoring (L1, L2, ..., A1, A2, ...)
// ---------------------------------------------------------------------------

const VERTEX_MATCH_TOL = 1e-3;

function collectUsedVariableNames(
  doc: DrawingDocument,
  existingCutScript: string,
): Set<string> {
  const used = new Set<string>();

  for (const c of doc.constraints) {
    const trimmed = c.name?.trim();
    if (trimmed) used.add(trimmed);
  }

  if (existingCutScript.trim()) {
    const parsed = parseCutScript(existingCutScript);
    for (const k of Object.keys(parsed.variables)) {
      used.add(k);
    }

    for (const rawLine of existingCutScript.split(/\r?\n/)) {
      const hashIdx = rawLine.indexOf('#');
      const cleaned = (hashIdx === -1 ? rawLine : rawLine.slice(0, hashIdx)).trim();
      if (!cleaned) continue;
      const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(cleaned);
      if (m) used.add(m[1]);
    }
  }

  return used;
}

function pointToInfiniteLineDistance(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-12) return dist2D(p, a);
  return Math.abs(dx * (p.y - a.y) - dy * (p.x - a.x)) / len;
}

function getLineUnitDir(doc: DrawingDocument, lineId: string): Point2D | null {
  const line = doc.lines.find((l) => l.id === lineId);
  if (!line) return null;
  const p1 = doc.points.find((p) => p.id === line.p1Id);
  const p2 = doc.points.find((p) => p.id === line.p2Id);
  if (!p1 || !p2) return null;
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-12) return null;
  return { x: dx / len, y: dy / len };
}

function sameEntityPair(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  if (a.length === 1) return a[0] === b[0];
  if (a.length === 2) {
    return (a[0] === b[0] && a[1] === b[1]) || (a[0] === b[1] && a[1] === b[0]);
  }
  return false;
}

function addOrReuseDrivenMeasurement(
  doc: DrawingDocument,
  kind: 'length' | 'distance' | 'angle',
  entityIds: string[],
  varName: string,
): number | null {
  const existing = doc.constraints.find(
    (c) =>
      c.kind === kind &&
      Boolean(c.driven) &&
      (!c.name || c.name.trim().length === 0) &&
      sameEntityPair(c.entityIds, entityIds),
  );
  if (existing) {
    const val = evaluateConstraintValue(doc, existing);
    if (val !== null && Number.isFinite(val)) {
      existing.name = varName;
      existing.value = val;
      return val;
    }
  }

  const constraint: DrawingConstraint = {
    id: generateDrawingId('cn'),
    kind,
    entityIds: [...entityIds],
    driven: true,
    name: varName,
  };
  const val = evaluateConstraintValue(doc, constraint);
  if (val === null || !Number.isFinite(val)) {
    return null;
  }
  constraint.value = val;
  doc.constraints.push(constraint);
  return val;
}

function resolvePolygonVerticesAndEdges(
  doc: DrawingDocument,
  polygon: readonly Point2D[],
): { polyPointIds: string[]; polyLineIds: string[] } {
  const pointById = new Map<string, DrawingPoint>();
  for (const p of doc.points) pointById.set(p.id, p);

  const nonConstructionLines = doc.lines.filter((l) => !l.construction);

  // 1. Resolve each polygon vertex to an existing DrawingPoint or create an intersection point
  const polyPointIds: string[] = [];
  for (const vtx of polygon) {
    let bestPtId: string | null = null;
    let bestDist = VERTEX_MATCH_TOL;
    for (const pt of doc.points) {
      const d = dist2D(pt, vtx);
      if (d <= bestDist) {
        bestDist = d;
        bestPtId = pt.id;
      }
    }

    if (bestPtId !== null) {
      polyPointIds.push(bestPtId);
      continue;
    }

    // Pure X-crossing with no explicit DrawingPoint: create point + 2 point-on-line constraints
    const newPt: DrawingPoint = {
      id: generateDrawingId('pt'),
      x: vtx.x,
      y: vtx.y,
    };
    doc.points.push(newPt);
    pointById.set(newPt.id, newPt);

    const passingLines: Array<{ id: string; ux: number; uy: number }> = [];
    for (const ln of nonConstructionLines) {
      const a = pointById.get(ln.p1Id);
      const b = pointById.get(ln.p2Id);
      if (!a || !b) continue;
      if (pointToSegmentDistance(vtx, a, b) <= VERTEX_MATCH_TOL) {
        const len = dist2D(a, b);
        if (len > 1e-9) {
          passingLines.push({
            id: ln.id,
            ux: (b.x - a.x) / len,
            uy: (b.y - a.y) / len,
          });
        }
      }
    }

    if (passingLines.length > 0) {
      const first = passingLines[0];
      doc.constraints.push({
        id: generateDrawingId('cn'),
        kind: 'point-on-line',
        entityIds: [newPt.id, first.id],
      });
      // Pick a second non-parallel line so the intersection point has 0 net DOF
      const second = passingLines.find(
        (cand) => Math.abs(first.ux * cand.uy - first.uy * cand.ux) > 1e-3,
      );
      if (second) {
        doc.constraints.push({
          id: generateDrawingId('cn'),
          kind: 'point-on-line',
          entityIds: [newPt.id, second.id],
        });
      }
    }

    polyPointIds.push(newPt.id);
  }

  // 2. Resolve each polygon edge to an existing line (exact or collinear) or create a construction line
  const polyLineIds: string[] = [];
  const n = polygon.length;
  for (let i = 0; i < n; i++) {
    const pAId = polyPointIds[i];
    const pBId = polyPointIds[(i + 1) % n];
    const pA = polygon[i];
    const pB = polygon[(i + 1) % n];
    const edgeLen = dist2D(pA, pB);
    const ex = edgeLen > 1e-9 ? (pB.x - pA.x) / edgeLen : 1;
    const ey = edgeLen > 1e-9 ? (pB.y - pA.y) / edgeLen : 0;

    // Exact endpoint match (prefer non-construction)
    let matchedLine = doc.lines.find(
      (l) =>
        !l.construction &&
        ((l.p1Id === pAId && l.p2Id === pBId) || (l.p1Id === pBId && l.p2Id === pAId)),
    );
    if (!matchedLine) {
      matchedLine = doc.lines.find(
        (l) =>
          (l.p1Id === pAId && l.p2Id === pBId) || (l.p1Id === pBId && l.p2Id === pAId),
      );
    }

    // Collinear non-construction line covering both endpoints
    if (!matchedLine) {
      let bestCollinear: DrawingLine | null = null;
      let bestLen = Infinity;
      for (const l of doc.lines) {
        if (l.construction) continue;
        const la = pointById.get(l.p1Id);
        const lb = pointById.get(l.p2Id);
        if (!la || !lb) continue;
        const lLen = dist2D(la, lb);
        if (lLen <= 1e-9) continue;
        const lx = (lb.x - la.x) / lLen;
        const ly = (lb.y - la.y) / lLen;
        if (Math.abs(lx * ex + ly * ey) < 1 - 1e-4) continue;
        if (
          pointToInfiniteLineDistance(pA, la, lb) <= VERTEX_MATCH_TOL &&
          pointToInfiniteLineDistance(pB, la, lb) <= VERTEX_MATCH_TOL
        ) {
          if (lLen < bestLen) {
            bestLen = lLen;
            bestCollinear = l;
          }
        }
      }
      if (bestCollinear) {
        matchedLine = bestCollinear;
      }
    }

    if (matchedLine) {
      polyLineIds.push(matchedLine.id);
    } else {
      const constrLine: DrawingLine = {
        id: generateDrawingId('ln'),
        p1Id: pAId,
        p2Id: pBId,
        construction: true,
      };
      doc.lines.push(constrLine);
      polyLineIds.push(constrLine.id);
    }
  }

  return { polyPointIds, polyLineIds };
}

function ensurePerpendicularProjection(
  doc: DrawingDocument,
  sourcePtId: string,
  grainLineId: string,
): { footPtId: string; perpLineId: string | null; isNewPerpLine: boolean } {
  const sourcePt = doc.points.find((p) => p.id === sourcePtId)!;
  const grainLine = doc.lines.find((l) => l.id === grainLineId)!;
  const ga = doc.points.find((p) => p.id === grainLine.p1Id)!;
  const gb = doc.points.find((p) => p.id === grainLine.p2Id)!;

  const proj = projectPointOntoLine(sourcePt, ga, gb);
  if (dist2D(sourcePt, proj) <= VERTEX_MATCH_TOL) {
    return { footPtId: sourcePtId, perpLineId: null, isNewPerpLine: false };
  }

  // Reuse an existing perpendicular construction helper from `sourcePtId` onto `grainLineId` if present
  for (const ln of doc.lines) {
    if (!ln.construction) continue;
    let otherPtId: string | null = null;
    if (ln.p1Id === sourcePtId) otherPtId = ln.p2Id;
    else if (ln.p2Id === sourcePtId) otherPtId = ln.p1Id;
    if (!otherPtId) continue;

    const otherPt = doc.points.find((p) => p.id === otherPtId);
    if (!otherPt || dist2D(otherPt, proj) > 1e-2) continue;

    const hasPerp = doc.constraints.some(
      (c) =>
        c.kind === 'perpendicular' &&
        !c.driven &&
        sameEntityPair(c.entityIds, [ln.id, grainLineId]),
    );
    const hasPol = doc.constraints.some(
      (c) =>
        c.kind === 'point-on-line' &&
        !c.driven &&
        sameEntityPair(c.entityIds, [otherPtId, grainLineId]),
    );
    if (hasPerp && hasPol) {
      return { footPtId: otherPtId, perpLineId: ln.id, isNewPerpLine: false };
    }
  }

  const footPt: DrawingPoint = {
    id: generateDrawingId('pt'),
    x: proj.x,
    y: proj.y,
  };
  const perpLine: DrawingLine = {
    id: generateDrawingId('ln'),
    p1Id: sourcePtId,
    p2Id: footPt.id,
    construction: true,
  };
  doc.points.push(footPt);
  doc.lines.push(perpLine);
  doc.constraints.push(
    {
      id: generateDrawingId('cn'),
      kind: 'perpendicular',
      entityIds: [perpLine.id, grainLineId],
    },
    {
      id: generateDrawingId('cn'),
      kind: 'point-on-line',
      entityIds: [footPt.id, grainLineId],
    },
  );

  return { footPtId: footPt.id, perpLineId: perpLine.id, isNewPerpLine: true };
}

interface InternalParametricPlan {
  updatedDrawing: DrawingDocument;
  createdVariables: CreatedDrawingVariable[];
  buildDsl: (partName: string) => string;
}

function buildParametricExportPlanInternal(
  candidate: OrientationCandidate,
  inputArea: number,
  doc: DrawingDocument,
  existingCutScript: string,
): InternalParametricPlan {
  const fallback = (): InternalParametricPlan => ({
    updatedDrawing: cloneDrawingDocument(doc),
    createdVariables: [],
    buildDsl: candidate.buildDsl,
  });

  const allGrainEdges = [
    ...candidate.backGrainEdgeIndices,
    ...candidate.frontGrainEdgeIndices,
  ];
  if (allGrainEdges.length === 0) {
    return fallback();
  }

  const updatedDoc = cloneDrawingDocument(doc);
  const usedVarNames = collectUsedVariableNames(updatedDoc, existingCutScript);

  let nextL = 1;
  const allocLengthVar = (): string => {
    while (usedVarNames.has(`L${nextL}`)) nextL++;
    const name = `L${nextL}`;
    usedVarNames.add(name);
    nextL++;
    return name;
  };

  let nextA = 1;
  const allocAngleVar = (): string => {
    while (usedVarNames.has(`A${nextA}`)) nextA++;
    const name = `A${nextA}`;
    usedVarNames.add(name);
    nextA++;
    return name;
  };

  const { polyPointIds, polyLineIds } = resolvePolygonVerticesAndEdges(
    updatedDoc,
    candidate.polygon,
  );
  const n = candidate.polygon.length;

  // Identify extreme minU and maxU polygon vertices
  let minUIdx = 0;
  let maxUIdx = 0;
  for (let i = 1; i < n; i++) {
    if (candidate.uCoords[i] < candidate.uCoords[minUIdx] - 1e-6) {
      minUIdx = i;
    }
    if (candidate.uCoords[i] > candidate.uCoords[maxUIdx] + 1e-6) {
      maxUIdx = i;
    }
  }

  // Pick primary grain edge: prefer a grain edge incident to P_minX (so P_minX needs no projection),
  // tie-breaking by longest back-grain edge, then longest front-grain edge.
  const edgeLen = (edgeIdx: number): number =>
    dist2D(candidate.polygon[edgeIdx], candidate.polygon[(edgeIdx + 1) % n]);

  const edgeContainsVertex = (edgeIdx: number, vtxIdx: number): boolean =>
    edgeIdx === vtxIdx || (edgeIdx + 1) % n === vtxIdx;

  let primaryGrainEdgeIdx = allGrainEdges[0];
  let bestScore = -Infinity;
  for (const edgeIdx of allGrainEdges) {
    const isBack = candidate.backGrainEdgeIndices.includes(edgeIdx);
    const hasMinU = edgeContainsVertex(edgeIdx, minUIdx);
    const score = (hasMinU ? 1000 : 0) + (isBack ? 10 : 0) + edgeLen(edgeIdx) * 1e-3;
    if (score > bestScore) {
      bestScore = score;
      primaryGrainEdgeIdx = edgeIdx;
    }
  }
  const primaryGrainLineId = polyLineIds[primaryGrainEdgeIdx];

  const createdVars: CreatedDrawingVariable[] = [];
  const availablePerpLines: Array<{ lineId: string; mutable: boolean }> = [];

  // 1. Primary length variable L# (if crosscut matches partLength)
  let lengthVarName: string | null = null;
  const hasPrimaryLengthCrosscut = candidate.commands.some(
    (cmd) =>
      cmd.kind === 'crosscut' &&
      Math.abs(cmd.distValue - candidate.partLength) <= 0.01,
  );

  if (hasPrimaryLengthCrosscut) {
    const varName = allocLengthVar();
    const projMin = ensurePerpendicularProjection(
      updatedDoc,
      polyPointIds[minUIdx],
      primaryGrainLineId,
    );
    const projMax = ensurePerpendicularProjection(
      updatedDoc,
      polyPointIds[maxUIdx],
      primaryGrainLineId,
    );

    if (projMax.perpLineId) {
      availablePerpLines.push({
        lineId: projMax.perpLineId,
        mutable: projMax.isNewPerpLine,
      });
    }
    if (projMin.perpLineId) {
      availablePerpLines.push({
        lineId: projMin.perpLineId,
        mutable: projMin.isNewPerpLine,
      });
    }

    const grainLine = updatedDoc.lines.find((l) => l.id === primaryGrainLineId)!;
    const isExactGrainLineEndpoints =
      (projMin.footPtId === grainLine.p1Id && projMax.footPtId === grainLine.p2Id) ||
      (projMin.footPtId === grainLine.p2Id && projMax.footPtId === grainLine.p1Id);

    const measured = isExactGrainLineEndpoints
      ? addOrReuseDrivenMeasurement(updatedDoc, 'length', [primaryGrainLineId], varName)
      : addOrReuseDrivenMeasurement(
          updatedDoc,
          'distance',
          [projMin.footPtId, projMax.footPtId],
          varName,
        );

    if (measured === null || Math.abs(measured - candidate.partLength) > 0.02) {
      return fallback();
    }

    lengthVarName = varName;
    createdVars.push({
      name: varName,
      value: measured,
      unit: 'length',
      description:
        candidate.maxMiterDeg >= ZERO_MITER_DEG ? 'Long-point length' : 'Part length',
    });
  }

  // 2. Rip width variable L# (when needsRip)
  let ripWidthVarName: string | null = null;
  if (candidate.needsRip) {
    const varName = allocLengthVar();
    let measured: number | null = null;

    if (
      candidate.backGrainEdgeIndices.length > 0 &&
      candidate.frontGrainEdgeIndices.length > 0
    ) {
      const bestBack = [...candidate.backGrainEdgeIndices].sort(
        (a, b) => edgeLen(b) - edgeLen(a),
      )[0];
      const bestFront = [...candidate.frontGrainEdgeIndices].sort(
        (a, b) => edgeLen(b) - edgeLen(a),
      )[0];
      measured = addOrReuseDrivenMeasurement(
        updatedDoc,
        'distance',
        [polyLineIds[bestBack], polyLineIds[bestFront]],
        varName,
      );
    } else {
      // Single grain edge (e.g., triangle): measure from farthest opposite vertex to grain edge
      const grainLine = updatedDoc.lines.find((l) => l.id === primaryGrainLineId)!;
      const ga = updatedDoc.points.find((p) => p.id === grainLine.p1Id)!;
      const gb = updatedDoc.points.find((p) => p.id === grainLine.p2Id)!;
      let oppPtId = polyPointIds[0];
      let maxD = -1;
      for (let i = 0; i < n; i++) {
        const d = pointToInfiniteLineDistance(candidate.polygon[i], ga, gb);
        if (d > maxD) {
          maxD = d;
          oppPtId = polyPointIds[i];
        }
      }
      measured = addOrReuseDrivenMeasurement(
        updatedDoc,
        'distance',
        [oppPtId, primaryGrainLineId],
        varName,
      );
    }

    if (measured === null || Math.abs(measured - candidate.partWidth) > 0.02) {
      return fallback();
    }

    ripWidthVarName = varName;
    createdVars.push({
      name: varName,
      value: measured,
      unit: 'length',
      description: 'Rip width',
    });
  }

  // 3. Deduplicated miter angle variables A1, A2, ...
  interface AngleGroup {
    absDeg: number;
    varName: string;
    edgeLineIds: string[];
    edgeIndices: number[];
  }
  const angleGroups: AngleGroup[] = [];
  const cmdAngleVar = new Map<number, { varName: string; sign: 1 | -1 }>();

  for (let ci = 0; ci < candidate.commands.length; ci++) {
    const cmd = candidate.commands[ci];
    if (cmd.kind === 'rip') continue;
    if (!cmd.miterStr || Math.abs(cmd.miterDeg) < ZERO_MITER_DEG) continue;
    if (cmd.polyEdgeIndex === null) continue;

    const absDeg = Math.abs(cmd.miterDeg);
    const sign: 1 | -1 = cmd.miterDeg < 0 ? -1 : 1;
    const edgeLineId = polyLineIds[cmd.polyEdgeIndex];

    let group = angleGroups.find((g) => Math.abs(g.absDeg - absDeg) < ZERO_MITER_DEG);
    if (!group) {
      group = {
        absDeg,
        varName: allocAngleVar(),
        edgeLineIds: [edgeLineId],
        edgeIndices: [cmd.polyEdgeIndex],
      };
      angleGroups.push(group);
    } else if (!group.edgeLineIds.includes(edgeLineId)) {
      group.edgeLineIds.push(edgeLineId);
      group.edgeIndices.push(cmd.polyEdgeIndex);
    }

    cmdAngleVar.set(ci, { varName: group.varName, sign });
  }

  for (const group of angleGroups) {
    // Ensure at least one perpendicular reference construction line exists
    if (availablePerpLines.length === 0) {
      const grainLine = updatedDoc.lines.find((l) => l.id === primaryGrainLineId)!;
      const ga = updatedDoc.points.find((p) => p.id === grainLine.p1Id)!;
      const gb = updatedDoc.points.find((p) => p.id === grainLine.p2Id)!;

      // Prefer an endpoint of the mitered edge farthest from the grain line so the angle badge sits on the corner
      const candidateVerts = new Set<number>();
      for (const eIdx of group.edgeIndices) {
        candidateVerts.add(eIdx);
        candidateVerts.add((eIdx + 1) % n);
      }
      let bestVertIdx = 0;
      let maxD = -1;
      for (const vi of candidateVerts) {
        const d = pointToInfiniteLineDistance(candidate.polygon[vi], ga, gb);
        if (d > maxD) {
          maxD = d;
          bestVertIdx = vi;
        }
      }
      if (maxD <= VERTEX_MATCH_TOL) {
        for (let i = 0; i < n; i++) {
          const d = pointToInfiniteLineDistance(candidate.polygon[i], ga, gb);
          if (d > maxD) {
            maxD = d;
            bestVertIdx = i;
          }
        }
      }

      const proj = ensurePerpendicularProjection(
        updatedDoc,
        polyPointIds[bestVertIdx],
        primaryGrainLineId,
      );
      if (!proj.perpLineId) {
        return fallback();
      }
      availablePerpLines.push({
        lineId: proj.perpLineId,
        mutable: proj.isNewPerpLine,
      });
    }

    // Choose (perpLineId, edgeLineId) with positive dot product so angle is strictly ACUTE (< 90°)
    let chosenPerpIdx = -1;
    let chosenEdgeLineId: string | null = null;

    outer: for (let pi = 0; pi < availablePerpLines.length; pi++) {
      const uPerp = getLineUnitDir(updatedDoc, availablePerpLines[pi].lineId);
      if (!uPerp) continue;
      for (const edgeLineId of group.edgeLineIds) {
        const uEdge = getLineUnitDir(updatedDoc, edgeLineId);
        if (!uEdge) continue;
        if (uPerp.x * uEdge.x + uPerp.y * uEdge.y > 0) {
          chosenPerpIdx = pi;
          chosenEdgeLineId = edgeLineId;
          break outer;
        }
      }
    }

    if (chosenPerpIdx === -1) {
      // Try flipping an unused newly-created perpendicular construction line
      const mutableIdx = availablePerpLines.findIndex((p) => p.mutable);
      if (mutableIdx !== -1) {
        const lineObj = updatedDoc.lines.find(
          (l) => l.id === availablePerpLines[mutableIdx].lineId,
        )!;
        const tmp = lineObj.p1Id;
        lineObj.p1Id = lineObj.p2Id;
        lineObj.p2Id = tmp;
        chosenPerpIdx = mutableIdx;
        chosenEdgeLineId = group.edgeLineIds[0];
      } else {
        // All existing perp lines are immutable (user's own or already committed to another angle).
        // Create a reversed construction line sharing the exact same endpoints (0 new points/constraints).
        const base = updatedDoc.lines.find(
          (l) => l.id === availablePerpLines[0].lineId,
        )!;
        const reversedLine: DrawingLine = {
          id: generateDrawingId('ln'),
          p1Id: base.p2Id,
          p2Id: base.p1Id,
          construction: true,
        };
        updatedDoc.lines.push(reversedLine);
        availablePerpLines.push({ lineId: reversedLine.id, mutable: false });
        chosenPerpIdx = availablePerpLines.length - 1;
        chosenEdgeLineId = group.edgeLineIds[0];
      }
    }

    // Lock this perp line orientation so later angle groups won't flip it
    availablePerpLines[chosenPerpIdx].mutable = false;
    const chosenPerpLineId = availablePerpLines[chosenPerpIdx].lineId;

    const measuredAngle = addOrReuseDrivenMeasurement(
      updatedDoc,
      'angle',
      [chosenPerpLineId, chosenEdgeLineId!],
      group.varName,
    );
    if (
      measuredAngle === null ||
      measuredAngle >= 90 ||
      Math.abs(measuredAngle - group.absDeg) > 0.2
    ) {
      return fallback();
    }

    createdVars.push({
      name: group.varName,
      value: measuredAngle,
      unit: 'angle',
      description: 'Miter angle',
    });
  }

  // 4. Solve updatedDrawing and verify 0 conflicts
  const solved = solveDrawing(updatedDoc);
  if (solved.status !== 'solved' || solved.conflictedIds.length > 0) {
    return fallback();
  }

  // Extract live solved external variables and refresh preview values
  const extractedVars = extractDrawingVariables(solved.doc);
  const externalVarsMap = new Map<string, ExternalVariable>();
  for (const ev of extractedVars) {
    externalVarsMap.set(ev.name, { value: ev.value, unit: ev.unit });
  }

  const finalCreatedVars: CreatedDrawingVariable[] = [];
  for (const cv of createdVars) {
    const live = externalVarsMap.get(cv.name);
    if (!live) return fallback();
    if (cv.unit === 'angle' && live.value >= 90) return fallback();
    finalCreatedVars.push({
      ...cv,
      value: live.value,
    });
  }

  const buildParametricDsl = (partName: string): string => {
    const lines: string[] = [`# Exported from Drawing: ${partName}`];
    lines.push(
      candidate.stockNeedsName
        ? `stock ${candidate.stockLabel}${candidate.stockLenSuffix} as ${partName}`
        : `stock ${candidate.stockLabel}${candidate.stockLenSuffix}`,
    );

    for (let ci = 0; ci < candidate.commands.length; ci++) {
      const cmd = candidate.commands[ci];
      switch (cmd.kind) {
        case 'rip': {
          const outName = cmd.target === 'strip' ? '_strip' : partName;
          const widthExpr = ripWidthVarName ?? cmd.widthStr;
          lines.push(`rip ${widthExpr} from back as ${outName}`);
          if (cmd.selectAfter) {
            lines.push(`select ${outName}`);
          }
          break;
        }
        case 'trim': {
          const distExpr = Math.abs(cmd.distValue) < 5e-4 ? '0"' : cmd.distStr;
          const angBinding = cmdAngleVar.get(ci);
          const miterExpr = angBinding
            ? angBinding.sign < 0
              ? `-${angBinding.varName}`
              : angBinding.varName
            : cmd.miterStr;
          const miterClause = miterExpr ? ` miter ${miterExpr}` : '';
          lines.push(`trim ${cmd.end} ${distExpr}${miterClause}`);
          break;
        }
        case 'crosscut': {
          const distExpr =
            lengthVarName && Math.abs(cmd.distValue - candidate.partLength) <= 0.01
              ? lengthVarName
              : cmd.distStr;
          const angBinding = cmdAngleVar.get(ci);
          const miterExpr = angBinding
            ? angBinding.sign < 0
              ? `-${angBinding.varName}`
              : angBinding.varName
            : cmd.miterStr;
          const miterClause = miterExpr ? ` miter ${miterExpr}` : '';
          lines.push(`crosscut ${distExpr}${miterClause} as ${partName}`);
          if (cmd.selectAfter) {
            lines.push(`select ${partName}`);
          }
          break;
        }
      }
    }
    return lines.join('\n');
  };

  // 5. Full round-trip self-verification with external Drawing variables
  if (
    !verifyDslMatchesCandidate(
      buildParametricDsl('export_verify_part'),
      candidate,
      inputArea,
      externalVarsMap,
    )
  ) {
    return fallback();
  }

  return {
    updatedDrawing: solved.doc,
    createdVariables: finalCreatedVars,
    buildDsl: buildParametricDsl,
  };
}

// ---------------------------------------------------------------------------
// 5. Public Analysis Entry Points
// ---------------------------------------------------------------------------

/**
 * Analyzes a bounded planar region for export to the Cut DSL, validating shape
 * constraints, choosing the optimal grain orientation and nominal `2xX` stock,
 * and self-verifying the synthesized Cut DSL against `evaluateCutScript`.
 *
 * When `doc` is provided, anchors live-linked Drawing variables (`L1`, `A1`, ...)
 * avoiding collisions with existing Drawing constraint names and `existingCutScript`
 * variables, and exposes `createdVariables`, `updatedDrawing`, and parametric `buildDsl`.
 */
export function analyzeRegionForExport(
  region: PlanarRegion,
  doc?: DrawingDocument,
  existingCutScript: string = '',
): DrawingExportAnalysis {
  const polygon = region.polygon.map((p) => ({ x: p.x, y: p.y }));
  const reasons: string[] = [];

  if (region.hasHole) {
    reasons.push(
      'Shape contains an interior cutout or hole, which is not supported in the Cut DSL yet.',
    );
  }

  if (polygon.length < 3 || region.area < MIN_FACE_AREA) {
    reasons.push(
      'Shape is degenerate or too small to cut from dimensional lumber (minimum 0.05" width and length).',
    );
    return {
      ok: false,
      polygon,
      errorTitle: 'Cannot Export Shape',
      reasons,
    };
  }

  if (!isConvexCCWPolygon(polygon)) {
    reasons.push(
      'Concave shapes, slots, and notches are not supported in the Cut DSL yet.',
    );
  }

  if (reasons.length > 0) {
    return {
      ok: false,
      polygon,
      errorTitle: 'Unsupported Shape',
      reasons,
    };
  }

  // Collect deduplicated candidate grain directions (every edge dir and -dir)
  const directions: Point2D[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len <= 1e-7) continue;

    for (const sign of [1, -1]) {
      const ux = (sign * dx) / len;
      const uy = (sign * dy) / len;
      const dup = directions.some(
        (d) => d.x * ux + d.y * uy > 1 - 1e-10,
      );
      if (!dup) {
        directions.push({ x: ux, y: uy });
      }
    }
  }

  let minWidthAcrossAll = Infinity;
  let minLengthAcrossAll = Infinity;
  let minLengthAmongWidthFitting = Infinity;
  let minMaxMiterAmongSizeFitting = Infinity;
  let hadKerfDeadZoneOnly = false;

  const validCandidates: OrientationCandidate[] = [];

  for (const u of directions) {
    const res = evaluateOrientationCandidate(polygon, u);
    if (res.W < minWidthAcrossAll) minWidthAcrossAll = res.W;
    if (res.L < minLengthAcrossAll) minLengthAcrossAll = res.L;

    if (res.W <= MAX_STOCK_WIDTH + 1e-3) {
      if (res.L < minLengthAmongWidthFitting) {
        minLengthAmongWidthFitting = res.L;
      }
      if (res.L <= MAX_STOCK_LENGTH + 1e-3) {
        if (res.maxMiterDeg < minMaxMiterAmongSizeFitting) {
          minMaxMiterAmongSizeFitting = res.maxMiterDeg;
        }
        if (res.maxMiterDeg <= MAX_MITER_DEG + 1e-6 && !res.candidate) {
          hadKerfDeadZoneOnly = true;
        }
      }
    }

    if (res.candidate) {
      validCandidates.push(res.candidate);
    }
  }

  if (minWidthAcrossAll < MIN_DIM_INCHES || minLengthAcrossAll < MIN_DIM_INCHES) {
    return {
      ok: false,
      polygon,
      errorTitle: 'Shape Too Small',
      reasons: [
        'Shape is degenerate or too small to cut from dimensional lumber (minimum 0.05" width and length).',
      ],
    };
  }

  if (validCandidates.length === 0) {
    if (minWidthAcrossAll > MAX_STOCK_WIDTH + 1e-3) {
      return {
        ok: false,
        polygon,
        errorTitle: 'Exceeds 2x12 Lumber Width',
        reasons: [
          `Shape width (${formatReadableInch(minWidthAcrossAll)}) exceeds maximum 2x12 stock width (11 1/4").`,
        ],
      };
    }

    if (minLengthAmongWidthFitting > MAX_STOCK_LENGTH + 1e-3) {
      return {
        ok: false,
        polygon,
        errorTitle: "Exceeds 16' Stock Length",
        reasons: [
          `Shape length (${formatReadableInch(minLengthAmongWidthFitting)}) exceeds maximum 16' (192") standard stock length.`,
        ],
      };
    }

    if (minMaxMiterAmongSizeFitting > MAX_MITER_DEG + 1e-6) {
      return {
        ok: false,
        polygon,
        errorTitle: 'Miter Angle Out of Range',
        reasons: [
          `Required miter angle (${minMaxMiterAmongSizeFitting.toFixed(1)}°) exceeds the Cut DSL ±84° limit.`,
        ],
      };
    }

    if (hadKerfDeadZoneOnly) {
      return {
        ok: false,
        polygon,
        errorTitle: 'Insufficient Rip Kerf Clearance',
        reasons: [
          `Shape width (${formatReadableInch(minWidthAcrossAll)}) is too close to 2x12 stock width (11 1/4") to rip with a 1/8" saw kerf.`,
        ],
      };
    }

    return {
      ok: false,
      polygon,
      errorTitle: 'Cannot Export Shape',
      reasons: ['No valid Cut DSL cut sequence could be synthesized for this shape.'],
    };
  }

  // Rank candidates:
  // 1. Smallest 2xX stock width
  // 2. No rip needed
  // 3. Fewest total cut commands
  // 4. Longest edge aligned with grain (tie-break: back edge alignment, smaller max miter)
  validCandidates.sort((a, b) => {
    if (a.stockWidth !== b.stockWidth) return a.stockWidth - b.stockWidth;
    if (a.needsRip !== b.needsRip) return a.needsRip ? 1 : -1;
    if (a.cutCommandCount !== b.cutCommandCount) {
      return a.cutCommandCount - b.cutCommandCount;
    }
    if (Math.abs(a.alignedEdgeLength - b.alignedEdgeLength) > 1e-4) {
      return b.alignedEdgeLength - a.alignedEdgeLength;
    }
    if (Math.abs(a.backEdgeLength - b.backEdgeLength) > 1e-4) {
      return b.backEdgeLength - a.backEdgeLength;
    }
    return a.maxMiterDeg - b.maxMiterDeg;
  });

  // Pick the highest-ranked candidate that passes full round-trip self-verification
  for (const candidate of validCandidates) {
    if (selfVerifyCandidate(candidate, region.area)) {
      const precomputedPlan = doc
        ? buildParametricExportPlanInternal(
            candidate,
            region.area,
            doc,
            existingCutScript,
          )
        : null;

      return {
        ok: true,
        polygon,
        stockLabel: candidate.stockLabel,
        stockLengthInches: candidate.stockLengthInches,
        stockLengthLabel: candidate.stockLengthLabel,
        partLength: candidate.partLength,
        partWidth: candidate.partWidth,
        partThickness: PART_THICKNESS,
        needsRip: candidate.needsRip,
        maxMiterDeg: candidate.maxMiterDeg,
        createdVariables: precomputedPlan ? precomputedPlan.createdVariables : [],
        updatedDrawing: precomputedPlan ? precomputedPlan.updatedDrawing : undefined,
        buildDsl: precomputedPlan ? precomputedPlan.buildDsl : candidate.buildDsl,
        buildExportPlan: (
          partName: string,
          cutScript: string,
          targetDoc: DrawingDocument,
        ): DrawingExportPlan => {
          const plan = buildParametricExportPlanInternal(
            candidate,
            region.area,
            targetDoc,
            cutScript,
          );
          return {
            dsl: plan.buildDsl(partName),
            updatedDrawing: plan.updatedDrawing,
            createdVariables: plan.createdVariables,
          };
        },
      };
    }
  }

  return {
    ok: false,
    polygon,
    errorTitle: 'Export Verification Failed',
    reasons: [
      'Generated Cut DSL did not match the drawn shape within dimensional tolerances.',
    ],
  };
}

/**
 * Analyzes any `ExportHitTarget` (polygon face or circle) returned by `hitTestDrawingExportTarget`.
 */
export function analyzeExportTarget(
  target: ExportHitTarget,
  doc?: DrawingDocument,
  existingCutScript: string = '',
): DrawingExportAnalysis {
  if (target.kind === 'circle') {
    return {
      ok: false,
      errorTitle: 'Unsupported Shape',
      reasons: [target.reason],
    };
  }
  return analyzeRegionForExport(target.region, doc, existingCutScript);
}

// ---------------------------------------------------------------------------
// 6. Part Name Validation & Unique Suggestion Helpers
// ---------------------------------------------------------------------------

/**
 * Collects all part and stock identifiers defined anywhere in `cutScript`.
 */
function extractDefinedPartNames(cutScript: string): Set<string> {
  const names = new Set<string>();
  if (!cutScript.trim()) return names;

  // 1. Collect from parsed AST statements
  const { statements } = parseCutScript(cutScript);
  for (const stmt of statements) {
    if (stmt.kind === 'stock' && stmt.name) {
      names.add(stmt.name);
    } else if (stmt.kind === 'crosscut' || stmt.kind === 'rip') {
      for (const out of [stmt.outA, stmt.outB]) {
        if (out.kind === 'part' || (out.kind === 'discard' && out.name !== '_')) {
          names.add(out.name);
        }
      }
    }
  }

  // 2. Also scan raw non-comment lines as fallback in case an earlier syntax error
  //    prevented later lines from reaching pass-2 AST output
  for (const rawLine of cutScript.split(/\r?\n/)) {
    const hashIdx = rawLine.indexOf('#');
    const line = (hashIdx === -1 ? rawLine : rawLine.slice(0, hashIdx)).trim();
    if (!line) continue;

    const asMatch = /^(?:stock|crosscut|rip)\b.+\bas\s+(.+)$/i.exec(line);
    if (asMatch) {
      for (const part of asMatch[1].split(',')) {
        const cleaned = part.trim();
        if (cleaned && cleaned !== '_' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(cleaned)) {
          names.add(cleaned);
        }
      }
    }
  }

  return names;
}

/**
 * Validates a proposed Cut DSL part identifier against syntax rules, reserved keywords,
 * discarded `_` prefixes, and names already defined in `existingCutScript`.
 */
export function isValidPartName(
  name: string,
  existingCutScript: string,
): { valid: boolean; error?: string } {
  if (!name || !name.trim()) {
    return { valid: false, error: 'Part name cannot be empty.' };
  }
  if (name !== name.trim() || /\s/.test(name)) {
    return { valid: false, error: 'Part name cannot contain spaces.' };
  }
  if (name.startsWith('_')) {
    return {
      valid: false,
      error: 'Part name must start with a letter (names starting with "_" are discarded).',
    };
  }
  if (!VALID_PART_NAME_RE.test(name)) {
    return {
      valid: false,
      error:
        'Part name must start with a letter and contain only letters, digits, and underscores.',
    };
  }
  if (RESERVED_DSL_KEYWORDS.has(name.toLowerCase())) {
    return {
      valid: false,
      error: `"${name}" is a reserved Cut DSL keyword.`,
    };
  }

  const defined = extractDefinedPartNames(existingCutScript);
  if (defined.has(name)) {
    return {
      valid: false,
      error: `Part name "${name}" is already defined in the Cut Editor.`,
    };
  }

  return { valid: true };
}

/**
 * Suggests a unique Cut DSL part name (`drawing_part_1`, `drawing_part_2`, ...)
 * avoiding any part or stock names already defined in `existingCutScript`.
 */
export function suggestUniquePartName(
  existingCutScript: string,
  base: string = 'drawing_part',
): string {
  const sanitized = base
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^[^A-Za-z]+/, '')
    .replace(/_+$/, '');
  const cleanBase =
    sanitized && !RESERVED_DSL_KEYWORDS.has(sanitized.toLowerCase())
      ? sanitized
      : 'drawing_part';

  const defined = extractDefinedPartNames(existingCutScript);
  for (let i = 1; ; i++) {
    const candidate = `${cleanBase}_${i}`;
    if (!defined.has(candidate)) {
      return candidate;
    }
  }
}
