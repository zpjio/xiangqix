/**
 * Human vs engine (人机对弈) — difficulty presets and pure helpers.
 * Maps named levels onto AnalyzeOpts (movetime / depth) + UCI Skill Level
 * + OwnBook / BookVariety for opening repertoire variety.
 *
 * Skill Level < 20 enables the engine's deliberate weaker-move picker and depth
 * cap; 20 is full strength. OwnBook uses the built-in classical repertoire with
 * weighted random picks while still in book.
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

/** thinktype: 0 = movetime, 1 = depth (matches Tauri AnalyzeOpts). */
export type PlayDifficulty = {
  id: PlayDifficultyId;
  label: string;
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
  /** UCI `BookVariety` 0..=100 (0 = always top-weight book move). */
  bookVariety: number;
};

export const PLAY_DIFFICULTIES: readonly PlayDifficulty[] = [
  {
    id: "beginner",
    label: "入门",
    thinktype: 0,
    thinkdepth: 3,
    thinktimeSec: 1,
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
    thinktype: 0,
    thinkdepth: 4,
    thinktimeSec: 1,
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
    thinktype: 0,
    thinkdepth: 6,
    thinktimeSec: 1,
    movetimeMs: 900,
    skillLevel: 9,
    limitStrength: true,
    uciElo: 1650,
    ownBook: true,
    bookVariety: 60,
  },
  {
    id: "advanced",
    label: "进阶",
    thinktype: 0,
    thinkdepth: 9,
    thinktimeSec: 2,
    movetimeMs: 1800,
    skillLevel: 13,
    limitStrength: true,
    uciElo: 2000,
    ownBook: true,
    bookVariety: 55,
  },
  {
    id: "expert",
    label: "专业",
    thinktype: 0,
    thinkdepth: 13,
    thinktimeSec: 4,
    movetimeMs: 3500,
    skillLevel: 17,
    limitStrength: true,
    uciElo: 2350,
    ownBook: true,
    bookVariety: 50,
  },
  {
    id: "master",
    label: "大师",
    // Depth mode: returns as soon as depth is reached. thinktimeSec is only the
    // host wait. If a position exceeds this budget, the host stops the search
    // and plays the best move of the last finished iteration.
    thinktype: 1,
    thinkdepth: 24,
    thinktimeSec: 90,
    movetimeMs: 8000,
    skillLevel: 20,
    limitStrength: false,
    uciElo: 2800,
    ownBook: true,
    bookVariety: 35,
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

/** AnalyzeOpts fields for a one-shot engine reply. */
export function analyzeOptsForDifficulty(
  id: PlayDifficultyId,
  opts?: { useOpeningBook?: boolean },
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
  return {
    multipv: 1,
    ponder: false,
    thinktype: d.thinktype,
    thinktimeSec: d.thinktimeSec,
    thinkdepth: d.thinkdepth,
    movetimeMs: d.movetimeMs,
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
    master.thinktype !== 1 ||
    master.thinkdepth < 22 ||
    !master.ownBook ||
    master.bookVariety > 40
  ) {
    errors.push(
      "master must be full strength (limitStrength=false, Skill Level 20), depth >= 22, and OwnBook on with tight variety (<= 40)",
    );
  }
  if (!ids.has(DEFAULT_PLAY_DIFFICULTY)) {
    errors.push("DEFAULT_PLAY_DIFFICULTY missing from table");
  }
  return errors;
}
