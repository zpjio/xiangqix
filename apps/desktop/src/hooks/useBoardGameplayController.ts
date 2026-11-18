import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MatchClockStore } from '../components/MatchClockStrip';
import {
  CHESS_CLOCK_PRESETS,
  DEFAULT_STUDY_METADATA,
  INITIAL_FEN,
  PIECE_QUOTA_BY_TYPE,
} from '../constants/xiangqiConstants';
import { gamesUpsert, isTauriRuntime } from '../engineBridge';
import { boardFen, moveToUci, parseUciMove } from '../fenAdapter';
import type { GameReviewRuntime } from '../gameReview';
import { engineBestMove } from '../hostEngine';
import { analyzeOptsForDifficulty, takebackPlyCount } from '../playVsEngine';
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
  CompactLibraryMove,
  DrawRuleStatus,
  EngineInstallStatus,
  EngineSkillTier,
  GameMetadata,
  GameTerminalState,
  HandicapType,
  ImpactEffect,
  LibraryGameItem,
  MistakeDrillState,
  MoveNag,
  MoveRecord,
  MoveTreeState,
  MultiPVArrow,
  MultiPVLine,
  Piece,
  PieceType,
  PlayOpponentMode,
  Position,
  WorkspaceMode,
} from '../types/xiangqi';
import {
  detectTerminal,
  libraryItemToUpsertPayload,
  skillTierToPlayDifficulty,
} from '../utils/gameRecordMapper';
import { computeMaterialSignature } from '../utils/libraryRepository';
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
  updateNodeMetadataInTree,
} from '../utils/moveTree';
import { playClockWarningTickSound } from '../utils/soundEffects';
import {
  computeDrawRuleStatus,
  createInitialPieces,
  createKingsOnlyPieces,
  formatChineseMoveNotation,
  getCheckingAttackers,
  getLegalMovesForPiece,
  getPieceAt,
  getSafeLegalMovesForPiece,
  hasAnyLegalMoves,
  isCampInCheck,
  isSetupPiecePlacementAllowed,
  parseFenToPieces,
  piecesToFen,
  playCheckChimeSound,
  playCheckmateGongSound,
  playInvalidWarningSound,
  playWoodClackSound,
  validateSetupPosition,
} from '../utils/xiangqiRules';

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
  pendingQualityRef: React.MutableRefObject<{
    fen: string;
    ply: number;
    mover: Camp;
    beforeRedCp: number;
    playedUci: string;
    bestUci: string;
  } | null>;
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
  checkDrillMoveOnBoard: (from: Position, to: Position, notation: string) => { rejected: boolean };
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
  setRetryMistakePly: React.Dispatch<React.SetStateAction<number | null>>;
  setRetryTargetMove: React.Dispatch<
    React.SetStateAction<{ from: Position; to: Position; notation: string } | null>
  >;
  setRetryFeedback: React.Dispatch<React.SetStateAction<string | null>>;
  retryMistakePly: number | null;
  retryTargetMove: { from: Position; to: Position; notation: string } | null;
  setImportBannerMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setStatusMessage: React.Dispatch<React.SetStateAction<string>>;
  refreshLibrary: () => Promise<void>;
  hasBoardAnnotations: boolean;
  setBoardAnnotations: React.Dispatch<React.SetStateAction<BoardAnnotationSnapshot>>;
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
    setRetryMistakePly,
    setRetryTargetMove,
    setRetryFeedback,
    retryMistakePly,
    retryTargetMove,
    setImportBannerMessage,
    setStatusMessage,
    refreshLibrary,
    hasBoardAnnotations,
    setBoardAnnotations,
  } = p;

  const sessionsRef = useRef<WorkspaceSessionBag>({ play: null, setup: null });

  const [playOpponentMode, setPlayOpponentMode] = useState<PlayOpponentMode>('ai');
  const [playHumanCamp, setPlayHumanCamp] = useState<Camp>('red');
  const [handicap, setHandicap] = useState<HandicapType>('even');
  const [skillTier, setSkillTier] = useState<EngineSkillTier>('grandmaster');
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
  const [checkAttackLines, setCheckAttackLines] = useState<CheckAttackLine[]>([]);
  const [checkSealEffect, setCheckSealEffect] = useState<CheckSealEffect | null>(null);
  const [illegalCheckCamp, setIllegalCheckCamp] = useState<Camp | null>(null);
  const [illegalMoveWarning, setIllegalMoveWarning] = useState<string | null>(null);

  const [setupSelectedTemplate, setSetupSelectedTemplate] = useState<{
    camp: Camp;
    type: PieceType;
  } | null>({ camp: 'red', type: 'chariot' });
  const [setupTurn, setSetupTurn] = useState<Camp>('red');
  const [setupPlacementError, setSetupPlacementError] = useState<string | null>(null);

  useEffect(() => {
    if (!checkSealEffect) return;
    const timer = window.setTimeout(() => setCheckSealEffect(null), 1300);
    return () => window.clearTimeout(timer);
  }, [checkSealEffect]);

  useEffect(() => {
    if (!illegalMoveWarning) return;
    const timer = window.setTimeout(() => setIllegalMoveWarning(null), 2200);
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

  const setupValidation = useMemo(
    () =>
      workspace === 'setup'
        ? validateSetupPosition(pieces, setupTurn)
        : {
            isValid: true,
            reason: null,
            hasBothGenerals: true,
            generalsFacing: false,
            inactiveCampInCheck: null,
          },
    [workspace, pieces, setupTurn],
  );

  // Switch workspace while isolating & preserving study / play / setup snapshots
  const handleSwitchWorkspace = useCallback(
    (nextWs: WorkspaceMode) => {
      if (nextWs === workspace) return;

      if (workspace === 'study') {
        cancelActiveGameReview();
        const snap = captureStudy();
        studySnapRef.current = snap;
        saveStudySnapshot(snap);
      } else if (workspace === 'play') {
        botSearchGenRef.current += 1;
        setIsBotThinking(false);
        pendingEngineReplyRef.current = false;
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
          setupTurn,
          setupSelectedTemplate,
        });
      }

      setWorkspace(nextWs);
      setIsReplaying(false);
      setSelectedPieceId(null);
      setHintArrow(null);
      setHoveredArrow(null);
      setRetryMistakePly(null);
      setRetryFeedback(null);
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
        setReviewRuntime(null);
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
            !hasEnded &&
            !!cfg.aiCamp &&
            savedPlay.turn === cfg.aiCamp &&
            savedPlay.currentPly === 0;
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
          botSearchGenRef.current += 1;
          setIsBotThinking(false);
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
          setSetupTurn(savedSetup.setupTurn);
          setSetupSelectedTemplate(savedSetup.setupSelectedTemplate);
        } else {
          setSetupTurn(turn);
        }
        setSetupPlacementError(null);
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
      botSearchGenRef,
      setIsBotThinking,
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
      setupTurn,
      setupSelectedTemplate,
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
      botSearchGenRef.current += 1;
      setIsBotThinking(false);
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
      botSearchGenRef,
      setIsBotThinking,
      pendingEngineReplyRef,
      setTerminalOutcome,
      setTerminalDismissed,
      setManualTerminalOutcome,
      resetClocksForPreset,
    ],
  );

  const publishTone = useCallback(
    (board: Piece[], sideToMove: Camp) => {
      const terminal = detectTerminal(board, sideToMove);
      setTerminalOutcome(terminal);
      setTerminalDismissed(false);
      const checked = isCampInCheck(board, sideToMove);
      if (checked) {
        setCheckAttackLines(getCheckingAttackers(board, sideToMove));
        setCheckSealEffect({ id: Date.now(), camp: sideToMove });
      } else {
        setCheckAttackLines([]);
        setCheckSealEffect(null);
      }
      if (terminal) playCheckmateGongSound(soundEnabled);
      else if (checked) playCheckChimeSound(soundEnabled);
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
      void (async () => {
        try {
          const diffId = skillTierToPlayDifficulty(skillTier);
          const diffOpts = analyzeOptsForDifficulty(diffId);
          const fen = boardFen(boardPieces, botCamp);
          const best = await engineBestMove({
            fen,
            multipv: diffOpts.multipv,
            thinktype: diffOpts.thinktype,
            thinktimeSec: diffOpts.thinktimeSec,
            thinkdepth: diffOpts.thinkdepth,
            movetimeMs: diffOpts.movetimeMs,
          });
          if (gen !== botSearchGenRef.current) return;
          const parsed = best ? parseUciMove(best) : null;
          if (parsed) {
            const botPiece = getPieceAt(boardPieces, parsed.from.row, parsed.from.col);
            if (botPiece && botPiece.camp === botCamp) {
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
                quality: '妙',
                piecesSnapshot: afterBot,
              };
              playWoodClackSound(!!botCap, parsed.to.row, parsed.to.col, soundEnabled);
              setPieces(afterBot);
              const recordsAfterBot = [...(recordsBeforeBot || []).slice(0, afterPly), botRec];
              const botTerminal = publishTone(afterBot, nextTurnAfterBot);
              let botPerpetualCamp: Camp | null = null;
              if (workspaceRef.current === 'play' && !botTerminal) {
                const playCfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap);
                botPerpetualCamp = computeDrawRuleStatus(
                  playCfg.createBasePieces(),
                  playCfg.baseTurn,
                  recordsAfterBot,
                  recordsAfterBot.length,
                ).perpetualCheckCamp;
              }
              setMainMoves(recordsAfterBot);
              setCurrentPly(afterPly + 1);
              setTurn(nextTurnAfterBot);
              if (botPerpetualCamp) {
                const winner: Camp = botPerpetualCamp === 'red' ? 'black' : 'red';
                playCheckmateGongSound(soundEnabled);
                setTerminalDismissed(false);
                setManualTerminalOutcome({
                  kind: 'perpetual-check',
                  winner,
                  loser: botPerpetualCamp,
                  reasonText: `${botPerpetualCamp === 'red' ? '红方' : '黑方'}三次重复单方连续长将，按棋规违例判负`,
                });
              } else if (
                activeClockPreset.incrementMs > 0 &&
                workspaceRef.current === 'play' &&
                !botTerminal
              ) {
                clockStoreRef.current.addCampMs(botCamp, activeClockPreset.incrementMs);
              }
            }
          } else if (!isTauriRuntime()) {
            setStatusMessage('浏览器预览无法人机对弈 · 请使用桌面客户端');
          }
        } catch (e) {
          if (gen === botSearchGenRef.current) {
            setStatusMessage(String(e).replace(/^Error:\s*/, '') || '引擎应手失败');
          }
        } finally {
          if (gen === botSearchGenRef.current) setIsBotThinking(false);
        }
      })();
    },
    [
      skillTier,
      soundEnabled,
      publishTone,
      botSearchGenRef,
      setIsBotThinking,
      setPieces,
      workspaceRef,
      getPlaySetupConfig,
      playOpponentMode,
      playHumanCamp,
      handicap,
      setMainMoves,
      setCurrentPly,
      setTurn,
      setTerminalDismissed,
      setManualTerminalOutcome,
      activeClockPreset.incrementMs,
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
    if (detectTerminal(pieces, turn)) return;
    if (currentPly !== 0) {
      pendingEngineReplyRef.current = false;
      return;
    }
    pendingEngineReplyRef.current = false;
    requestEngineReply(pieces, 0, undefined, botCampForWs);
  }, [
    turn,
    isBotThinking,
    currentPly,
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
    (from: Position, to: Position) => {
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
      if (drillRes.rejected) return;

      {
        const { fen: liveF, lines: liveLines } = liveAnalysisRef.current;
        const preFen = boardFen(pieces, turn);
        const top =
          liveF === preFen
            ? (liveLines.find((l) => l.multipv === 1) ?? liveLines[0])
            : undefined;
        pendingQualityRef.current = top
          ? {
              fen: boardFen(nextPieces, nextSide),
              ply: nextPly,
              mover: moving.camp,
              beforeRedCp: Math.round(top.scoreCp * 100),
              playedUci: moveToUci(from, to),
              bestUci: moveToUci(top.firstMove.from, top.firstMove.to),
            }
          : null;
      }

      playWoodClackSound(!!captured, to.row, to.col, soundEnabled);
      setImpactEffect({
        id: Date.now(),
        row: to.row,
        col: to.col,
        camp: moving.camp,
        isCapture: !!captured,
      });

      setSelectedPieceId(null);
      setLegalTargets([]);
      setHintArrow(null);
      setPlayActionNotice(null);
      const terminal = publishTone(nextPieces, nextSide);

      if (retryMistakePly !== null && retryTargetMove) {
        if (
          from.row === retryTargetMove.from.row &&
          from.col === retryTargetMove.from.col &&
          to.row === retryTargetMove.to.row &&
          to.col === retryTargetMove.to.col
        ) {
          setRetryFeedback(`正解！走出「${notation}」成功化解危机，局势重回均势稳固！`);
          setRetryMistakePly(null);
          setRetryTargetMove(null);
        } else {
          setRetryFeedback(
            `您尝试了「${notation}」，但引擎最佳正着为「${retryTargetMove.notation}」，可点击「在此手重练」再试一次。`,
          );
        }
      }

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
        if (!appended.isExistingChild && !tlAfter.isVariationActive) {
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
        const nextMain = [...mainMoves.slice(0, currentPly), newRecord];
        setMainMoves(nextMain);
        recordsAfterPlayerMove = nextMain;
      }

      if (workspace === 'play') {
        const playCfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap);
        if (!terminal) {
          const playStatusAfterPlayer = computeDrawRuleStatus(
            playCfg.createBasePieces(),
            playCfg.baseTurn,
            recordsAfterPlayerMove,
            recordsAfterPlayerMove.length,
          );
          if (playStatusAfterPlayer.perpetualCheckCamp) {
            const violator = playStatusAfterPlayer.perpetualCheckCamp;
            const winner: Camp = violator === 'red' ? 'black' : 'red';
            playCheckmateGongSound(soundEnabled);
            setTerminalDismissed(false);
            setManualTerminalOutcome({
              kind: 'perpetual-check',
              winner,
              loser: violator,
              reasonText: `${violator === 'red' ? '红方' : '黑方'}三次重复单方连续长将，按棋规违例判负`,
            });
            return;
          }
          if (activeClockPreset.incrementMs > 0) {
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
      setMainMoves,
      getPlaySetupConfig,
      playOpponentMode,
      playHumanCamp,
      handicap,
      setTerminalDismissed,
      setManualTerminalOutcome,
      activeClockPreset.incrementMs,
      clockStoreRef,
      requestEngineReply,
    ],
  );

  const handleJumpPly = useCallback(
    (targetPly: number, useVariation?: boolean) => {
      if (workspace === 'play' && !effectiveTerminal) return;
      const onVariation =
        useVariation === true ? true : useVariation === false ? false : !!variationMoves;
      botSearchGenRef.current += 1;
      setIsBotThinking(false);
      setSelectedPieceId(null);
      setHintArrow(null);
      setManualTerminalOutcome(null);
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
    if (workspace === 'setup' || isBotThinking) return;
    setIsReplaying(false);
    if (workspace === 'play') {
      if (manualTerminalOutcome?.kind === 'timeout') return;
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
      botSearchGenRef.current += 1;
      setIsBotThinking(false);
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
    manualTerminalOutcome,
    getPlaySetupConfig,
    playOpponentMode,
    playHumanCamp,
    handicap,
    currentPly,
    turn,
    botSearchGenRef,
    setIsBotThinking,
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
      setSetupTurn('red');
      setSetupSelectedTemplate(null);
      setSetupPlacementError(null);
      setIllegalMoveWarning(null);
      return;
    }
    setMistakeDrillState(null);
    setLectureSpoilerMask(false);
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

  // Clock tick loop
  const isClockWorkspaceActive =
    clockPresetId !== 'none' && workspace === 'play' && mainMoves.length > 0;
  useEffect(() => {
    if (!isClockWorkspaceActive || clockPaused || effectiveTerminal || activeModal) {
      lastClockTickSecRef.current = null;
      return;
    }
    let lastTick = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const delta = Math.max(0, now - lastTick);
      lastTick = now;
      const handleLow = (remainingMs: number) => {
        if (remainingMs > 0 && remainingMs <= 10_000) {
          const secNow = Math.ceil(remainingMs / 1000);
          if (
            !lastClockTickSecRef.current ||
            lastClockTickSecRef.current.camp !== turn ||
            lastClockTickSecRef.current.sec !== secNow
          ) {
            lastClockTickSecRef.current = { camp: turn, sec: secNow };
            playClockWarningTickSound(secNow, soundEnabled);
          }
        }
      };
      const prev = clockStoreRef.current.getMs(turn);
      const next = Math.max(0, prev - delta);
      clockStoreRef.current.setCampMs(turn, next);
      handleLow(next);
      if (next === 0 && prev > 0) {
        botSearchGenRef.current += 1;
        setIsBotThinking(false);
        playCheckmateGongSound(soundEnabled);
        setTerminalDismissed(false);
        setManualTerminalOutcome({
          kind: 'timeout',
          winner: turn === 'red' ? 'black' : 'red',
          loser: turn,
          reasonText: `${turn === 'red' ? '红方' : '黑方'}包干加秒用尽，按超时判负`,
        });
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [
    isClockWorkspaceActive,
    clockPaused,
    effectiveTerminal,
    activeModal,
    turn,
    soundEnabled,
    clockStoreRef,
    lastClockTickSecRef,
    botSearchGenRef,
    setIsBotThinking,
    setTerminalDismissed,
    setManualTerminalOutcome,
  ]);

  // Auto-save finished play games to SQLite history
  useEffect(() => {
    if (workspace !== 'play' || !effectiveTerminal || mainMoves.length < 2 || !isTauriRuntime()) {
      return;
    }
    const key = `${mainMoves.length}:${effectiveTerminal.kind}:${effectiveTerminal.winner ?? 'draw'}:${mainMoves[0]?.notation ?? ''}:${mainMoves[mainMoves.length - 1]?.notation ?? ''}`;
    if (savedPlayHistoryKeyRef.current === key) return;
    savedPlayHistoryKeyRef.current = key;

    const resultStr: LibraryGameItem['result'] =
      effectiveTerminal.winner === 'red'
        ? '红胜'
        : effectiveTerminal.winner === 'black'
          ? '黑胜'
          : '和棋';
    const playCfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap);
    const basePieces = playCfg.createBasePieces();
    const baseFenStr = piecesToFen(basePieces, playCfg.baseTurn);
    const compactMoves: CompactLibraryMove[] = mainMoves.map((m) => ({
      from: { ...m.from },
      to: { ...m.to },
      ...(m.quality ? { quality: m.quality } : {}),
    }));
    const item: LibraryGameItem = {
      id: `hist-${Date.now()}`,
      redPlayer:
        playOpponentMode === 'local-pvp'
          ? '红方棋手'
          : playHumanCamp === 'red'
            ? '玩家（红方）'
            : `电脑（${engineLabel}）`,
      blackPlayer:
        playOpponentMode === 'local-pvp'
          ? '黑方棋手'
          : playHumanCamp === 'black'
            ? '玩家（黑方）'
            : `电脑（${engineLabel}）`,
      event: effectiveTerminal.reasonText
        ? `实战对弈 · ${effectiveTerminal.reasonText}`
        : '实战对弈 · 自动归档',
      date: new Date().toISOString().slice(0, 10),
      result: resultStr,
      opening: '实战对局',
      pliesCount: mainMoves.length,
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'recent',
      baseFen: baseFenStr,
      fen: piecesToFen(pieces, turn),
      movesData: compactMoves,
      materialSignature: computeMaterialSignature(pieces),
      updatedAt: new Date().toISOString(),
      syncStatus: 'local-only',
    };
    void gamesUpsert(libraryItemToUpsertPayload(item, null)).then(() => refreshLibrary());
  }, [
    workspace,
    effectiveTerminal,
    mainMoves,
    playOpponentMode,
    playHumanCamp,
    handicap,
    getPlaySetupConfig,
    engineLabel,
    pieces,
    turn,
    refreshLibrary,
  ]);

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
      botSearchGenRef.current += 1;
      setIsBotThinking(false);
      setIsReplaying(false);
      setSelectedPieceId(null);
      setHintArrow(null);
      setCheckSealEffect(null);
      setIllegalMoveWarning(null);
      setTerminalDismissed(false);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      applyStudyMoveTree(selectNodeInTree(studyMoveTree, nodeId));
    },
    [
      botSearchGenRef,
      setIsBotThinking,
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
      const { tree: nextTree, insertedCount } = insertPvLineIntoTree(
        studyMoveTree,
        sessionStartPieces,
        sessionStartTurn,
        line.pvMoves,
        line.firstMove,
        line.scoreCp,
        0,
        line.pvSteps,
      );
      if (insertedCount > 0) {
        applyStudyMoveTree(nextTree);
        setImportBannerMessage(
          `已将引擎推荐变例「${line.pvMoves.slice(0, insertedCount).join(' ')}」写入当前节点变着树`,
        );
      }
    },
    [workspace, studyMoveTree, sessionStartPieces, sessionStartTurn, applyStudyMoveTree, setImportBannerMessage],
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
      const { tree: nextTree, insertedCount } = insertPvLineIntoTree(
        studyMoveTree,
        sessionStartPieces,
        sessionStartTurn,
        line.pvMoves,
        line.firstMove,
        line.scoreCp,
        stepIndex,
        line.pvSteps,
      );
      if (insertedCount > 0) {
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
      if (!moving || moving.camp !== turn) return;
      const legal = getSafeLegalMovesForPiece(moving, pieces);
      if (legal.some((m) => m.row === to.row && m.col === to.col)) {
        executeMoveOnBoard(from, to);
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
        const existing = getPieceAt(pieces, row, col);
        if (existing) {
          if (existing.type === 'general') {
            const alreadySelected =
              setupSelectedTemplate?.type === 'general' &&
              setupSelectedTemplate?.camp === existing.camp;
            setSetupPlacementError(null);
            setIllegalMoveWarning(null);
            setSetupSelectedTemplate(
              alreadySelected ? null : { camp: existing.camp, type: 'general' },
            );
            return;
          }
          setSetupPlacementError(null);
          setIllegalMoveWarning(null);
          setPieces((prev) => prev.filter((pc) => pc.id !== existing.id));
        } else if (setupSelectedTemplate) {
          const checkPlacement = isSetupPiecePlacementAllowed(
            setupSelectedTemplate.camp,
            setupSelectedTemplate.type,
            row,
            col,
          );
          if (!checkPlacement.allowed) {
            playInvalidWarningSound(soundEnabled);
            const msg = checkPlacement.reason || '该交叉点不符合该棋种摆子规范';
            setSetupPlacementError(msg);
            setIllegalMoveWarning(msg);
            return;
          }
          if (setupSelectedTemplate.type === 'general') {
            const existingGeneral = pieces.find(
              (pc) => pc.camp === setupSelectedTemplate.camp && pc.type === 'general',
            );
            playWoodClackSound(false, row, col, soundEnabled);
            setSetupPlacementError(null);
            setIllegalMoveWarning(null);
            if (existingGeneral) {
              setPieces((prev) =>
                prev.map((pc) => (pc.id === existingGeneral.id ? { ...pc, row, col } : pc)),
              );
            } else {
              setPieces((prev) => [
                ...prev,
                {
                  id: `${setupSelectedTemplate.camp[0]}-general`,
                  camp: setupSelectedTemplate.camp,
                  type: 'general',
                  row,
                  col,
                },
              ]);
            }
            return;
          }
          const currentCount = pieces.filter(
            (pc) =>
              pc.camp === setupSelectedTemplate.camp && pc.type === setupSelectedTemplate.type,
          ).length;
          const quotaMax = PIECE_QUOTA_BY_TYPE[setupSelectedTemplate.type];
          if (currentCount >= quotaMax) {
            playInvalidWarningSound(soundEnabled);
            setSetupPlacementError('该棋种数量已达上限，请先移除盘面多余棋子');
            return;
          }
          playWoodClackSound(false, row, col, soundEnabled);
          setSetupPlacementError(null);
          setIllegalMoveWarning(null);
          setPieces((prev) => [
            ...prev,
            {
              id: `setup-${setupSelectedTemplate.camp}-${setupSelectedTemplate.type}-${Date.now()}`,
              camp: setupSelectedTemplate.camp,
              type: setupSelectedTemplate.type,
              row,
              col,
            },
          ]);
          if (currentCount + 1 >= quotaMax) setSetupSelectedTemplate(null);
        }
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
      }
    },
    [
      isBotThinking,
      workspace,
      pieces,
      setupSelectedTemplate,
      soundEnabled,
      setPieces,
      effectiveTerminal,
      playOpponentMode,
      turn,
      playHumanCamp,
      selectedPiece,
      legalTargets,
      executeMoveOnBoard,
      selectedPieceId,
      setSelectedPieceId,
    ],
  );

  const handleAcceptDrawClaim = useCallback(() => {
    if (!drawClaimPrompt || drawClaimPrompt.isViolationAlert) return;
    botSearchGenRef.current += 1;
    setIsBotThinking(false);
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

  const handlePlayResign = useCallback(() => {
    if (workspace !== 'play' || effectiveTerminal || isBotThinking) return;
    botSearchGenRef.current += 1;
    setIsBotThinking(false);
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
    if (workspace !== 'play' || effectiveTerminal || isBotThinking) return;
    if (drawRuleStatus?.perpetualCheckCamp) {
      playInvalidWarningSound(soundEnabled);
      setPlayActionNotice('当前存在单方长将违例循环，不可按和棋提和');
      return;
    }
    const isInsufficient = !!drawRuleStatus?.canClaimInsufficientDraw;
    if (playOpponentMode === 'local-pvp') {
      botSearchGenRef.current += 1;
      setIsBotThinking(false);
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
    const liveTop = analysisFresh ? multiPvData.lines[0] : undefined;
    const liveRedScore = liveTop ? liveTop.scoreCp : 0;
    const aiEvalAdvantage = aiCamp === 'red' ? liveRedScore : -liveRedScore;
    if (!isNearDrawRule && aiEvalAdvantage > 1.2) {
      playInvalidWarningSound(soundEnabled);
      setPlayActionNotice(`电脑评估${aiCamp === 'red' ? '红方' : '黑方'}优势较大，婉拒本次提和`);
      return;
    }
    botSearchGenRef.current += 1;
    setIsBotThinking(false);
    playCheckmateGongSound(soundEnabled);
    setSelectedPieceId(null);
    setTerminalDismissed(false);
    setPlayActionNotice(null);
    setManualTerminalOutcome({
      kind: isInsufficient ? 'draw-insufficient' : 'draw-agreement',
      reasonText: isInsufficient
        ? '双方均无进攻子力，电脑同意按死和结算'
        : isNearDrawRule
          ? '双方局面胶着，电脑同意协议和棋'
          : '电脑评估局势平稳，双方握手言和',
    });
  }, [
    workspace,
    effectiveTerminal,
    isBotThinking,
    drawRuleStatus,
    soundEnabled,
    playOpponentMode,
    botSearchGenRef,
    setIsBotThinking,
    setSelectedPieceId,
    setTerminalDismissed,
    setManualTerminalOutcome,
    mainMoves.length,
    playHumanCamp,
    analysisFresh,
    multiPvData.lines,
  ]);

  const handleChangeClockPreset = useCallback(
    (nextPresetId: ChessClockPresetId) => {
      setClockPresetId(nextPresetId);
      resetClocksForPreset(nextPresetId);
      setPlayActionNotice(null);
      setManualTerminalOutcome((prev) => (prev?.kind === 'timeout' ? null : prev));
    },
    [setClockPresetId, resetClocksForPreset, setManualTerminalOutcome],
  );

  const handleToggleClockPaused = useCallback(
    () => setClockPaused((prev) => !prev),
    [setClockPaused],
  );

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
      (workspace === 'study' && (lectureSpoilerMask || Boolean(mistakeDrillState?.active))) ||
      (workspace === 'play' && playOpponentMode === 'ai' && turn !== playHumanCamp)
    ) {
      return;
    }
    if (!hasAnyLegalMoves(pieces, turn)) return;

    void (async () => {
      const live = multiPvData.lines[0]?.firstMove;
      if (live && engineStatus === 'ready' && isAnalyzing) {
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
      try {
        const best = await engineBestMove({
          fen: boardFen(pieces, turn),
          multipv: 1,
          thinktype: 1,
          thinkdepth: 12,
          movetimeMs: 600,
        });
        const parsed = best ? parseUciMove(best) : null;
        if (!parsed) return;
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
      } catch (e) {
        setStatusMessage(String(e).replace(/^Error:\s*/, '') || '支招失败');
      }
    })();
  }, [
    hintArrow,
    setHintArrow,
    workspace,
    isBotThinking,
    effectiveTerminal,
    lectureSpoilerMask,
    mistakeDrillState?.active,
    playOpponentMode,
    turn,
    playHumanCamp,
    pieces,
    multiPvData.lines,
    engineStatus,
    isAnalyzing,
    setStatusMessage,
  ]);

  const handleTransferPlayToStudy = useCallback(() => {
    const cfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap);
    const handicapLabel =
      handicap === 'even'
        ? '分先'
        : handicap === 'move-first'
          ? '让先'
          : handicap === 'left-horse'
            ? '让左马'
            : '让双马';
    const tierLabel =
      skillTier === 'scholar'
        ? '初级'
        : skillTier === 'strategist'
          ? '中级'
          : skillTier === 'grandmaster'
            ? '高级'
            : '大师';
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
        event: isLocalPvp ? `实战对弈 · 本地双人 (${handicapLabel})` : `实战对弈 · 人机 (${handicapLabel})`,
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
    setRightTab('moves');
    setTerminalOutcome(null);
    setManualTerminalOutcome(null);
    setTerminalDismissed(false);
    setIsAnalyzing(false);
    setReviewRuntime(null);
    setReviewAccuracy({ red: null, black: null });
    setStatusMessage(
      mainMoves.length > 0 ? `已携带 ${mainMoves.length} 手实战对局转入拆棋复盘` : '已转入拆棋复盘',
    );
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

  const handleSelectSetupTemplate = useCallback(
    (template: { camp: Camp; type: PieceType } | null) => {
      setSetupSelectedTemplate(template);
      setSetupPlacementError(null);
    },
    [],
  );
  const handleChangeSetupTurn = useCallback((nextCamp: Camp) => {
    setSetupTurn(nextCamp);
    setSetupPlacementError(null);
    setIllegalMoveWarning(null);
  }, []);
  const handleClearSetupToKings = useCallback(() => {
    setSetupPlacementError(null);
    setIllegalMoveWarning(null);
    setPieces(createKingsOnlyPieces());
  }, [setPieces]);
  const handleResetSetupInitial = useCallback(() => {
    setSetupPlacementError(null);
    setIllegalMoveWarning(null);
    setPieces(createInitialPieces());
    setSetupTurn('red');
  }, [setPieces]);
  const handleMirrorSetup = useCallback(() => {
    setSetupPlacementError(null);
    setIllegalMoveWarning(null);
    setPieces((prev) => prev.map((pc) => ({ ...pc, col: 8 - pc.col })));
    playWoodClackSound(false, 4, 4, soundEnabled);
  }, [setPieces, soundEnabled]);
  const handleApplySetupFen = useCallback(
    (fenText: string): boolean => {
      const parsed = parseFenToPieces(fenText);
      if (!parsed) return false;
      setSetupPlacementError(null);
      setIllegalMoveWarning(null);
      setSetupSelectedTemplate(null);
      setPieces(parsed.pieces);
      setSetupTurn(parsed.turn);
      return true;
    },
    [setPieces],
  );
  const handleFinishSetup = useCallback(() => {
    if (!setupValidation.isValid) {
      playInvalidWarningSound(soundEnabled);
      setSetupPlacementError(setupValidation.reason || '当前局面存在不合法站位，请先修正');
      return;
    }
    setSetupPlacementError(null);
    const base = pieces.map((pc) => ({ ...pc }));
    const freshTree = buildMoveTreeFromLinearMoves([], undefined, 0);
    const snap: StudySnapshot = {
      pieces: base,
      basePieces: base,
      baseTurn: setupTurn,
      turn: setupTurn,
      mainMoves: [],
      variationMoves: null,
      branchOriginPly: null,
      ply: 0,
      metadata: {
        ...metadata,
        redPlayer: '红方',
        blackPlayer: '黑方',
        event: '局面编辑',
        opening: '自定义编辑局面',
        result: '进行中',
        isFavorite: false,
      },
      activeLibraryGameId: null,
      flipped,
      moveTree: serializeMoveTreeToCompact(freshTree),
    };
    cancelActiveGameReview();
    applyStudySnapshot(snap);
    studySnapRef.current = snap;
    saveStudySnapshot(snap);
    setWorkspace('study');
    setRightTab('moves');
    setTerminalOutcome(null);
    setManualTerminalOutcome(null);
    setTerminalDismissed(false);
    setIsAnalyzing(false);
    setReviewRuntime(null);
    setReviewAccuracy({ red: null, black: null });
    setStatusMessage('摆子已转入拆棋复盘，分析尚未开始');
  }, [
    setupValidation,
    soundEnabled,
    pieces,
    setupTurn,
    metadata,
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

  const handleFinishSetupToPlay = useCallback(() => {
    if (!setupValidation.isValid) {
      playInvalidWarningSound(soundEnabled);
      setSetupPlacementError(setupValidation.reason || '当前局面存在不合法站位，请先修正');
      return;
    }
    cancelActiveGameReview();
    const customPieces = pieces.map((pc) => ({ ...pc }));
    const customTurn = setupTurn;
    sessionsRef.current.play = null;
    updatePlayCustomPosition({ pieces: customPieces, turn: customTurn });
    setSetupPlacementError(null);
    setWorkspace('play');
    setIsReplaying(false);
    setSelectedPieceId(null);
    setLegalTargets([]);
    setHintArrow(null);
    setHoveredArrow(null);
    setRetryMistakePly(null);
    setRetryFeedback(null);
    setCheckSealEffect(null);
    setIllegalMoveWarning(null);
    setTerminalOutcome(null);
    setTerminalDismissed(false);
    setManualTerminalOutcome(null);
    setDismissedDrawClaimKey(null);
    setPlayActionNotice(null);
    setSessionStartPieces(customPieces.map((pc) => ({ ...pc })));
    setSessionStartTurn(customTurn);
    setPieces(customPieces);
    setMainMoves([]);
    setVariationMoves(null);
    setBranchOriginPly(null);
    setCurrentPly(0);
    setTurn(customTurn);
    setFlipped(playOpponentMode === 'ai' && playHumanCamp === 'black');
    setIsAnalyzing(false);
    resetClocksForPreset();
    botSearchGenRef.current += 1;
    setIsBotThinking(false);
    const aiCamp: Camp | null =
      playOpponentMode === 'ai' ? (playHumanCamp === 'red' ? 'black' : 'red') : null;
    pendingEngineReplyRef.current = !!aiCamp && customTurn === aiCamp;
  }, [
    setupValidation,
    soundEnabled,
    cancelActiveGameReview,
    pieces,
    setupTurn,
    updatePlayCustomPosition,
    setWorkspace,
    setIsReplaying,
    setSelectedPieceId,
    setLegalTargets,
    setHintArrow,
    setHoveredArrow,
    setRetryMistakePly,
    setRetryFeedback,
    setTerminalOutcome,
    setTerminalDismissed,
    setManualTerminalOutcome,
    setSessionStartPieces,
    setSessionStartTurn,
    setPieces,
    setMainMoves,
    setVariationMoves,
    setBranchOriginPly,
    setCurrentPly,
    setTurn,
    setFlipped,
    playOpponentMode,
    playHumanCamp,
    setIsAnalyzing,
    resetClocksForPreset,
    botSearchGenRef,
    setIsBotThinking,
    pendingEngineReplyRef,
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
    const clockTimeoutNow = workspace === 'play' && manualTerminalOutcome?.kind === 'timeout';
    let canUndo = true;
    let undoReason = '';
    const undoLabelTitle =
      playOpponentMode === 'ai' ? '悔棋（撤回至我方上一回合）' : '悔棋（撤回上一手）';
    if (isBotThinking) {
      canUndo = false;
      undoReason = '电脑正在思考应手，请稍候';
    } else if (clockTimeoutNow) {
      canUndo = false;
      undoReason = '棋钟已超时判负，请点击「重开」开始新局';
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

  return {
    playOpponentMode,
    playHumanCamp,
    handicap,
    skillTier,
    setSkillTier,
    playCustomPosition,
    playActionNotice,
    checkAttackLines,
    checkSealEffect,
    illegalCheckCamp,
    illegalMoveWarning,
    setupSelectedTemplate,
    setupTurn,
    setupPlacementError,
    setupValidation,
    effectiveTerminal,
    drawClaimPrompt,
    isClockWorkspaceActive,
    navFlags,
    getPlaySetupConfig,
    handleSwitchWorkspace,
    handleStartPlayGame,
    handleJumpPly,
    handleSelectTreeNode,
    handlePromoteVariationNode,
    handleReorderVariationNode,
    handleDeleteVariationNode,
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
    handlePlayResign,
    handlePlayOfferDraw,
    handleChangeClockPreset,
    handleToggleClockPaused,
    handleUpdateMoveAnnotation,
    handleUserEditedBoardAnnotations,
    handleUndoMove,
    handleNewGame,
    handleTriggerHint,
    handleTransferPlayToStudy,
    handleSelectSetupTemplate,
    handleChangeSetupTurn,
    handleClearSetupToKings,
    handleResetSetupInitial,
    handleMirrorSetup,
    handleApplySetupFen,
    handleFinishSetup,
    handleFinishSetupToPlay,
  };
}
