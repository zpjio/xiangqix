import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_STUDY_METADATA } from '../constants/xiangqiConstants';
import { countMatchingLibraryGames, lookupOpeningBookMatch } from '../data/openingBook';
import {
  type BookProbeMoveDto,
  engineProbeBook,
  gamesOpeningStats,
  gamesSearchPosition,
  isTauriRuntime,
  libraryListMistakeCards,
  libraryReplaceMistakeCards,
} from '../engineBridge';
import { parseUciMove } from '../fenAdapter';
import type { GameReviewRuntime } from '../gameReview';
import type { StudySnapshot } from '../studySession';
import type {
  Camp,
  CloudBookStatus,
  ExternalOpeningBookDataset,
  GameMetadata,
  LibraryGameItem,
  MistakeCardItem,
  MistakeDrillState,
  MoveRecord,
  MultiPVArrow,
  OpeningBookCategory,
  OpeningBookNode,
  OpeningMoveStat,
  OpeningPresetLine,
  OpeningSourceMode,
  Piece,
  Position,
  PositionSearchHit,
  StudyRightTab,
  WorkspaceMode,
} from '../types/xiangqi';
import {
  isBuiltinGameId,
  positionHitDtoToLibraryItem,
} from '../utils/gameRecordMapper';
import {
  computeMistakeDedupKey,
  createMistakeCardFromMove,
  resolveMistakeCardBoardState,
} from '../utils/libraryRepository';
import { buildMoveTreeFromLinearMoves, serializeMoveTreeToCompact } from '../utils/moveTree';
import { searchLibraryByPosition } from '../utils/positionSearch';
import { readStoredMistakeCards, writeStoredMistakeCards } from '../utils/storage';
import {
  createInitialPieces,
  formatChineseMoveNotation,
  getPieceAt,
  getPositionKeyFromPieces,
  getSafeLegalMovesForPiece,
  piecesToFen,
  playInvalidWarningSound,
  replayCompactMoves,
} from '../utils/xiangqiRules';

export interface UseOpeningAndMistakesParams {
  workspace: WorkspaceMode;
  pieces: Piece[];
  turn: Camp;
  activeMovesList: MoveRecord[];
  mainMoves: MoveRecord[];
  sessionStartPieces: Piece[];
  sessionStartTurn: Camp;
  currentPly: number;
  metadata: GameMetadata;
  libraryGames: LibraryGameItem[];
  activeLibraryGameId: string | null;
  cloudBookEnabled: boolean;
  cloudBookEndpoint: string;
  reviewRuntime: GameReviewRuntime | null;
  soundEnabled: boolean;
  rightTab?: StudyRightTab;
  wideThreeCol?: boolean;
  positionSearchRequested?: boolean;
  commitStudySession: (snap: StudySnapshot, message: string) => void;
  setRightTab: React.Dispatch<React.SetStateAction<'moves' | 'review' | 'opening'>>;
  setHintArrow: React.Dispatch<React.SetStateAction<MultiPVArrow | null>>;
  setHoveredArrow: React.Dispatch<React.SetStateAction<MultiPVArrow | null>>;
  setIsReplaying: React.Dispatch<React.SetStateAction<boolean>>;
  setFlipped: React.Dispatch<React.SetStateAction<boolean>>;
  setSelectedPieceId: React.Dispatch<React.SetStateAction<string | null>>;
  setLegalTargets: React.Dispatch<React.SetStateAction<Position[]>>;
  setImportBannerMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setSidebarCollapsed?: React.Dispatch<React.SetStateAction<boolean>>;
  setStatusMessage?: React.Dispatch<React.SetStateAction<string>>;
  capturePreDrillBackup?: () => { snap: StudySnapshot; rightTab: 'moves' | 'review' | 'opening' | 'coach' } | null;
  restorePreDrillBackup?: (backup: { snap: StudySnapshot; rightTab: 'moves' | 'review' | 'opening' | 'coach' }) => void;
}

export function useOpeningAndMistakesController({
  workspace,
  pieces,
  turn,
  activeMovesList,
  mainMoves,
  sessionStartPieces,
  sessionStartTurn,
  currentPly,
  metadata,
  libraryGames,
  activeLibraryGameId,
  cloudBookEnabled,
  cloudBookEndpoint,
  reviewRuntime,
  soundEnabled,
  rightTab,
  wideThreeCol = false,
  positionSearchRequested = false,
  commitStudySession,
  setRightTab,
  setHintArrow,
  setHoveredArrow,
  setIsReplaying,
  setFlipped,
  setSelectedPieceId,
  setLegalTargets,
  setImportBannerMessage,
  setSidebarCollapsed,
  setStatusMessage,
  capturePreDrillBackup,
  restorePreDrillBackup,
}: UseOpeningAndMistakesParams) {
  const [openingSourceMode, setOpeningSourceMode] = useState<OpeningSourceMode>('builtin');
  const [privateTreeFolderId, setPrivateTreeFolderId] = useState<string>('all');
  const [externalBooks, setExternalBooks] = useState<ExternalOpeningBookDataset[]>([]);
  const [cloudBookStatus, setCloudBookStatus] = useState<CloudBookStatus>('disabled');
  const [cloudBookMoves, setCloudBookMoves] = useState<OpeningMoveStat[]>([]);
  const [cloudBookMessage, setCloudBookMessage] = useState<string | null>(null);
  const [cloudRefreshTick, setCloudRefreshTick] = useState<number>(0);

  const [mistakeCards, setMistakeCards] = useState<MistakeCardItem[]>(() =>
    readStoredMistakeCards(),
  );
  const [mistakeDrillState, setMistakeDrillState] = useState<MistakeDrillState | null>(null);
  const [lectureSpoilerMask, setLectureSpoilerMask] = useState<boolean>(false);
  const mistakeSqliteReadyRef = useRef(false);
  const skipNextMistakeDbSyncRef = useRef(false);
  const preDrillBackupRef = useRef<{
    snap: StudySnapshot;
    rightTab: 'moves' | 'review' | 'opening' | 'coach';
  } | null>(null);

  const refreshMistakeCards = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const rows = await libraryListMistakeCards();
      const parsed: MistakeCardItem[] = [];
      for (const row of rows) {
        try {
          const item = JSON.parse(row.payloadJson) as MistakeCardItem;
          if (item && typeof item.id === 'string') parsed.push(item);
        } catch {
          /* skip malformed row */
        }
      }
      const migrated =
        typeof window !== 'undefined' &&
        window.localStorage.getItem('xiangqix_sqlite_v4_migrated') === '1';
      if (parsed.length > 0 || migrated) {
        skipNextMistakeDbSyncRef.current = true;
        setMistakeCards(parsed);
      }
      mistakeSqliteReadyRef.current = true;
    } catch {
      mistakeSqliteReadyRef.current = true;
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      writeStoredMistakeCards(mistakeCards);
      if (isTauriRuntime() && mistakeSqliteReadyRef.current) {
        if (skipNextMistakeDbSyncRef.current) {
          skipNextMistakeDbSyncRef.current = false;
          return;
        }
        void libraryReplaceMistakeCards(
          mistakeCards.map((c) => ({ id: c.id, payloadJson: JSON.stringify(c) })),
        );
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [mistakeCards]);

  const isOpeningContext = workspace === 'study';
  const matchedOpeningResult = useMemo(
    () => (isOpeningContext ? lookupOpeningBookMatch(pieces, turn) : null),
    [isOpeningContext, pieces, turn],
  );
  const matchedOpeningNode = matchedOpeningResult?.node ?? null;
  const isMirroredOpeningMatch = matchedOpeningResult?.isMirrored ?? false;

  const openingMatchTimeline = useMemo(() => {
    if (!isOpeningContext) return [];
    const baseSnap = sessionStartPieces;
    const baseTurnVal: Camp = sessionStartTurn;
    const maxPly = activeMovesList.length;
    const timeline: ({
      ply: number;
      openingName: string;
      category: OpeningBookCategory;
      matchKeyword: string;
    } | null)[] = new Array(maxPly + 1).fill(null);

    let latestMatch: {
      ply: number;
      openingName: string;
      category: OpeningBookCategory;
      matchKeyword: string;
    } | null = null;

    const rootNode = lookupOpeningBookMatch(baseSnap, baseTurnVal)?.node ?? null;
    if (rootNode) {
      latestMatch = {
        ply: 0,
        openingName: rootNode.openingName,
        category: rootNode.category,
        matchKeyword: rootNode.matchKeyword,
      };
    }
    timeline[0] = latestMatch;

    for (let ply = 1; ply <= maxPly; ply++) {
      timeline[ply] = latestMatch;
      const move = activeMovesList[ply - 1];
      if (!move?.piecesSnapshot) continue;
      const snapTurn: Camp = move.piece.camp === 'red' ? 'black' : 'red';
      const node = lookupOpeningBookMatch(move.piecesSnapshot, snapTurn)?.node ?? null;
      if (node) {
        latestMatch = {
          ply,
          openingName: node.openingName,
          category: node.category,
          matchKeyword: node.matchKeyword,
        };
      }
    }
    return timeline;
  }, [isOpeningContext, sessionStartPieces, sessionStartTurn, activeMovesList]);

  const lastMatchedOpeningInfo = useMemo(() => {
    if (!isOpeningContext || matchedOpeningNode || currentPly <= 0) return null;
    const clampedPly = Math.min(currentPly, openingMatchTimeline.length - 1);
    return clampedPly >= 0 ? openingMatchTimeline[clampedPly] : null;
  }, [isOpeningContext, matchedOpeningNode, currentPly, openingMatchTimeline]);

  const tauriMode = isTauriRuntime();
  const [engineBookProbe, setEngineBookProbe] = useState<{
    fen: string;
    rows: BookProbeMoveDto[];
  } | null>(null);
  const currentFen = useMemo(() => piecesToFen(pieces, turn), [pieces, turn]);

  useEffect(() => {
    if (
      !tauriMode ||
      !isOpeningContext ||
      openingSourceMode !== 'builtin' ||
      matchedOpeningNode
    ) {
      setEngineBookProbe(null);
      return;
    }
    let cancelled = false;
    setEngineBookProbe(null);
    const fen = currentFen;
    void (async () => {
      const rows = await engineProbeBook(fen);
      if (!cancelled) {
        setEngineBookProbe({ fen, rows });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tauriMode, isOpeningContext, openingSourceMode, matchedOpeningNode, currentFen]);

  const engineBookFallbackNode = useMemo<OpeningBookNode | null>(() => {
    if (
      !isOpeningContext ||
      openingSourceMode !== 'builtin' ||
      matchedOpeningNode ||
      !engineBookProbe ||
      engineBookProbe.fen !== currentFen ||
      engineBookProbe.rows.length === 0
    ) {
      return null;
    }
    const rows = engineBookProbe.rows;
    const nextMoves: OpeningMoveStat[] = [];
    for (let idx = 0; idx < rows.length; idx++) {
      const row = rows[idx];
      const parsed = parseUciMove(row.uci);
      if (!parsed) continue;
      const movingPiece = getPieceAt(pieces, parsed.from.row, parsed.from.col);
      if (!movingPiece || movingPiece.camp !== turn) continue;
      const legal = getSafeLegalMovesForPiece(movingPiece, pieces);
      if (!legal.some((m) => m.row === parsed.to.row && m.col === parsed.to.col)) {
        continue;
      }
      const winPct =
        typeof row.winPermille === 'number'
          ? Math.max(0, Math.min(100, Math.round(row.winPermille / 10)))
          : 50;
      nextMoves.push({
        from: parsed.from,
        to: parsed.to,
        notation: formatChineseMoveNotation(movingPiece, parsed.from, parsed.to, pieces),
        frequencyPct: row.frequencyPct,
        redWinPct: turn === 'red' ? winPct : 100 - winPct,
        drawPct: 0,
        blackWinPct: turn === 'black' ? winPct : 100 - winPct,
        targetOpeningName: `官方开局库 · 占比 ${row.frequencyPct}%`,
        badge: nextMoves.length === 0 ? '主流' : '稳健',
        hasRealWinrate: typeof row.winPermille === 'number',
      });
    }
    if (nextMoves.length === 0) return null;
    return {
      positionKey: getPositionKeyFromPieces(pieces, turn),
      openingName: lastMatchedOpeningInfo?.openingName ?? '官方内置开局库',
      category: lastMatchedOpeningInfo?.category ?? '初始布局',
      matchKeyword: lastMatchedOpeningInfo?.matchKeyword ?? '',
      plyDepth: currentPly,
      totalGames: rows.reduce((acc, row) => acc + row.weight, 0),
      comment: '象棋X 官方内置开局库深层后续变化。',
      nextMoves,
    };
  }, [
    isOpeningContext,
    openingSourceMode,
    matchedOpeningNode,
    engineBookProbe,
    currentFen,
    pieces,
    turn,
    lastMatchedOpeningInfo,
    currentPly,
  ]);

  const effectiveMatchedOpeningNode = matchedOpeningNode ?? engineBookFallbackNode;
  const identifiedOpeningName =
    matchedOpeningNode?.openingName ?? lastMatchedOpeningInfo?.openingName ?? null;

  const activeMatchKeyword =
    matchedOpeningNode?.matchKeyword ?? lastMatchedOpeningInfo?.matchKeyword ?? '';
  const matchedLibraryCount = useMemo(
    () => countMatchingLibraryGames(libraryGames, activeMatchKeyword),
    [libraryGames, activeMatchKeyword],
  );
  const builtinLibraryGames = useMemo(
    () => (tauriMode ? libraryGames.filter((g) => isBuiltinGameId(g.id)) : libraryGames),
    [tauriMode, libraryGames],
  );
  const libraryGameById = useMemo(
    () => new Map(libraryGames.map((g) => [g.id, g])),
    [libraryGames],
  );
  const libraryGameByIdRef = useRef(libraryGameById);
  libraryGameByIdRef.current = libraryGameById;
  const shouldSearchPositions =
    Boolean(positionSearchRequested) ||
    (workspace === 'study' && (rightTab === 'opening' || Boolean(wideThreeCol)));
  const builtinPositionHits = useMemo(
    () => (shouldSearchPositions ? searchLibraryByPosition(pieces, turn, builtinLibraryGames) : []),
    [shouldSearchPositions, pieces, turn, builtinLibraryGames],
  );
  const [dbPositionHits, setDbPositionHits] = useState<PositionSearchHit[]>([]);

  useEffect(() => {
    if (!tauriMode || !shouldSearchPositions) {
      setDbPositionHits([]);
      return;
    }
    let cancelled = false;
    const currentFen = piecesToFen(pieces, turn);
    const timer = window.setTimeout(() => {
      void (async () => {
        const rows = await gamesSearchPosition(currentFen, { limit: 500 });
        if (cancelled || !rows) return;
        const byId = libraryGameByIdRef.current;
        const mapped: PositionSearchHit[] = [];
        for (const row of rows) {
          const game = byId.get(String(row.gameId)) ?? positionHitDtoToLibraryItem(row);
          const nextNotation = row.nextMoveNotation ?? undefined;
          const snippet =
            row.comment && row.comment.trim()
              ? row.comment.trim()
              : nextNotation
                ? row.matchedPly === 0
                  ? `起手变着：${nextNotation}`
                  : `第 ${row.matchedPly} 手后接走：${nextNotation}`
                : row.matchedPly > 0
                  ? `匹配至第 ${row.matchedPly} 手末盘`
                  : game.description || game.opening;
          mapped.push({
            gameId: game.id,
            game,
            matchedPly: row.matchedPly,
            matchedNodeId: row.matchedNodeId,
            isMirrored: row.isMirrored,
            nextMoveNotation: nextNotation,
            contextSnippet: snippet,
          });
        }
        setDbPositionHits(mapped);
      })();
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tauriMode, shouldSearchPositions, pieces, turn]);

  const positionSearchHits = useMemo(() => {
    if (!shouldSearchPositions) return [];
    if (!tauriMode) return builtinPositionHits;
    const merged: PositionSearchHit[] = [];
    const seen = new Set<string>();
    for (const h of dbPositionHits) {
      if (seen.has(h.gameId)) continue;
      seen.add(h.gameId);
      merged.push(h);
    }
    for (const h of builtinPositionHits) {
      if (seen.has(h.gameId)) continue;
      seen.add(h.gameId);
      merged.push(h);
    }
    merged.sort((a, b) => {
      if (a.isMirrored !== b.isMirrored) return a.isMirrored ? 1 : -1;
      const aHasNext = a.nextMoveNotation ? 0 : 1;
      const bHasNext = b.nextMoveNotation ? 0 : 1;
      if (aHasNext !== bHasNext) return aHasNext - bHasNext;
      return a.matchedPly - b.matchedPly;
    });
    return merged;
  }, [shouldSearchPositions, tauriMode, builtinPositionHits, dbPositionHits]);

  const [openingSourcesMod, setOpeningSourcesMod] = useState<
    typeof import('../utils/openingSources') | null
  >(null);

  useEffect(() => {
    if (!isOpeningContext || openingSourceMode === 'builtin' || openingSourcesMod) return;
    let cancelled = false;
    void import('../utils/openingSources').then((mod) => {
      if (!cancelled) setOpeningSourcesMod(mod);
    });
    return () => {
      cancelled = true;
    };
  }, [isOpeningContext, openingSourceMode, openingSourcesMod]);

  const personalOpeningTree = useMemo(() => {
    if (!isOpeningContext || openingSourceMode !== 'personal' || !openingSourcesMod) {
      return { nodeCount: 0, sourceGamesCount: 0, nodesByKey: new Map() };
    }
    return openingSourcesMod.buildPrivateOpeningTree(libraryGames, privateTreeFolderId);
  }, [isOpeningContext, openingSourceMode, openingSourcesMod, libraryGames, privateTreeFolderId]);

  const personalTreeStats = useMemo(
    () => ({
      nodeCount: personalOpeningTree.nodeCount,
      sourceGamesCount: personalOpeningTree.sourceGamesCount,
    }),
    [personalOpeningTree.nodeCount, personalOpeningTree.sourceGamesCount],
  );

  const [personalSqlStats, setPersonalSqlStats] = useState<
    import('../engineBridge').OpeningMoveStatDto[] | null
  >(null);

  useEffect(() => {
    if (!tauriMode || !isOpeningContext || openingSourceMode !== 'personal') {
      setPersonalSqlStats(null);
      return;
    }
    let cancelled = false;
    const fen = piecesToFen(pieces, turn);
    void (async () => {
      const rows = await gamesOpeningStats(fen, privateTreeFolderId);
      if (!cancelled) setPersonalSqlStats(rows);
    })();
    return () => {
      cancelled = true;
    };
  }, [tauriMode, isOpeningContext, openingSourceMode, pieces, turn, privateTreeFolderId]);

  const personalOpeningResult = useMemo(() => {
    if (!isOpeningContext || openingSourceMode !== 'personal' || !openingSourcesMod) return null;
    if (personalSqlStats && personalSqlStats.length > 0) {
      return openingSourcesMod.lookupPersonalOpeningFromStats(personalSqlStats, pieces, turn);
    }
    return openingSourcesMod.lookupPersonalOpeningBook(personalOpeningTree, pieces, turn);
  }, [
    isOpeningContext,
    openingSourceMode,
    openingSourcesMod,
    personalSqlStats,
    personalOpeningTree,
    pieces,
    turn,
  ]);
  const externalOpeningResult = useMemo(
    () =>
      isOpeningContext && openingSourceMode === 'external' && openingSourcesMod
        ? openingSourcesMod.lookupExternalOpeningBook(externalBooks, pieces, turn)
        : { moves: [], isMirrored: false, matchedBookNames: [] },
    [isOpeningContext, openingSourceMode, openingSourcesMod, externalBooks, pieces, turn],
  );

  const handleMountExternalBookFiles = useCallback(
    async (files: File[]) => {
      const mod = openingSourcesMod ?? (await import('../utils/openingSources'));
      if (!openingSourcesMod) setOpeningSourcesMod(mod);
      const addedDatasets: ExternalOpeningBookDataset[] = [];
      const errors: string[] = [];
      for (const file of files) {
        const res = await mod.parseExternalOpeningBookFile(file);
        if (res.dataset) addedDatasets.push(res.dataset);
        else if (res.error) errors.push(res.error);
      }
      if (addedDatasets.length > 0) {
        setExternalBooks((prev) => [...prev, ...addedDatasets]);
      }
      return { added: addedDatasets.length, errors };
    },
    [openingSourcesMod],
  );

  const handleRemoveExternalBook = useCallback((bookId: string) => {
    setExternalBooks((prev) => prev.filter((b) => b.id !== bookId));
  }, []);

  useEffect(() => {
    if (!cloudBookEnabled) {
      setCloudBookStatus('disabled');
      setCloudBookMoves([]);
      setCloudBookMessage(null);
      return;
    }
    if (!isOpeningContext || openingSourceMode !== 'cloud') return;
    if (lectureSpoilerMask || mistakeDrillState?.active) return;

    const controller = new AbortController();
    const fen = piecesToFen(pieces, turn);
    setCloudBookStatus('loading');
    setCloudBookMessage('正在向云库请求当前局面的推荐着法…');

    void (openingSourcesMod
      ? Promise.resolve(openingSourcesMod)
      : import('../utils/openingSources')
    )
      .then((mod) =>
        mod.queryCloudOpeningBook({
          enabled: true,
          fen,
          pieces,
          turn,
          endpoint: cloudBookEndpoint,
          signal: controller.signal,
        }),
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        setCloudBookStatus(res.status);
        setCloudBookMoves(res.moves);
        setCloudBookMessage(res.message);
      });

    return () => controller.abort();
  }, [
    cloudBookEnabled,
    cloudBookEndpoint,
    isOpeningContext,
    openingSourceMode,
    pieces,
    turn,
    cloudRefreshTick,
    lectureSpoilerMask,
    mistakeDrillState?.active,
  ]);

  const handleApplyOpeningPreset = useCallback(
    (preset: OpeningPresetLine) => {
      const base = createInitialPieces('even');
      const replayed = replayCompactMoves(
        base,
        preset.moves.map((m) => ({ from: m.from, to: m.to })),
        'red',
      );
      const nextTree = buildMoveTreeFromLinearMoves(replayed.moves, undefined, replayed.moves.length);
      setMistakeDrillState(null);
      setLectureSpoilerMask(false);
      commitStudySession(
        {
          pieces: replayed.finalPieces,
          basePieces: base,
          baseTurn: 'red',
          turn: replayed.finalTurn,
          mainMoves: replayed.moves,
          variationMoves: null,
          branchOriginPly: null,
          ply: replayed.moves.length,
          metadata: {
            ...DEFAULT_STUDY_METADATA,
            redPlayer: '红方（定式研习）',
            blackPlayer: '黑方（定式应对）',
            event: `开局定式 · ${preset.category}`,
            opening: preset.title,
            result: '进行中',
            isFavorite: false,
          },
          activeLibraryGameId: null,
          flipped: false,
          moveTree: serializeMoveTreeToCompact(nextTree),
        },
        `已载入定式「${preset.title}」`,
      );
      setRightTab('opening');
    },
    [commitStudySession, setRightTab],
  );

  const getMoveBeforeState = useCallback(
    (mistakeMove: MoveRecord) => {
      const originPly = Math.max(0, mistakeMove.ply - 1);
      const prevRec = originPly > 0 ? mainMoves[originPly - 1] : null;
      const baseSnap = prevRec ? prevRec.piecesSnapshot : sessionStartPieces;
      const turnBefore: Camp =
        mistakeMove.piece.camp || (originPly % 2 === 0 ? sessionStartTurn : 'black');
      const fenBeforeMove = piecesToFen(baseSnap, turnBefore);
      const plyEvalBeforeRed = reviewRuntime?.evals?.[originPly]?.redCp;
      const prevEvalScore =
        typeof prevRec?.evalScore === 'number'
          ? prevRec.evalScore
          : typeof plyEvalBeforeRed === 'number'
            ? Number((plyEvalBeforeRed / 100).toFixed(2))
            : 0;
      return { fenBeforeMove, prevEvalScore };
    },
    [mainMoves, sessionStartPieces, sessionStartTurn, reviewRuntime],
  );

  const savedMistakeIdByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of mistakeCards) {
      map.set(
        computeMistakeDedupKey(
          c.fen,
          c.wrongMove.from,
          c.wrongMove.to,
          c.bestMove.from,
          c.bestMove.to,
        ),
        c.id,
      );
    }
    return map;
  }, [mistakeCards]);

  const savedMistakeKeySet = useMemo(
    () => new Set(savedMistakeIdByKey.keys()),
    [savedMistakeIdByKey],
  );

  const getSavedMistakeCardId = useCallback(
    (mistakeMove: MoveRecord): string | null => {
      if (!mistakeMove.bestFrom || !mistakeMove.bestTo) return null;
      const { fenBeforeMove } = getMoveBeforeState(mistakeMove);
      return (
        savedMistakeIdByKey.get(
          computeMistakeDedupKey(
            fenBeforeMove,
            mistakeMove.from,
            mistakeMove.to,
            mistakeMove.bestFrom,
            mistakeMove.bestTo,
          ),
        ) ?? null
      );
    },
    [getMoveBeforeState, savedMistakeIdByKey],
  );

  const isMistakeMoveSaved = useCallback(
    (mistakeMove: MoveRecord): boolean => getSavedMistakeCardId(mistakeMove) !== null,
    [getSavedMistakeCardId],
  );

  const handleAddMistakeCardFromReview = useCallback(
    (mistakeMove: MoveRecord) => {
      if (!mistakeMove.bestFrom || !mistakeMove.bestTo || !mistakeMove.bestAlternative) return;
      const { fenBeforeMove, prevEvalScore } = getMoveBeforeState(mistakeMove);
      const dedupKey = computeMistakeDedupKey(
        fenBeforeMove,
        mistakeMove.from,
        mistakeMove.to,
        mistakeMove.bestFrom,
        mistakeMove.bestTo,
      );
      if (savedMistakeKeySet.has(dedupKey)) return;

      const card = createMistakeCardFromMove({
        move: mistakeMove,
        prevEvalScore,
        fenBeforeMove,
        sourceGameId: activeLibraryGameId,
        sourceLabel: `${metadata.redPlayer} vs ${metadata.blackPlayer} · 第${mistakeMove.ply}手`,
        openingTag:
          matchedOpeningNode?.openingName ||
          lastMatchedOpeningInfo?.openingName ||
          metadata.opening ||
          '中局战术',
      });
      if (!card) return;
      setMistakeCards((prev) => [card, ...prev]);
      setImportBannerMessage(`已将第 ${mistakeMove.ply} 手「${mistakeMove.notation}」收入错题局面库`);
    },
    [
      getMoveBeforeState,
      savedMistakeKeySet,
      activeLibraryGameId,
      metadata.redPlayer,
      metadata.blackPlayer,
      metadata.opening,
      matchedOpeningNode,
      lastMatchedOpeningInfo,
      setImportBannerMessage,
    ],
  );

  const handleAddAllMistakesFromReview = useCallback(
    (mistakes: MoveRecord[]) => {
      const localKeys = new Set(savedMistakeKeySet);
      const newCards: MistakeCardItem[] = [];
      const openingTag =
        matchedOpeningNode?.openingName ||
        lastMatchedOpeningInfo?.openingName ||
        metadata.opening ||
        '中局战术';

      for (const m of mistakes) {
        if (!m.bestFrom || !m.bestTo || !m.bestAlternative) continue;
        const { fenBeforeMove, prevEvalScore } = getMoveBeforeState(m);
        const key = computeMistakeDedupKey(
          fenBeforeMove,
          m.from,
          m.to,
          m.bestFrom,
          m.bestTo,
        );
        if (localKeys.has(key)) continue;
        const card = createMistakeCardFromMove({
          move: m,
          prevEvalScore,
          fenBeforeMove,
          sourceGameId: activeLibraryGameId,
          sourceLabel: `${metadata.redPlayer} vs ${metadata.blackPlayer} · 第${m.ply}手`,
          openingTag,
        });
        if (card) {
          localKeys.add(key);
          newCards.push(card);
        }
      }

      if (newCards.length > 0) {
        setMistakeCards((prev) => [...newCards, ...prev]);
        setImportBannerMessage(`已批量收入 ${newCards.length} 道错题至错题局面库`);
      }
    },
    [
      savedMistakeKeySet,
      matchedOpeningNode,
      lastMatchedOpeningInfo,
      metadata.opening,
      metadata.redPlayer,
      metadata.blackPlayer,
      getMoveBeforeState,
      activeLibraryGameId,
      setImportBannerMessage,
    ],
  );

  const handleDeleteMistakeCard = useCallback((cardId: string) => {
    setMistakeCards((prev) => prev.filter((c) => c.id !== cardId));
    setMistakeDrillState((prev) => {
      if (!prev) return prev;
      const nextQueue = prev.queueIds.filter((id) => id !== cardId);
      if (nextQueue.length === 0) return null;
      return {
        ...prev,
        queueIds: nextQueue,
        currentIndex: Math.min(prev.currentIndex, nextQueue.length - 1),
      };
    });
  }, []);

  const loadMistakeCardToStudy = useCallback(
    (card: MistakeCardItem): boolean => {
      const resolved = resolveMistakeCardBoardState(card);
      if (!resolved) {
        setStatusMessage?.('该错题局面 FEN 无效，无法载入盲测');
        return false;
      }
      const freshTree = buildMoveTreeFromLinearMoves([], undefined, 0);
      commitStudySession(
        {
          pieces: resolved.pieces,
          basePieces: resolved.pieces,
          baseTurn: resolved.turn,
          turn: resolved.turn,
          mainMoves: [],
          variationMoves: null,
          branchOriginPly: null,
          ply: 0,
          metadata: {
            ...DEFAULT_STUDY_METADATA,
            redPlayer: resolved.turn === 'red' ? '红方执子答题' : '红方',
            blackPlayer: resolved.turn === 'black' ? '黑方执子答题' : '黑方',
            event: '错题盲测抽考',
            opening: card.openingTag,
            result: '进行中',
            isFavorite: false,
          },
          activeLibraryGameId: null,
          flipped: resolved.turn === 'black',
          moveTree: serializeMoveTreeToCompact(freshTree),
        },
        `错题抽考：${card.openingTag}`,
      );
      return true;
    },
    [commitStudySession, setStatusMessage],
  );

  const handleStartMistakeDrill = useCallback(
    (cardIds?: string[]) => {
      const queue =
        cardIds && cardIds.length > 0
          ? cardIds.filter((id) => mistakeCards.some((c) => c.id === id))
          : mistakeCards.filter((c) => !c.mastered).map((c) => c.id);
      const effectiveQueue = queue.length > 0 ? queue : mistakeCards.map((c) => c.id);
      if (effectiveQueue.length === 0) return;
      const firstCard = mistakeCards.find((c) => c.id === effectiveQueue[0]);
      if (!firstCard) return;

      if (!mistakeDrillState?.active && !preDrillBackupRef.current && capturePreDrillBackup) {
        preDrillBackupRef.current = capturePreDrillBackup();
      }
      if (!loadMistakeCardToStudy(firstCard)) {
        preDrillBackupRef.current = null;
        return;
      }
      setSidebarCollapsed?.(false);
      setMistakeDrillState({
        active: true,
        queueIds: effectiveQueue,
        currentIndex: 0,
        hintRevealed: false,
        lastAttemptStatus: 'idle',
        lastAttemptFeedback: null,
        solvedInSession: 0,
      });
    },
    [mistakeCards, mistakeDrillState?.active, capturePreDrillBackup, loadMistakeCardToStudy, setSidebarCollapsed],
  );

  const handleAdvanceMistakeDrill = useCallback(() => {
    if (!mistakeDrillState) return;
    const nextIdx = mistakeDrillState.currentIndex + 1;
    if (nextIdx >= mistakeDrillState.queueIds.length) {
      const solved = mistakeDrillState.solvedInSession;
      const total = mistakeDrillState.queueIds.length;
      setMistakeDrillState(null);
      setHintArrow(null);
      const backup = preDrillBackupRef.current;
      preDrillBackupRef.current = null;
      if (backup && restorePreDrillBackup) {
        restorePreDrillBackup(backup);
      } else {
        setFlipped(false);
      }
      setImportBannerMessage(`本轮错题盲测抽考完成！共攻克 ${solved}/${total} 题`);
      return;
    }
    const nextCard = mistakeCards.find((c) => c.id === mistakeDrillState.queueIds[nextIdx]);
    if (!nextCard) {
      setMistakeDrillState(null);
      return;
    }
    if (!loadMistakeCardToStudy(nextCard)) {
      setMistakeDrillState(null);
      setHintArrow(null);
      setFlipped(false);
      return;
    }
    setMistakeDrillState((prev) =>
      prev
        ? {
            ...prev,
            currentIndex: nextIdx,
            hintRevealed: false,
            lastAttemptStatus: 'idle',
            lastAttemptFeedback: null,
          }
        : null,
    );
  }, [mistakeDrillState, mistakeCards, loadMistakeCardToStudy, restorePreDrillBackup, setHintArrow, setFlipped, setImportBannerMessage]);

  const handleRevealMistakeDrillHint = useCallback(() => {
    if (!mistakeDrillState) return;
    const activeCard = mistakeCards.find(
      (c) => c.id === mistakeDrillState.queueIds[mistakeDrillState.currentIndex],
    );
    if (!activeCard) return;
    setHintArrow({
      rank: 1,
      from: activeCard.bestMove.from,
      to: activeCard.bestMove.to,
      scoreText: '正着提示',
      notation: activeCard.bestMove.notation,
    });
    setMistakeDrillState((prev) =>
      prev
        ? {
            ...prev,
            hintRevealed: true,
            lastAttemptFeedback: `正着提示：尝试「${activeCard.bestMove.notation}」`,
          }
        : null,
    );
  }, [mistakeDrillState, mistakeCards, setHintArrow]);

  const handleExitMistakeDrill = useCallback(() => {
    setMistakeDrillState(null);
    setHintArrow(null);
    const backup = preDrillBackupRef.current;
    preDrillBackupRef.current = null;
    if (backup && restorePreDrillBackup) {
      restorePreDrillBackup(backup);
    } else {
      setFlipped(false);
    }
  }, [restorePreDrillBackup, setHintArrow, setFlipped]);

  const handleToggleLectureSpoilerMask = useCallback(() => {
    setIsReplaying(false);
    setHintArrow(null);
    setHoveredArrow(null);
    setLectureSpoilerMask((prev) => !prev);
  }, [setIsReplaying, setHintArrow, setHoveredArrow]);

  const checkDrillMoveOnBoard = useCallback(
    (
      from: Position,
      to: Position,
      notation: string,
    ): { rejected: boolean; feedback?: string } => {
      if (
        workspace !== 'study' ||
        !mistakeDrillState?.active ||
        currentPly !== 0 ||
        mistakeDrillState.lastAttemptStatus === 'correct'
      ) {
        return { rejected: false };
      }
      const activeCardId = mistakeDrillState.queueIds[mistakeDrillState.currentIndex];
      const activeCard = mistakeCards.find((c) => c.id === activeCardId);
      if (!activeCard) return { rejected: false };

      const bestPiece = getPieceAt(
        pieces,
        activeCard.bestMove.from.row,
        activeCard.bestMove.from.col,
      );
      const bestMoveReachable = Boolean(
        bestPiece &&
          bestPiece.camp === turn &&
          getSafeLegalMovesForPiece(bestPiece, pieces).some(
            (sq) => sq.row === activeCard.bestMove.to.row && sq.col === activeCard.bestMove.to.col,
          ),
      );
      if (!bestMoveReachable) {
        const fb = '该错题参考正着与当前盘面不一致，已放行自由走子';
        setMistakeDrillState((prev) => (prev ? { ...prev, lastAttemptFeedback: fb } : null));
        return { rejected: false, feedback: fb };
      }

      const isDrillMatch =
        from.row === activeCard.bestMove.from.row &&
        from.col === activeCard.bestMove.from.col &&
        to.row === activeCard.bestMove.to.row &&
        to.col === activeCard.bestMove.to.col;
      const nowIso = new Date().toISOString();
      if (!isDrillMatch) {
        const feedback = `试走「${notation}」并非最佳正着，请再思考或查看提示`;
        playInvalidWarningSound(soundEnabled);
        setSelectedPieceId(null);
        setLegalTargets([]);
        setMistakeCards((prev) =>
          prev.map((c) =>
            c.id === activeCard.id
              ? { ...c, reviewCount: c.reviewCount + 1, lastReviewedAt: nowIso, updatedAt: nowIso }
              : c,
          ),
        );
        setMistakeDrillState((prev) =>
          prev
            ? {
                ...prev,
                lastAttemptStatus: 'wrong',
                lastAttemptFeedback: feedback,
              }
            : null,
        );
        return { rejected: true, feedback };
      }

      const feedback = `正解！走出「${notation}」已掌握此题`;
      setMistakeCards((prev) =>
        prev.map((c) =>
          c.id === activeCard.id
            ? {
                ...c,
                reviewCount: c.reviewCount + 1,
                mastered: true,
                lastReviewedAt: nowIso,
                updatedAt: nowIso,
              }
            : c,
        ),
      );
      setMistakeDrillState((prev) =>
        prev
          ? {
              ...prev,
              lastAttemptStatus: 'correct',
              lastAttemptFeedback: feedback,
              solvedInSession:
                prev.lastAttemptStatus === 'correct'
                  ? prev.solvedInSession
                  : prev.solvedInSession + 1,
            }
          : null,
      );
      return { rejected: false, feedback };
    },
    [
      workspace,
      mistakeDrillState,
      currentPly,
      mistakeCards,
      pieces,
      turn,
      soundEnabled,
      setSelectedPieceId,
      setLegalTargets,
    ],
  );

  const activeDrillCard = useMemo(() => {
    if (!mistakeDrillState?.active) return null;
    const targetId = mistakeDrillState.queueIds[mistakeDrillState.currentIndex];
    return mistakeCards.find((c) => c.id === targetId) || null;
  }, [mistakeDrillState, mistakeCards]);

  const unmasteredMistakesCount = useMemo(
    () => mistakeCards.filter((c) => !c.mastered).length,
    [mistakeCards],
  );

  return {
    openingSourceMode,
    setOpeningSourceMode,
    privateTreeFolderId,
    setPrivateTreeFolderId,
    externalBooks,
    cloudBookStatus,
    cloudBookMoves,
    cloudBookMessage,
    triggerCloudRefresh: () => setCloudRefreshTick((t) => t + 1),
    matchedOpeningNode: effectiveMatchedOpeningNode,
    identifiedOpeningName,
    isMirroredOpeningMatch,
    lastMatchedOpeningInfo,
    activeMatchKeyword,
    matchedLibraryCount,
    positionSearchHits,
    personalOpeningTree,
    personalTreeStats,
    personalOpeningResult,
    externalOpeningResult,
    mistakeCards,
    setMistakeCards,
    refreshMistakeCards,
    mistakeDrillState,
    setMistakeDrillState,
    activeDrillCard,
    unmasteredMistakesCount,
    lectureSpoilerMask,
    setLectureSpoilerMask,
    handleMountExternalBookFiles,
    handleRemoveExternalBook,
    handleApplyOpeningPreset,
    isMistakeMoveSaved,
    getSavedMistakeCardId,
    handleAddMistakeCardFromReview,
    handleAddAllMistakesFromReview,
    handleDeleteMistakeCard,
    handleStartMistakeDrill,
    handleAdvanceMistakeDrill,
    handleRevealMistakeDrillHint,
    handleExitMistakeDrill,
    handleToggleLectureSpoilerMask,
    checkDrillMoveOnBoard,
  };
}
