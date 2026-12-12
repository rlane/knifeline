/**
 * Permanent Assembly Constraints Engine:
 * - Robust geometric face & edge signatures that survive Cut Script line-number
 *   shifts, board length changes, and miter/bevel angle edits.
 * - Multi-pass constraint replay with convergence and conflict/cycle detection.
 */

import {
  alignFacesParallel,
  extractPartEdges,
  flushFaces,
  getWorldFaceFrame,
  mateEdges,
  mateFaces,
} from '../geometry/alignment';
import type {
  AssemblyConstraint,
  AssemblyConstraintKind,
  AssemblyConstraintStatus,
  AssemblyEdgeSignature,
  AssemblyFaceSignature,
  ConvexPart,
  Face,
  PartEdge,
  PartInstance,
  Vec3,
} from '../types';

export const ASSEMBLY_CONSTRAINT_KINDS: readonly AssemblyConstraintKind[] = [
  'parallel',
  'mate',
  'flush',
  'mate-edge',
  'fix',
] as const;

export const ASSEMBLY_CONSTRAINT_KIND_SET: ReadonlySet<string> = new Set(
  ASSEMBLY_CONSTRAINT_KINDS,
);

const FACE_NORMAL_DOT_MIN = 0.85;
const FACE_NORMAL_TIE_EPS = 0.02;
const EDGE_DIR_DOT_MIN = 0.85;
const MAX_PASSES = 6;
const CONVERGENCE_POS_EPS = 1e-4;
const CONVERGENCE_QUAT_EPS = 1e-4;
const EPS = 1e-9;

let constraintIdCounter = 0;

interface LocalBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  valid: boolean;
}

export interface ReplayAssemblyConstraintsResult {
  instances: PartInstance[];
  results: Record<string, AssemblyConstraintStatus>;
  converged: boolean;
}

function cleanZero(n: number): number {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function normalizeTuple(
  v: readonly [number, number, number],
): [number, number, number] | null {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(len) || len <= EPS) return null;
  return [cleanZero(v[0] / len), cleanZero(v[1] / len), cleanZero(v[2] / len)];
}

function normalizeVec3(v: Vec3): [number, number, number] | null {
  return normalizeTuple([v.x, v.y, v.z]);
}

function computePartLocalBounds(part: ConvexPart): LocalBounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const face of part.faces) {
    for (const v of face.vertices) {
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
      if (v.z < minZ) minZ = v.z;
      if (v.z > maxZ) maxZ = v.z;
    }
  }

  if (!Number.isFinite(minX)) {
    return { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0, valid: false };
  }

  return { minX, maxX, minY, maxY, minZ, maxZ, valid: true };
}

function normalizeAxis(value: number, min: number, max: number): number {
  const halfSpan = (max - min) * 0.5;
  if (halfSpan <= EPS) return 0;
  const center = (min + max) * 0.5;
  return cleanZero((value - center) / halfSpan);
}

function normalizePointInBounds(
  p: Vec3,
  bounds: LocalBounds,
): [number, number, number] {
  if (!bounds.valid) return [0, 0, 0];
  return [
    normalizeAxis(p.x, bounds.minX, bounds.maxX),
    normalizeAxis(p.y, bounds.minY, bounds.maxY),
    normalizeAxis(p.z, bounds.minZ, bounds.maxZ),
  ];
}

function distSq3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

function cloneInstance(inst: PartInstance): PartInstance {
  let facePaints: PartInstance['facePaints'];
  if (inst.facePaints) {
    const entries = Object.entries(inst.facePaints);
    if (entries.length > 0) {
      facePaints = {};
      for (const [faceId, paint] of entries) {
        facePaints[faceId] = {
          color: paint.color,
          translucency: paint.translucency,
        };
      }
    }
  }
  return {
    id: inst.id,
    label: inst.label,
    partId: inst.partId,
    position: [inst.position[0], inst.position[1], inst.position[2]],
    quaternion: [
      inst.quaternion[0],
      inst.quaternion[1],
      inst.quaternion[2],
      inst.quaternion[3],
    ],
    ...(facePaints ? { facePaints } : {}),
  };
}

export function cloneFaceSignature(
  sig: AssemblyFaceSignature,
): AssemblyFaceSignature {
  const cloned: AssemblyFaceSignature = {
    instanceId: sig.instanceId,
    origin: sig.origin,
    localNormal: [sig.localNormal[0], sig.localNormal[1], sig.localNormal[2]],
    localCentroid: [
      sig.localCentroid[0],
      sig.localCentroid[1],
      sig.localCentroid[2],
    ],
  };
  if (sig.faceId !== undefined) {
    cloned.faceId = sig.faceId;
  }
  if (sig.localNormalizedCentroid !== undefined) {
    cloned.localNormalizedCentroid = [
      sig.localNormalizedCentroid[0],
      sig.localNormalizedCentroid[1],
      sig.localNormalizedCentroid[2],
    ];
  }
  return cloned;
}

export function cloneEdgeSignature(
  sig: AssemblyEdgeSignature,
): AssemblyEdgeSignature {
  const cloned: AssemblyEdgeSignature = {
    instanceId: sig.instanceId,
    localStart: [sig.localStart[0], sig.localStart[1], sig.localStart[2]],
    localEnd: [sig.localEnd[0], sig.localEnd[1], sig.localEnd[2]],
    localMidpoint: [
      sig.localMidpoint[0],
      sig.localMidpoint[1],
      sig.localMidpoint[2],
    ],
  };
  if (sig.localNormalizedMidpoint !== undefined) {
    cloned.localNormalizedMidpoint = [
      sig.localNormalizedMidpoint[0],
      sig.localNormalizedMidpoint[1],
      sig.localNormalizedMidpoint[2],
    ];
  }
  return cloned;
}

export function cloneAssemblyConstraint(
  c: AssemblyConstraint,
): AssemblyConstraint {
  if (c.kind === 'fix') {
    return {
      id: c.id,
      kind: 'fix',
      instanceId: c.instanceId,
    };
  }
  if (c.kind === 'mate-edge') {
    return {
      id: c.id,
      kind: 'mate-edge',
      source: cloneEdgeSignature(c.source),
      target: cloneEdgeSignature(c.target),
    };
  }
  return {
    id: c.id,
    kind: c.kind,
    source: cloneFaceSignature(c.source),
    target: cloneFaceSignature(c.target),
    ...(c.parallelMode ? { parallelMode: c.parallelMode } : {}),
  };
}

/**
 * Returns true if `c` references `instanceId` (as fixed instance, source, or target).
 */
export function constraintReferencesInstance(
  c: AssemblyConstraint,
  instanceId: string,
): boolean {
  if (c.kind === 'fix') {
    return c.instanceId === instanceId;
  }
  return c.source.instanceId === instanceId || c.target.instanceId === instanceId;
}

/**
 * Removes all constraints referencing `deletedInstanceId` (including `fix` constraints).
 */
export function pruneConstraintsForDeletedInstance(
  constraints: readonly AssemblyConstraint[],
  deletedInstanceId: string,
): AssemblyConstraint[] {
  return constraints.filter(
    (c) => !constraintReferencesInstance(c, deletedInstanceId),
  );
}

/**
 * Returns the set of instance IDs that have a `fix` constraint in `constraints`.
 */
export function getFixedInstanceIds(
  constraints: readonly AssemblyConstraint[],
): Set<string> {
  const fixedIds = new Set<string>();
  for (const c of constraints) {
    if (c.kind === 'fix') {
      fixedIds.add(c.instanceId);
    }
  }
  return fixedIds;
}

/**
 * Computes shortest hop distance in the pairwise constraint graph from any valid
 * `fix` anchor instance (0 for directly fixed instances, 1 for direct neighbors, etc.).
 */
export function computeFixedAnchorDistances(
  constraints: readonly AssemblyConstraint[],
  validInstanceIds: ReadonlySet<string>,
): Map<string, number> {
  const dist = new Map<string, number>();
  const queue: string[] = [];

  for (const c of constraints) {
    if (c.kind !== 'fix') continue;
    if (!validInstanceIds.has(c.instanceId)) continue;
    if (!dist.has(c.instanceId)) {
      dist.set(c.instanceId, 0);
      queue.push(c.instanceId);
    }
  }

  if (queue.length === 0) {
    return dist;
  }

  const adj = new Map<string, string[]>();
  const addEdge = (a: string, b: string) => {
    let list = adj.get(a);
    if (!list) {
      list = [];
      adj.set(a, list);
    }
    list.push(b);
  };

  for (const c of constraints) {
    if (c.kind === 'fix') continue;
    const s = c.source.instanceId;
    const t = c.target.instanceId;
    if (s === t) continue;
    if (!validInstanceIds.has(s) || !validInstanceIds.has(t)) continue;
    addEdge(s, t);
    addEdge(t, s);
  }

  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    const nextDist = dist.get(u)! + 1;
    const neighbors = adj.get(u);
    if (!neighbors) continue;
    for (const v of neighbors) {
      if (!dist.has(v)) {
        dist.set(v, nextDist);
        queue.push(v);
      }
    }
  }

  return dist;
}

export function cloneAssemblyConstraints(
  constraints: readonly AssemblyConstraint[],
): AssemblyConstraint[] {
  return constraints.map(cloneAssemblyConstraint);
}

/**
 * Generates a unique ID for a new permanent assembly constraint.
 */
export function generateAssemblyConstraintId(): string {
  constraintIdCounter += 1;
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return `ac-${crypto.randomUUID()}`;
  }
  return `ac-${Date.now().toString(36)}-${constraintIdCounter.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Builds a persistent geometric face signature for `face` on `part`.
 */
export function createFaceSignature(
  instanceId: string,
  part: ConvexPart,
  face: Face,
): AssemblyFaceSignature {
  const bounds = computePartLocalBounds(part);
  const unitNormal = normalizeVec3(face.normal) ?? [
    cleanZero(face.normal.x),
    cleanZero(face.normal.y),
    cleanZero(face.normal.z),
  ];

  return {
    instanceId,
    faceId: face.id,
    origin: face.origin,
    localNormal: unitNormal,
    localCentroid: [
      cleanZero(face.centroid.x),
      cleanZero(face.centroid.y),
      cleanZero(face.centroid.z),
    ],
    localNormalizedCentroid: normalizePointInBounds(face.centroid, bounds),
  };
}

/**
 * Builds a persistent geometric edge signature from local `start` and `end` endpoints on `part`.
 */
export function createEdgeSignature(
  instanceId: string,
  part: ConvexPart,
  start: Vec3,
  end: Vec3,
): AssemblyEdgeSignature {
  const bounds = computePartLocalBounds(part);
  const midpoint: Vec3 = {
    x: cleanZero(0.5 * (start.x + end.x)),
    y: cleanZero(0.5 * (start.y + end.y)),
    z: cleanZero(0.5 * (start.z + end.z)),
  };

  return {
    instanceId,
    localStart: [cleanZero(start.x), cleanZero(start.y), cleanZero(start.z)],
    localEnd: [cleanZero(end.x), cleanZero(end.y), cleanZero(end.z)],
    localMidpoint: [midpoint.x, midpoint.y, midpoint.z],
    localNormalizedMidpoint: normalizePointInBounds(midpoint, bounds),
  };
}

/**
 * Resolves a persisted `AssemblyFaceSignature` against a freshly evaluated `ConvexPart`.
 *
 * Matches the face with highest `dot(face.normal, sig.localNormal) >= 0.85` (surviving
 * up to ~31° miter/bevel edits and Cut Script line-number shifts). Ties or near-ties
 * within `0.02` dot are broken by `origin === sig.origin` and closest normalized bbox
 * centroid.
 */
export function resolveFaceSignature(
  part: ConvexPart,
  sig: AssemblyFaceSignature,
): Face | null {
  if (part.faces.length === 0) return null;
  const sigNormal = normalizeTuple(sig.localNormal);
  if (!sigNormal) return null;

  const bounds = computePartLocalBounds(part);
  const candidates: Array<{
    face: Face;
    dot: number;
    originMatch: boolean;
    centroidDistSq: number;
  }> = [];

  let bestDot = -Infinity;

  for (const face of part.faces) {
    const faceNormal = normalizeVec3(face.normal);
    if (!faceNormal) continue;
    const dot =
      faceNormal[0] * sigNormal[0] +
      faceNormal[1] * sigNormal[1] +
      faceNormal[2] * sigNormal[2];
    if (dot < FACE_NORMAL_DOT_MIN) continue;

    if (dot > bestDot) {
      bestDot = dot;
    }

    const centroidDistSq = sig.localNormalizedCentroid
      ? distSq3(
          normalizePointInBounds(face.centroid, bounds),
          sig.localNormalizedCentroid,
        )
      : distSq3([face.centroid.x, face.centroid.y, face.centroid.z], sig.localCentroid);

    candidates.push({
      face,
      dot,
      originMatch: face.origin === sig.origin,
      centroidDistSq,
    });
  }

  if (candidates.length === 0) return null;

  const nearBest = candidates.filter((c) => c.dot >= bestDot - FACE_NORMAL_TIE_EPS);

  nearBest.sort((a, b) => {
    if (a.originMatch !== b.originMatch) {
      return a.originMatch ? -1 : 1;
    }
    if (Math.abs(a.centroidDistSq - b.centroidDistSq) > 1e-6) {
      return a.centroidDistSq - b.centroidDistSq;
    }
    return b.dot - a.dot;
  });

  return nearBest[0].face;
}

/**
 * Resolves a persisted `AssemblyEdgeSignature` against a freshly evaluated `ConvexPart`.
 *
 * Extracts unique polyhedron edges and matches the edge with `|dot(edgeDir, sigDir)| >= 0.85`
 * and closest normalized bbox midpoint on axes perpendicular to the edge, so elongating a
 * board preserves the exact same corner edge.
 */
export function resolveEdgeSignature(
  part: ConvexPart,
  sig: AssemblyEdgeSignature,
): PartEdge | null {
  const sigDir = normalizeTuple([
    sig.localEnd[0] - sig.localStart[0],
    sig.localEnd[1] - sig.localStart[1],
    sig.localEnd[2] - sig.localStart[2],
  ]);
  if (!sigDir) return null;

  const edges = extractPartEdges(part);
  if (edges.length === 0) return null;

  const bounds = computePartLocalBounds(part);
  const useNormalized = sig.localNormalizedMidpoint !== undefined;
  const sigRefMid: readonly [number, number, number] =
    sig.localNormalizedMidpoint ?? sig.localMidpoint;

  let bestEdge: PartEdge | null = null;
  let bestScore = Infinity;
  let bestFullDistSq = Infinity;
  let bestAbsDot = -Infinity;

  for (const edge of edges) {
    const edgeDir = normalizeVec3(edge.direction);
    if (!edgeDir) continue;

    const absDot = Math.abs(
      edgeDir[0] * sigDir[0] +
        edgeDir[1] * sigDir[1] +
        edgeDir[2] * sigDir[2],
    );
    if (absDot < EDGE_DIR_DOT_MIN) continue;

    const edgeRefMid: readonly [number, number, number] = useNormalized
      ? normalizePointInBounds(edge.midpoint, bounds)
      : [edge.midpoint.x, edge.midpoint.y, edge.midpoint.z];

    const dx = edgeRefMid[0] - sigRefMid[0];
    const dy = edgeRefMid[1] - sigRefMid[1];
    const dz = edgeRefMid[2] - sigRefMid[2];
    const along = dx * sigDir[0] + dy * sigDir[1] + dz * sigDir[2];
    const px = dx - along * sigDir[0];
    const py = dy - along * sigDir[1];
    const pz = dz - along * sigDir[2];

    const perpDistSq = px * px + py * py + pz * pz;
    const fullDistSq = dx * dx + dy * dy + dz * dz;
    // Perpendicular normalized position dominates over small angle edits,
    // while direction alignment cleanly breaks positional ties.
    const score = perpDistSq + 2.0 * (1 - absDot);

    if (
      score < bestScore - 1e-6 ||
      (Math.abs(score - bestScore) <= 1e-6 &&
        (fullDistSq < bestFullDistSq - 1e-6 ||
          (Math.abs(fullDistSq - bestFullDistSq) <= 1e-6 &&
            absDot > bestAbsDot)))
    ) {
      bestEdge = edge;
      bestScore = score;
      bestFullDistSq = fullDistSq;
      bestAbsDot = absDot;
    }
  }

  return bestEdge;
}

/**
 * Returns a copy of `c` with `source` and `target` swapped (flipping which part moves
 * vs which part acts as anchor).
 */
export function swapAssemblyConstraint(
  c: AssemblyConstraint,
): AssemblyConstraint {
  if (c.kind === 'fix') {
    return cloneAssemblyConstraint(c);
  }
  if (c.kind === 'mate-edge') {
    return {
      id: c.id,
      kind: 'mate-edge',
      source: cloneEdgeSignature(c.target),
      target: cloneEdgeSignature(c.source),
    };
  }
  return {
    id: c.id,
    kind: c.kind,
    source: cloneFaceSignature(c.target),
    target: cloneFaceSignature(c.source),
    ...(c.parallelMode ? { parallelMode: c.parallelMode } : {}),
  };
}

function measureInstanceDelta(
  prev: PartInstance,
  next: PartInstance,
): { posDelta: number; quatDelta: number } {
  const posDelta = Math.hypot(
    next.position[0] - prev.position[0],
    next.position[1] - prev.position[1],
    next.position[2] - prev.position[2],
  );

  // Align quaternion hemisphere so q and -q produce zero delta.
  const rawDot =
    prev.quaternion[0] * next.quaternion[0] +
    prev.quaternion[1] * next.quaternion[1] +
    prev.quaternion[2] * next.quaternion[2] +
    prev.quaternion[3] * next.quaternion[3];
  const sign = rawDot < 0 ? -1 : 1;

  const quatDelta = Math.hypot(
    next.quaternion[0] - sign * prev.quaternion[0],
    next.quaternion[1] - sign * prev.quaternion[1],
    next.quaternion[2] - sign * prev.quaternion[2],
    next.quaternion[3] - sign * prev.quaternion[3],
  );

  return { posDelta, quatDelta };
}

function addUniqueLockedNormal(
  lockedByInstance: Map<string, Vec3[]>,
  instanceId: string,
  normal: Vec3,
): void {
  const len = Math.hypot(normal.x, normal.y, normal.z);
  if (!Number.isFinite(len) || len <= EPS) return;
  const u: Vec3 = { x: normal.x / len, y: normal.y / len, z: normal.z / len };
  const list = lockedByInstance.get(instanceId);
  if (!list) {
    lockedByInstance.set(instanceId, [u]);
    return;
  }
  for (const existing of list) {
    const absDot = Math.abs(
      existing.x * u.x + existing.y * u.y + existing.z * u.z,
    );
    if (absDot > 0.9999) {
      return;
    }
  }
  list.push(u);
}

/**
 * Deterministically replays all permanent assembly constraints across up to 6 passes
 * until convergence (`maxPosDelta < 1e-4 && maxQuatDelta < 1e-4`).
 *
 * - Missing instances, parts, faces, or edges are flagged as `{ status: 'broken' }`.
 * - If not converged after 6 passes, any constraint still producing a significant delta
 *   on the final pass is flagged as `{ status: 'conflict' }`.
 */
export function replayAssemblyConstraints(
  instances: readonly PartInstance[],
  parts: ReadonlyMap<string, ConvexPart>,
  constraints: readonly AssemblyConstraint[],
): ReplayAssemblyConstraintsResult {
  const working = instances.map(cloneInstance);

  if (constraints.length === 0) {
    return {
      instances: working,
      results: {},
      converged: true,
    };
  }

  const indexById = new Map<string, number>();
  for (let i = 0; i < working.length; i++) {
    indexById.set(working[i].id, i);
  }

  const results: Record<string, AssemblyConstraintStatus> = {};
  const fixedIds = new Set<string>();
  const validInstanceIds = new Set<string>(indexById.keys());

  // Pre-scan all `fix` constraints so fixed anchors are known regardless of order.
  for (const constraint of constraints) {
    if (constraint.kind !== 'fix') continue;
    if (indexById.has(constraint.instanceId)) {
      fixedIds.add(constraint.instanceId);
      results[constraint.id] = { status: 'ok' };
    } else {
      results[constraint.id] = {
        status: 'broken',
        message: `Fixed instance "${constraint.instanceId}" not found`,
      };
    }
  }

  // Propagate hop distances from fixed anchors so chains (e.g. C -> B -> A with fix(C))
  // orient cleanly away from fixed roots without oscillating.
  const distToFixed = computeFixedAnchorDistances(constraints, validInstanceIds);

  const lastPassDelta = new Map<
    string,
    { posDelta: number; quatDelta: number }
  >();
  let converged = false;

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let maxPosDelta = 0;
    let maxQuatDelta = 0;
    lastPassDelta.clear();
    const lockedNormalsByInstance = new Map<string, Vec3[]>();

    for (const constraint of constraints) {
      if (constraint.kind === 'fix') continue;

      const sourceId = constraint.source.instanceId;
      const targetId = constraint.target.instanceId;

      if (sourceId === targetId) {
        results[constraint.id] = {
          status: 'broken',
          message: 'Source and target refer to the same instance',
        };
        continue;
      }

      const sourceIdx = indexById.get(sourceId);
      const targetIdx = indexById.get(targetId);
      if (sourceIdx === undefined || targetIdx === undefined) {
        results[constraint.id] = {
          status: 'broken',
          message:
            sourceIdx === undefined
              ? `Source instance "${sourceId}" not found`
              : `Target instance "${targetId}" not found`,
        };
        continue;
      }

      const sourceInst = working[sourceIdx];
      const targetInst = working[targetIdx];
      const sourcePart = parts.get(sourceInst.partId);
      const targetPart = parts.get(targetInst.partId);

      if (!sourcePart || !targetPart) {
        results[constraint.id] = {
          status: 'broken',
          message: !sourcePart
            ? `Part "${sourceInst.partId}" not found`
            : `Part "${targetInst.partId}" not found`,
        };
        continue;
      }

      const sourceFixed = fixedIds.has(sourceId);
      const targetFixed = fixedIds.has(targetId);

      if (constraint.kind === 'mate-edge') {
        const sourceEdge = resolveEdgeSignature(sourcePart, constraint.source);
        const targetEdge = resolveEdgeSignature(targetPart, constraint.target);
        if (!sourceEdge || !targetEdge) {
          results[constraint.id] = {
            status: 'broken',
            message: !sourceEdge
              ? 'Source edge could not be resolved on updated part'
              : 'Target edge could not be resolved on updated part',
          };
          continue;
        }

        if (sourceFixed && targetFixed) {
          const hypothetical = mateEdges(
            sourceInst,
            sourceEdge,
            targetInst,
            targetEdge,
          ).instance;
          const delta = measureInstanceDelta(sourceInst, hypothetical);
          if (
            delta.posDelta < CONVERGENCE_POS_EPS &&
            delta.quatDelta < CONVERGENCE_QUAT_EPS
          ) {
            results[constraint.id] = { status: 'ok' };
          } else {
            results[constraint.id] = {
              status: 'conflict',
              message:
                'Both parts are fixed and cannot be moved to satisfy this constraint',
            };
          }
          continue;
        }

        const dSource = distToFixed.get(sourceId) ?? Infinity;
        const dTarget = distToFixed.get(targetId) ?? Infinity;
        const moveTarget = dSource < dTarget;

        const movingIdx = moveTarget ? targetIdx : sourceIdx;
        const movingInst = moveTarget ? targetInst : sourceInst;
        const anchorInst = moveTarget ? sourceInst : targetInst;
        const movingEdge = moveTarget ? targetEdge : sourceEdge;
        const anchorEdge = moveTarget ? sourceEdge : targetEdge;

        const nextInst = mateEdges(
          movingInst,
          movingEdge,
          anchorInst,
          anchorEdge,
        ).instance;

        const delta = measureInstanceDelta(movingInst, nextInst);
        working[movingIdx] = nextInst;
        results[constraint.id] = { status: 'ok' };
        lastPassDelta.set(constraint.id, delta);

        if (delta.posDelta > maxPosDelta) maxPosDelta = delta.posDelta;
        if (delta.quatDelta > maxQuatDelta) maxQuatDelta = delta.quatDelta;
        continue;
      }

      const sourceFace = resolveFaceSignature(sourcePart, constraint.source);
      const targetFace = resolveFaceSignature(targetPart, constraint.target);
      if (!sourceFace || !targetFace) {
        results[constraint.id] = {
          status: 'broken',
          message: !sourceFace
            ? 'Source face could not be resolved on updated part'
            : 'Target face could not be resolved on updated part',
        };
        continue;
      }

      if (sourceFixed && targetFixed) {
        let hypothetical: PartInstance;
        if (constraint.kind === 'parallel') {
          hypothetical = alignFacesParallel(
            sourceInst,
            sourceFace,
            targetInst,
            targetFace,
            constraint.parallelMode ?? 'nearest',
          );
        } else if (constraint.kind === 'mate') {
          hypothetical = mateFaces(
            sourceInst,
            sourceFace,
            targetInst,
            targetFace,
          );
        } else {
          hypothetical = flushFaces(
            sourceInst,
            sourceFace,
            targetInst,
            targetFace,
          );
        }
        const delta = measureInstanceDelta(sourceInst, hypothetical);
        if (
          delta.posDelta < CONVERGENCE_POS_EPS &&
          delta.quatDelta < CONVERGENCE_QUAT_EPS
        ) {
          results[constraint.id] = { status: 'ok' };
        } else {
          results[constraint.id] = {
            status: 'conflict',
            message:
              'Both parts are fixed and cannot be moved to satisfy this constraint',
          };
        }
        continue;
      }

      const dSource = distToFixed.get(sourceId) ?? Infinity;
      const dTarget = distToFixed.get(targetId) ?? Infinity;
      const moveTarget = dSource < dTarget;

      const movingIdx = moveTarget ? targetIdx : sourceIdx;
      const movingId = moveTarget ? targetId : sourceId;
      const movingInst = moveTarget ? targetInst : sourceInst;
      const anchorInst = moveTarget ? sourceInst : targetInst;
      const movingFace = moveTarget ? targetFace : sourceFace;
      const anchorFace = moveTarget ? sourceFace : targetFace;

      const lockedNormals = lockedNormalsByInstance.get(movingId);
      const rotOpts =
        lockedNormals && lockedNormals.length > 0
          ? { lockedNormals }
          : undefined;

      let nextInst: PartInstance;
      if (constraint.kind === 'parallel') {
        nextInst = alignFacesParallel(
          movingInst,
          movingFace,
          anchorInst,
          anchorFace,
          constraint.parallelMode ?? 'nearest',
          rotOpts,
        );
      } else if (constraint.kind === 'mate') {
        nextInst = mateFaces(
          movingInst,
          movingFace,
          anchorInst,
          anchorFace,
          rotOpts,
        );
      } else {
        nextInst = flushFaces(
          movingInst,
          movingFace,
          anchorInst,
          anchorFace,
          rotOpts,
        );
      }

      const satisfiedNormal = getWorldFaceFrame(movingFace, nextInst).normal;
      addUniqueLockedNormal(lockedNormalsByInstance, movingId, satisfiedNormal);

      const delta = measureInstanceDelta(movingInst, nextInst);
      working[movingIdx] = nextInst;
      results[constraint.id] = { status: 'ok' };
      lastPassDelta.set(constraint.id, delta);

      if (delta.posDelta > maxPosDelta) maxPosDelta = delta.posDelta;
      if (delta.quatDelta > maxQuatDelta) maxQuatDelta = delta.quatDelta;
    }

    if (
      maxPosDelta < CONVERGENCE_POS_EPS &&
      maxQuatDelta < CONVERGENCE_QUAT_EPS
    ) {
      converged = true;
      break;
    }
  }

  if (!converged) {
    for (const constraint of constraints) {
      const delta = lastPassDelta.get(constraint.id);
      if (
        delta &&
        (delta.posDelta >= CONVERGENCE_POS_EPS ||
          delta.quatDelta >= CONVERGENCE_QUAT_EPS)
      ) {
        results[constraint.id] = {
          status: 'conflict',
          message: 'Did not converge (possible cycle or conflicting constraints)',
        };
      }
    }
  }

  return {
    instances: working,
    results,
    converged,
  };
}
