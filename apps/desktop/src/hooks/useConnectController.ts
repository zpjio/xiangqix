import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyMoveFen,
  connectPoll,
  connectStop,
  connectSubscribeEvents,
  isTauriRuntime,
} from '../engineBridge';
import { boardFen, moveToUci, parseUciMove } from '../fenAdapter';
import type { PendingConnectMove } from '../sessionLoad';
import type { Camp, ExternalConnectState, MoveTreeState, Piece, Position, WorkspaceMode } from '../types/xiangqi';
import { buildMoveTreeFromLinearMoves } from '../utils/moveTree';
import { parseFenToPieces } from '../utils/xiangqiRules';

export interface UseConnectControllerParams {
  workspace: WorkspaceMode;
  workspaceRef: React.MutableRefObject<WorkspaceMode>;
  pieces: Piece[];
  turn: Camp;
  rememberSessionStart: (pieces: Piece[], turn: Camp) => void;
  setStudyResetNonce: React.Dispatch<React.SetStateAction<number>>;
  applyStudyMoveTree: (tree: MoveTreeState, basePieces?: Piece[], baseTurn?: Camp) => void;
  executeMoveOnBoard: (from: Position, to: Position) => void;
  setSelectedPieceId: React.Dispatch<React.SetStateAction<string | null>>;
  setStatusMessage: React.Dispatch<React.SetStateAction<string>>;
  setWorkspace: React.Dispatch<React.SetStateAction<WorkspaceMode>>;
  setIsAnalyzing: React.Dispatch<React.SetStateAction<boolean>>;
}

export function useConnectController({
  workspace,
  workspaceRef,
  pieces,
  turn,
  rememberSessionStart,
  setStudyResetNonce,
  applyStudyMoveTree,
  executeMoveOnBoard,
  setSelectedPieceId,
  setStatusMessage,
  setWorkspace,
  setIsAnalyzing,
}: UseConnectControllerParams) {
  const [connectState, setConnectState] = useState<ExternalConnectState>({
    connected: false,
    platform: 'tiantian',
    platformLabel: '天天象棋桌面版',
    autoAnalyze: true,
  });
  const pendingConnectRef = useRef<PendingConnectMove[]>([]);
  const [unreadConnectCount, setUnreadConnectCount] = useState(0);
  const [drainPaused, setDrainPaused] = useState(false);
  const isDrainingRef = useRef(false);
  const boardStateRef = useRef({ pieces, turn });
  boardStateRef.current = { pieces, turn };

  const applyConnectEvent = useCallback(
    async (ev: PendingConnectMove): Promise<boolean> => {
      if (workspaceRef.current !== 'study') {
        return false;
      }
      if (ev.fen) {
        const parsed = parseFenToPieces(ev.fen);
        if (parsed) {
          const freshTree = buildMoveTreeFromLinearMoves([], undefined, 0);
          rememberSessionStart(parsed.pieces, parsed.turn);
          setStudyResetNonce((n) => n + 1);
          boardStateRef.current = { pieces: parsed.pieces, turn: parsed.turn };
          applyStudyMoveTree(freshTree, parsed.pieces, parsed.turn);
          setSelectedPieceId(null);
          return true;
        }
      }
      if (ev.uci) {
        const parsed = parseUciMove(ev.uci);
        if (!parsed) return false;
        const cur = boardStateRef.current;
        const fen = boardFen(cur.pieces, cur.turn);
        const next = await applyMoveFen(fen, moveToUci(parsed.from, parsed.to));
        if (!next) return false;
        const nextParsed = parseFenToPieces(next);
        if (nextParsed) {
          boardStateRef.current = { pieces: nextParsed.pieces, turn: nextParsed.turn };
        }
        executeMoveOnBoard(parsed.from, parsed.to);
        return true;
      }
      return false;
    },
    [
      workspaceRef,
      executeMoveOnBoard,
      rememberSessionStart,
      applyStudyMoveTree,
      setStudyResetNonce,
      setSelectedPieceId,
    ],
  );

  // Subscribe to backend connect channel push stream without periodic empty polling
  useEffect(() => {
    if (!connectState.connected || !isTauriRuntime()) return;
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    void (async () => {
      try {
        unsubscribe = await connectSubscribeEvents((events) => {
          if (cancelled || !events.length) return;
          let enqueued = false;
          for (const ev of events) {
            const pending: PendingConnectMove = {
              uci: ev.uci ?? undefined,
              fen: ev.fen ?? undefined,
              message: ev.message ?? undefined,
            };
            if (ev.kind === 'move' || ev.uci || ev.fen) {
              pendingConnectRef.current.push(pending);
              enqueued = true;
            }
            if (ev.message) setStatusMessage(ev.message);
          }
          if (enqueued) {
            setDrainPaused(false);
            setUnreadConnectCount(pendingConnectRef.current.length);
            if (workspaceRef.current !== 'study') {
              setStatusMessage('外部连线有新着，切回「拆棋复盘」将自动同步');
            }
          }
        });
      } catch {
        /* ignore transient subscription errors */
      }
    })();
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [connectState.connected, workspaceRef, setStatusMessage]);

  // Drain queued connect events one move per committed React render so board/tree closures stay exact
  useEffect(() => {
    if (
      workspace !== 'study' ||
      !connectState.connected ||
      !connectState.autoAnalyze ||
      unreadConnectCount === 0 ||
      drainPaused ||
      isDrainingRef.current
    ) {
      return;
    }
    const nextEv = pendingConnectRef.current[0];
    if (!nextEv) return;
    isDrainingRef.current = true;
    void (async () => {
      try {
        const ok = await applyConnectEvent(nextEv);
        if (ok) {
          pendingConnectRef.current.shift();
          setUnreadConnectCount(pendingConnectRef.current.length);
        } else {
          setDrainPaused(true);
        }
      } finally {
        isDrainingRef.current = false;
      }
    })();
  }, [
    workspace,
    connectState.connected,
    connectState.autoAnalyze,
    unreadConnectCount,
    drainPaused,
    pieces,
    turn,
    applyConnectEvent,
  ]);

  const handleSyncNextExternalMove = useCallback(() => {
    const queued = pendingConnectRef.current.shift();
    setUnreadConnectCount(pendingConnectRef.current.length);
    if (!queued) {
      setStatusMessage('暂无新着可同步');
      return;
    }
    void (async () => {
      const ok = await applyConnectEvent(queued);
      setStatusMessage(ok ? '已同步外部下一手' : '同步事件无法应用到当前局面');
      if (ok) {
        setDrainPaused(false);
      } else {
        pendingConnectRef.current.unshift(queued);
        setUnreadConnectCount(pendingConnectRef.current.length);
      }
    })();
  }, [applyConnectEvent, setStatusMessage]);

  const handleDisconnectExternal = useCallback(() => {
    void (async () => {
      try {
        await connectStop();
      } catch {
        /* ignore */
      }
      pendingConnectRef.current = [];
      setDrainPaused(false);
      setUnreadConnectCount(0);
      setConnectState((prev) => ({ ...prev, connected: false }));
      setStatusMessage('已断开连线');
    })();
  }, [setStatusMessage]);

  const handlePullConnectMove = useCallback(async () => {
    const events = await connectPoll();
    const hit = events.find((ev) => ev.uci || ev.fen);
    if (!hit) return '等待新着';
    const pending: PendingConnectMove = {
      uci: hit.uci ?? undefined,
      fen: hit.fen ?? undefined,
      message: hit.message ?? undefined,
    };
    if (workspaceRef.current !== 'study') {
      pendingConnectRef.current.push(pending);
      setDrainPaused(false);
      setUnreadConnectCount(pendingConnectRef.current.length);
      return '已暂存待切回同步';
    }
    const ok = await applyConnectEvent(pending);
    return ok ? '已拉入一手' : '等待新着';
  }, [applyConnectEvent, workspaceRef]);

  const handleUpdateConnectState = useCallback(
    (next: ExternalConnectState) => {
      setConnectState(next);
      if (next.connected) {
        setDrainPaused(false);
        setWorkspace('study');
        if (next.autoAnalyze) {
          setIsAnalyzing(true);
        }
      }
      if (!next.connected) {
        pendingConnectRef.current = [];
        setDrainPaused(false);
        setUnreadConnectCount(0);
      }
    },
    [setWorkspace, setIsAnalyzing],
  );

  return {
    connectState,
    unreadConnectCount,
    applyConnectEvent,
    handleSyncNextExternalMove,
    handleDisconnectExternal,
    handlePullConnectMove,
    handleUpdateConnectState,
  };
}
