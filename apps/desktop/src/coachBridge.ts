/**
 * Typed Tauri bridge for the BYOK AI Coach (with SSE streaming, cancellation,
 * connection testing, and cache keys) & opt-in local read-only MCP server.
 */

import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import { moveToUci } from './fenAdapter';
import type { MoveRecord, MultiPVLine } from './types/xiangqi';

function inTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export const COACH_REQUEST_CANCELLED = 'COACH_REQUEST_CANCELLED';

export type CoachStyle = 'concise' | 'teaching' | 'commentary';

export type CoachProviderId = 'deepseek' | 'qwen' | 'ollama' | 'openai' | 'custom';

export interface CoachProviderPreset {
  id: CoachProviderId;
  label: string;
  baseUrl: string;
  defaultModel: string;
  requiresKey: boolean;
  hint: string;
}

export const COACH_PROVIDER_PRESETS: readonly CoachProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    requiresKey: true,
    hint: '性价比高、中文棋理表达流畅',
  },
  {
    id: 'qwen',
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    requiresKey: true,
    hint: '阿里云百炼 OpenAI 兼容接口',
  },
  {
    id: 'ollama',
    label: 'Ollama（本地）',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
    requiresKey: false,
    hint: '完全离线免费，无需 API Key',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    requiresKey: true,
    hint: '官方 OpenAI 接口',
  },
  {
    id: 'custom',
    label: '自定义兼容接口',
    baseUrl: '',
    defaultModel: '',
    requiresKey: true,
    hint: '任意 OpenAI Chat Completions 兼容服务',
  },
];

export interface CoachConfigDto {
  provider: string;
  baseUrl: string;
  model: string;
  style: CoachStyle;
  hasApiKey: boolean;
  mcpEnabled: boolean;
  mcpPort: number;
  mcpRunning: boolean;
  mcpUrl: string;
}

export interface CoachConfigPatch {
  provider?: string;
  baseUrl?: string;
  model?: string;
  style?: CoachStyle;
  apiKey?: string;
  mcpPort?: number;
}

export interface CoachMcpStatusDto {
  enabled: boolean;
  running: boolean;
  port: number;
  url: string;
  readOnly: boolean;
  lastError?: string | null;
}

export interface CoachStreamChunkEvent {
  requestId: string;
  delta: string;
}

export interface TestConnectionRequest {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
}

export interface TestConnectionResponse {
  ok: boolean;
  latencyMs: number;
  model: string;
  message: string;
}

export interface EngineCandidateInput {
  multipv: number;
  depth: number;
  redCp?: number | null;
  mate?: number | null;
  pvUci: string[];
}

export interface MoveComparisonInput {
  ply: number;
  playedUci: string;
  bestUci?: string | null;
  quality?: string | null;
  lossCp?: number | null;
  preRedCp?: number | null;
  postRedCp?: number | null;
}

export interface PvLineEvidence {
  multipv: number;
  depth: number;
  scoreTextZh: string;
  redCp?: number | null;
  mate?: number | null;
  pvUci: string[];
  pvWxf: string[];
}

export interface ThreatEvidence {
  kind: string;
  fromUci: string;
  toUci: string;
  gainCp: number;
  summaryZh: string;
}

export interface PositionEvidence {
  fen: string;
  sideToMove: string;
  sideToMoveZh: string;
  inCheck: boolean;
  legalMoveCount: number;
  isCheckmateOrStalemate: boolean;
  insufficientMaterial: boolean;
  phaseZh: string;
  openingNameZh?: string | null;
  material: {
    redDiffCp: number;
    summaryZh: string;
  };
  threats: ThreatEvidence[];
  recentMovesWxf: string[];
  candidates: PvLineEvidence[];
}

export interface ExplainPositionRequest {
  requestId?: string;
  fen: string;
  startFen?: string | null;
  movesUci: string[];
  openingNameZh?: string | null;
  candidates: EngineCandidateInput[];
  moveComparison?: MoveComparisonInput | null;
  userQuestion?: string | null;
  style?: CoachStyle;
}

export interface ExplainPositionResponse {
  commentary: string;
  model: string;
  evidence: PositionEvidence;
  elapsedMs: number;
}

export interface ExplainGameReviewRequest {
  requestId?: string;
  redPlayer?: string | null;
  blackPlayer?: string | null;
  event?: string | null;
  result?: string | null;
  openingNameZh?: string | null;
  startFen?: string | null;
  movesUci: string[];
  reviewJson?: string | null;
  userQuestion?: string | null;
  style?: CoachStyle;
  maxTurningPoints?: number;
}

export interface ExplainGameReviewResponse {
  commentary: string;
  model: string;
  evidence: {
    totalPlies: number;
    redMistakeCount: number;
    blackMistakeCount: number;
    turningPoints: Array<{
      ply: number;
      sideZh: string;
      quality: string;
      lossCp: number;
      playedWxf: string;
      bestWxf?: string | null;
    }>;
  };
  elapsedMs: number;
}

export interface LiveGameContextPayload {
  fen: string;
  startFen?: string | null;
  movesUci: string[];
  currentPly: number;
  openingNameZh?: string | null;
  redPlayer?: string | null;
  blackPlayer?: string | null;
  result?: string | null;
  candidates: EngineCandidateInput[];
  moveComparison?: MoveComparisonInput | null;
  reviewJson?: string | null;
  updatedAtMs?: number;
}

const DEFAULT_FALLBACK_CONFIG: CoachConfigDto = {
  provider: 'deepseek',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  style: 'teaching',
  hasApiKey: false,
  mcpEnabled: false,
  mcpPort: 19235,
  mcpRunning: false,
  mcpUrl: 'http://127.0.0.1:19235/mcp',
};


export function getCoachProviderPreset(providerId: string): CoachProviderPreset | undefined {
  return COACH_PROVIDER_PRESETS.find((p) => p.id === providerId);
}

/** Whether the coach config has enough info to make an LLM request without hitting an auth error. */
export function isCoachConfigured(cfg: CoachConfigDto | null): boolean {
  if (!cfg) return false;
  if (!cfg.baseUrl.trim() || !cfg.model.trim()) return false;
  if (cfg.hasApiKey) return true;
  const preset = getCoachProviderPreset(cfg.provider);
  if (preset && !preset.requiresKey) return true;
  const url = cfg.baseUrl.trim().toLowerCase();
  return url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost');
}

type CoachConfigListener = (cfg: CoachConfigDto) => void;
const coachConfigListeners = new Set<CoachConfigListener>();

/** Subscribe to in-app AI Coach / MCP configuration changes (e.g., saved from Settings modal). */
export function subscribeCoachConfigChanged(listener: CoachConfigListener): () => void {
  coachConfigListeners.add(listener);
  return () => {
    coachConfigListeners.delete(listener);
  };
}

export function emitCoachConfigChanged(cfg: CoachConfigDto): void {
  for (const listener of coachConfigListeners) {
    try {
      listener(cfg);
    } catch {
      // Ignore subscriber errors
    }
  }
}

/** Convert UI `MultiPVLine[]` into rule-verifiable `EngineCandidateInput[]` (red-advantage cp). */
export function multiPvToCoachCandidates(lines: MultiPVLine[], maxLines = 3): EngineCandidateInput[] {
  return lines.slice(0, maxLines).map((line) => {
    const pvUci =
      line.pvSteps && line.pvSteps.length > 0
        ? line.pvSteps.slice(0, 8).map((s) => moveToUci(s.from, s.to))
        : line.firstMove
        ? [moveToUci(line.firstMove.from, line.firstMove.to)]
        : [];
    return {
      multipv: line.multipv,
      depth: line.depth,
      redCp: Number.isFinite(line.scoreCp) ? Math.round(line.scoreCp * 100) : null,
      mate: typeof line.mate === 'number' ? line.mate : null,
      pvUci,
    };
  });
}

/** Extract a `MoveComparisonInput` from the currently focused reviewed move, when available. */
export function moveRecordToComparison(
  moves: MoveRecord[],
  currentPly: number,
  reviewAnnotations?: ReadonlyArray<{ ply: number; lossCp: number }>
): MoveComparisonInput | null {
  if (currentPly < 1 || currentPly > moves.length) return null;
  const cur = moves[currentPly - 1];
  if (!cur) return null;
  const prev = currentPly >= 2 ? moves[currentPly - 2] : null;
  const bestUci = cur.bestFrom && cur.bestTo ? moveToUci(cur.bestFrom, cur.bestTo) : null;
  if (!bestUci && !cur.quality) return null;
  const preRedCp =
    prev && typeof prev.evalScore === 'number' ? Math.round(prev.evalScore * 100) : null;
  const postRedCp = typeof cur.evalScore === 'number' ? Math.round(cur.evalScore * 100) : null;
  const matchedAnn = reviewAnnotations?.find((a) => a.ply === cur.ply);
  const lossCp =
    matchedAnn && Number.isFinite(matchedAnn.lossCp)
      ? Math.max(0, Math.round(matchedAnn.lossCp))
      : preRedCp != null && postRedCp != null
      ? Math.max(0, cur.piece.camp === 'red' ? preRedCp - postRedCp : postRedCp - preRedCp)
      : null;
  return {
    ply: cur.ply,
    playedUci: moveToUci(cur.from, cur.to),
    bestUci,
    quality: cur.quality ?? null,
    lossCp,
    preRedCp,
    postRedCp,
  };
}

/** Build a deterministic session cache key for a position explanation. */
export function buildPositionCacheKey(
  fen: string,
  style: CoachStyle,
  question: string,
  candidates: readonly EngineCandidateInput[],
  moveComparison: MoveComparisonInput | null
): string {
  const topPv = candidates
    .slice(0, 2)
    .map((c) => `${c.pvUci[0] ?? ''}:${c.mate ?? c.redCp ?? ''}`)
    .join(',');
  const cmpSig = moveComparison
    ? `${moveComparison.ply}:${moveComparison.playedUci}:${moveComparison.bestUci ?? ''}`
    : '';
  return `${fen.trim()}|${style}|${question.trim()}|${topPv}|${cmpSig}`;
}

export function buildMcpClientSnippet(mcpUrl: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        xiangqix: {
          command: 'xq_mcp',
          args: ['--url', mcpUrl],
        },
      },
    },
    null,
    2
  );
}

export function onCoachStreamChunk(
  cb: (chunk: CoachStreamChunkEvent) => void
): Promise<UnlistenFn> {
  if (!inTauri()) {
    return Promise.resolve(() => {});
  }
  return listen<CoachStreamChunkEvent>('coach://stream-chunk', (ev) => {
    if (ev.payload && typeof ev.payload.delta === 'string') {
      cb(ev.payload);
    }
  });
}

export async function coachGetConfig(): Promise<CoachConfigDto> {
  if (!inTauri()) return DEFAULT_FALLBACK_CONFIG;
  return invoke<CoachConfigDto>('coach_get_config');
}

export async function coachSetConfig(patch: CoachConfigPatch): Promise<CoachConfigDto> {
  const updated = !inTauri()
    ? {
        ...DEFAULT_FALLBACK_CONFIG,
        provider: patch.provider ?? DEFAULT_FALLBACK_CONFIG.provider,
        baseUrl: patch.baseUrl ?? DEFAULT_FALLBACK_CONFIG.baseUrl,
        model: patch.model ?? DEFAULT_FALLBACK_CONFIG.model,
        style: patch.style ?? DEFAULT_FALLBACK_CONFIG.style,
        hasApiKey: Boolean(patch.apiKey),
        mcpPort: patch.mcpPort ?? DEFAULT_FALLBACK_CONFIG.mcpPort,
      }
    : await invoke<CoachConfigDto>('coach_set_config', { patch });
  emitCoachConfigChanged(updated);
  return updated;
}

export async function coachClearApiKey(): Promise<CoachConfigDto> {
  const updated = !inTauri()
    ? DEFAULT_FALLBACK_CONFIG
    : await invoke<CoachConfigDto>('coach_clear_api_key');
  emitCoachConfigChanged(updated);
  return updated;
}

export async function coachCancelRequest(requestId?: string): Promise<boolean> {
  if (!inTauri()) return false;
  try {
    return await invoke<boolean>('coach_cancel_request', { requestId: requestId ?? null });
  } catch {
    return false;
  }
}

export async function coachTestConnection(
  req: TestConnectionRequest
): Promise<TestConnectionResponse> {
  if (!inTauri()) {
    throw new Error('连接测试需要在象棋X桌面端中运行');
  }
  return invoke<TestConnectionResponse>('coach_test_connection', { req });
}

export async function coachUpdateLiveContext(context: LiveGameContextPayload): Promise<void> {
  if (!inTauri()) return;
  try {
    await invoke<void>('coach_update_live_context', { context });
  } catch {
    // Best-effort live sync for optional MCP readers; never disrupt gameplay/review UI.
  }
}

export async function coachExplainPosition(
  req: ExplainPositionRequest
): Promise<ExplainPositionResponse> {
  if (!inTauri()) {
    throw new Error('AI 讲棋需要在象棋X桌面端中运行');
  }
  return invoke<ExplainPositionResponse>('coach_explain_position', { req });
}

export async function coachExplainGameReview(
  req: ExplainGameReviewRequest
): Promise<ExplainGameReviewResponse> {
  if (!inTauri()) {
    throw new Error('AI 整盘复盘需要在象棋X桌面端中运行');
  }
  return invoke<ExplainGameReviewResponse>('coach_explain_game_review', { req });
}

export async function coachMcpStatus(): Promise<CoachMcpStatusDto> {
  if (!inTauri()) {
    return {
      enabled: false,
      running: false,
      port: 19235,
      url: 'http://127.0.0.1:19235/mcp',
      readOnly: true,
      lastError: null,
    };
  }
  return invoke<CoachMcpStatusDto>('coach_mcp_status');
}

export async function coachMcpSetEnabled(
  enabled: boolean,
  port?: number
): Promise<CoachMcpStatusDto> {
  if (!inTauri()) {
    throw new Error('本地只读 MCP 服务需要在象棋X桌面端中开启');
  }
  const status = await invoke<CoachMcpStatusDto>('coach_mcp_set_enabled', { enabled, port });
  coachGetConfig()
    .then((cfg) => emitCoachConfigChanged(cfg))
    .catch(() => {});
  return status;
}
