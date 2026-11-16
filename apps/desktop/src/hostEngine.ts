/**
 * Host-side engine helpers for the xiangqix-ui App shell.
 */
import {
  analyzeFen,
  analyzeFenStream,
  analyzeSecondaryFenStream,
  getEngineInstallStatus,
  installRecommendedEngine,
  isTauriRuntime,
  onEngineInfo,
  onEngineInstallProgress,
  onSecondaryEngineInfo,
  openPikafishReleasePage,
  probeEngine,
  setEngineConfig,
  stopEngine,
  stopSecondaryEngine,
} from "./engineBridge";
import { analysisLinesToMultiPv, boardFen } from "./fenAdapter";
import type { Camp, EngineInstallStatus, MultiPVArrow, MultiPVLine, Piece } from "./types/xiangqi";

export async function resolveInitialEngineStatus(): Promise<EngineInstallStatus> {
  if (!isTauriRuntime()) {
    return "missing";
  }
  try {
    const st = await getEngineInstallStatus();
    if (st?.installed && st.path) {
      // Apply the installed binary + NNUE so the host spawns this exact
      // engine regardless of process CWD (CWD-relative fallback is dev-only).
      try {
        await setEngineConfig({ path: st.path, evalFile: st.evalFile ?? undefined });
      } catch {
        /* fall through to probe */
      }
      return "ready";
    }
    const path = await probeEngine();
    if (path) return "ready";
  } catch {
    /* missing */
  }
  return "missing";
}

export async function runRecommendedInstall(
  onProgress: (pct: number, message?: string) => void,
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error("浏览器预览无法安装引擎，请使用桌面客户端");
  }
  const unlisten = await onEngineInstallProgress((p) => {
    const pct =
      p.total > 0
        ? Math.max(0, Math.min(100, Math.round((100 * p.loaded) / p.total)))
        : 8;
    const msg = [p.phase, p.message].filter(Boolean).join(" · ");
    onProgress(pct, msg || undefined);
  });
  try {
    await installRecommendedEngine();
    onProgress(100, "安装完成");
  } finally {
    unlisten?.();
  }
}

export async function openEngineDownloadPage(): Promise<void> {
  await openPikafishReleasePage();
}

export type LiveAnalysis = {
  lines: MultiPVLine[];
  arrows: MultiPVArrow[];
};

export async function startLiveAnalysis(opts: {
  pieces: Piece[];
  turn: Camp;
  multipv: number;
  /** Search mode; defaults to depth-capped for backward compatibility. */
  mode?: 'depth' | 'movetime' | 'infinite';
  /** Depth cap for `depth` mode. */
  thinkdepth?: number;
  /** Time cap (ms) for `movetime` mode. */
  moveTimeMs?: number;
  onUpdate: (data: LiveAnalysis) => void;
}): Promise<() => void> {
  const fen = boardFen(opts.pieces, opts.turn);
  if (!isTauriRuntime()) {
    throw new Error("浏览器预览无法进行引擎分析，请使用桌面客户端");
  }

  let active = true;
  const unInfo = await onEngineInfo((payload) => {
    if (!active) return;
    const lines = payload.lines.map((l, i) =>
      i === 0 && (l.hashfull == null || l.hashfull === 0) && payload.hashfull
        ? { ...l, hashfull: payload.hashfull ?? undefined }
        : l,
    );
    opts.onUpdate(analysisLinesToMultiPv(opts.pieces, opts.turn, lines));
  });

  try {
    await stopEngine();
    const mode = opts.mode ?? 'depth';
    const thinktype = mode === 'depth' ? 1 : mode === 'movetime' ? 0 : 2;
    await analyzeFenStream({
      fen,
      multipv: opts.multipv,
      ponder: false,
      thinktype,
      thinkdepth: opts.thinkdepth ?? 24,
      movetimeMs: opts.moveTimeMs ?? 3000,
    });
  } catch (err) {
    active = false;
    unInfo();
    throw err;
  }

  return () => {
    active = false;
    unInfo();
    void stopEngine();
  };
}

export async function stopLiveAnalysis(): Promise<void> {
  await stopEngine();
}

export async function startSecondaryLiveAnalysis(opts: {
  pieces: Piece[];
  turn: Camp;
  /** Same MultiPV count as the primary engine. */
  multipv?: number;
  /** Same search mode as the primary engine. */
  mode?: 'depth' | 'movetime' | 'infinite';
  /** Same depth cap as the primary engine. */
  thinkdepth?: number;
  /** Same time cap (ms) as the primary engine. */
  moveTimeMs?: number;
  onUpdate: (data: LiveAnalysis) => void;
}): Promise<() => void> {
  if (!isTauriRuntime()) {
    throw new Error("浏览器预览无法进行引擎分析，请使用桌面客户端");
  }
  const fen = boardFen(opts.pieces, opts.turn);
  let active = true;
  const unInfo = await onSecondaryEngineInfo((payload) => {
    if (!active) return;
    opts.onUpdate(analysisLinesToMultiPv(opts.pieces, opts.turn, payload.lines));
  });
  try {
    await stopSecondaryEngine();
    const mode = opts.mode ?? 'depth';
    const thinktype = mode === 'depth' ? 1 : mode === 'movetime' ? 0 : 2;
    await analyzeSecondaryFenStream({
      fen,
      multipv: opts.multipv ?? 1,
      ponder: false,
      thinktype,
      thinkdepth: opts.thinkdepth ?? 24,
      movetimeMs: opts.moveTimeMs ?? 3000,
    });
  } catch (err) {
    active = false;
    unInfo();
    throw err;
  }
  return () => {
    active = false;
    unInfo();
    void stopSecondaryEngine();
  };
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
}): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const result = await analyzeFen({
    fen: opts.fen,
    multipv: opts.multipv ?? 1,
    thinktype: opts.thinktype ?? 0,
    thinktimeSec: opts.thinktimeSec ?? 1,
    thinkdepth: opts.thinkdepth ?? 12,
    movetimeMs: opts.movetimeMs ?? 800,
    ponder: false,
  });
  return result.bestmove || result.lines[0]?.bestmove || null;
}

export { isTauriRuntime };
