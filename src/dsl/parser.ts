/**
 * Cut DSL Tokenizer, AST Parser, and Static Active-Piece Checker (Section 3.3 & 3.5).
 *
 * Supported commands:
 *   stock <nominal | TxW> [<length>] [as <name>]
 *   select <name>
 *   roll [<deg>]
 *   trim <left|right> <dist> [miter <deg>] [bevel <deg>]
 *   crosscut <dist> [from left|right] [miter <deg>] [bevel <deg>] -> <outA>, <outB>
 *   rip <width> [from front|back] [bevel <deg>] -> <outA>, <outB>
 */

import type { Diagnostic, StockProfile } from '../types.ts';
import { parseStockProfile } from './lumber.ts';
import { parseAngle, parseLength } from './units.ts';

export type OutputBinding =
  | { kind: 'active'; active: true }
  | { kind: 'discard'; name: string; active: boolean }
  | { kind: 'part'; name: string; active: boolean };

export interface StockStatement {
  kind: 'stock';
  lineNumber: number;
  profile: StockProfile;
  length: number;
  name?: string;
}

export interface SelectStatement {
  kind: 'select';
  lineNumber: number;
  name: string;
}

export interface RollStatement {
  kind: 'roll';
  lineNumber: number;
  deg: number;
}

export interface TrimStatement {
  kind: 'trim';
  lineNumber: number;
  end: 'left' | 'right';
  distance: number;
  miterDeg: number;
  bevelDeg: number;
}

export interface CrosscutStatement {
  kind: 'crosscut';
  lineNumber: number;
  distance: number;
  from: 'left' | 'right';
  miterDeg: number;
  bevelDeg: number;
  outA: OutputBinding;
  outB: OutputBinding;
}

export interface RipStatement {
  kind: 'rip';
  lineNumber: number;
  width: number;
  from: 'front' | 'back';
  bevelDeg: number;
  outA: OutputBinding;
  outB: OutputBinding;
}

export type DslStatement =
  | StockStatement
  | SelectStatement
  | RollStatement
  | TrimStatement
  | CrosscutStatement
  | RipStatement;

export interface ParseScriptResult {
  statements: DslStatement[];
  diagnostics: Diagnostic[];
}

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_KEYWORDS = new Set([
  'stock',
  'select',
  'roll',
  'trim',
  'crosscut',
  'rip',
  'from',
  'miter',
  'bevel',
  'as',
]);

export function isDiscardedName(name: string): boolean {
  return name === '_' || name.startsWith('_');
}

function stripComment(line: string): string {
  const hashIdx = line.indexOf('#');
  return (hashIdx === -1 ? line : line.slice(0, hashIdx)).trim();
}

function validateIdentifier(raw: string, context: string): string {
  const name = raw.trim();
  if (!IDENT_RE.test(name)) {
    throw new Error(`Invalid ${context} "${raw}": must start with a letter or '_' and contain only letters, digits, or '_'`);
  }
  if (RESERVED_KEYWORDS.has(name.toLowerCase())) {
    throw new Error(`Invalid ${context} "${name}": reserved keyword`);
  }
  return name;
}

function parseOutputBinding(raw: string): OutputBinding {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Missing output target after "->"');
  }
  if (trimmed === '@') {
    return { kind: 'active', active: true };
  }
  if (trimmed.startsWith('@')) {
    const rest = trimmed.slice(1);
    if (rest === '_') {
      throw new Error(
        `Invalid output target "@_": use '@' for an anonymous active piece, or '@_name' for a discarded named active piece`,
      );
    }
    if (!IDENT_RE.test(rest)) {
      throw new Error(
        `Invalid active output target "${trimmed}": expected '@' or '@<name>' where <name> starts with a letter or '_' and contains only letters, digits, or '_'`,
      );
    }
    const name = validateIdentifier(rest, 'active output name');
    if (isDiscardedName(name)) {
      return { kind: 'discard', name, active: true };
    }
    return { kind: 'part', name, active: true };
  }
  const name = validateIdentifier(trimmed, 'output name');
  if (isDiscardedName(name)) {
    return { kind: 'discard', name, active: false };
  }
  return { kind: 'part', name, active: false };
}

function parseOutputPair(rhs: string): [OutputBinding, OutputBinding] {
  const parts = rhs.split(',');
  if (parts.length !== 2) {
    throw new Error('Expected exactly two comma-separated outputs after "->" (e.g. "-> leg, @")');
  }
  return [parseOutputBinding(parts[0]), parseOutputBinding(parts[1])];
}

/**
 * Consume an angle argument from `tokens` starting at index `idx`.
 * Supports `15`, `-15°`, `15deg`, or two tokens `15 deg`.
 */
function consumeAngleArg(tokens: string[], idx: number, clauseName: string): { deg: number; nextIdx: number } {
  if (idx >= tokens.length) {
    throw new Error(`Expected angle after "${clauseName}"`);
  }
  let raw = tokens[idx];
  let nextIdx = idx + 1;
  if (nextIdx < tokens.length && tokens[nextIdx].toLowerCase() === 'deg') {
    raw = `${raw}deg`;
    nextIdx += 1;
  }
  return { deg: parseAngle(raw), nextIdx };
}

export const DEFAULT_STOCK_LENGTH = 96; // 8'

function parseStockLine(tokens: string[], lineNumber: number): StockStatement {
  // stock <profile> [<length...>] [as <name>]
  if (tokens.length < 2) {
    throw new Error('Syntax: stock <profile> [<length>] [as <name>]');
  }

  const profile = parseStockProfile(tokens[1]);
  let endIdx = tokens.length;
  let name: string | undefined;

  // Check for optional `as <name>` clause
  const asIdx = tokens.findIndex((t, i) => i >= 2 && t.toLowerCase() === 'as');
  if (asIdx !== -1) {
    if (asIdx !== tokens.length - 2) {
      throw new Error('Expected a single part name after "as"');
    }
    name = validateIdentifier(tokens[asIdx + 1], 'part name');
    endIdx = asIdx;
  }

  const lengthTokens = tokens.slice(2, endIdx);
  let length: number;
  if (lengthTokens.length === 0) {
    length = DEFAULT_STOCK_LENGTH;
  } else {
    length = parseLength(lengthTokens.join(' '));
    if (length <= 0) {
      throw new Error(`Stock length must be positive (got ${length}")`);
    }
  }

  return {
    kind: 'stock',
    lineNumber,
    profile,
    length,
    name,
  };
}

function parseSelectLine(tokens: string[], lineNumber: number): SelectStatement {
  if (tokens.length !== 2) {
    throw new Error('Syntax: select <name>');
  }
  const raw = tokens[1];
  if (raw === '@' || raw === '_') {
    throw new Error(`Cannot select "${raw}"; provide a named part`);
  }
  const name = validateIdentifier(raw, 'part name');
  return {
    kind: 'select',
    lineNumber,
    name,
  };
}

function parseRollLine(tokens: string[], lineNumber: number): RollStatement {
  // roll [<deg>]   (default 90°; accepts integer multiples of 90° with optional ° / deg suffix)
  if (tokens.length === 1) {
    return {
      kind: 'roll',
      lineNumber,
      deg: 90,
    };
  }

  let raw: string;
  if (tokens.length === 2) {
    raw = tokens[1];
  } else if (tokens.length === 3 && tokens[2].toLowerCase() === 'deg') {
    raw = `${tokens[1]}deg`;
  } else {
    throw new Error('Syntax: roll [<deg>]');
  }

  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(?:°|deg)?$/i.exec(raw.trim());
  if (!match) {
    throw new Error(`Invalid roll angle "${raw}"`);
  }

  const val = Number(match[1]);
  if (!Number.isFinite(val)) {
    throw new Error(`Invalid roll angle "${raw}"`);
  }
  if (!Number.isInteger(val) || val % 90 !== 0) {
    throw new Error(`roll angle must be a multiple of 90° (got ${val}°)`);
  }

  const deg = Object.is(val, -0) || val === 0 ? 0 : val;
  return {
    kind: 'roll',
    lineNumber,
    deg,
  };
}

function parseTrimLine(tokens: string[], lineNumber: number): TrimStatement {
  // trim <left|right> <dist...> [miter <deg>] [bevel <deg>]
  if (tokens.length < 3) {
    throw new Error('Syntax: trim <left|right> <dist> [miter <deg>] [bevel <deg>]');
  }
  const endRaw = tokens[1].toLowerCase();
  if (endRaw !== 'left' && endRaw !== 'right') {
    throw new Error(`Invalid trim end "${tokens[1]}": expected "left" or "right"`);
  }

  let idx = 2;
  const distTokens: string[] = [];
  while (idx < tokens.length) {
    const kw = tokens[idx].toLowerCase();
    if (kw === 'miter' || kw === 'bevel') break;
    distTokens.push(tokens[idx]);
    idx += 1;
  }

  if (distTokens.length === 0) {
    throw new Error('Missing trim distance');
  }
  const distance = parseLength(distTokens.join(' '));

  let miterDeg = 0;
  let bevelDeg = 0;
  let seenMiter = false;
  let seenBevel = false;

  while (idx < tokens.length) {
    const kw = tokens[idx].toLowerCase();
    if (kw === 'miter') {
      if (seenMiter) throw new Error('Duplicate "miter" clause');
      seenMiter = true;
      const parsed = consumeAngleArg(tokens, idx + 1, 'miter');
      miterDeg = parsed.deg;
      idx = parsed.nextIdx;
    } else if (kw === 'bevel') {
      if (seenBevel) throw new Error('Duplicate "bevel" clause');
      seenBevel = true;
      const parsed = consumeAngleArg(tokens, idx + 1, 'bevel');
      bevelDeg = parsed.deg;
      idx = parsed.nextIdx;
    } else {
      throw new Error(`Unexpected token "${tokens[idx]}" in trim command`);
    }
  }

  if (distance < 0 && Math.abs(miterDeg) < 1e-6 && Math.abs(bevelDeg) < 1e-6) {
    throw new Error('Negative trim distance requires a non-zero miter or bevel angle');
  }

  return {
    kind: 'trim',
    lineNumber,
    end: endRaw,
    distance,
    miterDeg,
    bevelDeg,
  };
}

function parseCrosscutLine(rawLine: string, lineNumber: number): CrosscutStatement {
  const arrowParts = rawLine.split('->');
  if (arrowParts.length !== 2) {
    throw new Error('Syntax: crosscut <dist> [from left|right] [miter <deg>] [bevel <deg>] -> <outA>, <outB>');
  }

  const lhsTokens = arrowParts[0].trim().split(/\s+/).filter(Boolean);
  const [outA, outB] = parseOutputPair(arrowParts[1]);

  let idx = 1; // skip "crosscut"
  const distTokens: string[] = [];
  while (idx < lhsTokens.length) {
    const kw = lhsTokens[idx].toLowerCase();
    if (kw === 'from' || kw === 'miter' || kw === 'bevel') break;
    distTokens.push(lhsTokens[idx]);
    idx += 1;
  }

  if (distTokens.length === 0) {
    throw new Error('Missing crosscut distance');
  }
  const distance = parseLength(distTokens.join(' '));
  if (distance <= 0) {
    throw new Error(`Crosscut distance must be positive (got ${distance}")`);
  }

  let from: 'left' | 'right' = 'left';
  let miterDeg = 0;
  let bevelDeg = 0;
  let seenFrom = false;
  let seenMiter = false;
  let seenBevel = false;

  while (idx < lhsTokens.length) {
    const kw = lhsTokens[idx].toLowerCase();
    if (kw === 'from') {
      if (seenFrom) throw new Error('Duplicate "from" clause');
      seenFrom = true;
      const dir = lhsTokens[idx + 1]?.toLowerCase();
      if (dir !== 'left' && dir !== 'right') {
        throw new Error(`Invalid crosscut direction "${lhsTokens[idx + 1] ?? ''}": expected "left" or "right"`);
      }
      from = dir;
      idx += 2;
    } else if (kw === 'miter') {
      if (seenMiter) throw new Error('Duplicate "miter" clause');
      seenMiter = true;
      const parsed = consumeAngleArg(lhsTokens, idx + 1, 'miter');
      miterDeg = parsed.deg;
      idx = parsed.nextIdx;
    } else if (kw === 'bevel') {
      if (seenBevel) throw new Error('Duplicate "bevel" clause');
      seenBevel = true;
      const parsed = consumeAngleArg(lhsTokens, idx + 1, 'bevel');
      bevelDeg = parsed.deg;
      idx = parsed.nextIdx;
    } else {
      throw new Error(`Unexpected token "${lhsTokens[idx]}" in crosscut command`);
    }
  }

  return {
    kind: 'crosscut',
    lineNumber,
    distance,
    from,
    miterDeg,
    bevelDeg,
    outA,
    outB,
  };
}

function parseRipLine(rawLine: string, lineNumber: number): RipStatement {
  const arrowParts = rawLine.split('->');
  if (arrowParts.length !== 2) {
    throw new Error('Syntax: rip <width> [from front|back] [bevel <deg>] -> <outA>, <outB>');
  }

  const lhsTokens = arrowParts[0].trim().split(/\s+/).filter(Boolean);
  const [outA, outB] = parseOutputPair(arrowParts[1]);

  let idx = 1; // skip "rip"
  const widthTokens: string[] = [];
  while (idx < lhsTokens.length) {
    const kw = lhsTokens[idx].toLowerCase();
    if (kw === 'from' || kw === 'bevel') break;
    widthTokens.push(lhsTokens[idx]);
    idx += 1;
  }

  if (widthTokens.length === 0) {
    throw new Error('Missing rip width');
  }
  const width = parseLength(widthTokens.join(' '));
  if (width <= 0) {
    throw new Error(`Rip width must be positive (got ${width}")`);
  }

  let from: 'front' | 'back' = 'front';
  let bevelDeg = 0;
  let seenFrom = false;
  let seenBevel = false;

  while (idx < lhsTokens.length) {
    const kw = lhsTokens[idx].toLowerCase();
    if (kw === 'from') {
      if (seenFrom) throw new Error('Duplicate "from" clause');
      seenFrom = true;
      const dir = lhsTokens[idx + 1]?.toLowerCase();
      if (dir !== 'front' && dir !== 'back') {
        throw new Error(`Invalid rip edge "${lhsTokens[idx + 1] ?? ''}": expected "front" or "back"`);
      }
      from = dir;
      idx += 2;
    } else if (kw === 'bevel') {
      if (seenBevel) throw new Error('Duplicate "bevel" clause');
      seenBevel = true;
      const parsed = consumeAngleArg(lhsTokens, idx + 1, 'bevel');
      bevelDeg = parsed.deg;
      idx = parsed.nextIdx;
    } else {
      throw new Error(`Unexpected token "${lhsTokens[idx]}" in rip command`);
    }
  }

  return {
    kind: 'rip',
    lineNumber,
    width,
    from,
    bevelDeg,
    outA,
    outB,
  };
}

/**
 * Parse a Cut DSL script into AST statements and run static checks:
 * - Double active output (`-> @, @`, `-> @a, @b`, `-> @a, @`, `-> @, @b`)
 * - Calling `trim`/`crosscut`/`rip` with no active piece
 * - Selecting an unknown or already-consumed piece
 * - Duplicate surviving non-`_` part names (including `@name` bindings)
 */
export function parseCutScript(script: string): ParseScriptResult {
  const lines = script.split(/\r?\n/);
  const parsedStatements: DslStatement[] = [];
  const diagnostics: Diagnostic[] = [];

  // Pass 1: Line-by-line syntax parsing (mid-edit resilient)
  for (let i = 0; i < lines.length; i++) {
    const lineNumber = i + 1;
    const cleaned = stripComment(lines[i]);
    if (!cleaned) continue;

    const tokens = cleaned.split(/\s+/);
    const cmd = tokens[0].toLowerCase();

    try {
      let stmt: DslStatement;
      switch (cmd) {
        case 'stock':
          stmt = parseStockLine(tokens, lineNumber);
          break;
        case 'select':
          stmt = parseSelectLine(tokens, lineNumber);
          break;
        case 'roll':
          stmt = parseRollLine(tokens, lineNumber);
          break;
        case 'trim':
          stmt = parseTrimLine(tokens, lineNumber);
          break;
        case 'crosscut':
          stmt = parseCrosscutLine(cleaned, lineNumber);
          break;
        case 'rip':
          stmt = parseRipLine(cleaned, lineNumber);
          break;
        default:
          throw new Error(`Unknown command "${tokens[0]}" (expected stock, select, roll, trim, crosscut, or rip)`);
      }
      parsedStatements.push(stmt);
    } catch (err) {
      diagnostics.push({
        lineNumber,
        severity: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Pass 2: Static active-piece tracking, select validation, and duplicate-name checks
  const validStatements: DslStatement[] = [];
  let hasActive = false;
  let activeName: string | null = null;
  let clearedBySplit = false;
  const liveParts = new Map<string, number>(); // live non-`_` named pieces -> defining line
  const liveDiscards = new Set<string>(); // live `_prefix` named pieces (selectable if named, no dup error)
  const consumedParts = new Set<string>();

  for (const stmt of parsedStatements) {
    switch (stmt.kind) {
      case 'stock': {
        if (stmt.name) {
          if (!isDiscardedName(stmt.name)) {
            const existingLine = liveParts.get(stmt.name);
            if (existingLine !== undefined) {
              diagnostics.push({
                lineNumber: stmt.lineNumber,
                severity: 'error',
                message: `Duplicate part name "${stmt.name}" (already defined on line ${existingLine})`,
              });
              continue;
            }
            liveParts.set(stmt.name, stmt.lineNumber);
            consumedParts.delete(stmt.name);
          } else if (stmt.name !== '_') {
            liveDiscards.add(stmt.name);
          }
          hasActive = true;
          activeName = stmt.name;
        } else {
          hasActive = true;
          activeName = null;
        }
        clearedBySplit = false;
        validStatements.push(stmt);
        break;
      }

      case 'select': {
        const isLive = liveParts.has(stmt.name) || liveDiscards.has(stmt.name);
        if (!isLive) {
          const msg = consumedParts.has(stmt.name)
            ? `Piece "${stmt.name}" was already consumed by an earlier split`
            : `Unknown piece "${stmt.name}"`;
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: msg,
          });
          hasActive = false;
          activeName = null;
          continue;
        }
        hasActive = true;
        activeName = stmt.name;
        clearedBySplit = false;
        validStatements.push(stmt);
        break;
      }

      case 'roll': {
        if (!hasActive) {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: clearedBySplit
              ? `roll requires an active piece; previous split did not bind '@' or '@name'`
              : `roll requires an active piece; declare 'stock' or 'select' a piece first`,
          });
          continue;
        }
        // roll preserves active piece in place
        validStatements.push(stmt);
        break;
      }

      case 'trim': {
        if (!hasActive) {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: clearedBySplit
              ? `trim requires an active piece; previous split did not bind '@' or '@name'`
              : `trim requires an active piece; declare 'stock' or 'select' a piece first`,
          });
          continue;
        }
        // trim preserves active piece in place
        validStatements.push(stmt);
        break;
      }

      case 'crosscut':
      case 'rip': {
        if (!hasActive) {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: clearedBySplit
              ? `${stmt.kind} requires an active piece; previous split did not bind '@' or '@name'`
              : `${stmt.kind} requires an active piece; declare 'stock' or 'select' a piece first`,
          });
          continue;
        }

        // Reject binding active piece (`@` or `@name`) to both outputs
        if (stmt.outA.active && stmt.outB.active) {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: `Cannot bind active piece ('@' / '@name') to both outputs on the same ${stmt.kind}`,
          });
          continue;
        }

        // Reject same non-`_` name for both outputs on the same line
        if (
          stmt.outA.kind === 'part' &&
          stmt.outB.kind === 'part' &&
          stmt.outA.name === stmt.outB.name
        ) {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: `Duplicate part name "${stmt.outA.name}" on both outputs`,
          });
          continue;
        }

        // Check duplicate against other live surviving parts (excluding active piece being consumed)
        let dupError: string | null = null;
        for (const out of [stmt.outA, stmt.outB]) {
          if (out.kind === 'part') {
            const existingLine = liveParts.get(out.name);
            if (existingLine !== undefined && out.name !== activeName) {
              dupError = `Duplicate part name "${out.name}" (already defined on line ${existingLine})`;
              break;
            }
          }
        }
        if (dupError) {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: dupError,
          });
          continue;
        }

        // Consume active named piece
        if (activeName !== null) {
          if (!isDiscardedName(activeName)) {
            liveParts.delete(activeName);
            consumedParts.add(activeName);
          } else {
            liveDiscards.delete(activeName);
          }
        }

        // Register outputs
        for (const out of [stmt.outA, stmt.outB]) {
          if (out.kind === 'part') {
            liveParts.set(out.name, stmt.lineNumber);
            consumedParts.delete(out.name);
          } else if (out.kind === 'discard' && out.name !== '_') {
            liveDiscards.add(out.name);
          }
        }

        // Update active piece binding
        const activeOut = stmt.outA.active
          ? stmt.outA
          : stmt.outB.active
            ? stmt.outB
            : null;
        if (activeOut) {
          hasActive = true;
          activeName = activeOut.kind === 'active' ? null : activeOut.name;
          clearedBySplit = false;
        } else {
          hasActive = false;
          activeName = null;
          clearedBySplit = true;
        }

        validStatements.push(stmt);
        break;
      }
    }
  }

  return { statements: validStatements, diagnostics };
}
