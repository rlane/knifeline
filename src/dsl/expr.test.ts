import { describe, expect, it } from 'vitest';
import {
  evaluateNumericExpression,
  evaluateNumericExpressionWithUnit,
  type ExprVarValue,
} from './expr.ts';

describe('Cut DSL arithmetic expression evaluator (expr.ts)', () => {
  const emptyVars = new Map<string, number>();

  it('evaluates operator precedence, left-associativity, parentheses, and unary +/-', () => {
    expect(evaluateNumericExpression('2 + 3 * 4', emptyVars, 'length')).toBe(14);
    expect(evaluateNumericExpression('(2 + 3) * 4', emptyVars, 'length')).toBe(20);
    expect(evaluateNumericExpression('10 - 3 - 2', emptyVars, 'length')).toBe(5);
    expect(evaluateNumericExpression('24 / 6 / 2', emptyVars, 'length')).toBe(2);
    expect(evaluateNumericExpression('((10 + 2) * (6 - 4)) / 3', emptyVars, 'length')).toBe(8);
    expect(evaluateNumericExpression('-5', emptyVars, 'length')).toBe(-5);
    expect(evaluateNumericExpression('+5', emptyVars, 'length')).toBe(5);
    expect(evaluateNumericExpression('2 * -3"', emptyVars, 'length')).toBe(-6);
    expect(evaluateNumericExpression('10 - -2', emptyVars, 'length')).toBe(12);
    expect(evaluateNumericExpression('-(4 + 6)', emptyVars, 'length')).toBe(-10);
    expect(Object.is(evaluateNumericExpression('-0', emptyVars, 'length'), 0)).toBe(true);
  });

  it('distinguishes feet-inches literals from subtraction', () => {
    expect(evaluateNumericExpression(`8'`, emptyVars, 'length')).toBe(96);
    expect(evaluateNumericExpression(`8.5'`, emptyVars, 'length')).toBe(102);
    expect(evaluateNumericExpression(`8' 4"`, emptyVars, 'length')).toBe(100);
    expect(evaluateNumericExpression(`8'4"`, emptyVars, 'length')).toBe(100);
    expect(evaluateNumericExpression(`8' 4 1/2"`, emptyVars, 'length')).toBe(100.5);
    expect(evaluateNumericExpression(`8'-4 1/2"`, emptyVars, 'length')).toBe(100.5);
    expect(evaluateNumericExpression(`8' 1/2"`, emptyVars, 'length')).toBe(96.5);
    expect(evaluateNumericExpression(`8'-1/2"`, emptyVars, 'length')).toBe(96.5);

    // Tight hyphen after feet is feet-inches; spaces around `-` is subtraction
    expect(evaluateNumericExpression(`8'-6"`, emptyVars, 'length')).toBe(102);
    expect(evaluateNumericExpression(`8' - 6"`, emptyVars, 'length')).toBe(90);
    expect(evaluateNumericExpression(`8' -6"`, emptyVars, 'length')).toBe(90);
    expect(evaluateNumericExpression(`8'- 6"`, emptyVars, 'length')).toBe(90);

    // Arithmetic with feet-inches and unary negation
    expect(evaluateNumericExpression(`8' 4" + 2' 2"`, emptyVars, 'length')).toBe(126);
    expect(evaluateNumericExpression(`-8' 4 1/2"`, emptyVars, 'length')).toBe(-100.5);
    expect(evaluateNumericExpression(`8′ 4 1/2″`, emptyVars, 'length')).toBe(100.5);
  });

  it('distinguishes mixed numbers from subtraction across all spacing variants', () => {
    const vars = new Map<string, number>([['width', 48]]);

    expect(evaluateNumericExpression(`3 1/2"`, emptyVars, 'length')).toBe(3.5);
    expect(evaluateNumericExpression(`3-1/2"`, emptyVars, 'length')).toBe(3.5);
    expect(evaluateNumericExpression(`3 1/2`, emptyVars, 'length')).toBe(3.5);
    expect(evaluateNumericExpression(`3-1/2`, emptyVars, 'length')).toBe(3.5);
    expect(evaluateNumericExpression(`-3 1/2"`, emptyVars, 'length')).toBe(-3.5);
    expect(evaluateNumericExpression(`-3-1/2"`, emptyVars, 'length')).toBe(-3.5);

    // Subtraction cases
    expect(evaluateNumericExpression(`3 - 1/2"`, emptyVars, 'length')).toBe(2.5);
    expect(evaluateNumericExpression(`3 - 1/2`, emptyVars, 'length')).toBe(2.5);
    expect(evaluateNumericExpression(`32" - 3 1/2"`, emptyVars, 'length')).toBe(28.5);
    expect(evaluateNumericExpression(`32"-3.5"`, emptyVars, 'length')).toBe(28.5);
    expect(evaluateNumericExpression(`32"-1/2"`, emptyVars, 'length')).toBe(31.5);
    expect(evaluateNumericExpression(`32"-3-1/2"`, emptyVars, 'length')).toBe(28.5);
    expect(evaluateNumericExpression(`width-1/2"`, vars, 'length')).toBe(47.5);
    expect(evaluateNumericExpression(`width-3-1/2"`, vars, 'length')).toBe(44.5);
  });

  it('evaluates fractions, decimals, unit suffixes, and unitless multipliers', () => {
    const vars = new Map<string, number>([
      ['table_w', 48],
      ['leg_w', 3.5],
    ]);

    expect(evaluateNumericExpression(`1/8"`, emptyVars, 'length')).toBe(0.125);
    expect(evaluateNumericExpression(`3/4`, emptyVars, 'length')).toBe(0.75);
    expect(evaluateNumericExpression(`12in + 3.5"`, emptyVars, 'length')).toBe(15.5);
    expect(evaluateNumericExpression(`.5" + .25"`, emptyVars, 'length')).toBe(0.75);
    expect(evaluateNumericExpression(`2 * 3 1/2"`, emptyVars, 'length')).toBe(7);
    expect(evaluateNumericExpression(`3 1/2" / 2`, emptyVars, 'length')).toBe(1.75);
    expect(evaluateNumericExpression(`table_w - 2 * 3 1/2"`, vars, 'length')).toBe(41);
    expect(evaluateNumericExpression(`(table_w - 2 * leg_w) / 2`, vars, 'length')).toBe(20.5);
    expect(evaluateNumericExpression(`10 / 1/2"`, emptyVars, 'length')).toBe(20);
  });

  it('evaluates angle expressions and enforces unit mode restrictions', () => {
    const vars = new Map<string, number>([['ang', 30]]);

    expect(evaluateNumericExpression('30 / 2', emptyVars, 'angle')).toBe(15);
    expect(evaluateNumericExpression('-ang', vars, 'angle')).toBe(-30);
    expect(evaluateNumericExpression('-ang / 2', vars, 'angle')).toBe(-15);
    expect(evaluateNumericExpression('15° + 7.5°', emptyVars, 'angle')).toBe(22.5);
    expect(evaluateNumericExpression('45deg / 2', emptyVars, 'angle')).toBe(22.5);
    expect(evaluateNumericExpression('15 deg * 2', emptyVars, 'angle')).toBe(30);

    // Mode checks
    expect(() => evaluateNumericExpression('15°', emptyVars, 'length')).toThrow(/angle unit/i);
    expect(() => evaluateNumericExpression('15 deg', emptyVars, 'length')).toThrow(/angle unit/i);
    expect(() => evaluateNumericExpression('12"', emptyVars, 'angle')).toThrow(/length unit/i);
    expect(() => evaluateNumericExpression(`8'`, emptyVars, 'angle')).toThrow(/length unit/i);
    expect(() => evaluateNumericExpression('12in', emptyVars, 'angle')).toThrow(/length unit/i);

    // General 'any' mode (variable assignment) accepts both length and angle literals
    expect(evaluateNumericExpression('15 deg', emptyVars, 'any')).toBe(15);
    expect(evaluateNumericExpression(`8' 4"`, emptyVars, 'any')).toBe(100);
  });

  it('throws clear errors for undefined variables, division by zero, syntax errors, and non-finite results', () => {
    const vars = new Map<string, number>([['w', 10]]);

    expect(() => evaluateNumericExpression('missing + 1', vars, 'length')).toThrow(
      'Undefined variable "missing"',
    );
    expect(() => evaluateNumericExpression('10 / 0', vars, 'length')).toThrow('Division by zero');
    expect(() => evaluateNumericExpression('w / (2 - 2)', vars, 'length')).toThrow(
      'Division by zero',
    );
    expect(() => evaluateNumericExpression('1/0"', vars, 'length')).toThrow('Division by zero');
    expect(() => evaluateNumericExpression('3 1/0"', vars, 'length')).toThrow('Division by zero');
    expect(() => evaluateNumericExpression('3-1/0"', vars, 'length')).toThrow('Division by zero');
    expect(() => evaluateNumericExpression(`8' 1/0"`, vars, 'length')).toThrow('Division by zero');

    expect(() => evaluateNumericExpression('', vars, 'length')).toThrow(/empty/i);
    expect(() => evaluateNumericExpression('(1 + 2', vars, 'length')).toThrow(/unclosed/i);
    expect(() => evaluateNumericExpression('1 + 2)', vars, 'length')).toThrow(/unexpected/i);
    expect(() => evaluateNumericExpression('()', vars, 'length')).toThrow(/unexpected/i);
    expect(() => evaluateNumericExpression('1 + * 2', vars, 'length')).toThrow(/unexpected/i);
    expect(() => evaluateNumericExpression('1 +', vars, 'length')).toThrow(/unexpected end/i);
    expect(() => evaluateNumericExpression('12 34', vars, 'length')).toThrow(/unexpected token/i);
    expect(() => evaluateNumericExpression(`8'4'`, vars, 'length')).toThrow(/multiple feet/i);
    const overflowVars = new Map<string, number>([['huge', 1e308]]);
    expect(() => evaluateNumericExpression('huge * 10', overflowVars, 'length')).toThrow(
      /non-finite/i,
    );
  });

  it('tracks length/angle/scalar units through arithmetic and rejects unit mismatches', () => {
    const typedVars = new Map<string, ExprVarValue>([
      ['L1', { value: 37.573, unit: 'length' }],
      ['L2', { value: 4.25, unit: 'length' }],
      ['A1', { value: 52.67, unit: 'angle' }],
      ['A2', { value: 15, unit: 'angle' }],
      ['k', { value: 2, unit: 'scalar' }],
    ]);

    // Literal unit tags
    expect(evaluateNumericExpressionWithUnit('32"', typedVars, 'any')).toEqual({
      value: 32,
      unit: 'length',
    });
    expect(evaluateNumericExpressionWithUnit(`8'`, typedVars, 'any')).toEqual({
      value: 96,
      unit: 'length',
    });
    expect(evaluateNumericExpressionWithUnit('3 1/2"', typedVars, 'any')).toEqual({
      value: 3.5,
      unit: 'length',
    });
    expect(evaluateNumericExpressionWithUnit('15°', typedVars, 'any')).toEqual({
      value: 15,
      unit: 'angle',
    });
    expect(evaluateNumericExpressionWithUnit('15deg', typedVars, 'any')).toEqual({
      value: 15,
      unit: 'angle',
    });
    expect(evaluateNumericExpressionWithUnit('2', typedVars, 'any')).toEqual({
      value: 2,
      unit: 'scalar',
    });
    expect(evaluateNumericExpressionWithUnit('1/2', typedVars, 'any')).toEqual({
      value: 0.5,
      unit: 'scalar',
    });

    // Valid unit-preserving arithmetic
    expect(evaluateNumericExpressionWithUnit('L1 - 2"', typedVars, 'length')).toEqual({
      value: 35.573,
      unit: 'length',
    });
    expect(evaluateNumericExpressionWithUnit('L1 + 1', typedVars, 'length')).toEqual({
      value: 38.573,
      unit: 'length',
    });
    expect(evaluateNumericExpressionWithUnit('L1 / 2', typedVars, 'length')).toEqual({
      value: 18.7865,
      unit: 'length',
    });
    expect(evaluateNumericExpressionWithUnit('-A1 / 2', typedVars, 'angle')).toEqual({
      value: -26.335,
      unit: 'angle',
    });
    expect(evaluateNumericExpressionWithUnit('A1 + 5°', typedVars, 'angle')).toEqual({
      value: 57.67,
      unit: 'angle',
    });
    expect(evaluateNumericExpressionWithUnit('A1 - 2', typedVars, 'angle')).toEqual({
      value: 50.67,
      unit: 'angle',
    });
    expect(evaluateNumericExpressionWithUnit('A1 * k', typedVars, 'any')).toEqual({
      value: 105.34,
      unit: 'angle',
    });

    // Ratios collapse to scalar (usable in both length and angle contexts)
    const lenRatio = evaluateNumericExpressionWithUnit('L1 / L2', typedVars, 'any');
    expect(lenRatio.unit).toBe('scalar');
    expect(lenRatio.value).toBeCloseTo(37.573 / 4.25, 6);
    const angRatio = evaluateNumericExpressionWithUnit('A1 / A2', typedVars, 'any');
    expect(angRatio.unit).toBe('scalar');
    expect(angRatio.value).toBeCloseTo(52.67 / 15, 6);
    expect(evaluateNumericExpression('L1 / L2', typedVars, 'angle')).toBeCloseTo(
      37.573 / 4.25,
      6,
    );

    // Mixing length and angle throws across all operators
    expect(() => evaluateNumericExpression('L1 + A1', typedVars, 'any')).toThrow(
      'Cannot mix length and angle values',
    );
    expect(() => evaluateNumericExpression('L1 - A1', typedVars, 'any')).toThrow(
      'Cannot mix length and angle values',
    );
    expect(() => evaluateNumericExpression('L1 * A1', typedVars, 'any')).toThrow(
      'Cannot mix length and angle values',
    );
    expect(() => evaluateNumericExpression('L1 / A1', typedVars, 'any')).toThrow(
      'Cannot mix length and angle values',
    );
    expect(() => evaluateNumericExpression('32" + A1', typedVars, 'any')).toThrow(
      'Cannot mix length and angle values',
    );
    expect(() => evaluateNumericExpression('15° + L1', typedVars, 'any')).toThrow(
      'Cannot mix length and angle values',
    );

    // Final mode checks reject mismatched variable units
    expect(() => evaluateNumericExpression('A1', typedVars, 'length')).toThrow(
      'Cannot use angle expression as a length',
    );
    expect(() => evaluateNumericExpression('A1 / 2', typedVars, 'length')).toThrow(
      'Cannot use angle expression as a length',
    );
    expect(() => evaluateNumericExpression('L1', typedVars, 'angle')).toThrow(
      'Cannot use length expression as an angle',
    );
    expect(() => evaluateNumericExpression('L1 - 2', typedVars, 'angle')).toThrow(
      'Cannot use length expression as an angle',
    );
    expect(() => evaluateNumericExpression('L1 / 2', typedVars, 'angle')).toThrow(
      'Cannot use length expression as an angle',
    );
  });
});
