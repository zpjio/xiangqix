import { Channel, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { ENGINES_GUIDE_URL } from "./productLinks";
import { wasmEngineExplain, wasmEngineIdentifyOpening } from "./wasm/xqCoreWasm";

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
  bound?: "lowerbound" | "upperbound";
};

export type AnalysisResult = {
  lines: AnalysisLine[];
  bestmove: string;
  ponder?: string | null;
};

export type TacticalMotifDto = {
  code: string;
  labelZh: string;
  side: "red" | "black";
  severity: number;
  squares: string[];
  detailZh: string;
};

export type PositionReportDto = {
  fen: string;
  sideToMove: "red" | "black";
  evalMode: "nnue" | "hce";
  scoreCp: number;
  redCp: number;
  wdl: [number, number, number];
  phase: "opening" | "middlegame" | "endgame";
  materialDiffCp: number;
  endgameScale12: number;
  endgameLabel: string | null;
  openingNameZh: string | null;
  motifs: TacticalMotifDto[];
  summaryZh: string;
};

export type MoveReviewDto = {
  playedUci: string;
  playedZh: string;
  bestUci: string;
  bestZh: string;
  beforeScoreCp: number;
  afterPlayedScoreCp: number;
  lossCp: number;
  winProbDropBp: number;
  grade: "brilliant" | "great" | "good" | "inaccuracy" | "mistake" | "blunder";
  gradeZh: string;
  pvBestZh: string[];
  pvRefutationZh: string[];
  newBlunderMotifs: TacticalMotifDto[];
  missedMotifs: TacticalMotifDto[];
  explanationZh: string;
};

export type IdentifyOpeningResultDto = {
  openingNameZh: string | null;
  matchedPly: number | null;
};

export type XqpackLoadResultDto = {
  assetKind: string;
  version: number;
  keyId: number;
  plainLen: number;
};

export async function explainPosition(fen: string): Promise<PositionReportDto | null> {
  if (!inTauri()) {
    const res = wasmEngineExplain<PositionReportDto>(fen);
    return res?.ok ? res.report : null;
  }
  return invoke<PositionReportDto>("engine_explain_position", { fen });
}

export async function identifyOpening(opts: {
  fen?: string;
  startFen?: string;
  movesUci?: string[];
}): Promise<IdentifyOpeningResultDto | null> {
  const movesUci = opts.movesUci ?? [];
  if (!inTauri()) {
    const res = wasmEngineIdentifyOpening({
      fen: opts.fen,
      startFen: opts.startFen,
      movesUci,
    });
    return res?.ok
      ? {
          openingNameZh: res.openingNameZh ?? null,
          matchedPly: res.matchedPly ?? null,
        }
      : null;
  }
  return invoke<IdentifyOpeningResultDto>("engine_identify_opening", {
    startFen: opts.startFen ?? opts.fen ?? null,
    movesUci,
  });
}

export type BookProbeMoveDto = {
  uci: string;
  weight: number;
  winPermille: number | null;
  frequencyPct: number;
};

export async function engineProbeBook(fen: string): Promise<BookProbeMoveDto[]> {
  if (!inTauri()) return [];
  try {
    return await invoke<BookProbeMoveDto[]>("engine_probe_book", { fen });
  } catch {
    return [];
  }
}

export async function loadXqpackAsset(opts: {
  path: string;
  keyHex?: string;
}): Promise<XqpackLoadResultDto | null> {
  if (!inTauri()) return null;
  return invoke<XqpackLoadResultDto>("engine_load_xqpack", {
    path: opts.path,
    keyHex: opts.keyHex ?? null,
  });
}

export async function reviewMove(opts: {
  fen: string;
  playedUci: string;
  depth?: number;
  movetimeMs?: number;
}): Promise<MoveReviewDto | null> {
  if (!inTauri()) return null;
  return invoke<MoveReviewDto>("engine_review_move", {
    fen: opts.fen,
    playedUci: opts.playedUci,
    depth: opts.depth ?? 8,
    movetimeMs: opts.movetimeMs ?? null,
  });
}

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

export { BUILTIN_ENGINE_PATH } from "./prefs";

export type EngineConfigDto = {
  path?: string | null;
  workingDir?: string | null;
  evalFile?: string | null;
  resolved?: string | null;
  available: boolean;
  isBuiltin?: boolean;
  /** UCI/UCCI `id name` captured after the host handshake; null before first analysis. */
  engineName?: string | null;
  protocol?: string;
  detectedProtocol?: string | null;
  builtinBookName?: string | null;
  builtinBookEntries?: number;
  builtinTbReady?: boolean;
  builtinTbShards?: number;
};

/** 内置引擎的规范别名（外部引擎优先显示其 UCI/UCCI `id name` 或可执行文件名）。 */
const ENGINE_NAME_ALIASES: Array<[RegExp, string]> = [
  [/xiangqix[- ]?engine/i, '象棋X 引擎'],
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

export async function useBuiltinEngine(): Promise<EngineConfigDto> {
  return invoke<EngineConfigDto>("engine_use_builtin");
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
  linkObserveActive?: boolean;
  releaseIdleWorkers?: boolean;
}): Promise<ResourceBudgetResultDto | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<ResourceBudgetResultDto>("engine_set_resource_budget", {
      args: {
        threads: opts.threads ?? null,
        hashMb: opts.hashMb ?? null,
        splitOnDual: opts.splitOnDual,
        dualActive: opts.dualActive,
        linkObserveActive: opts.linkObserveActive ?? false,
        releaseIdleWorkers: opts.releaseIdleWorkers ?? false,
      },
    });
  } catch {
    return null;
  }
}

export async function pickEngineBinary(): Promise<string | null> {
  if (!inTauri()) return null;
  return invoke<string | null>("engine_pick_binary");
}

export async function pickEvalFile(): Promise<string | null> {
  if (!inTauri()) return null;
  return invoke<string | null>("engine_pick_eval_file");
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

export type EngineImportSlot = "primary" | "secondary";

export async function importEngineArchive(
  slot: EngineImportSlot = "primary",
): Promise<EngineConfigDto | null> {
  return invoke<EngineConfigDto | null>("engine_import_archive", { slot });
}

export async function openExternalEnginesGuidePage(): Promise<void> {
  if (!inTauri()) {
    window.open(ENGINES_GUIDE_URL, "_blank", "noopener,noreferrer");
    return;
  }
  await invoke("engine_open_guide_page");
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
  /** UCI Skill Level 0..=20; omit to restore full strength (20). */
  skillLevel?: number;
  /** UCI `UCI_LimitStrength` — calibrated human sparring mode. */
  limitStrength?: boolean;
  /** UCI `UCI_Elo` (800..=2800) when `limitStrength` is enabled. */
  uciElo?: number;
  /** UCI OwnBook; omit/false keeps pure search (analysis default). */
  ownBook?: boolean;
  /** UCI BookVariety 0..=100 when ownBook is enabled. */
  bookVariety?: number;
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
      bound?: string | null;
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
      skill_level: opts.skillLevel,
      limit_strength: opts.limitStrength,
      uci_elo: opts.uciElo,
      own_book: opts.ownBook,
      book_variety: opts.bookVariety,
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
      ...(l.bound === "lowerbound" || l.bound === "upperbound" ? { bound: l.bound } : {}),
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
  bound?: string | null;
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
          ...(l.bound === "lowerbound" || l.bound === "upperbound" ? { bound: l.bound } : {}),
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
  let sawDone = false;
  ch.onmessage = (ev) => {
    if (ev.event === "progress") onProgress(ev);
    if (ev.event === "done") sawDone = true;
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
    return !errored && sawDone;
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
      bound?: string | null;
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
        ...(l.bound === "lowerbound" || l.bound === "upperbound" ? { bound: l.bound } : {}),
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
  return invoke<GameSummaryRecord[]>("games_list_summaries", {
    filter: filter ?? null,
  });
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

export type FolderRecord = {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  revision: number;
  deviceId: string;
};

export type MistakeCardRecord = {
  id: string;
  payloadJson: string;
  createdAt: number;
  updatedAt: number;
  revision: number;
  deviceId: string;
};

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

export async function libraryListFolders(): Promise<FolderRecord[]> {
  if (!inTauri()) return [];
  try {
    return await invoke<FolderRecord[]>("library_list_folders");
  } catch {
    return [];
  }
}

export async function libraryListMistakeCards(): Promise<MistakeCardRecord[]> {
  if (!inTauri()) return [];
  try {
    return await invoke<MistakeCardRecord[]>("library_list_mistake_cards");
  } catch {
    return [];
  }
}

export async function libraryUpsertFolder(
  id: string,
  name: string,
): Promise<FolderRecord | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<FolderRecord>("library_upsert_folder", {
      folder: { id, name },
    });
  } catch (e) {
    console.warn("library_upsert_folder", e);
    return null;
  }
}

export async function libraryDeleteFolder(id: string): Promise<boolean> {
  if (!inTauri()) return false;
  try {
    await invoke("library_delete_folder", { id });
    return true;
  } catch {
    return false;
  }
}

export async function libraryReplaceFolders(
  folders: { id: string; name: string }[],
): Promise<boolean> {
  if (!inTauri()) return false;
  try {
    await invoke("library_replace_folders", { folders });
    return true;
  } catch (e) {
    console.warn("library_replace_folders", e);
    return false;
  }
}

export async function libraryReplaceMistakeCards(
  cards: { id: string; payloadJson: string }[],
): Promise<boolean> {
  if (!inTauri()) return false;
  try {
    await invoke("library_replace_mistake_cards", { cards });
    return true;
  } catch (e) {
    console.warn("library_replace_mistake_cards", e);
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
  return invoke<GameRecord>("games_upsert", { game });
}

export async function gamesUpsertBatch(
  games: GameUpsertPayload[],
): Promise<GameRecord[] | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<GameRecord[]>("games_upsert_batch", { games });
  } catch (e) {
    console.warn("games_upsert_batch", e);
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

export async function gamesSaveTextFile(
  filename: string,
  content: string,
  filterName?: string,
  extensions?: string[],
): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string | null>("games_save_text_file", {
      filename,
      content,
      filterName: filterName ?? null,
      extensions: extensions ?? null,
    });
  } catch {
    return null;
  }
}

export async function gamesSaveBinaryFile(
  filename: string,
  base64Data: string,
  filterName?: string,
  extensions?: string[],
): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<string | null>("games_save_binary_file", {
      filename,
      base64Data,
      filterName: filterName ?? null,
      extensions: extensions ?? null,
    });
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
  upsertedFolders?: number;
  deletedFolders?: number;
  upsertedMistakeCards?: number;
  deletedMistakeCards?: number;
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
