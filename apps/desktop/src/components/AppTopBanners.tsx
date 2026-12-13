import React from 'react';
import { Download, ShieldAlert, Upload, X } from 'lucide-react';
import type { UpdateDownloadProgress } from '../appBridge';
import { formatHotkeyLabel } from '../linkBridge';
import type {
  LibraryBackupImportStrategy,
  LibraryFolder,
  LibraryGameItem,
  MistakeCardItem,
} from '../types/xiangqi';

export interface AppTopBannersProps {
  isRootFileDragging: boolean;
  isAutoPlayActive?: boolean;
  emergencyHotkey?: string;
  onEmergencyPauseAutoPlay?: () => void;
  showUpdateBanner?: boolean;
  currentVersion?: string;
  latestVersion?: string | null;
  updateNotes?: string | null;
  onOneClickUpdate?: () => void;
  updateDownloading?: boolean;
  updateDownloadProgress?: UpdateDownloadProgress | null;
  onOpenUpdateDownload?: () => void;
  onOpenUpdateDetails?: () => void;
  onDismissUpdateBanner?: () => void;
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
  isAutoPlayActive = false,
  emergencyHotkey = 'CommandOrControl+Alt+P',
  onEmergencyPauseAutoPlay,
  showUpdateBanner = false,
  currentVersion = '1.0.0',
  latestVersion = null,
  updateNotes = null,
  onOneClickUpdate,
  updateDownloading = false,
  updateDownloadProgress = null,
  onOpenUpdateDownload,
  onOpenUpdateDetails,
  onDismissUpdateBanner,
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
    {showUpdateBanner && latestVersion && (
      <div className="px-6 py-1.5 border-b border-[var(--xq-accent-gold)]/55 bg-[var(--xq-accent-gold)]/10 flex items-center justify-between gap-3 text-xs shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Download className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
          <span className="font-medium xq-text-primary shrink-0">
            发现象棋X新版本 {formatVer(latestVersion)}（当前 {formatVer(currentVersion)}）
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
              {updateDownloading ? formatProgress(updateDownloadProgress) : '一键更新'}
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
    )}
    {isAutoPlayActive && (() => {
      const hotkeyLabel = formatHotkeyLabel(emergencyHotkey);
      return (
        <div className="px-6 py-1.5 border-b border-[var(--xq-accent-crimson)]/50 bg-[var(--xq-accent-crimson)]/15 flex items-center justify-between gap-2 text-xs shrink-0">
          <span className="flex items-center gap-1.5 text-[var(--xq-accent-crimson)] font-semibold min-w-0">
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            <span className="shrink-0">自动走棋运行中</span>
            <span aria-hidden="true" className="opacity-60">·</span>
            <span className="flex items-center gap-1 min-w-0 truncate">
              <span>按</span>
              <kbd className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-surface)] border border-[var(--xq-accent-crimson)]/35 font-mono-tabular text-[0.7rem] xq-text-primary shrink-0">
                {hotkeyLabel}
              </kbd>
              <span>或手动暂停</span>
            </span>
            <span className="xq-text-secondary font-normal hidden md:inline shrink-0">
              （请遵守平台规则，风险自担）
            </span>
          </span>
          {onEmergencyPauseAutoPlay && (
            <button
              type="button"
              onClick={onEmergencyPauseAutoPlay}
              title={`按 ${hotkeyLabel} 或点击此处立即暂停自动走棋`}
              className="px-2.5 py-0.5 rounded xq-btn-danger text-xs cursor-pointer shrink-0"
            >
              立即暂停
            </button>
          )}
        </div>
      );
    })()}
    {isRootFileDragging && (
      <div className="fixed inset-0 z-50 bg-[var(--xq-bg-backdrop)] backdrop-blur-[2px] flex items-center justify-center p-4 pointer-events-none">
        <div className="max-w-md w-full rounded-xl border-2 border-dashed border-[var(--xq-accent-gold)] bg-[var(--xq-bg-surface)] p-6 text-center shadow-2xl space-y-2">
          <Upload className="w-8 h-8 text-[var(--xq-accent-gold)] mx-auto" />
          <div className="font-serif-sc font-bold text-base xq-text-primary">松开即可导入棋谱或恢复备份</div>
          <p className="text-xs xq-text-secondary">支持 .pgn（UTF-8 / GB18030）、明文 .xqf、.fen 及 象棋X .json 棋谱库备份</p>
        </div>
      </div>
    )}

    {hasShareSession && !shareBannerDismissed && (
      <div className="px-6 py-1.5 border-b xq-border bg-[var(--xq-bg-elevated)] flex items-center justify-between gap-2 text-xs shrink-0">
        <span className="xq-text-primary truncate">已通过分享链接载入对局（第 {currentPly}/{totalMoves} 手）· 可直接步进看谱或自由拆棋</span>
        <button type="button" onClick={onDismissShareBanner} aria-label="关闭分享提示" className="p-1 rounded xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer shrink-0">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    )}

    {pendingDroppedBackup && (
      <div className="px-6 py-2 border-b border-[var(--xq-accent-gold)]/55 bg-[var(--xq-accent-gold)]/10 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
        <span className="font-medium xq-text-primary">已拖入棋谱库备份「{pendingDroppedBackup.fileName}」（共 {pendingDroppedBackup.games.length} 局）：</span>
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => { void onRestoreBackup(pendingDroppedBackup.games, 'merge', pendingDroppedBackup.folders, pendingDroppedBackup.mistakeCards).then(onDismissDroppedBackup); }} className="px-2.5 py-1 rounded xq-btn-primary cursor-pointer">合并去重导入</button>
          <button type="button" onClick={() => { void onRestoreBackup(pendingDroppedBackup.games, 'replace', pendingDroppedBackup.folders, pendingDroppedBackup.mistakeCards).then(onDismissDroppedBackup); }} className="px-2.5 py-1 rounded xq-btn-danger cursor-pointer">覆盖当前库</button>
          <button type="button" onClick={onDismissDroppedBackup} className="px-2 py-1 rounded xq-btn-secondary cursor-pointer">取消</button>
        </div>
      </div>
    )}

    {importBannerMessage && (
      <div className="px-6 py-1.5 border-b xq-border bg-[var(--xq-bg-elevated)] flex items-center justify-between gap-2 text-xs shrink-0">
        <span className="text-[var(--xq-accent-gold)] font-medium truncate">{importBannerMessage}</span>
        <button type="button" onClick={onDismissImportBanner} aria-label="关闭导入提示" className="p-1 rounded xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer shrink-0">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    )}
  </>
);
