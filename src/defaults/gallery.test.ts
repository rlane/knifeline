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

    it('3. evaluates Cut DSL with 0 errors and produces every assembly part', () => {
      const solvedDoc = entry.project.drawing
        ? solveDrawing(entry.project.drawing).doc
        : undefined;
      const externalVars = buildExternalVars(solvedDoc);

      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars },
      );

      expect(evaluation.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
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
      expect(evaluation.parts.get('lower_shelf')?.stockProfile.material).toBe('plywood');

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

    it('step-stool has non-tipping 19.17" x 10" footprint, inside-lapped stretchers, upper cleats, midpoint/collinear/coincident Drawing, and permanent constraints', () => {
      const entry = getEntry('step-stool');
      expect(entry.initialMode).toBe('drawing');
      expect(entry.tags).toEqual(['Drawing', 'Midpoint', 'Collinear', 'Rip & Trim']);
      expect(entry.project.drawing).toBeDefined();
      expect((entry.project.assembly.constraints ?? []).length).toBeGreaterThanOrEqual(8);

      const doc = entry.project.drawing!;
      const kinds = new Set(doc.constraints.map((c) => c.kind));
      expect(kinds.has('midpoint')).toBe(true);
      expect(kinds.has('collinear')).toBe(true);
      expect(kinds.has('coincident')).toBe(true);

      const solved = solveDrawing(doc);
      const vars = extractDrawingVariables(solved.doc);
      const byName = new Map(vars.map((v) => [v.name, v]));

      expect(byName.get('stool_h')?.value).toBeCloseTo(10.5, 4);
      expect(byName.get('top_w')?.value).toBeCloseTo(18, 4);
      expect(byName.get('splay_a')?.value).toBeCloseTo(10, 4);
      expect(byName.get('top_inset')?.value).toBeCloseTo(1, 4);
      expect(byName.get('leg_len')?.driven).toBe(true);
      expect(byName.get('stretcher_len')?.driven).toBe(true);

      // Cut DSL showcases rip, negative-offset dog-ear corner chamfer trim, and consolidated 2x4 rip block
      expect(entry.project.cutScript).toMatch(/\brip\b/);
      expect(entry.project.cutScript).toMatch(/trim\s+left\s+-/);
      expect(entry.project.cutScript).toMatch(/trim\s+right\s+-/);
      expect(entry.project.cutScript).toContain('crosscut cleat_len as cleat, rail_rem');

      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved.doc) },
      );
      expect(evaluation.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

      // Dog-ear chamfered 2x6 tread plank (ripped to 5" wide, 2 outer chamfer faces -> 8 faces total)
      const tread = evaluation.parts.get('tread_plank')!;
      expect(tread.stockProfile.label).toBe('2x6');
      expect(tread.dimensions.length).toBeCloseTo(18, 4);
      expect(tread.dimensions.width).toBeCloseTo(5, 4);
      expect(tread.faces).toHaveLength(8);
      // Freshly ripped square edge (origin === 'cut') is at local -Z (meets cleanly at world Z = 0)
      const rippedSeamFace = tread.faces.find(
        (f) => f.origin === 'cut' && f.normal.z < -0.99,
      );
      expect(rippedSeamFace).toBeDefined();

      // Consolidated 2.5" ripped 2x4 cleats & inside-lapped stretchers
      expect(evaluation.parts.get('cleat')?.dimensions.length).toBeCloseTo(7, 4);
      expect(evaluation.parts.get('cleat')?.dimensions.width).toBeCloseTo(2.5, 4);
      expect(evaluation.parts.get('stretcher')?.dimensions.width).toBeCloseTo(2.5, 4);
      expect(evaluation.parts.get('stretcher')?.dimensions.length).toBeGreaterThan(18);

      // Verify non-tipping stance: base footprint >= top footprint on ALL 4 sides!
      const insts = entry.project.assembly.instances;
      const treadBounds = computeAssemblyBounds(
        evaluation.parts,
        insts.filter((i) => i.partId === 'tread_plank'),
      );
      const legBounds = computeAssemblyBounds(
        evaluation.parts,
        insts.filter((i) => i.partId === 'leg'),
      );
      expect(treadBounds.maxX - treadBounds.minX).toBeCloseTo(18, 4);
      expect(treadBounds.maxZ - treadBounds.minZ).toBeCloseTo(10, 4);
      expect(legBounds.minX).toBeLessThan(treadBounds.minX); // feet extend past left tread edge (~ -9.59")
      expect(legBounds.maxX).toBeGreaterThan(treadBounds.maxX); // feet extend past right tread edge (~ +9.59")
      expect(legBounds.maxX - legBounds.minX).toBeCloseTo(19.1739, 3);
      expect(legBounds.minZ).toBeCloseTo(treadBounds.minZ, 4); // flush -5.0" back edge (0 overhang)
      expect(legBounds.maxZ).toBeCloseTo(treadBounds.maxZ, 4); // flush +5.0" front edge (0 overhang)
      expect(legBounds.minY).toBeCloseTo(0, 5);
      expect(legBounds.maxY).toBeCloseTo(9, 4);

      // Stretchers lap flush onto inside faces of front/back legs (Z in [±2.0, ±3.5])
      const strFront = insts.find((i) => i.id === 'ss-stretcher-front')!;
      const strFrontBox = computeBoundingBox(
        transformPartToWorld(evaluation.parts.get('stretcher')!, strFront).faces,
      );
      expect(strFrontBox.max.z).toBeCloseTo(3.5, 4);
      expect(strFrontBox.min.z).toBeCloseTo(2.0, 4);

      // Upper cleats span Z in [-3.5, +3.5] right under tread underside Y = 9.0"
      const cleatLeft = insts.find((i) => i.id === 'ss-cleat-left')!;
      const cleatLeftBox = computeBoundingBox(
        transformPartToWorld(evaluation.parts.get('cleat')!, cleatLeft).faces,
      );
      expect(cleatLeftBox.min.z).toBeCloseTo(-3.5, 4);
      expect(cleatLeftBox.max.z).toBeCloseTo(3.5, 4);
      expect(cleatLeftBox.max.y).toBeCloseTo(9.0, 4);

      // Overall stool envelope: 19.17" stance × 10" depth × 10.5" height standing flat on Y = 0
      const bounds = computeAssemblyBounds(evaluation.parts, insts);
      expect(bounds.minY).toBeCloseTo(0, 5);
      expect(bounds.maxY).toBeCloseTo(10.5, 4);
      expect(bounds.maxZ - bounds.minZ).toBeCloseTo(10, 4);

      // Live parametric update: raise stool_h from 10.5" to 12.5"
      const tallerDoc: DrawingDocument = {
        ...solved.doc,
        constraints: solved.doc.constraints.map((c) =>
          c.name === 'stool_h' ? { ...c, value: 12.5 } : c,
        ),
      };
      const solvedTall = solveDrawing(tallerDoc);
      expect(solvedTall.status).toBe('solved');
      expect(solvedTall.conflictedIds).toEqual([]);
      const evalTall = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solvedTall.doc) },
      );
      expect(evalTall.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const expectedLegTall =
        11.0 / Math.cos((10 * Math.PI) / 180) + 3.5 * Math.tan((10 * Math.PI) / 180);
      expect(evalTall.parts.get('leg')?.dimensions.length).toBeCloseTo(expectedLegTall, 2);
    });

    it('dado-bookshelf uses 1/4" (1/3-rule) dados/rabbet/groove, 24" width, ripped 8 5/8" shelves, real 1/4" plywood back panel, 1x3 toe kick, and permanent constraints', () => {
      const entry = getEntry('dado-bookshelf');
      expect(entry.initialMode).toBe('assembly');
      expect(entry.tags).toEqual(['Dado', 'Groove', 'Rabbet', 'Pocket Depth', 'Assembly']);
      expect(entry.project.drawing).toBeDefined();
      expect((entry.project.assembly.constraints ?? []).length).toBeGreaterThanOrEqual(10);

      const solved = solveDrawing(entry.project.drawing!);
      const vars = extractDrawingVariables(solved.doc);
      const byName = new Map(vars.map((v) => [v.name, v]));

      expect(byName.get('case_w')?.value).toBeCloseTo(24, 4);
      expect(byName.get('case_h')?.value).toBeCloseTo(36, 4);
      expect(byName.get('board_t')?.value).toBeCloseTo(0.75, 4);
      expect(byName.get('dado_d')?.value).toBeCloseTo(0.25, 4);
      expect(byName.get('base_kick')?.value).toBeCloseTo(2.5, 4);

      // Every regionDepth matches a real planar region with varName 'dado_d' at 1/4"
      const rds = solved.doc.regionDepths ?? [];
      expect(rds).toHaveLength(5);
      const planarKeys = new Set(
        extractPlanarRegions(solved.doc).map((r) => getRegionEdgeKey(r.edgeIds)),
      );
      for (const rd of rds) {
        expect(rd.depth).toBeCloseTo(0.25, 4);
        expect(rd.varName).toBe('dado_d');
        expect(planarKeys.has(getRegionEdgeKey(rd.edgeIds))).toBe(true);
      }

      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved.doc) },
      );
      expect(evaluation.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

      const uprightL = evaluation.parts.get('upright_l')!;
      const uprightR = evaluation.parts.get('upright_r')!;
      const shelf = evaluation.parts.get('shelf')!;
      const backPanel = evaluation.parts.get('back_panel')!;
      const toeKick = evaluation.parts.get('toe_kick')!;

      expect(uprightL.stockProfile.label).toBe('1x10');
      expect(uprightR.stockProfile.label).toBe('1x10');
      expect(uprightL.dimensions.length).toBeCloseTo(36, 4);
      expect(uprightL.dimensions.width).toBeCloseTo(9.25, 4);
      expect(uprightL.dimensions.thickness).toBeCloseTo(0.75, 4);

      // Ripped 8 5/8" shelves (23" long) clear the rear 1/4" back-panel groove cleanly
      expect(shelf.dimensions.length).toBeCloseTo(23, 4);
      expect(shelf.dimensions.width).toBeCloseTo(8.625, 4);
      expect(shelf.dimensions.thickness).toBeCloseTo(0.75, 4);

      // Real 1/4" plywood back panel (33 1/2" H × 23" W) & 1x3 front toe kick (22 1/2" × 2 1/2")
      expect(backPanel.stockProfile.material).toBe('plywood');
      expect(backPanel.dimensions.thickness).toBeCloseTo(0.25, 4);
      expect(backPanel.dimensions.length).toBeCloseTo(33.5, 4);
      expect(backPanel.dimensions.width).toBeCloseTo(23, 4);
      expect(toeKick.stockProfile.label).toBe('1x3');
      expect(toeKick.dimensions.length).toBeCloseTo(22.5, 4);

      // Verify shelves stop at Z = -4.00" and back panel seats inside Z in [-4.25", -4.00"] & X in [-11.5", +11.5"]
      const instById = new Map(entry.project.assembly.instances.map((i) => [i.id, i]));
      const topShelfBox = computeBoundingBox(
        transformPartToWorld(shelf, instById.get('db-shelf-top')!).faces,
      );
      const backBox = computeBoundingBox(
        transformPartToWorld(backPanel, instById.get('db-back-panel')!).faces,
      );
      const kickBox = computeBoundingBox(
        transformPartToWorld(toeKick, instById.get('db-toe-kick')!).faces,
      );
      expect(topShelfBox.max.z).toBeCloseTo(4.625, 4);
      expect(topShelfBox.min.z).toBeCloseTo(-4.0, 4);
      expect(backBox.max.z).toBeCloseTo(-4.0, 4);
      expect(backBox.min.z).toBeCloseTo(-4.25, 4);
      expect(backBox.min.x).toBeCloseTo(-11.5, 4);
      expect(backBox.max.x).toBeCloseTo(11.5, 4);
      expect(backBox.min.y).toBeCloseTo(2.5, 4);
      expect(backBox.max.y).toBeCloseTo(36, 4);
      expect(kickBox.min.y).toBeCloseTo(0, 5);
      expect(kickBox.max.y).toBeCloseTo(2.5, 4);
      expect(kickBox.max.z).toBeCloseTo(4.625, 4);

      // Overall envelope: 24" wide × 9 1/4" deep × 36" tall on Y = 0
      const bounds = computeAssemblyBounds(
        evaluation.parts,
        entry.project.assembly.instances,
      );
      expect(bounds.minY).toBeCloseTo(0, 5);
      expect(bounds.maxY).toBeCloseTo(36, 4);
      expect(bounds.maxX - bounds.minX).toBeCloseTo(24, 4);
      expect(bounds.maxZ - bounds.minZ).toBeCloseTo(9.25, 4);

      // Cut List fits uprights + ripped shelves onto 2 x 8' 1x10 boards & produces dashed overlays + shop steps
      const cutList = optimizeCutList(
        evaluation.parts,
        entry.project.assembly.instances,
        entry.project.settings.kerf,
      );
      const oneByTenQty = cutList.bom
        .filter((b) => b.stockLabel.startsWith('1x10'))
        .reduce((sum, b) => sum + b.quantity, 0);
      expect(oneByTenQty).toBe(2);
      expect(cutList.sheetPlans).toHaveLength(1);
      expect(cutList.sheetPlans[0].sheetLabel).toBe("2'×4' panel");
      expect(cutList.bom.find((b) => b.material === 'plywood')).toMatchObject({
        stockLabel: '1/4" Plywood',
        boardLengthLabel: "2'×4' panel",
        quantity: 1,
      });
      const uprightSegments = cutList.boards
        .flatMap((b) => b.segments)
        .filter((s) => s.partId === 'upright_l' || s.partId === 'upright_r');
      expect(uprightSegments).toHaveLength(2);
      for (const seg of uprightSegments) {
        expect(seg.joineryOverlays?.length).toBeGreaterThanOrEqual(5);
      }
      const allSteps = cutList.boards.flatMap((b) => b.steps.map((st) => st.description));
      expect(allSteps.some((s) => s.includes('End rabbet'))).toBe(true);
      expect(allSteps.some((s) => s.includes('Dado'))).toBe(true);
      expect(allSteps.some((s) => s.includes('Groove'))).toBe(true);
    });

    it('half-lap-frame builds stiff on-edge 2x4 upper/lower frames on 2-sided corner-notched 4x4 legs, exports cleanly On Edge, and packs cleanly', () => {
      const entry = getEntry('half-lap-frame');
      expect(entry.initialMode).toBe('drawing');
      expect(entry.tags).toEqual(['Half-Lap', 'Cutout', 'On-Edge Export', 'Assembly']);
      expect(entry.project.drawing).toBeDefined();
      expect((entry.project.assembly.constraints ?? []).length).toBeGreaterThanOrEqual(15);

      const solved = solveDrawing(entry.project.drawing!);
      expect(solved.doc.regionDepths ?? []).toEqual([]);

      // Verify top-down plan view of 1 1/2"-thick on-edge front rail exports cleanly On Edge as 2x4!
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
        expect(exportedDsl).toContain('dado 0" width 1 1/2" depth 3/4"');
        expect(exportedDsl).toContain('dado 23" width 1 1/2" depth 3/4"');
        expect(exportedDsl).toContain('dado 46" width 1 1/2" depth 3/4"');
        const exportedEval = evaluateCutScript(exportedDsl, entry.project.settings.kerf, {
          externalVars: buildExternalVars(onEdge.updatedDrawing ?? solved.doc),
        });
        expect(exportedEval.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      }

      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved.doc) },
      );
      expect(evaluation.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const rail = evaluation.parts.get('rail')!;
      const stile = evaluation.parts.get('stile')!;
      const leg = evaluation.parts.get('leg')!;
      expect(rail.stockProfile.label).toBe('2x4');
      expect(rail.dimensions.length).toBeCloseTo(47.5, 4);
      expect(stile.stockProfile.label).toBe('2x4');
      expect(stile.dimensions.length).toBeCloseTo(22, 4);
      expect(leg.stockProfile.label).toBe('4x4');
      expect(leg.dimensions.length).toBeCloseTo(31.75, 4);

      // 4 legs + 4 on-edge rails (upper/lower) + 6 on-edge stiles (upper/lower) = 14 instances
      const insts = entry.project.assembly.instances;
      expect(insts).toHaveLength(14);
      expect(insts.filter((i) => i.partId === 'rail')).toHaveLength(4);
      expect(insts.filter((i) => i.partId === 'stile')).toHaveLength(6);
      expect(insts.filter((i) => i.partId === 'leg')).toHaveLength(4);

      // Verify on-edge orientation (3.5" tall in Y, 1.5" thick horizontally) for both upper & lower frames
      const instById = new Map(insts.map((i) => [i.id, i]));
      const ufRailBox = computeBoundingBox(
        transformPartToWorld(rail, instById.get('hl-rail-uf')!).faces,
      );
      const lfRailBox = computeBoundingBox(
        transformPartToWorld(rail, instById.get('hl-rail-lf')!).faces,
      );
      expect(ufRailBox.max.y - ufRailBox.min.y).toBeCloseTo(3.5, 4);
      expect(ufRailBox.max.z - ufRailBox.min.z).toBeCloseTo(1.5, 4);
      expect(ufRailBox.max.y).toBeCloseTo(31.75, 4);
      expect(lfRailBox.min.y).toBeCloseTo(6.0, 4);
      expect(lfRailBox.max.y).toBeCloseTo(9.5, 4);

      // Overall envelope: exact 47 1/2" W × 23 1/2" D × 31 3/4" H (zero protruding leg horns!)
      const bounds = computeAssemblyBounds(evaluation.parts, insts);
      expect(bounds.minY).toBeCloseTo(0, 5);
      expect(bounds.maxY).toBeCloseTo(31.75, 4);
      expect(bounds.maxX - bounds.minX).toBeCloseTo(47.5, 4);
      expect(bounds.maxZ - bounds.minZ).toBeCloseTo(23.5, 4);

      // Cut List packs 4 rails + 6 stiles onto 4 x 8' 2x4s and 4 legs onto 2 x 8' 4x4s with overlays & steps
      const cutList = optimizeCutList(
        evaluation.parts,
        insts,
        entry.project.settings.kerf,
      );
      expect(cutList.bom.find((b) => b.stockLabel === '2x4')?.quantity).toBe(4);
      expect(cutList.bom.find((b) => b.stockLabel === '4x4')?.quantity).toBe(2);
      const joinerySegs = cutList.boards
        .flatMap((b) => b.segments)
        .filter((s) => (s.joineryOverlays?.length ?? 0) > 0);
      expect(joinerySegs).toHaveLength(8); // 4 rails + 4 notched 4x4 legs
      const allSteps = cutList.boards.flatMap((b) => b.steps.map((st) => st.description));
      expect(allSteps.some((s) => s.includes('End rabbet'))).toBe(true);
      expect(allSteps.some((s) => s.includes('Dado'))).toBe(true);
      expect(allSteps.some((s) => s.includes('Cutout'))).toBe(true);
    });

    it('bridle-joint-frame uses S4S 2x2 thirds-rule corner bridles & functional centered through mortise-and-tenon stretcher with permanent constraints', () => {
      const entry = getEntry('bridle-joint-frame');
      expect(entry.initialMode).toBe('assembly');
      expect(entry.tags).toEqual(['Bridle Joint', 'Roll', 'Slot Cutout', 'Assembly']);
      expect(entry.project.drawing).toBeDefined();
      expect((entry.project.assembly.constraints ?? []).length).toBeGreaterThanOrEqual(10);

      const solved = solveDrawing(entry.project.drawing!);
      expect(solved.doc.constraints.some((c) => c.kind === 'midpoint')).toBe(true);
      const vars = extractDrawingVariables(solved.doc);
      const byName = new Map(vars.map((v) => [v.name, v]));
      expect(byName.get('rail_len')?.value).toBeCloseTo(24, 4);
      expect(byName.get('stile_h')?.value).toBeCloseTo(30, 4);
      expect(byName.get('slot_w')?.value).toBeCloseTo(0.5, 4);
      expect(byName.get('slot_d')?.value).toBeCloseTo(1.5, 4);

      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved.doc) },
      );
      expect(evaluation.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(evaluation.diagnostics.filter((d) => d.severity === 'warning')).toEqual([]);

      const rail = evaluation.parts.get('rail')!;
      const stile = evaluation.parts.get('stile')!;
      expect(rail.stockProfile.label).toBe('2x2');
      expect(stile.stockProfile.label).toBe('2x2');
      expect(rail.dimensions.length).toBeCloseTo(24, 4);
      expect(stile.dimensions.length).toBeCloseTo(30, 4);
      // Stile has 3 cutouts: bottom fork slot, centered through-mortise, and top fork slot
      expect(stile.joineryFeatures?.filter((f) => f.kind === 'cutout')).toHaveLength(3);

      // Center stretcher spans full 24" (X in [-12, +12]) passing cleanly through both stiles' center mortises (0 butt joints!)
      const stretcherInst = entry.project.assembly.instances.find((i) => i.id === 'bj-stretcher')!;
      const stretcherBox = computeBoundingBox(
        transformPartToWorld(rail, stretcherInst).faces,
      );
      expect(stretcherBox.min.x).toBeCloseTo(-12, 4);
      expect(stretcherBox.max.x).toBeCloseTo(12, 4);
      expect(stretcherBox.min.y).toBeCloseTo(14.25, 4);
      expect(stretcherBox.max.y).toBeCloseTo(15.75, 4);

      // Overall envelope: 24" W × 1 1/2" D × 30" H standing upright on Y = 0
      const bounds = computeAssemblyBounds(
        evaluation.parts,
        entry.project.assembly.instances,
      );
      expect(bounds.minY).toBeCloseTo(0, 5);
      expect(bounds.maxY).toBeCloseTo(30, 4);
      expect(bounds.maxX - bounds.minX).toBeCloseTo(24, 4);
      expect(bounds.maxZ - bounds.minZ).toBeCloseTo(1.5, 4);

      // Cut List packs onto 2 x 8' 2x2 boards & produces joinery overlays and Roll/End rabbet/Cutout shop checklist steps
      const cutList = optimizeCutList(
        evaluation.parts,
        entry.project.assembly.instances,
        entry.project.settings.kerf,
      );
      expect(cutList.bom).toEqual([
        {
          stockLabel: '2x2',
          boardLength: 96,
          boardLengthLabel: "8'-0\"",
          quantity: 2,
        },
      ]);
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
