import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  CircleHelp,
  Cpu,
  Download,
  ExternalLink,
  HardDrive,
  Info,
  PackageCheck,
  Palette,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  activateAssetPack,
  getCachedAssetCatalog,
  installAssetPack,
  listAssetCatalog,
  onAssetInstallProgress,
  type AssetCatalogItemDto,
  type AssetCatalogListDto,
  type AssetInstallProgress,
} from '../../assetBridge';
import type { UpdateCheckResult, UpdateDownloadProgress } from '../../appBridge';
import type { EngineProfilePref, EngineProtocolPref, StartupAnalysisMode } from '../../prefs';
import { WEBSITE_LABEL } from '../../productLinks';
import { computeDualQuotaPreview } from '../../state/workspaceSessions';
import type {
  BoardTheme,
  DepthCeiling,
  EngineInstallStatus,
  ExternalOpeningBookDataset,
  FontScale,
  FontScheme,
  SettingsTabId,
} from '../../types/xiangqi';
import { FONT_SCHEMES, XIANGQI_THEME_LIST } from '../../themes/xiangqiThemes';
import { FieldHint } from '../FieldHint';
import { AiCoachSettingsSection } from './AiCoachSettingsSection';

/** Strip internal packaging jargon (e.g. 「象棋X 」prefix, 「（25 分片）」) from official asset names. */
function friendlyOfficialAssetName(name: string): string {
  const cleaned = name
    .replace(/^象棋X\s*/i, '')
    .replace(/\s*[（(][^）)]*分片[^）)]*[）)]\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || name;
}

export interface EngineSettingsModalProps {
  settingsTab?: SettingsTabId;
  cloudSignedIn?: boolean;
  canUseAiCoach?: boolean;
  canUseLiveBroadcast?: boolean;
  canUseProResearch?: boolean;
  onOpenAccount?: () => void;
  fontScale: FontScale;
  soundEnabled: boolean;
  autoDownloadUpdate?: boolean;
  boardTheme: BoardTheme;
  fontScheme: FontScheme;
  useTraditionalChar: boolean;
  showBoardCoordinates: boolean;
  multiPvCount: 1 | 2 | 3;
  depthCeiling: DepthCeiling;
  startupAnalysisMode: StartupAnalysisMode;
  engineStatus: EngineInstallStatus;
  installProgress: number;
  engineLabel?: string;
  engineFullName?: string;
  engineIsBuiltin?: boolean;
  builtinBookName?: string | null;
  builtinTbReady?: boolean;
  installProgressMessage?: string;
  threads?: string;
  effectiveThreads?: number;
  effectiveHashMb?: number;
  hashMb?: string;
  primaryError?: string | null;
  secondaryEnginePath?: string;
  secondaryEngineName?: string;
  secondaryIsBuiltin?: boolean;
  secondaryStarted?: boolean;
  secondaryStarting?: boolean;
  secondaryError?: string | null;
  compareMode?: boolean;
  engineProtocol?: EngineProtocolPref;
  secondaryEngineProtocol?: EngineProtocolPref;
  engineDetectedProtocol?: string | null;
  secondaryDetectedProtocol?: string | null;
  splitDualResources?: boolean;
  engineProfiles?: EngineProfilePref[];
  externalBooks?: ExternalOpeningBookDataset[];
  cloudBookEnabled?: boolean;
  cloudBookEndpoint?: string;
  appVersion?: string;
  websiteUrl?: string;
  updateInfo?: UpdateCheckResult | null;
  updateChecking?: boolean;
  hasManualCheckResult?: boolean;
  onCheckForUpdates?: () => void;
  onOpenWebsite?: () => void;
  onOneClickUpdate?: () => void;
  updateDownloading?: boolean;
  updateDownloadProgress?: UpdateDownloadProgress | null;
  updateReadyVersion?: string | null;
  updateInstalledOnDisk?: boolean;
  onOpenDownloadPage?: () => void;
  onClose: () => void;
  onChangeFontScale: (scale: FontScale) => void;
  onChangeSoundEnabled: (enabled: boolean) => void;
  onChangeAutoDownloadUpdate?: (enabled: boolean) => void;
  onChangeBoardTheme: (theme: BoardTheme) => void;
  onChangeFontScheme: (scheme: FontScheme) => void;
  onChangeUseTraditionalChar: (useTrad: boolean) => void;
  onChangeShowBoardCoordinates: (show: boolean) => void;
  onChangeMultiPvCount: (count: 1 | 2 | 3) => void;
  onChangeDepthCeiling: (ceiling: DepthCeiling) => void;
  onChangeStartupAnalysisMode: (mode: StartupAnalysisMode) => void;
  onImportEngineArchive: () => void;
  onImportSecondaryEngineArchive?: () => void;
  onUseBuiltinSecondaryEngine?: () => void;
  onOpenEngineGuidePage?: () => void;
  onPickLocalEngine: () => void;
  onUseBuiltinEngine?: () => void;
  onResetEngineMissing?: () => void;
  onToggleCompareMode?: () => void;
  onChangeThreads?: (value: string) => void;
  onChangeHashMb?: (value: string) => void;
  onPickSecondaryEngine?: () => void;
  onRetryPrimaryEngine?: () => void;
  onRetrySecondaryEngine?: () => void;
  onOpenEngineHelp?: () => void;
  onClearSecondaryEngine?: () => void;
  onChangeEngineProtocol?: (proto: EngineProtocolPref) => void;
  onChangeSecondaryProtocol?: (proto: EngineProtocolPref) => void;
  onSavePrimaryProfile?: () => void;
  onSaveSecondaryProfile?: () => void;
  onActivateProfile?: (profile: EngineProfilePref) => void;
  onActivateSecondaryProfile?: (profile: EngineProfilePref) => void;
  onRemoveProfile?: (id: string) => void;
  onMountExternalBookFiles?: (files: File[]) => Promise<{ added: number; errors: string[] }>;
  onRemoveExternalBook?: (bookId: string) => void;
  onChangeCloudBookEnabled?: (enabled: boolean) => void;
  onChangeCloudBookEndpoint?: (endpoint: string) => void;
}

export const EngineSettingsModal: React.FC<EngineSettingsModalProps> = ({
  settingsTab = 'engine',
  cloudSignedIn = false,
  canUseAiCoach = false,
  canUseLiveBroadcast = false,
  canUseProResearch = false,
  onOpenAccount,
  fontScale,
  soundEnabled,
  autoDownloadUpdate = true,
  boardTheme,
  fontScheme,
  useTraditionalChar,
  showBoardCoordinates,
  multiPvCount,
  depthCeiling,
  startupAnalysisMode,
  engineStatus,
  installProgress,
  engineLabel = '象棋X 引擎',
  engineFullName = '',
  engineIsBuiltin = false,
  builtinBookName: _builtinBookName = null,
  builtinTbReady: _builtinTbReady = false,
  installProgressMessage,
  threads = '',
  effectiveThreads,
  effectiveHashMb,
  hashMb = '',
  primaryError = null,
  secondaryEnginePath = '',
  secondaryEngineName = '',
  secondaryIsBuiltin = false,
  secondaryStarted = false,
  secondaryStarting = false,
  secondaryError = null,
  compareMode = false,
  engineDetectedProtocol = null,
  secondaryDetectedProtocol = null,
  splitDualResources = true,
  engineProfiles = [],
  externalBooks = [],
  cloudBookEnabled: _cloudBookEnabled = false,
  cloudBookEndpoint: _cloudBookEndpoint = '',
  appVersion = '1.0.0',
  websiteUrl = '',
  updateInfo = null,
  updateChecking = false,
  hasManualCheckResult = false,
  onCheckForUpdates,
  onOpenWebsite,
  onOneClickUpdate,
  updateDownloading = false,
  updateDownloadProgress = null,
  updateReadyVersion = null,
  updateInstalledOnDisk = false,
  onOpenDownloadPage,
  onClose,
  onChangeFontScale,
  onChangeSoundEnabled,
  onChangeAutoDownloadUpdate,
  onChangeBoardTheme,
  onChangeFontScheme,
  onChangeUseTraditionalChar,
  onChangeShowBoardCoordinates,
  onChangeMultiPvCount,
  onChangeDepthCeiling,
  onChangeStartupAnalysisMode,
  onImportEngineArchive,
  onImportSecondaryEngineArchive,
  onUseBuiltinSecondaryEngine,
  onOpenEngineGuidePage,
  onUseBuiltinEngine,
  onResetEngineMissing: _onResetEngineMissing,
  onToggleCompareMode,
  onChangeThreads,
  onChangeHashMb,
  onPickSecondaryEngine,
  onRetryPrimaryEngine,
  onRetrySecondaryEngine,
  onOpenEngineHelp,
  onClearSecondaryEngine,
  onSavePrimaryProfile,
  onSaveSecondaryProfile,
  onActivateProfile,
  onActivateSecondaryProfile,
  onRemoveProfile,
  onMountExternalBookFiles,
  onRemoveExternalBook,
  onChangeCloudBookEnabled: _onChangeCloudBookEnabled,
  onChangeCloudBookEndpoint: _onChangeCloudBookEndpoint,
}) => {
  const [extBookUploadNotice, setExtBookUploadNotice] = useState<string | null>(null);
  const [compareGuardNotice, setCompareGuardNotice] = useState<string | null>(null);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const profileNoticeTimerRef = useRef<number | null>(null);
  const flashProfileNotice = useCallback((msg: string) => {
    setProfileNotice(msg);
    if (profileNoticeTimerRef.current !== null) {
      window.clearTimeout(profileNoticeTimerRef.current);
    }
    profileNoticeTimerRef.current = window.setTimeout(() => {
      setProfileNotice(null);
      profileNoticeTimerRef.current = null;
    }, 2200);
  }, []);
  useEffect(() => {
    return () => {
      if (profileNoticeTimerRef.current !== null) {
        window.clearTimeout(profileNoticeTimerRef.current);
      }
    };
  }, []);
  useEffect(() => {
    if (secondaryEnginePath && !secondaryError) {
      setCompareGuardNotice(null);
    }
  }, [secondaryEnginePath, secondaryError]);
  const [activeSettingsTab, setActiveSettingsTab] = useState<SettingsTabId>(settingsTab);
  const contentScrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    setActiveSettingsTab(settingsTab);
  }, [settingsTab]);
  useEffect(() => {
    contentScrollRef.current?.scrollTo({ top: 0 });
  }, [activeSettingsTab]);

  const [assetCatalog, setAssetCatalog] = useState<AssetCatalogListDto | null>(
    () => getCachedAssetCatalog(),
  );
  const [assetLoading, setAssetLoading] = useState(false);
  const [assetBusyId, setAssetBusyId] = useState<string | null>(null);
  const assetBusyIdRef = useRef<string | null>(null);
  assetBusyIdRef.current = assetBusyId;
  const [assetProgress, setAssetProgress] = useState<AssetInstallProgress | null>(null);
  const [assetMessage, setAssetMessage] = useState<string | null>(null);
  const refreshAssetCatalog = useCallback(async (clearMessage = true, manual = false) => {
    setAssetLoading(true);
    try {
      const list = await listAssetCatalog(manual);
      setAssetCatalog(list);
      if (manual) {
        const hasPendingDownloads = list.items.some((i) => !i.bundled && !i.installed);
        setAssetMessage(
          list.remoteNotice ||
            (hasPendingDownloads ? null : '当前已是最新官方资源，暂无需更新。'),
        );
      } else if (clearMessage) {
        setAssetMessage(null);
      }
    } catch (err) {
      setAssetMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setAssetLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeSettingsTab !== 'engine') return;
    void refreshAssetCatalog(true, false);
  }, [activeSettingsTab, refreshAssetCatalog]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void onAssetInstallProgress((p) => {
      if (disposed) return;
      if (p.phase === 'done') {
        setAssetProgress(null);
        void refreshAssetCatalog(false);
        return;
      }
      if (p.phase === 'error') {
        if (!assetBusyIdRef.current || assetBusyIdRef.current !== p.assetId) {
          setAssetProgress(null);
        }
        return;
      }
      setAssetProgress(p);
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refreshAssetCatalog]);

  const handleInstallAsset = async (assetId: string) => {
    setAssetBusyId(assetId);
    setAssetMessage(null);
    try {
      const installed = await installAssetPack(assetId);
      setAssetMessage(`已安装并启用：${installed.name}`);
      await refreshAssetCatalog(false);
    } catch (err) {
      setAssetMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setAssetBusyId(null);
      setAssetProgress(null);
    }
  };

  const handleActivateAsset = async (assetId: string, kind: string, label?: string) => {
    setAssetBusyId(assetId);
    setAssetMessage(null);
    try {
      await activateAssetPack(assetId, kind);
      setAssetMessage(
        assetId === '__builtin__'
          ? `已切回内置默认${kind === 'nnue' ? '权重' : kind === 'book' ? '开局库' : '残局库'}`
          : label
            ? `已启用：${label}`
            : '已切换使用中的官方资产包',
      );
      await refreshAssetCatalog(false);
    } catch (err) {
      setAssetMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setAssetBusyId(null);
    }
  };


  // 官方棋力资源：把「内置项」与「可下载清单项」按 kind 合并，避免同款资产并列重复展示。
  // 规则（每种 kind 只产出一条主条目）：
  //  - 有已安装的清单项 → 主条目 = 该清单项；内置项作为「切回内置」动作挂在其上。
  //  - 只有内置项（默认态）→ 主条目 = 内置项（使用中）；同 kind 的未安装清单项作为
  //    次要「重新下载 / 跨设备复用」下载入口挂在内置项上，不单独占一行。
  //  - 只有未安装清单项（内置缺失）→ 主条目 = 该下载项。
  const mergedAssetItems = useMemo(() => {
    const items = assetCatalog?.items ?? [];
    const byKind = new Map<
      string,
      { bundled: AssetCatalogItemDto | null; downloads: AssetCatalogItemDto[] }
    >();
    for (const it of items) {
      let g = byKind.get(it.kind);
      if (!g) {
        g = { bundled: null, downloads: [] };
        byKind.set(it.kind, g);
      }
      if (it.bundled) {
        g.bundled = it;
      } else {
        g.downloads.push(it);
      }
    }
    const order = ["nnue", "book", "tablebase"];
    const orderedKinds = [
      ...order.filter((k) => byKind.has(k)),
      ...[...byKind.keys()].filter((k) => !order.includes(k)),
    ];
    return orderedKinds.map((kind) => {
      const g = byKind.get(kind)!;
      const activeDownload =
        g.downloads.find((d) => d.installed && d.active) ??
        g.downloads.find((d) => d.installed) ??
        null;
      const pendingDownloads = g.downloads.filter((d) => !d.installed);
      if (activeDownload) {
        return { kind, primary: activeDownload, builtin: g.bundled, extras: pendingDownloads };
      }
      if (g.bundled) {
        return { kind, primary: g.bundled, builtin: null, extras: pendingDownloads };
      }
      return { kind, primary: g.downloads[0] ?? null, builtin: null, extras: [] };
    }).filter((m) => m.primary !== null);
  }, [assetCatalog]);

  const quotaPreview = useMemo(
    () =>
      computeDualQuotaPreview({
        threadsStr: threads,
        hashStr: hashMb,
        splitOnDual: splitDualResources,
        dualActive: compareMode && Boolean(secondaryEnginePath),
      }),
    [threads, hashMb, splitDualResources, compareMode, secondaryEnginePath],
  );

  const hasUpdate = Boolean(updateInfo?.hasUpdate && updateInfo.latest);
  const updateReady = Boolean(updateReadyVersion && updateInfo?.latest && updateReadyVersion === updateInfo.latest);
  const versionLabel = /^[vV]/.test(appVersion.trim())
    ? appVersion.trim()
    : `v${appVersion.trim() || '1.0.0'}`;
  const latestLabel = updateInfo?.latest
    ? /^[vV]/.test(updateInfo.latest.trim())
      ? updateInfo.latest.trim()
      : `v${updateInfo.latest.trim()}`
    : '';
  const displaySiteUrl = websiteUrl.trim() || `https://${WEBSITE_LABEL}`;

  return (
    <div className="h-full min-h-0 flex flex-col text-[0.8125rem]">
      <div className="shrink-0 flex items-center justify-between gap-2 px-5 py-3.5 border-b xq-border">
        <h3 className="text-base font-semibold">设置中心</h3>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded hover:bg-[var(--xq-bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 min-h-0 flex flex-col sm:flex-row overflow-hidden">
        {/* 左侧分类导航（引擎与棋力 / AI 教练与模型 / 棋具与通用） */}
        <nav
          aria-label="设置分类"
          className="sm:w-44 shrink-0 border-b sm:border-b-0 sm:border-r xq-border bg-[var(--xq-bg-canvas)]/55 p-2.5 flex sm:flex-col gap-1 overflow-x-auto sm:overflow-x-visible"
        >
          {(
            [
              { id: 'engine', label: '引擎与棋力', icon: Cpu },
              { id: 'ai-coach', label: 'AI 教练与模型', icon: Sparkles },
              { id: 'appearance', label: '棋具与通用', icon: Palette },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeSettingsTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveSettingsTab(tab.id)}
                className={`flex-1 sm:flex-none py-2 px-3 rounded-lg text-xs font-medium inline-flex items-center justify-center sm:justify-start gap-2 transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[var(--xq-bg-surface)] text-[var(--xq-accent-gold)] shadow-2xs border border-[var(--xq-accent-gold)]/40 font-semibold'
                    : 'xq-text-secondary hover:text-[var(--xq-text-primary)] hover:bg-[var(--xq-bg-hover)] border border-transparent'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>

        {/* 右侧独立滚动内容区 */}
        <div
          ref={contentScrollRef}
          className="flex-1 min-w-0 overflow-y-auto p-5 space-y-3"
        >

      {activeSettingsTab === 'ai-coach' && (
        <AiCoachSettingsSection
          cloudSignedIn={cloudSignedIn}
          canUseAiCoach={canUseAiCoach}
          canUseLiveBroadcast={canUseLiveBroadcast}
          onOpenMembership={onOpenAccount}
        />
      )}

      {activeSettingsTab === 'engine' && (
        <>
      {/* 多引擎库管理（UCI + UCCI 协议自适应 · 支持双擎并行对比） */}
      <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold text-[0.8125rem] xq-text-primary inline-flex items-center gap-1.5">
              <span>多引擎管理</span>
              <FieldHint
                align="left"
                text="支持加载本地 UCI / UCCI 引擎（.7z/.zip 或可执行文件），自动识别协议与同目录权重；第三方引擎许可归原项目所有。"
              />
            </span>
            {onOpenEngineGuidePage && engineStatus === 'ready' && (
              <button
                type="button"
                onClick={() => onOpenEngineGuidePage()}
                className="text-xs xq-text-muted hover:text-[var(--xq-accent-gold)] inline-flex items-center gap-1 cursor-pointer transition-colors"
              >
                <ExternalLink className="w-3 h-3" />
                <span>外部引擎指南</span>
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {onSavePrimaryProfile && engineStatus === 'ready' && !engineIsBuiltin && (
              <button
                type="button"
                onClick={() => {
                  onSavePrimaryProfile();
                  flashProfileNotice(`已保存主引擎档案「${engineLabel}」`);
                }}
                title="将当前外部主引擎保存到快捷档案，方便在不同本地引擎之间一键切换"
                className="px-2 py-0.5 rounded text-xs xq-btn-secondary flex items-center gap-1 cursor-pointer"
              >
                <BookmarkPlus className="w-3 h-3 text-[var(--xq-accent-gold)]" />
                <span>存为档案</span>
              </button>
            )}
            {onToggleCompareMode && (
              <button
                type="button"
                onClick={() => {
                  if (!compareMode && canUseProResearch) {
                    if (!secondaryEnginePath) {
                      setCompareGuardNotice('请先在下方副引擎行点击「加载本地引擎」或「使用内置引擎」，再开启双擎对比');
                      return;
                    }
                    if (secondaryError) {
                      setCompareGuardNotice('副引擎当前启动失败，请先点击下方「重试」或更换本地引擎');
                      return;
                    }
                  }
                  setCompareGuardNotice(null);
                  onToggleCompareMode();
                }}
                className={`px-2 py-0.5 rounded text-xs cursor-pointer ${
                  compareMode ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                {compareMode ? '✓ 双擎对比已开启' : canUseProResearch ? '开启双擎对比' : '开启双擎对比 · Pro'}
              </button>
            )}
          </div>
        </div>

        {(compareGuardNotice || profileNotice) && (
          <div
            className={`px-2.5 py-1.5 rounded-md border text-xs ${
              compareGuardNotice
                ? 'border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/10 text-[var(--xq-accent-gold)]'
                : 'border-[var(--xq-accent-jade)]/45 bg-[var(--xq-accent-jade)]/10 text-[var(--xq-accent-jade)]'
            }`}
          >
            {compareGuardNotice || profileNotice}
          </div>
        )}

        <div className="space-y-1.5">
          {/* 主引擎 */}
          <div className="px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] space-y-1.5 text-xs">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {engineStatus === 'ready' && !primaryError ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[var(--xq-accent-jade)] shrink-0" />
                ) : (
                  <AlertTriangle
                    className={`w-3.5 h-3.5 shrink-0 ${
                      primaryError ? 'text-[var(--xq-accent-crimson)]' : 'text-[var(--xq-accent-gold)]'
                    }`}
                  />
                )}
                <span className="font-semibold truncate" title={engineFullName || engineLabel}>
                  {engineStatus === 'ready'
                    ? `${engineLabel}${primaryError ? '（启动失败）' : ''}`
                    : engineStatus === 'installing'
                      ? installProgressMessage || `正在安装引擎组件 (${installProgress}%)…`
                      : '未检测到本地引擎'}
                </span>
                {!engineIsBuiltin && engineDetectedProtocol && (
                  <span className="px-1.5 py-0.2 rounded text-xs font-mono-tabular border xq-border xq-text-secondary shrink-0 uppercase">
                    {engineDetectedProtocol}
                  </span>
                )}
                <span className="px-1.5 py-0.2 rounded text-xs font-bold bg-[var(--xq-accent-jade)] text-[#F4EFE2] shrink-0">
                  主擎
                </span>
                {engineStatus === 'ready' && (
                  <span
                    className="px-1.5 py-0.2 rounded text-[11px] border xq-border xq-text-muted shrink-0"
                    title={engineFullName || undefined}
                  >
                    {engineIsBuiltin
                      ? engineFullName.includes('.xqnn')
                        ? '内置 NNUE'
                        : '内置'
                      : '外部'}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                {engineStatus === 'ready' ? (
                  <>
                    <button
                      type="button"
                      onClick={onImportEngineArchive}
                      title="支持 .7z / .zip 压缩包或本地可执行文件"
                      className="px-2 py-0.5 rounded text-xs xq-btn-secondary flex items-center gap-1 cursor-pointer"
                    >
                      <Upload className="w-3 h-3" />
                      <span>更换本地引擎</span>
                    </button>
                    {!engineIsBuiltin && onUseBuiltinEngine && (
                      <button
                        type="button"
                        onClick={onUseBuiltinEngine}
                        className="px-2 py-0.5 rounded text-xs text-[var(--xq-accent-jade)] hover:underline cursor-pointer"
                      >
                        切回内置引擎
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    {onOpenEngineGuidePage && (
                      <button
                        type="button"
                        disabled={engineStatus === 'installing'}
                        onClick={() => onOpenEngineGuidePage()}
                        className="px-2.5 py-0.5 rounded text-xs xq-btn-primary flex items-center gap-1 cursor-pointer disabled:opacity-40"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>外部引擎指南</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={engineStatus === 'installing'}
                      onClick={onImportEngineArchive}
                      title="支持 .7z / .zip 压缩包或本地可执行文件"
                      className="px-2 py-0.5 rounded text-xs xq-btn-secondary flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    >
                      <Upload className="w-3 h-3" />
                      <span>
                        {engineStatus === 'installing'
                          ? `加载中 ${installProgress}%`
                          : '加载本地引擎'}
                      </span>
                    </button>
                  </>
                )}
              </div>
            </div>

            {engineStatus === 'ready' && primaryError && (
              <div className="flex items-start justify-between gap-2 pt-1 border-t xq-border text-[var(--xq-accent-crimson)]">
                <span className="min-w-0 leading-snug" title={primaryError}>
                  {primaryError}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {onOpenEngineHelp && (
                    <button
                      type="button"
                      onClick={onOpenEngineHelp}
                      className="px-2 py-0.5 rounded text-xs xq-btn-secondary flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <CircleHelp className="w-3 h-3" />
                      <span>排查指南</span>
                    </button>
                  )}
                  {onRetryPrimaryEngine && (
                    <button
                      type="button"
                      onClick={onRetryPrimaryEngine}
                      className="px-2 py-0.5 rounded text-xs xq-btn-secondary flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>重试</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 副引擎（双擎对比用） */}
          <div
            className={`px-2.5 py-1.5 rounded-md border bg-[var(--xq-bg-surface)] space-y-1.5 text-xs transition-colors ${
              compareGuardNotice
                ? 'border-[var(--xq-accent-gold)] ring-1 ring-[var(--xq-accent-gold)]/45'
                : 'xq-border'
            }`}
          >
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {secondaryEnginePath && secondaryStarted ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[var(--xq-accent-azure)] shrink-0" />
                ) : secondaryError ? (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[var(--xq-accent-crimson)]" />
                ) : (
                  <span
                    className="w-2.5 h-2.5 mx-0.5 rounded-full border border-[var(--xq-border-strong)] bg-transparent shrink-0"
                    aria-hidden="true"
                  />
                )}
                <span className="font-semibold truncate" title={secondaryEnginePath || '未指定可执行文件'}>
                  {secondaryEnginePath
                    ? `${secondaryEngineName || '第二引擎'}${
                        secondaryStarted
                          ? ''
                          : secondaryStarting
                            ? '（启动中…）'
                            : secondaryError
                              ? '（启动失败）'
                              : '（待就绪）'
                      }`
                    : '未指定（可选）'}
                </span>
                {secondaryEnginePath && secondaryDetectedProtocol && !secondaryIsBuiltin && (
                  <span className="px-1.5 py-0.2 rounded text-xs font-mono-tabular border xq-border xq-text-secondary shrink-0 uppercase">
                    {secondaryDetectedProtocol}
                  </span>
                )}
                <span className="px-1.5 py-0.2 rounded text-xs font-bold bg-[var(--xq-accent-azure)] text-[#F4EFE2] shrink-0">
                  副擎
                </span>
                {secondaryEnginePath && (
                  <span className="px-1.5 py-0.2 rounded text-[11px] border xq-border xq-text-muted shrink-0">
                    {secondaryIsBuiltin ? '内置' : '外部'}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                {onSaveSecondaryProfile && secondaryEnginePath && !secondaryIsBuiltin && (
                  <button
                    type="button"
                    onClick={() => {
                      onSaveSecondaryProfile();
                      flashProfileNotice(`已保存副引擎档案「${secondaryEngineName || '副引擎'}」`);
                    }}
                    title="将当前外部副引擎保存到快捷档案"
                    className="px-2 py-0.5 rounded text-xs xq-btn-secondary flex items-center gap-1 cursor-pointer"
                  >
                    <BookmarkPlus className="w-3 h-3 text-[var(--xq-accent-azure)]" />
                    <span>存档案</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => (onImportSecondaryEngineArchive ?? onPickSecondaryEngine)?.()}
                  title="支持 .7z / .zip 压缩包或本地可执行文件"
                  className="px-2 py-0.5 rounded text-xs xq-btn-secondary flex items-center gap-1 cursor-pointer"
                >
                  <Upload className="w-3 h-3" />
                  <span>{secondaryEnginePath ? '更换本地引擎' : '加载本地引擎'}</span>
                </button>
                {onUseBuiltinSecondaryEngine && !secondaryIsBuiltin && (
                  <button
                    type="button"
                    onClick={() => onUseBuiltinSecondaryEngine()}
                    className="px-2 py-0.5 rounded text-xs text-[var(--xq-accent-azure)] hover:underline cursor-pointer"
                  >
                    {secondaryEnginePath ? '切回内置引擎' : '使用内置引擎'}
                  </button>
                )}
                {secondaryEnginePath && (
                  <button
                    type="button"
                    onClick={() => onClearSecondaryEngine?.()}
                    className="px-2 py-0.5 rounded text-xs xq-text-muted hover:xq-text-primary hover:bg-[var(--xq-bg-hover)] cursor-pointer"
                  >
                    清除
                  </button>
                )}
              </div>
            </div>

            {secondaryEnginePath && secondaryError && (
              <div className="flex items-start justify-between gap-2 pt-1 border-t xq-border text-[var(--xq-accent-crimson)]">
                <span className="min-w-0 leading-snug" title={secondaryError}>
                  {secondaryError}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {onOpenEngineHelp && (
                    <button
                      type="button"
                      onClick={onOpenEngineHelp}
                      className="px-2 py-0.5 rounded text-xs xq-btn-secondary flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <CircleHelp className="w-3 h-3" />
                      <span>排查指南</span>
                    </button>
                  )}
                  {onRetrySecondaryEngine && (
                    <button
                      type="button"
                      onClick={onRetrySecondaryEngine}
                      className="px-2 py-0.5 rounded text-xs xq-btn-secondary flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>重试</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {engineProfiles.length > 0 && (
            <div className="pt-1 flex flex-wrap items-center gap-1.5 text-xs">
              <span className="xq-text-muted">已存档案：</span>
              {engineProfiles.map((prof) => (
                <div
                  key={prof.id}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border xq-border bg-[var(--xq-bg-surface)]"
                >
                  <button
                    type="button"
                    onClick={() => onActivateProfile?.(prof)}
                    className="font-medium hover:text-[var(--xq-accent-gold)] cursor-pointer"
                    title={`点击设为主引擎：${prof.path}`}
                  >
                    {prof.name}
                  </button>
                  {onActivateSecondaryProfile && (
                    <button
                      type="button"
                      onClick={() => {
                        if (!canUseProResearch) {
                          onOpenAccount?.();
                          return;
                        }
                        setCompareGuardNotice(null);
                        onActivateSecondaryProfile(prof);
                      }}
                      title={
                        canUseProResearch
                          ? `将「${prof.name}」设为副引擎并开启双擎对比`
                          : '双擎对比为 Pro 会员专享，升级后可设为副引擎'
                      }
                      className="px-1 py-0.2 rounded text-[11px] border border-[var(--xq-accent-azure)]/45 text-[var(--xq-accent-azure)] hover:bg-[var(--xq-accent-azure)]/15 cursor-pointer"
                    >
                      设副擎
                    </button>
                  )}
                  {onRemoveProfile && (
                    <button
                      type="button"
                      onClick={() => onRemoveProfile(prof.id)}
                      className="xq-text-muted hover:text-[var(--xq-accent-crimson)] cursor-pointer"
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

      </div>

      {/* 外挂开局库（紧凑单行，加载后自动展开列表） */}
      <div className="px-3 py-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
            <span className="font-semibold text-[0.8125rem] xq-text-primary">
              外挂开局库
            </span>
            <FieldHint
              align="left"
              text="支持加载本地 .bin / .obk 开局库，仅当前会话有效。加载后可在「定式参考 → 外挂」离线查谱，与内置开局库互不冲突。"
            />
          </div>

          {onMountExternalBookFiles && (
            <label className="px-2.5 py-1 rounded-md border xq-border xq-elevated hover:bg-[var(--xq-bg-hover)] text-xs font-medium cursor-pointer inline-flex items-center gap-1 whitespace-nowrap">
              <Upload className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
              <span>+ 加载 .bin / .obk</span>
              <input
                type="file"
                multiple
                accept=".bin,.obk"
                className="hidden"
                onChange={async (e) => {
                  const files = e.target.files ? Array.from(e.target.files) : [];
                  e.target.value = '';
                  if (files.length === 0) return;
                  const res = await onMountExternalBookFiles(files);
                  if (res.errors.length > 0) {
                    setExtBookUploadNotice(res.errors[0]);
                  } else {
                    setExtBookUploadNotice(`已加载 ${res.added} 份本地开局库（仅本次运行有效）`);
                  }
                }}
              />
            </label>
          )}
        </div>

        {extBookUploadNotice && (
          <div className="text-xs text-[var(--xq-accent-gold)]">{extBookUploadNotice}</div>
        )}

        {externalBooks.length > 0 && (
          <div className="space-y-1.5">
            {externalBooks.map((bk) => (
              <div
                key={bk.id}
                className="px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-semibold xq-text-primary truncate">{bk.fileName}</div>
                  <div className="text-[11px] xq-text-muted truncate font-mono-tabular">
                    {bk.summaryNote}
                  </div>
                </div>
                {onRemoveExternalBook && (
                  <button
                    type="button"
                    onClick={() => onRemoveExternalBook(bk.id)}
                    className="p-1 rounded border xq-border hover:bg-[var(--xq-accent-crimson)]/15 hover:text-[var(--xq-accent-crimson)] xq-text-muted cursor-pointer shrink-0"
                    title="移除该外挂开局库"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 官方棋力资源（默认就绪收成单行 · 有新资源或未就绪时自动展开） */}
      {(() => {
        const isSwitchableOverride = (m: (typeof mergedAssetItems)[number]) =>
          Boolean(
            m.builtin &&
              m.primary &&
              !m.primary.bundled &&
              m.primary.active &&
              m.primary.id !== 'xiangqix-tb-v7' &&
              m.primary.id !== 'xiangqix-tb-v7-dlc',
          );

        const hasActionableAssets =
          assetProgress !== null ||
          mergedAssetItems.some((m) => {
            const item = m.primary!;
            const needsAction = !item.bundled && (!item.installed || !item.active);
            return needsAction || m.extras.length > 0 || isSwitchableOverride(m);
          });

        const readyKindLabels = mergedAssetItems
          .map((m) =>
            m.kind === 'nnue'
              ? '引擎'
              : m.kind === 'book'
                ? '开局库'
                : m.kind === 'tablebase'
                  ? '残局库'
                  : friendlyOfficialAssetName(m.primary!.name),
          );
        const hasTb = mergedAssetItems.some((m) => m.kind === 'tablebase');
        const readySummary =
          readyKindLabels.length > 0
            ? `${readyKindLabels.join('、')}已就绪${hasTb && !engineIsBuiltin ? '（残局库仅内置引擎可用）' : ''}`
            : assetLoading
              ? '正在检查…'
              : '桌面端自动管理内置资源';

        const formatAssetSize = (size: number) =>
          size >= 1024 * 1024
            ? `${(size / (1024 * 1024)).toFixed(1)} MB`
            : size > 0
              ? `${Math.max(1, Math.round(size / 1024))} KB`
              : '—';

        const getDownloadBtnState = (targetId: string, idleLabel: string) => {
          const activeProgress =
            assetProgress && assetProgress.assetId === targetId ? assetProgress : null;
          const busy = assetBusyId === targetId || activeProgress !== null;
          if (!busy) return { busy: false, label: idleLabel };
          if (activeProgress?.phase === 'verify') return { busy: true, label: '校验中…' };
          if (activeProgress?.phase === 'auth') return { busy: true, label: '鉴权中…' };
          if (activeProgress?.phase === 'manifest') return { busy: true, label: '准备中…' };
          if (activeProgress && activeProgress.total > 0) {
            const p = Math.min(
              100,
              Math.round((activeProgress.loaded / activeProgress.total) * 100),
            );
            return { busy: true, label: `下载中 ${p}%` };
          }
          return { busy: true, label: '下载中…' };
        };

        return (
          <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                {!hasActionableAssets && mergedAssetItems.length > 0 ? (
                  <span className="w-2 h-2 rounded-full bg-[var(--xq-accent-jade)] shrink-0" />
                ) : (
                  <PackageCheck className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                )}
                <span className="font-semibold text-[0.8125rem] xq-text-primary">
                  官方棋力资源
                </span>
                <FieldHint
                  align="left"
                  text="内置引擎与开局库开箱即用；官方残局库首次启动静默下载并跨版本复用，后台每天最多自动检查一次更新。"
                />
                {!hasActionableAssets && (
                  <span className="text-xs xq-text-muted truncate">· {readySummary}</span>
                )}
              </div>
              <button
                type="button"
                disabled={assetLoading}
                onClick={() => void refreshAssetCatalog(false, true)}
                className="px-2 py-1 rounded-md text-xs xq-text-secondary hover:text-[var(--xq-text-primary)] hover:bg-[var(--xq-bg-hover)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 shrink-0"
              >
                <RefreshCw className={`w-3 h-3 ${assetLoading ? 'animate-spin' : ''}`} />
                <span>{assetLoading ? '检查中…' : '检查更新'}</span>
              </button>
            </div>

            {assetCatalog?.remoteNotice && (
              <div className="text-[11px] xq-text-muted leading-snug">
                {assetCatalog.remoteNotice}
              </div>
            )}
            {assetMessage && (
              <div className="text-[11px] text-[var(--xq-accent-gold)] leading-snug">
                {assetMessage}
              </div>
            )}

            {hasActionableAssets && mergedAssetItems.length > 0 && (
              <div className="space-y-1.5">
                {mergedAssetItems.map((merged) => {
                  const item = merged.primary!;
                  const progressHere =
                    (assetProgress && assetProgress.assetId === item.id
                      ? assetProgress
                      : null) ??
                    (assetProgress &&
                    merged.extras.some((e) => e.id === assetProgress.assetId)
                      ? assetProgress
                      : null);
                  const pct =
                    progressHere && progressHere.total > 0
                      ? Math.min(100, Math.round((progressHere.loaded / progressHere.total) * 100))
                      : null;
                  const primaryDownload = getDownloadBtnState(item.id, '下载');
                  const sizeLabel = formatAssetSize(item.size);
                  const isReady = item.bundled || (item.installed && item.active);
                  const isTbExternalMuted = isReady && item.kind === 'tablebase' && !engineIsBuiltin;
                  const canSwitchToBuiltin = isSwitchableOverride(merged);

                  return (
                    <div
                      key={merged.kind}
                      className="px-2.5 py-2 rounded border xq-border bg-[var(--xq-bg-surface)] space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              isTbExternalMuted
                                ? 'bg-[var(--xq-text-muted)]/50'
                                : isReady
                                  ? 'bg-[var(--xq-accent-jade)]'
                                  : item.installed
                                    ? 'bg-[var(--xq-accent-gold)]'
                                    : 'bg-[var(--xq-text-muted)]/50'
                            }`}
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-medium xq-text-primary truncate">
                              {friendlyOfficialAssetName(item.name)}
                            </div>
                            <div className="text-[11px] xq-text-muted font-mono-tabular">
                              {isTbExternalMuted ? (
                                <>仅内置引擎可用 · {sizeLabel}</>
                              ) : isReady ? (
                                <>
                                  <span className="text-[var(--xq-accent-jade)] font-medium">
                                    已就绪
                                  </span>{' '}
                                  · {sizeLabel}
                                </>
                              ) : item.installed ? (
                                <>
                                  <span className="text-[var(--xq-accent-gold)] font-medium">
                                    未启用
                                  </span>{' '}
                                  · {sizeLabel}
                                </>
                              ) : (
                                <>
                                  未下载 · {sizeLabel}
                                  {item.requiresAuth ? ' · 需登录' : ''}
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        {(!item.bundled && (!item.installed || !item.active)) ||
                        canSwitchToBuiltin ? (
                          <div className="flex items-center gap-1.5 shrink-0">
                            {!item.bundled && !item.installed ? (
                              <button
                                type="button"
                                disabled={Boolean(assetBusyId) || primaryDownload.busy}
                                onClick={() => void handleInstallAsset(item.id)}
                                className="px-2 py-0.5 rounded text-xs xq-btn-primary inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 font-mono-tabular"
                              >
                                <Download className="w-3 h-3" />
                                <span>{primaryDownload.label}</span>
                              </button>
                            ) : !item.bundled && !item.active ? (
                              <button
                                type="button"
                                disabled={Boolean(assetBusyId)}
                                onClick={() =>
                                  void handleActivateAsset(item.id, item.kind, item.name)
                                }
                                className="px-2 py-0.5 rounded text-xs xq-btn-secondary cursor-pointer disabled:opacity-50"
                              >
                                启用
                              </button>
                            ) : canSwitchToBuiltin ? (
                              <button
                                type="button"
                                disabled={Boolean(assetBusyId)}
                                onClick={() => void handleActivateAsset('__builtin__', item.kind)}
                                className="px-2 py-0.5 rounded text-xs xq-btn-secondary cursor-pointer disabled:opacity-50"
                              >
                                切回内置
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      {merged.extras.length > 0 && (
                        <div className="pt-1.5 border-t xq-border space-y-1">
                          {merged.extras.map((extra) => {
                            const extraDl = getDownloadBtnState(extra.id, '下载');
                            return (
                              <div
                                key={extra.id}
                                className="flex items-center justify-between gap-2 text-xs"
                              >
                                <div className="min-w-0 truncate">
                                  <span className="xq-text-primary font-medium">
                                    {friendlyOfficialAssetName(extra.name)}
                                  </span>
                                  <span className="text-[11px] xq-text-muted font-mono-tabular ml-1.5">
                                    {formatAssetSize(extra.size)}
                                    {extra.requiresAuth ? ' · 需登录' : ''}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  disabled={Boolean(assetBusyId) || extraDl.busy}
                                  onClick={() => void handleInstallAsset(extra.id)}
                                  className="px-2 py-0.5 rounded text-xs xq-btn-primary inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 font-mono-tabular shrink-0"
                                >
                                  <Download className="w-3 h-3" />
                                  <span>{extraDl.label}</span>
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {progressHere && (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[10px] xq-text-muted font-mono-tabular">
                            <span>{progressHere.message}</span>
                            {pct !== null && <span>{pct}%</span>}
                          </div>
                          <div className="h-1 rounded bg-[var(--xq-bg-canvas)] overflow-hidden">
                            <div
                              className="h-full bg-[var(--xq-accent-gold)] transition-all"
                              style={{ width: `${pct ?? 35}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

        </>
      )}

      {activeSettingsTab === 'appearance' && (
      /* 棋具：套系 + 字形/书法收在同一块（界面主题由顶栏切换） */
      <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
        <div className="font-semibold text-xs xq-text-secondary">棋具</div>
        <div className="grid grid-cols-3 gap-1.5">
          {XIANGQI_THEME_LIST.map((item) => {
            const isSelected = boardTheme === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangeBoardTheme(item.id)}
                className={`p-2 rounded-md text-left cursor-pointer flex items-center gap-2 border transition-colors ${
                  isSelected
                    ? 'xq-btn-option-active border-[var(--xq-accent-gold)]'
                    : 'xq-btn-option border-transparent'
                }`}
              >
                <span
                  className="w-8 h-8 rounded-md shrink-0 border-2 flex items-center justify-center gap-0.5 shadow-inner"
                  style={{
                    backgroundColor: item.preview.boardSwatch,
                    borderColor: item.preview.frameSwatch,
                  }}
                  aria-hidden="true"
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full border border-[#A62626]/70"
                    style={{ backgroundColor: item.preview.redPieceSwatch }}
                  />
                  <span
                    className="w-2.5 h-2.5 rounded-full border border-[#D4AF37]/70"
                    style={{ backgroundColor: item.preview.blackPieceSwatch }}
                  />
                </span>
                <span className="min-w-0">
                  <span className="block text-xs font-semibold truncate">{item.name}</span>
                  <span className="block text-[10px] xq-text-muted truncate">{item.pieceLabel}</span>
                </span>
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] xq-text-muted shrink-0 w-7">字形</span>
          <div className="grid grid-cols-2 gap-1 w-[7.5rem] shrink-0">
            <button
              type="button"
              onClick={() => onChangeUseTraditionalChar(false)}
              className={`py-1 rounded-md text-xs cursor-pointer ${
                !useTraditionalChar ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              简体
            </button>
            <button
              type="button"
              onClick={() => onChangeUseTraditionalChar(true)}
              className={`py-1 rounded-md text-xs cursor-pointer ${
                useTraditionalChar ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              繁体
            </button>
          </div>
          <span className="text-[10px] xq-text-muted shrink-0 w-7 text-right">字体</span>
          <div className="grid grid-cols-3 gap-1 flex-1 min-w-0">
            {FONT_SCHEMES.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangeFontScheme(item.id)}
                className={`py-1 px-1 rounded-md text-xs cursor-pointer truncate ${
                  fontScheme === item.id ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
                title={item.desc}
              >
                {item.name}
              </button>
            ))}
          </div>
        </div>
      </div>

      )}

      {activeSettingsTab === 'engine' && (
      /* 引擎核心算力配置 */
      <div className="grid grid-cols-2 gap-3">
        <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
          <div className="font-semibold text-xs xq-text-secondary inline-flex items-center gap-1.5">
            <span>候选变例 (MultiPV)</span>
            <FieldHint
              align="left"
              text="变例越多越耗时，日常推荐 2 变，追求最快出结果选 1 变。"
            />
          </div>
          <div className="grid grid-cols-3 gap-1">
            {([1, 2, 3] as const).map((cnt) => (
              <button
                key={`mpv-${cnt}`}
                type="button"
                onClick={() => onChangeMultiPvCount(cnt)}
                className={`py-1 rounded-md text-xs font-mono-tabular cursor-pointer ${
                  multiPvCount === cnt ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                {cnt === 3 && !canUseProResearch ? '3变 · Pro' : `${cnt}变`}
              </button>
            ))}
          </div>
          <div className="font-semibold text-xs xq-text-secondary inline-flex items-center gap-1.5 pt-1">
            <span>深度封顶</span>
            <FieldHint
              align="left"
              text="默认算到 24 层自动停手，兼顾棋力与发热；深挖复杂残局可切 30 层或不封顶。连续翻谱时会先给短时结果，停住后回到这里的设置。"
            />
          </div>
          <div className="grid grid-cols-4 gap-1">
            <button
              type="button"
              onClick={() => onChangeDepthCeiling(null)}
              title="一直深算，直到停止分析或局面变化"
              className={`py-1 rounded-md text-xs cursor-pointer ${
                depthCeiling == null ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              不封顶
            </button>
            {([18, 24, 30] as const).map((d) => (
              <button
                key={`depth-${d}`}
                type="button"
                onClick={() => onChangeDepthCeiling(d)}
                title={`算到 ${d} 层后停止，兼顾棋力与发热`}
                className={`py-1 rounded-md text-xs font-mono-tabular cursor-pointer ${
                  depthCeiling === d ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                {d}层
              </button>
            ))}
          </div>
          <div className="font-semibold text-xs xq-text-secondary inline-flex items-center gap-1.5 pt-1">
            <span>启动时引擎分析</span>
            <FieldHint
              align="left"
              text="默认待机：启动后不自动算棋，按 A 随时开启；记住上次：沿用上次手动开关；总是开启：启动后自动推演。"
            />
          </div>
          <div className="grid grid-cols-3 gap-1">
            {(
              [
                { value: 'manual', label: '默认待机', title: '启动后不自动消耗算力，按需手动开启' },
                { value: 'remember', label: '记住上次', title: '按上次手动开启或暂停的状态恢复' },
                { value: 'auto', label: '总是开启', title: '每次启动在拆棋区自动开始分析' },
              ] as const
            ).map((opt) => (
              <button
                key={`startup-${opt.value}`}
                type="button"
                onClick={() => onChangeStartupAnalysisMode(opt.value)}
                title={opt.title}
                className={`py-1 rounded-md text-xs cursor-pointer ${
                  startupAnalysisMode === opt.value ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-xs xq-text-secondary inline-flex items-center gap-1.5">
              <span>引擎算力分配</span>
              <FieldHint text="保持「自动」即可，系统会按本机硬件自动平衡棋力与发热；双引擎对比时会自动均分算力。" />
            </span>
          </div>
          <div className="space-y-1.5">
            <div>
              <div className="text-[11px] xq-text-muted mb-1">CPU 线程</div>
              <div className="grid grid-cols-4 gap-1">
                {(() => {
                  const maxCpus =
                    typeof navigator !== 'undefined' && navigator.hardwareConcurrency
                      ? navigator.hardwareConcurrency
                      : 8;
                  const baseOpts: Array<{ value: string; label: string; disabled?: boolean }> = [
                    { value: '', label: effectiveThreads ? `自动 (${effectiveThreads})` : '自动' },
                    { value: '2', label: '2', disabled: maxCpus < 2 },
                    { value: '4', label: '4', disabled: maxCpus < 4 },
                    { value: '8', label: '8', disabled: maxCpus < 8 },
                  ];
                  const custom =
                    threads && !['', '2', '4', '8'].includes(threads)
                      ? [{ value: threads, label: threads, disabled: false }]
                      : [];
                  return baseOpts.concat(custom).map((opt) => (
                    <button
                      key={`threads-${opt.value || 'auto'}`}
                      type="button"
                      disabled={opt.disabled && threads !== opt.value}
                      onClick={() => onChangeThreads?.(opt.value)}
                      className={`py-1 rounded-md text-xs font-mono-tabular cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                        threads === opt.value ? 'xq-btn-option-active' : 'xq-btn-option'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ));
                })()}
              </div>
            </div>
            <div>
              <div className="flex items-center gap-1 text-[11px] xq-text-muted mb-1">
                <span>内存缓存</span>
                <FieldHint
                  align="left"
                  text="引擎用来记住已算过局面的内存空间（即 Hash 置换表）。适当调大可减少重复计算、提升长考棋力，日常保持「自动」即可。"
                />
              </div>
              <div className="grid grid-cols-4 gap-1">
                {(
                  [
                    {
                      value: '',
                      label: effectiveHashMb ? `自动 (${effectiveHashMb}M)` : '自动 (128M)',
                    },
                    { value: '128', label: '128M' },
                    { value: '256', label: '256M' },
                    { value: '512', label: '512M' },
                  ] as Array<{ value: string; label: string }>
                )
                  .concat(
                    hashMb && !['', '128', '256', '512'].includes(hashMb)
                      ? [{ value: hashMb, label: hashMb === '1024' ? '1G' : `${hashMb}M` }]
                      : [],
                  )
                  .map((opt) => (
                    <button
                      key={`hash-${opt.value || 'auto'}`}
                      type="button"
                      onClick={() => onChangeHashMb?.(opt.value)}
                      className={`py-1 rounded-md text-xs font-mono-tabular cursor-pointer ${
                        hashMb === opt.value ? 'xq-btn-option-active' : 'xq-btn-option'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
              </div>
            </div>
          </div>
          {quotaPreview.isSplit && (
            <div className="text-[11px] text-[var(--xq-accent-gold)] font-mono-tabular">
              双引擎并行中：已自动均分算力，每引擎 {quotaPreview.threadsPerSlot} 线程 /{' '}
              {quotaPreview.hashMbPerSlot} MB 内存
            </div>
          )}
        </div>
      </div>

      )}

      {activeSettingsTab === 'appearance' && (
      /* 字号、路数坐标与音效 */
      <div className="space-y-2.5">
        <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-xs xq-text-secondary">界面字号</span>
            <FieldHint align="left" text="仅放大文字与控件，棋盘自动铺满可用空间。" />
          </div>
          <div className="flex items-center flex-wrap gap-1.5">
            {(
              [
                { id: 'standard', label: '标准 100%' },
                { id: 'large', label: '大 112%' },
                { id: 'xlarge', label: '特大 125%' },
              ] as const
            ).map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => onChangeFontScale(s.id)}
                className={`px-2.5 py-1 rounded-md text-xs cursor-pointer whitespace-nowrap ${
                  fontScale === s.id ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between cursor-pointer">
            <span className="font-semibold text-xs xq-text-secondary">
              棋盘路数坐标 (九~一 / 1~9)
            </span>
            <input
              type="checkbox"
              checked={showBoardCoordinates}
              onChange={(e) => onChangeShowBoardCoordinates(e.target.checked)}
              className="w-4 h-4 accent-[var(--xq-accent-primary)]"
            />
          </label>

          <label className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between cursor-pointer">
            <span className="font-semibold text-xs xq-text-secondary">落子木纹音效</span>
            <input
              type="checkbox"
              checked={soundEnabled}
              onChange={(e) => onChangeSoundEnabled(e.target.checked)}
              className="w-4 h-4 accent-[var(--xq-accent-primary)]"
            />
          </label>
        </div>

        {onChangeAutoDownloadUpdate && (
          <label className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between gap-2 cursor-pointer">
            <div className="flex items-center gap-1.5">
              <span className="font-semibold text-xs xq-text-secondary">后台自动下载新版本</span>
              <FieldHint
                align="left"
                text="检测到新版本时静默在后台下载，不自动重启打断对局，由你决定何时重启更新。"
              />
            </div>
            <input
              type="checkbox"
              checked={autoDownloadUpdate}
              onChange={(e) => onChangeAutoDownloadUpdate(e.target.checked)}
              className="w-4 h-4 accent-[var(--xq-accent-primary)]"
            />
          </label>
        )}
      </div>

      )}

        </div>
      </div>

      {/* 底部固定关于栏 + 完成按钮 */}
      <div className="shrink-0 px-5 py-3 border-t xq-border space-y-1.5">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center flex-wrap gap-2 text-xs xq-text-muted">
            <Info className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
            <span className="font-mono-tabular">关于：象棋X Desktop {versionLabel}</span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={onOpenWebsite}
              title={`访问官网 ${displaySiteUrl}`}
              className="hover:text-[var(--xq-accent-gold)] hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <span>{WEBSITE_LABEL}</span>
              <ExternalLink className="w-3 h-3" />
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              disabled={updateChecking}
              onClick={onCheckForUpdates}
              className="text-[var(--xq-accent-gold)] font-medium hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-60"
            >
              {updateChecking && <RefreshCw className="w-3 h-3 animate-spin" />}
              <span>
                {updateChecking
                  ? '正在检查…'
                  : hasManualCheckResult && updateInfo?.status === 'up_to_date'
                    ? '✓ 已是最新版本'
                    : '检查更新'}
              </span>
            </button>
            {hasUpdate && (
              <>
                <span aria-hidden="true">·</span>
                <span
                  className="text-[var(--xq-accent-gold)] font-semibold font-mono-tabular"
                  title={
                    updateReady
                      ? updateInstalledOnDisk
                        ? '已下载就绪，点击重启更新或下次启动生效'
                        : '已下载就绪，点击重启更新生效'
                      : undefined
                  }
                >
                  {updateReady ? `新版本 ${latestLabel} 已就绪` : `发现新版本 ${latestLabel}`}
                </span>
                {onOneClickUpdate && (
                  <button
                    type="button"
                    disabled={updateDownloading}
                    onClick={onOneClickUpdate}
                    className="px-2 py-0.5 rounded xq-btn-primary text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                  >
                    <Download className="w-3 h-3" />
                    <span>
                      {updateDownloading
                        ? updateDownloadProgress?.total
                          ? `下载中 ${Math.min(100, Math.round((updateDownloadProgress.downloaded / updateDownloadProgress.total) * 100))}%`
                          : '下载中…'
                        : updateReady
                          ? '重启更新'
                          : '更新'}
                    </span>
                  </button>
                )}
                {onOpenDownloadPage && (
                  <button
                    type="button"
                    disabled={updateDownloading}
                    onClick={onOpenDownloadPage}
                    className="px-2 py-0.5 rounded xq-btn-secondary text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>手动下载</span>
                  </button>
                )}
              </>
            )}
            {!hasUpdate &&
              hasManualCheckResult &&
              updateInfo &&
              updateInfo.status !== 'up_to_date' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[var(--xq-accent-amber)]">{updateInfo.message}</span>
                </>
              )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-md xq-btn-primary text-[0.8125rem] cursor-pointer shrink-0"
          >
            完成
          </button>
        </div>

        {hasUpdate && updateInfo?.notes && (
          <div className="text-[11px] xq-text-secondary truncate" title={updateInfo.notes}>
            新版本说明：{updateInfo.notes}
          </div>
        )}
      </div>
    </div>
  );
};
