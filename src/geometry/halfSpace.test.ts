import { describe, expect, it } from 'vitest';
import type { ConvexCell, ConvexPart, CutMeta, Face, JoineryFeatureMeta, StockProfile, Vec3 } from '../types.ts';
import {
  anchorCutPlane,
  centerPartOrigin,
  clipPartByHalfSpace,
  computeBoundingBox,
  computeCellVolume,
  computeCrosscutNormal,
  computePartVolume,
  computePolygonArea,
  computeRipNormal,
  createBoxPart,
  extractOuterFaces,
  getPartCells,
  splitPartByPlane,
  subtractConvexVolumeFromPart,
  vec3,
  vecCross,
  vecDistSq,
  vecDot,
  vecNeg,
  vecNormalize,
  vecSub,
} from './halfSpace.ts';
import type { HalfSpacePlane } from './halfSpace.ts';
import { buildFaceOverlayGeometry, buildPartGeometry, buildPartMesh } from './meshBuilder.ts';
import * as THREE from 'three';

const PROFILE_2X4: StockProfile = {
  label: '2x4',
  thickness: 1.5,
  width: 3.5,
  isNominal: true,
};

/**
 * Verify topological watertightness:
 *  - Euler characteristic V - E + F = 2
 *  - Every directed edge (u -> v) has an exact opposite twin (v -> u)
 *  - Every face has outward CCW winding matching face.normal
 */
function assertWatertightConvexPolyhedron(part: ConvexPart, tol = 1e-4): void {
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
    // Outward CCW winding check
    const area = computePolygonArea(face.vertices, face.normal);
    expect(area).toBeGreaterThan(1e-6);

    // Every vertex must lie on the face plane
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
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      undirectedEdges.add(`${lo}-${hi}`);
    }
  }

  // Every directed edge appears exactly once and has an exact opposite twin
  for (const [edge, count] of directedEdges.entries()) {
    expect(count).toBe(1);
    const [a, b] = edge.split('->');
    expect(directedEdges.get(`${b}->${a}`)).toBe(1);
  }

  const V = uniqueVerts.length;
  const E = undirectedEdges.size;
  const F = part.faces.length;
  expect(V - E + F).toBe(2);
}

function assertWatertightConvexCell(cell: ConvexCell, tol = 1e-4): void {
  const dummyPart: ConvexPart = {
    id: 'cell',
    stockProfile: PROFILE_2X4,
    faces: cell.faces,
    dimensions: { length: 1, thickness: 1, width: 1 },
    previewTransform: { stockCenter: vec3(0, 0, 0), explodeOffset: vec3(0, 0, 0) },
  };
  assertWatertightConvexPolyhedron(dummyPart, tol);
}

/**
 * Helper to build 6 outward half-space planes for an axis-aligned box:
 *   x in [xMin, xMax], y in [yMin, yMax], z in [zMin, zMax].
 */
function makeBoxPlanes(
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  zMin: number,
  zMax: number,
): HalfSpacePlane[] {
  return [
    { normal: vec3(-1, 0, 0), d: -xMin },
    { normal: vec3(1, 0, 0), d: xMax },
    { normal: vec3(0, -1, 0), d: -yMin },
    { normal: vec3(0, 1, 0), d: yMax },
    { normal: vec3(0, 0, -1), d: -zMin },
    { normal: vec3(0, 0, 1), d: zMax },
  ];
}

/**
 * Check whether two coplanar 3D convex polygons have strictly positive 2D overlap area
 * (using simple 2D Sutherland-Hodgman intersection in the plane of `fA`).
 */
function coplanarOverlapArea(fA: Face, fB: Face): number {
  const n = fA.normal;
  const ref = Math.abs(vecDot(n, vec3(0, 1, 0))) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0);
  const u = vecNormalize(vecCross(ref, n));
  const v = vecCross(n, u);
  const origin = fA.centroid;

  const proj = (verts: readonly Vec3[]): Array<{ x: number; y: number }> =>
    verts.map((p) => {
      const rel = vecSub(p, origin);
      return { x: vecDot(rel, u), y: vecDot(rel, v) };
    });

  const area2 = (poly: Array<{ x: number; y: number }>): number => {
    let a = 0;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      a += p.x * q.y - q.x * p.y;
    }
    return a * 0.5;
  };

  let polyA = proj(fA.vertices);
  if (area2(polyA) < 0) polyA = polyA.reverse();
  let polyB = proj(fB.vertices);
  if (area2(polyB) < 0) polyB = polyB.reverse();

  // Clip polyA against each CCW edge of polyB
  let subject = polyA;
  for (let i = 0; i < polyB.length && subject.length >= 3; i++) {
    const a = polyB[i];
    const b = polyB[(i + 1) % polyB.length];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len = Math.hypot(ex, ey);
    if (len < 1e-9) continue;
    // Outward normal of CCW edge
    const nx = ey / len;
    const ny = -ex / len;
    const d = nx * a.x + ny * a.y;

    const nextPoly: Array<{ x: number; y: number }> = [];
    for (let j = 0; j < subject.length; j++) {
      const p1 = subject[j];
      const p2 = subject[(j + 1) % subject.length];
      const s1 = nx * p1.x + ny * p1.y - d;
      const s2 = nx * p2.x + ny * p2.y - d;
      const in1 = s1 <= 1e-7;
      const in2 = s2 <= 1e-7;
      if (in1 && in2) {
        nextPoly.push(p2);
      } else if (in1 && !in2) {
        const t = -s1 / (s2 - s1);
        nextPoly.push({ x: p1.x + t * (p2.x - p1.x), y: p1.y + t * (p2.y - p1.y) });
      } else if (!in1 && in2) {
        const t = -s1 / (s2 - s1);
        nextPoly.push({ x: p1.x + t * (p2.x - p1.x), y: p1.y + t * (p2.y - p1.y) });
        nextPoly.push(p2);
      }
    }
    subject = nextPoly;
  }

  return subject.length >= 3 ? Math.abs(area2(subject)) : 0;
}

/**
 * Verify all invariants on a multi-cell non-convex part:
 * - Every cell in `getPartCells(part)` is a watertight convex polyhedron (V-E+F=2)
 * - Every outer face has unique ID, outward CCW winding, positive area > 1e-5, and coplanar vertices
 * - ZERO anti-parallel coplanar overlapping faces (no internal shared walls!)
 * - ZERO same-normal coplanar overlapping faces (no z-fighting duplicates!)
 * - Both `computePartVolume(part)` (sum of cells) and `computeCellVolume(part.faces)` (outer shell)
 *   match `expectedVolume`
 * - `buildPartGeometry(part)` produces valid finite triangles
 */
function assertCleanNonConvexPart(part: ConvexPart, expectedVolume: number): void {
  const cells = getPartCells(part);
  expect(cells.length).toBeGreaterThanOrEqual(1);
  for (const cell of cells) {
    assertWatertightConvexCell(cell);
    expect(computeCellVolume(cell.faces)).toBeGreaterThan(1e-6);
  }

  const seenIds = new Set<string>();
  for (const face of part.faces) {
    expect(seenIds.has(face.id)).toBe(false);
    seenIds.add(face.id);
    expect(face.vertices.length).toBeGreaterThanOrEqual(3);
    expect(computePolygonArea(face.vertices, face.normal)).toBeGreaterThan(1e-5);
    const planeD = vecDot(face.normal, face.vertices[0]);
    for (const v of face.vertices) {
      expect(Math.abs(vecDot(face.normal, v) - planeD)).toBeLessThan(1e-4);
    }
  }

  // Zero internal (anti-parallel) or duplicate (parallel) overlapping coplanar faces
  for (let i = 0; i < part.faces.length; i++) {
    const fA = part.faces[i];
    const dA = vecDot(fA.normal, fA.centroid);
    for (let j = i + 1; j < part.faces.length; j++) {
      const fB = part.faces[j];
      const dotN = vecDot(fA.normal, fB.normal);
      if (Math.abs(dotN) < 0.9999) continue;
      if (Math.abs(vecDot(fA.normal, fB.centroid) - dA) >= 1e-4) continue;
      expect(coplanarOverlapArea(fA, fB)).toBeLessThan(1e-5);
    }
  }

  expect(computePartVolume(part)).toBeCloseTo(expectedVolume, 5);
  expect(computeCellVolume(part.faces)).toBeCloseTo(expectedVolume, 5);

  const { geometry, triangleToFaceId } = buildPartGeometry(part);
  expect(triangleToFaceId.length).toBeGreaterThan(0);
  const pos = geometry.getAttribute('position');
  expect(pos.count).toBe(triangleToFaceId.length * 3);
  geometry.dispose();
}

describe('halfSpace convex geometry engine', () => {
  it('creates a watertight 2x4 stock box with outward CCW faces and exact volume', () => {
    const box = createBoxPart('stock', PROFILE_2X4, 96);
    assertWatertightConvexPolyhedron(box);
    expect(box.faces).toHaveLength(6);
    expect(computePartVolume(box)).toBeCloseTo(96 * 1.5 * 3.5, 6);
    expect(box.dimensions).toEqual({ length: 96, thickness: 1.5, width: 3.5 });
  });

  it('enforces stop-block kerf accuracy: crosscut 32" gives exact 32.0" <partA> and L-32-k <partB>', () => {
    const kerf = 0.125;
    const box = createBoxPart('board', PROFILE_2X4, 96);
    const n = computeCrosscutNormal(0, 0, 'left');
    const d = anchorCutPlane(box, n, 'x', 32);

    const { partA, partB } = splitPartByPlane(box, n, d, kerf, {
      lineNumber: 2,
      kind: 'crosscut',
      miterDeg: 0,
      bevelDeg: 0,
    });

    expect(partA).not.toBeNull();
    expect(partB).not.toBeNull();
    assertWatertightConvexPolyhedron(partA!);
    assertWatertightConvexPolyhedron(partB!);

    expect(partA!.dimensions.length).toBeCloseTo(32.0, 9);
    expect(partB!.dimensions.length).toBeCloseTo(96 - 32 - kerf, 9);

    // Exact volume conservation: vol(A) + vol(B) + vol(kerf) = vol(orig)
    const origVol = computePartVolume(box);
    const volA = computePartVolume(partA!);
    const volB = computePartVolume(partB!);
    const kerfVol = kerf * PROFILE_2X4.thickness * PROFILE_2X4.width;
    expect(volA + volB + kerfVol).toBeCloseTo(origVol, 6);
  });

  it('conserves volume and maintains Euler V-E+F=2 on compound miter + bevel split', () => {
    const kerf = 0.125;
    const box = createBoxPart('board', PROFILE_2X4, 96);
    const miterDeg = 22.5;
    const bevelDeg = 30;
    const n = computeCrosscutNormal(miterDeg, bevelDeg, 'left');
    const d = anchorCutPlane(box, n, 'x', 32);

    const { partA, partB } = splitPartByPlane(box, n, d, kerf, {
      lineNumber: 3,
      kind: 'crosscut',
      miterDeg,
      bevelDeg,
    });

    expect(partA).not.toBeNull();
    expect(partB).not.toBeNull();
    assertWatertightConvexPolyhedron(partA!);
    assertWatertightConvexPolyhedron(partB!);

    // Continuous long-point length is strictly 32.0" even for compound angles
    expect(partA!.dimensions.length).toBeCloseTo(32.0, 9);

    // Check outward CCW cap face normals on both halves
    const capA = partA!.faces.find((f) => f.origin === 'cut')!;
    const capB = partB!.faces.find((f) => f.origin === 'cut')!;
    expect(capA).toBeDefined();
    expect(capB).toBeDefined();
    expect(vecDot(capA.normal, n)).toBeCloseTo(1, 9);
    expect(vecDot(capB.normal, vecNeg(n))).toBeCloseTo(1, 9);

    // Verify cap polygon cross-product agrees with outward normal
    const e1 = vecSub(capA.vertices[1], capA.vertices[0]);
    const e2 = vecSub(capA.vertices[2], capA.vertices[0]);
    expect(vecDot(vecCross(e1, e2), capA.normal)).toBeGreaterThan(0);

    // Exact volume conservation for angled kerf slab: vol(kerf) = kerf * capArea
    const capArea = computePolygonArea(capA.vertices, capA.normal);
    const expectedCapArea =
      (PROFILE_2X4.thickness * PROFILE_2X4.width) /
      (Math.cos((miterDeg * Math.PI) / 180) * Math.cos((bevelDeg * Math.PI) / 180));
    expect(capArea).toBeCloseTo(expectedCapArea, 6);

    const origVol = computePartVolume(box);
    expect(computePartVolume(partA!) + computePartVolume(partB!) + kerf * capArea).toBeCloseTo(
      origVol,
      6,
    );
  });

  it('handles coplanar no-op trim (trim left 0" at 0 deg) without duplicating faces', () => {
    const box = createBoxPart('board', PROFILE_2X4, 48);
    // Keep right side (x >= 0) => outward normal (-1, 0, 0), d = 0
    const keepOut = vecNeg(computeCrosscutNormal(0, 0, 'left'));
    const dKeep = anchorCutPlane(box, keepOut, 'x', 0);
    const res = clipPartByHalfSpace(box, keepOut, dKeep);

    expect(res.status).toBe('unchanged');
    expect(res.part).toBe(box);
    expect(res.part!.faces).toHaveLength(6);
  });

  it('handles continuous long-point 0" miter trim (trim left 0" miter 15) with zero discontinuity', () => {
    const box = createBoxPart('leg', PROFILE_2X4, 32);
    const keepOut = vecNeg(computeCrosscutNormal(15, 0, 'left'));
    const d0 = anchorCutPlane(box, keepOut, 'x', 0);
    const res0 = clipPartByHalfSpace(box, keepOut, d0, {
      lineNumber: 7,
      kind: 'trim',
      miterDeg: 15,
      bevelDeg: 0,
    });

    expect(res0.status).toBe('clipped');
    expect(res0.part).not.toBeNull();
    assertWatertightConvexPolyhedron(res0.part!);
    // Long-point length remains exact 32.0"!
    expect(res0.part!.dimensions.length).toBeCloseTo(32.0, 9);

    // Verify continuity as dist -> 0 (compare dist=0 vs dist=1e-3)
    const dEps = anchorCutPlane(box, keepOut, 'x', 1e-3);
    const resEps = clipPartByHalfSpace(box, keepOut, dEps);
    expect(resEps.part!.dimensions.length).toBeCloseTo(32.0 - 1e-3, 9);
    expect(Math.abs(computePartVolume(res0.part!) - computePartVolume(resEps.part!))).toBeLessThan(
      0.01,
    );
  });

  it('supports beveled rip cuts with exact long-point width and volume conservation', () => {
    const kerf = 0.125;
    const box = createBoxPart('board', PROFILE_2X4, 48);
    const bevelDeg = 30;
    const n = computeRipNormal(bevelDeg, 'front');
    const d = anchorCutPlane(box, n, 'z', 3.5 - 2.0); // 2.0" from front (maxZ = 3.5)

    const { partA, partB } = splitPartByPlane(box, n, d, kerf, {
      lineNumber: 4,
      kind: 'rip',
      miterDeg: 0,
      bevelDeg,
    });

    expect(partA).not.toBeNull();
    expect(partB).not.toBeNull();
    assertWatertightConvexPolyhedron(partA!);
    assertWatertightConvexPolyhedron(partB!);
    expect(partA!.dimensions.width).toBeCloseTo(2.0, 9);

    const capA = partA!.faces.find((f) => f.origin === 'cut')!;
    const capArea = computePolygonArea(capA.vertices, capA.normal);
    expect(computePartVolume(partA!) + computePartVolume(partB!) + kerf * capArea).toBeCloseTo(
      computePartVolume(box),
      6,
    );
  });

  it('re-zeros part local origin to bounding-box center while preserving stockCenter & dimensions', () => {
    const box = createBoxPart('board', PROFILE_2X4, 96);
    const n = computeCrosscutNormal(15, 0, 'left');
    const d = anchorCutPlane(box, n, 'x', 32);
    const { partB } = splitPartByPlane(box, n, d, 0.125);
    expect(partB).not.toBeNull();

    const beforeBbox = computeBoundingBox(partB!.faces);
    const centered = centerPartOrigin(partB!);
    const afterBbox = computeBoundingBox(centered.faces);

    assertWatertightConvexPolyhedron(centered);
    expect(afterBbox.center.x).toBeCloseTo(0, 9);
    expect(afterBbox.center.y).toBeCloseTo(0, 9);
    expect(afterBbox.center.z).toBeCloseTo(0, 9);
    expect(centered.previewTransform.stockCenter.x).toBeCloseTo(beforeBbox.center.x, 9);
    expect(centered.previewTransform.stockCenter.y).toBeCloseTo(beforeBbox.center.y, 9);
    expect(centered.previewTransform.stockCenter.z).toBeCloseTo(beforeBbox.center.z, 9);
    expect(centered.dimensions.length).toBeCloseTo(beforeBbox.size.x, 9);
    expect(centered.dimensions.thickness).toBeCloseTo(beforeBbox.size.y, 9);
    expect(centered.dimensions.width).toBeCloseTo(beforeBbox.size.z, 9);
  });

  it('computes exact compound miter and rip normals matching Section 4.3 formulas', () => {
    const nCut = computeCrosscutNormal(30, 15, 'left');
    const a = (30 * Math.PI) / 180;
    const b = (15 * Math.PI) / 180;
    expect(nCut.x).toBeCloseTo(Math.cos(a) * Math.cos(b), 10);
    expect(nCut.y).toBeCloseTo(Math.sin(b), 10);
    expect(nCut.z).toBeCloseTo(-Math.sin(a) * Math.cos(b), 10);

    const nRip = computeRipNormal(20, 'back');
    const r = (20 * Math.PI) / 180;
    expect(nRip.x).toBe(0);
    expect(nRip.y).toBeCloseTo(Math.sin(r), 10);
    expect(nRip.z).toBeCloseTo(Math.cos(r), 10);

    const nRipFront = computeRipNormal(20, 'front');
    expect(vecDot(nRip, nRipFront)).toBeCloseTo(-1, 10);
  });

  it('builds Three.js BufferGeometry with accurate triangleToFaceId and overlay geometry', () => {
    const box = centerPartOrigin(createBoxPart('rail', PROFILE_2X4, 24));
    const { geometry, triangleToFaceId } = buildPartGeometry(box);

    // 6 quad faces -> 12 triangles -> 36 vertices
    expect(triangleToFaceId).toHaveLength(12);
    expect(geometry.getAttribute('position').count).toBe(36);
    expect(geometry.getAttribute('normal').count).toBe(36);
    expect(geometry.userData.triangleToFaceId).toBe(triangleToFaceId);

    // Every logical face appears as 2 triangles
    for (const face of box.faces) {
      const trisForFace = triangleToFaceId.filter((id) => id === face.id);
      expect(trisForFace).toHaveLength(2);
    }

    const mesh = buildPartMesh(box, new THREE.MeshBasicMaterial());
    expect(mesh.userData.triangleToFaceId).toHaveLength(12);
    expect(mesh.userData.partId).toBe('rail');

    const overlay = buildFaceOverlayGeometry(box.faces[0], 0.01);
    expect(overlay.getAttribute('position').count).toBe(6);
    expect(overlay.userData.faceId).toBe(box.faces[0].id);

    // Verify normal offset shifted vertices along face.normal
    const pos = overlay.getAttribute('position');
    const origV0 = box.faces[0].vertices[0];
    const n0 = box.faces[0].normal;
    expect(pos.getX(0)).toBeCloseTo(origV0.x + n0.x * 0.01, 6);
    expect(pos.getY(0)).toBeCloseTo(origV0.y + n0.y * 0.01, 6);
    expect(pos.getZ(0)).toBeCloseTo(origV0.z + n0.z * 0.01, 6);

    // Ensure vec3 helper smoke check
    expect(vec3(1, 2, 3)).toEqual({ x: 1, y: 2, z: 3 });

    geometry.dispose();
    overlay.dispose();
    (mesh.material as THREE.Material).dispose();
  });
});

describe('non-convex convex-cell CSG subtraction & outer-face extraction', () => {
  const dadoCutMeta: CutMeta = {
    lineNumber: 5,
    kind: 'dado',
    miterDeg: 0,
    bevelDeg: 0,
  };

  it('subtracts a 3/4" x 3/8" dado from a 24" 2x4 with exact volume, dado floor/walls, and zero internal faces', () => {
    const board = createBoxPart('side', PROFILE_2X4, 24);
    // Dado from x=10 to x=10.75 (width 3/4"), depth 3/8" from top y=1.5 down to y=1.125, full width z in [0, 3.5]
    const planes = makeBoxPlanes(10, 10.75, 1.125, 2.0, -1, 4.5);
    const res = subtractConvexVolumeFromPart(board, planes, dadoCutMeta);

    expect(res.status).toBe('clipped');
    expect(res.part).not.toBeNull();
    const part = res.part!;
    expect(part.cells).toBeDefined();
    expect(part.cells!.length).toBe(3);

    const expectedVol = 24 * 1.5 * 3.5 - 0.75 * 0.375 * 3.5;
    assertCleanNonConvexPart(part, expectedVol);

    // Dado floor face: normal = (0, +1, 0) at y = 1.125"
    const floorFaces = part.faces.filter(
      (f) =>
        f.origin === 'cut' &&
        f.cutMeta?.kind === 'dado' &&
        vecDot(f.normal, vec3(0, 1, 0)) > 0.9999 &&
        Math.abs(f.centroid.y - 1.125) < 1e-4,
    );
    expect(floorFaces).toHaveLength(1);
    expect(computePolygonArea(floorFaces[0].vertices, floorFaces[0].normal)).toBeCloseTo(
      0.75 * 3.5,
      6,
    );

    // Left dado wall: normal = (+1, 0, 0) at x = 10"
    const leftWallFaces = part.faces.filter(
      (f) =>
        f.origin === 'cut' &&
        f.cutMeta?.kind === 'dado' &&
        vecDot(f.normal, vec3(1, 0, 0)) > 0.9999 &&
        Math.abs(f.centroid.x - 10) < 1e-4,
    );
    expect(leftWallFaces).toHaveLength(1);
    expect(computePolygonArea(leftWallFaces[0].vertices, leftWallFaces[0].normal)).toBeCloseTo(
      0.375 * 3.5,
      6,
    );

    // Right dado wall: normal = (-1, 0, 0) at x = 10.75"
    const rightWallFaces = part.faces.filter(
      (f) =>
        f.origin === 'cut' &&
        f.cutMeta?.kind === 'dado' &&
        vecDot(f.normal, vec3(-1, 0, 0)) > 0.9999 &&
        Math.abs(f.centroid.x - 10.75) < 1e-4,
    );
    expect(rightWallFaces).toHaveLength(1);
    expect(computePolygonArea(rightWallFaces[0].vertices, rightWallFaces[0].normal)).toBeCloseTo(
      0.375 * 3.5,
      6,
    );

    // Verify plane-order invariance: floor plane FIRST, then walls
    const reorderedPlanes: HalfSpacePlane[] = [
      { normal: vec3(0, -1, 0), d: -1.125 },
      { normal: vec3(0, 1, 0), d: 2.0 },
      { normal: vec3(-1, 0, 0), d: -10 },
      { normal: vec3(1, 0, 0), d: 10.75 },
      { normal: vec3(0, 0, -1), d: 1 },
      { normal: vec3(0, 0, 1), d: 4.5 },
    ];
    const resReordered = subtractConvexVolumeFromPart(board, reorderedPlanes, dadoCutMeta);
    expect(resReordered.status).toBe('clipped');
    assertCleanNonConvexPart(resReordered.part!, expectedVol);
  });

  it('subtracts a longitudinal 1/4" x 3/8" groove along a 24" 2x4 with exact volume and zero internal faces', () => {
    const board = createBoxPart('rail', PROFILE_2X4, 24);
    const grooveMeta: CutMeta = { lineNumber: 6, kind: 'groove', miterDeg: 0, bevelDeg: 0 };
    // Longitudinal groove: x full length, y in [1.125, 1.5], z in [1.5, 1.75] (width 1/4", depth 3/8")
    const planes = makeBoxPlanes(-1, 25, 1.125, 2.0, 1.5, 1.75);
    const res = subtractConvexVolumeFromPart(board, planes, grooveMeta);

    expect(res.status).toBe('clipped');
    const part = res.part!;
    const expectedVol = 24 * 1.5 * 3.5 - 24 * 0.25 * 0.375;
    assertCleanNonConvexPart(part, expectedVol);

    const floor = part.faces.find(
      (f) =>
        f.origin === 'cut' &&
        f.cutMeta?.kind === 'groove' &&
        vecDot(f.normal, vec3(0, 1, 0)) > 0.9999 &&
        Math.abs(f.centroid.y - 1.125) < 1e-4,
    );
    expect(floor).toBeDefined();
    expect(computePolygonArea(floor!.vertices, floor!.normal)).toBeCloseTo(24 * 0.25, 6);
  });

  it('subtracts an end rabbet (flush with stock ends), a through corner L-notch, and an interior 4-sided through-slot', () => {
    const cutoutMeta: CutMeta = { lineNumber: 8, kind: 'cutout', miterDeg: 0, bevelDeg: 0 };

    // 1. End rabbet: 3/4" x 3/4" at left end, sharing exact stock planes x=0, y=1.5, z=0, z=3.5
    const board1 = createBoxPart('rabbeted', PROFILE_2X4, 24);
    const rabbetPlanes = makeBoxPlanes(0, 0.75, 0.75, 1.5, 0, 3.5);
    const rabbetRes = subtractConvexVolumeFromPart(board1, rabbetPlanes, cutoutMeta);
    expect(rabbetRes.status).toBe('clipped');
    assertCleanNonConvexPart(rabbetRes.part!, 24 * 1.5 * 3.5 - 0.75 * 0.75 * 3.5);

    // 2. Corner L-notch (through): 3" along X, 1.5" along Z, full thickness Y
    const board2 = createBoxPart('notched', PROFILE_2X4, 24);
    const notchPlanes = makeBoxPlanes(21, 25, -1, 2.5, 2.0, 4.5);
    const notchRes = subtractConvexVolumeFromPart(board2, notchPlanes, cutoutMeta);
    expect(notchRes.status).toBe('clipped');
    assertCleanNonConvexPart(notchRes.part!, 24 * 1.5 * 3.5 - 3.0 * 1.5 * 1.5);

    // 3. Interior through-slot (4-sided hole through a board!): x in [10, 14], z in [1.25, 2.25], through Y
    const board3 = createBoxPart('slotted', PROFILE_2X4, 24);
    const slotPlanes = makeBoxPlanes(10, 14, -1, 2.5, 1.25, 2.25);
    const slotRes = subtractConvexVolumeFromPart(board3, slotPlanes, cutoutMeta);
    expect(slotRes.status).toBe('clipped');
    const slotted = slotRes.part!;
    expect(slotted.cells!.length).toBe(4);
    assertCleanNonConvexPart(slotted, 24 * 1.5 * 3.5 - 4.0 * 1.5 * 1.0);

    // Verify all 4 interior walls of the through-slot exist with exact areas
    const wallLeft = slotted.faces.find(
      (f) => f.origin === 'cut' && vecDot(f.normal, vec3(1, 0, 0)) > 0.9999 && Math.abs(f.centroid.x - 10) < 1e-4,
    );
    const wallRight = slotted.faces.find(
      (f) => f.origin === 'cut' && vecDot(f.normal, vec3(-1, 0, 0)) > 0.9999 && Math.abs(f.centroid.x - 14) < 1e-4,
    );
    const wallBack = slotted.faces.find(
      (f) => f.origin === 'cut' && vecDot(f.normal, vec3(0, 0, 1)) > 0.9999 && Math.abs(f.centroid.z - 1.25) < 1e-4,
    );
    const wallFront = slotted.faces.find(
      (f) => f.origin === 'cut' && vecDot(f.normal, vec3(0, 0, -1)) > 0.9999 && Math.abs(f.centroid.z - 2.25) < 1e-4,
    );
    expect(wallLeft).toBeDefined();
    expect(wallRight).toBeDefined();
    expect(wallBack).toBeDefined();
    expect(wallFront).toBeDefined();
    expect(computePolygonArea(wallLeft!.vertices, wallLeft!.normal)).toBeCloseTo(1.5 * 1.0, 6);
    expect(computePolygonArea(wallRight!.vertices, wallRight!.normal)).toBeCloseTo(1.5 * 1.0, 6);
    expect(computePolygonArea(wallBack!.vertices, wallBack!.normal)).toBeCloseTo(1.5 * 4.0, 6);
    expect(computePolygonArea(wallFront!.vertices, wallFront!.normal)).toBeCloseTo(1.5 * 4.0, 6);
  });

  it('subtracts a 45-deg mitered cross half-lap with analytically exact volume and angled walls', () => {
    const board = createBoxPart('brace', PROFILE_2X4, 24);
    // 45-deg rotated strip centered at (12, _, 1.75) of width 3.5" and depth 0.75" (y in [0.75, 2.0])
    const cx = 12;
    const cz = 1.75;
    const halfW = 3.5 / 2;
    const halfL = 10; // extends well past board edges
    const c = Math.SQRT1_2;
    const u = vec3(c, 0, c); // along strip width
    const v = vec3(-c, 0, c); // along strip length
    const center = vec3(cx, 0, cz);

    const miterPlanes: HalfSpacePlane[] = [
      { normal: u, d: vecDot(u, center) + halfW },
      { normal: vecNeg(u), d: vecDot(vecNeg(u), center) + halfW },
      { normal: v, d: vecDot(v, center) + halfL },
      { normal: vecNeg(v), d: vecDot(vecNeg(v), center) + halfL },
      { normal: vec3(0, -1, 0), d: -0.75 },
      { normal: vec3(0, 1, 0), d: 2.0 },
    ];

    const res = subtractConvexVolumeFromPart(board, miterPlanes, {
      lineNumber: 10,
      kind: 'dado',
      miterDeg: 45,
      bevelDeg: 0,
    });

    expect(res.status).toBe('clipped');
    const part = res.part!;
    const carvedVol = (0.75 * 3.5 * 3.5) / Math.sin(Math.PI / 4);
    const expectedVol = 24 * 1.5 * 3.5 - carvedVol;
    assertCleanNonConvexPart(part, expectedVol);

    // Check angled walls with outward normals -u and +u
    const hasAngledWallA = part.faces.some(
      (f) => f.origin === 'cut' && vecDot(f.normal, vecNeg(u)) > 0.9999,
    );
    const hasAngledWallB = part.faces.some(
      (f) => f.origin === 'cut' && vecDot(f.normal, u) > 0.9999,
    );
    expect(hasAngledWallA).toBe(true);
    expect(hasAngledWallB).toBe(true);
  });

  it('returns unchanged without fragmenting when volume misses the board, and empty when volume encloses the board', () => {
    const board = createBoxPart('board', PROFILE_2X4, 24);

    // Completely separated box
    const farRes = subtractConvexVolumeFromPart(
      board,
      makeBoxPlanes(30, 35, 0, 2, 0, 4),
      dadoCutMeta,
    );
    expect(farRes.status).toBe('unchanged');
    expect(farRes.part).toBe(board);
    expect(farRes.part!.cells).toBeUndefined();

    // Rotated diamond outside corner (x<0, z<0) where individual planes slice the board yet box misses it
    const c = Math.SQRT1_2;
    const n1 = vec3(c, 0, c);
    const n2 = vec3(-c, 0, c);
    const cornerCenter = vec3(-2, 0.75, -2);
    const missPlanes: HalfSpacePlane[] = [
      { normal: n1, d: vecDot(n1, cornerCenter) + 1 },
      { normal: vecNeg(n1), d: vecDot(vecNeg(n1), cornerCenter) + 1 },
      { normal: n2, d: vecDot(n2, cornerCenter) + 1 },
      { normal: vecNeg(n2), d: vecDot(vecNeg(n2), cornerCenter) + 1 },
      { normal: vec3(0, -1, 0), d: 1 },
      { normal: vec3(0, 1, 0), d: 2 },
    ];
    const missRes = subtractConvexVolumeFromPart(board, missPlanes, dadoCutMeta);
    expect(missRes.status).toBe('unchanged');
    expect(missRes.part).toBe(board);

    // Enclosing box removes entire board
    const allRes = subtractConvexVolumeFromPart(
      board,
      makeBoxPlanes(-1, 25, -1, 3, -1, 5),
      dadoCutMeta,
    );
    expect(allRes.status).toBe('empty');
    expect(allRes.part).toBeNull();
  });

  it('splits a grooved + dadoed multi-cell board via splitPartByPlane with exact volumes and clipped joineryFeatures', () => {
    let board = createBoxPart('panel', PROFILE_2X4, 24);
    const grooveFeature: JoineryFeatureMeta = {
      kind: 'groove',
      lineNumber: 3,
      xMin: 0,
      xMax: 24,
      zMin: 1.5,
      zMax: 1.75,
      depth: 0.375,
      isThrough: false,
      miterDeg: 0,
      rollDeg: 0,
      stepDescription: 'Groove 1/4" x 3/8" full length',
    };
    const dadoFeature: JoineryFeatureMeta = {
      kind: 'dado',
      lineNumber: 4,
      xMin: 6,
      xMax: 6.75,
      zMin: 0,
      zMax: 3.5,
      depth: 0.375,
      isThrough: false,
      miterDeg: 0,
      rollDeg: 0,
      stepDescription: 'Dado 3/4" x 3/8" at 6"',
    };

    // Cut full-length groove first, then dado at x in [6, 6.75]
    board = subtractConvexVolumeFromPart(
      board,
      makeBoxPlanes(-1, 25, 1.125, 2.0, 1.5, 1.75),
      { lineNumber: 3, kind: 'groove', miterDeg: 0, bevelDeg: 0 },
    ).part!;
    board = subtractConvexVolumeFromPart(
      board,
      makeBoxPlanes(6, 6.75, 1.125, 2.0, -1, 4.5),
      { lineNumber: 4, kind: 'dado', miterDeg: 0, bevelDeg: 0 },
    ).part!;
    board = { ...board, joineryFeatures: [grooveFeature, dadoFeature] };

    // Crosscut at x = 12" with kerf = 0.125"
    const kerf = 0.125;
    const n = computeCrosscutNormal(0, 0, 'left');
    const d = anchorCutPlane(board, n, 'x', 12);
    const { partA, partB } = splitPartByPlane(board, n, d, kerf, {
      lineNumber: 5,
      kind: 'crosscut',
      miterDeg: 0,
      bevelDeg: 0,
    });

    expect(partA).not.toBeNull();
    expect(partB).not.toBeNull();

    // Part A (x in [0, 12]): has groove (12" long) + dado (0.75" wide across remaining 3.25" outside groove)
    // Removed volume in A = groove (12 * 0.25 * 0.375) + dado outside groove (0.75 * 3.25 * 0.375)
    const expectedVolA = 12 * 1.5 * 3.5 - 12 * 0.25 * 0.375 - 0.75 * (3.5 - 0.25) * 0.375;
    // Part B (x in [12.125, 24], length = 11.875"): has only the groove!
    const lenB = 24 - 12 - kerf;
    const expectedVolB = lenB * 1.5 * 3.5 - lenB * 0.25 * 0.375;

    assertCleanNonConvexPart(partA!, expectedVolA);
    assertCleanNonConvexPart(partB!, expectedVolB);

    expect(partA!.dimensions.length).toBeCloseTo(12, 6);
    expect(partB!.dimensions.length).toBeCloseTo(lenB, 6);

    // Joinery metadata clipped accurately
    expect(partA!.joineryFeatures).toHaveLength(2);
    expect(partA!.joineryFeatures![0].xMin).toBeCloseTo(0, 6);
    expect(partA!.joineryFeatures![0].xMax).toBeCloseTo(12, 6);
    expect(partA!.joineryFeatures![1].kind).toBe('dado');

    expect(partB!.joineryFeatures).toHaveLength(1);
    expect(partB!.joineryFeatures![0].kind).toBe('groove');
    expect(partB!.joineryFeatures![0].xMin).toBeCloseTo(12.125, 6);
    expect(partB!.joineryFeatures![0].xMax).toBeCloseTo(24, 6);
  });

  it('keeps cells and faces perfectly aligned in centerPartOrigin on multi-cell parts', () => {
    const board = createBoxPart('dadoed', PROFILE_2X4, 24);
    const carved = subtractConvexVolumeFromPart(
      board,
      makeBoxPlanes(10, 10.75, 1.125, 2.0, -1, 4.5),
      dadoCutMeta,
    ).part!;

    const beforeBbox = computeBoundingBox(carved.faces);
    const centered = centerPartOrigin(carved);
    const afterFacesBbox = computeBoundingBox(centered.faces);
    const allCellFaces = getPartCells(centered).flatMap((c) => c.faces);
    const afterCellsBbox = computeBoundingBox(allCellFaces);

    const expectedVol = 24 * 1.5 * 3.5 - 0.75 * 0.375 * 3.5;
    assertCleanNonConvexPart(centered, expectedVol);

    // Faces and cells both centered at (0, 0, 0) with identical extents
    expect(afterFacesBbox.center.x).toBeCloseTo(0, 9);
    expect(afterFacesBbox.center.y).toBeCloseTo(0, 9);
    expect(afterFacesBbox.center.z).toBeCloseTo(0, 9);
    expect(afterCellsBbox.center.x).toBeCloseTo(0, 9);
    expect(afterCellsBbox.center.y).toBeCloseTo(0, 9);
    expect(afterCellsBbox.center.z).toBeCloseTo(0, 9);
    expect(afterCellsBbox.min.x).toBeCloseTo(afterFacesBbox.min.x, 9);
    expect(afterCellsBbox.max.x).toBeCloseTo(afterFacesBbox.max.x, 9);
    expect(afterCellsBbox.min.y).toBeCloseTo(afterFacesBbox.min.y, 9);
    expect(afterCellsBbox.max.y).toBeCloseTo(afterFacesBbox.max.y, 9);
    expect(afterCellsBbox.min.z).toBeCloseTo(afterFacesBbox.min.z, 9);
    expect(afterCellsBbox.max.z).toBeCloseTo(afterFacesBbox.max.z, 9);

    // Re-extracting outer faces from centered cells matches centered volume
    const reExtracted = extractOuterFaces(centered.cells!);
    expect(computeCellVolume(reExtracted)).toBeCloseTo(expectedVol, 5);

    // stockCenter preserved
    expect(centered.previewTransform.stockCenter.x).toBeCloseTo(beforeBbox.center.x, 9);
    expect(centered.previewTransform.stockCenter.y).toBeCloseTo(beforeBbox.center.y, 9);
    expect(centered.previewTransform.stockCenter.z).toBeCloseTo(beforeBbox.center.z, 9);
  });
});
