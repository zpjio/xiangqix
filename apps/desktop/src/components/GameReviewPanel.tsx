import type {
  GameReviewProfile,
  GameReviewReport,
  GameReviewRuntime,
  MoveAnnotation,
  MoveQuality,
} from "../gameReview";

type GameReviewPanelProps = {
  review: GameReviewRuntime;
  profile: GameReviewProfile;
  onProfile: (p: GameReviewProfile) => void;
  onSelectPly: (ply: number) => void;
  onCancel?: () => void;
  onStart?: () => void;
  moveLabel?: (ply: number, ann: MoveAnnotation) => string;
};

function qualityClass(q: MoveQuality): string {
  if (q === "优") return "xq-review-q xq-review-q--best";
  if (q === "良") return "xq-review-q xq-review-q--good";
  if (q === "中") return "xq-review-q xq-review-q--fair";
  if (q === "差") return "xq-review-q xq-review-q--poor";
  return "xq-review-q xq-review-q--blunder";
}

function formatPhaseScore(n: number | null): string {
  if (n == null) return "—";
  return String(n);
}

export function GameReviewPanel({
  review,
  profile,
  onProfile,
  onSelectPly,
  onCancel,
  onStart,
  moveLabel,
}: GameReviewPanelProps) {
  const report: GameReviewReport | null = review.report;
  const running = review.status === "running";
  const done = review.status === "done";

  return (
    <section className="xq-panel xq-game-review" aria-label="棋谱分析">
      <header className="xq-panel__head">
        <h2>棋谱分析</h2>
        <span className="xq-panel__meta">
          {running
            ? `${review.donePlies}/${review.totalPlies}`
            : done
              ? "完成"
              : review.status === "cancelled"
                ? "已取消"
                : "待命"}
        </span>
      </header>

      <label className="xq-game-review__profile">
        <span>档位</span>
        <select
          value={profile}
          disabled={running}
          onChange={(e) =>
            onProfile(e.target.value === "shallow" ? "shallow" : "standard")
          }
        >
          <option value="shallow">浅</option>
          <option value="standard">标准</option>
        </select>
      </label>

      {running ? (
        <div className="xq-engine__actions">
          <button type="button" className="xq-btn" onClick={onCancel}>
            取消分析
          </button>
        </div>
      ) : null}

      {/* First start lives in Cmd+K / 分析本局; panel only offers re-run after done. */}
      {!running && done && onStart ? (
        <div className="xq-engine__actions">
          <button type="button" className="xq-btn" onClick={onStart}>
            重新分析
          </button>
        </div>
      ) : null}

      {report ? (
        <>
          <ul className="xq-game-review__phases">
            {report.phases.map((p) => (
              <li key={p.phase} className="xq-game-review__phase">
                <span className="xq-game-review__phase-name">{p.label}</span>
                <span className="xq-game-review__phase-scores">
                  红 {formatPhaseScore(p.red)} · 黑 {formatPhaseScore(p.black)}
                </span>
              </li>
            ))}
          </ul>

          <h3 className="xq-game-review__sub">失误</h3>
          {report.mistakes.length === 0 ? (
            <p className="xq-moves__empty">未发现差 / 错着</p>
          ) : (
            <ul className="xq-game-review__mistakes">
              {report.mistakes.map((m) => (
                <li key={m.ply}>
                  <button
                    type="button"
                    className="xq-game-review__mistake"
                    onClick={() => onSelectPly(m.ply)}
                  >
                    <span className={qualityClass(m.quality)}>{m.quality}</span>
                    <span>
                      第 {m.ply} 手 ·{" "}
                      {moveLabel ? moveLabel(m.ply, m) : m.played}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="xq-moves__empty">
          {running
            ? "正在逐手评分…"
            : "命令面板 → 棋谱分析（或人机「分析本局」）对主线批处理评分"}
        </p>
      )}
    </section>
  );
}

export function qualityBadgeClass(q: MoveQuality | undefined): string {
  if (!q) return "";
  return qualityClass(q);
}
