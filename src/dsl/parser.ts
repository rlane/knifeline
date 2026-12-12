/**
 * Cut DSL Tokenizer, AST Parser, and Static Active-Piece Checker (Section 3.3 & 3.5).
 *
 * Supported commands:
 *   <name> = <expr>
 *   stock <nominal | TxW> [<length_expr>] [as <name>]
 *   select <name>
 *   roll [<deg_expr>]
 *   trim <left|right> <dist_expr> [miter <deg_expr>] [bevel <deg_expr>]
 *   crosscut <dist_expr> [from left|right] [miter <deg_expr>] [bevel <deg_expr>] [as <nameA>[, <nameB>]]
 *   rip <width_expr> [from front|back] [bevel <deg_expr>] [as <nameA>[, <nameB>]]
 *   dado <pos_expr> width <w_expr> depth <d_expr> [from left|right] [miter <deg_expr>]
 *   groove <pos_expr> width <w_expr> depth <d_expr> [from back|front]
 *   cutout x <x_expr> [from left|right] z <z_expr> [from back|front] size <dx_expr> <dz_expr> [depth <d_expr>]
 */

import type { Diagnostic, StockProfile } from '../types.ts';
import {
  evaluateNumericExpression,
  evaluateNumericExpressionPair,
  evaluateNumericExpressionWithUnit,
  type EvaluatedExpr,
  type ExprVarValue,
  type ExternalVariable,
} from './expr.ts';
import {
  createPlywoodProfile,
  DEFAULT_PLYWOOD_SHEET_LENGTH,
  DEFAULT_PLYWOOD_SHEET_WIDTH,
  parseSheetSize,
  parseStockProfile,
} from './lumber.ts';
import { ANGLE_LIMIT_DEG } from './units.ts';

export interface ParseCutScriptOptions {
  externalVars?: ReadonlyMap<string, ExternalVariable>;
}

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

export interface DadoStatement {
  kind: 'dado';
  lineNumber: number;
  position: number;
  width: number;
  depth: number;
  from: 'left' | 'right';
  miterDeg: number;
}

export interface GrooveStatement {
  kind: 'groove';
  lineNumber: number;
  position: number;
  width: number;
  depth: number;
  from: 'back' | 'front';
}

export interface CutoutStatement {
  kind: 'cutout';
  lineNumber: number;
  x: number;
  xFrom: 'left' | 'right';
  z: number;
  zFrom: 'back' | 'front';
  dx: number;
  dz: number;
  depth?: number;
}

export type DslStatement =
  | StockStatement
  | SelectStatement
  | RollStatement
  | TrimStatement
  | CrosscutStatement
  | RipStatement
  | DadoStatement
  | GrooveStatement
  | CutoutStatement;

export interface ParseScriptResult {
  statements: DslStatement[];
  diagnostics: Diagnostic[];
  variables: Record<string, number>;
}

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_KEYWORDS = new Set([
  'stock',
  'select',
  'roll',
  'trim',
  'crosscut',
  'rip',
  'dado',
  'groove',
  'cutout',
  'from',
  'miter',
  'bevel',
  'as',
  'width',
  'depth',
  'size',
]);
const VAR_RESERVED_KEYWORDS = new Set([
  ...RESERVED_KEYWORDS,
  'left',
  'right',
  'front',
  'back',
]);
const TRIM_STOP_KEYWORDS = new Set(['miter', 'bevel']);
const CROSSCUT_STOP_KEYWORDS = new Set(['from', 'miter', 'bevel']);
const RIP_STOP_KEYWORDS = new Set(['from', 'bevel']);
const DADO_STOP_KEYWORDS = new Set(['width', 'depth', 'from', 'miter']);
const GROOVE_STOP_KEYWORDS = new Set(['width', 'depth', 'from']);
const CUTOUT_HARD_STOP_KEYWORDS = new Set(['from', 'size', 'depth']);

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

function validateVariableName(raw: string): string {
  const name = raw.trim();
  if (!IDENT_RE.test(name)) {
    throw new Error(`Invalid variable name "${raw}": must start with a letter or '_' and contain only letters, digits, or '_'`);
  }
  if (VAR_RESERVED_KEYWORDS.has(name.toLowerCase())) {
    throw new Error(`Invalid variable name "${name}": reserved keyword`);
  }
  return name;
}

const LEGACY_SYNTAX_ERROR =
  'The "->" / "@" syntax has been replaced by "as <name>[, <remainder>]" (the remainder stays active automatically)';

function bindOutputName(raw: string, active: boolean, context: string): OutputBinding {
  const name = validateIdentifier(raw, context);
  if (isDiscardedName(name)) {
    return { kind: 'discard', name, active };
  }
  return { kind: 'part', name, active };
}

/**
 * Splits a `crosscut` or `rip` line at its optional `as` output clause.
 * Rejects legacy `->` / `@` syntax with a migration diagnostic.
 */
function splitAsClause(rawLine: string): { lhs: string; asRhs: string | null } {
  if (rawLine.includes('->') || rawLine.includes('@')) {
    throw new Error(LEGACY_SYNTAX_ERROR);
  }
  const asMatch = /\sas(?=\s|$)/i.exec(rawLine);
  if (!asMatch) {
    return { lhs: rawLine, asRhs: null };
  }
  const lhs = rawLine.slice(0, asMatch.index).trim();
  const asRhs = rawLine.slice(asMatch.index + asMatch[0].length);
  return { lhs, asRhs };
}

/**
 * Parses the optional `as <nameA>[, <nameB>]` clause for `crosscut` and `rip`.
 * Remainder (`outB`) ALWAYS stays active (`active: true`).
 */
function parseAsOutputs(asRhs: string | null): [OutputBinding, OutputBinding] {
  if (asRhs === null) {
    return [
      { kind: 'discard', name: '_', active: false },
      { kind: 'active', active: true },
    ];
  }
  const trimmed = asRhs.trim();
  if (!trimmed) {
    throw new Error('Expected part name after "as" (e.g. "as leg" or "as leg, remainder")');
  }
  const parts = trimmed.split(',');
  if (parts.length > 2) {
    throw new Error('Expected at most two comma-separated names after "as" (e.g. "as part, remainder")');
  }
  const rawA = parts[0].trim();
  if (!rawA) {
    throw new Error('Missing output name before "," after "as"');
  }
  const outA = bindOutputName(rawA, false, 'output name');

  if (parts.length === 1) {
    return [outA, { kind: 'active', active: true }];
  }

  const rawB = parts[1].trim();
  if (!rawB) {
    throw new Error('Missing remainder name after "," in "as" clause');
  }
  const outB = bindOutputName(rawB, true, 'remainder name');
  return [outA, outB];
}

/**
 * Consume expression tokens starting at `startIdx` until a clause keyword in `stopKeywords` or end of tokens.
 */
function consumeExpressionTokens(
  tokens: string[],
  startIdx: number,
  stopKeywords: ReadonlySet<string>,
): { raw: string; nextIdx: number } {
  const parts: string[] = [];
  let idx = startIdx;
  while (idx < tokens.length) {
    if (stopKeywords.has(tokens[idx].toLowerCase())) break;
    parts.push(tokens[idx]);
    idx += 1;
  }
  return { raw: parts.join(' '), nextIdx: idx };
}

/**
 * Evaluate a miter or bevel angle expression and enforce (-ANGLE_LIMIT_DEG, +ANGLE_LIMIT_DEG).
 */
function evaluateCutAngle(raw: string, vars: ReadonlyMap<string, ExprVarValue>): number {
  const deg = evaluateNumericExpression(raw, vars, 'angle');
  if (deg <= -ANGLE_LIMIT_DEG || deg >= ANGLE_LIMIT_DEG) {
    throw new Error(
      `Angle ${deg}° is out of range; must be strictly between -${ANGLE_LIMIT_DEG}° and +${ANGLE_LIMIT_DEG}°`,
    );
  }
  return deg;
}

/**
 * Consume an angle expression argument from `tokens` starting at index `idx`
 * up to the next clause keyword in `stopKeywords`.
 */
function consumeAngleArg(
  tokens: string[],
  idx: number,
  clauseName: string,
  stopKeywords: ReadonlySet<string>,
  vars: ReadonlyMap<string, ExprVarValue>,
): { deg: number; nextIdx: number } {
  const { raw, nextIdx } = consumeExpressionTokens(tokens, idx, stopKeywords);
  if (!raw) {
    throw new Error(`Expected angle after "${clauseName}"`);
  }
  return { deg: evaluateCutAngle(raw, vars), nextIdx };
}

export const DEFAULT_STOCK_LENGTH = 96; // 8'

const SHEET_SIZE_TOKEN_RE = /^[+-]?[\d.].*[xX×]/;

function parsePlywoodStockLine(
  tokens: string[],
  lineNumber: number,
  vars: ReadonlyMap<string, ExprVarValue>,
): StockStatement {
  // stock plywood <thickness_expr> [<W>x<L>] [as <name>]
  let endIdx = tokens.length;
  let name: string | undefined;

  const asIdx = tokens.findIndex((t, i) => i >= 2 && t.toLowerCase() === 'as');
  if (asIdx !== -1) {
    if (asIdx !== tokens.length - 2) {
      throw new Error('Expected a single part name after "as"');
    }
    name = validateIdentifier(tokens[asIdx + 1], 'part name');
    endIdx = asIdx;
  }

  const argTokens = tokens.slice(2, endIdx);
  if (argTokens.length === 0) {
    throw new Error('Syntax: stock plywood <thickness> [<W>x<L>] [as <name>]');
  }

  let sheetWidth = DEFAULT_PLYWOOD_SHEET_WIDTH;
  let sheetLength = DEFAULT_PLYWOOD_SHEET_LENGTH;
  let thicknessTokens = argTokens;

  const lastToken = argTokens[argTokens.length - 1];
  if (SHEET_SIZE_TOKEN_RE.test(lastToken)) {
    if (argTokens.length === 1) {
      throw new Error(
        `Missing plywood thickness before sheet size "${lastToken}" (syntax: stock plywood <thickness> [<W>x<L>] [as <name>])`,
      );
    }
    const parsedSize = parseSheetSize(lastToken);
    sheetWidth = parsedSize.width;
    sheetLength = parsedSize.length;
    thicknessTokens = argTokens.slice(0, -1);
  }

  const thickness = evaluateNumericExpression(
    thicknessTokens.join(' '),
    vars,
    'length',
  );
  if (thickness <= 0) {
    throw new Error(`Plywood thickness must be positive (got ${thickness}")`);
  }

  const profile = createPlywoodProfile(thickness, sheetWidth);
  return {
    kind: 'stock',
    lineNumber,
    profile,
    length: sheetLength,
    name,
  };
}

function parseStockLine(
  tokens: string[],
  lineNumber: number,
  vars: ReadonlyMap<string, ExprVarValue>,
): StockStatement {
  // stock <profile> [<length_expr...>] [as <name>]
  // stock plywood <thickness_expr> [<W>x<L>] [as <name>]
  if (tokens.some((t) => t.includes('->') || t.includes('@'))) {
    throw new Error(LEGACY_SYNTAX_ERROR);
  }
  if (tokens.length < 2) {
    throw new Error('Syntax: stock <profile> [<length>] [as <name>]');
  }

  if (tokens[1].toLowerCase() === 'plywood') {
    return parsePlywoodStockLine(tokens, lineNumber, vars);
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
    length = evaluateNumericExpression(lengthTokens.join(' '), vars, 'length');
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
  if (raw.includes('@') || raw.includes('->')) {
    throw new Error(LEGACY_SYNTAX_ERROR);
  }
  if (raw === '_') {
    throw new Error(`Cannot select "_"; provide a named part`);
  }
  const name = validateIdentifier(raw, 'part name');
  return {
    kind: 'select',
    lineNumber,
    name,
  };
}

function parseRollLine(
  tokens: string[],
  lineNumber: number,
  vars: ReadonlyMap<string, ExprVarValue>,
): RollStatement {
  // roll [<deg_expr>]   (default 90°; accepts integer multiples of 90° with optional ° / deg suffix)
  if (tokens.length === 1) {
    return {
      kind: 'roll',
      lineNumber,
      deg: 90,
    };
  }

  const raw = tokens.slice(1).join(' ');
  const val = evaluateNumericExpression(raw, vars, 'angle');
  const rounded = Math.round(val);
  if (Math.abs(val - rounded) > 1e-9 || rounded % 90 !== 0) {
    throw new Error(`roll angle must be a multiple of 90° (got ${val}°)`);
  }

  const deg = rounded === 0 ? 0 : rounded;
  return {
    kind: 'roll',
    lineNumber,
    deg,
  };
}

function parseTrimLine(
  tokens: string[],
  lineNumber: number,
  vars: ReadonlyMap<string, ExprVarValue>,
): TrimStatement {
  // trim <left|right> <dist_expr...> [miter <deg_expr>] [bevel <deg_expr>]
  if (tokens.length < 3) {
    throw new Error('Syntax: trim <left|right> <dist> [miter <deg>] [bevel <deg>]');
  }
  const endRaw = tokens[1].toLowerCase();
  if (endRaw !== 'left' && endRaw !== 'right') {
    throw new Error(`Invalid trim end "${tokens[1]}": expected "left" or "right"`);
  }

  const { raw: distRaw, nextIdx } = consumeExpressionTokens(tokens, 2, TRIM_STOP_KEYWORDS);
  let idx = nextIdx;

  if (!distRaw) {
    throw new Error('Missing trim distance');
  }
  const distance = evaluateNumericExpression(distRaw, vars, 'length');

  let miterDeg = 0;
  let bevelDeg = 0;
  let seenMiter = false;
  let seenBevel = false;

  while (idx < tokens.length) {
    const kw = tokens[idx].toLowerCase();
    if (kw === 'miter') {
      if (seenMiter) throw new Error('Duplicate "miter" clause');
      seenMiter = true;
      const parsed = consumeAngleArg(tokens, idx + 1, 'miter', TRIM_STOP_KEYWORDS, vars);
      miterDeg = parsed.deg;
      idx = parsed.nextIdx;
    } else if (kw === 'bevel') {
      if (seenBevel) throw new Error('Duplicate "bevel" clause');
      seenBevel = true;
      const parsed = consumeAngleArg(tokens, idx + 1, 'bevel', TRIM_STOP_KEYWORDS, vars);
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

function parseCrosscutLine(
  rawLine: string,
  lineNumber: number,
  vars: ReadonlyMap<string, ExprVarValue>,
): CrosscutStatement {
  const { lhs, asRhs } = splitAsClause(rawLine);
  const lhsTokens = lhs.split(/\s+/).filter(Boolean);
  const [outA, outB] = parseAsOutputs(asRhs);

  const { raw: distRaw, nextIdx } = consumeExpressionTokens(lhsTokens, 1, CROSSCUT_STOP_KEYWORDS);
  let idx = nextIdx;

  if (!distRaw) {
    throw new Error('Missing crosscut distance');
  }
  const distance = evaluateNumericExpression(distRaw, vars, 'length');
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
      const parsed = consumeAngleArg(lhsTokens, idx + 1, 'miter', CROSSCUT_STOP_KEYWORDS, vars);
      miterDeg = parsed.deg;
      idx = parsed.nextIdx;
    } else if (kw === 'bevel') {
      if (seenBevel) throw new Error('Duplicate "bevel" clause');
      seenBevel = true;
      const parsed = consumeAngleArg(lhsTokens, idx + 1, 'bevel', CROSSCUT_STOP_KEYWORDS, vars);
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

function parseRipLine(
  rawLine: string,
  lineNumber: number,
  vars: ReadonlyMap<string, ExprVarValue>,
): RipStatement {
  const { lhs, asRhs } = splitAsClause(rawLine);
  const lhsTokens = lhs.split(/\s+/).filter(Boolean);
  const [outA, outB] = parseAsOutputs(asRhs);

  const { raw: widthRaw, nextIdx } = consumeExpressionTokens(lhsTokens, 1, RIP_STOP_KEYWORDS);
  let idx = nextIdx;

  if (!widthRaw) {
    throw new Error('Missing rip width');
  }
  const width = evaluateNumericExpression(widthRaw, vars, 'length');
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
      const parsed = consumeAngleArg(lhsTokens, idx + 1, 'bevel', RIP_STOP_KEYWORDS, vars);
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

function parseDadoLine(
  tokens: string[],
  lineNumber: number,
  vars: ReadonlyMap<string, ExprVarValue>,
): DadoStatement {
  // dado <pos> width <w> depth <d> [from left|right] [miter <deg>]
  if (tokens.some((t) => t.includes('->') || t.includes('@'))) {
    throw new Error(LEGACY_SYNTAX_ERROR);
  }
  const { raw: posRaw, nextIdx } = consumeExpressionTokens(tokens, 1, DADO_STOP_KEYWORDS);
  let idx = nextIdx;

  if (!posRaw) {
    throw new Error('Missing dado position (syntax: dado <pos> width <w> depth <d> [from left|right] [miter <deg>])');
  }
  const position = evaluateNumericExpressionWithUnit(posRaw, vars, 'length').value;
  if (position < 0) {
    throw new Error(`Dado position must be non-negative (got ${position}")`);
  }

  let width: number | undefined;
  let depth: number | undefined;
  let from: 'left' | 'right' = 'left';
  let miterDeg = 0;
  let seenWidth = false;
  let seenDepth = false;
  let seenFrom = false;
  let seenMiter = false;

  while (idx < tokens.length) {
    const kw = tokens[idx].toLowerCase();
    if (kw === 'width') {
      if (seenWidth) throw new Error('Duplicate "width" clause');
      seenWidth = true;
      const parsed = consumeExpressionTokens(tokens, idx + 1, DADO_STOP_KEYWORDS);
      if (!parsed.raw) throw new Error('Expected length expression after "width"');
      width = evaluateNumericExpressionWithUnit(parsed.raw, vars, 'length').value;
      if (width <= 0) {
        throw new Error(`Dado width must be positive (got ${width}")`);
      }
      idx = parsed.nextIdx;
    } else if (kw === 'depth') {
      if (seenDepth) throw new Error('Duplicate "depth" clause');
      seenDepth = true;
      const parsed = consumeExpressionTokens(tokens, idx + 1, DADO_STOP_KEYWORDS);
      if (!parsed.raw) throw new Error('Expected length expression after "depth"');
      depth = evaluateNumericExpressionWithUnit(parsed.raw, vars, 'length').value;
      if (depth <= 0) {
        throw new Error(`Dado depth must be positive (got ${depth}")`);
      }
      idx = parsed.nextIdx;
    } else if (kw === 'from') {
      if (seenFrom) throw new Error('Duplicate "from" clause');
      seenFrom = true;
      const dir = tokens[idx + 1]?.toLowerCase();
      if (dir !== 'left' && dir !== 'right') {
        throw new Error(`Invalid dado direction "${tokens[idx + 1] ?? ''}": expected "left" or "right"`);
      }
      from = dir;
      idx += 2;
    } else if (kw === 'miter') {
      if (seenMiter) throw new Error('Duplicate "miter" clause');
      seenMiter = true;
      const parsed = consumeAngleArg(tokens, idx + 1, 'miter', DADO_STOP_KEYWORDS, vars);
      miterDeg = parsed.deg;
      idx = parsed.nextIdx;
    } else {
      throw new Error(`Unexpected token "${tokens[idx]}" in dado command`);
    }
  }

  if (width === undefined) {
    throw new Error('Missing required "width <w>" clause in dado command');
  }
  if (depth === undefined) {
    throw new Error('Missing required "depth <d>" clause in dado command');
  }

  return {
    kind: 'dado',
    lineNumber,
    position,
    width,
    depth,
    from,
    miterDeg,
  };
}

function parseGrooveLine(
  tokens: string[],
  lineNumber: number,
  vars: ReadonlyMap<string, ExprVarValue>,
): GrooveStatement {
  // groove <pos> width <w> depth <d> [from back|front]
  if (tokens.some((t) => t.includes('->') || t.includes('@'))) {
    throw new Error(LEGACY_SYNTAX_ERROR);
  }
  const { raw: posRaw, nextIdx } = consumeExpressionTokens(tokens, 1, GROOVE_STOP_KEYWORDS);
  let idx = nextIdx;

  if (!posRaw) {
    throw new Error('Missing groove position (syntax: groove <pos> width <w> depth <d> [from back|front])');
  }
  const position = evaluateNumericExpressionWithUnit(posRaw, vars, 'length').value;
  if (position < 0) {
    throw new Error(`Groove position must be non-negative (got ${position}")`);
  }

  let width: number | undefined;
  let depth: number | undefined;
  let from: 'back' | 'front' = 'back';
  let seenWidth = false;
  let seenDepth = false;
  let seenFrom = false;

  while (idx < tokens.length) {
    const kw = tokens[idx].toLowerCase();
    if (kw === 'width') {
      if (seenWidth) throw new Error('Duplicate "width" clause');
      seenWidth = true;
      const parsed = consumeExpressionTokens(tokens, idx + 1, GROOVE_STOP_KEYWORDS);
      if (!parsed.raw) throw new Error('Expected length expression after "width"');
      width = evaluateNumericExpressionWithUnit(parsed.raw, vars, 'length').value;
      if (width <= 0) {
        throw new Error(`Groove width must be positive (got ${width}")`);
      }
      idx = parsed.nextIdx;
    } else if (kw === 'depth') {
      if (seenDepth) throw new Error('Duplicate "depth" clause');
      seenDepth = true;
      const parsed = consumeExpressionTokens(tokens, idx + 1, GROOVE_STOP_KEYWORDS);
      if (!parsed.raw) throw new Error('Expected length expression after "depth"');
      depth = evaluateNumericExpressionWithUnit(parsed.raw, vars, 'length').value;
      if (depth <= 0) {
        throw new Error(`Groove depth must be positive (got ${depth}")`);
      }
      idx = parsed.nextIdx;
    } else if (kw === 'from') {
      if (seenFrom) throw new Error('Duplicate "from" clause');
      seenFrom = true;
      const dir = tokens[idx + 1]?.toLowerCase();
      if (dir !== 'back' && dir !== 'front') {
        throw new Error(`Invalid groove edge "${tokens[idx + 1] ?? ''}": expected "back" or "front"`);
      }
      from = dir;
      idx += 2;
    } else {
      throw new Error(`Unexpected token "${tokens[idx]}" in groove command`);
    }
  }

  if (width === undefined) {
    throw new Error('Missing required "width <w>" clause in groove command');
  }
  if (depth === undefined) {
    throw new Error('Missing required "depth <d>" clause in groove command');
  }

  return {
    kind: 'groove',
    lineNumber,
    position,
    width,
    depth,
    from,
  };
}

function endsWithBinaryOp(token: string | undefined): boolean {
  if (!token) return false;
  const last = token[token.length - 1];
  return last === '+' || last === '-' || last === '*' || last === '/';
}

function consumeCutoutClauseTokens(
  tokens: string[],
  startIdx: number,
  softAxisStops: ReadonlySet<string>,
  vars: ReadonlyMap<string, ExprVarValue>,
): { raw: string; nextIdx: number } {
  const parts: string[] = [];
  let idx = startIdx;
  let parenDepth = 0;

  while (idx < tokens.length) {
    const tok = tokens[idx];
    const lower = tok.toLowerCase();

    if (parenDepth === 0) {
      if (CUTOUT_HARD_STOP_KEYWORDS.has(lower)) {
        break;
      }
      if (
        softAxisStops.has(lower) &&
        !endsWithBinaryOp(parts[parts.length - 1]) &&
        (parts.length > 0 || !vars.has(tok))
      ) {
        break;
      }
    }

    for (let c = 0; c < tok.length; c++) {
      if (tok[c] === '(') parenDepth += 1;
      else if (tok[c] === ')') parenDepth = Math.max(0, parenDepth - 1);
    }

    parts.push(tok);
    idx += 1;
  }

  return { raw: parts.join(' '), nextIdx: idx };
}

function parseCutoutLine(
  tokens: string[],
  lineNumber: number,
  vars: ReadonlyMap<string, ExprVarValue>,
): CutoutStatement {
  // cutout x <x> [from left|right] z <z> [from back|front] size <dx> <dz> [depth <d>]
  // Also accepts trailing `from left|right` and/or `from back|front` after `size <dx> <dz>`.
  if (tokens.some((t) => t.includes('->') || t.includes('@'))) {
    throw new Error(LEGACY_SYNTAX_ERROR);
  }

  let idx = 1;
  let xVal: number | undefined;
  let zVal: number | undefined;
  let dxVal: number | undefined;
  let dzVal: number | undefined;
  let depthVal: number | undefined;
  let xFrom: 'left' | 'right' = 'left';
  let zFrom: 'back' | 'front' = 'back';
  let seenX = false;
  let seenZ = false;
  let seenXFrom = false;
  let seenZFrom = false;
  let seenSize = false;
  let seenDepth = false;

  while (idx < tokens.length) {
    const kw = tokens[idx].toLowerCase();
    if (kw === 'x') {
      if (seenX) throw new Error('Duplicate "x" clause in cutout command');
      seenX = true;
      const parsed = consumeCutoutClauseTokens(tokens, idx + 1, new Set(['z']), vars);
      if (!parsed.raw) throw new Error('Expected length expression after "x"');
      xVal = evaluateNumericExpressionWithUnit(parsed.raw, vars, 'length').value;
      if (xVal < 0) {
        throw new Error(`Cutout x position must be non-negative (got ${xVal}")`);
      }
      idx = parsed.nextIdx;
    } else if (kw === 'z') {
      if (seenZ) throw new Error('Duplicate "z" clause in cutout command');
      seenZ = true;
      const parsed = consumeCutoutClauseTokens(tokens, idx + 1, new Set(['x']), vars);
      if (!parsed.raw) throw new Error('Expected length expression after "z"');
      zVal = evaluateNumericExpressionWithUnit(parsed.raw, vars, 'length').value;
      if (zVal < 0) {
        throw new Error(`Cutout z position must be non-negative (got ${zVal}")`);
      }
      idx = parsed.nextIdx;
    } else if (kw === 'from') {
      const dir = tokens[idx + 1]?.toLowerCase();
      if (dir === 'left' || dir === 'right') {
        if (seenXFrom) throw new Error('Duplicate "from left|right" clause in cutout command');
        seenXFrom = true;
        xFrom = dir;
        idx += 2;
      } else if (dir === 'back' || dir === 'front') {
        if (seenZFrom) throw new Error('Duplicate "from back|front" clause in cutout command');
        seenZFrom = true;
        zFrom = dir;
        idx += 2;
      } else {
        throw new Error(
          `Invalid cutout direction "${tokens[idx + 1] ?? ''}": expected "left", "right", "back", or "front"`,
        );
      }
    } else if (kw === 'size') {
      if (seenSize) throw new Error('Duplicate "size" clause in cutout command');
      seenSize = true;
      const softStops = new Set<string>();
      if (!seenX) softStops.add('x');
      if (!seenZ) softStops.add('z');
      const parsed = consumeCutoutClauseTokens(tokens, idx + 1, softStops, vars);
      if (!parsed.raw) throw new Error('Expected "<dx> <dz>" after "size"');
      const [dxExpr, dzExpr] = evaluateNumericExpressionPair(parsed.raw, vars, 'length');
      dxVal = dxExpr.value;
      dzVal = dzExpr.value;
      if (dxVal <= 0) {
        throw new Error(`Cutout dx size must be positive (got ${dxVal}")`);
      }
      if (dzVal <= 0) {
        throw new Error(`Cutout dz size must be positive (got ${dzVal}")`);
      }
      idx = parsed.nextIdx;
    } else if (kw === 'depth') {
      if (seenDepth) throw new Error('Duplicate "depth" clause in cutout command');
      seenDepth = true;
      const softStops = new Set<string>();
      if (!seenX) softStops.add('x');
      if (!seenZ) softStops.add('z');
      const parsed = consumeCutoutClauseTokens(tokens, idx + 1, softStops, vars);
      if (!parsed.raw) throw new Error('Expected length expression after "depth"');
      depthVal = evaluateNumericExpressionWithUnit(parsed.raw, vars, 'length').value;
      if (depthVal <= 0) {
        throw new Error(`Cutout depth must be positive (got ${depthVal}")`);
      }
      idx = parsed.nextIdx;
    } else {
      throw new Error(`Unexpected token "${tokens[idx]}" in cutout command`);
    }
  }

  if (xVal === undefined) {
    throw new Error('Missing required "x <pos>" clause in cutout command');
  }
  if (zVal === undefined) {
    throw new Error('Missing required "z <pos>" clause in cutout command');
  }
  if (dxVal === undefined || dzVal === undefined) {
    throw new Error('Missing required "size <dx> <dz>" clause in cutout command');
  }

  return {
    kind: 'cutout',
    lineNumber,
    x: xVal,
    xFrom,
    z: zVal,
    zFrom,
    dx: dxVal,
    dz: dzVal,
    depth: depthVal,
  };
}

/**
 * Parse a Cut DSL script into AST statements and run static checks:
 * - Calling `roll`/`trim`/`crosscut`/`rip` with no active piece
 * - Selecting an unknown or already-consumed piece
 * - Duplicate surviving non-`_` part names
 */
export function parseCutScript(
  script: string,
  options?: ParseCutScriptOptions,
): ParseScriptResult {
  const lines = script.split(/\r?\n/);
  const parsedStatements: DslStatement[] = [];
  const diagnostics: Diagnostic[] = [];
  const vars = new Map<string, EvaluatedExpr>();
  const externalVarNames = new Set<string>();

  if (options?.externalVars) {
    for (const [name, ev] of options.externalVars.entries()) {
      vars.set(name, { value: ev.value, unit: ev.unit });
      externalVarNames.add(name);
    }
  }

  // Pass 1: Line-by-line syntax parsing & sequential variable evaluation (mid-edit resilient)
  for (let i = 0; i < lines.length; i++) {
    const lineNumber = i + 1;
    const cleaned = stripComment(lines[i]);
    if (!cleaned) continue;

    try {
      const eqIdx = cleaned.indexOf('=');
      if (eqIdx !== -1) {
        const lhs = cleaned.slice(0, eqIdx).trim();
        const rhs = cleaned.slice(eqIdx + 1).trim();
        const varName = validateVariableName(lhs);
        if (externalVarNames.has(varName)) {
          throw new Error(
            `Variable "${varName}" collides with a Drawing variable; rename either the Drawing variable or the script variable`,
          );
        }
        if (!rhs) {
          throw new Error(`Missing expression in variable assignment for "${varName}"`);
        }
        const evaluated = evaluateNumericExpressionWithUnit(rhs, vars, 'any');
        vars.set(varName, evaluated);
        continue;
      }

      const tokens = cleaned.split(/\s+/);
      const cmd = tokens[0].toLowerCase();

      let stmt: DslStatement;
      switch (cmd) {
        case 'stock':
          stmt = parseStockLine(tokens, lineNumber, vars);
          break;
        case 'select':
          stmt = parseSelectLine(tokens, lineNumber);
          break;
        case 'roll':
          stmt = parseRollLine(tokens, lineNumber, vars);
          break;
        case 'trim':
          stmt = parseTrimLine(tokens, lineNumber, vars);
          break;
        case 'crosscut':
          stmt = parseCrosscutLine(cleaned, lineNumber, vars);
          break;
        case 'rip':
          stmt = parseRipLine(cleaned, lineNumber, vars);
          break;
        case 'dado':
          stmt = parseDadoLine(tokens, lineNumber, vars);
          break;
        case 'groove':
          stmt = parseGrooveLine(tokens, lineNumber, vars);
          break;
        case 'cutout':
          stmt = parseCutoutLine(tokens, lineNumber, vars);
          break;
        default:
          throw new Error(
            `Unknown command "${tokens[0]}" (expected stock, select, roll, trim, crosscut, rip, dado, groove, cutout, or variable assignment)`,
          );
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
            activeName = stmt.name;
          } else if (stmt.name !== '_') {
            liveDiscards.add(stmt.name);
            activeName = stmt.name;
          } else {
            activeName = null;
          }
          hasActive = true;
        } else {
          hasActive = true;
          activeName = null;
        }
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
        validStatements.push(stmt);
        break;
      }

      case 'roll': {
        if (!hasActive) {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: `roll requires an active piece; declare 'stock' or 'select' a piece first`,
          });
          continue;
        }
        // roll preserves active piece in place
        validStatements.push(stmt);
        break;
      }

      case 'trim':
      case 'dado':
      case 'groove':
      case 'cutout': {
        if (!hasActive) {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: `${stmt.kind} requires an active piece; declare 'stock' or 'select' a piece first`,
          });
          continue;
        }
        // trim/dado/groove/cutout preserve active piece in place
        validStatements.push(stmt);
        break;
      }

      case 'crosscut':
      case 'rip': {
        if (!hasActive) {
          diagnostics.push({
            lineNumber: stmt.lineNumber,
            severity: 'error',
            message: `${stmt.kind} requires an active piece; declare 'stock' or 'select' a piece first`,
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

        // Remainder (outB) always stays active
        hasActive = true;
        activeName =
          stmt.outB.kind === 'active' || stmt.outB.name === '_'
            ? null
            : stmt.outB.name;

        validStatements.push(stmt);
        break;
      }
    }
  }

  const numericVariables: Record<string, number> = {};
  for (const [k, v] of vars.entries()) {
    numericVariables[k] = v.value;
  }

  return {
    statements: validStatements,
    diagnostics,
    variables: numericVariables,
  };
}
