type BoardNavProps = {
  viewPly: number;
  moveCount: number;
  onFirst: () => void;
  onPrev: () => void;
  onNext: () => void;
  onLast: () => void;
  onNewGame: () => void;
};

/** ChessBase / 皮卡鱼-style replay strip under the board (scrub only). */
export function BoardNav({
  viewPly,
  moveCount,
  onFirst,
  onPrev,
  onNext,
  onLast,
  onNewGame,
}: BoardNavProps) {
  const atStart = viewPly <= 0;
  const atEnd = viewPly >= moveCount;

  return (
    <nav className="xq-board-nav" aria-label="着法导航">
      <div className="xq-board-nav__group" role="group" aria-label="翻棋">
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
      <button
        type="button"
        className="xq-btn"
        title="清空着法，回到标准开局"
        aria-label="新开一局"
        onClick={onNewGame}
      >
        新开一局
      </button>
    </nav>
  );
}
