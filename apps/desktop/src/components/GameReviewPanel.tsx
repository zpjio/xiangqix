import React from 'react';
import { RotateCcw, Sparkles, Target } from 'lucide-react';
import type { GameReviewProfile, PhaseScore } from '../gameReview';
import { MoveRecord } from '../types/xiangqi';
import { EvalGraph } from './EvalGraph';

interface GameReviewPanelProps {
  moves: MoveRecord[];
  currentPly: number;
  retryMistakePly: number | null;
  retryFeedback: string | null;
  accuracyRed: number | null;
  accuracyBlack: number | null;
  reviewStatus: 'idle' | 'running' | 'done' | 'cancelled' | 'unavailable';
  reviewProgress: { done: number; total: number; etaMs?: number | null } | null;
  reviewProfile: GameReviewProfile;
  phases: PhaseScore[] | null;
  /** Red-advantage pawns at ply 0 from completed review. */
  startEvalScore?: number | null;
  onChangeProfile: (profile: GameReviewProfile) => void;
  onStartReview: () => void;
  onCancelReview: () => void;
  onJumpPly: (ply: number) => void;
  onStartRetryMistake: (mistakeMove: MoveRecord) => void;
  onDemoBestAlternative: (mistakeMove: MoveRecord) => void;
}

function formatAccuracy(v: number | null): string {
  if (v == null) return '—';
  return `${v}%`;
}

function formatPhaseScore(v: number | null): string {
  if (v == null) return '—';
  return String(v);
}

export const GameReviewPanel: React.FC<GameReviewPanelProps> = React.memo(({
  moves,
  currentPly,
  retryMistakePly,
  retryFeedback,
  accuracyRed,
  accuracyBlack,
  reviewStatus,
  reviewProgress,
  reviewProfile,
  phases,
  startEvalScore,
  onChangeProfile,
  onStartReview,
  onCancelReview,
  onJumpPly,
  onStartRetryMistake,
  onDemoBestAlternative,
}) => {
  const redMoves = moves.filter((m) => m.piece.camp === 'red');
  const blackMoves = moves.filter((m) => m.piece.camp === 'black');

  const countQuality = (list: MoveRecord[], q: MoveRecord['quality']) =>
    list.filter((m) => m.quality === q).length;

  const reviewed = reviewStatus === 'done';
  const criticalMistakes = reviewed
    ? moves.filter((m) => m.quality === '缓' || m.quality === '败')
    : [];
  const engineUnavailable = reviewStatus === 'unavailable';

  return (
    <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="xq-text-secondary font-medium">棋谱分析</span>
        <div className="flex items-center gap-1.5">
          {reviewStatus === 'running' ? (
            <button
              type="button"
              onClick={onCancelReview}
              className="px-2.5 py-1 rounded-md border xq-border xq-text-secondary hover:xq-text-primary cursor-pointer"
            >
              取消
            </button>
          ) : reviewed ? (
            <button
              type="button"
              onClick={onStartReview}
              disabled={engineUnavailable}
              title={engineUnavailable ? '引擎未就绪' : '重新分析本局'}
              className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              重新分析
            </button>
          ) : null}
        </div>
      </div>

      {/* 思考档位（偏好持久化） */}
      <div className="flex items-center justify-between gap-2">
        <span className="xq-text-muted">思考档位</span>
        <div className="flex items-center gap-1">
          {(
            [
              { id: 'shallow', label: '浅' },
              { id: 'standard', label: '标准' },
            ] as const
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              disabled={reviewStatus === 'running'}
              onClick={() => onChangeProfile(p.id)}
              className={`px-2.5 py-1 rounded-md text-xs cursor-pointer disabled:opacity-40 ${
                reviewProfile === p.id ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {engineUnavailable && (
        <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] xq-text-secondary">
          引擎未就绪，无法棋谱分析。不会显示假精准度；请先安装或连接引擎。
        </div>
      )}

      {reviewStatus === 'idle' && !engineUnavailable && moves.length < 1 && (
        <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] xq-text-muted">
          至少需要一着棋才能进行棋谱分析。
        </div>
      )}

      {reviewStatus === 'running' && reviewProgress && (
        <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1">
          <div className="flex justify-between xq-text-secondary">
            <span>分析进度</span>
            <span className="font-mono-tabular">
              {reviewProgress.total > 0
                ? `${Math.round((100 * reviewProgress.done) / reviewProgress.total)}% · `
                : ''}
              {reviewProgress.done}/{reviewProgress.total}
              {typeof reviewProgress.etaMs === 'number' &&
              reviewProgress.done < reviewProgress.total
                ? ` · 余 ${(reviewProgress.etaMs / 1000).toFixed(1)}s`
                : ''}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-[var(--xq-bg-elevated)] overflow-hidden">
            <div
              className="h-full bg-[var(--xq-accent-gold)] transition-all"
              style={{
                width: `${
                  reviewProgress.total > 0
                    ? Math.min(100, (100 * reviewProgress.done) / reviewProgress.total)
                    : 0
                }%`,
              }}
            />
          </div>
        </div>
      )}

      {/* 1. 红黑双方整局精准度对比 (Accuracy %) */}
      <div className="grid grid-cols-2 gap-3">
        <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1">
          <div className="flex items-center justify-between">
            <span className="xq-text-secondary font-medium">红方精准度</span>
          </div>
          <div className="text-xl font-mono-tabular font-bold text-[#C8372D]">
            {reviewed ? formatAccuracy(accuracyRed) : '—'}
          </div>
          <div className="text-[11px] xq-text-muted flex items-center gap-2 font-mono-tabular flex-wrap">
            {reviewed ? (
              <>
                <span>妙 {countQuality(redMoves, '妙')}</span>
                <span>·</span>
                <span>优 {countQuality(redMoves, '优')}</span>
                <span>·</span>
                <span>良 {countQuality(redMoves, '良')}</span>
                <span>·</span>
                <span>
                  失误 {countQuality(redMoves, '缓') + countQuality(redMoves, '败')}
                </span>
              </>
            ) : (
              <span>完成引擎复盘后统计</span>
            )}
          </div>
        </div>

        <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1">
          <div className="flex items-center justify-between">
            <span className="xq-text-secondary font-medium">黑方精准度</span>
          </div>
          <div className="text-xl font-mono-tabular font-bold xq-text-primary">
            {reviewed ? formatAccuracy(accuracyBlack) : '—'}
          </div>
          <div className="text-[11px] xq-text-muted flex items-center gap-2 font-mono-tabular flex-wrap">
            {reviewed ? (
              <>
                <span>妙 {countQuality(blackMoves, '妙')}</span>
                <span>·</span>
                <span>优 {countQuality(blackMoves, '优')}</span>
                <span>·</span>
                <span>良 {countQuality(blackMoves, '良')}</span>
                <span>·</span>
                <span className="text-[var(--xq-badge-blunder)]">
                  失误 {countQuality(blackMoves, '缓') + countQuality(blackMoves, '败')}
                </span>
              </>
            ) : (
              <span>完成引擎复盘后统计</span>
            )}
          </div>
        </div>
      </div>

      {/* 开 / 中 / 残分段简报 */}
      {reviewed && phases && phases.length > 0 && (
        <div className="space-y-1.5">
          <span className="xq-text-secondary font-medium">开 / 中 / 残分段</span>
          <div className="grid grid-cols-3 gap-2">
            {phases.map((ph) => (
              <div
                key={ph.phase}
                className="p-2 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-0.5"
              >
                <div className="font-medium xq-text-secondary">{ph.label}</div>
                <div className="font-mono-tabular text-[11px]">
                  红 {formatPhaseScore(ph.red)} · 黑 {formatPhaseScore(ph.black)}
                </div>
                <div className="text-[10px] xq-text-muted">
                  失误 红{ph.redMistakes}/黑{ph.blackMistakes}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 2. 内嵌整局局势演化曲线 */}
      <EvalGraph
        moves={moves}
        currentPly={currentPly}
        onSelectPly={(ply) => onJumpPly(ply)}
        hasReviewScores={reviewed}
        startScore={startEvalScore}
      />

      {/* 3. 失误重练实时反馈横幅 */}
      {retryFeedback && (
        <div className="p-2.5 rounded-lg border border-[#D4AF37] bg-[#D4AF37]/15 text-xs flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
          <span className="font-medium">{retryFeedback}</span>
        </div>
      )}

      {/* 4. 缓 / 败着诊断列表（支持一键「在此手重练」） */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold xq-text-secondary flex items-center gap-1.5">
            <Target className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
            <span>关键失误复盘 ({criticalMistakes.length})</span>
          </span>
          <span className="text-[11px] xq-text-muted">点击「重练此手」回到失误前</span>
        </div>

        {!reviewed && reviewStatus !== 'running' && (
          <p className="text-[11px] xq-text-muted">完成引擎复盘后将列出缓着与败着。</p>
        )}

        {criticalMistakes.map((m) => {
          const isRetryingThis = retryMistakePly === m.ply;
          return (
            <div
              key={`mistake-card-${m.ply}`}
              className={`p-3 rounded-lg border transition-colors space-y-2 ${
                isRetryingThis
                  ? 'border-[#D4AF37] bg-[#D4AF37]/10'
                  : 'xq-border bg-[var(--xq-bg-canvas)]'
              }`}
            >
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => onJumpPly(m.ply)}
                  className="flex items-center gap-2 text-left hover:underline cursor-pointer"
                >
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                      m.quality === '败'
                        ? 'bg-[var(--xq-badge-blunder)] text-white'
                        : 'bg-[var(--xq-badge-mistake)]/20 text-[var(--xq-badge-mistake)] border border-[var(--xq-badge-mistake)]/50'
                    }`}
                  >
                    {m.quality}着
                  </span>
                  <span className="font-mono-tabular text-[11px] xq-text-muted">
                    第{m.ply}手
                  </span>
                  <span className="font-serif-sc font-bold text-sm">{m.notation}</span>
                  {typeof m.evalScore === 'number' && (
                    <span className="font-mono-tabular text-[11px] text-[#E04F44]">
                      (评分 {m.evalScore >= 0 ? '+' : ''}
                      {m.evalScore.toFixed(2)})
                    </span>
                  )}
                </button>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onStartRetryMistake(m)}
                    className="px-2.5 py-1 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>重练此手</span>
                  </button>
                </div>
              </div>

              {m.comment && (
                <p className="text-[11px] xq-text-secondary leading-relaxed">{m.comment}</p>
              )}

              {m.bestAlternative && m.bestFrom && m.bestTo && (
                <div className="pt-1.5 border-t xq-border flex items-center justify-between text-[11px]">
                  <span className="xq-text-muted">
                    推荐正着：
                    <strong className="font-serif-sc text-[#46B886] ml-1">
                      {m.bestAlternative}
                    </strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => onDemoBestAlternative(m)}
                    className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer"
                  >
                    盘面演示正着 →
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
});
