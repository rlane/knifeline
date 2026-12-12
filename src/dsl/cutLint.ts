/**
 * Pure Cut Editor Safety, Tool-Capacity, Structural & Best-Practice Linter.
 *
 * Consumes lightweight `CutAuditEvent`s collected during DSL evaluation and
 * emits structured `Diagnostic` warnings/tips using beginner-safe fixed shop
 * thresholds. Supports per-line `# knifeline-ignore [code...]` directives and
 * project-wide `mutedLintRules`.
 */

import type {
  Diagnostic,
  DiagnosticCategory,
  DiagnosticSeverity,
  ShopPreferences,
  StockMaterial,
} from '../types.ts';
import { formatAngle, formatInches } from './units.ts';

export const DEFAULT_SHOP_PREFERENCES: ShopPreferences = {
  defaultKerf: 0.125,
  miterStopMaxDeg: 45,
  bevelStopMaxDeg: 45,
  miterSawWidthCap: 5.5,
  bladeDepthSquareCap: 3.55,
  bladeDepthBevelCap: 3.25,
  routerDepthCap: 1.0,
  tinyCrosscutSquareMin: 2.0,
  tinyCrosscutAngledMin: 3.0,
  thinRipSliverMin: 0.5,
};

function clampPositivePref(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return fallback;
  }
  return Math.min(max, Math.max(min, raw));
}

function clampNonNegativePref(
  raw: unknown,
  fallback: number,
  max: number,
): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    return fallback;
  }
  return Math.min(max, raw);
}

/**
 * Resolves partial/untrusted shop preferences into a validated, clamped
 * `ShopPreferences` object with beginner-safe defaults.
 */
export function resolveShopPreferences(
  overrides?: Partial<ShopPreferences> | null,
): ShopPreferences {
  if (!overrides || typeof overrides !== 'object') {
    return { ...DEFAULT_SHOP_PREFERENCES };
  }
  return {
    defaultKerf: clampPositivePref(
      overrides.defaultKerf,
      DEFAULT_SHOP_PREFERENCES.defaultKerf,
      0.01,
      1.0,
    ),
    miterStopMaxDeg: clampPositivePref(
      overrides.miterStopMaxDeg,
      DEFAULT_SHOP_PREFERENCES.miterStopMaxDeg,
      1,
      89,
    ),
    bevelStopMaxDeg: clampPositivePref(
      overrides.bevelStopMaxDeg,
      DEFAULT_SHOP_PREFERENCES.bevelStopMaxDeg,
      1,
      89,
    ),
    miterSawWidthCap: clampPositivePref(
      overrides.miterSawWidthCap,
      DEFAULT_SHOP_PREFERENCES.miterSawWidthCap,
      1,
      48,
    ),
    bladeDepthSquareCap: clampPositivePref(
      overrides.bladeDepthSquareCap,
      DEFAULT_SHOP_PREFERENCES.bladeDepthSquareCap,
      0.25,
      24,
    ),
    bladeDepthBevelCap: clampPositivePref(
      overrides.bladeDepthBevelCap,
      DEFAULT_SHOP_PREFERENCES.bladeDepthBevelCap,
      0.25,
      24,
    ),
    routerDepthCap: clampPositivePref(
      overrides.routerDepthCap,
      DEFAULT_SHOP_PREFERENCES.routerDepthCap,
      0.125,
      12,
    ),
    tinyCrosscutSquareMin: clampNonNegativePref(
      overrides.tinyCrosscutSquareMin,
      DEFAULT_SHOP_PREFERENCES.tinyCrosscutSquareMin,
      24,
    ),
    tinyCrosscutAngledMin: clampNonNegativePref(
      overrides.tinyCrosscutAngledMin,
      DEFAULT_SHOP_PREFERENCES.tinyCrosscutAngledMin,
      24,
    ),
    thinRipSliverMin: clampNonNegativePref(
      overrides.thinRipSliverMin,
      DEFAULT_SHOP_PREFERENCES.thinRipSliverMin,
      12,
    ),
  };
}

export type LintRollAngle = 0 | 90 | 180 | 270;

export const CUT_LINT_RULE_CODES = [
  'miter-exceeds-saw-stop',
  'bevel-exceeds-saw-stop',
  'compound-cut-caution',
  'crosscut-exceeds-saw-width',
  'crosscut-exceeds-blade-depth',
  'end-grain-deep-slot',
  'joinery-exceeds-router-depth',
  'interior-cutout-corners',
  'tiny-crosscut-piece',
  'thin-rip-sliver',
  'resaw-tall-stock',
  'acute-wedge-offcut',
  'thin-remaining-wall',
  'joinery-exceeds-third-depth',
  'dado-severs-groove-lip',
  'no-end-trim-margin',
  'rip-long-stock-first',
] as const;

export type CutLintRuleCode = (typeof CUT_LINT_RULE_CODES)[number];

export interface StockAuditEvent {
  kind: 'stock';
  lineNumber: number;
  stockIndex: number;
  pieceKey: string;
  length: number;
  thickness: number;
  width: number;
  isNominal: boolean;
  material?: StockMaterial;
}

export interface StockSummaryAuditEvent {
  kind: 'stock-summary';
  lineNumber: number;
  stockIndex: number;
  stockLength: number;
  hasKeptParts: boolean;
  unusedLength: number;
}

export interface TrimAuditEvent {
  kind: 'trim';
  lineNumber: number;
  stockIndex: number;
  pieceKey: string;
  outKey: string;
  end: 'left' | 'right';
  distance: number;
  miterDeg: number;
  bevelDeg: number;
  rollDeg: LintRollAngle;
  sawL: number;
  sawT: number;
  sawW: number;
  /** Pre-kerf X extent of the removed offcut wedge/sliver in inches */
  offcutLength: number;
}

export interface CrosscutAuditEvent {
  kind: 'crosscut';
  lineNumber: number;
  stockIndex: number;
  pieceKey: string;
  outAKey: string;
  outBKey: string;
  from: 'left' | 'right';
  distance: number;
  miterDeg: number;
  bevelDeg: number;
  rollDeg: LintRollAngle;
  sawL: number;
  sawT: number;
  sawW: number;
  partALength: number;
  partBLength: number;
  partADiscarded: boolean;
  partBDiscarded: boolean;
}

export interface RipAuditEvent {
  kind: 'rip';
  lineNumber: number;
  stockIndex: number;
  pieceKey: string;
  outAKey: string;
  outBKey: string;
  from: 'front' | 'back';
  width: number;
  bevelDeg: number;
  rollDeg: LintRollAngle;
  sawL: number;
  sawT: number;
  sawW: number;
  partAWidth: number;
  partBWidth: number;
  partADiscarded: boolean;
  partBDiscarded: boolean;
}

export interface DadoAuditEvent {
  kind: 'dado';
  lineNumber: number;
  stockIndex: number;
  pieceGroupId: string;
  from: 'left' | 'right';
  position: number;
  width: number;
  depth: number;
  effectiveDepth: number;
  isThrough: boolean;
  miterDeg: number;
  rollDeg: LintRollAngle;
  sawL: number;
  sawT: number;
  sawW: number;
  leftWall: number;
  rightWall: number;
}

export interface GrooveAuditEvent {
  kind: 'groove';
  lineNumber: number;
  stockIndex: number;
  pieceGroupId: string;
  from: 'back' | 'front';
  position: number;
  width: number;
  depth: number;
  effectiveDepth: number;
  isThrough: boolean;
  rollDeg: LintRollAngle;
  sawL: number;
  sawT: number;
  sawW: number;
  backWall: number;
  frontWall: number;
}

export interface CutoutAuditEvent {
  kind: 'cutout';
  lineNumber: number;
  stockIndex: number;
  pieceGroupId: string;
  xFrom: 'left' | 'right';
  zFrom: 'back' | 'front';
  x: number;
  z: number;
  dx: number;
  dz: number;
  depth?: number;
  effectiveDepth: number;
  isThrough: boolean;
  rollDeg: LintRollAngle;
  sawL: number;
  sawT: number;
  sawW: number;
  leftWall: number;
  rightWall: number;
  backWall: number;
  frontWall: number;
}

export type CutAuditEvent =
  | StockAuditEvent
  | StockSummaryAuditEvent
  | TrimAuditEvent
  | CrosscutAuditEvent
  | RipAuditEvent
  | DadoAuditEvent
  | GrooveAuditEvent
  | CutoutAuditEvent;

// Fixed geometric/structural thresholds (tool capacities come from ShopPreferences)
const EPS = 1e-4;
const WALL_EPS = 1e-3;
const ACUTE_WEDGE_MITER_DEG = 45;
const COMPOUND_CAUTION_DEG = 15;
const ANGLED_MITER_MIN_DEG = 0.5;
const END_GRAIN_SLOT_LEN_CAP = 2.0;
const END_GRAIN_SLOT_DEPTH_CAP = 2.25;
const THROUGH_CUTOUT_DEPTH_CAP = 2.25;
const TINY_CROSSCUT_ANGLED_DEG = 15;
const RESAW_TALL_STOCK_MAX = 2.5;
const DOG_EAR_TINY_OFFCUT_MAX = 1.0;
const THIN_REMAINING_WALL_MIN = 0.375;
const THIRD_DEPTH_RATIO = 0.36;
const HALF_LAP_MAX_DEPTH_RATIO = 0.55;
const NARROW_DADO_WIDTH_RATIO = 1.25;
const NEAR_EDGE_GROOVE_MAX = 0.75;
const DADO_SEVERS_GROOVE_TOL = 0.05;
const STANDARD_LONG_STOCK_MIN = 96;
const END_TRIM_MARGIN_MIN = 0.5;
const RIP_LONG_STOCK_MIN = 72;
const RIP_SHORT_CROSSCUT_MAX = 48;

/**
 * Parses per-line `# knifeline-ignore` directives from the raw DSL script.
 * Supports:
 * - `# knifeline-ignore` or `# knifeline-ignore all` (suppresses all lint diagnostics on that line)
 * - `# knifeline-ignore code1 code2` (comma- or space-separated rule codes)
 * - Optional trailing note after `--` or `;`
 */
export function parseLineIgnores(script: string): Map<number, 'all' | Set<string>> {
  const ignores = new Map<number, 'all' | Set<string>>();
  const lines = script.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const hashIdx = line.indexOf('#');
    if (hashIdx === -1) continue;

    const comment = line.slice(hashIdx + 1);
    const match = /(?:^|[\s;])knifeline-ignore\b(.*)$/i.exec(comment);
    if (!match) continue;

    const rawRest = match[1].split(/--|;/)[0].trim();
    if (!rawRest) {
      ignores.set(i + 1, 'all');
      continue;
    }

    const tokens = rawRest
      .split(/[\s,]+/)
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length > 0);

    if (tokens.length === 0 || tokens.includes('all')) {
      ignores.set(i + 1, 'all');
    } else {
      ignores.set(i + 1, new Set(tokens));
    }
  }

  return ignores;
}

/**
 * Runs all 17 Tier-1 safety, tool-capacity, structural, and shop best-practice
 * checks against the audit events emitted by `evaluateCutScript`.
 */
export function lintCutEvents(
  events: readonly CutAuditEvent[],
  script: string,
  mutedLintRules?: readonly string[],
  shopPreferences?: Partial<ShopPreferences>,
): Diagnostic[] {
  const prefs = resolveShopPreferences(shopPreferences);
  const lineIgnores = parseLineIgnores(script);
  const mutedSet = new Set<string>(
    (mutedLintRules ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean),
  );

  const diagnostics: Diagnostic[] = [];

  const emit = (
    lineNumber: number,
    code: CutLintRuleCode,
    category: DiagnosticCategory,
    severity: DiagnosticSeverity,
    message: string,
    suggestion: string,
  ): void => {
    if (mutedSet.has(code)) return;
    const lineRule = lineIgnores.get(lineNumber);
    if (lineRule === 'all') return;
    if (lineRule instanceof Set && lineRule.has(code)) return;

    diagnostics.push({
      lineNumber,
      severity,
      code,
      category,
      message,
      suggestion,
    });
  };

  // State tracked across events for multi-statement rules (15, 16, 17)
  const stockMaterialByIndex = new Map<number, StockMaterial>();
  const isPlywoodStock = (stockIndex: number): boolean =>
    stockMaterialByIndex.get(stockIndex) === 'plywood';
  const trimmedStocks = new Set<number>();
  const stockSummaries: StockSummaryAuditEvent[] = [];
  const dadosByPieceFace = new Map<string, DadoAuditEvent[]>();
  const groovesByPieceFace = new Map<string, GrooveAuditEvent[]>();
  const originRipByKey = new Map<string, RipAuditEvent>();
  const warnedRipLines = new Set<number>();

  const checkMiterAndBevel = (
    lineNumber: number,
    miterDeg: number,
    bevelDeg: number,
    checkCompound: boolean,
  ): void => {
    const absMiter = Math.abs(miterDeg);
    const absBevel = Math.abs(bevelDeg);

    // Rule 1: miter-exceeds-saw-stop
    if (absMiter > prefs.miterStopMaxDeg + EPS) {
      const maxLabel = formatAngle(prefs.miterStopMaxDeg);
      emit(
        lineNumber,
        'miter-exceeds-saw-stop',
        'tool-capacity',
        'warning',
        `Miter angle (${formatAngle(absMiter)}) exceeds configured ${maxLabel} saw stop — risks grazing entry or wedge kickback.`,
        `Adjust geometry to ≤ ${maxLabel} or cut with a dedicated miter sled / auxiliary jig.`,
      );
    }

    // Rule 2: bevel-exceeds-saw-stop
    if (absBevel > prefs.bevelStopMaxDeg + EPS) {
      const maxLabel = formatAngle(prefs.bevelStopMaxDeg);
      emit(
        lineNumber,
        'bevel-exceeds-saw-stop',
        'tool-capacity',
        'warning',
        `Bevel angle (${formatAngle(absBevel)}) exceeds configured ${maxLabel} blade tilt.`,
        `Keep bevel ≤ ${maxLabel}, or use "roll 90" and cut the complementary angle on edge.`,
      );
    }

    // Rule 3: compound-cut-caution
    if (
      checkCompound &&
      absMiter > COMPOUND_CAUTION_DEG + EPS &&
      absBevel > COMPOUND_CAUTION_DEG + EPS
    ) {
      emit(
        lineNumber,
        'compound-cut-caution',
        'practice',
        'info',
        `Compound cut (${formatAngle(miterDeg)} miter + ${formatAngle(bevelDeg)} bevel) shrinks throat clearance and is easy to flip backwards.`,
        'Mark the keep face clearly and test-fit the angle in scrap first.',
      );
    }
  };

  const checkCrosscutCapacity = (
    lineNumber: number,
    miterDeg: number,
    bevelDeg: number,
    sawT: number,
    sawW: number,
    isPlywood: boolean,
    negativeTrimOffcutLength?: number,
  ): void => {
    const absMiter = Math.abs(miterDeg);
    const absBevel = Math.abs(bevelDeg);

    // Rule 4: crosscut-exceeds-saw-width
    // For plywood, square crosscuts (|miterDeg| <= 0.5°) are cut on a circular/track/table saw,
    // not a miter saw, so only angled miters are checked against miterSawWidthCap.
    if (absMiter > ANGLED_MITER_MIN_DEG) {
      void isPlywood;
      const miterRad = (absMiter * Math.PI) / 180;
      const fullSpan = sawW / Math.max(Math.cos(miterRad), 1e-4);
      const cutSpan =
        negativeTrimOffcutLength !== undefined && negativeTrimOffcutLength > EPS
          ? Math.min(fullSpan, negativeTrimOffcutLength / Math.max(Math.sin(miterRad), 1e-4))
          : fullSpan;
      if (cutSpan > prefs.miterSawWidthCap + EPS) {
        emit(
          lineNumber,
          'crosscut-exceeds-saw-width',
          'tool-capacity',
          'warning',
          `Angled cut span (${formatInches(cutSpan)}) exceeds configured miter saw width capacity (${formatInches(prefs.miterSawWidthCap)}).`,
          'Use a sliding miter saw, circular saw with speed square/guide, or a shallower miter angle.',
        );
      }
    }

    // Rule 5: crosscut-exceeds-blade-depth
    const bevelRad = (absBevel * Math.PI) / 180;
    const effectiveDepth = sawT / Math.max(Math.cos(bevelRad), 1e-4);
    const exceedsSquare = effectiveDepth > prefs.bladeDepthSquareCap + EPS;
    const exceedsBevel =
      absBevel > ANGLED_MITER_MIN_DEG && effectiveDepth > prefs.bladeDepthBevelCap + EPS;
    if (exceedsSquare || exceedsBevel) {
      const cap =
        exceedsBevel && !exceedsSquare
          ? prefs.bladeDepthBevelCap
          : prefs.bladeDepthSquareCap;
      emit(
        lineNumber,
        'crosscut-exceeds-blade-depth',
        'tool-capacity',
        'warning',
        `Vertical cut depth (${formatInches(effectiveDepth)}) exceeds configured single-pass saw blade capacity (${formatInches(cap)}).`,
        'Roll 180° for a two-pass cut, or use a 12" saw or handsaw.',
      );
    }
  };

  const checkThinWalls = (
    lineNumber: number,
    kind: 'dado' | 'groove' | 'cutout',
    walls: ReadonlyArray<{ label: string; thickness: number }>,
  ): void => {
    let thinnest: { label: string; thickness: number } | null = null;
    for (const wall of walls) {
      if (wall.thickness > WALL_EPS && wall.thickness < THIN_REMAINING_WALL_MIN - EPS) {
        if (!thinnest || wall.thickness < thinnest.thickness) {
          thinnest = wall;
        }
      }
    }
    if (thinnest) {
      // Rule 13: thin-remaining-wall
      emit(
        lineNumber,
        'thin-remaining-wall',
        'structural',
        'warning',
        `Thin remaining ${thinnest.label} wall (${formatInches(thinnest.thickness)}) beside ${kind} is prone to splitting or tearout.`,
        'Shift the cut ≥ 3/8"–1/2" from the edge/end, or convert to an open rabbet/notch at 0".',
      );
    }
  };

  for (const ev of events) {
    switch (ev.kind) {
      case 'stock': {
        stockMaterialByIndex.set(ev.stockIndex, ev.material ?? 'lumber');
        break;
      }

      case 'stock-summary': {
        stockSummaries.push(ev);
        break;
      }

      case 'trim': {
        trimmedStocks.add(ev.stockIndex);

        // Propagate long-rip lineage across in-place trims
        const parentRip = originRipByKey.get(ev.pieceKey);
        if (parentRip) {
          originRipByKey.set(ev.outKey, parentRip);
        }

        checkMiterAndBevel(ev.lineNumber, ev.miterDeg, ev.bevelDeg, true);
        checkCrosscutCapacity(
          ev.lineNumber,
          ev.miterDeg,
          ev.bevelDeg,
          ev.sawT,
          ev.sawW,
          isPlywoodStock(ev.stockIndex),
          ev.distance < -EPS ? ev.offcutLength : undefined,
        );

        // Rule 12: acute-wedge-offcut
        if (Math.abs(ev.miterDeg) > ACUTE_WEDGE_MITER_DEG + EPS) {
          emit(
            ev.lineNumber,
            'acute-wedge-offcut',
            'safety',
            'warning',
            `Steep trim miter (${formatAngle(Math.abs(ev.miterDeg))}) creates a sharp wedge offcut that can snag and launch on a miter saw.`,
            'Clamp firmly and wait for the blade to stop completely before raising, or cut with a sled/handsaw.',
          );
        } else if (
          ev.distance < -EPS &&
          ev.offcutLength > EPS &&
          ev.offcutLength < DOG_EAR_TINY_OFFCUT_MAX - EPS
        ) {
          emit(
            ev.lineNumber,
            'acute-wedge-offcut',
            'safety',
            'info',
            `Small dog-ear chamfer offcut (${formatInches(ev.offcutLength)}) can snag or launch on a miter saw.`,
            'Clamp the workpiece securely and let the blade stop before raising, or cut small chamfers by hand/jigsaw.',
          );
        }
        break;
      }

      case 'crosscut': {
        checkMiterAndBevel(ev.lineNumber, ev.miterDeg, ev.bevelDeg, true);
        checkCrosscutCapacity(
          ev.lineNumber,
          ev.miterDeg,
          ev.bevelDeg,
          ev.sawT,
          ev.sawW,
          isPlywoodStock(ev.stockIndex),
        );

        // Rule 9: tiny-crosscut-piece
        const isAngled =
          Math.abs(ev.miterDeg) > TINY_CROSSCUT_ANGLED_DEG + EPS ||
          Math.abs(ev.bevelDeg) > TINY_CROSSCUT_ANGLED_DEG + EPS;
        const minSafeLen = isAngled
          ? prefs.tinyCrosscutAngledMin
          : prefs.tinyCrosscutSquareMin;
        const shortest = Math.min(ev.partALength, ev.partBLength);
        if (minSafeLen > EPS && shortest < minSafeLen - EPS) {
          emit(
            ev.lineNumber,
            'tiny-crosscut-piece',
            'safety',
            'warning',
            `Short crosscut piece (${formatInches(shortest)}) is a pinch/kickback and hand-proximity hazard (safe minimum: ${formatInches(minSafeLen)}${isAngled ? ' for angled cuts' : ''}).`,
            'Use a hold-down clamp and sacrificial fence, or use "trim" when removing end waste.',
          );
        }

        // Rule 17: rip-long-stock-first (skipped for plywood — full-sheet breakdown rips are normal)
        const parentRip = !isPlywoodStock(ev.stockIndex)
          ? originRipByKey.get(ev.pieceKey)
          : undefined;
        if (parentRip) {
          originRipByKey.set(ev.outAKey, parentRip);
          originRipByKey.set(ev.outBKey, parentRip);
          let shortLen: number | null = null;
          if (!ev.partADiscarded && ev.partALength <= RIP_SHORT_CROSSCUT_MAX + EPS) {
            shortLen = ev.partALength;
          } else if (!ev.partBDiscarded && ev.partBLength <= RIP_SHORT_CROSSCUT_MAX + EPS) {
            shortLen = ev.partBLength;
          } else if (
            ev.partADiscarded &&
            ev.partBDiscarded &&
            ev.distance <= RIP_SHORT_CROSSCUT_MAX + EPS
          ) {
            shortLen = ev.distance;
          }
          if (shortLen !== null && !warnedRipLines.has(parentRip.lineNumber)) {
            warnedRipLines.add(parentRip.lineNumber);
            emit(
              parentRip.lineNumber,
              'rip-long-stock-first',
              'practice',
              'info',
              `Ripping long ${formatInches(parentRip.sawL)} stock before crosscutting shorter parts (${formatInches(shortLen)}) exaggerates bow and crook.`,
              'In the shop, rough-crosscut blanks ~2" oversized before ripping to final width.',
            );
          }
        }
        break;
      }

      case 'rip': {
        checkMiterAndBevel(ev.lineNumber, 0, ev.bevelDeg, false);

        // Rule 10: thin-rip-sliver
        const narrowest = Math.min(ev.partAWidth, ev.partBWidth);
        if (prefs.thinRipSliverMin > EPS && narrowest < prefs.thinRipSliverMin - EPS) {
          emit(
            ev.lineNumber,
            'thin-rip-sliver',
            'safety',
            'warning',
            `Thin rip sliver (${formatInches(narrowest)}, below ${formatInches(prefs.thinRipSliverMin)} minimum) can drop into the throat plate or pinch between blade and fence.`,
            'Keep the thin offcut outside the blade, use a zero-clearance insert + thin-rip jig, or choose narrower stock.',
          );
        }

        // Rule 11: resaw-tall-stock
        if ((ev.rollDeg === 90 || ev.rollDeg === 270) && ev.sawT > RESAW_TALL_STOCK_MAX + EPS) {
          emit(
            ev.lineNumber,
            'resaw-tall-stock',
            'safety',
            'warning',
            `Resawing tall stock on edge (${formatInches(ev.sawT)} high) risks binding/kickback and exceeds single-pass rip depth.`,
            'Use a bandsaw, make two opposing passes with "roll 180", or start from thinner S4S stock.',
          );
        }

        // Track long-stock rip lineage for Rule 17 (lumber only)
        if (!isPlywoodStock(ev.stockIndex)) {
          if (ev.sawL >= RIP_LONG_STOCK_MIN - EPS) {
            originRipByKey.set(ev.outAKey, ev);
            originRipByKey.set(ev.outBKey, ev);
          } else {
            const parentRip = originRipByKey.get(ev.pieceKey);
            if (parentRip) {
              originRipByKey.set(ev.outAKey, parentRip);
              originRipByKey.set(ev.outBKey, parentRip);
            }
          }
        }
        break;
      }

      case 'dado': {
        checkMiterAndBevel(ev.lineNumber, ev.miterDeg, 0, false);

        // Rule 7: joinery-exceeds-router-depth
        if (!ev.isThrough && ev.effectiveDepth > prefs.routerDepthCap + EPS) {
          emit(
            ev.lineNumber,
            'joinery-exceeds-router-depth',
            'tool-capacity',
            'warning',
            `Dado depth (${formatInches(ev.effectiveDepth)}) exceeds configured router plunge depth (${formatInches(prefs.routerDepthCap)}).`,
            'Cut in ≤ 1/4" passes with a plunge router or table saw, work from both faces ("roll 180"), or reduce depth.',
          );
        }

        // Rule 13: thin-remaining-wall
        checkThinWalls(ev.lineNumber, 'dado', [
          { label: 'left end', thickness: ev.leftWall },
          { label: 'right end', thickness: ev.rightWall },
        ]);

        // Rule 14: joinery-exceeds-third-depth
        if (!ev.isThrough && ev.sawT > EPS) {
          const pct = Math.round((ev.effectiveDepth / ev.sawT) * 100);
          const isNarrowHousing = ev.width <= NARROW_DADO_WIDTH_RATIO * ev.sawT + EPS;
          if (ev.effectiveDepth > HALF_LAP_MAX_DEPTH_RATIO * ev.sawT + EPS) {
            emit(
              ev.lineNumber,
              'joinery-exceeds-third-depth',
              'structural',
              'warning',
              `Dado depth (${formatInches(ev.effectiveDepth)}, ${pct}% of ${formatInches(ev.sawT)} thickness) removes over half the board thickness and severely weakens the piece.`,
              `Reduce depth to ≤ 1/2 of stock thickness (${formatInches(ev.sawT / 2)}).`,
            );
          } else if (isNarrowHousing && ev.effectiveDepth > THIRD_DEPTH_RATIO * ev.sawT + EPS) {
            emit(
              ev.lineNumber,
              'joinery-exceeds-third-depth',
              'structural',
              'warning',
              `Housing dado depth (${formatInches(ev.effectiveDepth)}, ${pct}% of ${formatInches(ev.sawT)} thickness) exceeds the 1/3 thickness rule in solid wood.`,
              `Keep housing dados ≤ 1/3 of stock thickness (${formatInches(ev.sawT / 3)}) to prevent weakening and cupping.`,
            );
          }
        }

        // Record for Rule 15 (dado-severs-groove-lip)
        const faceKey = `${ev.pieceGroupId}@${ev.rollDeg}`;
        const list = dadosByPieceFace.get(faceKey);
        if (list) list.push(ev);
        else dadosByPieceFace.set(faceKey, [ev]);
        break;
      }

      case 'groove': {
        // Rule 7: joinery-exceeds-router-depth
        if (!ev.isThrough && ev.effectiveDepth > prefs.routerDepthCap + EPS) {
          emit(
            ev.lineNumber,
            'joinery-exceeds-router-depth',
            'tool-capacity',
            'warning',
            `Groove depth (${formatInches(ev.effectiveDepth)}) exceeds configured router plunge depth (${formatInches(prefs.routerDepthCap)}).`,
            'Cut in ≤ 1/4" passes with a plunge router or table saw, or reduce groove depth.',
          );
        }

        // Rule 13: thin-remaining-wall
        checkThinWalls(ev.lineNumber, 'groove', [
          { label: 'back edge', thickness: ev.backWall },
          { label: 'front edge', thickness: ev.frontWall },
        ]);

        // Rule 14: joinery-exceeds-third-depth
        if (!ev.isThrough && ev.sawT > EPS) {
          const pct = Math.round((ev.effectiveDepth / ev.sawT) * 100);
          if (ev.effectiveDepth > HALF_LAP_MAX_DEPTH_RATIO * ev.sawT + EPS) {
            emit(
              ev.lineNumber,
              'joinery-exceeds-third-depth',
              'structural',
              'warning',
              `Groove depth (${formatInches(ev.effectiveDepth)}, ${pct}% of ${formatInches(ev.sawT)} thickness) removes over half the board thickness and severely weakens the piece.`,
              `Keep grooves ≤ 1/3 of stock thickness (${formatInches(ev.sawT / 3)}).`,
            );
          } else if (ev.effectiveDepth > THIRD_DEPTH_RATIO * ev.sawT + EPS) {
            emit(
              ev.lineNumber,
              'joinery-exceeds-third-depth',
              'structural',
              'warning',
              `Groove depth (${formatInches(ev.effectiveDepth)}, ${pct}% of ${formatInches(ev.sawT)} thickness) exceeds the 1/3 thickness rule in solid wood.`,
              `Keep grooves ≤ 1/3 of stock thickness (${formatInches(ev.sawT / 3)}) to prevent weakening and cupping.`,
            );
          }
        }

        // Record for Rule 15 (dado-severs-groove-lip)
        const faceKey = `${ev.pieceGroupId}@${ev.rollDeg}`;
        const list = groovesByPieceFace.get(faceKey);
        if (list) list.push(ev);
        else groovesByPieceFace.set(faceKey, [ev]);
        break;
      }

      case 'cutout': {
        const touchesEnd = ev.leftWall <= WALL_EPS || ev.rightWall <= WALL_EPS;
        const hasBothZCheeks = ev.backWall > WALL_EPS && ev.frontWall > WALL_EPS;
        const isEnclosedInterior =
          ev.leftWall > WALL_EPS &&
          ev.rightWall > WALL_EPS &&
          ev.backWall > WALL_EPS &&
          ev.frontWall > WALL_EPS;

        // Rule 6: end-grain-deep-slot
        if (
          touchesEnd &&
          hasBothZCheeks &&
          (ev.dx > END_GRAIN_SLOT_LEN_CAP + EPS ||
            ev.effectiveDepth > END_GRAIN_SLOT_DEPTH_CAP + EPS)
        ) {
          emit(
            ev.lineNumber,
            'end-grain-deep-slot',
            'safety',
            'warning',
            `Deep end-grain slot (${formatInches(ev.dx)} long × ${formatInches(ev.effectiveDepth)} deep) exceeds beginner tools and is a severe table-saw kickback hazard.`,
            'Use a bandsaw with a tenoning jig, thinner stock, or redesign as a half-lap ("dado").',
          );
        }

        // Rule 7: joinery-exceeds-router-depth
        if (!ev.isThrough && ev.effectiveDepth > prefs.routerDepthCap + EPS) {
          emit(
            ev.lineNumber,
            'joinery-exceeds-router-depth',
            'tool-capacity',
            'warning',
            `Pocket cutout depth (${formatInches(ev.effectiveDepth)}) exceeds configured router plunge depth (${formatInches(prefs.routerDepthCap)}).`,
            'Cut in ≤ 1/4" passes with a plunge router and chisel, work from both faces ("roll 180"), or reduce depth.',
          );
        } else if (ev.isThrough && ev.effectiveDepth > THROUGH_CUTOUT_DEPTH_CAP + EPS) {
          emit(
            ev.lineNumber,
            'joinery-exceeds-router-depth',
            'tool-capacity',
            'warning',
            `Through-cutout depth (${formatInches(ev.effectiveDepth)}) exceeds typical jigsaw / router reach (2 1/4").`,
            'Use a bandsaw, handsaw, or make two opposing passes with "roll 180".',
          );
        }

        // Rule 8: interior-cutout-corners
        if (isEnclosedInterior) {
          emit(
            ev.lineNumber,
            'interior-cutout-corners',
            'tool-capacity',
            'info',
            'Enclosed interior cutout requires a plunge start (jigsaw or plunge router), and rotary bits leave rounded inner corners.',
            'Drill starter holes inside the corners for a jigsaw and square corners with a chisel for square tenons.',
          );
        }

        // Rule 13: thin-remaining-wall
        checkThinWalls(ev.lineNumber, 'cutout', [
          { label: 'left end', thickness: ev.leftWall },
          { label: 'right end', thickness: ev.rightWall },
          { label: 'back edge', thickness: ev.backWall },
          { label: 'front edge', thickness: ev.frontWall },
        ]);

        // Rule 14: joinery-exceeds-third-depth (any non-through pocket > 55% of sawT)
        if (
          !ev.isThrough &&
          ev.sawT > EPS &&
          ev.effectiveDepth > HALF_LAP_MAX_DEPTH_RATIO * ev.sawT + EPS
        ) {
          const pct = Math.round((ev.effectiveDepth / ev.sawT) * 100);
          emit(
            ev.lineNumber,
            'joinery-exceeds-third-depth',
            'structural',
            'warning',
            `Cutout pocket depth (${formatInches(ev.effectiveDepth)}, ${pct}% of ${formatInches(ev.sawT)} thickness) removes over half the board thickness and weakens the piece.`,
            `Reduce pocket depth to ≤ 1/2 of stock thickness (${formatInches(ev.sawT / 2)}).`,
          );
        }
        break;
      }
    }
  }

  // Rule 15: dado-severs-groove-lip
  for (const [faceKey, grooves] of groovesByPieceFace.entries()) {
    const dados = dadosByPieceFace.get(faceKey);
    if (!dados || dados.length === 0) continue;

    for (const groove of grooves) {
      const nearBack =
        groove.backWall > WALL_EPS && groove.backWall < NEAR_EDGE_GROOVE_MAX - EPS;
      const nearFront =
        groove.frontWall > WALL_EPS && groove.frontWall < NEAR_EDGE_GROOVE_MAX - EPS;
      if (!nearBack && !nearFront) continue;

      const lipWidth = nearBack && nearFront
        ? Math.min(groove.backWall, groove.frontWall)
        : nearBack
          ? groove.backWall
          : groove.frontWall;

      const severingDados = dados.filter(
        (d) => d.effectiveDepth >= groove.effectiveDepth - DADO_SEVERS_GROOVE_TOL - EPS,
      );
      if (severingDados.length > 0) {
        const lineList = severingDados.map((d) => `L${d.lineNumber}`).join(', ');
        const maxDadoDepth = Math.max(...severingDados.map((d) => d.effectiveDepth));
        emit(
          groove.lineNumber,
          'dado-severs-groove-lip',
          'structural',
          'warning',
          `Full-width dado (${lineList}, ${formatInches(maxDadoDepth)} deep) severs the ${formatInches(lipWidth)} retaining lip of this near-edge groove and exposes rear notches.`,
          'Use a stopped dado, make the dado shallower than the groove, or switch to a rear edge rabbet (0" from edge).',
        );
      }
    }
  }

  // Rule 16: no-end-trim-margin (skipped for plywood — factory sheet edges are already square)
  for (const summary of stockSummaries) {
    if (
      !isPlywoodStock(summary.stockIndex) &&
      summary.hasKeptParts &&
      summary.stockLength >= STANDARD_LONG_STOCK_MIN - EPS &&
      !trimmedStocks.has(summary.stockIndex) &&
      summary.unusedLength < END_TRIM_MARGIN_MIN - EPS
    ) {
      emit(
        summary.lineNumber,
        'no-end-trim-margin',
        'practice',
        'warning',
        `Full ${formatInches(summary.stockLength)} stock leaves only ${formatInches(summary.unusedLength)} unused with no end "trim" — factory ends are rarely square or check-free.`,
        'Leave ≥ 1/2" (1/4" per end) for squaring trims, add "trim left 1/4"", or step up to a longer board.',
      );
    }
  }

  return diagnostics;
}
