/**
 * Direct Three.js 3D viewport controller for the Cut Editor.
 *
 * Renders all evaluated leaf pieces (`evaluation.previewParts`) laid out side-by-side
 * along `+Z` for multiple `stock` declarations, supports Exploded vs. Assembled modes,
 * displays a cursor-synced translucent amber cut plane when the caret is on a cut line,
 * and supports raycast clicking to select pieces.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  computeCutPlaneBasis,
  computeStockLayoutOffsets,
} from '../dsl/evaluator';
import { buildPartEdgesGeometry, buildPartGeometry } from '../geometry/meshBuilder';
import type {
  CameraViewPreset,
  ConvexPart,
  CutPlaneMeta,
  EvaluationResult,
  SavedCamera3DState,
  Vec3,
} from '../types';
import { computeCameraPresetFrame } from './cameraPresets';
import {
  CAMERA_TRANSITION_DURATION_MS,
  createCameraTransition,
  evaluateCameraTransition,
  type CameraPose,
  type CameraTransitionState,
} from './cameraTransitions';
import {
  createOrbitPivotSphere,
  readOrbitPivotInfo,
  updateOrbitPivotSphere,
  type OrbitPivotInfo,
} from './orbitPivot';

export interface SelectedPartInfo {
  partId: string;
  dimensions: ConvexPart['dimensions'];
  cutLine?: number;
  discarded: boolean;
  part: ConvexPart;
}

export interface CutPreviewSceneOptions {
  container: HTMLElement;
  onSelectPart?: (
    partId: string | null,
    info: SelectedPartInfo | null,
  ) => void;
  onCameraChange?: (state: SavedCamera3DState) => void;
}

export interface CutPreviewTestHelper {
  getCameraState: () => {
    position: { x: number; y: number; z: number };
    target: { x: number; y: number; z: number };
    direction: { x: number; y: number; z: number };
    up: { x: number; y: number; z: number };
  };
  getCameraDirection: () => Vec3;
  isCameraTransitioning: () => boolean;
  getOrbitPivotInfo: () => OrbitPivotInfo;
  orbitBy: (dx: number, dy: number) => void;
}

declare global {
  interface Window {
    __knifelineCutPreviewTest?: CutPreviewTestHelper;
  }
}

interface PartEntry {
  part: ConvexPart;
  group: THREE.Group;
  mesh: THREE.Mesh;
  edges: THREE.LineSegments;
  isDiscarded: boolean;
}

const STUDIO_BG_HEX = 0x14171c;
const KEPT_WOOD_HEX = 0xd9b07e;
const DISCARDED_HEX = 0x6b7280;
const AMBER_HEX = 0xe08e45;
const AMBER_EDGE_HEX = 0xf5a962;
const JOINERY_HEX = 0x38bdf8;
const JOINERY_EDGE_HEX = 0x7dd3fc;
const EDGE_DARK_HEX = 0x1b1f26;
const EDGE_DISCARDED_HEX = 0x94a3b8;

const CLICK_DRAG_THRESHOLD_PX = 5;

/**
 * Generates a subtle warm pine wood grain CanvasTexture so boards read clearly
 * as dimensional lumber without overpowering edge outlines.
 */
function createPineWoodTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Base pine tone
  ctx.fillStyle = '#D9B07E';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle horizontal grain bands (deterministic pseudo-random so renders are stable)
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < 42; i++) {
    const y = nextRand() * canvas.height;
    const h = 0.8 + nextRand() * 2.6;
    const darker = nextRand() > 0.42;
    const alpha = 0.04 + nextRand() * 0.075;
    ctx.fillStyle = darker
      ? `rgba(148, 98, 48, ${alpha.toFixed(3)})`
      : `rgba(242, 214, 174, ${alpha.toFixed(3)})`;
    ctx.fillRect(0, y, canvas.width, h);
  }

  // Soft wavy cathedral grain lines
  ctx.lineWidth = 1;
  for (let i = 0; i < 14; i++) {
    const baseY = (i / 14) * canvas.height;
    const amp = 1.5 + nextRand() * 3.5;
    const freq = 0.008 + nextRand() * 0.01;
    const phase = nextRand() * Math.PI * 2;
    ctx.strokeStyle = `rgba(138, 90, 44, ${(0.05 + nextRand() * 0.06).toFixed(3)})`;
    ctx.beginPath();
    for (let x = 0; x <= canvas.width; x += 16) {
      const y = baseY + Math.sin(x * freq + phase) * amp;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(0.06, 0.14);
  texture.needsUpdate = true;
  return texture;
}

export class CutPreviewScene {
  private readonly container: HTMLElement;
  private readonly onSelectPart?: (
    partId: string | null,
    info: SelectedPartInfo | null,
  ) => void;
  private readonly onCameraChange?: (state: SavedCamera3DState) => void;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly controls: OrbitControls;
  private readonly resizeObserver: ResizeObserver;

  private readonly partsGroup: THREE.Group;
  private readonly cutPlaneGroup: THREE.Group;
  private readonly gridHelper: THREE.GridHelper;
  private readonly orbitPivot: THREE.Mesh<
    THREE.SphereGeometry,
    THREE.MeshBasicMaterial
  >;

  // Shared materials & textures (disposed in dispose())
  private readonly woodTexture: THREE.CanvasTexture | null;
  private readonly keptMaterial: THREE.MeshStandardMaterial;
  private readonly keptSelectedMaterial: THREE.MeshStandardMaterial;
  private readonly discardedMaterial: THREE.MeshStandardMaterial;
  private readonly discardedSelectedMaterial: THREE.MeshStandardMaterial;
  private readonly keptEdgeMaterial: THREE.LineBasicMaterial;
  private readonly discardedEdgeMaterial: THREE.LineBasicMaterial;
  private readonly selectedEdgeMaterial: THREE.LineBasicMaterial;
  private readonly cutPlaneFillMaterial: THREE.MeshBasicMaterial;
  private readonly cutPlaneOutlineMaterial: THREE.LineBasicMaterial;
  private readonly joineryPlaneFillMaterial: THREE.MeshBasicMaterial;
  private readonly joineryPlaneOutlineMaterial: THREE.LineBasicMaterial;

  // Picking & animation state
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private partEntries: PartEntry[] = [];
  private stockOffsets: Map<number, number> = new Map();

  private lastEvaluation: EvaluationResult | null = null;
  private lastActiveCursorLine: number = -1;
  private lastExploded: boolean = true;
  private lastSelectedPartId: string | null = null;
  private hasInitialFramed = false;

  private pointerDownPos: { x: number; y: number } | null = null;
  private cameraTransition: CameraTransitionState | null = null;
  private rafId: number | null = null;
  private disposed = false;
  private readonly testHelper: CutPreviewTestHelper;

  constructor(options: CutPreviewSceneOptions) {
    this.container = options.container;
    this.onSelectPart = options.onSelectPart;
    this.onCameraChange = options.onCameraChange;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(STUDIO_BG_HEX);

    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(38, width / height, 0.25, 3000);
    this.camera.position.set(48, 160, 2.16);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.cursor = 'grab';
    this.container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 800;
    this.controls.minPolarAngle = 0;
    this.controls.maxPolarAngle = Math.PI * 0.85;

    // Soft warm studio lighting
    const hemiLight = new THREE.HemisphereLight(0xfff4e6, 0x262c38, 0.9);
    hemiLight.position.set(0, 120, 0);
    this.scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff3e0, 1.3);
    keyLight.position.set(60, 100, 70);
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xa6c4e8, 0.45);
    rimLight.position.set(-70, 55, -60);
    this.scene.add(rimLight);

    // Subtle non-raycastable floor grid
    this.gridHelper = new THREE.GridHelper(360, 72, 0x2a313d, 0x1e232c);
    this.gridHelper.position.set(0, -0.04, 0);
    this.gridHelper.raycast = () => {};
    if (Array.isArray(this.gridHelper.material)) {
      for (const m of this.gridHelper.material) {
        m.transparent = true;
        m.opacity = 0.55;
      }
    } else {
      this.gridHelper.material.transparent = true;
      this.gridHelper.material.opacity = 0.55;
    }
    this.scene.add(this.gridHelper);

    // Shared materials
    this.woodTexture = createPineWoodTexture();

    this.keptMaterial = new THREE.MeshStandardMaterial({
      color: this.woodTexture ? 0xffffff : KEPT_WOOD_HEX,
      map: this.woodTexture,
      roughness: 0.72,
      metalness: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });

    this.keptSelectedMaterial = new THREE.MeshStandardMaterial({
      color: this.woodTexture ? 0xfff5e8 : KEPT_WOOD_HEX,
      map: this.woodTexture,
      emissive: new THREE.Color(AMBER_HEX),
      emissiveIntensity: 0.28,
      roughness: 0.65,
      metalness: 0.06,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });

    this.discardedMaterial = new THREE.MeshStandardMaterial({
      color: DISCARDED_HEX,
      roughness: 0.85,
      metalness: 0.02,
      transparent: true,
      opacity: 0.42,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });

    this.discardedSelectedMaterial = new THREE.MeshStandardMaterial({
      color: 0x8590a0,
      emissive: new THREE.Color(AMBER_HEX),
      emissiveIntensity: 0.34,
      roughness: 0.78,
      metalness: 0.04,
      transparent: true,
      opacity: 0.68,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });

    this.keptEdgeMaterial = new THREE.LineBasicMaterial({
      color: EDGE_DARK_HEX,
      transparent: true,
      opacity: 0.78,
    });

    this.discardedEdgeMaterial = new THREE.LineBasicMaterial({
      color: EDGE_DISCARDED_HEX,
      transparent: true,
      opacity: 0.55,
    });

    this.selectedEdgeMaterial = new THREE.LineBasicMaterial({
      color: AMBER_EDGE_HEX,
      transparent: true,
      opacity: 1,
    });

    this.cutPlaneFillMaterial = new THREE.MeshBasicMaterial({
      color: AMBER_HEX,
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    this.cutPlaneOutlineMaterial = new THREE.LineBasicMaterial({
      color: AMBER_EDGE_HEX,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });

    this.joineryPlaneFillMaterial = new THREE.MeshBasicMaterial({
      color: JOINERY_HEX,
      transparent: true,
      opacity: 0.3,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    this.joineryPlaneOutlineMaterial = new THREE.LineBasicMaterial({
      color: JOINERY_EDGE_HEX,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });

    this.partsGroup = new THREE.Group();
    this.partsGroup.name = 'CutPreviewParts';
    this.scene.add(this.partsGroup);

    this.cutPlaneGroup = new THREE.Group();
    this.cutPlaneGroup.name = 'ActiveCutPlane';
    this.scene.add(this.cutPlaneGroup);

    // Subtle non-raycastable translucent sphere at OrbitControls.target
    this.orbitPivot = createOrbitPivotSphere();
    this.scene.add(this.orbitPivot);
    this.updateOrbitPivot();

    // Event bindings
    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', this.handlePointerDown);
    dom.addEventListener('pointerup', this.handlePointerUp);
    dom.addEventListener('pointermove', this.handlePointerMove);
    dom.addEventListener('wheel', this.cancelCameraTransition, { passive: true });
    this.controls.addEventListener('start', this.cancelCameraTransition);
    this.controls.addEventListener('end', this.handleControlsEnd);

    this.testHelper = {
      getCameraState: () => {
        this.camera.updateMatrixWorld(true);
        const dir = new THREE.Vector3();
        this.camera.getWorldDirection(dir);
        return {
          position: {
            x: this.camera.position.x,
            y: this.camera.position.y,
            z: this.camera.position.z,
          },
          target: {
            x: this.controls.target.x,
            y: this.controls.target.y,
            z: this.controls.target.z,
          },
          direction: { x: dir.x, y: dir.y, z: dir.z },
          up: {
            x: this.camera.up.x,
            y: this.camera.up.y,
            z: this.camera.up.z,
          },
        };
      },
      getCameraDirection: () => this.getCameraDirection(),
      isCameraTransitioning: () => this.cameraTransition !== null,
      getOrbitPivotInfo: () => readOrbitPivotInfo(this.orbitPivot),
      orbitBy: (dx: number, dy: number) => {
        this.cancelCameraTransition();
        const offset = this.camera.position.clone().sub(this.controls.target);
        const spherical = new THREE.Spherical().setFromVector3(offset);
        spherical.theta += dx;
        spherical.phi = Math.max(
          0.001,
          Math.min(this.controls.maxPolarAngle, spherical.phi + dy),
        );
        offset.setFromSpherical(spherical);
        this.camera.position.copy(this.controls.target).add(offset);
        this.controls.update();
        this.updateOrbitPivot();
        this.emitCameraChange();
      },
    };
    window.__knifelineCutPreviewTest = this.testHelper;

    this.resizeObserver = new ResizeObserver(() => {
      this.resize();
    });
    this.resizeObserver.observe(this.container);

    this.startLoop();
  }

  /**
   * Synchronize the 3D viewport with the latest evaluation, active cursor line,
   * exploded toggle, and selected part ID.
   */
  public update(
    evaluation: EvaluationResult,
    activeCursorLine: number,
    exploded: boolean,
    selectedPartId: string | null,
  ): void {
    if (this.disposed) return;

    const evalChanged = evaluation !== this.lastEvaluation;
    const explodedChanged = exploded !== this.lastExploded;
    const cursorChanged = activeCursorLine !== this.lastActiveCursorLine;
    const selectionChanged = selectedPartId !== this.lastSelectedPartId;

    this.lastEvaluation = evaluation;
    this.lastExploded = exploded;
    this.lastActiveCursorLine = activeCursorLine;
    this.lastSelectedPartId = selectedPartId;

    if (evalChanged) {
      this.rebuildParts(evaluation, exploded, selectedPartId);
      if (!this.hasInitialFramed && evaluation.previewParts.length > 0) {
        this.resetView({ animate: false, silent: true });
        this.hasInitialFramed = true;
      }
    } else {
      if (explodedChanged) {
        this.applyPartTransforms(exploded);
      }
      if (selectionChanged) {
        this.applySelectionMaterials(selectedPartId);
      }
    }

    if (evalChanged || explodedChanged || cursorChanged) {
      this.rebuildCutPlane(evaluation, activeCursorLine, exploded);
    }
  }

  /**
   * Frame all rendered stock boards cleanly in a top-down (+Y looking down at XZ)
   * view with board length running left-to-right (+X) and board width top-to-bottom (+Z).
   */
  public resetView(options?: { animate?: boolean; silent?: boolean }): void {
    this.setCameraPreset('top', options);
  }

  /**
   * Captures the current camera position and OrbitControls target for session restoration.
   */
  public getCameraState(): SavedCamera3DState {
    return {
      position: [
        this.camera.position.x,
        this.camera.position.y,
        this.camera.position.z,
      ],
      target: [
        this.controls.target.x,
        this.controls.target.y,
        this.controls.target.z,
      ],
      projection: 'perspective',
    };
  }

  /**
   * Restores a previously saved camera position and target without animation,
   * and marks the scene as framed so initial auto-framing does not overwrite it.
   */
  public restoreCameraState(state: SavedCamera3DState): void {
    if (this.disposed) return;
    this.cancelCameraTransition();

    const prevDamping = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.controls.update();

    this.camera.up.set(0, 1, 0);
    this.camera.position.set(
      state.position[0],
      state.position[1],
      state.position[2],
    );
    this.controls.target.set(
      state.target[0],
      state.target[1],
      state.target[2],
    );
    this.controls.update();
    this.controls.enableDamping = prevDamping;

    this.camera.updateMatrixWorld(true);
    this.updateOrbitPivot();
    this.hasInitialFramed = true;
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * Resets initial auto-framing so the next evaluation (or immediate resetView)
   * frames newly loaded project parts cleanly.
   */
  public clearInitialFramed(): void {
    this.hasInitialFramed = false;
  }

  /**
   * Transitions (300ms cubic ease-out, or instant when animate === false) camera to
   * Top (+Y), Front (+Z, showing bevel angles through thickness), or Right (+X,
   * looking down the grain) framing all displayed stock boards cleanly.
   */
  public setCameraPreset(
    preset: CameraViewPreset,
    options?: { animate?: boolean; silent?: boolean },
  ): void {
    if (this.disposed) return;

    const box = new THREE.Box3();
    let hasGeometry = false;

    this.partsGroup.updateMatrixWorld(true);
    for (const entry of this.partEntries) {
      const partBox = new THREE.Box3().setFromObject(entry.mesh);
      if (!partBox.isEmpty()) {
        box.union(partBox);
        hasGeometry = true;
      }
    }

    if (!hasGeometry) {
      box.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(96, 1.5, 3.5));
    }

    const frame = computeCameraPresetFrame({
      preset,
      box,
      aspect: this.camera.aspect,
      fovDeg: this.camera.fov,
      padding: 1.18,
      minDistance: 24,
      maxDistance: this.controls.maxDistance,
    });

    this.gridHelper.position.set(frame.center.x, -0.04, frame.center.z);

    const endPose: CameraPose = {
      target: frame.center.clone(),
      direction: frame.viewDir.clone().normalize(),
      distance: frame.perspDistance,
    };

    if (options?.animate === false) {
      this.cancelCameraTransition();
      this.applyCameraPose(endPose);
      this.renderer.render(this.scene, this.camera);
      if (!options.silent) {
        this.emitCameraChange();
      }
    } else {
      const startPose = this.captureCurrentCameraPose();
      this.cameraTransition = createCameraTransition(
        startPose,
        endPose,
        performance.now(),
        CAMERA_TRANSITION_DURATION_MS,
      );
    }
  }

  private readonly cancelCameraTransition = (): void => {
    this.cameraTransition = null;
  };

  private readonly handleControlsEnd = (): void => {
    this.emitCameraChange();
  };

  private emitCameraChange(): void {
    if (this.disposed) return;
    this.onCameraChange?.(this.getCameraState());
  }

  private captureCurrentCameraPose(): CameraPose {
    const target = this.controls.target.clone();
    const offset = this.camera.position.clone().sub(target);
    const distance = Math.max(1e-3, offset.length());
    const direction =
      offset.lengthSq() >= 1e-12
        ? offset.normalize()
        : new THREE.Vector3(0, 1, 1e-3).normalize();
    return { target, direction, distance };
  }

  private applyCameraPose(pose: {
    target: THREE.Vector3;
    direction: THREE.Vector3;
    distance: number;
  }): void {
    // Flush any in-flight OrbitControls damping inertia before positioning camera
    const prevDamping = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.controls.update();

    const dir = pose.direction.clone().normalize();
    const safeDir =
      Math.hypot(dir.x, dir.z) < 1e-4
        ? new THREE.Vector3(0, dir.y >= 0 ? 1 : -1, 1e-4).normalize()
        : dir;

    this.camera.up.set(0, 1, 0);
    this.camera.position
      .copy(pose.target)
      .addScaledVector(safeDir, pose.distance);
    this.controls.target.copy(pose.target);
    this.controls.update();
    this.controls.enableDamping = prevDamping;

    this.camera.updateMatrixWorld(true);
    this.updateOrbitPivot();
  }

  /**
   * Returns the unit vector pointing from OrbitControls.target toward the camera.
   */
  public getCameraDirection(): Vec3 {
    const dir = this.camera.position.clone().sub(this.controls.target);
    if (dir.lengthSq() < 1e-12) {
      return { x: 0, y: 1, z: 0 };
    }
    dir.normalize();
    return {
      x: Object.is(dir.x, -0) || dir.x === 0 ? 0 : dir.x,
      y: Object.is(dir.y, -0) || dir.y === 0 ? 0 : dir.y,
      z: Object.is(dir.z, -0) || dir.z === 0 ? 0 : dir.z,
    };
  }

  /**
   * Resize the camera and WebGLRenderer to match the container's current box.
   */
  public resize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
  }

  /**
   * Release all GPU geometries, materials, textures, listeners, and observers.
   */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.resizeObserver.disconnect();

    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this.handlePointerDown);
    dom.removeEventListener('pointerup', this.handlePointerUp);
    dom.removeEventListener('pointermove', this.handlePointerMove);
    dom.removeEventListener('wheel', this.cancelCameraTransition);
    this.controls.removeEventListener('start', this.cancelCameraTransition);
    this.controls.removeEventListener('end', this.handleControlsEnd);
    this.cancelCameraTransition();

    this.clearPartsGroup();
    this.clearCutPlaneGroup();

    this.gridHelper.geometry.dispose();
    if (Array.isArray(this.gridHelper.material)) {
      for (const m of this.gridHelper.material) m.dispose();
    } else {
      this.gridHelper.material.dispose();
    }

    this.woodTexture?.dispose();
    this.keptMaterial.dispose();
    this.keptSelectedMaterial.dispose();
    this.discardedMaterial.dispose();
    this.discardedSelectedMaterial.dispose();
    this.keptEdgeMaterial.dispose();
    this.discardedEdgeMaterial.dispose();
    this.selectedEdgeMaterial.dispose();
    this.cutPlaneFillMaterial.dispose();
    this.cutPlaneOutlineMaterial.dispose();
    this.joineryPlaneFillMaterial.dispose();
    this.joineryPlaneOutlineMaterial.dispose();
    this.orbitPivot.geometry.dispose();
    this.orbitPivot.material.dispose();

    this.controls.dispose();
    this.renderer.dispose();
    if (window.__knifelineCutPreviewTest === this.testHelper) {
      delete window.__knifelineCutPreviewTest;
    }
    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }
  }

  // -------------------------------------------------------------------------
  // Internal scene builders
  // -------------------------------------------------------------------------

  private clearPartsGroup(): void {
    for (const entry of this.partEntries) {
      entry.mesh.geometry.dispose();
      entry.edges.geometry.dispose();
    }
    this.partEntries = [];
    this.partsGroup.clear();
  }

  private clearCutPlaneGroup(): void {
    this.cutPlaneGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
        obj.geometry.dispose();
      }
    });
    this.cutPlaneGroup.clear();
  }

  private rebuildParts(
    evaluation: EvaluationResult,
    exploded: boolean,
    selectedPartId: string | null,
  ): void {
    this.clearPartsGroup();
    this.stockOffsets = computeStockLayoutOffsets(evaluation.previewParts);

    for (const part of evaluation.previewParts) {
      const { geometry, triangleToFaceId } = buildPartGeometry(part);
      const isDiscarded = Boolean(part.discarded);
      const isSelected = selectedPartId !== null && part.id === selectedPartId;

      const meshMat = this.resolveMeshMaterial(isDiscarded, isSelected);
      const mesh = new THREE.Mesh(geometry, meshMat);
      mesh.userData.partId = part.id;
      mesh.userData.part = part;
      mesh.userData.triangleToFaceId = triangleToFaceId;

      const edgesGeo = buildPartEdgesGeometry(part, 15);
      const edgeMat = this.resolveEdgeMaterial(isDiscarded, isSelected);
      const edges = new THREE.LineSegments(edgesGeo, edgeMat);
      edges.raycast = () => {};

      const group = new THREE.Group();
      group.add(mesh);
      group.add(edges);
      this.partsGroup.add(group);

      this.partEntries.push({
        part,
        group,
        mesh,
        edges,
        isDiscarded,
      });
    }

    this.applyPartTransforms(exploded);
  }

  private applyPartTransforms(exploded: boolean): void {
    for (const entry of this.partEntries) {
      const { part, group } = entry;
      const zOffset = this.stockOffsets.get(part.stockIndex ?? 0) ?? 0;
      const sc = part.previewTransform.stockCenter;
      const ex = exploded ? part.previewTransform.explodeOffset.x : 0;
      const ey = exploded ? part.previewTransform.explodeOffset.y : 0;
      const ez = exploded ? part.previewTransform.explodeOffset.z : 0;
      group.position.set(sc.x + ex, sc.y + ey, sc.z + ez + zOffset);
    }
  }

  private applySelectionMaterials(selectedPartId: string | null): void {
    for (const entry of this.partEntries) {
      const isSelected = selectedPartId !== null && entry.part.id === selectedPartId;
      entry.mesh.material = this.resolveMeshMaterial(entry.isDiscarded, isSelected);
      entry.edges.material = this.resolveEdgeMaterial(entry.isDiscarded, isSelected);
    }
  }

  private resolveMeshMaterial(
    isDiscarded: boolean,
    isSelected: boolean,
  ): THREE.MeshStandardMaterial {
    if (isDiscarded) {
      return isSelected ? this.discardedSelectedMaterial : this.discardedMaterial;
    }
    return isSelected ? this.keptSelectedMaterial : this.keptMaterial;
  }

  private resolveEdgeMaterial(
    isDiscarded: boolean,
    isSelected: boolean,
  ): THREE.LineBasicMaterial {
    if (isSelected) return this.selectedEdgeMaterial;
    return isDiscarded ? this.discardedEdgeMaterial : this.keptEdgeMaterial;
  }

  private rebuildCutPlane(
    evaluation: EvaluationResult,
    activeCursorLine: number,
    exploded: boolean,
  ): void {
    this.clearCutPlaneGroup();

    const matchingPlanes = evaluation.cutPlanes.filter(
      (cp) => cp.lineNumber === activeCursorLine,
    );
    if (matchingPlanes.length === 0) return;

    for (const cutPlane of matchingPlanes) {
      this.addCutPlaneVisual(cutPlane, exploded);
    }
  }

  private addCutPlaneVisual(cutPlane: CutPlaneMeta, exploded: boolean): void {
    const lenSq =
      cutPlane.normal.x * cutPlane.normal.x +
      cutPlane.normal.y * cutPlane.normal.y +
      cutPlane.normal.z * cutPlane.normal.z;
    if (lenSq < 1e-8) return;

    // Shared right-handed orthonormal plane basis (u -> local width, v -> local height, n -> local Z)
    const planeBasis = computeCutPlaneBasis(cutPlane.normal);
    const uAxis = new THREE.Vector3(planeBasis.u.x, planeBasis.u.y, planeBasis.u.z);
    const vAxis = new THREE.Vector3(planeBasis.v.x, planeBasis.v.y, planeBasis.v.z);
    const n = new THREE.Vector3(planeBasis.n.x, planeBasis.n.y, planeBasis.n.z);

    const basis = new THREE.Matrix4().makeBasis(uAxis, vAxis, n);

    const isJoinery =
      cutPlane.kind === 'dado' ||
      cutPlane.kind === 'groove' ||
      cutPlane.kind === 'cutout';

    // Give slicing planes generous overhang; keep joinery highlights tightly fitted
    const quadWidth = isJoinery
      ? Math.max(cutPlane.size.width + 0.4, 0.75)
      : Math.max(cutPlane.size.width + 2.5, 6);
    const quadHeight = isJoinery
      ? Math.max(cutPlane.size.height + 0.4, 0.75)
      : Math.max(cutPlane.size.height + 3.0, 5.5);

    const planeGeo = new THREE.PlaneGeometry(quadWidth, quadHeight);
    const planeMesh = new THREE.Mesh(
      planeGeo,
      isJoinery ? this.joineryPlaneFillMaterial : this.cutPlaneFillMaterial,
    );
    planeMesh.renderOrder = 5;
    planeMesh.raycast = () => {};

    const outlineGeo = new THREE.EdgesGeometry(planeGeo);
    const outline = new THREE.LineSegments(
      outlineGeo,
      isJoinery ? this.joineryPlaneOutlineMaterial : this.cutPlaneOutlineMaterial,
    );
    outline.renderOrder = 6;
    outline.raycast = () => {};

    const holder = new THREE.Group();
    holder.quaternion.setFromRotationMatrix(basis);

    const zOffset = this.stockOffsets.get(cutPlane.stockIndex) ?? 0;
    const ex = exploded ? cutPlane.explodeOffset.x : 0;
    const ey = exploded ? cutPlane.explodeOffset.y : 0;
    const ez = exploded ? cutPlane.explodeOffset.z : 0;

    holder.position.set(
      cutPlane.center.x + ex,
      cutPlane.center.y + ey,
      cutPlane.center.z + ez + zOffset,
    );

    holder.add(planeMesh);
    holder.add(outline);
    this.cutPlaneGroup.add(holder);
  }

  // -------------------------------------------------------------------------
  // Pointer raycasting & render loop
  // -------------------------------------------------------------------------

  private pickPartAtClientPoint(clientX: number, clientY: number): ConvexPart | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const meshes = this.partEntries.map((e) => e.mesh);
    const hits = this.raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) return null;

    const hitPart = hits[0].object.userData.part as ConvexPart | undefined;
    return hitPart ?? null;
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    this.cancelCameraTransition();
    if (event.button !== 0) return;
    this.pointerDownPos = { x: event.clientX, y: event.clientY };
    this.renderer.domElement.style.cursor = 'grabbing';
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    const down = this.pointerDownPos;
    this.pointerDownPos = null;
    this.renderer.domElement.style.cursor = 'grab';

    if (!down || event.button !== 0) return;
    const dx = event.clientX - down.x;
    const dy = event.clientY - down.y;
    if (Math.hypot(dx, dy) >= CLICK_DRAG_THRESHOLD_PX) return;

    const hitPart = this.pickPartAtClientPoint(event.clientX, event.clientY);
    if (!this.onSelectPart) return;

    if (hitPart) {
      this.onSelectPart(hitPart.id, {
        partId: hitPart.id,
        dimensions: hitPart.dimensions,
        cutLine: hitPart.sourceLine,
        discarded: Boolean(hitPart.discarded),
        part: hitPart,
      });
    } else {
      this.onSelectPart(null, null);
    }
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (this.pointerDownPos) return;
    const hovered = this.pickPartAtClientPoint(event.clientX, event.clientY);
    this.renderer.domElement.style.cursor = hovered ? 'pointer' : 'grab';
  };

  private updateOrbitPivot(): void {
    updateOrbitPivotSphere(this.orbitPivot, this.camera, this.controls.target);
  }

  private startLoop(): void {
    const tick = () => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(tick);
      if (this.cameraTransition) {
        const sample = evaluateCameraTransition(
          this.cameraTransition,
          performance.now(),
        );
        this.applyCameraPose(sample);
        if (sample.done) {
          this.cameraTransition = null;
          this.emitCameraChange();
        }
      } else {
        this.controls.update();
        this.updateOrbitPivot();
      }
      this.renderer.render(this.scene, this.camera);
    };
    this.rafId = requestAnimationFrame(tick);
  }
}
