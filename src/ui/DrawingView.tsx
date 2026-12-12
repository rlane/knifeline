import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  analyzeExportTarget,
  extractPlanarRegions,
  findPlanarRegionAtPoint,
  hitTestDrawingExportTarget,
  type DrawingExportAnalysis,
  type DrawingExportError,
  type DrawingExportOptions,
  type DrawingExportSuccess,
  type ExportHitTarget,
  type PlanarRegion,
} from '../drawing/exportToCutDsl';
import {
  buildEntityMaps,
  computeDrawingBounds,
  evaluateConstraintValue,
  getConstraintAnchor,
  getConstraintReferencedEntityIds,
  getRegionEdgeKey,
  isMeasurableConstraintKind,
  projectPointOntoLine,
  resolvePointAndLine,
  resolveSegmentAngleRays,
  validateDrawingVariableName,
  type DrawingEntityMaps,
} from '../drawing/geometry';
import {
  formatDecimalInches,
  formatInches,
  formatLengthWithDecimal,
  isExactFractionInch,
  tryParseAngle,
  tryParseLength,
} from '../dsl/units';
import { useProjectStore } from '../store/projectStore';
import type {
  DrawingConstraint,
  DrawingConstraintKind,
  DrawingDocument,
  DrawingPoint,
  DrawingTool,
} from '../types';
import {
  DrawingExportErrorDialog,
  DrawingExportModal,
} from './DrawingExportModal';
import { DrawingHelpModal } from './DrawingHelpModal';

export interface DrawingTestHelper {
  worldToScreen: (wx: number, wy: number) => { x: number; y: number };
  getState: () => {
    points: DrawingDocument['points'];
    lines: DrawingDocument['lines'];
    circles: DrawingDocument['circles'];
    texts: DrawingDocument['texts'];
    constraints: DrawingDocument['constraints'];
    regionDepths: NonNullable<DrawingDocument['regionDepths']>;
    status: 'solved' | 'conflicted';
    conflictedIds: string[];
    selectedIds: string[];
    hoveredConstraintId: string | null;
    tool: DrawingTool;
    constraintSubmode: boolean;
    view: ViewTransform;
  };
}

declare global {
  interface Window {
    __knifelineDrawingTest?: DrawingTestHelper;
  }
}

interface ViewTransform {
  panX: number;
  panY: number;
  pxPerInch: number;
}

const DEFAULT_VIEW: ViewTransform = {
  panX: 0,
  panY: 0,
  pxPerInch: 20,
};

const MIN_PX_PER_INCH = 1.5;
const MAX_PX_PER_INCH = 400;
const POINT_SNAP_RADIUS_PX = 12;
const LINE_SNAP_RADIUS_PX = 9;
const POINT_HIT_RADIUS_PX = 9;
const LINE_HIT_RADIUS_PX = 8;
const CIRCLE_HIT_RADIUS_PX = 8;

const GRID_SNAP_STEPS: ReadonlyArray<{ label: string; value: number }> = [
  { label: '1/16"', value: 0.0625 },
  { label: '1/8"', value: 0.125 },
  { label: '1/4"', value: 0.25 },
  { label: '1/2"', value: 0.5 },
  { label: '1"', value: 1 },
];

const GRID_CANDIDATE_STEPS = [
  0.0625, 0.125, 0.25, 0.5, 1, 2, 4, 6, 12, 24, 48, 96,
];

interface ConstraintMeta {
  kind: DrawingConstraintKind;
  label: string;
  shortLabel: string;
  shortcut: string;
  glyph: string;
  hint: string;
}

function ConstraintGlyphSvg({
  kind,
  size = 11,
  color = 'currentColor',
  x,
  y,
}: {
  kind: DrawingConstraintKind;
  size?: number;
  color?: string;
  x?: number;
  y?: number;
}) {
  const svgProps = {
    x,
    y,
    width: size,
    height: size,
    viewBox: '0 0 12 12',
    fill: 'none',
    'aria-hidden': true as const,
    pointerEvents: 'none' as const,
  };

  switch (kind) {
    case 'length':
      return (
        <svg {...svgProps}>
          <path d="M2 6H10M2 4V8M10 4V8" stroke={color} strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      );
    case 'distance':
      return (
        <svg {...svgProps}>
          <path d="M2 6H10M4 4L2 6L4 8M8 4L10 6L8 8" stroke={color} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'angle':
      return (
        <svg {...svgProps}>
          <path d="M10 9.5H2.5L8.5 2.5" stroke={color} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M6.2 9.5A3.8 3.8 0 0 0 5.1 6.6" stroke={color} strokeWidth="1.1" strokeLinecap="round" />
        </svg>
      );
    case 'parallel':
      return (
        <svg {...svgProps}>
          <path d="M3.3 9.5L5.7 2.5M6.3 9.5L8.7 2.5" stroke={color} strokeWidth="1.45" strokeLinecap="round" />
        </svg>
      );
    case 'perpendicular':
      return (
        <svg {...svgProps}>
          <path d="M2 9.5H10M6 9.5V2.5" stroke={color} strokeWidth="1.45" strokeLinecap="round" />
        </svg>
      );
    case 'collinear':
      return (
        <svg {...svgProps}>
          <path d="M1.4 6H4.8M7.2 6H10.6" stroke={color} strokeWidth="1.55" strokeLinecap="round" />
        </svg>
      );
    case 'horizontal':
      return (
        <svg {...svgProps}>
          <path d="M2 6H10" stroke={color} strokeWidth="1.65" strokeLinecap="round" />
        </svg>
      );
    case 'vertical':
      return (
        <svg {...svgProps}>
          <path d="M6 2V10" stroke={color} strokeWidth="1.65" strokeLinecap="round" />
        </svg>
      );
    case 'coincident':
      return (
        <svg {...svgProps}>
          <circle cx="6" cy="6" r="3.9" stroke={color} strokeWidth="1.25" />
          <circle cx="6" cy="6" r="1.6" fill={color} />
        </svg>
      );
    case 'equal':
      return (
        <svg {...svgProps}>
          <path d="M2.5 4.4H9.5M2.5 7.6H9.5" stroke={color} strokeWidth="1.45" strokeLinecap="round" />
        </svg>
      );
    case 'point-on-line':
      return (
        <svg {...svgProps}>
          <path d="M2 9.5L10 2.5" stroke={color} strokeWidth="1.35" strokeLinecap="round" />
          <circle cx="6" cy="6" r="1.9" fill={color} />
        </svg>
      );
    case 'midpoint':
      return (
        <svg {...svgProps}>
          <path d="M1.6 6H10.4M1.8 4.2V7.8M10.2 4.2V7.8" stroke={color} strokeWidth="1.25" strokeLinecap="round" />
          <circle cx="6" cy="6" r="1.9" fill={color} />
        </svg>
      );
    case 'point-on-circle':
      return (
        <svg {...svgProps}>
          <circle cx="6" cy="6" r="3.8" stroke={color} strokeWidth="1.25" />
          <circle cx="8.7" cy="3.3" r="1.8" fill={color} />
        </svg>
      );
    case 'radius':
      return (
        <svg {...svgProps}>
          <circle cx="6" cy="6" r="4" stroke={color} strokeWidth="1.15" />
          <path d="M6 6L8.8 3.2" stroke={color} strokeWidth="1.35" strokeLinecap="round" />
        </svg>
      );
    case 'diameter':
      return (
        <svg {...svgProps}>
          <circle cx="6" cy="6" r="3.8" stroke={color} strokeWidth="1.15" />
          <path d="M2.5 9.5L9.5 2.5" stroke={color} strokeWidth="1.35" strokeLinecap="round" />
        </svg>
      );
    case 'fix':
      return (
        <svg {...svgProps}>
          <circle cx="6" cy="3.1" r="1.35" stroke={color} strokeWidth="1.2" />
          <path d="M6 4.5V9.8M3.6 6.3H8.4M2.9 8.3C3.6 9.5 4.7 10.1 6 10.1C7.3 10.1 8.4 9.5 9.1 8.3" stroke={color} strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
  }
}

const CONSTRAINT_DOCK_META_LIST: ReadonlyArray<ConstraintMeta> = [
  {
    kind: 'parallel',
    label: 'Parallel',
    shortLabel: 'Parallel',
    shortcut: 'P',
    glyph: '//',
    hint: 'Click 2 lines to make them parallel',
  },
  {
    kind: 'perpendicular',
    label: 'Perpendicular',
    shortLabel: 'Perp',
    shortcut: 'T',
    glyph: '⊥',
    hint: 'Click 2 lines to make them perpendicular',
  },
  {
    kind: 'horizontal',
    label: 'Horizontal',
    shortLabel: 'Horiz',
    shortcut: 'H',
    glyph: '—',
    hint: 'Click a line or 2 points to align horizontally',
  },
  {
    kind: 'vertical',
    label: 'Vertical',
    shortLabel: 'Vert',
    shortcut: 'V',
    glyph: '|',
    hint: 'Click a line or 2 points to align vertically',
  },
  {
    kind: 'collinear',
    label: 'Collinear',
    shortLabel: 'Collinear',
    shortcut: 'I',
    glyph: '— —',
    hint: 'Click 2 lines to make them collinear',
  },
  {
    kind: 'coincident',
    label: 'Coincident',
    shortLabel: 'Coincident',
    shortcut: 'C',
    glyph: '◎',
    hint: 'Click 2 points, a point and a line, or a point and a circle',
  },
  {
    kind: 'midpoint',
    label: 'Midpoint',
    shortLabel: 'Midpoint',
    shortcut: 'O',
    glyph: '⊢•⊣',
    hint: 'Click a point and a line to lock the point at the midpoint',
  },
  {
    kind: 'equal',
    label: 'Equal',
    shortLabel: 'Equal',
    shortcut: 'E',
    glyph: '=',
    hint: 'Click 2 lines or 2 circles to make them equal',
  },
  {
    kind: 'fix',
    label: 'Fix',
    shortLabel: 'Fix',
    shortcut: 'F',
    glyph: '⚓',
    hint: 'Click a point to lock its position',
  },
];

const CONSTRAINT_EXTRA_META_LIST: ReadonlyArray<ConstraintMeta> = [
  {
    kind: 'length',
    label: 'Length',
    shortLabel: 'Length',
    shortcut: '',
    glyph: 'L',
    hint: 'Click a line or 2 points to set length',
  },
  {
    kind: 'distance',
    label: 'Distance',
    shortLabel: 'Distance',
    shortcut: '',
    glyph: 'D',
    hint: 'Click 2 points, a point and a line, or 2 lines',
  },
  {
    kind: 'angle',
    label: 'Angle',
    shortLabel: 'Angle',
    shortcut: '',
    glyph: 'A',
    hint: 'Click 2 lines to constrain the angle between them',
  },
  {
    kind: 'radius',
    label: 'Radius',
    shortLabel: 'Radius',
    shortcut: '',
    glyph: 'R',
    hint: 'Click a circle to set its radius',
  },
  {
    kind: 'diameter',
    label: 'Diameter',
    shortLabel: 'Diam',
    shortcut: '',
    glyph: 'Ø',
    hint: 'Click a circle to set its diameter',
  },
  {
    kind: 'point-on-line',
    label: 'Point on Line',
    shortLabel: 'On Line',
    shortcut: '',
    glyph: '•/',
    hint: 'Click a point and a line',
  },
  {
    kind: 'point-on-circle',
    label: 'Point on Circle',
    shortLabel: 'On Circ',
    shortcut: '',
    glyph: '•○',
    hint: 'Click a point and a circle',
  },
];

const CONSTRAINT_META_MAP = new Map<DrawingConstraintKind, ConstraintMeta>(
  [...CONSTRAINT_DOCK_META_LIST, ...CONSTRAINT_EXTRA_META_LIST].map((m) => [
    m.kind,
    m,
  ]),
);

const CONSTRAINT_SHORTCUT_MAP = new Map<string, DrawingConstraintKind>(
  CONSTRAINT_DOCK_META_LIST.map((m) => [m.shortcut.toLowerCase(), m.kind]),
);

const DRAW_TOOL_BUTTONS: ReadonlyArray<{
  id: 'select' | 'point' | 'line' | 'circle' | 'rectangle' | 'text';
  label: string;
  shortcut: string;
}> = [
  { id: 'select', label: 'Select', shortcut: 'V' },
  { id: 'point', label: 'Point', shortcut: 'P' },
  { id: 'line', label: 'Line', shortcut: 'S' },
  { id: 'circle', label: 'Circle', shortcut: 'C' },
  { id: 'rectangle', label: 'Rect', shortcut: 'R' },
  { id: 'text', label: 'Text', shortcut: 'T' },
];

type EntityType = 'point' | 'line' | 'circle' | 'text';

function isConstraintTool(tool: DrawingTool): tool is DrawingConstraintKind {
  return CONSTRAINT_META_MAP.has(tool as DrawingConstraintKind);
}

function isSmartDimTool(tool: DrawingTool): tool is 'dimension' | 'measure' {
  return tool === 'dimension' || tool === 'measure';
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(
    target.closest('[contenteditable="true"], .cm-editor, .cm-content'),
  );
}

function hasOpenModal(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(
    document.querySelector(
      '[aria-modal="true"], [role="dialog"], [role="alertdialog"]',
    ),
  );
}

function getExportTargetKey(target: ExportHitTarget): string {
  if (target.kind === 'circle') {
    return `circle:${target.circleId}:${target.radius.toFixed(4)}`;
  }
  const r = target.region;
  return `poly:${r.polygon.length}:${r.area.toFixed(4)}:${r.centroid.x.toFixed(4)}:${r.centroid.y.toFixed(4)}:${r.hasHole ? 1 : 0}`;
}

function parseDrawingAngle(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const strict = tryParseAngle(trimmed);
  if (strict.ok && Number.isFinite(strict.value) && strict.value >= 0) {
    return strict.value;
  }
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(?:°|deg)?$/i.exec(trimmed);
  if (!match) return null;
  const val = Number(match[1]);
  if (!Number.isFinite(val) || val < 0 || val > 180) return null;
  return val;
}

function parseConstraintValueInput(
  kind: DrawingConstraintKind,
  raw: string,
): number | null {
  if (kind === 'angle') {
    return parseDrawingAngle(raw);
  }
  const parsed = tryParseLength(raw);
  if (!parsed.ok || !Number.isFinite(parsed.value)) return null;
  if ((kind === 'radius' || kind === 'diameter') && parsed.value <= 0) {
    return null;
  }
  if ((kind === 'length' || kind === 'distance') && parsed.value < 0) {
    return null;
  }
  return parsed.value;
}

function formatDrawingAngle(deg: number): string {
  if (!Number.isFinite(deg)) return '0.0°';
  const cleaned = Math.abs(deg) < 1e-6 ? 0 : deg;
  if (Math.abs(cleaned - Math.round(cleaned * 10) / 10) < 0.005) {
    return `${cleaned.toFixed(1)}°`;
  }
  return `${cleaned.toFixed(2)}°`;
}

function formatConstraintDisplay(
  kind: DrawingConstraintKind,
  val: number,
): {
  primary: string;
  decimalSecondary: string | null;
  exactTooltip: string;
} {
  if (kind === 'angle') {
    const primary = formatDrawingAngle(val);
    return {
      primary,
      decimalSecondary: null,
      exactTooltip: `${val.toFixed(3)}°`,
    };
  }
  const { fraction, decimal, showDecimal } = formatLengthWithDecimal(val, 16, 3);
  const prefix = kind === 'radius' ? 'R ' : kind === 'diameter' ? 'Ø ' : '';
  return {
    primary: `${prefix}${fraction}`,
    decimalSecondary: showDecimal ? `(${decimal})` : null,
    exactTooltip: `${prefix}${fraction} (${decimal})`,
  };
}

function formatAxisTick(val: number): string {
  if (Math.abs(val) < 1e-6) return '0"';
  if (Math.abs(val) >= 12 && Math.abs(val % 12) < 1e-6) {
    return `${Math.round(val / 12)}'`;
  }
  return formatInches(val, 16);
}

function computeAdaptiveGrid(pxPerInch: number): {
  minorStep: number;
  majorStep: number;
} {
  let minorStep = GRID_CANDIDATE_STEPS[GRID_CANDIDATE_STEPS.length - 1];
  for (const step of GRID_CANDIDATE_STEPS) {
    if (step * pxPerInch >= 20) {
      minorStep = step;
      break;
    }
  }
  let majorStep = minorStep * 4;
  if (minorStep < 1) {
    majorStep = 1;
  } else if (minorStep < 12) {
    majorStep = 12 * pxPerInch >= 56 ? 12 : minorStep * 4;
  } else {
    majorStep = minorStep * 4;
  }
  return { minorStep, majorStep };
}

function pointToSegmentDistPx(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function getEntityType(maps: DrawingEntityMaps, id: string): EntityType | null {
  if (maps.points.has(id)) return 'point';
  if (maps.lines.has(id)) return 'line';
  if (maps.circles.has(id)) return 'circle';
  if (maps.texts.has(id)) return 'text';
  return null;
}

interface MatchedConstraintSpec {
  kind: DrawingConstraintKind;
  entityIds: string[];
  driven?: boolean;
}

function areLinesParallel(
  l1Id: string,
  l2Id: string,
  maps: DrawingEntityMaps,
): boolean {
  const l1 = maps.lines.get(l1Id);
  const l2 = maps.lines.get(l2Id);
  if (!l1 || !l2) return false;
  const a1 = maps.points.get(l1.p1Id);
  const b1 = maps.points.get(l1.p2Id);
  const a2 = maps.points.get(l2.p1Id);
  const b2 = maps.points.get(l2.p2Id);
  if (!a1 || !b1 || !a2 || !b2) return false;
  const d1x = b1.x - a1.x;
  const d1y = b1.y - a1.y;
  const d2x = b2.x - a2.x;
  const d2y = b2.y - a2.y;
  const len1 = Math.hypot(d1x, d1y);
  const len2 = Math.hypot(d2x, d2y);
  if (len1 <= 1e-12 || len2 <= 1e-12) return false;
  const dot = (d1x * d2x + d1y * d2y) / (len1 * len2);
  const cross = (d1x * d2y - d1y * d2x) / (len1 * len2);
  const deg = (Math.atan2(Math.abs(cross), dot) * 180) / Math.PI;
  return deg < 0.1 || deg > 179.9;
}

function resolveSmartDimSpec(
  tool: 'dimension' | 'measure',
  pendingPicks: string[],
  maps: DrawingEntityMaps,
  circleMode: 'diameter' | 'radius',
  twoLineMode: 'angle' | 'distance' | null,
): MatchedConstraintSpec | null {
  const driven = tool === 'measure' ? true : undefined;
  if (pendingPicks.length === 1) {
    const id = pendingPicks[0];
    if (maps.lines.has(id)) {
      return { kind: 'length', entityIds: [id], ...(driven ? { driven } : {}) };
    }
    if (maps.circles.has(id)) {
      return {
        kind: circleMode,
        entityIds: [id],
        ...(driven ? { driven } : {}),
      };
    }
    return null;
  }
  if (pendingPicks.length === 2) {
    const [id1, id2] = pendingPicks;
    const t1 = getEntityType(maps, id1);
    const t2 = getEntityType(maps, id2);
    if (t1 === 'point' && t2 === 'point') {
      return {
        kind: 'distance',
        entityIds: [id1, id2],
        ...(driven ? { driven } : {}),
      };
    }
    if ((t1 === 'point' && t2 === 'line') || (t1 === 'line' && t2 === 'point')) {
      const ptId = t1 === 'point' ? id1 : id2;
      const lnId = t1 === 'line' ? id1 : id2;
      return {
        kind: 'distance',
        entityIds: [ptId, lnId],
        ...(driven ? { driven } : {}),
      };
    }
    if (t1 === 'line' && t2 === 'line') {
      const autoKind = areLinesParallel(id1, id2, maps) ? 'distance' : 'angle';
      const kind = twoLineMode ?? autoKind;
      return { kind, entityIds: [id1, id2], ...(driven ? { driven } : {}) };
    }
  }
  return null;
}

function computeConstraintBaseScreenPos(
  spec: Pick<DrawingConstraint, 'kind' | 'entityIds' | 'driven'>,
  maps: DrawingEntityMaps,
  worldToScreen: (wx: number, wy: number) => { x: number; y: number },
  pxPerInch: number,
): { x: number; y: number } | null {
  const isDriven = Boolean(spec.driven);
  // 1. Length / 2-point Distance
  if (
    spec.kind === 'length' ||
    (spec.kind === 'distance' &&
      spec.entityIds.length >= 2 &&
      maps.points.has(spec.entityIds[0]) &&
      maps.points.has(spec.entityIds[1]))
  ) {
    let p1: DrawingPoint | undefined;
    let p2: DrawingPoint | undefined;
    if (spec.kind === 'length' && spec.entityIds.length === 1) {
      const l = maps.lines.get(spec.entityIds[0]);
      if (l) {
        p1 = maps.points.get(l.p1Id);
        p2 = maps.points.get(l.p2Id);
      }
    } else {
      p1 = maps.points.get(spec.entityIds[0]);
      p2 = maps.points.get(spec.entityIds[1]);
    }
    if (!p1 || !p2) return null;
    const s1 = worldToScreen(p1.x, p1.y);
    const s2 = worldToScreen(p2.x, p2.y);
    const dx = s2.x - s1.x;
    const dy = s2.y - s1.y;
    const segLen = Math.hypot(dx, dy);
    let nx = 0;
    let ny = -1;
    if (segLen > 1) {
      nx = -dy / segLen;
      ny = dx / segLen;
      if (Math.abs(ny) >= Math.abs(nx)) {
        if (ny > 0) {
          nx = -nx;
          ny = -ny;
        }
      } else if (nx < 0) {
        nx = -nx;
        ny = -ny;
      }
    }
    const baseOffset = isDriven ? 42 : 26;
    return {
      x: (s1.x + s2.x) * 0.5 + nx * baseOffset,
      y: (s1.y + s2.y) * 0.5 + ny * baseOffset,
    };
  }

  // 2. Point-to-line & Line-to-line Distance
  if (spec.kind === 'distance') {
    const ptLine = resolvePointAndLine(maps, spec.entityIds);
    if (ptLine) {
      const projW = projectPointOntoLine(ptLine.point, ptLine.p1, ptLine.p2);
      const s1 = worldToScreen(ptLine.point.x, ptLine.point.y);
      const s2 = worldToScreen(projW.x, projW.y);
      return { x: (s1.x + s2.x) * 0.5, y: (s1.y + s2.y) * 0.5 };
    }
    if (spec.entityIds.length >= 2) {
      const l1 = maps.lines.get(spec.entityIds[0]);
      const l2 = maps.lines.get(spec.entityIds[1]);
      if (l1 && l2) {
        const a1 = maps.points.get(l1.p1Id);
        const b1 = maps.points.get(l1.p2Id);
        const a2 = maps.points.get(l2.p1Id);
        const b2 = maps.points.get(l2.p2Id);
        if (a1 && b1 && a2 && b2) {
          const mid2 = { x: (a2.x + b2.x) * 0.5, y: (a2.y + b2.y) * 0.5 };
          const dx = b1.x - a1.x;
          const dy = b1.y - a1.y;
          const lenSq = dx * dx + dy * dy;
          const t =
            lenSq > 1e-12
              ? ((mid2.x - a1.x) * dx + (mid2.y - a1.y) * dy) / lenSq
              : 0;
          const projW = { x: a1.x + t * dx, y: a1.y + t * dy };
          const s1 = worldToScreen(mid2.x, mid2.y);
          const s2 = worldToScreen(projW.x, projW.y);
          return { x: (s1.x + s2.x) * 0.5, y: (s1.y + s2.y) * 0.5 };
        }
      }
    }
    return null;
  }

  // 3. Angle
  if (spec.kind === 'angle' && spec.entityIds.length >= 2) {
    const l1 = maps.lines.get(spec.entityIds[0]);
    const l2 = maps.lines.get(spec.entityIds[1]);
    if (l1 && l2) {
      const a1 = maps.points.get(l1.p1Id);
      const b1 = maps.points.get(l1.p2Id);
      const a2 = maps.points.get(l2.p1Id);
      const b2 = maps.points.get(l2.p2Id);
      if (a1 && b1 && a2 && b2) {
        const rays = resolveSegmentAngleRays(a1, b1, a2, b2);
        if (rays) {
          const vs = worldToScreen(rays.vertex.x, rays.vertex.y);
          const ang1 = Math.atan2(-rays.u1.y, rays.u1.x);
          const ang2 = Math.atan2(-rays.u2.y, rays.u2.x);
          let diff = ang2 - ang1;
          while (diff > Math.PI) diff -= 2 * Math.PI;
          while (diff < -Math.PI) diff += 2 * Math.PI;
          const bisector = ang1 + diff * 0.5;
          const baseArcR = 32;
          return {
            x: vs.x + Math.cos(bisector) * (baseArcR + 20),
            y: vs.y + Math.sin(bisector) * (baseArcR + 20),
          };
        }
      }
    }
    return null;
  }

  // 4. Radius / Diameter
  if (spec.kind === 'radius' || spec.kind === 'diameter') {
    const circle = maps.circles.get(spec.entityIds[0]);
    const center = circle ? maps.points.get(circle.centerId) : undefined;
    if (circle && center) {
      const cs = worldToScreen(center.x, center.y);
      const rPx = circle.radius * pxPerInch;
      const ang = -Math.PI / 4;
      const rimX = cs.x + Math.cos(ang) * rPx;
      const rimY = cs.y + Math.sin(ang) * rPx;
      return {
        x: rimX + Math.cos(ang) * 20,
        y: rimY + Math.sin(ang) * 20,
      };
    }
    return null;
  }

  return null;
}

function computeSmartDimLabelOffset(
  spec: Pick<DrawingConstraint, 'kind' | 'entityIds' | 'driven'>,
  cursorWorld: { x: number; y: number },
  maps: DrawingEntityMaps,
  worldToScreen: (wx: number, wy: number) => { x: number; y: number },
  pxPerInch: number,
): { dx: number; dy: number } | undefined {
  if (pxPerInch <= 1e-6) return undefined;
  const base = computeConstraintBaseScreenPos(
    spec,
    maps,
    worldToScreen,
    pxPerInch,
  );
  if (!base) return undefined;
  const cs = worldToScreen(cursorWorld.x, cursorWorld.y);
  const dx = (cs.x - base.x) / pxPerInch;
  const dy = -(cs.y - base.y) / pxPerInch;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return undefined;
  return { dx, dy };
}

function tryMatchConstraintSpec(
  tool: DrawingConstraintKind,
  rawIds: string[],
  maps: DrawingEntityMaps,
): MatchedConstraintSpec | null {
  const uniqueIds = Array.from(new Set(rawIds));
  const points: string[] = [];
  const lines: string[] = [];
  const circles: string[] = [];
  for (const id of uniqueIds) {
    if (maps.points.has(id)) points.push(id);
    else if (maps.lines.has(id)) lines.push(id);
    else if (maps.circles.has(id)) circles.push(id);
  }

  switch (tool) {

    case 'length':
      if (lines.length === 1 && points.length === 0) {
        return { kind: 'length', entityIds: [lines[0]] };
      }
      if (points.length === 2 && lines.length === 0) {
        return { kind: 'length', entityIds: [points[0], points[1]] };
      }
      return null;

    case 'distance':
      if (points.length === 2 && lines.length === 0) {
        return { kind: 'distance', entityIds: [points[0], points[1]] };
      }
      if (points.length === 1 && lines.length === 1) {
        return { kind: 'distance', entityIds: [points[0], lines[0]] };
      }
      if (lines.length === 2 && points.length === 0) {
        return { kind: 'distance', entityIds: [lines[0], lines[1]] };
      }
      return null;

    case 'angle':
      if (lines.length === 2) {
        return { kind: 'angle', entityIds: [lines[0], lines[1]] };
      }
      return null;

    case 'parallel':
      if (lines.length === 2) {
        return { kind: 'parallel', entityIds: [lines[0], lines[1]] };
      }
      return null;

    case 'perpendicular':
      if (lines.length === 2) {
        return { kind: 'perpendicular', entityIds: [lines[0], lines[1]] };
      }
      return null;

    case 'collinear':
      if (lines.length === 2) {
        return { kind: 'collinear', entityIds: [lines[0], lines[1]] };
      }
      return null;

    case 'horizontal':
      if (lines.length === 1 && points.length === 0) {
        return { kind: 'horizontal', entityIds: [lines[0]] };
      }
      if (points.length === 2 && lines.length === 0) {
        return { kind: 'horizontal', entityIds: [points[0], points[1]] };
      }
      return null;

    case 'vertical':
      if (lines.length === 1 && points.length === 0) {
        return { kind: 'vertical', entityIds: [lines[0]] };
      }
      if (points.length === 2 && lines.length === 0) {
        return { kind: 'vertical', entityIds: [points[0], points[1]] };
      }
      return null;

    case 'coincident':
      if (points.length === 2 && lines.length === 0 && circles.length === 0) {
        return { kind: 'coincident', entityIds: [points[0], points[1]] };
      }
      if (points.length === 1 && lines.length === 1 && circles.length === 0) {
        return { kind: 'point-on-line', entityIds: [points[0], lines[0]] };
      }
      if (points.length === 1 && circles.length === 1 && lines.length === 0) {
        return { kind: 'point-on-circle', entityIds: [points[0], circles[0]] };
      }
      return null;

    case 'equal':
      if (lines.length === 2) {
        return { kind: 'equal', entityIds: [lines[0], lines[1]] };
      }
      if (circles.length === 2) {
        return { kind: 'equal', entityIds: [circles[0], circles[1]] };
      }
      return null;

    case 'point-on-line':
      if (points.length === 1 && lines.length === 1) {
        return { kind: 'point-on-line', entityIds: [points[0], lines[0]] };
      }
      return null;

    case 'midpoint':
      if (points.length === 1 && lines.length === 1) {
        return { kind: 'midpoint', entityIds: [points[0], lines[0]] };
      }
      return null;

    case 'point-on-circle':
      if (points.length === 1 && circles.length === 1) {
        return { kind: 'point-on-circle', entityIds: [points[0], circles[0]] };
      }
      return null;

    case 'radius':
      if (circles.length === 1) {
        return { kind: 'radius', entityIds: [circles[0]] };
      }
      return null;

    case 'diameter':
      if (circles.length === 1) {
        return { kind: 'diameter', entityIds: [circles[0]] };
      }
      return null;

    case 'fix':
      if (points.length === 1) {
        return { kind: 'fix', entityIds: [points[0]] };
      }
      return null;
  }
}

function getEligibleTypesForTool(
  tool: DrawingTool,
  pendingPicks: string[],
  maps: DrawingEntityMaps,
): ReadonlySet<EntityType> {
  const firstType = pendingPicks[0] ? getEntityType(maps, pendingPicks[0]) : null;
  switch (tool) {
    case 'angle':
    case 'parallel':
    case 'perpendicular':
    case 'collinear':
      return new Set<EntityType>(['line']);
    case 'radius':
    case 'diameter':
      return new Set<EntityType>(['circle']);
    case 'fix':
      return new Set<EntityType>(['point']);
    case 'coincident':
      if (firstType === 'line' || firstType === 'circle') {
        return new Set<EntityType>(['point']);
      }
      return new Set<EntityType>(['point', 'line', 'circle']);
    case 'equal':
      if (firstType === 'line') return new Set<EntityType>(['line']);
      if (firstType === 'circle') return new Set<EntityType>(['circle']);
      return new Set<EntityType>(['line', 'circle']);
    case 'point-on-line':
    case 'midpoint':
      if (firstType === 'point') return new Set<EntityType>(['line']);
      if (firstType === 'line') return new Set<EntityType>(['point']);
      return new Set<EntityType>(['point', 'line']);
    case 'point-on-circle':
      if (firstType === 'point') return new Set<EntityType>(['circle']);
      if (firstType === 'circle') return new Set<EntityType>(['point']);
      return new Set<EntityType>(['point', 'circle']);
    case 'distance':
      return new Set<EntityType>(['point', 'line']);
    case 'length':
    case 'horizontal':
    case 'vertical':
      if (firstType === 'point') return new Set<EntityType>(['point']);
      return new Set<EntityType>(['line', 'point']);
    case 'dimension':
    case 'measure':
      if (pendingPicks.length >= 2) return new Set<EntityType>();
      if (firstType === 'circle') return new Set<EntityType>();
      if (firstType === 'point') return new Set<EntityType>(['point', 'line']);
      if (firstType === 'line') return new Set<EntityType>(['line', 'point']);
      return new Set<EntityType>(['line', 'circle', 'point']);
    default:
      return new Set<EntityType>(['point', 'text', 'line', 'circle']);
  }
}

interface TextEditState {
  mode: 'create' | 'edit';
  textId?: string;
  worldX: number;
  worldY: number;
  draft: string;
}

interface CanvasBadgeEditState {
  constraintId: string;
  kind: DrawingConstraintKind;
  screenX: number;
  screenY: number;
  draft: string;
  initialDraft: string;
  error: boolean;
}

interface ActiveDragState {
  kind: 'pan' | 'points' | 'text' | 'badge';
  pointerId: number;
  startScreenX: number;
  startScreenY: number;
  startWorldX: number;
  startWorldY: number;
  startPanX: number;
  startPanY: number;
  moved: boolean;
  snapshotPushed: boolean;
  pointStarts?: Array<{ id: string; x: number; y: number }>;
  textId?: string;
  textStartX?: number;
  textStartY?: number;
  badgeConstraintId?: string;
  badgeStartOffsetX?: number;
  badgeStartOffsetY?: number;
}

interface LineChainAnchor {
  pointId?: string;
  onLineId?: string;
  x: number;
  y: number;
}

interface CircleDraft {
  centerPointId?: string;
  centerOnLineId?: string;
  x: number;
  y: number;
}

interface RectDraft {
  onLineId?: string;
  x: number;
  y: number;
}

interface PocketPopoverState {
  edgeIds: string[];
  existingId: string | null;
  centroidWorld: { x: number; y: number };
  mode: 'partial' | 'through';
  depthDraft: string;
  varName: string;
  error: string | null;
}

export function DrawingView() {
  const drawing = useProjectStore((s) => s.drawing);
  const drawingVariables = useProjectStore((s) => s.drawingVariables);
  const editRevision = useProjectStore((s) => s.editRevision);
  const cutScript = useProjectStore((s) => s.cutScript);
  const drawingSolve = useProjectStore((s) => s.drawingSolve);
  const drawingTool = useProjectStore((s) => s.drawingTool);
  const drawingConstraintSubmode = useProjectStore(
    (s) => s.drawingConstraintSubmode,
  );
  const drawingSelectedIds = useProjectStore((s) => s.drawingSelectedIds);
  const drawingHoveredConstraintId = useProjectStore(
    (s) => s.drawingHoveredConstraintId,
  );
  const selectedDrawingConstraintId = useProjectStore(
    (s) => s.selectedDrawingConstraintId,
  );
  const pastCount = useProjectStore((s) => s.drawingPast.length);
  const futureCount = useProjectStore((s) => s.drawingFuture.length);
  const projectLoadId = useProjectStore((s) => s.projectLoadId);
  const drawingCamera = useProjectStore((s) => s.drawingCamera);
  const setDrawingCamera = useProjectStore((s) => s.setDrawingCamera);

  const setDrawingTool = useProjectStore((s) => s.setDrawingTool);
  const setDrawingConstraintSubmode = useProjectStore(
    (s) => s.setDrawingConstraintSubmode,
  );
  const setDrawingSelectedIds = useProjectStore((s) => s.setDrawingSelectedIds);
  const setDrawingHoveredConstraintId = useProjectStore(
    (s) => s.setDrawingHoveredConstraintId,
  );
  const setSelectedDrawingConstraintId = useProjectStore(
    (s) => s.setSelectedDrawingConstraintId,
  );
  const setDrawingConstraintName = useProjectStore(
    (s) => s.setDrawingConstraintName,
  );
  const setDrawingConstraintLabelOffset = useProjectStore(
    (s) => s.setDrawingConstraintLabelOffset,
  );
  const setDrawingGridSnap = useProjectStore((s) => s.setDrawingGridSnap);
  const addDrawingPoint = useProjectStore((s) => s.addDrawingPoint);
  const addDrawingLine = useProjectStore((s) => s.addDrawingLine);
  const addDrawingCircle = useProjectStore((s) => s.addDrawingCircle);
  const addDrawingRectangle = useProjectStore((s) => s.addDrawingRectangle);
  const addDrawingText = useProjectStore((s) => s.addDrawingText);
  const updateDrawingText = useProjectStore((s) => s.updateDrawingText);
  const toggleDrawingConstruction = useProjectStore(
    (s) => s.toggleDrawingConstruction,
  );
  const addDrawingConstraint = useProjectStore((s) => s.addDrawingConstraint);
  const updateDrawingConstraintValue = useProjectStore(
    (s) => s.updateDrawingConstraintValue,
  );
  const toggleDrawingConstraintDriven = useProjectStore(
    (s) => s.toggleDrawingConstraintDriven,
  );
  const deleteDrawingConstraint = useProjectStore(
    (s) => s.deleteDrawingConstraint,
  );
  const setDrawingRegionDepth = useProjectStore((s) => s.setDrawingRegionDepth);
  const removeDrawingRegionDepth = useProjectStore(
    (s) => s.removeDrawingRegionDepth,
  );
  const deleteSelectedDrawingEntities = useProjectStore(
    (s) => s.deleteSelectedDrawingEntities,
  );
  const dragDrawingPoints = useProjectStore((s) => s.dragDrawingPoints);
  const pushDrawingSnapshot = useProjectStore((s) => s.pushDrawingSnapshot);
  const undoDrawing = useProjectStore((s) => s.undoDrawing);
  const redoDrawing = useProjectStore((s) => s.redoDrawing);
  const appendCutScriptBlock = useProjectStore((s) => s.appendCutScriptBlock);

  const canvasContainerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const [viewportSize, setViewportSize] = useState({ width: 960, height: 720 });
  const [view, setView] = useState<ViewTransform>(() => {
    const saved = useProjectStore.getState().drawingCamera;
    return saved
      ? { panX: saved.panX, panY: saved.panY, pxPerInch: saved.zoom }
      : DEFAULT_VIEW;
  });
  const activeLoadIdRef = useRef<number>(projectLoadId);
  const prevDrawingCameraRef = useRef(drawingCamera);
  const [constructionDrawMode, setConstructionDrawMode] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const closeHelp = useCallback(() => setHelpOpen(false), []);

  // Export-to-Cut-Editor hover & modal states
  const [hoveredExport, setHoveredExport] = useState<{
    target: ExportHitTarget;
    analysis: DrawingExportAnalysis;
  } | null>(null);
  const [exportModalTarget, setExportModalTarget] =
    useState<ExportHitTarget | null>(null);
  const [exportOptions, setExportOptions] = useState<DrawingExportOptions>({
    thicknessFamily: '2x',
    orientation: 'flat',
  });
  const [exportErrorDialog, setExportErrorDialog] =
    useState<DrawingExportError | null>(null);

  // Pocket Depth (`U`) hover & popover states
  const [hoveredPocketRegion, setHoveredPocketRegion] =
    useState<PlanarRegion | null>(null);
  const [pocketPopover, setPocketPopover] =
    useState<PocketPopoverState | null>(null);
  const pocketInputRef = useRef<HTMLInputElement | null>(null);

  const exportModalAnalysis = useMemo<DrawingExportSuccess | null>(() => {
    if (!exportModalTarget) return null;
    const res = analyzeExportTarget(
      exportModalTarget,
      drawing,
      cutScript,
      exportOptions,
    );
    return res.ok ? res : null;
  }, [cutScript, drawing, exportModalTarget, exportOptions]);

  const closeExportModal = useCallback(() => setExportModalTarget(null), []);
  const closeExportError = useCallback(() => setExportErrorDialog(null), []);
  const handleChangeExportOptions = useCallback(
    (next: DrawingExportOptions) => {
      if (!exportModalTarget) return;
      const probe = analyzeExportTarget(
        exportModalTarget,
        drawing,
        cutScript,
        next,
      );
      if (probe.ok) {
        setExportOptions(next);
      } else {
        setStatusToast(
          probe.reasons[0] ?? 'Selected export option is not supported for this shape.',
        );
      }
    },
    [cutScript, drawing, exportModalTarget],
  );
  const handleConfirmExport = useCallback(
    (partName: string) => {
      if (!exportModalAnalysis) return;
      const plan = exportModalAnalysis.buildExportPlan(
        partName,
        cutScript,
        drawing,
      );
      setExportModalTarget(null);
      setHoveredExport(null);
      appendCutScriptBlock(plan.dsl, plan.updatedDrawing);
    },
    [appendCutScriptBlock, cutScript, drawing, exportModalAnalysis],
  );

  const [cursorWorld, setCursorWorld] = useState<{ x: number; y: number } | null>(
    null,
  );
  const [snappedPointId, setSnappedPointId] = useState<string | null>(null);
  const [snappedLine, setSnappedLine] = useState<{
    lineId: string;
    x: number;
    y: number;
  } | null>(null);
  const [hoveredEntityId, setHoveredEntityId] = useState<string | null>(null);
  const [spaceHeld, setSpaceHeld] = useState(false);

  // Interactive drawing draft states
  const [lineChain, setLineChain] = useState<LineChainAnchor | null>(null);
  const [circleDraft, setCircleDraft] = useState<CircleDraft | null>(null);
  const [rectDraft, setRectDraft] = useState<RectDraft | null>(null);
  const [pendingPicks, setPendingPicks] = useState<string[]>([]);
  const [dimCircleMode, setDimCircleMode] = useState<'diameter' | 'radius'>(
    'diameter',
  );
  const [dimTwoLineMode, setDimTwoLineMode] = useState<
    'angle' | 'distance' | null
  >(null);
  const [textEdit, setTextEdit] = useState<TextEditState | null>(null);
  const [statusToast, setStatusToast] = useState<string | null>(null);

  // Inline editing of constraint values (sidebar or canvas badge)
  const [sidebarEditId, setSidebarEditId] = useState<string | null>(null);
  const [sidebarEditDraft, setSidebarEditDraft] = useState('');
  const [sidebarEditError, setSidebarEditError] = useState(false);
  const [canvasBadgeEdit, setCanvasBadgeEdit] =
    useState<CanvasBadgeEditState | null>(null);
  const canvasBadgeInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!canvasBadgeEdit) return;
    const input = canvasBadgeInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, [canvasBadgeEdit?.constraintId]);

  // Selected text sidebar draft
  const [selectedTextDraft, setSelectedTextDraft] = useState('');

  // Selected constraint variable name draft & validation state
  const [constraintNameDraft, setConstraintNameDraft] = useState('');
  const [constraintNameError, setConstraintNameError] = useState<string | null>(
    null,
  );

  // Live preview position while dragging a text node (so only 1 undo snapshot is recorded)
  const [dragTextPreview, setDragTextPreview] = useState<{
    id: string;
    x: number;
    y: number;
  } | null>(null);
  const [draggingBadgeId, setDraggingBadgeId] = useState<string | null>(null);

  const dragRef = useRef<ActiveDragState | null>(null);
  const suppressNextBadgeClickRef = useRef(false);
  const textCommittedRef = useRef(false);
  const lastLineClickRef = useRef<{ time: number; sx: number; sy: number } | null>(
    null,
  );
  const lastLineFinishRef = useRef<{ time: number; sx: number; sy: number } | null>(
    null,
  );

  const inConstraintSubmode =
    drawingConstraintSubmode || isConstraintTool(drawingTool);
  const badgesPickable =
    drawingTool === 'select' && !drawingConstraintSubmode;
  const sidebarEditCommittedRef = useRef(false);
  const canvasBadgeCommittedRef = useRef(false);
  const skipNameBlurCommitRef = useRef(false);
  const viewRef = useRef<ViewTransform>(view);
  viewRef.current = view;
  const viewportSizeRef = useRef(viewportSize);
  viewportSizeRef.current = viewportSize;

  const maps = useMemo(() => buildEntityMaps(drawing), [drawing]);
  const exportAnalysisCache = useMemo(
    () => new Map<string, DrawingExportAnalysis>(),
    [drawing, cutScript],
  );

  const analyzeExportTargetCached = useCallback(
    (target: ExportHitTarget): DrawingExportAnalysis => {
      const key = getExportTargetKey(target);
      const cached = exportAnalysisCache.get(key);
      if (cached) return cached;
      let computed = analyzeExportTarget(target, drawing, cutScript);
      if (!computed.ok && target.kind === 'polygon') {
        const plywoodFallback = analyzeExportTarget(target, drawing, cutScript, {
          thicknessFamily: 'plywood',
          orientation: 'flat',
          plywoodThickness: 0.75,
        });
        if (plywoodFallback.ok) {
          computed = plywoodFallback;
        } else if (
          computed.errorTitle.includes('Lumber Width') &&
          plywoodFallback.errorTitle.includes('Plywood Sheet Width')
        ) {
          computed = {
            ...plywoodFallback,
            reasons: [...plywoodFallback.reasons, ...computed.reasons],
          };
        }
      }
      exportAnalysisCache.set(key, computed);
      return computed;
    },
    [cutScript, drawing, exportAnalysisCache],
  );

  const lengthDrawingVariables = useMemo(
    () => drawingVariables.filter((v) => v.unit === 'length' && v.value > 0),
    [drawingVariables],
  );

  const lengthVarValueByName = useMemo(() => {
    const map = new Map<string, number>();
    for (const v of lengthDrawingVariables) {
      map.set(v.name, v.value);
    }
    return map;
  }, [lengthDrawingVariables]);

  const hasRegionDepths = (drawing.regionDepths?.length ?? 0) > 0;
  const planarRegions = useMemo<PlanarRegion[]>(() => {
    if (!hasRegionDepths && drawingTool !== 'pocket') return [];
    return extractPlanarRegions(drawing);
  }, [drawing, drawingTool, hasRegionDepths]);

  const taggedPocketRegions = useMemo(() => {
    const rds = drawing.regionDepths ?? [];
    if (rds.length === 0 || planarRegions.length === 0) return [];
    const byKey = new Map<string, PlanarRegion>();
    for (const r of planarRegions) {
      byKey.set(getRegionEdgeKey(r.edgeIds), r);
    }
    const items: Array<{
      id: string;
      edgeIds: string[];
      depth: number | 'through';
      resolvedDepth: number | 'through';
      varName?: string;
      label: string;
      region: PlanarRegion;
    }> = [];
    for (const rd of rds) {
      const region = byKey.get(getRegionEdgeKey(rd.edgeIds));
      if (!region) continue;
      if (rd.depth === 'through') {
        items.push({
          id: rd.id,
          edgeIds: rd.edgeIds,
          depth: 'through',
          resolvedDepth: 'through',
          label: '↓ Through',
          region,
        });
      } else {
        const liveVal =
          rd.varName !== undefined
            ? lengthVarValueByName.get(rd.varName)
            : undefined;
        const resolved = liveVal !== undefined ? liveVal : rd.depth;
        const formatted = isExactFractionInch(resolved, 16)
          ? formatInches(resolved, 16)
          : formatDecimalInches(resolved, 3);
        const label =
          rd.varName && liveVal !== undefined
            ? `↓ ${rd.varName} (${formatted})`
            : `↓ ${formatted}`;
        items.push({
          id: rd.id,
          edgeIds: rd.edgeIds,
          depth: rd.depth,
          resolvedDepth: resolved,
          varName: rd.varName && liveVal !== undefined ? rd.varName : undefined,
          label,
          region,
        });
      }
    }
    return items;
  }, [drawing.regionDepths, lengthVarValueByName, planarRegions]);

  useEffect(() => {
    if (drawingTool !== 'export') {
      setHoveredExport(null);
    }
    if (drawingTool !== 'pocket') {
      setHoveredPocketRegion(null);
      setPocketPopover(null);
    }
  }, [drawingTool, drawing]);

  useEffect(() => {
    if (!pocketPopover || pocketPopover.mode !== 'partial') return;
    const frame = requestAnimationFrame(() => {
      pocketInputRef.current?.focus();
      pocketInputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [pocketPopover?.edgeIds.join('|'), pocketPopover?.mode]);

  const entityTagMap = useMemo(() => {
    const tags = new Map<string, string>();
    drawing.points.forEach((p, idx) => tags.set(p.id, `P${idx + 1}`));
    drawing.lines.forEach((l, idx) => tags.set(l.id, `S${idx + 1}`));
    drawing.circles.forEach((c, idx) => tags.set(c.id, `C${idx + 1}`));
    drawing.texts.forEach((t, idx) => tags.set(t.id, `T${idx + 1}`));
    return tags;
  }, [drawing]);

  const conflictedSet = useMemo(
    () => new Set(drawingSolve.conflictedIds),
    [drawingSolve.conflictedIds],
  );

  const selectedSet = useMemo(
    () => new Set(drawingSelectedIds),
    [drawingSelectedIds],
  );

  const pendingPickSet = useMemo(() => new Set(pendingPicks), [pendingPicks]);

  const hoveredConstraint = useMemo(
    () =>
      drawingHoveredConstraintId
        ? drawing.constraints.find((c) => c.id === drawingHoveredConstraintId) ??
          null
        : null,
    [drawing.constraints, drawingHoveredConstraintId],
  );

  const highlightedEntityIds = useMemo(() => {
    if (!hoveredConstraint) return new Set<string>();
    return getConstraintReferencedEntityIds(drawing, hoveredConstraint);
  }, [drawing, hoveredConstraint]);

  const highlightColor = useMemo(() => {
    if (!hoveredConstraint) return '#E08E45';
    if (conflictedSet.has(hoveredConstraint.id)) return '#EF4444';
    if (hoveredConstraint.driven) return '#38BDF8';
    return '#E08E45';
  }, [hoveredConstraint, conflictedSet]);

  // Show brief status feedback toast
  const flashStatus = useCallback((msg: string) => {
    setStatusToast(msg);
  }, []);

  useEffect(() => {
    if (!statusToast) return;
    const t = window.setTimeout(() => setStatusToast(null), 2600);
    return () => window.clearTimeout(t);
  }, [statusToast]);

  // Track canvas container dimensions via ResizeObserver
  useEffect(() => {
    const el = canvasContainerRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Coordinate conversions
  const worldToScreen = useCallback(
    (wx: number, wy: number) => ({
      x: viewportSize.width / 2 + (wx - view.panX) * view.pxPerInch,
      y: viewportSize.height / 2 - (wy - view.panY) * view.pxPerInch,
    }),
    [view, viewportSize],
  );

  const screenToWorld = useCallback(
    (sx: number, sy: number) => ({
      x: view.panX + (sx - viewportSize.width / 2) / view.pxPerInch,
      y: view.panY - (sy - viewportSize.height / 2) / view.pxPerInch,
    }),
    [view, viewportSize],
  );

  // Fit drawing bounds or reset default view (`Home (0)`)
  const handleHomeView = useCallback((persist = true) => {
    const bounds = computeDrawingBounds(useProjectStore.getState().drawing);
    const { width, height } = viewportSizeRef.current;
    if (!bounds) {
      setView(DEFAULT_VIEW);
      if (persist) {
        useProjectStore.getState().setDrawingCamera({
          panX: DEFAULT_VIEW.panX,
          panY: DEFAULT_VIEW.panY,
          zoom: DEFAULT_VIEW.pxPerInch,
        });
      }
      return;
    }
    const spanX = Math.max(bounds.maxX - bounds.minX, 4);
    const spanY = Math.max(bounds.maxY - bounds.minY, 4);
    const usableW = Math.max(200, width - 140);
    const usableH = Math.max(200, height - 190);
    const pxPerInch = Math.max(
      4,
      Math.min(80, Math.min(usableW / spanX, usableH / spanY) * 0.85),
    );
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    // Slight vertical shift down so bottom floating toolbar stays clear
    const toolbarWorldBias = 20 / pxPerInch;
    const nextView: ViewTransform = {
      panX: cx,
      panY: cy - toolbarWorldBias,
      pxPerInch,
    };
    setView(nextView);
    if (persist) {
      useProjectStore.getState().setDrawingCamera({
        panX: nextView.panX,
        panY: nextView.panY,
        zoom: nextView.pxPerInch,
      });
    }
  }, []);

  // Persist current Drawing view into session store on unmount (unless a new project replaced it)
  useEffect(() => {
    activeLoadIdRef.current = useProjectStore.getState().projectLoadId;
    return () => {
      const currentState = useProjectStore.getState();
      if (currentState.projectLoadId === activeLoadIdRef.current) {
        const v = viewRef.current;
        currentState.setDrawingCamera({
          panX: v.panX,
          panY: v.panY,
          zoom: v.pxPerInch,
        });
      }
    };
  }, []);

  // Fit drawing automatically on initial mount (when no saved session camera exists)
  // and whenever a new/opened/gallery project is loaded
  const lastFittedDrawingRef = useRef<DrawingDocument | null>(
    useProjectStore.getState().drawingCamera ? drawing : null,
  );
  useEffect(() => {
    const projectChanged = projectLoadId !== activeLoadIdRef.current;
    const cameraCleared =
      prevDrawingCameraRef.current !== null && drawingCamera === null;
    prevDrawingCameraRef.current = drawingCamera;

    if (projectChanged) {
      activeLoadIdRef.current = projectLoadId;
      lastFittedDrawingRef.current = null;
    }
    if (cameraCleared) {
      lastFittedDrawingRef.current = null;
    }
    if (drawingCamera !== null && !projectChanged) {
      lastFittedDrawingRef.current = drawing;
      return;
    }
    if (
      !projectChanged &&
      !cameraCleared &&
      (editRevision !== 0 || drawing === lastFittedDrawingRef.current)
    ) {
      return;
    }
    lastFittedDrawingRef.current = drawing;
    const bounds = computeDrawingBounds(drawing);
    if (bounds) {
      // Wait a tick for ResizeObserver to measure real container width/height
      requestAnimationFrame(() => handleHomeView(false));
    } else {
      setView(DEFAULT_VIEW);
    }
  }, [drawing, drawingCamera, editRevision, handleHomeView, projectLoadId]);

  // Expose deterministic read-only Playwright projection helper
  useEffect(() => {
    const helper: DrawingTestHelper = {
      worldToScreen: (wx: number, wy: number) => {
        const svg = svgRef.current;
        const rect = svg
          ? svg.getBoundingClientRect()
          : { left: 0, top: 0, width: viewportSizeRef.current.width, height: viewportSizeRef.current.height };
        const v = viewRef.current;
        return {
          x: rect.left + rect.width / 2 + (wx - v.panX) * v.pxPerInch,
          y: rect.top + rect.height / 2 - (wy - v.panY) * v.pxPerInch,
        };
      },
      getState: () => {
        const st = useProjectStore.getState();
        return {
          points: st.drawing.points,
          lines: st.drawing.lines,
          circles: st.drawing.circles,
          texts: st.drawing.texts,
          constraints: st.drawing.constraints,
          regionDepths: st.drawing.regionDepths ?? [],
          status: st.drawingSolve.status,
          conflictedIds: st.drawingSolve.conflictedIds,
          selectedIds: st.drawingSelectedIds,
          hoveredConstraintId: st.drawingHoveredConstraintId,
          tool: st.drawingTool,
          constraintSubmode: st.drawingConstraintSubmode,
          view: viewRef.current,
        };
      },
    };
    window.__knifelineDrawingTest = helper;
    return () => {
      if (window.__knifelineDrawingTest === helper) {
        delete window.__knifelineDrawingTest;
      }
    };
  }, []);

  // Sync selected single text into sidebar editor draft
  const selectedSingleText = useMemo(() => {
    if (drawingSelectedIds.length !== 1) return null;
    return maps.texts.get(drawingSelectedIds[0]) ?? null;
  }, [drawingSelectedIds, maps.texts]);

  useEffect(() => {
    if (selectedSingleText) {
      setSelectedTextDraft(selectedSingleText.text);
    }
  }, [selectedSingleText?.id, selectedSingleText?.text]);

  // Sync selected constraint into sidebar variable-naming draft
  const selectedConstraint = useMemo(
    () =>
      selectedDrawingConstraintId
        ? drawing.constraints.find((c) => c.id === selectedDrawingConstraintId) ??
          null
        : null,
    [drawing.constraints, selectedDrawingConstraintId],
  );

  useEffect(() => {
    skipNameBlurCommitRef.current = false;
    setConstraintNameDraft(selectedConstraint?.name ?? '');
    setConstraintNameError(null);
  }, [selectedConstraint?.id, selectedConstraint?.name]);

  const constraintNameValidation = useMemo(() => {
    if (
      !selectedConstraint ||
      !isMeasurableConstraintKind(selectedConstraint.kind)
    ) {
      return { valid: true, normalized: '' };
    }
    return validateDrawingVariableName(
      constraintNameDraft,
      drawing,
      selectedConstraint.id,
    );
  }, [constraintNameDraft, drawing, selectedConstraint]);

  const activeConstraintNameError =
    constraintNameError ??
    (!constraintNameValidation.valid
      ? (constraintNameValidation.error ?? 'Invalid variable name.')
      : null);

  const commitConstraintName = useCallback((): boolean => {
    if (
      !selectedConstraint ||
      !isMeasurableConstraintKind(selectedConstraint.kind)
    ) {
      return false;
    }
    const check = validateDrawingVariableName(
      constraintNameDraft,
      drawing,
      selectedConstraint.id,
    );
    if (!check.valid) {
      setConstraintNameError(check.error ?? 'Invalid variable name.');
      return false;
    }
    const res = setDrawingConstraintName(
      selectedConstraint.id,
      check.normalized || undefined,
    );
    if (!res.ok) {
      setConstraintNameError(res.error ?? 'Could not update variable name.');
      return false;
    }
    setConstraintNameDraft(check.normalized);
    setConstraintNameError(null);
    return true;
  }, [
    constraintNameDraft,
    drawing,
    selectedConstraint,
    setDrawingConstraintName,
  ]);

  // Clear in-progress drafts whenever tool changes
  const resetDrafts = useCallback(() => {
    setLineChain(null);
    setCircleDraft(null);
    setRectDraft(null);
    setPendingPicks([]);
    setDimCircleMode('diameter');
    setDimTwoLineMode(null);
    setSnappedPointId(null);
    setSnappedLine(null);
    lastLineClickRef.current = null;
    lastLineFinishRef.current = null;
  }, []);

  // Open canvas badge inline value editor from a specific DrawingDocument snapshot
  const openCanvasBadgeEditor = useCallback(
    (
      doc: DrawingDocument,
      c: DrawingConstraint,
      screenX: number,
      screenY: number,
    ) => {
      if (!isMeasurableConstraintKind(c.kind)) return;
      const liveVal = evaluateConstraintValue(doc, c) ?? c.value ?? 0;
      const draft =
        c.kind === 'angle'
          ? formatDrawingAngle(liveVal)
          : isExactFractionInch(liveVal, 16)
            ? formatInches(liveVal, 16)
            : formatDecimalInches(liveVal, 3);
      canvasBadgeCommittedRef.current = false;
      setCanvasBadgeEdit({
        constraintId: c.id,
        kind: c.kind,
        screenX,
        screenY,
        draft,
        initialDraft: draft,
        error: false,
      });
    },
    [],
  );

  // Apply a matched geometric constraint spec cleanly
  const applyConstraintSpec = useCallback(
    (spec: MatchedConstraintSpec) => {
      const created = addDrawingConstraint({
        kind: spec.kind,
        entityIds: spec.entityIds,
        ...(spec.driven !== undefined ? { driven: spec.driven } : {}),
      });
      if (created) {
        const meta = CONSTRAINT_META_MAP.get(created.kind);
        const tag = created.driven ? 'Measurement' : 'Constraint';
        flashStatus(`Added ${meta?.label ?? created.kind} ${tag}`);
      }
      setPendingPicks([]);
      setDimCircleMode('diameter');
      setDimTwoLineMode(null);
      setDrawingTool('select');
    },
    [addDrawingConstraint, flashStatus, setDrawingTool],
  );

  // Commit a Smart Dimension (`D`) or click-to-place Measure (`M`) spec
  const commitSmartDim = useCallback(
    (
      spec: MatchedConstraintSpec,
      labelOffset?: { dx: number; dy: number },
    ) => {
      const created = addDrawingConstraint({
        kind: spec.kind,
        entityIds: spec.entityIds,
        ...(spec.driven !== undefined ? { driven: spec.driven } : {}),
        ...(labelOffset ? { labelOffset } : {}),
      });
      if (created) {
        const meta = CONSTRAINT_META_MAP.get(created.kind);
        const tag = created.driven ? 'Measurement' : 'Dimension';
        flashStatus(`Added ${meta?.label ?? created.kind} ${tag}`);
      }
      setPendingPicks([]);
      setDimCircleMode('diameter');
      setDimTwoLineMode(null);
      setDrawingTool('select');

      // For driving Dimension (`D`), immediately open the canvas inline value editor
      if (created && !created.driven && isMeasurableConstraintKind(created.kind)) {
        const freshDoc = useProjectStore.getState().drawing;
        const freshMaps = buildEntityMaps(freshDoc);
        const v = viewRef.current;
        const vp = viewportSizeRef.current;
        const w2s = (wx: number, wy: number) => ({
          x: vp.width / 2 + (wx - v.panX) * v.pxPerInch,
          y: vp.height / 2 - (wy - v.panY) * v.pxPerInch,
        });
        const baseScreen = computeConstraintBaseScreenPos(
          created,
          freshMaps,
          w2s,
          v.pxPerInch,
        );
        const offSx = (created.labelOffset?.dx ?? 0) * v.pxPerInch;
        const offSy = -(created.labelOffset?.dy ?? 0) * v.pxPerInch;
        const screenX = (baseScreen?.x ?? vp.width * 0.5) + offSx;
        const screenY = (baseScreen?.y ?? vp.height * 0.5) + offSy;
        setSelectedDrawingConstraintId(created.id);
        openCanvasBadgeEditor(freshDoc, created, screenX, screenY);
      }
    },
    [
      addDrawingConstraint,
      flashStatus,
      openCanvasBadgeEditor,
      setDrawingTool,
      setSelectedDrawingConstraintId,
    ],
  );

  // Activate a draw tool
  const activateDrawTool = useCallback(
    (tool: DrawingTool) => {
      resetDrafts();
      setTextEdit(null);
      setCanvasBadgeEdit(null);
      setDrawingHoveredConstraintId(null);
      setDrawingTool(tool);
    },
    [resetDrafts, setDrawingHoveredConstraintId, setDrawingTool],
  );

  // Activate Smart Dimension (`D`) or Measure (`M`) tool cleanly (clearing prior drafts & selection)
  const activateSmartDimTool = useCallback(
    (tool: 'dimension' | 'measure', toggleIfIdle = false) => {
      const st = useProjectStore.getState();
      const shouldToggleOff =
        toggleIfIdle && st.drawingTool === tool && pendingPicks.length === 0;
      resetDrafts();
      setTextEdit(null);
      setCanvasBadgeEdit(null);
      setDrawingHoveredConstraintId(null);
      setDrawingSelectedIds([]);
      setSelectedDrawingConstraintId(null);
      setDrawingConstraintSubmode(false);
      setDrawingTool(shouldToggleOff ? 'select' : tool);
    },
    [
      pendingPicks.length,
      resetDrafts,
      setDrawingConstraintSubmode,
      setDrawingHoveredConstraintId,
      setDrawingSelectedIds,
      setDrawingTool,
      setSelectedDrawingConstraintId,
    ],
  );

  // Enter Vim-style Constraint submode (`K`)
  const handleEnterConstraintSubmode = useCallback(() => {
    resetDrafts();
    setTextEdit(null);
    setCanvasBadgeEdit(null);
    setDrawingHoveredConstraintId(null);
    const st = useProjectStore.getState();
    if (st.drawingTool !== 'select' && !isConstraintTool(st.drawingTool)) {
      setDrawingTool('select');
    }
    setDrawingConstraintSubmode(true);
  }, [
    resetDrafts,
    setDrawingConstraintSubmode,
    setDrawingHoveredConstraintId,
    setDrawingTool,
  ]);

  // Exit Constraint submode back to normal Select mode (`Esc` / `Space`)
  const handleExitConstraintSubmode = useCallback(() => {
    resetDrafts();
    setDrawingConstraintSubmode(false);
    setDrawingTool('select');
  }, [resetDrafts, setDrawingConstraintSubmode, setDrawingTool]);

  // Activate a pure geometric constraint tool (always fresh entity picking)
  const handleSelectConstraintTool = useCallback(
    (tool: DrawingConstraintKind) => {
      setTextEdit(null);
      setCanvasBadgeEdit(null);
      setLineChain(null);
      setCircleDraft(null);
      setRectDraft(null);
      setDimCircleMode('diameter');
      setDimTwoLineMode(null);
      setDrawingHoveredConstraintId(null);
      lastLineClickRef.current = null;
      lastLineFinishRef.current = null;

      const st = useProjectStore.getState();

      // Constraint tools: toggle off if already active with no pending picks
      if (st.drawingTool === tool && pendingPicks.length === 0) {
        setDrawingConstraintSubmode(false);
        setDrawingTool('select');
        setPendingPicks([]);
        return;
      }

      // Always clear selection and start fresh entity picking (never pre-apply to drawingSelectedIds)
      setDrawingConstraintSubmode(true);
      setDrawingTool(tool);
      setPendingPicks([]);
    },
    [
      pendingPicks.length,
      setDrawingConstraintSubmode,
      setDrawingHoveredConstraintId,
      setDrawingTool,
    ],
  );

  // Toggle construction on selected lines/circles, or toggle construction draw mode
  const handleToggleConstruction = useCallback(() => {
    const st = useProjectStore.getState();
    const currentMaps = buildEntityMaps(st.drawing);
    const eligibleSelected = st.drawingSelectedIds.filter(
      (id) => currentMaps.lines.has(id) || currentMaps.circles.has(id),
    );
    if (eligibleSelected.length > 0) {
      toggleDrawingConstruction(eligibleSelected);
      flashStatus('Toggled construction geometry');
    } else {
      setConstructionDrawMode((prev) => !prev);
    }
  }, [flashStatus, toggleDrawingConstruction]);

  // Keyboard shortcuts (never bind W, E, A, L — reserved for global mode switching!)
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
          redoDrawing();
        } else {
          undoDrawing();
        }
        return;
      }

      if (hasMod && key === 'y') {
        event.preventDefault();
        redoDrawing();
        return;
      }

      if (hasMod || event.altKey) return;

      if (event.key === '?') {
        event.preventDefault();
        setHelpOpen(true);
        return;
      }

      if (event.key === ' ' || event.code === 'Space') {
        event.preventDefault();
        const st = useProjectStore.getState();
        if (st.drawingConstraintSubmode || isConstraintTool(st.drawingTool)) {
          handleExitConstraintSubmode();
          return;
        }
        setSpaceHeld(true);
        return;
      }

      if (event.key === 'Enter') {
        const st = useProjectStore.getState();
        if (st.drawingTool === 'line' && lineChain) {
          event.preventDefault();
          setLineChain(null);
          lastLineClickRef.current = null;
          lastLineFinishRef.current = null;
          return;
        }
        if (isSmartDimTool(st.drawingTool)) {
          const currentMaps = buildEntityMaps(st.drawing);
          const spec = resolveSmartDimSpec(
            st.drawingTool,
            pendingPicks,
            currentMaps,
            dimCircleMode,
            dimTwoLineMode,
          );
          if (spec) {
            event.preventDefault();
            commitSmartDim(spec, undefined);
          }
        }
        return;
      }

      if (event.key === 'Tab') {
        const st = useProjectStore.getState();
        if (isSmartDimTool(st.drawingTool) && pendingPicks.length === 2) {
          const currentMaps = buildEntityMaps(st.drawing);
          if (
            currentMaps.lines.has(pendingPicks[0]) &&
            currentMaps.lines.has(pendingPicks[1])
          ) {
            event.preventDefault();
            const currentKind =
              dimTwoLineMode ??
              (areLinesParallel(pendingPicks[0], pendingPicks[1], currentMaps)
                ? 'distance'
                : 'angle');
            setDimTwoLineMode(currentKind === 'angle' ? 'distance' : 'angle');
            return;
          }
        }
      }

      if (key === 'r') {
        const st = useProjectStore.getState();
        if (
          isSmartDimTool(st.drawingTool) &&
          pendingPicks.length === 1 &&
          buildEntityMaps(st.drawing).circles.has(pendingPicks[0])
        ) {
          event.preventDefault();
          setDimCircleMode((prev) =>
            prev === 'diameter' ? 'radius' : 'diameter',
          );
          return;
        }
      }

      if (key === 'escape') {
        event.preventDefault();
        if (textEdit) {
          setTextEdit(null);
          return;
        }
        if (canvasBadgeEdit) {
          canvasBadgeCommittedRef.current = true;
          setCanvasBadgeEdit(null);
          return;
        }
        if (pocketPopover) {
          setPocketPopover(null);
          return;
        }
        const st = useProjectStore.getState();
        if (st.drawingConstraintSubmode || isConstraintTool(st.drawingTool)) {
          handleExitConstraintSubmode();
          return;
        }
        if (st.drawingTool === 'line') {
          resetDrafts();
          setDrawingTool('select');
          return;
        }
        if (lineChain || circleDraft || rectDraft || pendingPicks.length > 0) {
          resetDrafts();
          return;
        }
        if (st.drawingTool !== 'select') {
          setDrawingTool('select');
        } else if (
          st.drawingSelectedIds.length > 0 ||
          st.selectedDrawingConstraintId !== null
        ) {
          setDrawingSelectedIds([]);
          setSelectedDrawingConstraintId(null);
        }
        return;
      }

      // Vim-style Constraint submode single-key shortcuts (`k` + key)
      const currentState = useProjectStore.getState();
      if (
        currentState.drawingConstraintSubmode ||
        isConstraintTool(currentState.drawingTool)
      ) {
        const constraintKind = CONSTRAINT_SHORTCUT_MAP.get(key);
        if (constraintKind) {
          event.preventDefault();
          handleSelectConstraintTool(constraintKind);
          return;
        }
        if (key === 'k') {
          event.preventDefault();
          handleExitConstraintSubmode();
          return;
        }
        if (key === '0') {
          event.preventDefault();
          handleHomeView();
          return;
        }
        return;
      }

      switch (key) {
        case 'v':
          event.preventDefault();
          activateDrawTool('select');
          break;
        case 'p':
          event.preventDefault();
          activateDrawTool('point');
          break;
        case 's':
          event.preventDefault();
          activateDrawTool('line');
          break;
        case 'c':
          event.preventDefault();
          activateDrawTool('circle');
          break;
        case 'r':
          event.preventDefault();
          activateDrawTool('rectangle');
          break;
        case 't':
          event.preventDefault();
          activateDrawTool('text');
          break;
        case 'd':
          event.preventDefault();
          activateSmartDimTool('dimension');
          break;
        case 'm':
          event.preventDefault();
          activateSmartDimTool('measure');
          break;
        case 'k':
          event.preventDefault();
          handleEnterConstraintSubmode();
          break;
        case 'u':
          event.preventDefault();
          activateDrawTool('pocket');
          break;
        case 'x':
          event.preventDefault();
          activateDrawTool('export');
          break;
        case 'q':
          event.preventDefault();
          handleToggleConstruction();
          break;
        case '0':
          event.preventDefault();
          handleHomeView();
          break;
        case 'delete':
        case 'backspace': {
          const st = useProjectStore.getState();
          if (st.selectedDrawingConstraintId !== null) {
            event.preventDefault();
            deleteDrawingConstraint(st.selectedDrawingConstraintId);
            setSelectedDrawingConstraintId(null);
          } else if (st.drawingSelectedIds.length > 0) {
            event.preventDefault();
            deleteSelectedDrawingEntities();
          }
          break;
        }
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === ' ' || event.code === 'Space') {
        setSpaceHeld(false);
      }
    };

    const handleBlur = () => {
      setSpaceHeld(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [
    activateDrawTool,
    activateSmartDimTool,
    canvasBadgeEdit,
    circleDraft,
    commitSmartDim,
    deleteDrawingConstraint,
    deleteSelectedDrawingEntities,
    dimCircleMode,
    dimTwoLineMode,
    handleEnterConstraintSubmode,
    handleExitConstraintSubmode,
    handleHomeView,
    handleSelectConstraintTool,
    handleToggleConstruction,
    lineChain,
    pendingPicks,
    pocketPopover,
    rectDraft,
    redoDrawing,
    resetDrafts,
    setDrawingSelectedIds,
    setDrawingTool,
    setSelectedDrawingConstraintId,
    textEdit,
    undoDrawing,
  ]);

  // Snap world coordinates:
  // (1) Existing point (12px) > (2) Existing line segment (9px, clamped to [0, 1]) > (3) Grid Snap
  const snapScreenPoint = useCallback(
    (
      sx: number,
      sy: number,
      options?: {
        excludePointIds?: ReadonlySet<string>;
        allowLineSnap?: boolean;
        chainOrigin?: { x: number; y: number } | null;
      },
    ): { x: number; y: number; pointId: string | null; lineId: string | null } => {
      let bestPoint: DrawingPoint | null = null;
      let bestDist = POINT_SNAP_RADIUS_PX;

      for (const p of drawing.points) {
        if (options?.excludePointIds?.has(p.id)) continue;
        const ps = worldToScreen(p.x, p.y);
        const d = Math.hypot(sx - ps.x, sy - ps.y);
        if (d <= bestDist) {
          bestDist = d;
          bestPoint = p;
        }
      }

      if (bestPoint) {
        return {
          x: bestPoint.x,
          y: bestPoint.y,
          pointId: bestPoint.id,
          lineId: null,
        };
      }

      if (options?.allowLineSnap) {
        let bestLineMatch: {
          lineId: string;
          x: number;
          y: number;
          distPx: number;
        } | null = null;

        for (const l of drawing.lines) {
          const p1 = maps.points.get(l.p1Id);
          const p2 = maps.points.get(l.p2Id);
          if (!p1 || !p2) continue;
          const s1 = worldToScreen(p1.x, p1.y);
          const s2 = worldToScreen(p2.x, p2.y);
          const dxS = s2.x - s1.x;
          const dyS = s2.y - s1.y;
          const lenSqS = dxS * dxS + dyS * dyS;
          if (lenSqS < 1e-6) continue;
          const t = Math.max(
            0,
            Math.min(1, ((sx - s1.x) * dxS + (sy - s1.y) * dyS) / lenSqS),
          );
          const projSx = s1.x + t * dxS;
          const projSy = s1.y + t * dyS;
          const distPx = Math.hypot(sx - projSx, sy - projSy);
          if (
            distPx <= LINE_SNAP_RADIUS_PX &&
            (!bestLineMatch || distPx < bestLineMatch.distPx)
          ) {
            const projWx = p1.x + t * (p2.x - p1.x);
            const projWy = p1.y + t * (p2.y - p1.y);
            if (
              options.chainOrigin &&
              Math.hypot(
                projWx - options.chainOrigin.x,
                projWy - options.chainOrigin.y,
              ) < 1e-3
            ) {
              continue;
            }
            bestLineMatch = {
              lineId: l.id,
              x: projWx,
              y: projWy,
              distPx,
            };
          }
        }

        if (bestLineMatch) {
          return {
            x: bestLineMatch.x,
            y: bestLineMatch.y,
            pointId: null,
            lineId: bestLineMatch.lineId,
          };
        }
      }

      const raw = screenToWorld(sx, sy);
      if (drawing.gridSnap.enabled && drawing.gridSnap.step > 0) {
        const step = drawing.gridSnap.step;
        return {
          x: Math.round(raw.x / step) * step,
          y: Math.round(raw.y / step) * step,
          pointId: null,
          lineId: null,
        };
      }
      return { x: raw.x, y: raw.y, pointId: null, lineId: null };
    },
    [
      drawing.gridSnap,
      drawing.lines,
      drawing.points,
      maps.points,
      screenToWorld,
      worldToScreen,
    ],
  );

  // Hit-test geometry under screen coordinates (sx, sy)
  const hitTestEntity = useCallback(
    (
      sx: number,
      sy: number,
      allowedTypes: ReadonlySet<EntityType>,
    ): { id: string; type: EntityType } | null => {
      // 1. Points (highest priority when allowed)
      if (allowedTypes.has('point')) {
        let bestId: string | null = null;
        let bestDist = POINT_HIT_RADIUS_PX;
        for (const p of drawing.points) {
          const ps = worldToScreen(p.x, p.y);
          const d = Math.hypot(sx - ps.x, sy - ps.y);
          if (d <= bestDist) {
            bestDist = d;
            bestId = p.id;
          }
        }
        if (bestId) return { id: bestId, type: 'point' };
      }

      // 2. Texts
      if (allowedTypes.has('text')) {
        for (let i = drawing.texts.length - 1; i >= 0; i--) {
          const t = drawing.texts[i];
          const tx =
            dragTextPreview && dragTextPreview.id === t.id ? dragTextPreview.x : t.x;
          const ty =
            dragTextPreview && dragTextPreview.id === t.id ? dragTextPreview.y : t.y;
          const ts = worldToScreen(tx, ty);
          const estW = Math.max(36, t.text.length * 7.6 + 14);
          if (
            sx >= ts.x - 6 &&
            sx <= ts.x + estW &&
            sy >= ts.y - 18 &&
            sy <= ts.y + 8
          ) {
            return { id: t.id, type: 'text' };
          }
        }
      }

      // 3. Lines & Circles (closest within tolerance)
      let bestShape: { id: string; type: EntityType; dist: number } | null = null;

      if (allowedTypes.has('line')) {
        for (const l of drawing.lines) {
          const p1 = maps.points.get(l.p1Id);
          const p2 = maps.points.get(l.p2Id);
          if (!p1 || !p2) continue;
          const s1 = worldToScreen(p1.x, p1.y);
          const s2 = worldToScreen(p2.x, p2.y);
          const d = pointToSegmentDistPx(sx, sy, s1.x, s1.y, s2.x, s2.y);
          if (d <= LINE_HIT_RADIUS_PX && (!bestShape || d < bestShape.dist)) {
            bestShape = { id: l.id, type: 'line', dist: d };
          }
        }
      }

      if (allowedTypes.has('circle')) {
        for (const c of drawing.circles) {
          const center = maps.points.get(c.centerId);
          if (!center) continue;
          const cs = worldToScreen(center.x, center.y);
          const rPx = c.radius * view.pxPerInch;
          const d = Math.abs(Math.hypot(sx - cs.x, sy - cs.y) - rPx);
          if (d <= CIRCLE_HIT_RADIUS_PX && (!bestShape || d < bestShape.dist)) {
            bestShape = { id: c.id, type: 'circle', dist: d };
          }
        }
      }

      return bestShape ? { id: bestShape.id, type: bestShape.type } : null;
    },
    [
      dragTextPreview,
      drawing.circles,
      drawing.lines,
      drawing.points,
      drawing.texts,
      maps.points,
      view.pxPerInch,
      worldToScreen,
    ],
  );

  // Non-passive native wheel listener for cursor-centered zoom (avoids Chrome passive-listener intervention warnings)
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      const sx = event.clientX - rect.left;
      const sy = event.clientY - rect.top;
      const factor = Math.exp(-event.deltaY * 0.0014);

      const prev = viewRef.current;
      const nextPx = Math.max(
        MIN_PX_PER_INCH,
        Math.min(MAX_PX_PER_INCH, prev.pxPerInch * factor),
      );
      const wx = prev.panX + (sx - rect.width / 2) / prev.pxPerInch;
      const wy = prev.panY - (sy - rect.height / 2) / prev.pxPerInch;
      const nextView: ViewTransform = {
        pxPerInch: nextPx,
        panX: wx - (sx - rect.width / 2) / nextPx,
        panY: wy + (sy - rect.height / 2) / nextPx,
      };
      viewRef.current = nextView;
      setView(nextView);
      useProjectStore.getState().setDrawingCamera({
        panX: nextView.panX,
        panY: nextView.panY,
        zoom: nextView.pxPerInch,
      });
    };

    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      svg.removeEventListener('wheel', onWheel);
    };
  }, []);

  const getRelativePointer = (event: { clientX: number; clientY: number }) => {
    const svg = svgRef.current;
    if (!svg) return { sx: 0, sy: 0 };
    const rect = svg.getBoundingClientRect();
    return {
      sx: event.clientX - rect.left,
      sy: event.clientY - rect.top,
    };
  };

  // Start potential drag on a constraint or measurement badge (Select mode only)
  const handleBadgePointerDown = useCallback(
    (event: ReactPointerEvent<SVGGElement>, c: DrawingConstraint) => {
      if (!badgesPickable || event.button !== 0 || spaceHeld) return;
      event.stopPropagation();
      if (canvasBadgeEdit) {
        setCanvasBadgeEdit(null);
      }
      const { sx, sy } = getRelativePointer(event);
      const worldStart = screenToWorld(sx, sy);
      dragRef.current = {
        kind: 'badge',
        pointerId: event.pointerId,
        startScreenX: sx,
        startScreenY: sy,
        startWorldX: worldStart.x,
        startWorldY: worldStart.y,
        startPanX: view.panX,
        startPanY: view.panY,
        moved: false,
        snapshotPushed: false,
        badgeConstraintId: c.id,
        badgeStartOffsetX: c.labelOffset?.dx ?? 0,
        badgeStartOffsetY: c.labelOffset?.dy ?? 0,
      };
    },
    [badgesPickable, canvasBadgeEdit, screenToWorld, spaceHeld, view.panX, view.panY],
  );

  // Handle pointer down on SVG canvas
  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      const { sx, sy } = getRelativePointer(event);

      // Middle click, Right click, or Space + Left click -> Pan
      if (
        event.button === 1 ||
        event.button === 2 ||
        (event.button === 0 && spaceHeld)
      ) {
        event.preventDefault();
        svgRef.current?.setPointerCapture(event.pointerId);
        dragRef.current = {
          kind: 'pan',
          pointerId: event.pointerId,
          startScreenX: sx,
          startScreenY: sy,
          startWorldX: 0,
          startWorldY: 0,
          startPanX: view.panX,
          startPanY: view.panY,
          moved: false,
          snapshotPushed: false,
        };
        return;
      }

      if (event.button !== 0) return;

      // Close active inline canvas editors if clicking canvas
      if (canvasBadgeEdit) {
        setCanvasBadgeEdit(null);
      }

      // Pocket Depth tool (`U`)
      if (drawingTool === 'pocket') {
        const raw = screenToWorld(sx, sy);
        const region = findPlanarRegionAtPoint(planarRegions, raw.x, raw.y);
        if (!region) {
          setPocketPopover(null);
          flashStatus('Click inside a closed region to set pocket depth');
          return;
        }
        const key = getRegionEdgeKey(region.edgeIds);
        const existing = (drawing.regionDepths ?? []).find(
          (rd) => getRegionEdgeKey(rd.edgeIds) === key,
        );
        if (existing) {
          const isThrough = existing.depth === 'through';
          const liveVal =
            !isThrough && existing.varName
              ? lengthVarValueByName.get(existing.varName)
              : undefined;
          const numericDepth =
            !isThrough ? (liveVal ?? (existing.depth as number)) : 0.375;
          const draft = isExactFractionInch(numericDepth, 16)
            ? formatInches(numericDepth, 16)
            : formatDecimalInches(numericDepth, 3);
          setPocketPopover({
            edgeIds: region.edgeIds,
            existingId: existing.id,
            centroidWorld: { x: region.centroid.x, y: region.centroid.y },
            mode: isThrough ? 'through' : 'partial',
            depthDraft: draft,
            varName: !isThrough && liveVal !== undefined ? (existing.varName ?? '') : '',
            error: null,
          });
        } else {
          setPocketPopover({
            edgeIds: region.edgeIds,
            existingId: null,
            centroidWorld: { x: region.centroid.x, y: region.centroid.y },
            mode: 'partial',
            depthDraft: '3/8"',
            varName: '',
            error: null,
          });
        }
        return;
      }

      // Export shape to Cut Editor tool (`X`)
      if (drawingTool === 'export') {
        const raw = screenToWorld(sx, sy);
        const target = hitTestDrawingExportTarget(drawing, raw.x, raw.y);
        if (!target) {
          setHoveredExport(null);
          flashStatus('Click inside a closed shape to export');
          return;
        }
        const analysis = analyzeExportTargetCached(target);
        setHoveredExport({ target, analysis });
        if (analysis.ok) {
          if (analysis.thicknessFamily === 'plywood') {
            setExportOptions({
              thicknessFamily: 'plywood',
              orientation: 'flat',
              plywoodThickness: analysis.partThickness,
            });
          } else {
            setExportOptions({ thicknessFamily: '2x', orientation: 'flat' });
          }
          setExportModalTarget(target);
        } else {
          setExportErrorDialog(analysis);
        }
        return;
      }

      const allowLineSnap =
        drawingTool === 'point' ||
        drawingTool === 'line' ||
        drawingTool === 'circle' ||
        drawingTool === 'rectangle';
      const snap = snapScreenPoint(sx, sy, {
        allowLineSnap,
        chainOrigin: drawingTool === 'line' ? lineChain : null,
      });

      // Draw tools
      if (drawingTool === 'point') {
        const pt = addDrawingPoint(
          snap.x,
          snap.y,
          snap.lineId ? { onLineId: snap.lineId } : undefined,
        );
        setSelectedDrawingConstraintId(null);
        setDrawingSelectedIds([pt.id]);
        return;
      }

      if (drawingTool === 'line') {
        const now = performance.now();
        if (!lineChain) {
          if (
            event.detail >= 2 ||
            (lastLineFinishRef.current !== null &&
              now - lastLineFinishRef.current.time < 350 &&
              Math.hypot(
                sx - lastLineFinishRef.current.sx,
                sy - lastLineFinishRef.current.sy,
              ) <= 10)
          ) {
            lastLineFinishRef.current = null;
            return;
          }
          setLineChain({
            pointId: snap.pointId ?? undefined,
            onLineId: snap.pointId ? undefined : (snap.lineId ?? undefined),
            x: snap.x,
            y: snap.y,
          });
          lastLineClickRef.current = { time: now, sx, sy };
        } else {
          const distWorld = Math.hypot(
            snap.x - lineChain.x,
            snap.y - lineChain.y,
          );
          const chainScreen = worldToScreen(lineChain.x, lineChain.y);
          const distScreen = Math.hypot(
            sx - chainScreen.x,
            sy - chainScreen.y,
          );
          const sameAnchorPoint = Boolean(
            snap.pointId &&
              lineChain.pointId &&
              snap.pointId === lineChain.pointId,
          );
          const isQuickRepeatClick =
            event.detail >= 2 ||
            (lastLineClickRef.current !== null &&
              now - lastLineClickRef.current.time < 400 &&
              Math.hypot(
                sx - lastLineClickRef.current.sx,
                sy - lastLineClickRef.current.sy,
              ) <= 10);
          if (
            distWorld < 1e-4 ||
            sameAnchorPoint ||
            distScreen <= 6 ||
            isQuickRepeatClick
          ) {
            setLineChain(null);
            lastLineClickRef.current = null;
            lastLineFinishRef.current = { time: now, sx, sy };
            return;
          }
          const p1Arg = lineChain.pointId ?? { x: lineChain.x, y: lineChain.y };
          const p2Arg = snap.pointId ?? { x: snap.x, y: snap.y };
          const created = addDrawingLine(p1Arg, p2Arg, constructionDrawMode, {
            startOnLineId: lineChain.pointId ? undefined : lineChain.onLineId,
            endOnLineId: snap.pointId ? undefined : (snap.lineId ?? undefined),
          });
          if (created) {
            const nextP2 = useProjectStore
              .getState()
              .drawing.points.find((p) => p.id === created.p2Id);
            setLineChain(
              nextP2
                ? { pointId: nextP2.id, x: nextP2.x, y: nextP2.y }
                : { x: snap.x, y: snap.y },
            );
            lastLineClickRef.current = { time: now, sx, sy };
          }
        }
        return;
      }

      if (drawingTool === 'circle') {
        if (!circleDraft) {
          setCircleDraft({
            centerPointId: snap.pointId ?? undefined,
            centerOnLineId: snap.pointId
              ? undefined
              : (snap.lineId ?? undefined),
            x: snap.x,
            y: snap.y,
          });
        } else {
          const radius = Math.hypot(
            snap.x - circleDraft.x,
            snap.y - circleDraft.y,
          );
          if (radius > 1e-3) {
            const created = addDrawingCircle(
              circleDraft.centerPointId ?? {
                x: circleDraft.x,
                y: circleDraft.y,
              },
              radius,
              constructionDrawMode,
              circleDraft.centerPointId
                ? undefined
                : { centerOnLineId: circleDraft.centerOnLineId },
            );
            if (created) {
              setSelectedDrawingConstraintId(null);
              setDrawingSelectedIds([created.id]);
            }
          }
          setCircleDraft(null);
        }
        return;
      }

      if (drawingTool === 'rectangle') {
        if (!rectDraft) {
          setRectDraft({
            onLineId: snap.lineId ?? undefined,
            x: snap.x,
            y: snap.y,
          });
        } else {
          const w = Math.abs(snap.x - rectDraft.x);
          const h = Math.abs(snap.y - rectDraft.y);
          if (w > 1e-3 && h > 1e-3) {
            const res = addDrawingRectangle(
              rectDraft.x,
              rectDraft.y,
              snap.x,
              snap.y,
              constructionDrawMode,
              {
                startOnLineId: rectDraft.onLineId,
                endOnLineId: snap.lineId ?? undefined,
              },
            );
            setSelectedDrawingConstraintId(null);
            setDrawingSelectedIds(res.lineIds);
          }
          setRectDraft(null);
        }
        return;
      }

      if (drawingTool === 'text') {
        event.preventDefault();
        textCommittedRef.current = false;
        setTextEdit({
          mode: 'create',
          worldX: snap.x,
          worldY: snap.y,
          draft: '',
        });
        return;
      }

      // Unified Smart Dimension (`D`) and Measure (`M`) click-to-place state machine
      if (isSmartDimTool(drawingTool)) {
        const currentSpec = resolveSmartDimSpec(
          drawingTool,
          pendingPicks,
          maps,
          dimCircleMode,
          dimTwoLineMode,
        );
        const eligible = getEligibleTypesForTool(drawingTool, pendingPicks, maps);
        const hit = eligible.size > 0 ? hitTestEntity(sx, sy, eligible) : null;

        // Pick 0: wait for first entity (line, point, or circle)
        if (pendingPicks.length === 0) {
          if (!hit) return;
          setPendingPicks([hit.id]);
          setDimCircleMode('diameter');
          setDimTwoLineMode(null);
          return;
        }

        // Pick 1 = [line]: empty click commits Length at cursor offset; re-click commits default; 2nd line/point advances
        if (pendingPicks.length === 1 && maps.lines.has(pendingPicks[0])) {
          if (!hit) {
            if (currentSpec) {
              event.preventDefault();
              const clickWorld = screenToWorld(sx, sy);
              const offset = computeSmartDimLabelOffset(
                currentSpec,
                clickWorld,
                maps,
                worldToScreen,
                view.pxPerInch,
              );
              commitSmartDim(currentSpec, offset);
            }
            return;
          }
          if (hit.id === pendingPicks[0]) {
            if (currentSpec) {
              event.preventDefault();
              commitSmartDim(currentSpec, undefined);
            }
            return;
          }
          setPendingPicks([pendingPicks[0], hit.id]);
          setDimTwoLineMode(null);
          return;
        }

        // Pick 1 = [point]: wait for 2nd pick (point or line)
        if (pendingPicks.length === 1 && maps.points.has(pendingPicks[0])) {
          if (!hit || hit.id === pendingPicks[0]) return;
          setPendingPicks([pendingPicks[0], hit.id]);
          setDimTwoLineMode(null);
          return;
        }

        // Pick 1 = [circle] OR Pick 2 = [e1, e2]: click anywhere places at cursor labelOffset
        if (currentSpec) {
          event.preventDefault();
          const clickWorld = screenToWorld(sx, sy);
          const offset = computeSmartDimLabelOffset(
            currentSpec,
            clickWorld,
            maps,
            worldToScreen,
            view.pxPerInch,
          );
          commitSmartDim(currentSpec, offset);
        }
        return;
      }

      // Pure geometric constraint step-by-step picking
      if (isConstraintTool(drawingTool)) {
        const eligible = getEligibleTypesForTool(drawingTool, pendingPicks, maps);
        const hit = hitTestEntity(sx, sy, eligible);
        if (!hit) return;

        const nextPicks = pendingPicks.includes(hit.id)
          ? pendingPicks
          : [...pendingPicks, hit.id];

        const matched = tryMatchConstraintSpec(drawingTool, nextPicks, maps);
        if (matched) {
          applyConstraintSpec(matched);
        } else {
          setPendingPicks(nextPicks);
        }
        return;
      }

      // Select (V) mode: select + start dragging entity or panning empty canvas
      const hit = hitTestEntity(
        sx,
        sy,
        new Set<EntityType>(['point', 'text', 'line', 'circle']),
      );

      if (!hit) {
        svgRef.current?.setPointerCapture(event.pointerId);
        dragRef.current = {
          kind: 'pan',
          pointerId: event.pointerId,
          startScreenX: sx,
          startScreenY: sy,
          startWorldX: 0,
          startWorldY: 0,
          startPanX: view.panX,
          startPanY: view.panY,
          moved: false,
          snapshotPushed: false,
        };
        return;
      }

      // Selection update (Shift toggles multi-select)
      setSelectedDrawingConstraintId(null);
      if (event.shiftKey) {
        const next = selectedSet.has(hit.id)
          ? drawingSelectedIds.filter((id) => id !== hit.id)
          : [...drawingSelectedIds, hit.id];
        setDrawingSelectedIds(next);
        return;
      }

      if (!selectedSet.has(hit.id)) {
        setDrawingSelectedIds([hit.id]);
      }

      const worldStart = screenToWorld(sx, sy);

      if (hit.type === 'text') {
        const textObj = maps.texts.get(hit.id);
        if (!textObj) return;
        svgRef.current?.setPointerCapture(event.pointerId);
        dragRef.current = {
          kind: 'text',
          pointerId: event.pointerId,
          startScreenX: sx,
          startScreenY: sy,
          startWorldX: worldStart.x,
          startWorldY: worldStart.y,
          startPanX: view.panX,
          startPanY: view.panY,
          moved: false,
          snapshotPushed: false,
          textId: textObj.id,
          textStartX: textObj.x,
          textStartY: textObj.y,
        };
        return;
      }

      // Collect points to drag for point / line / circle
      const pointStarts: Array<{ id: string; x: number; y: number }> = [];
      if (hit.type === 'point') {
        const p = maps.points.get(hit.id);
        if (p) pointStarts.push({ id: p.id, x: p.x, y: p.y });
      } else if (hit.type === 'line') {
        const l = maps.lines.get(hit.id);
        if (l) {
          const p1 = maps.points.get(l.p1Id);
          const p2 = maps.points.get(l.p2Id);
          if (p1) pointStarts.push({ id: p1.id, x: p1.x, y: p1.y });
          if (p2) pointStarts.push({ id: p2.id, x: p2.x, y: p2.y });
        }
      } else if (hit.type === 'circle') {
        const c = maps.circles.get(hit.id);
        if (c) {
          const center = maps.points.get(c.centerId);
          if (center) pointStarts.push({ id: center.id, x: center.x, y: center.y });
        }
      }

      if (pointStarts.length > 0) {
        svgRef.current?.setPointerCapture(event.pointerId);
        dragRef.current = {
          kind: 'points',
          pointerId: event.pointerId,
          startScreenX: sx,
          startScreenY: sy,
          startWorldX: worldStart.x,
          startWorldY: worldStart.y,
          startPanX: view.panX,
          startPanY: view.panY,
          moved: false,
          snapshotPushed: false,
          pointStarts,
        };
      }
    },
    [
      addDrawingCircle,
      addDrawingLine,
      addDrawingPoint,
      addDrawingRectangle,
      analyzeExportTargetCached,
      applyConstraintSpec,
      canvasBadgeEdit,
      circleDraft,
      commitSmartDim,
      constructionDrawMode,
      dimCircleMode,
      dimTwoLineMode,
      drawing,
      drawingSelectedIds,
      drawingTool,
      flashStatus,
      hitTestEntity,
      lengthVarValueByName,
      lineChain,
      maps,
      pendingPicks,
      planarRegions,
      rectDraft,
      screenToWorld,
      selectedSet,
      setDrawingSelectedIds,
      setSelectedDrawingConstraintId,
      snapScreenPoint,
      spaceHeld,
      view.panX,
      view.panY,
      view.pxPerInch,
      worldToScreen,
    ],
  );

  // Pointer move: update cursor readout, hover state, or active pan/drag
  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      const { sx, sy } = getRelativePointer(event);
      const drag = dragRef.current;

      if (drag && drag.pointerId === event.pointerId) {
        const distPx = Math.hypot(
          sx - drag.startScreenX,
          sy - drag.startScreenY,
        );
        if (distPx > 3) {
          drag.moved = true;
        }

        if (drag.kind === 'pan') {
          if (drag.moved) {
            const dxWorld = (sx - drag.startScreenX) / view.pxPerInch;
            const dyWorld = (sy - drag.startScreenY) / view.pxPerInch;
            setView((prev) => ({
              ...prev,
              panX: drag.startPanX - dxWorld,
              panY: drag.startPanY + dyWorld,
            }));
          }
          return;
        }

        if (drag.kind === 'points' && drag.pointStarts && drag.moved) {
          if (!drag.snapshotPushed) {
            pushDrawingSnapshot();
            drag.snapshotPushed = true;
          }
          const worldNow = screenToWorld(sx, sy);
          let dx = worldNow.x - drag.startWorldX;
          let dy = worldNow.y - drag.startWorldY;
          if (
            drawing.gridSnap.enabled &&
            drawing.gridSnap.step > 0 &&
            drag.pointStarts.length === 1
          ) {
            const step = drawing.gridSnap.step;
            const tx = Math.round((drag.pointStarts[0].x + dx) / step) * step;
            const ty = Math.round((drag.pointStarts[0].y + dy) / step) * step;
            dx = tx - drag.pointStarts[0].x;
            dy = ty - drag.pointStarts[0].y;
          }
          dragDrawingPoints(
            drag.pointStarts.map((ps) => ({
              pointId: ps.id,
              x: ps.x + dx,
              y: ps.y + dy,
            })),
            false,
          );
          setCursorWorld(worldNow);
          return;
        }

        if (
          drag.kind === 'text' &&
          drag.textId &&
          drag.textStartX !== undefined &&
          drag.textStartY !== undefined &&
          drag.moved
        ) {
          const worldNow = screenToWorld(sx, sy);
          const nx = drag.textStartX + (worldNow.x - drag.startWorldX);
          const ny = drag.textStartY + (worldNow.y - drag.startWorldY);
          setDragTextPreview({ id: drag.textId, x: nx, y: ny });
          setCursorWorld(worldNow);
          return;
        }

        if (drag.kind === 'badge' && drag.badgeConstraintId && drag.moved) {
          if (!drag.snapshotPushed) {
            svgRef.current?.setPointerCapture(event.pointerId);
            pushDrawingSnapshot();
            drag.snapshotPushed = true;
            setDraggingBadgeId(drag.badgeConstraintId);
          }
          const worldNow = screenToWorld(sx, sy);
          const nextDx =
            (drag.badgeStartOffsetX ?? 0) + (worldNow.x - drag.startWorldX);
          const nextDy =
            (drag.badgeStartOffsetY ?? 0) + (worldNow.y - drag.startWorldY);
          setDrawingConstraintLabelOffset(
            drag.badgeConstraintId,
            { dx: nextDx, dy: nextDy },
            false,
          );
          setCursorWorld(worldNow);
          return;
        }
        return;
      }

      // Passive hover / snap feedback
      if (drawingTool === 'pocket') {
        const raw = screenToWorld(sx, sy);
        setCursorWorld(raw);
        setSnappedPointId(null);
        setSnappedLine(null);
        setHoveredEntityId(null);
        const region = findPlanarRegionAtPoint(planarRegions, raw.x, raw.y);
        setHoveredPocketRegion(region);
        return;
      }

      if (drawingTool === 'export') {
        const raw = screenToWorld(sx, sy);
        setCursorWorld(raw);
        setSnappedPointId(null);
        setSnappedLine(null);
        setHoveredEntityId(null);
        const target = hitTestDrawingExportTarget(drawing, raw.x, raw.y);
        if (!target) {
          setHoveredExport(null);
        } else {
          const analysis = analyzeExportTargetCached(target);
          setHoveredExport({ target, analysis });
        }
        return;
      }

      const isDrawingCreation =
        drawingTool === 'point' ||
        drawingTool === 'line' ||
        drawingTool === 'circle' ||
        drawingTool === 'rectangle' ||
        drawingTool === 'text';

      if (isDrawingCreation) {
        const allowLineSnap = drawingTool !== 'text';
        const snap = snapScreenPoint(sx, sy, {
          allowLineSnap,
          chainOrigin: drawingTool === 'line' ? lineChain : null,
        });
        setCursorWorld({ x: snap.x, y: snap.y });
        setSnappedPointId(drawingTool === 'text' ? null : snap.pointId);
        setSnappedLine(
          allowLineSnap && snap.lineId
            ? { lineId: snap.lineId, x: snap.x, y: snap.y }
            : null,
        );
        setHoveredEntityId(null);
      } else {
        const raw = screenToWorld(sx, sy);
        setCursorWorld(raw);
        setSnappedPointId(null);
        setSnappedLine(null);
        const eligible = getEligibleTypesForTool(drawingTool, pendingPicks, maps);
        const hit = hitTestEntity(sx, sy, eligible);
        setHoveredEntityId(hit ? hit.id : null);
      }
    },
    [
      analyzeExportTargetCached,
      dragDrawingPoints,
      drawing,
      drawing.gridSnap.enabled,
      drawing.gridSnap.step,
      drawingTool,
      hitTestEntity,
      lineChain,
      maps,
      pendingPicks,
      planarRegions,
      pushDrawingSnapshot,
      screenToWorld,
      setDrawingConstraintLabelOffset,
      snapScreenPoint,
      view.pxPerInch,
    ],
  );

  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;

      if (svgRef.current?.hasPointerCapture(event.pointerId)) {
        svgRef.current.releasePointerCapture(event.pointerId);
      }

      if (drag.kind === 'pan' && drag.moved) {
        const v = viewRef.current;
        setDrawingCamera({
          panX: v.panX,
          panY: v.panY,
          zoom: v.pxPerInch,
        });
      } else if (drag.kind === 'pan' && !drag.moved && event.button === 0) {
        // Click on empty canvas in Select mode clears selection
        if (drawingTool === 'select') {
          if (drawingSelectedIds.length > 0) {
            setDrawingSelectedIds([]);
          }
          if (selectedDrawingConstraintId !== null) {
            setSelectedDrawingConstraintId(null);
          }
        }
      }

      if (drag.kind === 'text' && drag.textId && drag.moved && dragTextPreview) {
        updateDrawingText(drag.textId, {
          x: dragTextPreview.x,
          y: dragTextPreview.y,
        });
      }

      if (drag.kind === 'badge' && drag.badgeConstraintId) {
        if (drag.moved) {
          suppressNextBadgeClickRef.current = true;
          window.setTimeout(() => {
            suppressNextBadgeClickRef.current = false;
          }, 0);
        } else {
          setSelectedDrawingConstraintId(drag.badgeConstraintId);
          if (drawingSelectedIds.length > 0) {
            setDrawingSelectedIds([]);
          }
        }
      }

      setDraggingBadgeId(null);
      setDragTextPreview(null);
      dragRef.current = null;
    },
    [
      dragTextPreview,
      drawingSelectedIds.length,
      drawingTool,
      selectedDrawingConstraintId,
      setDrawingCamera,
      setDrawingSelectedIds,
      setSelectedDrawingConstraintId,
      updateDrawingText,
    ],
  );

  // Double-click: finish polyline chain in Line tool (stay in Line tool), or edit text in Select mode
  const handleDoubleClick = useCallback(
    (event: ReactMouseEvent<SVGSVGElement>) => {
      if (drawingTool === 'line') {
        if (lineChain) {
          setLineChain(null);
        }
        lastLineClickRef.current = null;
        return;
      }
      if (drawingTool === 'select') {
        const { sx, sy } = getRelativePointer(event);
        const hit = hitTestEntity(sx, sy, new Set<EntityType>(['text']));
        if (hit && hit.type === 'text') {
          const textObj = maps.texts.get(hit.id);
          if (textObj) {
            textCommittedRef.current = false;
            setTextEdit({
              mode: 'edit',
              textId: textObj.id,
              worldX: textObj.x,
              worldY: textObj.y,
              draft: textObj.text,
            });
          }
        }
      }
    },
    [drawingTool, hitTestEntity, lineChain, maps.texts],
  );

  // Commit inline canvas text input
  const commitTextEdit = useCallback(() => {
    if (!textEdit || textCommittedRef.current) return;
    textCommittedRef.current = true;
    const trimmed = textEdit.draft.trim();
    if (textEdit.mode === 'create') {
      if (trimmed.length > 0) {
        const created = addDrawingText(textEdit.worldX, textEdit.worldY, trimmed);
        setSelectedDrawingConstraintId(null);
        setDrawingSelectedIds([created.id]);
      }
    } else if (textEdit.textId && trimmed.length > 0) {
      updateDrawingText(textEdit.textId, trimmed);
    }
    setTextEdit(null);
  }, [
    addDrawingText,
    setDrawingSelectedIds,
    setSelectedDrawingConstraintId,
    textEdit,
    updateDrawingText,
  ]);

  // Sidebar inline value edit
  const startSidebarValueEdit = useCallback(
    (c: DrawingConstraint) => {
      if (!isMeasurableConstraintKind(c.kind)) return;
      const liveVal = evaluateConstraintValue(drawing, c) ?? c.value ?? 0;
      sidebarEditCommittedRef.current = false;
      setSidebarEditId(c.id);
      setSidebarEditDraft(
        c.kind === 'angle'
          ? formatDrawingAngle(liveVal)
          : isExactFractionInch(liveVal, 16)
            ? formatInches(liveVal, 16)
            : formatDecimalInches(liveVal, 3),
      );
      setSidebarEditError(false);
    },
    [drawing],
  );

  const commitSidebarValueEdit = useCallback(
    (c: DrawingConstraint) => {
      if (sidebarEditCommittedRef.current) return;
      const parsed = parseConstraintValueInput(c.kind, sidebarEditDraft);
      if (parsed === null) {
        setSidebarEditError(true);
        return;
      }
      sidebarEditCommittedRef.current = true;
      if (c.driven) {
        toggleDrawingConstraintDriven(c.id);
      }
      updateDrawingConstraintValue(c.id, parsed);
      setSidebarEditId(null);
      setSidebarEditError(false);
    },
    [
      sidebarEditDraft,
      toggleDrawingConstraintDriven,
      updateDrawingConstraintValue,
    ],
  );

  // Canvas badge inline value edit
  const startCanvasBadgeEdit = useCallback(
    (c: DrawingConstraint, screenX: number, screenY: number) => {
      openCanvasBadgeEditor(drawing, c, screenX, screenY);
    },
    [drawing, openCanvasBadgeEditor],
  );

  const commitCanvasBadgeEdit = useCallback(
    (fromBlur = false) => {
      if (!canvasBadgeEdit || canvasBadgeCommittedRef.current) return;
      const c = drawing.constraints.find(
        (cn) => cn.id === canvasBadgeEdit.constraintId,
      );
      if (!c) {
        setCanvasBadgeEdit(null);
        return;
      }
      if (
        fromBlur &&
        !c.driven &&
        canvasBadgeEdit.draft.trim() === canvasBadgeEdit.initialDraft.trim()
      ) {
        canvasBadgeCommittedRef.current = true;
        setCanvasBadgeEdit(null);
        return;
      }
      const parsed = parseConstraintValueInput(c.kind, canvasBadgeEdit.draft);
      if (parsed === null) {
        setCanvasBadgeEdit((prev) => (prev ? { ...prev, error: true } : null));
        return;
      }
      canvasBadgeCommittedRef.current = true;
      const currentVal = evaluateConstraintValue(drawing, c);
      const unchanged =
        !c.driven &&
        currentVal !== null &&
        Math.abs(parsed - currentVal) < 1e-7 &&
        c.value !== undefined &&
        Math.abs(parsed - c.value) < 1e-7;
      if (!unchanged) {
        if (c.driven) {
          toggleDrawingConstraintDriven(c.id);
        }
        updateDrawingConstraintValue(c.id, parsed);
      }
      setCanvasBadgeEdit(null);
    },
    [
      canvasBadgeEdit,
      drawing,
      toggleDrawingConstraintDriven,
      updateDrawingConstraintValue,
    ],
  );

  // Adaptive grid lines calculation
  const gridRender = useMemo(() => {
    const { minorStep, majorStep } = computeAdaptiveGrid(view.pxPerInch);
    const minWorldX = view.panX - viewportSize.width / 2 / view.pxPerInch;
    const maxWorldX = view.panX + viewportSize.width / 2 / view.pxPerInch;
    const minWorldY = view.panY - viewportSize.height / 2 / view.pxPerInch;
    const maxWorldY = view.panY + viewportSize.height / 2 / view.pxPerInch;

    const minorV: number[] = [];
    const majorV: Array<{ sx: number; label: string }> = [];
    const startX = Math.floor(minWorldX / minorStep) * minorStep;
    const maxLines = 220;

    let count = 0;
    for (let wx = startX; wx <= maxWorldX + minorStep * 0.5 && count < maxLines; wx += minorStep) {
      count += 1;
      const sx = viewportSize.width / 2 + (wx - view.panX) * view.pxPerInch;
      const isZero = Math.abs(wx) < minorStep * 1e-3;
      if (isZero) continue;
      const ratio = wx / majorStep;
      const isMajor = Math.abs(ratio - Math.round(ratio)) < 1e-3;
      if (isMajor) {
        majorV.push({ sx, label: formatAxisTick(wx) });
      } else {
        minorV.push(sx);
      }
    }

    const minorH: number[] = [];
    const majorH: Array<{ sy: number; label: string }> = [];
    const startY = Math.floor(minWorldY / minorStep) * minorStep;
    count = 0;
    for (let wy = startY; wy <= maxWorldY + minorStep * 0.5 && count < maxLines; wy += minorStep) {
      count += 1;
      const sy = viewportSize.height / 2 - (wy - view.panY) * view.pxPerInch;
      const isZero = Math.abs(wy) < minorStep * 1e-3;
      if (isZero) continue;
      const ratio = wy / majorStep;
      const isMajor = Math.abs(ratio - Math.round(ratio)) < 1e-3;
      if (isMajor) {
        majorH.push({ sy, label: formatAxisTick(wy) });
      } else {
        minorH.push(sy);
      }
    }

    const originScreen = worldToScreen(0, 0);
    return { minorStep, majorStep, minorV, majorV, minorH, majorH, originScreen };
  }, [view, viewportSize, worldToScreen]);

  // Shared helper to compute visual placement & geometry for a constraint or live preview
  const buildConstraintVisual = useCallback(
    (
      c: DrawingConstraint,
      placeBadge: (
        bx: number,
        by: number,
        badgeW: number,
        lockPos: boolean,
      ) => { x: number; y: number },
    ) => {
      const isConflicted = conflictedSet.has(c.id);
      const isDriven = Boolean(c.driven);
      const isHovered = drawingHoveredConstraintId === c.id;
      const isSelected = selectedDrawingConstraintId === c.id;
      const color = isConflicted
        ? '#EF4444'
        : isDriven
          ? '#38BDF8'
          : '#E08E45';
      const markerKey = isConflicted ? 'red' : isDriven ? 'cyan' : 'amber';
      const badgeBg = isConflicted
        ? '#2F1518'
        : isDriven
          ? '#0F2533'
          : '#2B2014';
      const textColor = isConflicted
        ? '#FECACA'
        : isDriven
          ? '#BAE6FD'
          : '#FDE6C4';

      const offWorldX =
        c.labelOffset && Number.isFinite(c.labelOffset.dx)
          ? c.labelOffset.dx
          : 0;
      const offWorldY =
        c.labelOffset && Number.isFinite(c.labelOffset.dy)
          ? c.labelOffset.dy
          : 0;
      const offWorldDist = Math.hypot(offWorldX, offWorldY);
      const hasCustomOffset = offWorldDist > 1e-6;
      const offSx = offWorldX * view.pxPerInch;
      const offSy = -offWorldY * view.pxPerInch;

      const liveVal = evaluateConstraintValue(drawing, c);
      const meta = CONSTRAINT_META_MAP.get(c.kind);
      const measurable = isMeasurableConstraintKind(c.kind);
      const formatted =
        measurable && liveVal !== null
          ? formatConstraintDisplay(c.kind, liveVal)
          : null;
      const varName = c.name?.trim() || null;
      const displayLabel = formatted
        ? varName
          ? `${varName}: ${formatted.primary}`
          : formatted.primary
        : meta?.glyph ?? c.kind;
      const entityTagsStr = c.entityIds
        .map((id) => entityTagMap.get(id) ?? id.slice(0, 4))
        .join(' · ');
      const labelTitle = meta?.label ?? c.kind;
      const entitySuffix = entityTagsStr ? ` (${entityTagsStr})` : '';
      const tooltip = formatted
        ? `${varName ? `${varName} · ` : ''}${labelTitle}${entitySuffix}: ${formatted.exactTooltip} — Drag to move · Double-click to edit`
        : `${labelTitle}${entitySuffix} — Drag to move`;
      const estBadgeW = measurable
        ? Math.max(44, displayLabel.length * 7.2 + 14)
        : 22;

      // 1. Length / 2-Point Distance dimension line
      if (
        c.kind === 'length' ||
        (c.kind === 'distance' &&
          c.entityIds.length >= 2 &&
          maps.points.has(c.entityIds[0]) &&
          maps.points.has(c.entityIds[1]))
      ) {
        let p1: DrawingPoint | undefined;
        let p2: DrawingPoint | undefined;
        if (c.kind === 'length' && c.entityIds.length === 1) {
          const l = maps.lines.get(c.entityIds[0]);
          if (l) {
            p1 = maps.points.get(l.p1Id);
            p2 = maps.points.get(l.p2Id);
          }
        } else {
          p1 = maps.points.get(c.entityIds[0]);
          p2 = maps.points.get(c.entityIds[1]);
        }
        if (p1 && p2) {
          const s1 = worldToScreen(p1.x, p1.y);
          const s2 = worldToScreen(p2.x, p2.y);
          const dx = s2.x - s1.x;
          const dy = s2.y - s1.y;
          const segLen = Math.hypot(dx, dy);
          let ux = 1;
          let uy = 0;
          let nx = 0;
          let ny = -1;
          if (segLen > 1) {
            ux = dx / segLen;
            uy = dy / segLen;
            nx = -dy / segLen;
            ny = dx / segLen;
            if (Math.abs(ny) >= Math.abs(nx)) {
              if (ny > 0) {
                nx = -nx;
                ny = -ny;
              }
            } else if (nx < 0) {
              nx = -nx;
              ny = -ny;
            }
          }
          const baseOffset = isDriven ? 42 : 26;
          const normalDelta = offSx * nx + offSy * ny;
          const dimOffset = baseOffset + normalDelta;
          const o1x = s1.x + nx * dimOffset;
          const o1y = s1.y + ny * dimOffset;
          const o2x = s2.x + nx * dimOffset;
          const o2y = s2.y + ny * dimOffset;
          const overshoot =
            Math.abs(dimOffset) >= 2 ? (dimOffset >= 0 ? 5 : -5) : 0;
          const baseMidX = (s1.x + s2.x) * 0.5 + nx * baseOffset;
          const baseMidY = (s1.y + s2.y) * 0.5 + ny * baseOffset;
          const badgePos = placeBadge(
            baseMidX + offSx,
            baseMidY + offSy,
            estBadgeW,
            hasCustomOffset,
          );
          const tAlong = (badgePos.x - o1x) * ux + (badgePos.y - o1y) * uy;
          const tailLine =
            tAlong < -4
              ? { x1: o1x, y1: o1y, x2: badgePos.x, y2: badgePos.y }
              : tAlong > segLen + 4
                ? { x1: o2x, y1: o2y, x2: badgePos.x, y2: badgePos.y }
                : null;
          return {
            c,
            visualKind: 'linear-dim' as const,
            color,
            markerKey,
            badgeBg,
            textColor,
            displayLabel,
            tooltip,
            isHovered,
            isSelected,
            isDriven,
            isConflicted,
            measurable,
            badgePos,
            s1,
            s2,
            o1: { x: o1x, y: o1y },
            o2: { x: o2x, y: o2y },
            ext1: {
              x: s1.x + nx * (dimOffset + overshoot),
              y: s1.y + ny * (dimOffset + overshoot),
            },
            ext2: {
              x: s2.x + nx * (dimOffset + overshoot),
              y: s2.y + ny * (dimOffset + overshoot),
            },
            tailLine,
            showArrows: segLen >= 28,
          };
        }
      }

      // 2. Point-to-Line & Line-to-Line Distance leader
      if (c.kind === 'distance') {
        const ptLine = resolvePointAndLine(maps, c.entityIds);
        if (ptLine) {
          const projW = projectPointOntoLine(
            ptLine.point,
            ptLine.p1,
            ptLine.p2,
          );
          const s1 = worldToScreen(ptLine.point.x, ptLine.point.y);
          const s2 = worldToScreen(projW.x, projW.y);
          const segLen = Math.hypot(s2.x - s1.x, s2.y - s1.y);
          const sA = worldToScreen(ptLine.p1.x, ptLine.p1.y);
          const sB = worldToScreen(ptLine.p2.x, ptLine.p2.y);
          const lineLenS = Math.hypot(sB.x - sA.x, sB.y - sA.y);
          const tx = lineLenS > 1e-6 ? (sB.x - sA.x) / lineLenS : 1;
          const ty = lineLenS > 1e-6 ? (sB.y - sA.y) / lineLenS : 0;
          const slide = offSx * tx + offSy * ty;
          const o1 = { x: s1.x + tx * slide, y: s1.y + ty * slide };
          const o2 = { x: s2.x + tx * slide, y: s2.y + ty * slide };
          const slideOvershoot =
            Math.abs(slide) > 2 ? (slide >= 0 ? 5 : -5) : 0;
          const ext1 =
            Math.abs(slide) > 2
              ? {
                  x1: s1.x,
                  y1: s1.y,
                  x2: o1.x + tx * slideOvershoot,
                  y2: o1.y + ty * slideOvershoot,
                }
              : null;
          const ext2 =
            Math.abs(slide) > 2
              ? {
                  x1: s2.x,
                  y1: s2.y,
                  x2: o2.x + tx * slideOvershoot,
                  y2: o2.y + ty * slideOvershoot,
                }
              : null;
          const badgePos = placeBadge(
            (s1.x + s2.x) * 0.5 + offSx,
            (s1.y + s2.y) * 0.5 + offSy,
            estBadgeW,
            hasCustomOffset,
          );
          const sxDir = segLen > 1 ? (s2.x - s1.x) / segLen : 0;
          const syDir = segLen > 1 ? (s2.y - s1.y) / segLen : 1;
          const tSpan =
            (badgePos.x - o1.x) * sxDir + (badgePos.y - o1.y) * syDir;
          const tailLine =
            segLen > 1 && tSpan < -4
              ? { x1: o1.x, y1: o1.y, x2: badgePos.x, y2: badgePos.y }
              : segLen > 1 && tSpan > segLen + 4
                ? { x1: o2.x, y1: o2.y, x2: badgePos.x, y2: badgePos.y }
                : null;
          return {
            c,
            visualKind: 'pt-line-dim' as const,
            color,
            markerKey,
            badgeBg,
            textColor,
            displayLabel,
            tooltip,
            isHovered,
            isSelected,
            isDriven,
            isConflicted,
            measurable,
            badgePos,
            o1,
            o2,
            ext1,
            ext2,
            tailLine,
            showArrows: segLen >= 24,
          };
        }

        if (c.entityIds.length >= 2) {
          const l1 = maps.lines.get(c.entityIds[0]);
          const l2 = maps.lines.get(c.entityIds[1]);
          if (l1 && l2) {
            const a1 = maps.points.get(l1.p1Id);
            const b1 = maps.points.get(l1.p2Id);
            const a2 = maps.points.get(l2.p1Id);
            const b2 = maps.points.get(l2.p2Id);
            if (a1 && b1 && a2 && b2) {
              const mid2 = {
                x: (a2.x + b2.x) * 0.5,
                y: (a2.y + b2.y) * 0.5,
              };
              const dx = b1.x - a1.x;
              const dy = b1.y - a1.y;
              const lenSq = dx * dx + dy * dy;
              const t =
                lenSq > 1e-12
                  ? ((mid2.x - a1.x) * dx + (mid2.y - a1.y) * dy) / lenSq
                  : 0;
              const projW = { x: a1.x + t * dx, y: a1.y + t * dy };
              const s1 = worldToScreen(mid2.x, mid2.y);
              const s2 = worldToScreen(projW.x, projW.y);
              const segLen = Math.hypot(s2.x - s1.x, s2.y - s1.y);

              const sA1 = worldToScreen(a1.x, a1.y);
              const sB1 = worldToScreen(b1.x, b1.y);
              const l1LenS = Math.hypot(sB1.x - sA1.x, sB1.y - sA1.y);
              const ux = l1LenS > 1e-6 ? (sB1.x - sA1.x) / l1LenS : 1;
              const uy = l1LenS > 1e-6 ? (sB1.y - sA1.y) / l1LenS : 0;
              const slide = offSx * ux + offSy * uy;
              const o1 = { x: s1.x + ux * slide, y: s1.y + uy * slide };
              const o2 = { x: s2.x + ux * slide, y: s2.y + uy * slide };
              const tickHalf = 6;
              const tick1 = {
                x1: o1.x - ux * tickHalf,
                y1: o1.y - uy * tickHalf,
                x2: o1.x + ux * tickHalf,
                y2: o1.y + uy * tickHalf,
              };
              const tick2 = {
                x1: o2.x - ux * tickHalf,
                y1: o2.y - uy * tickHalf,
                x2: o2.x + ux * tickHalf,
                y2: o2.y + uy * tickHalf,
              };
              const witness1 =
                Math.abs(slide) > 2
                  ? { x1: s1.x, y1: s1.y, x2: o1.x, y2: o1.y }
                  : null;
              const witness2 =
                Math.abs(slide) > 2
                  ? { x1: s2.x, y1: s2.y, x2: o2.x, y2: o2.y }
                  : null;
              const extLine =
                t < 0
                  ? { x1: sA1.x, y1: sA1.y, x2: s2.x, y2: s2.y }
                  : t > 1
                    ? { x1: sB1.x, y1: sB1.y, x2: s2.x, y2: s2.y }
                    : null;

              const badgePos = placeBadge(
                (s1.x + s2.x) * 0.5 + offSx,
                (s1.y + s2.y) * 0.5 + offSy,
                estBadgeW,
                hasCustomOffset,
              );
              const sxDir = segLen > 1 ? (s2.x - s1.x) / segLen : 0;
              const syDir = segLen > 1 ? (s2.y - s1.y) / segLen : 1;
              const tSpan =
                (badgePos.x - o1.x) * sxDir + (badgePos.y - o1.y) * syDir;
              const tailLine =
                segLen > 1 && tSpan < -4
                  ? { x1: o1.x, y1: o1.y, x2: badgePos.x, y2: badgePos.y }
                  : segLen > 1 && tSpan > segLen + 4
                    ? { x1: o2.x, y1: o2.y, x2: badgePos.x, y2: badgePos.y }
                    : null;
              return {
                c,
                visualKind: 'line-line-dim' as const,
                color,
                markerKey,
                badgeBg,
                textColor,
                displayLabel,
                tooltip,
                isHovered,
                isSelected,
                isDriven,
                isConflicted,
                measurable,
                badgePos,
                o1,
                o2,
                tick1,
                tick2,
                witness1,
                witness2,
                extLine,
                tailLine,
                showArrows: segLen >= 20,
              };
            }
          }
        }
      }

      // 3. Segment-Oriented Angle Arc (strictly between actual segment rays u1 and u2)
      if (c.kind === 'angle' && c.entityIds.length >= 2) {
        const l1 = maps.lines.get(c.entityIds[0]);
        const l2 = maps.lines.get(c.entityIds[1]);
        if (l1 && l2) {
          const a1 = maps.points.get(l1.p1Id);
          const b1 = maps.points.get(l1.p2Id);
          const a2 = maps.points.get(l2.p1Id);
          const b2 = maps.points.get(l2.p2Id);
          if (a1 && b1 && a2 && b2) {
            const rays = resolveSegmentAngleRays(a1, b1, a2, b2);
            if (rays) {
              const vs = worldToScreen(rays.vertex.x, rays.vertex.y);
              const ang1 = Math.atan2(-rays.u1.y, rays.u1.x);
              const ang2 = Math.atan2(-rays.u2.y, rays.u2.x);
              let diff = ang2 - ang1;
              while (diff > Math.PI) diff -= 2 * Math.PI;
              while (diff < -Math.PI) diff += 2 * Math.PI;
              const bisector = ang1 + diff * 0.5;
              const baseArcR = 32;
              const baseBadgeX = vs.x + Math.cos(bisector) * (baseArcR + 20);
              const baseBadgeY = vs.y + Math.sin(bisector) * (baseArcR + 20);
              const badgePos = placeBadge(
                baseBadgeX + offSx,
                baseBadgeY + offSy,
                estBadgeW,
                hasCustomOffset,
              );

              const badgeAng = Math.atan2(
                badgePos.y - vs.y,
                badgePos.x - vs.x,
              );
              let angDelta = badgeAng - bisector;
              while (angDelta > Math.PI) angDelta -= 2 * Math.PI;
              while (angDelta < -Math.PI) angDelta += 2 * Math.PI;
              const distFromVertex = Math.hypot(
                badgePos.x - vs.x,
                badgePos.y - vs.y,
              );
              const inWedge =
                Math.abs(angDelta) <= Math.abs(diff) * 0.5 + 0.2;
              const arcR =
                hasCustomOffset && inWedge
                  ? Math.max(20, Math.min(90, distFromVertex - 18))
                  : baseArcR;

              const startX = vs.x + Math.cos(ang1) * arcR;
              const startY = vs.y + Math.sin(ang1) * arcR;
              const endX = vs.x + Math.cos(ang1 + diff) * arcR;
              const endY = vs.y + Math.sin(ang1 + diff) * arcR;
              const sweepFlag = diff >= 0 ? 1 : 0;
              const arcPath = `M ${startX.toFixed(1)} ${startY.toFixed(1)} A ${arcR.toFixed(1)} ${arcR.toFixed(1)} 0 0 ${sweepFlag} ${endX.toFixed(1)} ${endY.toFixed(1)}`;
              const arcMid = {
                x: vs.x + Math.cos(bisector) * arcR,
                y: vs.y + Math.sin(bisector) * arcR,
              };
              const leaderLine =
                Math.hypot(badgePos.x - arcMid.x, badgePos.y - arcMid.y) > 26
                  ? {
                      x1: arcMid.x,
                      y1: arcMid.y,
                      x2: badgePos.x,
                      y2: badgePos.y,
                    }
                  : null;

              const buildRayExt = (
                pA: DrawingPoint,
                pB: DrawingPoint,
                u: { x: number; y: number },
                ang: number,
              ): { x1: number; y1: number; x2: number; y2: number } | null => {
                const dA =
                  (pA.x - rays.vertex.x) * u.x + (pA.y - rays.vertex.y) * u.y;
                const dB =
                  (pB.x - rays.vertex.x) * u.x + (pB.y - rays.vertex.y) * u.y;
                const minAlong = Math.min(dA, dB);
                const maxAlong = Math.max(dA, dB);
                if (minAlong > 1e-3) {
                  const extLenPx = Math.max(
                    minAlong * view.pxPerInch,
                    arcR + 6,
                  );
                  return {
                    x1: vs.x,
                    y1: vs.y,
                    x2: vs.x + Math.cos(ang) * extLenPx,
                    y2: vs.y + Math.sin(ang) * extLenPx,
                  };
                }
                if (maxAlong * view.pxPerInch < arcR - 1) {
                  const startLenPx = Math.max(0, maxAlong * view.pxPerInch);
                  const extLenPx = arcR + 6;
                  return {
                    x1: vs.x + Math.cos(ang) * startLenPx,
                    y1: vs.y + Math.sin(ang) * startLenPx,
                    x2: vs.x + Math.cos(ang) * extLenPx,
                    y2: vs.y + Math.sin(ang) * extLenPx,
                  };
                }
                return null;
              };

              const ray1Ext = rays.isParallel
                ? null
                : buildRayExt(a1, b1, rays.u1, ang1);
              const ray2Ext = rays.isParallel
                ? null
                : buildRayExt(a2, b2, rays.u2, ang1 + diff);

              return {
                c,
                visualKind: 'angle-arc' as const,
                color,
                markerKey,
                badgeBg,
                textColor,
                displayLabel,
                tooltip,
                isHovered,
                isSelected,
                isDriven,
                isConflicted,
                measurable,
                badgePos,
                ray1Ext,
                ray2Ext,
                arcPath,
                leaderLine,
              };
            }
          }
        }
      }

      // 4. Radius / Diameter leader
      if (c.kind === 'radius' || c.kind === 'diameter') {
        const circle = maps.circles.get(c.entityIds[0]);
        const center = circle ? maps.points.get(circle.centerId) : undefined;
        if (circle && center) {
          const cs = worldToScreen(center.x, center.y);
          const rPx = circle.radius * view.pxPerInch;
          const ang = -Math.PI / 4;
          const rimX = cs.x + Math.cos(ang) * rPx;
          const rimY = cs.y + Math.sin(ang) * rPx;
          const startPt =
            c.kind === 'diameter'
              ? {
                  x: cs.x - Math.cos(ang) * rPx,
                  y: cs.y - Math.sin(ang) * rPx,
                }
              : cs;
          const badgePos = placeBadge(
            rimX + Math.cos(ang) * 20 + offSx,
            rimY + Math.sin(ang) * 20 + offSy,
            estBadgeW,
            hasCustomOffset,
          );
          const leaderLine =
            offWorldDist > 0.3
              ? { x1: rimX, y1: rimY, x2: badgePos.x, y2: badgePos.y }
              : null;
          return {
            c,
            visualKind: 'radial-dim' as const,
            color,
            markerKey,
            badgeBg,
            textColor,
            displayLabel,
            tooltip,
            isHovered,
            isSelected,
            isDriven,
            isConflicted,
            measurable,
            badgePos,
            s1: startPt,
            s2: { x: rimX, y: rimY },
            leaderLine,
            isDiameter: c.kind === 'diameter',
          };
        }
      }

      // 5. Geometric glyph badge
      const anchor = getConstraintAnchor(drawing, c);
      if (!anchor) return null;
      const as = worldToScreen(anchor.x, anchor.y);
      let gx = as.x;
      let gy = as.y;
      if (c.kind === 'horizontal') gy += 15;
      else if (c.kind === 'vertical') gx -= 16;
      else if (c.kind === 'fix') {
        gx += 14;
        gy += 14;
      } else {
        gy -= 14;
      }
      const badgePos = placeBadge(
        gx + offSx,
        gy + offSy,
        estBadgeW,
        hasCustomOffset,
      );
      const leaderLine =
        offWorldDist > 0.3
          ? { x1: as.x, y1: as.y, x2: badgePos.x, y2: badgePos.y }
          : null;
      return {
        c,
        visualKind: 'glyph' as const,
        color,
        markerKey,
        badgeBg,
        textColor,
        displayLabel,
        tooltip,
        isHovered,
        isSelected,
        isDriven,
        isConflicted,
        measurable,
        badgePos,
        leaderLine,
      };
    },
    [
      conflictedSet,
      drawing,
      drawingHoveredConstraintId,
      entityTagMap,
      maps,
      selectedDrawingConstraintId,
      view.pxPerInch,
      worldToScreen,
    ],
  );

  // Precompute visual placement for all canvas constraint badges & dimension lines
  const constraintVisuals = useMemo(() => {
    const placedBadges: Array<{ x: number; y: number; w: number }> = [];
    const placeBadge = (
      bx: number,
      by: number,
      badgeW: number,
      lockPos: boolean,
    ): { x: number; y: number } => {
      if (lockPos) {
        placedBadges.push({ x: bx, y: by, w: badgeW });
        return { x: bx, y: by };
      }
      let x = bx;
      let y = by;
      for (let attempt = 0; attempt < 10; attempt++) {
        const collides = placedBadges.some(
          (p) =>
            Math.abs(p.x - x) < (p.w + badgeW) * 0.5 + 4 &&
            Math.abs(p.y - y) < 22,
        );
        if (!collides) break;
        x += attempt % 2 === 0 ? 18 : -14;
        y -= 22;
      }
      placedBadges.push({ x, y, w: badgeW });
      return { x, y };
    };

    return drawing.constraints
      .map((c) => buildConstraintVisual(c, placeBadge))
      .filter((v): v is NonNullable<typeof v> => v !== null);
  }, [buildConstraintVisual, drawing.constraints]);

  // Active live preview visual for Smart Dimension (`D`) and Measure (`M`) click-to-place
  const smartDimPreviewVisual = useMemo(() => {
    if (!isSmartDimTool(drawingTool)) return null;
    const spec = resolveSmartDimSpec(
      drawingTool,
      pendingPicks,
      maps,
      dimCircleMode,
      dimTwoLineMode,
    );
    if (!spec) return null;
    const labelOffset = cursorWorld
      ? computeSmartDimLabelOffset(
          spec,
          cursorWorld,
          maps,
          worldToScreen,
          view.pxPerInch,
        )
      : undefined;
    const synthetic: DrawingConstraint = {
      id: '__smart-dim-preview__',
      kind: spec.kind,
      entityIds: spec.entityIds,
      ...(spec.driven ? { driven: true } : {}),
      ...(labelOffset ? { labelOffset } : {}),
    };
    return buildConstraintVisual(synthetic, (bx, by) => ({ x: bx, y: by }));
  }, [
    buildConstraintVisual,
    cursorWorld,
    dimCircleMode,
    dimTwoLineMode,
    drawingTool,
    maps,
    pendingPicks,
    view.pxPerInch,
    worldToScreen,
  ]);

  // Active tool contextual hint text
  const activeToolHint = useMemo(() => {
    if (drawingTool === 'point') {
      return 'Point (P): Click canvas to place a point (auto-snaps to lines & grid) · Esc for Select';
    }
    if (drawingTool === 'line') {
      return lineChain
        ? 'Line (S): Click next point (snaps to points & lines) · Enter / double-click to finish chain · Esc for Select'
        : 'Line (S): Click start point (auto-snaps to existing points & lines) · Esc for Select';
    }
    if (drawingTool === 'circle') {
      return circleDraft
        ? 'Circle (C): Click perimeter point to set radius · Esc to cancel'
        : 'Circle (C): Click center point (snaps to points & lines)';
    }
    if (drawingTool === 'rectangle') {
      return rectDraft
        ? 'Rectangle (R): Click opposite corner (adds auto H/V constraints)'
        : 'Rectangle (R): Click first corner';
    }
    if (drawingTool === 'pocket') {
      return 'Pocket (U): Click inside a closed region to tag partial or through cut depth · Esc to cancel';
    }
    if (drawingTool === 'export') {
      return 'Click inside a closed shape to export to Cut Editor · Esc to cancel';
    }
    if (drawingTool === 'text') {
      return 'Text (T): Click canvas to place an annotation · Esc to cancel';
    }
    if (isSmartDimTool(drawingTool)) {
      const label =
        drawingTool === 'dimension' ? 'Dimension (D)' : 'Measure (M)';
      const spec = resolveSmartDimSpec(
        drawingTool,
        pendingPicks,
        maps,
        dimCircleMode,
        dimTwoLineMode,
      );
      if (pendingPicks.length === 1) {
        const t = getEntityType(maps, pendingPicks[0]);
        if (t === 'line') {
          return `${label}: Click empty space to place Length · Click 2nd line/point for Angle or Distance · Enter to place · Esc to cancel`;
        }
        if (t === 'point') {
          return `${label}: Click 2nd point or a line for Distance · Esc to cancel`;
        }
        if (t === 'circle') {
          return dimCircleMode === 'diameter'
            ? `${label}: Click to place Diameter · Press R for Radius · Enter to place · Esc to cancel`
            : `${label}: Click to place Radius · Press R for Diameter · Enter to place · Esc to cancel`;
        }
      }
      if (pendingPicks.length === 2 && spec) {
        const t1 = getEntityType(maps, pendingPicks[0]);
        const t2 = getEntityType(maps, pendingPicks[1]);
        if (t1 === 'line' && t2 === 'line') {
          return spec.kind === 'angle'
            ? `${label}: Click to place Angle · Tab for Distance · Enter to place · Esc to cancel`
            : `${label}: Click to place Distance · Tab for Angle · Enter to place · Esc to cancel`;
        }
        return `${label}: Click to place Distance · Enter to place · Esc to cancel`;
      }
      return drawingTool === 'dimension'
        ? 'Dimension (D): Click a line, circle, or 2 entities (points/lines) to place a driving dimension · Esc to cancel'
        : 'Measure (M): Click a line, circle, or 2 entities (points/lines) to place a cyan measurement · Esc to cancel';
    }
    if (isConstraintTool(drawingTool)) {
      const meta = CONSTRAINT_META_MAP.get(drawingTool);
      if (pendingPicks.length > 0) {
        const firstType = getEntityType(maps, pendingPicks[0]);
        if (drawingTool === 'coincident') {
          return firstType === 'point'
            ? 'Coincident: Pick a 2nd point, a line, or a circle (Esc / Space to cancel)'
            : 'Coincident: Pick a point (Esc / Space to cancel)';
        }
        if (drawingTool === 'midpoint') {
          return firstType === 'point'
            ? 'Midpoint: Pick a line (Esc / Space to cancel)'
            : 'Midpoint: Pick a point (Esc / Space to cancel)';
        }
        return `${meta?.label ?? drawingTool}: Pick next entity (Esc / Space to cancel)`;
      }
      return `${meta?.label ?? drawingTool}: ${meta?.hint ?? 'Pick entities'} (Esc / Space to cancel)`;
    }
    if (drawingConstraintSubmode) {
      return 'Constraint Mode (K): Press a geometric constraint key or click below · Esc / Space to cancel';
    }
    return null;
  }, [
    circleDraft,
    dimCircleMode,
    dimTwoLineMode,
    drawingConstraintSubmode,
    drawingTool,
    lineChain,
    maps,
    pendingPicks,
    pocketPopover,
    rectDraft,
  ]);

  // Selected entity summary for bottom of left sidebar
  const selectedSummary = useMemo(() => {
    if (drawingSelectedIds.length === 0) return null;
    const hasConstructionEligible = drawingSelectedIds.some(
      (id) => maps.lines.has(id) || maps.circles.has(id),
    );
    const allConstruction =
      hasConstructionEligible &&
      drawingSelectedIds.every((id) => {
        const l = maps.lines.get(id);
        if (l) return Boolean(l.construction);
        const ci = maps.circles.get(id);
        if (ci) return Boolean(ci.construction);
        return true;
      });

    if (drawingSelectedIds.length > 1) {
      return {
        title: `${drawingSelectedIds.length} entities selected`,
        detail: 'Shift+Click to add/remove · Press D to dimension, M to measure, or Del to delete',
        hasConstructionEligible,
        allConstruction,
        singleText: null,
      };
    }

    const id = drawingSelectedIds[0];
    const tag = entityTagMap.get(id) ?? id;
    const pt = maps.points.get(id);
    if (pt) {
      return {
        title: `Point ${tag}`,
        detail: `X ${formatInches(pt.x, 32)}, Y ${formatInches(pt.y, 32)}`,
        hasConstructionEligible: false,
        allConstruction: false,
        singleText: null,
      };
    }
    const ln = maps.lines.get(id);
    if (ln) {
      const p1 = maps.points.get(ln.p1Id);
      const p2 = maps.points.get(ln.p2Id);
      const len = p1 && p2 ? Math.hypot(p2.x - p1.x, p2.y - p1.y) : 0;
      return {
        title: `Line ${tag}`,
        detail: `Length ${formatInches(len, 32)}${ln.construction ? ' · Construction' : ''}`,
        hasConstructionEligible: true,
        allConstruction: Boolean(ln.construction),
        singleText: null,
      };
    }
    const ci = maps.circles.get(id);
    if (ci) {
      return {
        title: `Circle ${tag}`,
        detail: `R ${formatInches(ci.radius, 32)} · Ø ${formatInches(ci.radius * 2, 32)}${ci.construction ? ' · Construction' : ''}`,
        hasConstructionEligible: true,
        allConstruction: Boolean(ci.construction),
        singleText: null,
      };
    }
    const tx = maps.texts.get(id);
    if (tx) {
      return {
        title: `Text ${tag}`,
        detail: `X ${formatInches(tx.x, 16)}, Y ${formatInches(tx.y, 16)}`,
        hasConstructionEligible: false,
        allConstruction: false,
        singleText: tx,
      };
    }
    return null;
  }, [drawingSelectedIds, entityTagMap, maps]);

  // Helper to format entity tags on a sidebar constraint row
  const formatConstraintEntities = (c: DrawingConstraint): string =>
    c.entityIds.map((id) => entityTagMap.get(id) ?? id.slice(0, 4)).join(' · ');

  const cursorClass = draggingBadgeId
    ? 'cursor-grabbing'
    : spaceHeld
      ? 'cursor-grab'
      : drawingTool === 'select' && !drawingConstraintSubmode
        ? 'cursor-default'
        : 'cursor-crosshair';

  const textEditScreenPos = textEdit
    ? worldToScreen(textEdit.worldX, textEdit.worldY)
    : null;

  const pocketPopoverScreenPos = pocketPopover
    ? worldToScreen(
        pocketPopover.centroidWorld.x,
        pocketPopover.centroidWorld.y,
      )
    : null;

  const handleApplyPocketPopover = useCallback(() => {
    if (!pocketPopover) return;
    if (pocketPopover.mode === 'through') {
      setDrawingRegionDepth(pocketPopover.edgeIds, 'through');
      flashStatus('Tagged region depth: Through');
      setPocketPopover(null);
      return;
    }

    if (pocketPopover.varName) {
      const liveVal = lengthVarValueByName.get(pocketPopover.varName);
      if (liveVal !== undefined && liveVal > 0) {
        setDrawingRegionDepth(
          pocketPopover.edgeIds,
          liveVal,
          pocketPopover.varName,
        );
        flashStatus(
          `Tagged pocket depth: ${pocketPopover.varName} (${formatInches(liveVal, 16)})`,
        );
        setPocketPopover(null);
        return;
      }
    }

    const parsed = tryParseLength(pocketPopover.depthDraft);
    if (!parsed.ok || !Number.isFinite(parsed.value) || parsed.value <= 0) {
      setPocketPopover((prev) =>
        prev
          ? {
              ...prev,
              error: 'Enter a positive depth (e.g. 3/8" or 0.5")',
            }
          : null,
      );
      return;
    }

    setDrawingRegionDepth(pocketPopover.edgeIds, parsed.value);
    flashStatus(`Tagged pocket depth: ${formatInches(parsed.value, 16)}`);
    setPocketPopover(null);
  }, [
    flashStatus,
    lengthVarValueByName,
    pocketPopover,
    setDrawingRegionDepth,
  ]);

  const handleRemovePocketPopover = useCallback(() => {
    if (!pocketPopover?.existingId) return;
    removeDrawingRegionDepth(pocketPopover.existingId);
    flashStatus('Removed pocket depth tag');
    setPocketPopover(null);
  }, [flashStatus, pocketPopover, removeDrawingRegionDepth]);

  return (
    <div
      data-testid="drawing-workspace"
      className="flex h-full w-full overflow-hidden bg-[#181B20] text-[#E6E8EC] select-none"
    >
      {/* Left Sidebar (~300px) — Constraints & Measurements */}
      <aside
        aria-label="Constraints and Measurements"
        data-testid="drawing-sidebar"
        className="flex w-[300px] shrink-0 flex-col border-r border-[#2E3440] bg-[#20242B]"
      >
        {/* Sidebar Header: Title, Solver Status Pill & Undo/Redo */}
        <div className="flex shrink-0 flex-col gap-2 border-b border-[#2E3440] px-3.5 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold tracking-wide text-[#E6E8EC] uppercase">
              Constraints &amp; Measures
            </h2>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="drawing-undo"
                onClick={undoDrawing}
                disabled={pastCount === 0}
                title="Undo (Ctrl+Z)"
                aria-label="Undo drawing"
                className="flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-[#2E3440] bg-[#181B20] text-[#E6E8EC] transition-colors hover:border-[#E08E45] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M4.5 5H9.5A3 3 0 0 1 9.5 11H6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  <path d="M6.2 3L3.8 5L6.2 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              <button
                type="button"
                data-testid="drawing-redo"
                onClick={redoDrawing}
                disabled={futureCount === 0}
                title="Redo (Ctrl+Shift+Z)"
                aria-label="Redo drawing"
                className="flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-[#2E3440] bg-[#181B20] text-[#E6E8EC] transition-colors hover:border-[#E08E45] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M9.5 5H4.5A3 3 0 0 0 4.5 11H8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  <path d="M7.8 3L10.2 5L7.8 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            {drawingSolve.status === 'solved' ? (
              <span
                data-testid="drawing-solver-status"
                className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                Solved
              </span>
            ) : (
              <span
                data-testid="drawing-solver-status"
                className="inline-flex items-center gap-1.5 rounded-full border border-[#EF4444]/50 bg-[#EF4444]/15 px-2.5 py-0.5 text-[11px] font-semibold text-red-300"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[#EF4444]" />
                Conflict ({drawingSolve.conflictedIds.length})
              </span>
            )}

            <span className="font-mono text-[10.5px] text-[#9AA2B1]">
              {drawing.lines.length}L · {drawing.circles.length}C ·{' '}
              {drawing.constraints.length}Cn
            </span>
          </div>
        </div>

        {/* Scrollable Constraints & Measurements List */}
        <div
          data-testid="drawing-constraints-list"
          className="min-h-0 flex-1 overflow-y-auto px-2 py-2"
        >
          {drawing.constraints.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[#2E3440] bg-[#181B20]/60 px-3 py-5 text-center text-[11px] leading-relaxed text-[#9AA2B1]">
              <p className="font-medium text-[#CBD5E1]">No constraints yet</p>
              <p className="mt-1">
                Sketch geometry on the canvas, then press{' '}
                <span className="text-[#F2C97D]">Dimension (D)</span>,{' '}
                <span className="text-[#38BDF8]">Measure (M)</span>, or{' '}
                <span className="text-[#F2C97D]">Constraint (K)</span> below.
              </p>
            </div>
          ) : (
            <ul className="space-y-1.5">
              {drawing.constraints.map((c) => {
                const isHovered = drawingHoveredConstraintId === c.id;
                const isSelectedConstraint = selectedDrawingConstraintId === c.id;
                const isConflicted = conflictedSet.has(c.id);
                const isDriven = Boolean(c.driven);
                const measurable = isMeasurableConstraintKind(c.kind);
                const liveVal = evaluateConstraintValue(drawing, c);
                const formatted =
                  measurable && liveVal !== null
                    ? formatConstraintDisplay(c.kind, liveVal)
                    : null;
                const meta = CONSTRAINT_META_MAP.get(c.kind);
                const isEditing = sidebarEditId === c.id;

                const badgeClasses = isConflicted
                  ? 'border-[#EF4444]/60 bg-[#EF4444]/15 text-red-300'
                  : isDriven
                    ? 'border-[#38BDF8]/50 bg-[#38BDF8]/15 text-[#7DD3FC]'
                    : 'border-[#E08E45]/50 bg-[#E08E45]/15 text-[#F2C97D]';

                const badgeText = isConflicted
                  ? 'Conflict'
                  : isDriven
                    ? 'Measure'
                    : 'Constraint';

                const rowHighlightClasses = isHovered
                  ? isConflicted
                    ? 'border-[#EF4444] bg-[#EF4444]/15 ring-1 ring-[#EF4444]/60'
                    : isDriven
                      ? 'border-[#38BDF8] bg-[#38BDF8]/15 ring-1 ring-[#38BDF8]/60'
                      : 'border-[#E08E45] bg-[#E08E45]/15 ring-1 ring-[#E08E45]/60'
                  : isSelectedConstraint
                    ? isConflicted
                      ? 'border-[#EF4444]/90 bg-[#EF4444]/12 ring-1 ring-[#EF4444]/45'
                      : isDriven
                        ? 'border-[#38BDF8]/85 bg-[#38BDF8]/12 ring-1 ring-[#38BDF8]/45'
                        : 'border-[#E08E45]/85 bg-[#E08E45]/12 ring-1 ring-[#E08E45]/45'
                    : 'border-[#2E3440] bg-[#181B20]/85 hover:border-[#454E5E]';

                return (
                  <li
                    key={c.id}
                    data-testid={`drawing-constraint-row-${c.id}`}
                    data-highlighted={isHovered ? 'true' : 'false'}
                    data-selected={isSelectedConstraint ? 'true' : 'false'}
                    onMouseEnter={() => setDrawingHoveredConstraintId(c.id)}
                    onMouseLeave={() => setDrawingHoveredConstraintId(null)}
                    onClick={() => {
                      setSelectedDrawingConstraintId(c.id);
                      if (drawingSelectedIds.length > 0) {
                        setDrawingSelectedIds([]);
                      }
                    }}
                    className={`cursor-pointer rounded-lg border px-2.5 py-2 transition-colors ${rowHighlightClasses}`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={`shrink-0 rounded border px-1.5 py-px text-[9.5px] font-semibold tracking-wide uppercase ${badgeClasses}`}
                        >
                          {badgeText}
                        </span>
                        <span className="truncate text-[11.5px] font-semibold text-[#E6E8EC]">
                          {meta?.label ?? c.kind}
                        </span>
                        {c.name && (
                          <span
                            data-testid={`drawing-constraint-var-badge-${c.id}`}
                            title={`Cut Editor variable: ${c.name}`}
                            className="shrink-0 rounded border border-[#93C5FD]/45 bg-[#93C5FD]/15 px-1.5 py-px font-mono text-[10px] font-semibold text-[#BFDBFE]"
                          >
                            {c.name}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {measurable && (
                          <button
                            type="button"
                            data-testid={`drawing-constraint-toggle-driven-${c.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleDrawingConstraintDriven(c.id);
                            }}
                            title={
                              isDriven
                                ? 'Switch to Driving Constraint (amber)'
                                : 'Switch to Non-Driving Measurement (cyan)'
                            }
                            className={`cursor-pointer rounded border px-1.5 py-px text-[9.5px] font-medium transition-colors ${
                              isDriven
                                ? 'border-[#38BDF8]/50 bg-[#38BDF8]/15 text-[#7DD3FC] hover:bg-[#38BDF8]/25'
                                : 'border-[#E08E45]/50 bg-[#E08E45]/15 text-[#F2C97D] hover:bg-[#E08E45]/25'
                            }`}
                          >
                            {isDriven ? 'Drive' : 'Meas'}
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid={`drawing-constraint-delete-${c.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteDrawingConstraint(c.id);
                          }}
                          aria-label={`Delete ${meta?.label ?? c.kind} constraint`}
                          title="Delete constraint"
                          className="flex h-5 w-5 cursor-pointer items-center justify-center rounded text-xs text-[#9AA2B1] transition-colors hover:bg-[#2E3440] hover:text-rose-300"
                        >
                          ×
                        </button>
                      </div>
                    </div>

                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-[10.5px] text-[#9AA2B1]">
                        {formatConstraintEntities(c)}
                      </span>

                      {measurable && (
                        <div className="shrink-0">
                          {isEditing ? (
                            <input
                              type="text"
                              autoFocus
                              data-testid="drawing-constraint-value-input"
                              aria-label={`Edit ${meta?.label ?? c.kind} value`}
                              value={sidebarEditDraft}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => {
                                setSidebarEditDraft(e.target.value);
                                setSidebarEditError(false);
                              }}
                              onBlur={() => commitSidebarValueEdit(c)}
                              onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  commitSidebarValueEdit(c);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setSidebarEditId(null);
                                  setSidebarEditError(false);
                                }
                              }}
                              className={`w-24 rounded bg-[#14171C] px-1.5 py-0.5 text-right font-mono text-[11px] text-[#E6E8EC] ring-1 focus:outline-none ${
                                sidebarEditError
                                  ? 'ring-rose-500'
                                  : 'ring-[#E08E45]'
                              }`}
                            />
                          ) : (
                            <button
                              type="button"
                              data-testid={`drawing-constraint-value-${c.id}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                startSidebarValueEdit(c);
                              }}
                              title={
                                formatted
                                  ? `${formatted.exactTooltip} — Click to edit`
                                  : 'Click to edit dimension value'
                              }
                              className={`cursor-pointer rounded px-1.5 py-0.5 font-mono text-[11.5px] font-semibold transition-colors ${
                                isConflicted
                                  ? 'bg-[#EF4444]/15 text-red-200 hover:bg-[#EF4444]/25'
                                  : isDriven
                                    ? 'bg-[#38BDF8]/10 text-[#7DD3FC] hover:bg-[#38BDF8]/20'
                                    : 'bg-[#E08E45]/10 text-[#F2C97D] hover:bg-[#E08E45]/25'
                              }`}
                            >
                              {formatted ? (
                                <span className="inline-flex items-baseline gap-1">
                                  <span>{formatted.primary}</span>
                                  {formatted.decimalSecondary && (
                                    <span className="text-[10px] font-normal opacity-75">
                                      {formatted.decimalSecondary}
                                    </span>
                                  )}
                                </span>
                              ) : (
                                '—'
                              )}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Bottom Compact Selected Entity / Constraint Section */}
        <div
          data-testid="drawing-selected-panel"
          className="shrink-0 border-t border-[#2E3440] bg-[#181B20]/90 px-3.5 py-2.5"
        >
          <div className="text-[10px] font-semibold tracking-wider text-[#9AA2B1] uppercase">
            Selection
          </div>
          {selectedConstraint ? (
            (() => {
              const meta = CONSTRAINT_META_MAP.get(selectedConstraint.kind);
              const measurable = isMeasurableConstraintKind(
                selectedConstraint.kind,
              );
              const liveVal = measurable
                ? evaluateConstraintValue(drawing, selectedConstraint)
                : null;
              const formatted =
                measurable && liveVal !== null
                  ? formatConstraintDisplay(selectedConstraint.kind, liveVal)
                  : null;
              return (
                <div className="mt-1.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-[#E6E8EC]">
                          {meta?.label ?? selectedConstraint.kind}{' '}
                          {selectedConstraint.driven ? 'Measure' : 'Constraint'}
                        </span>
                      </div>
                      <div className="truncate font-mono text-[10.5px] text-[#9AA2B1]">
                        {formatConstraintEntities(selectedConstraint)}
                        {formatted ? ` · ${formatted.exactTooltip}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid="drawing-delete-selected-constraint"
                      onClick={() =>
                        deleteDrawingConstraint(selectedConstraint.id)
                      }
                      title="Delete constraint"
                      className="shrink-0 cursor-pointer rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-300 transition-colors hover:bg-rose-500/20"
                    >
                      Delete
                    </button>
                  </div>

                  {measurable ? (
                    <div>
                      <label
                        htmlFor="drawing-constraint-name-input"
                        className="block text-[10.5px] font-medium text-[#9AA2B1]"
                      >
                        Variable Name (Cut Editor)
                      </label>
                      <div className="mt-1 flex items-center gap-1.5">
                        <input
                          id="drawing-constraint-name-input"
                          type="text"
                          data-testid="drawing-constraint-name-input"
                          aria-label="Variable Name (Cut Editor)"
                          aria-invalid={Boolean(activeConstraintNameError)}
                          placeholder="e.g. brace_len"
                          spellCheck={false}
                          autoComplete="off"
                          value={constraintNameDraft}
                          onChange={(e) => {
                            setConstraintNameDraft(e.target.value);
                            setConstraintNameError(null);
                          }}
                          onBlur={() => {
                            if (skipNameBlurCommitRef.current) {
                              skipNameBlurCommitRef.current = false;
                              return;
                            }
                            commitConstraintName();
                          }}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              if (commitConstraintName()) {
                                skipNameBlurCommitRef.current = true;
                                e.currentTarget.blur();
                              }
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              skipNameBlurCommitRef.current = true;
                              setConstraintNameDraft(
                                selectedConstraint.name ?? '',
                              );
                              setConstraintNameError(null);
                              e.currentTarget.blur();
                            }
                          }}
                          className={`min-w-0 flex-1 rounded bg-[#20242B] px-2 py-1 font-mono text-xs text-[#E6E8EC] ring-1 focus:outline-none ${
                            activeConstraintNameError
                              ? 'ring-[#EF4444] focus:ring-[#EF4444]'
                              : 'ring-[#2E3440] focus:ring-[#E08E45]'
                          }`}
                        />
                        {(selectedConstraint.name ||
                          constraintNameDraft.trim().length > 0) && (
                          <button
                            type="button"
                            data-testid="drawing-constraint-name-clear"
                            title="Clear variable name"
                            aria-label="Clear variable name"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              setDrawingConstraintName(
                                selectedConstraint.id,
                                undefined,
                              );
                              setConstraintNameDraft('');
                              setConstraintNameError(null);
                            }}
                            className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded border border-[#2E3440] bg-[#20242B] text-xs text-[#9AA2B1] transition-colors hover:border-rose-500/60 hover:text-rose-300"
                          >
                            ×
                          </button>
                        )}
                      </div>
                      {activeConstraintNameError && (
                        <p
                          role="alert"
                          data-testid="drawing-constraint-name-error"
                          className="mt-1 text-[10.5px] leading-snug font-medium text-rose-400"
                        >
                          {activeConstraintNameError}
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="text-[10.5px] text-[#7B8494]">
                      Geometric constraint · Only dimensional constraints can be
                      named as Cut Editor variables.
                    </p>
                  )}
                </div>
              );
            })()
          ) : !selectedSummary ? (
            <p className="mt-1 text-[11px] text-[#7B8494]">
              Nothing selected · Click geometry in Select (V) or a constraint
              above
            </p>
          ) : (
            <div className="mt-1.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-[#E6E8EC]">
                    {selectedSummary.title}
                  </div>
                  <div className="truncate font-mono text-[10.5px] text-[#9AA2B1]">
                    {selectedSummary.detail}
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="drawing-delete-selected"
                  onClick={deleteSelectedDrawingEntities}
                  title="Delete selected (Del)"
                  className="shrink-0 cursor-pointer rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-300 transition-colors hover:bg-rose-500/20"
                >
                  Delete
                </button>
              </div>

              {selectedSummary.hasConstructionEligible && (
                <button
                  type="button"
                  data-testid="drawing-selected-construction-toggle"
                  aria-pressed={selectedSummary.allConstruction}
                  onClick={handleToggleConstruction}
                  className={`flex w-full cursor-pointer items-center justify-between rounded border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    selectedSummary.allConstruction
                      ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#BAE6FD]'
                      : 'border-[#2E3440] bg-[#20242B] text-[#E6E8EC] hover:border-[#454E5E]'
                  }`}
                >
                  <span>Construction (Dashed)</span>
                  <kbd className="inline-flex translate-y-[1px] items-center justify-center rounded bg-[#181B20] px-1 py-[2px] font-mono text-[10px] leading-none text-[#9AA2B1]">
                    Q
                  </kbd>
                </button>
              )}

              {selectedSummary.singleText && (
                <div>
                  <label
                    htmlFor="selected-drawing-text-input"
                    className="block text-[10.5px] text-[#9AA2B1]"
                  >
                    Annotation Text
                  </label>
                  <input
                    id="selected-drawing-text-input"
                    type="text"
                    aria-label="Selected text content"
                    value={selectedTextDraft}
                    onChange={(e) => setSelectedTextDraft(e.target.value)}
                    onBlur={() => {
                      const trimmed = selectedTextDraft.trim();
                      if (
                        selectedSummary.singleText &&
                        trimmed &&
                        trimmed !== selectedSummary.singleText.text
                      ) {
                        updateDrawingText(selectedSummary.singleText.id, trimmed);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        const trimmed = selectedTextDraft.trim();
                        if (selectedSummary.singleText && trimmed) {
                          updateDrawingText(
                            selectedSummary.singleText.id,
                            trimmed,
                          );
                        }
                        e.currentTarget.blur();
                      }
                    }}
                    className="mt-1 w-full rounded bg-[#20242B] px-2 py-1 text-xs text-[#E6E8EC] ring-1 ring-[#2E3440] focus:ring-[#E08E45] focus:outline-none"
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </aside>

      {/* Main Zoomable 2D SVG Canvas */}
      <div
        ref={canvasContainerRef}
        className="relative flex-1 overflow-hidden bg-[#14171C]"
      >
        <svg
          ref={svgRef}
          data-testid="drawing-canvas"
          width={viewportSize.width}
          height={viewportSize.height}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={() => {
            setDraggingBadgeId(null);
            setDragTextPreview(null);
            dragRef.current = null;
          }}
          onPointerLeave={() => {
            setCursorWorld(null);
            setHoveredEntityId(null);
            setHoveredPocketRegion(null);
            if (!exportModalTarget && !exportErrorDialog) {
              setHoveredExport(null);
            }
            setSnappedPointId(null);
            setSnappedLine(null);
          }}
          onDoubleClick={handleDoubleClick}
          onContextMenu={(e) => e.preventDefault()}
          className={`block h-full w-full touch-none ${cursorClass}`}
        >
          <defs>
            <marker
              id="dim-arrow-amber-end"
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 0 1 L 8 4 L 0 7 z" fill="#E08E45" />
            </marker>
            <marker
              id="dim-arrow-amber-start"
              viewBox="0 0 8 8"
              refX="1"
              refY="4"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 8 1 L 0 4 L 8 7 z" fill="#E08E45" />
            </marker>
            <marker
              id="dim-arrow-cyan-end"
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 0 1 L 8 4 L 0 7 z" fill="#38BDF8" />
            </marker>
            <marker
              id="dim-arrow-cyan-start"
              viewBox="0 0 8 8"
              refX="1"
              refY="4"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 8 1 L 0 4 L 8 7 z" fill="#38BDF8" />
            </marker>
            <marker
              id="dim-arrow-red-end"
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 0 1 L 8 4 L 0 7 z" fill="#EF4444" />
            </marker>
            <marker
              id="dim-arrow-red-start"
              viewBox="0 0 8 8"
              refX="1"
              refY="4"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 8 1 L 0 4 L 8 7 z" fill="#EF4444" />
            </marker>
            <pattern
              id="pocket-hatch-partial"
              width="8"
              height="8"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="8"
                stroke="#E08E45"
                strokeOpacity="0.48"
                strokeWidth="1.6"
              />
            </pattern>
            <pattern
              id="pocket-hatch-through"
              width="8"
              height="8"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(-45)"
            >
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="8"
                stroke="#38BDF8"
                strokeOpacity="0.48"
                strokeWidth="1.6"
              />
            </pattern>
          </defs>

          {/* Adaptive World-Inch Grid */}
          <g pointerEvents="none">
            {gridRender.minorV.map((sx, idx) => (
              <line
                key={`mv-${idx}`}
                x1={sx}
                y1={0}
                x2={sx}
                y2={viewportSize.height}
                stroke="#1E232C"
                strokeWidth={1}
              />
            ))}
            {gridRender.minorH.map((sy, idx) => (
              <line
                key={`mh-${idx}`}
                x1={0}
                y1={sy}
                x2={viewportSize.width}
                y2={sy}
                stroke="#1E232C"
                strokeWidth={1}
              />
            ))}
            {gridRender.majorV.map((item, idx) => (
              <g key={`Mjv-${idx}`}>
                <line
                  x1={item.sx}
                  y1={0}
                  x2={item.sx}
                  y2={viewportSize.height}
                  stroke="#29303D"
                  strokeWidth={1}
                />
                <text
                  x={item.sx + 4}
                  y={Math.max(
                    16,
                    Math.min(
                      viewportSize.height - 86,
                      gridRender.originScreen.y - 6,
                    ),
                  )}
                  fill="#5A6475"
                  fontSize="10"
                  fontFamily="ui-monospace, monospace"
                >
                  {item.label}
                </text>
              </g>
            ))}
            {gridRender.majorH.map((item, idx) => (
              <g key={`Mjh-${idx}`}>
                <line
                  x1={0}
                  y1={item.sy}
                  x2={viewportSize.width}
                  y2={item.sy}
                  stroke="#29303D"
                  strokeWidth={1}
                />
                <text
                  x={Math.max(
                    8,
                    Math.min(
                      viewportSize.width - 42,
                      gridRender.originScreen.x + 6,
                    ),
                  )}
                  y={item.sy - 4}
                  fill="#5A6475"
                  fontSize="10"
                  fontFamily="ui-monospace, monospace"
                >
                  {item.label}
                </text>
              </g>
            ))}

            {/* Origin X & Y Axes */}
            <line
              x1={0}
              y1={gridRender.originScreen.y}
              x2={viewportSize.width}
              y2={gridRender.originScreen.y}
              stroke="#6B3A3E"
              strokeWidth={1.4}
            />
            <line
              x1={gridRender.originScreen.x}
              y1={0}
              x2={gridRender.originScreen.x}
              y2={viewportSize.height}
              stroke="#2E5E4E"
              strokeWidth={1.4}
            />
            <circle
              cx={gridRender.originScreen.x}
              cy={gridRender.originScreen.y}
              r={3}
              fill="#6A7485"
            />
          </g>

          {/* Hatched Pocket Depth Region Fills (rendered beneath geometry lines) */}
          {taggedPocketRegions.length > 0 && (
            <g pointerEvents="none" data-testid="drawing-pocket-regions">
              {taggedPocketRegions.map((item) => {
                const isThrough = item.depth === 'through';
                const pointsAttr = item.region.polygon
                  .map((p) => {
                    const s = worldToScreen(p.x, p.y);
                    return `${s.x.toFixed(1)},${s.y.toFixed(1)}`;
                  })
                  .join(' ');
                return (
                  <polygon
                    key={item.id}
                    data-testid={`drawing-pocket-region-${item.id}`}
                    points={pointsAttr}
                    fill={
                      isThrough
                        ? 'url(#pocket-hatch-through)'
                        : 'url(#pocket-hatch-partial)'
                    }
                    stroke={isThrough ? '#38BDF8' : '#E08E45'}
                    strokeOpacity={0.55}
                    strokeWidth={1.2}
                    strokeDasharray="4 2"
                    strokeLinejoin="round"
                  />
                );
              })}
            </g>
          )}

          {/* Lines */}
          <g pointerEvents="none">
            {drawing.lines.map((line) => {
              const p1 = maps.points.get(line.p1Id);
              const p2 = maps.points.get(line.p2Id);
              if (!p1 || !p2) return null;
              const s1 = worldToScreen(p1.x, p1.y);
              const s2 = worldToScreen(p2.x, p2.y);
              const isSelected = selectedSet.has(line.id);
              const isPending = pendingPickSet.has(line.id);
              const isHoveredEntity = hoveredEntityId === line.id;
              const isLineSnapped = snappedLine?.lineId === line.id;
              const isConstraintHighlighted = highlightedEntityIds.has(line.id);

              const stroke = isConstraintHighlighted
                ? highlightColor
                : isPending
                  ? '#38BDF8'
                  : isLineSnapped
                    ? '#7DD3FC'
                    : isSelected
                      ? '#E08E45'
                      : isHoveredEntity
                        ? '#F2C97D'
                        : line.construction
                          ? '#6B7A90'
                          : '#E6E8EC';

              const strokeWidth = isConstraintHighlighted
                ? 3.2
                : isSelected || isPending || isLineSnapped
                  ? 2.8
                  : line.construction
                    ? 1.5
                    : 2;

              return (
                <g
                  key={line.id}
                  data-testid={`drawing-line-${line.id}`}
                  data-highlighted={isConstraintHighlighted ? 'true' : 'false'}
                >
                  {isConstraintHighlighted && (
                    <line
                      x1={s1.x}
                      y1={s1.y}
                      x2={s2.x}
                      y2={s2.y}
                      stroke={highlightColor}
                      strokeWidth={9}
                      strokeOpacity={0.28}
                      strokeLinecap="round"
                    />
                  )}
                  {isLineSnapped && !isConstraintHighlighted && (
                    <line
                      x1={s1.x}
                      y1={s1.y}
                      x2={s2.x}
                      y2={s2.y}
                      stroke="#38BDF8"
                      strokeWidth={7}
                      strokeOpacity={0.22}
                      strokeLinecap="round"
                    />
                  )}
                  <line
                    x1={s1.x}
                    y1={s1.y}
                    x2={s2.x}
                    y2={s2.y}
                    stroke={stroke}
                    strokeWidth={strokeWidth}
                    strokeDasharray={line.construction ? '6 4' : undefined}
                    strokeLinecap="round"
                  />
                </g>
              );
            })}
          </g>

          {/* Circles */}
          <g pointerEvents="none">
            {drawing.circles.map((circle) => {
              const center = maps.points.get(circle.centerId);
              if (!center) return null;
              const cs = worldToScreen(center.x, center.y);
              const rPx = circle.radius * view.pxPerInch;
              const isSelected = selectedSet.has(circle.id);
              const isPending = pendingPickSet.has(circle.id);
              const isHoveredEntity = hoveredEntityId === circle.id;
              const isConstraintHighlighted = highlightedEntityIds.has(circle.id);

              const stroke = isConstraintHighlighted
                ? highlightColor
                : isPending
                  ? '#38BDF8'
                  : isSelected
                    ? '#E08E45'
                    : isHoveredEntity
                      ? '#F2C97D'
                      : circle.construction
                        ? '#6B7A90'
                        : '#E6E8EC';

              const strokeWidth = isConstraintHighlighted
                ? 3.2
                : isSelected || isPending
                  ? 2.8
                  : circle.construction
                    ? 1.5
                    : 2;

              return (
                <g
                  key={circle.id}
                  data-testid={`drawing-circle-${circle.id}`}
                  data-highlighted={isConstraintHighlighted ? 'true' : 'false'}
                >
                  {isConstraintHighlighted && (
                    <circle
                      cx={cs.x}
                      cy={cs.y}
                      r={rPx}
                      fill="none"
                      stroke={highlightColor}
                      strokeWidth={9}
                      strokeOpacity={0.28}
                    />
                  )}
                  <circle
                    cx={cs.x}
                    cy={cs.y}
                    r={rPx}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={strokeWidth}
                    strokeDasharray={circle.construction ? '6 4' : undefined}
                  />
                </g>
              );
            })}
          </g>

          {/* Points */}
          <g pointerEvents="none">
            {drawing.points.map((pt) => {
              const ps = worldToScreen(pt.x, pt.y);
              const isSelected = selectedSet.has(pt.id);
              const isPending = pendingPickSet.has(pt.id);
              const isHoveredEntity = hoveredEntityId === pt.id;
              const isSnapped = snappedPointId === pt.id;
              const isConstraintHighlighted = highlightedEntityIds.has(pt.id);

              const fill = isConstraintHighlighted
                ? highlightColor
                : isPending
                  ? '#38BDF8'
                  : isSelected
                    ? '#E08E45'
                    : isHoveredEntity
                      ? '#F2C97D'
                      : '#CBD5E1';

              return (
                <g
                  key={pt.id}
                  data-testid={`drawing-point-${pt.id}`}
                  data-highlighted={isConstraintHighlighted ? 'true' : 'false'}
                >
                  {isConstraintHighlighted && (
                    <circle
                      cx={ps.x}
                      cy={ps.y}
                      r={10}
                      fill={highlightColor}
                      fillOpacity={0.25}
                      stroke={highlightColor}
                      strokeWidth={1.5}
                    />
                  )}
                  {isSnapped && (
                    <circle
                      cx={ps.x}
                      cy={ps.y}
                      r={9}
                      fill="none"
                      stroke="#38BDF8"
                      strokeWidth={2}
                      strokeDasharray="3 2"
                    />
                  )}
                  <circle
                    cx={ps.x}
                    cy={ps.y}
                    r={isSelected || isPending || isConstraintHighlighted ? 4.8 : 3.4}
                    fill={fill}
                    stroke="#14171C"
                    strokeWidth={1.2}
                  />
                </g>
              );
            })}
          </g>

          {/* On-Line Snap Indicator (diamond target glyph at projected point) */}
          {snappedLine && (() => {
            const sp = worldToScreen(snappedLine.x, snappedLine.y);
            const r = 6.5;
            return (
              <g
                pointerEvents="none"
                data-testid="drawing-line-snap-indicator"
                transform={`translate(${sp.x}, ${sp.y})`}
              >
                <polygon
                  points={`0,${-r} ${r},0 0,${r} ${-r},0`}
                  fill="#0F2533"
                  fillOpacity={0.9}
                  stroke="#38BDF8"
                  strokeWidth={1.8}
                />
                <circle cx={0} cy={0} r={2} fill="#7DD3FC" />
              </g>
            );
          })()}

          {/* Text Annotations */}
          <g pointerEvents="none">
            {drawing.texts.map((t) => {
              const tx =
                dragTextPreview && dragTextPreview.id === t.id
                  ? dragTextPreview.x
                  : t.x;
              const ty =
                dragTextPreview && dragTextPreview.id === t.id
                  ? dragTextPreview.y
                  : t.y;
              const ts = worldToScreen(tx, ty);
              const isSelected = selectedSet.has(t.id);
              const isHoveredEntity = hoveredEntityId === t.id;
              return (
                <g key={t.id} data-testid={`drawing-text-${t.id}`}>
                  {(isSelected || isHoveredEntity) && (
                    <rect
                      x={ts.x - 5}
                      y={ts.y - 16}
                      width={Math.max(40, t.text.length * 7.8 + 12)}
                      height={22}
                      rx={4}
                      fill="#E08E45"
                      fillOpacity={0.14}
                      stroke={isSelected ? '#E08E45' : '#F2C97D'}
                      strokeWidth={1}
                    />
                  )}
                  <text
                    x={ts.x}
                    y={ts.y}
                    fill={isSelected ? '#F2C97D' : '#E6E8EC'}
                    fontSize="13"
                    fontWeight="500"
                    fontFamily="ui-sans-serif, system-ui, sans-serif"
                  >
                    {t.text}
                  </text>
                </g>
              );
            })}
          </g>

          {/* Live Rubber-Band Previews (Line, Circle, Rectangle) */}
          {cursorWorld && lineChain && drawingTool === 'line' && (() => {
            const s1 = worldToScreen(lineChain.x, lineChain.y);
            const s2 = worldToScreen(cursorWorld.x, cursorWorld.y);
            const len = Math.hypot(
              cursorWorld.x - lineChain.x,
              cursorWorld.y - lineChain.y,
            );
            const angleDeg =
              (Math.atan2(
                cursorWorld.y - lineChain.y,
                cursorWorld.x - lineChain.x,
              ) *
                180) /
              Math.PI;
            const label = `${formatInches(len, 16)} · ${angleDeg.toFixed(1)}°`;
            return (
              <g pointerEvents="none">
                <line
                  x1={s1.x}
                  y1={s1.y}
                  x2={s2.x}
                  y2={s2.y}
                  stroke="#E08E45"
                  strokeWidth={2}
                  strokeDasharray="6 4"
                />
                <circle cx={s1.x} cy={s1.y} r={4} fill="#E08E45" />
                <circle cx={s2.x} cy={s2.y} r={3.5} fill="#F2C97D" />
                <g transform={`translate(${(s1.x + s2.x) * 0.5}, ${(s1.y + s2.y) * 0.5 - 16})`}>
                  <rect
                    x={-52}
                    y={-11}
                    width={104}
                    height={20}
                    rx={4}
                    fill="#20242B"
                    stroke="#E08E45"
                    strokeWidth={1}
                  />
                  <text
                    x={0}
                    y={3}
                    textAnchor="middle"
                    fill="#FDE6C4"
                    fontSize="10.5"
                    fontFamily="ui-monospace, monospace"
                  >
                    {label}
                  </text>
                </g>
              </g>
            );
          })()}

          {cursorWorld && circleDraft && drawingTool === 'circle' && (() => {
            const cs = worldToScreen(circleDraft.x, circleDraft.y);
            const es = worldToScreen(cursorWorld.x, cursorWorld.y);
            const rWorld = Math.hypot(
              cursorWorld.x - circleDraft.x,
              cursorWorld.y - circleDraft.y,
            );
            const rPx = rWorld * view.pxPerInch;
            const label = `R ${formatInches(rWorld, 16)}`;
            return (
              <g pointerEvents="none">
                <circle
                  cx={cs.x}
                  cy={cs.y}
                  r={rPx}
                  fill="none"
                  stroke="#E08E45"
                  strokeWidth={2}
                  strokeDasharray="6 4"
                />
                <line
                  x1={cs.x}
                  y1={cs.y}
                  x2={es.x}
                  y2={es.y}
                  stroke="#E08E45"
                  strokeWidth={1.2}
                  strokeDasharray="3 3"
                />
                <g transform={`translate(${(cs.x + es.x) * 0.5}, ${(cs.y + es.y) * 0.5 - 14})`}>
                  <rect
                    x={-36}
                    y={-10}
                    width={72}
                    height={19}
                    rx={4}
                    fill="#20242B"
                    stroke="#E08E45"
                    strokeWidth={1}
                  />
                  <text
                    x={0}
                    y={3}
                    textAnchor="middle"
                    fill="#FDE6C4"
                    fontSize="10.5"
                    fontFamily="ui-monospace, monospace"
                  >
                    {label}
                  </text>
                </g>
              </g>
            );
          })()}

          {cursorWorld && rectDraft && drawingTool === 'rectangle' && (() => {
            const s1 = worldToScreen(rectDraft.x, rectDraft.y);
            const s2 = worldToScreen(cursorWorld.x, cursorWorld.y);
            const rx = Math.min(s1.x, s2.x);
            const ry = Math.min(s1.y, s2.y);
            const rw = Math.abs(s2.x - s1.x);
            const rh = Math.abs(s2.y - s1.y);
            const wIn = Math.abs(cursorWorld.x - rectDraft.x);
            const hIn = Math.abs(cursorWorld.y - rectDraft.y);
            const label = `${formatInches(wIn, 16)} × ${formatInches(hIn, 16)}`;
            return (
              <g pointerEvents="none">
                <rect
                  x={rx}
                  y={ry}
                  width={rw}
                  height={rh}
                  fill="#E08E45"
                  fillOpacity={0.07}
                  stroke="#E08E45"
                  strokeWidth={2}
                  strokeDasharray="6 4"
                />
                <g transform={`translate(${rx + rw * 0.5}, ${ry - 14})`}>
                  <rect
                    x={-54}
                    y={-10}
                    width={108}
                    height={19}
                    rx={4}
                    fill="#20242B"
                    stroke="#E08E45"
                    strokeWidth={1}
                  />
                  <text
                    x={0}
                    y={3}
                    textAnchor="middle"
                    fill="#FDE6C4"
                    fontSize="10.5"
                    fontFamily="ui-monospace, monospace"
                  >
                    {label}
                  </text>
                </g>
              </g>
            );
          })()}

          {/* Tagged Pocket Depth Centroid Pills */}
          {taggedPocketRegions.length > 0 && (
            <g pointerEvents="none" data-testid="drawing-pocket-badges">
              {taggedPocketRegions.map((item) => {
                const isThrough = item.depth === 'through';
                const cs = worldToScreen(
                  item.region.centroid.x,
                  item.region.centroid.y,
                );
                const pillW = Math.max(58, item.label.length * 6.8 + 16);
                const pillH = 20;
                return (
                  <g
                    key={item.id}
                    data-testid={`drawing-pocket-badge-${item.id}`}
                    transform={`translate(${cs.x}, ${cs.y})`}
                  >
                    <rect
                      x={-pillW / 2}
                      y={-pillH / 2}
                      width={pillW}
                      height={pillH}
                      rx={10}
                      fill={isThrough ? '#0E2433' : '#2A1F14'}
                      fillOpacity={0.94}
                      stroke={isThrough ? '#38BDF8' : '#E08E45'}
                      strokeWidth={1.15}
                    />
                    <text
                      x={0}
                      y={3.5}
                      textAnchor="middle"
                      fill={isThrough ? '#BAE6FD' : '#FDE6C4'}
                      fontSize="10.5"
                      fontWeight="600"
                      fontFamily="ui-monospace, monospace"
                    >
                      {item.label}
                    </text>
                  </g>
                );
              })}
            </g>
          )}

          {/* Pocket Depth (`U`) Hovered Region Highlight */}
          {drawingTool === 'pocket' && hoveredPocketRegion && (() => {
            const screenPts = hoveredPocketRegion.polygon.map((p) =>
              worldToScreen(p.x, p.y),
            );
            const pointsAttr = screenPts
              .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
              .join(' ');
            const cs = worldToScreen(
              hoveredPocketRegion.centroid.x,
              hoveredPocketRegion.centroid.y,
            );
            const existingTag = taggedPocketRegions.find(
              (item) =>
                getRegionEdgeKey(item.edgeIds) ===
                getRegionEdgeKey(hoveredPocketRegion.edgeIds),
            );
            const label = existingTag
              ? `${existingTag.label} · click to edit`
              : 'Click to set pocket depth';
            const pillW = Math.max(120, label.length * 6.5 + 18);
            const pillH = 22;
            return (
              <g
                data-testid="drawing-pocket-hover-overlay"
                pointerEvents="none"
              >
                <polygon
                  points={pointsAttr}
                  fill="rgba(224,142,69,0.18)"
                  stroke="#E08E45"
                  strokeWidth={2.2}
                  strokeLinejoin="round"
                />
                {!existingTag && (
                  <g transform={`translate(${cs.x}, ${cs.y})`}>
                    <rect
                      x={-pillW / 2}
                      y={-pillH / 2}
                      width={pillW}
                      height={pillH}
                      rx={6}
                      fill="#20242B"
                      fillOpacity={0.95}
                      stroke="#E08E45"
                      strokeWidth={1.2}
                    />
                    <text
                      x={0}
                      y={4}
                      textAnchor="middle"
                      fill="#FDE6C4"
                      fontSize="10.5"
                      fontWeight="600"
                      fontFamily="ui-sans-serif, system-ui, sans-serif"
                    >
                      {label}
                    </text>
                  </g>
                )}
              </g>
            );
          })()}

          {/* Export Mode Hovered Closed Region Overlay */}
          {drawingTool === 'export' && hoveredExport && (() => {
            const { target, analysis } = hoveredExport;
            const isValid = analysis.ok;
            const label = isValid
              ? `${analysis.stockLabel} · ${formatInches(analysis.partLength, 16)} × ${formatInches(analysis.partWidth, 16)}`
              : 'Unsupported · click for details';
            const pillW = Math.max(120, label.length * 6.9 + 18);
            const pillH = 22;

            if (target.kind === 'circle') {
              const cs = worldToScreen(target.center.x, target.center.y);
              const rPx = target.radius * view.pxPerInch;
              return (
                <g
                  data-testid="drawing-export-hover-overlay"
                  data-export-valid="false"
                  pointerEvents="none"
                >
                  <circle
                    cx={cs.x}
                    cy={cs.y}
                    r={rPx}
                    fill="rgba(239,68,68,0.20)"
                    stroke="#EF4444"
                    strokeWidth={2.5}
                    strokeDasharray="6 4"
                  />
                  <g transform={`translate(${cs.x}, ${cs.y})`}>
                    <rect
                      x={-pillW / 2}
                      y={-pillH / 2}
                      width={pillW}
                      height={pillH}
                      rx={6}
                      fill="#2F1518"
                      fillOpacity={0.96}
                      stroke="#EF4444"
                      strokeWidth={1.3}
                    />
                    <text
                      x={0}
                      y={4}
                      textAnchor="middle"
                      fill="#FECACA"
                      fontSize="11"
                      fontWeight="600"
                      fontFamily="ui-sans-serif, system-ui, sans-serif"
                    >
                      {label}
                    </text>
                  </g>
                </g>
              );
            }

            const overlayPoly = isValid ? analysis.polygon : target.region.polygon;
            const screenPts = overlayPoly.map((p) => worldToScreen(p.x, p.y));
            const pointsAttr = screenPts
              .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
              .join(' ');
            const centroidWorld = (() => {
              if (!isValid || overlayPoly.length < 3) return target.region.centroid;
              let sx = 0;
              let sy = 0;
              for (const p of overlayPoly) {
                sx += p.x;
                sy += p.y;
              }
              return { x: sx / overlayPoly.length, y: sy / overlayPoly.length };
            })();
            const centroidScreen = worldToScreen(centroidWorld.x, centroidWorld.y);

            return (
              <g
                data-testid="drawing-export-hover-overlay"
                data-export-valid={isValid ? 'true' : 'false'}
                pointerEvents="none"
              >
                <polygon
                  points={pointsAttr}
                  fill={isValid ? 'rgba(224,142,69,0.22)' : 'rgba(239,68,68,0.20)'}
                  stroke={isValid ? '#E08E45' : '#EF4444'}
                  strokeWidth={2.5}
                  strokeDasharray={isValid ? undefined : '6 4'}
                  strokeLinejoin="round"
                />
                <g transform={`translate(${centroidScreen.x}, ${centroidScreen.y})`}>
                  <rect
                    x={-pillW / 2}
                    y={-pillH / 2}
                    width={pillW}
                    height={pillH}
                    rx={6}
                    fill={isValid ? '#2B2014' : '#2F1518'}
                    fillOpacity={0.96}
                    stroke={isValid ? '#E08E45' : '#EF4444'}
                    strokeWidth={1.3}
                  />
                  <text
                    x={0}
                    y={4}
                    textAnchor="middle"
                    fill={isValid ? '#FDE6C4' : '#FECACA'}
                    fontSize="11"
                    fontWeight="600"
                    fontFamily={
                      isValid
                        ? 'ui-monospace, monospace'
                        : 'ui-sans-serif, system-ui, sans-serif'
                    }
                  >
                    {label}
                  </text>
                </g>
              </g>
            );
          })()}

          {/* Live Smart Dimension (`D`) / Measure (`M`) Click-to-Place Preview */}
          {smartDimPreviewVisual && (() => {
            const vis = smartDimPreviewVisual;
            const {
              color,
              markerKey,
              badgeBg,
              textColor,
              displayLabel,
              isDriven,
              badgePos,
            } = vis;
            const pillW = Math.max(44, displayLabel.length * 7.2 + 14);
            const pillH = 20;
            return (
              <g
                data-testid="drawing-smart-dim-preview"
                data-preview-kind={vis.c.kind}
                pointerEvents="none"
                opacity={0.92}
              >
                {vis.visualKind === 'linear-dim' && (
                  <>
                    <line
                      x1={vis.s1.x}
                      y1={vis.s1.y}
                      x2={vis.ext1.x}
                      y2={vis.ext1.y}
                      stroke={color}
                      strokeWidth={1}
                      strokeOpacity={0.65}
                    />
                    <line
                      x1={vis.s2.x}
                      y1={vis.s2.y}
                      x2={vis.ext2.x}
                      y2={vis.ext2.y}
                      stroke={color}
                      strokeWidth={1}
                      strokeOpacity={0.65}
                    />
                    <line
                      x1={vis.o1.x}
                      y1={vis.o1.y}
                      x2={vis.o2.x}
                      y2={vis.o2.y}
                      stroke={color}
                      strokeWidth={1.5}
                      strokeDasharray={isDriven ? '4 3' : '5 3'}
                      markerStart={
                        vis.showArrows
                          ? `url(#dim-arrow-${markerKey}-start)`
                          : undefined
                      }
                      markerEnd={
                        vis.showArrows
                          ? `url(#dim-arrow-${markerKey}-end)`
                          : undefined
                      }
                    />
                    {vis.tailLine && (
                      <line
                        x1={vis.tailLine.x1}
                        y1={vis.tailLine.y1}
                        x2={vis.tailLine.x2}
                        y2={vis.tailLine.y2}
                        stroke={color}
                        strokeWidth={1}
                        strokeOpacity={0.7}
                        strokeDasharray="3 3"
                      />
                    )}
                  </>
                )}

                {vis.visualKind === 'pt-line-dim' && (
                  <>
                    {vis.ext1 && (
                      <line
                        x1={vis.ext1.x1}
                        y1={vis.ext1.y1}
                        x2={vis.ext1.x2}
                        y2={vis.ext1.y2}
                        stroke={color}
                        strokeWidth={1}
                        strokeOpacity={0.65}
                      />
                    )}
                    {vis.ext2 && (
                      <line
                        x1={vis.ext2.x1}
                        y1={vis.ext2.y1}
                        x2={vis.ext2.x2}
                        y2={vis.ext2.y2}
                        stroke={color}
                        strokeWidth={1}
                        strokeOpacity={0.65}
                      />
                    )}
                    <line
                      x1={vis.o1.x}
                      y1={vis.o1.y}
                      x2={vis.o2.x}
                      y2={vis.o2.y}
                      stroke={color}
                      strokeWidth={1.5}
                      strokeDasharray="4 3"
                      markerStart={
                        vis.showArrows
                          ? `url(#dim-arrow-${markerKey}-start)`
                          : undefined
                      }
                      markerEnd={
                        vis.showArrows
                          ? `url(#dim-arrow-${markerKey}-end)`
                          : undefined
                      }
                    />
                    {vis.tailLine && (
                      <line
                        x1={vis.tailLine.x1}
                        y1={vis.tailLine.y1}
                        x2={vis.tailLine.x2}
                        y2={vis.tailLine.y2}
                        stroke={color}
                        strokeWidth={1}
                        strokeOpacity={0.7}
                        strokeDasharray="3 3"
                      />
                    )}
                  </>
                )}

                {vis.visualKind === 'line-line-dim' && (
                  <>
                    {vis.extLine && (
                      <line
                        x1={vis.extLine.x1}
                        y1={vis.extLine.y1}
                        x2={vis.extLine.x2}
                        y2={vis.extLine.y2}
                        stroke={color}
                        strokeWidth={1}
                        strokeOpacity={0.55}
                        strokeDasharray="3 3"
                      />
                    )}
                    {vis.witness1 && (
                      <line
                        x1={vis.witness1.x1}
                        y1={vis.witness1.y1}
                        x2={vis.witness1.x2}
                        y2={vis.witness1.y2}
                        stroke={color}
                        strokeWidth={1}
                        strokeOpacity={0.6}
                      />
                    )}
                    {vis.witness2 && (
                      <line
                        x1={vis.witness2.x1}
                        y1={vis.witness2.y1}
                        x2={vis.witness2.x2}
                        y2={vis.witness2.y2}
                        stroke={color}
                        strokeWidth={1}
                        strokeOpacity={0.6}
                      />
                    )}
                    <line
                      x1={vis.tick1.x1}
                      y1={vis.tick1.y1}
                      x2={vis.tick1.x2}
                      y2={vis.tick1.y2}
                      stroke={color}
                      strokeWidth={1}
                      strokeOpacity={0.65}
                    />
                    <line
                      x1={vis.tick2.x1}
                      y1={vis.tick2.y1}
                      x2={vis.tick2.x2}
                      y2={vis.tick2.y2}
                      stroke={color}
                      strokeWidth={1}
                      strokeOpacity={0.65}
                    />
                    <line
                      x1={vis.o1.x}
                      y1={vis.o1.y}
                      x2={vis.o2.x}
                      y2={vis.o2.y}
                      stroke={color}
                      strokeWidth={1.5}
                      strokeDasharray="4 3"
                      markerStart={
                        vis.showArrows
                          ? `url(#dim-arrow-${markerKey}-start)`
                          : undefined
                      }
                      markerEnd={
                        vis.showArrows
                          ? `url(#dim-arrow-${markerKey}-end)`
                          : undefined
                      }
                    />
                    {vis.tailLine && (
                      <line
                        x1={vis.tailLine.x1}
                        y1={vis.tailLine.y1}
                        x2={vis.tailLine.x2}
                        y2={vis.tailLine.y2}
                        stroke={color}
                        strokeWidth={1}
                        strokeOpacity={0.7}
                        strokeDasharray="3 3"
                      />
                    )}
                  </>
                )}

                {vis.visualKind === 'angle-arc' && (
                  <>
                    {vis.ray1Ext && (
                      <line
                        x1={vis.ray1Ext.x1}
                        y1={vis.ray1Ext.y1}
                        x2={vis.ray1Ext.x2}
                        y2={vis.ray1Ext.y2}
                        stroke={color}
                        strokeWidth={1}
                        strokeOpacity={0.55}
                        strokeDasharray="3 3"
                      />
                    )}
                    {vis.ray2Ext && (
                      <line
                        x1={vis.ray2Ext.x1}
                        y1={vis.ray2Ext.y1}
                        x2={vis.ray2Ext.x2}
                        y2={vis.ray2Ext.y2}
                        stroke={color}
                        strokeWidth={1}
                        strokeOpacity={0.55}
                        strokeDasharray="3 3"
                      />
                    )}
                    <path
                      d={vis.arcPath}
                      fill="none"
                      stroke={color}
                      strokeWidth={1.5}
                      strokeDasharray="4 3"
                    />
                    {vis.leaderLine && (
                      <line
                        x1={vis.leaderLine.x1}
                        y1={vis.leaderLine.y1}
                        x2={vis.leaderLine.x2}
                        y2={vis.leaderLine.y2}
                        stroke={color}
                        strokeWidth={1}
                        strokeOpacity={0.65}
                        strokeDasharray="3 3"
                      />
                    )}
                  </>
                )}

                {vis.visualKind === 'radial-dim' && (
                  <>
                    <line
                      x1={vis.s1.x}
                      y1={vis.s1.y}
                      x2={vis.s2.x}
                      y2={vis.s2.y}
                      stroke={color}
                      strokeWidth={1.5}
                      strokeDasharray="4 3"
                      markerStart={
                        vis.isDiameter
                          ? `url(#dim-arrow-${markerKey}-start)`
                          : undefined
                      }
                      markerEnd={`url(#dim-arrow-${markerKey}-end)`}
                    />
                    {vis.leaderLine && (
                      <line
                        x1={vis.leaderLine.x1}
                        y1={vis.leaderLine.y1}
                        x2={vis.leaderLine.x2}
                        y2={vis.leaderLine.y2}
                        stroke={color}
                        strokeWidth={1}
                        strokeOpacity={0.65}
                        strokeDasharray="3 3"
                      />
                    )}
                  </>
                )}

                <g transform={`translate(${badgePos.x}, ${badgePos.y})`}>
                  <rect
                    x={-pillW / 2}
                    y={-pillH / 2}
                    width={pillW}
                    height={pillH}
                    rx={4}
                    fill={badgeBg}
                    stroke={color}
                    strokeWidth={1.4}
                    strokeDasharray="3 2"
                  />
                  <text
                    x={0}
                    y={3.5}
                    textAnchor="middle"
                    fill={textColor}
                    fontSize="10.5"
                    fontWeight="600"
                    fontFamily="ui-monospace, monospace"
                  >
                    {displayLabel}
                  </text>
                </g>
              </g>
            );
          })()}

          {/* Canvas Constraint & Measurement Dimension Lines + Badges */}
          <g pointerEvents={badgesPickable ? 'auto' : 'none'}>
            {constraintVisuals.map((vis) => {
              const {
                c,
                color,
                markerKey,
                badgeBg,
                textColor,
                displayLabel,
                isHovered,
                isSelected,
                isDriven,
                measurable,
                badgePos,
              } = vis;
              const pillW = measurable
                ? Math.max(44, displayLabel.length * 7.2 + 14)
                : 22;
              const pillH = measurable ? 20 : 18;
              const strokeW = isHovered ? 2.2 : 1.3;
              const isDraggingThis = draggingBadgeId === c.id;

              return (
                <g
                  key={c.id}
                  pointerEvents={badgesPickable ? 'auto' : 'none'}
                >
                  {/* Dimension lines / arcs / leaders (non-blocking pointerEvents) */}
                  <g pointerEvents="none">
                    {vis.visualKind === 'linear-dim' && (
                      <>
                        <line
                          x1={vis.s1.x}
                          y1={vis.s1.y}
                          x2={vis.ext1.x}
                          y2={vis.ext1.y}
                          stroke={color}
                          strokeWidth={1}
                          strokeOpacity={isHovered ? 0.95 : 0.5}
                        />
                        <line
                          x1={vis.s2.x}
                          y1={vis.s2.y}
                          x2={vis.ext2.x}
                          y2={vis.ext2.y}
                          stroke={color}
                          strokeWidth={1}
                          strokeOpacity={isHovered ? 0.95 : 0.5}
                        />
                        <line
                          x1={vis.o1.x}
                          y1={vis.o1.y}
                          x2={vis.o2.x}
                          y2={vis.o2.y}
                          stroke={color}
                          strokeWidth={strokeW}
                          strokeDasharray={isDriven ? '4 3' : undefined}
                          markerStart={
                            vis.showArrows
                              ? `url(#dim-arrow-${markerKey}-start)`
                              : undefined
                          }
                          markerEnd={
                            vis.showArrows
                              ? `url(#dim-arrow-${markerKey}-end)`
                              : undefined
                          }
                        />
                        {vis.tailLine && (
                          <line
                            x1={vis.tailLine.x1}
                            y1={vis.tailLine.y1}
                            x2={vis.tailLine.x2}
                            y2={vis.tailLine.y2}
                            stroke={color}
                            strokeWidth={1}
                            strokeOpacity={isHovered ? 0.9 : 0.65}
                            strokeDasharray="3 3"
                          />
                        )}
                      </>
                    )}

                    {vis.visualKind === 'pt-line-dim' && (
                      <>
                        {vis.ext1 && (
                          <line
                            x1={vis.ext1.x1}
                            y1={vis.ext1.y1}
                            x2={vis.ext1.x2}
                            y2={vis.ext1.y2}
                            stroke={color}
                            strokeWidth={1}
                            strokeOpacity={isHovered ? 0.95 : 0.5}
                          />
                        )}
                        {vis.ext2 && (
                          <line
                            x1={vis.ext2.x1}
                            y1={vis.ext2.y1}
                            x2={vis.ext2.x2}
                            y2={vis.ext2.y2}
                            stroke={color}
                            strokeWidth={1}
                            strokeOpacity={isHovered ? 0.95 : 0.5}
                          />
                        )}
                        <line
                          x1={vis.o1.x}
                          y1={vis.o1.y}
                          x2={vis.o2.x}
                          y2={vis.o2.y}
                          stroke={color}
                          strokeWidth={strokeW}
                          strokeDasharray="4 3"
                          markerStart={
                            vis.showArrows
                              ? `url(#dim-arrow-${markerKey}-start)`
                              : undefined
                          }
                          markerEnd={
                            vis.showArrows
                              ? `url(#dim-arrow-${markerKey}-end)`
                              : undefined
                          }
                        />
                        {vis.tailLine && (
                          <line
                            x1={vis.tailLine.x1}
                            y1={vis.tailLine.y1}
                            x2={vis.tailLine.x2}
                            y2={vis.tailLine.y2}
                            stroke={color}
                            strokeWidth={1}
                            strokeOpacity={isHovered ? 0.9 : 0.65}
                            strokeDasharray="3 3"
                          />
                        )}
                      </>
                    )}

                    {vis.visualKind === 'line-line-dim' && (
                      <>
                        {vis.extLine && (
                          <line
                            x1={vis.extLine.x1}
                            y1={vis.extLine.y1}
                            x2={vis.extLine.x2}
                            y2={vis.extLine.y2}
                            stroke={color}
                            strokeWidth={1}
                            strokeOpacity={isHovered ? 0.9 : 0.45}
                            strokeDasharray="3 3"
                          />
                        )}
                        {vis.witness1 && (
                          <line
                            x1={vis.witness1.x1}
                            y1={vis.witness1.y1}
                            x2={vis.witness1.x2}
                            y2={vis.witness1.y2}
                            stroke={color}
                            strokeWidth={1}
                            strokeOpacity={isHovered ? 0.9 : 0.5}
                          />
                        )}
                        {vis.witness2 && (
                          <line
                            x1={vis.witness2.x1}
                            y1={vis.witness2.y1}
                            x2={vis.witness2.x2}
                            y2={vis.witness2.y2}
                            stroke={color}
                            strokeWidth={1}
                            strokeOpacity={isHovered ? 0.9 : 0.5}
                          />
                        )}
                        <line
                          x1={vis.tick1.x1}
                          y1={vis.tick1.y1}
                          x2={vis.tick1.x2}
                          y2={vis.tick1.y2}
                          stroke={color}
                          strokeWidth={1}
                          strokeOpacity={isHovered ? 0.95 : 0.55}
                        />
                        <line
                          x1={vis.tick2.x1}
                          y1={vis.tick2.y1}
                          x2={vis.tick2.x2}
                          y2={vis.tick2.y2}
                          stroke={color}
                          strokeWidth={1}
                          strokeOpacity={isHovered ? 0.95 : 0.55}
                        />
                        <line
                          x1={vis.o1.x}
                          y1={vis.o1.y}
                          x2={vis.o2.x}
                          y2={vis.o2.y}
                          stroke={color}
                          strokeWidth={strokeW}
                          strokeDasharray={isDriven ? '4 3' : undefined}
                          markerStart={
                            vis.showArrows
                              ? `url(#dim-arrow-${markerKey}-start)`
                              : undefined
                          }
                          markerEnd={
                            vis.showArrows
                              ? `url(#dim-arrow-${markerKey}-end)`
                              : undefined
                          }
                        />
                        {vis.tailLine && (
                          <line
                            x1={vis.tailLine.x1}
                            y1={vis.tailLine.y1}
                            x2={vis.tailLine.x2}
                            y2={vis.tailLine.y2}
                            stroke={color}
                            strokeWidth={1}
                            strokeOpacity={isHovered ? 0.9 : 0.65}
                            strokeDasharray="3 3"
                          />
                        )}
                      </>
                    )}

                    {vis.visualKind === 'angle-arc' && (
                      <>
                        {vis.ray1Ext && (
                          <line
                            x1={vis.ray1Ext.x1}
                            y1={vis.ray1Ext.y1}
                            x2={vis.ray1Ext.x2}
                            y2={vis.ray1Ext.y2}
                            stroke={color}
                            strokeWidth={1}
                            strokeOpacity={isHovered ? 0.85 : 0.45}
                            strokeDasharray="3 3"
                          />
                        )}
                        {vis.ray2Ext && (
                          <line
                            x1={vis.ray2Ext.x1}
                            y1={vis.ray2Ext.y1}
                            x2={vis.ray2Ext.x2}
                            y2={vis.ray2Ext.y2}
                            stroke={color}
                            strokeWidth={1}
                            strokeOpacity={isHovered ? 0.85 : 0.45}
                            strokeDasharray="3 3"
                          />
                        )}
                        <path
                          d={vis.arcPath}
                          fill="none"
                          stroke={color}
                          strokeWidth={strokeW}
                          strokeDasharray={isDriven ? '4 3' : undefined}
                        />
                        {vis.leaderLine && (
                          <line
                            x1={vis.leaderLine.x1}
                            y1={vis.leaderLine.y1}
                            x2={vis.leaderLine.x2}
                            y2={vis.leaderLine.y2}
                            stroke={color}
                            strokeWidth={1}
                            strokeOpacity={isHovered ? 0.9 : 0.55}
                            strokeDasharray="3 3"
                          />
                        )}
                      </>
                    )}

                    {vis.visualKind === 'radial-dim' && (
                      <>
                        <line
                          x1={vis.s1.x}
                          y1={vis.s1.y}
                          x2={vis.s2.x}
                          y2={vis.s2.y}
                          stroke={color}
                          strokeWidth={strokeW}
                          strokeDasharray={isDriven ? '4 3' : undefined}
                          markerStart={
                            vis.isDiameter
                              ? `url(#dim-arrow-${markerKey}-start)`
                              : undefined
                          }
                          markerEnd={`url(#dim-arrow-${markerKey}-end)`}
                        />
                        {vis.leaderLine && (
                          <line
                            x1={vis.leaderLine.x1}
                            y1={vis.leaderLine.y1}
                            x2={vis.leaderLine.x2}
                            y2={vis.leaderLine.y2}
                            stroke={color}
                            strokeWidth={1}
                            strokeOpacity={isHovered ? 0.9 : 0.55}
                            strokeDasharray="3 3"
                          />
                        )}
                      </>
                    )}

                    {vis.visualKind === 'glyph' && vis.leaderLine && (
                      <line
                        x1={vis.leaderLine.x1}
                        y1={vis.leaderLine.y1}
                        x2={vis.leaderLine.x2}
                        y2={vis.leaderLine.y2}
                        stroke={color}
                        strokeWidth={1}
                        strokeOpacity={isHovered ? 0.9 : 0.55}
                        strokeDasharray="3 3"
                      />
                    )}
                  </g>

                  {/* Interactive Hoverable / Draggable / Double-Clickable Constraint Badge */}
                  <g
                    data-testid={`drawing-constraint-badge-${c.id}`}
                    data-highlighted={isHovered ? 'true' : 'false'}
                    pointerEvents={badgesPickable ? 'auto' : 'none'}
                    style={{ pointerEvents: badgesPickable ? 'auto' : 'none' }}
                    transform={`translate(${badgePos.x}, ${badgePos.y})`}
                    onMouseEnter={() => {
                      if (!badgesPickable) return;
                      setDrawingHoveredConstraintId(c.id);
                    }}
                    onMouseLeave={() => {
                      if (!badgesPickable) return;
                      setDrawingHoveredConstraintId(null);
                    }}
                    onPointerDown={(e) => handleBadgePointerDown(e, c)}
                    onClick={(e) => {
                      if (!badgesPickable) return;
                      e.stopPropagation();
                      if (suppressNextBadgeClickRef.current) {
                        suppressNextBadgeClickRef.current = false;
                        return;
                      }
                      setSelectedDrawingConstraintId(c.id);
                      if (drawingSelectedIds.length > 0) {
                        setDrawingSelectedIds([]);
                      }
                    }}
                    onDoubleClick={(e) => {
                      if (!badgesPickable) return;
                      e.stopPropagation();
                      setSelectedDrawingConstraintId(c.id);
                      if (drawingSelectedIds.length > 0) {
                        setDrawingSelectedIds([]);
                      }
                      if (measurable) {
                        startCanvasBadgeEdit(c, badgePos.x, badgePos.y);
                      }
                    }}
                    className={
                      badgesPickable
                        ? isDraggingThis
                          ? 'cursor-grabbing'
                          : 'cursor-grab'
                        : undefined
                    }
                  >
                    <title>{vis.tooltip}</title>
                    {(isHovered || isSelected) && (
                      <rect
                        x={-pillW / 2 - 3}
                        y={-pillH / 2 - 3}
                        width={pillW + 6}
                        height={pillH + 6}
                        rx={6}
                        fill={color}
                        fillOpacity={isHovered ? 0.28 : 0.16}
                      />
                    )}
                    <rect
                      x={-pillW / 2}
                      y={-pillH / 2}
                      width={pillW}
                      height={pillH}
                      rx={4}
                      fill={badgeBg}
                      stroke={color}
                      strokeWidth={isHovered || isSelected ? 2 : 1.1}
                      strokeDasharray={isDriven ? '3 2' : undefined}
                    />
                    {measurable ? (
                      <text
                        x={0}
                        y={3.5}
                        textAnchor="middle"
                        fill={textColor}
                        fontSize="10.5"
                        fontWeight="600"
                        fontFamily="ui-monospace, monospace"
                        pointerEvents="none"
                      >
                        {displayLabel}
                      </text>
                    ) : (
                      <g
                        pointerEvents="none"
                        data-testid={`drawing-constraint-glyph-${c.kind}`}
                      >
                        <ConstraintGlyphSvg
                          kind={c.kind}
                          size={12}
                          color={textColor}
                          x={-6}
                          y={-6}
                        />
                      </g>
                    )}
                  </g>
                </g>
              );
            })}
          </g>
        </svg>

        {/* Inline HTML Input for Text Creation / Editing on Canvas */}
        {textEdit && textEditScreenPos && (
          <div
            style={{
              left: Math.max(
                12,
                Math.min(viewportSize.width - 210, textEditScreenPos.x),
              ),
              top: Math.max(
                12,
                Math.min(viewportSize.height - 60, textEditScreenPos.y - 18),
              ),
            }}
            className="absolute z-30"
          >
            <input
              type="text"
              autoFocus
              data-testid="drawing-text-input"
              aria-label="Drawing text annotation"
              placeholder="Type label & press Enter"
              value={textEdit.draft}
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onChange={(e) =>
                setTextEdit((prev) =>
                  prev ? { ...prev, draft: e.target.value } : null,
                )
              }
              onBlur={commitTextEdit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitTextEdit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setTextEdit(null);
                }
              }}
              className="w-48 rounded-md border border-[#E08E45] bg-[#20242B] px-2.5 py-1 text-xs text-[#E6E8EC] shadow-xl focus:outline-none"
            />
          </div>
        )}

        {/* Inline HTML Input for Editing a Canvas Dimension Badge */}
        {canvasBadgeEdit && (
          <div
            style={{
              left: Math.max(
                12,
                Math.min(
                  viewportSize.width - 130,
                  canvasBadgeEdit.screenX - 54,
                ),
              ),
              top: Math.max(
                12,
                Math.min(
                  viewportSize.height - 60,
                  canvasBadgeEdit.screenY - 14,
                ),
              ),
            }}
            className="absolute z-30"
          >
            <input
              ref={canvasBadgeInputRef}
              type="text"
              autoFocus
              data-testid="drawing-canvas-value-input"
              aria-label="Edit canvas dimension value"
              value={canvasBadgeEdit.draft}
              onFocus={(e) => e.currentTarget.select()}
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onChange={(e) =>
                setCanvasBadgeEdit((prev) =>
                  prev ? { ...prev, draft: e.target.value, error: false } : null,
                )
              }
              onBlur={() => commitCanvasBadgeEdit(true)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitCanvasBadgeEdit(false);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  canvasBadgeCommittedRef.current = true;
                  setCanvasBadgeEdit(null);
                }
              }}
              className={`w-28 rounded-md border bg-[#20242B] px-2 py-1 text-center font-mono text-xs text-[#E6E8EC] shadow-xl focus:outline-none ${
                canvasBadgeEdit.error ? 'border-rose-500' : 'border-[#E08E45]'
              }`}
            />
          </div>
        )}

        {/* Inline Popover for Pocket Cut Depth (`U`) */}
        {pocketPopover && pocketPopoverScreenPos && (
          <div
            data-testid="pocket-depth-popover"
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') {
                e.preventDefault();
                setPocketPopover(null);
              }
            }}
            style={{
              left: Math.max(
                12,
                Math.min(
                  viewportSize.width - 272,
                  pocketPopoverScreenPos.x - 130,
                ),
              ),
              top: Math.max(
                12,
                Math.min(
                  viewportSize.height - 230,
                  pocketPopoverScreenPos.y + 16,
                ),
              ),
            }}
            className="absolute z-30 w-64 rounded-xl border border-[#2E3440] bg-[#181B20]/98 p-3 text-xs text-[#E6E8EC] shadow-2xl backdrop-blur-xs"
          >
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleApplyPocketPopover();
              }}
              className="space-y-2.5"
            >
              <div className="flex items-center justify-between">
                <span className="text-[11.5px] font-semibold tracking-tight text-[#E6E8EC]">
                  Pocket Cut Depth
                </span>
                <button
                  type="button"
                  onClick={() => setPocketPopover(null)}
                  aria-label="Close pocket depth popover"
                  className="flex h-5 w-5 cursor-pointer items-center justify-center rounded text-sm text-[#9AA2B1] hover:text-[#E6E8EC]"
                >
                  ×
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1 rounded-md border border-[#2E3440] bg-[#14171C] p-0.5 text-[11px]">
                <button
                  type="button"
                  data-testid="pocket-mode-partial"
                  aria-pressed={pocketPopover.mode === 'partial'}
                  onClick={() =>
                    setPocketPopover((prev) =>
                      prev ? { ...prev, mode: 'partial', error: null } : null,
                    )
                  }
                  className={`cursor-pointer rounded py-1 font-medium transition-colors ${
                    pocketPopover.mode === 'partial'
                      ? 'bg-[#E08E45] text-[#181B20]'
                      : 'text-[#9AA2B1] hover:text-[#E6E8EC]'
                  }`}
                >
                  Partial Depth
                </button>
                <button
                  type="button"
                  data-testid="pocket-mode-through"
                  aria-pressed={pocketPopover.mode === 'through'}
                  onClick={() =>
                    setPocketPopover((prev) =>
                      prev ? { ...prev, mode: 'through', error: null } : null,
                    )
                  }
                  className={`cursor-pointer rounded py-1 font-medium transition-colors ${
                    pocketPopover.mode === 'through'
                      ? 'bg-[#38BDF8] text-[#0E1722]'
                      : 'text-[#9AA2B1] hover:text-[#E6E8EC]'
                  }`}
                >
                  Through
                </button>
              </div>

              {pocketPopover.mode === 'partial' ? (
                <div className="space-y-2">
                  <div>
                    <label
                      htmlFor="pocket-depth-input"
                      className="block text-[10.5px] font-medium text-[#9AA2B1]"
                    >
                      Depth (inches)
                    </label>
                    <input
                      ref={pocketInputRef}
                      id="pocket-depth-input"
                      type="text"
                      data-testid="pocket-depth-input"
                      aria-label="Pocket depth in inches"
                      value={pocketPopover.depthDraft}
                      onChange={(e) =>
                        setPocketPopover((prev) =>
                          prev
                            ? {
                                ...prev,
                                depthDraft: e.target.value,
                                varName: '',
                                error: null,
                              }
                            : null,
                        )
                      }
                      placeholder='e.g. 3/8" or 3/4"'
                      className={`mt-1 w-full rounded-md border bg-[#14171C] px-2.5 py-1 font-mono text-xs text-[#E6E8EC] focus:outline-none ${
                        pocketPopover.error
                          ? 'border-rose-500'
                          : 'border-[#2E3440] focus:border-[#E08E45]'
                      }`}
                    />
                  </div>

                  {lengthDrawingVariables.length > 0 && (
                    <div>
                      <label
                        htmlFor="pocket-var-select"
                        className="block text-[10.5px] font-medium text-[#9AA2B1]"
                      >
                        Or bind Drawing variable
                      </label>
                      <select
                        id="pocket-var-select"
                        data-testid="pocket-var-select"
                        aria-label="Bind Drawing variable to pocket depth"
                        value={pocketPopover.varName}
                        onChange={(e) => {
                          const nextVar = e.target.value;
                          const liveVal = nextVar
                            ? lengthVarValueByName.get(nextVar)
                            : undefined;
                          setPocketPopover((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  varName: nextVar,
                                  depthDraft:
                                    liveVal !== undefined
                                      ? isExactFractionInch(liveVal, 16)
                                        ? formatInches(liveVal, 16)
                                        : formatDecimalInches(liveVal, 3)
                                      : prev.depthDraft,
                                  error: null,
                                }
                              : null,
                          );
                        }}
                        className="mt-1 w-full cursor-pointer rounded-md border border-[#2E3440] bg-[#14171C] px-2 py-1 font-mono text-[11px] text-[#E6E8EC] focus:border-[#E08E45] focus:outline-none"
                      >
                        <option value="">Custom depth</option>
                        {lengthDrawingVariables.map((v) => (
                          <option key={v.name} value={v.name}>
                            {v.name} ({formatInches(v.value, 16)})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {pocketPopover.error && (
                    <p
                      role="alert"
                      data-testid="pocket-depth-error"
                      className="text-[10.5px] font-medium text-rose-400"
                    >
                      {pocketPopover.error}
                    </p>
                  )}
                </div>
              ) : (
                <p className="rounded-md border border-[#38BDF8]/30 bg-[#0E2433]/60 px-2.5 py-1.5 text-[11px] text-[#BAE6FD]">
                  Full-thickness cutout through the entire board.
                </p>
              )}

              <div className="flex items-center justify-between gap-1.5 pt-1">
                {pocketPopover.existingId ? (
                  <button
                    type="button"
                    data-testid="pocket-depth-remove"
                    onClick={handleRemovePocketPopover}
                    className="cursor-pointer rounded-md border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[11px] font-medium text-rose-300 transition-colors hover:bg-rose-500/25"
                  >
                    Remove Tag
                  </button>
                ) : (
                  <span />
                )}

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="pocket-depth-cancel"
                    onClick={() => setPocketPopover(null)}
                    className="cursor-pointer rounded-md border border-[#2E3440] bg-[#262B34] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:bg-[#2F3642]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    data-testid="pocket-depth-apply"
                    className="cursor-pointer rounded-md bg-[#E08E45] px-2.5 py-1 text-[11px] font-semibold text-[#181B20] transition-colors hover:bg-[#EA9E59]"
                  >
                    Apply
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}

        {/* Top-Left Contextual Hint Pill + Grid/Cursor Readout */}
        <div className="pointer-events-none absolute top-3 left-3 z-20 flex flex-col items-start gap-2">
          <div className="flex items-center gap-2 rounded-lg border border-[#2E3440] bg-[#20242B]/90 px-2.5 py-1 font-mono text-[11px] text-[#9AA2B1] backdrop-blur-xs">
            <span data-testid="drawing-grid-step-badge" className="text-[#CBD5E1]">
              Grid: {formatInches(gridRender.minorStep, 16)}
            </span>
            <span className="h-3 w-px bg-[#2E3440]" />
            <span data-testid="drawing-cursor-readout">
              {cursorWorld
                ? `X ${formatInches(cursorWorld.x, 16)} · Y ${formatInches(cursorWorld.y, 16)}`
                : 'X 0" · Y 0"'}
            </span>
            {snappedLine && (
              <>
                <span className="h-3 w-px bg-[#2E3440]" />
                <span
                  data-testid="drawing-snap-badge"
                  className="text-[#7DD3FC]"
                >
                  On Line
                </span>
              </>
            )}
          </div>

          {activeToolHint && (
            <div
              data-testid="drawing-tool-hint"
              className="pointer-events-auto flex items-center gap-2 rounded-lg border border-[#E08E45]/50 bg-[#20242B]/95 px-3 py-1.5 text-xs text-[#E6E8EC] shadow-lg backdrop-blur-xs"
            >
              <span>{activeToolHint}</span>
            </div>
          )}

          {statusToast && (
            <div
              data-testid="drawing-status-toast"
              className="rounded-lg border border-[#2E3440] bg-[#20242B]/95 px-3 py-1 text-[11px] font-medium text-[#CBD5E1] shadow-md"
            >
              {statusToast}
            </div>
          )}
        </div>

        {/* Top-Right Controls: Home (0), Grid Snap, Construction (Q), ? */}
        <div className="absolute top-3 right-3 z-20 flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            data-testid="drawing-home-button"
            onClick={() => handleHomeView(true)}
            title="Fit drawing bounds / reset view (0)"
            className="flex cursor-pointer items-center gap-1 rounded-md border border-[#2E3440] bg-[#20242B]/95 px-2.5 py-1 text-xs font-medium text-[#E6E8EC] shadow-sm transition-colors hover:border-[#E08E45]"
          >
            <span>Home</span>
            <kbd className="inline-flex translate-y-[1px] items-center justify-center rounded bg-[#181B20] px-1 py-[2px] font-mono text-[10px] leading-none text-[#9AA2B1]">
              0
            </kbd>
          </button>

          {/* Grid Snap Toggle + Step */}
          <div className="flex items-center overflow-hidden rounded-md border border-[#2E3440] bg-[#20242B]/95 text-xs shadow-sm">
            <button
              type="button"
              data-testid="drawing-grid-snap-toggle"
              aria-pressed={drawing.gridSnap.enabled}
              onClick={() =>
                setDrawingGridSnap({ enabled: !drawing.gridSnap.enabled })
              }
              title="Toggle Grid Snap"
              className={`cursor-pointer px-2 py-1 font-medium transition-colors ${
                drawing.gridSnap.enabled
                  ? 'bg-[#E08E45]/20 text-[#F2C97D]'
                  : 'text-[#9AA2B1] hover:text-[#E6E8EC]'
              }`}
            >
              Snap {drawing.gridSnap.enabled ? 'ON' : 'OFF'}
            </button>
            <select
              data-testid="drawing-grid-snap-step"
              aria-label="Drawing grid snap step"
              value={String(drawing.gridSnap.step)}
              onChange={(e) =>
                setDrawingGridSnap({ step: Number(e.target.value) })
              }
              className="cursor-pointer border-l border-[#2E3440] bg-[#181B20] px-1.5 py-1 font-mono text-[11px] text-[#E6E8EC] focus:outline-none"
            >
              {GRID_SNAP_STEPS.map((st) => (
                <option key={st.label} value={String(st.value)}>
                  {st.label}
                </option>
              ))}
            </select>
          </div>

          {/* Construction (Q) Toggle */}
          <button
            type="button"
            data-testid="drawing-construction-toggle"
            aria-pressed={constructionDrawMode}
            onClick={handleToggleConstruction}
            title="Toggle dashed construction mode / selected entities (Q)"
            className={`flex cursor-pointer items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium shadow-sm transition-colors ${
              constructionDrawMode
                ? 'border-[#38BDF8] bg-[#38BDF8]/15 text-[#BAE6FD]'
                : 'border-[#2E3440] bg-[#20242B]/95 text-[#9AA2B1] hover:border-[#454E5E] hover:text-[#E6E8EC]'
            }`}
          >
            <span>Construction</span>
            <kbd className="inline-flex translate-y-[1px] items-center justify-center rounded bg-[#181B20] px-1 py-[2px] font-mono text-[10px] leading-none text-[#9AA2B1]">
              Q
            </kbd>
          </button>

          {/* Help (?) Button */}
          <button
            type="button"
            data-testid="drawing-help-button"
            onClick={() => setHelpOpen(true)}
            title="Keyboard shortcuts (?)"
            aria-label="Drawing keyboard shortcuts"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-[#2E3440] bg-[#20242B]/95 font-mono text-xs font-bold text-[#E08E45] shadow-sm transition-colors hover:border-[#E08E45] hover:bg-[#2A303B]"
          >
            ?
          </button>
        </div>

        {/* Compact Bottom Floating Toolbar: Normal Unified Row OR Vim-Style Constraint Submode */}
        <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex justify-center">
          <div
            data-testid="drawing-toolbar"
            className="pointer-events-auto flex max-w-full flex-col items-center gap-1.5 rounded-xl border border-[#2E3440] bg-[#20242B]/95 px-2.5 py-2 shadow-2xl backdrop-blur-xs"
          >
            {!inConstraintSubmode ? (
              /* Normal Mode: Single Unified Tool Row (uniform styling, no cyan tint, no divider) */
              <div
                data-testid="drawing-normal-dock"
                className="flex flex-wrap items-center justify-center gap-1"
              >
                {DRAW_TOOL_BUTTONS.map((btn) => {
                  const active = drawingTool === btn.id;
                  return (
                    <button
                      key={btn.id}
                      type="button"
                      data-testid={`drawing-tool-${btn.id}`}
                      aria-pressed={active}
                      title={`${btn.label} (${btn.shortcut})`}
                      onClick={() => activateDrawTool(btn.id)}
                      className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                        active
                          ? 'bg-[#E08E45] text-[#181B20] shadow-xs'
                          : 'bg-[#181B20] text-[#E6E8EC] ring-1 ring-[#2E3440] hover:bg-[#262B34]'
                      }`}
                    >
                      <span>{btn.label}</span>
                      <kbd
                        className={`inline-flex translate-y-[1px] items-center justify-center rounded px-1 py-[2px] font-mono text-[10px] leading-none font-semibold ${
                          active
                            ? 'bg-[#181B20]/15 text-[#181B20]'
                            : 'bg-[#262B34] text-[#9AA2B1]'
                        }`}
                      >
                        {btn.shortcut}
                      </kbd>
                    </button>
                  );
                })}

                <button
                  type="button"
                  data-testid="drawing-tool-dimension"
                  aria-pressed={drawingTool === 'dimension'}
                  title="Smart Driving Dimension (D)"
                  onClick={() => activateSmartDimTool('dimension', true)}
                  className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    drawingTool === 'dimension'
                      ? 'bg-[#E08E45] text-[#181B20] shadow-xs'
                      : 'bg-[#181B20] text-[#E6E8EC] ring-1 ring-[#2E3440] hover:bg-[#262B34]'
                  }`}
                >
                  <span>Dimension</span>
                  <kbd
                    className={`inline-flex translate-y-[1px] items-center justify-center rounded px-1 py-[2px] font-mono text-[10px] leading-none font-semibold ${
                      drawingTool === 'dimension'
                        ? 'bg-[#181B20]/15 text-[#181B20]'
                        : 'bg-[#262B34] text-[#9AA2B1]'
                    }`}
                  >
                    D
                  </kbd>
                </button>

                <button
                  type="button"
                  data-testid="drawing-tool-measure"
                  aria-pressed={drawingTool === 'measure'}
                  title="Smart Non-Driving Measurement (M)"
                  onClick={() => activateSmartDimTool('measure', true)}
                  className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    drawingTool === 'measure'
                      ? 'bg-[#E08E45] text-[#181B20] shadow-xs'
                      : 'bg-[#181B20] text-[#E6E8EC] ring-1 ring-[#2E3440] hover:bg-[#262B34]'
                  }`}
                >
                  <span>Measure</span>
                  <kbd
                    className={`inline-flex translate-y-[1px] items-center justify-center rounded px-1 py-[2px] font-mono text-[10px] leading-none font-semibold ${
                      drawingTool === 'measure'
                        ? 'bg-[#181B20]/15 text-[#181B20]'
                        : 'bg-[#262B34] text-[#9AA2B1]'
                    }`}
                  >
                    M
                  </kbd>
                </button>

                <button
                  type="button"
                  data-testid="drawing-tool-constraint"
                  aria-pressed={inConstraintSubmode}
                  title="Constraint Submode (K)"
                  onClick={handleEnterConstraintSubmode}
                  className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    inConstraintSubmode
                      ? 'bg-[#E08E45] text-[#181B20] shadow-xs'
                      : 'bg-[#181B20] text-[#E6E8EC] ring-1 ring-[#2E3440] hover:bg-[#262B34]'
                  }`}
                >
                  <span>Constraint</span>
                  <kbd
                    className={`inline-flex translate-y-[1px] items-center justify-center rounded px-1 py-[2px] font-mono text-[10px] leading-none font-semibold ${
                      inConstraintSubmode
                        ? 'bg-[#181B20]/15 text-[#181B20]'
                        : 'bg-[#262B34] text-[#9AA2B1]'
                    }`}
                  >
                    K
                  </kbd>
                </button>

                <button
                  type="button"
                  data-testid="drawing-tool-pocket"
                  aria-pressed={drawingTool === 'pocket'}
                  title="Pocket Depth — tag partial or through cut depth on closed regions (U)"
                  onClick={() =>
                    activateDrawTool(
                      drawingTool === 'pocket' ? 'select' : 'pocket',
                    )
                  }
                  className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    drawingTool === 'pocket'
                      ? 'bg-[#E08E45] text-[#181B20] shadow-xs'
                      : 'bg-[#181B20] text-[#E6E8EC] ring-1 ring-[#2E3440] hover:bg-[#262B34]'
                  }`}
                >
                  <span>Pocket</span>
                  <kbd
                    className={`inline-flex translate-y-[1px] items-center justify-center rounded px-1 py-[2px] font-mono text-[10px] leading-none font-semibold ${
                      drawingTool === 'pocket'
                        ? 'bg-[#181B20]/15 text-[#181B20]'
                        : 'bg-[#262B34] text-[#9AA2B1]'
                    }`}
                  >
                    U
                  </kbd>
                </button>

                <button
                  type="button"
                  data-testid="drawing-tool-export"
                  aria-pressed={drawingTool === 'export'}
                  title="Export closed shape to Cut Editor (X)"
                  onClick={() =>
                    activateDrawTool(
                      drawingTool === 'export' ? 'select' : 'export',
                    )
                  }
                  className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    drawingTool === 'export'
                      ? 'bg-[#E08E45] text-[#181B20] shadow-xs'
                      : 'bg-[#181B20] text-[#E6E8EC] ring-1 ring-[#2E3440] hover:bg-[#262B34]'
                  }`}
                >
                  <span>Export</span>
                  <kbd
                    className={`inline-flex translate-y-[1px] items-center justify-center rounded px-1 py-[2px] font-mono text-[10px] leading-none font-semibold ${
                      drawingTool === 'export'
                        ? 'bg-[#181B20]/15 text-[#181B20]'
                        : 'bg-[#262B34] text-[#9AA2B1]'
                    }`}
                  >
                    X
                  </kbd>
                </button>
              </div>
            ) : (
              /* Constraint Submode: ONLY the 9 Pure Geometric Constraint Tools + Esc/Space exit chip */
              <div
                data-testid="drawing-constraint-dock"
                className="flex flex-wrap items-center justify-center gap-1"
              >
                {CONSTRAINT_DOCK_META_LIST.map((meta) => {
                  const active = drawingTool === meta.kind;
                  return (
                    <button
                      key={meta.kind}
                      type="button"
                      data-testid={`drawing-tool-${meta.kind}`}
                      aria-pressed={active}
                      title={`${meta.label} (${meta.shortcut}): ${meta.hint}`}
                      onClick={() => handleSelectConstraintTool(meta.kind)}
                      className={`flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                        active
                          ? 'bg-[#E08E45] text-[#181B20] shadow-xs'
                          : 'bg-[#181B20] text-[#E6E8EC] ring-1 ring-[#2E3440] hover:bg-[#262B34]'
                      }`}
                    >
                      <span className="flex items-center opacity-85">
                        <ConstraintGlyphSvg kind={meta.kind} size={11} />
                      </span>
                      <span>{meta.shortLabel}</span>
                      <kbd
                        className={`inline-flex translate-y-[1px] items-center justify-center rounded px-1 py-[2px] font-mono text-[9.5px] leading-none font-semibold ${
                          active
                            ? 'bg-[#181B20]/15 text-[#181B20]'
                            : 'bg-[#262B34] text-[#9AA2B1]'
                        }`}
                      >
                        {meta.shortcut}
                      </kbd>
                    </button>
                  );
                })}

                <button
                  type="button"
                  data-testid="drawing-constraint-submode-exit"
                  title="Exit Constraint Submode (Esc / Space)"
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

      {/* Drawing Export Preview Modal & Unsupported Shape Error Dialog */}
      <DrawingExportModal
        analysis={exportModalAnalysis}
        existingCutScript={cutScript}
        exportOptions={exportOptions}
        onChangeOptions={handleChangeExportOptions}
        onClose={closeExportModal}
        onExport={handleConfirmExport}
      />
      <DrawingExportErrorDialog
        error={exportErrorDialog}
        onClose={closeExportError}
      />

      {/* Drawing Keyboard Shortcuts Modal (?) */}
      <DrawingHelpModal open={helpOpen} onClose={closeHelp} />
    </div>
  );
}
