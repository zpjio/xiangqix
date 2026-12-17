import React, { useEffect, useState } from 'react';
import {
  Bot,
  Check,
  Copy,
  KeyRound,
  Loader2,
  Plug,
  Send,
  Settings2,
  Sparkles,
  Trash2,
} from 'lucide-react';

import {
  buildMcpClientSnippet,
  COACH_PROVIDER_PRESETS,
  coachClearApiKey,
  coachExplainGameReview,
  coachExplainPosition,
  coachGetConfig,
  coachMcpSetEnabled,
  coachSetConfig,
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
}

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

  const [question, setQuestion] = useState('');
  const [loadingMode, setLoadingMode] = useState<'position' | 'review' | null>(null);
  const [commentary, setCommentary] = useState<string | null>(null);
  const [commentaryMeta, setCommentaryMeta] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<'commentary' | 'mcp' | null>(null);
  const [mcpBusy, setMcpBusy] = useState(false);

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
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleSelectPreset = (id: CoachProviderId) => {
    setProvider(id);
    const preset = COACH_PROVIDER_PRESETS.find((p) => p.id === id);
    if (preset && id !== 'custom') {
      setBaseUrl(preset.baseUrl);
      setModel(preset.defaultModel);
    }
  };

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    setErrorMsg(null);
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

  const handleClearKey = async () => {
    try {
      const updated = await coachClearApiKey();
      setConfig(updated);
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const handleExplainPosition = async () => {
    setLoadingMode('position');
    setErrorMsg(null);
    try {
      const resp = await coachExplainPosition({
        fen: currentFen,
        startFen,
        movesUci: movesUci.slice(0, currentPly),
        openingNameZh: openingNameZh ?? null,
        candidates,
        moveComparison,
        userQuestion: question.trim() ? question.trim() : null,
        style,
      });
      setCommentary(resp.commentary);
      setCommentaryMeta(
        `第 ${currentPly} 手 · ${resp.evidence.phaseZh} · ${resp.evidence.candidates.length} 条已验证主变 · ${resp.model}`
      );
    } catch (e) {
      const msg = String(e);
      setErrorMsg(msg);
      if (msg.includes('API Key') || msg.includes('配置')) {
        setShowSettings(true);
      }
    } finally {
      setLoadingMode(null);
    }
  };

  const handleExplainReview = async () => {
    setLoadingMode('review');
    setErrorMsg(null);
    try {
      const resp = await coachExplainGameReview({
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
      setCommentary(resp.commentary);
      setCommentaryMeta(
        `整盘复盘 · ${resp.evidence.totalPlies} 手 · ${resp.evidence.turningPoints.length} 个关键转折点 · ${resp.model}`
      );
    } catch (e) {
      const msg = String(e);
      setErrorMsg(msg);
      if (msg.includes('API Key') || msg.includes('配置')) {
        setShowSettings(true);
      }
    } finally {
      setLoadingMode(null);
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

          <div className="flex items-center justify-between gap-2 pt-1">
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
            <button
              type="button"
              disabled={savingConfig}
              onClick={handleSaveConfig}
              className="px-2.5 py-1 rounded-md xq-btn-primary text-[11px] cursor-pointer"
            >
              {savingConfig ? '保存中…' : '保存设置'}
            </button>
          </div>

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
        <button
          type="button"
          disabled={loadingMode !== null}
          onClick={handleExplainPosition}
          className="px-2.5 py-1 rounded-md xq-btn-primary text-[11px] flex items-center gap-1 cursor-pointer whitespace-nowrap"
        >
          {loadingMode === 'position' ? (
            <Loader2 className="w-3 h-3 animate-spin" />
          ) : (
            <Send className="w-3 h-3" />
          )}
          <span>讲当前局面</span>
        </button>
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

      {errorMsg && (
        <div className="rounded-md border border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/10 px-2 py-1.5 text-[11px] text-[var(--xq-accent-crimson)]">
          {errorMsg}
        </div>
      )}

      {commentary && (
        <div className="rounded-md border xq-border xq-bg-surface p-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[10px] xq-text-muted">
            <span className="truncate">{commentaryMeta}</span>
            <button
              type="button"
              onClick={() => handleCopy(commentary, 'commentary')}
              className="flex items-center gap-0.5 hover:xq-text-primary cursor-pointer shrink-0"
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
          </div>
          <div className="text-xs xq-text-primary leading-relaxed whitespace-pre-wrap">
            {commentary}
          </div>
        </div>
      )}
    </div>
  );
};
