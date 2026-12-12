import { describe, expect, it } from 'vitest';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { GALLERY_PROJECTS } from '../defaults/gallery';
import { extractDrawingVariables } from '../drawing/geometry';
import { evaluateCutScript } from '../dsl/evaluator';
import type { ExternalVariable } from '../dsl/expr';
import type { ConvexPart, Vec3 } from '../types';
import { extractPartEdges } from './alignment';
import { computeBoundingBox, createBoxPart } from './halfSpace';
import {
  buildPartEdgesGeometry,
  buildPartGeometry,
  buildPartGeometryWithPaints,
  collectCoplanarFaceIds,
  extractPartCreaseEdges,
  type PartCreaseSegment,
} from './meshBuilder';

function evalPart(script: string, partName: string): ConvexPart {
  const res = evaluateCutScript(script, 0.125);
  const errors = res.diagnostics.filter((d) => d.severity === 'error');
  expect(errors).toEqual([]);
  const part = res.parts.get(partName);
  expect(part, `Expected part "${partName}"`).toBeDefined();
  return part!;
}

function segLength(seg: PartCreaseSegment): number {
  return Math.hypot(
    seg.end.x - seg.start.x,
    seg.end.y - seg.start.y,
    seg.end.z - seg.start.z,
  );
}

/**
 * Returns all crease segments whose BOTH endpoints lie on the plane `y ≈ planeY`.
 */
function segmentsOnYPlane(
  segments: readonly PartCreaseSegment[],
  planeY: number,
  eps = 1e-3,
): PartCreaseSegment[] {
  return segments.filter(
    (s) =>
      Math.abs(s.start.y - planeY) <= eps && Math.abs(s.end.y - planeY) <= eps,
  );
}

/**
 * True if a segment on a constant-Y plane lies strictly along one of the 4 outer
 * perimeter lines of `[minX, maxX] × [minZ, maxZ]`.
 */
function isOuterPerimeterEdgeXZ(
  seg: PartCreaseSegment,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  eps = 1e-3,
): boolean {
  const onMinX =
    Math.abs(seg.start.x - minX) <= eps && Math.abs(seg.end.x - minX) <= eps;
  const onMaxX =
    Math.abs(seg.start.x - maxX) <= eps && Math.abs(seg.end.x - maxX) <= eps;
  const onMinZ =
    Math.abs(seg.start.z - minZ) <= eps && Math.abs(seg.end.z - minZ) <= eps;
  const onMaxZ =
    Math.abs(seg.start.z - maxZ) <= eps && Math.abs(seg.end.z - maxZ) <= eps;
  return onMinX || onMaxX || onMinZ || onMaxZ;
}

describe('extractPartCreaseEdges & buildPartEdgesGeometry', () => {
  it('emits exactly 12 clean edges for a simple rectangular box', () => {
    const box = createBoxPart(
      'beam',
      { label: '2x4', thickness: 1.5, width: 3.5, isNominal: true },
      36,
    );
    const segments = extractPartCreaseEdges(box, 15);
    expect(segments).toHaveLength(12);

    const lengths = segments.map(segLength).sort((a, b) => a - b);
    // 4 × 1.5", 4 × 3.5", 4 × 36"
    for (let i = 0; i < 4; i++) expect(lengths[i]).toBeCloseTo(1.5, 5);
    for (let i = 4; i < 8; i++) expect(lengths[i]).toBeCloseTo(3.5, 5);
    for (let i = 8; i < 12; i++) expect(lengths[i]).toBeCloseTo(36, 5);

    const edgesGeo = buildPartEdgesGeometry(box, 15);
    const pos = edgesGeo.getAttribute('position');
    expect(pos.count).toBe(24);
    expect(pos.itemSize).toBe(3);
    expect(edgesGeo.boundingBox).not.toBeNull();
    expect(edgesGeo.boundingSphere).not.toBeNull();

    // Compatible with LineSegmentsGeometry.setPositions(...) used by PdfRenderer
    const lineGeo = new LineSegmentsGeometry();
    lineGeo.setPositions(pos.array as Float32Array);
    expect(lineGeo.getAttribute('instanceStart').count).toBe(12);
    lineGeo.dispose();
    edgesGeo.dispose();
  });

  it('preserves all true miter crease edges on a double-mitered board', () => {
    const mitered = evalPart(
      [
        "stock 2x4 8'",
        'trim left 2" miter 30',
        'crosscut 24" miter -45 as mitered',
      ].join('\n'),
      'mitered',
    );
    const segments = extractPartCreaseEdges(mitered, 15);
    // A mitered prism still has 6 faces and 12 crease edges
    expect(segments).toHaveLength(12);

    // Angled end faces produce diagonal edges in XZ (both |dx| > 0.5 and |dz| > 0.5)
    const diagonalEdges = segments.filter(
      (s) =>
        Math.abs(s.end.x - s.start.x) > 0.5 &&
        Math.abs(s.end.z - s.start.z) > 0.5,
    );
    expect(diagonalEdges).toHaveLength(4);
  });

  it('eliminates ALL phantom coplanar cell-split lines on the flat back face of a board with 3 dados + back rabbet', () => {
    const side = evalPart(
      [
        "stock 1x10 8'",
        'crosscut 36" as side',
        'select side',
        'dado 2 1/2" width 3/4" depth 1/4"',
        'dado 13 1/2" width 3/4" depth 1/4"',
        'dado 24 1/2" width 3/4" depth 1/4"',
        'groove 0" width 3/8" depth 1/4" from back',
      ].join('\n'),
      'side',
    );

    const bbox = computeBoundingBox(side.faces);
    // Confirm the convex-cell decomposition actually split the flat -Y face into multiple coplanar sub-faces
    const flatBackSubFaces = side.faces.filter((f) => f.normal.y < -0.99);
    expect(flatBackSubFaces.length).toBeGreaterThan(4);

    const segments = extractPartCreaseEdges(side, 15);
    const flatBackEdges = segmentsOnYPlane(segments, bbox.min.y);

    // ZERO interior lines on the flat outside face — ONLY the 4 outer perimeter edges!
    expect(flatBackEdges).toHaveLength(4);
    for (const edge of flatBackEdges) {
      expect(
        isOuterPerimeterEdgeXZ(edge, bbox.min.x, bbox.max.x, bbox.min.z, bbox.max.z),
      ).toBe(true);
    }

    // Dado walls/floors/lips and rabbet edges on the joinery side ARE preserved
    const floorY = bbox.max.y - 0.25;
    const floorEdges = segmentsOnYPlane(segments, floorY);
    expect(floorEdges.length).toBeGreaterThanOrEqual(8);

    const verticalJoineryEdges = segments.filter(
      (s) =>
        Math.abs(s.start.x - s.end.x) < 1e-3 &&
        Math.abs(s.start.z - s.end.z) < 1e-3 &&
        Math.abs(Math.abs(s.end.y - s.start.y) - 0.25) < 1e-3,
    );
    expect(verticalJoineryEdges.length).toBeGreaterThanOrEqual(8);
  });

  it('eliminates ALL phantom lines on the flat outside faces of Dado & Rabbet Bookshelf upright_l and upright_r', () => {
    const bookshelf = GALLERY_PROJECTS.find((p) => p.id === 'dado-bookshelf');
    expect(bookshelf).toBeDefined();

    expect(bookshelf!.project.drawing).toBeDefined();
    const vars = extractDrawingVariables(bookshelf!.project.drawing!);
    const externalVars = new Map<string, ExternalVariable>(
      vars.map((v) => [v.name, { value: v.value, unit: v.unit }]),
    );
    const evalRes = evaluateCutScript(
      bookshelf!.project.cutScript,
      bookshelf!.project.settings.kerf,
      { externalVars },
    );
    expect(evalRes.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    for (const partId of ['upright_l', 'upright_r'] as const) {
      const part = evalRes.parts.get(partId);
      expect(part).toBeDefined();

      const bbox = computeBoundingBox(part!.faces);
      // Confirm multi-cell split on the flat outside -Y face
      const flatBackSubFaces = part!.faces.filter((f) => f.normal.y < -0.99);
      expect(flatBackSubFaces.length).toBeGreaterThan(8);

      const segments = extractPartCreaseEdges(part!, 15);
      const flatBackEdges = segmentsOnYPlane(segments, bbox.min.y);

      // Strictly ONLY the 4 outer perimeter edges on the flat outside face (0 interior lines!)
      expect(flatBackEdges).toHaveLength(4);
      const backLengths = flatBackEdges.map(segLength).sort((a, b) => a - b);
      expect(backLengths[0]).toBeCloseTo(9.25, 4);
      expect(backLengths[1]).toBeCloseTo(9.25, 4);
      expect(backLengths[2]).toBeCloseTo(36, 4);
      expect(backLengths[3]).toBeCloseTo(36, 4);
      for (const edge of flatBackEdges) {
        expect(
          isOuterPerimeterEdgeXZ(edge, bbox.min.x, bbox.max.x, bbox.min.z, bbox.max.z),
        ).toBe(true);
      }

      // Shift-edge picking (`extractPartEdges`) also has ZERO phantom edges on the flat outside face
      const pickEdges = extractPartEdges(part!);
      const pickBackEdges = pickEdges.filter(
        (e) =>
          Math.abs(e.start.y - bbox.min.y) <= 1e-3 &&
          Math.abs(e.end.y - bbox.min.y) <= 1e-3,
      );
      expect(pickBackEdges).toHaveLength(4);

      // All 3 dados + top rabbet + rear groove features on the inner +Y side are still represented
      const floorY = bbox.max.y - 0.25;
      const floorEdges = segmentsOnYPlane(segments, floorY);
      expect(floorEdges.length).toBeGreaterThanOrEqual(16);

      const topSurfaceEdges = segmentsOnYPlane(segments, bbox.max.y);
      expect(topSurfaceEdges.length).toBeGreaterThanOrEqual(16);
    }
  });

  it('preserves outer + interior hole edges for a through-cutout pocket with 0 internal cell split lines', () => {
    const panel = evalPart(
      [
        "stock 1x10 8'",
        'crosscut 24" as panel',
        'select panel',
        'cutout x 8" z 2" size 6" 4"',
      ].join('\n'),
      'panel',
    );

    const bbox = computeBoundingBox(panel.faces);
    const segments = extractPartCreaseEdges(panel, 15);

    // On BOTH flat faces (+Y and -Y), there must be EXACTLY 8 edges:
    // 4 outer board perimeter edges + 4 interior cutout hole edges (ZERO internal cell split seams!)
    for (const faceY of [bbox.min.y, bbox.max.y]) {
      const planeEdges = segmentsOnYPlane(segments, faceY);
      expect(planeEdges).toHaveLength(8);

      const outerEdges = planeEdges.filter((e) =>
        isOuterPerimeterEdgeXZ(e, bbox.min.x, bbox.max.x, bbox.min.z, bbox.max.z),
      );
      const holeEdges = planeEdges.filter(
        (e) =>
          !isOuterPerimeterEdgeXZ(e, bbox.min.x, bbox.max.x, bbox.min.z, bbox.max.z),
      );
      expect(outerEdges).toHaveLength(4);
      expect(holeEdges).toHaveLength(4);

      const holeLengths = holeEdges.map(segLength).sort((a, b) => a - b);
      expect(holeLengths[0]).toBeCloseTo(4, 4);
      expect(holeLengths[1]).toBeCloseTo(4, 4);
      expect(holeLengths[2]).toBeCloseTo(6, 4);
      expect(holeLengths[3]).toBeCloseTo(6, 4);
    }

    // Plus 4 outer vertical corners + 4 inner cutout vertical corners = 8 vertical edges -> 24 total!
    expect(segments).toHaveLength(24);
  });

  it('handles groove + crossing dado T-junctions cleanly for both equal and unequal depths', () => {
    // 1. Equal-depth crossing (dado 1/4" + groove 1/4"): coplanar floor cross has 0 phantom floor seams
    const equalCross = evalPart(
      [
        "stock 1x8 8'",
        'crosscut 20" as board',
        'select board',
        'dado 9" width 1" depth 1/4"',
        'groove 3" width 1" depth 1/4" from front',
      ].join('\n'),
      'board',
    );
    const eqBbox = computeBoundingBox(equalCross.faces);
    const eqSegments = extractPartCreaseEdges(equalCross, 15);

    // Flat back face (-Y): strictly 4 outer perimeter edges
    const eqBackEdges = segmentsOnYPlane(eqSegments, eqBbox.min.y);
    expect(eqBackEdges).toHaveLength(4);

    // Coplanar recessed floor (y = +0.125): a clean '+' cross polygon has 12 boundary edges
    // (8 interior wall-to-floor edges + 4 open end edges), with ZERO internal intersection lines!
    const eqFloorEdges = segmentsOnYPlane(eqSegments, eqBbox.max.y - 0.25);
    expect(eqFloorEdges).toHaveLength(12);

    // 2. Unequal-depth crossing (dado 1/4" + deeper groove 3/8"): step edges inside crossing preserved
    const unequalCross = evalPart(
      [
        "stock 1x8 8'",
        'crosscut 20" as board',
        'select board',
        'dado 9" width 1" depth 1/4"',
        'groove 3" width 1" depth 3/8" from front',
      ].join('\n'),
      'board',
    );
    const uneqBbox = computeBoundingBox(unequalCross.faces);
    const uneqSegments = extractPartCreaseEdges(unequalCross, 15);

    // Flat back face (-Y): still strictly 4 outer perimeter edges
    const uneqBackEdges = segmentsOnYPlane(uneqSegments, uneqBbox.min.y);
    expect(uneqBackEdges).toHaveLength(4);

    // Deep groove floor (y = max.y - 0.375) runs uninterrupted from end to end (4 perimeter edges)
    const deepFloorEdges = segmentsOnYPlane(uneqSegments, uneqBbox.max.y - 0.375);
    expect(deepFloorEdges).toHaveLength(4);

    // Shallower dado floor (y = max.y - 0.25) is split into 2 rectangles on either side of the deep groove (8 edges)
    const shallowFloorEdges = segmentsOnYPlane(uneqSegments, uneqBbox.max.y - 0.25);
    expect(shallowFloorEdges).toHaveLength(8);
  });

  it('respects thresholdDeg by suppressing shallow dihedral bends below threshold and keeping them above', () => {
    // Two adjacent quads meeting at a 10° dihedral bend along X = 0
    const rad = (10 * Math.PI) / 180;
    const ny = Math.cos(rad);
    const nx = Math.sin(rad);
    const pRight: Vec3 = { x: Math.cos(rad), y: -Math.sin(rad), z: 0 };

    const makeFace = (id: string, normal: Vec3, vertices: Vec3[]) => ({
      id,
      normal,
      vertices,
      centroid: {
        x: vertices.reduce((s, v) => s + v.x, 0) / vertices.length,
        y: vertices.reduce((s, v) => s + v.y, 0) / vertices.length,
        z: vertices.reduce((s, v) => s + v.z, 0) / vertices.length,
      },
      origin: 'cut' as const,
    });

    const shallowFoldPart: ConvexPart = {
      id: 'shallow-fold',
      stockProfile: { label: 'custom', thickness: 1, width: 1 },
      faces: [
        makeFace('f-left', { x: 0, y: 1, z: 0 }, [
          { x: -1, y: 0, z: 0 },
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 0, z: -1 },
          { x: -1, y: 0, z: -1 },
        ]),
        makeFace('f-right', { x: nx, y: ny, z: 0 }, [
          { x: 0, y: 0, z: 0 },
          { x: pRight.x, y: pRight.y, z: 0 },
          { x: pRight.x, y: pRight.y, z: -1 },
          { x: 0, y: 0, z: -1 },
        ]),
      ],
      dimensions: { length: 2, thickness: 1, width: 1 },
      previewTransform: {
        stockCenter: { x: 0, y: 0, z: 0 },
        explodeOffset: { x: 0, y: 0, z: 0 },
      },
    };

    const hasCenterSeam = (segs: PartCreaseSegment[]) =>
      segs.some(
        (s) =>
          Math.abs(s.start.x) < 1e-3 &&
          Math.abs(s.end.x) < 1e-3 &&
          Math.abs(s.start.y) < 1e-3 &&
          Math.abs(s.end.y) < 1e-3,
      );

    // At 15° threshold, the 10° bend is suppressed
    expect(hasCenterSeam(extractPartCreaseEdges(shallowFoldPart, 15))).toBe(false);
    // At 5° threshold, the 10° bend is kept
    expect(hasCenterSeam(extractPartCreaseEdges(shallowFoldPart, 5))).toBe(true);
  });
});

describe('buildPartGeometryWithPaints & collectCoplanarFaceIds', () => {
  it('returns ungrouped geometry with empty palette when facePaints is omitted or empty', () => {
    const box = createBoxPart(
      'beam',
      { label: '2x4', thickness: 1.5, width: 3.5, isNominal: true },
      24,
    );
    const base = buildPartGeometry(box);
    const res1 = buildPartGeometryWithPaints(box);
    const res2 = buildPartGeometryWithPaints(box, {});

    expect(res1.paintPalette).toEqual([]);
    expect(res1.geometry.groups).toHaveLength(0);
    expect(res1.triangleToFaceId).toEqual(base.triangleToFaceId);
    expect(res2.paintPalette).toEqual([]);
    expect(res2.geometry.groups).toHaveLength(0);

    base.geometry.dispose();
    res1.geometry.dispose();
    res2.geometry.dispose();
  });

  it('groups unpainted faces at materialIndex 0 and deduplicated paints at 1..K with O(1) triangleToFaceId', () => {
    const box = createBoxPart(
      'panel',
      { label: '1x6', thickness: 0.75, width: 5.5, isNominal: true },
      18,
    );
    const [f0, f1, f2, f3] = box.faces;
    const { geometry, triangleToFaceId, paintPalette } =
      buildPartGeometryWithPaints(box, {
        [f0.id]: { color: '#26466D', translucency: 0 },
        [f1.id]: { color: '#26466d', translucency: 0 }, // same paint deduplicated
        [f2.id]: { color: '#5c3a21', translucency: 0.55 },
        [f3.id]: { color: '#ffffff', translucency: 1 }, // 100% bare -> treated as unpainted (group 0)
      });

    expect(paintPalette).toEqual([
      { color: '#26466d', translucency: 0 },
      { color: '#5c3a21', translucency: 0.55 },
    ]);

    // 3 non-empty groups: matIdx 0 (3 bare faces = 6 tris = 18 verts), matIdx 1 (2 faces = 4 tris = 12 verts), matIdx 2 (1 face = 2 tris = 6 verts)
    expect(geometry.groups).toEqual([
      { start: 0, count: 18, materialIndex: 0 },
      { start: 18, count: 12, materialIndex: 1 },
      { start: 30, count: 6, materialIndex: 2 },
    ]);
    expect(geometry.getAttribute('position').count).toBe(36);
    expect(triangleToFaceId).toHaveLength(12);

    // Every triangle in group 1 belongs to f0 or f1; every triangle in group 2 belongs to f2
    const g1Faces = new Set(triangleToFaceId.slice(6, 10));
    expect(g1Faces).toEqual(new Set([f0.id, f1.id]));
    const g2Faces = new Set(triangleToFaceId.slice(10, 12));
    expect(g2Faces).toEqual(new Set([f2.id]));

    geometry.dispose();
  });

  it('collects all coplanar sub-faces on the flat back of a dadoed bookshelf upright', () => {
    const upright = evalPart(
      [
        "stock 1x10 8'",
        'crosscut 36" as upright',
        'select upright',
        'dado 8" width 3/4" depth 1/4"',
        'dado 20" width 3/4" depth 1/4"',
      ].join('\n'),
      'upright',
    );

    // The flat bottom/back face (-Y normal) is split into multiple coplanar sub-faces by convex-cell decomposition
    const bottomSubFaces = upright.faces.filter((f) => f.normal.y < -0.999);
    expect(bottomSubFaces.length).toBeGreaterThan(1);

    const collected = collectCoplanarFaceIds(upright, bottomSubFaces[0].id);
    expect(new Set(collected)).toEqual(new Set(bottomSubFaces.map((f) => f.id)));

    // Clicking a dado floor (+Y at recessed depth) must NOT collect the outer +Y face (different plane offset)
    const upFaces = upright.faces.filter((f) => f.normal.y > 0.999);
    const maxY = Math.max(...upFaces.map((f) => f.centroid.y));
    const minY = Math.min(...upFaces.map((f) => f.centroid.y));
    expect(maxY - minY).toBeGreaterThan(0.2);

    const outerUp = upFaces.find((f) => Math.abs(f.centroid.y - maxY) < 1e-3)!;
    const dadoFloor = upFaces.find((f) => Math.abs(f.centroid.y - minY) < 1e-3)!;

    const outerIds = collectCoplanarFaceIds(upright, outerUp.id);
    expect(outerIds).not.toContain(dadoFloor.id);
    expect(outerIds.length).toBeGreaterThan(1);
  });
});
