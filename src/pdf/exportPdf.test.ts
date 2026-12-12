import { describe, expect, it } from 'vitest';
import type { BoardCutPlan, CutListResult, PartInstance } from '../types.ts';
import { evaluateCutScript, SAWHORSE_DSL } from '../dsl/evaluator.ts';
import { optimizeCutList } from '../cutlist/optimizer.ts';
import type { CapturedAssemblyViews, PdfViewName } from '../viewport/PdfRenderer.ts';
import { buildPlanPdfFileName, generatePlanPdf } from './exportPdf.ts';

// Minimal valid 1x1 white PNG data URL for headless Node PDF tests
const STUB_1X1_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

function makeStubCapturedViews(
  overallSize: { length: number; width: number; height: number } = {
    length: 36,
    width: 20.5,
    height: 31.25,
  },
): CapturedAssemblyViews {
  const isEmpty =
    overallSize.length === 0 && overallSize.width === 0 && overallSize.height === 0;
  const makeView = (view: PdfViewName) => ({
    view,
    dataUrl: STUB_1X1_PNG,
    widthPx: 900,
    heightPx: 675,
    projectedBounds: isEmpty
      ? { minU: 0.5, maxU: 0.5, minV: 0.5, maxV: 0.5 }
      : { minU: 0.15, maxU: 0.85, minV: 0.18, maxV: 0.82 },
  });

  return {
    views: {
      isometric: makeView('isometric'),
      front: makeView('front'),
      side: makeView('side'),
      top: makeView('top'),
    },
    overallSize,
  };
}

function makeInstance(id: string, partId: string, label: string): PartInstance {
  return {
    id,
    partId,
    label,
    position: [0, 0, 0],
    quaternion: [0, 0, 0, 1],
  };
}

/**
 * Decode WinAnsi-encoded PDF string bytes (`\x97` -> `—`, `\x96` -> `–`, `\x95` -> `•`)
 * and unescape PDF literal string parentheses (`\(` -> `(`, `\)` -> `)`) for readable assertions.
 */
function decodePdfStreams(rawPdf: string): string {
  return rawPdf
    .replace(/\x97/g, '—')
    .replace(/\x96/g, '–')
    .replace(/\x95/g, '•')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

describe('generatePlanPdf', () => {
  it('generates a valid multi-page Sawhorse plan PDF with title, BOM, parts schedule, and board diagrams', () => {
    const evalResult = evaluateCutScript(SAWHORSE_DSL, 0.125);
    expect(evalResult.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    const instances: PartInstance[] = [
      makeInstance('i-top', 'top_beam', 'top_beam #1'),
      makeInstance('i-leg-1', 'leg', 'leg #1'),
      makeInstance('i-leg-2', 'leg', 'leg #2'),
      makeInstance('i-leg-3', 'leg', 'leg #3'),
      makeInstance('i-leg-4', 'leg', 'leg #4'),
      makeInstance('i-brace-1', 'brace', 'brace #1'),
      makeInstance('i-brace-2', 'brace', 'brace #2'),
      makeInstance('i-gusset-1', 'gusset', 'gusset #1'),
      makeInstance('i-gusset-2', 'gusset', 'gusset #2'),
    ];

    const cutList = optimizeCutList(evalResult.parts, instances, 0.125);
    expect(cutList.boards.length).toBeGreaterThanOrEqual(2);

    const doc = generatePlanPdf({
      projectName: 'Sawhorse',
      kerf: 0.125,
      cutList,
      capturedViews: makeStubCapturedViews({ length: 36, width: 20.5, height: 31.25 }),
      date: new Date('2026-12-07T12:00:00Z'),
    });

    const rawPdf = doc.output();
    const decodedPdf = decodePdfStreams(rawPdf);

    // Valid PDF header and at least 3 pages (Assembly Plan, BOM/Schedule, Cutting Diagrams)
    expect(rawPdf.startsWith('%PDF-')).toBe(true);
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(3);

    // Page 1 title block, date, kerf, fractional overall dimensions, and axis-labeled ortho annotations
    expect(decodedPdf).toContain('SAWHORSE — ASSEMBLY PLAN');
    expect(decodedPdf).toContain('2026-12-07');
    expect(decodedPdf).toContain('1/8"');
    expect(decodedPdf).toContain('36" × 20 1/2" × 31 1/4"');
    expect(decodedPdf).toContain('L: 36"');
    expect(decodedPdf).toContain('W: 20 1/2"');
    expect(decodedPdf).toContain('H: 31 1/4"');

    // Page 2 BOM & Parts Schedule content
    expect(decodedPdf).toContain('RAW LUMBER SHOPPING LIST (BOM)');
    expect(decodedPdf).toContain('PARTS SCHEDULE');
    expect(decodedPdf).toContain('2x4');
    expect(decodedPdf).toContain('1x6');
    expect(decodedPdf).toContain("8'-0\"");
    expect(decodedPdf).toContain('top_beam');
    expect(decodedPdf).toContain('leg');
    expect(decodedPdf).toContain('brace');
    expect(decodedPdf).toContain('gusset');

    // Page 3 cutting diagrams
    expect(decodedPdf).toContain('1D BOARD CUTTING DIAGRAMS');
    expect(decodedPdf).toContain('Board #1');
    expect(decodedPdf).toContain(`Page 1 of ${doc.getNumberOfPages()}`);

    // Verify optimizer populated true outlines (parallelogram leg & triangle gusset)
    const allSegs = cutList.boards.flatMap((b) => b.segments);
    const legSeg = allSegs.find((s) => s.partId === 'leg');
    const gussetSeg = allSegs.find((s) => s.partId === 'gusset');
    expect(legSeg?.outline).toHaveLength(4);
    expect(gussetSeg?.outline).toHaveLength(3);
  });

  it('renders valid PDF diagrams with dog-ear pentagons and dashed bevel crease lines', () => {
    const dsl = `
stock 2x4 8'
crosscut 24" bevel 45 as beveled_rail
crosscut 20" as dog_ear
select dog_ear
trim left -2.5" miter 45
`;
    const evalResult = evaluateCutScript(dsl, 0.125);
    expect(evalResult.diagnostics).toEqual([]);

    const instances: PartInstance[] = [
      makeInstance('b1', 'beveled_rail', 'beveled_rail #1'),
      makeInstance('d1', 'dog_ear', 'dog_ear #1'),
    ];
    const cutList = optimizeCutList(evalResult.parts, instances, 0.125);
    const segs = cutList.boards[0].segments;
    const beveledSeg = segs.find((s) => s.partId === 'beveled_rail');
    const dogEarSeg = segs.find((s) => s.partId === 'dog_ear');
    expect(beveledSeg?.bevelLines).toHaveLength(1);
    expect(dogEarSeg?.outline).toHaveLength(5);

    const doc = generatePlanPdf({
      projectName: 'Bevel & Dog-Ear Test',
      kerf: 0.125,
      cutList,
      capturedViews: makeStubCapturedViews({ length: 24, width: 3.5, height: 1.5 }),
      date: new Date('2026-12-07T12:00:00Z'),
    });

    const rawPdf = doc.output();
    const decodedPdf = decodePdfStreams(rawPdf);
    expect(rawPdf.startsWith('%PDF-')).toBe(true);
    expect(decodedPdf).toContain('beveled_rail');
    expect(decodedPdf).toContain('dog_ear');
    // Confirm dashed line operator was emitted and cleanly reset (`[] 0. d`)
    expect(rawPdf).toMatch(/\[[0-9.]+ [0-9.]+\] 0\.? d/);
    expect(rawPdf).toMatch(/\[\] 0\.? d/);
  });

  it('paginates 12 boards cleanly across 3 diagram pages (5 boards per page -> 5 total pages)', () => {
    const boards: BoardCutPlan[] = Array.from({ length: 12 }, (_, idx) => {
      const boardIndex = idx + 1;
      return {
        boardIndex,
        groupKey: '2x4',
        stockProfile: { label: '2x4', thickness: 1.5, width: 3.5, isNominal: true },
        headerLabel: '2x4',
        boardLength: 96,
        isCustomLength: false,
        segments: [
          {
            partId: `rail_${boardIndex}`,
            start: 0,
            end: 42,
            cutLength: 42,
            kerfAfter: 0.125,
            leftEnd: { miterDeg: 0, bevelDeg: 0, isSquare: true, label: 'Square' },
            rightEnd: { miterDeg: 15, bevelDeg: 0, isSquare: false, label: '15° miter' },
          },
          {
            partId: `stile_${boardIndex}`,
            start: 42.125,
            end: 82.125,
            cutLength: 40,
            kerfAfter: 0.125,
            leftEnd: { miterDeg: 0, bevelDeg: 0, isSquare: true, label: 'Square' },
            rightEnd: { miterDeg: 0, bevelDeg: 0, isSquare: true, label: 'Square' },
          },
        ],
        steps: [
          {
            kind: 'crosscut',
            description: 'Crosscut at 42" (42" long, 15° miter)',
            partId: `rail_${boardIndex}`,
            finishedPartId: `rail_${boardIndex}`,
          },
          {
            kind: 'crosscut',
            description: 'Crosscut at 82 1/8" (40" long, Square)',
            partId: `stile_${boardIndex}`,
            finishedPartId: `stile_${boardIndex}`,
          },
        ],
        usedLength: 82.25,
        offcutLength: 13.75,
        yieldPercent: (82 / 96) * 100,
      };
    });

    const cutList: CutListResult = {
      kerf: 0.125,
      boards,
      sheetPlans: [],
      bom: [
        {
          stockLabel: '2x4',
          boardLength: 96,
          boardLengthLabel: "8'-0\"",
          quantity: 12,
        },
      ],
      schedule: [
        {
          partId: 'rail_1',
          quantity: 12,
          stockLabel: '2x4',
          cutLength: 42,
          leftEnd: { miterDeg: 0, bevelDeg: 0, isSquare: true, label: 'Square' },
          rightEnd: { miterDeg: 15, bevelDeg: 0, isSquare: false, label: '15° miter' },
          endCutsLabel: 'Square / 15° miter',
        },
      ],
      totalPartLength: 12 * 82,
      totalBoardLength: 12 * 96,
      overallYieldPercent: (82 / 96) * 100,
      warnings: [],
    };

    const doc = generatePlanPdf({
      projectName: 'Workbench Frame',
      kerf: 0.125,
      cutList,
      capturedViews: makeStubCapturedViews({ length: 72, width: 30, height: 34 }),
      date: new Date('2026-12-07T12:00:00Z'),
    });

    // Page 1 (Assembly) + Page 2 (BOM/Schedule) + 3 diagram pages (5 + 5 + 2 = 12 boards)
    expect(doc.getNumberOfPages()).toBe(5);
    const rawPdf = doc.output();
    const decodedPdf = decodePdfStreams(rawPdf);
    expect(rawPdf.startsWith('%PDF-')).toBe(true);
    expect(decodedPdf).toContain('Board #1');
    expect(decodedPdf).toContain('Board #5');
    expect(decodedPdf).toContain('Board #6');
    expect(decodedPdf).toContain('Board #10');
    expect(decodedPdf).toContain('Board #11');
    expect(decodedPdf).toContain('Board #12');
    expect(decodedPdf).toContain('Boards 11–12 of 12');
    expect(decodedPdf).toContain('Page 5 of 5');
  });

  it('handles an empty assembly gracefully without throwing', () => {
    const emptyCutList = optimizeCutList(new Map(), [], 0.125);
    const doc = generatePlanPdf({
      projectName: 'Empty Project',
      kerf: 0.125,
      cutList: emptyCutList,
      capturedViews: makeStubCapturedViews({ length: 0, width: 0, height: 0 }),
      date: new Date('2026-12-07T12:00:00Z'),
    });

    expect(doc.getNumberOfPages()).toBe(3);
    const rawPdf = doc.output();
    const decodedPdf = decodePdfStreams(rawPdf);
    expect(rawPdf.startsWith('%PDF-')).toBe(true);
    expect(decodedPdf).toContain('EMPTY PROJECT — ASSEMBLY PLAN');
    expect(decodedPdf).toContain('No parts placed in assembly');
    expect(decodedPdf).toContain('No raw lumber required');
  });

  it('renders custom-length warnings on Page 2 when present in CutListResult', () => {
    const dsl = `stock 2x6 20'\ncrosscut 200" as mega_beam\n`;
    const evalResult = evaluateCutScript(dsl, 0.125);
    const cutList = optimizeCutList(
      evalResult.parts,
      [makeInstance('m1', 'mega_beam', 'mega_beam #1')],
      0.125,
    );
    expect(cutList.warnings.length).toBeGreaterThan(0);

    const doc = generatePlanPdf({
      projectName: 'Long Span Beam',
      kerf: 0.125,
      cutList,
      capturedViews: makeStubCapturedViews({ length: 200, width: 5.5, height: 1.5 }),
      date: new Date('2026-12-07T12:00:00Z'),
    });

    const decodedPdf = decodePdfStreams(doc.output());
    expect(decodedPdf).toContain('CUSTOM LENGTH / OPTIMIZER NOTICES');
    expect(decodedPdf).toContain('mega_beam');
    expect(decodedPdf).toContain('[CUSTOM]');
  });

  it('renders per-cut checkboxed checklist with negative-offset trims and piece arrows only on finishing cuts', () => {
    const dsl = `stock 2x4 8'
crosscut 12" miter -45 as a, rem
select a
trim right -1" miter 45
select rem
trim left 0" miter 45
crosscut 12" as b`;

    const evalResult = evaluateCutScript(dsl, 0.125);
    expect(evalResult.diagnostics).toEqual([]);

    const instances: PartInstance[] = [
      makeInstance('inst-a', 'a', 'a #1'),
      makeInstance('inst-b', 'b', 'b #1'),
    ];
    const cutList = optimizeCutList(evalResult.parts, instances, 0.125);
    expect(cutList.boards).toHaveLength(1);
    expect(cutList.boards[0].segments.map((s) => s.partId)).toEqual(['a', 'b']);
    expect(cutList.boards[0].steps).toHaveLength(4);

    const doc = generatePlanPdf({
      projectName: 'Negative Offset Trim Check',
      kerf: 0.125,
      cutList,
      capturedViews: makeStubCapturedViews({ length: 12, width: 3.5, height: 1.5 }),
      date: new Date('2026-12-07T12:00:00Z'),
    });

    const rawPdf = doc.output();
    const decodedPdf = decodePdfStreams(rawPdf);
    expect(rawPdf.startsWith('%PDF-')).toBe(true);

    // Every single cut step description from the board must appear in the PDF
    for (const step of cutList.boards[0].steps) {
      expect(decodedPdf).toContain(step.description);
    }

    // Negative-offset trim is explicitly rendered
    expect(decodedPdf).toContain('Trim right -1" (45° miter)');
    expect(decodedPdf).toContain('-1"');

    // `-> a` and `-> b` appear ONLY once each (on their respective finishing cuts)
    const arrowAMatches = decodedPdf.match(/ -> a\)/g) ?? [];
    const arrowBMatches = decodedPdf.match(/ -> b\)/g) ?? [];
    expect(arrowAMatches).toHaveLength(1);
    expect(arrowBMatches).toHaveLength(1);
  });

  it('dynamically paginates boards with tall checklists and splits single overflowing boards with (continued)', () => {
    // 6 boards each with 8 cut steps (~2.77" tall each) -> 3 fit per page -> 2 diagram pages (4 total pages)
    const tallBoards: BoardCutPlan[] = Array.from({ length: 6 }, (_, idx) => {
      const boardIndex = idx + 1;
      const steps = Array.from({ length: 8 }, (__, sIdx) => ({
        kind: (sIdx % 2 === 0 ? 'trim' : 'crosscut') as 'trim' | 'crosscut',
        description: `Step ${sIdx + 1} on board ${boardIndex}`,
        partId: `part_${boardIndex}_${Math.floor(sIdx / 2) + 1}`,
        ...(sIdx % 2 === 1 ? { finishedPartId: `part_${boardIndex}_${Math.floor(sIdx / 2) + 1}` } : {}),
      }));
      return {
        boardIndex,
        groupKey: '2x4',
        stockProfile: { label: '2x4', thickness: 1.5, width: 3.5, isNominal: true },
        headerLabel: '2x4',
        boardLength: 96,
        isCustomLength: false,
        segments: [
          {
            partId: `part_${boardIndex}_1`,
            start: 0,
            end: 80,
            cutLength: 80,
            kerfAfter: 0.125,
            leftEnd: { miterDeg: 0, bevelDeg: 0, isSquare: true, label: 'Square' },
            rightEnd: { miterDeg: 0, bevelDeg: 0, isSquare: true, label: 'Square' },
          },
        ],
        steps,
        usedLength: 80.125,
        offcutLength: 15.875,
        yieldPercent: (80 / 96) * 100,
      };
    });

    const tallDoc = generatePlanPdf({
      projectName: 'Tall Checklists',
      kerf: 0.125,
      cutList: {
        kerf: 0.125,
        boards: tallBoards,
        sheetPlans: [],
        bom: [{ stockLabel: '2x4', boardLength: 96, boardLengthLabel: "8'-0\"", quantity: 6 }],
        schedule: [],
        totalPartLength: 480,
        totalBoardLength: 576,
        overallYieldPercent: (80 / 96) * 100,
        warnings: [],
      },
      capturedViews: makeStubCapturedViews(),
      date: new Date('2026-12-07T12:00:00Z'),
    });

    // Page 1 (Assembly) + Page 2 (BOM) + 2 diagram pages (3 boards/page) = 4 pages
    expect(tallDoc.getNumberOfPages()).toBe(4);
    const tallDecoded = decodePdfStreams(tallDoc.output());
    expect(tallDecoded).toContain('Boards 1–3 of 6');
    expect(tallDecoded).toContain('Boards 4–6 of 6');

    // Single board with 60 steps must split mid-checklist across 2 diagram pages with (continued)
    const hugeBoard: BoardCutPlan = {
      boardIndex: 1,
      groupKey: '2x4',
      stockProfile: { label: '2x4', thickness: 1.5, width: 3.5, isNominal: true },
      headerLabel: '2x4',
      boardLength: 96,
      isCustomLength: false,
      segments: [
        {
          partId: 'block',
          start: 0,
          end: 90,
          cutLength: 90,
          kerfAfter: 0.125,
          leftEnd: { miterDeg: 0, bevelDeg: 0, isSquare: true, label: 'Square' },
          rightEnd: { miterDeg: 0, bevelDeg: 0, isSquare: true, label: 'Square' },
        },
      ],
      steps: Array.from({ length: 60 }, (_, idx) => ({
        kind: 'crosscut' as const,
        description: `Crosscut #${idx + 1} at ${idx + 1}" (1" long, Square)`,
        partId: `block_${idx + 1}`,
        finishedPartId: `block_${idx + 1}`,
      })),
      usedLength: 90.125,
      offcutLength: 5.875,
      yieldPercent: (90 / 96) * 100,
    };

    const hugeDoc = generatePlanPdf({
      projectName: 'Huge Checklist Board',
      kerf: 0.125,
      cutList: {
        kerf: 0.125,
        boards: [hugeBoard],
        sheetPlans: [],
        bom: [{ stockLabel: '2x4', boardLength: 96, boardLengthLabel: "8'-0\"", quantity: 1 }],
        schedule: [],
        totalPartLength: 90,
        totalBoardLength: 96,
        overallYieldPercent: (90 / 96) * 100,
        warnings: [],
      },
      capturedViews: makeStubCapturedViews(),
      date: new Date('2026-12-07T12:00:00Z'),
    });

    expect(hugeDoc.getNumberOfPages()).toBe(4);
    const hugeDecoded = decodePdfStreams(hugeDoc.output());
    expect(hugeDecoded).toContain('(continued)');
    expect(hugeDecoded).toContain('Crosscut #1 at 1"');
    expect(hugeDecoded).toContain('Crosscut #60 at 60"');
  });

  it('renders explicit Roll 90° checklist steps for the 4x4 pyramid post cap and resawn 2x4 boards', () => {
    const pyramidDsl = `stock 4x4 4'
crosscut 12" as post
select post
trim left -1 3/4" miter 45
roll
trim left -1 3/4" miter 45
roll
trim left -1 3/4" miter 45
roll
trim left -1 3/4" miter 45

stock 2x4 8'
roll
rip 3/4" as _thin
select _thin
crosscut 24" as slat`;

    const evalResult = evaluateCutScript(pyramidDsl, 0.125);
    expect(evalResult.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    const instances: PartInstance[] = [
      makeInstance('p1', 'post', 'post #1'),
      makeInstance('s1', 'slat', 'slat #1'),
    ];
    const cutList = optimizeCutList(evalResult.parts, instances, 0.125);
    expect(cutList.boards).toHaveLength(2);

    const doc = generatePlanPdf({
      projectName: 'Pyramid Post & Resaw',
      kerf: 0.125,
      cutList,
      capturedViews: makeStubCapturedViews({ length: 24, width: 3.5, height: 3.5 }),
      date: new Date('2026-12-08T12:00:00Z'),
    });

    const rawPdf = doc.output();
    const decodedPdf = decodePdfStreams(rawPdf);
    expect(rawPdf.startsWith('%PDF-')).toBe(true);

    // Pyramid post cap checklist lines & exact single completion arrow
    expect(decodedPdf).toContain('Crosscut at 12" (12" long, Square)');
    expect(decodedPdf).toContain('Trim left -1 3/4" (45° miter)');
    expect(decodedPdf).toContain('Roll 90°');
    expect(decodedPdf).toContain('Rip to 3/4" thick');
    expect(decodedPdf).toContain('rip 3/4" thick');

    // `-> post` and `-> slat` appear ONLY once each (never on Roll 90° steps)
    const arrowPostMatches = decodedPdf.match(/ -> post\)/g) ?? [];
    const arrowSlatMatches = decodedPdf.match(/ -> slat\)/g) ?? [];
    expect(arrowPostMatches).toHaveLength(1);
    expect(arrowSlatMatches).toHaveLength(1);

    // Rolled 90° miter crease emits dashed line operator in PDF
    expect(rawPdf).toMatch(/\[[0-9.]+ [0-9.]+\] 0\.? d/);
  });

  it('emits axis-labeled orthographic dimension annotations with non-exact decimal callouts clamped inside viewport cells', () => {
    const emptyCutList = optimizeCutList(new Map(), [], 0.125);
    const fullBleedView = (view: PdfViewName) => ({
      view,
      dataUrl: STUB_1X1_PNG,
      widthPx: 900,
      heightPx: 675,
      // Extreme full-bleed bounds to stress-test right-edge pill clamping
      projectedBounds: { minU: 0, maxU: 1, minV: 0, maxV: 1 },
    });
    const capturedViews: CapturedAssemblyViews = {
      views: {
        isometric: fullBleedView('isometric'),
        front: fullBleedView('front'),
        side: fullBleedView('side'),
        top: fullBleedView('top'),
      },
      overallSize: {
        length: 36.1, // non-exact 1/16" -> 36 1/8" (36.100")
        width: 19.875, // exact 1/16" -> 19 7/8"
        height: 29.734, // non-exact 1/16" -> 29 3/4" + (29.734")
      },
    };

    const doc = generatePlanPdf({
      projectName: 'Precision Table',
      kerf: 0.125,
      cutList: emptyCutList,
      capturedViews,
      date: new Date('2026-12-10T12:00:00Z'),
    });

    const rawPdf = doc.output();
    const decodedPdf = decodePdfStreams(rawPdf);
    expect(rawPdf.startsWith('%PDF-')).toBe(true);

    // Axis-labeled orthographic annotations
    expect(decodedPdf).toContain('L: 36 1/8" (36.100")');
    expect(decodedPdf).toContain('W: 19 7/8"');
    expect(decodedPdf).not.toContain('19.875"');
    expect(decodedPdf).toContain('H: 29 3/4"');
    expect(decodedPdf).toContain('(29.734")');

    // Verify no Page 1 dimension pill or viewport rectangle clips past its cell's right border
    // (Col 0 right border = 4.15" = 298.8pt; Col 1 right border = 8.0" = 576pt)
    const firstStreamMatch = rawPdf.match(/stream\r?\n([\s\S]*?)\r?\nendstream/);
    expect(firstStreamMatch).not.toBeNull();
    const page1Stream = firstStreamMatch![1];
    const rectMatches = [...page1Stream.matchAll(/([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.-]+)\s+re\b/g)];
    expect(rectMatches.length).toBeGreaterThan(0);
    for (const m of rectMatches) {
      const xPt = Number(m[1]);
      const wPt = Number(m[3]);
      // Page 1 content right margin is (0.5 + 7.5) * 72 = 576pt
      expect(xPt + wPt).toBeLessThanOrEqual(576.1);
      // Any non-full-width rect starting inside column 0 (x < 305pt, w < 300pt) must stay inside col 0 (<= 298.8pt)
      if (xPt < 305 && wPt < 300) {
        expect(xPt + wPt).toBeLessThanOrEqual(298.9);
      }
    }
  });

  it('sanitizes project names into clean download filenames', () => {
    expect(buildPlanPdfFileName('Sawhorse')).toBe('sawhorse-plan.pdf');
    expect(buildPlanPdfFileName('Shop Workbench #2!')).toBe('shop-workbench-2-plan.pdf');
    expect(buildPlanPdfFileName('   ')).toBe('knifeline-plan.pdf');
  });

  it('draws dashed joinery overlays and prints detailed WinAnsi-safe dado, rabbet, groove, and cutout shop steps', () => {
    const dsl = `
      stock 1x12 8'
      crosscut 36" as side_panel
      select side_panel
      dado 0" width 3/4" depth 3/8"
      dado 12" width 3/4" depth 3/8"
      groove 0" width 1/2" depth 3/8" from back

      stock 2x4 8'
      crosscut 36" as cross_beam
      select cross_beam
      dado 12" width 3 1/2" depth 3/4" miter 45

      stock 2x4 8'
      crosscut 24" as bridle_fork
      select bridle_fork
      roll 90
      cutout x 0" z 1/2" size 3 1/2" 1/2"
    `;
    const evalRes = evaluateCutScript(dsl, 0.125);
    expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    const instances: PartInstance[] = [
      makeInstance('i-side', 'side_panel', 'side_panel #1'),
      makeInstance('i-beam', 'cross_beam', 'cross_beam #1'),
      makeInstance('i-fork', 'bridle_fork', 'bridle_fork #1'),
    ];
    const cutList = optimizeCutList(evalRes.parts, instances, 0.125);

    const doc = generatePlanPdf({
      projectName: 'Joinery Cabinet',
      kerf: 0.125,
      cutList,
      capturedViews: makeStubCapturedViews({ length: 36, width: 12, height: 36 }),
      date: new Date('2026-12-10T12:00:00Z'),
    });

    const rawPdf = doc.output();
    const decodedPdf = decodePdfStreams(rawPdf);
    expect(rawPdf.startsWith('%PDF-')).toBe(true);

    // Dashed PDF stroke operator emitted for joinery overlays and cleanly reset
    expect(rawPdf).toMatch(/\[[0-9.]+ [0-9.]+\] 0\.? d/);
    expect(rawPdf).toMatch(/\[\] 0\.? d/);

    // Detailed self-contained WinAnsi-safe shop steps
    expect(decodedPdf).toContain(
      'side_panel: End rabbet 3/4" wide x 3/8" deep at left end (top face)',
    );
    expect(decodedPdf).toContain(
      'side_panel: Dado 3/4" wide x 3/8" deep at 12" from left end (top face, full width)',
    );
    expect(decodedPdf).toContain(
      'side_panel: Edge rabbet 1/2" wide x 3/8" deep along back edge (top face, full length)',
    );
    expect(decodedPdf).toContain(
      'cross_beam: Dado 3 1/2" wide x 3/4" deep at 12" from left end (top face, 45 deg miter, full width)',
    );
    expect(decodedPdf).toContain(
      'bridle_fork: Cutout 3 1/2" x 1/2" through at 0" from left, 1/2" from back (back edge (after Roll 90 deg))',
    );
  });

  it('renders 2D plywood sheet cutting diagrams, sheet BOM rows, and breakdown checklists cleanly in PDF', () => {
    const dsl = `
      stock plywood 3/4"
      rip 24" as _strip
      select _strip
      crosscut 36" as side_panel
      crosscut 30" as shelf_panel
      select side_panel
      dado 12" width 3/4" depth 1/4"

      stock plywood 1/4" 2'x4'
      rip 20" as _back_strip
      select _back_strip
      crosscut 36" as back_panel
    `;
    const evalRes = evaluateCutScript(dsl, 0.125);
    expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    const instances: PartInstance[] = [
      makeInstance('i-s1', 'side_panel', 'side_panel #1'),
      makeInstance('i-s2', 'side_panel', 'side_panel #2'),
      makeInstance('i-sh1', 'shelf_panel', 'shelf_panel #1'),
      makeInstance('i-sh2', 'shelf_panel', 'shelf_panel #2'),
      makeInstance('i-bk', 'back_panel', 'back_panel #1'),
    ];
    const cutList = optimizeCutList(evalRes.parts, instances, 0.125, {
      allowSheetRotation: true,
    });
    expect(cutList.boards).toHaveLength(0);
    expect(cutList.sheetPlans.length).toBeGreaterThanOrEqual(2);

    const doc = generatePlanPdf({
      projectName: 'Birch Cabinet',
      kerf: 0.125,
      cutList,
      capturedViews: makeStubCapturedViews({ length: 30, width: 24, height: 36 }),
      date: new Date('2026-12-12T12:00:00Z'),
    });

    const rawPdf = doc.output();
    const decodedPdf = decodePdfStreams(rawPdf);
    expect(rawPdf.startsWith('%PDF-')).toBe(true);
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(3);

    // BOM shows plywood sheets cleanly (not linear feet)
    expect(decodedPdf).toContain('3/4" Plywood');
    expect(decodedPdf).toContain('1/4" Plywood');
    expect(decodedPdf).toContain("4'×8' sheet");
    expect(decodedPdf).toContain("2'×4' panel");

    // 2D Sheet Diagram pages & metadata
    expect(decodedPdf).toContain('2D PLYWOOD SHEET DIAGRAMS');
    expect(decodedPdf).toContain('Sheet #1');
    expect(decodedPdf).toContain('90° rotation allowed');
    expect(decodedPdf).toContain('side_panel');
    expect(decodedPdf).toContain('shelf_panel');
    expect(decodedPdf).toContain('back_panel');
    expect(decodedPdf).toContain('Rip ');
    expect(decodedPdf).toContain('Crosscut ');
  });
});
