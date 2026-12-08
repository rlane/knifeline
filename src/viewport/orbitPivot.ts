import * as THREE from 'three';
import type { Vec3 } from '../types';

export const ORBIT_PIVOT_COLOR = 0xe08e45;
export const ORBIT_PIVOT_OPACITY = 0.35;
export const ORBIT_PIVOT_FRUSTUM_FRACTION = 0.012;
export const ORBIT_PIVOT_MIN_RADIUS = 0.08;
export const ORBIT_PIVOT_MAX_RADIUS = 3.0;

export interface OrbitPivotInfo {
  visible: boolean;
  position: Vec3;
  radius: number;
}

const NOOP_RAYCAST: THREE.Object3D['raycast'] = () => {};

function cleanZero(n: number): number {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

/**
 * Computes a subtle constant-apparent-screen-size world radius (~5px radius on an
 * 800px tall viewport, i.e. 0.012 * half-frustum height at `target`, clamped to
 * [0.08, 3.0] inches) for both PerspectiveCamera and OrthographicCamera.
 */
export function computeOrbitPivotRadius(
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  target: THREE.Vector3,
): number {
  let halfFrustumHeight: number;
  if (camera instanceof THREE.PerspectiveCamera) {
    const dist = Math.max(1e-3, camera.position.distanceTo(target));
    const fovRad = THREE.MathUtils.degToRad(camera.fov);
    halfFrustumHeight =
      (dist * Math.tan(fovRad / 2)) / Math.max(camera.zoom, 1e-4);
  } else {
    halfFrustumHeight =
      Math.abs(camera.top - camera.bottom) / (2 * Math.max(camera.zoom, 1e-4));
  }

  const raw = halfFrustumHeight * ORBIT_PIVOT_FRUSTUM_FRACTION;
  if (!Number.isFinite(raw)) {
    return ORBIT_PIVOT_MIN_RADIUS;
  }
  return Math.max(ORBIT_PIVOT_MIN_RADIUS, Math.min(ORBIT_PIVOT_MAX_RADIUS, raw));
}

/**
 * Creates a subtle, small translucent sphere for marking OrbitControls.target.
 * Explicitly non-raycastable so it never intercepts clicking, dragging, or
 * face/edge picking.
 */
export function createOrbitPivotSphere(): THREE.Mesh<
  THREE.SphereGeometry,
  THREE.MeshBasicMaterial
> {
  const geometry = new THREE.SphereGeometry(1, 20, 14);
  const material = new THREE.MeshBasicMaterial({
    color: ORBIT_PIVOT_COLOR,
    transparent: true,
    opacity: ORBIT_PIVOT_OPACITY,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'OrbitPivotSphere';
  mesh.raycast = NOOP_RAYCAST;
  return mesh;
}

/**
 * Syncs the pivot sphere's world position to `target` and scales its radius
 * dynamically to maintain a subtle constant apparent screen size.
 */
export function updateOrbitPivotSphere(
  pivot: THREE.Mesh,
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  target: THREE.Vector3,
): number {
  const radius = computeOrbitPivotRadius(camera, target);
  pivot.position.copy(target);
  pivot.scale.setScalar(radius);
  return radius;
}

export function readOrbitPivotInfo(pivot: THREE.Mesh): OrbitPivotInfo {
  return {
    visible: pivot.visible,
    position: {
      x: cleanZero(pivot.position.x),
      y: cleanZero(pivot.position.y),
      z: cleanZero(pivot.position.z),
    },
    radius: cleanZero(pivot.scale.x),
  };
}
