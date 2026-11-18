import { useCallback, useEffect, useRef, useState } from 'react';
import { applyMoveFen, connectPoll, connectStop, isTauriRuntime } from '../engineBridge';
import { boardFen, moveToUci, parseUciMove } from '../fenAdapter';
import type { PendingConnectMove } from '../sessionLoad';
import type { Camp, ExternalConnectState, MoveTreeState, Piece, Position, WorkspaceMode } from '../types/xiangqi';
import { buildMoveTreeFromLinearMoves } from '../utils/moveTree';
import { parseFenToPieces } from '../utils/xiangqiRules';

export interface UseConnectControllerParams {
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
          applyStudyMoveTree(freshTree, parsed.pieces, parsed.turn);
          setSelectedPieceId(null);
          return true;
        }
      }
      if (ev.uci) {
        const parsed = parseUciMove(ev.uci);
        if (!parsed) return false;
        const fen = boardFen(pieces, turn);
        const next = await applyMoveFen(fen, moveToUci(parsed.from, parsed.to));
        if (!next) return false;
        executeMoveOnBoard(parsed.from, parsed.to);
        return true;
      }
      return false;
    },
    [
      workspaceRef,
      executeMoveOnBoard,
      pieces,
      turn,
      rememberSessionStart,
      applyStudyMoveTree,
      setStudyResetNonce,
      setSelectedPieceId,
    ],
  );

  useEffect(() => {
    if (!connectState.connected || !isTauriRuntime()) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const events = await connectPoll();
        if (cancelled || !events?.length) return;
        for (const ev of events) {
          const pending: PendingConnectMove = {
            uci: ev.uci ?? undefined,
            fen: ev.fen ?? undefined,
            message: ev.message ?? undefined,
          };
          if (ev.kind === 'move' || ev.uci || ev.fen) {
            if (workspaceRef.current !== 'study') {
              pendingConnectRef.current.push(pending);
              setUnreadConnectCount(pendingConnectRef.current.length);
              setStatusMessage('外部连线有新着，切回「拆棋复盘」可同步');
              continue;
            }
            if (connectState.autoAnalyze) {
              const applied = await applyConnectEvent(pending);
              if (!applied) {
                pendingConnectRef.current.push(pending);
                setUnreadConnectCount(pendingConnectRef.current.length);
              }
            } else {
              pendingConnectRef.current.push(pending);
              setUnreadConnectCount(pendingConnectRef.current.length);
            }
          }
          if (ev.message) setStatusMessage(ev.message);
        }
      } catch {
        /* ignore transient poll errors */
      }
    };
    const id = window.setInterval(() => {
      void tick();
    }, 500);
    void tick();
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [
    connectState.connected,
    connectState.autoAnalyze,
    applyConnectEvent,
    workspaceRef,
    setStatusMessage,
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
      if (!ok) {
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
        setWorkspace('study');
        if (next.autoAnalyze) {
          setIsAnalyzing(true);
        }
      }
      if (!next.connected) {
        pendingConnectRef.current = [];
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
