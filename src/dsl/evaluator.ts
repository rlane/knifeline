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
  vec3,
  vecAdd,
  vecDot,
  vecNeg,
  vecScale,
} from '../geometry/halfSpace.ts';
import { formatAngle, formatInches } from './units.ts';
import { isDiscardedName, parseCutScript, type OutputBinding } from './parser.ts';

export const DEFAULT_KERF = 0.125;
export const DEFAULT_EXPLODE_GAP = 2.0;
export const DEFAULT_STOCK_Z_GAP = 10.0;

/**
 * Worked Sawhorse example from Section 3.4 of docs/design-doc.md.
 */
export const SAWHORSE_DSL = `# Sawhorse top beam, legs, and braces from 2x4 stock
stock 2x4 8'
trim left 1/4"
crosscut 32" miter 15 -> leg, @
crosscut 36" -> top_beam, @
crosscut 14" -> brace, _

# Angle the opposite end of the leg parallel to the first cut (0" long-point trim)
select leg
trim left 0" miter 15

# Gussets from 1x6 stock
stock 1x6 4'
crosscut 10" miter 45 -> gusset, _
select gusset
trim left 0" miter -45
`;

export interface EvaluateOptions {
  /** Saw blade kerf width in inches (default 0.125) */
  kerf?: number;
  /** Gap between exploded pieces in inches (default 2.0) */
  explodeGap?: number;
}

type RollAngle = 0 | 90 | 180 | 270;

function normalizeRollDeg(deg: number): RollAngle {
  const mod = ((Math.round(deg) % 360) + 360) % 360;
  if (mod === 90 || mod === 180 || mod === 270) return mod;
  return 0;
}

interface WorkingPiece {
  key: string;
  /** User-facing part name if named, or undefined if anonymous (`@` / unnamed stock) */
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

function projectPointToPlane(point: Vec3, normal: Vec3, distance: number): Vec3 {
  const signed = vecDot(normal, point) - distance;
  return vecAdd(point, vecScale(normal, -signed));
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
): void {
  if (node.kind === 'leaf') {
    if (!leafOffsets.has(node.pieceKey)) {
      leafOffsets.set(node.pieceKey, vec3(0, 0, 0));
    }
    return;
  }

  resolveTreeExplosion(node.left, gap, leafOffsets);
  resolveTreeExplosion(node.right, gap, leafOffsets);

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

  // Place this split's cut plane midway between the left & right subtrees along `normal`
  const leftMaxAfter = leftMax - 0.5 * needed;
  const rightMinAfter = rightMin + 0.5 * needed;
  const midAlongN = 0.5 * (leftMaxAfter + rightMinAfter);
  node.cutPlane.explodeOffset = vecScale(node.normal, midAlongN);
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
): EvaluationResult {
  const kerf =
    typeof kerfOrOptions === 'number'
      ? kerfOrOptions
      : (kerfOrOptions?.kerf ?? DEFAULT_KERF);
  const explodeGap =
    typeof kerfOrOptions === 'number'
      ? DEFAULT_EXPLODE_GAP
      : (kerfOrOptions?.explodeGap ?? DEFAULT_EXPLODE_GAP);

  const { statements, diagnostics: parseDiagnostics } = parseCutScript(script);
  const diagnostics: Diagnostic[] = [...parseDiagnostics];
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

    const leftLeaf: LeafNode = { kind: 'leaf', pieceKey: leftKey, extraPlanes: [...oldLeaf.extraPlanes] };
    const rightLeaf: LeafNode = { kind: 'leaf', pieceKey: rightKey, extraPlanes: [] };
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

        const cutFace =
          keepRes.status === 'clipped'
            ? keepRes.part.faces.find(
                (f) => f.origin === 'cut' && f.cutMeta?.lineNumber === stmt.lineNumber,
              )
            : undefined;
        const planeCenter = cutFace
          ? cutFace.centroid
          : projectPointToPlane(bbox.center, keepOutNormal, dKeep);
        const cutPlane: CutPlaneMeta = {
          lineNumber: stmt.lineNumber,
          stockIndex: active.stockIndex,
          kind: 'trim',
          normal: keepOutNormal,
          distance: dKeep,
          center: planeCenter,
          explodeOffset: vec3(0, 0, 0),
          size: { width: bbox.size.z + 2, height: bbox.size.y + 2 },
          measuredDistance: stmt.distance,
          miterDeg: stmt.miterDeg,
          bevelDeg: stmt.bevelDeg,
          label: formatCutLabel(stmt.distance, stmt.miterDeg, stmt.bevelDeg, active.rollDeg),
        };
        cutPlanes.push(cutPlane);

        // Compute optional discarded sliver for Cut Editor preview
        const wasteRes =
          keepRes.status === 'clipped'
            ? clipPartByHalfSpace(active.part, vecNeg(keepOutNormal), -(dKeep + kerf), wasteCutMeta)
            : { status: 'empty' as const, part: null };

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

        const planeCenter = projectPointToPlane(bbox.center, nCut, dCut);
        const cutPlane: CutPlaneMeta = {
          lineNumber: stmt.lineNumber,
          stockIndex: active.stockIndex,
          kind: 'crosscut',
          normal: nCut,
          distance: dCut,
          center: planeCenter,
          explodeOffset: vec3(0, 0, 0),
          size: { width: bbox.size.z + 2, height: bbox.size.y + 2 },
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

        replaceLeafWithSplit(active.key, nCut, wpA.key, wpB.key, cutPlane);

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

        const planeCenter = projectPointToPlane(bbox.center, nRip, dRip);
        const ripPlaneSize =
          Math.abs(nRip.y) >= 0.99
            ? { width: bbox.size.z + 2, height: bbox.size.x + 2 }
            : {
                width: bbox.size.x + 2,
                height: (ripAxis === 'y' ? bbox.size.z : bbox.size.y) + 2,
              };
        const cutPlane: CutPlaneMeta = {
          lineNumber: stmt.lineNumber,
          stockIndex: active.stockIndex,
          kind: 'rip',
          normal: nRip,
          distance: dRip,
          center: planeCenter,
          explodeOffset: vec3(0, 0, 0),
          size: ripPlaneSize,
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

        replaceLeafWithSplit(active.key, nRip, wpA.key, wpB.key, cutPlane);

        if (stmt.outA.active) {
          activeKey = wpA.key;
        } else if (stmt.outB.active) {
          activeKey = wpB.key;
        } else {
          activeKey = null;
        }
        break;
      }
    }
  }

  // Resolve collision-free cumulative explode offsets for every stock board tree
  const leafOffsets = new Map<string, Vec3>();
  for (const root of stockTrees) {
    resolveTreeExplosion(root, explodeGap, leafOffsets);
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
