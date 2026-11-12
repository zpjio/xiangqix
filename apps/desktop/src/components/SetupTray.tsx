import {
  SETUP_TRAY_BLACK,
  SETUP_TRAY_RED,
  pieceLabel,
  type PieceChar,
  type Side,
} from "../fen";

export type SetupTrayProps = {
  trayPiece: PieceChar | null;
  sideToMove: Side;
  onSelectPiece: (piece: PieceChar | null) => void;
  onSideToMove: (side: Side) => void;
  onClearKingsOnly: () => void;
  onDone: () => void;
  onCancel: () => void;
};

export function SetupTray({
  trayPiece,
  sideToMove,
  onSelectPiece,
  onSideToMove,
  onClearKingsOnly,
  onDone,
  onCancel,
}: SetupTrayProps) {
  return (
    <section className="xq-setup" aria-label="摆子">
      <header className="xq-setup__head">
        <span className="xq-panel__badge">摆子</span>
        <span className="xq-setup__hint">
          点托盘再点棋盘放置；点棋盘上的子可移除。完成后进入分析。
        </span>
      </header>
      <div className="xq-setup__tray" role="group" aria-label="红方棋子">
        {SETUP_TRAY_RED.map((p) => (
          <button
            key={p}
            type="button"
            className={
              trayPiece === p
                ? "xq-btn xq-btn--primary xq-setup__piece"
                : "xq-btn xq-setup__piece"
            }
            aria-pressed={trayPiece === p}
            title={pieceLabel(p)}
            onClick={() => onSelectPiece(trayPiece === p ? null : p)}
          >
            {pieceLabel(p)}
          </button>
        ))}
      </div>
      <div className="xq-setup__tray" role="group" aria-label="黑方棋子">
        {SETUP_TRAY_BLACK.map((p) => (
          <button
            key={p}
            type="button"
            className={
              trayPiece === p
                ? "xq-btn xq-btn--primary xq-setup__piece"
                : "xq-btn xq-setup__piece"
            }
            aria-pressed={trayPiece === p}
            title={pieceLabel(p)}
            onClick={() => onSelectPiece(trayPiece === p ? null : p)}
          >
            {pieceLabel(p)}
          </button>
        ))}
      </div>
      <div className="xq-setup__footer">
        <div className="xq-newgame__row" role="group" aria-label="下一手">
          <label className="xq-newgame__choice">
            <input
              type="radio"
              name="xq-setup-side"
              checked={sideToMove === "red"}
              onChange={() => onSideToMove("red")}
            />
            红走
          </label>
          <label className="xq-newgame__choice">
            <input
              type="radio"
              name="xq-setup-side"
              checked={sideToMove === "black"}
              onChange={() => onSideToMove("black")}
            />
            黑走
          </label>
        </div>
        <div className="xq-engine__actions">
          <button type="button" className="xq-btn" onClick={onClearKingsOnly}>
            清空为仅将帅
          </button>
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
      </div>
    </section>
  );
}
