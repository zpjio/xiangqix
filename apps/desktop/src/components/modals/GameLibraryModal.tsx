import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  Clock,
  Cloud,
  Database,
  Download,
  Edit3,
  Folder,
  FolderOpen,
  FolderPlus,
  GitMerge,
  Lock,
  Play,
  RefreshCw,
  Search,
  Star,
  Tag,
  Target,
  Trash2,
  X,
} from 'lucide-react';
import {
  type CloudContentPackSummary,
  cloudDownloadContentPack,
  cloudListContentPacks,
} from '../../cloudBridge';
import type {
  BatchImportOutcome,
  LibraryBackupImportStrategy,
  LibraryFolder,
  LibraryGameItem,
  MaterialFilterId,
  MistakeCardItem,
  PositionSearchHit,
} from '../../types/xiangqi';
import {
  type BookmarkEntityType,
  type BookmarkRecord,
  bookmarksDelete,
  bookmarksList,
  bookmarksUpsert,
  isTauriRuntime,
  syncExportChangesetFile,
  syncImportChangesetFile,
} from '../../engineBridge';
import { downloadLibraryBackupJson, parseImportedGameFile } from '../../utils/fileImportExport';
import {
  computeGamePreviewStages,
  DEFAULT_SYSTEM_FOLDERS,
  RECENT_GAMES_CAP,
  formatMaterialSummaryLabel,
  MATERIAL_FILTERS,
  matchesMaterialFilter,
} from '../../utils/libraryRepository';
import { parseFenToPieces } from '../../utils/xiangqiRules';
import { MiniBoardPreview } from '../MiniBoardPreview';
import { ThemeSelect } from '../ThemeSelect';

export interface GameLibraryModalProps {
  useTraditionalChar: boolean;
  libraryGames: LibraryGameItem[];
  libraryFolders?: LibraryFolder[];
  mistakeCards?: MistakeCardItem[];
  initialLibrarySearch?: string | null;
  positionSearchHits?: PositionSearchHit[];
  positionSearchActive?: boolean;
  canSaveCurrentGame?: boolean;
  isExistingUserSave?: boolean;
  onClose: () => void;
  onTogglePositionSearchMode?: (active: boolean) => void;
  onLoadLibraryGameAtHit?: (hit: PositionSearchHit, applyMirror: boolean) => void;
  onExportLibraryBackup?: () => Promise<{
    gameCount: number;
    folderCount: number;
    mistakeCount: number;
  }>;
  onRestoreLibraryBackup?: (
    games: LibraryGameItem[],
    strategy: LibraryBackupImportStrategy,
    folders?: LibraryFolder[],
    mistakeCards?: MistakeCardItem[],
  ) => Promise<{ addedCount: number; updatedCount: number }>;
  onBatchImportLibraryFiles?: (
    files: File[],
    targetFolderId?: string | null,
  ) => Promise<BatchImportOutcome>;
  onCreateLibraryFolder?: (name: string) => LibraryFolder | null;
  onRenameLibraryFolder?: (folderId: string, name: string) => void;
  onDeleteLibraryFolder?: (folderId: string) => void;
  onToggleGameFolder?: (gameId: string, folderId: string) => void;
  onUpdateGameTags?: (gameId: string, tags: string[]) => void;
  onStartMistakeDrill?: (cardIds?: string[]) => void;
  onDeleteMistakeCard?: (cardId: string) => void;
  onLoadLibraryGame: (game: LibraryGameItem) => void;
  onPromoteRecentGame?: (id: string) => void;
  onToggleLibraryFavorite: (id: string) => void;
  onDeleteLibraryGame: (id: string) => void;
  onSaveCurrentGame?: () => void;
  onDownloadLibraryPgn?: (id: string) => void;
  onExportLibraryGame?: (game: LibraryGameItem) => void;
  currentFen?: string;
  onApplyFen?: (
    fen: string,
    options?: { flipped?: boolean; targetWorkspace?: 'study' | 'setup' },
  ) => boolean;
  onRefreshLibrary?: () => Promise<void>;
  showCloudNudge?: boolean;
  localLibraryGameCount?: number;
  onOpenCloudAccountModal?: () => void;
  onDismissCloudNudge?: (permanent: boolean) => void;
}

export const GameLibraryModal: React.FC<GameLibraryModalProps> = ({
  useTraditionalChar,
  libraryGames,
  libraryFolders = [],
  mistakeCards = [],
  initialLibrarySearch = null,
  positionSearchHits = [],
  positionSearchActive = false,
  canSaveCurrentGame = false,
  isExistingUserSave = false,
  onClose,
  onTogglePositionSearchMode,
  onLoadLibraryGameAtHit,
  onExportLibraryBackup,
  onRestoreLibraryBackup,
  onBatchImportLibraryFiles,
  onCreateLibraryFolder,
  onRenameLibraryFolder,
  onDeleteLibraryFolder,
  onToggleGameFolder,
  onUpdateGameTags,
  onStartMistakeDrill,
  onDeleteMistakeCard,
  onLoadLibraryGame,
  onPromoteRecentGame,
  onToggleLibraryFavorite,
  onDeleteLibraryGame,
  onSaveCurrentGame,
  onDownloadLibraryPgn,
  onExportLibraryGame,
  currentFen,
  onApplyFen,
  onRefreshLibrary,
  showCloudNudge = false,
  localLibraryGameCount,
  onOpenCloudAccountModal,
  onDismissCloudNudge,
}) => {
  const [libCategory, setLibCategory] = useState<string>('all');
  const [libResultFilter, setLibResultFilter] = useState<string>('all');
  const [libMaterialFilter, setLibMaterialFilter] = useState<MaterialFilterId>('all');
  const [libSortBy, setLibSortBy] = useState<string>('default');
  const [libSearch, setLibSearch] = useState('');
  const [libSaveToast, setLibSaveToast] = useState(false);
  const [pendingLibBackup, setPendingLibBackup] = useState<{
    games: LibraryGameItem[];
    folders?: LibraryFolder[];
    mistakeCards?: MistakeCardItem[];
    fileName: string;
  } | null>(null);
  const [libBackupNotice, setLibBackupNotice] = useState<string | null>(null);
  const [selectedPreviewGameId, setSelectedPreviewGameId] = useState<string | null>(null);
  const [previewStage, setPreviewStage] = useState<'opening' | 'keyMoment' | 'final'>('keyMoment');
  const [mistakeFilter, setMistakeFilter] = useState<'all' | 'unmastered' | 'mastered'>('all');
  const [selectedMistakeId, setSelectedMistakeId] = useState<string | null>(null);
  const [showMistakeAnswerInPreview, setShowMistakeAnswerInPreview] = useState(false);
  const [newFolderInputOpen, setNewFolderInputOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renamingFolderName, setRenamingFolderName] = useState('');
  const [newTagInput, setNewTagInput] = useState('');
  const [isLibDragging, setIsLibDragging] = useState(false);
  const [isBatchImporting, setIsBatchImporting] = useState(false);
  const [bookmarks, setBookmarks] = useState<BookmarkRecord[]>([]);
  const [bookmarkFilter, setBookmarkFilter] = useState<'all' | BookmarkEntityType>('all');
  const [cloudPacks, setCloudPacks] = useState<CloudContentPackSummary[]>([]);
  const [cloudPacksLoading, setCloudPacksLoading] = useState(false);
  const [cloudPacksError, setCloudPacksError] = useState<string | null>(null);
  const [downloadingPackSlug, setDownloadingPackSlug] = useState<string | null>(null);
  const [dataMenuOpen, setDataMenuOpen] = useState(false);
  const dataMenuRef = useRef<HTMLDivElement | null>(null);
  const restoreBackupInputRef = useRef<HTMLInputElement | null>(null);
  const inTauri = isTauriRuntime();

  useEffect(() => {
    if (!dataMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (dataMenuRef.current && !dataMenuRef.current.contains(e.target as Node)) {
        setDataMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setDataMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [dataMenuOpen]);

  useEffect(() => {
    let active = true;
    void bookmarksList().then((items) => {
      if (active) setBookmarks(items);
    });
    return () => {
      active = false;
    };
  }, []);

  const refreshCloudPacks = useCallback(async () => {
    if (!inTauri) return;
    setCloudPacksLoading(true);
    setCloudPacksError(null);
    try {
      const res = await cloudListContentPacks();
      setCloudPacks(res.packs);
    } catch (err) {
      setCloudPacksError(err instanceof Error ? err.message : String(err));
    } finally {
      setCloudPacksLoading(false);
    }
  }, [inTauri]);

  useEffect(() => {
    if (libCategory === 'cloud-packs') {
      void refreshCloudPacks();
    }
  }, [libCategory, refreshCloudPacks]);

  const timersRef = useRef<number[]>([]);
  useEffect(() => {
    return () => {
      timersRef.current.forEach((id) => window.clearTimeout(id));
      timersRef.current = [];
    };
  }, []);

  const scheduleFeedbackReset = useCallback((fn: () => void, delayMs: number) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((t) => t !== id);
      fn();
    }, delayMs);
    timersRef.current.push(id);
  }, []);

  useEffect(() => {
    if (initialLibrarySearch === 'category:endgame') {
      setLibSearch('');
      setLibCategory('endgame');
      setLibResultFilter('all');
      setLibMaterialFilter('all');
      setPreviewStage('opening');
    } else if (initialLibrarySearch === 'category:opening') {
      setLibSearch('');
      setLibCategory('opening');
      setLibResultFilter('all');
      setLibMaterialFilter('all');
      setPreviewStage('keyMoment');
    } else if (initialLibrarySearch === 'category:mistakes') {
      setLibSearch('');
      setLibCategory('mistakes');
      setLibResultFilter('all');
      setLibMaterialFilter('all');
    } else {
      setLibSearch(initialLibrarySearch || '');
      if (initialLibrarySearch) {
        setLibCategory('all');
        setLibResultFilter('all');
        setLibMaterialFilter('all');
      }
      setPreviewStage(positionSearchActive ? 'keyMoment' : 'final');
    }
  }, [initialLibrarySearch, positionSearchActive]);

  const libraryStats = useMemo(() => {
    const customCounts: Record<string, number> = {};
    for (const f of libraryFolders) {
      customCounts[f.id] = 0;
    }
    let fav = 0;
    let master = 0;
    let ancient = 0;
    let endgame = 0;
    let opening = 0;
    let user = 0;
    let recent = 0;
    for (const g of libraryGames) {
      if (g.isFavorite) fav++;
      if (g.category === 'master') master++;
      else if (g.category === 'ancient') ancient++;
      else if (g.category === 'endgame') endgame++;
      else if (g.category === 'opening') opening++;
      else if (g.category === 'recent') recent++;
      else if (g.category === 'user') user++;
      if (Array.isArray(g.folderIds)) {
        for (const fid of g.folderIds) {
          if (fid in customCounts) {
            customCounts[fid]++;
          }
        }
      }
    }
    return {
      total: libraryGames.length,
      fav,
      master,
      ancient,
      endgame,
      opening,
      user,
      recent,
      mistakesTotal: mistakeCards.length,
      mistakesUnmastered: mistakeCards.filter((c) => !c.mastered).length,
      customCounts,
    };
  }, [libraryGames, libraryFolders, mistakeCards]);

  const matchesLibraryFolderFilter = useCallback((g: LibraryGameItem, folderId: string): boolean => {
    if (folderId === 'all' || folderId === 'mistakes') return true;
    if (folderId === 'favorite') return Boolean(g.isFavorite);
    if (folderId === 'recent') return g.category === 'recent';
    if (folderId === 'user') return g.category === 'user';
    if (
      folderId === 'master' ||
      folderId === 'ancient' ||
      folderId === 'endgame' ||
      folderId === 'opening'
    ) {
      return g.category === folderId;
    }
    return Array.isArray(g.folderIds) && g.folderIds.includes(folderId);
  }, []);

  const filteredLibrary = useMemo(() => {
    if (libCategory === 'mistakes') return [];
    const q = libSearch.trim().toLowerCase();
    const list = libraryGames.filter((g) => {
      if (!matchesLibraryFolderFilter(g, libCategory)) return false;
      if (libResultFilter !== 'all' && g.result !== libResultFilter) return false;
      if (!matchesMaterialFilter(g, libMaterialFilter)) return false;
      if (q) {
        return (
          g.redPlayer.toLowerCase().includes(q) ||
          g.blackPlayer.toLowerCase().includes(q) ||
          g.event.toLowerCase().includes(q) ||
          g.opening.toLowerCase().includes(q) ||
          (g.description ? g.description.toLowerCase().includes(q) : false) ||
          (Array.isArray(g.tags) ? g.tags.some((t) => t.toLowerCase().includes(q)) : false)
        );
      }
      return true;
    });

    if (libSortBy === 'date-desc') {
      return [...list].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    }
    if (libSortBy === 'plies-desc') {
      return [...list].sort((a, b) => b.pliesCount - a.pliesCount);
    }
    if (libSortBy === 'accuracy-desc') {
      return [...list].sort(
        (a, b) => (b.accuracyRed + b.accuracyBlack) / 2 - (a.accuracyRed + a.accuracyBlack) / 2,
      );
    }
    return list;
  }, [
    libraryGames,
    libCategory,
    libResultFilter,
    libMaterialFilter,
    libSearch,
    libSortBy,
    matchesLibraryFolderFilter,
  ]);

  const filteredPositionHits = useMemo(() => {
    if (!positionSearchActive || libCategory === 'mistakes') return [];
    const q = libSearch.trim().toLowerCase();
    return positionSearchHits.filter((hit) => {
      const g = hit.game;
      if (!matchesLibraryFolderFilter(g, libCategory)) return false;
      if (libResultFilter !== 'all' && g.result !== libResultFilter) return false;
      if (!matchesMaterialFilter(g, libMaterialFilter)) return false;
      if (q) {
        return (
          g.redPlayer.toLowerCase().includes(q) ||
          g.blackPlayer.toLowerCase().includes(q) ||
          g.event.toLowerCase().includes(q) ||
          g.opening.toLowerCase().includes(q) ||
          hit.contextSnippet.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [
    positionSearchActive,
    positionSearchHits,
    libCategory,
    libResultFilter,
    libMaterialFilter,
    libSearch,
    matchesLibraryFolderFilter,
  ]);

  const filteredMistakeCards = useMemo(() => {
    if (libCategory !== 'mistakes') return [];
    const q = libSearch.trim().toLowerCase();
    return mistakeCards.filter((card) => {
      if (mistakeFilter === 'unmastered' && card.mastered) return false;
      if (mistakeFilter === 'mastered' && !card.mastered) return false;
      if (q) {
        return (
          card.openingTag.toLowerCase().includes(q) ||
          card.sourceLabel.toLowerCase().includes(q) ||
          card.wrongMove.notation.toLowerCase().includes(q) ||
          card.bestMove.notation.toLowerCase().includes(q) ||
          (card.comment ? card.comment.toLowerCase().includes(q) : false)
        );
      }
      return true;
    });
  }, [libCategory, mistakeCards, mistakeFilter, libSearch]);

  const activePreviewHit = useMemo(() => {
    if (!positionSearchActive || libCategory === 'mistakes') return null;
    return (
      filteredPositionHits.find((h) => h.game.id === selectedPreviewGameId) ||
      filteredPositionHits[0] ||
      null
    );
  }, [positionSearchActive, libCategory, filteredPositionHits, selectedPreviewGameId]);

  const activePreviewGame = useMemo(() => {
    if (libCategory === 'mistakes' || libCategory === 'cloud-packs') return null;
    if (positionSearchActive) return activePreviewHit?.game || null;
    return (
      filteredLibrary.find((g) => g.id === selectedPreviewGameId) || filteredLibrary[0] || null
    );
  }, [libCategory, positionSearchActive, activePreviewHit, filteredLibrary, selectedPreviewGameId]);

  const activePreviewStages = useMemo(() => {
    if (!activePreviewGame) return null;
    return computeGamePreviewStages(
      activePreviewGame,
      activePreviewHit ? activePreviewHit.matchedPly : undefined,
    );
  }, [activePreviewGame, activePreviewHit]);

  useEffect(() => {
    if (!positionSearchActive && activePreviewGame?.category === 'endgame') {
      setPreviewStage('opening');
    }
  }, [positionSearchActive, activePreviewGame?.id, activePreviewGame?.category]);

  const activePreviewMistake = useMemo(() => {
    if (libCategory !== 'mistakes') return null;
    return (
      filteredMistakeCards.find((c) => c.id === selectedMistakeId) ||
      filteredMistakeCards[0] ||
      null
    );
  }, [libCategory, filteredMistakeCards, selectedMistakeId]);

  const activePreviewMistakePieces = useMemo(() => {
    if (!activePreviewMistake) return null;
    return parseFenToPieces(activePreviewMistake.fen);
  }, [activePreviewMistake]);

  const filteredOutcomeCounts = useMemo(() => {
    let red = 0;
    let black = 0;
    let draw = 0;
    const sourceGames = positionSearchActive
      ? filteredPositionHits.map((h) => h.game)
      : filteredLibrary;
    for (const g of sourceGames) {
      if (g.result === '红胜') red++;
      else if (g.result === '黑胜') black++;
      else if (g.result === '和棋') draw++;
    }
    return { red, black, draw };
  }, [positionSearchActive, filteredPositionHits, filteredLibrary]);

  const runBatchImportInLibrary = useCallback(
    async (fileList: FileList | File[]) => {
      if (!onBatchImportLibraryFiles) return;
      const files = Array.from(fileList);
      if (files.length === 0) return;
      setIsBatchImporting(true);
      try {
        const res = await onBatchImportLibraryFiles(
          files,
          libCategory.startsWith('folder-') ? libCategory : null,
        );
        const parts: string[] = [`已新增 ${res.addedCount} 局`];
        if (res.skippedDuplicateCount > 0) parts.push(`跳过重复 ${res.skippedDuplicateCount} 局`);
        if (res.failedFiles.length > 0) parts.push(`解析失败 ${res.failedFiles.length} 个`);
        setLibBackupNotice(parts.join(' · '));
        if (res.addedGames.length > 0) {
          setSelectedPreviewGameId(res.addedGames[0].id);
          if (libCategory === 'mistakes') setLibCategory('user');
        }
      } finally {
        setIsBatchImporting(false);
      }
    },
    [onBatchImportLibraryFiles, libCategory],
  );

  return (
    <div className="p-5 space-y-3">
      {/* 顶部工具栏 */}
      <div className="flex items-center justify-between border-b xq-border pb-3 gap-3 flex-wrap">
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h3 className="text-base font-semibold whitespace-nowrap">棋谱档案库</h3>
          <span className="text-xs font-mono-tabular xq-text-muted whitespace-nowrap">
            {libraryStats.total} 局 · 错题 {libraryStats.mistakesTotal}
          </span>
        </div>

        <div className="flex items-center flex-wrap gap-2 shrink-0">
          {onBatchImportLibraryFiles && (
            <label
              title="多选或拖入 .pgn / .xqf / .fen 文件批量入库并自动指纹去重"
              className="px-2.5 py-1 rounded-md xq-btn-secondary text-[0.8125rem] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
              <span>{isBatchImporting ? '解析中…' : '批量导入'}</span>
              <input
                type="file"
                multiple
                accept=".pgn,.xqf,.fen,.txt,.json"
                className="hidden"
                onChange={async (e) => {
                  const files = e.target.files ? Array.from(e.target.files) : [];
                  e.target.value = '';
                  if (files.length > 0) {
                    await runBatchImportInLibrary(files);
                  }
                }}
              />
            </label>
          )}

          <div ref={dataMenuRef} className="relative inline-flex">
            {onRestoreLibraryBackup && (
              <input
                ref={restoreBackupInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  const outcome = await parseImportedGameFile(file);
                  if (outcome.kind === 'library-backup') {
                    setPendingLibBackup({
                      games: outcome.games,
                      ...(outcome.folders !== undefined ? { folders: outcome.folders } : {}),
                      ...(outcome.mistakeCards !== undefined
                        ? { mistakeCards: outcome.mistakeCards }
                        : {}),
                      fileName: outcome.fileName,
                    });
                    setLibBackupNotice(null);
                  } else if (outcome.kind === 'error') {
                    setLibBackupNotice(outcome.error);
                  } else {
                    setLibBackupNotice('请选择象棋X导出的 .json 棋谱库备份文件');
                  }
                }}
              />
            )}

            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={dataMenuOpen}
              onClick={() => setDataMenuOpen((v) => !v)}
              title={inTauri ? '全库备份恢复与跨设备离线同步' : '导出或恢复全库 JSON 备份'}
              className={`px-2.5 py-1 rounded-md xq-btn-secondary text-[0.8125rem] flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                dataMenuOpen ? 'border-[var(--xq-accent-gold)]' : ''
              }`}
            >
              <Database className="w-3.5 h-3.5 opacity-85" />
              <span>{inTauri ? '备份与同步' : '备份与恢复'}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 xq-text-muted transition-transform duration-150 ${
                  dataMenuOpen ? 'rotate-180 text-[var(--xq-accent-gold)]' : ''
                }`}
              />
            </button>

            {dataMenuOpen && (
              <div
                role="menu"
                aria-label={inTauri ? '备份与同步' : '备份与恢复'}
                className="absolute right-0 top-full mt-1.5 w-72 rounded-lg border xq-border-strong bg-[var(--xq-bg-surface)] shadow-2xl py-1.5 z-50"
              >
                <div className="px-3 pt-1 pb-1 text-[0.6875rem] font-semibold xq-text-muted">
                  本地备份
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setDataMenuOpen(false);
                    if (onExportLibraryBackup) {
                      void onExportLibraryBackup().then((stats) => {
                        setLibBackupNotice(
                          `已导出全库备份 (${stats.gameCount} 局 / ${stats.folderCount} 专题 / ${stats.mistakeCount} 错题)`,
                        );
                        scheduleFeedbackReset(() => setLibBackupNotice(null), 2600);
                      });
                    } else {
                      downloadLibraryBackupJson(libraryGames, libraryFolders, mistakeCards);
                      setLibBackupNotice(`已导出全库备份 (${libraryGames.length} 局)`);
                      scheduleFeedbackReset(() => setLibBackupNotice(null), 2400);
                    }
                  }}
                  className="w-full px-3 py-2 text-left flex items-start gap-2.5 hover:bg-[var(--xq-bg-hover)] transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--xq-accent-gold)]" />
                  <div className="min-w-0">
                    <div className="text-[0.8125rem] font-medium xq-text-primary leading-snug">
                      导出全库备份
                    </div>
                    <div className="text-[0.7rem] xq-text-muted leading-snug mt-0.5">
                      打包全部自存棋谱、专题与错题，防换机丢失
                    </div>
                  </div>
                </button>

                {onRestoreLibraryBackup && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setDataMenuOpen(false);
                      restoreBackupInputRef.current?.click();
                    }}
                    className="w-full px-3 py-2 text-left flex items-start gap-2.5 hover:bg-[var(--xq-bg-hover)] transition-colors cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5 mt-0.5 shrink-0 opacity-85 xq-text-secondary" />
                    <div className="min-w-0">
                      <div className="text-[0.8125rem] font-medium xq-text-primary leading-snug">
                        从备份恢复
                      </div>
                      <div className="text-[0.7rem] xq-text-muted leading-snug mt-0.5">
                        读取备份 JSON，可选合并去重或覆盖当前库
                      </div>
                    </div>
                  </button>
                )}

                {inTauri && (
                  <>
                    <div className="my-1.5 border-t xq-border" />
                    <div className="px-3 pt-1 pb-1 text-[0.6875rem] font-semibold xq-text-muted">
                      跨设备离线同步
                    </div>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setDataMenuOpen(false);
                        void syncExportChangesetFile(0)
                          .then((p) => {
                            if (p) setLibBackupNotice(`已导出跨设备同步文件：${p}`);
                          })
                          .catch((e) => setLibBackupNotice(String(e)));
                      }}
                      className="w-full px-3 py-2 text-left flex items-start gap-2.5 hover:bg-[var(--xq-bg-hover)] transition-colors cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--xq-accent-jade)]" />
                      <div className="min-w-0">
                        <div className="text-[0.8125rem] font-medium xq-text-primary leading-snug">
                          导出同步文件
                        </div>
                        <div className="text-[0.7rem] xq-text-muted leading-snug mt-0.5">
                          导出本机棋谱、收藏与删除记录，传到另一台设备
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setDataMenuOpen(false);
                        void syncImportChangesetFile()
                          .then(async (sum) => {
                            if (!sum) return;
                            const refreshed = await bookmarksList();
                            setBookmarks(refreshed);
                            if (onRefreshLibrary) await onRefreshLibrary();
                            setLibBackupNotice(
                              `跨设备同步合并完成：新增 ${sum.insertedGames} / 更新 ${sum.updatedGames} / 冲突副本 ${sum.conflictsPreserved} / 收藏 ${sum.upsertedBookmarks} / 专题 ${sum.upsertedFolders ?? 0} / 错题 ${sum.upsertedMistakeCards ?? 0}`,
                            );
                          })
                          .catch((e) => setLibBackupNotice(String(e)));
                      }}
                      className="w-full px-3 py-2 text-left flex items-start gap-2.5 hover:bg-[var(--xq-bg-hover)] transition-colors cursor-pointer"
                    >
                      <GitMerge className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--xq-accent-jade)]" />
                      <div className="min-w-0">
                        <div className="text-[0.8125rem] font-medium xq-text-primary leading-snug">
                          合并同步文件
                        </div>
                        <div className="text-[0.7rem] xq-text-muted leading-snug mt-0.5">
                          导入另一台设备的同步文件，冲突自动保留双份
                        </div>
                      </div>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {onSaveCurrentGame && (
            <button
              type="button"
              disabled={!canSaveCurrentGame}
              onClick={() => {
                onSaveCurrentGame();
                setLibSaveToast(true);
                scheduleFeedbackReset(() => setLibSaveToast(false), 1800);
              }}
              title={
                !canSaveCurrentGame
                  ? '走子或导入局面后即可存入棋谱库'
                  : isExistingUserSave
                    ? '原地更新棋谱库中的当前对局'
                    : '将当前对局保存至「自存对局」'
              }
              className={`px-3 py-1 rounded-md text-[0.8125rem] flex items-center gap-1.5 whitespace-nowrap ${
                canSaveCurrentGame
                  ? 'xq-btn-primary cursor-pointer'
                  : 'xq-btn-secondary opacity-45 cursor-not-allowed'
              }`}
            >
              {libSaveToast ? <Check className="w-3.5 h-3.5" /> : <BookmarkPlus className="w-3.5 h-3.5" />}
              <span>{libSaveToast ? '已保存' : isExistingUserSave ? '更新存局' : '保存当前对局'}</span>
            </button>
          )}

          <span className="w-px h-4 bg-[var(--xq-border-subtle)] mx-0.5 shrink-0" aria-hidden="true" />

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭棋谱库"
            className="p-1 rounded hover:bg-[var(--xq-bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {pendingLibBackup && onRestoreLibraryBackup && (
        <div className="p-2.5 rounded-lg border border-[var(--xq-accent-gold)]/50 bg-[var(--xq-accent-gold)]/10 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-medium xq-text-primary">
            已读取备份「{pendingLibBackup.fileName}」，包含 {pendingLibBackup.games.length} 局棋谱：
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                void (async () => {
                  const res = await onRestoreLibraryBackup(
                    pendingLibBackup.games,
                    'merge',
                    pendingLibBackup.folders,
                    pendingLibBackup.mistakeCards,
                  );
                  setPendingLibBackup(null);
                  setLibBackupNotice(`已合并备份：新增 ${res.addedCount} 局，更新 ${res.updatedCount} 局`);
                })();
              }}
              className="px-2.5 py-1 rounded xq-btn-primary cursor-pointer whitespace-nowrap"
            >
              合并去重导入
            </button>
            <button
              type="button"
              onClick={() => {
                void (async () => {
                  const res = await onRestoreLibraryBackup(
                    pendingLibBackup.games,
                    'replace',
                    pendingLibBackup.folders,
                    pendingLibBackup.mistakeCards,
                  );
                  setPendingLibBackup(null);
                  setLibBackupNotice(`已替换本地棋谱库，共载入 ${res.addedCount} 局`);
                })();
              }}
              className="px-2.5 py-1 rounded xq-btn-danger cursor-pointer whitespace-nowrap"
            >
              覆盖当前库
            </button>
            <button
              type="button"
              onClick={() => setPendingLibBackup(null)}
              className="px-2 py-1 rounded xq-btn-secondary cursor-pointer whitespace-nowrap"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {libBackupNotice && (
        <div className="px-3 py-1.5 rounded-md border border-[var(--xq-accent-jade)]/45 bg-[var(--xq-accent-jade)]/10 text-xs text-[var(--xq-accent-jade)] flex items-center justify-between gap-2">
          <span>{libBackupNotice}</span>
          <button type="button" onClick={() => setLibBackupNotice(null)} className="hover:opacity-75 cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-12 gap-3.5 items-stretch">
        {/* 左栏 */}
        <aside className="col-span-12 md:col-span-3 border xq-border rounded-lg bg-[var(--xq-bg-canvas)] p-2.5 flex flex-col justify-between gap-3 md:max-h-[62vh] overflow-y-auto no-scrollbar">
          <div className="space-y-2.5">
            <div className="space-y-0.5">
              <div className="px-2 py-1 text-xs font-semibold xq-text-muted">系统分类</div>
              {DEFAULT_SYSTEM_FOLDERS.map((sysFolder) => {
                const count =
                  sysFolder.id === 'all'
                    ? libraryStats.total
                    : sysFolder.id === 'recent'
                      ? libraryStats.recent
                      : sysFolder.id === 'favorite'
                      ? libraryStats.fav
                      : sysFolder.id === 'mistakes'
                        ? libraryStats.mistakesTotal
                        : sysFolder.id === 'master'
                          ? libraryStats.master
                          : sysFolder.id === 'ancient'
                            ? libraryStats.ancient
                            : sysFolder.id === 'endgame'
                              ? libraryStats.endgame
                              : sysFolder.id === 'opening'
                                ? libraryStats.opening
                                : libraryStats.user;
                const active = libCategory === sysFolder.id;
                return (
                  <button
                    key={sysFolder.id}
                    type="button"
                    onClick={() => {
                      setLibCategory(sysFolder.id);
                      if (sysFolder.id === 'endgame') setPreviewStage('opening');
                    }}
                    className={`w-full px-2.5 py-1.5 rounded-md text-left text-[0.8125rem] flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                        : 'xq-text-secondary hover:bg-[var(--xq-bg-hover)] hover:text-[var(--xq-text-primary)]'
                    }`}
                  >
                    <span className="truncate flex items-center gap-1.5">
                      {sysFolder.id === 'recent' ? (
                        <Clock className="w-3.5 h-3.5 shrink-0 text-[var(--xq-accent-jade)]" />
                      ) : sysFolder.id === 'favorite' ? (
                        <Star className="w-3.5 h-3.5 shrink-0 text-[var(--xq-accent-gold)]" />
                      ) : sysFolder.id === 'mistakes' ? (
                        <Target className="w-3.5 h-3.5 shrink-0 text-[var(--xq-accent-crimson)]" />
                      ) : (
                        <Folder className="w-3.5 h-3.5 shrink-0 opacity-75" />
                      )}
                      <span className="truncate">{sysFolder.name}</span>
                    </span>
                    <span className="font-mono-tabular text-xs xq-text-muted shrink-0">
                      {sysFolder.id === 'mistakes' && libraryStats.mistakesUnmastered > 0
                        ? `${libraryStats.mistakesUnmastered}/${count}`
                        : count}
                    </span>
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setLibCategory('bookmarks')}
                className={`w-full px-2.5 py-1.5 rounded-md text-left text-[0.8125rem] flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                  libCategory === 'bookmarks'
                    ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                    : 'xq-text-secondary hover:bg-[var(--xq-bg-hover)] hover:text-[var(--xq-text-primary)]'
                }`}
              >
                <span className="truncate flex items-center gap-1.5">
                  <BookmarkPlus className="w-3.5 h-3.5 shrink-0 text-[var(--xq-accent-jade)]" />
                  <span className="truncate">多实体收藏夹</span>
                </span>
                <span className="font-mono-tabular text-xs xq-text-muted shrink-0">
                  {bookmarks.length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setLibCategory('cloud-packs')}
                className={`w-full px-2.5 py-1.5 rounded-md text-left text-[0.8125rem] flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                  libCategory === 'cloud-packs'
                    ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                    : 'xq-text-secondary hover:bg-[var(--xq-bg-hover)] hover:text-[var(--xq-text-primary)]'
                }`}
              >
                <span className="truncate flex items-center gap-1.5">
                  <Cloud className="w-3.5 h-3.5 shrink-0 text-[var(--xq-accent-gold)]" />
                  <span className="truncate">云端精选谱包</span>
                </span>
                {cloudPacks.length > 0 && (
                  <span className="font-mono-tabular text-xs xq-text-muted shrink-0">
                    {cloudPacks.length}
                  </span>
                )}
              </button>
            </div>

            <div className="pt-2 border-t xq-border space-y-1">
              <div className="px-2 py-0.5 flex items-center justify-between gap-1">
                <span className="text-xs font-semibold xq-text-muted">自定义专题</span>
                {onCreateLibraryFolder && (
                  <button
                    type="button"
                    onClick={() => {
                      setNewFolderInputOpen((v) => !v);
                      setNewFolderName('');
                    }}
                    className="text-xs text-[var(--xq-accent-gold)] hover:underline flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
                  >
                    <FolderPlus className="w-3 h-3" />
                    <span>新建</span>
                  </button>
                )}
              </div>

              {newFolderInputOpen && onCreateLibraryFolder && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const trimmed = newFolderName.trim();
                    if (!trimmed) return;
                    const created = onCreateLibraryFolder(trimmed);
                    setNewFolderInputOpen(false);
                    setNewFolderName('');
                    if (created) setLibCategory(created.id);
                  }}
                  className="px-1 py-1 flex items-center gap-1"
                >
                  <input
                    type="text"
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    placeholder="专题名称…"
                    autoFocus
                    maxLength={20}
                    className="flex-1 min-w-0 px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] text-xs focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="px-2 py-1 rounded xq-btn-primary text-xs cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    建
                  </button>
                </form>
              )}

              {libraryFolders.length === 0 && !newFolderInputOpen ? (
                <p className="px-2 py-1.5 text-xs xq-text-muted leading-relaxed">
                  暂无自定义专题，点击右上「新建」整理飞刀与研习谱。
                </p>
              ) : (
                libraryFolders.map((folder) => {
                  const active = libCategory === folder.id;
                  const isRenaming = renamingFolderId === folder.id;
                  const count = libraryStats.customCounts[folder.id] || 0;
                  if (isRenaming && onRenameLibraryFolder) {
                    return (
                      <form
                        key={folder.id}
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (renamingFolderName.trim()) {
                            onRenameLibraryFolder(folder.id, renamingFolderName.trim());
                          }
                          setRenamingFolderId(null);
                        }}
                        className="px-1 py-1 flex items-center gap-1"
                      >
                        <input
                          type="text"
                          value={renamingFolderName}
                          onChange={(e) => setRenamingFolderName(e.target.value)}
                          autoFocus
                          maxLength={20}
                          className="flex-1 min-w-0 px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] text-xs focus:outline-none"
                        />
                        <button type="submit" className="px-1.5 py-1 rounded xq-btn-primary text-xs cursor-pointer shrink-0">
                          <Check className="w-3 h-3" />
                        </button>
                      </form>
                    );
                  }
                  return (
                    <div
                      key={folder.id}
                      className={`group px-2.5 py-1.5 rounded-md flex items-center justify-between gap-1.5 transition-colors ${
                        active
                          ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                          : 'xq-text-secondary hover:bg-[var(--xq-bg-hover)] hover:text-[var(--xq-text-primary)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setLibCategory(folder.id)}
                        className="flex-1 min-w-0 text-left text-[0.8125rem] flex items-center gap-1.5 cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5 shrink-0 opacity-80" />
                        <span className="truncate">{folder.name}</span>
                      </button>
                      <div className="flex items-center gap-1 shrink-0">
                        <span className="font-mono-tabular text-xs xq-text-muted">{count}</span>
                        {onRenameLibraryFolder && (
                          <button
                            type="button"
                            title="重命名专题"
                            onClick={() => {
                              setRenamingFolderId(folder.id);
                              setRenamingFolderName(folder.name);
                            }}
                            className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[var(--xq-bg-surface)] cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3" />
                          </button>
                        )}
                        {onDeleteLibraryFolder && (
                          <button
                            type="button"
                            title="删除专题（不删内部棋谱）"
                            onClick={() => {
                              onDeleteLibraryFolder(folder.id);
                              if (libCategory === folder.id) setLibCategory('all');
                            }}
                            className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-[var(--xq-accent-crimson)] hover:bg-[var(--xq-bg-surface)] cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </aside>

        {/* 中栏 */}
        <section
          onDragEnter={(e) => {
            if (!onBatchImportLibraryFiles || !e.dataTransfer?.types?.includes('Files')) return;
            e.preventDefault();
            e.stopPropagation();
            setIsLibDragging(true);
          }}
          onDragOver={(e) => {
            if (!onBatchImportLibraryFiles || !e.dataTransfer?.types?.includes('Files')) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'copy';
          }}
          onDragLeave={(e) => {
            if (!onBatchImportLibraryFiles) return;
            e.preventDefault();
            e.stopPropagation();
            setIsLibDragging(false);
          }}
          onDrop={async (e) => {
            if (!onBatchImportLibraryFiles || !e.dataTransfer?.files?.length) return;
            e.preventDefault();
            e.stopPropagation();
            setIsLibDragging(false);
            await runBatchImportInLibrary(e.dataTransfer.files);
          }}
          className={`col-span-12 md:col-span-5 flex flex-col gap-2.5 min-h-[24rem] md:max-h-[62vh] rounded-lg border p-2.5 transition-colors ${
            isLibDragging
              ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/10'
              : 'xq-border bg-[var(--xq-bg-canvas)]'
          }`}
        >
          {libCategory === 'mistakes' ? (
            <>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1 p-0.5 rounded-md bg-[var(--xq-bg-surface)] border xq-border text-xs">
                  {(
                    [
                      { id: 'all', label: `全部 (${mistakeCards.length})` },
                      { id: 'unmastered', label: `待掌握 (${libraryStats.mistakesUnmastered})` },
                      {
                        id: 'mastered',
                        label: `已掌握 (${mistakeCards.length - libraryStats.mistakesUnmastered})`,
                      },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setMistakeFilter(tab.id)}
                      className={`px-2 py-1 rounded cursor-pointer whitespace-nowrap font-mono-tabular ${
                        mistakeFilter === tab.id
                          ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                          : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {onStartMistakeDrill && filteredMistakeCards.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const unmasteredIds = filteredMistakeCards
                        .filter((c) => !c.mastered)
                        .map((c) => c.id);
                      onStartMistakeDrill(
                        unmasteredIds.length > 0
                          ? unmasteredIds
                          : filteredMistakeCards.map((c) => c.id),
                      );
                      onClose();
                    }}
                    className="px-3 py-1 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Play className="w-3 h-3 fill-current" />
                    <span>
                      开始盲测抽考 (
                      {filteredMistakeCards.filter((c) => !c.mastered).length ||
                        filteredMistakeCards.length}
                      )
                    </span>
                  </button>
                )}
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 xq-text-muted" />
                <input
                  type="text"
                  value={libSearch}
                  onChange={(e) => setLibSearch(e.target.value)}
                  placeholder="搜索开局体系、失误着法或来源对局…"
                  className="w-full pl-8 pr-3 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] text-xs focus:outline-none"
                />
              </div>

              <div className="flex-1 overflow-y-auto no-scrollbar space-y-1.5">
                {filteredMistakeCards.length === 0 ? (
                  <div className="py-10 px-3 text-center space-y-1.5 text-xs xq-text-muted">
                    <div className="font-medium xq-text-secondary">
                      {mistakeCards.length === 0 ? '错题局面库为空' : '当前筛选条件下暂无错题'}
                    </div>
                    <p className="leading-relaxed">
                      在「复盘报告」执行一键整局复盘后，可将「缓着 / 败着」点击「收入错题」沉淀于此，随时发起防剧透盲测抽考。
                    </p>
                  </div>
                ) : (
                  filteredMistakeCards.map((card) => {
                    const isSelected = activePreviewMistake?.id === card.id;
                    return (
                      <div
                        key={card.id}
                        onClick={() => {
                          setSelectedMistakeId(card.id);
                          setShowMistakeAnswerInPreview(false);
                        }}
                        className={`p-2.5 rounded-md border cursor-pointer flex items-center justify-between gap-2 transition-colors ${
                          isSelected
                            ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-bg-active)]'
                            : 'xq-border bg-[var(--xq-bg-surface)] hover:bg-[var(--xq-bg-hover)]'
                        }`}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-1.5 text-[0.8125rem]">
                            <span
                              className={`font-semibold text-xs whitespace-nowrap ${
                                card.quality === '败'
                                  ? 'text-[var(--xq-accent-crimson)]'
                                  : 'text-[var(--xq-accent-amber)]'
                              }`}
                            >
                              {card.quality}着
                            </span>
                            <span className="font-serif-sc font-bold truncate">
                              原走 {card.wrongMove.notation}
                            </span>
                            <span className="xq-text-muted">·</span>
                            <span
                              className={`text-xs whitespace-nowrap ${
                                card.mastered
                                  ? 'text-[var(--xq-accent-jade)]'
                                  : 'text-[var(--xq-accent-gold)]'
                              }`}
                            >
                              {card.mastered ? '已掌握' : '待掌握'}
                            </span>
                          </div>
                          <div className="text-xs xq-text-muted truncate font-mono-tabular">
                            {card.openingTag} · {card.sourceLabel} · 练 {card.reviewCount} 次
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {onStartMistakeDrill && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onStartMistakeDrill([card.id]);
                                onClose();
                              }}
                              className="px-2 py-1 rounded xq-btn-primary text-xs cursor-pointer whitespace-nowrap"
                            >
                              盲测
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          ) : libCategory === 'bookmarks' ? (
            <>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1 p-0.5 rounded-md bg-[var(--xq-bg-surface)] border xq-border text-xs">
                  {(
                    [
                      { id: 'all', label: '全部' },
                      { id: 'position', label: '局面' },
                      { id: 'opening', label: '开局' },
                      { id: 'puzzle', label: '习题' },
                      { id: 'game', label: '对局' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setBookmarkFilter(tab.id)}
                      className={`px-2 py-1 rounded cursor-pointer whitespace-nowrap ${
                        bookmarkFilter === tab.id
                          ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                          : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                {currentFen && (
                  <button
                    type="button"
                    onClick={() => {
                      void bookmarksUpsert({
                        entityType: 'position',
                        targetRef: currentFen,
                        fen: currentFen,
                        title: `局面收藏 ${new Date().toLocaleTimeString()}`,
                      }).then(async (saved) => {
                        if (saved) {
                          setBookmarks(await bookmarksList());
                          setLibBackupNotice('已收藏当前局面至 SQLite 收藏夹');
                        }
                      });
                    }}
                    className="px-2.5 py-1 rounded-md xq-btn-primary text-xs cursor-pointer whitespace-nowrap"
                  >
                    + 收藏当前局面
                  </button>
                )}
              </div>
              <div className="flex-1 overflow-y-auto no-scrollbar space-y-1.5">
                {bookmarks.filter((b) => bookmarkFilter === 'all' || b.entityType === bookmarkFilter).length === 0 ? (
                  <div className="py-10 text-center text-xs xq-text-muted">
                    暂无符合条件的收藏条目，可点击右上「+ 收藏当前局面」。
                  </div>
                ) : (
                  bookmarks
                    .filter((b) => bookmarkFilter === 'all' || b.entityType === bookmarkFilter)
                    .map((bm) => (
                      <div
                        key={bm.uuid}
                        className="px-2.5 py-2 rounded-md border xq-border bg-[var(--xq-bg-surface)] flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="text-[0.8125rem] font-medium truncate">
                            [{bm.entityType}] {bm.title || bm.targetRef}
                          </div>
                          {bm.fen && (
                            <div className="text-[0.7rem] font-mono-tabular xq-text-muted truncate">
                              {bm.fen}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {bm.fen && onApplyFen && (
                            <button
                              type="button"
                              onClick={() => {
                                onApplyFen(bm.fen);
                                onClose();
                              }}
                              className="px-2 py-1 rounded xq-btn-primary text-xs cursor-pointer whitespace-nowrap"
                            >
                              载入
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              void bookmarksDelete(bm.uuid).then(async () => {
                                setBookmarks(await bookmarksList());
                              });
                            }}
                            title="删除收藏"
                            className="p-1 rounded xq-btn-danger cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))
                )}
              </div>
            </>
          ) : libCategory === 'cloud-packs' ? (
            <>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <div className="text-[0.8125rem] font-semibold xq-text-primary flex items-center gap-1.5">
                    <Cloud className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                    <span>云端精选谱包</span>
                  </div>
                  <p className="text-xs xq-text-muted mt-0.5">
                    按需拉取官方专题谱包至本地 SQLite 棋谱库（指纹自动去重，下载后永久离线可看）
                  </p>
                </div>
                {inTauri && (
                  <button
                    type="button"
                    disabled={cloudPacksLoading}
                    onClick={() => void refreshCloudPacks()}
                    className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${cloudPacksLoading ? 'animate-spin' : ''}`} />
                    <span>{cloudPacksLoading ? '刷新中' : '刷新目录'}</span>
                  </button>
                )}
              </div>

              <div className="flex-1 overflow-y-auto no-scrollbar space-y-2">
                {!inTauri ? (
                  <div className="py-10 text-center text-xs xq-text-muted">
                    云端专题谱包按需拉取需在象棋X 桌面客户端运行后使用。
                  </div>
                ) : cloudPacksError ? (
                  <div className="p-3 rounded-md border xq-border bg-[var(--xq-bg-surface)] space-y-2 text-xs">
                    <div className="text-[var(--xq-accent-crimson)] font-medium">
                      暂未连接到云端谱库服务
                    </div>
                    <div className="xq-text-muted break-all">{cloudPacksError}</div>
                    <button
                      type="button"
                      onClick={() => void refreshCloudPacks()}
                      className="px-2.5 py-1 rounded xq-btn-secondary text-xs cursor-pointer"
                    >
                      重试连接
                    </button>
                  </div>
                ) : cloudPacksLoading && cloudPacks.length === 0 ? (
                  <div className="py-10 text-center text-xs xq-text-muted">
                    正在获取官方精选谱包目录…
                  </div>
                ) : cloudPacks.length === 0 ? (
                  <div className="py-10 text-center text-xs xq-text-muted">
                    云端暂无已发布的官方精选谱包，内置 44 局经典棋谱已全部可离线使用。
                  </div>
                ) : (
                  cloudPacks.map((pack) => {
                    const isDownloading = downloadingPackSlug === pack.slug;
                    return (
                      <div
                        key={pack.id}
                        className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-surface)] space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[0.8125rem] font-semibold xq-text-primary flex items-center gap-1.5 flex-wrap">
                              <span>{pack.title}</span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-xs font-medium ${
                                  pack.tier === 'member'
                                    ? 'bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)]'
                                    : 'bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]'
                                }`}
                              >
                                {pack.tier === 'member' ? '会员专享' : '免费开放'}
                              </span>
                            </div>
                            {pack.subtitle && (
                              <div className="text-xs xq-text-secondary truncate">
                                {pack.subtitle}
                              </div>
                            )}
                          </div>
                          <span className="font-mono-tabular text-xs xq-text-muted shrink-0">
                            {pack.gameCount} 局 · v{pack.version}
                          </span>
                        </div>

                        {pack.description && (
                          <p className="text-xs xq-text-muted leading-relaxed">
                            {pack.description}
                          </p>
                        )}

                        <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
                          <div className="flex items-center gap-1 flex-wrap">
                            {pack.tags.slice(0, 4).map((t) => (
                              <span
                                key={t}
                                className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-canvas)] border xq-border text-xs xq-text-muted"
                              >
                                {t}
                              </span>
                            ))}
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {!pack.entitled ? (
                              <button
                                type="button"
                                onClick={() => onOpenCloudAccountModal?.()}
                                className="px-2.5 py-1 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                              >
                                <Lock className="w-3 h-3 text-[var(--xq-accent-gold)]" />
                                <span>登录 / 升级会员解锁</span>
                              </button>
                            ) : pack.installedVersion == null ? (
                              <button
                                type="button"
                                disabled={isDownloading}
                                onClick={() => {
                                  void (async () => {
                                    setDownloadingPackSlug(pack.slug);
                                    try {
                                      const res = await cloudDownloadContentPack(pack.slug);
                                      await onRefreshLibrary?.();
                                      await refreshCloudPacks();
                                      setLibBackupNotice(
                                        `已导入专题「${res.packTitle}」：新增 ${res.imported} 局，跳过重复 ${res.skippedDuplicates} 局`,
                                      );
                                    } catch (err) {
                                      setLibBackupNotice(
                                        `下载失败：${err instanceof Error ? err.message : String(err)}`,
                                      );
                                    } finally {
                                      setDownloadingPackSlug(null);
                                    }
                                  })();
                                }}
                                className="px-2.5 py-1 rounded xq-btn-primary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-50"
                              >
                                <Download className="w-3 h-3" />
                                <span>{isDownloading ? '下载中…' : '下载到本地库'}</span>
                              </button>
                            ) : pack.hasUpdate ? (
                              <button
                                type="button"
                                disabled={isDownloading}
                                onClick={() => {
                                  void (async () => {
                                    setDownloadingPackSlug(pack.slug);
                                    try {
                                      const res = await cloudDownloadContentPack(pack.slug);
                                      await onRefreshLibrary?.();
                                      await refreshCloudPacks();
                                      setLibBackupNotice(
                                        `已增量更新「${res.packTitle}」(v${res.packVersion})：新增 ${res.imported} 局，跳过重复 ${res.skippedDuplicates} 局`,
                                      );
                                    } catch (err) {
                                      setLibBackupNotice(
                                        `更新失败：${err instanceof Error ? err.message : String(err)}`,
                                      );
                                    } finally {
                                      setDownloadingPackSlug(null);
                                    }
                                  })();
                                }}
                                className="px-2.5 py-1 rounded xq-btn-primary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-50"
                              >
                                <RefreshCw className="w-3 h-3" />
                                <span>
                                  {isDownloading
                                    ? '更新中…'
                                    : `增量更新 (v${pack.installedVersion} → v${pack.version})`}
                                </span>
                              </button>
                            ) : (
                              <>
                                <span className="text-xs text-[var(--xq-accent-jade)] font-mono-tabular flex items-center gap-1">
                                  <Check className="w-3 h-3" />
                                  已同步 v{pack.version}
                                </span>
                                <button
                                  type="button"
                                  disabled={isDownloading}
                                  onClick={() => {
                                    void (async () => {
                                      setDownloadingPackSlug(pack.slug);
                                      try {
                                        const res = await cloudDownloadContentPack(pack.slug);
                                        await onRefreshLibrary?.();
                                        await refreshCloudPacks();
                                        setLibBackupNotice(
                                          `已校验「${res.packTitle}」：补全 ${res.imported} 局，已存在 ${res.skippedDuplicates} 局`,
                                        );
                                      } catch (err) {
                                        setLibBackupNotice(
                                          `校验失败：${err instanceof Error ? err.message : String(err)}`,
                                        );
                                      } finally {
                                        setDownloadingPackSlug(null);
                                      }
                                    })();
                                  }}
                                  className="px-2 py-0.5 rounded xq-btn-secondary text-xs cursor-pointer whitespace-nowrap disabled:opacity-50"
                                >
                                  {isDownloading ? '校验中…' : '重新校验'}
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-1.5 text-xs flex-wrap">
                <div className="relative flex-1 min-w-[9rem]">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 xq-text-muted" />
                  <input
                    type="text"
                    value={libSearch}
                    onChange={(e) => setLibSearch(e.target.value)}
                    placeholder="搜棋手、赛事、开局或标签…"
                    className="w-full pl-8 pr-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] text-xs focus:outline-none"
                  />
                </div>

                <div className="w-[6.75rem] shrink-0">
                  <ThemeSelect
                    ariaLabel="按子力残型筛选"
                    value={libMaterialFilter}
                    onChange={(val) => setLibMaterialFilter(val as MaterialFilterId)}
                    triggerClassName="px-2 py-1.5 text-xs"
                    menuMinWidthClass="min-w-[9.5rem]"
                    options={MATERIAL_FILTERS.map((m) => ({ value: m.id, label: m.label }))}
                  />
                </div>

                <div className="w-[5.25rem] shrink-0">
                  <ThemeSelect
                    ariaLabel="按赛果筛选"
                    value={libResultFilter}
                    onChange={setLibResultFilter}
                    triggerClassName="px-2 py-1.5 text-xs"
                    menuMinWidthClass="min-w-[6.5rem]"
                    options={[
                      { value: 'all', label: '全赛果' },
                      { value: '红胜', label: '红胜' },
                      { value: '黑胜', label: '黑胜' },
                      { value: '和棋', label: '和棋' },
                      { value: '进行中', label: '进行中' },
                    ]}
                  />
                </div>

                <div className="w-[5.25rem] shrink-0">
                  <ThemeSelect
                    ariaLabel="排序方式"
                    value={libSortBy}
                    onChange={setLibSortBy}
                    menuAlign="right"
                    triggerClassName="px-2 py-1.5 text-xs"
                    menuMinWidthClass="min-w-[7rem]"
                    options={[
                      { value: 'default', label: '默认' },
                      { value: 'date-desc', label: '最新' },
                      { value: 'plies-desc', label: '手数' },
                      { value: 'accuracy-desc', label: '精准度' },
                    ]}
                  />
                </div>
              </div>

              {libCategory === 'recent' && (
                <div className="px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] text-[0.72rem] xq-text-muted leading-relaxed">
                  自动记录最近 <strong className="xq-text-primary">{RECENT_GAMES_CAP}</strong> 局本地对局（少于 3 回合的试走不入库），超出后自动清理最早记录；点击「转存」或收藏可永久保留并参与云同步。
                </div>
              )}

              <div className="flex items-center justify-between gap-2 text-xs xq-text-muted px-0.5 font-mono-tabular flex-wrap">
                <span>
                  {positionSearchActive
                    ? `同形 ${filteredPositionHits.length} 局`
                    : `${filteredLibrary.length} 局`}
                  {' · '}红 {filteredOutcomeCounts.red} / 黑 {filteredOutcomeCounts.black} / 和{' '}
                  {filteredOutcomeCounts.draw}
                </span>
                <div className="flex items-center gap-2.5 shrink-0">
                  {onTogglePositionSearchMode && (
                    <button
                      type="button"
                      onClick={() => {
                        const next = !positionSearchActive;
                        onTogglePositionSearchMode(next);
                        setPreviewStage(next ? 'keyMoment' : 'final');
                      }}
                      className={`hover:underline cursor-pointer flex items-center gap-1 whitespace-nowrap ${
                        positionSearchActive
                          ? 'text-[var(--xq-accent-crimson)] font-medium'
                          : 'text-[var(--xq-accent-jade)] font-medium'
                      }`}
                    >
                      <Search className="w-3 h-3" />
                      <span>
                        {positionSearchActive ? '退出搜同形' : `搜同形 (${positionSearchHits.length})`}
                      </span>
                    </button>
                  )}
                  {(libSearch ||
                    libCategory !== 'all' ||
                    libResultFilter !== 'all' ||
                    libMaterialFilter !== 'all') && (
                    <button
                      type="button"
                      onClick={() => {
                        setLibSearch('');
                        setLibCategory('all');
                        setLibResultFilter('all');
                        setLibMaterialFilter('all');
                        setLibSortBy('default');
                      }}
                      className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer whitespace-nowrap"
                    >
                      重置
                    </button>
                  )}
                </div>
              </div>

              {positionSearchActive && (
                <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-jade)]/45 bg-[var(--xq-accent-jade)]/10 text-xs xq-text-primary">
                  以局搜谱（含左右镜像同形）· 点选条目右侧预览匹配手数
                </div>
              )}

              <div className="flex-1 overflow-y-auto no-scrollbar space-y-1.5">
                {positionSearchActive ? (
                  filteredPositionHits.length === 0 ? (
                    <div className="py-10 text-center text-xs xq-text-muted">
                      暂未收录与当前盘面（含左右镜像）完全同形的对局节点
                    </div>
                  ) : (
                    filteredPositionHits.map((hit) => {
                      const game = hit.game;
                      const isSelected = activePreviewGame?.id === game.id;
                      return (
                        <div
                          key={`${hit.gameId}-${hit.matchedNodeId}`}
                          onClick={() => {
                            setSelectedPreviewGameId(game.id);
                            setPreviewStage('keyMoment');
                          }}
                          onDoubleClick={() => {
                            if (onLoadLibraryGameAtHit) {
                              onLoadLibraryGameAtHit(hit, hit.isMirrored);
                            } else {
                              onLoadLibraryGame(game);
                            }
                            onClose();
                          }}
                          className={`px-2.5 py-2 rounded-md border cursor-pointer flex items-center justify-between gap-2 transition-colors ${
                            isSelected
                              ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-bg-active)]'
                              : 'xq-border bg-[var(--xq-bg-surface)] hover:bg-[var(--xq-bg-hover)]'
                          }`}
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-1.5 text-[0.8125rem] truncate">
                              <span className="font-semibold text-[var(--xq-accent-crimson)] truncate">
                                {game.redPlayer}
                              </span>
                              <span className="xq-text-muted">vs</span>
                              <span className="font-semibold truncate">{game.blackPlayer}</span>
                              <span className="xq-text-muted">·</span>
                              <span className="font-mono-tabular text-xs text-[var(--xq-accent-jade)] whitespace-nowrap">
                                第{hit.matchedPly}手
                              </span>
                              {hit.isMirrored && (
                                <>
                                  <span className="xq-text-muted">·</span>
                                  <span className="text-xs text-[var(--xq-accent-gold)] whitespace-nowrap">
                                    镜像
                                  </span>
                                </>
                              )}
                            </div>
                            <div className="text-xs xq-text-muted truncate">
                              {hit.contextSnippet} · {game.opening}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (onLoadLibraryGameAtHit) {
                                onLoadLibraryGameAtHit(hit, hit.isMirrored);
                              } else {
                                onLoadLibraryGame(game);
                              }
                              onClose();
                            }}
                            className="px-2.5 py-1 rounded xq-btn-primary text-xs cursor-pointer whitespace-nowrap shrink-0"
                          >
                            定位
                          </button>
                        </div>
                      );
                    })
                  )
                ) : filteredLibrary.length === 0 ? (
                  <div className="py-10 px-3 text-center text-xs xq-text-muted space-y-1.5">
                    <div>暂无匹配棋谱</div>
                    <p>支持直接将多份 .pgn / .xqf / .fen 文件拖入此栏批量导入并去重。</p>
                  </div>
                ) : (
                  filteredLibrary.map((game) => {
                    const isSelected = activePreviewGame?.id === game.id;
                    return (
                      <div
                        key={game.id}
                        onClick={() => setSelectedPreviewGameId(game.id)}
                        onDoubleClick={() => {
                          onLoadLibraryGame(game);
                          onClose();
                        }}
                        className={`px-2.5 py-2 rounded-md border cursor-pointer flex items-center justify-between gap-2 transition-colors ${
                          isSelected
                            ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-bg-active)]'
                            : 'xq-border bg-[var(--xq-bg-surface)] hover:bg-[var(--xq-bg-hover)]'
                        }`}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-1.5 text-[0.8125rem] truncate">
                            <span className="font-semibold text-[var(--xq-accent-crimson)] truncate">
                              {game.redPlayer}
                            </span>
                            <span className="xq-text-muted">vs</span>
                            <span className="font-semibold truncate">{game.blackPlayer}</span>
                            <span className="xq-text-muted">·</span>
                            <span className="text-xs xq-text-secondary whitespace-nowrap">{game.result}</span>
                            <span className="xq-text-muted">·</span>
                            <span className="font-mono-tabular text-xs xq-text-muted whitespace-nowrap">
                              {game.pliesCount}手
                            </span>
                          </div>
                          <div className="text-xs xq-text-muted truncate">
                            {game.opening} · {game.event}
                            {Array.isArray(game.tags) && game.tags.length > 0
                              ? ` · ${game.tags.join(' / ')}`
                              : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {game.category === 'recent' && onPromoteRecentGame && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onPromoteRecentGame(game.id);
                              }}
                              title="转存至「自存对局」，永久保留并支持云同步"
                              className="px-2 py-1 rounded border xq-border text-[0.7rem] xq-text-secondary hover:text-[var(--xq-accent-gold)] hover:border-[var(--xq-accent-gold)]/50 cursor-pointer whitespace-nowrap"
                            >
                              转存
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleLibraryFavorite(game.id);
                            }}
                            title={game.isFavorite ? '取消收藏' : '加入收藏'}
                            className="p-1 rounded hover:bg-[var(--xq-bg-canvas)] cursor-pointer"
                          >
                            <Star
                              className={`w-3.5 h-3.5 ${
                                game.isFavorite
                                  ? 'fill-[var(--xq-accent-gold)] text-[var(--xq-accent-gold)]'
                                  : 'xq-text-muted'
                              }`}
                            />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onLoadLibraryGame(game);
                              onClose();
                            }}
                            className="px-2.5 py-1 rounded xq-btn-primary text-xs cursor-pointer whitespace-nowrap"
                          >
                            载入
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {isLibDragging && (
                <div className="text-center py-1.5 text-xs font-medium text-[var(--xq-accent-gold)]">
                  松开鼠标立即批量解析并指纹去重入库（支持 .pgn / .xqf / .fen）
                </div>
              )}
            </>
          )}
        </section>

        {/* 右栏 */}
        <aside className="col-span-12 md:col-span-4 border xq-border rounded-lg bg-[var(--xq-bg-canvas)] p-3 flex flex-col justify-between gap-3 md:max-h-[62vh] overflow-y-auto no-scrollbar">
          {libCategory === 'mistakes' ? (
            activePreviewMistake && activePreviewMistakePieces ? (
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold xq-text-primary truncate">
                      {activePreviewMistake.openingTag}
                    </div>
                    <div className="text-xs xq-text-muted truncate">{activePreviewMistake.sourceLabel}</div>
                  </div>
                  <span
                    className={`text-xs font-semibold whitespace-nowrap ${
                      activePreviewMistake.quality === '败'
                        ? 'text-[var(--xq-accent-crimson)]'
                        : 'text-[var(--xq-accent-amber)]'
                    }`}
                  >
                    {activePreviewMistake.quality}着 -{activePreviewMistake.scoreDrop.toFixed(1)}
                  </span>
                </div>

                <div className="max-w-[15rem] mx-auto">
                  <MiniBoardPreview
                    pieces={activePreviewMistakePieces.pieces}
                    highlightFrom={
                      showMistakeAnswerInPreview
                        ? activePreviewMistake.bestMove.from
                        : activePreviewMistake.wrongMove.from
                    }
                    highlightTo={
                      showMistakeAnswerInPreview
                        ? activePreviewMistake.bestMove.to
                        : activePreviewMistake.wrongMove.to
                    }
                    useTraditionalChar={useTraditionalChar}
                  />
                </div>

                <div className="space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="xq-text-muted">
                      原局误着：<strong className="xq-text-primary">{activePreviewMistake.wrongMove.notation}</strong>
                      <span className="ml-1.5 text-xs xq-text-secondary">
                        （{activePreviewMistakePieces.turn === 'red' ? '红方执子' : '黑方执子'}）
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowMistakeAnswerInPreview((v) => !v)}
                      className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer whitespace-nowrap"
                    >
                      {showMistakeAnswerInPreview ? '隐藏正着' : '查看正着'}
                    </button>
                  </div>
                  {showMistakeAnswerInPreview && (
                    <div className="text-[var(--xq-accent-jade)] font-medium">
                      引擎正着：{activePreviewMistake.bestMove.notation}
                    </div>
                  )}
                  {activePreviewMistake.comment && (
                    <p className="xq-text-secondary leading-relaxed">{activePreviewMistake.comment}</p>
                  )}
                </div>

                <div className="pt-2 border-t xq-border flex items-center justify-between gap-2">
                  {onStartMistakeDrill && (
                    <button
                      type="button"
                      onClick={() => {
                        onStartMistakeDrill([activePreviewMistake.id]);
                        onClose();
                      }}
                      className="flex-1 px-3 py-1.5 rounded-md xq-btn-primary text-xs flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <Play className="w-3 h-3 fill-current" />
                      <span>开始此题盲测</span>
                    </button>
                  )}
                  {onDeleteMistakeCard && (
                    <button
                      type="button"
                      onClick={() => onDeleteMistakeCard(activePreviewMistake.id)}
                      title="从错题库删除"
                      className="p-1.5 rounded-md xq-btn-danger cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex-1 flex items-center justify-center text-xs xq-text-muted text-center">
                选择左侧错题条目可实时预览失误前盘面
              </div>
            )
          ) : activePreviewGame && activePreviewStages ? (
            <div className="space-y-2.5">
              <div className="space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-sm font-semibold truncate">
                    <span className="text-[var(--xq-accent-crimson)]">{activePreviewGame.redPlayer}</span>
                    <span className="xq-text-muted mx-1.5">vs</span>
                    <span>{activePreviewGame.blackPlayer}</span>
                  </div>
                  <span className="text-xs font-mono-tabular xq-text-secondary shrink-0">
                    {activePreviewGame.result}
                  </span>
                </div>
                <div className="text-xs xq-text-muted truncate">
                  {activePreviewGame.opening} · {activePreviewGame.event} ({activePreviewGame.date})
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1 p-0.5 rounded-md bg-[var(--xq-bg-surface)] border xq-border text-xs">
                  {(
                    [
                      { id: 'opening', label: '开局' },
                      {
                        id: 'keyMoment',
                        label: activePreviewHit ? `命中手(${activePreviewHit.matchedPly})` : '关键手',
                      },
                      { id: 'final', label: '终局' },
                    ] as const
                  ).map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setPreviewStage(st.id)}
                      className={`px-2 py-0.5 rounded cursor-pointer whitespace-nowrap ${
                        previewStage === st.id
                          ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                          : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>
                <span className="font-mono-tabular text-xs xq-text-muted whitespace-nowrap">
                  第 {activePreviewStages[previewStage].ply} 手
                </span>
              </div>

              <div className="max-w-[15rem] mx-auto">
                <MiniBoardPreview
                  pieces={activePreviewStages[previewStage].pieces}
                  highlightFrom={activePreviewStages[previewStage].highlightFrom}
                  highlightTo={activePreviewStages[previewStage].highlightTo}
                  useTraditionalChar={useTraditionalChar}
                />
              </div>

              <div className="text-xs xq-text-secondary space-y-1">
                <div className="font-mono-tabular xq-text-muted">
                  共 {activePreviewGame.pliesCount} 手 · 精准{' '}
                  {activePreviewGame.accuracyRed > 0 ? `${activePreviewGame.accuracyRed}%` : '—'} /{' '}
                  {activePreviewGame.accuracyBlack > 0 ? `${activePreviewGame.accuracyBlack}%` : '—'}
                </div>
                <div className="text-xs xq-text-muted">
                  残型：{formatMaterialSummaryLabel(activePreviewGame)}
                </div>
                {activePreviewGame.description && (
                  <p className="leading-relaxed xq-text-secondary">{activePreviewGame.description}</p>
                )}
              </div>

              {libraryFolders.length > 0 && onToggleGameFolder && (
                <div className="pt-1.5 border-t xq-border space-y-1">
                  <div className="text-xs xq-text-muted">收录至专题</div>
                  <div className="flex flex-wrap gap-1.5">
                    {libraryFolders.map((folder) => {
                      const inFolder = Boolean(activePreviewGame.folderIds?.includes(folder.id));
                      return (
                        <button
                          key={folder.id}
                          type="button"
                          onClick={() => onToggleGameFolder(activePreviewGame.id, folder.id)}
                          className={`px-2 py-0.5 rounded text-xs cursor-pointer whitespace-nowrap transition-colors ${
                            inFolder ? 'xq-btn-option-active' : 'xq-btn-option'
                          }`}
                        >
                          {inFolder ? `✓ ${folder.name}` : `+ ${folder.name}`}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {onUpdateGameTags && (
                <div className="pt-1.5 border-t xq-border space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="xq-text-muted flex items-center gap-1">
                      <Tag className="w-3 h-3" />
                      <span>标签</span>
                    </span>
                    <div className="flex items-center flex-wrap gap-2">
                      {(activePreviewGame.tags || []).length === 0 ? (
                        <span className="xq-text-muted">无标签</span>
                      ) : (
                        (activePreviewGame.tags || []).map((tag) => (
                          <span key={tag} className="inline-flex items-center gap-0.5 xq-text-primary">
                            <span>#{tag}</span>
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateGameTags(
                                  activePreviewGame.id,
                                  (activePreviewGame.tags || []).filter((t) => t !== tag),
                                )
                              }
                              className="xq-text-muted hover:text-[var(--xq-accent-crimson)] cursor-pointer"
                            >
                              ×
                            </button>
                          </span>
                        ))
                      )}
                    </div>
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const t = newTagInput.trim().slice(0, 18);
                      if (!t) return;
                      const existingTags = activePreviewGame.tags || [];
                      if (!existingTags.includes(t)) {
                        onUpdateGameTags(activePreviewGame.id, [...existingTags, t]);
                      }
                      setNewTagInput('');
                    }}
                    className="flex items-center gap-1"
                  >
                    <input
                      type="text"
                      value={newTagInput}
                      onChange={(e) => setNewTagInput(e.target.value)}
                      placeholder="添加标签（如 飞刀、残局必背）"
                      maxLength={18}
                      className="flex-1 min-w-0 px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] text-xs focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="px-2 py-1 rounded xq-btn-secondary text-xs cursor-pointer whitespace-nowrap shrink-0"
                    >
                      添加
                    </button>
                  </form>
                </div>
              )}

              <div className="pt-2 border-t xq-border flex items-center gap-1.5 flex-wrap">
                {activePreviewHit && onLoadLibraryGameAtHit ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        onLoadLibraryGameAtHit(activePreviewHit, activePreviewHit.isMirrored);
                        onClose();
                      }}
                      className="flex-1 px-3 py-1.5 rounded-md xq-btn-primary text-xs cursor-pointer whitespace-nowrap"
                    >
                      {activePreviewHit.isMirrored
                        ? `镜像对齐跳至第 ${activePreviewHit.matchedPly} 手`
                        : `跳至第 ${activePreviewHit.matchedPly} 手`}
                    </button>
                    {activePreviewHit.isMirrored && (
                      <button
                        type="button"
                        onClick={() => {
                          onLoadLibraryGameAtHit(activePreviewHit, false);
                          onClose();
                        }}
                        className="px-2.5 py-1.5 rounded-md xq-btn-secondary text-xs cursor-pointer whitespace-nowrap"
                      >
                        原谱方向
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      onLoadLibraryGame(activePreviewGame);
                      onClose();
                    }}
                    className="flex-1 px-3 py-1.5 rounded-md xq-btn-primary text-xs cursor-pointer whitespace-nowrap"
                  >
                    载入复盘工作台
                  </button>
                )}

                {(onExportLibraryGame || onDownloadLibraryPgn) && (
                  <button
                    type="button"
                    onClick={() => {
                      if (onExportLibraryGame) onExportLibraryGame(activePreviewGame);
                      else if (onDownloadLibraryPgn) onDownloadLibraryPgn(activePreviewGame.id);
                    }}
                    title="下载标准 .pgn 棋谱文件"
                    className="p-1.5 rounded-md xq-btn-secondary cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const deletedId = activePreviewGame.id;
                    onDeleteLibraryGame(deletedId);
                    if (selectedPreviewGameId === deletedId) setSelectedPreviewGameId(null);
                  }}
                  title="从棋谱库删除"
                  className="p-1.5 rounded-md xq-btn-danger cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center text-xs xq-text-muted text-center">
              点击左侧列表任一棋谱即可实时预览静态盘面与专题标签
            </div>
          )}
        </aside>
      </div>

      {showCloudNudge && onOpenCloudAccountModal && (
        <div className="px-3 py-1.5 rounded-md border xq-border xq-elevated text-xs xq-text-secondary flex flex-wrap items-center justify-between gap-2">
          <span>
            本地已有 <strong className="xq-text-primary">{localLibraryGameCount ?? libraryGames.length}</strong> 局自存棋谱，登录即可在电脑与手机端增量同步
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenCloudAccountModal}
              className="px-2.5 py-0.5 rounded xq-btn-primary text-xs cursor-pointer"
            >
              登录同步
            </button>
            <button
              type="button"
              onClick={() => onDismissCloudNudge?.(false)}
              className="text-xs xq-text-muted hover:underline cursor-pointer"
            >
              30天内不再提示
            </button>
            <button
              type="button"
              onClick={() => onDismissCloudNudge?.(true)}
              className="text-xs xq-text-muted hover:underline cursor-pointer"
            >
              不再提示
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
