import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  ORBIT_PIVOT_FRUSTUM_FRACTION,
  ORBIT_PIVOT_MAX_RADIUS,
  ORBIT_PIVOT_MIN_RADIUS,
  ORBIT_PIVOT_OPACITY,
  computeOrbitPivotRadius,
  createOrbitPivotSphere,
  readOrbitPivotInfo,
  updateOrbitPivotSphere,
} from './orbitPivot';

describe('orbitPivot', () => {
  it('creates a subtle translucent non-raycastable unit sphere', () => {
    const sphere = createOrbitPivotSphere();

    expect(sphere.visible).toBe(true);
    expect(sphere.material.transparent).toBe(true);
    expect(sphere.material.opacity).toBeCloseTo(ORBIT_PIVOT_OPACITY, 6);
    expect(sphere.material.depthWrite).toBe(false);

    // Ray aimed directly through the sphere center must produce zero hits
    sphere.position.set(0, 0, 0);
    sphere.scale.setScalar(1);
    sphere.updateMatrixWorld(true);

    const raycaster = new THREE.Raycaster(
      new THREE.Vector3(0, 0, 10),
      new THREE.Vector3(0, 0, -1),
    );
    expect(raycaster.intersectObject(sphere, true)).toHaveLength(0);

    sphere.geometry.dispose();
    sphere.material.dispose();
  });

  it('scales proportionally to half-frustum height for Perspective and Orthographic cameras', () => {
    const target = new THREE.Vector3(4, 12, -2);
    const dist = 70;
    const fovDeg = 40;
    const persp = new THREE.PerspectiveCamera(fovDeg, 16 / 10, 0.25, 2500);
    persp.position.set(target.x, target.y, target.z + dist);

    const expectedHalfH = dist * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2);
    const expectedRadius = expectedHalfH * ORBIT_PIVOT_FRUSTUM_FRACTION;
    const perspRadius = computeOrbitPivotRadius(persp, target);
    expect(perspRadius).toBeCloseTo(expectedRadius, 6);

    const ortho = new THREE.OrthographicCamera(
      -expectedHalfH * 1.6,
      expectedHalfH * 1.6,
      expectedHalfH,
      -expectedHalfH,
      -500,
      2500,
    );
    ortho.position.copy(persp.position);
    const orthoRadius = computeOrbitPivotRadius(ortho, target);
    expect(orthoRadius).toBeCloseTo(perspRadius, 6);

    // Zooming in by 2x halves the world radius to preserve apparent screen size
    ortho.zoom = 2;
    expect(computeOrbitPivotRadius(ortho, target)).toBeCloseTo(
      perspRadius / 2,
      6,
    );
  });

  it('clamps radius cleanly to [0.08, 3.0] inches at extreme zooms', () => {
    const target = new THREE.Vector3(0, 0, 0);
    const persp = new THREE.PerspectiveCamera(40, 1.6, 0.25, 5000);

    persp.position.set(0, 0, 2);
    expect(computeOrbitPivotRadius(persp, target)).toBe(ORBIT_PIVOT_MIN_RADIUS);

    persp.position.set(0, 0, 2000);
    expect(computeOrbitPivotRadius(persp, target)).toBe(ORBIT_PIVOT_MAX_RADIUS);

    const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -500, 2500);
    expect(computeOrbitPivotRadius(ortho, target)).toBe(ORBIT_PIVOT_MIN_RADIUS);

    ortho.top = 1000;
    ortho.bottom = -1000;
    expect(computeOrbitPivotRadius(ortho, target)).toBe(ORBIT_PIVOT_MAX_RADIUS);
  });

  it('tracks target position and reports clean OrbitPivotInfo', () => {
    const pivot = createOrbitPivotSphere();
    const target = new THREE.Vector3(10.5, 14.25, -3.5);
    const persp = new THREE.PerspectiveCamera(40, 1.6, 0.25, 2500);
    persp.position.set(50, 40, 60);

    const radius = updateOrbitPivotSphere(pivot, persp, target);
    const info = readOrbitPivotInfo(pivot);

    expect(info.visible).toBe(true);
    expect(info.position).toEqual({ x: 10.5, y: 14.25, z: -3.5 });
    expect(info.radius).toBeCloseTo(radius, 6);
    expect(info.radius).toBeGreaterThanOrEqual(ORBIT_PIVOT_MIN_RADIUS);
    expect(info.radius).toBeLessThanOrEqual(ORBIT_PIVOT_MAX_RADIUS);

    pivot.geometry.dispose();
    pivot.material.dispose();
  });
});
