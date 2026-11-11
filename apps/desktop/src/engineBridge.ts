import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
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

export type EngineOptionDto = {
  name: string;
  opt_type: string;
  default: string | null;
  min: string | null;
  max: string | null;
  vars: string[];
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

export type EngineConfigDto = {
  path?: string | null;
  workingDir?: string | null;
  evalFile?: string | null;
  resolved?: string | null;
  available: boolean;
};

export async function getEngineConfig(): Promise<EngineConfigDto | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<EngineConfigDto>("engine_get_config");
  } catch {
    return null;
  }
}

export async function setEngineConfig(opts: {
  path: string;
  workingDir?: string;
  evalFile?: string;
}): Promise<EngineConfigDto> {
  return invoke<EngineConfigDto>("engine_set_config", {
    args: {
      path: opts.path,
      working_dir: opts.workingDir || null,
      eval_file: opts.evalFile || null,
    },
  });
}

export async function pickEngineBinary(): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string | null>("engine_pick_binary");
  } catch {
    return null;
  }
}

export async function pickEvalFile(): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string | null>("engine_pick_eval_file");
  } catch {
    return null;
  }
}

export function isTauriRuntime(): boolean {
  return inTauri();
}

export async function listEngineOptions(): Promise<EngineOptionDto[]> {
  if (!inTauri()) return [];
  try {
    return await invoke<EngineOptionDto[]>("engine_options");
  } catch {
    return [];
  }
}

export async function setEngineOption(
  name: string,
  value: string,
): Promise<void> {
  if (!inTauri()) return;
  await invoke("engine_set_option", { args: { name, value } });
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

/** Continuous MultiPV; listen via onEngineInfo. */
export async function analyzeFenStream(opts: {
  fen: string;
  multipv?: number;
  ponder?: boolean;
}): Promise<void> {
  await invoke("engine_analyze_stream", {
    opts: {
      fen: opts.fen,
      multipv: opts.multipv ?? 3,
      ponder: opts.ponder ?? false,
      thinktype: 2,
    },
  });
}

export async function onEngineInfo(
  cb: (payload: { lines: AnalysisLine[]; hashfull?: number | null }) => void,
): Promise<UnlistenFn> {
  if (!inTauri()) return () => undefined;
  return listen<{
    lines: Array<{
      multipv: number;
      depth: number;
      score_cp: number;
      nodes: number;
      hashfull: number | null;
      pv: string;
      bestmove: string;
    }>;
    hashfull: number | null;
  }>("engine://info", (ev) => {
    cb({
      hashfull: ev.payload.hashfull,
      lines: ev.payload.lines.map((l) => ({
        multipv: l.multipv,
        depth: l.depth,
        scoreCp: l.score_cp,
        nodes: l.nodes,
        hashfull: l.hashfull ?? undefined,
        pv: l.pv,
        bestmove: l.bestmove,
      })),
    });
  });
}

export async function onEngineBestmove(
  cb: (payload: { bestmove: string; ponder?: string | null }) => void,
): Promise<UnlistenFn> {
  if (!inTauri()) return () => undefined;
  return listen<{ bestmove: string; ponder: string | null }>(
    "engine://bestmove",
    (ev) => cb(ev.payload),
  );
}

export async function stopEngine(): Promise<void> {
  if (!inTauri()) return;
  await invoke("engine_stop");
}

export async function legalMoves(fen: string): Promise<string[]> {
  if (inTauri()) {
    try {
      return await invoke<string[]>("rules_legal_moves", { fen });
    } catch {
      /* fall through to local rules */
    }
  }
  const { localLegalMoves } = await import("./rules");
  return localLegalMoves(fen);
}

export async function applyMoveFen(
  fen: string,
  uci: string,
): Promise<string | null> {
  if (inTauri()) {
    try {
      return await invoke<string>("rules_apply_move", { fen, uci });
    } catch {
      /* fall through to local rules */
    }
  }
  const { localApplyMove } = await import("./rules");
  return localApplyMove(fen, uci);
}

export async function replayToPly(
  startFen: string,
  moves: string[],
  ply: number,
): Promise<string | null> {
  if (inTauri()) {
    try {
      return await invoke<string>("rules_replay", {
        startFen,
        moves,
        ply,
      });
    } catch {
      /* fall through */
    }
  }
  const { localReplay } = await import("./rules");
  return localReplay(startFen, moves, ply);
}

export async function parsePgn(text: string): Promise<{
  moves: string[];
  endFen: string;
  startFen?: string;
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

export type ConnectEventDto = {
  kind: string;
  fen?: string | null;
  uci?: string | null;
  message?: string | null;
};

export async function connectSelectScheme(name: string): Promise<boolean> {
  if (!inTauri()) return false;
  try {
    await invoke("connect_select_scheme", {
      args: { name, platform: "mock", templates_dir: "." },
    });
    return true;
  } catch {
    return false;
  }
}

export async function connectCalibrate(opts: {
  originX: number;
  originY: number;
  cell: number;
}): Promise<boolean> {
  if (!inTauri()) return false;
  try {
    await invoke("connect_calibrate", {
      args: {
        origin_x: opts.originX,
        origin_y: opts.originY,
        cell_w: opts.cell,
        cell_h: opts.cell,
      },
    });
    return true;
  } catch {
    return false;
  }
}

export async function connectStart(): Promise<boolean> {
  if (!inTauri()) return false;
  try {
    await invoke("connect_start");
    return true;
  } catch {
    return false;
  }
}

export async function connectStop(): Promise<void> {
  if (!inTauri()) return;
  try {
    await invoke("connect_stop");
  } catch {
    /* ignore */
  }
}

export async function connectPoll(): Promise<ConnectEventDto[]> {
  if (!inTauri()) return [];
  try {
    return await invoke<ConnectEventDto[]>("connect_poll");
  } catch {
    return [];
  }
}
