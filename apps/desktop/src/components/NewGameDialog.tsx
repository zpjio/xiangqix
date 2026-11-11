import { useEffect, useState } from "react";
import {
  PLAY_DIFFICULTIES,
  type PlayDifficultyId,
  type PlayHumanSideChoice,
} from "../playVsEngine";

export type NewGameMode = "analysis" | "play";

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
  onStartPlay: (opts: NewGamePlayOpts) => void;
};

export function NewGameDialog({
  open,
  initialMode = "analysis",
  humanSide: initialSide,
  difficultyId: initialDifficulty,
  canFromCurrent,
  onClose,
  onStartAnalysis,
  onStartPlay,
}: NewGameDialogProps) {
  const [mode, setMode] = useState<NewGameMode>(initialMode);
  const [humanSide, setHumanSide] = useState<PlayHumanSideChoice>(initialSide);
  const [difficultyId, setDifficultyId] =
    useState<PlayDifficultyId>(initialDifficulty);
  const [fromCurrent, setFromCurrent] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setHumanSide(initialSide);
    setDifficultyId(initialDifficulty);
    setFromCurrent(false);
  }, [open, initialMode, initialSide, initialDifficulty]);

  if (!open) return null;

  return (
    <div
      className="xq-modal"
      role="dialog"
      aria-modal="true"
      aria-label="新开一局"
    >
      <div className="xq-modal__card">
        <header className="xq-panel__head">
          <h2>新开一局</h2>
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
        </div>

        {mode === "analysis" ? (
          <p className="xq-engine__hint">
            清空着法，回到标准开局，停止引擎。可继续自由走子与分析。
          </p>
        ) : (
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
          </div>
        )}

        <div className="xq-engine__actions">
          {mode === "analysis" ? (
            <button
              type="button"
              className="xq-btn xq-btn--primary"
              onClick={() => {
                onStartAnalysis();
                onClose();
              }}
            >
              开始分析局面
            </button>
          ) : (
            <button
              type="button"
              className="xq-btn xq-btn--primary"
              onClick={() => {
                onStartPlay({
                  humanSide,
                  difficultyId,
                  fromCurrent: fromCurrent && canFromCurrent,
                });
                onClose();
              }}
            >
              开始人机对弈
            </button>
          )}
          <button type="button" className="xq-btn" onClick={onClose}>
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
