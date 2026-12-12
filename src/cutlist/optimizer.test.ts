import { describe, expect, it } from 'vitest';
import { evaluateCutScript, SAWHORSE_DSL } from '../dsl/evaluator';
import type { ConvexPart, CutListResult, Face, PartInstance, StockProfile, Vec3 } from '../types';
import {
  FIT_EPSILON,
  computeProjectedKerf,
  extractEndCuts,
  extractTopDownOutline,
  formatBoardLengthLabel,
  formatEndCutLabel,
  formatInchesFraction,
  optimizeCutList,
} from './optimizer';

const STOCK_2X4: StockProfile = {
  label: '2x4',
  thickness: 1.5,
  width: 3.5,
  isNominal: true,
};

const STOCK_1X6: StockProfile = {
  label: '1x6',
  thickness: 0.75,
  width: 5.5,
  isNominal: true,
};

function cutNormal(miterDeg: number, bevelDeg: number, side: 'left' | 'right'): Vec3 {
  const a = (miterDeg * Math.PI) / 180;
  const b = (bevelDeg * Math.PI) / 180;
  const sign = side === 'right' ? 1 : -1;
  return {
    x: sign * Math.cos(a) * Math.cos(b),
    y: sign * Math.sin(b),
    z: sign * -Math.sin(a) * Math.cos(b),
  };
}

function makeFace(
  id: string,
  normal: Vec3,
  origin: 'stock' | 'cut',
  miterDeg = 0,
  bevelDeg = 0,
  kind: 'crosscut' | 'rip' | 'trim' = 'crosscut',
): Face {
  return {
    id,
    normal,
    vertices: [
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 0, y: 1, z: 0 },
    ],
    centroid: { x: 0, y: 0, z: 0 },
    origin,
    ...(origin === 'cut'
      ? {
          cutMeta: {
            lineNumber: 1,
            kind,
            miterDeg,
            bevelDeg,
          },
        }
      : {}),
  };
}

interface MakePartOptions {
  id: string;
  length: number;
  stock?: StockProfile;
  width?: number;
  thickness?: number;
  left?: { miterDeg?: number; bevelDeg?: number; origin?: 'stock' | 'cut' };
  right?: { miterDeg?: number; bevelDeg?: number; origin?: 'stock' | 'cut' };
  discarded?: boolean;
}

function makePart(opts: MakePartOptions): ConvexPart {
  const stock = opts.stock ?? STOCK_2X4;
  const width = opts.width ?? stock.width;
  const thickness = opts.thickness ?? stock.thickness;
  const leftOrigin = opts.left?.origin ?? (opts.left?.miterDeg || opts.left?.bevelDeg ? 'cut' : 'stock');
  const rightOrigin =
    opts.right?.origin ?? (opts.right?.miterDeg || opts.right?.bevelDeg ? 'cut' : 'stock');

  const leftMiter = opts.left?.miterDeg ?? 0;
  const leftBevel = opts.left?.bevelDeg ?? 0;
  const rightMiter = opts.right?.miterDeg ?? 0;
  const rightBevel = opts.right?.bevelDeg ?? 0;

  const faces: Face[] = [
    makeFace('top', { x: 0, y: 1, z: 0 }, 'stock'),
    makeFace('bottom', { x: 0, y: -1, z: 0 }, 'stock'),
    makeFace('front', { x: 0, y: 0, z: 1 }, width < stock.width ? 'cut' : 'stock', 0, 0, 'rip'),
    makeFace('back', { x: 0, y: 0, z: -1 }, 'stock'),
    makeFace('left', cutNormal(leftMiter, leftBevel, 'left'), leftOrigin, leftMiter, leftBevel),
    makeFace('right', cutNormal(rightMiter, rightBevel, 'right'), rightOrigin, rightMiter, rightBevel),
  ];

  return {
    id: opts.id,
    stockProfile: stock,
    faces,
    dimensions: {
      length: opts.length,
      thickness,
      width,
    },
    previewTransform: {
      stockCenter: { x: opts.length / 2, y: thickness / 2, z: width / 2 },
      explodeOffset: { x: 0, y: 0, z: 0 },
    },
    discarded: opts.discarded,
  };
}

function makeInstances(partId: string, count: number, startIdx = 1): PartInstance[] {
  const result: PartInstance[] = [];
  for (let i = 0; i < count; i++) {
    result.push({
      id: `${partId}-inst-${startIdx + i}`,
      label: `${partId} #${startIdx + i}`,
      partId,
      position: [0, 0, 0],
      quaternion: [0, 0, 0, 1],
    });
  }
  return result;
}

function assertPackingInvariants(
  result: CutListResult,
  expectedInstanceIds: string[],
  kerf: number,
): void {
  const seenInstanceIds: string[] = [];

  for (let b = 0; b < result.boards.length; b++) {
    const board = result.boards[b];
    expect(board.boardIndex).toBe(b + 1);
    expect(board.segments.length).toBeGreaterThan(0);
    expect(board.usedLength).toBeGreaterThan(0);
    expect(board.usedLength).toBeLessThanOrEqual(board.boardLength + FIT_EPSILON);
    expect(board.offcutLength).toBeGreaterThanOrEqual(0);
    expect(board.usedLength + board.offcutLength).toBeCloseTo(board.boardLength, 3);
    expect(board.yieldPercent).toBeGreaterThan(0);
    expect(board.yieldPercent).toBeLessThanOrEqual(100);

    for (let i = 0; i < board.segments.length; i++) {
      const seg = board.segments[i];
      if (seg.instanceId) {
        seenInstanceIds.push(seg.instanceId);
      }
      expect(seg.end - seg.start).toBeCloseTo(seg.cutLength, 4);
      expect(seg.end).toBeLessThanOrEqual(board.boardLength + FIT_EPSILON);

      if (i === 0) {
        expect(seg.start).toBe(0);
      } else {
        const prev = board.segments[i - 1];
        const expectedKerf = Math.max(
          computeProjectedKerf(kerf, prev.rightEnd),
          computeProjectedKerf(kerf, seg.leftEnd),
        );
        expect(prev.kerfAfter).toBeCloseTo(expectedKerf, 4);
        expect(seg.start).toBeCloseTo(prev.end + prev.kerfAfter, 4);
        expect(seg.start).toBeGreaterThanOrEqual(prev.end - 1e-5);
      }
    }
  }

  expect(seenInstanceIds.sort()).toEqual(expectedInstanceIds.slice().sort());
}

describe('cutlist formatting & kerf helpers', () => {
  it('formats fractional inches and board lengths cleanly', () => {
    expect(formatInchesFraction(1.5)).toBe('1 1/2"');
    expect(formatInchesFraction(0.125)).toBe('1/8"');
    expect(formatInchesFraction(3.5)).toBe('3 1/2"');
    expect(formatInchesFraction(32)).toBe('32"');

    expect(formatBoardLengthLabel(96)).toBe(`8'-0"`);
    expect(formatBoardLengthLabel(120)).toBe(`10'-0"`);
    expect(formatBoardLengthLabel(144)).toBe(`12'-0"`);
    expect(formatBoardLengthLabel(168)).toBe(`14'-0"`);
    expect(formatBoardLengthLabel(192)).toBe(`16'-0"`);
    expect(formatBoardLengthLabel(200)).toBe(`16'-8"`);
  });

  it('computes conservative projected X-kerf k / (cos a * cos b)', () => {
    expect(computeProjectedKerf(0.125, { miterDeg: 0, bevelDeg: 0 })).toBeCloseTo(0.125, 6);
    // 45° miter with 1/8" kerf -> 0.125 / cos(45°) = 0.176777" (~0.177")
    expect(computeProjectedKerf(0.125, { miterDeg: 45, bevelDeg: 0 })).toBeCloseTo(0.176777, 5);
    // Compound 30° miter + 30° bevel -> 0.125 / (cos 30° * cos 30°) = 0.125 / 0.75 = 0.166667"
    expect(computeProjectedKerf(0.125, { miterDeg: 30, bevelDeg: 30 })).toBeCloseTo(0.166667, 5);
    expect(computeProjectedKerf(0, { miterDeg: 45, bevelDeg: 30 })).toBe(0);
  });

  it('formats shop-readable end-cut notation and prefers cut faces with largest |normal.x|', () => {
    expect(formatEndCutLabel(0, 0)).toEqual({
      miterDeg: 0,
      bevelDeg: 0,
      isSquare: true,
      label: 'Square',
    });
    expect(formatEndCutLabel(15, 0).label).toBe('15° miter');
    expect(formatEndCutLabel(0, 30).label).toBe('30° bevel');
    expect(formatEndCutLabel(15, 10).label).toBe('15° miter / 10° bevel');

    const part = makePart({
      id: 'compound_leg',
      length: 32,
      left: { origin: 'stock' },
      right: { miterDeg: 15, bevelDeg: 10, origin: 'cut' },
    });
    // Add a competing stock face with larger |normal.x| on the right to prove cut face is preferred,
    // plus a second cut face with smaller |normal.x| to prove largest |normal.x| among cut faces wins.
    part.faces.push(makeFace('stock-right', { x: 1, y: 0, z: 0 }, 'stock'));
    part.faces.push(makeFace('shallow-cut-right', cutNormal(60, 0, 'right'), 'cut', 60, 0));

    const { leftEnd, rightEnd } = extractEndCuts(part);
    expect(leftEnd.isSquare).toBe(true);
    expect(leftEnd.label).toBe('Square');
    expect(rightEnd.miterDeg).toBe(15);
    expect(rightEnd.bevelDeg).toBe(10);
    expect(rightEnd.label).toBe('15° miter / 10° bevel');
  });

  it('derives end-cut angles from face normal if origin === cut lacks cutMeta', () => {
    const part = makePart({ id: 'derived', length: 24 });
    part.faces = part.faces.filter((f) => f.id !== 'right');
    part.faces.push({
      id: 'right-nometa',
      normal: cutNormal(45, 0, 'right'),
      vertices: [
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        { x: 0, y: 1, z: 0 },
      ],
      centroid: { x: 0, y: 0, z: 0 },
      origin: 'cut',
    });

    const { rightEnd } = extractEndCuts(part);
    expect(rightEnd.miterDeg).toBeCloseTo(45, 1);
    expect(rightEnd.bevelDeg).toBeCloseTo(0, 1);
    expect(rightEnd.label).toBe('45° miter');
  });
});

describe('optimizeCutList — core 1D kerf-aware packing', () => {
  it('handles empty assembly cleanly', () => {
    const parts = new Map<string, ConvexPart>([
      ['unused_leg', makePart({ id: 'unused_leg', length: 32 })],
    ]);
    const result = optimizeCutList(parts, [], 0.125);

    expect(result.boards).toEqual([]);
    expect(result.bom).toEqual([]);
    expect(result.schedule).toEqual([]);
    expect(result.totalPartLength).toBe(0);
    expect(result.totalBoardLength).toBe(0);
    expect(result.overallYieldPercent).toBe(0);
    expect(result.warnings).toEqual([]);
  });

  it('ignores uninstantiated parts and warns gracefully on orphaned instances', () => {
    const parts = new Map<string, ConvexPart>([
      ['used', makePart({ id: 'used', length: 30 })],
      ['unused', makePart({ id: 'unused', length: 40 })],
    ]);
    const instances: PartInstance[] = [
      ...makeInstances('used', 2),
      ...makeInstances('missing_part', 2),
    ];

    const result = optimizeCutList(parts, instances, 0.125);
    expect(result.boards).toHaveLength(1);
    expect(result.schedule).toHaveLength(1);
    expect(result.schedule[0].partId).toBe('used');
    expect(result.schedule[0].quantity).toBe(2);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('missing_part');
  });

  it('proves 8-foot Branch-and-Bound optimality on a BFD-suboptimal instance', () => {
    // Greedy BFD puts [40, 39] on board 1 and [36, 28, 27] on board 2, spilling 20 onto board 3.
    // Optimal packing uses exactly 2 boards: [40, 28, 27] = 95.25" and [39, 36, 20] = 95.25".
    const lengths = [40, 39, 36, 28, 27, 20];
    const parts = new Map<string, ConvexPart>();
    const instances: PartInstance[] = [];
    for (const len of lengths) {
      const id = `p${len}`;
      parts.set(id, makePart({ id, length: len }));
      instances.push(...makeInstances(id, 1));
    }

    const result = optimizeCutList(parts, instances, 0.125);

    expect(result.boards).toHaveLength(2);
    expect(result.totalBoardLength).toBe(192);
    expect(result.boards.every((b) => b.boardLength === 96)).toBe(true);
    assertPackingInvariants(
      result,
      instances.map((i) => i.id),
      0.125,
    );
  });

  it('spills 3 x 32" + 2 x 1/8" kerf = 96.25" onto 2 eight-foot boards with exact coordinates', () => {
    const parts = new Map<string, ConvexPart>([['leg', makePart({ id: 'leg', length: 32 })]]);
    const instances = makeInstances('leg', 3);

    const result = optimizeCutList(parts, instances, 0.125);

    expect(result.boards).toHaveLength(2);
    expect(result.totalBoardLength).toBe(192);
    expect(result.totalPartLength).toBe(96);
    expect(result.overallYieldPercent).toBeCloseTo(50, 4);
    expect(result.bom).toEqual([
      {
        stockLabel: '2x4',
        boardLength: 96,
        boardLengthLabel: `8'-0"`,
        quantity: 2,
      },
    ]);

    // Board 1: two 32" segments + two 0.125" kerfs (inter-piece + trailing) = 64.25" used, 31.75" offcut
    const b1 = result.boards[0];
    expect(b1.segments).toHaveLength(2);
    expect(b1.segments[0].start).toBe(0);
    expect(b1.segments[0].end).toBe(32);
    expect(b1.segments[0].kerfAfter).toBe(0.125);
    expect(b1.segments[1].start).toBe(32.125);
    expect(b1.segments[1].end).toBe(64.125);
    expect(b1.segments[1].kerfAfter).toBe(0.125);
    expect(b1.usedLength).toBe(64.25);
    expect(b1.offcutLength).toBe(31.75);

    // Board 2: one 32" segment + trailing 0.125" kerf = 32.125" used, 63.875" offcut
    const b2 = result.boards[1];
    expect(b2.segments).toHaveLength(1);
    expect(b2.segments[0].start).toBe(0);
    expect(b2.segments[0].end).toBe(32);
    expect(b2.segments[0].kerfAfter).toBe(0.125);
    expect(b2.usedLength).toBe(32.125);
    expect(b2.offcutLength).toBe(63.875);

    assertPackingInvariants(
      result,
      instances.map((i) => i.id),
      0.125,
    );
  });

  it('enforces 45-degree projected kerf (0.177") when square kerf would have fit', () => {
    // 2 x 47.92" + 0.125" = 95.965" (fits 1 board if square)
    // 2 x 47.92" + 0.17678" = 96.01678" (spills to 2 boards at 45° miter!)
    const squareParts = new Map<string, ConvexPart>([
      ['sq', makePart({ id: 'sq', length: 47.92 })],
    ]);
    const squareRes = optimizeCutList(squareParts, makeInstances('sq', 2), 0.125);
    expect(squareRes.boards).toHaveLength(1);

    const miterParts = new Map<string, ConvexPart>([
      [
        'miter45',
        makePart({
          id: 'miter45',
          length: 47.92,
          left: { miterDeg: 45, origin: 'cut' },
          right: { miterDeg: 45, origin: 'cut' },
        }),
      ],
    ]);
    const miterInstances = makeInstances('miter45', 2);
    const miterRes = optimizeCutList(miterParts, miterInstances, 0.125);

    expect(miterRes.boards).toHaveLength(2);
    // Trailing kerf on each 45° cut is 0.17678"
    expect(miterRes.boards[0].segments[0].kerfAfter).toBeCloseTo(0.17678, 4);
    assertPackingInvariants(
      miterRes,
      miterInstances.map((i) => i.id),
      0.125,
    );
  });

  it('packs [100", 40"] onto a single 12-foot (144") board instead of 10\' + 8\'', () => {
    const parts = new Map<string, ConvexPart>([
      ['long_beam', makePart({ id: 'long_beam', length: 100 })],
      ['short_rail', makePart({ id: 'short_rail', length: 40 })],
    ]);
    const instances = [...makeInstances('long_beam', 1), ...makeInstances('short_rail', 1)];

    const result = optimizeCutList(parts, instances, 0.125);

    expect(result.boards).toHaveLength(1);
    expect(result.boards[0].boardLength).toBe(144);
    expect(result.boards[0].isCustomLength).toBe(false);
    expect(result.totalBoardLength).toBe(144);
    expect(result.bom).toEqual([
      {
        stockLabel: '2x4',
        boardLength: 144,
        boardLengthLabel: `12'-0"`,
        quantity: 1,
      },
    ]);
    assertPackingInvariants(
      result,
      instances.map((i) => i.id),
      0.125,
    );
  });

  it('minimizes total linear inches across mixed oversized + 8-foot boards', () => {
    // [100", 90", 30"]:
    // Optimal: [100", 30"] on 12' (144") + [90"] on 8' (96") = 240" (2 boards)
    // Worse:   [100", 90"] on 16' (192") + [30"] on 8' (96") = 288" (2 boards)
    const parts = new Map<string, ConvexPart>([
      ['p100', makePart({ id: 'p100', length: 100 })],
      ['p90', makePart({ id: 'p90', length: 90 })],
      ['p30', makePart({ id: 'p30', length: 30 })],
    ]);
    const instances = [
      ...makeInstances('p100', 1),
      ...makeInstances('p90', 1),
      ...makeInstances('p30', 1),
    ];

    const result = optimizeCutList(parts, instances, 0.125);
    expect(result.boards).toHaveLength(2);
    expect(result.totalBoardLength).toBe(240);
    expect(result.boards.map((b) => b.boardLength).sort((a, b) => a - b)).toEqual([96, 144]);
    assertPackingInvariants(
      result,
      instances.map((i) => i.id),
      0.125,
    );
  });

  it('handles > 192" parts with Math.ceil(cutLength) custom-length board and warning', () => {
    const parts = new Map<string, ConvexPart>([
      ['ridge_beam', makePart({ id: 'ridge_beam', length: 200.5 })],
    ]);
    const instances = makeInstances('ridge_beam', 1);

    const result = optimizeCutList(parts, instances, 0.125);
    expect(result.boards).toHaveLength(1);
    expect(result.boards[0].boardLength).toBe(201);
    expect(result.boards[0].isCustomLength).toBe(true);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings[0]).toContain('ridge_beam');
    expect(result.bom[0].isCustomLength).toBe(true);
  });

  it('honors epsilon = 1e-4" exact-fit tolerance without false spill or trailing kerf', () => {
    // 2 x 47.93752 + 0.125 = 96.00004" <= 96 + 1e-4 -> fits 1 board, 0 offcut, 0 trailing kerf
    const exactParts = new Map<string, ConvexPart>([
      ['exact', makePart({ id: 'exact', length: 47.93752 })],
    ]);
    const exactRes = optimizeCutList(exactParts, makeInstances('exact', 2), 0.125);
    expect(exactRes.boards).toHaveLength(1);
    expect(exactRes.boards[0].boardLength).toBe(96);
    expect(exactRes.boards[0].offcutLength).toBe(0);
    expect(exactRes.boards[0].segments[1].kerfAfter).toBe(0);

    // 2 x 47.9376 + 0.125 = 96.0002" > 96 + 1e-4 -> spills to 2 boards
    const overParts = new Map<string, ConvexPart>([
      ['over', makePart({ id: 'over', length: 47.9376 })],
    ]);
    const overRes = optimizeCutList(overParts, makeInstances('over', 2), 0.125);
    expect(overRes.boards).toHaveLength(2);
  });

  it('strictly separates ripped groups from full-width stock (no multi-lane rip nesting)', () => {
    const parts = new Map<string, ConvexPart>([
      ['full_rail', makePart({ id: 'full_rail', length: 30, stock: STOCK_2X4, width: 3.5 })],
      ['ripped_strip', makePart({ id: 'ripped_strip', length: 30, stock: STOCK_2X4, width: 1.5 })],
      ['gusset', makePart({ id: 'gusset', length: 10, stock: STOCK_1X6, width: 5.5 })],
    ]);
    const instances = [
      ...makeInstances('full_rail', 2),
      ...makeInstances('ripped_strip', 2),
      ...makeInstances('gusset', 2),
    ];

    const result = optimizeCutList(parts, instances, 0.125);

    expect(result.boards).toHaveLength(3);
    const headers = result.boards.map((b) => b.headerLabel);
    expect(headers).toContain('2x4');
    expect(headers).toContain('2x4 (rip to 1 1/2")');
    expect(headers).toContain('1x6');

    const rippedBoard = result.boards.find((b) => b.rippedWidth === 1.5)!;
    expect(rippedBoard.groupKey).toBe('2x4@1.5');
    expect(rippedBoard.segments.every((s) => s.partId === 'ripped_strip')).toBe(true);

    const rippedBom = result.bom.find((e) => e.rippedNote === 'rip to 1 1/2"');
    expect(rippedBom).toBeDefined();
    expect(rippedBom?.quantity).toBe(1);
    expect(rippedBom?.stockLabel).toBe('2x4');

    assertPackingInvariants(
      result,
      instances.map((i) => i.id),
      0.125,
    );
  });

  it('keeps a double-mitered triangle narrower than stock width in the unripped group when no rip cut exists', () => {
    // Mirrors SAWHORSE_DSL 1x6 gusset: crosscut 10" miter 45 + trim left 0" miter -45.
    // The two 45° miters meet at a 5.0" apex (< 5.5" 1x6 stock width) without any rip cut.
    const triangleGusset: ConvexPart = {
      id: 'gusset',
      stockProfile: STOCK_1X6,
      faces: [
        makeFace('top', { x: 0, y: 1, z: 0 }, 'stock'),
        makeFace('bottom', { x: 0, y: -1, z: 0 }, 'stock'),
        makeFace('back', { x: 0, y: 0, z: -1 }, 'stock'),
        makeFace('left', cutNormal(-45, 0, 'left'), 'cut', -45, 0, 'trim'),
        makeFace('right', cutNormal(45, 0, 'right'), 'cut', 45, 0, 'crosscut'),
      ],
      dimensions: {
        length: 10,
        thickness: 0.75,
        width: 5.0,
      },
      previewTransform: {
        stockCenter: { x: 5, y: 0.375, z: 2.5 },
        explodeOffset: { x: 0, y: 0, z: 0 },
      },
    };
    const fullWidth1x6 = makePart({ id: 'apron', length: 24, stock: STOCK_1X6, width: 5.5 });

    const parts = new Map<string, ConvexPart>([
      ['gusset', triangleGusset],
      ['apron', fullWidth1x6],
    ]);
    const instances = [...makeInstances('gusset', 2), ...makeInstances('apron', 1)];

    const result = optimizeCutList(parts, instances, 0.125);

    // Both gussets and apron must pack onto a single unripped 1x6 8' board
    expect(result.boards).toHaveLength(1);
    expect(result.boards[0].groupKey).toBe('1x6');
    expect(result.boards[0].headerLabel).toBe('1x6');
    expect(result.boards[0].rippedWidth).toBeUndefined();
    expect(result.bom).toEqual([
      {
        stockLabel: '1x6',
        boardLength: 96,
        boardLengthLabel: `8'-0"`,
        quantity: 1,
      },
    ]);

    const gussetRow = result.schedule.find((r) => r.partId === 'gusset')!;
    expect(gussetRow.rippedWidth).toBeUndefined();
    expect(gussetRow.endCutsLabel).toBe('-45° miter / 45° miter');

    assertPackingInvariants(
      result,
      instances.map((i) => i.id),
      0.125,
    );
  });

  it('completes adversarial n = 14 B&B within cutoff (< 50 ms) and handles n = 30 via BFD+2-opt', () => {
    // 14 distinct lengths designed to force deep branching in Branch-and-Bound
    const hardLengths = [
      31.1, 30.7, 29.9, 28.3, 27.7, 26.1, 25.3, 24.7, 23.9, 22.3, 21.7, 20.9, 19.3, 18.7,
    ];
    const parts14 = new Map<string, ConvexPart>();
    const instances14: PartInstance[] = [];
    for (let i = 0; i < hardLengths.length; i++) {
      const id = `h${i}`;
      parts14.set(id, makePart({ id, length: hardLengths[i] }));
      instances14.push(...makeInstances(id, 1));
    }

    const t0 = performance.now();
    const res14 = optimizeCutList(parts14, instances14, 0.125);
    const elapsed14 = performance.now() - t0;

    expect(elapsed14).toBeLessThan(50);
    // Sum = 350.6" -> at least 4 boards (4 * 96 = 384"), should pack tightly in 4 boards
    expect(res14.boards.length).toBeLessThanOrEqual(4);
    assertPackingInvariants(
      res14,
      instances14.map((i) => i.id),
      0.125,
    );

    // Larger group (n = 30 > 14): directly uses BFD + 2-opt
    const parts30 = new Map<string, ConvexPart>();
    const instances30: PartInstance[] = [];
    for (let i = 0; i < 30; i++) {
      const id = `b${i}`;
      const len = 15 + ((i * 17) % 45);
      parts30.set(id, makePart({ id, length: len }));
      instances30.push(...makeInstances(id, 1));
    }

    const t1 = performance.now();
    const res30 = optimizeCutList(parts30, instances30, 0.125);
    const elapsed30 = performance.now() - t1;

    expect(elapsed30).toBeLessThan(50);
    assertPackingInvariants(
      res30,
      instances30.map((i) => i.id),
      0.125,
    );
  });

  it('produces accurate BOM and Parts Schedule for the worked Sawhorse assembly', () => {
    const parts = new Map<string, ConvexPart>([
      [
        'leg',
        makePart({
          id: 'leg',
          length: 32,
          stock: STOCK_2X4,
          left: { miterDeg: 15, origin: 'cut' },
          right: { miterDeg: 15, origin: 'cut' },
        }),
      ],
      ['top_beam', makePart({ id: 'top_beam', length: 36, stock: STOCK_2X4 })],
      ['brace', makePart({ id: 'brace', length: 14, stock: STOCK_2X4 })],
      [
        'gusset',
        makePart({
          id: 'gusset',
          length: 10,
          stock: STOCK_1X6,
          left: { miterDeg: -45, origin: 'cut' },
          right: { miterDeg: 45, origin: 'cut' },
        }),
      ],
    ]);

    const instances = [
      ...makeInstances('leg', 4),
      ...makeInstances('top_beam', 1),
      ...makeInstances('brace', 2),
      ...makeInstances('gusset', 2),
    ];

    const result = optimizeCutList(parts, instances, 0.125);

    // 2x4 total part length = 4*32 + 36 + 2*14 = 192" -> with kerfs, needs 3 x 8' 2x4 boards
    // 1x6 total part length = 2*10 = 20" -> 1 x 8' 1x6 board
    expect(result.bom).toEqual([
      {
        stockLabel: '1x6',
        boardLength: 96,
        boardLengthLabel: `8'-0"`,
        quantity: 1,
      },
      {
        stockLabel: '2x4',
        boardLength: 96,
        boardLengthLabel: `8'-0"`,
        quantity: 3,
      },
    ]);

    const legRow = result.schedule.find((r) => r.partId === 'leg')!;
    expect(legRow.quantity).toBe(4);
    expect(legRow.endCutsLabel).toBe('15° miter / 15° miter');

    const topRow = result.schedule.find((r) => r.partId === 'top_beam')!;
    expect(topRow.endCutsLabel).toBe('Square');

    const gussetRow = result.schedule.find((r) => r.partId === 'gusset')!;
    expect(gussetRow.endCutsLabel).toBe('-45° miter / 45° miter');

    assertPackingInvariants(
      result,
      instances.map((i) => i.id),
      0.125,
    );
  });
});

describe('extractTopDownOutline — true 2D cut shapes & bevel creases', () => {
  it('extracts a 4-vertex rectangle for a square-cut part', () => {
    const evalRes = evaluateCutScript(SAWHORSE_DSL, 0.125);
    expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const brace = evalRes.parts.get('brace')!;
    const { outline, bevelLines } = extractTopDownOutline(brace);

    expect(outline).toBeDefined();
    expect(outline).toHaveLength(4);
    expect(bevelLines).toBeUndefined();

    const leftPts = outline!.filter((p) => Math.abs(p.x) < 1e-3).sort((a, b) => a.z - b.z);
    const rightPts = outline!.filter((p) => Math.abs(p.x - 14) < 1e-3).sort((a, b) => a.z - b.z);
    expect(leftPts).toHaveLength(2);
    expect(rightPts).toHaveLength(2);
    expect(leftPts[0].z).toBeCloseTo(0, 4);
    expect(leftPts[1].z).toBeCloseTo(1, 4);
    expect(rightPts[0].z).toBeCloseTo(0, 4);
    expect(rightPts[1].z).toBeCloseTo(1, 4);
  });

  it('extracts a \\ \\ leaning 4-vertex parallelogram for the Sawhorse leg (+15° / +15° miter)', () => {
    const evalRes = evaluateCutScript(SAWHORSE_DSL, 0.125);
    expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const leg = evalRes.parts.get('leg')!;
    const { outline, bevelLines } = extractTopDownOutline(leg);

    expect(outline).toBeDefined();
    expect(outline).toHaveLength(4);
    expect(bevelLines).toBeUndefined();

    const topPts = outline!.filter((p) => p.z < 0.1).sort((a, b) => a.x - b.x);
    const botPts = outline!.filter((p) => p.z > 0.9).sort((a, b) => a.x - b.x);
    expect(topPts).toHaveLength(2);
    expect(botPts).toHaveLength(2);

    // Both left and right edges lean `\` (topX < bottomX by width * tan(15°) ≈ 0.9378")
    const expectedShift = 3.5 * Math.tan((15 * Math.PI) / 180);
    expect(topPts[0].x).toBeCloseTo(0, 3);
    expect(botPts[0].x).toBeCloseTo(expectedShift, 3);
    expect(topPts[0].x).toBeLessThan(botPts[0].x);

    expect(botPts[1].x).toBeCloseTo(leg.dimensions.length, 3);
    expect(topPts[1].x).toBeCloseTo(leg.dimensions.length - expectedShift, 3);
    expect(topPts[1].x).toBeLessThan(botPts[1].x);
  });

  it('extracts an upward-pointing / \\ triangle for the Sawhorse 1x6 gusset (-45° / +45° miter)', () => {
    const evalRes = evaluateCutScript(SAWHORSE_DSL, 0.125);
    expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const gusset = evalRes.parts.get('gusset')!;
    const { outline, bevelLines } = extractTopDownOutline(gusset);

    expect(outline).toBeDefined();
    expect(outline).toHaveLength(3);
    expect(bevelLines).toBeUndefined();

    const sortedByZ = outline!.slice().sort((a, b) => a.z - b.z);
    const apex = sortedByZ[0];
    const base = sortedByZ.slice(1).sort((a, b) => a.x - b.x);

    // Apex sits centered at x = 5", 0.5" below the top of the 5.5" 1x6 board
    expect(apex.x).toBeCloseTo(5, 3);
    expect(apex.z).toBeCloseTo(0.5 / 5.5, 3);

    // Base sits flush on bottom edge (z = 1) from x = 0 to x = 10
    expect(base[0].x).toBeCloseTo(0, 3);
    expect(base[0].z).toBeCloseTo(1, 3);
    expect(base[1].x).toBeCloseTo(10, 3);
    expect(base[1].z).toBeCloseTo(1, 3);

    // Left edge leans `/` (baseLeft.x < apex.x) and right edge leans `\` (apex.x < baseRight.x)
    expect(base[0].x).toBeLessThan(apex.x);
    expect(apex.x).toBeLessThan(base[1].x);
  });

  it('extracts a 5-vertex chamfered pentagon for a negative-trim dog-ear chamfer', () => {
    const dsl = `
stock 2x4 4'
crosscut 24" as ear
select ear
trim left -2.5" miter 45
`;
    const evalRes = evaluateCutScript(dsl, 0.125);
    expect(evalRes.diagnostics).toEqual([]);
    const ear = evalRes.parts.get('ear')!;
    const { outline, bevelLines } = extractTopDownOutline(ear);

    expect(outline).toBeDefined();
    expect(outline).toHaveLength(5);
    expect(bevelLines).toBeUndefined();

    // Chamfer cuts 1" off one left corner of the 3.5" wide 2x4 while leaving a square stub on the left end
    const leftEdgePts = outline!.filter((p) => p.x < 1e-3);
    expect(leftEdgePts).toHaveLength(2);
    const rightEdgePts = outline!.filter((p) => Math.abs(p.x - 24) < 1e-3);
    expect(rightEdgePts).toHaveLength(2);
  });

  it('extracts a rectangular outline plus a vertical bevel crease line for a pure 45° bevel cut', () => {
    const dsl = `
stock 2x4 4'
crosscut 24" bevel 45 as beveled_rail
`;
    const evalRes = evaluateCutScript(dsl, 0.125);
    expect(evalRes.diagnostics).toEqual([]);
    const rail = evalRes.parts.get('beveled_rail')!;
    const { outline, bevelLines } = extractTopDownOutline(rail);

    expect(outline).toBeDefined();
    expect(outline).toHaveLength(4);
    expect(bevelLines).toBeDefined();
    expect(bevelLines).toHaveLength(1);

    // 2x4 thickness is 1.5"; 45° bevel creates a vertical inner crease at x = 24 - 1.5 = 22.5"
    const crease = bevelLines![0];
    expect(crease.x1).toBeCloseTo(22.5, 3);
    expect(crease.x2).toBeCloseTo(22.5, 3);
    expect(crease.z1).toBeCloseTo(0, 3);
    expect(crease.z2).toBeCloseTo(1, 3);

    // Also verify optimizeCutList attaches outline & bevelLines onto BoardCutSegment
    const cutList = optimizeCutList(evalRes.parts, makeInstances('beveled_rail', 1), 0.125);
    const seg = cutList.boards[0].segments[0];
    expect(seg.outline).toHaveLength(4);
    expect(seg.bevelLines).toHaveLength(1);
    expect(seg.bevelLines![0].x1).toBeCloseTo(22.5, 3);
  });
});

describe('BoardCutStep per-cut shop checklist generation', () => {
  it('emits every physical cut (including negative-offset trim) on the exact user example', () => {
    const dsl = `stock 2x4 8'
crosscut 12" miter -45 as a, rem
select a
trim right -1" miter 45
select rem
trim left 0" miter 45
crosscut 12" as b`;

    const evalRes = evaluateCutScript(dsl, 0.125);
    expect(evalRes.diagnostics).toEqual([]);

    // Verify evaluator populated side & distance on cutMeta for crosscut and negative trim
    const partA = evalRes.parts.get('a')!;
    const aCutMetas = partA.faces.filter((f) => f.origin === 'cut').map((f) => f.cutMeta);
    expect(aCutMetas).toContainEqual(
      expect.objectContaining({ kind: 'crosscut', side: 'right', distance: 12, miterDeg: -45 }),
    );
    expect(aCutMetas).toContainEqual(
      expect.objectContaining({ kind: 'trim', side: 'right', distance: -1, miterDeg: 45 }),
    );

    const partB = evalRes.parts.get('b')!;
    const bCutMetas = partB.faces.filter((f) => f.origin === 'cut').map((f) => f.cutMeta);
    expect(bCutMetas).toContainEqual(
      expect.objectContaining({ kind: 'trim', side: 'left', distance: 0, miterDeg: 45 }),
    );
    expect(bCutMetas).toContainEqual(
      expect.objectContaining({ kind: 'crosscut', side: 'right', distance: 12, miterDeg: 0 }),
    );

    // Primary end cuts must not let negative-offset trim override the -45° crosscut on `a`
    const aEnds = extractEndCuts(partA);
    expect(aEnds.leftEnd.isSquare).toBe(true);
    expect(aEnds.rightEnd.miterDeg).toBe(-45);

    const instances = [...makeInstances('a', 1), ...makeInstances('b', 1)];
    const cutList = optimizeCutList(evalRes.parts, instances, 0.125);
    expect(cutList.boards).toHaveLength(1);

    const board = cutList.boards[0];
    // `a` (10 3/4") stays FIRST before `b` (12") in exact stock order!
    expect(board.segments.map((s) => s.partId)).toEqual(['a', 'b']);

    const aSteps = board.steps.filter((s) => s.partId === 'a');
    expect(aSteps).toHaveLength(2);
    expect(aSteps[0].kind).toBe('crosscut');
    expect(aSteps[0].description).toContain('-45° miter');
    expect(aSteps[0].finishedPartId).toBeUndefined();
    expect(aSteps[1].kind).toBe('trim');
    expect(aSteps[1].description).toBe('Trim right -1" (45° miter)');
    expect(aSteps[1].finishedPartId).toBe('a');

    // `b` shares the -45° crosscut with `a` (so no redundant -45° left trim!),
    // emits ONLY its additional `trim left 0" miter 45`, then its finishing 12" square crosscut.
    const bSteps = board.steps.filter((s) => s.partId === 'b');
    expect(bSteps).toHaveLength(2);
    expect(bSteps[0].kind).toBe('trim');
    expect(bSteps[0].description).toBe('Trim left 0" (45° miter)');
    expect(bSteps[0].finishedPartId).toBeUndefined();
    expect(bSteps[1].kind).toBe('crosscut');
    expect(bSteps[1].description).toContain('12" long, Square');
    expect(bSteps[1].finishedPartId).toBe('b');

    // Exact 4 physical cuts on Board #1 in execution order
    expect(board.steps).toHaveLength(4);

    // Parts schedule notes the negative-offset trim cleanly
    const aRow = cutList.schedule.find((r) => r.partId === 'a')!;
    expect(aRow.endCutsLabel).toBe('Square / -45° miter (+right -1" 45°M)');
  });

  it('emits exact 2 steps for a single left-miter + square crosscut piece', () => {
    const dsl = `stock 2x4 8'
trim left 0" miter 45
crosscut 12" as b_clean`;

    const evalRes = evaluateCutScript(dsl, 0.125);
    expect(evalRes.diagnostics).toEqual([]);
    const cutList = optimizeCutList(evalRes.parts, makeInstances('b_clean', 1), 0.125);
    const steps = cutList.boards[0].steps;
    expect(steps).toEqual([
      {
        kind: 'trim',
        description: 'Trim left end at 0" (45° miter)',
        partId: 'b_clean',
      },
      {
        kind: 'crosscut',
        description: 'Crosscut at 12" (12" long, Square)',
        partId: 'b_clean',
        finishedPartId: 'b_clean',
      },
    ]);
  });

  it('preserves primary Square end and emits negative-offset left dog-ear trim step', () => {
    const dsl = `stock 2x4 4'
crosscut 24" as ear
select ear
trim left -2.5" miter 45`;

    const evalRes = evaluateCutScript(dsl, 0.125);
    expect(evalRes.diagnostics).toEqual([]);
    const ear = evalRes.parts.get('ear')!;
    const ends = extractEndCuts(ear);
    expect(ends.leftEnd.isSquare).toBe(true);
    expect(ends.rightEnd.isSquare).toBe(true);

    const cutList = optimizeCutList(evalRes.parts, makeInstances('ear', 1), 0.125);
    expect(cutList.boards[0].steps).toEqual([
      {
        kind: 'crosscut',
        description: 'Crosscut at 24" (24" long, Square)',
        partId: 'ear',
      },
      {
        kind: 'trim',
        description: 'Trim left -2 1/2" (45° miter)',
        partId: 'ear',
        finishedPartId: 'ear',
      },
    ]);
    expect(cutList.schedule[0].endCutsLabel).toBe('Square (+left -2 1/2" 45°M)');
  });

  it('emits board-level rip step, square-off step after angled piece, and use-full for uncut stock', () => {
    // 1. Ripped board
    const ripDsl = `stock 2x4 8'
rip 1.5" as _strip
select _strip
crosscut 24" as cleat`;
    const ripEval = evaluateCutScript(ripDsl, 0.125);
    const ripCutList = optimizeCutList(ripEval.parts, makeInstances('cleat', 1), 0.125);
    expect(ripCutList.boards[0].steps[0]).toEqual({
      kind: 'rip',
      description: 'Rip board to 1 1/2" wide',
      partId: '',
    });
    expect(ripCutList.boards[0].steps[0].finishedPartId).toBeUndefined();
    expect(ripCutList.boards[0].steps[1].finishedPartId).toBe('cleat');

    // 2. Square-off step when a square-ended piece follows an angled right-end piece
    const parts = new Map<string, ConvexPart>([
      [
        'angled',
        makePart({
          id: 'angled',
          length: 30,
          left: { miterDeg: 30, origin: 'cut' },
          right: { miterDeg: 30, origin: 'cut' },
        }),
      ],
      ['square_piece', makePart({ id: 'square_piece', length: 20 })],
    ]);
    const sqRes = optimizeCutList(
      parts,
      [...makeInstances('angled', 1), ...makeInstances('square_piece', 1)],
      0.125,
    );
    const sqSteps = sqRes.boards[0].steps;
    expect(sqSteps.map((s) => s.kind)).toEqual(['trim', 'crosscut', 'square', 'crosscut']);
    expect(sqSteps[0].finishedPartId).toBeUndefined();
    expect(sqSteps[1].finishedPartId).toBe('angled');
    expect(sqSteps[2].description).toMatch(/^Square left end at /);
    expect(sqSteps[2].finishedPartId).toBeUndefined();
    expect(sqSteps[3].finishedPartId).toBe('square_piece');

    // 3. Exact full-board uncut stock
    const fullParts = new Map<string, ConvexPart>([['full_beam', makePart({ id: 'full_beam', length: 96 })]]);
    const fullRes = optimizeCutList(fullParts, makeInstances('full_beam', 1), 0.125);
    expect(fullRes.boards[0].steps).toEqual([
      {
        kind: 'use-full',
        description: 'Use full board (96", no cuts)',
        partId: 'full_beam',
        finishedPartId: 'full_beam',
      },
    ]);
  });
});

describe('Stock-Unit grouping — indivisible stock commands & shared cuts', () => {
  const AB_CHEVRON_DSL = `stock 2x4 8'
crosscut 12" miter -45 as a, rem
select a
trim right -1" miter 45
select rem
trim left 0" miter 45
crosscut 12" as b`;

  it('keeps pieces from a single stock command in exact stock order with nested shared cuts (a before b)', () => {
    const evalRes = evaluateCutScript(AB_CHEVRON_DSL, 0.125);
    expect(evalRes.diagnostics).toEqual([]);

    const partA = evalRes.parts.get('a')!;
    const partB = evalRes.parts.get('b')!;
    expect(partA.dimensions.length).toBeCloseTo(10.75, 4);
    expect(partB.dimensions.length).toBeCloseTo(12, 4);

    // Deliberately pass `b` instances before `a` instances to verify stock-local X order wins
    const instances = [...makeInstances('b', 1), ...makeInstances('a', 1)];
    const cutList = optimizeCutList(evalRes.parts, instances, 0.125);

    expect(cutList.boards).toHaveLength(1);
    const board = cutList.boards[0];
    expect(board.segments.map((s) => s.partId)).toEqual(['a', 'b']);

    // Exact relative offset preserved: `b` nests diagonally against `a`'s -45° cut
    const [segA, segB] = board.segments;
    const expectedBOffset =
      partB.previewTransform.stockCenter.x -
      partB.dimensions.length / 2 -
      (partA.previewTransform.stockCenter.x - partA.dimensions.length / 2);
    expect(segA.start).toBe(0);
    expect(segA.end).toBeCloseTo(10.75, 4);
    expect(segA.kerfAfter).toBe(0);
    expect(segB.start).toBeCloseTo(expectedBOffset, 4);
    expect(segB.end).toBeCloseTo(expectedBOffset + 12, 4);
    expect(segB.kerfAfter).toBeCloseTo(0.125, 4);

    // Exact 4 shop steps: no redundant -45° left trim on `b`
    expect(board.steps).toHaveLength(4);
    expect(board.steps[0].kind).toBe('crosscut');
    expect(board.steps[0].description).toContain('-45° miter');
    expect(board.steps[1].description).toBe('Trim right -1" (45° miter)');
    expect(board.steps[1].finishedPartId).toBe('a');
    expect(board.steps[2].description).toBe('Trim left 0" (45° miter)');
    expect(board.steps[2].finishedPartId).toBeUndefined();
    expect(board.steps[3].kind).toBe('crosscut');
    expect(board.steps[3].description).toContain('12" long, Square');
    expect(board.steps[3].finishedPartId).toBe('b');
  });

  it('packs two copies of [a, b] onto ONE 8-foot board as [a, b, a, b] (never interleaved)', () => {
    const evalRes = evaluateCutScript(AB_CHEVRON_DSL, 0.125);
    expect(evalRes.diagnostics).toEqual([]);

    const instances = [...makeInstances('a', 2), ...makeInstances('b', 2)];
    const cutList = optimizeCutList(evalRes.parts, instances, 0.125);

    expect(cutList.boards).toHaveLength(1);
    const board = cutList.boards[0];
    expect(board.boardLength).toBe(96);
    expect(board.segments.map((s) => s.partId)).toEqual(['a', 'b', 'a', 'b']);

    // Second stock unit starts immediately after first unit's end + square inter-unit kerf (0.125")
    const unit0End = board.segments[1].end;
    expect(board.segments[1].kerfAfter).toBeCloseTo(0.125, 4);
    expect(board.segments[2].start).toBeCloseTo(unit0End + 0.125, 4);
    expect(board.segments[2].kerfAfter).toBe(0);
    expect(board.segments[3].start - board.segments[2].start).toBeCloseTo(
      board.segments[1].start - board.segments[0].start,
      4,
    );

    // Exact 8 steps (4 per [a, b] unit), no duplicate -45° left trims on either `b`
    expect(board.steps).toHaveLength(8);
    expect(board.steps.filter((s) => s.finishedPartId === 'a')).toHaveLength(2);
    expect(board.steps.filter((s) => s.finishedPartId === 'b')).toHaveLength(2);
    expect(board.steps.filter((s) => s.description.includes('Trim left end'))).toHaveLength(0);

    // All 4 instance IDs accounted for
    const seen = board.segments.map((s) => s.instanceId).sort();
    expect(seen).toEqual(instances.map((i) => i.id).sort());
  });

  it('keeps SAWHORSE_DSL stock 0 pieces together in stock order, shares the 15° miter, and compacts omitted gaps', () => {
    const evalRes = evaluateCutScript(SAWHORSE_DSL, 0.125);
    expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    const instances = [
      ...makeInstances('leg', 4),
      ...makeInstances('top_beam', 1),
      ...makeInstances('brace', 2),
      ...makeInstances('gusset', 2),
    ];
    const cutList = optimizeCutList(evalRes.parts, instances, 0.125);

    // Optimal BOM preserved: 1 x 8' 1x6 + 3 x 8' 2x4
    expect(cutList.bom).toEqual([
      {
        stockLabel: '1x6',
        boardLength: 96,
        boardLengthLabel: `8'-0"`,
        quantity: 1,
      },
      {
        stockLabel: '2x4',
        boardLength: 96,
        boardLengthLabel: `8'-0"`,
        quantity: 3,
      },
    ]);

    const boards2x4 = cutList.boards.filter((b) => b.stockProfile.label === '2x4');
    expect(boards2x4).toHaveLength(3);

    // Unit 0 board: exact stock order [leg, top_beam, brace] with shared 15° miter
    const unit0Board = boards2x4.find((b) => b.segments.some((s) => s.partId === 'top_beam'))!;
    expect(unit0Board.segments.map((s) => s.partId)).toEqual(['leg', 'top_beam', 'brace']);
    const [legSeg, topSeg, braceSeg] = unit0Board.segments;
    expect(legSeg.start).toBe(0);
    expect(legSeg.kerfAfter).toBe(0);
    expect(topSeg.start).toBeLessThan(legSeg.end); // Nested diagonally along shared 15° miter
    expect(topSeg.kerfAfter).toBeCloseTo(0.125, 4);
    expect(braceSeg.start).toBeCloseTo(topSeg.end + 0.125, 4);

    // `top_beam` shares leg's 15° miter crosscut -> only 1 step for top_beam (no redundant left trim!)
    const topSteps = unit0Board.steps.filter((s) => s.partId === 'top_beam');
    expect(topSteps).toHaveLength(1);
    expect(topSteps[0].kind).toBe('crosscut');
    expect(topSteps[0].finishedPartId).toBe('top_beam');

    // Unit 1 ([leg, brace] without top_beam) compacts the omitted 36" gap down to projected kerf
    // so it fits alongside Unit 2 ([leg]) on a single 8' board
    const unit1Board = boards2x4.find(
      (b) => b !== unit0Board && b.segments.some((s) => s.partId === 'brace'),
    )!;
    const legIdx = unit1Board.segments.findIndex((s) => s.partId === 'leg');
    const braceIdx = unit1Board.segments.findIndex((s) => s.partId === 'brace');
    expect(braceIdx).toBe(legIdx + 1);
    const expectedKerf = computeProjectedKerf(0.125, { miterDeg: 15, bevelDeg: 0 });
    expect(unit1Board.segments[braceIdx].start - unit1Board.segments[legIdx].end).toBeCloseTo(
      expectedKerf,
      4,
    );

    // Un-instantiated top_beam (only 1 leg + 1 brace in Assembly) also compacts the 36" air gap
    const partialRes = optimizeCutList(
      evalRes.parts,
      [...makeInstances('leg', 1), ...makeInstances('brace', 1)],
      0.125,
    );
    expect(partialRes.boards).toHaveLength(1);
    expect(partialRes.boards[0].segments.map((s) => s.partId)).toEqual(['leg', 'brace']);
    expect(partialRes.boards[0].usedLength).toBeLessThan(47);
  });

  it('packs multiple separate stock commands optimally onto 8-foot boards without splitting any stock unit', () => {
    const dsl = `
stock 2x4 8'
crosscut 15" as s0_short
crosscut 25" as s0_long

stock 2x4 8'
crosscut 12" as s1_short
crosscut 38" as s1_long

stock 2x4 8'
crosscut 20" as s2_first
crosscut 25" as s2_second
`;
    const evalRes = evaluateCutScript(dsl, 0.125);
    expect(evalRes.diagnostics).toEqual([]);

    const instances = [
      ...makeInstances('s0_short', 1),
      ...makeInstances('s0_long', 1),
      ...makeInstances('s1_short', 1),
      ...makeInstances('s1_long', 1),
      ...makeInstances('s2_first', 1),
      ...makeInstances('s2_second', 1),
    ];

    const cutList = optimizeCutList(evalRes.parts, instances, 0.125);

    // Stock 0 (40.125") + Stock 1 (50.125") = 90.375" fit on Board 1; Stock 2 (45.125") on Board 2
    expect(cutList.boards).toHaveLength(2);
    expect(cutList.boards.every((b) => b.boardLength === 96)).toBe(true);

    // Verify no stock unit was split across boards and every unit preserved its exact internal order
    const boardPartLists = cutList.boards.map((b) => b.segments.map((s) => s.partId));
    const assertUnitIntact = (first: string, second: string) => {
      const host = boardPartLists.find((list) => list.includes(first));
      expect(host).toBeDefined();
      const idxFirst = host!.indexOf(first);
      expect(host![idxFirst + 1]).toBe(second);
    };
    assertUnitIntact('s0_short', 's0_long');
    assertUnitIntact('s1_short', 's1_long');
    assertUnitIntact('s2_first', 's2_second');

    // Confirm Board 1 packs 2 full stock units (4 pieces) and Board 2 has 1 stock unit (2 pieces)
    expect(cutList.boards[0].segments).toHaveLength(4);
    expect(cutList.boards[1].segments).toHaveLength(2);
  });

  it('omits duplicate left-end miter step on shared crosscut, but emits trim step when left angle differs', () => {
    // Shared -45° crosscut with no extra trims -> exact 2 steps total
    const sharedDsl = `stock 2x4 8'
crosscut 12" miter -45 as shared_a
crosscut 12" as shared_b`;
    const sharedEval = evaluateCutScript(sharedDsl, 0.125);
    expect(sharedEval.diagnostics).toEqual([]);
    const sharedRes = optimizeCutList(
      sharedEval.parts,
      [...makeInstances('shared_a', 1), ...makeInstances('shared_b', 1)],
      0.125,
    );
    expect(sharedRes.boards).toHaveLength(1);
    expect(sharedRes.boards[0].segments.map((s) => s.partId)).toEqual(['shared_a', 'shared_b']);
    expect(sharedRes.boards[0].steps).toHaveLength(2);
    expect(sharedRes.boards[0].steps[0].finishedPartId).toBe('shared_a');
    expect(sharedRes.boards[0].steps[1].finishedPartId).toBe('shared_b');

    // Different angle on second piece's left end -> MUST still emit a left-end trim step
    const diffAngleDsl = `stock 2x4 8'
crosscut 16" miter 15 as first_p
trim left 1" miter -15
crosscut 16" as second_p`;
    const diffEval = evaluateCutScript(diffAngleDsl, 0.125);
    expect(diffEval.diagnostics).toEqual([]);
    const diffRes = optimizeCutList(
      diffEval.parts,
      [...makeInstances('first_p', 1), ...makeInstances('second_p', 1)],
      0.125,
    );
    const secondSteps = diffRes.boards[0].steps.filter((s) => s.partId === 'second_p');
    expect(secondSteps).toHaveLength(2);
    expect(secondSteps[0].kind).toBe('trim');
    expect(secondSteps[0].description).toContain('-15° miter');
    expect(secondSteps[1].kind).toBe('crosscut');
    expect(secondSteps[1].finishedPartId).toBe('second_p');
  });

  it('keeps crosscuts from one ripped strip together in stock order while keeping side-by-side rip strips separate', () => {
    // 1. Single ripped strip crosscut into short then long cleat -> stays in stock order
    const stripDsl = `stock 2x4 8'
rip 1.5" as _strip
select _strip
crosscut 18" as short_cleat
crosscut 30" as long_cleat`;
    const stripEval = evaluateCutScript(stripDsl, 0.125);
    expect(stripEval.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const stripRes = optimizeCutList(
      stripEval.parts,
      [...makeInstances('long_cleat', 1), ...makeInstances('short_cleat', 1)],
      0.125,
    );
    expect(stripRes.boards).toHaveLength(1);
    expect(stripRes.boards[0].segments.map((s) => s.partId)).toEqual(['short_cleat', 'long_cleat']);

    // 2. Two side-by-side 48" ripped strips from the same stock -> placed sequentially, never overlapping at x = 0
    const twoLaneDsl = `stock 2x4 4'
rip 1.5" as lane_a
rip 1.5" as lane_b`;
    const twoLaneEval = evaluateCutScript(twoLaneDsl, 0.125);
    expect(twoLaneEval.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const twoLaneRes = optimizeCutList(
      twoLaneEval.parts,
      [...makeInstances('lane_a', 1), ...makeInstances('lane_b', 1)],
      0.125,
    );
    // 48" + 0.125" + 48" = 96.125" -> spills to 2 x 8' boards (never overlaps on 1 board!)
    expect(twoLaneRes.boards).toHaveLength(2);
  });
});

describe('Rolled cuts & explicit Roll steps in cut list', () => {
  const PYRAMID_POST_DSL = `stock 4x4 4'
crosscut 12" as post
select post
trim left -1 3/4" miter 45
roll
trim left -1 3/4" miter 45
roll
trim left -1 3/4" miter 45
roll
trim left -1 3/4" miter 45`;

  it('emits explicit Roll 90° steps between the 4 pyramid trims with -> post ONLY on the final trim and dashed bevelLines', () => {
    const evalRes = evaluateCutScript(PYRAMID_POST_DSL, 0.125);
    expect(evalRes.diagnostics).toEqual([]);

    const post = evalRes.parts.get('post')!;
    const shape = extractTopDownOutline(post);
    expect(shape.outline).toBeDefined();
    expect(shape.outline).toHaveLength(5);
    // 90°-rolled miter faces have |normal.y| > 1e-3 -> emit dashed crease at x = 1.75"
    expect(shape.bevelLines).toBeDefined();
    expect(shape.bevelLines!.length).toBeGreaterThanOrEqual(1);
    expect(shape.bevelLines![0].x1).toBeCloseTo(1.75, 3);
    expect(shape.bevelLines![0].x2).toBeCloseTo(1.75, 3);

    const cutList = optimizeCutList(evalRes.parts, makeInstances('post', 1), 0.125);
    expect(cutList.boards).toHaveLength(1);

    const board = cutList.boards[0];
    expect(board.steps).toEqual([
      {
        kind: 'crosscut',
        description: 'Crosscut at 12" (12" long, Square)',
        partId: 'post',
      },
      {
        kind: 'trim',
        description: 'Trim left -1 3/4" (45° miter)',
        partId: 'post',
      },
      {
        kind: 'roll',
        description: 'Roll 90°',
        partId: 'post',
      },
      {
        kind: 'trim',
        description: 'Trim left -1 3/4" (45° miter)',
        partId: 'post',
      },
      {
        kind: 'roll',
        description: 'Roll 90°',
        partId: 'post',
      },
      {
        kind: 'trim',
        description: 'Trim left -1 3/4" (45° miter)',
        partId: 'post',
      },
      {
        kind: 'roll',
        description: 'Roll 90°',
        partId: 'post',
      },
      {
        kind: 'trim',
        description: 'Trim left -1 3/4" (45° miter)',
        partId: 'post',
        finishedPartId: 'post',
      },
    ]);

    // Verify no roll step ever receives finishedPartId
    expect(board.steps.filter((s) => s.kind === 'roll')).toHaveLength(3);
    expect(board.steps.filter((s) => s.kind === 'roll' && s.finishedPartId)).toHaveLength(0);
    expect(board.steps.filter((s) => s.finishedPartId === 'post')).toHaveLength(1);
  });

  it('notes resawn 2x4 thickness rips cleanly in BoardCutPlan and steps (Roll 90° -> Rip to 3/4" thick)', () => {
    const resawDsl = `stock 2x4 8'
roll
rip 3/4" as _thin
select _thin
crosscut 24" as slat`;
    const evalRes = evaluateCutScript(resawDsl, 0.125);
    expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    const cutList = optimizeCutList(evalRes.parts, makeInstances('slat', 1), 0.125);
    expect(cutList.boards).toHaveLength(1);
    const board = cutList.boards[0];
    expect(board.rippedThickness).toBeCloseTo(0.75, 4);
    expect(board.headerLabel).toBe('2x4 (rip to 3/4" thick)');
    expect(board.steps).toEqual([
      {
        kind: 'roll',
        description: 'Roll 90°',
        partId: '',
      },
      {
        kind: 'rip',
        description: 'Rip to 3/4" thick',
        partId: '',
      },
      {
        kind: 'crosscut',
        description: 'Crosscut at 24" (24" long, Square)',
        partId: 'slat',
        finishedPartId: 'slat',
      },
    ]);
    expect(cutList.schedule[0].rippedThickness).toBeCloseTo(0.75, 4);
    expect(cutList.bom[0].rippedNote).toBe('rip to 3/4" thick');
  });

  it('computes shortest 90° roll turns (Roll -90° and Roll 180°) for rolled angled cuts', () => {
    const dsl = `stock 2x4 8'
roll -90
crosscut 20" miter 30 as left_rolled

stock 2x4 8'
roll 180
crosscut 20" miter 30 as flipped`;
    const evalRes = evaluateCutScript(dsl, 0.125);
    expect(evalRes.diagnostics).toEqual([]);

    const resNeg90 = optimizeCutList(evalRes.parts, makeInstances('left_rolled', 1), 0.125);
    expect(resNeg90.boards[0].steps[0]).toEqual({
      kind: 'roll',
      description: 'Roll -90°',
      partId: 'left_rolled',
    });
    expect(resNeg90.boards[0].steps[1].finishedPartId).toBe('left_rolled');

    const res180 = optimizeCutList(evalRes.parts, makeInstances('flipped', 1), 0.125);
    expect(res180.boards[0].steps[0]).toEqual({
      kind: 'roll',
      description: 'Roll 180°',
      partId: 'flipped',
    });
    expect(res180.boards[0].steps[1].finishedPartId).toBe('flipped');
  });

  it('populates joineryOverlays and detailed shop checklist steps for dados, rabbets, grooves, and cutouts without polluting end cuts', () => {
    const dsl = `
      stock 1x12 8'
      crosscut 36" as side_panel
      select side_panel
      dado 0" width 3/4" depth 3/8"
      dado 12" width 3/4" depth 3/8"
      groove 1/4" width 1/4" depth 3/8" from back

      stock 2x4 8'
      crosscut 36" as cross_beam
      select cross_beam
      dado 12" width 3 1/2" depth 3/4" miter 45

      stock 2x4 8'
      crosscut 24" as fork_stile
      select fork_stile
      roll 90
      cutout x 0" z 1/2" size 3 1/2" 1/2"
    `;
    const evalRes = evaluateCutScript(dsl, 0.125);
    expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    const instances: PartInstance[] = [
      ...makeInstances('side_panel', 1),
      ...makeInstances('cross_beam', 1),
      ...makeInstances('fork_stile', 1),
    ];
    const cutList = optimizeCutList(evalRes.parts, instances, 0.125);

    // 1x12 board with side_panel
    const board1x12 = cutList.boards.find((b) => b.stockProfile.label === '1x12')!;
    expect(board1x12).toBeDefined();
    expect(board1x12.segments).toHaveLength(1);
    const sideSeg = board1x12.segments[0];
    // Dado walls must NOT be mistaken for end-cut miters or secondary trims
    expect(sideSeg.leftEnd.isSquare).toBe(true);
    expect(sideSeg.rightEnd.isSquare).toBe(true);
    expect(sideSeg.joineryOverlays).toHaveLength(3);
    // End rabbet at 0"..0.75", full width z=0..1
    expect(sideSeg.joineryOverlays![0]).toMatchObject({
      kind: 'dado',
      xMin: 0,
      xMax: 0.75,
      zMin: 0,
      zMax: 1,
      isThrough: false,
    });
    // Interior dado at 12"..12.75", full width z=0..1
    expect(sideSeg.joineryOverlays![1]).toMatchObject({
      kind: 'dado',
      xMin: 12,
      xMax: 12.75,
      zMin: 0,
      zMax: 1,
      isThrough: false,
    });
    // Back groove along full length x=0..36, z=0.25/11.25 .. 0.5/11.25
    expect(sideSeg.joineryOverlays![2].kind).toBe('groove');
    expect(sideSeg.joineryOverlays![2].xMin).toBeCloseTo(0, 4);
    expect(sideSeg.joineryOverlays![2].xMax).toBeCloseTo(36, 4);
    expect(sideSeg.joineryOverlays![2].zMin).toBeCloseTo(0.25 / 11.25, 4);
    expect(sideSeg.joineryOverlays![2].zMax).toBeCloseTo(0.5 / 11.25, 4);

    // Detailed steps emitted after crosscut, with finishedPartId on the final step
    expect(board1x12.steps.map((s) => s.kind)).toEqual(['crosscut', 'dado', 'dado', 'groove']);
    expect(board1x12.steps[1].description).toBe(
      'side_panel: End rabbet 3/4" wide x 3/8" deep at left end (top face)',
    );
    expect(board1x12.steps[2].description).toBe(
      'side_panel: Dado 3/4" wide x 3/8" deep at 12" from left end (top face, full width)',
    );
    expect(board1x12.steps[3].description).toBe(
      'side_panel: Groove 1/4" wide x 3/8" deep at 1/4" from back edge (top face, full length)',
    );
    expect(board1x12.steps[0].finishedPartId).toBeUndefined();
    expect(board1x12.steps[3].finishedPartId).toBe('side_panel');

    // 2x4 board containing cross_beam (mitered dado) and fork_stile (rolled through cutout)
    const board2x4 = cutList.boards.find((b) => b.stockProfile.label === '2x4')!;
    expect(board2x4).toBeDefined();
    const beamSeg = board2x4.segments.find((s) => s.partId === 'cross_beam')!;
    const forkSeg = board2x4.segments.find((s) => s.partId === 'fork_stile')!;
    // Mitered dado must NOT taint primary end cuts
    expect(beamSeg.leftEnd.isSquare).toBe(true);
    expect(beamSeg.rightEnd.isSquare).toBe(true);
    expect(beamSeg.joineryOverlays).toHaveLength(1);
    expect(beamSeg.joineryOverlays![0].miterDeg).toBeCloseTo(45, 4);

    expect(forkSeg.joineryOverlays).toHaveLength(1);
    expect(forkSeg.joineryOverlays![0]).toMatchObject({
      kind: 'cutout',
      isThrough: true,
    });
    expect(board2x4.steps.some((s) => s.kind === 'dado' && s.description.includes('45 deg miter'))).toBe(true);
    expect(
      board2x4.steps.some(
        (s) =>
          s.kind === 'cutout' &&
          s.description.includes('back edge (after Roll 90 deg)'),
      ),
    ).toBe(true);
  });

  it('adjusts top-down mitered dado overlay sign for roll 180 and omits top-down miter for roll 90/270', () => {
    const dsl = `
      stock 2x4 8'
      crosscut 24" as flipped_miter
      crosscut 24" as edge_miter

      select flipped_miter
      roll 180
      dado 10" width 3/4" depth 1/2" miter 45

      select edge_miter
      roll 90
      dado 10" width 3/4" depth 1/2" miter 45
    `;
    const evalRes = evaluateCutScript(dsl, 0.125);
    expect(evalRes.diagnostics).toEqual([]);

    const cutList = optimizeCutList(
      evalRes.parts,
      [...makeInstances('flipped_miter', 1), ...makeInstances('edge_miter', 1)],
      0.125,
    );
    const segs = cutList.boards.flatMap((b) => b.segments);
    const flippedSeg = segs.find((s) => s.partId === 'flipped_miter')!;
    const edgeSeg = segs.find((s) => s.partId === 'edge_miter')!;

    expect(flippedSeg.joineryOverlays).toHaveLength(1);
    expect(flippedSeg.joineryOverlays![0].miterDeg).toBeCloseTo(-45, 4);

    expect(edgeSeg.joineryOverlays).toHaveLength(1);
    expect(edgeSeg.joineryOverlays![0].miterDeg).toBeUndefined();
  });
});

describe('optimizeCutList — 2D Guillotine Sheet Packer for plywood', () => {
  function assertValidSheetPacking(
    result: CutListResult,
    kerf: number,
  ): void {
    for (const sheet of result.sheetPlans) {
      expect(sheet.sheetLength).toBeGreaterThan(0);
      expect(sheet.sheetWidth).toBeGreaterThan(0);
      expect(sheet.totalArea).toBeCloseTo(sheet.sheetLength * sheet.sheetWidth, 3);
      expect(sheet.usedArea + sheet.wasteArea).toBeCloseTo(sheet.totalArea, 3);
      expect(sheet.wastePercent).toBeGreaterThanOrEqual(0);
      expect(sheet.wastePercent).toBeLessThanOrEqual(100);

      for (const p of sheet.placedParts) {
        expect(p.x).toBeGreaterThanOrEqual(-1e-4);
        expect(p.z).toBeGreaterThanOrEqual(-1e-4);
        expect(p.x + p.length).toBeLessThanOrEqual(sheet.sheetLength + 1e-4);
        expect(p.z + p.width).toBeLessThanOrEqual(sheet.sheetWidth + 1e-4);
      }

      // Pairwise zero-overlap WITH kerf clearance along at least one axis
      for (let i = 0; i < sheet.placedParts.length; i++) {
        for (let j = i + 1; j < sheet.placedParts.length; j++) {
          const a = sheet.placedParts[i];
          const b = sheet.placedParts[j];
          const gapX = Math.max(b.x - (a.x + a.length), a.x - (b.x + b.length));
          const gapZ = Math.max(b.z - (a.z + a.width), a.z - (b.z + b.width));
          expect(
            Math.max(gapX, gapZ),
            `Parts ${a.partName}#${a.copyIndex} and ${b.partName}#${b.copyIndex} overlap or violate kerf`,
          ).toBeGreaterThanOrEqual(kerf - 1e-4);
        }
      }

      for (const cl of sheet.cutLines) {
        expect(cl.x1).toBeGreaterThanOrEqual(-1e-4);
        expect(cl.x2).toBeLessThanOrEqual(sheet.sheetLength + 1e-4);
        expect(cl.z1).toBeGreaterThanOrEqual(-1e-4);
        expect(cl.z2).toBeLessThanOrEqual(sheet.sheetWidth + 1e-4);
      }
      expect(sheet.cutSteps.length).toBeGreaterThan(0);
    }
  }

  it('packs multi-part 4\'x8\' plywood panels with exact kerf clearance, zero overlap, BOM, and shop steps', () => {
    const dsl = `
      stock plywood 3/4"
      rip 18" as _strip_a, _
      select _strip_a
      crosscut 36" as side_panel

      stock plywood 3/4"
      rip 18" as _strip_b, _
      select _strip_b
      crosscut 24" as shelf_panel

      stock plywood 3/4"
      rip 10" as _strip_c, _
      select _strip_c
      crosscut 20" as divider
    `;
    const evalRes = evaluateCutScript(dsl, 0.125);
    expect(evalRes.diagnostics).toEqual([]);

    const instances = [
      ...makeInstances('side_panel', 2),
      ...makeInstances('shelf_panel', 3),
      ...makeInstances('divider', 2),
    ];
    const cutList = optimizeCutList(evalRes.parts, instances, 0.125);
    expect(cutList.boards).toEqual([]);
    expect(cutList.sheetPlans).toHaveLength(1);
    assertValidSheetPacking(cutList, 0.125);

    const sheet = cutList.sheetPlans[0];
    expect(sheet.sheetIndex).toBe(1);
    expect(sheet.sheetLength).toBeCloseTo(96, 4);
    expect(sheet.sheetWidth).toBeCloseTo(48, 4);
    expect(sheet.sheetLabel).toBe("4'×8' sheet");
    expect(sheet.grainRotationAllowed).toBe(false);
    expect(sheet.placedParts).toHaveLength(7);
    expect(sheet.placedParts.every((p) => p.rotated === false)).toBe(true);
    expect(sheet.cutLines.length).toBeGreaterThan(0);
    expect(sheet.cutSteps.some((s) => s.resultingPartName === 'side_panel')).toBe(true);
    expect(sheet.cutSteps.some((s) => s.resultingPartName === 'shelf_panel')).toBe(true);
    expect(sheet.cutSteps.some((s) => s.resultingPartName === 'divider')).toBe(true);

    expect(cutList.bom).toEqual([
      {
        stockLabel: '3/4" Plywood',
        boardLength: 96,
        boardLengthLabel: "4'×8' sheet",
        quantity: 1,
        material: 'plywood',
        sheetWidth: 48,
        sheetLength: 96,
      },
    ]);
    expect(cutList.overallYieldPercent).toBeCloseTo((sheet.usedArea / sheet.totalArea) * 100, 3);
  });

  it('spills across multiple sheets when parts exceed one 4\'x8\' sheet with kerf', () => {
    const dsl = `
      stock plywood 3/4"
      rip 24" as _strip, _
      select _strip
      crosscut 48" as big_panel
    `;
    const evalRes = evaluateCutScript(dsl, 0.125);
    expect(evalRes.diagnostics).toEqual([]);

    // 48" + 0.125" + 48" = 96.125" > 96" AND 24" + 0.125" + 24" = 48.125" > 48" -> 1 per sheet!
    const cutList = optimizeCutList(evalRes.parts, makeInstances('big_panel', 3), 0.125);
    expect(cutList.sheetPlans).toHaveLength(3);
    assertValidSheetPacking(cutList, 0.125);
    expect(cutList.bom[0].quantity).toBe(3);

    // With kerf = 0, all 4 fit cleanly on 1 sheet with 0% waste!
    const zeroKerf = optimizeCutList(evalRes.parts, makeInstances('big_panel', 4), 0);
    expect(zeroKerf.sheetPlans).toHaveLength(1);
    expect(zeroKerf.sheetPlans[0].wastePercent).toBeCloseTo(0, 4);
    assertValidSheetPacking(zeroKerf, 0);
  });

  it('respects face grain by default and saves sheets when allowSheetRotation is true', () => {
    const dsl = `
      stock plywood 3/4"
      rip 26" as _strip, _
      select _strip
      crosscut 40" as door
    `;
    const evalRes = evaluateCutScript(dsl, 0.125);
    expect(evalRes.diagnostics).toEqual([]);

    const instances = makeInstances('door', 3);

    // Grain-locked (default false): 40" along X (fits 2), 26" along Z (fits 1) -> 2 sheets!
    const grainLocked = optimizeCutList(evalRes.parts, instances, 0.125);
    expect(grainLocked.sheetPlans).toHaveLength(2);
    expect(grainLocked.sheetPlans[0].grainRotationAllowed).toBe(false);
    expect(grainLocked.sheetPlans.every((s) => s.placedParts.every((p) => !p.rotated))).toBe(true);
    assertValidSheetPacking(grainLocked, 0.125);

    // Rotation enabled: rotated 90° -> 26" along X (fits 3: 78.25" <= 96"), 40" along Z (fits 1) -> 1 sheet!
    const rotated = optimizeCutList(evalRes.parts, instances, 0.125, {
      allowSheetRotation: true,
    });
    expect(rotated.sheetPlans).toHaveLength(1);
    expect(rotated.sheetPlans[0].grainRotationAllowed).toBe(true);
    expect(rotated.sheetPlans[0].placedParts.every((p) => p.rotated === true)).toBe(true);
    expect(rotated.bom[0].quantity).toBe(1);
    assertValidSheetPacking(rotated, 0.125);
  });

  it('groups distinct sheet sizes (2\'x4\' panel, 5\'x5\' sheet) and thicknesses separately', () => {
    const dsl = `
      stock plywood 1/4" 2'x4'
      rip 20" as _s1, _
      select _s1
      crosscut 36" as back

      stock plywood 1/2" 5'x5'
      rip 24" as _s2, _
      select _s2
      crosscut 48" as drawer_bottom

      stock 2x4 8'
      crosscut 30" as rail
    `;
    const evalRes = evaluateCutScript(dsl, 0.125);
    expect(evalRes.diagnostics).toEqual([]);

    const instances = [
      ...makeInstances('back', 1),
      ...makeInstances('drawer_bottom', 2),
      ...makeInstances('rail', 2),
    ];
    const cutList = optimizeCutList(evalRes.parts, instances, 0.125);
    expect(cutList.boards).toHaveLength(1);
    expect(cutList.sheetPlans).toHaveLength(2);
    assertValidSheetPacking(cutList, 0.125);

    const labels = cutList.sheetPlans.map((s) => s.sheetLabel);
    expect(labels).toContain("5'×5' sheet");
    expect(labels).toContain("2'×4' panel");

    const plyBom = cutList.bom.filter((b) => b.material === 'plywood');
    expect(plyBom).toHaveLength(2);
    expect(plyBom.find((b) => b.stockLabel === '1/2" Plywood')).toMatchObject({
      boardLength: 60,
      boardLengthLabel: "5'×5' sheet",
      quantity: 1,
      sheetWidth: 60,
      sheetLength: 60,
    });
    expect(plyBom.find((b) => b.stockLabel === '1/4" Plywood')).toMatchObject({
      boardLength: 48,
      boardLengthLabel: "2'×4' panel",
      quantity: 1,
      sheetWidth: 24,
      sheetLength: 48,
    });
    expect(cutList.schedule.map((r) => r.partId).sort()).toEqual([
      'back',
      'drawer_bottom',
      'rail',
    ]);
  });

  it('preserves mitered outlines, joinery overlays (including 90° rotation), and joinery/trim cutSteps', () => {
    const dsl = `
      stock plywood 3/4"
      rip 26" as _strip, _
      select _strip
      crosscut 40" miter 30 as angled_side
      select angled_side
      dado 12" width 3/4" depth 1/4"
      groove 1/2" width 1/4" depth 1/4" from back
    `;
    const evalRes = evaluateCutScript(dsl, 0.125);
    expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    const instances = makeInstances('angled_side', 3);
    const cutList = optimizeCutList(evalRes.parts, instances, 0.125, {
      allowSheetRotation: true,
    });
    expect(cutList.sheetPlans).toHaveLength(1);
    assertValidSheetPacking(cutList, 0.125);

    const sheet = cutList.sheetPlans[0];
    const placed = sheet.placedParts[0];
    expect(placed.rotated).toBe(true);
    expect(placed.length).toBeCloseTo(26, 4);
    expect(placed.width).toBeCloseTo(40, 4);
    expect(placed.rightCut?.miterDeg).toBeCloseTo(30, 2);
    expect(placed.outline2D && placed.outline2D.length >= 4).toBe(true);
    for (const pt of placed.outline2D!) {
      expect(pt.x).toBeGreaterThanOrEqual(-1e-4);
      expect(pt.x).toBeLessThanOrEqual(placed.length + 1e-4);
      expect(pt.z).toBeGreaterThanOrEqual(-1e-4);
      expect(pt.z).toBeLessThanOrEqual(1 + 1e-4);
    }
    expect(placed.joinery2D).toHaveLength(2);
    for (const ov of placed.joinery2D!) {
      expect(ov.xMin).toBeGreaterThanOrEqual(0);
      expect(ov.xMax).toBeLessThanOrEqual(placed.length + 1e-4);
      expect(ov.zMin).toBeGreaterThanOrEqual(0);
      expect(ov.zMax).toBeLessThanOrEqual(1 + 1e-4);
    }
    expect(sheet.cutSteps.some((s) => s.kind === 'trim')).toBe(true);
    expect(sheet.cutSteps.some((s) => s.kind === 'joinery')).toBe(true);
  });
});
