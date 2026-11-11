import { invoke } from "@tauri-apps/api/core";
import type { MultiPvLine } from "./components/EnginePanel";

export type AnalysisLine = MultiPvLine & {
  hashfull?: number;
  bestmove?: string;
};

export type AnalysisResult = {
  lines: AnalysisLine[];
  bestmove: string;
  ponder?: string | null;
};

function inTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function probeEngine(): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string>("engine_status");
  } catch {
    return null;
  }
}

export async function startEngine(): Promise<string> {
  return invoke<string>("engine_start");
}

export async function analyzeFen(opts: {
  fen: string;
  movetimeMs?: number;
  multipv?: number;
  ponder?: boolean;
  thinktype?: number;
  thinktimeSec?: number;
  thinkdepth?: number;
}): Promise<AnalysisResult> {
  const raw = await invoke<{
    lines: Array<{
      multipv: number;
      depth: number;
      score_cp: number;
      nodes: number;
      hashfull: number | null;
      pv: string;
      bestmove: string;
    }>;
    bestmove: string;
    ponder: string | null;
  }>("engine_analyze", {
    opts: {
      fen: opts.fen,
      movetime_ms: opts.movetimeMs ?? 800,
      multipv: opts.multipv ?? 3,
      ponder: opts.ponder ?? false,
      thinktype: opts.thinktype ?? 0,
      thinktime_sec: opts.thinktimeSec ?? 1,
      thinkdepth: opts.thinkdepth ?? 12,
    },
  });
  return {
    bestmove: raw.bestmove,
    ponder: raw.ponder,
    lines: raw.lines.map((l) => ({
      multipv: l.multipv,
      depth: l.depth,
      scoreCp: l.score_cp,
      nodes: l.nodes,
      hashfull: l.hashfull ?? undefined,
      pv: l.pv,
      bestmove: l.bestmove,
    })),
  };
}

export async function stopEngine(): Promise<void> {
  if (!inTauri()) return;
  await invoke("engine_stop");
}

export async function legalMoves(fen: string): Promise<string[] | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string[]>("rules_legal_moves", { fen });
  } catch {
    return null;
  }
}

export async function applyMoveFen(
  fen: string,
  uci: string,
): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string>("rules_apply_move", { fen, uci });
  } catch {
    return null;
  }
}

export async function parsePgn(text: string): Promise<{
  moves: string[];
  endFen: string;
} | null> {
  if (!inTauri()) return null;
  try {
    return await invoke("pgn_parse", { text });
  } catch {
    return null;
  }
}

export async function exportPgn(
  moves: string[],
  result = "*",
): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string>("pgn_export", { moves, result });
  } catch {
    return null;
  }
}

export async function cloudQuery(fen: string): Promise<{
  status: string;
  moves: Array<{ uci: string }>;
  raw: string;
} | null> {
  if (!inTauri()) return null;
  try {
    return await invoke("cloud_query", { fen });
  } catch {
    return null;
  }
}
