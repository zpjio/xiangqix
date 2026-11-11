import type { ThinkMode } from "./components/EnginePanel";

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
};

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
