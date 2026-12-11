import { describe, expect, it } from 'vitest';
import { replayAssemblyConstraints } from '../assembly/constraints';
import { optimizeCutList } from '../cutlist/optimizer';
import {
  analyzeExportTarget,
  extractPlanarRegions,
  hitTestDrawingExportTarget,
} from '../drawing/exportToCutDsl';
import {
  applyConstraintLabelOffset,
  computeDrawingBounds,
  extractDrawingVariables,
  getConstraintAnchor,
  getRegionEdgeKey,
} from '../drawing/geometry';
import { evaluateDrawingSolveStatus, solveDrawing } from '../drawing/solver';
import { evaluateCutScript } from '../dsl/evaluator';
import type { ExternalVariable } from '../dsl/expr';
import { computeBoundingBox } from '../geometry/halfSpace';
import {
  computeAssemblyInterferences,
  transformPartToWorld,
} from '../geometry/interference';
import { validateProjectFile } from '../storage/fileSystem';
import type { ConvexPart, DrawingDocument, PartInstance } from '../types';
import { GALLERY_PROJECTS, type GalleryProjectEntry } from './gallery';

function buildExternalVars(
  drawing?: DrawingDocument,
): Map<string, ExternalVariable> {
  if (!drawing) return new Map();
  const vars = extractDrawingVariables(drawing);
  return new Map(vars.map((v) => [v.name, { value: v.value, unit: v.unit }]));
}

function computeAssemblyBounds(
  parts: Map<string, ConvexPart>,
  instances: readonly PartInstance[],
): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const inst of instances) {
    const part = parts.get(inst.partId);
    if (!part) continue;
    const worldPart = transformPartToWorld(part, inst);
    const bbox = computeBoundingBox(worldPart.faces);
    if (bbox.min.x < minX) minX = bbox.min.x;
    if (bbox.max.x > maxX) maxX = bbox.max.x;
    if (bbox.min.y < minY) minY = bbox.min.y;
    if (bbox.max.y > maxY) maxY = bbox.max.y;
    if (bbox.min.z < minZ) minZ = bbox.min.z;
    if (bbox.max.z > maxZ) maxZ = bbox.max.z;
  }

  return { minX, maxX, minY, maxY, minZ, maxZ };
}

function getEntry(id: string): GalleryProjectEntry {
  const found = GALLERY_PROJECTS.find((entry) => entry.id === id);
  expect(found).toBeDefined();
  return found!;
}

describe('Project Gallery (GALLERY_PROJECTS)', () => {
  it('contains all 7 required gallery projects with unique IDs and valid metadata', () => {
    expect(GALLERY_PROJECTS.map((p) => p.id)).toEqual([
      'sawhorse',
      'shop-table',
      'z-brace-gate',
      'step-stool',
      'dado-bookshelf',
      'half-lap-frame',
      'bridle-joint-frame',
    ]);

    for (const entry of GALLERY_PROJECTS) {
      expect(entry.title.trim().length).toBeGreaterThan(0);
      expect(entry.subtitle.trim().length).toBeGreaterThan(0);
      expect(entry.description.trim().length).toBeGreaterThan(0);
      expect(entry.tags.length).toBeGreaterThanOrEqual(3);
      expect(['drawing', 'cut-editor', 'assembly']).toContain(entry.initialMode);
    }
  });

  describe.each(GALLERY_PROJECTS)('Gallery entry "$id" ($title)', (entry) => {
    it('1. passes validateProjectFile (valid schemaVersion 1 .knifeline.json)', () => {
      const validated = validateProjectFile(entry.project);
      expect(validated.schemaVersion).toBe(1);
      expect(validated.name).toBe(entry.project.name);
      expect(validated.assembly.instances.length).toBeGreaterThan(0);
    });

    it('2. solves its 2D Drawing cleanly with zero conflicts and residual < 1e-3', () => {
      expect(entry.project.drawing).toBeDefined();

      // Already converged at initial coordinates on load
      const initialStatus = evaluateDrawingSolveStatus(entry.project.drawing!);
      expect(initialStatus.status).toBe('solved');
      expect(initialStatus.conflictedIds).toEqual([]);
      expect(initialStatus.maxResidual).toBeLessThan(1e-3);

      // Re-solving converges cleanly with zero conflicts
      const solved = solveDrawing(entry.project.drawing!);
      expect(solved.status).toBe('solved');
      expect(solved.conflictedIds).toEqual([]);
      expect(solved.maxResidual).toBeLessThan(1e-3);

      // Every constraint label stays cleanly near the drawing geometry bounds
      const bounds = computeDrawingBounds(solved.doc);
      expect(bounds).not.toBeNull();
      const pad = 12;
      for (const c of solved.doc.constraints) {
        const anchor = getConstraintAnchor(solved.doc, c);
        if (!anchor) continue;
        const pos = applyConstraintLabelOffset(anchor, c.labelOffset);
        expect(pos.x, `label x out of bounds for ${c.id}`).toBeGreaterThanOrEqual(
          bounds!.minX - pad,
        );
        expect(pos.x, `label x out of bounds for ${c.id}`).toBeLessThanOrEqual(
          bounds!.maxX + pad,
        );
        expect(pos.y, `label y out of bounds for ${c.id}`).toBeGreaterThanOrEqual(
          bounds!.minY - pad,
        );
        expect(pos.y, `label y out of bounds for ${c.id}`).toBeLessThanOrEqual(
          bounds!.maxY + pad,
        );
      }
    });

    it('3. evaluates Cut DSL with 0 diagnostics and produces every assembly part', () => {
      const solvedDoc = entry.project.drawing
        ? solveDrawing(entry.project.drawing).doc
        : undefined;
      const externalVars = buildExternalVars(solvedDoc);

      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars },
      );

      expect(evaluation.diagnostics).toEqual([]);
      expect(evaluation.parts.size).toBeGreaterThan(0);

      for (const inst of entry.project.assembly.instances) {
        const part = evaluation.parts.get(inst.partId);
        expect(part, `missing part "${inst.partId}" for instance "${inst.id}"`).toBeDefined();
      }
    });

    it('4. rests cleanly on the workshop floor (|minY| < 0.05")', () => {
      const solvedDoc = entry.project.drawing
        ? solveDrawing(entry.project.drawing).doc
        : undefined;
      const externalVars = buildExternalVars(solvedDoc);
      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars },
      );

      const bounds = computeAssemblyBounds(
        evaluation.parts,
        entry.project.assembly.instances,
      );
      expect(Number.isFinite(bounds.minY)).toBe(true);
      expect(Math.abs(bounds.minY)).toBeLessThan(0.05);
    });

    it('5. has 0 pairwise 3D convex interferences in Assembly', () => {
      const solvedDoc = entry.project.drawing
        ? solveDrawing(entry.project.drawing).doc
        : undefined;
      const externalVars = buildExternalVars(solvedDoc);
      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars },
      );

      const interferences = computeAssemblyInterferences(
        evaluation.parts,
        entry.project.assembly.instances,
      );
      expect(interferences).toEqual([]);
    });

    it('6. optimizes Cut List cleanly with boards.length > 0', () => {
      const solvedDoc = entry.project.drawing
        ? solveDrawing(entry.project.drawing).doc
        : undefined;
      const externalVars = buildExternalVars(solvedDoc);
      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars },
      );

      const cutList = optimizeCutList(
        evaluation.parts,
        entry.project.assembly.instances,
        entry.project.settings.kerf,
      );
      expect(cutList.boards.length).toBeGreaterThan(0);
      expect(cutList.bom.length).toBeGreaterThan(0);
      expect(cutList.schedule.length).toBeGreaterThan(0);
      expect(cutList.warnings).toEqual([]);
    });

    it('7. replays permanent assembly.constraints cleanly with converged=true, all ok, and 0 interferences', () => {
      const constraints = entry.project.assembly.constraints ?? [];
      if (constraints.length === 0) return;

      const solvedDoc = entry.project.drawing
        ? solveDrawing(entry.project.drawing).doc
        : undefined;
      const externalVars = buildExternalVars(solvedDoc);
      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars },
      );

      const replayed = replayAssemblyConstraints(
        entry.project.assembly.instances,
        evaluation.parts,
        constraints,
      );
      expect(replayed.converged).toBe(true);
      for (const c of constraints) {
        expect(
          replayed.results[c.id]?.status,
          `constraint "${c.id}" failed: ${replayed.results[c.id]?.message ?? ''}`,
        ).toBe('ok');
      }
      const interferences = computeAssemblyInterferences(
        evaluation.parts,
        replayed.instances,
      );
      expect(interferences).toEqual([]);
      const bounds = computeAssemblyBounds(evaluation.parts, replayed.instances);
      expect(Math.abs(bounds.minY)).toBeLessThan(0.05);
    });
  });

  describe('Project-specific feature verification', () => {
    it('sawhorse is 30" tall with unified 15° parallel-bevel legs, 4 symmetric gussets, 2D side-elevation Drawing, permanent constraints, and 3 boards', () => {
      const entry = getEntry('sawhorse');
      expect(entry.initialMode).toBe('assembly');
      expect(entry.subtitle).toBe('30" 2x4 I-beam shop sawhorse · 3 boards');
      expect(entry.tags).toEqual(['Bevel Cuts', 'Miters', 'Drawing', '3D Assembly']);
      expect(entry.project.drawing).toBeDefined();
      expect((entry.project.assembly.constraints ?? []).length).toBeGreaterThanOrEqual(6);

      const solved = solveDrawing(entry.project.drawing!);
      const vars = extractDrawingVariables(solved.doc);
      const byName = new Map(vars.map((v) => [v.name, v]));
      expect(byName.get('sawhorse_h')?.value).toBeCloseTo(30, 4);
      expect(byName.get('splay_deg')?.value).toBeCloseTo(15, 4);
      expect(byName.get('gusset_span')?.driven).toBe(true);
      expect(byName.get('gusset_span')?.value).toBeCloseTo(9.285, 2);

      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved.doc) },
      );
      expect(evaluation.diagnostics).toEqual([]);
      expect(Array.from(evaluation.parts.keys()).sort()).toEqual([
        'crossmember',
        'gusset',
        'leg',
      ]);
      expect(evaluation.parts.get('crossmember')?.dimensions.length).toBeCloseTo(32, 4);
      expect(evaluation.parts.get('leg')?.dimensions.length).toBeCloseTo(29.9073, 3);
      expect(evaluation.parts.get('gusset')?.dimensions.length).toBeCloseTo(9.285, 3);

      // 3 crossmembers + 4 unified legs + 4 symmetric gussets = 11 instances
      expect(entry.project.assembly.instances).toHaveLength(11);
      const counts = new Map<string, number>();
      for (const inst of entry.project.assembly.instances) {
        counts.set(inst.partId, (counts.get(inst.partId) ?? 0) + 1);
      }
      expect(counts.get('crossmember')).toBe(3);
      expect(counts.get('leg')).toBe(4);
      expect(counts.get('gusset')).toBe(4);

      // Overall 30" height resting flat on Y = 0, and every leg seats dead-flat under top flange (Y = 28.5")
      const bounds = computeAssemblyBounds(
        evaluation.parts,
        entry.project.assembly.instances,
      );
      expect(bounds.minY).toBeCloseTo(0, 4);
      expect(bounds.maxY).toBeCloseTo(30, 4);
      const legPart = evaluation.parts.get('leg')!;
      for (const inst of entry.project.assembly.instances.filter((i) => i.partId === 'leg')) {
        const legBox = computeBoundingBox(transformPartToWorld(legPart, inst).faces);
        expect(legBox.min.y).toBeCloseTo(0, 4);
        expect(legBox.max.y).toBeCloseTo(28.5, 4);
      }

      // Cut list packs cleanly onto 3 × 8'-0" 2x4 boards
      const cutList = optimizeCutList(
        evaluation.parts,
        entry.project.assembly.instances,
        entry.project.settings.kerf,
      );
      expect(cutList.boards).toHaveLength(3);
      expect(cutList.bom).toEqual([
        {
          stockLabel: '2x4',
          boardLength: 96,
          boardLengthLabel: "8'-0\"",
          quantity: 3,
        },
      ]);
    });

    it('shop-table uses laminated jack-stud 2x4 legs, doubled top, lower shelf, permanent constraints, and resizes cleanly from 48" to 60"', () => {
      const entry = getEntry('shop-table');
      expect(entry.initialMode).toBe('drawing');
      expect(entry.tags).toEqual(['Drawing', 'Named Variables', 'Arithmetic', 'Assembly']);
      expect(entry.project.drawing).toBeDefined();
      expect((entry.project.assembly.constraints ?? []).length).toBeGreaterThanOrEqual(8);

      const solved = solveDrawing(entry.project.drawing!);
      const vars = extractDrawingVariables(solved.doc);
      const byName = new Map(vars.map((v) => [v.name, v]));

      expect(byName.get('table_w')?.value).toBeCloseTo(48, 4);
      expect(byName.get('table_d')?.value).toBeCloseTo(24, 4);
      expect(byName.get('table_h')?.value).toBeCloseTo(34, 4);
      expect(byName.get('top_t')?.value).toBeCloseTo(1.5, 4);
      expect(byName.get('overhang')?.value).toBeCloseTo(2, 4);
      expect(byName.get('rail_h')?.value).toBeCloseTo(3.5, 4);
      expect(byName.get('board_t')?.value).toBeCloseTo(1.5, 4);
      expect(byName.get('shelf_h')?.value).toBeCloseTo(6, 4);

      // Cut DSL uses named variables in arithmetic expressions
      expect(entry.project.cutScript).toContain('leg_len = table_h - top_t');
      expect(entry.project.cutScript).toContain('leg_mid_len = leg_len - 2 * rail_h - shelf_h');
      expect(entry.project.cutScript).toContain('base_w = table_w - 2 * overhang');
      expect(entry.project.cutScript).toContain('base_d = table_d - 2 * overhang');
      expect(entry.project.cutScript).toContain('short_len = base_d - 2 * board_t');
      expect(entry.project.cutScript).toContain('shelf_len = base_w - 2 * rail_h');

      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved.doc) },
      );

      expect(evaluation.parts.get('leg_core')?.dimensions.length).toBeCloseTo(32.5, 4);
      expect(evaluation.parts.get('leg_mid')?.dimensions.length).toBeCloseTo(19.5, 4);
      expect(evaluation.parts.get('leg_foot')?.dimensions.length).toBeCloseTo(6, 4);
      expect(evaluation.parts.get('long_rail')?.dimensions.length).toBeCloseTo(44, 4);
      expect(evaluation.parts.get('short_rail')?.dimensions.length).toBeCloseTo(17, 4);
      expect(evaluation.parts.get('tabletop')?.dimensions.length).toBeCloseTo(48, 4);
      expect(evaluation.parts.get('tabletop')?.dimensions.width).toBeCloseTo(24, 4);
      expect(evaluation.parts.get('tabletop')?.dimensions.thickness).toBeCloseTo(1.5, 4);
      expect(evaluation.parts.get('lower_shelf')?.dimensions.length).toBeCloseTo(37, 4);
      expect(evaluation.parts.get('lower_shelf')?.dimensions.width).toBeCloseTo(17, 4);
      expect(evaluation.parts.get('lower_shelf')?.dimensions.thickness).toBeCloseTo(0.75, 4);

      // Exact 48" × 24" × 34" overall assembly envelope
      const bounds = computeAssemblyBounds(
        evaluation.parts,
        entry.project.assembly.instances,
      );
      expect(bounds.maxX - bounds.minX).toBeCloseTo(48, 4);
      expect(bounds.maxZ - bounds.minZ).toBeCloseTo(24, 4);
      expect(bounds.maxY - bounds.minY).toBeCloseTo(34, 4);
      expect(bounds.minY).toBeCloseTo(0, 6);

      // Verify exact jack-stud load-path contacts
      const instById = new Map(
        entry.project.assembly.instances.map((i) => [i.id, i]),
      );
      const footFL = computeBoundingBox(
        transformPartToWorld(evaluation.parts.get('leg_foot')!, instById.get('st-foot-fl')!).faces,
      );
      const lrailLF = computeBoundingBox(
        transformPartToWorld(evaluation.parts.get('long_rail')!, instById.get('st-lrail-lf')!).faces,
      );
      const midFL = computeBoundingBox(
        transformPartToWorld(evaluation.parts.get('leg_mid')!, instById.get('st-mid-fl')!).faces,
      );
      const lrailUF = computeBoundingBox(
        transformPartToWorld(evaluation.parts.get('long_rail')!, instById.get('st-lrail-uf')!).faces,
      );
      const tabletopBox = computeBoundingBox(
        transformPartToWorld(evaluation.parts.get('tabletop')!, instById.get('st-tabletop')!).faces,
      );
      const shelfBox = computeBoundingBox(
        transformPartToWorld(evaluation.parts.get('lower_shelf')!, instById.get('st-lower-shelf')!).faces,
      );

      expect(footFL.min.y).toBeCloseTo(0, 6);
      expect(footFL.max.y).toBeCloseTo(lrailLF.min.y, 6);
      expect(lrailLF.max.y).toBeCloseTo(midFL.min.y, 6);
      expect(midFL.max.y).toBeCloseTo(lrailUF.min.y, 6);
      expect(lrailUF.max.y).toBeCloseTo(tabletopBox.min.y, 6);
      expect(shelfBox.min.y).toBeCloseTo(lrailLF.max.y, 6);

      // Live parametric update: widen table_w from 48" to 60" & replay permanent constraints
      const widerDoc: DrawingDocument = {
        ...solved.doc,
        constraints: solved.doc.constraints.map((c) =>
          c.name === 'table_w' ? { ...c, value: 60 } : c,
        ),
      };
      const solved60 = solveDrawing(widerDoc);
      expect(solved60.status).toBe('solved');
      expect(solved60.conflictedIds).toEqual([]);
      const eval60 = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved60.doc) },
      );
      expect(eval60.diagnostics).toEqual([]);
      expect(eval60.parts.get('long_rail')?.dimensions.length).toBeCloseTo(56, 3);
      expect(eval60.parts.get('lower_shelf')?.dimensions.length).toBeCloseTo(49, 3);
      expect(eval60.parts.get('tabletop')?.dimensions.length).toBeCloseTo(60, 3);

      const replayed60 = replayAssemblyConstraints(
        entry.project.assembly.instances,
        eval60.parts,
        entry.project.assembly.constraints ?? [],
      );
      expect(replayed60.converged).toBe(true);
      for (const c of entry.project.assembly.constraints ?? []) {
        expect(replayed60.results[c.id]?.status).toBe('ok');
      }
      expect(computeAssemblyInterferences(eval60.parts, replayed60.instances)).toEqual([]);
      const bounds60 = computeAssemblyBounds(eval60.parts, replayed60.instances);
      expect(bounds60.maxX - bounds60.minX).toBeCloseTo(60, 3);
    });

    it('z-brace-gate builds a 36" × 42" half-lap gate with 6 1x6 pickets, miter-saw-safe A1 < 45°, permanent constraints, and live-updates cleanly', () => {
      const entry = getEntry('z-brace-gate');
      expect(entry.initialMode).toBe('drawing');
      expect(entry.tags).toEqual(['Drawing', 'Half-Lap', 'L1/A1 Export', 'Assembly']);
      expect(entry.project.drawing).toBeDefined();
      expect((entry.project.assembly.constraints ?? []).length).toBeGreaterThanOrEqual(5);

      const solved = solveDrawing(entry.project.drawing!);
      const vars = extractDrawingVariables(solved.doc);
      const byName = new Map(vars.map((v) => [v.name, v]));

      const expectedL1 = Math.sqrt(29 * 29 + 35 * 35 - 3.5 * 3.5);
      const expectedA1 =
        90 - ((Math.atan2(35, 29) + Math.asin(3.5 / Math.hypot(29, 35))) * 180) / Math.PI;

      expect(byName.get('opening_w')?.value).toBeCloseTo(29, 4);
      expect(byName.get('opening_h')?.value).toBeCloseTo(35, 4);
      expect(byName.get('frame_w')?.value).toBeCloseTo(3.5, 4);
      expect(byName.get('L1')?.driven).toBe(true);
      expect(byName.get('L1')?.unit).toBe('length');
      expect(byName.get('L1')?.value).toBeCloseTo(expectedL1, 3);

      expect(byName.get('A1')?.driven).toBe(true);
      expect(byName.get('A1')?.unit).toBe('angle');
      expect(byName.get('A1')?.value).toBeCloseTo(expectedA1, 2);
      expect(byName.get('A1')!.value).toBeLessThan(45);

      // Verify perpendicular construction line, point-on-line, distance = 3.5, and compression hinge label
      expect(solved.doc.lines.some((l) => l.construction)).toBe(true);
      expect(solved.doc.constraints.some((c) => c.kind === 'point-on-line')).toBe(true);
      expect(solved.doc.constraints.some((c) => c.kind === 'perpendicular')).toBe(true);
      expect(
        solved.doc.constraints.some((c) => c.kind === 'distance' && c.value === 3.5),
      ).toBe(true);
      expect(
        solved.doc.texts.some((t) => t.text.includes('HINGES LEFT — BRACE IN COMPRESSION')),
      ).toBe(true);

      // Verify Cut DSL links L1 & A1 to brace, half-lap dados on rails & stiles, and 1x6 pickets
      expect(entry.project.cutScript).toContain('dado 0" width frame_w depth 3/4"');
      expect(entry.project.cutScript).toContain('trim left 0" miter A1');
      expect(entry.project.cutScript).toContain('crosscut L1 miter A1 as brace');
      expect(entry.project.cutScript).toContain('crosscut gate_h as picket');

      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved.doc) },
      );
      expect(evaluation.parts.get('rail')?.dimensions.length).toBeCloseTo(36, 4);
      expect(evaluation.parts.get('stile')?.dimensions.length).toBeCloseTo(42, 4);
      expect(evaluation.parts.get('picket')?.stockProfile.label).toBe('1x6');
      expect(evaluation.parts.get('picket')?.dimensions.length).toBeCloseTo(42, 4);
      const brace = evaluation.parts.get('brace')!;
      expect(brace.dimensions.length).toBeCloseTo(expectedL1, 3);
      expect(brace.dimensions.width).toBeCloseTo(3.5, 4);

      // Verify explicit hinge/latch labels and 6 vertical front pickets
      const labels = entry.project.assembly.instances.map((i) => i.label);
      expect(labels).toContain('stile (left — hinge side)');
      expect(labels).toContain('stile (right — latch side)');
      const pickets = entry.project.assembly.instances.filter((i) => i.partId === 'picket');
      expect(pickets).toHaveLength(6);

      // Overall envelope: 36" W × 42" H × 2.25" D resting on Y = 0
      const bounds = computeAssemblyBounds(
        evaluation.parts,
        entry.project.assembly.instances,
      );
      expect(bounds.minY).toBeCloseTo(0, 5);
      expect(bounds.maxY).toBeCloseTo(42, 4);
      expect(bounds.maxX - bounds.minX).toBeCloseTo(36, 4);
      expect(bounds.minZ).toBeCloseTo(-0.75, 4);
      expect(bounds.maxZ).toBeCloseTo(1.5, 4);

      // Verify exact corner fit of diagonal brace inside the 29" × 35" opening (Y in [3.5, 38.5])
      const braceInst = entry.project.assembly.instances.find((i) => i.partId === 'brace')!;
      const braceWorld = computeBoundingBox(transformPartToWorld(brace, braceInst).faces);
      expect(braceWorld.min.x).toBeCloseTo(-14.5, 4);
      expect(braceWorld.max.x).toBeCloseTo(14.5, 4);
      expect(braceWorld.min.y).toBeCloseTo(3.5, 4);
      expect(braceWorld.max.y).toBeCloseTo(38.5, 4);

      // Parametric live-update test: widen opening_w from 29" to 36"
      const widenedDoc: DrawingDocument = {
        ...solved.doc,
        constraints: solved.doc.constraints.map((c) =>
          c.name === 'opening_w' ? { ...c, value: 36 } : c,
        ),
      };
      const solved36 = solveDrawing(widenedDoc);
      expect(solved36.status).toBe('solved');
      const expectedL36 = Math.sqrt(36 * 36 + 35 * 35 - 3.5 * 3.5);
      const eval36 = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved36.doc) },
      );
      expect(eval36.diagnostics).toEqual([]);
      expect(eval36.parts.get('rail')?.dimensions.length).toBeCloseTo(43, 3);
      expect(eval36.parts.get('brace')?.dimensions.length).toBeCloseTo(expectedL36, 2);

      // Permanent constraints replay cleanly on widened gate
      const replayed36 = replayAssemblyConstraints(
        entry.project.assembly.instances,
        eval36.parts,
        entry.project.assembly.constraints ?? [],
      );
      expect(replayed36.converged).toBe(true);
      for (const c of entry.project.assembly.constraints ?? []) {
        expect(replayed36.results[c.id]?.status).toBe('ok');
      }
    });

    it('step-stool includes midpoint, collinear, and coincident constraints, plus rip and negative-offset dog-ear trim', () => {
      const entry = getEntry('step-stool');
      expect(entry.initialMode).toBe('drawing');
      expect(entry.tags).toEqual(['Drawing', 'Midpoint', 'Collinear', 'Rip & Trim']);
      expect(entry.project.drawing).toBeDefined();

      const doc = entry.project.drawing!;
      const kinds = new Set(doc.constraints.map((c) => c.kind));
      expect(kinds.has('midpoint')).toBe(true);
      expect(kinds.has('collinear')).toBe(true);
      expect(kinds.has('coincident')).toBe(true);

      const solved = solveDrawing(doc);
      const vars = extractDrawingVariables(solved.doc);
      const byName = new Map(vars.map((v) => [v.name, v]));

      expect(byName.get('stool_h')?.value).toBeCloseTo(12, 4);
      expect(byName.get('top_w')?.value).toBeCloseTo(18, 4);
      expect(byName.get('splay_a')?.value).toBeCloseTo(10, 4);
      expect(byName.get('leg_len')?.driven).toBe(true);
      expect(byName.get('stretcher_len')?.driven).toBe(true);

      // Cut DSL showcases rip and negative-offset dog-ear corner chamfer trim
      expect(entry.project.cutScript).toMatch(/\brip\b/);
      expect(entry.project.cutScript).toMatch(/trim\s+left\s+-/);
      expect(entry.project.cutScript).toMatch(/trim\s+right\s+-/);

      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved.doc) },
      );

      // Dog-ear chamfered 2x6 tread plank (ripped to 5" wide, 2 chamfer faces -> 8 faces total)
      const tread = evaluation.parts.get('tread_plank')!;
      expect(tread.stockProfile.label).toBe('2x6');
      expect(tread.dimensions.length).toBeCloseTo(18, 4);
      expect(tread.dimensions.width).toBeCloseTo(5, 4);
      expect(tread.faces).toHaveLength(8);

      // Overall stool envelope: 18" × 10" × 12" standing flat on Y = 0
      const bounds = computeAssemblyBounds(
        evaluation.parts,
        entry.project.assembly.instances,
      );
      expect(bounds.minY).toBeCloseTo(0, 5);
      expect(bounds.maxY).toBeCloseTo(12, 4);
      expect(bounds.maxX - bounds.minX).toBeCloseTo(18, 4);
      expect(bounds.maxZ - bounds.minZ).toBeCloseTo(10, 4);

      // Live parametric update: raise stool_h from 12" to 14"
      const tallerDoc: DrawingDocument = {
        ...solved.doc,
        constraints: solved.doc.constraints.map((c) =>
          c.name === 'stool_h' ? { ...c, value: 14 } : c,
        ),
      };
      const solved14 = solveDrawing(tallerDoc);
      expect(solved14.status).toBe('solved');
      expect(solved14.conflictedIds).toEqual([]);
      const eval14 = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved14.doc) },
      );
      expect(eval14.diagnostics).toEqual([]);
      const expectedLeg14 = 12.5 / Math.cos((10 * Math.PI) / 180) + 3.5 * Math.tan((10 * Math.PI) / 180);
      expect(eval14.parts.get('leg')?.dimensions.length).toBeCloseTo(expectedLeg14, 2);
    });

    it('dado-bookshelf has variable-bound pocket regionDepths, 1x10 rabbets/dados/groove, flush seated shelves, dashed overlays & detailed shop steps', () => {
      const entry = getEntry('dado-bookshelf');
      expect(entry.initialMode).toBe('assembly');
      expect(entry.tags).toEqual(['Dado', 'Groove', 'Rabbet', 'Pocket Depth', 'Assembly']);
      expect(entry.project.drawing).toBeDefined();

      const solved = solveDrawing(entry.project.drawing!);
      const vars = extractDrawingVariables(solved.doc);
      const byName = new Map(vars.map((v) => [v.name, v]));

      expect(byName.get('case_h')?.value).toBeCloseTo(36, 4);
      expect(byName.get('shelf_w')?.value).toBeCloseTo(30, 4);
      expect(byName.get('dado_d')?.value).toBeCloseTo(0.375, 4);

      // Every regionDepth matches a real planar region with varName 'dado_d'
      const rds = solved.doc.regionDepths ?? [];
      expect(rds.length).toBeGreaterThanOrEqual(3);
      const planarKeys = new Set(
        extractPlanarRegions(solved.doc).map((r) => getRegionEdgeKey(r.edgeIds)),
      );
      for (const rd of rds) {
        expect(rd.depth).toBeCloseTo(0.375, 4);
        expect(rd.varName).toBe('dado_d');
        expect(planarKeys.has(getRegionEdgeKey(rd.edgeIds))).toBe(true);
      }

      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved.doc) },
      );
      expect(evaluation.diagnostics).toEqual([]);

      const upright = evaluation.parts.get('upright')!;
      const shelf = evaluation.parts.get('shelf')!;
      expect(upright.stockProfile.label).toBe('1x10');
      expect(upright.dimensions.length).toBeCloseTo(36, 4);
      expect(upright.dimensions.width).toBeCloseTo(9.25, 4);
      expect(upright.dimensions.thickness).toBeCloseTo(0.75, 4);
      expect(shelf.dimensions.length).toBeCloseTo(29.25, 4);

      // Overall envelope: 30" wide × 9 1/4" deep × 36" tall on Y = 0
      const bounds = computeAssemblyBounds(
        evaluation.parts,
        entry.project.assembly.instances,
      );
      expect(bounds.minY).toBeCloseTo(0, 5);
      expect(bounds.maxY).toBeCloseTo(36, 4);
      expect(bounds.maxX - bounds.minX).toBeCloseTo(30, 4);
      expect(bounds.maxZ - bounds.minZ).toBeCloseTo(9.25, 4);

      // Cut List produces dashed joinery overlays & detailed shop steps (End rabbet, Dado, Groove)
      const cutList = optimizeCutList(
        evaluation.parts,
        entry.project.assembly.instances,
        entry.project.settings.kerf,
      );
      const uprightSegments = cutList.boards
        .flatMap((b) => b.segments)
        .filter((s) => s.partId === 'upright');
      expect(uprightSegments).toHaveLength(2);
      for (const seg of uprightSegments) {
        expect(seg.joineryOverlays?.length).toBeGreaterThanOrEqual(5);
      }
      const allSteps = cutList.boards.flatMap((b) => b.steps.map((st) => st.description));
      expect(allSteps.some((s) => s.includes('End rabbet'))).toBe(true);
      expect(allSteps.some((s) => s.includes('Dado'))).toBe(true);
      expect(allSteps.some((s) => s.includes('Groove'))).toBe(true);
    });

    it('half-lap-frame side elevation exports cleanly On Edge as 2x4 and interlocking assembly has 0 interferences & joinery overlays', () => {
      const entry = getEntry('half-lap-frame');
      expect(entry.initialMode).toBe('drawing');
      expect(entry.tags).toEqual(['Half-Lap', 'Cutout', 'On-Edge Export', 'Assembly']);
      expect(entry.project.drawing).toBeDefined();

      const solved = solveDrawing(entry.project.drawing!);
      expect(solved.doc.regionDepths ?? []).toEqual([]);

      // Verify side-elevation rail is directly exportable On Edge as 2x4 with 3 half-lap dados!
      const hit = hitTestDrawingExportTarget(solved.doc, 12, 0.75);
      expect(hit?.kind).toBe('polygon');
      const onEdge = analyzeExportTarget(hit!, solved.doc, '', {
        thicknessFamily: '2x',
        orientation: 'on-edge',
        onEdgeStockLabel: '2x4',
      });
      expect(onEdge.ok).toBe(true);
      if (onEdge.ok) {
        expect(onEdge.canExportOnEdge).toBe(true);
        expect(onEdge.stockLabel).toBe('2x4');
        const exportedDsl = onEdge.buildDsl('exported_rail');
        expect(exportedDsl).toContain('stock 2x4');
        expect(exportedDsl).toContain('dado 0" width 3 1/2" depth 3/4"');
        expect(exportedDsl).toContain('dado 22 1/4" width 3 1/2" depth 3/4"');
        const exportedEval = evaluateCutScript(exportedDsl, entry.project.settings.kerf, {
          externalVars: buildExternalVars(onEdge.updatedDrawing ?? solved.doc),
        });
        expect(exportedEval.diagnostics).toEqual([]);
      }

      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved.doc) },
      );
      expect(evaluation.diagnostics).toEqual([]);
      expect(evaluation.parts.get('rail')?.stockProfile.label).toBe('2x4');
      expect(evaluation.parts.get('stile')?.stockProfile.label).toBe('2x4');
      expect(evaluation.parts.get('leg')?.stockProfile.label).toBe('4x4');

      // Cut List produces joinery overlays and steps for rails, stiles, and notched 4x4 legs
      const cutList = optimizeCutList(
        evaluation.parts,
        entry.project.assembly.instances,
        entry.project.settings.kerf,
      );
      const joinerySegs = cutList.boards
        .flatMap((b) => b.segments)
        .filter((s) => (s.joineryOverlays?.length ?? 0) > 0);
      expect(joinerySegs.length).toBeGreaterThanOrEqual(9);
      const allSteps = cutList.boards.flatMap((b) => b.steps.map((st) => st.description));
      expect(allSteps.some((s) => s.includes('End rabbet'))).toBe(true);
      expect(allSteps.some((s) => s.includes('Dado'))).toBe(true);
      expect(allSteps.some((s) => s.includes('Cutout'))).toBe(true);
    });

    it('bridle-joint-frame centers 1/2" fork slot via Midpoint, rolls tenons & forks cleanly, and produces joinery overlays & steps', () => {
      const entry = getEntry('bridle-joint-frame');
      expect(entry.initialMode).toBe('assembly');
      expect(entry.tags).toEqual(['Bridle Joint', 'Roll', 'Slot Cutout', 'Assembly']);
      expect(entry.project.drawing).toBeDefined();

      const solved = solveDrawing(entry.project.drawing!);
      expect(solved.doc.constraints.some((c) => c.kind === 'midpoint')).toBe(true);
      const vars = extractDrawingVariables(solved.doc);
      const byName = new Map(vars.map((v) => [v.name, v]));
      expect(byName.get('rail_len')?.value).toBeCloseTo(30, 4);
      expect(byName.get('stile_h')?.value).toBeCloseTo(24, 4);
      expect(byName.get('slot_w')?.value).toBeCloseTo(0.5, 4);
      expect(byName.get('slot_d')?.value).toBeCloseTo(3.5, 4);

      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved.doc) },
      );
      expect(evaluation.diagnostics).toEqual([]);

      // Overall envelope: 30" × 1 1/2" × 24" standing upright on Y = 0
      const bounds = computeAssemblyBounds(
        evaluation.parts,
        entry.project.assembly.instances,
      );
      expect(bounds.minY).toBeCloseTo(0, 5);
      expect(bounds.maxY).toBeCloseTo(24, 4);
      expect(bounds.maxX - bounds.minX).toBeCloseTo(30, 4);
      expect(bounds.maxZ - bounds.minZ).toBeCloseTo(1.5, 4);

      // Cut List produces joinery overlays and Roll/End rabbet/Cutout shop checklist steps
      const cutList = optimizeCutList(
        evaluation.parts,
        entry.project.assembly.instances,
        entry.project.settings.kerf,
      );
      const joinerySegs = cutList.boards
        .flatMap((b) => b.segments)
        .filter((s) => (s.joineryOverlays?.length ?? 0) > 0);
      expect(joinerySegs).toHaveLength(5);
      const allSteps = cutList.boards.flatMap((b) => b.steps.map((st) => st.description));
      expect(allSteps.some((s) => s.includes('End rabbet'))).toBe(true);
      expect(allSteps.some((s) => s.includes('Cutout'))).toBe(true);
      expect(allSteps.some((s) => s.includes('Roll'))).toBe(true);
    });
  });
});
