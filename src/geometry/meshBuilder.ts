/**
 * Converts watertight ConvexPart polyhedra and logical Faces into Three.js
 * BufferGeometries with O(1) triangle-to-faceId lookup for raycast face picking.
 */

import * as THREE from 'three';
import type { ConvexPart, Face } from '../types.ts';
import { vecCross, vecDot, vecNormalize, vecSub, vec3 } from './halfSpace.ts';

export interface PartGeometryBundle {
  geometry: THREE.BufferGeometry;
  triangleToFaceId: string[];
}

/**
 * Fan-triangulate a ConvexPart into a flat-shaded non-indexed THREE.BufferGeometry
 * with a parallel `triangleToFaceId` array mapping `hit.faceIndex -> face.id`.
 */
export function buildPartGeometry(part: ConvexPart): PartGeometryBundle {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const triangleToFaceId: string[] = [];

  for (const face of part.faces) {
    const verts = face.vertices;
    if (verts.length < 3) continue;

    const n = face.normal;
    // Build deterministic planar UV basis on the face
    const ref = Math.abs(vecDot(n, vec3(0, 1, 0))) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0);
    const uAxis = vecNormalize(vecCross(ref, n));
    const vAxis = vecCross(n, uAxis);
    const v0 = verts[0];

    for (let i = 1; i < verts.length - 1; i++) {
      const tri = [v0, verts[i], verts[i + 1]];
      for (const p of tri) {
        positions.push(p.x, p.y, p.z);
        normals.push(n.x, n.y, n.z);
        const rel = vecSub(p, v0);
        uvs.push(vecDot(rel, uAxis), vecDot(rel, vAxis));
      }
      triangleToFaceId.push(face.id);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.triangleToFaceId = triangleToFaceId;
  geometry.userData.partId = part.id;

  return { geometry, triangleToFaceId };
}

/**
 * Build a THREE.Mesh for a ConvexPart with `userData.triangleToFaceId` and
 * `userData.partId` pre-populated for O(1) raycast face resolution.
 */
export function buildPartMesh(part: ConvexPart, material: THREE.Material): THREE.Mesh {
  const { geometry, triangleToFaceId } = buildPartGeometry(part);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.userData.triangleToFaceId = triangleToFaceId;
  mesh.userData.partId = part.id;
  return mesh;
}

/**
 * Build a fan-triangulated overlay THREE.BufferGeometry for highlighting a single
 * logical Face (used with a translucent polygonOffset material in Assembly view).
 */
export function buildFaceOverlayGeometry(face: Face, normalOffset: number = 0): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const verts = face.vertices;
  const n = face.normal;

  if (verts.length >= 3) {
    const ox = n.x * normalOffset;
    const oy = n.y * normalOffset;
    const oz = n.z * normalOffset;
    const v0 = verts[0];

    for (let i = 1; i < verts.length - 1; i++) {
      const tri = [v0, verts[i], verts[i + 1]];
      for (const p of tri) {
        positions.push(p.x + ox, p.y + oy, p.z + oz);
        normals.push(n.x, n.y, n.z);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.faceId = face.id;

  return geometry;
}
