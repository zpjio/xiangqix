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
  GitBranchPlus,
  GitCompare,
  Play,
  RefreshCw,
  Square,
  ArrowDown,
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
  const evalPillClass = (line: MultiPVLine) => {
    const isRedFavored =
      line.mate !== undefined
        ? line.mate >= 0
        : Number.isFinite(line.scoreCp) && line.scoreCp >= 0.005;
    const isBlackFavored =
      line.mate !== undefined
        ? line.mate < 0
        : Number.isFinite(line.scoreCp) && line.scoreCp <= -0.005;
    if (isRedFavored) {
      return 'bg-[var(--xq-accent-crimson)]/14 text-[var(--xq-accent-crimson)] border-[var(--xq-accent-crimson)]/28';
    }
    if (isBlackFavored) {
      return 'bg-[var(--xq-bg-elevated)] text-[var(--xq-text-primary)] xq-border-strong';
    }
    return 'bg-[var(--xq-bg-hover)] xq-text-muted xq-border';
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
  const isDeepObserveNow =
    linkObserveActive && (observeDeepOverride || isPermanentDeepObserve) && !backpressureActive;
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

  const renderPvRow = (
    line: MultiPVLine,
    variant: 'primary' | 'secondary',
    showRankBadge: boolean,
  ) => {
    const isSecondary = variant === 'secondary';
    const rankAccent = isSecondary
      ? 'text-[var(--xq-accent-azure)]'
      : 'text-[var(--xq-accent-jade)]';
    const firstMoveHover = isSecondary
      ? 'group-hover:text-[var(--xq-accent-azure)]'
      : 'group-hover:text-[var(--xq-accent-gold)]';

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
        className="w-full px-2.5 py-2 hover:bg-[var(--xq-bg-hover)]/75 transition-colors group"
      >
        {/* 第一行：序号 + 等宽评分胶囊 + 首步推荐（点击即试走） + 轻量化存入变着 */}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              onHoverMultiPVMove(null);
              onSelectMultiPVMove(line.firstMove.from, line.firstMove.to);
            }}
            title={`点击试走首步「${line.firstMove.notation}」`}
            className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
          >
            {showRankBadge && (
              <span
                className={`w-4 text-center text-[11px] font-mono-tabular shrink-0 ${
                  line.multipv === 1 ? `${rankAccent} font-bold` : 'xq-text-muted'
                }`}
              >
                {line.multipv}
              </span>
            )}
            <span
              className={`min-w-[4.25rem] px-1.5 py-0.5 rounded border text-center font-mono-tabular text-[11.5px] font-semibold leading-tight shrink-0 ${evalPillClass(
                line,
              )}`}
            >
              {formatLineScore(line)}
            </span>
            <span
              className={`font-semibold text-[0.9375rem] tracking-tight xq-text-primary shrink-0 transition-colors ${firstMoveHover}`}
            >
              {line.firstMove.notation}
            </span>
          </button>

          {onInsertMultiPVLine && line.pvMoves.length > 1 && (
            <button
              type="button"
              onClick={() => {
                onHoverMultiPVMove(null);
                onInsertMultiPVLine(line);
              }}
              title="将该条推荐变例完整写入当前节点变着树"
              className="px-1.5 py-0.5 rounded text-[11.5px] xq-text-muted opacity-75 group-hover:opacity-100 hover:text-[var(--xq-accent-gold)] hover:bg-[var(--xq-bg-active)] transition-colors inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <GitBranchPlus className="w-3 h-3" />
              <span>存变着</span>
            </button>
          )}
        </div>

        {/* 第二行：后续推演着法（清晰无衬线、去冗余箭头、每步可直接点击连续试走） */}
        {line.pvMoves.length > 1 && (
          <div
            className={`${
              showRankBadge ? 'pl-6' : 'pl-0.5'
            } pt-1 flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xs leading-relaxed`}
          >
            {line.pvMoves.slice(1).map((moveNotation, offsetIdx) => {
              const stepIdx = offsetIdx + 1;
              const stepIsRed =
                currentTurn === 'red' ? stepIdx % 2 === 0 : stepIdx % 2 === 1;
              return (
                <button
                  key={`${variant}-${line.multipv}-step-${stepIdx}`}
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
                  className={`px-1 py-0.2 rounded font-mono-tabular hover:bg-[var(--xq-bg-active)] hover:text-[var(--xq-text-primary)] transition-colors cursor-pointer whitespace-nowrap ${
                    stepIsRed
                      ? 'text-[var(--xq-accent-crimson)]/85'
                      : 'xq-text-secondary'
                  }`}
                >
                  {moveNotation}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const showIdleCtaCard =
    engineStatus === 'ready' &&
    !masked &&
    !primaryError &&
    !isAnalyzing &&
    !analysisBlockedReason &&
    !(compareMode && !hasSecondaryEngine) &&
    !liveAnalysisHidden;

  return (
    <section className="flex-1 flex flex-col min-h-0 overflow-hidden">
      {/* 引擎舱顶栏：紧凑克制（启动开关 + 简洁运行态 + 双擎开关 + 收起） */}
      <div className="px-3 py-1.5 border-b xq-border flex items-center justify-between gap-2 shrink-0">
        {engineStatus === 'ready' ? (
          <>
            <div className="flex items-center gap-2 min-w-0 flex-1">
              {!liveAnalysisHidden && !showIdleCtaCard && (
                <button
                  type="button"
                  onClick={onToggleAnalysis}
                  disabled={analysisDisabled && !isAnalyzing}
                  title={
                    analysisBlockedReason
                      ? analysisBlockedReason
                      : isAnalyzing
                        ? '停止当前局面实时分析（快捷键 A）'
                        : '开始当前局面实时分析（快捷键 A）'
                  }
                  className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                    isAnalyzing
                      ? 'border border-[var(--xq-accent-jade)]/35 bg-[var(--xq-accent-jade)]/12 text-[var(--xq-accent-jade)] hover:bg-[var(--xq-accent-jade)]/20'
                      : 'xq-btn-primary shadow-2xs'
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
                <span className="text-xs xq-text-secondary font-medium whitespace-nowrap">
                  实战对弈中
                </span>
              )}

              {isAnalyzing && !liveAnalysisHidden ? (
                <span
                  title={`${budgetTitle} · ${statusTooltip}`}
                  className="flex items-center gap-1.5 min-w-0 text-xs"
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full bg-[var(--xq-accent-jade)] shrink-0 ${
                      isSearchingNow ? 'animate-pulse' : ''
                    }`}
                    aria-hidden="true"
                  />
                  <span className="text-[var(--xq-accent-jade)] shrink-0">
                    {isSearchingNow ? '推演中' : '已完成'}
                  </span>
                  {linkObserveActive ? (
                    backpressureActive ? (
                      <span className="text-[var(--xq-accent-gold)] shrink-0">降速</span>
                    ) : isDeepObserveNow ? (
                      <span className="text-[var(--xq-accent-gold)] shrink-0">深拆</span>
                    ) : (
                      <span className="xq-text-muted shrink-0">预算</span>
                    )
                  ) : scrubGlance ? (
                    <span className="xq-text-muted shrink-0">速览</span>
                  ) : depthCeiling != null ? (
                    <span className="xq-text-muted font-mono-tabular shrink-0">
                      封顶{depthCeiling}
                    </span>
                  ) : null}
                </span>
              ) : !compareMode || showIdleCtaCard ? (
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
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[var(--xq-accent-jade)] shrink-0" />
                  )}
                  <span className="truncate font-medium xq-text-secondary">
                    {primaryError
                      ? `${engineLabel}（启动失败）`
                      : compareMode
                        ? `${engineLabel} · 双擎`
                        : engineLabel}
                  </span>
                </span>
              ) : null}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {linkObserveActive &&
                isAnalyzing &&
                !isPermanentDeepObserve &&
                onToggleObserveDeep && (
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
                  compareMode ? 'xq-btn-option-active' : 'xq-btn-ghost xq-text-secondary hover:text-[var(--xq-text-primary)]'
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

      {/* 主体：未安装 / 安装中 / 遮罩 / 暂停待命 / 单擎 / 双擎 */}
      <div className="flex-1 min-h-0 overflow-y-auto xq-scrollbar">
        {engineStatus === 'missing' ? (
          <div className="p-3.5 space-y-2.5 bg-[var(--xq-bg-canvas)]/50">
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
                title="支持 .7z / .zip 压缩包或本地可执行文件"
                className="py-1.5 px-3 rounded-md xq-btn-secondary text-xs flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <ArrowDown className="w-3.5 h-3.5 opacity-85" />
                <span>导入本地引擎</span>
              </button>

              <button
                type="button"
                onClick={onOpenEngineSettings}
                className="py-1.5 px-3 rounded-md xq-btn-secondary text-xs flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <FolderOpen className="w-3.5 h-3.5 opacity-80" />
                <span>引擎设置</span>
              </button>
            </div>
          </div>
        ) : engineStatus === 'installing' ? (
          <div className="p-4 space-y-2.5 bg-[var(--xq-bg-canvas)]/50">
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
          <div className="py-2.5 px-3.5 flex items-center justify-between gap-2 text-xs bg-[var(--xq-bg-canvas)]/60">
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
          <div className="p-3.5 space-y-2 bg-[var(--xq-bg-canvas)]/50">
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
          analysisBlockedReason ? (
            <div className="py-2.5 px-3.5 flex items-center justify-between gap-2 text-xs xq-text-muted bg-[var(--xq-bg-canvas)]/35">
              <span className="truncate" title={analysisBlockedReason}>{analysisBlockedReason}</span>
              <span className="text-[11px] font-mono-tabular shrink-0 opacity-75">已暂停</span>
            </div>
          ) : (
            <div className="p-3 bg-[var(--xq-bg-canvas)]/45">
              <div className="rounded-lg border xq-border bg-[var(--xq-bg-surface)]/80 px-3 py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5 text-xs font-medium xq-text-primary">
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--xq-accent-jade)] shrink-0" aria-hidden="true" />
                    <span className="truncate">实时分析待命</span>
                  </div>
                  <p className="text-[11px] xq-text-muted leading-snug">
                    推演最佳着与多路变着 · 按 <kbd className="px-1 py-0.5 rounded border xq-border font-mono-tabular text-[10px]">A</kbd> 启停
                  </p>
                </div>
                {!liveAnalysisHidden && (
                  <button
                    type="button"
                    onClick={onToggleAnalysis}
                    disabled={analysisDisabled}
                    className="px-2.5 py-1.5 rounded-md text-xs font-medium xq-btn-primary inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer shadow-2xs disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Play className="w-3 h-3 fill-current" />
                    <span>开始分析</span>
                  </button>
                )}
              </div>
            </div>
          )
        ) : !compareMode && !primaryLine ? (
          <div role="status" aria-live="polite" className="p-2.5 space-y-1.5">
            <div className="px-2.5 py-1.5 rounded-md bg-[var(--xq-bg-canvas)]/60 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--xq-accent-jade)] animate-pulse shrink-0" />
                <span className="font-medium xq-text-primary shrink-0">{engineLabel}</span>
                <span className="xq-text-muted truncate">正在推演首层主变…</span>
              </div>
            </div>

            {showLoadingSkeleton && (
              <div className="divide-y divide-[var(--xq-border-subtle)]" aria-hidden="true">
                {[0, 1, 2].map((idx) => (
                  <div key={idx} className="px-2.5 py-2 space-y-1.5 animate-pulse">
                    <div className="flex items-center gap-2">
                      <span className="h-4 w-16 rounded bg-[var(--xq-bg-elevated)]" />
                      <span className="h-4 w-14 rounded bg-[var(--xq-bg-elevated)]" />
                    </div>
                    <div className="h-3 w-4/5 rounded bg-[var(--xq-bg-elevated)]/70" />
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : !compareMode && primaryLine ? (
          /* ==================== 单引擎标准模式（无套娃扁平列表） ==================== */
          <div>
            <div
              title={`深度 ${primaryLine.depth}${primaryLine.nps > 0 ? ` · ${primaryLine.nps}k/s` : ''}${primaryLine.hashfull > 0 ? ` · hf=${primaryLine.hashfull}` : ''} · 评分 ${formatLineScore(primaryLine)}`}
              className="px-3 py-1.5 bg-[var(--xq-bg-canvas)]/55 border-b xq-border flex items-center justify-between gap-2 text-xs"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className="w-1.5 h-1.5 rounded-full bg-[var(--xq-accent-jade)] shrink-0"
                  aria-hidden="true"
                />
                <span
                  className="font-medium xq-text-secondary shrink-0"
                  title={engineFullName || engineLabel}
                >
                  {engineLabel}
                </span>
                {primaryLine.summaryText && (
                  <span className="xq-text-muted truncate">· {primaryLine.summaryText}</span>
                )}
              </div>
              <span className="text-[11px] font-mono-tabular xq-text-muted shrink-0">
                d={primaryLine.depth}
                {primaryLine.nps > 0 ? ` · ${primaryLine.nps}k/s` : ''}
              </span>
            </div>

            <div className="divide-y divide-[var(--xq-border-subtle)]">
              {lines.map((line) => renderPvRow(line, 'primary', true))}
            </div>
          </div>
        ) : (
          /* ==================== 双擎对比并行模式（左侧语义色条 + 扁平分层） ==================== */
          <div className="p-2 space-y-2">
            {hasSecondaryEngine && primaryLine && secondaryTop ? (
              isConsensus ? (
                <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-jade)]/35 bg-[var(--xq-accent-jade)]/8 flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <CheckCircle2 className="w-3.5 h-3.5 text-[var(--xq-accent-jade)] shrink-0" />
                    <span className="font-medium text-[var(--xq-accent-jade)] shrink-0">
                      双擎共识
                    </span>
                    <span className="xq-text-primary truncate">
                      一致首推{' '}
                      <strong className="font-semibold text-[var(--xq-accent-gold)]">
                        {primaryLine.firstMove.notation}
                      </strong>
                    </span>
                  </div>
                  <span className="font-mono-tabular text-[11px] xq-text-muted shrink-0">
                    分差 {evalDiff}
                  </span>
                </div>
              ) : (
                <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-gold)]/35 bg-[var(--xq-accent-gold)]/10 flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Zap className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                    <span className="font-medium text-[var(--xq-accent-gold)] shrink-0">
                      双擎分歧
                    </span>
                    <span className="xq-text-primary truncate">
                      主推{' '}
                      <strong className="font-semibold text-[var(--xq-accent-jade)]">
                        {primaryLine.firstMove.notation}
                      </strong>{' '}
                      · 副推{' '}
                      <strong className="font-semibold text-[var(--xq-accent-azure)]">
                        {secondaryTop.firstMove.notation}
                      </strong>
                    </span>
                  </div>
                  <span className="font-mono-tabular text-[11px] xq-text-muted shrink-0">
                    {evalDiff}
                  </span>
                </div>
              )
            ) : null}

            {/* 主擎区块：左侧 2px 翠绿语义条，去掉外框套娃与重复评分 */}
            <div className="rounded-md border xq-border border-l-2 border-l-[var(--xq-accent-jade)] bg-[var(--xq-bg-canvas)]/45 overflow-hidden">
              <div
                title={
                  primaryLine
                    ? `深度 ${primaryLine.depth} · 评分 ${formatLineScore(primaryLine)}`
                    : '等待主引擎推演'
                }
                className="px-2.5 py-1.5 border-b xq-border bg-[var(--xq-bg-canvas)]/40 flex items-center justify-between gap-2 text-xs"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] font-semibold text-[11px] leading-none shrink-0">
                    主擎
                  </span>
                  <span
                    className="font-medium xq-text-primary truncate"
                    title={engineFullName || engineLabel}
                  >
                    {engineLabel}
                  </span>
                </div>
                {primaryLine && (
                  <span className="text-[11px] font-mono-tabular xq-text-muted shrink-0">
                    d={primaryLine.depth}
                    {primaryLine.nps > 0 ? ` · ${primaryLine.nps}k` : ''}
                  </span>
                )}
              </div>

              {lines.length > 0 ? (
                <div className="divide-y divide-[var(--xq-border-subtle)]">
                  {lines.map((line) => renderPvRow(line, 'primary', lines.length > 1))}
                </div>
              ) : (
                <div className="px-2.5 py-2 flex items-center gap-1.5 text-xs xq-text-muted">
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

            {/* 副擎区块：左侧 2px 天蓝语义条 */}
            <div className="rounded-md border xq-border border-l-2 border-l-[var(--xq-accent-azure)] bg-[var(--xq-bg-canvas)]/45 overflow-hidden">
              {!hasSecondaryEngine ? (
                <div className="p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-azure)]/15 text-[var(--xq-accent-azure)] font-semibold text-[11px] leading-none shrink-0">
                        副擎
                      </span>
                      <span className="font-medium xq-text-primary truncate">
                        尚未挂载第二引擎
                      </span>
                    </div>
                  </div>
                  <p className="text-xs xq-text-muted leading-relaxed">
                    可挂载内置引擎或本地 UCI / UCCI 外部引擎，与主擎同盘对比推演。
                  </p>
                  <div className="flex items-center flex-wrap gap-1.5">
                    {onUseBuiltinSecondaryEngine && (
                      <button
                        type="button"
                        onClick={onUseBuiltinSecondaryEngine}
                        className="py-1 px-2.5 rounded-md xq-btn-primary text-xs flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <span>使用内置引擎</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onImportSecondaryEngineArchive ?? onPickSecondaryEngine ?? onOpenEngineSettings}
                      title="支持 .7z / .zip 压缩包或本地可执行文件"
                      className="py-1 px-2.5 rounded-md xq-btn-secondary text-xs flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <ArrowDown className="w-3 h-3" />
                      <span>导入本地引擎</span>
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
                    className="px-2.5 py-1.5 border-b xq-border bg-[var(--xq-bg-canvas)]/40 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-azure)]/15 text-[var(--xq-accent-azure)] font-semibold text-[11px] leading-none shrink-0">
                        副擎
                      </span>
                      <span
                        className="font-medium xq-text-primary truncate"
                        title={secondaryEngineName || '第二引擎'}
                      >
                        {secondaryEngineName || '第二引擎'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {secondaryTop && (
                        <span className="text-[11px] font-mono-tabular xq-text-muted">
                          d={secondaryTop.depth}
                          {secondaryTop.nps > 0 ? ` · ${secondaryTop.nps}k` : ''}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={onImportSecondaryEngineArchive ?? onPickSecondaryEngine ?? onOpenEngineSettings}
                        title="更换第二引擎（支持 .7z / .zip 压缩包或可执行文件）"
                        className="px-1.5 py-0.5 rounded text-[11px] xq-text-muted hover:text-[var(--xq-text-primary)] hover:bg-[var(--xq-bg-hover)] cursor-pointer transition-colors"
                      >
                        更换
                      </button>
                    </div>
                  </div>

                  {secondaryError ? (
                    <div className="p-2.5 space-y-1.5 text-xs">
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
                        <button
                          type="button"
                          onClick={onImportSecondaryEngineArchive ?? onPickSecondaryEngine ?? onOpenEngineSettings}
                          title="支持 .7z / .zip 压缩包或本地可执行文件"
                          className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <ArrowDown className="w-3 h-3" />
                          <span>更换本地引擎</span>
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
                    <div className="px-2.5 py-2 flex items-center justify-between gap-2 text-xs xq-text-muted">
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
                    <div className="divide-y divide-[var(--xq-border-subtle)]">
                      {secondaryLines.map((line) =>
                        renderPvRow(line, 'secondary', secondaryLines.length > 1),
                      )}
                    </div>
                  ) : (
                    <div className="px-2.5 py-2 flex items-center gap-1.5 text-xs xq-text-muted">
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
