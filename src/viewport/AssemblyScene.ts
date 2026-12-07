import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { getWorldFaceFrame } from '../geometry/alignment';
import { computeAssemblyInterferences } from '../geometry/interference';
import { measureFaces } from '../geometry/measurement';
import { buildFaceOverlayGeometry, buildPartGeometry } from '../geometry/meshBuilder';
import type { FacePick } from '../store/projectStore';
import type {
  AngleSnapSettings,
  AssemblyTool,
  ConvexPart,
  Face,
  GridSnapSettings,
  PartInstance,
  ProjectionMode,
  Vec3,
} from '../types';

export interface AssemblySceneState {
  instances: PartInstance[];
  selectedInstanceId: string | null;
  activeTool: AssemblyTool | null;
  facePickA: FacePick | null;
  facePickB: FacePick | null;
  gridSnap: GridSnapSettings;
  angleSnap: AngleSnapSettings;
  resolvePart: (partId: string) => ConvexPart | undefined;
  isPartOrphaned: (partId: string) => boolean;
}

export interface VerticalDragReadout {
  active: boolean;
  deltaY: number;
  worldY: number;
}

export interface FaceBadgePositions {
  faceA: { x: number; y: number } | null;
  faceB: { x: number; y: number } | null;
}

export interface AssemblySceneCallbacks {
  onSelectInstance: (instanceId: string | null) => void;
  onCancelCommand: () => void;
  onPickFace: (instanceId: string, faceId: string) => void;
  onTransformStart: () => void;
  onTransformUpdate: (
    instanceId: string,
    position: [number, number, number],
    quaternion: [number, number, number, number],
  ) => void;
  onVerticalDragChange?: (readout: VerticalDragReadout) => void;
  onFaceBadgesChange?: (badges: FaceBadgePositions) => void;
}

export interface AssemblyTestHelper {
  projectFaceToScreen: (
    instanceId: string,
    faceId: string,
  ) => { x: number; y: number } | null;
  projectInstanceToScreen: (
    instanceId: string,
  ) => { x: number; y: number } | null;
  listFaces: (
    instanceId: string,
  ) => { id: string; normal: Vec3; centroid: Vec3 }[];
  getMeasurementHelperCount: () => number;
  getInterferenceCount: () => number;
  getProjectionMode: () => ProjectionMode;
}

declare global {
  interface Window {
    __knifelineAssemblyTest?: AssemblyTestHelper;
  }
}

interface InstanceRenderEntry {
  instanceId: string;
  partRef: ConvexPart;
  mesh: THREE.Mesh;
  edges: THREE.LineSegments;
  material: THREE.MeshStandardMaterial;
  edgeMaterial: THREE.LineBasicMaterial;
}

interface DragState {
  instanceId: string;
  mode: 'horizontal' | 'vertical';
  /** Grab anchor point on the active drag plane */
  p0: THREE.Vector3;
  /** Instance center position corresponding to p0 */
  P0: THREE.Vector3;
  /** Latest world position applied to the instance */
  currentPos: THREE.Vector3;
  /** Instance Y when the drag began (used for live deltaY readout) */
  initialDragY: number;
  /** Active drag plane */
  plane: THREE.Plane;
  /** Latest pointer client coordinates for seamless Shift re-anchoring */
  lastClientX: number;
  lastClientY: number;
  /** Ensures at most one undo snapshot is pushed per drag gesture */
  snapshotPushed: boolean;
}

interface HoverFaceState {
  instanceId: string;
  faceId: string;
}

const BG_COLOR = 0x14171c;
const PINE_COLOR = 0xd9b07e;
const ORPHAN_COLOR = 0xe08e45;
const EDGE_NORMAL_COLOR = 0x1e1a16;
const EDGE_SELECTED_COLOR = 0xe08e45;
const EDGE_ORPHAN_COLOR = 0xf59e0b;
const AMBER_HEX = 0xe08e45;
const CYAN_HEX = 0x38bdf8;
const INTERFERENCE_RED_HEX = 0xef4444;

const GRAZING_RAY_Y_EPSILON = 0.05;
const TOP_DOWN_CAM_H_EPSILON = 1e-3;
const MAX_RAY_T = 3500;
const MAX_DRAG_DELTA = 300;
const CLICK_DRAG_THRESHOLD_PX = 5;

const NOOP_RAYCAST: THREE.Object3D['raycast'] = () => {};

function cleanZero(n: number): number {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function snapValue(val: number, snap: GridSnapSettings): number {
  if (!snap.enabled || !Number.isFinite(snap.step) || snap.step <= 0) {
    return cleanZero(val);
  }
  return cleanZero(Math.round(val / snap.step) * snap.step);
}

function createPineGrainTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#E0BA8A';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle horizontal wood grain fibers
  for (let y = 0; y < 256; y += 2) {
    const wave =
      Math.sin(y * 0.14) * 0.5 +
      Math.sin(y * 0.37 + 1.3) * 0.3 +
      Math.sin(y * 0.89 + 0.7) * 0.2;
    const alpha = 0.03 + Math.abs(wave) * 0.055;
    ctx.fillStyle =
      wave >= 0
        ? `rgba(138, 88, 42, ${alpha.toFixed(3)})`
        : `rgba(255, 236, 205, ${(alpha * 0.7).toFixed(3)})`;
    ctx.fillRect(0, y, 256, 2);
  }

  // Soft cathedral streaks
  ctx.strokeStyle = 'rgba(130, 82, 38, 0.08)';
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 10; i++) {
    const baseY = i * 26 + 10;
    ctx.beginPath();
    for (let x = 0; x <= 256; x += 16) {
      const offset = Math.sin((x / 256) * Math.PI * 2 + i * 0.9) * 5;
      if (x === 0) ctx.moveTo(x, baseY + offset);
      else ctx.lineTo(x, baseY + offset);
    }
    ctx.stroke();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(0.08, 0.08);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function createInterferenceHatchTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Translucent red tint background so diagonal crosshatch lines stand out crisply
  ctx.fillStyle = 'rgba(239, 68, 68, 0.28)';
  ctx.fillRect(0, 0, size, size);

  // Crisp #EF4444 diagonal crisscross hatch lines (seamlessly tileable)
  ctx.strokeStyle = '#EF4444';
  ctx.lineWidth = 7;
  const step = 64;
  for (let offset = -size; offset <= size * 2; offset += step) {
    ctx.beginPath();
    ctx.moveTo(offset, 0);
    ctx.lineTo(offset + size, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(offset, size);
    ctx.lineTo(offset + size, 0);
    ctx.stroke();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Computes uniform world-space triplanar/box UVs (in inches) on a world-space
 * interference BufferGeometry so diagonal hatch spacing stays crisp and uniform.
 */
function applyWorldBoxUVs(geometry: THREE.BufferGeometry, uvScale = 0.5): void {
  const posAttr = geometry.getAttribute('position');
  const normAttr = geometry.getAttribute('normal');
  if (!posAttr || !normAttr) return;

  const count = posAttr.count;
  const uvs = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const ax = Math.abs(normAttr.getX(i));
    const ay = Math.abs(normAttr.getY(i));
    const az = Math.abs(normAttr.getZ(i));

    let u: number;
    let v: number;
    if (ax >= ay && ax >= az) {
      u = z * uvScale;
      v = y * uvScale;
    } else if (ay >= ax && ay >= az) {
      u = x * uvScale;
      v = z * uvScale;
    } else {
      u = x * uvScale;
      v = y * uvScale;
    }

    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
  }

  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

function isFacePickTool(tool: AssemblyTool | null): boolean {
  return (
    tool === 'parallel' ||
    tool === 'mate' ||
    tool === 'flush' ||
    tool === 'measure'
  );
}

export class AssemblyScene {
  private container: HTMLElement;
  private callbacks: AssemblySceneCallbacks;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private perspCamera: THREE.PerspectiveCamera;
  private orthoCamera: THREE.OrthographicCamera;
  private activeCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  private projectionMode: ProjectionMode = 'perspective';
  private orbitControls: OrbitControls;
  private transformControls: TransformControls;
  private transformHelper: THREE.Object3D;

  private partsGroup: THREE.Group;
  private overlaysGroup: THREE.Group;
  private interferenceGroup: THREE.Group;
  private measurementGroup: THREE.Group;
  private helpersGroup: THREE.Group;
  private dropLine: THREE.Line;
  private dropMarker: THREE.Mesh;

  private woodTexture: THREE.CanvasTexture | null;
  private interferenceTexture: THREE.CanvasTexture | null;
  private interferenceCount = 0;
  private entries = new Map<string, InstanceRenderEntry>();
  private state: AssemblySceneState | null = null;

  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();

  private dragState: DragState | null = null;
  private hoverFace: HoverFaceState | null = null;
  private emptyPointerDown: { x: number; y: number } | null = null;
  private idlePartPointerDown: { x: number; y: number; instanceId: string } | null = null;
  private isSyncingFromStore = false;
  private rotateSnapshotPushed = false;
  private hasInitialFramed = false;

  private resizeObserver: ResizeObserver;
  private rafId: number | null = null;
  private disposed = false;
  private testHelper: AssemblyTestHelper;

  private lastBadgeKey = '';

  constructor(container: HTMLElement, callbacks: AssemblySceneCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(BG_COLOR);

    const aspect = width / height;
    this.perspCamera = new THREE.PerspectiveCamera(40, aspect, 0.25, 2500);
    this.perspCamera.position.set(44, 34, 52);

    const initHalfH = 26;
    const initHalfW = initHalfH * aspect;
    this.orthoCamera = new THREE.OrthographicCamera(
      -initHalfW,
      initHalfW,
      initHalfH,
      -initHalfH,
      -500,
      2500,
    );
    this.orthoCamera.position.copy(this.perspCamera.position);
    this.activeCamera = this.perspCamera;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.outline = 'none';
    this.container.appendChild(this.renderer.domElement);

    // Three-point workshop lighting + subtle underside fill for bottom face picking
    const hemi = new THREE.HemisphereLight(0xfff4e6, 0x2a3140, 0.9);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff7ec, 1.15);
    keyLight.position.set(65, 110, 75);
    this.scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xc2d8f2, 0.45);
    fillLight.position.set(-70, 50, -55);
    this.scene.add(fillLight);

    const underLight = new THREE.DirectionalLight(0xffe7cc, 0.28);
    underLight.position.set(15, -60, -25);
    this.scene.add(underLight);

    this.woodTexture = createPineGrainTexture();
    this.interferenceTexture = createInterferenceHatchTexture();

    // Non-raycastable floor grid at Y = 0 so users can orbit below Y = 0 to pick underside faces
    const floorGrid = new THREE.GridHelper(160, 40, 0x3b4454, 0x222732);
    floorGrid.position.set(0, 0, 0);
    floorGrid.raycast = NOOP_RAYCAST;
    const gridMat = floorGrid.material;
    if (Array.isArray(gridMat)) {
      for (const m of gridMat) {
        m.transparent = true;
        m.opacity = 0.65;
        m.depthWrite = false;
      }
    } else {
      gridMat.transparent = true;
      gridMat.opacity = 0.65;
      gridMat.depthWrite = false;
    }
    this.scene.add(floorGrid);

    this.partsGroup = new THREE.Group();
    this.partsGroup.name = 'AssemblyParts';
    this.scene.add(this.partsGroup);

    this.overlaysGroup = new THREE.Group();
    this.overlaysGroup.name = 'FaceOverlays';
    this.scene.add(this.overlaysGroup);

    this.interferenceGroup = new THREE.Group();
    this.interferenceGroup.name = 'InterferenceOverlays';
    this.scene.add(this.interferenceGroup);

    this.measurementGroup = new THREE.Group();
    this.measurementGroup.name = 'MeasurementHelpers';
    this.scene.add(this.measurementGroup);

    this.helpersGroup = new THREE.Group();
    this.helpersGroup.name = 'DragHelpers';
    this.scene.add(this.helpersGroup);

    // Vertical Shift-drag dashed drop line to Y = 0 + floor ring
    const dropGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 1, 0),
    ]);
    const dropMat = new THREE.LineDashedMaterial({
      color: AMBER_HEX,
      dashSize: 0.75,
      gapSize: 0.45,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
    });
    this.dropLine = new THREE.Line(dropGeom, dropMat);
    this.dropLine.visible = false;
    this.dropLine.raycast = NOOP_RAYCAST;
    this.dropLine.renderOrder = 20;
    this.helpersGroup.add(this.dropLine);

    const ringGeom = new THREE.RingGeometry(0.45, 0.72, 24);
    ringGeom.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: AMBER_HEX,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
    });
    this.dropMarker = new THREE.Mesh(ringGeom, ringMat);
    this.dropMarker.visible = false;
    this.dropMarker.raycast = NOOP_RAYCAST;
    this.dropMarker.renderOrder = 20;
    this.helpersGroup.add(this.dropMarker);

    // Bind our pointerdown BEFORE OrbitControls so left-drag on a part intercepts cleanly
    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', this.handlePointerDown, { capture: true });
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerUp);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);

    // OrbitControls: Right-drag or Left-drag (on empty space / Alt+Left) to orbit, Middle to pan, Scroll to zoom
    this.orbitControls = new OrbitControls(this.activeCamera, dom);
    this.orbitControls.enableDamping = true;
    this.orbitControls.dampingFactor = 0.08;
    this.orbitControls.screenSpacePanning = true;
    this.orbitControls.minDistance = 6;
    this.orbitControls.maxDistance = 600;
    this.orbitControls.minZoom = 0.05;
    this.orbitControls.maxZoom = 20;
    // Allow orbiting below Y = 0 to pick underside faces!
    this.orbitControls.minPolarAngle = 0.02;
    this.orbitControls.maxPolarAngle = Math.PI - 0.02;
    this.orbitControls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.ROTATE,
    };
    this.orbitControls.target.set(0, 14, 0);
    this.orbitControls.update();

    // TransformControls for Rotate (R) tool
    this.transformControls = new TransformControls(this.activeCamera, dom);
    this.transformControls.setMode('rotate');
    this.transformControls.setSpace('world');
    this.transformControls.setSize(0.85);
    this.transformHelper = this.transformControls.getHelper();
    this.transformHelper.visible = false;
    this.scene.add(this.transformHelper);

    this.transformControls.addEventListener(
      'dragging-changed',
      this.handleTransformDraggingChanged,
    );
    this.transformControls.addEventListener(
      'objectChange',
      this.handleTransformObjectChange,
    );

    // Expose deterministic Playwright projection helper
    this.testHelper = {
      projectFaceToScreen: this.projectFaceToScreen.bind(this),
      projectInstanceToScreen: this.projectInstanceToScreen.bind(this),
      listFaces: this.listFaces.bind(this),
      getMeasurementHelperCount: () => this.measurementGroup.children.length,
      getInterferenceCount: () => this.interferenceCount,
      getProjectionMode: () => this.projectionMode,
    };
    window.__knifelineAssemblyTest = this.testHelper;

    this.resizeObserver = new ResizeObserver(() => {
      this.resize();
    });
    this.resizeObserver.observe(this.container);

    this.startLoop();
  }

  public sync(nextState: AssemblySceneState): void {
    if (this.disposed) return;
    this.isSyncingFromStore = true;
    this.state = nextState;

    const activeIds = new Set<string>();

    for (const inst of nextState.instances) {
      const part = nextState.resolvePart(inst.partId);
      if (!part) continue;
      activeIds.add(inst.id);

      const isSelected = nextState.selectedInstanceId === inst.id;
      const isOrphaned = nextState.isPartOrphaned(inst.partId);

      let entry = this.entries.get(inst.id);
      if (!entry || entry.partRef !== part) {
        if (entry) {
          this.disposeEntry(entry);
        }
        entry = this.createEntry(inst, part);
        this.entries.set(inst.id, entry);
        this.partsGroup.add(entry.mesh);
      }

      // Sync transform
      entry.mesh.position.set(
        inst.position[0],
        inst.position[1],
        inst.position[2],
      );
      entry.mesh.quaternion.set(
        inst.quaternion[0],
        inst.quaternion[1],
        inst.quaternion[2],
        inst.quaternion[3],
      );
      entry.mesh.updateMatrixWorld(true);

      // Sync visual state (normal / selected / orphaned)
      this.applyEntryAppearance(entry, isSelected, isOrphaned);
    }

    // Remove deleted instances
    for (const [id, entry] of this.entries.entries()) {
      if (!activeIds.has(id)) {
        if (this.transformControls.object === entry.mesh) {
          this.transformControls.detach();
        }
        this.disposeEntry(entry);
        this.entries.delete(id);
      }
    }

    // Sync rotate gizmo attachment & angle snap
    this.syncTransformControls(nextState);

    // Clear hover if leaving face-picking tools
    if (!isFacePickTool(nextState.activeTool)) {
      this.hoverFace = null;
    }

    // Sync Face A / Face B / hover overlays, always-on interference overlay, and 3D measurement line
    this.rebuildFaceOverlays();
    this.rebuildInterferenceOverlays();
    this.rebuildMeasurementVisuals();

    if (!this.hasInitialFramed && this.entries.size > 0) {
      this.hasInitialFramed = true;
      this.resetView();
    }

    this.isSyncingFromStore = false;
    this.emitFaceBadges(true);
  }

  public getProjectionMode(): ProjectionMode {
    return this.projectionMode;
  }

  public setProjectionMode(mode: ProjectionMode): void {
    if (this.disposed || mode === this.projectionMode) return;

    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    const aspect = width / height;
    const target = this.orbitControls.target;
    const fovRad = THREE.MathUtils.degToRad(this.perspCamera.fov);
    const tanHalfFov = Math.tan(fovRad / 2);

    if (mode === 'orthographic') {
      const dist = Math.max(1e-3, this.perspCamera.position.distanceTo(target));
      const halfH = (dist * tanHalfFov) / Math.max(this.perspCamera.zoom, 1e-4);
      const halfW = halfH * aspect;

      this.orthoCamera.position.copy(this.perspCamera.position);
      this.orthoCamera.quaternion.copy(this.perspCamera.quaternion);
      this.orthoCamera.up.copy(this.perspCamera.up);
      this.orthoCamera.left = -halfW;
      this.orthoCamera.right = halfW;
      this.orthoCamera.top = halfH;
      this.orthoCamera.bottom = -halfH;
      this.orthoCamera.zoom = 1;
      this.orthoCamera.updateProjectionMatrix();
      this.orthoCamera.updateMatrixWorld(true);

      this.activeCamera = this.orthoCamera;
    } else {
      const currentHalfH =
        (this.orthoCamera.top - this.orthoCamera.bottom) /
        (2 * Math.max(this.orthoCamera.zoom, 1e-4));
      const viewOffset = this.orthoCamera.position.clone().sub(target);
      const currentDist = viewOffset.length();

      let nextPos: THREE.Vector3;
      if (Math.abs(this.orthoCamera.zoom - 1) < 1e-6 || currentDist < 1e-6) {
        nextPos = this.orthoCamera.position.clone();
      } else {
        const desiredDist = clamp(
          currentHalfH / tanHalfFov,
          this.orbitControls.minDistance,
          this.orbitControls.maxDistance,
        );
        nextPos = target
          .clone()
          .addScaledVector(viewOffset.normalize(), desiredDist);
      }

      this.perspCamera.position.copy(nextPos);
      this.perspCamera.up.copy(this.orthoCamera.up);
      this.perspCamera.aspect = aspect;
      this.perspCamera.zoom = 1;
      this.perspCamera.lookAt(target);
      this.perspCamera.updateProjectionMatrix();
      this.perspCamera.updateMatrixWorld(true);

      this.activeCamera = this.perspCamera;
    }

    this.projectionMode = mode;
    this.orbitControls.object = this.activeCamera;
    this.orbitControls.update();
    this.transformControls.camera = this.activeCamera;
    this.activeCamera.updateMatrixWorld(true);
    this.emitFaceBadges(true);
  }

  public resetView(): void {
    if (this.disposed) return;

    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    const aspect = width / height;

    const box = new THREE.Box3();
    let hasMesh = false;
    for (const entry of this.entries.values()) {
      entry.mesh.updateMatrixWorld(true);
      box.expandByObject(entry.mesh);
      hasMesh = true;
    }

    if (!hasMesh || box.isEmpty()) {
      box.set(new THREE.Vector3(-24, 0, -18), new THREE.Vector3(24, 28, 18));
    }

    const center = new THREE.Vector3();
    box.getCenter(center);
    const sphere = new THREE.Sphere();
    box.getBoundingSphere(sphere);

    const fovRad = THREE.MathUtils.degToRad(this.perspCamera.fov);
    const radius = Math.max(sphere.radius, 12);
    const dist = Math.max(36, (radius / Math.sin(fovRad / 2)) * 1.28);

    const dir = new THREE.Vector3(1.05, 0.72, 1.35).normalize();
    const camPos = center.clone().addScaledVector(dir, dist);

    // Sync PerspectiveCamera
    this.perspCamera.position.copy(camPos);
    this.perspCamera.aspect = aspect;
    this.perspCamera.zoom = 1;
    this.perspCamera.lookAt(center);
    this.perspCamera.updateProjectionMatrix();

    // Sync OrthographicCamera to exact matching framing at center
    const halfH = dist * Math.tan(fovRad / 2);
    const halfW = halfH * aspect;
    this.orthoCamera.position.copy(camPos);
    this.orthoCamera.left = -halfW;
    this.orthoCamera.right = halfW;
    this.orthoCamera.top = halfH;
    this.orthoCamera.bottom = -halfH;
    this.orthoCamera.zoom = 1;
    this.orthoCamera.lookAt(center);
    this.orthoCamera.updateProjectionMatrix();

    this.orbitControls.target.copy(center);
    this.orbitControls.update();
    this.activeCamera.updateMatrixWorld(true);
    this.emitFaceBadges(true);
  }

  /**
   * Projects a client drop coordinate onto the Y = 0 floor plane for drag-and-drop spawning.
   */
  public projectClientToFloor(
    clientX: number,
    clientY: number,
  ): [number, number, number] | null {
    const ray = this.buildRayFromClient(clientX, clientY);
    if (!ray) return null;
    if (Math.abs(ray.direction.y) < GRAZING_RAY_Y_EPSILON) return null;
    const t = -ray.origin.y / ray.direction.y;
    if (!Number.isFinite(t) || t <= 0 || t > MAX_RAY_T) return null;
    const hit = ray.origin.clone().addScaledVector(ray.direction, t);
    const snap = this.state?.gridSnap ?? { enabled: false, step: 0.125 };
    return [
      clamp(snapValue(hit.x, snap), -200, 200),
      0,
      clamp(snapValue(hit.z, snap), -200, 200),
    ];
  }

  public resize(): void {
    if (this.disposed) return;
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    const aspect = width / height;

    this.perspCamera.aspect = aspect;
    this.perspCamera.updateProjectionMatrix();

    const halfH = (this.orthoCamera.top - this.orthoCamera.bottom) / 2;
    const halfW = halfH * aspect;
    this.orthoCamera.left = -halfW;
    this.orthoCamera.right = halfW;
    this.orthoCamera.updateProjectionMatrix();

    this.renderer.setSize(width, height, false);
    this.emitFaceBadges(true);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.resizeObserver.disconnect();

    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this.handlePointerDown, {
      capture: true,
    });
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerUp);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);

    this.transformControls.removeEventListener(
      'dragging-changed',
      this.handleTransformDraggingChanged,
    );
    this.transformControls.removeEventListener(
      'objectChange',
      this.handleTransformObjectChange,
    );
    this.transformControls.detach();
    this.transformControls.dispose();
    const helperAny = this.transformHelper as { dispose?: () => void };
    if (typeof helperAny.dispose === 'function') {
      helperAny.dispose();
    }

    this.orbitControls.dispose();

    for (const entry of this.entries.values()) {
      this.disposeEntry(entry);
    }
    this.entries.clear();

    this.clearOverlayGroup();
    this.clearInterferenceGroup();
    this.clearMeasurementGroup();

    this.dropLine.geometry.dispose();
    (this.dropLine.material as THREE.Material).dispose();
    this.dropMarker.geometry.dispose();
    (this.dropMarker.material as THREE.Material).dispose();

    if (this.woodTexture) {
      this.woodTexture.dispose();
      this.woodTexture = null;
    }

    if (this.interferenceTexture) {
      this.interferenceTexture.dispose();
      this.interferenceTexture = null;
    }

    if (window.__knifelineAssemblyTest === this.testHelper) {
      delete window.__knifelineAssemblyTest;
    }

    this.renderer.dispose();
    if (dom.parentNode === this.container) {
      this.container.removeChild(dom);
    }
  }

  // ---------------------------------------------------------------------------
  // Mesh Creation & Visual Styling
  // ---------------------------------------------------------------------------

  private createEntry(
    inst: PartInstance,
    part: ConvexPart,
  ): InstanceRenderEntry {
    const { geometry, triangleToFaceId } = buildPartGeometry(part);
    const material = new THREE.MeshStandardMaterial({
      color: PINE_COLOR,
      map: this.woodTexture ?? null,
      roughness: 0.72,
      metalness: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData.instanceId = inst.id;
    mesh.userData.partId = part.id;
    mesh.userData.triangleToFaceId = triangleToFaceId;

    const edgeGeometry = new THREE.EdgesGeometry(geometry, 15);
    const edgeMaterial = new THREE.LineBasicMaterial({
      color: EDGE_NORMAL_COLOR,
      transparent: true,
      opacity: 0.9,
    });
    const edges = new THREE.LineSegments(edgeGeometry, edgeMaterial);
    edges.raycast = NOOP_RAYCAST;
    mesh.add(edges);

    return {
      instanceId: inst.id,
      partRef: part,
      mesh,
      edges,
      material,
      edgeMaterial,
    };
  }

  private applyEntryAppearance(
    entry: InstanceRenderEntry,
    isSelected: boolean,
    isOrphaned: boolean,
  ): void {
    if (isOrphaned) {
      entry.material.color.setHex(ORPHAN_COLOR);
      entry.material.emissive.setHex(isSelected ? 0x6b3a0c : 0x3b1f06);
      entry.material.emissiveIntensity = isSelected ? 0.45 : 0.25;
      entry.edgeMaterial.color.setHex(EDGE_ORPHAN_COLOR);
    } else if (isSelected) {
      entry.material.color.setHex(PINE_COLOR);
      entry.material.emissive.setHex(0x4a290a);
      entry.material.emissiveIntensity = 0.32;
      entry.edgeMaterial.color.setHex(EDGE_SELECTED_COLOR);
    } else {
      entry.material.color.setHex(PINE_COLOR);
      entry.material.emissive.setHex(0x000000);
      entry.material.emissiveIntensity = 0;
      entry.edgeMaterial.color.setHex(EDGE_NORMAL_COLOR);
    }
  }

  private disposeEntry(entry: InstanceRenderEntry): void {
    this.partsGroup.remove(entry.mesh);
    entry.edges.geometry.dispose();
    entry.edgeMaterial.dispose();
    entry.mesh.geometry.dispose();
    entry.material.dispose();
  }

  private syncTransformControls(state: AssemblySceneState): void {
    if (state.angleSnap.enabled && state.angleSnap.stepDeg > 0) {
      this.transformControls.setRotationSnap(
        THREE.MathUtils.degToRad(state.angleSnap.stepDeg),
      );
    } else {
      this.transformControls.setRotationSnap(null);
    }

    const shouldAttach =
      state.activeTool === 'rotate' && state.selectedInstanceId !== null;
    const targetEntry = shouldAttach
      ? this.entries.get(state.selectedInstanceId!)
      : undefined;

    if (targetEntry) {
      if (this.transformControls.object !== targetEntry.mesh) {
        this.transformControls.attach(targetEntry.mesh);
      }
      this.transformControls.enabled = true;
      this.transformHelper.visible = true;
    } else {
      if (this.transformControls.object) {
        this.transformControls.detach();
      }
      this.transformControls.enabled = false;
      this.transformHelper.visible = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Face Overlays & Normal Arrows
  // ---------------------------------------------------------------------------

  private clearOverlayGroup(): void {
    while (this.overlaysGroup.children.length > 0) {
      const child = this.overlaysGroup.children[0];
      this.overlaysGroup.remove(child);
      this.disposeObject3D(child);
    }
  }

  private clearMeasurementGroup(): void {
    while (this.measurementGroup.children.length > 0) {
      const child = this.measurementGroup.children[0];
      this.measurementGroup.remove(child);
      this.disposeObject3D(child);
    }
  }

  private clearInterferenceGroup(): void {
    while (this.interferenceGroup.children.length > 0) {
      const child = this.interferenceGroup.children[0];
      this.interferenceGroup.remove(child);
      this.disposeObject3D(child);
    }
  }

  private rebuildInterferenceOverlays(): void {
    this.clearInterferenceGroup();
    if (!this.state) {
      this.interferenceCount = 0;
      return;
    }

    const resolvedParts = new Map<string, ConvexPart>();
    for (const inst of this.state.instances) {
      if (!resolvedParts.has(inst.partId)) {
        const part = this.state.resolvePart(inst.partId);
        if (part) {
          resolvedParts.set(inst.partId, part);
        }
      }
    }

    const interferences = computeAssemblyInterferences(
      resolvedParts,
      this.state.instances,
    );
    this.interferenceCount = interferences.length;

    for (const volume of interferences) {
      const { geometry } = buildPartGeometry(volume.overlapPart);
      applyWorldBoxUVs(geometry, 0.35);

      const hatchMat = new THREE.MeshBasicMaterial({
        map: this.interferenceTexture ?? null,
        color: this.interferenceTexture ? 0xffffff : INTERFERENCE_RED_HEX,
        transparent: true,
        opacity: this.interferenceTexture ? 1 : 0.45,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
      });

      const hatchMesh = new THREE.Mesh(geometry, hatchMat);
      hatchMesh.renderOrder = 20;
      hatchMesh.raycast = NOOP_RAYCAST;
      this.interferenceGroup.add(hatchMesh);

      const edgeGeom = new THREE.EdgesGeometry(geometry, 15);
      const edgeMat = new THREE.LineBasicMaterial({
        color: INTERFERENCE_RED_HEX,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
        depthWrite: false,
      });
      const edges = new THREE.LineSegments(edgeGeom, edgeMat);
      edges.renderOrder = 21;
      edges.raycast = NOOP_RAYCAST;
      this.interferenceGroup.add(edges);
    }
  }

  private disposeObject3D(obj: THREE.Object3D): void {
    obj.traverse((node) => {
      if (node instanceof THREE.Mesh || node instanceof THREE.Line) {
        node.geometry?.dispose();
        const mat = node.material;
        if (Array.isArray(mat)) {
          for (const m of mat) m.dispose();
        } else {
          mat?.dispose();
        }
      }
    });
  }

  private rebuildFaceOverlays(): void {
    this.clearOverlayGroup();
    if (!this.state) return;

    const { facePickA, facePickB, activeTool } = this.state;

    // Hover highlight when a face-picking tool (alignment or measure) is active
    if (isFacePickTool(activeTool) && this.hoverFace) {
      const isAlreadyA =
        facePickA?.instanceId === this.hoverFace.instanceId &&
        facePickA?.faceId === this.hoverFace.faceId;
      const isAlreadyB =
        facePickB?.instanceId === this.hoverFace.instanceId &&
        facePickB?.faceId === this.hoverFace.faceId;

      if (!isAlreadyA && !isAlreadyB) {
        const pickingB =
          facePickA !== null &&
          facePickB === null &&
          (activeTool === 'measure'
            ? facePickA.instanceId !== this.hoverFace.instanceId ||
              facePickA.faceId !== this.hoverFace.faceId
            : facePickA.instanceId !== this.hoverFace.instanceId);
        this.addFaceHighlight(
          this.hoverFace.instanceId,
          this.hoverFace.faceId,
          pickingB ? CYAN_HEX : AMBER_HEX,
          0.26,
          false,
        );
      }
    }

    if (facePickA) {
      this.addFaceHighlight(
        facePickA.instanceId,
        facePickA.faceId,
        AMBER_HEX,
        0.44,
        true,
      );
    }

    if (facePickB) {
      this.addFaceHighlight(
        facePickB.instanceId,
        facePickB.faceId,
        CYAN_HEX,
        0.44,
        true,
      );
    }
  }

  private addFaceHighlight(
    instanceId: string,
    faceId: string,
    colorHex: number,
    opacity: number,
    withArrow: boolean,
  ): void {
    if (!this.state) return;
    const inst = this.state.instances.find((i) => i.id === instanceId);
    if (!inst) return;
    const part = this.state.resolvePart(inst.partId);
    if (!part) return;
    const face = part.faces.find((f) => f.id === faceId);
    if (!face) return;

    const geom = buildFaceOverlayGeometry(face, 0.018);
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const overlayMesh = new THREE.Mesh(geom, mat);
    overlayMesh.position.set(
      inst.position[0],
      inst.position[1],
      inst.position[2],
    );
    overlayMesh.quaternion.set(
      inst.quaternion[0],
      inst.quaternion[1],
      inst.quaternion[2],
      inst.quaternion[3],
    );
    overlayMesh.raycast = NOOP_RAYCAST;
    overlayMesh.renderOrder = 10;
    this.overlaysGroup.add(overlayMesh);

    // Crisp face perimeter outline
    if (face.vertices.length >= 3) {
      const loopPts = face.vertices.map(
        (v) =>
          new THREE.Vector3(
            v.x + face.normal.x * 0.024,
            v.y + face.normal.y * 0.024,
            v.z + face.normal.z * 0.024,
          ),
      );
      loopPts.push(loopPts[0].clone());
      const loopGeom = new THREE.BufferGeometry().setFromPoints(loopPts);
      const loopMat = new THREE.LineBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.95,
      });
      const loop = new THREE.Line(loopGeom, loopMat);
      loop.position.copy(overlayMesh.position);
      loop.quaternion.copy(overlayMesh.quaternion);
      loop.raycast = NOOP_RAYCAST;
      loop.renderOrder = 11;
      this.overlaysGroup.add(loop);
    }

    if (withArrow) {
      const frame = getWorldFaceFrame(face, inst);
      const dir = new THREE.Vector3(
        frame.normal.x,
        frame.normal.y,
        frame.normal.z,
      ).normalize();
      const origin = new THREE.Vector3(
        frame.centroid.x,
        frame.centroid.y,
        frame.centroid.z,
      );
      const arrow = new THREE.ArrowHelper(dir, origin, 5.2, colorHex, 1.35, 0.78);
      arrow.traverse((n) => {
        n.raycast = NOOP_RAYCAST;
        n.renderOrder = 12;
      });
      this.overlaysGroup.add(arrow);
    }
  }

  private rebuildMeasurementVisuals(): void {
    this.clearMeasurementGroup();
    if (!this.state) return;

    const { activeTool, facePickA, facePickB } = this.state;
    if (activeTool !== 'measure' || !facePickA || !facePickB) return;

    const instA = this.state.instances.find((i) => i.id === facePickA.instanceId);
    const instB = this.state.instances.find((i) => i.id === facePickB.instanceId);
    if (!instA || !instB) return;

    const partA = this.state.resolvePart(instA.partId);
    const partB = this.state.resolvePart(instB.partId);
    if (!partA || !partB) return;

    const faceA = partA.faces.find((f) => f.id === facePickA.faceId);
    const faceB = partB.faces.find((f) => f.id === facePickB.faceId);
    if (!faceA || !faceB) return;

    const result = measureFaces(faceA, instA, faceB, instB);
    const pA = new THREE.Vector3(result.pointA.x, result.pointA.y, result.pointA.z);
    const pB = new THREE.Vector3(result.pointB.x, result.pointB.y, result.pointB.z);

    if (result.distance < 1e-4) {
      const contactGeom = new THREE.SphereGeometry(0.32, 16, 16);
      const contactMat = new THREE.MeshBasicMaterial({
        color: CYAN_HEX,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
      });
      const contactDot = new THREE.Mesh(contactGeom, contactMat);
      contactDot.position.copy(pA);
      contactDot.raycast = NOOP_RAYCAST;
      contactDot.renderOrder = 25;
      this.measurementGroup.add(contactDot);
      return;
    }

    // Crisp amber-to-cyan dashed 3D measurement line between exact closest witness points
    const lineGeom = new THREE.BufferGeometry().setFromPoints([pA, pB]);
    const colorA = new THREE.Color(0xf5a962);
    const colorB = new THREE.Color(CYAN_HEX);
    lineGeom.setAttribute(
      'color',
      new THREE.Float32BufferAttribute(
        [colorA.r, colorA.g, colorA.b, colorB.r, colorB.g, colorB.b],
        3,
      ),
    );
    const dashSize = clamp(result.distance * 0.08, 0.25, 0.9);
    const lineMat = new THREE.LineDashedMaterial({
      vertexColors: true,
      dashSize,
      gapSize: dashSize * 0.45,
      transparent: true,
      opacity: 1,
      depthTest: false,
    });
    const measureLine = new THREE.Line(lineGeom, lineMat);
    measureLine.computeLineDistances();
    measureLine.raycast = NOOP_RAYCAST;
    measureLine.renderOrder = 24;
    this.measurementGroup.add(measureLine);

    // Endpoint witness dots at pointA (amber) and pointB (cyan)
    const dotRadius = clamp(result.distance * 0.035, 0.28, 0.42);
    const dotAGeom = new THREE.SphereGeometry(dotRadius, 16, 16);
    const dotAMat = new THREE.MeshBasicMaterial({
      color: AMBER_HEX,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
    });
    const dotA = new THREE.Mesh(dotAGeom, dotAMat);
    dotA.position.copy(pA);
    dotA.raycast = NOOP_RAYCAST;
    dotA.renderOrder = 25;
    this.measurementGroup.add(dotA);

    const dotBGeom = new THREE.SphereGeometry(dotRadius, 16, 16);
    const dotBMat = new THREE.MeshBasicMaterial({
      color: CYAN_HEX,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
    });
    const dotB = new THREE.Mesh(dotBGeom, dotBMat);
    dotB.position.copy(pB);
    dotB.raycast = NOOP_RAYCAST;
    dotB.renderOrder = 25;
    this.measurementGroup.add(dotB);
  }

  // ---------------------------------------------------------------------------
  // Raycasting & Pointer Interactions
  // ---------------------------------------------------------------------------

  private buildRayFromClient(
    clientX: number,
    clientY: number,
  ): THREE.Ray | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.ndc, this.activeCamera);
    return this.raycaster.ray.clone();
  }

  private raycastParts(
    clientX: number,
    clientY: number,
  ): {
    instanceId: string;
    faceId: string | null;
    point: THREE.Vector3;
  } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    this.ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.ndc, this.activeCamera);

    const meshes: THREE.Mesh[] = [];
    for (const entry of this.entries.values()) {
      meshes.push(entry.mesh);
    }
    if (meshes.length === 0) return null;

    const hits = this.raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) return null;

    const hit = hits[0];
    const mesh = hit.object as THREE.Mesh;
    const instanceId = mesh.userData.instanceId as string | undefined;
    if (!instanceId) return null;

    const triMap = mesh.userData.triangleToFaceId as string[] | undefined;
    const faceId =
      hit.faceIndex !== undefined &&
      hit.faceIndex !== null &&
      triMap &&
      hit.faceIndex >= 0 &&
      hit.faceIndex < triMap.length
        ? triMap[hit.faceIndex]
        : null;

    return {
      instanceId,
      faceId,
      point: hit.point.clone(),
    };
  }

  private buildVerticalDragPlane(anchor: THREE.Vector3): THREE.Plane {
    const camFwd = new THREE.Vector3();
    this.activeCamera.getWorldDirection(camFwd);

    const h = new THREE.Vector3(camFwd.x, 0, camFwd.z);
    let normal: THREE.Vector3;

    if (h.length() < TOP_DOWN_CAM_H_EPSILON) {
      // Top-down guard: prevent 0/0 NaN when camera looks straight down/up
      const camRight = new THREE.Vector3().setFromMatrixColumn(
        this.activeCamera.matrixWorld,
        0,
      );
      const fallback = new THREE.Vector3().crossVectors(
        camRight,
        new THREE.Vector3(0, 1, 0),
      );
      if (fallback.length() < TOP_DOWN_CAM_H_EPSILON) {
        normal = new THREE.Vector3(0, 0, 1);
      } else {
        normal = fallback.normalize();
      }
    } else {
      normal = h.normalize();
    }

    return new THREE.Plane().setFromNormalAndCoplanarPoint(normal, anchor);
  }

  private intersectHorizontalPlane(
    ray: THREE.Ray,
    planeY: number,
  ): THREE.Vector3 | null {
    // Grazing-angle guard: reject nearly horizontal rays so parts never teleport
    if (Math.abs(ray.direction.y) < GRAZING_RAY_Y_EPSILON) {
      return null;
    }
    const t = (planeY - ray.origin.y) / ray.direction.y;
    if (!Number.isFinite(t) || t <= 0 || t > MAX_RAY_T) {
      return null;
    }
    const pt = ray.origin.clone().addScaledVector(ray.direction, t);
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.z)) {
      return null;
    }
    return pt;
  }

  private intersectVerticalPlane(
    ray: THREE.Ray,
    plane: THREE.Plane,
  ): THREE.Vector3 | null {
    const denom = plane.normal.dot(ray.direction);
    if (Math.abs(denom) < 1e-4) {
      return null;
    }
    const t = -(plane.normal.dot(ray.origin) + plane.constant) / denom;
    if (!Number.isFinite(t) || t <= 0 || t > MAX_RAY_T) {
      return null;
    }
    const pt = ray.origin.clone().addScaledVector(ray.direction, t);
    if (!Number.isFinite(pt.y)) {
      return null;
    }
    return pt;
  }

  private reanchorDragMode(nextMode: 'horizontal' | 'vertical'): void {
    const drag = this.dragState;
    if (!drag || drag.mode === nextMode) return;

    // Move grab point along with the part so the plane passes cleanly through the current part grab point
    const grabPoint = drag.p0.clone().add(drag.currentPos).sub(drag.P0);
    const ray = this.buildRayFromClient(drag.lastClientX, drag.lastClientY);

    let nextPlane: THREE.Plane;
    let nextP0: THREE.Vector3 | null = null;

    if (nextMode === 'vertical') {
      nextPlane = this.buildVerticalDragPlane(grabPoint);
      if (ray) {
        nextP0 = this.intersectVerticalPlane(ray, nextPlane);
      }
    } else {
      nextPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -grabPoint.y);
      if (ray) {
        nextP0 = this.intersectHorizontalPlane(ray, grabPoint.y);
      }
    }

    drag.mode = nextMode;
    drag.plane = nextPlane;
    drag.p0.copy(nextP0 ?? grabPoint);
    drag.P0.copy(drag.currentPos);

    if (nextMode === 'vertical') {
      this.updateDropLine(drag.currentPos);
      this.callbacks.onVerticalDragChange?.({
        active: true,
        deltaY: cleanZero(drag.currentPos.y - drag.initialDragY),
        worldY: cleanZero(drag.currentPos.y),
      });
    } else {
      this.hideDropLine();
      this.callbacks.onVerticalDragChange?.({
        active: false,
        deltaY: 0,
        worldY: cleanZero(drag.currentPos.y),
      });
    }
  }

  private updateDropLine(pos: THREE.Vector3): void {
    const attr = this.dropLine.geometry.getAttribute(
      'position',
    ) as THREE.BufferAttribute;
    attr.setXYZ(0, pos.x, pos.y, pos.z);
    attr.setXYZ(1, pos.x, 0, pos.z);
    attr.needsUpdate = true;
    this.dropLine.computeLineDistances();
    this.dropLine.visible = true;

    this.dropMarker.position.set(pos.x, 0.03, pos.z);
    this.dropMarker.visible = true;
  }

  private hideDropLine(): void {
    this.dropLine.visible = false;
    this.dropMarker.visible = false;
  }

  private handlePointerDown = (event: PointerEvent): void => {
    if (this.disposed || !this.state) return;

    // Only intercept primary left-click without Alt (Alt+Left & Right-drag orbit normally)
    if (event.button !== 0 || event.altKey) {
      return;
    }

    // If TransformControls is active and pointer is over a gizmo handle, let TransformControls handle it
    if (
      this.state.activeTool === 'rotate' &&
      this.transformControls.enabled &&
      (this.transformControls.axis !== null || this.transformControls.dragging)
    ) {
      return;
    }

    const hit = this.raycastParts(event.clientX, event.clientY);

    if (isFacePickTool(this.state.activeTool)) {
      if (hit && hit.faceId) {
        event.stopImmediatePropagation();
        this.callbacks.onPickFace(hit.instanceId, hit.faceId);
        return;
      }
      if (
        hit &&
        this.state.activeTool === 'measure' &&
        this.state.facePickA &&
        this.state.facePickB
      ) {
        event.stopImmediatePropagation();
        this.callbacks.onSelectInstance(hit.instanceId);
        return;
      }
      // Clicked empty space in face-pick mode: allow orbit drag; cancel on click (< 5px)
      this.emptyPointerDown = { x: event.clientX, y: event.clientY };
      return;
    }

    if (this.state.activeTool === 'rotate') {
      if (hit) {
        event.stopImmediatePropagation();
        this.callbacks.onSelectInstance(hit.instanceId);
        return;
      }
      this.emptyPointerDown = { x: event.clientX, y: event.clientY };
      return;
    }

    // Idle / select mode (`activeTool === null`): clicking a part selects it on pointerup,
    // dragging orbits the camera and NEVER moves parts!
    if (this.state.activeTool === null) {
      if (hit) {
        this.idlePartPointerDown = {
          x: event.clientX,
          y: event.clientY,
          instanceId: hit.instanceId,
        };
      } else {
        this.emptyPointerDown = { x: event.clientX, y: event.clientY };
      }
      return;
    }

    // Move tool (`activeTool === 'move'`): direct XZ drag + Shift-drag vertical Y
    if (hit) {
      const inst = this.state.instances.find((i) => i.id === hit.instanceId);
      if (!inst) return;

      // Prevent OrbitControls from orbiting while dragging a part
      event.stopImmediatePropagation();
      this.orbitControls.enabled = false;
      this.callbacks.onSelectInstance(hit.instanceId);

      const mode: 'horizontal' | 'vertical' = event.shiftKey
        ? 'vertical'
        : 'horizontal';
      const P0 = new THREE.Vector3(
        inst.position[0],
        inst.position[1],
        inst.position[2],
      );
      const plane =
        mode === 'vertical'
          ? this.buildVerticalDragPlane(hit.point)
          : new THREE.Plane(new THREE.Vector3(0, 1, 0), -hit.point.y);

      this.dragState = {
        instanceId: hit.instanceId,
        mode,
        p0: hit.point.clone(),
        P0: P0.clone(),
        currentPos: P0.clone(),
        initialDragY: P0.y,
        plane,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
        snapshotPushed: false,
      };

      if (mode === 'vertical') {
        this.updateDropLine(P0);
        this.callbacks.onVerticalDragChange?.({
          active: true,
          deltaY: 0,
          worldY: cleanZero(P0.y),
        });
      }
      return;
    }

    // Clicked empty space in move mode: let OrbitControls orbit; cancel on click (< 5px)
    this.emptyPointerDown = { x: event.clientX, y: event.clientY };
  };

  private handlePointerMove = (event: PointerEvent): void => {
    if (this.disposed || !this.state) return;

    // Active direct drag
    if (this.dragState) {
      this.dragState.lastClientX = event.clientX;
      this.dragState.lastClientY = event.clientY;

      // Sync Shift state in case Shift changed outside window focus
      const wantMode: 'horizontal' | 'vertical' = event.shiftKey
        ? 'vertical'
        : 'horizontal';
      if (wantMode !== this.dragState.mode) {
        this.reanchorDragMode(wantMode);
      }

      const ray = this.buildRayFromClient(event.clientX, event.clientY);
      if (!ray) return;

      const snap = this.state.gridSnap;
      const drag = this.dragState;
      let nextX = drag.currentPos.x;
      let nextY = drag.currentPos.y;
      let nextZ = drag.currentPos.z;

      if (drag.mode === 'horizontal') {
        const pt = this.intersectHorizontalPlane(ray, drag.p0.y);
        if (!pt) return;

        const dx = clamp(pt.x - drag.p0.x, -MAX_DRAG_DELTA, MAX_DRAG_DELTA);
        const dz = clamp(pt.z - drag.p0.z, -MAX_DRAG_DELTA, MAX_DRAG_DELTA);
        if (!Number.isFinite(dx) || !Number.isFinite(dz)) return;

        nextX = snapValue(drag.P0.x + dx, snap);
        nextY = cleanZero(drag.P0.y);
        nextZ = snapValue(drag.P0.z + dz, snap);
      } else {
        const pt = this.intersectVerticalPlane(ray, drag.plane);
        if (!pt) return;

        const dy = clamp(pt.y - drag.p0.y, -MAX_DRAG_DELTA, MAX_DRAG_DELTA);
        if (!Number.isFinite(dy)) return;

        nextX = cleanZero(drag.P0.x);
        nextY = snapValue(drag.P0.y + dy, snap);
        nextZ = cleanZero(drag.P0.z);
      }

      if (
        !Number.isFinite(nextX) ||
        !Number.isFinite(nextY) ||
        !Number.isFinite(nextZ)
      ) {
        return;
      }

      const changed =
        Math.abs(nextX - drag.currentPos.x) > 1e-6 ||
        Math.abs(nextY - drag.currentPos.y) > 1e-6 ||
        Math.abs(nextZ - drag.currentPos.z) > 1e-6;

      if (!changed) return;

      if (!drag.snapshotPushed) {
        drag.snapshotPushed = true;
        this.callbacks.onTransformStart();
      }

      drag.currentPos.set(nextX, nextY, nextZ);

      const entry = this.entries.get(drag.instanceId);
      if (entry) {
        entry.mesh.position.set(nextX, nextY, nextZ);
        entry.mesh.updateMatrixWorld(true);
      }

      const inst = this.state.instances.find((i) => i.id === drag.instanceId);
      const quat: [number, number, number, number] = inst
        ? [
            inst.quaternion[0],
            inst.quaternion[1],
            inst.quaternion[2],
            inst.quaternion[3],
          ]
        : [0, 0, 0, 1];

      this.callbacks.onTransformUpdate(
        drag.instanceId,
        [nextX, nextY, nextZ],
        quat,
      );

      if (drag.mode === 'vertical') {
        this.updateDropLine(drag.currentPos);
        this.callbacks.onVerticalDragChange?.({
          active: true,
          deltaY: cleanZero(nextY - drag.initialDragY),
          worldY: cleanZero(nextY),
        });
      }
      return;
    }

    // Hover logical face preview when a face-picking tool (alignment or measure) is active
    if (isFacePickTool(this.state.activeTool)) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      const insideCanvas =
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;
      const hit = insideCanvas
        ? this.raycastParts(event.clientX, event.clientY)
        : null;
      const nextHover: HoverFaceState | null =
        hit && hit.faceId
          ? { instanceId: hit.instanceId, faceId: hit.faceId }
          : null;

      const prev = this.hoverFace;
      const same =
        prev?.instanceId === nextHover?.instanceId &&
        prev?.faceId === nextHover?.faceId;
      if (!same) {
        this.hoverFace = nextHover;
        this.renderer.domElement.style.cursor = nextHover ? 'pointer' : 'default';
        this.rebuildFaceOverlays();
      }
    } else if (this.hoverFace !== null) {
      this.hoverFace = null;
      this.renderer.domElement.style.cursor = 'default';
      this.rebuildFaceOverlays();
    } else {
      this.renderer.domElement.style.cursor = 'default';
    }
  };

  private handlePointerUp = (event: PointerEvent): void => {
    if (this.disposed) return;

    if (this.dragState) {
      const wasVertical = this.dragState.mode === 'vertical';
      this.dragState = null;
      this.orbitControls.enabled = true;
      this.hideDropLine();
      if (wasVertical) {
        this.callbacks.onVerticalDragChange?.({
          active: false,
          deltaY: 0,
          worldY: 0,
        });
      }
    }

    if (this.idlePartPointerDown) {
      const dx = event.clientX - this.idlePartPointerDown.x;
      const dy = event.clientY - this.idlePartPointerDown.y;
      const instanceId = this.idlePartPointerDown.instanceId;
      this.idlePartPointerDown = null;
      if (Math.hypot(dx, dy) < CLICK_DRAG_THRESHOLD_PX) {
        this.callbacks.onSelectInstance(instanceId);
      }
    }

    if (this.emptyPointerDown) {
      const dx = event.clientX - this.emptyPointerDown.x;
      const dy = event.clientY - this.emptyPointerDown.y;
      this.emptyPointerDown = null;
      if (Math.hypot(dx, dy) < CLICK_DRAG_THRESHOLD_PX) {
        this.callbacks.onCancelCommand();
      }
    }
  };

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (this.disposed || !this.dragState) return;
    if (event.key === 'Shift') {
      this.reanchorDragMode('vertical');
    }
  };

  private handleKeyUp = (event: KeyboardEvent): void => {
    if (this.disposed || !this.dragState) return;
    if (event.key === 'Shift') {
      this.reanchorDragMode('horizontal');
    }
  };

  private handleTransformDraggingChanged = (event: { value: unknown }): void => {
    const dragging = Boolean(event.value);
    this.orbitControls.enabled = !dragging;
    this.rotateSnapshotPushed = false;
  };

  private handleTransformObjectChange = (): void => {
    if (this.isSyncingFromStore || !this.state) return;
    const obj = this.transformControls.object;
    if (!obj) return;
    const instanceId = obj.userData.instanceId as string | undefined;
    if (!instanceId) return;

    if (!this.rotateSnapshotPushed) {
      this.rotateSnapshotPushed = true;
      this.callbacks.onTransformStart();
    }

    const q = obj.quaternion.clone().normalize();
    const p = obj.position;
    this.callbacks.onTransformUpdate(
      instanceId,
      [cleanZero(p.x), cleanZero(p.y), cleanZero(p.z)],
      [cleanZero(q.x), cleanZero(q.y), cleanZero(q.z), cleanZero(q.w)],
    );
  };

  // ---------------------------------------------------------------------------
  // Screen Projection & Playwright Deterministic Test Helper
  // ---------------------------------------------------------------------------

  private projectWorldPointToClient(
    worldPt: THREE.Vector3,
  ): { x: number; y: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    this.activeCamera.updateMatrixWorld(true);
    this.activeCamera.updateProjectionMatrix();

    const projected = worldPt.clone().project(this.activeCamera);
    if (
      !Number.isFinite(projected.x) ||
      !Number.isFinite(projected.y) ||
      !Number.isFinite(projected.z) ||
      projected.z < -1 ||
      projected.z > 1
    ) {
      return null;
    }

    const x = rect.left + (projected.x * 0.5 + 0.5) * rect.width;
    const y = rect.top + (-projected.y * 0.5 + 0.5) * rect.height;

    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
      return null;
    }

    return { x, y };
  }

  private projectWorldPointToLocalCanvas(
    worldPt: THREE.Vector3,
  ): { x: number; y: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    const projected = worldPt.clone().project(this.activeCamera);
    if (
      !Number.isFinite(projected.x) ||
      !Number.isFinite(projected.y) ||
      projected.z < -1 ||
      projected.z > 1
    ) {
      return null;
    }

    const x = (projected.x * 0.5 + 0.5) * rect.width;
    const y = (-projected.y * 0.5 + 0.5) * rect.height;
    if (x < 0 || x > rect.width || y < 0 || y > rect.height) {
      return null;
    }
    return { x, y };
  }

  public projectFaceToScreen(
    instanceId: string,
    faceId: string,
  ): { x: number; y: number } | null {
    if (!this.state) return null;
    const inst = this.state.instances.find((i) => i.id === instanceId);
    if (!inst) return null;
    const part = this.state.resolvePart(inst.partId);
    if (!part) return null;
    const face = part.faces.find((f) => f.id === faceId);
    if (!face) return null;

    const frame = getWorldFaceFrame(face, inst);
    return this.projectWorldPointToClient(
      new THREE.Vector3(frame.centroid.x, frame.centroid.y, frame.centroid.z),
    );
  }

  public projectInstanceToScreen(
    instanceId: string,
  ): { x: number; y: number } | null {
    if (!this.state) return null;
    const inst = this.state.instances.find((i) => i.id === instanceId);
    if (!inst) return null;

    return this.projectWorldPointToClient(
      new THREE.Vector3(inst.position[0], inst.position[1], inst.position[2]),
    );
  }

  public listFaces(
    instanceId: string,
  ): { id: string; normal: Vec3; centroid: Vec3 }[] {
    if (!this.state) return [];
    const inst = this.state.instances.find((i) => i.id === instanceId);
    if (!inst) return [];
    const part = this.state.resolvePart(inst.partId);
    if (!part) return [];

    return part.faces.map((face: Face) => {
      const frame = getWorldFaceFrame(face, inst);
      return {
        id: face.id,
        normal: frame.normal,
        centroid: frame.centroid,
      };
    });
  }

  private emitFaceBadges(force = false): void {
    if (!this.callbacks.onFaceBadgesChange || !this.state) return;
    const { facePickA, facePickB } = this.state;

    const projectBadge = (
      pick: FacePick | null,
    ): { x: number; y: number } | null => {
      if (!pick || !this.state) return null;
      const inst = this.state.instances.find((i) => i.id === pick.instanceId);
      if (!inst) return null;
      const part = this.state.resolvePart(inst.partId);
      if (!part) return null;
      const face = part.faces.find((f) => f.id === pick.faceId);
      if (!face) return null;

      const frame = getWorldFaceFrame(face, inst);
      const tip = new THREE.Vector3(
        frame.centroid.x + frame.normal.x * 5.8,
        frame.centroid.y + frame.normal.y * 5.8,
        frame.centroid.z + frame.normal.z * 5.8,
      );
      return this.projectWorldPointToLocalCanvas(tip);
    };

    const faceA = projectBadge(facePickA);
    const faceB = projectBadge(facePickB);
    const key = `${faceA ? `${Math.round(faceA.x)},${Math.round(faceA.y)}` : 'null'}|${faceB ? `${Math.round(faceB.x)},${Math.round(faceB.y)}` : 'null'}`;

    if (force || key !== this.lastBadgeKey) {
      this.lastBadgeKey = key;
      this.callbacks.onFaceBadgesChange({ faceA, faceB });
    }
  }

  // ---------------------------------------------------------------------------
  // Render Loop
  // ---------------------------------------------------------------------------

  private startLoop(): void {
    const renderFrame = () => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(renderFrame);
      this.orbitControls.update();
      this.renderer.render(this.scene, this.activeCamera);
      this.emitFaceBadges(false);
    };
    this.rafId = requestAnimationFrame(renderFrame);
  }
}
