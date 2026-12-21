import type React from 'react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { PIECE_LABELS, PIECE_QUOTA_BY_TYPE } from '../constants/xiangqiConstants';
import type { WorkspaceSessionBag } from '../state/workspaceSessions';
import { saveStudySnapshot, type StudySnapshot } from '../studySession';
import type {
  Camp,
  GameMetadata,
  GameTerminalState,
  MoveRecord,
  MoveTreeState,
  MultiPVArrow,
  Piece,
  PieceType,
  PlayOpponentMode,
  Position,
  SetupValidationResult,
  WorkspaceMode,
} from '../types/xiangqi';
import type { GameReviewRuntime } from '../gameReview';
import { buildMoveTreeFromLinearMoves, serializeMoveTreeToCompact } from '../utils/moveTree';
import {
  createInitialPieces,
  createKingsOnlyPieces,
  getPieceAt,
  isSetupPiecePlacementAllowed,
  parseFenToPieces,
  playInvalidWarningSound,
  playWoodClackSound,
  validateSetupPosition,
} from '../utils/xiangqiRules';

function validateSetupPiecesStrict(
  pieces: Piece[],
  setupTurn: Camp,
): SetupValidationResult {
  const base = validateSetupPosition(pieces, setupTurn);
  if (!base.isValid) return base;

  const occupied = new Set<number>();
  const counts: Record<string, number> = {};

  for (const pc of pieces) {
    const key = pc.row * 9 + pc.col;
    if (occupied.has(key)) {
      return {
        ...base,
        isValid: false,
        reason: '盘面存在重叠棋子，请重新摆子或检查 FEN',
      };
    }
    occupied.add(key);

    const quotaKey = `${pc.camp}:${pc.type}`;
    const nextCount = (counts[quotaKey] || 0) + 1;
    counts[quotaKey] = nextCount;
    const maxQuota = PIECE_QUOTA_BY_TYPE[pc.type];
    if (nextCount > maxQuota) {
      const campName = pc.camp === 'red' ? '红' : '黑';
      const pieceName = PIECE_LABELS[pc.camp][pc.type].simplified;
      return {
        ...base,
        isValid: false,
        reason: `${campName}${pieceName}数量超出上限（最多 ${maxQuota} 枚）`,
      };
    }

    const placement = isSetupPiecePlacementAllowed(pc.camp, pc.type, pc.row, pc.col);
    if (!placement.allowed) {
      return {
        ...base,
        isValid: false,
        reason: placement.reason || '存在不符合象棋规例的棋子站位',
      };
    }
  }

  return base;
}

export interface UseSetupControllerArgs {
  workspace: WorkspaceMode;
  soundEnabled: boolean;
  pieces: Piece[];
  setPieces: React.Dispatch<React.SetStateAction<Piece[]>>;
  metadata: GameMetadata;
  flipped: boolean;
  playOpponentMode: PlayOpponentMode;
  playHumanCamp: Camp;
  sessionsRef: React.MutableRefObject<WorkspaceSessionBag>;
  updatePlayCustomPosition: (next: { pieces: Piece[]; turn: Camp } | null) => void;
  studySnapRef: React.MutableRefObject<StudySnapshot | null>;
  applyStudySnapshot: (snap: StudySnapshot | null) => void;
  cancelActiveGameReview: () => void;
  setWorkspace: React.Dispatch<React.SetStateAction<WorkspaceMode>>;
  setRightTab: React.Dispatch<React.SetStateAction<'moves' | 'review' | 'opening'>>;
  setIsReplaying: React.Dispatch<React.SetStateAction<boolean>>;
  setSelectedPieceId: React.Dispatch<React.SetStateAction<string | null>>;
  setLegalTargets: React.Dispatch<React.SetStateAction<Position[]>>;
  setHintArrow: React.Dispatch<React.SetStateAction<MultiPVArrow | null>>;
  setHoveredArrow: React.Dispatch<React.SetStateAction<MultiPVArrow | null>>;
  setRetryMistakePly: React.Dispatch<React.SetStateAction<number | null>>;
  setRetryFeedback: React.Dispatch<React.SetStateAction<string | null>>;
  setCheckSealEffect: React.Dispatch<React.SetStateAction<{ id: number; camp: Camp } | null>>;
  setIllegalMoveWarning: React.Dispatch<React.SetStateAction<string | null>>;
  setTerminalOutcome: React.Dispatch<React.SetStateAction<GameTerminalState | null>>;
  setManualTerminalOutcome: React.Dispatch<React.SetStateAction<GameTerminalState | null>>;
  setTerminalDismissed: React.Dispatch<React.SetStateAction<boolean>>;
  setDismissedDrawClaimKey: React.Dispatch<React.SetStateAction<string | null>>;
  setPlayActionNotice: React.Dispatch<React.SetStateAction<string | null>>;
  setIsAnalyzing: React.Dispatch<React.SetStateAction<boolean>>;
  setReviewRuntime: React.Dispatch<React.SetStateAction<GameReviewRuntime | null>>;
  setReviewAccuracy: React.Dispatch<
    React.SetStateAction<{ red: number | null; black: number | null }>
  >;
  setSessionStartPieces: React.Dispatch<React.SetStateAction<Piece[]>>;
  setSessionStartTurn: React.Dispatch<React.SetStateAction<Camp>>;
  setMainMoves: React.Dispatch<React.SetStateAction<MoveRecord[]>>;
  setVariationMoves: React.Dispatch<React.SetStateAction<MoveRecord[] | null>>;
  setBranchOriginPly: React.Dispatch<React.SetStateAction<number | null>>;
  setCurrentPly: React.Dispatch<React.SetStateAction<number>>;
  setTurn: React.Dispatch<React.SetStateAction<Camp>>;
  setFlipped: React.Dispatch<React.SetStateAction<boolean>>;
  resetClocksForPreset: () => void;
  cancelBotThinking: () => void;
  pendingEngineReplyRef: React.MutableRefObject<boolean>;
  setStatusMessage: React.Dispatch<React.SetStateAction<string>>;
}

export function useSetupController(a: UseSetupControllerArgs) {
  const {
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
  } = a;

  const [setupSelectedTemplate, setSetupSelectedTemplate] = useState<{
    camp: Camp;
    type: PieceType;
  } | null>(null);
  const [setupTurn, setSetupTurn] = useState<Camp>('red');
  const [setupPlacementError, setSetupPlacementError] = useState<string | null>(null);
  const pieceSeqRef = useRef(0);

  const setupValidation = useMemo(
    () =>
      workspace === 'setup'
        ? validateSetupPiecesStrict(pieces, setupTurn)
        : {
            isValid: true,
            reason: null,
            hasBothGenerals: true,
            generalsFacing: false,
            inactiveCampInCheck: null,
          },
    [workspace, pieces, setupTurn],
  );

  const handleSetupIntersection = useCallback(
    (row: number, col: number) => {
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
        return;
      }
      if (!setupSelectedTemplate) return;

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
      pieceSeqRef.current += 1;
      const nextId = `setup-${setupSelectedTemplate.camp}-${setupSelectedTemplate.type}-${pieceSeqRef.current}`;
      setPieces((prev) => [
        ...prev,
        {
          id: nextId,
          camp: setupSelectedTemplate.camp,
          type: setupSelectedTemplate.type,
          row,
          col,
        },
      ]);
      if (currentCount + 1 >= quotaMax) setSetupSelectedTemplate(null);
    },
    [pieces, setupSelectedTemplate, soundEnabled, setIllegalMoveWarning, setPieces],
  );

  const handleSelectSetupTemplate = useCallback(
    (template: { camp: Camp; type: PieceType } | null) => {
      setSetupSelectedTemplate(template);
      setSetupPlacementError(null);
    },
    [],
  );

  const handleChangeSetupTurn = useCallback(
    (nextCamp: Camp) => {
      setSetupTurn(nextCamp);
      setSetupPlacementError(null);
      setIllegalMoveWarning(null);
    },
    [setIllegalMoveWarning],
  );

  const handleClearSetupToKings = useCallback(() => {
    setSetupPlacementError(null);
    setIllegalMoveWarning(null);
    setSetupSelectedTemplate(null);
    setPieces(createKingsOnlyPieces());
  }, [setIllegalMoveWarning, setPieces]);

  const handleResetSetupInitial = useCallback(() => {
    setSetupPlacementError(null);
    setIllegalMoveWarning(null);
    setSetupSelectedTemplate(null);
    setPieces(createInitialPieces());
    setSetupTurn('red');
  }, [setIllegalMoveWarning, setPieces]);

  const handleMirrorSetup = useCallback(() => {
    setSetupPlacementError(null);
    setIllegalMoveWarning(null);
    setPieces((prev) => prev.map((pc) => ({ ...pc, col: 8 - pc.col })));
    playWoodClackSound(false, 4, 4, soundEnabled);
  }, [setIllegalMoveWarning, setPieces, soundEnabled]);

  const handleApplySetupFen = useCallback(
    (fenText: string): boolean => {
      const parsed = parseFenToPieces(fenText);
      if (!parsed) return false;
      sessionsRef.current.setup = null;
      setSetupPlacementError(null);
      setIllegalMoveWarning(null);
      setSetupSelectedTemplate(null);
      setPieces(parsed.pieces);
      setSetupTurn(parsed.turn);
      return true;
    },
    [sessionsRef, setIllegalMoveWarning, setPieces],
  );

  const handleFinishSetup = useCallback(() => {
    if (!setupValidation.isValid) {
      playInvalidWarningSound(soundEnabled);
      setSetupPlacementError(setupValidation.reason || '当前局面存在不合法站位，请先修正');
      return;
    }
    setSetupPlacementError(null);
    setSetupSelectedTemplate(null);
    sessionsRef.current.setup = null;
    const base = pieces.map((pc) => ({ ...pc }));
    const freshTree: MoveTreeState = buildMoveTreeFromLinearMoves([], undefined, 0);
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
    sessionsRef,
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
    cancelBotThinking();
    const customPieces = pieces.map((pc) => ({ ...pc }));
    const customTurn = setupTurn;
    sessionsRef.current.play = null;
    sessionsRef.current.setup = null;
    updatePlayCustomPosition({ pieces: customPieces, turn: customTurn });
    setSetupPlacementError(null);
    setSetupSelectedTemplate(null);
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
    const aiCamp: Camp | null =
      playOpponentMode === 'ai' ? (playHumanCamp === 'red' ? 'black' : 'red') : null;
    pendingEngineReplyRef.current = !!aiCamp && customTurn === aiCamp;
  }, [
    setupValidation,
    soundEnabled,
    cancelActiveGameReview,
    cancelBotThinking,
    pieces,
    setupTurn,
    sessionsRef,
    updatePlayCustomPosition,
    setWorkspace,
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
    setTerminalDismissed,
    setManualTerminalOutcome,
    setDismissedDrawClaimKey,
    setPlayActionNotice,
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
    pendingEngineReplyRef,
  ]);

  return {
    setupSelectedTemplate,
    setSetupSelectedTemplate,
    setupTurn,
    setSetupTurn,
    setupPlacementError,
    setSetupPlacementError,
    setupValidation,
    handleSetupIntersection,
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
