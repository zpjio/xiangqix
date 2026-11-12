import {
  SETUP_INVENTORY_BLACK,
  SETUP_INVENTORY_RED,
  pieceLabel,
  pieceSide,
  setupInventoryRemaining,
  type BoardGrid,
  type PieceChar,
  type Side,
} from "../fen";

export type SetupTrayProps = {
  board: BoardGrid;
  hand: PieceChar | null;
  sideToMove: Side;
  onSelectPiece: (piece: PieceChar | null) => void;
  onSideToMove: (side: Side) => void;
  onClearBoard: () => void;
  onLoadStart: () => void;
  onDone: () => void;
  onCancel: () => void;
};

function InventoryGrid({
  pieces,
  hand,
  label,
  onSelectPiece,
}: {
  pieces: PieceChar[];
  hand: PieceChar | null;
  label: string;
  onSelectPiece: (piece: PieceChar | null) => void;
}) {
  const selectedIdx = hand ? pieces.indexOf(hand) : -1;
  return (
    <div className="xq-setup-rail__grid" role="group" aria-label={label}>
      {pieces.map((p, i) => {
        const selected = i === selectedIdx;
        return (
          <button
            key={`${p}-${i}`}
            type="button"
            className={
              selected
                ? "xq-setup-rail__slot xq-setup-rail__slot--selected"
                : "xq-setup-rail__slot"
            }
            aria-label={pieceLabel(p)}
            aria-pressed={selected}
            title={pieceLabel(p)}
            onClick={() => onSelectPiece(selected ? null : p)}
          >
            <span
              className={`xq-piece xq-piece--${pieceSide(p)} xq-setup-rail__glyph`}
              aria-hidden
            >
              {pieceLabel(p)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function SetupTray({
  board,
  hand,
  sideToMove,
  onSelectPiece,
  onSideToMove,
  onClearBoard,
  onLoadStart,
  onDone,
  onCancel,
}: SetupTrayProps) {
  const black = setupInventoryRemaining(board, SETUP_INVENTORY_BLACK);
  const red = setupInventoryRemaining(board, SETUP_INVENTORY_RED);

  return (
    <aside className="xq-setup-panel" aria-label="摆子">
      <div className="xq-setup-rail" aria-label="棋子库存">
        <InventoryGrid
          pieces={black}
          hand={hand}
          label="黑方棋子"
          onSelectPiece={onSelectPiece}
        />
        <InventoryGrid
          pieces={red}
          hand={hand}
          label="红方棋子"
          onSelectPiece={onSelectPiece}
        />
      </div>
      <div className="xq-setup-panel__actions">
        <button type="button" className="xq-btn" onClick={onClearBoard}>
          清空棋盘
        </button>
        <button
          type="button"
          className="xq-btn xq-btn--primary"
          onClick={onLoadStart}
        >
          初始棋盘
        </button>
      </div>
      <div className="xq-setup-panel__side" role="group" aria-label="下一手">
        <label className="xq-newgame__choice">
          <input
            type="radio"
            name="xq-setup-side"
            checked={sideToMove === "black"}
            onChange={() => onSideToMove("black")}
          />
          该黑方走
        </label>
        <label className="xq-newgame__choice">
          <input
            type="radio"
            name="xq-setup-side"
            checked={sideToMove === "red"}
            onChange={() => onSideToMove("red")}
          />
          该红方走
        </label>
      </div>
      <div className="xq-setup-panel__exit">
        <button
          type="button"
          className="xq-btn xq-btn--primary"
          onClick={onDone}
        >
          完成摆子
        </button>
        <button type="button" className="xq-btn" onClick={onCancel}>
          取消
        </button>
      </div>
    </aside>
  );
}
