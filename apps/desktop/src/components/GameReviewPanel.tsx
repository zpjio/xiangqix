import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookmarkPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  FileCode2,
  Play,
  Loader2,
  RotateCcw,
  Share2,
  Sparkles,
  Target,
} from 'lucide-react';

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
  openingNameZh?: string | null;
  reviewStatus: 'idle' | 'running' | 'done' | 'cancelled' | 'unavailable';
  reviewProgress: { done: number; total: number; etaMs?: number | null } | null;
  reviewProfile: GameReviewProfile;
  phases: PhaseScore[] | null;
  /** Red-advantage pawns at ply 0 from completed review. */
  startEvalScore?: number | null;
  isMistakeSaved?: (m: MoveRecord) => boolean;
  mistakeVaultUnmasteredCount?: number;
  onAddMistakeCard?: (mistakeMove: MoveRecord) => void;
  onAddAllMistakesToVault?: (mistakes: MoveRecord[]) => void;
  onStartMistakeVaultDrill?: () => void;
  onChangeProfile: (profile: GameReviewProfile) => void;
  onStartReview: () => void;
  onCancelReview: () => void;
  onJumpPly: (ply: number) => void;
  onStartRetryMistake: (mistakeMove: MoveRecord) => void;
  onDemoBestAlternative: (mistakeMove: MoveRecord) => void;
  /** 当前棋盘是否处于变着分支上（用于条件显示「回主谱」按钮） */
  isOnVariation?: boolean;
  onReturnToMainline?: () => void;
  onLoadSampleGame?: () => void;
  onOpenImportModal?: () => void;
  masked?: boolean;
  onRevealMasked?: () => void;
  onShareReview?: (params: {
    accuracyRed: number | null;
    accuracyBlack: number | null;
    brilliantCount: number;
    openingName?: string | null;
  }) => Promise<'weapp' | 'web' | false>;
  coachSection?: React.ReactNode;
}

type MistakeCampFilter = 'all' | 'red' | 'black';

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
  openingNameZh,
  reviewStatus,
  reviewProgress,
  reviewProfile,
  phases,
  startEvalScore,
  isMistakeSaved,
  mistakeVaultUnmasteredCount = 0,
  onAddMistakeCard,
  onAddAllMistakesToVault,
  onStartMistakeVaultDrill,
  onChangeProfile,
  onStartReview,
  onCancelReview,
  onJumpPly,
  onStartRetryMistake,
  onDemoBestAlternative,
  isOnVariation = false,
  onReturnToMainline,
  onLoadSampleGame,
  onOpenImportModal,
  masked = false,
  onRevealMasked,
  onShareReview,
  coachSection,
}) => {
  const [mistakeCampFilter, setMistakeCampFilter] = useState<MistakeCampFilter>('all');
  const [shareState, setShareState] = useState<'idle' | 'loading' | 'copied_weapp' | 'copied_web' | 'failed'>('idle');
  const shareTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (shareTimerRef.current !== null) {
        window.clearTimeout(shareTimerRef.current);
      }
    };
  }, []);

  const redMoves = moves.filter((m) => m.piece.camp === 'red');
  const blackMoves = moves.filter((m) => m.piece.camp === 'black');

  const countQuality = (list: MoveRecord[], q: MoveRecord['quality']) =>
    list.filter((m) => m.quality === q).length;

  const reviewed = reviewStatus === 'done';
  const criticalMistakes = useMemo(
    () => (reviewed ? moves.filter((m) => m.quality === '缓' || m.quality === '败') : []),
    [reviewed, moves]
  );
  const brilliantMoves = useMemo(
    () => (reviewed ? moves.filter((m) => m.quality === '妙') : []),
    [reviewed, moves]
  );
  const redMistakeCount = useMemo(
    () => criticalMistakes.filter((m) => m.piece.camp === 'red').length,
    [criticalMistakes]
  );
  const blackMistakeCount = useMemo(
    () => criticalMistakes.filter((m) => m.piece.camp === 'black').length,
    [criticalMistakes]
  );
  const filteredMistakes = useMemo(() => {
    if (mistakeCampFilter === 'all') return criticalMistakes;
    return criticalMistakes.filter((m) => m.piece.camp === mistakeCampFilter);
  }, [criticalMistakes, mistakeCampFilter]);
  const currentMistakeIdx = useMemo(
    () => filteredMistakes.findIndex((m) => m.ply === currentPly),
    [filteredMistakes, currentPly]
  );
  const prevMistake = useMemo(() => {
    if (filteredMistakes.length === 0) return null;
    for (let i = filteredMistakes.length - 1; i >= 0; i -= 1) {
      if (filteredMistakes[i].ply < currentPly) return filteredMistakes[i];
    }
    return null;
  }, [filteredMistakes, currentPly]);
  const nextMistake = useMemo(() => {
    if (filteredMistakes.length === 0) return null;
    for (let i = 0; i < filteredMistakes.length; i += 1) {
      if (filteredMistakes[i].ply > currentPly) return filteredMistakes[i];
    }
    return null;
  }, [filteredMistakes, currentPly]);
  const engineUnavailable = reviewStatus === 'unavailable';

  const collectableUnsavedMistakes = useMemo(
    () =>
      filteredMistakes.filter(
        (m) =>
          Boolean(m.bestFrom && m.bestTo && m.bestAlternative) &&
          !(isMistakeSaved && isMistakeSaved(m))
      ),
    [filteredMistakes, isMistakeSaved]
  );

  if (masked) {
    return (
      <div className="flex-1 overflow-y-auto xq-scrollbar p-4 flex flex-col justify-center items-center text-center space-y-3 text-[0.8125rem]">
        <div className="w-10 h-10 rounded-full border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-center text-[var(--xq-accent-gold)]">
          <EyeOff className="w-5 h-5" />
        </div>
        <div className="space-y-1 max-w-[19rem]">
          <div className="font-semibold text-[0.9375rem] xq-text-primary">
            已开启讲棋防剧透遮罩
          </div>
          <p className="text-xs xq-text-muted leading-relaxed">
            为避免剧透后续走势与关键正着，已暂隐胜率曲线、双边精准度与失误诊断列表。
          </p>
        </div>
        {onRevealMasked && (
          <button
            type="button"
            onClick={onRevealMasked}
            className="px-3.5 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
            <span>展开谱面与复盘报告 (G)</span>
          </button>
        )}
      </div>
    );
  }

  if (moves.length === 0 && (onLoadSampleGame || onOpenImportModal)) {
    return (
      <div className="flex-1 overflow-y-auto xq-scrollbar p-4 flex flex-col justify-center items-center text-center space-y-3 text-[0.8125rem]">
        <div className="w-10 h-10 rounded-full border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-center text-[var(--xq-accent-gold)]">
          <Target className="w-5 h-5" />
        </div>
        <div className="space-y-1 max-w-[18rem]">
          <div className="font-semibold text-[0.9375rem] xq-text-primary">暂无对局着法记录</div>
          <p className="text-xs xq-text-muted leading-relaxed">
            在棋盘走子、导入 FEN/PGN/XQF 棋谱，或载入名局后，即可逐手扫描并生成双边精准度与败着重练报告。
          </p>
        </div>
        <div className="flex flex-col w-full max-w-[17rem] gap-2 pt-1">
          {onLoadSampleGame && (
            <button
              type="button"
              onClick={onLoadSampleGame}
              className="w-full px-3 py-1.5 rounded-md xq-btn-primary text-[0.8125rem] flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>载入示范名局（体验复盘与重练）</span>
            </button>
          )}
          {onOpenImportModal && (
            <button
              type="button"
              onClick={onOpenImportModal}
              className="w-full px-3 py-1.5 rounded-md xq-btn-secondary text-[0.8125rem] flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <FileCode2 className="w-3.5 h-3.5 opacity-80" />
              <span>导入 PGN / XQF / FEN 棋谱</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto xq-scrollbar p-3.5 space-y-3.5 text-xs">
      {/* 单行顶栏：开局识别 + 档位胶囊 + 分析动作 */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 min-w-0">
          {openingNameZh ? (
            <span
              title={`布局识别：${openingNameZh}`}
              className="px-2 py-0.5 rounded-full text-xs border xq-border bg-[var(--xq-bg-canvas)] text-[var(--xq-accent-gold)] truncate max-w-[10.5rem]"
            >
              {openingNameZh}
            </span>
          ) : (
            <span className="xq-text-secondary font-medium shrink-0">整局复盘</span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <div
            className="inline-flex items-center p-0.5 rounded-md bg-[var(--xq-bg-canvas)] border xq-border"
            title="复盘思考档位"
          >
            {(
              [
                { id: 'shallow', label: '快速' },
                { id: 'standard', label: '标准' },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                disabled={reviewStatus === 'running'}
                onClick={() => onChangeProfile(p.id)}
                className={`px-2 py-0.5 rounded text-xs cursor-pointer disabled:opacity-40 transition-colors ${
                  reviewProfile === p.id
                    ? 'bg-[var(--xq-bg-surface)] text-[var(--xq-accent-gold)] font-semibold shadow-2xs'
                    : 'xq-text-muted hover:text-[var(--xq-text-primary)]'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          {reviewStatus === 'running' ? (
            <button
              type="button"
              onClick={onCancelReview}
              className="px-2.5 py-1 rounded-md border xq-border xq-text-secondary hover:text-[var(--xq-text-primary)] cursor-pointer"
            >
              取消
            </button>
          ) : reviewed ? (
            <>
              {onShareReview && (
                <button
                  type="button"
                  disabled={shareState === 'loading'}
                  onClick={async () => {
                    setShareState('loading');
                    try {
                      const res = await onShareReview({
                        accuracyRed,
                        accuracyBlack,
                        brilliantCount: brilliantMoves.length,
                        openingName: openingNameZh,
                      });
                      setShareState(
                        res === 'weapp' ? 'copied_weapp' : res === 'web' ? 'copied_web' : 'failed',
                      );
                    } catch {
                      setShareState('failed');
                    }
                    if (shareTimerRef.current !== null) {
                      window.clearTimeout(shareTimerRef.current);
                    }
                    shareTimerRef.current = window.setTimeout(() => {
                      shareTimerRef.current = null;
                      setShareState('idle');
                    }, 2000);
                  }}
                  title="复制复盘亮点与微信小程序直达续拆链接"
                  className={`px-2.5 py-1 rounded-md text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                    brilliantMoves.length > 0 || (accuracyRed ?? 0) >= 85 || (accuracyBlack ?? 0) >= 85
                      ? 'xq-btn-primary'
                      : 'xq-btn-secondary'
                  }`}
                >
                  {shareState === 'loading' ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : shareState === 'copied_weapp' || shareState === 'copied_web' ? (
                    <Check className="w-3 h-3" />
                  ) : (
                    <Share2 className="w-3 h-3" />
                  )}
                  <span>
                    {shareState === 'loading'
                      ? '生成中…'
                      : shareState === 'copied_weapp'
                        ? '已复制(小程序)'
                        : shareState === 'copied_web'
                          ? '已复制'
                          : shareState === 'failed'
                            ? '复制失败'
                            : '分享复盘'}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={onStartReview}
                disabled={engineUnavailable}
                title={engineUnavailable ? '引擎未就绪' : '重新分析本局'}
                className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                重新分析
              </button>
            </>
          ) : null}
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

      {reviewStatus === 'idle' && !engineUnavailable && moves.length >= 1 && (
        <div className="p-4 rounded-xl border xq-border bg-[var(--xq-bg-canvas)] text-center space-y-2.5">
          <div className="text-[0.8125rem] font-semibold xq-text-primary">
            已载入 {moves.length} 手棋谱，准备就绪
          </div>
          <p className="text-xs xq-text-muted leading-relaxed">
            分析红黑精准度、开中残分段表现与关键失误，支持失误手一键重练。
          </p>
          <button
            type="button"
            onClick={onStartReview}
            className="px-4 py-1.5 rounded-md xq-btn-primary text-xs font-medium cursor-pointer"
          >
            开始整局复盘（{reviewProfile === 'shallow' ? '快速' : '标准'}）
          </button>
        </div>
      )}

      {(reviewed || reviewStatus === 'running') && (
        <>
      {/* 1. 红黑双方整局精准度对比 (Accuracy %) */}
      <div className="grid grid-cols-2 gap-3">
        {(
          [
            {
              camp: 'red',
              title: '红方精准度',
              accuracy: accuracyRed,
              accuracyClass: 'text-[var(--xq-accent-crimson)]',
              sideMoves: redMoves,
            },
            {
              camp: 'black',
              title: '黑方精准度',
              accuracy: accuracyBlack,
              accuracyClass: 'xq-text-primary',
              sideMoves: blackMoves,
            },
          ] as const
        ).map((side) => {
          const inaccuracies = countQuality(side.sideMoves, '缓');
          const blunders = countQuality(side.sideMoves, '败');
          return (
            <div
              key={side.camp}
              className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1"
            >
              <div className="flex items-center justify-between">
                <span className="xq-text-secondary font-medium">{side.title}</span>
              </div>
              <div className={`text-xl font-mono-tabular font-bold ${side.accuracyClass}`}>
                {reviewed ? formatAccuracy(side.accuracy) : '—'}
              </div>
              <div className="text-xs xq-text-muted flex items-center gap-1.5 font-mono-tabular flex-wrap">
                {reviewed ? (
                  <>
                    <span>妙 {countQuality(side.sideMoves, '妙')}</span>
                    <span>·</span>
                    <span>优 {countQuality(side.sideMoves, '优')}</span>
                    <span>·</span>
                    <span>良 {countQuality(side.sideMoves, '良')}</span>
                    <span>·</span>
                    <span className={inaccuracies > 0 ? 'text-[var(--xq-badge-inaccuracy)]' : ''}>
                      缓 {inaccuracies}
                    </span>
                    <span>·</span>
                    <span
                      className={
                        blunders > 0 ? 'text-[var(--xq-badge-blunder)] font-semibold' : ''
                      }
                    >
                      败 {blunders}
                    </span>
                  </>
                ) : (
                  <span>完成引擎复盘后统计</span>
                )}
              </div>
            </div>
          );
        })}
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
                <div className="font-mono-tabular text-xs">
                  红 {formatPhaseScore(ph.red)} · 黑 {formatPhaseScore(ph.black)}
                </div>
                <div className="text-xs xq-text-muted">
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

      {/* 2.5 关键失误步进导航条 */}
      {reviewed && filteredMistakes.length > 0 && (
        <div className="px-2.5 py-1.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between gap-2 text-xs">
          <button
            type="button"
            disabled={!prevMistake}
            onClick={() => prevMistake && onJumpPly(prevMistake.ply)}
            className="px-2 py-0.5 rounded xq-btn-secondary inline-flex items-center gap-0.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>上一失误</span>
          </button>
          <span className="font-mono-tabular xq-text-secondary truncate">
            {currentMistakeIdx >= 0
              ? `失误 ${currentMistakeIdx + 1} / ${filteredMistakes.length} · 第 ${currentPly} 手`
              : `共 ${filteredMistakes.length} 处关键失误`}
          </span>
          <button
            type="button"
            disabled={!nextMistake}
            onClick={() => nextMistake && onJumpPly(nextMistake.ply)}
            className="px-2 py-0.5 rounded xq-btn-secondary inline-flex items-center gap-0.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
          >
            <span>下一失误</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 2.6 本局妙手亮点 */}
      {reviewed && brilliantMoves.length > 0 && (
        <div className="p-2.5 rounded-lg border border-[var(--xq-accent-jade)]/35 bg-[var(--xq-accent-jade)]/8 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[var(--xq-accent-jade)] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>本局妙手亮点 ({brilliantMoves.length})</span>
            </span>
            <span className="text-[11px] xq-text-muted">点击直达局面</span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {brilliantMoves.map((m) => (
              <button
                key={`brilliant-${m.ply}`}
                type="button"
                onClick={() => onJumpPly(m.ply)}
                className={`px-2 py-0.5 rounded text-xs inline-flex items-center gap-1 cursor-pointer transition-colors ${
                  currentPly === m.ply
                    ? 'xq-btn-option-active'
                    : 'xq-btn-secondary hover:border-[var(--xq-accent-jade)]'
                }`}
              >
                <span className="font-mono-tabular xq-text-muted">第{m.ply}手</span>
                <span
                  className={`font-semibold ${
                    m.piece.camp === 'red' ? 'text-[var(--xq-accent-crimson)]' : 'xq-text-primary'
                  }`}
                >
                  {m.notation}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 3. 失误重练实时反馈横幅 */}
      {retryFeedback && (
        <div className="p-2.5 rounded-lg border border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/15 text-xs space-y-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
            <span className="font-medium">{retryFeedback}</span>
          </div>
          {isOnVariation && onReturnToMainline && (
            <div className="flex items-center gap-1.5 pl-6">
              <button
                type="button"
                onClick={onReturnToMainline}
                title="返回主谱分叉处并继续查看复盘报告"
                className="px-2 py-0.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="w-3 h-3" />
                <span>回主谱</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* 4. 缓 / 败着诊断列表（支持一键「在此手重练」与「收入错题」） */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="font-semibold xq-text-secondary flex items-center gap-1.5">
            <Target className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
            <span>关键失误复盘 ({criticalMistakes.length})</span>
          </span>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {onAddAllMistakesToVault && collectableUnsavedMistakes.length > 0 && (
              <button
                type="button"
                onClick={() => onAddAllMistakesToVault(collectableUnsavedMistakes)}
                className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <BookmarkPlus className="w-3 h-3 text-[var(--xq-accent-gold)]" />
                <span>
                  {mistakeCampFilter === 'all'
                    ? `全部收入错题 (${collectableUnsavedMistakes.length})`
                    : mistakeCampFilter === 'red'
                    ? `收入红方错题 (${collectableUnsavedMistakes.length})`
                    : `收入黑方错题 (${collectableUnsavedMistakes.length})`}
                </span>
              </button>
            )}
            {onStartMistakeVaultDrill && mistakeVaultUnmasteredCount > 0 && (
              <button
                type="button"
                onClick={onStartMistakeVaultDrill}
                className="px-2 py-0.5 rounded xq-btn-primary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Play className="w-2.5 h-2.5 fill-current" />
                <span>错题抽考 ({mistakeVaultUnmasteredCount})</span>
              </button>
            )}
          </div>
        </div>

        {reviewed && criticalMistakes.length > 0 && (
          <div className="flex items-center gap-1 flex-wrap">
            {(
              [
                { id: 'all', label: `全部 (${criticalMistakes.length})` },
                { id: 'red', label: `红方 (${redMistakeCount})` },
                { id: 'black', label: `黑方 (${blackMistakeCount})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setMistakeCampFilter(opt.id)}
                className={`px-2 py-0.5 rounded-md text-xs font-mono-tabular cursor-pointer ${
                  mistakeCampFilter === opt.id ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}

        {!reviewed && reviewStatus !== 'running' ? (
          <p className="text-xs xq-text-muted">完成引擎复盘后将列出缓着与败着。</p>
        ) : criticalMistakes.length === 0 && reviewed ? (
          <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] text-[0.8125rem] xq-text-muted text-center">
            当前着法中暂未发现明显「缓着」或「败着」，双方应对稳健。
          </div>
        ) : filteredMistakes.length === 0 && reviewed ? (
          <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] text-[0.8125rem] xq-text-muted text-center">
            {mistakeCampFilter === 'red' ? '红方' : '黑方'}本局暂无明显「缓着」或「败着」，应对稳健。
          </div>
        ) : (
          filteredMistakes.map((m) => {
            const isRetryingThis = retryMistakePly === m.ply;
            const isRed = m.piece.camp === 'red';
            const hasBestRef = Boolean(m.bestFrom && m.bestTo && m.bestAlternative);
            const alreadySaved = Boolean(isMistakeSaved && isMistakeSaved(m));
            const prevEval =
              m.ply === 1 ? startEvalScore : moves[m.ply - 2]?.evalScore;
            const scoreLoss =
              typeof prevEval === 'number' && typeof m.evalScore === 'number'
                ? isRed
                  ? prevEval - m.evalScore
                  : m.evalScore - prevEval
                : null;
            return (
              <div
                key={`mistake-card-${m.ply}`}
                className={`p-3 rounded-lg border transition-colors space-y-2 ${
                  isRetryingThis
                    ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/10'
                    : isRed
                    ? 'xq-border bg-[var(--xq-bg-canvas)] border-l-2 border-l-[var(--xq-accent-crimson)]'
                    : 'xq-border bg-[var(--xq-bg-canvas)] border-l-2 border-l-[var(--xq-border-strong)]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onJumpPly(m.ply)}
                    className="flex items-center gap-1.5 text-left hover:underline cursor-pointer flex-wrap"
                  >
                    <span
                      className={`px-1.5 py-0.5 rounded text-xs font-bold border leading-none shrink-0 ${
                        isRed
                          ? 'bg-[var(--xq-accent-crimson)]/12 text-[var(--xq-accent-crimson)] border-[var(--xq-accent-crimson)]/40'
                          : 'bg-[var(--xq-eval-black)] text-[#EFE6D8] border-[var(--xq-border-strong)]'
                      }`}
                    >
                      {isRed ? '红方' : '黑方'}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-xs font-bold border leading-none shrink-0 ${
                        m.quality === '败'
                          ? 'bg-[var(--xq-badge-blunder)]/15 text-[var(--xq-badge-blunder)] border-[var(--xq-badge-blunder)]/50'
                          : 'bg-[var(--xq-badge-inaccuracy)]/15 text-[var(--xq-badge-inaccuracy)] border-[var(--xq-badge-inaccuracy)]/45'
                      }`}
                    >
                      {m.quality}着
                    </span>
                    <span className="font-mono-tabular text-xs xq-text-muted">
                      第{m.ply}手
                    </span>
                    <span
                      className={`font-serif-sc font-bold text-sm ${
                        isRed ? 'text-[var(--xq-accent-crimson)]' : 'xq-text-primary'
                      }`}
                    >
                      {m.notation}
                    </span>
                    {typeof scoreLoss === 'number' && scoreLoss >= 0.4 && (
                      <span
                        title="相较走前引擎评估的局势亏损分值"
                        className="px-1.5 py-0.5 rounded text-[11px] font-mono-tabular font-semibold bg-[var(--xq-badge-blunder)]/12 text-[var(--xq-badge-blunder)] leading-none shrink-0"
                      >
                        亏 {scoreLoss.toFixed(1)}
                      </span>
                    )}
                    {typeof m.evalScore === 'number' && (
                      <span
                        title="走后局面分（正值红优，负值黑优）"
                        className="font-mono-tabular text-xs xq-text-secondary"
                      >
                        ({m.evalScore >= 0 ? '+' : ''}
                        {m.evalScore.toFixed(2)})
                      </span>
                    )}
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {onAddMistakeCard && (
                      <button
                        type="button"
                        disabled={!hasBestRef || alreadySaved}
                        onClick={() => onAddMistakeCard(m)}
                        title={
                          !hasBestRef
                            ? '缺少正着参考'
                            : alreadySaved
                            ? '已收录至错题局面库'
                            : '收录至个人错题局面库'
                        }
                        className={`px-2 py-1 rounded-md text-xs flex items-center gap-1 whitespace-nowrap ${
                          alreadySaved
                            ? 'xq-btn-secondary text-[var(--xq-accent-jade)] opacity-85 cursor-default'
                            : hasBestRef
                            ? 'xq-btn-secondary cursor-pointer'
                            : 'xq-btn-secondary opacity-45 cursor-not-allowed'
                        }`}
                      >
                        {alreadySaved ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <BookmarkPlus className="w-3 h-3 text-[var(--xq-accent-gold)]" />
                        )}
                        <span>{alreadySaved ? '已入错题' : '收入错题'}</span>
                      </button>
                    )}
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

                {m.motifs && m.motifs.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    {m.motifs.map((motif) => (
                      <span
                        key={`${m.ply}-${motif.code}`}
                        title={motif.detailZh}
                        className="px-1.5 py-0.5 rounded text-xs font-medium border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/12 text-[var(--xq-accent-gold)] leading-none"
                      >
                        {motif.labelZh}
                      </span>
                    ))}
                  </div>
                )}

                {m.comment && (
                  <p className="text-xs xq-text-secondary leading-relaxed">{m.comment}</p>
                )}

                {m.bestAlternative && m.bestFrom && m.bestTo && (
                  <div className="pt-1.5 border-t xq-border flex items-center justify-between gap-2 text-xs flex-wrap">
                    <span className="xq-text-muted">
                      推荐正着：
                      <strong className="font-serif-sc text-[var(--xq-accent-jade)] ml-1">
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
          })
        )}
        {coachSection}
      </div>
        </>
      )}
    </div>
  );
});
