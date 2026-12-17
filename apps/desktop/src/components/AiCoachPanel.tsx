import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  Copy,
  KeyRound,
  Loader2,
  Plug,
  RefreshCw,
  Send,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Wifi,
} from 'lucide-react';

import {
  buildMcpClientSnippet,
  buildPositionCacheKey,
  COACH_PROVIDER_PRESETS,
  COACH_REQUEST_CANCELLED,
  coachCancelRequest,
  coachClearApiKey,
  coachExplainGameReview,
  coachExplainPosition,
  coachGetConfig,
  coachMcpSetEnabled,
  coachSetConfig,
  coachTestConnection,
  onCoachStreamChunk,
  type CoachConfigDto,
  type CoachProviderId,
  type CoachStyle,
  type EngineCandidateInput,
  type MoveComparisonInput,
} from '../coachBridge';

export interface AiCoachPanelProps {
  currentFen: string;
  startFen: string;
  movesUci: string[];
  reviewStartFen?: string;
  reviewMovesUci?: string[];
  currentPly: number;
  openingNameZh?: string | null;
  redPlayer?: string;
  blackPlayer?: string;
  resultText?: string;
  candidates: EngineCandidateInput[];
  moveComparison: MoveComparisonInput | null;
  reviewJson?: string | null;
  hasCompletedReview: boolean;
  onMcpRunningChange?: (running: boolean) => void;
}

interface CachedCommentary {
  commentary: string;
  meta: string;
  ply: number;
  fen: string;
}

const MAX_SESSION_CACHE = 30;

const STYLE_OPTIONS: readonly { id: CoachStyle; label: string }[] = [
  { id: 'concise', label: '简洁要点' },
  { id: 'teaching', label: '棋理教学' },
  { id: 'commentary', label: '讲棋解说' },
];

export const AiCoachPanel: React.FC<AiCoachPanelProps> = ({
  currentFen,
  startFen,
  movesUci,
  reviewStartFen,
  reviewMovesUci,
  currentPly,
  openingNameZh,
  redPlayer,
  blackPlayer,
  resultText,
  candidates,
  moveComparison,
  reviewJson,
  hasCompletedReview,
  onMcpRunningChange,
}) => {
  const [config, setConfig] = useState<CoachConfigDto | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showMcp, setShowMcp] = useState(false);

  const [provider, setProvider] = useState<string>('deepseek');
  const [baseUrl, setBaseUrl] = useState<string>('https://api.deepseek.com/v1');
  const [model, setModel] = useState<string>('deepseek-chat');
  const [style, setStyle] = useState<CoachStyle>('teaching');
  const [apiKeyDraft, setApiKeyDraft] = useState<string>('');
  const [savingConfig, setSavingConfig] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const [question, setQuestion] = useState('');
  const [loadingMode, setLoadingMode] = useState<'position' | 'review' | null>(null);
  const [commentary, setCommentary] = useState<string | null>(null);
  const [commentaryMeta, setCommentaryMeta] = useState<string | null>(null);
  const [commentaryPly, setCommentaryPly] = useState<number | null>(null);
  const [commentaryFromCache, setCommentaryFromCache] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<'commentary' | 'mcp' | null>(null);
  const [mcpBusy, setMcpBusy] = useState(false);

  const activeRequestIdRef = useRef<string | null>(null);
  const cacheRef = useRef<Map<string, CachedCommentary>>(new Map());

  useEffect(() => {
    let active = true;
    coachGetConfig()
      .then((cfg) => {
        if (!active) return;
        setConfig(cfg);
        setProvider(cfg.provider);
        setBaseUrl(cfg.baseUrl);
        setModel(cfg.model);
        setStyle(cfg.style);
        onMcpRunningChange?.(cfg.mcpRunning);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [onMcpRunningChange]);

  // Subscribe once to real-time SSE token chunks pushed from Rust backend.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let mounted = true;
    onCoachStreamChunk((chunk) => {
      if (!mounted) return;
      if (chunk.requestId && chunk.requestId === activeRequestIdRef.current) {
        setCommentary((prev) => (prev ?? '') + chunk.delta);
      }
    })
      .then((fn) => {
        if (mounted) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
      unlisten?.();
    };
  }, []);

  const currentCacheKey = useMemo(
    () => buildPositionCacheKey(currentFen, style, question, candidates, moveComparison),
    [currentFen, style, question, candidates, moveComparison]
  );

  // Instant 0ms recall when revisiting a ply that was already explained in this session.
  useEffect(() => {
    if (loadingMode !== null) return;
    const hit = cacheRef.current.get(currentCacheKey);
    if (hit) {
      setCommentary(hit.commentary);
      setCommentaryMeta(hit.meta);
      setCommentaryPly(hit.ply);
      setCommentaryFromCache(true);
      setErrorMsg(null);
    }
  }, [currentCacheKey, loadingMode]);

  const putCache = (key: string, entry: CachedCommentary) => {
    const map = cacheRef.current;
    if (map.has(key)) map.delete(key);
    map.set(key, entry);
    if (map.size > MAX_SESSION_CACHE) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  };

  const quickPrompts = useMemo(() => {
    const list: Array<{ label: string; prompt: string }> = [];
    if (moveComparison?.quality && ['缓', '败', '疑'].includes(moveComparison.quality)) {
      list.push({
        label: `为什么是${moveComparison.quality}着？`,
        prompt: `为什么第 ${moveComparison.ply} 手被评为「${moveComparison.quality}」？和引擎推荐着法的核心区别是什么？`,
      });
    }
    list.push({ label: '攻防重点', prompt: '当前盘面双方最紧迫的攻防矛盾是什么？' });
    list.push({ label: '下一步计划', prompt: '轮到当前行棋方，接下来的中局/残局战略计划应该是什么？' });
    if (candidates.length >= 2) {
      list.push({ label: '对比前两变着', prompt: '对比引擎前两条候选主变的优劣与适用风格。' });
    }
    return list;
  }, [moveComparison, candidates.length]);

  const handleSelectPreset = (id: CoachProviderId) => {
    setProvider(id);
    setTestResult(null);
    const preset = COACH_PROVIDER_PRESETS.find((p) => p.id === id);
    if (preset && id !== 'custom') {
      setBaseUrl(preset.baseUrl);
      setModel(preset.defaultModel);
    }
  };

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    setErrorMsg(null);
    setTestResult(null);
    try {
      const updated = await coachSetConfig({
        provider,
        baseUrl,
        model,
        style,
        apiKey: apiKeyDraft.trim() ? apiKeyDraft.trim() : undefined,
      });
      setConfig(updated);
      setApiKeyDraft('');
      setShowSettings(false);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setSavingConfig(false);
    }
  };

  const handleTestConnection = async () => {
    setTestingConn(true);
    setTestResult(null);
    setErrorMsg(null);
    try {
      const resp = await coachTestConnection({
        baseUrl,
        model,
        apiKey: apiKeyDraft.trim() ? apiKeyDraft.trim() : undefined,
      });
      setTestResult({ ok: true, text: `${resp.message} · ${resp.model}` });
    } catch (e) {
      setTestResult({ ok: false, text: String(e) });
    } finally {
      setTestingConn(false);
    }
  };

  const handleClearKey = async () => {
    try {
      const updated = await coachClearApiKey();
      setConfig(updated);
      setTestResult(null);
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const handleCancel = async () => {
    const rid = activeRequestIdRef.current;
    activeRequestIdRef.current = null;
    setLoadingMode(null);
    await coachCancelRequest(rid ?? undefined);
  };

  const handleExplainPosition = async (opts?: { overrideQuestion?: string; bypassCache?: boolean }) => {
    const effectiveQuestion = (opts?.overrideQuestion ?? question).trim();
    const cacheKey = buildPositionCacheKey(
      currentFen,
      style,
      effectiveQuestion,
      candidates,
      moveComparison
    );

    if (!opts?.bypassCache) {
      const cached = cacheRef.current.get(cacheKey);
      if (cached) {
        setCommentary(cached.commentary);
        setCommentaryMeta(cached.meta);
        setCommentaryPly(cached.ply);
        setCommentaryFromCache(true);
        setErrorMsg(null);
        return;
      }
    }

    const requestId = `pos-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    activeRequestIdRef.current = requestId;
    setLoadingMode('position');
    setErrorMsg(null);
    setCommentary('');
    setCommentaryMeta(`第 ${currentPly} 手 · 正在流式生成讲解…`);
    setCommentaryPly(currentPly);
    setCommentaryFromCache(false);

    try {
      const resp = await coachExplainPosition({
        requestId,
        fen: currentFen,
        startFen,
        movesUci: movesUci.slice(0, currentPly),
        openingNameZh: openingNameZh ?? null,
        candidates,
        moveComparison,
        userQuestion: effectiveQuestion || null,
        style,
      });
      if (activeRequestIdRef.current !== requestId) return;
      const secs = (resp.elapsedMs / 1000).toFixed(1);
      const meta = `第 ${currentPly} 手 · ${resp.evidence.phaseZh} · ${resp.evidence.candidates.length} 条已验证主变 · ${resp.model} · ${secs}s`;
      setCommentary(resp.commentary);
      setCommentaryMeta(meta);
      setCommentaryPly(currentPly);
      setCommentaryFromCache(false);
      putCache(cacheKey, {
        commentary: resp.commentary,
        meta,
        ply: currentPly,
        fen: currentFen,
      });
    } catch (e) {
      if (activeRequestIdRef.current !== requestId) return;
      const msg = String(e);
      if (msg.includes(COACH_REQUEST_CANCELLED)) {
        setCommentaryMeta(`第 ${currentPly} 手 · 已停止生成`);
        return;
      }
      setErrorMsg(msg);
      if (msg.includes('API Key') || msg.includes('配置')) {
        setShowSettings(true);
      }
    } finally {
      if (activeRequestIdRef.current === requestId) {
        activeRequestIdRef.current = null;
        setLoadingMode(null);
      }
    }
  };

  const handleExplainReview = async () => {
    const requestId = `rev-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    activeRequestIdRef.current = requestId;
    setLoadingMode('review');
    setErrorMsg(null);
    setCommentary('');
    setCommentaryMeta('整盘复盘 · 正在流式生成总结…');
    setCommentaryPly(null);
    setCommentaryFromCache(false);

    try {
      const resp = await coachExplainGameReview({
        requestId,
        redPlayer: redPlayer ?? '红方',
        blackPlayer: blackPlayer ?? '黑方',
        result: resultText ?? '',
        openingNameZh: openingNameZh ?? null,
        startFen: reviewStartFen ?? startFen,
        movesUci: reviewMovesUci ?? movesUci,
        reviewJson: reviewJson ?? null,
        userQuestion: question.trim() ? question.trim() : null,
        style,
        maxTurningPoints: 5,
      });
      if (activeRequestIdRef.current !== requestId) return;
      const secs = (resp.elapsedMs / 1000).toFixed(1);
      setCommentary(resp.commentary);
      setCommentaryMeta(
        `整盘复盘 · ${resp.evidence.totalPlies} 手 · ${resp.evidence.turningPoints.length} 个关键转折点 · ${resp.model} · ${secs}s`
      );
    } catch (e) {
      if (activeRequestIdRef.current !== requestId) return;
      const msg = String(e);
      if (msg.includes(COACH_REQUEST_CANCELLED)) {
        setCommentaryMeta('整盘复盘 · 已停止生成');
        return;
      }
      setErrorMsg(msg);
      if (msg.includes('API Key') || msg.includes('配置')) {
        setShowSettings(true);
      }
    } finally {
      if (activeRequestIdRef.current === requestId) {
        activeRequestIdRef.current = null;
        setLoadingMode(null);
      }
    }
  };

  const handleToggleMcp = async () => {
    if (!config) return;
    setMcpBusy(true);
    setErrorMsg(null);
    try {
      const next = await coachMcpSetEnabled(!config.mcpEnabled, config.mcpPort);
      setConfig((prev) =>
        prev
          ? {
              ...prev,
              mcpEnabled: next.enabled,
              mcpRunning: next.running,
              mcpPort: next.port,
              mcpUrl: next.url,
            }
          : prev
      );
      onMcpRunningChange?.(next.running);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setMcpBusy(false);
    }
  };

  const handleCopy = (text: string, key: 'commentary' | 'mcp') => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {});
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600);
    }
  };

  const mcpUrl = config?.mcpUrl ?? 'http://127.0.0.1:19235/mcp';
  const isStalePly =
    loadingMode === null && commentaryPly !== null && commentaryPly !== currentPly;

  return (
    <div className="rounded-lg border xq-border xq-bg-subtle/60 p-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Bot className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
          <span className="text-xs font-semibold xq-text-primary truncate">AI 按需讲棋</span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--xq-accent-gold)]/12 text-[var(--xq-accent-gold)] shrink-0">
            规则+引擎防幻觉
          </span>
        </div>
        <button
          type="button"
          onClick={() => setShowSettings((v) => !v)}
          title="配置自带模型（BYOK / Ollama）与本地只读 MCP"
          className="px-2 py-1 rounded-md xq-btn-secondary text-[11px] flex items-center gap-1 cursor-pointer shrink-0"
        >
          <Settings2 className="w-3 h-3" />
          <span>{showSettings ? '收起设置' : '模型设置'}</span>
        </button>
      </div>

      {showSettings && (
        <div className="rounded-md border xq-border xq-bg-surface p-2.5 space-y-2 text-[11px]">
          <div className="flex flex-wrap gap-1">
            {COACH_PROVIDER_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => handleSelectPreset(p.id)}
                className={`px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                  provider === p.id
                    ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/15 xq-text-primary font-medium'
                    : 'xq-border xq-text-secondary hover:xq-text-primary'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-1.5">
            <label className="space-y-0.5">
              <span className="xq-text-muted block">接口地址（OpenAI 兼容 Base URL）</span>
              <input
                type="text"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.deepseek.com/v1"
                className="w-full px-2 py-1 rounded border xq-border xq-bg-subtle xq-text-primary text-[11px]"
              />
            </label>

            <label className="space-y-0.5">
              <span className="xq-text-muted block">模型名称</span>
              <input
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="deepseek-chat / qwen-plus / qwen2.5:7b"
                className="w-full px-2 py-1 rounded border xq-border xq-bg-subtle xq-text-primary text-[11px]"
              />
            </label>

            <label className="space-y-0.5">
              <div className="flex items-center justify-between">
                <span className="xq-text-muted flex items-center gap-1">
                  <KeyRound className="w-3 h-3" />
                  API Key（存系统钥匙串，本地 Ollama 可留空）
                </span>
                {config?.hasApiKey && (
                  <button
                    type="button"
                    onClick={handleClearKey}
                    className="text-[10px] text-[var(--xq-accent-crimson)] hover:underline flex items-center gap-0.5 cursor-pointer"
                  >
                    <Trash2 className="w-2.5 h-2.5" />
                    清除已存密钥
                  </button>
                )}
              </div>
              <input
                type="password"
                value={apiKeyDraft}
                onChange={(e) => setApiKeyDraft(e.target.value)}
                placeholder={config?.hasApiKey ? '已安全保存（留空则保持不变）' : 'sk-...'}
                className="w-full px-2 py-1 rounded border xq-border xq-bg-subtle xq-text-primary text-[11px]"
              />
            </label>
          </div>

          <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
            <div className="flex items-center gap-1">
              {STYLE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStyle(opt.id)}
                  className={`px-2 py-0.5 rounded border text-[10px] cursor-pointer ${
                    style === opt.id
                      ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/15 xq-text-primary'
                      : 'xq-border xq-text-muted'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={testingConn}
                onClick={handleTestConnection}
                className="px-2 py-1 rounded-md xq-btn-secondary text-[11px] flex items-center gap-1 cursor-pointer"
              >
                {testingConn ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Wifi className="w-3 h-3" />
                )}
                <span>{testingConn ? '测试中…' : '测试连接'}</span>
              </button>
              <button
                type="button"
                disabled={savingConfig}
                onClick={handleSaveConfig}
                className="px-2.5 py-1 rounded-md xq-btn-primary text-[11px] cursor-pointer"
              >
                {savingConfig ? '保存中…' : '保存设置'}
              </button>
            </div>
          </div>

          {testResult && (
            <div
              className={`rounded px-2 py-1 text-[10px] ${
                testResult.ok
                  ? 'bg-[var(--xq-accent-jade)]/12 text-[var(--xq-accent-jade)]'
                  : 'bg-[var(--xq-accent-crimson)]/12 text-[var(--xq-accent-crimson)]'
              }`}
            >
              {testResult.text}
            </div>
          )}

          <div className="pt-2 border-t xq-border space-y-1.5">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setShowMcp((v) => !v)}
                className="flex items-center gap-1 xq-text-secondary hover:xq-text-primary cursor-pointer"
              >
                <Plug className="w-3 h-3 text-[var(--xq-accent-jade)]" />
                <span>高级 · 本地只读 MCP 外部接入</span>
              </button>
              <button
                type="button"
                disabled={mcpBusy}
                onClick={handleToggleMcp}
                className={`px-2 py-0.5 rounded text-[10px] border cursor-pointer ${
                  config?.mcpRunning
                    ? 'border-[var(--xq-accent-jade)] bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]'
                    : 'xq-border xq-text-muted'
                }`}
              >
                {mcpBusy ? '切换中…' : config?.mcpRunning ? '已开启（只读）' : '已关闭'}
              </button>
            </div>
            {showMcp && (
              <div className="space-y-1.5 text-[10px] xq-text-muted">
                <p>
                  仅监听本机 <code className="xq-text-primary">{mcpUrl}</code>，供 Claude Desktop /
                  Cursor / Cherry Studio 只读查询实时局面、规则校验变着与棋谱库（不含落子控制）。
                </p>
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate font-mono-tabular xq-text-secondary">{mcpUrl}</span>
                  <button
                    type="button"
                    onClick={() => handleCopy(buildMcpClientSnippet(mcpUrl), 'mcp')}
                    className="px-1.5 py-0.5 rounded xq-btn-secondary flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    {copiedKey === 'mcp' ? (
                      <>
                        <Check className="w-2.5 h-2.5 text-[var(--xq-accent-jade)]" />
                        已复制配置
                      </>
                    ) : (
                      <>
                        <Copy className="w-2.5 h-2.5" />
                        复制 MCP 配置
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-1">
        {quickPrompts.map((qp) => (
          <button
            key={qp.label}
            type="button"
            disabled={loadingMode !== null}
            onClick={() => {
              setQuestion(qp.prompt);
              void handleExplainPosition({ overrideQuestion: qp.prompt });
            }}
            className="px-2 py-0.5 rounded-full border xq-border xq-bg-surface text-[10px] xq-text-secondary hover:xq-text-primary hover:border-[var(--xq-accent-gold)]/60 cursor-pointer disabled:opacity-45"
          >
            {qp.label}
          </button>
        ))}
      </div>

      <div className="flex items-center gap-1.5">
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !loadingMode) {
              void handleExplainPosition();
            }
          }}
          placeholder="可选追问，例如：为什么这步被判缓手？"
          className="flex-1 min-w-0 px-2 py-1 rounded-md border xq-border xq-bg-surface xq-text-primary text-[11px]"
        />
        {loadingMode !== null ? (
          <button
            type="button"
            onClick={handleCancel}
            className="px-2.5 py-1 rounded-md border border-[var(--xq-accent-crimson)]/50 bg-[var(--xq-accent-crimson)]/12 text-[var(--xq-accent-crimson)] text-[11px] flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Square className="w-3 h-3 fill-current" />
            <span>停止</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void handleExplainPosition()}
            className="px-2.5 py-1 rounded-md xq-btn-primary text-[11px] flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Send className="w-3 h-3" />
            <span>讲当前局面</span>
          </button>
        )}
        <button
          type="button"
          disabled={loadingMode !== null || !hasCompletedReview}
          title={hasCompletedReview ? '基于关键转折点生成整盘 AI 复盘总结' : '请先完成引擎整盘复盘'}
          onClick={handleExplainReview}
          className={`px-2 py-1 rounded-md text-[11px] flex items-center gap-1 whitespace-nowrap ${
            hasCompletedReview && loadingMode === null
              ? 'xq-btn-secondary cursor-pointer'
              : 'xq-btn-secondary opacity-45 cursor-not-allowed'
          }`}
        >
          {loadingMode === 'review' ? (
            <Loader2 className="w-3 h-3 animate-spin" />
          ) : (
            <Sparkles className="w-3 h-3 text-[var(--xq-accent-gold)]" />
          )}
          <span>整盘总结</span>
        </button>
      </div>

      {candidates.length === 0 && (
        <div className="text-[10px] xq-text-muted">
          提示：当前未附带引擎主变，开启上方实时分析可获得更深入的战术变着讲解。
        </div>
      )}

      {errorMsg && (
        <div className="rounded-md border border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/10 px-2 py-1.5 text-[11px] text-[var(--xq-accent-crimson)]">
          {errorMsg}
        </div>
      )}

      {(commentary !== null || loadingMode !== null) && (
        <div className="rounded-md border xq-border xq-bg-surface p-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[10px] xq-text-muted">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="truncate">{commentaryMeta}</span>
              {commentaryFromCache && !isStalePly && (
                <span className="px-1 py-0.2 rounded bg-[var(--xq-accent-jade)]/12 text-[var(--xq-accent-jade)] shrink-0">
                  已缓存
                </span>
              )}
              {isStalePly && (
                <span className="px-1 py-0.2 rounded bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] shrink-0">
                  对应第 {commentaryPly} 手
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {loadingMode === null && commentaryPly !== null && (
                <button
                  type="button"
                  onClick={() => void handleExplainPosition({ bypassCache: true })}
                  title="忽略缓存重新生成当前局面讲解"
                  className="flex items-center gap-0.5 hover:xq-text-primary cursor-pointer"
                >
                  <RefreshCw className="w-2.5 h-2.5" />
                  <span>重讲</span>
                </button>
              )}
              {commentary && (
                <button
                  type="button"
                  onClick={() => handleCopy(commentary, 'commentary')}
                  className="flex items-center gap-0.5 hover:xq-text-primary cursor-pointer"
                >
                  {copiedKey === 'commentary' ? (
                    <>
                      <Check className="w-3 h-3 text-[var(--xq-accent-jade)]" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>复制</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
          <div className="text-xs xq-text-primary leading-relaxed whitespace-pre-wrap">
            {commentary || (loadingMode !== null ? '正在连接模型…' : '')}
            {loadingMode !== null && (
              <span className="inline-block w-1.5 h-3.5 ml-0.5 align-middle bg-[var(--xq-accent-gold)] animate-pulse" />
            )}
          </div>
        </div>
      )}
    </div>
  );
};
