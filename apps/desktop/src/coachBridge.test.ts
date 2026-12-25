import { describe, expect, it } from 'vitest';
import { canUseAiCoach, canUseLiveBroadcast, type CloudAccountStatus } from './cloudBridge';

import {
  buildMcpClientSnippet,
  buildPositionCacheKey,
  buildReviewCacheKey,
  classifyCoachModel,
  COACH_PROVIDER_PRESETS,
  coachGetConfig,
  BROADCAST_TARGET_PRESETS,
  coachBroadcastSetConfig,
  coachSetConfig,
  evaluateLiveNarrationTrigger,
  formatCoachCommentaryForNote,
  isCoachConfigured,
  moveRecordToComparison,
  subscribeCoachConfigChanged,
  multiPvToCoachCandidates,
  pickAutoSelectedModel,
  tokenizeCoachInlineText,
} from './coachBridge';
import type { MoveRecord, MultiPVLine } from './types/xiangqi';

describe('coachBridge helpers', () => {
  it('converts MultiPVLine entries to red-cp EngineCandidateInput with UCI moves', () => {
    const lines: MultiPVLine[] = [
      {
        multipv: 1,
        depth: 18,
        scoreCp: 0.35,
        nps: 1200,
        hashfull: 120,
        pvMoves: ['炮二平五', '马8进7'],
        pvSteps: [
          { from: { row: 7, col: 7 }, to: { row: 7, col: 4 }, notation: '炮二平五' },
          { from: { row: 0, col: 7 }, to: { row: 2, col: 6 }, notation: '马8进7' },
        ],
        firstMove: { from: { row: 7, col: 7 }, to: { row: 7, col: 4 }, notation: '炮二平五' },
        summaryText: '炮二平五 马8进7',
      },
    ];

    const out = multiPvToCoachCandidates(lines);
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual({
      multipv: 1,
      depth: 18,
      redCp: 35,
      mate: null,
      pvUci: ['h2e2', 'h9g7'],
    });
  });

  it('builds MoveComparisonInput for reviewed moves with best alternative', () => {
    const moves: MoveRecord[] = [
      {
        ply: 1,
        piece: { id: 'rc1', camp: 'red', type: 'cannon', row: 7, col: 4 },
        from: { row: 7, col: 7 },
        to: { row: 7, col: 4 },
        notation: '炮二平五',
        evalScore: 0.3,
        quality: '优',
        piecesSnapshot: [],
      },
      {
        ply: 2,
        piece: { id: 'br1', camp: 'black', type: 'chariot', row: 1, col: 0 },
        from: { row: 0, col: 0 },
        to: { row: 1, col: 0 },
        notation: '车1进1',
        evalScore: 2.4,
        quality: '败',
        bestAlternative: '马8进7',
        bestFrom: { row: 0, col: 7 },
        bestTo: { row: 2, col: 6 },
        piecesSnapshot: [],
      },
    ];

    const cmp = moveRecordToComparison(moves, 2);
    expect(cmp).toEqual({
      ply: 2,
      playedUci: 'a9a8',
      bestUci: 'h9g7',
      quality: '败',
      lossCp: 210,
      preRedCp: 30,
      postRedCp: 240,
    });

    const cmpWithAnn = moveRecordToComparison(moves, 2, [{ ply: 2, lossCp: 265 }]);
    expect(cmpWithAnn?.lossCp).toBe(265);
  });

  it('builds deterministic position cache keys that invalidate on style, question, or PV change', () => {
    const fen = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';
    const c1 = [{ multipv: 1, depth: 16, redCp: 35, mate: null, pvUci: ['h2e2'] }];
    const c2 = [{ multipv: 1, depth: 18, redCp: 35, mate: null, pvUci: ['h2e2'] }];
    const c3 = [{ multipv: 1, depth: 18, redCp: 45, mate: null, pvUci: ['b2e2'] }];

    const k1 = buildPositionCacheKey(fen, 'teaching', '', c1, null);
    const k2 = buildPositionCacheKey(fen, 'teaching', '  ', c2, null);
    const k3 = buildPositionCacheKey(fen, 'concise', '', c1, null);
    const k4 = buildPositionCacheKey(fen, 'teaching', '', c3, null);

    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).not.toBe(k4);
  });

  it('includes DeepSeek, Qwen, and Ollama presets and valid MCP client snippet', async () => {
    const ids = COACH_PROVIDER_PRESETS.map((p) => p.id);
    expect(ids).toContain('deepseek');
    expect(ids).toContain('qwen');
    expect(ids).toContain('ollama');

    const snippet = buildMcpClientSnippet('http://127.0.0.1:19235/mcp');
    const parsed = JSON.parse(snippet);
    expect(parsed.mcpServers.xiangqix.args).toEqual(['--url', 'http://127.0.0.1:19235/mcp']);

    const fallback = await coachGetConfig();
    expect(fallback.mcpEnabled).toBe(false);
    expect(fallback.mcpPort).toBe(19235);
  });

  it('evaluates readiness with isCoachConfigured and notifies subscribers on config save', async () => {
    const base = await coachGetConfig();
    expect(isCoachConfigured(null)).toBe(false);
    expect(isCoachConfigured({ ...base, provider: 'deepseek', hasApiKey: false })).toBe(true);
    expect(isCoachConfigured({ ...base, provider: 'deepseek', hasApiKey: true })).toBe(true);
    expect(
      isCoachConfigured({
        ...base,
        provider: 'ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'qwen2.5:7b',
        hasApiKey: false,
      }),
    ).toBe(true);

    let notifiedModel: string | null = null;
    const unsub = subscribeCoachConfigChanged((cfg) => {
      notifiedModel = cfg.model;
    });
    await coachSetConfig({ provider: 'deepseek', model: 'deepseek-reasoner', apiKey: 'sk-test' });
    unsub();
    expect(notifiedModel).toBe('deepseek-reasoner');
  });

  it('evaluates live narration trigger gating for every-move vs key-moments modes', async () => {
    expect(BROADCAST_TARGET_PRESETS.map((p) => p.id)).toEqual([
      'local-stream-only',
      'live-talking',
      'generic-webhook',
    ]);

    expect(
      evaluateLiveNarrationTrigger({
        triggerMode: 'every-move',
        minEvalDeltaCp: 100,
        ply: 0,
        evalDeltaCp: 0,
        topMate: null,
        openingChanged: false,
      }),
    ).toEqual({ shouldNarrate: false, urgent: false });

    expect(
      evaluateLiveNarrationTrigger({
        triggerMode: 'key-moments',
        minEvalDeltaCp: 100,
        ply: 12,
        evalDeltaCp: 35,
        topMate: null,
        moveQuality: '好',
        openingChanged: false,
      }),
    ).toEqual({ shouldNarrate: false, urgent: false });

    expect(
      evaluateLiveNarrationTrigger({
        triggerMode: 'key-moments',
        minEvalDeltaCp: 100,
        ply: 14,
        evalDeltaCp: -190,
        topMate: null,
        moveQuality: '败',
        openingChanged: false,
      }),
    ).toEqual({ shouldNarrate: true, urgent: true });

    const updated = await coachBroadcastSetConfig({ enabled: true, safetyMode: 'self-play-safe' });
    expect(updated.broadcast.enabled).toBe(true);
    expect(updated.broadcast.safetyMode).toBe('self-play-safe');
  });

  it('classifies reasoning models and tiny local models with actionable advisories', () => {
    expect(classifyCoachModel('deepseek-chat')).toBeNull();
    expect(classifyCoachModel('qwen-plus')).toBeNull();
    expect(classifyCoachModel('qwen2.5:7b')).toBeNull();
    expect(classifyCoachModel('gpt-4o-mini')).toBeNull();

    expect(classifyCoachModel('deepseek-reasoner')?.kind).toBe('reasoning');
    expect(classifyCoachModel('deepseek-r1:14b')?.kind).toBe('reasoning');
    expect(classifyCoachModel('qwq-32b')?.kind).toBe('reasoning');
    expect(classifyCoachModel('o3-mini')?.kind).toBe('reasoning');

    expect(classifyCoachModel('qwen2.5:1.5b')?.kind).toBe('too-small');
    expect(classifyCoachModel('llama3.2:3b')?.kind).toBe('too-small');
  });

  it('auto-selects recommended model when empty or unavailable, while preserving valid user choice', () => {
    const fetched = {
      models: [
        { id: 'deepseek-chat', recommended: true, tag: '推荐' },
        { id: 'deepseek-reasoner', recommended: false, tag: '推理偏慢' },
      ],
      recommendedModel: 'deepseek-chat',
      source: 'openai-models',
    };

    expect(pickAutoSelectedModel('', fetched)).toEqual({
      model: 'deepseek-chat',
      autoSelected: true,
    });
    expect(pickAutoSelectedModel('non-existent-model', fetched)).toEqual({
      model: 'deepseek-chat',
      autoSelected: true,
    });
    expect(pickAutoSelectedModel('deepseek-reasoner', fetched)).toEqual({
      model: 'deepseek-reasoner',
      autoSelected: false,
    });
    expect(pickAutoSelectedModel('DEEPSEEK-REASONER', fetched)).toEqual({
      model: 'DEEPSEEK-REASONER',
      autoSelected: false,
    });
    expect(
      pickAutoSelectedModel('', {
        models: [{ id: 'qwen2.5:7b', recommended: false, tag: null }],
        recommendedModel: null,
        source: 'ollama-tags',
      }),
    ).toEqual({
      model: 'qwen2.5:7b',
      autoSelected: true,
    });
    expect(
      pickAutoSelectedModel('custom-model', {
        models: [],
        recommendedModel: null,
        source: 'openai-models',
      }),
    ).toEqual({
      model: 'custom-model',
      autoSelected: false,
    });
  });
});

describe('membership entitlement gating for AI coach and live broadcast', () => {
  const makeStatus = (
    signedIn: boolean,
    planCode: string,
    features?: Partial<NonNullable<CloudAccountStatus['entitlements']>['features']>,
  ): CloudAccountStatus => ({
    signedIn,
    apiBase: 'https://api.example.com',
    deviceId: 'dev-1',
    platform: 'macos',
    deviceName: 'Mac',
    user: null,
    entitlements: {
      planCode,
      planName: planCode,
      features: {
        maxSyncedGames: 200,
        maxDevices: 3,
        syncReview: false,
        cloudBookChannel: 'free',
        visionDaily: 5,
        snapshotDays: 0,
        linkAutoPlay: false,
        ...features,
      },
      usage: { syncedGames: 0, activeDevices: 1, visionUsedToday: 0 },
    },
    serverMeta: null,
    syncCursor: 0,
    lastSyncAt: null,
    dirtyCount: 0,
    localLibraryCount: 0,
    syncing: false,
    lastError: null,
  });

  it('blocks signed-out accounts from AI coach and live broadcast, allows signed-in free AI coach entry only', () => {
    expect(canUseAiCoach(null)).toBe(false);
    expect(canUseLiveBroadcast(null)).toBe(false);
    expect(canUseAiCoach(makeStatus(false, 'pro_yearly', { linkAutoPlay: true }))).toBe(false);
    expect(canUseLiveBroadcast(makeStatus(false, 'pro_yearly', { linkAutoPlay: true }))).toBe(false);
    // Signed-in free accounts can access AI Coach (BYOK unlimited + Cloud daily quota),
    // but remain blocked from live broadcast.
    expect(canUseAiCoach(makeStatus(true, 'free'))).toBe(true);
    expect(canUseLiveBroadcast(makeStatus(true, 'free'))).toBe(false);
  });

  it('unlocks AI coach for monthly Pro while restricting live broadcast to Annual/Lifetime', () => {
    const monthly = makeStatus(true, 'pro_monthly', { linkAutoPlay: false });
    expect(canUseAiCoach(monthly)).toBe(true);
    expect(canUseLiveBroadcast(monthly)).toBe(false);

    const annual = makeStatus(true, 'pro_yearly', { linkAutoPlay: true });
    expect(canUseAiCoach(annual)).toBe(true);
    expect(canUseLiveBroadcast(annual)).toBe(true);
  });

  it('honors explicit server feature flags when provided', () => {
    const custom = makeStatus(true, 'free', { aiCoach: true, liveBroadcast: true });
    expect(canUseAiCoach(custom)).toBe(true);
    expect(canUseLiveBroadcast(custom)).toBe(true);

    const revoked = makeStatus(true, 'pro_yearly', {
      linkAutoPlay: true,
      aiCoach: false,
      liveBroadcast: false,
    });
    expect(canUseAiCoach(revoked)).toBe(false);
    expect(canUseLiveBroadcast(revoked)).toBe(false);
  });
});

describe('coach UI note & inline link helpers', () => {
  it('builds stable distinct review cache keys across styles and questions', () => {
    const k1 = buildReviewCacheKey('start', ['h2e2', 'h9g7'], '{"ok":1}', 'teaching', '');
    const k2 = buildReviewCacheKey('start', ['h2e2', 'h9g7'], '{"ok":1}', 'concise', '');
    const k3 = buildReviewCacheKey('start', ['h2e2', 'h9g7'], '{"ok":1}', 'teaching', '转折点？');
    expect(k1).not.toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).toBe(buildReviewCacheKey('start', ['h2e2', 'h9g7'], '{"ok":1}', 'teaching', ''));
  });

  it('strips Markdown headings/bold/bullets when formatting commentary for PGN move notes', () => {
    const md = '### 局势判断\n- 红方 **炮二平五** 抢占先手。\n* 推荐后续 `马二进三` 护中兵。';
    const note = formatCoachCommentaryForNote(md);
    expect(note).toBe('局势判断 红方 炮二平五 抢占先手。 推荐后续 马二进三 护中兵。');
    expect(note).not.toContain('**');
    expect(note).not.toContain('###');
  });

  it('tokenizes in-range 第N手 ply links and hoverable legal Chinese moves cleanly', () => {
    const tokens = tokenizeCoachInlineText('第 12 手实战失误，建议走车二进六；第 99 手越界不跳转。', {
      maxPly: 20,
      moveNotations: new Set(['车二进六', '马8进7']),
    });
    expect(tokens).toEqual([
      { kind: 'ply', text: '第 12 手', ply: 12 },
      { kind: 'text', text: '实战失误，建议走' },
      { kind: 'move', text: '车二进六', notation: '车二进六' },
      { kind: 'text', text: '；' },
      { kind: 'text', text: '第 99 手' },
      { kind: 'text', text: '越界不跳转。' },
    ]);
  });
});
