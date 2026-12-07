import type { GridSnapSettings, Vec3 } from '../types';

/**
 * Angular tolerance (in degrees) for snapping nearly axis-aligned camera
 * directions (e.g. the Top preset's +1e-3 Z gimbal-safety offset ≈ 0.057°)
 * to the exact unit principal axis so Top/Front/Right views strictly lock
 * their perpendicular world axis (ΔY === 0, ΔZ === 0, ΔX === 0).
 */
export const SCREEN_PLANE_AXIS_SNAP_DEG = 0.15;

const PRINCIPAL_AXIS_SNAP_COS = Math.cos(
  (SCREEN_PLANE_AXIS_SNAP_DEG * Math.PI) / 180,
);
const AXIS_LOCK_EPS = 1e-6;
const DEFAULT_MAX_DRAG_DELTA = 300;

export type ScreenDragPlaneLabel = 'XY' | 'XZ' | 'YZ' | '3D';

function cleanZero(n: number): number {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function snapCoord(val: number, snap: GridSnapSettings): number {
  if (!snap.enabled || !Number.isFinite(snap.step) || snap.step <= 0) {
    return cleanZero(val);
  }
  return cleanZero(Math.round(val / snap.step) * snap.step);
}

/**
 * Computes the unit normal of the camera-parallel screen drag plane from the
 * camera forward vector `camFwd`.
 *
 * If `camFwd` lies within `SCREEN_PLANE_AXIS_SNAP_DEG` (0.15°) of ±X, ±Y, or ±Z,
 * snaps the plane normal to that exact unit principal axis. Otherwise returns
 * the exact normalized `camFwd`.
 */
export function computeScreenDragPlaneNormal(camFwd: Vec3): Vec3 {
  const len = Math.hypot(camFwd.x, camFwd.y, camFwd.z);
  if (!Number.isFinite(len) || len < 1e-12) {
    return { x: 0, y: 0, z: -1 };
  }

  const nx = camFwd.x / len;
  const ny = camFwd.y / len;
  const nz = camFwd.z / len;

  if (Math.abs(nx) >= PRINCIPAL_AXIS_SNAP_COS) {
    return { x: nx >= 0 ? 1 : -1, y: 0, z: 0 };
  }
  if (Math.abs(ny) >= PRINCIPAL_AXIS_SNAP_COS) {
    return { x: 0, y: ny >= 0 ? 1 : -1, z: 0 };
  }
  if (Math.abs(nz) >= PRINCIPAL_AXIS_SNAP_COS) {
    return { x: 0, y: 0, z: nz >= 0 ? 1 : -1 };
  }

  return {
    x: cleanZero(nx),
    y: cleanZero(ny),
    z: cleanZero(nz),
  };
}

/**
 * Classifies a screen drag plane normal into a compact UI axis badge label:
 * - ±X normal (Right/Left view) -> 'YZ'
 * - ±Y normal (Top/Bottom view) -> 'XZ'
 * - ±Z normal (Front/Back view) -> 'XY'
 * - Oblique normal              -> '3D'
 */
export function getScreenDragPlaneLabel(
  planeNormal: Vec3,
): ScreenDragPlaneLabel {
  const len = Math.hypot(planeNormal.x, planeNormal.y, planeNormal.z);
  if (!Number.isFinite(len) || len < 1e-12) {
    return '3D';
  }
  const ax = Math.abs(planeNormal.x / len);
  const ay = Math.abs(planeNormal.y / len);
  const az = Math.abs(planeNormal.z / len);

  if (ax >= 1 - AXIS_LOCK_EPS) return 'YZ';
  if (ay >= 1 - AXIS_LOCK_EPS) return 'XZ';
  if (az >= 1 - AXIS_LOCK_EPS) return 'XY';
  return '3D';
}

/**
 * Computes the target world position of a part dragged on a camera-parallel
 * screen plane passing through `grabPoint` with normal `planeNormal`.
 *
 * - Projects `(planeHit - grabPoint)` strictly onto the plane perpendicular to
 *   `planeNormal` and clamps excessive deltas to `maxDelta`.
 * - When `planeNormal` is aligned to a principal axis (±X, ±Y, or ±Z), that
 *   axis is strictly locked to `startPos` (untouched even if off-grid).
 * - When `gridSnap.enabled` is true, snaps world coordinates on all axes with
 *   non-zero screen-plane movement (2 axes for Top/Front/Right; all 3 axes at
 *   oblique angles).
 */
export function computeScreenPlaneTargetPosition(
  startPos: Vec3,
  grabPoint: Vec3,
  planeHit: Vec3,
  planeNormal: Vec3,
  gridSnap: GridSnapSettings,
  maxDelta = DEFAULT_MAX_DRAG_DELTA,
): Vec3 {
  const len = Math.hypot(planeNormal.x, planeNormal.y, planeNormal.z);
  if (!Number.isFinite(len) || len < 1e-12) {
    return {
      x: cleanZero(startPos.x),
      y: cleanZero(startPos.y),
      z: cleanZero(startPos.z),
    };
  }

  const nx = planeNormal.x / len;
  const ny = planeNormal.y / len;
  const nz = planeNormal.z / len;

  const lockX = Math.abs(nx) >= 1 - AXIS_LOCK_EPS;
  const lockY = Math.abs(ny) >= 1 - AXIS_LOCK_EPS;
  const lockZ = Math.abs(nz) >= 1 - AXIS_LOCK_EPS;

  const rawDx = planeHit.x - grabPoint.x;
  const rawDy = planeHit.y - grabPoint.y;
  const rawDz = planeHit.z - grabPoint.z;

  // Remove any tiny numerical drift perpendicular to the screen plane
  const dot = rawDx * nx + rawDy * ny + rawDz * nz;
  let dx = lockX ? 0 : rawDx - dot * nx;
  let dy = lockY ? 0 : rawDy - dot * ny;
  let dz = lockZ ? 0 : rawDz - dot * nz;

  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) {
    return {
      x: cleanZero(startPos.x),
      y: cleanZero(startPos.y),
      z: cleanZero(startPos.z),
    };
  }

  if (Number.isFinite(maxDelta) && maxDelta > 0) {
    const dist = Math.hypot(dx, dy, dz);
    if (dist > maxDelta) {
      const scale = maxDelta / dist;
      dx *= scale;
      dy *= scale;
      dz *= scale;
    }
  }

  return {
    x: lockX ? cleanZero(startPos.x) : snapCoord(startPos.x + dx, gridSnap),
    y: lockY ? cleanZero(startPos.y) : snapCoord(startPos.y + dy, gridSnap),
    z: lockZ ? cleanZero(startPos.z) : snapCoord(startPos.z + dz, gridSnap),
  };
}
