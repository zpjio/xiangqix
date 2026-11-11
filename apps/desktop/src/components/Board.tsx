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
  hints?: SquareRef[];
  arrows?: Array<{ from: SquareRef; to: SquareRef; rank: number }>;
  /** When true, black side is at the bottom (visual flip). */
  flipped?: boolean;
  onSquareClick: (sq: SquareRef) => void;
};

function sameSq(a: SquareRef | null | undefined, b: SquareRef): boolean {
  return !!a && a.file === b.file && a.rank === b.rank;
}

function uciToSq(uci: string): SquareRef | null {
  if (uci.length < 2) return null;
  const file = uci.charCodeAt(0) - 97;
  const rank = Number(uci[1]);
  if (file < 0 || file > 8 || Number.isNaN(rank) || rank < 0 || rank > 9) {
    return null;
  }
  return { file, rank };
}

export function pvToArrow(
  pv: string,
  rank: number,
): { from: SquareRef; to: SquareRef; rank: number } | null {
  const first = pv.trim().split(/\s+/)[0];
  if (!first || first.length < 4) return null;
  const from = uciToSq(first.slice(0, 2));
  const to = uciToSq(first.slice(2, 4));
  if (!from || !to) return null;
  return { from, to, rank };
}

export function Board({
  board,
  selected,
  lastMove,
  hints = [],
  arrows = [],
  flipped = false,
  onSquareClick,
}: BoardProps) {
  const cells: ReactNode[] = [];

  for (let displayRow = 0; displayRow < RANKS; displayRow++) {
    const rank = flipped ? displayRow : RANKS - 1 - displayRow;
    for (let displayFile = 0; displayFile < FILES; displayFile++) {
      const file = flipped ? FILES - 1 - displayFile : displayFile;
      const piece = board[rank][file] as PieceChar | null;
      const sq = { file, rank };
      const isSelected = sameSq(selected, sq);
      const isLast =
        sameSq(lastMove?.from ?? null, sq) || sameSq(lastMove?.to ?? null, sq);
      const isHint = hints.some((h) => sameSq(h, sq));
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
            isHint ? "xq-square--hint" : "",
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

  const fileLabels = flipped
    ? "ihgfedcba".split("")
    : "abcdefghi".split("");

  return (
    <div className="xq-board-wrap">
      <div
        className="xq-board"
        role="grid"
        aria-label="象棋棋盘"
        style={{ gridTemplateColumns: `repeat(${FILES}, 1fr)` }}
      >
        {cells}
        <svg className="xq-arrows" viewBox="0 0 9 10" preserveAspectRatio="none">
          {arrows.map((a, i) => {
            const x1 = (flipped ? 8 - a.from.file : a.from.file) + 0.5;
            const y1 = flipped ? a.from.rank + 0.5 : 9.5 - a.from.rank;
            const x2 = (flipped ? 8 - a.to.file : a.to.file) + 0.5;
            const y2 = flipped ? a.to.rank + 0.5 : 9.5 - a.to.rank;
            const opacity = Math.max(0.35, 1 - a.rank * 0.2);
            return (
              <line
                key={`${a.from.file}${a.from.rank}-${a.to.file}${a.to.rank}-${i}`}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={`rgba(196, 92, 38, ${opacity})`}
                strokeWidth={0.12}
                markerEnd="url(#xqArrow)"
              />
            );
          })}
          <defs>
            <marker
              id="xqArrow"
              markerWidth="4"
              markerHeight="4"
              refX="3"
              refY="2"
              orient="auto"
            >
              <path d="M0,0 L4,2 L0,4 Z" fill="rgba(196, 92, 38, 0.9)" />
            </marker>
          </defs>
        </svg>
      </div>
      <div className="xq-board-files" aria-hidden>
        {fileLabels.map((f) => (
          <span key={f}>{f}</span>
        ))}
      </div>
    </div>
  );
}
