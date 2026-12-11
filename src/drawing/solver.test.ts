import { describe, expect, it } from 'vitest';
import type { DrawingDocument } from '../types';
import {
  applyConstraintLabelOffset,
  computeDrawingBounds,
  createEmptyDrawing,
  createParametricRectangle,
  deleteDrawingEntities,
  evaluateConstraintValue,
  getConstraintAnchor,
  getConstraintReferencedEntityIds,
  resolveSegmentAngleRays,
} from './geometry';
import { evaluateDrawingSolveStatus, solveDrawing } from './solver';

function getPoint(doc: DrawingDocument, id: string) {
  const pt = doc.points.find((p) => p.id === id);
  if (!pt) throw new Error(`Point ${id} not found`);
  return pt;
}

function getCircle(doc: DrawingDocument, id: string) {
  const ci = doc.circles.find((c) => c.id === id);
  if (!ci) throw new Error(`Circle ${id} not found`);
  return ci;
}

function lineLength(doc: DrawingDocument, lineId: string): number {
  const line = doc.lines.find((l) => l.id === lineId)!;
  const p1 = getPoint(doc, line.p1Id);
  const p2 = getPoint(doc, line.p2Id);
  return Math.hypot(p2.x - p1.x, p2.y - p1.y);
}

describe('2D drawing geometry helpers', () => {
  it('creates an empty drawing with default 1/8" grid snap and null bounds', () => {
    const doc = createEmptyDrawing();
    expect(doc.points).toEqual([]);
    expect(doc.lines).toEqual([]);
    expect(doc.circles).toEqual([]);
    expect(doc.texts).toEqual([]);
    expect(doc.constraints).toEqual([]);
    expect(doc.gridSnap).toEqual({ enabled: true, step: 0.125 });
    expect(computeDrawingBounds(doc)).toBeNull();
  });

  it('computes bounds across points, circles (including radius), and texts', () => {
    const doc = createEmptyDrawing();
    doc.points.push({ id: 'p1', x: 2, y: 3 }, { id: 'c1', x: 10, y: 5 });
    doc.circles.push({ id: 'ci1', centerId: 'c1', radius: 4 });
    doc.texts.push({ id: 'tx1', x: -3, y: 12, text: 'Note' });

    const bounds = computeDrawingBounds(doc);
    expect(bounds).toEqual({ minX: -3, maxX: 14, minY: 1, maxY: 12 });
  });

  it('creates a parametric rectangle with 4 points, 4 lines, and H/V constraints', () => {
    const base = createEmptyDrawing();
    const rect = createParametricRectangle(base, 10, 8, 2, 1, true);

    expect(base.points).toHaveLength(0); // does not mutate input
    expect(rect.doc.points).toHaveLength(4);
    expect(rect.doc.lines).toHaveLength(4);
    expect(rect.doc.constraints).toHaveLength(4);
    expect(rect.doc.lines.every((l) => l.construction === true)).toBe(true);

    const kinds = rect.doc.constraints.map((c) => c.kind).sort();
    expect(kinds).toEqual(['horizontal', 'horizontal', 'vertical', 'vertical']);
    expect(computeDrawingBounds(rect.doc)).toEqual({
      minX: 2,
      maxX: 10,
      minY: 1,
      maxY: 8,
    });
  });

  it('cascades deletion cleanly while preserving standalone and shared points', () => {
    const base = createEmptyDrawing();
    const rect = createParametricRectangle(base, 0, 0, 10, 5);
    const doc = rect.doc;
    // Add standalone point, standalone line, circle, text, and constraints
    doc.points.push(
      { id: 'pt-solo', x: 50, y: 50 },
      { id: 'pt-a', x: 20, y: 0 },
      { id: 'pt-b', x: 30, y: 0 },
      { id: 'pt-center', x: 40, y: 10 },
    );
    doc.lines.push({ id: 'ln-solo', p1Id: 'pt-a', p2Id: 'pt-b' });
    doc.circles.push({ id: 'ci-1', centerId: 'pt-center', radius: 3 });
    doc.texts.push({ id: 'tx-1', x: 5, y: 5, text: 'Label' });
    doc.constraints.push(
      { id: 'cn-len', kind: 'length', entityIds: ['ln-solo'], value: 10 },
      { id: 'cn-rad', kind: 'radius', entityIds: ['ci-1'], value: 3 },
      { id: 'cn-fix-solo', kind: 'fix', entityIds: ['pt-solo'], x: 50, y: 50 },
    );

    // 1. Deleting one side of the rectangle keeps all 4 corner points (shared with adjacent sides)
    const afterTopDelete = deleteDrawingEntities(doc, [rect.lineIds[2]]);
    expect(afterTopDelete.lines.map((l) => l.id)).not.toContain(rect.lineIds[2]);
    expect(afterTopDelete.points.map((p) => p.id)).toEqual(
      expect.arrayContaining(rect.pointIds),
    );
    // Constraint on deleted top line is gone, others remain
    expect(afterTopDelete.constraints.map((c) => c.id)).not.toContain(
      rect.constraintIds[1],
    );

    // 2. Deleting standalone line removes its unshared endpoints & length constraint, keeping pt-solo
    const afterLineDelete = deleteDrawingEntities(doc, ['ln-solo']);
    expect(afterLineDelete.lines.some((l) => l.id === 'ln-solo')).toBe(false);
    expect(afterLineDelete.points.some((p) => p.id === 'pt-a')).toBe(false);
    expect(afterLineDelete.points.some((p) => p.id === 'pt-b')).toBe(false);
    expect(afterLineDelete.constraints.some((c) => c.id === 'cn-len')).toBe(
      false,
    );
    expect(afterLineDelete.points.some((p) => p.id === 'pt-solo')).toBe(true);
    expect(afterLineDelete.constraints.some((c) => c.id === 'cn-fix-solo')).toBe(
      true,
    );

    // 3. Deleting circle center point cascades to circle and radius constraint
    const afterCenterDelete = deleteDrawingEntities(doc, ['pt-center']);
    expect(afterCenterDelete.circles).toHaveLength(0);
    expect(afterCenterDelete.constraints.some((c) => c.id === 'cn-rad')).toBe(
      false,
    );
  });

  it('collects transitive referenced entity IDs and computes constraint anchors', () => {
    const doc = createEmptyDrawing();
    doc.points.push(
      { id: 'p0', x: 0, y: 0 },
      { id: 'p1', x: 10, y: 0 },
      { id: 'p2', x: 0, y: 6 },
      { id: 'pc', x: 20, y: 20 },
    );
    doc.lines.push(
      { id: 'l1', p1Id: 'p0', p2Id: 'p1' },
      { id: 'l2', p1Id: 'p0', p2Id: 'p2' },
    );
    doc.circles.push({ id: 'c1', centerId: 'pc', radius: 4 });

    const angleConstraint = {
      id: 'cn-ang',
      kind: 'angle' as const,
      entityIds: ['l1', 'l2'],
      value: 90,
    };
    const refs = getConstraintReferencedEntityIds(doc, angleConstraint);
    expect(refs).toEqual(new Set(['l1', 'l2', 'p0', 'p1', 'p2']));
    expect(getConstraintAnchor(doc, angleConstraint)).toEqual({ x: 0, y: 0 });

    const radConstraint = {
      id: 'cn-rad',
      kind: 'radius' as const,
      entityIds: ['c1'],
      value: 4,
    };
    expect(getConstraintReferencedEntityIds(doc, radConstraint)).toEqual(
      new Set(['c1', 'pc']),
    );
    const radAnchor = getConstraintAnchor(doc, radConstraint)!;
    expect(radAnchor.x).toBeCloseTo(20 + 4 * Math.SQRT1_2, 6);
    expect(radAnchor.y).toBeCloseTo(20 + 4 * Math.SQRT1_2, 6);
  });
});

describe('2D parametric constraint solver — all 14 constraint kinds', () => {
  it('1. solves length constraint accurately', () => {
    const doc = createEmptyDrawing();
    doc.points.push({ id: 'p1', x: 0, y: 0 }, { id: 'p2', x: 5, y: 3 });
    doc.lines.push({ id: 'l1', p1Id: 'p1', p2Id: 'p2' });
    doc.constraints.push(
      { id: 'c-fix', kind: 'fix', entityIds: ['p1'], x: 0, y: 0 },
      { id: 'c-len', kind: 'length', entityIds: ['l1'], value: 12.5 },
    );

    const res = solveDrawing(doc);
    expect(res.status).toBe('solved');
    expect(res.maxResidual).toBeLessThan(1e-7);
    expect(lineLength(res.doc, 'l1')).toBeCloseTo(12.5, 6);
    expect(getPoint(res.doc, 'p1').x).toBeCloseTo(0, 6);
    expect(getPoint(res.doc, 'p1').y).toBeCloseTo(0, 6);
  });

  it('2. solves distance constraint for both point-point and point-line (preserving side sign!)', () => {
    // 2a: point-point
    const ppDoc = createEmptyDrawing();
    ppDoc.points.push({ id: 'p1', x: 1, y: 2 }, { id: 'p2', x: 4, y: 6 });
    ppDoc.constraints.push(
      { id: 'c-fix', kind: 'fix', entityIds: ['p1'], x: 1, y: 2 },
      { id: 'c-dist', kind: 'distance', entityIds: ['p1', 'p2'], value: 10 },
    );
    const ppRes = solveDrawing(ppDoc);
    expect(ppRes.status).toBe('solved');
    const a = getPoint(ppRes.doc, 'p1');
    const b = getPoint(ppRes.doc, 'p2');
    expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeCloseTo(10, 6);

    // 2b: point-line on POSITIVE side (+Y above horizontal line)
    const plPos = createEmptyDrawing();
    plPos.points.push(
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 10, y: 0 },
      { id: 'p', x: 5, y: 2 },
    );
    plPos.lines.push({ id: 'l1', p1Id: 'a', p2Id: 'b' });
    plPos.constraints.push(
      { id: 'f1', kind: 'fix', entityIds: ['a'], x: 0, y: 0 },
      { id: 'f2', kind: 'fix', entityIds: ['b'], x: 10, y: 0 },
      { id: 'd1', kind: 'distance', entityIds: ['p', 'l1'], value: 7.25 },
    );
    const posRes = solveDrawing(plPos);
    expect(posRes.status).toBe('solved');
    expect(getPoint(posRes.doc, 'p').y).toBeCloseTo(7.25, 6);

    // 2c: point-line on NEGATIVE side (-Y below horizontal line) preserves side sign!
    const plNeg = createEmptyDrawing();
    plNeg.points.push(
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 10, y: 0 },
      { id: 'p', x: 5, y: -2 },
    );
    plNeg.lines.push({ id: 'l1', p1Id: 'a', p2Id: 'b' });
    plNeg.constraints.push(
      { id: 'f1', kind: 'fix', entityIds: ['a'], x: 0, y: 0 },
      { id: 'f2', kind: 'fix', entityIds: ['b'], x: 10, y: 0 },
      { id: 'd1', kind: 'distance', entityIds: ['l1', 'p'], value: 7.25 },
    );
    const negRes = solveDrawing(plNeg);
    expect(negRes.status).toBe('solved');
    expect(getPoint(negRes.doc, 'p').y).toBeCloseTo(-7.25, 6);

    // 2d: line-to-line distance (standalone — keeps both lines parallel & separated by target!)
    const llDoc = createEmptyDrawing();
    llDoc.points.push(
      { id: 'a1', x: 0, y: 0 },
      { id: 'b1', x: 12, y: 0 },
      { id: 'a2', x: 1, y: 2 },
      { id: 'b2', x: 11, y: 4.5 }, // starts skewed relative to l1
    );
    llDoc.lines.push(
      { id: 'l1', p1Id: 'a1', p2Id: 'b1' },
      { id: 'l2', p1Id: 'a2', p2Id: 'b2' },
    );
    llDoc.constraints.push(
      { id: 'f1', kind: 'fix', entityIds: ['a1'], x: 0, y: 0 },
      { id: 'f2', kind: 'fix', entityIds: ['b1'], x: 12, y: 0 },
      { id: 'd-ll', kind: 'distance', entityIds: ['l1', 'l2'], value: 3.5 },
    );
    const llRes = solveDrawing(llDoc);
    expect(llRes.status).toBe('solved');
    expect(llRes.maxResidual).toBeLessThan(1e-7);
    expect(getPoint(llRes.doc, 'a2').y).toBeCloseTo(3.5, 6);
    expect(getPoint(llRes.doc, 'b2').y).toBeCloseTo(3.5, 6);
    expect(
      evaluateConstraintValue(llRes.doc, llRes.doc.constraints[2]),
    ).toBeCloseTo(3.5, 6);
    // Anchor sits midway between l2 midpoint and its projection on l1
    const llAnchor = getConstraintAnchor(llRes.doc, llRes.doc.constraints[2])!;
    expect(llAnchor.y).toBeCloseTo(1.75, 6);

    // 2e: line-to-line distance alongside explicit Parallel constraint stays solved with 0 residual
    const llParDoc = createEmptyDrawing();
    llParDoc.points.push(
      { id: 'a1', x: 0, y: 0 },
      { id: 'b1', x: 12, y: 0 },
      { id: 'a2', x: 0, y: -2 },
      { id: 'b2', x: 12, y: -5 },
    );
    llParDoc.lines.push(
      { id: 'l1', p1Id: 'a1', p2Id: 'b1' },
      { id: 'l2', p1Id: 'a2', p2Id: 'b2' },
    );
    llParDoc.constraints.push(
      { id: 'f1', kind: 'fix', entityIds: ['a1'], x: 0, y: 0 },
      { id: 'f2', kind: 'fix', entityIds: ['b1'], x: 12, y: 0 },
      { id: 'par', kind: 'parallel', entityIds: ['l1', 'l2'] },
      { id: 'd-ll', kind: 'distance', entityIds: ['l1', 'l2'], value: 3.5 },
    );
    const llParRes = solveDrawing(llParDoc);
    expect(llParRes.status).toBe('solved');
    expect(llParRes.maxResidual).toBeLessThan(1e-7);
    expect(llParRes.conflictedIds).toEqual([]);
    expect(getPoint(llParRes.doc, 'a2').y).toBeCloseTo(-3.5, 6);
    expect(getPoint(llParRes.doc, 'b2').y).toBeCloseTo(-3.5, 6);

    // 2f: line-to-line distance detects conflict cleanly if ONE endpoint is pinned off-distance (aggregates max over both rows without duplicate IDs)
    const llConfDoc = createEmptyDrawing();
    llConfDoc.points.push(
      { id: 'a1', x: 0, y: 0 },
      { id: 'b1', x: 12, y: 0 },
      { id: 'a2', x: 0, y: 3.5 },
      { id: 'b2', x: 12, y: 8 },
    );
    llConfDoc.lines.push(
      { id: 'l1', p1Id: 'a1', p2Id: 'b1' },
      { id: 'l2', p1Id: 'a2', p2Id: 'b2' },
    );
    llConfDoc.constraints.push(
      { id: 'f1', kind: 'fix', entityIds: ['a1'], x: 0, y: 0 },
      { id: 'f2', kind: 'fix', entityIds: ['b1'], x: 12, y: 0 },
      { id: 'f3', kind: 'fix', entityIds: ['a2'], x: 0, y: 3.5 },
      { id: 'f4', kind: 'fix', entityIds: ['b2'], x: 12, y: 8 },
      { id: 'd-ll', kind: 'distance', entityIds: ['l1', 'l2'], value: 3.5 },
    );
    const llConfRes = solveDrawing(llConfDoc);
    expect(llConfRes.status).toBe('conflicted');
    expect(llConfRes.conflictedIds.filter((id) => id === 'd-ll')).toHaveLength(1);
    expect(llConfRes.constraintResiduals['d-ll']).toBeGreaterThan(1);
  });

  it('3. solves angle constraint (15°, 90°, 135°) accurately without flipping orientation', () => {
    for (const targetDeg of [15, 90, 135]) {
      const doc = createEmptyDrawing();
      doc.points.push(
        { id: 'o', x: 0, y: 0 },
        { id: 'x', x: 10, y: 0 },
        { id: 'p', x: 6, y: 5 }, // upper half-plane (+cross)
      );
      doc.lines.push(
        { id: 'l1', p1Id: 'o', p2Id: 'x' },
        { id: 'l2', p1Id: 'o', p2Id: 'p' },
      );
      doc.constraints.push(
        { id: 'f1', kind: 'fix', entityIds: ['o'], x: 0, y: 0 },
        { id: 'f2', kind: 'fix', entityIds: ['x'], x: 10, y: 0 },
        { id: 'len2', kind: 'length', entityIds: ['l2'], value: 10 },
        { id: 'ang', kind: 'angle', entityIds: ['l1', 'l2'], value: targetDeg },
      );

      const res = solveDrawing(doc);
      expect(res.status).toBe('solved');
      expect(res.maxResidual).toBeLessThan(1e-7);

      const p = getPoint(res.doc, 'p');
      expect(p.y).toBeGreaterThan(0); // orientation preserved (never flipped to -Y)
      const measured = evaluateConstraintValue(res.doc, doc.constraints[3]);
      expect(measured).toBeCloseTo(targetDeg, 5);
      expect(p.x).toBeCloseTo(10 * Math.cos((targetDeg * Math.PI) / 180), 5);
      expect(p.y).toBeCloseTo(10 * Math.sin((targetDeg * Math.PI) / 180), 5);
    }

    // Negative half-plane orientation is also preserved without flipping to +Y
    const negDoc = createEmptyDrawing();
    negDoc.points.push(
      { id: 'o', x: 0, y: 0 },
      { id: 'x', x: 10, y: 0 },
      { id: 'p', x: 8, y: -3 },
    );
    negDoc.lines.push(
      { id: 'l1', p1Id: 'o', p2Id: 'x' },
      { id: 'l2', p1Id: 'o', p2Id: 'p' },
    );
    negDoc.constraints.push(
      { id: 'f1', kind: 'fix', entityIds: ['o'], x: 0, y: 0 },
      { id: 'f2', kind: 'fix', entityIds: ['x'], x: 10, y: 0 },
      { id: 'len2', kind: 'length', entityIds: ['l2'], value: 10 },
      { id: 'ang', kind: 'angle', entityIds: ['l1', 'l2'], value: 15 },
    );
    const negRes = solveDrawing(negDoc);
    expect(negRes.status).toBe('solved');
    expect(getPoint(negRes.doc, 'p').y).toBeLessThan(0);
    expect(
      evaluateConstraintValue(negRes.doc, negDoc.constraints[3]),
    ).toBeCloseTo(15, 5);
  });

  it('4. solves parallel constraint (even starting from 90° perpendicular)', () => {
    const doc = createEmptyDrawing();
    doc.points.push(
      { id: 'a1', x: 0, y: 0 },
      { id: 'b1', x: 10, y: 0 },
      { id: 'a2', x: 2, y: 5 },
      { id: 'b2', x: 2, y: 12 }, // starts vertical (90° from l1)
    );
    doc.lines.push(
      { id: 'l1', p1Id: 'a1', p2Id: 'b1' },
      { id: 'l2', p1Id: 'a2', p2Id: 'b2' },
    );
    doc.constraints.push(
      { id: 'f1', kind: 'fix', entityIds: ['a1'], x: 0, y: 0 },
      { id: 'f2', kind: 'fix', entityIds: ['b1'], x: 10, y: 0 },
      { id: 'f3', kind: 'fix', entityIds: ['a2'], x: 2, y: 5 },
      { id: 'len', kind: 'length', entityIds: ['l2'], value: 7 },
      { id: 'par', kind: 'parallel', entityIds: ['l1', 'l2'] },
    );

    const res = solveDrawing(doc);
    expect(res.status).toBe('solved');
    const a2 = getPoint(res.doc, 'a2');
    const b2 = getPoint(res.doc, 'b2');
    expect(b2.y - a2.y).toBeCloseTo(0, 6);
    expect(Math.hypot(b2.x - a2.x, b2.y - a2.y)).toBeCloseTo(7, 6);
  });

  it('5. solves perpendicular constraint (even starting from 0° parallel)', () => {
    const doc = createEmptyDrawing();
    doc.points.push(
      { id: 'a1', x: 0, y: 0 },
      { id: 'b1', x: 10, y: 0 },
      { id: 'a2', x: 0, y: 0 },
      { id: 'b2', x: 8, y: 0 }, // starts parallel to l1
    );
    doc.lines.push(
      { id: 'l1', p1Id: 'a1', p2Id: 'b1' },
      { id: 'l2', p1Id: 'a2', p2Id: 'b2' },
    );
    doc.constraints.push(
      { id: 'f1', kind: 'fix', entityIds: ['a1'], x: 0, y: 0 },
      { id: 'f2', kind: 'fix', entityIds: ['b1'], x: 10, y: 0 },
      { id: 'f3', kind: 'fix', entityIds: ['a2'], x: 0, y: 0 },
      { id: 'len', kind: 'length', entityIds: ['l2'], value: 8 },
      { id: 'perp', kind: 'perpendicular', entityIds: ['l1', 'l2'] },
    );

    const res = solveDrawing(doc);
    expect(res.status).toBe('solved');
    const b2 = getPoint(res.doc, 'b2');
    expect(b2.x).toBeCloseTo(0, 6);
    expect(Math.abs(b2.y)).toBeCloseTo(8, 6);
  });

  it('6 & 7. solves horizontal and vertical constraints (both line and 2-point forms)', () => {
    const doc = createEmptyDrawing();
    doc.points.push(
      { id: 'p1', x: 0, y: 1 },
      { id: 'p2', x: 8, y: 4 },
      { id: 'p3', x: 11, y: 9 },
      { id: 'p4', x: 2, y: 12 },
    );
    doc.lines.push({ id: 'l1', p1Id: 'p1', p2Id: 'p2' });
    doc.constraints.push(
      { id: 'f1', kind: 'fix', entityIds: ['p1'], x: 0, y: 1 },
      { id: 'h-line', kind: 'horizontal', entityIds: ['l1'] },
      { id: 'v-pts', kind: 'vertical', entityIds: ['p2', 'p3'] },
      { id: 'h-pts', kind: 'horizontal', entityIds: ['p3', 'p4'] },
      { id: 'v-14', kind: 'vertical', entityIds: ['p1', 'p4'] },
    );

    const res = solveDrawing(doc);
    expect(res.status).toBe('solved');
    const p1 = getPoint(res.doc, 'p1');
    const p2 = getPoint(res.doc, 'p2');
    const p3 = getPoint(res.doc, 'p3');
    const p4 = getPoint(res.doc, 'p4');
    expect(p2.y).toBeCloseTo(p1.y, 6);
    expect(p3.x).toBeCloseTo(p2.x, 6);
    expect(p4.y).toBeCloseTo(p3.y, 6);
    expect(p4.x).toBeCloseTo(p1.x, 6);
  });

  it('8 & 9. solves coincident and fix constraints', () => {
    const doc = createEmptyDrawing();
    doc.points.push({ id: 'p1', x: 1, y: 2 }, { id: 'p2', x: 9, y: -4 });
    doc.constraints.push(
      { id: 'c-fix', kind: 'fix', entityIds: ['p1'], x: 3.5, y: 7.25 },
      { id: 'c-coinc', kind: 'coincident', entityIds: ['p1', 'p2'] },
    );

    const res = solveDrawing(doc);
    expect(res.status).toBe('solved');
    expect(getPoint(res.doc, 'p1').x).toBeCloseTo(3.5, 6);
    expect(getPoint(res.doc, 'p1').y).toBeCloseTo(7.25, 6);
    expect(getPoint(res.doc, 'p2').x).toBeCloseTo(3.5, 6);
    expect(getPoint(res.doc, 'p2').y).toBeCloseTo(7.25, 6);
  });

  it('10 & 11. solves radius and diameter constraints', () => {
    const doc = createEmptyDrawing();
    doc.points.push({ id: 'c1', x: 0, y: 0 }, { id: 'c2', x: 10, y: 0 });
    doc.circles.push(
      { id: 'ci1', centerId: 'c1', radius: 1 },
      { id: 'ci2', centerId: 'c2', radius: 2 },
    );
    doc.constraints.push(
      { id: 'cr', kind: 'radius', entityIds: ['ci1'], value: 4.5 },
      { id: 'cd', kind: 'diameter', entityIds: ['ci2'], value: 11 },
    );

    const res = solveDrawing(doc);
    expect(res.status).toBe('solved');
    expect(getCircle(res.doc, 'ci1').radius).toBeCloseTo(4.5, 6);
    expect(getCircle(res.doc, 'ci2').radius).toBeCloseTo(5.5, 6);
  });

  it('12. solves equal constraint for both 2 lines and 2 circles', () => {
    const doc = createEmptyDrawing();
    doc.points.push(
      { id: 'a1', x: 0, y: 0 },
      { id: 'b1', x: 10, y: 0 },
      { id: 'a2', x: 0, y: 5 },
      { id: 'b2', x: 3, y: 5 },
      { id: 'cc1', x: 20, y: 0 },
      { id: 'cc2', x: 30, y: 0 },
    );
    doc.lines.push(
      { id: 'l1', p1Id: 'a1', p2Id: 'b1' },
      { id: 'l2', p1Id: 'a2', p2Id: 'b2' },
    );
    doc.circles.push(
      { id: 'ci1', centerId: 'cc1', radius: 6 },
      { id: 'ci2', centerId: 'cc2', radius: 2 },
    );
    doc.constraints.push(
      { id: 'len1', kind: 'length', entityIds: ['l1'], value: 14 },
      { id: 'eq-ln', kind: 'equal', entityIds: ['l1', 'l2'] },
      { id: 'rad1', kind: 'radius', entityIds: ['ci1'], value: 3.75 },
      { id: 'eq-ci', kind: 'equal', entityIds: ['ci1', 'ci2'] },
    );

    const res = solveDrawing(doc);
    expect(res.status).toBe('solved');
    expect(lineLength(res.doc, 'l1')).toBeCloseTo(14, 6);
    expect(lineLength(res.doc, 'l2')).toBeCloseTo(14, 6);
    expect(getCircle(res.doc, 'ci1').radius).toBeCloseTo(3.75, 6);
    expect(getCircle(res.doc, 'ci2').radius).toBeCloseTo(3.75, 6);
  });

  it('13. solves point-on-line constraint', () => {
    const doc = createEmptyDrawing();
    doc.points.push(
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 10, y: 10 },
      { id: 'p', x: 4, y: 9 },
    );
    doc.lines.push({ id: 'l1', p1Id: 'a', p2Id: 'b' });
    doc.constraints.push(
      { id: 'f1', kind: 'fix', entityIds: ['a'], x: 0, y: 0 },
      { id: 'f2', kind: 'fix', entityIds: ['b'], x: 10, y: 10 },
      { id: 'pol', kind: 'point-on-line', entityIds: ['p', 'l1'] },
    );

    const res = solveDrawing(doc);
    expect(res.status).toBe('solved');
    const p = getPoint(res.doc, 'p');
    expect(p.x).toBeCloseTo(p.y, 6);
  });

  it('14. solves point-on-circle constraint', () => {
    const doc = createEmptyDrawing();
    doc.points.push({ id: 'center', x: 2, y: 3 }, { id: 'p', x: 10, y: 3 });
    doc.circles.push({ id: 'ci1', centerId: 'center', radius: 5 });
    doc.constraints.push(
      { id: 'fc', kind: 'fix', entityIds: ['center'], x: 2, y: 3 },
      { id: 'fr', kind: 'radius', entityIds: ['ci1'], value: 5 },
      { id: 'poc', kind: 'point-on-circle', entityIds: ['p', 'ci1'] },
    );

    const res = solveDrawing(doc);
    expect(res.status).toBe('solved');
    const c = getPoint(res.doc, 'center');
    const p = getPoint(res.doc, 'p');
    expect(Math.hypot(p.x - c.x, p.y - c.y)).toBeCloseTo(5, 6);
  });
});

describe('2D parametric constraint solver — realistic CAD scenarios', () => {
  it('solves parametric rectangle width + height constraints cleanly', () => {
    const rect = createParametricRectangle(createEmptyDrawing(), 0, 0, 5, 3);
    const [pBL, pBR, pTR, pTL] = rect.pointIds;
    const [bottomLine, rightLine, topLine, leftLine] = rect.lineIds;

    rect.doc.constraints.push(
      { id: 'fix-bl', kind: 'fix', entityIds: [pBL], x: 1, y: 2 },
      { id: 'width', kind: 'length', entityIds: [bottomLine], value: 24 },
      { id: 'height', kind: 'length', entityIds: [leftLine], value: 14.5 },
    );

    const res = solveDrawing(rect.doc);
    expect(res.status).toBe('solved');
    expect(res.maxResidual).toBeLessThan(1e-7);

    expect(getPoint(res.doc, pBL).x).toBeCloseTo(1, 6);
    expect(getPoint(res.doc, pBL).y).toBeCloseTo(2, 6);
    expect(getPoint(res.doc, pBR).x).toBeCloseTo(25, 6);
    expect(getPoint(res.doc, pBR).y).toBeCloseTo(2, 6);
    expect(getPoint(res.doc, pTL).x).toBeCloseTo(1, 6);
    expect(getPoint(res.doc, pTL).y).toBeCloseTo(16.5, 6);
    expect(getPoint(res.doc, pTR).x).toBeCloseTo(25, 6);
    expect(getPoint(res.doc, pTR).y).toBeCloseTo(16.5, 6);
    expect(lineLength(res.doc, topLine)).toBeCloseTo(24, 6);
    expect(lineLength(res.doc, rightLine)).toBeCloseTo(14.5, 6);
  });

  it('solves 3-4-5 right triangle with driven hypotenuse and angle measurements', () => {
    const doc = createEmptyDrawing();
    doc.points.push(
      { id: 'p0', x: 0, y: 0 },
      { id: 'p1', x: 5, y: 0.4 },
      { id: 'p2', x: 0.3, y: 6 },
    );
    doc.lines.push(
      { id: 'base', p1Id: 'p0', p2Id: 'p1' },
      { id: 'rise', p1Id: 'p0', p2Id: 'p2' },
      { id: 'hyp', p1Id: 'p1', p2Id: 'p2' },
    );
    doc.constraints.push(
      { id: 'f0', kind: 'fix', entityIds: ['p0'], x: 0, y: 0 },
      { id: 'h-base', kind: 'horizontal', entityIds: ['base'] },
      { id: 'perp', kind: 'perpendicular', entityIds: ['base', 'rise'] },
      { id: 'len-base', kind: 'length', entityIds: ['base'], value: 4 },
      { id: 'len-rise', kind: 'length', entityIds: ['rise'], value: 3 },
      // Driven measurements — MUST NOT interfere with solving!
      {
        id: 'meas-hyp',
        kind: 'length',
        entityIds: ['hyp'],
        value: 999,
        driven: true,
      },
      {
        id: 'meas-ang',
        kind: 'angle',
        entityIds: ['base', 'rise'],
        value: 12,
        driven: true,
      },
    );

    const res = solveDrawing(doc);
    expect(res.status).toBe('solved');
    expect(res.maxResidual).toBeLessThan(1e-7);

    const hypMeasured = res.doc.constraints.find((c) => c.id === 'meas-hyp')!;
    const angMeasured = res.doc.constraints.find((c) => c.id === 'meas-ang')!;
    expect(hypMeasured.value).toBeCloseTo(5, 6);
    expect(angMeasured.value).toBeCloseTo(90, 5);
    expect(res.constraintResiduals['meas-hyp']).toBe(0);
    expect(res.constraintResiduals['meas-ang']).toBe(0);
  });

  it('solves sawhorse side-profile (15° leg angle + 31 3/4" leg length + horizontal floor -> exact height & gusset span)', () => {
    const doc = createEmptyDrawing();
    // Side profile of an A-frame sawhorse:
    // - Horizontal floor line along y = 0
    // - Vertical construction axis from left foot (0, 0) upward
    // - Left leg: 31.75" long, 15° from vertical
    // - Top beam cap: 3.5" wide horizontal at top of legs
    // - Right leg: 31.75" long, symmetric 15° inward to floor
    // - Horizontal gusset spanning between left leg and right leg at y = 18" above floor
    doc.points.push(
      { id: 'fl', x: 0, y: 0 },
      { id: 'fr', x: 20, y: 0 },
      { id: 'vtop', x: 0, y: 30 },
      { id: 'tl', x: 8, y: 30 },
      { id: 'tr', x: 11.5, y: 30 },
      { id: 'gl', x: 5, y: 18 },
      { id: 'gr', x: 15, y: 18 },
    );
    doc.lines.push(
      { id: 'floor', p1Id: 'fl', p2Id: 'fr', construction: true },
      { id: 'vert', p1Id: 'fl', p2Id: 'vtop', construction: true },
      { id: 'legL', p1Id: 'fl', p2Id: 'tl' },
      { id: 'topCap', p1Id: 'tl', p2Id: 'tr' },
      { id: 'legR', p1Id: 'tr', p2Id: 'fr' },
      { id: 'gusset', p1Id: 'gl', p2Id: 'gr' },
    );

    const LEG_LEN = 31.75; // 31 3/4"
    const TOP_WIDTH = 3.5; // 2x4 width
    const GUSSET_Y = 18;
    const ANGLE_DEG = 15;
    const RAD = (ANGLE_DEG * Math.PI) / 180;

    doc.constraints.push(
      { id: 'fix-fl', kind: 'fix', entityIds: ['fl'], x: 0, y: 0 },
      { id: 'h-floor', kind: 'horizontal', entityIds: ['floor'] },
      { id: 'v-axis', kind: 'vertical', entityIds: ['vert'] },
      { id: 'len-vert', kind: 'length', entityIds: ['vert'], value: 30 },
      { id: 'len-legL', kind: 'length', entityIds: ['legL'], value: LEG_LEN },
      { id: 'ang-legL', kind: 'angle', entityIds: ['vert', 'legL'], value: ANGLE_DEG },
      { id: 'h-top', kind: 'horizontal', entityIds: ['topCap'] },
      { id: 'len-top', kind: 'length', entityIds: ['topCap'], value: TOP_WIDTH },
      { id: 'eq-legs', kind: 'equal', entityIds: ['legL', 'legR'] },
      // Right leg meets floor symmetrically (same 105° / 75° interior angle)
      { id: 'ang-legR', kind: 'angle', entityIds: ['floor', 'legR'], value: 75 },
      // Gusset rests on both legs horizontally at height 18" above floor
      { id: 'pol-gl', kind: 'point-on-line', entityIds: ['gl', 'legL'] },
      { id: 'pol-gr', kind: 'point-on-line', entityIds: ['gr', 'legR'] },
      { id: 'h-gusset', kind: 'horizontal', entityIds: ['gusset'] },
      { id: 'dist-gusset', kind: 'distance', entityIds: ['gl', 'floor'], value: GUSSET_Y },
      // Driven measurements for sawhorse height and gusset width
      { id: 'meas-height', kind: 'distance', entityIds: ['tl', 'floor'], driven: true },
      { id: 'meas-gusset', kind: 'length', entityIds: ['gusset'], driven: true },
    );

    const res = solveDrawing(doc);
    expect(res.status).toBe('solved');
    expect(res.maxResidual).toBeLessThan(1e-7);

    const expectedHeight = LEG_LEN * Math.cos(RAD);
    const expectedSplayPerSide = LEG_LEN * Math.sin(RAD);
    // At y = GUSSET_Y, left leg x = GUSSET_Y * tan(15°),
    // right leg x = (2 * splay + topWidth) - GUSSET_Y * tan(15°)
    const expectedGussetLen =
      TOP_WIDTH + 2 * (expectedSplayPerSide - GUSSET_Y * Math.tan(RAD));

    const heightVal = res.doc.constraints.find((c) => c.id === 'meas-height')!.value;
    const gussetVal = res.doc.constraints.find((c) => c.id === 'meas-gusset')!.value;

    expect(heightVal).toBeCloseTo(expectedHeight, 5);
    expect(gussetVal).toBeCloseTo(expectedGussetLen, 5);
  });

  it('solves diagonal 2x4 brace between parallel beams (L=32", H=20", w=3.5" -> exact long-point length 37.57326" & miter angle 52.67266°)', () => {
    const L = 32;
    const H = 20;
    const W = 3.5;

    const rect = createParametricRectangle(createEmptyDrawing(), 0, 0, L, H);
    const doc = rect.doc;
    const [pBL, , pTR] = rect.pointIds;
    const [bottomLine, , topLine, leftLine] = rect.lineIds;

    // Rough initial brace corners on bottom/top beams + projection point past pT1
    doc.points.push(
      { id: 'pB1', x: 6, y: 0 },
      { id: 'pT1', x: 26, y: H },
      { id: 'pProj', x: 29.5, y: H + 2.5 },
    );
    doc.lines.push(
      { id: 'brace-bot', p1Id: pBL, p2Id: 'pB1' },
      { id: 'brace-right', p1Id: 'pB1', p2Id: pTR },
      { id: 'brace-top', p1Id: pTR, p2Id: 'pT1' },
      { id: 'brace-left', p1Id: 'pT1', p2Id: pBL },
      // Construction square-cut line directed pProj -> pTR (same acute wedge with topLine pTL -> pTR)
      { id: 'sq-cut', p1Id: 'pProj', p2Id: pTR, construction: true },
    );

    doc.constraints.push(
      { id: 'fix-bl', kind: 'fix', entityIds: [pBL], x: 0, y: 0 },
      { id: 'open-w', kind: 'length', entityIds: [bottomLine], value: L },
      { id: 'open-h', kind: 'length', entityIds: [leftLine], value: H },
      { id: 'pol-b1', kind: 'point-on-line', entityIds: ['pB1', bottomLine] },
      { id: 'pol-t1', kind: 'point-on-line', entityIds: ['pT1', topLine] },
      {
        id: 'brace-width',
        kind: 'distance',
        entityIds: ['brace-left', 'brace-right'],
        value: W,
      },
      { id: 'sq-perp', kind: 'perpendicular', entityIds: ['sq-cut', 'brace-left'] },
      { id: 'sq-pol', kind: 'point-on-line', entityIds: ['pProj', 'brace-left'] },
      {
        id: 'meas-len',
        kind: 'distance',
        entityIds: [pBL, 'pProj'],
        driven: true,
      },
      {
        id: 'meas-miter',
        kind: 'angle',
        entityIds: ['sq-cut', topLine],
        driven: true,
      },
    );

    const res = solveDrawing(doc);
    expect(res.status).toBe('solved');
    expect(res.conflictedIds).toEqual([]);
    expect(res.maxResidual).toBeLessThan(1e-7);

    const expectedLen = Math.sqrt(L * L + H * H - W * W);
    const expectedMiterDeg =
      90 -
      ((Math.atan2(H, L) + Math.asin(W / Math.hypot(L, H))) * 180) / Math.PI;

    const measLen = res.doc.constraints.find((c) => c.id === 'meas-len')!.value!;
    const measMiter = res.doc.constraints.find((c) => c.id === 'meas-miter')!
      .value!;

    expect(measLen).toBeCloseTo(expectedLen, 5);
    expect(measLen).toBeCloseTo(37.57326, 4);
    expect(measMiter).toBeCloseTo(expectedMiterDeg, 5);
    expect(measMiter).toBeCloseTo(52.6728, 3);
  });

  it('never allows driven: true measurements to move geometry', () => {
    const doc = createEmptyDrawing();
    doc.points.push({ id: 'p1', x: 0, y: 0 }, { id: 'p2', x: 10, y: 0 });
    doc.lines.push({ id: 'l1', p1Id: 'p1', p2Id: 'p2' });
    doc.constraints.push({
      id: 'm1',
      kind: 'length',
      entityIds: ['l1'],
      value: 50,
      driven: true,
    });

    const res = solveDrawing(doc);
    expect(res.status).toBe('solved');
    expect(getPoint(res.doc, 'p1')).toEqual({ id: 'p1', x: 0, y: 0 });
    expect(getPoint(res.doc, 'p2')).toEqual({ id: 'p2', x: 10, y: 0 });
    expect(res.doc.constraints[0].value).toBeCloseTo(10, 6);
  });

  it('supports smooth live constrained dragging along remaining degrees of freedom', () => {
    // Fixed pivot at (0,0), rod of length 10, drag free end toward (20, 20) -> lands at 45° on circle r=10
    const doc = createEmptyDrawing();
    doc.points.push({ id: 'p0', x: 0, y: 0 }, { id: 'p1', x: 10, y: 0 });
    doc.lines.push({ id: 'rod', p1Id: 'p0', p2Id: 'p1' });
    doc.constraints.push(
      { id: 'fix0', kind: 'fix', entityIds: ['p0'], x: 0, y: 0 },
      { id: 'len', kind: 'length', entityIds: ['rod'], value: 10 },
    );

    const dragged = solveDrawing(doc, [{ pointId: 'p1', x: 20, y: 20 }]);
    expect(dragged.status).toBe('solved');
    expect(dragged.maxResidual).toBeLessThan(1e-7);

    const p0 = getPoint(dragged.doc, 'p0');
    const p1 = getPoint(dragged.doc, 'p1');
    expect(p0.x).toBeCloseTo(0, 6);
    expect(p0.y).toBeCloseTo(0, 6);
    expect(Math.hypot(p1.x, p1.y)).toBeCloseTo(10, 6);
    expect(p1.x).toBeCloseTo(10 * Math.SQRT1_2, 3);
    expect(p1.y).toBeCloseTo(10 * Math.SQRT1_2, 3);

    // Dragging a fixed point does not pull it away from its fix constraint
    const dragFixed = solveDrawing(doc, [{ pointId: 'p0', x: 50, y: -30 }]);
    expect(dragFixed.status).toBe('solved');
    expect(getPoint(dragFixed.doc, 'p0').x).toBeCloseTo(0, 6);
    expect(getPoint(dragFixed.doc, 'p0').y).toBeCloseTo(0, 6);
  });

  it('detects conflicting / over-constrained sketches without exploding or emitting NaN', () => {
    // Case 1: Dual contradictory lengths on one line (10" and 20")
    const doc1 = createEmptyDrawing();
    doc1.points.push({ id: 'p1', x: 0, y: 0 }, { id: 'p2', x: 10, y: 0 });
    doc1.lines.push({ id: 'l1', p1Id: 'p1', p2Id: 'p2' });
    doc1.constraints.push(
      { id: 'f1', kind: 'fix', entityIds: ['p1'], x: 0, y: 0 },
      { id: 'lenA', kind: 'length', entityIds: ['l1'], value: 10 },
      { id: 'lenB', kind: 'length', entityIds: ['l1'], value: 20 },
    );

    const res1 = solveDrawing(doc1);
    expect(res1.status).toBe('conflicted');
    expect(res1.maxResidual).toBeGreaterThan(1e-3);
    expect(res1.conflictedIds).toContain('lenA');
    expect(res1.conflictedIds).toContain('lenB');
    for (const p of res1.doc.points) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }

    // Case 2: Impossible triangle (3 + 4 < 10)
    const doc2 = createEmptyDrawing();
    doc2.points.push(
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 10, y: 0 },
      { id: 'c', x: 5, y: 3 },
    );
    doc2.lines.push(
      { id: 'ab', p1Id: 'a', p2Id: 'b' },
      { id: 'bc', p1Id: 'b', p2Id: 'c' },
      { id: 'ca', p1Id: 'c', p2Id: 'a' },
    );
    doc2.constraints.push(
      { id: 'c1', kind: 'length', entityIds: ['ab'], value: 10 },
      { id: 'c2', kind: 'length', entityIds: ['bc'], value: 3 },
      { id: 'c3', kind: 'length', entityIds: ['ca'], value: 4 },
    );

    const res2 = solveDrawing(doc2);
    expect(res2.status).toBe('conflicted');
    expect(res2.conflictedIds.length).toBeGreaterThan(0);
    expect(Number.isFinite(res2.maxResidual)).toBe(true);
    for (const p of res2.doc.points) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }

    // evaluateDrawingSolveStatus reports the exact same conflicted state without mutating coordinates
    const evalStatus = evaluateDrawingSolveStatus(res2.doc);
    expect(evalStatus.status).toBe('conflicted');
    expect(evalStatus.doc.points).toEqual(res2.doc.points);
  });

  it('15. solves collinear constraint: snaps unaligned segments onto the same infinite line, preserves collinearity on drag, and detects conflicts', () => {
    const doc = createEmptyDrawing();
    doc.points.push(
      { id: 'a1', x: 0, y: 0 },
      { id: 'b1', x: 10, y: 5 }, // line y = 0.5 x
      { id: 'a2', x: 14, y: 12 }, // off-line
      { id: 'b2', x: 24, y: 10 }, // off-line and skewed
    );
    doc.lines.push(
      { id: 'l1', p1Id: 'a1', p2Id: 'b1' },
      { id: 'l2', p1Id: 'a2', p2Id: 'b2' },
    );
    const colConstraint = {
      id: 'col-1',
      kind: 'collinear' as const,
      entityIds: ['l1', 'l2'],
    };
    doc.constraints.push(
      { id: 'f1', kind: 'fix', entityIds: ['a1'], x: 0, y: 0 },
      { id: 'f2', kind: 'fix', entityIds: ['b1'], x: 10, y: 5 },
      colConstraint,
    );

    // Referenced entity IDs include both lines and all 4 endpoints
    expect(getConstraintReferencedEntityIds(doc, colConstraint)).toEqual(
      new Set(['l1', 'l2', 'a1', 'b1', 'a2', 'b2']),
    );

    // Anchor is midpoint between midpoints of l1 and l2; applyConstraintLabelOffset shifts cleanly
    const rawAnchor = getConstraintAnchor(doc, colConstraint)!;
    // mid(l1) = (5, 2.5), mid(l2) = (19, 11) -> avg = (12, 6.75)
    expect(rawAnchor.x).toBeCloseTo(12, 6);
    expect(rawAnchor.y).toBeCloseTo(6.75, 6);
    expect(applyConstraintLabelOffset(rawAnchor, { dx: 4, dy: -6 })).toEqual({
      x: 16,
      y: 0.75,
    });

    const solved = solveDrawing(doc);
    expect(solved.status).toBe('solved');
    expect(solved.maxResidual).toBeLessThan(1e-7);
    expect(solved.conflictedIds).toEqual([]);

    const a2 = getPoint(solved.doc, 'a2');
    const b2 = getPoint(solved.doc, 'b2');
    // Both endpoints of l2 must lie strictly on y = 0.5 x
    expect(a2.y).toBeCloseTo(0.5 * a2.x, 6);
    expect(b2.y).toBeCloseTo(0.5 * b2.x, 6);

    // Dragging an endpoint of l2 keeps both endpoints strictly collinear with l1
    const dragged = solveDrawing(solved.doc, [{ pointId: 'b2', x: 30, y: 25 }]);
    expect(dragged.status).toBe('solved');
    expect(dragged.maxResidual).toBeLessThan(1e-7);
    const da2 = getPoint(dragged.doc, 'a2');
    const db2 = getPoint(dragged.doc, 'b2');
    expect(da2.y).toBeCloseTo(0.5 * da2.x, 6);
    expect(db2.y).toBeCloseTo(0.5 * db2.x, 6);
    expect(db2.x).toBeGreaterThan(b2.x);

    // Pinning an endpoint off the line detects a single conflict without duplicate IDs
    const conflictedDoc = createEmptyDrawing();
    conflictedDoc.points.push(
      { id: 'a1', x: 0, y: 0 },
      { id: 'b1', x: 10, y: 0 },
      { id: 'a2', x: 12, y: 0 },
      { id: 'b2', x: 20, y: 4 },
    );
    conflictedDoc.lines.push(
      { id: 'l1', p1Id: 'a1', p2Id: 'b1' },
      { id: 'l2', p1Id: 'a2', p2Id: 'b2' },
    );
    conflictedDoc.constraints.push(
      { id: 'f1', kind: 'fix', entityIds: ['a1'], x: 0, y: 0 },
      { id: 'f2', kind: 'fix', entityIds: ['b1'], x: 10, y: 0 },
      { id: 'f3', kind: 'fix', entityIds: ['a2'], x: 12, y: 0 },
      { id: 'f4', kind: 'fix', entityIds: ['b2'], x: 20, y: 4 },
      { id: 'col-c', kind: 'collinear', entityIds: ['l1', 'l2'] },
    );
    const confRes = solveDrawing(conflictedDoc);
    expect(confRes.status).toBe('conflicted');
    expect(confRes.conflictedIds.filter((id) => id === 'col-c')).toHaveLength(1);
    expect(confRes.constraintResiduals['col-c']).toBeGreaterThan(0.5);
  });

  it('segment-oriented angle measurement & solver (resolveSegmentAngleRays): V-corners (acute & obtuse), reversed draw order, X-crossing, T-junction, and parallel', () => {
    // 1. Reversed draw direction V-corner: (0,0)->(10,0) and (10,10)->(0,0) measures 45° (NOT 135°!)
    const revRays = resolveSegmentAngleRays(
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 0 },
    )!;
    expect(revRays).not.toBeNull();
    expect(revRays.isParallel).toBe(false);
    expect(revRays.vertex.x).toBeCloseTo(0, 6);
    expect(revRays.vertex.y).toBeCloseTo(0, 6);
    expect(revRays.flip1).toBe(1);
    expect(revRays.flip2).toBe(-1);
    expect(revRays.angleDeg).toBeCloseTo(45, 6);

    const revDoc = createEmptyDrawing();
    revDoc.points.push(
      { id: 'o', x: 0, y: 0 },
      { id: 'x', x: 10, y: 0 },
      { id: 'p', x: 10, y: 10 },
    );
    revDoc.lines.push(
      { id: 'l1', p1Id: 'o', p2Id: 'x' },
      { id: 'l2', p1Id: 'p', p2Id: 'o' }, // reversed draw order!
    );
    const revAngConstraint = {
      id: 'ang',
      kind: 'angle' as const,
      entityIds: ['l1', 'l2'],
      value: 30,
    };
    expect(evaluateConstraintValue(revDoc, revAngConstraint)).toBeCloseTo(45, 6);

    // Driving the reversed-order angle constraint to 30° moves the actual segments to 30° (not 150°!)
    revDoc.constraints.push(
      { id: 'f1', kind: 'fix', entityIds: ['o'], x: 0, y: 0 },
      { id: 'f2', kind: 'fix', entityIds: ['x'], x: 10, y: 0 },
      { id: 'len2', kind: 'length', entityIds: ['l2'], value: 10 },
      revAngConstraint,
    );
    const revSolved = solveDrawing(revDoc);
    expect(revSolved.status).toBe('solved');
    expect(revSolved.maxResidual).toBeLessThan(1e-7);
    expect(evaluateConstraintValue(revSolved.doc, revAngConstraint)).toBeCloseTo(30, 5);
    const pSolved = getPoint(revSolved.doc, 'p');
    expect(pSolved.x).toBeCloseTo(10 * Math.cos(Math.PI / 6), 5);
    expect(pSolved.y).toBeCloseTo(10 * Math.sin(Math.PI / 6), 5);

    // 2. Obtuse 120° V-corner: (0,0)->(-10,0) and (0,0)->(5, 8.66025) measures 120° across ALL 4 draw-order combinations!
    const a1 = { x: 0, y: 0 };
    const b1 = { x: -10, y: 0 };
    const a2 = { x: 0, y: 0 };
    const b2 = { x: 5, y: 10 * Math.sin((60 * Math.PI) / 180) }; // (5, 8.660254...)
    for (const [s1a, s1b] of [[a1, b1], [b1, a1]]) {
      for (const [s2a, s2b] of [[a2, b2], [b2, a2]]) {
        const rays = resolveSegmentAngleRays(s1a, s1b, s2a, s2b)!;
        expect(rays.angleDeg).toBeCloseTo(120, 5);
        expect(rays.u1.x).toBeCloseTo(-1, 6);
        expect(rays.u1.y).toBeCloseTo(0, 6);
        expect(rays.u2.x).toBeCloseTo(0.5, 6);
        expect(rays.u2.y).toBeCloseTo(Math.sqrt(3) / 2, 6);
      }
    }

    // Driving an obtuse reversed-order V-corner from 120° -> 135° stays obtuse and accurate
    const obtDoc = createEmptyDrawing();
    obtDoc.points.push(
      { id: 'o', x: 0, y: 0 },
      { id: 'l', x: -10, y: 0 },
      { id: 'p', x: 5, y: 8.660254 },
    );
    obtDoc.lines.push(
      { id: 'l1', p1Id: 'l', p2Id: 'o' }, // reversed!
      { id: 'l2', p1Id: 'o', p2Id: 'p' },
    );
    obtDoc.constraints.push(
      { id: 'f1', kind: 'fix', entityIds: ['o'], x: 0, y: 0 },
      { id: 'f2', kind: 'fix', entityIds: ['l'], x: -10, y: 0 },
      { id: 'len2', kind: 'length', entityIds: ['l2'], value: 10 },
      { id: 'ang', kind: 'angle', entityIds: ['l1', 'l2'], value: 135 },
    );
    const obtSolved = solveDrawing(obtDoc);
    expect(obtSolved.status).toBe('solved');
    expect(obtSolved.maxResidual).toBeLessThan(1e-7);
    expect(evaluateConstraintValue(obtSolved.doc, obtDoc.constraints[3])).toBeCloseTo(135, 5);
    const pObt = getPoint(obtSolved.doc, 'p');
    expect(pObt.x).toBeCloseTo(10 * Math.cos((45 * Math.PI) / 180), 5);
    expect(pObt.y).toBeCloseTo(10 * Math.sin((45 * Math.PI) / 180), 5);

    // 3. X-crossing: two segments crossing at their midpoints at 35° / 145° measure 35° (acute) regardless of draw order
    const rad35 = (35 * Math.PI) / 180;
    const x1a = { x: -10, y: 0 };
    const x1b = { x: 10, y: 0 };
    const x2a = { x: -10 * Math.cos(rad35), y: -10 * Math.sin(rad35) };
    const x2b = { x: 10 * Math.cos(rad35), y: 10 * Math.sin(rad35) };
    for (const [s1a, s1b] of [[x1a, x1b], [x1b, x1a]]) {
      for (const [s2a, s2b] of [[x2a, x2b], [x2b, x2a]]) {
        const rays = resolveSegmentAngleRays(s1a, s1b, s2a, s2b)!;
        expect(rays.isParallel).toBe(false);
        expect(rays.vertex.x).toBeCloseTo(0, 6);
        expect(rays.vertex.y).toBeCloseTo(0, 6);
        expect(rays.angleDeg).toBeCloseTo(35, 6);
      }
    }

    // 4. T-junction: stem meeting bar midpoint at 55° / 125° measures 55° (acute) regardless of draw order
    const rad55 = (55 * Math.PI) / 180;
    const barA = { x: -10, y: 0 };
    const barB = { x: 10, y: 0 };
    const stemFoot = { x: 0, y: 0 };
    const stemTip = { x: -8 * Math.cos(rad55), y: 8 * Math.sin(rad55) }; // leans left (125° from +X, 55° from -X)
    for (const [bA, bB] of [[barA, barB], [barB, barA]]) {
      for (const [tA, tB] of [[stemFoot, stemTip], [stemTip, stemFoot]]) {
        const rays1 = resolveSegmentAngleRays(bA, bB, tA, tB)!;
        expect(rays1.angleDeg).toBeCloseTo(55, 6);
        const rays2 = resolveSegmentAngleRays(tA, tB, bA, bB)!;
        expect(rays2.angleDeg).toBeCloseTo(55, 6);
      }
    }

    // 5. Nearly parallel segments return isParallel: true, angleDeg: 0, midpoint of midpoints as vertex
    const parRays = resolveSegmentAngleRays(
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 4 },
      { x: 0, y: 4 },
    )!;
    expect(parRays.isParallel).toBe(true);
    expect(parRays.angleDeg).toBe(0);
    expect(parRays.flip1).toBe(1);
    expect(parRays.flip2).toBe(-1);
    expect(parRays.vertex).toEqual({ x: 5, y: 2 });
  });

  it('16. solves midpoint constraint: snaps point to exact midpoint, tracks endpoint & midpoint drags, combines with length/horizontal/vertical, and detects conflicts', () => {
    // 1. Point snaps to exact midpoint of a diagonal line (and verify anchor + referenced entities)
    const doc = createEmptyDrawing();
    doc.points.push(
      { id: 'a', x: 2, y: 4 },
      { id: 'b', x: 14, y: 10 },
      { id: 'm', x: 20, y: -3 }, // far from exact midpoint (8, 7)
    );
    doc.lines.push({ id: 'l1', p1Id: 'a', p2Id: 'b' });
    const midConstraint = {
      id: 'mid-1',
      kind: 'midpoint' as const,
      entityIds: ['m', 'l1'],
    };
    doc.constraints.push(
      { id: 'fa', kind: 'fix', entityIds: ['a'], x: 2, y: 4 },
      { id: 'fb', kind: 'fix', entityIds: ['b'], x: 14, y: 10 },
      midConstraint,
    );

    // Highlight references must include the point, the line, and both line endpoints
    expect(getConstraintReferencedEntityIds(doc, midConstraint)).toEqual(
      new Set(['m', 'l1', 'a', 'b']),
    );
    expect(getConstraintAnchor(doc, midConstraint)).toEqual({ x: 20, y: -3 });
    expect(
      applyConstraintLabelOffset(getConstraintAnchor(doc, midConstraint)!, {
        dx: 3,
        dy: -5,
      }),
    ).toEqual({ x: 23, y: -8 });

    const solved = solveDrawing(doc);
    expect(solved.status).toBe('solved');
    expect(solved.maxResidual).toBeLessThan(1e-7);
    expect(solved.conflictedIds).toEqual([]);
    const mSolved = getPoint(solved.doc, 'm');
    expect(mSolved.x).toBeCloseTo(8, 6);
    expect(mSolved.y).toBeCloseTo(7, 6);
    expect(getConstraintAnchor(solved.doc, midConstraint)).toEqual({
      x: mSolved.x,
      y: mSolved.y,
    });

    // Reversed entityIds order [lineId, pointId] also resolves cleanly
    const revDoc = createEmptyDrawing();
    revDoc.points.push(
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 10, y: 6 },
      { id: 'm', x: -4, y: 12 },
    );
    revDoc.lines.push({ id: 'l1', p1Id: 'a', p2Id: 'b' });
    revDoc.constraints.push(
      { id: 'fa', kind: 'fix', entityIds: ['a'], x: 0, y: 0 },
      { id: 'fb', kind: 'fix', entityIds: ['b'], x: 10, y: 6 },
      { id: 'mid-rev', kind: 'midpoint', entityIds: ['l1', 'm'] },
    );
    const revSolved = solveDrawing(revDoc);
    expect(revSolved.status).toBe('solved');
    expect(revSolved.maxResidual).toBeLessThan(1e-7);
    expect(getPoint(revSolved.doc, 'm').x).toBeCloseTo(5, 6);
    expect(getPoint(revSolved.doc, 'm').y).toBeCloseTo(3, 6);

    // 2. Dragging either endpoint drags the midpoint along cleanly
    const freeDoc = createEmptyDrawing();
    freeDoc.points.push(
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 10, y: 0 },
      { id: 'm', x: 5, y: 0 },
    );
    freeDoc.lines.push({ id: 'l1', p1Id: 'a', p2Id: 'b' });
    freeDoc.constraints.push({
      id: 'mid-free',
      kind: 'midpoint',
      entityIds: ['m', 'l1'],
    });

    const dragB = solveDrawing(freeDoc, [{ pointId: 'b', x: 20, y: 8 }]);
    expect(dragB.status).toBe('solved');
    expect(dragB.maxResidual).toBeLessThan(1e-7);
    const aAfterB = getPoint(dragB.doc, 'a');
    const bAfterB = getPoint(dragB.doc, 'b');
    const mAfterB = getPoint(dragB.doc, 'm');
    expect(mAfterB.x).toBeCloseTo(0.5 * (aAfterB.x + bAfterB.x), 6);
    expect(mAfterB.y).toBeCloseTo(0.5 * (aAfterB.y + bAfterB.y), 6);
    expect(bAfterB.x).toBeGreaterThan(10);

    const dragA = solveDrawing(dragB.doc, [{ pointId: 'a', x: -6, y: -4 }]);
    expect(dragA.status).toBe('solved');
    expect(dragA.maxResidual).toBeLessThan(1e-7);
    const aAfterA = getPoint(dragA.doc, 'a');
    const bAfterA = getPoint(dragA.doc, 'b');
    const mAfterA = getPoint(dragA.doc, 'm');
    expect(mAfterA.x).toBeCloseTo(0.5 * (aAfterA.x + bAfterA.x), 6);
    expect(mAfterA.y).toBeCloseTo(0.5 * (aAfterA.y + bAfterA.y), 6);

    // 3. Dragging the midpoint shifts the line cleanly while preserving exact midpoint
    const dragM = solveDrawing(freeDoc, [{ pointId: 'm', x: 15, y: 12 }]);
    expect(dragM.status).toBe('solved');
    expect(dragM.maxResidual).toBeLessThan(1e-7);
    const aAfterM = getPoint(dragM.doc, 'a');
    const bAfterM = getPoint(dragM.doc, 'b');
    const mAfterM = getPoint(dragM.doc, 'm');
    expect(mAfterM.x).toBeCloseTo(0.5 * (aAfterM.x + bAfterM.x), 6);
    expect(mAfterM.y).toBeCloseTo(0.5 * (aAfterM.y + bAfterM.y), 6);
    expect(mAfterM.x).toBeGreaterThan(5);
    expect(mAfterM.y).toBeGreaterThan(0);

    // 4. Combined with length, horizontal, and vertical constraints (T-divider frame)
    const comboDoc = createEmptyDrawing();
    comboDoc.points.push(
      { id: 'left', x: 0, y: 0 },
      { id: 'right', x: 18, y: 3 },
      { id: 'mid', x: 12, y: 5 },
      { id: 'bottom', x: 15, y: -10 },
    );
    comboDoc.lines.push(
      { id: 'rail', p1Id: 'left', p2Id: 'right' },
      { id: 'divider', p1Id: 'mid', p2Id: 'bottom' },
    );
    comboDoc.constraints.push(
      { id: 'fix-left', kind: 'fix', entityIds: ['left'], x: 0, y: 0 },
      { id: 'h-rail', kind: 'horizontal', entityIds: ['rail'] },
      { id: 'len-rail', kind: 'length', entityIds: ['rail'], value: 24 },
      { id: 'mid-div', kind: 'midpoint', entityIds: ['mid', 'rail'] },
      { id: 'v-div', kind: 'vertical', entityIds: ['divider'] },
      { id: 'len-div', kind: 'length', entityIds: ['divider'], value: 16 },
    );
    const comboSolved = solveDrawing(comboDoc);
    expect(comboSolved.status).toBe('solved');
    expect(comboSolved.maxResidual).toBeLessThan(1e-7);
    expect(comboSolved.conflictedIds).toEqual([]);
    expect(getPoint(comboSolved.doc, 'left').x).toBeCloseTo(0, 6);
    expect(getPoint(comboSolved.doc, 'left').y).toBeCloseTo(0, 6);
    expect(getPoint(comboSolved.doc, 'right').x).toBeCloseTo(24, 6);
    expect(getPoint(comboSolved.doc, 'right').y).toBeCloseTo(0, 6);
    expect(getPoint(comboSolved.doc, 'mid').x).toBeCloseTo(12, 6);
    expect(getPoint(comboSolved.doc, 'mid').y).toBeCloseTo(0, 6);
    expect(getPoint(comboSolved.doc, 'bottom').x).toBeCloseTo(12, 6);
    expect(Math.abs(getPoint(comboSolved.doc, 'bottom').y)).toBeCloseTo(16, 6);

    // 5. Conflicting midpoint reports status 'conflicted' with positive residual
    const conflictDoc = createEmptyDrawing();
    conflictDoc.points.push(
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 10, y: 0 },
      { id: 'm', x: 8, y: 4 },
    );
    conflictDoc.lines.push({ id: 'l1', p1Id: 'a', p2Id: 'b' });
    conflictDoc.constraints.push(
      { id: 'fa', kind: 'fix', entityIds: ['a'], x: 0, y: 0 },
      { id: 'fb', kind: 'fix', entityIds: ['b'], x: 10, y: 0 },
      { id: 'fm', kind: 'fix', entityIds: ['m'], x: 8, y: 4 },
      { id: 'mid-conf', kind: 'midpoint', entityIds: ['m', 'l1'] },
    );
    const confRes = solveDrawing(conflictDoc);
    expect(confRes.status).toBe('conflicted');
    expect(confRes.conflictedIds).toContain('mid-conf');
    expect(confRes.constraintResiduals['mid-conf']).toBeGreaterThan(1);
  });
});

describe('2D parametric solver — component isolation & minimal deviation', () => {
  it('leaves unrelated constrained and unconstrained shapes bit-for-bit untouched when dragging Shape A', () => {
    const doc = createEmptyDrawing();
    // Shape A: constrained horizontal line
    doc.points.push({ id: 'a1', x: 0, y: 0 }, { id: 'a2', x: 10, y: 0 });
    doc.lines.push({ id: 'la', p1Id: 'a1', p2Id: 'a2' });
    doc.constraints.push(
      { id: 'ca-h', kind: 'horizontal', entityIds: ['la'] },
      { id: 'ca-len', kind: 'length', entityIds: ['la'], value: 10 },
    );

    // Shape B: separate constrained triangle (already satisfied) + circle
    doc.points.push(
      { id: 'b1', x: 40.123456789, y: 20.987654321 },
      { id: 'b2', x: 44.123456789, y: 20.987654321 },
      { id: 'b3', x: 40.123456789, y: 23.987654321 },
      { id: 'c-center', x: 60.5, y: 12.25 },
      { id: 'free-pt', x: -15.375, y: 9.125 },
    );
    doc.lines.push(
      { id: 'lb1', p1Id: 'b1', p2Id: 'b2' },
      { id: 'lb2', p1Id: 'b1', p2Id: 'b3' },
    );
    doc.circles.push({ id: 'ci-b', centerId: 'c-center', radius: 3.75 });
    doc.constraints.push(
      { id: 'cb-h', kind: 'horizontal', entityIds: ['lb1'] },
      { id: 'cb-v', kind: 'vertical', entityIds: ['lb2'] },
      { id: 'cb-l1', kind: 'length', entityIds: ['lb1'], value: 4 },
      { id: 'cb-l2', kind: 'length', entityIds: ['lb2'], value: 3 },
      { id: 'cb-r', kind: 'radius', entityIds: ['ci-b'], value: 3.75 },
    );

    const dragged = solveDrawing(doc, [{ pointId: 'a1', x: 5, y: 7 }]);
    expect(dragged.status).toBe('solved');
    expect(dragged.maxResidual).toBeLessThan(1e-7);

    // Shape A moved cleanly
    expect(getPoint(dragged.doc, 'a1').x).toBeCloseTo(5, 4);
    expect(getPoint(dragged.doc, 'a1').y).toBeCloseTo(7, 4);
    expect(lineLength(dragged.doc, 'la')).toBeCloseTo(10, 6);

    // Every single unrelated point & circle must have EXACT zero delta (bit-for-bit identical)
    for (const id of ['b1', 'b2', 'b3', 'c-center', 'free-pt']) {
      const before = getPoint(doc, id);
      const after = getPoint(dragged.doc, id);
      expect(after.x - before.x).toBe(0);
      expect(after.y - before.y).toBe(0);
    }
    expect(getCircle(dragged.doc, 'ci-b').radius - getCircle(doc, 'ci-b').radius).toBe(0);
  });

  it('produces exact zero movement on all points and circles when re-solving an already-satisfied sketch', () => {
    const rect = createParametricRectangle(createEmptyDrawing(), 2, 3, 14, 9);
    const doc = rect.doc;
    doc.points.push({ id: 'cc', x: 25, y: 10 });
    doc.circles.push({ id: 'c1', centerId: 'cc', radius: 4.5 });
    doc.constraints.push(
      { id: 'w', kind: 'length', entityIds: [rect.lineIds[0]], value: 12 },
      { id: 'h', kind: 'length', entityIds: [rect.lineIds[3]], value: 6 },
      { id: 'r', kind: 'radius', entityIds: ['c1'], value: 4.5 },
    );

    const first = solveDrawing(doc);
    expect(first.status).toBe('solved');

    const second = solveDrawing(first.doc);
    expect(second.status).toBe('solved');
    for (let i = 0; i < first.doc.points.length; i++) {
      expect(second.doc.points[i].x - first.doc.points[i].x).toBe(0);
      expect(second.doc.points[i].y - first.doc.points[i].y).toBe(0);
    }
    for (let j = 0; j < first.doc.circles.length; j++) {
      expect(second.doc.circles[j].radius - first.doc.circles[j].radius).toBe(0);
    }
  });

  it('snaps an unconstrained dragged point directly to its target with zero impact elsewhere', () => {
    const doc = createEmptyDrawing();
    doc.points.push(
      { id: 'free1', x: 1, y: 2 },
      { id: 'other', x: 8.5, y: -4.25 },
    );
    const res = solveDrawing(doc, [{ pointId: 'free1', x: 13.75, y: -6.5 }]);
    expect(res.status).toBe('solved');
    expect(getPoint(res.doc, 'free1')).toEqual({ id: 'free1', x: 13.75, y: -6.5 });
    expect(getPoint(res.doc, 'other')).toEqual({ id: 'other', x: 8.5, y: -4.25 });
  });

  it('dragging one endpoint of a horizontal constrained line moves only the other endpoint y (not its x)', () => {
    const doc = createEmptyDrawing();
    doc.points.push({ id: 'p1', x: 0, y: 0 }, { id: 'p2', x: 12, y: 0 });
    doc.lines.push({ id: 'l1', p1Id: 'p1', p2Id: 'p2' });
    doc.constraints.push({ id: 'h1', kind: 'horizontal', entityIds: ['l1'] });

    const res = solveDrawing(doc, [{ pointId: 'p1', x: 3.5, y: 6.25 }]);
    expect(res.status).toBe('solved');
    expect(res.maxResidual).toBeLessThan(1e-7);

    const p1 = getPoint(res.doc, 'p1');
    const p2 = getPoint(res.doc, 'p2');
    expect(p1.x).toBeCloseTo(3.5, 5);
    expect(p1.y).toBeCloseTo(6.25, 5);
    expect(p2.y).toBeCloseTo(6.25, 5);
    // p2.x is completely unconstrained by horizontal(l1) and must stay anchored at exact 12!
    expect(p2.x).toBeCloseTo(12, 9);
  });

  it('dragging a free point connected by a length chain makes only minimal deviation on downstream points', () => {
    // 2-segment chain: p1(0,0) --len=10--> p2(10,0) --len=10--> p3(20,0)
    // Drag p1 slightly up by 1" to (0, 1): p2 and p3 should stay near y ≈ 0 with minimal shift,
    // rather than wildly rotating or drifting off the horizontal axis.
    const doc = createEmptyDrawing();
    doc.points.push(
      { id: 'p1', x: 0, y: 0 },
      { id: 'p2', x: 10, y: 0 },
      { id: 'p3', x: 20, y: 0 },
    );
    doc.lines.push(
      { id: 's1', p1Id: 'p1', p2Id: 'p2' },
      { id: 's2', p1Id: 'p2', p2Id: 'p3' },
    );
    doc.constraints.push(
      { id: 'len1', kind: 'length', entityIds: ['s1'], value: 10 },
      { id: 'len2', kind: 'length', entityIds: ['s2'], value: 10 },
    );

    const res = solveDrawing(doc, [{ pointId: 'p1', x: 0, y: 1 }]);
    expect(res.status).toBe('solved');
    expect(res.maxResidual).toBeLessThan(1e-7);
    expect(lineLength(res.doc, 's1')).toBeCloseTo(10, 6);
    expect(lineLength(res.doc, 's2')).toBeCloseTo(10, 6);

    const p1 = getPoint(res.doc, 'p1');
    const p2 = getPoint(res.doc, 'p2');
    const p3 = getPoint(res.doc, 'p3');

    expect(p1.x).toBeCloseTo(0, 4);
    expect(p1.y).toBeCloseTo(1, 4);
    // Minimal deviation: p2 only shifts ~0.05" horizontally and stays near y=0; p3 moves < 0.1" total!
    expect(Math.hypot(p2.x - 10, p2.y - 0)).toBeLessThan(0.15);
    expect(Math.hypot(p3.x - 20, p3.y - 0)).toBeLessThan(0.15);
  });
});
