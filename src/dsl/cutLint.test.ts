import { describe, expect, it } from 'vitest';
import { DEFAULT_SAWHORSE_DSL } from '../defaults/defaultProject';
import { GALLERY_PROJECTS } from '../defaults/gallery';
import { extractDrawingVariables } from '../drawing/geometry';
import { DEFAULT_SHOP_PREFERENCES, resolveShopPreferences } from './cutLint';
import { evaluateCutScript } from './evaluator';
import type { ExternalVariable } from './expr';

function getCodes(script: string, mutedLintRules?: string[]): string[] {
  const res = evaluateCutScript(script, { kerf: 0.125, mutedLintRules });
  return res.diagnostics.filter((d) => d.code).map((d) => d.code!);
}

describe('Cut Editor Safety, Tool-Capacity & Best-Practice Linter (17 Tier-1 rules)', () => {
  it('Rule 1 (miter-exceeds-saw-stop): flags |miter| > 45° and allows ≤ 45°', () => {
    const steep = evaluateCutScript(`
      stock 2x4 8'
      crosscut 24" miter 52.67 as brace
    `);
    const diag = steep.diagnostics.find((d) => d.code === 'miter-exceeds-saw-stop');
    expect(diag).toBeDefined();
    expect(diag?.severity).toBe('warning');
    expect(diag?.category).toBe('tool-capacity');
    expect(diag?.suggestion).toBeTruthy();

    const safe = evaluateCutScript(`
      stock 2x4 8'
      crosscut 24" miter 45 as brace
    `);
    expect(safe.diagnostics.some((d) => d.code === 'miter-exceeds-saw-stop')).toBe(false);
  });

  it('Rule 2 (bevel-exceeds-saw-stop): flags |bevel| > 45° and allows ≤ 45°', () => {
    const steep = evaluateCutScript(`
      stock 2x4 8'
      crosscut 24" bevel 50 as leg
    `);
    const diag = steep.diagnostics.find((d) => d.code === 'bevel-exceeds-saw-stop');
    expect(diag).toBeDefined();
    expect(diag?.severity).toBe('warning');
    expect(diag?.category).toBe('tool-capacity');

    const safe = evaluateCutScript(`
      stock 2x4 8'
      crosscut 24" bevel 45 as leg
    `);
    expect(safe.diagnostics.some((d) => d.code === 'bevel-exceeds-saw-stop')).toBe(false);
  });

  it('Rule 3 (compound-cut-caution): emits info when |miter| > 15° && |bevel| > 15°', () => {
    const compound = evaluateCutScript(`
      stock 2x4 8'
      crosscut 24" miter 20 bevel 20 as leg
    `);
    const diag = compound.diagnostics.find((d) => d.code === 'compound-cut-caution');
    expect(diag).toBeDefined();
    expect(diag?.severity).toBe('info');
    expect(diag?.category).toBe('practice');

    const singleAxis = evaluateCutScript(`
      stock 2x4 8'
      crosscut 24" miter 30 as a
      crosscut 24" miter 15 bevel 15 as b
    `);
    expect(singleAxis.diagnostics.some((d) => d.code === 'compound-cut-caution')).toBe(false);
  });

  it('Rule 4 (crosscut-exceeds-saw-width): flags angled cuts > 5.5" span, exempts square 1x10 / 24" crosscuts', () => {
    // 1x6 (5.5" wide) at 45° -> 5.5 / cos(45°) = 7.78" > 5.5"
    const wideMiter = evaluateCutScript(`
      stock 1x6 8'
      crosscut 12" miter 45 as gusset
    `);
    const diag = wideMiter.diagnostics.find((d) => d.code === 'crosscut-exceeds-saw-width');
    expect(diag).toBeDefined();
    expect(diag?.severity).toBe('warning');

    // Square 1x10 and 24" panel crosscuts do NOT trigger Rule 4
    const squareWide = evaluateCutScript(`
      stock 1x10 8'
      crosscut 36" as shelf
      stock 1.5"x24" 8'
      crosscut 48" as tabletop
    `);
    expect(squareWide.diagnostics.some((d) => d.code === 'crosscut-exceeds-saw-width')).toBe(
      false,
    );

    // 2x4 (3.5" wide) at 35° -> 3.5 / cos(35°) = 4.27" <= 5.5"
    const narrowMiter = evaluateCutScript(`
      stock 2x4 8'
      crosscut 24" miter 35 as brace
    `);
    expect(narrowMiter.diagnostics.some((d) => d.code === 'crosscut-exceeds-saw-width')).toBe(
      false,
    );
  });

  it('Rule 5 (crosscut-exceeds-blade-depth): flags 6x6 square and 4x4 beveled, allows 4x4 square', () => {
    const post6x6 = evaluateCutScript(`
      stock 6x6 8'
      crosscut 36" as post
    `);
    expect(post6x6.diagnostics.some((d) => d.code === 'crosscut-exceeds-blade-depth')).toBe(true);

    const beveled4x4 = evaluateCutScript(`
      stock 4x4 8'
      crosscut 36" bevel 15 as post
    `);
    expect(beveled4x4.diagnostics.some((d) => d.code === 'crosscut-exceeds-blade-depth')).toBe(
      true,
    );

    const square4x4 = evaluateCutScript(`
      stock 4x4 8'
      crosscut 36" as post
    `);
    expect(square4x4.diagnostics.some((d) => d.code === 'crosscut-exceeds-blade-depth')).toBe(
      false,
    );
  });

  it('Rule 6 (end-grain-deep-slot): flags deep bridle fork slot with Z cheeks, allows shallow 2x2 fork & corner notches', () => {
    const deepBridle = evaluateCutScript(`
      stock 2x4 8'
      crosscut 24" as stile
      select stile
      roll 90
      cutout x 0" z 1/2" size 3 1/2" 1/2"
    `);
    const diag = deepBridle.diagnostics.find((d) => d.code === 'end-grain-deep-slot');
    expect(diag).toBeDefined();
    expect(diag?.severity).toBe('warning');
    expect(diag?.category).toBe('safety');

    // Shallow 2x2 bridle fork (1.5" deep x 1.5" long) is safe
    const safe2x2Bridle = evaluateCutScript(`
      stock 2x2 8'
      crosscut 24" as stile
      select stile
      cutout x 0" z 1/2" size 1 1/2" 1/2"
    `);
    expect(safe2x2Bridle.diagnostics.some((d) => d.code === 'end-grain-deep-slot')).toBe(false);

    // Corner notch (only 1 Z cheek) does NOT trigger end-grain-deep-slot
    const cornerNotch = evaluateCutScript(`
      stock 2x4 8'
      crosscut 24" as leg
      select leg
      cutout x 0" z 0" size 3 1/2" 1 1/2"
    `);
    expect(cornerNotch.diagnostics.some((d) => d.code === 'end-grain-deep-slot')).toBe(false);
  });

  it('Rule 7 (joinery-exceeds-router-depth): flags non-through > 1" and through cutout > 2.25", allows shallower joinery', () => {
    const deepDado = evaluateCutScript(`
      stock 4x4 8'
      crosscut 30" as post
      select post
      dado 10" width 3 1/2" depth 1 1/4"
    `);
    expect(deepDado.diagnostics.some((d) => d.code === 'joinery-exceeds-router-depth')).toBe(true);

    const deepThroughNotch = evaluateCutScript(`
      stock 4x4 8'
      crosscut 30" as post
      select post
      cutout x 0" z 0" size 1 1/2" 2"
    `);
    expect(
      deepThroughNotch.diagnostics.some((d) => d.code === 'joinery-exceeds-router-depth'),
    ).toBe(true);

    const safeJoinery = evaluateCutScript(`
      stock 2x4 8'
      crosscut 30" as rail
      select rail
      dado 0" width 3 1/2" depth 3/4"
      cutout x 0" from right z 0" size 1 1/2" 1 1/2"
    `);
    expect(safeJoinery.diagnostics.some((d) => d.code === 'joinery-exceeds-router-depth')).toBe(
      false,
    );
  });

  it('Rule 8 (interior-cutout-corners): emits info on enclosed cutout, silent on edge-touching notch', () => {
    const interior = evaluateCutScript(`
      stock 2x4 8'
      crosscut 24" as beam
      select beam
      cutout x 8" z 1" size 4" 1"
    `);
    const diag = interior.diagnostics.find((d) => d.code === 'interior-cutout-corners');
    expect(diag).toBeDefined();
    expect(diag?.severity).toBe('info');
    expect(diag?.category).toBe('tool-capacity');

    const edgeNotch = evaluateCutScript(`
      stock 2x4 8'
      crosscut 24" as beam
      select beam
      cutout x 8" z 0" size 4" 1"
    `);
    expect(edgeNotch.diagnostics.some((d) => d.code === 'interior-cutout-corners')).toBe(false);
  });

  it('Rule 9 (tiny-crosscut-piece): flags < 2" square or < 3" angled crosscuts', () => {
    const tinySquare = evaluateCutScript(`
      stock 2x4 8'
      crosscut 1 1/2" as block
    `);
    expect(tinySquare.diagnostics.some((d) => d.code === 'tiny-crosscut-piece')).toBe(true);

    const tinyAngled = evaluateCutScript(`
      stock 2x4 8'
      crosscut 2 1/2" miter 25 as wedge
    `);
    expect(tinyAngled.diagnostics.some((d) => d.code === 'tiny-crosscut-piece')).toBe(true);

    const safeSquare = evaluateCutScript(`
      stock 2x4 8'
      crosscut 2 1/2" as block
    `);
    expect(safeSquare.diagnostics.some((d) => d.code === 'tiny-crosscut-piece')).toBe(false);

    const safeAngled = evaluateCutScript(`
      stock 2x4 8'
      crosscut 4" miter 25 as block
    `);
    expect(safeAngled.diagnostics.some((d) => d.code === 'tiny-crosscut-piece')).toBe(false);
  });

  it('Rule 10 (thin-rip-sliver): flags rip leaving < 0.5" sliver, allows ≥ 0.5"', () => {
    const thinSliver = evaluateCutScript(`
      stock 2x6 4'
      rip 5" as plank, _
    `);
    // 5.5 - 5.0 - 0.125 = 0.375" < 0.5"
    expect(thinSliver.diagnostics.some((d) => d.code === 'thin-rip-sliver')).toBe(true);

    const safeRip = evaluateCutScript(`
      stock 2x6 4'
      rip 4 1/2" as plank, _
    `);
    // 5.5 - 4.5 - 0.125 = 0.875" >= 0.5"
    expect(safeRip.diagnostics.some((d) => d.code === 'thin-rip-sliver')).toBe(false);
  });

  it('Rule 11 (resaw-tall-stock): flags roll 90/270 rip with sawT > 2.5", allows flat rip & 2x2', () => {
    const tallResaw = evaluateCutScript(`
      stock 2x4 4'
      roll 90
      rip 3/4" as thin, _
    `);
    expect(tallResaw.diagnostics.some((d) => d.code === 'resaw-tall-stock')).toBe(true);

    const shortResaw = evaluateCutScript(`
      stock 2x2 4'
      roll 90
      rip 3/4" as thin, _
    `);
    expect(shortResaw.diagnostics.some((d) => d.code === 'resaw-tall-stock')).toBe(false);

    const flatRip = evaluateCutScript(`
      stock 2x4 4'
      rip 1 1/2" as strip, _
    `);
    expect(flatRip.diagnostics.some((d) => d.code === 'resaw-tall-stock')).toBe(false);
  });

  it('Rule 12 (acute-wedge-offcut): warning on |miter| > 45° trim, info on < 1" dog-ear trim', () => {
    const steepTrim = evaluateCutScript(`
      stock 2x4 4'
      trim left 0" miter 55
      crosscut 20" as part
    `);
    const warn = steepTrim.diagnostics.find((d) => d.code === 'acute-wedge-offcut');
    expect(warn?.severity).toBe('warning');

    const smallDogEar = evaluateCutScript(`
      stock 2x4 4'
      crosscut 20" as part
      select part
      trim left -2 3/4" miter 45
    `);
    // 3.5 - 2.75 = 0.75" dog-ear offcut -> info
    const info = smallDogEar.diagnostics.find((d) => d.code === 'acute-wedge-offcut');
    expect(info?.severity).toBe('info');

    const largerDogEar = evaluateCutScript(`
      stock 2x4 4'
      crosscut 20" as part
      select part
      trim left -2" miter 45
    `);
    // 3.5 - 2.0 = 1.5" offcut >= 1.0" -> silent
    expect(largerDogEar.diagnostics.some((d) => d.code === 'acute-wedge-offcut')).toBe(false);
  });

  it('Rule 13 (thin-remaining-wall): flags non-zero wall < 3/8", allows 0" rabbet and ≥ 3/8" wall', () => {
    const thinGroove = evaluateCutScript(`
      stock 1x10 4'
      crosscut 24" as side
      select side
      groove 1/4" width 1/4" depth 1/4" from back
    `);
    expect(thinGroove.diagnostics.some((d) => d.code === 'thin-remaining-wall')).toBe(true);

    const thinDado = evaluateCutScript(`
      stock 1x10 4'
      crosscut 24" as side
      select side
      dado 1/4" width 3/4" depth 1/4"
    `);
    expect(thinDado.diagnostics.some((d) => d.code === 'thin-remaining-wall')).toBe(true);

    const openAndSafe = evaluateCutScript(`
      stock 1x10 4'
      crosscut 24" as side
      select side
      dado 0" width 3/4" depth 1/4"
      groove 3/8" width 1/4" depth 1/4" from back
      cutout x 0" z 0" size 2" 2"
    `);
    expect(openAndSafe.diagnostics.some((d) => d.code === 'thin-remaining-wall')).toBe(false);
  });

  it('Rule 14 (joinery-exceeds-third-depth): flags deep groove/housing dado & > 55% pocket, exempts 50% wide 2x4 half-laps', () => {
    const deepHousing = evaluateCutScript(`
      stock 1x10 4'
      crosscut 24" as side
      select side
      dado 10" width 3/4" depth 3/8"
      groove 1/2" width 1/4" depth 3/8" from back
    `);
    const depthDiags = deepHousing.diagnostics.filter(
      (d) => d.code === 'joinery-exceeds-third-depth',
    );
    expect(depthDiags).toHaveLength(2);

    // Wide 50% interlocking half-lap on 2x4 (width 3.5", depth 0.75" on 1.5" stock) MUST NOT trigger!
    const halfLap2x4 = evaluateCutScript(`
      stock 2x4 4'
      crosscut 24" as rail
      select rail
      dado 0" width 3 1/2" depth 3/4"
      dado 10" width 3 1/2" depth 3/4"
    `);
    expect(halfLap2x4.diagnostics.some((d) => d.code === 'joinery-exceeds-third-depth')).toBe(
      false,
    );

    // Non-through pocket > 55% thickness (1" deep in 1.5" 2x4) DOES trigger
    const tooDeepHalfLap = evaluateCutScript(`
      stock 2x4 4'
      crosscut 24" as rail
      select rail
      dado 0" width 3 1/2" depth 1"
    `);
    expect(tooDeepHalfLap.diagnostics.some((d) => d.code === 'joinery-exceeds-third-depth')).toBe(
      true,
    );
  });

  it('Rule 15 (dado-severs-groove-lip): flags full-width dado severing near-edge groove lip, exempts open rabbet & shallower dado', () => {
    const severed = evaluateCutScript(`
      stock 1x10 4'
      crosscut 36" as upright
      select upright
      dado 12" width 3/4" depth 1/4"
      groove 3/8" width 1/4" depth 1/4" from back
    `);
    expect(severed.diagnostics.some((d) => d.code === 'dado-severs-groove-lip')).toBe(true);

    // Open rear rabbet (0" from edge) has no lip to sever
    const openRabbet = evaluateCutScript(`
      stock 1x10 4'
      crosscut 36" as upright
      select upright
      dado 12" width 3/4" depth 1/4"
      groove 0" width 1/4" depth 1/4" from back
    `);
    expect(openRabbet.diagnostics.some((d) => d.code === 'dado-severs-groove-lip')).toBe(false);

    // Dado on opposite face (roll 180) does not cross the groove
    const oppositeFace = evaluateCutScript(`
      stock 1x10 4'
      crosscut 36" as upright
      select upright
      dado 12" width 3/4" depth 1/4"
      roll 180
      groove 3/8" width 1/4" depth 1/4" from back
    `);
    expect(oppositeFace.diagnostics.some((d) => d.code === 'dado-severs-groove-lip')).toBe(false);
  });

  it('Rule 16 (no-end-trim-margin): flags 8ft+ stock with < 0.5" unused and no trims, exempts trimmed or spare-margin stock', () => {
    const tightBoard = evaluateCutScript(`
      stock 2x4 8'
      crosscut 48" as a
      crosscut 47 1/2" as b
    `);
    expect(tightBoard.diagnostics.some((d) => d.code === 'no-end-trim-margin')).toBe(true);

    const trimmedBoard = evaluateCutScript(`
      stock 2x4 8'
      trim left 1/4"
      crosscut 48" as a
      crosscut 47 1/4" as b
    `);
    expect(trimmedBoard.diagnostics.some((d) => d.code === 'no-end-trim-margin')).toBe(false);

    const generousBoard = evaluateCutScript(`
      stock 2x4 8'
      crosscut 48" as a
      crosscut 46" as b
    `);
    expect(generousBoard.diagnostics.some((d) => d.code === 'no-end-trim-margin')).toBe(false);

    // Blank stock with no kept parts should not warn
    const blankStock = evaluateCutScript(`stock 2x4 8'\n`);
    expect(blankStock.diagnostics).toEqual([]);
  });

  it('Rule 17 (rip-long-stock-first): emits info when ripping ≥ 72" stock then crosscutting ≤ 48"', () => {
    const longRipFirst = evaluateCutScript(`
      stock 2x6 8'
      rip 4" as _strip, _
      select _strip
      crosscut 24" as rail
    `);
    const diag = longRipFirst.diagnostics.find((d) => d.code === 'rip-long-stock-first');
    expect(diag).toBeDefined();
    expect(diag?.severity).toBe('info');
    expect(diag?.lineNumber).toBe(3);

    const shortStockRip = evaluateCutScript(`
      stock 2x6 4'
      rip 4" as _strip, _
      select _strip
      crosscut 24" as rail
    `);
    expect(shortStockRip.diagnostics.some((d) => d.code === 'rip-long-stock-first')).toBe(false);
  });

  it('supports inline # knifeline-ignore (all and per-code) and project-wide mutedLintRules without hiding errors', () => {
    const scriptAll = `
      stock 2x4 8'
      crosscut 24" miter 55 as brace # knifeline-ignore
    `;
    expect(getCodes(scriptAll)).toEqual([]);

    const scriptSpecific = `
      stock 2x4 8'
      crosscut 24" miter 55 as brace # knifeline-ignore miter-exceeds-saw-stop -- using miter sled
    `;
    const remaining = getCodes(scriptSpecific);
    expect(remaining).not.toContain('miter-exceeds-saw-stop');
    expect(remaining).toContain('crosscut-exceeds-saw-width');

    // Project-wide mutedLintRules suppresses both codes
    expect(
      getCodes(
        `stock 2x4 8'\ncrosscut 24" miter 55 as brace`,
        ['miter-exceeds-saw-stop', 'crosscut-exceeds-saw-width'],
      ),
    ).toEqual([]);

    // Inline ignore NEVER suppresses syntax/runtime errors
    const errWithIgnore = evaluateCutScript(`
      stock 2x4 4'
      crosscut 60" as too_long # knifeline-ignore
    `);
    expect(errWithIgnore.diagnostics.some((d) => d.severity === 'error')).toBe(true);
  });

  it('produces zero errors and only expected shop diagnostics across all 7 upgraded Gallery projects', () => {
    const sawhorseEval = evaluateCutScript(DEFAULT_SAWHORSE_DSL, { kerf: 0.125 });
    expect(sawhorseEval.diagnostics).toEqual([]);
    expect(GALLERY_PROJECTS).toHaveLength(7);

    // None of the 7 upgraded beginner-safe Gallery projects should ever trigger these severe hazards
    const forbiddenCodes = new Set([
      'miter-exceeds-saw-stop',
      'bevel-exceeds-saw-stop',
      'crosscut-exceeds-saw-width',
      'crosscut-exceeds-blade-depth',
      'end-grain-deep-slot',
      'tiny-crosscut-piece',
      'resaw-tall-stock',
      'thin-remaining-wall',
      'no-end-trim-margin',
    ]);

    const codesByProject: Record<string, string[]> = {};
    for (const template of GALLERY_PROJECTS) {
      const project = template.project;
      const externalVars = new Map<string, ExternalVariable>();
      if (project.drawing) {
        for (const v of extractDrawingVariables(project.drawing)) {
          externalVars.set(v.name, { value: v.value, unit: v.unit });
        }
      }
      const res = evaluateCutScript(project.cutScript, {
        kerf: project.settings.kerf,
        externalVars,
      });

      const errors = res.diagnostics.filter((d) => d.severity === 'error');
      expect(
        errors,
        `Unexpected errors in gallery project "${template.id}": ${JSON.stringify(errors)}`,
      ).toEqual([]);

      const forbidden = res.diagnostics.filter((d) => d.code && forbiddenCodes.has(d.code));
      expect(
        forbidden,
        `Unexpected severe lint warnings in "${template.id}": ${JSON.stringify(forbidden)}`,
      ).toEqual([]);

      codesByProject[template.id] = Array.from(
        new Set(res.diagnostics.map((d) => `${d.severity}:${d.code}`)),
      ).sort();
    }

    expect(codesByProject).toEqual({
      sawhorse: [],
      'shop-table': [],
      'z-brace-gate': [],
      'step-stool': [
        'info:acute-wedge-offcut',
        'info:rip-long-stock-first',
        'warning:thin-rip-sliver',
      ],
      'dado-bookshelf': [
        'info:rip-long-stock-first',
        'warning:dado-severs-groove-lip',
      ],
      'half-lap-frame': [
        'warning:joinery-exceeds-router-depth',
        'warning:joinery-exceeds-third-depth',
      ],
      'bridle-joint-frame': ['info:interior-cutout-corners'],
    });
  });

  it('respects ShopPreferences overrides and interpolates configured limits into diagnostic messages & suggestions', () => {
    // 1. Miter & bevel stops (raised to 60° suppresses 52° warning; lowered to 30° flags 35° with "30°" text)
    const miter52Default = evaluateCutScript(`stock 2x4 8'\ncrosscut 24" miter 52 as brace`);
    expect(miter52Default.diagnostics.some((d) => d.code === 'miter-exceeds-saw-stop')).toBe(true);

    const miter52Raised = evaluateCutScript(`stock 2x4 8'\ncrosscut 24" miter 52 as brace`, {
      shopPreferences: { miterStopMaxDeg: 60 },
    });
    expect(miter52Raised.diagnostics.some((d) => d.code === 'miter-exceeds-saw-stop')).toBe(false);

    const miter35Lowered = evaluateCutScript(`stock 2x4 8'\ncrosscut 24" miter 35 as brace`, {
      shopPreferences: { miterStopMaxDeg: 30 },
    });
    const miterDiag = miter35Lowered.diagnostics.find((d) => d.code === 'miter-exceeds-saw-stop');
    expect(miterDiag).toBeDefined();
    expect(miterDiag!.message).toContain('30°');
    expect(miterDiag!.suggestion).toContain('30°');

    const bevel35Lowered = evaluateCutScript(`stock 2x4 8'\ncrosscut 24" bevel 35 as leg`, {
      shopPreferences: { bevelStopMaxDeg: 30 },
    });
    const bevelDiag = bevel35Lowered.diagnostics.find((d) => d.code === 'bevel-exceeds-saw-stop');
    expect(bevelDiag).toBeDefined();
    expect(bevelDiag!.message).toContain('30°');
    expect(bevelDiag!.suggestion).toContain('30°');

    // 2. Miter saw width cap (sliding 12" saw suppresses 1x6 @ 45°; 4" cap flags 2x4 @ 35° with 4" text)
    const sliding12 = evaluateCutScript(`stock 1x6 8'\ncrosscut 12" miter 45 as gusset`, {
      shopPreferences: { miterSawWidthCap: 12 },
    });
    expect(sliding12.diagnostics.some((d) => d.code === 'crosscut-exceeds-saw-width')).toBe(false);

    const compactSaw = evaluateCutScript(`stock 2x4 8'\ncrosscut 24" miter 35 as brace`, {
      shopPreferences: { miterSawWidthCap: 4 },
    });
    const widthDiag = compactSaw.diagnostics.find((d) => d.code === 'crosscut-exceeds-saw-width');
    expect(widthDiag).toBeDefined();
    expect(widthDiag!.message).toContain('4"');

    // 3. Blade depth square & bevel caps
    const bigSaw = evaluateCutScript(`stock 6x6 8'\ncrosscut 36" as post`, {
      shopPreferences: { bladeDepthSquareCap: 6 },
    });
    expect(bigSaw.diagnostics.some((d) => d.code === 'crosscut-exceeds-blade-depth')).toBe(false);

    const shallowBevel = evaluateCutScript(`stock 2x4 8'\ncrosscut 24" bevel 30 as rail`, {
      shopPreferences: { bladeDepthBevelCap: 1.5 },
    });
    const depthDiag = shallowBevel.diagnostics.find(
      (d) => d.code === 'crosscut-exceeds-blade-depth',
    );
    expect(depthDiag).toBeDefined();
    expect(depthDiag!.message).toContain('1 1/2"');

    // 4. Router depth cap
    const plungeRouter = evaluateCutScript(
      `stock 4x4 8'\ncrosscut 30" as post\nselect post\ndado 10" width 3 1/2" depth 1 1/4"`,
      { shopPreferences: { routerDepthCap: 1.5 } },
    );
    expect(plungeRouter.diagnostics.some((d) => d.code === 'joinery-exceeds-router-depth')).toBe(
      false,
    );

    const trimRouter = evaluateCutScript(
      `stock 2x4 8'\ncrosscut 30" as rail\nselect rail\ndado 10" width 3 1/2" depth 3/4"`,
      { shopPreferences: { routerDepthCap: 0.5 } },
    );
    const routerDiag = trimRouter.diagnostics.find(
      (d) => d.code === 'joinery-exceeds-router-depth',
    );
    expect(routerDiag).toBeDefined();
    expect(routerDiag!.message).toContain('1/2"');

    // 5. Tiny crosscut square/angled mins & thin rip sliver min
    const tightCrosscut = evaluateCutScript(`stock 2x4 8'\ncrosscut 3" as block`, {
      shopPreferences: { tinyCrosscutSquareMin: 4 },
    });
    const tinyDiag = tightCrosscut.diagnostics.find((d) => d.code === 'tiny-crosscut-piece');
    expect(tinyDiag).toBeDefined();
    expect(tinyDiag!.message).toContain('4"');

    const relaxedAngled = evaluateCutScript(`stock 2x4 8'\ncrosscut 2 1/2" miter 25 as wedge`, {
      shopPreferences: { tinyCrosscutAngledMin: 2 },
    });
    expect(relaxedAngled.diagnostics.some((d) => d.code === 'tiny-crosscut-piece')).toBe(false);

    const relaxedSliver = evaluateCutScript(`stock 2x6 4'\nrip 5" as plank, _`, {
      shopPreferences: { thinRipSliverMin: 0.25 },
    });
    expect(relaxedSliver.diagnostics.some((d) => d.code === 'thin-rip-sliver')).toBe(false);

    const strictSliver = evaluateCutScript(`stock 2x6 4'\nrip 4 1/2" as plank, _`, {
      shopPreferences: { thinRipSliverMin: 1.0 },
    });
    const sliverDiag = strictSliver.diagnostics.find((d) => d.code === 'thin-rip-sliver');
    expect(sliverDiag).toBeDefined();
    expect(sliverDiag!.message).toContain('1"');

    // 6. resolveShopPreferences validates/clamps invalid values safely back to defaults
    const sanitized = resolveShopPreferences({
      defaultKerf: -1,
      miterStopMaxDeg: Number.NaN,
      bevelStopMaxDeg: 120,
      miterSawWidthCap: 0,
      routerDepthCap: Infinity,
      tinyCrosscutSquareMin: -5,
    });
    expect(sanitized.defaultKerf).toBe(DEFAULT_SHOP_PREFERENCES.defaultKerf);
    expect(sanitized.miterStopMaxDeg).toBe(DEFAULT_SHOP_PREFERENCES.miterStopMaxDeg);
    expect(sanitized.bevelStopMaxDeg).toBe(89);
    expect(sanitized.miterSawWidthCap).toBe(DEFAULT_SHOP_PREFERENCES.miterSawWidthCap);
    expect(sanitized.routerDepthCap).toBe(DEFAULT_SHOP_PREFERENCES.routerDepthCap);
    expect(sanitized.tinyCrosscutSquareMin).toBe(DEFAULT_SHOP_PREFERENCES.tinyCrosscutSquareMin);
  });

  it('skips solid-wood-only rules on plywood while keeping safety, angle, and structural joinery rules active', () => {
    // 1. Full 4'x8' plywood sheet used cleanly without end trim -> skips no-end-trim-margin,
    //    rip-long-stock-first, and square crosscut-exceeds-saw-width!
    const cleanPlywood = evaluateCutScript(`
      stock plywood 3/4" as full_sheet
      stock plywood 3/4"
      rip 18" as strip, _
      select strip
      crosscut 24" as panel_a
      stock plywood 1/2"
      crosscut 36" as wide_panel
    `);
    expect(cleanPlywood.diagnostics).toEqual([]);

    // 2. Depth / structural / safety / angle rules STILL fire on plywood!
    const badPlywood = evaluateCutScript(`
      stock plywood 3/4"
      rip 18" as _strip, _
      select _strip
      crosscut 24" as panel
      select panel
      dado 10" width 3/4" depth 1/2"
      dado 1/4" width 3/4" depth 1/4"
      cutout x 6" z 6" size 4" 4"
      stock plywood 3/4"
      crosscut 1" as tiny
      stock plywood 3/4"
      rip 1/4" as sliver, _
      stock plywood 3/4"
      crosscut 24" miter 50 as steep
    `);
    const codes = new Set(badPlywood.diagnostics.map((d) => d.code));
    expect(codes.has('joinery-exceeds-third-depth')).toBe(true);
    expect(codes.has('thin-remaining-wall')).toBe(true);
    expect(codes.has('interior-cutout-corners')).toBe(true);
    expect(codes.has('tiny-crosscut-piece')).toBe(true);
    expect(codes.has('thin-rip-sliver')).toBe(true);
    expect(codes.has('miter-exceeds-saw-stop')).toBe(true);
    expect(codes.has('rip-long-stock-first')).toBe(false);
    expect(codes.has('no-end-trim-margin')).toBe(false);
  });
});
