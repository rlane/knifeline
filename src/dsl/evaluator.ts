/**
 * Sequential Cut DSL Evaluator (Sections 3.3, 3.4, 4.1–4.3).
 *
 * Executes parsed DSL statements against the convex half-space engine to produce:
 * - `parts`: surviving named non-`_` ConvexParts (centered at local origin)
 * - `previewParts`: all final leaf pieces (kept + discarded + anonymous) with
 *   stockIndex metadata and collision-free cumulative explodeOffset vectors
 * - `cutPlanes`: stock-local cut plane overlays keyed by 1-based line number
 * - `diagnostics`: static + runtime diagnostics with 1-based line numbers
 */

import type {
  ConvexPart,
  CutMeta,
  CutPlaneMeta,
  Diagnostic,
  EvaluationResult,
  Face,
  JoineryFeatureMeta,
  ShopPreferences,
  Vec3,
} from '../types.ts';
import {
  anchorCutPlane,
  centerPartOrigin,
  clipPartByHalfSpace,
  computeBoundingBox,
  computeCrosscutNormal,
  computeRipNormal,
  createBoxPart,
  rotateVecAroundX,
  splitPartByPlane,
  subtractConvexVolumeFromPart,
  vec3,
  vecAdd,
  vecCross,
  vecDot,
  vecNeg,
  vecNormalize,
  vecScale,
  vecSub,
  type BoundingBox3,
  type HalfSpacePlane,
} from '../geometry/halfSpace.ts';
import { formatAngle, formatInches } from './units.ts';
import type { ExternalVariable } from './expr.ts';
import { isDiscardedName, parseCutScript, type OutputBinding } from './parser.ts';
import {
  DEFAULT_SHOP_PREFERENCES,
  lintCutEvents,
  type CutAuditEvent,
} from './cutLint.ts';
export { DEFAULT_SHOP_PREFERENCES };

export const DEFAULT_KERF = 0.125;
export const DEFAULT_EXPLODE_GAP = 2.0;
export const DEFAULT_STOCK_Z_GAP = 10.0;

/**
 * Worked Sawhorse example from Section 3.4 of docs/design-doc.md.
 */
export const SAWHORSE_DSL = `# Sawhorse top beam, legs, and braces from 2x4 stock
stock 2x4 8'
trim left 1/4"
crosscut 32" miter 15 as leg
crosscut 36" as top_beam
crosscut 14" as brace

# Angle the opposite end of the leg parallel to the first cut (0" long-point trim)
select leg
trim left 0" miter 15

# Gussets from 1x6 stock
stock 1x6 4'
crosscut 10" miter 45 as gusset
select gusset
trim left 0" miter -45
`;

export interface EvaluateOptions {
  /** Saw blade kerf width in inches (default 0.125) */
  kerf?: number;
  /** Gap between exploded pieces in inches (default 2.0) */
  explodeGap?: number;
  /** External named variables sourced from Drawing constraints */
  externalVars?: ReadonlyMap<string, ExternalVariable>;
  /** Project-wide muted Cut Editor lint rule codes */
  mutedLintRules?: readonly string[];
  /** App-wide shop tool-capacity & safety threshold overrides */
  shopPreferences?: Partial<ShopPreferences>;
}

type RollAngle = 0 | 90 | 180 | 270;

function normalizeRollDeg(deg: number): RollAngle {
  const mod = ((Math.round(deg) % 360) + 360) % 360;
  if (mod === 90 || mod === 180 || mod === 270) return mod;
  return 0;
}

interface WorkingPiece {
  key: string;
  /** Logical piece identity preserved across in-place trims & joinery cuts */
  pieceGroupId: string;
  /** User-facing part name if named, or undefined if anonymous (unnamed remainder / stock) */
  name?: string;
  discarded: boolean;
  stockIndex: number;
  sourceLine: number;
  /** Cumulative 90° roll around grain axis +X (board stays flat; saw plane rotates by R_X(-rollDeg)) */
  rollDeg: RollAngle;
  /** Uncentered stock-local polyhedron */
  part: ConvexPart;
}

interface LeafNode {
  kind: 'leaf';
  pieceKey: string;
  extraPlanes: CutPlaneMeta[];
}

interface SplitNode {
  kind: 'split';
  /** Unit normal pointing from `left` subtree toward `right` subtree */
  normal: Vec3;
  left: TreeNode;
  right: TreeNode;
  cutPlane: CutPlaneMeta;
}

type TreeNode = LeafNode | SplitNode;

function formatCutLabel(
  distance: number,
  miterDeg: number,
  bevelDeg: number,
  rollDeg: RollAngle = 0,
): string {
  const parts = [formatInches(distance)];
  if (Math.abs(miterDeg) > 1e-6) {
    parts.push(`${formatAngle(miterDeg)} miter`);
  }
  if (Math.abs(bevelDeg) > 1e-6) {
    parts.push(`${formatAngle(bevelDeg)} bevel`);
  }
  if (rollDeg !== 0) {
    parts.push(`rolled ${rollDeg}°`);
  }
  return parts.join(' · ');
}

function formatJoineryRollPhrase(rollDeg: RollAngle): string {
  switch (rollDeg) {
    case 180:
      return 'bottom face (after Roll 180 deg)';
    case 90:
      return 'back edge (after Roll 90 deg)';
    case 270:
      return 'front edge (after Roll 270 deg)';
    default:
      return 'top face';
  }
}

function formatWinAnsiAngleDeg(deg: number): string {
  const rounded = Math.round(deg * 100) / 100;
  const clean = Object.is(rounded, -0) || Math.abs(rounded) < 1e-6 ? 0 : rounded;
  return `${clean} deg`;
}

function computeSawSpaceBoundingBox(part: ConvexPart, rollDeg: RollAngle): BoundingBox3 {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const face of part.faces) {
    for (const v of face.vertices) {
      const sv = rollDeg === 0 ? v : rotateVecAroundX(v, rollDeg);
      if (sv.x < minX) minX = sv.x;
      if (sv.y < minY) minY = sv.y;
      if (sv.z < minZ) minZ = sv.z;
      if (sv.x > maxX) maxX = sv.x;
      if (sv.y > maxY) maxY = sv.y;
      if (sv.z > maxZ) maxZ = sv.z;
    }
  }

  if (!Number.isFinite(minX)) {
    const zero = vec3(0, 0, 0);
    return { min: zero, max: zero, size: zero, center: zero };
  }

  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    size: { x: maxX - minX, y: maxY - minY, z: maxZ - minZ },
    center: {
      x: (minX + maxX) * 0.5,
      y: (minY + maxY) * 0.5,
      z: (minZ + maxZ) * 0.5,
    },
  };
}

function computeStockExtentsFromSawCorners(
  sawCorners: readonly Vec3[],
  rollDeg: RollAngle,
  stockBbox: BoundingBox3,
): { xMin: number; xMax: number; zMin: number; zMax: number } {
  let xMin = Infinity;
  let xMax = -Infinity;
  let zMin = Infinity;
  let zMax = -Infinity;

  for (const sc of sawCorners) {
    const v = rollDeg === 0 ? sc : rotateVecAroundX(sc, -rollDeg);
    if (v.x < xMin) xMin = v.x;
    if (v.x > xMax) xMax = v.x;
    if (v.z < zMin) zMin = v.z;
    if (v.z > zMax) zMax = v.z;
  }

  return {
    xMin: Math.max(stockBbox.min.x, Math.min(stockBbox.max.x, xMin)),
    xMax: Math.max(stockBbox.min.x, Math.min(stockBbox.max.x, xMax)),
    zMin: Math.max(stockBbox.min.z, Math.min(stockBbox.max.z, zMin)),
    zMax: Math.max(stockBbox.min.z, Math.min(stockBbox.max.z, zMax)),
  };
}

function computeProjectedPlaneSizeFromSawCorners(
  sawCorners: readonly Vec3[],
  rollDeg: RollAngle,
  planeNormal: Vec3,
): { width: number; height: number } {
  const { u, v } = computeCutPlaneBasis(planeNormal);
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;

  for (const sc of sawCorners) {
    const pt = rollDeg === 0 ? sc : rotateVecAroundX(sc, -rollDeg);
    const pu = vecDot(pt, u);
    const pv = vecDot(pt, v);
    if (pu < minU) minU = pu;
    if (pu > maxU) maxU = pu;
    if (pv < minV) minV = pv;
    if (pv > maxV) maxV = pv;
  }

  if (!Number.isFinite(minU)) {
    return { width: 1, height: 1 };
  }
  return {
    width: Math.max(0.05, maxU - minU),
    height: Math.max(0.05, maxV - minV),
  };
}

function projectPointToPlane(point: Vec3, normal: Vec3, distance: number): Vec3 {
  const signed = vecDot(normal, point) - distance;
  return vecAdd(point, vecScale(normal, -signed));
}

/**
 * Right-handed orthonormal basis (u -> local width, v -> local height, n -> plane normal)
 * shared by the Cut DSL evaluator and CutPreviewScene so cut-plane quads align identically.
 */
export function computeCutPlaneBasis(normal: Vec3): {
  u: Vec3;
  v: Vec3;
  n: Vec3;
} {
  const n = vecNormalize(normal);
  const refUp = Math.abs(n.y) < 0.99 ? vec3(0, 1, 0) : vec3(1, 0, 0);
  const u = vecNormalize(vecCross(refUp, n));
  const v = vecNormalize(vecCross(n, u));
  return { u, v, n };
}

function findCutFace(part: ConvexPart, lineNumber: number): Face | undefined {
  return part.faces.find(
    (f) => f.origin === 'cut' && f.cutMeta?.lineNumber === lineNumber,
  );
}

function computeCutPlaneGeometry(
  normal: Vec3,
  fallbackDistance: number,
  fallbackBbox: BoundingBox3,
  faceA?: Face,
  faceB?: Face,
): { center: Vec3; distance: number; size: { width: number; height: number } } {
  const { u, v, n } = computeCutPlaneBasis(normal);

  let center: Vec3;
  if (faceA && faceB) {
    center = vecScale(vecAdd(faceA.centroid, faceB.centroid), 0.5);
  } else if (faceA) {
    center = faceA.centroid;
  } else if (faceB) {
    center = faceB.centroid;
  } else {
    center = projectPointToPlane(fallbackBbox.center, n, fallbackDistance);
  }

  const distance = vecDot(n, center);

  const faces: Face[] = [];
  if (faceA) faces.push(faceA);
  if (faceB) faces.push(faceB);

  if (faces.length === 0) {
    return {
      center,
      distance,
      size: { width: fallbackBbox.size.z + 2, height: fallbackBbox.size.y + 2 },
    };
  }

  let maxAbsU = 0;
  let maxAbsV = 0;
  for (const face of faces) {
    for (const vert of face.vertices) {
      const rel = vecSub(vert, center);
      const du = Math.abs(vecDot(rel, u));
      const dv = Math.abs(vecDot(rel, v));
      if (du > maxAbsU) maxAbsU = du;
      if (dv > maxAbsV) maxAbsV = dv;
    }
  }

  return {
    center,
    distance,
    size: {
      width: 2 * maxAbsU + 2,
      height: 2 * maxAbsV + 2,
    },
  };
}

function averageLeafOffsets(
  keys: readonly string[],
  leafOffsets: Map<string, Vec3>,
): Vec3 {
  if (keys.length === 0) return vec3(0, 0, 0);
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const k of keys) {
    const o = leafOffsets.get(k) ?? vec3(0, 0, 0);
    sx += o.x;
    sy += o.y;
    sz += o.z;
  }
  const inv = 1 / keys.length;
  return vec3(sx * inv, sy * inv, sz * inv);
}

function collectLeafKeys(node: TreeNode, out: string[]): void {
  if (node.kind === 'leaf') {
    out.push(node.pieceKey);
  } else {
    collectLeafKeys(node.left, out);
    collectLeafKeys(node.right, out);
  }
}

function shiftSubtree(
  node: TreeNode,
  delta: Vec3,
  leafOffsets: Map<string, Vec3>,
): void {
  if (node.kind === 'leaf') {
    const cur = leafOffsets.get(node.pieceKey) ?? vec3(0, 0, 0);
    leafOffsets.set(node.pieceKey, vecAdd(cur, delta));
    for (const p of node.extraPlanes) {
      p.explodeOffset = vecAdd(p.explodeOffset, delta);
    }
  } else {
    node.cutPlane.explodeOffset = vecAdd(node.cutPlane.explodeOffset, delta);
    shiftSubtree(node.left, delta, leafOffsets);
    shiftSubtree(node.right, delta, leafOffsets);
  }
}

/**
 * Recursively computes collision-free cumulative explode offsets for every leaf
 * and cut plane in a stock board's split tree.
 */
function resolveTreeExplosion(
  node: TreeNode,
  gap: number,
  leafOffsets: Map<string, Vec3>,
  pieces: Map<string, WorkingPiece>,
): void {
  if (node.kind === 'leaf') {
    if (!leafOffsets.has(node.pieceKey)) {
      leafOffsets.set(node.pieceKey, vec3(0, 0, 0));
    }
    return;
  }

  resolveTreeExplosion(node.left, gap, leafOffsets, pieces);
  resolveTreeExplosion(node.right, gap, leafOffsets, pieces);

  const leftKeys: string[] = [];
  const rightKeys: string[] = [];
  collectLeafKeys(node.left, leftKeys);
  collectLeafKeys(node.right, rightKeys);

  let leftMax = -Infinity;
  for (const k of leftKeys) {
    const proj = vecDot(leafOffsets.get(k) ?? vec3(0, 0, 0), node.normal);
    if (proj > leftMax) leftMax = proj;
  }
  if (!Number.isFinite(leftMax)) leftMax = 0;

  let rightMin = Infinity;
  for (const k of rightKeys) {
    const proj = vecDot(leafOffsets.get(k) ?? vec3(0, 0, 0), node.normal);
    if (proj < rightMin) rightMin = proj;
  }
  if (!Number.isFinite(rightMin)) rightMin = 0;

  const currentSep = rightMin - leftMax;
  const needed = Math.max(0, gap - currentSep);
  if (needed > 0) {
    shiftSubtree(node.left, vecScale(node.normal, -0.5 * needed), leafOffsets);
    shiftSubtree(node.right, vecScale(node.normal, 0.5 * needed), leafOffsets);
  }

  // Place this split's cut plane at the exact full-3D midpoint between the exploded
  // leaves on each side that own this cut's faces (preserving perpendicular shifts
  // from chained mixed-angle cuts).
  const lineNumber = node.cutPlane.lineNumber;
  let leftRefKeys = leftKeys.filter((k) => {
    const wp = pieces.get(k);
    return wp !== undefined && findCutFace(wp.part, lineNumber) !== undefined;
  });
  let rightRefKeys = rightKeys.filter((k) => {
    const wp = pieces.get(k);
    return wp !== undefined && findCutFace(wp.part, lineNumber) !== undefined;
  });

  if (leftRefKeys.length === 0) {
    const leftMaxAfter = leftMax - 0.5 * needed;
    leftRefKeys = leftKeys.filter(
      (k) =>
        Math.abs(
          vecDot(leafOffsets.get(k) ?? vec3(0, 0, 0), node.normal) - leftMaxAfter,
        ) <= 1e-5,
    );
    if (leftRefKeys.length === 0) leftRefKeys = leftKeys;
  }
  if (rightRefKeys.length === 0) {
    const rightMinAfter = rightMin + 0.5 * needed;
    rightRefKeys = rightKeys.filter(
      (k) =>
        Math.abs(
          vecDot(leafOffsets.get(k) ?? vec3(0, 0, 0), node.normal) - rightMinAfter,
        ) <= 1e-5,
    );
    if (rightRefKeys.length === 0) rightRefKeys = rightKeys;
  }

  const avgLeft = averageLeafOffsets(leftRefKeys, leafOffsets);
  const avgRight = averageLeafOffsets(rightRefKeys, leafOffsets);
  node.cutPlane.explodeOffset = vecScale(vecAdd(avgLeft, avgRight), 0.5);
}

/**
 * Compute cumulative `+Z` board offsets for multi-stock Cut Editor layout
 * so boards declared by multiple `stock` statements never overlap.
 */
export function computeStockLayoutOffsets(
  previewParts: readonly ConvexPart[],
  gap: number = DEFAULT_STOCK_Z_GAP,
): Map<number, number> {
  const maxWidthByStock = new Map<number, number>();
  for (const part of previewParts) {
    const idx = part.stockIndex ?? 0;
    const width = Math.max(part.stockProfile.width, part.dimensions.width);
    const prev = maxWidthByStock.get(idx) ?? 0;
    if (width > prev) maxWidthByStock.set(idx, width);
  }

  const sortedIndices = Array.from(maxWidthByStock.keys()).sort((a, b) => a - b);
  const offsets = new Map<number, number>();
  let cursorZ = 0;
  for (const idx of sortedIndices) {
    offsets.set(idx, cursorZ);
    cursorZ += (maxWidthByStock.get(idx) ?? 0) + gap;
  }
  return offsets;
}

/**
 * Parse and sequentially evaluate a Cut DSL script.
 */
export function evaluateCutScript(
  script: string,
  kerfOrOptions?: number | EvaluateOptions,
  extraOptions?: {
    externalVars?: ReadonlyMap<string, ExternalVariable>;
    mutedLintRules?: readonly string[];
    shopPreferences?: Partial<ShopPreferences>;
  },
): EvaluationResult {
  const kerf =
    typeof kerfOrOptions === 'number'
      ? kerfOrOptions
      : (kerfOrOptions?.kerf ?? DEFAULT_KERF);
  const explodeGap =
    typeof kerfOrOptions === 'number'
      ? DEFAULT_EXPLODE_GAP
      : (kerfOrOptions?.explodeGap ?? DEFAULT_EXPLODE_GAP);
  const externalVars =
    extraOptions?.externalVars ??
    (typeof kerfOrOptions === 'object' ? kerfOrOptions?.externalVars : undefined);
  const mutedLintRules =
    extraOptions?.mutedLintRules ??
    (typeof kerfOrOptions === 'object' ? kerfOrOptions?.mutedLintRules : undefined);
  const shopPreferences =
    extraOptions?.shopPreferences ??
    (typeof kerfOrOptions === 'object' ? kerfOrOptions?.shopPreferences : undefined);

  const { statements, diagnostics: parseDiagnostics } = parseCutScript(
    script,
    externalVars ? { externalVars } : undefined,
  );
  const diagnostics: Diagnostic[] = [...parseDiagnostics];
  const auditEvents: CutAuditEvent[] = [];
  const stockRecords: Array<{ lineNumber: number; stockIndex: number; length: number }> = [];
  const cutPlanes: CutPlaneMeta[] = [];

  let nextKeyId = 0;
  const allocKey = (prefix: string): string => `${prefix}_${nextKeyId++}`;

  const pieces = new Map<string, WorkingPiece>(); // surviving leaf pieces (including discarded/anon)
  const namedLookup = new Map<string, string>(); // user name -> pieceKey
  const leafNodes = new Map<string, LeafNode>(); // pieceKey -> leaf node in its stock tree
  const stockTrees: TreeNode[] = [];
  let stockCount = 0;
  let activeKey: string | null = null;

  const replaceLeafWithSplit = (
    parentKey: string,
    normal: Vec3,
    leftKey: string,
    rightKey: string,
    cutPlane: CutPlaneMeta,
  ): void => {
    const oldLeaf = leafNodes.get(parentKey);
    if (!oldLeaf) return;

    const leftPiece = pieces.get(leftKey);
    const rightPiece = pieces.get(rightKey);
    const leftExtraPlanes: CutPlaneMeta[] = [];
    const rightExtraPlanes: CutPlaneMeta[] = [];
    for (const p of oldLeaf.extraPlanes) {
      const onLeft = leftPiece ? findCutFace(leftPiece.part, p.lineNumber) !== undefined : false;
      const onRight = rightPiece ? findCutFace(rightPiece.part, p.lineNumber) !== undefined : false;
      if (onRight && !onLeft) {
        rightExtraPlanes.push(p);
      } else {
        leftExtraPlanes.push(p);
      }
    }

    const leftLeaf: LeafNode = { kind: 'leaf', pieceKey: leftKey, extraPlanes: leftExtraPlanes };
    const rightLeaf: LeafNode = { kind: 'leaf', pieceKey: rightKey, extraPlanes: rightExtraPlanes };
    leafNodes.delete(parentKey);
    leafNodes.set(leftKey, leftLeaf);
    leafNodes.set(rightKey, rightLeaf);

    // Mutate oldLeaf's parent reference by converting via a tiny recursive replace on its stock tree
    const splitNode: SplitNode = {
      kind: 'split',
      normal,
      left: leftLeaf,
      right: rightLeaf,
      cutPlane,
    };

    const replaceInTree = (node: TreeNode): TreeNode => {
      if (node === oldLeaf) return splitNode;
      if (node.kind === 'split') {
        node.left = replaceInTree(node.left);
        node.right = replaceInTree(node.right);
      }
      return node;
    };

    for (let i = 0; i < stockTrees.length; i++) {
      stockTrees[i] = replaceInTree(stockTrees[i]);
    }
  };

  const makeOutputPiece = (
    binding: OutputBinding,
    part: ConvexPart,
    stockIndex: number,
    lineNumber: number,
    rollDeg: RollAngle,
  ): WorkingPiece => {
    const key = allocKey(
      binding.kind === 'part'
        ? `part_${binding.name}`
        : binding.kind === 'discard'
          ? `discard_${binding.name}`
          : 'anon',
    );
    const discarded = binding.kind !== 'part';
    const name = binding.kind === 'part' || (binding.kind === 'discard' && binding.name !== '_')
      ? binding.name
      : undefined;
    const displayId =
      binding.kind === 'part'
        ? binding.name
        : binding.kind === 'discard' && binding.name !== '_'
          ? `${binding.name}#L${lineNumber}`
          : `__${binding.kind}_L${lineNumber}_${nextKeyId}`;

    const wp: WorkingPiece = {
      key,
      pieceGroupId: key,
      name,
      discarded,
      stockIndex,
      sourceLine: lineNumber,
      rollDeg,
      part: {
        ...part,
        id: displayId,
        sourceLine: lineNumber,
        stockIndex,
        discarded,
      },
    };
    pieces.set(key, wp);
    if (name !== undefined) {
      namedLookup.set(name, key);
    }
    return wp;
  };

  for (const stmt of statements) {
    switch (stmt.kind) {
      case 'stock': {
        const stockIndex = stockCount++;
        const isDiscarded = stmt.name ? isDiscardedName(stmt.name) : true;
        const key = allocKey('stock');
        const displayId = stmt.name && !isDiscarded ? stmt.name : `__stock_${stockIndex}`;
        const box = createBoxPart(displayId, stmt.profile, stmt.length, {
          sourceLine: stmt.lineNumber,
          stockIndex,
          discarded: isDiscarded,
        });

        const wp: WorkingPiece = {
          key,
          pieceGroupId: key,
          name: stmt.name && stmt.name !== '_' ? stmt.name : undefined,
          discarded: isDiscarded,
          stockIndex,
          sourceLine: stmt.lineNumber,
          rollDeg: 0,
          part: box,
        };

        pieces.set(key, wp);
        if (wp.name !== undefined) {
          namedLookup.set(wp.name, key);
        }

        const leaf: LeafNode = { kind: 'leaf', pieceKey: key, extraPlanes: [] };
        leafNodes.set(key, leaf);
        stockTrees.push(leaf);
        activeKey = key;

        stockRecords.push({
          lineNumber: stmt.lineNumber,
          stockIndex,
          length: stmt.length,
        });
        auditEvents.push({
          kind: 'stock',
          lineNumber: stmt.lineNumber,
          stockIndex,
          pieceKey: key,
          length: stmt.length,
          thickness: stmt.profile.thickness,
          width: stmt.profile.width,
          isNominal: Boolean(stmt.profile.isNominal),
          material: stmt.profile.material ?? 'lumber',
        });
        break;
      }

      case 'select': {
        const key = namedLookup.get(stmt.name);
        if (!key || !pieces.has(key)) {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: `Piece "${stmt.name}" is not available`,
          });
          activeKey = null;
          continue;
        }
        activeKey = key;
        break;
      }

      case 'roll': {
        if (!activeKey) continue;
        const active = pieces.get(activeKey);
        if (!active) continue;
        active.rollDeg = normalizeRollDeg(active.rollDeg + stmt.deg);
        break;
      }

      case 'trim': {
        if (!activeKey) continue;
        const active = pieces.get(activeKey);
        if (!active) continue;

        const bbox = computeBoundingBox(active.part.faces);
        const targetX =
          stmt.end === 'left'
            ? bbox.min.x + stmt.distance
            : bbox.max.x - stmt.distance;

        // Outward normal of the kept piece pointing toward the discarded end,
        // rotated by R_X(-rollDeg) into flat-board stock space
        const baseNormal = computeCrosscutNormal(stmt.miterDeg, stmt.bevelDeg, 'left');
        const sawKeepOutNormal = stmt.end === 'left' ? vecNeg(baseNormal) : baseNormal;
        const keepOutNormal = rotateVecAroundX(sawKeepOutNormal, -active.rollDeg);
        const dKeep = anchorCutPlane(active.part, keepOutNormal, 'x', targetX);

        const cutMeta: CutMeta = {
          lineNumber: stmt.lineNumber,
          kind: 'trim',
          miterDeg: stmt.miterDeg,
          bevelDeg: stmt.bevelDeg,
          side: stmt.end,
          distance: stmt.distance,
          rollDeg: active.rollDeg,
        };
        const wasteCutMeta: CutMeta = {
          ...cutMeta,
          side: stmt.end === 'left' ? 'right' : 'left',
        };

        const keepRes = clipPartByHalfSpace(active.part, keepOutNormal, dKeep, cutMeta);
        if (keepRes.status === 'empty' || !keepRes.part) {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: `trim ${stmt.end} ${formatInches(stmt.distance)} exceeds remaining length ${formatInches(bbox.size.x)}`,
          });
          continue;
        }

        // Compute optional discarded sliver for Cut Editor preview before building cutPlane
        const wasteRes =
          keepRes.status === 'clipped'
            ? clipPartByHalfSpace(active.part, vecNeg(keepOutNormal), -(dKeep + kerf), wasteCutMeta)
            : { status: 'empty' as const, part: null };

        const cutFaceKeep =
          keepRes.status === 'clipped'
            ? findCutFace(keepRes.part, stmt.lineNumber)
            : undefined;
        const cutFaceWaste =
          wasteRes.part && wasteRes.status === 'clipped'
            ? findCutFace(wasteRes.part, stmt.lineNumber)
            : undefined;
        const planeGeom = computeCutPlaneGeometry(
          keepOutNormal,
          dKeep,
          bbox,
          cutFaceKeep,
          cutFaceWaste,
        );
        const cutPlane: CutPlaneMeta = {
          lineNumber: stmt.lineNumber,
          stockIndex: active.stockIndex,
          kind: 'trim',
          normal: keepOutNormal,
          distance: planeGeom.distance,
          center: planeGeom.center,
          explodeOffset: vec3(0, 0, 0),
          size: planeGeom.size,
          measuredDistance: stmt.distance,
          miterDeg: stmt.miterDeg,
          bevelDeg: stmt.bevelDeg,
          label: formatCutLabel(stmt.distance, stmt.miterDeg, stmt.bevelDeg, active.rollDeg),
        };
        cutPlanes.push(cutPlane);

        if (keepRes.status === 'unchanged') {
          if (stmt.distance < 0) {
            diagnostics.push({
              lineNumber: stmt.lineNumber,
              severity: 'warning',
              message: 'trim cut misses the piece (no material removed)',
            });
          }
          const leaf = leafNodes.get(active.key);
          if (leaf) {
            leaf.extraPlanes.push(cutPlane);
          }
          break;
        }

        // Update active piece in place (preserving name, discarded flag, rollDeg, and active status)
        const trimSawBbox = computeSawSpaceBoundingBox(active.part, active.rollDeg);
        let maxTrimSigned = 0;
        for (const face of active.part.faces) {
          for (const v of face.vertices) {
            const s = vecDot(keepOutNormal, v) - dKeep;
            if (s > maxTrimSigned) maxTrimSigned = s;
          }
        }
        const trimOffcutLength = maxTrimSigned / Math.max(Math.abs(keepOutNormal.x), 1e-4);

        const keptKey = allocKey('trim_keep');
        const keptPiece: WorkingPiece = {
          ...active,
          key: keptKey,
          part: {
            ...keepRes.part,
            id: active.part.id,
            sourceLine: active.sourceLine,
            stockIndex: active.stockIndex,
            discarded: active.discarded,
          },
        };

        pieces.delete(active.key);
        pieces.set(keptKey, keptPiece);
        if (keptPiece.name !== undefined) {
          namedLookup.set(keptPiece.name, keptKey);
        }

        if (wasteRes.part && wasteRes.status === 'clipped') {
          const wasteKey = allocKey('trim_waste');
          const wastePiece: WorkingPiece = {
            key: wasteKey,
            pieceGroupId: wasteKey,
            discarded: true,
            stockIndex: active.stockIndex,
            sourceLine: stmt.lineNumber,
            rollDeg: active.rollDeg,
            part: {
              ...wasteRes.part,
              id: `__trim_L${stmt.lineNumber}_${nextKeyId}`,
              sourceLine: stmt.lineNumber,
              stockIndex: active.stockIndex,
              discarded: true,
            },
          };
          pieces.set(wasteKey, wastePiece);
          // keepOutNormal points from kept piece toward waste sliver
          replaceLeafWithSplit(active.key, keepOutNormal, keptKey, wasteKey, cutPlane);
        } else {
          // Waste sliver was thinner than kerf; keep single leaf updated in place
          const leaf = leafNodes.get(active.key);
          if (leaf) {
            leaf.pieceKey = keptKey;
            leaf.extraPlanes.push(cutPlane);
            leafNodes.delete(active.key);
            leafNodes.set(keptKey, leaf);
          }
        }

        auditEvents.push({
          kind: 'trim',
          lineNumber: stmt.lineNumber,
          stockIndex: active.stockIndex,
          pieceKey: active.key,
          outKey: keptKey,
          end: stmt.end,
          distance: stmt.distance,
          miterDeg: stmt.miterDeg,
          bevelDeg: stmt.bevelDeg,
          rollDeg: active.rollDeg,
          sawL: trimSawBbox.size.x,
          sawT: trimSawBbox.size.y,
          sawW: trimSawBbox.size.z,
          offcutLength: trimOffcutLength,
        });

        activeKey = keptKey;
        break;
      }

      case 'crosscut': {
        if (!activeKey) continue;
        const active = pieces.get(activeKey);
        if (!active) continue;

        const bbox = computeBoundingBox(active.part.faces);
        const targetX =
          stmt.from === 'left'
            ? bbox.min.x + stmt.distance
            : bbox.max.x - stmt.distance;

        const sawCutNormal = computeCrosscutNormal(stmt.miterDeg, stmt.bevelDeg, stmt.from);
        const nCut = rotateVecAroundX(sawCutNormal, -active.rollDeg);
        const dCut = anchorCutPlane(active.part, nCut, 'x', targetX);

        const cutMetaA: CutMeta = {
          lineNumber: stmt.lineNumber,
          kind: 'crosscut',
          miterDeg: stmt.miterDeg,
          bevelDeg: stmt.bevelDeg,
          side: stmt.from === 'left' ? 'right' : 'left',
          distance: stmt.distance,
          rollDeg: active.rollDeg,
        };
        const cutMetaB: CutMeta = {
          ...cutMetaA,
          side: stmt.from === 'left' ? 'left' : 'right',
        };

        const split = splitPartByPlane(active.part, nCut, dCut, kerf, cutMetaA, cutMetaB);
        if (!split.partA || split.statusA === 'empty' || !split.partB || split.statusB === 'empty') {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: `crosscut ${formatInches(stmt.distance)} exceeds remaining length ${formatInches(bbox.size.x)}`,
          });
          continue;
        }

        const cutFaceA = findCutFace(split.partA, stmt.lineNumber);
        const cutFaceB = findCutFace(split.partB, stmt.lineNumber);
        const planeGeom = computeCutPlaneGeometry(
          nCut,
          dCut + 0.5 * kerf,
          bbox,
          cutFaceA,
          cutFaceB,
        );
        const cutPlane: CutPlaneMeta = {
          lineNumber: stmt.lineNumber,
          stockIndex: active.stockIndex,
          kind: 'crosscut',
          normal: nCut,
          distance: planeGeom.distance,
          center: planeGeom.center,
          explodeOffset: vec3(0, 0, 0),
          size: planeGeom.size,
          measuredDistance: stmt.distance,
          miterDeg: stmt.miterDeg,
          bevelDeg: stmt.bevelDeg,
          label: formatCutLabel(stmt.distance, stmt.miterDeg, stmt.bevelDeg, active.rollDeg),
        };
        cutPlanes.push(cutPlane);

        // Consume active piece
        pieces.delete(active.key);
        if (active.name !== undefined && namedLookup.get(active.name) === active.key) {
          namedLookup.delete(active.name);
        }

        const wpA = makeOutputPiece(
          stmt.outA,
          split.partA,
          active.stockIndex,
          stmt.lineNumber,
          active.rollDeg,
        );
        const wpB = makeOutputPiece(
          stmt.outB,
          split.partB,
          active.stockIndex,
          stmt.lineNumber,
          active.rollDeg,
        );

        const crosscutSawBbox = computeSawSpaceBoundingBox(active.part, active.rollDeg);
        const bboxA = computeBoundingBox(split.partA.faces);
        const bboxB = computeBoundingBox(split.partB.faces);

        replaceLeafWithSplit(active.key, nCut, wpA.key, wpB.key, cutPlane);

        auditEvents.push({
          kind: 'crosscut',
          lineNumber: stmt.lineNumber,
          stockIndex: active.stockIndex,
          pieceKey: active.key,
          outAKey: wpA.key,
          outBKey: wpB.key,
          from: stmt.from,
          distance: stmt.distance,
          miterDeg: stmt.miterDeg,
          bevelDeg: stmt.bevelDeg,
          rollDeg: active.rollDeg,
          sawL: crosscutSawBbox.size.x,
          sawT: crosscutSawBbox.size.y,
          sawW: crosscutSawBbox.size.z,
          partALength: bboxA.size.x,
          partBLength: bboxB.size.x,
          partADiscarded: wpA.discarded,
          partBDiscarded: wpB.discarded,
        });

        if (stmt.outA.active) {
          activeKey = wpA.key;
        } else if (stmt.outB.active) {
          activeKey = wpB.key;
        } else {
          activeKey = null;
        }
        break;
      }

      case 'rip': {
        if (!activeKey) continue;
        const active = pieces.get(activeKey);
        if (!active) continue;

        const bbox = computeBoundingBox(active.part.faces);
        const sawRipNormal = computeRipNormal(stmt.bevelDeg, stmt.from);
        const nRip = rotateVecAroundX(sawRipNormal, -active.rollDeg);

        let ripAxis: 'y' | 'z';
        let targetCoord: number;
        let remainingSpan: number;
        let spanLabel: 'width' | 'thickness';

        if (active.rollDeg === 0) {
          ripAxis = 'z';
          targetCoord =
            stmt.from === 'front' ? bbox.max.z - stmt.width : bbox.min.z + stmt.width;
          remainingSpan = bbox.size.z;
          spanLabel = 'width';
        } else if (active.rollDeg === 180) {
          ripAxis = 'z';
          targetCoord =
            stmt.from === 'front' ? bbox.min.z + stmt.width : bbox.max.z - stmt.width;
          remainingSpan = bbox.size.z;
          spanLabel = 'width';
        } else if (active.rollDeg === 90) {
          // Saw +Z (front) maps via R_X(-90°) to board +Y (top)
          ripAxis = 'y';
          targetCoord =
            stmt.from === 'front' ? bbox.max.y - stmt.width : bbox.min.y + stmt.width;
          remainingSpan = bbox.size.y;
          spanLabel = 'thickness';
        } else {
          // rollDeg === 270: saw +Z (front) maps via R_X(-270°) to board -Y (bottom)
          ripAxis = 'y';
          targetCoord =
            stmt.from === 'front' ? bbox.min.y + stmt.width : bbox.max.y - stmt.width;
          remainingSpan = bbox.size.y;
          spanLabel = 'thickness';
        }

        const dRip = anchorCutPlane(active.part, nRip, ripAxis, targetCoord);

        const cutMetaA: CutMeta = {
          lineNumber: stmt.lineNumber,
          kind: 'rip',
          miterDeg: 0,
          bevelDeg: stmt.bevelDeg,
          side: stmt.from === 'front' ? 'back' : 'front',
          distance: stmt.width,
          rollDeg: active.rollDeg,
        };
        const cutMetaB: CutMeta = {
          ...cutMetaA,
          side: stmt.from === 'front' ? 'front' : 'back',
        };

        const split = splitPartByPlane(active.part, nRip, dRip, kerf, cutMetaA, cutMetaB);
        if (!split.partA || split.statusA === 'empty' || !split.partB || split.statusB === 'empty') {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: `rip ${formatInches(stmt.width)} exceeds remaining ${spanLabel} ${formatInches(remainingSpan)}`,
          });
          continue;
        }

        const cutFaceA = findCutFace(split.partA, stmt.lineNumber);
        const cutFaceB = findCutFace(split.partB, stmt.lineNumber);
        const planeGeom = computeCutPlaneGeometry(
          nRip,
          dRip + 0.5 * kerf,
          bbox,
          cutFaceA,
          cutFaceB,
        );
        const cutPlane: CutPlaneMeta = {
          lineNumber: stmt.lineNumber,
          stockIndex: active.stockIndex,
          kind: 'rip',
          normal: nRip,
          distance: planeGeom.distance,
          center: planeGeom.center,
          explodeOffset: vec3(0, 0, 0),
          size: planeGeom.size,
          measuredDistance: stmt.width,
          miterDeg: 0,
          bevelDeg: stmt.bevelDeg,
          label: formatCutLabel(stmt.width, 0, stmt.bevelDeg, active.rollDeg),
        };
        cutPlanes.push(cutPlane);

        // Consume active piece
        pieces.delete(active.key);
        if (active.name !== undefined && namedLookup.get(active.name) === active.key) {
          namedLookup.delete(active.name);
        }

        const wpA = makeOutputPiece(
          stmt.outA,
          split.partA,
          active.stockIndex,
          stmt.lineNumber,
          active.rollDeg,
        );
        const wpB = makeOutputPiece(
          stmt.outB,
          split.partB,
          active.stockIndex,
          stmt.lineNumber,
          active.rollDeg,
        );

        const ripSawBbox = computeSawSpaceBoundingBox(active.part, active.rollDeg);
        const ripSawBboxA = computeSawSpaceBoundingBox(split.partA, active.rollDeg);
        const ripSawBboxB = computeSawSpaceBoundingBox(split.partB, active.rollDeg);

        replaceLeafWithSplit(active.key, nRip, wpA.key, wpB.key, cutPlane);

        auditEvents.push({
          kind: 'rip',
          lineNumber: stmt.lineNumber,
          stockIndex: active.stockIndex,
          pieceKey: active.key,
          outAKey: wpA.key,
          outBKey: wpB.key,
          from: stmt.from,
          width: stmt.width,
          bevelDeg: stmt.bevelDeg,
          rollDeg: active.rollDeg,
          sawL: ripSawBbox.size.x,
          sawT: ripSawBbox.size.y,
          sawW: ripSawBbox.size.z,
          partAWidth: ripSawBboxA.size.z,
          partBWidth: ripSawBboxB.size.z,
          partADiscarded: wpA.discarded,
          partBDiscarded: wpB.discarded,
        });

        if (stmt.outA.active) {
          activeKey = wpA.key;
        } else if (stmt.outB.active) {
          activeKey = wpB.key;
        } else {
          activeKey = null;
        }
        break;
      }

      case 'dado': {
        if (!activeKey) continue;
        const active = pieces.get(activeKey);
        if (!active) continue;

        const stockBbox = computeBoundingBox(active.part.faces);
        const sawBbox = computeSawSpaceBoundingBox(active.part, active.rollDeg);
        const sawT = sawBbox.size.y;

        const x0 =
          stmt.from === 'left'
            ? sawBbox.min.x + stmt.position
            : sawBbox.max.x - stmt.position - stmt.width;
        const x1 = x0 + stmt.width;
        const cx = (x0 + x1) * 0.5;
        const cz = sawBbox.center.z;

        const hasMiter = Math.abs(stmt.miterDeg) > 1e-6;
        const alpha = stmt.miterDeg * (Math.PI / 180);
        const nRight = hasMiter
          ? vec3(Math.cos(alpha), 0, -Math.sin(alpha))
          : vec3(1, 0, 0);
        const nLeft = vecNeg(nRight);
        const cDot = vecDot(nRight, vec3(cx, 0, cz));
        const isThrough = stmt.depth >= sawT - 1e-4;
        const effectiveDepth = isThrough ? sawT : stmt.depth;

        const sawPlanes: HalfSpacePlane[] = [
          { normal: nLeft, d: -cDot + stmt.width * 0.5 },
          { normal: nRight, d: cDot + stmt.width * 0.5 },
          { normal: vec3(0, 1, 0), d: sawBbox.max.y + 1 },
          { normal: vec3(0, 0, -1), d: -(sawBbox.min.z - 1) },
          { normal: vec3(0, 0, 1), d: sawBbox.max.z + 1 },
        ];
        if (!isThrough) {
          sawPlanes.push({ normal: vec3(0, -1, 0), d: -(sawBbox.max.y - stmt.depth) });
        }

        const stockPlanes: HalfSpacePlane[] = sawPlanes.map((p) => ({
          normal: active.rollDeg === 0 ? p.normal : rotateVecAroundX(p.normal, -active.rollDeg),
          d: p.d,
        }));

        const cutMeta: CutMeta = {
          lineNumber: stmt.lineNumber,
          kind: 'dado',
          miterDeg: stmt.miterDeg,
          bevelDeg: 0,
          side: stmt.from,
          distance: stmt.position,
          rollDeg: active.rollDeg,
        };

        const subRes = subtractConvexVolumeFromPart(active.part, stockPlanes, cutMeta);
        if (subRes.status === 'empty' || !subRes.part) {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: 'dado removes entire piece',
          });
          continue;
        }

        const sawY0 = isThrough
          ? sawBbox.min.y
          : Math.max(sawBbox.min.y, sawBbox.max.y - stmt.depth);
        const sawY1 = sawBbox.max.y;
        const halfX = stmt.width / (2 * Math.cos(alpha));
        const tanA = Math.tan(alpha);
        const sawCorners: Vec3[] = [];
        for (const y of [sawY0, sawY1]) {
          for (const z of [sawBbox.min.z, sawBbox.max.z]) {
            const xMid = cx + (z - cz) * tanA;
            sawCorners.push(vec3(xMid - halfX, y, z));
            sawCorners.push(vec3(xMid + halfX, y, z));
          }
        }
        const planeNormal =
          active.rollDeg === 0 ? nRight : rotateVecAroundX(nRight, -active.rollDeg);
        const planeCenterSaw = vec3(cx, (sawY0 + sawY1) * 0.5, cz);
        const planeCenter =
          active.rollDeg === 0
            ? planeCenterSaw
            : rotateVecAroundX(planeCenterSaw, -active.rollDeg);
        const planeSize = computeProjectedPlaneSizeFromSawCorners(
          sawCorners,
          active.rollDeg,
          planeNormal,
        );
        const depthLabel = isThrough ? 'through' : `${formatInches(stmt.depth)} deep`;
        const dadoCalloutParts = [
          `${formatInches(stmt.width)} × ${depthLabel} at ${formatInches(stmt.position)} from ${stmt.from}`,
        ];
        if (hasMiter) {
          dadoCalloutParts.push(`${formatAngle(stmt.miterDeg)} miter`);
        }
        if (active.rollDeg !== 0) {
          dadoCalloutParts.push(`rolled ${active.rollDeg}°`);
        }

        const cutPlane: CutPlaneMeta = {
          lineNumber: stmt.lineNumber,
          stockIndex: active.stockIndex,
          kind: 'dado',
          normal: planeNormal,
          distance: vecDot(planeNormal, planeCenter),
          center: planeCenter,
          explodeOffset: vec3(0, 0, 0),
          size: planeSize,
          measuredDistance: stmt.position,
          miterDeg: stmt.miterDeg,
          bevelDeg: 0,
          label: dadoCalloutParts.join(' · '),
        };
        cutPlanes.push(cutPlane);

        if (subRes.status === 'unchanged') {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'warning',
            message: 'dado cut misses the piece (no material removed)',
          });
          const leaf = leafNodes.get(active.key);
          if (leaf) {
            leaf.extraPlanes.push(cutPlane);
          }
          break;
        }

        const extents = computeStockExtentsFromSawCorners(sawCorners, active.rollDeg, stockBbox);
        const faceStr = formatJoineryRollPhrase(active.rollDeg);
        const miterStr = hasMiter ? `, ${formatWinAnsiAngleDeg(stmt.miterDeg)} miter` : '';
        const stepDescription =
          stmt.position <= 1e-6
            ? `End rabbet ${formatInches(stmt.width)} wide x ${depthLabel} at ${stmt.from} end (${faceStr}${miterStr})`
            : `Dado ${formatInches(stmt.width)} wide x ${depthLabel} at ${formatInches(stmt.position)} from ${stmt.from} end (${faceStr}${miterStr}, full width)`;

        const feature: JoineryFeatureMeta = {
          kind: 'dado',
          lineNumber: stmt.lineNumber,
          xMin: extents.xMin,
          xMax: extents.xMax,
          zMin: extents.zMin,
          zMax: extents.zMax,
          depth: effectiveDepth,
          isThrough,
          miterDeg: stmt.miterDeg,
          rollDeg: active.rollDeg,
          stepDescription,
        };

        active.part = {
          ...subRes.part,
          id: active.part.id,
          sourceLine: active.sourceLine,
          stockIndex: active.stockIndex,
          discarded: active.discarded,
          joineryFeatures: [...(subRes.part.joineryFeatures ?? []), feature],
        };

        let dadoMinCornerX = Infinity;
        let dadoMaxCornerX = -Infinity;
        for (const sc of sawCorners) {
          if (sc.x < dadoMinCornerX) dadoMinCornerX = sc.x;
          if (sc.x > dadoMaxCornerX) dadoMaxCornerX = sc.x;
        }
        auditEvents.push({
          kind: 'dado',
          lineNumber: stmt.lineNumber,
          stockIndex: active.stockIndex,
          pieceGroupId: active.pieceGroupId,
          from: stmt.from,
          position: stmt.position,
          width: stmt.width,
          depth: stmt.depth,
          effectiveDepth,
          isThrough,
          miterDeg: stmt.miterDeg,
          rollDeg: active.rollDeg,
          sawL: sawBbox.size.x,
          sawT: sawBbox.size.y,
          sawW: sawBbox.size.z,
          leftWall: Math.max(0, dadoMinCornerX - sawBbox.min.x),
          rightWall: Math.max(0, sawBbox.max.x - dadoMaxCornerX),
        });

        const leaf = leafNodes.get(active.key);
        if (leaf) {
          leaf.extraPlanes.push(cutPlane);
        }
        break;
      }

      case 'groove': {
        if (!activeKey) continue;
        const active = pieces.get(activeKey);
        if (!active) continue;

        const stockBbox = computeBoundingBox(active.part.faces);
        const sawBbox = computeSawSpaceBoundingBox(active.part, active.rollDeg);
        const sawT = sawBbox.size.y;

        const z0 =
          stmt.from === 'back'
            ? sawBbox.min.z + stmt.position
            : sawBbox.max.z - stmt.position - stmt.width;
        const z1 = z0 + stmt.width;
        const isThrough = stmt.depth >= sawT - 1e-4;
        const effectiveDepth = isThrough ? sawT : stmt.depth;

        const sawPlanes: HalfSpacePlane[] = [
          { normal: vec3(-1, 0, 0), d: -(sawBbox.min.x - 1) },
          { normal: vec3(1, 0, 0), d: sawBbox.max.x + 1 },
          { normal: vec3(0, 0, -1), d: -z0 },
          { normal: vec3(0, 0, 1), d: z1 },
          { normal: vec3(0, 1, 0), d: sawBbox.max.y + 1 },
        ];
        if (!isThrough) {
          sawPlanes.push({ normal: vec3(0, -1, 0), d: -(sawBbox.max.y - stmt.depth) });
        }

        const stockPlanes: HalfSpacePlane[] = sawPlanes.map((p) => ({
          normal: active.rollDeg === 0 ? p.normal : rotateVecAroundX(p.normal, -active.rollDeg),
          d: p.d,
        }));

        const cutMeta: CutMeta = {
          lineNumber: stmt.lineNumber,
          kind: 'groove',
          miterDeg: 0,
          bevelDeg: 0,
          side: stmt.from,
          distance: stmt.position,
          rollDeg: active.rollDeg,
        };

        const subRes = subtractConvexVolumeFromPart(active.part, stockPlanes, cutMeta);
        if (subRes.status === 'empty' || !subRes.part) {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: 'groove removes entire piece',
          });
          continue;
        }

        const sawY0 = isThrough
          ? sawBbox.min.y
          : Math.max(sawBbox.min.y, sawBbox.max.y - stmt.depth);
        const sawY1 = sawBbox.max.y;
        const planeNormalSaw = vec3(0, 0, 1);
        const planeNormal =
          active.rollDeg === 0
            ? planeNormalSaw
            : rotateVecAroundX(planeNormalSaw, -active.rollDeg);
        const planeCenterSaw = vec3(sawBbox.center.x, (sawY0 + sawY1) * 0.5, (z0 + z1) * 0.5);
        const planeCenter =
          active.rollDeg === 0
            ? planeCenterSaw
            : rotateVecAroundX(planeCenterSaw, -active.rollDeg);
        const groovePlaneCorners: Vec3[] = [];
        for (const x of [sawBbox.min.x, sawBbox.max.x]) {
          for (const y of [sawY0, sawY1]) {
            for (const z of [z0, z1]) {
              groovePlaneCorners.push(vec3(x, y, z));
            }
          }
        }
        const planeSize = computeProjectedPlaneSizeFromSawCorners(
          groovePlaneCorners,
          active.rollDeg,
          planeNormal,
        );
        const depthLabel = isThrough ? 'through' : `${formatInches(stmt.depth)} deep`;
        const grooveCalloutParts = [
          `${formatInches(stmt.width)} × ${depthLabel} at ${formatInches(stmt.position)} from ${stmt.from}`,
        ];
        if (active.rollDeg !== 0) {
          grooveCalloutParts.push(`rolled ${active.rollDeg}°`);
        }

        const cutPlane: CutPlaneMeta = {
          lineNumber: stmt.lineNumber,
          stockIndex: active.stockIndex,
          kind: 'groove',
          normal: planeNormal,
          distance: vecDot(planeNormal, planeCenter),
          center: planeCenter,
          explodeOffset: vec3(0, 0, 0),
          size: planeSize,
          measuredDistance: stmt.position,
          miterDeg: 0,
          bevelDeg: 0,
          label: grooveCalloutParts.join(' · '),
        };
        cutPlanes.push(cutPlane);

        if (subRes.status === 'unchanged') {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'warning',
            message: 'groove cut misses the piece (no material removed)',
          });
          const leaf = leafNodes.get(active.key);
          if (leaf) {
            leaf.extraPlanes.push(cutPlane);
          }
          break;
        }

        const sawZ0 = Math.max(sawBbox.min.z, z0);
        const sawZ1 = Math.min(sawBbox.max.z, z1);
        const sawCorners: Vec3[] = [];
        for (const x of [sawBbox.min.x, sawBbox.max.x]) {
          for (const y of [sawY0, sawY1]) {
            for (const z of [sawZ0, sawZ1]) {
              sawCorners.push(vec3(x, y, z));
            }
          }
        }
        const extents = computeStockExtentsFromSawCorners(sawCorners, active.rollDeg, stockBbox);
        const faceStr = formatJoineryRollPhrase(active.rollDeg);
        const stepDescription =
          stmt.position <= 1e-6
            ? `Edge rabbet ${formatInches(stmt.width)} wide x ${depthLabel} along ${stmt.from} edge (${faceStr}, full length)`
            : `Groove ${formatInches(stmt.width)} wide x ${depthLabel} at ${formatInches(stmt.position)} from ${stmt.from} edge (${faceStr}, full length)`;

        const feature: JoineryFeatureMeta = {
          kind: 'groove',
          lineNumber: stmt.lineNumber,
          xMin: extents.xMin,
          xMax: extents.xMax,
          zMin: extents.zMin,
          zMax: extents.zMax,
          depth: effectiveDepth,
          isThrough,
          miterDeg: 0,
          rollDeg: active.rollDeg,
          stepDescription,
        };

        active.part = {
          ...subRes.part,
          id: active.part.id,
          sourceLine: active.sourceLine,
          stockIndex: active.stockIndex,
          discarded: active.discarded,
          joineryFeatures: [...(subRes.part.joineryFeatures ?? []), feature],
        };

        auditEvents.push({
          kind: 'groove',
          lineNumber: stmt.lineNumber,
          stockIndex: active.stockIndex,
          pieceGroupId: active.pieceGroupId,
          from: stmt.from,
          position: stmt.position,
          width: stmt.width,
          depth: stmt.depth,
          effectiveDepth,
          isThrough,
          rollDeg: active.rollDeg,
          sawL: sawBbox.size.x,
          sawT: sawBbox.size.y,
          sawW: sawBbox.size.z,
          backWall: Math.max(0, z0 - sawBbox.min.z),
          frontWall: Math.max(0, sawBbox.max.z - z1),
        });

        const leaf = leafNodes.get(active.key);
        if (leaf) {
          leaf.extraPlanes.push(cutPlane);
        }
        break;
      }

      case 'cutout': {
        if (!activeKey) continue;
        const active = pieces.get(activeKey);
        if (!active) continue;

        const stockBbox = computeBoundingBox(active.part.faces);
        const sawBbox = computeSawSpaceBoundingBox(active.part, active.rollDeg);
        const sawT = sawBbox.size.y;

        const x0 =
          stmt.xFrom === 'left'
            ? sawBbox.min.x + stmt.x
            : sawBbox.max.x - stmt.x - stmt.dx;
        const x1 = x0 + stmt.dx;
        const z0 =
          stmt.zFrom === 'back'
            ? sawBbox.min.z + stmt.z
            : sawBbox.max.z - stmt.z - stmt.dz;
        const z1 = z0 + stmt.dz;
        const isThrough = stmt.depth === undefined || stmt.depth >= sawT - 1e-4;
        const effectiveDepth = isThrough ? sawT : stmt.depth!;

        const sawPlanes: HalfSpacePlane[] = [
          { normal: vec3(-1, 0, 0), d: -x0 },
          { normal: vec3(1, 0, 0), d: x1 },
          { normal: vec3(0, 0, -1), d: -z0 },
          { normal: vec3(0, 0, 1), d: z1 },
          { normal: vec3(0, 1, 0), d: sawBbox.max.y + 1 },
        ];
        if (!isThrough) {
          sawPlanes.push({ normal: vec3(0, -1, 0), d: -(sawBbox.max.y - stmt.depth!) });
        }

        const stockPlanes: HalfSpacePlane[] = sawPlanes.map((p) => ({
          normal: active.rollDeg === 0 ? p.normal : rotateVecAroundX(p.normal, -active.rollDeg),
          d: p.d,
        }));

        const cutMeta: CutMeta = {
          lineNumber: stmt.lineNumber,
          kind: 'cutout',
          miterDeg: 0,
          bevelDeg: 0,
          side: stmt.xFrom,
          distance: stmt.x,
          rollDeg: active.rollDeg,
        };

        const subRes = subtractConvexVolumeFromPart(active.part, stockPlanes, cutMeta);
        if (subRes.status === 'empty' || !subRes.part) {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: 'cutout removes entire piece',
          });
          continue;
        }

        const sawY0 = isThrough
          ? sawBbox.min.y
          : Math.max(sawBbox.min.y, sawBbox.max.y - stmt.depth!);
        const sawY1 = sawBbox.max.y;
        const planeNormalSaw = vec3(0, 1, 0);
        const planeNormal =
          active.rollDeg === 0
            ? planeNormalSaw
            : rotateVecAroundX(planeNormalSaw, -active.rollDeg);
        const planeCenterSaw = vec3((x0 + x1) * 0.5, (sawY0 + sawY1) * 0.5, (z0 + z1) * 0.5);
        const planeCenter =
          active.rollDeg === 0
            ? planeCenterSaw
            : rotateVecAroundX(planeCenterSaw, -active.rollDeg);
        const depthLabel = isThrough ? 'through' : `${formatInches(stmt.depth!)} deep`;
        const cutoutCalloutParts = [
          `${formatInches(stmt.dx)} × ${formatInches(stmt.dz)} ${depthLabel}`,
        ];
        if (active.rollDeg !== 0) {
          cutoutCalloutParts.push(`rolled ${active.rollDeg}°`);
        }

        const cutoutPlaneCorners: Vec3[] = [];
        for (const x of [x0, x1]) {
          for (const y of [sawY0, sawY1]) {
            for (const z of [z0, z1]) {
              cutoutPlaneCorners.push(vec3(x, y, z));
            }
          }
        }
        const planeSize = computeProjectedPlaneSizeFromSawCorners(
          cutoutPlaneCorners,
          active.rollDeg,
          planeNormal,
        );

        const cutPlane: CutPlaneMeta = {
          lineNumber: stmt.lineNumber,
          stockIndex: active.stockIndex,
          kind: 'cutout',
          normal: planeNormal,
          distance: vecDot(planeNormal, planeCenter),
          center: planeCenter,
          explodeOffset: vec3(0, 0, 0),
          size: planeSize,
          measuredDistance: stmt.x,
          miterDeg: 0,
          bevelDeg: 0,
          label: cutoutCalloutParts.join(' · '),
        };
        cutPlanes.push(cutPlane);

        if (subRes.status === 'unchanged') {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'warning',
            message: 'cutout cut misses the piece (no material removed)',
          });
          const leaf = leafNodes.get(active.key);
          if (leaf) {
            leaf.extraPlanes.push(cutPlane);
          }
          break;
        }

        const sawX0 = Math.max(sawBbox.min.x, x0);
        const sawX1 = Math.min(sawBbox.max.x, x1);
        const sawZ0 = Math.max(sawBbox.min.z, z0);
        const sawZ1 = Math.min(sawBbox.max.z, z1);
        const sawCorners: Vec3[] = [];
        for (const x of [sawX0, sawX1]) {
          for (const y of [sawY0, sawY1]) {
            for (const z of [sawZ0, sawZ1]) {
              sawCorners.push(vec3(x, y, z));
            }
          }
        }
        const extents = computeStockExtentsFromSawCorners(sawCorners, active.rollDeg, stockBbox);
        const faceStr = formatJoineryRollPhrase(active.rollDeg);
        const stepDescription = `Cutout ${formatInches(stmt.dx)} x ${formatInches(stmt.dz)} ${depthLabel} at ${formatInches(stmt.x)} from ${stmt.xFrom}, ${formatInches(stmt.z)} from ${stmt.zFrom} (${faceStr})`;

        const feature: JoineryFeatureMeta = {
          kind: 'cutout',
          lineNumber: stmt.lineNumber,
          xMin: extents.xMin,
          xMax: extents.xMax,
          zMin: extents.zMin,
          zMax: extents.zMax,
          depth: effectiveDepth,
          isThrough,
          miterDeg: 0,
          rollDeg: active.rollDeg,
          stepDescription,
        };

        active.part = {
          ...subRes.part,
          id: active.part.id,
          sourceLine: active.sourceLine,
          stockIndex: active.stockIndex,
          discarded: active.discarded,
          joineryFeatures: [...(subRes.part.joineryFeatures ?? []), feature],
        };

        auditEvents.push({
          kind: 'cutout',
          lineNumber: stmt.lineNumber,
          stockIndex: active.stockIndex,
          pieceGroupId: active.pieceGroupId,
          xFrom: stmt.xFrom,
          zFrom: stmt.zFrom,
          x: stmt.x,
          z: stmt.z,
          dx: stmt.dx,
          dz: stmt.dz,
          depth: stmt.depth,
          effectiveDepth,
          isThrough,
          rollDeg: active.rollDeg,
          sawL: sawBbox.size.x,
          sawT: sawBbox.size.y,
          sawW: sawBbox.size.z,
          leftWall: Math.max(0, x0 - sawBbox.min.x),
          rightWall: Math.max(0, sawBbox.max.x - x1),
          backWall: Math.max(0, z0 - sawBbox.min.z),
          frontWall: Math.max(0, sawBbox.max.z - z1),
        });

        const leaf = leafNodes.get(active.key);
        if (leaf) {
          leaf.extraPlanes.push(cutPlane);
        }
        break;
      }
    }
  }

  // Emit per-stock final usage summaries for Rule 16 (no-end-trim-margin)
  for (const sr of stockRecords) {
    const keptIntervals: Array<[number, number]> = [];
    for (const wp of pieces.values()) {
      if (wp.stockIndex !== sr.stockIndex || wp.discarded) continue;
      const b = computeBoundingBox(wp.part.faces);
      if (b.size.x > 1e-6) {
        keptIntervals.push([b.min.x, b.max.x]);
      }
    }

    if (keptIntervals.length === 0) {
      auditEvents.push({
        kind: 'stock-summary',
        lineNumber: sr.lineNumber,
        stockIndex: sr.stockIndex,
        stockLength: sr.length,
        hasKeptParts: false,
        unusedLength: sr.length,
      });
      continue;
    }

    keptIntervals.sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [keptIntervals[0]];
    for (let i = 1; i < keptIntervals.length; i++) {
      const [s, e] = keptIntervals[i];
      const last = merged[merged.length - 1];
      if (s <= last[1] + kerf + 0.01) {
        if (e > last[1]) last[1] = e;
      } else {
        merged.push([s, e]);
      }
    }

    let covered = 0;
    for (const [s, e] of merged) {
      let span = e - s;
      // Account for the kerf immediately outside cut ends inside the stock bounds
      if (s > 1e-4) span += Math.min(kerf, s);
      if (e < sr.length - 1e-4) span += Math.min(kerf, sr.length - e);
      covered += span;
    }

    auditEvents.push({
      kind: 'stock-summary',
      lineNumber: sr.lineNumber,
      stockIndex: sr.stockIndex,
      stockLength: sr.length,
      hasKeptParts: true,
      unusedLength: Math.max(0, sr.length - covered),
    });
  }

  // Run pure Cut Editor safety, tool-capacity, structural, and best-practice linter
  const lintDiagnostics = lintCutEvents(
    auditEvents,
    script,
    mutedLintRules,
    shopPreferences,
  );
  diagnostics.push(...lintDiagnostics);

  const severityRank: Record<Diagnostic['severity'], number> = {
    error: 0,
    warning: 1,
    info: 2,
  };
  diagnostics.sort((a, b) => {
    if (a.lineNumber !== b.lineNumber) return a.lineNumber - b.lineNumber;
    return severityRank[a.severity] - severityRank[b.severity];
  });

  // Resolve collision-free cumulative explode offsets for every stock board tree
  const leafOffsets = new Map<string, Vec3>();
  for (const root of stockTrees) {
    resolveTreeExplosion(root, explodeGap, leafOffsets, pieces);
  }

  // Emit centered ConvexParts (kept map + full preview list)
  const parts = new Map<string, ConvexPart>();
  const previewParts: ConvexPart[] = [];

  for (const wp of pieces.values()) {
    const explodeOffset = leafOffsets.get(wp.key) ?? vec3(0, 0, 0);
    const withExplode: ConvexPart = {
      ...wp.part,
      previewTransform: {
        ...wp.part.previewTransform,
        explodeOffset,
      },
    };
    const centered = centerPartOrigin(withExplode);
    previewParts.push(centered);
    if (!wp.discarded && wp.name !== undefined) {
      parts.set(wp.name, centered);
    }
  }

  return {
    parts,
    previewParts,
    cutPlanes,
    diagnostics,
  };
}
