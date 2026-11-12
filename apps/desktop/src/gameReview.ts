/**
 * Whole-game analysis (棋谱分析) — scoring, labels, phase report.
 * See docs/game-review.md.
 */

import { analyzeFen, stopEngine, type AnalysisResult } from "./engineBridge";
import { toRedAdvantageCp } from "./formatEval";
import { parseFen, type Side } from "./fen";

export type GameReviewProfile = "shallow" | "standard";

export type MoveQuality = "优" | "良" | "中" | "差" | "错";

export type PlyEval = {
  /** Position after this many plies (0 = start). Red-advantage cp. */
  redCp: number;
  /** UCI side-to-move score at this ply (raw). */
  scoreCp: number;
  bestmove?: string;
  depth?: number;
};

export type MoveAnnotation = {
  /** 1-based ply of the played move. */
  ply: number;
  played: string;
  bestmove: string;
  quality: MoveQuality;
  /** Loss in cp for the side that moved (higher = worse). */
  lossCp: number;
};

export type PhaseId = "opening" | "middlegame" | "endgame";

export type PhaseScore = {
  phase: PhaseId;
  label: string;
  /** 0–100 style score (higher better); null if no moves in phase. */
  red: number | null;
  black: number | null;
  redMistakes: number;
  blackMistakes: number;
};

export type GameReviewReport = {
  phases: PhaseScore[];
  mistakes: MoveAnnotation[];
};

export type GameReviewSnapshot = {
  profile: GameReviewProfile;
  /** Length = moves.length + 1 (includes ply 0). */
  evals: PlyEval[];
  annotations: MoveAnnotation[];
  report: GameReviewReport;
};

export type GameReviewRuntime = {
  status: "idle" | "running" | "done" | "cancelled";
  /** Cancellation / stale-run token. */
  gen: number;
  profile: GameReviewProfile;
  /** Progress: scored ply count toward totalPlies (includes ply 0). */
  donePlies: number;
  totalPlies: number;
  evals: (PlyEval | null)[];
  annotations: MoveAnnotation[];
  report: GameReviewReport | null;
};

/** Default loss thresholds (docs/game-review.md). */
export const QUALITY_THRESHOLDS = {
  excellent: 30,
  good: 80,
  fair: 150,
  poor: 250,
} as const;

export function analyzeOptsForProfile(profile: GameReviewProfile): {
  thinktype: number;
  thinktimeSec: number;
  thinkdepth: number;
  movetimeMs: number;
  multipv: number;
  ponder: boolean;
} {
  if (profile === "shallow") {
    return {
      thinktype: 0,
      thinktimeSec: 1,
      thinkdepth: 8,
      movetimeMs: 400,
      multipv: 1,
      ponder: false,
    };
  }
  return {
    thinktype: 1,
    thinktimeSec: 1,
    thinkdepth: 12,
    movetimeMs: 1000,
    multipv: 1,
    ponder: false,
  };
}

export function qualityFromLoss(lossCp: number, isBest: boolean): MoveQuality {
  if (isBest || lossCp < QUALITY_THRESHOLDS.excellent) return "优";
  if (lossCp < QUALITY_THRESHOLDS.good) return "良";
  if (lossCp < QUALITY_THRESHOLDS.fair) return "中";
  if (lossCp < QUALITY_THRESHOLDS.poor) return "差";
  return "错";
}

/**
 * Loss for the side that moved: how much red-advantage moved against them
 * relative to the engine's expected post-bestmove eval.
 *
 * `beforeRed` / `afterRed` are red-advantage cp; `mover` is who played.
 * Ideal: after best move, red changes by about `before` from STM perspective…
 * We approximate: expectedAfterRed = mover==red ? +|best STM| handling via before/best.
 *
 * Practical approach used by many GUIs:
 * loss = max(0, stmLoss) where stmLoss compares played vs best using
 * before score (STM) if played==best → 0, else afterRed swung vs beforeRed.
 */
export function lossForMove(opts: {
  mover: Side;
  beforeRed: number;
  afterRed: number;
  played: string;
  bestmove: string;
}): number {
  const { mover, beforeRed, afterRed, played, bestmove } = opts;
  if (played === bestmove) return 0;
  // Change in red advantage from the mover's perspective (positive = mover gained).
  const deltaRed = afterRed - beforeRed;
  const moverGain = mover === "red" ? deltaRed : -deltaRed;
  // Best move would typically not lose; treat negative gain as loss.
  return Math.max(0, Math.round(-moverGain));
}

/** Major-piece material (车900 马/炮450); both sides &lt; 1500 → endgame. */
export function majorMaterial(fen: string): { red: number; black: number } {
  const board = fen.split(/\s+/)[0] ?? "";
  let red = 0;
  let black = 0;
  for (const ch of board) {
    switch (ch) {
      case "R":
        red += 900;
        break;
      case "N":
      case "C":
        red += 450;
        break;
      case "r":
        black += 900;
        break;
      case "n":
      case "c":
        black += 450;
        break;
      default:
        break;
    }
  }
  return { red, black };
}

export function phaseForPly(
  ply: number,
  fenAfterMove: string,
): PhaseId {
  if (ply <= 20) return "opening";
  const { red, black } = majorMaterial(fenAfterMove);
  if (red < 1500 && black < 1500) return "endgame";
  return "middlegame";
}

function phaseLabel(p: PhaseId): string {
  if (p === "opening") return "开局";
  if (p === "endgame") return "残局";
  return "中局";
}

/** Map average loss → 0–100 (higher better). */
export function scoreFromAvgLoss(avgLoss: number | null): number | null {
  if (avgLoss == null) return null;
  return Math.max(0, Math.min(100, Math.round(100 - avgLoss / 4)));
}

export function buildAnnotations(
  moves: string[],
  evals: (PlyEval | null)[],
  fens: string[],
): MoveAnnotation[] {
  const out: MoveAnnotation[] = [];
  for (let i = 0; i < moves.length; i++) {
    const before = evals[i];
    const after = evals[i + 1];
    if (!before || !after) continue;
    const fenBefore = fens[i] ?? "";
    let mover: Side = "red";
    try {
      mover = parseFen(fenBefore).side;
    } catch {
      mover = i % 2 === 0 ? "red" : "black";
    }
    const played = moves[i]!;
    const bestmove = before.bestmove || played;
    const lossCp = lossForMove({
      mover,
      beforeRed: before.redCp,
      afterRed: after.redCp,
      played,
      bestmove,
    });
    const quality = qualityFromLoss(lossCp, played === bestmove);
    out.push({ ply: i + 1, played, bestmove, quality, lossCp });
  }
  return out;
}

export function buildReport(
  annotations: MoveAnnotation[],
  moves: string[],
  fens: string[],
): GameReviewReport {
  const phases: PhaseId[] = ["opening", "middlegame", "endgame"];
  const buckets: Record<
    PhaseId,
    { redLoss: number[]; blackLoss: number[]; redMistakes: number; blackMistakes: number }
  > = {
    opening: { redLoss: [], blackLoss: [], redMistakes: 0, blackMistakes: 0 },
    middlegame: { redLoss: [], blackLoss: [], redMistakes: 0, blackMistakes: 0 },
    endgame: { redLoss: [], blackLoss: [], redMistakes: 0, blackMistakes: 0 },
  };

  for (const ann of annotations) {
    const fenAfter = fens[ann.ply] ?? fens[fens.length - 1] ?? "";
    const phase = phaseForPly(ann.ply, fenAfter);
    const moverIsRed = (ann.ply - 1) % 2 === 0;
    // Prefer FEN side from position before move when available.
    const fenBefore = fens[ann.ply - 1];
    let redMoved = moverIsRed;
    if (fenBefore) {
      try {
        redMoved = parseFen(fenBefore).side === "red";
      } catch {
        /* keep parity */
      }
    }
    const b = buckets[phase];
    if (redMoved) {
      b.redLoss.push(ann.lossCp);
      if (ann.quality === "差" || ann.quality === "错") b.redMistakes += 1;
    } else {
      b.blackLoss.push(ann.lossCp);
      if (ann.quality === "差" || ann.quality === "错") b.blackMistakes += 1;
    }
  }

  // Ensure unused middle/end still listed; opening always if any moves.
  void moves;

  const phaseScores: PhaseScore[] = phases.map((phase) => {
    const b = buckets[phase];
    const avg = (xs: number[]) =>
      xs.length === 0 ? null : xs.reduce((a, c) => a + c, 0) / xs.length;
    return {
      phase,
      label: phaseLabel(phase),
      red: scoreFromAvgLoss(avg(b.redLoss)),
      black: scoreFromAvgLoss(avg(b.blackLoss)),
      redMistakes: b.redMistakes,
      blackMistakes: b.blackMistakes,
    };
  });

  const mistakes = annotations.filter(
    (a) => a.quality === "差" || a.quality === "错",
  );

  return { phases: phaseScores, mistakes };
}

export function emptyRuntime(gen = 0): GameReviewRuntime {
  return {
    status: "idle",
    gen,
    profile: "standard",
    donePlies: 0,
    totalPlies: 0,
    evals: [],
    annotations: [],
    report: null,
  };
}

export function snapshotFromRuntime(
  rt: GameReviewRuntime,
): GameReviewSnapshot | null {
  if (rt.status !== "done" || !rt.report) return null;
  if (rt.evals.some((e) => e == null)) return null;
  return {
    profile: rt.profile,
    evals: rt.evals as PlyEval[],
    annotations: rt.annotations,
    report: rt.report,
  };
}

export function runtimeFromSnapshot(
  snap: GameReviewSnapshot,
  gen: number,
): GameReviewRuntime {
  return {
    status: "done",
    gen,
    profile: snap.profile,
    donePlies: snap.evals.length,
    totalPlies: snap.evals.length,
    evals: snap.evals,
    annotations: snap.annotations,
    report: snap.report,
  };
}

export function serializeReview(snap: GameReviewSnapshot): string {
  return JSON.stringify(snap);
}

export function parseReviewJson(raw: string | null | undefined): GameReviewSnapshot | null {
  if (!raw || !raw.trim()) return null;
  try {
    const o = JSON.parse(raw) as GameReviewSnapshot;
    if (!o || !Array.isArray(o.evals) || !Array.isArray(o.annotations)) {
      return null;
    }
    return o;
  } catch {
    return null;
  }
}

/** Format red-advantage cp as PGN {%eval} body (pawns or #mate). */
export function formatEvalComment(redCp: number): string {
  const abs = Math.abs(redCp);
  if (abs >= 99_000) {
    const ply = 100_000 - abs;
    const sign = redCp >= 0 ? "" : "-";
    return `#${sign}${Math.max(0, ply)}`;
  }
  const pawns = redCp / 100;
  const t = pawns.toFixed(2);
  return pawns >= 0 ? `+${t}` : t;
}

/** Build movetext fragment with optional {%eval} after each move. */
export function appendEvalComments(
  moves: string[],
  evals: (PlyEval | null)[],
): string {
  let out = "";
  for (let i = 0; i < moves.length; i++) {
    if (i % 2 === 0) out += `${i / 2 + 1}. `;
    out += moves[i];
    const ev = evals[i + 1];
    if (ev) {
      out += ` {%eval ${formatEvalComment(ev.redCp)}}`;
    }
    out += " ";
  }
  return out.trimEnd();
}

/**
 * Strip `{%eval …}` (and other `{…}`) comments; return moves + optional redCp per move.
 * Used when importing annotated PGN in the desktop shell.
 */
export function extractEvalComments(movetext: string): {
  cleaned: string;
  evalsAfterMove: (number | null)[];
} {
  const evalsAfterMove: (number | null)[] = [];
  const cleaned = movetext.replace(/\{[^}]*\}/g, (block) => {
    const m = /%eval\s+([#+\-\d.]+)/i.exec(block);
    if (!m) {
      evalsAfterMove.push(null);
      return " ";
    }
    const raw = m[1]!;
    if (raw.startsWith("#")) {
      const n = Number(raw.slice(1));
      if (!Number.isFinite(n)) {
        evalsAfterMove.push(null);
        return " ";
      }
      const matePly = Math.abs(n);
      const redCp = (n >= 0 ? 1 : -1) * (100_000 - matePly);
      evalsAfterMove.push(redCp);
      return " ";
    }
    const pawns = Number(raw);
    if (!Number.isFinite(pawns)) {
      evalsAfterMove.push(null);
      return " ";
    }
    evalsAfterMove.push(Math.round(pawns * 100));
    return " ";
  });
  return { cleaned, evalsAfterMove };
}

export type ScorePositionFn = (fen: string) => Promise<{
  scoreCp: number;
  bestmove: string;
  depth?: number;
}>;

/** Mock scorer for Vite preview (no UCI). */
export function mockScorePosition(fen: string): {
  scoreCp: number;
  bestmove: string;
  depth: number;
} {
  const { red, black } = majorMaterial(fen);
  const mat = red - black;
  // Crude STM-relative: if black to move, flip.
  let side: Side = "red";
  try {
    side = parseFen(fen).side;
  } catch {
    /* keep red */
  }
  const redCp = Math.max(-800, Math.min(800, mat / 3));
  const scoreCp = side === "red" ? redCp : -redCp;
  return { scoreCp, bestmove: "a0a0", depth: 1 };
}

export async function scoreWithEngine(
  fen: string,
  profile: GameReviewProfile,
): Promise<{ scoreCp: number; bestmove: string; depth?: number }> {
  const opts = analyzeOptsForProfile(profile);
  const result: AnalysisResult = await analyzeFen({
    fen,
    multipv: 1,
    ponder: false,
    thinktype: opts.thinktype,
    thinktimeSec: opts.thinktimeSec,
    thinkdepth: opts.thinkdepth,
    movetimeMs: opts.movetimeMs,
  });
  const line = result.lines[0];
  return {
    scoreCp: line?.scoreCp ?? 0,
    bestmove: result.bestmove || line?.bestmove || "",
    depth: line?.depth,
  };
}

export type RunGameReviewArgs = {
  startFen: string;
  moves: string[];
  /** Precomputed FEN after each ply; length moves.length+1. */
  fens: string[];
  profile: GameReviewProfile;
  gen: number;
  isCancelled: () => boolean;
  scorePosition: ScorePositionFn;
  onProgress: (partial: {
    donePlies: number;
    totalPlies: number;
    evals: (PlyEval | null)[];
  }) => void;
};

export async function runGameReview(
  args: RunGameReviewArgs,
): Promise<GameReviewRuntime> {
  const totalPlies = args.moves.length + 1;
  const evals: (PlyEval | null)[] = Array.from(
    { length: totalPlies },
    () => null,
  );

  for (let ply = 0; ply < totalPlies; ply++) {
    if (args.isCancelled()) {
      return {
        status: "cancelled",
        gen: args.gen,
        profile: args.profile,
        donePlies: ply,
        totalPlies,
        evals,
        annotations: [],
        report: null,
      };
    }
    const fen = args.fens[ply] ?? args.startFen;
    let side: Side = "red";
    try {
      side = parseFen(fen).side;
    } catch {
      /* keep */
    }
    const scored = await args.scorePosition(fen);
    if (args.isCancelled()) {
      return {
        status: "cancelled",
        gen: args.gen,
        profile: args.profile,
        donePlies: ply,
        totalPlies,
        evals,
        annotations: [],
        report: null,
      };
    }
    const redCp = toRedAdvantageCp(scored.scoreCp, side);
    evals[ply] = {
      redCp,
      scoreCp: scored.scoreCp,
      bestmove: scored.bestmove || undefined,
      depth: scored.depth,
    };
    args.onProgress({ donePlies: ply + 1, totalPlies, evals: [...evals] });
  }

  const annotations = buildAnnotations(args.moves, evals, args.fens);
  const report = buildReport(annotations, args.moves, args.fens);
  return {
    status: "done",
    gen: args.gen,
    profile: args.profile,
    donePlies: totalPlies,
    totalPlies,
    evals,
    annotations,
    report,
  };
}

export async function cancelEngineQuietly(): Promise<void> {
  try {
    await stopEngine();
  } catch {
    /* ignore */
  }
}
