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

export type CoachProviderId = 'cloud' | 'deepseek' | 'qwen' | 'ollama' | 'openai' | 'custom';

export interface CoachProviderPreset {
  id: CoachProviderId;
  label: string;
  badge?: string;
  baseUrl: string;
  defaultModel: string;
  requiresKey: boolean;
  hint: string;
}

export const COACH_PROVIDER_PRESETS: readonly CoachProviderPreset[] = [
  {
    id: 'cloud',
    label: '象棋X 云端教练',
    badge: '推荐 · 免配置',
    baseUrl: '',
    defaultModel: 'cloud-auto',
    requiresKey: false,
    hint: '登录即用，免配 API Key（每日含免费/会员云端额度）',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    requiresKey: true,
    hint: '中文棋理流畅、响应快（推荐 deepseek-chat）',
  },
  {
    id: 'qwen',
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    requiresKey: true,
    hint: '阿里云百炼（推荐 qwen-plus / qwen-turbo）',
  },
  {
    id: 'ollama',
    label: 'Ollama 本地',
    badge: '免 Key',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
    requiresKey: false,
    hint: '离线免费运行，建议 ≥7B 中文模型',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    requiresKey: true,
    hint: '官方接口（推荐 gpt-4o-mini）',
  },
  {
    id: 'custom',
    label: '自定义',
    baseUrl: '',
    defaultModel: '',
    requiresKey: true,
    hint: '任意 OpenAI 兼容接口',
  },
];

export interface CoachModelAdvisory {
  level: 'warn';
  kind: 'reasoning' | 'too-small';
  title: string;
  detail: string;
}

/**
 * Inspect a user-entered model name and warn when it is likely to hurt chess
 * coaching / live digital-human experience (slow CoT reasoning models or <7B tiny local models).
 */
export function classifyCoachModel(modelName: string): CoachModelAdvisory | null {
  const m = modelName.trim().toLowerCase();
  if (!m) return null;

  const isReasoning =
    /(?:^|[-_/:])(reasoner|r1|qwq|thinking|o1|o3|o4)(?:$|[-_/:.]|\d)/.test(m) ||
    m.includes('deepseek-reasoner') ||
    m.includes('deepseek-r1');
  if (isReasoning) {
    return {
      level: 'warn',
      kind: 'reasoning',
      title: '当前为深度推理模型，延迟偏高',
      detail:
        '引擎已完成算棋，推理模型首字延迟 5–20 秒易滞后，建议改用 deepseek-chat、qwen-plus 或 gpt-4o-mini。',
    };
  }

  const sizeMatch = m.match(/(?:[:\-_])(\d+(?:\.\d+)?)b(?:$|[-_:.])/);
  if (sizeMatch) {
    const billions = Number.parseFloat(sizeMatch[1]);
    if (Number.isFinite(billions) && billions > 0 && billions < 6) {
      return {
        level: 'warn',
        kind: 'too-small',
        title: `本地模型参数偏小（${sizeMatch[1].toUpperCase()}B）`,
        detail:
          '低于 7B 易混淆红黑与中文记谱，建议至少使用 7B 以上中文模型（如 qwen2.5:7b）。',
      };
    }
  }

  return null;
}

export type BroadcastSafetyMode = 'spectator' | 'self-play-safe';
export type BroadcastTriggerMode = 'every-move' | 'key-moments';
export type BroadcastTargetKind = 'live-talking' | 'generic-webhook' | 'local-stream-only';
export type BroadcastEmotion = 'calm' | 'excited' | 'surprised' | 'tense';

export interface BroadcastTargetPreset {
  id: BroadcastTargetKind;
  label: string;
  badge?: string;
  defaultEndpoint: string;
  hint: string;
}

export const BROADCAST_TARGET_PRESETS: readonly BroadcastTargetPreset[] = [
  {
    id: 'local-stream-only',
    label: 'OBS 字幕',
    defaultEndpoint: '',
    hint: '仅输出本机 OBS 透明字幕与事件流，零外部部署',
  },
  {
    id: 'live-talking',
    label: '数字人 (LiveTalking)',
    badge: '推荐',
    defaultEndpoint: 'http://127.0.0.1:8010/human',
    hint: '直连 LiveTalking /human 接口驱动数字人口型与语音',
  },
  {
    id: 'generic-webhook',
    label: '自定义推送',
    defaultEndpoint: 'http://127.0.0.1:8080/speak',
    hint: '通过 Webhook 自定义 JSON 模板推送至第三方数字人或脚本',
  },
];

export const DEFAULT_BROADCAST_WEBHOOK_TEMPLATE =
  '{"text": {{text}}, "ply": {{ply}}, "interrupt": {{interrupt}}, "emotion": {{emotion}}, "opening": {{opening}}, "evalZh": {{eval_zh}}}';

export interface CoachBroadcastConfigDto {
  enabled: boolean;
  autoNarrate: boolean;
  triggerMode: BroadcastTriggerMode;
  safetyMode: BroadcastSafetyMode;
  targetKind: BroadcastTargetKind;
  endpointUrl: string;
  sessionId: number;
  authHeader?: string;
  hasAuthHeader?: boolean;
  webhookTemplate: string;
  debounceMs: number;
  cooldownMs: number;
  interruptOnNewMove: boolean;
  minEvalDeltaCp: number;
}

export type CoachBroadcastConfigPatch = Partial<CoachBroadcastConfigDto>;

export interface BroadcastRuntimeStats {
  sentSegments: number;
  failedSegments: number;
  lastSentAtMs?: number | null;
  lastText?: string | null;
  lastError?: string | null;
  lastLatencyMs?: number | null;
}

export interface CoachBroadcastStatusDto {
  config: CoachBroadcastConfigDto;
  localServerRunning: boolean;
  overlayUrl: string;
  eventsUrl: string;
  authToken?: string;
  sseClients: number;
  stats: BroadcastRuntimeStats;
}

export interface BroadcastTestResponse {
  ok: boolean;
  latencyMs: number;
  message: string;
}

export interface BroadcastStatusEvent {
  sentSegments: number;
  failedSegments: number;
  lastText?: string | null;
  lastError?: string | null;
  lastLatencyMs?: number | null;
  ply: number;
  emotion: BroadcastEmotion;
}

export interface BroadcastNarrateMoveRequest {
  requestId?: string;
  ply: number;
  fen: string;
  startFen?: string | null;
  movesUci: string[];
  openingNameZh?: string | null;
  candidates: EngineCandidateInput[];
  moveComparison?: MoveComparisonInput | null;
  evalDeltaCp?: number | null;
  interrupt?: boolean;
  recentUtterances?: string[];
}

export interface BroadcastNarrateMoveResponse {
  commentary: string;
  segmentsPushed: number;
  emotion: BroadcastEmotion;
  model: string;
  elapsedMs: number;
  usedTemplateFallback?: boolean;
}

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
  mcpAuthToken?: string;
  broadcast: CoachBroadcastConfigDto;
  broadcastOverlayUrl: string;
  broadcastEventsUrl: string;
  localServerRunning: boolean;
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
  authToken?: string;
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
  speedTier?: 'fast' | 'normal' | 'slow';
  model: string;
  message: string;
}

export interface ListModelsRequest {
  baseUrl?: string;
  apiKey?: string;
}

export interface CoachModelOption {
  id: string;
  recommended: boolean;
  tag?: string | null;
}

export interface ListModelsResponse {
  models: CoachModelOption[];
  recommendedModel?: string | null;
  source: string;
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

export interface CoachHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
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
  history?: CoachHistoryMessage[];
}

export interface ExplainPositionResponse {
  commentary: string;
  model: string;
  evidence: PositionEvidence;
  elapsedMs: number;
  serverCached?: boolean;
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
  history?: CoachHistoryMessage[];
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
  serverCached?: boolean;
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

export const DEFAULT_BROADCAST_CONFIG: CoachBroadcastConfigDto = {
  enabled: false,
  autoNarrate: true,
  triggerMode: 'every-move',
  safetyMode: 'spectator',
  targetKind: 'live-talking',
  endpointUrl: 'http://127.0.0.1:8010/human',
  sessionId: 0,
  authHeader: '',
  hasAuthHeader: false,
  webhookTemplate: DEFAULT_BROADCAST_WEBHOOK_TEMPLATE,
  debounceMs: 900,
  cooldownMs: 3500,
  interruptOnNewMove: true,
  minEvalDeltaCp: 100,
};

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
  broadcast: DEFAULT_BROADCAST_CONFIG,
  broadcastOverlayUrl: 'http://127.0.0.1:19235/live/overlay',
  broadcastEventsUrl: 'http://127.0.0.1:19235/live/events',
  localServerRunning: false,
};


export function getCoachProviderPreset(providerId: string): CoachProviderPreset | undefined {
  return COACH_PROVIDER_PRESETS.find((p) => p.id === providerId);
}

/** Whether the coach config has enough info to make an LLM request without hitting an auth error. */
export function isCoachConfigured(cfg: CoachConfigDto | null): boolean {
  if (!cfg) return false;
  if (!cfg.provider || cfg.provider === 'cloud') return true;
  if (cfg.hasApiKey && cfg.baseUrl.trim() && cfg.model.trim()) return true;
  const preset = getCoachProviderPreset(cfg.provider);
  if (preset && !preset.requiresKey) return true;
  const url = cfg.baseUrl.trim().toLowerCase();
  if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) return true;
  // 未配置本地 API Key 时自动回落至云端 AI 教练，不阻塞开箱使用
  return !cfg.hasApiKey;
}

/** Whether requests with this config will be routed through XiangqiX Cloud AI Coach. */
export function isUsingCloudCoach(cfg: CoachConfigDto | null): boolean {
  if (!cfg) return false;
  const provider = (cfg.provider || '').trim().toLowerCase();
  if (!provider || provider === 'cloud') return true;
  if (provider === 'ollama') return false;
  const url = (cfg.baseUrl || '').trim().toLowerCase();
  const isLocal = url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost');
  return !cfg.hasApiKey && !isLocal;
}

export interface CloudCoachQuotaDto {
  ok: boolean;
  planCode: string;
  enabled: boolean;
  dailyLimit: number;
  usedToday: number;
  remainingToday: number;
  creditsBalance?: number;
}

export async function cloudCoachQuota(): Promise<CloudCoachQuotaDto | null> {
  if (!inTauri()) return null;
  try {
    return await invoke<CloudCoachQuotaDto>('cloud_coach_quota');
  } catch {
    return null;
  }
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

/** Build a deterministic session cache key for a whole-game review summary. */
export function buildReviewCacheKey(
  startFen: string,
  movesUci: readonly string[],
  reviewJson: string | null | undefined,
  style: CoachStyle,
  question: string,
): string {
  const moveSig = `${movesUci.length}:${movesUci.slice(0, 4).join(',')}:${movesUci.slice(-4).join(',')}`;
  const reviewSig = reviewJson
    ? `${reviewJson.length}:${reviewJson.slice(0, 48)}:${reviewJson.slice(-48)}`
    : 'none';
  return `review|${startFen.trim()}|${moveSig}|${reviewSig}|${style}|${question.trim()}`;
}

/** Convert streaming Markdown coach commentary into clean, compact plain text for PGN move notes. */
export function formatCoachCommentaryForNote(commentary: string, maxChars = 320): string {
  const cleanedLines = commentary
    .split('\n')
    .map((raw) =>
      raw
        .trim()
        .replace(/^#{1,4}\s+/, '')
        .replace(/^[-*•]\s+/, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .trim(),
    )
    .filter((line) => line.length > 0);
  const joined = cleanedLines.join(' ');
  if (joined.length <= maxChars) return joined;
  const slice = joined.slice(0, maxChars);
  const lastStop = Math.max(slice.lastIndexOf('。'), slice.lastIndexOf('；'), slice.lastIndexOf('！'));
  if (lastStop >= Math.floor(maxChars * 0.6)) {
    return slice.slice(0, lastStop + 1);
  }
  return `${slice.trimEnd()}…`;
}

export type CoachInlineToken =
  | { kind: 'text'; text: string }
  | { kind: 'ply'; text: string; ply: number }
  | { kind: 'move'; text: string; notation: string };

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Tokenize a plain text segment into clickable `第 N 手` ply links and hoverable
 * Xiangqi move notations present in `moveNotations`.
 */
export function tokenizeCoachInlineText(
  text: string,
  opts: { maxPly: number; moveNotations?: ReadonlySet<string> },
): CoachInlineToken[] {
  if (!text) return [];
  const sortedMoves = opts.moveNotations
    ? Array.from(opts.moveNotations)
        .filter((n) => n.trim().length >= 3)
        .sort((a, b) => b.length - a.length)
    : [];

  const parts: string[] = ['第\\s*(\\d{1,3})\\s*手'];
  if (sortedMoves.length > 0) {
    parts.push(`(${sortedMoves.map(escapeRegExp).join('|')})`);
  }
  const re = new RegExp(parts.join('|'), 'g');

  const tokens: CoachInlineToken[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const start = match.index;
    if (start > cursor) {
      tokens.push({ kind: 'text', text: text.slice(cursor, start) });
    }
    const full = match[0];
    if (match[1] !== undefined) {
      const ply = Number.parseInt(match[1], 10);
      if (Number.isFinite(ply) && ply >= 1 && ply <= opts.maxPly) {
        tokens.push({ kind: 'ply', text: full, ply });
      } else {
        tokens.push({ kind: 'text', text: full });
      }
    } else if (match[2] !== undefined) {
      tokens.push({ kind: 'move', text: full, notation: match[2] });
    } else {
      tokens.push({ kind: 'text', text: full });
    }
    cursor = start + full.length;
  }
  if (cursor < text.length) {
    tokens.push({ kind: 'text', text: text.slice(cursor) });
  }
  return tokens;
}

export function buildMcpClientSnippet(mcpUrl: string, authToken?: string): string {
  const token = authToken?.trim();
  const serverCfg: Record<string, unknown> = {
    command: 'xq_mcp',
    args: ['--url', mcpUrl],
  };
  if (token) {
    serverCfg.headers = { Authorization: `Bearer ${token}` };
    serverCfg.env = { XIANGQIX_MCP_TOKEN: token };
  }
  return JSON.stringify(
    {
      mcpServers: {
        xiangqix: serverCfg,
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

export async function coachListModels(
  req?: ListModelsRequest
): Promise<ListModelsResponse> {
  if (!inTauri()) {
    throw new Error('拉取可用模型需要在象棋X桌面端中运行');
  }
  return invoke<ListModelsResponse>('coach_list_models', { req: req ?? {} });
}

/**
 * Decide whether to auto-select the recommended model after fetching available models.
 * Auto-selects when the current input is empty or not present in the fetched list;
 * preserves the user's explicit selection when it is already a valid model from the provider.
 */
export function pickAutoSelectedModel(
  currentModel: string,
  fetched: ListModelsResponse,
): { model: string; autoSelected: boolean } {
  const trimmed = currentModel.trim();
  const exists =
    trimmed.length > 0 &&
    fetched.models.some((m) => m.id.toLowerCase() === trimmed.toLowerCase());
  if (exists) {
    return { model: trimmed, autoSelected: false };
  }
  const rec = fetched.recommendedModel?.trim() || fetched.models[0]?.id || '';
  if (rec) {
    return { model: rec, autoSelected: true };
  }
  return { model: trimmed, autoSelected: false };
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

/**
 * Pure gating helper for live auto-narration: decides whether a stabilized move
 * should trigger an AI broadcast segment and whether it counts as urgent (can bypass cooldown).
 */
export function evaluateLiveNarrationTrigger(params: {
  triggerMode: BroadcastTriggerMode;
  minEvalDeltaCp: number;
  ply: number;
  evalDeltaCp: number | null;
  topMate: number | null;
  moveQuality?: string | null;
  openingChanged: boolean;
}): { shouldNarrate: boolean; urgent: boolean } {
  const { triggerMode, minEvalDeltaCp, ply, evalDeltaCp, topMate, moveQuality, openingChanged } =
    params;
  if (ply <= 0) {
    return { shouldNarrate: false, urgent: false };
  }
  const absDelta = evalDeltaCp !== null ? Math.abs(evalDeltaCp) : 0;
  const isMateThreat = topMate !== null && Math.abs(topMate) <= 6;
  const isCriticalQuality = Boolean(moveQuality && ['败', '妙'].includes(moveQuality));
  const isNotableQuality = Boolean(moveQuality && ['缓', '疑', '败', '妙'].includes(moveQuality));
  const urgent = isMateThreat || isCriticalQuality || absDelta >= Math.max(150, minEvalDeltaCp);

  if (triggerMode === 'every-move') {
    return { shouldNarrate: true, urgent };
  }
  const isKeyMoment =
    urgent ||
    isNotableQuality ||
    absDelta >= minEvalDeltaCp ||
    (ply <= 8 && openingChanged);
  return { shouldNarrate: isKeyMoment, urgent };
}

export function onCoachBroadcastStatus(
  cb: (ev: BroadcastStatusEvent) => void,
): Promise<UnlistenFn> {
  if (!inTauri()) {
    return Promise.resolve(() => {});
  }
  return listen<BroadcastStatusEvent>('coach://broadcast-status', (ev) => {
    if (ev.payload) {
      cb(ev.payload);
    }
  });
}

export async function coachBroadcastSetConfig(
  patch: CoachBroadcastConfigPatch,
): Promise<CoachConfigDto> {
  const updated = !inTauri()
    ? {
        ...DEFAULT_FALLBACK_CONFIG,
        broadcast: { ...DEFAULT_BROADCAST_CONFIG, ...patch },
        localServerRunning: Boolean(patch.enabled),
      }
    : await invoke<CoachConfigDto>('coach_broadcast_set_config', { patch });
  emitCoachConfigChanged(updated);
  return updated;
}

export async function coachBroadcastStatus(): Promise<CoachBroadcastStatusDto> {
  if (!inTauri()) {
    return {
      config: DEFAULT_BROADCAST_CONFIG,
      localServerRunning: false,
      overlayUrl: 'http://127.0.0.1:19235/live/overlay',
      eventsUrl: 'http://127.0.0.1:19235/live/events',
      sseClients: 0,
      stats: {
        sentSegments: 0,
        failedSegments: 0,
      },
    };
  }
  return invoke<CoachBroadcastStatusDto>('coach_broadcast_status');
}

export async function coachBroadcastTest(
  text?: string,
  overrideConfig?: CoachBroadcastConfigPatch,
): Promise<BroadcastTestResponse> {
  if (!inTauri()) {
    throw new Error('直播数字人推送测试需要在象棋X桌面端中运行');
  }
  return invoke<BroadcastTestResponse>('coach_broadcast_test', {
    text: text ?? null,
    overrideConfig: overrideConfig ?? null,
  });
}

export async function coachBroadcastNarrateMove(
  req: BroadcastNarrateMoveRequest,
): Promise<BroadcastNarrateMoveResponse> {
  if (!inTauri()) {
    throw new Error('直播自动讲棋需要在象棋X桌面端中运行');
  }
  return invoke<BroadcastNarrateMoveResponse>('coach_broadcast_narrate_move', { req });
}

export async function coachBroadcastStop(): Promise<boolean> {
  if (!inTauri()) return false;
  try {
    return await invoke<boolean>('coach_broadcast_stop');
  } catch {
    return false;
  }
}
