/**
 * US S4S nominal-to-actual dimensional lumber table (1x2–6x6)
 * and custom TxW cross-section parser.
 */

import type { StockProfile } from '../types.ts';
import { formatInches, isExactFractionInch, parseLength } from './units.ts';

export const DEFAULT_PLYWOOD_SHEET_WIDTH = 48; // 4' (Z)
export const DEFAULT_PLYWOOD_SHEET_LENGTH = 96; // 8' (X, face grain)

export interface NominalDimensions {
  thickness: number;
  width: number;
}

/**
 * Complete US S4S nominal-to-actual lumber table (inches).
 * Thickness maps to stock +Y; width maps to stock +Z.
 */
export const NOMINAL_LUMBER_TABLE: Readonly<Record<string, NominalDimensions>> = Object.freeze({
  '1x2': { thickness: 0.75, width: 1.5 },
  '1x3': { thickness: 0.75, width: 2.5 },
  '1x4': { thickness: 0.75, width: 3.5 },
  '1x6': { thickness: 0.75, width: 5.5 },
  '1x8': { thickness: 0.75, width: 7.25 },
  '1x10': { thickness: 0.75, width: 9.25 },
  '1x12': { thickness: 0.75, width: 11.25 },

  '2x2': { thickness: 1.5, width: 1.5 },
  '2x3': { thickness: 1.5, width: 2.5 },
  '2x4': { thickness: 1.5, width: 3.5 },
  '2x6': { thickness: 1.5, width: 5.5 },
  '2x8': { thickness: 1.5, width: 7.25 },
  '2x10': { thickness: 1.5, width: 9.25 },
  '2x12': { thickness: 1.5, width: 11.25 },

  '4x4': { thickness: 3.5, width: 3.5 },
  '4x6': { thickness: 3.5, width: 5.5 },
  '6x6': { thickness: 5.5, width: 5.5 },
});

/**
 * Look up a nominal lumber size (case-insensitive, e.g. "2x4" or "2X4").
 */
export function lookupNominalLumber(label: string): StockProfile | null {
  const key = label.trim().toLowerCase().replace('×', 'x');
  const dims = NOMINAL_LUMBER_TABLE[key];
  if (!dims) {
    return null;
  }
  return {
    label: key,
    thickness: dims.thickness,
    width: dims.width,
    isNominal: true,
  };
}

/**
 * Parse either a US nominal size (`2x4`, `1x6`, `4x4`, `6x6`, ...)
 * or a custom rectangular `<thickness>x<width>` specification (e.g. `1.25"x4.5"`, `3/4"x5-1/2"`).
 */
export function parseStockProfile(spec: string): StockProfile {
  const trimmed = spec.trim();
  if (!trimmed) {
    throw new Error('Empty stock profile');
  }

  // 1. Check nominal table first (exact match without quotes/units)
  const nominal = lookupNominalLumber(trimmed);
  if (nominal) {
    return nominal;
  }

  // 2. Parse custom TxW cross-section
  const parts = trimmed.split(/[xX×]/);
  if (parts.length !== 2) {
    throw new Error(
      `Invalid stock profile "${spec}": expected nominal size (e.g. 2x4) or custom TxW (e.g. 1.25"x4.5")`,
    );
  }

  const [tRaw, wRaw] = parts;
  if (!tRaw.trim() || !wRaw.trim()) {
    throw new Error(`Invalid stock profile "${spec}": missing thickness or width`);
  }

  let thickness: number;
  let width: number;
  try {
    thickness = parseLength(tRaw);
    width = parseLength(wRaw);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid stock profile "${spec}": ${reason}`);
  }

  if (thickness <= 0 || width <= 0) {
    throw new Error(`Invalid stock profile "${spec}": thickness and width must be positive`);
  }

  return {
    label: trimmed,
    thickness,
    width,
    isNominal: false,
  };
}

/**
 * Formats plywood thickness cleanly, preserving 1/32" nominal structural plywood
 * fractions (e.g. 23/32", 15/32", 19/32") as well as 1/4", 1/2", 3/4".
 */
export function formatPlywoodThickness(thickness: number): string {
  if (isExactFractionInch(thickness, 32, 5e-4)) {
    return formatInches(thickness, 32);
  }
  const rounded = Math.round(thickness * 10000) / 10000;
  return `${rounded}"`;
}

/**
 * Parses a plywood sheet size token `<W>x<L>` (e.g. `4'x8'`, `2'x4'`, `5'x5'`, `24"x48"`).
 * First dimension is sheetWidth (Z), second dimension is sheetLength (X, face grain).
 */
export function parseSheetSize(spec: string): { width: number; length: number } {
  const trimmed = spec.trim();
  const parts = trimmed.split(/[xX×]/);
  if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) {
    throw new Error(
      `Invalid plywood sheet size "${spec}": expected <W>x<L> (e.g. 4'x8', 2'x4', 24"x48")`,
    );
  }

  let width: number;
  let length: number;
  try {
    width = parseLength(parts[0]);
    length = parseLength(parts[1]);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid plywood sheet size "${spec}": ${reason}`);
  }

  if (width <= 0 || length <= 0) {
    throw new Error(
      `Invalid plywood sheet size "${spec}": width and length must be positive`,
    );
  }

  return { width, length };
}

/**
 * Constructs an exact-thickness plywood StockProfile (no hidden nominal shrinkage).
 */
export function createPlywoodProfile(
  thickness: number,
  sheetWidth: number = DEFAULT_PLYWOOD_SHEET_WIDTH,
): StockProfile {
  if (!Number.isFinite(thickness) || thickness <= 0) {
    throw new Error(`Plywood thickness must be positive (got ${thickness}")`);
  }
  if (!Number.isFinite(sheetWidth) || sheetWidth <= 0) {
    throw new Error(`Plywood sheet width must be positive (got ${sheetWidth}")`);
  }
  return {
    label: `${formatPlywoodThickness(thickness)} plywood`,
    thickness,
    width: sheetWidth,
    isNominal: false,
    material: 'plywood',
  };
}
