import React from 'react';
import type { UpdateDownloadProgress } from '../appBridge';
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
  updateDownloading?: boolean;
  updateDownloadProgress?: UpdateDownloadProgress | null;
  updateReadyVersion?: string | null;
  updateInstalledOnDisk?: boolean;
  onOpenWebsite?: () => void;
  onOpenVersionAbout?: () => void;
  onOneClickUpdateDownload?: () => void;
  onOpenUpdateDownload?: () => void;
  onOpenEngineSettings?: () => void;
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
  updateDownloading = false,
  updateDownloadProgress = null,
  updateReadyVersion = null,
  onOpenWebsite,
  onOpenVersionAbout,
  onOneClickUpdateDownload,
  onOpenUpdateDownload,
  onOpenEngineSettings,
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
      return playOpponentMode === 'local-pvp'
        ? '实战对弈 · 本地双人'
        : `实战对弈 · 人机（执${playHumanCamp === 'red' ? '红' : '黑'}）`;
    }
    if (workspace === 'setup') {
      return '局面编辑';
    }
    if (isMistakeDrillActive) {
      return `错题盲测 · ${turn === 'red' ? '红方' : '黑方'}找正着`;
    }
    if (isLectureMasked) {
      return '讲棋防剧透遮罩已开启 (G 展开)';
    }
    if (isVariationActive) {
      return linkActive ? '连线推演中 · 主谱后台同步' : '分支推演中';
    }
    return '拆棋复盘';
  };

  return (
    <footer className="h-6 px-3 border-t xq-surface flex items-center justify-between flex-nowrap gap-3 text-xs select-none shrink-0 overflow-hidden">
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

      <div className="flex items-center gap-2 shrink-0 xq-text-muted font-mono-tabular text-xs whitespace-nowrap">
        {workspace === 'study' && (
          <>
            <button
              type="button"
              onClick={onOpenEngineSettings}
              title="点击打开引擎算力与参数设置"
              className="inline-flex items-center gap-1 hover:text-[var(--xq-text-primary)] cursor-pointer transition-colors"
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  isAnalyzing ? 'bg-[var(--xq-accent-jade)] animate-pulse' : 'bg-[var(--xq-border-strong)]'
                }`}
                aria-hidden="true"
              />
              <span>
                {compareMode && secondaryEngineName
                  ? `${primaryEngineName} vs ${secondaryEngineName}${resource}`
                  : `${primaryEngineName}${resource}`}
              </span>
            </button>
            <span aria-hidden="true">·</span>
          </>
        )}
        <span>{advantageSummary}</span>
        <span
          className={workspace === 'setup' ? undefined : 'hidden lg:inline'}
          aria-hidden="true"
        >
          ·
        </span>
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
            <span className="hidden xl:inline">{turn === 'red' ? '红方行棋' : '黑方行棋'}</span>
            <span className="hidden xl:inline" aria-hidden="true">·</span>
            <span className="hidden lg:inline">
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
        {hasUpdate && latestVersion && (() => {
          const ver = /^[vV]/.test(latestVersion) ? latestVersion : `v${latestVersion}`;
          const updateReady = Boolean(updateReadyVersion && updateReadyVersion === latestVersion);
          const label = updateDownloading
            ? updateDownloadProgress?.total
              ? `下载中 ${Math.min(100, Math.round((updateDownloadProgress.downloaded / updateDownloadProgress.total) * 100))}%`
              : '下载中…'
            : updateReady
              ? `↑ ${ver} 重启更新`
              : `↑ ${ver} 更新`;
          return (
            <button
              type="button"
              disabled={updateDownloading}
              onClick={onOneClickUpdateDownload ?? onOpenUpdateDownload}
              title={updateReady ? `新版本 ${ver} 已下载就绪，点击重启更新` : `下载新版本 ${ver}`}
              className="text-[var(--xq-accent-gold)] font-semibold hover:underline cursor-pointer disabled:opacity-60"
            >
              {label}
            </button>
          );
        })()}
      </div>
    </footer>
  );
});
