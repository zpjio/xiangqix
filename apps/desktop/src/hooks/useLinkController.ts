import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { isTauriRuntime } from '../engineBridge';
import { parseUciMove } from '../fenAdapter';
import {
  defaultLinkConfig,
  linkAcceptAutoplayRisk,
  linkConfirmAutoplaySession,
  linkGetConfig,
  linkPause,
  linkResume,
  linkSetConfig,
  linkSetMode,
  linkStart,
  linkStop,
  linkSyncOurTurn,
} from '../linkBridge';
import type { PendingLinkMove } from '../sessionLoad';
import type {
  LinkConfig,
  LinkEventDto,
  LinkMode,
  LinkUiState,
  SourceSpecDto,
} from '../types/link';
import type {
  Camp,
  MoveRecord,
  MoveTreeState,
  MultiPVArrow,
  Piece,
  WorkspaceMode,
} from '../types/xiangqi';
import {
  appendOrPromoteMainlineMove,
  buildMoveTreeFromLinearMoves,
  getActiveBranchTimeline,
  getMainlineNodes,
} from '../utils/moveTree';
import {
  formatChineseMoveNotation,
  getPieceAt,
  getSafeLegalMovesForPiece,
  isCampInCheck,
  parseFenToPieces,
} from '../utils/xiangqiRules';

const LINK_DRAIN_BATCH_LIMIT = 8;

export const initialLinkUiState: LinkUiState = {
  active: false,
  sessionState: 'idle',
  turnPhase: null,
  mode: 'observe',
  ourSide: null,
  autoplayActive: false,
  autoplaySessionConfirmed: false,
  targetLabel: '',
  epoch: 0,
  ply: 0,
  lastFen: null,
  lastOrientation: null,
  confidencePct: null,
  decisionUci: null,
  decisionSource: null,
  decisionScoreCp: null,
  budgetMs: null,
  resyncPrompt: null,
  lastWarning: null,
  preview: null,
  diagnostics: null,
  unreadCount: 0,
};

export type LinkUiAction =
  | { type: 'session_started'; targetLabel: string }
  | { type: 'session_stopped' }
  | { type: 'event'; event: LinkEventDto }
  | { type: 'set_unread'; count: number }
  | { type: 'set_autoplay_confirmed'; confirmed: boolean }
  | { type: 'clear_resync_prompt' }
  | { type: 'clear_warning' };

export function linkReducer(state: LinkUiState, action: LinkUiAction): LinkUiState {
  switch (action.type) {
    case 'session_started':
      return {
        ...initialLinkUiState,
        active: true,
        sessionState: 'acquiring',
        targetLabel: action.targetLabel,
      };
    case 'session_stopped':
      return {
        ...initialLinkUiState,
      };
    case 'set_unread':
      return { ...state, unreadCount: action.count };
    case 'set_autoplay_confirmed':
      return { ...state, autoplaySessionConfirmed: action.confirmed };
    case 'clear_resync_prompt':
      return { ...state, resyncPrompt: null };
    case 'clear_warning':
      return { ...state, lastWarning: null };
    case 'event': {
      const ev = action.event;
      switch (ev.type) {
        case 'state_changed':
          return {
            ...state,
            active: ev.state !== 'idle',
            sessionState: ev.state,
            turnPhase: ev.phase,
            mode: ev.mode,
            ourSide:
              ev.our_side === 'red' || ev.our_side === 'black' ? ev.our_side : state.ourSide,
            epoch: ev.epoch,
            autoplayActive: ev.autoplay_active,
            autoplaySessionConfirmed: ev.autoplay_active
              ? true
              : ev.mode !== 'auto_play'
                ? false
                : state.autoplaySessionConfirmed,
            lastWarning: ev.reason ?? state.lastWarning,
          };
        case 'position_confirmed':
          return {
            ...state,
            ply: ev.ply,
            lastFen: ev.fen,
            lastOrientation: ev.orientation,
            confidencePct: ev.confidence_pct ?? state.confidencePct,
            decisionUci: null,
            decisionSource: null,
            decisionScoreCp: null,
            budgetMs: null,
            resyncPrompt: null,
          };
        case 'decision':
          return {
            ...state,
            decisionUci: ev.uci,
            decisionSource: ev.source,
            decisionScoreCp: ev.score_cp,
            budgetMs: ev.budget_ms,
          };
        case 'resync_suggested':
          return {
            ...state,
            resyncPrompt: { fen: ev.fen, message: ev.message },
          };
        case 'warning':
          return {
            ...state,
            lastWarning: ev.message,
          };
        case 'diagnostics':
          return {
            ...state,
            confidencePct: ev.confidence_pct ?? state.confidencePct,
            diagnostics: {
              fps: ev.fps,
              latencyP95Ms: ev.latency_p95_ms,
              recognizer: ev.recognizer,
              hasTemplates: Boolean(ev.has_templates),
              piecesReady: Boolean(ev.pieces_ready),
              isAnimating: Boolean(ev.is_animating),
              followStatus: ev.follow_status ?? '',
            },
          };
        case 'preview':
          return {
            ...state,
            preview: {
              jpegBase64: ev.jpeg_base64,
              width: ev.width,
              height: ev.height,
              geometry: ev.geometry,
            },
          };
        case 'game_over':
          return {
            ...state,
            sessionState: 'game_over',
            autoplayActive: false,
            lastWarning: `对局结束（${ev.result}）：已入最近对局，也可保存当前棋谱`,
          };
        default:
          return state;
      }
    }
  }
}

function applyUciLocally(
  pieces: Piece[],
  turn: Camp,
  uci: string,
): { nextPieces: Piece[]; nextTurn: Camp; record: MoveRecord } | null {
  const parsed = parseUciMove(uci);
  if (!parsed) return null;
  const moving = getPieceAt(pieces, parsed.from.row, parsed.from.col);
  if (!moving || moving.camp !== turn) return null;
  const legal = getSafeLegalMovesForPiece(moving, pieces);
  if (!legal.some((sq) => sq.row === parsed.to.row && sq.col === parsed.to.col)) {
    return null;
  }
  const captured = getPieceAt(pieces, parsed.to.row, parsed.to.col);
  const nextPieces = pieces
    .filter((pc) => !(pc.row === parsed.to.row && pc.col === parsed.to.col))
    .map((pc) =>
      pc.id === moving.id ? { ...pc, row: parsed.to.row, col: parsed.to.col } : pc,
    );
  const nextTurn: Camp = moving.camp === 'red' ? 'black' : 'red';
  const record: MoveRecord = {
    ply: 0,
    piece: { ...moving },
    from: parsed.from,
    to: parsed.to,
    captured: captured ? { ...captured } : undefined,
    notation: formatChineseMoveNotation(moving, parsed.from, parsed.to, pieces),
    inCheck: isCampInCheck(nextPieces, nextTurn) !== null,
    piecesSnapshot: nextPieces.map((pc) => ({ ...pc })),
  };
  return { nextPieces, nextTurn, record };
}

function mainlineTipBoard(
  tree: MoveTreeState,
  sessionStartPieces: Piece[],
  sessionStartTurn: Camp,
): { pieces: Piece[]; turn: Camp } {
  const mainNodes = getMainlineNodes(tree);
  const tip = mainNodes.length > 0 ? mainNodes[mainNodes.length - 1] : null;
  if (!tip?.move) {
    return {
      pieces: sessionStartPieces.map((pc) => ({ ...pc })),
      turn: sessionStartTurn,
    };
  }
  return {
    pieces: tip.move.piecesSnapshot.map((pc) => ({ ...pc })),
    turn: tip.move.piece.camp === 'red' ? 'black' : 'red',
  };
}

export interface UseLinkControllerParams {
  workspace: WorkspaceMode;
  workspaceRef: React.MutableRefObject<WorkspaceMode>;
  pieces: Piece[];
  turn: Camp;
  sessionStartPieces: Piece[];
  sessionStartTurn: Camp;
  rememberSessionStart: (pieces: Piece[], turn: Camp) => void;
  setStudyResetNonce: React.Dispatch<React.SetStateAction<number>>;
  applyStudyMoveTree: (tree: MoveTreeState, basePieces?: Piece[], baseTurn?: Camp) => void;
  studyMoveTree: MoveTreeState;
  setSelectedPieceId: React.Dispatch<React.SetStateAction<string | null>>;
  setHintArrow?: React.Dispatch<React.SetStateAction<MultiPVArrow | null>>;
  setFlipped: React.Dispatch<React.SetStateAction<boolean>>;
  setStatusMessage: React.Dispatch<React.SetStateAction<string>>;
  setWorkspace: React.Dispatch<React.SetStateAction<WorkspaceMode>>;
  setIsAnalyzing?: React.Dispatch<React.SetStateAction<boolean>>;
}

export function useLinkController({
  workspace,
  workspaceRef,
  pieces,
  turn,
  sessionStartPieces,
  sessionStartTurn,
  rememberSessionStart,
  setStudyResetNonce,
  applyStudyMoveTree,
  studyMoveTree,
  setSelectedPieceId,
  setHintArrow,
  setFlipped,
  setStatusMessage,
  setWorkspace,
  setIsAnalyzing,
}: UseLinkControllerParams) {
  const [uiState, dispatch] = useReducer(linkReducer, initialLinkUiState);
  const [config, setConfig] = useState<LinkConfig>(defaultLinkConfig);
  const uiModeRef = useRef<LinkMode>(initialLinkUiState.mode);
  uiModeRef.current = uiState.mode;
  const pendingMovesRef = useRef<PendingLinkMove[]>([]);
  const [drainPaused, setDrainPaused] = useState(false);
  const isDrainingRef = useRef(false);
  const boardStateRef = useRef({ pieces, turn });
  boardStateRef.current = { pieces, turn };
  const sessionStartRef = useRef({ pieces: sessionStartPieces, turn: sessionStartTurn });
  sessionStartRef.current = { pieces: sessionStartPieces, turn: sessionStartTurn };
  const studyMoveTreeRef = useRef(studyMoveTree);
  studyMoveTreeRef.current = studyMoveTree;

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void linkGetConfig()
      .then((cfg) => setConfig(cfg))
      .catch(() => {});
  }, []);

  const applyLinkMove = useCallback(
    (ev: PendingLinkMove): boolean => {
      if (workspaceRef.current !== 'study') {
        return false;
      }
      if (ev.isNewGame || !ev.uci) {
        if (!ev.fen) return false;
        const parsed = parseFenToPieces(ev.fen);
        if (!parsed) return false;
        const freshTree = buildMoveTreeFromLinearMoves([], undefined, 0);
        rememberSessionStart(parsed.pieces, parsed.turn);
        setStudyResetNonce((n) => n + 1);
        boardStateRef.current = { pieces: parsed.pieces, turn: parsed.turn };
        applyStudyMoveTree(freshTree, parsed.pieces, parsed.turn);
        setSelectedPieceId(null);
        if (ev.orientation) {
          setFlipped(ev.orientation === 'black_bottom');
        }
        return true;
      }

      const tree = studyMoveTreeRef.current;
      const onVariation = getActiveBranchTimeline(tree).isVariationActive;
      const tipBoard = mainlineTipBoard(
        tree,
        sessionStartRef.current.pieces,
        sessionStartRef.current.turn,
      );
      // Always append against the mainline tip so exploration doesn't block sync.
      const applied = applyUciLocally(tipBoard.pieces, tipBoard.turn, ev.uci);
      if (!applied) {
        if (onVariation) {
          setStatusMessage('主谱无法续着外部着法，请点「回主谱」后再同步');
        }
        return false;
      }

      const nextTree = appendOrPromoteMainlineMove(tree, applied.record, {
        preserveActive: onVariation,
      });
      studyMoveTreeRef.current = nextTree;
      if (onVariation) {
        // Keep the exploration board; only grow the mainline in the tree.
        applyStudyMoveTree(nextTree);
      } else {
        boardStateRef.current = {
          pieces: applied.nextPieces,
          turn: applied.nextTurn,
        };
        applyStudyMoveTree(nextTree, undefined, undefined);
        setSelectedPieceId(null);
      }
      return true;
    },
    [
      workspaceRef,
      rememberSessionStart,
      setStudyResetNonce,
      applyStudyMoveTree,
      setSelectedPieceId,
      setFlipped,
      setStatusMessage,
    ],
  );

  // Drain queued moves in batches (local apply, no per-move IPC).
  useEffect(() => {
    if (
      workspace !== 'study' ||
      !uiState.active ||
      uiState.unreadCount === 0 ||
      drainPaused ||
      isDrainingRef.current
    ) {
      return;
    }
    if (pendingMovesRef.current.length === 0) return;
    isDrainingRef.current = true;
    try {
      let applied = 0;
      while (applied < LINK_DRAIN_BATCH_LIMIT && pendingMovesRef.current.length > 0) {
        const nextEv = pendingMovesRef.current[0];
        if (!nextEv) break;
        const ok = applyLinkMove(nextEv);
        if (!ok) {
          setDrainPaused(true);
          break;
        }
        pendingMovesRef.current.shift();
        applied += 1;
      }
      dispatch({ type: 'set_unread', count: pendingMovesRef.current.length });
    } finally {
      isDrainingRef.current = false;
    }
  }, [workspace, uiState.active, uiState.unreadCount, drainPaused, pieces, turn, applyLinkMove]);

  const handleLinkEvent = useCallback(
    (ev: LinkEventDto) => {
      dispatch({ type: 'event', event: ev });
      if (ev.type === 'position_confirmed') {
        setHintArrow?.(null);
        pendingMovesRef.current.push({
          uci: ev.uci ?? undefined,
          fen: ev.fen,
          isNewGame: ev.is_new_game,
          orientation: ev.orientation,
        });
        setDrainPaused(false);
        dispatch({ type: 'set_unread', count: pendingMovesRef.current.length });
        if (workspaceRef.current !== 'study') {
          setStatusMessage('连线发现新局面/着法，切回「拆棋复盘」将自动同步');
        }
      } else if (ev.type === 'decision') {
        // AutoPlay only: Observe uses study MultiPV arrows instead.
        if (uiModeRef.current !== 'auto_play') return;
        const parsed = parseUciMove(ev.uci);
        if (parsed) {
          const cur = boardStateRef.current;
          const moving = getPieceAt(cur.pieces, parsed.from.row, parsed.from.col);
          const scoreText =
            ev.score_cp !== null
              ? `${ev.score_cp >= 0 ? '+' : ''}${(ev.score_cp / 100).toFixed(2)}`
              : ev.source;
          setHintArrow?.({
            rank: 1,
            from: parsed.from,
            to: parsed.to,
            scoreText,
            notation: moving
              ? formatChineseMoveNotation(moving, parsed.from, parsed.to, cur.pieces)
              : '',
          });
        }
      } else if (ev.type === 'warning') {
        setStatusMessage(ev.message);
      } else if (ev.type === 'game_over') {
        setStatusMessage(`对局结束（${ev.result}）：已入最近对局，也可保存当前棋谱`);
      } else if (ev.type === 'state_changed') {
        const mode = ev.mode === 'assist' ? 'observe' : ev.mode;
        uiModeRef.current = mode;
        setConfig((prev) => (prev.mode === mode ? prev : { ...prev, mode }));
        if (ev.reason) {
          setStatusMessage(ev.reason);
        }
      }
    },
    [workspaceRef, setStatusMessage, setHintArrow],
  );

  const startSession = useCallback(
    async (spec: SourceSpecDto, label: string, profileId: string | null = null) => {
      const preConfirmedAutoplay =
        uiState.autoplaySessionConfirmed && config.mode === 'auto_play';
      pendingMovesRef.current = [];
      setDrainPaused(false);
      setHintArrow?.(null);
      dispatch({ type: 'session_started', targetLabel: label });
      await linkStart(spec, profileId, handleLinkEvent);
      if (preConfirmedAutoplay) {
        await linkConfirmAutoplaySession(true);
        dispatch({ type: 'set_autoplay_confirmed', confirmed: true });
      }
      setWorkspace('study');
      if (!preConfirmedAutoplay && config.mode !== 'auto_play') {
        setIsAnalyzing?.(true);
      }
      setStatusMessage(
        preConfirmedAutoplay
          ? `已开启连线（自动走棋已确认）：${label}`
          : `已开启连线（默认观棋）：${label}`,
      );
    },
    [
      uiState.autoplaySessionConfirmed,
      config.mode,
      handleLinkEvent,
      setWorkspace,
      setStatusMessage,
      setHintArrow,
      setIsAnalyzing,
    ],
  );

  const stopSession = useCallback(async () => {
    try {
      await linkStop();
    } catch {
      /* ignore */
    }
    pendingMovesRef.current = [];
    setDrainPaused(false);
    setHintArrow?.(null);
    dispatch({ type: 'session_stopped' });
    setStatusMessage('已断开连线');
  }, [setStatusMessage, setHintArrow]);

  const pauseSession = useCallback(async () => {
    await linkPause();
  }, []);

  const resumeSession = useCallback(async () => {
    await linkResume();
  }, []);

  const updateConfig = useCallback(async (next: LinkConfig) => {
    const saved = await linkSetConfig(next);
    setConfig(saved);
    return saved;
  }, []);

  const changeMode = useCallback(async (mode: LinkMode) => {
    const updated = await linkSetMode(mode);
    setConfig(updated);
    if (mode !== 'auto_play') {
      setIsAnalyzing?.(true);
    }
    return updated;
  }, [setIsAnalyzing]);

  const acceptAutoplayRisk = useCallback(async () => {
    const updated = await linkAcceptAutoplayRisk();
    setConfig(updated);
    return updated;
  }, []);

  const confirmAutoplaySession = useCallback(async (confirmed: boolean) => {
    await linkConfirmAutoplaySession(confirmed);
    dispatch({ type: 'set_autoplay_confirmed', confirmed });
  }, []);

  const resumeDrain = useCallback(() => {
    setDrainPaused(false);
  }, []);

  const syncNextQueuedMove = useCallback(() => {
    const queued = pendingMovesRef.current.shift();
    dispatch({ type: 'set_unread', count: pendingMovesRef.current.length });
    if (!queued) {
      void linkSyncOurTurn().catch(() => {});
      setStatusMessage(
        '已请求同步：若仍在寻窗/同步中，请打开「校准与预览」点「同步当前画面」',
      );
      return;
    }
    const ok = applyLinkMove(queued);
    if (ok) {
      setDrainPaused(false);
      setStatusMessage('已同步连线下一手');
    } else {
      pendingMovesRef.current.unshift(queued);
      dispatch({ type: 'set_unread', count: pendingMovesRef.current.length });
      setStatusMessage('暂存着法与当前主谱不匹配，可先「回主谱」再同步');
    }
  }, [applyLinkMove, setStatusMessage]);

  return {
    uiState,
    config,
    drainPaused,
    resumeDrain,
    startSession,
    stopSession,
    pauseSession,
    resumeSession,
    updateConfig,
    changeMode,
    acceptAutoplayRisk,
    confirmAutoplaySession,
    syncNextQueuedMove,
    clearResyncPrompt: () => dispatch({ type: 'clear_resync_prompt' }),
  };
}
