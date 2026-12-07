import * as THREE from 'three';
import type { CameraViewPreset } from '../types';

export interface CameraPresetFrame {
  /** Unit vector from target toward camera */
  viewDir: THREE.Vector3;
  /** Camera screen-right unit vector */
  camRight: THREE.Vector3;
  /** Camera screen-up unit vector */
  camUp: THREE.Vector3;
  /** World-space bounding box center */
  center: THREE.Vector3;
  /** Required distance from center for PerspectiveCamera to fit all 8 corners with padding */
  perspDistance: number;
  /** Required half-height for OrthographicCamera to fit all 8 corners with padding */
  orthoHalfHeight: number;
  /** Required half-width for OrthographicCamera (orthoHalfHeight * aspect) */
  orthoHalfWidth: number;
  /** Distance from center for OrthographicCamera (outside box and scale-matched to persp FOV) */
  orthoDistance: number;
}

export interface ComputeCameraPresetOptions {
  preset: CameraViewPreset;
  box: THREE.Box3;
  aspect: number;
  fovDeg: number;
  padding?: number;
  minDistance?: number;
  maxDistance?: number;
  minOrthoHalfHeight?: number;
}

/**
 * Returns the canonical unit vector pointing from OrbitControls.target toward
 * the camera for each preset:
 * - 'top': +Y looking down onto XZ with a tiny +1e-3 Z offset so OrbitControls
 *   (world up = +Y) stays gimbal-free with +X right and +Z down.
 * - 'front': +Z looking toward center (+X right, +Y up).
 * - 'right': +X looking toward center (-Z right, +Y up).
 */
export function getCameraPresetDirection(preset: CameraViewPreset): THREE.Vector3 {
  switch (preset) {
    case 'top':
      return new THREE.Vector3(0, 1, 1e-3).normalize();
    case 'front':
      return new THREE.Vector3(0, 0, 1);
    case 'right':
      return new THREE.Vector3(1, 0, 0);
  }
}

/**
 * Computes exact 8-corner view-space framing for both Perspective and
 * Orthographic cameras given an axis-aligned world bounding box and preset.
 */
export function computeCameraPresetFrame(
  options: ComputeCameraPresetOptions,
): CameraPresetFrame {
  const {
    preset,
    box,
    fovDeg,
    padding = 1.18,
    minDistance = 8,
    maxDistance = 600,
    minOrthoHalfHeight = 4,
  } = options;

  const safeAspect = Math.max(
    0.25,
    Number.isFinite(options.aspect) && options.aspect > 0 ? options.aspect : 1,
  );
  const center = box.getCenter(new THREE.Vector3());

  const viewDir = getCameraPresetDirection(preset);
  const forward = viewDir.clone().negate();
  const worldUp = new THREE.Vector3(0, 1, 0);
  const camRight = new THREE.Vector3().crossVectors(forward, worldUp).normalize();
  const camUp = new THREE.Vector3().crossVectors(camRight, forward).normalize();

  const corners = [
    new THREE.Vector3(box.min.x, box.min.y, box.min.z),
    new THREE.Vector3(box.min.x, box.min.y, box.max.z),
    new THREE.Vector3(box.min.x, box.max.y, box.min.z),
    new THREE.Vector3(box.min.x, box.max.y, box.max.z),
    new THREE.Vector3(box.max.x, box.min.y, box.min.z),
    new THREE.Vector3(box.max.x, box.min.y, box.max.z),
    new THREE.Vector3(box.max.x, box.max.y, box.min.z),
    new THREE.Vector3(box.max.x, box.max.y, box.max.z),
  ];

  const vFovRad = THREE.MathUtils.degToRad(fovDeg);
  const tanHalfV = Math.tan(vFovRad * 0.5);
  const tanHalfH = tanHalfV * safeAspect;

  let maxU = 0;
  let maxV = 0;
  let maxW = 0;
  let requiredPerspDist = minDistance;
  const rel = new THREE.Vector3();

  for (const c of corners) {
    rel.subVectors(c, center);
    const u = Math.abs(rel.dot(camRight));
    const v = Math.abs(rel.dot(camUp));
    const w = rel.dot(viewDir); // positive when corner is closer to camera than center
    if (u > maxU) maxU = u;
    if (v > maxV) maxV = v;
    if (w > maxW) maxW = w;

    const distForH = (u * padding) / tanHalfH + w;
    const distForV = (v * padding) / tanHalfV + w;
    requiredPerspDist = Math.max(requiredPerspDist, distForH, distForV);
  }

  const perspDistance = Math.min(
    maxDistance,
    Math.max(minDistance, requiredPerspDist, maxW + 4),
  );

  const orthoHalfHeight = Math.max(
    minOrthoHalfHeight,
    maxV * padding,
    (maxU * padding) / safeAspect,
  );
  const orthoHalfWidth = orthoHalfHeight * safeAspect;
  const orthoDistance = Math.min(
    maxDistance,
    Math.max(minDistance, orthoHalfHeight / tanHalfV, maxW + 4),
  );

  return {
    viewDir,
    camRight,
    camUp,
    center,
    perspDistance,
    orthoHalfHeight,
    orthoHalfWidth,
    orthoDistance,
  };
}
