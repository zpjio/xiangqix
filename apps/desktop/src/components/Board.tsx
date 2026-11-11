import type { ReactNode } from "react";
import {
  FILES,
  RANKS,
  type BoardGrid,
  type PieceChar,
  pieceLabel,
  pieceSide,
  squareToUci,
} from "../fen";

export type SquareRef = { file: number; rank: number };

type BoardProps = {
  board: BoardGrid;
  selected: SquareRef | null;
  lastMove: { from: SquareRef; to: SquareRef } | null;
  onSquareClick: (sq: SquareRef) => void;
};

function sameSq(a: SquareRef | null, b: SquareRef): boolean {
  return !!a && a.file === b.file && a.rank === b.rank;
}

export function Board({ board, selected, lastMove, onSquareClick }: BoardProps) {
  const cells: ReactNode[] = [];

  // Render top → bottom: black back rank (rank 9) to red bottom (rank 0)
  for (let displayRow = 0; displayRow < RANKS; displayRow++) {
    const rank = RANKS - 1 - displayRow;
    for (let file = 0; file < FILES; file++) {
      const piece = board[rank][file] as PieceChar | null;
      const sq = { file, rank };
      const isSelected = sameSq(selected, sq);
      const isLast =
        sameSq(lastMove?.from ?? null, sq) || sameSq(lastMove?.to ?? null, sq);
      const river = rank === 4 || rank === 5;
      const dark = (file + rank) % 2 === 1;

      cells.push(
        <button
          key={squareToUci(file, rank)}
          type="button"
          className={[
            "xq-square",
            dark ? "xq-square--dark" : "xq-square--light",
            river ? "xq-square--river" : "",
            isSelected ? "xq-square--selected" : "",
            isLast ? "xq-square--last" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          aria-label={squareToUci(file, rank)}
          onClick={() => onSquareClick(sq)}
        >
          {piece ? (
            <span
              className={`xq-piece xq-piece--${pieceSide(piece)}`}
              data-fen={piece}
            >
              {pieceLabel(piece)}
            </span>
          ) : null}
        </button>,
      );
    }
  }

  return (
    <div className="xq-board-wrap">
      <div
        className="xq-board"
        role="grid"
        aria-label="象棋棋盘"
        style={{ gridTemplateColumns: `repeat(${FILES}, 1fr)` }}
      >
        {cells}
      </div>
      <div className="xq-board-files" aria-hidden>
        {"abcdefghi".split("").map((f) => (
          <span key={f}>{f}</span>
        ))}
      </div>
    </div>
  );
}
