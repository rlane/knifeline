import { describe, expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from 'three';
import type { ConvexPart, Face, PartInstance, Vec3 } from '../types';
import { flushFaces, mateFaces } from './alignment';
import { measureFaces } from './measurement';

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function quatFromEulerDeg(
  rx: number,
  ry: number,
  rz: number,
): [number, number, number, number] {
  const deg = Math.PI / 180;
  const q = new Quaternion().setFromEuler(
    new Euler(rx * deg, ry * deg, rz * deg, 'XYZ'),
  );
  return [q.x, q.y, q.z, q.w];
}

function makeBoxPart(
  id: string,
  lengthX: number,
  thicknessY: number,
  widthZ: number,
): ConvexPart {
  const hx = lengthX / 2;
  const hy = thicknessY / 2;
  const hz = widthZ / 2;

  const faces: Face[] = [
    {
      id: 'right',
      normal: { x: 1, y: 0, z: 0 },
      centroid: { x: hx, y: 0, z: 0 },
      vertices: [
        { x: hx, y: -hy, z: -hz },
        { x: hx, y: hy, z: -hz },
        { x: hx, y: hy, z: hz },
        { x: hx, y: -hy, z: hz },
      ],
      origin: 'stock',
    },
    {
      id: 'left',
      normal: { x: -1, y: 0, z: 0 },
      centroid: { x: -hx, y: 0, z: 0 },
      vertices: [
        { x: -hx, y: -hy, z: hz },
        { x: -hx, y: hy, z: hz },
        { x: -hx, y: hy, z: -hz },
        { x: -hx, y: -hy, z: -hz },
      ],
      origin: 'stock',
    },
    {
      id: 'top',
      normal: { x: 0, y: 1, z: 0 },
      centroid: { x: 0, y: hy, z: 0 },
      vertices: [
        { x: -hx, y: hy, z: -hz },
        { x: -hx, y: hy, z: hz },
        { x: hx, y: hy, z: hz },
        { x: hx, y: hy, z: -hz },
      ],
      origin: 'stock',
    },
    {
      id: 'bottom',
      normal: { x: 0, y: -1, z: 0 },
      centroid: { x: 0, y: -hy, z: 0 },
      vertices: [
        { x: -hx, y: -hy, z: hz },
        { x: -hx, y: -hy, z: -hz },
        { x: hx, y: -hy, z: -hz },
        { x: hx, y: -hy, z: hz },
      ],
      origin: 'stock',
    },
    {
      id: 'front',
      normal: { x: 0, y: 0, z: 1 },
      centroid: { x: 0, y: 0, z: hz },
      vertices: [
        { x: -hx, y: -hy, z: hz },
        { x: hx, y: -hy, z: hz },
        { x: hx, y: hy, z: hz },
        { x: -hx, y: hy, z: hz },
      ],
      origin: 'stock',
    },
    {
      id: 'back',
      normal: { x: 0, y: 0, z: -1 },
      centroid: { x: 0, y: 0, z: -hz },
      vertices: [
        { x: hx, y: -hy, z: -hz },
        { x: -hx, y: -hy, z: -hz },
        { x: -hx, y: hy, z: -hz },
        { x: hx, y: hy, z: -hz },
      ],
      origin: 'stock',
    },
  ];

  return {
    id,
    stockProfile: {
      label: '2x4',
      thickness: thicknessY,
      width: widthZ,
      isNominal: true,
    },
    faces,
    dimensions: { length: lengthX, thickness: thicknessY, width: widthZ },
    previewTransform: {
      stockCenter: { x: hx, y: hy, z: hz },
      explodeOffset: { x: 0, y: 0, z: 0 },
    },
  };
}

function faceById(part: ConvexPart, id: string): Face {
  const f = part.faces.find((face) => face.id === id);
  if (!f) throw new Error(`Missing face ${id}`);
  return f;
}

function makeInstance(
  id: string,
  partId: string,
  position: [number, number, number] = [0, 0, 0],
  quaternion: [number, number, number, number] = [0, 0, 0, 1],
): PartInstance {
  return { id, label: `${partId} #1`, partId, position, quaternion };
}

function makeQuadFace(id: string, vertices: Vec3[], normal: Vec3): Face {
  const n = new Vector3(normal.x, normal.y, normal.z).normalize();
  const c = vertices.reduce(
    (acc, v) => ({ x: acc.x + v.x, y: acc.y + v.y, z: acc.z + v.z }),
    { x: 0, y: 0, z: 0 },
  );
  const count = Math.max(1, vertices.length);
  return {
    id,
    normal: { x: n.x, y: n.y, z: n.z },
    centroid: { x: c.x / count, y: c.y / count, z: c.z / count },
    vertices,
    origin: 'cut',
  };
}

describe('measureFaces — parallel opposing faces', () => {
  it('measures exact 14.5" clear gap between parallel opposing stud faces (16" O.C. framing)', () => {
    const stud = makeBoxPart('stud', 96, 1.5, 3.5);
    // Stand studs vertically (+90° around Z): local +Y becomes world -X, local -Y becomes world +X
    const qVertical = quatFromEulerDeg(0, 0, 90);
    const studLeft = makeInstance('stud-1', 'stud', [0, 48, 0], qVertical);
    const studRight = makeInstance('stud-2', 'stud', [16, 48, 0], qVertical);

    // studLeft's 'bottom' face points +X at x = +0.75; studRight's 'top' face points -X at x = 15.25
    const m = measureFaces(
      faceById(stud, 'bottom'),
      studLeft,
      faceById(stud, 'top'),
      studRight,
    );

    expect(m.distance).toBeCloseTo(14.5, 10);
    expect(dist3(m.pointA, m.pointB)).toBeCloseTo(14.5, 10);
    expect(m.planeAngleDeg).toBeCloseTo(0, 10);
    expect(m.normalAngleDeg).toBeCloseTo(180, 10);
    expect(m.parallelKind).toBe('opposing');
    // Witness points lie on each opposing face (x = 0.75 and x = 15.25), centered in the overlap
    expect(m.pointA.x).toBeCloseTo(0.75, 10);
    expect(m.pointB.x).toBeCloseTo(15.25, 10);
    expect(m.pointA.y).toBeCloseTo(48, 10);
    expect(m.pointB.y).toBeCloseTo(48, 10);
    expect(m.pointA.z).toBeCloseTo(0, 10);
    expect(m.pointB.z).toBeCloseTo(0, 10);
  });

  it('measures exact 1.5" thickness between top and bottom faces of the same 2x4 instance', () => {
    const board = makeBoxPart('rail', 36, 1.5, 3.5);
    const inst = makeInstance(
      'rail-1',
      'rail',
      [12, 7.5, -4],
      quatFromEulerDeg(22, -31, 14),
    );

    const m = measureFaces(
      faceById(board, 'top'),
      inst,
      faceById(board, 'bottom'),
      inst,
    );

    expect(m.distance).toBeCloseTo(1.5, 10);
    expect(dist3(m.pointA, m.pointB)).toBeCloseTo(1.5, 10);
    expect(m.planeAngleDeg).toBeCloseTo(0, 10);
    expect(m.normalAngleDeg).toBeCloseTo(180, 10);
    expect(m.parallelKind).toBe('opposing');
  });

  it('measures exact diagonal edge-to-edge distance (> plane gap) for laterally shifted parallel faces', () => {
    // Board A: length 10 along X (x in [-5, 5]), thickness 2 along Y -> top face at y = 1
    // Board B: length 10 along X, shifted to center x = 14 (x in [9, 19]), bottom face at y = 4
    // Normal plane gap = 4 - 1 = 3". Lateral X gap between closest edges = 9 - 5 = 4".
    // Exact 3D closest distance = hypot(3, 4) = 5"!
    const box = makeBoxPart('box', 10, 2, 4);
    const instA = makeInstance('a', 'box', [0, 0, 0]);
    const instB = makeInstance('b', 'box', [14, 5, 0]);

    const m = measureFaces(
      faceById(box, 'top'),
      instA,
      faceById(box, 'bottom'),
      instB,
    );

    expect(m.distance).toBeCloseTo(5, 10);
    expect(dist3(m.pointA, m.pointB)).toBeCloseTo(5, 10);
    expect(m.planeAngleDeg).toBeCloseTo(0, 10);
    expect(m.normalAngleDeg).toBeCloseTo(180, 10);
    expect(m.parallelKind).toBe('opposing');
    // Closest edge on A is x = 5, y = 1; closest edge on B is x = 9, y = 4
    expect(m.pointA.x).toBeCloseTo(5, 10);
    expect(m.pointA.y).toBeCloseTo(1, 10);
    expect(m.pointB.x).toBeCloseTo(9, 10);
    expect(m.pointB.y).toBeCloseTo(4, 10);
    expect(m.pointA.z).toBeCloseTo(m.pointB.z, 10);
  });

  it('measures exact plane gap for parallel crossing "+" strips where no vertex projects inside the other face', () => {
    const stripA = makeQuadFace(
      'stripA',
      [
        { x: -10, y: 0, z: -1 },
        { x: -10, y: 0, z: 1 },
        { x: 10, y: 0, z: 1 },
        { x: 10, y: 0, z: -1 },
      ],
      { x: 0, y: 1, z: 0 },
    );
    const stripB = makeQuadFace(
      'stripB',
      [
        { x: -1, y: 10, z: 10 },
        { x: -1, y: 10, z: -10 },
        { x: 1, y: 10, z: -10 },
        { x: 1, y: 10, z: 10 },
      ],
      { x: 0, y: -1, z: 0 },
    );
    const inst = makeInstance('i', 'p');

    const m = measureFaces(stripA, inst, stripB, inst);

    expect(m.distance).toBeCloseTo(10, 10);
    expect(dist3(m.pointA, m.pointB)).toBeCloseTo(10, 10);
    expect(m.parallelKind).toBe('opposing');
    expect(m.pointA).toEqual({ x: 0, y: 0, z: 0 });
    expect(m.pointB).toEqual({ x: 0, y: 10, z: 0 });
  });
});

describe('measureFaces — touching / mated faces', () => {
  it('returns distance === 0, planeAngleDeg === 0, opposing for mated faces', () => {
    const leg = makeBoxPart('leg', 24, 1.5, 3.5);
    const beam = makeBoxPart('beam', 36, 1.5, 3.5);

    const beamInst = makeInstance(
      'beam-1',
      'beam',
      [0, 28, 0],
      quatFromEulerDeg(10, -20, 5),
    );
    const legRaw = makeInstance(
      'leg-1',
      'leg',
      [0, 14, 0],
      quatFromEulerDeg(5, 15, 80),
    );

    const legEnd = faceById(leg, 'right');
    const beamBottom = faceById(beam, 'bottom');
    const legMated = mateFaces(legRaw, legEnd, beamInst, beamBottom);

    const m = measureFaces(legEnd, legMated, beamBottom, beamInst);

    expect(m.distance).toBe(0);
    expect(dist3(m.pointA, m.pointB)).toBe(0);
    expect(m.planeAngleDeg).toBeCloseTo(0, 6);
    expect(m.normalAngleDeg).toBeCloseTo(180, 6);
    expect(m.parallelKind).toBe('opposing');
  });

  it('returns distance === 0 when two faces touch at a single corner vertex', () => {
    const box = makeBoxPart('cube', 4, 4, 4);
    const instA = makeInstance('a', 'cube', [0, 0, 0]);
    const instB = makeInstance('b', 'cube', [4, 4, 4]);

    // A's top face is y = 2, x in [-2, 2], z in [-2, 2]
    // B's bottom face is y = 2, x in [2, 6], z in [2, 6]
    // They meet solely at corner (2, 2, 2)
    const m = measureFaces(
      faceById(box, 'top'),
      instA,
      faceById(box, 'bottom'),
      instB,
    );

    expect(m.distance).toBe(0);
    expect(m.pointA.x).toBeCloseTo(2, 10);
    expect(m.pointA.y).toBeCloseTo(2, 10);
    expect(m.pointA.z).toBeCloseTo(2, 10);
    expect(m.pointB).toEqual(m.pointA);
    expect(m.parallelKind).toBe('opposing');
  });
});

describe('measureFaces — coplanar flush faces', () => {
  it('measures exact lateral edge-to-edge gap for coplanar codirectional separated faces', () => {
    const boardA = makeBoxPart('boardA', 12, 1.5, 3.5);
    const boardB = makeBoxPart('boardB', 12, 1.5, 3.5);

    // boardA occupies x in [-6, 6]; boardB occupies x in [12.25, 24.25] -> lateral gap = 6.25"
    const instA = makeInstance('a', 'boardA', [0, 0, 0]);
    const instB = makeInstance('b', 'boardB', [18.25, 0, 0]);

    const m = measureFaces(
      faceById(boardA, 'top'),
      instA,
      faceById(boardB, 'top'),
      instB,
    );

    expect(m.distance).toBeCloseTo(6.25, 10);
    expect(dist3(m.pointA, m.pointB)).toBeCloseTo(6.25, 10);
    expect(m.planeAngleDeg).toBeCloseTo(0, 10);
    expect(m.normalAngleDeg).toBeCloseTo(0, 10);
    expect(m.parallelKind).toBe('codirectional');
    expect(m.pointA.x).toBeCloseTo(6, 10);
    expect(m.pointB.x).toBeCloseTo(12.25, 10);
    expect(m.pointA.y).toBeCloseTo(0.75, 10);
    expect(m.pointB.y).toBeCloseTo(0.75, 10);
  });

  it('returns distance === 0 with a shared interior witness point for overlapping coplanar faces', () => {
    // Two crossing "+" coplanar rectangles in y = 0: no vertex of either is inside the other!
    const rectA = makeQuadFace(
      'rectA',
      [
        { x: -6, y: 0, z: -1 },
        { x: -6, y: 0, z: 1 },
        { x: 6, y: 0, z: 1 },
        { x: 6, y: 0, z: -1 },
      ],
      { x: 0, y: 1, z: 0 },
    );
    const rectB = makeQuadFace(
      'rectB',
      [
        { x: -1, y: 0, z: -6 },
        { x: -1, y: 0, z: 6 },
        { x: 1, y: 0, z: 6 },
        { x: 1, y: 0, z: -6 },
      ],
      { x: 0, y: 1, z: 0 },
    );
    const inst = makeInstance('i', 'p');

    const m = measureFaces(rectA, inst, rectB, inst);

    expect(m.distance).toBe(0);
    expect(m.planeAngleDeg).toBeCloseTo(0, 10);
    expect(m.normalAngleDeg).toBeCloseTo(0, 10);
    expect(m.parallelKind).toBe('codirectional');
    expect(m.pointA).toEqual({ x: 0, y: 0, z: 0 });
    expect(m.pointB).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('measures flushed rotated boards accurately', () => {
    const boardA = makeBoxPart('a', 10, 1.5, 3.5);
    const boardB = makeBoxPart('b', 10, 1.5, 3.5);

    const target = makeInstance(
      'b-1',
      'b',
      [0, 5, 0],
      quatFromEulerDeg(15, 25, -10),
    );
    const movingRaw = makeInstance(
      'a-1',
      'a',
      [0, 12, 0],
      quatFromEulerDeg(5, 25, 0),
    );

    const topA = faceById(boardA, 'top');
    const topB = faceById(boardB, 'top');
    const flushed = flushFaces(movingRaw, topA, target, topB);

    const m = measureFaces(topA, flushed, topB, target);

    expect(m.distance).toBe(0);
    expect(m.planeAngleDeg).toBeCloseTo(0, 6);
    expect(m.normalAngleDeg).toBeCloseTo(0, 6);
    expect(m.parallelKind).toBe('codirectional');
  });
});

describe('measureFaces — perpendicular 90° faces', () => {
  it('returns distance === 0 and 90° when perpendicular faces meet at a shared edge', () => {
    const board = makeBoxPart('board', 24, 1.5, 3.5);
    const inst = makeInstance('b-1', 'board', [5, 2, -3]);

    // 'top' (y = 2.75) and 'right' (x = 17) share the edge x = 17, y = 2.75, z in [-4.75, -1.25]
    const m = measureFaces(
      faceById(board, 'top'),
      inst,
      faceById(board, 'right'),
      inst,
    );

    expect(m.distance).toBe(0);
    expect(m.planeAngleDeg).toBeCloseTo(90, 10);
    expect(m.normalAngleDeg).toBeCloseTo(90, 10);
    expect(m.parallelKind).toBe('none');
    expect(m.pointA.x).toBeCloseTo(17, 10);
    expect(m.pointA.y).toBeCloseTo(2.75, 10);
    expect(m.pointA.z).toBeCloseTo(-3, 10);
    expect(m.pointB).toEqual(m.pointA);
  });

  it('measures exact closest distance between separated perpendicular faces', () => {
    const box = makeBoxPart('box', 10, 2, 4);
    // Box A at origin: top face is y = 1, x in [-5, 5], z in [-2, 2]
    // Box B at [10, 8, 0]: left face is x = 5, y in [7, 9], z in [-2, 2] -> closest edge at (5, 7, z) to (5, 1, z) = 6"
    const instA = makeInstance('a', 'box', [0, 0, 0]);
    const instB = makeInstance('b', 'box', [10, 8, 0]);

    const m1 = measureFaces(
      faceById(box, 'top'),
      instA,
      faceById(box, 'left'),
      instB,
    );

    expect(m1.distance).toBeCloseTo(6, 10);
    expect(dist3(m1.pointA, m1.pointB)).toBeCloseTo(6, 10);
    expect(m1.planeAngleDeg).toBeCloseTo(90, 10);
    expect(m1.normalAngleDeg).toBeCloseTo(90, 10);
    expect(m1.parallelKind).toBe('none');
    expect(m1.pointA.x).toBeCloseTo(5, 10);
    expect(m1.pointA.y).toBeCloseTo(1, 10);
    expect(m1.pointB.x).toBeCloseTo(5, 10);
    expect(m1.pointB.y).toBeCloseTo(7, 10);

    // Shift Box B further in X so closest pair is diagonal corner/edge:
    // B left face at x = 8, y in [7, 9]; A top face ends at x = 5, y = 1
    // Delta = (3, 6) -> distance = hypot(3, 6) = sqrt(45)
    const instB2 = makeInstance('b2', 'box', [13, 8, 0]);
    const m2 = measureFaces(
      faceById(box, 'top'),
      instA,
      faceById(box, 'left'),
      instB2,
    );

    expect(m2.distance).toBeCloseTo(Math.hypot(3, 6), 10);
    expect(dist3(m2.pointA, m2.pointB)).toBeCloseTo(Math.hypot(3, 6), 10);
    expect(m2.planeAngleDeg).toBeCloseTo(90, 10);
  });
});

describe('measureFaces — angled 15° mitered face vs horizontal beam face', () => {
  it('computes exact planeAngleDeg === 15° and exact closest corner/edge distance', () => {
    const beam = makeBoxPart('beam', 36, 1.5, 3.5);
    // Horizontal beam underside at y = 20, x in [-18, 18], z in [-1.75, 1.75], normal = (0, -1, 0)
    const beamInst = makeInstance('beam-1', 'beam', [0, 20.75, 0]);
    const beamBottom = faceById(beam, 'bottom');

    // Construct a 15° mitered top end face of a vertical 2x4 leg below the beam:
    // Face center at (0, 16, 0), width 3.5 along Z (z in [-1.75, 1.75]),
    // cross-section thickness 1.5 along X (x in [-0.75, 0.75]), sloped at 15° around Z:
    // y(x) = 16 + x * tan(15°), so highest edge is at x = +0.75 with y = 16 + 0.75 * tan(15°).
    // Outward normal pointing up-left: (-sin(15°), cos(15°), 0).
    const miterRad = (15 * Math.PI) / 180;
    const dy = 0.75 * Math.tan(miterRad);
    const miterFace = makeQuadFace(
      'miter_top',
      [
        { x: -0.75, y: 16 - dy, z: -1.75 },
        { x: -0.75, y: 16 - dy, z: 1.75 },
        { x: 0.75, y: 16 + dy, z: 1.75 },
        { x: 0.75, y: 16 + dy, z: -1.75 },
      ],
      { x: -Math.sin(miterRad), y: Math.cos(miterRad), z: 0 },
    );
    const legInst = makeInstance('leg-1', 'leg', [0, 0, 0]);

    const m = measureFaces(miterFace, legInst, beamBottom, beamInst);

    const expectedDist = 20 - (16 + dy);
    expect(m.distance).toBeCloseTo(expectedDist, 10);
    expect(dist3(m.pointA, m.pointB)).toBeCloseTo(expectedDist, 10);
    expect(m.planeAngleDeg).toBeCloseTo(15, 10);
    // Beam bottom points (0, -1, 0) while miter points (-sin15°, +cos15°, 0) -> normalAngle = 165°
    expect(m.normalAngleDeg).toBeCloseTo(165, 10);
    expect(m.parallelKind).toBe('none');
    // Closest point on miter face is along its high edge x = +0.75, y = 16 + dy
    expect(m.pointA.x).toBeCloseTo(0.75, 10);
    expect(m.pointA.y).toBeCloseTo(16 + dy, 10);
    // Projected straight up onto beam bottom at x = +0.75, y = 20
    expect(m.pointB.x).toBeCloseTo(0.75, 10);
    expect(m.pointB.y).toBeCloseTo(20, 10);
    expect(m.pointA.z).toBeCloseTo(m.pointB.z, 10);
  });
});

describe('measureFaces — skew non-parallel crossing edges', () => {
  it('finds exact interior segment-segment closest points strictly inside both edges', () => {
    // Polygon A lies in the tilted plane y = -x (x <= 0, y >= 0), with front-most edge along
    // x = 0, y = 0, z in [-4, 4] (this edge is closest to Polygon B).
    const polyA = makeQuadFace(
      'polyA',
      [
        { x: 0, y: 0, z: -4 },
        { x: 0, y: 0, z: 4 },
        { x: -3, y: -3, z: 4 },
        { x: -3, y: -3, z: -4 },
      ],
      { x: -Math.SQRT1_2, y: Math.SQRT1_2, z: 0 },
    );

    // Polygon B lies above A with its lowest edge strictly along y = 3, z = 0, x in [-4, 4]
    // and extends upward away from A (+y, +z).
    // The two closest edges are:
    //   eA: (0, 0, z), z in [-4, 4]   (direction +Z)
    //   eB: (x, 3, 0), x in [-4, 4]   (direction +X)
    // They are skew and cross orthogonally at interior midpoints:
    //   pointA = (0, 0, 0), pointB = (0, 3, 0), exact distance = 3!
    const polyB = makeQuadFace(
      'polyB',
      [
        { x: -4, y: 3, z: 0 },
        { x: 4, y: 3, z: 0 },
        { x: 4, y: 6, z: 3 },
        { x: -4, y: 6, z: 3 },
      ],
      { x: 0, y: -Math.SQRT1_2, z: Math.SQRT1_2 },
    );

    const inst = makeInstance('i', 'p');
    const m = measureFaces(polyA, inst, polyB, inst);

    expect(m.distance).toBeCloseTo(3, 10);
    expect(dist3(m.pointA, m.pointB)).toBeCloseTo(3, 10);
    expect(m.pointA.x).toBeCloseTo(0, 10);
    expect(m.pointA.y).toBeCloseTo(0, 10);
    expect(m.pointA.z).toBeCloseTo(0, 10);
    expect(m.pointB.x).toBeCloseTo(0, 10);
    expect(m.pointB.y).toBeCloseTo(3, 10);
    expect(m.pointB.z).toBeCloseTo(0, 10);
    // Verify planeAngleDeg: nA = (-1/√2, 1/√2, 0), nB = (0, -1/√2, 1/√2) -> dot = -0.5 -> 60° plane, 120° normal
    expect(m.planeAngleDeg).toBeCloseTo(60, 10);
    expect(m.normalAngleDeg).toBeCloseTo(120, 10);
    expect(m.parallelKind).toBe('none');
  });
});

describe('measureFaces — intersecting polygons', () => {
  it('returns distance === 0 with a shared witness point for non-parallel piercing polygons', () => {
    const horiz = makeQuadFace(
      'horiz',
      [
        { x: -5, y: 0, z: -5 },
        { x: -5, y: 0, z: 5 },
        { x: 5, y: 0, z: 5 },
        { x: 5, y: 0, z: -5 },
      ],
      { x: 0, y: 1, z: 0 },
    );
    const vert = makeQuadFace(
      'vert',
      [
        { x: 0, y: -4, z: -3 },
        { x: 0, y: 4, z: -3 },
        { x: 0, y: 4, z: 3 },
        { x: 0, y: -4, z: 3 },
      ],
      { x: 1, y: 0, z: 0 },
    );
    const inst = makeInstance('i', 'p');

    const m = measureFaces(horiz, inst, vert, inst);

    expect(m.distance).toBe(0);
    expect(m.planeAngleDeg).toBeCloseTo(90, 10);
    expect(m.normalAngleDeg).toBeCloseTo(90, 10);
    expect(m.parallelKind).toBe('none');
    // Shared intersection segment is x = 0, y = 0, z in [-3, 3]; witness is at midpoint (0, 0, 0)
    expect(m.pointA).toEqual({ x: 0, y: 0, z: 0 });
    expect(m.pointB).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('does NOT report 0 when planes cross both polygons but the intersection segments are disjoint', () => {
    // Both polygons cross the line x = 0, y = 0, but A spans z in [2, 5] while B spans z in [-5, -2] -> gap = 4"
    const polyA = makeQuadFace(
      'a',
      [
        { x: -3, y: 0, z: 2 },
        { x: -3, y: 0, z: 5 },
        { x: 3, y: 0, z: 5 },
        { x: 3, y: 0, z: 2 },
      ],
      { x: 0, y: 1, z: 0 },
    );
    const polyB = makeQuadFace(
      'b',
      [
        { x: 0, y: -3, z: -5 },
        { x: 0, y: 3, z: -5 },
        { x: 0, y: 3, z: -2 },
        { x: 0, y: -3, z: -2 },
      ],
      { x: 1, y: 0, z: 0 },
    );
    const inst = makeInstance('i', 'p');

    const m = measureFaces(polyA, inst, polyB, inst);

    expect(m.distance).toBeCloseTo(4, 10);
    expect(m.pointA).toEqual({ x: 0, y: 0, z: 2 });
    expect(m.pointB).toEqual({ x: 0, y: 0, z: -2 });
  });
});

describe('measureFaces — invariants, symmetry, and angle thresholds', () => {
  it('is symmetric between (A, B) and (B, A) and invariant under global 3D rigid transforms', () => {
    const boardA = makeBoxPart('a', 20, 1.5, 3.5);
    const boardB = makeBoxPart('b', 16, 1.5, 3.5);

    const instA = makeInstance(
      'a-1',
      'a',
      [-4, 2, 1],
      quatFromEulerDeg(12, 28, -17),
    );
    const instB = makeInstance(
      'b-1',
      'b',
      [15, 9, -6],
      quatFromEulerDeg(-35, 14, 42),
    );
    const faceA = faceById(boardA, 'right');
    const faceB = faceById(boardB, 'top');

    const ab = measureFaces(faceA, instA, faceB, instB);
    const ba = measureFaces(faceB, instB, faceA, instA);

    expect(ab.distance).toBeCloseTo(ba.distance, 10);
    expect(ab.planeAngleDeg).toBeCloseTo(ba.planeAngleDeg, 10);
    expect(ab.normalAngleDeg).toBeCloseTo(ba.normalAngleDeg, 10);
    expect(ab.parallelKind).toBe(ba.parallelKind);
    expect(dist3(ab.pointA, ba.pointB)).toBeLessThan(1e-9);
    expect(dist3(ab.pointB, ba.pointA)).toBeLessThan(1e-9);

    // Apply a global rigid transform (rotation + translation) to both instances
    const qWorld = new Quaternion().setFromEuler(
      new Euler(0.7, -1.1, 0.4, 'XYZ'),
    );
    const tWorld = new Vector3(100, -45, 73);
    const transformInst = (inst: PartInstance): PartInstance => {
      const p = new Vector3(...inst.position)
        .applyQuaternion(qWorld)
        .add(tWorld);
      const q = qWorld
        .clone()
        .multiply(new Quaternion(...inst.quaternion))
        .normalize();
      return {
        ...inst,
        position: [p.x, p.y, p.z],
        quaternion: [q.x, q.y, q.z, q.w],
      };
    };

    const abMoved = measureFaces(
      faceA,
      transformInst(instA),
      faceB,
      transformInst(instB),
    );

    expect(abMoved.distance).toBeCloseTo(ab.distance, 10);
    expect(abMoved.planeAngleDeg).toBeCloseTo(ab.planeAngleDeg, 10);
    expect(abMoved.normalAngleDeg).toBeCloseTo(ab.normalAngleDeg, 10);
    expect(abMoved.parallelKind).toBe(ab.parallelKind);
  });

  it('classifies parallelKind around the 0.05° threshold and keeps exact distance for slight tilts', () => {
    const board = makeBoxPart('board', 40, 2, 4);
    const base = makeInstance('base', 'board', [0, 0, 0]);
    const topFace = faceById(board, 'top');
    const bottomFace = faceById(board, 'bottom');

    // 0.02° tilt (< 0.05°): parallelKind is 'opposing', yet distance must be exact at the lower edge!
    const tiltDeg = 0.02;
    const tiltRad = (tiltDeg * Math.PI) / 180;
    const tiltedInst = makeInstance(
      'tilted',
      'board',
      [0, 10, 0],
      quatFromEulerDeg(0, 0, tiltDeg),
    );
    const mSlight = measureFaces(topFace, base, bottomFace, tiltedInst);

    expect(mSlight.parallelKind).toBe('opposing');
    expect(mSlight.planeAngleDeg).toBeCloseTo(tiltDeg, 8);
    expect(mSlight.normalAngleDeg).toBeCloseTo(180 - tiltDeg, 8);
    // Lowest vertex of tilted bottom face (local (-20, -1, z)):
    // world y = 10 + (-20)*sin(tilt) + (-1)*cos(tilt); base top is at y = 1
    const expectedExactGap =
      10 - 20 * Math.sin(tiltRad) - Math.cos(tiltRad) - 1;
    expect(mSlight.distance).toBeCloseTo(expectedExactGap, 10);

    // 0.04° codirectional -> 'codirectional'; 0.06° -> 'none'
    const codirIn = makeInstance(
      'c1',
      'board',
      [0, 5, 0],
      quatFromEulerDeg(0, 0, 0.04),
    );
    const codirOut = makeInstance(
      'c2',
      'board',
      [0, 5, 0],
      quatFromEulerDeg(0, 0, 0.06),
    );
    expect(measureFaces(topFace, base, topFace, codirIn).parallelKind).toBe(
      'codirectional',
    );
    expect(measureFaces(topFace, base, topFace, codirOut).parallelKind).toBe(
      'none',
    );
  });

  it('finds exact vertex-to-face-interior projection for non-rectangular convex polygons and handles same-face measurement', () => {
    // Large horizontal tabletop at y = 0, x in [-20, 20], z in [-20, 20]
    const table = makeBoxPart('table', 40, 2, 40);
    const tableInst = makeInstance('table-1', 'table', [0, -1, 0]);
    const tableTop = faceById(table, 'top'); // y = 0

    // Tilted triangle hovering directly over the middle of the tabletop:
    // Lowest vertex at (2, 3.25, -1), other two vertices higher up at y = 7 and y = 8
    const triFace = makeQuadFace(
      'tri',
      [
        { x: 2, y: 3.25, z: -1 },
        { x: 5, y: 7, z: 2 },
        { x: -1, y: 8, z: 3 },
      ],
      { x: 1, y: -3, z: 2 },
    );
    const triInst = makeInstance('tri-1', 'tri', [0, 0, 0]);

    const m = measureFaces(triFace, triInst, tableTop, tableInst);
    expect(m.distance).toBeCloseTo(3.25, 10);
    expect(m.pointA).toEqual({ x: 2, y: 3.25, z: -1 });
    expect(m.pointB).toEqual({ x: 2, y: 0, z: -1 });

    // Same-face self-measurement -> distance 0, codirectional, centered on face
    const selfM = measureFaces(tableTop, tableInst, tableTop, tableInst);
    expect(selfM.distance).toBe(0);
    expect(selfM.planeAngleDeg).toBeCloseTo(0, 10);
    expect(selfM.normalAngleDeg).toBeCloseTo(0, 10);
    expect(selfM.parallelKind).toBe('codirectional');
    expect(selfM.pointA).toEqual({ x: 0, y: 0, z: 0 });
    expect(selfM.pointB).toEqual({ x: 0, y: 0, z: 0 });
  });
});
