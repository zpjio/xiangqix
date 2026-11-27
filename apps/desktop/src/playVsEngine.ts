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
  /** UCI `Skill Level` 0..=20 (20 = full strength). */
  skillLevel: number;
  /** Enable built-in UCI OwnBook for opening variety. */
  ownBook: boolean;
  /** UCI `BookVariety` 0..=100 (0 = always top-weight book move). */
  bookVariety: number;
};

export const PLAY_DIFFICULTIES: readonly PlayDifficulty[] = [
  {
    id: "beginner",
    label: "入门",
    thinktype: 1,
    thinkdepth: 2,
    thinktimeSec: 1,
    movetimeMs: 200,
    skillLevel: 3,
    ownBook: true,
    bookVariety: 80,
  },
  {
    id: "novice",
    label: "新手",
    thinktype: 1,
    thinkdepth: 3,
    thinktimeSec: 1,
    movetimeMs: 400,
    skillLevel: 6,
    ownBook: true,
    bookVariety: 70,
  },
  {
    id: "amateur",
    label: "业余",
    thinktype: 0,
    thinkdepth: 8,
    thinktimeSec: 1,
    movetimeMs: 800,
    // Full skill: short think only — no deliberate weaker-move noise.
    skillLevel: 20,
    ownBook: true,
    bookVariety: 60,
  },
  {
    id: "advanced",
    label: "进阶",
    thinktype: 0,
    thinkdepth: 12,
    thinktimeSec: 2,
    movetimeMs: 2500,
    skillLevel: 20,
    ownBook: true,
    bookVariety: 55,
  },
  {
    id: "expert",
    label: "专业",
    thinktype: 0,
    thinkdepth: 18,
    thinktimeSec: 5,
    movetimeMs: 5000,
    // Full skill; strength gap vs master is search budget only.
    skillLevel: 20,
    ownBook: true,
    bookVariety: 50,
  },
  {
    id: "master",
    label: "大师",
    // Depth mode: returns as soon as depth is reached. thinktimeSec is only the
    // host wait. Opening depth 24 on the v3.1 net is about 50s at 8 threads, so
    // 45s used to expire first and the UI dropped the move. If a later position
    // still exceeds this budget, the host stops the search and plays the best
    // move of the last finished iteration.
    thinktype: 1,
    thinkdepth: 24,
    thinktimeSec: 90,
    movetimeMs: 8000,
    skillLevel: 20,
    // Pure NNUE search. The builtin book returns immediately at depth 1 for the
    // first 20 plies and never consults the net, which made 大师 play like a
    // short repertoire instead of the loaded weights.
    ownBook: false,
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

/** AnalyzeOpts fields for a one-shot engine reply. */
export function analyzeOptsForDifficulty(id: PlayDifficultyId): {
  multipv: number;
  ponder: boolean;
  thinktype: number;
  thinktimeSec: number;
  thinkdepth: number;
  movetimeMs: number;
  skillLevel: number;
  ownBook: boolean;
  bookVariety: number;
} {
  const d = difficultyById(id);
  return {
    multipv: 1,
    ponder: false,
    thinktype: d.thinktype,
    thinktimeSec: d.thinktimeSec,
    thinkdepth: d.thinkdepth,
    movetimeMs: d.movetimeMs,
    skillLevel: d.skillLevel,
    ownBook: d.ownBook,
    bookVariety: d.bookVariety,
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
    if (!Number.isInteger(d.bookVariety) || d.bookVariety < 0 || d.bookVariety > 100) {
      errors.push(`${d.id}: bookVariety must be 0..=100`);
    }
    if (typeof d.ownBook !== "boolean") {
      errors.push(`${d.id}: ownBook must be boolean`);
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
  }
  const master = PLAY_DIFFICULTIES.find((d) => d.id === "master");
  if (
    !master ||
    master.skillLevel !== 20 ||
    master.thinktype !== 1 ||
    master.thinkdepth < 22 ||
    master.ownBook
  ) {
    errors.push("master must be Skill Level 20, depth >= 22, and OwnBook off");
  }
  if (!ids.has(DEFAULT_PLAY_DIFFICULTY)) {
    errors.push("DEFAULT_PLAY_DIFFICULTY missing from table");
  }
  return errors;
}
