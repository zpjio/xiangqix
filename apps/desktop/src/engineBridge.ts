import { Channel, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type AnalysisLine = {
  multipv: number;
  depth: number;
  selDepth?: number;
  scoreCp: number;
  nodes: number;
  /** Raw UCI nps from the engine; absent means the engine did not send it. */
  nps?: number | null;
  /** Raw UCI time (ms) reported with this info line. */
  timeMs?: number | null;
  pv: string;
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

function requireTauri(action: string): void {
  if (!inTauri()) {
    throw new Error(`浏览器预览无法${action}，请使用桌面客户端`);
  }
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
  /** UCI/UCCI `id name` captured after the host handshake; null before first analysis. */
  engineName?: string | null;
  protocol?: string;
  detectedProtocol?: string | null;
};

/** 常见引擎的中文/规范别名（界面紧凑显示用）。 */
const ENGINE_NAME_ALIASES: Array<[RegExp, string]> = [
  [/pikafish/i, '皮卡鱼'],
  [/天机|tianji|xqms/i, '天机'],
  [/旋风|cyclone/i, '象棋旋风'],
  [/佳佳|jiajia/i, '佳佳象棋'],
  [/名手|mingshou/i, '象棋名手'],
  [/fairy[- ]?stockfish/i, 'Fairy-Stockfish'],
  [/stockfish/i, 'Stockfish'],
  [/elephant/i, 'ElephantFish'],
];

/**
 * 将 UCI `id name` 或二进制文件名压缩为短显示名：
 * 命中别名表返回别名；否则取首个词（去掉版本/日期/架构尾巴）。
 */
export function friendlyEngineName(raw: string): string {
  const s = raw.trim();
  if (!s) return '本地引擎';
  for (const [re, alias] of ENGINE_NAME_ALIASES) {
    if (re.test(s)) return alias;
  }
  const base = s.split(/[/\\]/).pop() || s;
  const stem = base.replace(/\.(exe|app|bin)$/i, '');
  const first = stem.split(/[\s_.-]+/).find(Boolean);
  return first || '本地引擎';
}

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
  protocol?: string;
}): Promise<EngineConfigDto> {
  return invoke<EngineConfigDto>("engine_set_config", {
    args: {
      path: opts.path,
      working_dir: opts.workingDir || null,
      eval_file: opts.evalFile || null,
      protocol: opts.protocol || null,
    },
  });
}

export async function getSecondaryEngineConfig(): Promise<EngineConfigDto | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<EngineConfigDto>("engine_get_secondary_config");
  } catch {
    return null;
  }
}

export async function setSecondaryEngineConfig(opts: {
  path: string;
  workingDir?: string;
  evalFile?: string;
  protocol?: string;
}): Promise<EngineConfigDto> {
  return invoke<EngineConfigDto>("engine_set_secondary_config", {
    args: {
      path: opts.path,
      working_dir: opts.workingDir || null,
      eval_file: opts.evalFile || null,
      protocol: opts.protocol || null,
    },
  });
}

export type ResourceBudgetResultDto = {
  threadsPerSlot?: number | null;
  hashMbPerSlot?: number | null;
  isSplit: boolean;
};

export async function setEngineResourceBudget(opts: {
  threads?: number | null;
  hashMb?: number | null;
  splitOnDual: boolean;
  dualActive: boolean;
}): Promise<ResourceBudgetResultDto | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<ResourceBudgetResultDto>("engine_set_resource_budget", {
      args: {
        threads: opts.threads ?? null,
        hashMb: opts.hashMb ?? null,
        splitOnDual: opts.splitOnDual,
        dualActive: opts.dualActive,
      },
    });
  } catch {
    return null;
  }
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

export type EngineInstallStatus = {
  tag: string;
  installed: boolean;
  path?: string | null;
  evalFile?: string | null;
  installDir: string;
};

export type EngineInstallProgress = {
  phase: string;
  message: string;
  loaded: number;
  total: number;
};

export async function getEngineInstallStatus(): Promise<EngineInstallStatus | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<EngineInstallStatus>("engine_install_status");
  } catch {
    return null;
  }
}

export async function installRecommendedEngine(): Promise<EngineConfigDto> {
  return invoke<EngineConfigDto>("engine_install_recommended");
}

export async function openPikafishReleasePage(): Promise<void> {
  if (!inTauri()) {
    window.open(
      "https://github.com/official-pikafish/Pikafish/releases/latest",
      "_blank",
      "noopener,noreferrer",
    );
    return;
  }
  await invoke("engine_open_pikafish_page");
}

export async function onEngineInstallProgress(
  handler: (ev: EngineInstallProgress) => void,
): Promise<UnlistenFn | null> {
  if (!inTauri()) return null;
  return listen<EngineInstallProgress>("engine://install-progress", (e) => {
    handler(e.payload);
  });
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
  newGame?: boolean;
}): Promise<AnalysisResult> {
  const raw = await invoke<{
    lines: Array<{
      multipv: number;
      depth: number;
      seldepth?: number;
      score_cp: number;
      nodes: number;
      nps?: number | null;
      time_ms?: number | null;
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
      new_game: opts.newGame ?? false,
    },
  });
  return {
    bestmove: raw.bestmove,
    ponder: raw.ponder,
    lines: raw.lines.map((l) => ({
      multipv: l.multipv,
      depth: l.depth,
      selDepth: l.seldepth ?? l.depth,
      scoreCp: l.score_cp,
      nodes: l.nodes,
      nps: l.nps ?? null,
      timeMs: l.time_ms ?? null,
      hashfull: l.hashfull ?? undefined,
      pv: l.pv,
      bestmove: l.bestmove,
    })),
  };
}

/** Continuous MultiPV; listen via onEngineInfo. thinktype 2=infinite, 1=depth, 0=movetime. */
export async function analyzeFenStream(opts: {
  fen: string;
  multipv?: number;
  ponder?: boolean;
  thinktype?: number;
  thinkdepth?: number;
  movetimeMs?: number;
}): Promise<number> {
  return invoke<number>("engine_analyze_stream", {
    opts: {
      fen: opts.fen,
      multipv: opts.multipv ?? 3,
      ponder: opts.ponder ?? false,
      thinktype: opts.thinktype ?? 2,
      thinkdepth: opts.thinkdepth ?? 24,
      movetime_ms: opts.movetimeMs ?? 3000,
    },
  });
}

export type EngineChannelCallbacks = {
  onInfo: (payload: {
    slot?: string;
    gen?: number;
    fen?: string;
    lines: AnalysisLine[];
    hashfull?: number | null;
  }) => void;
  onBestmove?: (payload: {
    slot: string;
    gen: number;
    fen: string;
    bestmove: string;
    ponder?: string | null;
  }) => void;
  onError?: (payload: {
    slot: string;
    gen: number;
    fen: string;
    message: string;
  }) => void;
};

type RawStreamLine = {
  multipv: number;
  depth: number;
  seldepth?: number;
  score_cp: number;
  nodes: number;
  nps?: number | null;
  time_ms?: number | null;
  hashfull: number | null;
  pv: string;
  bestmove: string;
};

type RawEngineChannelEvent =
  | {
      kind: "info";
      slot?: string;
      gen?: number;
      fen?: string;
      lines: RawStreamLine[];
      hashfull: number | null;
    }
  | {
      kind: "bestmove";
      slot: string;
      gen: number;
      fen: string;
      bestmove: string;
      ponder?: string | null;
    }
  | {
      kind: "error";
      slot: string;
      gen: number;
      fen: string;
      message: string;
    };

function createEngineChannel(callbacks: EngineChannelCallbacks): Channel<RawEngineChannelEvent> {
  const ch = new Channel<RawEngineChannelEvent>();
  ch.onmessage = (ev) => {
    if (ev.kind === "info") {
      callbacks.onInfo({
        slot: ev.slot,
        gen: ev.gen,
        fen: ev.fen,
        hashfull: ev.hashfull,
        lines: ev.lines.map((l) => ({
          multipv: l.multipv,
          depth: l.depth,
          selDepth: l.seldepth ?? l.depth,
          scoreCp: l.score_cp,
          nodes: l.nodes,
          nps: l.nps ?? null,
          timeMs: l.time_ms ?? null,
          hashfull: l.hashfull ?? undefined,
          pv: l.pv,
          bestmove: l.bestmove,
        })),
      });
    } else if (ev.kind === "bestmove") {
      callbacks.onBestmove?.({
        slot: ev.slot,
        gen: ev.gen,
        fen: ev.fen,
        bestmove: ev.bestmove,
        ponder: ev.ponder ?? null,
      });
    } else if (ev.kind === "error") {
      callbacks.onError?.({
        slot: ev.slot,
        gen: ev.gen,
        fen: ev.fen,
        message: ev.message,
      });
    }
  };
  return ch;
}

type ReviewGameChannelRaw =
  | {
      event: "progress";
      ply: number;
      totalPlies: number;
      redCp: number;
      scoreCp: number;
      bestmove: string;
      depth?: number;
      etaMs?: number | null;
    }
  | { event: "done" }
  | { event: "error"; message: string };

export async function engineReviewGameChannel(
  args: {
    startFen: string;
    moves: string[];
    thinktype?: number;
    thinktimeSec?: number;
    thinkdepth?: number;
    movetimeMs?: number;
  },
  onProgress: (ev: Extract<ReviewGameChannelRaw, { event: "progress" }>) => void,
): Promise<boolean> {
  if (!inTauri()) return false;
  const ch = new Channel<ReviewGameChannelRaw>();
  let errored = false;
  ch.onmessage = (ev) => {
    if (ev.event === "progress") onProgress(ev);
    if (ev.event === "error") errored = true;
  };
  try {
    await invoke("engine_review_game_channel", {
      args: {
        startFen: args.startFen,
        moves: args.moves,
        opts: {
          fen: args.startFen,
          multipv: 1,
          ponder: false,
          thinktype: args.thinktype ?? 0,
          thinktime_sec: args.thinktimeSec ?? 1,
          thinkdepth: args.thinkdepth ?? 12,
          movetime_ms: args.movetimeMs,
          new_game: false,
        },
      },
      onEvent: ch,
    });
    return !errored;
  } catch {
    return false;
  }
}

/** Point-to-point MultiPV streaming via Tauri v2 IPC Channel. */
export async function analyzeFenChannel(
  opts: {
    fen: string;
    multipv?: number;
    ponder?: boolean;
    thinktype?: number;
    thinkdepth?: number;
    movetimeMs?: number;
  },
  callbacks: EngineChannelCallbacks,
): Promise<number> {
  const onEvent = createEngineChannel(callbacks);
  return invoke<number>("engine_analyze_channel", {
    opts: {
      fen: opts.fen,
      multipv: opts.multipv ?? 3,
      ponder: opts.ponder ?? false,
      thinktype: opts.thinktype ?? 2,
      thinkdepth: opts.thinkdepth ?? 24,
      movetime_ms: opts.movetimeMs ?? 3000,
    },
    onEvent,
  });
}

/** Secondary-slot MultiPV streaming via Tauri v2 IPC Channel. */
export async function analyzeSecondaryFenChannel(
  opts: {
    fen: string;
    multipv?: number;
    ponder?: boolean;
    thinktype?: number;
    thinkdepth?: number;
    movetimeMs?: number;
  },
  callbacks: EngineChannelCallbacks,
): Promise<number> {
  const onEvent = createEngineChannel(callbacks);
  return invoke<number>("engine_secondary_analyze_channel", {
    opts: {
      fen: opts.fen,
      multipv: opts.multipv ?? 1,
      ponder: opts.ponder ?? false,
      thinktype: opts.thinktype ?? 2,
      thinkdepth: opts.thinkdepth ?? 24,
      movetime_ms: opts.movetimeMs ?? 3000,
    },
    onEvent,
  });
}

export async function onEngineInfo(
  cb: (payload: {
    slot?: string;
    gen?: number;
    fen?: string;
    lines: AnalysisLine[];
    hashfull?: number | null;
  }) => void,
): Promise<UnlistenFn> {
  if (!inTauri()) return () => undefined;
  return listen<{
    slot?: string;
    gen?: number;
    fen?: string;
    lines: Array<{
      multipv: number;
      depth: number;
      seldepth?: number;
      score_cp: number;
      nodes: number;
      nps?: number | null;
      time_ms?: number | null;
      hashfull: number | null;
      pv: string;
      bestmove: string;
    }>;
    hashfull: number | null;
  }>("engine://info", (ev) => {
    cb({
      slot: ev.payload.slot,
      gen: ev.payload.gen,
      fen: ev.payload.fen,
      hashfull: ev.payload.hashfull,
      lines: ev.payload.lines.map((l) => ({
        multipv: l.multipv,
        depth: l.depth,
        selDepth: l.seldepth ?? l.depth,
        scoreCp: l.score_cp,
        nodes: l.nodes,
        nps: l.nps ?? null,
        timeMs: l.time_ms ?? null,
        hashfull: l.hashfull ?? undefined,
        pv: l.pv,
        bestmove: l.bestmove,
      })),
    });
  });
}

export async function onEngineError(
  cb: (payload: { slot: string; gen: number; fen: string; message: string }) => void,
): Promise<UnlistenFn> {
  if (!inTauri()) return () => undefined;
  return listen<{ slot: string; gen: number; fen: string; message: string }>(
    "engine://error",
    (ev) => cb(ev.payload),
  );
}

export type TacticalThreatDto = {
  from: string;
  to: string;
  kind: string;
  gainCp: number;
};

export async function queryTacticalThreats(fen: string): Promise<TacticalThreatDto[]> {
  if (!inTauri()) return [];
  try {
    return await invoke<TacticalThreatDto[]>("rules_tactical_threats", { fen });
  } catch {
    return [];
  }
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

export async function engineNewGame(): Promise<void> {
  if (!inTauri()) return;
  try {
    await invoke("engine_new_game");
  } catch {
    /* ignore if engine not started yet */
  }
}

export async function legalMoves(fen: string): Promise<string[]> {
  requireTauri("查询着法");
  return invoke<string[]>("rules_legal_moves", { fen });
}

export async function applyMoveFen(
  fen: string,
  uci: string,
): Promise<string | null> {
  requireTauri("校验着法");
  try {
    return await invoke<string>("rules_apply_move", { fen, uci });
  } catch {
    return null;
  }
}

export async function replayToPly(
  startFen: string,
  moves: string[],
  ply: number,
): Promise<string | null> {
  requireTauri("重放棋谱");
  try {
    return await invoke<string>("rules_replay", {
      startFen,
      moves,
      ply,
    });
  } catch {
    return null;
  }
}

export async function replayAllFens(
  startFen: string,
  moves: string[],
): Promise<string[] | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string[]>("rules_replay_all", {
      startFen,
      moves,
    });
  } catch {
    return null;
  }
}

export async function parsePgn(text: string): Promise<{
  moves: string[];
  endFen: string;
  startFen?: string;
  headers?: Record<string, string>;
  result?: string | null;
  gameCount?: number;
  /** Red-advantage cp after each move (from {%eval}). */
  evalsCp?: (number | null)[];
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
  headers?: Record<string, string>,
  evalsCp?: (number | null)[],
): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string>("pgn_export", {
      moves,
      result,
      headers,
      evals_cp: evalsCp ?? null,
    });
  } catch {
    return null;
  }
}

export type GameRecord = {
  id: number;
  uuid?: string;
  revision?: number;
  deviceId?: string;
  source: "history" | "library" | string;
  origin: string;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
  red: string;
  black: string;
  event: string;
  date: string;
  result: string;
  startFen: string;
  movesUci: string;
  plyCount: number;
  headers?: Record<string, string>;
  /** Whole-game review JSON from 棋谱分析. */
  reviewJson?: string;
  /** Serialized variation tree JSON from 拆棋复盘. */
  treeJson?: string;
};

export type GamesListFilter = {
  source?: string | null;
  pinnedOnly?: boolean;
  player?: string;
  event?: string;
  result?: string;
  date?: string;
  limit?: number;
  offset?: number;
};

export type GameSummaryRecord = Omit<GameRecord, "reviewJson" | "treeJson">;

export type OpeningMoveStatDto = {
  uci: string;
  count: number;
  redWins: number;
  draws: number;
  blackWins: number;
};

export type GameUpsertPayload = {
  id?: number | null;
  uuid?: string | null;
  source: "history" | "library";
  origin: string;
  pinned?: boolean;
  red?: string;
  black?: string;
  event?: string;
  date?: string;
  result?: string;
  startFen?: string;
  movesUci: string[];
  headers?: Record<string, string>;
  reviewJson?: string | null;
  treeJson?: string | null;
};

export async function gamesListSummaries(
  filter?: GamesListFilter,
): Promise<GameSummaryRecord[]> {
  if (!inTauri()) return [];
  try {
    return await invoke<GameSummaryRecord[]>("games_list_summaries", {
      filter: filter ?? null,
    });
  } catch {
    return [];
  }
}

export async function gamesOpeningStats(
  fen: string,
  folderId?: string | null,
): Promise<OpeningMoveStatDto[] | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<OpeningMoveStatDto[]>("games_opening_stats", {
      fen,
      folderId: folderId ?? null,
    });
  } catch {
    return null;
  }
}

export async function libraryMigrateLocalCache(payload: {
  folders: { id: string; name: string }[];
  mistakeCards: { id: string; payloadJson: string }[];
}): Promise<boolean> {
  if (!inTauri()) return false;
  try {
    await invoke("library_migrate_local_cache", { payload });
    return true;
  } catch {
    return false;
  }
}

export async function gamesList(
  filter?: GamesListFilter,
): Promise<GameRecord[]> {
  if (!inTauri()) return [];
  try {
    return await invoke<GameRecord[]>("games_list", { filter: filter ?? null });
  } catch {
    return [];
  }
}

export async function gamesGet(id: number): Promise<GameRecord | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<GameRecord>("games_get", { id });
  } catch {
    return null;
  }
}

export async function gamesUpsert(
  game: GameUpsertPayload,
): Promise<GameRecord | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<GameRecord>("games_upsert", { game });
  } catch (e) {
    console.warn("games_upsert", e);
    return null;
  }
}

export async function gamesDelete(id: number): Promise<boolean> {
  if (!inTauri()) return false;
  try {
    await invoke("games_delete", { id });
    return true;
  } catch {
    return false;
  }
}

export async function gamesSetPinned(
  id: number,
  pinned: boolean,
): Promise<GameRecord | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<GameRecord>("games_set_pinned", { id, pinned });
  } catch {
    return null;
  }
}

export async function gamesImportPgn(
  text: string,
  source: "history" | "library" = "library",
): Promise<number[]> {
  if (!inTauri()) return [];
  try {
    return await invoke<number[]>("games_import_pgn", { text, source });
  } catch {
    return [];
  }
}

export async function gamesImportPgnFile(
  source: "history" | "library" = "library",
): Promise<number[]> {
  if (!inTauri()) return [];
  try {
    return await invoke<number[]>("games_import_pgn_file", { source });
  } catch {
    return [];
  }
}

export async function gamesExportPgn(ids: number[]): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string>("games_export_pgn", { ids });
  } catch {
    return null;
  }
}

export async function gamesExportPgnFile(
  ids: number[],
): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string | null>("games_export_pgn_file", { ids });
  } catch {
    return null;
  }
}

export async function gamesSavePgnText(
  text: string,
): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string | null>("games_save_pgn_text", { text });
  } catch {
    return null;
  }
}

export type PositionSearchHitDto = {
  gameId: number;
  matchedPly: number;
  matchedNodeId: string;
  isMirrored: boolean;
  nextUci?: string | null;
  nextMoveNotation?: string | null;
  comment?: string | null;
  source: string;
  pinned: boolean;
  red: string;
  black: string;
  event: string;
  date: string;
  result: string;
  startFen: string;
  plyCount: number;
  headers?: Record<string, string>;
  updatedAt: number;
};

export async function gamesSearchPosition(
  fen: string,
  opts?: { source?: string; limit?: number },
): Promise<PositionSearchHitDto[] | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<PositionSearchHitDto[]>("games_search_position", {
      fen,
      source: opts?.source ?? null,
      limit: opts?.limit ?? 500,
    });
  } catch {
    return null;
  }
}

export type BookmarkEntityType = "game" | "position" | "opening" | "puzzle";

export type BookmarkRecord = {
  uuid: string;
  entityType: BookmarkEntityType;
  targetRef: string;
  fen: string;
  title: string;
  folder: string;
  tags: string[];
  note: string;
  createdAt: number;
  updatedAt: number;
  revision: number;
  deviceId: string;
};

export type BookmarkUpsertPayload = {
  uuid?: string | null;
  entityType: BookmarkEntityType;
  targetRef: string;
  fen?: string;
  title?: string;
  folder?: string;
  tags?: string[];
  note?: string;
};

export type SyncApplySummary = {
  insertedGames: number;
  updatedGames: number;
  deletedGames: number;
  conflictsPreserved: number;
  upsertedBookmarks: number;
  deletedBookmarks: number;
};

const WEB_BOOKMARKS_KEY = "xiangqix.bookmarks.v1";

function loadWebBookmarks(): BookmarkRecord[] {
  try {
    const raw = localStorage.getItem(WEB_BOOKMARKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as BookmarkRecord[]) : [];
  } catch {
    return [];
  }
}

function saveWebBookmarks(items: BookmarkRecord[]): void {
  try {
    localStorage.setItem(WEB_BOOKMARKS_KEY, JSON.stringify(items));
  } catch {
    /* ignore */
  }
}

export async function bookmarksList(
  entityType?: BookmarkEntityType | null,
): Promise<BookmarkRecord[]> {
  if (!inTauri()) {
    const all = loadWebBookmarks();
    return entityType ? all.filter((b) => b.entityType === entityType) : all;
  }
  try {
    return await invoke<BookmarkRecord[]>("bookmarks_list", {
      entityType: entityType ?? null,
    });
  } catch {
    return [];
  }
}

export async function bookmarksUpsert(
  bookmark: BookmarkUpsertPayload,
): Promise<BookmarkRecord | null> {
  if (!inTauri()) {
    const now = Math.floor(Date.now() / 1000);
    const items = loadWebBookmarks();
    const uuid =
      bookmark.uuid ||
      `bm-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const prev = items.find((b) => b.uuid === uuid);
    const next: BookmarkRecord = {
      uuid,
      entityType: bookmark.entityType,
      targetRef: bookmark.targetRef,
      fen: bookmark.fen ?? "",
      title: bookmark.title ?? "",
      folder: bookmark.folder ?? "",
      tags: bookmark.tags ?? [],
      note: bookmark.note ?? "",
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
      revision: (prev?.revision ?? 0) + 1,
      deviceId: "web-preview",
    };
    const merged = [next, ...items.filter((b) => b.uuid !== uuid)];
    saveWebBookmarks(merged);
    return next;
  }
  try {
    return await invoke<BookmarkRecord>("bookmarks_upsert", { bookmark });
  } catch (e) {
    console.warn("bookmarks_upsert", e);
    return null;
  }
}

export async function bookmarksDelete(uuid: string): Promise<boolean> {
  if (!inTauri()) {
    saveWebBookmarks(loadWebBookmarks().filter((b) => b.uuid !== uuid));
    return true;
  }
  try {
    await invoke("bookmarks_delete", { uuid });
    return true;
  } catch {
    return false;
  }
}

export async function syncExportChangesetFile(
  sinceRevision = 0,
): Promise<string | null> {
  if (!inTauri()) return null;
  return await invoke<string | null>("sync_export_changeset_file", {
    sinceRevision,
  });
}

export async function syncImportChangesetFile(): Promise<SyncApplySummary | null> {
  if (!inTauri()) return null;
  return await invoke<SyncApplySummary | null>("sync_import_changeset_file");
}

export async function cloudQuery(fen: string): Promise<{
  status: string;
  moves: Array<{ uci: string; raw?: string; score?: number | null; winrate?: string | null }>;
  raw: string;
} | null> {
  if (!inTauri()) return null;
  try {
    return await invoke("cloud_query", { fen });
  } catch {
    return null;
  }
}

export async function setSecondaryEngineProgram(path: string): Promise<string> {
  requireTauri("配置第二引擎");
  return invoke<string>("engine_set_secondary_program", { path });
}

export async function setSecondaryEngineOption(
  name: string,
  value: string,
): Promise<void> {
  requireTauri("配置第二引擎选项");
  await invoke("engine_secondary_set_option", { args: { name, value } });
}

export async function startSecondaryEngine(): Promise<string> {
  requireTauri("启动第二引擎");
  return invoke<string>("engine_secondary_start");
}

export async function analyzeSecondaryFenStream(opts: {
  fen: string;
  multipv?: number;
  ponder?: boolean;
  thinktype?: number;
  thinkdepth?: number;
  movetimeMs?: number;
}): Promise<number> {
  requireTauri("启动第二引擎分析");
  return invoke<number>("engine_secondary_analyze_stream", {
    opts: {
      fen: opts.fen,
      multipv: opts.multipv ?? 1,
      ponder: opts.ponder ?? false,
      thinktype: opts.thinktype ?? 2,
      thinkdepth: opts.thinkdepth ?? 24,
      movetime_ms: opts.movetimeMs ?? 3000,
    },
  });
}

export async function onSecondaryEngineInfo(
  cb: (payload: {
    slot?: string;
    gen?: number;
    fen?: string;
    lines: AnalysisLine[];
    hashfull?: number | null;
  }) => void,
): Promise<UnlistenFn> {
  requireTauri("监听第二引擎");
  return listen<{
    slot?: string;
    gen?: number;
    fen?: string;
    lines: Array<{
      multipv: number;
      depth: number;
      seldepth?: number;
      score_cp: number;
      nodes: number;
      nps?: number | null;
      time_ms?: number | null;
      hashfull: number | null;
      pv: string;
      bestmove: string;
    }>;
    hashfull: number | null;
  }>("engine://secondary-info", (ev) => {
    cb({
      slot: ev.payload.slot,
      gen: ev.payload.gen,
      fen: ev.payload.fen,
      hashfull: ev.payload.hashfull,
      lines: ev.payload.lines.map((l) => ({
        multipv: l.multipv,
        depth: l.depth,
        selDepth: l.seldepth ?? l.depth,
        scoreCp: l.score_cp,
        nodes: l.nodes,
        nps: l.nps ?? null,
        timeMs: l.time_ms ?? null,
        hashfull: l.hashfull ?? undefined,
        pv: l.pv,
        bestmove: l.bestmove,
      })),
    });
  });
}

export async function stopSecondaryEngine(): Promise<void> {
  if (!inTauri()) return;
  await invoke("engine_secondary_stop");
}

export type ConnectEventDto = {
  kind: string;
  fen?: string | null;
  uci?: string | null;
  message?: string | null;
};

export type ConnectPlatformDto = {
  id: string;
  displayName: string;
  defaultSchemeDir: string;
  defaultCell?: number | null;
  assumeAnimation?: boolean;
  experimental?: boolean;
};

export type ConnectWindowDto = {
  hwnd: number;
  title: string;
  className: string;
  pid: number;
  exeName?: string;
};

export type ConnectAutoDetectDto = {
  hwnd?: number | null;
  windows: ConnectWindowDto[];
  message: string;
};

export type ConnectPickResultDto = {
  status: string;
  hwnd?: number | null;
  title?: string | null;
  originX?: number | null;
  originY?: number | null;
  message?: string | null;
};

export type ConnectSchemeDto = {
  name: string;
  platform: string;
  path: string;
  healthLevel?: string | null;
  healthMessage?: string | null;
  lockClientSize?: boolean;
  moveGesture?: string;
};

export type ConnectDetectTargetDto = {
  platformId: string;
  platformName: string;
  hwnd: number;
  title: string;
  exeName: string;
  experimental: boolean;
};

export type ConnectSchemeHealthDto = {
  level: string;
  message: string;
  pieceCount: number;
  templateCount: number;
  reasons: string[];
  openingKind?: string | null;
  openingMessage?: string | null;
  sideToMove?: string | null;
};

export type ConnectPreviewDto = {
  width: number;
  height: number;
  originX?: number | null;
  originY?: number | null;
  cellW?: number | null;
  cellH?: number | null;
  previewDataUrl?: string | null;
  meanLuma: number;
};

export type ConnectAutoSetupDto = {
  scheme: ConnectSchemeDto;
  originX: number;
  originY: number;
  cellW: number;
  cellH: number;
  matchScore: number;
  healthLevel: string;
  healthMessage: string;
  openingKind: string;
  openingMessage: string;
  sideToMove: string;
};

export type ConnectCapabilityDto = {
  os: string;
  sessionType?: string | null;
  tier: "full" | "vision_only" | string;
  canPickWindow: boolean;
  canCaptureLiveHwnd: boolean;
  canAutoMove: boolean;
  canClassifyScreenshot: boolean;
  summary: string;
  guidance: string;
};

export async function connectGetCapabilities(): Promise<ConnectCapabilityDto | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<ConnectCapabilityDto>("connect_get_capabilities");
  } catch {
    return null;
  }
}

export async function connectListPlatforms(): Promise<ConnectPlatformDto[]> {
  if (!inTauri()) {
    return [
      {
        id: "tiantian_pc",
        displayName: "天天象棋 (PC)",
        defaultSchemeDir: "tiantian_pc",
        defaultCell: 32,
      },
      {
        id: "jj_pc",
        displayName: "JJ象棋 (PC)",
        defaultSchemeDir: "jj_pc",
        defaultCell: 32,
      },
      {
        id: "custom",
        displayName: "自定义",
        defaultSchemeDir: "custom",
        defaultCell: 32,
      },
    ];
  }
  try {
    return await invoke<ConnectPlatformDto[]>("connect_list_platforms");
  } catch {
    return [];
  }
}

export async function connectListWindows(
  platform?: string,
): Promise<ConnectWindowDto[]> {
  if (!inTauri()) return [];
  try {
    return await invoke<ConnectWindowDto[]>("connect_list_windows", {
      platform: platform ?? null,
    });
  } catch {
    return [];
  }
}

export async function connectListSchemes(): Promise<ConnectSchemeDto[]> {
  if (!inTauri()) return [];
  try {
    return await invoke<ConnectSchemeDto[]>("connect_list_schemes");
  } catch {
    return [];
  }
}

export async function connectAttachWindow(hwnd: number): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string>("connect_attach_window", { args: { hwnd } });
  } catch (e) {
    return String(e);
  }
}

export async function connectAutoDetect(
  platform: string,
): Promise<ConnectAutoDetectDto | null> {
  if (!inTauri()) {
    return {
      hwnd: null,
      windows: [],
      message: "预览模式无法自动检测客户端",
    };
  }
  try {
    return await invoke<ConnectAutoDetectDto>("connect_auto_detect", {
      platform,
    });
  } catch (e) {
    return { hwnd: null, windows: [], message: String(e) };
  }
}

export async function connectArmPickWindow(): Promise<string | null> {
  if (!inTauri()) return "点选仅在桌面壳 Windows 可用";
  try {
    return await invoke<string>("connect_arm_pick_window");
  } catch (e) {
    return String(e);
  }
}

export async function connectArmPickOrigin(
  cell?: number,
): Promise<string | null> {
  if (!inTauri()) return "点选标定仅在桌面壳 Windows 可用";
  try {
    return await invoke<string>("connect_arm_pick_origin", { cell: cell ?? null });
  } catch (e) {
    return String(e);
  }
}

export async function connectArmPickDualOrigin(): Promise<string | null> {
  if (!inTauri()) return "双角标定仅在桌面壳 Windows 可用";
  try {
    return await invoke<string>("connect_arm_pick_dual_origin");
  } catch (e) {
    return String(e);
  }
}

export async function connectDetectTargets(): Promise<ConnectDetectTargetDto[]> {
  if (!inTauri()) return [];
  try {
    return await invoke<ConnectDetectTargetDto[]>("connect_detect_targets");
  } catch {
    return [];
  }
}

export async function connectListUserSchemes(): Promise<ConnectSchemeDto[]> {
  if (!inTauri()) return [];
  try {
    return await invoke<ConnectSchemeDto[]>("connect_list_user_schemes");
  } catch {
    return [];
  }
}

export async function connectSaveUserScheme(opts: {
  name: string;
  platform: string;
  lockClientSize?: boolean;
  moveGesture?: "click" | "drag";
  sample?: boolean;
}): Promise<ConnectSchemeDto | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<ConnectSchemeDto>("connect_save_user_scheme", {
      args: {
        name: opts.name,
        platform: opts.platform,
        lockClientSize: opts.lockClientSize ?? true,
        moveGesture: opts.moveGesture ?? "click",
        sample: opts.sample ?? true,
      },
    });
  } catch (e) {
    console.error(e);
    return null;
  }
}

export async function connectDeleteUserScheme(path: string): Promise<boolean> {
  if (!inTauri()) return false;
  try {
    await invoke("connect_delete_user_scheme", { path });
    return true;
  } catch {
    return false;
  }
}

export async function connectSchemeHealth(
  path?: string,
): Promise<ConnectSchemeHealthDto | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<ConnectSchemeHealthDto>("connect_scheme_health", {
      path: path ?? null,
    });
  } catch {
    return null;
  }
}

export async function connectExportSchemeZip(
  path: string,
): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string>("connect_export_scheme_zip", { path });
  } catch {
    return null;
  }
}

export async function connectImportSchemeZip(): Promise<ConnectSchemeDto | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<ConnectSchemeDto>("connect_import_scheme_zip");
  } catch {
    return null;
  }
}

export async function connectPreviewFrame(): Promise<ConnectPreviewDto | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<ConnectPreviewDto>("connect_preview_frame");
  } catch {
    return null;
  }
}

/** Raw PNG bytes via Tauri Response (zero base64 serialization). */
export async function connectPreviewFrameBytes(
  maxSide = 240,
): Promise<Uint8Array | null> {
  if (!inTauri()) return null;
  try {
    const raw = await invoke<ArrayBuffer>("connect_preview_frame_bytes", {
      maxSide,
    });
    return new Uint8Array(raw);
  } catch {
    return null;
  }
}

export async function connectSetMintime(ms: number): Promise<void> {
  if (!inTauri()) return;
  try {
    await invoke("connect_set_mintime", { ms });
  } catch {
    /* ignore */
  }
}

export async function connectSetWaitAnimate(ms: number): Promise<void> {
  if (!inTauri()) return;
  try {
    await invoke("connect_set_wait_animate", { ms });
  } catch {
    /* ignore */
  }
}

export async function connectSetStableFrames(n: number): Promise<void> {
  if (!inTauri()) return;
  try {
    await invoke("connect_set_stable_frames", { n });
  } catch {
    /* ignore */
  }
}

export async function connectSetLockSize(lock: boolean): Promise<void> {
  if (!inTauri()) return;
  try {
    await invoke("connect_set_lock_size", { lock });
  } catch {
    /* ignore */
  }
}

export async function connectSetMoveGesture(
  gesture: "click" | "drag",
): Promise<void> {
  if (!inTauri()) return;
  try {
    await invoke("connect_set_move_gesture", { gesture });
  } catch {
    /* ignore */
  }
}

export async function connectCancelPick(): Promise<void> {
  if (!inTauri()) return;
  try {
    await invoke("connect_cancel_pick");
  } catch {
    /* ignore */
  }
}

export async function connectPollPick(): Promise<ConnectPickResultDto | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<ConnectPickResultDto>("connect_poll_pick");
  } catch {
    return null;
  }
}

export async function connectSelectScheme(opts: {
  name: string;
  platform: string;
  templatesDir?: string;
}): Promise<boolean> {
  if (!inTauri()) return false;
  try {
    await invoke("connect_select_scheme", {
      args: {
        name: opts.name,
        platform: opts.platform,
        templates_dir: opts.templatesDir ?? "",
      },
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

export async function connectAutoSetup(opts?: {
  name?: string;
  platform?: string;
  hintCell?: number;
  useCalibratedGeo?: boolean;
  lockClientSize?: boolean;
  moveGesture?: "click" | "drag";
}): Promise<ConnectAutoSetupDto> {
  if (!inTauri()) {
    throw new Error("预览模式无法自动截图校准");
  }
  return await invoke<ConnectAutoSetupDto>("connect_auto_setup", {
    args: {
      name: opts?.name ?? null,
      platform: opts?.platform ?? null,
      hintCell: opts?.hintCell ?? null,
      useCalibratedGeo: opts?.useCalibratedGeo ?? false,
      lockClientSize: opts?.lockClientSize ?? true,
      moveGesture: opts?.moveGesture ?? "click",
    },
  });
}

export async function connectStart(): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string>("connect_start");
  } catch {
    return null;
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

export async function connectSubscribeEvents(
  onBatch: (events: ConnectEventDto[]) => void,
): Promise<() => void> {
  if (!inTauri()) return () => undefined;
  let active = true;
  const onEvent = new Channel<ConnectEventDto[]>();
  onEvent.onmessage = (batch) => {
    if (active && Array.isArray(batch) && batch.length > 0) {
      onBatch(batch);
    }
  };
  await invoke<number>("connect_subscribe_events", { onEvent });
  return () => {
    active = false;
  };
}

export async function connectPlayMove(uci: string): Promise<boolean> {
  if (!inTauri()) return false;
  try {
    await invoke("connect_play_move", { args: { uci } });
    return true;
  } catch {
    return false;
  }
}

export async function connectSetClickInterval(ms: number): Promise<void> {
  if (!inTauri()) return;
  try {
    await invoke("connect_set_click_interval", { ms });
  } catch {
    /* ignore */
  }
}

export async function connectSetSide(side: "w" | "b"): Promise<void> {
  if (!inTauri()) return;
  try {
    await invoke("connect_set_side", { side });
  } catch {
    /* ignore */
  }
}

export type ClassifyImageDto = {
  fen: string;
  pieceCount: number;
  emptyCount: number;
  /** 0–100 when the host could derive it from template SAD; absent → no percent shown. */
  confidence?: number | null;
  originX: number;
  originY: number;
  cellW: number;
  cellH: number;
};

export async function connectPickBoardImage(): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string | null>("connect_pick_board_image");
  } catch {
    return null;
  }
}

export async function connectClassifyImage(opts: {
  path?: string;
  imageBase64?: string;
  platform?: string;
  side?: "w" | "b";
  originX?: number;
  originY?: number;
  cell?: number;
}): Promise<ClassifyImageDto> {
  if (!inTauri()) {
    throw new Error("浏览器预览无法识图，请使用桌面壳");
  }
  return await invoke<ClassifyImageDto>("connect_classify_image", {
    args: {
      path: opts.path ?? null,
      imageBase64: opts.imageBase64 ?? null,
      platform: opts.platform ?? null,
      side: opts.side ?? "w",
      originX: opts.originX ?? null,
      originY: opts.originY ?? null,
      cell: opts.cell ?? null,
    },
  });
}

export async function connectSampleTemplates(
  save = true,
): Promise<number | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<number>("connect_sample_templates", {
      args: { save },
    });
  } catch {
    return null;
  }
}

export async function connectCaptureMode(): Promise<string> {
  if (!inTauri()) return "mock";
  try {
    return await invoke<string>("connect_capture_mode");
  } catch {
    return "mock";
  }
}

export type ClassifyBoardImageDto = {
  fen: string;
  filledCells: number;
  originX: number;
  originY: number;
  cellW: number;
  cellH: number;
};

export type ClassifyBoardImageOpts = {
  path?: string;
  imageBase64?: string;
  schemeDir?: string;
  originX?: number;
  originY?: number;
  cellW?: number;
  cellH?: number;
  side?: "w" | "b";
  maxSad?: number;
};

function classifyArgs(opts: ClassifyBoardImageOpts = {}) {
  return {
    path: opts.path ?? null,
    imageBase64: opts.imageBase64 ?? null,
    schemeDir: opts.schemeDir ?? null,
    originX: opts.originX ?? null,
    originY: opts.originY ?? null,
    cellW: opts.cellW ?? null,
    cellH: opts.cellH ?? null,
    side: opts.side ?? null,
    maxSad: opts.maxSad ?? null,
  };
}

/** Classify a board PNG/JPEG (path or base64) via local SAD templates — no cloud. */
export async function connectClassifyBoardImage(
  opts: ClassifyBoardImageOpts = {},
): Promise<ClassifyBoardImageDto> {
  if (!inTauri()) {
    throw new Error("导入棋盘图需桌面端（Tauri）");
  }
  return invoke<ClassifyBoardImageDto>("connect_classify_board_image", {
    args: classifyArgs(opts),
  });
}

/** Native file dialog then classify. `null` if cancelled. */
export async function connectPickAndClassifyBoardImage(
  opts: ClassifyBoardImageOpts = {},
): Promise<ClassifyBoardImageDto | null> {
  if (!inTauri()) {
    throw new Error("导入棋盘图需桌面端（Tauri）");
  }
  return invoke<ClassifyBoardImageDto | null>(
    "connect_pick_and_classify_board_image",
    { args: classifyArgs(opts) },
  );
}

/** Encode raw image bytes as base64 for `connectClassifyBoardImage`. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
