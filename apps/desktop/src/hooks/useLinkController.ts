import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { applyMoveFen, isTauriRuntime } from '../engineBridge';
import { boardFen, moveToUci, parseUciMove } from '../fenAdapter';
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
import type { Camp, MoveTreeState, MultiPVArrow, Piece, Position, WorkspaceMode } from '../types/xiangqi';
import { buildMoveTreeFromLinearMoves } from '../utils/moveTree';
import { parseFenToPieces } from '../utils/xiangqiRules';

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
            lastWarning: `对局结束（${ev.result}）：${ev.reason}`,
          };
        default:
          return state;
      }
    }
  }
}

export interface UseLinkControllerParams {
  workspace: WorkspaceMode;
  workspaceRef: React.MutableRefObject<WorkspaceMode>;
  pieces: Piece[];
  turn: Camp;
  rememberSessionStart: (pieces: Piece[], turn: Camp) => void;
  setStudyResetNonce: React.Dispatch<React.SetStateAction<number>>;
  applyStudyMoveTree: (tree: MoveTreeState, basePieces?: Piece[], baseTurn?: Camp) => void;
  executeMoveOnBoard: (from: Position, to: Position) => void;
  setSelectedPieceId: React.Dispatch<React.SetStateAction<string | null>>;
  setHintArrow?: React.Dispatch<React.SetStateAction<MultiPVArrow | null>>;
  setFlipped: React.Dispatch<React.SetStateAction<boolean>>;
  setStatusMessage: React.Dispatch<React.SetStateAction<string>>;
  setWorkspace: React.Dispatch<React.SetStateAction<WorkspaceMode>>;
  setIsAnalyzing: React.Dispatch<React.SetStateAction<boolean>>;
}

export function useLinkController({
  workspace,
  workspaceRef,
  pieces,
  turn,
  rememberSessionStart,
  setStudyResetNonce,
  applyStudyMoveTree,
  executeMoveOnBoard,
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

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void linkGetConfig()
      .then((cfg) => setConfig(cfg))
      .catch(() => {});
  }, []);

  const applyLinkMove = useCallback(
    async (ev: PendingLinkMove): Promise<boolean> => {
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
      const parsed = parseUciMove(ev.uci);
      if (!parsed) return false;
      const cur = boardStateRef.current;
      const fen = boardFen(cur.pieces, cur.turn);
      const next = await applyMoveFen(fen, moveToUci(parsed.from, parsed.to));
      if (!next) {
        // Fallback: resync whole board from confirmed FEN if move-by-move diverged
        if (ev.fen) {
          const full = parseFenToPieces(ev.fen);
          if (full) {
            const freshTree = buildMoveTreeFromLinearMoves([], undefined, 0);
            rememberSessionStart(full.pieces, full.turn);
            setStudyResetNonce((n) => n + 1);
            boardStateRef.current = { pieces: full.pieces, turn: full.turn };
            applyStudyMoveTree(freshTree, full.pieces, full.turn);
            setSelectedPieceId(null);
            return true;
          }
        }
        return false;
      }
      const nextParsed = parseFenToPieces(next);
      if (nextParsed) {
        boardStateRef.current = { pieces: nextParsed.pieces, turn: nextParsed.turn };
      }
      executeMoveOnBoard(parsed.from, parsed.to);
      return true;
    },
    [
      workspaceRef,
      rememberSessionStart,
      setStudyResetNonce,
      applyStudyMoveTree,
      setSelectedPieceId,
      setFlipped,
      executeMoveOnBoard,
    ],
  );

  // Drain queued moves sequentially one React render at a time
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
    const nextEv = pendingMovesRef.current[0];
    if (!nextEv) return;
    isDrainingRef.current = true;
    void (async () => {
      try {
        const ok = await applyLinkMove(nextEv);
        if (ok) {
          pendingMovesRef.current.shift();
          dispatch({ type: 'set_unread', count: pendingMovesRef.current.length });
        } else {
          setDrainPaused(true);
        }
      } finally {
        isDrainingRef.current = false;
      }
    })();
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
        if (uiModeRef.current !== 'observe') {
          const parsed = parseUciMove(ev.uci);
          if (parsed) {
            const scoreText =
              ev.score_cp !== null
                ? `${ev.score_cp >= 0 ? '+' : ''}${(ev.score_cp / 100).toFixed(2)}`
                : ev.source;
            setHintArrow?.({
              rank: 1,
              from: parsed.from,
              to: parsed.to,
              scoreText,
              notation: ev.uci,
            });
          }
        }
      } else if (ev.type === 'warning') {
        setStatusMessage(ev.message);
      } else if (ev.type === 'state_changed') {
        uiModeRef.current = ev.mode;
        setConfig((prev) => (prev.mode === ev.mode ? prev : { ...prev, mode: ev.mode }));
        if (ev.mode === 'observe') {
          setHintArrow?.(null);
        }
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
      setIsAnalyzing(true);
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
      setIsAnalyzing,
      setStatusMessage,
      setHintArrow,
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
    return updated;
  }, []);

  const acceptAutoplayRisk = useCallback(async () => {
    const updated = await linkAcceptAutoplayRisk();
    setConfig(updated);
    return updated;
  }, []);

  const confirmAutoplaySession = useCallback(async (confirmed: boolean) => {
    await linkConfirmAutoplaySession(confirmed);
    dispatch({ type: 'set_autoplay_confirmed', confirmed });
  }, []);

  const syncNextQueuedMove = useCallback(() => {
    const queued = pendingMovesRef.current.shift();
    dispatch({ type: 'set_unread', count: pendingMovesRef.current.length });
    if (!queued) {
      void linkSyncOurTurn().catch(() => {});
      setStatusMessage('已请求立即同步判断当前轮次');
      return;
    }
    void (async () => {
      const ok = await applyLinkMove(queued);
      if (ok) {
        setDrainPaused(false);
        setStatusMessage('已同步连线下一手');
      } else {
        pendingMovesRef.current.unshift(queued);
        dispatch({ type: 'set_unread', count: pendingMovesRef.current.length });
        setStatusMessage('暂存着法与当前局面不匹配');
      }
    })();
  }, [applyLinkMove, setStatusMessage]);

  return {
    uiState,
    config,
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
