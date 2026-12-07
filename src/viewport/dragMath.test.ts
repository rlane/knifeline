import { describe, expect, it } from 'vitest';
import type { GridSnapSettings, Vec3 } from '../types';
import {
  computeScreenDragPlaneNormal,
  computeScreenPlaneTargetPosition,
  getScreenDragPlaneLabel,
} from './dragMath';

const SNAP_ON: GridSnapSettings = { enabled: true, step: 0.25 };
const SNAP_OFF: GridSnapSettings = { enabled: false, step: 0.25 };

describe('dragMath — Ctrl+Drag camera screen-plane movement', () => {
  describe('computeScreenDragPlaneNormal', () => {
    it('snaps Top view including the +1e-3 Z gimbal-safety offset to exact (0, -1, 0)', () => {
      // Top preset viewDir = normalize(0, 1, 1e-3) -> camFwd = -viewDir
      const len = Math.hypot(0, -1, -1e-3);
      const topCamFwd: Vec3 = { x: 0, y: -1 / len, z: -1e-3 / len };

      const normal = computeScreenDragPlaneNormal(topCamFwd);
      expect(normal).toEqual({ x: 0, y: -1, z: 0 });
      expect(getScreenDragPlaneLabel(normal)).toBe('XZ');
    });

    it('snaps Front and Right views (and small sub-0.15° perturbations) to exact principal axes', () => {
      const front = computeScreenDragPlaneNormal({ x: 0, y: 0, z: -1 });
      expect(front).toEqual({ x: 0, y: 0, z: -1 });
      expect(getScreenDragPlaneLabel(front)).toBe('XY');

      const right = computeScreenDragPlaneNormal({ x: -1, y: 0, z: 0 });
      expect(right).toEqual({ x: -1, y: 0, z: 0 });
      expect(getScreenDragPlaneLabel(right)).toBe('YZ');

      // 0.1° off +Z still snaps to exact (0, 0, 1)
      const rad = (0.1 * Math.PI) / 180;
      const nearBack = computeScreenDragPlaneNormal({
        x: Math.sin(rad),
        y: 0,
        z: Math.cos(rad),
      });
      expect(nearBack).toEqual({ x: 0, y: 0, z: 1 });
      expect(getScreenDragPlaneLabel(nearBack)).toBe('XY');
    });

    it('preserves exact normalized camFwd at angles > 0.15° (oblique / isometric)', () => {
      // 0.25° off -Y must NOT snap
      const smallRad = (0.25 * Math.PI) / 180;
      const slightTilt = computeScreenDragPlaneNormal({
        x: 0,
        y: -Math.cos(smallRad),
        z: -Math.sin(smallRad),
      });
      expect(slightTilt.y).toBeCloseTo(-Math.cos(smallRad), 8);
      expect(slightTilt.z).toBeCloseTo(-Math.sin(smallRad), 8);
      expect(getScreenDragPlaneLabel(slightTilt)).toBe('3D');

      // 45° oblique camera
      const iso = computeScreenDragPlaneNormal({ x: -1, y: -1, z: -1 });
      const invSqrt3 = 1 / Math.sqrt(3);
      expect(iso.x).toBeCloseTo(-invSqrt3, 8);
      expect(iso.y).toBeCloseTo(-invSqrt3, 8);
      expect(iso.z).toBeCloseTo(-invSqrt3, 8);
      expect(getScreenDragPlaneLabel(iso)).toBe('3D');
    });
  });

  describe('computeScreenPlaneTargetPosition', () => {
    it('Top view (including +1e-3 Z offset) moves ONLY X & Z (ΔY === 0) and leaves off-grid Y untouched', () => {
      const topNormal = computeScreenDragPlaneNormal({ x: 0, y: -1, z: -1e-3 });
      const startPos: Vec3 = { x: 2.0, y: 14.37, z: -3.0 }; // Y is deliberately off the 0.25" grid
      const grabPoint: Vec3 = { x: 2.5, y: 15.0, z: -2.5 };
      const planeHit: Vec3 = { x: 5.63, y: 15.002, z: 1.18 }; // tiny Y noise filtered out

      const snapped = computeScreenPlaneTargetPosition(
        startPos,
        grabPoint,
        planeHit,
        topNormal,
        SNAP_ON,
      );
      expect(snapped.x).toBe(5.25); // 2.0 + 3.13 = 5.13 -> 5.25
      expect(snapped.y).toBe(14.37); // strictly untouched!
      expect(snapped.z).toBe(0.75); // -3.0 + 3.68 = 0.68 -> 0.75

      const unsnapped = computeScreenPlaneTargetPosition(
        startPos,
        grabPoint,
        planeHit,
        topNormal,
        SNAP_OFF,
      );
      expect(unsnapped.x).toBeCloseTo(5.13, 8);
      expect(unsnapped.y).toBe(14.37);
      expect(unsnapped.z).toBeCloseTo(0.68, 8);
    });

    it('Front view moves ONLY X & Y (ΔZ === 0) and leaves off-grid Z untouched', () => {
      const frontNormal = computeScreenDragPlaneNormal({ x: 0, y: 0, z: -1 });
      const startPos: Vec3 = { x: 1.0, y: 10.0, z: 7.31 }; // Z deliberately off-grid
      const grabPoint: Vec3 = { x: 1.0, y: 10.5, z: 9.0 };
      const planeHit: Vec3 = { x: 4.38, y: 14.62, z: 9.0 };

      const snapped = computeScreenPlaneTargetPosition(
        startPos,
        grabPoint,
        planeHit,
        frontNormal,
        SNAP_ON,
      );
      expect(snapped.x).toBe(4.5); // 1.0 + 3.38 = 4.38 -> 4.5
      expect(snapped.y).toBe(14.0); // 10.0 + 4.12 = 14.12 -> 14.0
      expect(snapped.z).toBe(7.31); // strictly untouched!
    });

    it('Right view moves ONLY Y & Z (ΔX === 0) and leaves off-grid X untouched', () => {
      const rightNormal = computeScreenDragPlaneNormal({ x: -1, y: 0, z: 0 });
      const startPos: Vec3 = { x: -5.19, y: 8.0, z: 2.0 }; // X deliberately off-grid
      const grabPoint: Vec3 = { x: -4.0, y: 8.0, z: 2.0 };
      const planeHit: Vec3 = { x: -4.0, y: 11.41, z: -2.86 };

      const snapped = computeScreenPlaneTargetPosition(
        startPos,
        grabPoint,
        planeHit,
        rightNormal,
        SNAP_ON,
      );
      expect(snapped.x).toBe(-5.19); // strictly untouched!
      expect(snapped.y).toBe(11.5); // 8.0 + 3.41 = 11.41 -> 11.5
      expect(snapped.z).toBe(-2.75); // 2.0 - 4.86 = -2.86 -> -2.75
    });

    it('Oblique 45° view moves parallel to screen across X, Y, Z and snaps all 3 world coords when enabled', () => {
      // Camera looking along (-1, -1, -1) (45° azimuth + elevated isometric)
      const obliqueNormal = computeScreenDragPlaneNormal({ x: -1, y: -1, z: -1 });
      const startPos: Vec3 = { x: 1.0, y: 10.0, z: 2.0 };
      const grabPoint: Vec3 = { x: 1.0, y: 10.0, z: 2.0 };

      // Build an exact in-plane displacement vector d perpendicular to (-1, -1, -1):
      // e.g. d = (3.1, -1.2, -1.9) has d · n = -(3.1 - 1.2 - 1.9)/sqrt(3) = 0
      const delta: Vec3 = { x: 3.1, y: -1.2, z: -1.9 };
      const planeHit: Vec3 = {
        x: grabPoint.x + delta.x,
        y: grabPoint.y + delta.y,
        z: grabPoint.z + delta.z,
      };

      // Un-snapped: exact 1:1 parallel movement across all 3 axes
      const unsnapped = computeScreenPlaneTargetPosition(
        startPos,
        grabPoint,
        planeHit,
        obliqueNormal,
        SNAP_OFF,
      );
      expect(unsnapped.x).toBeCloseTo(4.1, 8);
      expect(unsnapped.y).toBeCloseTo(8.8, 8);
      expect(unsnapped.z).toBeCloseTo(0.1, 8);

      // Verify displacement is strictly perpendicular to planeNormal
      const dx = unsnapped.x - startPos.x;
      const dy = unsnapped.y - startPos.y;
      const dz = unsnapped.z - startPos.z;
      expect(
        dx * obliqueNormal.x + dy * obliqueNormal.y + dz * obliqueNormal.z,
      ).toBeCloseTo(0, 8);

      // Grid-snapped: all 3 world coords snap to 0.25" step
      const snapped = computeScreenPlaneTargetPosition(
        startPos,
        grabPoint,
        planeHit,
        obliqueNormal,
        SNAP_ON,
      );
      expect(snapped.x).toBe(4.0); // 4.1 -> 4.0
      expect(snapped.y).toBe(8.75); // 8.8 -> 8.75
      expect(snapped.z).toBe(0.0); // 0.1 -> 0.0
    });
  });
});
