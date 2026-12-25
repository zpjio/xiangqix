import { describe, expect, it } from 'vitest';
import {
  decodeRedCpToEval,
  encodeEvalToRedCp,
  formatRedEvalLabel,
  normalizeEvalMate,
} from './evalFormat';

describe('evalFormat', () => {
  it('decodes regular centipawns and forced mates consistently', () => {
    expect(decodeRedCpToEval(185)).toEqual({ scorePawns: 1.85 });
    expect(decodeRedCpToEval(-420)).toEqual({ scorePawns: -4.2 });
    expect(decodeRedCpToEval(100_000 - 3)).toEqual({ scorePawns: 99, mateIn: 3 });
    expect(decodeRedCpToEval(-(100_000 - 2))).toEqual({ scorePawns: -99, mateIn: -2 });
    expect(decodeRedCpToEval(-100_000)).toEqual({ scorePawns: -99, mateIn: -1 });
  });

  it('formats compact strip, panel, bar, and table without 100x scale mismatch', () => {
    expect(formatRedEvalLabel(2.5, undefined, { style: 'compact' })).toBe('+2.50');
    expect(formatRedEvalLabel(-1.35, undefined, { style: 'compact' })).toBe('-1.35');
    expect(formatRedEvalLabel(0, undefined, { style: 'compact' })).toBe('0.00');
    expect(formatRedEvalLabel(2.5, undefined, { style: 'panel' })).toBe('红+2.50');
    expect(formatRedEvalLabel(-1.35, undefined, { style: 'panel' })).toBe('黑+1.35');
    expect(formatRedEvalLabel(0, undefined, { style: 'panel' })).toBe('均势');
    expect(formatRedEvalLabel(99, 3, { style: 'compact' })).toBe('红杀3');
    expect(formatRedEvalLabel(-99, -2, { style: 'compact' })).toBe('黑杀2');
    expect(formatRedEvalLabel(99, 3, { style: 'bar' })).toBe('杀3');
    expect(formatRedEvalLabel(99, 3, { style: 'table' })).toBe('红杀3');
    expect(formatRedEvalLabel(1.25, undefined, { style: 'panel', bound: 'lowerbound' })).toBe('≥红+1.25');
    expect(formatRedEvalLabel(1.25, undefined, { style: 'panel', bound: 'upperbound' })).toBe('≤红+1.25');
  });

  it('normalizes legacy >=900 mate sentinel scores and round-trips to redCp', () => {
    expect(normalizeEvalMate(997, undefined)).toEqual({ scorePawns: 99, mateIn: 3 });
    expect(normalizeEvalMate(-998, undefined)).toEqual({ scorePawns: -99, mateIn: -2 });
    expect(encodeEvalToRedCp(99, 3)).toBe(99_997);
    expect(encodeEvalToRedCp(-99, -2)).toBe(-99_998);
    expect(encodeEvalToRedCp(1.45)).toBe(145);
  });
});
