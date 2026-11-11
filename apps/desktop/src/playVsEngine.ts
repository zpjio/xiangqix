/**
 * Human vs engine (人机对弈) — difficulty presets and pure helpers.
 * Maps named levels onto existing AnalyzeOpts (movetime / depth).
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
};

export const PLAY_DIFFICULTIES: readonly PlayDifficulty[] = [
  {
    id: "beginner",
    label: "入门",
    thinktype: 1,
    thinkdepth: 2,
    thinktimeSec: 1,
    movetimeMs: 200,
  },
  {
    id: "novice",
    label: "新手",
    thinktype: 1,
    thinkdepth: 4,
    thinktimeSec: 1,
    movetimeMs: 400,
  },
  {
    id: "amateur",
    label: "业余",
    thinktype: 0,
    thinkdepth: 8,
    thinktimeSec: 1,
    movetimeMs: 1000,
  },
  {
    id: "advanced",
    label: "进阶",
    thinktype: 0,
    thinkdepth: 12,
    thinktimeSec: 2,
    movetimeMs: 2000,
  },
  {
    id: "expert",
    label: "专业",
    thinktype: 0,
    thinkdepth: 16,
    thinktimeSec: 4,
    movetimeMs: 4000,
  },
  {
    id: "master",
    label: "大师",
    thinktype: 0,
    thinkdepth: 20,
    thinktimeSec: 8,
    movetimeMs: 8000,
  },
] as const;

export const DEFAULT_PLAY_DIFFICULTY: PlayDifficultyId = "amateur";
export const DEFAULT_PLAY_SIDE: PlayHumanSideChoice = "red";

export type PlayState = {
  humanSide: Side;
  difficultyId: PlayDifficultyId;
  engineThinking: boolean;
  peekAnalysis: boolean;
  /** Bumped to ignore stale engine replies after stop / takeback / exit. */
  searchGen: number;
  /** When true, do not auto-request another engine move (hard failure). */
  suppressEngineReply: boolean;
};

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
} {
  const d = difficultyById(id);
  return {
    multipv: 1,
    ponder: false,
    thinktype: d.thinktype,
    thinktimeSec: d.thinktimeSec,
    thinkdepth: d.thinkdepth,
    movetimeMs: d.movetimeMs,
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
  }
  if (!ids.has(DEFAULT_PLAY_DIFFICULTY)) {
    errors.push("DEFAULT_PLAY_DIFFICULTY missing from table");
  }
  return errors;
}
