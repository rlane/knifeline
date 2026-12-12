/**
 * Strictly 1D Kerf-Aware Cut-List Optimizer for Knifeline CAD.
 *
 * Implements Section 6 of docs/design-doc.md with Stock-Unit Grouping:
 * - Demand aggregation from instantiated Assembly parts only
 * - All pieces produced by a single `stock` command stay together as one indivisible
 *   Stock Unit in exact stock-local X order, preserving shared cuts & relative spacing
 *   while compacting omitted intermediate pieces down to projected kerf
 * - End-cut extraction with shop-readable formatting
 * - Strictly 1D grouping by (stockProfile.label, rippedWidthBucket)
 * - Conservative projected X-kerf: k_x(alpha, beta) = k / (cos alpha * cos beta)
 * - 8' (96") default board policy with [10', 12', 14', 16'] stepping for > 96" units
 *   and Math.ceil(unitLength) custom-length fallback for > 192" units
 * - Pruned Branch-and-Bound (n <= 14, 50,000-node / 10 ms budget) + BFD + 2-opt fallback
 */

import type {
  BevelLine2D,
  BoardCutPlan,
  BoardCutSegment,
  BoardCutStep,
  BomEntry,
  ConvexPart,
  CutListResult,
  EndCutSpec,
  Face,
  JoineryFeatureMeta,
  JoineryOverlay2D,
  OutlinePoint2D,
  PartInstance,
  PartsScheduleRow,
  SheetCutLine,
  SheetCutPlan,
  SheetCutStep,
  SheetPlacedPart,
  StockProfile,
} from '../types';
import {
  DEFAULT_PLYWOOD_SHEET_LENGTH,
  DEFAULT_PLYWOOD_SHEET_WIDTH,
  formatPlywoodThickness,
} from '../dsl/lumber.ts';

export interface OptimizeCutListOptions {
  /** When true, plywood parts may rotate 90° on sheet goods ignoring face grain direction (default false). */
  allowSheetRotation?: boolean;
}

export const DEFAULT_BOARD_LENGTH = 96;
export const OVERSIZED_STANDARD_LENGTHS = [120, 144, 168, 192] as const;
export const MAX_STANDARD_BOARD_LENGTH = 192;
export const FIT_EPSILON = 1e-4;

const LENGTH_QUANTIZE = 1e5;
const RIP_TOLERANCE = 1e-3;
const RIP_BUCKET_SCALE = 1000;
const ANGLE_ZERO_EPS = 0.05;
const MAX_CUT_ANGLE_DEG = 85;
const BNB_MAX_ITEMS = 14;
const BNB_MAX_NODES = 50_000;
const BNB_MAX_MS = 10;
const TWO_OPT_MAX_PASSES = 50;

function round5(value: number): number {
  const rounded = Math.round(value * LENGTH_QUANTIZE) / LENGTH_QUANTIZE;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

/**
 * Self-contained imperial inch formatter to nearest 1/16" (e.g. 1.5 -> '1 1/2"').
 */
export function formatInchesFraction(inches: number): string {
  const abs = Math.abs(inches);
  const sixteenths = Math.round(abs * 16);
  if (sixteenths === 0) {
    return '0"';
  }
  const sign = inches < -1e-6 ? '-' : '';
  const whole = Math.floor(sixteenths / 16);
  const rem = sixteenths % 16;

  if (rem === 0) {
    return `${sign}${whole}"`;
  }
  const divisor = gcd(rem, 16);
  const num = rem / divisor;
  const den = 16 / divisor;
  if (whole === 0) {
    return `${sign}${num}/${den}"`;
  }
  return `${sign}${whole} ${num}/${den}"`;
}

/**
 * Formats a raw board length in inches as feet-inches (e.g. 96 -> `8'-0"`).
 */
export function formatBoardLengthLabel(inches: number): string {
  const safe = Math.max(0, inches);
  const feet = Math.floor((safe + 1e-6) / 12);
  const remInches = Math.max(0, safe - feet * 12);

  if (remInches < 1e-4) {
    return `${feet}'-0"`;
  }
  if (Math.abs(remInches - Math.round(remInches)) < 1e-4) {
    const roundedRem = Math.round(remInches);
    if (roundedRem === 12) {
      return `${feet + 1}'-0"`;
    }
    return `${feet}'-${roundedRem}"`;
  }
  return `${feet}'-${formatInchesFraction(remInches)}`;
}

function formatAngleDeg(deg: number): string {
  const rounded = Math.round(deg * 10) / 10;
  const clean = Object.is(rounded, -0) ? 0 : rounded;
  return Number.isInteger(clean) ? `${clean}°` : `${clean.toFixed(1)}°`;
}

/**
 * Formats (miterDeg, bevelDeg) into a shop-readable EndCutSpec.
 */
export function formatEndCutLabel(miterDeg: number, bevelDeg: number): EndCutSpec {
  const cleanMiter = Math.abs(miterDeg) < ANGLE_ZERO_EPS ? 0 : Math.round(miterDeg * 100) / 100;
  const cleanBevel = Math.abs(bevelDeg) < ANGLE_ZERO_EPS ? 0 : Math.round(bevelDeg * 100) / 100;
  const hasMiter = cleanMiter !== 0;
  const hasBevel = cleanBevel !== 0;

  if (!hasMiter && !hasBevel) {
    return {
      miterDeg: 0,
      bevelDeg: 0,
      isSquare: true,
      label: 'Square',
    };
  }

  const parts: string[] = [];
  if (hasMiter) {
    parts.push(`${formatAngleDeg(cleanMiter)} miter`);
  }
  if (hasBevel) {
    parts.push(`${formatAngleDeg(cleanBevel)} bevel`);
  }

  return {
    miterDeg: cleanMiter,
    bevelDeg: cleanBevel,
    isSquare: false,
    label: parts.join(' / '),
  };
}

function deriveAnglesFromNormal(face: Face, side: 'left' | 'right'): { miterDeg: number; bevelDeg: number } {
  // Section 4.3 convention:
  // Right-pointing cut normal: (cos(a)*cos(b), sin(b), -sin(a)*cos(b))
  // Left-pointing cut normal is negated.
  const sign = side === 'right' ? 1 : -1;
  const nx = face.normal.x * sign;
  const ny = face.normal.y * sign;
  const nz = face.normal.z * sign;

  const clampedNy = Math.max(-1, Math.min(1, ny));
  const bevelDeg = (Math.asin(clampedNy) * 180) / Math.PI;
  const miterDeg = (Math.atan2(-nz, nx) * 180) / Math.PI;
  return { miterDeg, bevelDeg };
}

type RollAngle = 0 | 90 | 180 | 270;

function normalizeRollAngle(deg?: number): RollAngle {
  if (deg === undefined || !Number.isFinite(deg)) return 0;
  const mod = ((Math.round(deg) % 360) + 360) % 360;
  if (mod === 90 || mod === 180 || mod === 270) return mod;
  return 0;
}

function formatRollStepDescription(fromDeg: RollAngle, toDeg: RollAngle): string | null {
  const delta = (((toDeg - fromDeg) % 360) + 360) % 360;
  if (delta === 0) return null;
  if (delta === 90) return 'Roll 90°';
  if (delta === 180) return 'Roll 180°';
  return 'Roll -90°';
}

interface SecondaryTrimSpec {
  side: 'left' | 'right';
  distance?: number;
  lineNumber: number;
  rollDeg: RollAngle;
  spec: EndCutSpec;
}

function isNegativeTrimFace(face: Face): boolean {
  return (
    face.origin === 'cut' &&
    face.cutMeta?.kind === 'trim' &&
    typeof face.cutMeta.distance === 'number' &&
    face.cutMeta.distance < -1e-6
  );
}

function isJoineryCutFace(face: Face): boolean {
  const k = face.cutMeta?.kind;
  return k === 'dado' || k === 'groove' || k === 'cutout';
}

function isBetterPrimaryEndFace(candidate: Face, current: Face): boolean {
  const candAbsX = Math.abs(candidate.normal.x);
  const currAbsX = Math.abs(current.normal.x);
  if (candAbsX > currAbsX + 1e-4) {
    return true;
  }
  if (currAbsX > candAbsX + 1e-4) {
    return false;
  }
  // Tie on |normal.x|: prefer crosscut over trim, then earlier authored lineNumber
  const candCrosscut = candidate.cutMeta?.kind === 'crosscut' ? 1 : 0;
  const currCrosscut = current.cutMeta?.kind === 'crosscut' ? 1 : 0;
  if (candCrosscut !== currCrosscut) {
    return candCrosscut > currCrosscut;
  }
  const candLine = candidate.cutMeta?.lineNumber ?? Number.MAX_SAFE_INTEGER;
  const currLine = current.cutMeta?.lineNumber ?? Number.MAX_SAFE_INTEGER;
  return candLine < currLine;
}

function selectEndFace(faces: Face[], side: 'left' | 'right'): Face | null {
  const candidates = faces.filter(
    (face) =>
      !isJoineryCutFace(face) && (side === 'left' ? face.normal.x < -0.1 : face.normal.x > 0.1),
  );
  if (candidates.length === 0) {
    return null;
  }

  // Exclude negative-offset trims so dog-ears / 4-sided pyramid trims never override
  // the primary end cut (even when negative trims completely replace the square end face).
  const nonNegCandidates = candidates.filter((face) => !isNegativeTrimFace(face));
  if (nonNegCandidates.length === 0) {
    return null;
  }
  const eligible = nonNegCandidates;

  const cutCandidates = eligible.filter((face) => face.origin === 'cut');
  const pool = cutCandidates.length > 0 ? cutCandidates : eligible;

  let best = pool[0];
  for (let i = 1; i < pool.length; i++) {
    if (isBetterPrimaryEndFace(pool[i], best)) {
      best = pool[i];
    }
  }
  return best;
}

function faceToEndCutSpec(face: Face | null, side: 'left' | 'right'): EndCutSpec {
  if (!face || face.origin !== 'cut') {
    return formatEndCutLabel(0, 0);
  }
  if (face.cutMeta) {
    return formatEndCutLabel(face.cutMeta.miterDeg, face.cutMeta.bevelDeg);
  }
  const derived = deriveAnglesFromNormal(face, side);
  return formatEndCutLabel(derived.miterDeg, derived.bevelDeg);
}

function extractPartEndCuts(part: ConvexPart): {
  leftEnd: EndCutSpec;
  rightEnd: EndCutSpec;
  leftRollDeg: RollAngle;
  rightRollDeg: RollAngle;
  secondaryTrims: SecondaryTrimSpec[];
} {
  const leftFace = selectEndFace(part.faces, 'left');
  const rightFace = selectEndFace(part.faces, 'right');

  const secondaryTrims: SecondaryTrimSpec[] = [];
  const seenSecondaryKeys = new Set<string>();
  const leftLine = leftFace?.cutMeta?.lineNumber;
  const rightLine = rightFace?.cutMeta?.lineNumber;

  for (let i = 0; i < part.faces.length; i++) {
    const face = part.faces[i];
    if (face.origin !== 'cut') continue;
    if (isJoineryCutFace(face)) continue;
    if (face === leftFace || face === rightFace) continue;

    let side: 'left' | 'right' | null = null;
    if (face.normal.x < -0.1) {
      side = 'left';
    } else if (face.normal.x > 0.1) {
      side = 'right';
    }
    if (!side) continue;

    // Multi-cell parts (e.g. grooved/notched boards) split a single end-cut plane
    // across multiple convex cells; skip co-origin fragments of the primary end cuts
    // and deduplicate secondary trims by (side, lineNumber).
    const faceLine = face.cutMeta?.lineNumber;
    if (side === 'left' && leftLine !== undefined && faceLine === leftLine) continue;
    if (side === 'right' && rightLine !== undefined && faceLine === rightLine) continue;

    const lineNumber = faceLine ?? Number.MAX_SAFE_INTEGER;
    if (faceLine !== undefined) {
      const dedupKey = `${side}:${faceLine}`;
      if (seenSecondaryKeys.has(dedupKey)) continue;
      seenSecondaryKeys.add(dedupKey);
    }

    secondaryTrims.push({
      side,
      distance: face.cutMeta?.kind === 'trim' ? face.cutMeta.distance : undefined,
      lineNumber,
      rollDeg: normalizeRollAngle(face.cutMeta?.rollDeg),
      spec: faceToEndCutSpec(face, side),
    });
  }

  secondaryTrims.sort((a, b) => {
    if (a.lineNumber !== b.lineNumber) return a.lineNumber - b.lineNumber;
    if (a.side !== b.side) return a.side === 'left' ? -1 : 1;
    return 0;
  });

  return {
    leftEnd: faceToEndCutSpec(leftFace, 'left'),
    rightEnd: faceToEndCutSpec(rightFace, 'right'),
    leftRollDeg: normalizeRollAngle(leftFace?.cutMeta?.rollDeg),
    rightRollDeg: normalizeRollAngle(rightFace?.cutMeta?.rollDeg),
    secondaryTrims,
  };
}

/**
 * Extracts left (`normal.x < -0.1`) and right (`normal.x > +0.1`) primary end-cut specs
 * from a ConvexPart, preferring non-negative `origin === 'cut'` faces with largest `|normal.x|`.
 */
export function extractEndCuts(part: ConvexPart): { leftEnd: EndCutSpec; rightEnd: EndCutSpec } {
  const { leftEnd, rightEnd } = extractPartEndCuts(part);
  return { leftEnd, rightEnd };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function cross2D(o: OutlinePoint2D, a: OutlinePoint2D, b: OutlinePoint2D): number {
  return (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
}

/**
 * Extracts the true top-down 2D convex hull outline (`+X` right in inches `[0, cutLength]`,
 * `+Z` down normalized `[0, 1]` across the board bar height) and inner bevel crease lines
 * for any beveled end cut face (`|bevelDeg| > 0.05°`).
 */
export function extractTopDownOutline(
  part: ConvexPart,
  isRipped?: boolean,
): { outline?: OutlinePoint2D[]; bevelLines?: BevelLine2D[] } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let fi = 0; fi < part.faces.length; fi++) {
    const verts = part.faces[fi].vertices;
    for (let vi = 0; vi < verts.length; vi++) {
      const v = verts[vi];
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.z < minZ) minZ = v.z;
      if (v.z > maxZ) maxZ = v.z;
    }
  }

  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  if (!Number.isFinite(minX) || spanX <= 1e-6 || spanZ <= 1e-6) {
    return {};
  }

  const ripped =
    isRipped ?? (hasWidthRipFace(part) && part.stockProfile.width - part.dimensions.width > RIP_TOLERANCE);

  let widthRefInches = spanZ;
  let mapZ: (vz: number) => number;
  if (!ripped && part.stockProfile.width > 1e-6) {
    const stockW = part.stockProfile.width;
    const scz = part.previewTransform?.stockCenter?.z;
    const useStockSpace =
      typeof scz === 'number' &&
      Number.isFinite(scz) &&
      minZ + scz >= -1e-3 &&
      maxZ + scz <= stockW + 1e-3;
    if (useStockSpace) {
      widthRefInches = stockW;
      mapZ = (vz: number) => clamp01((vz + scz) / stockW);
    } else {
      const denom = Math.max(spanZ, stockW);
      widthRefInches = denom;
      mapZ = (vz: number) => clamp01((vz - minZ) / denom);
    }
  } else {
    widthRefInches = spanZ;
    mapZ = (vz: number) => clamp01((vz - minZ) / spanZ);
  }

  const mapX = (vx: number): number => Math.max(0, Math.min(spanX, vx - minX));

  // Project and deduplicate all 3D vertices onto top-down (X, Z)
  const uniquePts: OutlinePoint2D[] = [];
  for (let fi = 0; fi < part.faces.length; fi++) {
    const verts = part.faces[fi].vertices;
    for (let vi = 0; vi < verts.length; vi++) {
      const px = mapX(verts[vi].x);
      const pz = mapZ(verts[vi].z);
      let dup = false;
      for (let k = 0; k < uniquePts.length; k++) {
        if (Math.abs(uniquePts[k].x - px) < 1e-4 && Math.abs(uniquePts[k].z - pz) < 1e-4) {
          dup = true;
          break;
        }
      }
      if (!dup) {
        uniquePts.push({ x: px, z: pz });
      }
    }
  }

  if (uniquePts.length < 3) {
    return {};
  }

  // Andrew's monotone chain 2D convex hull (consistent clockwise winding in +X right, +Z down)
  const sorted = uniquePts.slice().sort((a, b) => a.x - b.x || a.z - b.z);
  const collinearEps = 1e-6 * Math.max(spanX, 1);

  const lower: OutlinePoint2D[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i];
    while (
      lower.length >= 2 &&
      cross2D(lower[lower.length - 2], lower[lower.length - 1], p) <= collinearEps
    ) {
      lower.pop();
    }
    lower.push(p);
  }

  const upper: OutlinePoint2D[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (
      upper.length >= 2 &&
      cross2D(upper[upper.length - 2], upper[upper.length - 1], p) <= collinearEps
    ) {
      upper.pop();
    }
    upper.push(p);
  }

  const combined = lower.slice(0, -1).concat(upper.slice(0, -1));
  if (combined.length < 3) {
    return {};
  }

  // Remove any collinear seam vertices around the cyclic hull
  const cleaned: OutlinePoint2D[] = [];
  const m = combined.length;
  for (let i = 0; i < m; i++) {
    const prev = combined[(i + m - 1) % m];
    const curr = combined[i];
    const next = combined[(i + 1) % m];
    if (cross2D(prev, curr, next) > collinearEps) {
      cleaned.push({ x: round5(curr.x), z: round5(curr.z) });
    }
  }

  if (cleaned.length < 3) {
    return {};
  }

  // Extract inner bevel crease lines from end-cut faces with |bevelDeg| > 0.05°
  const hullPhys = cleaned.map((p) => ({ x: p.x, y: p.z * widthRefInches }));
  const isStrictlyInsideHull = (mx: number, mz: number): boolean => {
    const my = mz * widthRefInches;
    for (let i = 0; i < hullPhys.length; i++) {
      const a = hullPhys[i];
      const b = hullPhys[(i + 1) % hullPhys.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const edgeLen = Math.hypot(dx, dy);
      if (edgeLen <= 1e-6) continue;
      const signedInward = (dx * (my - a.y) - dy * (mx - a.x)) / edgeLen;
      if (signedInward <= 1e-3) {
        return false;
      }
    }
    return true;
  };

  const bevelLines: BevelLine2D[] = [];
  for (let fi = 0; fi < part.faces.length; fi++) {
    const face = part.faces[fi];
    if (
      face.origin !== 'cut' ||
      isJoineryCutFace(face) ||
      Math.abs(face.normal.x) <= 0.1 ||
      face.vertices.length < 3
    ) {
      continue;
    }
    const hasNormalTiltY = Math.abs(face.normal.y) > 1e-3;
    const bevelDeg = face.cutMeta
      ? face.cutMeta.bevelDeg
      : deriveAnglesFromNormal(face, face.normal.x > 0 ? 'right' : 'left').bevelDeg;
    if (!hasNormalTiltY && Math.abs(bevelDeg) <= ANGLE_ZERO_EPS) {
      continue;
    }

    const verts = face.vertices;
    for (let vi = 0; vi < verts.length; vi++) {
      const va = verts[vi];
      const vb = verts[(vi + 1) % verts.length];
      const p1 = { x: mapX(va.x), z: mapZ(va.z) };
      const p2 = { x: mapX(vb.x), z: mapZ(vb.z) };
      const segLenPhys = Math.hypot(p2.x - p1.x, (p2.z - p1.z) * widthRefInches);
      if (segLenPhys <= 1e-3) continue;

      const midX = (p1.x + p2.x) * 0.5;
      const midZ = (p1.z + p2.z) * 0.5;
      if (!isStrictlyInsideHull(midX, midZ)) continue;

      const swap =
        p1.z > p2.z + 1e-4 || (Math.abs(p1.z - p2.z) <= 1e-4 && p1.x > p2.x);
      const a = swap ? p2 : p1;
      const b = swap ? p1 : p2;
      const candidate: BevelLine2D = {
        x1: round5(a.x),
        z1: round5(a.z),
        x2: round5(b.x),
        z2: round5(b.z),
      };

      const dup = bevelLines.some(
        (existing) =>
          Math.abs(existing.x1 - candidate.x1) < 1e-3 &&
          Math.abs(existing.z1 - candidate.z1) < 1e-3 &&
          Math.abs(existing.x2 - candidate.x2) < 1e-3 &&
          Math.abs(existing.z2 - candidate.z2) < 1e-3,
      );
      if (!dup) {
        bevelLines.push(candidate);
      }
    }
  }

  return {
    outline: cleaned,
    ...(bevelLines.length > 0 ? { bevelLines } : {}),
  };
}

function extractJoineryOverlays(
  part: ConvexPart,
  isWidthRipped: boolean,
  stockMinX: number,
  stockMinZ: number,
  stockMaxZ: number,
  cutLength: number,
): JoineryOverlay2D[] {
  const features = part.joineryFeatures;
  if (!features || features.length === 0 || cutLength <= 1e-6) {
    return [];
  }

  const stockW = part.stockProfile.width;
  const useStockSpace =
    !isWidthRipped &&
    stockW > 1e-6 &&
    stockMinZ >= -1e-3 &&
    stockMaxZ <= stockW + 1e-3;
  const spanZ = Math.max(part.dimensions.width, 1e-6);

  const mapZ = (vz: number): number =>
    useStockSpace ? clamp01(vz / stockW) : clamp01((vz - stockMinZ) / spanZ);

  const overlays: JoineryOverlay2D[] = [];
  const sorted = features.slice().sort((a, b) => a.lineNumber - b.lineNumber);
  for (let i = 0; i < sorted.length; i++) {
    const feat = sorted[i];
    const xMin = round5(Math.max(0, Math.min(cutLength, feat.xMin - stockMinX)));
    const xMax = round5(Math.max(0, Math.min(cutLength, feat.xMax - stockMinX)));
    const zMin = round5(mapZ(feat.zMin));
    const zMax = round5(mapZ(feat.zMax));
    if (xMax - xMin <= 1e-4 || zMax - zMin <= 1e-4) continue;
    const normRoll = normalizeRollAngle(feat.rollDeg);
    const effectiveMiterDeg =
      normRoll === 0 ? feat.miterDeg : normRoll === 180 ? -feat.miterDeg : 0;
    overlays.push({
      kind: feat.kind,
      xMin,
      xMax,
      zMin,
      zMax,
      isThrough: feat.isThrough,
      ...(Math.abs(effectiveMiterDeg) > ANGLE_ZERO_EPS ? { miterDeg: effectiveMiterDeg } : {}),
    });
  }

  return overlays;
}

/**
 * Conservative projected X-kerf along the grain for an angled cut:
 *   k_x(alpha, beta) = k / (cos(alpha) * cos(beta))
 */
export function computeProjectedKerf(
  kerf: number,
  end: Pick<EndCutSpec, 'miterDeg' | 'bevelDeg'>,
): number {
  if (!Number.isFinite(kerf) || kerf <= 0) {
    return 0;
  }
  const alphaDeg = Math.min(Math.abs(end.miterDeg), MAX_CUT_ANGLE_DEG);
  const betaDeg = Math.min(Math.abs(end.bevelDeg), MAX_CUT_ANGLE_DEG);
  const cosAlpha = Math.cos((alphaDeg * Math.PI) / 180);
  const cosBeta = Math.cos((betaDeg * Math.PI) / 180);
  return kerf / (cosAlpha * cosBeta);
}

function compactEndAngleTag(spec: EndCutSpec): string {
  if (spec.isSquare) return 'Sq';
  const parts: string[] = [];
  if (Math.abs(spec.miterDeg) >= ANGLE_ZERO_EPS) {
    parts.push(`${formatAngleDeg(spec.miterDeg)}M`);
  }
  if (Math.abs(spec.bevelDeg) >= ANGLE_ZERO_EPS) {
    parts.push(`${formatAngleDeg(spec.bevelDeg)}B`);
  }
  return parts.join('/');
}

function formatEndCutsSummary(
  leftEnd: EndCutSpec,
  rightEnd: EndCutSpec,
  secondaryTrims: SecondaryTrimSpec[] = [],
): string {
  const base =
    leftEnd.isSquare && rightEnd.isSquare ? 'Square' : `${leftEnd.label} / ${rightEnd.label}`;
  if (secondaryTrims.length === 0) {
    return base;
  }
  const extras = secondaryTrims.map((trim) => {
    const distPart = trim.distance !== undefined ? ` ${formatInchesFraction(trim.distance)}` : '';
    const rollPart = trim.rollDeg !== 0 ? ` @${trim.rollDeg}°` : '';
    return `+${trim.side}${distPart} ${compactEndAngleTag(trim.spec)}${rollPart}`;
  });
  return `${base} (${extras.join(', ')})`;
}

function sameEndCutSpec(a: EndCutSpec, b: EndCutSpec): boolean {
  return (
    Math.abs(a.miterDeg - b.miterDeg) < ANGLE_ZERO_EPS &&
    Math.abs(a.bevelDeg - b.bevelDeg) < ANGLE_ZERO_EPS
  );
}

interface DemandItem {
  partId: string;
  instanceId: string;
  cutLength: number;
  leftEnd: EndCutSpec;
  rightEnd: EndCutSpec;
  leftRollDeg: RollAngle;
  rightRollDeg: RollAngle;
  secondaryTrims: SecondaryTrimSpec[];
  ripBevelDeg?: number;
  ripRollDeg?: RollAngle;
  resawBevelDeg?: number;
  resawRollDeg?: RollAngle;
  leftKx: number;
  rightKx: number;
  outline?: OutlinePoint2D[];
  bevelLines?: BevelLine2D[];
  joineryOverlays?: JoineryOverlay2D[];
  joineryFeatures?: JoineryFeatureMeta[];
}

interface PartDemand {
  part: ConvexPart;
  cutLength: number;
  stockMinX: number;
  stockMaxX: number;
  stockMinY: number;
  stockMaxY: number;
  stockMinZ: number;
  stockMaxZ: number;
  leftEnd: EndCutSpec;
  rightEnd: EndCutSpec;
  leftRollDeg: RollAngle;
  rightRollDeg: RollAngle;
  secondaryTrims: SecondaryTrimSpec[];
  ripBevelDeg?: number;
  ripRollDeg?: RollAngle;
  resawBevelDeg?: number;
  resawRollDeg?: RollAngle;
  leftKx: number;
  rightKx: number;
  outline?: OutlinePoint2D[];
  bevelLines?: BevelLine2D[];
  joineryOverlays?: JoineryOverlay2D[];
  joineryFeatures?: JoineryFeatureMeta[];
  instanceIds: string[];
}

interface StockUnitPiece {
  demand: DemandItem;
  offsetInUnit: number;
  endInUnit: number;
  preservesStockOffsetFromPrev: boolean;
}

interface StockUnit {
  pieces: StockUnitPiece[];
  length: number;
  leftEnd: EndCutSpec;
  rightEnd: EndCutSpec;
  leftKx: number;
  rightKx: number;
  sortKey: string;
}

interface PlacedSegmentMeta {
  item: DemandItem;
  preservesStockOffsetFromPrev: boolean;
}

interface DemandGroup {
  groupKey: string;
  stockProfile: StockProfile;
  rippedWidth?: number;
  rippedThickness?: number;
  rippedNote?: string;
  headerLabel: string;
  partDemands: Map<string, PartDemand>;
}

interface SolverItem {
  unit: StockUnit;
  length: number;
  leftKx: number;
  rightKx: number;
  isOversized: boolean;
  signature: string;
}

interface BinState {
  items: SolverItem[];
  isOversized: boolean;
  usedFit: number;
  boardLength: number;
}

interface PackSolution {
  bins: BinState[];
  totalLinearInches: number;
  boardCount: number;
}

function selectBoardLength(usedFit: number, isOversized: boolean): number | null {
  if (!isOversized) {
    return usedFit <= DEFAULT_BOARD_LENGTH + FIT_EPSILON ? DEFAULT_BOARD_LENGTH : null;
  }
  for (let i = 0; i < OVERSIZED_STANDARD_LENGTHS.length; i++) {
    const len = OVERSIZED_STANDARD_LENGTHS[i];
    if (usedFit <= len + FIT_EPSILON) {
      return len;
    }
  }
  return null;
}

function computeSequenceUsedFit(items: SolverItem[]): number {
  if (items.length === 0) {
    return 0;
  }
  let total = items[0].length;
  for (let i = 1; i < items.length; i++) {
    total += Math.max(items[i - 1].rightKx, items[i].leftKx) + items[i].length;
  }
  return total;
}

function bestInsertionInBin(
  bin: BinState,
  item: SolverItem,
): { pos: number; newUsedFit: number; newBoardLength: number } | null {
  const n = bin.items.length;
  if (n === 0) {
    const boardLen = selectBoardLength(item.length, item.isOversized);
    return boardLen === null ? null : { pos: 0, newUsedFit: item.length, newBoardLength: boardLen };
  }

  let bestPos = -1;
  let bestUsedFit = Infinity;

  // Check appending at end first (default canonical position when kerfs tie)
  const appendDelta = Math.max(bin.items[n - 1].rightKx, item.leftKx) + item.length;
  bestPos = n;
  bestUsedFit = bin.usedFit + appendDelta;

  // Check prepending at start
  const prependDelta = item.length + Math.max(item.rightKx, bin.items[0].leftKx);
  if (bin.usedFit + prependDelta < bestUsedFit - 1e-9) {
    bestUsedFit = bin.usedFit + prependDelta;
    bestPos = 0;
  }

  // Check interior positions
  for (let pos = 1; pos < n; pos++) {
    const prev = bin.items[pos - 1];
    const next = bin.items[pos];
    const oldGap = Math.max(prev.rightKx, next.leftKx);
    const newGap = Math.max(prev.rightKx, item.leftKx) + Math.max(item.rightKx, next.leftKx);
    const candidateFit = bin.usedFit + item.length + newGap - oldGap;
    if (candidateFit < bestUsedFit - 1e-9) {
      bestUsedFit = candidateFit;
      bestPos = pos;
    }
  }

  const newBoardLength = selectBoardLength(bestUsedFit, bin.isOversized || item.isOversized);
  if (newBoardLength === null) {
    return null;
  }
  return { pos: bestPos, newUsedFit: bestUsedFit, newBoardLength };
}

function makeBinFromItems(items: SolverItem[]): BinState | null {
  if (items.length === 0) {
    return null;
  }
  let isOversized = false;
  for (let i = 0; i < items.length; i++) {
    if (items[i].isOversized) {
      isOversized = true;
      break;
    }
  }
  const usedFit = computeSequenceUsedFit(items);
  const boardLength = selectBoardLength(usedFit, isOversized);
  if (boardLength === null) {
    return null;
  }
  return { items, isOversized, usedFit, boardLength };
}

function evaluateSolution(bins: BinState[]): PackSolution {
  let totalLinearInches = 0;
  for (let i = 0; i < bins.length; i++) {
    totalLinearInches += bins[i].boardLength;
  }
  return {
    bins,
    totalLinearInches,
    boardCount: bins.length,
  };
}

function cloneBins(bins: BinState[]): BinState[] {
  return bins.map((b) => ({
    items: b.items.slice(),
    isOversized: b.isOversized,
    usedFit: b.usedFit,
    boardLength: b.boardLength,
  }));
}

function sumSquaredUsed(bins: BinState[]): number {
  let s = 0;
  for (let i = 0; i < bins.length; i++) {
    s += bins[i].usedFit * bins[i].usedFit;
  }
  return s;
}

/**
 * Best-Fit Decreasing (BFD) adapted for 8' default + oversized [10', 12', 14', 16'] policy.
 * Assumes `items` are sorted descending by length (oversized items first).
 */
function solveBfd(items: SolverItem[]): PackSolution {
  const bins: BinState[] = [];

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];

    // Oversized items (> 96") can never share a <= 192" board with another oversized item.
    if (item.isOversized) {
      const boardLength = selectBoardLength(item.length, true);
      if (boardLength !== null) {
        bins.push({
          items: [item],
          isOversized: true,
          usedFit: item.length,
          boardLength,
        });
      }
      continue;
    }

    // Evaluate placing into each existing bin vs opening a new 8' bin
    let bestBinIdx = -1;
    let bestPos = 0;
    let bestNewUsedFit = 0;
    let bestNewBoardLength = DEFAULT_BOARD_LENGTH;
    let bestDeltaPurchased = DEFAULT_BOARD_LENGTH; // cost of opening a new 8' bin
    let bestNewSlack = DEFAULT_BOARD_LENGTH - item.length;

    for (let b = 0; b < bins.length; b++) {
      const bin = bins[b];
      const fit = bestInsertionInBin(bin, item);
      if (!fit) {
        continue;
      }
      const deltaPurchased = fit.newBoardLength - bin.boardLength;
      const newSlack = fit.newBoardLength - fit.newUsedFit;

      if (
        deltaPurchased < bestDeltaPurchased ||
        (deltaPurchased === bestDeltaPurchased && newSlack < bestNewSlack - 1e-9)
      ) {
        bestBinIdx = b;
        bestPos = fit.pos;
        bestNewUsedFit = fit.newUsedFit;
        bestNewBoardLength = fit.newBoardLength;
        bestDeltaPurchased = deltaPurchased;
        bestNewSlack = newSlack;
      }
    }

    if (bestBinIdx >= 0) {
      const target = bins[bestBinIdx];
      target.items.splice(bestPos, 0, item);
      target.usedFit = bestNewUsedFit;
      target.boardLength = bestNewBoardLength;
    } else {
      bins.push({
        items: [item],
        isOversized: false,
        usedFit: item.length,
        boardLength: DEFAULT_BOARD_LENGTH,
      });
    }
  }

  return evaluateSolution(bins);
}

function isBetterPrimary(
  linearA: number,
  countA: number,
  linearB: number,
  countB: number,
): boolean {
  return linearA < linearB || (linearA === linearB && countA < countB);
}

/**
 * Fast 2-opt local search (1-move consolidation + 1-for-1 swap + bounded 2-for-1 swap)
 * minimizing (totalLinearInches, boardCount), using sum(usedFit^2) to break ties toward
 * emptying under-utilized boards.
 */
function improveWithTwoOpt(initial: PackSolution): PackSolution {
  const bins = cloneBins(initial.bins);
  if (bins.length <= 1) {
    return evaluateSolution(bins);
  }

  let totalLinear = initial.totalLinearInches;
  let sqScore = sumSquaredUsed(bins);

  for (let pass = 0; pass < TWO_OPT_MAX_PASSES; pass++) {
    let improved = false;

    // 1. Single-item relocation / consolidation
    relocateLoop: for (let i = 0; i < bins.length; i++) {
      const src = bins[i];
      for (let a = 0; a < src.items.length; a++) {
        const item = src.items[a];
        const srcRemaining = src.items.slice(0, a).concat(src.items.slice(a + 1));
        const newSrcBin = srcRemaining.length > 0 ? makeBinFromItems(srcRemaining) : null;
        if (srcRemaining.length > 0 && !newSrcBin) {
          continue;
        }
        const srcOldLen = src.boardLength;
        const srcNewLen = newSrcBin ? newSrcBin.boardLength : 0;
        const srcNewUsed = newSrcBin ? newSrcBin.usedFit : 0;
        const countDelta = newSrcBin ? 0 : -1;

        for (let j = 0; j < bins.length; j++) {
          if (i === j) continue;
          const dst = bins[j];
          // Two oversized items cannot share a <= 192" board
          if (item.isOversized && dst.isOversized) continue;

          const fit = bestInsertionInBin(dst, item);
          if (!fit) continue;

          const newTotalLinear =
            totalLinear - srcOldLen - dst.boardLength + srcNewLen + fit.newBoardLength;
          const newCount = bins.length + countDelta;

          const primaryBetter = isBetterPrimary(newTotalLinear, newCount, totalLinear, bins.length);
          const primaryEqual = newTotalLinear === totalLinear && newCount === bins.length;
          const newSqScore =
            sqScore -
            src.usedFit * src.usedFit -
            dst.usedFit * dst.usedFit +
            srcNewUsed * srcNewUsed +
            fit.newUsedFit * fit.newUsedFit;

          if (primaryBetter || (primaryEqual && newSqScore > sqScore + 1e-6)) {
            dst.items.splice(fit.pos, 0, item);
            dst.isOversized = dst.isOversized || item.isOversized;
            dst.usedFit = fit.newUsedFit;
            dst.boardLength = fit.newBoardLength;

            if (newSrcBin) {
              bins[i] = newSrcBin;
            } else {
              bins.splice(i, 1);
            }
            totalLinear = newTotalLinear;
            sqScore = newSqScore;
            improved = true;
            break relocateLoop;
          }
        }
      }
    }

    if (improved) {
      continue;
    }

    // 2. 1-for-1 item swap between two bins
    swapLoop: for (let i = 0; i < bins.length; i++) {
      for (let j = i + 1; j < bins.length; j++) {
        const binA = bins[i];
        const binB = bins[j];

        for (let a = 0; a < binA.items.length; a++) {
          for (let b = 0; b < binB.items.length; b++) {
            const itemA = binA.items[a];
            const itemB = binB.items[b];
            if (itemA.signature === itemB.signature) continue;

            const baseA = binA.items.slice(0, a).concat(binA.items.slice(a + 1));
            const baseB = binB.items.slice(0, b).concat(binB.items.slice(b + 1));

            const tempA: BinState = {
              items: baseA,
              isOversized: baseA.some((x) => x.isOversized),
              usedFit: computeSequenceUsedFit(baseA),
              boardLength: 0,
            };
            const tempB: BinState = {
              items: baseB,
              isOversized: baseB.some((x) => x.isOversized),
              usedFit: computeSequenceUsedFit(baseB),
              boardLength: 0,
            };

            const fitA = bestInsertionInBin(tempA, itemB);
            if (!fitA) continue;
            const fitB = bestInsertionInBin(tempB, itemA);
            if (!fitB) continue;

            const newTotalLinear =
              totalLinear - binA.boardLength - binB.boardLength + fitA.newBoardLength + fitB.newBoardLength;
            const newSqScore =
              sqScore -
              binA.usedFit * binA.usedFit -
              binB.usedFit * binB.usedFit +
              fitA.newUsedFit * fitA.newUsedFit +
              fitB.newUsedFit * fitB.newUsedFit;

            if (
              newTotalLinear < totalLinear ||
              (newTotalLinear === totalLinear && newSqScore > sqScore + 1e-6)
            ) {
              tempA.items.splice(fitA.pos, 0, itemB);
              tempA.isOversized = tempA.isOversized || itemB.isOversized;
              tempA.usedFit = fitA.newUsedFit;
              tempA.boardLength = fitA.newBoardLength;

              tempB.items.splice(fitB.pos, 0, itemA);
              tempB.isOversized = tempB.isOversized || itemA.isOversized;
              tempB.usedFit = fitB.newUsedFit;
              tempB.boardLength = fitB.newBoardLength;

              bins[i] = tempA;
              bins[j] = tempB;
              totalLinear = newTotalLinear;
              sqScore = newSqScore;
              improved = true;
              break swapLoop;
            }
          }
        }
      }
    }

    if (improved) {
      continue;
    }

    // 3. Bounded 2-for-1 swap for moderate sizes to escape local minima
    if (bins.length <= 24) {
      twoForOneLoop: for (let i = 0; i < bins.length; i++) {
        const binA = bins[i];
        if (binA.items.length < 2) continue;

        for (let j = 0; j < bins.length; j++) {
          if (i === j) continue;
          const binB = bins[j];

          for (let a1 = 0; a1 < binA.items.length; a1++) {
            for (let a2 = a1 + 1; a2 < binA.items.length; a2++) {
              const itemA1 = binA.items[a1];
              const itemA2 = binA.items[a2];
              const baseA = binA.items.filter((_, idx) => idx !== a1 && idx !== a2);

              for (let b = 0; b < binB.items.length; b++) {
                const itemB = binB.items[b];
                const baseB = binB.items.filter((_, idx) => idx !== b);

                const nextAItems = baseA.concat([itemB]);
                const nextBItems = baseB.concat([itemA1, itemA2]);
                const nextA = makeBinFromItems(nextAItems);
                if (!nextA) continue;
                const nextB = makeBinFromItems(nextBItems);
                if (!nextB) continue;

                const newTotalLinear =
                  totalLinear - binA.boardLength - binB.boardLength + nextA.boardLength + nextB.boardLength;
                const newSqScore =
                  sqScore -
                  binA.usedFit * binA.usedFit -
                  binB.usedFit * binB.usedFit +
                  nextA.usedFit * nextA.usedFit +
                  nextB.usedFit * nextB.usedFit;

                if (
                  newTotalLinear < totalLinear ||
                  (newTotalLinear === totalLinear && newSqScore > sqScore + 1e-6)
                ) {
                  bins[i] = nextA;
                  bins[j] = nextB;
                  totalLinear = newTotalLinear;
                  sqScore = newSqScore;
                  improved = true;
                  break twoForOneLoop;
                }
              }
            }
          }
        }
      }
    }

    if (!improved) {
      break;
    }
  }

  return evaluateSolution(bins);
}

/**
 * Pruned Branch-and-Bound for small groups (n <= 14) minimizing (totalLinearInches, boardCount)
 * with symmetry breaking and a hard 50,000-node / 10 ms budget.
 * Initialized with the BFD + 2-opt incumbent so cutoff always yields a strong fallback.
 */
function solveBranchAndBound(items: SolverItem[], baseKerf: number): PackSolution {
  const incumbent = improveWithTwoOpt(solveBfd(items));
  const n = items.length;
  if (n <= 1) {
    return incumbent;
  }

  // Precompute suffix sums of remaining item lengths
  const suffixLength = new Float64Array(n + 1);
  for (let i = n - 1; i >= 0; i--) {
    suffixLength[i] = suffixLength[i + 1] + items[i].length;
  }

  let bestSolution = incumbent;
  let bestLinear = incumbent.totalLinearInches;
  let bestBoards = incumbent.boardCount;

  // Check if all items share identical left/right kerfs (common case: fast O(1) append & symmetry check)
  let uniformKerf = true;
  const refKx = items[0].leftKx;
  for (let i = 0; i < n; i++) {
    if (
      Math.abs(items[i].leftKx - refKx) > 1e-9 ||
      Math.abs(items[i].rightKx - refKx) > 1e-9
    ) {
      uniformKerf = false;
      break;
    }
  }

  // All oversized items (> 96") are at the front and must occupy distinct bins
  const openBins: BinState[] = [];
  let startIdx = 0;
  let initialLinear = 0;
  while (startIdx < n && items[startIdx].isOversized) {
    const item = items[startIdx];
    const len = selectBoardLength(item.length, true)!;
    openBins.push({
      items: [item],
      isOversized: true,
      usedFit: item.length,
      boardLength: len,
    });
    initialLinear += len;
    startIdx++;
  }

  if (startIdx >= n) {
    return bestSolution;
  }

  const lastBinChoice = new Int32Array(n).fill(-1);
  let nodes = 0;
  let aborted = false;
  const startTime = performance.now();

  function computeLowerBound(
    idx: number,
    currentLinear: number,
  ): { lbLinear: number; lbBoards: number } {
    const remainingCount = n - idx;
    if (remainingCount === 0) {
      return { lbLinear: currentLinear, lbBoards: openBins.length };
    }

    const remLen = suffixLength[idx];
    let currentPaidFree = 0;
    let oversizedGrowthCap = 0;

    for (let b = 0; b < openBins.length; b++) {
      const bin = openBins[b];
      const free = bin.boardLength + FIT_EPSILON - bin.usedFit;
      if (free > 0) {
        currentPaidFree += free;
      }
      if (bin.isOversized) {
        oversizedGrowthCap += MAX_STANDARD_BOARD_LENGTH - bin.boardLength;
      }
    }

    // No oversized bin can grow further: every extra inch comes from new 8' (96") bins
    if (oversizedGrowthCap === 0) {
      let extraBins = 0;
      while (true) {
        // With `extraBins` new bins, at most `extraBins` remaining items start empty bins (0 kerf);
        // the other `remainingCount - extraBins` items must pay at least `baseKerf`.
        const minKerfJoints = Math.max(0, remainingCount - extraBins);
        const minNeeded = remLen + minKerfJoints * baseKerf;
        const capAvailable =
          currentPaidFree + extraBins * (DEFAULT_BOARD_LENGTH + FIT_EPSILON);
        if (minNeeded <= capAvailable + FIT_EPSILON) {
          break;
        }
        extraBins++;
        if (extraBins > remainingCount) {
          break;
        }
      }
      return {
        lbLinear: currentLinear + extraBins * DEFAULT_BOARD_LENGTH,
        lbBoards: openBins.length + extraBins,
      };
    }

    // Oversized bins can still step up in 24" increments up to 192"
    const overflow = remLen - currentPaidFree;
    if (overflow <= FIT_EPSILON) {
      return { lbLinear: currentLinear, lbBoards: openBins.length };
    }

    const minExtraBoards =
      overflow <= oversizedGrowthCap + FIT_EPSILON
        ? 0
        : Math.ceil((overflow - oversizedGrowthCap - FIT_EPSILON) / DEFAULT_BOARD_LENGTH);
    const remAfterNewBins = Math.max(0, overflow - minExtraBoards * DEFAULT_BOARD_LENGTH);
    const step24 =
      remAfterNewBins <= FIT_EPSILON
        ? 0
        : Math.ceil((remAfterNewBins - FIT_EPSILON) / 24) * 24;

    return {
      lbLinear: currentLinear + minExtraBoards * DEFAULT_BOARD_LENGTH + step24,
      lbBoards: openBins.length + minExtraBoards,
    };
  }

  function dfs(idx: number, currentLinear: number): void {
    if (aborted) return;

    nodes++;
    if (nodes >= BNB_MAX_NODES) {
      aborted = true;
      return;
    }
    if ((nodes & 255) === 0 && performance.now() - startTime >= BNB_MAX_MS) {
      aborted = true;
      return;
    }

    if (idx === n) {
      if (isBetterPrimary(currentLinear, openBins.length, bestLinear, bestBoards)) {
        bestLinear = currentLinear;
        bestBoards = openBins.length;
        bestSolution = {
          bins: cloneBins(openBins),
          totalLinearInches: currentLinear,
          boardCount: openBins.length,
        };
      }
      return;
    }

    const lb = computeLowerBound(idx, currentLinear);
    if (
      lb.lbLinear > bestLinear ||
      (lb.lbLinear === bestLinear && lb.lbBoards >= bestBoards)
    ) {
      return;
    }

    const item = items[idx];

    // Identical-item symmetry breaking: if item matches previous item, enforce non-decreasing bin index
    const minBinIndex =
      idx > startIdx && item.signature === items[idx - 1].signature ? lastBinChoice[idx - 1] : 0;

    // Collect feasible existing-bin placements (skipping isomorphic bin states)
    const candidates: Array<{
      binIdx: number;
      pos: number;
      newUsedFit: number;
      newBoardLength: number;
      deltaLinear: number;
      newSlack: number;
    }> = [];

    for (let b = minBinIndex; b < openBins.length; b++) {
      const bin = openBins[b];

      // Bin-state symmetry breaking: skip if an earlier eligible bin has identical state
      let duplicateState = false;
      for (let prev = minBinIndex; prev < b; prev++) {
        const prevBin = openBins[prev];
        if (
          prevBin.isOversized !== bin.isOversized ||
          Math.abs(prevBin.usedFit - bin.usedFit) >= 1e-6
        ) {
          continue;
        }
        if (uniformKerf) {
          duplicateState = true;
          break;
        }
        if (prevBin.items.length === bin.items.length) {
          let sameKerfs = true;
          for (let k = 0; k < bin.items.length; k++) {
            if (
              Math.abs(prevBin.items[k].leftKx - bin.items[k].leftKx) >= 1e-6 ||
              Math.abs(prevBin.items[k].rightKx - bin.items[k].rightKx) >= 1e-6
            ) {
              sameKerfs = false;
              break;
            }
          }
          if (sameKerfs) {
            duplicateState = true;
            break;
          }
        }
      }
      if (duplicateState) continue;

      let fit: { pos: number; newUsedFit: number; newBoardLength: number } | null;
      if (uniformKerf) {
        const newUsedFit =
          bin.items.length === 0 ? item.length : bin.usedFit + refKx + item.length;
        const newBoardLength = selectBoardLength(newUsedFit, bin.isOversized);
        fit =
          newBoardLength === null
            ? null
            : { pos: bin.items.length, newUsedFit, newBoardLength };
      } else {
        fit = bestInsertionInBin(bin, item);
      }
      if (!fit) continue;

      const deltaLinear = fit.newBoardLength - bin.boardLength;
      if (currentLinear + deltaLinear > bestLinear) continue;

      candidates.push({
        binIdx: b,
        pos: fit.pos,
        newUsedFit: fit.newUsedFit,
        newBoardLength: fit.newBoardLength,
        deltaLinear,
        newSlack: fit.newBoardLength - fit.newUsedFit,
      });
    }

    // Branch ordering: smallest incremental cost first, then tightest slack
    candidates.sort((a, b) => a.deltaLinear - b.deltaLinear || a.newSlack - b.newSlack);

    for (let c = 0; c < candidates.length; c++) {
      const cand = candidates[c];
      const bin = openBins[cand.binIdx];
      const oldUsedFit = bin.usedFit;
      const oldBoardLength = bin.boardLength;

      bin.items.splice(cand.pos, 0, item);
      bin.usedFit = cand.newUsedFit;
      bin.boardLength = cand.newBoardLength;
      lastBinChoice[idx] = cand.binIdx;

      dfs(idx + 1, currentLinear + cand.deltaLinear);

      bin.items.splice(cand.pos, 1);
      bin.usedFit = oldUsedFit;
      bin.boardLength = oldBoardLength;
      if (aborted) return;
    }

    // Try opening a new 8' bin
    const newBinLinear = currentLinear + DEFAULT_BOARD_LENGTH;
    const newBinCount = openBins.length + 1;
    if (
      newBinLinear < bestLinear ||
      (newBinLinear === bestLinear && newBinCount < bestBoards)
    ) {
      const newBinIdx = openBins.length;
      openBins.push({
        items: [item],
        isOversized: false,
        usedFit: item.length,
        boardLength: DEFAULT_BOARD_LENGTH,
      });
      lastBinChoice[idx] = newBinIdx;

      dfs(idx + 1, newBinLinear);

      openBins.pop();
    }
  }

  dfs(startIdx, initialLinear);
  return bestSolution;
}

function pushRollStepIfNeeded(
  targetSteps: BoardCutStep[],
  currentRoll: RollAngle,
  targetRoll: RollAngle,
  partId: string,
): RollAngle {
  const desc = formatRollStepDescription(currentRoll, targetRoll);
  if (desc) {
    targetSteps.push({
      kind: 'roll',
      description: desc,
      partId,
    });
    return targetRoll;
  }
  return currentRoll;
}

function buildBoardCutSteps(
  group: DemandGroup,
  segments: BoardCutSegment[],
  placedPieces: PlacedSegmentMeta[],
  boardLength: number,
): BoardCutStep[] {
  const steps: BoardCutStep[] = [];
  let boardRollDeg: RollAngle = 0;

  if (group.rippedWidth !== undefined) {
    let ripBevelDeg: number | undefined;
    let ripRollDeg: RollAngle = 0;
    for (let i = 0; i < placedPieces.length; i++) {
      const b = placedPieces[i].item.ripBevelDeg;
      if (b !== undefined && Math.abs(b) >= ANGLE_ZERO_EPS && ripBevelDeg === undefined) {
        ripBevelDeg = b;
      }
      if (placedPieces[i].item.ripRollDeg !== undefined && ripRollDeg === 0) {
        ripRollDeg = placedPieces[i].item.ripRollDeg!;
      }
    }
    boardRollDeg = pushRollStepIfNeeded(steps, boardRollDeg, ripRollDeg, '');
    const bevelNote = ripBevelDeg !== undefined ? ` (${formatAngleDeg(ripBevelDeg)} bevel)` : '';
    steps.push({
      kind: 'rip',
      description: `Rip board to ${formatInchesFraction(group.rippedWidth)} wide${bevelNote}`,
      partId: '',
    });
  }

  if (group.rippedThickness !== undefined) {
    let resawBevelDeg: number | undefined;
    let resawRollDeg: RollAngle = 90;
    for (let i = 0; i < placedPieces.length; i++) {
      const b = placedPieces[i].item.resawBevelDeg;
      if (b !== undefined && Math.abs(b) >= ANGLE_ZERO_EPS && resawBevelDeg === undefined) {
        resawBevelDeg = b;
      }
      if (placedPieces[i].item.resawRollDeg !== undefined) {
        resawRollDeg = placedPieces[i].item.resawRollDeg!;
        break;
      }
    }
    boardRollDeg = pushRollStepIfNeeded(steps, boardRollDeg, resawRollDeg, '');
    const bevelNote = resawBevelDeg !== undefined ? ` (${formatAngleDeg(resawBevelDeg)} bevel)` : '';
    steps.push({
      kind: 'rip',
      description: `Rip to ${formatInchesFraction(group.rippedThickness)} thick${bevelNote}`,
      partId: '',
    });
  }

  const isBoardRipped = group.rippedWidth !== undefined || group.rippedThickness !== undefined;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const meta = placedPieces[i];
    const item = meta.item;
    const prevSeg = i > 0 ? segments[i - 1] : null;
    const prevMeta = i > 0 ? placedPieces[i - 1] : null;
    const segSteps: BoardCutStep[] = [];

    const isFullBoardUncut =
      seg.start < 1e-4 &&
      Math.abs(seg.end - boardLength) < 1e-4 &&
      seg.leftEnd.isSquare &&
      seg.rightEnd.isSquare &&
      item.secondaryTrims.length === 0;

    const hasJoinery = Boolean(item.joineryFeatures && item.joineryFeatures.length > 0);
    if (isFullBoardUncut) {
      segSteps.push({
        kind: 'use-full',
        description:
          isBoardRipped || hasJoinery
            ? `Use full length (${formatInchesFraction(seg.cutLength)}, no crosscuts)`
            : `Use full board (${formatInchesFraction(seg.cutLength)}, no cuts)`,
        partId: seg.partId,
      });
    } else {
      const preLeftTrims: SecondaryTrimSpec[] = [];
      const postTrims: SecondaryTrimSpec[] = [];
      for (let t = 0; t < item.secondaryTrims.length; t++) {
        const trim = item.secondaryTrims[t];
        if (trim.side === 'left' && trim.distance !== undefined && trim.distance >= -1e-6) {
          preLeftTrims.push(trim);
        } else {
          postTrims.push(trim);
        }
      }

      // When adjacent segments inside the same contiguous stock unit share a cut plane,
      // the previous segment's right crosscut already created this segment's primary left face.
      const sharesPrimaryLeftCut =
        meta.preservesStockOffsetFromPrev &&
        prevSeg !== null &&
        prevMeta !== null &&
        sameEndCutSpec(prevSeg.rightEnd, seg.leftEnd) &&
        (seg.leftEnd.isSquare || prevMeta.item.rightRollDeg === item.leftRollDeg);

      // Step A: Left end (primary angled cut, square-off after prior angled piece, and non-negative left trims)
      if (!sharesPrimaryLeftCut) {
        if (!seg.leftEnd.isSquare) {
          boardRollDeg = pushRollStepIfNeeded(segSteps, boardRollDeg, item.leftRollDeg, seg.partId);
          segSteps.push({
            kind: 'trim',
            description: `Trim left end at ${formatInchesFraction(seg.start)} (${seg.leftEnd.label})`,
            partId: seg.partId,
          });
        } else if (seg.start > 1e-4 && prevSeg !== null && !prevSeg.rightEnd.isSquare) {
          segSteps.push({
            kind: 'square',
            description: `Square left end at ${formatInchesFraction(seg.start)}`,
            partId: seg.partId,
          });
        }
      }

      for (let t = 0; t < preLeftTrims.length; t++) {
        const trim = preLeftTrims[t];
        if (!trim.spec.isSquare) {
          boardRollDeg = pushRollStepIfNeeded(segSteps, boardRollDeg, trim.rollDeg, seg.partId);
        }
        segSteps.push({
          kind: 'trim',
          description: `Trim left ${formatInchesFraction(trim.distance!)} (${trim.spec.label})`,
          partId: seg.partId,
        });
      }

      // Step B: Primary length / right-end crosscut
      if (!seg.rightEnd.isSquare) {
        boardRollDeg = pushRollStepIfNeeded(segSteps, boardRollDeg, item.rightRollDeg, seg.partId);
      }
      segSteps.push({
        kind: 'crosscut',
        description: `Crosscut at ${formatInchesFraction(seg.end)} (${formatInchesFraction(seg.cutLength)} long, ${seg.rightEnd.label})`,
        partId: seg.partId,
      });

      // Step C: Secondary / negative-offset trims on the severed piece
      // Tracks piece-local roll without altering boardRollDeg for subsequent segments on the board.
      let pieceRollDeg: RollAngle = boardRollDeg;
      for (let t = 0; t < postTrims.length; t++) {
        const trim = postTrims[t];
        if (!trim.spec.isSquare) {
          pieceRollDeg = pushRollStepIfNeeded(segSteps, pieceRollDeg, trim.rollDeg, seg.partId);
        }
        const distPart =
          trim.distance !== undefined ? ` ${formatInchesFraction(trim.distance)}` : ' end';
        segSteps.push({
          kind: 'trim',
          description: `Trim ${trim.side}${distPart} (${trim.spec.label})`,
          partId: seg.partId,
        });
      }
    }

    // Step D: Joinery operations (dados, grooves, cutouts) on this piece in authored order
    if (item.joineryFeatures && item.joineryFeatures.length > 0) {
      for (let j = 0; j < item.joineryFeatures.length; j++) {
        const feat = item.joineryFeatures[j];
        segSteps.push({
          kind: feat.kind,
          description: `${seg.partId}: ${feat.stepDescription}`,
          partId: seg.partId,
        });
      }
    }

    if (segSteps.length > 0) {
      for (let k = segSteps.length - 1; k >= 0; k--) {
        if (segSteps[k].kind !== 'roll') {
          segSteps[k].finishedPartId = seg.partId;
          break;
        }
      }
      steps.push(...segSteps);
    }
  }

  return steps;
}

function buildBoardCutPlan(
  boardIndex: number,
  group: DemandGroup,
  units: StockUnit[],
  boardLength: number,
  isCustomLength: boolean,
): BoardCutPlan {
  const segments: BoardCutSegment[] = [];
  const placedPieces: PlacedSegmentMeta[] = [];
  let unitCursor = 0;
  let partLengthSum = 0;

  for (let u = 0; u < units.length; u++) {
    const unit = units[u];
    const unitStart = unitCursor;
    const isLastUnit = u === units.length - 1;
    const interUnitKerf = !isLastUnit ? Math.max(unit.rightKx, units[u + 1].leftKx) : 0;
    const rawRemaining = isLastUnit ? boardLength - (unitStart + unit.length) : 0;
    const trailingKerf =
      isLastUnit && rawRemaining > FIT_EPSILON ? Math.min(unit.rightKx, rawRemaining) : 0;

    for (let p = 0; p < unit.pieces.length; p++) {
      const piece = unit.pieces[p];
      const item = piece.demand;
      const start = round5(unitStart + piece.offsetInUnit);
      const end = round5(start + item.cutLength);
      partLengthSum += item.cutLength;

      let kerfAfter = 0;
      if (p < unit.pieces.length - 1) {
        const nextStart = round5(unitStart + unit.pieces[p + 1].offsetInUnit);
        kerfAfter = Math.max(0, round5(nextStart - end));
      } else if (!isLastUnit) {
        kerfAfter = end >= unitStart + unit.length - 1e-4 ? interUnitKerf : 0;
      } else {
        kerfAfter = end >= unitStart + unit.length - 1e-4 ? trailingKerf : 0;
      }

      segments.push({
        partId: item.partId,
        instanceId: item.instanceId,
        start,
        end,
        cutLength: item.cutLength,
        kerfAfter: round5(kerfAfter),
        leftEnd: item.leftEnd,
        rightEnd: item.rightEnd,
        ...(item.outline ? { outline: item.outline } : {}),
        ...(item.bevelLines && item.bevelLines.length > 0 ? { bevelLines: item.bevelLines } : {}),
        ...(item.joineryOverlays && item.joineryOverlays.length > 0
          ? { joineryOverlays: item.joineryOverlays }
          : {}),
      });
      placedPieces.push({
        item,
        preservesStockOffsetFromPrev: piece.preservesStockOffsetFromPrev,
      });
    }

    unitCursor += unit.length + (isLastUnit ? trailingKerf : interUnitKerf);
  }

  const steps = buildBoardCutSteps(group, segments, placedPieces, boardLength);

  const usedLength = Math.min(boardLength, round5(unitCursor));
  const offcutLength = Math.max(0, round5(boardLength - usedLength));
  const yieldPercent =
    boardLength > 0 ? Math.min(100, Math.max(0, (partLengthSum / boardLength) * 100)) : 0;

  return {
    boardIndex,
    groupKey: group.groupKey,
    stockProfile: group.stockProfile,
    ...(group.rippedWidth !== undefined ? { rippedWidth: group.rippedWidth } : {}),
    ...(group.rippedThickness !== undefined ? { rippedThickness: group.rippedThickness } : {}),
    headerLabel: group.headerLabel,
    boardLength,
    isCustomLength,
    segments,
    steps,
    usedLength,
    offcutLength,
    yieldPercent,
  };
}

/**
 * Partition a demand group's parts into indivisible Stock Units grouped by `stockIndex`
 * (falling back to one unit group per `partId` when `stockIndex === undefined`).
 *
 * Within each stock bucket, parts stay in exact stock-local X order. Contiguous slices
 * preserve exact relative DSL offsets (including diagonally nested shared miter/bevel cuts),
 * while gaps left by omitted or un-instantiated intermediate pieces are compacted to
 * projected kerf so no unused air is wasted.
 */
function buildStockUnitsForGroup(group: DemandGroup): StockUnit[] {
  const buckets: PartDemand[][] = [];
  const byStockIndex = new Map<number, PartDemand[]>();

  for (const pd of group.partDemands.values()) {
    if (pd.part.stockIndex === undefined) {
      buckets.push([pd]);
    } else {
      let arr = byStockIndex.get(pd.part.stockIndex);
      if (!arr) {
        arr = [];
        byStockIndex.set(pd.part.stockIndex, arr);
      }
      arr.push(pd);
    }
  }

  const sortedStockIndices = Array.from(byStockIndex.keys()).sort((a, b) => a - b);
  for (let s = 0; s < sortedStockIndices.length; s++) {
    const stockParts = byStockIndex.get(sortedStockIndices[s])!;
    const hasWidthRip = group.rippedWidth !== undefined;
    const hasThicknessRip = group.rippedThickness !== undefined;
    if ((!hasWidthRip && !hasThicknessRip) || stockParts.length <= 1) {
      buckets.push(stockParts);
      continue;
    }

    // For width-ripped or thickness-resawn groups, cluster parts from the same stock by
    // overlapping Z-lane (and/or Y-lane) so crosscuts from one ripped strip stay together
    // while side-by-side rip strips stay 1D-separate.
    const clusterByRange = (
      items: PartDemand[],
      getMin: (pd: PartDemand) => number,
      getMax: (pd: PartDemand) => number,
    ): PartDemand[][] => {
      if (items.length <= 1) return [items];
      const sorted = items
        .slice()
        .sort((a, b) => getMin(a) - getMin(b) || a.stockMinX - b.stockMinX);
      const out: PartDemand[][] = [];
      let cluster: PartDemand[] = [sorted[0]];
      let clusterMax = getMax(sorted[0]);
      for (let i = 1; i < sorted.length; i++) {
        const pd = sorted[i];
        if (getMin(pd) < clusterMax - RIP_TOLERANCE) {
          cluster.push(pd);
          if (getMax(pd) > clusterMax) {
            clusterMax = getMax(pd);
          }
        } else {
          out.push(cluster);
          cluster = [pd];
          clusterMax = getMax(pd);
        }
      }
      out.push(cluster);
      return out;
    };

    let currentClusters: PartDemand[][] = [stockParts];
    if (hasWidthRip) {
      currentClusters = currentClusters.flatMap((c) =>
        clusterByRange(c, (pd) => pd.stockMinZ, (pd) => pd.stockMaxZ),
      );
    }
    if (hasThicknessRip) {
      currentClusters = currentClusters.flatMap((c) =>
        clusterByRange(c, (pd) => pd.stockMinY, (pd) => pd.stockMaxY),
      );
    }
    for (const c of currentClusters) {
      buckets.push(c);
    }
  }

  const units: StockUnit[] = [];

  for (let b = 0; b < buckets.length; b++) {
    const bucket = buckets[b].slice().sort((a, c) => {
      if (Math.abs(a.stockMinX - c.stockMinX) > 1e-5) return a.stockMinX - c.stockMinX;
      if (Math.abs(a.stockMaxX - c.stockMaxX) > 1e-5) return a.stockMaxX - c.stockMaxX;
      return a.part.id.localeCompare(c.part.id);
    });

    let maxCount = 0;
    for (let i = 0; i < bucket.length; i++) {
      if (bucket[i].instanceIds.length > maxCount) {
        maxCount = bucket[i].instanceIds.length;
      }
    }

    for (let u = 0; u < maxCount; u++) {
      const activeParts: PartDemand[] = [];
      for (let i = 0; i < bucket.length; i++) {
        if (bucket[i].instanceIds.length > u) {
          activeParts.push(bucket[i]);
        }
      }
      if (activeParts.length === 0) continue;

      const pieces: StockUnitPiece[] = [];
      let chainAnchorOffset = 0;
      let chainAnchorStockMinX = activeParts[0].stockMinX;
      let prevEnd = 0;
      let prevPd: PartDemand | null = null;
      let unitMaxEnd = 0;
      let rightmostPd = activeParts[0];

      for (let i = 0; i < activeParts.length; i++) {
        const pd = activeParts[i];
        let offsetInUnit = 0;
        let preservesStockOffsetFromPrev = false;

        if (i > 0 && prevPd !== null) {
          const stockGap = pd.stockMinX - prevPd.stockMaxX;
          const interKerf = Math.max(prevPd.rightKx, pd.leftKx);
          if (stockGap <= interKerf + 1e-3) {
            preservesStockOffsetFromPrev = true;
            offsetInUnit = round5(
              Math.max(0, chainAnchorOffset + (pd.stockMinX - chainAnchorStockMinX)),
            );
          } else {
            preservesStockOffsetFromPrev = false;
            offsetInUnit = round5(prevEnd + interKerf);
            chainAnchorOffset = offsetInUnit;
            chainAnchorStockMinX = pd.stockMinX;
          }
        }

        const endInUnit = round5(offsetInUnit + pd.cutLength);
        if (endInUnit >= unitMaxEnd - 1e-5) {
          unitMaxEnd = Math.max(unitMaxEnd, endInUnit);
          rightmostPd = pd;
        }

        pieces.push({
          demand: {
            partId: pd.part.id,
            instanceId: pd.instanceIds[u],
            cutLength: pd.cutLength,
            leftEnd: pd.leftEnd,
            rightEnd: pd.rightEnd,
            leftRollDeg: pd.leftRollDeg,
            rightRollDeg: pd.rightRollDeg,
            secondaryTrims: pd.secondaryTrims,
            ...(pd.ripBevelDeg !== undefined ? { ripBevelDeg: pd.ripBevelDeg } : {}),
            ...(pd.ripRollDeg !== undefined ? { ripRollDeg: pd.ripRollDeg } : {}),
            ...(pd.resawBevelDeg !== undefined ? { resawBevelDeg: pd.resawBevelDeg } : {}),
            ...(pd.resawRollDeg !== undefined ? { resawRollDeg: pd.resawRollDeg } : {}),
            leftKx: pd.leftKx,
            rightKx: pd.rightKx,
            outline: pd.outline,
            bevelLines: pd.bevelLines,
            ...(pd.joineryOverlays && pd.joineryOverlays.length > 0
              ? { joineryOverlays: pd.joineryOverlays }
              : {}),
            ...(pd.joineryFeatures && pd.joineryFeatures.length > 0
              ? { joineryFeatures: pd.joineryFeatures }
              : {}),
          },
          offsetInUnit,
          endInUnit,
          preservesStockOffsetFromPrev,
        });

        prevEnd = endInUnit;
        prevPd = pd;
      }

      units.push({
        pieces,
        length: round5(unitMaxEnd),
        leftEnd: activeParts[0].leftEnd,
        rightEnd: rightmostPd.rightEnd,
        leftKx: activeParts[0].leftKx,
        rightKx: rightmostPd.rightKx,
        sortKey: `${activeParts.map((p) => p.part.id).join('+')}#${u}`,
      });
    }
  }

  return units;
}

function isWidthRipFace(f: Face): boolean {
  if (f.origin !== 'cut') return false;
  if (f.cutMeta?.kind === 'rip') {
    if (f.cutMeta.rollDeg !== undefined) {
      return f.cutMeta.rollDeg === 0 || f.cutMeta.rollDeg === 180;
    }
    return Math.abs(f.normal.z) >= Math.abs(f.normal.y);
  }
  return !f.cutMeta && Math.abs(f.normal.x) < 0.1 && Math.abs(f.normal.z) > 0.1;
}

function isThicknessRipFace(f: Face): boolean {
  if (f.origin !== 'cut') return false;
  if (f.cutMeta?.kind === 'rip') {
    if (f.cutMeta.rollDeg !== undefined) {
      return f.cutMeta.rollDeg === 90 || f.cutMeta.rollDeg === 270;
    }
    return Math.abs(f.normal.y) > Math.abs(f.normal.z);
  }
  return !f.cutMeta && Math.abs(f.normal.x) < 0.1 && Math.abs(f.normal.y) > 0.1;
}

function hasWidthRipFace(part: ConvexPart): boolean {
  return part.faces.some(isWidthRipFace);
}

function hasThicknessRipFace(part: ConvexPart): boolean {
  return part.faces.some(isThicknessRipFace);
}

function getRipFaceMeta(
  part: ConvexPart,
  axis: 'width' | 'thickness',
): { bevelDeg?: number; rollDeg: RollAngle } {
  const pred = axis === 'width' ? isWidthRipFace : isThicknessRipFace;
  let bevelDeg: number | undefined;
  let rollDeg: RollAngle = axis === 'thickness' ? 90 : 0;
  for (let i = 0; i < part.faces.length; i++) {
    const f = part.faces[i];
    if (!pred(f)) continue;
    if (f.cutMeta?.rollDeg !== undefined) {
      rollDeg = normalizeRollAngle(f.cutMeta.rollDeg);
    }
    if (f.cutMeta && Math.abs(f.cutMeta.bevelDeg) >= ANGLE_ZERO_EPS && bevelDeg === undefined) {
      bevelDeg = f.cutMeta.bevelDeg;
    }
  }
  return { bevelDeg, rollDeg };
}

// ---------------------------------------------------------------------------
// 2D Kerf-Aware Guillotine Sheet Packer (Plywood / Sheet Goods)
// ---------------------------------------------------------------------------

interface PlywoodDemandItem {
  partId: string;
  partName: string;
  copyIndex: number;
  origLength: number; // along face grain (X)
  origWidth: number; // across grain (Z)
  leftEnd: EndCutSpec;
  rightEnd: EndCutSpec;
  secondaryTrims: SecondaryTrimSpec[];
  outline?: OutlinePoint2D[];
  joineryOverlays?: JoineryOverlay2D[];
  joineryFeatures?: JoineryFeatureMeta[];
  allowRotation: boolean;
}

interface PlywoodDemandGroup {
  groupKey: string;
  stockProfile: StockProfile;
  thickness: number;
  sheetWidth: number;
  sheetLength: number;
  sheetLabel: string;
  items: PlywoodDemandItem[];
}

type GuillotineNode =
  | {
      kind: 'split';
      orientation: 'rip' | 'crosscut';
      x: number;
      z: number;
      length: number;
      width: number;
      cutPosition: number;
      cutOffset: number;
      kerfUsed: number;
      first: GuillotineNode;
      second: GuillotineNode;
    }
  | {
      kind: 'part';
      x: number;
      z: number;
      length: number;
      width: number;
      item: PlywoodDemandItem;
      rotated: boolean;
    }
  | {
      kind: 'waste';
      x: number;
      z: number;
      length: number;
      width: number;
    };

type SheetStripDirection = 'rip-first' | 'crosscut-first';
type SheetOrderMode = 'max-side' | 'width-first' | 'length-first' | 'area';
type SheetOrientMode = 'keep' | 'wide-strip' | 'narrow-strip';

function formatSheetDimension(inches: number): string {
  const safe = Math.max(0, inches);
  if (safe >= 12 - 1e-3 && Math.abs(safe - Math.round(safe / 12) * 12) < 1e-3) {
    return `${Math.round(safe / 12)}'`;
  }
  return formatInchesFraction(safe);
}

/**
 * Formats a sheet size label from (sheetWidth, sheetLength), e.g.
 *   (48, 96) -> "4'×8' sheet"
 *   (24, 48) -> "2'×4' panel"
 *   (48, 48) -> "4'×4' panel"
 *   (60, 60) -> "5'×5' sheet"
 */
export function formatSheetLabel(sheetWidth: number, sheetLength: number): string {
  const wStr = formatSheetDimension(sheetWidth);
  const lStr = formatSheetDimension(sheetLength);
  const noun = sheetWidth * sheetLength <= 48 * 48 + 1 ? 'panel' : 'sheet';
  return `${wStr}×${lStr} ${noun}`;
}

function transformOutlineForSheet(
  outline: OutlinePoint2D[] | undefined,
  origLength: number,
  origWidth: number,
  rotated: boolean,
): OutlinePoint2D[] | undefined {
  if (!outline || outline.length < 3 || origLength <= 1e-6 || origWidth <= 1e-6) {
    return undefined;
  }
  if (!rotated) {
    return outline.map((pt) => ({
      x: round5(Math.max(0, Math.min(origLength, pt.x))),
      z: round5(clamp01(pt.z)),
    }));
  }
  // 90° clockwise rotation in top-down (+X right, +Z down) sheet plane:
  // (px, pz) -> (rx = origWidth - pz, rz = px), with rz normalized over [0, origLength].
  return outline.map((pt) => {
    const px = pt.x;
    const pz = pt.z * origWidth;
    return {
      x: round5(Math.max(0, Math.min(origWidth, origWidth - pz))),
      z: round5(clamp01(px / origLength)),
    };
  });
}

function transformJoineryForSheet(
  overlays: JoineryOverlay2D[] | undefined,
  origLength: number,
  origWidth: number,
  rotated: boolean,
): JoineryOverlay2D[] | undefined {
  if (!overlays || overlays.length === 0 || origLength <= 1e-6 || origWidth <= 1e-6) {
    return undefined;
  }
  if (!rotated) {
    return overlays.map((ov) => ({ ...ov }));
  }
  const transformed: JoineryOverlay2D[] = [];
  for (let i = 0; i < overlays.length; i++) {
    const ov = overlays[i];
    const rxMin = round5(Math.max(0, Math.min(origWidth, origWidth - ov.zMax * origWidth)));
    const rxMax = round5(Math.max(0, Math.min(origWidth, origWidth - ov.zMin * origWidth)));
    const rzMin = round5(clamp01(ov.xMin / origLength));
    const rzMax = round5(clamp01(ov.xMax / origLength));
    if (rxMax - rxMin <= 1e-4 || rzMax - rzMin <= 1e-4) continue;
    transformed.push({
      kind: ov.kind,
      xMin: rxMin,
      xMax: rxMax,
      zMin: rzMin,
      zMax: rzMax,
      isThrough: ov.isThrough,
      ...(ov.miterDeg !== undefined ? { miterDeg: ov.miterDeg } : {}),
    });
  }
  return transformed.length > 0 ? transformed : undefined;
}

interface ItemOrientationOption {
  pL: number;
  pW: number;
  rotated: boolean;
}

function getFittingOrientations(
  item: PlywoodDemandItem,
  rectL: number,
  rectW: number,
): ItemOrientationOption[] {
  const opts: ItemOrientationOption[] = [];
  if (item.origLength <= rectL + FIT_EPSILON && item.origWidth <= rectW + FIT_EPSILON) {
    opts.push({ pL: item.origLength, pW: item.origWidth, rotated: false });
  }
  if (
    item.allowRotation &&
    Math.abs(item.origLength - item.origWidth) > FIT_EPSILON &&
    item.origWidth <= rectL + FIT_EPSILON &&
    item.origLength <= rectW + FIT_EPSILON
  ) {
    opts.push({ pL: item.origWidth, pW: item.origLength, rotated: true });
  }
  return opts;
}

function pickSeedForStrip(
  remaining: number[],
  items: readonly PlywoodDemandItem[],
  rectL: number,
  rectW: number,
  stripDir: SheetStripDirection,
  orientMode: SheetOrientMode,
): { remPos: number; itemIdx: number; pL: number; pW: number; rotated: boolean } | null {
  for (let r = 0; r < remaining.length; r++) {
    const itemIdx = remaining[r];
    const opts = getFittingOrientations(items[itemIdx], rectL, rectW);
    if (opts.length === 0) continue;

    let chosen = opts[0];
    if (opts.length === 2) {
      if (stripDir === 'rip-first') {
        if (orientMode === 'wide-strip') {
          chosen = opts[1].pW > opts[0].pW ? opts[1] : opts[0];
        } else if (orientMode === 'narrow-strip') {
          chosen = opts[1].pW < opts[0].pW ? opts[1] : opts[0];
        }
      } else {
        if (orientMode === 'wide-strip') {
          chosen = opts[1].pL > opts[0].pL ? opts[1] : opts[0];
        } else if (orientMode === 'narrow-strip') {
          chosen = opts[1].pL < opts[0].pL ? opts[1] : opts[0];
        }
      }
    }
    return {
      remPos: r,
      itemIdx,
      pL: chosen.pL,
      pW: chosen.pW,
      rotated: chosen.rotated,
    };
  }
  return null;
}

function pickNextInRipStrip(
  remaining: number[],
  items: readonly PlywoodDemandItem[],
  remL: number,
  stripW: number,
): { remPos: number; itemIdx: number; pL: number; pW: number; rotated: boolean } | null {
  let best:
    | {
        remPos: number;
        itemIdx: number;
        pL: number;
        pW: number;
        rotated: boolean;
        wGap: number;
        area: number;
      }
    | null = null;

  for (let r = 0; r < remaining.length; r++) {
    const itemIdx = remaining[r];
    const opts = getFittingOrientations(items[itemIdx], remL, stripW);
    for (let o = 0; o < opts.length; o++) {
      const opt = opts[o];
      const wGap = Math.max(0, stripW - opt.pW);
      const area = opt.pL * opt.pW;
      if (
        !best ||
        wGap < best.wGap - 1e-4 ||
        (Math.abs(wGap - best.wGap) <= 1e-4 && area > best.area + 1e-4) ||
        (Math.abs(wGap - best.wGap) <= 1e-4 &&
          Math.abs(area - best.area) <= 1e-4 &&
          !opt.rotated &&
          best.rotated)
      ) {
        best = {
          remPos: r,
          itemIdx,
          pL: opt.pL,
          pW: opt.pW,
          rotated: opt.rotated,
          wGap,
          area,
        };
      }
    }
  }
  return best;
}

function pickNextInCrosscutColumn(
  remaining: number[],
  items: readonly PlywoodDemandItem[],
  colL: number,
  remW: number,
): { remPos: number; itemIdx: number; pL: number; pW: number; rotated: boolean } | null {
  let best:
    | {
        remPos: number;
        itemIdx: number;
        pL: number;
        pW: number;
        rotated: boolean;
        lGap: number;
        area: number;
      }
    | null = null;

  for (let r = 0; r < remaining.length; r++) {
    const itemIdx = remaining[r];
    const opts = getFittingOrientations(items[itemIdx], colL, remW);
    for (let o = 0; o < opts.length; o++) {
      const opt = opts[o];
      const lGap = Math.max(0, colL - opt.pL);
      const area = opt.pL * opt.pW;
      if (
        !best ||
        lGap < best.lGap - 1e-4 ||
        (Math.abs(lGap - best.lGap) <= 1e-4 && area > best.area + 1e-4) ||
        (Math.abs(lGap - best.lGap) <= 1e-4 &&
          Math.abs(area - best.area) <= 1e-4 &&
          !opt.rotated &&
          best.rotated)
      ) {
        best = {
          remPos: r,
          itemIdx,
          pL: opt.pL,
          pW: opt.pW,
          rotated: opt.rotated,
          lGap,
          area,
        };
      }
    }
  }
  return best;
}

function packRipStripTail(
  x: number,
  z: number,
  remL: number,
  stripW: number,
  firstChoice: { itemIdx: number; pL: number; pW: number; rotated: boolean },
  remaining: number[],
  items: readonly PlywoodDemandItem[],
  kerf: number,
  orientMode: SheetOrientMode,
): GuillotineNode {
  const item = items[firstChoice.itemIdx];
  const pL = Math.min(firstChoice.pL, remL);
  const pW = Math.min(firstChoice.pW, stripW);
  const partNode: GuillotineNode = {
    kind: 'part',
    x: round5(x),
    z: round5(z),
    length: round5(pL),
    width: round5(pW),
    item,
    rotated: firstChoice.rotated,
  };

  let cellNode: GuillotineNode = partNode;
  const cellRemW = stripW - pW;
  if (cellRemW > FIT_EPSILON) {
    const kerfUsed = Math.min(kerf, cellRemW);
    const subW = cellRemW - kerfUsed;
    const belowNode: GuillotineNode =
      subW > FIT_EPSILON
        ? packRectGuillotine(
            x,
            z + pW + kerfUsed,
            pL,
            subW,
            remaining,
            items,
            kerf,
            'rip-first',
            orientMode,
          )
        : {
            kind: 'waste',
            x: round5(x),
            z: round5(z + pW + kerfUsed),
            length: round5(pL),
            width: 0,
          };
    cellNode = {
      kind: 'split',
      orientation: 'rip',
      x: round5(x),
      z: round5(z),
      length: round5(pL),
      width: round5(stripW),
      cutPosition: round5(z + pW),
      cutOffset: round5(pW),
      kerfUsed: round5(kerfUsed),
      first: partNode,
      second: belowNode,
    };
  }

  const afterL = remL - pL;
  if (afterL <= FIT_EPSILON) {
    return cellNode;
  }

  const kerfUsed = Math.min(kerf, afterL);
  const nextRemL = afterL - kerfUsed;
  const nextX = x + pL + kerfUsed;

  let rightNode: GuillotineNode;
  if (nextRemL > FIT_EPSILON) {
    const nextChoice = pickNextInRipStrip(remaining, items, nextRemL, stripW);
    if (nextChoice) {
      remaining.splice(nextChoice.remPos, 1);
      rightNode = packRipStripTail(
        nextX,
        z,
        nextRemL,
        stripW,
        nextChoice,
        remaining,
        items,
        kerf,
        orientMode,
      );
    } else {
      rightNode = {
        kind: 'waste',
        x: round5(nextX),
        z: round5(z),
        length: round5(nextRemL),
        width: round5(stripW),
      };
    }
  } else {
    rightNode = {
      kind: 'waste',
      x: round5(nextX),
      z: round5(z),
      length: 0,
      width: round5(stripW),
    };
  }

  return {
    kind: 'split',
    orientation: 'crosscut',
    x: round5(x),
    z: round5(z),
    length: round5(remL),
    width: round5(stripW),
    cutPosition: round5(x + pL),
    cutOffset: round5(pL),
    kerfUsed: round5(kerfUsed),
    first: cellNode,
    second: rightNode,
  };
}

function packCrosscutColumnTail(
  x: number,
  z: number,
  colL: number,
  remW: number,
  firstChoice: { itemIdx: number; pL: number; pW: number; rotated: boolean },
  remaining: number[],
  items: readonly PlywoodDemandItem[],
  kerf: number,
  orientMode: SheetOrientMode,
): GuillotineNode {
  const item = items[firstChoice.itemIdx];
  const pL = Math.min(firstChoice.pL, colL);
  const pW = Math.min(firstChoice.pW, remW);
  const partNode: GuillotineNode = {
    kind: 'part',
    x: round5(x),
    z: round5(z),
    length: round5(pL),
    width: round5(pW),
    item,
    rotated: firstChoice.rotated,
  };

  let cellNode: GuillotineNode = partNode;
  const cellRemL = colL - pL;
  if (cellRemL > FIT_EPSILON) {
    const kerfUsed = Math.min(kerf, cellRemL);
    const subL = cellRemL - kerfUsed;
    const rightSubNode: GuillotineNode =
      subL > FIT_EPSILON
        ? packRectGuillotine(
            x + pL + kerfUsed,
            z,
            subL,
            pW,
            remaining,
            items,
            kerf,
            'crosscut-first',
            orientMode,
          )
        : {
            kind: 'waste',
            x: round5(x + pL + kerfUsed),
            z: round5(z),
            length: 0,
            width: round5(pW),
          };
    cellNode = {
      kind: 'split',
      orientation: 'crosscut',
      x: round5(x),
      z: round5(z),
      length: round5(colL),
      width: round5(pW),
      cutPosition: round5(x + pL),
      cutOffset: round5(pL),
      kerfUsed: round5(kerfUsed),
      first: partNode,
      second: rightSubNode,
    };
  }

  const afterW = remW - pW;
  if (afterW <= FIT_EPSILON) {
    return cellNode;
  }

  const kerfUsed = Math.min(kerf, afterW);
  const nextRemW = afterW - kerfUsed;
  const nextZ = z + pW + kerfUsed;

  let belowNode: GuillotineNode;
  if (nextRemW > FIT_EPSILON) {
    const nextChoice = pickNextInCrosscutColumn(remaining, items, colL, nextRemW);
    if (nextChoice) {
      remaining.splice(nextChoice.remPos, 1);
      belowNode = packCrosscutColumnTail(
        x,
        nextZ,
        colL,
        nextRemW,
        nextChoice,
        remaining,
        items,
        kerf,
        orientMode,
      );
    } else {
      belowNode = {
        kind: 'waste',
        x: round5(x),
        z: round5(nextZ),
        length: round5(colL),
        width: round5(nextRemW),
      };
    }
  } else {
    belowNode = {
      kind: 'waste',
      x: round5(x),
      z: round5(nextZ),
      length: round5(colL),
      width: 0,
    };
  }

  return {
    kind: 'split',
    orientation: 'rip',
    x: round5(x),
    z: round5(z),
    length: round5(colL),
    width: round5(remW),
    cutPosition: round5(z + pW),
    cutOffset: round5(pW),
    kerfUsed: round5(kerfUsed),
    first: cellNode,
    second: belowNode,
  };
}

function packRectGuillotine(
  x: number,
  z: number,
  L: number,
  W: number,
  remaining: number[],
  items: readonly PlywoodDemandItem[],
  kerf: number,
  stripDir: SheetStripDirection,
  orientMode: SheetOrientMode,
): GuillotineNode {
  if (L <= FIT_EPSILON || W <= FIT_EPSILON || remaining.length === 0) {
    return { kind: 'waste', x: round5(x), z: round5(z), length: round5(L), width: round5(W) };
  }

  const seed = pickSeedForStrip(remaining, items, L, W, stripDir, orientMode);
  if (!seed) {
    return { kind: 'waste', x: round5(x), z: round5(z), length: round5(L), width: round5(W) };
  }
  remaining.splice(seed.remPos, 1);

  if (stripDir === 'rip-first') {
    const stripW = Math.min(seed.pW, W);
    const stripNode = packRipStripTail(
      x,
      z,
      L,
      stripW,
      seed,
      remaining,
      items,
      kerf,
      orientMode,
    );
    const afterW = W - stripW;
    if (afterW <= FIT_EPSILON) {
      return stripNode;
    }
    const kerfUsed = Math.min(kerf, afterW);
    const remW = afterW - kerfUsed;
    const secondNode: GuillotineNode =
      remW > FIT_EPSILON
        ? packRectGuillotine(
            x,
            z + stripW + kerfUsed,
            L,
            remW,
            remaining,
            items,
            kerf,
            stripDir,
            orientMode,
          )
        : {
            kind: 'waste',
            x: round5(x),
            z: round5(z + stripW + kerfUsed),
            length: round5(L),
            width: 0,
          };
    return {
      kind: 'split',
      orientation: 'rip',
      x: round5(x),
      z: round5(z),
      length: round5(L),
      width: round5(W),
      cutPosition: round5(z + stripW),
      cutOffset: round5(stripW),
      kerfUsed: round5(kerfUsed),
      first: stripNode,
      second: secondNode,
    };
  }

  // crosscut-first
  const colL = Math.min(seed.pL, L);
  const colNode = packCrosscutColumnTail(
    x,
    z,
    colL,
    W,
    seed,
    remaining,
    items,
    kerf,
    orientMode,
  );
  const afterL = L - colL;
  if (afterL <= FIT_EPSILON) {
    return colNode;
  }
  const kerfUsed = Math.min(kerf, afterL);
  const remL = afterL - kerfUsed;
  const secondNode: GuillotineNode =
    remL > FIT_EPSILON
      ? packRectGuillotine(
          x + colL + kerfUsed,
          z,
          remL,
          W,
          remaining,
          items,
          kerf,
          stripDir,
          orientMode,
        )
      : {
          kind: 'waste',
          x: round5(x + colL + kerfUsed),
          z: round5(z),
          length: 0,
          width: round5(W),
        };
  return {
    kind: 'split',
    orientation: 'crosscut',
    x: round5(x),
    z: round5(z),
    length: round5(L),
    width: round5(W),
    cutPosition: round5(x + colL),
    cutOffset: round5(colL),
    kerfUsed: round5(kerfUsed),
    first: colNode,
    second: secondNode,
  };
}

function sortPlywoodItemIndices(
  indices: readonly number[],
  items: readonly PlywoodDemandItem[],
  mode: SheetOrderMode,
): number[] {
  return indices.slice().sort((ai, bi) => {
    const a = items[ai];
    const b = items[bi];
    if (mode === 'width-first') {
      if (Math.abs(b.origWidth - a.origWidth) > 1e-4) return b.origWidth - a.origWidth;
      if (Math.abs(b.origLength - a.origLength) > 1e-4) return b.origLength - a.origLength;
    } else if (mode === 'length-first') {
      if (Math.abs(b.origLength - a.origLength) > 1e-4) return b.origLength - a.origLength;
      if (Math.abs(b.origWidth - a.origWidth) > 1e-4) return b.origWidth - a.origWidth;
    } else if (mode === 'area') {
      const areaDiff = b.origLength * b.origWidth - a.origLength * a.origWidth;
      if (Math.abs(areaDiff) > 1e-4) return areaDiff;
    } else {
      // max-side
      const maxDiff = Math.max(b.origLength, b.origWidth) - Math.max(a.origLength, a.origWidth);
      if (Math.abs(maxDiff) > 1e-4) return maxDiff;
      const areaDiff = b.origLength * b.origWidth - a.origLength * a.origWidth;
      if (Math.abs(areaDiff) > 1e-4) return areaDiff;
    }
    const nameCmp = a.partName.localeCompare(b.partName);
    if (nameCmp !== 0) return nameCmp;
    return a.copyIndex - b.copyIndex;
  });
}

function measureGuillotineMetrics(root: GuillotineNode): {
  partCount: number;
  usedArea: number;
  maxWasteArea: number;
  cutCount: number;
} {
  let partCount = 0;
  let usedArea = 0;
  let maxWasteArea = 0;
  let cutCount = 0;

  const walk = (node: GuillotineNode): void => {
    if (node.kind === 'part') {
      partCount += 1;
      usedArea += node.length * node.width;
    } else if (node.kind === 'waste') {
      const a = node.length * node.width;
      if (a > maxWasteArea) maxWasteArea = a;
    } else {
      cutCount += 1;
      walk(node.first);
      walk(node.second);
    }
  };
  walk(root);
  return { partCount, usedArea, maxWasteArea, cutCount };
}

interface SheetCandidateSolution {
  roots: GuillotineNode[];
  sheetCount: number;
  totalWasteArea: number;
  maxWasteOffcut: number;
  totalCuts: number;
}

function packPlywoodGroupToTrees(
  items: readonly PlywoodDemandItem[],
  itemIndices: readonly number[],
  sheetLength: number,
  sheetWidth: number,
  kerf: number,
  allowSheetRotation: boolean,
): GuillotineNode[] {
  if (itemIndices.length === 0) return [];

  const stripDirs: SheetStripDirection[] = ['rip-first', 'crosscut-first'];
  const orderModes: SheetOrderMode[] = ['max-side', 'width-first', 'length-first', 'area'];
  const orientModes: SheetOrientMode[] = allowSheetRotation
    ? ['keep', 'wide-strip', 'narrow-strip']
    : ['keep'];

  let best: SheetCandidateSolution | null = null;
  const totalSheetArea = sheetLength * sheetWidth;

  for (let d = 0; d < stripDirs.length; d++) {
    const stripDir = stripDirs[d];
    for (let m = 0; m < orderModes.length; m++) {
      const orderMode = orderModes[m];
      for (let o = 0; o < orientModes.length; o++) {
        const orientMode = orientModes[o];
        const remaining = sortPlywoodItemIndices(itemIndices, items, orderMode);
        const roots: GuillotineNode[] = [];
        let totalUsedArea = 0;
        let maxWasteOffcut = 0;
        let totalCuts = 0;
        let stalled = false;

        while (remaining.length > 0) {
          const beforeLen = remaining.length;
          const root = packRectGuillotine(
            0,
            0,
            sheetLength,
            sheetWidth,
            remaining,
            items,
            kerf,
            stripDir,
            orientMode,
          );
          if (remaining.length === beforeLen) {
            stalled = true;
            break;
          }
          const metrics = measureGuillotineMetrics(root);
          totalUsedArea += metrics.usedArea;
          if (metrics.maxWasteArea > maxWasteOffcut) {
            maxWasteOffcut = metrics.maxWasteArea;
          }
          totalCuts += metrics.cutCount;
          roots.push(root);
        }

        if (stalled || roots.length === 0) continue;

        const candidate: SheetCandidateSolution = {
          roots,
          sheetCount: roots.length,
          totalWasteArea: Math.max(0, roots.length * totalSheetArea - totalUsedArea),
          maxWasteOffcut,
          totalCuts,
        };

        if (
          !best ||
          candidate.sheetCount < best.sheetCount ||
          (candidate.sheetCount === best.sheetCount &&
            candidate.totalWasteArea < best.totalWasteArea - 1e-3) ||
          (candidate.sheetCount === best.sheetCount &&
            Math.abs(candidate.totalWasteArea - best.totalWasteArea) <= 1e-3 &&
            candidate.maxWasteOffcut > best.maxWasteOffcut + 1e-3) ||
          (candidate.sheetCount === best.sheetCount &&
            Math.abs(candidate.totalWasteArea - best.totalWasteArea) <= 1e-3 &&
            Math.abs(candidate.maxWasteOffcut - best.maxWasteOffcut) <= 1e-3 &&
            candidate.totalCuts < best.totalCuts)
        ) {
          best = candidate;
        }
      }
    }
  }

  return best ? best.roots : [];
}

function buildSheetCutPlanFromTree(
  sheetIndex: number,
  stockProfile: StockProfile,
  sheetLength: number,
  sheetWidth: number,
  sheetLabel: string,
  root: GuillotineNode,
  grainRotationAllowed: boolean,
): SheetCutPlan {
  const placedParts: SheetPlacedPart[] = [];
  const cutLines: SheetCutLine[] = [];
  const cutSteps: SheetCutStep[] = [];
  const announcedNodes = new Set<GuillotineNode>();

  const pushStep = (
    kind: SheetCutStep['kind'],
    text: string,
    resultingPartName?: string,
  ): void => {
    cutSteps.push({
      id: `step-${cutSteps.length + 1}`,
      text,
      kind,
      ...(resultingPartName ? { resultingPartName } : {}),
    });
  };

  const emitPostCutOperations = (node: Extract<GuillotineNode, { kind: 'part' }>): void => {
    const item = node.item;
    if (!item.leftEnd.isSquare) {
      pushStep(
        'trim',
        `Trim left end of ${item.partName} (${item.leftEnd.label.replace(/°/g, ' deg')})`,
        item.partName,
      );
    }
    if (!item.rightEnd.isSquare) {
      pushStep(
        'trim',
        `Trim right end of ${item.partName} (${item.rightEnd.label.replace(/°/g, ' deg')})`,
        item.partName,
      );
    }
    for (let t = 0; t < item.secondaryTrims.length; t++) {
      const st = item.secondaryTrims[t];
      pushStep(
        'trim',
        `Trim ${st.side} corner of ${item.partName} (${st.spec.label.replace(/°/g, ' deg')})`,
        item.partName,
      );
    }
    if (item.joineryFeatures && item.joineryFeatures.length > 0) {
      for (let j = 0; j < item.joineryFeatures.length; j++) {
        const feat = item.joineryFeatures[j];
        pushStep('joinery', `${item.partName}: ${feat.stepDescription}`, item.partName);
      }
    }
  };

  const walk = (node: GuillotineNode, isRoot: boolean): void => {
    if (node.kind === 'waste') return;

    if (node.kind === 'part') {
      const item = node.item;
      const outline2D = transformOutlineForSheet(
        item.outline,
        item.origLength,
        item.origWidth,
        node.rotated,
      );
      const joinery2D = transformJoineryForSheet(
        item.joineryOverlays,
        item.origLength,
        item.origWidth,
        node.rotated,
      );
      placedParts.push({
        partId: item.partId,
        partName: item.partName,
        copyIndex: item.copyIndex,
        x: round5(node.x),
        z: round5(node.z),
        length: round5(node.length),
        width: round5(node.width),
        rotated: node.rotated,
        ...(outline2D ? { outline2D } : {}),
        ...(joinery2D ? { joinery2D } : {}),
        leftCut: item.leftEnd,
        rightCut: item.rightEnd,
      });

      if (!announcedNodes.has(node)) {
        if (isRoot) {
          pushStep(
            'trim',
            `Use full ${sheetLabel} -> ${item.partName}`,
            item.partName,
          );
        } else {
          pushStep(
            'trim',
            `Keep remaining ${formatInchesFraction(node.length)} x ${formatInchesFraction(node.width)} -> ${item.partName}${node.rotated ? ' (rotated 90 deg)' : ''}`,
            item.partName,
          );
        }
      }
      emitPostCutOperations(node);
      return;
    }

    // Guillotine split node
    const offsetStr = formatInchesFraction(node.cutOffset);
    if (node.orientation === 'rip') {
      cutLines.push({
        orientation: 'rip',
        x1: round5(node.x),
        z1: round5(node.cutPosition),
        x2: round5(node.x + node.length),
        z2: round5(node.cutPosition),
        position: round5(node.cutPosition),
        label: `Rip ${offsetStr}`,
      });
      if (node.first.kind === 'part') {
        announcedNodes.add(node.first);
        const rotNote = node.first.rotated ? ' (rotated 90 deg)' : '';
        pushStep(
          'rip',
          `Rip ${offsetStr} wide -> ${node.first.item.partName}${rotNote}`,
          node.first.item.partName,
        );
      } else {
        pushStep(
          'rip',
          `Rip strip at ${offsetStr} wide (${formatInchesFraction(node.length)} long)`,
        );
      }
    } else {
      cutLines.push({
        orientation: 'crosscut',
        x1: round5(node.cutPosition),
        z1: round5(node.z),
        x2: round5(node.cutPosition),
        z2: round5(node.z + node.width),
        position: round5(node.cutPosition),
        label: `Crosscut ${offsetStr}`,
      });
      if (node.first.kind === 'part') {
        announcedNodes.add(node.first);
        const rotNote = node.first.rotated ? ' (rotated 90 deg)' : '';
        pushStep(
          'crosscut',
          `Crosscut ${offsetStr} -> ${node.first.item.partName}${rotNote}`,
          node.first.item.partName,
        );
      } else {
        pushStep(
          'crosscut',
          `Crosscut ${offsetStr} section (${formatInchesFraction(node.width)} wide)`,
        );
      }
    }

    walk(node.first, false);
    walk(node.second, false);
  };

  walk(root, true);

  // Sort placedParts deterministically top-to-bottom (z), then left-to-right (x)
  placedParts.sort((a, b) => {
    if (Math.abs(a.z - b.z) > 1e-4) return a.z - b.z;
    if (Math.abs(a.x - b.x) > 1e-4) return a.x - b.x;
    return a.partName.localeCompare(b.partName) || a.copyIndex - b.copyIndex;
  });

  const totalArea = round5(sheetLength * sheetWidth);
  let usedArea = 0;
  for (let i = 0; i < placedParts.length; i++) {
    usedArea += placedParts[i].length * placedParts[i].width;
  }
  usedArea = round5(usedArea);
  const wasteArea = round5(Math.max(0, totalArea - usedArea));
  const wastePercent =
    totalArea > 0 ? Math.min(100, Math.max(0, (wasteArea / totalArea) * 100)) : 0;

  return {
    sheetIndex,
    stockProfile,
    sheetLength: round5(sheetLength),
    sheetWidth: round5(sheetWidth),
    sheetLabel,
    placedParts,
    cutLines,
    cutSteps,
    usedArea,
    totalArea,
    wasteArea,
    wastePercent,
    grainRotationAllowed,
  };
}

/**
 * Main entry point: generates a kerf-aware cut list (1D lumber boards + 2D guillotine
 * plywood sheets), shopping BOM, and parts schedule from all instantiated Assembly parts.
 */
export function optimizeCutList(
  parts: Map<string, ConvexPart>,
  instances: PartInstance[],
  kerf: number,
  options?: OptimizeCutListOptions,
): CutListResult {
  const safeKerf = Number.isFinite(kerf) && kerf >= 0 ? kerf : 0.125;
  const allowSheetRotation = Boolean(options?.allowSheetRotation);
  const warnings: string[] = [];
  const warningSet = new Set<string>();

  const addWarning = (msg: string) => {
    if (!warningSet.has(msg)) {
      warningSet.add(msg);
      warnings.push(msg);
    }
  };

  if (instances.length === 0) {
    return {
      kerf: safeKerf,
      boards: [],
      sheetPlans: [],
      bom: [],
      schedule: [],
      totalPartLength: 0,
      totalBoardLength: 0,
      overallYieldPercent: 0,
      warnings,
    };
  }

  const groupsMap = new Map<string, DemandGroup>();
  const plywoodGroupsMap = new Map<string, PlywoodDemandGroup>();
  const plywoodCopyCounters = new Map<string, number>();
  const scheduleMap = new Map<string, PartsScheduleRow>();
  const endCutsCache = new Map<
    string,
    {
      leftEnd: EndCutSpec;
      rightEnd: EndCutSpec;
      leftRollDeg: RollAngle;
      rightRollDeg: RollAngle;
      secondaryTrims: SecondaryTrimSpec[];
    }
  >();
  const outlineCache = new Map<string, { outline?: OutlinePoint2D[]; bevelLines?: BevelLine2D[] }>();

  for (let i = 0; i < instances.length; i++) {
    const inst = instances[i];
    const part = parts.get(inst.partId);
    if (!part) {
      addWarning(`Skipped missing part "${inst.partId}" not found in Cut Editor.`);
      continue;
    }
    if (part.discarded) {
      continue;
    }

    const cutLength = round5(part.dimensions.length);
    if (!Number.isFinite(cutLength) || cutLength <= FIT_EPSILON) {
      addWarning(`Skipped part "${part.id}" with non-positive length.`);
      continue;
    }

    let endCuts = endCutsCache.get(part.id);
    if (!endCuts) {
      endCuts = extractPartEndCuts(part);
      endCutsCache.set(part.id, endCuts);
    }

    const isPlywood = part.stockProfile.material === 'plywood';
    const isWidthRipped =
      hasWidthRipFace(part) && part.stockProfile.width - part.dimensions.width > RIP_TOLERANCE;
    const isThicknessRipped =
      hasThicknessRipFace(part) &&
      part.stockProfile.thickness - part.dimensions.thickness > RIP_TOLERANCE;
    const rippedWidth = isWidthRipped
      ? Math.round(part.dimensions.width * RIP_BUCKET_SCALE) / RIP_BUCKET_SCALE
      : undefined;
    const rippedThickness = isThicknessRipped
      ? Math.round(part.dimensions.thickness * RIP_BUCKET_SCALE) / RIP_BUCKET_SCALE
      : undefined;

    // Always record in Parts Schedule (both lumber and plywood)
    const existingRow = scheduleMap.get(part.id);
    if (existingRow) {
      existingRow.quantity += 1;
    } else {
      scheduleMap.set(part.id, {
        partId: part.id,
        quantity: 1,
        stockLabel: part.stockProfile.label,
        ...(rippedWidth !== undefined ? { rippedWidth } : {}),
        ...(rippedThickness !== undefined ? { rippedThickness } : {}),
        cutLength,
        leftEnd: endCuts.leftEnd,
        rightEnd: endCuts.rightEnd,
        endCutsLabel: formatEndCutsSummary(
          endCuts.leftEnd,
          endCuts.rightEnd,
          endCuts.secondaryTrims,
        ),
      });
    }

    if (isPlywood) {
      const partWidth = round5(part.dimensions.width);
      if (!Number.isFinite(partWidth) || partWidth <= FIT_EPSILON) {
        addWarning(`Skipped plywood part "${part.id}" with non-positive width.`);
        continue;
      }

      const thickness = part.stockProfile.thickness;
      const sheetWidth =
        part.stockProfile.width > FIT_EPSILON
          ? part.stockProfile.width
          : DEFAULT_PLYWOOD_SHEET_WIDTH;
      const sheetLength =
        part.stockLength !== undefined && part.stockLength > FIT_EPSILON
          ? part.stockLength
          : DEFAULT_PLYWOOD_SHEET_LENGTH;

      const plyGroupKey = `${Math.round(thickness * 10000)}|${Math.round(sheetWidth * 1000)}|${Math.round(sheetLength * 1000)}`;
      let plyGroup = plywoodGroupsMap.get(plyGroupKey);
      if (!plyGroup) {
        plyGroup = {
          groupKey: plyGroupKey,
          stockProfile: part.stockProfile,
          thickness,
          sheetWidth,
          sheetLength,
          sheetLabel: formatSheetLabel(sheetWidth, sheetLength),
          items: [],
        };
        plywoodGroupsMap.set(plyGroupKey, plyGroup);
      }

      const shapeKey = `ply:${part.id}`;
      let shape = outlineCache.get(shapeKey);
      if (!shape) {
        // Normalize outline across the part's own width (not raw sheet width)
        shape = extractTopDownOutline(part, true);
        outlineCache.set(shapeKey, shape);
      }

      const stockCenterX = part.previewTransform?.stockCenter?.x;
      const stockMinX =
        typeof stockCenterX === 'number' && Number.isFinite(stockCenterX)
          ? stockCenterX - part.dimensions.length / 2
          : 0;
      const stockCenterZ = part.previewTransform?.stockCenter?.z;
      const stockMinZ =
        typeof stockCenterZ === 'number' && Number.isFinite(stockCenterZ)
          ? stockCenterZ - part.dimensions.width / 2
          : 0;
      const stockMaxZ = stockMinZ + part.dimensions.width;
      const joineryFeatures =
        part.joineryFeatures && part.joineryFeatures.length > 0
          ? part.joineryFeatures.slice().sort((a, b) => a.lineNumber - b.lineNumber)
          : undefined;
      const joineryOverlays = extractJoineryOverlays(
        part,
        true,
        stockMinX,
        stockMinZ,
        stockMaxZ,
        cutLength,
      );

      const nextCopy = (plywoodCopyCounters.get(part.id) ?? 0) + 1;
      plywoodCopyCounters.set(part.id, nextCopy);

      plyGroup.items.push({
        partId: part.id,
        partName: part.id,
        copyIndex: nextCopy,
        origLength: cutLength,
        origWidth: partWidth,
        leftEnd: endCuts.leftEnd,
        rightEnd: endCuts.rightEnd,
        secondaryTrims: endCuts.secondaryTrims,
        outline: shape.outline,
        ...(joineryOverlays.length > 0 ? { joineryOverlays } : {}),
        ...(joineryFeatures ? { joineryFeatures } : {}),
        allowRotation: allowSheetRotation,
      });
      continue;
    }

    // Lumber (1D Stock-Unit pipeline — unchanged)
    const widthRipMeta = isWidthRipped ? getRipFaceMeta(part, 'width') : undefined;
    const thicknessRipMeta = isThicknessRipped ? getRipFaceMeta(part, 'thickness') : undefined;
    let shape = outlineCache.get(part.id);
    if (!shape) {
      shape = extractTopDownOutline(part, isWidthRipped);
      outlineCache.set(part.id, shape);
    }

    let rippedNote: string | undefined;
    if (rippedWidth !== undefined && rippedThickness !== undefined) {
      rippedNote = `rip to ${formatInchesFraction(rippedWidth)} wide, ${formatInchesFraction(rippedThickness)} thick`;
    } else if (rippedWidth !== undefined) {
      rippedNote = `rip to ${formatInchesFraction(rippedWidth)}`;
    } else if (rippedThickness !== undefined) {
      rippedNote = `rip to ${formatInchesFraction(rippedThickness)} thick`;
    }

    let groupKey = part.stockProfile.label;
    if (rippedWidth !== undefined) {
      groupKey += `@${rippedWidth}`;
    }
    if (rippedThickness !== undefined) {
      groupKey += `@t${rippedThickness}`;
    }

    const headerLabel =
      rippedNote !== undefined
        ? `${part.stockProfile.label} (${rippedNote})`
        : part.stockProfile.label;

    let group = groupsMap.get(groupKey);
    if (!group) {
      group = {
        groupKey,
        stockProfile: part.stockProfile,
        rippedWidth,
        rippedThickness,
        rippedNote,
        headerLabel,
        partDemands: new Map<string, PartDemand>(),
      };
      groupsMap.set(groupKey, group);
    }

    let partDemand = group.partDemands.get(part.id);
    if (!partDemand) {
      const leftKx = computeProjectedKerf(safeKerf, endCuts.leftEnd);
      const rightKx = computeProjectedKerf(safeKerf, endCuts.rightEnd);
      const stockCenterX = part.previewTransform?.stockCenter?.x;
      const stockMinX =
        typeof stockCenterX === 'number' && Number.isFinite(stockCenterX)
          ? stockCenterX - part.dimensions.length / 2
          : 0;
      const stockMaxX = stockMinX + part.dimensions.length;
      const stockCenterY = part.previewTransform?.stockCenter?.y;
      const stockMinY =
        typeof stockCenterY === 'number' && Number.isFinite(stockCenterY)
          ? stockCenterY - part.dimensions.thickness / 2
          : 0;
      const stockMaxY = stockMinY + part.dimensions.thickness;
      const stockCenterZ = part.previewTransform?.stockCenter?.z;
      const stockMinZ =
        typeof stockCenterZ === 'number' && Number.isFinite(stockCenterZ)
          ? stockCenterZ - part.dimensions.width / 2
          : 0;
      const stockMaxZ = stockMinZ + part.dimensions.width;
      const joineryFeatures =
        part.joineryFeatures && part.joineryFeatures.length > 0
          ? part.joineryFeatures.slice().sort((a, b) => a.lineNumber - b.lineNumber)
          : undefined;
      const joineryOverlays = extractJoineryOverlays(
        part,
        isWidthRipped,
        stockMinX,
        stockMinZ,
        stockMaxZ,
        cutLength,
      );

      partDemand = {
        part,
        cutLength,
        stockMinX,
        stockMaxX,
        stockMinY,
        stockMaxY,
        stockMinZ,
        stockMaxZ,
        leftEnd: endCuts.leftEnd,
        rightEnd: endCuts.rightEnd,
        leftRollDeg: endCuts.leftRollDeg,
        rightRollDeg: endCuts.rightRollDeg,
        secondaryTrims: endCuts.secondaryTrims,
        ...(widthRipMeta?.bevelDeg !== undefined ? { ripBevelDeg: widthRipMeta.bevelDeg } : {}),
        ...(widthRipMeta ? { ripRollDeg: widthRipMeta.rollDeg } : {}),
        ...(thicknessRipMeta?.bevelDeg !== undefined
          ? { resawBevelDeg: thicknessRipMeta.bevelDeg }
          : {}),
        ...(thicknessRipMeta ? { resawRollDeg: thicknessRipMeta.rollDeg } : {}),
        leftKx,
        rightKx,
        outline: shape.outline,
        bevelLines: shape.bevelLines,
        ...(joineryOverlays.length > 0 ? { joineryOverlays } : {}),
        ...(joineryFeatures ? { joineryFeatures } : {}),
        instanceIds: [],
      };
      group.partDemands.set(part.id, partDemand);
    }
    partDemand.instanceIds.push(inst.id);
  }

  // Sort groups deterministically: stockLabel asc, unripped before ripped, wider/thicker rips first
  const sortedGroups = Array.from(groupsMap.values()).sort((a, b) => {
    const labelCmp = a.stockProfile.label.localeCompare(b.stockProfile.label);
    if (labelCmp !== 0) return labelCmp;
    const aRipped = a.rippedWidth !== undefined || a.rippedThickness !== undefined;
    const bRipped = b.rippedWidth !== undefined || b.rippedThickness !== undefined;
    if (!aRipped && bRipped) return -1;
    if (aRipped && !bRipped) return 1;
    if (a.rippedWidth !== b.rippedWidth) {
      if (a.rippedWidth === undefined) return -1;
      if (b.rippedWidth === undefined) return 1;
      return b.rippedWidth - a.rippedWidth;
    }
    if (a.rippedThickness !== b.rippedThickness) {
      if (a.rippedThickness === undefined) return -1;
      if (b.rippedThickness === undefined) return 1;
      return b.rippedThickness - a.rippedThickness;
    }
    return 0;
  });

  const boards: BoardCutPlan[] = [];
  let nextBoardIndex = 1;

  for (let g = 0; g < sortedGroups.length; g++) {
    const group = sortedGroups[g];
    const stockUnits = buildStockUnitsForGroup(group);
    const standardItems: SolverItem[] = [];
    const customUnits: StockUnit[] = [];

    for (let i = 0; i < stockUnits.length; i++) {
      const unit = stockUnits[i];
      if (unit.length > MAX_STANDARD_BOARD_LENGTH + FIT_EPSILON) {
        customUnits.push(unit);
      } else {
        const isOversized = unit.length > DEFAULT_BOARD_LENGTH + FIT_EPSILON;
        standardItems.push({
          unit,
          length: unit.length,
          leftKx: unit.leftKx,
          rightKx: unit.rightKx,
          isOversized,
          signature: `${unit.length.toFixed(5)}|${unit.leftKx.toFixed(5)}|${unit.rightKx.toFixed(5)}|${isOversized ? 1 : 0}`,
        });
      }
    }

    // Sort descending by unit length, then max kerf descending, then deterministic sortKey
    standardItems.sort((a, b) => {
      if (b.length !== a.length) return b.length - a.length;
      const maxKerfDiff = Math.max(b.leftKx, b.rightKx) - Math.max(a.leftKx, a.rightKx);
      if (Math.abs(maxKerfDiff) > 1e-9) return maxKerfDiff;
      return a.unit.sortKey.localeCompare(b.unit.sortKey);
    });

    if (standardItems.length > 0) {
      const solution =
        standardItems.length <= BNB_MAX_ITEMS
          ? solveBranchAndBound(standardItems, safeKerf)
          : improveWithTwoOpt(solveBfd(standardItems));

      // Order boards within the group: longer boards first, then higher used length
      const orderedBins = solution.bins
        .slice()
        .sort((a, b) => b.boardLength - a.boardLength || b.usedFit - a.usedFit);

      for (let b = 0; b < orderedBins.length; b++) {
        const bin = orderedBins[b];
        boards.push(
          buildBoardCutPlan(
            nextBoardIndex++,
            group,
            bin.items.map((x) => x.unit),
            bin.boardLength,
            false,
          ),
        );
      }
    }

    // Handle stock units exceeding 192" (16') with custom-length boards & warning banner
    customUnits.sort((a, b) => b.length - a.length);
    for (let i = 0; i < customUnits.length; i++) {
      const unit = customUnits[i];
      const customLen = Math.ceil(unit.length - FIT_EPSILON);
      const label =
        unit.pieces.length === 1
          ? `Part "${unit.pieces[0].demand.partId}"`
          : `Stock unit (${unit.pieces.map((p) => p.demand.partId).join(', ')})`;
      addWarning(
        `${label} (${formatInchesFraction(unit.length)}) exceeds 16' (192") standard lumber; using custom ${formatBoardLengthLabel(customLen)} board.`,
      );
      boards.push(buildBoardCutPlan(nextBoardIndex++, group, [unit], customLen, true));
    }
  }

  // Pack 2D plywood sheet goods groups via recursive guillotine bin packer
  const sortedPlywoodGroups = Array.from(plywoodGroupsMap.values()).sort((a, b) => {
    if (Math.abs(b.thickness - a.thickness) > 1e-5) return b.thickness - a.thickness;
    const areaDiff = b.sheetLength * b.sheetWidth - a.sheetLength * a.sheetWidth;
    if (Math.abs(areaDiff) > 1e-4) return areaDiff;
    return b.sheetWidth - a.sheetWidth;
  });

  const sheetPlans: SheetCutPlan[] = [];
  const plywoodBomEntries: BomEntry[] = [];
  let nextSheetIndex = 1;

  for (let g = 0; g < sortedPlywoodGroups.length; g++) {
    const plyGroup = sortedPlywoodGroups[g];
    const standardIndices: number[] = [];
    const oversizedIndices: number[] = [];

    for (let i = 0; i < plyGroup.items.length; i++) {
      const item = plyGroup.items[i];
      const fitsUnrotated =
        item.origLength <= plyGroup.sheetLength + FIT_EPSILON &&
        item.origWidth <= plyGroup.sheetWidth + FIT_EPSILON;
      const fitsRotated =
        item.origWidth <= plyGroup.sheetLength + FIT_EPSILON &&
        item.origLength <= plyGroup.sheetWidth + FIT_EPSILON;

      if (fitsUnrotated) {
        standardIndices.push(i);
      } else if (fitsRotated) {
        if (!item.allowRotation) {
          item.allowRotation = true;
          addWarning(
            `Part "${item.partName}" (${formatInchesFraction(item.origLength)} × ${formatInchesFraction(item.origWidth)}) only fits on ${plyGroup.sheetLabel} when rotated 90° across grain.`,
          );
        }
        standardIndices.push(i);
      } else {
        oversizedIndices.push(i);
      }
    }

    const groupTrees = packPlywoodGroupToTrees(
      plyGroup.items,
      standardIndices,
      plyGroup.sheetLength,
      plyGroup.sheetWidth,
      safeKerf,
      allowSheetRotation,
    );

    const groupSheetPlans: SheetCutPlan[] = [];
    for (let s = 0; s < groupTrees.length; s++) {
      const plan = buildSheetCutPlanFromTree(
        nextSheetIndex++,
        plyGroup.stockProfile,
        plyGroup.sheetLength,
        plyGroup.sheetWidth,
        plyGroup.sheetLabel,
        groupTrees[s],
        allowSheetRotation,
      );
      sheetPlans.push(plan);
      groupSheetPlans.push(plan);
    }

    if (groupSheetPlans.length > 0) {
      plywoodBomEntries.push({
        stockLabel: `${formatPlywoodThickness(plyGroup.thickness)} Plywood`,
        boardLength: plyGroup.sheetLength,
        boardLengthLabel: plyGroup.sheetLabel,
        quantity: groupSheetPlans.length,
        material: 'plywood',
        sheetWidth: plyGroup.sheetWidth,
        sheetLength: plyGroup.sheetLength,
      });
    }

    // Handle any plywood parts exceeding the declared sheet dimensions
    for (let i = 0; i < oversizedIndices.length; i++) {
      const item = plyGroup.items[oversizedIndices[i]];
      const customL = Math.max(plyGroup.sheetLength, Math.ceil(item.origLength - FIT_EPSILON));
      const customW = Math.max(plyGroup.sheetWidth, Math.ceil(item.origWidth - FIT_EPSILON));
      const customLabel = `${formatSheetLabel(customW, customL)} (custom)`;
      addWarning(
        `Part "${item.partName}" (${formatInchesFraction(item.origLength)} × ${formatInchesFraction(item.origWidth)}) exceeds ${plyGroup.sheetLabel}; using custom ${formatSheetLabel(customW, customL)}.`,
      );
      const customTrees = packPlywoodGroupToTrees(
        plyGroup.items,
        [oversizedIndices[i]],
        customL,
        customW,
        safeKerf,
        allowSheetRotation,
      );
      for (let s = 0; s < customTrees.length; s++) {
        sheetPlans.push(
          buildSheetCutPlanFromTree(
            nextSheetIndex++,
            plyGroup.stockProfile,
            customL,
            customW,
            customLabel,
            customTrees[s],
            allowSheetRotation,
          ),
        );
      }
      plywoodBomEntries.push({
        stockLabel: `${formatPlywoodThickness(plyGroup.thickness)} Plywood`,
        boardLength: customL,
        boardLengthLabel: customLabel,
        quantity: 1,
        isCustomLength: true,
        material: 'plywood',
        sheetWidth: customW,
        sheetLength: customL,
      });
    }
  }

  // Aggregate BOM entries (lumber first, then plywood sheets)
  const bomMap = new Map<string, BomEntry>();
  for (let i = 0; i < boards.length; i++) {
    const board = boards[i];
    const key = `${board.groupKey}|${board.boardLength}|${board.isCustomLength ? 1 : 0}`;
    const existing = bomMap.get(key);
    if (existing) {
      existing.quantity += 1;
    } else {
      const group = groupsMap.get(board.groupKey);
      bomMap.set(key, {
        stockLabel: board.stockProfile.label,
        boardLength: board.boardLength,
        boardLengthLabel: formatBoardLengthLabel(board.boardLength),
        quantity: 1,
        ...(group?.rippedNote ? { rippedNote: group.rippedNote } : {}),
        ...(board.isCustomLength ? { isCustomLength: true } : {}),
      });
    }
  }

  const lumberBom = Array.from(bomMap.values()).sort((a, b) => {
    const stockCmp = a.stockLabel.localeCompare(b.stockLabel);
    if (stockCmp !== 0) return stockCmp;
    if (!a.rippedNote && b.rippedNote) return -1;
    if (a.rippedNote && !b.rippedNote) return 1;
    if (a.rippedNote && b.rippedNote) {
      const ripCmp = a.rippedNote.localeCompare(b.rippedNote);
      if (ripCmp !== 0) return ripCmp;
    }
    return a.boardLength - b.boardLength;
  });

  const bom: BomEntry[] = [...lumberBom, ...plywoodBomEntries];

  // Sort parts schedule deterministically
  const schedule = Array.from(scheduleMap.values()).sort((a, b) => {
    const stockCmp = a.stockLabel.localeCompare(b.stockLabel);
    if (stockCmp !== 0) return stockCmp;
    if (b.cutLength !== a.cutLength) return b.cutLength - a.cutLength;
    return a.partId.localeCompare(b.partId);
  });

  // Overall totals & yield
  let totalPartLength = 0;
  let totalBoardLength = 0;
  let totalLumberUsedArea = 0;
  let totalLumberStockArea = 0;
  for (let i = 0; i < boards.length; i++) {
    const board = boards[i];
    totalBoardLength += board.boardLength;
    const boardW = board.stockProfile.width;
    totalLumberStockArea += board.boardLength * boardW;
    const segW = board.rippedWidth ?? boardW;
    for (let s = 0; s < board.segments.length; s++) {
      totalPartLength += board.segments[s].cutLength;
      totalLumberUsedArea += board.segments[s].cutLength * segW;
    }
  }
  totalPartLength = round5(totalPartLength);

  let totalSheetUsedArea = 0;
  let totalSheetStockArea = 0;
  for (let i = 0; i < sheetPlans.length; i++) {
    totalSheetUsedArea += sheetPlans[i].usedArea;
    totalSheetStockArea += sheetPlans[i].totalArea;
  }

  let overallYieldPercent = 0;
  if (boards.length > 0 && sheetPlans.length === 0) {
    overallYieldPercent =
      totalBoardLength > 0
        ? Math.min(100, Math.max(0, (totalPartLength / totalBoardLength) * 100))
        : 0;
  } else if (sheetPlans.length > 0 && boards.length === 0) {
    overallYieldPercent =
      totalSheetStockArea > 0
        ? Math.min(100, Math.max(0, (totalSheetUsedArea / totalSheetStockArea) * 100))
        : 0;
  } else if (boards.length > 0 && sheetPlans.length > 0) {
    const combinedStockArea = totalLumberStockArea + totalSheetStockArea;
    const combinedUsedArea = totalLumberUsedArea + totalSheetUsedArea;
    overallYieldPercent =
      combinedStockArea > 0
        ? Math.min(100, Math.max(0, (combinedUsedArea / combinedStockArea) * 100))
        : 0;
  }

  return {
    kerf: safeKerf,
    boards,
    sheetPlans,
    bom,
    schedule,
    totalPartLength,
    totalBoardLength,
    overallYieldPercent,
    warnings,
  };
}
