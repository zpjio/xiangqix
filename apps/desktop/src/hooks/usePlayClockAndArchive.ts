import type React from 'react';
import { useCallback, useEffect } from 'react';
import type { MatchClockStore } from '../components/MatchClockStrip';
import { gamesUpsert, isTauriRuntime } from '../engineBridge';
import type {
  ActiveModalId,
  Camp,
  ChessClockPresetId,
  CompactLibraryMove,
  GameTerminalState,
  HandicapType,
  LibraryGameItem,
  MoveRecord,
  Piece,
  PlayOpponentMode,
  WorkspaceMode,
} from '../types/xiangqi';
import { libraryItemToUpsertPayload } from '../utils/gameRecordMapper';
import { computeMaterialSignature, MIN_RECENT_ARCHIVE_PLIES } from '../utils/libraryRepository';
import { playCheckmateGongSound, playClockWarningTickSound } from '../utils/soundEffects';
import { piecesToFen } from '../utils/xiangqiRules';

export interface UsePlayClockAndArchiveArgs {
  workspace: WorkspaceMode;
  activeModal: ActiveModalId;
  clockPresetId: ChessClockPresetId;
  setClockPresetId: React.Dispatch<React.SetStateAction<ChessClockPresetId>>;
  clockPaused: boolean;
  setClockPaused: React.Dispatch<React.SetStateAction<boolean>>;
  clockStoreRef: React.MutableRefObject<MatchClockStore>;
  lastClockTickSecRef: React.MutableRefObject<{ camp: Camp; sec: number } | null>;
  resetClocksForPreset: (targetId?: ChessClockPresetId) => void;
  mainMoves: MoveRecord[];
  effectiveTerminal: GameTerminalState | null;
  turn: Camp;
  pieces: Piece[];
  soundEnabled: boolean;
  cancelBotThinking: () => void;
  setTerminalDismissed: React.Dispatch<React.SetStateAction<boolean>>;
  setManualTerminalOutcome: React.Dispatch<React.SetStateAction<GameTerminalState | null>>;
  setPlayActionNotice: React.Dispatch<React.SetStateAction<string | null>>;
  playOpponentMode: PlayOpponentMode;
  playHumanCamp: Camp;
  handicap: HandicapType;
  engineLabel: string;
  getPlaySetupConfig: (
    mode: PlayOpponentMode,
    humanCamp: Camp,
    targetHandicap: HandicapType,
    customPosOverride?: { pieces: Piece[]; turn: Camp } | null,
  ) => { baseTurn: Camp; createBasePieces: () => Piece[] };
  savedPlayHistoryKeyRef: React.MutableRefObject<string | null>;
  refreshLibrary: () => Promise<void>;
}

export function usePlayClockAndArchive(a: UsePlayClockAndArchiveArgs) {
  const {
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
  } = a;

  const isClockWorkspaceActive =
    clockPresetId !== 'none' && workspace === 'play' && mainMoves.length > 0;

  useEffect(() => {
    if (!isClockWorkspaceActive || clockPaused || effectiveTerminal || activeModal) {
      lastClockTickSecRef.current = null;
      return;
    }
    let lastTick = performance.now();
    const handleVisibility = () => {
      // Prevent system sleep or hidden window from causing an unfair instant timeout jump.
      lastTick = performance.now();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') {
        lastTick = performance.now();
        return;
      }
      const now = performance.now();
      // Clamp single tick to <= 250ms so brief OS wake/GC pauses never drain seconds at once.
      const delta = Math.min(250, Math.max(0, now - lastTick));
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
        cancelBotThinking();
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
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(timer);
    };
  }, [
    isClockWorkspaceActive,
    clockPaused,
    effectiveTerminal,
    activeModal,
    turn,
    soundEnabled,
    clockStoreRef,
    lastClockTickSecRef,
    cancelBotThinking,
    setTerminalDismissed,
    setManualTerminalOutcome,
  ]);

  useEffect(() => {
    if (workspace !== 'play' || !effectiveTerminal || mainMoves.length < MIN_RECENT_ARCHIVE_PLIES || !isTauriRuntime()) {
      return;
    }
    const key = `${mainMoves.length}:${effectiveTerminal.kind}:${effectiveTerminal.winner ?? 'draw'}:${mainMoves[0]?.notation ?? ''}:${mainMoves[mainMoves.length - 1]?.notation ?? ''}`;
    if (savedPlayHistoryKeyRef.current === key) return;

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
    savedPlayHistoryKeyRef.current = key;
    void (async () => {
      try {
        const upserted = await gamesUpsert(libraryItemToUpsertPayload(item, null));
        if (!upserted) {
          if (savedPlayHistoryKeyRef.current === key) {
            savedPlayHistoryKeyRef.current = null;
          }
          return;
        }
        await refreshLibrary();
      } catch {
        // Reset guard so the effect can retry on the next render.
        if (savedPlayHistoryKeyRef.current === key) {
          savedPlayHistoryKeyRef.current = null;
        }
      }
    })();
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
    savedPlayHistoryKeyRef,
    refreshLibrary,
  ]);

  const isClockPausedEffective = clockPaused || Boolean(activeModal);

  const handleChangeClockPreset = useCallback(
    (nextPresetId: ChessClockPresetId) => {
      setClockPresetId(nextPresetId);
      setClockPaused(false);
      if (!effectiveTerminal) {
        resetClocksForPreset(nextPresetId);
        setPlayActionNotice(null);
      }
    },
    [effectiveTerminal, setClockPresetId, setClockPaused, resetClocksForPreset, setPlayActionNotice],
  );

  const handleToggleClockPaused = useCallback(
    () => setClockPaused((prev) => !prev),
    [setClockPaused],
  );

  return {
    isClockWorkspaceActive,
    isClockPausedEffective,
    handleChangeClockPreset,
    handleToggleClockPaused,
  };
}
