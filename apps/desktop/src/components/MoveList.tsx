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
};

export function MoveList({ moves, currentPly, onSelectPly }: MoveListProps) {
  const activeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [currentPly]);

  return (
    <section className="xq-panel xq-moves" aria-label="棋谱">
      <header className="xq-panel__head">
        <h2>棋谱</h2>
        <span className="xq-panel__meta">{moves.length} 手</span>
      </header>
      {moves.length === 0 ? (
        <p className="xq-moves__empty">点击己方棋子再点目标格走子</p>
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
