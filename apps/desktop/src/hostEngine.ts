/**
 * Host-side engine helpers for the xiangqix-ui App shell.
 */
import {
  analyzeFen,
  analyzeFenChannel,
  analyzeSecondaryFenChannel,
  BUILTIN_ENGINE_PATH,
  importEngineArchive,
  isTauriRuntime,
  onEngineInstallProgress,
  openExternalEnginesGuidePage,
  setEngineConfig,
  stopEngine,
  stopSecondaryEngine,
  useBuiltinEngine,
  type AnalysisLine,
  type EngineConfigDto,
  type EngineImportSlot,
} from "./engineBridge";
import { analysisLinesToMultiPv, boardFen } from "./fenAdapter";
import { isLegacyExternalEnginePath } from "./prefs";
import type { Camp, EngineInstallStatus, MultiPVArrow, MultiPVLine, Piece } from "./types/xiangqi";

export type InitialEnginePrefs = {
  enginePath?: string;
  engineWorkDir?: string;
  evalFile?: string;
  engineProtocol?: string;
};

export async function resolveInitialEngineStatus(
  saved?: InitialEnginePrefs,
): Promise<EngineInstallStatus> {
  if (!isTauriRuntime()) {
    return "missing";
  }
  const useBuiltin = async (): Promise<EngineInstallStatus> => {
    await useBuiltinEngine();
    return "ready";
  };

  try {
    const savedPath = saved?.enginePath?.trim() || "";
    // 没有显式选择外部引擎、选择的就是内置引擎、或命中历史遗留的第三方引擎时，
    // 一律使用内置引擎。旧版本留在应用数据里的导入包不再被自动探测并加载。
    if (!savedPath || savedPath === BUILTIN_ENGINE_PATH || isLegacyExternalEnginePath(savedPath)) {
      return await useBuiltin();
    }

    try {
      await setEngineConfig({
        path: savedPath,
        workingDir: saved?.engineWorkDir?.trim() || undefined,
        evalFile: saved?.evalFile?.trim() || undefined,
        protocol: saved?.engineProtocol || undefined,
      });
      return "ready";
    } catch {
      // 用户显式选择的外部引擎失效时回落到内置引擎，而不是扫描历史导入目录。
      return await useBuiltin();
    }
  } catch {
    /* missing */
  }
  return "missing";
}

export async function runImportEngineArchive(
  onProgress: (pct: number, message?: string) => void,
  slot: EngineImportSlot = "primary",
): Promise<EngineConfigDto | null> {
  if (!isTauriRuntime()) {
    throw new Error("浏览器预览无法导入引擎，请使用桌面客户端");
  }
  const unlisten = await onEngineInstallProgress((p) => {
    const pct =
      p.total > 0
        ? Math.max(0, Math.min(100, Math.round((100 * p.loaded) / p.total)))
        : 20;
    const msg = [p.phase, p.message].filter(Boolean).join(" · ");
    onProgress(pct, msg || undefined);
  });
  try {
    const res = await importEngineArchive(slot);
    if (!res) {
      return null;
    }
    onProgress(100, "导入完成");
    return res;
  } finally {
    unlisten?.();
  }
}

export async function openEngineGuidePage(): Promise<void> {
  await openExternalEnginesGuidePage();
}

export type LiveAnalysis = {
  fen: string;
  lines: MultiPVLine[];
  arrows: MultiPVArrow[];
};

export type LiveAnalysisOpts = {
  pieces: Piece[];
  turn: Camp;
  /** Optional FEN halfmove/fullmove clocks (capture-based). */
  fenClock?: { halfmove?: number; fullmove?: number };
  multipv?: number;
  /** Search mode. Study analysis passes this explicitly; default is continuous. */
  mode?: 'depth' | 'movetime' | 'infinite' | 'budget';
  /** Depth cap for `depth` / `budget` mode. */
  thinkdepth?: number;
  /** Time cap (ms) for `movetime` / `budget` mode. */
  moveTimeMs?: number;
  onUpdate: (data: LiveAnalysis) => void;
  onDone?: () => void;
  onError?: (message: string) => void;
};

async function startSlotLiveAnalysis(
  slot: 'primary' | 'secondary',
  opts: LiveAnalysisOpts,
): Promise<() => void> {
  const fen = boardFen(opts.pieces, opts.turn, opts.fenClock);
  if (!isTauriRuntime()) {
    throw new Error("浏览器预览无法进行引擎分析，请使用桌面客户端");
  }

  const startChannelFn =
    slot === 'primary' ? analyzeFenChannel : analyzeSecondaryFenChannel;

  let active = true;
  let streamGen: number | null = null;
  let pendingRaw: { gen?: number; lines: AnalysisLine[] } | null = null;
  let hasFlushedFirst = false;

  const flush = () => {
    if (!active || !pendingRaw) return;
    if (
      streamGen !== null &&
      pendingRaw.gen !== undefined &&
      pendingRaw.gen !== streamGen
    ) {
      pendingRaw = null;
      return;
    }
    const raw = pendingRaw;
    pendingRaw = null;
    hasFlushedFirst = true;
    const converted = analysisLinesToMultiPv(opts.pieces, opts.turn, raw.lines);
    opts.onUpdate({ fen, ...converted });
  };

  const flushTimer = window.setInterval(flush, 40);

  try {
    const mode = opts.mode ?? 'infinite';
    const thinktype =
      mode === 'depth' ? 1 : mode === 'movetime' ? 0 : mode === 'budget' ? 3 : 2;
    streamGen = await startChannelFn(
      {
        fen,
        multipv: opts.multipv ?? (slot === 'primary' ? 3 : 1),
        ponder: false,
        thinktype,
        thinkdepth: opts.thinkdepth ?? 24,
        movetimeMs: opts.moveTimeMs ?? 3000,
      },
      {
        onInfo: (payload) => {
          if (!active) return;
          if (payload.fen && payload.fen !== fen) return;
          if (
            streamGen !== null &&
            payload.gen !== undefined &&
            payload.gen !== streamGen
          ) {
            return;
          }
          const lines = payload.lines.map((l, i) =>
            i === 0 && (l.hashfull == null || l.hashfull === 0) && payload.hashfull
              ? { ...l, hashfull: payload.hashfull ?? undefined }
              : l,
          );
          pendingRaw = { gen: payload.gen, lines };
          if (!hasFlushedFirst) {
            flush();
          }
        },
        onBestmove: (bm) => {
          if (!active || bm.slot !== slot) return;
          if (streamGen !== null && bm.gen !== streamGen) return;
          if (bm.fen && bm.fen !== fen) return;
          if (pendingRaw) {
            flush();
          }
          active = false;
          window.clearInterval(flushTimer);
          opts.onDone?.();
        },
        onError: (err) => {
          if (!active || err.slot !== slot) return;
          if (streamGen !== null && err.gen !== streamGen) return;
          active = false;
          window.clearInterval(flushTimer);
          opts.onError?.(err.message || "引擎意外退出");
        },
      },
    );
    // Flush any early valid frame that arrived right before invoke resolved.
    if (pendingRaw && !hasFlushedFirst) {
      flush();
    }
  } catch (err) {
    active = false;
    window.clearInterval(flushTimer);
    throw err;
  }

  return () => {
    active = false;
    window.clearInterval(flushTimer);
    // Do not call engine_stop here: whole-game review also bumps review_gen on stop,
    // and effect cleanup racing a new review channel would cancel the scan.
  };
}

export async function startLiveAnalysis(opts: LiveAnalysisOpts): Promise<() => void> {
  return startSlotLiveAnalysis('primary', opts);
}

export async function stopLiveAnalysis(): Promise<void> {
  await stopEngine();
}

export async function startSecondaryLiveAnalysis(
  opts: LiveAnalysisOpts,
): Promise<() => void> {
  return startSlotLiveAnalysis('secondary', opts);
}

export async function stopSecondaryLiveAnalysis(): Promise<void> {
  await stopSecondaryEngine();
}

/** One-shot engine move for play-vs-engine / hint. */
export async function engineBestMove(opts: {
  fen: string;
  multipv?: number;
  thinktype?: number;
  thinktimeSec?: number;
  thinkdepth?: number;
  movetimeMs?: number;
  skillLevel?: number;
  limitStrength?: boolean;
  uciElo?: number;
  ownBook?: boolean;
  bookVariety?: number;
  /** Reset engine hash (`ucinewgame`) before this search. */
  newGame?: boolean;
}): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const result = await analyzeFen({
    fen: opts.fen,
    multipv: opts.multipv ?? 1,
    thinktype: opts.thinktype ?? 0,
    thinktimeSec: opts.thinktimeSec ?? 1,
    thinkdepth: opts.thinkdepth ?? 12,
    movetimeMs: opts.movetimeMs ?? 800,
    skillLevel: opts.skillLevel,
    limitStrength: opts.limitStrength,
    uciElo: opts.uciElo,
    ownBook: opts.ownBook,
    bookVariety: opts.bookVariety,
    newGame: opts.newGame,
    ponder: false,
  });
  return result.bestmove || result.lines[0]?.bestmove || null;
}

export { isTauriRuntime };
