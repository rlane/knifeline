import { describe, expect, it } from 'vitest';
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
      if (!entry.project.drawing) {
        expect(entry.id).toBe('sawhorse');
        return;
      }

      // Already converged at initial coordinates on load
      const initialStatus = evaluateDrawingSolveStatus(entry.project.drawing);
      expect(initialStatus.status).toBe('solved');
      expect(initialStatus.conflictedIds).toEqual([]);
      expect(initialStatus.maxResidual).toBeLessThan(1e-3);

      // Re-solving converges cleanly with zero conflicts
      const solved = solveDrawing(entry.project.drawing);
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
  });

  describe('Project-specific feature verification', () => {
    it('sawhorse opens in assembly mode and uses 3 boards', () => {
      const entry = getEntry('sawhorse');
      expect(entry.initialMode).toBe('assembly');
      expect(entry.subtitle).toBe('2x4 I-beam shop sawhorse · 3 boards');
      expect(entry.tags).toEqual(['Bevel Cuts', 'Miters', '3D Assembly']);

      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
      );
      const cutList = optimizeCutList(
        evaluation.parts,
        entry.project.assembly.instances,
        entry.project.settings.kerf,
      );
      expect(cutList.boards).toHaveLength(3);
    });

    it('shop-table defines named Drawing variables used in Cut DSL arithmetic and forms an exact 48" × 24" × 30" table', () => {
      const entry = getEntry('shop-table');
      expect(entry.initialMode).toBe('drawing');
      expect(entry.tags).toEqual(['Drawing', 'Named Variables', 'Arithmetic', 'Assembly']);
      expect(entry.project.drawing).toBeDefined();

      const solved = solveDrawing(entry.project.drawing!);
      const vars = extractDrawingVariables(solved.doc);
      const byName = new Map(vars.map((v) => [v.name, v]));

      expect(byName.get('table_w')?.value).toBeCloseTo(48, 4);
      expect(byName.get('table_d')?.value).toBeCloseTo(24, 4);
      expect(byName.get('table_h')?.value).toBeCloseTo(30, 4);
      expect(byName.get('leg_w')?.value).toBeCloseTo(3.5, 4);
      expect(byName.get('leg_t')?.value).toBeCloseTo(1.5, 4);
      expect(byName.get('top_t')?.value).toBeCloseTo(1.5, 4);

      // Cut DSL uses named variables in arithmetic expressions
      expect(entry.project.cutScript).toContain('leg_len = table_h - top_t');
      expect(entry.project.cutScript).toContain('apron_long = table_w - 2 * leg_w');
      expect(entry.project.cutScript).toContain('apron_short = table_d - 2 * leg_t');

      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved.doc) },
      );

      expect(evaluation.parts.get('leg')?.dimensions.length).toBeCloseTo(28.5, 4);
      expect(evaluation.parts.get('long_apron')?.dimensions.length).toBeCloseTo(41, 4);
      expect(evaluation.parts.get('short_apron')?.dimensions.length).toBeCloseTo(21, 4);
      expect(evaluation.parts.get('top_plank')?.dimensions.length).toBeCloseTo(48, 4);
      expect(evaluation.parts.get('top_plank')?.stockProfile.label).toBe('2x6');

      // Exact 48" × 24" × 30" overall assembly envelope
      const bounds = computeAssemblyBounds(
        evaluation.parts,
        entry.project.assembly.instances,
      );
      expect(bounds.maxX - bounds.minX).toBeCloseTo(48, 4);
      expect(bounds.maxZ - bounds.minZ).toBeCloseTo(24, 4);
      expect(bounds.maxY - bounds.minY).toBeCloseTo(30, 4);
      expect(bounds.minY).toBeCloseTo(0, 6);

      // Verify exact touching faces between legs, aprons, and tabletop planks
      const instById = new Map(
        entry.project.assembly.instances.map((i) => [i.id, i]),
      );
      const legFL = computeBoundingBox(
        transformPartToWorld(evaluation.parts.get('leg')!, instById.get('st-leg-fl')!).faces,
      );
      const apronFront = computeBoundingBox(
        transformPartToWorld(
          evaluation.parts.get('long_apron')!,
          instById.get('st-apron-front')!,
        ).faces,
      );
      const apronLeft = computeBoundingBox(
        transformPartToWorld(
          evaluation.parts.get('short_apron')!,
          instById.get('st-apron-left')!,
        ).faces,
      );
      const plankFront = computeBoundingBox(
        transformPartToWorld(
          evaluation.parts.get('top_plank')!,
          instById.get('st-plank-4')!,
        ).faces,
      );

      expect(legFL.max.x).toBeCloseTo(apronFront.min.x, 6);
      expect(legFL.min.z).toBeCloseTo(apronLeft.max.z, 6);
      expect(legFL.max.y).toBeCloseTo(plankFront.min.y, 6);
      expect(apronFront.max.y).toBeCloseTo(plankFront.min.y, 6);

      // Live parametric update: widen table_w from 48" to 60"
      const widerDoc: DrawingDocument = {
        ...solved.doc,
        constraints: solved.doc.constraints.map((c) =>
          c.name === 'table_w' ? { ...c, value: 60 } : c,
        ),
      };
      const solved60 = solveDrawing(widerDoc);
      expect(solved60.status).toBe('solved');
      const eval60 = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved60.doc) },
      );
      expect(eval60.diagnostics).toEqual([]);
      expect(eval60.parts.get('long_apron')?.dimensions.length).toBeCloseTo(53, 3);
      expect(eval60.parts.get('top_plank')?.dimensions.length).toBeCloseTo(60, 3);
    });

    it('z-brace-gate links solver-computed L1 and A1 to brace and live-updates when opening_w changes', () => {
      const entry = getEntry('z-brace-gate');
      expect(entry.initialMode).toBe('drawing');
      expect(entry.tags).toEqual(['Drawing', 'L1/A1 Export', 'Diagonal Miter', 'Assembly']);
      expect(entry.project.drawing).toBeDefined();

      const solved = solveDrawing(entry.project.drawing!);
      const vars = extractDrawingVariables(solved.doc);
      const byName = new Map(vars.map((v) => [v.name, v]));

      const expectedL1 = Math.sqrt(32 * 32 + 20 * 20 - 3.5 * 3.5);
      const expectedA1 =
        90 - ((Math.atan2(20, 32) + Math.asin(3.5 / Math.hypot(32, 20))) * 180) / Math.PI;

      expect(byName.get('L1')?.driven).toBe(true);
      expect(byName.get('L1')?.unit).toBe('length');
      expect(byName.get('L1')?.value).toBeCloseTo(expectedL1, 3);

      expect(byName.get('A1')?.driven).toBe(true);
      expect(byName.get('A1')?.unit).toBe('angle');
      expect(byName.get('A1')?.value).toBeCloseTo(expectedA1, 2);

      // Verify perpendicular construction line & point-on-line & line-to-line distance exist
      expect(solved.doc.lines.some((l) => l.construction)).toBe(true);
      expect(solved.doc.constraints.some((c) => c.kind === 'point-on-line')).toBe(true);
      expect(solved.doc.constraints.some((c) => c.kind === 'perpendicular')).toBe(true);
      expect(
        solved.doc.constraints.some((c) => c.kind === 'distance' && c.value === 3.5),
      ).toBe(true);

      // Verify Cut DSL links L1 & A1 to brace
      expect(entry.project.cutScript).toContain('trim left 0" miter A1');
      expect(entry.project.cutScript).toContain('crosscut L1 miter A1 as brace');

      const evaluation = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved.doc) },
      );
      const brace = evaluation.parts.get('brace')!;
      expect(brace.dimensions.length).toBeCloseTo(expectedL1, 3);
      expect(brace.dimensions.width).toBeCloseTo(3.5, 4);

      // Verify exact corner fit of diagonal brace inside the 32" × 20" opening (Y in [3.5, 23.5])
      const braceInst = entry.project.assembly.instances.find((i) => i.partId === 'brace')!;
      const braceWorld = computeBoundingBox(transformPartToWorld(brace, braceInst).faces);
      expect(braceWorld.min.x).toBeCloseTo(-16, 4);
      expect(braceWorld.max.x).toBeCloseTo(16, 4);
      expect(braceWorld.min.y).toBeCloseTo(3.5, 4);
      expect(braceWorld.max.y).toBeCloseTo(23.5, 4);

      // Parametric live-update test: widen opening_w from 32" to 40"
      const widenedDoc: DrawingDocument = {
        ...solved.doc,
        constraints: solved.doc.constraints.map((c) =>
          c.name === 'opening_w' ? { ...c, value: 40 } : c,
        ),
      };
      const solved40 = solveDrawing(widenedDoc);
      expect(solved40.status).toBe('solved');
      const expectedL40 = Math.sqrt(40 * 40 + 20 * 20 - 3.5 * 3.5);
      const eval40 = evaluateCutScript(
        entry.project.cutScript,
        entry.project.settings.kerf,
        { externalVars: buildExternalVars(solved40.doc) },
      );
      expect(eval40.diagnostics).toEqual([]);
      expect(eval40.parts.get('brace')?.dimensions.length).toBeCloseTo(expectedL40, 2);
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
