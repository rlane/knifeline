import { describe, expect, it } from 'vitest';
import { GALLERY_PROJECTS } from '../defaults/gallery.ts';
import { extractDrawingVariables } from '../drawing/geometry.ts';
import { evaluateCutScript } from '../dsl/evaluator.ts';
import type { ConvexPart, PartInstance } from '../types.ts';
import { mateFaces } from './alignment.ts';
import { analyzeAssemblyHealth } from './assemblyHealth.ts';
import { intersectConvexPolygons2D, signedArea2D } from './halfSpace.ts';
import { computeAssemblyInterferences } from './interference.ts';

function quatAxisAngle(
  ax: number,
  ay: number,
  az: number,
  deg: number,
): [number, number, number, number] {
  const len = Math.hypot(ax, ay, az) || 1;
  const half = (deg * Math.PI) / 360;
  const s = Math.sin(half) / len;
  return [ax * s, ay * s, az * s, Math.cos(half)];
}

function mulQuat(
  a: [number, number, number, number],
  b: [number, number, number, number],
): [number, number, number, number] {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

function evalParts(dsl: string, kerf = 0.125): Map<string, ConvexPart> {
  const res = evaluateCutScript(dsl, { kerf });
  const errors = res.diagnostics.filter((d) => d.severity === 'error');
  if (errors.length > 0) {
    throw new Error(`DSL error: ${errors.map((e) => e.message).join('; ')}`);
  }
  return res.parts;
}

function makeInst(
  id: string,
  partId: string,
  position: [number, number, number],
  quaternion: [number, number, number, number] = [0, 0, 0, 1],
  label = id,
): PartInstance {
  return { id, label, partId, position, quaternion };
}

const Q_ID: [number, number, number, number] = [0, 0, 0, 1];
const Q_RZ_90 = quatAxisAngle(0, 0, 1, 90);
const Q_RX_90 = quatAxisAngle(1, 0, 0, 90);
const Q_RY_90 = quatAxisAngle(0, 1, 0, 90);

describe('intersectConvexPolygons2D', () => {
  it('computes exact intersection area of overlapping rectangles', () => {
    const a = [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 4 },
      { x: 0, y: 4 },
    ];
    const b = [
      { x: 2, y: 1 },
      { x: 6, y: 1 },
      { x: 6, y: 5 },
      { x: 2, y: 5 },
    ];
    const inter = intersectConvexPolygons2D(a, b);
    expect(inter).not.toBeNull();
    expect(signedArea2D(inter!)).toBeCloseTo(6, 5);
  });

  it('handles CW winding and returns null for disjoint polygons', () => {
    const aCW = [
      { x: 0, y: 0 },
      { x: 0, y: 2 },
      { x: 2, y: 2 },
      { x: 2, y: 0 },
    ];
    const b = [
      { x: 1, y: 0 },
      { x: 3, y: 0 },
      { x: 3, y: 2 },
      { x: 1, y: 2 },
    ];
    const inter = intersectConvexPolygons2D(aCW, b);
    expect(inter).not.toBeNull();
    expect(signedArea2D(inter!)).toBeCloseTo(2, 5);

    const c = [
      { x: 4, y: 0 },
      { x: 6, y: 0 },
      { x: 6, y: 2 },
      { x: 4, y: 2 },
    ];
    expect(intersectConvexPolygons2D(aCW, c)).toBeNull();
  });
});

describe('analyzeAssemblyHealth — Empty & Trivial Assemblies', () => {
  it('returns an empty clean report for 0 or 1 board on the floor', () => {
    const parts = evalParts(`stock 2x4 8'\ncrosscut 24" as board`);
    expect(analyzeAssemblyHealth(parts, [])).toEqual({
      issues: [],
      errorCount: 0,
      warningCount: 0,
      infoCount: 0,
    });
    const single = analyzeAssemblyHealth(parts, [makeInst('b1', 'board', [0, 0.75, 0])]);
    expect(single.errorCount).toBe(0);
    expect(single.warningCount).toBe(0);
  });
});

describe('analyzeAssemblyHealth — Tier A Rules', () => {
  it('A1 (interference): flags overlapping solids as error and accepts precomputed interferences', () => {
    const parts = evalParts(`stock 2x4 8'\ncrosscut 20" as beam`);
    const insts = [
      makeInst('a', 'beam', [0, 0.75, 0], Q_ID, 'Beam A'),
      makeInst('b', 'beam', [10, 0.75, 0], Q_ID, 'Beam B'),
    ];
    const report = analyzeAssemblyHealth(parts, insts);
    const a1 = report.issues.filter((i) => i.code === 'interference');
    expect(a1).toHaveLength(1);
    expect(a1[0].severity).toBe('error');
    expect(a1[0].category).toBe('interference');
    expect(a1[0].message).toContain('Beam A');
    expect(a1[0].message).toContain('Beam B');
    expect(a1[0].message).toContain('in³');
    expect(report.errorCount).toBe(1);

    // Precomputed interferences path produces identical A1 result
    const pre = computeAssemblyInterferences(parts, insts);
    const reportPre = analyzeAssemblyHealth(parts, insts, pre);
    expect(reportPre.issues.filter((i) => i.code === 'interference')).toHaveLength(1);

    // Negative: flush touching beams have zero A1
    const clean = analyzeAssemblyHealth(parts, [
      makeInst('a', 'beam', [0, 0.75, 0]),
      makeInst('b', 'beam', [0, 2.25, 0]),
    ]);
    expect(clean.errorCount).toBe(0);
  });

  it('A2 (floating-part): warns on disconnected mid-air parts, skips single-part or grounded parts', () => {
    const parts = evalParts(`stock 2x4 8'\ncrosscut 20" as board`);
    // Positive: board B hovers 5" above floor disconnected from grounded board A
    const rep = analyzeAssemblyHealth(parts, [
      makeInst('a', 'board', [0, 0.75, 0]),
      makeInst('b', 'board', [0, 6.5, 0]),
    ]);
    const a2 = rep.issues.filter((i) => i.code === 'floating-part');
    expect(a2).toHaveLength(1);
    expect(a2[0].severity).toBe('warning');
    expect(a2[0].instanceIds).toEqual(['b']);
    expect(a2[0].highlight?.segment).toHaveLength(2);

    // Negative: single board hovering alone is skipped (<= 1 instance)
    const singleHover = analyzeAssemblyHealth(parts, [makeInst('b', 'board', [0, 6.5, 0])]);
    expect(singleHover.issues.filter((i) => i.code === 'floating-part')).toHaveLength(0);

    // Negative: stacked touching boards are one connected component
    const stacked = analyzeAssemblyHealth(parts, [
      makeInst('a', 'board', [0, 0.75, 0]),
      makeInst('b', 'board', [0, 2.25, 0]),
    ]);
    expect(stacked.issues.filter((i) => i.code === 'floating-part')).toHaveLength(0);
  });

  it('A3a (wedge-gap): catches square-cut angled leg meeting horizontal beam, passes matched bevel', () => {
    // Positive: 15° tilted square-cut 2x4 leg touching bottom of horizontal beam at one edge -> wedge gap ~0.39"
    const squareParts = evalParts(`
      stock 2x4 8'
      crosscut 24" as beam
      crosscut 20" as leg
    `);
    const qTilt15 = mulQuat(quatAxisAngle(0, 0, 1, 15), Q_RZ_90);
    // For leg (L=20, T=1.5, W=3.5): after Q_RZ_90, X->Y (height 20), Y->-X (thick 1.5), Z->Z (3.5).
    // After 15° around Z: top-most corner of end face is at y = cy + 10*cos(15) + 0.75*sin(15)
    const cos15 = Math.cos((15 * Math.PI) / 180);
    const sin15 = Math.sin((15 * Math.PI) / 180);
    const legTopCornerOffset = 10 * cos15 + 0.75 * sin15;
    const beamBottomY = 20.0;
    const legCenterY = beamBottomY - legTopCornerOffset;

    const badRep = analyzeAssemblyHealth(squareParts, [
      makeInst('beam', 'beam', [0, beamBottomY + 0.75, 0], Q_ID, 'Top Beam'),
      makeInst('leg', 'leg', [0, legCenterY, 0], qTilt15, 'Square Leg'),
    ]);
    const a3a = badRep.issues.filter((i) => i.code === 'wedge-gap');
    expect(a3a).toHaveLength(1);
    expect(a3a[0].severity).toBe('warning');
    expect(a3a[0].highlight?.segment).toHaveLength(2);

    // Positive 2 (5°–9.9° range): 8° square-cut splayed leg meeting horizontal beam (0.21" wedge gap)
    const qTilt8 = mulQuat(quatAxisAngle(0, 0, 1, 8), Q_RZ_90);
    const cos8 = Math.cos((8 * Math.PI) / 180);
    const sin8 = Math.sin((8 * Math.PI) / 180);
    const leg8CenterY = beamBottomY - (10 * cos8 + 0.75 * sin8);
    const bad8Rep = analyzeAssemblyHealth(squareParts, [
      makeInst('beam', 'beam', [0, beamBottomY + 0.75, 0], Q_ID, 'Top Beam'),
      makeInst('leg8', 'leg', [0, leg8CenterY, 0], qTilt8, '8° Splayed Leg'),
    ]);
    const a3a8 = bad8Rep.issues.filter((i) => i.code === 'wedge-gap');
    expect(a3a8).toHaveLength(1);
    expect(a3a8[0].severity).toBe('warning');
    expect(bad8Rep.issues.filter((i) => i.code === 'narrow-gap')).toHaveLength(0);

    // Negative: flush 90° square leg meeting beam underside -> 0° angle, no wedge gap
    const goodRep = analyzeAssemblyHealth(squareParts, [
      makeInst('beam', 'beam', [0, 20.75, 0], Q_ID, 'Top Beam'),
      makeInst('leg', 'leg', [0, 10.0, 0], Q_RZ_90, 'Plumb Leg'),
    ]);
    expect(goodRep.issues.filter((i) => i.code === 'wedge-gap')).toHaveLength(0);
  });

  it('A3b (narrow-gap): catches unintended parallel gap, excludes uniform >=3 slat arrays & bridged spacers', () => {
    const parts = evalParts(`
      stock 1x6 8'
      crosscut 30" as picket
      stock 1x4 8'
      crosscut 30" as rail
      stock 0.25"x5.5" 4'
      crosscut 30" as spacer
    `);

    // Positive: 2 boards separated by 0.15" unintended gap (connected via floor so not A2)
    const badGap = analyzeAssemblyHealth(parts, [
      makeInst('p1', 'picket', [0, 0.375, 0]),
      makeInst('p2', 'picket', [0, 0.375, 5.5 + 0.15]),
    ]);
    const a3b = badGap.issues.filter((i) => i.code === 'narrow-gap');
    expect(a3b).toHaveLength(1);
    expect(a3b[0].severity).toBe('warning');
    expect(a3b[0].highlight?.segment).toHaveLength(2);

    // Negative 1: 4 uniform coplanar pickets with 0.25" spacing -> excluded slat array!
    const slats = [0, 1, 2, 3].map((k) =>
      makeInst(`slat-${k}`, 'picket', [0, 0.375, k * (5.5 + 0.25)]),
    );
    const slatRep = analyzeAssemblyHealth(parts, slats);
    expect(slatRep.issues.filter((i) => i.code === 'narrow-gap')).toHaveLength(0);

    // Negative 2: 0.25" gap bridged flush by a 0.25" spacer -> excluded!
    const bridgedRep = analyzeAssemblyHealth(parts, [
      makeInst('b1', 'picket', [0, 0.375, 0]),
      makeInst('sp', 'spacer', [0, 0.75 + 0.125, 0]),
      makeInst('b2', 'picket', [0, 0.75 + 0.25 + 0.375, 0]),
    ]);
    expect(bridgedRep.issues.filter((i) => i.code === 'narrow-gap')).toHaveLength(0);
  });

  it('A4a (blocked-joinery) & A4b (unused-joinery): catches shelf crossing rear groove & unused groove/cutout', () => {
    const parts = evalParts(`
      stock 1x10 8'
      crosscut 30" as side
      select side
      groove 1/4" width 1/4" depth 1/4" from back
      dado 14" width 3/4" depth 1/4"
      stock 1x10 8'
      crosscut 20" as full_shelf
      stock 1x10 8'
      rip 8 3/4" as ripped_stock, _
      select ripped_stock
      crosscut 20" as short_shelf
      stock 1/4"x20" 4'
      crosscut 30" as back_panel
    `);

    // Side panel stood vertically (grain +X -> +Y via Q_RZ_90; thickness +Y -> -X; width +Z -> +Z)
    // Side inner grooved face faces -X (x = -0.375..+0.375, groove at x in [-0.375, -0.125], z in [-4.375, -4.125])
    const sidePos: [number, number, number] = [0, 15, 0];
    // Full-depth shelf seated in the dado at y = 14 + 0.375, extending into x = -0.125 (crossing the rear groove!)
    const shelfPosBlocked: [number, number, number] = [-10 - 0.125, 14.375, 0];

    const blockedRep = analyzeAssemblyHealth(parts, [
      makeInst('side', 'side', sidePos, Q_RZ_90, 'Right Side'),
      makeInst('shelf', 'full_shelf', shelfPosBlocked, Q_ID, 'Full Shelf'),
    ]);
    const a4a = blockedRep.issues.filter((i) => i.code === 'blocked-joinery');
    expect(a4a).toHaveLength(1);
    expect(a4a[0].severity).toBe('warning');
    expect(a4a[0].highlight?.cavityFaces).toHaveLength(6);
    // Also rear groove has no seated back panel -> A4b info!
    const a4b = blockedRep.issues.filter((i) => i.code === 'unused-joinery');
    expect(a4b.length).toBeGreaterThanOrEqual(1);
    expect(a4b[0].severity).toBe('info');

    // Negative: ripped shelf stops clear of rear groove + 1/4" back panel seated in rear groove -> 0 A4a & 0 A4b
    // Side Z is [-4.625, +4.625]; groove is at back + [0.25, 0.50] = [-4.375, -4.125]
    // Short shelf width = 8.75" -> sits in Z = [-4.125, +4.625] -> center Z = +0.25
    // Back panel: local X(30)->Y, Y(0.25)->Z, Z(20)->X via mul(Q_RZ_90, Q_RX_90)
    const qBackClean = mulQuat(Q_RZ_90, Q_RX_90);
    const cleanRep = analyzeAssemblyHealth(parts, [
      makeInst('side', 'side', sidePos, Q_RZ_90, 'Right Side'),
      makeInst('shelf', 'short_shelf', [-10 - 0.125, 14.375, 0.25], Q_ID, 'Ripped Shelf'),
      makeInst('back', 'back_panel', [-10 - 0.125, 15, -4.25], qBackClean, 'Back Panel'),
    ]);
    expect(cleanRep.issues.filter((i) => i.code === 'blocked-joinery')).toHaveLength(0);
    expect(cleanRep.issues.filter((i) => i.code === 'unused-joinery')).toHaveLength(0);

    // A4b on enclosed interior cutout with nothing seated
    const slotParts = evalParts(`
      stock 2x4 4'
      crosscut 24" as stile
      select stile
      cutout x 9" z 1.25" size 6" 1"
    `);
    const slotRep = analyzeAssemblyHealth(slotParts, [
      makeInst('stile', 'stile', [0, 0.75, 0]),
    ]);
    const slotUnused = slotRep.issues.filter((i) => i.code === 'unused-joinery');
    expect(slotUnused).toHaveLength(1);
    expect(slotUnused[0].severity).toBe('info');
    expect(slotUnused[0].highlight?.cavityFaces).toHaveLength(6);
  });

  it('A5a (tip-over-com): warns when CoM falls outside floor support hull, passes balanced assembly', () => {
    const parts = evalParts(`
      stock 2x4 8'
      crosscut 12" as post
      stock 2x12 8'
      crosscut 36" as heavy_top
    `);
    // Positive: heavy 36" top shifted far to +X so CoM is outside the 1.5"-wide post footprint
    const tipping = analyzeAssemblyHealth(parts, [
      makeInst('post', 'post', [0, 6, 0], Q_RZ_90),
      makeInst('top', 'heavy_top', [14, 12.75, 0]),
    ]);
    const a5a = tipping.issues.filter((i) => i.code === 'tip-over-com');
    expect(a5a).toHaveLength(1);
    expect(a5a[0].severity).toBe('warning');
    expect(a5a[0].highlight?.polygon).toBeDefined();
    expect(a5a[0].highlight?.segment).toHaveLength(2);

    // Negative: centered balanced top
    const balanced = analyzeAssemblyHealth(parts, [
      makeInst('post', 'post', [0, 6, 0], Q_RZ_90),
      makeInst('top', 'heavy_top', [0, 12.75, 0]),
    ]);
    expect(balanced.issues.filter((i) => i.code === 'tip-over-com')).toHaveLength(0);
  });

  it('A5b (compact-overhang): catches overhanging compact stool top, allows <= 6" overhang on tall/wide tables', () => {
    const parts = evalParts(`
      stock 2x4 8'
      crosscut 12" as short_leg
      crosscut 30" as tall_leg
      stock 1"x14" 8'
      crosscut 18" as stool_top
      stock 1"x30" 8'
      crosscut 48" as table_top
    `);

    // Positive: compact stool (H=13", base 10"x8") with 18"x14" top overhanging 4" on X and 3" on Z
    const badStool = analyzeAssemblyHealth(parts, [
      makeInst('l1', 'short_leg', [-4.25, 6, -3.25], Q_RZ_90),
      makeInst('l2', 'short_leg', [4.25, 6, -3.25], Q_RZ_90),
      makeInst('l3', 'short_leg', [-4.25, 6, 3.25], Q_RZ_90),
      makeInst('l4', 'short_leg', [4.25, 6, 3.25], Q_RZ_90),
      makeInst('top', 'stool_top', [0, 12.5, 0]),
    ]);
    const a5bBad = badStool.issues.filter((i) => i.code === 'compact-overhang');
    expect(a5bBad).toHaveLength(1);
    expect(a5bBad[0].severity).toBe('warning');
    expect(a5bBad[0].highlight?.polygon).toBeDefined();
    expect(a5bBad[0].highlight?.segment).toHaveLength(2);

    // Negative: tall/wide table (H=31", base 40"x22") with 4" clamping overhang -> allowed!
    const goodTable = analyzeAssemblyHealth(parts, [
      makeInst('l1', 'tall_leg', [-19.25, 15, -9.25], Q_RZ_90),
      makeInst('l2', 'tall_leg', [19.25, 15, -9.25], Q_RZ_90),
      makeInst('l3', 'tall_leg', [-19.25, 15, 9.25], Q_RZ_90),
      makeInst('l4', 'tall_leg', [19.25, 15, 9.25], Q_RZ_90),
      makeInst('top', 'table_top', [0, 30.5, 0]),
    ]);
    expect(goodTable.issues.filter((i) => i.code === 'compact-overhang')).toHaveLength(0);
  });

  it('A6 (rocking-foot): catches short hovering leg and tilted foot face, passes level flat feet', () => {
    const parts = evalParts(`
      stock 2x4 8'
      crosscut 20" as leg
      crosscut 19.75" as short_leg
      stock 1"x16" 4'
      crosscut 24" as top
    `);

    // Positive 1: 1 of 4 legs is 0.25" short -> hovers 0.25" above floor
    const shortRep = analyzeAssemblyHealth(parts, [
      makeInst('l1', 'leg', [-10, 10, -6], Q_RZ_90),
      makeInst('l2', 'leg', [10, 10, -6], Q_RZ_90),
      makeInst('l3', 'leg', [-10, 10, 6], Q_RZ_90),
      makeInst('l4', 'short_leg', [10, 10.125, 6], Q_RZ_90, 'Short Leg'),
      makeInst('top', 'top', [0, 20.5, 0]),
    ]);
    const a6Short = shortRep.issues.filter((i) => i.code === 'rocking-foot');
    expect(a6Short).toHaveLength(1);
    expect(a6Short[0].instanceIds).toContain('l4');

    // Positive 2: leg tilted 15° with square bottom resting on sharp edge
    const qTilt15 = mulQuat(quatAxisAngle(0, 0, 1, 15), Q_RZ_90);
    const cos15 = Math.cos((15 * Math.PI) / 180);
    const sin15 = Math.sin((15 * Math.PI) / 180);
    const cy = 10 * cos15 + 0.75 * sin15;
    const tiltRep = analyzeAssemblyHealth(parts, [
      makeInst('tilt', 'leg', [0, cy, 0], qTilt15, 'Tilted Leg'),
    ]);
    const a6Tilt = tiltRep.issues.filter((i) => i.code === 'rocking-foot');
    expect(a6Tilt).toHaveLength(1);
    expect(a6Tilt[0].highlight?.polygon).toBeDefined();

    // Negative: all 4 legs level and flat
    const levelRep = analyzeAssemblyHealth(parts, [
      makeInst('l1', 'leg', [-10, 10, -6], Q_RZ_90),
      makeInst('l2', 'leg', [10, 10, -6], Q_RZ_90),
      makeInst('l3', 'leg', [-10, 10, 6], Q_RZ_90),
      makeInst('l4', 'leg', [10, 10, 6], Q_RZ_90),
      makeInst('top', 'top', [0, 20.5, 0]),
    ]);
    expect(levelRep.issues.filter((i) => i.code === 'rocking-foot')).toHaveLength(0);
  });

  it('A7a (long-unsupported-span): flags >28" on 3/4" shelf and >40" on 1.5" plank, passes shorter spans', () => {
    const parts = evalParts(`
      stock 1x10 8'
      crosscut 34" as long_shelf
      crosscut 22" as short_shelf
      stock 2x4 8'
      crosscut 12" as support
      crosscut 48" as long_plank
    `);

    // Positive: 3/4" shelf with 31" clear span between 1.5" end supports
    const sagShelf = analyzeAssemblyHealth(parts, [
      makeInst('s1', 'support', [-16.25, 6, 0], Q_RZ_90),
      makeInst('s2', 'support', [16.25, 6, 0], Q_RZ_90),
      makeInst('shelf', 'long_shelf', [0, 12.375, 0], Q_ID, 'Pine Shelf'),
    ]);
    const a7aShelf = sagShelf.issues.filter((i) => i.code === 'long-unsupported-span');
    expect(a7aShelf).toHaveLength(1);
    expect(a7aShelf[0].severity).toBe('warning');
    expect(a7aShelf[0].highlight?.segment).toHaveLength(2);

    // Positive: 1.5" plank with 45" clear span (> 40")
    const sagPlank = analyzeAssemblyHealth(parts, [
      makeInst('s1', 'support', [-23.25, 6, 0], Q_RZ_90),
      makeInst('s2', 'support', [23.25, 6, 0], Q_RZ_90),
      makeInst('plank', 'long_plank', [0, 12.75, 0], Q_ID, '2x4 Plank'),
    ]);
    expect(sagPlank.issues.filter((i) => i.code === 'long-unsupported-span')).toHaveLength(1);

    // Negative: 22" shelf (19" clear span <= 28")
    const stiffShelf = analyzeAssemblyHealth(parts, [
      makeInst('s1', 'support', [-10.25, 6, 0], Q_RZ_90),
      makeInst('s2', 'support', [10.25, 6, 0], Q_RZ_90),
      makeInst('shelf', 'short_shelf', [0, 12.375, 0]),
    ]);
    expect(stiffShelf.issues.filter((i) => i.code === 'long-unsupported-span')).toHaveLength(0);
  });

  it('A7b (cross-grain-cantilever): catches >2" cross-grain tread overhang, passes well-supported plank', () => {
    const parts = evalParts(`
      stock 1x12 4'
      crosscut 18" as tread
      stock 2x4 8'
      crosscut 12" as leg
    `);
    // Positive: 11.25"-wide tread supported only by 3.5"-wide legs centered at Z=0 -> 3.875" cross-grain overhang
    const bad = analyzeAssemblyHealth(parts, [
      makeInst('l1', 'leg', [-7, 6, 0], Q_RZ_90),
      makeInst('l2', 'leg', [7, 6, 0], Q_RZ_90),
      makeInst('tread', 'tread', [0, 12.375, 0], Q_ID, 'Wide Tread'),
    ]);
    const a7b = bad.issues.filter((i) => i.code === 'cross-grain-cantilever');
    expect(a7b).toHaveLength(1);
    expect(a7b[0].severity).toBe('warning');
    expect(a7b[0].highlight?.segment).toHaveLength(2);

    // Negative: 4 legs near front & back edges (Z = ±3.875 -> supports span Z in [-5.625, +5.625]) -> 0" overhang
    const good = analyzeAssemblyHealth(parts, [
      makeInst('l1', 'leg', [-7, 6, -3.875], Q_RZ_90),
      makeInst('l2', 'leg', [7, 6, -3.875], Q_RZ_90),
      makeInst('l3', 'leg', [-7, 6, 3.875], Q_RZ_90),
      makeInst('l4', 'leg', [7, 6, 3.875], Q_RZ_90),
      makeInst('tread', 'tread', [0, 12.375, 0]),
    ]);
    expect(good.issues.filter((i) => i.code === 'cross-grain-cantilever')).toHaveLength(0);
  });

  it('A7c (mid-span-beam-notch): catches flat rail notched 50% at mid-span, passes shallow side-face dado on edge', () => {
    const parts = evalParts(`
      stock 2x4 8'
      crosscut 36" as notched_rail
      select notched_rail
      dado 16.25" width 3.5" depth 0.75"
      stock 2x4 8'
      crosscut 36" as side_dado_rail
      select side_dado_rail
      dado 17.25" width 1.5" depth 0.5"
      stock 2x4 8'
      crosscut 20" as leg
    `);

    // Positive: flat 2x4 rail notched 0.75" deep (50% of 1.5" vertical depth) at mid-span of 33" span
    const bad = analyzeAssemblyHealth(parts, [
      makeInst('l1', 'leg', [-17.25, 10, 0], Q_RZ_90),
      makeInst('l2', 'leg', [17.25, 10, 0], Q_RZ_90),
      makeInst('rail', 'notched_rail', [0, 20.75, 0], Q_ID, 'Flat Notched Rail'),
    ]);
    const a7c = bad.issues.filter((i) => i.code === 'mid-span-beam-notch');
    expect(a7c).toHaveLength(1);
    expect(a7c[0].severity).toBe('warning');
    expect(a7c[0].highlight?.cavityFaces).toHaveLength(6);

    // Negative: on-edge 2x4 rail (3.5" tall) with 0.5" shallow side-face dado (vertical depth intact!)
    const good = analyzeAssemblyHealth(parts, [
      makeInst('l1', 'leg', [-17.25, 10, 0], Q_RZ_90),
      makeInst('l2', 'leg', [17.25, 10, 0], Q_RZ_90),
      makeInst('rail', 'side_dado_rail', [0, 21.75, 0], Q_RX_90, 'On-Edge Side-Dado Rail'),
    ]);
    expect(good.issues.filter((i) => i.code === 'mid-span-beam-notch')).toHaveLength(0);
  });
});

describe('analyzeAssemblyHealth — Tier B Rules', () => {
  it('B1a (end-grain-butt) & B1b (hard-to-fasten-butt): distinguishes info vs warning & suppresses bridged/dadoed joints', () => {
    const parts = evalParts(`
      stock 2x4 8'
      crosscut 16" as rail
      crosscut 16" as post
      crosscut 6" as cleat
      stock 1x4 8'
      crosscut 16" as thin_post
      stock 2x4 8'
      crosscut 16" as miter_a
      select miter_a
      trim right 0" miter 45
      stock 2x4 8'
      crosscut 16" as miter_b
      select miter_b
      trim left 0" miter -45
    `);

    // B1a ('info'): rail end grain meets 1.5"-thick flat face of post (depth 1.5" <= 3", width 3.5" >= 1.25")
    const b1aRep = analyzeAssemblyHealth(parts, [
      makeInst('post', 'post', [0, 8, 0], Q_RZ_90, 'Post'),
      makeInst('rail', 'rail', [8.75, 14, 0], Q_ID, 'Rail'),
    ]);
    const b1a = b1aRep.issues.filter((i) => i.code === 'end-grain-butt');
    expect(b1a).toHaveLength(1);
    expect(b1a[0].severity).toBe('info');
    expect(b1a[0].suggestion).toContain('Glue alone');
    expect(b1aRep.issues.filter((i) => i.code === 'hard-to-fasten-butt')).toHaveLength(0);

    // B1b ('warning') Case 1: rail butts into narrow 1.5" edge of 3.5"-deep post (depth along normal = 3.5" > 3.0")
    const qPostDeep = mulQuat(Q_RY_90, Q_RZ_90); // local Y(1.5)->Z, local Z(3.5)->X (depth 3.5" along X!)
    const b1bDeep = analyzeAssemblyHealth(parts, [
      makeInst('post', 'post', [0, 8, 0], qPostDeep, 'Deep Post'),
      makeInst('rail', 'rail', [1.75 + 8, 14, 0], Q_ID, 'Apron'),
    ]);
    const b1bHits = b1bDeep.issues.filter((i) => i.code === 'hard-to-fasten-butt');
    expect(b1bHits).toHaveLength(1);
    expect(b1bHits[0].severity).toBe('warning');

    // B1b ('warning') Case 2: rail butts into 0.75" narrow edge of 1x4 board (< 1.25" wide)
    const qThinEdge = mulQuat(Q_RY_90, Q_RZ_90);
    const b1bThin = analyzeAssemblyHealth(parts, [
      makeInst('thin', 'thin_post', [0, 8, 0], qThinEdge, '1x4 Edge'),
      makeInst('rail', 'rail', [1.75 + 8, 14, 0], Q_ID, 'Rail'),
    ]);
    expect(b1bThin.issues.filter((i) => i.code === 'hard-to-fasten-butt')).toHaveLength(1);

    // B1b ('warning') Case 3: flush 45° mitered butt joint with no backing cleat
    const miterPair = evalParts(`
      stock 2x4 8'
      crosscut 12" miter 45 as leg_a
      stock 2x4 8'
      crosscut 12" miter -45 as leg_b
    `);
    const partMA = miterPair.get('leg_a')!;
    const partMB = miterPair.get('leg_b')!;
    const faceMA = partMA.faces.find((f) => f.cutMeta?.miterDeg === 45)!;
    const faceMB = partMB.faces.find((f) => f.cutMeta?.miterDeg === -45)!;
    const instMA = makeInst('ma', 'leg_a', [0, 0.75, 0], Q_ID, 'Miter A');
    const alignedMB = mateFaces(
      makeInst('mb', 'leg_b', [0, 0.75, 0], Q_ID, 'Miter B'),
      faceMB,
      instMA,
      faceMA,
    );
    // Align faceMB centroid directly onto faceMA centroid so the two 45° miter faces sit 100% flush
    const [qx, qy, qz, qw] = alignedMB.quaternion;
    const cB = faceMB.centroid;
    const tx = 2 * (qy * cB.z - qz * cB.y);
    const ty = 2 * (qz * cB.x - qx * cB.z);
    const tz = 2 * (qx * cB.y - qy * cB.x);
    const worldCB = {
      x: cB.x + qw * tx + (qy * tz - qz * ty) + alignedMB.position[0],
      y: cB.y + qw * ty + (qz * tx - qx * tz) + alignedMB.position[1],
      z: cB.z + qw * tz + (qx * ty - qy * tx) + alignedMB.position[2],
    };
    const worldCA = {
      x: faceMA.centroid.x + instMA.position[0],
      y: faceMA.centroid.y + instMA.position[1],
      z: faceMA.centroid.z + instMA.position[2],
    };
    const instMB: PartInstance = {
      ...alignedMB,
      position: [
        alignedMB.position[0] + (worldCA.x - worldCB.x),
        alignedMB.position[1] + (worldCA.y - worldCB.y),
        alignedMB.position[2] + (worldCA.z - worldCB.z),
      ],
    };
    const b1bMiter = analyzeAssemblyHealth(miterPair, [instMA, instMB]);
    expect(b1bMiter.issues.filter((i) => i.code === 'hard-to-fasten-butt')).toHaveLength(1);

    // Negative: bridged by a cleat touching both post and rail within 4" -> suppressed!
    const bridged = analyzeAssemblyHealth(parts, [
      makeInst('post', 'post', [0, 8, 0], Q_RZ_90, 'Post'),
      makeInst('rail', 'rail', [8.75, 14, 0], Q_ID, 'Rail'),
      makeInst('cleat', 'cleat', [3.75, 12.5, 0], Q_ID, 'Cleat'),
    ]);
    expect(bridged.issues.filter((i) => i.code === 'end-grain-butt' && i.instanceIds.includes('rail'))).toHaveLength(0);
  });

  it('B2 (shear-only-load): emits info tip for side-bolted elevated rail, passes cleat-supported rail', () => {
    const parts = evalParts(`
      stock 2x4 8'
      crosscut 24" as leg
      crosscut 20" as rail
      crosscut 4" as cleat
    `);

    // Positive: rail attached only to the side of legs at y=16" (no direct underside bearing)
    const shearRep = analyzeAssemblyHealth(parts, [
      makeInst('l1', 'leg', [-10.75, 12, 0], Q_RZ_90),
      makeInst('l2', 'leg', [10.75, 12, 0], Q_RZ_90),
      makeInst('rail', 'rail', [0, 16, 0], Q_ID, 'Floating-Load Rail'),
    ]);
    const b2 = shearRep.issues.filter((i) => i.code === 'shear-only-load');
    expect(b2).toHaveLength(1);
    expect(b2[0].severity).toBe('info');
    expect(b2[0].message).toContain('shear');

    // Negative: rail resting directly on top of the two legs -> direct wood-on-wood bearing!
    const bearingRep = analyzeAssemblyHealth(parts, [
      makeInst('l1', 'leg', [-9.25, 12, 0], Q_RZ_90),
      makeInst('l2', 'leg', [9.25, 12, 0], Q_RZ_90),
      makeInst('rail', 'rail', [0, 24.75, 0], Q_ID, 'Bearing Beam'),
    ]);
    expect(bearingRep.issues.filter((i) => i.code === 'shear-only-load')).toHaveLength(0);
  });

  it('B3a & B3b (racking-risk): catches slender unbraced legs and open 4-bar frames, passes braced frames', () => {
    const parts = evalParts(`
      stock 2x4 8'
      crosscut 30" as leg
      crosscut 24" as rail
      stock 1x10 8'
      crosscut 30" as side
      crosscut 24" as shelf
      stock 1/4"x25.5" 4'
      crosscut 30" as back
    `);

    // Positive B3a: slender 30" legs (1.5" wide in XY -> H/w = 18 > 10) with only top rail, zero lower stretcher
    const slenderRep = analyzeAssemblyHealth(parts, [
      makeInst('l1', 'leg', [-12.75, 15, 0], Q_RZ_90),
      makeInst('l2', 'leg', [12.75, 15, 0], Q_RZ_90),
      makeInst('top', 'rail', [0, 28.25, 0], Q_RX_90),
    ]);
    const b3a = slenderRep.issues.filter((i) => i.code === 'racking-risk');
    expect(b3a.length).toBeGreaterThanOrEqual(1);
    expect(b3a[0].severity).toBe('warning');

    // Positive B3b: open thin-wall 3/4" cabinet box with no back panel -> racking warning!
    const openBoxRep = analyzeAssemblyHealth(parts, [
      makeInst('s1', 'side', [-12.375, 15, 0], Q_RZ_90),
      makeInst('s2', 'side', [12.375, 15, 0], Q_RZ_90),
      makeInst('top', 'shelf', [0, 29.625, 0]),
      makeInst('bot', 'shelf', [0, 0.375, 0]),
    ]);
    expect(openBoxRep.issues.filter((i) => i.code === 'racking-risk').length).toBeGreaterThanOrEqual(1);

    // Negative: adding a 1/4" plywood back panel eliminates the racking risk!
    const qBack = mulQuat(Q_RZ_90, Q_RX_90); // local X(30)->Y, Y(0.25)->Z, Z(25.5)->X
    const bracedBoxRep = analyzeAssemblyHealth(parts, [
      makeInst('s1', 'side', [-12.375, 15, 0], Q_RZ_90),
      makeInst('s2', 'side', [12.375, 15, 0], Q_RZ_90),
      makeInst('top', 'shelf', [0, 29.625, 0]),
      makeInst('bot', 'shelf', [0, 0.375, 0]),
      makeInst('back', 'back', [0, 15, -4.75], qBack),
    ]);
    expect(bracedBoxRep.issues.filter((i) => i.code === 'racking-risk')).toHaveLength(0);
  });

  it('B4a (shallow-diagonal-brace) & B4b (single-brace-hinge-tip): warns on <42° brace, emits hinge tip on single 50° brace', () => {
    const parts = evalParts(`
      stock 2x4 12'
      crosscut 36" as rail
      crosscut 30" as stile
      crosscut 36" as brace
      crosscut 26" as steep_brace
    `);
    const qShallow = mulQuat(quatAxisAngle(0, 0, 1, 30), Q_RX_90); // 30° from horizontal (< 42°)
    const qGood = mulQuat(quatAxisAngle(0, 0, 1, 50), Q_RX_90); // 50° from horizontal (ideal!)
    const qSteep = mulQuat(quatAxisAngle(0, 0, 1, 73), Q_RX_90); // 73° from horizontal (> 72°)

    // Frame: stiles at X = ±14, Z in [-0.75, +0.75]; rails at Y = 1.75 & 28.25, Z in [-0.75, +0.75]
    // Brace sits flush against front face (Z in [+0.75, +2.25] -> center Z = +1.5), spanning across stiles/rails!
    const frameBase = [
      makeInst('sL', 'stile', [-14, 15, 0], Q_RZ_90),
      makeInst('sR', 'stile', [14, 15, 0], Q_RZ_90),
      makeInst('rT', 'rail', [0, 28.25, 0], Q_RX_90),
      makeInst('rB', 'rail', [0, 1.75, 0], Q_RX_90),
    ];

    // Positive B4a: 30° shallow diagonal brace touching both stiles
    const shallowRep = analyzeAssemblyHealth(parts, [
      ...frameBase,
      makeInst('br', 'brace', [0, 15, 1.5], qShallow, 'Shallow Brace'),
    ]);
    const b4a = shallowRep.issues.filter((i) => i.code === 'shallow-diagonal-brace');
    expect(b4a).toHaveLength(1);
    expect(b4a[0].severity).toBe('warning');

    // Positive B4a: 73° overly steep brace touching top & bottom rails (stays above Y=0)
    const steepRep = analyzeAssemblyHealth(parts, [
      ...frameBase,
      makeInst('br', 'steep_brace', [0, 15, 1.5], qSteep, 'Steep Brace'),
    ]);
    expect(steepRep.issues.filter((i) => i.code === 'shallow-diagonal-brace')).toHaveLength(1);

    // Good 50° single brace: 0 B4a warning, 1 B4b info tip!
    const goodRep = analyzeAssemblyHealth(parts, [
      ...frameBase,
      makeInst('br', 'brace', [0, 15, 1.5], qGood, 'Good Brace'),
    ]);
    expect(goodRep.issues.filter((i) => i.code === 'shallow-diagonal-brace')).toHaveLength(0);
    const b4b = goodRep.issues.filter((i) => i.code === 'single-brace-hinge-tip');
    expect(b4b).toHaveLength(1);
    expect(b4b[0].severity).toBe('info');
    expect(b4b[0].suggestion).toContain('compression');
  });

  it('B5 (cross-grain-movement): emits conditional info tip on >=8" perpendicular solid-wood contact, skips narrow or thin ply', () => {
    const parts = evalParts(`
      stock 1x12 8'
      crosscut 24" as wide_board
      stock 2x4 8'
      crosscut 12" as batten
      stock 1x6 8'
      crosscut 24" as narrow_board
      stock 1/4"x12" 4'
      crosscut 24" as thin_ply
    `);

    // Positive: 11.25"-wide solid board (grain +X) contacting perpendicular batten (grain +Z) across 11.25" >= 8"
    const rep = analyzeAssemblyHealth(parts, [
      makeInst('top', 'wide_board', [0, 1.875, 0], Q_ID, 'Solid Top'),
      makeInst('bat', 'batten', [0, 0.75, 0], Q_RY_90, 'Cross Batten'),
    ]);
    const b5 = rep.issues.filter((i) => i.code === 'cross-grain-movement');
    expect(b5).toHaveLength(1);
    expect(b5[0].severity).toBe('info');
    expect(b5[0].message).toContain('if both parts are solid wood');

    // Negative 1: 5.5"-wide board (< 8") -> no B5
    const narrowRep = analyzeAssemblyHealth(parts, [
      makeInst('top', 'narrow_board', [0, 1.875, 0]),
      makeInst('bat', 'batten', [0, 0.75, 0], Q_RY_90),
    ]);
    expect(narrowRep.issues.filter((i) => i.code === 'cross-grain-movement')).toHaveLength(0);

    // Negative 2: 1/4" thin plywood (not nominal and thickness < 5/8") -> no B5
    const plyRep = analyzeAssemblyHealth(parts, [
      makeInst('top', 'thin_ply', [0, 1.625, 0]),
      makeInst('bat', 'batten', [0, 0.75, 0], Q_RY_90),
    ]);
    expect(plyRep.issues.filter((i) => i.code === 'cross-grain-movement')).toHaveLength(0);
  });

  it('skips B5 (Cross-Grain Wood Movement) and A7b (Cross-Grain Cantilever) for 3/4" plywood panels', () => {
    const plyParts = evalParts(`
      stock plywood 3/4"
      rip 18" as _strip, _
      select _strip
      crosscut 24" as ply_top

      stock 2x4 8'
      crosscut 18" as batten

      stock 2x4 8'
      crosscut 24" as narrow_support
    `);

    // B5 skipped even though 3/4" plywood is >= 5/8" thick and contacts perpendicular 2x4 across 18" >= 8"
    const b5Report = analyzeAssemblyHealth(plyParts, [
      makeInst('ply', 'ply_top', [0, 1.875, 0], Q_ID, 'Plywood Top'),
      makeInst('bat', 'batten', [0, 0.75, 0], Q_RY_90, 'Cross Batten'),
    ]);
    expect(b5Report.issues.filter((i) => i.code === 'cross-grain-movement')).toHaveLength(0);

    // A7b skipped even though 18"-wide plywood overhangs 7.25" on each side past a 3.5"-wide center support
    const a7bReport = analyzeAssemblyHealth(plyParts, [
      makeInst('ply', 'ply_top', [0, 1.875, 0], Q_ID, 'Plywood Top'),
      makeInst('sup', 'narrow_support', [0, 0.75, 0], Q_ID, 'Center Support'),
    ]);
    expect(a7bReport.issues.filter((i) => i.code === 'cross-grain-cantilever')).toHaveLength(0);
  });
});

describe('analyzeAssemblyHealth — 7 Upgraded Gallery Projects Zero-Warning Gate', () => {
  it('covers all 7 gallery projects', () => {
    expect(GALLERY_PROJECTS).toHaveLength(7);
  });

  it.each(GALLERY_PROJECTS)(
    'Gallery "$id" ($title) reports 0 errors and 0 warnings',
    (entry) => {
      const proj = entry.project;
      const vars = proj.drawing ? extractDrawingVariables(proj.drawing) : [];
      const extVars = new Map(vars.map((v) => [v.name, { value: v.value, unit: v.unit }]));
      const ev = evaluateCutScript(proj.cutScript, {
        kerf: proj.settings.kerf,
        externalVars: extVars,
      });

      const report = analyzeAssemblyHealth(ev.parts, proj.assembly.instances);

      const errsAndWarns = report.issues.filter(
        (i) => i.severity === 'error' || i.severity === 'warning',
      );
      expect(report.errorCount).toBe(0);
      expect(report.warningCount).toBe(0);
      expect(errsAndWarns).toEqual([]);
      expect(report.errorCount + report.warningCount + report.infoCount).toBe(
        report.issues.length,
      );
    },
  );
});
