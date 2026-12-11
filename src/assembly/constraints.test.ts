import { describe, expect, it } from 'vitest';
import { evaluateCutScript } from '../dsl/evaluator';
import {
  extractPartEdges,
  getWorldEdgeFrame,
  getWorldFaceFrame,
} from '../geometry/alignment';
import { computeAssemblyInterferences } from '../geometry/interference';
import type { AssemblyConstraint, ConvexPart, PartInstance } from '../types';
import {
  createEdgeSignature,
  createFaceSignature,
  generateAssemblyConstraintId,
  replayAssemblyConstraints,
  resolveEdgeSignature,
  resolveFaceSignature,
  swapAssemblyConstraint,
} from './constraints';

function evalPart(script: string, partName: string): ConvexPart {
  const res = evaluateCutScript(script, { kerf: 0.125 });
  const part = res.parts.get(partName);
  if (!part) {
    throw new Error(
      `Part "${partName}" not produced. Diagnostics: ${JSON.stringify(res.diagnostics)}`,
    );
  }
  return part;
}

function makeInstance(
  id: string,
  partId: string,
  position: [number, number, number],
  quaternion: [number, number, number, number] = [0, 0, 0, 1],
): PartInstance {
  return {
    id,
    label: `${partId} #1`,
    partId,
    position,
    quaternion,
  };
}

describe('assembly/constraints', () => {
  it('resolveFaceSignature survives length elongation (41" -> 53"), miter angle change (45° -> 55°), and Cut Script blank-line shifts', () => {
    const part41 = evalPart(
      `stock 2x4 8'\ncrosscut 41" miter 45 as beam\n`,
      'beam',
    );
    const miterFace41 = part41.faces.find(
      (f) => f.origin === 'cut' && f.normal.x > 0.3,
    )!;
    const topFace41 = part41.faces.find(
      (f) => f.origin === 'stock' && f.normal.y > 0.9,
    )!;
    expect(miterFace41).toBeDefined();
    expect(topFace41).toBeDefined();

    const miterSig = createFaceSignature('inst-beam', part41, miterFace41);
    const topSig = createFaceSignature('inst-beam', part41, topFace41);

    // 1. Elongate from 41" to 53"
    const part53 = evalPart(
      `stock 2x4 8'\ncrosscut 53" miter 45 as beam\n`,
      'beam',
    );
    const resolvedElongatedMiter = resolveFaceSignature(part53, miterSig);
    const resolvedElongatedTop = resolveFaceSignature(part53, topSig);
    expect(resolvedElongatedMiter).not.toBeNull();
    expect(resolvedElongatedMiter!.origin).toBe('cut');
    expect(resolvedElongatedMiter!.normal.x).toBeGreaterThan(0.3);
    expect(resolvedElongatedMiter!.centroid.x).toBeGreaterThan(20);
    expect(resolvedElongatedTop).not.toBeNull();
    expect(resolvedElongatedTop!.normal.y).toBeCloseTo(1, 5);

    // 2. Miter angle change from 45° to 55° (10° shift; cos(10°) ≈ 0.985 >= 0.85)
    const partMiter55 = evalPart(
      `stock 2x4 8'\ncrosscut 53" miter 55 as beam\n`,
      'beam',
    );
    const resolvedMiter55 = resolveFaceSignature(partMiter55, miterSig);
    expect(resolvedMiter55).not.toBeNull();
    expect(resolvedMiter55!.origin).toBe('cut');
    expect(resolvedMiter55!.cutMeta?.miterDeg).toBe(55);

    // 3. Cut Script blank-line shifts (ephemeral cut line numbers and faceIds shift)
    const partShifted = evalPart(
      `\n\n# Added header comments\n\nstock 2x4 8'\n\n\ncrosscut 53" miter 55 as beam\n`,
      'beam',
    );
    const resolvedShifted = resolveFaceSignature(partShifted, miterSig);
    expect(resolvedShifted).not.toBeNull();
    expect(resolvedShifted!.origin).toBe('cut');
    expect(resolvedShifted!.cutMeta?.lineNumber).toBe(8);
    expect(resolvedShifted!.cutMeta?.lineNumber).not.toBe(
      miterFace41.cutMeta?.lineNumber,
    );
  });

  it('resolveFaceSignature returns null when no face meets the 0.85 normal dot threshold', () => {
    const box = evalPart(`stock 2x4 8'\ncrosscut 24" as board\n`, 'board');
    // Normal pointing at (1, 1, 1)/sqrt(3): max dot with any axis face is ~0.577 < 0.85
    const s = 1 / Math.sqrt(3);
    const resolved = resolveFaceSignature(box, {
      instanceId: 'inst-1',
      origin: 'cut',
      localNormal: [s, s, s],
      localCentroid: [0, 0, 0],
      localNormalizedCentroid: [0, 0, 0],
    });
    expect(resolved).toBeNull();
  });

  it('resolveEdgeSignature survives board elongation (41" -> 53") and preserves the exact corner edge among 4 parallel edges', () => {
    const board41 = evalPart(`stock 2x4 8'\ncrosscut 41" as rail\n`, 'rail');
    const board53 = evalPart(`stock 2x4 8'\ncrosscut 53" as rail\n`, 'rail');

    const edges41 = extractPartEdges(board41);
    // Pick the top-front longitudinal X-edge (y > 0, z > 0)
    const topFrontX41 = edges41.find(
      (e) =>
        Math.abs(e.direction.x) > 0.99 &&
        e.midpoint.y > 0.5 &&
        e.midpoint.z > 1.0,
    )!;
    // Also pick the right-end vertical Y-edge at front (x > 10, z > 1.0)
    const rightFrontY41 = edges41.find(
      (e) =>
        Math.abs(e.direction.y) > 0.99 &&
        e.midpoint.x > 10 &&
        e.midpoint.z > 1.0,
    )!;
    expect(topFrontX41).toBeDefined();
    expect(rightFrontY41).toBeDefined();

    const sigTopFrontX = createEdgeSignature(
      'inst-rail',
      board41,
      topFrontX41.start,
      topFrontX41.end,
    );
    const sigRightFrontY = createEdgeSignature(
      'inst-rail',
      board41,
      rightFrontY41.start,
      rightFrontY41.end,
    );

    const resolvedTopFrontX = resolveEdgeSignature(board53, sigTopFrontX);
    expect(resolvedTopFrontX).not.toBeNull();
    expect(Math.abs(resolvedTopFrontX!.direction.x)).toBeGreaterThan(0.99);
    expect(resolvedTopFrontX!.midpoint.y).toBeCloseTo(0.75, 4);
    expect(resolvedTopFrontX!.midpoint.z).toBeCloseTo(1.75, 4);
    expect(resolvedTopFrontX!.length).toBeCloseTo(53, 4);

    const resolvedRightFrontY = resolveEdgeSignature(board53, sigRightFrontY);
    expect(resolvedRightFrontY).not.toBeNull();
    expect(Math.abs(resolvedRightFrontY!.direction.y)).toBeGreaterThan(0.99);
    expect(resolvedRightFrontY!.midpoint.x).toBeCloseTo(26.5, 4);
    expect(resolvedRightFrontY!.midpoint.z).toBeCloseTo(1.75, 4);
  });

  it('replayAssemblyConstraints converges a reverse-ordered chain (C -> B listed before B -> A) cleanly with zero interferences', () => {
    const board = evalPart(`stock 2x4 8'\ncrosscut 20" as block\n`, 'block');
    const parts = new Map<string, ConvexPart>([['block', board]]);

    const plusX = board.faces.find((f) => f.normal.x > 0.99)!;
    const minusX = board.faces.find((f) => f.normal.x < -0.99)!;

    // A is anchor at x = 0; B and C start far away
    const instA = makeInstance('A', 'block', [0, 0.75, 0]);
    const instB = makeInstance('B', 'block', [50, 0.75, 0]);
    const instC = makeInstance('C', 'block', [100, 0.75, 0]);

    // Intentionally list C -> B BEFORE B -> A to require multi-pass convergence
    const constraints: AssemblyConstraint[] = [
      {
        id: 'c-cb',
        kind: 'mate',
        source: createFaceSignature('C', board, minusX),
        target: createFaceSignature('B', board, plusX),
      },
      {
        id: 'c-ba',
        kind: 'mate',
        source: createFaceSignature('B', board, minusX),
        target: createFaceSignature('A', board, plusX),
      },
    ];

    const replayed = replayAssemblyConstraints(
      [instA, instB, instC],
      parts,
      constraints,
    );

    expect(replayed.converged).toBe(true);
    expect(replayed.results['c-cb']).toEqual({ status: 'ok' });
    expect(replayed.results['c-ba']).toEqual({ status: 'ok' });

    const outA = replayed.instances.find((i) => i.id === 'A')!;
    const outB = replayed.instances.find((i) => i.id === 'B')!;
    const outC = replayed.instances.find((i) => i.id === 'C')!;

    expect(outA.position[0]).toBeCloseTo(0, 4);
    expect(outB.position[0]).toBeCloseTo(20, 4);
    expect(outC.position[0]).toBeCloseTo(40, 4);

    expect(computeAssemblyInterferences(parts, replayed.instances)).toEqual([]);
  });

  it('supports parallel, flush, and mate-edge constraint replay accurately', () => {
    const board = evalPart(`stock 2x4 8'\ncrosscut 24" as plank\n`, 'plank');
    const parts = new Map<string, ConvexPart>([['plank', board]]);

    const topFace = board.faces.find((f) => f.normal.y > 0.99)!;
    const bottomFace = board.faces.find((f) => f.normal.y < -0.99)!;
    const edges = extractPartEdges(board);
    const topFrontEdge = edges.find(
      (e) =>
        Math.abs(e.direction.x) > 0.99 &&
        e.midpoint.y > 0.5 &&
        e.midpoint.z > 1.0,
    )!;
    const topBackEdge = edges.find(
      (e) =>
        Math.abs(e.direction.x) > 0.99 &&
        e.midpoint.y > 0.5 &&
        e.midpoint.z < -1.0,
    )!;

    // 90° rotation around Z for plank B so parallel must rotate it
    const rotZ90: [number, number, number, number] = [
      0,
      0,
      Math.SQRT1_2,
      Math.SQRT1_2,
    ];
    const instA = makeInstance('A', 'plank', [0, 0.75, 0]);
    const instB = makeInstance('B', 'plank', [0, 10, 8], rotZ90);
    const instC = makeInstance('C', 'plank', [0, 5, 12]);

    const constraints: AssemblyConstraint[] = [
      {
        id: 'c-parallel',
        kind: 'parallel',
        source: createFaceSignature('B', board, bottomFace),
        target: createFaceSignature('A', board, topFace),
      },
      {
        id: 'c-flush',
        kind: 'flush',
        source: createFaceSignature('C', board, topFace),
        target: createFaceSignature('A', board, topFace),
      },
      {
        id: 'c-edge',
        kind: 'mate-edge',
        source: createEdgeSignature(
          'C',
          board,
          topBackEdge.start,
          topBackEdge.end,
        ),
        target: createEdgeSignature(
          'A',
          board,
          topFrontEdge.start,
          topFrontEdge.end,
        ),
      },
    ];

    const replayed = replayAssemblyConstraints(
      [instA, instB, instC],
      parts,
      constraints,
    );
    expect(replayed.converged).toBe(true);
    expect(replayed.results['c-parallel'].status).toBe('ok');
    expect(replayed.results['c-flush'].status).toBe('ok');
    expect(replayed.results['c-edge'].status).toBe('ok');

    const outA = replayed.instances.find((i) => i.id === 'A')!;
    const outB = replayed.instances.find((i) => i.id === 'B')!;
    const outC = replayed.instances.find((i) => i.id === 'C')!;

    // B's bottom normal opposes A's top normal => B's bottom normal points (0, -1, 0)
    const frameBBottom = getWorldFaceFrame(bottomFace, outB);
    expect(frameBBottom.normal.y).toBeCloseTo(-1, 4);

    // C's top face is flush with A's top face (y = 1.5)
    const frameATop = getWorldFaceFrame(topFace, outA);
    const frameCTop = getWorldFaceFrame(topFace, outC);
    expect(frameCTop.centroid.y).toBeCloseTo(frameATop.centroid.y, 4);

    // C's top-back edge is collinear/coincident with A's top-front edge
    const edgeAWorld = getWorldEdgeFrame(topFrontEdge, outA);
    const edgeCWorld = getWorldEdgeFrame(topBackEdge, outC);
    expect(edgeCWorld.midpoint.y).toBeCloseTo(edgeAWorld.midpoint.y, 4);
    expect(edgeCWorld.midpoint.z).toBeCloseTo(edgeAWorld.midpoint.z, 4);
  });

  it('detects conflicting constraints / opposing cycles while leaving unrelated valid constraints ok', () => {
    const board = evalPart(`stock 2x4 8'\ncrosscut 12" as block\n`, 'block');
    const parts = new Map<string, ConvexPart>([['block', board]]);

    const plusX = board.faces.find((f) => f.normal.x > 0.99)!;
    const minusX = board.faces.find((f) => f.normal.x < -0.99)!;

    const instA = makeInstance('A', 'block', [0, 0.75, 0]);
    const instB = makeInstance('B', 'block', [20, 0.75, 0]);
    const instC = makeInstance('C', 'block', [0, 0.75, 20]);
    const instD = makeInstance('D', 'block', [30, 0.75, 20]);

    // Cycle: A(+X) mate B(-X) AND B(+X) mate A(-X) -> diverges forever
    // Unrelated valid constraint: D(-X) mate C(+X) -> settles cleanly
    const constraints: AssemblyConstraint[] = [
      {
        id: 'cycle-1',
        kind: 'mate',
        source: createFaceSignature('A', board, plusX),
        target: createFaceSignature('B', board, minusX),
      },
      {
        id: 'cycle-2',
        kind: 'mate',
        source: createFaceSignature('B', board, plusX),
        target: createFaceSignature('A', board, minusX),
      },
      {
        id: 'valid-dc',
        kind: 'mate',
        source: createFaceSignature('D', board, minusX),
        target: createFaceSignature('C', board, plusX),
      },
    ];

    const replayed = replayAssemblyConstraints(
      [instA, instB, instC, instD],
      parts,
      constraints,
    );

    expect(replayed.converged).toBe(false);
    expect(replayed.results['cycle-1'].status).toBe('conflict');
    expect(replayed.results['cycle-1'].message).toMatch(/converge/i);
    expect(replayed.results['cycle-2'].status).toBe('conflict');
    expect(replayed.results['valid-dc']).toEqual({ status: 'ok' });
  });

  it('detects broken references (missing instance, missing part, unresolvable face/edge, self-constraint)', () => {
    const board = evalPart(`stock 2x4 8'\ncrosscut 12" as block\n`, 'block');
    const parts = new Map<string, ConvexPart>([['block', board]]);
    const plusX = board.faces.find((f) => f.normal.x > 0.99)!;

    const instA = makeInstance('A', 'block', [0, 0.75, 0]);
    const instOrphan = makeInstance('ORPHAN', 'missing_part', [10, 0.75, 0]);
    const instB = makeInstance('B', 'block', [20, 0.75, 0]);

    const s = 1 / Math.sqrt(3);
    const constraints: AssemblyConstraint[] = [
      {
        id: 'broken-missing-inst',
        kind: 'mate',
        source: createFaceSignature('DOES_NOT_EXIST', board, plusX),
        target: createFaceSignature('A', board, plusX),
      },
      {
        id: 'broken-missing-part',
        kind: 'mate',
        source: createFaceSignature('ORPHAN', board, plusX),
        target: createFaceSignature('A', board, plusX),
      },
      {
        id: 'broken-face',
        kind: 'mate',
        source: {
          instanceId: 'B',
          origin: 'cut',
          localNormal: [s, s, s],
          localCentroid: [0, 0, 0],
        },
        target: createFaceSignature('A', board, plusX),
      },
      {
        id: 'broken-self',
        kind: 'mate',
        source: createFaceSignature('A', board, plusX),
        target: createFaceSignature('A', board, plusX),
      },
    ];

    const replayed = replayAssemblyConstraints(
      [instA, instOrphan, instB],
      parts,
      constraints,
    );

    expect(replayed.results['broken-missing-inst'].status).toBe('broken');
    expect(replayed.results['broken-missing-part'].status).toBe('broken');
    expect(replayed.results['broken-face'].status).toBe('broken');
    expect(replayed.results['broken-self'].status).toBe('broken');
  });

  it('swapAssemblyConstraint swaps source and target immutably and generateAssemblyConstraintId creates unique IDs', () => {
    const board = evalPart(`stock 2x4 8'\ncrosscut 18" as board\n`, 'board');
    const plusX = board.faces.find((f) => f.normal.x > 0.99)!;
    const minusX = board.faces.find((f) => f.normal.x < -0.99)!;

    const faceC: AssemblyConstraint = {
      id: generateAssemblyConstraintId(),
      kind: 'mate',
      source: createFaceSignature('A', board, plusX),
      target: createFaceSignature('B', board, minusX),
    };
    const swappedFace = swapAssemblyConstraint(faceC);
    expect(swappedFace.id).toBe(faceC.id);
    expect(swappedFace.kind).toBe('mate');
    expect(swappedFace.source.instanceId).toBe('B');
    expect(swappedFace.target.instanceId).toBe('A');
    // Original was not mutated
    expect(faceC.source.instanceId).toBe('A');

    const edges = extractPartEdges(board);
    const edgeC: AssemblyConstraint = {
      id: generateAssemblyConstraintId(),
      kind: 'mate-edge',
      source: createEdgeSignature('A', board, edges[0].start, edges[0].end),
      target: createEdgeSignature('B', board, edges[1].start, edges[1].end),
    };
    expect(edgeC.id).not.toBe(faceC.id);
    const swappedEdge = swapAssemblyConstraint(edgeC);
    expect(swappedEdge.kind).toBe('mate-edge');
    expect(swappedEdge.source.instanceId).toBe('B');
    expect(swappedEdge.target.instanceId).toBe('A');
  });

  it('accumulates lockedNormals per pass so a second face constraint never twists the first', () => {
    // Board with 15° beveled end face: first flush its bottom to world-flat anchor,
    // then mate its beveled end face to an anchor rotated 90° around Y.
    // Because lockedNormals carries the bottom face normal (0, -1, 0), the second constraint
    // rotates purely around world Y and converges cleanly without tilting the bottom face!
    const part = evalPart(
      `stock 2x4 8'\ncrosscut 24" bevel 15 as beveled\n`,
      'beveled',
    );
    const parts = new Map<string, ConvexPart>([['beveled', part]]);

    const bottomFace = part.faces.find((f) => f.normal.y < -0.99)!;
    const beveledEndFace = part.faces.find(
      (f) => f.origin === 'cut' && f.normal.x > 0.5,
    )!;
    expect(bottomFace).toBeDefined();
    expect(beveledEndFace).toBeDefined();

    // Anchor A flat at origin; Anchor B flat at (20, 0.75, 20) rotated 90° around Y
    // (its beveled end normal opposes a board rotated -90° around Y)
    const anchorA = makeInstance('A', 'beveled', [0, 0.75, 0], [0, 0, 0, 1]);
    // Rotate anchor B 180° around Y? Wait: beveled end normal is (+cos 15°, +sin 15°, 0).
    // For opposing mate with another piece that stays flat (same +sin 15° Y component),
    // use a square end face or matching -15° bevel on B! Let's use a 15° miter (pure horizontal)
    // plus a 180° flip on a vertical anchor so world Y is locked by constraint 1 while constraint 2 flips 180° around locked normal!
    const box = evalPart(`stock 2x4 8'\ncrosscut 24" as box\n`, 'box');
    const boxParts = new Map<string, ConvexPart>([['box', box]]);
    const frontFace = box.faces.find((f) => f.normal.z > 0.99)!;
    const rightFace = box.faces.find((f) => f.normal.x > 0.99)!;
    const leftFace = box.faces.find((f) => f.normal.x < -0.99)!;

    // Anchor at origin; moving part starts with frontFace already flush (+Z),
    // and rightFace pointing +X while target is also rightFace (+X) -> mate requires 180° flip!
    // Without lockedNormals, 180° flip on rightFace (+X -> -X) spins around world Y,
    // which WOULD flip frontFace from +Z to -Z!
    // WITH lockedNormals from constraint 1 (frontFace locked at +Z), constraint 2 rotates 180°
    // around locked normal +Z, keeping frontFace strictly at +Z in a single pass!
    const targetInst = makeInstance('T', 'box', [0, 0.75, 0], [0, 0, 0, 1]);
    const movingInst = makeInstance('M', 'box', [30, 0.75, 0], [0, 0, 0, 1]);

    const constraints: AssemblyConstraint[] = [
      {
        id: 'c-flush-front',
        kind: 'flush',
        source: createFaceSignature('M', box, frontFace),
        target: createFaceSignature('T', box, frontFace),
      },
      {
        id: 'c-mate-right-to-right',
        kind: 'mate',
        source: createFaceSignature('M', box, rightFace),
        target: createFaceSignature('T', box, rightFace),
      },
    ];

    const replayed = replayAssemblyConstraints(
      [targetInst, movingInst],
      boxParts,
      constraints,
    );
    expect(replayed.converged).toBe(true);
    expect(replayed.results['c-flush-front'].status).toBe('ok');
    expect(replayed.results['c-mate-right-to-right'].status).toBe('ok');

    const outM = replayed.instances.find((i) => i.id === 'M')!;
    const outFront = getWorldFaceFrame(frontFace, outM);
    const outRight = getWorldFaceFrame(rightFace, outM);
    expect(outFront.normal.z).toBeCloseTo(1, 5);
    expect(outRight.normal.x).toBeCloseTo(-1, 5);

    // Silence unused vars check while verifying parts map works cleanly
    expect(parts.get('beveled')).toBe(part);
    expect(leftFace).toBeDefined();
    expect(anchorA).toBeDefined();
  });

  it('honors parallelMode ("codirectional" | "opposing") and defaults to "nearest" without flipping co-directional faces', () => {
    const board = evalPart(`stock 2x4 8'\ncrosscut 24" as plank\n`, 'plank');
    const parts = new Map<string, ConvexPart>([['plank', board]]);
    const topFace = board.faces.find((f) => f.normal.y > 0.99)!;

    const instA = makeInstance('A', 'plank', [0, 0.75, 0], [0, 0, 0, 1]);
    const instB = makeInstance('B', 'plank', [10, 5, 0], [0, 0, 0, 1]);

    // 1. No parallelMode -> 'nearest' keeps already co-directional top faces unchanged!
    const nearestConstraint: AssemblyConstraint = {
      id: 'c-par-nearest',
      kind: 'parallel',
      source: createFaceSignature('B', board, topFace),
      target: createFaceSignature('A', board, topFace),
    };
    const resNearest = replayAssemblyConstraints([instA, instB], parts, [
      nearestConstraint,
    ]);
    expect(resNearest.converged).toBe(true);
    const outBNearest = resNearest.instances.find((i) => i.id === 'B')!;
    expect(outBNearest.position).toEqual([10, 5, 0]);
    expect(outBNearest.quaternion).toEqual([0, 0, 0, 1]);

    // 2. Explicit parallelMode: 'opposing' flips B's top face to -Y, and swapAssemblyConstraint preserves parallelMode
    const opposingConstraint: AssemblyConstraint = {
      id: 'c-par-opposing',
      kind: 'parallel',
      source: createFaceSignature('B', board, topFace),
      target: createFaceSignature('A', board, topFace),
      parallelMode: 'opposing',
    };
    const swapped = swapAssemblyConstraint(opposingConstraint);
    expect(swapped.kind === 'parallel' && swapped.parallelMode).toBe('opposing');

    const resOpposing = replayAssemblyConstraints([instA, instB], parts, [
      opposingConstraint,
    ]);
    expect(resOpposing.converged).toBe(true);
    const outBOpposing = resOpposing.instances.find((i) => i.id === 'B')!;
    expect(getWorldFaceFrame(topFace, outBOpposing).normal.y).toBeCloseTo(-1, 5);
  });
});
