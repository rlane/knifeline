import { describe, expect, it } from 'vitest';
import type { ConvexPart, StockProfile, Vec3 } from '../types.ts';
import {
  anchorCutPlane,
  centerPartOrigin,
  clipPartByHalfSpace,
  computeBoundingBox,
  computeCrosscutNormal,
  computePartVolume,
  computePolygonArea,
  computeRipNormal,
  createBoxPart,
  splitPartByPlane,
  vec3,
  vecCross,
  vecDistSq,
  vecDot,
  vecNeg,
  vecSub,
} from './halfSpace.ts';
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
