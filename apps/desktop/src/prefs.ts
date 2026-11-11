import type { ThinkMode } from "./components/EnginePanel";

const KEY = "xiangqix.desktop.prefs.v1";

export type DesktopPrefs = {
  multipv: number;
  thinkMode: ThinkMode;
  thinktimeSec: number;
  thinkdepth: number;
  ponder: boolean;
  flipped: boolean;
};

export const DEFAULT_PREFS: DesktopPrefs = {
  multipv: 3,
  thinkMode: "infinite",
  thinktimeSec: 1,
  thinkdepth: 12,
  ponder: false,
  flipped: false,
};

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
