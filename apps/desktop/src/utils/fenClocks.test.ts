import { describe, expect, it } from 'vitest';
import { createInitialPieces, fenClocksFromLinearMoves, piecesToFen } from './xiangqiRules';

describe('fenClocksFromLinearMoves', () => {
  it('counts quiet halfmoves and fullmoves from red start', () => {
    const quiet = [{}, {}, {}];
    expect(fenClocksFromLinearMoves(quiet, 3, 'red')).toEqual({ halfmove: 3, fullmove: 2 });
  });

  it('resets halfmove after a capture', () => {
    const moves = [{}, { captured: { id: 'x' } }, {}, {}];
    expect(fenClocksFromLinearMoves(moves, 4, 'red')).toEqual({ halfmove: 2, fullmove: 3 });
  });

  it('piecesToFen writes provided clocks', () => {
    const fen = piecesToFen(createInitialPieces('even'), 'black', { halfmove: 5, fullmove: 4 });
    expect(fen.endsWith(' b - - 5 4')).toBe(true);
  });
});
