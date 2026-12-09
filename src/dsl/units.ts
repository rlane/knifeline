/**
 * Imperial measurement parser and formatter (feet, inches, fractions, angles).
 * Internal unit is IEEE-754 floating-point inches (and degrees for angles).
 */

export const ANGLE_LIMIT_DEG = 85;

export interface ParseResult<T> {
  ok: true;
  value: T;
}

export interface ParseError {
  ok: false;
  error: string;
}

export type TryParseResult<T> = ParseResult<T> | ParseError;

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

/**
 * Parse a non-negative fraction token like "1/8" or "3/16".
 * Rejects zero denominators.
 */
function parseFractionPart(raw: string): number {
  const parts = raw.split('/');
  if (parts.length !== 2) {
    throw new Error(`Invalid fraction "${raw}"`);
  }
  const [numStr, denStr] = parts;
  if (!/^\d+$/.test(numStr) || !/^\d+$/.test(denStr)) {
    throw new Error(`Invalid fraction "${raw}"`);
  }
  const num = Number(numStr);
  const den = Number(denStr);
  if (den === 0) {
    throw new Error(`Invalid measurement "${raw}": division by zero (zero denominator)`);
  }
  return num / den;
}

/**
 * Parse an unsigned inch expression (after stripping optional trailing `"` or `in`):
 *   - decimal or integer: "32", "3.5", ".5"
 *   - simple fraction: "1/8"
 *   - mixed number: "3 1/2", "3-1/2"
 */
function parseUnsignedInches(raw: string, originalInput: string): number {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`Invalid length "${originalInput}"`);
  }

  // Reject stray quotes or signs inside the inch sub-expression
  if (/['"]/.test(trimmed)) {
    throw new Error(`Invalid length "${originalInput}"`);
  }

  // Case 1: Mixed number with hyphen or whitespace: e.g. "3-1/2" or "3 1/2"
  const mixedMatch = /^(\d+)(?:\s+|-)(\d+\/\d+)$/.exec(trimmed);
  if (mixedMatch) {
    const whole = Number(mixedMatch[1]);
    const frac = parseFractionPart(mixedMatch[2]);
    return whole + frac;
  }

  // Case 2: Standalone fraction: e.g. "1/8"
  if (trimmed.includes('/')) {
    return parseFractionPart(trimmed);
  }

  // Case 3: Integer or decimal: e.g. "32", "3.5", ".5"
  if (/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) {
    return Number(trimmed);
  }

  throw new Error(`Invalid length "${originalInput}"`);
}

/**
 * Parse an imperial length string into inches.
 *
 * Supported formats:
 * - Feet: `8'`, `8.5'`, `-2'`
 * - Inches & decimals: `32"`, `3.5"`, `32`, `12in`
 * - Fractions & mixed numbers: `1/8"`, `3 1/2"`, `3-1/2"`, `-14 1/2"`
 * - Feet + inches: `8' 4 1/2"`, `8'-4 1/2"`, `8' 4"`, `8' 1/2"`
 *
 * Throws an Error on malformed syntax or zero denominator (`1/0"`).
 */
export function parseLength(input: string): number {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Empty length value');
  }

  // Extract optional leading sign
  let sign = 1;
  let body = trimmed;
  if (body.startsWith('-')) {
    sign = -1;
    body = body.slice(1).trimStart();
  } else if (body.startsWith('+')) {
    body = body.slice(1).trimStart();
  }

  if (!body) {
    throw new Error(`Invalid length "${input}"`);
  }

  // Normalize typographic prime/double-prime quotes if present
  body = body.replace(/[′’]/g, "'").replace(/[″“”]/g, '"');

  // Check for feet symbol `'`
  const feetIdx = body.indexOf("'");
  if (feetIdx !== -1) {
    // Reject multiple feet symbols
    if (body.indexOf("'", feetIdx + 1) !== -1) {
      throw new Error(`Invalid length "${input}": multiple feet markers`);
    }

    const feetRaw = body.slice(0, feetIdx).trim();
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(feetRaw)) {
      throw new Error(`Invalid feet value in "${input}"`);
    }
    const feet = Number(feetRaw);

    let rest = body.slice(feetIdx + 1).trim();
    // Allow optional dash separator between feet and inches (e.g. `8'-4 1/2"`, `8'-0"`)
    if (rest.startsWith('-')) {
      rest = rest.slice(1).trim();
    }

    if (!rest) {
      return normalizeZero(sign * feet * 12);
    }

    // Strip optional trailing `"` or `in`
    rest = stripInchSuffix(rest);
    const inches = parseUnsignedInches(rest, input);
    return normalizeZero(sign * (feet * 12 + inches));
  }

  // No feet marker: parse as inches
  const inchBody = stripInchSuffix(body);
  const inches = parseUnsignedInches(inchBody, input);
  return normalizeZero(sign * inches);
}

function stripInchSuffix(s: string): string {
  if (s.endsWith('"')) {
    return s.slice(0, -1).trim();
  }
  if (/in$/i.test(s)) {
    return s.slice(0, -2).trim();
  }
  return s;
}

export function tryParseLength(input: string): TryParseResult<number> {
  try {
    return { ok: true, value: parseLength(input) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Parse an angle string in degrees (`15`, `-15°`, `15deg`, `15 deg`).
 * Validated strictly within (-85°, +85°) to prevent degenerate cuts.
 */
export function parseAngle(input: string): number {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Empty angle value');
  }

  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(?:°|deg)?$/i.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid angle "${input}"`);
  }

  const deg = normalizeZero(Number(match[1]));
  if (!Number.isFinite(deg)) {
    throw new Error(`Invalid angle "${input}"`);
  }
  if (deg <= -ANGLE_LIMIT_DEG || deg >= ANGLE_LIMIT_DEG) {
    throw new Error(
      `Angle ${deg}° is out of range; must be strictly between -${ANGLE_LIMIT_DEG}° and +${ANGLE_LIMIT_DEG}°`,
    );
  }
  return deg;
}

export function tryParseAngle(input: string): TryParseResult<number> {
  try {
    return { ok: true, value: parseAngle(input) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Format an inch value to the nearest fraction (default 1/16").
 * Examples:
 *   0     -> `0"`
 *   3.5   -> `3 1/2"`
 *   0.125 -> `1/8"`
 *   -14.5 -> `-14 1/2"`
 */
export function formatInches(value: number, denominator: number = 16): string {
  if (!Number.isFinite(value)) {
    return '0"';
  }
  const denom = Math.max(1, Math.round(denominator));
  const totalTicks = Math.round(Math.abs(value) * denom);
  if (totalTicks === 0) {
    return '0"';
  }

  const sign = value < 0 ? '-' : '';
  const whole = Math.floor(totalTicks / denom);
  const rem = totalTicks % denom;

  if (rem === 0) {
    return `${sign}${whole}"`;
  }

  const divisor = gcd(rem, denom);
  const num = rem / divisor;
  const den = denom / divisor;

  if (whole === 0) {
    return `${sign}${num}/${den}"`;
  }
  return `${sign}${whole} ${num}/${den}"`;
}

/**
 * Format inches as feet-inches for board headers and BOM entries.
 * Examples:
 *   96    -> `8'-0"`
 *   120   -> `10'-0"`
 *   100.5 -> `8'-4 1/2"`
 */
export function formatFeetInches(inches: number, denominator: number = 16): string {
  if (!Number.isFinite(inches)) {
    return `0'-0"`;
  }
  const denom = Math.max(1, Math.round(denominator));
  const totalTicks = Math.round(Math.abs(inches) * denom);
  if (totalTicks === 0) {
    return `0'-0"`;
  }

  const sign = inches < 0 ? '-' : '';
  const ticksPerFoot = 12 * denom;
  const feet = Math.floor(totalTicks / ticksPerFoot);
  const remTicks = totalTicks % ticksPerFoot;
  const remFormatted = formatInches(remTicks / denom, denom);
  return `${sign}${feet}'-${remFormatted}`;
}

/**
 * Format an inch value to fixed decimal places (default 3, e.g. `37.573"`).
 */
export function formatDecimalInches(value: number, decimals: number = 3): string {
  if (!Number.isFinite(value)) {
    return `${(0).toFixed(decimals)}"`;
  }
  const cleaned = Math.abs(value) < 1e-9 ? 0 : value;
  return `${cleaned.toFixed(decimals)}"`;
}

/**
 * Returns true when `value` lies within `tolerance` of an exact `1/denominator"` multiple.
 */
export function isExactFractionInch(
  value: number,
  denominator: number = 16,
  tolerance: number = 5e-4,
): boolean {
  if (!Number.isFinite(value)) return true;
  const denom = Math.max(1, Math.round(denominator));
  return Math.abs(value - Math.round(value * denom) / denom) <= tolerance;
}

/**
 * Formats an inch length as a primary `1/16"` fraction alongside exact 3-decimal inches,
 * flagging `showDecimal: true` whenever the value is not an exact `1/16"` multiple.
 */
export function formatLengthWithDecimal(
  inches: number,
  denominator: number = 16,
  decimals: number = 3,
): {
  fraction: string;
  decimal: string;
  showDecimal: boolean;
  combined: string;
} {
  const fraction = formatInches(inches, denominator);
  const decimal = formatDecimalInches(inches, decimals);
  const showDecimal = !isExactFractionInch(inches, denominator, 5e-4);
  return {
    fraction,
    decimal,
    showDecimal,
    combined: showDecimal ? `${fraction} (${decimal})` : fraction,
  };
}

/**
 * Format an angle in degrees cleanly (e.g. `15°`, `-15.5°`, `0°`).
 */
export function formatAngle(deg: number): string {
  if (!Number.isFinite(deg) || Math.abs(deg) < 1e-6) {
    return '0°';
  }
  const rounded = Math.round(deg * 100) / 100;
  return `${normalizeZero(rounded)}°`;
}
