import {
  DEFAULT_STUDY_METADATA,
  INITIAL_FEN,
} from '../constants/xiangqiConstants';
import {
  Camp,
  CompactMoveTree,
  GameMetadata,
  MoveRecord,
  Piece,
} from '../types/xiangqi';
import { cloudCreateShareSnapshot } from '../cloudBridge';
import { isTauriRuntime } from '../engineBridge';
import {
  parseFenToPieces,
  replayCompactMoves,
} from './xiangqiRules';
import { sanitizeCompactMoveTree } from './moveTree';
import type { BattlePosterRenderOptions } from './battleReportPoster';

export type { BattlePosterRenderOptions };

interface CompactSharePayload {
  v: 1;
  bf?: string;
  m: [number, number, number, number][];
  mt?: CompactMoveTree;
  p: number;
  fl?: 1;
  r?: string;
  b?: string;
  e?: string;
  o?: string;
  res?: GameMetadata['result'];
}

export interface DecodedShareSession {
  basePieces: Piece[];
  baseTurn: Camp;
  currentPieces: Piece[];
  currentTurn: Camp;
  moves: MoveRecord[];
  moveTree?: CompactMoveTree;
  ply: number;
  flipped: boolean;
  metadata: Partial<GameMetadata>;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64Url: string): Uint8Array {
  const padded = b64Url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64Url.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export interface BuildShareUrlParams {
  baseFen: string;
  moves: MoveRecord[];
  moveTree?: CompactMoveTree;
  currentPly: number;
  flipped: boolean;
  metadata: GameMetadata;
  referralCode?: string | null;
}

export function buildShareToken(params: Omit<BuildShareUrlParams, 'referralCode'>): string {
  const payload: CompactSharePayload = {
    v: 1,
    m: params.moves.map((mv) => [mv.from.row, mv.from.col, mv.to.row, mv.to.col]),
    p: Math.max(0, Math.min(params.moves.length, params.currentPly)),
  };

  if (
    params.moveTree &&
    (Object.keys(params.moveTree.nodes || {}).length > 0 ||
      Boolean(params.moveTree.rootComment?.trim()) ||
      Boolean(params.moveTree.rootAnnotations))
  ) {
    payload.mt = params.moveTree;
  }
  if (params.baseFen && params.baseFen.trim() !== INITIAL_FEN) {
    payload.bf = params.baseFen.trim();
  }
  if (params.flipped) payload.fl = 1;
  if (params.metadata.redPlayer && params.metadata.redPlayer !== DEFAULT_STUDY_METADATA.redPlayer) {
    payload.r = params.metadata.redPlayer.slice(0, 32);
  }
  if (params.metadata.blackPlayer && params.metadata.blackPlayer !== DEFAULT_STUDY_METADATA.blackPlayer) {
    payload.b = params.metadata.blackPlayer.slice(0, 32);
  }
  if (params.metadata.event && params.metadata.event !== DEFAULT_STUDY_METADATA.event) {
    payload.e = params.metadata.event.slice(0, 48);
  }
  if (params.metadata.opening && params.metadata.opening !== DEFAULT_STUDY_METADATA.opening) {
    payload.o = params.metadata.opening.slice(0, 48);
  }
  if (params.metadata.result && params.metadata.result !== '进行中') {
    payload.res = params.metadata.result;
  }

  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  const encoded = bytesToBase64Url(bytes);
  return `#share=${encoded}`;
}

function appendRefParam(baseUrl: string, referralCode?: string | null): string {
  const ref = (referralCode || '').trim();
  if (!ref) return baseUrl;
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}ref=${encodeURIComponent(ref)}`;
}

export function buildShareUrl(params: BuildShareUrlParams): string {
  const token = buildShareToken(params);
  const baseUrl = appendRefParam(resolveShareBaseUrl(), params.referralCode);
  return `${baseUrl}${token}`;
}

export function buildReferralInviteUrl(referralCode: string): string {
  return appendRefParam(resolveShareBaseUrl(), referralCode);
}

export function buildReferralInviteCopy(referralCode: string): string {
  const code = referralCode.trim();
  const url = buildReferralInviteUrl(code);
  return [
    '棋逢知己，切磋方长。我在用「象棋X」拆棋复盘，引擎算路、错题重练都很趁手。',
    '点此链接注册或绑定，你我各得 7 天 Pro 会员：',
    url,
    `（邀请码：${code}）`,
  ].join('\n');
}

const GENERIC_SHARE_EVENT_TITLES = new Set([
  '导入 PGN 棋谱',
  '导入PGN棋谱',
  '桌面端导入',
  '自建棋局',
  '分享续拆棋局',
  '本地对局',
  '未命名对局',
  '桌面打谱',
  '新建对局',
]);

const OPENING_SHARE_QUOTES = [
  '棋逢妙处，落子如飞。',
  '开局定势，一着见功底。',
  '布阵已成，此着当如何应手？',
];

const MIDDLEGAME_SHARE_QUOTES = [
  '楚河汉界风云起，这一手大有玄机。',
  '纹枰方寸，暗藏杀机，邀君共拆此局。',
  '中局缠斗正酣，这一步你看怎么走？',
  '一着不慎满盘皆输，此处正值胜负手。',
];

const ENDGAME_SHARE_QUOTES = [
  '残局见真章，一子定输赢。',
  '山重水复疑无路，此局可有妙手回春？',
  '方寸之间藏千变，这一盘请你来破局。',
  '棋至收官，一步之差便是云泥。',
];

function pickDeterministicQuote(quotes: readonly string[], seedText: string): string {
  let hash = 0;
  for (let i = 0; i < seedText.length; i++) {
    hash = (hash * 31 + seedText.charCodeAt(i)) >>> 0;
  }
  return quotes[hash % quotes.length];
}

function buildGameDisplayTitle(metadata: GameMetadata, openingName?: string | null): string {
  const opening =
    (openingName || '').trim() ||
    (metadata.opening && metadata.opening !== DEFAULT_STUDY_METADATA.opening
      ? metadata.opening.trim()
      : '');
  if (opening && !GENERIC_SHARE_EVENT_TITLES.has(opening)) return opening;
  const event =
    metadata.event && metadata.event !== DEFAULT_STUDY_METADATA.event
      ? metadata.event.trim()
      : '';
  if (event && !GENERIC_SHARE_EVENT_TITLES.has(event)) return event;
  const red = metadata.redPlayer?.trim();
  const black = metadata.blackPlayer?.trim();
  if (
    red &&
    black &&
    (red !== DEFAULT_STUDY_METADATA.redPlayer || black !== DEFAULT_STUDY_METADATA.blackPlayer)
  ) {
    return `${red} vs ${black}`;
  }
  return '';
}

export function buildPositionShareCopy(params: {
  shareUrl: string;
  currentPly: number;
  totalPlies: number;
  metadata: GameMetadata;
  openingName?: string | null;
  isWeappDirect?: boolean;
}): string {
  const title = buildGameDisplayTitle(params.metadata, params.openingName);
  const plyLabel =
    params.currentPly > 0
      ? `第 ${params.currentPly} 手`
      : params.totalPlies > 0
        ? `共 ${params.totalPlies} 手`
        : '当前局面';
  const quotePool =
    params.currentPly > 0 && params.currentPly <= 16
      ? OPENING_SHARE_QUOTES
      : params.currentPly > 16 && params.currentPly <= 50
        ? MIDDLEGAME_SHARE_QUOTES
        : ENDGAME_SHARE_QUOTES;
  const quote = pickDeterministicQuote(
    quotePool,
    `${title}|${params.currentPly}|${params.totalPlies}`,
  );
  const contextTag = title ? `${title} · ${plyLabel}` : plyLabel;
  const action = params.isWeappDirect
    ? '点开直达「象棋X练棋助手」续拆：'
    : '点开直达棋盘续拆：';
  return `${quote}\n${contextTag}｜${action}\n${params.shareUrl}`;
}

export function buildReviewShareCopy(params: {
  shareUrl: string;
  totalPlies: number;
  accuracyRed: number | null;
  accuracyBlack: number | null;
  brilliantCount: number;
  metadata: GameMetadata;
  openingName?: string | null;
  isWeappDirect?: boolean;
}): string {
  const title = buildGameDisplayTitle(params.metadata, params.openingName);
  const bestAcc = Math.max(params.accuracyRed ?? 0, params.accuracyBlack ?? 0);
  const quote =
    params.brilliantCount >= 2 || bestAcc >= 88
      ? '妙手频出，一局尽显棋艺风骨。'
      : params.brilliantCount === 1
        ? '一着妙手定乾坤，好棋当与棋友共赏。'
        : '落子无悔，复盘方知得失。';
  const header = title
    ? `${title}（共 ${params.totalPlies} 手）`
    : `整局复盘（共 ${params.totalPlies} 手）`;
  const metrics: string[] = [];
  if (typeof params.accuracyRed === 'number') metrics.push(`红方精准度 ${params.accuracyRed}%`);
  if (typeof params.accuracyBlack === 'number') metrics.push(`黑方精准度 ${params.accuracyBlack}%`);
  if (params.brilliantCount > 0) metrics.push(`${params.brilliantCount} 步妙手`);
  const summaryLine = metrics.length > 0 ? `${header}｜${metrics.join(' · ')}` : header;
  const cta = params.isWeappDirect
    ? '点开直达「象棋X练棋助手」看完整复盘：'
    : '点开查看完整复盘与变化拆解：';
  return `${quote}\n${summaryLine}\n${cta}\n${params.shareUrl}`;
}

export const DEFAULT_CLOUD_API_BASE_URL = 'https://api.xiangqix.com';

export interface WeappShareUrlLinkResult {
  code: string;
  scene: string;
  urlLink: string | null;
  shortUrl: string;
}

/**
 * 向云端创建短期分享快照并申请微信小程序直达 URL Link（https://wxaurl.cn/...）及短链（https://api.xiangqix.com/s/<code>）。
 * 桌面端通过 Tauri Rust 通道发起请求，彻底规避 WebView CORS 拦截；网页端走 fetch。
 * 网络不可用时静默返回 null，调用方可无感降级。
 */
const WEAPP_URLLINK_CACHE = new Map<string, WeappShareUrlLinkResult>();
const WEAPP_URLLINK_CACHE_MAX = 32;

function cacheWeappResult(cacheKey: string, result: WeappShareUrlLinkResult): WeappShareUrlLinkResult {
  if (WEAPP_URLLINK_CACHE.size >= WEAPP_URLLINK_CACHE_MAX) {
    const firstKey = WEAPP_URLLINK_CACHE.keys().next().value;
    if (firstKey !== undefined) WEAPP_URLLINK_CACHE.delete(firstKey);
  }
  WEAPP_URLLINK_CACHE.set(cacheKey, result);
  return result;
}

function buildSnapshotShortUrl(apiBase: string, code: string, referralCode: string): string {
  const base = `${apiBase}/s/${encodeURIComponent(code)}`;
  return referralCode ? `${base}?ref=${encodeURIComponent(referralCode)}` : base;
}

export async function createWeappShareUrlLink(params: {
  shareToken: string;
  referralCode?: string | null;
  apiBaseUrl?: string;
  timeoutMs?: number;
}): Promise<WeappShareUrlLinkResult | null> {
  const token = params.shareToken.trim();
  if (!token) return null;
  const cleanRef = (params.referralCode || '').trim();
  const apiBase = (
    params.apiBaseUrl ||
    (import.meta.env.VITE_CLOUD_API_BASE_URL as string | undefined) ||
    DEFAULT_CLOUD_API_BASE_URL
  )
    .trim()
    .replace(/\/+$/, '');
  const cacheKey = `${apiBase}::${token}::${cleanRef}`;
  const cached = WEAPP_URLLINK_CACHE.get(cacheKey);
  if (cached) return cached;

  // Tauri 桌面端走 Rust 原生 HTTP 通道，绕开 WebView Origin CORS 限制
  if (isTauriRuntime() && !params.apiBaseUrl) {
    try {
      const data = await cloudCreateShareSnapshot({
        token,
        withUrlLink: true,
        referralCode: cleanRef || null,
      });
      if (data?.code) {
        const result: WeappShareUrlLinkResult = {
          code: data.code,
          scene: data.scene || `s_${data.code}`,
          urlLink:
            typeof data.urlLink === 'string' && data.urlLink.startsWith('https://')
              ? data.urlLink
              : null,
          shortUrl:
            typeof data.shortUrl === 'string' && data.shortUrl.startsWith('http')
              ? data.shortUrl
              : buildSnapshotShortUrl(apiBase, data.code, cleanRef),
        };
        return cacheWeappResult(cacheKey, result);
      }
    } catch {
      // Fall through to fetch attempt below in case dev proxy is active
    }
  }

  if (typeof fetch !== 'function') return null;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId =
    controller && typeof window !== 'undefined'
      ? window.setTimeout(() => controller.abort(), params.timeoutMs ?? 4500)
      : null;
  try {
    const resp = await fetch(`${apiBase}/v1/share/snapshots`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token,
        withUrlLink: true,
        ...(cleanRef ? { referralCode: cleanRef } : {}),
      }),
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as Partial<WeappShareUrlLinkResult>;
    if (!data?.code) return null;
    const result: WeappShareUrlLinkResult = {
      code: data.code,
      scene: data.scene || `s_${data.code}`,
      urlLink:
        typeof data.urlLink === 'string' && data.urlLink.startsWith('https://')
          ? data.urlLink
          : null,
      shortUrl: buildSnapshotShortUrl(apiBase, data.code, cleanRef),
    };
    return cacheWeappResult(cacheKey, result);
  } catch {
    return null;
  } finally {
    if (timeoutId !== null && typeof window !== 'undefined') {
      window.clearTimeout(timeoutId);
    }
  }
}

export async function copyShareTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback to execCommand below for WKWebView / non-HTTPS contexts
    }
  }
  if (typeof document === 'undefined') return false;
  const el = document.createElement('textarea');
  try {
    el.value = text;
    el.setAttribute('readonly', 'true');
    el.style.position = 'fixed';
    el.style.top = '-9999px';
    el.style.left = '-9999px';
    el.style.opacity = '0';
    el.style.pointerEvents = 'none';
    document.body.appendChild(el);
    el.focus();
    el.select();
    el.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    if (el.parentNode) {
      el.parentNode.removeChild(el);
    }
  }
}

/**
 * 面向异步生成文本（如先请求小程序 URL Link）的剪贴板写入器。
 * 在 macOS WKWebView / Safari 下，利用 ClipboardItem Promise 在点击同步栈内占位，
 * 避免跨过 await fetch 后用户手势失效导致复制被浏览器拦截。
 */
export async function copyAsyncShareTextToClipboard(
  resolveText: () => Promise<string>,
): Promise<boolean> {
  const textPromise = Promise.resolve().then(() => resolveText());
  // Prevent unhandled rejection if ClipboardItem throws synchronously before awaiting
  textPromise.catch(() => {});

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.write === 'function' &&
    typeof ClipboardItem !== 'undefined' &&
    typeof Blob !== 'undefined'
  ) {
    let resolved = '';
    const blobPromise = textPromise.then((text) => {
      resolved = text;
      return new Blob([text], { type: 'text/plain' });
    });
    blobPromise.catch(() => {});
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blobPromise })]);
      return Boolean(resolved);
    } catch {
      // Fall through to standard clipboard / execCommand fallback using the same textPromise
    }
  }
  try {
    const text = await textPromise;
    return copyShareTextToClipboard(text);
  } catch {
    return false;
  }
}

export const DEFAULT_PUBLIC_SHARE_BASE_URL = 'https://app.xiangqix.com';

/**
 * 分享链接的公网基址（与移动端保持一致，默认指向 https://app.xiangqix.com）。
 * - 优先 `VITE_SHARE_BASE_URL`；
 * - 其次在非本地公网 http(s) 网页宿主下沿用当前地址；
 * - 桌面 WebView（`tauri://localhost` / `http://tauri.localhost`）与本地开发环境统一回退至 DEFAULT_PUBLIC_SHARE_BASE_URL。
 */
function resolveShareBaseUrl(): string {
  const envBase = (import.meta.env.VITE_SHARE_BASE_URL || '').trim();
  if (envBase) return `${envBase.replace(/\/+$/, '')}/`;
  if (typeof window !== 'undefined') {
    const { protocol, hostname, origin, pathname } = window.location;
    const isHttp = protocol === 'http:' || protocol === 'https:';
    const isLocalHost =
      !hostname ||
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      /(^|\.)tauri\.localhost$/i.test(hostname);
    if (isHttp && !isLocalHost) {
      return `${origin}${pathname}`;
    }
  }
  return `${DEFAULT_PUBLIC_SHARE_BASE_URL}/`;
}

const MAX_SHARE_RAW_TOKEN_CHARS = 64_000;
const MAX_SHARE_MOVES = 600;

function sanitizeShareStr(val: unknown, maxLen: number): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

function decodeShareRawToken(rawToken: string): DecodedShareSession | null {
  try {
    if (!rawToken || rawToken.length > MAX_SHARE_RAW_TOKEN_CHARS) {
      return null;
    }
    const bytes = base64UrlToBytes(decodeURIComponent(rawToken));
    if (bytes.byteLength > MAX_SHARE_RAW_TOKEN_CHARS) {
      return null;
    }
    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json) as Partial<CompactSharePayload>;
    if (parsed.v !== 1 || !Array.isArray(parsed.m) || parsed.m.length > MAX_SHARE_MOVES) {
      return null;
    }

    const baseFen = typeof parsed.bf === 'string' && parsed.bf.trim() ? parsed.bf.trim() : INITIAL_FEN;
    const fenParsed = parseFenToPieces(baseFen);
    if (!fenParsed) {
      return null;
    }

    const compactMoves = parsed.m
      .filter(
        (step): step is [number, number, number, number] =>
          Array.isArray(step) &&
          step.length === 4 &&
          Number.isInteger(step[0]) &&
          Number.isInteger(step[1]) &&
          Number.isInteger(step[2]) &&
          Number.isInteger(step[3]) &&
          step[0] >= 0 &&
          step[0] <= 9 &&
          step[1] >= 0 &&
          step[1] <= 8 &&
          step[2] >= 0 &&
          step[2] <= 9 &&
          step[3] >= 0 &&
          step[3] <= 8
      )
      .map(([fr, fc, tr, tc]) => ({
        from: { row: fr, col: fc },
        to: { row: tr, col: tc },
      }));

    const replayed = replayCompactMoves(fenParsed.pieces, compactMoves, fenParsed.turn);
    const clampedPly =
      typeof parsed.p === 'number'
        ? Math.max(0, Math.min(replayed.moves.length, parsed.p))
        : replayed.moves.length;

    let currentPieces = fenParsed.pieces;
    let currentTurn: Camp = fenParsed.turn;
    if (clampedPly > 0) {
      const targetRec = replayed.moves[clampedPly - 1];
      if (targetRec) {
        currentPieces = targetRec.piecesSnapshot;
        currentTurn = targetRec.piece.camp === 'red' ? 'black' : 'red';
      }
    }

    const validResult =
      parsed.res === '红胜' ||
      parsed.res === '黑胜' ||
      parsed.res === '和棋' ||
      parsed.res === '进行中'
        ? parsed.res
        : undefined;

    const validMoveTree = sanitizeCompactMoveTree(parsed.mt);
    const redPlayer = sanitizeShareStr(parsed.r, 48);
    const blackPlayer = sanitizeShareStr(parsed.b, 48);
    const event = sanitizeShareStr(parsed.e, 80);
    const opening = sanitizeShareStr(parsed.o, 80);

    return {
      basePieces: fenParsed.pieces,
      baseTurn: fenParsed.turn,
      currentPieces,
      currentTurn,
      moves: replayed.moves,
      ...(validMoveTree ? { moveTree: validMoveTree } : {}),
      ply: clampedPly,
      flipped: parsed.fl === 1,
      metadata: {
        ...(redPlayer ? { redPlayer } : {}),
        ...(blackPlayer ? { blackPlayer } : {}),
        ...(event ? { event } : {}),
        ...(opening ? { opening } : {}),
        ...(validResult ? { result: validResult } : {}),
        isFavorite: false,
      },
    };
  } catch {
    return null;
  }
}

export function parseShareUrlFromText(input: string): DecodedShareSession | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/(?:[#?&]|^)share=([A-Za-z0-9_%-]+)/);
  if (!match?.[1]) return null;
  return decodeShareRawToken(match[1]);
}

export function parseShareHashFromLocation(): {
  session: DecodedShareSession | null;
  hadShareParam: boolean;
} {
  if (typeof window === 'undefined') {
    return { session: null, hadShareParam: false };
  }

  const hash = window.location.hash || '';
  const search = window.location.search || '';
  let rawToken: string | null = null;

  if (hash.startsWith('#share=')) {
    rawToken = hash.slice('#share='.length).split('&')[0];
  } else {
    const sp = new URLSearchParams(search);
    rawToken = sp.get('share');
  }

  if (!rawToken) {
    return { session: null, hadShareParam: false };
  }

  return {
    session: decodeShareRawToken(rawToken),
    hadShareParam: true,
  };
}

export async function downloadBattleReportPng(
  options: BattlePosterRenderOptions,
): Promise<boolean> {
  const mod = await import('./battleReportPoster');
  return mod.downloadBattleReportPng(options);
}

export async function copyBattleReportPngToClipboard(
  options: BattlePosterRenderOptions,
): Promise<boolean> {
  const mod = await import('./battleReportPoster');
  return mod.copyBattleReportPngToClipboard(options);
}
