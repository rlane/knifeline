import { describe, expect, it } from 'vitest';
import {
  formatAngle,
  formatDecimalInches,
  formatFeetInches,
  formatInches,
  formatLengthWithDecimal,
  isExactFractionInch,
  parseAngle,
  parseLength,
  tryParseAngle,
  tryParseLength,
} from './units.ts';
import { lookupNominalLumber, NOMINAL_LUMBER_TABLE, parseStockProfile } from './lumber.ts';

describe('units.parseLength', () => {
  it('parses feet measurements', () => {
    expect(parseLength("8'")).toBe(96);
    expect(parseLength("4'")).toBe(48);
    expect(parseLength("8.5'")).toBe(102);
    expect(parseLength("-2'")).toBe(-24);
    expect(parseLength("0'")).toBe(0);
  });

  it('parses inches and decimals', () => {
    expect(parseLength('32"')).toBe(32);
    expect(parseLength('3.5"')).toBe(3.5);
    expect(parseLength('32')).toBe(32);
    expect(parseLength('0"')).toBe(0);
    expect(parseLength('.5"')).toBe(0.5);
    expect(parseLength('12in')).toBe(12);
    expect(parseLength('-3.25"')).toBe(-3.25);
  });

  it('parses fractions and mixed numbers (positive and negative)', () => {
    expect(parseLength('1/8"')).toBe(0.125);
    expect(parseLength('1/8')).toBe(0.125);
    expect(parseLength('3 1/2"')).toBe(3.5);
    expect(parseLength('3-1/2"')).toBe(3.5);
    expect(parseLength('-14 1/2"')).toBe(-14.5);
    expect(parseLength('-14-1/2"')).toBe(-14.5);
    expect(parseLength('-1/8"')).toBe(-0.125);
    expect(parseLength('5 3/16"')).toBeCloseTo(5.1875, 10);
  });

  it('parses combined feet and inches', () => {
    expect(parseLength(`8' 4 1/2"`)).toBe(100.5);
    expect(parseLength(`8' 4 1/4"`)).toBe(100.25);
    expect(parseLength(`8'-4 1/2"`)).toBe(100.5);
    expect(parseLength(`8'-0"`)).toBe(96);
    expect(parseLength(`8' 1/2"`)).toBe(96.5);
    expect(parseLength(`-8' 4 1/2"`)).toBe(-100.5);
  });

  it('rejects zero denominators and malformed inputs', () => {
    expect(() => parseLength('1/0"')).toThrow(/zero/i);
    expect(() => parseLength('3 1/0"')).toThrow(/zero/i);
    expect(() => parseLength(`8' 1/0"`)).toThrow(/zero/i);
    expect(() => parseLength('0/0')).toThrow(/zero/i);
    expect(() => parseLength('')).toThrow();
    expect(() => parseLength('abc')).toThrow();
    expect(() => parseLength(`8' 4'`)).toThrow();
    expect(() => parseLength('3/4/5"')).toThrow();
    expect(tryParseLength('1/0"').ok).toBe(false);
    expect(tryParseLength('3 1/2"')).toEqual({ ok: true, value: 3.5 });
  });
});

describe('units.parseAngle', () => {
  it('parses valid angles with or without suffix', () => {
    expect(parseAngle('15')).toBe(15);
    expect(parseAngle('-15°')).toBe(-15);
    expect(parseAngle('15deg')).toBe(15);
    expect(parseAngle('-22.5 deg')).toBe(-22.5);
    expect(parseAngle('0')).toBe(0);
    expect(parseAngle('84.9°')).toBe(84.9);
    expect(parseAngle('-84.9')).toBe(-84.9);
  });

  it('validates strict (-85°, +85°) bounds and rejects invalid syntax', () => {
    expect(() => parseAngle('85')).toThrow(/range/i);
    expect(() => parseAngle('-85°')).toThrow(/range/i);
    expect(() => parseAngle('90')).toThrow(/range/i);
    expect(() => parseAngle('-120deg')).toThrow(/range/i);
    expect(() => parseAngle('abc')).toThrow();
    expect(tryParseAngle('90').ok).toBe(false);
    expect(tryParseAngle('45°')).toEqual({ ok: true, value: 45 });
  });
});

describe('units formatting & round-trip', () => {
  it('formats inches to nearest 1/16"', () => {
    expect(formatInches(0)).toBe('0"');
    expect(formatInches(-0.001)).toBe('0"');
    expect(formatInches(3.5)).toBe('3 1/2"');
    expect(formatInches(0.125)).toBe('1/8"');
    expect(formatInches(32)).toBe('32"');
    expect(formatInches(-14.5)).toBe('-14 1/2"');
    expect(formatInches(-0.125)).toBe('-1/8"');
    expect(formatInches(3.99)).toBe('4"');
    expect(formatInches(1.0625)).toBe('1 1/16"');
  });

  it('round-trips arbitrary 1/16" values through formatInches and parseLength', () => {
    for (let ticks = -64; ticks <= 160; ticks += 3) {
      const value = ticks / 16;
      const formatted = formatInches(value);
      expect(parseLength(formatted)).toBeCloseTo(value, 10);
    }
  });

  it('formats feet-inches headers cleanly and round-trips through parseLength', () => {
    expect(formatFeetInches(96)).toBe(`8'-0"`);
    expect(formatFeetInches(120)).toBe(`10'-0"`);
    expect(formatFeetInches(144)).toBe(`12'-0"`);
    expect(formatFeetInches(100.5)).toBe(`8'-4 1/2"`);
    expect(formatFeetInches(95.99)).toBe(`8'-0"`);
    expect(formatFeetInches(0)).toBe(`0'-0"`);

    for (const val of [0, 6, 48, 96, 100.5, 144, 150.25]) {
      expect(parseLength(formatFeetInches(val))).toBeCloseTo(val, 10);
    }
  });

  it('formats angles cleanly', () => {
    expect(formatAngle(15)).toBe('15°');
    expect(formatAngle(-15.5)).toBe('-15.5°');
    expect(formatAngle(0)).toBe('0°');
  });

  it('formats exact decimal inches alongside 1/16" fractions only when non-exact', () => {
    expect(formatDecimalInches(37.57326)).toBe('37.573"');
    expect(formatDecimalInches(3.5)).toBe('3.500"');
    expect(formatDecimalInches(-1e-12)).toBe('0.000"');

    expect(isExactFractionInch(3.5)).toBe(true);
    expect(isExactFractionInch(32)).toBe(true);
    expect(isExactFractionInch(1 / 16)).toBe(true);
    expect(isExactFractionInch(37.57326)).toBe(false);

    expect(formatLengthWithDecimal(3.5)).toEqual({
      fraction: '3 1/2"',
      decimal: '3.500"',
      showDecimal: false,
      combined: '3 1/2"',
    });

    expect(formatLengthWithDecimal(37.57326)).toEqual({
      fraction: '37 9/16"',
      decimal: '37.573"',
      showDecimal: true,
      combined: '37 9/16" (37.573")',
    });
  });
});

describe('lumber nominal table & custom TxW parser', () => {
  it('contains all 17 US S4S nominal sizes from Section 3.1', () => {
    expect(Object.keys(NOMINAL_LUMBER_TABLE)).toHaveLength(17);

    const expected: Array<[string, number, number]> = [
      ['1x2', 0.75, 1.5],
      ['1x3', 0.75, 2.5],
      ['1x4', 0.75, 3.5],
      ['1x6', 0.75, 5.5],
      ['1x8', 0.75, 7.25],
      ['1x10', 0.75, 9.25],
      ['1x12', 0.75, 11.25],
      ['2x2', 1.5, 1.5],
      ['2x3', 1.5, 2.5],
      ['2x4', 1.5, 3.5],
      ['2x6', 1.5, 5.5],
      ['2x8', 1.5, 7.25],
      ['2x10', 1.5, 9.25],
      ['2x12', 1.5, 11.25],
      ['4x4', 3.5, 3.5],
      ['4x6', 3.5, 5.5],
      ['6x6', 5.5, 5.5],
    ];

    for (const [label, thickness, width] of expected) {
      const profile = parseStockProfile(label);
      expect(profile).toEqual({
        label,
        thickness,
        width,
        isNominal: true,
      });
    }

    expect(lookupNominalLumber('2X4')?.width).toBe(3.5);
    expect(lookupNominalLumber('3x5')).toBeNull();
  });

  it('parses custom TxW profiles with decimals, fractions, and quotes', () => {
    expect(parseStockProfile('1.25"x4.5"')).toEqual({
      label: '1.25"x4.5"',
      thickness: 1.25,
      width: 4.5,
      isNominal: false,
    });

    expect(parseStockProfile('3/4"x5-1/2"')).toEqual({
      label: '3/4"x5-1/2"',
      thickness: 0.75,
      width: 5.5,
      isNominal: false,
    });

    expect(parseStockProfile('2"x4"')).toEqual({
      label: '2"x4"',
      thickness: 2,
      width: 4,
      isNominal: false,
    });
  });

  it('rejects malformed or non-positive stock profiles', () => {
    expect(() => parseStockProfile('')).toThrow();
    expect(() => parseStockProfile('2x')).toThrow();
    expect(() => parseStockProfile('0"x4"')).toThrow(/positive/i);
    expect(() => parseStockProfile('-1"x4"')).toThrow(/positive/i);
    expect(() => parseStockProfile('1/0"x4"')).toThrow(/zero/i);
  });
});
