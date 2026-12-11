import type {
  DrawingConstraint,
  DrawingDocument,
  DrawingDragTarget,
  DrawingSolveResult,
} from '../types';
import {
  buildEntityMaps,
  cloneDrawingDocument,
  evaluateConstraintValue,
  resolvePointAndCircle,
  resolvePointAndLine,
  resolveSegmentAngleRays,
} from './geometry';

export type { DrawingDragTarget, DrawingSolveResult };

const EPS = 1e-12;
const MIN_CIRCLE_RADIUS = 1e-4;
const CONFLICT_TOLERANCE = 1e-3;
const DEFAULT_DRAG_WEIGHT = 0.05;
const SOLVER_CONVERGE_TOL = 1e-9;
const COMPONENT_SATISFIED_TOL = 1e-7;
const STAY_ANCHOR_WEIGHT = 0.003;
const STAY_ANCHOR_REFINE_WEIGHT = 1e-5;
const PROJ_ANCHOR_WEIGHT = 1e-4;
const POLISH_RESIDUAL_TOL = 1e-9;

type CompiledConstraint =
  | {
      id: string;
      rows: 1;
      kind: 'length';
      p1: number;
      p2: number;
      target: number;
    }
  | {
      id: string;
      rows: 2;
      kind: 'coincident';
      p1: number;
      p2: number;
    }
  | {
      id: string;
      rows: 1;
      kind: 'point-line-distance';
      pt: number;
      p1: number;
      p2: number;
      signedTarget: number;
    }
  | {
      id: string;
      rows: 1;
      kind: 'angle-delta';
      a1: number;
      b1: number;
      a2: number;
      b2: number;
      cosT: number;
      sinT: number;
    }
  | {
      id: string;
      rows: 1;
      kind: 'horizontal';
      p1: number;
      p2: number;
    }
  | {
      id: string;
      rows: 1;
      kind: 'vertical';
      p1: number;
      p2: number;
    }
  | {
      id: string;
      rows: 2;
      kind: 'fix';
      pt: number;
      tx: number;
      ty: number;
    }
  | {
      id: string;
      rows: 1;
      kind: 'radius';
      rVar: number;
      target: number;
    }
  | {
      id: string;
      rows: 1;
      kind: 'diameter';
      rVar: number;
      target: number;
    }
  | {
      id: string;
      rows: 1;
      kind: 'equal-lines';
      a1: number;
      b1: number;
      a2: number;
      b2: number;
    }
  | {
      id: string;
      rows: 1;
      kind: 'equal-circles';
      r1Var: number;
      r2Var: number;
    }
  | {
      id: string;
      rows: 1;
      kind: 'point-on-circle';
      pt: number;
      center: number;
      rVar: number;
    }
  | {
      id: string;
      rows: 2;
      kind: 'midpoint';
      pt: number;
      p1: number;
      p2: number;
    };

interface CompiledDrag {
  pt: number;
  tx: number;
  ty: number;
  weight: number;
}

interface CompiledAnchor {
  varIdx: number;
  target: number;
  weight: number;
}

interface VariableLayout {
  numVars: number;
  numPoints: number;
  numCircles: number;
  pointVar: Map<string, number>;
  circleVar: Map<string, number>;
  x: Float64Array;
}

function buildVariableLayout(doc: DrawingDocument): VariableLayout {
  const numPoints = doc.points.length;
  const numCircles = doc.circles.length;
  const numVars = numPoints * 2 + numCircles;
  const pointVar = new Map<string, number>();
  const circleVar = new Map<string, number>();
  const x = new Float64Array(numVars);

  for (let i = 0; i < numPoints; i++) {
    const p = doc.points[i];
    const base = i * 2;
    pointVar.set(p.id, base);
    x[base] = p.x;
    x[base + 1] = p.y;
  }

  for (let j = 0; j < numCircles; j++) {
    const c = doc.circles[j];
    const idx = numPoints * 2 + j;
    circleVar.set(c.id, idx);
    x[idx] = Math.max(MIN_CIRCLE_RADIUS, c.radius);
  }

  return { numVars, numPoints, numCircles, pointVar, circleVar, x };
}

function compileDrivingConstraints(
  doc: DrawingDocument,
  layout: VariableLayout,
): CompiledConstraint[] {
  const maps = buildEntityMaps(doc);
  const compiled: CompiledConstraint[] = [];
  const { pointVar, circleVar, x } = layout;

  const getLineVars = (lineId: string): [number, number] | null => {
    const line = maps.lines.get(lineId);
    if (!line) return null;
    const p1 = pointVar.get(line.p1Id);
    const p2 = pointVar.get(line.p2Id);
    if (p1 === undefined || p2 === undefined) return null;
    return [p1, p2];
  };

  for (const c of doc.constraints) {
    if (c.driven) continue;
    const ids = c.entityIds;

    switch (c.kind) {
      case 'length': {
        let p1: number | undefined;
        let p2: number | undefined;
        if (ids.length === 1) {
          const lv = getLineVars(ids[0]);
          if (lv) [p1, p2] = lv;
        } else if (ids.length >= 2) {
          p1 = pointVar.get(ids[0]);
          p2 = pointVar.get(ids[1]);
        }
        if (p1 === undefined || p2 === undefined) break;
        const initLen = Math.hypot(x[p2] - x[p1], x[p2 + 1] - x[p1 + 1]);
        const target = Math.max(0, c.value ?? initLen);
        if (target <= EPS) {
          compiled.push({ id: c.id, rows: 2, kind: 'coincident', p1, p2 });
        } else {
          compiled.push({ id: c.id, rows: 1, kind: 'length', p1, p2, target });
        }
        break;
      }

      case 'distance': {
        if (ids.length < 2) break;
        const vp1 = pointVar.get(ids[0]);
        const vp2 = pointVar.get(ids[1]);
        if (vp1 !== undefined && vp2 !== undefined) {
          const initDist = Math.hypot(x[vp2] - x[vp1], x[vp2 + 1] - x[vp1 + 1]);
          const target = Math.max(0, c.value ?? initDist);
          if (target <= EPS) {
            compiled.push({
              id: c.id,
              rows: 2,
              kind: 'coincident',
              p1: vp1,
              p2: vp2,
            });
          } else {
            compiled.push({
              id: c.id,
              rows: 1,
              kind: 'length',
              p1: vp1,
              p2: vp2,
              target,
            });
          }
          break;
        }

        const ptLine = resolvePointAndLine(maps, ids);
        if (ptLine) {
          const pt = pointVar.get(ptLine.point.id);
          const p1 = pointVar.get(ptLine.p1.id);
          const p2 = pointVar.get(ptLine.p2.id);
          if (pt === undefined || p1 === undefined || p2 === undefined) break;
          const dx = x[p2] - x[p1];
          const dy = x[p2 + 1] - x[p1 + 1];
          const len = Math.hypot(dx, dy);
          const s0 =
            len > EPS
              ? (dx * (x[pt + 1] - x[p1 + 1]) - dy * (x[pt] - x[p1])) / len
              : 0;
          const side = s0 >= 0 ? 1 : -1;
          const distTarget = Math.max(0, c.value ?? Math.abs(s0));
          compiled.push({
            id: c.id,
            rows: 1,
            kind: 'point-line-distance',
            pt,
            p1,
            p2,
            signedTarget: side * distTarget,
          });
          break;
        }

        if (ids[0] !== ids[1]) {
          const l1 = getLineVars(ids[0]);
          const l2 = getLineVars(ids[1]);
          if (l1 && l2) {
            const [p1, p2] = l1;
            const [q1, q2] = l2;
            const dx = x[p2] - x[p1];
            const dy = x[p2 + 1] - x[p1 + 1];
            const len = Math.hypot(dx, dy);
            const mx = (x[q1] + x[q2]) * 0.5;
            const my = (x[q1 + 1] + x[q2 + 1]) * 0.5;
            const sMid =
              len > EPS
                ? (dx * (my - x[p1 + 1]) - dy * (mx - x[p1])) / len
                : 0;
            const side = sMid >= 0 ? 1 : -1;
            const distTarget = Math.max(0, c.value ?? Math.abs(sMid));
            const signedTarget = side * distTarget;
            compiled.push(
              {
                id: c.id,
                rows: 1,
                kind: 'point-line-distance',
                pt: q1,
                p1,
                p2,
                signedTarget,
              },
              {
                id: c.id,
                rows: 1,
                kind: 'point-line-distance',
                pt: q2,
                p1,
                p2,
                signedTarget,
              },
            );
          }
        }
        break;
      }

      case 'angle': {
        if (ids.length < 2) break;
        const l1 = getLineVars(ids[0]);
        const l2 = getLineVars(ids[1]);
        if (!l1 || !l2) break;
        let [a1, b1] = l1;
        let [a2, b2] = l2;
        const rays = resolveSegmentAngleRays(
          { x: x[a1], y: x[a1 + 1] },
          { x: x[b1], y: x[b1 + 1] },
          { x: x[a2], y: x[a2 + 1] },
          { x: x[b2], y: x[b2 + 1] },
        );
        if (rays) {
          if (rays.flip1 === -1) [a1, b1] = [b1, a1];
          if (rays.flip2 === -1) [a2, b2] = [b2, a2];
        }
        const d1x = x[b1] - x[a1];
        const d1y = x[b1 + 1] - x[a1 + 1];
        const d2x = x[b2] - x[a2];
        const d2y = x[b2 + 1] - x[a2 + 1];
        const len1 = Math.hypot(d1x, d1y);
        const len2 = Math.hypot(d2x, d2y);
        let sign = 1;
        let initAngleDeg = 0;
        if (len1 > EPS && len2 > EPS) {
          const u1x = d1x / len1;
          const u1y = d1y / len1;
          const u2x = d2x / len2;
          const u2y = d2y / len2;
          const cross0 = u1x * u2y - u1y * u2x;
          const dot0 = u1x * u2x + u1y * u2y;
          sign = cross0 >= 0 ? 1 : -1;
          initAngleDeg = (Math.atan2(Math.abs(cross0), dot0) * 180) / Math.PI;
        }
        const targetDeg = Math.min(180, Math.max(0, c.value ?? initAngleDeg));
        const targetRad = sign * ((targetDeg * Math.PI) / 180);
        compiled.push({
          id: c.id,
          rows: 1,
          kind: 'angle-delta',
          a1,
          b1,
          a2,
          b2,
          cosT: Math.cos(targetRad),
          sinT: Math.sin(targetRad),
        });
        break;
      }

      case 'parallel': {
        if (ids.length < 2) break;
        const l1 = getLineVars(ids[0]);
        const l2 = getLineVars(ids[1]);
        if (!l1 || !l2) break;
        const [a1, b1] = l1;
        const [a2, b2] = l2;
        const d1x = x[b1] - x[a1];
        const d1y = x[b1 + 1] - x[a1 + 1];
        const d2x = x[b2] - x[a2];
        const d2y = x[b2 + 1] - x[a2 + 1];
        const dot0 = d1x * d2x + d1y * d2y;
        const sign = dot0 >= 0 ? 1 : -1;
        compiled.push({
          id: c.id,
          rows: 1,
          kind: 'angle-delta',
          a1,
          b1,
          a2,
          b2,
          cosT: sign,
          sinT: 0,
        });
        break;
      }

      case 'perpendicular': {
        if (ids.length < 2) break;
        const l1 = getLineVars(ids[0]);
        const l2 = getLineVars(ids[1]);
        if (!l1 || !l2) break;
        const [a1, b1] = l1;
        const [a2, b2] = l2;
        const d1x = x[b1] - x[a1];
        const d1y = x[b1 + 1] - x[a1 + 1];
        const d2x = x[b2] - x[a2];
        const d2y = x[b2 + 1] - x[a2 + 1];
        const cross0 = d1x * d2y - d1y * d2x;
        const sign = cross0 >= 0 ? 1 : -1;
        compiled.push({
          id: c.id,
          rows: 1,
          kind: 'angle-delta',
          a1,
          b1,
          a2,
          b2,
          cosT: 0,
          sinT: sign,
        });
        break;
      }

      case 'collinear': {
        if (ids.length < 2 || ids[0] === ids[1]) break;
        const l1 = getLineVars(ids[0]);
        const l2 = getLineVars(ids[1]);
        if (!l1 || !l2) break;
        const [a1, b1] = l1;
        const [a2, b2] = l2;
        compiled.push(
          {
            id: c.id,
            rows: 1,
            kind: 'point-line-distance',
            pt: a2,
            p1: a1,
            p2: b1,
            signedTarget: 0,
          },
          {
            id: c.id,
            rows: 1,
            kind: 'point-line-distance',
            pt: b2,
            p1: a1,
            p2: b1,
            signedTarget: 0,
          },
        );
        break;
      }

      case 'horizontal': {
        let p1: number | undefined;
        let p2: number | undefined;
        if (ids.length === 1) {
          const lv = getLineVars(ids[0]);
          if (lv) [p1, p2] = lv;
        } else if (ids.length >= 2) {
          p1 = pointVar.get(ids[0]);
          p2 = pointVar.get(ids[1]);
        }
        if (p1 === undefined || p2 === undefined) break;
        compiled.push({ id: c.id, rows: 1, kind: 'horizontal', p1, p2 });
        break;
      }

      case 'vertical': {
        let p1: number | undefined;
        let p2: number | undefined;
        if (ids.length === 1) {
          const lv = getLineVars(ids[0]);
          if (lv) [p1, p2] = lv;
        } else if (ids.length >= 2) {
          p1 = pointVar.get(ids[0]);
          p2 = pointVar.get(ids[1]);
        }
        if (p1 === undefined || p2 === undefined) break;
        compiled.push({ id: c.id, rows: 1, kind: 'vertical', p1, p2 });
        break;
      }

      case 'coincident': {
        if (ids.length < 2) break;
        const p1 = pointVar.get(ids[0]);
        const p2 = pointVar.get(ids[1]);
        if (p1 === undefined || p2 === undefined) break;
        compiled.push({ id: c.id, rows: 2, kind: 'coincident', p1, p2 });
        break;
      }

      case 'fix': {
        const pt = pointVar.get(ids[0]);
        if (pt === undefined) break;
        const tx = c.x !== undefined && Number.isFinite(c.x) ? c.x : x[pt];
        const ty = c.y !== undefined && Number.isFinite(c.y) ? c.y : x[pt + 1];
        compiled.push({ id: c.id, rows: 2, kind: 'fix', pt, tx, ty });
        break;
      }

      case 'radius': {
        const rVar = circleVar.get(ids[0]);
        if (rVar === undefined) break;
        const target = Math.max(MIN_CIRCLE_RADIUS, c.value ?? x[rVar]);
        compiled.push({ id: c.id, rows: 1, kind: 'radius', rVar, target });
        break;
      }

      case 'diameter': {
        const rVar = circleVar.get(ids[0]);
        if (rVar === undefined) break;
        const target = Math.max(2 * MIN_CIRCLE_RADIUS, c.value ?? 2 * x[rVar]);
        compiled.push({ id: c.id, rows: 1, kind: 'diameter', rVar, target });
        break;
      }

      case 'equal': {
        if (ids.length < 2) break;
        const l1 = getLineVars(ids[0]);
        const l2 = getLineVars(ids[1]);
        if (l1 && l2) {
          compiled.push({
            id: c.id,
            rows: 1,
            kind: 'equal-lines',
            a1: l1[0],
            b1: l1[1],
            a2: l2[0],
            b2: l2[1],
          });
          break;
        }
        const r1Var = circleVar.get(ids[0]);
        const r2Var = circleVar.get(ids[1]);
        if (r1Var !== undefined && r2Var !== undefined) {
          compiled.push({
            id: c.id,
            rows: 1,
            kind: 'equal-circles',
            r1Var,
            r2Var,
          });
        }
        break;
      }

      case 'point-on-line': {
        const ptLine = resolvePointAndLine(maps, ids);
        if (!ptLine) break;
        const pt = pointVar.get(ptLine.point.id);
        const p1 = pointVar.get(ptLine.p1.id);
        const p2 = pointVar.get(ptLine.p2.id);
        if (pt === undefined || p1 === undefined || p2 === undefined) break;
        compiled.push({
          id: c.id,
          rows: 1,
          kind: 'point-line-distance',
          pt,
          p1,
          p2,
          signedTarget: 0,
        });
        break;
      }

      case 'point-on-circle': {
        const ptCircle = resolvePointAndCircle(maps, ids);
        if (!ptCircle) break;
        const pt = pointVar.get(ptCircle.point.id);
        const center = pointVar.get(ptCircle.center.id);
        const rVar = circleVar.get(ptCircle.circle.id);
        if (pt === undefined || center === undefined || rVar === undefined) break;
        compiled.push({
          id: c.id,
          rows: 1,
          kind: 'point-on-circle',
          pt,
          center,
          rVar,
        });
        break;
      }

      case 'midpoint': {
        const ptLine = resolvePointAndLine(maps, ids);
        if (!ptLine) break;
        const pt = pointVar.get(ptLine.point.id);
        const p1 = pointVar.get(ptLine.p1.id);
        const p2 = pointVar.get(ptLine.p2.id);
        if (pt === undefined || p1 === undefined || p2 === undefined) break;
        compiled.push({
          id: c.id,
          rows: 2,
          kind: 'midpoint',
          pt,
          p1,
          p2,
        });
        break;
      }
    }
  }

  return compiled;
}

function compileDragTargets(
  dragTargets: DrawingDragTarget[] | undefined,
  layout: VariableLayout,
): CompiledDrag[] {
  if (!dragTargets || dragTargets.length === 0) return [];
  const result: CompiledDrag[] = [];
  for (const dt of dragTargets) {
    const pt = layout.pointVar.get(dt.pointId);
    if (pt === undefined) continue;
    if (!Number.isFinite(dt.x) || !Number.isFinite(dt.y)) continue;
    const weight =
      dt.weight !== undefined && Number.isFinite(dt.weight) && dt.weight > 0
        ? dt.weight
        : DEFAULT_DRAG_WEIGHT;
    result.push({ pt, tx: dt.x, ty: dt.y, weight });
  }
  return result;
}

function countRows(
  constraints: CompiledConstraint[],
  drags: CompiledDrag[],
  anchors: CompiledAnchor[] = [],
): number {
  let total = 0;
  for (const c of constraints) total += c.rows;
  total += drags.length * 2;
  total += anchors.length;
  return total;
}

/**
 * Evaluates residuals vector `r` and (when `J !== null`) dense analytical Jacobian `J`
 * (row-major `numRows × numVars`). Always accumulates (`+=`) into `J` to handle shared points.
 */
function evaluateSystem(
  x: Float64Array,
  numVars: number,
  constraints: CompiledConstraint[],
  drags: CompiledDrag[],
  r: Float64Array,
  J: Float64Array | null,
  anchors: CompiledAnchor[] = [],
): number {
  if (J) J.fill(0);

  let row = 0;
  const addJ = (rowIdx: number, colIdx: number, val: number) => {
    if (J) {
      J[rowIdx * numVars + colIdx] += val;
    }
  };

  for (const c of constraints) {
    switch (c.kind) {
      case 'length': {
        const dx = x[c.p2] - x[c.p1];
        const dy = x[c.p2 + 1] - x[c.p1 + 1];
        const len = Math.hypot(dx, dy);
        r[row] = len - c.target;
        if (J) {
          if (len > EPS) {
            const gx = dx / len;
            const gy = dy / len;
            addJ(row, c.p2, gx);
            addJ(row, c.p2 + 1, gy);
            addJ(row, c.p1, -gx);
            addJ(row, c.p1 + 1, -gy);
          } else {
            addJ(row, c.p2, 1);
            addJ(row, c.p1, -1);
          }
        }
        row += 1;
        break;
      }

      case 'coincident': {
        r[row] = x[c.p2] - x[c.p1];
        r[row + 1] = x[c.p2 + 1] - x[c.p1 + 1];
        if (J) {
          addJ(row, c.p2, 1);
          addJ(row, c.p1, -1);
          addJ(row + 1, c.p2 + 1, 1);
          addJ(row + 1, c.p1 + 1, -1);
        }
        row += 2;
        break;
      }

      case 'point-line-distance': {
        const x1 = x[c.p1];
        const y1 = x[c.p1 + 1];
        const x2 = x[c.p2];
        const y2 = x[c.p2 + 1];
        const px = x[c.pt];
        const py = x[c.pt + 1];
        const dx = x2 - x1;
        const dy = y2 - y1;
        const lenSq = dx * dx + dy * dy;
        const len = Math.sqrt(lenSq);
        if (len > EPS) {
          const s = (dx * (py - y1) - dy * (px - x1)) / len;
          r[row] = s - c.signedTarget;
          if (J) {
            const invL = 1 / len;
            const sOverL2 = s / lenSq;
            addJ(row, c.pt, -dy * invL);
            addJ(row, c.pt + 1, dx * invL);
            addJ(row, c.p1, (y2 - py) * invL + sOverL2 * dx);
            addJ(row, c.p1 + 1, (px - x2) * invL + sOverL2 * dy);
            addJ(row, c.p2, (py - y1) * invL - sOverL2 * dx);
            addJ(row, c.p2 + 1, (x1 - px) * invL - sOverL2 * dy);
          }
        } else {
          r[row] = -c.signedTarget;
        }
        row += 1;
        break;
      }

      case 'angle-delta': {
        const d1x = x[c.b1] - x[c.a1];
        const d1y = x[c.b1 + 1] - x[c.a1 + 1];
        const d2x = x[c.b2] - x[c.a2];
        const d2y = x[c.b2 + 1] - x[c.a2 + 1];
        const l1Sq = d1x * d1x + d1y * d1y;
        const l2Sq = d2x * d2x + d2y * d2y;
        if (l1Sq > EPS * EPS && l2Sq > EPS * EPS) {
          const invL1 = 1 / Math.sqrt(l1Sq);
          const invL2 = 1 / Math.sqrt(l2Sq);
          const u1x = d1x * invL1;
          const u1y = d1y * invL1;
          const u2x = d2x * invL2;
          const u2y = d2y * invL2;
          const rx = u1x * c.cosT - u1y * c.sinT;
          const ry = u1x * c.sinT + u1y * c.cosT;
          const cross = rx * u2y - ry * u2x;
          const dot = rx * u2x + ry * u2y;
          r[row] = Math.atan2(cross, dot);
          if (J) {
            // d(delta)/d(theta2) = +1, d(delta)/d(theta1) = -1
            addJ(row, c.b2, -d2y / l2Sq);
            addJ(row, c.b2 + 1, d2x / l2Sq);
            addJ(row, c.a2, d2y / l2Sq);
            addJ(row, c.a2 + 1, -d2x / l2Sq);

            addJ(row, c.b1, d1y / l1Sq);
            addJ(row, c.b1 + 1, -d1x / l1Sq);
            addJ(row, c.a1, -d1y / l1Sq);
            addJ(row, c.a1 + 1, d1x / l1Sq);
          }
        } else {
          r[row] = 0;
        }
        row += 1;
        break;
      }

      case 'horizontal': {
        r[row] = x[c.p2 + 1] - x[c.p1 + 1];
        if (J) {
          addJ(row, c.p2 + 1, 1);
          addJ(row, c.p1 + 1, -1);
        }
        row += 1;
        break;
      }

      case 'vertical': {
        r[row] = x[c.p2] - x[c.p1];
        if (J) {
          addJ(row, c.p2, 1);
          addJ(row, c.p1, -1);
        }
        row += 1;
        break;
      }

      case 'fix': {
        r[row] = x[c.pt] - c.tx;
        r[row + 1] = x[c.pt + 1] - c.ty;
        if (J) {
          addJ(row, c.pt, 1);
          addJ(row + 1, c.pt + 1, 1);
        }
        row += 2;
        break;
      }

      case 'radius': {
        r[row] = x[c.rVar] - c.target;
        if (J) {
          addJ(row, c.rVar, 1);
        }
        row += 1;
        break;
      }

      case 'diameter': {
        r[row] = 2 * x[c.rVar] - c.target;
        if (J) {
          addJ(row, c.rVar, 2);
        }
        row += 1;
        break;
      }

      case 'equal-lines': {
        const d1x = x[c.b1] - x[c.a1];
        const d1y = x[c.b1 + 1] - x[c.a1 + 1];
        const d2x = x[c.b2] - x[c.a2];
        const d2y = x[c.b2 + 1] - x[c.a2 + 1];
        const len1 = Math.hypot(d1x, d1y);
        const len2 = Math.hypot(d2x, d2y);
        r[row] = len1 - len2;
        if (J) {
          if (len1 > EPS) {
            const g1x = d1x / len1;
            const g1y = d1y / len1;
            addJ(row, c.b1, g1x);
            addJ(row, c.b1 + 1, g1y);
            addJ(row, c.a1, -g1x);
            addJ(row, c.a1 + 1, -g1y);
          } else {
            addJ(row, c.b1, 1);
            addJ(row, c.a1, -1);
          }
          if (len2 > EPS) {
            const g2x = d2x / len2;
            const g2y = d2y / len2;
            addJ(row, c.b2, -g2x);
            addJ(row, c.b2 + 1, -g2y);
            addJ(row, c.a2, g2x);
            addJ(row, c.a2 + 1, g2y);
          } else {
            addJ(row, c.b2, -1);
            addJ(row, c.a2, 1);
          }
        }
        row += 1;
        break;
      }

      case 'equal-circles': {
        r[row] = x[c.r1Var] - x[c.r2Var];
        if (J) {
          addJ(row, c.r1Var, 1);
          addJ(row, c.r2Var, -1);
        }
        row += 1;
        break;
      }

      case 'point-on-circle': {
        const dx = x[c.pt] - x[c.center];
        const dy = x[c.pt + 1] - x[c.center + 1];
        const dist = Math.hypot(dx, dy);
        r[row] = dist - x[c.rVar];
        if (J) {
          if (dist > EPS) {
            const gx = dx / dist;
            const gy = dy / dist;
            addJ(row, c.pt, gx);
            addJ(row, c.pt + 1, gy);
            addJ(row, c.center, -gx);
            addJ(row, c.center + 1, -gy);
          } else {
            addJ(row, c.pt, 1);
            addJ(row, c.center, -1);
          }
          addJ(row, c.rVar, -1);
        }
        row += 1;
        break;
      }

      case 'midpoint': {
        r[row] = x[c.pt] - 0.5 * (x[c.p1] + x[c.p2]);
        r[row + 1] = x[c.pt + 1] - 0.5 * (x[c.p1 + 1] + x[c.p2 + 1]);
        if (J) {
          addJ(row, c.pt, 1);
          addJ(row, c.p1, -0.5);
          addJ(row, c.p2, -0.5);
          addJ(row + 1, c.pt + 1, 1);
          addJ(row + 1, c.p1 + 1, -0.5);
          addJ(row + 1, c.p2 + 1, -0.5);
        }
        row += 2;
        break;
      }
    }
  }

  for (const dt of drags) {
    r[row] = dt.weight * (x[dt.pt] - dt.tx);
    r[row + 1] = dt.weight * (x[dt.pt + 1] - dt.ty);
    if (J) {
      addJ(row, dt.pt, dt.weight);
      addJ(row + 1, dt.pt + 1, dt.weight);
    }
    row += 2;
  }

  for (const anchor of anchors) {
    r[row] = anchor.weight * (x[anchor.varIdx] - anchor.target);
    if (J) {
      addJ(row, anchor.varIdx, anchor.weight);
    }
    row += 1;
  }

  let cost = 0;
  for (let i = 0; i < row; i++) {
    cost += r[i] * r[i];
  }
  return 0.5 * cost;
}

/**
 * Solves the dense linear system `A * delta = b` via Gaussian elimination with
 * partial pivoting. Operates on copies so caller buffers can be reused across LM retries.
 */
function solveLinearSystem(
  A: Float64Array,
  b: Float64Array,
  n: number,
  outDelta: Float64Array,
): boolean {
  const M = new Float64Array(A);
  const rhs = new Float64Array(b);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(M[col * n + col]);
    for (let row = col + 1; row < n; row++) {
      const candidate = Math.abs(M[row * n + col]);
      if (candidate > pivotAbs) {
        pivotAbs = candidate;
        pivotRow = row;
      }
    }

    if (!Number.isFinite(pivotAbs) || pivotAbs < 1e-18) {
      return false;
    }

    if (pivotRow !== col) {
      const colOffset = col * n;
      const pivOffset = pivotRow * n;
      for (let k = col; k < n; k++) {
        const tmp = M[colOffset + k];
        M[colOffset + k] = M[pivOffset + k];
        M[pivOffset + k] = tmp;
      }
      const tmpRhs = rhs[col];
      rhs[col] = rhs[pivotRow];
      rhs[pivotRow] = tmpRhs;
    }

    const pivot = M[col * n + col];
    const colOffset = col * n;
    for (let row = col + 1; row < n; row++) {
      const rowOffset = row * n;
      const factor = M[rowOffset + col] / pivot;
      if (factor === 0) continue;
      for (let k = col + 1; k < n; k++) {
        M[rowOffset + k] -= factor * M[colOffset + k];
      }
      rhs[row] -= factor * rhs[col];
    }
  }

  for (let row = n - 1; row >= 0; row--) {
    let sum = rhs[row];
    const rowOffset = row * n;
    for (let k = row + 1; k < n; k++) {
      sum -= M[rowOffset + k] * outDelta[k];
    }
    const val = sum / M[rowOffset + row];
    if (!Number.isFinite(val)) return false;
    outDelta[row] = val;
  }

  return true;
}

/**
 * Runs damped Levenberg-Marquardt with Marquardt diagonal scaling in-place on `x`.
 */
function runLevenbergMarquardt(
  x: Float64Array,
  numPoints: number,
  constraints: CompiledConstraint[],
  drags: CompiledDrag[],
  anchors: CompiledAnchor[],
  maxIterations: number,
  initialLambda = 1e-3,
): void {
  const numVars = x.length;
  const numRows = countRows(constraints, drags, anchors);
  if (numVars === 0 || numRows === 0) return;

  const r = new Float64Array(numRows);
  const rTrial = new Float64Array(numRows);
  const J = new Float64Array(numRows * numVars);
  const JtJ = new Float64Array(numVars * numVars);
  const A = new Float64Array(numVars * numVars);
  const g = new Float64Array(numVars);
  const delta = new Float64Array(numVars);
  const xTrial = new Float64Array(numVars);

  let cost = evaluateSystem(x, numVars, constraints, drags, r, J, anchors);
  let lambda = initialLambda;

  const circleStart = numPoints * 2;

  for (let iter = 0; iter < maxIterations; iter++) {
    // Check convergence on max absolute residual
    let maxAbsR = 0;
    for (let i = 0; i < numRows; i++) {
      const a = Math.abs(r[i]);
      if (a > maxAbsR) maxAbsR = a;
    }
    if (maxAbsR < SOLVER_CONVERGE_TOL) {
      break;
    }

    // Build J^T J (symmetric) and g = -J^T r
    JtJ.fill(0);
    g.fill(0);
    for (let row = 0; row < numRows; row++) {
      const rowOffset = row * numVars;
      const ri = r[row];
      for (let i = 0; i < numVars; i++) {
        const Jri = J[rowOffset + i];
        if (Jri === 0) continue;
        g[i] -= Jri * ri;
        const jtjRow = i * numVars;
        for (let j = i; j < numVars; j++) {
          const Jrj = J[rowOffset + j];
          if (Jrj !== 0) {
            JtJ[jtjRow + j] += Jri * Jrj;
          }
        }
      }
    }
    for (let i = 0; i < numVars; i++) {
      for (let j = 0; j < i; j++) {
        JtJ[i * numVars + j] = JtJ[j * numVars + i];
      }
    }

    // Check gradient norm (at local minimum of conflicted/soft system)
    let gradMax = 0;
    for (let i = 0; i < numVars; i++) {
      const ag = Math.abs(g[i]);
      if (ag > gradMax) gradMax = ag;
    }
    if (gradMax < 1e-13) {
      break;
    }

    let accepted = false;
    for (let retry = 0; retry < 12; retry++) {
      A.set(JtJ);
      for (let i = 0; i < numVars; i++) {
        const diag = JtJ[i * numVars + i];
        const scale = Math.max(diag, 1e-6);
        A[i * numVars + i] = diag + lambda * scale;
      }

      if (!solveLinearSystem(A, g, numVars, delta)) {
        lambda = Math.min(lambda * 10, 1e14);
        continue;
      }

      let stepNormSq = 0;
      let allFinite = true;
      for (let i = 0; i < numVars; i++) {
        let nextVal = x[i] + delta[i];
        if (i >= circleStart && nextVal < MIN_CIRCLE_RADIUS) {
          nextVal = MIN_CIRCLE_RADIUS;
        }
        if (!Number.isFinite(nextVal)) {
          allFinite = false;
          break;
        }
        xTrial[i] = nextVal;
        const actualStep = nextVal - x[i];
        stepNormSq += actualStep * actualStep;
      }

      if (!allFinite) {
        lambda = Math.min(lambda * 10, 1e14);
        continue;
      }

      const trialCost = evaluateSystem(
        xTrial,
        numVars,
        constraints,
        drags,
        rTrial,
        null,
        anchors,
      );

      if (Number.isFinite(trialCost) && trialCost < cost) {
        const improvement = cost - trialCost;
        x.set(xTrial);
        cost = evaluateSystem(x, numVars, constraints, drags, r, J, anchors);
        lambda = Math.max(lambda * 0.3, 1e-10);
        accepted = true;
        if (Math.sqrt(stepNormSq) < 1e-11 && improvement < 1e-14) {
          return;
        }
        break;
      }

      lambda = Math.min(lambda * 5, 1e14);
      if (lambda >= 1e14) break;
    }

    if (!accepted) {
      break;
    }
  }
}

function buildSolveResult(
  doc: DrawingDocument,
  layout: VariableLayout,
  compiled: CompiledConstraint[],
): DrawingSolveResult {
  const solvedDoc = cloneDrawingDocument(doc);

  // Write finite solved variables back into cloned document
  for (let i = 0; i < solvedDoc.points.length; i++) {
    const nx = layout.x[i * 2];
    const ny = layout.x[i * 2 + 1];
    if (Number.isFinite(nx) && Number.isFinite(ny)) {
      solvedDoc.points[i].x = nx;
      solvedDoc.points[i].y = ny;
    }
  }
  const circleStart = solvedDoc.points.length * 2;
  for (let j = 0; j < solvedDoc.circles.length; j++) {
    const nr = layout.x[circleStart + j];
    if (Number.isFinite(nr) && nr >= MIN_CIRCLE_RADIUS) {
      solvedDoc.circles[j].radius = nr;
    }
  }

  // Evaluate final residuals strictly on driving constraints (never drag targets or driven)
  const numRows = countRows(compiled, []);
  const r = new Float64Array(numRows);
  evaluateSystem(layout.x, layout.numVars, compiled, [], r, null);

  const constraintResiduals: Record<string, number> = {};
  const conflictedSet = new Set<string>();
  let maxResidual = 0;

  let row = 0;
  for (const c of compiled) {
    let res: number;
    if (c.rows === 2) {
      res = Math.hypot(r[row], r[row + 1]);
    } else {
      res = Math.abs(r[row]);
    }
    row += c.rows;
    if (!Number.isFinite(res)) res = 0;
    const prev = constraintResiduals[c.id] ?? 0;
    const merged = Math.max(prev, res);
    constraintResiduals[c.id] = merged;
    if (merged > maxResidual) maxResidual = merged;
    if (merged > CONFLICT_TOLERANCE) {
      conflictedSet.add(c.id);
    }
  }
  const conflictedIds = Array.from(conflictedSet);

  // Update live computed readout values for driven measurements; ensure 0 residual
  for (const c of solvedDoc.constraints) {
    if (c.driven) {
      constraintResiduals[c.id] = 0;
      const measured = evaluateConstraintValue(solvedDoc, c);
      if (measured !== null && Number.isFinite(measured)) {
        c.value = measured;
      }
    } else if (!(c.id in constraintResiduals)) {
      constraintResiduals[c.id] = 0;
    }
  }

  return {
    doc: solvedDoc,
    status: conflictedIds.length === 0 ? 'solved' : 'conflicted',
    maxResidual,
    constraintResiduals,
    conflictedIds,
  };
}

/**
 * Evaluates constraint residuals and live driven measurement values for `doc`
 * without modifying any point coordinates or circle radii.
 */
export function evaluateDrawingSolveStatus(
  doc: DrawingDocument,
): DrawingSolveResult {
  const layout = buildVariableLayout(doc);
  const compiled = compileDrivingConstraints(doc, layout);
  return buildSolveResult(doc, layout, compiled);
}

function evaluateMaxConstraintResidual(
  x: Float64Array,
  numVars: number,
  constraints: CompiledConstraint[],
): number {
  if (constraints.length === 0) return 0;
  const numRows = countRows(constraints, []);
  const r = new Float64Array(numRows);
  evaluateSystem(x, numVars, constraints, [], r, null);

  let maxRes = 0;
  let row = 0;
  for (const c of constraints) {
    const res =
      c.rows === 2 ? Math.hypot(r[row], r[row + 1]) : Math.abs(r[row]);
    row += c.rows;
    if (Number.isFinite(res) && res > maxRes) {
      maxRes = res;
    }
  }
  return maxRes;
}

function getConstraintEntityIndices(
  c: CompiledConstraint,
  numPoints: number,
): number[] {
  const circleStart = numPoints * 2;
  const circleEntity = (rVar: number) => numPoints + (rVar - circleStart);
  switch (c.kind) {
    case 'length':
    case 'coincident':
    case 'horizontal':
    case 'vertical':
      return [c.p1 >> 1, c.p2 >> 1];
    case 'point-line-distance':
    case 'midpoint':
      return [c.pt >> 1, c.p1 >> 1, c.p2 >> 1];
    case 'angle-delta':
    case 'equal-lines':
      return [c.a1 >> 1, c.b1 >> 1, c.a2 >> 1, c.b2 >> 1];
    case 'fix':
      return [c.pt >> 1];
    case 'radius':
    case 'diameter':
      return [circleEntity(c.rVar)];
    case 'equal-circles':
      return [circleEntity(c.r1Var), circleEntity(c.r2Var)];
    case 'point-on-circle':
      return [c.pt >> 1, c.center >> 1, circleEntity(c.rVar)];
  }
}

function remapConstraintToLocal(
  c: CompiledConstraint,
  pointToLocal: ReadonlyMap<number, number>,
  circleToLocal: ReadonlyMap<number, number>,
  numPointsGlobal: number,
  numPointsLocal: number,
): CompiledConstraint {
  const mapPt = (ptVar: number): number => pointToLocal.get(ptVar >> 1)! * 2;
  const mapCircle = (rVar: number): number =>
    numPointsLocal * 2 + circleToLocal.get(rVar - numPointsGlobal * 2)!;

  switch (c.kind) {
    case 'length':
      return { ...c, p1: mapPt(c.p1), p2: mapPt(c.p2) };
    case 'coincident':
      return { ...c, p1: mapPt(c.p1), p2: mapPt(c.p2) };
    case 'point-line-distance':
      return { ...c, pt: mapPt(c.pt), p1: mapPt(c.p1), p2: mapPt(c.p2) };
    case 'angle-delta':
      return {
        ...c,
        a1: mapPt(c.a1),
        b1: mapPt(c.b1),
        a2: mapPt(c.a2),
        b2: mapPt(c.b2),
      };
    case 'horizontal':
      return { ...c, p1: mapPt(c.p1), p2: mapPt(c.p2) };
    case 'vertical':
      return { ...c, p1: mapPt(c.p1), p2: mapPt(c.p2) };
    case 'fix':
      return { ...c, pt: mapPt(c.pt) };
    case 'radius':
      return { ...c, rVar: mapCircle(c.rVar) };
    case 'diameter':
      return { ...c, rVar: mapCircle(c.rVar) };
    case 'equal-lines':
      return {
        ...c,
        a1: mapPt(c.a1),
        b1: mapPt(c.b1),
        a2: mapPt(c.a2),
        b2: mapPt(c.b2),
      };
    case 'equal-circles':
      return {
        ...c,
        r1Var: mapCircle(c.r1Var),
        r2Var: mapCircle(c.r2Var),
      };
    case 'point-on-circle':
      return {
        ...c,
        pt: mapPt(c.pt),
        center: mapPt(c.center),
        rVar: mapCircle(c.rVar),
      };
    case 'midpoint':
      return { ...c, pt: mapPt(c.pt), p1: mapPt(c.p1), p2: mapPt(c.p2) };
  }
}

interface SolverComponent {
  pointIndices: number[];
  circleIndices: number[];
  constraints: CompiledConstraint[];
  drags: CompiledDrag[];
}

function buildConnectedComponents(
  layout: VariableLayout,
  compiled: CompiledConstraint[],
  compiledDrags: CompiledDrag[],
): SolverComponent[] {
  const numEntities = layout.numPoints + layout.numCircles;
  if (numEntities === 0) return [];

  const parent = new Int32Array(numEntities);
  for (let i = 0; i < numEntities; i++) {
    parent[i] = i;
  }

  const find = (idx: number): number => {
    let root = idx;
    while (parent[root] !== root) {
      root = parent[root];
    }
    let cur = idx;
    while (parent[cur] !== root) {
      const next = parent[cur];
      parent[cur] = root;
      cur = next;
    }
    return root;
  };

  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      parent[rb] = ra;
    }
  };

  for (const c of compiled) {
    const entities = getConstraintEntityIndices(c, layout.numPoints);
    for (let i = 1; i < entities.length; i++) {
      union(entities[0], entities[i]);
    }
  }

  const byRoot = new Map<number, SolverComponent>();
  const getOrCreate = (root: number): SolverComponent => {
    let comp = byRoot.get(root);
    if (!comp) {
      comp = {
        pointIndices: [],
        circleIndices: [],
        constraints: [],
        drags: [],
      };
      byRoot.set(root, comp);
    }
    return comp;
  };

  for (let i = 0; i < layout.numPoints; i++) {
    getOrCreate(find(i)).pointIndices.push(i);
  }
  for (let j = 0; j < layout.numCircles; j++) {
    getOrCreate(find(layout.numPoints + j)).circleIndices.push(j);
  }

  for (const c of compiled) {
    const entities = getConstraintEntityIndices(c, layout.numPoints);
    if (entities.length === 0) continue;
    getOrCreate(find(entities[0])).constraints.push(c);
  }

  for (const dt of compiledDrags) {
    getOrCreate(find(dt.pt >> 1)).drags.push(dt);
  }

  return Array.from(byRoot.values());
}

function buildAnchorTerms(
  ref: Float64Array,
  weight: number,
  skipVars?: ReadonlySet<number>,
): CompiledAnchor[] {
  const anchors: CompiledAnchor[] = [];
  for (let i = 0; i < ref.length; i++) {
    if (skipVars?.has(i)) continue;
    anchors.push({ varIdx: i, target: ref[i], weight });
  }
  return anchors;
}

/**
 * Solves all driving (`!c.driven`) 2D parametric constraints in `doc` using a
 * component-isolated, minimal-deviation damped Levenberg-Marquardt solver.
 *
 * - Decomposes constraints & dragged variables into connected components.
 * - Unrelated components with no drag targets and satisfied constraints
 *   (`maxResidual <= 1e-7`) are skipped completely (exact zero movement).
 * - Unconstrained dragged points snap directly to their drag targets.
 * - Active components apply light minimum-displacement anchoring on non-dragged
 *   variables during Pass 1 and null-space-preserving projection + tight polish
 *   during Pass 2 so constraints converge cleanly with minimal deviation.
 *
 * Never mutates the input `doc`, never solves `driven === true` measurements,
 * and never explodes or emits `NaN` on over-constrained/conflicting sketches.
 */
export function solveDrawing(
  doc: DrawingDocument,
  dragTargets?: DrawingDragTarget[],
): DrawingSolveResult {
  const layout = buildVariableLayout(doc);
  const compiled = compileDrivingConstraints(doc, layout);
  const compiledDrags = compileDragTargets(dragTargets, layout);

  const components = buildConnectedComponents(layout, compiled, compiledDrags);
  const globalCircleStart = layout.numPoints * 2;

  for (const comp of components) {
    if (comp.constraints.length === 0 && comp.drags.length === 0) {
      continue;
    }

    // Fast path: dragging unconstrained point(s) snaps directly with zero impact elsewhere
    if (comp.constraints.length === 0) {
      const accum = new Map<
        number,
        { tx: number; ty: number; wx: number; wy: number; wSum: number; count: number }
      >();
      for (const dt of comp.drags) {
        const w2 = dt.weight * dt.weight;
        const prev = accum.get(dt.pt);
        if (prev) {
          prev.wx += w2 * dt.tx;
          prev.wy += w2 * dt.ty;
          prev.wSum += w2;
          prev.count += 1;
        } else {
          accum.set(dt.pt, {
            tx: dt.tx,
            ty: dt.ty,
            wx: w2 * dt.tx,
            wy: w2 * dt.ty,
            wSum: w2,
            count: 1,
          });
        }
      }
      for (const [pt, a] of accum.entries()) {
        if (a.count === 1) {
          layout.x[pt] = a.tx;
          layout.x[pt + 1] = a.ty;
        } else if (a.wSum > 0) {
          layout.x[pt] = a.wx / a.wSum;
          layout.x[pt + 1] = a.wy / a.wSum;
        }
      }
      continue;
    }

    // Build local variable subspace for this connected component
    const numLocalPoints = comp.pointIndices.length;
    const numLocalCircles = comp.circleIndices.length;
    const numLocalVars = numLocalPoints * 2 + numLocalCircles;
    const pointToLocal = new Map<number, number>();
    const circleToLocal = new Map<number, number>();
    const localX = new Float64Array(numLocalVars);

    for (let i = 0; i < numLocalPoints; i++) {
      const gIdx = comp.pointIndices[i];
      pointToLocal.set(gIdx, i);
      localX[i * 2] = layout.x[gIdx * 2];
      localX[i * 2 + 1] = layout.x[gIdx * 2 + 1];
    }
    const localCircleStart = numLocalPoints * 2;
    for (let j = 0; j < numLocalCircles; j++) {
      const gIdx = comp.circleIndices[j];
      circleToLocal.set(gIdx, j);
      localX[localCircleStart + j] = layout.x[globalCircleStart + gIdx];
    }

    const localConstraints = comp.constraints.map((c) =>
      remapConstraintToLocal(
        c,
        pointToLocal,
        circleToLocal,
        layout.numPoints,
        numLocalPoints,
      ),
    );
    const localDrags: CompiledDrag[] = comp.drags.map((dt) => ({
      ...dt,
      pt: pointToLocal.get(dt.pt >> 1)! * 2,
    }));

    if (localDrags.length === 0) {
      // Skip already-satisfied components completely (bit-for-bit zero drift)
      const initialResidual = evaluateMaxConstraintResidual(
        localX,
        numLocalVars,
        localConstraints,
      );
      if (initialResidual <= COMPONENT_SATISFIED_TOL) {
        continue;
      }

      const x0 = new Float64Array(localX);
      const projAnchors = buildAnchorTerms(x0, PROJ_ANCHOR_WEIGHT);
      runLevenbergMarquardt(
        localX,
        numLocalPoints,
        localConstraints,
        [],
        projAnchors,
        120,
        1e-3,
      );

      const postResidual = evaluateMaxConstraintResidual(
        localX,
        numLocalVars,
        localConstraints,
      );
      if (postResidual > POLISH_RESIDUAL_TOL) {
        runLevenbergMarquardt(
          localX,
          numLocalPoints,
          localConstraints,
          [],
          [],
          60,
          1e-1,
        );
      }
    } else {
      const x0 = new Float64Array(localX);
      const draggedVars = new Set<number>();
      for (const dt of localDrags) {
        draggedVars.add(dt.pt);
        draggedVars.add(dt.pt + 1);
      }
      const stayAnchors = buildAnchorTerms(
        x0,
        STAY_ANCHOR_WEIGHT,
        draggedVars,
      );

      // Pass 1A: move toward drag targets while firmly anchoring untouched non-dragged DOFs
      runLevenbergMarquardt(
        localX,
        numLocalPoints,
        localConstraints,
        localDrags,
        stayAnchors,
        60,
        1e-3,
      );

      // Pass 1B: relax stay-anchor weight so dragged points reach exact cursor targets
      // while keeping all non-dragged free DOFs pinned at the minimal-deviation pose
      const stayRefineAnchors = buildAnchorTerms(
        x0,
        STAY_ANCHOR_REFINE_WEIGHT,
        draggedVars,
      );
      runLevenbergMarquardt(
        localX,
        numLocalPoints,
        localConstraints,
        localDrags,
        stayRefineAnchors,
        30,
        1e-3,
      );

      // Pass 2: project strictly onto the constraint manifold with minimal deviation from Pass 1
      const xRef = new Float64Array(localX);
      const projAnchors = buildAnchorTerms(xRef, PROJ_ANCHOR_WEIGHT);
      runLevenbergMarquardt(
        localX,
        numLocalPoints,
        localConstraints,
        [],
        projAnchors,
        60,
        1e-3,
      );

      const postResidual = evaluateMaxConstraintResidual(
        localX,
        numLocalVars,
        localConstraints,
      );
      if (postResidual > POLISH_RESIDUAL_TOL) {
        runLevenbergMarquardt(
          localX,
          numLocalPoints,
          localConstraints,
          [],
          [],
          40,
          1e-1,
        );
      }
    }

    // Write solved component variables back into global layout
    for (let i = 0; i < numLocalPoints; i++) {
      const gIdx = comp.pointIndices[i];
      layout.x[gIdx * 2] = localX[i * 2];
      layout.x[gIdx * 2 + 1] = localX[i * 2 + 1];
    }
    for (let j = 0; j < numLocalCircles; j++) {
      const gIdx = comp.circleIndices[j];
      layout.x[globalCircleStart + gIdx] = localX[localCircleStart + j];
    }
  }

  return buildSolveResult(doc, layout, compiled);
}

export function isConstraintDriven(c: DrawingConstraint): boolean {
  return Boolean(c.driven);
}
