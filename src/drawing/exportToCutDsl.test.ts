import { describe, expect, it } from 'vitest';
import type { ConvexPart, DrawingDocument } from '../types.ts';
import { evaluateCutScript } from '../dsl/evaluator.ts';
import { createEmptyDrawing, createParametricRectangle } from './geometry.ts';
import { solveDrawing } from './solver.ts';
import {
  analyzeExportTarget,
  analyzeRegionForExport,
  extractPlanarRegions,
  hitTestDrawingExportTarget,
  isValidPartName,
  suggestUniquePartName,
  type Point2D,
} from './exportToCutDsl.ts';

// ---------------------------------------------------------------------------
// Test Helpers
// ---------------------------------------------------------------------------

function addPolygonToDrawing(
  doc: DrawingDocument,
  vertices: Point2D[],
  prefix: string = 'p',
  construction?: boolean,
): void {
  const ids: string[] = [];
  for (let i = 0; i < vertices.length; i++) {
    const id = `${prefix}_${i}`;
    ids.push(id);
    doc.points.push({ id, x: vertices[i].x, y: vertices[i].y });
  }
  for (let i = 0; i < vertices.length; i++) {
    const line: DrawingDocument['lines'][number] = {
      id: `${prefix}_ln_${i}`,
      p1Id: ids[i],
      p2Id: ids[(i + 1) % vertices.length],
    };
    if (construction) line.construction = true;
    doc.lines.push(line);
  }
}

function docFromPolygon(vertices: Point2D[]): DrawingDocument {
  const doc = createEmptyDrawing();
  addPolygonToDrawing(doc, vertices, 'poly');
  return doc;
}

function polygonArea2D(pts: readonly Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(0.5 * sum);
}

function getEvaluatedTopDownPolygon(part: ConvexPart): {
  vertices: Point2D[];
  area: number;
  width: number;
  length: number;
} {
  const topFace = part.faces.find((f) => f.normal.y > 0.99);
  expect(topFace).toBeDefined();
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const v of topFace!.vertices) {
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.z < minZ) minZ = v.z;
    if (v.z > maxZ) maxZ = v.z;
  }
  const vertices = topFace!.vertices.map((v) => ({ x: v.x - minX, y: v.z - minZ }));
  return {
    vertices,
    area: polygonArea2D(vertices),
    length: maxX - minX,
    width: maxZ - minZ,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Drawing -> Cut DSL export engine', () => {
  it('1. exports a simple 24" x 3.5" rectangle as stock 2x4 + crosscut 24" as part', () => {
    const { doc } = createParametricRectangle(createEmptyDrawing(), 0, 0, 24, 3.5);

    const hit = hitTestDrawingExportTarget(doc, 12, 1.75);
    expect(hit).not.toBeNull();
    expect(hit?.kind).toBe('polygon');
    if (!hit || hit.kind !== 'polygon') return;
    expect(hit.region.polygon).toHaveLength(4);
    expect(hit.region.area).toBeCloseTo(84, 5);

    const analysis = analyzeExportTarget(hit);
    expect(analysis.ok).toBe(true);
    if (!analysis.ok) return;

    expect(analysis.stockLabel).toBe('2x4');
    expect(analysis.stockLengthInches).toBe(96);
    expect(analysis.stockLengthLabel).toBe("8'");
    expect(analysis.partLength).toBeCloseTo(24, 5);
    expect(analysis.partWidth).toBeCloseTo(3.5, 5);
    expect(analysis.partThickness).toBe(1.5);
    expect(analysis.needsRip).toBe(false);
    expect(analysis.maxMiterDeg).toBeLessThan(0.05);

    const dsl = analysis.buildDsl('part');
    expect(dsl).toContain('# Exported from Drawing: part');
    expect(dsl).toContain('stock 2x4');
    expect(dsl).not.toContain("8'");
    expect(dsl).toContain('crosscut 24" as part');

    const evalRes = evaluateCutScript(dsl);
    expect(evalRes.diagnostics).toEqual([]);
    const part = evalRes.parts.get('part')!;
    expect(part).toBeDefined();
    expect(part.dimensions.length).toBeCloseTo(24, 4);
    expect(part.dimensions.width).toBeCloseTo(3.5, 4);
    expect(part.dimensions.thickness).toBeCloseTo(1.5, 4);
  });

  it('2. picks and exports the diagonal 2x4 brace inside a 32" x 20" frame with exact geometry', () => {
    const L = 32;
    const H = 20;
    const W = 3.5;

    const rect = createParametricRectangle(createEmptyDrawing(), 0, 0, L, H);
    const doc = rect.doc;
    const [pBL, , pTR] = rect.pointIds;
    const [bottomLine, , topLine, leftLine] = rect.lineIds;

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
      // Construction line must be ignored by planar subdivision
      { id: 'sq-cut', p1Id: 'pProj', p2Id: pTR, construction: true },
    );
    doc.constraints.push(
      { id: 'fix-bl', kind: 'fix', entityIds: [pBL], x: 0, y: 0 },
      { id: 'open-w', kind: 'length', entityIds: [bottomLine], value: L },
      { id: 'open-h', kind: 'length', entityIds: [leftLine], value: H },
      { id: 'pol-b1', kind: 'point-on-line', entityIds: ['pB1', bottomLine] },
      { id: 'pol-t1', kind: 'point-on-line', entityIds: ['pT1', topLine] },
      { id: 'brace-width', kind: 'distance', entityIds: ['brace-left', 'brace-right'], value: W },
      { id: 'sq-perp', kind: 'perpendicular', entityIds: ['sq-cut', 'brace-left'] },
      { id: 'sq-pol', kind: 'point-on-line', entityIds: ['pProj', 'brace-left'] },
    );

    const solved = solveDrawing(doc);
    expect(solved.status).toBe('solved');

    // Planar subdivision should detect 3 faces: 2 outer triangles + 1 diagonal brace
    const regions = extractPlanarRegions(solved.doc);
    expect(regions).toHaveLength(3);

    // Click center of the opening (16, 10) -> inside the diagonal 2x4 brace
    const hit = hitTestDrawingExportTarget(solved.doc, 16, 10);
    expect(hit).not.toBeNull();
    expect(hit?.kind).toBe('polygon');
    if (!hit || hit.kind !== 'polygon') return;
    expect(hit.region.polygon).toHaveLength(4);

    const analysis = analyzeRegionForExport(hit.region);
    expect(analysis.ok).toBe(true);
    if (!analysis.ok) return;

    const expectedLongPoint = Math.sqrt(L * L + H * H - W * W);
    const expectedMiterDeg =
      90 - ((Math.atan2(H, L) + Math.asin(W / Math.hypot(L, H))) * 180) / Math.PI;

    expect(analysis.stockLabel).toBe('2x4');
    expect(analysis.stockLengthInches).toBe(96);
    expect(analysis.needsRip).toBe(false);
    expect(analysis.partWidth).toBeCloseTo(3.5, 4);
    expect(analysis.partLength).toBeCloseTo(expectedLongPoint, 3);
    expect(analysis.maxMiterDeg).toBeCloseTo(expectedMiterDeg, 2);

    const dsl = analysis.buildDsl('brace');
    expect(dsl).toContain('stock 2x4');
    expect(dsl).toMatch(/trim left 0" miter 52\.67/);
    expect(dsl).toMatch(/crosscut 37\.573" miter 52\.67 as brace/);

    const evalRes = evaluateCutScript(dsl);
    expect(evalRes.diagnostics).toEqual([]);
    const brace = evalRes.parts.get('brace')!;
    expect(brace).toBeDefined();

    const top = getEvaluatedTopDownPolygon(brace);
    expect(Math.abs(top.length - expectedLongPoint)).toBeLessThan(0.01);
    expect(Math.abs(top.width - 3.5)).toBeLessThan(0.01);
    expect(Math.abs(top.area - hit.region.area)).toBeLessThan(0.05);
  });

  it('3. exports a non-standard width 30" x 4.25" board using 2x6 + rip 4 1/4" from back', () => {
    const { doc } = createParametricRectangle(createEmptyDrawing(), 0, 0, 30, 4.25);
    const hit = hitTestDrawingExportTarget(doc, 15, 2);
    expect(hit?.kind).toBe('polygon');
    if (!hit || hit.kind !== 'polygon') return;

    const analysis = analyzeRegionForExport(hit.region);
    expect(analysis.ok).toBe(true);
    if (!analysis.ok) return;

    expect(analysis.stockLabel).toBe('2x6');
    expect(analysis.needsRip).toBe(true);
    expect(analysis.partLength).toBeCloseTo(30, 4);
    expect(analysis.partWidth).toBeCloseTo(4.25, 4);

    const dsl = analysis.buildDsl('apron');
    expect(dsl).toContain('stock 2x6');
    expect(dsl).toContain('rip 4 1/4" from back as _strip');
    expect(dsl).toContain('select _strip');
    expect(dsl).toContain('crosscut 30" as apron');

    const evalRes = evaluateCutScript(dsl);
    expect(evalRes.diagnostics).toEqual([]);
    const part = evalRes.parts.get('apron')!;
    expect(part.dimensions.length).toBeCloseTo(30, 4);
    expect(part.dimensions.width).toBeCloseTo(4.25, 4);
    expect(part.dimensions.thickness).toBeCloseTo(1.5, 4);
  });

  it('4. exports a 5-sided convex dog-ear chamfered board (18" x 5.5" with 1.5" 45° corner chamfer)', () => {
    // 18" x 5.5" rectangle with a 1.5" 45° chamfer on the top-right corner
    const doc = docFromPolygon([
      { x: 0, y: 0 },
      { x: 18, y: 0 },
      { x: 18, y: 4.0 },
      { x: 16.5, y: 5.5 },
      { x: 0, y: 5.5 },
    ]);

    const hit = hitTestDrawingExportTarget(doc, 9, 2.5);
    expect(hit?.kind).toBe('polygon');
    if (!hit || hit.kind !== 'polygon') return;
    expect(hit.region.polygon).toHaveLength(5);

    const expectedArea = 18 * 5.5 - 0.5 * 1.5 * 1.5; // 97.875 sq in
    expect(hit.region.area).toBeCloseTo(expectedArea, 5);

    const analysis = analyzeRegionForExport(hit.region);
    expect(analysis.ok).toBe(true);
    if (!analysis.ok) return;

    expect(analysis.stockLabel).toBe('2x6');
    expect(analysis.needsRip).toBe(false);
    expect(analysis.partLength).toBeCloseTo(18, 4);
    expect(analysis.partWidth).toBeCloseTo(5.5, 4);
    expect(analysis.maxMiterDeg).toBeCloseTo(45, 2);

    const dsl = analysis.buildDsl('chamfer_board');
    expect(dsl).toContain('stock 2x6');
    expect(dsl).toMatch(/trim (left|right) -4" miter -?45/);

    const evalRes = evaluateCutScript(dsl);
    expect(evalRes.diagnostics).toEqual([]);
    const part = evalRes.parts.get('chamfer_board')!;
    expect(part.dimensions.length).toBeCloseTo(18, 3);
    expect(part.dimensions.width).toBeCloseTo(5.5, 3);

    const top = getEvaluatedTopDownPolygon(part);
    expect(top.vertices).toHaveLength(5);
    expect(top.area).toBeCloseTo(expectedArea, 2);
  });

  it('5. selects 10\' stock for a 110" x 3.5" long board', () => {
    const { doc } = createParametricRectangle(createEmptyDrawing(), 0, 0, 110, 3.5);
    const hit = hitTestDrawingExportTarget(doc, 55, 1.75);
    expect(hit?.kind).toBe('polygon');
    if (!hit || hit.kind !== 'polygon') return;

    const analysis = analyzeRegionForExport(hit.region);
    expect(analysis.ok).toBe(true);
    if (!analysis.ok) return;

    expect(analysis.stockLabel).toBe('2x4');
    expect(analysis.stockLengthInches).toBe(120);
    expect(analysis.stockLengthLabel).toBe("10'");

    const dsl = analysis.buildDsl('long_beam');
    expect(dsl).toContain("stock 2x4 10'");
    expect(dsl).toContain('crosscut 110" as long_beam');

    const evalRes = evaluateCutScript(dsl);
    expect(evalRes.diagnostics).toEqual([]);
    const part = evalRes.parts.get('long_beam')!;
    expect(part.dimensions.length).toBeCloseTo(110, 4);
    expect(part.dimensions.width).toBeCloseTo(3.5, 4);
  });

  it('6. rejects concave L-shape and U-slot notched polygons with concave/slots error', () => {
    // Concave L-shape
    const lDoc = docFromPolygon([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 3 },
      { x: 3, y: 3 },
      { x: 3, y: 10 },
      { x: 0, y: 10 },
    ]);
    const lHit = hitTestDrawingExportTarget(lDoc, 1.5, 1.5);
    expect(lHit?.kind).toBe('polygon');
    const lRes = analyzeExportTarget(lHit!);
    expect(lRes.ok).toBe(false);
    if (!lRes.ok) {
      expect(lRes.reasons.join(' ').toLowerCase()).toMatch(/concave|slot/);
    }

    // Concave U-slot notched rectangle
    const uDoc = docFromPolygon([
      { x: 0, y: 0 },
      { x: 12, y: 0 },
      { x: 12, y: 5 },
      { x: 8, y: 5 },
      { x: 8, y: 2 },
      { x: 4, y: 2 },
      { x: 4, y: 5 },
      { x: 0, y: 5 },
    ]);
    const uHit = hitTestDrawingExportTarget(uDoc, 2, 1);
    expect(uHit?.kind).toBe('polygon');
    const uRes = analyzeExportTarget(uHit!);
    expect(uRes.ok).toBe(false);
    if (!uRes.ok) {
      expect(uRes.reasons.join(' ').toLowerCase()).toMatch(/concave|slot/);
    }
  });

  it('7. rejects a polygon with an interior rectangular hole or disconnected interior line', () => {
    // Outer 20x10 rectangle with inner 6x4 rectangular cutout
    const doc = createEmptyDrawing();
    addPolygonToDrawing(
      doc,
      [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 10 },
        { x: 0, y: 10 },
      ],
      'outer',
    );
    addPolygonToDrawing(
      doc,
      [
        { x: 7, y: 3 },
        { x: 13, y: 3 },
        { x: 13, y: 7 },
        { x: 7, y: 7 },
      ],
      'hole',
    );

    // Click in the solid annulus between outer and inner rectangles -> picks outer face with hasHole=true
    const hitOuter = hitTestDrawingExportTarget(doc, 2, 2);
    expect(hitOuter?.kind).toBe('polygon');
    if (hitOuter?.kind === 'polygon') {
      expect(hitOuter.region.hasHole).toBe(true);
    }
    const resOuter = analyzeExportTarget(hitOuter!);
    expect(resOuter.ok).toBe(false);
    if (!resOuter.ok) {
      expect(resOuter.reasons.join(' ').toLowerCase()).toMatch(/hole|cutout/);
    }

    // Disconnected interior line segment inside a rectangle also marks hasHole=true
    const slitDoc = createParametricRectangle(createEmptyDrawing(), 0, 0, 16, 5.5).doc;
    slitDoc.points.push({ id: 's1', x: 5, y: 2.75 }, { id: 's2', x: 11, y: 2.75 });
    slitDoc.lines.push({ id: 'slit', p1Id: 's1', p2Id: 's2' });
    const slitHit = hitTestDrawingExportTarget(slitDoc, 2, 1);
    expect(slitHit?.kind).toBe('polygon');
    if (slitHit?.kind === 'polygon') {
      expect(slitHit.region.hasHole).toBe(true);
    }
    const slitRes = analyzeExportTarget(slitHit!);
    expect(slitRes.ok).toBe(false);
    if (!slitRes.ok) {
      expect(slitRes.reasons.join(' ').toLowerCase()).toMatch(/hole|cutout/);
    }
  });

  it('8. rejects standalone circles and polygons intersected by non-construction circles', () => {
    const doc = createEmptyDrawing();
    doc.points.push({ id: 'c0', x: 10, y: 10 });
    doc.circles.push({ id: 'circ1', centerId: 'c0', radius: 4 });

    const hit = hitTestDrawingExportTarget(doc, 11, 10);
    expect(hit).not.toBeNull();
    expect(hit?.kind).toBe('circle');
    if (!hit || hit.kind !== 'circle') return;
    expect(hit.circleId).toBe('circ1');
    expect(hit.reason.toLowerCase()).toMatch(/circle|curved/);

    const analysis = analyzeExportTarget(hit);
    expect(analysis.ok).toBe(false);
    if (!analysis.ok) {
      expect(analysis.reasons.join(' ').toLowerCase()).toMatch(/circle|curved/);
    }

    // Non-construction circle inside a rectangle also reports circle unsupported when clicking rectangle
    const rectWithCircle = createParametricRectangle(createEmptyDrawing(), 0, 0, 20, 5.5).doc;
    rectWithCircle.points.push({ id: 'hc', x: 10, y: 2.75 });
    rectWithCircle.circles.push({ id: 'holeCirc', centerId: 'hc', radius: 1 });
    const hitRectWithCircle = hitTestDrawingExportTarget(rectWithCircle, 2, 2);
    expect(hitRectWithCircle?.kind).toBe('circle');

    // Construction circles are ignored
    const rectWithConstrCircle = createParametricRectangle(createEmptyDrawing(), 0, 0, 20, 3.5).doc;
    rectWithConstrCircle.points.push({ id: 'cc', x: 10, y: 1.75 });
    rectWithConstrCircle.circles.push({ id: 'constrCirc', centerId: 'cc', radius: 1, construction: true });
    const hitConstr = hitTestDrawingExportTarget(rectWithConstrCircle, 2, 1.75);
    expect(hitConstr?.kind).toBe('polygon');
    expect(analyzeExportTarget(hitConstr!).ok).toBe(true);
  });

  it('9. rejects an oversized 14" x 24" rectangle exceeding 2x12 width (11.25")', () => {
    const { doc } = createParametricRectangle(createEmptyDrawing(), 0, 0, 24, 14);
    const hit = hitTestDrawingExportTarget(doc, 12, 7);
    expect(hit?.kind).toBe('polygon');

    const analysis = analyzeExportTarget(hit!);
    expect(analysis.ok).toBe(false);
    if (!analysis.ok) {
      expect(analysis.reasons.join(' ')).toMatch(/2x12/);
      expect(analysis.reasons.join(' ')).toMatch(/14"/);
    }
  });

  it('10. rejects an oversized 210" x 3.5" rectangle exceeding 16\' (192")', () => {
    const { doc } = createParametricRectangle(createEmptyDrawing(), 0, 0, 210, 3.5);
    const hit = hitTestDrawingExportTarget(doc, 100, 1.75);
    expect(hit?.kind).toBe('polygon');

    const analysis = analyzeExportTarget(hit!);
    expect(analysis.ok).toBe(false);
    if (!analysis.ok) {
      expect(analysis.reasons.join(' ')).toMatch(/16'/);
      expect(analysis.reasons.join(' ')).toMatch(/210"/);
    }
  });

  it('11. rejects a narrow tapered trapezoid whose miter angle exceeds ±84° in every orientation', () => {
    // 20" long, left height 2.5", right height 1.5" -> 2.86° taper -> 87.14° miter along grain,
    // and perpendicular orientations have width 20" > 2x12 (11.25")!
    const doc = docFromPolygon([
      { x: 0, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 1.5 },
      { x: 0, y: 2.5 },
    ]);

    const hit = hitTestDrawingExportTarget(doc, 10, 1);
    expect(hit?.kind).toBe('polygon');

    const analysis = analyzeExportTarget(hit!);
    expect(analysis.ok).toBe(false);
    if (!analysis.ok) {
      const msg = analysis.reasons.join(' ');
      expect(msg.toLowerCase()).toContain('miter');
      expect(msg).toContain('84°');
      expect(msg).toContain('87.1°');
    }
  });

  it('12. validates and suggests unique Cut DSL part names cleanly', () => {
    const existingScript = `
# Existing workshop project
stock 2x4 as full_stud
stock 2x6 10'
crosscut 24" as drawing_part_1
crosscut 18" as leg_a, _scrap
rip 2 1/2" from back as rail
`;

    // Suggests next unused numbered name
    expect(suggestUniquePartName('')).toBe('drawing_part_1');
    expect(suggestUniquePartName(existingScript)).toBe('drawing_part_2');
    expect(
      suggestUniquePartName(
        `${existingScript}\nstock 2x4 as drawing_part_2\nstock 2x4 as drawing_part_3`,
      ),
    ).toBe('drawing_part_4');
    expect(suggestUniquePartName(existingScript, 'brace')).toBe('brace_1');
    expect(suggestUniquePartName('stock 2x4 as brace_1', 'brace')).toBe('brace_2');

    // Valid names
    expect(isValidPartName('diagonal_brace', existingScript)).toEqual({ valid: true });
    expect(isValidPartName('Part2', existingScript)).toEqual({ valid: true });

    // Duplicates (including stock `as`, `@name`, and rip outputs)
    expect(isValidPartName('full_stud', existingScript).valid).toBe(false);
    expect(isValidPartName('drawing_part_1', existingScript).valid).toBe(false);
    expect(isValidPartName('leg_a', existingScript).valid).toBe(false);
    expect(isValidPartName('rail', existingScript).valid).toBe(false);

    // Reserved keywords (case-insensitive)
    for (const kw of ['stock', 'select', 'roll', 'trim', 'crosscut', 'rip', 'from', 'miter', 'bevel', 'as', 'STOCK']) {
      const res = isValidPartName(kw, existingScript);
      expect(res.valid).toBe(false);
      expect(res.error?.toLowerCase()).toContain('reserved');
    }

    // Invalid identifiers & discarded `_` prefix
    expect(isValidPartName('', existingScript).valid).toBe(false);
    expect(isValidPartName('   ', existingScript).valid).toBe(false);
    expect(isValidPartName('my part', existingScript).valid).toBe(false);
    expect(isValidPartName('2x4_brace', existingScript).valid).toBe(false);
    expect(isValidPartName('part-1', existingScript).valid).toBe(false);
    expect(isValidPartName('_hidden', existingScript).valid).toBe(false);
    expect(isValidPartName('_', existingScript).valid).toBe(false);
  });

  it('handles T-junction collinear simplification, full-length 8\' boards, and pointed spear tips', () => {
    // T-junction splitting top edge of a 24" x 3.5" rectangle simplifies back to 4 clean vertices
    const { doc: tDoc } = createParametricRectangle(createEmptyDrawing(), 0, 0, 24, 3.5);
    tDoc.points.push({ id: 'tMid', x: 12, y: 3.5 }, { id: 'tTop', x: 12, y: 10 });
    tDoc.lines.push({ id: 'tStem', p1Id: 'tMid', p2Id: 'tTop' });
    const tHit = hitTestDrawingExportTarget(tDoc, 6, 1.75);
    expect(tHit?.kind).toBe('polygon');
    if (tHit?.kind === 'polygon') {
      expect(tHit.region.polygon).toHaveLength(4);
      const tAnalysis = analyzeRegionForExport(tHit.region);
      expect(tAnalysis.ok).toBe(true);
    }

    // Full-length 96" x 3.5" board uses `stock 2x4 as beam` without failing kerf
    const fullDoc = createParametricRectangle(createEmptyDrawing(), 0, 0, 96, 3.5).doc;
    const fullHit = hitTestDrawingExportTarget(fullDoc, 48, 1.75);
    expect(fullHit?.kind).toBe('polygon');
    const fullAnalysis = analyzeExportTarget(fullHit!);
    expect(fullAnalysis.ok).toBe(true);
    if (fullAnalysis.ok) {
      expect(fullAnalysis.stockLengthInches).toBe(96);
      const fullDsl = fullAnalysis.buildDsl('beam');
      expect(fullDsl).toContain('stock 2x4 as beam');
      const fullEval = evaluateCutScript(fullDsl);
      expect(fullEval.diagnostics).toEqual([]);
      expect(fullEval.parts.get('beam')!.dimensions.length).toBeCloseTo(96, 4);
    }

    // Asymmetric 5-sided pointed spear-tip picket (18" long, 5.5" wide, tip at (18, 2.0))
    // Exercises dual right-end miter cuts meeting at a point (no mirror flip!)
    const spearDoc = docFromPolygon([
      { x: 0, y: 0 },
      { x: 14, y: 0 },
      { x: 18, y: 2.0 },
      { x: 15, y: 5.5 },
      { x: 0, y: 5.5 },
    ]);
    const spearHit = hitTestDrawingExportTarget(spearDoc, 8, 2.75);
    expect(spearHit?.kind).toBe('polygon');
    if (spearHit?.kind === 'polygon') {
      const spearAnalysis = analyzeRegionForExport(spearHit.region);
      expect(spearAnalysis.ok).toBe(true);
      if (spearAnalysis.ok) {
        const dsl = spearAnalysis.buildDsl('picket');
        const evalRes = evaluateCutScript(dsl);
        expect(evalRes.diagnostics).toEqual([]);
        const part = evalRes.parts.get('picket')!;
        const top = getEvaluatedTopDownPolygon(part);
        expect(top.vertices).toHaveLength(5);
        expect(top.area).toBeCloseTo(spearHit.region.area, 1);
        expect(part.dimensions.length).toBeCloseTo(18, 2);
        expect(part.dimensions.width).toBeCloseTo(5.5, 2);

        // Verify strict orientation-preserving rigid motion (no mirror flip!):
        // In drawing space the shorter bevel (length ~3.5") is on the top (+Y) side and
        // longer bevel (length ~4.47") is on the bottom (y=0) side, so in top-down (x, -z)
        // the evaluated polygon must match under a proper 2D rotation (det = +1).
        const drawnCentroid = spearHit.region.centroid;
        const evalCentered = top.vertices.map((v) => ({ x: v.x, y: -v.y }));
        const evalCx =
          evalCentered.reduce((s, p) => s + p.x, 0) / evalCentered.length;
        const evalCy =
          evalCentered.reduce((s, p) => s + p.y, 0) / evalCentered.length;
        // Check that at least one proper rotation (0° or 180°) matches every vertex within 0.02"
        const matchesProperRotation = [0, Math.PI].some((theta) => {
          const c = Math.cos(theta);
          const s = Math.sin(theta);
          const rotated = spearHit.region.polygon.map((p) => {
            const dx = p.x - drawnCentroid.x;
            const dy = p.y - drawnCentroid.y;
            return { x: dx * c - dy * s, y: dx * s + dy * c };
          });
          const rx = rotated.reduce((acc, p) => acc + p.x, 0) / rotated.length;
          const ry = rotated.reduce((acc, p) => acc + p.y, 0) / rotated.length;
          return rotated.every((rp) =>
            evalCentered.some(
              (ep) => Math.hypot(rp.x - rx - (ep.x - evalCx), rp.y - ry - (ep.y - evalCy)) < 0.02,
            ),
          );
        });
        expect(matchesProperRotation).toBe(true);
      }
    }
  });

  it('handles triangles, double-chamfered 6-gons, and kerf-boundary stock bumping', () => {
    // 1. Right triangle (12" x 3.5") -> 1 single mitered crosscut on 2x4
    const triDoc = docFromPolygon([
      { x: 0, y: 0 },
      { x: 12, y: 0 },
      { x: 0, y: 3.5 },
    ]);
    const triHit = hitTestDrawingExportTarget(triDoc, 2, 1);
    expect(triHit?.kind).toBe('polygon');
    if (triHit?.kind === 'polygon') {
      const triAnalysis = analyzeRegionForExport(triHit.region);
      expect(triAnalysis.ok).toBe(true);
      if (triAnalysis.ok) {
        expect(triAnalysis.stockLabel).toBe('2x4');
        const dsl = triAnalysis.buildDsl('gusset_tri');
        const evalRes = evaluateCutScript(dsl);
        expect(evalRes.diagnostics).toEqual([]);
        const top = getEvaluatedTopDownPolygon(evalRes.parts.get('gusset_tri')!);
        expect(top.vertices).toHaveLength(3);
        expect(top.area).toBeCloseTo(21, 1);
      }
    }

    // 2. 6-sided board with dual dog-ear chamfers on the same end
    const hexDoc = docFromPolygon([
      { x: 0, y: 0 },
      { x: 18, y: 0 },
      { x: 20, y: 1.5 },
      { x: 20, y: 4.0 },
      { x: 18, y: 5.5 },
      { x: 0, y: 5.5 },
    ]);
    const hexHit = hitTestDrawingExportTarget(hexDoc, 10, 2.75);
    expect(hexHit?.kind).toBe('polygon');
    if (hexHit?.kind === 'polygon') {
      const hexAnalysis = analyzeRegionForExport(hexHit.region);
      expect(hexAnalysis.ok).toBe(true);
      if (hexAnalysis.ok) {
        const dsl = hexAnalysis.buildDsl('hex_cap');
        const evalRes = evaluateCutScript(dsl);
        expect(evalRes.diagnostics).toEqual([]);
        const top = getEvaluatedTopDownPolygon(evalRes.parts.get('hex_cap')!);
        expect(top.vertices).toHaveLength(6);
        expect(top.area).toBeCloseTo(20 * 5.5 - 2 * (0.5 * 2 * 1.5), 1);
      }
    }

    // 3. Board 95.95" x 3.5" (within 1/8" kerf of 8') bumps cleanly to 10'
    const near8Doc = createParametricRectangle(createEmptyDrawing(), 0, 0, 95.95, 3.5).doc;
    const near8Hit = hitTestDrawingExportTarget(near8Doc, 48, 1.75);
    const near8Analysis = analyzeExportTarget(near8Hit!);
    expect(near8Analysis.ok).toBe(true);
    if (near8Analysis.ok) {
      expect(near8Analysis.stockLengthInches).toBe(120);
      const evalRes = evaluateCutScript(near8Analysis.buildDsl('stud_near_8'));
      expect(evalRes.diagnostics).toEqual([]);
      expect(evalRes.parts.get('stud_near_8')!.dimensions.length).toBeCloseTo(95.95, 2);
    }

    // 4. Board 191.95" x 3.5" (within 1/8" kerf of max 16') trims cleanly from 16' stock
    const near16Doc = createParametricRectangle(createEmptyDrawing(), 0, 0, 191.95, 3.5).doc;
    const near16Hit = hitTestDrawingExportTarget(near16Doc, 96, 1.75);
    const near16Analysis = analyzeExportTarget(near16Hit!);
    expect(near16Analysis.ok).toBe(true);
    if (near16Analysis.ok) {
      expect(near16Analysis.stockLengthInches).toBe(192);
      const evalRes = evaluateCutScript(near16Analysis.buildDsl('beam_near_16'));
      expect(evalRes.diagnostics).toEqual([]);
      expect(evalRes.parts.get('beam_near_16')!.dimensions.length).toBeCloseTo(191.95, 2);
    }

    // 5. Board 24" x 3.45" (within 1/8" rip kerf of 2x4) bumps cleanly to 2x6 + rip
    const nearRipDoc = createParametricRectangle(createEmptyDrawing(), 0, 0, 24, 3.45).doc;
    const nearRipHit = hitTestDrawingExportTarget(nearRipDoc, 12, 1.7);
    const nearRipAnalysis = analyzeExportTarget(nearRipHit!);
    expect(nearRipAnalysis.ok).toBe(true);
    if (nearRipAnalysis.ok) {
      expect(nearRipAnalysis.stockLabel).toBe('2x6');
      expect(nearRipAnalysis.needsRip).toBe(true);
      const evalRes = evaluateCutScript(nearRipAnalysis.buildDsl('ripped_board'));
      expect(evalRes.diagnostics).toEqual([]);
      expect(evalRes.parts.get('ripped_board')!.dimensions.width).toBeCloseTo(3.45, 2);
    }

    // 6. Steep-miter 5-gon whose width (11.241") is within NO_RIP_TOL of 2x12 (11.25")
    // and where earlier cuts narrow bbox.maxZ before a steep ~81.87° right trim
    const W = 11.241;
    const steepStockVerts = [
      { x: 0, z: 0 },
      { x: 0, z: 4 },
      { x: 55, z: W },
      { x: 52, z: 6 },
      { x: 10, z: 0 },
    ];
    // Map stock (x, z) back to drawing CCW (x, W - z)
    const steepDrawingVerts = steepStockVerts.map((p) => ({ x: p.x, y: W - p.z }));
    const steepDoc = docFromPolygon(steepDrawingVerts);
    const steepHit = hitTestDrawingExportTarget(steepDoc, 20, W - 4);
    expect(steepHit?.kind).toBe('polygon');
    if (steepHit?.kind === 'polygon') {
      const steepAnalysis = analyzeRegionForExport(steepHit.region);
      expect(steepAnalysis.ok).toBe(true);
      if (steepAnalysis.ok) {
        expect(steepAnalysis.stockLabel).toBe('2x12');
        expect(steepAnalysis.needsRip).toBe(false);
        const evalRes = evaluateCutScript(steepAnalysis.buildDsl('steep_5gon'));
        expect(evalRes.diagnostics).toEqual([]);
        const part = evalRes.parts.get('steep_5gon')!;
        const top = getEvaluatedTopDownPolygon(part);
        expect(top.vertices).toHaveLength(5);
        expect(Math.abs(top.area - steepHit.region.area)).toBeLessThan(0.1);
        // Verify the (10, 0) corner is within 0.01" (not shifted by 0.064"!)
        const cornerAtZ0 = top.vertices.find((v) => v.y < 0.01 && v.x > 1);
        expect(cornerAtZ0).toBeDefined();
        expect(cornerAtZ0!.x).toBeCloseTo(10, 2);
      }
    }
  });
});
