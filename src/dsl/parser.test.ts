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
  it('keeps the remainder active automatically across 0-name, 1-name, and 2-name as clauses', () => {
    const script = `
      stock 2x4 8'
      crosscut 2"
      crosscut 32" as leg
      crosscut 20" as short_a, tail
      trim left 1/4"
      crosscut 10" as short_b, _rem
    `;
    const parsed = parseCutScript(script);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.statements).toHaveLength(6);

    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);
    expect(Array.from(res.parts.keys())).toEqual(['leg', 'short_a', 'short_b']);
    expect(res.parts.get('leg')!.dimensions.length).toBeCloseTo(32, 6);
    expect(res.parts.get('short_a')!.dimensions.length).toBeCloseTo(20, 6);
    expect(res.parts.get('short_b')!.dimensions.length).toBeCloseTo(10, 6);
    // `tail` was consumed when split into `short_b` and `_rem`
    expect(res.parts.has('tail')).toBe(false);
    expect(res.parts.has('_rem')).toBe(false);
    // Remaining discarded `_rem` piece has exact remaining length
    const remPreview = res.previewParts.find((p) => p.id.startsWith('_rem#L'));
    expect(remPreview).toBeDefined();
    expect(remPreview!.discarded).toBe(true);
    expect(remPreview!.dimensions.length).toBeCloseTo(
      96 - 2 - 0.125 - 32 - 0.125 - 20 - 0.125 - 0.25 - 10 - 0.125,
      6,
    );
  });

  it('supports 2-name remainder export, as _, tail, comma whitespace variants, and switching between a and b via select', () => {
    // 1. Both named at end of stock: remainder `b` survives as a finished part
    const survivingScript = `
      stock 2x4 4'
      crosscut 12" as a,b
      stock 2x4 4'
      crosscut 10" as _ , tail
    `;
    const survivingRes = evaluateCutScript(survivingScript, 0.125);
    expect(survivingRes.diagnostics).toEqual([]);
    expect(Array.from(survivingRes.parts.keys()).sort()).toEqual(['a', 'b', 'tail']);
    expect(survivingRes.parts.get('a')!.dimensions.length).toBeCloseTo(12, 6);
    expect(survivingRes.parts.get('b')!.dimensions.length).toBeCloseTo(48 - 12 - 0.125, 6);
    expect(survivingRes.parts.get('tail')!.dimensions.length).toBeCloseTo(48 - 10 - 0.125, 6);

    // 2. Switching freely between `a` and `b` via select, then consuming `b`
    const switchScript = `
      stock 2x4 8'
      crosscut 12" as a, b
      select a
      trim right -1" miter 45
      select b
      crosscut 12" as c
    `;
    const switchRes = evaluateCutScript(switchScript, 0.125);
    expect(switchRes.diagnostics).toEqual([]);
    expect(Array.from(switchRes.parts.keys()).sort()).toEqual(['a', 'c']);
    expect(switchRes.parts.has('b')).toBe(false);
    expect(switchRes.parts.get('a')!.faces.some((f) => f.cutMeta?.kind === 'trim')).toBe(true);
    expect(switchRes.parts.get('c')!.dimensions.length).toBeCloseTo(12, 6);
  });

  it('rejects legacy "->" and "@" syntax with a clear migration diagnostic', () => {
    const legacyCases = [
      `stock 2x4 8'\ncrosscut 32" -> leg, @`,
      `stock 2x4 8'\ncrosscut 32" -> @leg, _`,
      `stock 2x4 8'\ncrosscut 32" -> @, @`,
      `stock 2x4 8'\ncrosscut 32" as @leg`,
      `stock 2x4 8'\ncrosscut 32" as leg, @`,
      `stock 2x4 8'\nrip 1.5" -> @strip, _`,
      `stock 2x4 8'\nrip 1.5" as @strip`,
      `stock 2x4 8' as @board`,
      `stock 2x4 8'\nselect @`,
    ];
    for (const script of legacyCases) {
      const parsed = parseCutScript(script);
      expect(parsed.diagnostics, `Expected legacy diagnostic for:\n${script}`).toHaveLength(1);
      expect(parsed.diagnostics[0].severity).toBe('error');
      expect(parsed.diagnostics[0].message).toBe(
        'The "->" / "@" syntax has been replaced by "as <name>[, <remainder>]" (the remainder stays active automatically)',
      );
    }
  });

  it('rejects malformed "as" clauses (0 names, trailing/leading comma, >2 names, bad identifiers)', () => {
    const badAsCases = [
      `stock 2x4 8'\ncrosscut 12" as`,
      `stock 2x4 8'\ncrosscut 12" as a,`,
      `stock 2x4 8'\ncrosscut 12" as , b`,
      `stock 2x4 8'\ncrosscut 12" as a, b, c`,
      `stock 2x4 8'\ncrosscut 12" as a b`,
      `stock 2x4 8'\ncrosscut 12" as 123`,
      `stock 2x4 8'\ncrosscut 12" as trim`,
      `stock 2x4 8'\nrip 1.5" as`,
      `stock 2x4 8'\nrip 1.5" as a, b, c`,
    ];
    for (const script of badAsCases) {
      const parsed = parseCutScript(script);
      expect(parsed.diagnostics, `Expected error for:\n${script}`).toHaveLength(1);
      expect(parsed.diagnostics[0].lineNumber).toBe(2);
      expect(parsed.diagnostics[0].severity).toBe('error');
    }
  });

  it('flags static error when calling trim, crosscut, rip, or roll with no active piece', () => {
    const noStock = `crosscut 12" as a`;
    const res1 = parseCutScript(noStock);
    expect(res1.diagnostics).toHaveLength(1);
    expect(res1.diagnostics[0].lineNumber).toBe(1);
    expect(res1.diagnostics[0].message).toMatch(/active piece/i);

    const noStockAll = `
trim left 1/4"
crosscut 12" as bad1
rip 1 1/2" as bad2
roll
`;
    const res2 = parseCutScript(noStockAll);
    expect(res2.diagnostics).toHaveLength(4);
    expect(res2.diagnostics.map((d) => d.lineNumber)).toEqual([2, 3, 4, 5]);
    for (const d of res2.diagnostics) {
      expect(d.message).toMatch(/active piece/i);
    }

    // Cannot select `_`
    const selUnderscore = parseCutScript(`stock 2x4\nselect _`);
    expect(selUnderscore.diagnostics).toHaveLength(1);
    expect(selUnderscore.diagnostics[0].lineNumber).toBe(2);
    expect(selUnderscore.diagnostics[0].message).toMatch(/cannot select/i);
  });

  it('preserves active piece across in-place trim commands (both anonymous and named)', () => {
    const script = `
      stock 2x4 8'
      trim left 1/4"
      trim right 1/4"
      crosscut 30" as rail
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
      crosscut 20" as a
      crosscut 20" as _offcut
      crosscut 20" as b
      stock 1x6 4'
      crosscut 10" as c
      select c
      crosscut 4" as d, _offcut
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
crosscut 20" as leg
crosscut 20" as leg
`;
    const dupRes = parseCutScript(dupScript);
    expect(dupRes.diagnostics).toHaveLength(1);
    expect(dupRes.diagnostics[0].lineNumber).toBe(4);
    expect(dupRes.diagnostics[0].message).toMatch(/duplicate/i);

    const sameLineDup = `
stock 2x4 8'
crosscut 20" as leg, leg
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
crosscut 30" as first_ok
crosscut 40" as too_long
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
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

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
      crosscut 24" as p1
      crosscut 24" as p2
      crosscut 24" as p3
      select p2
      rip 1 1/2" from front as p2_front, p2_back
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
      crosscut 24" from right miter 22.5° bevel 15deg as compound_leg
      rip 2" from back bevel 30 as back_strip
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
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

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
      crosscut -2" as a
      rip 0" as b
    `);
    expect(resNonPos.diagnostics.map((d) => d.lineNumber)).toEqual([2, 4, 5]);
  });
});

describe('Named remainder & rip-strip selection (as nameA[, nameB])', () => {
  it('supports named active remainder (as leg, rest) and consumes it cleanly on a subsequent split', () => {
    const script = `
      stock 2x4 8'
      crosscut 32" as leg, rest
      crosscut 14" as brace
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
      crosscut 32" as leg, rest
      crosscut 14" as brace
      select rest
    `);
    expect(afterConsumed.diagnostics).toHaveLength(1);
    expect(afterConsumed.diagnostics[0].lineNumber).toBe(5);
    expect(afterConsumed.diagnostics[0].message).toMatch(/already consumed/i);
  });

  it('supports rip as _strip + select _strip + crosscut (and reusing _strip across multiple stocks)', () => {
    const script = `
      stock 2x6 8'
      rip 4 1/4" from back as _strip
      select _strip
      crosscut 30" as apron_1

      stock 2x6 8'
      rip 3" from back as _strip
      select _strip
      crosscut 24" as apron_2
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(Array.from(res.parts.keys()).sort()).toEqual(['apron_1', 'apron_2']);
    expect(res.parts.get('apron_1')!.dimensions.width).toBeCloseTo(4.25, 6);
    expect(res.parts.get('apron_1')!.dimensions.length).toBeCloseTo(30, 6);
    expect(res.parts.get('apron_2')!.dimensions.width).toBeCloseTo(3.0, 6);
    expect(res.parts.get('apron_2')!.dimensions.length).toBeCloseTo(24, 6);
  });

  it('supports rip as strip + select strip + in-place trims across stock switches', () => {
    const script = `
      stock 2x4 4'
      rip 1.5" as strip
      select strip
      trim left 1/4"
      stock 1x4 2'
      crosscut 10" as cleat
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

  it('supports _temp as a discarded-yet-selectable named piece excluded from kept parts', () => {
    const survivingScript = `
      stock 2x4 4'
      crosscut 20" as _temp, keeper
      select _temp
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
      crosscut 24" as _temp
      select _temp
      crosscut 10" as piece_a
    `;
    const res2 = evaluateCutScript(consumedScript, 0.125);
    expect(res2.diagnostics).toEqual([]);
    expect(Array.from(res2.parts.keys())).toEqual(['piece_a']);
    expect(res2.parts.get('piece_a')!.dimensions.length).toBeCloseTo(10, 6);
  });

  it('supports 0-name rip scrap cut-off leaving the remainder active', () => {
    const script = `
      stock 2x6 4'
      rip 1"
      crosscut 24" as ripped_rem
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);
    expect(Array.from(res.parts.keys())).toEqual(['ripped_rem']);
    // 2x6 width 5.5" - 1" - 0.125" = 4.375"
    expect(res.parts.get('ripped_rem')!.dimensions.width).toBeCloseTo(4.375, 6);
    expect(res.parts.get('ripped_rem')!.dimensions.length).toBeCloseTo(24, 6);
  });

  it('rejects duplicate names across 1-name and 2-name as clauses', () => {
    const crossLineDup1 = parseCutScript(`
      stock 2x4 8'
      crosscut 20" as leg
      stock 2x4 8'
      crosscut 20" as leg
    `);
    expect(crossLineDup1.diagnostics).toHaveLength(1);
    expect(crossLineDup1.diagnostics[0].lineNumber).toBe(5);
    expect(crossLineDup1.diagnostics[0].message).toMatch(/duplicate/i);

    const crossLineDup2 = parseCutScript(`
      stock 2x4 8'
      crosscut 20" as leg, tail
      stock 2x4 8'
      crosscut 20" as other, tail
    `);
    expect(crossLineDup2.diagnostics).toHaveLength(1);
    expect(crossLineDup2.diagnostics[0].lineNumber).toBe(5);
    expect(crossLineDup2.diagnostics[0].message).toMatch(/duplicate/i);
  });
});

describe('Optional stock length (default 8\' / 96")', () => {
  it('defaults nominal and custom TxW stock length to 96" (8\') when omitted, with or without `as <name>`', () => {
    const script = `
      stock 2x4
      crosscut 32" as leg_from_default
      stock 2x4 as rail
      stock 1.25"x4.5"
      crosscut 20" as custom_piece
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
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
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
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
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

    // Reject missing active piece (at start and after failed select)
    const noStockRes = parseCutScript(`roll`);
    expect(noStockRes.diagnostics).toHaveLength(1);
    expect(noStockRes.diagnostics[0].lineNumber).toBe(1);
    expect(noStockRes.diagnostics[0].message).toMatch(/active piece/i);

    // Remainder stays active after crosscut, so roll immediately after crosscut succeeds
    const afterCrosscutRes = parseCutScript(`
      stock 2x4 8'
      crosscut 12" as a
      roll
    `);
    expect(afterCrosscutRes.diagnostics).toEqual([]);
  });

  it('produces an exact 4-sided pyramid cap on a 4x4 post with exact volume, Euler topology, and center apex', () => {
    const script = `
      stock 4x4 4'
      crosscut 12" as post
      select post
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
      rip 3/4" as thin, rem
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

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
      rip 1/2" as _bottom_slat
      select _bottom_slat
      crosscut 24" miter 30 as final_slat
    `;
    const inheritRes = evaluateCutScript(inheritScript, 0.125);
    expect(inheritRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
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
      `crosscut 12" miter 60 as a, b`,
    ].join('\n');
    const res = evaluateCutScript(script, { kerf: 0.125, explodeGap: 2.0 });
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    assertCutPlaneCenteredBetweenParts(2, res.parts.get('a')!, res.parts.get('b')!, res);
    // 3.5" / cos(60°) = 7.0" diagonal face span + 2" margin = 9.0"
    expect(res.cutPlanes[0].size.width).toBeGreaterThanOrEqual(8.99);
  });

  it('centers and sizes crosscut 12" bevel 45 accurately in Assembled and Exploded modes', () => {
    const script = [
      `stock 2x4 8'`,
      `crosscut 12" bevel 45 as a, b`,
    ].join('\n');
    const res = evaluateCutScript(script, { kerf: 0.125, explodeGap: 2.0 });
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    assertCutPlaneCenteredBetweenParts(2, res.parts.get('a')!, res.parts.get('b')!, res);
    // 1.5" / cos(45°) ≈ 2.1213" beveled height + 2" margin ≈ 4.1213"
    expect(res.cutPlanes[0].size.height).toBeGreaterThanOrEqual(4.11);
  });

  it('centers and sizes compound crosscut 12" miter 45 bevel 30 accurately in Assembled and Exploded modes', () => {
    const script = [
      `stock 2x4 8'`,
      `crosscut 12" miter 45 bevel 30 as a, b`,
    ].join('\n');
    const res = evaluateCutScript(script, { kerf: 0.125, explodeGap: 2.0 });
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    assertCutPlaneCenteredBetweenParts(2, res.parts.get('a')!, res.parts.get('b')!, res);
  });

  it('centers and sizes rip 1.5" bevel 45 accurately in Assembled and Exploded modes', () => {
    const script = [
      `stock 2x4 8'`,
      `rip 1.5" bevel 45 as a, b`,
    ].join('\n');
    const res = evaluateCutScript(script, { kerf: 0.125, explodeGap: 2.0 });
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    assertCutPlaneCenteredBetweenParts(2, res.parts.get('a')!, res.parts.get('b')!, res);
    expect(res.cutPlanes[0].size.width).toBeCloseTo(98, 4);
    expect(res.cutPlanes[0].size.height).toBeGreaterThanOrEqual(4.11);
  });

  it('preserves full 3D cut-plane explodeOffset across chained mixed-angle splits (miter -45 then miter 45)', () => {
    const script = [
      `stock 2x4 8'`,
      `crosscut 12" miter -45 as a`,
      `crosscut 12" miter 45 as b`,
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

describe('Variables & Basic Arithmetic in Cut DSL', () => {
  it('supports sequential variable assignment, reassignment, and exposes parsed.variables', () => {
    const script = `
      table_w = 48"
      leg_w = 3 1/2"
      apron = table_w - 2 * leg_w
      ang = 30 / 2
      stock 2x4 8'
      crosscut apron miter ang as long_apron

      # Re-assign apron for shorter end apron
      apron = (table_w - 2 * leg_w) / 2
      crosscut apron miter -ang as short_apron
    `;
    const parsed = parseCutScript(script);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.variables).toEqual({
      table_w: 48,
      leg_w: 3.5,
      apron: 20.5,
      ang: 15,
    });
    expect(parsed.statements).toHaveLength(3);

    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);
    expect(Array.from(res.parts.keys()).sort()).toEqual(['long_apron', 'short_apron']);
    expect(res.parts.get('long_apron')!.dimensions.length).toBeCloseTo(41, 6);
    expect(res.parts.get('short_apron')!.dimensions.length).toBeCloseTo(20.5, 6);

    const longCut = res.parts
      .get('long_apron')!
      .faces.find((f) => f.origin === 'cut' && f.cutMeta?.side === 'right')!;
    const shortCutLeft = res.parts
      .get('short_apron')!
      .faces.find((f) => f.origin === 'cut' && f.cutMeta?.side === 'left')!;
    const shortCutRight = res.parts
      .get('short_apron')!
      .faces.find((f) => f.origin === 'cut' && f.cutMeta?.side === 'right')!;
    expect(longCut.cutMeta!.miterDeg).toBeCloseTo(15, 6);
    expect(shortCutLeft.cutMeta!.miterDeg).toBeCloseTo(15, 6);
    expect(shortCutRight.cutMeta!.miterDeg).toBeCloseTo(-15, 6);
  });

  it('supports variables and arithmetic expressions across stock, trim, crosscut, rip, and roll', () => {
    const script = `
      board_len = 4' + 2'
      trim_amt = 1/4" + 1/4"
      leg_len = 24" - 2 * 1/2"
      miter_ang = 30 / 2
      bevel_ang = 20 / 2
      strip_w = (3 1/2" - 1/2") / 2
      quarter_turn = 45 * 2

      stock 2x4 board_len + 12"
      trim left trim_amt miter miter_ang / 3 bevel bevel_ang - 5
      crosscut leg_len from right miter (miter_ang + 5) bevel -bevel_ang as leg, rest
      select rest
      roll quarter_turn * 2
      rip strip_w from back bevel bevel_ang * 1.5 as strip
    `;
    const parsed = parseCutScript(script);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.statements).toHaveLength(6);

    expect(parsed.statements[0]).toMatchObject({ kind: 'stock', length: 84 });
    expect(parsed.statements[1]).toMatchObject({
      kind: 'trim',
      end: 'left',
      distance: 0.5,
      miterDeg: 5,
      bevelDeg: 5,
    });
    expect(parsed.statements[2]).toMatchObject({
      kind: 'crosscut',
      distance: 23,
      from: 'right',
      miterDeg: 20,
      bevelDeg: -10,
    });
    expect(parsed.statements[4]).toMatchObject({ kind: 'roll', deg: 180 });
    expect(parsed.statements[5]).toMatchObject({
      kind: 'rip',
      width: 1.5,
      from: 'back',
      bevelDeg: 15,
    });

    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);
    expect(Array.from(res.parts.keys()).sort()).toEqual(['leg', 'strip']);
    expect(res.parts.get('leg')!.dimensions.length).toBeCloseTo(23, 6);
    expect(res.parts.get('strip')!.dimensions.width).toBeCloseTo(1.5, 6);
    const ripFace = res.parts
      .get('strip')!
      .faces.find((f) => f.origin === 'cut' && f.cutMeta?.kind === 'rip')!;
    expect(ripFace.cutMeta!.rollDeg).toBe(180);
    expect(ripFace.cutMeta!.bevelDeg).toBeCloseTo(15, 6);
  });

  it('handles tight hyphen literals vs subtraction inside stock and crosscut commands', () => {
    const script = `
      stock 2x4 8'-6" as tight_ft
      stock 2x4 8' - 6" as sub_ft
      stock 2x4 8'
      crosscut 3-1/2" as mixed_part
      crosscut 3 - 1/2" as sub_part
      crosscut 32" - 3 1/2" as expr_part
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(res.parts.get('tight_ft')!.dimensions.length).toBeCloseTo(102, 6);
    expect(res.parts.get('sub_ft')!.dimensions.length).toBeCloseTo(90, 6);
    expect(res.parts.get('mixed_part')!.dimensions.length).toBeCloseTo(3.5, 6);
    expect(res.parts.get('sub_part')!.dimensions.length).toBeCloseTo(2.5, 6);
    expect(res.parts.get('expr_part')!.dimensions.length).toBeCloseTo(28.5, 6);
  });

  it('reports undefined variables, division by zero, and malformed assignments with exact line numbers', () => {
    const script = `
      w = 24"
      bad_var = missing_x + 2"
      zero_div = w / (4 - 4)
      empty_rhs =
      123bad = 10"
      stock 2x4 w * 4
      crosscut unknown_len as a
      crosscut 12" miter 30 / 0 as b
    `;
    const parsed = parseCutScript(script);
    expect(parsed.diagnostics).toHaveLength(6);
    expect(parsed.diagnostics[0]).toMatchObject({
      lineNumber: 3,
      severity: 'error',
      message: 'Undefined variable "missing_x"',
    });
    expect(parsed.diagnostics[1]).toMatchObject({
      lineNumber: 4,
      severity: 'error',
      message: 'Division by zero',
    });
    expect(parsed.diagnostics[2]).toMatchObject({
      lineNumber: 5,
      severity: 'error',
    });
    expect(parsed.diagnostics[3]).toMatchObject({
      lineNumber: 6,
      severity: 'error',
    });
    expect(parsed.diagnostics[4]).toMatchObject({
      lineNumber: 8,
      severity: 'error',
      message: 'Undefined variable "unknown_len"',
    });
    expect(parsed.diagnostics[5]).toMatchObject({
      lineNumber: 9,
      severity: 'error',
      message: 'Division by zero',
    });
  });

  it('rejects all reserved keywords as variable names', () => {
    const keywords = [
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
    ];
    for (const kw of keywords) {
      const parsed = parseCutScript(`${kw} = 10"`);
      expect(parsed.diagnostics, `Expected reserved keyword error for "${kw}"`).toHaveLength(1);
      expect(parsed.diagnostics[0].lineNumber).toBe(1);
      expect(parsed.diagnostics[0].severity).toBe('error');
      expect(parsed.diagnostics[0].message).toMatch(/reserved keyword/i);
    }
  });

  it('enforces ANGLE_LIMIT_DEG, roll multiple-of-90, and positive length checks on evaluated expressions', () => {
    const script = `
      ang = 45
      zero = 10" - 10"
      stock 2x4 zero
      stock 2x4 4'
      crosscut 12" miter ang * 2 as too_steep_miter
      rip 1" bevel -(ang + 40) as too_steep_bevel
      roll ang
      crosscut zero as zero_cut
      rip -1" + 1" as zero_rip
      trim left -2" miter ang - 45
    `;
    const parsed = parseCutScript(script);
    expect(parsed.diagnostics.map((d) => d.lineNumber)).toEqual([4, 6, 7, 8, 9, 10, 11]);
    expect(parsed.diagnostics[0].message).toMatch(/must be positive/i);
    expect(parsed.diagnostics[1].message).toMatch(/out of range/i);
    expect(parsed.diagnostics[2].message).toMatch(/out of range/i);
    expect(parsed.diagnostics[3].message).toMatch(/multiple of 90°/i);
    expect(parsed.diagnostics[4].message).toMatch(/must be positive/i);
    expect(parsed.diagnostics[5].message).toMatch(/must be positive/i);
    expect(parsed.diagnostics[6].message).toMatch(/non-zero miter or bevel/i);
  });

  it('supports external Drawing variables, preserves derived local variable units, and errors on collisions', () => {
    const externalVars = new Map<string, { value: number; unit: 'length' | 'angle' }>([
      ['L1', { value: 36, unit: 'length' }],
      ['A1', { value: 30, unit: 'angle' }],
    ]);

    // 1. Valid usage including derived local variables preserving unit tags
    const validScript = `
      half_a = A1 / 2
      short_l = L1 - 4"
      stock 2x4 8'
      trim left 0" miter half_a
      crosscut short_l miter A1 as brace
    `;
    const evalOk = evaluateCutScript(validScript, 0.125, { externalVars });
    expect(evalOk.diagnostics).toEqual([]);
    const brace = evalOk.parts.get('brace')!;
    expect(brace).toBeDefined();
    expect(brace.dimensions.length).toBeCloseTo(32, 4);

    // 2. Unit mismatch via derived local variables (half_a is angle, short_l is length)
    const mismatchScript = `
      half_a = A1 / 2
      short_l = L1 - 4"
      stock 2x4 8'
      crosscut half_a as bad_len
      crosscut 24" miter short_l as bad_ang
    `;
    const parsedMismatch = parseCutScript(mismatchScript, { externalVars });
    expect(parsedMismatch.diagnostics).toHaveLength(2);
    expect(parsedMismatch.diagnostics[0]).toMatchObject({
      lineNumber: 5,
      severity: 'error',
      message: 'Cannot use angle expression as a length',
    });
    expect(parsedMismatch.diagnostics[1]).toMatchObject({
      lineNumber: 6,
      severity: 'error',
      message: 'Cannot use length expression as an angle',
    });

    // 3. Collision with external Drawing variable emits error AND does NOT overwrite external value
    const collisionScript = `
      L1 = 12"
      stock 2x4 8'
      crosscut L1 as still_36
    `;
    const evalCol = evaluateCutScript(collisionScript, 0.125, { externalVars });
    expect(evalCol.diagnostics).toHaveLength(1);
    expect(evalCol.diagnostics[0]).toMatchObject({
      lineNumber: 2,
      severity: 'error',
      message:
        'Variable "L1" collides with a Drawing variable; rename either the Drawing variable or the script variable',
    });
    // Subsequent line still evaluates using the Drawing's L1 = 36", not 12"
    expect(evalCol.parts.get('still_36')!.dimensions.length).toBeCloseTo(36, 4);
  });
});

describe('Cut DSL joinery commands (dado, groove, cutout)', () => {
  it('parses all size <dx> <dz> expression formats and keeps x/z usable as variable names', () => {
    const script = `
      x = 2"
      z = 1/2"
      w = 3"
      a = 1"
      b = 1/2"
      c = 1/4"
      d = 3/4"
      joint_depth = 3 1/2"
      cheek = 1/2"

      stock 2x4 4'
      crosscut 24" as p1
      select p1
      cutout x 0" z 0" size 3 1/2" 1 1/2"
      cutout x 6" z 0" size 4" 3/4" depth 1/2"
      cutout x 12" z 1/2" size joint_depth cheek
      cutout x (x + 16") z z size (w + 1") 2" depth 3/4"
      cutout x x z z size (a + b) (c + d) depth 1/4"
    `;
    const parsed = parseCutScript(script);
    expect(parsed.diagnostics).toEqual([]);
    const cutouts = parsed.statements.filter((s) => s.kind === 'cutout');
    expect(cutouts).toHaveLength(5);

    expect(cutouts[0]).toMatchObject({ x: 0, z: 0, dx: 3.5, dz: 1.5, depth: undefined });
    expect(cutouts[1]).toMatchObject({ x: 6, z: 0, dx: 4, dz: 0.75, depth: 0.5 });
    expect(cutouts[2]).toMatchObject({ x: 12, z: 0.5, dx: 3.5, dz: 0.5, depth: undefined });
    expect(cutouts[3]).toMatchObject({ x: 18, z: 0.5, dx: 4, dz: 2, depth: 0.75 });
    expect(cutouts[4]).toMatchObject({ x: 2, z: 0.5, dx: 1.5, dz: 1, depth: 0.25 });

    // Confirm x and z variables evaluate cleanly while reserved keywords are rejected
    const badReserved = parseCutScript(`
      dado = 1"
      groove = 1"
      cutout = 1"
      width = 1"
      depth = 1"
      size = 1"
    `);
    expect(badReserved.diagnostics).toHaveLength(6);
    for (const diag of badReserved.diagnostics) {
      expect(diag.message).toMatch(/reserved keyword/i);
    }
  });

  it('evaluates Worked Example 1: Dado & Rabbet Bookshelf with exact volume and 0 diagnostics', () => {
    const script = `
      shelf_t = 3/4"
      dado_d = 3/8"
      back_t = 1/4"
      h = 36"

      stock 1x12 8'
      crosscut h as side_panel
      select side_panel
      dado 0" width shelf_t depth dado_d
      dado 12" width shelf_t depth dado_d
      dado 24" width shelf_t depth dado_d
      dado 0" width shelf_t depth dado_d from right
      groove 1/4" width back_t depth dado_d from back
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    const side = res.parts.get('side_panel')!;
    expect(side).toBeDefined();
    expect(side.dimensions.length).toBeCloseTo(36, 4);
    expect(side.dimensions.thickness).toBeCloseTo(0.75, 4);
    expect(side.dimensions.width).toBeCloseTo(11.25, 4);

    // Exact carved volume:
    // Full board: 36 * 0.75 * 11.25
    // 4 non-overlapping dados (each 0.75 * 0.375 * 11.25)
    // Plus groove (36 * 0.25 * 0.375) MINUS the 4 overlap squares (each 0.75 * 0.25 * 0.375)
    const fullVol = 36 * 0.75 * 11.25;
    const fourDadosVol = 4 * (0.75 * 0.375 * 11.25);
    const grooveNonOverlapVol = (36 - 4 * 0.75) * 0.25 * 0.375;
    const expectedVol = fullVol - fourDadosVol - grooveNonOverlapVol;
    expect(computePartVolume(side)).toBeCloseTo(expectedVol, 4);

    expect(side.joineryFeatures).toHaveLength(5);
    expect(side.joineryFeatures![0].stepDescription).toBe(
      'End rabbet 3/4" wide x 3/8" deep at left end (top face)',
    );
    expect(side.joineryFeatures![1].stepDescription).toBe(
      'Dado 3/4" wide x 3/8" deep at 12" from left end (top face, full width)',
    );
    expect(side.joineryFeatures![3].stepDescription).toBe(
      'End rabbet 3/4" wide x 3/8" deep at right end (top face)',
    );
    expect(side.joineryFeatures![4].stepDescription).toBe(
      'Groove 1/4" wide x 3/8" deep at 1/4" from back edge (top face, full length)',
    );
  });

  it('evaluates Worked Example 2: Half-Lap Frame & Corner-Notched Leg with exact volumes', () => {
    const script = `
      stock 2x4 8'
      crosscut 24" as rail
      crosscut 30" as leg

      select rail
      dado 0" width 3 1/2" depth 3/4"
      dado 0" width 3 1/2" depth 3/4" from right

      select leg
      cutout x 0" z 0" size 3 1/2" 1 1/2"
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);

    const rail = res.parts.get('rail')!;
    const leg = res.parts.get('leg')!;
    expect(rail).toBeDefined();
    expect(leg).toBeDefined();

    // Rail: 24 * 1.5 * 3.5 minus two 3.5 * 0.75 * 3.5 half-laps
    const expectedRailVol = 24 * 1.5 * 3.5 - 2 * (3.5 * 0.75 * 3.5);
    expect(computePartVolume(rail)).toBeCloseTo(expectedRailVol, 4);

    // Leg: 30 * 1.5 * 3.5 minus through corner notch 3.5 * 1.5 * 1.5
    const expectedLegVol = 30 * 1.5 * 3.5 - 3.5 * 1.5 * 1.5;
    expect(computePartVolume(leg)).toBeCloseTo(expectedLegVol, 4);
    expect(leg.joineryFeatures).toHaveLength(1);
    expect(leg.joineryFeatures![0].isThrough).toBe(true);
    expect(leg.joineryFeatures![0].stepDescription).toBe(
      'Cutout 3 1/2" x 1 1/2" through at 0" from left, 0" from back (top face)',
    );
  });

  it('evaluates Worked Example 3: Bridle Joint (roll 180 tenon cheeks, roll 90 fork slot, interior through-slot)', () => {
    const script = `
      cheek = 1/2"
      joint_d = 3 1/2"

      stock 2x4 8'
      crosscut 24" as tenon_rail
      crosscut 24" as fork_stile
      crosscut 24" as slotted_beam

      # Tenon rail: shave both faces via roll 180
      select tenon_rail
      dado 0" width joint_d depth cheek
      roll 180
      dado 0" width joint_d depth cheek

      # Fork stile: roll 90 onto edge and cut centered through fork slot
      select fork_stile
      roll 90
      cutout x 0" z cheek size joint_d cheek

      # Interior through mortise/slot
      select slotted_beam
      cutout x 10" z 1 1/4" size 4" 1"
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    const tenonRail = res.parts.get('tenon_rail')!;
    const forkStile = res.parts.get('fork_stile')!;
    const slottedBeam = res.parts.get('slotted_beam')!;

    // Tenon rail: 24*1.5*3.5 minus top & bottom cheeks (2 * 3.5 * 0.5 * 3.5)
    expect(computePartVolume(tenonRail)).toBeCloseTo(24 * 1.5 * 3.5 - 2 * (3.5 * 0.5 * 3.5), 4);
    expect(tenonRail.joineryFeatures![1].rollDeg).toBe(180);
    expect(tenonRail.joineryFeatures![1].stepDescription).toContain('bottom face (after Roll 180 deg)');

    // Fork stile: 24*1.5*3.5 minus through slot along full 3.5" width (3.5 * 0.5 * 3.5)
    expect(computePartVolume(forkStile)).toBeCloseTo(24 * 1.5 * 3.5 - 3.5 * 0.5 * 3.5, 4);
    expect(forkStile.joineryFeatures![0].rollDeg).toBe(90);
    expect(forkStile.joineryFeatures![0].isThrough).toBe(true);
    expect(forkStile.joineryFeatures![0].stepDescription).toBe(
      'Cutout 3 1/2" x 1/2" through at 0" from left, 1/2" from back (back edge (after Roll 90 deg))',
    );

    // Interior through slot: 24*1.5*3.5 minus 4 * 1 * 1.5
    expect(computePartVolume(slottedBeam)).toBeCloseTo(24 * 1.5 * 3.5 - 4 * 1 * 1.5, 4);
    expect(slottedBeam.joineryFeatures![0].isThrough).toBe(true);
  });

  it('evaluates Worked Example 4: Mitered Cross Half-Lap with exact perpendicular width volume', () => {
    const script = `
      stock 2x4 4'
      crosscut 36" as cross_beam
      select cross_beam
      dado 12" width 3 1/2" depth 3/4" miter 45
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics).toEqual([]);

    const beam = res.parts.get('cross_beam')!;
    expect(beam).toBeDefined();
    // Exact removed volume for perpendicular width w = 3.5" across board width W = 3.5" at 45°:
    // V_removed = W * d * (w / cos 45°)
    const expectedVol = 36 * 1.5 * 3.5 - (3.5 * 0.75 * 3.5) / Math.cos(Math.PI / 4);
    expect(computePartVolume(beam)).toBeCloseTo(expectedVol, 4);
    expect(beam.joineryFeatures).toHaveLength(1);
    expect(beam.joineryFeatures![0].miterDeg).toBeCloseTo(45, 6);
    expect(beam.joineryFeatures![0].stepDescription).toBe(
      'Dado 3 1/2" wide x 3/4" deep at 12" from left end (top face, 45 deg miter, full width)',
    );
  });

  it('supports cutout from right & from front (inline and trailing) plus optional depth', () => {
    const script = `
      stock 2x4 6'
      crosscut 24" as inline_piece
      crosscut 24" as trailing_piece

      select inline_piece
      cutout x 2" from right z 1/2" from front size 4" 1" depth 1/2"

      select trailing_piece
      cutout x 2" z 1/2" size 4" 1" from right from front depth 1/2"
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    const pInline = res.parts.get('inline_piece')!;
    const pTrailing = res.parts.get('trailing_piece')!;

    const expectedVol = 24 * 1.5 * 3.5 - 4 * 1 * 0.5;
    expect(computePartVolume(pInline)).toBeCloseTo(expectedVol, 4);
    expect(computePartVolume(pTrailing)).toBeCloseTo(expectedVol, 4);

    // Inline piece starts at stock x=0..24: 2" from right with dx=4" -> [18, 22]; 0.5" from front (z=3.5) with dz=1" -> [2, 3]
    const f1 = pInline.joineryFeatures![0];
    expect(f1.xMin).toBeCloseTo(18, 4);
    expect(f1.xMax).toBeCloseTo(22, 4);
    expect(f1.zMin).toBeCloseTo(2.0, 4);
    expect(f1.zMax).toBeCloseTo(3.0, 4);
    expect(f1.isThrough).toBe(false);
    expect(f1.stepDescription).toBe(
      'Cutout 4" x 1" 1/2" deep at 2" from right, 1/2" from front (top face)',
    );

    // Trailing piece has identical relative feature coordinates
    const f2 = pTrailing.joineryFeatures![0];
    expect(f2.xMax - f2.xMin).toBeCloseTo(4, 4);
    expect(f2.zMin).toBeCloseTo(2.0, 4);
    expect(f2.zMax).toBeCloseTo(3.0, 4);
    expect(f2.stepDescription).toBe(f1.stepDescription);
  });

  it('emits clear diagnostics for invalid joinery syntax, missing active piece, miss warnings, and total-removal errors', () => {
    // Missing active piece
    const noActive = parseCutScript(`
      dado 4" width 3/4" depth 3/8"
      groove 1/4" width 1/4" depth 3/8"
      cutout x 0" z 0" size 2" 1"
    `);
    expect(noActive.diagnostics).toHaveLength(3);
    expect(noActive.diagnostics.every((d) => /requires an active piece/i.test(d.message))).toBe(true);

    // Syntax / domain errors
    const syntaxErrs = parseCutScript(`
      stock 2x4 4'
      dado -1" width 3/4" depth 3/8"
      dado 4" width 0" depth 3/8"
      dado 4" width 3/4" depth 3/8" miter 85
      groove 1/4" width 1/4" depth -1/8"
      cutout x 0" z 0" size 2"
      cutout x 0" z 0" size 2" 1" depth 0"
    `);
    expect(syntaxErrs.diagnostics).toHaveLength(6);

    // Runtime warning (cut misses piece) & runtime error (removes entire piece)
    const runtimeRes = evaluateCutScript(`
      stock 2x4 2'
      crosscut 12" as test_part
      select test_part
      dado 20" width 1" depth 1/2"
      cutout x 0" z 0" size 12" 3 1/2"
    `);
    expect(runtimeRes.diagnostics).toHaveLength(2);
    expect(runtimeRes.diagnostics[0].severity).toBe('warning');
    expect(runtimeRes.diagnostics[0].message).toMatch(/misses the piece/i);
    expect(runtimeRes.diagnostics[1].severity).toBe('error');
    expect(runtimeRes.diagnostics[1].message).toMatch(/removes entire piece/i);
  });

  it('maps non-through roll 90 to back edge (z in [0, d]), roll 270 to front edge (z in [W-d, W]), and sizes rolled cutPlanes accurately', () => {
    const script = `
      stock 2x4 6'
      crosscut 24" as back_edge_dado
      crosscut 24" as front_edge_dado

      select back_edge_dado
      roll 90
      dado 10" width 2" depth 1"
      groove 1/4" width 1/2" depth 3/4"

      select front_edge_dado
      roll 270
      dado 10" width 2" depth 1"
    `;
    const res = evaluateCutScript(script, 0.125);
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    const backPart = res.parts.get('back_edge_dado')!;
    const frontPart = res.parts.get('front_edge_dado')!;

    // Roll 90 carves from stock -Z (back edge, z in [0, 1])
    const fBackDado = backPart.joineryFeatures![0];
    expect(fBackDado.zMin).toBeCloseTo(0, 4);
    expect(fBackDado.zMax).toBeCloseTo(1, 4);
    expect(fBackDado.stepDescription).toContain('back edge (after Roll 90 deg)');

    // Roll 270 carves from stock +Z (front edge, z in [2.5, 3.5])
    const fFrontDado = frontPart.joineryFeatures![0];
    expect(fFrontDado.zMin).toBeCloseTo(2.5, 4);
    expect(fFrontDado.zMax).toBeCloseTo(3.5, 4);
    expect(fFrontDado.stepDescription).toContain('front edge (after Roll 270 deg)');

    // Rolled dado CutPlaneMeta (n=(1,0,0), u=(0,0,-1) -> Z, v=(0,1,0) -> Y): width=depth(1"), height=thickness(1.5")
    const backDadoPlane = res.cutPlanes.find((cp) => cp.lineNumber === 8)!;
    expect(backDadoPlane.size.width).toBeCloseTo(1, 4);
    expect(backDadoPlane.size.height).toBeCloseTo(1.5, 4);

    // Rolled groove CutPlaneMeta (n=(0,1,0), u=(0,0,1) -> Z, v=(1,0,0) -> X): width=depth(0.75"), height=length(24")
    const backGroovePlane = res.cutPlanes.find((cp) => cp.lineNumber === 9)!;
    expect(backGroovePlane.size.width).toBeCloseTo(0.75, 4);
    expect(backGroovePlane.size.height).toBeCloseTo(24, 4);
  });
});

describe('Plywood sheet goods syntax (`stock plywood`)', () => {
  it('parses default 4\'x8\', explicit <W>x<L>, fractional 1/32" thicknesses, expressions, and `as <name>`', () => {
    const script = `
      ply_t = 3/4"
      stock plywood 3/4"
      crosscut 30" as default_panel

      stock plywood 1/4" 2'x4'
      rip 23" as _s1, _
      select _s1
      crosscut 33 1/2" as back_panel

      stock plywood 1/2" 5'×5'
      crosscut 40" as birch_panel

      stock plywood 23/32" as panel

      stock plywood ply_t 24"x48" as var_sheet
    `;

    const parsed = parseCutScript(script);
    expect(parsed.diagnostics).toEqual([]);
    const stockStmts = parsed.statements.filter((s) => s.kind === 'stock');
    expect(stockStmts).toHaveLength(5);

    expect(stockStmts[0]).toMatchObject({
      kind: 'stock',
      length: 96,
      name: undefined,
      profile: {
        label: '3/4" plywood',
        thickness: 0.75,
        width: 48,
        isNominal: false,
        material: 'plywood',
      },
    });
    expect(stockStmts[1]).toMatchObject({
      kind: 'stock',
      length: 48,
      profile: {
        label: '1/4" plywood',
        thickness: 0.25,
        width: 24,
        isNominal: false,
        material: 'plywood',
      },
    });
    expect(stockStmts[2]).toMatchObject({
      kind: 'stock',
      length: 60,
      profile: {
        label: '1/2" plywood',
        thickness: 0.5,
        width: 60,
        isNominal: false,
        material: 'plywood',
      },
    });
    expect(stockStmts[3]).toMatchObject({
      kind: 'stock',
      length: 96,
      name: 'panel',
      profile: {
        label: '23/32" plywood',
        thickness: 23 / 32,
        width: 48,
        isNominal: false,
        material: 'plywood',
      },
    });
    expect(stockStmts[4]).toMatchObject({
      kind: 'stock',
      length: 48,
      name: 'var_sheet',
      profile: {
        label: '3/4" plywood',
        thickness: 0.75,
        width: 24,
        isNominal: false,
        material: 'plywood',
      },
    });

    const evalRes = evaluateCutScript(script, 0.125);
    expect(evalRes.diagnostics).toEqual([]);

    const panel = evalRes.parts.get('panel')!;
    expect(panel.stockProfile.material).toBe('plywood');
    expect(panel.stockProfile.isNominal).toBe(false);
    expect(panel.dimensions.thickness).toBeCloseTo(23 / 32, 6);
    expect(panel.dimensions.width).toBeCloseTo(48, 6);
    expect(panel.dimensions.length).toBeCloseTo(96, 6);
    expect(panel.stockLength).toBeCloseTo(96, 6);

    const backPanel = evalRes.parts.get('back_panel')!;
    expect(backPanel.stockProfile.material).toBe('plywood');
    expect(backPanel.stockProfile.width).toBeCloseTo(24, 6);
    expect(backPanel.stockLength).toBeCloseTo(48, 6);
    expect(backPanel.dimensions.thickness).toBeCloseTo(0.25, 6);
    expect(backPanel.dimensions.width).toBeCloseTo(23, 6);
    expect(backPanel.dimensions.length).toBeCloseTo(33.5, 6);
  });

  it('keeps `plywood` usable as a variable or part name outside `stock plywood`', () => {
    const script = `
      plywood = 3/4"
      stock plywood plywood 2'x4' as shelf
    `;
    const evalRes = evaluateCutScript(script, 0.125);
    expect(evalRes.diagnostics).toEqual([]);
    expect(evalRes.parts.get('shelf')?.dimensions.thickness).toBeCloseTo(0.75, 6);
    expect(evalRes.parts.get('shelf')?.stockProfile.material).toBe('plywood');
  });

  it('reports clear errors for invalid `stock plywood` declarations', () => {
    const badLines = [
      'stock plywood',
      'stock plywood 0"',
      'stock plywood -1/4"',
      "stock plywood 4'x8'",
      "stock plywood 3/4\" 0'x8'",
      "stock plywood 3/4\" 4'x-2'",
      'stock plywood 3/4" 4\'xbad',
      'stock plywood 3/4" as',
      'stock plywood 3/4" as a b',
    ];
    for (const line of badLines) {
      const parsed = parseCutScript(line);
      expect(parsed.diagnostics, `Expected error for "${line}"`).toHaveLength(1);
      expect(parsed.diagnostics[0].severity).toBe('error');
      expect(parsed.diagnostics[0].lineNumber).toBe(1);
    }
  });
});
