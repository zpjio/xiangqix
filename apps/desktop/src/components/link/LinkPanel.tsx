import React from 'react';
import { Pause, Play, RefreshCw, SlidersHorizontal, Unplug } from 'lucide-react';
import type { LinkUiState } from '../../types/link';

export interface LinkPanelProps {
  uiState: LinkUiState;
  onSyncNext: () => void;
  onPause: () => void;
  onResume: () => void;
  onOpenModal: () => void;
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
  assist: '辅助',
  auto_play: '自动走棋',
} as const;

const SOURCE_LABEL = {
  local_book: '本地库',
  cloud_book: '云库',
  engine: '引擎',
  ponder_hit: 'Ponder',
} as const;

export const LinkPanel: React.FC<LinkPanelProps> = ({
  uiState,
  onSyncNext,
  onPause,
  onResume,
  onOpenModal,
  onDisconnect,
}) => {
  if (!uiState.active) return null;

  return (
    <div className="px-3.5 py-2 border-b border-[var(--xq-accent-jade)]/40 bg-[var(--xq-accent-jade)]/10 space-y-1.5 text-[0.8125rem] shrink-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              uiState.autoplayActive
                ? 'bg-[var(--xq-accent-crimson)] animate-pulse'
                : 'bg-[var(--xq-accent-jade)] animate-pulse'
            }`}
          />
          <span className="font-medium xq-text-primary truncate">
            {uiState.targetLabel || '外部连线'}
          </span>
          <span className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-surface)] text-[0.7rem] xq-text-secondary">
            {MODE_LABEL[uiState.mode]} · {STATE_LABEL[uiState.sessionState]}
          </span>
          {uiState.confidencePct !== null && (
            <span className="text-[0.7rem] font-mono-tabular xq-text-muted">
              {uiState.confidencePct}%
            </span>
          )}
          {uiState.diagnostics && (
            <span className="text-[0.68rem] font-mono-tabular xq-text-muted hidden sm:inline">
              · {uiState.diagnostics.fps}fps · {uiState.diagnostics.latencyP95Ms}ms
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onSyncNext}
            title="拉取队列下一手或立即刷新轮次"
            className="px-2 py-0.5 rounded-md xq-btn-engine-on text-xs flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>同步</span>
          </button>
          {uiState.sessionState === 'paused' ? (
            <button
              type="button"
              onClick={onResume}
              className="px-2 py-0.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
            >
              <Play className="w-3 h-3" />
              <span>继续</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onPause}
              className="px-2 py-0.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
            >
              <Pause className="w-3 h-3" />
              <span>暂停</span>
            </button>
          )}
          <button
            type="button"
            onClick={onOpenModal}
            title="打开连线设置与预览"
            className="p-1 rounded-md xq-btn-secondary cursor-pointer"
          >
            <SlidersHorizontal className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={onDisconnect}
            className="px-2 py-0.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
          >
            <Unplug className="w-3 h-3" />
            <span>断开</span>
          </button>
        </div>
      </div>

      {(uiState.decisionUci || uiState.resyncPrompt) && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[0.72rem] xq-text-secondary">
          {uiState.decisionUci && (
            <span>
              建议：<span className="font-mono-tabular font-semibold">{uiState.decisionUci}</span>
              {uiState.decisionSource && ` (${SOURCE_LABEL[uiState.decisionSource]})`}
              {uiState.budgetMs ? ` · 预算 ${(uiState.budgetMs / 1000).toFixed(1)}s` : ''}
            </span>
          )}
          {uiState.resyncPrompt && (
            <button
              type="button"
              onClick={onOpenModal}
              className="text-[var(--xq-accent-gold)] underline cursor-pointer"
            >
              检测到局面跳跃，点击前往校准
            </button>
          )}
        </div>
      )}
    </div>
  );
};
