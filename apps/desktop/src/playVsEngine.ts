/**
 * Human vs engine (人机对弈) — calibrated 6-tier difficulty presets and move-budget helpers.
 * Maps named levels onto AnalyzeOpts (movetime / depth) + UCI Skill Level / UCI_Elo
 * + OwnBook / BookVariety for opening repertoire variety.
 *
 * Tiers step cleanly by ~300-350 Elo from 1000 to 2350, topped by `master` ("全力")
 * running at full unrestricted strength (`limitStrength=false`, `Skill Level=20`)
 * with time-budgeted or clock-aware search instead of an unpredictable fixed depth.
 */

import type { Side } from "./fen";

export type PlayDifficultyId =
  | "beginner"
  | "novice"
  | "amateur"
  | "advanced"
  | "expert"
  | "master";

export type PlayHumanSideChoice = "red" | "black" | "random";

export type FullStrengthMoveTimeMs = 3000 | 5000 | 10000 | 20000;

export const FULL_STRENGTH_MOVETIME_OPTIONS: readonly {
  ms: FullStrengthMoveTimeMs;
  label: string;
}[] = [
  { ms: 3000, label: "3秒" },
  { ms: 5000, label: "5秒" },
  { ms: 10000, label: "10秒" },
  { ms: 20000, label: "20秒" },
] as const;

export const DEFAULT_FULL_STRENGTH_MOVETIME_MS: FullStrengthMoveTimeMs = 5000;

/** thinktype: 0 = movetime, 1 = depth (matches Tauri AnalyzeOpts). */
export type PlayDifficulty = {
  id: PlayDifficultyId;
  label: string;
  /** Short scale subtitle for UI badges (e.g. "1650" or "极限"). */
  scaleHint: string;
  thinktype: 0 | 1;
  thinktimeSec: number;
  thinkdepth: number;
  movetimeMs: number;
  /** UCI `Skill Level` 0..=20 (20 = full strength; legacy fallback for external engines). */
  skillLevel: number;
  /** UCI `UCI_LimitStrength` — enables calibrated human-like Elo sparring. */
  limitStrength: boolean;
  /** UCI `UCI_Elo` (800..=2800) when `limitStrength` is enabled. */
  uciElo: number;
  /** Enable built-in UCI OwnBook for opening variety. */
  ownBook: boolean;
  /** UCI `BookVariety` 0..=100 (0 = always top-weight strongest book move). */
  bookVariety: number;
};

export const PLAY_DIFFICULTIES: readonly PlayDifficulty[] = [
  {
    id: "beginner",
    label: "入门",
    scaleHint: "1000",
    thinktype: 0,
    thinkdepth: 4,
    thinktimeSec: 2,
    movetimeMs: 400,
    skillLevel: 2,
    limitStrength: true,
    uciElo: 1000,
    ownBook: true,
    bookVariety: 80,
  },
  {
    id: "novice",
    label: "新手",
    scaleHint: "1300",
    thinktype: 0,
    thinkdepth: 5,
    thinktimeSec: 2,
    movetimeMs: 600,
    skillLevel: 5,
    limitStrength: true,
    uciElo: 1300,
    ownBook: true,
    bookVariety: 70,
  },
  {
    id: "amateur",
    label: "业余",
    scaleHint: "1650",
    thinktype: 0,
    thinkdepth: 7,
    thinktimeSec: 3,
    movetimeMs: 1000,
    skillLevel: 9,
    limitStrength: true,
    uciElo: 1650,
    ownBook: true,
    bookVariety: 60,
  },
  {
    id: "advanced",
    label: "进阶",
    scaleHint: "2000",
    thinktype: 0,
    thinkdepth: 10,
    thinktimeSec: 4,
    movetimeMs: 1800,
    skillLevel: 13,
    limitStrength: true,
    uciElo: 2000,
    ownBook: true,
    bookVariety: 50,
  },
  {
    id: "expert",
    label: "大师",
    scaleHint: "2350",
    thinktype: 0,
    thinkdepth: 14,
    thinktimeSec: 6,
    movetimeMs: 3500,
    skillLevel: 17,
    limitStrength: true,
    uciElo: 2350,
    ownBook: true,
    bookVariety: 35,
  },
  {
    id: "master",
    label: "全力",
    scaleHint: "极限",
    // Time-budgeted full strength: reaches very deep endgames without stalling
    // unpredictably on sharp middlegames, and adapts seamlessly to chess clocks.
    thinktype: 0,
    thinkdepth: 30,
    thinktimeSec: 15,
    movetimeMs: 5000, // matches DEFAULT_FULL_STRENGTH_MOVETIME_MS
    skillLevel: 20,
    limitStrength: false,
    uciElo: 2800,
    ownBook: true,
    bookVariety: 0,
  },
] as const;

export const DEFAULT_PLAY_DIFFICULTY: PlayDifficultyId = "amateur";
export const DEFAULT_PLAY_SIDE: PlayHumanSideChoice = "red";

export function isPlayDifficultyId(v: unknown): v is PlayDifficultyId {
  return (
    v === "beginner" ||
    v === "novice" ||
    v === "amateur" ||
    v === "advanced" ||
    v === "expert" ||
    v === "master"
  );
}

export function isPlayHumanSideChoice(v: unknown): v is PlayHumanSideChoice {
  return v === "red" || v === "black" || v === "random";
}

export function difficultyById(id: PlayDifficultyId): PlayDifficulty {
  return (
    PLAY_DIFFICULTIES.find((d) => d.id === id) ??
    PLAY_DIFFICULTIES.find((d) => d.id === DEFAULT_PLAY_DIFFICULTY)!
  );
}

export function resolveHumanSide(choice: PlayHumanSideChoice): Side {
  if (choice === "random") {
    return Math.random() < 0.5 ? "red" : "black";
  }
  return choice;
}

/**
 * Compute the effective per-move search time (ms) for a Play-vs-Engine reply:
 * - Without a chess clock: `master` uses `fullStrengthMoveTimeMs` (3s/5s/10s/20s),
 *   other tiers use their calibrated `movetimeMs`.
 * - With an active chess clock: `master` allocates dynamically from remaining time
 *   + increment (`remain / 28 + inc * 0.75`, safely capped at `min(25% remain, 25s)`);
 *   weaker tiers cap their normal time by the same safety ceiling so the bot never flags.
 */
export function computePlayMoveBudgetMs(opts: {
  difficultyId: PlayDifficultyId;
  fullStrengthMoveTimeMs?: FullStrengthMoveTimeMs;
  clockEnabled?: boolean;
  botRemainMs?: number | null;
  incrementMs?: number;
}): number {
  const d = difficultyById(opts.difficultyId);
  const baseMs =
    d.id === "master"
      ? (opts.fullStrengthMoveTimeMs ?? DEFAULT_FULL_STRENGTH_MOVETIME_MS)
      : d.movetimeMs;

  if (
    !opts.clockEnabled ||
    opts.botRemainMs == null ||
    !Number.isFinite(opts.botRemainMs) ||
    opts.botRemainMs <= 0
  ) {
    return baseMs;
  }

  const remain = Math.max(0, opts.botRemainMs);
  const inc = Math.max(0, opts.incrementMs ?? 0);
  const safeCapMs = Math.max(250, Math.min(Math.round(remain * 0.25), 25_000));

  if (d.id === "master") {
    const dynamicMs = Math.round(remain / 28 + inc * 0.75);
    const floorMs = Math.min(400, safeCapMs);
    return Math.max(floorMs, Math.min(dynamicMs, safeCapMs));
  }

  return Math.max(200, Math.min(baseMs, safeCapMs));
}

/** AnalyzeOpts fields for a one-shot engine reply. */
export function analyzeOptsForDifficulty(
  id: PlayDifficultyId,
  opts?: { useOpeningBook?: boolean; movetimeOverrideMs?: number },
): {
  multipv: number;
  ponder: boolean;
  thinktype: number;
  thinktimeSec: number;
  thinkdepth: number;
  movetimeMs: number;
  skillLevel: number;
  limitStrength: boolean;
  uciElo: number;
  ownBook: boolean;
  bookVariety: number;
} {
  const d = difficultyById(id);
  const ownBook = opts?.useOpeningBook ?? d.ownBook;
  const movetimeMs = Math.max(200, Math.round(opts?.movetimeOverrideMs ?? d.movetimeMs));
  const thinktimeSec = Math.max(d.thinktimeSec, Math.ceil(movetimeMs / 1000) + 5);
  return {
    multipv: 1,
    ponder: false,
    thinktype: d.thinktype,
    thinktimeSec,
    thinkdepth: d.thinkdepth,
    movetimeMs,
    skillLevel: d.skillLevel,
    limitStrength: d.limitStrength,
    uciElo: d.uciElo,
    ownBook,
    bookVariety: ownBook ? d.bookVariety : 0,
  };
}

/**
 * How many plies to drop so that after takeback it is human's turn
 * (and at least one ply was removed when possible).
 */
export function takebackPlyCount(opts: {
  moveCount: number;
  sideToMove: Side;
  humanSide: Side;
}): number {
  const { moveCount, sideToMove, humanSide } = opts;
  if (moveCount <= 0) return 0;
  if (sideToMove === humanSide) {
    // Human to move: undo human + engine reply (2), or just 1 if only one ply.
    return Math.min(2, moveCount);
  }
  // Engine to move (or thinking): undo the human's last move (1).
  return 1;
}

/** Invariants for the difficulty table (used by check script / sanity). */
export function validatePlayDifficultyTable(): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  let prevSkill = -1;
  let prevElo = -1;
  let prevDepth = -1;
  let prevMovetime = -1;
  for (const d of PLAY_DIFFICULTIES) {
    if (ids.has(d.id)) errors.push(`duplicate id ${d.id}`);
    ids.add(d.id);
    if (!d.label.trim()) errors.push(`${d.id}: empty label`);
    if (d.thinktype !== 0 && d.thinktype !== 1) {
      errors.push(`${d.id}: bad thinktype`);
    }
    if (d.thinktype === 1 && d.thinkdepth < 1) {
      errors.push(`${d.id}: depth must be >= 1`);
    }
    if (d.thinktype === 0 && d.movetimeMs < 50) {
      errors.push(`${d.id}: movetime too small`);
    }
    if (!Number.isInteger(d.skillLevel) || d.skillLevel < 0 || d.skillLevel > 20) {
      errors.push(`${d.id}: skillLevel must be 0..=20`);
    }
    if (!Number.isInteger(d.uciElo) || d.uciElo < 800 || d.uciElo > 2800) {
      errors.push(`${d.id}: uciElo must be 800..=2800`);
    }
    if (d.uciElo <= prevElo) {
      errors.push(`${d.id}: uciElo must be strictly increasing down the table`);
    }
    if (!Number.isInteger(d.bookVariety) || d.bookVariety < 0 || d.bookVariety > 100) {
      errors.push(`${d.id}: bookVariety must be 0..=100`);
    }
    if (typeof d.ownBook !== "boolean") {
      errors.push(`${d.id}: ownBook must be boolean`);
    } else if (!d.ownBook) {
      errors.push(`${d.id}: ownBook should default to true`);
    }
    if (d.skillLevel < prevSkill) {
      errors.push(`${d.id}: skillLevel must be non-decreasing down the table`);
    }
    if (d.thinktype === 1) {
      if (d.thinkdepth < prevDepth) {
        errors.push(`${d.id}: depth must be non-decreasing among depth tiers`);
      }
      prevDepth = d.thinkdepth;
    } else if (d.movetimeMs < prevMovetime) {
      errors.push(`${d.id}: movetime must be non-decreasing among timed tiers`);
    } else {
      prevMovetime = d.movetimeMs;
    }
    prevSkill = d.skillLevel;
    prevElo = d.uciElo;
  }
  const master = PLAY_DIFFICULTIES.find((d) => d.id === "master");
  if (
    !master ||
    master.skillLevel !== 20 ||
    master.limitStrength ||
    master.thinktype !== 0 ||
    master.movetimeMs < 3000 ||
    !master.ownBook ||
    master.bookVariety !== 0
  ) {
    errors.push(
      "master must be full strength (limitStrength=false, Skill Level 20), time-budgeted (>= 3000ms), and OwnBook on with bookVariety=0",
    );
  }
  if (!ids.has(DEFAULT_PLAY_DIFFICULTY)) {
    errors.push("DEFAULT_PLAY_DIFFICULTY missing from table");
  }
  return errors;
}
