import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createMatchClockStore } from '../components/MatchClockStrip';
import { CHESS_CLOCK_PRESETS } from '../constants/xiangqiConstants';
import type { DesktopPrefs } from '../prefs';
import { loadStudySnapshot, saveStudySnapshot, type StudySnapshot } from '../studySession';
import type {
  Camp,
  ChessClockPresetId,
  GameMetadata,
  MoveRecord,
  MoveTreeState,
  Piece,
  WorkspaceMode,
} from '../types/xiangqi';
import {
  buildMoveTreeFromLegacySession,
  buildMoveTreeFromLinearMoves,
  getActiveBranchTimeline,
  getMainlineMoves,
  hydrateMoveTreeFromCompact,
  serializeMoveTreeToCompact,
} from '../utils/moveTree';
import type { parseShareHashFromLocation } from '../utils/shareExport';
import { createInitialPieces, createSampleSessionMoves } from '../utils/xiangqiRules';

export interface UseStudySessionStateArgs {
  initialPrefs: DesktopPrefs;
  initialShareParsed: ReturnType<typeof parseShareHashFromLocation>;
  workspace: WorkspaceMode;
  workspaceRef: React.MutableRefObject<WorkspaceMode>;
  setStatusMessage: React.Dispatch<React.SetStateAction<string>>;
}

export function useStudySessionState({
  initialPrefs,
  initialShareParsed,
  workspace,
  workspaceRef,
  setStatusMessage,
}: UseStudySessionStateArgs) {
  const [bootStudy] = useState(() => (initialShareParsed.session ? null : loadStudySnapshot()));

  const initialStudyMoveTree = useMemo<MoveTreeState>(() => {
    if (initialShareParsed.session) {
      const sess = initialShareParsed.session;
      return sess.moveTree
        ? hydrateMoveTreeFromCompact(sess.moveTree, sess.basePieces, sess.baseTurn, sess.moves, sess.ply)
        : buildMoveTreeFromLinearMoves(sess.moves, undefined, sess.ply);
    }
    if (bootStudy) {
      const baseP = bootStudy.basePieces || createInitialPieces('even');
      const baseT = bootStudy.baseTurn || 'red';
      return bootStudy.moveTree
        ? hydrateMoveTreeFromCompact(bootStudy.moveTree, baseP, baseT, bootStudy.mainMoves, bootStudy.ply)
        : buildMoveTreeFromLegacySession({
            mainMoves: bootStudy.mainMoves,
            variationMoves: bootStudy.variationMoves,
            branchOriginPly: bootStudy.branchOriginPly,
            currentPly: bootStudy.ply,
          });
    }
    return buildMoveTreeFromLinearMoves([], undefined, 0);
  }, [initialShareParsed.session, bootStudy]);

  const [studyMoveTree, setStudyMoveTree] = useState<MoveTreeState>(() => initialStudyMoveTree);
  const [studyResetNonce, setStudyResetNonce] = useState<number>(0);
  const [mainMoves, setMainMoves] = useState<MoveRecord[]>(() => getMainlineMoves(initialStudyMoveTree));
  const [variationMoves, setVariationMoves] = useState<MoveRecord[] | null>(() => {
    const tl = getActiveBranchTimeline(initialStudyMoveTree);
    return tl.isVariationActive ? tl.timelineMoves : null;
  });
  const [branchOriginPly, setBranchOriginPly] = useState<number | null>(() => {
    const tl = getActiveBranchTimeline(initialStudyMoveTree);
    return tl.branchOriginPly;
  });
  const [currentPly, setCurrentPly] = useState<number>(() => {
    const n = initialStudyMoveTree.nodes[initialStudyMoveTree.activeNodeId] || initialStudyMoveTree.nodes[initialStudyMoveTree.rootId];
    return n?.ply ?? 0;
  });
  const [pieces, setPieces] = useState<Piece[]>(() => {
    const n = initialStudyMoveTree.nodes[initialStudyMoveTree.activeNodeId] || initialStudyMoveTree.nodes[initialStudyMoveTree.rootId];
    if (n?.move) return n.move.piecesSnapshot.map((p) => ({ ...p }));
    return initialShareParsed.session?.currentPieces ?? bootStudy?.pieces ?? createInitialPieces();
  });
  const [sessionStartPieces, setSessionStartPieces] = useState<Piece[]>(
    () => initialShareParsed.session?.basePieces ?? bootStudy?.basePieces ?? createInitialPieces(),
  );
  const [sessionStartTurn, setSessionStartTurn] = useState<Camp>(
    () => initialShareParsed.session?.baseTurn ?? bootStudy?.baseTurn ?? 'red',
  );
  const [turn, setTurn] = useState<Camp>(() => {
    const n = initialStudyMoveTree.nodes[initialStudyMoveTree.activeNodeId] || initialStudyMoveTree.nodes[initialStudyMoveTree.rootId];
    if (n?.move) return n.move.piece.camp === 'red' ? 'black' : 'red';
    return initialShareParsed.session?.currentTurn ?? bootStudy?.turn ?? 'red';
  });

  const applyStudyMoveTree = useCallback(
    (nextTree: MoveTreeState, overrideBasePieces?: Piece[], overrideBaseTurn?: Camp) => {
      const effBasePieces = overrideBasePieces || sessionStartPieces;
      const effBaseTurn = overrideBaseTurn || sessionStartTurn;
      const mainLine = getMainlineMoves(nextTree);
      const timeline = getActiveBranchTimeline(nextTree);
      const activeNode = nextTree.nodes[nextTree.activeNodeId] || nextTree.nodes[nextTree.rootId];
      setStudyMoveTree(nextTree);
      setMainMoves(mainLine);
      setVariationMoves(timeline.isVariationActive ? timeline.timelineMoves : null);
      setBranchOriginPly(timeline.branchOriginPly);
      setCurrentPly(activeNode?.ply ?? 0);
      if (!activeNode || activeNode.id === nextTree.rootId || !activeNode.move) {
        setPieces(effBasePieces.map((p) => ({ ...p })));
        setTurn(effBaseTurn);
      } else {
        setPieces(activeNode.move.piecesSnapshot.map((p) => ({ ...p })));
        setTurn(activeNode.move.piece.camp === 'red' ? 'black' : 'red');
      }
    },
    [sessionStartPieces, sessionStartTurn],
  );

  const rememberSessionStart = useCallback((startPieces: Piece[], startTurn: Camp) => {
    setSessionStartPieces(startPieces.map((p) => ({ ...p })));
    setSessionStartTurn(startTurn);
  }, []);

  const [flipped, setFlipped] = useState<boolean>(
    () => initialShareParsed.session?.flipped ?? bootStudy?.flipped ?? initialPrefs.flipped,
  );
  const [clockPresetId, setClockPresetId] = useState<ChessClockPresetId>(
    () => initialPrefs.clockPresetId || 'none',
  );
  const clockStoreInitRef = useRef<ReturnType<typeof createMatchClockStore> | null>(null);
  if (!clockStoreInitRef.current) {
    const initialClockMs = (
      CHESS_CLOCK_PRESETS.find((p) => p.id === (initialPrefs.clockPresetId || 'none')) ||
      CHESS_CLOCK_PRESETS[0]
    ).initialMs;
    clockStoreInitRef.current = createMatchClockStore(initialClockMs, initialClockMs);
  }
  const clockStoreRef = clockStoreInitRef as React.MutableRefObject<ReturnType<typeof createMatchClockStore>>;
  const [clockPaused, setClockPaused] = useState(false);
  const lastClockTickSecRef = useRef<{ camp: Camp; sec: number } | null>(null);
  const resetClocksForPreset = useCallback(
    (targetId: ChessClockPresetId = clockPresetId) => {
      const preset = CHESS_CLOCK_PRESETS.find((p) => p.id === targetId) || CHESS_CLOCK_PRESETS[0];
      clockStoreRef.current.setBoth(preset.initialMs, preset.initialMs);
      setClockPaused(false);
      lastClockTickSecRef.current = null;
    },
    [clockPresetId],
  );

  const [metadata, setMetadata] = useState<GameMetadata>(() => {
    const fallback: GameMetadata = {
      redPlayer: '红方',
      blackPlayer: '黑方',
      event: '未命名对局',
      date: new Date().toISOString().slice(0, 10),
      result: '进行中',
      site: '',
      opening: '',
      isFavorite: false,
    };
    if (initialShareParsed.session) return { ...fallback, ...initialShareParsed.session.metadata };
    return bootStudy?.metadata ?? fallback;
  });
  const [activeLibraryGameId, setActiveLibraryGameId] = useState<string | null>(() =>
    initialShareParsed.session ? null : bootStudy?.activeLibraryGameId ?? null,
  );

  const studySnapRef = useRef<StudySnapshot | null>(null);
  const sampleSessionRef = useRef<ReturnType<typeof createSampleSessionMoves> | null>(null);
  const getSampleSession = useCallback(() => {
    if (!sampleSessionRef.current) sampleSessionRef.current = createSampleSessionMoves();
    return sampleSessionRef.current;
  }, []);

  const captureStudy = useCallback(
    (): StudySnapshot => ({
      pieces,
      basePieces: sessionStartPieces,
      baseTurn: sessionStartTurn,
      turn,
      mainMoves,
      variationMoves,
      branchOriginPly,
      ply: currentPly,
      metadata,
      activeLibraryGameId,
      flipped,
      moveTree: serializeMoveTreeToCompact(studyMoveTree),
    }),
    [pieces, sessionStartPieces, sessionStartTurn, turn, mainMoves, variationMoves, branchOriginPly, currentPly, metadata, activeLibraryGameId, flipped, studyMoveTree],
  );

  const applyStudySnapshot = useCallback(
    (snap: StudySnapshot | null) => {
      if (!snap) {
        const init = createInitialPieces();
        setSessionStartPieces(init.map((p) => ({ ...p })));
        setSessionStartTurn('red');
        setStudyResetNonce((n) => n + 1);
        applyStudyMoveTree(buildMoveTreeFromLinearMoves([], undefined, 0), init, 'red');
        setActiveLibraryGameId(null);
        setFlipped(false);
        return;
      }
      const baseP = snap.basePieces.map((p) => ({ ...p }));
      const baseT = snap.baseTurn || 'red';
      const hydratedTree = snap.moveTree
        ? hydrateMoveTreeFromCompact(snap.moveTree, baseP, baseT, snap.mainMoves, snap.ply)
        : buildMoveTreeFromLegacySession({
            mainMoves: snap.mainMoves,
            variationMoves: snap.variationMoves,
            branchOriginPly: snap.branchOriginPly,
            currentPly: snap.ply,
          });
      setSessionStartPieces(baseP);
      setSessionStartTurn(baseT);
      setStudyResetNonce((n) => n + 1);
      applyStudyMoveTree(hydratedTree, baseP, baseT);
      setMetadata(snap.metadata);
      setActiveLibraryGameId(snap.activeLibraryGameId ?? null);
      setFlipped(snap.flipped);
    },
    [applyStudyMoveTree],
  );

  const studyPersistMountedRef = useRef(false);
  useEffect(() => {
    if (workspace !== 'study') return;
    const snap = captureStudy();
    studySnapRef.current = snap;
    if (!studyPersistMountedRef.current) {
      studyPersistMountedRef.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      const result = saveStudySnapshot(snap);
      if (result === 'quota') {
        setStatusMessage('本地复盘快照写入失败：浏览器存储空间不足');
      } else if (result === 'too_large') {
        setStatusMessage('本地复盘快照过大，已跳过持久化（可导出 PGN 备份）');
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [workspace, captureStudy, setStatusMessage]);

  useEffect(() => {
    const flush = () => {
      if (workspaceRef.current === 'study' && studySnapRef.current) {
        saveStudySnapshot(studySnapRef.current);
      }
    };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, [workspaceRef]);

  useEffect(() => {
    if (!initialShareParsed.hadShareParam) return;
    if (!initialShareParsed.session) setStatusMessage('分享链接无效或已损坏，已恢复本地复盘工作台');
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch {
      /* ignore */
    }
  }, [initialShareParsed, setStatusMessage]);

  return {
    studyMoveTree,
    setStudyMoveTree,
    studyResetNonce,
    setStudyResetNonce,
    mainMoves,
    setMainMoves,
    variationMoves,
    setVariationMoves,
    branchOriginPly,
    setBranchOriginPly,
    currentPly,
    setCurrentPly,
    pieces,
    setPieces,
    sessionStartPieces,
    setSessionStartPieces,
    sessionStartTurn,
    setSessionStartTurn,
    turn,
    setTurn,
    applyStudyMoveTree,
    rememberSessionStart,
    flipped,
    setFlipped,
    clockPresetId,
    setClockPresetId,
    clockStoreRef,
    clockPaused,
    setClockPaused,
    lastClockTickSecRef,
    resetClocksForPreset,
    metadata,
    setMetadata,
    activeLibraryGameId,
    setActiveLibraryGameId,
    studySnapRef,
    getSampleSession,
    captureStudy,
    applyStudySnapshot,
  };
}
