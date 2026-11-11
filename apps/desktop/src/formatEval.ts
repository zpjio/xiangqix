/** Mate scores from host: ±(100_000 − |matePly|). */
const MATE_CP_FLOOR = 99_000;

/** Plain-language bands on |redAdv| cp (non-mate). */
const EVAL_EQUAL_CP = 30;
const EVAL_SLIGHT_CP = 80;
const EVAL_CLEAR_CP = 180;
const EVAL_LARGE_CP = 400;

/** Decode host-encoded mate score → ply count (positive = mating). */
export function matePlyFromCp(scoreCp: number): number | null {
  const abs = Math.abs(scoreCp);
  if (abs < MATE_CP_FLOOR) return null;
  const ply = 100_000 - abs;
  if (ply < 0) return null;
  return scoreCp >= 0 ? ply : -ply;
}

/**
 * Numeric eval for MultiPV compare / secondary display.
 * Positive = advantage for the side that produced this UCI score
 * (or for 红方 when already converted to red-relative).
 */
export function formatEval(scoreCp: number, compact = false): string {
  const mate = matePlyFromCp(scoreCp);
  if (mate != null) {
    const n = Math.abs(mate);
    if (compact) {
      return mate > 0 ? `${n}步杀` : `被${n}步杀`;
    }
    return mate > 0 ? `将杀 ${n}` : `被将杀 ${n}`;
  }
  const pawns = scoreCp / 100;
  if (compact) {
    const t = pawns.toFixed(1);
    return scoreCp >= 0 ? `+${t}` : t;
  }
  const t = pawns.toFixed(2);
  return scoreCp >= 0 ? `+${t}` : t;
}

export type DescribeEvalOptions = {
  /** Short labels for the eval bar (均势 / 稍优 / 3步杀). */
  compact?: boolean;
};

/**
 * Plain-language judgment from **红方优势** cp.
 * Ordinary users see 均势 / 红方稍优 / … instead of only ±pawns.
 */
export function describeEval(
  redAdvantageCp: number,
  opts: DescribeEvalOptions = {},
): string {
  const compact = opts.compact === true;
  const mate = matePlyFromCp(redAdvantageCp);
  if (mate != null) {
    const n = Math.abs(mate);
    if (mate > 0) {
      return compact ? `${n}步杀` : `红方将杀 · ${n}步`;
    }
    return compact ? `${n}步杀` : `黑方将杀 · ${n}步`;
  }

  const abs = Math.abs(redAdvantageCp);
  if (abs < EVAL_EQUAL_CP) return "均势";

  const red = redAdvantageCp > 0;
  if (abs < EVAL_SLIGHT_CP) {
    if (compact) return "稍优";
    return red ? "红方稍优" : "黑方稍优";
  }
  if (abs < EVAL_CLEAR_CP) {
    if (compact) return "优势";
    return red ? "红方优势" : "黑方优势";
  }
  if (abs < EVAL_LARGE_CP) {
    if (compact) return "大优";
    return red ? "红方大优" : "黑方大优";
  }
  if (compact) return "胜势";
  return red ? "红方胜势" : "黑方胜势";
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
