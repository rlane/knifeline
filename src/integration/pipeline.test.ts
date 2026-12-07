import { Quaternion, Vector3 } from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  computeProjectedKerf,
  optimizeCutList,
} from '../cutlist/optimizer.ts';
import { DEFAULT_KERF, evaluateCutScript, SAWHORSE_DSL } from '../dsl/evaluator.ts';
import {
  dropInstanceToFloor,
  flushFaces,
  getWorldFaceFrame,
  mateFaces,
} from '../geometry/alignment.ts';
import {
  computeBoundingBox,
  computePolygonArea,
  vecDistSq,
  vecDot,
} from '../geometry/halfSpace.ts';
import { generatePlanPdf } from '../pdf/exportPdf.ts';
import {
  parseProjectFile,
  PROJECT_SCHEMA_VERSION,
  serializeProject,
} from '../storage/fileSystem.ts';
import {
  createDefaultSettings,
  useProjectStore,
} from '../store/projectStore.ts';
import type {
  ConvexPart,
  CutListResult,
  PartInstance,
  ProjectFile,
  Vec3,
} from '../types.ts';
import type {
  CapturedAssemblyViews,
  PdfViewName,
} from '../viewport/PdfRenderer.ts';

// Minimal valid 1x1 white PNG data URL for headless Node PDF composition
const STUB_1X1_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

function makeStubCapturedViews(overallSize: {
  length: number;
  width: number;
  height: number;
}): CapturedAssemblyViews {
  const makeView = (view: PdfViewName) => ({
    view,
    dataUrl: STUB_1X1_PNG,
    widthPx: 900,
    heightPx: 675,
    projectedBounds: { minU: 0.14, maxU: 0.86, minV: 0.16, maxV: 0.84 },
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

function decodePdfStreams(rawPdf: string): string {
  return rawPdf
    .replace(/\x97/g, '—')
    .replace(/\x96/g, '–')
    .replace(/\x95/g, '•')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

function assertWatertightAndCentered(part: ConvexPart, tol = 1e-4): void {
  const uniqueVerts: Vec3[] = [];
  const getVertIndex = (p: Vec3): number => {
    const tolSq = tol * tol;
    for (let i = 0; i < uniqueVerts.length; i++) {
      if (vecDistSq(uniqueVerts[i], p) <= tolSq) return i;
    }
    uniqueVerts.push(p);
    return uniqueVerts.length - 1;
  };

  const directedEdges = new Map<string, number>();
  const undirectedEdges = new Set<string>();

  for (const face of part.faces) {
    expect(face.vertices.length).toBeGreaterThanOrEqual(3);
    expect(computePolygonArea(face.vertices, face.normal)).toBeGreaterThan(1e-6);

    const planeD = vecDot(face.normal, face.vertices[0]);
    for (const v of face.vertices) {
      expect(Math.abs(vecDot(face.normal, v) - planeD)).toBeLessThan(1e-4);
    }

    const indices = face.vertices.map(getVertIndex);
    for (let i = 0; i < indices.length; i++) {
      const a = indices[i];
      const b = indices[(i + 1) % indices.length];
      expect(a).not.toBe(b);
      const dirKey = `${a}->${b}`;
      directedEdges.set(dirKey, (directedEdges.get(dirKey) ?? 0) + 1);
      undirectedEdges.add(`${Math.min(a, b)}-${Math.max(a, b)}`);
    }
  }

  for (const [edge, count] of directedEdges.entries()) {
    expect(count).toBe(1);
    const [a, b] = edge.split('->');
    expect(directedEdges.get(`${b}->${a}`)).toBe(1);
  }

  // Euler characteristic V - E + F = 2
  expect(uniqueVerts.length - undirectedEdges.size + part.faces.length).toBe(2);

  // Local origin centered at bounding-box center
  const bbox = computeBoundingBox(part.faces);
  expect((bbox.min.x + bbox.max.x) * 0.5).toBeCloseTo(0, 5);
  expect((bbox.min.y + bbox.max.y) * 0.5).toBeCloseTo(0, 5);
  expect((bbox.min.z + bbox.max.z) * 0.5).toBeCloseTo(0, 5);
}

function getWorldMinY(instance: PartInstance, part: ConvexPart): number {
  const q = new Quaternion(...instance.quaternion).normalize();
  const pos = new Vector3(...instance.position);
  const v = new Vector3();
  let minY = Infinity;
  for (const face of part.faces) {
    for (const vertex of face.vertices) {
      v.set(vertex.x, vertex.y, vertex.z).applyQuaternion(q).add(pos);
      if (v.y < minY) minY = v.y;
    }
  }
  return minY;
}

function assertCutListInvariants(
  cutList: CutListResult,
  expectedInstanceCount: number,
): void {
  const scheduledTotal = cutList.schedule.reduce((sum, row) => sum + row.quantity, 0);
  expect(scheduledTotal).toBe(expectedInstanceCount);

  let placedSegments = 0;
  for (const board of cutList.boards) {
    expect(board.boardLength).toBeGreaterThan(0);
    expect(board.usedLength).toBeLessThanOrEqual(board.boardLength + 1e-4);
    expect(board.offcutLength).toBeGreaterThanOrEqual(-1e-4);
    expect(board.yieldPercent).toBeGreaterThan(0);
    expect(board.yieldPercent).toBeLessThanOrEqual(100 + 1e-4);

    let prevSeg: CutListResult['boards'][number]['segments'][number] | null = null;
    for (const seg of board.segments) {
      placedSegments += 1;
      expect(seg.start).toBeGreaterThanOrEqual(-1e-4);
      expect(seg.end).toBeCloseTo(seg.start + seg.cutLength, 4);
      expect(seg.end).toBeLessThanOrEqual(board.boardLength + 1e-4);
      if (prevSeg) {
        expect(seg.start).toBeGreaterThanOrEqual(prevSeg.start - 1e-4);
        const diagonallyNestedSharedCut =
          prevSeg.kerfAfter === 0 &&
          !prevSeg.rightEnd.isSquare &&
          !seg.leftEnd.isSquare;
        if (prevSeg.kerfAfter > 0 || !diagonallyNestedSharedCut) {
          expect(seg.start).toBeGreaterThanOrEqual(
            prevSeg.end + prevSeg.kerfAfter - 1e-4,
          );
        }
      }
      prevSeg = seg;
    }
  }

  expect(placedSegments).toBe(expectedInstanceCount);
}

describe('Headless end-to-end CAD pipeline integration', () => {
  beforeEach(() => {
    useProjectStore.getState().resetProject();
  });

  it('Sawhorse fixture: DSL -> mitered alignment -> orphan-part protection -> cutlist -> JSON round-trip -> PDF', () => {
    // 1. Evaluate Sawhorse DSL and verify watertight centered parts
    const evalResult = evaluateCutScript(SAWHORSE_DSL, { kerf: DEFAULT_KERF });
    expect(evalResult.diagnostics).toEqual([]);
    expect(Array.from(evalResult.parts.keys()).sort()).toEqual([
      'brace',
      'gusset',
      'leg',
      'top_beam',
    ]);

    for (const part of evalResult.parts.values()) {
      assertWatertightAndCentered(part);
    }

    const leg = evalResult.parts.get('leg')!;
    const topBeam = evalResult.parts.get('top_beam')!;
    const brace = evalResult.parts.get('brace')!;
    const gusset = evalResult.parts.get('gusset')!;

    expect(leg.dimensions.length).toBeCloseTo(32, 5);
    expect(topBeam.dimensions.length).toBeCloseTo(36, 5);
    expect(brace.dimensions.length).toBeCloseTo(14, 5);
    expect(gusset.dimensions.length).toBeCloseTo(10, 5);

    // 2. Mate + Flush on mitered parts (leg 15° miter end -> top_beam underside, then flush outer side)
    const beamInst: PartInstance = {
      id: 'beam-1',
      label: 'top_beam #1',
      partId: 'top_beam',
      position: [0, 30, 0],
      quaternion: [0, 0, 0, 1],
    };
    const rawLegInst: PartInstance = {
      id: 'leg-miter-test',
      label: 'leg #test',
      partId: 'leg',
      position: [12, 10, 8],
      quaternion: [0, 0, 0, 1],
    };

    const legMiterFace = leg.faces.find(
      (f) => f.origin === 'cut' && f.normal.x > 0.1,
    )!;
    const beamBottomFace = topBeam.faces.find((f) => f.normal.y < -0.9)!;
    expect(legMiterFace).toBeDefined();
    expect(beamBottomFace).toBeDefined();

    // Mate mitered end face of leg against underside of top_beam
    const matedLeg = mateFaces(rawLegInst, legMiterFace, beamInst, beamBottomFace);
    const matedLegFrame = getWorldFaceFrame(legMiterFace, matedLeg);
    const beamBottomFrame = getWorldFaceFrame(beamBottomFace, beamInst);

    const mateDot = vecDot(matedLegFrame.normal, beamBottomFrame.normal);
    expect(mateDot).toBeLessThan(-1 + 1e-6);

    const matePlaneDist =
      (matedLegFrame.centroid.x - beamBottomFrame.centroid.x) *
        beamBottomFrame.normal.x +
      (matedLegFrame.centroid.y - beamBottomFrame.centroid.y) *
        beamBottomFrame.normal.y +
      (matedLegFrame.centroid.z - beamBottomFrame.centroid.z) *
        beamBottomFrame.normal.z;
    expect(matePlaneDist).toBeCloseTo(0, 5);

    // Flush the leg's +Y thickness face with top_beam's +Z side face
    const legWideFace = leg.faces.find((f) => f.normal.y > 0.9)!;
    const beamFrontFace = topBeam.faces.find((f) => f.normal.z > 0.9)!;
    const flushedLeg = flushFaces(matedLeg, legWideFace, beamInst, beamFrontFace);
    const flushedLegFrame = getWorldFaceFrame(legWideFace, flushedLeg);
    const beamFrontFrame = getWorldFaceFrame(beamFrontFace, beamInst);

    expect(vecDot(flushedLegFrame.normal, beamFrontFrame.normal)).toBeGreaterThan(
      1 - 1e-6,
    );
    const flushPlaneDist =
      (flushedLegFrame.centroid.x - beamFrontFrame.centroid.x) *
        beamFrontFrame.normal.x +
      (flushedLegFrame.centroid.y - beamFrontFrame.centroid.y) *
        beamFrontFrame.normal.y +
      (flushedLegFrame.centroid.z - beamFrontFrame.centroid.z) *
        beamFrontFrame.normal.z;
    expect(flushPlaneDist).toBeCloseTo(0, 5);

    // Drop-to-floor check
    const flooredLeg = dropInstanceToFloor(flushedLeg, leg);
    expect(getWorldMinY(flooredLeg, leg)).toBeCloseTo(0, 5);

    // 3. Store orphan-part protection on transient DSL syntax error
    const store = useProjectStore.getState();
    const initialInstances = store.instances;
    expect(initialInstances).toHaveLength(9);

    // Break DSL by removing `@` before a subsequent cut and introducing an invalid token
    const brokenDsl = SAWHORSE_DSL.replace(
      'crosscut 32" miter 15 -> leg, @',
      'crosscut 32" miter 15 -> _bad_leg, _',
    );
    store.setCutScript(brokenDsl);

    const brokenState = useProjectStore.getState();
    expect(brokenState.evaluation.diagnostics.length).toBeGreaterThan(0);
    expect(brokenState.isPartOrphaned('leg')).toBe(true);
    // All 9 assembly instances remain intact (including all 4 legs)
    expect(brokenState.instances).toHaveLength(9);
    expect(brokenState.instances.filter((i) => i.partId === 'leg')).toHaveLength(4);
    // Cached geometry remains resolvable while orphaned
    expect(brokenState.getResolvedPart('leg')?.dimensions.length).toBeCloseTo(32, 5);

    // Restore valid Sawhorse DSL and verify full recovery
    brokenState.setCutScript(SAWHORSE_DSL);
    const recovered = useProjectStore.getState();
    expect(recovered.evaluation.diagnostics).toEqual([]);
    expect(recovered.isPartOrphaned('leg')).toBe(false);
    expect(recovered.instances).toHaveLength(9);

    // 4. Cut-list optimization
    const cutList = optimizeCutList(
      recovered.evaluation.parts,
      recovered.instances,
      recovered.settings.kerf,
    );
    assertCutListInvariants(cutList, 9);

    const bom2x4 = cutList.bom.find((b) => b.stockLabel === '2x4');
    const bom1x6 = cutList.bom.find((b) => b.stockLabel === '1x6');
    expect(bom2x4).toBeDefined();
    expect(bom2x4!.boardLengthLabel).toBe("8'-0\"");
    expect(bom2x4!.quantity).toBeGreaterThanOrEqual(2);
    expect(bom1x6).toBeDefined();
    expect(bom1x6!.boardLengthLabel).toBe("8'-0\"");
    expect(bom1x6!.quantity).toBe(1);

    // 5. ProjectFile serialize / parse round-trip
    const projectFile = recovered.getProjectFile();
    const serialized = serializeProject(projectFile);
    const reparsed = parseProjectFile(serialized);

    expect(reparsed.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(reparsed.name).toBe('Sawhorse');
    expect(reparsed.cutScript).toBe(SAWHORSE_DSL);
    expect(reparsed.settings).toEqual(projectFile.settings);
    expect(reparsed.assembly.instances).toEqual(projectFile.assembly.instances);

    // Reload round-tripped file into store
    useProjectStore.getState().loadProjectFile(reparsed, 'sawhorse.knifeline.json', null);
    expect(useProjectStore.getState().isDirty).toBe(false);
    expect(useProjectStore.getState().instances).toHaveLength(9);

    // 6. PDF composition
    const doc = generatePlanPdf({
      projectName: reparsed.name,
      kerf: reparsed.settings.kerf,
      cutList,
      capturedViews: makeStubCapturedViews({ length: 36, width: 20.5, height: 31.25 }),
      date: new Date('2026-12-07T12:00:00Z'),
    });
    const rawPdf = doc.output();
    const decodedPdf = decodePdfStreams(rawPdf);

    expect(rawPdf.startsWith('%PDF-')).toBe(true);
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(3);
    expect(decodedPdf).toContain('SAWHORSE — ASSEMBLY PLAN');
    expect(decodedPdf).toContain('RAW LUMBER SHOPPING LIST (BOM)');
    expect(decodedPdf).toContain('2x4');
    expect(decodedPdf).toContain('1x6');
    expect(decodedPdf).toContain("8'-0\"");
    expect(decodedPdf).toContain('top_beam');
    expect(decodedPdf).toContain('leg');
    expect(decodedPdf).toContain('brace');
    expect(decodedPdf).toContain('gusset');
    expect(decodedPdf).toContain('Board #1');
  });

  it('Oversized > 8\' Bench fixture: 100" + 40" packs onto a single 12\' board through full pipeline', () => {
    const benchDsl = `# Oversized 100" workbench top beam + 40" apron from 2x6 stock
stock 2x6 14'
crosscut 100" -> bench_span, @
crosscut 40" -> bench_apron, _
`;
    const evalResult = evaluateCutScript(benchDsl, { kerf: DEFAULT_KERF });
    expect(evalResult.diagnostics).toEqual([]);
    expect(Array.from(evalResult.parts.keys()).sort()).toEqual([
      'bench_apron',
      'bench_span',
    ]);

    const spanPart = evalResult.parts.get('bench_span')!;
    const apronPart = evalResult.parts.get('bench_apron')!;
    assertWatertightAndCentered(spanPart);
    assertWatertightAndCentered(apronPart);
    expect(spanPart.dimensions.length).toBeCloseTo(100, 5);
    expect(apronPart.dimensions.length).toBeCloseTo(40, 5);

    // Mate apron end face against span side face and flush their top faces
    const spanInst: PartInstance = dropInstanceToFloor(
      {
        id: 'bench-span-1',
        label: 'bench_span #1',
        partId: 'bench_span',
        position: [0, 0, 0],
        quaternion: [0, 0, 0, 1],
      },
      spanPart,
    );
    const rawApronInst: PartInstance = {
      id: 'bench-apron-1',
      label: 'bench_apron #1',
      partId: 'bench_apron',
      position: [0, 5, 20],
      quaternion: [0, 0, 0, 1],
    };

    const apronEnd = apronPart.faces.find((f) => f.normal.x < -0.9)!;
    const spanFront = spanPart.faces.find((f) => f.normal.z > 0.9)!;
    const matedApron = mateFaces(rawApronInst, apronEnd, spanInst, spanFront);

    const apronTop = apronPart.faces.find((f) => f.normal.y > 0.9)!;
    const spanTop = spanPart.faces.find((f) => f.normal.y > 0.9)!;
    const alignedApron = flushFaces(matedApron, apronTop, spanInst, spanTop);

    const apronTopFrame = getWorldFaceFrame(apronTop, alignedApron);
    const spanTopFrame = getWorldFaceFrame(spanTop, spanInst);
    expect(vecDot(apronTopFrame.normal, spanTopFrame.normal)).toBeGreaterThan(
      1 - 1e-6,
    );
    expect(apronTopFrame.centroid.y).toBeCloseTo(spanTopFrame.centroid.y, 5);

    const instances = [spanInst, alignedApron];

    // Cut-list optimizer: 100" + 0.125" + 40" = 140.125" <= 144" -> single 12'-0" board!
    const cutList = optimizeCutList(evalResult.parts, instances, DEFAULT_KERF);
    assertCutListInvariants(cutList, 2);

    expect(cutList.boards).toHaveLength(1);
    expect(cutList.boards[0].boardLength).toBe(144);
    expect(cutList.boards[0].isCustomLength).toBe(false);
    expect(cutList.boards[0].segments).toHaveLength(2);
    expect(cutList.bom).toHaveLength(1);
    expect(cutList.bom[0].stockLabel).toBe('2x6');
    expect(cutList.bom[0].boardLength).toBe(144);
    expect(cutList.bom[0].boardLengthLabel).toBe("12'-0\"");
    expect(cutList.bom[0].quantity).toBe(1);

    // JSON round-trip
    const projectFile: ProjectFile = {
      schemaVersion: PROJECT_SCHEMA_VERSION,
      name: 'Oversized Bench',
      settings: createDefaultSettings(),
      cutScript: benchDsl,
      assembly: { instances },
    };
    const reparsed = parseProjectFile(serializeProject(projectFile));
    expect(reparsed).toEqual(projectFile);

    // PDF generation
    const doc = generatePlanPdf({
      projectName: reparsed.name,
      kerf: reparsed.settings.kerf,
      cutList,
      capturedViews: makeStubCapturedViews({ length: 100, width: 45.5, height: 1.5 }),
      date: new Date('2026-12-07T12:00:00Z'),
    });
    const rawPdf = doc.output();
    const decodedPdf = decodePdfStreams(rawPdf);
    expect(rawPdf.startsWith('%PDF-')).toBe(true);
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(3);
    expect(decodedPdf).toContain('OVERSIZED BENCH — ASSEMBLY PLAN');
    expect(decodedPdf).toContain('2x6');
    expect(decodedPdf).toContain("12'-0\"");
    expect(decodedPdf).toContain('bench_span');
    expect(decodedPdf).toContain('bench_apron');
  });

  it('Ripped Frame fixture: rip + 45° mitered corner mate/flush -> angled kerf cutlist -> JSON round-trip -> PDF', () => {
    const frameDsl = `# Picture frame ripped from 1x6 stock to 2 1/2" wide with 45° miters
stock 1x6 8'
rip 2 1/2" -> @, _offcut
crosscut 24" miter 45 -> frame_rail, @
# Square the offcut end before cutting the stile to an exact 18" long point
trim left 3"
crosscut 18" miter 45 -> frame_stile, _

select frame_rail
trim left 0" miter -45

select frame_stile
trim left 0" miter -45
`;
    const evalResult = evaluateCutScript(frameDsl, { kerf: DEFAULT_KERF });
    expect(evalResult.diagnostics).toEqual([]);
    expect(Array.from(evalResult.parts.keys()).sort()).toEqual([
      'frame_rail',
      'frame_stile',
    ]);

    const railPart = evalResult.parts.get('frame_rail')!;
    const stilePart = evalResult.parts.get('frame_stile')!;
    assertWatertightAndCentered(railPart);
    assertWatertightAndCentered(stilePart);

    // Ripped width is 2.5" (from nominal 1x6 5.5" stock)
    expect(railPart.stockProfile.label).toBe('1x6');
    expect(railPart.dimensions.width).toBeCloseTo(2.5, 5);
    expect(railPart.dimensions.length).toBeCloseTo(24, 5);
    expect(stilePart.dimensions.width).toBeCloseTo(2.5, 5);
    expect(stilePart.dimensions.length).toBeCloseTo(18, 5);

    // Mate 45° miter faces of rail and stile to form an exact 90° picture-frame corner,
    // then flush their top (+Y) faces coplanar
    const rail1: PartInstance = dropInstanceToFloor(
      {
        id: 'rail-1',
        label: 'frame_rail #1',
        partId: 'frame_rail',
        position: [0, 0, 0],
        quaternion: [0, 0, 0, 1],
      },
      railPart,
    );
    const rawStile1: PartInstance = {
      id: 'stile-1',
      label: 'frame_stile #1',
      partId: 'frame_stile',
      position: [15, 2, 10],
      quaternion: [0, 0, 0, 1],
    };

    const railRightMiter = railPart.faces.find(
      (f) => f.origin === 'cut' && f.normal.x > 0.1,
    )!;
    const stileLeftMiter = stilePart.faces.find(
      (f) => f.origin === 'cut' && f.normal.x < -0.1,
    )!;
    expect(railRightMiter).toBeDefined();
    expect(stileLeftMiter).toBeDefined();

    const matedStile = mateFaces(rawStile1, stileLeftMiter, rail1, railRightMiter);
    const railTopFace = railPart.faces.find((f) => f.normal.y > 0.9)!;
    const stileTopFace = stilePart.faces.find((f) => f.normal.y > 0.9)!;
    const cornerStile = flushFaces(matedStile, stileTopFace, rail1, railTopFace);

    // Check mitered faces remain opposing and coplanar, and top faces are flush
    const stileMiterFrame = getWorldFaceFrame(stileLeftMiter, cornerStile);
    const railMiterFrame = getWorldFaceFrame(railRightMiter, rail1);
    expect(vecDot(stileMiterFrame.normal, railMiterFrame.normal)).toBeLessThan(
      -1 + 1e-5,
    );

    const stileTopFrame = getWorldFaceFrame(stileTopFace, cornerStile);
    const railTopFrame = getWorldFaceFrame(railTopFace, rail1);
    expect(vecDot(stileTopFrame.normal, railTopFrame.normal)).toBeGreaterThan(
      1 - 1e-6,
    );
    expect(stileTopFrame.centroid.y).toBeCloseTo(railTopFrame.centroid.y, 5);

    // 2 rails + 2 stiles = 4 frame pieces
    const instances: PartInstance[] = [
      rail1,
      { ...rail1, id: 'rail-2', label: 'frame_rail #2', position: [0, rail1.position[1], 18] },
      cornerStile,
      { ...cornerStile, id: 'stile-2', label: 'frame_stile #2', position: [-12, cornerStile.position[1], 9] },
    ];

    // Cut-list optimization: 24+24+18+18 = 84" + 3 angled kerfs (~0.177" each) <= 96" -> 1 ripped 1x6 @ 8'-0"
    const cutList = optimizeCutList(evalResult.parts, instances, DEFAULT_KERF);
    assertCutListInvariants(cutList, 4);

    expect(cutList.boards).toHaveLength(1);
    expect(cutList.boards[0].boardLength).toBe(96);
    expect(cutList.boards[0].rippedWidth).toBeCloseTo(2.5, 4);
    expect(cutList.boards[0].headerLabel).toContain('1x6');
    expect(cutList.boards[0].headerLabel).toContain('2 1/2"');

    // Angled 45° projected kerf between segments: 0.125 / cos(45°) ≈ 0.17678"
    const expectedProjectedKerf = computeProjectedKerf(DEFAULT_KERF, {
      miterDeg: 45,
      bevelDeg: 0,
    });
    expect(cutList.boards[0].segments[0].kerfAfter).toBeCloseTo(
      expectedProjectedKerf,
      4,
    );

    expect(cutList.bom).toHaveLength(1);
    expect(cutList.bom[0].stockLabel).toBe('1x6');
    expect(cutList.bom[0].rippedNote).toContain('2 1/2"');

    // JSON round-trip
    const projectFile: ProjectFile = {
      schemaVersion: PROJECT_SCHEMA_VERSION,
      name: 'Ripped Picture Frame',
      settings: createDefaultSettings(),
      cutScript: frameDsl,
      assembly: { instances },
    };
    const reparsed = parseProjectFile(serializeProject(projectFile));
    expect(reparsed).toEqual(projectFile);

    // PDF generation
    const doc = generatePlanPdf({
      projectName: reparsed.name,
      kerf: reparsed.settings.kerf,
      cutList,
      capturedViews: makeStubCapturedViews({ length: 24, width: 18, height: 0.75 }),
      date: new Date('2026-12-07T12:00:00Z'),
    });
    const rawPdf = doc.output();
    const decodedPdf = decodePdfStreams(rawPdf);
    expect(rawPdf.startsWith('%PDF-')).toBe(true);
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(3);
    expect(decodedPdf).toContain('RIPPED PICTURE FRAME — ASSEMBLY PLAN');
    expect(decodedPdf).toContain('1x6');
    expect(decodedPdf).toContain('2 1/2"');
    expect(decodedPdf).toContain('frame_rail');
    expect(decodedPdf).toContain('frame_stile');
  });
});
