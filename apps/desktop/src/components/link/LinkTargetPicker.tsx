import React, { useEffect, useMemo, useState } from 'react';
import {
  AppWindow,
  Camera,
  CheckCircle2,
  Lock,
  Monitor,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type { SourceSpecDto, TargetsListDto } from '../../types/link';

type WindowCandidate = TargetsListDto['windows'][number];
type SourceTab = 'window' | 'monitor' | 'camera';

export interface LinkTargetPickerProps {
  targets: TargetsListDto | null;
  loading: boolean;
  selectedSpec: SourceSpecDto | null;
  stickyWindowId?: number | null;
  stickyTargetLabel?: string | null;
  probeHint: string | null;
  onSelect: (spec: SourceSpecDto, label: string) => void;
  onClearSelection?: () => void;
  onRefresh: () => void;
  onOpenCameraPermission?: () => void;
  canLinkCamera?: boolean;
  className?: string;
}

export const LinkTargetPicker: React.FC<LinkTargetPickerProps> = ({
  targets,
  loading,
  selectedSpec,
  stickyWindowId = null,
  stickyTargetLabel = null,
  probeHint,
  onSelect,
  onClearSelection,
  onRefresh,
  onOpenCameraPermission,
  canLinkCamera = true,
  className = '',
}) => {
  const [sourceTab, setSourceTab] = useState<SourceTab>(selectedSpec?.kind ?? 'window');

  useEffect(() => {
    if (selectedSpec?.kind) {
      setSourceTab(selectedSpec.kind);
    }
  }, [selectedSpec?.kind]);

  const isSelected = (kind: 'window' | 'monitor', val: number) =>
    selectedSpec?.kind === kind && selectedSpec.value === val;
  const isCameraSelected = (deviceIndex: number) =>
    selectedSpec?.kind === 'camera' && selectedSpec.value.deviceIndex === deviceIndex;
  const monitors = targets?.monitors ?? [];
  const cameras = targets?.cameras ?? [];
  const cameraPermDenied = targets?.permissions?.camera === 'denied';

  const { recommendedWindows, otherWindows } = useMemo(() => {
    if (!targets) {
      return { recommendedWindows: [] as WindowCandidate[], otherWindows: [] as WindowCandidate[] };
    }
    const rec: WindowCandidate[] = [];
    const rest: WindowCandidate[] = [];
    for (const item of targets.windows) {
      if (
        item.window.id === targets.recommendedWindowId ||
        (item.boardScore != null && item.boardScore >= 0.35)
      ) {
        rec.push(item);
      } else {
        rest.push(item);
      }
    }
    const matchesSticky = (item: WindowCandidate) =>
      (stickyWindowId != null && item.window.id === stickyWindowId) ||
      Boolean(stickyTargetLabel && item.window.title === stickyTargetLabel);

    rec.sort((a, b) => {
      const aSticky = matchesSticky(a);
      const bSticky = matchesSticky(b);
      if (aSticky !== bSticky) return aSticky ? -1 : 1;
      if (a.window.id === targets.recommendedWindowId) return -1;
      if (b.window.id === targets.recommendedWindowId) return 1;
      return (b.boardScore ?? 0) - (a.boardScore ?? 0);
    });

    const stickyIdx = rest.findIndex(matchesSticky);
    if (stickyIdx > 0) {
      const [stickyItem] = rest.splice(stickyIdx, 1);
      rest.unshift(stickyItem!);
    }
    if (selectedSpec?.kind === 'window') {
      const selIdx = rest.findIndex((item) => item.window.id === selectedSpec.value);
      if (selIdx > 0) {
        const [selItem] = rest.splice(selIdx, 1);
        rest.unshift(selItem!);
      }
    }
    return { recommendedWindows: rec, otherWindows: rest };
  }, [targets, selectedSpec, stickyWindowId, stickyTargetLabel]);

  const renderWindowCard = ({
    window: w,
    boardScore,
    requiresElevation,
    thumbnailBase64,
  }: WindowCandidate) => {
    const active = isSelected('window', w.id);
    const isRec = targets?.recommendedWindowId === w.id;
    const hasBoard = isRec || (boardScore !== null && boardScore >= 0.35);
    const isSticky =
      !hasBoard &&
      ((stickyWindowId != null && w.id === stickyWindowId) ||
        Boolean(stickyTargetLabel && w.title === stickyTargetLabel));
    return (
      <button
        key={`win-${w.id}`}
        type="button"
        onClick={() => onSelect({ kind: 'window', value: w.id }, w.title)}
        className={`w-full p-2 rounded-xl border text-left text-xs flex flex-col gap-1.5 transition-all cursor-pointer overflow-hidden ${
          active
            ? 'xq-btn-option-active ring-1 ring-[var(--xq-accent-gold)]/45'
            : 'xq-btn-option hover:border-[var(--xq-accent-gold)]/40'
        }`}
      >
        <div className="relative aspect-[16/10] w-full rounded-lg overflow-hidden bg-[var(--xq-bg-canvas)] border xq-border flex items-center justify-center">
          {thumbnailBase64 ? (
            <img
              src={`data:image/jpeg;base64,${thumbnailBase64}`}
              alt={w.title}
              className="w-full h-full object-cover select-none"
              draggable={false}
            />
          ) : (
            <div className="flex flex-col items-center justify-center gap-1 xq-text-muted px-2 text-center">
              <AppWindow className="w-5 h-5 opacity-55" />
              <span className="text-[0.64rem] opacity-80">暂无画面预览</span>
            </div>
          )}

          <div className="absolute top-1.5 left-1.5 flex items-center gap-1 flex-wrap max-w-[calc(100%-2rem)]">
            {hasBoard && (
              <span className="px-1.5 py-0.5 rounded-md bg-black/70 backdrop-blur-xs text-[var(--xq-accent-jade)] text-[0.65rem] font-medium flex items-center gap-0.5 shadow-xs">
                <Sparkles className="w-2.5 h-2.5 shrink-0" />
                <span>{isRec ? '推荐 · 棋盘' : '已识别棋盘'}</span>
              </span>
            )}
            {isSticky && (
              <span className="px-1.5 py-0.5 rounded-md bg-black/70 backdrop-blur-xs text-[var(--xq-accent-gold)] text-[0.65rem] font-medium shadow-xs">
                上次使用
              </span>
            )}
            {requiresElevation && (
              <span
                className="px-1.5 py-0.5 rounded-md bg-black/75 backdrop-blur-xs text-[var(--xq-accent-gold)] text-[0.65rem] flex items-center gap-0.5 shadow-xs"
                title="该窗口以管理员权限运行，自动走棋需以管理员身份重启象棋X"
              >
                <ShieldAlert className="w-2.5 h-2.5 shrink-0" />
                <span>需管理员</span>
              </span>
            )}
          </div>

          {active && (
            <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-black/75 backdrop-blur-xs flex items-center justify-center text-[var(--xq-accent-jade)] shadow-xs">
              <CheckCircle2 className="w-3.5 h-3.5" />
            </span>
          )}
        </div>

        <div className="w-full min-w-0 px-0.5">
          <div className="truncate font-medium text-[0.76rem] leading-tight" title={w.title}>
            {w.title}
          </div>
          <div
            className="text-[0.66rem] xq-text-muted truncate mt-0.5"
            title={`${w.appName} (${Math.round(w.bounds.width)}×${Math.round(w.bounds.height)})`}
          >
            {w.appName}
          </div>
        </div>
      </button>
    );
  };

  const hasBothGroups = recommendedWindows.length > 0 && otherWindows.length > 0;

  return (
    <div className={`flex flex-col min-h-0 space-y-2 ${className}`}>
      {/* 顶部来源切换：窗口 | 整屏 | 摄像头 + 重新扫描 */}
      <div className="flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--xq-bg-subtle)] border xq-border shrink-0">
            <button
              type="button"
              onClick={() => setSourceTab('window')}
              className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
                sourceTab === 'window'
                  ? 'bg-[var(--xq-bg-surface)] text-[var(--xq-accent-gold)] shadow-xs'
                  : 'xq-text-muted hover:text-[var(--xq-text-primary)]'
              }`}
            >
              <AppWindow className="w-3.5 h-3.5" />
              <span>窗口</span>
            </button>
            {monitors.length > 0 && (
              <button
                type="button"
                onClick={() => setSourceTab('monitor')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  sourceTab === 'monitor'
                    ? 'bg-[var(--xq-bg-surface)] text-[var(--xq-accent-gold)] shadow-xs'
                    : 'xq-text-muted hover:text-[var(--xq-text-primary)]'
                }`}
              >
                <Monitor className="w-3.5 h-3.5" />
                <span>整屏</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setSourceTab('camera')}
              className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
                sourceTab === 'camera'
                  ? 'bg-[var(--xq-bg-surface)] text-[var(--xq-accent-gold)] shadow-xs'
                  : 'xq-text-muted hover:text-[var(--xq-text-primary)]'
              }`}
            >
              <Camera className="w-3.5 h-3.5" />
              <span>摄像头</span>
              {cameras.length > 0 && (
                <span className="text-[0.65rem] opacity-75">({cameras.length})</span>
              )}
              {!canLinkCamera && (
                <Lock className="w-2.5 h-2.5 text-[var(--xq-accent-gold)] shrink-0" />
              )}
            </button>
          </div>
          {sourceTab === 'window' && (probeHint || !selectedSpec) && (
            <span className="text-[0.7rem] xq-text-muted truncate" title={probeHint ?? undefined}>
              {probeHint || '点选要连线的窗口'}
            </span>
          )}
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={onRefresh}
          className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-50 shrink-0"
          title="重新扫描当前活跃窗口、屏幕与摄像头"
        >
          <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
          <span>{loading ? '扫描中…' : '重新扫描'}</span>
        </button>
      </div>

      {/* 主选择区域 */}
      <div className="flex-1 min-h-0 overflow-y-auto xq-scrollbar space-y-2 pr-0.5">
        {sourceTab === 'window' && (
          <>
            {!targets || targets.windows.length === 0 ? (
              <div className="p-5 rounded-lg border xq-border text-xs xq-text-muted text-center">
                {loading
                  ? '正在枚举窗口并探测棋盘…'
                  : monitors.length > 0
                    ? '未发现活跃窗口，请先打开象棋软件后点击「重新扫描」，或切换上方「整屏」观棋'
                    : '未发现活跃窗口，请先打开象棋软件后点击「重新扫描」'}
              </div>
            ) : (
              <>
                {recommendedWindows.length > 0 && (
                  <div className="space-y-1.5">
                    {hasBothGroups && (
                      <div className="text-[0.68rem] font-medium text-[var(--xq-accent-jade)] px-0.5">
                        已识别棋盘（{recommendedWindows.length}）
                      </div>
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {recommendedWindows.map(renderWindowCard)}
                    </div>
                  </div>
                )}
                {otherWindows.length > 0 && (
                  <div className="space-y-1.5">
                    {hasBothGroups && (
                      <div className="text-[0.68rem] font-medium xq-text-muted px-0.5 pt-1">
                        其他窗口（{otherWindows.length}）
                      </div>
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {otherWindows.map(renderWindowCard)}
                    </div>
                  </div>
                )}
              </>
            )}
          </>
        )}

        {sourceTab === 'monitor' && (
          <div className="space-y-2">
            <div className="text-[0.7rem] xq-text-muted px-0.5">
              整屏采集仅支持观棋，适合全屏独占或无法单窗捕获的场景。
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {monitors.map((m) => {
                const active = isSelected('monitor', m.id);
                return (
                  <button
                    key={`mon-${m.id}`}
                    type="button"
                    onClick={() => {
                      if (active && onClearSelection) {
                        onClearSelection();
                      } else {
                        onSelect({ kind: 'monitor', value: m.id }, `全屏：${m.name}`);
                      }
                    }}
                    title={active ? '再次点击取消选择' : undefined}
                    className={`px-3 py-2.5 rounded-xl border text-left text-xs flex items-center gap-2.5 cursor-pointer ${
                      active
                        ? 'xq-btn-option-active ring-1 ring-[var(--xq-accent-gold)]/45'
                        : 'xq-btn-option hover:border-[var(--xq-accent-gold)]/40'
                    }`}
                  >
                    {active ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-[var(--xq-accent-jade)]" />
                    ) : (
                      <Monitor className="w-4 h-4 shrink-0 text-[var(--xq-accent-gold)]" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{m.name}</div>
                      <div className="text-[0.6875rem] xq-text-muted mt-0.5">
                        缩放 {m.dpiScale.toFixed(1)}x {m.isPrimary ? '· 主屏' : ''}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {sourceTab === 'camera' && (
          <div className="space-y-2">
            <div className="text-[0.7rem] xq-text-muted px-0.5">
              俯拍实体棋盘，仅支持观棋（支持 USB、iPhone 连续互通相机或虚拟摄像头）。
            </div>
            {cameraPermDenied && (
              <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/10 text-[0.7rem]">
                <span className="text-[var(--xq-accent-gold)]">
                  未授予摄像头权限，开启后自动刷新设备列表
                </span>
                {onOpenCameraPermission && (
                  <button
                    type="button"
                    onClick={onOpenCameraPermission}
                    className="px-2 py-0.5 rounded xq-btn-secondary text-[0.68rem] shrink-0 cursor-pointer"
                  >
                    摄像头设置
                  </button>
                )}
              </div>
            )}
            {cameras.length === 0 ? (
              <div className="p-4 rounded-lg border xq-border text-xs xq-text-muted text-center">
                {targets?.cameraUnavailableReason || '未检测到摄像头，连接后点击上方「重新扫描」'}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {cameras.map((cam) => {
                  const active = isCameraSelected(cam.deviceIndex);
                  return (
                    <button
                      key={`cam-${cam.deviceIndex}`}
                      type="button"
                      onClick={() => {
                        if (active && onClearSelection) {
                          onClearSelection();
                        } else {
                          onSelect(
                            {
                              kind: 'camera',
                              value: { deviceIndex: cam.deviceIndex, width: 1280, height: 720 },
                            },
                            `摄像头：${cam.name}`,
                          );
                        }
                      }}
                      title={active ? '再次点击取消连接摄像头' : undefined}
                      className={`px-3 py-2.5 rounded-xl border text-left text-xs flex items-center gap-2.5 cursor-pointer ${
                        active
                          ? 'xq-btn-option-active ring-1 ring-[var(--xq-accent-gold)]/45'
                          : 'xq-btn-option hover:border-[var(--xq-accent-gold)]/40'
                      }`}
                    >
                      {active ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0 text-[var(--xq-accent-jade)]" />
                      ) : (
                        <Camera className="w-4 h-4 shrink-0 text-[var(--xq-accent-gold)]" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{cam.name}</div>
                        <div className="text-[0.6875rem] xq-text-muted mt-0.5">
                          {cam.isContinuityOrVirtual ? '连续互通 / 虚拟摄像头' : '系统摄像头'}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
