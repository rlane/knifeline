import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  computeCameraPresetFrame,
  getCameraPresetDirection,
} from './cameraPresets';

function getBoxCorners(box: THREE.Box3): THREE.Vector3[] {
  return [
    new THREE.Vector3(box.min.x, box.min.y, box.min.z),
    new THREE.Vector3(box.min.x, box.min.y, box.max.z),
    new THREE.Vector3(box.min.x, box.max.y, box.min.z),
    new THREE.Vector3(box.min.x, box.max.y, box.max.z),
    new THREE.Vector3(box.max.x, box.min.y, box.min.z),
    new THREE.Vector3(box.max.x, box.min.y, box.max.z),
    new THREE.Vector3(box.max.x, box.max.y, box.min.z),
    new THREE.Vector3(box.max.x, box.max.y, box.max.z),
  ];
}

describe('cameraPresets', () => {
  it('returns canonical unit camera directions for top, front, and right presets', () => {
    const top = getCameraPresetDirection('top');
    expect(top.length()).toBeCloseTo(1, 6);
    expect(top.y).toBeGreaterThan(0.999);
    expect(top.z).toBeGreaterThan(0);
    expect(top.z).toBeLessThan(0.01);
    expect(Math.abs(top.x)).toBeLessThan(1e-6);

    const front = getCameraPresetDirection('front');
    expect(front.x).toBeCloseTo(0, 6);
    expect(front.y).toBeCloseTo(0, 6);
    expect(front.z).toBeCloseTo(1, 6);

    const right = getCameraPresetDirection('right');
    expect(right.x).toBeCloseTo(1, 6);
    expect(right.y).toBeCloseTo(0, 6);
    expect(right.z).toBeCloseTo(0, 6);
  });

  it('produces expected screen-right and screen-up camera axes for all three presets', () => {
    const box = new THREE.Box3(
      new THREE.Vector3(-18, 0, -10),
      new THREE.Vector3(18, 30, 10),
    );

    const top = computeCameraPresetFrame({
      preset: 'top',
      box,
      aspect: 1.2,
      fovDeg: 40,
    });
    // +X right, -Z up (+Z down)
    expect(top.camRight.x).toBeCloseTo(1, 5);
    expect(top.camRight.y).toBeCloseTo(0, 5);
    expect(top.camRight.z).toBeCloseTo(0, 5);
    expect(top.camUp.z).toBeLessThan(-0.999);

    const front = computeCameraPresetFrame({
      preset: 'front',
      box,
      aspect: 1.2,
      fovDeg: 40,
    });
    // +X right, +Y up
    expect(front.camRight.x).toBeCloseTo(1, 5);
    expect(front.camUp.y).toBeCloseTo(1, 5);

    const right = computeCameraPresetFrame({
      preset: 'right',
      box,
      aspect: 1.2,
      fovDeg: 40,
    });
    // -Z right, +Y up
    expect(right.camRight.z).toBeCloseTo(-1, 5);
    expect(right.camUp.y).toBeCloseTo(1, 5);
  });

  it('frames all 8 corners cleanly inside [-1, 1] NDC for both Perspective and Orthographic cameras', () => {
    const boxes = [
      // Sawhorse-like assembly
      new THREE.Box3(new THREE.Vector3(-18, 0, -10), new THREE.Vector3(18, 30, 10)),
      // Long thin 2x4 8' stock board (high aspect ratio)
      new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(96, 1.5, 3.5)),
      // Tall narrow column
      new THREE.Box3(new THREE.Vector3(-2, 0, -2), new THREE.Vector3(2, 60, 2)),
    ];

    const aspects = [0.75, 1.0, 1.6];
    const presets = ['top', 'front', 'right'] as const;

    for (const box of boxes) {
      const corners = getBoxCorners(box);
      for (const aspect of aspects) {
        for (const preset of presets) {
          const padding = 1.2;
          const frame = computeCameraPresetFrame({
            preset,
            box,
            aspect,
            fovDeg: 40,
            padding,
            minDistance: 8,
            maxDistance: 800,
          });

          // Verify PerspectiveCamera projection of all 8 corners
          const persp = new THREE.PerspectiveCamera(40, aspect, 0.25, 2500);
          persp.up.set(0, 1, 0);
          persp.position
            .copy(frame.center)
            .addScaledVector(frame.viewDir, frame.perspDistance);
          persp.lookAt(frame.center);
          persp.updateMatrixWorld(true);
          persp.updateProjectionMatrix();

          for (const c of corners) {
            const ndc = c.clone().project(persp);
            expect(Math.abs(ndc.x)).toBeLessThanOrEqual(1 / padding + 1e-4);
            expect(Math.abs(ndc.y)).toBeLessThanOrEqual(1 / padding + 1e-4);
            expect(ndc.z).toBeGreaterThan(-1);
            expect(ndc.z).toBeLessThan(1);
          }

          // Verify OrthographicCamera projection of all 8 corners
          const ortho = new THREE.OrthographicCamera(
            -frame.orthoHalfWidth,
            frame.orthoHalfWidth,
            frame.orthoHalfHeight,
            -frame.orthoHalfHeight,
            -500,
            2500,
          );
          ortho.up.set(0, 1, 0);
          ortho.position
            .copy(frame.center)
            .addScaledVector(frame.viewDir, frame.orthoDistance);
          ortho.lookAt(frame.center);
          ortho.updateMatrixWorld(true);
          ortho.updateProjectionMatrix();

          for (const c of corners) {
            const ndc = c.clone().project(ortho);
            expect(Math.abs(ndc.x)).toBeLessThanOrEqual(1 / padding + 1e-4);
            expect(Math.abs(ndc.y)).toBeLessThanOrEqual(1 / padding + 1e-4);
          }
        }
      }
    }
  });

  it('expands framing when bounding box grows (e.g. exploded assembly)', () => {
    const assembled = new THREE.Box3(
      new THREE.Vector3(-18, 0, -10),
      new THREE.Vector3(18, 30, 10),
    );
    const exploded = new THREE.Box3(
      new THREE.Vector3(-30, 0, -18),
      new THREE.Vector3(30, 44, 18),
    );

    const frameA = computeCameraPresetFrame({
      preset: 'front',
      box: assembled,
      aspect: 1.05,
      fovDeg: 40,
    });
    const frameE = computeCameraPresetFrame({
      preset: 'front',
      box: exploded,
      aspect: 1.05,
      fovDeg: 40,
    });

    expect(frameE.perspDistance).toBeGreaterThan(frameA.perspDistance);
    expect(frameE.orthoHalfHeight).toBeGreaterThan(frameA.orthoHalfHeight);
    expect(frameE.center.y).toBeGreaterThan(frameA.center.y);
  });
});
