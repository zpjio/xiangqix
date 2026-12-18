import type {
  Camp,
  GameTerminalState,
  MoveRecord,
  Piece,
  PieceType,
} from '../types/xiangqi';
import type { StudySnapshot } from '../studySession';

export type { StudySnapshot as StudyWorkspaceSnapshot };

export type PlayWorkspaceSnapshot = {
  initialized: boolean;
  pieces: Piece[];
  sessionStartPieces: Piece[];
  sessionStartTurn: Camp;
  turn: Camp;
  mainMoves: MoveRecord[];
  currentPly: number;
  flipped: boolean;
  redClockMs: number;
  blackClockMs: number;
  wasManuallyPaused: boolean;
  terminalOutcome: GameTerminalState | null;
  manualTerminalOutcome: GameTerminalState | null;
  dismissedDrawClaimKey: string | null;
  playActionNotice: string | null;
  savedHistoryKey: string | null;
};

export type SetupWorkspaceSnapshot = {
  initialized: boolean;
  pieces: Piece[];
  setupTurn: Camp;
  setupSelectedTemplate: { camp: Camp; type: PieceType } | null;
};

export type WorkspaceSessionBag = {
  play: PlayWorkspaceSnapshot | null;
  setup: SetupWorkspaceSnapshot | null;
};

export function capturePlayWorkspaceSnapshot(params: {
  pieces: Piece[];
  sessionStartPieces: Piece[];
  sessionStartTurn: Camp;
  turn: Camp;
  mainMoves: MoveRecord[];
  currentPly: number;
  flipped: boolean;
  redClockMs: number;
  blackClockMs: number;
  clockPaused: boolean;
  terminalOutcome: GameTerminalState | null;
  manualTerminalOutcome: GameTerminalState | null;
  dismissedDrawClaimKey: string | null;
  playActionNotice: string | null;
  savedHistoryKey: string | null;
}): PlayWorkspaceSnapshot {
  return {
    initialized: true,
    pieces: params.pieces.map((p) => ({ ...p })),
    sessionStartPieces: params.sessionStartPieces.map((p) => ({ ...p })),
    sessionStartTurn: params.sessionStartTurn,
    turn: params.turn,
    mainMoves: params.mainMoves.map((m) => ({
      ...m,
      piecesSnapshot: m.piecesSnapshot.map((p) => ({ ...p })),
    })),
    currentPly: params.currentPly,
    flipped: params.flipped,
    redClockMs: params.redClockMs,
    blackClockMs: params.blackClockMs,
    wasManuallyPaused: params.clockPaused,
    terminalOutcome: params.terminalOutcome ? { ...params.terminalOutcome } : null,
    manualTerminalOutcome: params.manualTerminalOutcome
      ? { ...params.manualTerminalOutcome }
      : null,
    dismissedDrawClaimKey: params.dismissedDrawClaimKey,
    playActionNotice: params.playActionNotice,
    savedHistoryKey: params.savedHistoryKey,
  };
}

export function captureSetupWorkspaceSnapshot(params: {
  pieces: Piece[];
  setupTurn: Camp;
  setupSelectedTemplate: { camp: Camp; type: PieceType } | null;
}): SetupWorkspaceSnapshot {
  return {
    initialized: true,
    pieces: params.pieces.map((p) => ({ ...p })),
    setupTurn: params.setupTurn,
    setupSelectedTemplate: params.setupSelectedTemplate
      ? { ...params.setupSelectedTemplate }
      : null,
  };
}

/**
 * Compute per-slot CPU threads & Hash MB quota (mirrors backend `compute_slot_allocation`).
 */
export function computeDualQuotaPreview(opts: {
  threadsStr: string;
  hashStr: string;
  splitOnDual: boolean;
  dualActive: boolean;
  logicalCpus?: number;
}): { threadsPerSlot: number | null; hashMbPerSlot: number | null; isSplit: boolean } {
  const parsedT = Number.parseInt(opts.threadsStr, 10);
  const parsedH = Number.parseInt(opts.hashStr, 10);
  const explicitT = Number.isFinite(parsedT) && parsedT > 0 ? parsedT : null;
  const explicitH = Number.isFinite(parsedH) && parsedH > 0 ? parsedH : null;
  const cpus = Math.max(
    1,
    opts.logicalCpus ??
      (typeof navigator !== 'undefined' && navigator.hardwareConcurrency
        ? navigator.hardwareConcurrency
        : 4),
  );

  const defaultFairT = Math.min(4, Math.max(1, Math.floor(cpus / 2)));
  if (opts.dualActive && opts.splitOnDual) {
    const baseT = Math.max(1, explicitT ?? defaultFairT);
    const baseH = Math.max(32, explicitH ?? 256);
    return {
      threadsPerSlot: Math.max(1, Math.floor(baseT / 2)),
      hashMbPerSlot: Math.max(32, Math.floor(baseH / 2)),
      isSplit: true,
    };
  }
  return {
    threadsPerSlot: explicitT,
    hashMbPerSlot: explicitH,
    isSplit: false,
  };
}
