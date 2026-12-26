import React from 'react';
import { CheckCircle2, Download, Upload, X } from 'lucide-react';
import type { UpdateDownloadProgress } from '../appBridge';
import type { LinkMode, LinkUiState, StylePreset } from '../types/link';
import type {
  LibraryBackupImportStrategy,
  LibraryFolder,
  LibraryGameItem,
  MistakeCardItem,
  WorkspaceMode,
} from '../types/xiangqi';
const LinkSessionBar = React.lazy(() =>
  import('./link/LinkPanel').then((m) => ({ default: m.LinkSessionBar })),
);

export interface AppTopBannersProps {
  isRootFileDragging: boolean;
  linkUiState?: LinkUiState;
  linkStylePreset?: StylePreset;
  emergencyHotkey?: string;
  workspace?: WorkspaceMode;
  linkResyncing?: boolean;
  linkModeSwitching?: boolean;
  canLinkAutoPlay?: boolean;
  linkDetachedFromLive?: boolean;
  pendingLinkAutoPlayRiskConfirm?: boolean;
  onConfirmLinkAutoPlayRisk?: () => void;
  onCancelLinkAutoPlayRisk?: () => void;
  onUpgradeLinkToFullPower?: () => void;
  onDismissLinkFullPowerSuggestion?: () => void;
  onSwitchLinkMode?: (mode: LinkMode) => void;
  onRequireAutoPlayAccount?: () => void;
  onSnapLinkToLive?: () => void;
  onPauseLink?: () => void;
  onResumeLink?: () => void;
  onResyncLink?: () => void;
  onToggleLinkSideToMove?: () => void;
  onToggleLinkOurSide?: () => void;
  onActivateLinkTargetWindow?: () => void;
  onOpenLinkModal?: (tab?: 'setup' | 'calibrate') => void;
  linkWindowPinned?: boolean;
  onToggleLinkWindowPin?: () => void;
  onEnterLinkMiniMode?: () => void;
  onDisconnectLink?: () => void;
  onReturnToStudy?: () => void;
  showUpdateBanner?: boolean;
  currentVersion?: string;
  latestVersion?: string | null;
  updateNotes?: string | null;
  onOneClickUpdate?: () => void;
  updateDownloading?: boolean;
  updateDownloadProgress?: UpdateDownloadProgress | null;
  updateReadyVersion?: string | null;
  updateInstalledOnDisk?: boolean;
  onOpenUpdateDownload?: () => void;
  onOpenUpdateDetails?: () => void;
  onDismissUpdateBanner?: () => void;
  showWelcomeGuide?: boolean;
  welcomeAssetsReady?: boolean;
  onOpenAssetsSettings?: () => void;
  onWelcomeStartAnalysis?: () => void;
  onWelcomeStartPlay?: () => void;
  onWelcomeOpenLink?: () => void;
  onDismissWelcomeGuide?: () => void;
  hasShareSession: boolean;
  shareBannerDismissed: boolean;
  currentPly: number;
  totalMoves: number;
  onDismissShareBanner: () => void;
  pendingDroppedBackup: {
    fileName: string;
    games: LibraryGameItem[];
    folders?: LibraryFolder[];
    mistakeCards?: MistakeCardItem[];
  } | null;
  onRestoreBackup: (
    games: LibraryGameItem[],
    strategy: LibraryBackupImportStrategy,
    folders?: LibraryFolder[],
    mistakeCards?: MistakeCardItem[],
  ) => Promise<unknown>;
  onDismissDroppedBackup: () => void;
  importBannerMessage: string | null;
  onDismissImportBanner: () => void;
}

function formatVer(v?: string | null): string {
  const t = (v ?? '').trim();
  if (!t) return '';
  return /^[vV]/.test(t) ? t : `v${t}`;
}

function formatProgress(p?: UpdateDownloadProgress | null): string {
  if (!p || p.total <= 0) return '下载中…';
  return `下载中 ${Math.min(100, Math.round((p.downloaded / p.total) * 100))}%`;
}

export const AppTopBanners: React.FC<AppTopBannersProps> = ({
  isRootFileDragging,
  linkUiState,
  linkStylePreset,
  emergencyHotkey = 'CommandOrControl+Alt+P',
  workspace = 'study',
  linkResyncing = false,
  linkModeSwitching = false,
  canLinkAutoPlay = true,
  linkDetachedFromLive = false,
  pendingLinkAutoPlayRiskConfirm = false,
  onConfirmLinkAutoPlayRisk,
  onCancelLinkAutoPlayRisk,
  onUpgradeLinkToFullPower,
  onDismissLinkFullPowerSuggestion,
  onSwitchLinkMode,
  onRequireAutoPlayAccount,
  onSnapLinkToLive,
  onPauseLink,
  onResumeLink,
  onResyncLink,
  onToggleLinkSideToMove,
  onToggleLinkOurSide,
  onActivateLinkTargetWindow,
  onOpenLinkModal,
  linkWindowPinned = false,
  onToggleLinkWindowPin,
  onEnterLinkMiniMode,
  onDisconnectLink,
  onReturnToStudy,
  showUpdateBanner = false,
  currentVersion = '1.0.0',
  latestVersion = null,
  updateNotes = null,
  onOneClickUpdate,
  updateDownloading = false,
  updateDownloadProgress = null,
  updateReadyVersion = null,
  updateInstalledOnDisk = false,
  onOpenUpdateDownload,
  onOpenUpdateDetails,
  onDismissUpdateBanner,
  showWelcomeGuide = false,
  welcomeAssetsReady = true,
  onOpenAssetsSettings,
  onWelcomeStartAnalysis,
  onWelcomeStartPlay,
  onWelcomeOpenLink,
  onDismissWelcomeGuide,
  hasShareSession,
  shareBannerDismissed,
  currentPly,
  totalMoves,
  onDismissShareBanner,
  pendingDroppedBackup,
  onRestoreBackup,
  onDismissDroppedBackup,
  importBannerMessage,
  onDismissImportBanner,
}) => (
  <>
    {showWelcomeGuide && (
      <div className="px-6 py-1.5 border-b border-[var(--xq-accent-jade)]/45 bg-[var(--xq-accent-jade)]/10 flex items-center justify-between gap-3 text-xs shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <CheckCircle2 className="w-3.5 h-3.5 text-[var(--xq-accent-jade)] shrink-0" />
          <span className="xq-text-primary truncate">
            {welcomeAssetsReady
              ? '引擎、开局库与残局库已就绪，离线即可使用。'
              : '首次使用提示：内置引擎资源尚未就绪，前往设置可查看状态或导入本地引擎。'}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {welcomeAssetsReady ? (
            <>
              {onWelcomeStartAnalysis && (
                <button
                  type="button"
                  onClick={onWelcomeStartAnalysis}
                  className="px-2 py-0.5 rounded xq-btn-primary cursor-pointer"
                >
                  开始分析
                </button>
              )}
              {onWelcomeStartPlay && (
                <button
                  type="button"
                  onClick={onWelcomeStartPlay}
                  className="px-2 py-0.5 rounded xq-btn-secondary cursor-pointer"
                >
                  人机对弈
                </button>
              )}
              {onWelcomeOpenLink && (
                <button
                  type="button"
                  onClick={onWelcomeOpenLink}
                  className="px-2 py-0.5 rounded xq-btn-secondary cursor-pointer"
                >
                  连线观棋
                </button>
              )}
            </>
          ) : (
            onOpenAssetsSettings && (
              <button
                type="button"
                onClick={onOpenAssetsSettings}
                className="px-2 py-0.5 rounded xq-btn-primary cursor-pointer"
              >
                前往设置
              </button>
            )
          )}
          {onDismissWelcomeGuide && (
            <button
              type="button"
              onClick={onDismissWelcomeGuide}
              aria-label="关闭引导提示"
              className="p-1 rounded xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    )}
    {showUpdateBanner && latestVersion && (() => {
      const updateReady = Boolean(updateReadyVersion && updateReadyVersion === latestVersion);
      return (
      <div className="px-6 py-1.5 border-b border-[var(--xq-accent-gold)]/55 bg-[var(--xq-accent-gold)]/10 flex items-center justify-between gap-3 text-xs shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Download className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
          <span className="font-medium xq-text-primary shrink-0">
            {updateReady
              ? `新版本 ${formatVer(latestVersion)} 已下载就绪（${updateInstalledOnDisk ? '下次启动或立即重启生效' : '重启后生效'}）`
              : `发现象棋X新版本 ${formatVer(latestVersion)}（当前 ${formatVer(currentVersion)}）`}
          </span>
          {updateNotes && (
            <span className="xq-text-secondary truncate" title={updateNotes}>
              · {updateNotes}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {onOpenUpdateDetails && (
            <button
              type="button"
              onClick={onOpenUpdateDetails}
              className="px-2 py-0.5 rounded xq-btn-secondary cursor-pointer"
            >
              查看详情
            </button>
          )}
          {onOneClickUpdate && (
            <button
              type="button"
              disabled={updateDownloading}
              onClick={onOneClickUpdate}
              className="px-2.5 py-0.5 rounded xq-btn-primary cursor-pointer disabled:opacity-60"
            >
              {updateDownloading
                ? formatProgress(updateDownloadProgress)
                : updateReady
                  ? '重启更新'
                  : '更新'}
            </button>
          )}
          {onOpenUpdateDownload && (
            <button
              type="button"
              disabled={updateDownloading}
              onClick={onOpenUpdateDownload}
              className="px-2 py-0.5 rounded xq-btn-secondary cursor-pointer disabled:opacity-60"
            >
              手动下载
            </button>
          )}
          {onDismissUpdateBanner && (
            <button
              type="button"
              onClick={onDismissUpdateBanner}
              aria-label="暂不提示此版本"
              className="p-1 rounded xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
      );
    })()}
    {linkUiState?.active && (
      <React.Suspense fallback={null}>
      <LinkSessionBar
        uiState={linkUiState}
        stylePreset={linkStylePreset}
        emergencyHotkey={emergencyHotkey}
        workspace={workspace}
        resyncing={linkResyncing}
        modeSwitching={linkModeSwitching}
        canLinkAutoPlay={canLinkAutoPlay}
        isDetachedFromLive={linkDetachedFromLive}
        pendingAutoPlayRiskConfirm={pendingLinkAutoPlayRiskConfirm}
        onConfirmAutoPlayRisk={onConfirmLinkAutoPlayRisk}
        onCancelAutoPlayRisk={onCancelLinkAutoPlayRisk}
        onUpgradeToFullPower={onUpgradeLinkToFullPower}
        onDismissFullPowerSuggestion={onDismissLinkFullPowerSuggestion}
        onSwitchMode={onSwitchLinkMode}
        onRequireAutoPlayAccount={onRequireAutoPlayAccount}
        onSnapToLive={onSnapLinkToLive}
        onPause={() => onPauseLink?.()}
        onResume={() => onResumeLink?.()}
        onQuickResync={onResyncLink ? () => onResyncLink() : undefined}
        onToggleSideToMove={onToggleLinkSideToMove}
        onToggleOurSide={onToggleLinkOurSide}
        onActivateTargetWindow={onActivateLinkTargetWindow}
        onOpenModal={(tab) => onOpenLinkModal?.(tab)}
        windowPinned={linkWindowPinned}
        onToggleWindowPin={onToggleLinkWindowPin}
        onEnterMiniMode={onEnterLinkMiniMode}
        onDisconnect={() => onDisconnectLink?.()}
        onReturnToStudy={onReturnToStudy}
      />
      </React.Suspense>
    )}
    {isRootFileDragging && (
      <div className="fixed inset-0 z-50 bg-[var(--xq-bg-backdrop)] backdrop-blur-[2px] flex items-center justify-center p-4 pointer-events-none">
        <div className="max-w-md w-full rounded-xl border-2 border-dashed border-[var(--xq-accent-gold)] bg-[var(--xq-bg-surface)] p-6 text-center shadow-2xl space-y-2">
          <Upload className="w-8 h-8 text-[var(--xq-accent-gold)] mx-auto" />
          <div className="font-serif-sc font-bold text-base xq-text-primary">松开即可导入棋谱或恢复备份</div>
          <p className="text-xs xq-text-secondary">支持 .pgn（UTF-8 / GB18030）、明文 .xqf、.fen 及 象棋X .json 棋谱库备份</p>
        </div>
      </div>
    )}

    {pendingDroppedBackup && (
      <div className="px-6 py-2 border-b border-[var(--xq-accent-gold)]/55 bg-[var(--xq-accent-gold)]/10 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
        <span className="font-medium xq-text-primary">已拖入棋谱库备份「{pendingDroppedBackup.fileName}」（共 {pendingDroppedBackup.games.length} 局）：</span>
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => { void onRestoreBackup(pendingDroppedBackup.games, 'merge', pendingDroppedBackup.folders, pendingDroppedBackup.mistakeCards).then(onDismissDroppedBackup); }} className="px-2.5 py-1 rounded xq-btn-primary cursor-pointer">合并去重导入</button>
          <button type="button" onClick={() => { void onRestoreBackup(pendingDroppedBackup.games, 'replace', pendingDroppedBackup.folders, pendingDroppedBackup.mistakeCards).then(onDismissDroppedBackup); }} className="px-2.5 py-1 rounded xq-btn-danger cursor-pointer">覆盖当前库</button>
          <button type="button" onClick={onDismissDroppedBackup} className="px-2.5 py-1 rounded xq-btn-secondary cursor-pointer">取消</button>
        </div>
      </div>
    )}

    {((hasShareSession && !shareBannerDismissed) || importBannerMessage) && (
      <div
        role="status"
        aria-live="polite"
        className="fixed top-12 left-1/2 -translate-x-1/2 z-40 flex flex-col items-center gap-1.5 pointer-events-none max-w-xl w-[calc(100vw-2rem)]"
      >
        {hasShareSession && !shareBannerDismissed && (
          <div className="pointer-events-auto px-3 py-1.5 rounded-lg border xq-border-strong bg-[var(--xq-bg-elevated)]/95 backdrop-blur-xs shadow-lg flex items-center gap-2 text-xs max-w-full">
            <span className="xq-text-primary truncate">已通过分享链接载入对局（第 {currentPly}/{totalMoves} 手）· 可直接步进看谱或自由拆棋</span>
            <button type="button" onClick={onDismissShareBanner} aria-label="关闭分享提示" className="p-0.5 rounded xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer shrink-0">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        {importBannerMessage && (
          <div className="pointer-events-auto px-3 py-1.5 rounded-lg border border-[var(--xq-accent-gold)]/55 bg-[var(--xq-bg-elevated)]/95 backdrop-blur-xs shadow-lg flex items-center gap-2 text-xs max-w-full">
            <span className="text-[var(--xq-accent-gold)] font-medium truncate">{importBannerMessage}</span>
            <button type="button" onClick={onDismissImportBanner} aria-label="关闭导入提示" className="p-0.5 rounded xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer shrink-0">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    )}
  </>
);
