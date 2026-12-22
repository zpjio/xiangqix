import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Eye,
  FileArchive,
  Layers,
  Lock,
  RefreshCw,
  Sliders,
  Sparkles,
  Zap,
} from 'lucide-react';
import {
  linkExportProfileZip,
  linkImportProfileZip,
  modelInstall,
  modelSetActive,
} from '../../linkBridge';
import type { SyncStudyStrength } from '../../types/xiangqi';
import type {
  BookSummaryDto,
  LinkConfig,
  LinkMode,
  ModelCatalogItemDto,
  ModelInstallProgressDto,
  MoveGesture,
  ProfileSummaryDto,
  RecognitionMode,
  StylePreset,
} from '../../types/link';
import { FieldHint } from '../FieldHint';
import { ThemeSelect } from '../ThemeSelect';

/** Derive a concise user-facing pack version (e.g. v2.0) from internal model entries. */
function inferVisionPackVersion(models: ModelCatalogItemDto[]): string {
  let maxMajor = 0;
  let maxMinor = 0;
  for (const m of models) {
    const match = `${m.id} ${m.name}`.match(/\bv(\d+)(?:\.(\d+))?\b/i);
    if (match) {
      const major = Number(match[1]);
      const minor = match[2] ? Number(match[2]) : 0;
      if (major > maxMajor || (major === maxMajor && minor > maxMinor)) {
        maxMajor = major;
        maxMinor = minor;
      }
    }
  }
  return maxMajor > 0 ? `v${maxMajor}.${maxMinor}` : 'v1.0';
}

function formatModelSize(size: number): string {
  if (size >= 1024 * 1024) {
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (size > 0) {
    return `${Math.max(1, Math.round(size / 1024))} KB`;
  }
  return '—';
}

function getModelDownloadBtnState(
  progress: ModelInstallProgressDto | undefined,
  isBusy: boolean,
): { busy: boolean; label: string; pct: number | null } {
  const phase = progress?.phase;
  const active = Boolean(isBusy || (phase && phase !== 'ready' && phase !== 'done' && phase !== 'error'));
  if (!active) {
    return { busy: false, label: '下载', pct: null };
  }
  if (phase === 'manifest') {
    return { busy: true, label: '准备中…', pct: null };
  }
  if (phase === 'verify') {
    return { busy: true, label: '校验中…', pct: null };
  }
  if (phase === 'load_verify') {
    return { busy: true, label: '验证中…', pct: null };
  }
  if (phase === 'download' && progress && progress.total > 0) {
    const pct = Math.min(100, Math.max(0, Math.round((progress.loaded / progress.total) * 100)));
    return { busy: true, label: `下载中 ${pct}%`, pct };
  }
  return { busy: true, label: '下载中…', pct: null };
}

export const ToggleSwitch: React.FC<{
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
}> = ({ checked, disabled = false, onChange, ariaLabel }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    disabled={disabled}
    onClick={() => {
      if (!disabled) onChange(!checked);
    }}
    className={`relative inline-flex h-4 w-7.5 shrink-0 items-center rounded-full border transition-colors ${
      disabled ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer'
    } ${
      checked
        ? 'bg-[var(--xq-accent-jade)] border-[var(--xq-accent-jade)]'
        : 'bg-[var(--xq-bg-canvas)] xq-border'
    }`}
  >
    <span
      className={`inline-block h-3 w-3 rounded-full bg-white shadow-sm transition-transform ${
        checked ? 'translate-x-3.5' : 'translate-x-0.5'
      }`}
    />
  </button>
);

const FieldLabel: React.FC<{
  children: React.ReactNode;
  hint?: string;
  className?: string;
}> = ({ children, hint, className = '' }) => (
  <span className={`text-[0.7rem] xq-text-muted flex items-center gap-1 ${className}`}>
    <span>{children}</span>
    {hint ? <FieldHint text={hint} /> : null}
  </span>
);

export interface LinkModePickerProps {
  mode: LinkMode;
  canLinkObserve: boolean;
  canLinkAutoPlay: boolean;
  autoPlayDisabledReason?: string;
  onSelectMode: (mode: LinkMode) => Promise<void>;
  onRequireAccount: () => void;
}

export const LinkModePicker: React.FC<LinkModePickerProps> = ({
  mode,
  canLinkObserve,
  canLinkAutoPlay,
  autoPlayDisabledReason,
  onSelectMode,
  onRequireAccount,
}) => {
  const modeOptions: {
    id: LinkMode;
    label: string;
    desc: string;
    locked: boolean;
    lockHint: string;
    icon: React.ReactNode;
  }[] = [
    {
      id: 'observe',
      label: '观棋分析',
      desc: '同步棋谱与实时预算，不控鼠标',
      locked: !canLinkObserve,
      lockHint: '登录后可用',
      icon: <Eye className="w-3.5 h-3.5 shrink-0" />,
    },
    {
      id: 'auto_play',
      label: '自动走棋',
      desc: '识别局面并自动替我方落子',
      locked: !canLinkAutoPlay,
      lockHint: canLinkObserve ? '付费会员可用' : '登录升级后可用',
      icon: <Zap className="w-3.5 h-3.5 shrink-0" />,
    },
  ];

  return (
    <div className="space-y-1.5 shrink-0">
      <div className="text-xs font-semibold xq-text-primary">连线模式</div>
      <div className="grid grid-cols-2 gap-2">
        {modeOptions.map((opt) => {
          const disabledBySource = opt.id === 'auto_play' && Boolean(autoPlayDisabledReason);
          const effectiveMode: LinkMode = autoPlayDisabledReason ? 'observe' : mode;
          const active =
            effectiveMode === opt.id || (opt.id === 'observe' && effectiveMode === 'assist');
          return (
            <button
              key={opt.id}
              type="button"
              disabled={disabledBySource}
              onClick={() => {
                if (disabledBySource) return;
                if (opt.locked) {
                  onRequireAccount();
                  return;
                }
                void onSelectMode(opt.id);
              }}
              className={`px-3 py-2 rounded-lg border text-left transition-colors ${
                disabledBySource ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
              } ${active ? 'xq-btn-option-active' : 'xq-btn-option'} ${
                opt.locked && !disabledBySource ? 'opacity-75' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <div className="text-xs font-semibold flex items-center gap-1.5">
                  {opt.locked && !disabledBySource ? (
                    <Lock className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                  ) : (
                    opt.icon
                  )}
                  <span>{opt.label}</span>
                </div>
                {active && (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[var(--xq-accent-jade)] shrink-0" />
                )}
              </div>
              <div className="text-[0.6875rem] xq-text-muted truncate mt-0.5">
                {disabledBySource
                  ? autoPlayDisabledReason
                  : opt.locked
                    ? opt.lockHint
                    : opt.desc}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};

export interface LinkQuickSettingsProps {
  config: LinkConfig;
  observeOnly?: boolean;
  onChangeConfig: (next: LinkConfig) => Promise<void>;
  syncStudyStrength?: SyncStudyStrength;
  onChangeSyncStudyStrength?: (strength: SyncStudyStrength) => void;
  onStatus: (msg: string) => void;
}

export const LinkQuickSettings: React.FC<LinkQuickSettingsProps> = ({
  config,
  observeOnly = false,
  onChangeConfig,
  syncStudyStrength = 'standard',
  onChangeSyncStudyStrength,
  onStatus,
}) => {
  const showAutoPlayStyle = !observeOnly && config.mode === 'auto_play';
  const effectiveStudyAnalysis =
    config.syncBoard && (config.syncStudyAnalysis ?? config.mode !== 'auto_play');

  const patchConfig = (patch: Partial<LinkConfig>) => {
    void onChangeConfig({ ...config, ...patch }).catch((e) => {
      onStatus(`保存设置失败：${String(e)}`);
    });
  };

  const patchAdvanced = (patch: Partial<LinkConfig['advanced']>) => {
    void onChangeConfig({
      ...config,
      advanced: { ...config.advanced, ...patch },
    }).catch((e) => {
      onStatus(`保存高级设置失败：${String(e)}`);
    });
  };

  const styleOptions: { id: StylePreset; label: string; hint: string }[] = [
    { id: 'fast', label: '偏快', hint: '单步上限 3.5s · 适合快棋抢时间' },
    { id: 'balanced', label: '适中', hint: '单步上限 7.5s · 速度与棋力均衡' },
    { id: 'calm', label: '偏慢', hint: '单步上限 14s · 思考更深、棋力更强' },
  ];
  const activeStyleHint =
    styleOptions.find((opt) => opt.id === config.style)?.hint ?? styleOptions[1].hint;

  const strengthOptions: Array<{ id: SyncStudyStrength; label: string }> = [
    { id: 'fast', label: '快速' },
    { id: 'standard', label: '标准' },
    { id: 'deep', label: '深度' },
  ];

  return (
    <div className="rounded-lg border xq-border bg-[var(--xq-bg-surface)] p-3 space-y-2.5 text-xs">
      <div className="text-xs font-semibold xq-text-primary">常用选项</div>

      {showAutoPlayStyle && (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="xq-text-secondary inline-flex items-center gap-1 shrink-0">
              <span>走子速度</span>
              <FieldHint
                align="left"
                text="同时决定引擎单步思考时间上限：偏快 ≤3.5s、适中 ≤7.5s、偏慢 ≤14s。"
              />
            </span>
            <div className="grid grid-cols-3 gap-1 w-40">
              {styleOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => patchConfig({ style: opt.id })}
                  className={`px-2 py-1 rounded border text-[0.7rem] text-center cursor-pointer ${
                    config.style === opt.id ? 'xq-btn-option-active' : 'xq-btn-option'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <div className="text-[0.68rem] xq-text-muted leading-snug">{activeStyleHint}</div>
        </div>
      )}

      <div className="space-y-2 pt-0.5">
        <div className="flex items-center justify-between gap-2">
          <span className="xq-text-primary">同步主棋盘</span>
          <ToggleSwitch
            checked={config.syncBoard}
            ariaLabel="同步主棋盘"
            onChange={(checked) => patchConfig({ syncBoard: checked })}
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className={config.syncBoard ? 'xq-text-primary' : 'xq-text-muted opacity-60'}>
            同步拆棋分析
            <span className="ml-1.5 text-[0.66rem] xq-text-muted font-normal">
              观棋默认开 · 自动默认关
            </span>
          </span>
          <ToggleSwitch
            checked={effectiveStudyAnalysis}
            disabled={!config.syncBoard}
            ariaLabel="同步拆棋分析"
            onChange={(checked) => {
              const autoDefault = config.mode !== 'auto_play';
              const next = checked === autoDefault ? null : checked;
              patchConfig({ syncStudyAnalysis: next });
            }}
          />
        </div>

        {effectiveStudyAnalysis && onChangeSyncStudyStrength && (
          <div className="flex items-center justify-between gap-2">
            <span className="xq-text-secondary shrink-0">分析强度</span>
            <div className="grid grid-cols-3 gap-1 w-40">
              {strengthOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeSyncStudyStrength(opt.id)}
                  className={`px-2 py-0.5 rounded border text-[0.7rem] text-center cursor-pointer ${
                    syncStudyStrength === opt.id ? 'xq-btn-option-active' : 'xq-btn-option'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {showAutoPlayStyle && (
          <div className="flex items-center justify-between gap-2">
            <span className="xq-text-primary inline-flex items-center gap-1">
              <span>新局自动续走</span>
              <FieldHint text="默认关闭（终局后暂停）。开启后检测到外部新局自动继续，不自动点外部按钮。" />
            </span>
            <ToggleSwitch
              checked={config.advanced.autoContinueNewGame}
              ariaLabel="新局自动续走"
              onChange={(checked) => patchAdvanced({ autoContinueNewGame: checked })}
            />
          </div>
        )}
      </div>
    </div>
  );
};

export interface LinkAdvancedSettingsProps {
  config: LinkConfig;
  models: ModelCatalogItemDto[];
  books?: BookSummaryDto[];
  profiles: ProfileSummaryDto[];
  selectedProfileId: string | null;
  onSelectProfileId: (profileId: string | null) => void;
  modelProgressMap: Record<string, ModelInstallProgressDto>;
  onChangeConfig: (next: LinkConfig) => Promise<void>;
  onRefreshModels: (remote: boolean) => Promise<void>;
  onRefreshBooks?: () => Promise<void>;
  onRefreshProfiles: () => Promise<void>;
  onStatus: (msg: string) => void;
}

export const LinkAdvancedSettings: React.FC<LinkAdvancedSettingsProps> = ({
  config,
  models,
  books: _books,
  profiles,
  selectedProfileId,
  onSelectProfileId,
  modelProgressMap,
  onChangeConfig,
  onRefreshModels,
  onRefreshBooks: _onRefreshBooks,
  onRefreshProfiles,
  onStatus,
}) => {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [checkingModels, setCheckingModels] = useState(false);
  const [batchModelBusy, setBatchModelBusy] = useState<null | 'install' | 'enable'>(null);
  const [batchProgressText, setBatchProgressText] = useState<string | null>(null);
  const [bookMaxPlyDraft, setBookMaxPlyDraft] = useState(String(config.advanced.bookMaxPly));
  const [baseSecDraft, setBaseSecDraft] = useState(
    String(Math.round(config.advanced.timeControl.baseMs / 1000)),
  );
  const [incSecDraft, setIncSecDraft] = useState(
    String(Math.round(config.advanced.timeControl.incrementMs / 1000)),
  );

  useEffect(() => {
    setBookMaxPlyDraft(String(config.advanced.bookMaxPly));
  }, [config.advanced.bookMaxPly]);
  useEffect(() => {
    setBaseSecDraft(String(Math.round(config.advanced.timeControl.baseMs / 1000)));
  }, [config.advanced.timeControl.baseMs]);
  useEffect(() => {
    setIncSecDraft(String(Math.round(config.advanced.timeControl.incrementMs / 1000)));
  }, [config.advanced.timeControl.incrementMs]);

  const isAutoPlay = config.mode === 'auto_play';

  const patchConfig = (patch: Partial<LinkConfig>) => {
    void onChangeConfig({ ...config, ...patch }).catch((e) => {
      onStatus(`保存设置失败：${String(e)}`);
    });
  };

  const patchAdvanced = (patch: Partial<LinkConfig['advanced']>) => {
    void onChangeConfig({
      ...config,
      advanced: { ...config.advanced, ...patch },
    }).catch((e) => {
      onStatus(`保存高级设置失败：${String(e)}`);
    });
  };

  const commitBookMaxPly = () => {
    const parsed = Number(bookMaxPlyDraft.trim());
    const next = Number.isFinite(parsed)
      ? Math.max(0, Math.min(60, Math.round(parsed)))
      : config.advanced.bookMaxPly;
    setBookMaxPlyDraft(String(next));
    if (next !== config.advanced.bookMaxPly) {
      patchAdvanced({ bookMaxPly: next });
    }
  };

  const commitBaseSec = () => {
    const parsed = Number(baseSecDraft.trim());
    const nextMs = (Number.isFinite(parsed) && parsed >= 10 ? Math.round(parsed) : 600) * 1000;
    setBaseSecDraft(String(Math.round(nextMs / 1000)));
    if (nextMs !== config.advanced.timeControl.baseMs) {
      patchAdvanced({
        timeControl: { ...config.advanced.timeControl, baseMs: nextMs },
      });
    }
  };

  const commitIncSec = () => {
    const parsed = Number(incSecDraft.trim());
    const nextMs = (Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : 0) * 1000;
    setIncSecDraft(String(Math.round(nextMs / 1000)));
    if (nextMs !== config.advanced.timeControl.incrementMs) {
      patchAdvanced({
        timeControl: { ...config.advanced.timeControl, incrementMs: nextMs },
      });
    }
  };

  const recOptions: { id: RecognitionMode; label: string }[] = [
    { id: 'auto', label: '自动（推荐）' },
    { id: 'template_only', label: '仅模板' },
    { id: 'ai_enhanced', label: 'AI 增强' },
  ];

  const totalModels = models.length;
  const installedModels = models.filter((m) => m.installed);
  const activeModels = models.filter((m) => m.installed && m.active);
  const missingModels = models.filter((m) => !m.installed);
  const inactiveInstalledModels = models.filter((m) => m.installed && !m.active);
  const totalModelSize = models.reduce((sum, m) => sum + (m.size || 0), 0);
  const visionPackVersion = inferVisionPackVersion(models);
  const allModelsReady = totalModels > 0 && activeModels.length === totalModels;
  const allModelsInstalled = totalModels > 0 && installedModels.length === totalModels;
  const needsAiPackWarning = config.recognition === 'ai_enhanced' && !allModelsReady;

  const activeDownloadingModel = models.find((m) =>
    getModelDownloadBtnState(modelProgressMap[m.id], busyAction === m.id).busy,
  );
  const activeDownloadProgress = activeDownloadingModel
    ? modelProgressMap[activeDownloadingModel.id]
    : undefined;
  const activeDownloadState = activeDownloadingModel
    ? getModelDownloadBtnState(activeDownloadProgress, busyAction === activeDownloadingModel.id)
    : null;
  const anyModelBusy = Boolean(batchModelBusy || busyAction || activeDownloadState?.busy);

  const handleCheckModelUpdates = async () => {
    setCheckingModels(true);
    try {
      await onRefreshModels(true);
    } catch (e) {
      onStatus(`检查模型更新失败：${String(e)}`);
    } finally {
      setCheckingModels(false);
    }
  };

  const handleInstallAllMissing = async () => {
    if (missingModels.length === 0) return;
    setBatchModelBusy('install');
    try {
      for (let i = 0; i < missingModels.length; i += 1) {
        const m = missingModels[i];
        setBusyAction(m.id);
        setBatchProgressText(
          missingModels.length > 1 ? `安装中 (${i + 1}/${missingModels.length})` : '安装中…',
        );
        await modelInstall(m.id);
      }
      onStatus('AI 视觉识别包安装完成');
      await onRefreshModels(false);
    } catch (e) {
      onStatus(`安装失败：${String(e)}`);
    } finally {
      setBusyAction(null);
      setBatchModelBusy(null);
      setBatchProgressText(null);
    }
  };

  const handleEnableAllInstalled = async () => {
    if (inactiveInstalledModels.length === 0) return;
    setBatchModelBusy('enable');
    try {
      for (const m of inactiveInstalledModels) {
        setBusyAction(m.id);
        await modelSetActive(m.id, true);
      }
      onStatus('已启用全部 AI 视觉组件');
      await onRefreshModels(false);
    } catch (e) {
      onStatus(`启用失败：${String(e)}`);
    } finally {
      setBusyAction(null);
      setBatchModelBusy(null);
    }
  };


  return (
    <div className="space-y-4 text-xs">
      {/* 卡片 A：棋盘视觉识别 */}
      <section className="rounded-xl border xq-border bg-[var(--xq-bg-surface)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
            <h3 className="text-xs font-semibold xq-text-primary">棋盘视觉识别</h3>
            <FieldHint text="开箱即用，AI 视觉包自动后台就绪，兼容深色皮肤、异形棋子与中局直连。" />
          </div>
          <button
            type="button"
            disabled={checkingModels}
            onClick={() => void handleCheckModelUpdates()}
            className="px-2 py-1 rounded-md text-[0.7rem] xq-text-secondary hover:text-[var(--xq-text-primary)] hover:bg-[var(--xq-bg-hover)] inline-flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${checkingModels ? 'animate-spin' : ''}`} />
            <span>{checkingModels ? '检查中…' : '检查更新'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t xq-border">
          <span className="xq-text-secondary">识别方式</span>
          <div className="inline-flex rounded-md border xq-border bg-[var(--xq-bg-canvas)] p-0.5 gap-0.5">
            {recOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => patchConfig({ recognition: opt.id })}
                className={`px-2.5 py-1 rounded text-[0.7rem] cursor-pointer ${
                  config.recognition === opt.id
                    ? 'xq-btn-option-active'
                    : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {totalModels === 0 ? (
          <div className="rounded-lg border xq-border bg-[var(--xq-bg-canvas)] px-3 py-2.5 text-[0.7rem] xq-text-muted">
            当前使用内置模板识别；如需应对深色皮肤、异形棋子或中局直连，请点右上角「检查更新」获取 AI 视觉识别包。
          </div>
        ) : (
          <div
            className={`rounded-lg border bg-[var(--xq-bg-canvas)] px-3 py-2.5 space-y-2 ${
              needsAiPackWarning ? 'border-[var(--xq-accent-gold)]/55' : 'xq-border'
            }`}
          >
            {/* 统一展示单一「AI 视觉识别模型」状态行，隐藏内部多模型拆分与删除入口 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    allModelsReady
                      ? 'bg-[var(--xq-accent-jade)]'
                      : allModelsInstalled || needsAiPackWarning
                        ? 'bg-[var(--xq-accent-gold)]'
                        : 'bg-[var(--xq-text-muted)]/50'
                  }`}
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-medium xq-text-primary">AI 视觉识别模型</span>
                    <span className="text-[0.65rem] px-1.5 py-0.2 rounded bg-[var(--xq-bg-surface)] xq-text-secondary font-mono-tabular">
                      {visionPackVersion}
                    </span>
                    {config.recognition === 'template_only' && allModelsReady && (
                      <span className="text-[0.65rem] px-1.5 py-0.2 rounded bg-[var(--xq-bg-surface)] xq-text-muted">
                        仅模板模式未调用
                      </span>
                    )}
                    {needsAiPackWarning && (
                      <span className="text-[0.65rem] text-[var(--xq-accent-gold)]">
                        AI 增强需先就绪
                      </span>
                    )}
                  </div>
                  <div className="text-[0.68rem] xq-text-muted">
                    {allModelsReady ? (
                      <>
                        <span className="text-[var(--xq-accent-jade)] font-medium">已就绪</span> ·{' '}
                        {formatModelSize(totalModelSize)}
                      </>
                    ) : allModelsInstalled ? (
                      <>
                        <span className="text-[var(--xq-accent-gold)] font-medium">未启用</span> ·{' '}
                        {formatModelSize(totalModelSize)}
                      </>
                    ) : installedModels.length > 0 ? (
                      <>待补全 · 共 {formatModelSize(totalModelSize)}</>
                    ) : (
                      <>未安装 · 约 {formatModelSize(totalModelSize)} · 支持暗色皮肤与中局直连</>
                    )}
                  </div>
                </div>
              </div>

              {(missingModels.length > 0 || inactiveInstalledModels.length > 0) && (
                <div className="flex items-center gap-1.5 shrink-0">
                  {missingModels.length > 0 && (
                    <button
                      type="button"
                      disabled={anyModelBusy}
                      onClick={() => void handleInstallAllMissing()}
                      className="px-2.5 py-1 rounded-md xq-btn-primary text-[0.7rem] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <Download className="w-3 h-3" />
                      <span className="font-mono-tabular">
                        {batchModelBusy === 'install'
                          ? activeDownloadState?.pct != null
                            ? `${batchProgressText ?? '安装中'} ${activeDownloadState.pct}%`
                            : (batchProgressText ?? '安装中…')
                          : installedModels.length > 0
                            ? '补全安装'
                            : '一键安装'}
                      </span>
                    </button>
                  )}
                  {missingModels.length === 0 && inactiveInstalledModels.length > 0 && (
                    <button
                      type="button"
                      disabled={anyModelBusy}
                      onClick={() => void handleEnableAllInstalled()}
                      className="px-2.5 py-1 rounded-md xq-btn-primary text-[0.7rem] cursor-pointer disabled:opacity-50"
                    >
                      {batchModelBusy === 'enable' ? '启用中…' : '一键启用'}
                    </button>
                  )}
                </div>
              )}
            </div>

            {activeDownloadState?.busy && (
              <div className="space-y-1">
                {activeDownloadProgress?.message && (
                  <div className="text-[0.68rem] text-[var(--xq-accent-gold)] truncate">
                    {activeDownloadProgress.message}
                  </div>
                )}
                <div className="h-1.5 w-full rounded-full overflow-hidden bg-[var(--xq-bg-surface)]">
                  <div
                    className={`h-full bg-[var(--xq-accent-gold)] transition-all duration-150 ${
                      activeDownloadState.pct === null ? 'w-1/3 animate-pulse' : ''
                    }`}
                    style={
                      activeDownloadState.pct !== null
                        ? { width: `${activeDownloadState.pct}%` }
                        : undefined
                    }
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 卡片 B：自动走棋策略与时钟参数 */}
      <section className="rounded-xl border xq-border bg-[var(--xq-bg-surface)] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sliders className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
            <h3 className="text-xs font-semibold xq-text-primary">自动走棋策略与时钟</h3>
          </div>
          {!isAutoPlay && (
            <span className="text-[0.68rem] px-2 py-0.5 rounded bg-[var(--xq-bg-canvas)] xq-text-muted">
              切换为「自动走棋」时生效
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t xq-border">
          <div className="space-y-1">
            <FieldLabel>鼠标方式</FieldLabel>
            <ThemeSelect<MoveGesture>
              value={config.advanced.moveGesture}
              options={[
                { value: 'click', label: '点击（先点起子再点落点）' },
                { value: 'drag', label: '拖动（按住棋子拖到落点）' },
              ]}
              onChange={(v) => patchAdvanced({ moveGesture: v })}
              ariaLabel="鼠标方式"
              containerClassName="w-full"
              triggerClassName="px-2.5 py-1.5 text-xs bg-[var(--xq-bg-canvas)]"
            />
          </div>
          <label className="space-y-1">
            <FieldLabel hint="前多少手优先查开局库，常见 16～24；填 0 表示不使用">
              开局库手数
            </FieldLabel>
            <input
              type="number"
              min={0}
              max={60}
              value={bookMaxPlyDraft}
              onChange={(e) => setBookMaxPlyDraft(e.target.value)}
              onBlur={commitBookMaxPly}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] xq-text-primary"
            />
          </label>
          <label className="space-y-1">
            <FieldLabel>对局总时间（秒）</FieldLabel>
            <input
              type="number"
              min={10}
              value={baseSecDraft}
              onChange={(e) => setBaseSecDraft(e.target.value)}
              onBlur={commitBaseSec}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] xq-text-primary"
            />
          </label>
          <label className="space-y-1">
            <FieldLabel>每步加时（秒）</FieldLabel>
            <input
              type="number"
              min={0}
              value={incSecDraft}
              onChange={(e) => setIncSecDraft(e.target.value)}
              onBlur={commitIncSec}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] xq-text-primary"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border xq-border bg-[var(--xq-bg-canvas)]">
            <span className="xq-text-primary inline-flex items-center gap-1">
              <span>云端开局库</span>
              <FieldHint text="本地库未命中时，最多等约 1.8 秒查网络开局库" />
            </span>
            <ToggleSwitch
              checked={config.advanced.useCloudBook}
              ariaLabel="云端开局库"
              onChange={(checked) => patchAdvanced({ useCloudBook: checked })}
            />
          </div>
          <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border xq-border bg-[var(--xq-bg-canvas)]">
            <span className="xq-text-primary">落子后鼠标归位</span>
            <ToggleSwitch
              checked={config.advanced.restoreCursor}
              ariaLabel="落子后鼠标归位"
              onChange={(checked) => patchAdvanced({ restoreCursor: checked })}
            />
          </div>
        </div>
      </section>

      {/* 卡片 C：棋盘皮肤方案管理 */}
      <section className="rounded-xl border xq-border bg-[var(--xq-bg-surface)] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
            <h3 className="text-xs font-semibold xq-text-primary">棋盘皮肤方案</h3>
          </div>
          <button
            type="button"
            onClick={() => {
              void linkImportProfileZip()
                .then((p) => {
                  if (p) {
                    onStatus(`已导入方案「${p.name}」`);
                    return onRefreshProfiles();
                  }
                })
                .catch((e) => onStatus(`导入方案失败：${String(e)}`));
            }}
            className="px-2.5 py-1 rounded-md xq-btn-secondary text-[0.7rem] flex items-center gap-1 cursor-pointer shrink-0"
          >
            <FileArchive className="w-3 h-3" />
            <span>导入方案包</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t xq-border">
          <span className="xq-text-secondary">当前使用方案</span>
          <ThemeSelect
            value={selectedProfileId ?? ''}
            options={[
              { value: '', label: '自动匹配（推荐）' },
              ...profiles.map((p) => ({ value: p.id, label: p.name })),
            ]}
            onChange={(next) => onSelectProfileId(next || null)}
            ariaLabel="当前皮肤方案"
            menuAlign="right"
            triggerClassName="px-2.5 py-1 text-xs bg-[var(--xq-bg-canvas)]"
          />
        </div>

        {profiles.length === 0 ? (
          <div className="rounded-lg border xq-border bg-[var(--xq-bg-canvas)] px-3 py-2 text-[0.7rem] xq-text-muted">
            暂无已保存的自定义皮肤方案；在「校准与纠错」采样或导入方案包后会显示于此。
          </div>
        ) : (
          <div className="space-y-1">
            {profiles.map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] text-[0.72rem]"
              >
                <span className="truncate xq-text-primary">
                  {p.name}
                  {p.hasTemplates ? (
                    <span className="ml-1.5 text-[0.65rem] text-[var(--xq-accent-jade)]">· 含模板</span>
                  ) : null}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void linkExportProfileZip(p.id)
                      .then((out) => {
                        if (out) onStatus(`已导出至 ${out}`);
                      })
                      .catch((e) => onStatus(`导出失败：${String(e)}`));
                  }}
                  className="px-2 py-0.5 rounded xq-btn-secondary text-[0.68rem] cursor-pointer shrink-0"
                >
                  导出
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
