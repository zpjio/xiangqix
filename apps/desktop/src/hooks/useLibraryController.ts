import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { accuracyFromQualities, INITIAL_FEN } from '../constants/xiangqiConstants';
import {
  gamesDelete,
  gamesExportPgn,
  gamesGet,
  gamesList,
  gamesListSummaries,
  gamesSetPinned,
  gamesUpsert,
  gamesUpsertBatch,
  isTauriRuntime,
  libraryDeleteFolder,
  libraryListFolders,
  libraryMigrateLocalCache,
  libraryReplaceFolders,
  libraryReplaceMistakeCards,
  libraryUpsertFolder,
  parsePgn,
  type GameRecord,
} from '../engineBridge';
import { campFromFen } from '../fenAdapter';
import { parseReviewJson, runtimeFromSnapshot, serializeReview, snapshotFromRuntime, type GameReviewRuntime } from '../gameReview';
import { resultToPgnToken, uciMovesToRecords } from '../sessionLoad';
import type {
  BatchImportOutcome,
  Camp,
  CompactLibraryMove,
  GameMetadata,
  GameTerminalState,
  LibraryBackupImportStrategy,
  LibraryFolder,
  LibraryGameItem,
  MistakeCardItem,
  MistakeDrillState,
  MoveQuality,
  MoveRecord,
  MoveTreeState,
  ParsedImportSession,
  Piece,
  PositionSearchHit,
  WorkspaceMode,
} from '../types/xiangqi';
import {
  gameRecordToLibraryItem,
  gameSummaryToLibraryItem,
  isBuiltinGameId,
  libraryItemToUpsertPayload,
} from '../utils/gameRecordMapper';
import {
  computeLibraryGameFingerprint,
  computeMaterialSignature,
  extractBatchLibraryGamesFromFiles,
} from '../utils/libraryRepository';
import {
  buildMoveTreeFromLinearMoves,
  countTreeVariations,
  formatMoveTreeToPgn,
  getActiveNodeAnnotations,
  hydrateMoveTreeFromCompact,
  mirrorMoveTreeState,
  parsePgnTextToMoveTreeSession,
  serializeMoveTreeToCompact,
} from '../utils/moveTree';
import {
  getBuiltinLibraryGamesWithOverrides,
  readBuiltinLibraryOverrides,
  readStoredFolders,
  readStoredMistakeCards,
  writeBuiltinLibraryOverrides,
  writeStoredFolders,
} from '../utils/storage';
import {
  createInitialPieces,
  downloadTextFile,
  formatGameToPgn,
  parseFenToPieces,
  piecesToFen,
  replayCompactMoves,
  sanitizeExportFilename,
} from '../utils/xiangqiRules';

export interface UseLibraryControllerParams {
  workspace: WorkspaceMode;
  pieces: Piece[];
  turn: Camp;
  mainMoves: MoveRecord[];
  activeMovesList: MoveRecord[];
  sessionStartPieces: Piece[];
  sessionStartTurn: Camp;
  studyMoveTree: MoveTreeState;
  metadata: GameMetadata;
  getMatchedOpeningName: () => string | undefined;
  reviewRuntime: GameReviewRuntime | null;
  reviewGenRef: React.MutableRefObject<number>;
  activeLibraryGameId: string | null;
  setActiveLibraryGameId: React.Dispatch<React.SetStateAction<string | null>>;
  setMetadata: React.Dispatch<React.SetStateAction<GameMetadata>>;
  setWorkspace: React.Dispatch<React.SetStateAction<WorkspaceMode>>;
  setRightTab: React.Dispatch<React.SetStateAction<'moves' | 'review' | 'opening'>>;
  setIsAnalyzing: React.Dispatch<React.SetStateAction<boolean>>;
  setFlipped: React.Dispatch<React.SetStateAction<boolean>>;
  setStudyResetNonce: React.Dispatch<React.SetStateAction<number>>;
  setManualTerminalOutcome: React.Dispatch<React.SetStateAction<GameTerminalState | null>>;
  setDismissedDrawClaimKey: React.Dispatch<React.SetStateAction<string | null>>;
  setMistakeDrillState: React.Dispatch<React.SetStateAction<MistakeDrillState | null>>;
  setLectureSpoilerMask: React.Dispatch<React.SetStateAction<boolean>>;
  setReviewRuntime: React.Dispatch<React.SetStateAction<GameReviewRuntime | null>>;
  setReviewAccuracy: React.Dispatch<
    React.SetStateAction<{ red: number | null; black: number | null }>
  >;
  setImportBannerMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setStatusMessage: React.Dispatch<React.SetStateAction<string>>;
  cancelActiveGameReview: () => void;
  rememberSessionStart: (pieces: Piece[], turn: Camp) => void;
  applyStudyMoveTree: (tree: MoveTreeState, basePieces?: Piece[], baseTurn?: Camp) => void;
  getMistakeCards?: () => MistakeCardItem[];
  applyMistakeCards?: (cards: MistakeCardItem[]) => void;
  refreshMistakeCards?: () => Promise<void>;
}

export function useLibraryController(p: UseLibraryControllerParams) {
  const {
    workspace,
    pieces,
    turn,
    mainMoves,
    activeMovesList,
    sessionStartPieces,
    sessionStartTurn,
    studyMoveTree,
    metadata,
    getMatchedOpeningName,
    reviewRuntime,
    reviewGenRef,
    activeLibraryGameId,
    setActiveLibraryGameId,
    setMetadata,
    setWorkspace,
    setRightTab,
    setIsAnalyzing,
    setFlipped,
    setStudyResetNonce,
    setManualTerminalOutcome,
    setDismissedDrawClaimKey,
    setMistakeDrillState,
    setLectureSpoilerMask,
    setReviewRuntime,
    setReviewAccuracy,
    setImportBannerMessage,
    setStatusMessage,
    cancelActiveGameReview,
    rememberSessionStart,
    applyStudyMoveTree,
    getMistakeCards,
    applyMistakeCards,
    refreshMistakeCards,
  } = p;

  const [sqliteGames, setSqliteGames] = useState<LibraryGameItem[]>([]);
  const [localFallbackUserGames, setLocalFallbackUserGames] = useState<LibraryGameItem[]>([]);
  const [builtinRev, setBuiltinRev] = useState<number>(0);
  const builtinLibraryGames = useMemo(
    () => getBuiltinLibraryGamesWithOverrides(),
    [builtinRev],
  );
  const libraryGames = useMemo(
    () => [...sqliteGames, ...localFallbackUserGames, ...builtinLibraryGames],
    [sqliteGames, localFallbackUserGames, builtinLibraryGames],
  );
  const [libraryFolders, setLibraryFolders] = useState<LibraryFolder[]>(() =>
    readStoredFolders(),
  );
  const [isRootFileDragging, setIsRootFileDragging] = useState<boolean>(false);
  const dragDepthRef = useRef<number>(0);
  /** Bumped on every library load so slower SQLite hydrations cannot overwrite a newer selection. */
  const libraryLoadGenRef = useRef<number>(0);
  const [pendingDroppedBackup, setPendingDroppedBackup] = useState<{
    fileName: string;
    games: LibraryGameItem[];
    folders?: LibraryFolder[];
    mistakeCards?: MistakeCardItem[];
  } | null>(null);

  const refreshFoldersFromSqlite = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const rows = await libraryListFolders();
      const migrated =
        typeof window !== 'undefined' &&
        window.localStorage.getItem('xiangqix_sqlite_v4_migrated') === '1';
      if (rows.length > 0 || migrated) {
        setLibraryFolders(
          rows.map((r) => ({
            id: r.id,
            name: r.name,
            kind: 'custom',
            parentId: null,
            createdAt: new Date((r.createdAt || 0) * 1000).toISOString(),
            updatedAt: new Date((r.updatedAt || 0) * 1000).toISOString(),
            syncStatus: 'synced',
          })),
        );
      }
    } catch {
      /* keep current folders on transient failure */
    }
  }, []);

  const refreshLibrary = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const aggregated = [];
      let offset = 0;
      const pageSize = 500;
      for (;;) {
        const page = await gamesListSummaries({ limit: pageSize, offset });
        if (!page.length) break;
        aggregated.push(...page.map(gameSummaryToLibraryItem));
        if (page.length < pageSize) break;
        offset += page.length;
      }
      setSqliteGames(aggregated);
    } catch (e) {
      // Keep the previous in-memory list — an empty page must not look like an empty library.
      setStatusMessage(
        String(e).replace(/^Error:\s*/, '') || '棋谱库刷新失败，已保留上次列表',
      );
    }
    await refreshFoldersFromSqlite();
    if (refreshMistakeCards) {
      await refreshMistakeCards();
    }
  }, [refreshFoldersFromSqlite, refreshMistakeCards, setStatusMessage]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const markerKey = 'xiangqix_sqlite_v4_migrated';
    void (async () => {
      const alreadyMigrated =
        typeof window !== 'undefined' && window.localStorage.getItem(markerKey) === '1';
      if (!alreadyMigrated) {
        const folders = readStoredFolders();
        const mistakeCards = readStoredMistakeCards();
        const ok = await libraryMigrateLocalCache({
          folders: folders.map((f) => ({ id: f.id, name: f.name })),
          mistakeCards: mistakeCards.map((c) => ({
            id: c.id,
            payloadJson: JSON.stringify(c),
          })),
        });
        if (ok && typeof window !== 'undefined') {
          window.localStorage.setItem(markerKey, '1');
        }
      }
      await refreshLibrary();
    })();
  }, [refreshLibrary]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      writeStoredFolders(libraryFolders);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [libraryFolders]);

  const sessionStoreId = useMemo(
    () =>
      activeLibraryGameId && /^\d+$/.test(activeLibraryGameId)
        ? Number(activeLibraryGameId)
        : null,
    [activeLibraryGameId],
  );

  const canSaveCurrentGame = useMemo(
    () =>
      activeMovesList.length > 0 ||
      (workspace === 'study' &&
        (Object.keys(studyMoveTree.nodes).length > 1 ||
          Boolean(studyMoveTree.nodes[studyMoveTree.rootId]?.comment?.trim()) ||
          getActiveNodeAnnotations(studyMoveTree).arrows.length > 0 ||
          getActiveNodeAnnotations(studyMoveTree).circles.length > 0 ||
          piecesToFen(sessionStartPieces, sessionStartTurn) !== INITIAL_FEN)),
    [activeMovesList.length, workspace, studyMoveTree, sessionStartPieces, sessionStartTurn],
  );

  const activeLibraryGame = useMemo(
    () =>
      activeLibraryGameId ? libraryGames.find((g) => g.id === activeLibraryGameId) || null : null,
    [activeLibraryGameId, libraryGames],
  );

  const isExistingUserSave =
    activeLibraryGame != null && !isBuiltinGameId(activeLibraryGame.id);
  const [autoSaveState, setAutoSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const lastAutoSavedTargetIdRef = useRef<string | null>(null);
  const lastAutoSavedSnapshotRef = useRef<string | null>(null);
  const saveInFlightRef = useRef(false);
  const pendingAutoSaveRef = useRef(false);
  const latestAutoSaveSignatureRef = useRef<string | null>(null);
  const persistLatestRef = useRef<(silent: boolean, opts?: { forceNew?: boolean }) => void>(
    () => {},
  );

  const flushPendingAutoSave = useCallback(() => {
    const sig = latestAutoSaveSignatureRef.current;
    if (sig && lastAutoSavedSnapshotRef.current !== sig) {
      persistLatestRef.current(true);
    }
  }, []);

  const handleApplyFen = useCallback(
    (
      fenStr: string,
      options?: { flipped?: boolean; targetWorkspace?: 'study' | 'setup' },
    ): boolean => {
      const parsed = parseFenToPieces(fenStr);
      if (!parsed) return false;
      flushPendingAutoSave();
      const targetWs = options?.targetWorkspace ?? 'study';
      cancelActiveGameReview();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      setMistakeDrillState(null);
      setLectureSpoilerMask(false);
      const freshTree = buildMoveTreeFromLinearMoves([], undefined, 0);
      rememberSessionStart(parsed.pieces, parsed.turn);
      setStudyResetNonce((n) => n + 1);
      applyStudyMoveTree(freshTree, parsed.pieces, parsed.turn);
      setActiveLibraryGameId(null);
      setWorkspace(targetWs);
      setRightTab('moves');
      setIsAnalyzing(false);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      setFlipped(Boolean(options?.flipped));
      setMetadata((prev) => ({
        ...prev,
        opening: '导入 FEN 局面',
        isFavorite: false,
      }));
      setStatusMessage(
        targetWs === 'setup' ? '已载入 FEN 局面至局面编辑' : '已导入 FEN 局面至拆棋复盘',
      );
      return true;
    },
    [
      cancelActiveGameReview,
      rememberSessionStart,
      applyStudyMoveTree,
      setReviewRuntime,
      setReviewAccuracy,
      setMistakeDrillState,
      setLectureSpoilerMask,
      setStudyResetNonce,
      setActiveLibraryGameId,
      setWorkspace,
      setRightTab,
      setIsAnalyzing,
      setManualTerminalOutcome,
      setDismissedDrawClaimKey,
      setFlipped,
      setMetadata,
      setStatusMessage,
    ],
  );

  const handleApplyPgn = useCallback(
    async (
      text: string,
      fenFallback?: string,
      initialPly?: number,
      options?: { flipped?: boolean },
    ): Promise<boolean> => {
      flushPendingAutoSave();
      cancelActiveGameReview();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      setMistakeDrillState(null);
      setLectureSpoilerMask(false);

      const treeSession = parsePgnTextToMoveTreeSession(text, fenFallback?.trim() || undefined);
      if (treeSession && (treeSession.moves.length > 0 || treeSession.basePieces.length > 0)) {
        const clonedBase = treeSession.basePieces.map((p) => ({ ...p }));
        const clonedMoves = treeSession.moves.map((m) => ({
          ...m,
          piecesSnapshot: m.piecesSnapshot.map((p) => ({ ...p })),
        }));
        const targetPly =
          typeof initialPly === 'number' && Number.isInteger(initialPly)
            ? Math.max(0, Math.min(clonedMoves.length, initialPly))
            : clonedMoves.length;
        const nextTree = hydrateMoveTreeFromCompact(
          treeSession.moveTree,
          clonedBase,
          treeSession.baseTurn,
          clonedMoves,
          targetPly,
        );
        rememberSessionStart(clonedBase, treeSession.baseTurn);
        setStudyResetNonce((n) => n + 1);
        applyStudyMoveTree(nextTree, clonedBase, treeSession.baseTurn);
        setActiveLibraryGameId(null);
        setWorkspace('study');
        setRightTab('moves');
        setIsAnalyzing(false);
        setManualTerminalOutcome(null);
        setDismissedDrawClaimKey(null);
        setFlipped(Boolean(options?.flipped));
        setMetadata((prev) => ({
          ...prev,
          redPlayer: treeSession.metadata.redPlayer || prev.redPlayer,
          blackPlayer: treeSession.metadata.blackPlayer || prev.blackPlayer,
          event: treeSession.metadata.event || prev.event,
          date: treeSession.metadata.date || prev.date,
          opening:
            treeSession.metadata.opening ||
            (clonedMoves.length > 0 ? '导入 PGN 棋谱' : prev.opening),
          result: treeSession.metadata.result || prev.result,
          isFavorite: false,
        }));
        const varCount = countTreeVariations(nextTree);
        setStatusMessage(
          clonedMoves.length
            ? `已载入 PGN · 主线 ${clonedMoves.length} 手${
                varCount > 0 ? `（含 ${varCount} 处变着分支）` : ''
              }`
            : '已载入 PGN 局面',
        );
        return true;
      }

      if (!isTauriRuntime()) {
        setStatusMessage('PGN 无法按中文记谱解析，浏览器预览也不支持本地客户端解析');
        return false;
      }
      const parsed = await parsePgn(text);
      if (!parsed || !parsed.moves?.length) {
        if (parsed?.startFen) {
          const fenParsed = parseFenToPieces(parsed.startFen);
          if (fenParsed) {
            const freshTree = buildMoveTreeFromLinearMoves([], undefined, 0);
            rememberSessionStart(fenParsed.pieces, fenParsed.turn);
            setStudyResetNonce((n) => n + 1);
            applyStudyMoveTree(freshTree, fenParsed.pieces, fenParsed.turn);
            setActiveLibraryGameId(null);
            setWorkspace('study');
            setFlipped(false);
            return true;
          }
        }
        return false;
      }
      const startFen = parsed.startFen || INITIAL_FEN;
      const rebuilt = await uciMovesToRecords(startFen, parsed.moves);
      if (!rebuilt) {
        setStatusMessage('PGN 着法无法按象棋规则重放');
        return false;
      }
      const baseT = campFromFen(startFen);
      const targetPly =
        typeof initialPly === 'number' && Number.isInteger(initialPly)
          ? Math.max(0, Math.min(rebuilt.moves.length, initialPly))
          : rebuilt.moves.length;
      const nextTree = buildMoveTreeFromLinearMoves(rebuilt.moves, undefined, targetPly);
      rememberSessionStart(rebuilt.startPieces, baseT);
      setStudyResetNonce((n) => n + 1);
      applyStudyMoveTree(nextTree, rebuilt.startPieces, baseT);
      setActiveLibraryGameId(null);
      setWorkspace('study');
      setRightTab('moves');
      setFlipped(false);
      const h = parsed.headers || {};
      setMetadata((prev) => ({
        ...prev,
        redPlayer: h.Red || h.RedPlayer || prev.redPlayer,
        blackPlayer: h.Black || h.BlackPlayer || prev.blackPlayer,
        event: h.Event || prev.event,
        date: h.Date || prev.date,
        opening: h.Opening || prev.opening,
        result:
          parsed.result === '1-0'
            ? '红胜'
            : parsed.result === '0-1'
              ? '黑胜'
              : parsed.result === '1/2-1/2'
                ? '和棋'
                : prev.result,
        isFavorite: false,
      }));
      setStatusMessage(`已载入 PGN · ${rebuilt.moves.length} 手`);
      return true;
    },
    [
      rememberSessionStart,
      cancelActiveGameReview,
      applyStudyMoveTree,
      setReviewRuntime,
      setReviewAccuracy,
      setMistakeDrillState,
      setLectureSpoilerMask,
      setStudyResetNonce,
      setActiveLibraryGameId,
      setWorkspace,
      setRightTab,
      setIsAnalyzing,
      setManualTerminalOutcome,
      setDismissedDrawClaimKey,
      setFlipped,
      setMetadata,
      setStatusMessage,
    ],
  );

  const handleApplyParsedImportSession = useCallback(
    (session: ParsedImportSession) => {
      flushPendingAutoSave();
      cancelActiveGameReview();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      setMistakeDrillState(null);
      setLectureSpoilerMask(false);
      const clonedBase = session.basePieces.map((p) => ({ ...p }));
      const clonedMoves = session.moves.map((m) => ({
        ...m,
        piecesSnapshot: m.piecesSnapshot.map((p) => ({ ...p })),
      }));
      const nextTree = session.moveTree
        ? hydrateMoveTreeFromCompact(
            session.moveTree,
            clonedBase,
            session.baseTurn,
            clonedMoves,
            clonedMoves.length,
          )
        : buildMoveTreeFromLinearMoves(clonedMoves, undefined, clonedMoves.length);
      rememberSessionStart(clonedBase, session.baseTurn);
      setStudyResetNonce((n) => n + 1);
      applyStudyMoveTree(nextTree, clonedBase, session.baseTurn);
      setActiveLibraryGameId(null);
      setWorkspace('study');
      setRightTab('moves');
      setIsAnalyzing(false);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      setFlipped(false);
      setMetadata((prev) => ({
        ...prev,
        redPlayer: session.metadata.redPlayer || prev.redPlayer,
        blackPlayer: session.metadata.blackPlayer || prev.blackPlayer,
        event: session.metadata.event || prev.event,
        date: session.metadata.date || prev.date,
        opening: session.metadata.opening || prev.opening,
        result: session.metadata.result || prev.result,
        isFavorite: false,
      }));
      const varCount = countTreeVariations(nextTree);
      if (session.warning) {
        setImportBannerMessage(session.warning);
        setStatusMessage(session.warning);
      } else {
        const msg = `已导入「${session.fileName}」（主线 ${clonedMoves.length} 手${
          varCount > 0 ? ` · 含 ${varCount} 处变着分支` : ''
        }）`;
        setImportBannerMessage(msg);
        setStatusMessage(msg);
      }
    },
    [
      rememberSessionStart,
      cancelActiveGameReview,
      applyStudyMoveTree,
      setReviewRuntime,
      setReviewAccuracy,
      setMistakeDrillState,
      setLectureSpoilerMask,
      setStudyResetNonce,
      setActiveLibraryGameId,
      setWorkspace,
      setRightTab,
      setIsAnalyzing,
      setManualTerminalOutcome,
      setDismissedDrawClaimKey,
      setFlipped,
      setMetadata,
      setImportBannerMessage,
      setStatusMessage,
    ],
  );

  const fetchAllSqliteGames = useCallback(async (): Promise<GameRecord[]> => {
    if (!isTauriRuntime()) return [];
    const out: GameRecord[] = [];
    let offset = 0;
    const pageSize = 500;
    for (;;) {
      const page = await gamesList({ limit: pageSize, offset });
      if (!page.length) break;
      out.push(...page);
      if (page.length < pageSize) break;
      offset += page.length;
    }
    return out;
  }, []);

  const handleExportLibraryBackup = useCallback(async (): Promise<{
    gameCount: number;
    folderCount: number;
    mistakeCount: number;
  }> => {
    const cardsSnapshot = getMistakeCards ? getMistakeCards() : readStoredMistakeCards();
    const foldersSnapshot = libraryFolders.filter((f) => f.kind === 'custom');
    const { downloadLibraryBackupJson } = await import('../utils/fileImportExport');
    if (!isTauriRuntime()) {
      downloadLibraryBackupJson(libraryGames, foldersSnapshot, cardsSnapshot);
      return {
        gameCount: libraryGames.length,
        folderCount: foldersSnapshot.length,
        mistakeCount: cardsSnapshot.length,
      };
    }
    const fullRecords = await fetchAllSqliteGames();
    const fullUserGames = fullRecords.map(gameRecordToLibraryItem);
    const exportGames = [...fullUserGames, ...builtinLibraryGames];
    downloadLibraryBackupJson(exportGames, foldersSnapshot, cardsSnapshot);
    return {
      gameCount: exportGames.length,
      folderCount: foldersSnapshot.length,
      mistakeCount: cardsSnapshot.length,
    };
  }, [builtinLibraryGames, fetchAllSqliteGames, getMistakeCards, libraryFolders, libraryGames]);

  const handleRestoreLibraryBackup = useCallback(
    async (
      incoming: LibraryGameItem[],
      strategy: LibraryBackupImportStrategy,
      incomingFolders?: LibraryFolder[],
      incomingMistakeCards?: MistakeCardItem[],
    ): Promise<{ addedCount: number; updatedCount: number }> => {
      let addedCount = 0;
      let updatedCount = 0;

      const computeNextFolders = (prev: LibraryFolder[]): LibraryFolder[] => {
        if (incomingFolders === undefined) return prev;
        if (strategy === 'replace') {
          return incomingFolders.filter((f) => f.kind === 'custom');
        }
        const byId = new Map(prev.map((f) => [f.id, f]));
        for (const f of incomingFolders) {
          if (f.kind !== 'custom') continue;
          byId.set(f.id, f);
        }
        return Array.from(byId.values());
      };

      const computeNextMistakeCards = (prev: MistakeCardItem[]): MistakeCardItem[] => {
        if (incomingMistakeCards === undefined) return prev;
        if (strategy === 'replace') {
          return incomingMistakeCards;
        }
        const byId = new Map(prev.map((c) => [c.id, c]));
        for (const c of incomingMistakeCards) {
          const cur = byId.get(c.id);
          if (!cur || c.updatedAt >= cur.updatedAt) {
            byId.set(c.id, c);
          }
        }
        return Array.from(byId.values());
      };

      const nextFolders = computeNextFolders(libraryFolders);
      if (incomingFolders !== undefined) {
        setLibraryFolders(nextFolders);
      }

      if (incomingMistakeCards !== undefined && applyMistakeCards) {
        const curCards = getMistakeCards ? getMistakeCards() : readStoredMistakeCards();
        const nextCards = computeNextMistakeCards(curCards);
        applyMistakeCards(nextCards);
        if (isTauriRuntime()) {
          await libraryReplaceMistakeCards(
            nextCards.map((c) => ({ id: c.id, payloadJson: JSON.stringify(c) })),
          );
        }
      }

      if (!isTauriRuntime()) {
        setLocalFallbackUserGames((prev) => {
          if (strategy === 'replace') {
            addedCount = incoming.length;
            return incoming.filter((g) => !isBuiltinGameId(g.id));
          }
          const byId = new Set(prev.map((g) => g.id));
          const merged = [...prev];
          for (const g of incoming) {
            if (isBuiltinGameId(g.id)) continue;
            if (byId.has(g.id)) {
              const idx = merged.findIndex((x) => x.id === g.id);
              if (idx >= 0) merged[idx] = g;
              updatedCount++;
            } else {
              merged.unshift(g);
              addedCount++;
            }
          }
          return merged;
        });
        setImportBannerMessage(
          strategy === 'replace'
            ? `已恢复备份（共 ${incoming.length} 局）`
            : `已合并备份：新增 ${addedCount} 局，更新 ${updatedCount} 局`,
        );
        return { addedCount, updatedCount };
      }

      if (incomingFolders !== undefined) {
        await libraryReplaceFolders(
          nextFolders.filter((f) => f.kind === 'custom').map((f) => ({ id: f.id, name: f.name })),
        );
      }

      const current = await fetchAllSqliteGames();
      const builtinOverrides = strategy === 'replace' ? {} : readBuiltinLibraryOverrides();
      const payloadsToUpsert: ReturnType<typeof libraryItemToUpsertPayload>[] = [];

      if (strategy === 'replace') {
        for (const rec of current) await gamesDelete(rec.id);
        for (const item of incoming) {
          if (isBuiltinGameId(item.id)) {
            builtinOverrides[item.id] = {
              isFavorite: item.isFavorite,
              folderIds: item.folderIds,
              tags: item.tags,
              deleted: false,
            };
            updatedCount++;
            continue;
          }
          payloadsToUpsert.push(libraryItemToUpsertPayload(item, null));
        }
      } else {
        const keyOf = (g: {
          red: string;
          black: string;
          date: string;
          event: string;
          result: string;
          plyCount: number;
        }) => `${g.red}|${g.black}|${g.date}|${g.event}|${g.result}|${g.plyCount}`;
        const byKey = new Map(current.map((rec) => [keyOf(rec), rec]));
        for (const item of incoming) {
          if (isBuiltinGameId(item.id)) {
            builtinOverrides[item.id] = {
              isFavorite: item.isFavorite,
              folderIds: item.folderIds,
              tags: item.tags,
              deleted: false,
            };
            updatedCount++;
            continue;
          }
          const key = keyOf({
            red: item.redPlayer,
            black: item.blackPlayer,
            date: item.date,
            event: item.event,
            result: resultToPgnToken(item.result),
            plyCount: item.movesData?.length ?? item.pliesCount,
          });
          const match = byKey.get(key);
          payloadsToUpsert.push(libraryItemToUpsertPayload(item, match ? match.id : null));
          if (match) updatedCount++;
          else addedCount++;
        }
      }

      if (payloadsToUpsert.length > 0) {
        const batchRes = await gamesUpsertBatch(payloadsToUpsert);
        if (batchRes) {
          if (strategy === 'replace') {
            addedCount += batchRes.length;
          }
        } else {
          let okCount = 0;
          for (const pld of payloadsToUpsert) {
            if (await gamesUpsert(pld)) okCount++;
          }
          if (strategy === 'replace') addedCount += okCount;
        }
      }

      writeBuiltinLibraryOverrides(builtinOverrides);
      setBuiltinRev((r) => r + 1);
      await refreshLibrary();
      setImportBannerMessage(
        strategy === 'replace'
          ? `已使用备份替换棋谱库（载入 ${addedCount} 局自存谱）`
          : `已合并棋谱库备份：新增 ${addedCount} 局，更新 ${updatedCount} 局`,
      );
      return { addedCount, updatedCount };
    },
    [
      applyMistakeCards,
      fetchAllSqliteGames,
      getMistakeCards,
      libraryFolders,
      refreshLibrary,
      setImportBannerMessage,
    ],
  );

  const handleBatchImportLibraryFiles = useCallback(
    async (files: File[], targetFolderId?: string | null): Promise<BatchImportOutcome> => {
      const outcome = await extractBatchLibraryGamesFromFiles(files, libraryGames, targetFolderId);
      if (outcome.addedGames.length > 0) {
        if (isTauriRuntime()) {
          const payloads = outcome.addedGames.map((item) => libraryItemToUpsertPayload(item, null));
          const batchRes = await gamesUpsertBatch(payloads);
          if (!batchRes) {
            for (const pld of payloads) {
              await gamesUpsert(pld);
            }
          }
          await refreshLibrary();
        } else {
          setLocalFallbackUserGames((prev) => {
            const existingFps = new Set(prev.map((g) => computeLibraryGameFingerprint(g)));
            const fresh = outcome.addedGames.filter(
              (g) => !existingFps.has(computeLibraryGameFingerprint(g)),
            );
            return fresh.length > 0 ? [...fresh, ...prev] : prev;
          });
        }
      }
      return outcome;
    },
    [libraryGames, refreshLibrary],
  );

  const handleCreateLibraryFolder = useCallback((name: string): LibraryFolder | null => {
    const clean = name.trim().slice(0, 20);
    if (!clean) return null;
    const nowIso = new Date().toISOString();
    const created: LibraryFolder = {
      id: `folder-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      name: clean,
      kind: 'custom',
      parentId: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      syncStatus: 'local-only',
    };
    setLibraryFolders((prev) => [...prev, created]);
    if (isTauriRuntime()) {
      void libraryUpsertFolder(created.id, created.name);
    }
    return created;
  }, []);

  const handleRenameLibraryFolder = useCallback((folderId: string, name: string) => {
    const clean = name.trim().slice(0, 20);
    if (!clean) return;
    const nowIso = new Date().toISOString();
    setLibraryFolders((prev) =>
      prev.map((f) => (f.id === folderId ? { ...f, name: clean, updatedAt: nowIso } : f)),
    );
    if (isTauriRuntime()) {
      void libraryUpsertFolder(folderId, clean);
    }
  }, []);

  const handleDeleteLibraryFolder = useCallback(
    (folderId: string) => {
      setLibraryFolders((prev) => prev.filter((f) => f.id !== folderId));
      const overrides = readBuiltinLibraryOverrides();
      let overridesChanged = false;
      for (const id of Object.keys(overrides)) {
        const entry = overrides[id];
        if (entry?.folderIds?.includes(folderId)) {
          overrides[id] = {
            ...entry,
            folderIds: entry.folderIds.filter((x) => x !== folderId),
          };
          overridesChanged = true;
        }
      }
      if (overridesChanged) {
        writeBuiltinLibraryOverrides(overrides);
        setBuiltinRev((r) => r + 1);
      }
      setLocalFallbackUserGames((prev) =>
        prev.map((g) =>
          Array.isArray(g.folderIds) && g.folderIds.includes(folderId)
            ? { ...g, folderIds: g.folderIds.filter((id) => id !== folderId) }
            : g,
        ),
      );
      if (isTauriRuntime()) {
        const affected = sqliteGames.filter((g) => g.folderIds?.includes(folderId));
        void (async () => {
          await libraryDeleteFolder(folderId);
          if (affected.length > 0) {
            const payloads = affected
              .map((g) => {
                const numId = Number(g.id);
                if (!Number.isFinite(numId) || numId <= 0) return null;
                const updated: LibraryGameItem = {
                  ...g,
                  folderIds: (g.folderIds || []).filter((id) => id !== folderId),
                };
                return libraryItemToUpsertPayload(updated, numId);
              })
              .filter((x): x is ReturnType<typeof libraryItemToUpsertPayload> => x !== null);
            if (payloads.length > 0) {
              await gamesUpsertBatch(payloads);
            }
          }
          await refreshLibrary();
        })();
      }
    },
    [sqliteGames, refreshLibrary],
  );

  const handleToggleGameFolder = useCallback(
    (gameId: string, folderId: string) => {
      const target = libraryGames.find((g) => g.id === gameId);
      if (!target) return;
      const curr = target.folderIds || [];
      const nextFolders = curr.includes(folderId)
        ? curr.filter((id) => id !== folderId)
        : [...curr, folderId];
      if (isBuiltinGameId(gameId)) {
        const overrides = readBuiltinLibraryOverrides();
        overrides[gameId] = { ...(overrides[gameId] || {}), folderIds: nextFolders };
        writeBuiltinLibraryOverrides(overrides);
        setBuiltinRev((r) => r + 1);
        return;
      }
      const shouldPromote = target.category === 'recent' && nextFolders.length > 0;
      const updatedItem: LibraryGameItem = {
        ...target,
        ...(shouldPromote ? { category: 'user' as const } : {}),
        folderIds: nextFolders,
        updatedAt: new Date().toISOString(),
      };
      if (isTauriRuntime() && /^\d+$/.test(gameId)) {
        const numId = Number(gameId);
        setSqliteGames((prev) => prev.map((g) => (g.id === gameId ? updatedItem : g)));
        void gamesUpsert(libraryItemToUpsertPayload(updatedItem, numId))
          .then(() => refreshLibrary())
          .catch((e) => {
            setStatusMessage(String(e).replace(/^Error:\s*/, '') || '文件夹更新失败');
          });
      } else {
        setLocalFallbackUserGames((prev) => prev.map((g) => (g.id === gameId ? updatedItem : g)));
      }
    },
    [libraryGames, refreshLibrary, setStatusMessage],
  );

  const handleUpdateGameTags = useCallback(
    (gameId: string, tags: string[]) => {
      const target = libraryGames.find((g) => g.id === gameId);
      if (!target) return;
      if (isBuiltinGameId(gameId)) {
        const overrides = readBuiltinLibraryOverrides();
        overrides[gameId] = { ...(overrides[gameId] || {}), tags };
        writeBuiltinLibraryOverrides(overrides);
        setBuiltinRev((r) => r + 1);
        return;
      }
      const shouldPromote = target.category === 'recent' && tags.length > 0;
      const updatedItem: LibraryGameItem = {
        ...target,
        ...(shouldPromote ? { category: 'user' as const } : {}),
        tags,
        updatedAt: new Date().toISOString(),
      };
      if (isTauriRuntime() && /^\d+$/.test(gameId)) {
        const numId = Number(gameId);
        setSqliteGames((prev) => prev.map((g) => (g.id === gameId ? updatedItem : g)));
        void gamesUpsert(libraryItemToUpsertPayload(updatedItem, numId))
          .then(() => refreshLibrary())
          .catch((e) => {
            setStatusMessage(String(e).replace(/^Error:\s*/, '') || '标签更新失败');
          });
      } else {
        setLocalFallbackUserGames((prev) => prev.map((g) => (g.id === gameId ? updatedItem : g)));
      }
    },
    [libraryGames, refreshLibrary, setStatusMessage],
  );

  const handleExportLibraryGame = useCallback(
    async (game: LibraryGameItem) => {
      let effectiveGame = game;
      if (isTauriRuntime() && /^\d+$/.test(game.id) && !game.moveTree) {
        const rec = await gamesGet(Number(game.id));
        if (rec) {
          const hydrated = gameRecordToLibraryItem(rec);
          if (hydrated.moveTree) {
            effectiveGame = hydrated;
          } else if (rec.treeJson && rec.treeJson.trim().length > 0) {
            const exportedText = await gamesExportPgn([rec.id]);
            if (exportedText) {
              const fileName = sanitizeExportFilename(
                `${game.redPlayer}_vs_${game.blackPlayer}_${game.opening || 'xiangqi'}`,
              );
              downloadTextFile(`${fileName}.pgn`, exportedText);
              return;
            }
          }
        }
      }

      let baseFenStr = effectiveGame.baseFen || effectiveGame.fen || INITIAL_FEN;
      let exportMovesList: MoveRecord[] = [];
      let basePieces = createInitialPieces('even');
      let baseTurn: Camp = 'red';
      if (effectiveGame.movesData && effectiveGame.movesData.length > 0) {
        const parsedBase = parseFenToPieces(effectiveGame.baseFen || INITIAL_FEN);
        basePieces = parsedBase ? parsedBase.pieces : createInitialPieces('even');
        baseTurn = parsedBase ? parsedBase.turn : 'red';
        baseFenStr = piecesToFen(basePieces, baseTurn);
        exportMovesList = replayCompactMoves(basePieces, effectiveGame.movesData, baseTurn).moves;
      } else if (!effectiveGame.fen && !effectiveGame.moveTree) {
        // Never fall back to the demo session while keeping this entry's metadata.
        setStatusMessage('该条目无可用着法或 FEN，无法导出');
        return;
      }
      const pgnContent = effectiveGame.moveTree
        ? formatMoveTreeToPgn(
            effectiveGame,
            hydrateMoveTreeFromCompact(
              effectiveGame.moveTree,
              basePieces,
              baseTurn,
              exportMovesList,
              exportMovesList.length,
            ),
            baseFenStr,
            true,
            true,
          )
        : formatGameToPgn(effectiveGame, exportMovesList, baseFenStr, true);
      const fileName = sanitizeExportFilename(
        `${effectiveGame.redPlayer}_vs_${effectiveGame.blackPlayer}_${effectiveGame.opening || 'xiangqi'}`,
      );
      downloadTextFile(`${fileName}.pgn`, pgnContent);
    },
    [setStatusMessage],
  );

  const handleLoadLibraryGame = useCallback(
    (game: LibraryGameItem) => {
      flushPendingAutoSave();
      const loadGen = ++libraryLoadGenRef.current;
      cancelActiveGameReview();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      setMistakeDrillState(null);
      setLectureSpoilerMask(false);
      setFlipped(false);

      const loadStructuredItem = (item: LibraryGameItem) => {
        if (loadGen !== libraryLoadGenRef.current) return false;
        setWorkspace('study');
        setRightTab('moves');
        setIsAnalyzing(false);
        setManualTerminalOutcome(null);
        setDismissedDrawClaimKey(null);
        setMetadata((prev) => ({
          ...prev,
          redPlayer: item.redPlayer,
          blackPlayer: item.blackPlayer,
          event: item.event,
          date: item.date,
          result: item.result,
          opening: item.opening,
          isFavorite: item.isFavorite,
        }));
        const isEndgameEntry = item.category === 'endgame';

        if (item.movesData && item.movesData.length > 0) {
          const parsedBase = parseFenToPieces(item.baseFen || item.fen || INITIAL_FEN);
          const basePieces = parsedBase ? parsedBase.pieces : createInitialPieces('even');
          const baseTurn = parsedBase ? parsedBase.turn : 'red';
          const replayed = replayCompactMoves(basePieces, item.movesData, baseTurn);
          const targetPly = isEndgameEntry ? 0 : replayed.moves.length;
          const nextTree = item.moveTree
            ? hydrateMoveTreeFromCompact(
                item.moveTree,
                basePieces,
                baseTurn,
                replayed.moves,
                targetPly,
                undefined,
                isEndgameEntry ? 'root' : undefined,
              )
            : buildMoveTreeFromLinearMoves(replayed.moves, undefined, targetPly);
          rememberSessionStart(basePieces, baseTurn);
          setStudyResetNonce((n) => n + 1);
          applyStudyMoveTree(nextTree, basePieces, baseTurn);
          setActiveLibraryGameId(item.id);
          const parsedReview = parseReviewJson(item.reviewJson);
          if (parsedReview) {
            setReviewRuntime(runtimeFromSnapshot(parsedReview, reviewGenRef.current));
            setReviewAccuracy({
              red: item.accuracyRed > 0 ? item.accuracyRed : null,
              black: item.accuracyBlack > 0 ? item.accuracyBlack : null,
            });
          }
          setStatusMessage(`已打开「${item.opening || item.event}」`);
          return true;
        }

        if (item.fen) {
          const parsed = parseFenToPieces(item.fen);
          if (parsed) {
            const nextTree = item.moveTree
              ? hydrateMoveTreeFromCompact(
                  item.moveTree,
                  parsed.pieces,
                  parsed.turn,
                  [],
                  0,
                  undefined,
                  isEndgameEntry ? 'root' : undefined,
                )
              : buildMoveTreeFromLinearMoves([], undefined, 0);
            rememberSessionStart(parsed.pieces, parsed.turn);
            setStudyResetNonce((n) => n + 1);
            applyStudyMoveTree(nextTree, parsed.pieces, parsed.turn);
            setActiveLibraryGameId(item.id);
            setStatusMessage('已载入局面 FEN');
            return true;
          }
        }
        return false;
      };

      const n = Number(game.id);
      if (isTauriRuntime() && Number.isFinite(n) && n > 0 && /^\d+$/.test(game.id)) {
        void (async () => {
          const rec = await gamesGet(n);
          if (loadGen !== libraryLoadGenRef.current) return;
          if (rec) {
            const hydratedItem = gameRecordToLibraryItem(rec);
            if (hydratedItem.moveTree) {
              loadStructuredItem(hydratedItem);
              return;
            }
            const ucis = (rec.movesUci || '')
              .split(/\s+/)
              .map((s) => s.trim())
              .filter(Boolean);
            const startFen = rec.startFen || INITIAL_FEN;
            if (ucis.length > 0) {
              const rebuilt = await uciMovesToRecords(startFen, ucis);
              if (loadGen !== libraryLoadGenRef.current) return;
              if (rebuilt) {
                const baseT = campFromFen(startFen);
                const nextTree = buildMoveTreeFromLinearMoves(
                  rebuilt.moves,
                  undefined,
                  rebuilt.moves.length,
                );
                setWorkspace('study');
                setRightTab('moves');
                setIsAnalyzing(false);
                setManualTerminalOutcome(null);
                setDismissedDrawClaimKey(null);
                setMetadata((prev) => ({
                  ...prev,
                  redPlayer: hydratedItem.redPlayer,
                  blackPlayer: hydratedItem.blackPlayer,
                  event: hydratedItem.event,
                  date: hydratedItem.date,
                  result: hydratedItem.result,
                  opening: hydratedItem.opening,
                  isFavorite: hydratedItem.isFavorite,
                }));
                rememberSessionStart(rebuilt.startPieces, baseT);
                setStudyResetNonce((n2) => n2 + 1);
                applyStudyMoveTree(nextTree, rebuilt.startPieces, baseT);
                setActiveLibraryGameId(String(rec.id));
                const parsedReview = parseReviewJson(rec.reviewJson);
                if (parsedReview) {
                  setReviewRuntime(runtimeFromSnapshot(parsedReview, reviewGenRef.current));
                  setReviewAccuracy({
                    red: hydratedItem.accuracyRed > 0 ? hydratedItem.accuracyRed : null,
                    black: hydratedItem.accuracyBlack > 0 ? hydratedItem.accuracyBlack : null,
                  });
                }
                setStatusMessage(`已打开库中对局 #${rec.id}`);
                return;
              }
            }
            if (loadStructuredItem(hydratedItem)) return;
          }
          if (loadGen !== libraryLoadGenRef.current) return;
          if (!loadStructuredItem(game)) {
            setStatusMessage('该条目无可用着法或 FEN，无法载入');
          }
        })();
        return;
      }

      if (!loadStructuredItem(game)) {
        if (loadGen !== libraryLoadGenRef.current) return;
        setStatusMessage('该条目无可用着法或 FEN，无法载入');
      }
    },
    [
      rememberSessionStart,
      cancelActiveGameReview,
      applyStudyMoveTree,
      reviewGenRef,
      setReviewRuntime,
      setReviewAccuracy,
      setMistakeDrillState,
      setLectureSpoilerMask,
      setFlipped,
      setWorkspace,
      setRightTab,
      setIsAnalyzing,
      setManualTerminalOutcome,
      setDismissedDrawClaimKey,
      setMetadata,
      setStudyResetNonce,
      setActiveLibraryGameId,
      setStatusMessage,
    ],
  );

  const handleLoadLibraryGameAtHit = useCallback(
    (hit: PositionSearchHit, applyMirror: boolean) => {
      flushPendingAutoSave();
      const loadGen = ++libraryLoadGenRef.current;
      cancelActiveGameReview();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      setMistakeDrillState(null);
      setLectureSpoilerMask(false);
      setFlipped(false);

      const applyLoadedHit = (game: LibraryGameItem) => {
        if (loadGen !== libraryLoadGenRef.current) return;
        const baseSourceFen = game.baseFen || game.fen || INITIAL_FEN;
        const parsedBase = parseFenToPieces(baseSourceFen);
        const rawBasePieces = parsedBase ? parsedBase.pieces : createInitialPieces('even');
        const rawBaseTurn = parsedBase ? parsedBase.turn : 'red';
        const replayedMoves =
          game.movesData && game.movesData.length > 0
            ? replayCompactMoves(rawBasePieces, game.movesData, rawBaseTurn).moves
            : [];

        const rawTree = game.moveTree
          ? hydrateMoveTreeFromCompact(
              game.moveTree,
              rawBasePieces,
              rawBaseTurn,
              replayedMoves,
              hit.matchedPly,
              undefined,
              hit.matchedNodeId,
            )
          : buildMoveTreeFromLinearMoves(replayedMoves, undefined, hit.matchedPly);

        const shouldMirror = applyMirror && hit.isMirrored;
        const finalBundle = shouldMirror
          ? mirrorMoveTreeState(rawTree, rawBasePieces)
          : { tree: rawTree, basePieces: rawBasePieces };

        setWorkspace('study');
        setRightTab('moves');
        setIsAnalyzing(false);
        setManualTerminalOutcome(null);
        setDismissedDrawClaimKey(null);
        setMetadata((prev) => ({
          ...prev,
          redPlayer: game.redPlayer,
          blackPlayer: game.blackPlayer,
          event: game.event,
          date: game.date,
          result: game.result,
          opening: game.opening,
          isFavorite: game.isFavorite,
        }));
        rememberSessionStart(finalBundle.basePieces, rawBaseTurn);
        setStudyResetNonce((n) => n + 1);
        applyStudyMoveTree(finalBundle.tree, finalBundle.basePieces, rawBaseTurn);
        setActiveLibraryGameId(game.id);
        const msg = `已定位至「${game.opening || game.event}」第 ${hit.matchedPly} 手${
          shouldMirror ? ' · 已自动左右镜像对齐当前盘面' : ''
        }`;
        setImportBannerMessage(msg);
        setStatusMessage(msg);
      };

      const needsSqlHydration =
        isTauriRuntime() &&
        /^\d+$/.test(hit.game.id) &&
        !hit.game.moveTree &&
        (!hit.game.movesData || hit.game.movesData.length === 0);

      if (needsSqlHydration) {
        void (async () => {
          const rec = await gamesGet(Number(hit.game.id));
          if (loadGen !== libraryLoadGenRef.current) return;
          const hydrated = rec ? gameRecordToLibraryItem(rec) : hit.game;
          applyLoadedHit(hydrated);
        })();
        return;
      }

      applyLoadedHit(hit.game);
    },
    [
      cancelActiveGameReview,
      rememberSessionStart,
      applyStudyMoveTree,
      setReviewRuntime,
      setReviewAccuracy,
      setMistakeDrillState,
      setLectureSpoilerMask,
      setFlipped,
      setWorkspace,
      setRightTab,
      setIsAnalyzing,
      setManualTerminalOutcome,
      setDismissedDrawClaimKey,
      setMetadata,
      setStudyResetNonce,
      setActiveLibraryGameId,
      setImportBannerMessage,
      setStatusMessage,
    ],
  );

  const persistCurrentGame = useCallback((silent: boolean, opts?: { forceNew?: boolean }) => {
    if (!canSaveCurrentGame) {
      if (!silent) setStatusMessage('标准开局空谱不能保存');
      return;
    }
    const forceNew = Boolean(opts?.forceNew);
    const sourceMoves = workspace === 'study' ? mainMoves : activeMovesList;
    const compactMoves: CompactLibraryMove[] = sourceMoves.map((m) => ({
      from: { ...m.from },
      to: { ...m.to },
      evalScore: m.evalScore,
      ...(typeof m.mateIn === 'number' ? { mateIn: m.mateIn } : {}),
      quality: m.quality,
      ...(m.nag ? { nag: m.nag } : {}),
      ...(m.comment ? { comment: m.comment } : {}),
      ...(Array.isArray(m.motifs) && m.motifs.length > 0 ? { motifs: m.motifs } : {}),
      ...(m.annotations ? { annotations: m.annotations } : {}),
    }));
    const redQs = sourceMoves
      .filter((m) => m.piece.camp === 'red' && m.quality)
      .map((m) => m.quality as MoveQuality);
    const blackQs = sourceMoves
      .filter((m) => m.piece.camp === 'black' && m.quality)
      .map((m) => m.quality as MoveQuality);
    const accuracyRed = accuracyFromQualities(redQs) ?? 0;
    const accuracyBlack = accuracyFromQualities(blackQs) ?? 0;
    const todayStr = new Date().toISOString().slice(0, 10);
    const baseFenStr =
      workspace === 'study'
        ? piecesToFen(sessionStartPieces, sessionStartTurn)
        : piecesToFen(pieces, turn);
    const currentFenStr = piecesToFen(pieces, turn);
    const inferredOpening = getMatchedOpeningName() || metadata.opening || '自定义对局';

    const buildMoveCoordsKey = (moves?: CompactLibraryMove[]) =>
      (moves ?? [])
        .map((m) => `${m.from.row}${m.from.col}${m.to.row}${m.to.col}`)
        .join(',');
    const targetMovesKey = buildMoveCoordsKey(compactMoves);
    const targetBaseFenNorm = baseFenStr.trim();
    const hasStudyVariations =
      workspace === 'study' && countTreeVariations(studyMoveTree) > 0;
    const targetMoveTreeKey =
      workspace === 'study' ? JSON.stringify(serializeMoveTreeToCompact(studyMoveTree)) : '';

    // Avoid clobbering an existing SQLite entry (whose summary omits `treeJson`) when the
    // unlinked study session carries variations or when the user explicitly chose "另存为新谱".
    const matchedExistingUser =
      !forceNew && !(activeLibraryGame && !isBuiltinGameId(activeLibraryGame.id))
        ? libraryGames.find((g) => {
            if (isBuiltinGameId(g.id)) return false;
            if (g.category !== 'user' && g.category !== 'recent') return false;
            if ((g.baseFen || g.fen || '').trim() !== targetBaseFenNorm) return false;
            if ((g.pliesCount ?? g.movesData?.length ?? 0) !== compactMoves.length) return false;
            if (buildMoveCoordsKey(g.movesData) !== targetMovesKey) return false;
            if (hasStudyVariations) {
              if (!g.moveTree || JSON.stringify(g.moveTree) !== targetMoveTreeKey) return false;
            } else if (targetMoveTreeKey && g.moveTree) {
              if (JSON.stringify(g.moveTree) !== targetMoveTreeKey) return false;
            }
            return true;
          }) ?? null
        : null;

    const existingUserTarget = forceNew
      ? null
      : activeLibraryGame && !isBuiltinGameId(activeLibraryGame.id)
        ? activeLibraryGame
        : matchedExistingUser;
    const resolvedStoreId = forceNew
      ? null
      : (sessionStoreId ??
        (existingUserTarget && /^\d+$/.test(existingUserTarget.id)
          ? Number(existingUserTarget.id)
          : null));
    const reviewSnap =
      workspace === 'study' && reviewRuntime ? snapshotFromRuntime(reviewRuntime) : null;
    // Incomplete / cancelled review must clear stored scores (empty string), not leave stale JSON.
    const reviewJsonForSave =
      workspace === 'study' ? (reviewSnap ? serializeReview(reviewSnap) : '') : undefined;
    const newEntry: LibraryGameItem = {
      id: existingUserTarget ? existingUserTarget.id : `user-${Date.now()}`,
      redPlayer: metadata.redPlayer,
      blackPlayer: metadata.blackPlayer,
      event: metadata.event || '本地存局 · 拆棋复盘',
      date: todayStr,
      result: metadata.result,
      opening: inferredOpening,
      pliesCount: compactMoves.length,
      accuracyRed: reviewSnap ? accuracyRed : 0,
      accuracyBlack: reviewSnap ? accuracyBlack : 0,
      isFavorite: metadata.isFavorite,
      category: 'user',
      baseFen: baseFenStr,
      fen: currentFenStr,
      movesData: compactMoves,
      materialSignature: computeMaterialSignature(pieces),
      updatedAt: new Date().toISOString(),
      syncStatus: 'local-only',
      ...(reviewJsonForSave !== undefined ? { reviewJson: reviewJsonForSave } : {}),
      ...(existingUserTarget?.folderIds ? { folderIds: existingUserTarget.folderIds } : {}),
      ...(existingUserTarget?.tags ? { tags: existingUserTarget.tags } : {}),
      ...(workspace === 'study' ? { moveTree: serializeMoveTreeToCompact(studyMoveTree) } : {}),
    };

    const committedSignature = latestAutoSaveSignatureRef.current;

    if (!isTauriRuntime()) {
      if (existingUserTarget) {
        setActiveLibraryGameId(existingUserTarget.id);
        setLocalFallbackUserGames((prev) =>
          prev.map((g) => (g.id === existingUserTarget.id ? newEntry : g)),
        );
      } else {
        setActiveLibraryGameId(newEntry.id);
        setLocalFallbackUserGames((prev) => [newEntry, ...prev]);
      }
      if (committedSignature) {
        lastAutoSavedSnapshotRef.current = committedSignature;
      }
      setAutoSaveState('saved');
      if (!silent) {
        setStatusMessage(
          forceNew
            ? '已另存为新对局至棋谱库'
            : existingUserTarget
              ? '已更新棋谱库中的本局'
              : '已保存到棋谱库',
        );
      }
      return;
    }

    if (saveInFlightRef.current) {
      pendingAutoSaveRef.current = true;
      setAutoSaveState('saving');
      return;
    }
    saveInFlightRef.current = true;
    pendingAutoSaveRef.current = false;
    setAutoSaveState('saving');
    void (async () => {
      try {
        const upserted = await gamesUpsert(libraryItemToUpsertPayload(newEntry, resolvedStoreId));
        if (!upserted) {
          setAutoSaveState('idle');
          if (!silent) setStatusMessage('保存失败');
          return;
        }
        setActiveLibraryGameId(String(upserted.id));
        if (committedSignature) {
          lastAutoSavedSnapshotRef.current = committedSignature;
        }
        await refreshLibrary();
        if (!pendingAutoSaveRef.current) {
          setAutoSaveState('saved');
        }
        if (!silent) {
          setStatusMessage(
            forceNew
              ? '已另存为新对局至棋谱库'
              : resolvedStoreId || existingUserTarget
                ? '已更新棋谱库中的本局'
                : '已保存到棋谱库',
          );
        }
      } catch (e) {
        setAutoSaveState('idle');
        if (!silent) {
          setStatusMessage(String(e).replace(/^Error:\s*/, '') || '保存失败');
        }
      } finally {
        saveInFlightRef.current = false;
        if (pendingAutoSaveRef.current) {
          pendingAutoSaveRef.current = false;
          persistLatestRef.current(true);
        }
      }
    })();
  }, [
    canSaveCurrentGame,
    workspace,
    mainMoves,
    activeMovesList,
    sessionStartPieces,
    sessionStartTurn,
    pieces,
    turn,
    getMatchedOpeningName,
    metadata,
    activeLibraryGame,
    libraryGames,
    studyMoveTree,
    reviewRuntime,
    sessionStoreId,
    refreshLibrary,
    setActiveLibraryGameId,
    setStatusMessage,
  ]);
  persistLatestRef.current = persistCurrentGame;

  const handleSaveCurrentGame = useCallback(() => {
    persistCurrentGame(false);
  }, [persistCurrentGame]);

  const handleSaveAsNewLibraryGame = useCallback(() => {
    persistCurrentGame(false, { forceNew: true });
  }, [persistCurrentGame]);

  const autoSaveSignature = useMemo(() => {
    if (!isExistingUserSave || !activeLibraryGame || !canSaveCurrentGame) return null;
    const reviewStatus = reviewRuntime?.status ?? '';
    const reviewEnrichSig = (reviewRuntime?.annotations ?? [])
      .map((a) => `${a.ply}:${a.motifs?.length ?? 0}:${a.explanationZh?.length ?? 0}`)
      .join(',');
    const treeCompact =
      workspace === 'study' ? JSON.stringify(serializeMoveTreeToCompact(studyMoveTree)) : '';
    const linearSig =
      workspace === 'study'
        ? ''
        : activeMovesList.map((m) => `${m.from.row}${m.from.col}${m.to.row}${m.to.col}`).join(',');
    return JSON.stringify([
      activeLibraryGame.id,
      workspace,
      metadata.redPlayer,
      metadata.blackPlayer,
      metadata.event,
      metadata.result,
      metadata.opening,
      metadata.isFavorite,
      reviewStatus,
      reviewEnrichSig,
      treeCompact,
      linearSig,
    ]);
  }, [
    isExistingUserSave,
    activeLibraryGame,
    canSaveCurrentGame,
    workspace,
    metadata.redPlayer,
    metadata.blackPlayer,
    metadata.event,
    metadata.result,
    metadata.opening,
    metadata.isFavorite,
    reviewRuntime?.status,
    reviewRuntime?.annotations,
    studyMoveTree,
    activeMovesList,
  ]);
  latestAutoSaveSignatureRef.current = autoSaveSignature;

  useEffect(() => {
    if (!isExistingUserSave || !activeLibraryGame || !autoSaveSignature) {
      lastAutoSavedTargetIdRef.current = null;
      lastAutoSavedSnapshotRef.current = null;
      setAutoSaveState('idle');
      return;
    }
    if (lastAutoSavedTargetIdRef.current !== activeLibraryGame.id) {
      lastAutoSavedTargetIdRef.current = activeLibraryGame.id;
      lastAutoSavedSnapshotRef.current = autoSaveSignature;
      setAutoSaveState('saved');
      return;
    }
    if (lastAutoSavedSnapshotRef.current === autoSaveSignature) {
      return;
    }
    setAutoSaveState('saving');
    const timer = window.setTimeout(() => {
      persistLatestRef.current(true);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [isExistingUserSave, activeLibraryGame, autoSaveSignature]);

  useEffect(() => {
    window.addEventListener('pagehide', flushPendingAutoSave);
    return () => window.removeEventListener('pagehide', flushPendingAutoSave);
  }, [flushPendingAutoSave]);

  const handleToggleCurrentFavorite = useCallback(() => {
    if (!activeLibraryGameId) {
      setStatusMessage('请先保存到棋谱库或打开库中名局再收藏');
      return;
    }
    const cur = libraryGames.find((g) => g.id === activeLibraryGameId);
    const nextFav = !metadata.isFavorite;
    const shouldPromote = nextFav && cur?.category === 'recent';
    if (isBuiltinGameId(activeLibraryGameId)) {
      const overrides = readBuiltinLibraryOverrides();
      overrides[activeLibraryGameId] = {
        ...(overrides[activeLibraryGameId] || {}),
        isFavorite: nextFav,
      };
      writeBuiltinLibraryOverrides(overrides);
      setBuiltinRev((r) => r + 1);
      setMetadata((prev) => ({ ...prev, isFavorite: nextFav }));
      setStatusMessage(nextFav ? '已收藏' : '已取消收藏');
      return;
    }
    if (!isTauriRuntime()) {
      setLocalFallbackUserGames((prev) =>
        prev.map((g) =>
          g.id === activeLibraryGameId
            ? { ...g, isFavorite: nextFav, ...(shouldPromote ? { category: 'user' as const } : {}) }
            : g,
        ),
      );
      setMetadata((prev) => ({ ...prev, isFavorite: nextFav }));
      return;
    }
    if (sessionStoreId == null) {
      setStatusMessage('请先保存到棋谱库再收藏');
      return;
    }
    void (async () => {
      try {
        if (shouldPromote && cur) {
          const promoted: LibraryGameItem = {
            ...cur,
            category: 'user',
            isFavorite: true,
            updatedAt: new Date().toISOString(),
          };
          setSqliteGames((prev) => prev.map((g) => (g.id === activeLibraryGameId ? promoted : g)));
          await gamesUpsert(libraryItemToUpsertPayload(promoted, sessionStoreId));
          setMetadata((prev) => ({ ...prev, isFavorite: true }));
          await refreshLibrary();
          setStatusMessage('已收藏并转存至「自存对局」，永久保留并支持云同步');
        } else {
          await gamesSetPinned(sessionStoreId, nextFav);
          setMetadata((prev) => ({ ...prev, isFavorite: nextFav }));
          await refreshLibrary();
          setStatusMessage(nextFav ? '已收藏' : '已取消收藏');
        }
      } catch (e) {
        setStatusMessage(String(e).replace(/^Error:\s*/, '') || '收藏失败');
      }
    })();
  }, [activeLibraryGameId, libraryGames, metadata.isFavorite, sessionStoreId, refreshLibrary, setMetadata, setStatusMessage]);

  const handlePromoteRecentGame = useCallback(
    (id: string) => {
      const target = libraryGames.find((g) => g.id === id);
      if (!target || target.category !== 'recent') return;
      const targetMovesKey = (target.movesData ?? [])
        .map((m) => `${m.from.row}${m.from.col}${m.to.row}${m.to.col}`)
        .join(',');
      const targetBaseNorm = (target.baseFen || target.fen || '').trim();
      const duplicateUser = libraryGames.find(
        (g) =>
          g.id !== target.id &&
          g.category === 'user' &&
          !isBuiltinGameId(g.id) &&
          (g.baseFen || g.fen || '').trim() === targetBaseNorm &&
          (g.pliesCount ?? g.movesData?.length ?? 0) === (target.pliesCount ?? target.movesData?.length ?? 0) &&
          (g.movesData ?? [])
            .map((m) => `${m.from.row}${m.from.col}${m.to.row}${m.to.col}`)
            .join(',') === targetMovesKey,
      );
      if (duplicateUser) {
        if (isTauriRuntime() && /^\d+$/.test(id)) {
          setSqliteGames((prev) => prev.filter((g) => g.id !== id));
          void gamesDelete(Number(id))
            .then(() => refreshLibrary())
            .catch(() => undefined);
        } else {
          setLocalFallbackUserGames((prev) => prev.filter((g) => g.id !== id));
        }
        if (activeLibraryGameId === id) {
          setActiveLibraryGameId(duplicateUser.id);
        }
        setStatusMessage('棋谱库中已存在相同自存对局，已自动合并去重');
        return;
      }
      const promoted: LibraryGameItem = {
        ...target,
        category: 'user',
        updatedAt: new Date().toISOString(),
      };
      if (isTauriRuntime() && /^\d+$/.test(id)) {
        const numId = Number(id);
        setSqliteGames((prev) => prev.map((g) => (g.id === id ? promoted : g)));
        void gamesUpsert(libraryItemToUpsertPayload(promoted, numId))
          .then(() => {
            setStatusMessage('已转存至「自存对局」，永久保留并支持云同步');
            return refreshLibrary();
          })
          .catch((e) => {
            setStatusMessage(String(e).replace(/^Error:\s*/, '') || '转存失败');
          });
      } else {
        setLocalFallbackUserGames((prev) => prev.map((g) => (g.id === id ? promoted : g)));
        setStatusMessage('已转存至「自存对局」');
      }
    },
    [libraryGames, activeLibraryGameId, setActiveLibraryGameId, refreshLibrary, setStatusMessage],
  );

  const handleToggleLibraryFavorite = useCallback(
    (id: string) => {
      const cur = libraryGames.find((g) => g.id === id);
      const nextFav = !(cur?.isFavorite ?? false);
      const shouldPromote = nextFav && cur?.category === 'recent';
      if (isBuiltinGameId(id)) {
        const overrides = readBuiltinLibraryOverrides();
        overrides[id] = { ...(overrides[id] || {}), isFavorite: nextFav };
        writeBuiltinLibraryOverrides(overrides);
        setBuiltinRev((r) => r + 1);
      } else if (isTauriRuntime() && /^\d+$/.test(id)) {
        const n = Number(id);
        if (shouldPromote && cur) {
          const promoted: LibraryGameItem = {
            ...cur,
            category: 'user',
            isFavorite: true,
            updatedAt: new Date().toISOString(),
          };
          setSqliteGames((prev) => prev.map((g) => (g.id === id ? promoted : g)));
          void gamesUpsert(libraryItemToUpsertPayload(promoted, n))
            .then(() => {
              setStatusMessage('已收藏并转存至「自存对局」，永久保留并支持云同步');
              return refreshLibrary();
            })
            .catch(() => undefined);
        } else {
          setSqliteGames((prev) =>
            prev.map((g) => (g.id === id ? { ...g, isFavorite: nextFav } : g)),
          );
          void gamesSetPinned(n, nextFav)
            .then(() => refreshLibrary())
            .catch(() => undefined);
        }
      } else {
        setLocalFallbackUserGames((prev) =>
          prev.map((g) =>
            g.id === id
              ? { ...g, isFavorite: nextFav, ...(shouldPromote ? { category: 'user' as const } : {}) }
              : g,
          ),
        );
      }
      if (id === activeLibraryGameId) {
        setMetadata((prev) => ({ ...prev, isFavorite: nextFav }));
      }
    },
    [libraryGames, activeLibraryGameId, refreshLibrary, setMetadata, setStatusMessage],
  );

  const handleDeleteLibraryGame = useCallback(
    (id: string) => {
      if (isBuiltinGameId(id)) {
        const overrides = readBuiltinLibraryOverrides();
        overrides[id] = { ...(overrides[id] || {}), deleted: true };
        writeBuiltinLibraryOverrides(overrides);
        setBuiltinRev((r) => r + 1);
      } else if (isTauriRuntime() && /^\d+$/.test(id)) {
        const n = Number(id);
        setSqliteGames((prev) => prev.filter((g) => g.id !== id));
        void gamesDelete(n).catch(() => undefined);
      } else {
        setLocalFallbackUserGames((prev) => prev.filter((g) => g.id !== id));
      }
      if (id === activeLibraryGameId) {
        setActiveLibraryGameId(null);
        setMetadata((prev) => ({ ...prev, isFavorite: false }));
      }
    },
    [activeLibraryGameId, setActiveLibraryGameId, setMetadata],
  );

  const handleRootFileDragEnter = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsRootFileDragging(true);
  }, []);

  const handleRootFileDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }, []);

  const handleRootFileDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsRootFileDragging(false);
  }, []);

  const handleRootFileDrop = useCallback(
    async (e: React.DragEvent<HTMLDivElement>) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setIsRootFileDragging(false);
      const file = e.dataTransfer.files[0];
      const { parseImportedGameFile } = await import('../utils/fileImportExport');
      const outcome = await parseImportedGameFile(file);
      if (outcome.kind === 'session') {
        handleApplyParsedImportSession(outcome.session);
      } else if (outcome.kind === 'library-backup') {
        setPendingDroppedBackup({
          fileName: outcome.fileName,
          games: outcome.games,
          ...(outcome.folders !== undefined ? { folders: outcome.folders } : {}),
          ...(outcome.mistakeCards !== undefined ? { mistakeCards: outcome.mistakeCards } : {}),
        });
      } else {
        setImportBannerMessage(outcome.error);
      }
    },
    [handleApplyParsedImportSession, setImportBannerMessage],
  );

  return {
    libraryGames,
    libraryFolders,
    canSaveCurrentGame,
    isExistingUserSave,
    autoSaveState,
    isRootFileDragging,
    pendingDroppedBackup,
    setPendingDroppedBackup,
    refreshLibrary,
    handleApplyFen,
    handleApplyPgn,
    handleApplyParsedImportSession,
    handleExportLibraryBackup,
    handleRestoreLibraryBackup,
    handleBatchImportLibraryFiles,
    handleCreateLibraryFolder,
    handleRenameLibraryFolder,
    handleDeleteLibraryFolder,
    handleToggleGameFolder,
    handleUpdateGameTags,
    handleExportLibraryGame,
    handleLoadLibraryGame,
    handleLoadLibraryGameAtHit,
    handleSaveCurrentGame,
    handleSaveAsNewLibraryGame,
    flushPendingAutoSave,
    handleToggleCurrentFavorite,
    handlePromoteRecentGame,
    handleToggleLibraryFavorite,
    handleDeleteLibraryGame,
    handleRootFileDragEnter,
    handleRootFileDragOver,
    handleRootFileDragLeave,
    handleRootFileDrop,
  };
}
