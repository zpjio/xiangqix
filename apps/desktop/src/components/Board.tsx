import { useEffect, useState, type ReactNode } from "react";
import {
  FILES,
  RANKS,
  type BoardGrid,
  type PieceChar,
  type Side,
  pieceLabel,
  pieceSide,
  squareToUci,
} from "../fen";

export type SquareRef = { file: number; rank: number };

export type MoveAnim = {
  from: SquareRef;
  to: SquareRef;
  piece: PieceChar;
  /** Piece removed from `to` (shown fading while flyer travels). */
  captured?: PieceChar | null;
};

type BoardProps = {
  board: BoardGrid;
  selected: SquareRef | null;
  lastMove: { from: SquareRef; to: SquareRef } | null;
  hints?: SquareRef[];
  arrows?: Array<{ from: SquareRef; to: SquareRef; rank: number }>;
  /** When true, black side is at the bottom (visual flip). */
  flipped?: boolean;
  sideToMove?: Side;
  rejectSq?: SquareRef | null;
  /** King square of the side to move when in check / mate. */
  checkSq?: SquareRef | null;
  moveAnim?: MoveAnim | null;
  /** When false, square clicks are ignored (e.g. spectate connect). */
  interactive?: boolean;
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

function displayPos(
  sq: SquareRef,
  flipped: boolean,
): { col: number; row: number } {
  return {
    col: flipped ? 8 - sq.file : sq.file,
    row: flipped ? sq.rank : 9 - sq.rank,
  };
}

/** Cannon / pawn position ticks (standard 炮位·兵位「+」). */
const POSITION_MARKS: Array<[number, number]> = [
  [1, 2],
  [7, 2],
  [0, 3],
  [2, 3],
  [4, 3],
  [6, 3],
  [8, 3],
  [0, 6],
  [2, 6],
  [4, 6],
  [6, 6],
  [8, 6],
  [1, 7],
  [7, 7],
];

function positionMark(
  x: number,
  y: number,
  key: string,
): ReactNode {
  const gap = 0.055;
  const arm = 0.13;
  const segs: Array<[number, number, number, number]> = [
    // top-left
    [x - gap - arm, y - gap, x - gap, y - gap],
    [x - gap, y - gap - arm, x - gap, y - gap],
    // top-right
    [x + gap, y - gap, x + gap + arm, y - gap],
    [x + gap, y - gap - arm, x + gap, y - gap],
    // bottom-left
    [x - gap - arm, y + gap, x - gap, y + gap],
    [x - gap, y + gap, x - gap, y + gap + arm],
    // bottom-right
    [x + gap, y + gap, x + gap + arm, y + gap],
    [x + gap, y + gap, x + gap, y + gap + arm],
  ];
  return (
    <g key={key} className="xq-board-mark">
      {segs.map(([x1, y1, x2, y2], i) => (
        <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} />
      ))}
    </g>
  );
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

  const diag = (
    f0: number,
    r0: number,
    f1: number,
    r1: number,
    className: string,
    key: string,
  ) => (
    <line
      key={key}
      x1={xOf(f0)}
      y1={yOf(r0)}
      x2={xOf(f1)}
      y2={yOf(r1)}
      className={className}
    />
  );

  const palace = (
    f0: number,
    r0: number,
    f1: number,
    r1: number,
    key: string,
  ) => (
    <g key={key}>
      {diag(f0, r0, f1, r1, "xq-board-line xq-board-line--palace", `${key}-a`)}
      {diag(f1, r0, f0, r1, "xq-board-line xq-board-line--palace", `${key}-b`)}
    </g>
  );

  /** 象走田字 — diagonals of each elephant field (both camps). */
  const elephantField = (
    homeFile: number,
    homeRank: number,
    towardRiver: 1 | -1,
    key: string,
  ) => {
    const mid = homeRank + towardRiver * 2;
    const far = homeRank + towardRiver * 4;
    const cls = "xq-board-line xq-board-line--elephant";
    return (
      <g key={key}>
        {diag(homeFile, homeRank, homeFile - 2, mid, cls, `${key}-a`)}
        {diag(homeFile, homeRank, homeFile + 2, mid, cls, `${key}-b`)}
        {diag(homeFile - 2, mid, homeFile, far, cls, `${key}-c`)}
        {diag(homeFile + 2, mid, homeFile, far, cls, `${key}-d`)}
      </g>
    );
  };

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
      {elephantField(2, 0, 1, "ele-red-l")}
      {elephantField(6, 0, 1, "ele-red-r")}
      {elephantField(2, 9, -1, "ele-black-l")}
      {elephantField(6, 9, -1, "ele-black-r")}
      {POSITION_MARKS.map(([f, r]) =>
        positionMark(xOf(f), yOf(r), `m-${f}-${r}`),
      )}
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

function FlyingPiece({
  anim,
  flipped,
}: {
  anim: MoveAnim;
  flipped: boolean;
}) {
  const from = displayPos(anim.from, flipped);
  const to = displayPos(anim.to, flipped);
  const [phase, setPhase] = useState<"from" | "to">("from");

  useEffect(() => {
    setPhase("from");
    let id2 = 0;
    // Double rAF so the browser paints the start square before transitioning.
    const id1 = requestAnimationFrame(() => {
      id2 = requestAnimationFrame(() => setPhase("to"));
    });
    return () => {
      cancelAnimationFrame(id1);
      cancelAnimationFrame(id2);
    };
  }, [anim.from.file, anim.from.rank, anim.to.file, anim.to.rank, anim.piece]);

  const pos = phase === "from" ? from : to;

  return (
    <div
      className={`xq-piece xq-piece--fly xq-piece--${pieceSide(anim.piece)}`}
      style={{
        left: `${((pos.col + 0.5) / FILES) * 100}%`,
        top: `${((pos.row + 0.5) / RANKS) * 100}%`,
      }}
      aria-hidden
    >
      {pieceLabel(anim.piece)}
    </div>
  );
}

function CapturedPiece({
  piece,
  at,
  flipped,
}: {
  piece: PieceChar;
  at: SquareRef;
  flipped: boolean;
}) {
  const pos = displayPos(at, flipped);
  return (
    <div
      className={`xq-piece xq-piece--captured xq-piece--${pieceSide(piece)}`}
      style={{
        left: `${((pos.col + 0.5) / FILES) * 100}%`,
        top: `${((pos.row + 0.5) / RANKS) * 100}%`,
        width: "calc(100% / 9 * 0.84)",
      }}
      aria-hidden
    >
      {pieceLabel(piece)}
    </div>
  );
}

export function Board({
  board,
  selected,
  lastMove,
  hints = [],
  arrows = [],
  flipped = false,
  sideToMove = "red",
  rejectSq = null,
  checkSq = null,
  moveAnim = null,
  interactive = true,
  onSquareClick,
}: BoardProps) {
  const cells: ReactNode[] = [];
  /** Board already has the piece on `to`; hide it while the flyer travels. */
  const hideAt = moveAnim?.to ?? null;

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
      const isCaptureHint = isHint && !!piece;
      const isReject = sameSq(rejectSq, sq);
      const isCheck = sameSq(checkSq, sq);
      const isOwn = !!piece && pieceSide(piece) === sideToMove;
      const hidePiece = !!hideAt && sameSq(hideAt, sq);

      cells.push(
        <button
          key={squareToUci(file, rank)}
          type="button"
          className={[
            "xq-square",
            isSelected ? "xq-square--selected" : "",
            isLast ? "xq-square--last" : "",
            isHint && !isCaptureHint ? "xq-square--hint" : "",
            isCaptureHint ? "xq-square--hint-capture" : "",
            isReject ? "xq-square--reject" : "",
            isCheck ? "xq-square--check" : "",
            isOwn ? "xq-square--own" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          aria-label={squareToUci(file, rank)}
          disabled={!interactive}
          onClick={() => {
            if (interactive) onSquareClick(sq);
          }}
        >
          {piece && !hidePiece ? (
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

  // File labels: Chinese by red's edge, Arabic by black's (九…一 ↔ 9…1).
  const CN_FILES = ["九", "八", "七", "六", "五", "四", "三", "二", "一"];
  const AR_FILES = ["9", "8", "7", "6", "5", "4", "3", "2", "1"];
  const bottomLabels = flipped ? AR_FILES : CN_FILES;
  const topLabels = flipped ? CN_FILES : AR_FILES;
  const bottomKind = flipped ? "ar" : "cn";
  const topKind = flipped ? "cn" : "ar";

  const lastPath =
    lastMove && !moveAnim
      ? {
          x1: (flipped ? 8 - lastMove.from.file : lastMove.from.file) + 0.5,
          y1: flipped ? lastMove.from.rank + 0.5 : 9.5 - lastMove.from.rank,
          x2: (flipped ? 8 - lastMove.to.file : lastMove.to.file) + 0.5,
          y2: flipped ? lastMove.to.rank + 0.5 : 9.5 - lastMove.to.rank,
        }
      : null;

  return (
    <div className="xq-board-wrap">
      {/*
        Overlays must NOT be CSS-grid children of the 9×10 hit grid — absolute
        items still consume auto-placement slots and unequal/auto rows drift
        off the SVG intersections (选中环 / 提示点对不齐).
      */}
      <div
        className={`xq-board-files xq-board-files--top xq-board-files--${topKind}`}
        aria-hidden
      >
        {topLabels.map((f) => (
          <span key={`t-${f}`}>{f}</span>
        ))}
      </div>
      <div className="xq-board" aria-label="象棋棋盘">
        <div
          className="xq-board-grid"
          role="grid"
          style={{
            gridTemplateColumns: `repeat(${FILES}, 1fr)`,
            gridTemplateRows: `repeat(${RANKS}, 1fr)`,
          }}
        >
          {cells}
        </div>
        <BoardLines flipped={flipped} />
        {moveAnim?.captured ? (
          <CapturedPiece
            piece={moveAnim.captured}
            at={moveAnim.to}
            flipped={flipped}
          />
        ) : null}
        {moveAnim ? (
          <FlyingPiece
            key={`${moveAnim.from.file}${moveAnim.from.rank}-${moveAnim.to.file}${moveAnim.to.rank}`}
            anim={moveAnim}
            flipped={flipped}
          />
        ) : null}
        <svg className="xq-arrows" viewBox="0 0 9 10" preserveAspectRatio="none">
          {lastPath ? (
            <line
              className="xq-last-path"
              x1={lastPath.x1}
              y1={lastPath.y1}
              x2={lastPath.x2}
              y2={lastPath.y2}
            />
          ) : null}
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
      <div
        className={`xq-board-files xq-board-files--bottom xq-board-files--${bottomKind}`}
        aria-hidden
      >
        {bottomLabels.map((f) => (
          <span key={`b-${f}`}>{f}</span>
        ))}
      </div>
    </div>
  );
}
