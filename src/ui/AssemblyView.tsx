import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import * as THREE from 'three';
import {
  formatAngle,
  formatInches,
  formatLengthWithDecimal,
  tryParseLength,
} from '../dsl/units';
import type { AutoMateResult } from '../geometry/alignment';
import { measureFaces, type FaceMeasurement } from '../geometry/measurement';
import { useProjectStore } from '../store/projectStore';
import type {
  AssemblyConstraintKind,
  AssemblyHealthIssue,
  AssemblyTool,
  ConvexPart,
  FacePaint,
  PartInstance,
  PickMenuCandidate,
  ProjectionMode,
} from '../types';
import {
  AssemblyScene,
  type FaceBadgePositions,
  type OverallDimensionsOverlay,
  type PickMenuRequest,
  type ScreenDragReadout,
  type VerticalDragReadout,
} from '../viewport/AssemblyScene';
import { AssemblyHelpModal } from './AssemblyHelpModal';

const TOOL_ITEMS: Array<{ id: AssemblyTool; label: string; shortcut: string }> = [
  { id: 'move', label: 'Move', shortcut: 'G' },
  { id: 'rotate', label: 'Rotate', shortcut: 'R' },
  { id: 'parallel', label: 'Parallel', shortcut: 'P' },
  { id: 'mate', label: 'Mate', shortcut: 'M' },
  { id: 'flush', label: 'Flush', shortcut: 'F' },
  { id: 'measure', label: 'Measure', shortcut: 'D' },
  { id: 'paint', label: 'Paint', shortcut: 'C' },
];

const PAINT_STARTER_SWATCHES: ReadonlyArray<{
  label: string;
  color: string;
  translucency: number;
}> = [
  { label: 'Chalk White', color: '#f1efe8', translucency: 0 },
  { label: 'Charcoal', color: '#2f353b', translucency: 0 },
  { label: 'Navy', color: '#26466d', translucency: 0 },
  { label: 'Sage Green', color: '#708874', translucency: 0 },
  { label: 'Barn Red', color: '#8f2d27', translucency: 0 },
  { label: 'Golden Oak', color: '#c68a3e', translucency: 0.6 },
  { label: 'Walnut Stain', color: '#5c3a21', translucency: 0.55 },
  { label: 'Espresso', color: '#382519', translucency: 0.45 },
];

function getTranslucencyModeLabel(pct: number): string {
  if (pct <= 0) return 'Solid Paint';
  if (pct >= 100) return 'Bare';
  if (pct >= 65) return 'Light Wash';
  return 'Wood Stain';
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(38, 70, 109, ${alpha.toFixed(2)})`;
  const n = Number.parseInt(clean, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`;
}

function buildPaintSwatchStyle(
  color: string,
  translucency: number,
): CSSProperties {
  if (translucency <= 0.005) {
    return { backgroundColor: color };
  }
  const alpha = Math.max(0.12, Math.min(0.95, 1 - translucency));
  return {
    backgroundImage: `linear-gradient(135deg, ${hexToRgba(color, alpha)} 0%, ${hexToRgba(color, alpha)} 100%), repeating-linear-gradient(90deg, #d9b07e 0px, #d9b07e 3px, #b8844c 3px, #b8844c 5px)`,
  };
}

const PERMANENT_CONSTRAINT_TOOLS: Array<{
  id: 'parallel' | 'mate' | 'flush' | 'fix';
  label: string;
  shortcut: string;
  testId: string;
}> = [
  {
    id: 'parallel',
    label: 'Parallel',
    shortcut: 'P',
    testId: 'tool-permanent-parallel',
  },
  { id: 'mate', label: 'Mate', shortcut: 'M', testId: 'tool-permanent-mate' },
  {
    id: 'flush',
    label: 'Flush',
    shortcut: 'F',
    testId: 'tool-permanent-flush',
  },
  { id: 'fix', label: 'Fix', shortcut: 'I', testId: 'tool-fix' },
];

function formatAssemblyConstraintKind(kind: AssemblyConstraintKind): string {
  switch (kind) {
    case 'parallel':
      return 'Parallel';
    case 'mate':
      return 'Mate';
    case 'flush':
      return 'Flush';
    case 'mate-edge':
      return 'Edge Mate';
    case 'fix':
      return 'Fix';
  }
}

const GRID_SNAP_STEPS: Array<{ label: string; value: number }> = [
  { label: '1/16"', value: 0.0625 },
  { label: '1/8"', value: 0.125 },
  { label: '1/4"', value: 0.25 },
  { label: '1/2"', value: 0.5 },
  { label: '1"', value: 1 },
];

const ANGLE_SNAP_STEPS: Array<{ label: string; value: number }> = [
  { label: '15°', value: 15 },
  { label: '5°', value: 5 },
  { label: '1°', value: 1 },
];

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type.toLowerCase();
    if (
      type === 'range' ||
      type === 'color' ||
      type === 'checkbox' ||
      type === 'radio' ||
      type === 'button'
    ) {
      return false;
    }
    return true;
  }
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(
    target.closest('[contenteditable="true"], .cm-editor, .cm-content'),
  );
}

function hasOpenModal(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.querySelector('[aria-modal="true"]'));
}

function formatAutoMateFeedback(result: AutoMateResult): string {
  if (!result.applied) {
    return 'No parallel faces within 1/4"';
  }
  const parts: string[] = [];
  if (result.matesApplied > 0) {
    parts.push(
      `${result.matesApplied} ${result.matesApplied === 1 ? 'mate' : 'mates'}`,
    );
  }
  if (result.flushesApplied > 0) {
    parts.push(
      `${result.flushesApplied} ${result.flushesApplied === 1 ? 'flush' : 'flushes'}`,
    );
  }
  const summary = parts.length > 0 ? parts.join(', ') : 'aligned';
  const distLabel = formatInches(result.totalMoveDistance, 32);
  return `Snapped ${summary} (${distLabel})`;
}

function cleanZero(n: number): number {
  return Object.is(n, -0) || Math.abs(n) < 1e-6 ? 0 : n;
}

function quaternionToEulerDeg(
  quat: [number, number, number, number],
): [number, number, number] {
  const q = new THREE.Quaternion(quat[0], quat[1], quat[2], quat[3]).normalize();
  const euler = new THREE.Euler().setFromQuaternion(q, 'XYZ');
  return [
    cleanZero(THREE.MathUtils.radToDeg(euler.x)),
    cleanZero(THREE.MathUtils.radToDeg(euler.y)),
    cleanZero(THREE.MathUtils.radToDeg(euler.z)),
  ];
}

function eulerDegToQuaternion(
  deg: [number, number, number],
): [number, number, number, number] {
  const euler = new THREE.Euler(
    THREE.MathUtils.degToRad(deg[0]),
    THREE.MathUtils.degToRad(deg[1]),
    THREE.MathUtils.degToRad(deg[2]),
    'XYZ',
  );
  const q = new THREE.Quaternion().setFromEuler(euler).normalize();
  return [cleanZero(q.x), cleanZero(q.y), cleanZero(q.z), cleanZero(q.w)];
}

function parseRotationDegrees(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(?:°|deg)?$/i.exec(trimmed);
  if (!match) return null;
  const val = Number(match[1]);
  return Number.isFinite(val) ? cleanZero(val) : null;
}

function formatSignedDeltaInches(delta: number): string {
  if (!Number.isFinite(delta) || Math.abs(delta) < 1e-4) {
    return '0"';
  }
  const formatted = formatInches(Math.abs(delta), 16);
  return delta > 0 ? `+${formatted}` : `-${formatted}`;
}

function summarizePartAngle(part: ConvexPart): string | null {
  for (const face of part.faces) {
    if (face.origin === 'cut' && face.cutMeta) {
      const m = Math.abs(face.cutMeta.miterDeg);
      const b = Math.abs(face.cutMeta.bevelDeg);
      if (m > 0.01) return `${Math.round(m * 10) / 10}°`;
      if (b > 0.01) return `${Math.round(b * 10) / 10}°`;
    }
  }
  return null;
}

/**
 * Lightweight deterministic isometric SVG preview of a ConvexPart
 * (uses zero extra WebGL contexts while depicting exact miter/bevel profiles).
 */
function PartIsoThumbnail({ part }: { part: ConvexPart }) {
  const polygons = useMemo(() => {
    // Isometric camera basis
    const right = { x: 0.7071, y: 0, z: -0.7071 };
    const up = { x: -0.4082, y: 0.8165, z: -0.4082 };
    const view = { x: 0.5774, y: 0.5774, z: 0.5774 };
    const light = { x: 0.45, y: 0.82, z: 0.35 };

    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;

    const projectedFaces: Array<{
      pts: Array<{ u: number; v: number }>;
      depth: number;
      fill: string;
    }> = [];

    for (const face of part.faces) {
      if (face.vertices.length < 3) continue;
      const facing =
        face.normal.x * view.x +
        face.normal.y * view.y +
        face.normal.z * view.z;
      if (facing <= -0.05) continue;

      const pts = face.vertices.map((p) => {
        const u = p.x * right.x + p.y * right.y + p.z * right.z;
        const v = -(p.x * up.x + p.y * up.y + p.z * up.z);
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
        return { u, v };
      });

      const depth =
        face.centroid.x * view.x +
        face.centroid.y * view.y +
        face.centroid.z * view.z;

      const shade = Math.max(
        0,
        face.normal.x * light.x +
          face.normal.y * light.y +
          face.normal.z * light.z,
      );
      const r = Math.round(175 + shade * 62);
      const g = Math.round(134 + shade * 60);
      const b = Math.round(90 + shade * 52);

      projectedFaces.push({
        pts,
        depth,
        fill: `rgb(${r}, ${g}, ${b})`,
      });
    }

    if (
      !Number.isFinite(minU) ||
      !Number.isFinite(maxU) ||
      !Number.isFinite(minV) ||
      !Number.isFinite(maxV)
    ) {
      return [];
    }

    projectedFaces.sort((a, b) => a.depth - b.depth);

    const spanU = Math.max(maxU - minU, 1e-3);
    const spanV = Math.max(maxV - minV, 1e-3);
    const pad = 6;
    const size = 48;
    const scale = (size - pad * 2) / Math.max(spanU, spanV);
    const cx = (minU + maxU) / 2;
    const cy = (minV + maxV) / 2;

    return projectedFaces.map((f, idx) => ({
      key: idx,
      fill: f.fill,
      points: f.pts
        .map(
          (p) =>
            `${(size / 2 + (p.u - cx) * scale).toFixed(1)},${(
              size / 2 +
              (p.v - cy) * scale
            ).toFixed(1)}`,
        )
        .join(' '),
    }));
  }, [part]);

  return (
    <svg
      viewBox="0 0 48 48"
      className="h-12 w-12 shrink-0 rounded-md bg-[#181B20] ring-1 ring-[#2E3440]"
      aria-hidden="true"
    >
      {polygons.map((poly) => (
        <polygon
          key={poly.key}
          points={poly.points}
          fill={poly.fill}
          stroke="#231B12"
          strokeWidth="0.9"
          strokeLinejoin="round"
        />
      ))}
    </svg>
  );
}

interface AxisFieldProps {
  axis: 'X' | 'Y' | 'Z';
  ariaLabel: string;
  formattedValue: string;
  onCommit: (raw: string) => boolean;
}

function AxisInputField({
  axis,
  ariaLabel,
  formattedValue,
  onCommit,
}: AxisFieldProps) {
  const [draft, setDraft] = useState(formattedValue);
  const [focused, setFocused] = useState(false);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(formattedValue);
      setInvalid(false);
    }
  }, [formattedValue, focused]);

  const commit = () => {
    const ok = onCommit(draft);
    if (ok) {
      setInvalid(false);
    } else {
      setInvalid(true);
    }
  };

  return (
    <div className="flex items-center gap-1">
      <span className="w-3 shrink-0 text-[11px] font-medium text-[#9AA2B1]">
        {axis}
      </span>
      <input
        type="text"
        aria-label={ariaLabel}
        value={draft}
        onFocus={(e) => {
          setFocused(true);
          e.currentTarget.select();
        }}
        onChange={(e) => {
          setDraft(e.target.value);
          setInvalid(false);
        }}
        onBlur={() => {
          setFocused(false);
          commit();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commit();
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            setDraft(formattedValue);
            setInvalid(false);
            e.currentTarget.blur();
          }
        }}
        className={`w-full min-w-0 rounded bg-[#181B20] px-1.5 py-1 font-mono text-[11px] text-[#E6E8EC] ring-1 transition-colors focus:outline-none ${
          invalid
            ? 'ring-rose-500'
            : 'ring-[#2E3440] focus:ring-[#E08E45]'
        }`}
      />
    </div>
  );
}

interface SnapToggleProps {
  label: string;
  enabled: boolean;
  onToggle: () => void;
  ariaLabel: string;
}

function SnapToggle({ label, enabled, onToggle, ariaLabel }: SnapToggleProps) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-[#E6E8EC]">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label={ariaLabel}
        onClick={onToggle}
        className={`relative inline-flex h-5 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
          enabled ? 'bg-[#E08E45]' : 'bg-[#2E3440]'
        }`}
      >
        <span
          className={`text-[9px] font-bold tracking-tight transition-opacity ${
            enabled
              ? 'ml-1.5 text-[#181B20]'
              : 'ml-auto mr-1.5 text-[#9AA2B1]'
          }`}
        >
          {enabled ? 'ON' : 'OFF'}
        </span>
        <span
          className={`pointer-events-none absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
            enabled ? 'translate-x-6.5' : 'translate-x-0.5'
          }`}
        />
      </button>
    </div>
  );
}

export function AssemblyView() {
  const evaluation = useProjectStore((s) => s.evaluation);
  const partCache = useProjectStore((s) => s.partCache);
  const instances = useProjectStore((s) => s.instances);
  const assemblyConstraints = useProjectStore((s) => s.assemblyConstraints);
  const assemblyConstraintResults = useProjectStore(
    (s) => s.assemblyConstraintResults,
  );
  const assemblyConstraintSubmode = useProjectStore(
    (s) => s.assemblyConstraintSubmode,
  );
  const assemblyToolIsPermanent = useProjectStore(
    (s) => s.assemblyToolIsPermanent,
  );
  const hoveredAssemblyConstraintId = useProjectStore(
    (s) => s.hoveredAssemblyConstraintId,
  );
  const assemblyHealth = useProjectStore((s) => s.assemblyHealth);
  const hoveredAssemblyHealthId = useProjectStore(
    (s) => s.hoveredAssemblyHealthId,
  );
  const selectedInstanceId = useProjectStore((s) => s.selectedInstanceId);
  const activeTool = useProjectStore((s) => s.activeTool);
  const assemblyExploded = useProjectStore((s) => s.assemblyExploded);
  const showAssemblyDimensions = useProjectStore(
    (s) => s.showAssemblyDimensions,
  );
  const hiddenInstanceIds = useProjectStore((s) => s.hiddenInstanceIds);
  const facePickA = useProjectStore((s) => s.facePickA);
  const facePickB = useProjectStore((s) => s.facePickB);
  const edgePickA = useProjectStore((s) => s.edgePickA);
  const lastParallelPair = useProjectStore((s) => s.lastParallelPair);
  const mateFeedback = useProjectStore((s) => s.mateFeedback);
  const paintColor = useProjectStore((s) => s.paintColor);
  const paintTranslucency = useProjectStore((s) => s.paintTranslucency);
  const paintClearMode = useProjectStore((s) => s.paintClearMode);
  const gridSnap = useProjectStore((s) => s.settings.gridSnap);
  const angleSnap = useProjectStore((s) => s.settings.angleSnap);
  const pastCount = useProjectStore((s) => s.past.length);
  const futureCount = useProjectStore((s) => s.future.length);

  const isPartOrphaned = useProjectStore((s) => s.isPartOrphaned);
  const getResolvedPart = useProjectStore((s) => s.getResolvedPart);
  const spawnInstance = useProjectStore((s) => s.spawnInstance);
  const updateInstanceTransform = useProjectStore(
    (s) => s.updateInstanceTransform,
  );
  const duplicateSelectedInstance = useProjectStore(
    (s) => s.duplicateSelectedInstance,
  );
  const deleteSelectedInstance = useProjectStore(
    (s) => s.deleteSelectedInstance,
  );
  const dropSelectedToFloor = useProjectStore((s) => s.dropSelectedToFloor);
  const autoMateSelectedInstance = useProjectStore(
    (s) => s.autoMateSelectedInstance,
  );
  const setAssemblyConstraintSubmode = useProjectStore(
    (s) => s.setAssemblyConstraintSubmode,
  );
  const deleteAssemblyConstraint = useProjectStore(
    (s) => s.deleteAssemblyConstraint,
  );
  const moveAssemblyConstraint = useProjectStore(
    (s) => s.moveAssemblyConstraint,
  );
  const swapAssemblyConstraintDirection = useProjectStore(
    (s) => s.swapAssemblyConstraintDirection,
  );
  const toggleInstanceFixed = useProjectStore((s) => s.toggleInstanceFixed);
  const setHoveredAssemblyConstraintId = useProjectStore(
    (s) => s.setHoveredAssemblyConstraintId,
  );
  const setHoveredAssemblyHealthId = useProjectStore(
    (s) => s.setHoveredAssemblyHealthId,
  );
  const selectInstance = useProjectStore((s) => s.selectInstance);
  const setActiveTool = useProjectStore((s) => s.setActiveTool);
  const toggleTool = useProjectStore((s) => s.toggleTool);
  const toggleAssemblyExploded = useProjectStore(
    (s) => s.toggleAssemblyExploded,
  );
  const toggleAssemblyDimensions = useProjectStore(
    (s) => s.toggleAssemblyDimensions,
  );
  const hideInstance = useProjectStore((s) => s.hideInstance);
  const unhideLastInstance = useProjectStore((s) => s.unhideLastInstance);
  const showAllHiddenInstances = useProjectStore(
    (s) => s.showAllHiddenInstances,
  );
  const clearFacePicks = useProjectStore((s) => s.clearFacePicks);
  const flipLastParallel = useProjectStore((s) => s.flipLastParallel);
  const clearLastParallelPair = useProjectStore((s) => s.clearLastParallelPair);
  const clearMateFeedback = useProjectStore((s) => s.clearMateFeedback);
  const setPaintColor = useProjectStore((s) => s.setPaintColor);
  const setPaintTranslucency = useProjectStore((s) => s.setPaintTranslucency);
  const setPaintClearMode = useProjectStore((s) => s.setPaintClearMode);
  const selectProjectPaint = useProjectStore((s) => s.selectProjectPaint);
  const cancelActiveCommand = useProjectStore((s) => s.cancelActiveCommand);
  const undoAssembly = useProjectStore((s) => s.undoAssembly);
  const redoAssembly = useProjectStore((s) => s.redoAssembly);
  const setGridSnap = useProjectStore((s) => s.setGridSnap);
  const setAngleSnap = useProjectStore((s) => s.setAngleSnap);
  const setMode = useProjectStore((s) => s.setMode);
  const projectLoadId = useProjectStore((s) => s.projectLoadId);
  const assemblyCamera = useProjectStore((s) => s.assemblyCamera);
  const setAssemblyCamera = useProjectStore((s) => s.setAssemblyCamera);

  const viewportContainerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<AssemblyScene | null>(null);
  const pickMenuRef = useRef<HTMLDivElement | null>(null);
  const activeLoadIdRef = useRef<number>(projectLoadId);
  const prevAssemblyCameraRef = useRef(assemblyCamera);

  const [pickMenu, setPickMenu] = useState<PickMenuRequest | null>(null);
  const closePickMenu = useCallback(() => {
    setPickMenu(null);
    sceneRef.current?.setPickMenuPreview(null);
  }, []);

  const [projectionMode, setProjectionMode] = useState<ProjectionMode>(
    () => useProjectStore.getState().assemblyCamera?.projection ?? 'perspective',
  );
  const [helpOpen, setHelpOpen] = useState(false);
  const closeHelp = useCallback(() => setHelpOpen(false), []);
  const [healthOpen, setHealthOpen] = useState(false);
  const [healthInterferenceOpen, setHealthInterferenceOpen] = useState(true);
  const [healthWarningsOpen, setHealthWarningsOpen] = useState(true);
  const [healthTipsOpen, setHealthTipsOpen] = useState(false);
  const closeHealthPopover = useCallback(() => {
    setHealthOpen(false);
    setHoveredAssemblyHealthId(null);
  }, [setHoveredAssemblyHealthId]);
  const toggleHealthPopover = useCallback(() => {
    setHealthOpen((prev) => {
      if (prev) {
        setHoveredAssemblyHealthId(null);
      }
      return !prev;
    });
  }, [setHoveredAssemblyHealthId]);
  const [autoMateFeedback, setAutoMateFeedback] = useState<{
    applied: boolean;
    message: string;
  } | null>(null);
  const [verticalDrag, setVerticalDrag] = useState<VerticalDragReadout>({
    active: false,
    deltaY: 0,
    worldY: 0,
  });
  const [screenDrag, setScreenDrag] = useState<ScreenDragReadout>({
    active: false,
    planeLabel: '3D',
  });
  const [faceBadges, setFaceBadges] = useState<FaceBadgePositions>({
    faceA: null,
    faceB: null,
    edgeA: null,
    edgeB: null,
  });
  const [overallDimensions, setOverallDimensions] =
    useState<OverallDimensionsOverlay | null>(null);

  const selectedInstance: PartInstance | null = useMemo(
    () => instances.find((inst) => inst.id === selectedInstanceId) ?? null,
    [instances, selectedInstanceId],
  );

  const [labelDraft, setLabelDraft] = useState('');
  const [labelFocused, setLabelFocused] = useState(false);

  useEffect(() => {
    if (!labelFocused) {
      setLabelDraft(selectedInstance?.label ?? '');
    }
  }, [selectedInstance?.id, selectedInstance?.label, labelFocused]);

  const keptParts = useMemo(
    () => Array.from(evaluation.parts.values()),
    [evaluation.parts],
  );

  const instanceCountsByPart = useMemo(() => {
    const counts = new Map<string, number>();
    for (const inst of instances) {
      counts.set(inst.partId, (counts.get(inst.partId) ?? 0) + 1);
    }
    return counts;
  }, [instances]);

  const instanceLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const inst of instances) {
      map.set(inst.id, inst.label);
    }
    return map;
  }, [instances]);

  const inConstraintSubmode =
    assemblyConstraintSubmode || assemblyToolIsPermanent;

  const hoveredAssemblyConstraint = useMemo(
    () =>
      hoveredAssemblyConstraintId
        ? assemblyConstraints.find(
            (c) => c.id === hoveredAssemblyConstraintId,
          ) ?? null
        : null,
    [hoveredAssemblyConstraintId, assemblyConstraints],
  );

  const hoveredAssemblyHealthIssue = useMemo<AssemblyHealthIssue | null>(
    () =>
      healthOpen && hoveredAssemblyHealthId
        ? assemblyHealth.issues.find((i) => i.id === hoveredAssemblyHealthId) ??
          null
        : null,
    [healthOpen, hoveredAssemblyHealthId, assemblyHealth.issues],
  );

  const healthBuckets = useMemo(() => {
    const interference: AssemblyHealthIssue[] = [];
    const warnings: AssemblyHealthIssue[] = [];
    const tips: AssemblyHealthIssue[] = [];
    for (const issue of assemblyHealth.issues) {
      if (issue.severity === 'error') {
        interference.push(issue);
      } else if (issue.severity === 'warning') {
        warnings.push(issue);
      } else {
        tips.push(issue);
      }
    }
    return { interference, warnings, tips };
  }, [assemblyHealth.issues]);

  const constraintStatusSummary = useMemo(() => {
    let brokenCount = 0;
    let conflictCount = 0;
    for (const c of assemblyConstraints) {
      const res = assemblyConstraintResults[c.id];
      if (res?.status === 'conflict') {
        conflictCount += 1;
      } else if (res?.status === 'broken') {
        brokenCount += 1;
      }
    }
    return {
      brokenCount,
      conflictCount,
      overall:
        conflictCount > 0
          ? ('conflict' as const)
          : brokenCount > 0
            ? ('broken' as const)
            : ('ok' as const),
    };
  }, [assemblyConstraints, assemblyConstraintResults]);

  const handleEnterConstraintSubmode = useCallback(() => {
    const st = useProjectStore.getState();
    st.cancelActiveCommand(true);
    setAssemblyConstraintSubmode(true);
  }, [setAssemblyConstraintSubmode]);

  const handleExitConstraintSubmode = useCallback(() => {
    useProjectStore.getState().cancelActiveCommand(false);
  }, []);

  const handleSelectPermanentTool = useCallback(
    (tool: 'parallel' | 'mate' | 'flush' | 'fix') => {
      toggleTool(tool, { permanent: true });
    },
    [toggleTool],
  );

  const handlePickMenuSelect = useCallback(
    (candidate: PickMenuCandidate) => {
      closePickMenu();
      const st = useProjectStore.getState();
      const tool = st.activeTool;

      if (
        tool === 'parallel' ||
        tool === 'mate' ||
        tool === 'flush' ||
        tool === 'measure'
      ) {
        if (candidate.kind === 'face') {
          st.pickFace(candidate.instanceId, candidate.faceId);
        } else if (tool === 'mate') {
          st.pickEdge(candidate.instanceId, candidate.edgeId);
        } else {
          st.selectInstance(candidate.instanceId);
        }
        return;
      }

      if (tool === 'paint' && candidate.kind === 'face') {
        st.paintInstanceFace(candidate.instanceId, candidate.faceId);
        return;
      }

      if (tool === 'look-normal' && candidate.kind === 'face') {
        sceneRef.current?.lookNormalToFace(
          candidate.instanceId,
          candidate.faceId,
        );
        st.pickFace(candidate.instanceId, candidate.faceId);
        return;
      }

      if (tool === 'fix') {
        st.applyFixToolToInstance(candidate.instanceId);
        return;
      }

      st.selectInstance(candidate.instanceId);
    },
    [closePickMenu],
  );

  const faceAInstance = useMemo(
    () =>
      facePickA
        ? instances.find((i) => i.id === facePickA.instanceId) ?? null
        : null,
    [instances, facePickA],
  );

  const faceBInstance = useMemo(
    () =>
      facePickB
        ? instances.find((i) => i.id === facePickB.instanceId) ?? null
        : null,
    [instances, facePickB],
  );

  const edgeAInstance = useMemo(
    () =>
      edgePickA
        ? instances.find((i) => i.id === edgePickA.instanceId) ?? null
        : null,
    [instances, edgePickA],
  );

  // Mount & dispose Three.js AssemblyScene
  useEffect(() => {
    const container = viewportContainerRef.current;
    if (!container) return;

    const scene = new AssemblyScene(container, {
      onSelectInstance: (id) => {
        useProjectStore.getState().selectInstance(id);
      },
      onCancelCommand: () => {
        useProjectStore.getState().cancelActiveCommand(true);
      },
      onPickFace: (instanceId, faceId) => {
        useProjectStore.getState().pickFace(instanceId, faceId);
      },
      onPickEdge: (instanceId, edgeId) => {
        useProjectStore.getState().pickEdge(instanceId, edgeId);
      },
      onPaintFacePick: (instanceId, faceId) => {
        useProjectStore.getState().paintInstanceFace(instanceId, faceId);
      },
      onPartFixPick: (instanceId) => {
        useProjectStore.getState().applyFixToolToInstance(instanceId);
      },
      onPickMenuRequest: (req) => {
        sceneRef.current?.setPickMenuPreview(null);
        setPickMenu(req);
      },
      onPickMenuDismiss: () => {
        setPickMenu(null);
        sceneRef.current?.setPickMenuPreview(null);
      },
      onTransformStart: () => {
        useProjectStore.getState().pushAssemblySnapshot();
      },
      onTransformUpdate: (instanceId, position, quaternion) => {
        useProjectStore
          .getState()
          .updateInstanceTransform(
            instanceId,
            { position, quaternion },
            false,
          );
      },
      onVerticalDragChange: (readout) => {
        setVerticalDrag(readout);
      },
      onScreenDragChange: (readout) => {
        setScreenDrag(readout);
      },
      onFaceBadgesChange: (badges) => {
        setFaceBadges(badges);
      },
      onOverallDimensionsChange: (info) => {
        setOverallDimensions(info);
      },
      onCameraChange: (cam) => {
        setAssemblyCamera(cam);
      },
    });

    sceneRef.current = scene;

    // Immediate initial sync (restore saved session camera first so auto-fit is skipped)
    const st = useProjectStore.getState();
    activeLoadIdRef.current = st.projectLoadId;
    if (st.assemblyCamera) {
      scene.restoreCameraState(st.assemblyCamera);
      setProjectionMode(st.assemblyCamera.projection ?? 'perspective');
    }

    scene.sync({
      instances: st.instances,
      selectedInstanceId: st.selectedInstanceId,
      activeTool: st.activeTool,
      exploded: st.assemblyExploded,
      showOverallDimensions: st.showAssemblyDimensions,
      facePickA: st.facePickA,
      facePickB: st.facePickB,
      edgePickA: st.edgePickA,
      gridSnap: st.settings.gridSnap,
      angleSnap: st.settings.angleSnap,
      paintColor: st.paintColor,
      paintTranslucency: st.paintTranslucency,
      paintClearMode: st.paintClearMode,
      resolvePart: st.getResolvedPart,
      isPartOrphaned: st.isPartOrphaned,
    });
    scene.setHiddenInstanceIds(st.hiddenInstanceIds);

    return () => {
      const currentState = useProjectStore.getState();
      if (currentState.projectLoadId === activeLoadIdRef.current) {
        currentState.setAssemblyCamera(scene.getCameraState());
      }
      scene.dispose();
      if (sceneRef.current === scene) {
        sceneRef.current = null;
      }
    };
  }, [setAssemblyCamera]);

  // Re-frame cleanly when a new/opened/gallery project loads or camera is explicitly cleared
  useEffect(() => {
    const projectChanged = projectLoadId !== activeLoadIdRef.current;
    const cameraCleared =
      prevAssemblyCameraRef.current !== null && assemblyCamera === null;
    prevAssemblyCameraRef.current = assemblyCamera;
    if (projectChanged || cameraCleared) {
      activeLoadIdRef.current = projectLoadId;
      const scene = sceneRef.current;
      if (scene) {
        if (projectChanged && scene.getProjectionMode() !== 'perspective') {
          scene.setProjectionMode('perspective');
          setProjectionMode('perspective');
        }
        scene.clearInitialFramed();
        scene.resetView({ animate: false, silent: true });
      }
    }
  }, [projectLoadId, assemblyCamera]);

  // Push Zustand state changes into AssemblyScene
  useEffect(() => {
    sceneRef.current?.sync({
      instances,
      selectedInstanceId,
      activeTool,
      exploded: assemblyExploded,
      facePickA,
      facePickB,
      edgePickA,
      gridSnap,
      angleSnap,
      paintColor,
      paintTranslucency,
      paintClearMode,
      resolvePart: getResolvedPart,
      isPartOrphaned,
    });
  }, [
    instances,
    selectedInstanceId,
    activeTool,
    assemblyExploded,
    facePickA,
    facePickB,
    edgePickA,
    gridSnap,
    angleSnap,
    paintColor,
    paintTranslucency,
    paintClearMode,
    evaluation,
    partCache,
    getResolvedPart,
    isPartOrphaned,
  ]);

  // Toggle live 3D overall dimensions overlay without full mesh re-sync
  useEffect(() => {
    sceneRef.current?.setShowOverallDimensions(showAssemblyDimensions);
  }, [showAssemblyDimensions]);

  // Sync temporary hidden parts (`Y` / `Shift+Y`) into AssemblyScene
  useEffect(() => {
    sceneRef.current?.setHiddenInstanceIds(hiddenInstanceIds);
  }, [hiddenInstanceIds]);

  // Sync hovered permanent constraint 3D face/edge highlights
  useEffect(() => {
    sceneRef.current?.setConstraintHighlight(hoveredAssemblyConstraint);
  }, [hoveredAssemblyConstraint]);

  // Sync hovered assembly health issue 3D overlay (only while popover is open)
  useEffect(() => {
    sceneRef.current?.setHealthHighlight(hoveredAssemblyHealthIssue);
  }, [hoveredAssemblyHealthIssue]);

  // Clear hovered constraint, health overlays & pick menu preview when unmounting AssemblyView
  useEffect(() => {
    return () => {
      const st = useProjectStore.getState();
      st.setHoveredAssemblyConstraintId(null);
      st.setHoveredAssemblyHealthId(null);
      sceneRef.current?.setPickMenuPreview(null);
    };
  }, []);

  // Dismiss right-click pick menu when active tool changes
  useEffect(() => {
    closePickMenu();
  }, [activeTool, closePickMenu]);

  // Dismiss right-click pick menu on left-click outside the menu
  useEffect(() => {
    if (!pickMenu) return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      if (
        pickMenuRef.current &&
        !pickMenuRef.current.contains(event.target as Node)
      ) {
        closePickMenu();
      }
    };
    window.addEventListener('pointerdown', handleOutsidePointerDown, true);
    return () => {
      window.removeEventListener('pointerdown', handleOutsidePointerDown, true);
    };
  }, [pickMenu, closePickMenu]);

  // Auto-dismiss non-blocking Parallel flip toast after 4 seconds
  useEffect(() => {
    if (!lastParallelPair) return;
    const timer = window.setTimeout(() => {
      clearLastParallelPair();
    }, 4000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [lastParallelPair, clearLastParallelPair]);

  // Auto-dismiss non-blocking Edge Mate feedback toast after 4 seconds
  useEffect(() => {
    if (!mateFeedback) return;
    const timer = window.setTimeout(() => {
      clearMateFeedback();
    }, 4000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [mateFeedback, clearMateFeedback]);

  // Clear Auto-Mate feedback when selection or active tool changes
  useEffect(() => {
    setAutoMateFeedback(null);
  }, [selectedInstanceId, activeTool]);

  // Auto-dismiss Auto-Mate inline feedback after 4 seconds
  useEffect(() => {
    if (!autoMateFeedback) return;
    const timer = window.setTimeout(() => {
      setAutoMateFeedback(null);
    }, 4000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [autoMateFeedback]);

  // Sync projection mode with Three.js AssemblyScene
  const handleSetProjectionMode = useCallback((nextMode: ProjectionMode) => {
    setProjectionMode(nextMode);
    sceneRef.current?.setProjectionMode(nextMode);
  }, []);

  // Keyboard shortcuts (ignored when an input/textarea/select or modal has focus)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        isEditableTarget(event.target) ||
        isEditableTarget(document.activeElement) ||
        hasOpenModal()
      ) {
        return;
      }

      const key = event.key.toLowerCase();
      const hasMod = event.ctrlKey || event.metaKey;

      if (hasMod && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) {
          redoAssembly();
        } else {
          undoAssembly();
        }
        return;
      }

      if (hasMod && key === 'y') {
        event.preventDefault();
        redoAssembly();
        return;
      }

      if (hasMod && key === 'd') {
        event.preventDefault();
        duplicateSelectedInstance();
        return;
      }

      if (hasMod || event.altKey) return;

      if (event.key === '?') {
        event.preventDefault();
        setHelpOpen(true);
        return;
      }

      if (event.key === ' ' || event.code === 'Space') {
        const st = useProjectStore.getState();
        if (
          st.assemblyConstraintSubmode ||
          st.assemblyToolIsPermanent ||
          st.activeTool !== null ||
          st.facePickA ||
          st.facePickB ||
          st.edgePickA
        ) {
          event.preventDefault();
          st.cancelActiveCommand(false);
        }
        return;
      }

      if (key === 'enter') {
        const st = useProjectStore.getState();
        if (st.activeTool === 'paint') {
          event.preventDefault();
          st.cancelActiveCommand(false);
          return;
        }
      }

      if (key === 'escape') {
        if (pickMenu) {
          event.preventDefault();
          closePickMenu();
          return;
        }
        const st = useProjectStore.getState();
        if (
          st.assemblyConstraintSubmode ||
          st.assemblyToolIsPermanent ||
          st.activeTool !== null ||
          st.facePickA ||
          st.facePickB ||
          st.edgePickA
        ) {
          event.preventDefault();
          st.cancelActiveCommand(false);
        } else if (healthOpen) {
          event.preventDefault();
          closeHealthPopover();
        } else if (st.selectedInstanceId) {
          st.selectInstance(null);
        }
        return;
      }

      // Onshape-style temporary part hiding (`Y` hides hovered part, `Shift+Y` unhides LIFO)
      // Works in idle mode, all active tools, AND `K` permanent constraint submode without cancelling the tool.
      if (key === 'y') {
        if (event.shiftKey) {
          if (useProjectStore.getState().hiddenInstanceIds.length > 0) {
            event.preventDefault();
            unhideLastInstance();
            sceneRef.current?.setHiddenInstanceIds(
              useProjectStore.getState().hiddenInstanceIds,
            );
          }
        } else {
          const hoveredId = sceneRef.current?.getHoveredInstanceId() ?? null;
          if (hoveredId) {
            event.preventDefault();
            if (pickMenu) {
              closePickMenu();
            }
            hideInstance(hoveredId);
            sceneRef.current?.setHiddenInstanceIds(
              useProjectStore.getState().hiddenInstanceIds,
            );
          }
        }
        return;
      }

      // Vim-style Permanent Constraint submode shortcuts (`k` + P/M/F/I)
      const currentState = useProjectStore.getState();
      if (
        currentState.assemblyConstraintSubmode ||
        currentState.assemblyToolIsPermanent
      ) {
        if (key === 'p') {
          event.preventDefault();
          setActiveTool('parallel', { permanent: true });
          return;
        }
        if (key === 'm') {
          event.preventDefault();
          setActiveTool('mate', { permanent: true });
          return;
        }
        if (key === 'f') {
          event.preventDefault();
          setActiveTool('flush', { permanent: true });
          return;
        }
        if (key === 'i') {
          event.preventDefault();
          setActiveTool('fix', { permanent: true });
          return;
        }
        if (key === 'k') {
          event.preventDefault();
          currentState.cancelActiveCommand(false);
          return;
        }
        if (key === 'x') {
          event.preventDefault();
          toggleAssemblyExploded();
          return;
        }
        if (key === '0') {
          event.preventDefault();
          sceneRef.current?.resetView();
          return;
        }
        if (key === '1') {
          event.preventDefault();
          sceneRef.current?.setCameraPreset('top');
          return;
        }
        if (key === '2') {
          event.preventDefault();
          sceneRef.current?.setCameraPreset('front');
          return;
        }
        if (key === '3') {
          event.preventDefault();
          sceneRef.current?.setCameraPreset('right');
          return;
        }
        return;
      }

      switch (key) {
        case 'k':
          event.preventDefault();
          handleEnterConstraintSubmode();
          break;
        case 'g':
          event.preventDefault();
          setActiveTool('move');
          break;
        case 'r':
          event.preventDefault();
          setActiveTool('rotate');
          break;
        case 'p':
          event.preventDefault();
          setActiveTool('parallel');
          break;
        case 'm':
          event.preventDefault();
          setActiveTool('mate');
          break;
        case 'f':
          event.preventDefault();
          setActiveTool('flush');
          break;
        case 'd':
          event.preventDefault();
          setActiveTool('measure');
          break;
        case 'c':
          event.preventDefault();
          toggleTool('paint');
          break;
        case 'n':
          event.preventDefault();
          toggleTool('look-normal');
          break;
        case 'x':
          event.preventDefault();
          toggleAssemblyExploded();
          break;
        case 'b':
          event.preventDefault();
          toggleAssemblyDimensions();
          break;
        case 'h':
          event.preventDefault();
          toggleHealthPopover();
          break;
        case '0':
          event.preventDefault();
          sceneRef.current?.resetView();
          break;
        case '1':
          event.preventDefault();
          sceneRef.current?.setCameraPreset('top');
          break;
        case '2':
          event.preventDefault();
          sceneRef.current?.setCameraPreset('front');
          break;
        case '3':
          event.preventDefault();
          sceneRef.current?.setCameraPreset('right');
          break;
        case 'delete':
        case 'backspace': {
          const st = useProjectStore.getState();
          if (st.selectedInstanceId) {
            event.preventDefault();
            st.deleteSelectedInstance();
          }
          break;
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    closeHealthPopover,
    closePickMenu,
    duplicateSelectedInstance,
    handleEnterConstraintSubmode,
    healthOpen,
    hideInstance,
    pickMenu,
    redoAssembly,
    setActiveTool,
    toggleAssemblyDimensions,
    toggleAssemblyExploded,
    toggleHealthPopover,
    toggleTool,
    undoAssembly,
    unhideLastInstance,
  ]);

  const handleCommitLabel = useCallback(() => {
    if (!selectedInstance) return;
    const trimmed = labelDraft.trim();
    if (trimmed && trimmed !== selectedInstance.label) {
      updateInstanceTransform(selectedInstance.id, { label: trimmed }, true);
    } else {
      setLabelDraft(selectedInstance.label);
    }
  }, [labelDraft, selectedInstance, updateInstanceTransform]);

  const handleCommitPosition = useCallback(
    (axisIndex: 0 | 1 | 2, raw: string): boolean => {
      if (!selectedInstance) return false;
      const parsed = tryParseLength(raw);
      if (!parsed.ok || !Number.isFinite(parsed.value)) return false;

      const currentVal = selectedInstance.position[axisIndex];
      if (Math.abs(parsed.value - currentVal) < 1e-6) {
        return true;
      }

      const nextPos: [number, number, number] = [
        selectedInstance.position[0],
        selectedInstance.position[1],
        selectedInstance.position[2],
      ];
      nextPos[axisIndex] = cleanZero(parsed.value);
      updateInstanceTransform(
        selectedInstance.id,
        { position: nextPos },
        true,
      );
      return true;
    },
    [selectedInstance, updateInstanceTransform],
  );

  const selectedEulerDeg = useMemo<[number, number, number]>(
    () =>
      selectedInstance
        ? quaternionToEulerDeg(selectedInstance.quaternion)
        : [0, 0, 0],
    [selectedInstance],
  );

  const handleCommitRotation = useCallback(
    (axisIndex: 0 | 1 | 2, raw: string): boolean => {
      if (!selectedInstance) return false;
      const parsed = parseRotationDegrees(raw);
      if (parsed === null) return false;

      if (Math.abs(parsed - selectedEulerDeg[axisIndex]) < 1e-4) {
        return true;
      }

      const nextEuler: [number, number, number] = [
        selectedEulerDeg[0],
        selectedEulerDeg[1],
        selectedEulerDeg[2],
      ];
      nextEuler[axisIndex] = parsed;
      const nextQuat = eulerDegToQuaternion(nextEuler);
      updateInstanceTransform(
        selectedInstance.id,
        { quaternion: nextQuat },
        true,
      );
      return true;
    },
    [selectedInstance, selectedEulerDeg, updateInstanceTransform],
  );

  const handleAutoMate = useCallback(() => {
    const result = autoMateSelectedInstance();
    if (!result) return;
    setAutoMateFeedback({
      applied: result.applied,
      message: formatAutoMateFeedback(result),
    });
  }, [autoMateSelectedInstance]);

  const selectedIsOrphaned = selectedInstance
    ? isPartOrphaned(selectedInstance.partId)
    : false;

  const selectedIsFixed = useMemo(
    () =>
      selectedInstance
        ? assemblyConstraints.some(
            (c) => c.kind === 'fix' && c.instanceId === selectedInstance.id,
          )
        : false,
    [assemblyConstraints, selectedInstance],
  );

  const isAlignMode =
    activeTool === 'parallel' ||
    activeTool === 'mate' ||
    activeTool === 'flush';

  const isMeasureMode = activeTool === 'measure';
  const isPaintMode = activeTool === 'paint' && !inConstraintSubmode;
  const paintTranslucencyPct = Math.round(paintTranslucency * 100);
  const paintTranslucencyLabel = getTranslucencyModeLabel(paintTranslucencyPct);

  const projectPaintSwatches = useMemo<FacePaint[]>(() => {
    const seen = new Set<string>();
    const list: FacePaint[] = [];
    for (const inst of instances) {
      if (!inst.facePaints) continue;
      for (const paint of Object.values(inst.facePaints)) {
        if (!paint || paint.translucency >= 0.999) continue;
        const normColor = paint.color.toLowerCase();
        const normTrans = Math.round(paint.translucency * 1000) / 1000;
        const key = `${normColor}|${normTrans.toFixed(3)}`;
        if (!seen.has(key)) {
          seen.add(key);
          list.push({ color: normColor, translucency: normTrans });
        }
      }
    }
    return list;
  }, [instances]);

  const assembledOverallSize = useMemo<{
    length: number;
    width: number;
    height: number;
  } | null>(() => {
    if (instances.length === 0) return null;
    const box = new THREE.Box3();
    const matrix = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3(1, 1, 1);
    const v = new THREE.Vector3();
    let hasVerts = false;

    for (const inst of instances) {
      const part =
        evaluation.parts.get(inst.partId) ?? partCache.get(inst.partId);
      if (!part || part.faces.length === 0) continue;
      pos.set(inst.position[0], inst.position[1], inst.position[2]);
      quat
        .set(
          inst.quaternion[0],
          inst.quaternion[1],
          inst.quaternion[2],
          inst.quaternion[3],
        )
        .normalize();
      matrix.compose(pos, quat, scale);
      for (const face of part.faces) {
        for (const vert of face.vertices) {
          v.set(vert.x, vert.y, vert.z).applyMatrix4(matrix);
          box.expandByPoint(v);
          hasVerts = true;
        }
      }
    }

    if (!hasVerts || box.isEmpty()) return null;
    const size = box.getSize(new THREE.Vector3());
    return {
      length: cleanZero(size.x),
      width: cleanZero(size.z),
      height: cleanZero(size.y),
    };
  }, [instances, evaluation.parts, partCache]);

  const hudOverallSize = overallDimensions?.size ?? assembledOverallSize;

  const measurement = useMemo<FaceMeasurement | null>(() => {
    if (!isMeasureMode || !facePickA || !facePickB) return null;
    if (!faceAInstance || !faceBInstance) return null;
    const partA =
      evaluation.parts.get(faceAInstance.partId) ??
      partCache.get(faceAInstance.partId) ??
      getResolvedPart(faceAInstance.partId);
    const partB =
      evaluation.parts.get(faceBInstance.partId) ??
      partCache.get(faceBInstance.partId) ??
      getResolvedPart(faceBInstance.partId);
    if (!partA || !partB) return null;
    const faceA = partA.faces.find((f) => f.id === facePickA.faceId);
    const faceB = partB.faces.find((f) => f.id === facePickB.faceId);
    if (!faceA || !faceB) return null;
    return measureFaces(faceA, faceAInstance, faceB, faceBInstance);
  }, [
    isMeasureMode,
    facePickA,
    facePickB,
    faceAInstance,
    faceBInstance,
    evaluation,
    partCache,
    getResolvedPart,
  ]);

  return (
    <section
      aria-label="3D Assembly"
      className="flex h-full w-full overflow-hidden bg-[#181B20] text-[#E6E8EC] select-none"
    >
      {/* Left Sidebar (~256px): Parts Library + Permanent Constraints */}
      <aside
        aria-label="Parts Library"
        className="flex h-full min-h-0 w-64 shrink-0 flex-col border-r border-[#2E3440] bg-[#181B20]"
      >
        {/* Parts Library (scrollable top section) */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex shrink-0 items-center justify-between border-b border-[#2E3440] px-3.5 py-2.5">
            <h2 className="text-sm font-semibold tracking-tight text-[#E6E8EC]">
              Parts Library
            </h2>
            <span className="rounded bg-[#20242B] px-1.5 py-0.5 font-mono text-[11px] text-[#9AA2B1] ring-1 ring-[#2E3440]">
              {keptParts.length}
            </span>
          </div>

          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
            {keptParts.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[#2E3440] bg-[#20242B]/60 p-4 text-center">
                <p className="text-xs text-[#9AA2B1]">
                  No kept parts defined in the Cut Editor yet.
                </p>
                <button
                  type="button"
                  onClick={() => setMode('cut-editor')}
                  className="mt-2.5 cursor-pointer rounded bg-[#262B34] px-2.5 py-1 text-xs font-medium text-[#E08E45] ring-1 ring-[#2E3440] hover:bg-[#2F3642]"
                >
                  Open Cut Editor
                </button>
              </div>
            ) : (
              keptParts.map((part) => {
                const count = instanceCountsByPart.get(part.id) ?? 0;
                const angleNote = summarizePartAngle(part);
                return (
                  <div
                    key={part.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('text/knifeline-part-id', part.id);
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                    data-testid={`library-part-${part.id}`}
                    className="flex items-start gap-2.5 rounded-lg border border-[#2E3440] bg-[#20242B] p-2.5 transition-colors hover:border-[#454E5E]"
                  >
                    <PartIsoThumbnail part={part} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-semibold text-[#E6E8EC]">
                        {part.id}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-[#9AA2B1]">
                        {part.stockProfile.label} ·{' '}
                        {formatInches(part.dimensions.length, 16)}
                        {angleNote ? ` · ${angleNote}` : ''} · ×{count}
                      </div>
                      <button
                        type="button"
                        onClick={() => spawnInstance(part.id)}
                        data-testid={`add-part-${part.id}`}
                        className="mt-2 inline-flex cursor-pointer items-center gap-1 rounded bg-[#262B34] px-2.5 py-1 text-[11px] font-medium text-[#E6E8EC] ring-1 ring-[#2E3440] transition-colors hover:bg-[#2F3642] hover:ring-[#E08E45]"
                      >
                        <span>+ Add</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Permanent Constraints Section (scrollable bottom section) */}
        <section
          aria-label="Permanent Constraints"
          data-testid="assembly-constraints-panel"
          className="flex max-h-[48%] shrink-0 flex-col border-t border-[#2E3440] bg-[#1B1F26]"
        >
          <div className="flex shrink-0 items-center justify-between gap-1.5 border-b border-[#2E3440] px-3 py-2">
            <div className="flex items-center gap-1.5">
              <h3 className="text-[11px] font-semibold tracking-wider text-[#E6E8EC] uppercase">
                CONSTRAINTS
              </h3>
              <span
                data-testid="assembly-constraints-count"
                className="rounded bg-[#20242B] px-1.5 py-0.5 font-mono text-[10px] text-[#9AA2B1] ring-1 ring-[#2E3440]"
              >
                {assemblyConstraints.length}
              </span>
            </div>

            {assemblyConstraints.length > 0 && (
              <span
                data-testid="assembly-constraints-status"
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                  constraintStatusSummary.overall === 'conflict'
                    ? 'border-[#EF4444]/50 bg-[#EF4444]/15 text-red-300'
                    : constraintStatusSummary.overall === 'broken'
                      ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                      : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    constraintStatusSummary.overall === 'conflict'
                      ? 'bg-[#EF4444]'
                      : constraintStatusSummary.overall === 'broken'
                        ? 'bg-amber-400'
                        : 'bg-emerald-400'
                  }`}
                />
                {constraintStatusSummary.overall === 'conflict'
                  ? 'Conflict'
                  : constraintStatusSummary.overall === 'broken'
                    ? 'Broken'
                    : 'Solved'}
              </span>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
            {assemblyConstraints.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[#2E3440] bg-[#20242B]/60 px-3 py-3 text-center text-[11px] leading-relaxed text-[#9AA2B1]">
                Press{' '}
                <kbd className="inline-flex translate-y-[1px] items-center justify-center rounded bg-[#262B34] px-1 py-[2px] font-mono text-[10px] leading-none font-semibold text-[#F2C97D]">
                  K
                </kbd>{' '}
                for permanent constraints (Parallel, Mate, Flush, Fix)
              </div>
            ) : (
              <ul className="space-y-1.5">
                {assemblyConstraints.map((c, idx) => {
                  const res = assemblyConstraintResults[c.id] ?? {
                    status: 'ok' as const,
                  };
                  const isHovered = hoveredAssemblyConstraintId === c.id;
                  const fixedLabel =
                    c.kind === 'fix'
                      ? (instanceLabelById.get(c.instanceId) ?? c.instanceId)
                      : '';
                  const sourceLabel =
                    c.kind === 'fix'
                      ? ''
                      : (instanceLabelById.get(c.source.instanceId) ??
                        c.source.instanceId);
                  const targetLabel =
                    c.kind === 'fix'
                      ? ''
                      : (instanceLabelById.get(c.target.instanceId) ??
                        c.target.instanceId);
                  const kindLabel = formatAssemblyConstraintKind(c.kind);

                  const rowClasses = isHovered
                    ? res.status === 'conflict'
                      ? 'border-[#EF4444] bg-[#EF4444]/15 ring-1 ring-[#EF4444]/60'
                      : res.status === 'broken'
                        ? 'border-amber-400 bg-amber-500/15 ring-1 ring-amber-400/50'
                        : 'border-[#E08E45] bg-[#E08E45]/12 ring-1 ring-[#E08E45]/50'
                    : res.status === 'conflict'
                      ? 'border-[#EF4444]/50 bg-[#20242B] hover:border-[#EF4444]'
                      : res.status === 'broken'
                        ? 'border-amber-500/50 bg-[#20242B] hover:border-amber-400'
                        : 'border-[#2E3440] bg-[#20242B] hover:border-[#454E5E]';

                  const badgeClasses =
                    res.status === 'conflict'
                      ? 'border-[#EF4444]/50 bg-[#EF4444]/15 text-red-300'
                      : res.status === 'broken'
                        ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                        : c.kind === 'fix'
                          ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                          : 'border-[#E08E45]/45 bg-[#E08E45]/12 text-[#F2C97D]';

                  return (
                    <li
                      key={c.id}
                      data-testid="assembly-constraint-row"
                      data-constraint-id={c.id}
                      data-constraint-kind={c.kind}
                      data-constraint-status={res.status}
                      data-highlighted={isHovered ? 'true' : 'false'}
                      onMouseEnter={() => setHoveredAssemblyConstraintId(c.id)}
                      onMouseLeave={() => setHoveredAssemblyConstraintId(null)}
                      className={`rounded-lg border px-2 py-1.5 transition-colors ${rowClasses}`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="shrink-0 font-mono text-[10px] font-semibold text-[#7B8494]">
                            {idx + 1}
                          </span>
                          <span
                            className={`shrink-0 rounded border px-1.5 py-0.25 text-[10px] font-semibold ${badgeClasses}`}
                          >
                            {kindLabel}
                          </span>
                        </div>

                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveAssemblyConstraint(c.id, 'up')}
                            aria-label="Move constraint up"
                            title="Move up"
                            className="flex h-5 w-5 cursor-pointer items-center justify-center rounded bg-[#181B20] text-[#9AA2B1] ring-1 ring-[#2E3440] transition-colors hover:text-[#E6E8EC] hover:ring-[#E08E45] disabled:cursor-not-allowed disabled:opacity-35"
                          >
                            <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                              <path d="M6 9.5V2.5M3 5.5L6 2.5L9 5.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            disabled={idx === assemblyConstraints.length - 1}
                            onClick={() => moveAssemblyConstraint(c.id, 'down')}
                            aria-label="Move constraint down"
                            title="Move down"
                            className="flex h-5 w-5 cursor-pointer items-center justify-center rounded bg-[#181B20] text-[#9AA2B1] ring-1 ring-[#2E3440] transition-colors hover:text-[#E6E8EC] hover:ring-[#E08E45] disabled:cursor-not-allowed disabled:opacity-35"
                          >
                            <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                              <path d="M6 2.5V9.5M3 6.5L6 9.5L9 6.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                          </button>
                          {c.kind !== 'fix' && (
                            <button
                              type="button"
                              onClick={() =>
                                swapAssemblyConstraintDirection(c.id)
                              }
                              aria-label="Swap constraint direction"
                              title="Swap moving ↔ anchor"
                              className="flex h-5 w-5 cursor-pointer items-center justify-center rounded bg-[#181B20] text-[#9AA2B1] ring-1 ring-[#2E3440] transition-colors hover:text-[#E08E45] hover:ring-[#E08E45]"
                            >
                              <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                                <path d="M2 4H10M8 2L10 4L8 6M10 8H2M4 6L2 8L4 10" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
                              </svg>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => deleteAssemblyConstraint(c.id)}
                            aria-label="Delete constraint"
                            title="Delete constraint"
                            className="flex h-5 w-5 cursor-pointer items-center justify-center rounded bg-[#181B20] text-[#9AA2B1] ring-1 ring-[#2E3440] transition-colors hover:text-rose-400 hover:ring-rose-500/60"
                          >
                            <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                              <path d="M3 3L9 9M9 3L3 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                            </svg>
                          </button>
                        </div>
                      </div>

                      {c.kind === 'fix' ? (
                        <div
                          title={fixedLabel}
                          className="mt-1 truncate font-mono text-[10.5px]"
                        >
                          <span className="text-[#38BDF8]">{fixedLabel}</span>
                        </div>
                      ) : (
                        <div
                          title={`${sourceLabel} → ${targetLabel}`}
                          className="mt-1 truncate font-mono text-[10.5px]"
                        >
                          <span className="text-[#E08E45]">{sourceLabel}</span>
                          <span className="mx-1 text-[#6A7485]">→</span>
                          <span className="text-[#38BDF8]">{targetLabel}</span>
                        </div>
                      )}

                      {(res.status === 'broken' ||
                        res.status === 'conflict') && (
                        <div
                          className={`mt-1 text-[10px] leading-snug ${
                            res.status === 'conflict'
                              ? 'text-red-300'
                              : 'text-amber-300'
                          }`}
                        >
                          {res.message ??
                            (res.status === 'conflict'
                              ? 'Conflicting constraints'
                              : 'Referenced face/part missing')}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      </aside>

      {/* Center 3D Viewport */}
      <div
        className="relative flex-1 overflow-hidden bg-[#14171C]"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('text/knifeline-part-id')) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
          }
        }}
        onDrop={(e) => {
          const partId = e.dataTransfer.getData('text/knifeline-part-id');
          if (!partId) return;
          e.preventDefault();
          const floorPos = sceneRef.current?.projectClientToFloor(
            e.clientX,
            e.clientY,
          );
          spawnInstance(partId, floorPos ?? undefined);
        }}
      >
        <div
          ref={viewportContainerRef}
          data-testid="assembly-viewport"
          className="h-full w-full"
        />

        {/* Projected Overall Dimensions Screen-Space CAD Pills */}
        {showAssemblyDimensions &&
          overallDimensions?.labels.map((lbl) => {
            if (!lbl.visible) return null;
            const formatted = formatLengthWithDecimal(lbl.value, 16, 3);
            const prefix =
              lbl.axis === 'length' ? 'L' : lbl.axis === 'width' ? 'W' : 'H';
            const axisColor =
              lbl.axis === 'length'
                ? 'text-[#F2C97D]'
                : lbl.axis === 'width'
                  ? 'text-[#7DD3FC]'
                  : 'text-[#86EFAC]';
            const axisTitle =
              lbl.axis === 'length'
                ? 'Length'
                : lbl.axis === 'width'
                  ? 'Width'
                  : 'Height';
            return (
              <div
                key={lbl.axis}
                data-testid={`assembly-dim-${lbl.axis}`}
                style={{
                  left: `${lbl.screenX}px`,
                  top: `${lbl.screenY}px`,
                }}
                title={`${axisTitle}: ${formatted.fraction} (${formatted.decimal})`}
                className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 rounded-md border border-[#3B4454] bg-[#14171C]/90 px-2 py-0.5 font-mono text-[11px] font-medium whitespace-nowrap text-[#E6E8EC] shadow-lg backdrop-blur-sm"
              >
                <span className={`mr-1 font-bold ${axisColor}`}>{prefix}</span>
                <span>{formatted.fraction}</span>
                {formatted.showDecimal && (
                  <span className="ml-1 text-[10px] font-normal text-[#9AA2B1]">
                    ({formatted.decimal})
                  </span>
                )}
              </div>
            );
          })}

        {/* Projected Face A & Face B Screen-Space Callout Pills */}
        {faceBadges.faceA && (
          <div
            style={{
              left: `${faceBadges.faceA.x}px`,
              top: `${faceBadges.faceA.y}px`,
            }}
            className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 rounded-md border border-[#E08E45]/60 bg-[#20242B]/90 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-[#E6E8EC] shadow-lg backdrop-blur-sm"
          >
            <span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-[#E08E45]" />
            {isMeasureMode ? 'Face A' : 'Face A (Move)'}
          </div>
        )}
        {faceBadges.faceB && (
          <div
            style={{
              left: `${faceBadges.faceB.x}px`,
              top: `${faceBadges.faceB.y}px`,
            }}
            className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 rounded-md border border-[#38BDF8]/60 bg-[#20242B]/90 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-[#E6E8EC] shadow-lg backdrop-blur-sm"
          >
            <span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-[#38BDF8]" />
            {isMeasureMode ? 'Face B' : 'Face B (Target)'}
          </div>
        )}
        {faceBadges.edgeA && (
          <div
            data-testid="edge-a-badge"
            style={{
              left: `${faceBadges.edgeA.x}px`,
              top: `${faceBadges.edgeA.y}px`,
            }}
            className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 rounded-md border border-[#E08E45]/70 bg-[#20242B]/92 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-[#E6E8EC] shadow-lg backdrop-blur-sm"
          >
            <span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-[#E08E45]" />
            Edge A
          </div>
        )}
        {faceBadges.edgeB && (
          <div
            data-testid="edge-b-badge"
            style={{
              left: `${faceBadges.edgeB.x}px`,
              top: `${faceBadges.edgeB.y}px`,
            }}
            className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 rounded-md border border-[#38BDF8]/70 bg-[#20242B]/92 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-[#E6E8EC] shadow-lg backdrop-blur-sm"
          >
            <span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-[#38BDF8]" />
            Edge B
          </div>
        )}

        {/* Top HUD Contextual Permanent Constraint Banner (centered cleanly below top controls) */}
        {inConstraintSubmode && (
          <div className="pointer-events-none absolute inset-x-3 top-[74px] z-20 flex justify-center">
            <div
              data-testid="assembly-tool-hint"
              className="rounded-lg border border-[#E08E45]/60 bg-[#20242B]/95 px-3 py-1.5 text-xs font-medium text-[#F2C97D] shadow-lg backdrop-blur-sm"
            >
              {!assemblyToolIsPermanent || activeTool === null
                ? 'Permanent Constraint Mode (K): Press Parallel (P), Mate (M), Flush (F), or Fix (I) · Esc / Space to cancel'
                : activeTool === 'fix'
                  ? 'Fix: click a part to toggle anchor lock (right-click for pick menu) · Esc / Space to cancel'
                  : activeTool === 'mate'
                    ? edgePickA
                      ? 'Permanent Mate: Shift+Click anchor edge (2/2) · Esc / Space to cancel'
                      : facePickA
                        ? 'Permanent Mate: Click anchor face (2/2) · Esc / Space to cancel'
                        : 'Permanent Mate: Click moving face (1/2) · Shift for edge · Esc / Space to cancel'
                    : activeTool === 'parallel'
                      ? facePickA
                        ? 'Permanent Parallel: Click anchor face (2/2) · Esc / Space to cancel'
                        : 'Permanent Parallel: Click moving face (1/2) · Esc / Space to cancel'
                      : facePickA
                        ? 'Permanent Flush: Click anchor face (2/2) · Esc / Space to cancel'
                        : 'Permanent Flush: Click moving face (1/2) · Esc / Space to cancel'}
            </div>
          </div>
        )}

        {/* Top-Left Contextual Active-Tool Hint + Live Drag Badges (hidden when idle or in Constraint Submode) */}
        {((!inConstraintSubmode && activeTool !== null) ||
          verticalDrag.active ||
          screenDrag.active) && (
          <div className="pointer-events-none absolute top-13 left-3 z-10 flex flex-col items-start gap-1.5">
            {!inConstraintSubmode && activeTool !== null && (
              <div
                data-testid="assembly-tool-hint"
                className="rounded-md border border-[#2E3440]/70 bg-[#14171C]/80 px-2.5 py-1 text-[11px] text-[#9AA2B1] backdrop-blur-sm"
              >
                {activeTool === 'move'
                  ? 'Move: Drag XZ · Shift+Drag Vertical (Y) · Ctrl+Drag Screen Plane · Esc/Space to cancel'
                  : activeTool === 'rotate'
                    ? 'Rotate: Drag gizmo rings · Esc/Space to cancel'
                    : activeTool === 'measure'
                      ? 'Measure: Pick 2 faces · Esc/Space or click a 3rd piece to exit'
                      : activeTool === 'mate'
                        ? 'Mate: Click 2 faces · Shift+Click 2 edges · Esc/Space to cancel'
                        : activeTool === 'look-normal'
                          ? 'Normal View: Click a face to look straight at it (Esc/Space to cancel)'
                          : activeTool === 'paint'
                            ? paintClearMode
                              ? 'Paint (Bare Wood): Click painted faces to clear back to bare wood · Enter/Esc/Space to finish'
                              : 'Paint: Click faces to paint or stain · Right-click for occluded faces · Enter/Esc/Space to finish'
                            : `${activeTool === 'parallel' ? 'Parallel' : 'Flush'}: Pick Face A (moving), then Face B (target) · Esc/Space to cancel`}
              </div>
            )}
            {verticalDrag.active && (
              <div
                data-testid="delta-y-badge"
                className="flex items-center gap-2 rounded-md border border-[#E08E45]/60 bg-[#20242B]/95 px-2.5 py-1 font-mono text-xs text-[#E6E8EC] shadow-lg backdrop-blur-sm"
              >
                <span className="font-semibold text-[#E08E45]">
                  ΔY {formatSignedDeltaInches(verticalDrag.deltaY)}
                </span>
                <span className="text-[#9AA2B1]">
                  (Y = {formatInches(verticalDrag.worldY, 16)})
                </span>
              </div>
            )}
            {screenDrag.active && (
              <div
                data-testid="screen-plane-badge"
                className="flex items-center gap-2 rounded-md border border-[#38BDF8]/60 bg-[#20242B]/95 px-2.5 py-1 font-mono text-xs text-[#E6E8EC] shadow-lg backdrop-blur-sm"
              >
                <span className="inline-block h-2 w-2 rounded-full bg-[#38BDF8]" />
                <span className="font-semibold text-[#38BDF8]">
                  Screen Plane ({screenDrag.planeLabel})
                </span>
              </div>
            )}
          </div>
        )}

        {/* Top-Right Viewport Controls + Compact Overall Size HUD + Health Popover */}
        <div className="pointer-events-none absolute top-3 right-3 z-30 flex flex-col items-end gap-1.5">
          <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-1">
            <button
              type="button"
              onClick={undoAssembly}
              disabled={pastCount === 0}
              title="Undo assembly change (Ctrl+Z)"
              className="cursor-pointer rounded-md border border-[#2E3440] bg-[#20242B]/90 px-2 py-1.5 text-xs font-medium text-[#E6E8EC] shadow-lg backdrop-blur-sm transition-colors hover:bg-[#262B34] disabled:cursor-not-allowed disabled:opacity-40"
            >
              Undo
            </button>
            <button
              type="button"
              onClick={redoAssembly}
              disabled={futureCount === 0}
              title="Redo assembly change (Ctrl+Shift+Z)"
              className="cursor-pointer rounded-md border border-[#2E3440] bg-[#20242B]/90 px-2 py-1.5 text-xs font-medium text-[#E6E8EC] shadow-lg backdrop-blur-sm transition-colors hover:bg-[#262B34] disabled:cursor-not-allowed disabled:opacity-40"
            >
              Redo
            </button>
            <div
              role="group"
              aria-label="Camera projection"
              className="flex items-center rounded-md border border-[#2E3440] bg-[#20242B]/90 p-0.5 shadow-lg backdrop-blur-sm"
            >
              <button
                type="button"
                data-testid="projection-persp"
                aria-pressed={projectionMode === 'perspective'}
                onClick={() => handleSetProjectionMode('perspective')}
                title="Perspective camera projection"
                className={`cursor-pointer rounded px-1.5 py-1 text-xs font-medium transition-colors ${
                  projectionMode === 'perspective'
                    ? 'bg-[#E08E45] font-semibold text-[#181B20] shadow-sm'
                    : 'text-[#9AA2B1] hover:bg-[#262B34] hover:text-[#E6E8EC]'
                }`}
              >
                Persp
              </button>
              <button
                type="button"
                data-testid="projection-ortho"
                aria-pressed={projectionMode === 'orthographic'}
                onClick={() => handleSetProjectionMode('orthographic')}
                title="Orthographic camera projection"
                className={`cursor-pointer rounded px-1.5 py-1 text-xs font-medium transition-colors ${
                  projectionMode === 'orthographic'
                    ? 'bg-[#E08E45] font-semibold text-[#181B20] shadow-sm'
                    : 'text-[#9AA2B1] hover:bg-[#262B34] hover:text-[#E6E8EC]'
                }`}
              >
                Ortho
              </button>
            </div>
            <div
              role="group"
              aria-label="Camera views"
              className="flex items-center rounded-md border border-[#2E3440] bg-[#20242B]/90 p-0.5 shadow-lg backdrop-blur-sm"
            >
              <button
                type="button"
                data-testid="camera-view-home"
                onClick={() => sceneRef.current?.resetView()}
                title="Home view (0)"
                className="cursor-pointer rounded px-1.5 py-1 text-xs font-medium text-[#E6E8EC] transition-colors hover:bg-[#262B34] hover:text-[#F8DFC2] active:bg-[#E08E45] active:text-[#181B20]"
              >
                Home
              </button>
              <button
                type="button"
                data-testid="camera-view-top"
                onClick={() => sceneRef.current?.setCameraPreset('top')}
                title="Top view (1)"
                className="cursor-pointer rounded px-1.5 py-1 text-xs font-medium text-[#E6E8EC] transition-colors hover:bg-[#262B34] hover:text-[#F8DFC2] active:bg-[#E08E45] active:text-[#181B20]"
              >
                Top
              </button>
              <button
                type="button"
                data-testid="camera-view-front"
                onClick={() => sceneRef.current?.setCameraPreset('front')}
                title="Front view (2)"
                className="cursor-pointer rounded px-1.5 py-1 text-xs font-medium text-[#E6E8EC] transition-colors hover:bg-[#262B34] hover:text-[#F8DFC2] active:bg-[#E08E45] active:text-[#181B20]"
              >
                Front
              </button>
              <button
                type="button"
                data-testid="camera-view-right"
                onClick={() => sceneRef.current?.setCameraPreset('right')}
                title="Right view (3)"
                className="cursor-pointer rounded px-1.5 py-1 text-xs font-medium text-[#E6E8EC] transition-colors hover:bg-[#262B34] hover:text-[#F8DFC2] active:bg-[#E08E45] active:text-[#181B20]"
              >
                Right
              </button>
              <button
                type="button"
                data-testid="camera-view-normal"
                aria-pressed={activeTool === 'look-normal'}
                onClick={() => toggleTool('look-normal')}
                title="Look normal to face (N)"
                className={`cursor-pointer rounded px-1.5 py-1 text-xs font-medium transition-colors ${
                  activeTool === 'look-normal'
                    ? 'bg-[#E08E45] font-semibold text-[#181B20] shadow-sm'
                    : 'text-[#E6E8EC] hover:bg-[#262B34] hover:text-[#F8DFC2] active:bg-[#E08E45] active:text-[#181B20]'
                }`}
              >
                Normal
              </button>
            </div>
            <button
              type="button"
              data-testid="assembly-explode-toggle"
              aria-pressed={assemblyExploded}
              onClick={toggleAssemblyExploded}
              title="Toggle exploded assembly view (X)"
              className={`flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium shadow-lg backdrop-blur-sm transition-colors ${
                assemblyExploded
                  ? 'border-[#E08E45] bg-[#E08E45] font-semibold text-[#181B20]'
                  : 'border-[#2E3440] bg-[#20242B]/90 text-[#E6E8EC] hover:border-[#E08E45] hover:bg-[#262B34]'
              }`}
            >
              <span>Explode</span>
              <kbd
                className={`inline-flex translate-y-[1px] items-center justify-center rounded px-1 py-[2px] font-mono text-[10px] leading-none font-semibold ${
                  assemblyExploded
                    ? 'bg-[#181B20]/15 text-[#181B20]'
                    : 'bg-[#181B20] text-[#9AA2B1]'
                }`}
              >
                X
              </kbd>
            </button>
            <button
              type="button"
              data-testid="assembly-dims-toggle"
              aria-pressed={showAssemblyDimensions}
              onClick={toggleAssemblyDimensions}
              title="Toggle overall dimensions overlay (B)"
              className={`flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium shadow-lg backdrop-blur-sm transition-colors ${
                showAssemblyDimensions
                  ? 'border-[#E08E45] bg-[#E08E45] font-semibold text-[#181B20]'
                  : 'border-[#2E3440] bg-[#20242B]/90 text-[#E6E8EC] hover:border-[#E08E45] hover:bg-[#262B34]'
              }`}
            >
              <span>Dims</span>
              <kbd
                className={`inline-flex translate-y-[1px] items-center justify-center rounded px-1 py-[2px] font-mono text-[10px] leading-none font-semibold ${
                  showAssemblyDimensions
                    ? 'bg-[#181B20]/15 text-[#181B20]'
                    : 'bg-[#181B20] text-[#9AA2B1]'
                }`}
              >
                B
              </kbd>
            </button>
            <button
              type="button"
              data-testid="assembly-health-toggle"
              data-health-status={
                assemblyHealth.errorCount > 0
                  ? 'error'
                  : assemblyHealth.warningCount > 0
                    ? 'warning'
                    : 'ok'
              }
              data-error-count={assemblyHealth.errorCount}
              data-warning-count={assemblyHealth.warningCount}
              data-info-count={assemblyHealth.infoCount}
              aria-expanded={healthOpen}
              aria-controls="assembly-health-popover"
              onClick={toggleHealthPopover}
              title="Toggle Assembly Health diagnostics (H)"
              className={`flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium shadow-lg backdrop-blur-sm transition-colors ${
                assemblyHealth.errorCount > 0
                  ? `border-red-500/40 bg-red-500/20 text-red-300 hover:border-red-400 hover:bg-red-500/25 ${
                      healthOpen ? 'ring-1 ring-red-400/70' : ''
                    }`
                  : assemblyHealth.warningCount > 0
                    ? `border-amber-500/40 bg-amber-500/20 text-amber-300 hover:border-amber-400 hover:bg-amber-500/25 ${
                        healthOpen ? 'ring-1 ring-amber-400/70' : ''
                      }`
                    : `border-emerald-500/35 bg-emerald-500/15 text-emerald-300 hover:border-emerald-400/60 hover:bg-emerald-500/20 ${
                        healthOpen ? 'ring-1 ring-emerald-400/70' : ''
                      }`
              }`}
            >
              {assemblyHealth.errorCount > 0 ? (
                <>
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-red-400"
                  />
                  <span>
                    Health{' '}
                    {assemblyHealth.errorCount + assemblyHealth.warningCount}
                  </span>
                </>
              ) : assemblyHealth.warningCount > 0 ? (
                <>
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-amber-400"
                  />
                  <span>Health {assemblyHealth.warningCount}</span>
                </>
              ) : (
                <>
                  <span className="inline-flex items-center gap-1">
                    <span>Health</span>
                    <svg
                      width="11"
                      height="11"
                      viewBox="0 0 12 12"
                      fill="none"
                      aria-hidden="true"
                      className="shrink-0 text-emerald-300"
                    >
                      <path
                        d="M2.2 6.3L4.8 8.8L9.8 3.2"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <span className="sr-only"> ✓</span>
                  </span>
                  {assemblyHealth.infoCount > 0 && (
                    <span className="font-mono text-[10.5px] text-sky-300">
                      · {assemblyHealth.infoCount}
                    </span>
                  )}
                </>
              )}
              <kbd
                className={`inline-flex translate-y-[1px] items-center justify-center rounded px-1 py-[2px] font-mono text-[10px] leading-none font-semibold ${
                  assemblyHealth.errorCount > 0
                    ? 'bg-red-950/60 text-red-200'
                    : assemblyHealth.warningCount > 0
                      ? 'bg-amber-950/60 text-amber-200'
                      : 'bg-emerald-950/60 text-emerald-200'
                }`}
              >
                H
              </kbd>
            </button>
            <button
              type="button"
              data-testid="assembly-help-button"
              onClick={() => setHelpOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={helpOpen}
              aria-label="Keyboard shortcuts"
              title="Keyboard shortcuts (?)"
              className="flex h-7.5 w-7.5 cursor-pointer items-center justify-center rounded-md border border-[#2E3440] bg-[#20242B]/90 font-mono text-xs font-bold text-[#E08E45] shadow-lg backdrop-blur-sm transition-colors hover:border-[#E08E45] hover:bg-[#262B34] hover:text-[#F8DFC2]"
            >
              ?
            </button>
          </div>

          {(hiddenInstanceIds.length > 0 || hudOverallSize) && (
            <div className="flex items-center justify-end gap-1.5">
              {hiddenInstanceIds.length > 0 && (
                <button
                  type="button"
                  data-testid="assembly-hidden-pill"
                  onClick={showAllHiddenInstances}
                  title="Click to show all hidden parts (Shift+Y unhides one)"
                  className="pointer-events-auto flex cursor-pointer items-center gap-1.5 rounded-md border border-[#E08E45]/55 bg-[#E08E45]/18 px-2 py-1 text-[11px] font-medium text-[#F2C97D] shadow-md backdrop-blur-sm transition-colors hover:border-[#E08E45] hover:bg-[#E08E45]/30 hover:text-[#FFF1DC]"
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                    className="shrink-0"
                  >
                    <path
                      d="M2.2 2.2L13.8 13.8M6.5 4.2C7 4.07 7.5 4 8 4C11.2 4 13.6 6.2 14.5 8C14.1 8.8 13.4 9.7 12.5 10.4M10.4 11.5C9.6 11.8 8.8 12 8 12C4.8 12 2.4 9.8 1.5 8C2.1 6.9 3 5.8 4.2 5"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span>Hidden {hiddenInstanceIds.length}</span>
                </button>
              )}
              {hudOverallSize && (
                <div
                  data-testid="assembly-overall-dims"
                  title={`Overall L × W × H: ${formatLengthWithDecimal(hudOverallSize.length).combined} × ${formatLengthWithDecimal(hudOverallSize.width).combined} × ${formatLengthWithDecimal(hudOverallSize.height).combined}`}
                  className="pointer-events-none flex items-center gap-1.5 rounded-md border border-[#2E3440]/85 bg-[#14171C]/85 px-2.5 py-1 font-mono text-[11px] text-[#E6E8EC] shadow-md backdrop-blur-sm"
                >
                  <span className="text-[10px] font-semibold tracking-wide text-[#9AA2B1] uppercase">
                    L × W × H
                  </span>
                  <span className="font-semibold">
                    {formatInches(hudOverallSize.length, 16)} ×{' '}
                    {formatInches(hudOverallSize.width, 16)} ×{' '}
                    {formatInches(hudOverallSize.height, 16)}
                  </span>
                  {assemblyExploded && showAssemblyDimensions && (
                    <span className="rounded bg-[#E08E45]/15 px-1 py-0.5 text-[9px] font-semibold text-[#E08E45]">
                      exploded
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Floating Assembly Health Diagnostics Popover */}
          {healthOpen && (
            <div
              id="assembly-health-popover"
              role="region"
              aria-label="Assembly Health"
              data-testid="assembly-health-popover"
              className="pointer-events-auto z-30 flex max-h-[420px] w-[360px] flex-col overflow-hidden rounded-xl border border-[#2E3440] bg-zinc-900/95 text-[#E6E8EC] shadow-2xl backdrop-blur-md"
            >
              {/* Popover Header */}
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#2E3440] bg-[#20242B]/90 px-3.5 py-2.5">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <h3 className="text-xs font-semibold tracking-tight text-[#E6E8EC]">
                    Assembly Health
                  </h3>
                  {assemblyHealth.errorCount > 0 && (
                    <span className="rounded-full border border-red-500/40 bg-red-500/20 px-1.5 py-0.25 font-mono text-[10px] font-semibold text-red-300">
                      {assemblyHealth.errorCount} err
                    </span>
                  )}
                  {assemblyHealth.warningCount > 0 && (
                    <span className="rounded-full border border-amber-500/40 bg-amber-500/20 px-1.5 py-0.25 font-mono text-[10px] font-semibold text-amber-300">
                      {assemblyHealth.warningCount} warn
                    </span>
                  )}
                  {assemblyHealth.infoCount > 0 && (
                    <span className="rounded-full border border-sky-500/35 bg-sky-500/15 px-1.5 py-0.25 font-mono text-[10px] font-semibold text-sky-300">
                      {assemblyHealth.infoCount}{' '}
                      {assemblyHealth.infoCount === 1 ? 'tip' : 'tips'}
                    </span>
                  )}
                  {assemblyHealth.errorCount === 0 &&
                    assemblyHealth.warningCount === 0 &&
                    assemblyHealth.infoCount === 0 && (
                      <span className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.25 text-[10px] font-semibold text-emerald-300">
                        All Clear
                      </span>
                    )}
                  {assemblyExploded && (
                    <span
                      data-testid="assembly-health-assembled-tag"
                      title="Diagnostics always evaluate true assembled positions"
                      className="rounded bg-[#E08E45]/15 px-1.5 py-0.25 text-[9.5px] font-semibold text-[#E08E45]"
                    >
                      (assembled)
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  data-testid="assembly-health-close"
                  onClick={closeHealthPopover}
                  aria-label="Close Assembly Health"
                  className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md border border-[#2E3440] bg-[#181B20] text-sm leading-none text-[#9AA2B1] transition-colors hover:border-[#E08E45] hover:text-[#E6E8EC]"
                >
                  ×
                </button>
              </div>

              {/* Popover Body */}
              <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-2.5">
                {assemblyHealth.issues.length === 0 ? (
                  <div
                    data-testid="assembly-health-empty"
                    className="flex items-center gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-3 text-xs text-emerald-200"
                  >
                    <span
                      aria-hidden="true"
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-300"
                    >
                      <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
                        <path
                          d="M2.2 6.3L4.8 8.8L9.8 3.2"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </span>
                    <span className="leading-snug">
                      No geometry, stability, or joinery issues detected.
                    </span>
                  </div>
                ) : (
                  <>
                    {assemblyHealth.errorCount === 0 &&
                      assemblyHealth.warningCount === 0 && (
                        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-2 text-[11px] text-emerald-200">
                          <svg
                            width="12"
                            height="12"
                            viewBox="0 0 12 12"
                            fill="none"
                            aria-hidden="true"
                            className="shrink-0 text-emerald-300"
                          >
                            <path
                              d="M2.2 6.3L4.8 8.8L9.8 3.2"
                              stroke="currentColor"
                              strokeWidth="1.8"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                          <span>
                            No interference, geometry, or stability issues detected.
                          </span>
                        </div>
                      )}

                    {/* Bucket 1: Interference (Red, expanded by default) */}
                    {healthBuckets.interference.length > 0 && (
                      <section aria-label="Interference" className="space-y-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setHealthInterferenceOpen((prev) => !prev)
                          }
                          aria-expanded={healthInterferenceOpen}
                          className="flex w-full cursor-pointer items-center justify-between rounded-md bg-red-500/10 px-2 py-1 text-[11px] font-semibold text-red-300 transition-colors hover:bg-red-500/15"
                        >
                          <span className="flex items-center gap-1.5">
                            <span
                              aria-hidden="true"
                              className="h-2 w-2 rounded-full bg-red-400"
                            />
                            <span>Interference</span>
                            <span className="rounded bg-red-500/20 px-1.5 py-0.25 font-mono text-[10px]">
                              {healthBuckets.interference.length}
                            </span>
                          </span>
                          <svg
                            width="10"
                            height="10"
                            viewBox="0 0 12 12"
                            fill="none"
                            aria-hidden="true"
                            className={`shrink-0 transition-transform ${
                              healthInterferenceOpen ? 'rotate-0' : '-rotate-90'
                            }`}
                          >
                            <path
                              d="M3 4.5L6 7.5L9 4.5"
                              stroke="currentColor"
                              strokeWidth="1.6"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        </button>
                        {healthInterferenceOpen && (
                          <div className="space-y-1.5">
                            {healthBuckets.interference.map((issue) => {
                              const isHovered =
                                hoveredAssemblyHealthId === issue.id;
                              const primaryLabel =
                                issue.instanceIds.length > 0
                                  ? instanceLabelById.get(issue.instanceIds[0])
                                  : undefined;
                              return (
                                <button
                                  key={issue.id}
                                  type="button"
                                  data-testid="assembly-health-issue"
                                  data-rule={issue.code}
                                  data-severity={issue.severity}
                                  data-category={issue.category}
                                  onMouseEnter={() =>
                                    setHoveredAssemblyHealthId(issue.id)
                                  }
                                  onMouseLeave={() =>
                                    setHoveredAssemblyHealthId(null)
                                  }
                                  onClick={() => {
                                    if (issue.instanceIds.length > 0) {
                                      selectInstance(issue.instanceIds[0]);
                                    }
                                  }}
                                  className={`block w-full cursor-pointer rounded-lg border px-2.5 py-2 text-left transition-colors ${
                                    isHovered
                                      ? 'border-red-400 bg-red-500/15 ring-1 ring-red-400/50'
                                      : 'border-red-500/35 bg-[#181B20]/90 hover:border-red-400/80'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11.5px] font-semibold text-red-200">
                                      {issue.title}
                                    </span>
                                    {primaryLabel && (
                                      <span className="max-w-[115px] truncate rounded bg-[#20242B] px-1.5 py-0.25 font-mono text-[9.5px] text-[#9AA2B1]">
                                        {primaryLabel}
                                      </span>
                                    )}
                                  </div>
                                  <p className="mt-1 text-[11px] leading-snug text-[#CBD5E1]">
                                    {issue.message}
                                  </p>
                                  <p className="mt-1 text-[10.5px] leading-snug text-[#9AA2B1]">
                                    <span className="font-semibold text-red-300">
                                      Fix:
                                    </span>{' '}
                                    {issue.suggestion}
                                  </p>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </section>
                    )}

                    {/* Bucket 2: Geometry & Stability (Amber, expanded by default) */}
                    {healthBuckets.warnings.length > 0 && (
                      <section
                        aria-label="Geometry and Stability"
                        className="space-y-1.5"
                      >
                        <button
                          type="button"
                          onClick={() => setHealthWarningsOpen((prev) => !prev)}
                          aria-expanded={healthWarningsOpen}
                          className="flex w-full cursor-pointer items-center justify-between rounded-md bg-amber-500/10 px-2 py-1 text-[11px] font-semibold text-amber-300 transition-colors hover:bg-amber-500/15"
                        >
                          <span className="flex items-center gap-1.5">
                            <span
                              aria-hidden="true"
                              className="h-2 w-2 rounded-full bg-amber-400"
                            />
                            <span>Geometry &amp; Stability</span>
                            <span className="rounded bg-amber-500/20 px-1.5 py-0.25 font-mono text-[10px]">
                              {healthBuckets.warnings.length}
                            </span>
                          </span>
                          <svg
                            width="10"
                            height="10"
                            viewBox="0 0 12 12"
                            fill="none"
                            aria-hidden="true"
                            className={`shrink-0 transition-transform ${
                              healthWarningsOpen ? 'rotate-0' : '-rotate-90'
                            }`}
                          >
                            <path
                              d="M3 4.5L6 7.5L9 4.5"
                              stroke="currentColor"
                              strokeWidth="1.6"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        </button>
                        {healthWarningsOpen && (
                          <div className="space-y-1.5">
                            {healthBuckets.warnings.map((issue) => {
                              const isHovered =
                                hoveredAssemblyHealthId === issue.id;
                              const primaryLabel =
                                issue.instanceIds.length > 0
                                  ? instanceLabelById.get(issue.instanceIds[0])
                                  : undefined;
                              return (
                                <button
                                  key={issue.id}
                                  type="button"
                                  data-testid="assembly-health-issue"
                                  data-rule={issue.code}
                                  data-severity={issue.severity}
                                  data-category={issue.category}
                                  onMouseEnter={() =>
                                    setHoveredAssemblyHealthId(issue.id)
                                  }
                                  onMouseLeave={() =>
                                    setHoveredAssemblyHealthId(null)
                                  }
                                  onClick={() => {
                                    if (issue.instanceIds.length > 0) {
                                      selectInstance(issue.instanceIds[0]);
                                    }
                                  }}
                                  className={`block w-full cursor-pointer rounded-lg border px-2.5 py-2 text-left transition-colors ${
                                    isHovered
                                      ? 'border-amber-400 bg-amber-500/15 ring-1 ring-amber-400/50'
                                      : 'border-amber-500/35 bg-[#181B20]/90 hover:border-amber-400/80'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11.5px] font-semibold text-amber-200">
                                      {issue.title}
                                    </span>
                                    {primaryLabel && (
                                      <span className="max-w-[115px] truncate rounded bg-[#20242B] px-1.5 py-0.25 font-mono text-[9.5px] text-[#9AA2B1]">
                                        {primaryLabel}
                                      </span>
                                    )}
                                  </div>
                                  <p className="mt-1 text-[11px] leading-snug text-[#CBD5E1]">
                                    {issue.message}
                                  </p>
                                  <p className="mt-1 text-[10.5px] leading-snug text-[#9AA2B1]">
                                    <span className="font-semibold text-amber-300">
                                      Fix:
                                    </span>{' '}
                                    {issue.suggestion}
                                  </p>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </section>
                    )}

                    {/* Bucket 3: Joinery & Craft Tips (Sky-Blue, collapsed by default) */}
                    {healthBuckets.tips.length > 0 && (
                      <section
                        aria-label="Joinery and Craft Tips"
                        className="space-y-1.5"
                      >
                        <button
                          type="button"
                          data-testid="assembly-health-tips-toggle"
                          onClick={() => setHealthTipsOpen((prev) => !prev)}
                          aria-expanded={healthTipsOpen}
                          className="flex w-full cursor-pointer items-center justify-between rounded-md bg-sky-500/10 px-2 py-1 text-[11px] font-semibold text-sky-300 transition-colors hover:bg-sky-500/15"
                        >
                          <span className="flex items-center gap-1.5">
                            <span
                              aria-hidden="true"
                              className="h-2 w-2 rounded-full bg-sky-400"
                            />
                            <span>Joinery &amp; Craft Tips</span>
                            <span className="rounded bg-sky-500/20 px-1.5 py-0.25 font-mono text-[10px]">
                              {healthBuckets.tips.length}
                            </span>
                          </span>
                          <svg
                            width="10"
                            height="10"
                            viewBox="0 0 12 12"
                            fill="none"
                            aria-hidden="true"
                            className={`shrink-0 transition-transform ${
                              healthTipsOpen ? 'rotate-0' : '-rotate-90'
                            }`}
                          >
                            <path
                              d="M3 4.5L6 7.5L9 4.5"
                              stroke="currentColor"
                              strokeWidth="1.6"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        </button>
                        {healthTipsOpen && (
                          <div className="space-y-1.5">
                            {healthBuckets.tips.map((issue) => {
                              const isHovered =
                                hoveredAssemblyHealthId === issue.id;
                              const primaryLabel =
                                issue.instanceIds.length > 0
                                  ? instanceLabelById.get(issue.instanceIds[0])
                                  : undefined;
                              return (
                                <button
                                  key={issue.id}
                                  type="button"
                                  data-testid="assembly-health-issue"
                                  data-rule={issue.code}
                                  data-severity={issue.severity}
                                  data-category={issue.category}
                                  onMouseEnter={() =>
                                    setHoveredAssemblyHealthId(issue.id)
                                  }
                                  onMouseLeave={() =>
                                    setHoveredAssemblyHealthId(null)
                                  }
                                  onClick={() => {
                                    if (issue.instanceIds.length > 0) {
                                      selectInstance(issue.instanceIds[0]);
                                    }
                                  }}
                                  className={`block w-full cursor-pointer rounded-lg border px-2.5 py-2 text-left transition-colors ${
                                    isHovered
                                      ? 'border-sky-400 bg-sky-500/15 ring-1 ring-sky-400/50'
                                      : 'border-sky-500/30 bg-[#181B20]/90 hover:border-sky-400/80'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11.5px] font-semibold text-sky-200">
                                      {issue.title}
                                    </span>
                                    {primaryLabel && (
                                      <span className="max-w-[115px] truncate rounded bg-[#20242B] px-1.5 py-0.25 font-mono text-[9.5px] text-[#9AA2B1]">
                                        {primaryLabel}
                                      </span>
                                    )}
                                  </div>
                                  <p className="mt-1 text-[11px] leading-snug text-[#CBD5E1]">
                                    {issue.message}
                                  </p>
                                  <p className="mt-1 text-[10.5px] leading-snug text-[#9AA2B1]">
                                    <span className="font-semibold text-sky-300">
                                      Fix:
                                    </span>{' '}
                                    {issue.suggestion}
                                  </p>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </section>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Bottom-Center Contextual Alignment Popover + Floating Tool Bar */}
        <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex flex-col items-center gap-2.5 px-4">
          {/* Prompt when only Face A is picked */}
          {facePickA && !facePickB && (isAlignMode || isMeasureMode) && (
            <div className="pointer-events-auto flex items-center gap-2.5 rounded-lg border border-[#2E3440] bg-[#20242B]/95 px-3 py-1.5 text-xs text-[#E6E8EC] shadow-xl backdrop-blur-md">
              <span className="inline-block h-2 w-2 rounded-full bg-[#E08E45]" />
              <span>
                <strong className="text-[#E08E45]">Face A</strong> selected on{' '}
                <span className="font-mono">
                  {faceAInstance?.label ?? 'part'}
                </span>{' '}
                — click <strong className="text-[#38BDF8]">Face B</strong>{' '}
                {isMeasureMode
                  ? 'on any part to measure'
                  : 'on another part'}
              </span>
              <button
                type="button"
                onClick={clearFacePicks}
                className="cursor-pointer rounded bg-[#262B34] px-2 py-0.5 text-[11px] text-[#9AA2B1] ring-1 ring-[#2E3440] hover:text-[#E6E8EC]"
              >
                Clear
              </button>
            </div>
          )}

          {/* Prompt when only Edge A is picked in Mate mode */}
          {edgePickA && activeTool === 'mate' && (
            <div
              data-testid="edge-pick-prompt"
              className="pointer-events-auto flex items-center gap-2.5 rounded-lg border border-[#2E3440] bg-[#20242B]/95 px-3 py-1.5 text-xs text-[#E6E8EC] shadow-xl backdrop-blur-md"
            >
              <span className="inline-block h-2 w-2 rounded-full bg-[#E08E45]" />
              <span>
                <strong className="text-[#E08E45]">Edge A</strong> selected on{' '}
                <span className="font-mono">
                  {edgeAInstance?.label ?? 'part'}
                </span>{' '}
                — hold Shift and click{' '}
                <strong className="text-[#38BDF8]">Edge B</strong> on another
                part
              </span>
              <button
                type="button"
                onClick={clearFacePicks}
                className="cursor-pointer rounded bg-[#262B34] px-2 py-0.5 text-[11px] text-[#9AA2B1] ring-1 ring-[#2E3440] hover:text-[#E6E8EC]"
              >
                Clear
              </button>
            </div>
          )}

          {/* Floating Paint Panel when Paint (C) tool is active */}
          {isPaintMode && (
            <div
              role="region"
              aria-label="Face Paint Brush"
              data-testid="assembly-paint-panel"
              className="pointer-events-auto w-[430px] max-w-[calc(100vw-2rem)] rounded-xl border border-[#2E3440] bg-[#20242B]/95 px-3.5 py-2.5 text-xs text-[#E6E8EC] shadow-2xl backdrop-blur-md"
            >
              {/* Header */}
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="h-3.5 w-3.5 rounded-sm border border-white/25 shadow-xs"
                    style={
                      paintClearMode
                        ? {
                            backgroundImage:
                              'repeating-linear-gradient(90deg, #d9b07e 0px, #d9b07e 3px, #b8844c 3px, #b8844c 5px)',
                          }
                        : buildPaintSwatchStyle(paintColor, paintTranslucency)
                    }
                  />
                  <span className="text-xs font-semibold tracking-tight text-[#E6E8EC]">
                    Face Paint
                  </span>
                  <span className="text-[10.5px] text-[#9AA2B1]">
                    Click faces · Enter / Esc to finish
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => cancelActiveCommand(false)}
                  className="cursor-pointer rounded bg-[#262B34] px-2 py-0.5 text-[11px] font-medium text-[#CBD5E1] ring-1 ring-[#2E3440] transition-colors hover:border-[#E08E45] hover:bg-[#2F3642] hover:text-[#E6E8EC]"
                >
                  Done
                </button>
              </div>

              {/* Color picker + Translucency slider + Bare Wood clear toggle */}
              <div className="flex items-center gap-3 rounded-lg border border-[#2E3440] bg-[#181B20]/90 px-2.5 py-2">
                <label className="flex shrink-0 cursor-pointer items-center gap-1.5">
                  <input
                    type="color"
                    aria-label="Paint color"
                    data-testid="paint-color-input"
                    value={paintColor}
                    onChange={(e) => setPaintColor(e.target.value)}
                    className="h-7 w-7 cursor-pointer rounded border border-[#2E3440] bg-transparent p-0"
                  />
                  <span
                    className={`font-mono text-[11px] ${
                      paintClearMode ? 'text-[#6A7485] line-through' : 'text-[#E6E8EC]'
                    }`}
                  >
                    {paintColor.toLowerCase()}
                  </span>
                </label>

                <div className="min-w-0 flex-1">
                  <div className="mb-1 flex items-center justify-between text-[10.5px]">
                    <span className="font-medium text-[#9AA2B1]">
                      Translucency
                    </span>
                    <span
                      data-testid="paint-translucency-label"
                      className="font-mono font-semibold text-[#F2C97D]"
                    >
                      {paintClearMode
                        ? 'Bare Wood'
                        : `${paintTranslucencyPct}% · ${paintTranslucencyLabel}`}
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label="Paint translucency"
                    data-testid="paint-translucency-slider"
                    min={0}
                    max={100}
                    step={1}
                    value={paintTranslucencyPct}
                    onChange={(e) => {
                      const pct = Number(e.target.value);
                      setPaintTranslucency(pct / 100);
                    }}
                    className="h-1.5 w-full cursor-pointer accent-[#E08E45]"
                  />
                  <div className="mt-0.5 flex items-center justify-between text-[9.5px] text-[#7B8494]">
                    <span>0% Solid</span>
                    <span>100% Bare</span>
                  </div>
                </div>

                <button
                  type="button"
                  data-testid="paint-clear-swatch"
                  aria-pressed={paintClearMode}
                  onClick={() => setPaintClearMode(!paintClearMode)}
                  title="Click any painted face to restore bare wood"
                  className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                    paintClearMode
                      ? 'border-[#E08E45] bg-[#E08E45]/20 text-[#F8DFC2] ring-1 ring-[#E08E45]/60'
                      : 'border-[#2E3440] bg-[#20242B] text-[#CBD5E1] hover:border-[#454E5E] hover:bg-[#262B34]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="h-3.5 w-3.5 shrink-0 rounded-xs border border-black/35"
                    style={{
                      backgroundImage:
                        'repeating-linear-gradient(90deg, #d9b07e 0px, #d9b07e 3px, #b8844c 3px, #b8844c 5px)',
                    }}
                  />
                  <span>Bare Wood</span>
                </button>
              </div>

              {/* Project Colors row */}
              <div
                data-testid="paint-project-colors"
                className="mt-2 flex items-center gap-2"
              >
                <span className="w-[78px] shrink-0 text-[10px] font-semibold tracking-wide text-[#9AA2B1] uppercase">
                  Project
                </span>
                <div className="flex min-h-[22px] flex-1 flex-wrap items-center gap-1.5">
                  {projectPaintSwatches.length === 0 ? (
                    <span className="text-[10.5px] text-[#6A7485]">
                      None painted yet
                    </span>
                  ) : (
                    projectPaintSwatches.map((swatch) => {
                      const pct = Math.round(swatch.translucency * 100);
                      const isActive =
                        !paintClearMode &&
                        paintColor === swatch.color &&
                        Math.abs(paintTranslucency - swatch.translucency) < 0.005;
                      return (
                        <button
                          key={`${swatch.color}|${swatch.translucency.toFixed(3)}`}
                          type="button"
                          data-testid="paint-project-swatch"
                          data-color={swatch.color}
                          data-translucency={pct}
                          onClick={() =>
                            selectProjectPaint(swatch.color, swatch.translucency)
                          }
                          title={`${swatch.color} · ${pct}% (${getTranslucencyModeLabel(pct)})`}
                          className={`flex cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors ${
                            isActive
                              ? 'border-[#E08E45] bg-[#E08E45]/18 text-[#F8DFC2] ring-1 ring-[#E08E45]/60'
                              : 'border-[#2E3440] bg-[#181B20] text-[#CBD5E1] hover:border-[#454E5E]'
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className="h-3 w-3 shrink-0 rounded-xs border border-white/20"
                            style={buildPaintSwatchStyle(
                              swatch.color,
                              swatch.translucency,
                            )}
                          />
                          <span>{pct > 0 ? `${pct}%` : 'Solid'}</span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Starter Swatches / Presets row */}
              <div className="mt-1.5 flex items-center gap-2">
                <span className="w-[78px] shrink-0 text-[10px] font-semibold tracking-wide text-[#9AA2B1] uppercase">
                  Presets
                </span>
                <div className="flex flex-1 flex-wrap items-center gap-1.5">
                  {PAINT_STARTER_SWATCHES.map((preset) => {
                    const pct = Math.round(preset.translucency * 100);
                    const isActive =
                      !paintClearMode &&
                      paintColor === preset.color &&
                      Math.abs(paintTranslucency - preset.translucency) < 0.005;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() =>
                          selectProjectPaint(preset.color, preset.translucency)
                        }
                        title={`${preset.label} (${preset.color} · ${pct > 0 ? `${pct}% stain` : 'solid paint'})`}
                        aria-label={preset.label}
                        className={`h-5 w-5 cursor-pointer rounded border transition-transform hover:scale-110 ${
                          isActive
                            ? 'border-[#E08E45] ring-2 ring-[#E08E45]/70'
                            : 'border-white/25'
                        }`}
                        style={buildPaintSwatchStyle(
                          preset.color,
                          preset.translucency,
                        )}
                      />
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Contextual Measurement Popover when Measure (D) has Face A & Face B */}
          {isMeasureMode && measurement && (
            <div
              role="dialog"
              aria-label="Face Measurement"
              data-testid="measurement-popover"
              className="pointer-events-auto min-w-[300px] rounded-xl border border-[#2E3440] bg-[#20242B]/95 px-4 py-3 shadow-2xl backdrop-blur-md"
            >
              <div className="mb-2.5 flex items-center justify-between gap-4">
                <div className="text-xs font-semibold text-[#E6E8EC]">
                  Measure{' '}
                  <span className="text-[#E08E45]">
                    Face A ({faceAInstance?.label ?? 'A'})
                  </span>{' '}
                  ↔{' '}
                  <span className="text-[#38BDF8]">
                    Face B ({faceBInstance?.label ?? 'B'})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={clearFacePicks}
                  className="cursor-pointer rounded bg-[#262B34] px-2 py-0.5 text-[11px] text-[#9AA2B1] ring-1 ring-[#2E3440] transition-colors hover:bg-[#2F3642] hover:text-[#E6E8EC]"
                >
                  Clear
                </button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div
                  data-testid="measurement-distance"
                  className="rounded-lg border border-[#2E3440] bg-[#181B20]/90 px-3 py-2"
                >
                  <div className="flex items-center gap-1.5 text-[10px] font-medium tracking-wide text-[#9AA2B1] uppercase">
                    <span>Closest Distance</span>
                    {assemblyExploded && (
                      <span
                        data-testid="measurement-assembled-tag"
                        className="rounded bg-[#E08E45]/15 px-1 py-0.5 text-[9px] font-semibold tracking-normal text-[#E08E45] normal-case"
                      >
                        (assembled)
                      </span>
                    )}
                  </div>
                  {measurement.distance < 1e-4 ? (
                    <div className="mt-0.5 font-mono text-sm font-semibold text-[#38BDF8]">
                      0&quot;{' '}
                      <span className="text-xs font-normal text-[#9AA2B1]">
                        (Touching)
                      </span>
                    </div>
                  ) : (
                    <div className="mt-0.5 flex items-baseline gap-1.5 font-mono">
                      <span className="text-sm font-semibold text-[#E6E8EC]">
                        {formatInches(measurement.distance, 32)}
                      </span>
                      <span className="text-[11px] text-[#9AA2B1]">
                        ({measurement.distance.toFixed(3)}&quot;)
                      </span>
                    </div>
                  )}
                </div>

                <div
                  data-testid="measurement-angle"
                  className="rounded-lg border border-[#2E3440] bg-[#181B20]/90 px-3 py-2"
                >
                  <div className="text-[10px] font-medium tracking-wide text-[#9AA2B1] uppercase">
                    Angle
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-[#E6E8EC]">
                    {measurement.parallelKind === 'opposing' ? (
                      <>
                        0°{' '}
                        <span className="text-xs font-normal text-[#9AA2B1]">
                          (Parallel · opposing)
                        </span>
                      </>
                    ) : measurement.parallelKind === 'codirectional' ? (
                      <>
                        0°{' '}
                        <span className="text-xs font-normal text-[#9AA2B1]">
                          (Parallel · co-directional)
                        </span>
                      </>
                    ) : (
                      <>
                        {measurement.planeAngleDeg.toFixed(1)}°{' '}
                        <span className="text-xs font-normal text-[#9AA2B1]">
                          ({(180 - measurement.planeAngleDeg).toFixed(1)}° suppl.)
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Non-blocking Parallel 180° Flip toast (activeTool is already null) */}
          {lastParallelPair && activeTool === null && (
            <div
              role="status"
              data-testid="parallel-flip-toast"
              className="pointer-events-auto flex items-center gap-2.5 rounded-lg border border-[#2E3440] bg-[#20242B]/95 px-3 py-1.5 text-xs text-[#E6E8EC] shadow-xl backdrop-blur-md"
            >
              <span>Made parallel</span>
              <span className="text-[#9AA2B1]">—</span>
              <button
                type="button"
                onClick={() => flipLastParallel()}
                className="cursor-pointer rounded bg-[#262B34] px-2.5 py-0.5 text-xs font-medium text-[#E08E45] ring-1 ring-[#E08E45]/40 transition-colors hover:bg-[#2F3642]"
              >
                Flip 180°
              </button>
            </div>
          )}

          {/* Non-blocking Edge Mate feedback toast (e.g. non-parallel closest-point snap) */}
          {mateFeedback && activeTool === null && (
            <div
              role="status"
              data-testid="mate-feedback-toast"
              className="pointer-events-auto flex items-center gap-2.5 rounded-lg border border-[#2E3440] bg-[#20242B]/95 px-3 py-1.5 text-xs text-[#E6E8EC] shadow-xl backdrop-blur-md"
            >
              <span className="inline-block h-2 w-2 rounded-full bg-[#E08E45]" />
              <span>{mateFeedback.message}</span>
            </div>
          )}

          {/* Floating Dark CAD Tool Dock: Normal Unified Row OR Vim-Style Permanent Constraint Submode */}
          <div
            role="toolbar"
            aria-label="Assembly tools"
            data-testid="assembly-toolbar"
            className="pointer-events-auto flex max-w-full flex-col items-center gap-1.5 rounded-xl border border-[#2E3440] bg-[#20242B]/95 px-2.5 py-2 shadow-2xl backdrop-blur-xs"
          >
            {!inConstraintSubmode ? (
              <div
                data-testid="assembly-normal-dock"
                className="flex flex-wrap items-center justify-center gap-1"
              >
                {TOOL_ITEMS.map((tool) => {
                  const active =
                    activeTool === tool.id && !assemblyToolIsPermanent;
                  return (
                    <button
                      key={tool.id}
                      type="button"
                      onClick={() => toggleTool(tool.id)}
                      aria-pressed={active}
                      data-testid={`tool-${tool.id}`}
                      title={`${tool.label} (${tool.shortcut})`}
                      className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                        active
                          ? 'bg-[#E08E45] text-[#181B20] shadow-xs'
                          : 'bg-[#181B20] text-[#E6E8EC] ring-1 ring-[#2E3440] hover:bg-[#262B34]'
                      }`}
                    >
                      <span>{tool.label}</span>
                      <kbd
                        className={`inline-flex translate-y-[1px] items-center justify-center rounded px-1 py-[2px] font-mono text-[10px] leading-none font-semibold ${
                          active
                            ? 'bg-[#181B20]/15 text-[#181B20]'
                            : 'bg-[#262B34] text-[#9AA2B1]'
                        }`}
                      >
                        {tool.shortcut}
                      </kbd>
                    </button>
                  );
                })}

                <button
                  type="button"
                  data-testid="tool-constraint"
                  aria-pressed={inConstraintSubmode}
                  title="Permanent Constraint Submode (K)"
                  onClick={handleEnterConstraintSubmode}
                  className="flex cursor-pointer items-center gap-1.5 rounded-md bg-[#181B20] px-2.5 py-1 text-xs font-medium text-[#E6E8EC] ring-1 ring-[#2E3440] transition-colors hover:bg-[#262B34]"
                >
                  <span>Constraint</span>
                  <kbd className="inline-flex translate-y-[1px] items-center justify-center rounded bg-[#262B34] px-1 py-[2px] font-mono text-[10px] leading-none font-semibold text-[#9AA2B1]">
                    K
                  </kbd>
                </button>
              </div>
            ) : (
              <div
                data-testid="assembly-constraint-dock"
                className="flex flex-wrap items-center justify-center gap-1"
              >
                {PERMANENT_CONSTRAINT_TOOLS.map((tool) => {
                  const active =
                    activeTool === tool.id && assemblyToolIsPermanent;
                  return (
                    <button
                      key={tool.id}
                      type="button"
                      onClick={() => handleSelectPermanentTool(tool.id)}
                      aria-pressed={active}
                      data-testid={tool.testId}
                      title={
                        tool.id === 'fix'
                          ? 'Fix part anchor (I)'
                          : `Permanent ${tool.label} (${tool.shortcut})`
                      }
                      className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                        active
                          ? 'bg-[#E08E45] text-[#181B20] shadow-xs'
                          : 'bg-[#181B20] text-[#E6E8EC] ring-1 ring-[#2E3440] hover:bg-[#262B34]'
                      }`}
                    >
                      <span>{tool.label}</span>
                      <kbd
                        className={`inline-flex translate-y-[1px] items-center justify-center rounded px-1 py-[2px] font-mono text-[10px] leading-none font-semibold ${
                          active
                            ? 'bg-[#181B20]/15 text-[#181B20]'
                            : 'bg-[#262B34] text-[#9AA2B1]'
                        }`}
                      >
                        {tool.shortcut}
                      </kbd>
                    </button>
                  );
                })}

                <button
                  type="button"
                  data-testid="assembly-constraint-submode-exit"
                  title="Exit Permanent Constraint Submode (Esc / Space)"
                  onClick={handleExitConstraintSubmode}
                  className="ml-1 flex cursor-pointer items-center gap-1 rounded-md border border-[#2E3440] bg-[#181B20] px-2 py-1 text-[10.5px] font-medium text-[#9AA2B1] transition-colors hover:border-[#E08E45]/60 hover:text-[#E6E8EC]"
                >
                  <kbd className="inline-flex translate-y-[1px] items-center justify-center rounded bg-[#262B34] px-1 py-[2px] font-mono text-[9.5px] leading-none text-[#CBD5E1]">
                    Esc
                  </kbd>
                  <span>/</span>
                  <kbd className="inline-flex translate-y-[1px] items-center justify-center rounded bg-[#262B34] px-1 py-[2px] font-mono text-[9.5px] leading-none text-[#CBD5E1]">
                    Space
                  </kbd>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Right Sidebar (~260px): Inspector */}
      <aside
        aria-label="Inspector"
        className="flex w-[260px] shrink-0 flex-col overflow-y-auto border-l border-[#2E3440] bg-[#181B20]"
      >
        {/* Selected Instance Header */}
        <div className="border-b border-[#2E3440] px-4 py-3.5">
          {selectedInstance ? (
            <div>
              <input
                type="text"
                aria-label="Instance label"
                value={labelDraft}
                onFocus={() => setLabelFocused(true)}
                onChange={(e) => setLabelDraft(e.target.value)}
                onBlur={() => {
                  setLabelFocused(false);
                  handleCommitLabel();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    handleCommitLabel();
                    e.currentTarget.blur();
                  } else if (e.key === 'Escape') {
                    setLabelDraft(selectedInstance.label);
                    e.currentTarget.blur();
                  }
                }}
                className="w-full rounded bg-transparent px-1 py-0.5 text-sm font-semibold text-[#E6E8EC] ring-1 ring-transparent transition-colors hover:bg-[#20242B] hover:ring-[#2E3440] focus:bg-[#20242B] focus:ring-[#E08E45] focus:outline-none"
              />
              <div className="mt-1 flex items-center gap-1.5 px-1 text-xs text-[#9AA2B1]">
                <span>Instance of</span>
                <button
                  type="button"
                  onClick={() => setMode('cut-editor')}
                  title="Edit part in Cut Editor"
                  className="cursor-pointer font-mono text-[#E08E45] hover:underline"
                >
                  {selectedInstance.partId}
                </button>
              </div>
              {selectedIsOrphaned && (
                <div
                  data-testid="orphan-part-badge"
                  className="mt-2.5 flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-medium text-amber-300"
                >
                  <span aria-hidden="true">⚠</span>
                  <span>Part missing in Cut Editor</span>
                </div>
              )}
              <div className="mt-2.5">
                <button
                  type="button"
                  data-testid="inspector-fix-toggle"
                  data-fixed={selectedIsFixed ? 'true' : 'false'}
                  aria-pressed={selectedIsFixed}
                  onClick={() => toggleInstanceFixed(selectedInstance.id)}
                  title="Anchor this part during constraint replay while still allowing manual movement"
                  className={`flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    selectedIsFixed
                      ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/25'
                      : 'border-[#2E3440] bg-[#20242B] text-[#CBD5E1] hover:border-[#454E5E] hover:bg-[#262B34] hover:text-[#E6E8EC]'
                  }`}
                >
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                    className="shrink-0"
                  >
                    {selectedIsFixed ? (
                      <>
                        <rect
                          x="3.25"
                          y="7.25"
                          width="9.5"
                          height="6.5"
                          rx="1.5"
                          stroke="currentColor"
                          strokeWidth="1.4"
                        />
                        <path
                          d="M5.5 7.25V5.25C5.5 3.86929 6.61929 2.75 8 2.75C9.38071 2.75 10.5 3.86929 10.5 5.25V7.25"
                          stroke="currentColor"
                          strokeWidth="1.4"
                          strokeLinecap="round"
                        />
                        <circle cx="8" cy="10.5" r="1" fill="currentColor" />
                      </>
                    ) : (
                      <>
                        <rect
                          x="3.25"
                          y="7.25"
                          width="9.5"
                          height="6.5"
                          rx="1.5"
                          stroke="currentColor"
                          strokeWidth="1.4"
                        />
                        <path
                          d="M5.5 7.25V5.25C5.5 3.86929 6.61929 2.75 8 2.75C9.12 2.75 10.07 3.49 10.39 4.5"
                          stroke="currentColor"
                          strokeWidth="1.4"
                          strokeLinecap="round"
                        />
                      </>
                    )}
                  </svg>
                  <span>{selectedIsFixed ? 'Fixed' : 'Fix Position'}</span>
                </button>
                <p className="mt-1 px-0.5 text-[10px] leading-snug text-[#7B8494]">
                  {selectedIsFixed
                    ? 'Anchored during constraint replay; still movable manually.'
                    : 'Anchor part during constraint replay (movable manually).'}
                </p>
              </div>
            </div>
          ) : (
            <div>
              <h2 className="text-sm font-semibold text-[#E6E8EC]">Inspector</h2>
              <p className="mt-1 text-xs text-[#9AA2B1]">
                Select a part in the 3D viewport to edit its transform or align
                faces.
              </p>
            </div>
          )}
        </div>

        {/* Move Mode: Prominent Auto-Mate Section */}
        {activeTool === 'move' && (
          <div className="border-b border-[#2E3440] bg-[#20242B]/55 px-4 py-3.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold tracking-wide text-[#E6E8EC]">
                Move Assist
              </h3>
              <span className="rounded bg-[#E08E45]/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#E08E45]">
                &lt; 1/4&quot;
              </span>
            </div>
            <button
              type="button"
              data-testid="auto-mate-button"
              disabled={!selectedInstance}
              onClick={handleAutoMate}
              className="mt-2.5 w-full cursor-pointer rounded-md bg-[#E08E45] px-3 py-2 text-xs font-semibold text-[#181B20] shadow-sm transition-colors hover:bg-[#EA9E59] disabled:cursor-not-allowed disabled:bg-[#262B34] disabled:text-[#9AA2B1] disabled:ring-1 disabled:ring-[#2E3440]"
            >
              Auto-Mate
            </button>
            <p className="mt-1.5 text-[11px] leading-snug text-[#9AA2B1]">
              Mates &amp; flushes nearby parallel faces (&lt; 1/4&quot;, no
              rotation)
            </p>
            {autoMateFeedback && (
              <div
                role="status"
                data-testid="auto-mate-feedback"
                className={`mt-2 rounded-md border px-2.5 py-1.5 text-[11px] font-medium ${
                  autoMateFeedback.applied
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-[#2E3440] bg-[#181B20] text-[#9AA2B1]'
                }`}
              >
                {autoMateFeedback.message}
              </div>
            )}
          </div>
        )}

        {/* Transform Section */}
        {selectedInstance && (
          <div className="border-b border-[#2E3440] px-4 py-3.5">
            <h3 className="text-xs font-semibold tracking-wide text-[#E6E8EC]">
              Transform
            </h3>

            <div className="mt-2.5">
              <div className="mb-1.5 text-[11px] text-[#9AA2B1]">Position</div>
              <div className="grid grid-cols-3 gap-1.5">
                <AxisInputField
                  axis="X"
                  ariaLabel="Position X"
                  formattedValue={formatInches(
                    selectedInstance.position[0],
                    16,
                  )}
                  onCommit={(raw) => handleCommitPosition(0, raw)}
                />
                <AxisInputField
                  axis="Y"
                  ariaLabel="Position Y"
                  formattedValue={formatInches(
                    selectedInstance.position[1],
                    16,
                  )}
                  onCommit={(raw) => handleCommitPosition(1, raw)}
                />
                <AxisInputField
                  axis="Z"
                  ariaLabel="Position Z"
                  formattedValue={formatInches(
                    selectedInstance.position[2],
                    16,
                  )}
                  onCommit={(raw) => handleCommitPosition(2, raw)}
                />
              </div>
            </div>

            <div className="mt-3">
              <div className="mb-1.5 text-[11px] text-[#9AA2B1]">Rotation</div>
              <div className="grid grid-cols-3 gap-1.5">
                <AxisInputField
                  axis="X"
                  ariaLabel="Rotation X"
                  formattedValue={formatAngle(selectedEulerDeg[0])}
                  onCommit={(raw) => handleCommitRotation(0, raw)}
                />
                <AxisInputField
                  axis="Y"
                  ariaLabel="Rotation Y"
                  formattedValue={formatAngle(selectedEulerDeg[1])}
                  onCommit={(raw) => handleCommitRotation(1, raw)}
                />
                <AxisInputField
                  axis="Z"
                  ariaLabel="Rotation Z"
                  formattedValue={formatAngle(selectedEulerDeg[2])}
                  onCommit={(raw) => handleCommitRotation(2, raw)}
                />
              </div>
            </div>
          </div>
        )}

        {/* Snapping Section */}
        <div className="border-b border-[#2E3440] px-4 py-3.5">
          <h3 className="text-xs font-semibold tracking-wide text-[#E6E8EC]">
            Snapping
          </h3>

          <div className="mt-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <SnapToggle
                label="Grid Snap"
                enabled={gridSnap.enabled}
                ariaLabel="Toggle Grid Snap"
                onToggle={() => setGridSnap({ enabled: !gridSnap.enabled })}
              />
              <select
                aria-label="Grid snap step"
                value={gridSnap.step}
                onChange={(e) =>
                  setGridSnap({ step: Number(e.target.value) })
                }
                className="cursor-pointer rounded bg-[#20242B] px-2 py-1 font-mono text-xs text-[#E6E8EC] ring-1 ring-[#2E3440] focus:ring-[#E08E45] focus:outline-none"
              >
                {GRID_SNAP_STEPS.map((opt) => (
                  <option key={opt.label} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center justify-between gap-2">
              <SnapToggle
                label="Angle Snap"
                enabled={angleSnap.enabled}
                ariaLabel="Toggle Angle Snap"
                onToggle={() => setAngleSnap({ enabled: !angleSnap.enabled })}
              />
              <select
                aria-label="Angle snap step"
                value={angleSnap.stepDeg}
                onChange={(e) =>
                  setAngleSnap({ stepDeg: Number(e.target.value) })
                }
                className="cursor-pointer rounded bg-[#20242B] px-2 py-1 font-mono text-xs text-[#E6E8EC] ring-1 ring-[#2E3440] focus:ring-[#E08E45] focus:outline-none"
              >
                {ANGLE_SNAP_STEPS.map((opt) => (
                  <option key={opt.label} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Actions Section */}
        {selectedInstance && (
          <div className="px-4 py-3.5">
            <h3 className="text-xs font-semibold tracking-wide text-[#E6E8EC]">
              Actions
            </h3>
            <div className="mt-2.5 flex flex-col gap-2">
              <button
                type="button"
                onClick={dropSelectedToFloor}
                className="w-full cursor-pointer rounded-md bg-[#262B34] px-3 py-1.5 text-xs font-medium text-[#E6E8EC] ring-1 ring-[#2E3440] transition-colors hover:bg-[#2F3642] hover:ring-[#E08E45]"
              >
                Drop to Floor (Y=0)
              </button>
              <button
                type="button"
                onClick={() => duplicateSelectedInstance()}
                className="w-full cursor-pointer rounded-md bg-[#262B34] px-3 py-1.5 text-xs font-medium text-[#E6E8EC] ring-1 ring-[#2E3440] transition-colors hover:bg-[#2F3642]"
              >
                Duplicate (Ctrl+D)
              </button>
              <button
                type="button"
                onClick={deleteSelectedInstance}
                className="w-full cursor-pointer rounded-md bg-[#262B34] px-3 py-1.5 text-xs font-medium text-[#E6E8EC] ring-1 ring-[#2E3440] transition-colors hover:bg-rose-500/20 hover:text-rose-300 hover:ring-rose-500/50"
              >
                Delete Instance
              </button>
            </div>
          </div>
        )}
      </aside>

      {/* Floating Right-Click Face/Edge Picking Menu (offset from cursor so 3D normal arrow stays clear) */}
      {pickMenu &&
        (() => {
          const OFFSET_X = 28;
          const OFFSET_Y = 18;
          const MENU_WIDTH = 284;
          const estimatedHeight = Math.min(
            340,
            46 + pickMenu.candidates.length * 46,
          );
          const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
          const vh = typeof window !== 'undefined' ? window.innerHeight : 800;

          let left = pickMenu.clientX + OFFSET_X;
          if (left + MENU_WIDTH > vw - 8) {
            left = pickMenu.clientX - MENU_WIDTH - OFFSET_X;
          }
          left = Math.max(8, Math.min(left, vw - MENU_WIDTH - 8));

          let top = pickMenu.clientY + OFFSET_Y;
          if (top + estimatedHeight > vh - 8) {
            top = pickMenu.clientY - estimatedHeight - OFFSET_Y;
          }
          top = Math.max(8, Math.min(top, vh - estimatedHeight - 8));

          return (
            <div
              ref={pickMenuRef}
              role="menu"
              aria-label={pickMenu.shiftKey ? 'Pick Edge' : 'Pick Face'}
              data-testid="assembly-pick-menu"
              data-mode={pickMenu.shiftKey ? 'edge' : 'face'}
              style={{
                left: `${Math.round(left)}px`,
                top: `${Math.round(top)}px`,
                width: `${MENU_WIDTH}px`,
              }}
              onPointerDown={(e) => {
                if (e.button === 2) {
                  e.stopPropagation();
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                closePickMenu();
              }}
              className="fixed z-50 flex max-h-[340px] flex-col overflow-hidden rounded-xl border border-[#3B4454] bg-[#1C2028]/96 text-[#E6E8EC] shadow-2xl backdrop-blur-md"
            >
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#2E3440] bg-[#20242B]/95 px-3 py-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-semibold tracking-tight text-[#E6E8EC]">
                    {pickMenu.shiftKey ? 'Pick Edge (Shift)' : 'Pick Face'}
                  </span>
                  <span className="rounded bg-[#181B20] px-1.5 py-0.25 font-mono text-[10px] text-[#9AA2B1] ring-1 ring-[#2E3440]">
                    {pickMenu.candidates.length}
                  </span>
                </div>
                <span className="text-[10px] text-[#7B8494]">
                  Right-click to dismiss
                </span>
              </div>

              <div
                onMouseLeave={() => sceneRef.current?.setPickMenuPreview(null)}
                className="min-h-0 flex-1 divide-y divide-[#2E3440]/60 overflow-y-auto py-1"
              >
                {pickMenu.candidates.map((c) => {
                  const itemKey =
                    c.kind === 'face'
                      ? `face:${c.instanceId}:${c.faceId}`
                      : `edge:${c.instanceId}:${c.edgeId}`;
                  return (
                    <button
                      key={itemKey}
                      type="button"
                      role="menuitem"
                      data-testid="assembly-pick-menu-item"
                      data-kind={c.kind}
                      data-instance-id={c.instanceId}
                      data-face-id={c.kind === 'face' ? c.faceId : undefined}
                      data-edge-id={c.kind === 'edge' ? c.edgeId : undefined}
                      data-facing={c.kind === 'face' ? c.facing : undefined}
                      data-occluded={c.occluded ? 'true' : 'false'}
                      onMouseEnter={() =>
                        sceneRef.current?.setPickMenuPreview(c)
                      }
                      onFocus={() => sceneRef.current?.setPickMenuPreview(c)}
                      onClick={() => handlePickMenuSelect(c)}
                      className="flex w-full cursor-pointer flex-col gap-0.5 px-3 py-1.5 text-left transition-colors hover:bg-[#38BDF8]/15 focus:bg-[#38BDF8]/15 focus:outline-none"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium text-[#E6E8EC]">
                          {c.partLabel}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          {c.kind === 'face' && (
                            <span
                              className={`rounded px-1 py-0.25 text-[9.5px] font-semibold ${
                                c.facing === 'front'
                                  ? 'bg-sky-500/15 text-sky-300'
                                  : 'bg-amber-500/15 text-amber-300'
                              }`}
                            >
                              {c.facing === 'front' ? 'Front' : 'Back'}
                            </span>
                          )}
                          {c.occluded && (
                            <span className="rounded bg-[#262B34] px-1 py-0.25 text-[9.5px] font-medium text-[#9AA2B1] ring-1 ring-[#3B4454]">
                              Behind
                            </span>
                          )}
                          {c.screenDistancePx > 0 && (
                            <span className="rounded bg-[#262B34] px-1 py-0.25 text-[9.5px] font-medium text-[#9AA2B1]">
                              Near
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="truncate font-mono text-[10.5px] text-[#9AA2B1]">
                        {c.kind === 'face' ? c.faceLabel : c.edgeLabel}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })()}

      <AssemblyHelpModal open={helpOpen} onClose={closeHelp} />
    </section>
  );
}
