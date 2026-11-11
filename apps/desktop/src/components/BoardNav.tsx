export type ReviewSpeed = "slow" | "normal" | "fast";

export const REVIEW_SPEED_MS: Record<ReviewSpeed, number> = {
  slow: 1200,
  normal: 700,
  fast: 350,
};

export const REVIEW_SPEED_LABEL: Record<ReviewSpeed, string> = {
  slow: "慢",
  normal: "中",
  fast: "快",
};

export const REVIEW_SPEED_CYCLE: ReviewSpeed[] = ["slow", "normal", "fast"];

type BoardNavProps = {
  viewPly: number;
  moveCount: number;
  flipped: boolean;
  reviewPlaying: boolean;
  reviewSpeed: ReviewSpeed;
  onFirst: () => void;
  onPrev: () => void;
  onNext: () => void;
  onLast: () => void;
  onJumpBack: () => void;
  onJumpForward: () => void;
  onToggleReview: () => void;
  onCycleReviewSpeed: () => void;
  onFlip: () => void;
  onNewGame: () => void;
};

/** ChessBase / 皮卡鱼-style controls under the board. */
export function BoardNav({
  viewPly,
  moveCount,
  flipped,
  reviewPlaying,
  reviewSpeed,
  onFirst,
  onPrev,
  onNext,
  onLast,
  onJumpBack,
  onJumpForward,
  onToggleReview,
  onCycleReviewSpeed,
  onFlip,
  onNewGame,
}: BoardNavProps) {
  const atStart = viewPly <= 0;
  const atEnd = viewPly >= moveCount;
  const canPlay = moveCount > 0;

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
          title="回退 10 手 · PageUp"
          aria-label="回退十手"
          onClick={onJumpBack}
        >
          ◀◀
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
          className={
            reviewPlaying
              ? "xq-btn xq-btn--primary xq-board-nav__review"
              : "xq-btn xq-board-nav__review"
          }
          disabled={!canPlay}
          title={
            reviewPlaying
              ? "暂停自动回放 · Space"
              : "自动回放 · Space（非推演/非引擎思考）"
          }
          aria-label={reviewPlaying ? "暂停自动回放" : "自动回放"}
          aria-pressed={reviewPlaying}
          onClick={onToggleReview}
        >
          {reviewPlaying ? "暂停" : "回放"}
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
          title="前进 10 手 · PageDown"
          aria-label="前进十手"
          onClick={onJumpForward}
        >
          ▶▶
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
        <button
          type="button"
          className="xq-btn xq-board-nav__speed"
          title="切换回放速度（慢 / 中 / 快）"
          aria-label={`回放速度 ${REVIEW_SPEED_LABEL[reviewSpeed]}`}
          onClick={onCycleReviewSpeed}
        >
          {REVIEW_SPEED_LABEL[reviewSpeed]}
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
