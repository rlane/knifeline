/**
 * Recursive-descent arithmetic expression parser & evaluator for the Cut DSL.
 *
 * Supports:
 * - Parentheses `( ... )`
 * - Unary `+`, `-`
 * - Binary `*`, `/` (higher precedence, left-associative)
 * - Binary `+`, `-` (lower precedence, left-associative)
 * - Variable lookups (`[A-Za-z_][A-Za-z0-9_]*`)
 * - Imperial length literals:
 *     - Feet & inches: `8'`, `8.5'`, `8' 4"`, `8' 4 1/2"`, `8'-4 1/2"`, `8'-6"`, `8' 1/2"`
 *       (`8' - 6"` with spaces around `-` is subtraction `96 - 6 = 90`,
 *       while `8'-6"` with no spaces around `-` is feet-inches `96 + 6 = 102`)
 *     - Mixed numbers: `3 1/2"`, `3-1/2"`, `3 1/2`
 *       (`3-1/2"` with no spaces around `-` followed by `int/int` is `3.5`,
 *       while `3 - 1/2"`, `32"-3.5"`, or `width-1/2"` is subtraction)
 *     - Fractions: `1/8"`, `3/4`
 *     - Integers / decimals with optional unit suffix: `32"`, `3.5"`, `12in`, or unitless `2`, `0.5`
 * - Angle literals: `15`, `-15°`, `15deg`, `15 deg`
 */

export type ExprMode = 'length' | 'angle' | 'any';

type Token =
  | { kind: 'number'; value: number; raw: string }
  | { kind: 'ident'; name: string; raw: string }
  | { kind: 'op'; op: '+' | '-' | '*' | '/'; raw: string }
  | { kind: 'lparen'; raw: '(' }
  | { kind: 'rparen'; raw: ')' }
  | { kind: 'eof'; raw: '' };

function normalizeZero(n: number): number {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

function isIdentStart(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z_]/.test(ch);
}

function isIdentContinue(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

function parseFractionValues(numStr: string, denStr: string): number {
  const num = Number(numStr);
  const den = Number(denStr);
  if (den === 0) {
    throw new Error('Division by zero');
  }
  return num / den;
}

/**
 * Scan optional trailing unit suffix (`"`, `in`, `°`, `deg`) at `cursor`,
 * validating against `mode`.
 */
function scanOptionalUnitSuffix(
  src: string,
  cursor: number,
  allowLengthUnits: boolean,
  allowAngleUnits: boolean,
): number {
  const rest = src.slice(cursor);

  // Immediate inch quote `"`
  if (rest.startsWith('"')) {
    if (!allowLengthUnits) {
      throw new Error(`Length unit '"' is not allowed in an angle expression`);
    }
    return cursor + 1;
  }

  // Immediate `in` unit suffix (word boundary)
  const inMatch = /^in(?![A-Za-z0-9_])/i.exec(rest);
  if (inMatch) {
    if (!allowLengthUnits) {
      throw new Error(`Length unit "${inMatch[0]}" is not allowed in an angle expression`);
    }
    return cursor + inMatch[0].length;
  }

  // Optional space + `°`
  const degSymMatch = /^[ \t]*°/.exec(rest);
  if (degSymMatch) {
    if (!allowAngleUnits) {
      throw new Error('Angle unit "°" is not allowed in a length expression');
    }
    return cursor + degSymMatch[0].length;
  }

  // Optional space + `deg` (word boundary)
  const degWordMatch = /^[ \t]*deg(?![A-Za-z0-9_])/i.exec(rest);
  if (degWordMatch) {
    if (!allowAngleUnits) {
      throw new Error('Angle unit "deg" is not allowed in a length expression');
    }
    return cursor + degWordMatch[0].length;
  }

  return cursor;
}

/**
 * Scan an unsigned inch component following a feet marker (`8' ...` or `8'-...`).
 * Supports mixed numbers (`4 1/2"`, `4-1/2"`), fractions (`1/2"`), and decimals (`4"`, `4.5"`, `4`).
 */
function scanUnsignedInches(
  src: string,
  start: number,
): { value: number; nextPos: number } {
  const leadMatch = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(src.slice(start));
  if (!leadMatch) {
    throw new Error('Invalid inch value after feet marker');
  }

  const numStr = leadMatch[0];
  let cursor = start + numStr.length;
  if (numStr.includes('.') && src[cursor] === '.') {
    throw new Error(`Invalid number "${numStr}."`);
  }

  const isPlainInt = /^\d+$/.test(numStr);
  let value: number;

  if (isPlainInt) {
    const hyphenMixed = /^-(\d+)\/(\d+)(?![.\d])/.exec(src.slice(cursor));
    const spaceMixed = !hyphenMixed
      ? /^[ \t]+(\d+)\/(\d+)(?![.\d])/.exec(src.slice(cursor))
      : null;
    const fracMatch =
      !hyphenMixed && !spaceMixed
        ? /^\/(\d+)(?![.\d])/.exec(src.slice(cursor))
        : null;

    if (hyphenMixed) {
      value = Number(numStr) + parseFractionValues(hyphenMixed[1], hyphenMixed[2]);
      cursor += hyphenMixed[0].length;
    } else if (spaceMixed) {
      value = Number(numStr) + parseFractionValues(spaceMixed[1], spaceMixed[2]);
      cursor += spaceMixed[0].length;
    } else if (fracMatch) {
      value = parseFractionValues(numStr, fracMatch[1]);
      cursor += fracMatch[0].length;
    } else {
      value = Number(numStr);
    }
  } else {
    value = Number(numStr);
  }

  // Optional inch unit suffix (`"` or `in`)
  const rest = src.slice(cursor);
  if (rest.startsWith('"')) {
    cursor += 1;
  } else {
    const inMatch = /^in(?![A-Za-z0-9_])/i.exec(rest);
    if (inMatch) {
      cursor += inMatch[0].length;
    }
  }

  if (src[cursor] === "'") {
    throw new Error('Invalid length: multiple feet markers');
  }

  // Reject angle unit attached to a feet-inches literal
  if (/^[ \t]*(?:°|deg(?![A-Za-z0-9_]))/i.test(src.slice(cursor))) {
    throw new Error('Angle unit is not allowed on a feet-inches length');
  }

  return { value, nextPos: cursor };
}

function tokenize(input: string, mode: ExprMode): Token[] {
  // Normalize typographic prime/double-prime quotes
  const src = input.replace(/[′’]/g, "'").replace(/[″“”]/g, '"');
  const allowLengthUnits = mode === 'length' || mode === 'any';
  const allowAngleUnits = mode === 'angle' || mode === 'any';

  const tokens: Token[] = [];
  let pos = 0;

  while (pos < src.length) {
    const ch = src[pos];

    // Skip whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      pos += 1;
      continue;
    }

    if (ch === '(') {
      tokens.push({ kind: 'lparen', raw: '(' });
      pos += 1;
      continue;
    }

    if (ch === ')') {
      tokens.push({ kind: 'rparen', raw: ')' });
      pos += 1;
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ kind: 'op', op: ch, raw: ch });
      pos += 1;
      continue;
    }

    // Identifier (variable name)
    if (isIdentStart(ch)) {
      const start = pos;
      pos += 1;
      while (isIdentContinue(src[pos])) {
        pos += 1;
      }
      const name = src.slice(start, pos);
      tokens.push({ kind: 'ident', name, raw: name });
      continue;
    }

    // Numeric literal (length, angle, or unitless)
    if (isDigit(ch) || (ch === '.' && isDigit(src[pos + 1]))) {
      const start = pos;
      const leadMatch = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(src.slice(pos));
      if (!leadMatch) {
        throw new Error(`Invalid number at "${src.slice(pos)}"`);
      }

      const numStr = leadMatch[0];
      let cursor = pos + numStr.length;
      if (numStr.includes('.') && src[cursor] === '.') {
        throw new Error(`Invalid number "${numStr}."`);
      }

      const isPlainInt = /^\d+$/.test(numStr);

      // Case 1: Feet marker `'` (e.g. `8'`, `8.5'`, `8' 4"`, `8'-6"`, `8'-4 1/2"`, `8' 1/2"`)
      if (src[cursor] === "'") {
        if (!allowLengthUnits) {
          throw new Error('Length unit "\'" is not allowed in an angle expression');
        }
        cursor += 1;
        const feet = Number(numStr);
        let value = feet * 12;

        // Subcase 1a: `8'-6"`, `8'-4 1/2"` (NO space before `-` AND NO space after `-`, followed by digit or `.digit`)
        if (
          src[cursor] === '-' &&
          (isDigit(src[cursor + 1]) || (src[cursor + 1] === '.' && isDigit(src[cursor + 2])))
        ) {
          const inchPart = scanUnsignedInches(src, cursor + 1);
          value += inchPart.value;
          cursor = inchPart.nextPos;
        } else if (
          isDigit(src[cursor]) ||
          (src[cursor] === '.' && isDigit(src[cursor + 1]))
        ) {
          // Subcase 1b: `8'4"`, `8'4 1/2"` (immediately followed by digit or `.digit`)
          const inchPart = scanUnsignedInches(src, cursor);
          value += inchPart.value;
          cursor = inchPart.nextPos;
        } else {
          // Subcase 1c: `8' 4"`, `8' 4 1/2"`, `8' 1/2"` (spaces followed by digit or `.digit`)
          const wsMatch = /^[ \t]+/.exec(src.slice(cursor));
          if (wsMatch) {
            const afterWs = cursor + wsMatch[0].length;
            if (
              isDigit(src[afterWs]) ||
              (src[afterWs] === '.' && isDigit(src[afterWs + 1]))
            ) {
              const inchPart = scanUnsignedInches(src, afterWs);
              value += inchPart.value;
              cursor = inchPart.nextPos;
            }
          }
        }

        if (src[cursor] === "'") {
          throw new Error('Invalid length: multiple feet markers');
        }

        tokens.push({ kind: 'number', value, raw: src.slice(start, cursor) });
        pos = cursor;
        continue;
      }

      // Case 2: Hyphenated mixed number `3-1/2"`, `3-1/2` (no spaces around `-` or `/`)
      if (isPlainInt && allowLengthUnits) {
        const hyphenMixed = /^-(\d+)\/(\d+)(?![.\d])/.exec(src.slice(cursor));
        if (hyphenMixed) {
          const value =
            Number(numStr) + parseFractionValues(hyphenMixed[1], hyphenMixed[2]);
          cursor += hyphenMixed[0].length;
          cursor = scanOptionalUnitSuffix(src, cursor, allowLengthUnits, false);
          tokens.push({ kind: 'number', value, raw: src.slice(start, cursor) });
          pos = cursor;
          continue;
        }
      }

      // Case 3: Space-separated mixed number `3 1/2"`, `3 1/2`
      if (isPlainInt && allowLengthUnits) {
        const spaceMixed = /^[ \t]+(\d+)\/(\d+)(?![.\d])/.exec(src.slice(cursor));
        if (spaceMixed) {
          const value =
            Number(numStr) + parseFractionValues(spaceMixed[1], spaceMixed[2]);
          cursor += spaceMixed[0].length;
          cursor = scanOptionalUnitSuffix(src, cursor, allowLengthUnits, false);
          tokens.push({ kind: 'number', value, raw: src.slice(start, cursor) });
          pos = cursor;
          continue;
        }
      }

      // Case 4: Standalone fraction `1/8"`, `3/4` (no spaces around `/`)
      if (isPlainInt) {
        const fracMatch = /^\/(\d+)(?![.\d])/.exec(src.slice(cursor));
        if (fracMatch) {
          const value = parseFractionValues(numStr, fracMatch[1]);
          cursor += fracMatch[0].length;
          cursor = scanOptionalUnitSuffix(
            src,
            cursor,
            allowLengthUnits,
            allowAngleUnits,
          );
          tokens.push({ kind: 'number', value, raw: src.slice(start, cursor) });
          pos = cursor;
          continue;
        }
      }

      // Case 5: Plain integer or decimal with optional unit suffix (`32"`, `12in`, `15°`, `15 deg`, `2`)
      const value = Number(numStr);
      cursor = scanOptionalUnitSuffix(
        src,
        cursor,
        allowLengthUnits,
        allowAngleUnits,
      );
      tokens.push({ kind: 'number', value, raw: src.slice(start, cursor) });
      pos = cursor;
      continue;
    }

    throw new Error(`Unexpected character "${ch}" in expression`);
  }

  tokens.push({ kind: 'eof', raw: '' });
  return tokens;
}

/**
 * Evaluate a Cut DSL numeric expression (length in inches, angle in degrees, or general variable value).
 *
 * Throws a clear Error on syntax error, undefined variable, division by zero,
 * disallowed unit suffix for `mode`, or non-finite result.
 */
export function evaluateNumericExpression(
  raw: string,
  vars: ReadonlyMap<string, number>,
  mode: ExprMode = 'any',
): number {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(
      mode === 'length'
        ? 'Empty length expression'
        : mode === 'angle'
          ? 'Empty angle expression'
          : 'Empty expression',
    );
  }

  const tokens = tokenize(trimmed, mode);
  let idx = 0;

  const peek = (): Token => tokens[idx];
  const consume = (): Token => tokens[idx++];

  const parseExpr = (): number => {
    let left = parseTerm();
    while (true) {
      const tok = peek();
      if (tok.kind === 'op' && (tok.op === '+' || tok.op === '-')) {
        consume();
        const right = parseTerm();
        left = tok.op === '+' ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  };

  const parseTerm = (): number => {
    let left = parseUnary();
    while (true) {
      const tok = peek();
      if (tok.kind === 'op' && (tok.op === '*' || tok.op === '/')) {
        consume();
        const right = parseUnary();
        if (tok.op === '/') {
          if (right === 0) {
            throw new Error('Division by zero');
          }
          left = left / right;
        } else {
          left = left * right;
        }
      } else {
        break;
      }
    }
    return left;
  };

  const parseUnary = (): number => {
    const tok = peek();
    if (tok.kind === 'op' && (tok.op === '+' || tok.op === '-')) {
      consume();
      const val = parseUnary();
      return tok.op === '-' ? -val : val;
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    const tok = peek();
    if (tok.kind === 'number') {
      consume();
      return tok.value;
    }
    if (tok.kind === 'ident') {
      consume();
      if (!vars.has(tok.name)) {
        throw new Error(`Undefined variable "${tok.name}"`);
      }
      return vars.get(tok.name)!;
    }
    if (tok.kind === 'lparen') {
      consume();
      const val = parseExpr();
      const close = peek();
      if (close.kind !== 'rparen') {
        throw new Error('Unclosed parenthesis "("');
      }
      consume();
      return val;
    }
    if (tok.kind === 'eof') {
      throw new Error('Unexpected end of expression');
    }
    if (tok.kind === 'rparen') {
      throw new Error('Unexpected ")"');
    }
    throw new Error(`Unexpected operator "${tok.op}"`);
  };

  const result = parseExpr();
  const trailing = peek();
  if (trailing.kind !== 'eof') {
    throw new Error(`Unexpected token "${trailing.raw}"`);
  }

  if (!Number.isFinite(result)) {
    throw new Error('Expression evaluates to a non-finite number');
  }

  return normalizeZero(result);
}
