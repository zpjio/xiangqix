import type { ThinkMode } from "./components/EnginePanel";
import type { ReviewSpeed } from "./components/BoardNav";
import type { GameReviewProfile } from "./gameReview";
import {
  DEFAULT_PLAY_DIFFICULTY,
  DEFAULT_PLAY_SIDE,
  isPlayDifficultyId,
  isPlayHumanSideChoice,
  type PlayDifficultyId,
  type PlayHumanSideChoice,
} from "./playVsEngine";

const KEY = "xiangqix.desktop.prefs.v1";

export type UiScale = "standard" | "large" | "xlarge";

export type DesktopPrefs = {
  multipv: number;
  thinkMode: ThinkMode;
  thinktimeSec: number;
  thinkdepth: number;
  ponder: boolean;
  flipped: boolean;
  enginePath: string;
  engineWorkDir: string;
  evalFile: string;
  threads: string;
  hashMb: string;
  rememberFen: boolean;
  lastFen: string;
  uiScale: UiScale;
  sidebarOpen: boolean;
  /** Procedural move SFX; default on. */
  soundEnabled: boolean;
  /** Last 人机对弈 seat choice in the new-game dialog. */
  playHumanSide: PlayHumanSideChoice;
  playDifficulty: PlayDifficultyId;
  playPeekAnalysis: boolean;
  /** Auto-review ply advance speed (not Connect 自动走棋). */
  reviewSpeed: ReviewSpeed;
  /** Whole-game analysis think profile (浅 / 标准). */
  gameReviewProfile: GameReviewProfile;
};

export const DEFAULT_PREFS: DesktopPrefs = {
  multipv: 3,
  thinkMode: "infinite",
  thinktimeSec: 1,
  thinkdepth: 12,
  ponder: false,
  flipped: false,
  enginePath: "",
  engineWorkDir: "",
  evalFile: "",
  threads: "",
  hashMb: "",
  rememberFen: false,
  lastFen: "",
  uiScale: "standard",
  sidebarOpen: true,
  soundEnabled: true,
  playHumanSide: DEFAULT_PLAY_SIDE,
  playDifficulty: DEFAULT_PLAY_DIFFICULTY,
  playPeekAnalysis: false,
  reviewSpeed: "normal",
  gameReviewProfile: "standard",
};

function parseGameReviewProfile(v: unknown): GameReviewProfile {
  if (v === "shallow" || v === "standard") return v;
  return DEFAULT_PREFS.gameReviewProfile;
}

function parseReviewSpeed(v: unknown): ReviewSpeed {
  if (v === "slow" || v === "normal" || v === "fast") return v;
  return DEFAULT_PREFS.reviewSpeed;
}

function parseUiScale(v: unknown): UiScale {
  if (v === "large" || v === "xlarge" || v === "standard") return v;
  return DEFAULT_PREFS.uiScale;
}

export function loadPrefs(): DesktopPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<DesktopPrefs>;
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      multipv: Number(parsed.multipv) || DEFAULT_PREFS.multipv,
      thinktimeSec: Number(parsed.thinktimeSec) || DEFAULT_PREFS.thinktimeSec,
      thinkdepth: Number(parsed.thinkdepth) || DEFAULT_PREFS.thinkdepth,
      thinkMode:
        parsed.thinkMode === "movetime" ||
        parsed.thinkMode === "depth" ||
        parsed.thinkMode === "infinite"
          ? parsed.thinkMode
          : DEFAULT_PREFS.thinkMode,
      ponder: Boolean(parsed.ponder),
      flipped: Boolean(parsed.flipped),
      enginePath: String(parsed.enginePath ?? ""),
      engineWorkDir: String(parsed.engineWorkDir ?? ""),
      evalFile: String(parsed.evalFile ?? ""),
      threads: String(parsed.threads ?? ""),
      hashMb: String(parsed.hashMb ?? ""),
      rememberFen: Boolean(parsed.rememberFen),
      lastFen: String(parsed.lastFen ?? ""),
      uiScale: parseUiScale(parsed.uiScale),
      sidebarOpen:
        typeof parsed.sidebarOpen === "boolean"
          ? parsed.sidebarOpen
          : DEFAULT_PREFS.sidebarOpen,
      soundEnabled:
        typeof parsed.soundEnabled === "boolean"
          ? parsed.soundEnabled
          : DEFAULT_PREFS.soundEnabled,
      playHumanSide: isPlayHumanSideChoice(parsed.playHumanSide)
        ? parsed.playHumanSide
        : DEFAULT_PREFS.playHumanSide,
      playDifficulty: isPlayDifficultyId(parsed.playDifficulty)
        ? parsed.playDifficulty
        : DEFAULT_PREFS.playDifficulty,
      playPeekAnalysis:
        typeof parsed.playPeekAnalysis === "boolean"
          ? parsed.playPeekAnalysis
          : DEFAULT_PREFS.playPeekAnalysis,
      reviewSpeed: parseReviewSpeed(parsed.reviewSpeed),
      gameReviewProfile: parseGameReviewProfile(parsed.gameReviewProfile),
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function savePrefs(prefs: DesktopPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* ignore quota */
  }
}

export function applyUiScale(scale: UiScale): void {
  document.documentElement.dataset.uiScale = scale;
}
