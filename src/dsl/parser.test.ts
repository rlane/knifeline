import { describe, expect, it } from 'vitest';
import { parseCutScript } from './parser.ts';
import {
  computeCutPlaneBasis,
  computeStockLayoutOffsets,
  evaluateCutScript,
  SAWHORSE_DSL,
} from './evaluator.ts';
import type { ConvexPart, Vec3 } from '../types.ts';
import {
  computeBoundingBox,
  computePartVolume,
  vecAdd,
  vecDistSq,
  vecDot,
  vecLength,
  vecScale,
  vecSub,
} from '../geometry/halfSpace.ts';

describe('Cut DSL parser & static checks', () => {
  it('supports explicit @ active-piece handoff in both output positions (-> leg, @ and -> @, x)', () => {
    const script = `
      stock 2x4 8'
      crosscut 32" -> leg, @
      crosscut 20" -> @, tail
      trim left 1/4"
      crosscut 10" -> short_piece, _
    `;
    const parsed = parseCutScript(script);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.statements).toHaveLength(5);

    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);
    expect(Array.from(res.parts.keys())).toEqual(['leg', 'tail', 'short_piece']);
    expect(res.parts.get('leg')!.dimensions.length).toBeCloseTo(32, 6);
    expect(res.parts.get('short_piece')!.dimensions.length).toBeCloseTo(10, 6);
    // Remaining length after 32" + 0.125" = 63.875", minus 20" - 0.125" = 43.75" for tail
    expect(res.parts.get('tail')!.dimensions.length).toBeCloseTo(96 - 32 - 0.125 - 20 - 0.125, 6);
  });

  it('flags static error when binding @ to both outputs (-> @, @)', () => {
    const script = `
      stock 2x4 8'
      crosscut 32" -> @, @
    `;
    const parsed = parseCutScript(script);
    expect(parsed.diagnostics).toHaveLength(1);
    expect(parsed.diagnostics[0].lineNumber).toBe(3);
    expect(parsed.diagnostics[0].severity).toBe('error');
    expect(parsed.diagnostics[0].message).toMatch(/@/);
  });

  it('flags static error when calling trim, crosscut, or rip with no active piece', () => {
    const noStock = `crosscut 12" -> a, _`;
    const res1 = parseCutScript(noStock);
    expect(res1.diagnostics).toHaveLength(1);
    expect(res1.diagnostics[0].lineNumber).toBe(1);
    expect(res1.diagnostics[0].message).toMatch(/active piece/i);

    const afterClear = `
stock 2x4 8'
crosscut 14" -> brace, _
trim left 1/4"
crosscut 12" -> bad1, _
rip 1 1/2" -> bad2, _
`;
    const res2 = parseCutScript(afterClear);
    expect(res2.diagnostics).toHaveLength(3);
    expect(res2.diagnostics.map((d) => d.lineNumber)).toEqual([4, 5, 6]);
    for (const d of res2.diagnostics) {
      expect(d.message).toMatch(/active piece/i);
    }
  });

  it('preserves active piece across in-place trim commands (both anonymous and named)', () => {
    const script = `
      stock 2x4 8'
      trim left 1/4"
      trim right 1/4"
      crosscut 30" -> rail, _
      select rail
      trim left 1"
      trim right 1"
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);
    expect(Array.from(res.parts.keys())).toEqual(['rail']);
    expect(res.parts.get('rail')!.dimensions.length).toBeCloseTo(28, 6);
  });

  it('allows reusing _ and _prefix discard names without duplicate-name errors and excludes them from parts', () => {
    const script = `
      stock 2x4 8'
      crosscut 20" -> a, @
      crosscut 20" -> _offcut, @
      crosscut 20" -> b, _
      stock 1x6 4'
      crosscut 10" -> c, _
      select c
      crosscut 4" -> d, _offcut
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);
    expect(Array.from(res.parts.keys()).sort()).toEqual(['a', 'b', 'd']);
    // Preview includes discarded pieces
    expect(res.previewParts.filter((p) => p.discarded).length).toBeGreaterThanOrEqual(4);
  });

  it('rejects duplicate surviving non-_ part names and unknown select targets', () => {
    const dupScript = `
stock 2x4 8'
crosscut 20" -> leg, @
crosscut 20" -> leg, _
`;
    const dupRes = parseCutScript(dupScript);
    expect(dupRes.diagnostics).toHaveLength(1);
    expect(dupRes.diagnostics[0].lineNumber).toBe(4);
    expect(dupRes.diagnostics[0].message).toMatch(/duplicate/i);

    const sameLineDup = `
stock 2x4 8'
crosscut 20" -> leg, leg
`;
    expect(parseCutScript(sameLineDup).diagnostics).toHaveLength(1);

    const unknownSelect = `
stock 2x4 8'
select ghost
`;
    const unkRes = parseCutScript(unknownSelect);
    expect(unkRes.diagnostics).toHaveLength(1);
    expect(unkRes.diagnostics[0].lineNumber).toBe(3);
    expect(unkRes.diagnostics[0].message).toMatch(/unknown/i);
  });

  it('flags runtime bounds errors with exact line numbers while preserving earlier valid parts', () => {
    const script = `
stock 2x4 4'
crosscut 30" -> first_ok, @
crosscut 40" -> too_long, _
`;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toHaveLength(1);
    expect(res.diagnostics[0].lineNumber).toBe(4);
    expect(res.diagnostics[0].message).toMatch(/exceeds remaining length/i);
    // Earlier valid part is still emitted!
    expect(res.parts.has('first_ok')).toBe(true);
    expect(res.parts.get('first_ok')!.dimensions.length).toBeCloseTo(30, 6);
  });
});

describe('Sawhorse worked example (Section 3.4)', () => {
  it('produces exact 4 kept parts (leg, top_beam, brace, gusset) with exact dimensions & centered origins', () => {
    const res = evaluateCutScript(SAWHORSE_DSL, 0.125);
    expect(res.diagnostics).toEqual([]);

    const partNames = Array.from(res.parts.keys()).sort();
    expect(partNames).toEqual(['brace', 'gusset', 'leg', 'top_beam']);

    const leg = res.parts.get('leg')!;
    expect(leg.stockProfile.label).toBe('2x4');
    expect(leg.dimensions.length).toBeCloseTo(32.0, 6);
    expect(leg.dimensions.thickness).toBeCloseTo(1.5, 6);
    expect(leg.dimensions.width).toBeCloseTo(3.5, 6);
    expect(leg.stockIndex).toBe(0);
    // Leg should have parallel 15 deg miter cuts on both ends
    const legCutFaces = leg.faces.filter((f) => f.origin === 'cut');
    expect(legCutFaces).toHaveLength(2);
    expect(vecDot(legCutFaces[0].normal, legCutFaces[1].normal)).toBeCloseTo(-1, 6);

    const topBeam = res.parts.get('top_beam')!;
    expect(topBeam.stockProfile.label).toBe('2x4');
    expect(topBeam.dimensions.length).toBeCloseTo(36.0, 6);
    expect(topBeam.dimensions.thickness).toBeCloseTo(1.5, 6);
    expect(topBeam.dimensions.width).toBeCloseTo(3.5, 6);
    expect(topBeam.stockIndex).toBe(0);

    const brace = res.parts.get('brace')!;
    expect(brace.stockProfile.label).toBe('2x4');
    expect(brace.dimensions.length).toBeCloseTo(14.0, 6);
    expect(brace.dimensions.thickness).toBeCloseTo(1.5, 6);
    expect(brace.dimensions.width).toBeCloseTo(3.5, 6);
    expect(brace.stockIndex).toBe(0);

    const gusset = res.parts.get('gusset')!;
    expect(gusset.stockProfile.label).toBe('1x6');
    expect(gusset.dimensions.length).toBeCloseTo(10.0, 6);
    expect(gusset.dimensions.thickness).toBeCloseTo(0.75, 6);
    // 10" base symmetric 45-45-90 triangle has altitude 5.0" on a 5.5" wide 1x6
    expect(gusset.dimensions.width).toBeCloseTo(5.0, 6);
    expect(gusset.stockIndex).toBe(1);

    // Every emitted part must be centered around (0, 0, 0)
    for (const part of res.parts.values()) {
      const bbox = computeBoundingBox(part.faces);
      expect(bbox.center.x).toBeCloseTo(0, 8);
      expect(bbox.center.y).toBeCloseTo(0, 8);
      expect(bbox.center.z).toBeCloseTo(0, 8);
    }

    // Multi-stock layout separates board 0 (2x4) and board 1 (1x6) along +Z
    const stockZOffsets = computeStockLayoutOffsets(res.previewParts, 10);
    expect(stockZOffsets.get(0)).toBe(0);
    expect(stockZOffsets.get(1)).toBeCloseTo(3.5 + 10, 6);

    // Cut planes exist for every trim/crosscut instruction with 1-based line numbers
    expect(res.cutPlanes.length).toBe(7);
    for (const cp of res.cutPlanes) {
      expect(cp.lineNumber).toBeGreaterThanOrEqual(3);
      expect(vecDot(cp.normal, cp.center)).toBeCloseTo(cp.distance, 6);
    }
  });

  it('produces collision-free cumulative explodeOffsets on mixed crosscut + rip split trees', () => {
    const script = `
      stock 2x4 8'
      crosscut 24" -> p1, @
      crosscut 24" -> p2, @
      crosscut 24" -> p3, _
      select p2
      rip 1 1/2" from front -> p2_front, p2_back
    `;
    const res = evaluateCutScript(script, { kerf: 0.125, explodeGap: 2.0 });
    expect(res.diagnostics).toEqual([]);

    const p1 = res.parts.get('p1')!;
    const p2f = res.parts.get('p2_front')!;
    const p2b = res.parts.get('p2_back')!;
    const p3 = res.parts.get('p3')!;

    // X explode offsets increase monotonically along the board by exact gap 2.0"
    expect(p2f.previewTransform.explodeOffset.x - p1.previewTransform.explodeOffset.x).toBeCloseTo(2.0, 6);
    expect(p3.previewTransform.explodeOffset.x - p2f.previewTransform.explodeOffset.x).toBeCloseTo(2.0, 6);
    expect(p2f.previewTransform.explodeOffset.x).toBeCloseTo(p2b.previewTransform.explodeOffset.x, 6);

    // Rip split separates p2_front (+Z) and p2_back (-Z) by exact gap 2.0"
    expect(p2f.previewTransform.explodeOffset.z - p2b.previewTransform.explodeOffset.z).toBeCloseTo(2.0, 6);

    // Verify p2_front + p2_back widths match 1.5" and 3.5 - 1.5 - 0.125 = 1.875"
    expect(p2f.dimensions.width).toBeCloseTo(1.5, 6);
    expect(p2b.dimensions.width).toBeCloseTo(1.875, 6);

    // Verify exploded stock centers stay ordered
    const diff = vecSub(
      {
        x: p2f.previewTransform.stockCenter.x + p2f.previewTransform.explodeOffset.x,
        y: p2f.previewTransform.stockCenter.y + p2f.previewTransform.explodeOffset.y,
        z: p2f.previewTransform.stockCenter.z + p2f.previewTransform.explodeOffset.z,
      },
      {
        x: p2b.previewTransform.stockCenter.x + p2b.previewTransform.explodeOffset.x,
        y: p2b.previewTransform.stockCenter.y + p2b.previewTransform.explodeOffset.y,
        z: p2b.previewTransform.stockCenter.z + p2b.previewTransform.explodeOffset.z,
      },
    );
    expect(diff.z).toBeGreaterThan(2.0);
  });

  it('handles crosscut from right, rip from back, trim right, custom TxW stock, and compound angles', () => {
    const script = `
      stock 1.25"x4.5" 8' 4 1/2"
      trim right 1/2"
      crosscut 24" from right miter 22.5° bevel 15deg -> compound_leg, @
      rip 2" from back bevel 30 -> back_strip, _
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);
    expect(Array.from(res.parts.keys()).sort()).toEqual(['back_strip', 'compound_leg']);

    const leg = res.parts.get('compound_leg')!;
    expect(leg.stockProfile.isNominal).toBe(false);
    expect(leg.dimensions.length).toBeCloseTo(24.0, 6);
    expect(leg.dimensions.thickness).toBeCloseTo(1.25, 6);
    expect(leg.dimensions.width).toBeCloseTo(4.5, 6);

    const strip = res.parts.get('back_strip')!;
    expect(strip.dimensions.width).toBeCloseTo(2.0, 6);
    expect(strip.dimensions.thickness).toBeCloseTo(1.25, 6);
  });

  it('evaluates the full Sawhorse DSL well under 5 ms', () => {
    // Warm up JIT
    evaluateCutScript(SAWHORSE_DSL, 0.125);

    const iterations = 20;
    const start = performance.now();
    for (let i = 0; i < iterations; i++) {
      evaluateCutScript(SAWHORSE_DSL, 0.125);
    }
    const avgMs = (performance.now() - start) / iterations;
    expect(avgMs).toBeLessThan(5);
  });
});

function computeEulerCharacteristic(part: ConvexPart, tol = 1e-4): {
  V: number;
  E: number;
  F: number;
  euler: number;
} {
  const uniqueVerts: Vec3[] = [];
  const getVertIndex = (p: Vec3): number => {
    const tolSq = tol * tol;
    for (let i = 0; i < uniqueVerts.length; i++) {
      if (vecDistSq(uniqueVerts[i], p) <= tolSq) return i;
    }
    uniqueVerts.push(p);
    return uniqueVerts.length - 1;
  };
  const undirectedEdges = new Set<string>();
  for (const face of part.faces) {
    const indices = face.vertices.map(getVertIndex);
    for (let i = 0; i < indices.length; i++) {
      const a = indices[i];
      const b = indices[(i + 1) % indices.length];
      undirectedEdges.add(`${Math.min(a, b)}-${Math.max(a, b)}`);
    }
  }
  const V = uniqueVerts.length;
  const E = undirectedEdges.size;
  const F = part.faces.length;
  return { V, E, F, euler: V - E + F };
}

describe('Negative trim distances (corner chamfers & partial end bevels)', () => {
  it('clips an exact 1" x 1" 45° dog-ear corner chamfer on trim left -2.5" miter 45 (2x4)', () => {
    const script = `
      stock 2x4 24" as board
      trim left -2.5" miter 45
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);

    const board = res.parts.get('board')!;
    const volOrig = 24 * 1.5 * 3.5;
    const expectedVol = volOrig - 0.5 * 1 * 1 * 1.5;

    // Watertight topology: Euler V - E + F = 2 (10 verts, 15 edges, 7 faces)
    const topo = computeEulerCharacteristic(board);
    expect(topo.euler).toBe(2);
    expect(topo.F).toBe(7);

    // Exact volume & preserved overall length
    expect(computePartVolume(board)).toBeCloseTo(expectedVol, 6);
    expect(board.dimensions.length).toBeCloseTo(24.0, 6);
    expect(board.dimensions.width).toBeCloseTo(3.5, 6);
    expect(board.dimensions.thickness).toBeCloseTo(1.5, 6);

    // Both the remaining square left end face (-1, 0, 0) and the 45° cut face exist
    const squareLeftEnd = board.faces.find(
      (f) => f.origin === 'stock' && f.normal.x < -0.99,
    );
    const miterCutFace = board.faces.find(
      (f) => f.origin === 'cut' && f.cutMeta?.kind === 'trim' && f.cutMeta.miterDeg === 45,
    );
    expect(squareLeftEnd).toBeDefined();
    expect(miterCutFace).toBeDefined();
    expect(miterCutFace!.normal.x).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(miterCutFace!.normal.z).toBeCloseTo(Math.SQRT1_2, 6);

    // Cursor-synced cutPlane sits cleanly midway between kept & waste chamfer faces (kerf centerline)
    expect(res.cutPlanes).toHaveLength(1);
    const cp = res.cutPlanes[0];
    const halfKerfDiag = 0.5 * 0.125 * Math.SQRT1_2;
    expect(cp.center.x).toBeCloseTo(0.5 - halfKerfDiag, 5);
    expect(cp.center.y).toBeCloseTo(0.75, 5);
    expect(cp.center.z).toBeCloseTo(3.0 + halfKerfDiag, 5);
    expect(vecDot(cp.normal, cp.center)).toBeCloseTo(cp.distance, 6);
  });

  it('clips an exact 0.5" partial end bevel on trim left -1" bevel 45 (2x4)', () => {
    const script = `
      stock 2x4 24" as board
      trim left -1" bevel 45
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);

    const board = res.parts.get('board')!;
    const volOrig = 24 * 1.5 * 3.5;
    const expectedVol = volOrig - 0.5 * 0.5 * 0.5 * 3.5;

    expect(computeEulerCharacteristic(board).euler).toBe(2);
    expect(computePartVolume(board)).toBeCloseTo(expectedVol, 6);
    expect(board.dimensions.length).toBeCloseTo(24.0, 6);
    expect(
      board.faces.some(
        (f) => f.origin === 'cut' && f.cutMeta?.kind === 'trim' && f.cutMeta.bevelDeg === 45,
      ),
    ).toBe(true);
    expect(
      board.faces.some((f) => f.origin === 'stock' && f.normal.x < -0.99),
    ).toBe(true);
  });

  it('clips a symmetric 1" x 1" corner chamfer on trim right -2.5" miter 45 (2x4)', () => {
    const script = `
      stock 2x4 24" as board
      trim right -2.5" miter 45
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);

    const board = res.parts.get('board')!;
    const volOrig = 24 * 1.5 * 3.5;
    const expectedVol = volOrig - 0.5 * 1 * 1 * 1.5;

    expect(computeEulerCharacteristic(board).euler).toBe(2);
    expect(computePartVolume(board)).toBeCloseTo(expectedVol, 6);
    expect(board.dimensions.length).toBeCloseTo(24.0, 6);
    expect(
      board.faces.some((f) => f.origin === 'stock' && f.normal.x > 0.99),
    ).toBe(true);
    expect(
      board.faces.some(
        (f) =>
          f.origin === 'cut' &&
          f.cutMeta?.kind === 'trim' &&
          f.cutMeta.miterDeg === 45 &&
          f.normal.x > 0.5,
      ),
    ).toBe(true);

    // Cut plane centered on right-end chamfer kerf centerline midway between kept & waste faces
    expect(res.cutPlanes).toHaveLength(1);
    const cp = res.cutPlanes[0];
    const halfKerfDiag = 0.5 * 0.125 * Math.SQRT1_2;
    expect(cp.center.x).toBeCloseTo(23.5 + halfKerfDiag, 5);
    expect(cp.center.y).toBeCloseTo(0.75, 5);
    expect(cp.center.z).toBeCloseTo(0.5 - halfKerfDiag, 5);
    expect(vecDot(cp.normal, cp.center)).toBeCloseTo(cp.distance, 6);
  });

  it('emits a warning and leaves the piece unchanged when a negative trim completely misses', () => {
    const script = `
      stock 2x4 24" as board
      trim left -5" miter 45
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toHaveLength(1);
    expect(res.diagnostics[0].lineNumber).toBe(3);
    expect(res.diagnostics[0].severity).toBe('warning');
    expect(res.diagnostics[0].message).toMatch(/misses the piece/i);

    const board = res.parts.get('board')!;
    expect(board.faces).toHaveLength(6);
    expect(computePartVolume(board)).toBeCloseTo(24 * 1.5 * 3.5, 6);
    expect(board.dimensions.length).toBeCloseTo(24.0, 6);
  });

  it('rejects negative trim with 0° angles and still rejects <= 0 on stock, crosscut, and rip', () => {
    const resZeroAngle = parseCutScript(`
      stock 2x4 24" as board
      trim left -1"
    `);
    expect(resZeroAngle.diagnostics).toHaveLength(1);
    expect(resZeroAngle.diagnostics[0].lineNumber).toBe(3);
    expect(resZeroAngle.diagnostics[0].severity).toBe('error');
    expect(resZeroAngle.diagnostics[0].message).toMatch(/non-zero miter or bevel/i);

    const resNonPos = parseCutScript(`
      stock 2x4 0"
      stock 2x4 24"
      crosscut -2" -> a, @
      rip 0" -> b, _
    `);
    expect(resNonPos.diagnostics.map((d) => d.lineNumber)).toEqual([2, 4, 5]);
  });
});

describe('Named active-piece shortcut (@name)', () => {
  it('crosscut -> @gusset, _ + trim yields identical gusset geometry to -> gusset, _ + select gusset + trim', () => {
    const shortcutScript = `
      stock 1x6 4'
      crosscut 10" miter 45 -> @gusset, _
      trim left 0" miter -45
    `;
    const explicitScript = `
      stock 1x6 4'
      crosscut 10" miter 45 -> gusset, _
      select gusset
      trim left 0" miter -45
    `;

    const shortcutRes = evaluateCutScript(shortcutScript, 0.125);
    const explicitRes = evaluateCutScript(explicitScript, 0.125);

    expect(shortcutRes.diagnostics).toEqual([]);
    expect(explicitRes.diagnostics).toEqual([]);
    expect(Array.from(shortcutRes.parts.keys())).toEqual(['gusset']);
    expect(Array.from(explicitRes.parts.keys())).toEqual(['gusset']);

    const gShort = shortcutRes.parts.get('gusset')!;
    const gExp = explicitRes.parts.get('gusset')!;

    expect(gShort.dimensions.length).toBeCloseTo(gExp.dimensions.length, 8);
    expect(gShort.dimensions.width).toBeCloseTo(gExp.dimensions.width, 8);
    expect(gShort.dimensions.thickness).toBeCloseTo(gExp.dimensions.thickness, 8);
    expect(computePartVolume(gShort)).toBeCloseTo(computePartVolume(gExp), 8);
    expect(gShort.faces).toHaveLength(gExp.faces.length);

    for (let i = 0; i < gShort.faces.length; i++) {
      const fA = gShort.faces[i];
      const fB = gExp.faces[i];
      expect(fA.origin).toBe(fB.origin);
      expect(fA.normal.x).toBeCloseTo(fB.normal.x, 8);
      expect(fA.normal.y).toBeCloseTo(fB.normal.y, 8);
      expect(fA.normal.z).toBeCloseTo(fB.normal.z, 8);
      expect(fA.centroid.x).toBeCloseTo(fB.centroid.x, 8);
      expect(fA.centroid.y).toBeCloseTo(fB.centroid.y, 8);
      expect(fA.centroid.z).toBeCloseTo(fB.centroid.z, 8);
      expect(fA.vertices).toHaveLength(fB.vertices.length);
      for (let v = 0; v < fA.vertices.length; v++) {
        expect(fA.vertices[v].x).toBeCloseTo(fB.vertices[v].x, 8);
        expect(fA.vertices[v].y).toBeCloseTo(fB.vertices[v].y, 8);
        expect(fA.vertices[v].z).toBeCloseTo(fB.vertices[v].z, 8);
      }
    }

    expect(gShort.previewTransform.stockCenter.x).toBeCloseTo(gExp.previewTransform.stockCenter.x, 8);
    expect(gShort.previewTransform.stockCenter.y).toBeCloseTo(gExp.previewTransform.stockCenter.y, 8);
    expect(gShort.previewTransform.stockCenter.z).toBeCloseTo(gExp.previewTransform.stockCenter.z, 8);
    expect(gShort.previewTransform.explodeOffset.x).toBeCloseTo(gExp.previewTransform.explodeOffset.x, 8);
    expect(gShort.previewTransform.explodeOffset.y).toBeCloseTo(gExp.previewTransform.explodeOffset.y, 8);
    expect(gShort.previewTransform.explodeOffset.z).toBeCloseTo(gExp.previewTransform.explodeOffset.z, 8);
  });

  it('supports @name in <outB> and consumes it cleanly on a subsequent split', () => {
    const script = `
      stock 2x4 8'
      crosscut 32" -> leg, @rest
      crosscut 14" -> brace, _
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);
    expect(Array.from(res.parts.keys())).toEqual(['leg', 'brace']);
    expect(res.parts.has('rest')).toBe(false);
    expect(res.parts.get('leg')!.dimensions.length).toBeCloseTo(32, 6);
    expect(res.parts.get('brace')!.dimensions.length).toBeCloseTo(14, 6);

    // Trying to select the consumed `rest` piece afterward is flagged statically
    const afterConsumed = parseCutScript(`
      stock 2x4 8'
      crosscut 32" -> leg, @rest
      crosscut 14" -> brace, _
      select rest
    `);
    expect(afterConsumed.diagnostics).toHaveLength(1);
    expect(afterConsumed.diagnostics[0].lineNumber).toBe(5);
    expect(afterConsumed.diagnostics[0].message).toMatch(/already consumed/i);
  });

  it('supports rip -> @strip, _ + in-place trim and subsequent select', () => {
    const script = `
      stock 2x4 4'
      rip 1.5" -> @strip, _
      trim left 1/4"
      stock 1x4 2'
      crosscut 10" -> cleat, _
      select strip
      trim right 3/4"
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);
    expect(Array.from(res.parts.keys()).sort()).toEqual(['cleat', 'strip']);

    const strip = res.parts.get('strip')!;
    expect(strip.dimensions.width).toBeCloseTo(1.5, 6);
    expect(strip.dimensions.thickness).toBeCloseTo(1.5, 6);
    // 48" - 0.25" - 0.75" = 47"
    expect(strip.dimensions.length).toBeCloseTo(47.0, 6);
  });

  it('supports @_temp as a discarded named active piece excluded from kept parts', () => {
    const survivingScript = `
      stock 2x4 4'
      crosscut 20" -> @_temp, keeper
      trim left 1"
    `;
    const res = evaluateCutScript(survivingScript, 0.125);
    expect(res.diagnostics).toEqual([]);
    expect(Array.from(res.parts.keys())).toEqual(['keeper']);
    expect(res.parts.has('_temp')).toBe(false);

    // Still present in previewParts as a discarded piece with trimmed 19" length
    const tempPreview = res.previewParts.find((p) => p.id.startsWith('_temp#L'));
    expect(tempPreview).toBeDefined();
    expect(tempPreview!.discarded).toBe(true);
    expect(tempPreview!.dimensions.length).toBeCloseTo(19, 6);

    // Also works when consumed by a subsequent split
    const consumedScript = `
      stock 2x4 4'
      crosscut 24" -> @_temp, _
      crosscut 10" -> piece_a, _
    `;
    const res2 = evaluateCutScript(consumedScript, 0.125);
    expect(res2.diagnostics).toEqual([]);
    expect(Array.from(res2.parts.keys())).toEqual(['piece_a']);
    expect(res2.parts.get('piece_a')!.dimensions.length).toBeCloseTo(10, 6);
  });

  it('rejects double active outputs, duplicate names with @name, @_, and invalid @ identifiers', () => {
    const doubleActiveCases = [
      `stock 2x4 8'\ncrosscut 20" -> @a, @b`,
      `stock 2x4 8'\ncrosscut 20" -> @a, @`,
      `stock 2x4 8'\ncrosscut 20" -> @, @b`,
      `stock 2x4 8'\ncrosscut 20" -> @, @`,
      `stock 2x4 8'\nrip 1.5" -> @a, @b`,
    ];
    for (const script of doubleActiveCases) {
      const parsed = parseCutScript(script);
      expect(parsed.diagnostics).toHaveLength(1);
      expect(parsed.diagnostics[0].lineNumber).toBe(2);
      expect(parsed.diagnostics[0].severity).toBe('error');
      expect(parsed.diagnostics[0].message).toMatch(/both outputs/i);
    }

    // Same-line duplicates: -> @a, a and -> a, @a
    for (const rhs of ['@a, a', 'a, @a']) {
      const parsed = parseCutScript(`stock 2x4 8'\ncrosscut 20" -> ${rhs}`);
      expect(parsed.diagnostics).toHaveLength(1);
      expect(parsed.diagnostics[0].lineNumber).toBe(2);
      expect(parsed.diagnostics[0].message).toMatch(/duplicate/i);
    }

    // Cross-line duplicate involving @name
    const crossLineDup1 = parseCutScript(`
      stock 2x4 8'
      crosscut 20" -> @leg, _
      stock 2x4 8'
      crosscut 20" -> leg, _
    `);
    expect(crossLineDup1.diagnostics).toHaveLength(1);
    expect(crossLineDup1.diagnostics[0].lineNumber).toBe(5);
    expect(crossLineDup1.diagnostics[0].message).toMatch(/duplicate/i);

    const crossLineDup2 = parseCutScript(`
      stock 2x4 8'
      crosscut 20" -> leg, @
      crosscut 20" -> @leg, _
    `);
    expect(crossLineDup2.diagnostics).toHaveLength(1);
    expect(crossLineDup2.diagnostics[0].lineNumber).toBe(4);
    expect(crossLineDup2.diagnostics[0].message).toMatch(/duplicate/i);

    // Reject bare @_
    const bareAtUnderscore = parseCutScript(`
      stock 2x4 8'
      crosscut 20" -> @_, _
    `);
    expect(bareAtUnderscore.diagnostics).toHaveLength(1);
    expect(bareAtUnderscore.diagnostics[0].lineNumber).toBe(3);
    expect(bareAtUnderscore.diagnostics[0].message).toMatch(/@_name/);

    // Reject invalid @123, whitespace after @, and reserved keyword @trim
    for (const bad of ['@123', '@ foo', '@trim']) {
      const parsed = parseCutScript(`stock 2x4 8'\ncrosscut 20" -> ${bad}, _`);
      expect(parsed.diagnostics).toHaveLength(1);
      expect(parsed.diagnostics[0].lineNumber).toBe(2);
      expect(parsed.diagnostics[0].severity).toBe('error');
    }
  });
});

describe('Optional stock length (default 8\' / 96")', () => {
  it('defaults nominal and custom TxW stock length to 96" (8\') when omitted, with or without `as <name>`', () => {
    const script = `
      stock 2x4
      crosscut 32" -> leg_from_default, _
      stock 2x4 as rail
      stock 1.25"x4.5"
      crosscut 20" -> custom_piece, _
      stock 1.25"x4.5" as slab
    `;
    const parsed = parseCutScript(script);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.statements).toHaveLength(6);

    const stockStmts = parsed.statements.filter((s) => s.kind === 'stock');
    expect(stockStmts).toHaveLength(4);
    expect(stockStmts[0]).toMatchObject({
      kind: 'stock',
      length: 96,
      name: undefined,
      profile: { label: '2x4', thickness: 1.5, width: 3.5, isNominal: true },
    });
    expect(stockStmts[1]).toMatchObject({
      kind: 'stock',
      length: 96,
      name: 'rail',
      profile: { label: '2x4', thickness: 1.5, width: 3.5, isNominal: true },
    });
    expect(stockStmts[2]).toMatchObject({
      kind: 'stock',
      length: 96,
      name: undefined,
      profile: { label: '1.25"x4.5"', thickness: 1.25, width: 4.5, isNominal: false },
    });
    expect(stockStmts[3]).toMatchObject({
      kind: 'stock',
      length: 96,
      name: 'slab',
      profile: { label: '1.25"x4.5"', thickness: 1.25, width: 4.5, isNominal: false },
    });

    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);
    expect(Array.from(res.parts.keys()).sort()).toEqual([
      'custom_piece',
      'leg_from_default',
      'rail',
      'slab',
    ]);
    expect(res.parts.get('rail')!.dimensions.length).toBeCloseTo(96, 6);
    expect(res.parts.get('slab')!.dimensions.length).toBeCloseTo(96, 6);
    expect(res.parts.get('slab')!.dimensions.thickness).toBeCloseTo(1.25, 6);
    expect(res.parts.get('slab')!.dimensions.width).toBeCloseTo(4.5, 6);
  });

  it('preserves explicit single-token and multi-token imperial stock lengths with and without `as <name>`', () => {
    const script = `
      stock 2x4 8' 4 1/2" as beam
      stock 2x4 4' as short_post
      stock 2x4 36" as cleat
    `;
    const parsed = parseCutScript(script);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.statements).toHaveLength(3);
    expect(parsed.statements[0]).toMatchObject({ kind: 'stock', length: 100.5, name: 'beam' });
    expect(parsed.statements[1]).toMatchObject({ kind: 'stock', length: 48, name: 'short_post' });
    expect(parsed.statements[2]).toMatchObject({ kind: 'stock', length: 36, name: 'cleat' });

    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);
    expect(res.parts.get('beam')!.dimensions.length).toBeCloseTo(100.5, 6);
    expect(res.parts.get('short_post')!.dimensions.length).toBeCloseTo(48, 6);
    expect(res.parts.get('cleat')!.dimensions.length).toBeCloseTo(36, 6);
  });

  it('rejects invalid tokens, missing profile, malformed `as`, and non-positive lengths on stock lines', () => {
    const badLines = [
      `stock`,
      `stock 2x4 0"`,
      `stock 2x4 -2'`,
      `stock 2x4 bogus`,
      `stock 2x4 bogus as rail`,
      `stock 2x4 as`,
      `stock 2x4 as rail extra`,
      `stock 2x4 as 123`,
      `stock 2x4 as trim`,
    ];
    for (const line of badLines) {
      const parsed = parseCutScript(line);
      expect(parsed.diagnostics, `Expected diagnostic for "${line}"`).toHaveLength(1);
      expect(parsed.diagnostics[0].lineNumber).toBe(1);
      expect(parsed.diagnostics[0].severity).toBe('error');
    }
  });
});

describe('roll [<deg>] command (90° saw-plane rotation)', () => {
  it('parses default 90° and signed multiples of 90° while rejecting non-90° angles and missing active piece', () => {
    const validScript = `
      stock 2x4 8'
      roll
      roll -90
      roll 180
      roll 270
      roll -180°
      roll -270deg
      roll 90 deg
    `;
    const parsed = parseCutScript(validScript);
    expect(parsed.diagnostics).toEqual([]);
    const rollStmts = parsed.statements.filter((s) => s.kind === 'roll');
    expect(rollStmts.map((s) => s.deg)).toEqual([90, -90, 180, 270, -180, -270, 90]);

    // Reject non-multiples of 90°
    for (const badAngle of ['45', '-45°', '30deg', '135', '90.5']) {
      const badRes = parseCutScript(`stock 2x4 8'\nroll ${badAngle}`);
      expect(badRes.diagnostics, `Expected error for roll ${badAngle}`).toHaveLength(1);
      expect(badRes.diagnostics[0].lineNumber).toBe(2);
      expect(badRes.diagnostics[0].severity).toBe('error');
      expect(badRes.diagnostics[0].message).toContain('roll angle must be a multiple of 90°');
    }

    // Reject missing active piece (at start and after split without @)
    const noStockRes = parseCutScript(`roll`);
    expect(noStockRes.diagnostics).toHaveLength(1);
    expect(noStockRes.diagnostics[0].lineNumber).toBe(1);
    expect(noStockRes.diagnostics[0].message).toMatch(/active piece/i);

    const afterClearRes = parseCutScript(`
      stock 2x4 8'
      crosscut 12" -> a, _
      roll
    `);
    expect(afterClearRes.diagnostics).toHaveLength(1);
    expect(afterClearRes.diagnostics[0].lineNumber).toBe(4);
    expect(afterClearRes.diagnostics[0].message).toMatch(/active piece/i);
  });

  it('produces an exact 4-sided pyramid cap on a 4x4 post with exact volume, Euler topology, and center apex', () => {
    const script = `
      stock 4x4 4'
      crosscut 12" -> @post, _
      trim left -1 3/4" miter 45
      roll
      trim left -1 3/4" miter 45
      roll
      trim left -1 3/4" miter 45
      roll
      trim left -1 3/4" miter 45
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);
    expect(Array.from(res.parts.keys())).toEqual(['post']);

    const post = res.parts.get('post')!;
    expect(post.stockProfile.label).toBe('4x4');
    expect(post.dimensions.length).toBeCloseTo(12, 6);
    expect(post.dimensions.thickness).toBeCloseTo(3.5, 6);
    expect(post.dimensions.width).toBeCloseTo(3.5, 6);

    // Exact watertight topology: 1 apex + 4 mid corners + 4 base corners = 9 V, 16 E, 9 F -> V - E + F = 2
    const topo = computeEulerCharacteristic(post);
    expect(topo.euler).toBe(2);
    expect(topo.V).toBe(9);
    expect(topo.E).toBe(16);
    expect(topo.F).toBe(9);

    // Exact 4 sloped pyramid faces hitting +Z, +Y, -Z, -Y with rollDeg = 0, 90, 180, 270
    const trimFaces = post.faces.filter((f) => f.origin === 'cut' && f.cutMeta?.kind === 'trim');
    expect(trimFaces).toHaveLength(4);
    expect(trimFaces.map((f) => f.cutMeta?.rollDeg).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([
      0, 90, 180, 270,
    ]);

    const s = Math.SQRT1_2;
    const expectedNormals = [
      { x: -s, y: 0, z: s }, // roll 0 (+Z)
      { x: -s, y: s, z: 0 }, // roll 90 (+Y)
      { x: -s, y: 0, z: -s }, // roll 180 (-Z)
      { x: -s, y: -s, z: 0 }, // roll 270 (-Y)
    ];
    for (const expected of expectedNormals) {
      const match = trimFaces.find(
        (f) =>
          Math.abs(f.normal.x - expected.x) < 1e-6 &&
          Math.abs(f.normal.y - expected.y) < 1e-6 &&
          Math.abs(f.normal.z - expected.z) < 1e-6,
      );
      expect(match, `Missing pyramid face normal (${expected.x}, ${expected.y}, ${expected.z})`).toBeDefined();
    }

    // Exact analytical volume: 12*3.5*3.5 - (2/3)*(3.5*3.5*1.75) = 147 - 14.29166667 = 132.70833333 cu in
    const expectedVolume = 12 * 3.5 * 3.5 - (2 / 3) * (3.5 * 3.5 * 1.75);
    expect(computePartVolume(post)).toBeCloseTo(expectedVolume, 6);
    expect(computePartVolume(post)).toBeCloseTo(132.708333, 5);

    // Exact center apex vertex in stock space: (0, 1.75, 1.75)
    const sc = post.previewTransform.stockCenter;
    const stockApexVerts: Vec3[] = [];
    for (const face of trimFaces) {
      for (const v of face.vertices) {
        const sv = { x: v.x + sc.x, y: v.y + sc.y, z: v.z + sc.z };
        if (Math.abs(sv.x) < 1e-5) {
          stockApexVerts.push(sv);
        }
      }
    }
    expect(stockApexVerts.length).toBe(4);
    for (const apex of stockApexVerts) {
      expect(apex.x).toBeCloseTo(0, 6);
      expect(apex.y).toBeCloseTo(1.75, 6);
      expect(apex.z).toBeCloseTo(1.75, 6);
    }

    // Cursor-synced cutPlanes exist for all 5 cuts with accurate rotated normals
    expect(res.cutPlanes).toHaveLength(5);
    const trimPlanes = res.cutPlanes.filter((cp) => cp.kind === 'trim');
    expect(trimPlanes).toHaveLength(4);
    for (const cp of trimPlanes) {
      expect(vecDot(cp.normal, cp.center)).toBeCloseTo(cp.distance, 6);
    }
  });

  it('resaws 2x4 thickness cleanly with roll + rip 3/4" and inherits rollDeg across splits', () => {
    const script = `
      stock 2x4 8'
      roll
      rip 3/4" -> thin, rem
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);

    const thin = res.parts.get('thin')!;
    const rem = res.parts.get('rem')!;
    expect(thin.stockProfile.label).toBe('2x4');
    expect(thin.dimensions.thickness).toBeCloseTo(0.75, 6);
    expect(thin.dimensions.width).toBeCloseTo(3.5, 6);
    expect(thin.dimensions.length).toBeCloseTo(96, 6);
    expect(computeEulerCharacteristic(thin).euler).toBe(2);

    // Remainder absorbs exact 1/8" kerf: 1.5 - 0.75 - 0.125 = 0.625"
    expect(rem.dimensions.thickness).toBeCloseTo(0.625, 6);
    expect(rem.dimensions.width).toBeCloseTo(3.5, 6);

    const ripFace = thin.faces.find((f) => f.origin === 'cut' && f.cutMeta?.kind === 'rip')!;
    expect(ripFace).toBeDefined();
    expect(ripFace.cutMeta?.rollDeg).toBe(90);
    expect(ripFace.normal.y).toBeCloseTo(-1, 6);

    // Verify rollDeg inheritance and roll 270 / roll 180 rip directions
    const inheritScript = `
      stock 2x4 4'
      roll 270
      rip 1/2" -> @bottom_slat, _
      crosscut 24" miter 30 -> final_slat, _
    `;
    const inheritRes = evaluateCutScript(inheritScript, 0.125);
    expect(inheritRes.diagnostics).toEqual([]);
    const finalSlat = inheritRes.parts.get('final_slat')!;
    expect(finalSlat.dimensions.thickness).toBeCloseTo(0.5, 6);
    expect(finalSlat.dimensions.width).toBeCloseTo(3.5, 6);
    expect(finalSlat.dimensions.length).toBeCloseTo(24, 6);
    // At roll 270, front maps to -Y (bottom), so bottom_slat sits at y in [0, 0.5] -> stockCenter.y = 0.25
    expect(finalSlat.previewTransform.stockCenter.y).toBeCloseTo(0.25, 6);
    const crosscutFace = finalSlat.faces.find(
      (f) => f.origin === 'cut' && f.cutMeta?.kind === 'crosscut',
    )!;
    expect(crosscutFace.cutMeta?.rollDeg).toBe(270);
  });
});

describe('Angled cut-plane centering, sizing, and 3D explosion', () => {
  function assertCutPlaneCenteredBetweenParts(
    lineNumber: number,
    partA: ConvexPart,
    partB: ConvexPart,
    res: ReturnType<typeof evaluateCutScript>,
  ): void {
    const cp = res.cutPlanes.find((p) => p.lineNumber === lineNumber);
    expect(cp, `Expected cutPlane on line ${lineNumber}`).toBeDefined();
    if (!cp) return;

    const faceA = partA.faces.find(
      (f) => f.origin === 'cut' && f.cutMeta?.lineNumber === lineNumber,
    );
    const faceB = partB.faces.find(
      (f) => f.origin === 'cut' && f.cutMeta?.lineNumber === lineNumber,
    );
    expect(faceA, `Expected cutFace on partA for line ${lineNumber}`).toBeDefined();
    expect(faceB, `Expected cutFace on partB for line ${lineNumber}`).toBeDefined();
    if (!faceA || !faceB) return;

    // Convert part-local centroids back to unexploded stock space and exploded stock space
    const stockCentroidA = vecAdd(faceA.centroid, partA.previewTransform.stockCenter);
    const stockCentroidB = vecAdd(faceB.centroid, partB.previewTransform.stockCenter);
    const stockMid = vecScale(vecAdd(stockCentroidA, stockCentroidB), 0.5);

    // 1. Unexploded cutPlane.center sits at exact midpoint (< 1e-4") and 0 normal offset to kerf centerline
    expect(vecLength(vecSub(cp.center, stockMid))).toBeLessThan(1e-4);
    const kerfCenterDist = 0.5 * (vecDot(cp.normal, stockCentroidA) + vecDot(cp.normal, stockCentroidB));
    expect(vecDot(cp.normal, cp.center) - kerfCenterDist).toBeCloseTo(0, 8);
    expect(cp.distance).toBeCloseTo(kerfCenterDist, 8);

    // 2. Exploded cutPlane.center + explodeOffset sits at exact midpoint of exploded cut faces
    const explodedCentroidA = vecAdd(stockCentroidA, partA.previewTransform.explodeOffset);
    const explodedCentroidB = vecAdd(stockCentroidB, partB.previewTransform.explodeOffset);
    const explodedMid = vecScale(vecAdd(explodedCentroidA, explodedCentroidB), 0.5);
    const explodedPlaneCenter = vecAdd(cp.center, cp.explodeOffset);

    expect(vecLength(vecSub(explodedPlaneCenter, explodedMid))).toBeLessThan(1e-4);
    const explodedKerfCenterDist =
      0.5 * (vecDot(cp.normal, explodedCentroidA) + vecDot(cp.normal, explodedCentroidB));
    expect(vecDot(cp.normal, explodedPlaneCenter) - explodedKerfCenterDist).toBeCloseTo(0, 8);

    // 3. cutPlane.size spans all projected cut-face vertices along (u, v) + 2" margin
    const { u, v } = computeCutPlaneBasis(cp.normal);
    let maxAbsU = 0;
    let maxAbsV = 0;
    for (const [part, face] of [
      [partA, faceA],
      [partB, faceB],
    ] as const) {
      for (const vert of face.vertices) {
        const stockVert = vecAdd(vert, part.previewTransform.stockCenter);
        const rel = vecSub(stockVert, cp.center);
        maxAbsU = Math.max(maxAbsU, Math.abs(vecDot(rel, u)));
        maxAbsV = Math.max(maxAbsV, Math.abs(vecDot(rel, v)));
      }
    }
    expect(cp.size.width).toBeCloseTo(2 * maxAbsU + 2, 5);
    expect(cp.size.height).toBeCloseTo(2 * maxAbsV + 2, 5);
  }

  it('centers and sizes crosscut 12" miter 60 accurately in Assembled and Exploded modes', () => {
    const script = [
      `stock 2x4 8'`,
      `crosscut 12" miter 60 -> a, b`,
    ].join('\n');
    const res = evaluateCutScript(script, { kerf: 0.125, explodeGap: 2.0 });
    expect(res.diagnostics).toEqual([]);
    assertCutPlaneCenteredBetweenParts(2, res.parts.get('a')!, res.parts.get('b')!, res);
    // 3.5" / cos(60°) = 7.0" diagonal face span + 2" margin = 9.0"
    expect(res.cutPlanes[0].size.width).toBeGreaterThanOrEqual(8.99);
  });

  it('centers and sizes crosscut 12" bevel 45 accurately in Assembled and Exploded modes', () => {
    const script = [
      `stock 2x4 8'`,
      `crosscut 12" bevel 45 -> a, b`,
    ].join('\n');
    const res = evaluateCutScript(script, { kerf: 0.125, explodeGap: 2.0 });
    expect(res.diagnostics).toEqual([]);
    assertCutPlaneCenteredBetweenParts(2, res.parts.get('a')!, res.parts.get('b')!, res);
    // 1.5" / cos(45°) ≈ 2.1213" beveled height + 2" margin ≈ 4.1213"
    expect(res.cutPlanes[0].size.height).toBeGreaterThanOrEqual(4.11);
  });

  it('centers and sizes compound crosscut 12" miter 45 bevel 30 accurately in Assembled and Exploded modes', () => {
    const script = [
      `stock 2x4 8'`,
      `crosscut 12" miter 45 bevel 30 -> a, b`,
    ].join('\n');
    const res = evaluateCutScript(script, { kerf: 0.125, explodeGap: 2.0 });
    expect(res.diagnostics).toEqual([]);
    assertCutPlaneCenteredBetweenParts(2, res.parts.get('a')!, res.parts.get('b')!, res);
  });

  it('centers and sizes rip 1.5" bevel 45 accurately in Assembled and Exploded modes', () => {
    const script = [
      `stock 2x4 8'`,
      `rip 1.5" bevel 45 -> a, b`,
    ].join('\n');
    const res = evaluateCutScript(script, { kerf: 0.125, explodeGap: 2.0 });
    expect(res.diagnostics).toEqual([]);
    assertCutPlaneCenteredBetweenParts(2, res.parts.get('a')!, res.parts.get('b')!, res);
    expect(res.cutPlanes[0].size.width).toBeCloseTo(98, 4);
    expect(res.cutPlanes[0].size.height).toBeGreaterThanOrEqual(4.11);
  });

  it('preserves full 3D cut-plane explodeOffset across chained mixed-angle splits (miter -45 then miter 45)', () => {
    const script = [
      `stock 2x4 8'`,
      `crosscut 12" miter -45 -> a, @`,
      `crosscut 12" miter 45 -> b, _`,
    ].join('\n');
    const res = evaluateCutScript(script, { kerf: 0.125, explodeGap: 2.0 });
    expect(res.diagnostics).toEqual([]);

    const partA = res.parts.get('a')!;
    const partB = res.parts.get('b')!;
    const partDiscard = res.previewParts.find((p) => p.discarded)!;
    expect(partDiscard).toBeDefined();

    // Line 2 split sits between `a` and `b` even though `b` was shifted along miter +45°'s perpendicular normal
    assertCutPlaneCenteredBetweenParts(2, partA, partB, res);
    // Line 3 split sits between `b` and `_` even though both were shifted along miter -45°'s normal
    assertCutPlaneCenteredBetweenParts(3, partB, partDiscard, res);
  });
});
