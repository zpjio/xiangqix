export interface WasmValidateSetupResult {
  ok: boolean;
  valid: boolean;
  reason?: string;
  hasBothGenerals: boolean;
  generalsFacing: boolean;
  inactiveCampInCheck?: 'red' | 'black';
  redCheck: boolean;
  blackCheck: boolean;
}

export interface WasmAdjudicateResult {
  ok: boolean;
  repetitionCount: number;
  isThreefoldRepetition: boolean;
  perpetualCheckViolator?: 'red' | 'black';
  naturalHalfmoves: number;
  isDrawBy60Moves: boolean;
  insufficientMaterial: boolean;
}

export interface WasmPositionKeysResult {
  ok: boolean;
  exactHex: string;
  mirrorHex: string;
  isSymmetric: boolean;
}

export interface WasmLegalMovesResult {
  ok: boolean;
  moves: string[];
  inCheck: boolean;
  insufficientMaterial: boolean;
}

interface XqWasmExports {
  memory: WebAssembly.Memory;
  xq_wasm_abi_version: () => number;
  xq_wasm_alloc: (len: number) => number;
  xq_wasm_dealloc: (ptr: number, len: number) => void;
  xq_wasm_call: (
    opPtr: number,
    opLen: number,
    reqPtr: number,
    reqLen: number,
  ) => bigint;
}

/**
 * Bridge ABI this host speaks. Must equal `xq_wasm_abi_version()` in the module.
 *
 * ABI 4 embeds xiangqix-engine wasm ABI 4, which polls a host clock inside its search
 * loop; that is why the module now demands the `env.xiangqix_now_ms` import.
 */
export const SUPPORTED_XQ_WASM_ABI = 4;

/**
 * Imports required by `xq_wasm.wasm`.
 *
 * `env.xiangqix_now_ms` must return a **monotonic** millisecond clock; the engine polls it
 * while searching. A constant stub is accepted but degrades to depth/node limits only.
 */
export function xqWasmImports(
  now?: () => number,
): { env: { xiangqix_now_ms: () => number } } {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return {
    env: {
      xiangqix_now_ms: now ?? (() => (perf ? perf.now() : Date.now())),
    },
  };
}

export interface XqWasmStatus {
  ready: boolean;
  lastError: string | null;
}

let instanceExports: XqWasmExports | null = null;
let initPromise: Promise<boolean> | null = null;
let smallNetLoadPromise: Promise<boolean> | null = null;
let lastInitError: string | null = null;
const statusListeners = new Set<(status: XqWasmStatus) => void>();

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function notifyStatusListeners() {
  const status = getXqWasmStatus();
  for (const listener of statusListeners) {
    listener(status);
  }
}

function recordInitFailure(err: unknown): false {
  lastInitError = err instanceof Error ? err.message : String(err);
  const env = (import.meta as { env?: { DEV?: boolean } }).env;
  if (env?.DEV) {
    console.warn('[xq_wasm] initialization failed, using TS fallback:', lastInitError);
  }
  notifyStatusListeners();
  return false;
}

export function getXqWasmStatus(): XqWasmStatus {
  return {
    ready: instanceExports !== null,
    lastError: lastInitError,
  };
}

export function subscribeXqWasmStatus(
  listener: (status: XqWasmStatus) => void,
): () => void {
  statusListeners.add(listener);
  listener(getXqWasmStatus());
  return () => {
    statusListeners.delete(listener);
  };
}

function bindInstance(inst: WebAssembly.Instance): boolean {
  const exp = inst.exports as unknown as Partial<XqWasmExports>;
  if (
    !(exp.memory instanceof WebAssembly.Memory) ||
    typeof exp.xq_wasm_abi_version !== 'function' ||
    typeof exp.xq_wasm_alloc !== 'function' ||
    typeof exp.xq_wasm_dealloc !== 'function' ||
    typeof exp.xq_wasm_call !== 'function'
  ) {
    return recordInitFailure('Missing required xq_wasm exports');
  }
  const abi = exp.xq_wasm_abi_version();
  if (abi !== SUPPORTED_XQ_WASM_ABI) {
    return recordInitFailure(
      `xq_wasm ABI ${abi} != supported ${SUPPORTED_XQ_WASM_ABI} (rebuild via ./scripts/build-wasm.sh)`,
    );
  }
  instanceExports = exp as XqWasmExports;
  lastInitError = null;
  notifyStatusListeners();
  if (
    typeof window !== 'undefined' &&
    !(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
  ) {
    void ensureWasmSmallNetLoaded();
  }
  return true;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 8192;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/** Lazily loads the lightweight 2.07 MB Web small NNUE (`xiangqix_v6_0_small.xqnn`) in browser mode. */
export async function ensureWasmSmallNetLoaded(
  url = '/nets/xiangqix_v6_0_small.xqnn',
): Promise<boolean> {
  if (!instanceExports) return false;
  if (smallNetLoadPromise) return smallNetLoadPromise;
  smallNetLoadPromise = (async () => {
    try {
      if (typeof fetch !== 'function' || typeof btoa !== 'function') return false;
      const resp = await fetch(url);
      if (!resp.ok) return false;
      const buf = new Uint8Array(await resp.arrayBuffer());
      if (buf.byteLength < 64) return false;
      const res = wasmEngineLoadNnue({ dataBase64: uint8ToBase64(buf) });
      return Boolean(res?.ok);
    } catch {
      return false;
    }
  })();
  return smallNetLoadPromise;
}

export async function initXqWasmFromBytes(bytes: BufferSource): Promise<boolean> {
  if (instanceExports) return true;
  try {
    const { instance } = await WebAssembly.instantiate(bytes, xqWasmImports());
    return bindInstance(instance);
  } catch (err) {
    return recordInitFailure(err);
  }
}

export async function initXqWasm(url = '/xq_wasm.wasm'): Promise<boolean> {
  if (instanceExports) return true;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      if (typeof fetch !== 'function' || typeof WebAssembly === 'undefined') {
        return recordInitFailure('fetch or WebAssembly unavailable in current runtime');
      }
      if (typeof WebAssembly.instantiateStreaming === 'function') {
        try {
          const resp = await fetch(url);
          if (!resp.ok) {
            return recordInitFailure(`HTTP ${resp.status} fetching ${url}`);
          }
          const ct = resp.headers.get('content-type') || '';
          if (ct.includes('application/wasm')) {
            const { instance } = await WebAssembly.instantiateStreaming(resp, xqWasmImports());
            return bindInstance(instance);
          }
          const buf = await resp.arrayBuffer();
          return await initXqWasmFromBytes(buf);
        } catch {
          const resp = await fetch(url);
          if (!resp.ok) {
            return recordInitFailure(`HTTP ${resp.status} fetching ${url}`);
          }
          const buf = await resp.arrayBuffer();
          return await initXqWasmFromBytes(buf);
        }
      }
      const resp = await fetch(url);
      if (!resp.ok) {
        return recordInitFailure(`HTTP ${resp.status} fetching ${url}`);
      }
      const buf = await resp.arrayBuffer();
      return await initXqWasmFromBytes(buf);
    } catch (err) {
      return recordInitFailure(err);
    }
  })();
  return initPromise;
}

export function isXqWasmReady(): boolean {
  return instanceExports !== null;
}

export function invokeWasmRaw<T extends { ok?: boolean }>(
  op: string,
  payload: unknown,
): T | null {
  const exp = instanceExports;
  if (!exp) return null;

  const opBytes = encoder.encode(op);
  const reqBytes = encoder.encode(JSON.stringify(payload));
  const opPtr = exp.xq_wasm_alloc(opBytes.length);
  const reqPtr = exp.xq_wasm_alloc(reqBytes.length);

  try {
    // Re-read memory.buffer after every allocation in case memory grew.
    new Uint8Array(exp.memory.buffer, opPtr, opBytes.length).set(opBytes);
    new Uint8Array(exp.memory.buffer, reqPtr, reqBytes.length).set(reqBytes);

    const packed = exp.xq_wasm_call(
      opPtr,
      opBytes.length,
      reqPtr,
      reqBytes.length,
    );
    const outPtr = Number((packed >> 32n) & 0xffffffffn);
    const outLen = Number(packed & 0xffffffffn);
    try {
      const jsonStr = decoder.decode(
        new Uint8Array(exp.memory.buffer, outPtr, outLen),
      );
      const parsed = JSON.parse(jsonStr) as T;
      if (!parsed || parsed.ok !== true) return null;
      return parsed;
    } finally {
      exp.xq_wasm_dealloc(outPtr, outLen);
    }
  } catch {
    return null;
  } finally {
    exp.xq_wasm_dealloc(opPtr, opBytes.length);
    exp.xq_wasm_dealloc(reqPtr, reqBytes.length);
  }
}

export function wasmValidateSetup(fen: string): WasmValidateSetupResult | null {
  return invokeWasmRaw<WasmValidateSetupResult>('validate_setup', { fen });
}

export function wasmLegalMoves(fen: string): WasmLegalMovesResult | null {
  return invokeWasmRaw<WasmLegalMovesResult>('legal_moves', { fen });
}

export function wasmHasInsufficientMaterial(fen: string): boolean | null {
  const res = wasmLegalMoves(fen);
  return res ? res.insufficientMaterial : null;
}

export function wasmAdjudicateHistory(
  startFen: string,
  movesUci: string[],
): WasmAdjudicateResult | null {
  return invokeWasmRaw<WasmAdjudicateResult>('adjudicate_history', {
    startFen,
    movesUci,
  });
}

export function wasmFormatWxf(fen: string, uci: string): string | null {
  const res = invokeWasmRaw<{ ok: boolean; wxf: string }>('format_wxf', {
    fen,
    uci,
  });
  return res ? res.wxf : null;
}

export function wasmParseWxf(fen: string, token: string): string | null {
  const res = invokeWasmRaw<{ ok: boolean; uci: string }>('parse_wxf', {
    fen,
    token,
  });
  return res ? res.uci : null;
}

export function wasmPositionKeys(fen: string): WasmPositionKeysResult | null {
  return invokeWasmRaw<WasmPositionKeysResult>('position_keys', { fen });
}

export function wasmPgnParse(text: string): unknown | null {
  return invokeWasmRaw('pgn_parse', { text });
}

export function wasmPgnExport(payload: {
  moves: string[];
  result?: string;
  headers?: Record<string, string>;
}): string | null {
  const res = invokeWasmRaw<{ ok: boolean; pgn: string }>('pgn_export', payload);
  return res?.ok ? res.pgn : null;
}

export interface WasmEngineSearchResult {
  ok: boolean;
  bestmove: string;
  ponder?: string | null;
  scoreCp: number;
  wdl: [number, number, number];
  depth: number;
  nodes: number;
  pv: string[];
}

export interface WasmEngineOpeningResult {
  ok: boolean;
  openingNameZh: string | null;
  matchedPly?: number | null;
}

export interface WasmEngineLoadPackResult {
  ok: boolean;
  assetKind: 'nnue' | 'book' | 'tb' | string;
  version: number;
  keyId: number;
  plainLen: number;
}

export interface WasmEngineLoadAssetResult {
  ok: boolean;
  bytes: number;
}

export interface WasmEngineAdjudicate2020Result {
  ok: boolean;
  status: 'none' | 'draw' | 'perpetual_check' | 'perpetual_chase';
  violator?: 'red' | 'black' | null;
  isForbidden: boolean;
  isDraw: boolean;
}

export function wasmEngineSearch(opts: {
  fen: string;
  depth?: number;
  nodes?: number;
  limitStrength?: boolean;
  uciElo?: number;
}): WasmEngineSearchResult | null {
  return invokeWasmRaw<WasmEngineSearchResult>('engine_search', opts);
}

export function wasmEngineExplain<T = unknown>(
  fen: string,
): { ok: boolean; report: T } | null {
  return invokeWasmRaw<{ ok: boolean; report: T }>('engine_explain', { fen });
}

export function wasmEngineReviewMove<T = unknown>(opts: {
  fen: string;
  playedUci: string;
  depth?: number;
}): { ok: boolean; review: T } | null {
  return invokeWasmRaw<{ ok: boolean; review: T }>('engine_review_move', opts);
}

export function wasmEngineIdentifyOpening(opts: {
  fen?: string;
  startFen?: string;
  movesUci?: string[];
}): WasmEngineOpeningResult | null {
  return invokeWasmRaw<WasmEngineOpeningResult>('engine_identify_opening', opts);
}

export function wasmEngineLoadPack(opts: {
  bytes?: number[];
  dataBase64?: string;
  keyHex: string;
}): WasmEngineLoadPackResult | null {
  return invokeWasmRaw<WasmEngineLoadPackResult>('engine_load_pack', opts);
}

export function wasmEngineLoadTablebase(opts: {
  bytes?: number[];
  dataBase64?: string;
}): WasmEngineLoadAssetResult | null {
  return invokeWasmRaw<WasmEngineLoadAssetResult>('engine_load_tablebase', opts);
}

export function wasmEngineLoadNnue(opts: {
  bytes?: number[];
  dataBase64?: string;
}): WasmEngineLoadAssetResult | null {
  return invokeWasmRaw<WasmEngineLoadAssetResult>('engine_load_nnue', opts);
}

export function wasmEngineLoadBook(opts: {
  bytes?: number[];
  dataBase64?: string;
}): WasmEngineLoadAssetResult | null {
  return invokeWasmRaw<WasmEngineLoadAssetResult>('engine_load_book', opts);
}

export function wasmEngineAdjudicate2020(
  startFen: string,
  movesUci: string[],
): WasmEngineAdjudicate2020Result | null {
  return invokeWasmRaw<WasmEngineAdjudicate2020Result>('engine_adjudicate_2020', {
    startFen,
    movesUci,
  });
}
