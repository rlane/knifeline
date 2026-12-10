import type {
  DrawingCircle,
  DrawingConstraint,
  DrawingConstraintKind,
  DrawingDocument,
  DrawingLine,
  DrawingPoint,
  DrawingRegionDepth,
  DrawingText,
  DrawingVariable,
} from '../types';

export const DRAWING_CONSTRAINT_KINDS: readonly DrawingConstraintKind[] = [
  'length',
  'distance',
  'angle',
  'parallel',
  'perpendicular',
  'collinear',
  'horizontal',
  'vertical',
  'coincident',
  'fix',
  'radius',
  'diameter',
  'equal',
  'point-on-line',
  'point-on-circle',
  'midpoint',
] as const;

export const DRAWING_CONSTRAINT_KIND_SET: ReadonlySet<string> = new Set(
  DRAWING_CONSTRAINT_KINDS,
);

const MEASURABLE_CONSTRAINT_KINDS: ReadonlySet<DrawingConstraintKind> = new Set(
  ['length', 'distance', 'angle', 'radius', 'diameter'],
);

const DRAWING_VAR_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DRAWING_VAR_RESERVED_KEYWORDS: ReadonlySet<string> = new Set([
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
  'left',
  'right',
  'front',
  'back',
]);

const EPS = 1e-12;

export interface DrawingBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface DrawingEntityMaps {
  points: Map<string, DrawingPoint>;
  lines: Map<string, DrawingLine>;
  circles: Map<string, DrawingCircle>;
  texts: Map<string, DrawingText>;
}

export interface ParametricRectangleResult {
  doc: DrawingDocument;
  pointIds: [string, string, string, string];
  lineIds: [string, string, string, string];
  constraintIds: [string, string, string, string];
}

let idCounter = 0;

export function generateDrawingId(prefix: string): string {
  idCounter += 1;
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}-${idCounter.toString(36)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function isMeasurableConstraintKind(kind: DrawingConstraintKind): boolean {
  return MEASURABLE_CONSTRAINT_KINDS.has(kind);
}

/**
 * Validates a proposed variable name for a Drawing constraint.
 * - Empty string is valid and clears the constraint name.
 * - Non-empty names must match `/^[A-Za-z_][A-Za-z0-9_]*$/`, not be a Cut DSL
 *   reserved keyword, and not collide with any other constraint's name in `doc`.
 */
export function validateDrawingVariableName(
  rawName: string,
  doc: DrawingDocument,
  excludeConstraintId?: string,
): { valid: boolean; normalized: string; error?: string } {
  const normalized = rawName.trim();
  if (normalized.length === 0) {
    return { valid: true, normalized: '' };
  }
  if (!DRAWING_VAR_IDENT_RE.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: `Invalid variable name "${normalized}": must start with a letter or "_" and contain only letters, digits, or "_".`,
    };
  }
  if (DRAWING_VAR_RESERVED_KEYWORDS.has(normalized.toLowerCase())) {
    return {
      valid: false,
      normalized,
      error: `"${normalized}" is a reserved Cut DSL keyword.`,
    };
  }
  for (const c of doc.constraints) {
    if (c.id === excludeConstraintId) continue;
    if (c.name && c.name.trim() === normalized) {
      return {
        valid: false,
        normalized,
        error: `Variable name "${normalized}" is already used by another Drawing constraint.`,
      };
    }
  }
  return { valid: true, normalized };
}

/**
 * Extracts all valid named measurable constraints from `doc` as live `DrawingVariable` entries.
 */
export function extractDrawingVariables(doc: DrawingDocument): DrawingVariable[] {
  const result: DrawingVariable[] = [];
  const seenNames = new Set<string>();

  for (const c of doc.constraints) {
    if (!isMeasurableConstraintKind(c.kind)) continue;
    const name = c.name?.trim() ?? '';
    if (!name) continue;
    if (!DRAWING_VAR_IDENT_RE.test(name)) continue;
    if (DRAWING_VAR_RESERVED_KEYWORDS.has(name.toLowerCase())) continue;
    if (seenNames.has(name)) continue;

    const value = evaluateConstraintValue(doc, c);
    if (value === null || !Number.isFinite(value)) continue;

    seenNames.add(name);
    result.push({
      name,
      value,
      unit: c.kind === 'angle' ? 'angle' : 'length',
      constraintId: c.id,
      driven: !!c.driven,
    });
  }

  return result;
}

export function createEmptyDrawing(): DrawingDocument {
  return {
    points: [],
    lines: [],
    circles: [],
    texts: [],
    constraints: [],
    gridSnap: { enabled: true, step: 0.125 },
  };
}

export function canonicalizeRegionEdgeIds(edgeIds: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const id of edgeIds) {
    if (typeof id === 'string' && id.trim().length > 0) {
      unique.add(id);
    }
  }
  return Array.from(unique).sort();
}

export function getRegionEdgeKey(edgeIds: readonly string[]): string {
  return canonicalizeRegionEdgeIds(edgeIds).join('|');
}

export function cloneDrawingRegionDepth(rd: DrawingRegionDepth): DrawingRegionDepth {
  const copy: DrawingRegionDepth = {
    id: rd.id,
    edgeIds: [...rd.edgeIds],
    depth: rd.depth,
  };
  if (rd.varName !== undefined) {
    copy.varName = rd.varName;
  }
  return copy;
}

export function isDrawingEmpty(doc: DrawingDocument): boolean {
  return (
    doc.points.length === 0 &&
    doc.lines.length === 0 &&
    doc.circles.length === 0 &&
    doc.texts.length === 0 &&
    doc.constraints.length === 0 &&
    (doc.regionDepths?.length ?? 0) === 0
  );
}

export function cloneDrawingConstraint(c: DrawingConstraint): DrawingConstraint {
  const cloned: DrawingConstraint = {
    id: c.id,
    kind: c.kind,
    entityIds: [...c.entityIds],
  };
  if (c.value !== undefined) cloned.value = c.value;
  if (c.x !== undefined) cloned.x = c.x;
  if (c.y !== undefined) cloned.y = c.y;
  if (c.driven !== undefined) cloned.driven = c.driven;
  if (c.name !== undefined) cloned.name = c.name;
  if (c.labelOffset !== undefined) {
    cloned.labelOffset = { dx: c.labelOffset.dx, dy: c.labelOffset.dy };
  }
  return cloned;
}

export function cloneDrawingDocument(doc: DrawingDocument): DrawingDocument {
  const cloned: DrawingDocument = {
    points: doc.points.map((p) => ({ id: p.id, x: p.x, y: p.y })),
    lines: doc.lines.map((l) => {
      const copy: DrawingLine = { id: l.id, p1Id: l.p1Id, p2Id: l.p2Id };
      if (l.construction !== undefined) copy.construction = l.construction;
      return copy;
    }),
    circles: doc.circles.map((c) => {
      const copy: DrawingCircle = {
        id: c.id,
        centerId: c.centerId,
        radius: c.radius,
      };
      if (c.construction !== undefined) copy.construction = c.construction;
      return copy;
    }),
    texts: doc.texts.map((t) => ({ id: t.id, x: t.x, y: t.y, text: t.text })),
    constraints: doc.constraints.map(cloneDrawingConstraint),
    gridSnap: {
      enabled: doc.gridSnap.enabled,
      step: doc.gridSnap.step,
    },
  };
  if (doc.regionDepths !== undefined) {
    cloned.regionDepths = doc.regionDepths.map(cloneDrawingRegionDepth);
  }
  return cloned;
}

export function buildEntityMaps(doc: DrawingDocument): DrawingEntityMaps {
  const points = new Map<string, DrawingPoint>();
  for (const p of doc.points) points.set(p.id, p);

  const lines = new Map<string, DrawingLine>();
  for (const l of doc.lines) lines.set(l.id, l);

  const circles = new Map<string, DrawingCircle>();
  for (const c of doc.circles) circles.set(c.id, c);

  const texts = new Map<string, DrawingText>();
  for (const t of doc.texts) texts.set(t.id, t);

  return { points, lines, circles, texts };
}

function getLinePoints(
  maps: DrawingEntityMaps,
  lineId: string,
): [DrawingPoint, DrawingPoint] | null {
  const line = maps.lines.get(lineId);
  if (!line) return null;
  const p1 = maps.points.get(line.p1Id);
  const p2 = maps.points.get(line.p2Id);
  if (!p1 || !p2) return null;
  return [p1, p2];
}

function pointToLineDistance(
  p: DrawingPoint,
  a: DrawingPoint,
  b: DrawingPoint,
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len <= EPS) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  return Math.abs(dx * (p.y - a.y) - dy * (p.x - a.x)) / len;
}

export function projectPointOntoLine(
  p: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number },
): { x: number; y: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= EPS * EPS) {
    return { x: a.x, y: a.y };
  }
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  return { x: a.x + t * dx, y: a.y + t * dy };
}

export function resolvePointAndLine(
  maps: DrawingEntityMaps,
  entityIds: string[],
): { point: DrawingPoint; line: DrawingLine; p1: DrawingPoint; p2: DrawingPoint } | null {
  if (entityIds.length < 2) return null;
  const [id0, id1] = entityIds;

  const pt0 = maps.points.get(id0);
  const ln1 = maps.lines.get(id1);
  if (pt0 && ln1) {
    const p1 = maps.points.get(ln1.p1Id);
    const p2 = maps.points.get(ln1.p2Id);
    if (p1 && p2) return { point: pt0, line: ln1, p1, p2 };
  }

  const ln0 = maps.lines.get(id0);
  const pt1 = maps.points.get(id1);
  if (ln0 && pt1) {
    const p1 = maps.points.get(ln0.p1Id);
    const p2 = maps.points.get(ln0.p2Id);
    if (p1 && p2) return { point: pt1, line: ln0, p1, p2 };
  }

  return null;
}

export function resolvePointAndCircle(
  maps: DrawingEntityMaps,
  entityIds: string[],
): { point: DrawingPoint; circle: DrawingCircle; center: DrawingPoint } | null {
  if (entityIds.length < 2) return null;
  const [id0, id1] = entityIds;

  const pt0 = maps.points.get(id0);
  const ci1 = maps.circles.get(id1);
  if (pt0 && ci1) {
    const center = maps.points.get(ci1.centerId);
    if (center) return { point: pt0, circle: ci1, center };
  }

  const ci0 = maps.circles.get(id0);
  const pt1 = maps.points.get(id1);
  if (ci0 && pt1) {
    const center = maps.points.get(ci0.centerId);
    if (center) return { point: pt1, circle: ci0, center };
  }

  return null;
}

export interface SegmentAngleRays {
  vertex: { x: number; y: number };
  u1: { x: number; y: number }; // unit ray along segment 1 from vertex
  u2: { x: number; y: number }; // unit ray along segment 2 from vertex
  flip1: 1 | -1; // u1 = flip1 * normalize(b1 - a1)
  flip2: 1 | -1; // u2 = flip2 * normalize(b2 - a2)
  angleDeg: number; // angle in [0, 180] between u1 and u2
  isParallel: boolean;
}

/**
 * Resolves canonical segment-oriented unit rays (`u1`, `u2`) and vertex for the angle
 * between two line segments `[a1, b1]` and `[a2, b2]`, independent of draw order (`p1 -> p2`):
 * - Non-crossing segments (V-corner, endpoint touch, disjoint): each ray points from the
 *   infinite-line intersection `vertex` toward the actual segment's midpoint (never backward).
 * - T-junction (one segment crosses `vertex` strictly in its interior): the non-crossing stem
 *   points toward its midpoint and the crossing bar is oriented so `dot(u1, u2) >= 0` (acute).
 * - X-crossing (both segments cross `vertex` strictly in their interior): oriented so
 *   `dot(u1, u2) >= 0` (acute).
 * - Nearly parallel (`|cross(d1, d2)| < 1e-8`): `vertex` is the midpoint of segment midpoints,
 *   `flip1 = 1`, `flip2 = dot(d1, d2) >= 0 ? 1 : -1`, `angleDeg = 0`, `isParallel = true`.
 */
export function resolveSegmentAngleRays(
  a1: { x: number; y: number },
  b1: { x: number; y: number },
  a2: { x: number; y: number },
  b2: { x: number; y: number },
): SegmentAngleRays | null {
  const v1x = b1.x - a1.x;
  const v1y = b1.y - a1.y;
  const v2x = b2.x - a2.x;
  const v2y = b2.y - a2.y;
  const len1 = Math.hypot(v1x, v1y);
  const len2 = Math.hypot(v2x, v2y);
  if (len1 <= EPS || len2 <= EPS) return null;

  const d1x = v1x / len1;
  const d1y = v1y / len1;
  const d2x = v2x / len2;
  const d2y = v2y / len2;

  const mid1x = (a1.x + b1.x) * 0.5;
  const mid1y = (a1.y + b1.y) * 0.5;
  const mid2x = (a2.x + b2.x) * 0.5;
  const mid2y = (a2.y + b2.y) * 0.5;

  const crossD = d1x * d2y - d1y * d2x;
  if (Math.abs(crossD) < 1e-8) {
    const dotD = d1x * d2x + d1y * d2y;
    const flip1: 1 | -1 = 1;
    const flip2: 1 | -1 = dotD >= 0 ? 1 : -1;
    return {
      vertex: { x: (mid1x + mid2x) * 0.5, y: (mid1y + mid2y) * 0.5 },
      u1: { x: d1x, y: d1y },
      u2: { x: flip2 * d2x, y: flip2 * d2y },
      flip1,
      flip2,
      angleDeg: 0,
      isParallel: true,
    };
  }

  const denom = v1x * v2y - v1y * v2x;
  const dx = a2.x - a1.x;
  const dy = a2.y - a1.y;
  const t1 = (dx * v2y - dy * v2x) / denom;
  const t2 = (dx * v1y - dy * v1x) / denom;
  const vx = a1.x + t1 * v1x;
  const vy = a1.y + t1 * v1y;

  const CROSS_TOL = 1e-3;
  const crosses1 = t1 > CROSS_TOL && t1 < 1 - CROSS_TOL;
  const crosses2 = t2 > CROSS_TOL && t2 < 1 - CROSS_TOL;

  let flip1: 1 | -1;
  let flip2: 1 | -1;

  if (!crosses1 && !crosses2) {
    flip1 = d1x * (mid1x - vx) + d1y * (mid1y - vy) >= 0 ? 1 : -1;
    flip2 = d2x * (mid2x - vx) + d2y * (mid2y - vy) >= 0 ? 1 : -1;
  } else if (crosses1 && !crosses2) {
    flip2 = d2x * (mid2x - vx) + d2y * (mid2y - vy) >= 0 ? 1 : -1;
    const u2x = flip2 * d2x;
    const u2y = flip2 * d2y;
    flip1 = d1x * u2x + d1y * u2y >= 0 ? 1 : -1;
  } else if (!crosses1 && crosses2) {
    flip1 = d1x * (mid1x - vx) + d1y * (mid1y - vy) >= 0 ? 1 : -1;
    const u1x = flip1 * d1x;
    const u1y = flip1 * d1y;
    flip2 = u1x * d2x + u1y * d2y >= 0 ? 1 : -1;
  } else {
    flip1 = 1;
    flip2 = d1x * d2x + d1y * d2y >= 0 ? 1 : -1;
  }

  const u1 = { x: flip1 * d1x, y: flip1 * d1y };
  const u2 = { x: flip2 * d2x, y: flip2 * d2y };
  const dot = u1.x * u2.x + u1.y * u2.y;
  const cross = u1.x * u2.y - u1.y * u2.x;
  const angleDeg = (Math.atan2(Math.abs(cross), dot) * 180) / Math.PI;

  return {
    vertex: { x: vx, y: vy },
    u1,
    u2,
    flip1,
    flip2,
    angleDeg,
    isParallel: false,
  };
}

/**
 * Evaluates the exact live scalar measurement for a constraint (inches for lengths,
 * distances, radii, diameters; degrees in [0, 180] for angles).
 * Returns null for geometric-only constraints or unresolved entities.
 */
export function evaluateConstraintValue(
  doc: DrawingDocument,
  constraint: DrawingConstraint,
): number | null {
  const maps = buildEntityMaps(doc);
  const ids = constraint.entityIds;

  switch (constraint.kind) {
    case 'length': {
      if (ids.length === 1) {
        const pts = getLinePoints(maps, ids[0]);
        if (!pts) return null;
        return Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      }
      if (ids.length >= 2) {
        const p1 = maps.points.get(ids[0]);
        const p2 = maps.points.get(ids[1]);
        if (!p1 || !p2) return null;
        return Math.hypot(p2.x - p1.x, p2.y - p1.y);
      }
      return null;
    }

    case 'distance': {
      if (ids.length < 2) return null;
      const p1 = maps.points.get(ids[0]);
      const p2 = maps.points.get(ids[1]);
      if (p1 && p2) {
        return Math.hypot(p2.x - p1.x, p2.y - p1.y);
      }

      const ptLine = resolvePointAndLine(maps, ids);
      if (ptLine) {
        return pointToLineDistance(ptLine.point, ptLine.p1, ptLine.p2);
      }

      const l1 = getLinePoints(maps, ids[0]);
      const l2 = getLinePoints(maps, ids[1]);
      if (l1 && l2) {
        const mid2: DrawingPoint = {
          id: '',
          x: (l2[0].x + l2[1].x) * 0.5,
          y: (l2[0].y + l2[1].y) * 0.5,
        };
        return pointToLineDistance(mid2, l1[0], l1[1]);
      }
      return null;
    }

    case 'angle': {
      if (ids.length < 2) return null;
      const l1 = getLinePoints(maps, ids[0]);
      const l2 = getLinePoints(maps, ids[1]);
      if (!l1 || !l2) return null;
      const rays = resolveSegmentAngleRays(l1[0], l1[1], l2[0], l2[1]);
      return rays ? rays.angleDeg : null;
    }

    case 'radius': {
      const circle = maps.circles.get(ids[0]);
      return circle ? circle.radius : null;
    }

    case 'diameter': {
      const circle = maps.circles.get(ids[0]);
      return circle ? circle.radius * 2 : null;
    }

    default:
      return null;
  }
}

function getEntityCenter(
  maps: DrawingEntityMaps,
  id: string,
): { x: number; y: number } | null {
  const pt = maps.points.get(id);
  if (pt) return { x: pt.x, y: pt.y };

  const linePts = getLinePoints(maps, id);
  if (linePts) {
    return {
      x: (linePts[0].x + linePts[1].x) * 0.5,
      y: (linePts[0].y + linePts[1].y) * 0.5,
    };
  }

  const circle = maps.circles.get(id);
  if (circle) {
    const center = maps.points.get(circle.centerId);
    if (center) return { x: center.x, y: center.y };
  }

  const text = maps.texts.get(id);
  if (text) return { x: text.x, y: text.y };

  return null;
}

/**
 * Computes the 2D canvas anchor position for a constraint badge / dimension callout
 * (before applying `constraint.labelOffset`).
 */
export function getConstraintAnchor(
  doc: DrawingDocument,
  constraint: DrawingConstraint,
): { x: number; y: number } | null {
  const maps = buildEntityMaps(doc);
  const ids = constraint.entityIds;

  switch (constraint.kind) {
    case 'length': {
      if (ids.length === 1) {
        const pts = getLinePoints(maps, ids[0]);
        if (pts) {
          return {
            x: (pts[0].x + pts[1].x) * 0.5,
            y: (pts[0].y + pts[1].y) * 0.5,
          };
        }
      }
      if (ids.length >= 2) {
        const p1 = maps.points.get(ids[0]);
        const p2 = maps.points.get(ids[1]);
        if (p1 && p2) {
          return { x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5 };
        }
      }
      return null;
    }

    case 'distance': {
      if (ids.length < 2) return null;
      const p1 = maps.points.get(ids[0]);
      const p2 = maps.points.get(ids[1]);
      if (p1 && p2) {
        return { x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5 };
      }

      const ptLine = resolvePointAndLine(maps, ids);
      if (ptLine) {
        const proj = projectPointOntoLine(ptLine.point, ptLine.p1, ptLine.p2);
        return {
          x: (ptLine.point.x + proj.x) * 0.5,
          y: (ptLine.point.y + proj.y) * 0.5,
        };
      }

      const l1 = getLinePoints(maps, ids[0]);
      const l2 = getLinePoints(maps, ids[1]);
      if (l1 && l2) {
        const mid2 = {
          x: (l2[0].x + l2[1].x) * 0.5,
          y: (l2[0].y + l2[1].y) * 0.5,
        };
        const proj = projectPointOntoLine(mid2, l1[0], l1[1]);
        return {
          x: (mid2.x + proj.x) * 0.5,
          y: (mid2.y + proj.y) * 0.5,
        };
      }

      const c0 = getEntityCenter(maps, ids[0]);
      const c1 = getEntityCenter(maps, ids[1]);
      if (c0 && c1) {
        return { x: (c0.x + c1.x) * 0.5, y: (c0.y + c1.y) * 0.5 };
      }
      return null;
    }

    case 'angle': {
      if (ids.length < 2) return null;
      const l1 = maps.lines.get(ids[0]);
      const l2 = maps.lines.get(ids[1]);
      if (!l1 || !l2) return null;
      const a1 = maps.points.get(l1.p1Id);
      const b1 = maps.points.get(l1.p2Id);
      const a2 = maps.points.get(l2.p1Id);
      const b2 = maps.points.get(l2.p2Id);
      if (!a1 || !b1 || !a2 || !b2) return null;

      // Prefer exact shared vertex if the two lines meet at an endpoint
      if (l1.p1Id === l2.p1Id || l1.p1Id === l2.p2Id) {
        return { x: a1.x, y: a1.y };
      }
      if (l1.p2Id === l2.p1Id || l1.p2Id === l2.p2Id) {
        return { x: b1.x, y: b1.y };
      }

      const mid1 = { x: (a1.x + b1.x) * 0.5, y: (a1.y + b1.y) * 0.5 };
      const mid2 = { x: (a2.x + b2.x) * 0.5, y: (a2.y + b2.y) * 0.5 };
      const fallback = {
        x: (mid1.x + mid2.x) * 0.5,
        y: (mid1.y + mid2.y) * 0.5,
      };

      const d1x = b1.x - a1.x;
      const d1y = b1.y - a1.y;
      const d2x = b2.x - a2.x;
      const d2y = b2.y - a2.y;
      const denom = d1x * d2y - d1y * d2x;
      if (Math.abs(denom) > 1e-8) {
        const t = ((a2.x - a1.x) * d2y - (a2.y - a1.y) * d2x) / denom;
        const ix = a1.x + t * d1x;
        const iy = a1.y + t * d1y;
        const span = Math.hypot(d1x, d1y) + Math.hypot(d2x, d2y) + 1;
        if (Math.hypot(ix - fallback.x, iy - fallback.y) <= span * 2) {
          return { x: ix, y: iy };
        }
      }
      return fallback;
    }

    case 'fix': {
      const pt = maps.points.get(ids[0]);
      if (pt) return { x: pt.x, y: pt.y };
      if (constraint.x !== undefined && constraint.y !== undefined) {
        return { x: constraint.x, y: constraint.y };
      }
      return null;
    }

    case 'radius':
    case 'diameter': {
      const circle = maps.circles.get(ids[0]);
      if (!circle) return null;
      const center = maps.points.get(circle.centerId);
      if (!center) return null;
      const offset = circle.radius * Math.SQRT1_2;
      return { x: center.x + offset, y: center.y + offset };
    }

    case 'point-on-line':
    case 'midpoint': {
      const ptLine = resolvePointAndLine(maps, ids);
      return ptLine ? { x: ptLine.point.x, y: ptLine.point.y } : null;
    }

    case 'point-on-circle': {
      const ptCircle = resolvePointAndCircle(maps, ids);
      return ptCircle ? { x: ptCircle.point.x, y: ptCircle.point.y } : null;
    }

    case 'horizontal':
    case 'vertical': {
      if (ids.length === 1) {
        return getEntityCenter(maps, ids[0]);
      }
      if (ids.length >= 2) {
        const p1 = maps.points.get(ids[0]);
        const p2 = maps.points.get(ids[1]);
        if (p1 && p2) {
          return { x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5 };
        }
      }
      return null;
    }

    case 'coincident':
    case 'parallel':
    case 'perpendicular':
    case 'collinear':
    case 'equal': {
      const centers: Array<{ x: number; y: number }> = [];
      for (const id of ids) {
        const c = getEntityCenter(maps, id);
        if (c) centers.push(c);
      }
      if (centers.length === 0) return null;
      let sx = 0;
      let sy = 0;
      for (const c of centers) {
        sx += c.x;
        sy += c.y;
      }
      return { x: sx / centers.length, y: sy / centers.length };
    }
  }
}

/**
 * Applies an optional `{ dx, dy }` constraint label offset to a base 2D position.
 */
export function applyConstraintLabelOffset(
  base: { x: number; y: number },
  labelOffset?: { dx: number; dy: number },
): { x: number; y: number } {
  if (
    !labelOffset ||
    !Number.isFinite(labelOffset.dx) ||
    !Number.isFinite(labelOffset.dy)
  ) {
    return { x: base.x, y: base.y };
  }
  return { x: base.x + labelOffset.dx, y: base.y + labelOffset.dy };
}

/**
 * Returns every entity ID referenced directly or transitively by `constraint`
 * (including endpoints of referenced lines and center points of referenced circles)
 * so hovering a constraint highlights all related geometry.
 */
export function getConstraintReferencedEntityIds(
  doc: DrawingDocument,
  constraint: DrawingConstraint,
): Set<string> {
  const maps = buildEntityMaps(doc);
  const result = new Set<string>();

  for (const id of constraint.entityIds) {
    result.add(id);
    const line = maps.lines.get(id);
    if (line) {
      result.add(line.p1Id);
      result.add(line.p2Id);
    }
    const circle = maps.circles.get(id);
    if (circle) {
      result.add(circle.centerId);
    }
  }

  return result;
}

/**
 * Computes the 2D axis-aligned bounding box of all geometry and text in `doc`.
 * Returns `null` when the drawing contains no points, circles, or texts.
 */
export function computeDrawingBounds(doc: DrawingDocument): DrawingBounds | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const include = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  const pointMap = new Map<string, DrawingPoint>();
  for (const p of doc.points) {
    pointMap.set(p.id, p);
    include(p.x, p.y);
  }

  for (const c of doc.circles) {
    const center = pointMap.get(c.centerId);
    if (center && Number.isFinite(c.radius) && c.radius > 0) {
      include(center.x - c.radius, center.y - c.radius);
      include(center.x + c.radius, center.y + c.radius);
    }
  }

  for (const t of doc.texts) {
    include(t.x, t.y);
  }

  if (minX === Infinity) return null;
  return { minX, maxX, minY, maxY };
}

/**
 * Creates a parametric rectangle with 4 corner points, 4 connected lines
 * (bottom, right, top, left), and automatic horizontal (bottom & top) +
 * vertical (left & right) constraints. Does not mutate `doc`.
 */
export function createParametricRectangle(
  doc: DrawingDocument,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  construction?: boolean,
): ParametricRectangleResult {
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const bottom = Math.min(y1, y2);
  const top = Math.max(y1, y2);

  const pBL: DrawingPoint = { id: generateDrawingId('pt'), x: left, y: bottom };
  const pBR: DrawingPoint = { id: generateDrawingId('pt'), x: right, y: bottom };
  const pTR: DrawingPoint = { id: generateDrawingId('pt'), x: right, y: top };
  const pTL: DrawingPoint = { id: generateDrawingId('pt'), x: left, y: top };

  const makeLine = (p1Id: string, p2Id: string): DrawingLine => {
    const line: DrawingLine = { id: generateDrawingId('ln'), p1Id, p2Id };
    if (construction) line.construction = true;
    return line;
  };

  const bottomLine = makeLine(pBL.id, pBR.id);
  const rightLine = makeLine(pBR.id, pTR.id);
  const topLine = makeLine(pTL.id, pTR.id);
  const leftLine = makeLine(pBL.id, pTL.id);

  const cBottom: DrawingConstraint = {
    id: generateDrawingId('cn'),
    kind: 'horizontal',
    entityIds: [bottomLine.id],
  };
  const cTop: DrawingConstraint = {
    id: generateDrawingId('cn'),
    kind: 'horizontal',
    entityIds: [topLine.id],
  };
  const cLeft: DrawingConstraint = {
    id: generateDrawingId('cn'),
    kind: 'vertical',
    entityIds: [leftLine.id],
  };
  const cRight: DrawingConstraint = {
    id: generateDrawingId('cn'),
    kind: 'vertical',
    entityIds: [rightLine.id],
  };

  const nextDoc = cloneDrawingDocument(doc);
  nextDoc.points.push(pBL, pBR, pTR, pTL);
  nextDoc.lines.push(bottomLine, rightLine, topLine, leftLine);
  nextDoc.constraints.push(cBottom, cTop, cLeft, cRight);

  return {
    doc: nextDoc,
    pointIds: [pBL.id, pBR.id, pTR.id, pTL.id],
    lineIds: [bottomLine.id, rightLine.id, topLine.id, leftLine.id],
    constraintIds: [cBottom.id, cTop.id, cLeft.id, cRight.id],
  };
}

/**
 * Deletes entities (points, lines, circles, texts, and/or constraints) with clean
 * cascading cleanup:
 * - Deleting a point removes any lines/circles referencing it.
 * - Deleting a line/circle removes endpoints/centers that were used by deleted shapes
 *   and are not referenced by any surviving line/circle, while preserving explicitly
 *   standalone points and points shared with surviving shapes.
 * - Removing any entity removes all constraints referencing it.
 * Does not mutate `doc`.
 */
export function deleteDrawingEntities(
  doc: DrawingDocument,
  ids: Iterable<string>,
): DrawingDocument {
  const deleteSet = new Set(ids);
  if (deleteSet.size === 0) {
    return cloneDrawingDocument(doc);
  }

  const explicitlyRemovedPoints = new Set<string>();
  for (const p of doc.points) {
    if (deleteSet.has(p.id)) {
      explicitlyRemovedPoints.add(p.id);
    }
  }

  const removedLineIds = new Set<string>();
  const survivingLines: DrawingLine[] = [];
  for (const l of doc.lines) {
    if (
      deleteSet.has(l.id) ||
      explicitlyRemovedPoints.has(l.p1Id) ||
      explicitlyRemovedPoints.has(l.p2Id)
    ) {
      removedLineIds.add(l.id);
    } else {
      survivingLines.push(l);
    }
  }

  const removedCircleIds = new Set<string>();
  const survivingCircles: DrawingCircle[] = [];
  for (const c of doc.circles) {
    if (deleteSet.has(c.id) || explicitlyRemovedPoints.has(c.centerId)) {
      removedCircleIds.add(c.id);
    } else {
      survivingCircles.push(c);
    }
  }

  // Track points belonging to removed vs surviving lines/circles.
  const pointsUsedByRemovedShapes = new Set<string>();
  for (const l of doc.lines) {
    if (removedLineIds.has(l.id)) {
      pointsUsedByRemovedShapes.add(l.p1Id);
      pointsUsedByRemovedShapes.add(l.p2Id);
    }
  }
  for (const c of doc.circles) {
    if (removedCircleIds.has(c.id)) {
      pointsUsedByRemovedShapes.add(c.centerId);
    }
  }

  const pointsUsedBySurvivingShapes = new Set<string>();
  for (const l of survivingLines) {
    pointsUsedBySurvivingShapes.add(l.p1Id);
    pointsUsedBySurvivingShapes.add(l.p2Id);
  }
  for (const c of survivingCircles) {
    pointsUsedBySurvivingShapes.add(c.centerId);
  }

  const removedPointIds = new Set<string>(explicitlyRemovedPoints);
  const survivingPoints: DrawingPoint[] = [];
  for (const p of doc.points) {
    const orphanedByShapeDelete =
      pointsUsedByRemovedShapes.has(p.id) &&
      !pointsUsedBySurvivingShapes.has(p.id);
    if (explicitlyRemovedPoints.has(p.id) || orphanedByShapeDelete) {
      removedPointIds.add(p.id);
    } else {
      survivingPoints.push({ id: p.id, x: p.x, y: p.y });
    }
  }

  const removedTextIds = new Set<string>();
  const survivingTexts: DrawingText[] = [];
  for (const t of doc.texts) {
    if (deleteSet.has(t.id)) {
      removedTextIds.add(t.id);
    } else {
      survivingTexts.push({ id: t.id, x: t.x, y: t.y, text: t.text });
    }
  }

  const allRemovedIds = new Set<string>([
    ...deleteSet,
    ...removedPointIds,
    ...removedLineIds,
    ...removedCircleIds,
    ...removedTextIds,
  ]);

  const survivingConstraints = doc.constraints
    .filter(
      (c) =>
        !allRemovedIds.has(c.id) &&
        c.entityIds.every((eid) => !allRemovedIds.has(eid)),
    )
    .map(cloneDrawingConstraint);

  const result: DrawingDocument = {
    points: survivingPoints,
    lines: survivingLines.map((l) => {
      const copy: DrawingLine = { id: l.id, p1Id: l.p1Id, p2Id: l.p2Id };
      if (l.construction !== undefined) copy.construction = l.construction;
      return copy;
    }),
    circles: survivingCircles.map((c) => {
      const copy: DrawingCircle = {
        id: c.id,
        centerId: c.centerId,
        radius: c.radius,
      };
      if (c.construction !== undefined) copy.construction = c.construction;
      return copy;
    }),
    texts: survivingTexts,
    constraints: survivingConstraints,
    gridSnap: {
      enabled: doc.gridSnap.enabled,
      step: doc.gridSnap.step,
    },
  };

  if (doc.regionDepths !== undefined) {
    const survivingRegionDepths = doc.regionDepths
      .filter(
        (rd) =>
          !deleteSet.has(rd.id) &&
          rd.edgeIds.every((eid) => !removedLineIds.has(eid)),
      )
      .map(cloneDrawingRegionDepth);
    result.regionDepths = survivingRegionDepths;
  }

  return result;
}
