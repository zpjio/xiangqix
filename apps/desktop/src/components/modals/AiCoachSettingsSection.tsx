import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Crown,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plug,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import {
  buildMcpClientSnippet,
  classifyCoachModel,
  cloudCoachQuota,
  COACH_PROVIDER_PRESETS,
  coachClearApiKey,
  coachGetConfig,
  coachListModels,
  coachMcpSetEnabled,
  coachSetConfig,
  coachTestConnection,
  getCoachProviderPreset,
  isCoachConfigured,
  isUsingCloudCoach,
  pickAutoSelectedModel,
  type CloudCoachQuotaDto,
  type CoachConfigDto,
  type CoachModelOption,
  type CoachProviderId,
  type CoachStyle,
} from '../../coachBridge';
import { FieldHint } from '../FieldHint';
import { AiCoachBroadcastSettingsCard } from './AiCoachBroadcastSettingsCard';

const STYLE_OPTIONS: readonly { id: CoachStyle; label: string; title: string }[] = [
  { id: 'concise', label: '简洁要点', title: '结论先行，3 条以内核心要点' },
  { id: 'teaching', label: '棋理教学', title: '讲清优劣原因与中残局计划' },
  { id: 'commentary', label: '讲棋解说', title: '主播口播风格，生动拆解攻防' },
];

export interface AiCoachSettingsSectionProps {
  cloudSignedIn?: boolean;
  canUseAiCoach?: boolean;
  canUseLiveBroadcast?: boolean;
  onOpenMembership?: () => void;
}

export const AiCoachSettingsSection: React.FC<AiCoachSettingsSectionProps> = ({
  cloudSignedIn = false,
  canUseAiCoach = true,
  canUseLiveBroadcast = true,
  onOpenMembership,
}) => {
  const [config, setConfig] = useState<CoachConfigDto | null>(null);
  const [loading, setLoading] = useState(true);

  const [provider, setProvider] = useState<string>('deepseek');
  const [baseUrl, setBaseUrl] = useState<string>('https://api.deepseek.com/v1');
  const [model, setModel] = useState<string>('deepseek-chat');
  const [style, setStyle] = useState<CoachStyle>('teaching');
  const [apiKeyDraft, setApiKeyDraft] = useState<string>('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [showCustomEndpoint, setShowCustomEndpoint] = useState(false);

  const [mcpPortDraft, setMcpPortDraft] = useState<string>('19235');
  const modelCardRef = React.useRef<HTMLDivElement | null>(null);
  const [mcpExpanded, setMcpExpanded] = useState(false);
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
  const [cloudQuota, setCloudQuota] = useState<CloudCoachQuotaDto | null>(null);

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
        const preset = getCoachProviderPreset(cfg.provider);
        if (
          cfg.provider === 'custom' ||
          cfg.provider === 'ollama' ||
          (preset && cfg.baseUrl.trim() !== preset.baseUrl)
        ) {
          setShowCustomEndpoint(true);
        }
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
  const isCloudPreset = provider === 'cloud' || provider.trim() === '';
  const isSavedCloud = isUsingCloudCoach(config);
  const modelAdvisory = isCloudPreset ? null : classifyCoachModel(model);
  const isLocalPreset = Boolean(currentPreset && !currentPreset.requiresKey);
  const endpointAlwaysVisible = !isCloudPreset && (provider === 'custom' || provider === 'ollama');

  useEffect(() => {
    if (!isCloudPreset || !canUseAiCoach || !cloudSignedIn) {
      setCloudQuota(null);
      return;
    }
    let active = true;
    cloudCoachQuota()
      .then((q) => {
        if (active && q) setCloudQuota(q);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isCloudPreset, canUseAiCoach, cloudSignedIn]);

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
    if (!canUseAiCoach) {
      if (!opts?.silent) onOpenMembership?.();
      return;
    }
    const targetUrl = (opts?.overrideBaseUrl ?? baseUrl).trim();
    if (!targetUrl) {
      if (!opts?.silent) {
        setFetchModelsError('请先填写接口地址再拉取');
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
        setFetchModelsNotice(`已拉取 ${resp.models.length} 个模型，自动选中 ${picked.model}`);
      } else {
        setFetchModelsNotice(`已拉取 ${resp.models.length} 个可用模型`);
      }
      if (!opts?.silent) {
        setModelPickerOpen(true);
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
    setShowCustomEndpoint(id === 'custom' || id === 'ollama');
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
    if (!canUseAiCoach) {
      onOpenMembership?.();
      return;
    }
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
      setSaveNotice('已保存');
      window.setTimeout(() => setSaveNotice(null), 2200);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (!canUseAiCoach) {
      onOpenMembership?.();
      return;
    }
    setTesting(true);
    setTestResult(null);
    setErrorMsg(null);
    try {
      const resp = await coachTestConnection({
        baseUrl: isCloudPreset ? '' : baseUrl.trim(),
        model: isCloudPreset ? 'cloud-auto' : model.trim(),
        apiKey: isCloudPreset ? undefined : apiKeyDraft.trim() ? apiKeyDraft.trim() : undefined,
      });
      setTestResult({
        ok: resp.ok,
        slow: resp.ok && resp.speedTier === 'slow',
        text: isCloudPreset ? resp.message : `${resp.message} · ${resp.model}`,
      });
      if (isCloudPreset && resp.ok) {
        cloudCoachQuota()
          .then((q) => {
            if (q) setCloudQuota(q);
          })
          .catch(() => {});
      }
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
      setSaveNotice('已清除密钥');
      window.setTimeout(() => setSaveNotice(null), 2000);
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
              mcpAuthToken: next.authToken ?? prev.mcpAuthToken,
            }
          : prev,
      );
      setMcpPortDraft(String(next.port));
      if (next.enabled) setMcpExpanded(true);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setMcpBusy(false);
    }
  };

  const handleCopyMcpSnippet = async () => {
    const url = config?.mcpUrl ?? `http://127.0.0.1:${mcpPortDraft || '19235'}/mcp`;
    try {
      await navigator.clipboard.writeText(buildMcpClientSnippet(url, config?.mcpAuthToken));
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
        <span>加载 AI 教练配置…</span>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* 1. 大模型配置 */}
      <div
        ref={modelCardRef}
        className="p-3.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-3"
      >
        {/* 头部标题 + 就绪状态 */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
            <span className="font-semibold text-[0.8125rem] xq-text-primary">AI 模型配置</span>
            <FieldHint
              align="left"
              text={
                isCloudPreset
                  ? '通过象棋X 服务端代理，免配置 API Key；高频直播或额度用尽时可随时切换自有 Key 或本地 Ollama。'
                  : '直连所选模型服务商，API 密钥仅保存在本机，不经由第三方中转。'
              }
            />
            {!canUseAiCoach ? (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[11px] font-medium bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)]">
                <Crown className="w-3 h-3" />
                <span>需登录</span>
              </span>
            ) : configured ? (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[11px] font-medium bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]">
                <CheckCircle2 className="w-3 h-3" />
                <span className={isSavedCloud ? 'truncate max-w-[180px]' : 'font-mono-tabular truncate max-w-[180px]'}>
                  {isSavedCloud ? '已就绪' : config?.model}
                </span>
              </span>
            ) : (
              <span className="px-1.5 py-0.2 rounded text-[11px] font-medium bg-[var(--xq-accent-amber)]/15 text-[var(--xq-accent-amber)]">
                待配置
              </span>
            )}
          </div>

          {isCloudPreset && cloudQuota && cloudQuota.dailyLimit > 0 && (
            <span className="px-1.5 py-0.2 rounded text-[11px] font-medium bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] shrink-0">
              今日剩余 {cloudQuota.remainingToday}/{cloudQuota.dailyLimit} 次
              {cloudQuota.creditsBalance && cloudQuota.creditsBalance > 0
                ? ` · 算力点 ${cloudQuota.creditsBalance}`
                : ''}
            </span>
          )}
        </div>

        {!canUseAiCoach && (
          <div className="px-2.5 py-2 rounded-md border border-[var(--xq-accent-gold)]/40 bg-[var(--xq-accent-gold)]/10 flex items-center justify-between gap-2 flex-wrap text-xs">
            <span className="xq-text-secondary">
              登录账号后可配置 <strong className="xq-text-primary">自配 Key / 本地模型（免费不限次）</strong> 或使用官方云端免配置 AI 教练
            </span>
            <button
              type="button"
              onClick={() => onOpenMembership?.()}
              className="px-2.5 py-1 rounded-md xq-btn-primary text-[11px] font-medium cursor-pointer shrink-0"
            >
              立即登录
            </button>
          </div>
        )}

        {/* 服务商切换（2×3 均分网格，视觉齐整） */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
          {COACH_PROVIDER_PRESETS.map((p) => {
            const active = provider === p.id;
            return (
              <button
                key={p.id}
                type="button"
                title={p.hint}
                onClick={() => handleSelectProvider(p.id)}
                className={`px-2.5 py-1.5 rounded-md border text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer min-w-0 ${
                  active
                    ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/12 text-[var(--xq-accent-gold)]'
                    : 'xq-border bg-[var(--xq-bg-surface)] xq-text-secondary hover:bg-[var(--xq-bg-hover)] hover:text-[var(--xq-text-primary)]'
                }`}
              >
                <span>{p.label}</span>
                {p.badge && (
                  <span
                    className={`px-1 py-0.2 rounded text-[10px] font-normal ${
                      !p.requiresKey
                        ? 'bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]'
                        : 'bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)]'
                    }`}
                  >
                    {p.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* 本地/第三方模型与 API Key（云端模式免配置，不显示冗余说明卡片） */}
        {!isCloudPreset && (
        <div className={`grid grid-cols-1 ${isLocalPreset ? '' : 'sm:grid-cols-2'} gap-2.5`}>
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[11px] font-semibold xq-text-secondary">模型</label>
              <div className="flex items-center gap-1.5">
                {availableModels.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setModelPickerOpen((v) => !v)}
                    className="text-[11px] xq-text-muted hover:text-[var(--xq-accent-gold)] inline-flex items-center gap-0.5 cursor-pointer"
                  >
                    <span>列表({availableModels.length})</span>
                    {modelPickerOpen ? (
                      <ChevronUp className="w-3 h-3" />
                    ) : (
                      <ChevronDown className="w-3 h-3" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  disabled={!canUseAiCoach || fetchingModels || !baseUrl.trim()}
                  onClick={() => void handleFetchModels()}
                  title="拉取可用对话模型，优先推荐响应快的中文模型"
                  className="text-[11px] font-medium text-[var(--xq-accent-gold)] hover:underline inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  {fetchingModels ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3 h-3" />
                  )}
                  <span>{fetchingModels ? '拉取中…' : '拉取模型'}</span>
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

          {!isLocalPreset && (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-semibold xq-text-secondary inline-flex items-center gap-1">
                  <KeyRound className="w-3 h-3 text-[var(--xq-accent-gold)]" />
                  <span>API Key</span>
                  {config?.hasApiKey && (
                    <span className="px-1 py-0.2 rounded text-[10px] font-normal bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]">
                      已保存
                    </span>
                  )}
                </label>
                {config?.hasApiKey && (
                  <button
                    type="button"
                    onClick={handleClearKey}
                    className="text-[11px] text-[var(--xq-accent-crimson)] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>清除</span>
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
                  placeholder={config?.hasApiKey ? '留空保持不变，输入新密钥将覆盖' : 'sk-…'}
                  className="w-full pl-2.5 pr-8 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] text-xs font-mono-tabular xq-text-primary focus:outline-none focus:border-[var(--xq-accent-gold)]"
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey((v) => !v)}
                  title={showApiKey ? '隐藏' : '显示'}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer"
                >
                  {showApiKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>
          )}
        </div>
        )}

        {/* 拉取状态 / 可用模型选择列表 */}
        {fetchModelsNotice && (
          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-jade)]/35 bg-[var(--xq-accent-jade)]/10 text-[11px] text-[var(--xq-accent-jade)]">
            <span>✓ {fetchModelsNotice}</span>
            {availableModels.length > 0 && !modelPickerOpen && (
              <button
                type="button"
                onClick={() => setModelPickerOpen(true)}
                className="font-medium underline shrink-0 cursor-pointer"
              >
                切换
              </button>
            )}
          </div>
        )}

        {fetchModelsError && (
          <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-amber)]/45 bg-[var(--xq-accent-amber)]/10 text-[11px] text-[var(--xq-accent-amber)]">
            {fetchModelsError}（可直接手动输入模型名）
          </div>
        )}

        {modelPickerOpen && availableModels.length > 0 && (() => {
          const kw = modelFilter.trim().toLowerCase();
          const filtered = kw
            ? availableModels.filter((item) => item.id.toLowerCase().includes(kw))
            : availableModels;
          return (
            <div className="p-2 rounded-lg border xq-border bg-[var(--xq-bg-surface)] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium xq-text-secondary">
                  选择模型（快模型优先）
                </span>
                <button
                  type="button"
                  onClick={() => setModelPickerOpen(false)}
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
                    placeholder="筛选模型…"
                    className="w-full pl-8 pr-2.5 py-1 rounded-md border xq-border bg-[var(--xq-bg-canvas)] text-[11px] font-mono-tabular xq-text-primary focus:outline-none focus:border-[var(--xq-accent-gold)]"
                  />
                </div>
              )}
              <div className="max-h-40 overflow-y-auto space-y-0.5 pr-0.5">
                {filtered.length === 0 ? (
                  <div className="py-2.5 text-center text-[11px] xq-text-muted">无匹配模型</div>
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
                        className={`w-full px-2 py-1.5 rounded-md border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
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

        {/* 模型适配提醒（仅在选到推理慢模型或超小模型时出现） */}
        {modelAdvisory && (
          <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-amber)]/45 bg-[var(--xq-accent-amber)]/10 text-[11px] leading-relaxed flex items-start gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-[var(--xq-accent-amber)] shrink-0 mt-0.5" />
            <span className="xq-text-secondary">
              <strong className="text-[var(--xq-accent-amber)] font-medium mr-1">
                {modelAdvisory.title}：
              </strong>
              {modelAdvisory.detail}
            </span>
          </div>
        )}

        {/* 默认风格 + 可选自定义接口地址 */}
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-semibold xq-text-secondary shrink-0">默认风格</span>
            <div className="inline-flex items-center p-0.5 rounded-md bg-[var(--xq-bg-subtle)] border xq-border">
              {STYLE_OPTIONS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  title={item.title}
                  onClick={() => setStyle(item.id)}
                  className={`px-2.5 py-1 rounded text-[11px] transition-colors cursor-pointer ${
                    style === item.id
                      ? 'bg-[var(--xq-bg-surface)] text-[var(--xq-accent-gold)] font-semibold shadow-xs'
                      : 'xq-text-muted hover:text-[var(--xq-text-primary)]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {isCloudPreset && !hasUnsavedChanges ? (
            <div className="flex items-center gap-2">
              {saveNotice && (
                <span className="text-xs text-[var(--xq-accent-jade)] font-medium">✓ {saveNotice}</span>
              )}
              <button
                type="button"
                disabled={!canUseAiCoach || testing}
                onClick={handleTest}
                className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {testing ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Wifi className="w-3 h-3 text-[var(--xq-accent-jade)]" />
                )}
                <span>{testing ? '测试中…' : '测试连接'}</span>
              </button>
            </div>
          ) : (
            !isCloudPreset && !endpointAlwaysVisible && (
              <button
                type="button"
                onClick={() => setShowCustomEndpoint((v) => !v)}
                className="text-[11px] xq-text-muted hover:text-[var(--xq-text-primary)] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <span>接口地址</span>
                {showCustomEndpoint ? (
                  <ChevronUp className="w-3 h-3" />
                ) : (
                  <ChevronDown className="w-3 h-3" />
                )}
              </button>
            )
          )}
        </div>

        {!isCloudPreset && (endpointAlwaysVisible || showCustomEndpoint) && (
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
        )}

        {/* 保存与连通性测试（云端已保存状态已合并至风格行，避免底部留白） */}
        {(!isCloudPreset || hasUnsavedChanges) && (
          <div className="pt-2 border-t xq-border flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!canUseAiCoach || saving}
                onClick={handleSave}
                className="px-3.5 py-1.5 rounded-md xq-btn-primary text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                <span>{saving ? '保存中…' : hasUnsavedChanges ? '保存更改' : '保存配置'}</span>
              </button>

              <button
                type="button"
                disabled={!canUseAiCoach || testing || (!isCloudPreset && (!baseUrl.trim() || !model.trim()))}
                onClick={handleTest}
                className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {testing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Wifi className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
                )}
                <span>{testing ? '测试中…' : '测试连接'}</span>
              </button>
            </div>

            <div className="text-xs">
              {saveNotice && (
                <span className="text-[var(--xq-accent-jade)] font-medium">✓ {saveNotice}</span>
              )}
              {!saveNotice && hasUnsavedChanges && (
                <span className="text-[var(--xq-accent-amber)]">未保存</span>
              )}
            </div>
          </div>
        )}

        {testResult && (
          <div
            className={`px-2.5 py-1.5 rounded-md border text-xs ${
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
          <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/10 text-xs text-[var(--xq-accent-crimson)]">
            {errorMsg}
          </div>
        )}
      </div>

      {/* 2. 直播数字人讲棋 */}
      {config && (
        <AiCoachBroadcastSettingsCard
          config={config}
          cloudSignedIn={cloudSignedIn}
          canUseLiveBroadcast={canUseLiveBroadcast}
          onOpenMembership={onOpenMembership}
          onSwitchToCustomModel={() => {
            if (isCloudPreset) {
              handleSelectProvider('deepseek');
            }
            modelCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
          onConfigUpdated={(next) => setConfig(next)}
        />
      )}

      {/* 3. 开发者选项：本地只读 MCP（默认折叠，视觉权重轻于主配置） */}
      <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)]/65 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setMcpExpanded((v) => !v)}
            className="flex items-center gap-2 min-w-0 cursor-pointer text-left"
          >
            <Plug className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
            <span className="font-semibold text-[0.8125rem] xq-text-primary">本地 MCP 服务</span>
            <FieldHint align="left" text="仅监听 127.0.0.1，供 Claude Desktop、Cursor 等客户端只读获取当前盘面与复盘数据。" />
            <span className="px-1.5 py-0.2 rounded text-[10px] border xq-border xq-text-muted">
              开发者
            </span>
            <span
              className={`inline-flex items-center gap-1 text-[11px] ${
                config?.mcpRunning ? 'text-[var(--xq-accent-jade)]' : 'xq-text-muted'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  config?.mcpRunning ? 'bg-[var(--xq-accent-jade)]' : 'bg-current opacity-50'
                }`}
              />
              <span>{config?.mcpRunning ? '运行中' : '未启动'}</span>
            </span>
            {mcpExpanded ? (
              <ChevronUp className="w-3.5 h-3.5 xq-text-muted" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 xq-text-muted" />
            )}
          </button>

          <button
            type="button"
            disabled={mcpBusy}
            onClick={handleToggleMcp}
            className={`px-3 py-1 rounded-md text-xs font-medium cursor-pointer disabled:opacity-60 ${
              config?.mcpEnabled ? 'xq-btn-option-active' : 'xq-btn-secondary'
            }`}
          >
            {mcpBusy ? '切换中…' : config?.mcpEnabled ? '关闭' : '开启'}
          </button>
        </div>

        {mcpExpanded && (
          <div className="pt-2 border-t xq-border space-y-2.5">

            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2 text-xs">
                <span className="xq-text-secondary">端口</span>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={mcpPortDraft}
                  onChange={(e) => setMcpPortDraft(e.target.value)}
                  disabled={Boolean(config?.mcpRunning)}
                  title={config?.mcpRunning ? '请先关闭服务再修改端口' : '监听端口'}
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
                  <span>{copiedMcp ? '已复制' : '复制配置'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowMcpJson((v) => !v)}
                  className="px-2 py-1 rounded-md xq-btn-secondary text-xs inline-flex items-center gap-0.5 cursor-pointer"
                >
                  <span>JSON</span>
                  {showMcpJson ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>

            {showMcpJson && (
              <pre className="p-2 rounded-md border xq-border bg-[var(--xq-bg-surface)] text-[11px] font-mono-tabular xq-text-secondary overflow-x-auto leading-relaxed">
                {buildMcpClientSnippet(
                  config?.mcpUrl ?? `http://127.0.0.1:${mcpPortDraft || '19235'}/mcp`,
                  config?.mcpAuthToken,
                )}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
