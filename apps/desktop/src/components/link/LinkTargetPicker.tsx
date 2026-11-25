import React, { useMemo } from 'react';
import { Monitor, RefreshCw, Search, Sparkles, AppWindow, FolderOpen, Check } from 'lucide-react';
import type { SourceSpecDto, TargetsListDto } from '../../types/link';

export interface LinkTargetPickerProps {
  targets: TargetsListDto | null;
  loading: boolean;
  selectedSpec: SourceSpecDto | null;
  selectedLabel: string;
  probeHint: string | null;
  replayPath: string;
  onChangeReplayPath: (path: string) => void;
  onSelect: (spec: SourceSpecDto, label: string) => void;
  onRefresh: (probeBoards: boolean) => void;
}

export const LinkTargetPicker: React.FC<LinkTargetPickerProps> = ({
  targets,
  loading,
  selectedSpec,
  selectedLabel,
  probeHint,
  replayPath,
  onChangeReplayPath,
  onSelect,
  onRefresh,
}) => {
  const isSelected = (kind: SourceSpecDto['kind'], val: number | string) =>
    selectedSpec?.kind === kind && selectedSpec.value === val;

  const scoredCount = useMemo(
    () => targets?.windows.filter((w) => w.boardScore != null).length ?? 0,
    [targets],
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium xq-text-secondary">选择要连线的棋盘窗口</span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={loading}
            onClick={() => onRefresh(true)}
            className="px-2 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-50"
          >
            <Search className="w-3 h-3" />
            <span>{loading ? '识别中…' : '自动识窗'}</span>
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => onRefresh(false)}
            className="px-2 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-50"
            title="只刷新窗口列表，不做棋盘探测"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            <span>刷新列表</span>
          </button>
        </div>
      </div>

      {selectedSpec ? (
        <div className="rounded-lg border border-[var(--xq-accent-jade)]/40 bg-[var(--xq-accent-jade)]/10 px-2.5 py-2 text-xs flex items-start gap-2">
          <Check className="w-3.5 h-3.5 text-[var(--xq-accent-jade)] shrink-0 mt-0.5" />
          <div className="min-w-0">
            <div className="font-medium xq-text-primary">已选定目标</div>
            <div className="xq-text-secondary truncate" title={selectedLabel}>
              {selectedLabel || '（未命名）'}
            </div>
            <div className="text-[0.65rem] xq-text-muted mt-0.5">
              点上方「一键连线」开始；也可再点列表中的其它项更换
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-lg border xq-border bg-[var(--xq-bg-canvas)] px-2.5 py-2 text-xs xq-text-muted">
          {probeHint ||
            '请点选下方应用窗口（可被挡住或在其它桌面），或点「自动识窗」。开发态请先在屏幕录制中勾选 xiangqix-desktop。'}
        </div>
      )}

      {probeHint && selectedSpec ? (
        <div className="text-[0.7rem] xq-text-muted leading-snug">{probeHint}</div>
      ) : null}

      {/* 窗口列表优先 */}
      <div className="space-y-1">
        <div className="text-[0.7rem] xq-text-muted flex items-center justify-between gap-2">
          <span>应用窗口</span>
          {scoredCount > 1 ? (
            <span className="text-[var(--xq-accent-gold)]">找到 {scoredCount} 个疑似棋盘，请点选确认</span>
          ) : scoredCount === 1 ? (
            <span className="text-[var(--xq-accent-jade)]">已标出疑似棋盘窗口</span>
          ) : null}
        </div>
        <div className="max-h-44 overflow-y-auto xq-scrollbar space-y-1 pr-0.5">
          {!targets || targets.windows.length === 0 ? (
            <div className="p-3 rounded-lg border xq-border text-xs xq-text-muted text-center space-y-1.5">
              <div>{loading ? '正在枚举桌面窗口…' : '未发现合适的外部窗口'}</div>
              {!loading && (
                <div className="text-[0.65rem]">
                  可点「自动识窗」再试，或展开下方全屏作为后备
                </div>
              )}
            </div>
          ) : (
            targets.windows.map(({ window: w, boardScore }) => {
              const active = isSelected('window', w.id);
              const isRec = targets.recommendedWindowId === w.id;
              return (
                <button
                  key={`win-${w.id}`}
                  type="button"
                  onClick={() => onSelect({ kind: 'window', value: w.id }, w.title)}
                  className={`w-full px-2.5 py-1.5 rounded-lg border text-left text-xs flex items-center justify-between gap-2 cursor-pointer ${
                    active ? 'xq-btn-option-active' : 'xq-btn-option'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <AppWindow className="w-3.5 h-3.5 shrink-0 opacity-80" />
                    <div className="min-w-0">
                      <div className="truncate font-medium">{w.title}</div>
                      <div className="text-[0.6875rem] xq-text-muted truncate">
                        {w.appName} · {Math.round(w.bounds.width)}×{Math.round(w.bounds.height)}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {active && (
                      <span className="text-[0.65rem] text-[var(--xq-accent-jade)]">已选</span>
                    )}
                    {(isRec || boardScore !== null) && (
                      <span className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] text-[0.6875rem] flex items-center gap-1">
                        <Sparkles className="w-3 h-3" />
                        <span>
                          {isRec
                            ? '推荐'
                            : boardScore != null
                              ? `可能 ${Math.round(boardScore * 100)}`
                              : ''}
                        </span>
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* 全屏为后备，不默认选中 */}
      {targets && targets.monitors.length > 0 && (
        <details className="space-y-1 group">
          <summary className="text-[0.7rem] xq-text-muted cursor-pointer list-none flex items-center gap-1">
            <Monitor className="w-3 h-3" />
            <span>优先选窗口（可被挡住，不必并排）；找不到时再用全屏（全屏需棋盘出现在同一块屏幕上）</span>
          </summary>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
            {targets.monitors.map((m) => {
              const active = isSelected('monitor', m.id);
              return (
                <button
                  key={`mon-${m.id}`}
                  type="button"
                  onClick={() => onSelect({ kind: 'monitor', value: m.id }, `全屏：${m.name}`)}
                  className={`px-2.5 py-2 rounded-lg border text-left text-xs flex items-center gap-2 cursor-pointer ${
                    active ? 'xq-btn-option-active' : 'xq-btn-option'
                  }`}
                >
                  <Monitor className="w-3.5 h-3.5 shrink-0 text-[var(--xq-accent-gold)]" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{m.name}</div>
                    <div className="text-[0.6875rem] xq-text-muted">
                      缩放 {m.dpiScale.toFixed(1)}x {m.isPrimary ? '· 主屏' : ''}
                      {active ? ' · 已选' : ''}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </details>
      )}

      <div className="flex items-center gap-2 pt-1">
        <FolderOpen className="w-3.5 h-3.5 xq-text-muted shrink-0" />
        <input
          type="text"
          value={replayPath}
          onChange={(e) => onChangeReplayPath(e.target.value)}
          placeholder="可选：本地截图目录/图片路径做离线回放"
          className="flex-1 min-w-0 px-2.5 py-1 rounded-md border xq-border bg-[var(--xq-bg-canvas)] text-xs xq-text-primary focus:outline-none"
        />
        <button
          type="button"
          disabled={!replayPath.trim()}
          onClick={() =>
            onSelect({ kind: 'replay', value: replayPath.trim() }, `回放：${replayPath.trim()}`)
          }
          className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs cursor-pointer disabled:opacity-40"
        >
          选用
        </button>
      </div>
    </div>
  );
};
