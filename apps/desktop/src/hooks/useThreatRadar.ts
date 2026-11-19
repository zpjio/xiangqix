import { useEffect, useState } from 'react';
import { isTauriRuntime, queryTacticalThreats } from '../engineBridge';
import { boardFen, parseUciMove } from '../fenAdapter';
import type { Camp, MultiPVArrow, Piece, PieceType, Position, WorkspaceMode } from '../types/xiangqi';
import {
  buildBoardGrid,
  formatChineseMoveNotation,
  getLegalMovesForPiece,
  getPieceAt,
  getSafeLegalMovesForPiece,
  isCampInCheck,
} from '../utils/xiangqiRules';

const PIECE_VALUES_CP: Record<PieceType, number> = {
  general: 10_000,
  chariot: 900,
  cannon: 450,
  horse: 400,
  advisor: 200,
  elephant: 200,
  soldier: 100,
};

function pieceValueCp(piece: Piece): number {
  if (piece.type === 'soldier') {
    const crossed = piece.camp === 'red' ? piece.row <= 4 : piece.row >= 5;
    return crossed ? 200 : 100;
  }
  return PIECE_VALUES_CP[piece.type];
}

function computeLocalThreats(
  pieces: Piece[],
  sideToMove: Camp,
): Array<{ from: Position; to: Position; kind: string; gainCp: number }> {
  const attackerCamp: Camp = sideToMove === 'red' ? 'black' : 'red';
  const grid = buildBoardGrid(pieces);
  const candidates: Array<{ from: Position; to: Position; kind: string; gainCp: number }> = [];

  for (const attacker of pieces) {
    if (attacker.camp !== attackerCamp) continue;
    const from = { row: attacker.row, col: attacker.col };
    const pseudo = getLegalMovesForPiece(attacker, pieces, grid);
    for (const to of pseudo) {
      const target = getPieceAt(pieces, to.row, to.col);
      if (!target || target.camp !== sideToMove) continue;
      if (target.type === 'general') {
        candidates.push({ from, to, kind: 'check', gainCp: 10_000 });
        continue;
      }
      const nextPieces = pieces
        .filter((p) => !(p.row === to.row && p.col === to.col))
        .map((p) => (p.id === attacker.id ? { ...p, row: to.row, col: to.col } : p));
      const nextGrid = buildBoardGrid(nextPieces);
      if (isCampInCheck(nextPieces, attackerCamp, nextGrid) !== null) {
        continue;
      }
      const defended = nextPieces.some(
        (def) =>
          def.camp === sideToMove &&
          getSafeLegalMovesForPiece(def, nextPieces, nextGrid).some(
            (r) => r.row === to.row && r.col === to.col,
          ),
      );
      const targetVal = pieceValueCp(target);
      const attackerVal = pieceValueCp(attacker);
      if (!defended) {
        candidates.push({ from, to, kind: 'hanging', gainCp: targetVal });
      } else if (targetVal > attackerVal) {
        candidates.push({
          from,
          to,
          kind: 'unequal_trade',
          gainCp: targetVal - attackerVal,
        });
      }
    }
  }

  candidates.sort((a, b) => b.gainCp - a.gainCp);
  return candidates;
}

/**
 * Computes tactical threats on the legal board via local rules (Rust `rules_tactical_threats`
 * in Tauri or TS raycast fallback in Web preview), without interrupting any engine stream or
 * creating illegal inverted-turn FENs.
 */
export function useThreatRadar(opts: {
  enabled: boolean;
  workspace: WorkspaceMode;
  pieces: Piece[];
  turn: Camp;
}): MultiPVArrow | null {
  const { enabled, workspace, pieces, turn } = opts;
  const [threatArrow, setThreatArrow] = useState<MultiPVArrow | null>(null);

  useEffect(() => {
    if (!enabled || workspace !== 'study') {
      setThreatArrow(null);
      return;
    }

    let cancelled = false;

    const toArrow = (
      from: Position,
      to: Position,
      kind: string,
    ): MultiPVArrow | null => {
      const piece = getPieceAt(pieces, from.row, from.col);
      if (!piece) return null;
      const notation = formatChineseMoveNotation(piece, from, to, pieces);
      const tag = kind === 'check' ? '将军' : '预警';
      return {
        rank: 99,
        from,
        to,
        scoreText: `${tag} ${notation}`,
        notation,
        isThreat: true,
      };
    };

    if (!isTauriRuntime()) {
      const top = computeLocalThreats(pieces, turn)[0];
      setThreatArrow(top ? toArrow(top.from, top.to, top.kind) : null);
      return;
    }

    const fen = boardFen(pieces, turn);
    void (async () => {
      const list = await queryTacticalThreats(fen);
      if (cancelled) return;
      const top = list[0];
      if (!top) {
        setThreatArrow(null);
        return;
      }
      const parsed = parseUciMove(`${top.from}${top.to}`);
      if (!parsed) {
        setThreatArrow(null);
        return;
      }
      setThreatArrow(toArrow(parsed.from, parsed.to, top.kind));
    })();

    return () => {
      cancelled = true;
    };
  }, [enabled, workspace, pieces, turn]);

  return threatArrow;
}
