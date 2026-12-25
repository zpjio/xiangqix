/**
 * Unified Red-centric evaluation & mate encoding/formatting helpers.
 *
 * Conventions across XiangqiX desktop:
 * - Raw engine/review centipawns (`redCp`): Red advantage in centipawns,
 *   with forced mate encoded as `±(100_000 - mateSteps)` (|redCp| >= 90_000).
 * - UI pawns (`scorePawns`, stored on legacy `MultiPVLine.scoreCp` and `MoveRecord.evalScore`):
 *   Red advantage in pawns (`redCp / 100`), paired with optional `mateIn`
 *   (positive = Red mates in N, negative = Black mates in N).
 */

export const MATE_CP_THRESHOLD = 90_000;
export const MATE_CP_BASE = 100_000;

export type ScoreBoundKind = 'exact' | 'lowerbound' | 'upperbound';

export interface DecodedRedEval {
  scorePawns: number;
  mateIn?: number;
}

/**
 * Decodes a Red-centric centipawn value (from engine_review or UCI conversion)
 * into UI pawns + optional signed `mateIn` (positive = Red mates, negative = Black mates).
 */
export function decodeRedCpToEval(redCp: number): DecodedRedEval {
  if (!Number.isFinite(redCp)) {
    return { scorePawns: 0 };
  }
  const abs = Math.abs(redCp);
  if (abs >= MATE_CP_THRESHOLD) {
    const redWinning = redCp > 0;
    const steps = Math.max(1, Math.round(MATE_CP_BASE - abs));
    return {
      scorePawns: redWinning ? 99 : -99,
      mateIn: redWinning ? steps : -steps,
    };
  }
  return {
    scorePawns: Number((redCp / 100).toFixed(2)),
  };
}

/**
 * Converts UI pawns + optional `mateIn` back into Red-centric centipawns
 * (used by win-probability curves, loss calculations, and PGN export).
 */
export function encodeEvalToRedCp(scorePawns: number, mateIn?: number): number {
  if (typeof mateIn === 'number' && Number.isFinite(mateIn) && mateIn !== 0) {
    const steps = Math.max(1, Math.round(Math.abs(mateIn)));
    return mateIn > 0 ? MATE_CP_BASE - steps : -(MATE_CP_BASE - steps);
  }
  if (!Number.isFinite(scorePawns)) return 0;
  if (Math.abs(scorePawns) >= 900) {
    const steps = Math.max(1, Math.round(1000 - Math.abs(scorePawns)));
    return scorePawns > 0 ? MATE_CP_BASE - steps : -(MATE_CP_BASE - steps);
  }
  return Math.round(scorePawns * 100);
}

/**
 * Normalizes a legacy `scorePawns` (which might carry >= 900 mate sentinel) + optional `mateIn`.
 */
export function normalizeEvalMate(scorePawns: number, mateIn?: number): DecodedRedEval {
  if (typeof mateIn === 'number' && Number.isFinite(mateIn)) {
    const steps = Math.max(1, Math.round(Math.abs(mateIn)));
    const redWinning = mateIn > 0 || (mateIn === 0 && scorePawns >= 0);
    return {
      scorePawns: redWinning ? 99 : -99,
      mateIn: redWinning ? steps : -steps,
    };
  }
  if (Number.isFinite(scorePawns) && Math.abs(scorePawns) >= 900) {
    const steps = Math.max(1, Math.round(1000 - Math.abs(scorePawns)));
    return {
      scorePawns: scorePawns > 0 ? 99 : -99,
      mateIn: scorePawns > 0 ? steps : -steps,
    };
  }
  return {
    scorePawns: Number.isFinite(scorePawns) ? scorePawns : 0,
  };
}

export function formatRedEvalLabel(
  scorePawns: number,
  mateIn?: number,
  opts?: {
    style?: 'panel' | 'compact' | 'bar' | 'signed' | 'table';
    bound?: ScoreBoundKind;
  },
): string {
  const style = opts?.style ?? 'panel';
  const bound = opts?.bound;
  const boundPrefix =
    bound === 'lowerbound' ? '≥' : bound === 'upperbound' ? '≤' : '';

  const norm = normalizeEvalMate(scorePawns, mateIn);
  if (norm.mateIn !== undefined) {
    const steps = Math.max(1, Math.abs(norm.mateIn));
    if (style === 'bar') {
      return `杀${steps}`;
    }
    return norm.mateIn > 0 ? `红杀${steps}` : `黑杀${steps}`;
  }

  const val = norm.scorePawns;
  if (style === 'panel') {
    if (Math.abs(val) < 0.005) return '均势';
    return val > 0
      ? `${boundPrefix}红+${val.toFixed(2)}`
      : `${boundPrefix}黑+${Math.abs(val).toFixed(2)}`;
  }

  if (style === 'bar') {
    const abs = Math.abs(val);
    const sign = val > 0 ? '+' : val < 0 ? '-' : '';
    if (abs >= 10) return `${sign}${Math.round(abs)}`;
    return `${sign}${abs.toFixed(1)}`;
  }

  if (style === 'table') {
    if (Math.abs(val) < 0.05) return '0.0';
    return val > 0 ? `+${val.toFixed(1)}` : val.toFixed(1);
  }

  // 'compact' | 'signed'
  if (Math.abs(val) < 0.005) return '0.00';
  return `${boundPrefix}${val > 0 ? '+' : ''}${val.toFixed(2)}`;
}
