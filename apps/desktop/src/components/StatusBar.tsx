import React from 'react';
import { WEBSITE_LABEL } from '../productLinks';
import { Camp, DrawRuleStatus, GameTerminalState, PlayOpponentMode, WorkspaceMode } from '../types/xiangqi';

interface StatusBarProps {
  workspace: WorkspaceMode;
  playOpponentMode?: PlayOpponentMode;
  playHumanCamp?: Camp;
  isAnalyzing: boolean;
  compareMode?: boolean;
  primaryEngineName?: string;
  secondaryEngineName?: string | null;
  engineThreads?: number;
  engineHashMb?: number;
  turn: Camp;
  currentPly: number;
  totalPlies: number;
  inCheckCamp: Camp | null;
  terminalOutcome?: GameTerminalState | null;
  drawRuleStatus?: DrawRuleStatus | null;
  illegalMoveWarning?: string | null;
  isVariationActive: boolean;
  linkActive?: boolean;
  isLectureMasked?: boolean;
  isMistakeDrillActive?: boolean;
  advantageSummary: string;
  setupTurn?: Camp;
  setupPiecesCount?: number;
  setupValid?: boolean;
  wasmFallbackHint?: string | null;
  appVersion?: string;
  hasUpdate?: boolean;
  latestVersion?: string | null;
  onOpenWebsite?: () => void;
  onOpenVersionAbout?: () => void;
  onOneClickUpdateDownload?: () => void;
  onOpenUpdateDownload?: () => void;
}

function formatTerminalLabel(outcome: GameTerminalState): string {
  switch (outcome.kind) {
    case 'checkmate':
      return `${outcome.winner === 'red' ? '红胜' : '黑胜'} · 绝杀`;
    case 'stalemate':
      return `${outcome.winner === 'red' ? '红胜' : '黑胜'} · 困毙`;
    case 'resign':
      return `${outcome.winner === 'red' ? '红胜' : '黑胜'} · 认输`;
    case 'timeout':
      return `${outcome.winner === 'red' ? '红胜' : '黑胜'} · 超时`;
    case 'draw-60moves':
      return '和棋 · 60回合限着';
    case 'draw-repetition':
      return '和棋 · 三次重复';
    case 'draw-agreement':
      return '和棋 · 双方议和';
    case 'draw-insufficient':
      return '和棋 · 死和';
    case 'perpetual-check':
      return `${outcome.winner === 'red' ? '红胜' : '黑胜'} · 长将判负`;
  }
}

export const StatusBar: React.FC<StatusBarProps> = React.memo(({
  workspace,
  playOpponentMode = 'ai',
  playHumanCamp = 'red',
  isAnalyzing,
  compareMode = false,
  primaryEngineName = '主引擎',
  secondaryEngineName = null,
  engineThreads,
  engineHashMb,
  turn,
  currentPly,
  totalPlies,
  inCheckCamp,
  terminalOutcome = null,
  drawRuleStatus = null,
  illegalMoveWarning = null,
  isVariationActive,
  linkActive = false,
  isLectureMasked = false,
  isMistakeDrillActive = false,
  advantageSummary,
  setupTurn = 'red',
  setupPiecesCount = 32,
  setupValid = true,
  wasmFallbackHint = null,
  appVersion = '1.0.0',
  hasUpdate = false,
  latestVersion = null,
  onOpenWebsite,
  onOpenVersionAbout,
  onOneClickUpdateDownload,
  onOpenUpdateDownload,
}) => {
  const resource =
    typeof engineThreads === 'number' &&
    engineThreads > 0 &&
    typeof engineHashMb === 'number' &&
    engineHashMb > 0
      ? ` · ${engineThreads}核/${engineHashMb}M`
      : '';

  const getWorkspaceLabel = () => {
    if (workspace === 'play') {
      if (playOpponentMode === 'local-pvp') {
        return '实战对弈 · 本地双人 · 支持面对面轮流落子、棋钟加秒与悔棋';
      }
      return `实战对弈 · 人机（我方${playHumanCamp === 'red' ? '执红先手' : '执黑后手'}）· 支持让子、低时提醒与认输提和`;
    }
    if (workspace === 'setup') {
      return '局面编辑 · 点选右侧子力库布子，点击盘面已有棋子可移除，支持镜像、上下翻转 (F) 与 FEN 载入';
    }
    if (isMistakeDrillActive) {
      return `错题盲测抽考中 · 当前由${turn === 'red' ? '红方' : '黑方'}执子，请在棋盘走出最佳正着（非正着将自动退回）`;
    }
    if (isLectureMasked) {
      return '讲棋防剧透遮罩已开启 · 隐去后续着法、引擎分值与画线 · 可自由试走（按 G 展开）';
    }
    if (isVariationActive) {
      return linkActive
        ? '连线推演中 · 主谱后台继续同步，点「回主谱」对齐最新手'
        : '分支推演中 · 可在右侧棋谱「升为主线」或返回主谱';
    }
    if (isAnalyzing) {
      if (compareMode) {
        return secondaryEngineName
          ? `双擎对比中 (${primaryEngineName} vs ${secondaryEngineName}${resource}) · 快捷键 C 切换`
          : `双擎对比待挂载副引擎 (${primaryEngineName}${resource}) · 可在右侧分析舱或设置选择第二引擎`;
      }
      return `${primaryEngineName} 实时分析中${resource} · 悬停候选变例可预览走法`;
    }
    return '拆棋复盘 · 支持拖拽走子、右键画战术箭头与单步批注编辑';
  };

  return (
    <footer className="min-h-7 py-1 px-4 lg:px-6 border-t xq-surface flex items-center justify-between flex-wrap gap-x-3 gap-y-0.5 text-xs select-none shrink-0">
      <div className="flex items-center gap-3 min-w-0">
        {illegalMoveWarning ? (
          <span className="font-semibold text-[var(--xq-accent-amber)] truncate">
            {illegalMoveWarning}
          </span>
        ) : wasmFallbackHint ? (
          <span className="font-medium text-[var(--xq-accent-amber)] truncate" title={wasmFallbackHint}>
            规则内核 WASM 未就绪，已回退 TS 实现
          </span>
        ) : (
          <span className="font-medium xq-text-secondary truncate">{getWorkspaceLabel()}</span>
        )}
      </div>

      <div className="flex items-center gap-2.5 shrink-0 xq-text-muted font-mono-tabular text-xs">
        <span>{advantageSummary}</span>
        <span aria-hidden="true">·</span>
        {workspace === 'setup' ? (
          <>
            <span>{setupTurn === 'red' ? '设定红先' : '设定黑先'}</span>
            <span aria-hidden="true">·</span>
            <span>盘面 {setupPiecesCount} 子</span>
            <span aria-hidden="true">·</span>
            <span
              className={
                setupValid
                  ? 'text-[var(--xq-accent-jade)] font-medium'
                  : 'text-[var(--xq-accent-crimson)] font-semibold'
              }
            >
              {setupValid ? '局面合法' : '站位待修正'}
            </span>
          </>
        ) : (
          <>
            <span>{turn === 'red' ? '红方行棋' : '黑方行棋'}</span>
            <span aria-hidden="true">·</span>
            <span>
              第 {currentPly}/{totalPlies} 手
            </span>
          </>
        )}
        {drawRuleStatus && drawRuleStatus.noCaptureRounds >= 10 && !terminalOutcome && (
          <>
            <span aria-hidden="true">·</span>
            <span
              className={
                drawRuleStatus.canClaim60MoveDraw
                  ? 'text-[var(--xq-accent-amber)] font-semibold'
                  : ''
              }
            >
              无吃子 {drawRuleStatus.noCaptureRounds}/60
            </span>
          </>
        )}
        {drawRuleStatus && drawRuleStatus.repetitionCount >= 2 && !terminalOutcome && (
          <>
            <span aria-hidden="true">·</span>
            <span
              className={
                drawRuleStatus.perpetualCheckCamp
                  ? 'text-[var(--xq-accent-crimson)] font-semibold'
                  : drawRuleStatus.canClaimRepetitionDraw
                  ? 'text-[var(--xq-accent-amber)] font-semibold'
                  : ''
              }
            >
              {drawRuleStatus.perpetualCheckCamp
                ? `${drawRuleStatus.perpetualCheckCamp === 'red' ? '红方' : '黑方'}长将禁止`
                : `重复 ${drawRuleStatus.repetitionCount}/3`}
            </span>
          </>
        )}
        {drawRuleStatus?.canClaimInsufficientDraw && !terminalOutcome && (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-[var(--xq-accent-amber)] font-semibold">双方无进攻子力</span>
          </>
        )}
        {terminalOutcome ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-[var(--xq-accent-crimson)] font-semibold">
              {formatTerminalLabel(terminalOutcome)}
            </span>
          </>
        ) : (
          inCheckCamp && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-[var(--xq-accent-crimson)] font-semibold">
                {inCheckCamp === 'red' ? '红帅受将 · 须先应将' : '黑将受将 · 须先应将'}
              </span>
            </>
          )
        )}
        <span className="w-px h-3 bg-[var(--xq-border-subtle)] shrink-0" aria-hidden="true" />
        <button
          type="button"
          onClick={onOpenWebsite}
          title="访问象棋X官网 https://xiangqix.com"
          className="hover:text-[var(--xq-accent-gold)] hover:underline cursor-pointer"
        >
          {WEBSITE_LABEL}
        </button>
        <span aria-hidden="true">·</span>
        <button
          type="button"
          onClick={onOpenVersionAbout}
          title="查看版本与检查更新"
          className="hover:text-[var(--xq-text-primary)] cursor-pointer"
        >
          {/^[vV]/.test(appVersion.trim()) ? appVersion.trim() : `v${appVersion.trim() || '1.0.0'}`}
        </button>
        {hasUpdate && latestVersion && (
          <button
            type="button"
            onClick={onOneClickUpdateDownload ?? onOpenUpdateDownload}
            title={`一键下载并安装新版本 ${/^[vV]/.test(latestVersion) ? latestVersion : `v${latestVersion}`}`}
            className="text-[var(--xq-accent-gold)] font-semibold hover:underline cursor-pointer"
          >
            ↑ {/^[vV]/.test(latestVersion) ? latestVersion : `v${latestVersion}`} 一键更新
          </button>
        )}
      </div>
    </footer>
  );
});
