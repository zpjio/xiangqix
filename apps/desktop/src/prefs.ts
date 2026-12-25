import type { GameReviewProfile } from "./gameReview";
import {
  DEFAULT_FULL_STRENGTH_MOVETIME_MS,
  DEFAULT_PLAY_DIFFICULTY,
  DEFAULT_PLAY_SIDE,
  isPlayDifficultyId,
  isPlayHumanSideChoice,
  type FullStrengthMoveTimeMs,
  type PlayDifficultyId,
  type PlayHumanSideChoice,
} from "./playVsEngine";
import type {
  AppTheme,
  BoardTheme,
  ChessClockPresetId,
  DepthCeiling,
  FontScale,
  SyncStudyStrength,
  FontScheme,
} from "./types/xiangqi";

const KEY = "xiangqix.desktop.prefs.v1";

/** 内置引擎的规范别名；engineBridge 从此文件重导出，保持单一来源。 */
export const BUILTIN_ENGINE_PATH = "builtin://xiangqix-engine";

/**
 * 旧版曾被用户导入过的第三方引擎。历史安装可能把它的路径留在偏好里，
 * 升级后会被误当作主引擎自动加载；这里只做配置迁移，不删除用户磁盘文件。
 */
export function isLegacyExternalEnginePath(path: string): boolean {
  const s = path.trim();
  if (!s || s === BUILTIN_ENGINE_PATH) return false;
  const name = s.split(/[/\\]/).pop() || s;
  return /pikafish/i.test(name);
}

export type UiScale = FontScale;
export type UiTheme = AppTheme;
export type ReviewSpeed = "slow" | "normal" | "fast";
export type EngineProtocolPref = "auto" | "uci" | "ucci";
export type StartupAnalysisMode = "manual" | "remember" | "auto";

export function shouldAutoStartAnalysis(
  mode: StartupAnalysisMode,
  lastAnalysisEnabled: boolean,
  workspace: string,
): boolean {
  if (workspace !== "study") return false;
  if (mode === "auto") return true;
  if (mode === "remember") return Boolean(lastAnalysisEnabled);
  return false;
}

export type EngineProfilePref = {
  id: string;
  name: string;
  path: string;
  protocol: EngineProtocolPref;
  evalFile?: string;
};

export type DesktopPrefs = {
  multipv: number;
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
  uiTheme: UiTheme;
  sidebarOpen: boolean;
  sidebarWidth: number;
  wideThreeCol: boolean;
  soundEnabled: boolean;
  playHumanSide: PlayHumanSideChoice;
  playDifficulty: PlayDifficultyId;
  playPeekAnalysis: boolean;
  playUseOpeningBook: boolean;
  playFullStrengthMoveTimeMs: FullStrengthMoveTimeMs;
  reviewSpeed: ReviewSpeed;
  gameReviewProfile: GameReviewProfile;
  boardTheme: BoardTheme;
  fontScheme: FontScheme;
  threatRadar: boolean;
  useTraditionalChar: boolean;
  engineDepthPreset: 18 | 24 | 30;
  /** `null` keeps the study engine searching. A number stops at that depth. */
  depthCeiling: DepthCeiling;
  syncStudyStrength: SyncStudyStrength;
  engineMoveTimeMs: 3000 | 5000;
  /** User-picked second UCI/UCCI binary. Absent or empty means no second engine. */
  secondaryEnginePath: string;
  compareMode: boolean;
  engineProtocol: EngineProtocolPref;
  secondaryEngineProtocol: EngineProtocolPref;
  splitDualResources: boolean;
  engineProfiles: EngineProfilePref[];
  clockPresetId: ChessClockPresetId;
  showBoardCoordinates: boolean;
  cloudBookEnabled: boolean;
  cloudBookEndpoint: string;
  autoDownloadUpdate: boolean;
  startupAnalysisMode: StartupAnalysisMode;
  lastAnalysisEnabled: boolean;
};

export const DEFAULT_PREFS: DesktopPrefs = {
  multipv: 2,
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
  uiTheme: "dark",
  sidebarOpen: true,
  sidebarWidth: 420,
  wideThreeCol: false,
  soundEnabled: true,
  playHumanSide: DEFAULT_PLAY_SIDE,
  playDifficulty: DEFAULT_PLAY_DIFFICULTY,
  playPeekAnalysis: false,
  playUseOpeningBook: true,
  playFullStrengthMoveTimeMs: DEFAULT_FULL_STRENGTH_MOVETIME_MS,
  reviewSpeed: "normal",
  gameReviewProfile: "standard",
  boardTheme: "xuan-rosewood",
  fontScheme: "kaiti-serif",
  threatRadar: false,
  useTraditionalChar: false,
  engineDepthPreset: 24,
  depthCeiling: 24,
  syncStudyStrength: "standard",
  engineMoveTimeMs: 3000,
  secondaryEnginePath: "",
  compareMode: false,
  engineProtocol: "auto",
  secondaryEngineProtocol: "auto",
  splitDualResources: true,
  engineProfiles: [],
  clockPresetId: "none",
  showBoardCoordinates: true,
  cloudBookEnabled: false,
  cloudBookEndpoint: "https://www.chessdb.cn/chessdb.php",
  autoDownloadUpdate: true,
  startupAnalysisMode: "manual",
  lastAnalysisEnabled: false,
};

function parseStartupAnalysisMode(v: unknown): StartupAnalysisMode {
  if (v === "manual" || v === "remember" || v === "auto") return v;
  return DEFAULT_PREFS.startupAnalysisMode;
}

function parseProtocolPref(v: unknown): EngineProtocolPref {
  if (v === "uci" || v === "ucci" || v === "auto") return v;
  return "auto";
}

function parseEngineProfiles(v: unknown): EngineProfilePref[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((item): item is EngineProfilePref => Boolean(item && typeof item === "object"))
    .map((item) => ({
      id: String(item.id || ""),
      name: String(item.name || "本地引擎"),
      path: String(item.path || ""),
      protocol: parseProtocolPref(item.protocol),
      evalFile: typeof item.evalFile === "string" && item.evalFile.trim() ? item.evalFile.trim() : undefined,
    }))
    .filter((item) => item.id && item.path);
}

function parseGameReviewProfile(v: unknown): GameReviewProfile {
  if (v === "shallow" || v === "standard" || v === "deep") return v;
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

function parseUiTheme(v: unknown): UiTheme {
  if (v === "light" || v === "dark" || v === "eyecare") return v;
  return DEFAULT_PREFS.uiTheme;
}

function parseBoardTheme(v: unknown): BoardTheme {
  if (v === "xuan-rosewood" || v === "imperial-lacquer" || v === "song-celadon") {
    return v;
  }
  return DEFAULT_PREFS.boardTheme;
}

function parseFontScheme(v: unknown): FontScheme {
  if (v === "kaiti-serif" || v === "calligraphy-brush" || v === "seal-script") {
    return v;
  }
  return DEFAULT_PREFS.fontScheme;
}

function parseDepthPreset(v: unknown): 18 | 24 | 30 {
  if (v === 18 || v === 24 || v === 30) return v;
  return DEFAULT_PREFS.engineDepthPreset;
}

function parseDepthCeiling(raw: Partial<DesktopPrefs>): DepthCeiling {
  if (!Object.prototype.hasOwnProperty.call(raw, "depthCeiling")) return DEFAULT_PREFS.depthCeiling;
  const v = raw.depthCeiling;
  if (v === 18 || v === 24 || v === 30) return v;
  return null;
}

function parseSyncStudyStrength(v: unknown): SyncStudyStrength {
  if (v === "off" || v === "fast" || v === "standard" || v === "deep") return v;
  return DEFAULT_PREFS.syncStudyStrength;
}

function parseSidebarWidth(v: unknown): number {
  const n = Number(v);
  if (Number.isFinite(n) && n >= 340 && n <= 640) return Math.round(n);
  return DEFAULT_PREFS.sidebarWidth;
}

function parseFullStrengthMoveTimeMs(v: unknown): FullStrengthMoveTimeMs {
  if (v === 3000 || v === 5000 || v === 10000 || v === 20000) return v;
  return DEFAULT_FULL_STRENGTH_MOVETIME_MS;
}

function parseClockPresetId(v: unknown): ChessClockPresetId {
  if (v === "none" || v === "blitz-5-3" || v === "rapid-10-5" || v === "classical-20-10") {
    return v;
  }
  return DEFAULT_PREFS.clockPresetId;
}

export function loadPrefs(): DesktopPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<DesktopPrefs>;

    // 历史版本会把导入的第三方引擎写进偏好；升级后不再自动加载这些旧引擎，
    // 统一回落到内置引擎，避免用户看到外部引擎名或触发不兼容的二进制。
    const storedEnginePath = String(parsed.enginePath ?? "");
    const legacyPrimary = isLegacyExternalEnginePath(storedEnginePath);
    const storedSecondaryPath = String(parsed.secondaryEnginePath ?? "");
    const legacySecondary = isLegacyExternalEnginePath(storedSecondaryPath);
    const enginePath = legacyPrimary ? BUILTIN_ENGINE_PATH : storedEnginePath;
    const secondaryEnginePath = legacySecondary ? "" : storedSecondaryPath;
    const engineProfiles = parseEngineProfiles(parsed.engineProfiles).filter(
      (p) => !isLegacyExternalEnginePath(p.path) && !/pikafish/i.test(p.name),
    );

    return {
      ...DEFAULT_PREFS,
      ...parsed,
      multipv: Number(parsed.multipv) || DEFAULT_PREFS.multipv,
      thinktimeSec: Number(parsed.thinktimeSec) || DEFAULT_PREFS.thinktimeSec,
      thinkdepth: Number(parsed.thinkdepth) || DEFAULT_PREFS.thinkdepth,
      ponder: Boolean(parsed.ponder),
      flipped: Boolean(parsed.flipped),
      enginePath,
      engineWorkDir: legacyPrimary ? "" : String(parsed.engineWorkDir ?? ""),
      evalFile: legacyPrimary ? "" : String(parsed.evalFile ?? ""),
      threads: String(parsed.threads ?? ""),
      hashMb: String(parsed.hashMb ?? ""),
      rememberFen: Boolean(parsed.rememberFen),
      lastFen: String(parsed.lastFen ?? ""),
      uiScale: parseUiScale(parsed.uiScale),
      uiTheme: parseUiTheme(parsed.uiTheme),
      sidebarOpen:
        typeof parsed.sidebarOpen === "boolean"
          ? parsed.sidebarOpen
          : DEFAULT_PREFS.sidebarOpen,
      sidebarWidth: parseSidebarWidth(parsed.sidebarWidth),
      wideThreeCol: Boolean(parsed.wideThreeCol),
      soundEnabled:
        typeof parsed.soundEnabled === "boolean"
          ? parsed.soundEnabled
          : DEFAULT_PREFS.soundEnabled,
      playHumanSide: isPlayHumanSideChoice(parsed.playHumanSide)
        ? parsed.playHumanSide
        : DEFAULT_PREFS.playHumanSide,
      playDifficulty: isPlayDifficultyId(parsed.playDifficulty)
        ? parsed.playDifficulty
        : DEFAULT_PLAY_DIFFICULTY,
      playPeekAnalysis:
        typeof parsed.playPeekAnalysis === "boolean"
          ? parsed.playPeekAnalysis
          : DEFAULT_PREFS.playPeekAnalysis,
      playUseOpeningBook:
        typeof parsed.playUseOpeningBook === "boolean"
          ? parsed.playUseOpeningBook
          : DEFAULT_PREFS.playUseOpeningBook,
      playFullStrengthMoveTimeMs: parseFullStrengthMoveTimeMs(
        parsed.playFullStrengthMoveTimeMs,
      ),
      reviewSpeed: parseReviewSpeed(parsed.reviewSpeed),
      gameReviewProfile: parseGameReviewProfile(parsed.gameReviewProfile),
      boardTheme: parseBoardTheme(parsed.boardTheme),
      // 旧版独立 craftStyle 已废弃：棋子工艺随 boardTheme 捆绑派生，读到也忽略
      fontScheme: parseFontScheme(parsed.fontScheme),
      threatRadar: Boolean(parsed.threatRadar),
      useTraditionalChar: Boolean(parsed.useTraditionalChar),
      engineDepthPreset: parseDepthPreset(parsed.engineDepthPreset),
      depthCeiling: parseDepthCeiling(parsed),
      syncStudyStrength: parseSyncStudyStrength(parsed.syncStudyStrength),
      engineMoveTimeMs: parsed.engineMoveTimeMs === 5000 ? 5000 : 3000,
      secondaryEnginePath,
      compareMode: Boolean(parsed.compareMode && secondaryEnginePath),
      engineProtocol: parseProtocolPref(parsed.engineProtocol),
      secondaryEngineProtocol: parseProtocolPref(parsed.secondaryEngineProtocol),
      // Always split CPU/memory across dual engines to avoid oversubscription.
      splitDualResources: true,
      engineProfiles,
      clockPresetId: parseClockPresetId(parsed.clockPresetId),
      showBoardCoordinates:
        typeof parsed.showBoardCoordinates === "boolean"
          ? parsed.showBoardCoordinates
          : DEFAULT_PREFS.showBoardCoordinates,
      cloudBookEnabled: Boolean(parsed.cloudBookEnabled),
      cloudBookEndpoint:
        typeof parsed.cloudBookEndpoint === "string" && parsed.cloudBookEndpoint.trim()
          ? parsed.cloudBookEndpoint.trim()
          : DEFAULT_PREFS.cloudBookEndpoint,
      autoDownloadUpdate:
        typeof parsed.autoDownloadUpdate === "boolean"
          ? parsed.autoDownloadUpdate
          : DEFAULT_PREFS.autoDownloadUpdate,
      startupAnalysisMode: parseStartupAnalysisMode(parsed.startupAnalysisMode),
      lastAnalysisEnabled: Boolean(parsed.lastAnalysisEnabled),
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
  document.documentElement.dataset.fontScale = scale;
  document.documentElement.dataset.uiScale = scale;
}

export function applyUiTheme(theme: UiTheme): void {
  document.documentElement.dataset.theme = theme;
  if (theme === "dark") {
    document.documentElement.classList.add("dark");
  } else {
    document.documentElement.classList.remove("dark");
  }
}
