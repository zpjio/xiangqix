import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MatchClockStore } from '../components/MatchClockStrip';
import {
  CHESS_CLOCK_PRESETS,
  DEFAULT_STUDY_METADATA,
  INITIAL_FEN,
} from '../constants/xiangqiConstants';
import { analyzeFen, engineNewGame } from '../engineBridge';
import { boardFen, boardFenWithHistory, moveToUci, parseUciMove } from '../fenAdapter';
import type { GameReviewRuntime } from '../gameReview';
import { engineBestMove, isTauriRuntime, stopLiveAnalysis } from '../hostEngine';
import {
  analyzeOptsForDifficulty,
  computePlayMoveBudgetMs,
  DEFAULT_FULL_STRENGTH_MOVETIME_MS,
  takebackPlyCount,
  type FullStrengthMoveTimeMs,
} from '../playVsEngine';
import {
  capturePlayWorkspaceSnapshot,
  captureSetupWorkspaceSnapshot,
  type WorkspaceSessionBag,
} from '../state/workspaceSessions';
import { saveStudySnapshot, type StudySnapshot } from '../studySession';
import type {
  ActiveModalId,
  BoardAnnotationSnapshot,
  Camp,
  CheckAttackLine,
  CheckSealEffect,
  ChessClockPresetId,
  DrawRuleStatus,
  EngineInstallStatus,
  EngineSkillTier,
  GameMetadata,
  GameTerminalState,
  HandicapType,
  ImpactEffect,
  MistakeDrillState,
  MoveNag,
  MoveRecord,
  MoveTreeState,
  MultiPVArrow,
  MultiPVLine,
  Piece,
  PlayOpponentMode,
  Position,
  WorkspaceMode,
} from '../types/xiangqi';
import {
  detectTerminal,
  skillTierLabel,
  skillTierToPlayDifficulty,
} from '../utils/gameRecordMapper';
import { PIECE_GLIDE_MS } from '../constants/xiangqiConstants';
import { LIVE_QUALITY_MIN_BEFORE_DEPTH } from '../studyAnalysis';
import {
  appendOrSelectMoveInTree,
  buildMoveTreeFromLinearMoves,
  deleteVariationSubtree,
  getActiveBranchTimeline,
  getMainlineMoves,
  insertPvLineIntoTree,
  mirrorMoveTreeState,
  promoteVariationNode,
  reorderSiblingVariation,
  selectNodeInTree,
  selectPlyInTree,
  serializeMoveTreeToCompact,
  truncateAfterNode,
  updateNodeMetadataInTree,
} from '../utils/moveTree';
import {
  computeDrawRuleStatus,
  createInitialPieces,
  formatChineseMoveNotation,
  getCheckingAttackers,
  getLegalMovesForPiece,
  getPieceAt,
  getSafeLegalMovesForPiece,
  hasAnyLegalMoves,
  isCampInCheck,
  piecesToFen,
  playCheckChimeSound,
  playCheckmateGongSound,
  playInvalidWarningSound,
  playWoodClackSound,
  resolveAutoPlayRuleOutcome,
} from '../utils/xiangqiRules';
import { usePlayClockAndArchive } from './usePlayClockAndArchive';
import { useSetupController } from './useSetupController';

/** 人机对弈：引擎回着过快时至少留一点可读间隔，再播 FLIP 滑移 */
const BOT_REPLY_MIN_PAD_MS = 300;

export interface UseBoardGameplayParams {
  workspace: WorkspaceMode;
  workspaceRef: React.MutableRefObject<WorkspaceMode>;
  setWorkspace: React.Dispatch<React.SetStateAction<WorkspaceMode>>;
  setRightTab: React.Dispatch<React.SetStateAction<'moves' | 'review' | 'opening'>>;
  soundEnabled: boolean;
  activeModal: ActiveModalId;
  engineStatus: EngineInstallStatus;
  engineLabel: string;
  isAnalyzing: boolean;
  setIsAnalyzing: React.Dispatch<React.SetStateAction<boolean>>;
  multiPvData: { lines: MultiPVLine[]; arrows: MultiPVArrow[] };
  analysisFresh: boolean;
  liveAnalysisRef: React.MutableRefObject<{ fen: string; lines: MultiPVLine[] }>;
  pendingQualityRef: React.MutableRefObject<
    Array<{
      fen: string;
      fenBefore?: string;
      ply: number;
      mover: Camp;
      beforeRedCp: number;
      playedUci: string;
      bestUci: string;
    }>
  >;
  pieces: Piece[];
  setPieces: React.Dispatch<React.SetStateAction<Piece[]>>;
  turn: Camp;
  setTurn: React.Dispatch<React.SetStateAction<Camp>>;
  flipped: boolean;
  setFlipped: React.Dispatch<React.SetStateAction<boolean>>;
  mainMoves: MoveRecord[];
  setMainMoves: React.Dispatch<React.SetStateAction<MoveRecord[]>>;
  variationMoves: MoveRecord[] | null;
  setVariationMoves: React.Dispatch<React.SetStateAction<MoveRecord[] | null>>;
  setBranchOriginPly: React.Dispatch<React.SetStateAction<number | null>>;
  currentPly: number;
  setCurrentPly: React.Dispatch<React.SetStateAction<number>>;
  sessionStartPieces: Piece[];
  setSessionStartPieces: React.Dispatch<React.SetStateAction<Piece[]>>;
  sessionStartTurn: Camp;
  setSessionStartTurn: React.Dispatch<React.SetStateAction<Camp>>;
  studyMoveTree: MoveTreeState;
  setStudyMoveTree: React.Dispatch<React.SetStateAction<MoveTreeState>>;
  setStudyResetNonce: React.Dispatch<React.SetStateAction<number>>;
  applyStudyMoveTree: (tree: MoveTreeState, basePieces?: Piece[], baseTurn?: Camp) => void;
  rememberSessionStart: (pieces: Piece[], turn: Camp) => void;
  captureStudy: () => StudySnapshot;
  applyStudySnapshot: (snap: StudySnapshot | null) => void;
  studySnapRef: React.MutableRefObject<StudySnapshot | null>;
  metadata: GameMetadata;
  setMetadata: React.Dispatch<React.SetStateAction<GameMetadata>>;
  activeLibraryGameId: string | null;
  setActiveLibraryGameId: React.Dispatch<React.SetStateAction<string | null>>;
  clockPresetId: ChessClockPresetId;
  setClockPresetId: React.Dispatch<React.SetStateAction<ChessClockPresetId>>;
  clockStoreRef: React.MutableRefObject<MatchClockStore>;
  clockPaused: boolean;
  setClockPaused: React.Dispatch<React.SetStateAction<boolean>>;
  lastClockTickSecRef: React.MutableRefObject<{ camp: Camp; sec: number } | null>;
  resetClocksForPreset: (targetId?: ChessClockPresetId) => void;
  lectureSpoilerMask: boolean;
  setLectureSpoilerMask: React.Dispatch<React.SetStateAction<boolean>>;
  mistakeDrillState: MistakeDrillState | null;
  setMistakeDrillState: React.Dispatch<React.SetStateAction<MistakeDrillState | null>>;
  checkDrillMoveOnBoard: (
    from: Position,
    to: Position,
    notation: string,
  ) => { rejected: boolean; feedback?: string };
  selectedPieceId: string | null;
  setSelectedPieceId: React.Dispatch<React.SetStateAction<string | null>>;
  legalTargets: Position[];
  setLegalTargets: React.Dispatch<React.SetStateAction<Position[]>>;
  hintArrow: MultiPVArrow | null;
  setHintArrow: React.Dispatch<React.SetStateAction<MultiPVArrow | null>>;
  setHoveredArrow: React.Dispatch<React.SetStateAction<MultiPVArrow | null>>;
  setImpactEffect: React.Dispatch<React.SetStateAction<ImpactEffect | null>>;
  isReplaying: boolean;
  setIsReplaying: React.Dispatch<React.SetStateAction<boolean>>;
  terminalOutcome: GameTerminalState | null;
  setTerminalOutcome: React.Dispatch<React.SetStateAction<GameTerminalState | null>>;
  manualTerminalOutcome: GameTerminalState | null;
  setManualTerminalOutcome: React.Dispatch<React.SetStateAction<GameTerminalState | null>>;
  setTerminalDismissed: React.Dispatch<React.SetStateAction<boolean>>;
  botSearchGenRef: React.MutableRefObject<number>;
  isBotThinking: boolean;
  setIsBotThinking: React.Dispatch<React.SetStateAction<boolean>>;
  pendingEngineReplyRef: React.MutableRefObject<boolean>;
  setReviewRuntime: React.Dispatch<React.SetStateAction<GameReviewRuntime | null>>;
  setReviewAccuracy: React.Dispatch<
    React.SetStateAction<{ red: number | null; black: number | null }>
  >;
  cancelActiveGameReview: () => void;
  /** True while whole-game review owns the primary engine. */
  reviewBusy?: boolean;
  setRetryMistakePly: React.Dispatch<React.SetStateAction<number | null>>;
  setRetryTargetMove: React.Dispatch<
    React.SetStateAction<{ from: Position; to: Position; notation: string } | null>
  >;
  setRetryFeedback: React.Dispatch<React.SetStateAction<string | null>>;
  setRetryHintRevealed?: React.Dispatch<React.SetStateAction<boolean>>;
  retryMistakePly: number | null;
  retryTargetMove: { from: Position; to: Position; notation: string } | null;
  flushPendingAutoSave?: () => void;
  setImportBannerMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setStatusMessage: React.Dispatch<React.SetStateAction<string>>;
  refreshLibrary: () => Promise<void>;
  hasBoardAnnotations: boolean;
  setBoardAnnotations: React.Dispatch<React.SetStateAction<BoardAnnotationSnapshot>>;
  playUseOpeningBook?: boolean;
  playFullStrengthMoveTimeMs?: FullStrengthMoveTimeMs;
}

export function useBoardGameplayController(p: UseBoardGameplayParams) {
  const {
    workspace,
    workspaceRef,
    setWorkspace,
    setRightTab,
    soundEnabled,
    activeModal,
    engineStatus,
    engineLabel,
    isAnalyzing,
    setIsAnalyzing,
    multiPvData,
    analysisFresh,
    liveAnalysisRef,
    pendingQualityRef,
    pieces,
    setPieces,
    turn,
    setTurn,
    flipped,
    setFlipped,
    mainMoves,
    setMainMoves,
    variationMoves,
    setVariationMoves,
    setBranchOriginPly,
    currentPly,
    setCurrentPly,
    sessionStartPieces,
    setSessionStartPieces,
    sessionStartTurn,
    setSessionStartTurn,
    studyMoveTree,
    setStudyMoveTree,
    setStudyResetNonce,
    applyStudyMoveTree,
    rememberSessionStart,
    captureStudy,
    applyStudySnapshot,
    studySnapRef,
    metadata,
    setMetadata,
    activeLibraryGameId,
    setActiveLibraryGameId,
    clockPresetId,
    setClockPresetId,
    clockStoreRef,
    clockPaused,
    setClockPaused,
    lastClockTickSecRef,
    resetClocksForPreset,
    lectureSpoilerMask,
    setLectureSpoilerMask,
    mistakeDrillState,
    setMistakeDrillState,
    checkDrillMoveOnBoard,
    selectedPieceId,
    setSelectedPieceId,
    legalTargets,
    setLegalTargets,
    hintArrow,
    setHintArrow,
    setHoveredArrow,
    setImpactEffect,
    isReplaying,
    setIsReplaying,
    terminalOutcome,
    setTerminalOutcome,
    manualTerminalOutcome,
    setManualTerminalOutcome,
    setTerminalDismissed,
    botSearchGenRef,
    isBotThinking,
    setIsBotThinking,
    pendingEngineReplyRef,
    setReviewRuntime,
    setReviewAccuracy,
    cancelActiveGameReview,
    reviewBusy = false,
    setRetryMistakePly,
    setRetryTargetMove,
    setRetryFeedback,
    setRetryHintRevealed,
    retryMistakePly,
    retryTargetMove,
    flushPendingAutoSave,
    setImportBannerMessage,
    setStatusMessage,
    refreshLibrary,
    hasBoardAnnotations,
    setBoardAnnotations,
    playUseOpeningBook = true,
    playFullStrengthMoveTimeMs = DEFAULT_FULL_STRENGTH_MOVETIME_MS,
  } = p;

  const playUseOpeningBookRef = useRef<boolean>(playUseOpeningBook);
  playUseOpeningBookRef.current = playUseOpeningBook;
  const playFullStrengthMoveTimeMsRef = useRef<FullStrengthMoveTimeMs>(playFullStrengthMoveTimeMs);
  playFullStrengthMoveTimeMsRef.current = playFullStrengthMoveTimeMs;

  const sessionsRef = useRef<WorkspaceSessionBag>({ play: null, setup: null });

  const [playOpponentMode, setPlayOpponentMode] = useState<PlayOpponentMode>('ai');
  const [playHumanCamp, setPlayHumanCamp] = useState<Camp>('red');
  const [handicap, setHandicap] = useState<HandicapType>('even');
  const [skillTier, setSkillTier] = useState<EngineSkillTier>('strategist');
  const [playCustomPosition, setPlayCustomPosition] = useState<{
    pieces: Piece[];
    turn: Camp;
  } | null>(null);
  const playCustomPositionRef = useRef<{ pieces: Piece[]; turn: Camp } | null>(null);
  const updatePlayCustomPosition = useCallback(
    (next: { pieces: Piece[]; turn: Camp } | null) => {
      playCustomPositionRef.current = next;
      setPlayCustomPosition(next);
    },
    [],
  );
  const savedPlayHistoryKeyRef = useRef<string | null>(null);
  const [dismissedDrawClaimKey, setDismissedDrawClaimKey] = useState<string | null>(null);
  const [playActionNotice, setPlayActionNotice] = useState<string | null>(null);
  const [isEvaluatingDraw, setIsEvaluatingDraw] = useState(false);
  const [checkAttackLines, setCheckAttackLines] = useState<CheckAttackLine[]>([]);
  const [checkSealEffect, setCheckSealEffect] = useState<CheckSealEffect | null>(null);
  const [illegalCheckCamp, setIllegalCheckCamp] = useState<Camp | null>(null);
  const [illegalMoveWarning, setIllegalMoveWarning] = useState<string | null>(null);

  const cancelBotThinking = useCallback(() => {
    const wasBotActive = pendingEngineReplyRef.current || isBotThinking;
    botSearchGenRef.current += 1;
    pendingEngineReplyRef.current = false;
    setIsBotThinking(false);
    setIsEvaluatingDraw(false);
    if (wasBotActive && isTauriRuntime()) {
      void stopLiveAnalysis();
    }
  }, [botSearchGenRef, isBotThinking, pendingEngineReplyRef, setIsBotThinking]);

  const setup = useSetupController({
    workspace,
    soundEnabled,
    pieces,
    setPieces,
    metadata,
    flipped,
    playOpponentMode,
    playHumanCamp,
    sessionsRef,
    updatePlayCustomPosition,
    studySnapRef,
    applyStudySnapshot,
    cancelActiveGameReview,
    setWorkspace,
    setRightTab,
    setIsReplaying,
    setSelectedPieceId,
    setLegalTargets,
    setHintArrow,
    setHoveredArrow,
    setRetryMistakePly,
    setRetryFeedback,
    setCheckSealEffect,
    setIllegalMoveWarning,
    setTerminalOutcome,
    setManualTerminalOutcome,
    setTerminalDismissed,
    setDismissedDrawClaimKey,
    setPlayActionNotice,
    setIsAnalyzing,
    setReviewRuntime,
    setReviewAccuracy,
    setSessionStartPieces,
    setSessionStartTurn,
    setMainMoves,
    setVariationMoves,
    setBranchOriginPly,
    setCurrentPly,
    setTurn,
    setFlipped,
    resetClocksForPreset,
    cancelBotThinking,
    pendingEngineReplyRef,
    setStatusMessage,
  });

  useEffect(() => {
    if (!checkSealEffect) return;
    const timer = window.setTimeout(() => setCheckSealEffect(null), 1300);
    return () => window.clearTimeout(timer);
  }, [checkSealEffect]);

  useEffect(() => {
    if (!illegalMoveWarning) return;
    const timer = window.setTimeout(() => setIllegalMoveWarning(null), 3000);
    return () => window.clearTimeout(timer);
  }, [illegalMoveWarning]);

  useEffect(() => {
    if (!illegalCheckCamp) return;
    const timer = window.setTimeout(() => setIllegalCheckCamp(null), 450);
    return () => window.clearTimeout(timer);
  }, [illegalCheckCamp]);

  const getPlaySetupConfig = useCallback(
    (
      mode: PlayOpponentMode,
      humanCamp: Camp,
      targetHandicap: HandicapType,
      customPosOverride?: { pieces: Piece[]; turn: Camp } | null,
    ) => {
      const aiCamp: Camp | null =
        mode === 'ai' ? (humanCamp === 'red' ? 'black' : 'red') : null;
      const concededBy: Camp = mode === 'ai' && humanCamp === 'black' ? 'red' : 'black';
      const customPos =
        customPosOverride !== undefined ? customPosOverride : playCustomPositionRef.current;
      if (customPos) {
        return {
          aiCamp,
          concededBy,
          baseTurn: customPos.turn,
          createBasePieces: () => customPos.pieces.map((pc) => ({ ...pc })),
          isCustom: true,
        };
      }
      const baseTurn: Camp = targetHandicap === 'move-first' ? 'black' : 'red';
      return {
        aiCamp,
        concededBy,
        baseTurn,
        createBasePieces: () => createInitialPieces(targetHandicap, concededBy),
        isCustom: false,
      };
    },
    [],
  );

  const activeClockPreset = useMemo(
    () => CHESS_CLOCK_PRESETS.find((pr) => pr.id === clockPresetId) || CHESS_CLOCK_PRESETS[0],
    [clockPresetId],
  );
  const activeMovesList = variationMoves || mainMoves;
  const effectiveTerminal = manualTerminalOutcome || terminalOutcome;

  useEffect(() => {
    if (workspace === 'setup') {
      setTerminalOutcome(null);
      return;
    }
    setTerminalOutcome(detectTerminal(pieces, turn));
  }, [workspace, pieces, turn, setTerminalOutcome]);

  const drawRuleStatus = useMemo<DrawRuleStatus | null>(() => {
    if (workspace === 'setup') return null;
    const playCfg =
      workspace === 'play'
        ? getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap)
        : null;
    const basePiecesForDraw = playCfg ? playCfg.createBasePieces() : sessionStartPieces;
    const baseTurnForDraw: Camp = playCfg ? playCfg.baseTurn : sessionStartTurn;
    return computeDrawRuleStatus(basePiecesForDraw, baseTurnForDraw, activeMovesList, currentPly);
  }, [
    workspace,
    getPlaySetupConfig,
    playOpponentMode,
    playHumanCamp,
    handicap,
    playCustomPosition,
    sessionStartPieces,
    sessionStartTurn,
    activeMovesList,
    currentPly,
  ]);

  const drawClaimPrompt = useMemo(() => {
    if (!drawRuleStatus || effectiveTerminal || workspace === 'setup') return null;
    if (drawRuleStatus.perpetualCheckCamp && workspace !== 'play') {
      const claimKey = `${workspace}-${currentPly}-perpetual-check`;
      if (dismissedDrawClaimKey === claimKey) return null;
      const offenderLabel = drawRuleStatus.perpetualCheckCamp === 'red' ? '红方' : '黑方';
      return {
        claimKey,
        kind: 'perpetual-check' as const,
        isViolationAlert: true,
        label: `单方长将禁止 · ${offenderLabel}须变着`,
        detail: `三次重复循环内${offenderLabel}每步连续将军，按棋规不变判负（请勿按和棋结算）`,
      };
    }
    if (drawRuleStatus.canClaimRepetitionDraw) {
      const claimKey = `${workspace}-${currentPly}-repetition`;
      if (dismissedDrawClaimKey === claimKey) return null;
      return {
        claimKey,
        kind: 'repetition' as const,
        isViolationAlert: false,
        label: '三次重复局面 · 可判和',
        detail: `当前相同局面已累计出现 ${drawRuleStatus.repetitionCount} 次（非单方长将）`,
      };
    }
    if (drawRuleStatus.canClaim60MoveDraw) {
      const claimKey = `${workspace}-${currentPly}-60moves`;
      if (dismissedDrawClaimKey === claimKey) return null;
      return {
        claimKey,
        kind: '60moves' as const,
        isViolationAlert: false,
        label: '60 回合无吃子 · 可判和',
        detail: `已连续 ${drawRuleStatus.noCaptureRounds} 回合无吃子（已扣除将军手数），达到自然限着`,
      };
    }
    if (drawRuleStatus.canClaimInsufficientDraw) {
      const claimKey = `${workspace}-${currentPly}-insufficient`;
      if (dismissedDrawClaimKey === claimKey) return null;
      return {
        claimKey,
        kind: 'insufficient' as const,
        isViolationAlert: false,
        label: '双方无进攻子力 · 死和',
        detail: '场上均无车马炮兵卒，按象棋规例可一键判和',
      };
    }
    return null;
  }, [drawRuleStatus, effectiveTerminal, workspace, currentPly, dismissedDrawClaimKey]);

  // Switch workspace while isolating & preserving study / play / setup snapshots
  const handleSwitchWorkspace = useCallback(
    (nextWs: WorkspaceMode) => {
      if (nextWs === workspace) return;

      if (workspace === 'study') {
        flushPendingAutoSave?.();
        if (reviewBusy) {
          cancelActiveGameReview();
        }
        const snap = captureStudy();
        studySnapRef.current = snap;
        saveStudySnapshot(snap);
      } else if (workspace === 'play') {
        cancelBotThinking();
        sessionsRef.current.play = capturePlayWorkspaceSnapshot({
          pieces,
          sessionStartPieces,
          sessionStartTurn,
          turn,
          mainMoves,
          currentPly,
          flipped,
          redClockMs: clockStoreRef.current.getMs('red'),
          blackClockMs: clockStoreRef.current.getMs('black'),
          clockPaused,
          terminalOutcome,
          manualTerminalOutcome,
          dismissedDrawClaimKey,
          playActionNotice,
          savedHistoryKey: savedPlayHistoryKeyRef.current,
        });
        setClockPaused(true);
        if (mainMoves.length > 0 && !effectiveTerminal) {
          setStatusMessage('实战对局已挂起 · 切回「实战对弈」可原样继续');
        }
      } else if (workspace === 'setup') {
        sessionsRef.current.setup = captureSetupWorkspaceSnapshot({
          pieces,
          setupTurn: setup.setupTurn,
          setupSelectedTemplate: setup.setupSelectedTemplate,
        });
      }

      setWorkspace(nextWs);
      setIsReplaying(false);
      setSelectedPieceId(null);
      setHintArrow(null);
      setHoveredArrow(null);
      setRetryMistakePly(null);
      setRetryTargetMove(null);
      setRetryFeedback(null);
      setRetryHintRevealed?.(false);
      setMistakeDrillState(null);
      setCheckSealEffect(null);
      setCheckAttackLines([]);
      setIllegalMoveWarning(null);

      if (nextWs === 'study') {
        setTerminalOutcome(null);
        setManualTerminalOutcome(null);
        setTerminalDismissed(false);
        setDismissedDrawClaimKey(null);
        setPlayActionNotice(null);
        applyStudySnapshot(studySnapRef.current);
        setIsAnalyzing(false);
      } else if (nextWs === 'play') {
        const savedPlay = sessionsRef.current.play;
        if (savedPlay?.initialized) {
          setPieces(savedPlay.pieces.map((pc) => ({ ...pc })));
          setSessionStartPieces(savedPlay.sessionStartPieces.map((pc) => ({ ...pc })));
          setSessionStartTurn(savedPlay.sessionStartTurn);
          setMainMoves(
            savedPlay.mainMoves.map((m) => ({
              ...m,
              piecesSnapshot: m.piecesSnapshot.map((pc) => ({ ...pc })),
            })),
          );
          setVariationMoves(null);
          setCurrentPly(savedPlay.currentPly);
          setTurn(savedPlay.turn);
          setFlipped(savedPlay.flipped);
          clockStoreRef.current.setBoth(savedPlay.redClockMs, savedPlay.blackClockMs);
          setClockPaused(savedPlay.wasManuallyPaused);
          setTerminalOutcome(savedPlay.terminalOutcome);
          setManualTerminalOutcome(savedPlay.manualTerminalOutcome);
          setTerminalDismissed(false);
          setDismissedDrawClaimKey(savedPlay.dismissedDrawClaimKey);
          setPlayActionNotice(savedPlay.playActionNotice);
          savedPlayHistoryKeyRef.current = savedPlay.savedHistoryKey;
          setIsAnalyzing(false);
          const cfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap);
          const hasEnded = Boolean(savedPlay.manualTerminalOutcome || savedPlay.terminalOutcome);
          pendingEngineReplyRef.current =
            !hasEnded && !!cfg.aiCamp && savedPlay.turn === cfg.aiCamp;
          if (savedPlay.mainMoves.length > 0 && !hasEnded) {
            setStatusMessage('已恢复挂起的实战对局');
          }
        } else {
          updatePlayCustomPosition(null);
          resetClocksForPreset();
          const cfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap, null);
          const initP = cfg.createBasePieces();
          setSessionStartPieces(initP.map((pc) => ({ ...pc })));
          setSessionStartTurn(cfg.baseTurn);
          setPieces(initP);
          setMainMoves([]);
          setVariationMoves(null);
          setCurrentPly(0);
          setTurn(cfg.baseTurn);
          setFlipped(playOpponentMode === 'ai' && playHumanCamp === 'black');
          setIsAnalyzing(false);
          cancelBotThinking();
          setTerminalOutcome(null);
          setManualTerminalOutcome(null);
          setTerminalDismissed(false);
          setDismissedDrawClaimKey(null);
          setPlayActionNotice(null);
          savedPlayHistoryKeyRef.current = null;
          pendingEngineReplyRef.current = !!cfg.aiCamp && cfg.baseTurn === cfg.aiCamp;
        }
      } else if (nextWs === 'setup') {
        const savedSetup = sessionsRef.current.setup;
        if (savedSetup?.initialized) {
          setPieces(savedSetup.pieces.map((pc) => ({ ...pc })));
          setup.setSetupTurn(savedSetup.setupTurn);
          setup.setSetupSelectedTemplate(savedSetup.setupSelectedTemplate);
        } else {
          setup.setSetupTurn(turn);
        }
        setup.setSetupPlacementError(null);
        setMainMoves([]);
        setVariationMoves(null);
        setCurrentPly(0);
        setIsAnalyzing(false);
        setTerminalOutcome(null);
        setManualTerminalOutcome(null);
        setDismissedDrawClaimKey(null);
        setPlayActionNotice(null);
      }
    },
    [
      workspace,
      cancelActiveGameReview,
      captureStudy,
      studySnapRef,
      cancelBotThinking,
      pendingEngineReplyRef,
      pieces,
      sessionStartPieces,
      sessionStartTurn,
      turn,
      mainMoves,
      currentPly,
      flipped,
      clockStoreRef,
      clockPaused,
      setClockPaused,
      terminalOutcome,
      manualTerminalOutcome,
      dismissedDrawClaimKey,
      playActionNotice,
      effectiveTerminal,
      setStatusMessage,
      setup,
      setWorkspace,
      setIsReplaying,
      setSelectedPieceId,
      setHintArrow,
      setHoveredArrow,
      setRetryMistakePly,
      setRetryFeedback,
      setMistakeDrillState,
      setCheckAttackLines,
      setCheckSealEffect,
      setIllegalMoveWarning,
      setTerminalOutcome,
      setManualTerminalOutcome,
      setTerminalDismissed,
      applyStudySnapshot,
      setIsAnalyzing,
      setReviewRuntime,
      setPieces,
      setSessionStartPieces,
      setSessionStartTurn,
      setMainMoves,
      setVariationMoves,
      setCurrentPly,
      setTurn,
      setFlipped,
      getPlaySetupConfig,
      playOpponentMode,
      playHumanCamp,
      handicap,
      updatePlayCustomPosition,
      resetClocksForPreset,
    ],
  );

  const handleStartPlayGame = useCallback(
    (
      newMode: PlayOpponentMode,
      newHumanCamp: Camp,
      newHandicap: HandicapType,
      newTier: EngineSkillTier,
      clearCustom = false,
    ) => {
      cancelActiveGameReview();
      cancelBotThinking();
      // Best-effort early reset; AI-first races are also covered by newGame on ply-0 search.
      void engineNewGame();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      setPlayOpponentMode(newMode);
      setPlayHumanCamp(newHumanCamp);
      setHandicap(newHandicap);
      setSkillTier(newTier);
      const customOverride = clearCustom ? null : undefined;
      if (clearCustom) updatePlayCustomPosition(null);
      const cfg = getPlaySetupConfig(newMode, newHumanCamp, newHandicap, customOverride);
      const initP = cfg.createBasePieces();
      sessionsRef.current.play = null;
      setSessionStartPieces(initP.map((pc) => ({ ...pc })));
      setSessionStartTurn(cfg.baseTurn);
      setPieces(initP);
      setMainMoves([]);
      setVariationMoves(null);
      setCurrentPly(0);
      setTurn(cfg.baseTurn);
      setFlipped(newMode === 'ai' && newHumanCamp === 'black');
      setHintArrow(null);
      setCheckSealEffect(null);
      setCheckAttackLines([]);
      setIllegalMoveWarning(null);
      savedPlayHistoryKeyRef.current = null;
      pendingEngineReplyRef.current = !!cfg.aiCamp && cfg.baseTurn === cfg.aiCamp;
      setTerminalOutcome(null);
      setTerminalDismissed(false);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      setPlayActionNotice(null);
      resetClocksForPreset();
    },
    [
      cancelActiveGameReview,
      cancelBotThinking,
      setReviewRuntime,
      setReviewAccuracy,
      updatePlayCustomPosition,
      getPlaySetupConfig,
      setSessionStartPieces,
      setSessionStartTurn,
      setPieces,
      setMainMoves,
      setVariationMoves,
      setCurrentPly,
      setTurn,
      setFlipped,
      setHintArrow,
      pendingEngineReplyRef,
      setTerminalOutcome,
      setTerminalDismissed,
      setManualTerminalOutcome,
      resetClocksForPreset,
    ],
  );

  const publishTone = useCallback(
    (board: Piece[], sideToMove: Camp, suppressCheckTone = false) => {
      const terminal = detectTerminal(board, sideToMove);
      setTerminalOutcome(terminal);
      setTerminalDismissed(false);
      const checked = isCampInCheck(board, sideToMove);
      if (checked) {
        setCheckAttackLines(getCheckingAttackers(board, sideToMove));
        if (!suppressCheckTone) {
          setCheckSealEffect({ id: Date.now(), camp: sideToMove });
        } else {
          setCheckSealEffect(null);
        }
      } else {
        setCheckAttackLines([]);
        setCheckSealEffect(null);
      }
      if (terminal) playCheckmateGongSound(soundEnabled);
      else if (checked && !suppressCheckTone) playCheckChimeSound(soundEnabled);
      return terminal;
    },
    [soundEnabled, setTerminalOutcome, setTerminalDismissed],
  );

  const requestEngineReply = useCallback(
    (boardPieces: Piece[], afterPly: number, recordsBeforeBot?: MoveRecord[], botCamp: Camp = 'black') => {
      if (detectTerminal(boardPieces, botCamp)) {
        publishTone(boardPieces, botCamp);
        return;
      }
      const gen = ++botSearchGenRef.current;
      setIsBotThinking(true);
      const thinkStartedAt = Date.now();
      void (async () => {
        try {
          const diffId = skillTierToPlayDifficulty(skillTier);
          const clockEnabled = clockPresetId !== 'none';
          const movetimeOverrideMs = computePlayMoveBudgetMs({
            difficultyId: diffId,
            fullStrengthMoveTimeMs: playFullStrengthMoveTimeMsRef.current,
            clockEnabled,
            botRemainMs: clockEnabled ? clockStoreRef.current.getMs(botCamp) : null,
            incrementMs: activeClockPreset.incrementMs,
          });
          const diffOpts = analyzeOptsForDifficulty(diffId, {
            // Opening book toggle lives inside Full Power ("全力"); regular tiers always use OwnBook.
            useOpeningBook: diffId === 'master' ? playUseOpeningBookRef.current : true,
            movetimeOverrideMs,
          });
          const fen = boardFenWithHistory(
            boardPieces,
            botCamp,
            recordsBeforeBot ?? [],
            afterPly,
            sessionStartTurn,
          );
          const best = await engineBestMove({
            fen,
            multipv: diffOpts.multipv,
            thinktype: diffOpts.thinktype,
            thinktimeSec: diffOpts.thinktimeSec,
            thinkdepth: diffOpts.thinkdepth,
            movetimeMs: diffOpts.movetimeMs,
            skillLevel: diffOpts.skillLevel,
            limitStrength: diffOpts.limitStrength,
            uciElo: diffOpts.uciElo,
            ownBook: diffOpts.ownBook,
            bookVariety: diffOpts.bookVariety,
            // AI 先手时 start 里的 void engineNewGame 可能尚未完成；ply 0 搜索前强制复位 TT。
            newGame: afterPly === 0,
          });
          if (gen !== botSearchGenRef.current) return;
          const parsed = best ? parseUciMove(best) : null;
          let applied = false;
          let illegalEngineMove = false;
          if (parsed) {
            const botPiece = getPieceAt(boardPieces, parsed.from.row, parsed.from.col);
            if (botPiece && botPiece.camp === botCamp) {
              const legal = getSafeLegalMovesForPiece(botPiece, boardPieces);
              const isLegal = legal.some(
                (sq) => sq.row === parsed.to.row && sq.col === parsed.to.col,
              );
              if (!isLegal) {
                illegalEngineMove = true;
              } else {
              const botCap = getPieceAt(boardPieces, parsed.to.row, parsed.to.col);
              const afterBot = boardPieces
                .filter((pc) => !(pc.row === parsed.to.row && pc.col === parsed.to.col))
                .map((pc) =>
                  pc.id === botPiece.id ? { ...pc, row: parsed.to.row, col: parsed.to.col } : pc,
                );
              const nextTurnAfterBot: Camp = botCamp === 'red' ? 'black' : 'red';
              const botNotation = formatChineseMoveNotation(
                botPiece,
                parsed.from,
                parsed.to,
                boardPieces,
              );
              const botInCheck = isCampInCheck(afterBot, nextTurnAfterBot) !== null;
              const botRec: MoveRecord = {
                ply: afterPly + 1,
                piece: { ...botPiece },
                from: parsed.from,
                to: parsed.to,
                captured: botCap ? { ...botCap } : undefined,
                notation: botNotation,
                inCheck: botInCheck,
                piecesSnapshot: afterBot,
              };

              // 引擎回着过快时补一点可读间隔，再落子播 FLIP 滑移
              const padMs = Math.max(0, BOT_REPLY_MIN_PAD_MS - (Date.now() - thinkStartedAt));
              if (padMs > 0) {
                await new Promise<void>((resolve) => {
                  window.setTimeout(resolve, padMs);
                });
              }
              if (gen !== botSearchGenRef.current) return;

              const impactId = Date.now();
              setImpactEffect({
                id: impactId,
                row: parsed.to.row,
                col: parsed.to.col,
                camp: botCamp,
                isCapture: !!botCap,
              });
              setPieces(afterBot);
              // 落子音对齐 FLIP 滑移落地，避免「瞬移+早响」
              window.setTimeout(() => {
                if (gen !== botSearchGenRef.current) return;
                playWoodClackSound(!!botCap, parsed.to.row, parsed.to.col, soundEnabled);
              }, PIECE_GLIDE_MS);

              const recordsAfterBot = [...(recordsBeforeBot || []).slice(0, afterPly), botRec];
              let botAutoOutcome: GameTerminalState | null = null;
              if (workspaceRef.current === 'play' && !detectTerminal(afterBot, nextTurnAfterBot)) {
                const playCfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap);
                botAutoOutcome = resolveAutoPlayRuleOutcome(
                  computeDrawRuleStatus(
                    playCfg.createBasePieces(),
                    playCfg.baseTurn,
                    recordsAfterBot,
                    recordsAfterBot.length,
                  ),
                );
              }
              const botTerminal = publishTone(afterBot, nextTurnAfterBot, Boolean(botAutoOutcome));
              setMainMoves(recordsAfterBot);
              setCurrentPly(afterPly + 1);
              setTurn(nextTurnAfterBot);
              applied = true;
              if (botAutoOutcome) {
                playCheckmateGongSound(soundEnabled);
                setTerminalDismissed(false);
                setManualTerminalOutcome(botAutoOutcome);
              } else if (
                activeClockPreset.incrementMs > 0 &&
                afterPly > 0 &&
                workspaceRef.current === 'play' &&
                !botTerminal
              ) {
                clockStoreRef.current.addCampMs(botCamp, activeClockPreset.incrementMs);
              }
              }
            }
          }
          if (!applied) {
            // Keep the board on the human's last move; restore side-to-move so play is not soft-locked.
            const humanCamp: Camp = botCamp === 'red' ? 'black' : 'red';
            setTurn(humanCamp);
            if (!isTauriRuntime()) {
              setStatusMessage('浏览器预览无法人机对弈 · 请使用桌面客户端');
            } else if (!best) {
              setStatusMessage('引擎未返回着法，已交还行棋权（可悔棋或继续走子）');
            } else if (!parsed) {
              setStatusMessage(`引擎着法无法解析（${best}），已交还行棋权`);
            } else if (illegalEngineMove) {
              setStatusMessage(`引擎着法不合法（${best}），已交还行棋权`);
            } else {
              setStatusMessage('引擎着法与当前局面不符，已交还行棋权');
            }
          }
        } catch (e) {
          if (gen === botSearchGenRef.current) {
            const humanCamp: Camp = botCamp === 'red' ? 'black' : 'red';
            setTurn(humanCamp);
            setStatusMessage(String(e).replace(/^Error:\s*/, '') || '引擎应手失败，已交还行棋权');
          }
        } finally {
          if (gen === botSearchGenRef.current) {
            setIsBotThinking(false);
            setPlayActionNotice((prev) => (prev === '已请求电脑立即落子…' ? null : prev));
          }
        }
      })();
    },
    [
      skillTier,
      clockPresetId,
      soundEnabled,
      publishTone,
      botSearchGenRef,
      setIsBotThinking,
      setPieces,
      setImpactEffect,
      workspaceRef,
      getPlaySetupConfig,
      playOpponentMode,
      playHumanCamp,
      handicap,
      sessionStartTurn,
      setMainMoves,
      setCurrentPly,
      setTurn,
      setTerminalDismissed,
      setManualTerminalOutcome,
      activeClockPreset.incrementMs,
      clockPaused,
      setClockPaused,
      clockStoreRef,
      setStatusMessage,
    ],
  );

  useEffect(() => {
    if (!pendingEngineReplyRef.current || workspace !== 'play') return;
    const botCampForWs = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap).aiCamp;
    if (botCampForWs === null) {
      pendingEngineReplyRef.current = false;
      return;
    }
    if (turn !== botCampForWs || isBotThinking) return;
    if (detectTerminal(pieces, turn)) {
      pendingEngineReplyRef.current = false;
      return;
    }
    pendingEngineReplyRef.current = false;
    requestEngineReply(pieces, currentPly, mainMoves, botCampForWs);
  }, [
    turn,
    isBotThinking,
    currentPly,
    mainMoves,
    pieces,
    requestEngineReply,
    workspace,
    getPlaySetupConfig,
    playOpponentMode,
    playHumanCamp,
    handicap,
    pendingEngineReplyRef,
  ]);

  const executeMoveOnBoard = useCallback(
    (from: Position, to: Position, opts?: { viaDrag?: boolean }) => {
      const moving = getPieceAt(pieces, from.row, from.col);
      if (!moving || moving.camp !== turn) return;

      const legal = getSafeLegalMovesForPiece(moving, pieces);
      if (!legal.some((sq) => sq.row === to.row && sq.col === to.col)) {
        setIllegalCheckCamp(moving.camp);
        setIllegalMoveWarning('这步棋不合法');
        playInvalidWarningSound(soundEnabled);
        setSelectedPieceId(null);
        setLegalTargets([]);
        return;
      }

      const captured = getPieceAt(pieces, to.row, to.col);
      const notation = formatChineseMoveNotation(moving, from, to, pieces);

      const nextPieces = pieces
        .filter((pc) => !(pc.row === to.row && pc.col === to.col))
        .map((pc) => (pc.id === moving.id ? { ...pc, row: to.row, col: to.col } : pc));
      const nextSide: Camp = moving.camp === 'red' ? 'black' : 'red';
      const inCheck = isCampInCheck(nextPieces, nextSide) !== null;

      const nextPly = currentPly + 1;
      const newRecord: MoveRecord = {
        ply: nextPly,
        piece: { ...moving },
        from,
        to,
        captured: captured ? { ...captured } : undefined,
        notation,
        inCheck,
        piecesSnapshot: nextPieces.map((pc) => ({ ...pc })),
      };

      const drillRes = checkDrillMoveOnBoard(from, to, notation);
      if (drillRes.rejected) {
        if (drillRes.feedback) {
          setIllegalMoveWarning(drillRes.feedback);
          setStatusMessage(drillRes.feedback);
        }
        return;
      }
      if (drillRes.feedback) {
        setStatusMessage(drillRes.feedback);
      }

      let wasSolvedRetry = false;
      if (workspace === 'study' && retryMistakePly !== null && retryTargetMove) {
        const isRightMove =
          from.row === retryTargetMove.from.row &&
          from.col === retryTargetMove.from.col &&
          to.row === retryTargetMove.to.row &&
          to.col === retryTargetMove.to.col;
        if (!isRightMove) {
          playInvalidWarningSound(soundEnabled);
          setSelectedPieceId(null);
          setLegalTargets([]);
          setRetryFeedback(
            `「${notation}」并非最佳正着，请再想想（或点击上方「查看提示」获取灵感）`,
          );
          return;
        }
        wasSolvedRetry = true;
        setRetryFeedback(`正解！走出「${notation}」成功化解危机，局势重回稳固！`);
        setRetryMistakePly(null);
        setRetryTargetMove(null);
        setRetryHintRevealed?.(false);
      }

      {
        const { fen: liveF, lines: liveLines } = liveAnalysisRef.current;
        const preFen = boardFenWithHistory(pieces, turn, mainMoves, currentPly, sessionStartTurn);
        const top =
          liveF === preFen
            ? (liveLines.find((l) => l.multipv === 1) ?? liveLines[0])
            : undefined;
        if (top && (top.depth >= LIVE_QUALITY_MIN_BEFORE_DEPTH || top.mate !== undefined)) {
          const beforeRedCp =
            typeof top.mate === 'number'
              ? top.mate > 0
                ? 100_000 - Math.max(1, Math.abs(top.mate))
                : -(100_000 - Math.max(1, Math.abs(top.mate)))
              : Math.round(top.scoreCp * 100);
          const entry = {
            fen: boardFenWithHistory(
              nextPieces,
              nextSide,
              [...mainMoves.slice(0, currentPly), newRecord],
              nextPly,
              sessionStartTurn,
            ),
            fenBefore: preFen,
            ply: nextPly,
            mover: moving.camp,
            beforeRedCp,
            playedUci: moveToUci(from, to),
            bestUci: moveToUci(top.firstMove.from, top.firstMove.to),
          };
          // Keep prior plies queued so rapid moves don't drop annotations.
          pendingQualityRef.current = [
            ...pendingQualityRef.current.filter((p) => p.ply !== nextPly),
            entry,
          ];
        }
      }

      setImpactEffect({
        id: Date.now(),
        row: to.row,
        col: to.col,
        camp: moving.camp,
        isCapture: !!captured,
      });
      // 拖拽落子时棋子已在目标位，立刻响；点选走子对齐 FLIP 滑移落地
      if (opts?.viaDrag) {
        playWoodClackSound(!!captured, to.row, to.col, soundEnabled);
      } else {
        window.setTimeout(() => {
          playWoodClackSound(!!captured, to.row, to.col, soundEnabled);
        }, PIECE_GLIDE_MS);
      }

      setSelectedPieceId(null);
      setLegalTargets([]);
      setHintArrow(null);
      setPlayActionNotice(null);
      setIsEvaluatingDraw(false);
      setIllegalMoveWarning(null);
      let playerAutoOutcome: GameTerminalState | null = null;
      const playCfgPre =
        workspace === 'play'
          ? getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap)
          : null;
      const playRecordsPre =
        workspace === 'play' ? [...mainMoves.slice(0, currentPly), newRecord] : null;
      if (playCfgPre && playRecordsPre && !detectTerminal(nextPieces, nextSide)) {
        playerAutoOutcome = resolveAutoPlayRuleOutcome(
          computeDrawRuleStatus(
            playCfgPre.createBasePieces(),
            playCfgPre.baseTurn,
            playRecordsPre,
            playRecordsPre.length,
          ),
        );
      }
      const terminal = publishTone(nextPieces, nextSide, Boolean(playerAutoOutcome));

      let recordsAfterPlayerMove: MoveRecord[];
      if (workspace === 'study') {
        if (terminal && metadata.result === '进行中') {
          setMetadata((prev) => ({
            ...prev,
            result:
              terminal.winner === 'red' ? '红胜' : terminal.winner === 'black' ? '黑胜' : '和棋',
          }));
        }
        const appended = appendOrSelectMoveInTree(studyMoveTree, newRecord);
        const tlAfter = getActiveBranchTimeline(appended.tree);
        if (!wasSolvedRetry && !appended.isExistingChild && !tlAfter.isVariationActive) {
          cancelActiveGameReview();
          setReviewRuntime(null);
          setReviewAccuracy({ red: null, black: null });
        }
        applyStudyMoveTree(appended.tree);
        recordsAfterPlayerMove = tlAfter.timelineMoves;
      } else {
        setPieces(nextPieces);
        setTurn(nextSide);
        setCurrentPly(nextPly);
        const nextMain = playRecordsPre ?? [...mainMoves.slice(0, currentPly), newRecord];
        setMainMoves(nextMain);
        recordsAfterPlayerMove = nextMain;
      }

      if (workspace === 'play') {
        const playCfg = playCfgPre!;
        if (!terminal) {
          if (playerAutoOutcome) {
            playCheckmateGongSound(soundEnabled);
            setTerminalDismissed(false);
            setManualTerminalOutcome(playerAutoOutcome);
            return;
          }
          if (clockPaused) {
            setClockPaused(false);
          }
          if (activeClockPreset.incrementMs > 0 && currentPly > 0) {
            clockStoreRef.current.addCampMs(moving.camp, activeClockPreset.incrementMs);
          }
          if (playCfg.aiCamp && nextSide === playCfg.aiCamp) {
            requestEngineReply(nextPieces, nextPly, recordsAfterPlayerMove, playCfg.aiCamp);
          }
        }
      }
    },
    [
      pieces,
      turn,
      currentPly,
      soundEnabled,
      checkDrillMoveOnBoard,
      liveAnalysisRef,
      pendingQualityRef,
      setImpactEffect,
      setSelectedPieceId,
      setLegalTargets,
      setHintArrow,
      publishTone,
      retryMistakePly,
      retryTargetMove,
      setRetryFeedback,
      setRetryMistakePly,
      setRetryTargetMove,
      workspace,
      metadata.result,
      setMetadata,
      studyMoveTree,
      cancelActiveGameReview,
      setReviewRuntime,
      setReviewAccuracy,
      applyStudyMoveTree,
      setPieces,
      setTurn,
      setCurrentPly,
      mainMoves,
      currentPly,
      sessionStartTurn,
      setMainMoves,
      getPlaySetupConfig,
      playOpponentMode,
      playHumanCamp,
      handicap,
      setTerminalDismissed,
      setManualTerminalOutcome,
      activeClockPreset.incrementMs,
      clockPaused,
      setClockPaused,
      clockStoreRef,
      requestEngineReply,
      setStatusMessage,
    ],
  );

  const handleJumpPly = useCallback(
    (targetPly: number, useVariation?: boolean) => {
      if (workspace === 'play' && !effectiveTerminal) return;
      const onVariation =
        useVariation === true ? true : useVariation === false ? false : !!variationMoves;
      cancelBotThinking();
      setSelectedPieceId(null);
      setHintArrow(null);
      setRetryMistakePly(null);
      setRetryTargetMove(null);
      setRetryHintRevealed?.(false);
      if (workspace !== 'play') {
        setManualTerminalOutcome(null);
      }
      setDismissedDrawClaimKey(null);

      if (workspace === 'study') {
        setTerminalDismissed(false);
        const nextTree = selectPlyInTree(studyMoveTree, targetPly, !onVariation);
        applyStudyMoveTree(nextTree);
        return;
      }

      if (!onVariation && variationMoves) {
        setVariationMoves(null);
        setBranchOriginPly(null);
      }
      setTerminalDismissed(true);
      const list = onVariation && variationMoves ? variationMoves : mainMoves;
      const clamped = Math.max(0, Math.min(list.length, targetPly));
      setCurrentPly(clamped);

      if (clamped === 0) {
        if (workspace === 'play') {
          const playCfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap);
          setPieces(playCfg.createBasePieces());
          setTurn(playCfg.baseTurn);
        } else {
          setPieces(sessionStartPieces.map((pc) => ({ ...pc })));
          setTurn(sessionStartTurn);
        }
      } else {
        const rec = list[clamped - 1];
        if (rec) {
          setPieces(rec.piecesSnapshot.map((pc) => ({ ...pc })));
          setTurn(rec.piece.camp === 'red' ? 'black' : 'red');
        }
      }
    },
    [
      workspace,
      effectiveTerminal,
      variationMoves,
      botSearchGenRef,
      setIsBotThinking,
      setSelectedPieceId,
      setHintArrow,
      setManualTerminalOutcome,
      setTerminalDismissed,
      studyMoveTree,
      applyStudyMoveTree,
      setVariationMoves,
      setBranchOriginPly,
      mainMoves,
      setCurrentPly,
      getPlaySetupConfig,
      playOpponentMode,
      playHumanCamp,
      handicap,
      setPieces,
      setTurn,
      sessionStartPieces,
      sessionStartTurn,
    ],
  );

  const handleUndoMove = useCallback(() => {
    if (workspace === 'setup') return;
    if (workspace !== 'play' && isBotThinking) return;
    setIsReplaying(false);
    if (workspace === 'play') {
      if (effectiveTerminal) return;
      const playCfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap);
      const minPlayPly = playCfg.aiCamp && playCfg.baseTurn === playCfg.aiCamp ? 1 : 0;
      if (currentPly <= minPlayPly) return;
      const drop =
        playOpponentMode === 'local-pvp'
          ? 1
          : takebackPlyCount({
              moveCount: currentPly - minPlayPly,
              sideToMove: turn,
              humanSide: playHumanCamp,
            });
      const target = Math.max(minPlayPly, currentPly - drop);
      cancelBotThinking();
      setSelectedPieceId(null);
      setHintArrow(null);
      setTerminalDismissed(false);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      setPlayActionNotice(null);

      const nextMain = mainMoves.slice(0, target);
      setMainMoves(nextMain);
      setCurrentPly(target);
      if (target <= 0) {
        setPieces(playCfg.createBasePieces());
        setTurn(playCfg.baseTurn);
      } else {
        const rec = nextMain[target - 1];
        if (rec) {
          setPieces(rec.piecesSnapshot.map((pc) => ({ ...pc })));
          setTurn(rec.piece.camp === 'red' ? 'black' : 'red');
        }
      }
      return;
    }
    handleJumpPly(Math.max(0, currentPly - 1), !!variationMoves);
  }, [
    workspace,
    isBotThinking,
    setIsReplaying,
    effectiveTerminal,
    getPlaySetupConfig,
    playOpponentMode,
    playHumanCamp,
    handicap,
    currentPly,
    turn,
    cancelBotThinking,
    setSelectedPieceId,
    setHintArrow,
    setTerminalDismissed,
    setManualTerminalOutcome,
    mainMoves,
    setMainMoves,
    setCurrentPly,
    setPieces,
    setTurn,
    handleJumpPly,
    variationMoves,
  ]);

  const handleNewGame = useCallback(() => {
    cancelActiveGameReview();
    if (workspace === 'play') {
      handleStartPlayGame(playOpponentMode, playHumanCamp, handicap, skillTier);
      return;
    }
    if (workspace === 'setup') {
      setPieces(createInitialPieces());
      setup.setSetupTurn('red');
      setup.setSetupSelectedTemplate(null);
      setup.setSetupPlacementError(null);
      setIllegalMoveWarning(null);
      return;
    }
    setMistakeDrillState(null);
    setLectureSpoilerMask(false);
    flushPendingAutoSave?.();
    setRetryMistakePly(null);
    setRetryTargetMove(null);
    setRetryFeedback(null);
    setRetryHintRevealed?.(false);
    const init = createInitialPieces();
    const freshTree = buildMoveTreeFromLinearMoves([], undefined, 0);
    rememberSessionStart(init, 'red');
    setStudyResetNonce((n) => n + 1);
    applyStudyMoveTree(freshTree, init, 'red');
    setActiveLibraryGameId(null);
    setMetadata(DEFAULT_STUDY_METADATA);
    setReviewRuntime(null);
    setReviewAccuracy({ red: null, black: null });
    setIsAnalyzing(false);
    setTerminalOutcome(null);
    setManualTerminalOutcome(null);
    setDismissedDrawClaimKey(null);
    setPlayActionNotice(null);
    resetClocksForPreset();
  }, [
    cancelActiveGameReview,
    workspace,
    handleStartPlayGame,
    playOpponentMode,
    playHumanCamp,
    handicap,
    skillTier,
    setPieces,
    setMistakeDrillState,
    setLectureSpoilerMask,
    rememberSessionStart,
    setStudyResetNonce,
    applyStudyMoveTree,
    setActiveLibraryGameId,
    setMetadata,
    setReviewRuntime,
    setReviewAccuracy,
    setIsAnalyzing,
    setTerminalOutcome,
    setManualTerminalOutcome,
    resetClocksForPreset,
  ]);

  const playClockArchive = usePlayClockAndArchive({
    workspace,
    activeModal,
    clockPresetId,
    setClockPresetId,
    clockPaused,
    setClockPaused,
    clockStoreRef,
    lastClockTickSecRef,
    resetClocksForPreset,
    mainMoves,
    effectiveTerminal,
    turn,
    pieces,
    soundEnabled,
    cancelBotThinking,
    setTerminalDismissed,
    setManualTerminalOutcome,
    setPlayActionNotice,
    playOpponentMode,
    playHumanCamp,
    handicap,
    engineLabel,
    getPlaySetupConfig,
    savedPlayHistoryKeyRef,
    refreshLibrary,
  });

  // Auto replay timer
  useEffect(() => {
    if (!isReplaying) return;
    const list = variationMoves || mainMoves;
    if (currentPly >= list.length) {
      setIsReplaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      const next = currentPly + 1;
      const rec = list[next - 1];
      handleJumpPly(next, !!variationMoves);
      if (rec) playWoodClackSound(!!rec.captured, rec.to.row, rec.to.col, soundEnabled);
    }, 850);
    return () => window.clearTimeout(timer);
  }, [isReplaying, currentPly, variationMoves, mainMoves, handleJumpPly, setIsReplaying, soundEnabled]);

  const handleSelectTreeNode = useCallback(
    (nodeId: string) => {
      if (nodeId === studyMoveTree.activeNodeId) return;
      cancelBotThinking();
      setIsReplaying(false);
      setSelectedPieceId(null);
      setHintArrow(null);
      setRetryMistakePly(null);
      setRetryTargetMove(null);
      setRetryHintRevealed?.(false);
      setCheckSealEffect(null);
      setIllegalMoveWarning(null);
      setTerminalDismissed(false);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      applyStudyMoveTree(selectNodeInTree(studyMoveTree, nodeId));
    },
    [
      cancelBotThinking,
      setIsReplaying,
      setSelectedPieceId,
      setHintArrow,
      setTerminalDismissed,
      setManualTerminalOutcome,
      studyMoveTree,
      applyStudyMoveTree,
    ],
  );

  const handlePromoteVariationNode = useCallback(
    (nodeId: string, toGlobalMainline = false) => {
      cancelActiveGameReview();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      applyStudyMoveTree(promoteVariationNode(studyMoveTree, nodeId, toGlobalMainline));
    },
    [cancelActiveGameReview, setReviewRuntime, setReviewAccuracy, studyMoveTree, applyStudyMoveTree],
  );

  const handleReorderVariationNode = useCallback(
    (nodeId: string, delta: -1 | 1) => {
      applyStudyMoveTree(reorderSiblingVariation(studyMoveTree, nodeId, delta));
    },
    [studyMoveTree, applyStudyMoveTree],
  );

  const handleDeleteVariationNode = useCallback(
    (nodeId: string) => {
      applyStudyMoveTree(deleteVariationSubtree(studyMoveTree, nodeId));
    },
    [studyMoveTree, applyStudyMoveTree],
  );

  const handleTruncateAfterNode = useCallback(
    (nodeId: string) => {
      const nextTree = truncateAfterNode(studyMoveTree, nodeId);
      if (nextTree === studyMoveTree) return;
      const mainBefore = getMainlineMoves(studyMoveTree).length;
      const mainAfter = getMainlineMoves(nextTree).length;
      if (mainAfter !== mainBefore) {
        cancelActiveGameReview();
        setReviewRuntime(null);
        setReviewAccuracy({ red: null, black: null });
      }
      applyStudyMoveTree(nextTree);
      setStatusMessage('已截断当前手之后的后续着法');
    },
    [
      studyMoveTree,
      cancelActiveGameReview,
      setReviewRuntime,
      setReviewAccuracy,
      applyStudyMoveTree,
      setStatusMessage,
    ],
  );

  const handleMirrorStudyTree = useCallback(() => {
    if (isBotThinking || workspace !== 'study') return;
    cancelActiveGameReview();
    setReviewRuntime(null);
    setReviewAccuracy({ red: null, black: null });
    setIsReplaying(false);
    setRetryMistakePly(null);
    setRetryFeedback(null);
    setSelectedPieceId(null);
    setHintArrow(null);
    setHoveredArrow(null);
    setImpactEffect(null);
    setCheckSealEffect(null);
    setIllegalMoveWarning(null);
    setTerminalDismissed(false);
    setManualTerminalOutcome(null);
    setDismissedDrawClaimKey(null);
    const mirrored = mirrorMoveTreeState(studyMoveTree, sessionStartPieces);
    setSessionStartPieces(mirrored.basePieces);
    setStudyResetNonce((n) => n + 1);
    applyStudyMoveTree(mirrored.tree, mirrored.basePieces, sessionStartTurn);
    playWoodClackSound(false, 4, 4, soundEnabled);
    setImportBannerMessage('已左右镜像整谱：起始局面、全部分支中文记谱与画线标注已对称翻转');
  }, [
    isBotThinking,
    workspace,
    cancelActiveGameReview,
    setReviewRuntime,
    setReviewAccuracy,
    setIsReplaying,
    setRetryMistakePly,
    setRetryFeedback,
    setSelectedPieceId,
    setHintArrow,
    setHoveredArrow,
    setImpactEffect,
    setTerminalDismissed,
    setManualTerminalOutcome,
    studyMoveTree,
    sessionStartPieces,
    setSessionStartPieces,
    setStudyResetNonce,
    applyStudyMoveTree,
    sessionStartTurn,
    soundEnabled,
    setImportBannerMessage,
  ]);

  const handleInsertMultiPVLine = useCallback(
    (line: MultiPVLine) => {
      if (workspace !== 'study') return;
      const maxSteps = Math.min(8, Math.max(1, line.pvSteps?.length ?? line.pvMoves.length));
      const { tree: nextTree, insertedCount, insertedOnMainline } = insertPvLineIntoTree(
        studyMoveTree,
        sessionStartPieces,
        sessionStartTurn,
        line.pvMoves,
        line.firstMove,
        line.scoreCp,
        0,
        line.pvSteps,
        {
          maxSteps,
          stayAtAnchor: true,
          autoComment: false,
          mateIn: line.mate,
        },
      );
      if (insertedCount > 0) {
        if (insertedOnMainline) {
          cancelActiveGameReview();
          setReviewRuntime(null);
          setReviewAccuracy({ red: null, black: null });
        }
        applyStudyMoveTree(nextTree);
        setImportBannerMessage(
          `已存入变着「${line.pvMoves.slice(0, insertedCount).join(' ')}」（停留在当前局面，可继续存入其他推荐变例）`,
        );
      }
    },
    [
      workspace,
      studyMoveTree,
      sessionStartPieces,
      sessionStartTurn,
      cancelActiveGameReview,
      setReviewRuntime,
      setReviewAccuracy,
      applyStudyMoveTree,
      setImportBannerMessage,
    ],
  );

  const handlePlayMultiPVStep = useCallback(
    (line: MultiPVLine, stepIndex: number) => {
      if (workspace !== 'study') return;
      if (stepIndex <= 0) {
        executeMoveOnBoard(line.firstMove.from, line.firstMove.to);
        return;
      }
      setSelectedPieceId(null);
      setLegalTargets([]);
      setHintArrow(null);
      setHoveredArrow(null);
      setIllegalMoveWarning(null);
      setTerminalDismissed(false);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      const {
        tree: nextTree,
        insertedCount,
        landedNodeId,
        insertedOnMainline,
      } = insertPvLineIntoTree(
        studyMoveTree,
        sessionStartPieces,
        sessionStartTurn,
        line.pvMoves,
        line.firstMove,
        line.scoreCp,
        stepIndex,
        line.pvSteps,
        {
          maxSteps: stepIndex + 1,
          stayAtAnchor: false,
          autoComment: false,
          mateIn: line.mate,
        },
      );
      if (insertedCount > 0) {
        if (insertedOnMainline) {
          cancelActiveGameReview();
          setReviewRuntime(null);
          setReviewAccuracy({ red: null, black: null });
        }
        const landedNode = landedNodeId ? nextTree.nodes[landedNodeId] : undefined;
        if (landedNode?.move) {
          const mv = landedNode.move;
          const nextSide: Camp = mv.piece.camp === 'red' ? 'black' : 'red';
          playWoodClackSound(!!mv.captured, mv.to.row, mv.to.col, soundEnabled);
          setImpactEffect({
            id: Date.now(),
            row: mv.to.row,
            col: mv.to.col,
            camp: mv.piece.camp,
            isCapture: !!mv.captured,
          });
          publishTone(mv.piecesSnapshot, nextSide);
        }
        applyStudyMoveTree(nextTree);
        const landedStep = Math.min(stepIndex + 1, insertedCount);
        const landedNotation = line.pvMoves[landedStep - 1] || line.firstMove.notation;
        setImportBannerMessage(`已连续推演至推荐变例第 ${landedStep} 手「${landedNotation}」`);
      }
    },
    [
      workspace,
      executeMoveOnBoard,
      setSelectedPieceId,
      setLegalTargets,
      setHintArrow,
      setHoveredArrow,
      setTerminalDismissed,
      setManualTerminalOutcome,
      studyMoveTree,
      sessionStartPieces,
      sessionStartTurn,
      cancelActiveGameReview,
      setReviewRuntime,
      setReviewAccuracy,
      soundEnabled,
      setImpactEffect,
      publishTone,
      applyStudyMoveTree,
      setImportBannerMessage,
    ],
  );

  const handleEnsureSelectedPiece = useCallback(
    (pieceId: string) => setSelectedPieceId(pieceId),
    [setSelectedPieceId],
  );

  const handleDropMove = useCallback(
    (from: Position, to: Position) => {
      if (isBotThinking || workspace === 'setup' || effectiveTerminal) return;
      if (workspace === 'play' && playOpponentMode === 'ai' && turn !== playHumanCamp) return;
      const moving = getPieceAt(pieces, from.row, from.col);
      if (!moving || moving.camp !== turn) {
        if (moving && workspace === 'study' && mistakeDrillState?.active && !effectiveTerminal) {
          setIllegalMoveWarning(
            `当前错题轮到${turn === 'red' ? '红方' : '黑方'}执子答题，请移动${turn === 'red' ? '红' : '黑'}方棋子`,
          );
        }
        return;
      }
      const legal = getSafeLegalMovesForPiece(moving, pieces);
      if (legal.some((m) => m.row === to.row && m.col === to.col)) {
        executeMoveOnBoard(from, to, { viaDrag: true });
        return;
      }
      const pseudoLegal = getLegalMovesForPiece(moving, pieces);
      if (pseudoLegal.some((m) => m.row === to.row && m.col === to.col)) {
        const currentlyInCheck = isCampInCheck(pieces, turn);
        playInvalidWarningSound(soundEnabled);
        setIllegalCheckCamp(turn);
        setIllegalMoveWarning(
          currentlyInCheck
            ? '当前受将 · 此着未能解除将军危机'
            : '此着会造成送将或将帅照面，不可落子',
        );
        return;
      }
      setSelectedPieceId(moving.id);
    },
    [
      isBotThinking,
      workspace,
      effectiveTerminal,
      playOpponentMode,
      turn,
      playHumanCamp,
      pieces,
      executeMoveOnBoard,
      soundEnabled,
      setSelectedPieceId,
      mistakeDrillState?.active,
    ],
  );

  const selectedPiece = useMemo(
    () => pieces.find((pc) => pc.id === selectedPieceId) || null,
    [pieces, selectedPieceId],
  );

  const handleSelectIntersection = useCallback(
    (row: number, col: number) => {
      if (isBotThinking) return;
      if (workspace === 'setup') {
        setup.handleSetupIntersection(row, col);
        return;
      }

      if (effectiveTerminal) {
        setSelectedPieceId(null);
        return;
      }
      if (workspace === 'play' && playOpponentMode === 'ai' && turn !== playHumanCamp) {
        setSelectedPieceId(null);
        return;
      }
      if (selectedPiece && legalTargets.some((m) => m.row === row && m.col === col)) {
        executeMoveOnBoard({ row: selectedPiece.row, col: selectedPiece.col }, { row, col });
        return;
      }
      const clickedPiece = getPieceAt(pieces, row, col);
      if (clickedPiece && clickedPiece.camp === turn) {
        setSelectedPieceId(clickedPiece.id === selectedPieceId ? null : clickedPiece.id);
      } else {
        setSelectedPieceId(null);
        if (
          workspace === 'study' &&
          mistakeDrillState?.active &&
          !effectiveTerminal &&
          clickedPiece &&
          clickedPiece.camp !== turn
        ) {
          setIllegalMoveWarning(
            `当前错题轮到${turn === 'red' ? '红方' : '黑方'}执子答题，请移动${turn === 'red' ? '红' : '黑'}方棋子`,
          );
        }
      }
    },
    [
      isBotThinking,
      workspace,
      setup,
      effectiveTerminal,
      playOpponentMode,
      turn,
      playHumanCamp,
      selectedPiece,
      legalTargets,
      executeMoveOnBoard,
      pieces,
      selectedPieceId,
      setSelectedPieceId,
      mistakeDrillState?.active,
    ],
  );

  const handleAcceptDrawClaim = useCallback(() => {
    if (!drawClaimPrompt || drawClaimPrompt.isViolationAlert) return;
    cancelBotThinking();
    playCheckmateGongSound(soundEnabled);
    setTerminalDismissed(false);
    setSelectedPieceId(null);
    setManualTerminalOutcome({
      kind:
        drawClaimPrompt.kind === 'repetition'
          ? 'draw-repetition'
          : drawClaimPrompt.kind === 'insufficient'
            ? 'draw-insufficient'
            : 'draw-60moves',
      reasonText: drawClaimPrompt.detail,
    });
    if (workspace === 'study' && metadata.result === '进行中') {
      setMetadata((prev) => ({ ...prev, result: '和棋' }));
    }
  }, [
    drawClaimPrompt,
    botSearchGenRef,
    setIsBotThinking,
    soundEnabled,
    setTerminalDismissed,
    setSelectedPieceId,
    setManualTerminalOutcome,
    workspace,
    metadata.result,
    setMetadata,
  ]);

  const handleStepBackFromViolation = useCallback(() => {
    if (currentPly <= 0) return;
    handleJumpPly(currentPly - 1, !!variationMoves);
  }, [currentPly, handleJumpPly, variationMoves]);

  const handleDismissDrawClaim = useCallback(() => {
    if (!drawClaimPrompt) return;
    setDismissedDrawClaimKey(drawClaimPrompt.claimKey);
  }, [drawClaimPrompt]);

  const handlePlayMoveNow = useCallback(() => {
    if (workspace !== 'play' || !isBotThinking || effectiveTerminal) return;
    // Do NOT bump botSearchGenRef: let the engine emit its best completed move
    // so requestEngineReply applies it to the board immediately.
    setPlayActionNotice('已请求电脑立即落子…');
    void stopLiveAnalysis().catch(() => {});
  }, [workspace, isBotThinking, effectiveTerminal]);

  const handlePlayResign = useCallback(() => {
    if (workspace !== 'play' || effectiveTerminal) return;
    cancelBotThinking();
    playCheckmateGongSound(soundEnabled);
    setSelectedPieceId(null);
    setTerminalDismissed(false);
    setPlayActionNotice(null);
    const loser: Camp = playOpponentMode === 'local-pvp' ? turn : playHumanCamp;
    const winner: Camp = loser === 'red' ? 'black' : 'red';
    setManualTerminalOutcome({
      kind: 'resign',
      winner,
      loser,
      reasonText:
        playOpponentMode === 'local-pvp'
          ? `${loser === 'red' ? '红方' : '黑方'}主动认输，${winner === 'red' ? '红方' : '黑方'}获胜`
          : `玩家（${loser === 'red' ? '红方' : '黑方'}）主动认输，电脑获胜`,
    });
  }, [
    workspace,
    effectiveTerminal,
    isBotThinking,
    botSearchGenRef,
    setIsBotThinking,
    soundEnabled,
    setSelectedPieceId,
    setTerminalDismissed,
    playOpponentMode,
    turn,
    playHumanCamp,
    setManualTerminalOutcome,
  ]);

  const handlePlayOfferDraw = useCallback(() => {
    if (workspace !== 'play' || effectiveTerminal || isBotThinking || isEvaluatingDraw) return;
    if (drawRuleStatus?.perpetualCheckCamp) {
      playInvalidWarningSound(soundEnabled);
      setPlayActionNotice('当前存在单方长将违例循环，不可按和棋提和');
      return;
    }
    const isInsufficient = !!drawRuleStatus?.canClaimInsufficientDraw;
    if (playOpponentMode === 'local-pvp') {
      cancelBotThinking();
      playCheckmateGongSound(soundEnabled);
      setSelectedPieceId(null);
      setTerminalDismissed(false);
      setPlayActionNotice(null);
      setManualTerminalOutcome({
        kind: isInsufficient ? 'draw-insufficient' : 'draw-agreement',
        reasonText: isInsufficient
          ? '双方均无进攻子力，确认按死和结算'
          : '双方面对面协商一致，握手言和',
      });
      return;
    }
    const isNearDrawRule =
      !!drawRuleStatus &&
      (drawRuleStatus.canClaim60MoveDraw ||
        drawRuleStatus.canClaimRepetitionDraw ||
        isInsufficient ||
        drawRuleStatus.noCaptureRounds >= 35 ||
        drawRuleStatus.repetitionCount >= 2);
    if (!isNearDrawRule && mainMoves.length < 6) {
      setPlayActionNotice('开局尚不足 3 回合，电脑暂不受理提和');
      return;
    }
    const aiCamp: Camp = playHumanCamp === 'red' ? 'black' : 'red';

    const acceptDraw = (reasonText: string) => {
      cancelBotThinking();
      playCheckmateGongSound(soundEnabled);
      setSelectedPieceId(null);
      setTerminalDismissed(false);
      setPlayActionNotice(null);
      setManualTerminalOutcome({
        kind: isInsufficient ? 'draw-insufficient' : 'draw-agreement',
        reasonText,
      });
    };

    if (isNearDrawRule) {
      acceptDraw(
        isInsufficient
          ? '双方均无进攻子力，电脑同意按死和结算'
          : '双方局面胶着，电脑同意协议和棋',
      );
      return;
    }

    const liveTop = analysisFresh ? multiPvData.lines[0] : undefined;
    if (liveTop) {
      const liveRedScore = liveTop.scoreCp;
      const aiEvalAdvantage = aiCamp === 'red' ? liveRedScore : -liveRedScore;
      if (aiEvalAdvantage > 1.2) {
        playInvalidWarningSound(soundEnabled);
        setPlayActionNotice(`电脑评估${aiCamp === 'red' ? '红方' : '黑方'}优势较大，婉拒本次提和`);
        return;
      }
      acceptDraw('电脑评估局势平稳，双方握手言和');
      return;
    }

    // Default play hides MultiPV — take a one-shot eval before accepting.
    if (!isTauriRuntime() || engineStatus !== 'ready') {
      playInvalidWarningSound(soundEnabled);
      setPlayActionNotice('引擎未就绪，暂无法评估提和');
      return;
    }
    setIsEvaluatingDraw(true);
    setPlayActionNotice('电脑正在评估提和…');
    const offerGen = ++botSearchGenRef.current;
    void (async () => {
      try {
        const fen = boardFenWithHistory(pieces, turn, mainMoves, currentPly, sessionStartTurn);
        const result = await analyzeFen({
          fen,
          multipv: 1,
          movetimeMs: 400,
          thinktype: 0,
          ponder: false,
        });
        if (offerGen !== botSearchGenRef.current) return;
        const stmCp = result.lines[0]?.scoreCp;
        if (stmCp == null) {
          playInvalidWarningSound(soundEnabled);
          setPlayActionNotice('电脑未能评估局面，暂不受理提和');
          return;
        }
        // engine_analyze scores are STM cp; MultiPV UI scores are red-centric pawns.
        const redPawns = (turn === 'red' ? stmCp : -stmCp) / 100;
        const aiEvalAdvantage = aiCamp === 'red' ? redPawns : -redPawns;
        if (aiEvalAdvantage > 1.2) {
          playInvalidWarningSound(soundEnabled);
          setPlayActionNotice(`电脑评估${aiCamp === 'red' ? '红方' : '黑方'}优势较大，婉拒本次提和`);
          return;
        }
        acceptDraw('电脑评估局势平稳，双方握手言和');
      } catch (e) {
        if (offerGen !== botSearchGenRef.current) return;
        playInvalidWarningSound(soundEnabled);
        setPlayActionNotice(String(e).replace(/^Error:\s*/, '') || '提和评估失败，暂不受理');
      } finally {
        if (offerGen === botSearchGenRef.current) {
          setIsEvaluatingDraw(false);
        }
      }
    })();
  }, [
    workspace,
    effectiveTerminal,
    isBotThinking,
    isEvaluatingDraw,
    drawRuleStatus,
    soundEnabled,
    playOpponentMode,
    botSearchGenRef,
    setIsBotThinking,
    setSelectedPieceId,
    setTerminalDismissed,
    setManualTerminalOutcome,
    mainMoves,
    currentPly,
    pieces,
    turn,
    sessionStartTurn,
    playHumanCamp,
    analysisFresh,
    multiPvData.lines,
    engineStatus,
  ]);

  const handleUpdateMoveAnnotation = useCallback(
    (
      ply: number,
      isVariation: boolean,
      nag: MoveNag | undefined,
      comment: string,
      nodeId?: string,
    ) => {
      const cleanComment = comment.trim();
      if (workspace === 'study') {
        const targetId = nodeId || studyMoveTree.activeNodeId;
        applyStudyMoveTree(
          updateNodeMetadataInTree(studyMoveTree, targetId, {
            nag: nag || null,
            comment: cleanComment ? cleanComment : null,
          }),
        );
        return;
      }
      const applyUpdate = (list: MoveRecord[]) =>
        list.map((m) =>
          m.ply === ply ? { ...m, nag: nag || undefined, comment: cleanComment || undefined } : m,
        );
      if (isVariation) setVariationMoves((prev) => (prev ? applyUpdate(prev) : prev));
      else setMainMoves((prev) => applyUpdate(prev));
    },
    [workspace, studyMoveTree, applyStudyMoveTree, setVariationMoves, setMainMoves],
  );

  const handleUserEditedBoardAnnotations = useCallback(
    (snapshot: BoardAnnotationSnapshot) => {
      setBoardAnnotations(snapshot);
      if (workspace !== 'study' || lectureSpoilerMask) return;
      setStudyMoveTree((prevTree) => {
        const nextTree = updateNodeMetadataInTree(prevTree, prevTree.activeNodeId, {
          annotations: snapshot.arrows.length > 0 || snapshot.circles.length > 0 ? snapshot : null,
        });
        if (nextTree !== prevTree) {
          setMainMoves(getMainlineMoves(nextTree));
          const tl = getActiveBranchTimeline(nextTree);
          setVariationMoves(tl.isVariationActive ? tl.timelineMoves : null);
        }
        return nextTree;
      });
    },
    [setBoardAnnotations, workspace, lectureSpoilerMask, setStudyMoveTree, setMainMoves, setVariationMoves],
  );

  const handleTriggerHint = useCallback(() => {
    if (hintArrow) {
      setHintArrow(null);
      return;
    }
    if (
      workspace === 'setup' ||
      isBotThinking ||
      effectiveTerminal ||
      reviewBusy ||
      (workspace === 'study' && (lectureSpoilerMask || Boolean(mistakeDrillState?.active))) ||
      (workspace === 'play' && playOpponentMode === 'ai' && turn !== playHumanCamp)
    ) {
      if (reviewBusy) setStatusMessage('棋谱分析进行中，请先取消后再支招');
      return;
    }
    if (!hasAnyLegalMoves(pieces, turn)) return;

    void (async () => {
      const live = multiPvData.lines[0]?.firstMove;
      if (live && analysisFresh && engineStatus === 'ready' && isAnalyzing) {
        setHintArrow({
          rank: 1,
          from: live.from,
          to: live.to,
          scoreText: `支招 ${live.notation}`,
          notation: live.notation,
        });
        return;
      }
      if (engineStatus !== 'ready') {
        setStatusMessage('引擎未就绪，无法支招');
        return;
      }
      const wasStreamingStudy = workspace === 'study' && isAnalyzing;
      try {
        const best = await engineBestMove({
          fen: boardFenWithHistory(pieces, turn, mainMoves, currentPly, sessionStartTurn),
          multipv: 1,
          thinktype: 1,
          thinkdepth: 12,
          movetimeMs: 600,
        });
        const parsed = best ? parseUciMove(best) : null;
        if (parsed) {
          const piece = getPieceAt(pieces, parsed.from.row, parsed.from.col);
          const notation = piece
            ? formatChineseMoveNotation(piece, parsed.from, parsed.to, pieces)
            : best || '';
          setHintArrow({
            rank: 1,
            from: parsed.from,
            to: parsed.to,
            scoreText: `支招 ${notation}`,
            notation,
          });
        }
        if (wasStreamingStudy) {
          // Restore continuous stream after one-shot `engine_analyze` preempted it.
          setIsAnalyzing(false);
          queueMicrotask(() => {
            if (workspaceRef.current === 'study') setIsAnalyzing(true);
          });
        }
      } catch (e) {
        setStatusMessage(String(e).replace(/^Error:\s*/, '') || '支招失败');
      }
    })();
  }, [
    hintArrow,
    setHintArrow,
    workspace,
    workspaceRef,
    isBotThinking,
    effectiveTerminal,
    reviewBusy,
    lectureSpoilerMask,
    mistakeDrillState?.active,
    playOpponentMode,
    turn,
    playHumanCamp,
    pieces,
    mainMoves,
    currentPly,
    sessionStartTurn,
    multiPvData.lines,
    analysisFresh,
    engineStatus,
    isAnalyzing,
    setIsAnalyzing,
    setStatusMessage,
  ]);

  const handleTransferPlayToStudy = useCallback((opts?: { targetTab?: 'moves' | 'review' }): StudySnapshot => {
    const cfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap);
    const handicapLabel =
      handicap === 'even'
        ? '分先'
        : handicap === 'move-first'
          ? '让先'
          : handicap === 'left-horse'
            ? '让左马'
            : '让双马';
    const tierLabel = skillTierLabel(skillTier);
    const isLocalPvp = playOpponentMode === 'local-pvp';
    const redPlayerName = isLocalPvp
      ? '红方棋手'
      : playHumanCamp === 'red'
        ? '玩家（红方）'
        : `电脑引擎（${tierLabel}）`;
    const blackPlayerName = isLocalPvp
      ? '黑方棋手'
      : playHumanCamp === 'black'
        ? '玩家（黑方）'
        : `电脑引擎（${tierLabel}）`;
    const nextTree = buildMoveTreeFromLinearMoves(mainMoves, undefined, currentPly);
    const snap: StudySnapshot = {
      pieces: pieces.map((pc) => ({ ...pc })),
      basePieces: cfg.createBasePieces(),
      baseTurn: cfg.baseTurn,
      turn,
      mainMoves,
      variationMoves: null,
      branchOriginPly: null,
      ply: currentPly,
      metadata: {
        ...metadata,
        redPlayer: redPlayerName,
        blackPlayer: blackPlayerName,
        event: cfg.isCustom
          ? isLocalPvp
            ? '实战对弈 · 本地双人 (自定义残局)'
            : '实战对弈 · 人机 (自定义残局)'
          : isLocalPvp
            ? `实战对弈 · 本地双人 (${handicapLabel})`
            : `实战对弈 · 人机 (${handicapLabel})`,
        opening: cfg.isCustom
          ? '自定义残局实战'
          : isLocalPvp
            ? `本地双人实战 (${handicapLabel})`
            : `人机实战 (${handicapLabel})`,
        result: effectiveTerminal
          ? effectiveTerminal.winner === 'red'
            ? '红胜'
            : effectiveTerminal.winner === 'black'
              ? '黑胜'
              : '和棋'
          : '进行中',
        isFavorite: false,
      },
      activeLibraryGameId: null,
      flipped,
      moveTree: serializeMoveTreeToCompact(nextTree),
    };
    cancelActiveGameReview();
    applyStudySnapshot(snap);
    studySnapRef.current = snap;
    saveStudySnapshot(snap);
    setWorkspace('study');
    setRightTab(opts?.targetTab ?? 'moves');
    setTerminalOutcome(null);
    setManualTerminalOutcome(null);
    setTerminalDismissed(false);
    setIsAnalyzing(false);
    setReviewRuntime(null);
    setReviewAccuracy({ red: null, black: null });
    setStatusMessage(
      mainMoves.length > 0 ? `已携带 ${mainMoves.length} 手实战对局转入拆棋复盘` : '已转入拆棋复盘',
    );
    return snap;
  }, [
    getPlaySetupConfig,
    playOpponentMode,
    playHumanCamp,
    handicap,
    skillTier,
    mainMoves,
    currentPly,
    pieces,
    turn,
    metadata,
    effectiveTerminal,
    flipped,
    cancelActiveGameReview,
    applyStudySnapshot,
    studySnapRef,
    setWorkspace,
    setRightTab,
    setTerminalOutcome,
    setManualTerminalOutcome,
    setTerminalDismissed,
    setIsAnalyzing,
    setReviewRuntime,
    setReviewAccuracy,
    setStatusMessage,
  ]);

  const navFlags = useMemo(() => {
    if (workspace === 'setup') {
      return {
        canBoardStepNavigate: false,
        stepNavigateDisabledReason: '局面编辑为静态布子模式',
        canBoardNewGame: false,
        newGameDisabledReason: '局面编辑请在右侧面板重置棋盘',
        canBoardUndo: false,
        undoDisabledReason: '局面编辑不支持悔棋',
        undoLabelTitle: '悔棋',
        canBoardHint: false,
        hintDisabledReason: '局面编辑不支持支招',
      };
    }

    let canStep = true;
    let stepReason = '';
    if (isBotThinking) {
      canStep = false;
      stepReason = '电脑正在思考应手，请稍候';
    } else if (workspace === 'play' && !effectiveTerminal) {
      canStep = false;
      stepReason = '实战进行中请使用右侧「悔棋」撤回着法 · 终局后可前后步进回顾';
    }

    let canNew = true;
    let newReason = '';
    if (workspace === 'study') {
      const hasTreeMoves = Object.keys(studyMoveTree.nodes).length > 1;
      const rootAnn = studyMoveTree.nodes[studyMoveTree.rootId]?.annotations;
      const hasRootAnn =
        (rootAnn?.arrows?.length || 0) > 0 || (rootAnn?.circles?.length || 0) > 0;
      if (
        !hasTreeMoves &&
        !hasRootAnn &&
        !hasBoardAnnotations &&
        !activeLibraryGameId &&
        !mistakeDrillState?.active &&
        !lectureSpoilerMask &&
        piecesToFen(sessionStartPieces, sessionStartTurn) === INITIAL_FEN
      ) {
        canNew = false;
        newReason = '当前已是32子标准开局，无需重置';
      }
    } else if (mainMoves.length === 0 && !effectiveTerminal && !isBotThinking) {
      canNew = false;
      newReason = '尚未走子，无需重开对局';
    }

    const playCfgForUndo =
      workspace === 'play'
        ? getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap)
        : null;
    const minUndoPly =
      playCfgForUndo?.aiCamp && playCfgForUndo.baseTurn === playCfgForUndo.aiCamp ? 1 : 0;
    let canUndo = true;
    let undoReason = '';
    const undoLabelTitle =
      playOpponentMode === 'ai' ? '悔棋（撤回至我方上一回合）' : '悔棋（撤回上一手）';
    if (workspace !== 'play' && isBotThinking) {
      canUndo = false;
      undoReason = '电脑正在思考应手，请稍候';
    } else if (workspace === 'play' && effectiveTerminal) {
      canUndo = false;
      undoReason = '对局已结束，请点击「重开」开始新局或转入拆棋复盘';
    } else if (workspace === 'play' ? mainMoves.length <= minUndoPly : currentPly <= 0) {
      canUndo = false;
      undoReason = '当前处于起始步，暂无可悔着法';
    }

    let canHint = true;
    let hintReason = '';
    if (isBotThinking) {
      canHint = false;
      hintReason = '电脑正在思考应手，请稍候';
    } else if (effectiveTerminal || !hasAnyLegalMoves(pieces, turn)) {
      canHint = false;
      hintReason = '当前局面已终局，无可支着法';
    } else if (workspace === 'play' && playOpponentMode === 'ai' && turn !== playHumanCamp) {
      canHint = false;
      hintReason = '当前为电脑行棋回合';
    } else if (workspace === 'study' && (lectureSpoilerMask || Boolean(mistakeDrillState?.active))) {
      canHint = false;
      hintReason = mistakeDrillState?.active
        ? '错题盲测中 · 请使用右侧抽考面板的「查看提示」'
        : '讲棋防剧透遮罩已开启，请先按 G 展开后再支招';
    } else if (engineStatus !== 'ready') {
      canHint = false;
      hintReason =
        engineStatus === 'installing'
          ? '主引擎正在安装，就绪后即可支招'
          : '主引擎未安装，请先安装引擎后再支招';
    }

    return {
      canBoardStepNavigate: canStep,
      stepNavigateDisabledReason: stepReason,
      canBoardNewGame: canNew,
      newGameDisabledReason: newReason,
      canBoardUndo: canUndo,
      undoDisabledReason: undoReason,
      undoLabelTitle,
      canBoardHint: canHint,
      hintDisabledReason: hintReason,
    };
  }, [
    workspace,
    isBotThinking,
    effectiveTerminal,
    studyMoveTree,
    hasBoardAnnotations,
    activeLibraryGameId,
    mistakeDrillState?.active,
    lectureSpoilerMask,
    sessionStartPieces,
    sessionStartTurn,
    mainMoves.length,
    getPlaySetupConfig,
    playOpponentMode,
    playHumanCamp,
    handicap,
    manualTerminalOutcome?.kind,
    currentPly,
    pieces,
    turn,
    engineStatus,
  ]);

  const handlePlayFromStudyPosition = useCallback(
    (override?: { pieces: Piece[]; turn: Camp }) => {
      const targetPieces = (override?.pieces ?? pieces).map((pc) => ({ ...pc }));
      const targetTurn = override?.turn ?? turn;
      if (workspace === 'study') {
        flushPendingAutoSave?.();
        if (reviewBusy) cancelActiveGameReview();
        const snap = captureStudy();
        studySnapRef.current = snap;
        saveStudySnapshot(snap);
      }
      cancelBotThinking();
      sessionsRef.current.play = null;
      setPlayOpponentMode('ai');
      setPlayHumanCamp(targetTurn);
      updatePlayCustomPosition({ pieces: targetPieces, turn: targetTurn });
      setWorkspace('play');
      setIsReplaying(false);
      setSelectedPieceId(null);
      setLegalTargets([]);
      setHintArrow(null);
      setHoveredArrow(null);
      setRetryMistakePly(null);
      setRetryTargetMove(null);
      setRetryFeedback(null);
      setRetryHintRevealed?.(false);
      setMistakeDrillState(null);
      setCheckSealEffect(null);
      setCheckAttackLines([]);
      setIllegalMoveWarning(null);
      setTerminalOutcome(null);
      setManualTerminalOutcome(null);
      setTerminalDismissed(false);
      setDismissedDrawClaimKey(null);
      setPlayActionNotice(null);
      savedPlayHistoryKeyRef.current = null;
      setSessionStartPieces(targetPieces.map((pc) => ({ ...pc })));
      setSessionStartTurn(targetTurn);
      setPieces(targetPieces);
      setMainMoves([]);
      setVariationMoves(null);
      setBranchOriginPly(null);
      setCurrentPly(0);
      setTurn(targetTurn);
      setFlipped(targetTurn === 'black');
      setIsAnalyzing(false);
      resetClocksForPreset();
      pendingEngineReplyRef.current = false;
      setStatusMessage(
        `已从当前局面切入人机演练（执${targetTurn === 'red' ? '红' : '黑'}）· 切回「拆棋复盘」可原样恢复原谱`,
      );
    },
    [
      pieces,
      turn,
      workspace,
      flushPendingAutoSave,
      reviewBusy,
      cancelActiveGameReview,
      captureStudy,
      studySnapRef,
      cancelBotThinking,
      updatePlayCustomPosition,
      setWorkspace,
      setIsReplaying,
      setSelectedPieceId,
      setLegalTargets,
      setHintArrow,
      setHoveredArrow,
      setRetryMistakePly,
      setRetryTargetMove,
      setRetryFeedback,
      setRetryHintRevealed,
      setMistakeDrillState,
      setTerminalOutcome,
      setManualTerminalOutcome,
      setTerminalDismissed,
      setSessionStartPieces,
      setSessionStartTurn,
      setPieces,
      setMainMoves,
      setVariationMoves,
      setBranchOriginPly,
      setCurrentPly,
      setTurn,
      setFlipped,
      setIsAnalyzing,
      resetClocksForPreset,
      pendingEngineReplyRef,
      setStatusMessage,
    ],
  );

  const handleEditStudyPosition = useCallback(
    (override?: { pieces: Piece[]; turn: Camp }) => {
      const targetPieces = (override?.pieces ?? pieces).map((pc) => ({ ...pc }));
      const targetTurn = override?.turn ?? turn;
      if (workspace === 'study') {
        flushPendingAutoSave?.();
        if (reviewBusy) cancelActiveGameReview();
        const snap = captureStudy();
        studySnapRef.current = snap;
        saveStudySnapshot(snap);
      }
      cancelBotThinking();
      sessionsRef.current.setup = captureSetupWorkspaceSnapshot({
        pieces: targetPieces,
        setupTurn: targetTurn,
        setupSelectedTemplate: null,
      });
      setup.setSetupTurn(targetTurn);
      setup.setSetupSelectedTemplate(null);
      setup.setSetupPlacementError(null);
      setPieces(targetPieces);
      setTurn(targetTurn);
      setWorkspace('setup');
      setIsReplaying(false);
      setSelectedPieceId(null);
      setLegalTargets([]);
      setHintArrow(null);
      setHoveredArrow(null);
      setRetryMistakePly(null);
      setRetryTargetMove(null);
      setRetryFeedback(null);
      setRetryHintRevealed?.(false);
      setMistakeDrillState(null);
      setCheckSealEffect(null);
      setCheckAttackLines([]);
      setIllegalMoveWarning(null);
      setIsAnalyzing(false);
      setStatusMessage('已将当前局面同步至「局面编辑」');
    },
    [
      pieces,
      turn,
      workspace,
      flushPendingAutoSave,
      reviewBusy,
      cancelActiveGameReview,
      captureStudy,
      studySnapRef,
      cancelBotThinking,
      setup,
      setPieces,
      setTurn,
      setWorkspace,
      setIsReplaying,
      setSelectedPieceId,
      setLegalTargets,
      setHintArrow,
      setHoveredArrow,
      setRetryMistakePly,
      setRetryTargetMove,
      setRetryFeedback,
      setRetryHintRevealed,
      setMistakeDrillState,
      setIsAnalyzing,
      setStatusMessage,
    ],
  );

  const handleCopyCurrentFen = useCallback(
    (override?: { pieces: Piece[]; turn: Camp }) => {
      const fen = override
        ? boardFen(override.pieces, override.turn)
        : boardFenWithHistory(pieces, turn, mainMoves, currentPly, sessionStartTurn);
      const finish = (ok: boolean) => {
        setStatusMessage(ok ? '已复制当前局面 FEN' : '复制 FEN 失败，请前往「导出」手动复制');
      };
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard
          .writeText(fen)
          .then(() => finish(true))
          .catch(() => finish(false));
        return;
      }
      try {
        const ta = document.createElement('textarea');
        ta.value = fen;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        finish(ok);
      } catch {
        finish(false);
      }
    },
    [pieces, turn, mainMoves, currentPly, sessionStartTurn, setStatusMessage],
  );

  return {
    playOpponentMode,
    playHumanCamp,
    handicap,
    skillTier,
    setSkillTier,
    playCustomPosition,
    playActionNotice,
    isEvaluatingDraw,
    checkAttackLines,
    checkSealEffect,
    illegalCheckCamp,
    illegalMoveWarning,
    setupSelectedTemplate: setup.setupSelectedTemplate,
    setupTurn: setup.setupTurn,
    setupPlacementError: setup.setupPlacementError,
    setupValidation: setup.setupValidation,
    effectiveTerminal,
    drawClaimPrompt,
    isClockWorkspaceActive: playClockArchive.isClockWorkspaceActive,
    isClockPausedEffective: playClockArchive.isClockPausedEffective,
    navFlags,
    getPlaySetupConfig,
    handleSwitchWorkspace,
    handleStartPlayGame,
    handleJumpPly,
    handleSelectTreeNode,
    handlePromoteVariationNode,
    handleReorderVariationNode,
    handleDeleteVariationNode,
    handleTruncateAfterNode,
    handleMirrorStudyTree,
    executeMoveOnBoard,
    handleInsertMultiPVLine,
    handlePlayMultiPVStep,
    handleEnsureSelectedPiece,
    handleDropMove,
    handleSelectIntersection,
    handleAcceptDrawClaim,
    handleStepBackFromViolation,
    handleDismissDrawClaim,
    handlePlayMoveNow,
    handlePlayResign,
    handlePlayOfferDraw,
    handleChangeClockPreset: playClockArchive.handleChangeClockPreset,
    handleToggleClockPaused: playClockArchive.handleToggleClockPaused,
    handleUpdateMoveAnnotation,
    handleUserEditedBoardAnnotations,
    handleUndoMove,
    handleNewGame,
    handleTriggerHint,
    setDismissedDrawClaimKey,
    handleTransferPlayToStudy,
    handlePlayFromStudyPosition,
    handleEditStudyPosition,
    handleCopyCurrentFen,
    handleSelectSetupTemplate: setup.handleSelectSetupTemplate,
    handleChangeSetupTurn: setup.handleChangeSetupTurn,
    handleClearSetupToKings: setup.handleClearSetupToKings,
    handleResetSetupInitial: setup.handleResetSetupInitial,
    handleMirrorSetup: setup.handleMirrorSetup,
    handleApplySetupFen: setup.handleApplySetupFen,
    handleFinishSetup: setup.handleFinishSetup,
    handleFinishSetupToPlay: setup.handleFinishSetupToPlay,
  };
}
