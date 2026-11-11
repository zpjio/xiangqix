type EngineOnboardProps = {
  open: boolean;
  busy: boolean;
  progressText: string;
  progressPct: number | null;
  error: string | null;
  onInstall: () => void;
  onBrowse: () => void;
  onOpenRelease: () => void;
  onDismiss: () => void;
};

export function EngineOnboard({
  open,
  busy,
  progressText,
  progressPct,
  error,
  onInstall,
  onBrowse,
  onOpenRelease,
  onDismiss,
}: EngineOnboardProps) {
  if (!open) return null;
  return (
    <div
      className="xq-modal"
      role="dialog"
      aria-modal="true"
      aria-label="启用引擎"
    >
      <div className="xq-modal__card xq-onboard">
        <header className="xq-panel__head">
          <h2>启用分析引擎</h2>
          <button
            type="button"
            className="xq-btn"
            onClick={onDismiss}
            disabled={busy}
          >
            稍后
          </button>
        </header>
        <p className="xq-onboard__lead">
          象棋X 不捆绑引擎。点一下即可从官方 GitHub 下载推荐的{" "}
          <strong>Pikafish</strong>（GPLv3）并自动配置，即可开始分析。
        </p>
        <div className="xq-engine__actions xq-onboard__actions">
          <button
            type="button"
            className="xq-btn xq-btn--primary"
            onClick={onInstall}
            disabled={busy}
          >
            {busy ? "安装中…" : "一键安装并启用 Pikafish"}
          </button>
          <button
            type="button"
            className="xq-btn"
            onClick={onBrowse}
            disabled={busy}
          >
            我已有引擎…
          </button>
          <button
            type="button"
            className="xq-btn xq-btn--ghost"
            onClick={onOpenRelease}
            disabled={busy}
            title="https://github.com/official-pikafish/Pikafish/releases/latest"
          >
            官方下载页
          </button>
        </div>
        <p className="xq-engine__hint">
          一键安装是推荐路径；「官方下载页」仅作失败或需自选版本时的退路。
        </p>
        {busy || progressText ? (
          <div className="xq-onboard__progress" aria-live="polite">
            <p>{progressText || "准备中…"}</p>
            {progressPct != null ? (
              <div
                className="xq-onboard__bar"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPct}
              >
                <span style={{ width: `${progressPct}%` }} />
              </div>
            ) : null}
          </div>
        ) : null}
        {error ? <p className="xq-onboard__error">{error}</p> : null}
        <p className="xq-engine__hint">
          安装到本机应用数据目录；NNUE 权重遵循 Pikafish
          许可，仅供合法个人使用。稍后也可在「配置 → 引擎」操作。
        </p>
      </div>
    </div>
  );
}
