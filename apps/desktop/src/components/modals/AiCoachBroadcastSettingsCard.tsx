import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Crown,
  Loader2,
  Radio,
  Send,
  Shield,
  SlidersHorizontal,
  Tv,
} from 'lucide-react';
import {
  BROADCAST_TARGET_PRESETS,
  coachBroadcastSetConfig,
  coachBroadcastTest,
  DEFAULT_BROADCAST_WEBHOOK_TEMPLATE,
  isCoachConfigured,
  type BroadcastSafetyMode,
  type BroadcastTargetKind,
  type BroadcastTriggerMode,
  type CoachBroadcastConfigDto,
  type CoachConfigDto,
} from '../../coachBridge';
import { FieldHint } from '../FieldHint';

export interface AiCoachBroadcastSettingsCardProps {
  config: CoachConfigDto;
  cloudSignedIn?: boolean;
  canUseLiveBroadcast?: boolean;
  onOpenMembership?: () => void;
  onSwitchToCustomModel?: () => void;
  onConfigUpdated: (next: CoachConfigDto) => void;
}

export const AiCoachBroadcastSettingsCard: React.FC<AiCoachBroadcastSettingsCardProps> = ({
  config,
  cloudSignedIn = false,
  canUseLiveBroadcast = true,
  onOpenMembership,
  onSwitchToCustomModel,
  onConfigUpdated,
}) => {
  const b = config.broadcast;
  const isSavedCloud = config.provider === 'cloud' || config.provider.trim() === '';
  const broadcastLlmReady = !isSavedCloud && isCoachConfigured(config);

  const [expanded, setExpanded] = useState<boolean>(canUseLiveBroadcast && b.enabled);
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);

  const [targetKind, setTargetKind] = useState<BroadcastTargetKind>(b.targetKind);
  const [endpointUrl, setEndpointUrl] = useState<string>(b.endpointUrl);
  const [sessionIdDraft, setSessionIdDraft] = useState<string>(String(b.sessionId));
  const [authHeader, setAuthHeader] = useState<string>('');
  const [clearAuthHeader, setClearAuthHeader] = useState<boolean>(false);
  const [webhookTemplate, setWebhookTemplate] = useState<string>(
    b.webhookTemplate || DEFAULT_BROADCAST_WEBHOOK_TEMPLATE,
  );
  const [autoNarrate, setAutoNarrate] = useState<boolean>(b.autoNarrate);
  const [triggerMode, setTriggerMode] = useState<BroadcastTriggerMode>(b.triggerMode);
  const [safetyMode, setSafetyMode] = useState<BroadcastSafetyMode>(b.safetyMode);
  const [interruptOnNewMove, setInterruptOnNewMove] = useState<boolean>(b.interruptOnNewMove);
  const [minDeltaDraft, setMinDeltaDraft] = useState<string>(String(b.minEvalDeltaCp));

  const [toggling, setToggling] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<'overlay' | 'events' | null>(null);

  useEffect(() => {
    setTargetKind(b.targetKind);
    setEndpointUrl(b.endpointUrl);
    setSessionIdDraft(String(b.sessionId));
    setAuthHeader('');
    setClearAuthHeader(false);
    setWebhookTemplate(b.webhookTemplate || DEFAULT_BROADCAST_WEBHOOK_TEMPLATE);
    setAutoNarrate(b.autoNarrate);
    setTriggerMode(b.triggerMode);
    setSafetyMode(b.safetyMode);
    setInterruptOnNewMove(b.interruptOnNewMove);
    setMinDeltaDraft(String(b.minEvalDeltaCp));
    if (canUseLiveBroadcast && b.enabled) setExpanded(true);
  }, [b]);

  const buildDraftPatch = (): Partial<CoachBroadcastConfigDto> => {
    const parsedSession = Number.parseInt(sessionIdDraft, 10);
    const parsedDelta = Number.parseInt(minDeltaDraft, 10);
    const patch: Partial<CoachBroadcastConfigDto> = {
      targetKind,
      endpointUrl: endpointUrl.trim(),
      sessionId: Number.isFinite(parsedSession) ? parsedSession : 0,
      webhookTemplate: webhookTemplate.trim() || DEFAULT_BROADCAST_WEBHOOK_TEMPLATE,
      autoNarrate,
      triggerMode,
      safetyMode,
      debounceMs: b.debounceMs,
      cooldownMs: b.cooldownMs,
      interruptOnNewMove,
      minEvalDeltaCp: Number.isFinite(parsedDelta) ? parsedDelta : 100,
    };
    if (clearAuthHeader) {
      patch.authHeader = '';
    } else if (authHeader.trim()) {
      patch.authHeader = authHeader.trim();
    }
    return patch;
  };

  const hasUnsavedChanges =
    targetKind !== b.targetKind ||
    endpointUrl.trim() !== b.endpointUrl.trim() ||
    String(b.sessionId) !== sessionIdDraft.trim() ||
    authHeader.trim().length > 0 ||
    clearAuthHeader ||
    (webhookTemplate.trim() || DEFAULT_BROADCAST_WEBHOOK_TEMPLATE) !==
      (b.webhookTemplate || DEFAULT_BROADCAST_WEBHOOK_TEMPLATE) ||
    autoNarrate !== b.autoNarrate ||
    triggerMode !== b.triggerMode ||
    safetyMode !== b.safetyMode ||
    interruptOnNewMove !== b.interruptOnNewMove ||
    String(b.minEvalDeltaCp) !== minDeltaDraft.trim();

  const handleSelectTarget = (id: BroadcastTargetKind) => {
    setTargetKind(id);
    setTestResult(null);
    setErrorMsg(null);
    const preset = BROADCAST_TARGET_PRESETS.find((p) => p.id === id);
    if (preset && preset.defaultEndpoint && !endpointUrl.trim()) {
      setEndpointUrl(preset.defaultEndpoint);
    } else if (id === 'live-talking' && endpointUrl.trim() === 'http://127.0.0.1:8080/speak') {
      setEndpointUrl('http://127.0.0.1:8010/human');
    } else if (id === 'generic-webhook' && endpointUrl.trim() === 'http://127.0.0.1:8010/human') {
      setEndpointUrl('http://127.0.0.1:8080/speak');
    }
  };

  const handleToggleEnabled = async () => {
    if (!canUseLiveBroadcast) {
      onOpenMembership?.();
      return;
    }
    setToggling(true);
    setErrorMsg(null);
    try {
      const nextEnabled = !b.enabled;
      const next = await coachBroadcastSetConfig({
        ...buildDraftPatch(),
        enabled: nextEnabled,
      });
      onConfigUpdated(next);
      if (nextEnabled) setExpanded(true);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setToggling(false);
    }
  };

  const handleSave = async () => {
    if (!canUseLiveBroadcast) {
      onOpenMembership?.();
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    setSaveNotice(null);
    try {
      const next = await coachBroadcastSetConfig(buildDraftPatch());
      onConfigUpdated(next);
      setSaveNotice('已保存');
      window.setTimeout(() => setSaveNotice(null), 2200);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (!canUseLiveBroadcast) {
      onOpenMembership?.();
      return;
    }
    setTesting(true);
    setTestResult(null);
    setErrorMsg(null);
    try {
      const resp = await coachBroadcastTest(undefined, buildDraftPatch());
      setTestResult({ ok: resp.ok, text: resp.message });
    } catch (e) {
      setTestResult({ ok: false, text: String(e) });
    } finally {
      setTesting(false);
    }
  };

  const handleCopy = async (kind: 'overlay' | 'events', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedUrl(kind);
      window.setTimeout(() => setCopiedUrl(null), 1600);
    } catch {
      // Ignore clipboard failures in non-secure web previews.
    }
  };

  return (
    <div className="p-3.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-3">
      {/* 头部标题与开关 */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-2 min-w-0 cursor-pointer text-left"
        >
          <Radio className="w-4 h-4 text-[var(--xq-accent-crimson)] shrink-0" />
          <span className="font-semibold text-[0.8125rem] xq-text-primary">直播 AI 讲棋推流</span>
          {!canUseLiveBroadcast ? (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[11px] font-medium bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)]">
              <Crown className="w-3 h-3" />
              <span>年卡 / 终身专属</span>
            </span>
          ) : (
            <>
              <span
                className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[11px] font-medium ${
                  b.enabled
                    ? 'bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]'
                    : 'bg-[var(--xq-bg-subtle)] xq-text-muted'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    b.enabled ? 'bg-[var(--xq-accent-jade)] animate-pulse' : 'bg-current opacity-50'
                  }`}
                />
                <span>{b.enabled ? '已开启' : '未开启'}</span>
              </span>
              <span
                title={
                  broadcastLlmReady
                    ? `直播解说使用模型：${config.model}`
                    : '云端轻量额度不用于高频直播，将自动降级为本地模板讲棋'
                }
                className={`px-1.5 py-0.2 rounded text-[10px] font-medium ${
                  broadcastLlmReady
                    ? 'bg-[var(--xq-accent-jade)]/12 text-[var(--xq-accent-jade)]'
                    : 'bg-[var(--xq-accent-amber)]/12 text-[var(--xq-accent-amber)]'
                }`}
              >
                {broadcastLlmReady ? 'AI 解说' : '模板解说'}
              </span>
            </>
          )}
          {expanded ? (
            <ChevronUp className="w-3.5 h-3.5 xq-text-muted" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 xq-text-muted" />
          )}
        </button>

        {canUseLiveBroadcast ? (
          <button
            type="button"
            disabled={toggling}
            onClick={handleToggleEnabled}
            className={`px-3 py-1 rounded-md text-xs font-medium cursor-pointer disabled:opacity-60 ${
              b.enabled ? 'xq-btn-option-active' : 'xq-btn-secondary'
            }`}
          >
            {toggling ? '切换中…' : b.enabled ? '关闭' : '开启'}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onOpenMembership?.()}
            className="px-2.5 py-1 rounded-md xq-btn-primary text-xs font-medium cursor-pointer"
          >
            {cloudSignedIn ? '升级年卡解锁' : '登录 / 升级年卡'}
          </button>
        )}
      </div>

      {canUseLiveBroadcast && !broadcastLlmReady && (
        <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-amber)]/35 bg-[var(--xq-accent-amber)]/8 flex items-center justify-between gap-2 flex-wrap text-[11px]">
          <span className="xq-text-secondary">
            {isSavedCloud ? (
              <>
                云端体验额度不用于高频直播，当前将自动降级为
                <strong className="xq-text-primary mx-0.5">本地模板讲棋</strong>
              </>
            ) : (
              <>
                未配置自有模型，当前将使用
                <strong className="xq-text-primary mx-0.5">本地模板讲棋</strong>
                ，配置后自动升级为 AI 解说
              </>
            )}
          </span>
          {onSwitchToCustomModel && (
            <button
              type="button"
              onClick={onSwitchToCustomModel}
              className="text-[11px] font-medium text-[var(--xq-accent-gold)] hover:underline cursor-pointer shrink-0"
            >
              {isSavedCloud ? '切换自有模型 / Ollama' : '去配置模型'}
            </button>
          )}
        </div>
      )}

      {!expanded && (
        <p className="text-[11px] xq-text-muted">
          支持 OBS 透明字幕、数字人或自定义推送，配置后可在「AI 教练」顶部一键开播。
        </p>
      )}

      {expanded && (
        <div className="pt-2 border-t xq-border space-y-3">
          {!canUseLiveBroadcast && (
            <div className="px-2.5 py-2 rounded-md border border-[var(--xq-accent-gold)]/40 bg-[var(--xq-accent-gold)]/10 flex items-center justify-between gap-2 flex-wrap text-[11px]">
              <span className="xq-text-secondary">
                直播 AI 讲棋推流与「自动走棋」同为 <strong className="xq-text-primary">年卡 / 早鸟终身版</strong> 专属功能
              </span>
              <button
                type="button"
                onClick={() => onOpenMembership?.()}
                className="px-2.5 py-1 rounded-md xq-btn-primary text-[11px] font-medium cursor-pointer shrink-0"
              >
                {cloudSignedIn ? '升级年卡 / 终身版' : '登录并升级'}
              </button>
            </div>
          )}

          {/* 输出目标（紧凑三段式） */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold xq-text-secondary">输出方式</div>
            <div className="grid grid-cols-3 gap-1.5">
              {BROADCAST_TARGET_PRESETS.map((preset) => {
                const active = targetKind === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    title={preset.hint}
                    onClick={() => handleSelectTarget(preset.id)}
                    className={`px-2.5 py-1.5 rounded-md border text-xs font-medium text-center transition-colors cursor-pointer truncate ${
                      active
                        ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/12 text-[var(--xq-accent-gold)]'
                        : 'xq-border bg-[var(--xq-bg-surface)] xq-text-secondary hover:bg-[var(--xq-bg-hover)]'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 外部数字人接口地址 */}
          {targetKind !== 'local-stream-only' && (
            <div className="space-y-1">
              <label className="block text-[11px] font-semibold xq-text-secondary">
                {targetKind === 'live-talking' ? 'LiveTalking 接口地址' : 'Webhook 地址'}
              </label>
              <input
                type="text"
                value={endpointUrl}
                onChange={(e) => setEndpointUrl(e.target.value)}
                placeholder={
                  targetKind === 'live-talking'
                    ? 'http://127.0.0.1:8010/human'
                    : 'http://127.0.0.1:8080/speak'
                }
                className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] text-xs font-mono-tabular xq-text-primary focus:outline-none focus:border-[var(--xq-accent-gold)]"
              />
            </div>
          )}

          {/* 触发节奏 + 合规模式 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold xq-text-secondary">触发节奏</span>
                <label className="inline-flex items-center gap-1 cursor-pointer text-[11px] xq-text-muted hover:text-[var(--xq-text-primary)]">
                  <input
                    type="checkbox"
                    checked={autoNarrate}
                    onChange={(e) => setAutoNarrate(e.target.checked)}
                    className="accent-[var(--xq-accent-gold)]"
                  />
                  <span>落子自动播报</span>
                </label>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setTriggerMode('every-move')}
                  className={`px-2 py-1.5 rounded-md border text-[11px] font-medium cursor-pointer ${
                    triggerMode === 'every-move'
                      ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/10 text-[var(--xq-accent-gold)]'
                      : 'xq-border bg-[var(--xq-bg-surface)] xq-text-secondary'
                  }`}
                >
                  每步播报
                </button>
                <button
                  type="button"
                  onClick={() => setTriggerMode('key-moments')}
                  className={`px-2 py-1.5 rounded-md border text-[11px] font-medium cursor-pointer ${
                    triggerMode === 'key-moments'
                      ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/10 text-[var(--xq-accent-gold)]'
                      : 'xq-border bg-[var(--xq-bg-surface)] xq-text-secondary'
                  }`}
                >
                  仅关键手
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-semibold xq-text-secondary flex items-center gap-1">
                <Shield className="w-3 h-3 text-[var(--xq-accent-jade)]" />
                <span>合规模式</span>
                <FieldHint
                  align="right"
                  text="观战析变：播报局势胜率与推荐变着（适合解说他人对局）；自弈禁报招：隐藏胜率与推荐着法，仅做客观点评（适合自己下棋防违规）。"
                />
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setSafetyMode('spectator')}
                  className={`px-2 py-1.5 rounded-md border text-[11px] font-medium cursor-pointer ${
                    safetyMode === 'spectator'
                      ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/10 text-[var(--xq-accent-gold)]'
                      : 'xq-border bg-[var(--xq-bg-surface)] xq-text-secondary'
                  }`}
                >
                  观战析变
                </button>
                <button
                  type="button"
                  onClick={() => setSafetyMode('self-play-safe')}
                  className={`px-2 py-1.5 rounded-md border text-[11px] font-medium cursor-pointer ${
                    safetyMode === 'self-play-safe'
                      ? 'border-[var(--xq-accent-jade)] bg-[var(--xq-accent-jade)]/12 text-[var(--xq-accent-jade)]'
                      : 'xq-border bg-[var(--xq-bg-surface)] xq-text-secondary'
                  }`}
                >
                  自弈禁报招
                </button>
              </div>
            </div>
          </div>

          {/* OBS 透明字幕源（单行紧凑复制条） */}
          <div className="px-2.5 py-2 rounded-md border xq-border bg-[var(--xq-bg-surface)] flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-2 min-w-0">
              <Tv className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
              <span className="font-medium xq-text-secondary shrink-0">OBS 字幕源</span>
              <code className="font-mono-tabular xq-text-muted truncate">
                {config.broadcastOverlayUrl}
              </code>
            </div>
            <button
              type="button"
              onClick={() => handleCopy('overlay', config.broadcastOverlayUrl)}
              className="px-2 py-0.5 rounded xq-btn-secondary text-[11px] inline-flex items-center gap-1 cursor-pointer shrink-0"
            >
              {copiedUrl === 'overlay' ? (
                <Check className="w-3 h-3 text-[var(--xq-accent-jade)]" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
              <span>{copiedUrl === 'overlay' ? '已复制' : '复制'}</span>
            </button>
          </div>

          {/* 高级参数折叠区（防抖/冷却/Session/鉴权/Webhook模板/SSE） */}
          <div>
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="text-[11px] xq-text-muted hover:text-[var(--xq-text-primary)] inline-flex items-center gap-1 cursor-pointer"
            >
              <SlidersHorizontal className="w-3 h-3" />
              <span>高级参数</span>
              {showAdvanced ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </button>

            {showAdvanced && (
              <div className="mt-2 p-2.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] space-y-2.5 text-[11px]">
                <div className="flex items-center gap-4 flex-wrap">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer xq-text-secondary">
                    <input
                      type="checkbox"
                      checked={interruptOnNewMove}
                      onChange={(e) => setInterruptOnNewMove(e.target.checked)}
                      className="accent-[var(--xq-accent-gold)]"
                    />
                    <span>新棋打断旧口播</span>
                  </label>
                  {triggerMode === 'key-moments' && (
                    <label className="inline-flex items-center gap-1.5 xq-text-secondary">
                      <span>关键手波动阈值</span>
                      <input
                        type="number"
                        min={30}
                        max={500}
                        step={20}
                        value={minDeltaDraft}
                        onChange={(e) => setMinDeltaDraft(e.target.value)}
                        className="w-16 px-1.5 py-0.5 rounded border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular xq-text-primary"
                      />
                    </label>
                  )}
                  {targetKind === 'live-talking' && (
                    <label className="inline-flex items-center gap-1.5 xq-text-secondary">
                      <span>Session ID</span>
                      <input
                        type="number"
                        value={sessionIdDraft}
                        onChange={(e) => setSessionIdDraft(e.target.value)}
                        className="w-16 px-1.5 py-0.5 rounded border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular xq-text-primary"
                      />
                    </label>
                  )}
                </div>

                {targetKind === 'generic-webhook' && (
                  <div className="space-y-2 pt-1 border-t xq-border">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <label className="block font-medium xq-text-secondary">
                          Authorization（可选）
                        </label>
                        {b.hasAuthHeader && !clearAuthHeader && (
                          <button
                            type="button"
                            onClick={() => {
                              setAuthHeader('');
                              setClearAuthHeader(true);
                            }}
                            className="text-[11px] xq-text-muted hover:text-[var(--xq-accent-crimson)] cursor-pointer"
                          >
                            清除已保存密钥
                          </button>
                        )}
                      </div>
                      <input
                        type="password"
                        value={authHeader}
                        onChange={(e) => {
                          setAuthHeader(e.target.value);
                          if (e.target.value.trim()) setClearAuthHeader(false);
                        }}
                        placeholder={
                          b.hasAuthHeader && !clearAuthHeader
                            ? '已保存在系统钥匙串（留空保持不变）'
                            : 'Bearer xxx'
                        }
                        className="w-full px-2 py-1 rounded border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular xq-text-primary"
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium xq-text-secondary">JSON Payload 模板</span>
                        <button
                          type="button"
                          onClick={() => setWebhookTemplate(DEFAULT_BROADCAST_WEBHOOK_TEMPLATE)}
                          className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer"
                        >
                          恢复默认
                        </button>
                      </div>
                      <textarea
                        rows={2}
                        value={webhookTemplate}
                        onChange={(e) => setWebhookTemplate(e.target.value)}
                        className="w-full p-1.5 rounded border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular xq-text-primary"
                      />
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 pt-1 border-t xq-border">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="xq-text-secondary shrink-0">实时事件流 (SSE)</span>
                    <code className="font-mono-tabular xq-text-muted truncate">
                      {config.broadcastEventsUrl}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy('events', config.broadcastEventsUrl)}
                    className="px-2 py-0.5 rounded xq-btn-secondary inline-flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    {copiedUrl === 'events' ? (
                      <Check className="w-3 h-3 text-[var(--xq-accent-jade)]" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>{copiedUrl === 'events' ? '已复制' : '复制'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 保存与测试 */}
          <div className="pt-2 border-t xq-border flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!canUseLiveBroadcast || saving}
                onClick={handleSave}
                className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 ${hasUnsavedChanges ? 'xq-btn-primary' : 'xq-btn-secondary'}`}
              >
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                <span>{saving ? '保存中…' : hasUnsavedChanges ? '保存更改' : '保存配置'}</span>
              </button>

              <button
                type="button"
                disabled={!canUseLiveBroadcast || testing}
                onClick={handleTest}
                className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {testing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
                )}
                <span>{testing ? '推送中…' : '测试播报'}</span>
              </button>
            </div>

            {saveNotice && (
              <span className="text-xs text-[var(--xq-accent-jade)] font-medium">✓ {saveNotice}</span>
            )}
          </div>

          {testResult && (
            <div
              className={`px-2.5 py-1.5 rounded-md border text-xs ${
                testResult.ok
                  ? 'border-[var(--xq-accent-jade)]/40 bg-[var(--xq-accent-jade)]/10 text-[var(--xq-accent-jade)]'
                  : 'border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/10 text-[var(--xq-accent-crimson)]'
              }`}
            >
              {testResult.ok ? '✓ ' : '✗ '}
              {testResult.text}
            </div>
          )}

          {errorMsg && (
            <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/10 text-xs text-[var(--xq-accent-crimson)]">
              {errorMsg}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
