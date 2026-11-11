import { invoke } from "@tauri-apps/api/core";
import type { MultiPvLine } from "./components/EnginePanel";

export type AnalysisResult = MultiPvLine & { bestmove: string };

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

export async function analyzeFen(
  fen: string,
  movetimeMs = 400,
): Promise<AnalysisResult> {
  const raw = await invoke<{
    multipv: number;
    depth: number;
    score_cp: number;
    nodes: number;
    pv: string;
    bestmove: string;
  }>("engine_analyze", { fen, movetime_ms: movetimeMs });
  return {
    multipv: raw.multipv,
    depth: raw.depth,
    scoreCp: raw.score_cp,
    nodes: raw.nodes,
    pv: raw.pv,
    bestmove: raw.bestmove,
  };
}

export async function stopEngine(): Promise<void> {
  if (!inTauri()) return;
  await invoke("engine_stop");
}
