/**
 * US S4S nominal-to-actual dimensional lumber table (1x2–6x6)
 * and custom TxW cross-section parser.
 */

import type { StockProfile } from '../types.ts';
import { parseLength } from './units.ts';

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
