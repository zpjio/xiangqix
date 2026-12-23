import React from 'react';
import {
  Camera,
  Crosshair,
  Eye,
  Lock,
  Zap,
  Pause,
  PictureInPicture2,
  Pin,
  Play,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Unplug,
} from 'lucide-react';
import { formatHotkeyLabel } from '../../linkBridge';
import type { LinkMode, LinkUiState, SessionState } from '../../types/link';
import type { WorkspaceMode } from '../../types/xiangqi';

export type LinkBannerTone = 'autoplay' | 'paused' | 'warning' | 'observe';

export interface LinkBannerPresentation {
  isPaused: boolean;
  isAutoPlay: boolean;
  needsResync: boolean;
  quickResyncMode: boolean;
  tone: LinkBannerTone;
  modeLabel: string;
  stateLabel: string;
  badgeText: string;
  primaryActionLabel: string;
  calibrateLabel: string;
}

const STATE_LABEL: Record<SessionState, string> = {
  idle: '空闲',
  acquiring: '等待进入对局…',
  calibrating: '识别棋盘中…',
  syncing: '同步中',
  tracking: '跟踪中',
  reacquiring: '重连中',
  game_over: '已终局',
  paused: '已暂停',
};

const TURN_PHASE_LABEL: Record<NonNullable<LinkUiState['turnPhase']>, string> = {
  opponent_turn: '对方落子中',
  our_turn: '轮到我方',
  deciding: '思考中',
  pacing: '准备落子',
  acting: '落子中',
  verifying: '核对中',
};

const MODE_LABEL = {
  observe: '观棋',
  assist: '观棋',
  auto_play: '自动走棋',
} as const;

export function deriveLinkBannerPresentation(
  uiState: Pick<LinkUiState, 'sessionState' | 'mode' | 'autoplayActive' | 'resyncPrompt'> & {
    turnPhase?: LinkUiState['turnPhase'];
    diagnostics?: LinkUiState['diagnostics'];
  },
): LinkBannerPresentation {
  const isPaused = uiState.sessionState === 'paused';
  const isAutoPlay = uiState.mode === 'auto_play';
  const needsResync = Boolean(uiState.resyncPrompt) || uiState.sessionState === 'reacquiring';
  const quickResyncMode = isPaused || needsResync;

  const tone: LinkBannerTone =
    uiState.autoplayActive && !isPaused
      ? 'autoplay'
      : isPaused
        ? 'paused'
        : needsResync
          ? 'warning'
          : 'observe';

  const modeLabel = MODE_LABEL[uiState.mode];
  const waitingForBoard =
    (uiState.sessionState === 'acquiring' || uiState.sessionState === 'calibrating') &&
    uiState.diagnostics?.diagnosis?.stage === 'grid_not_found';
  const stateLabel =
    tone === 'autoplay' && uiState.sessionState === 'tracking'
      ? (uiState.turnPhase ? TURN_PHASE_LABEL[uiState.turnPhase] : '运行中')
      : waitingForBoard
        ? '等待进入对局…'
        : STATE_LABEL[uiState.sessionState];

  return {
    isPaused,
    isAutoPlay,
    needsResync,
    quickResyncMode,
    tone,
    modeLabel,
    stateLabel,
    badgeText: `${modeLabel} · ${stateLabel}`,
    primaryActionLabel: isPaused
      ? isAutoPlay
        ? '继续走棋'
        : '继续跟踪'
      : isAutoPlay
        ? '暂停走棋'
        : '暂停跟踪',
    calibrateLabel: quickResyncMode ? '重新识别' : '校准',
  };
}

export const LINK_TELEMETRY_LOW_CONFIDENCE_PCT = 85;
export const LINK_TELEMETRY_HIGH_LATENCY_MS = 300;
export const LINK_TELEMETRY_HIGH_LATENCY_CLEAR_MS = 250;
export const LINK_TELEMETRY_HIGH_LATENCY_STREAK = 3;

export interface LinkTelemetryAlert {
  kind: 'low_confidence' | 'high_latency';
  label: string;
  detail: string;
}

export function deriveLinkTelemetryAlert(
  uiState: Pick<LinkUiState, 'confidencePct' | 'diagnostics' | 'highLatencyAlertActive'>,
): LinkTelemetryAlert | null {
  if (
    uiState.confidencePct !== null &&
    uiState.confidencePct < LINK_TELEMETRY_LOW_CONFIDENCE_PCT
  ) {
    return {
      kind: 'low_confidence',
      label: `识别偏低 ${uiState.confidencePct}%`,
      detail: `当前棋盘识别置信度仅 ${uiState.confidencePct}%，可能存在遮挡或偏移`,
    };
  }
  const highLatencyTriggered =
    uiState.highLatencyAlertActive !== undefined
      ? uiState.highLatencyAlertActive
      : Boolean(
          uiState.diagnostics &&
            uiState.diagnostics.latencyP95Ms > LINK_TELEMETRY_HIGH_LATENCY_MS,
        );
  if (uiState.diagnostics && highLatencyTriggered) {
    return {
      kind: 'high_latency',
      label: `延迟偏高 ${uiState.diagnostics.latencyP95Ms}ms`,
      detail: `当前单帧识别延迟 ${uiState.diagnostics.latencyP95Ms}ms，同步可能卡顿`,
    };
  }
  return null;
}

export interface LinkPauseGuidance {
  text: string;
  needsWindowWake: boolean;
  suggestObserve?: boolean;
}

export function derivePauseGuidance(
  isPaused: boolean,
  lastWarning: string | null,
): LinkPauseGuidance | null {
  if (!isPaused) return null;
  const raw = lastWarning?.trim() ?? '';
  if (!raw) return null;
  if (/急停|热键|左上角/.test(raw)) {
    return { text: '已急停暂停，准备好后点右侧继续', needsWindowWake: false };
  }
  if (/人工|接管|鼠标/.test(raw)) {
    return { text: '检测到人工接管鼠标，已暂停', needsWindowWake: false };
  }
  if (/丢失|关闭|退出/.test(raw)) {
    return {
      text: '外部窗口已退出或丢失，若该应用限制自动操作建议改用观棋模式',
      needsWindowWake: false,
    };
  }
  if (/未生效|追赶超时|观战|旁观|非己方/.test(raw)) {
    return {
      text: '自动落子未生效（若在旁观他人对局，建议改为观棋模式）',
      needsWindowWake: false,
      suggestObserve: true,
    };
  }
  if (/窗口|遮挡|最小化|桌面/.test(raw)) {
    return {
      text: '目标窗口被遮挡或丢失，请切回外部窗口后继续',
      needsWindowWake: true,
    };
  }
  return { text: raw, needsWindowWake: false };
}

export interface LinkSessionBarProps {
  uiState: LinkUiState;
  emergencyHotkey?: string;
  workspace?: WorkspaceMode;
  resyncing?: boolean;
  modeSwitching?: boolean;
  canLinkAutoPlay?: boolean;
  isDetachedFromLive?: boolean;
  onSwitchMode?: (mode: LinkMode) => void;
  onRequireAutoPlayAccount?: () => void;
  onSnapToLive?: () => void;
  onPause: () => void;
  onResume: () => void;
  onQuickResync?: () => void;
  onToggleSideToMove?: () => void;
  onActivateTargetWindow?: () => void;
  onOpenModal: (tab?: 'setup' | 'calibrate') => void;
  windowPinned?: boolean;
  onToggleWindowPin?: () => void;
  onEnterMiniMode?: () => void;
  onDisconnect: () => void;
  onReturnToStudy?: () => void;
}

const TONE_CONTAINER_CLASS: Record<LinkBannerTone, string> = {
  autoplay: 'border-[var(--xq-accent-crimson)]/45 bg-[var(--xq-accent-crimson)]/14',
  paused: 'border-[var(--xq-accent-amber)]/45 bg-[var(--xq-accent-amber)]/12',
  warning: 'border-[var(--xq-accent-amber)]/45 bg-[var(--xq-accent-amber)]/10',
  observe: 'border-[var(--xq-accent-jade)]/35 bg-[var(--xq-accent-jade)]/8',
};

const TONE_BADGE_CLASS: Record<LinkBannerTone, string> = {
  autoplay: 'text-[var(--xq-accent-crimson)] border-[var(--xq-accent-crimson)]/35',
  paused: 'text-[var(--xq-accent-amber)] border-[var(--xq-accent-amber)]/35',
  warning: 'text-[var(--xq-accent-amber)] border-[var(--xq-accent-amber)]/35',
  observe: 'text-[var(--xq-accent-jade)] border-[var(--xq-accent-jade)]/30',
};

export const LinkSessionBar: React.FC<LinkSessionBarProps> = ({
  uiState,
  emergencyHotkey = 'CommandOrControl+Alt+P',
  workspace = 'study',
  resyncing = false,
  modeSwitching = false,
  canLinkAutoPlay = true,
  isDetachedFromLive = false,
  onSwitchMode,
  onRequireAutoPlayAccount,
  onSnapToLive,
  onPause,
  onResume,
  onQuickResync,
  onToggleSideToMove,
  onActivateTargetWindow,
  onOpenModal,
  windowPinned = false,
  onToggleWindowPin,
  onEnterMiniMode,
  onDisconnect,
  onReturnToStudy,
}) => {
  if (!uiState.active) return null;

  const p = deriveLinkBannerPresentation(uiState);
  const isCameraSession =
    uiState.sourceKind === 'camera' || uiState.targetLabel.startsWith('摄像头');
  const isObserveOnlySession = isCameraSession || uiState.sourceKind === 'monitor';
  const hotkeyLabel = formatHotkeyLabel(uiState.registeredHotkey || emergencyHotkey);
  const targetTitle = uiState.targetLabel || '外部连线';
  const telemetryParts = [
    uiState.confidencePct !== null ? `置信度 ${uiState.confidencePct}%` : '',
    uiState.diagnostics
      ? `${uiState.diagnostics.fps}fps · 延迟 ${uiState.diagnostics.latencyP95Ms}ms`
      : '',
  ].filter(Boolean);
  const telemetryTooltip = telemetryParts.join(' · ');
  const telemetryAlert = deriveLinkTelemetryAlert(uiState);
  const hotkeyTooltip = uiState.registeredHotkey
    ? `外部窗口获焦时按 ${hotkeyLabel}，或将鼠标快速甩至屏幕左上角即可急停`
    : `已启用底层按键轮询：按 ${hotkeyLabel} 或将鼠标快速甩至屏幕左上角均可急停`;
  const sideToMoveToken = uiState.lastFen?.trim().split(/\s+/)[1];
  const sideToMove =
    sideToMoveToken === 'w' ? 'red' : sideToMoveToken === 'b' ? 'black' : null;
  const pauseGuidance = derivePauseGuidance(p.isPaused, uiState.lastWarning);
  const pauseHint = pauseGuidance?.text ?? null;

  return (
    <div
      className={`min-h-9 px-4 lg:px-5 py-1.5 border-b flex items-center justify-between gap-2.5 text-xs shrink-0 transition-colors ${TONE_CONTAINER_CLASS[p.tone]}`}
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {p.tone === 'autoplay' ? (
          <ShieldAlert
            className="w-3.5 h-3.5 text-[var(--xq-accent-crimson)] shrink-0"
            aria-hidden="true"
          />
        ) : (
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              p.tone === 'observe'
                ? 'bg-[var(--xq-accent-jade)] animate-pulse'
                : 'bg-[var(--xq-accent-amber)]'
            }`}
            aria-hidden="true"
          />
        )}

        {onSwitchMode && !isObserveOnlySession ? (
          <div
            role="group"
            aria-label="连线模式切换"
            className="inline-flex items-center p-0.5 rounded-md bg-[var(--xq-bg-surface)]/90 border xq-border shrink-0"
          >
            <button
              type="button"
              disabled={modeSwitching}
              onClick={() => {
                if (p.isAutoPlay) onSwitchMode('observe');
              }}
              title="观棋模式：同步棋盘并实时预算拆棋，不操控鼠标"
              className={`h-5 px-2 rounded text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap transition-colors cursor-pointer disabled:opacity-60 ${
                !p.isAutoPlay
                  ? 'bg-[var(--xq-accent-jade)]/20 text-[var(--xq-accent-jade)] font-semibold'
                  : 'xq-text-muted hover:text-[var(--xq-text-primary)]'
              }`}
            >
              <Eye className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span>观棋</span>
            </button>
            <button
              type="button"
              disabled={modeSwitching}
              onClick={() => {
                if (!canLinkAutoPlay) {
                  onRequireAutoPlayAccount?.();
                  return;
                }
                if (!p.isAutoPlay) onSwitchMode('auto_play');
              }}
              title={
                canLinkAutoPlay
                  ? '切换为自动走棋'
                  : '自动走棋为付费会员功能，点击升级解锁'
              }
              className={`h-5 px-2 rounded text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap transition-colors cursor-pointer disabled:opacity-60 ${
                p.isAutoPlay
                  ? 'bg-[var(--xq-accent-crimson)]/20 text-[var(--xq-accent-crimson)] font-semibold'
                  : 'xq-text-muted hover:text-[var(--xq-text-primary)]'
              }`}
            >
              {canLinkAutoPlay ? (
                <Zap className="w-3 h-3 shrink-0" aria-hidden="true" />
              ) : (
                <Lock className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
              )}
              <span>{modeSwitching ? '切换中…' : '自动走棋'}</span>
            </button>
          </div>
        ) : isObserveOnlySession ? (
          <span
            title={
              isCameraSession
                ? '摄像头俯拍仅支持观棋分析，不支持自动走棋'
                : '显示器模式仅支持观棋分析，不支持自动走棋'
            }
            className="h-6 px-2 rounded-md bg-[var(--xq-bg-surface)]/90 border xq-border text-[var(--xq-accent-jade)] text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            {isCameraSession ? (
              <Camera className="w-3 h-3 shrink-0" aria-hidden="true" />
            ) : (
              <Eye className="w-3 h-3 shrink-0" aria-hidden="true" />
            )}
            <span>观棋</span>
          </span>
        ) : null}

        <span
          title={telemetryTooltip || undefined}
          className={`px-1.5 py-0.5 rounded bg-[var(--xq-bg-surface)]/90 border font-semibold whitespace-nowrap shrink-0 ${TONE_BADGE_CLASS[p.tone]}`}
        >
          {onSwitchMode || isObserveOnlySession ? p.stateLabel : p.badgeText}
        </span>

        {!p.needsResync && !p.isPaused && !telemetryAlert && uiState.confidencePct !== null && (
          <span
            title={telemetryTooltip || undefined}
            className="hidden sm:inline font-mono-tabular text-[0.7rem] text-[var(--xq-accent-jade)] shrink-0"
          >
            {uiState.confidencePct}%
          </span>
        )}

        {!p.isPaused && sideToMove && onToggleSideToMove && (
          <button
            type="button"
            disabled={resyncing}
            onClick={onToggleSideToMove}
            title={`当前轮到${sideToMove === 'red' ? '红方' : '黑方'}走棋；中途连线若走子方有误，点击一键切换`}
            className={`hidden sm:inline-flex items-center px-1.5 py-0.5 rounded border text-[0.7rem] font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 disabled:cursor-wait transition-colors ${
              sideToMove === 'red'
                ? 'border-[var(--xq-accent-crimson)]/35 bg-[var(--xq-accent-crimson)]/10 text-[var(--xq-accent-crimson)] hover:bg-[var(--xq-accent-crimson)]/18'
                : 'border-[var(--xq-border-strong)] bg-[var(--xq-bg-surface)]/90 xq-text-primary hover:bg-[var(--xq-bg-canvas)]'
            }`}
          >
            {sideToMove === 'red' ? '红走' : '黑走'}
          </button>
        )}

        <span className="font-medium xq-text-primary truncate min-w-0" title={targetTitle}>
          {targetTitle}
        </span>

        {p.tone === 'autoplay' && (
          <span
            title={hotkeyTooltip}
            className="hidden sm:inline-flex items-center gap-1 xq-text-secondary shrink-0 whitespace-nowrap"
          >
            <span>急停</span>
            <kbd className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-surface)] border border-[var(--xq-accent-crimson)]/35 font-mono-tabular text-xs xq-text-primary shrink-0">
              {hotkeyLabel}
            </kbd>
          </span>
        )}

        {p.needsResync && (
          <span
            className="hidden sm:inline text-[var(--xq-accent-amber)] font-medium truncate"
            title={uiState.resyncPrompt?.message || '画面重连或识别存在偏差，建议校准'}
          >
            · 局面不同步
          </span>
        )}

        {!p.needsResync && (pauseHint || uiState.lastWarning) && (
          <span
            className="text-[var(--xq-accent-amber)] font-medium truncate min-w-0"
            title={uiState.lastWarning ?? pauseHint ?? undefined}
          >
            · {pauseHint ?? uiState.lastWarning}
          </span>
        )}

        {!p.needsResync && !p.isPaused && telemetryAlert && (
          <button
            type="button"
            onClick={() => (onQuickResync ? onQuickResync() : onOpenModal('calibrate'))}
            title={`${telemetryAlert.detail}（点击重新识别或校准）`}
            className="hidden sm:inline text-xs font-mono-tabular text-[var(--xq-accent-amber)] hover:underline shrink-0 whitespace-nowrap cursor-pointer"
          >
            · {telemetryAlert.label}
          </button>
        )}

        {workspace === 'study' && isDetachedFromLive && onSnapToLive && (
          <button
            type="button"
            onClick={onSnapToLive}
            title="当前棋盘停留在历史步或变着中，点击立即同步到外部最新局面"
            className="px-1.5 py-0.5 rounded xq-btn-option-active text-xs whitespace-nowrap shrink-0 cursor-pointer"
          >
            回最新局面
          </button>
        )}

        {workspace !== 'study' && uiState.unreadCount > 0 && onReturnToStudy && (
          <button
            type="button"
            onClick={onReturnToStudy}
            title="切回「拆棋复盘」并同步外部最新着法"
            className="px-1.5 py-0.5 rounded xq-btn-option-active text-xs whitespace-nowrap shrink-0 cursor-pointer"
          >
            待同步 {uiState.unreadCount} 手 · 回拆棋
          </button>
        )}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {pauseGuidance?.suggestObserve && p.isAutoPlay && onSwitchMode && (
          <button
            type="button"
            disabled={modeSwitching}
            onClick={() => onSwitchMode('observe')}
            title="当前若在旁观他人对局，一键切换为只看不动鼠标的观棋模式"
            className="h-6 px-2 rounded-md xq-btn-option-active text-xs flex items-center gap-1 cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <Eye className="w-3 h-3 shrink-0" />
            <span>改为观棋</span>
          </button>
        )}

        {pauseGuidance?.needsWindowWake &&
          uiState.targetWindowId != null &&
          onActivateTargetWindow && (
            <button
              type="button"
              disabled={resyncing}
              onClick={onActivateTargetWindow}
              title="将外部棋盘窗口切回前台，并自动重新识别后继续"
              className="h-6 px-2 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-60 disabled:cursor-wait whitespace-nowrap shrink-0"
            >
              <span>切回并继续</span>
            </button>
          )}

        {p.isPaused ? (
          <button
            type="button"
            disabled={resyncing}
            onClick={onResume}
            title={
              p.isAutoPlay
                ? '重新识别当前棋盘并恢复自动走棋'
                : '重新识别当前棋盘并恢复跟踪'
            }
            className="h-6 px-2.5 rounded-md xq-btn-engine-on text-xs flex items-center gap-1 cursor-pointer disabled:opacity-60 disabled:cursor-wait whitespace-nowrap shrink-0"
          >
            {resyncing ? (
              <RefreshCw className="w-3 h-3 animate-spin shrink-0" />
            ) : (
              <Play className="w-3 h-3 fill-current shrink-0" />
            )}
            <span>{resyncing ? '识别中…' : p.primaryActionLabel}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onPause}
            title={
              p.tone === 'autoplay'
                ? `按 ${hotkeyLabel}、将鼠标移至屏幕左上角或点击此处立即暂停自动走棋`
                : p.isAutoPlay
                  ? '暂停自动走棋（保留连线，可随时继续）'
                  : '暂停外部棋盘跟踪（保留连线）'
            }
            className={`h-6 px-2.5 rounded-md text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
              p.tone === 'autoplay' ? 'xq-btn-danger' : 'xq-btn-secondary'
            }`}
          >
            <Pause className="w-3 h-3 shrink-0" />
            <span>{p.primaryActionLabel}</span>
          </button>
        )}

        {p.quickResyncMode && onQuickResync ? (
          <button
            type="button"
            disabled={resyncing}
            onClick={onQuickResync}
            aria-label="重新识别当前外部棋盘"
            title="直接重新识别当前外部棋盘；识别失败时自动打开校准页"
            className={`h-6 px-2 rounded-md text-xs flex items-center gap-1 cursor-pointer disabled:opacity-60 disabled:cursor-wait whitespace-nowrap shrink-0 ${
              p.needsResync ? 'xq-btn-option-active font-medium' : 'xq-btn-secondary'
            }`}
          >
            <RefreshCw className={`w-3 h-3 shrink-0 ${resyncing ? 'animate-spin' : ''}`} />
            <span>{resyncing ? '识别中…' : p.calibrateLabel}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onOpenModal('calibrate')}
            aria-label="校准与重新识别"
            title="校准与重新识别"
            className="h-6 px-2 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Crosshair className="w-3 h-3 shrink-0" />
            <span>{p.calibrateLabel}</span>
          </button>
        )}

        {onToggleWindowPin && (
          <button
            type="button"
            onClick={onToggleWindowPin}
            aria-pressed={windowPinned}
            aria-label={windowPinned ? '取消窗口置顶' : '窗口置顶'}
            title={
              windowPinned
                ? '已置顶（点击取消窗口置顶）'
                : '窗口置顶（边看外部棋盘边看分析，不被遮挡）'
            }
            className={`w-6 h-6 rounded-md flex items-center justify-center cursor-pointer shrink-0 transition-colors ${
              windowPinned
                ? 'bg-[var(--xq-accent-gold)]/20 text-[var(--xq-accent-gold)] border border-[var(--xq-accent-gold)]/45'
                : 'xq-btn-secondary'
            }`}
          >
            <Pin className={`w-3.5 h-3.5 ${windowPinned ? 'fill-current' : ''}`} />
          </button>
        )}

        {onEnterMiniMode && (
          <button
            type="button"
            onClick={onEnterMiniMode}
            aria-label="进入迷你置顶浮窗"
            title="收起为迷你置顶浮窗（轻模式，不遮挡外部棋盘）"
            className="w-6 h-6 rounded-md xq-btn-secondary flex items-center justify-center cursor-pointer shrink-0"
          >
            <PictureInPicture2 className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          type="button"
          onClick={() => onOpenModal('setup')}
          aria-label="打开连线设置"
          title="打开连线设置"
          className="w-6 h-6 rounded-md xq-btn-secondary flex items-center justify-center cursor-pointer shrink-0"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
        </button>

        <span
          className="w-px h-4 bg-[var(--xq-border-subtle)] mx-0.5 shrink-0"
          aria-hidden="true"
        />

        <button
          type="button"
          onClick={onDisconnect}
          title="断开外部连线并结束本次会话"
          className="h-6 px-2 rounded-md xq-btn-secondary hover:text-[var(--xq-accent-crimson)] hover:border-[var(--xq-accent-crimson)]/45 text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
        >
          <Unplug className="w-3 h-3 shrink-0" />
          <span>断开</span>
        </button>
      </div>
    </div>
  );
};
