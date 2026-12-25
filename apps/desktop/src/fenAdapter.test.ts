import { describe, expect, it } from 'vitest';
import { INITIAL_FEN } from './constants/xiangqiConstants';
import {
  analysisLinesToMultiPv,
  parseFenToPieces,
  parseUciMove,
} from './fenAdapter';
import {
  getEngineTelemetrySnapshot,
  patchEngineElapsed,
  publishEngineTelemetry,
  resetEngineTelemetry,
} from './state/engineTelemetryStore';

describe('fenAdapter & dual-engine helpers', () => {
  it('parses standard UCI, uppercase ICCS, and hyphenated UCCI moves', () => {
    const std = parseUciMove('h2e2');
    const upper = parseUciMove('H2E2');
    const hyphenUpper = parseUciMove('H2-E2');
    const hyphenLower = parseUciMove('h2-e2');

    expect(std).toEqual({ from: { row: 7, col: 7 }, to: { row: 7, col: 4 } });
    expect(upper).toEqual(std);
    expect(hyphenUpper).toEqual(std);
    expect(hyphenLower).toEqual(std);
  });

  it('converts mate scores and uppercase UCCI PV lines into MultiPV structures', () => {
    const parsedFen = parseFenToPieces(INITIAL_FEN);
    expect(parsedFen).not.toBeNull();
    const pieces = parsedFen!.pieces;

    const redMate = analysisLinesToMultiPv(pieces, 'red', [
      {
        multipv: 1,
        depth: 22,
        scoreCp: 100_000 - 3,
        nodes: 120000,
        nps: 600000,
        pv: 'H2-E2 H9-G7',
        bestmove: 'H2-E2',
      },
    ]);
    expect(redMate.lines).toHaveLength(1);
    expect(redMate.lines[0]?.mate).toBe(3);
    expect(redMate.lines[0]?.firstMove.notation).toBe('炮二平五');
    expect(redMate.lines[0]?.pvMoves).toEqual(['炮二平五', '马8进7']);
    expect(redMate.arrows[0]?.scoreText).toBe('红杀3');

    const blackTurnMate = analysisLinesToMultiPv(pieces, 'black', [
      {
        multipv: 1,
        depth: 18,
        scoreCp: 100_000 - 2,
        pv: 'h9g7',
      },
    ]);
    expect(blackTurnMate.lines[0]?.mate).toBe(-2);
    expect(blackTurnMate.arrows[0]?.scoreText).toBe('黑杀2');
  });

  it('tracks primary and secondary engine telemetry independently', () => {
    resetEngineTelemetry('primary');
    resetEngineTelemetry('secondary');

    publishEngineTelemetry('primary', { depth: 20, nps: 1500, nodes: 500000 });
    publishEngineTelemetry('secondary', { depth: 16, nps: 980, nodes: 240000 });
    patchEngineElapsed('secondary', 1250);

    expect(getEngineTelemetrySnapshot('primary').depth).toBe(20);
    expect(getEngineTelemetrySnapshot('secondary').depth).toBe(16);
    expect(getEngineTelemetrySnapshot('secondary').nps).toBe(980);
    expect(getEngineTelemetrySnapshot('secondary').elapsedMs).toBe(1250);

    resetEngineTelemetry('secondary');
    expect(getEngineTelemetrySnapshot('secondary').depth).toBe(0);
    expect(getEngineTelemetrySnapshot('primary').depth).toBe(20);
    resetEngineTelemetry('primary');
  });

  it('deduplicates first moves, sorts strictly by STM score, and flips UCI bounds on Black turn', () => {
    const parsedFen = parseFenToPieces(INITIAL_FEN);
    expect(parsedFen).not.toBeNull();
    const pieces = parsedFen!.pieces;

    // Duplicate h2e2 across depths + inverted raw order
    const resRed = analysisLinesToMultiPv(pieces, 'red', [
      { multipv: 1, depth: 12, scoreCp: 20, pv: 'b0c2 b9c7' },
      { multipv: 2, depth: 11, scoreCp: 10, pv: 'h2e2 h9g7' },
      { multipv: 3, depth: 13, scoreCp: 55, pv: 'h2e2 h9g7 h0g2', bound: 'lowerbound' },
    ]);
    expect(resRed.lines).toHaveLength(2);
    expect(resRed.lines[0]?.firstMove.notation).toBe('炮二平五');
    expect(resRed.lines[0]?.multipv).toBe(1);
    expect(resRed.lines[0]?.bound).toBe('lowerbound');
    expect(resRed.lines[1]?.firstMove.notation).toBe('马八进七');
    expect(resRed.lines[1]?.multipv).toBe(2);

    // On Black turn, STM lowerbound becomes Red upperbound
    const resBlack = analysisLinesToMultiPv(pieces, 'black', [
      { multipv: 1, depth: 12, scoreCp: 80, pv: 'h9g7', bound: 'lowerbound' },
    ]);
    expect(resBlack.lines[0]?.scoreCp).toBe(-0.8);
    expect(resBlack.lines[0]?.bound).toBe('upperbound');
  });
});
