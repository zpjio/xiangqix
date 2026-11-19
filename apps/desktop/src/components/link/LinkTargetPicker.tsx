import React from 'react';
import { Monitor, RefreshCw, Search, Sparkles, AppWindow, FolderOpen } from 'lucide-react';
import type { SourceSpecDto, TargetsListDto } from '../../types/link';

export interface LinkTargetPickerProps {
  targets: TargetsListDto | null;
  loading: boolean;
  selectedSpec: SourceSpecDto | null;
  replayPath: string;
  onChangeReplayPath: (path: string) => void;
  onSelect: (spec: SourceSpecDto, label: string) => void;
  onRefresh: (probeBoards: boolean) => void;
}

export const LinkTargetPicker: React.FC<LinkTargetPickerProps> = ({
  targets,
  loading,
  selectedSpec,
  replayPath,
  onChangeReplayPath,
  onSelect,
  onRefresh,
}) => {
  const isSelected = (kind: SourceSpecDto['kind'], val: number | string) =>
    selectedSpec?.kind === kind && selectedSpec.value === val;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium xq-text-secondary">选择采集目标（窗口或全屏）</span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={loading}
            onClick={() => onRefresh(true)}
            className="px-2 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-50"
          >
            <Search className="w-3 h-3" />
            <span>自动识窗</span>
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => onRefresh(false)}
            className="px-2 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            <span>刷新</span>
          </button>
        </div>
      </div>

      {/* 显示器全屏列表 */}
      {targets && targets.monitors.length > 0 && (
        <div className="space-y-1">
          <div className="text-[0.7rem] xq-text-muted">
            全屏监视（观棋/辅助）；自动走棋需改选具体应用窗口以校验前台
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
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
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 窗口列表 */}
      <div className="space-y-1">
        <div className="text-[0.7rem] xq-text-muted">应用窗口</div>
        <div className="max-h-40 overflow-y-auto xq-scrollbar space-y-1 pr-0.5">
          {!targets || targets.windows.length === 0 ? (
            <div className="p-3 rounded-lg border xq-border text-xs xq-text-muted text-center">
              {loading ? '正在枚举桌面窗口…' : '未发现符合尺寸的外部窗口（可尝试「全屏监视模式」）'}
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
                  {(isRec || boardScore !== null) && (
                    <span className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] text-[0.6875rem] flex items-center gap-1 shrink-0">
                      <Sparkles className="w-3 h-3" />
                      <span>{isRec ? '推荐棋盘' : `棋盘 ${Math.round(boardScore ?? 0)}`}</span>
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* 本地图片序列回放测试入口 */}
      <div className="flex items-center gap-2 pt-1">
        <FolderOpen className="w-3.5 h-3.5 xq-text-muted shrink-0" />
        <input
          type="text"
          value={replayPath}
          onChange={(e) => onChangeReplayPath(e.target.value)}
          placeholder="可选：输入本地截图目录或图片路径用于离线回放"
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
