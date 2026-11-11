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
  return (
    <section className="xq-panel xq-moves" aria-label="着法列表">
      <header className="xq-panel__head">
        <h2>着法</h2>
        <span className="xq-panel__meta">{moves.length} 手</span>
      </header>
      {moves.length === 0 ? (
        <p className="xq-moves__empty">点击棋盘两格试走（本地模拟）</p>
      ) : (
        <ol className="xq-moves__list">
          <li className="xq-moves__row">
            <span className="xq-moves__num">0.</span>
            <button
              type="button"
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
