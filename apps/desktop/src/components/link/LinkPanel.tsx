import React from 'react';
import { Crosshair, Pause, Play, SlidersHorizontal, Unplug } from 'lucide-react';
import type { LinkUiState } from '../../types/link';

export interface LinkPanelProps {
  uiState: LinkUiState;
  onPause: () => void;
  onResume: () => void;
  onOpenModal: (tab?: 'setup' | 'calibrate') => void;
  onDisconnect: () => void;
}

const STATE_LABEL: Record<LinkUiState['sessionState'], string> = {
  idle: '空闲',
  acquiring: '寻窗中',
  calibrating: '校准中',
  syncing: '同步中',
  tracking: '跟踪中',
  reacquiring: '重连中',
  game_over: '已终局',
  paused: '已暂停',
};

const MODE_LABEL = {
  observe: '观棋',
  assist: '观棋',
  auto_play: '自动走棋',
} as const;

export const LinkPanel: React.FC<LinkPanelProps> = ({
  uiState,
  onPause,
  onResume,
  onOpenModal,
  onDisconnect,
}) => {
  if (!uiState.active) return null;

  const isPaused = uiState.sessionState === 'paused';
  const isAutoPlay = uiState.mode === 'auto_play';

  const panelToneClass = isPaused
    ? 'border-[var(--xq-accent-amber)]/40 bg-[var(--xq-accent-amber)]/10'
    : uiState.autoplayActive
      ? 'border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/10'
      : 'border-[var(--xq-accent-jade)]/40 bg-[var(--xq-accent-jade)]/10';

  const statusDotClass = isPaused
    ? 'bg-[var(--xq-accent-amber)]'
    : uiState.autoplayActive
      ? 'bg-[var(--xq-accent-crimson)] animate-pulse'
      : 'bg-[var(--xq-accent-jade)] animate-pulse';

  const targetTitle = uiState.targetLabel || '外部连线';

  return (
    <div
      className={`px-3.5 py-2 border-b space-y-2 text-[0.8125rem] shrink-0 transition-colors ${panelToneClass}`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass}`} />
          <span className="font-medium xq-text-primary truncate" title={targetTitle}>
            {targetTitle}
          </span>
          <span className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-surface)] text-[0.7rem] xq-text-secondary shrink-0">
            {MODE_LABEL[uiState.mode]} · {STATE_LABEL[uiState.sessionState]}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {(uiState.confidencePct !== null || uiState.diagnostics) && (
            <span className="text-[0.68rem] font-mono-tabular xq-text-muted hidden sm:inline">
              {uiState.confidencePct !== null ? `${uiState.confidencePct}%` : ''}
              {uiState.diagnostics
                ? `${uiState.confidencePct !== null ? ' · ' : ''}${uiState.diagnostics.fps}fps · ${uiState.diagnostics.latencyP95Ms}ms`
                : ''}
            </span>
          )}
          <button
            type="button"
            onClick={() => onOpenModal('calibrate')}
            aria-label="校准与重新识别"
            title="校准与重新识别"
            className="h-6 px-2 rounded-md xq-btn-secondary text-[0.7rem] flex items-center gap-1 cursor-pointer shrink-0"
          >
            <Crosshair className="w-3 h-3" />
            <span>校准</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenModal('setup')}
            aria-label="打开连线设置"
            title="打开连线设置"
            className="w-6 h-6 rounded-md xq-btn-secondary flex items-center justify-center cursor-pointer shrink-0"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        {isPaused ? (
          <button
            type="button"
            onClick={onResume}
            title={isAutoPlay ? '恢复自动走棋与外部跟谱' : '恢复外部棋盘跟踪'}
            className="flex-1 min-w-0 h-7 px-2.5 rounded-md xq-btn-engine-on text-xs flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5 fill-current shrink-0" />
            <span>{isAutoPlay ? '继续走棋' : '继续跟踪'}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onPause}
            title={isAutoPlay ? '暂停自动走棋（保留连线，可随时继续）' : '暂停外部棋盘跟踪（保留连线）'}
            className="flex-1 min-w-0 h-7 px-2.5 rounded-md xq-btn-option-active text-xs flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Pause className="w-3.5 h-3.5 shrink-0" />
            <span>{isAutoPlay ? '暂停走棋' : '暂停跟踪'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={onDisconnect}
          title="断开外部连线并结束本次会话"
          className="h-7 px-3 rounded-md xq-btn-danger text-xs flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
        >
          <Unplug className="w-3.5 h-3.5 shrink-0" />
          <span>断开</span>
        </button>
      </div>

      {uiState.resyncPrompt && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[0.72rem] xq-text-secondary">
          <button
            type="button"
            onClick={() => onOpenModal('calibrate')}
            className="text-[var(--xq-accent-gold)] underline cursor-pointer"
          >
            局面不同步，去校准
          </button>
        </div>
      )}
    </div>
  );
};
