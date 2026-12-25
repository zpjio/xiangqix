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
  X,
} from 'lucide-react';

import type { GameReviewProfile, PhaseScore, PlyEval } from '../gameReview';
import { MoveRecord, type MultiPVArrow } from '../types/xiangqi';
import { formatRedEvalLabel, normalizeEvalMate } from '../utils/evalFormat';
import { EvalGraph } from './EvalGraph';

interface GameReviewPanelProps {
  moves: MoveRecord[];
  currentPly: number;
  retryMistakePly: number | null;
  retryFeedback: string | null;
  retryHintRevealed?: boolean;
  retryTargetNotation?: string | null;
  onRevealRetryHint?: () => void;
  onClearRetryFeedback?: () => void;
  accuracyRed: number | null;
  accuracyBlack: number | null;
  openingNameZh?: string | null;
  reviewStatus: 'idle' | 'running' | 'done' | 'cancelled' | 'unavailable';
  reviewProgress: { done: number; total: number; etaMs?: number | null } | null;
  reviewProfile: GameReviewProfile;
  /** Profile used to generate the currently completed review report (if any). */
  reviewedProfile?: GameReviewProfile | null;
  phases: PhaseScore[] | null;
  /** Red-advantage pawns at ply 0 from completed review. */
  startEvalScore?: number | null;
  startMateIn?: number;
  /** Per-ply live evals streamed during/after whole-game review. */
  liveEvals?: (PlyEval | null)[] | null;
  isMistakeSaved?: (m: MoveRecord) => boolean;
  getSavedMistakeCardId?: (m: MoveRecord) => string | null;
  onAddMistakeCard?: (mistakeMove: MoveRecord) => void;
  onAddAllMistakesToVault?: (mistakes: MoveRecord[]) => void;
  onStartCurrentGameMistakeDrill?: (cardIds: string[]) => void;
  onChangeProfile: (profile: GameReviewProfile) => void;
  onStartReview: () => void;
  onCancelReview: () => void;
  onJumpPly: (ply: number) => void;
  onStartRetryMistake: (mistakeMove: MoveRecord) => void;
  onDemoBestAlternative: (mistakeMove: MoveRecord) => void;
  onHoverBestMove?: (arrow: MultiPVArrow | null) => void;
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
  return `${v}%`;
}

export const GameReviewPanel: React.FC<GameReviewPanelProps> = React.memo(({
  moves,
  currentPly,
  retryMistakePly,
  retryFeedback,
  retryHintRevealed = false,
  retryTargetNotation = null,
  onRevealRetryHint,
  onClearRetryFeedback,
  accuracyRed,
  accuracyBlack,
  openingNameZh,
  reviewStatus,
  reviewProgress,
  reviewProfile,
  reviewedProfile = null,
  phases,
  startEvalScore,
  startMateIn,
  liveEvals = null,
  isMistakeSaved,
  getSavedMistakeCardId,
  onAddMistakeCard,
  onAddAllMistakesToVault,
  onStartCurrentGameMistakeDrill,
  onChangeProfile,
  onStartReview,
  onCancelReview,
  onJumpPly,
  onStartRetryMistake,
  onHoverBestMove,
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
  const activeMistakeCardRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    return () => {
      if (shareTimerRef.current !== null) {
        window.clearTimeout(shareTimerRef.current);
      }
      onHoverBestMove?.(null);
    };
  }, [onHoverBestMove]);

  useEffect(() => {
    activeMistakeCardRef.current?.scrollIntoView({
      block: 'nearest',
      behavior: 'smooth',
    });
  }, [currentPly, mistakeCampFilter]);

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

  const currentGameSavedMistakeIds = useMemo(() => {
    if (!getSavedMistakeCardId) return [] as string[];
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const m of filteredMistakes) {
      const id = getSavedMistakeCardId(m);
      if (id && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    return ids;
  }, [filteredMistakes, getSavedMistakeCardId]);

  const activePhases = useMemo(
    () => (phases ? phases.filter((ph) => ph.red !== null || ph.black !== null) : []),
    [phases],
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
    <div className="flex-1 overflow-y-auto xq-scrollbar p-3.5 space-y-3 text-xs">
      {/* 单行顶栏：左侧「档位胶囊 + 重新分析」紧邻，右侧末尾「分享」 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <div
            className="inline-flex items-center p-0.5 rounded-md bg-[var(--xq-bg-canvas)] border xq-border shrink-0"
            title="复盘思考档位"
          >
            {(
              [
                { id: 'shallow', label: '快速', title: '每手 400ms，快速出图' },
                { id: 'standard', label: '标准', title: '每手 12 层，均衡推荐' },
                { id: 'deep', label: '精析', title: '每手 16 层，深度精析' },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                disabled={reviewStatus === 'running'}
                title={p.title}
                onClick={() => onChangeProfile(p.id)}
                className={`px-2 py-0.5 rounded text-xs cursor-pointer disabled:opacity-40 transition-colors whitespace-nowrap ${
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
              className="px-2.5 py-1 rounded-md border xq-border xq-text-secondary hover:text-[var(--xq-text-primary)] cursor-pointer whitespace-nowrap shrink-0"
            >
              取消
            </button>
          ) : reviewed ? (
            <button
              type="button"
              onClick={() => onStartReview()}
              disabled={engineUnavailable}
              title={
                engineUnavailable
                  ? '引擎未就绪'
                  : reviewedProfile && reviewedProfile !== reviewProfile
                    ? `已切换至「${reviewProfile === 'shallow' ? '快速' : reviewProfile === 'deep' ? '精析' : '标准'}」档位，点击重新分析本局`
                    : '按当前所选档位重新分析本局'
              }
              className={`px-2.5 py-1 rounded-md text-xs inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${
                reviewedProfile && reviewedProfile !== reviewProfile
                  ? 'xq-btn-primary'
                  : 'xq-btn-secondary'
              }`}
            >
              <RotateCcw className="w-3 h-3" />
              <span>重新分析</span>
            </button>
          ) : null}
        </div>

        {reviewed && onShareReview && (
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
            className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            {shareState === 'loading' ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : shareState === 'copied_weapp' || shareState === 'copied_web' ? (
              <Check className="w-3 h-3 text-[var(--xq-accent-jade)]" />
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
                      : '分享'}
            </span>
          </button>
        )}
      </div>

      {/* 识别布局副标题（独立轻展示，不挤占顶部操作栏） */}
      {openingNameZh && (
        <div className="flex items-center gap-1.5 text-xs xq-text-muted min-w-0">
          <span className="shrink-0">布局识别：</span>
          <span
            title={`布局识别：${openingNameZh}`}
            className="text-[var(--xq-accent-gold)] font-medium truncate"
          >
            {openingNameZh}
          </span>
        </div>
      )}

      {/* 失误重练实时反馈横幅（置顶常驻，无论滚动到哪张卡片都立即可见提示、退出与下一题） */}
      {retryFeedback && (
        <div className="sticky top-0 z-10 p-2.5 rounded-lg border border-[var(--xq-accent-gold)] bg-[var(--xq-bg-elevated)] shadow-md text-xs space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              <Sparkles className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0 mt-0.5" />
              <span className="font-medium leading-relaxed xq-text-primary">{retryFeedback}</span>
            </div>
            {retryMistakePly === null && onClearRetryFeedback && (
              <button
                type="button"
                onClick={onClearRetryFeedback}
                title="关闭提示"
                aria-label="关闭重练提示"
                className="p-0.5 rounded xq-btn-ghost xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5 pl-6 flex-wrap">
            {retryMistakePly !== null && !retryHintRevealed && onRevealRetryHint && (
              <button
                type="button"
                onClick={onRevealRetryHint}
                className="px-2 py-0.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 text-[var(--xq-accent-gold)]"
              >
                <Eye className="w-3 h-3" />
                <span>查看提示</span>
              </button>
            )}
            {retryMistakePly !== null && retryHintRevealed && retryTargetNotation && (
              <span className="px-2 py-0.5 rounded bg-[var(--xq-bg-canvas)] border xq-border text-xs text-[var(--xq-accent-jade)] font-serif-sc font-semibold">
                正着提示：{retryTargetNotation}
              </span>
            )}
            {retryMistakePly !== null && onClearRetryFeedback && (
              <button
                type="button"
                onClick={onClearRetryFeedback}
                className="px-2 py-0.5 rounded-md xq-btn-ghost text-xs xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer whitespace-nowrap shrink-0"
              >
                退出重练
              </button>
            )}
            {isOnVariation && onReturnToMainline && (
              <button
                type="button"
                onClick={onReturnToMainline}
                title="返回主谱分叉处并继续查看复盘报告"
                className="px-2 py-0.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="w-3 h-3" />
                <span>回主谱</span>
              </button>
            )}
            {retryMistakePly === null && nextMistake && (
              <button
                type="button"
                onClick={() => onJumpPly(nextMistake.ply)}
                className="px-2 py-0.5 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                <span>下一失误</span>
                <ChevronRight className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
      )}

      {engineUnavailable && (
        <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] xq-text-secondary">
          引擎未就绪，无法棋谱分析。不会显示假精准度；请先安装或连接引擎。
        </div>
      )}

      {(reviewStatus === 'idle' || reviewStatus === 'cancelled') &&
        !engineUnavailable &&
        moves.length < 1 && (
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

      {(reviewStatus === 'idle' || reviewStatus === 'cancelled') &&
        !engineUnavailable &&
        moves.length >= 1 && (
          <div className="p-4 rounded-xl border xq-border bg-[var(--xq-bg-canvas)] text-center space-y-2.5">
            <div className="text-[0.8125rem] font-semibold xq-text-primary">
              {reviewStatus === 'cancelled'
                ? '上次整局复盘已中断或取消'
                : `已载入 ${moves.length} 手棋谱，准备就绪`}
            </div>
            <p className="text-xs xq-text-muted leading-relaxed">
              {reviewStatus === 'cancelled'
                ? `可切换上方思考档位后重新分析当前 ${moves.length} 手棋谱。`
                : '分析红黑精准度、开中残分段表现与关键失误，支持失误手一键重练。'}
            </p>
            <button
              type="button"
              onClick={() => onStartReview()}
              className="px-4 py-1.5 rounded-md xq-btn-primary text-xs font-medium cursor-pointer"
            >
              {reviewStatus === 'cancelled' ? '重新分析' : '开始整局复盘'}（
              {reviewProfile === 'shallow'
                ? '快速'
                : reviewProfile === 'deep'
                  ? '精析'
                  : '标准'}
              ）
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
              <div className="text-xs xq-text-muted flex items-center gap-x-2.5 gap-y-0.5 font-mono-tabular flex-wrap">
                {reviewed ? (
                  <>
                    <span>妙 {countQuality(side.sideMoves, '妙')}</span>
                    <span>优 {countQuality(side.sideMoves, '优')}</span>
                    <span>良 {countQuality(side.sideMoves, '良')}</span>
                    <span className={inaccuracies > 0 ? 'text-[var(--xq-badge-inaccuracy)]' : ''}>
                      缓 {inaccuracies}
                    </span>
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

      {/* 开 / 中 / 残分段简报（仅展示有实际行棋的阶段，与上方精准度同口径） */}
      {reviewed && activePhases.length > 0 && (
        <div className="space-y-1.5">
          <span className="xq-text-secondary font-medium">阶段表现</span>
          <div
            className={`grid gap-2 ${
              activePhases.length === 1
                ? 'grid-cols-1'
                : activePhases.length === 2
                  ? 'grid-cols-2'
                  : 'grid-cols-3'
            }`}
          >
            {activePhases.map((ph) => (
              <div
                key={ph.phase}
                className={`px-2.5 py-2 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] ${
                  activePhases.length === 1
                    ? 'flex items-center justify-between gap-2'
                    : 'space-y-0.5'
                }`}
              >
                <div className="font-medium xq-text-secondary shrink-0">{ph.label}</div>
                <div className="font-mono-tabular text-xs">
                  红 {formatPhaseScore(ph.red)} · 黑 {formatPhaseScore(ph.black)}
                </div>
                <div className="text-xs xq-text-muted shrink-0">
                  失误 红{ph.redMistakes}/黑{ph.blackMistakes}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 2. 内嵌整局胜率演化曲线（支持扫描中实时出图与拖拽滑选） */}
      <EvalGraph
        moves={moves}
        currentPly={currentPly}
        onSelectPly={(ply) => onJumpPly(ply)}
        hasReviewScores={reviewed}
        startScore={startEvalScore}
        startMateIn={startMateIn}
        liveEvals={liveEvals}
        isRunning={reviewStatus === 'running'}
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

      {/* 4. 缓 / 败着诊断列表（支持一键「重练此手」与「收入错题」） */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="font-semibold xq-text-secondary flex items-center gap-1.5">
            <Target className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
            <span>关键失误复盘 ({criticalMistakes.length})</span>
          </span>
          <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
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
            {onStartCurrentGameMistakeDrill && currentGameSavedMistakeIds.length > 0 && (
              <button
                type="button"
                onClick={() => onStartCurrentGameMistakeDrill(currentGameSavedMistakeIds)}
                title="仅针对本局已收录的错题进行连续盲测抽考（退出或完成后自动回到本局复盘报告）"
                className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap text-[var(--xq-accent-gold)]"
              >
                <Play className="w-2.5 h-2.5 fill-current" />
                <span>抽考本局 ({currentGameSavedMistakeIds.length})</span>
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
            const isCurrentMistake = currentPly === m.ply;
            const canPreviewBestArrow =
              !isRetryingThis &&
              retryMistakePly === null &&
              Boolean(m.bestFrom && m.bestTo && m.bestAlternative) &&
              (currentPly === m.ply || currentPly === m.ply - 1);
            const isRed = m.piece.camp === 'red';
            const hasBestRef = Boolean(m.bestFrom && m.bestTo && m.bestAlternative);
            const alreadySaved = Boolean(isMistakeSaved && isMistakeSaved(m));
            const prevMove = m.ply > 1 ? moves[m.ply - 2] : undefined;
            const prevEval = m.ply === 1 ? startEvalScore : prevMove?.evalScore;
            const prevMate = m.ply === 1 ? startMateIn : prevMove?.mateIn;
            const currNorm =
              typeof m.mateIn === 'number' || typeof m.evalScore === 'number'
                ? normalizeEvalMate(m.evalScore ?? 0, m.mateIn)
                : null;
            const prevNorm =
              typeof prevMate === 'number' || typeof prevEval === 'number'
                ? normalizeEvalMate(prevEval ?? 0, prevMate)
                : null;
            const involvesMate =
              prevNorm?.mateIn !== undefined || currNorm?.mateIn !== undefined;
            const mateLossLabel = involvesMate
              ? currNorm?.mateIn !== undefined &&
                ((isRed && currNorm.mateIn < 0) || (!isRed && currNorm.mateIn > 0))
                ? '陷入被杀'
                : '错失杀棋'
              : null;
            const scoreLoss =
              !involvesMate &&
              prevNorm &&
              currNorm
                ? isRed
                  ? prevNorm.scorePawns - currNorm.scorePawns
                  : currNorm.scorePawns - prevNorm.scorePawns
                : null;
            return (
              <div
                key={`mistake-card-${m.ply}`}
                ref={isCurrentMistake ? activeMistakeCardRef : undefined}
                className={`p-3 rounded-lg border transition-colors space-y-2 ${
                  isRetryingThis || isCurrentMistake
                    ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/10 ring-1 ring-inset ring-[var(--xq-accent-gold)]/30'
                    : isRed
                    ? 'xq-border bg-[var(--xq-bg-canvas)] border-l-2 border-l-[var(--xq-accent-crimson)]'
                    : 'xq-border bg-[var(--xq-bg-canvas)] border-l-2 border-l-[var(--xq-border-strong)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onJumpPly(m.ply)}
                  className="w-full flex items-center justify-between gap-2 text-left group cursor-pointer"
                >
                  <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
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
                    <span className="font-mono-tabular text-xs xq-text-muted shrink-0">
                      第{m.ply}手
                    </span>
                    <span
                      className={`font-serif-sc font-bold text-sm group-hover:underline ${
                        isRed ? 'text-[var(--xq-accent-crimson)]' : 'xq-text-primary'
                      }`}
                    >
                      {m.notation}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {mateLossLabel ? (
                      <span
                        title="走子前后涉及强制杀棋变化"
                        className="px-1.5 py-0.5 rounded text-[11px] font-semibold bg-[var(--xq-badge-blunder)]/12 text-[var(--xq-badge-blunder)] leading-none shrink-0"
                      >
                        {mateLossLabel}
                      </span>
                    ) : typeof scoreLoss === 'number' && scoreLoss >= 0.4 ? (
                      <span
                        title="相较走前引擎评估的局势亏损分值"
                        className="px-1.5 py-0.5 rounded text-[11px] font-mono-tabular font-semibold bg-[var(--xq-badge-blunder)]/12 text-[var(--xq-badge-blunder)] leading-none shrink-0"
                      >
                        亏 {scoreLoss.toFixed(1)}
                      </span>
                    ) : null}
                    {currNorm && (
                      <span
                        title="走后局面分（正值红优，负值黑优）"
                        className="font-mono-tabular text-xs xq-text-secondary"
                      >
                        ({formatRedEvalLabel(currNorm.scorePawns, currNorm.mateIn, { style: 'signed' })})
                      </span>
                    )}
                  </div>
                </button>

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

                <div
                  onMouseEnter={() => {
                    if (
                      !canPreviewBestArrow ||
                      !onHoverBestMove ||
                      !m.bestFrom ||
                      !m.bestTo ||
                      !m.bestAlternative
                    ) {
                      return;
                    }
                    onHoverBestMove({
                      rank: 1,
                      from: m.bestFrom,
                      to: m.bestTo,
                      scoreText: `正着 ${m.bestAlternative}`,
                      notation: m.bestAlternative,
                      isGhostPreview: true,
                    });
                  }}
                  onMouseLeave={() => onHoverBestMove?.(null)}
                  className="pt-1.5 border-t xq-border flex items-center justify-between gap-2 text-xs"
                >
                  <span className="xq-text-muted min-w-0 truncate">
                    {m.bestAlternative ? (
                      <>
                        推荐正着：
                        <strong className="font-serif-sc text-[var(--xq-accent-jade)] ml-1">
                          {m.bestAlternative}
                        </strong>
                      </>
                    ) : (
                      <span>点击上方跳转查看局面</span>
                    )}
                  </span>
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
                        className={`px-2 py-0.5 rounded-md text-xs flex items-center gap-1 whitespace-nowrap ${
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
                      onClick={() => {
                        onHoverBestMove?.(null);
                        onStartRetryMistake(m);
                      }}
                      title="退回失误前一手，隐藏引擎提示独立找出正着"
                      className="px-2 py-0.5 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>重练此手</span>
                    </button>
                  </div>
                </div>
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
