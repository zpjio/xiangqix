import React from 'react';
import { Monitor, RefreshCw, ShieldAlert, Sparkles, AppWindow } from 'lucide-react';
import type { SourceSpecDto, TargetsListDto } from '../../types/link';

export interface LinkTargetPickerProps {
  targets: TargetsListDto | null;
  loading: boolean;
  selectedSpec: SourceSpecDto | null;
  probeHint: string | null;
  showAllWindows: boolean;
  onSelect: (spec: SourceSpecDto, label: string) => void;
  onRefresh: () => void;
  onToggleShowAllWindows: () => void;
}

export const LinkTargetPicker: React.FC<LinkTargetPickerProps> = ({
  targets,
  loading,
  selectedSpec,
  probeHint,
  showAllWindows,
  onSelect,
  onRefresh,
  onToggleShowAllWindows,
}) => {
  const isSelected = (kind: SourceSpecDto['kind'], val: number | string) =>
    selectedSpec?.kind === kind && selectedSpec.value === val;
  const hiddenCount = targets?.hiddenWindowCount ?? 0;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium xq-text-primary">棋盘窗口</span>
        <div className="flex items-center gap-1.5">
          {(hiddenCount > 0 || showAllWindows) && (
            <button
              type="button"
              disabled={loading}
              onClick={onToggleShowAllWindows}
              className="px-2 py-1 rounded-md xq-btn-secondary text-[0.7rem] cursor-pointer disabled:opacity-50"
            >
              {showAllWindows ? '精简列表' : `显示全部 (+${hiddenCount})`}
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-50"
            title="刷新并自动识别棋盘窗口"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            <span>{loading ? '识别中…' : '刷新'}</span>
          </button>
        </div>
      </div>

      {(probeHint || !selectedSpec) && (
        <div className="text-[0.7rem] xq-text-muted leading-snug">
          {probeHint || '点选棋盘窗口，或点「刷新」'}
        </div>
      )}

      <div className="max-h-44 overflow-y-auto xq-scrollbar space-y-1 pr-0.5">
        {!targets || targets.windows.length === 0 ? (
          <div className="p-3 rounded-lg border xq-border text-xs xq-text-muted text-center">
            {loading
              ? '正在枚举窗口…'
              : targets && targets.monitors.length > 0
                ? '未发现外部窗口，可打开象棋软件后刷新，或使用下方全屏采集'
                : '未发现外部窗口，请打开象棋软件后点「刷新」'}
          </div>
        ) : (
          targets.windows.map(({ window: w, boardScore, requiresElevation }) => {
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
                  {requiresElevation && (
                    <span
                      className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] text-[0.65rem] flex items-center gap-0.5"
                      title="该窗口以管理员权限运行，自动走棋需以管理员身份重启象棋X"
                    >
                      <ShieldAlert className="w-3 h-3" />
                      <span>需管理员</span>
                    </span>
                  )}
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

      {/* 全屏采集收进折叠项 */}
      {targets && targets.monitors.length > 0 && (
        <details className="space-y-1.5 pt-0.5">
          <summary className="text-[0.7rem] xq-text-muted cursor-pointer list-none flex items-center gap-1 hover:text-[var(--xq-text-secondary)]">
            <Monitor className="w-3 h-3" />
            <span>使用全屏采集（找不到窗口时）</span>
          </summary>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
            {targets.monitors.map((m) => {
              const active = isSelected('monitor', m.id);
              return (
                <button
                  key={`mon-${m.id}`}
                  type="button"
                  onClick={() => onSelect({ kind: 'monitor', value: m.id }, `全屏：${m.name}`)}
                  className={`px-2.5 py-1.5 rounded-lg border text-left text-xs flex items-center gap-2 cursor-pointer ${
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
    </div>
  );
};
