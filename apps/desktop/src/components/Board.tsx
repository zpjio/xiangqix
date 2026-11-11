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

/** Cell-center coords in the shared 9×10 viewBox (matches hit grid / arrows). */
function BoardLines({ flipped }: { flipped: boolean }) {
  const xOf = (file: number) => (flipped ? 8 - file : file) + 0.5;
  const yOf = (rank: number) => (flipped ? rank : 9 - rank) + 0.5;

  const lines: ReactNode[] = [];

  for (let rank = 0; rank < RANKS; rank++) {
    lines.push(
      <line
        key={`h${rank}`}
        x1={xOf(0)}
        y1={yOf(rank)}
        x2={xOf(8)}
        y2={yOf(rank)}
        className="xq-board-line"
      />,
    );
  }

  for (let file = 0; file < FILES; file++) {
    const x = xOf(file);
    lines.push(
      <line
        key={`v0-${file}`}
        x1={x}
        y1={yOf(0)}
        x2={x}
        y2={yOf(4)}
        className="xq-board-line"
      />,
      <line
        key={`v1-${file}`}
        x1={x}
        y1={yOf(5)}
        x2={x}
        y2={yOf(9)}
        className="xq-board-line"
      />,
    );
  }

  const palace = (
    f0: number,
    r0: number,
    f1: number,
    r1: number,
    key: string,
  ) => (
    <g key={key}>
      <line
        x1={xOf(f0)}
        y1={yOf(r0)}
        x2={xOf(f1)}
        y2={yOf(r1)}
        className="xq-board-line"
      />
      <line
        x1={xOf(f1)}
        y1={yOf(r0)}
        x2={xOf(f0)}
        y2={yOf(r1)}
        className="xq-board-line"
      />
    </g>
  );

  const riverMidY = (yOf(4) + yOf(5)) / 2;
  const leftLabel = flipped ? "汉界" : "楚河";
  const rightLabel = flipped ? "楚河" : "汉界";

  return (
    <svg
      className="xq-board-svg"
      viewBox="0 0 9 10"
      preserveAspectRatio="none"
      aria-hidden
    >
      {lines}
      {palace(3, 0, 5, 2, "pal-red")}
      {palace(3, 7, 5, 9, "pal-black")}
      <rect
        x={xOf(0)}
        y={Math.min(yOf(0), yOf(9))}
        width={Math.abs(xOf(8) - xOf(0))}
        height={Math.abs(yOf(9) - yOf(0))}
        fill="none"
        className="xq-board-rim"
      />
      <text
        x={(xOf(0) + xOf(3)) / 2}
        y={riverMidY}
        className="xq-board-river-text"
        textAnchor="middle"
        dominantBaseline="middle"
      >
        {leftLabel}
      </text>
      <text
        x={(xOf(5) + xOf(8)) / 2}
        y={riverMidY}
        className="xq-board-river-text"
        textAnchor="middle"
        dominantBaseline="middle"
      >
        {rightLabel}
      </text>
    </svg>
  );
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

      cells.push(
        <button
          key={squareToUci(file, rank)}
          type="button"
          className={[
            "xq-square",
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
        <BoardLines flipped={flipped} />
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
                stroke="var(--xq-arrow)"
                strokeOpacity={opacity}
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
              <path d="M0,0 L4,2 L0,4 Z" fill="var(--xq-arrow)" />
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
