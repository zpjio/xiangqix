import { useEffect, useRef } from "react";

export type MoveEntry = {
  ply: number;
  uci: string;
  san?: string;
};

type MoveListProps = {
  moves: MoveEntry[];
  currentPly: number;
  onSelectPly: (ply: number) => void;
  /** e.g. 推演 — shown beside title */
  badge?: string;
  emptyHint?: string;
  onCommit?: () => void;
  onExit?: () => void;
  /** Label for onExit button (default 退出推演). */
  exitLabel?: string;
  /** e.g. 红 vs 黑 · 结果 — click opens 编辑棋局 */
  summary?: string;
  onEditGame?: () => void;
  pinned?: boolean;
  onToggleFavorite?: () => void;
  /** Optional quality label per 1-based ply (棋谱分析). */
  qualityByPly?: Record<number, string>;
};

export function MoveList({
  moves,
  currentPly,
  onSelectPly,
  badge,
  emptyHint = "点击己方棋子再点目标格走子",
  onCommit,
  onExit,
  exitLabel = "退出推演",
  summary,
  onEditGame,
  pinned = false,
  onToggleFavorite,
  qualityByPly,
}: MoveListProps) {
  const activeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [currentPly]);

  return (
    <section className="xq-panel xq-moves" aria-label="棋谱">
      <header className="xq-panel__head">
        <h2>棋谱{badge ? <span className="xq-panel__badge">{badge}</span> : null}</h2>
        <span className="xq-panel__meta">{moves.length} 手</span>
      </header>
      {summary || onEditGame || onToggleFavorite ? (
        <div className="xq-moves__summary-row">
          <button
            type="button"
            className="xq-moves__summary"
            onClick={onEditGame}
            title="编辑棋局"
            disabled={!onEditGame}
          >
            {summary || "编辑棋局信息…"}
          </button>
          {onToggleFavorite ? (
            <button
              type="button"
              className={
                pinned
                  ? "xq-btn xq-btn--primary xq-moves__fav"
                  : "xq-btn xq-moves__fav"
              }
              onClick={onToggleFavorite}
              title={pinned ? "取消收藏" : "收藏棋局"}
              aria-pressed={pinned}
            >
              {pinned ? "已收藏" : "收藏"}
            </button>
          ) : null}
        </div>
      ) : null}
      {badge && (onCommit || onExit) ? (
        <div className="xq-engine__actions xq-moves__explore-actions">
          {onCommit ? (
            <button type="button" className="xq-btn xq-btn--primary" onClick={onCommit}>
              采用到主线
            </button>
          ) : null}
          {onExit ? (
            <button type="button" className="xq-btn xq-btn--mode" onClick={onExit}>
              {exitLabel}
            </button>
          ) : null}
        </div>
      ) : null}
      {moves.length === 0 ? (
        <p className="xq-moves__empty">{emptyHint}</p>
      ) : (
        <ol className="xq-moves__list">
          <li className="xq-moves__row">
            <span className="xq-moves__num">0.</span>
            <button
              type="button"
              ref={currentPly === 0 ? activeRef : undefined}
              className={
                currentPly === 0
                  ? "xq-moves__ply xq-moves__ply--active"
                  : "xq-moves__ply"
              }
              onClick={() => onSelectPly(0)}
            >
              开始
            </button>
            <span className="xq-moves__ply xq-moves__ply--pad" />
          </li>
          {Array.from({ length: Math.ceil(moves.length / 2) }, (_, i) => {
            const red = moves[i * 2];
            const black = moves[i * 2 + 1];
            return (
              <li key={i} className="xq-moves__row">
                <span className="xq-moves__num">{i + 1}.</span>
                <button
                  type="button"
                  ref={currentPly === red.ply ? activeRef : undefined}
                  className={
                    currentPly === red.ply
                      ? "xq-moves__ply xq-moves__ply--active"
                      : "xq-moves__ply"
                  }
                  onClick={() => onSelectPly(red.ply)}
                >
                  {red.san ?? red.uci}
                  {qualityByPly?.[red.ply] ? (
                    <span className="xq-moves__q">{qualityByPly[red.ply]}</span>
                  ) : null}
                </button>
                {black ? (
                  <button
                    type="button"
                    ref={currentPly === black.ply ? activeRef : undefined}
                    className={
                      currentPly === black.ply
                        ? "xq-moves__ply xq-moves__ply--active"
                        : "xq-moves__ply"
                    }
                    onClick={() => onSelectPly(black.ply)}
                  >
                    {black.san ?? black.uci}
                    {qualityByPly?.[black.ply] ? (
                      <span className="xq-moves__q">
                        {qualityByPly[black.ply]}
                      </span>
                    ) : null}
                  </button>
                ) : (
                  <span className="xq-moves__ply xq-moves__ply--pad" />
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
