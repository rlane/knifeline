import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  applyHorizontalGimbalGuard,
  CAMERA_TRANSITION_DURATION_MS,
  computeLookNormalPose,
  createCameraTransition,
  easeOutCubic,
  evaluateCameraTransition,
  HORIZONTAL_GIMBAL_Z_TILT,
  slerpUnitDirection,
} from './cameraTransitions';

describe('cameraTransitions', () => {
  it('evaluates cubic ease-out endpoints and monotonic curve accurately', () => {
    expect(CAMERA_TRANSITION_DURATION_MS).toBe(300);
    expect(easeOutCubic(-0.5)).toBe(0);
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(0.5)).toBeCloseTo(0.875, 10);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(1.5)).toBe(1);
  });

  it('produces exact start pose at t=0 and exact end pose at t=1', () => {
    const start = {
      target: new THREE.Vector3(1, 2, 3),
      direction: new THREE.Vector3(1, 1, 1).normalize(),
      distance: 48,
      orthoHalfHeight: 22,
    };
    const end = {
      target: new THREE.Vector3(-10, 14, 5),
      direction: new THREE.Vector3(0, 0, 1),
      distance: 64,
      orthoHalfHeight: 30,
    };

    const tr = createCameraTransition(start, end, 1000, 300);

    const atStart = evaluateCameraTransition(tr, 1000);
    expect(atStart.done).toBe(false);
    expect(atStart.progress).toBe(0);
    expect(atStart.target.distanceTo(start.target)).toBe(0);
    expect(atStart.direction.distanceTo(start.direction)).toBeLessThan(1e-12);
    expect(atStart.distance).toBe(48);
    expect(atStart.orthoHalfHeight).toBe(22);

    const atEnd = evaluateCameraTransition(tr, 1300);
    expect(atEnd.done).toBe(true);
    expect(atEnd.progress).toBe(1);
    expect(atEnd.target.distanceTo(end.target)).toBe(0);
    expect(atEnd.direction.distanceTo(end.direction)).toBeLessThan(1e-12);
    expect(atEnd.distance).toBe(64);
    expect(atEnd.orthoHalfHeight).toBe(30);

    const pastEnd = evaluateCameraTransition(tr, 2000);
    expect(pastEnd.done).toBe(true);
    expect(pastEnd.target.distanceTo(end.target)).toBe(0);
    expect(pastEnd.distance).toBe(64);
    expect(pastEnd.orthoHalfHeight).toBe(30);
  });

  it('keeps spherical midpoint strictly unit length across oblique and exact 180-degree flips', () => {
    // 90-degree rotation
    const mid90 = slerpUnitDirection(
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(1, 0, 0),
      0.5,
    );
    expect(mid90.length()).toBeCloseTo(1, 10);
    expect(mid90.x).toBeCloseTo(Math.SQRT1_2, 6);
    expect(mid90.y).toBeCloseTo(0, 6);
    expect(mid90.z).toBeCloseTo(Math.SQRT1_2, 6);

    // Exact 180-degree horizontal flip (+Z -> -Z): orbits cleanly around +Y without passing through origin
    const mid180H = slerpUnitDirection(
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(0, 0, -1),
      0.5,
    );
    expect(mid180H.length()).toBeCloseTo(1, 10);
    expect(Math.abs(mid180H.dot(new THREE.Vector3(0, 0, 1)))).toBeLessThan(1e-6);
    expect(Math.abs(mid180H.y)).toBeLessThan(1e-6);

    // Exact 180-degree vertical flip (+Y -> -Y): falls back to deterministic X axis so midpoint stays unit length
    const mid180V = slerpUnitDirection(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, -1, 0),
      0.5,
    );
    expect(mid180V.length()).toBeCloseTo(1, 10);
    expect(Math.abs(mid180V.dot(new THREE.Vector3(0, 1, 0)))).toBeLessThan(1e-6);

    // Full transition over exact 180-degree flip preserves constant distance at every intermediate frame
    const tr180 = createCameraTransition(
      {
        target: new THREE.Vector3(0, 10, 0),
        direction: new THREE.Vector3(0, 0, 1),
        distance: 50,
      },
      {
        target: new THREE.Vector3(0, 10, 0),
        direction: new THREE.Vector3(0, 0, -1),
        distance: 50,
      },
      0,
      300,
    );

    for (const ms of [0, 30, 75, 150, 225, 300]) {
      const sample = evaluateCameraTransition(tr180, ms);
      expect(sample.direction.length()).toBeCloseTo(1, 10);
      expect(sample.position.distanceTo(sample.target)).toBeCloseTo(50, 10);
    }
  });

  it('preserves exact camera distance and orthoHalfHeight in computeLookNormalPose', () => {
    const angledNormal = new THREE.Vector3(
      0,
      Math.sin((15 * Math.PI) / 180),
      Math.cos((15 * Math.PI) / 180),
    );
    const pose = computeLookNormalPose(
      { x: 14.25, y: 15.5, z: 7.25 },
      { x: angledNormal.x, y: angledNormal.y, z: angledNormal.z },
      62.5,
      24.25,
    );

    expect(pose.target.x).toBeCloseTo(14.25, 10);
    expect(pose.target.y).toBeCloseTo(15.5, 10);
    expect(pose.target.z).toBeCloseTo(7.25, 10);
    expect(pose.direction.x).toBeCloseTo(angledNormal.x, 10);
    expect(pose.direction.y).toBeCloseTo(angledNormal.y, 10);
    expect(pose.direction.z).toBeCloseTo(angledNormal.z, 10);
    expect(pose.distance).toBe(62.5);
    expect(pose.orthoHalfHeight).toBe(24.25);

    const start = {
      target: new THREE.Vector3(0, 14, 0),
      direction: new THREE.Vector3(1.05, 0.72, 1.35).normalize(),
      distance: 62.5,
      orthoHalfHeight: 24.25,
    };
    const tr = createCameraTransition(start, pose, 0, 300);
    for (const ms of [0, 50, 120, 200, 300]) {
      const sample = evaluateCameraTransition(tr, ms);
      expect(sample.distance).toBeCloseTo(62.5, 10);
      expect(sample.position.distanceTo(sample.target)).toBeCloseTo(62.5, 10);
      expect(sample.orthoHalfHeight).toBeCloseTo(24.25, 10);
    }
  });

  it('guards horizontal (+Y / -Y) faces with +1e-3 Z tilt while leaving angled faces untouched', () => {
    const topDir = applyHorizontalGimbalGuard({ x: 0, y: 1, z: 0 });
    expect(topDir.length()).toBeCloseTo(1, 10);
    expect(topDir.x).toBe(0);
    expect(topDir.y).toBeGreaterThan(0.9999);
    expect(topDir.z).toBeCloseTo(HORIZONTAL_GIMBAL_Z_TILT, 6);

    const bottomDir = applyHorizontalGimbalGuard({ x: 1e-12, y: -1, z: -1e-12 });
    expect(bottomDir.length()).toBeCloseTo(1, 10);
    expect(bottomDir.x).toBe(0);
    expect(bottomDir.y).toBeLessThan(-0.9999);
    expect(bottomDir.z).toBeCloseTo(HORIZONTAL_GIMBAL_Z_TILT, 6);

    // 15-degree sloped face stays exact
    const sloped = new THREE.Vector3(0, Math.cos(15 * (Math.PI / 180)), Math.sin(15 * (Math.PI / 180))).normalize();
    const guardedSloped = applyHorizontalGimbalGuard(sloped);
    expect(guardedSloped.distanceTo(sloped)).toBeLessThan(1e-10);
  });
});
