/**
 * Whole-game analysis (棋谱分析) — scoring, labels, phase report.
 * See docs/game-review.md.
 */

import {
  analyzeFen,
  stopEngine,
  type AnalysisResult,
  type TacticalMotifDto,
} from "./engineBridge";
import { accuracyFromQualities } from "./constants/xiangqiConstants";
import { toRedAdvantageCp } from "./formatEval";
import { parseFen, type Side } from "./fen";
import { MATE_CP_THRESHOLD } from "./utils/evalFormat";
import {
  getSafeLegalMovesForPiece,
  parseFenToPieces,
} from "./utils/xiangqiRules";

export type GameReviewProfile = "shallow" | "standard" | "deep";

export type MoveQuality = "妙" | "优" | "良" | "缓" | "败";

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
  /** Optional tactical motifs detected for this blunder/key move. */
  motifs?: TacticalMotifDto[];
  /** Optional natural Chinese tactical explanation from engine explain API. */
  explanationZh?: string;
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
  /** Estimated remaining scan time from observed per-ply throughput. */
  etaMs?: number | null;
  evals: (PlyEval | null)[];
  annotations: MoveAnnotation[];
  report: GameReviewReport | null;
};

/** Loss thresholds. 妙 is the engine best move; remaining bands match docs/game-review.md. */
export const QUALITY_THRESHOLDS = {
  excellent: 30,
  good: 80,
  inaccuracy: 250,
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
  if (profile === "deep") {
    return {
      thinktype: 1,
      thinktimeSec: 2,
      thinkdepth: 16,
      movetimeMs: 2500,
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

export function qualityFromLoss(
  lossCp: number,
  isBest: boolean,
  isBrilliant?: boolean,
): MoveQuality {
  if (isBest) {
    return isBrilliant === false ? "优" : "妙";
  }
  if (lossCp < QUALITY_THRESHOLDS.excellent) return "优";
  if (lossCp < QUALITY_THRESHOLDS.good) return "良";
  if (lossCp < QUALITY_THRESHOLDS.inaccuracy) return "缓";
  return "败";
}

function isForcedSingleReply(fenBefore: string, mover: Side): boolean {
  if (!fenBefore) return false;
  const parsed = parseFenToPieces(fenBefore);
  if (!parsed) return false;
  let totalLegal = 0;
  for (const pc of parsed.pieces) {
    if (pc.camp !== mover) continue;
    totalLegal += getSafeLegalMovesForPiece(pc, parsed.pieces).length;
    if (totalLegal > 1) return false;
  }
  return totalLegal <= 1;
}

/**
 * Calibrated brilliant-move classifier:
 * Excludes routine opening moves (ply <= 6), forced single-reply moves, and already-crushing positions,
 * reserving 「妙」 for genuinely sharp, decisive, or critical best moves (typically 0–5 per game).
 */
export function isBrilliantBestMove(opts: {
  ply: number;
  mover: Side;
  beforeRed: number;
  afterRed: number;
  prevBeforeRed?: number;
  fenBefore: string;
}): boolean {
  const { ply, mover, beforeRed, afterRed, prevBeforeRed, fenBefore } = opts;
  if (ply <= 6) return false;

  const beforeWr = cpToWinProbability(beforeRed);
  const afterWr = cpToWinProbability(afterRed);
  const moverWrBefore = mover === "red" ? beforeWr : 1 - beforeWr;
  const moverWrAfter = mover === "red" ? afterWr : 1 - afterWr;

  // Finding a newly forced winning mate (not already mate-in-1)
  const moverWinsByMateAfter =
    mover === "red" ? afterRed >= MATE_CP_THRESHOLD : afterRed <= -MATE_CP_THRESHOLD;
  const moverAlreadyMatingBefore =
    mover === "red" ? beforeRed >= MATE_CP_THRESHOLD : beforeRed <= -MATE_CP_THRESHOLD;
  if (moverWinsByMateAfter && !moverAlreadyMatingBefore) {
    return !isForcedSingleReply(fenBefore, mover);
  }

  // Skip already-won mop-up or completely hopeless positions
  if (moverWrBefore >= 0.90 || moverWrBefore <= 0.08) {
    return false;
  }

  // Must not be the only legal move (e.g. forced check evasion)
  if (isForcedSingleReply(fenBefore, mover)) {
    return false;
  }

  // 1) Sharp gain discovered at deeper lookahead after the move
  if (moverWrAfter - moverWrBefore >= 0.06) {
    return true;
  }

  // 2) Punishing a sharp tactical mistake by the opponent on the immediately preceding ply
  if (typeof prevBeforeRed === "number" && Number.isFinite(prevBeforeRed)) {
    const prevWr = cpToWinProbability(prevBeforeRed);
    const moverWrPrev = mover === "red" ? prevWr : 1 - prevWr;
    if (moverWrBefore - moverWrPrev >= 0.14 && moverWrAfter >= 0.55) {
      return true;
    }
  }

  // 3) Precise defensive save in a critical middlegame/endgame
  if (ply >= 14 && moverWrBefore >= 0.20 && moverWrBefore <= 0.42 && moverWrAfter >= moverWrBefore + 0.02) {
    return true;
  }

  return false;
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
/** Logistic cp → win probability for expected-loss calibration. */
export function cpToWinProbability(cpRedAdvantage: number): number {
  return 1 / (1 + Math.exp(-0.004 * cpRedAdvantage));
}

/** Caps loss in already-winning positions only when the position remains decisively winning. */
const WON_POSITION_WIN_RATE = 0.94;
const STILL_WINNING_WIN_RATE = 0.90;
const WON_POSITION_LOSS_CAP_CP = 60;

export function lossForMove(opts: {
  mover: Side;
  beforeRed: number;
  afterRed: number;
  played: string;
  bestmove: string;
}): number {
  const { mover, beforeRed, afterRed, played, bestmove } = opts;
  if (played === bestmove) return 0;

  const beforeWr = cpToWinProbability(beforeRed);
  const afterWr = cpToWinProbability(afterRed);
  const moverWrBefore = mover === "red" ? beforeWr : 1 - beforeWr;
  const moverWrAfter = mover === "red" ? afterWr : 1 - afterWr;
  // At equal positions (cp=0), d(cpToWinProbability)/d(cp) = 0.004 * 0.25 = 0.001,
  // so multiplying ΔWr by 1000 preserves true centipawn scale near equality while
  // compressing noise in already-decided positions.
  let lossCp = Math.max(0, (moverWrBefore - moverWrAfter) * 1000);

  if (
    moverWrBefore >= WON_POSITION_WIN_RATE &&
    moverWrAfter >= STILL_WINNING_WIN_RATE
  ) {
    lossCp = Math.min(lossCp, WON_POSITION_LOSS_CAP_CP);
  }
  return Math.round(lossCp);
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
    const bestmove = (before.bestmove || "").trim();
    // Missing bestmove / score must not be treated as a perfect match ("妙").
    if (!bestmove) continue;
    const lossCp = lossForMove({
      mover,
      beforeRed: before.redCp,
      afterRed: after.redCp,
      played,
      bestmove,
    });
    const isBest = played === bestmove;
    const isBrilliant =
      isBest &&
      isBrilliantBestMove({
        ply: i + 1,
        mover,
        beforeRed: before.redCp,
        afterRed: after.redCp,
        prevBeforeRed: i > 0 ? evals[i - 1]?.redCp : undefined,
        fenBefore,
      });
    const quality = qualityFromLoss(lossCp, isBest, isBrilliant);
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
    {
      redQualities: MoveQuality[];
      blackQualities: MoveQuality[];
      redMistakes: number;
      blackMistakes: number;
    }
  > = {
    opening: { redQualities: [], blackQualities: [], redMistakes: 0, blackMistakes: 0 },
    middlegame: { redQualities: [], blackQualities: [], redMistakes: 0, blackMistakes: 0 },
    endgame: { redQualities: [], blackQualities: [], redMistakes: 0, blackMistakes: 0 },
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
      b.redQualities.push(ann.quality);
      if (ann.quality === "缓" || ann.quality === "败") b.redMistakes += 1;
    } else {
      b.blackQualities.push(ann.quality);
      if (ann.quality === "缓" || ann.quality === "败") b.blackMistakes += 1;
    }
  }

  // Ensure unused middle/end still listed; opening always if any moves.
  void moves;

  const phaseScores: PhaseScore[] = phases.map((phase) => {
    const b = buckets[phase];
    return {
      phase,
      label: phaseLabel(phase),
      red: accuracyFromQualities(b.redQualities),
      black: accuracyFromQualities(b.blackQualities),
      redMistakes: b.redMistakes,
      blackMistakes: b.blackMistakes,
    };
  });

  const mistakes = annotations.filter(
    (a) => a.quality === "缓" || a.quality === "败",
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

const REVIEW_CACHE_STORAGE_KEY = "xiangqix.reviewCache.v1";
const REVIEW_CACHE_MAX_ENTRIES = 20;

interface CachedReviewEntry {
  key: string;
  updatedAt: number;
  snapshot: GameReviewSnapshot;
}

/** Stable cache key for a game mainline (ignores FEN halfmove/fullmove clocks). */
export function computeReviewCacheKey(
  startFen: string,
  uciMoves: readonly string[],
): string {
  const fenParts = startFen.trim().split(/\s+/);
  const fenCore = fenParts.slice(0, 2).join(" ");
  return `${fenCore}|${uciMoves.join(" ")}`;
}

function readReviewCacheEntries(): CachedReviewEntry[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(REVIEW_CACHE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CachedReviewEntry =>
        Boolean(
          item &&
            typeof item === "object" &&
            typeof (item as CachedReviewEntry).key === "string" &&
            (item as CachedReviewEntry).snapshot &&
            Array.isArray((item as CachedReviewEntry).snapshot.evals) &&
            Array.isArray((item as CachedReviewEntry).snapshot.annotations),
        ),
    );
  } catch {
    return [];
  }
}

export function saveCachedReviewSnapshot(
  startFen: string,
  uciMoves: readonly string[],
  snapshot: GameReviewSnapshot,
): void {
  if (uciMoves.length === 0) return;
  try {
    if (typeof localStorage === "undefined") return;
    const key = computeReviewCacheKey(startFen, uciMoves);
    const prev = readReviewCacheEntries().filter((e) => e.key !== key);
    const next: CachedReviewEntry[] = [
      { key, updatedAt: Date.now(), snapshot },
      ...prev,
    ].slice(0, REVIEW_CACHE_MAX_ENTRIES);
    localStorage.setItem(REVIEW_CACHE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors cleanly.
  }
}

export function loadCachedReviewSnapshot(
  startFen: string,
  uciMoves: readonly string[],
): GameReviewSnapshot | null {
  if (uciMoves.length === 0) return null;
  const key = computeReviewCacheKey(startFen, uciMoves);
  const found = readReviewCacheEntries().find((e) => e.key === key);
  return found ? found.snapshot : null;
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
      const isNegativeMate = raw.startsWith("#-");
      const redCp = (isNegativeMate ? -1 : 1) * (100_000 - matePly);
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
    etaMs?: number | null;
  }) => void;
};

export type RunGameReviewChannelArgs = Omit<RunGameReviewArgs, "scorePosition"> & {
  onChannelEvent: (event: {
    ply: number;
    totalPlies: number;
    redCp: number;
    scoreCp: number;
    bestmove: string;
    depth?: number;
    etaMs?: number | null;
  }) => void;
  startReviewChannel: (
    startFen: string,
    moves: string[],
    onProgress: RunGameReviewChannelArgs["onChannelEvent"],
  ) => Promise<boolean>;
};

export async function runGameReviewViaChannel(
  args: RunGameReviewChannelArgs,
): Promise<GameReviewRuntime> {
  const totalPlies = args.moves.length + 1;
  const evals: (PlyEval | null)[] = Array.from(
    { length: totalPlies },
    () => null,
  );

  const ok = await args.startReviewChannel(
    args.startFen,
    args.moves,
    (ev) => {
      if (args.isCancelled()) return;
      evals[ev.ply] = {
        redCp: ev.redCp,
        scoreCp: ev.scoreCp,
        bestmove: ev.bestmove || undefined,
        depth: ev.depth,
      };
      // Host analyzes end→start for hash locality; never use ply+1 as progress.
      const donePlies = evals.filter(Boolean).length;
      args.onProgress({
        donePlies,
        totalPlies: ev.totalPlies,
        evals: [...evals],
        etaMs: ev.etaMs,
      });
      args.onChannelEvent(ev);
    },
  );

  if (!ok || args.isCancelled()) {
    return {
      status: "cancelled",
      gen: args.gen,
      profile: args.profile,
      donePlies: evals.filter(Boolean).length,
      totalPlies,
      evals,
      annotations: [],
      report: null,
    };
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
