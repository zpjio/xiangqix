import { useEffect, useState } from "react";
import {
  PLAY_DIFFICULTIES,
  type PlayDifficultyId,
  type PlayHumanSideChoice,
} from "../playVsEngine";

export type NewGameMode = "analysis" | "play" | "import";

export type NewGamePlayOpts = {
  humanSide: PlayHumanSideChoice;
  difficultyId: PlayDifficultyId;
  fromCurrent: boolean;
};

type NewGameDialogProps = {
  open: boolean;
  initialMode?: NewGameMode;
  humanSide: PlayHumanSideChoice;
  difficultyId: PlayDifficultyId;
  /** False when board is already standard empty start (hide/disable from-current). */
  canFromCurrent: boolean;
  onClose: () => void;
  onStartAnalysis: () => void;
  /** Load kings-only and enter board setup mode. */
  onStartSetup: () => void;
  onEditFen: () => void;
  /** Return false to keep the dialog open (e.g. blocked by 摆子). */
  onStartPlay: (opts: NewGamePlayOpts) => boolean;
  /** Return false to keep the dialog open (e.g. parse failure). */
  onImportPgnText: (text: string) => boolean | Promise<boolean>;
  onImportPgnFile: () => void;
  onImportImage: () => void;
  onOpenLibrary: () => void;
};

export function NewGameDialog({
  open,
  initialMode = "analysis",
  humanSide: initialSide,
  difficultyId: initialDifficulty,
  canFromCurrent,
  onClose,
  onStartAnalysis,
  onStartSetup,
  onEditFen,
  onStartPlay,
  onImportPgnText,
  onImportPgnFile,
  onImportImage,
  onOpenLibrary,
}: NewGameDialogProps) {
  const [mode, setMode] = useState<NewGameMode>(initialMode);
  const [humanSide, setHumanSide] = useState<PlayHumanSideChoice>(initialSide);
  const [difficultyId, setDifficultyId] =
    useState<PlayDifficultyId>(initialDifficulty);
  const [fromCurrent, setFromCurrent] = useState(false);
  const [pgnDraft, setPgnDraft] = useState("");
  const [importBusy, setImportBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setHumanSide(initialSide);
    setDifficultyId(initialDifficulty);
    setFromCurrent(false);
    setPgnDraft("");
    setImportBusy(false);
  }, [open, initialMode, initialSide, initialDifficulty]);

  if (!open) return null;

  return (
    <div
      className="xq-modal"
      role="dialog"
      aria-modal="true"
      aria-label="新开一局"
    >
      <div className="xq-modal__card xq-modal__card--newgame">
        <header className="xq-panel__head">
          <h2>新开 / 导入</h2>
          <button type="button" className="xq-btn" onClick={onClose}>
            关闭
          </button>
        </header>

        <div className="xq-newgame__modes" role="tablist" aria-label="开局类型">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "analysis"}
            className={
              mode === "analysis" ? "xq-btn xq-btn--mode" : "xq-btn"
            }
            onClick={() => setMode("analysis")}
          >
            分析局面
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "play"}
            className={mode === "play" ? "xq-btn xq-btn--mode" : "xq-btn"}
            onClick={() => setMode("play")}
          >
            人机对弈
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "import"}
            className={mode === "import" ? "xq-btn xq-btn--mode" : "xq-btn"}
            onClick={() => setMode("import")}
          >
            导入
          </button>
        </div>

        {mode === "analysis" ? (
          <div className="xq-newgame__analysis">
            <p className="xq-engine__hint">
              标准开局清空着法；仅将帅后进入棋盘摆子；也可粘贴 FEN。
            </p>
            <div className="xq-engine__actions">
              <button
                type="button"
                className="xq-btn xq-btn--primary"
                onClick={() => {
                  onStartAnalysis();
                  onClose();
                }}
              >
                标准开局
              </button>
              <button
                type="button"
                className="xq-btn"
                onClick={() => {
                  onStartSetup();
                  onClose();
                }}
              >
                仅将帅后摆子
              </button>
              <button
                type="button"
                className="xq-btn"
                onClick={() => {
                  onClose();
                  onEditFen();
                }}
              >
                编辑 FEN…
              </button>
            </div>
          </div>
        ) : null}

        {mode === "play" ? (
          <div className="xq-newgame__play">
            <p className="xq-engine__hint">
              引擎代走一方；无完整时控。与推演、连线互斥。
            </p>
            <fieldset className="xq-newgame__fieldset">
              <legend>我方</legend>
              <div className="xq-newgame__row">
                {(
                  [
                    ["red", "红"],
                    ["black", "黑"],
                    ["random", "随机"],
                  ] as const
                ).map(([id, label]) => (
                  <label key={id} className="xq-newgame__choice">
                    <input
                      type="radio"
                      name="xq-play-side"
                      checked={humanSide === id}
                      onChange={() => setHumanSide(id)}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="xq-newgame__fieldset">
              <legend>难度</legend>
              <div className="xq-newgame__row xq-newgame__row--wrap">
                {PLAY_DIFFICULTIES.map((d) => (
                  <label key={d.id} className="xq-newgame__choice">
                    <input
                      type="radio"
                      name="xq-play-diff"
                      checked={difficultyId === d.id}
                      onChange={() => setDifficultyId(d.id)}
                    />
                    {d.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="xq-newgame__choice xq-newgame__from-current">
              <input
                type="checkbox"
                checked={fromCurrent && canFromCurrent}
                disabled={!canFromCurrent}
                onChange={(e) => setFromCurrent(e.target.checked)}
              />
              从当前局面开始
            </label>
            <div className="xq-engine__actions">
              <button
                type="button"
                className="xq-btn xq-btn--primary"
                onClick={() => {
                  const ok = onStartPlay({
                    humanSide,
                    difficultyId,
                    fromCurrent: fromCurrent && canFromCurrent,
                  });
                  if (ok) onClose();
                }}
              >
                开始人机对弈
              </button>
              <button type="button" className="xq-btn" onClick={onClose}>
                取消
              </button>
            </div>
          </div>
        ) : null}

        {mode === "import" ? (
          <div className="xq-newgame__import">
            <p className="xq-engine__hint">
              导入到当前会话（多局 PGN 只载入第一局）。入库请打开棋谱库。
            </p>
            <textarea
              className="xq-fen"
              rows={6}
              value={pgnDraft}
              onChange={(e) => setPgnDraft(e.target.value)}
              placeholder="粘贴 PGN / ICCS 着法"
              aria-label="粘贴棋谱"
            />
            <div className="xq-engine__actions">
              <button
                type="button"
                className="xq-btn xq-btn--primary"
                disabled={importBusy || !pgnDraft.trim()}
                onClick={() => {
                  void (async () => {
                    setImportBusy(true);
                    try {
                      const ok = await onImportPgnText(pgnDraft);
                      if (ok) onClose();
                    } finally {
                      setImportBusy(false);
                    }
                  })();
                }}
              >
                导入到当前
              </button>
              <button
                type="button"
                className="xq-btn"
                onClick={() => {
                  onClose();
                  onImportPgnFile();
                }}
              >
                选择 PGN 文件…
              </button>
              <button
                type="button"
                className="xq-btn"
                onClick={() => {
                  onClose();
                  onImportImage();
                }}
              >
                从图片识别…
              </button>
              <button
                type="button"
                className="xq-btn"
                onClick={() => {
                  onClose();
                  onOpenLibrary();
                }}
              >
                打开棋谱库…
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
