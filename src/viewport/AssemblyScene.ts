import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import {
  resolveEdgeSignature,
  resolveFaceSignature,
} from '../assembly/constraints';
import { formatInches } from '../dsl/units';
import {
  computeAssemblyExplodeOffsets,
  extractPartEdges,
  getWorldEdgeFrame,
  getWorldFaceFrame,
} from '../geometry/alignment';
import { computeAssemblyInterferences } from '../geometry/interference';
import { measureFaces } from '../geometry/measurement';
import {
  buildFaceOverlayGeometry,
  buildPartEdgesGeometry,
  buildPartGeometry,
  buildPartGeometryWithPaints,
  collectCoplanarFaceIds,
} from '../geometry/meshBuilder';
import type { EdgePick, FacePick } from '../store/projectStore';
import type {
  AngleSnapSettings,
  AssemblyConstraint,
  AssemblyHealthIssue,
  AssemblyTool,
  CameraViewPreset,
  ConvexPart,
  Face,
  FacePaint,
  GridSnapSettings,
  PartEdge,
  PartInstance,
  PickMenuCandidate,
  ProjectionMode,
  SavedCamera3DState,
  Vec3,
} from '../types';
import { computeCameraPresetFrame } from './cameraPresets';
import {
  CAMERA_TRANSITION_DURATION_MS,
  computeLookNormalPose,
  createCameraTransition,
  evaluateCameraTransition,
  type CameraPose,
  type CameraTransitionState,
} from './cameraTransitions';
import {
  computeScreenDragPlaneNormal,
  computeScreenPlaneTargetPosition,
  getScreenDragPlaneLabel,
  type ScreenDragPlaneLabel,
} from './dragMath';
import {
  createOrbitPivotSphere,
  readOrbitPivotInfo,
  updateOrbitPivotSphere,
  type OrbitPivotInfo,
} from './orbitPivot';
import {
  BIRCH_PLYWOOD_HEX,
  BIRCH_PLYWOOD_TINT_HEX,
  createBirchPlywoodTexture,
  PINE_LUMBER_HEX,
  WoodPaintMaterialCache,
} from './woodTexture';

export interface AssemblySceneState {
  instances: PartInstance[];
  selectedInstanceId: string | null;
  activeTool: AssemblyTool | null;
  exploded: boolean;
  showOverallDimensions?: boolean;
  facePickA: FacePick | null;
  facePickB: FacePick | null;
  edgePickA: EdgePick | null;
  gridSnap: GridSnapSettings;
  angleSnap: AngleSnapSettings;
  paintColor?: string;
  paintTranslucency?: number;
  paintClearMode?: boolean;
  resolvePart: (partId: string) => ConvexPart | undefined;
  isPartOrphaned: (partId: string) => boolean;
}

export type OverallDimensionAxis = 'length' | 'width' | 'height';

export interface OverallDimensionLabel {
  axis: OverallDimensionAxis;
  value: number;
  screenX: number;
  screenY: number;
  visible: boolean;
}

export interface OverallDimensionsOverlay {
  size: {
    length: number;
    width: number;
    height: number;
  };
  labels: OverallDimensionLabel[];
}

export interface VerticalDragReadout {
  active: boolean;
  deltaY: number;
  worldY: number;
}

export interface ScreenDragReadout {
  active: boolean;
  planeLabel: ScreenDragPlaneLabel;
}

export interface FaceBadgePositions {
  faceA: { x: number; y: number } | null;
  faceB: { x: number; y: number } | null;
  edgeA: { x: number; y: number } | null;
  edgeB: { x: number; y: number } | null;
}

export interface PickMenuRequest {
  clientX: number;
  clientY: number;
  shiftKey: boolean;
  candidates: PickMenuCandidate[];
}

export interface AssemblySceneCallbacks {
  onSelectInstance: (instanceId: string | null) => void;
  onCancelCommand: () => void;
  onPickFace: (instanceId: string, faceId: string) => void;
  onPickEdge: (instanceId: string, edgeId: string) => void;
  onPaintFacePick?: (instanceId: string, faceId: string) => void;
  onPartFixPick?: (instanceId: string) => void;
  onPickMenuRequest?: (req: PickMenuRequest) => void;
  onPickMenuDismiss?: () => void;
  onTransformStart: () => void;
  onTransformUpdate: (
    instanceId: string,
    position: [number, number, number],
    quaternion: [number, number, number, number],
  ) => void;
  onVerticalDragChange?: (readout: VerticalDragReadout) => void;
  onScreenDragChange?: (readout: ScreenDragReadout) => void;
  onFaceBadgesChange?: (badges: FaceBadgePositions) => void;
  onOverallDimensionsChange?: (info: OverallDimensionsOverlay | null) => void;
  onCameraChange?: (state: SavedCamera3DState) => void;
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
  listEdges: (
    instanceId: string,
  ) => {
    id: string;
    start: Vec3;
    end: Vec3;
    midpoint: Vec3;
    direction: Vec3;
    length: number;
  }[];
  projectEdgeToScreen: (
    instanceId: string,
    edgeId: string,
  ) => { x: number; y: number } | null;
  getSelectedInstanceId: () => string | null;
  getHoveredInstanceId: () => string | null;
  getVisibleInstanceIds: () => string[];
  getInstanceRenderState: (instanceId: string) => {
    visible: boolean;
    transparent: boolean;
    opacity: number;
    depthWrite: boolean;
    castShadow: boolean;
    receiveShadow: boolean;
    edgeOpacity: number;
  } | null;
  getMeasurementHelperCount: () => number;
  getInterferenceCount: () => number;
  getProjectionMode: () => ProjectionMode;
  getCameraState: () => SavedCamera3DState;
  getCameraDirection: () => Vec3;
  getCameraTarget: () => Vec3;
  getCameraDistance: () => number;
  orbitBy: (dx: number, dy: number) => void;
  isCameraTransitioning: () => boolean;
  getOrbitPivotInfo: () => OrbitPivotInfo;
  isExploded: () => boolean;
  getDisplayedPosition: (instanceId: string) => Vec3 | null;
  isOverallDimensionsVisible: () => boolean;
  getOverallDimensionsHelperCount: () => number;
  getConstraintHighlightCount: () => number;
  getHealthHighlightCount: () => number;
  getPickMenuPreviewCount: () => number;
  queryPickMenuCandidatesAtClient: (
    clientX: number,
    clientY: number,
    shiftKey: boolean,
  ) => PickMenuCandidate[];
  getRenderedEdgeSegments: (
    instanceId: string,
  ) => Array<{ start: Vec3; end: Vec3 }>;
  getInstanceFacePaints: (
    instanceId: string,
  ) => Record<string, FacePaint> | undefined;
  getInstanceMaterialCount: (instanceId: string) => number;
  getActiveTool: () => AssemblyTool | null;
}

declare global {
  interface Window {
    __knifelineAssemblyTest?: AssemblyTestHelper;
  }
}

interface InstanceRenderEntry {
  instanceId: string;
  partRef: ConvexPart;
  isPlywood: boolean;
  paintSignature: string;
  paintPalette: FacePaint[];
  partEdges: PartEdge[];
  faceToEdgeIds: Map<string, string[]>;
  edgeToFaceIds: Map<string, string[]>;
  mesh: THREE.Mesh;
  edges: THREE.LineSegments;
  material: THREE.MeshStandardMaterial;
}

type DragMode = 'horizontal' | 'vertical' | 'screen';

interface DragState {
  instanceId: string;
  mode: DragMode;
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
  /** Unit screen-plane normal when mode === 'screen' */
  screenPlaneNormal: Vec3 | null;
  /** Latest pointer client coordinates for seamless Shift/Ctrl re-anchoring */
  lastClientX: number;
  lastClientY: number;
  /** Ensures at most one undo snapshot is pushed per drag gesture */
  snapshotPushed: boolean;
}

function resolveDragMode(shiftKey: boolean, ctrlKey: boolean): DragMode {
  if (shiftKey) return 'vertical';
  if (ctrlKey) return 'screen';
  return 'horizontal';
}

interface HoverFaceState {
  instanceId: string;
  faceId: string;
}

interface HoverEdgeState {
  instanceId: string;
  edgeId: string;
}

const EDGE_SNAP_PX = 14;
const EDGE_MATCH_EPS = 1e-4;
const EDGE_OVERLAY_LINEWIDTH_PX = 4;
const PICK_MENU_FACE_NEARBY_PX = 12;
const PICK_MENU_EDGE_NEARBY_PX = 14;
const PICK_MENU_MAX_CANDIDATES = 24;

const BG_COLOR = 0x14171c;
const PINE_COLOR = PINE_LUMBER_HEX;
const BIRCH_COLOR = BIRCH_PLYWOOD_HEX;
const BIRCH_TINT = BIRCH_PLYWOOD_TINT_HEX;
const ORPHAN_COLOR = 0xe08e45;
const EDGE_NORMAL_COLOR = 0x1e1a16;
const EDGE_SELECTED_COLOR = 0xe08e45;
const EDGE_ORPHAN_COLOR = 0xf59e0b;
const EDGE_HIDDEN_COLOR = 0xb0b8c8;
const AMBER_HEX = 0xe08e45;
const CYAN_HEX = 0x38bdf8;
const PICK_MENU_FACE_FILL_HEX = 0x38bdf8;
const PICK_MENU_FACE_EDGE_HEX = 0x7dd3fc;
const PICK_MENU_ARROW_HEX = 0xfbbf24;
const FIX_HIGHLIGHT_HEX = 0x10b981;
const INTERFERENCE_RED_HEX = 0xef4444;
const HEALTH_ERROR_HEX = 0xef4444;
const HEALTH_WARNING_HEX = 0xf59e0b;
const HEALTH_INFO_HEX = 0x38bdf8;

const GRAZING_RAY_Y_EPSILON = 0.05;
const TOP_DOWN_CAM_H_EPSILON = 1e-3;
const MAX_RAY_T = 3500;
const MAX_DRAG_DELTA = 300;
const CLICK_DRAG_THRESHOLD_PX = 5;

const NOOP_RAYCAST: THREE.Object3D['raycast'] = () => {};
const ZERO_OFFSET: Vec3 = { x: 0, y: 0, z: 0 };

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

function computeFacePaintsSignature(
  facePaints?: Record<string, FacePaint>,
): string {
  if (!facePaints) return '';
  const keys = Object.keys(facePaints);
  if (keys.length === 0) return '';
  keys.sort();
  let out = '';
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const p = facePaints[k];
    if (!p) continue;
    if (out.length > 0) out += ';';
    out += `${k}=${p.color.toLowerCase()}@${p.translucency.toFixed(3)}`;
  }
  return out;
}

function isFacePickTool(tool: AssemblyTool | null): boolean {
  return (
    tool === 'parallel' ||
    tool === 'mate' ||
    tool === 'flush' ||
    tool === 'measure' ||
    tool === 'paint' ||
    tool === 'look-normal'
  );
}

function formatCutDegrees(deg: number): string {
  const rounded = Math.round(Math.abs(deg) * 10) / 10;
  return `${rounded}°`;
}

function describeWorldNormalOrientation(
  normal: Vec3,
): 'Top' | 'Bottom' | 'Front' | 'Back' | 'Left' | 'Right' | 'Angled' {
  const ax = Math.abs(normal.x);
  const ay = Math.abs(normal.y);
  const az = Math.abs(normal.z);
  const threshold = 0.88;
  if (ay >= ax && ay >= az && ay >= threshold) {
    return normal.y >= 0 ? 'Top' : 'Bottom';
  }
  if (az >= ax && az >= ay && az >= threshold) {
    return normal.z >= 0 ? 'Front' : 'Back';
  }
  if (ax >= ay && ax >= az && ax >= threshold) {
    return normal.x >= 0 ? 'Right' : 'Left';
  }
  return 'Angled';
}

function buildPickMenuFaceLabel(face: Face, worldNormal: Vec3): string {
  const orient = describeWorldNormalOrientation(worldNormal);
  if (face.origin === 'cut' && face.cutMeta) {
    const meta = face.cutMeta;
    let cutDesc: string;
    if (meta.kind === 'dado' || meta.kind === 'groove' || meta.kind === 'cutout') {
      const roll = (((meta.rollDeg ?? 0) % 360) + 360) % 360;
      const depthAxisIsZ = roll === 90 || roll === 270;
      const isFloor = depthAxisIsZ
        ? Math.abs(face.normal.z) > 0.75
        : Math.abs(face.normal.y) > 0.75;
      const prefix =
        meta.kind === 'dado'
          ? 'Dado'
          : meta.kind === 'groove'
            ? 'Groove'
            : 'Cutout';
      cutDesc = `${prefix} ${isFloor ? 'floor' : 'wall'}`;
    } else if (meta.kind === 'rip') {
      cutDesc =
        Math.abs(meta.bevelDeg) > 0.05
          ? `Bevel ${formatCutDegrees(meta.bevelDeg)} rip`
          : 'Rip cut';
    } else {
      const hasMiter = Math.abs(meta.miterDeg) > 0.05;
      const hasBevel = Math.abs(meta.bevelDeg) > 0.05;
      if (hasMiter && hasBevel) {
        cutDesc = `Compound ${formatCutDegrees(meta.miterDeg)}/${formatCutDegrees(meta.bevelDeg)} cut`;
      } else if (hasMiter) {
        cutDesc = `Miter ${formatCutDegrees(meta.miterDeg)} cut`;
      } else if (hasBevel) {
        cutDesc = `Bevel ${formatCutDegrees(meta.bevelDeg)} cut`;
      } else {
        cutDesc = 'End cut';
      }
    }
    return orient === 'Angled' ? cutDesc : `${cutDesc} (${orient})`;
  }
  return `${orient} face`;
}

function buildPickMenuEdgeLabel(worldDir: Vec3, length: number): string {
  const lenLabel = formatInches(length, 16);
  const ax = Math.abs(worldDir.x);
  const ay = Math.abs(worldDir.y);
  const az = Math.abs(worldDir.z);
  const threshold = 0.94;
  if (ay >= ax && ay >= az && ay >= threshold) {
    return `Vertical edge · ${lenLabel}`;
  }
  if (ax >= ay && ax >= az && ax >= threshold) {
    return `Horizontal X · ${lenLabel}`;
  }
  if (az >= ax && az >= ay && az >= threshold) {
    return `Horizontal Z · ${lenLabel}`;
  }
  return `Angled edge · ${lenLabel}`;
}

function pointToSegment2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { distPx: number; t: number } {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  const t =
    lenSq > 1e-6
      ? clamp(((px - ax) * abx + (py - ay) * aby) / lenSq, 0, 1)
      : 0;
  const cx = ax + t * abx;
  const cy = ay + t * aby;
  return { distPx: Math.hypot(px - cx, py - cy), t };
}

function isPointInPolygon2D(
  px: number,
  py: number,
  poly: ReadonlyArray<{ x: number; y: number }>,
): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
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
  private constraintHighlightGroup: THREE.Group;
  private healthHighlightGroup: THREE.Group;
  private pickMenuPreviewGroup: THREE.Group;
  private interferenceGroup: THREE.Group;
  private measurementGroup: THREE.Group;
  private overallDimensionsGroup: THREE.Group;
  private helpersGroup: THREE.Group;
  private dropLine: THREE.Line;
  private dropMarker: THREE.Mesh;
  private orbitPivot: THREE.Mesh<
    THREE.SphereGeometry,
    THREE.MeshBasicMaterial
  >;

  private woodTexture: THREE.CanvasTexture | null;
  private birchTexture: THREE.CanvasTexture | null;
  private woodPaintCache = new WoodPaintMaterialCache({
    shading: 'standard',
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  private interferenceTexture: THREE.CanvasTexture | null;
  private normalEdgeMaterial: THREE.LineBasicMaterial;
  private orphanEdgeMaterial: THREE.LineBasicMaterial;
  private selectedEdgeMaterial: THREE.LineBasicMaterial;
  private hiddenWoodMaterial: THREE.MeshStandardMaterial;
  private hiddenPlywoodMaterial: THREE.MeshStandardMaterial;
  private hiddenEdgeMaterial: THREE.LineBasicMaterial;
  private interferenceCount = 0;
  private entries = new Map<string, InstanceRenderEntry>();
  private hiddenInstanceIds = new Set<string>();
  private hoveredInstanceId: string | null = null;
  private explodeOffsets = new Map<string, Vec3>();
  private state: AssemblySceneState | null = null;

  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();

  private dragState: DragState | null = null;
  private hoverFace: HoverFaceState | null = null;
  private hoverEdge: HoverEdgeState | null = null;
  private hoverFixInstanceId: string | null = null;
  private hoveredConstraint: AssemblyConstraint | null = null;
  private hoveredHealthIssue: AssemblyHealthIssue | null = null;
  private pickMenuPreviewCandidate: PickMenuCandidate | null = null;
  private rightClickDown: {
    x: number;
    y: number;
    shiftKey: boolean;
    active: boolean;
  } | null = null;
  private shiftHeld = false;
  private lastPointerPos: { x: number; y: number } | null = null;
  private emptyPointerDown: { x: number; y: number } | null = null;
  private idlePartPointerDown: { x: number; y: number; instanceId: string } | null = null;
  private isSyncingFromStore = false;
  private rotateSnapshotPushed = false;
  private hasInitialFramed = false;
  private cameraTransition: CameraTransitionState | null = null;

  private resizeObserver: ResizeObserver;
  private rafId: number | null = null;
  private disposed = false;
  private testHelper: AssemblyTestHelper;

  private lastBadgeKey = '';
  private showOverallDimensions = true;
  private overallSize: { length: number; width: number; height: number } | null =
    null;
  private overallLabelAnchors: Array<{
    axis: OverallDimensionAxis;
    value: number;
    worldMidpoint: THREE.Vector3;
  }> = [];
  private lastOverallDimsKey = '';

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
    this.birchTexture = createBirchPlywoodTexture({ repeatX: 0.045, repeatY: 0.045 });
    this.interferenceTexture = createInterferenceHatchTexture();

    this.normalEdgeMaterial = new THREE.LineBasicMaterial({
      color: EDGE_NORMAL_COLOR,
      transparent: true,
      opacity: 0.9,
      depthTest: true,
    });
    this.orphanEdgeMaterial = new THREE.LineBasicMaterial({
      color: EDGE_ORPHAN_COLOR,
      transparent: true,
      opacity: 0.9,
      depthTest: true,
    });
    // Selected part edges receive a small clip-space depth bias so collinear edges
    // shared with unselected parts never z-fight in Perspective or Orthographic views
    // while keeping depthTest enabled so nearer solid parts still occlude back edges.
    this.selectedEdgeMaterial = new THREE.LineBasicMaterial({
      color: EDGE_SELECTED_COLOR,
      transparent: true,
      opacity: 1,
      depthTest: true,
    });
    this.selectedEdgeMaterial.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <project_vertex>',
        '#include <project_vertex>\n\tgl_Position.z -= 0.0005 * gl_Position.w;',
      );
    };
    this.selectedEdgeMaterial.customProgramCacheKey = () =>
      'knifeline-selected-edge-depth-bias';

    // Dedicated shared 10% opacity translucent click-through ghost materials for hidden parts (`Y` / `Shift+Y`)
    this.hiddenWoodMaterial = new THREE.MeshStandardMaterial({
      color: PINE_COLOR,
      map: this.woodTexture ?? null,
      roughness: 0.82,
      metalness: 0.04,
      transparent: true,
      opacity: 0.1,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    this.hiddenPlywoodMaterial = new THREE.MeshStandardMaterial({
      color: this.birchTexture ? BIRCH_TINT : BIRCH_COLOR,
      map: this.birchTexture ?? null,
      roughness: 0.72,
      metalness: 0.03,
      transparent: true,
      opacity: 0.1,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    this.hiddenEdgeMaterial = new THREE.LineBasicMaterial({
      color: EDGE_HIDDEN_COLOR,
      transparent: true,
      opacity: 0.1,
      depthTest: true,
      depthWrite: false,
    });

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

    this.constraintHighlightGroup = new THREE.Group();
    this.constraintHighlightGroup.name = 'ConstraintHighlights';
    this.constraintHighlightGroup.renderOrder = 6;
    this.scene.add(this.constraintHighlightGroup);

    this.healthHighlightGroup = new THREE.Group();
    this.healthHighlightGroup.name = 'HealthHighlights';
    this.healthHighlightGroup.renderOrder = 7;
    this.scene.add(this.healthHighlightGroup);

    this.pickMenuPreviewGroup = new THREE.Group();
    this.pickMenuPreviewGroup.name = 'PickMenuPreview';
    this.pickMenuPreviewGroup.renderOrder = 8;
    this.scene.add(this.pickMenuPreviewGroup);

    this.interferenceGroup = new THREE.Group();
    this.interferenceGroup.name = 'InterferenceOverlays';
    this.scene.add(this.interferenceGroup);

    this.measurementGroup = new THREE.Group();
    this.measurementGroup.name = 'MeasurementHelpers';
    this.scene.add(this.measurementGroup);

    this.overallDimensionsGroup = new THREE.Group();
    this.overallDimensionsGroup.name = 'OverallDimensions';
    this.overallDimensionsGroup.renderOrder = 4;
    this.scene.add(this.overallDimensionsGroup);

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
    dom.addEventListener('pointerleave', this.handlePointerLeave);
    dom.addEventListener('contextmenu', this.handleContextMenu, { capture: true });
    dom.addEventListener('wheel', this.handleViewportWheel, { passive: true });
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerUp);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);

    // OrbitControls: Right-drag or Left-drag (on empty space / Alt+Left) to orbit, Middle to pan, Scroll to zoom
    this.orbitControls = new OrbitControls(this.activeCamera, dom);
    this.orbitControls.enableDamping = true;
    this.orbitControls.dampingFactor = 0.08;
    this.orbitControls.screenSpacePanning = true;
    this.orbitControls.minDistance = 6;
    this.orbitControls.maxDistance = 600;
    this.orbitControls.minZoom = 0.05;
    this.orbitControls.maxZoom = 20;
    // Allow orbiting below Y = 0 to pick underside faces, and allow true top-down preset (phi ~1e-3 rad)
    this.orbitControls.minPolarAngle = 1e-4;
    this.orbitControls.maxPolarAngle = Math.PI - 1e-4;
    this.orbitControls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.ROTATE,
    };
    this.orbitControls.target.set(0, 14, 0);
    this.orbitControls.update();
    this.orbitControls.addEventListener('start', this.handleOrbitControlsStart);
    this.orbitControls.addEventListener('end', this.handleOrbitControlsEnd);

    // Subtle non-raycastable translucent sphere at OrbitControls.target
    this.orbitPivot = createOrbitPivotSphere();
    this.scene.add(this.orbitPivot);
    this.updateOrbitPivot();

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
      listEdges: this.listEdges.bind(this),
      projectEdgeToScreen: this.projectEdgeToScreen.bind(this),
      getSelectedInstanceId: () => this.state?.selectedInstanceId ?? null,
      getHoveredInstanceId: () => this.getHoveredInstanceId(),
      getVisibleInstanceIds: () => this.getVisibleInstanceIds(),
      getInstanceRenderState: (instanceId: string) => {
        const entry = this.entries.get(instanceId);
        if (!entry) return null;
        const meshMat = Array.isArray(entry.mesh.material)
          ? entry.mesh.material[0]
          : entry.mesh.material;
        const edgeMat = Array.isArray(entry.edges.material)
          ? entry.edges.material[0]
          : entry.edges.material;
        return {
          visible: entry.mesh.visible,
          transparent: Boolean(meshMat?.transparent),
          opacity: typeof meshMat?.opacity === 'number' ? meshMat.opacity : 1,
          depthWrite: Boolean(meshMat?.depthWrite),
          castShadow: entry.mesh.castShadow,
          receiveShadow: entry.mesh.receiveShadow,
          edgeOpacity: typeof edgeMat?.opacity === 'number' ? edgeMat.opacity : 1,
        };
      },
      getMeasurementHelperCount: () => this.measurementGroup.children.length,
      getInterferenceCount: () => this.interferenceCount,
      getProjectionMode: () => this.projectionMode,
      getCameraState: this.getCameraState.bind(this),
      getCameraDirection: this.getCameraDirection.bind(this),
      getCameraTarget: () => ({
        x: cleanZero(this.orbitControls.target.x),
        y: cleanZero(this.orbitControls.target.y),
        z: cleanZero(this.orbitControls.target.z),
      }),
      getCameraDistance: this.getCameraDistance.bind(this),
      orbitBy: (dx: number, dy: number) => {
        this.cancelCameraTransition();
        const offset = this.activeCamera.position
          .clone()
          .sub(this.orbitControls.target);
        const spherical = new THREE.Spherical().setFromVector3(offset);
        spherical.theta += dx;
        spherical.phi = clamp(
          spherical.phi + dy,
          this.orbitControls.minPolarAngle,
          this.orbitControls.maxPolarAngle,
        );
        offset.setFromSpherical(spherical);
        this.activeCamera.position
          .copy(this.orbitControls.target)
          .add(offset);
        this.orbitControls.update();
        this.activeCamera.updateMatrixWorld(true);
        this.updateOrbitPivot();
        this.emitFaceBadges(true);
        this.emitOverallDimensions(true);
        this.emitCameraChange();
      },
      isCameraTransitioning: () => this.cameraTransition !== null,
      getOrbitPivotInfo: () => readOrbitPivotInfo(this.orbitPivot),
      isExploded: () => Boolean(this.state?.exploded),
      getDisplayedPosition: this.getDisplayedPosition.bind(this),
      isOverallDimensionsVisible: () =>
        this.showOverallDimensions &&
        this.overallDimensionsGroup.visible &&
        this.overallDimensionsGroup.children.length > 0,
      getOverallDimensionsHelperCount: () =>
        this.overallDimensionsGroup.visible
          ? this.overallDimensionsGroup.children.length
          : 0,
      getConstraintHighlightCount: () =>
        this.constraintHighlightGroup.children.length,
      getHealthHighlightCount: () => this.healthHighlightGroup.children.length,
      getPickMenuPreviewCount: () => this.getPickMenuPreviewCount(),
      queryPickMenuCandidatesAtClient: (
        clientX: number,
        clientY: number,
        shiftKey: boolean,
      ) => this.queryPickMenuCandidatesAtClient(clientX, clientY, shiftKey),
      getRenderedEdgeSegments: (instanceId: string) => {
        const entry = this.entries.get(instanceId);
        if (!entry) return [];
        entry.mesh.updateMatrixWorld(true);
        const pos = entry.edges.geometry.getAttribute('position');
        if (!pos) return [];
        const out: Array<{ start: Vec3; end: Vec3 }> = [];
        const vA = new THREE.Vector3();
        const vB = new THREE.Vector3();
        for (let i = 0; i + 1 < pos.count; i += 2) {
          vA.fromBufferAttribute(pos, i).applyMatrix4(entry.mesh.matrixWorld);
          vB.fromBufferAttribute(pos, i + 1).applyMatrix4(entry.mesh.matrixWorld);
          out.push({
            start: { x: vA.x, y: vA.y, z: vA.z },
            end: { x: vB.x, y: vB.y, z: vB.z },
          });
        }
        return out;
      },
      getInstanceFacePaints: (instanceId: string) => {
        const inst = this.state?.instances.find((i) => i.id === instanceId);
        if (!inst?.facePaints) return undefined;
        const copy: Record<string, FacePaint> = {};
        for (const [k, v] of Object.entries(inst.facePaints)) {
          copy[k] = { color: v.color, translucency: v.translucency };
        }
        return copy;
      },
      getInstanceMaterialCount: (instanceId: string) => {
        const entry = this.entries.get(instanceId);
        if (!entry) return 0;
        return Array.isArray(entry.mesh.material)
          ? entry.mesh.material.length
          : 1;
      },
      getActiveTool: () => this.state?.activeTool ?? null,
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
    const prevExploded = this.state?.exploded ?? false;
    this.state = nextState;
    if (nextState.showOverallDimensions !== undefined) {
      this.showOverallDimensions = nextState.showOverallDimensions;
    }

    if (this.dragState && nextState.activeTool !== 'move') {
      this.endActiveDrag(false);
    }

    const explodedToggled = prevExploded !== nextState.exploded;
    if (
      explodedToggled ||
      (!this.dragState && !this.transformControls.dragging)
    ) {
      this.recomputeExplodeOffsets(nextState);
    }

    const activeIds = new Set<string>();

    for (const inst of nextState.instances) {
      const part = nextState.resolvePart(inst.partId);
      if (!part) continue;
      activeIds.add(inst.id);

      const isSelected = nextState.selectedInstanceId === inst.id;
      const isOrphaned = nextState.isPartOrphaned(inst.partId);
      const isHidden = this.hiddenInstanceIds.has(inst.id);

      const nextPaintSig = computeFacePaintsSignature(inst.facePaints);
      let entry = this.entries.get(inst.id);
      if (!entry || entry.partRef !== part) {
        if (entry) {
          this.disposeEntry(entry);
        }
        entry = this.createEntry(inst, part);
        this.entries.set(inst.id, entry);
        this.partsGroup.add(entry.mesh);
      } else if (entry.paintSignature !== nextPaintSig) {
        const { geometry, triangleToFaceId, paintPalette } =
          buildPartGeometryWithPaints(part, inst.facePaints);
        const oldGeo = entry.mesh.geometry;
        entry.mesh.geometry = geometry;
        oldGeo.dispose();
        entry.mesh.userData.triangleToFaceId = triangleToFaceId;
        entry.paintPalette = paintPalette;
        entry.paintSignature = nextPaintSig;
      }

      // Sync transform at displayed (exploded or assembled) position
      const off = this.getExplodeOffset(inst.id);
      entry.mesh.position.set(
        inst.position[0] + off.x,
        inst.position[1] + off.y,
        inst.position[2] + off.z,
      );
      entry.mesh.quaternion.set(
        inst.quaternion[0],
        inst.quaternion[1],
        inst.quaternion[2],
        inst.quaternion[3],
      );
      // Hidden parts stay visible as 10% opacity click-through ghosts
      entry.mesh.visible = true;
      entry.mesh.updateMatrixWorld(true);

      // Sync visual state (normal / selected / orphaned / hidden ghost)
      this.applyEntryAppearance(entry, isSelected, isOrphaned, isHidden);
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

    if (
      this.hoveredInstanceId &&
      (!activeIds.has(this.hoveredInstanceId) ||
        this.hiddenInstanceIds.has(this.hoveredInstanceId))
    ) {
      this.hoveredInstanceId = null;
    }

    // Sync rotate gizmo attachment & angle snap
    this.syncTransformControls(nextState);

    // Clear hover if leaving face/edge-picking tools or fix tool
    if (nextState.activeTool !== 'fix') {
      this.hoverFixInstanceId = null;
    }
    if (!isFacePickTool(nextState.activeTool)) {
      this.hoverFace = null;
      this.hoverEdge = null;
    } else if (nextState.activeTool !== 'mate') {
      this.hoverEdge = null;
    } else if (nextState.edgePickA !== null) {
      this.hoverFace = null;
      if (
        !this.shiftHeld ||
        this.hoverEdge?.instanceId === nextState.edgePickA.instanceId
      ) {
        this.hoverEdge = null;
      }
    } else if (nextState.facePickA !== null) {
      this.hoverEdge = null;
    } else if (!this.shiftHeld) {
      this.hoverEdge = null;
    } else {
      this.hoverFace = null;
    }

    // Sync Face A / Face B / hover overlays, constraint hover highlight, health hover highlight, pick-menu preview, always-on interference overlay, 3D measurement line, and overall dimensions
    this.rebuildFaceOverlays();
    this.rebuildConstraintHighlight();
    this.rebuildHealthHighlight();
    if (this.pickMenuPreviewCandidate) {
      this.rebuildPickMenuPreview();
    }
    this.rebuildInterferenceOverlays();
    this.rebuildMeasurementVisuals();
    this.rebuildOverallDimensions();

    if (!this.hasInitialFramed && this.entries.size > 0) {
      this.hasInitialFramed = true;
      this.resetView({ animate: false, silent: true });
    }

    this.isSyncingFromStore = false;
    this.emitFaceBadges(true);
    this.emitOverallDimensions(true);
  }

  public setHiddenInstanceIds(ids: readonly string[]): void {
    if (this.disposed) return;
    const nextSet = new Set(ids);
    let changed = nextSet.size !== this.hiddenInstanceIds.size;
    if (!changed) {
      for (const id of nextSet) {
        if (!this.hiddenInstanceIds.has(id)) {
          changed = true;
          break;
        }
      }
    }
    this.hiddenInstanceIds = nextSet;

    let appearanceChanged = false;
    for (const [id, entry] of this.entries.entries()) {
      const isHidden = this.hiddenInstanceIds.has(id);
      entry.mesh.visible = true;
      const isCurrentlyHidden =
        entry.mesh.material === this.hiddenWoodMaterial ||
        entry.mesh.material === this.hiddenPlywoodMaterial;
      if (isCurrentlyHidden !== isHidden) {
        appearanceChanged = true;
      }
      const isSelected = this.state?.selectedInstanceId === id;
      const partId = entry.mesh.userData.partId as string | undefined;
      const isOrphaned =
        partId && this.state ? this.state.isPartOrphaned(partId) : false;
      this.applyEntryAppearance(entry, isSelected, isOrphaned, isHidden);
    }

    if (!changed && !appearanceChanged) return;

    if (
      this.dragState &&
      this.hiddenInstanceIds.has(this.dragState.instanceId)
    ) {
      this.endActiveDrag(false);
    }

    if (
      this.idlePartPointerDown &&
      this.hiddenInstanceIds.has(this.idlePartPointerDown.instanceId)
    ) {
      this.idlePartPointerDown = null;
    }

    if (
      this.hoveredInstanceId &&
      this.hiddenInstanceIds.has(this.hoveredInstanceId)
    ) {
      this.hoveredInstanceId = null;
    }
    if (
      this.hoverFixInstanceId &&
      this.hiddenInstanceIds.has(this.hoverFixInstanceId)
    ) {
      this.hoverFixInstanceId = null;
    }
    if (
      this.hoverFace &&
      this.hiddenInstanceIds.has(this.hoverFace.instanceId)
    ) {
      this.hoverFace = null;
    }
    if (
      this.hoverEdge &&
      this.hiddenInstanceIds.has(this.hoverEdge.instanceId)
    ) {
      this.hoverEdge = null;
    }

    if (this.state) {
      this.syncTransformControls(this.state);
    }

    // Immediately re-raycast at the last pointer position so tapping `Y` again
    // without moving the mouse peels away the next visible part behind it.
    if (this.lastPointerPos && !this.dragState) {
      this.updateHoverAtClientPoint(
        this.lastPointerPos.x,
        this.lastPointerPos.y,
      );
    }

    this.rebuildFaceOverlays();
    this.emitFaceBadges(true);
    this.renderer.render(this.scene, this.activeCamera);
  }

  public getHoveredInstanceId(): string | null {
    return this.hoveredInstanceId;
  }

  public getVisibleInstanceIds(): string[] {
    const visible: string[] = [];
    for (const [id, entry] of this.entries.entries()) {
      if (entry.mesh.visible && !this.hiddenInstanceIds.has(id)) {
        visible.push(id);
      }
    }
    return visible;
  }

  public setShowOverallDimensions(show: boolean): void {
    if (this.disposed) return;
    if (this.showOverallDimensions === show) {
      this.overallDimensionsGroup.visible =
        this.showOverallDimensions && this.overallLabelAnchors.length > 0;
      this.emitOverallDimensions(true);
      return;
    }
    this.showOverallDimensions = show;
    this.rebuildOverallDimensions();
    this.emitOverallDimensions(true);
  }

  public setConstraintHighlight(constraint: AssemblyConstraint | null): void {
    if (this.disposed) return;
    this.hoveredConstraint = constraint;
    this.rebuildConstraintHighlight();
  }

  public setHealthHighlight(issue: AssemblyHealthIssue | null): void {
    if (this.disposed) return;
    this.hoveredHealthIssue = issue;
    this.rebuildHealthHighlight();
  }

  public setPickMenuPreview(candidate: PickMenuCandidate | null): void {
    if (this.disposed) return;
    this.pickMenuPreviewCandidate = candidate;
    this.rebuildPickMenuPreview();
  }

  public getPickMenuPreviewCount(): number {
    return this.pickMenuPreviewGroup.children.length;
  }

  public getProjectionMode(): ProjectionMode {
    return this.projectionMode;
  }

  public setProjectionMode(mode: ProjectionMode): void {
    if (this.disposed || mode === this.projectionMode) return;
    this.cancelCameraTransition();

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
    this.updateOrbitPivot();
    this.emitFaceBadges(true);
    this.emitOverallDimensions(true);
    this.emitCameraChange();
  }

  public getCameraState(): SavedCamera3DState {
    const cam = this.activeCamera;
    const saved: SavedCamera3DState = {
      position: [
        cleanZero(cam.position.x),
        cleanZero(cam.position.y),
        cleanZero(cam.position.z),
      ],
      target: [
        cleanZero(this.orbitControls.target.x),
        cleanZero(this.orbitControls.target.y),
        cleanZero(this.orbitControls.target.z),
      ],
      projection: this.projectionMode,
    };
    if (this.projectionMode === 'orthographic') {
      saved.orthoHalfHeight =
        (this.orthoCamera.top - this.orthoCamera.bottom) /
        (2 * Math.max(this.orthoCamera.zoom, 1e-4));
    }
    return saved;
  }

  public restoreCameraState(state: SavedCamera3DState): void {
    if (this.disposed) return;
    this.cancelCameraTransition();

    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    const aspect = width / height;
    const fovRad = THREE.MathUtils.degToRad(this.perspCamera.fov);
    const tanHalfFov = Math.tan(fovRad / 2);

    const target = new THREE.Vector3(
      state.target[0],
      state.target[1],
      state.target[2],
    );
    const camPos = new THREE.Vector3(
      state.position[0],
      state.position[1],
      state.position[2],
    );
    const dist = Math.max(1e-3, camPos.distanceTo(target));
    const halfH =
      state.orthoHalfHeight !== undefined &&
      Number.isFinite(state.orthoHalfHeight) &&
      state.orthoHalfHeight > 0
        ? state.orthoHalfHeight
        : dist * tanHalfFov;
    const halfW = halfH * aspect;

    const prevDamping = this.orbitControls.enableDamping;
    this.orbitControls.enableDamping = false;
    this.orbitControls.update();

    this.perspCamera.up.set(0, 1, 0);
    this.perspCamera.position.copy(camPos);
    this.perspCamera.aspect = aspect;
    this.perspCamera.zoom = 1;
    this.perspCamera.lookAt(target);
    this.perspCamera.updateProjectionMatrix();

    this.orthoCamera.up.set(0, 1, 0);
    this.orthoCamera.position.copy(camPos);
    this.orthoCamera.left = -halfW;
    this.orthoCamera.right = halfW;
    this.orthoCamera.top = halfH;
    this.orthoCamera.bottom = -halfH;
    this.orthoCamera.zoom = 1;
    this.orthoCamera.lookAt(target);
    this.orthoCamera.updateProjectionMatrix();

    const nextMode: ProjectionMode =
      state.projection === 'orthographic' ? 'orthographic' : 'perspective';
    this.projectionMode = nextMode;
    this.activeCamera =
      nextMode === 'orthographic' ? this.orthoCamera : this.perspCamera;

    this.orbitControls.object = this.activeCamera;
    this.orbitControls.target.copy(target);
    this.orbitControls.update();
    this.orbitControls.enableDamping = prevDamping;

    this.transformControls.camera = this.activeCamera;
    this.activeCamera.updateMatrixWorld(true);
    this.hasInitialFramed = true;
    this.updateOrbitPivot();
    this.emitFaceBadges(true);
    this.emitOverallDimensions(true);
    this.renderer.render(this.scene, this.activeCamera);
  }

  public clearInitialFramed(): void {
    this.hasInitialFramed = false;
  }

  public resetView(options?: { animate?: boolean; silent?: boolean }): void {
    if (this.disposed) return;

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
    const halfH = dist * Math.tan(fovRad / 2);

    const endPose: CameraPose = {
      target: center,
      direction: dir,
      distance: dist,
      orthoHalfHeight: halfH,
    };

    if (options?.animate === false) {
      this.cancelCameraTransition();
      this.applyCameraPose(endPose);
      this.renderer.render(this.scene, this.activeCamera);
      this.emitFaceBadges(true);
      this.emitOverallDimensions(true);
      if (!options.silent) {
        this.emitCameraChange();
      }
    } else {
      this.startCameraTransition(endPose);
    }
  }

  /**
   * Transitions (300ms cubic ease-out, or instant when animate === false) the camera
   * to Top (+Y), Front (+Z), or Right (+X) framing the entire currently displayed
   * assembly (including active Explode offsets) via 8-corner view-space projection
   * in both Perspective and Orthographic modes.
   */
  public setCameraPreset(
    preset: CameraViewPreset,
    options?: { animate?: boolean; silent?: boolean },
  ): void {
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

    const frame = computeCameraPresetFrame({
      preset,
      box,
      aspect,
      fovDeg: this.perspCamera.fov,
      padding: 1.24,
      minDistance: Math.max(this.orbitControls.minDistance, 18),
      maxDistance: this.orbitControls.maxDistance,
      minOrthoHalfHeight: 6,
    });

    const endPose: CameraPose = {
      target: frame.center.clone(),
      direction: frame.viewDir.clone().normalize(),
      distance:
        this.projectionMode === 'orthographic'
          ? frame.orthoDistance
          : frame.perspDistance,
      orthoHalfHeight: frame.orthoHalfHeight,
    };

    if (options?.animate === false) {
      this.cancelCameraTransition();
      this.applyCameraPose(endPose);
      this.renderer.render(this.scene, this.activeCamera);
      this.emitFaceBadges(true);
      this.emitOverallDimensions(true);
      if (!options.silent) {
        this.emitCameraChange();
      }
    } else {
      this.startCameraTransition(endPose);
    }
  }

  /**
   * Smoothly transitions (300ms cubic ease-out) the camera to look straight onto
   * the picked logical face: targets the picked part's displayed world center
   * (accounting for active Explode offsets), aligns camera direction to the face's
   * world outward normal (with horizontal-face gimbal guard), and strictly retains
   * both current camera distance and effective orthographic frustum half-height.
   */
  public lookNormalToFace(instanceId: string, faceId: string): boolean {
    if (this.disposed || !this.state) return false;
    const inst = this.state.instances.find((i) => i.id === instanceId);
    if (!inst) return false;
    const part = this.state.resolvePart(inst.partId);
    if (!part) return false;
    const face = part.faces.find((f) => f.id === faceId);
    if (!face) return false;

    const displayInst = this.getDisplayedInstance(inst);
    const frame = getWorldFaceFrame(face, displayInst);
    const startPose = this.captureCurrentCameraPose();
    const endPose = computeLookNormalPose(
      {
        x: displayInst.position[0],
        y: displayInst.position[1],
        z: displayInst.position[2],
      },
      frame.normal,
      startPose.distance,
      startPose.orthoHalfHeight,
    );

    this.hoverFace = null;
    this.startCameraTransition(endPose, startPose);
    return true;
  }

  private readonly cancelCameraTransition = (): void => {
    this.cameraTransition = null;
  };

  private readonly handleViewportWheel = (): void => {
    this.cancelCameraTransition();
    this.callbacks.onPickMenuDismiss?.();
  };

  private readonly handleOrbitControlsStart = (): void => {
    this.cancelCameraTransition();
    this.callbacks.onPickMenuDismiss?.();
  };

  private readonly handleOrbitControlsEnd = (): void => {
    this.emitCameraChange();
  };

  private emitCameraChange(): void {
    if (this.disposed) return;
    this.callbacks.onCameraChange?.(this.getCameraState());
  }

  private captureCurrentCameraPose(): CameraPose {
    const target = this.orbitControls.target.clone();
    const offset = this.activeCamera.position.clone().sub(target);
    const distance = Math.max(1e-3, offset.length());
    const direction =
      offset.lengthSq() >= 1e-12
        ? offset.normalize()
        : new THREE.Vector3(0, 0, 1);
    const fovRad = THREE.MathUtils.degToRad(this.perspCamera.fov);
    const tanHalfFov = Math.tan(fovRad / 2);
    const orthoHalfHeight =
      this.projectionMode === 'orthographic'
        ? (this.orthoCamera.top - this.orthoCamera.bottom) /
          (2 * Math.max(this.orthoCamera.zoom, 1e-4))
        : (distance * tanHalfFov) / Math.max(this.perspCamera.zoom, 1e-4);

    return { target, direction, distance, orthoHalfHeight };
  }

  private startCameraTransition(
    endPose: CameraPose,
    startPose?: CameraPose,
  ): void {
    const from = startPose ?? this.captureCurrentCameraPose();
    this.cameraTransition = createCameraTransition(
      from,
      endPose,
      performance.now(),
      CAMERA_TRANSITION_DURATION_MS,
    );
  }

  private applyCameraPose(pose: {
    target: THREE.Vector3;
    direction: THREE.Vector3;
    distance: number;
    orthoHalfHeight?: number;
  }): void {
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    const aspect = width / height;
    const fovRad = THREE.MathUtils.degToRad(this.perspCamera.fov);
    const tanHalfFov = Math.tan(fovRad / 2);

    const dir = pose.direction.clone().normalize();
    const safeDir =
      Math.hypot(dir.x, dir.z) < 1e-4
        ? new THREE.Vector3(0, dir.y >= 0 ? 1 : -1, 1e-4).normalize()
        : dir;
    const camPos = pose.target.clone().addScaledVector(safeDir, pose.distance);

    // Flush any in-flight OrbitControls damping inertia before positioning cameras
    const prevDamping = this.orbitControls.enableDamping;
    this.orbitControls.enableDamping = false;
    this.orbitControls.update();

    // Sync PerspectiveCamera
    this.perspCamera.up.set(0, 1, 0);
    this.perspCamera.position.copy(camPos);
    this.perspCamera.aspect = aspect;
    this.perspCamera.zoom = 1;
    this.perspCamera.lookAt(pose.target);
    this.perspCamera.updateProjectionMatrix();

    // Sync OrthographicCamera preserving effective frustum half-height with zoom = 1
    const halfH = pose.orthoHalfHeight ?? pose.distance * tanHalfFov;
    const halfW = halfH * aspect;
    this.orthoCamera.up.set(0, 1, 0);
    this.orthoCamera.position.copy(camPos);
    this.orthoCamera.left = -halfW;
    this.orthoCamera.right = halfW;
    this.orthoCamera.top = halfH;
    this.orthoCamera.bottom = -halfH;
    this.orthoCamera.zoom = 1;
    this.orthoCamera.lookAt(pose.target);
    this.orthoCamera.updateProjectionMatrix();

    this.orbitControls.target.copy(pose.target);
    this.orbitControls.update();
    this.orbitControls.enableDamping = prevDamping;

    this.activeCamera.updateMatrixWorld(true);
    this.updateOrbitPivot();
  }

  /**
   * Returns the current distance between the active camera and OrbitControls.target.
   */
  public getCameraDistance(): number {
    return cleanZero(
      this.activeCamera.position.distanceTo(this.orbitControls.target),
    );
  }

  /**
   * Returns the unit vector pointing from OrbitControls.target toward the active camera.
   */
  public getCameraDirection(): Vec3 {
    const dir = this.activeCamera.position
      .clone()
      .sub(this.orbitControls.target);
    if (dir.lengthSq() < 1e-12) {
      return { x: 0, y: 0, z: 1 };
    }
    dir.normalize();
    return {
      x: cleanZero(dir.x),
      y: cleanZero(dir.y),
      z: cleanZero(dir.z),
    };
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
    this.overlaysGroup.traverse((node) => {
      if (node instanceof LineSegments2 && node.material instanceof LineMaterial) {
        node.material.resolution.set(width, height);
      }
    });
    this.constraintHighlightGroup.traverse((node) => {
      if (node instanceof LineSegments2 && node.material instanceof LineMaterial) {
        node.material.resolution.set(width, height);
      }
    });
    this.healthHighlightGroup.traverse((node) => {
      if (node instanceof LineSegments2 && node.material instanceof LineMaterial) {
        node.material.resolution.set(width, height);
      }
    });
    this.pickMenuPreviewGroup.traverse((node) => {
      if (node instanceof LineSegments2 && node.material instanceof LineMaterial) {
        node.material.resolution.set(width, height);
      }
    });
    this.emitFaceBadges(true);
    this.emitOverallDimensions(true);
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
    dom.removeEventListener('pointerleave', this.handlePointerLeave);
    dom.removeEventListener('contextmenu', this.handleContextMenu, {
      capture: true,
    });
    dom.removeEventListener('wheel', this.handleViewportWheel);
    this.orbitControls.removeEventListener('start', this.handleOrbitControlsStart);
    this.orbitControls.removeEventListener('end', this.handleOrbitControlsEnd);
    this.cancelCameraTransition();
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerUp);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);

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
    this.clearConstraintHighlightGroup();
    this.clearHealthHighlightGroup();
    this.clearPickMenuPreviewGroup();
    this.clearInterferenceGroup();
    this.clearMeasurementGroup();
    this.clearOverallDimensionsGroup();

    this.dropLine.geometry.dispose();
    (this.dropLine.material as THREE.Material).dispose();
    this.dropMarker.geometry.dispose();
    (this.dropMarker.material as THREE.Material).dispose();
    this.orbitPivot.geometry.dispose();
    this.orbitPivot.material.dispose();

    this.normalEdgeMaterial.dispose();
    this.orphanEdgeMaterial.dispose();
    this.selectedEdgeMaterial.dispose();
    this.hiddenWoodMaterial.dispose();
    this.hiddenPlywoodMaterial.dispose();
    this.hiddenEdgeMaterial.dispose();

    if (this.woodTexture) {
      this.woodTexture.dispose();
      this.woodTexture = null;
    }

    if (this.birchTexture) {
      this.birchTexture.dispose();
      this.birchTexture = null;
    }

    this.woodPaintCache.dispose();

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
    const paintSignature = computeFacePaintsSignature(inst.facePaints);
    const { geometry, triangleToFaceId, paintPalette } =
      buildPartGeometryWithPaints(part, inst.facePaints);
    const isPlywood = part.stockProfile.material === 'plywood';
    const baseHex = isPlywood
      ? this.birchTexture
        ? BIRCH_TINT
        : BIRCH_COLOR
      : PINE_COLOR;
    const material = new THREE.MeshStandardMaterial({
      color: baseHex,
      map: isPlywood ? (this.birchTexture ?? null) : (this.woodTexture ?? null),
      roughness: isPlywood ? 0.62 : 0.72,
      metalness: isPlywood ? 0.03 : 0.04,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.instanceId = inst.id;
    mesh.userData.partId = part.id;
    mesh.userData.triangleToFaceId = triangleToFaceId;

    const edgeGeometry = buildPartEdgesGeometry(part, 15);
    const edges = new THREE.LineSegments(edgeGeometry, this.normalEdgeMaterial);
    edges.raycast = NOOP_RAYCAST;
    edges.renderOrder = 1;
    mesh.add(edges);

    const partEdges = extractPartEdges(part);
    const faceToEdgeIds = new Map<string, string[]>();
    const edgeToFaceIds = new Map<string, string[]>();
    for (const edge of partEdges) {
      edgeToFaceIds.set(edge.id, []);
    }
    const edgeMatchEpsSq = EDGE_MATCH_EPS * EDGE_MATCH_EPS;
    for (const face of part.faces) {
      const ids: string[] = [];
      const verts = face.vertices;
      const n = verts.length;
      for (let i = 0; i < n; i++) {
        const v0 = verts[i];
        const v1 = verts[(i + 1) % n];
        for (const edge of partEdges) {
          const rel0x = v0.x - edge.start.x;
          const rel0y = v0.y - edge.start.y;
          const rel0z = v0.z - edge.start.z;
          const t0 =
            rel0x * edge.direction.x +
            rel0y * edge.direction.y +
            rel0z * edge.direction.z;
          const perp0Sq =
            (rel0x - t0 * edge.direction.x) ** 2 +
            (rel0y - t0 * edge.direction.y) ** 2 +
            (rel0z - t0 * edge.direction.z) ** 2;
          if (perp0Sq > edgeMatchEpsSq) continue;

          const rel1x = v1.x - edge.start.x;
          const rel1y = v1.y - edge.start.y;
          const rel1z = v1.z - edge.start.z;
          const t1 =
            rel1x * edge.direction.x +
            rel1y * edge.direction.y +
            rel1z * edge.direction.z;
          const perp1Sq =
            (rel1x - t1 * edge.direction.x) ** 2 +
            (rel1y - t1 * edge.direction.y) ** 2 +
            (rel1z - t1 * edge.direction.z) ** 2;
          if (perp1Sq > edgeMatchEpsSq) continue;

          const overlapMin = Math.max(0, Math.min(t0, t1));
          const overlapMax = Math.min(edge.length, Math.max(t0, t1));
          if (overlapMax - overlapMin > EDGE_MATCH_EPS) {
            if (!ids.includes(edge.id)) {
              ids.push(edge.id);
            }
            const adjFaces = edgeToFaceIds.get(edge.id)!;
            if (!adjFaces.includes(face.id)) {
              adjFaces.push(face.id);
            }
          }
        }
      }
      faceToEdgeIds.set(face.id, ids);
    }

    return {
      instanceId: inst.id,
      partRef: part,
      isPlywood,
      paintSignature,
      paintPalette,
      partEdges,
      faceToEdgeIds,
      edgeToFaceIds,
      mesh,
      edges,
      material,
    };
  }

  private applyEntryAppearance(
    entry: InstanceRenderEntry,
    isSelected: boolean,
    isOrphaned: boolean,
    isHidden: boolean,
  ): void {
    if (isHidden) {
      entry.mesh.material = entry.isPlywood
        ? this.hiddenPlywoodMaterial
        : this.hiddenWoodMaterial;
      entry.mesh.castShadow = false;
      entry.mesh.receiveShadow = false;
      entry.mesh.renderOrder = 2;
      entry.edges.material = this.hiddenEdgeMaterial;
      entry.edges.renderOrder = 3;
      return;
    }

    entry.mesh.castShadow = true;
    entry.mesh.receiveShadow = true;
    entry.mesh.renderOrder = 0;

    const baseColorHex = entry.isPlywood
      ? this.birchTexture
        ? BIRCH_TINT
        : BIRCH_COLOR
      : PINE_COLOR;

    if (isOrphaned) {
      entry.material.color.setHex(ORPHAN_COLOR);
      entry.material.emissive.setHex(isSelected ? 0x6b3a0c : 0x3b1f06);
      entry.material.emissiveIntensity = isSelected ? 0.45 : 0.25;
      entry.edges.material = isSelected
        ? this.selectedEdgeMaterial
        : this.orphanEdgeMaterial;
      entry.edges.renderOrder = isSelected ? 5 : 1;
      entry.mesh.material = entry.material;
    } else {
      if (isSelected) {
        entry.material.color.setHex(baseColorHex);
        entry.material.emissive.setHex(0x4a290a);
        entry.material.emissiveIntensity = 0.32;
        entry.edges.material = this.selectedEdgeMaterial;
        entry.edges.renderOrder = 5;
      } else {
        entry.material.color.setHex(baseColorHex);
        entry.material.emissive.setHex(0x000000);
        entry.material.emissiveIntensity = 0;
        entry.edges.material = this.normalEdgeMaterial;
        entry.edges.renderOrder = 1;
      }

      if (entry.paintPalette.length > 0) {
        const baseKind = entry.isPlywood ? 'plywood' : 'lumber';
        const materials: THREE.Material[] = [entry.material];
        for (let i = 0; i < entry.paintPalette.length; i++) {
          const p = entry.paintPalette[i];
          materials.push(
            this.woodPaintCache.getMaterial(
              baseKind,
              p.color,
              p.translucency,
              isSelected,
            ),
          );
        }
        entry.mesh.material = materials;
      } else {
        entry.mesh.material = entry.material;
      }
    }
  }

  private disposeEntry(entry: InstanceRenderEntry): void {
    this.partsGroup.remove(entry.mesh);
    entry.edges.geometry.dispose();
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
      state.activeTool === 'rotate' &&
      state.selectedInstanceId !== null &&
      !this.hiddenInstanceIds.has(state.selectedInstanceId);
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

  private clearConstraintHighlightGroup(): void {
    while (this.constraintHighlightGroup.children.length > 0) {
      const child = this.constraintHighlightGroup.children[0];
      this.constraintHighlightGroup.remove(child);
      this.disposeObject3D(child);
    }
  }

  private clearHealthHighlightGroup(): void {
    while (this.healthHighlightGroup.children.length > 0) {
      const child = this.healthHighlightGroup.children[0];
      this.healthHighlightGroup.remove(child);
      this.disposeObject3D(child);
    }
  }

  private clearPickMenuPreviewGroup(): void {
    while (this.pickMenuPreviewGroup.children.length > 0) {
      const child = this.pickMenuPreviewGroup.children[0];
      this.pickMenuPreviewGroup.remove(child);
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

  private clearOverallDimensionsGroup(): void {
    while (this.overallDimensionsGroup.children.length > 0) {
      const child = this.overallDimensionsGroup.children[0];
      this.overallDimensionsGroup.remove(child);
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

  private getExplodeOffset(instanceId: string): Vec3 {
    return this.explodeOffsets.get(instanceId) ?? ZERO_OFFSET;
  }

  private getDisplayedInstance(inst: PartInstance): PartInstance {
    const off = this.getExplodeOffset(inst.id);
    if (off.x === 0 && off.y === 0 && off.z === 0) {
      return inst;
    }
    return {
      ...inst,
      position: [
        inst.position[0] + off.x,
        inst.position[1] + off.y,
        inst.position[2] + off.z,
      ],
    };
  }

  private recomputeExplodeOffsets(state: AssemblySceneState): void {
    if (!state.exploded) {
      this.explodeOffsets = new Map();
      return;
    }
    const resolvedParts = new Map<string, ConvexPart>();
    for (const inst of state.instances) {
      if (!resolvedParts.has(inst.partId)) {
        const part = state.resolvePart(inst.partId);
        if (part) {
          resolvedParts.set(inst.partId, part);
        }
      }
    }
    this.explodeOffsets = computeAssemblyExplodeOffsets(
      resolvedParts,
      state.instances,
    );
  }

  private applyDisplayedMeshTransforms(): void {
    if (!this.state) return;
    this.isSyncingFromStore = true;
    for (const inst of this.state.instances) {
      const entry = this.entries.get(inst.id);
      if (!entry) continue;
      const off = this.getExplodeOffset(inst.id);
      entry.mesh.position.set(
        inst.position[0] + off.x,
        inst.position[1] + off.y,
        inst.position[2] + off.z,
      );
      entry.mesh.updateMatrixWorld(true);
    }
    this.rebuildFaceOverlays();
    this.rebuildConstraintHighlight();
    this.rebuildHealthHighlight();
    if (this.pickMenuPreviewCandidate) {
      this.rebuildPickMenuPreview();
    }
    this.rebuildMeasurementVisuals();
    this.rebuildOverallDimensions();
    this.isSyncingFromStore = false;
    this.emitFaceBadges(true);
    this.emitOverallDimensions(true);
  }

  private rebuildInterferenceOverlays(): void {
    this.clearInterferenceGroup();
    if (!this.state || this.state.exploded) {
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

      const edgeGeom = buildPartEdgesGeometry(volume.overlapPart, 15);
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

    const { facePickA, facePickB, edgePickA, activeTool } = this.state;

    // Hover highlight when Fix tool (`K` -> `I`) is active
    if (
      activeTool === 'fix' &&
      this.hoverFixInstanceId &&
      !this.hiddenInstanceIds.has(this.hoverFixInstanceId)
    ) {
      const entry = this.entries.get(this.hoverFixInstanceId);
      if (entry) {
        this.addPartShellOverlay(
          this.overlaysGroup,
          entry,
          FIX_HIGHLIGHT_HEX,
          0.18,
          10,
        );
      }
    }

    // Hover highlight when a face-picking tool (alignment, measure, look-normal, or paint) is active
    if (
      isFacePickTool(activeTool) &&
      this.hoverFace &&
      !this.hiddenInstanceIds.has(this.hoverFace.instanceId) &&
      !(activeTool === 'mate' && edgePickA !== null)
    ) {
      if (activeTool === 'paint') {
        const hoverInst = this.state.instances.find(
          (i) => i.id === this.hoverFace!.instanceId,
        );
        const hoverPart = hoverInst
          ? this.state.resolvePart(hoverInst.partId)
          : undefined;
        const coplanarIds = hoverPart
          ? collectCoplanarFaceIds(hoverPart, this.hoverFace.faceId)
          : [this.hoverFace.faceId];
        const isClearHover =
          Boolean(this.state.paintClearMode) ||
          (this.state.paintTranslucency ?? 0) >= 0.999;
        let hoverHex = 0xf43f5e;
        if (!isClearHover) {
          try {
            hoverHex = new THREE.Color(
              this.state.paintColor ?? '#26466d',
            ).getHex();
          } catch {
            hoverHex = 0x26466d;
          }
        }
        const hoverOpacity = isClearHover ? 0.24 : 0.34;
        for (const fid of coplanarIds) {
          this.addFaceHighlight(
            this.hoverFace.instanceId,
            fid,
            hoverHex,
            hoverOpacity,
            false,
          );
        }
      } else {
        const isAlreadyA =
          facePickA?.instanceId === this.hoverFace.instanceId &&
          facePickA?.faceId === this.hoverFace.faceId;
        const isAlreadyB =
          facePickB?.instanceId === this.hoverFace.instanceId &&
          facePickB?.faceId === this.hoverFace.faceId;

        if (!isAlreadyA && !isAlreadyB) {
          const isLookNormal = activeTool === 'look-normal';
          const pickingB =
            !isLookNormal &&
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
            isLookNormal ? 0.34 : 0.26,
            isLookNormal,
          );
        }
      }
    }

    // Hover highlight for Shift-gated logical edge picking in Mate (M) mode
    if (
      activeTool === 'mate' &&
      this.shiftHeld &&
      this.hoverEdge &&
      !this.hiddenInstanceIds.has(this.hoverEdge.instanceId)
    ) {
      const isAlreadyEdgeA =
        edgePickA?.instanceId === this.hoverEdge.instanceId &&
        edgePickA?.edgeId === this.hoverEdge.edgeId;

      if (!isAlreadyEdgeA) {
        const pickingEdgeB =
          edgePickA !== null &&
          edgePickA.instanceId !== this.hoverEdge.instanceId;
        this.addEdgeHighlight(
          this.hoverEdge.instanceId,
          this.hoverEdge.edgeId,
          pickingEdgeB ? CYAN_HEX : AMBER_HEX,
        );
      }
    }

    if (facePickA && !this.hiddenInstanceIds.has(facePickA.instanceId)) {
      this.addFaceHighlight(
        facePickA.instanceId,
        facePickA.faceId,
        AMBER_HEX,
        0.44,
        true,
      );
    }

    if (facePickB && !this.hiddenInstanceIds.has(facePickB.instanceId)) {
      this.addFaceHighlight(
        facePickB.instanceId,
        facePickB.faceId,
        CYAN_HEX,
        0.44,
        true,
      );
    }

    if (edgePickA && !this.hiddenInstanceIds.has(edgePickA.instanceId)) {
      this.addEdgeHighlight(
        edgePickA.instanceId,
        edgePickA.edgeId,
        AMBER_HEX,
      );
    }
  }

  private addEdgeHighlight(
    instanceId: string,
    edgeId: string,
    colorHex: number,
  ): void {
    if (!this.state) return;
    const inst = this.state.instances.find((i) => i.id === instanceId);
    if (!inst) return;
    const entry = this.entries.get(instanceId);
    if (!entry) return;
    const edge = entry.partEdges.find((e) => e.id === edgeId);
    if (!edge) return;

    const frame = getWorldEdgeFrame(edge, this.getDisplayedInstance(inst));
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);

    const lineGeom = new LineSegmentsGeometry();
    lineGeom.setPositions([
      frame.start.x,
      frame.start.y,
      frame.start.z,
      frame.end.x,
      frame.end.y,
      frame.end.z,
    ]);
    const lineMat = new LineMaterial({
      color: colorHex,
      linewidth: EDGE_OVERLAY_LINEWIDTH_PX,
      worldUnits: false,
      resolution: new THREE.Vector2(width, height),
      transparent: true,
      opacity: 0.98,
      depthTest: false,
      depthWrite: false,
    });
    const line = new LineSegments2(lineGeom, lineMat);
    line.raycast = NOOP_RAYCAST;
    line.renderOrder = 22;
    this.overlaysGroup.add(line);

    const dotRadius = clamp(frame.length * 0.04, 0.18, 0.3);
    const startGeom = new THREE.SphereGeometry(dotRadius, 14, 14);
    const startMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
      depthWrite: false,
    });
    const startDot = new THREE.Mesh(startGeom, startMat);
    startDot.position.set(frame.start.x, frame.start.y, frame.start.z);
    startDot.raycast = NOOP_RAYCAST;
    startDot.renderOrder = 23;
    this.overlaysGroup.add(startDot);

    const endGeom = new THREE.SphereGeometry(dotRadius, 14, 14);
    const endMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
      depthWrite: false,
    });
    const endDot = new THREE.Mesh(endGeom, endMat);
    endDot.position.set(frame.end.x, frame.end.y, frame.end.z);
    endDot.raycast = NOOP_RAYCAST;
    endDot.renderOrder = 23;
    this.overlaysGroup.add(endDot);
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

    const displayInst = this.getDisplayedInstance(inst);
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
      displayInst.position[0],
      displayInst.position[1],
      displayInst.position[2],
    );
    overlayMesh.quaternion.set(
      displayInst.quaternion[0],
      displayInst.quaternion[1],
      displayInst.quaternion[2],
      displayInst.quaternion[3],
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
      const frame = getWorldFaceFrame(face, displayInst);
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

  private addPartShellOverlay(
    targetGroup: THREE.Group,
    entry: InstanceRenderEntry,
    colorHex: number,
    shellOpacity: number,
    renderOrder: number,
  ): void {
    const shellGeom = entry.mesh.geometry.clone();
    const shellMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: shellOpacity,
      side: THREE.FrontSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const shell = new THREE.Mesh(shellGeom, shellMat);
    shell.position.copy(entry.mesh.position);
    shell.quaternion.copy(entry.mesh.quaternion);
    shell.raycast = NOOP_RAYCAST;
    shell.renderOrder = renderOrder;
    targetGroup.add(shell);

    const edgeGeom = buildPartEdgesGeometry(entry.partRef, 15);
    const edgeMat = new THREE.LineBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.96,
      depthTest: false,
      depthWrite: false,
    });
    const outline = new THREE.LineSegments(edgeGeom, edgeMat);
    outline.position.copy(entry.mesh.position);
    outline.quaternion.copy(entry.mesh.quaternion);
    outline.raycast = NOOP_RAYCAST;
    outline.renderOrder = renderOrder;
    targetGroup.add(outline);
  }

  private rebuildConstraintHighlight(): void {
    this.clearConstraintHighlightGroup();
    if (!this.hoveredConstraint || !this.state) return;

    const constraint = this.hoveredConstraint;
    if (constraint.kind === 'fix') {
      const entry = this.entries.get(constraint.instanceId);
      if (entry) {
        this.addPartShellOverlay(
          this.constraintHighlightGroup,
          entry,
          FIX_HIGHLIGHT_HEX,
          0.18,
          6,
        );
      }
      return;
    }

    const sourceInst = this.state.instances.find(
      (i) => i.id === constraint.source.instanceId,
    );
    const targetInst = this.state.instances.find(
      (i) => i.id === constraint.target.instanceId,
    );

    if (constraint.kind === 'mate-edge') {
      if (sourceInst) {
        const sourcePart = this.state.resolvePart(sourceInst.partId);
        if (sourcePart) {
          const edge = resolveEdgeSignature(sourcePart, constraint.source);
          if (edge) {
            this.addConstraintEdgeOverlay(sourceInst, edge, AMBER_HEX);
          }
        }
      }
      if (targetInst) {
        const targetPart = this.state.resolvePart(targetInst.partId);
        if (targetPart) {
          const edge = resolveEdgeSignature(targetPart, constraint.target);
          if (edge) {
            this.addConstraintEdgeOverlay(targetInst, edge, CYAN_HEX);
          }
        }
      }
      return;
    }

    if (sourceInst) {
      const sourcePart = this.state.resolvePart(sourceInst.partId);
      if (sourcePart) {
        const face = resolveFaceSignature(sourcePart, constraint.source);
        if (face) {
          this.addConstraintFaceOverlay(sourceInst, face, AMBER_HEX);
        }
      }
    }
    if (targetInst) {
      const targetPart = this.state.resolvePart(targetInst.partId);
      if (targetPart) {
        const face = resolveFaceSignature(targetPart, constraint.target);
        if (face) {
          this.addConstraintFaceOverlay(targetInst, face, CYAN_HEX);
        }
      }
    }
  }

  private addConstraintFaceOverlay(
    inst: PartInstance,
    face: Face,
    colorHex: number,
  ): void {
    const displayInst = this.getDisplayedInstance(inst);
    const geom = buildFaceOverlayGeometry(face, 0.02);
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.36,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const overlayMesh = new THREE.Mesh(geom, mat);
    overlayMesh.position.set(
      displayInst.position[0],
      displayInst.position[1],
      displayInst.position[2],
    );
    overlayMesh.quaternion.set(
      displayInst.quaternion[0],
      displayInst.quaternion[1],
      displayInst.quaternion[2],
      displayInst.quaternion[3],
    );
    overlayMesh.raycast = NOOP_RAYCAST;
    overlayMesh.renderOrder = 6;
    this.constraintHighlightGroup.add(overlayMesh);

    if (face.vertices.length >= 3) {
      const loopPts = face.vertices.map(
        (v) =>
          new THREE.Vector3(
            v.x + face.normal.x * 0.026,
            v.y + face.normal.y * 0.026,
            v.z + face.normal.z * 0.026,
          ),
      );
      loopPts.push(loopPts[0].clone());
      const loopGeom = new THREE.BufferGeometry().setFromPoints(loopPts);
      const loopMat = new THREE.LineBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.96,
        depthTest: false,
        depthWrite: false,
      });
      const loop = new THREE.Line(loopGeom, loopMat);
      loop.position.copy(overlayMesh.position);
      loop.quaternion.copy(overlayMesh.quaternion);
      loop.raycast = NOOP_RAYCAST;
      loop.renderOrder = 6;
      this.constraintHighlightGroup.add(loop);
    }

    const frame = getWorldFaceFrame(face, displayInst);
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
    const arrow = new THREE.ArrowHelper(dir, origin, 4.4, colorHex, 1.15, 0.65);
    arrow.traverse((n) => {
      n.raycast = NOOP_RAYCAST;
      n.renderOrder = 6;
      if (n instanceof THREE.Mesh || n instanceof THREE.Line) {
        const m = n.material;
        if (Array.isArray(m)) {
          for (const item of m) {
            item.depthTest = false;
            item.depthWrite = false;
          }
        } else if (m) {
          m.depthTest = false;
          m.depthWrite = false;
        }
      }
    });
    this.constraintHighlightGroup.add(arrow);
  }

  private addConstraintEdgeOverlay(
    inst: PartInstance,
    edge: PartEdge,
    colorHex: number,
  ): void {
    const frame = getWorldEdgeFrame(edge, this.getDisplayedInstance(inst));
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);

    const lineGeom = new LineSegmentsGeometry();
    lineGeom.setPositions([
      frame.start.x,
      frame.start.y,
      frame.start.z,
      frame.end.x,
      frame.end.y,
      frame.end.z,
    ]);
    const lineMat = new LineMaterial({
      color: colorHex,
      linewidth: EDGE_OVERLAY_LINEWIDTH_PX,
      worldUnits: false,
      resolution: new THREE.Vector2(width, height),
      transparent: true,
      opacity: 0.98,
      depthTest: false,
      depthWrite: false,
    });
    const line = new LineSegments2(lineGeom, lineMat);
    line.raycast = NOOP_RAYCAST;
    line.renderOrder = 6;
    this.constraintHighlightGroup.add(line);

    const dotRadius = clamp(frame.length * 0.04, 0.18, 0.3);
    for (const pt of [frame.start, frame.end]) {
      const dotGeom = new THREE.SphereGeometry(dotRadius, 14, 14);
      const dotMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.98,
        depthTest: false,
        depthWrite: false,
      });
      const dot = new THREE.Mesh(dotGeom, dotMat);
      dot.position.set(pt.x, pt.y, pt.z);
      dot.raycast = NOOP_RAYCAST;
      dot.renderOrder = 6;
      this.constraintHighlightGroup.add(dot);
    }
  }

  private rebuildHealthHighlight(): void {
    this.clearHealthHighlightGroup();
    if (!this.hoveredHealthIssue || !this.state) return;

    const issue = this.hoveredHealthIssue;
    const colorHex =
      issue.severity === 'error'
        ? HEALTH_ERROR_HEX
        : issue.severity === 'warning'
          ? HEALTH_WARNING_HEX
          : HEALTH_INFO_HEX;

    // 1. Highlight offending instances following their current rendered world transform
    //    (including active Explode offsets) with translucent shell + crisp edge overlay
    const seenIds = new Set<string>();
    for (const instId of issue.instanceIds) {
      if (seenIds.has(instId)) continue;
      seenIds.add(instId);

      const entry = this.entries.get(instId);
      if (!entry) continue;

      const shellGeom = entry.mesh.geometry.clone();
      const shellMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.14,
        side: THREE.FrontSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      const shell = new THREE.Mesh(shellGeom, shellMat);
      shell.position.copy(entry.mesh.position);
      shell.quaternion.copy(entry.mesh.quaternion);
      shell.raycast = NOOP_RAYCAST;
      shell.renderOrder = 7;
      this.healthHighlightGroup.add(shell);

      const edgeGeom = buildPartEdgesGeometry(entry.partRef, 15);
      const edgeMat = new THREE.LineBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
        depthWrite: false,
      });
      const outline = new THREE.LineSegments(edgeGeom, edgeMat);
      outline.position.copy(entry.mesh.position);
      outline.quaternion.copy(entry.mesh.quaternion);
      outline.raycast = NOOP_RAYCAST;
      outline.renderOrder = 7;
      this.healthHighlightGroup.add(outline);
    }

    const highlight = issue.highlight;
    if (!highlight) return;

    // 2. Translucent filled fan/polygon + bright perimeter LineLoop (contact patch / floor hull)
    if (highlight.polygon && highlight.polygon.length >= 3) {
      this.addHealthPolygonOverlay(highlight.polygon, colorHex, 0.28);
    }

    // 3. Thick line segment + glowing endpoint spheres (gap bracket / CoM plumb-bob)
    if (highlight.segment) {
      this.addHealthSegmentOverlay(
        highlight.segment[0],
        highlight.segment[1],
        colorHex,
      );
    }

    // 4. Joinery cavity faces (blocked or unused dado/groove/cutout prism)
    if (highlight.cavityFaces && highlight.cavityFaces.length > 0) {
      for (const facePts of highlight.cavityFaces) {
        if (facePts.length >= 3) {
          this.addHealthPolygonOverlay(facePts, colorHex, 0.22);
        }
      }
    }

    // 5. Crisp glowing point marker (CoM dot / centroid)
    if (highlight.point) {
      this.addHealthPointOverlay(highlight.point, colorHex, 0.45);
    }
  }

  private addHealthPolygonOverlay(
    pts: readonly Vec3[],
    colorHex: number,
    fillOpacity: number,
  ): void {
    if (pts.length < 3) return;

    const triPositions: number[] = [];
    const p0 = pts[0];
    for (let i = 1; i < pts.length - 1; i++) {
      const p1 = pts[i];
      const p2 = pts[i + 1];
      triPositions.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
    }

    if (triPositions.length > 0) {
      const fillGeom = new THREE.BufferGeometry();
      fillGeom.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(triPositions, 3),
      );
      const fillMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: fillOpacity,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
      });
      const fillMesh = new THREE.Mesh(fillGeom, fillMat);
      fillMesh.raycast = NOOP_RAYCAST;
      fillMesh.renderOrder = 7;
      this.healthHighlightGroup.add(fillMesh);
    }

    const loopVecs = pts.map((p) => new THREE.Vector3(p.x, p.y, p.z));
    const loopGeom = new THREE.BufferGeometry().setFromPoints(loopVecs);
    const loopMat = new THREE.LineBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
      depthWrite: false,
    });
    const loop = new THREE.LineLoop(loopGeom, loopMat);
    loop.raycast = NOOP_RAYCAST;
    loop.renderOrder = 7;
    this.healthHighlightGroup.add(loop);
  }

  private addHealthSegmentOverlay(
    p1: Vec3,
    p2: Vec3,
    colorHex: number,
  ): void {
    const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y, p2.z - p1.z);
    if (dist < 1e-4) {
      this.addHealthPointOverlay(p1, colorHex, 0.35);
      return;
    }

    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);

    const lineGeom = new LineSegmentsGeometry();
    lineGeom.setPositions([p1.x, p1.y, p1.z, p2.x, p2.y, p2.z]);
    const lineMat = new LineMaterial({
      color: colorHex,
      linewidth: EDGE_OVERLAY_LINEWIDTH_PX,
      worldUnits: false,
      resolution: new THREE.Vector2(width, height),
      transparent: true,
      opacity: 0.98,
      depthTest: false,
      depthWrite: false,
    });
    const line = new LineSegments2(lineGeom, lineMat);
    line.raycast = NOOP_RAYCAST;
    line.renderOrder = 7;
    this.healthHighlightGroup.add(line);

    const dotRadius = clamp(dist * 0.04, 0.22, 0.42);
    this.addHealthPointOverlay(p1, colorHex, dotRadius);
    this.addHealthPointOverlay(p2, colorHex, dotRadius);
  }

  private addHealthPointOverlay(
    pt: Vec3,
    colorHex: number,
    radius: number,
  ): void {
    const dotGeom = new THREE.SphereGeometry(radius, 14, 14);
    const dotMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
      depthWrite: false,
    });
    const dot = new THREE.Mesh(dotGeom, dotMat);
    dot.position.set(pt.x, pt.y, pt.z);
    dot.raycast = NOOP_RAYCAST;
    dot.renderOrder = 7;
    this.healthHighlightGroup.add(dot);
  }

  private rebuildPickMenuPreview(): void {
    this.clearPickMenuPreviewGroup();
    const candidate = this.pickMenuPreviewCandidate;
    if (!candidate || !this.state) return;

    const inst = this.state.instances.find((i) => i.id === candidate.instanceId);
    if (!inst) return;
    const entry = this.entries.get(candidate.instanceId);
    const part = entry?.partRef ?? this.state.resolvePart(inst.partId);
    if (!part) return;

    const displayInst = this.getDisplayedInstance(inst);

    if (candidate.kind === 'face') {
      const face = part.faces.find((f) => f.id === candidate.faceId);
      if (!face) return;

      // 1. Translucent x-ray face fill (visible through front occluding boards)
      const fillGeom = buildFaceOverlayGeometry(face, 0.018);
      const fillMat = new THREE.MeshBasicMaterial({
        color: PICK_MENU_FACE_FILL_HEX,
        transparent: true,
        opacity: 0.34,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
      });
      const fillMesh = new THREE.Mesh(fillGeom, fillMat);
      fillMesh.position.set(
        displayInst.position[0],
        displayInst.position[1],
        displayInst.position[2],
      );
      fillMesh.quaternion.set(
        displayInst.quaternion[0],
        displayInst.quaternion[1],
        displayInst.quaternion[2],
        displayInst.quaternion[3],
      );
      fillMesh.raycast = NOOP_RAYCAST;
      fillMesh.renderOrder = 8;
      this.pickMenuPreviewGroup.add(fillMesh);

      // 2. Bright x-ray perimeter LineLoop
      if (face.vertices.length >= 3) {
        const loopPts = face.vertices.map(
          (v) =>
            new THREE.Vector3(
              v.x + face.normal.x * 0.022,
              v.y + face.normal.y * 0.022,
              v.z + face.normal.z * 0.022,
            ),
        );
        const loopGeom = new THREE.BufferGeometry().setFromPoints(loopPts);
        const loopMat = new THREE.LineBasicMaterial({
          color: PICK_MENU_FACE_EDGE_HEX,
          transparent: true,
          opacity: 0.98,
          depthTest: false,
          depthWrite: false,
        });
        const loop = new THREE.LineLoop(loopGeom, loopMat);
        loop.position.copy(fillMesh.position);
        loop.quaternion.copy(fillMesh.quaternion);
        loop.raycast = NOOP_RAYCAST;
        loop.renderOrder = 8;
        this.pickMenuPreviewGroup.add(loop);
      }

      // 3. Outward-normal 3D Orientation Arrow (amber-gold, camera-distance scaled)
      const frame = getWorldFaceFrame(face, displayInst);
      const origin = new THREE.Vector3(
        frame.centroid.x,
        frame.centroid.y,
        frame.centroid.z,
      );
      const dir = new THREE.Vector3(
        frame.normal.x,
        frame.normal.y,
        frame.normal.z,
      ).normalize();

      let arrowLen: number;
      if (this.activeCamera instanceof THREE.OrthographicCamera) {
        const orthoHalfH =
          (this.orthoCamera.top - this.orthoCamera.bottom) /
          (2 * Math.max(this.orthoCamera.zoom, 1e-4));
        arrowLen = clamp(orthoHalfH * 0.25, 1.8, 7.0);
      } else {
        const distToCam = origin.distanceTo(this.activeCamera.position);
        arrowLen = clamp(distToCam * 0.1, 1.8, 7.0);
      }

      const coneLen = arrowLen * 0.28;
      const shaftLen = Math.max(0.2, arrowLen - coneLen);
      const shaftRadius = arrowLen * 0.032;
      const coneRadius = arrowLen * 0.105;
      const baseRadius = arrowLen * 0.06;
      const upVec = new THREE.Vector3(0, 1, 0);
      const alignQuat = new THREE.Quaternion().setFromUnitVectors(upVec, dir);

      const arrowGroup = new THREE.Group();
      arrowGroup.name = 'PickMenuNormalArrow';
      arrowGroup.raycast = NOOP_RAYCAST;
      arrowGroup.renderOrder = 9;

      const baseGeom = new THREE.SphereGeometry(baseRadius, 14, 14);
      const baseMat = new THREE.MeshBasicMaterial({
        color: PICK_MENU_ARROW_HEX,
        transparent: true,
        opacity: 0.98,
        depthTest: false,
        depthWrite: false,
      });
      const baseSphere = new THREE.Mesh(baseGeom, baseMat);
      baseSphere.position.copy(origin);
      baseSphere.raycast = NOOP_RAYCAST;
      baseSphere.renderOrder = 9;
      arrowGroup.add(baseSphere);

      const shaftGeom = new THREE.CylinderGeometry(
        shaftRadius,
        shaftRadius,
        shaftLen,
        12,
      );
      const shaftMat = new THREE.MeshBasicMaterial({
        color: PICK_MENU_ARROW_HEX,
        transparent: true,
        opacity: 0.98,
        depthTest: false,
        depthWrite: false,
      });
      const shaft = new THREE.Mesh(shaftGeom, shaftMat);
      shaft.quaternion.copy(alignQuat);
      shaft.position.copy(origin).addScaledVector(dir, shaftLen * 0.5);
      shaft.raycast = NOOP_RAYCAST;
      shaft.renderOrder = 9;
      arrowGroup.add(shaft);

      const coneGeom = new THREE.ConeGeometry(coneRadius, coneLen, 16);
      const coneMat = new THREE.MeshBasicMaterial({
        color: PICK_MENU_ARROW_HEX,
        transparent: true,
        opacity: 0.98,
        depthTest: false,
        depthWrite: false,
      });
      const cone = new THREE.Mesh(coneGeom, coneMat);
      cone.quaternion.copy(alignQuat);
      cone.position
        .copy(origin)
        .addScaledVector(dir, shaftLen + coneLen * 0.5);
      cone.raycast = NOOP_RAYCAST;
      cone.renderOrder = 9;
      arrowGroup.add(cone);

      this.pickMenuPreviewGroup.add(arrowGroup);
      return;
    }

    // Edge preview: thick x-ray LineSegments2 + endpoint spheres
    const edges = entry?.partEdges ?? extractPartEdges(part);
    const edge = edges.find((e) => e.id === candidate.edgeId);
    if (!edge) return;

    const frame = getWorldEdgeFrame(edge, displayInst);
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);

    const lineGeom = new LineSegmentsGeometry();
    lineGeom.setPositions([
      frame.start.x,
      frame.start.y,
      frame.start.z,
      frame.end.x,
      frame.end.y,
      frame.end.z,
    ]);
    const lineMat = new LineMaterial({
      color: PICK_MENU_ARROW_HEX,
      linewidth: EDGE_OVERLAY_LINEWIDTH_PX,
      worldUnits: false,
      resolution: new THREE.Vector2(width, height),
      transparent: true,
      opacity: 0.98,
      depthTest: false,
      depthWrite: false,
    });
    const line = new LineSegments2(lineGeom, lineMat);
    line.raycast = NOOP_RAYCAST;
    line.renderOrder = 9;
    this.pickMenuPreviewGroup.add(line);

    const dotRadius = clamp(frame.length * 0.04, 0.2, 0.34);
    for (const pt of [frame.start, frame.end]) {
      const dotGeom = new THREE.SphereGeometry(dotRadius, 14, 14);
      const dotMat = new THREE.MeshBasicMaterial({
        color: PICK_MENU_ARROW_HEX,
        transparent: true,
        opacity: 0.98,
        depthTest: false,
        depthWrite: false,
      });
      const dot = new THREE.Mesh(dotGeom, dotMat);
      dot.position.set(pt.x, pt.y, pt.z);
      dot.raycast = NOOP_RAYCAST;
      dot.renderOrder = 9;
      this.pickMenuPreviewGroup.add(dot);
    }
  }

  public queryPickMenuCandidatesAtClient(
    clientX: number,
    clientY: number,
    shiftKey: boolean,
  ): PickMenuCandidate[] {
    if (this.disposed || !this.state) return [];
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return [];

    this.activeCamera.updateMatrixWorld(true);
    this.activeCamera.updateProjectionMatrix();

    const ray = this.buildRayFromClient(clientX, clientY);
    if (!ray) return [];

    // Ensure every rendered part mesh has up-to-date displayed world matrix (assembled or Exploded)
    for (const entry of this.entries.values()) {
      entry.mesh.updateMatrixWorld(true);
    }

    if (shiftKey) {
      // Edge mode: collect crease edges within PICK_MENU_EDGE_NEARBY_PX
      const frontHit = this.raycastParts(clientX, clientY);
      const frontmostFaceDepth = frontHit
        ? frontHit.point.clone().sub(ray.origin).dot(ray.direction)
        : Infinity;

      const byKey = new Map<
        string,
        Extract<PickMenuCandidate, { kind: 'edge' }>
      >();

      for (const inst of this.state.instances) {
        if (this.hiddenInstanceIds.has(inst.id)) continue;
        const entry = this.entries.get(inst.id);
        if (!entry || !entry.mesh.visible) continue;
        const partLabel = inst.label || inst.partId;
        const displayInst = this.getDisplayedInstance(inst);

        for (const edge of entry.partEdges) {
          const m = this.measureEdgeScreenDistance(
            edge,
            inst,
            clientX,
            clientY,
          );
          if (!m || m.distPx > PICK_MENU_EDGE_NEARBY_PX) continue;

          const depth = m.worldPoint
            .clone()
            .sub(ray.origin)
            .dot(ray.direction);
          if (!Number.isFinite(depth) || depth < 0) continue;

          const backFacing = !this.isEdgeVisibleFromCamera(
            entry,
            edge.id,
            inst,
            m.worldPoint,
          );
          const behindSurface =
            Number.isFinite(frontmostFaceDepth) &&
            depth > frontmostFaceDepth + 0.25;
          const occluded = backFacing || behindSurface;

          const frame = getWorldEdgeFrame(edge, displayInst);
          const candidate: Extract<PickMenuCandidate, { kind: 'edge' }> = {
            kind: 'edge',
            instanceId: inst.id,
            edgeId: edge.id,
            partLabel,
            edgeLabel: buildPickMenuEdgeLabel(frame.direction, frame.length),
            occluded,
            distance: cleanZero(depth),
            screenDistancePx: cleanZero(m.distPx),
          };

          const key = `${inst.id}::${edge.id}`;
          const prev = byKey.get(key);
          if (
            !prev ||
            candidate.screenDistancePx < prev.screenDistancePx ||
            (candidate.screenDistancePx === prev.screenDistancePx &&
              candidate.distance < prev.distance)
          ) {
            byKey.set(key, candidate);
          }
        }
      }

      const edgeList = Array.from(byKey.values());
      edgeList.sort((a, b) => {
        const bucketA = Math.floor(a.screenDistancePx / 3);
        const bucketB = Math.floor(b.screenDistancePx / 3);
        if (bucketA !== bucketB) return bucketA - bucketB;
        if (Math.abs(a.distance - b.distance) > 1e-4) {
          return a.distance - b.distance;
        }
        return a.screenDistancePx - b.screenDistancePx;
      });
      return edgeList.slice(0, PICK_MENU_MAX_CANDIDATES);
    }

    // Face mode: collect BOTH front-facing AND back/occluded faces along ray + nearby faces within ~12px
    const byKey = new Map<
      string,
      Extract<PickMenuCandidate, { kind: 'face' }>
    >();

    const isPersp = this.activeCamera instanceof THREE.PerspectiveCamera;
    const invCamMat = this.activeCamera.matrixWorldInverse;
    const nearZ = isPersp ? -(this.activeCamera.near + 1e-3) : Infinity;

    const hitTarget = new THREE.Vector3();
    const tmpDiff = new THREE.Vector3();
    const tmpA = new THREE.Vector3();
    const tmpB = new THREE.Vector3();
    const tmpPA = new THREE.Vector3();
    const tmpPB = new THREE.Vector3();

    for (const inst of this.state.instances) {
      if (this.hiddenInstanceIds.has(inst.id)) continue;
      const entry = this.entries.get(inst.id);
      if (!entry || !entry.mesh.visible) continue;
      const mat = entry.mesh.matrixWorld;
      const partLabel = inst.label || inst.partId;
      const displayInst = this.getDisplayedInstance(inst);

      for (const face of entry.partRef.faces) {
        const verts = face.vertices;
        if (verts.length < 3) continue;

        const worldVerts = verts.map((v) =>
          new THREE.Vector3(v.x, v.y, v.z).applyMatrix4(mat),
        );
        const frame = getWorldFaceFrame(face, displayInst);

        // 1. Exact ray-triangle intersection (backfaceCulling = false)
        let exactDist = Infinity;
        const v0 = worldVerts[0];
        for (let i = 1; i < worldVerts.length - 1; i++) {
          const hit = ray.intersectTriangle(
            v0,
            worldVerts[i],
            worldVerts[i + 1],
            false,
            hitTarget,
          );
          if (hit) {
            const d = tmpDiff.subVectors(hit, ray.origin).dot(ray.direction);
            if (Number.isFinite(d) && d >= 0 && d < exactDist) {
              exactDist = d;
            }
          }
        }

        let screenDistancePx = Infinity;
        let depth = exactDist;

        if (Number.isFinite(exactDist)) {
          screenDistancePx = 0;
        } else {
          // 2. Nearby screen-space check against projected polygon edges & interior
          let bestPx = Infinity;
          let bestDepth = Infinity;
          const projectedPoly: Array<{ x: number; y: number }> = [];
          let allVertsInFront = true;

          for (let i = 0; i < worldVerts.length; i++) {
            const wA = worldVerts[i];
            const wB = worldVerts[(i + 1) % worldVerts.length];
            tmpA.copy(wA);
            tmpB.copy(wB);

            if (isPersp) {
              const vA = tmpPA.copy(wA).applyMatrix4(invCamMat);
              const vB = tmpPB.copy(wB).applyMatrix4(invCamMat);
              if (vA.z > nearZ) allVertsInFront = false;
              if (vA.z > nearZ && vB.z > nearZ) continue;
              if (vA.z > nearZ) {
                const t = (nearZ - vA.z) / (vB.z - vA.z);
                tmpA.lerp(tmpB, t);
              } else if (vB.z > nearZ) {
                const t = (nearZ - vB.z) / (vA.z - vB.z);
                tmpB.lerp(tmpA, t);
              }
            }

            const pA = tmpPA.copy(tmpA).project(this.activeCamera);
            const pB = tmpPB.copy(tmpB).project(this.activeCamera);
            if (
              !Number.isFinite(pA.x) ||
              !Number.isFinite(pA.y) ||
              !Number.isFinite(pB.x) ||
              !Number.isFinite(pB.y)
            ) {
              allVertsInFront = false;
              continue;
            }

            const ax = rect.left + (pA.x * 0.5 + 0.5) * rect.width;
            const ay = rect.top + (-pA.y * 0.5 + 0.5) * rect.height;
            const bx = rect.left + (pB.x * 0.5 + 0.5) * rect.width;
            const by = rect.top + (-pB.y * 0.5 + 0.5) * rect.height;

            if (allVertsInFront) {
              projectedPoly.push({ x: ax, y: ay });
            }

            const seg = pointToSegment2D(clientX, clientY, ax, ay, bx, by);
            if (seg.distPx < bestPx) {
              const worldPt = tmpA.lerp(tmpB, seg.t);
              const d = tmpDiff
                .subVectors(worldPt, ray.origin)
                .dot(ray.direction);
              if (Number.isFinite(d) && d >= 0) {
                bestPx = seg.distPx;
                bestDepth = d;
              }
            }
          }

          if (
            allVertsInFront &&
            projectedPoly.length >= 3 &&
            isPointInPolygon2D(clientX, clientY, projectedPoly)
          ) {
            const centroidDepth = tmpDiff
              .set(
                frame.centroid.x - ray.origin.x,
                frame.centroid.y - ray.origin.y,
                frame.centroid.z - ray.origin.z,
              )
              .dot(ray.direction);
            if (Number.isFinite(centroidDepth) && centroidDepth >= 0) {
              bestPx = 0;
              bestDepth = centroidDepth;
            }
          }

          if (bestPx <= PICK_MENU_FACE_NEARBY_PX && Number.isFinite(bestDepth)) {
            screenDistancePx = bestPx;
            depth = bestDepth;
          }
        }

        if (!Number.isFinite(screenDistancePx) || !Number.isFinite(depth)) {
          continue;
        }

        const normalDotRay =
          frame.normal.x * ray.direction.x +
          frame.normal.y * ray.direction.y +
          frame.normal.z * ray.direction.z;
        const facing: 'front' | 'back' = normalDotRay < 0 ? 'front' : 'back';

        const candidate: Extract<PickMenuCandidate, { kind: 'face' }> = {
          kind: 'face',
          instanceId: inst.id,
          faceId: face.id,
          partLabel,
          faceLabel: buildPickMenuFaceLabel(face, frame.normal),
          facing,
          occluded: false,
          distance: cleanZero(depth),
          screenDistancePx: cleanZero(screenDistancePx),
        };

        const key = `${inst.id}::${face.id}`;
        const prev = byKey.get(key);
        if (
          !prev ||
          (candidate.screenDistancePx === 0 && prev.screenDistancePx > 0) ||
          candidate.screenDistancePx < prev.screenDistancePx ||
          (candidate.screenDistancePx === prev.screenDistancePx &&
            candidate.distance < prev.distance)
        ) {
          byKey.set(key, candidate);
        }
      }
    }

    const faceList = Array.from(byKey.values());
    if (faceList.length === 0) return [];

    // Compute frontmost exact hit depth to flag deeper/back-facing faces as occluded
    let frontmostExactDist = Infinity;
    for (const c of faceList) {
      if (c.screenDistancePx === 0 && c.distance < frontmostExactDist) {
        frontmostExactDist = c.distance;
      }
    }

    for (const c of faceList) {
      if (c.screenDistancePx === 0) {
        c.occluded =
          c.facing === 'back' || c.distance > frontmostExactDist + 0.15;
      } else {
        c.occluded =
          c.facing === 'back' ||
          (Number.isFinite(frontmostExactDist) &&
            c.distance > frontmostExactDist + 0.25);
      }
    }

    faceList.sort((a, b) => {
      const aExact = a.screenDistancePx === 0 ? 0 : 1;
      const bExact = b.screenDistancePx === 0 ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      if (aExact === 0) {
        if (Math.abs(a.distance - b.distance) > 1e-4) {
          return a.distance - b.distance;
        }
        return (a.facing === 'front' ? 0 : 1) - (b.facing === 'front' ? 0 : 1);
      }
      if (Math.abs(a.screenDistancePx - b.screenDistancePx) > 1e-3) {
        return a.screenDistancePx - b.screenDistancePx;
      }
      return a.distance - b.distance;
    });

    return faceList.slice(0, PICK_MENU_MAX_CANDIDATES);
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
    const offA = this.getExplodeOffset(instA.id);
    const offB = this.getExplodeOffset(instB.id);
    const pA = new THREE.Vector3(
      result.pointA.x + offA.x,
      result.pointA.y + offA.y,
      result.pointA.z + offA.z,
    );
    const pB = new THREE.Vector3(
      result.pointB.x + offB.x,
      result.pointB.y + offB.y,
      result.pointB.z + offB.z,
    );
    const displayDist = pA.distanceTo(pB);

    if (displayDist < 1e-4) {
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
    const dashSize = clamp(displayDist * 0.08, 0.25, 0.9);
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

    // Endpoint witness dots at pointA + offsetA (amber) and pointB + offsetB (cyan)
    const dotRadius = clamp(displayDist * 0.035, 0.28, 0.42);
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

  private rebuildOverallDimensions(): void {
    this.clearOverallDimensionsGroup();

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const tmp = new THREE.Vector3();

    for (const entry of this.entries.values()) {
      entry.mesh.updateMatrixWorld(true);
      const mat = entry.mesh.matrixWorld;
      for (const face of entry.partRef.faces) {
        for (const v of face.vertices) {
          tmp.set(v.x, v.y, v.z).applyMatrix4(mat);
          if (tmp.x < minX) minX = tmp.x;
          if (tmp.x > maxX) maxX = tmp.x;
          if (tmp.y < minY) minY = tmp.y;
          if (tmp.y > maxY) maxY = tmp.y;
          if (tmp.z < minZ) minZ = tmp.z;
          if (tmp.z > maxZ) maxZ = tmp.z;
        }
      }
    }

    if (
      !Number.isFinite(minX) ||
      !Number.isFinite(maxX) ||
      !Number.isFinite(minY) ||
      !Number.isFinite(maxY) ||
      !Number.isFinite(minZ) ||
      !Number.isFinite(maxZ)
    ) {
      this.overallSize = null;
      this.overallLabelAnchors = [];
      this.overallDimensionsGroup.visible = false;
      return;
    }

    const length = cleanZero(Math.max(0, maxX - minX));
    const width = cleanZero(Math.max(0, maxZ - minZ));
    const height = cleanZero(Math.max(0, maxY - minY));
    this.overallSize = { length, width, height };

    if (!this.showOverallDimensions) {
      this.overallLabelAnchors = [];
      this.overallDimensionsGroup.visible = false;
      return;
    }

    const maxDim = Math.max(length, width, height, 1);
    const offset = Math.max(2.0, maxDim * 0.06);
    const overshoot = clamp(offset * 0.28, 0.35, 1.0);
    const arrowLenBase = clamp(offset * 0.42, 0.5, 1.35);

    const dimLinePts: THREE.Vector3[] = [];
    const extLinePts: THREE.Vector3[] = [];
    const arrowSpecs: Array<{
      tip: THREE.Vector3;
      dir: THREE.Vector3;
      len: number;
    }> = [];
    const anchors: Array<{
      axis: OverallDimensionAxis;
      value: number;
      worldMidpoint: THREE.Vector3;
    }> = [];

    const addArrowPair = (
      start: THREE.Vector3,
      end: THREE.Vector3,
      span: number,
    ) => {
      const dir = end.clone().sub(start).normalize();
      const arrowLen = Math.min(arrowLenBase, span * 0.24);
      if (arrowLen > 0.08) {
        arrowSpecs.push({
          tip: start.clone(),
          dir: dir.clone().negate(),
          len: arrowLen,
        });
        arrowSpecs.push({
          tip: end.clone(),
          dir,
          len: arrowLen,
        });
      }
    };

    // Length (X): horizontal line at y = minY, z = maxZ + offset spanning minX..maxX
    if (length > 1e-4) {
      const zDim = maxZ + offset;
      const zExtEnd = zDim + overshoot;
      const pStart = new THREE.Vector3(minX, minY, zDim);
      const pEnd = new THREE.Vector3(maxX, minY, zDim);
      dimLinePts.push(pStart, pEnd);
      extLinePts.push(
        new THREE.Vector3(minX, minY, maxZ),
        new THREE.Vector3(minX, minY, zExtEnd),
        new THREE.Vector3(maxX, minY, maxZ),
        new THREE.Vector3(maxX, minY, zExtEnd),
      );
      addArrowPair(pStart, pEnd, length);
      anchors.push({
        axis: 'length',
        value: length,
        worldMidpoint: new THREE.Vector3((minX + maxX) * 0.5, minY, zDim),
      });
    }

    // Width (Z): horizontal line at y = minY, x = maxX + offset spanning minZ..maxZ
    if (width > 1e-4) {
      const xDim = maxX + offset;
      const xExtEnd = xDim + overshoot;
      const pStart = new THREE.Vector3(xDim, minY, minZ);
      const pEnd = new THREE.Vector3(xDim, minY, maxZ);
      dimLinePts.push(pStart, pEnd);
      extLinePts.push(
        new THREE.Vector3(maxX, minY, minZ),
        new THREE.Vector3(xExtEnd, minY, minZ),
        new THREE.Vector3(maxX, minY, maxZ),
        new THREE.Vector3(xExtEnd, minY, maxZ),
      );
      addArrowPair(pStart, pEnd, width);
      anchors.push({
        axis: 'width',
        value: width,
        worldMidpoint: new THREE.Vector3(xDim, minY, (minZ + maxZ) * 0.5),
      });
    }

    // Height (Y): vertical line at x = maxX + offset, z = maxZ + offset spanning minY..maxY
    if (height > 1e-4) {
      const xDim = maxX + offset;
      const zDim = maxZ + offset;
      const diagOver = overshoot * 0.5;
      const pStart = new THREE.Vector3(xDim, minY, zDim);
      const pEnd = new THREE.Vector3(xDim, maxY, zDim);
      dimLinePts.push(pStart, pEnd);
      extLinePts.push(
        new THREE.Vector3(maxX, minY, maxZ),
        new THREE.Vector3(xDim + diagOver, minY, zDim + diagOver),
        new THREE.Vector3(maxX, maxY, maxZ),
        new THREE.Vector3(xDim + diagOver, maxY, zDim + diagOver),
      );
      addArrowPair(pStart, pEnd, height);
      anchors.push({
        axis: 'height',
        value: height,
        worldMidpoint: new THREE.Vector3(xDim, (minY + maxY) * 0.5, zDim),
      });
    }

    if (extLinePts.length > 0) {
      const extGeom = new THREE.BufferGeometry().setFromPoints(extLinePts);
      const extMat = new THREE.LineBasicMaterial({
        color: 0x64748b,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      });
      const extLines = new THREE.LineSegments(extGeom, extMat);
      extLines.raycast = NOOP_RAYCAST;
      extLines.renderOrder = 4;
      this.overallDimensionsGroup.add(extLines);
    }

    if (dimLinePts.length > 0) {
      const dimGeom = new THREE.BufferGeometry().setFromPoints(dimLinePts);
      const dimMat = new THREE.LineBasicMaterial({
        color: 0xcbd5e1,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      });
      const dimLines = new THREE.LineSegments(dimGeom, dimMat);
      dimLines.raycast = NOOP_RAYCAST;
      dimLines.renderOrder = 4;
      this.overallDimensionsGroup.add(dimLines);
    }

    const upVec = new THREE.Vector3(0, 1, 0);
    for (const spec of arrowSpecs) {
      const radius = spec.len * 0.3;
      const coneGeom = new THREE.ConeGeometry(radius, spec.len, 10);
      const coneMat = new THREE.MeshBasicMaterial({
        color: 0xcbd5e1,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
      });
      const cone = new THREE.Mesh(coneGeom, coneMat);
      cone.quaternion.setFromUnitVectors(upVec, spec.dir);
      cone.position
        .copy(spec.tip)
        .addScaledVector(spec.dir, -spec.len * 0.5);
      cone.raycast = NOOP_RAYCAST;
      cone.renderOrder = 4;
      this.overallDimensionsGroup.add(cone);
    }

    this.overallLabelAnchors = anchors;
    this.overallDimensionsGroup.visible = anchors.length > 0;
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
      if (!entry.mesh.visible || this.hiddenInstanceIds.has(entry.instanceId)) {
        continue;
      }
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

  private measureEdgeScreenDistance(
    edge: PartEdge,
    inst: PartInstance,
    clientX: number,
    clientY: number,
  ): { distPx: number; worldPoint: THREE.Vector3; camDist: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    this.activeCamera.updateMatrixWorld(true);
    this.activeCamera.updateProjectionMatrix();

    const frame = getWorldEdgeFrame(edge, this.getDisplayedInstance(inst));
    const wA = new THREE.Vector3(frame.start.x, frame.start.y, frame.start.z);
    const wB = new THREE.Vector3(frame.end.x, frame.end.y, frame.end.z);

    if (this.activeCamera instanceof THREE.PerspectiveCamera) {
      const invMat = this.activeCamera.matrixWorldInverse;
      const vA = wA.clone().applyMatrix4(invMat);
      const vB = wB.clone().applyMatrix4(invMat);
      const nearZ = -(this.activeCamera.near + 1e-3);
      if (vA.z > nearZ && vB.z > nearZ) return null;
      if (vA.z > nearZ) {
        const t = (nearZ - vA.z) / (vB.z - vA.z);
        wA.lerp(wB, t);
      } else if (vB.z > nearZ) {
        const t = (nearZ - vB.z) / (vA.z - vB.z);
        wB.lerp(wA, t);
      }
    }

    const pA = wA.clone().project(this.activeCamera);
    const pB = wB.clone().project(this.activeCamera);
    if (
      !Number.isFinite(pA.x) ||
      !Number.isFinite(pA.y) ||
      !Number.isFinite(pB.x) ||
      !Number.isFinite(pB.y)
    ) {
      return null;
    }

    const ax = rect.left + (pA.x * 0.5 + 0.5) * rect.width;
    const ay = rect.top + (-pA.y * 0.5 + 0.5) * rect.height;
    const bx = rect.left + (pB.x * 0.5 + 0.5) * rect.width;
    const by = rect.top + (-pB.y * 0.5 + 0.5) * rect.height;

    const abx = bx - ax;
    const aby = by - ay;
    const lenSq = abx * abx + aby * aby;
    const t =
      lenSq > 1e-6
        ? clamp(((clientX - ax) * abx + (clientY - ay) * aby) / lenSq, 0, 1)
        : 0;
    const cx = ax + t * abx;
    const cy = ay + t * aby;
    const distPx = Math.hypot(clientX - cx, clientY - cy);

    const worldPoint = new THREE.Vector3().lerpVectors(wA, wB, t);
    const camDist = worldPoint.distanceTo(this.activeCamera.position);
    return { distPx, worldPoint, camDist };
  }

  private isEdgeVisibleFromCamera(
    entry: InstanceRenderEntry,
    edgeId: string,
    inst: PartInstance,
    worldPoint: THREE.Vector3,
  ): boolean {
    const adjFaceIds = entry.edgeToFaceIds.get(edgeId);
    if (!adjFaceIds || adjFaceIds.length === 0) return true;

    const toCam = new THREE.Vector3();
    if (this.activeCamera instanceof THREE.OrthographicCamera) {
      this.activeCamera.getWorldDirection(toCam).negate();
    } else {
      toCam.subVectors(this.activeCamera.position, worldPoint).normalize();
    }

    const displayInst = this.getDisplayedInstance(inst);
    for (const fid of adjFaceIds) {
      const face = entry.partRef.faces.find((f) => f.id === fid);
      if (!face) continue;
      const frame = getWorldFaceFrame(face, displayInst);
      const dot =
        frame.normal.x * toCam.x +
        frame.normal.y * toCam.y +
        frame.normal.z * toCam.z;
      if (dot > -0.02) {
        return true;
      }
    }
    return false;
  }

  private isPointOccludedByOtherMesh(
    worldPoint: THREE.Vector3,
    targetInstanceId: string,
    clientX: number,
    clientY: number,
  ): boolean {
    const ray = this.buildRayFromClient(clientX, clientY);
    if (!ray) return false;

    const pointDist = ray.origin.distanceTo(worldPoint);
    const otherMeshes: THREE.Mesh[] = [];
    for (const entry of this.entries.values()) {
      if (
        entry.instanceId !== targetInstanceId &&
        entry.mesh.visible &&
        !this.hiddenInstanceIds.has(entry.instanceId)
      ) {
        otherMeshes.push(entry.mesh);
      }
    }
    if (otherMeshes.length === 0) return false;

    this.raycaster.set(ray.origin, ray.direction);
    const hits = this.raycaster.intersectObjects(otherMeshes, false);
    if (hits.length === 0) return false;
    return hits[0].distance < pointDist - 0.15;
  }

  private findClosestEdgeOnFace(
    instanceId: string,
    faceId: string,
    clientX: number,
    clientY: number,
    maxDistPx: number,
  ): { instanceId: string; edgeId: string; distPx: number } | null {
    if (!this.state || this.hiddenInstanceIds.has(instanceId)) return null;
    const entry = this.entries.get(instanceId);
    const inst = this.state.instances.find((i) => i.id === instanceId);
    if (!entry || !inst) return null;

    const edgeIds = entry.faceToEdgeIds.get(faceId);
    if (!edgeIds || edgeIds.length === 0) return null;

    let best: { instanceId: string; edgeId: string; distPx: number } | null = null;
    for (const edgeId of edgeIds) {
      const edge = entry.partEdges.find((e) => e.id === edgeId);
      if (!edge) continue;
      const m = this.measureEdgeScreenDistance(edge, inst, clientX, clientY);
      if (!m || m.distPx > maxDistPx) continue;
      if (!best || m.distPx < best.distPx) {
        best = { instanceId, edgeId, distPx: m.distPx };
      }
    }
    return best;
  }

  private findClosestVisibleEdgeAcrossInstances(
    clientX: number,
    clientY: number,
    maxDistPx: number,
    excludeInstanceId: string | null,
  ): { instanceId: string; edgeId: string } | null {
    if (!this.state) return null;
    const candidates: Array<{
      instanceId: string;
      edgeId: string;
      distPx: number;
      camDist: number;
    }> = [];

    for (const inst of this.state.instances) {
      if (excludeInstanceId && inst.id === excludeInstanceId) continue;
      if (this.hiddenInstanceIds.has(inst.id)) continue;
      const entry = this.entries.get(inst.id);
      if (!entry || !entry.mesh.visible) continue;
      for (const edge of entry.partEdges) {
        const m = this.measureEdgeScreenDistance(edge, inst, clientX, clientY);
        if (!m || m.distPx > maxDistPx) continue;
        if (!this.isEdgeVisibleFromCamera(entry, edge.id, inst, m.worldPoint)) {
          continue;
        }
        if (this.isPointOccludedByOtherMesh(m.worldPoint, inst.id, clientX, clientY)) {
          continue;
        }
        candidates.push({
          instanceId: inst.id,
          edgeId: edge.id,
          distPx: m.distPx,
          camDist: m.camDist,
        });
      }
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      if (Math.abs(a.distPx - b.distPx) > 2.5) {
        return a.distPx - b.distPx;
      }
      return a.camDist - b.camDist;
    });
    return { instanceId: candidates[0].instanceId, edgeId: candidates[0].edgeId };
  }

  private resolveMatePickTarget(
    clientX: number,
    clientY: number,
    shiftHeld: boolean,
  ):
    | { kind: 'edge'; instanceId: string; edgeId: string }
    | { kind: 'face'; instanceId: string; faceId: string }
    | null {
    if (!this.state || this.state.activeTool !== 'mate') return null;
    const { facePickA, edgePickA } = this.state;
    const hit = this.raycastParts(clientX, clientY);

    // Once Face A is picked, Pick 2 strictly targets faces (never edges)
    if (facePickA !== null) {
      if (hit && hit.faceId) {
        return { kind: 'face', instanceId: hit.instanceId, faceId: hit.faceId };
      }
      return null;
    }

    // Once Edge A is picked, Pick 2 strictly targets edges on other instances ONLY while Shift is held
    if (edgePickA !== null) {
      if (!shiftHeld) {
        return null;
      }
      if (hit && hit.faceId && hit.instanceId !== edgePickA.instanceId) {
        const hitFaceEdge = this.findClosestEdgeOnFace(
          hit.instanceId,
          hit.faceId,
          clientX,
          clientY,
          EDGE_SNAP_PX,
        );
        if (hitFaceEdge) {
          return {
            kind: 'edge',
            instanceId: hitFaceEdge.instanceId,
            edgeId: hitFaceEdge.edgeId,
          };
        }
      }
      const fallbackEdge = this.findClosestVisibleEdgeAcrossInstances(
        clientX,
        clientY,
        EDGE_SNAP_PX,
        edgePickA.instanceId,
      );
      if (fallbackEdge) {
        return {
          kind: 'edge',
          instanceId: fallbackEdge.instanceId,
          edgeId: fallbackEdge.edgeId,
        };
      }
      return null;
    }

    // Pick 1 without Shift: ALWAYS pick the Face, never an edge
    if (!shiftHeld) {
      if (hit && hit.faceId) {
        return { kind: 'face', instanceId: hit.instanceId, faceId: hit.faceId };
      }
      return null;
    }

    // Pick 1 with Shift held: strictly pick Edge A (nearest edge on hit face, or visible silhouette edge)
    if (hit && hit.faceId) {
      const hitFaceEdge = this.findClosestEdgeOnFace(
        hit.instanceId,
        hit.faceId,
        clientX,
        clientY,
        EDGE_SNAP_PX,
      );
      if (hitFaceEdge) {
        return {
          kind: 'edge',
          instanceId: hitFaceEdge.instanceId,
          edgeId: hitFaceEdge.edgeId,
        };
      }
    }

    const silhouetteEdge = this.findClosestVisibleEdgeAcrossInstances(
      clientX,
      clientY,
      EDGE_SNAP_PX,
      null,
    );
    if (silhouetteEdge) {
      return {
        kind: 'edge',
        instanceId: silhouetteEdge.instanceId,
        edgeId: silhouetteEdge.edgeId,
      };
    }

    return null;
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

  private buildScreenDragPlane(anchor: THREE.Vector3): {
    plane: THREE.Plane;
    normal: Vec3;
  } {
    this.activeCamera.updateMatrixWorld();
    const camFwd = new THREE.Vector3();
    this.activeCamera.getWorldDirection(camFwd);
    const normal = computeScreenDragPlaneNormal({
      x: camFwd.x,
      y: camFwd.y,
      z: camFwd.z,
    });
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
      new THREE.Vector3(normal.x, normal.y, normal.z),
      anchor,
    );
    return { plane, normal };
  }

  private intersectScreenPlane(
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
    if (
      !Number.isFinite(pt.x) ||
      !Number.isFinite(pt.y) ||
      !Number.isFinite(pt.z)
    ) {
      return null;
    }
    return pt;
  }

  private reanchorDragMode(nextMode: DragMode): void {
    const drag = this.dragState;
    if (!drag || drag.mode === nextMode) return;

    const prevMode = drag.mode;

    // Move grab point along with the part so the plane passes cleanly through the current part grab point
    const grabPoint = drag.p0.clone().add(drag.currentPos).sub(drag.P0);
    const ray = this.buildRayFromClient(drag.lastClientX, drag.lastClientY);

    let nextPlane: THREE.Plane;
    let nextScreenNormal: Vec3 | null = null;
    let nextP0: THREE.Vector3 | null = null;

    if (nextMode === 'vertical') {
      nextPlane = this.buildVerticalDragPlane(grabPoint);
      if (ray) {
        nextP0 = this.intersectVerticalPlane(ray, nextPlane);
      }
    } else if (nextMode === 'screen') {
      const built = this.buildScreenDragPlane(grabPoint);
      nextPlane = built.plane;
      nextScreenNormal = built.normal;
      if (ray) {
        nextP0 = this.intersectScreenPlane(ray, nextPlane);
      }
    } else {
      nextPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -grabPoint.y);
      if (ray) {
        nextP0 = this.intersectHorizontalPlane(ray, grabPoint.y);
      }
    }

    drag.mode = nextMode;
    drag.plane = nextPlane;
    drag.screenPlaneNormal = nextScreenNormal;
    drag.p0.copy(nextP0 ?? grabPoint);
    drag.P0.copy(drag.currentPos);

    if (nextMode === 'vertical') {
      const off = this.getExplodeOffset(drag.instanceId);
      this.updateDropLine(
        new THREE.Vector3(
          drag.currentPos.x + off.x,
          drag.currentPos.y + off.y,
          drag.currentPos.z + off.z,
        ),
      );
      this.callbacks.onVerticalDragChange?.({
        active: true,
        deltaY: cleanZero(drag.currentPos.y - drag.initialDragY),
        worldY: cleanZero(drag.currentPos.y),
      });
    } else if (prevMode === 'vertical') {
      this.hideDropLine();
      this.callbacks.onVerticalDragChange?.({
        active: false,
        deltaY: 0,
        worldY: cleanZero(drag.currentPos.y),
      });
    }

    if (nextMode === 'screen' && nextScreenNormal) {
      this.callbacks.onScreenDragChange?.({
        active: true,
        planeLabel: getScreenDragPlaneLabel(nextScreenNormal),
      });
    } else if (prevMode === 'screen') {
      this.callbacks.onScreenDragChange?.({
        active: false,
        planeLabel: '3D',
      });
    }
  }

  private endActiveDrag(reapplyExplode: boolean): void {
    if (!this.dragState) return;
    const wasVertical = this.dragState.mode === 'vertical';
    const wasScreen = this.dragState.mode === 'screen';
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
    if (wasScreen) {
      this.callbacks.onScreenDragChange?.({
        active: false,
        planeLabel: '3D',
      });
    }
    if (reapplyExplode && this.state?.exploded) {
      this.recomputeExplodeOffsets(this.state);
      this.applyDisplayedMeshTransforms();
    }
  }

  private handleContextMenu = (event: MouseEvent): void => {
    if (this.disposed) return;
    // Always suppress native browser context menu over the 3D viewport so
    // clean right-click opens our picking menu and right-drag orbits smoothly.
    event.preventDefault();
  };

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

    this.shiftHeld = event.shiftKey;
    this.lastPointerPos = { x: event.clientX, y: event.clientY };

    // Immediately cancel any running camera transition when user interacts with viewport
    this.cancelCameraTransition();

    // Track clean right-click without breaking OrbitControls right-drag orbit
    if (event.button === 2) {
      this.rightClickDown = {
        x: event.clientX,
        y: event.clientY,
        shiftKey: event.shiftKey,
        active: true,
      };
      return;
    }

    // Only intercept primary left-click without Alt (Alt+Left & Right-drag orbit normally)
    if (event.button !== 0 || event.altKey) {
      return;
    }

    // Dismiss any open right-click picking menu on canvas left-click
    this.callbacks.onPickMenuDismiss?.();

    // If TransformControls is active and pointer is over a gizmo handle, let TransformControls handle it
    if (
      this.state.activeTool === 'rotate' &&
      this.transformControls.enabled &&
      (this.transformControls.axis !== null || this.transformControls.dragging)
    ) {
      return;
    }

    const hit = this.raycastParts(event.clientX, event.clientY);
    this.hoveredInstanceId = hit ? hit.instanceId : null;

    if (isFacePickTool(this.state.activeTool)) {
      if (this.state.activeTool === 'paint') {
        if (hit && hit.faceId) {
          event.stopImmediatePropagation();
          this.callbacks.onPaintFacePick?.(hit.instanceId, hit.faceId);
          return;
        }
        // Clicked empty space in Paint mode: let OrbitControls orbit without exiting Paint mode
        return;
      }

      if (this.state.activeTool === 'look-normal') {
        if (hit && hit.faceId) {
          event.stopImmediatePropagation();
          this.lookNormalToFace(hit.instanceId, hit.faceId);
          this.callbacks.onPickFace(hit.instanceId, hit.faceId);
          return;
        }
        // Clicked empty space in look-normal mode: allow orbit drag; cancel on click (< 5px)
        this.emptyPointerDown = { x: event.clientX, y: event.clientY };
        return;
      }

      if (this.state.activeTool === 'mate') {
        const target = this.resolveMatePickTarget(
          event.clientX,
          event.clientY,
          this.shiftHeld,
        );
        if (target) {
          event.stopImmediatePropagation();
          if (target.kind === 'edge') {
            this.callbacks.onPickEdge(target.instanceId, target.edgeId);
          } else {
            this.callbacks.onPickFace(target.instanceId, target.faceId);
          }
          return;
        }
        if (!hit) {
          this.emptyPointerDown = { x: event.clientX, y: event.clientY };
        }
        return;
      }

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

    if (this.state.activeTool === 'fix') {
      if (hit) {
        event.stopImmediatePropagation();
        this.callbacks.onPartFixPick?.(hit.instanceId);
        return;
      }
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

    // Move tool (`activeTool === 'move'`): direct XZ drag + Shift-drag vertical Y + Ctrl-drag screen plane
    if (hit) {
      const inst = this.state.instances.find((i) => i.id === hit.instanceId);
      if (!inst) return;

      // Prevent OrbitControls from orbiting/panning while dragging a part
      event.stopImmediatePropagation();
      if (event.ctrlKey) {
        event.preventDefault();
      }
      this.orbitControls.enabled = false;
      this.callbacks.onSelectInstance(hit.instanceId);

      const mode = resolveDragMode(event.shiftKey, event.ctrlKey);
      const P0 = new THREE.Vector3(
        inst.position[0],
        inst.position[1],
        inst.position[2],
      );

      let plane: THREE.Plane;
      let screenPlaneNormal: Vec3 | null = null;
      if (mode === 'vertical') {
        plane = this.buildVerticalDragPlane(hit.point);
      } else if (mode === 'screen') {
        const built = this.buildScreenDragPlane(hit.point);
        plane = built.plane;
        screenPlaneNormal = built.normal;
      } else {
        plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -hit.point.y);
      }

      this.dragState = {
        instanceId: hit.instanceId,
        mode,
        p0: hit.point.clone(),
        P0: P0.clone(),
        currentPos: P0.clone(),
        initialDragY: P0.y,
        plane,
        screenPlaneNormal,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
        snapshotPushed: false,
      };

      if (mode === 'vertical') {
        const off = this.getExplodeOffset(hit.instanceId);
        this.updateDropLine(
          new THREE.Vector3(P0.x + off.x, P0.y + off.y, P0.z + off.z),
        );
        this.callbacks.onVerticalDragChange?.({
          active: true,
          deltaY: 0,
          worldY: cleanZero(P0.y),
        });
      } else if (mode === 'screen' && screenPlaneNormal) {
        this.callbacks.onScreenDragChange?.({
          active: true,
          planeLabel: getScreenDragPlaneLabel(screenPlaneNormal),
        });
      }
      return;
    }

    // Clicked empty space in move mode: let OrbitControls orbit; cancel on click (< 5px)
    this.emptyPointerDown = { x: event.clientX, y: event.clientY };
  };

  private handlePointerLeave = (): void => {
    if (this.disposed) return;
    this.lastPointerPos = null;
    this.hoveredInstanceId = null;
    if (!this.dragState) {
      let needsRebuild = false;
      if (this.hoverFixInstanceId !== null) {
        this.hoverFixInstanceId = null;
        needsRebuild = true;
      }
      if (this.hoverFace !== null || this.hoverEdge !== null) {
        this.hoverFace = null;
        this.hoverEdge = null;
        needsRebuild = true;
      }
      if (needsRebuild) {
        this.renderer.domElement.style.cursor = 'default';
        this.rebuildFaceOverlays();
        this.emitFaceBadges(true);
      }
    }
  };

  private updateHoverAtClientPoint(clientX: number, clientY: number): void {
    if (this.disposed || !this.state) return;

    const rect = this.renderer.domElement.getBoundingClientRect();
    const insideCanvas =
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom;
    const partHit = insideCanvas ? this.raycastParts(clientX, clientY) : null;
    this.hoveredInstanceId = partHit ? partHit.instanceId : null;

    // Hover highlight when Fix tool (`K` -> `I`) is active
    if (this.state.activeTool === 'fix') {
      const nextFixId = partHit ? partHit.instanceId : null;
      if (
        nextFixId !== this.hoverFixInstanceId ||
        this.hoverFace !== null ||
        this.hoverEdge !== null
      ) {
        this.hoverFixInstanceId = nextFixId;
        this.hoverFace = null;
        this.hoverEdge = null;
        this.renderer.domElement.style.cursor = nextFixId
          ? 'pointer'
          : 'default';
        this.rebuildFaceOverlays();
        this.emitFaceBadges(true);
      }
      return;
    }

    if (this.hoverFixInstanceId !== null) {
      this.hoverFixInstanceId = null;
      this.rebuildFaceOverlays();
    }

    // Hover logical face/edge preview when a face-picking tool (alignment or measure) is active
    if (isFacePickTool(this.state.activeTool)) {
      let nextHoverFace: HoverFaceState | null = null;
      let nextHoverEdge: HoverEdgeState | null = null;

      if (insideCanvas) {
        if (this.state.activeTool === 'mate') {
          const target = this.resolveMatePickTarget(
            clientX,
            clientY,
            this.shiftHeld,
          );
          if (target?.kind === 'edge') {
            nextHoverEdge = {
              instanceId: target.instanceId,
              edgeId: target.edgeId,
            };
          } else if (target?.kind === 'face') {
            nextHoverFace = {
              instanceId: target.instanceId,
              faceId: target.faceId,
            };
          }
        } else if (partHit && partHit.faceId) {
          nextHoverFace = {
            instanceId: partHit.instanceId,
            faceId: partHit.faceId,
          };
        }
      }

      const prevFace = this.hoverFace;
      const prevEdge = this.hoverEdge;
      const sameFace =
        prevFace?.instanceId === nextHoverFace?.instanceId &&
        prevFace?.faceId === nextHoverFace?.faceId;
      const sameEdge =
        prevEdge?.instanceId === nextHoverEdge?.instanceId &&
        prevEdge?.edgeId === nextHoverEdge?.edgeId;
      if (!sameFace || !sameEdge) {
        this.hoverFace = nextHoverFace;
        this.hoverEdge = nextHoverEdge;
        this.renderer.domElement.style.cursor =
          nextHoverFace || nextHoverEdge ? 'pointer' : 'default';
        this.rebuildFaceOverlays();
        this.emitFaceBadges(true);
      }
    } else if (this.hoverFace !== null || this.hoverEdge !== null) {
      this.hoverFace = null;
      this.hoverEdge = null;
      this.renderer.domElement.style.cursor = 'default';
      this.rebuildFaceOverlays();
      this.emitFaceBadges(true);
    } else {
      this.renderer.domElement.style.cursor = 'default';
    }
  }

  private refreshHoverFromLastPointer(): void {
    if (this.disposed || !this.state || this.dragState) return;
    if (this.lastPointerPos) {
      this.updateHoverAtClientPoint(
        this.lastPointerPos.x,
        this.lastPointerPos.y,
      );
    } else if (!this.shiftHeld && this.hoverEdge !== null) {
      this.hoverEdge = null;
      this.rebuildFaceOverlays();
      this.emitFaceBadges(true);
    }
  }

  private handlePointerMove = (event: PointerEvent): void => {
    if (this.disposed || !this.state) return;

    this.shiftHeld = event.shiftKey;
    this.lastPointerPos = { x: event.clientX, y: event.clientY };

    if (this.rightClickDown?.active) {
      const dx = event.clientX - this.rightClickDown.x;
      const dy = event.clientY - this.rightClickDown.y;
      if (Math.hypot(dx, dy) >= CLICK_DRAG_THRESHOLD_PX) {
        this.rightClickDown.active = false;
      }
    }

    // Active direct drag
    if (this.dragState) {
      this.dragState.lastClientX = event.clientX;
      this.dragState.lastClientY = event.clientY;

      // Sync Shift/Ctrl modifier state in case keys changed outside window focus
      const wantMode = resolveDragMode(event.shiftKey, event.ctrlKey);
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
      } else if (drag.mode === 'vertical') {
        const pt = this.intersectVerticalPlane(ray, drag.plane);
        if (!pt) return;

        const dy = clamp(pt.y - drag.p0.y, -MAX_DRAG_DELTA, MAX_DRAG_DELTA);
        if (!Number.isFinite(dy)) return;

        nextX = cleanZero(drag.P0.x);
        nextY = snapValue(drag.P0.y + dy, snap);
        nextZ = cleanZero(drag.P0.z);
      } else {
        const pt = this.intersectScreenPlane(ray, drag.plane);
        if (!pt || !drag.screenPlaneNormal) return;

        const target = computeScreenPlaneTargetPosition(
          { x: drag.P0.x, y: drag.P0.y, z: drag.P0.z },
          { x: drag.p0.x, y: drag.p0.y, z: drag.p0.z },
          { x: pt.x, y: pt.y, z: pt.z },
          drag.screenPlaneNormal,
          snap,
          MAX_DRAG_DELTA,
        );
        nextX = target.x;
        nextY = target.y;
        nextZ = target.z;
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

      const off = this.getExplodeOffset(drag.instanceId);
      const entry = this.entries.get(drag.instanceId);
      if (entry) {
        entry.mesh.position.set(
          nextX + off.x,
          nextY + off.y,
          nextZ + off.z,
        );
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
        this.updateDropLine(
          new THREE.Vector3(nextX + off.x, nextY + off.y, nextZ + off.z),
        );
        this.callbacks.onVerticalDragChange?.({
          active: true,
          deltaY: cleanZero(nextY - drag.initialDragY),
          worldY: cleanZero(nextY),
        });
      }
      return;
    }

    this.updateHoverAtClientPoint(event.clientX, event.clientY);
  };

  private handlePointerUp = (event: PointerEvent): void => {
    if (this.disposed) return;

    if (
      this.rightClickDown &&
      (event.button === 2 || event.type === 'pointercancel')
    ) {
      const down = this.rightClickDown;
      this.rightClickDown = null;
      if (event.type === 'pointerup' && down.active) {
        const dist = Math.hypot(
          event.clientX - down.x,
          event.clientY - down.y,
        );
        if (dist < CLICK_DRAG_THRESHOLD_PX) {
          const useShift =
            event.shiftKey || down.shiftKey || this.shiftHeld;
          const candidates = this.queryPickMenuCandidatesAtClient(
            event.clientX,
            event.clientY,
            useShift,
          );
          if (candidates.length > 0) {
            this.callbacks.onPickMenuRequest?.({
              clientX: event.clientX,
              clientY: event.clientY,
              shiftKey: useShift,
              candidates,
            });
          } else {
            this.callbacks.onPickMenuDismiss?.();
          }
        }
      }
      return;
    }

    if (this.dragState) {
      this.endActiveDrag(true);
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
    if (this.disposed) return;
    const nextShift = event.shiftKey || event.key === 'Shift';
    const shiftChanged = nextShift !== this.shiftHeld;
    this.shiftHeld = nextShift;

    if (this.dragState) {
      if (event.key === 'Shift' || event.key === 'Control') {
        const wantMode = resolveDragMode(
          nextShift,
          event.ctrlKey || event.key === 'Control',
        );
        this.reanchorDragMode(wantMode);
      }
      return;
    }

    if (shiftChanged && this.state?.activeTool === 'mate') {
      this.refreshHoverFromLastPointer();
    }
  };

  private handleKeyUp = (event: KeyboardEvent): void => {
    if (this.disposed) return;
    const nextShift = event.key === 'Shift' ? false : event.shiftKey;
    const shiftChanged = nextShift !== this.shiftHeld;
    this.shiftHeld = nextShift;

    if (this.dragState) {
      if (event.key === 'Shift' || event.key === 'Control') {
        const ctrlHeld = event.key === 'Control' ? false : event.ctrlKey;
        const wantMode = resolveDragMode(nextShift, ctrlHeld);
        this.reanchorDragMode(wantMode);
      }
      return;
    }

    if (shiftChanged && this.state?.activeTool === 'mate') {
      this.refreshHoverFromLastPointer();
    }
  };

  private handleWindowBlur = (): void => {
    if (this.disposed) return;
    this.rightClickDown = null;
    if (this.shiftHeld) {
      this.shiftHeld = false;
      if (this.state?.activeTool === 'mate') {
        this.refreshHoverFromLastPointer();
      }
    }
  };

  private handleTransformDraggingChanged = (event: { value: unknown }): void => {
    const dragging = Boolean(event.value);
    this.orbitControls.enabled = !dragging;
    this.rotateSnapshotPushed = false;
    if (!dragging && this.state?.exploded) {
      this.recomputeExplodeOffsets(this.state);
      this.applyDisplayedMeshTransforms();
    }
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

    const off = this.getExplodeOffset(instanceId);
    const q = obj.quaternion.clone().normalize();
    const p = obj.position;
    this.callbacks.onTransformUpdate(
      instanceId,
      [
        cleanZero(p.x - off.x),
        cleanZero(p.y - off.y),
        cleanZero(p.z - off.z),
      ],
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

    const entry = this.entries.get(instanceId);
    if (entry) {
      entry.mesh.updateMatrixWorld(true);
      const worldPt = new THREE.Vector3(
        face.centroid.x,
        face.centroid.y,
        face.centroid.z,
      ).applyMatrix4(entry.mesh.matrixWorld);
      return this.projectWorldPointToClient(worldPt);
    }

    const frame = getWorldFaceFrame(face, this.getDisplayedInstance(inst));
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

    const entry = this.entries.get(instanceId);
    if (entry) {
      entry.mesh.updateMatrixWorld(true);
      const worldPt = new THREE.Vector3(0, 0, 0).applyMatrix4(
        entry.mesh.matrixWorld,
      );
      return this.projectWorldPointToClient(worldPt);
    }

    const displayInst = this.getDisplayedInstance(inst);
    return this.projectWorldPointToClient(
      new THREE.Vector3(
        displayInst.position[0],
        displayInst.position[1],
        displayInst.position[2],
      ),
    );
  }

  public getDisplayedPosition(instanceId: string): Vec3 | null {
    const entry = this.entries.get(instanceId);
    if (!entry) return null;
    return {
      x: cleanZero(entry.mesh.position.x),
      y: cleanZero(entry.mesh.position.y),
      z: cleanZero(entry.mesh.position.z),
    };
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

  public listEdges(instanceId: string): {
    id: string;
    start: Vec3;
    end: Vec3;
    midpoint: Vec3;
    direction: Vec3;
    length: number;
  }[] {
    if (!this.state) return [];
    const inst = this.state.instances.find((i) => i.id === instanceId);
    if (!inst) return [];
    const entry = this.entries.get(instanceId);
    const part = entry?.partRef ?? this.state.resolvePart(inst.partId);
    if (!part) return [];
    const edges = entry?.partEdges ?? extractPartEdges(part);

    return edges.map((edge) => {
      const frame = getWorldEdgeFrame(edge, inst);
      return {
        id: edge.id,
        start: frame.start,
        end: frame.end,
        midpoint: frame.midpoint,
        direction: frame.direction,
        length: frame.length,
      };
    });
  }

  public projectEdgeToScreen(
    instanceId: string,
    edgeId: string,
  ): { x: number; y: number } | null {
    if (!this.state) return null;
    const inst = this.state.instances.find((i) => i.id === instanceId);
    if (!inst) return null;
    const entry = this.entries.get(instanceId);
    const part = entry?.partRef ?? this.state.resolvePart(inst.partId);
    if (!part) return null;
    const edges = entry?.partEdges ?? extractPartEdges(part);
    const edge = edges.find((e) => e.id === edgeId);
    if (!edge) return null;

    if (entry) {
      entry.mesh.updateMatrixWorld(true);
      const worldPt = new THREE.Vector3(
        edge.midpoint.x,
        edge.midpoint.y,
        edge.midpoint.z,
      ).applyMatrix4(entry.mesh.matrixWorld);
      return this.projectWorldPointToClient(worldPt);
    }

    const frame = getWorldEdgeFrame(edge, this.getDisplayedInstance(inst));
    return this.projectWorldPointToClient(
      new THREE.Vector3(frame.midpoint.x, frame.midpoint.y, frame.midpoint.z),
    );
  }

  private emitFaceBadges(force = false): void {
    if (!this.callbacks.onFaceBadgesChange || !this.state) return;
    const { facePickA, facePickB, edgePickA, activeTool } = this.state;

    const projectBadge = (
      pick: FacePick | null,
    ): { x: number; y: number } | null => {
      if (!pick || !this.state || this.hiddenInstanceIds.has(pick.instanceId)) {
        return null;
      }
      const inst = this.state.instances.find((i) => i.id === pick.instanceId);
      if (!inst) return null;
      const part = this.state.resolvePart(inst.partId);
      if (!part) return null;
      const face = part.faces.find((f) => f.id === pick.faceId);
      if (!face) return null;

      const frame = getWorldFaceFrame(face, this.getDisplayedInstance(inst));
      const tip = new THREE.Vector3(
        frame.centroid.x + frame.normal.x * 5.8,
        frame.centroid.y + frame.normal.y * 5.8,
        frame.centroid.z + frame.normal.z * 5.8,
      );
      return this.projectWorldPointToLocalCanvas(tip);
    };

    const projectEdgeBadge = (
      pick: EdgePick | null,
    ): { x: number; y: number } | null => {
      if (!pick || !this.state || this.hiddenInstanceIds.has(pick.instanceId)) {
        return null;
      }
      const inst = this.state.instances.find((i) => i.id === pick.instanceId);
      if (!inst) return null;
      const entry = this.entries.get(pick.instanceId);
      const part = entry?.partRef ?? this.state.resolvePart(inst.partId);
      if (!part) return null;
      const edges = entry?.partEdges ?? extractPartEdges(part);
      const edge = edges.find((e) => e.id === pick.edgeId);
      if (!edge) return null;

      const frame = getWorldEdgeFrame(edge, this.getDisplayedInstance(inst));
      const pt = this.projectWorldPointToLocalCanvas(
        new THREE.Vector3(frame.midpoint.x, frame.midpoint.y, frame.midpoint.z),
      );
      if (!pt) return null;
      return { x: pt.x, y: Math.max(16, pt.y - 18) };
    };

    const faceA = projectBadge(facePickA);
    const faceB = projectBadge(facePickB);
    const activeEdgeA =
      edgePickA ??
      (activeTool === 'mate' && this.shiftHeld && !facePickA
        ? this.hoverEdge
        : null);
    const activeEdgeB =
      activeTool === 'mate' &&
      this.shiftHeld &&
      edgePickA !== null &&
      this.hoverEdge &&
      this.hoverEdge.instanceId !== edgePickA.instanceId
        ? this.hoverEdge
        : null;
    const edgeA = projectEdgeBadge(activeEdgeA);
    const edgeB = projectEdgeBadge(activeEdgeB);

    const fmt = (p: { x: number; y: number } | null) =>
      p ? `${Math.round(p.x)},${Math.round(p.y)}` : 'null';
    const key = `${fmt(faceA)}|${fmt(faceB)}|${fmt(edgeA)}|${fmt(edgeB)}`;

    if (force || key !== this.lastBadgeKey) {
      this.lastBadgeKey = key;
      this.callbacks.onFaceBadgesChange({ faceA, faceB, edgeA, edgeB });
    }
  }

  private emitOverallDimensions(force = false): void {
    if (!this.callbacks.onOverallDimensionsChange) return;

    if (
      !this.showOverallDimensions ||
      !this.overallSize ||
      this.overallLabelAnchors.length === 0
    ) {
      if (force || this.lastOverallDimsKey !== 'null') {
        this.lastOverallDimsKey = 'null';
        this.callbacks.onOverallDimensionsChange(null);
      }
      return;
    }

    const rect = this.renderer.domElement.getBoundingClientRect();
    const hasRect = rect.width > 0 && rect.height > 0;
    this.activeCamera.updateMatrixWorld(true);
    this.activeCamera.updateProjectionMatrix();

    const labels: OverallDimensionLabel[] = this.overallLabelAnchors.map(
      (anchor) => {
        if (!hasRect) {
          return {
            axis: anchor.axis,
            value: anchor.value,
            screenX: 0,
            screenY: 0,
            visible: false,
          };
        }
        const projected = anchor.worldMidpoint
          .clone()
          .project(this.activeCamera);
        const inFront =
          Number.isFinite(projected.x) &&
          Number.isFinite(projected.y) &&
          Number.isFinite(projected.z) &&
          projected.z >= -1 &&
          projected.z <= 1;
        const screenX = (projected.x * 0.5 + 0.5) * rect.width;
        const screenY = (-projected.y * 0.5 + 0.5) * rect.height;
        const visible =
          inFront &&
          screenX >= 0 &&
          screenX <= rect.width &&
          screenY >= 0 &&
          screenY <= rect.height;
        return {
          axis: anchor.axis,
          value: anchor.value,
          screenX,
          screenY,
          visible,
        };
      },
    );

    const sz = this.overallSize;
    const key = `${sz.length.toFixed(4)},${sz.width.toFixed(4)},${sz.height.toFixed(4)}|${labels
      .map(
        (l) =>
          `${l.axis}:${l.value.toFixed(4)}:${Math.round(l.screenX)},${Math.round(l.screenY)},${l.visible ? 1 : 0}`,
      )
      .join(';')}`;

    if (force || key !== this.lastOverallDimsKey) {
      this.lastOverallDimsKey = key;
      this.callbacks.onOverallDimensionsChange({
        size: { ...sz },
        labels,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Render Loop
  // ---------------------------------------------------------------------------

  private updateOrbitPivot(): void {
    updateOrbitPivotSphere(
      this.orbitPivot,
      this.activeCamera,
      this.orbitControls.target,
    );
  }

  private startLoop(): void {
    const renderFrame = () => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(renderFrame);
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
        this.orbitControls.update();
        this.updateOrbitPivot();
      }
      this.renderer.render(this.scene, this.activeCamera);
      this.emitFaceBadges(false);
      this.emitOverallDimensions(false);
    };
    this.rafId = requestAnimationFrame(renderFrame);
  }
}
