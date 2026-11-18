import React from 'react';
import { Upload, X } from 'lucide-react';
import type { LibraryBackupImportStrategy, LibraryGameItem } from '../types/xiangqi';

export interface AppTopBannersProps {
  isRootFileDragging: boolean;
  hasShareSession: boolean;
  shareBannerDismissed: boolean;
  currentPly: number;
  totalMoves: number;
  onDismissShareBanner: () => void;
  pendingDroppedBackup: { fileName: string; games: LibraryGameItem[] } | null;
  onRestoreBackup: (games: LibraryGameItem[], strategy: LibraryBackupImportStrategy) => Promise<unknown>;
  onDismissDroppedBackup: () => void;
  importBannerMessage: string | null;
  onDismissImportBanner: () => void;
}

export const AppTopBanners: React.FC<AppTopBannersProps> = ({
  isRootFileDragging,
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
          <button type="button" onClick={() => { void onRestoreBackup(pendingDroppedBackup.games, 'merge').then(onDismissDroppedBackup); }} className="px-2.5 py-1 rounded xq-btn-primary cursor-pointer">合并去重导入</button>
          <button type="button" onClick={() => { void onRestoreBackup(pendingDroppedBackup.games, 'replace').then(onDismissDroppedBackup); }} className="px-2.5 py-1 rounded xq-btn-danger cursor-pointer">覆盖当前库</button>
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
