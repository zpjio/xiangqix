/** Mate scores from host: ±(100_000 − |matePly|). */
const MATE_CP_FLOOR = 99_000;

/** Decode host-encoded mate score → ply count (positive = mating). */
export function matePlyFromCp(scoreCp: number): number | null {
  const abs = Math.abs(scoreCp);
  if (abs < MATE_CP_FLOOR) return null;
  const ply = 100_000 - abs;
  if (ply < 0) return null;
  return scoreCp >= 0 ? ply : -ply;
}

/**
 * Human-readable eval for sidebar + board bar.
 * Positive = advantage for the side that produced this UCI score
 * (or for 红方 when already converted to red-relative).
 */
export function formatEval(scoreCp: number, compact = false): string {
  const mate = matePlyFromCp(scoreCp);
  if (mate != null) {
    const n = Math.abs(mate);
    if (compact) {
      return mate > 0 ? `将杀${n}` : `负将杀${n}`;
    }
    return mate > 0 ? `将杀 ${n}` : `负将杀 ${n}`;
  }
  const pawns = scoreCp / 100;
  if (compact) {
    const t = pawns.toFixed(1);
    return scoreCp >= 0 ? `+${t}` : t;
  }
  const t = pawns.toFixed(2);
  return scoreCp >= 0 ? `+${t}` : t;
}

/** Convert UCI side-to-move score into 红方 advantage (cp). */
export function toRedAdvantageCp(
  scoreCp: number,
  sideToMove: "r" | "b" | "red" | "black",
): number {
  const redToMove = sideToMove === "r" || sideToMove === "red";
  return redToMove ? scoreCp : -scoreCp;
}

/** Map red-advantage cp → fraction of bar filled by red (0..1). */
export function redFillFraction(redAdvantageCp: number): number {
  const mate = matePlyFromCp(redAdvantageCp);
  if (mate != null) {
    return mate > 0 ? 1 : 0;
  }
  // tanh(cp/400): ~±4 pawns near the ends without clipping hard.
  return 0.5 + 0.5 * Math.tanh(redAdvantageCp / 400);
}
