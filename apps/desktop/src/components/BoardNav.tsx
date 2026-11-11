type BoardNavProps = {
  viewPly: number;
  moveCount: number;
  flipped: boolean;
  onFirst: () => void;
  onPrev: () => void;
  onNext: () => void;
  onLast: () => void;
  onFlip: () => void;
  onNewGame: () => void;
};

/** ChessBase / 皮卡鱼-style controls under the board. */
export function BoardNav({
  viewPly,
  moveCount,
  flipped,
  onFirst,
  onPrev,
  onNext,
  onLast,
  onFlip,
  onNewGame,
}: BoardNavProps) {
  const atStart = viewPly <= 0;
  const atEnd = viewPly >= moveCount;

  return (
    <nav className="xq-board-nav" aria-label="棋盘操作">
      <div className="xq-board-nav__group" role="group" aria-label="着法步进">
        <button
          type="button"
          className="xq-btn xq-btn--icon"
          disabled={atStart}
          title="开局 · Home"
          aria-label="到开局"
          onClick={onFirst}
        >
          |◀
        </button>
        <button
          type="button"
          className="xq-btn xq-btn--icon"
          disabled={atStart}
          title="上一手 · ←"
          aria-label="上一手局面"
          onClick={onPrev}
        >
          ◀
        </button>
        <button
          type="button"
          className="xq-btn xq-btn--icon"
          disabled={atEnd}
          title="下一手 · →"
          aria-label="下一手局面"
          onClick={onNext}
        >
          ▶
        </button>
        <button
          type="button"
          className="xq-btn xq-btn--icon"
          disabled={atEnd}
          title="末手 · End"
          aria-label="到末手"
          onClick={onLast}
        >
          ▶|
        </button>
      </div>
      <div className="xq-board-nav__group" role="group" aria-label="视角与开局">
        <button
          type="button"
          className="xq-btn"
          onClick={onFlip}
          title={flipped ? "红方在上 · F" : "红方在下 · F"}
          aria-pressed={flipped}
          aria-label="翻转棋盘"
        >
          翻转
        </button>
        <button
          type="button"
          className="xq-btn"
          title="清空着法，回到标准开局"
          aria-label="新开一局"
          onClick={onNewGame}
        >
          新开一局
        </button>
      </div>
    </nav>
  );
}
