import { useCallback, useEffect, useRef, useState } from 'react';
import { accuracyFromQualities } from '../constants/xiangqiConstants';
import {
  engineNewGame,
  engineReviewGameChannel,
  identifyOpening,
  isTauriRuntime,
  replayAllFens,
  reviewMove,
} from '../engineBridge';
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
import type { CloudAccountStatus } from '../cloudBridge';
import { startFenFromSession } from '../sessionLoad';
import { getGameReviewQuota, recordDailyUsage } from '../utils/featureGate';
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
  getCloudStatus?: () => CloudAccountStatus | null;
  onRequireAccountUpgrade?: () => void;
}

const AUTO_REVIEW_COMMENT_RE =
  /^(?:损失约\s+\d+cp；引擎正着\s+|(?:失分\s+[\d.]+|大亏\s+[\d.]+|漏杀\/陷入被杀)，推荐\s+)/;

function formatAutoReviewComment(
  quality: '缓' | '败',
  lossCp: number,
  bestMoveLabel: string,
): string {
  if (!Number.isFinite(lossCp) || lossCp >= 9000) {
    return `漏杀/陷入被杀，推荐 ${bestMoveLabel}`;
  }
  const lossScore = Math.max(0.01, lossCp / 100).toFixed(2);
  const severity = quality === '败' || lossCp >= 300 ? '大亏' : '失分';
  return `${severity} ${lossScore}，推荐 ${bestMoveLabel}`;
}

export function useGameReviewController({
  initialProfile,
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
  getCloudStatus,
  onRequireAccountUpgrade,
}: UseGameReviewParams) {
  const [gameReviewProfile, setGameReviewProfile] = useState<GameReviewProfile>(initialProfile);
  const [reviewRuntime, setReviewRuntime] = useState<GameReviewRuntime | null>(null);
  const [reviewAccuracy, setReviewAccuracy] = useState<{
    red: number | null;
    black: number | null;
  }>({ red: null, black: null });
  const [reviewOpeningNameZh, setReviewOpeningNameZh] = useState<string | null>(null);
  const reviewGenRef = useRef(0);
  const reviewCancelRef = useRef(false);

  useEffect(() => {
    if (mainMoves.length === 0) {
      setReviewOpeningNameZh(null);
      return;
    }
    let cancelled = false;
    const startFen = startFenFromSession(mainMoves, sessionStartPieces, sessionStartTurn);
    const movesUci = mainMoves.slice(0, 24).map((m) => moveToUci(m.from, m.to));
    void identifyOpening({ startFen, movesUci })
      .then((res) => {
        if (!cancelled) {
          setReviewOpeningNameZh(res?.openingNameZh ?? null);
        }
      })
      .catch(() => {
        if (!cancelled) setReviewOpeningNameZh(null);
      });
    return () => {
      cancelled = true;
    };
  }, [mainMoves, sessionStartPieces, sessionStartTurn]);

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

  const handleStartGameReview = useCallback((override?: {
    mainMoves?: MoveRecord[];
    startPieces?: Piece[];
    startTurn?: Camp;
  }) => {
    const targetMoves = override?.mainMoves ?? mainMoves;
    const targetStartPieces = override?.startPieces ?? sessionStartPieces;
    const targetStartTurn = override?.startTurn ?? sessionStartTurn;
    if (targetMoves.length < 1) {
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
        totalPlies: targetMoves.length + 1,
        evals: [],
        annotations: [],
        report: null,
      });
      setReviewAccuracy({ red: null, black: null });
      return;
    }

    const reviewQuota = getGameReviewQuota(getCloudStatus?.() ?? null);
    if (!reviewQuota.allowed) {
      setStatusMessage(reviewQuota.reason || '今日整局复盘次数已用完，请登录或升级 Pro 会员');
      onRequireAccountUpgrade?.();
      return;
    }
    recordDailyUsage('gameReview');

    const gen = ++reviewGenRef.current;
    reviewCancelRef.current = false;
    setIsAnalyzing(false);
    setVariationMoves(null);
    setBranchOriginPly(null);

    const profile = gameReviewProfile;
    const startFen = startFenFromSession(targetMoves, targetStartPieces, targetStartTurn);
    const uciMoves = targetMoves.map((m) => moveToUci(m.from, m.to));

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
      // Single awaited stop so a late engine_stop cannot bump review_gen after the channel starts.
      await stopLiveAnalysis().catch(() => undefined);
      await cancelEngineQuietly();
      if (gen !== reviewGenRef.current) return;
      const fens = await replayAllFens(startFen, uciMoves);
      if (gen !== reviewGenRef.current) return;
      if (!fens || fens.length !== uciMoves.length + 1) {
        setStatusMessage('复盘中断：无法按象棋规则批量重放棋谱');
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
        const mv = targetMoves[ann.ply - 1];
        if (!mv || !ann.quality) continue;
        if (mv.piece.camp === 'red') redQ.push(ann.quality);
        else blackQ.push(ann.quality);
      }
      setReviewAccuracy({
        red: accuracyFromQualities(redQ),
        black: accuracyFromQualities(blackQ),
      });

      const reviewed = targetMoves.map((mv) => {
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
              ? (parseFenToPieces(startFen)?.pieces ?? targetStartPieces)
              : (targetMoves[ann.ply - 2]?.piecesSnapshot ?? mv.piecesSnapshot);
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
              ? !mv.comment?.trim() || AUTO_REVIEW_COMMENT_RE.test(mv.comment.trim())
                ? formatAutoReviewComment(ann.quality, ann.lossCp, bestAlternative || ann.bestmove)
                : mv.comment
              : mv.comment,
        };
      });
      setMainMoves(reviewed);
      setStudyMoveTree((prevTree) => applyBatchReviewToTreeMainline(prevTree, reviewed));
      setStatusMessage('整局棋谱分析完成');

      // V6.5c: Zero-IPC in-process tactical motif & Chinese explanation enrichment for 缓/败 mistakes
      if (isTauriRuntime()) {
        const mistakeIndices = reviewed
          .map((mv, idx) => ({ mv, idx }))
          .filter(({ mv }) => mv.quality === '败' || mv.quality === '缓')
          .sort((a, b) => (a.mv.quality === '败' ? 0 : 1) - (b.mv.quality === '败' ? 0 : 1))
          .slice(0, 8);
        if (mistakeIndices.length > 0) {
          const enriched = [...reviewed];
          let anyEnriched = false;
          for (const { mv, idx } of mistakeIndices) {
            if (gen !== reviewGenRef.current || reviewCancelRef.current) return;
            const beforeFen = fens[mv.ply - 1];
            const playedUci = uciMoves[mv.ply - 1];
            if (!beforeFen || !playedUci) continue;
            try {
              const explain = await reviewMove({ fen: beforeFen, playedUci, depth: 6 });
              if (!explain || gen !== reviewGenRef.current) continue;
              const seen = new Set<string>();
              const combinedMotifs = [...explain.newBlunderMotifs, ...explain.missedMotifs]
                .filter((t) => {
                  if (seen.has(t.code)) return false;
                  seen.add(t.code);
                  return true;
                })
                .slice(0, 4)
                .map((t) => ({
                  code: t.code,
                  labelZh: t.labelZh,
                  detailZh: t.detailZh,
                  severity: t.severity,
                }));
              enriched[idx] = {
                ...enriched[idx],
                motifs: combinedMotifs.length > 0 ? combinedMotifs : enriched[idx].motifs,
                comment:
                  explain.explanationZh &&
                  (!enriched[idx].comment?.trim() ||
                    AUTO_REVIEW_COMMENT_RE.test(enriched[idx].comment.trim()))
                    ? explain.explanationZh
                    : enriched[idx].comment,
              };
              anyEnriched = true;
            } catch {
              // Non-fatal: keep base centipawn review comment
            }
          }
          if (anyEnriched && gen === reviewGenRef.current) {
            setMainMoves(enriched);
            setStudyMoveTree((prevTree) => applyBatchReviewToTreeMainline(prevTree, enriched));
          }
        }
      }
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
    getCloudStatus,
    onRequireAccountUpgrade,
  ]);

  const openGameReviewAndStart = useCallback((override?: {
    mainMoves?: MoveRecord[];
    startPieces?: Piece[];
    startTurn?: Camp;
  }) => {
    setIsAnalyzing(false);
    setReviewRuntime(null);
    setReviewAccuracy({ red: null, black: null });
    setWorkspace('study');
    setRightTab('review');
    setTerminalOutcome(null);
    setManualTerminalOutcome(null);
    setTerminalDismissed(false);
    handleStartGameReview(override);
  }, [
    handleStartGameReview,
    setIsAnalyzing,
    setWorkspace,
    setRightTab,
    setTerminalOutcome,
    setManualTerminalOutcome,
    setTerminalDismissed,
  ]);

  // Entering the review tab alone must not auto-start (docs/game-review.md:
  // 「转入复盘分析」不自动开扫；显式入口才启动)。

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
      const sideLabel = mistakeMove.piece.camp === 'red' ? '红方' : '黑方';
      setRetryFeedback(
        `已在棋盘演示第 ${mistakeMove.ply} 手（${sideLabel}）推荐正着「${notation}」（变着已保存至谱面树，可点击下方「回主谱」继续查看报告）`,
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
    reviewOpeningNameZh,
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
