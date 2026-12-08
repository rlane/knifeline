import * as THREE from 'three';
import type { Vec3 } from '../types';

export const CAMERA_TRANSITION_DURATION_MS = 300;
export const HORIZONTAL_GIMBAL_Y_THRESHOLD = 0.999;
export const HORIZONTAL_GIMBAL_Z_TILT = 1e-3;

export interface CameraPose {
  /** OrbitControls target point in world coordinates */
  target: THREE.Vector3;
  /** Unit direction vector pointing from target toward camera */
  direction: THREE.Vector3;
  /** Distance from target to camera */
  distance: number;
  /** Effective OrthographicCamera frustum half-height: (top - bottom) / (2 * zoom) */
  orthoHalfHeight?: number;
}

export interface CameraTransitionState {
  startTimeMs: number;
  durationMs: number;
  start: CameraPose;
  end: CameraPose;
}

export interface InterpolatedCameraPose {
  target: THREE.Vector3;
  direction: THREE.Vector3;
  distance: number;
  position: THREE.Vector3;
  orthoHalfHeight?: number;
  /** Raw linear progress clamped to [0, 1] */
  progress: number;
  /** Cubic ease-out progress in [0, 1] */
  eased: number;
  /** True once the transition has reached t >= 1 */
  done: boolean;
}

/**
 * Cubic ease-out curve: 1 - (1 - t)^3 for t clamped to [0, 1].
 */
export function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  const inv = 1 - clamped;
  return 1 - inv * inv * inv;
}

/**
 * Normalizes a desired camera direction (target -> camera) and applies the
 * horizontal-face gimbal guard: when |dir.y| > 0.999 (pure top/bottom normal),
 * tilts by +1e-3 along +Z just like Top view so OrbitControls (world up = +Y)
 * remains gimbal-free without awkward yaw/roll.
 */
export function applyHorizontalGimbalGuard(
  dir: Vec3 | THREE.Vector3,
): THREE.Vector3 {
  const v = new THREE.Vector3(dir.x, dir.y, dir.z);
  if (v.lengthSq() < 1e-12) {
    return new THREE.Vector3(0, 0, 1);
  }
  v.normalize();
  if (Math.abs(v.y) > HORIZONTAL_GIMBAL_Y_THRESHOLD) {
    return new THREE.Vector3(
      0,
      v.y >= 0 ? 1 : -1,
      HORIZONTAL_GIMBAL_Z_TILT,
    ).normalize();
  }
  return v;
}

/**
 * Spherically interpolates between two unit direction vectors.
 * Uses a deterministic perpendicular orbit axis for exact 180° antiparallel
 * flips so the camera orbits cleanly around the target instead of passing
 * through it.
 */
export function slerpUnitDirection(
  startDir: THREE.Vector3,
  endDir: THREE.Vector3,
  alpha: number,
): THREE.Vector3 {
  const s =
    startDir.lengthSq() >= 1e-12
      ? startDir.clone().normalize()
      : new THREE.Vector3(0, 0, 1);
  const e =
    endDir.lengthSq() >= 1e-12
      ? endDir.clone().normalize()
      : new THREE.Vector3(0, 0, 1);

  const clamped = Math.max(0, Math.min(1, alpha));
  if (clamped <= 0) return s;
  if (clamped >= 1) return e;

  const dot = Math.max(-1, Math.min(1, s.dot(e)));

  if (dot > 1 - 1e-7) {
    return e;
  }

  // Exact or near-180° antiparallel flip: orbit around a deterministic perpendicular axis
  if (dot < -1 + 1e-6) {
    const ref =
      Math.abs(s.y) < 0.9
        ? new THREE.Vector3(0, 1, 0)
        : new THREE.Vector3(1, 0, 0);
    const axis = ref.clone().addScaledVector(s, -ref.dot(s)).normalize();
    const tangent = new THREE.Vector3().crossVectors(axis, s).normalize();
    const theta = clamped * Math.PI;
    return s
      .clone()
      .multiplyScalar(Math.cos(theta))
      .addScaledVector(tangent, Math.sin(theta))
      .normalize();
  }

  const theta = Math.acos(dot);
  const sinTheta = Math.sin(theta);
  if (sinTheta < 1e-6) {
    return s.clone().lerp(e, clamped).normalize();
  }

  const w0 = Math.sin((1 - clamped) * theta) / sinTheta;
  const w1 = Math.sin(clamped * theta) / sinTheta;
  return s
    .clone()
    .multiplyScalar(w0)
    .addScaledVector(e, w1)
    .normalize();
}

/**
 * Builds the end CameraPose for "Look Normal to Face" (`N`), targeting the
 * picked part's displayed world center along the face's outward world normal
 * while strictly retaining the current camera distance and orthographic
 * frustum half-height.
 */
export function computeLookNormalPose(
  partWorldCenter: Vec3,
  faceWorldNormal: Vec3,
  currentDistance: number,
  currentOrthoHalfHeight?: number,
): CameraPose {
  return {
    target: new THREE.Vector3(
      partWorldCenter.x,
      partWorldCenter.y,
      partWorldCenter.z,
    ),
    direction: applyHorizontalGimbalGuard(faceWorldNormal),
    distance: Math.max(1e-3, currentDistance),
    orthoHalfHeight: currentOrthoHalfHeight,
  };
}

/**
 * Creates a smooth camera transition state with cloned poses.
 */
export function createCameraTransition(
  start: CameraPose,
  end: CameraPose,
  startTimeMs: number,
  durationMs: number = CAMERA_TRANSITION_DURATION_MS,
): CameraTransitionState {
  const startDir =
    start.direction.lengthSq() >= 1e-12
      ? start.direction.clone().normalize()
      : new THREE.Vector3(0, 0, 1);
  const endDir =
    end.direction.lengthSq() >= 1e-12
      ? end.direction.clone().normalize()
      : new THREE.Vector3(0, 0, 1);

  return {
    startTimeMs,
    durationMs: Math.max(0, durationMs),
    start: {
      target: start.target.clone(),
      direction: startDir,
      distance: start.distance,
      orthoHalfHeight: start.orthoHalfHeight,
    },
    end: {
      target: end.target.clone(),
      direction: endDir,
      distance: end.distance,
      orthoHalfHeight: end.orthoHalfHeight,
    },
  };
}

/**
 * Evaluates a camera transition at timestamp `nowMs`.
 * Guarantees exact start pose at t <= 0 and exact end pose at t >= 1.
 */
export function evaluateCameraTransition(
  transition: CameraTransitionState,
  nowMs: number,
): InterpolatedCameraPose {
  const rawT =
    transition.durationMs <= 0
      ? 1
      : Math.max(
          0,
          Math.min(1, (nowMs - transition.startTimeMs) / transition.durationMs),
        );
  const eased = easeOutCubic(rawT);
  const done = rawT >= 1;

  const target = done
    ? transition.end.target.clone()
    : rawT <= 0
      ? transition.start.target.clone()
      : new THREE.Vector3().lerpVectors(
          transition.start.target,
          transition.end.target,
          eased,
        );

  const direction = slerpUnitDirection(
    transition.start.direction,
    transition.end.direction,
    eased,
  );

  const distance = done
    ? transition.end.distance
    : rawT <= 0
      ? transition.start.distance
      : transition.start.distance +
        (transition.end.distance - transition.start.distance) * eased;

  let orthoHalfHeight: number | undefined;
  if (
    transition.start.orthoHalfHeight !== undefined &&
    transition.end.orthoHalfHeight !== undefined
  ) {
    orthoHalfHeight = done
      ? transition.end.orthoHalfHeight
      : rawT <= 0
        ? transition.start.orthoHalfHeight
        : transition.start.orthoHalfHeight +
          (transition.end.orthoHalfHeight - transition.start.orthoHalfHeight) *
            eased;
  } else {
    orthoHalfHeight =
      transition.end.orthoHalfHeight ?? transition.start.orthoHalfHeight;
  }

  const position = target.clone().addScaledVector(direction, distance);

  return {
    target,
    direction,
    distance,
    position,
    orthoHalfHeight,
    progress: rawT,
    eased,
    done,
  };
}
