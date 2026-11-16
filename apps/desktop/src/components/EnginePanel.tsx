import React from 'react';
import { AlertTriangle, CheckCircle2, Clock, Download, FolderOpen, GitCompare, Infinity as InfinityIcon, Layers, Play, Radar, Square, Zap } from 'lucide-react';
import { EngineInstallStatus, EngineSearchMode, MultiPVArrow, MultiPVLine, Position, WorkspaceMode } from '../types/xiangqi';

interface EnginePanelProps {
  engineStatus: EngineInstallStatus;
  installProgress: number;
  installProgressMessage?: string;
  engineLabel?: string;
  /** 引擎完整名（id name / 文件名），tooltip 用；缺省回退 engineLabel。 */
  engineFullName?: string;
  isAnalyzing: boolean;
  threatRadarEnabled: boolean;
  searchMode: EngineSearchMode;
  targetDepth: 18 | 24 | 30;
  moveTimeMs: 3000 | 5000;
  streamTelemetry: {
    depth: number;
    selDepth: number;
    nodes: number;
    nps: number;
    elapsedMs: number;
  };
  lines: MultiPVLine[];
  compareMode?: boolean;
  compareDisabledReason?: string | null;
  secondaryLines?: MultiPVLine[];
  secondaryEngineName?: string;
  onToggleCompare?: () => void;
  /** Hide or mute live-analysis CTA in play/challenge (engine used by bot / hints). */
  workspace?: WorkspaceMode;
  analysisBlockedReason?: string | null;
  onInstallEngine: () => void;
  onOpenEngineSettings: () => void;
  onToggleAnalysis: () => void;
  onToggleThreatRadar: () => void;
  onChangeSearchMode: (mode: EngineSearchMode) => void;
  onChangeMoveTimeMs: (ms: 3000 | 5000) => void;
  onSelectMultiPVMove: (from: Position, to: Position) => void;
  onHoverMultiPVMove: (arrow: MultiPVArrow | null) => void;
}

export const EnginePanel: React.FC<EnginePanelProps> = React.memo(({
  engineStatus,
  installProgress,
  installProgressMessage,
  engineLabel = '本地引擎',
  engineFullName = '',
  isAnalyzing,
  threatRadarEnabled,
  searchMode,
  targetDepth,
  moveTimeMs,
  streamTelemetry,
  lines,
  compareMode = false,
  compareDisabledReason = null,
  secondaryLines = [],
  secondaryEngineName = '',
  onToggleCompare,
  workspace = 'study',
  analysisBlockedReason = null,
  onInstallEngine,
  onOpenEngineSettings,
  onToggleAnalysis,
  onToggleThreatRadar,
  onChangeSearchMode,
  onChangeMoveTimeMs,
  onSelectMultiPVMove,
  onHoverMultiPVMove,
}) => {
  const primaryLine = lines[0];
  const liveAnalysisHidden = workspace === 'play' || workspace === 'challenge';
  const analysisDisabled = engineStatus !== 'ready' || !!analysisBlockedReason;

  const formatScore = (cp: number) => (cp >= 0 ? `+${cp.toFixed(2)}` : cp.toFixed(2));
  const formatNodeCount = (nodes: number) => {
    if (nodes >= 1_000_000) return `${(nodes / 1_000_000).toFixed(2)}M`;
    if (nodes >= 1_000) return `${Math.round(nodes / 1_000)}k`;
    return `${nodes}`;
  };
  const depthReached =
    searchMode === 'depth' && streamTelemetry.depth >= targetDepth;
  const timeReached =
    searchMode === 'movetime' && streamTelemetry.elapsedMs >= moveTimeMs;
  const isSearchingNow = isAnalyzing && !depthReached && !timeReached;
  const secondaryTop = secondaryLines[0];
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
      ? Math.abs(primaryLine.scoreCp - secondaryTop.scoreCp).toFixed(2)
      : '0.00';

  return (
    <section className="flex flex-col border-b xq-border shrink-0">
      {/* 引擎舱顶栏：根据引擎安装状态展示对应控制项 */}
      <div className="px-4 py-2.5 border-b xq-border flex items-center justify-between gap-2">
        {engineStatus === 'ready' ? (
          <>
            <div className="flex items-center gap-2 min-w-0">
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
                  className={`px-3 py-1 rounded-md text-[13px] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    isAnalyzing ? 'xq-btn-engine-on shadow-2xs' : 'xq-btn-secondary'
                  }`}
                >
                  {isAnalyzing ? (
                    <>
                      <Square className="w-3 h-3 fill-current" />
                      <span>停止分析</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3 h-3 fill-current" />
                      <span>开始分析</span>
                    </>
                  )}
                </button>
              )}

              {liveAnalysisHidden && (
                <span className="text-[13px] xq-text-secondary font-medium whitespace-nowrap">
                  {workspace === 'play' ? '人机对弈中' : '残局挑战中'}
                </span>
              )}

              <button
                type="button"
                onClick={onToggleThreatRadar}
                disabled={engineStatus !== 'ready'}
                title="开启后在棋盘用红色虚线标出对方下一步最具威胁的攻着"
                className={`px-3 py-1 rounded-md text-[13px] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  threatRadarEnabled ? 'xq-btn-danger font-semibold' : 'xq-btn-secondary'
                }`}
              >
                <Radar className="w-3.5 h-3.5" />
                <span>威胁雷达</span>
              </button>
              <button
                type="button"
                onClick={onToggleCompare}
                disabled={!!compareDisabledReason && !compareMode}
                title={compareDisabledReason || `对照 ${secondaryEngineName || '第二引擎'}`}
                className={`px-3 py-1 rounded-md text-[13px] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  compareMode ? 'xq-btn-option-active' : 'xq-btn-secondary'
                }`}
              >
                <GitCompare className="w-3.5 h-3.5" />
                <span>双擎对比</span>
              </button>
            </div>

            {isAnalyzing && primaryLine ? (
              <span className="text-xs font-mono-tabular xq-text-muted shrink-0">
                d={primaryLine.depth}
                {primaryLine.nps > 0 ? ` · ${primaryLine.nps}k` : ''}
                {primaryLine.hashfull > 0 ? ` · hf=${primaryLine.hashfull}` : ''}
              </span>
            ) : (
              <span
                className="text-xs xq-text-muted flex items-center gap-1 min-w-0 max-w-[12rem]"
                title={`${engineFullName || engineLabel} 已就绪`}
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                <span className="truncate">{engineLabel}</span>
                <span className="shrink-0">已就绪</span>
              </span>
            )}
          </>
        ) : (
          <>
            <div className="flex items-center gap-2 text-[13px] font-semibold">
              <AlertTriangle className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
              <span>引擎分析舱</span>
            </div>
            <span className="px-2 py-0.5 rounded text-xs border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/12 text-[var(--xq-accent-gold)] font-medium">
              {engineStatus === 'installing' ? '正在安装组件…' : '未检测到本地引擎'}
            </span>
          </>
        )}
      </div>

      {/* 流式分析模式条：限深 / 限时 / 无限 + 实时流式深度与算力节点计数 */}
      {engineStatus === 'ready' && (
        <div className="px-3.5 py-1.5 border-b xq-border bg-[var(--xq-bg-canvas)]/55 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onChangeSearchMode('depth')}
              title="限深分析：到达目标深度后自动停止"
              className={`px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer whitespace-nowrap font-mono-tabular ${
                searchMode === 'depth' ? 'xq-btn-option-active font-semibold' : 'xq-btn-option'
              }`}
            >
              <Layers className="w-3 h-3" />
              <span>限深 {targetDepth}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (searchMode === 'movetime') {
                  onChangeMoveTimeMs(moveTimeMs === 3000 ? 5000 : 3000);
                } else {
                  onChangeSearchMode('movetime');
                }
              }}
              title="点击切换限时分析（再点一次切换 3 秒 / 5 秒）"
              className={`px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer whitespace-nowrap font-mono-tabular ${
                searchMode === 'movetime' ? 'xq-btn-option-active font-semibold' : 'xq-btn-option'
              }`}
            >
              <Clock className="w-3 h-3" />
              <span>限时 {moveTimeMs / 1000}s</span>
            </button>

            <button
              type="button"
              onClick={() => onChangeSearchMode('infinite')}
              title="无限分析：持续下潜，直到手动停止"
              className={`px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                searchMode === 'infinite' ? 'xq-btn-option-active font-semibold' : 'xq-btn-option'
              }`}
            >
              <InfinityIcon className="w-3 h-3" />
              <span>无限</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 font-mono-tabular xq-text-muted shrink-0">
            {isSearchingNow && (
              <span
                className="w-1.5 h-1.5 rounded-full bg-[var(--xq-accent-jade)] animate-pulse"
                aria-hidden="true"
              />
            )}
            <span>
              {!isAnalyzing
                ? '已暂停'
                : isSearchingNow
                ? `d=${streamTelemetry.depth}/${streamTelemetry.selDepth || streamTelemetry.depth} · ${formatNodeCount(streamTelemetry.nodes)}节点 · ${(streamTelemetry.elapsedMs / 1000).toFixed(1)}s`
                : `d=${streamTelemetry.depth} · 完成 (${(streamTelemetry.elapsedMs / 1000).toFixed(1)}s)`}
            </span>
          </div>
        </div>
      )}

      {/* 双擎对称配对栏：与 xiangqix-ui 对齐，主翠绿 / 副天青徽标 + 名称截断 */}
      {compareMode && (
        <div className="px-3.5 py-1.5 border-b xq-border bg-[var(--xq-bg-canvas)]/70 flex items-center gap-1.5 text-[13px]">
          <span className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-jade)] text-[#F4EFE2] font-bold text-xs shrink-0">
            主
          </span>
          <span
            className="flex-1 min-w-0 truncate font-medium xq-text-primary"
            title={engineFullName || engineLabel}
          >
            {engineLabel}
          </span>
          <span className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-azure)] text-[#F4EFE2] font-bold text-xs shrink-0">
            副
          </span>
          <span
            className="flex-1 min-w-0 truncate text-right font-medium xq-text-primary"
            title={secondaryEngineName || '未指定'}
          >
            {secondaryEngineName || '未指定'}
          </span>
        </div>
      )}

      {/* 主体：根据未安装 / 安装中 / 已就绪三种状态呈现 */}
      {engineStatus === 'missing' ? (
        <div className="p-3.5 space-y-2.5 bg-[var(--xq-bg-canvas)]/60">
          <div className="space-y-1">
            <div className="text-[13px] font-semibold xq-text-primary">
              首次使用或未检测到本地 Pikafish (皮卡鱼) 引擎
            </div>
            <p className="text-xs xq-text-secondary leading-relaxed">
              局面评估与候选主变需依赖 UCI 象棋引擎（包含{' '}
              <code className="px-1 py-0.5 rounded bg-[var(--xq-bg-elevated)] border xq-border font-mono-tabular text-[11px]">
                pikafish
              </code>{' '}
              主程序与{' '}
              <code className="px-1 py-0.5 rounded bg-[var(--xq-bg-elevated)] border xq-border font-mono-tabular text-[11px]">
                pikafish.nnue
              </code>{' '}
              权重文件）。
            </p>
          </div>

          <div className="flex items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={onInstallEngine}
              className="flex-1 py-1.5 px-3 rounded-md xq-btn-primary text-xs flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs"
            >
              <Download className="w-3.5 h-3.5" />
              <span>一键下载并安装引擎</span>
            </button>

            <button
              type="button"
              onClick={onOpenEngineSettings}
              className="py-1.5 px-3 rounded-md xq-btn-secondary text-xs flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <FolderOpen className="w-3.5 h-3.5 opacity-80" />
              <span>手动指定 / 说明</span>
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
      ) : liveAnalysisHidden ? (
        <div className="py-3 px-4 text-[13px] xq-text-muted">
          {workspace === 'play'
            ? '人机占用引擎应手；实时「开始分析」已隐藏。终局可用「分析本局」进入棋谱分析。'
            : '残局挑战中请用「支招」查看正着；实时分析已隐藏以免抢占引擎。'}
        </div>
      ) : !isAnalyzing || lines.length === 0 ? (
        <div className="py-4 px-4 flex items-center justify-between gap-3 text-[13px] xq-text-muted">
          <span>
            {analysisBlockedReason
              ? analysisBlockedReason
              : '引擎已就绪（当前待命），点击开始当前局面实时分析'}
          </span>
          <button
            type="button"
            onClick={onToggleAnalysis}
            disabled={analysisDisabled}
            title={analysisBlockedReason ?? '开始分析'}
            className="px-3 py-1 rounded-md xq-btn-primary text-xs cursor-pointer shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            开始分析
          </button>
        </div>
      ) : compareMode ? (
        /* ==================== 双擎对比并行模式（对齐 xiangqix-ui） ==================== */
        <div className="p-2.5 space-y-2">
          {/* 1. 顶部双擎共识/分歧诊断横幅 */}
          {secondaryTop ? (
            isConsensus ? (
              <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-jade)]/40 bg-[var(--xq-accent-jade)]/10 flex items-center justify-between gap-2 text-[13px]">
                <div className="flex items-center gap-1.5 min-w-0">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[var(--xq-accent-jade)] shrink-0" />
                  <span className="font-semibold text-[var(--xq-accent-jade)] shrink-0">双擎共识：</span>
                  <span className="xq-text-primary truncate">
                    一致首推{' '}
                    <strong className="font-serif-sc text-[var(--xq-accent-gold)]">
                      {primaryLine.firstMove.notation}
                    </strong>
                  </span>
                </div>
                <span className="font-mono-tabular text-xs xq-text-secondary shrink-0">
                  分差 Δ{evalDiff}
                </span>
              </div>
            ) : (
              <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/12 flex items-center justify-between gap-2 text-[13px]">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Zap className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                  <span className="font-semibold text-[var(--xq-accent-gold)] shrink-0">
                    双擎分歧：
                  </span>
                  <span className="xq-text-primary truncate">
                    主推{' '}
                    <strong className="font-serif-sc text-[var(--xq-accent-jade)]">
                      {primaryLine.firstMove.notation}
                    </strong>{' '}
                    · 副推{' '}
                    <strong className="font-serif-sc text-[var(--xq-accent-azure)]">
                      {secondaryTop.firstMove.notation}
                    </strong>
                  </span>
                </div>
                <span className="font-mono-tabular text-xs xq-text-secondary shrink-0">
                  Δ{evalDiff}
                </span>
              </div>
            )
          ) : (
            <div className="px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] text-[13px] xq-text-secondary flex items-center justify-between gap-2">
              <span className="truncate">已开启双擎对比：请在设置中指定已就绪的副引擎参与并行推演</span>
              <span className="font-mono-tabular text-xs xq-text-muted shrink-0">1/2 运行中</span>
            </div>
          )}

          {/* 2. 主引擎紧凑卡片 */}
          <div className="rounded-md border border-[var(--xq-accent-jade)]/35 bg-[var(--xq-bg-canvas)] p-2 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-jade)] text-[#F4EFE2] font-bold text-xs shrink-0">
                  主擎
                </span>
                <span className="font-semibold xq-text-primary truncate" title={engineFullName || engineLabel}>
                  {engineLabel}
                </span>
              </div>
              <div className="flex items-center gap-2 font-mono-tabular shrink-0">
                <span className="text-xs xq-text-muted">
                  d={primaryLine.depth}
                  {primaryLine.nps > 0 ? `·${primaryLine.nps}k` : ''}
                </span>
                <span className="font-bold text-[var(--xq-accent-jade)]">
                  {formatScore(primaryLine.scoreCp)}
                </span>
              </div>
            </div>
            <div className="space-y-1">
              {lines.slice(0, 2).map((line) => (
                <button
                  key={`pri-pv-${line.multipv}`}
                  type="button"
                  onMouseEnter={() =>
                    onHoverMultiPVMove({
                      rank: line.multipv,
                      from: line.firstMove.from,
                      to: line.firstMove.to,
                      scoreText: `[主] ${line.firstMove.notation}`,
                      notation: line.firstMove.notation,
                      isGhostPreview: true,
                    })
                  }
                  onMouseLeave={() => onHoverMultiPVMove(null)}
                  onClick={() => {
                    onHoverMultiPVMove(null);
                    onSelectMultiPVMove(line.firstMove.from, line.firstMove.to);
                  }}
                  className="w-full px-2 py-1 rounded border xq-border hover:border-[var(--xq-accent-jade)] hover:bg-[var(--xq-bg-hover)] text-left flex items-center justify-between gap-2 cursor-pointer transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-xs font-mono-tabular xq-text-muted min-w-[2.9rem] shrink-0">
                      {formatScore(line.scoreCp)}
                    </span>
                    <span className="font-serif-sc font-bold text-sm text-[var(--xq-accent-jade)] shrink-0">
                      {line.firstMove.notation}
                    </span>
                    <span className="text-xs font-serif-sc xq-text-secondary truncate">
                      {line.pvMoves.slice(1).join(' · ')}
                    </span>
                  </div>
                  <span className="text-xs xq-text-muted shrink-0">试走</span>
                </button>
              ))}
            </div>
          </div>

          {/* 3. 副引擎紧凑卡片 */}
          <div className="rounded-md border border-[var(--xq-accent-azure)]/35 bg-[var(--xq-bg-canvas)] p-2 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-azure)] text-[#F4EFE2] font-bold text-xs shrink-0">
                  副擎
                </span>
                <span className="font-semibold xq-text-primary truncate" title={secondaryEngineName || '未指定'}>
                  {secondaryEngineName || '未指定'}
                </span>
              </div>
              {secondaryTop && (
                <div className="flex items-center gap-2 font-mono-tabular shrink-0">
                  <span className="text-xs xq-text-muted">
                    d={secondaryTop.depth}
                    {secondaryTop.nps > 0 ? `·${secondaryTop.nps}k` : ''}
                  </span>
                  <span className="font-bold text-[var(--xq-accent-azure)]">
                    {formatScore(secondaryTop.scoreCp)}
                  </span>
                </div>
              )}
            </div>
            {secondaryTop ? (
              <div className="space-y-1">
                {secondaryLines.slice(0, 2).map((line) => (
                  <button
                    key={`sec-pv-${line.multipv}`}
                    type="button"
                    onMouseEnter={() =>
                      onHoverMultiPVMove({
                        rank: line.multipv,
                        from: line.firstMove.from,
                        to: line.firstMove.to,
                        scoreText: `[副] ${line.firstMove.notation}`,
                        notation: line.firstMove.notation,
                        isGhostPreview: true,
                      })
                    }
                    onMouseLeave={() => onHoverMultiPVMove(null)}
                    onClick={() => {
                      onHoverMultiPVMove(null);
                      onSelectMultiPVMove(line.firstMove.from, line.firstMove.to);
                    }}
                    className="w-full px-2 py-1 rounded border xq-border hover:border-[var(--xq-accent-azure)] hover:bg-[var(--xq-bg-hover)] text-left flex items-center justify-between gap-2 cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-mono-tabular xq-text-muted min-w-[2.9rem] shrink-0">
                        {formatScore(line.scoreCp)}
                      </span>
                      <span className="font-serif-sc font-bold text-sm text-[var(--xq-accent-azure)] shrink-0">
                        {line.firstMove.notation}
                      </span>
                      <span className="text-xs font-serif-sc xq-text-secondary truncate">
                        {line.pvMoves.slice(1).join(' · ')}
                      </span>
                    </div>
                    <span className="text-xs xq-text-muted shrink-0">试走</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="px-2 py-1 text-xs xq-text-muted">等待副引擎就绪…</div>
            )}
          </div>
        </div>
      ) : (
        <div className="p-3 space-y-2">
          {/* 顶部一行局势定性语 */}
          <div className="px-3 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between gap-2 text-[13px]">
            <span className="font-medium xq-text-primary truncate">{primaryLine.summaryText}</span>
            <span className="font-mono-tabular font-bold text-[#10B981] shrink-0">
              {primaryLine.scoreCp >= 0
                ? `+${primaryLine.scoreCp.toFixed(2)}`
                : primaryLine.scoreCp.toFixed(2)}
            </span>
          </div>

          {/* 候选变例列表 */}
          <div className="space-y-1">
            {lines.map((line) => (
              <button
                key={`multipv-${line.multipv}`}
                type="button"
                onMouseEnter={() =>
                  onHoverMultiPVMove({
                    rank: line.multipv,
                    from: line.firstMove.from,
                    to: line.firstMove.to,
                    scoreText: `预览 ${line.firstMove.notation}`,
                    notation: line.firstMove.notation,
                    isGhostPreview: true,
                  })
                }
                onMouseLeave={() => onHoverMultiPVMove(null)}
                onClick={() => {
                  onHoverMultiPVMove(null);
                  onSelectMultiPVMove(line.firstMove.from, line.firstMove.to);
                }}
                className="w-full px-3 py-1.5 rounded-md border xq-border hover:border-[var(--xq-accent-gold)] hover:bg-[var(--xq-bg-hover)] text-left transition-colors cursor-pointer flex items-center justify-between gap-3 group"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`w-4.5 h-4.5 rounded text-xs font-mono-tabular font-bold flex items-center justify-center shrink-0 ${
                      line.multipv === 1
                        ? 'bg-[#059669] text-white'
                        : 'bg-[var(--xq-bg-canvas)] xq-text-secondary border xq-border'
                    }`}
                  >
                    {line.multipv}
                  </span>
                  <span className="font-mono-tabular text-xs font-semibold w-12 shrink-0">
                    {line.scoreCp >= 0
                      ? `+${line.scoreCp.toFixed(2)}`
                      : line.scoreCp.toFixed(2)}
                  </span>
                  <span className="font-serif-sc font-bold text-sm text-[var(--xq-accent-gold)] shrink-0">
                    {line.firstMove.notation}
                  </span>
                  <span className="text-xs font-serif-sc xq-text-secondary truncate">
                    {line.pvMoves.slice(1).join(' · ')}
                  </span>
                </div>

                <span className="text-xs xq-text-muted opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap shrink-0">
                  试走
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
});
