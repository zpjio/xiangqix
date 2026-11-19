import { useCallback, useEffect, useRef, useState } from 'react';
import { accuracyFromQualities } from '../constants/xiangqiConstants';
import { engineNewGame, engineReviewGameChannel, isTauriRuntime, replayAllFens } from '../engineBridge';
import { moveToUci, parseUciMove } from '../fenAdapter';
import {
  analyzeOptsForProfile,
  cancelEngineQuietly,
  runGameReview,
  runGameReviewViaChannel,
  scoreWithEngine,
  type GameReviewProfile,
  type GameReviewRuntime,
} from '../gameReview';
import { stopLiveAnalysis } from '../hostEngine';
import { startFenFromSession } from '../sessionLoad';
import type {
  Camp,
  EngineInstallStatus,
  GameTerminalState,
  ImpactEffect,
  MoveQuality,
  MoveRecord,
  MoveTreeState,
  MultiPVArrow,
  Piece,
  Position,
  WorkspaceMode,
} from '../types/xiangqi';
import {
  appendOrSelectMoveInTree,
  applyBatchReviewToTreeMainline,
  selectPlyInTree,
} from '../utils/moveTree';
import {
  formatChineseMoveNotation,
  getPieceAt,
  getSafeLegalMovesForPiece,
  parseFenToPieces,
  playWoodClackSound,
} from '../utils/xiangqiRules';

export interface UseGameReviewParams {
  initialProfile: GameReviewProfile;
  workspace: WorkspaceMode;
  rightTab: 'moves' | 'review' | 'opening';
  engineStatus: EngineInstallStatus;
  mainMoves: MoveRecord[];
  sessionStartPieces: Piece[];
  sessionStartTurn: Camp;
  studyMoveTree: MoveTreeState;
  soundEnabled: boolean;
  setWorkspace: React.Dispatch<React.SetStateAction<WorkspaceMode>>;
  setRightTab: React.Dispatch<React.SetStateAction<'moves' | 'review' | 'opening'>>;
  setIsAnalyzing: React.Dispatch<React.SetStateAction<boolean>>;
  setVariationMoves: React.Dispatch<React.SetStateAction<MoveRecord[] | null>>;
  setBranchOriginPly: React.Dispatch<React.SetStateAction<number | null>>;
  setMainMoves: React.Dispatch<React.SetStateAction<MoveRecord[]>>;
  setStudyMoveTree: React.Dispatch<React.SetStateAction<MoveTreeState>>;
  applyStudyMoveTree: (tree: MoveTreeState, basePieces?: Piece[], baseTurn?: Camp) => void;
  setTerminalOutcome: React.Dispatch<React.SetStateAction<GameTerminalState | null>>;
  setManualTerminalOutcome: React.Dispatch<React.SetStateAction<GameTerminalState | null>>;
  setTerminalDismissed: React.Dispatch<React.SetStateAction<boolean>>;
  setSelectedPieceId: React.Dispatch<React.SetStateAction<string | null>>;
  setLegalTargets: React.Dispatch<React.SetStateAction<Position[]>>;
  setHintArrow: React.Dispatch<React.SetStateAction<MultiPVArrow | null>>;
  setImpactEffect: React.Dispatch<React.SetStateAction<ImpactEffect | null>>;
  setStatusMessage: React.Dispatch<React.SetStateAction<string>>;
  botSearchGenRef: React.MutableRefObject<number>;
  setIsBotThinking: React.Dispatch<React.SetStateAction<boolean>>;
  pendingEngineReplyRef: React.MutableRefObject<boolean>;
}

export function useGameReviewController({
  initialProfile,
  workspace,
  rightTab,
  engineStatus,
  mainMoves,
  sessionStartPieces,
  sessionStartTurn,
  studyMoveTree,
  soundEnabled,
  setWorkspace,
  setRightTab,
  setIsAnalyzing,
  setVariationMoves,
  setBranchOriginPly,
  setMainMoves,
  setStudyMoveTree,
  applyStudyMoveTree,
  setTerminalOutcome,
  setManualTerminalOutcome,
  setTerminalDismissed,
  setSelectedPieceId,
  setLegalTargets,
  setHintArrow,
  setImpactEffect,
  setStatusMessage,
  botSearchGenRef,
  setIsBotThinking,
  pendingEngineReplyRef,
}: UseGameReviewParams) {
  const [gameReviewProfile, setGameReviewProfile] = useState<GameReviewProfile>(initialProfile);
  const [reviewRuntime, setReviewRuntime] = useState<GameReviewRuntime | null>(null);
  const [reviewAccuracy, setReviewAccuracy] = useState<{
    red: number | null;
    black: number | null;
  }>({ red: null, black: null });
  const reviewGenRef = useRef(0);
  const reviewCancelRef = useRef(false);

  const [retryMistakePly, setRetryMistakePly] = useState<number | null>(null);
  const [retryTargetMove, setRetryTargetMove] = useState<{
    from: Position;
    to: Position;
    notation: string;
  } | null>(null);
  const [retryFeedback, setRetryFeedback] = useState<string | null>(null);

  const cancelActiveGameReview = useCallback(() => {
    reviewCancelRef.current = true;
    reviewGenRef.current += 1;
    void cancelEngineQuietly();
  }, []);

  const handleCancelGameReview = useCallback(() => {
    cancelActiveGameReview();
    setReviewRuntime((prev) =>
      prev
        ? { ...prev, status: 'cancelled' }
        : {
            status: 'cancelled',
            gen: reviewGenRef.current,
            profile: gameReviewProfile,
            donePlies: 0,
            totalPlies: 0,
            evals: [],
            annotations: [],
            report: null,
          },
    );
    setStatusMessage('已取消棋谱分析');
  }, [cancelActiveGameReview, gameReviewProfile, setStatusMessage]);

  const handleStartGameReview = useCallback(() => {
    if (mainMoves.length < 1) {
      setStatusMessage('至少需要一着棋才能复盘');
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      return;
    }
    if (engineStatus !== 'ready') {
      setStatusMessage('引擎未就绪，无法复盘（不会使用假数据）');
      setReviewRuntime({
        status: 'idle',
        gen: reviewGenRef.current,
        profile: gameReviewProfile,
        donePlies: 0,
        totalPlies: mainMoves.length + 1,
        evals: [],
        annotations: [],
        report: null,
      });
      setReviewAccuracy({ red: null, black: null });
      return;
    }

    const gen = ++reviewGenRef.current;
    reviewCancelRef.current = false;
    setIsAnalyzing(false);
    void stopLiveAnalysis();
    setVariationMoves(null);
    setBranchOriginPly(null);

    const profile = gameReviewProfile;
    const startFen = startFenFromSession(mainMoves, sessionStartPieces, sessionStartTurn);
    const uciMoves = mainMoves.map((m) => moveToUci(m.from, m.to));

    setReviewRuntime({
      status: 'running',
      gen,
      profile,
      donePlies: 0,
      totalPlies: uciMoves.length + 1,
      evals: [],
      annotations: [],
      report: null,
    });
    setReviewAccuracy({ red: null, black: null });
    setStatusMessage('正在进行整局棋谱分析…');

    void (async () => {
      await cancelEngineQuietly();
      if (gen !== reviewGenRef.current) return;
      const fens = await replayAllFens(startFen, uciMoves);
      if (gen !== reviewGenRef.current) return;
      if (!fens || fens.length !== uciMoves.length + 1) {
        setStatusMessage('复盘中断：无法按宿主棋规批量重放棋谱');
        setReviewRuntime((prev) =>
          prev && prev.gen === gen ? { ...prev, status: 'cancelled' } : prev,
        );
        return;
      }
      await engineNewGame();
      if (gen !== reviewGenRef.current) return;

      const reviewStartedAt = Date.now();
      const onReviewProgress = (partial: {
        donePlies: number;
        totalPlies: number;
        evals: GameReviewRuntime['evals'];
        etaMs?: number | null;
      }) => {
        if (gen !== reviewGenRef.current) return;
        const elapsed = Date.now() - reviewStartedAt;
        const etaMs =
          partial.etaMs ??
          (partial.donePlies > 0
            ? Math.max(
                0,
                Math.round(
                  (elapsed / partial.donePlies) *
                    Math.max(0, partial.totalPlies - partial.donePlies),
                ),
              )
            : null);
        setReviewRuntime((prev) =>
          prev && prev.gen === gen
            ? {
                ...prev,
                status: 'running',
                donePlies: partial.donePlies,
                totalPlies: partial.totalPlies,
                etaMs,
                evals: partial.evals,
              }
            : prev,
        );
      };

      const opts = analyzeOptsForProfile(profile);
      const result =
        isTauriRuntime()
          ? await runGameReviewViaChannel({
              startFen,
              moves: uciMoves,
              fens,
              profile,
              gen,
              isCancelled: () => reviewCancelRef.current || gen !== reviewGenRef.current,
              onProgress: (partial) => onReviewProgress(partial),
              onChannelEvent: () => {},
              startReviewChannel: (sf, mv, onProgress) =>
                engineReviewGameChannel(
                  {
                    startFen: sf,
                    moves: mv,
                    thinktype: opts.thinktype,
                    thinktimeSec: opts.thinktimeSec,
                    thinkdepth: opts.thinkdepth,
                    movetimeMs: opts.movetimeMs,
                  },
                  onProgress,
                ),
            })
          : await runGameReview({
              startFen,
              moves: uciMoves,
              fens,
              profile,
              gen,
              isCancelled: () => reviewCancelRef.current || gen !== reviewGenRef.current,
              scorePosition: (posFen) => scoreWithEngine(posFen, profile),
              onProgress: (partial) => onReviewProgress(partial),
            });

      if (gen !== reviewGenRef.current) return;
      setReviewRuntime(result);

      if (result.status !== 'done' || !result.report) {
        if (result.status === 'cancelled') setStatusMessage('已取消棋谱分析');
        return;
      }

      const redQ: MoveQuality[] = [];
      const blackQ: MoveQuality[] = [];
      for (const ann of result.annotations) {
        const mv = mainMoves[ann.ply - 1];
        if (!mv || !ann.quality) continue;
        if (mv.piece.camp === 'red') redQ.push(ann.quality);
        else blackQ.push(ann.quality);
      }
      setReviewAccuracy({
        red: accuracyFromQualities(redQ),
        black: accuracyFromQualities(blackQ),
      });

      const reviewed = mainMoves.map((mv) => {
        const ann = result.annotations.find((a) => a.ply === mv.ply);
        if (!ann) return mv;
        const bestParsed = parseUciMove(ann.bestmove);
        let bestAlternative = mv.bestAlternative;
        let bestFrom = mv.bestFrom;
        let bestTo = mv.bestTo;
        if (bestParsed) {
          bestFrom = bestParsed.from;
          bestTo = bestParsed.to;
          const beforePieces =
            ann.ply <= 1
              ? (parseFenToPieces(startFen)?.pieces ?? sessionStartPieces)
              : (mainMoves[ann.ply - 2]?.piecesSnapshot ?? mv.piecesSnapshot);
          const bestPiece = getPieceAt(beforePieces, bestParsed.from.row, bestParsed.from.col);
          bestAlternative = bestPiece
            ? formatChineseMoveNotation(bestPiece, bestParsed.from, bestParsed.to, beforePieces)
            : ann.bestmove;
        }
        const evalAfter = result.evals[ann.ply]?.redCp;
        return {
          ...mv,
          quality: ann.quality,
          evalScore:
            typeof evalAfter === 'number' ? Number((evalAfter / 100).toFixed(2)) : mv.evalScore,
          bestAlternative,
          bestFrom,
          bestTo,
          comment:
            ann.quality === '缓' || ann.quality === '败'
              ? `损失约 ${ann.lossCp}cp；引擎正着 ${bestAlternative || ann.bestmove}`
              : mv.comment,
        };
      });
      setMainMoves(reviewed);
      setStudyMoveTree((prevTree) => applyBatchReviewToTreeMainline(prevTree, reviewed));
      setStatusMessage('整局棋谱分析完成');
    })();
  }, [
    mainMoves,
    engineStatus,
    gameReviewProfile,
    sessionStartPieces,
    sessionStartTurn,
    setIsAnalyzing,
    setVariationMoves,
    setBranchOriginPly,
    setMainMoves,
    setStudyMoveTree,
    setStatusMessage,
  ]);

  const openGameReviewAndStart = useCallback(() => {
    setIsAnalyzing(false);
    void stopLiveAnalysis();
    setReviewRuntime(null);
    setReviewAccuracy({ red: null, black: null });
    setWorkspace('study');
    setRightTab('review');
    setTerminalOutcome(null);
    setManualTerminalOutcome(null);
    setTerminalDismissed(false);
    handleStartGameReview();
  }, [
    handleStartGameReview,
    setIsAnalyzing,
    setWorkspace,
    setRightTab,
    setTerminalOutcome,
    setManualTerminalOutcome,
    setTerminalDismissed,
  ]);

  useEffect(() => {
    if (rightTab !== 'review' || workspace !== 'study') return;
    if (reviewRuntime?.status === 'running') return;
    if (reviewRuntime?.status === 'done' && reviewRuntime.annotations.length > 0) return;
    // Do not auto-restart after user cancel or a cleared/idle runtime.
    if (reviewRuntime?.status === 'cancelled') return;
    if (reviewRuntime?.status === 'idle') return;
    // Only auto-start when entering the tab with no prior runtime (fresh open).
    if (reviewRuntime !== null) return;
    handleStartGameReview();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional tab-entry trigger
  }, [rightTab, workspace, reviewRuntime?.status]);

  const handleDemoBestAlternative = useCallback(
    (mistakeMove: MoveRecord) => {
      if (!mistakeMove.bestFrom || !mistakeMove.bestTo) return;
      const bestFrom = mistakeMove.bestFrom;
      const bestTo = mistakeMove.bestTo;
      const originPly = Math.max(0, mistakeMove.ply - 1);
      const prevRec = originPly > 0 ? mainMoves[originPly - 1] : null;
      const baseSnap = prevRec ? prevRec.piecesSnapshot : sessionStartPieces;
      const moving = getPieceAt(baseSnap, bestFrom.row, bestFrom.col);
      if (!moving) return;
      const legal = getSafeLegalMovesForPiece(moving, baseSnap);
      if (!legal.some((m) => m.row === bestTo.row && m.col === bestTo.col)) return;

      const captured = getPieceAt(baseSnap, bestTo.row, bestTo.col);
      const notation = formatChineseMoveNotation(moving, bestFrom, bestTo, baseSnap);
      const nextPieces = baseSnap
        .filter((p) => !(p.row === bestTo.row && p.col === bestTo.col))
        .map((p) => (p.id === moving.id ? { ...p, row: bestTo.row, col: bestTo.col } : p));
      const demoRecord: MoveRecord = {
        ply: originPly + 1,
        piece: { ...moving },
        from: { ...bestFrom },
        to: { ...bestTo },
        captured: captured ? { ...captured } : undefined,
        notation,
        quality: '优',
        piecesSnapshot: nextPieces.map((p) => ({ ...p })),
      };

      botSearchGenRef.current += 1;
      setIsBotThinking(false);
      pendingEngineReplyRef.current = false;
      playWoodClackSound(!!captured, bestTo.row, bestTo.col, soundEnabled);
      setImpactEffect({
        id: Date.now(),
        row: bestTo.row,
        col: bestTo.col,
        camp: moving.camp,
        isCapture: !!captured,
      });
      setSelectedPieceId(null);
      setLegalTargets([]);
      setHintArrow(null);
      setRetryMistakePly(null);
      setRetryTargetMove(null);
      setRetryFeedback(
        `已在棋盘演示第 ${mistakeMove.ply} 手推荐正着「${notation}」（变着已保存至谱面树，可点击下方「回主谱」继续查看报告）`,
      );
      const treeAtOrigin = selectPlyInTree(studyMoveTree, originPly, true);
      const appended = appendOrSelectMoveInTree(treeAtOrigin, demoRecord);
      applyStudyMoveTree(appended.tree);
    },
    [
      mainMoves,
      sessionStartPieces,
      studyMoveTree,
      applyStudyMoveTree,
      soundEnabled,
      botSearchGenRef,
      setIsBotThinking,
      pendingEngineReplyRef,
      setImpactEffect,
      setSelectedPieceId,
      setLegalTargets,
      setHintArrow,
    ],
  );

  return {
    gameReviewProfile,
    setGameReviewProfile,
    reviewRuntime,
    setReviewRuntime,
    reviewAccuracy,
    setReviewAccuracy,
    reviewGenRef,
    retryMistakePly,
    setRetryMistakePly,
    retryTargetMove,
    setRetryTargetMove,
    retryFeedback,
    setRetryFeedback,
    cancelActiveGameReview,
    handleCancelGameReview,
    handleStartGameReview,
    openGameReviewAndStart,
    handleDemoBestAlternative,
  };
}
