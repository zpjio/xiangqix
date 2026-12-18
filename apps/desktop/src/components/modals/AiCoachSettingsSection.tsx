import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plug,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import {
  buildMcpClientSnippet,
  classifyCoachModel,
  COACH_PROVIDER_PRESETS,
  coachClearApiKey,
  coachGetConfig,
  coachListModels,
  coachMcpSetEnabled,
  coachSetConfig,
  coachTestConnection,
  getCoachProviderPreset,
  isCoachConfigured,
  pickAutoSelectedModel,
  type CoachConfigDto,
  type CoachModelOption,
  type CoachProviderId,
  type CoachStyle,
} from '../../coachBridge';
import { AiCoachBroadcastSettingsCard } from './AiCoachBroadcastSettingsCard';

const STYLE_CARDS: readonly { id: CoachStyle; label: string; desc: string }[] = [
  { id: 'concise', label: '简洁要点', desc: '结论先行、3 条以内要点，适合快速拆棋' },
  { id: 'teaching', label: '棋理教学', desc: '讲清为什么好/为什么亏，兼顾中残局计划' },
  { id: 'commentary', label: '讲棋解说', desc: '接近大师直播风格，生动拆解攻防脉络' },
];

export const AiCoachSettingsSection: React.FC = () => {
  const [config, setConfig] = useState<CoachConfigDto | null>(null);
  const [loading, setLoading] = useState(true);

  const [provider, setProvider] = useState<string>('deepseek');
  const [baseUrl, setBaseUrl] = useState<string>('https://api.deepseek.com/v1');
  const [model, setModel] = useState<string>('deepseek-chat');
  const [style, setStyle] = useState<CoachStyle>('teaching');
  const [apiKeyDraft, setApiKeyDraft] = useState<string>('');
  const [showApiKey, setShowApiKey] = useState(false);

  const [mcpPortDraft, setMcpPortDraft] = useState<string>('19235');
  const [showMcpJson, setShowMcpJson] = useState(false);

  const [saving, setSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; slow?: boolean; text: string } | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [availableModels, setAvailableModels] = useState<CoachModelOption[]>([]);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelFilter, setModelFilter] = useState('');
  const [fetchModelsNotice, setFetchModelsNotice] = useState<string | null>(null);
  const [fetchModelsError, setFetchModelsError] = useState<string | null>(null);

  const [mcpBusy, setMcpBusy] = useState(false);
  const [copiedMcp, setCopiedMcp] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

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
        setMcpPortDraft(String(cfg.mcpPort));
      })
      .catch((e) => {
        if (active) setErrorMsg(String(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const currentPreset = getCoachProviderPreset(provider);
  const configured = isCoachConfigured(config);
  const modelAdvisory = classifyCoachModel(model);

  const hasUnsavedChanges =
    config != null &&
    (provider !== config.provider ||
      baseUrl.trim() !== config.baseUrl.trim() ||
      model.trim() !== config.model.trim() ||
      style !== config.style ||
      apiKeyDraft.trim().length > 0);

  const handleFetchModels = async (opts?: {
    overrideBaseUrl?: string;
    currentModel?: string;
    silent?: boolean;
  }) => {
    const targetUrl = (opts?.overrideBaseUrl ?? baseUrl).trim();
    if (!targetUrl) {
      if (!opts?.silent) {
        setFetchModelsError('请先填写接口地址 (Base URL) 再拉取可用模型');
      }
      return;
    }
    setFetchingModels(true);
    setFetchModelsError(null);
    setFetchModelsNotice(null);
    try {
      const resp = await coachListModels({
        baseUrl: targetUrl,
        apiKey: apiKeyDraft.trim() ? apiKeyDraft.trim() : undefined,
      });
      setAvailableModels(resp.models);
      setModelFilter('');
      const picked = pickAutoSelectedModel(opts?.currentModel ?? model, resp);
      if (picked.autoSelected && picked.model) {
        setModel(picked.model);
        setTestResult(null);
        setFetchModelsNotice(
          `已获取 ${resp.models.length} 个可用模型，已自动选中推荐模型：${picked.model}`,
        );
      } else {
        setFetchModelsNotice(`已获取 ${resp.models.length} 个可用模型，点击下方列表即可切换`);
      }
      if (!opts?.silent || resp.models.length > 1) {
        setModelPickerOpen(!opts?.silent);
      }
    } catch (e) {
      if (!opts?.silent) {
        setFetchModelsError(String(e));
      }
    } finally {
      setFetchingModels(false);
    }
  };

  const handleSelectProvider = (id: CoachProviderId) => {
    setProvider(id);
    setTestResult(null);
    setSaveNotice(null);
    setErrorMsg(null);
    setAvailableModels([]);
    setModelPickerOpen(false);
    setModelFilter('');
    setFetchModelsNotice(null);
    setFetchModelsError(null);
    const preset = getCoachProviderPreset(id);
    if (preset && id !== 'custom') {
      setBaseUrl(preset.baseUrl);
      setModel(preset.defaultModel);
      if (id === 'ollama') {
        void handleFetchModels({
          overrideBaseUrl: preset.baseUrl,
          currentModel: preset.defaultModel,
          silent: true,
        });
      }
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setErrorMsg(null);
    setSaveNotice(null);
    setTestResult(null);
    try {
      const parsedPort = Number.parseInt(mcpPortDraft, 10);
      const validPort =
        Number.isFinite(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535
          ? parsedPort
          : undefined;
      const updated = await coachSetConfig({
        provider,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        style,
        apiKey: apiKeyDraft.trim() ? apiKeyDraft.trim() : undefined,
        mcpPort: validPort,
      });
      setConfig(updated);
      setApiKeyDraft('');
      setMcpPortDraft(String(updated.mcpPort));
      setSaveNotice('已保存并即时生效');
      window.setTimeout(() => setSaveNotice(null), 2600);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    setErrorMsg(null);
    try {
      const resp = await coachTestConnection({
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey: apiKeyDraft.trim() ? apiKeyDraft.trim() : undefined,
      });
      setTestResult({
        ok: true,
        slow: resp.speedTier === 'slow',
        text: `${resp.message} · ${resp.model}`,
      });
    } catch (e) {
      setTestResult({ ok: false, text: String(e) });
    } finally {
      setTesting(false);
    }
  };

  const handleClearKey = async () => {
    setErrorMsg(null);
    setTestResult(null);
    try {
      const updated = await coachClearApiKey();
      setConfig(updated);
      setSaveNotice('已从系统钥匙串清除 API Key');
      window.setTimeout(() => setSaveNotice(null), 2200);
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const handleToggleMcp = async () => {
    if (!config) return;
    setMcpBusy(true);
    setErrorMsg(null);
    try {
      const parsedPort = Number.parseInt(mcpPortDraft, 10);
      const port =
        Number.isFinite(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535
          ? parsedPort
          : config.mcpPort;
      const next = await coachMcpSetEnabled(!config.mcpEnabled, port);
      setConfig((prev) =>
        prev
          ? {
              ...prev,
              mcpEnabled: next.enabled,
              mcpRunning: next.running,
              mcpPort: next.port,
              mcpUrl: next.url,
            }
          : prev,
      );
      setMcpPortDraft(String(next.port));
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setMcpBusy(false);
    }
  };

  const handleCopyMcpSnippet = async () => {
    const url = config?.mcpUrl ?? `http://127.0.0.1:${mcpPortDraft || '19235'}/mcp`;
    try {
      await navigator.clipboard.writeText(buildMcpClientSnippet(url));
      setCopiedMcp(true);
      window.setTimeout(() => setCopiedMcp(false), 1800);
    } catch {
      // Clipboard may be unavailable in non-secure web previews.
    }
  };

  if (loading) {
    return (
      <div className="p-6 flex items-center justify-center gap-2 text-xs xq-text-muted">
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>正在读取 AI 教练配置…</span>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* 顶部就绪状态条 */}
      <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
              configured
                ? 'bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]'
                : 'bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)]'
            }`}
          >
            <Sparkles className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-semibold text-[0.8125rem] xq-text-primary">
                BYOK 大模型教练
              </span>
              {configured ? (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]">
                  <CheckCircle2 className="w-3 h-3" />
                  <span>已就绪 · {config?.model}</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium bg-[var(--xq-accent-amber)]/15 text-[var(--xq-accent-amber)]">
                  <span>待配置 API Key 或切换本地模型</span>
                </span>
              )}
            </div>
            <p className="text-[11px] xq-text-muted mt-0.5">
              自带模型密钥直连服务商，结合本地引擎实时主变进行流式讲棋；密钥仅存本机系统钥匙串。
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1 text-[11px] xq-text-muted shrink-0">
          <ShieldCheck className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
          <span>不经过第三方中转</span>
        </span>
      </div>

      {/* 模型服务商与连接参数 */}
      <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-3">
        <div>
          <div className="text-xs font-semibold xq-text-primary mb-2">选择模型服务商</div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {COACH_PROVIDER_PRESETS.map((p) => {
              const active = provider === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handleSelectProvider(p.id)}
                  className={`p-2.5 rounded-lg border text-left transition-all cursor-pointer ${
                    active
                      ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/10 shadow-sm'
                      : 'xq-border bg-[var(--xq-bg-surface)] hover:bg-[var(--xq-bg-hover)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className={`text-xs font-semibold truncate ${
                        active ? 'text-[var(--xq-accent-gold)]' : 'xq-text-primary'
                      }`}
                    >
                      {p.label}
                    </span>
                    {p.badge && (
                      <span
                        className={`px-1.5 py-0.2 rounded text-[10px] font-medium shrink-0 ${
                          !p.requiresKey
                            ? 'bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]'
                            : 'bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)]'
                        }`}
                      >
                        {p.badge}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] xq-text-muted mt-1 line-clamp-1">{p.hint}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 接口地址与模型名 */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[11px] font-semibold xq-text-secondary">
                模型名称 (Model)
              </label>
              <div className="flex items-center gap-1.5">
                {availableModels.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setModelPickerOpen((v) => !v)}
                    className="text-[11px] xq-text-muted hover:text-[var(--xq-accent-gold)] inline-flex items-center gap-0.5 cursor-pointer"
                  >
                    <span>列表 ({availableModels.length})</span>
                    {modelPickerOpen ? (
                      <ChevronUp className="w-3 h-3" />
                    ) : (
                      <ChevronDown className="w-3 h-3" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  disabled={fetchingModels || !baseUrl.trim()}
                  onClick={() => void handleFetchModels()}
                  title="从当前接口拉取可用对话模型，并优先推荐响应快的中文模型"
                  className="text-[11px] font-medium text-[var(--xq-accent-gold)] hover:underline inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  {fetchingModels ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3 h-3" />
                  )}
                  <span>{fetchingModels ? '拉取中…' : '拉取可用模型'}</span>
                </button>
              </div>
            </div>
            <input
              type="text"
              value={model}
              onChange={(e) => {
                setModel(e.target.value);
                setTestResult(null);
              }}
              placeholder={currentPreset?.defaultModel || 'deepseek-chat'}
              className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] text-xs font-mono-tabular xq-text-primary focus:outline-none focus:border-[var(--xq-accent-gold)]"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-semibold xq-text-secondary">
              接口地址 (Base URL)
            </label>
            <input
              type="text"
              value={baseUrl}
              onChange={(e) => {
                setBaseUrl(e.target.value);
                setTestResult(null);
                setFetchModelsNotice(null);
                setFetchModelsError(null);
              }}
              placeholder={currentPreset?.baseUrl || 'https://api.deepseek.com/v1'}
              className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] text-xs font-mono-tabular xq-text-primary focus:outline-none focus:border-[var(--xq-accent-gold)]"
            />
          </div>
        </div>

        {fetchModelsNotice && (
          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-jade)]/35 bg-[var(--xq-accent-jade)]/10 text-[11px] text-[var(--xq-accent-jade)]">
            <span>✓ {fetchModelsNotice}</span>
            {availableModels.length > 0 && !modelPickerOpen && (
              <button
                type="button"
                onClick={() => setModelPickerOpen(true)}
                className="font-medium underline shrink-0 cursor-pointer"
              >
                展开选择
              </button>
            )}
          </div>
        )}

        {fetchModelsError && (
          <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-amber)]/45 bg-[var(--xq-accent-amber)]/10 text-[11px] text-[var(--xq-accent-amber)] leading-relaxed">
            拉取模型失败：{fetchModelsError}（您仍可在上方直接手动输入模型名称）
          </div>
        )}

        {modelPickerOpen && availableModels.length > 0 && (() => {
          const kw = modelFilter.trim().toLowerCase();
          const filtered = kw
            ? availableModels.filter((item) => item.id.toLowerCase().includes(kw))
            : availableModels;
          return (
            <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-surface)] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold xq-text-secondary">
                  选择可用模型（已按讲棋速度与中文表现排序）
                </span>
                <button
                  type="button"
                  onClick={() => setModelPickerOpen(false)}
                  title="收起模型列表"
                  className="p-0.5 rounded xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {availableModels.length > 8 && (
                <div className="relative">
                  <Search className="w-3.5 h-3.5 xq-text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={modelFilter}
                    onChange={(e) => setModelFilter(e.target.value)}
                    placeholder="按关键词筛选模型（如 deepseek / qwen / 4o）"
                    className="w-full pl-8 pr-2.5 py-1 rounded-md border xq-border bg-[var(--xq-bg-canvas)] text-[11px] font-mono-tabular xq-text-primary focus:outline-none focus:border-[var(--xq-accent-gold)]"
                  />
                </div>
              )}
              <div className="max-h-44 overflow-y-auto space-y-1 pr-0.5">
                {filtered.length === 0 ? (
                  <div className="py-3 text-center text-[11px] xq-text-muted">
                    没有匹配的模型名称
                  </div>
                ) : (
                  filtered.map((item) => {
                    const selected = model.trim().toLowerCase() === item.id.toLowerCase();
                    const isWarnTag = item.tag === '推理偏慢' || item.tag === '尺寸偏小';
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setModel(item.id);
                          setTestResult(null);
                          setModelPickerOpen(false);
                        }}
                        className={`w-full px-2.5 py-1.5 rounded-md border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                          selected
                            ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/10'
                            : 'border-transparent hover:bg-[var(--xq-bg-hover)]'
                        }`}
                      >
                        <span className="text-xs font-mono-tabular xq-text-primary truncate flex items-center gap-1.5 min-w-0">
                          {selected && (
                            <Check className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                          )}
                          <span className="truncate">{item.id}</span>
                        </span>
                        {item.tag && (
                          <span
                            className={`px-1.5 py-0.2 rounded text-[10px] font-medium shrink-0 ${
                              item.recommended
                                ? 'bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]'
                                : isWarnTag
                                  ? 'bg-[var(--xq-accent-amber)]/15 text-[var(--xq-accent-amber)]'
                                  : 'bg-[var(--xq-bg-subtle)] xq-text-muted'
                            }`}
                          >
                            {item.tag}
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          );
        })()}

        {modelAdvisory && (
          <div className="px-2.5 py-2 rounded-md border border-[var(--xq-accent-amber)]/45 bg-[var(--xq-accent-amber)]/10 text-[11px] leading-relaxed flex items-start gap-2">
            <AlertTriangle className="w-3.5 h-3.5 text-[var(--xq-accent-amber)] shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="font-semibold text-[var(--xq-accent-amber)]">{modelAdvisory.title}</div>
              <div className="xq-text-secondary">{modelAdvisory.detail}</div>
            </div>
          </div>
        )}

        {/* API Key */}
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <label className="text-[11px] font-semibold xq-text-secondary flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
              <span>API Key</span>
              {config?.hasApiKey && (
                <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]">
                  已存入系统钥匙串
                </span>
              )}
            </label>
            {config?.hasApiKey && (
              <button
                type="button"
                onClick={handleClearKey}
                className="text-[11px] text-[var(--xq-accent-crimson)] hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>清除已存密钥</span>
              </button>
            )}
          </div>
          <div className="relative">
            <input
              type={showApiKey ? 'text' : 'password'}
              value={apiKeyDraft}
              onChange={(e) => {
                setApiKeyDraft(e.target.value);
                setTestResult(null);
              }}
              placeholder={
                currentPreset && !currentPreset.requiresKey
                  ? '本地 Ollama 通常无需填写 API Key'
                  : config?.hasApiKey
                    ? '已保存密钥（留空保持不变，输入新密钥将覆盖）'
                    : '输入 sk-… 密钥，将加密存入系统钥匙串'
              }
              className="w-full pl-2.5 pr-9 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] text-xs font-mono-tabular xq-text-primary focus:outline-none focus:border-[var(--xq-accent-gold)]"
            />
            <button
              type="button"
              onClick={() => setShowApiKey((v) => !v)}
              title={showApiKey ? '隐藏密钥' : '显示密钥'}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer"
            >
              {showApiKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {/* 默认讲解风格 */}
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold xq-text-secondary">默认讲解风格</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {STYLE_CARDS.map((item) => {
              const active = style === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setStyle(item.id)}
                  className={`p-2 rounded-lg border text-left transition-colors cursor-pointer ${
                    active
                      ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/10'
                      : 'xq-border bg-[var(--xq-bg-surface)] hover:bg-[var(--xq-bg-hover)]'
                  }`}
                >
                  <div
                    className={`text-xs font-semibold ${
                      active ? 'text-[var(--xq-accent-gold)]' : 'xq-text-primary'
                    }`}
                  >
                    {item.label}
                  </div>
                  <div className="text-[11px] xq-text-muted mt-0.5 leading-snug">{item.desc}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 保存与连通性测试动作条 */}
        <div className="pt-2 border-t xq-border flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="px-3.5 py-1.5 rounded-md xq-btn-primary text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              <span>{saving ? '保存中…' : hasUnsavedChanges ? '保存更改' : '保存模型配置'}</span>
            </button>

            <button
              type="button"
              disabled={testing || !baseUrl.trim() || !model.trim()}
              onClick={handleTest}
              className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {testing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Wifi className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
              )}
              <span>{testing ? '测试中…' : '测试连通性'}</span>
            </button>
          </div>

          <div className="text-xs">
            {saveNotice && (
              <span className="text-[var(--xq-accent-jade)] font-medium">✓ {saveNotice}</span>
            )}
            {!saveNotice && hasUnsavedChanges && (
              <span className="text-[var(--xq-accent-amber)]">有未保存的修改</span>
            )}
          </div>
        </div>

        {testResult && (
          <div
            className={`px-2.5 py-2 rounded-md border text-xs leading-relaxed ${
              !testResult.ok
                ? 'border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/10 text-[var(--xq-accent-crimson)]'
                : testResult.slow
                  ? 'border-[var(--xq-accent-amber)]/45 bg-[var(--xq-accent-amber)]/10 text-[var(--xq-accent-amber)]'
                  : 'border-[var(--xq-accent-jade)]/40 bg-[var(--xq-accent-jade)]/10 text-[var(--xq-accent-jade)]'
            }`}
          >
            {!testResult.ok ? '✗ ' : testResult.slow ? '⚠ ' : '✓ '}
            {testResult.text}
          </div>
        )}

        {errorMsg && (
          <div className="px-2.5 py-2 rounded-md border border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/10 text-xs text-[var(--xq-accent-crimson)]">
            {errorMsg}
          </div>
        )}
      </div>

      {/* 直播与数字人输出 */}
      {config && (
        <AiCoachBroadcastSettingsCard
          config={config}
          onConfigUpdated={(next) => setConfig(next)}
        />
      )}

      {/* 进阶：本地只读 MCP 服务 */}
      <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2.5">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <Plug className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
            <span className="font-semibold text-[0.8125rem] xq-text-primary">
              本地只读 MCP 服务
            </span>
            <span className="px-1.5 py-0.2 rounded text-[10px] border xq-border xq-text-muted">
              进阶 · 外部 AI 接入
            </span>
            <span
              className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[11px] font-medium ${
                config?.mcpRunning
                  ? 'bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]'
                  : 'bg-[var(--xq-bg-subtle)] xq-text-muted'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  config?.mcpRunning ? 'bg-[var(--xq-accent-jade)]' : 'bg-current opacity-50'
                }`}
              />
              <span>{config?.mcpRunning ? '运行中' : '未启动'}</span>
            </span>
          </div>

          <button
            type="button"
            disabled={mcpBusy}
            onClick={handleToggleMcp}
            className={`px-3 py-1 rounded-md text-xs font-medium cursor-pointer disabled:opacity-60 ${
              config?.mcpEnabled ? 'xq-btn-option-active' : 'xq-btn-secondary'
            }`}
          >
            {mcpBusy ? '切换中…' : config?.mcpEnabled ? '关闭本地 MCP' : '开启本地 MCP'}
          </button>
        </div>

        <p className="text-[11px] xq-text-muted leading-relaxed">
          开启后，Claude Desktop、Cursor 等支持 MCP 协议的客户端可只读获取当前盘面、引擎主变与整盘复盘数据。服务仅监听本机回环地址（127.0.0.1），不向局域网暴露，且不支持走子或篡改棋局。
        </p>

        <div className="flex items-center justify-between flex-wrap gap-2 pt-1">
          <div className="flex items-center gap-2 text-xs">
            <span className="xq-text-secondary">监听端口</span>
            <input
              type="number"
              min={1024}
              max={65535}
              value={mcpPortDraft}
              onChange={(e) => setMcpPortDraft(e.target.value)}
              disabled={Boolean(config?.mcpRunning)}
              title={config?.mcpRunning ? '请先关闭服务再修改端口' : '本地 MCP HTTP 监听端口'}
              className="w-20 px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] text-xs font-mono-tabular xq-text-primary disabled:opacity-60"
            />
            <span className="text-[11px] font-mono-tabular xq-text-muted">
              {config?.mcpUrl ?? `http://127.0.0.1:${mcpPortDraft || '19235'}/mcp`}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleCopyMcpSnippet}
              className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs inline-flex items-center gap-1 cursor-pointer"
            >
              {copiedMcp ? (
                <Check className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedMcp ? '已复制客户端配置' : '复制客户端 JSON'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowMcpJson((v) => !v)}
              className="px-2 py-1 rounded-md xq-btn-secondary text-xs inline-flex items-center gap-0.5 cursor-pointer"
            >
              <span>配置预览</span>
              {showMcpJson ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>

        {showMcpJson && (
          <pre className="p-2.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] text-[11px] font-mono-tabular xq-text-secondary overflow-x-auto leading-relaxed">
            {buildMcpClientSnippet(
              config?.mcpUrl ?? `http://127.0.0.1:${mcpPortDraft || '19235'}/mcp`,
            )}
          </pre>
        )}
      </div>
    </div>
  );
};
