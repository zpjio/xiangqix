import React from 'react';
import { AlertTriangle, CheckCircle2, Download, FolderOpen, Play, Radar, Square } from 'lucide-react';
import { EngineInstallStatus, MultiPVArrow, MultiPVLine, Position, WorkspaceMode } from '../types/xiangqi';

interface EnginePanelProps {
  engineStatus: EngineInstallStatus;
  installProgress: number;
  installProgressMessage?: string;
  engineLabel?: string;
  isAnalyzing: boolean;
  threatRadarEnabled: boolean;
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
  onSelectMultiPVMove: (from: Position, to: Position) => void;
  onHoverMultiPVMove: (arrow: MultiPVArrow | null) => void;
}

export const EnginePanel: React.FC<EnginePanelProps> = React.memo(({
  engineStatus,
  installProgress,
  installProgressMessage,
  engineLabel = '本地引擎',
  isAnalyzing,
  threatRadarEnabled,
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
  onSelectMultiPVMove,
  onHoverMultiPVMove,
}) => {
  const primaryLine = lines[0];
  const liveAnalysisHidden = workspace === 'play' || workspace === 'challenge';
  const analysisDisabled = engineStatus !== 'ready' || !!analysisBlockedReason;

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
                className={`px-3 py-1 rounded-md text-[13px] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  compareMode ? 'xq-btn-engine-on' : 'xq-btn-secondary'
                }`}
              >
                {compareMode ? '停止对照' : '对照'}
              </button>
            </div>

            {isAnalyzing && primaryLine ? (
              <span className="text-xs font-mono-tabular xq-text-muted shrink-0">
                d={primaryLine.depth}
                {primaryLine.hashfull > 0 ? ` · hf=${primaryLine.hashfull}` : ''}
              </span>
            ) : (
              <span className="text-xs xq-text-muted flex items-center gap-1 shrink-0">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981]" />
                <span>{engineLabel} 已就绪</span>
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

      {compareMode && lines[0] && secondaryLines[0] && (
        <div className="px-4 py-1.5 text-xs border-b xq-border bg-[var(--xq-bg-canvas)]">
          {lines[0].firstMove.notation === secondaryLines[0].firstMove.notation
            ? `主引擎与 ${secondaryEngineName || '第二引擎'} 首着一致`
            : `主引擎 ${lines[0].firstMove.notation} · ${secondaryEngineName || '第二引擎'} ${secondaryLines[0].firstMove.notation}`}
        </div>
      )}
      <div className="px-4 py-1 text-[11px] xq-text-muted border-b xq-border flex gap-3">
        <span>皮卡鱼 · {engineStatus === 'ready' ? '已就绪' : engineStatus === 'installing' ? '安装中' : '未安装'}</span>
        <span>{secondaryEngineName ? `第二引擎 · ${secondaryEngineName}` : '第二引擎 · 未指定'}</span>
      </div>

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
