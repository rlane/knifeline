import { describe, expect, it } from 'vitest';
import type { ConvexPart, DrawingDocument } from '../types.ts';
import { DEFAULT_KERF, evaluateCutScript } from '../dsl/evaluator.ts';
import type { ExternalVariable } from '../dsl/expr.ts';
import { computePartVolume } from '../geometry/halfSpace.ts';
import {
  cloneDrawingConstraint,
  createEmptyDrawing,
  createParametricRectangle,
  extractDrawingVariables,
  validateDrawingVariableName,
} from './geometry.ts';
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
    expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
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
    expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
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

  it('6. exports orthogonal concave L-notched and U-notched boards as through cutouts with exact 3D volume match', () => {
    // Concave L-shape: 10" x 10" minus 7" x 7" corner notch -> area = 51 sq in, 2x12 ripped to 10"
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
    const lRes = analyzeExportTarget(lHit!, lDoc);
    expect(lRes.ok).toBe(true);
    if (lRes.ok) {
      const dsl = lRes.buildDsl('l_bracket');
      expect(dsl).toContain('cutout');
      expect(dsl).not.toContain('depth');
      const extVars = new Map<string, ExternalVariable>(
        extractDrawingVariables(lRes.updatedDrawing ?? lDoc).map((v) => [
          v.name,
          { value: v.value, unit: v.unit },
        ]),
      );
      const evalRes = evaluateCutScript(dsl, DEFAULT_KERF, { externalVars: extVars });
      expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const part = evalRes.parts.get('l_bracket')!;
      expect(part).toBeDefined();
      expect(computePartVolume(part)).toBeCloseTo(51 * 1.5, 2);
    }

    // Concave U-slot notched rectangle: 12" x 5" minus 4" x 3" notch -> area = 48 sq in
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
    const uRes = analyzeExportTarget(uHit!, uDoc);
    expect(uRes.ok).toBe(true);
    if (uRes.ok) {
      const dsl = uRes.buildDsl('u_notched');
      expect(dsl).toContain('cutout');
      const extVars = new Map<string, ExternalVariable>(
        extractDrawingVariables(uRes.updatedDrawing ?? uDoc).map((v) => [
          v.name,
          { value: v.value, unit: v.unit },
        ]),
      );
      const evalRes = evaluateCutScript(dsl, DEFAULT_KERF, { externalVars: extVars });
      expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const part = evalRes.parts.get('u_notched')!;
      expect(part).toBeDefined();
      expect(computePartVolume(part)).toBeCloseTo(48 * 1.5, 2);
    }
  });

  it('7. exports a board with an interior rectangular through-slot as cutout and still rejects disconnected interior slits', () => {
    // Outer 20x10 rectangle with inner 6x4 rectangular through-slot -> area = 200 - 24 = 176 sq in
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

    // Click in the solid annulus between outer and inner rectangles -> exports outer board with through cutout
    const hitOuter = hitTestDrawingExportTarget(doc, 2, 2);
    expect(hitOuter?.kind).toBe('polygon');
    if (hitOuter?.kind === 'polygon') {
      expect(hitOuter.region.hasHole).toBe(true);
    }
    const resOuter = analyzeExportTarget(hitOuter!, doc);
    expect(resOuter.ok).toBe(true);
    if (resOuter.ok) {
      const dsl = resOuter.buildDsl('slotted_panel');
      expect(dsl).toContain('cutout x 7" z 3" size 6" 4"');
      const extVars = new Map<string, ExternalVariable>(
        extractDrawingVariables(resOuter.updatedDrawing ?? doc).map((v) => [
          v.name,
          { value: v.value, unit: v.unit },
        ]),
      );
      const evalRes = evaluateCutScript(dsl, DEFAULT_KERF, { externalVars: extVars });
      expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const part = evalRes.parts.get('slotted_panel')!;
      expect(part).toBeDefined();
      expect(part.dimensions.length).toBeCloseTo(20, 3);
      expect(part.dimensions.width).toBeCloseTo(10, 3);
      expect(computePartVolume(part)).toBeCloseTo(176 * 1.5, 2);
    }

    // Disconnected open interior slit line inside a rectangle is STILL rejected
    const slitDoc = createParametricRectangle(createEmptyDrawing(), 0, 0, 16, 5.5).doc;
    slitDoc.points.push({ id: 's1', x: 5, y: 2.75 }, { id: 's2', x: 11, y: 2.75 });
    slitDoc.lines.push({ id: 'slit', p1Id: 's1', p2Id: 's2' });
    const slitHit = hitTestDrawingExportTarget(slitDoc, 2, 1);
    expect(slitHit?.kind).toBe('polygon');
    if (slitHit?.kind === 'polygon') {
      expect(slitHit.region.hasHole).toBe(true);
    }
    const slitRes = analyzeExportTarget(slitHit!, slitDoc);
    expect(slitRes.ok).toBe(false);
    if (!slitRes.ok) {
      expect(slitRes.reasons.join(' ').toLowerCase()).toMatch(/slit|cutout|hole/);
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
      expect(fullEval.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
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
        expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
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
        expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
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
        expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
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
      expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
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
        expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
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

  it('extractDrawingVariables and validateDrawingVariableName handle naming rules and cloning', () => {
    const rect = createParametricRectangle(createEmptyDrawing(), 0, 0, 24, 3.5);
    const [bottomLine, rightLine] = rect.lineIds;
    rect.doc.constraints.push(
      { id: 'c_len', kind: 'length', entityIds: [bottomLine], value: 24, name: 'L1' },
      { id: 'c_ang', kind: 'angle', entityIds: [bottomLine, rightLine], value: 90, name: 'A1', driven: true },
    );

    const cloned = cloneDrawingConstraint(rect.doc.constraints[rect.doc.constraints.length - 2]);
    expect(cloned.name).toBe('L1');

    const vars = extractDrawingVariables(rect.doc);
    expect(vars).toHaveLength(2);
    expect(vars[0]).toMatchObject({ name: 'L1', unit: 'length', constraintId: 'c_len', driven: false });
    expect(vars[0].value).toBeCloseTo(24, 5);
    expect(vars[1]).toMatchObject({ name: 'A1', unit: 'angle', constraintId: 'c_ang', driven: true });
    expect(vars[1].value).toBeCloseTo(90, 5);

    // Empty name clears cleanly
    expect(validateDrawingVariableName('', rect.doc, 'c_len')).toEqual({
      valid: true,
      normalized: '',
    });
    expect(validateDrawingVariableName('  brace_len  ', rect.doc, 'c_len')).toEqual({
      valid: true,
      normalized: 'brace_len',
    });
    // Self-name is allowed when excluding own constraintId, rejected otherwise
    expect(validateDrawingVariableName('L1', rect.doc, 'c_len').valid).toBe(true);
    expect(validateDrawingVariableName('L1', rect.doc, 'c_ang').valid).toBe(false);
    // Invalid syntax and reserved keywords rejected
    expect(validateDrawingVariableName('1bad', rect.doc).valid).toBe(false);
    expect(validateDrawingVariableName('bad-name', rect.doc).valid).toBe(false);
    for (const kw of ['stock', 'crosscut', 'miter', 'left', 'right', 'front', 'back']) {
      expect(validateDrawingVariableName(kw, rect.doc).valid).toBe(false);
    }
  });

  it('parametric Diagonal 2x4 Brace export creates L1/A1, stays acute, and live-updates when opening changes 32" -> 40"', () => {
    const buildBraceDrawing = (withPreExistingSqCut: boolean) => {
      const L = 32;
      const H = 20;
      const W = 3.5;

      const rect = createParametricRectangle(createEmptyDrawing(), 0, 0, L, H);
      const doc = rect.doc;
      const [pBL, , pTR] = rect.pointIds;
      const [bottomLine, , topLine, leftLine] = rect.lineIds;

      doc.points.push({ id: 'pB1', x: 6, y: 0 }, { id: 'pT1', x: 26, y: H });
      doc.lines.push(
        { id: 'brace-bot', p1Id: pBL, p2Id: 'pB1' },
        { id: 'brace-right', p1Id: 'pB1', p2Id: pTR },
        { id: 'brace-top', p1Id: pTR, p2Id: 'pT1' },
        { id: 'brace-left', p1Id: 'pT1', p2Id: pBL },
      );
      doc.constraints.push(
        { id: 'fix-bl', kind: 'fix', entityIds: [pBL], x: 0, y: 0 },
        { id: 'open-w', kind: 'length', entityIds: [bottomLine], value: L },
        { id: 'open-h', kind: 'length', entityIds: [leftLine], value: H },
        { id: 'pol-b1', kind: 'point-on-line', entityIds: ['pB1', bottomLine] },
        { id: 'pol-t1', kind: 'point-on-line', entityIds: ['pT1', topLine] },
        { id: 'brace-width', kind: 'distance', entityIds: ['brace-left', 'brace-right'], value: W },
      );

      if (withPreExistingSqCut) {
        doc.points.push({ id: 'pProj', x: 29.5, y: H + 2.5 });
        doc.lines.push({ id: 'sq-cut', p1Id: 'pProj', p2Id: pTR, construction: true });
        doc.constraints.push(
          { id: 'sq-perp', kind: 'perpendicular', entityIds: ['sq-cut', 'brace-left'] },
          { id: 'sq-pol', kind: 'point-on-line', entityIds: ['pProj', 'brace-left'] },
        );
      }

      const solved = solveDrawing(doc);
      expect(solved.status).toBe('solved');
      return solved.doc;
    };

    for (const withSqCut of [false, true]) {
      const doc = buildBraceDrawing(withSqCut);
      const hit = hitTestDrawingExportTarget(doc, 16, 10);
      expect(hit?.kind).toBe('polygon');
      if (!hit || hit.kind !== 'polygon') return;

      const analysis = analyzeExportTarget(hit, doc, '');
      expect(analysis.ok).toBe(true);
      if (!analysis.ok) return;

      const expectedL32 = Math.sqrt(32 * 32 + 20 * 20 - 3.5 * 3.5);
      const expectedA32 =
        90 - ((Math.atan2(20, 32) + Math.asin(3.5 / Math.hypot(32, 20))) * 180) / Math.PI;

      expect(analysis.createdVariables).toHaveLength(2);
      const vL1 = analysis.createdVariables.find((v) => v.name === 'L1')!;
      const vA1 = analysis.createdVariables.find((v) => v.name === 'A1')!;
      expect(vL1).toBeDefined();
      expect(vA1).toBeDefined();
      expect(vL1.unit).toBe('length');
      expect(vL1.value).toBeCloseTo(expectedL32, 3);
      expect(vA1.unit).toBe('angle');
      expect(vA1.value).toBeLessThan(90);
      expect(vA1.value).toBeCloseTo(expectedA32, 2);

      const dsl = analysis.buildDsl('diag_brace');
      expect(dsl).toContain('stock 2x4');
      expect(dsl).toContain('trim left 0" miter A1');
      expect(dsl).toContain('crosscut L1 miter A1 as diag_brace');

      expect(analysis.updatedDrawing).toBeDefined();
      const updatedDoc = analysis.updatedDrawing!;
      const solvedInitial = solveDrawing(updatedDoc);
      expect(solvedInitial.status).toBe('solved');
      expect(solvedInitial.conflictedIds).toEqual([]);

      const extVars1 = new Map<string, ExternalVariable>(
        extractDrawingVariables(solvedInitial.doc).map((v) => [
          v.name,
          { value: v.value, unit: v.unit },
        ]),
      );
      const eval1 = evaluateCutScript(dsl, DEFAULT_KERF, { externalVars: extVars1 });
      expect(eval1.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const brace1 = eval1.parts.get('diag_brace')!;
      expect(brace1.dimensions.length).toBeCloseTo(expectedL32, 2);
      expect(brace1.dimensions.width).toBeCloseTo(3.5, 2);

      // Now edit the opening width constraint from 32" -> 40" and re-solve!
      const modifiedDoc: DrawingDocument = {
        ...solvedInitial.doc,
        constraints: solvedInitial.doc.constraints.map((c) =>
          c.id === 'open-w' ? { ...c, value: 40 } : c,
        ),
      };
      const solved40 = solveDrawing(modifiedDoc);
      expect(solved40.status).toBe('solved');
      expect(solved40.conflictedIds).toEqual([]);

      const expectedL40 = Math.sqrt(40 * 40 + 20 * 20 - 3.5 * 3.5);
      const expectedA40 =
        90 - ((Math.atan2(20, 40) + Math.asin(3.5 / Math.hypot(40, 20))) * 180) / Math.PI;

      const vars40 = extractDrawingVariables(solved40.doc);
      const extVars40 = new Map<string, ExternalVariable>(
        vars40.map((v) => [v.name, { value: v.value, unit: v.unit }]),
      );
      expect(extVars40.get('L1')!.value).toBeCloseTo(expectedL40, 2);
      expect(extVars40.get('A1')!.value).toBeLessThan(90);
      expect(extVars40.get('A1')!.value).toBeCloseTo(expectedA40, 2);

      // Re-evaluating the exact same Cut DSL yields the new 44.584" x 3.5" brace!
      const eval40 = evaluateCutScript(dsl, DEFAULT_KERF, { externalVars: extVars40 });
      expect(eval40.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const brace40 = eval40.parts.get('diag_brace')!;
      expect(brace40.dimensions.length).toBeCloseTo(expectedL40, 2);
      expect(brace40.dimensions.width).toBeCloseTo(3.5, 2);
    }
  });

  it('allocates L2/A2 without colliding with prior exports or Cut Script variables, and live-links ripped widths & symmetric miters', () => {
    // 1. Ripped board 30" x 4.25" -> creates L1 (30") and L2 (4.25")
    const rect = createParametricRectangle(createEmptyDrawing(), 0, 0, 30, 4.25);
    const [pBL] = rect.pointIds;
    const [bottomLine, , , leftLine] = rect.lineIds;
    rect.doc.constraints.push(
      { id: 'fix_0', kind: 'fix', entityIds: [pBL], x: 0, y: 0 },
      { id: 'len_c', kind: 'length', entityIds: [bottomLine], value: 30 },
      { id: 'wid_c', kind: 'length', entityIds: [leftLine], value: 4.25 },
    );
    const hit1 = hitTestDrawingExportTarget(rect.doc, 15, 2);
    expect(hit1?.kind).toBe('polygon');
    const a1 = analyzeExportTarget(hit1!, rect.doc, '');
    expect(a1.ok).toBe(true);
    if (!a1.ok) return;

    expect(a1.createdVariables.map((v) => v.name)).toEqual(['L1', 'L2']);
    const dsl1 = a1.buildDsl('apron');
    expect(dsl1).toContain('rip L2 from back as _strip');
    expect(dsl1).toContain('crosscut L1 as apron');

    // Change width constraint 4.25" -> 3.75" and verify live rip width update
    const modWidthDoc: DrawingDocument = {
      ...a1.updatedDrawing!,
      constraints: a1.updatedDrawing!.constraints.map((c) =>
        c.id === 'wid_c' ? { ...c, value: 3.75 } : c,
      ),
    };
    const solvedMod = solveDrawing(modWidthDoc);
    expect(solvedMod.status).toBe('solved');
    const extMod = new Map<string, ExternalVariable>(
      extractDrawingVariables(solvedMod.doc).map((v) => [
        v.name,
        { value: v.value, unit: v.unit },
      ]),
    );
    expect(extMod.get('L2')!.value).toBeCloseTo(3.75, 3);
    const evalMod = evaluateCutScript(dsl1, DEFAULT_KERF, { externalVars: extMod });
    expect(evalMod.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(evalMod.parts.get('apron')!.dimensions.width).toBeCloseTo(3.75, 2);

    // 2. Symmetric trapezoid (-15° and +15°) with existing L1 & A1 in Cut Script -> allocates L2 & A2, sharing A2/-A2
    const w = 3.5;
    const inset = w * Math.tan((15 * Math.PI) / 180);
    const trapDoc = docFromPolygon([
      { x: 0, y: 0 },
      { x: 24, y: 0 },
      { x: 24 - inset, y: w },
      { x: inset, y: w },
    ]);
    const trapHit = hitTestDrawingExportTarget(trapDoc, 12, 1.75);
    expect(trapHit?.kind).toBe('polygon');
    const existingScript = 'L1 = 20"\nA1 = 45\nstock 2x4\ncrosscut L1 miter A1 as old_part\n';
    const trapAnalysis = analyzeExportTarget(trapHit!, trapDoc, existingScript);
    expect(trapAnalysis.ok).toBe(true);
    if (!trapAnalysis.ok) return;

    expect(trapAnalysis.createdVariables.map((v) => v.name)).toEqual(['L2', 'A2']);
    const vA2 = trapAnalysis.createdVariables.find((v) => v.name === 'A2')!;
    expect(vA2.value).toBeCloseTo(15, 2);
    expect(vA2.value).toBeLessThan(90);

    const trapDsl = trapAnalysis.buildDsl('trap_rail');
    expect(trapDsl).toContain('crosscut L2');
    expect(trapDsl).toMatch(/miter -?A2/);
    expect(trapDsl).toContain('A2');
    expect(trapDsl).not.toContain('L1');
    expect(trapDsl).not.toContain('A1');

    // Second export on the same updatedDrawing allocates L3 & A3 cleanly
    const plan3 = trapAnalysis.buildExportPlan('trap_rail_2', existingScript, trapAnalysis.updatedDrawing!);
    expect(plan3.createdVariables.map((v) => v.name)).toEqual(['L3', 'A3']);
    expect(plan3.dsl).toContain('crosscut L3');
  });

  it('anchors pure X-crossing polygons with live point-on-line intersection points', () => {
    // 4 crossing lines forming a 20" x 3.5" rectangle with NO explicit corner points
    const doc = createEmptyDrawing();
    doc.points.push(
      { id: 'b1', x: -5, y: 0 },
      { id: 'b2', x: 25, y: 0 },
      { id: 't1', x: -5, y: 3.5 },
      { id: 't2', x: 25, y: 3.5 },
      { id: 'l1', x: 0, y: -2 },
      { id: 'l2', x: 0, y: 6 },
      { id: 'r1', x: 20, y: -2 },
      { id: 'r2', x: 20, y: 6 },
    );
    doc.lines.push(
      { id: 'bot', p1Id: 'b1', p2Id: 'b2' },
      { id: 'top', p1Id: 't1', p2Id: 't2' },
      { id: 'left', p1Id: 'l1', p2Id: 'l2' },
      { id: 'right', p1Id: 'r1', p2Id: 'r2' },
    );

    const hit = hitTestDrawingExportTarget(doc, 10, 1.75);
    expect(hit?.kind).toBe('polygon');
    const analysis = analyzeExportTarget(hit!, doc, '');
    expect(analysis.ok).toBe(true);
    if (!analysis.ok) return;

    expect(analysis.createdVariables.map((v) => v.name)).toEqual(['L1']);
    expect(analysis.createdVariables[0].value).toBeCloseTo(20, 3);
    // Point-on-line constraints created for the X-crossing corners
    const polCount = analysis.updatedDrawing!.constraints.filter(
      (c) => c.kind === 'point-on-line',
    ).length;
    expect(polCount).toBeGreaterThanOrEqual(8);
  });

  it('reuses a pre-existing perpendicular construction line in either draw order without duplicating it for acute A1', () => {
    for (const reversed of [false, true]) {
      const w = 3.5;
      const inset = w * Math.tan((30 * Math.PI) / 180);
      const doc = docFromPolygon([
        { x: 0, y: 0 },
        { x: 24, y: 0 },
        { x: 24 - inset, y: w },
        { x: inset, y: w },
      ]);
      // Add an explicit perpendicular construction line at vertex (inset, w) -> (inset, 0) in either draw order
      const topLeftPt = doc.points.find(
        (p) => Math.abs(p.x - inset) < 1e-4 && Math.abs(p.y - w) < 1e-4,
      )!;
      const bottomLine = doc.lines[0];
      doc.points.push({ id: 'pFoot', x: inset, y: 0 });
      doc.lines.push({
        id: 'user-perp',
        p1Id: reversed ? 'pFoot' : topLeftPt.id,
        p2Id: reversed ? topLeftPt.id : 'pFoot',
        construction: true,
      });
      doc.constraints.push(
        { id: 'c-perp', kind: 'perpendicular', entityIds: ['user-perp', bottomLine.id] },
        { id: 'c-pol', kind: 'point-on-line', entityIds: ['pFoot', bottomLine.id] },
      );

      const lineCountBefore = doc.lines.length;
      const hit = hitTestDrawingExportTarget(doc, 12, 1.75);
      expect(hit?.kind).toBe('polygon');
      const analysis = analyzeExportTarget(hit!, doc, '');
      expect(analysis.ok).toBe(true);
      if (!analysis.ok) return;

      const vA1 = analysis.createdVariables.find((v) => v.name === 'A1')!;
      expect(vA1).toBeDefined();
      expect(vA1.value).toBeLessThan(90);
      expect(vA1.value).toBeCloseTo(30, 2);
      // Should NOT have added a redundant reversed duplicate line
      expect(analysis.updatedDrawing!.lines.length).toBeLessThanOrEqual(
        lineCountBefore + 1,
      );
    }
  });

  it('exports side-elevation 36" x 1 1/2" board with 3/4" end & center T half-lap notches On Edge as 2x4 (plus bottom notch roll 180 and through-slot roll 90)', () => {
    // 36" x 1.5" side elevation:
    // - Left end half-lap notch on top edge: x in [0, 3.5], y in [0.75, 1.5] (depth 3/4")
    // - Center T half-lap notch on top edge: x in [16.25, 19.75], y in [0.75, 1.5] (depth 3/4")
    const sideDoc = docFromPolygon([
      { x: 0, y: 0 },
      { x: 36, y: 0 },
      { x: 36, y: 1.5 },
      { x: 19.75, y: 1.5 },
      { x: 19.75, y: 0.75 },
      { x: 16.25, y: 0.75 },
      { x: 16.25, y: 1.5 },
      { x: 3.5, y: 1.5 },
      { x: 3.5, y: 0.75 },
      { x: 0, y: 0.75 },
    ]);

    const hit = hitTestDrawingExportTarget(sideDoc, 10, 0.5);
    expect(hit?.kind).toBe('polygon');
    if (!hit || hit.kind !== 'polygon') return;

    // Flat default detects canExportOnEdge = true
    const flatAnalysis = analyzeExportTarget(hit, sideDoc, '', {
      thicknessFamily: '2x',
      orientation: 'flat',
    });
    expect(flatAnalysis.ok).toBe(true);
    if (!flatAnalysis.ok) return;
    expect(flatAnalysis.canExportOnEdge).toBe(true);
    expect(flatAnalysis.availableOnEdgeStocks).toEqual([
      '2x4',
      '2x6',
      '2x8',
      '2x10',
      '2x12',
    ]);

    // Export On Edge as 2x4 -> emits two full-width dados of depth 3/4"
    const onEdgeAnalysis = analyzeExportTarget(hit, sideDoc, '', {
      thicknessFamily: '2x',
      orientation: 'on-edge',
      onEdgeStockLabel: '2x4',
    });
    expect(onEdgeAnalysis.ok).toBe(true);
    if (!onEdgeAnalysis.ok) return;

    expect(onEdgeAnalysis.stockLabel).toBe('2x4');
    expect(onEdgeAnalysis.orientation).toBe('on-edge');
    expect(onEdgeAnalysis.canExportOnEdge).toBe(true);
    expect(onEdgeAnalysis.partLength).toBeCloseTo(36, 4);
    expect(onEdgeAnalysis.partWidth).toBeCloseTo(3.5, 4);
    expect(onEdgeAnalysis.partThickness).toBeCloseTo(1.5, 4);

    const dsl = onEdgeAnalysis.buildDsl('half_lap_rail');
    expect(dsl).toContain('stock 2x4');
    expect(dsl).toContain('dado 0" width 3 1/2" depth 3/4"');
    expect(dsl).toContain('dado 16 1/4" width 3 1/2" depth 3/4"');

    const extVars = new Map<string, ExternalVariable>(
      extractDrawingVariables(onEdgeAnalysis.updatedDrawing ?? sideDoc).map(
        (v) => [v.name, { value: v.value, unit: v.unit }],
      ),
    );
    const evalRes = evaluateCutScript(dsl, DEFAULT_KERF, { externalVars: extVars });
    expect(evalRes.diagnostics).toEqual([]);
    const part = evalRes.parts.get('half_lap_rail')!;
    expect(part).toBeDefined();
    const expectedVol = (36 * 1.5 - 3.5 * 0.75 - 3.5 * 0.75) * 3.5; // 170.625 in³
    expect(computePartVolume(part)).toBeCloseTo(expectedVol, 2);

    // Side elevation with top notch + bottom notch + interior through-slot -> emits roll 180 + dado and roll 90 + cutout
    const fullSideDoc = docFromPolygon([
      { x: 0, y: 0 },
      { x: 24, y: 0 },
      { x: 24, y: 0.75 },
      { x: 28, y: 0.75 },
      { x: 28, y: 0 },
      { x: 36, y: 0 },
      { x: 36, y: 1.5 },
      { x: 12, y: 1.5 },
      { x: 12, y: 0.75 },
      { x: 8, y: 0.75 },
      { x: 8, y: 1.5 },
      { x: 0, y: 1.5 },
    ]);
    // Interior through-slot x in [15, 19], y in [0.5, 1.0]
    addPolygonToDrawing(
      fullSideDoc,
      [
        { x: 15, y: 0.5 },
        { x: 19, y: 0.5 },
        { x: 19, y: 1.0 },
        { x: 15, y: 1.0 },
      ],
      'slot',
    );
    const fullHit = hitTestDrawingExportTarget(fullSideDoc, 4, 0.75);
    expect(fullHit?.kind).toBe('polygon');
    const fullEdge = analyzeExportTarget(fullHit!, fullSideDoc, '', {
      thicknessFamily: '2x',
      orientation: 'on-edge',
      onEdgeStockLabel: '2x6',
    });
    expect(fullEdge.ok).toBe(true);
    if (fullEdge.ok) {
      const fullDsl = fullEdge.buildDsl('beam_complex');
      expect(fullDsl).toContain('stock 2x6');
      expect(fullDsl).toContain('dado 8" width 4" depth 3/4"');
      expect(fullDsl).toContain('roll 180');
      expect(fullDsl).toContain('dado 24" width 4" depth 3/4"');
      expect(fullDsl).toMatch(/roll (90|-90)/);
      expect(fullDsl).toContain('cutout x 15" z 1/2" size 4" 1/2"');

      const ext = new Map<string, ExternalVariable>(
        extractDrawingVariables(fullEdge.updatedDrawing ?? fullSideDoc).map(
          (v) => [v.name, { value: v.value, unit: v.unit }],
        ),
      );
      const ev = evaluateCutScript(fullDsl, DEFAULT_KERF, { externalVars: ext });
      expect(ev.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const p = ev.parts.get('beam_complex')!;
      const expVol = (36 * 1.5 - 4 * 0.75 - 4 * 0.75 - 4 * 0.5) * 5.5;
      expect(computePartVolume(p)).toBeCloseTo(expVol, 2);
    }
  });

  it('exports plan-view 1x10 board with depth-tagged 3/8" dado strip & 3/8" back groove using 1x thickness (including variable-bound depth)', () => {
    // 36" x 9.25" (1x10) board split by:
    // - full-width 3/4" dado strip at x in [10, 10.75]
    // - full-length 3/8" back groove along top/back edge y in [8.875, 9.25]
    const doc = createEmptyDrawing();
    addPolygonToDrawing(
      doc,
      [
        { x: 0, y: 0 },
        { x: 36, y: 0 },
        { x: 36, y: 9.25 },
        { x: 0, y: 9.25 },
      ],
      'board',
    );
    // Vertical dado divider lines across full width
    doc.points.push(
      { id: 'd_b1', x: 10, y: 0 },
      { id: 'd_t1', x: 10, y: 9.25 },
      { id: 'd_b2', x: 10.75, y: 0 },
      { id: 'd_t2', x: 10.75, y: 9.25 },
      // Horizontal groove divider line across full length
      { id: 'g_l', x: 0, y: 8.875 },
      { id: 'g_r', x: 36, y: 8.875 },
    );
    doc.lines.push(
      { id: 'dado_l', p1Id: 'd_b1', p2Id: 'd_t1' },
      { id: 'dado_r', p1Id: 'd_b2', p2Id: 'd_t2' },
      { id: 'groove_line', p1Id: 'g_l', p2Id: 'g_r' },
    );

    // Tag the dado strip sub-faces and back groove sub-faces with depth = 3/8"
    const regions = extractPlanarRegions(doc);
    expect(regions).toHaveLength(6);
    doc.regionDepths = [];
    let rdIdx = 0;
    for (const r of regions) {
      const inDado = r.centroid.x > 10 && r.centroid.x < 10.75;
      const inGroove = r.centroid.y > 8.875;
      if (inDado || inGroove) {
        doc.regionDepths.push({
          id: `rd-${rdIdx++}`,
          edgeIds: r.edgeIds,
          depth: 0.375,
        });
      }
    }
    expect(doc.regionDepths).toHaveLength(4);

    // Click inside the left solid panel -> merges the whole 36" x 9.25" board with its dado & groove!
    const hit = hitTestDrawingExportTarget(doc, 4, 4);
    expect(hit?.kind).toBe('polygon');
    if (!hit || hit.kind !== 'polygon') return;

    const analysis = analyzeExportTarget(hit, doc, '', {
      thicknessFamily: '1x',
      orientation: 'flat',
    });
    expect(analysis.ok).toBe(true);
    if (!analysis.ok) return;

    expect(analysis.stockLabel).toBe('1x10');
    expect(analysis.partLength).toBeCloseTo(36, 4);
    expect(analysis.partWidth).toBeCloseTo(9.25, 4);
    expect(analysis.partThickness).toBeCloseTo(0.75, 4);
    expect(analysis.needsRip).toBe(false);

    const dsl = analysis.buildDsl('case_side');
    expect(dsl).toContain('stock 1x10');
    expect(dsl).toContain('dado 10" width 3/4" depth 3/8"');
    expect(dsl).toContain('groove 0" width 3/8" depth 3/8" from back');

    const extVars = new Map<string, ExternalVariable>(
      extractDrawingVariables(analysis.updatedDrawing ?? doc).map((v) => [
        v.name,
        { value: v.value, unit: v.unit },
      ]),
    );
    const evalRes = evaluateCutScript(dsl, DEFAULT_KERF, { externalVars: extVars });
    expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const part = evalRes.parts.get('case_side')!;
    expect(part).toBeDefined();
    // Exact 3D volume: 36*9.25*0.75 - (0.75*9.25 + 36*0.375 - 0.75*0.375)*0.375
    const unionPocketArea = 0.75 * 9.25 + 36 * 0.375 - 0.75 * 0.375;
    const expectedVol = 36 * 9.25 * 0.75 - unionPocketArea * 0.375;
    expect(computePartVolume(part)).toBeCloseTo(expectedVol, 2);

    // Also test binding a named Drawing length variable `dado_d` to the pocket depth
    doc.points.push({ id: 'v_a', x: 0, y: -4 }, { id: 'v_b', x: 0.375, y: -4 });
    doc.lines.push({ id: 'v_ln', p1Id: 'v_a', p2Id: 'v_b', construction: true });
    doc.constraints.push({
      id: 'cn_dado_d',
      kind: 'length',
      entityIds: ['v_ln'],
      value: 0.375,
      name: 'dado_d',
    });
    doc.regionDepths = doc.regionDepths.map((rd) => ({ ...rd, varName: 'dado_d' }));

    const varAnalysis = analyzeExportTarget(hit, doc, '', {
      thicknessFamily: '1x',
      orientation: 'flat',
    });
    expect(varAnalysis.ok).toBe(true);
    if (varAnalysis.ok) {
      const varDsl = varAnalysis.buildDsl('case_side_var');
      expect(varDsl).toContain('dado 10" width 3/4" depth dado_d');
      expect(varDsl).toContain('groove 0" width 3/8" depth dado_d from back');
      const extVars2 = new Map<string, ExternalVariable>(
        extractDrawingVariables(varAnalysis.updatedDrawing ?? doc).map((v) => [
          v.name,
          { value: v.value, unit: v.unit },
        ]),
      );
      const evalRes2 = evaluateCutScript(varDsl, DEFAULT_KERF, {
        externalVars: extVars2,
      });
      expect(evalRes2.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(computePartVolume(evalRes2.parts.get('case_side_var')!)).toBeCloseTo(
        expectedVol,
        2,
      );
    }
  });

  it('exports a 24" x 3.5" board with a 45° mitered right end and a 3/8" partial dado with exact clipped 3D volume match', () => {
    // 24" long-point x 3.5" wide 2x4 with 45° mitered right end (20.5, 3.5) -> (24, 0)
    // plus a full-width 3/4" dado strip at x in [8, 8.75] tagged depth = 3/8"
    const doc = createEmptyDrawing();
    addPolygonToDrawing(
      doc,
      [
        { x: 0, y: 0 },
        { x: 24, y: 0 },
        { x: 20.5, y: 3.5 },
        { x: 0, y: 3.5 },
      ],
      'miter_board',
    );
    doc.points.push(
      { id: 'md_b1', x: 8, y: 0 },
      { id: 'md_t1', x: 8, y: 3.5 },
      { id: 'md_b2', x: 8.75, y: 0 },
      { id: 'md_t2', x: 8.75, y: 3.5 },
    );
    doc.lines.push(
      { id: 'md_l', p1Id: 'md_b1', p2Id: 'md_t1' },
      { id: 'md_r', p1Id: 'md_b2', p2Id: 'md_t2' },
    );

    const regions = extractPlanarRegions(doc);
    expect(regions).toHaveLength(3);
    const dadoRegion = regions.find(
      (r) => r.centroid.x > 8 && r.centroid.x < 8.75,
    )!;
    expect(dadoRegion).toBeDefined();
    doc.regionDepths = [
      { id: 'rd-miter-dado', edgeIds: dadoRegion.edgeIds, depth: 0.375 },
    ];

    const hit = hitTestDrawingExportTarget(doc, 4, 1.75);
    expect(hit?.kind).toBe('polygon');
    const analysis = analyzeExportTarget(hit!, doc);
    expect(analysis.ok).toBe(true);
    if (!analysis.ok) return;

    expect(analysis.stockLabel).toBe('2x4');
    expect(analysis.partLength).toBeCloseTo(24, 3);
    expect(analysis.partWidth).toBeCloseTo(3.5, 3);
    expect(analysis.maxMiterDeg).toBeCloseTo(45, 2);

    const dsl = analysis.buildDsl('miter_dado_rail');
    expect(dsl).toContain('stock 2x4');
    expect(dsl).toMatch(/crosscut .+ miter /);
    expect(dsl).toContain('dado 8" width 3/4" depth 3/8"');

    const extVars = new Map<string, ExternalVariable>(
      extractDrawingVariables(analysis.updatedDrawing ?? doc).map((v) => [
        v.name,
        { value: v.value, unit: v.unit },
      ]),
    );
    const evalRes = evaluateCutScript(dsl, DEFAULT_KERF, { externalVars: extVars });
    expect(evalRes.diagnostics).toEqual([]);
    const part = evalRes.parts.get('miter_dado_rail')!;
    expect(part).toBeDefined();
    // Exact 3D volume: trapezoid area (24 + 20.5)/2 * 3.5 * 1.5 - dado (0.75 * 3.5 * 0.375)
    const expectedVol = ((24 + 20.5) / 2) * 3.5 * 1.5 - 0.75 * 3.5 * 0.375;
    expect(computePartVolume(part)).toBeCloseTo(expectedVol, 2);
  });

  it('rejects a non-orthogonal angled concave notch with a clear concave error', () => {
    // 18" x 5.5" board with an angled 45° V-notch cut into the top edge
    const vNotchDoc = docFromPolygon([
      { x: 0, y: 0 },
      { x: 18, y: 0 },
      { x: 18, y: 5.5 },
      { x: 11, y: 5.5 },
      { x: 9, y: 3.5 },
      { x: 7, y: 5.5 },
      { x: 0, y: 5.5 },
    ]);

    const hit = hitTestDrawingExportTarget(vNotchDoc, 3, 2);
    expect(hit?.kind).toBe('polygon');
    const res = analyzeExportTarget(hit!, vNotchDoc);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reasons.join(' ').toLowerCase()).toContain('concave');
    }
  });

  it('exports a wide 30" x 20" panel (with dado pocket and orthogonal corner notch) as 3/4" and 1/2" plywood', () => {
    // 30" x 20" panel with a 4" x 4" corner notch at top-right (x in [26, 30], y in [16, 20])
    // and a full-width 3/4" dado strip at x in [12, 12.75] tagged depth = 1/4"
    const doc = createEmptyDrawing();
    addPolygonToDrawing(
      doc,
      [
        { x: 0, y: 0 },
        { x: 30, y: 0 },
        { x: 30, y: 16 },
        { x: 26, y: 16 },
        { x: 26, y: 20 },
        { x: 0, y: 20 },
      ],
      'ply_panel',
    );
    doc.points.push(
      { id: 'pd_b1', x: 12, y: 0 },
      { id: 'pd_t1', x: 12, y: 20 },
      { id: 'pd_b2', x: 12.75, y: 0 },
      { id: 'pd_t2', x: 12.75, y: 20 },
    );
    doc.lines.push(
      { id: 'pd_l', p1Id: 'pd_b1', p2Id: 'pd_t1' },
      { id: 'pd_r', p1Id: 'pd_b2', p2Id: 'pd_t2' },
    );

    const regions = extractPlanarRegions(doc);
    const dadoRegion = regions.find(
      (r) => r.centroid.x > 12 && r.centroid.x < 12.75,
    )!;
    expect(dadoRegion).toBeDefined();
    doc.regionDepths = [
      { id: 'rd-ply-dado', edgeIds: dadoRegion.edgeIds, depth: 0.25 },
    ];

    const hit = hitTestDrawingExportTarget(doc, 4, 10);
    expect(hit?.kind).toBe('polygon');

    // Rejected as 2x lumber (> 11.25" wide)
    const lumberRes = analyzeExportTarget(hit!, doc, '', { thicknessFamily: '2x' });
    expect(lumberRes.ok).toBe(false);

    // Succeeds as 3/4" plywood!
    const plyRes = analyzeExportTarget(hit!, doc, '', { thicknessFamily: 'plywood' });
    expect(plyRes.ok).toBe(true);
    if (!plyRes.ok) return;

    expect(plyRes.thicknessFamily).toBe('plywood');
    expect(plyRes.stockLabel).toBe('plywood 3/4"');
    expect(plyRes.partLength).toBeCloseTo(30, 4);
    expect(plyRes.partWidth).toBeCloseTo(20, 4);
    expect(plyRes.partThickness).toBeCloseTo(0.75, 4);
    expect(plyRes.needsRip).toBe(true);
    expect(plyRes.canExportOnEdge).toBe(false);

    const dsl = plyRes.buildDsl('cabinet_side');
    expect(dsl).toContain('stock plywood 3/4"');
    expect(dsl).toContain('rip ');
    expect(dsl).toContain('crosscut ');
    expect(dsl).toContain('dado ');
    expect(dsl).toContain('cutout ');

    const extVars = new Map<string, ExternalVariable>(
      extractDrawingVariables(plyRes.updatedDrawing ?? doc).map((v) => [
        v.name,
        { value: v.value, unit: v.unit },
      ]),
    );
    const evalRes = evaluateCutScript(dsl, DEFAULT_KERF, { externalVars: extVars });
    expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const part = evalRes.parts.get('cabinet_side')!;
    expect(part).toBeDefined();
    expect(part.stockProfile.material).toBe('plywood');
    expect(part.dimensions.thickness).toBeCloseTo(0.75, 4);
    const expectedVol = (30 * 20 - 4 * 4) * 0.75 - 0.75 * 20 * 0.25;
    expect(computePartVolume(part)).toBeCloseTo(expectedVol, 2);

    // Also supports explicit plywoodThickness = 0.5 (1/2")
    const halfInchRes = analyzeExportTarget(hit!, doc, '', {
      thicknessFamily: 'plywood',
      plywoodThickness: 0.5,
    });
    expect(halfInchRes.ok).toBe(true);
    if (halfInchRes.ok) {
      expect(halfInchRes.stockLabel).toBe('plywood 1/2"');
      expect(halfInchRes.partThickness).toBeCloseTo(0.5, 4);
      expect(halfInchRes.buildDsl('half_panel')).toContain('stock plywood 1/2"');
    }

    // Rejects panel exceeding 48" sheet width
    const tooWideDoc = docFromPolygon([
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 60, y: 50 },
      { x: 0, y: 50 },
    ]);
    const wideHit = hitTestDrawingExportTarget(tooWideDoc, 10, 10);
    const wideRes = analyzeExportTarget(wideHit!, tooWideDoc, '', {
      thicknessFamily: 'plywood',
    });
    expect(wideRes.ok).toBe(false);
    if (!wideRes.ok) {
      expect(wideRes.errorTitle).toContain('Plywood Sheet Width');
    }
  });
});
