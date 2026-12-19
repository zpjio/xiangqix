import React from 'react';
import {
  AlertTriangle,
  ChevronUp,
  CheckCircle2,
  CircleHelp,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  GitCompare,
  Play,
  RefreshCw,
  Square,
  Upload,
  Zap,
} from 'lucide-react';
import { useEngineTelemetry } from '../state/engineTelemetryStore';
import { SCRUB_MOVETIME_MS } from '../studyAnalysis';
import {
  Camp,
  DepthCeiling,
  EngineInstallStatus,
  MultiPVArrow,
  MultiPVLine,
  Position,
  WorkspaceMode,
} from '../types/xiangqi';

export interface EngineStreamTelemetry {
  depth: number;
  selDepth: number;
  nodes: number;
  nps: number;
  elapsedMs: number;
}

interface EnginePanelProps {
  engineStatus: EngineInstallStatus;
  installProgress: number;
  installProgressMessage?: string;
  engineLabel?: string;
  /** 引擎完整名（id name / 文件名），tooltip 用；缺省回退 engineLabel。 */
  engineFullName?: string;
  isAnalyzing: boolean;
  depthCeiling: DepthCeiling;
  scrubGlance: boolean;
  isSettled?: boolean;
  secondarySettled?: boolean;
  linkObserveActive?: boolean;
  syncStudyStrength?: 'off' | 'fast' | 'standard' | 'deep';
  observeDeepOverride?: boolean;
  backpressureActive?: boolean;
  onToggleObserveDeep?: () => void;
  streamTelemetry: EngineStreamTelemetry;
  currentTurn?: Camp;
  lines: MultiPVLine[];
  compareMode?: boolean;
  compareDisabledReason?: string | null;
  secondaryLines?: MultiPVLine[];
  secondaryEngineName?: string;
  hasSecondaryEngine?: boolean;
  secondaryStarted?: boolean;
  secondaryStarting?: boolean;
  secondaryError?: string | null;
  primaryError?: string | null;
  masked?: boolean;
  maskedReasonText?: string;
  onRevealMasked?: () => void;
  onToggleCompare?: () => void;
  onCollapseEngine?: () => void;
  onPickSecondaryEngine?: () => void;
  onImportSecondaryEngineArchive?: () => void;
  onUseBuiltinSecondaryEngine?: () => void;
  onRetrySecondaryEngine?: () => void;
  onRetryPrimaryEngine?: () => void;
  onOpenEngineHelp?: () => void;
  workspace?: WorkspaceMode;
  analysisBlockedReason?: string | null;
  onImportEngineArchive: () => void;
  onOpenEngineGuidePage: () => void;
  onOpenEngineSettings: () => void;
  onToggleAnalysis: () => void;
  onSelectMultiPVMove: (from: Position, to: Position) => void;
  onPlayMultiPVStep?: (line: MultiPVLine, stepIndex: number) => void;
  onInsertMultiPVLine?: (line: MultiPVLine) => void;
  onHoverMultiPVMove: (arrow: MultiPVArrow | null) => void;
}

function formatNodeCount(nodes: number): string {
  if (nodes >= 1_000_000) return `${(nodes / 1_000_000).toFixed(2)}M`;
  if (nodes >= 1_000) return `${Math.round(nodes / 1_000)}k`;
  return `${nodes}`;
}

export const EnginePanel: React.FC<EnginePanelProps> = React.memo(({
  engineStatus,
  installProgress,
  installProgressMessage,
  engineLabel = '主引擎',
  engineFullName = '',
  isAnalyzing,
  depthCeiling,
  scrubGlance,
  isSettled = false,
  secondarySettled = false,
  linkObserveActive = false,
  syncStudyStrength = 'standard',
  observeDeepOverride = false,
  backpressureActive = false,
  onToggleObserveDeep,
  streamTelemetry,
  currentTurn = 'red',
  lines,
  compareMode = false,
  compareDisabledReason = null,
  secondaryLines = [],
  secondaryEngineName = '',
  hasSecondaryEngine = false,
  secondaryStarted = false,
  secondaryStarting = false,
  secondaryError = null,
  primaryError = null,
  masked = false,
  maskedReasonText,
  onRevealMasked,
  onToggleCompare,
  onCollapseEngine,
  onPickSecondaryEngine,
  onImportSecondaryEngineArchive,
  onUseBuiltinSecondaryEngine,
  onRetrySecondaryEngine,
  onRetryPrimaryEngine,
  onOpenEngineHelp,
  workspace = 'study',
  analysisBlockedReason = null,
  onImportEngineArchive,
  onOpenEngineGuidePage,
  onOpenEngineSettings,
  onToggleAnalysis,
  onSelectMultiPVMove,
  onPlayMultiPVStep,
  onInsertMultiPVLine,
  onHoverMultiPVMove,
}) => {
  const liveTelemetry = useEngineTelemetry('primary');
  const secondaryTelemetry = useEngineTelemetry('secondary');
  const activeTelemetry =
    liveTelemetry.depth > 0 || liveTelemetry.elapsedMs > 0 || liveTelemetry.nodes > 0
      ? liveTelemetry
      : streamTelemetry;
  const primaryLine = lines[0];
  const secondaryTop = secondaryLines[0];
  const liveAnalysisHidden = workspace === 'play';
  const analysisDisabled = engineStatus !== 'ready' || !!analysisBlockedReason;
  const isWaitingFirstLine =
    engineStatus === 'ready' && isAnalyzing && !compareMode && !primaryLine && !masked;
  const [showLoadingSkeleton, setShowLoadingSkeleton] = React.useState(false);

  React.useEffect(() => {
    if (!isWaitingFirstLine) {
      setShowLoadingSkeleton(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setShowLoadingSkeleton(true);
    }, 140);
    return () => window.clearTimeout(timer);
  }, [isWaitingFirstLine]);

  const formatScore = (cp: number) => {
    if (!Number.isFinite(cp) || Math.abs(cp) < 0.005) return '均势';
    if (Math.abs(cp) >= 900) {
      const steps = Math.max(1, Math.round(1000 - Math.abs(cp)));
      return cp > 0 ? `红杀${steps}` : `黑杀${steps}`;
    }
    return cp > 0 ? `红+${cp.toFixed(2)}` : `黑+${Math.abs(cp).toFixed(2)}`;
  };
  const formatLineScore = (line: MultiPVLine) => {
    if (line.mate !== undefined) {
      const steps = Math.max(1, Math.abs(line.mate));
      return line.mate >= 0 ? `红杀${steps}` : `黑杀${steps}`;
    }
    return formatScore(line.scoreCp);
  };
  const scoreColorClass = (cp: number) => {
    if (!Number.isFinite(cp) || Math.abs(cp) < 0.005) return 'xq-text-muted';
    return cp > 0 ? 'text-[var(--xq-accent-crimson)]' : 'xq-text-secondary';
  };
  const depthCap = scrubGlance ? null : depthCeiling;
  const primaryDepthReached = depthCap != null && activeTelemetry.depth >= depthCap;
  const secondaryDepthReached =
    depthCap == null ||
    !compareMode ||
    !hasSecondaryEngine ||
    !secondaryStarted ||
    Boolean(secondaryError) ||
    Math.max(secondaryTelemetry.depth, secondaryTop?.depth ?? 0) >= depthCap;
  const depthReached = primaryDepthReached && secondaryDepthReached;
  const timeReached = scrubGlance && activeTelemetry.elapsedMs >= SCRUB_MOVETIME_MS;
  const isPermanentDeepObserve = linkObserveActive && syncStudyStrength === 'deep';
  const isDeepObserveNow = linkObserveActive && (observeDeepOverride || isPermanentDeepObserve) && !backpressureActive;
  const budgetTitle = linkObserveActive
    ? backpressureActive
      ? '识别延迟偏高，已临时降档预算拆棋以保持同步流畅'
      : observeDeepOverride
        ? '当前局面正在深度无限拆棋，落子后自动恢复预算模式'
        : isPermanentDeepObserve
          ? '观棋深度拆棋：当前已设为无限深算，持续加深直到局面变化'
          : '观棋预算拆棋：按时间与深度上限先到先停，降低发热与卡顿'
    : scrubGlance
      ? '连续翻谱时先给出短时结果，停住约 1 秒后继续深算'
      : depthCeiling != null
        ? `算到 ${depthCeiling} 层后停止，便于按同一深度对比局面`
        : '持续深算，直到停止分析或局面变化';
  const allSettled = isSettled && (!compareMode || !secondaryStarted || secondarySettled);
  const isSearchingNow = isAnalyzing && !allSettled && !depthReached && !timeReached;

  const isConsensus =
    compareMode &&
    !!primaryLine &&
    !!secondaryTop &&
    primaryLine.firstMove.from.row === secondaryTop.firstMove.from.row &&
    primaryLine.firstMove.from.col === secondaryTop.firstMove.from.col &&
    primaryLine.firstMove.to.row === secondaryTop.firstMove.to.row &&
    primaryLine.firstMove.to.col === secondaryTop.firstMove.to.col;
  const evalDiff =
    primaryLine && secondaryTop
      ? primaryLine.mate !== undefined || secondaryTop.mate !== undefined
        ? primaryLine.mate !== undefined &&
          secondaryTop.mate !== undefined &&
          primaryLine.mate * secondaryTop.mate > 0
          ? '同判杀棋'
          : `${formatLineScore(primaryLine)} / ${formatLineScore(secondaryTop)}`
        : `Δ${Math.abs(primaryLine.scoreCp - secondaryTop.scoreCp).toFixed(2)}`
      : 'Δ0.00';

  const primaryStatusSummary = `${engineFullName || engineLabel} · d=${activeTelemetry.depth}/${
    activeTelemetry.selDepth || activeTelemetry.depth
  }${activeTelemetry.nodes > 0 ? ` · ${formatNodeCount(activeTelemetry.nodes)} 节点` : ''}${
    activeTelemetry.nps > 0 ? ` · ${activeTelemetry.nps}k/s` : ''
  }${primaryLine && primaryLine.hashfull > 0 ? ` · hf=${primaryLine.hashfull}` : ''} · ${(
    activeTelemetry.elapsedMs / 1000
  ).toFixed(1)}s`;
  const secondaryStatusSummary =
    compareMode && hasSecondaryEngine && (secondaryTelemetry.depth > 0 || secondaryTop)
      ? ` | ${secondaryEngineName || '第二引擎'} · d=${
          secondaryTelemetry.depth || secondaryTop?.depth || 0
        }/${
          secondaryTelemetry.selDepth ||
          secondaryTelemetry.depth ||
          secondaryTop?.selDepth ||
          secondaryTop?.depth ||
          0
        }${
          secondaryTelemetry.nodes > 0
            ? ` · ${formatNodeCount(secondaryTelemetry.nodes)} 节点`
            : ''
        }${
          (secondaryTelemetry.nps || secondaryTop?.nps || 0) > 0
            ? ` · ${secondaryTelemetry.nps || secondaryTop?.nps}k/s`
            : ''
        }`
      : '';
  const statusTooltip = !isAnalyzing
    ? '分析已暂停'
    : `${primaryStatusSummary}${secondaryStatusSummary}`;

  const renderPvCard = (
    line: MultiPVLine,
    variant: 'primary' | 'secondary',
    showRankBadge: boolean
  ) => {
    const isSecondary = variant === 'secondary';
    const hoverBorderClass = isSecondary
      ? 'hover:border-[var(--xq-accent-azure)]'
      : 'hover:border-[var(--xq-accent-gold)]';
    const firstMoveColor = isSecondary
      ? 'text-[var(--xq-accent-azure)]'
      : 'text-[var(--xq-accent-gold)]';
    const insertBtnClass = isSecondary
      ? 'border-[var(--xq-accent-azure)]/45 bg-[var(--xq-accent-azure)]/12 text-[var(--xq-accent-azure)] hover:bg-[var(--xq-accent-azure)]/20'
      : 'border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/12 text-[var(--xq-accent-gold)] hover:bg-[var(--xq-accent-gold)]/20';

    return (
      <div
        key={`${variant}-multipv-${line.multipv}`}
        onMouseEnter={() =>
          onHoverMultiPVMove({
            rank: line.multipv,
            from: line.firstMove.from,
            to: line.firstMove.to,
            scoreText: isSecondary
              ? `[副] ${line.firstMove.notation}`
              : `预览 ${line.firstMove.notation}`,
            notation: line.firstMove.notation,
            isGhostPreview: true,
          })
        }
        onMouseLeave={() => onHoverMultiPVMove(null)}
        className={`w-full px-2.5 py-1.5 rounded-md border xq-border ${hoverBorderClass} hover:bg-[var(--xq-bg-hover)] transition-colors group`}
      >
        {/* 第一行：排名 + 评分 + 首步推荐 + 试走/存入变着 */}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              onHoverMultiPVMove(null);
              onSelectMultiPVMove(line.firstMove.from, line.firstMove.to);
            }}
            title={`点击试走首步「${line.firstMove.notation}」`}
            className="flex items-center gap-2 min-w-0 text-left cursor-pointer"
          >
            {showRankBadge && (
              <span
                className={`w-5 h-5 rounded text-xs font-mono-tabular font-bold flex items-center justify-center shrink-0 ${
                  line.multipv === 1
                    ? 'bg-[var(--xq-btn-engine-bg)] text-[var(--xq-btn-engine-text)]'
                    : 'bg-[var(--xq-bg-canvas)] xq-text-secondary border xq-border'
                }`}
              >
                {line.multipv}
              </span>
            )}
            <span
              className={`font-mono-tabular text-xs font-semibold min-w-[3.8rem] shrink-0 ${scoreColorClass(
                line.scoreCp,
              )}`}
            >
              {formatLineScore(line)}
            </span>
            <span className={`font-serif-sc font-bold text-sm shrink-0 group-hover:underline ${firstMoveColor}`}>
              {line.firstMove.notation}
            </span>
          </button>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                onHoverMultiPVMove(null);
                onSelectMultiPVMove(line.firstMove.from, line.firstMove.to);
              }}
              title={`试走推荐首步「${line.firstMove.notation}」`}
              className="px-1.5 py-0.5 rounded text-xs xq-text-secondary hover:text-[var(--xq-text-primary)] hover:bg-[var(--xq-bg-active)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              试走
            </button>
            {onInsertMultiPVLine && line.pvMoves.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  onHoverMultiPVMove(null);
                  onInsertMultiPVLine(line);
                }}
                title="将该条推荐变例完整写入当前节点变着树"
                className={`px-1.5 py-0.5 rounded border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${insertBtnClass}`}
              >
                存入变着
              </button>
            )}
          </div>
        </div>

        {/* 第二行：后续推演着法完整换行展示，每一步皆可直接点击连续试走 */}
        {line.pvMoves.length > 1 && (
          <div
            className={`${
              showRankBadge ? 'pl-7' : 'pl-1'
            } pt-1 flex flex-wrap items-center gap-x-1 gap-y-0.5 text-[0.8125rem] leading-snug`}
          >
            <span className="text-[11px] xq-text-muted select-none shrink-0 mr-0.5">
              后续
            </span>
            {line.pvMoves.slice(1).map((moveNotation, offsetIdx) => {
              const stepIdx = offsetIdx + 1;
              const stepIsRed =
                currentTurn === 'red' ? stepIdx % 2 === 0 : stepIdx % 2 === 1;
              return (
                <React.Fragment key={`${variant}-${line.multipv}-step-${stepIdx}`}>
                  {offsetIdx > 0 && (
                    <span
                      className="text-[11px] xq-text-muted opacity-50 select-none"
                      aria-hidden="true"
                    >
                      →
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onHoverMultiPVMove(null);
                      if (onPlayMultiPVStep) {
                        onPlayMultiPVStep(line, stepIdx);
                      } else {
                        onSelectMultiPVMove(line.firstMove.from, line.firstMove.to);
                      }
                    }}
                    title={`点击直接连续推演至第 ${stepIdx + 1} 手「${moveNotation}」`}
                    className={`font-serif-sc px-1 rounded hover:bg-[var(--xq-bg-active)] hover:text-[var(--xq-accent-gold)] transition-colors cursor-pointer whitespace-nowrap ${
                      stepIsRed ? 'text-[var(--xq-accent-crimson)]' : 'xq-text-secondary'
                    }`}
                  >
                    {moveNotation}
                  </button>
                </React.Fragment>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <section className="flex-1 flex flex-col border-b xq-border min-h-0 overflow-hidden">
      {/* 引擎舱顶栏：启动开关 + 主引擎名称 + 双擎对比 + 威胁雷达 */}
      <div className="px-3.5 py-1.5 border-b xq-border flex items-center justify-between gap-2 shrink-0">
        {engineStatus === 'ready' ? (
          <>
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              {!liveAnalysisHidden && (
                <button
                  type="button"
                  onClick={onToggleAnalysis}
                  disabled={analysisDisabled && !isAnalyzing}
                  title={
                    analysisBlockedReason
                      ? analysisBlockedReason
                      : isAnalyzing
                        ? '停止当前局面实时分析'
                        : '开始当前局面实时分析（不切换复盘报告）'
                  }
                  className={`px-2.5 py-1 rounded-md text-[0.8125rem] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer shadow-2xs disabled:opacity-40 disabled:cursor-not-allowed ${
                    isAnalyzing ? 'xq-btn-engine-on' : 'xq-btn-primary'
                  }`}
                >
                  {isAnalyzing ? (
                    <>
                      <Square className="w-2.5 h-2.5 fill-current" />
                      <span>停止分析</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-2.5 h-2.5 fill-current" />
                      <span>开始分析</span>
                    </>
                  )}
                </button>
              )}

              {liveAnalysisHidden && (
                <span className="text-[0.8125rem] xq-text-secondary font-medium whitespace-nowrap">
                  实战对弈中
                </span>
              )}

              {isAnalyzing && !liveAnalysisHidden && (
                <span
                  title={`${budgetTitle} · ${statusTooltip}`}
                  className="flex items-center gap-1 shrink-0 text-xs text-[var(--xq-accent-jade)]"
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full bg-[var(--xq-accent-jade)] ${
                      isSearchingNow ? 'animate-pulse' : ''
                    }`}
                    aria-hidden="true"
                  />
                  <span>{isSearchingNow ? '推演中' : '已完成'}</span>
                  {linkObserveActive ? (
                    backpressureActive ? (
                      <span className="text-[var(--xq-accent-gold)]">降速</span>
                    ) : isDeepObserveNow ? (
                      <span className="text-[var(--xq-accent-gold)]">深拆</span>
                    ) : (
                      <span className="xq-text-muted">预算</span>
                    )
                  ) : scrubGlance ? (
                    <span className="xq-text-muted">速览</span>
                  ) : depthCeiling != null ? (
                    <span className="xq-text-muted">封顶{depthCeiling}</span>
                  ) : null}
                </span>
              )}

              {!compareMode ? (
                <span
                  className="text-xs xq-text-muted flex items-center gap-1 min-w-0"
                  title={
                    primaryError
                      ? primaryError
                      : `${engineFullName || engineLabel} 已就绪`
                  }
                >
                  {primaryError ? (
                    <AlertTriangle className="w-3.5 h-3.5 text-[var(--xq-accent-crimson)] shrink-0" />
                  ) : isAnalyzing ? null : (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[var(--xq-accent-jade)] shrink-0" />
                  )}
                  <span className="truncate font-medium xq-text-secondary">
                    {primaryError ? `${engineLabel}（启动失败）` : engineLabel}
                  </span>
                </span>
              ) : (
                <span className="text-[0.8125rem] font-medium text-[var(--xq-accent-gold)] truncate">
                  双擎并行对比
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {linkObserveActive && isAnalyzing && !isPermanentDeepObserve && onToggleObserveDeep && (
                <button
                  type="button"
                  onClick={onToggleObserveDeep}
                  disabled={backpressureActive && !observeDeepOverride}
                  title={
                    observeDeepOverride
                      ? '停止当前局面的无限深拆，恢复观棋预算模式'
                      : '对当前局面开启无限深度拆棋（落子后自动恢复预算模式）'
                  }
                  className={`px-2 py-1 rounded-md text-xs whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    observeDeepOverride ? 'xq-btn-option-active' : 'xq-btn-secondary'
                  }`}
                >
                  {observeDeepOverride ? '停止深拆' : '深度拆棋'}
                </button>
              )}
              <button
                type="button"
                onClick={onToggleCompare}
                disabled={!!compareDisabledReason && !compareMode}
                title={
                  compareDisabledReason ||
                  `开启/关闭双引擎并行对比 (快捷键 C)：${engineLabel} vs ${secondaryEngineName || '第二引擎'}`
                }
                className={`px-2 py-1 rounded-md text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  compareMode ? 'xq-btn-option-active' : 'xq-btn-secondary'
                }`}
              >
                <GitCompare className="w-3.5 h-3.5" />
                <span>双擎对比</span>
              </button>
              {onCollapseEngine && (
                <button
                  type="button"
                  onClick={onCollapseEngine}
                  title="收起为 32px 单行估值摘要条（释放下方阅读空间）"
                  aria-label="收起引擎分析舱"
                  className="w-6 h-6 rounded-md xq-btn-ghost flex items-center justify-center xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer shrink-0"
                >
                  <ChevronUp className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="flex items-center gap-2 text-[0.8125rem] font-semibold">
              <AlertTriangle className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
              <span>引擎分析舱</span>
            </div>
            <span className="px-2 py-0.5 rounded text-xs border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/12 text-[var(--xq-accent-gold)] font-medium">
              {engineStatus === 'installing' ? '正在安装组件…' : '未检测到本地引擎'}
            </span>
          </>
        )}
      </div>

      {/* 双擎对称配对栏 */}
      {engineStatus === 'ready' && compareMode && (
        <div className="px-3.5 py-1.5 border-b xq-border bg-[var(--xq-bg-canvas)]/70 flex items-center gap-1.5 text-[0.8125rem] shrink-0">
          <div className="flex-1 min-w-0 flex items-center gap-1.5">
            <span className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-jade)] text-[#F4EFE2] font-bold text-xs shrink-0">
              主
            </span>
            <span
              className="truncate font-medium xq-text-primary"
              title={engineFullName || engineLabel}
            >
              {engineLabel}
            </span>
          </div>

          <div className="flex-1 min-w-0 flex items-center justify-end gap-1.5">
            <span className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-azure)] text-[#F4EFE2] font-bold text-xs shrink-0">
              副
            </span>
            {hasSecondaryEngine ? (
              <span
                className="truncate font-medium xq-text-primary"
                title={secondaryEngineName || '第二引擎'}
              >
                {secondaryEngineName || '第二引擎'}
              </span>
            ) : (
              <div className="flex items-center gap-1 min-w-0">
                {onUseBuiltinSecondaryEngine && (
                  <button
                    type="button"
                    onClick={onUseBuiltinSecondaryEngine}
                    title="将象棋X 内置引擎挂载为副擎"
                    className="px-2 py-0.5 rounded border border-dashed border-[var(--xq-accent-azure)]/55 bg-[var(--xq-accent-azure)]/8 hover:bg-[var(--xq-accent-azure)]/15 text-xs text-[var(--xq-accent-azure)] font-medium flex items-center gap-1 cursor-pointer truncate transition-colors"
                  >
                    <span className="truncate">使用内置</span>
                  </button>
                )}
                {onImportSecondaryEngineArchive && (
                  <button
                    type="button"
                    onClick={onImportSecondaryEngineArchive}
                    title="导入副引擎压缩包（.7z / .zip）"
                    className="px-2 py-0.5 rounded border border-dashed border-[var(--xq-accent-azure)]/55 bg-[var(--xq-accent-azure)]/8 hover:bg-[var(--xq-accent-azure)]/15 text-xs text-[var(--xq-accent-azure)] font-medium flex items-center gap-1 cursor-pointer truncate transition-colors"
                  >
                    <Upload className="w-3 h-3 shrink-0" />
                    <span className="truncate">导入压缩包</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onPickSecondaryEngine ?? onOpenEngineSettings}
                  title="选择本地第二 UCI 引擎可执行文件"
                  className="px-2 py-0.5 rounded border border-dashed border-[var(--xq-accent-azure)]/55 bg-[var(--xq-accent-azure)]/8 hover:bg-[var(--xq-accent-azure)]/15 text-xs text-[var(--xq-accent-azure)] font-medium flex items-center gap-1 cursor-pointer truncate transition-colors"
                >
                  <FolderOpen className="w-3 h-3 shrink-0" />
                  <span className="truncate">选择…</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 主体：未安装 / 安装中 / 遮罩 / 暂停待命 / 单擎 / 双擎（超出可用高度时展示滚动条） */}
      <div className="flex-1 min-h-0 overflow-y-auto xq-scrollbar">
        {engineStatus === 'missing' ? (
          <div className="p-3.5 space-y-2.5 bg-[var(--xq-bg-canvas)]/60">
            <div className="space-y-1">
              <div className="text-[0.8125rem] font-semibold xq-text-primary">
                未配置本地 UCI / UCCI 引擎
              </div>
              <p className="text-xs xq-text-secondary leading-relaxed">
                局面评估与候选主变支持内置引擎或本地标准 UCI / UCCI 外部引擎。如需了解外部引擎获取与导入方式，可查看官网接入指南。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => onOpenEngineGuidePage()}
                className="py-1.5 px-3 rounded-md xq-btn-primary text-xs flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>外部引擎指南</span>
              </button>

              <button
                type="button"
                onClick={onImportEngineArchive}
                className="py-1.5 px-3 rounded-md xq-btn-secondary text-xs flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5 opacity-85" />
                <span>导入压缩包</span>
              </button>

              <button
                type="button"
                onClick={onOpenEngineSettings}
                className="py-1.5 px-3 rounded-md xq-btn-secondary text-xs flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <FolderOpen className="w-3.5 h-3.5 opacity-80" />
                <span>设置 / 手动选择</span>
              </button>
            </div>
          </div>
        ) : engineStatus === 'installing' ? (
          <div className="p-4 space-y-2.5 bg-[var(--xq-bg-canvas)]/60">
            <div className="flex items-center justify-between text-xs gap-2">
              <span className="font-semibold xq-text-primary truncate">
                {installProgressMessage || '正在安装引擎组件…'}
              </span>
              <span className="font-mono-tabular font-bold text-[var(--xq-accent-gold)] shrink-0">
                {installProgress}%
              </span>
            </div>
            <div className="w-full h-2 rounded-full bg-[var(--xq-bg-elevated)] border xq-border overflow-hidden">
              <div
                className="h-full bg-[var(--xq-btn-primary-bg)] transition-all duration-150"
                style={{ width: `${installProgress}%` }}
              />
            </div>
            <p className="text-xs xq-text-muted">
              安装完成后将自动写入本地引擎目录并开启实时主变分析
            </p>
          </div>
        ) : masked ? (
          <div className="py-2.5 px-3.5 flex items-center justify-between gap-2 text-xs bg-[var(--xq-bg-canvas)]/70">
            <div className="flex items-center gap-1.5 min-w-0 xq-text-secondary">
              <EyeOff className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
              <span className="truncate">
                {maskedReasonText || '防剧透遮罩已开启 · 已隐藏引擎评分与候选推荐变例'}
              </span>
            </div>
            {onRevealMasked && (
              <button
                type="button"
                onClick={onRevealMasked}
                className="px-2.5 py-1 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Eye className="w-3 h-3 text-[var(--xq-accent-gold)]" />
                <span>揭晓分析</span>
              </button>
            )}
          </div>
        ) : primaryError && !isAnalyzing ? (
          <div className="p-3.5 space-y-2 bg-[var(--xq-bg-canvas)]/60">
            <div className="flex items-start gap-1.5 text-[0.8125rem] text-[var(--xq-accent-crimson)]">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span className="leading-snug break-all">{primaryError}</span>
            </div>
            <div className="flex items-center flex-wrap gap-1.5">
              {onRetryPrimaryEngine && (
                <button
                  type="button"
                  onClick={onRetryPrimaryEngine}
                  className="px-2.5 py-1 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>重试启动</span>
                </button>
              )}
              <button
                type="button"
                onClick={onOpenEngineSettings}
                className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <FolderOpen className="w-3 h-3" />
                <span>更换引擎</span>
              </button>
              {onOpenEngineHelp && (
                <button
                  type="button"
                  onClick={onOpenEngineHelp}
                  className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <CircleHelp className="w-3 h-3" />
                  <span>排查指南</span>
                </button>
              )}
            </div>
          </div>
        ) : !isAnalyzing && !(compareMode && !hasSecondaryEngine) ? (
          <div className="py-2.5 px-3.5 flex items-center justify-between gap-2 text-[0.8125rem] xq-text-muted bg-[var(--xq-bg-canvas)]/40">
            <span className="truncate">
              {analysisBlockedReason
                ? analysisBlockedReason
                : `${engineLabel}已就绪 · 点击左上方「开始分析」推演当前局面`}
            </span>
            <span className="text-xs font-mono-tabular shrink-0 opacity-75">
              待命中
            </span>
          </div>
        ) : !compareMode && !primaryLine ? (
          <div
            role="status"
            aria-live="polite"
            className="p-2.5 space-y-1.5"
          >
            <div className="px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between gap-2 text-[0.8125rem]">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="px-1.5 py-0.5 rounded text-xs bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] border border-[var(--xq-accent-jade)]/30 shrink-0 whitespace-nowrap">
                  {engineLabel}
                </span>
                <span className="xq-text-secondary truncate">
                  正在推演首层主变…
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0 text-xs xq-text-muted">
                <span
                  className="w-1.5 h-1.5 rounded-full bg-[var(--xq-accent-jade)] animate-pulse"
                  aria-hidden="true"
                />
                <span>推演中</span>
              </div>
            </div>

            {showLoadingSkeleton && (
              <div className="space-y-1.5" aria-hidden="true">
                {[0, 1, 2].map((idx) => (
                  <div
                    key={idx}
                    className="px-2.5 py-2 rounded-md border xq-border bg-[var(--xq-bg-canvas)]/60 space-y-1.5 animate-pulse"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-4 h-4 rounded bg-[var(--xq-bg-elevated)] border xq-border shrink-0" />
                        <span className="h-3.5 w-20 rounded bg-[var(--xq-bg-elevated)]" />
                      </div>
                      <span className="h-3.5 w-12 rounded bg-[var(--xq-bg-elevated)] shrink-0" />
                    </div>
                    <div className="h-3 w-4/5 rounded bg-[var(--xq-bg-elevated)]/80" />
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : !compareMode && primaryLine ? (
          /* ==================== 单引擎标准模式 ==================== */
          <div className="p-2.5 space-y-1.5">
            <div
              title={`深度 ${primaryLine.depth}${primaryLine.nps > 0 ? ` · ${primaryLine.nps}k/s` : ''}${primaryLine.hashfull > 0 ? ` · hf=${primaryLine.hashfull}` : ''} · 评分 ${formatLineScore(primaryLine)}`}
              className="px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between gap-2 text-[0.8125rem]"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="px-1.5 py-0.5 rounded text-xs bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] border border-[var(--xq-accent-jade)]/30 shrink-0 whitespace-nowrap">
                  {engineLabel}
                </span>
                <span className="font-medium xq-text-primary truncate">
                  {primaryLine.summaryText}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-xs font-mono-tabular xq-text-muted">
                  d={primaryLine.depth}
                  {primaryLine.nps > 0 ? `·${primaryLine.nps}k` : ''}
                </span>
                <span
                  className={`min-w-[4.2rem] text-right font-mono-tabular font-bold text-sm ${scoreColorClass(
                    primaryLine.scoreCp,
                  )}`}
                >
                  {formatLineScore(primaryLine)}
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              {lines.map((line) => renderPvCard(line, 'primary', true))}
            </div>
          </div>
        ) : (
          /* ==================== 双擎对比并行模式 ==================== */
          <div className="p-2.5 space-y-2">
            {hasSecondaryEngine && primaryLine && secondaryTop ? (
              isConsensus ? (
                <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-jade)]/40 bg-[var(--xq-accent-jade)]/10 flex items-center justify-between gap-2 text-[0.8125rem]">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <CheckCircle2 className="w-3.5 h-3.5 text-[var(--xq-accent-jade)] shrink-0" />
                    <span className="font-semibold text-[var(--xq-accent-jade)] shrink-0">
                      双擎共识：
                    </span>
                    <span className="xq-text-primary truncate">
                      一致首推{' '}
                      <strong className="font-serif-sc text-[var(--xq-accent-gold)]">
                        {primaryLine.firstMove.notation}
                      </strong>
                    </span>
                  </div>
                  <span className="font-mono-tabular text-xs xq-text-secondary shrink-0">
                    分差 {evalDiff}
                  </span>
                </div>
              ) : (
                <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/12 flex items-center justify-between gap-2 text-[0.8125rem]">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Zap className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                    <span className="font-semibold text-[var(--xq-accent-gold)] shrink-0">
                      双擎分歧：
                    </span>
                    <span className="xq-text-primary truncate">
                      {engineLabel}推{' '}
                      <strong className="font-serif-sc text-[var(--xq-accent-jade)]">
                        {primaryLine.firstMove.notation}
                      </strong>{' '}
                      · {secondaryEngineName || '副擎'}推{' '}
                      <strong className="font-serif-sc text-[var(--xq-accent-azure)]">
                        {secondaryTop.firstMove.notation}
                      </strong>
                    </span>
                  </div>
                  <span className="font-mono-tabular text-xs xq-text-secondary shrink-0">
                    {evalDiff}
                  </span>
                </div>
              )
            ) : null}

            {/* 主擎卡片 */}
            <div className="rounded-md border border-[var(--xq-accent-jade)]/35 bg-[var(--xq-bg-canvas)] p-2 space-y-1.5">
              <div
                title={
                  primaryLine
                    ? `深度 ${primaryLine.depth} · 评分 ${formatLineScore(primaryLine)}`
                    : '等待主引擎推演'
                }
                className="flex items-center justify-between gap-2 text-[0.8125rem]"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-jade)] text-[#F4EFE2] font-bold text-xs shrink-0">
                    主擎
                  </span>
                  <span className="font-semibold xq-text-primary truncate" title={engineFullName || engineLabel}>
                    {engineLabel}
                  </span>
                </div>
                {primaryLine && (
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-xs font-mono-tabular xq-text-muted">
                      d={primaryLine.depth}
                      {primaryLine.nps > 0 ? `·${primaryLine.nps}k` : ''}
                    </span>
                    <span
                      className={`min-w-[4.2rem] text-right font-mono-tabular font-bold ${scoreColorClass(
                        primaryLine.scoreCp,
                      )}`}
                    >
                      {formatLineScore(primaryLine)}
                    </span>
                  </div>
                )}
              </div>

              {lines.length > 0 ? (
                <div className="space-y-1.5">
                  {lines.map((line) => renderPvCard(line, 'primary', lines.length > 1))}
                </div>
              ) : (
                <div className="py-1.5 flex items-center gap-1.5 text-xs xq-text-muted">
                  <span
                    className={`w-1.5 h-1.5 rounded-full bg-[var(--xq-accent-jade)] shrink-0 ${
                      isAnalyzing ? 'animate-pulse' : 'opacity-60'
                    }`}
                    aria-hidden="true"
                  />
                  <span>
                    {isAnalyzing
                      ? '主引擎正在同步当前局面推演…'
                      : '主引擎已就绪 · 点击上方「开始分析」推演当前局面'}
                  </span>
                </div>
              )}
            </div>

            {/* 副擎卡片 */}
            <div className="rounded-md border border-[var(--xq-accent-azure)]/35 bg-[var(--xq-bg-canvas)] p-2 space-y-1.5">
              {!hasSecondaryEngine ? (
                <div className="space-y-2 py-0.5">
                  <div className="flex items-center justify-between gap-2 text-[0.8125rem]">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-azure)] text-[#F4EFE2] font-bold text-xs shrink-0">
                        副擎
                      </span>
                      <span className="font-semibold xq-text-primary truncate">
                        尚未挂载第二引擎
                      </span>
                    </div>
                  </div>
                  <p className="text-xs xq-text-secondary leading-relaxed">
                    可将象棋X 内置引擎挂为副擎，或导入 / 选择本机 UCI / UCCI 外部引擎，与主擎同盘对比推演。
                  </p>
                  <div className="flex items-center flex-wrap gap-2">
                    {onUseBuiltinSecondaryEngine && (
                      <button
                        type="button"
                        onClick={onUseBuiltinSecondaryEngine}
                        className="py-1.5 px-2.5 rounded-md xq-btn-primary text-xs flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <span>使用内置引擎</span>
                      </button>
                    )}
                    {onImportSecondaryEngineArchive && (
                      <button
                        type="button"
                        onClick={onImportSecondaryEngineArchive}
                        className="py-1.5 px-2.5 rounded-md xq-btn-secondary text-xs flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>导入压缩包</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onPickSecondaryEngine ?? onOpenEngineSettings}
                      className="py-1.5 px-2.5 rounded-md xq-btn-secondary text-xs flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>选择本地引擎</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div
                    title={
                      secondaryTop
                        ? `深度 ${secondaryTop.depth} · 评分 ${formatLineScore(secondaryTop)}`
                        : '等待副引擎推演'
                    }
                    className="flex items-center justify-between gap-2 text-[0.8125rem]"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-azure)] text-[#F4EFE2] font-bold text-xs shrink-0">
                        副擎
                      </span>
                      <span className="font-semibold xq-text-primary truncate">
                        {secondaryEngineName || '第二引擎'}
                      </span>
                    </div>
                    {secondaryTop && (
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-xs font-mono-tabular xq-text-muted">
                          d={secondaryTop.depth}
                          {secondaryTop.nps > 0 ? `·${secondaryTop.nps}k` : ''}
                        </span>
                        <span
                          className={`min-w-[4.2rem] text-right font-mono-tabular font-bold ${scoreColorClass(
                            secondaryTop.scoreCp,
                          )}`}
                        >
                          {formatLineScore(secondaryTop)}
                        </span>
                      </div>
                    )}
                  </div>

                  {secondaryError ? (
                    <div className="space-y-1.5 pt-0.5 text-xs">
                      <div className="flex items-start gap-1.5 text-[var(--xq-accent-crimson)]">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span className="leading-snug break-all">{secondaryError}</span>
                      </div>
                      <div className="flex items-center flex-wrap gap-1.5">
                        {onRetrySecondaryEngine && (
                          <button
                            type="button"
                            onClick={onRetrySecondaryEngine}
                            className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>重试启动</span>
                          </button>
                        )}
                        {onImportSecondaryEngineArchive && (
                          <button
                            type="button"
                            onClick={onImportSecondaryEngineArchive}
                            className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <Upload className="w-3 h-3" />
                            <span>导入压缩包</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={onPickSecondaryEngine ?? onOpenEngineSettings}
                          className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <FolderOpen className="w-3 h-3" />
                          <span>更换引擎</span>
                        </button>
                        {onOpenEngineHelp && (
                          <button
                            type="button"
                            onClick={onOpenEngineHelp}
                            className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <CircleHelp className="w-3 h-3" />
                            <span>排查指南</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ) : !secondaryStarted ? (
                    <div className="py-1 flex items-center justify-between gap-2 text-xs xq-text-muted">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`w-1.5 h-1.5 rounded-full bg-[var(--xq-accent-azure)] shrink-0 ${
                            secondaryStarting ? 'animate-pulse' : 'opacity-60'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="truncate">
                          {secondaryStarting ? '副引擎正在启动并握手…' : '副引擎尚未就绪'}
                        </span>
                      </div>
                      {!secondaryStarting && onRetrySecondaryEngine && (
                        <button
                          type="button"
                          onClick={onRetrySecondaryEngine}
                          className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <RefreshCw className="w-3 h-3" />
                          <span>启动副引擎</span>
                        </button>
                      )}
                    </div>
                  ) : secondaryLines.length > 0 ? (
                    <div className="space-y-1.5">
                      {secondaryLines.map((line) =>
                        renderPvCard(line, 'secondary', secondaryLines.length > 1),
                      )}
                    </div>
                  ) : (
                    <div className="py-1.5 flex items-center gap-1.5 text-xs xq-text-muted">
                      <span
                        className={`w-1.5 h-1.5 rounded-full bg-[var(--xq-accent-azure)] shrink-0 ${
                          isAnalyzing ? 'animate-pulse' : 'opacity-60'
                        }`}
                        aria-hidden="true"
                      />
                      <span>
                        {isAnalyzing
                          ? '副引擎正在同步当前局面推演…'
                          : '副引擎已就绪 · 点击上方「开始分析」推演当前局面'}
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
});
