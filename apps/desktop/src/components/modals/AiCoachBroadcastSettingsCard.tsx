import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Loader2,
  Radio,
  Send,
  Shield,
  Tv,
} from 'lucide-react';
import {
  BROADCAST_TARGET_PRESETS,
  classifyCoachModel,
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

export interface AiCoachBroadcastSettingsCardProps {
  config: CoachConfigDto;
  onConfigUpdated: (next: CoachConfigDto) => void;
}

export const AiCoachBroadcastSettingsCard: React.FC<AiCoachBroadcastSettingsCardProps> = ({
  config,
  onConfigUpdated,
}) => {
  const b = config.broadcast;

  const [targetKind, setTargetKind] = useState<BroadcastTargetKind>(b.targetKind);
  const [endpointUrl, setEndpointUrl] = useState<string>(b.endpointUrl);
  const [sessionIdDraft, setSessionIdDraft] = useState<string>(String(b.sessionId));
  const [authHeader, setAuthHeader] = useState<string>(b.authHeader);
  const [webhookTemplate, setWebhookTemplate] = useState<string>(
    b.webhookTemplate || DEFAULT_BROADCAST_WEBHOOK_TEMPLATE,
  );
  const [autoNarrate, setAutoNarrate] = useState<boolean>(b.autoNarrate);
  const [triggerMode, setTriggerMode] = useState<BroadcastTriggerMode>(b.triggerMode);
  const [safetyMode, setSafetyMode] = useState<BroadcastSafetyMode>(b.safetyMode);
  const [debounceDraft, setDebounceDraft] = useState<string>(String(b.debounceMs));
  const [cooldownDraft, setCooldownDraft] = useState<string>(String(b.cooldownMs));
  const [interruptOnNewMove, setInterruptOnNewMove] = useState<boolean>(b.interruptOnNewMove);
  const [minDeltaDraft, setMinDeltaDraft] = useState<string>(String(b.minEvalDeltaCp));

  const [showAdvancedTemplate, setShowAdvancedTemplate] = useState(false);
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
    setAuthHeader(b.authHeader);
    setWebhookTemplate(b.webhookTemplate || DEFAULT_BROADCAST_WEBHOOK_TEMPLATE);
    setAutoNarrate(b.autoNarrate);
    setTriggerMode(b.triggerMode);
    setSafetyMode(b.safetyMode);
    setDebounceDraft(String(b.debounceMs));
    setCooldownDraft(String(b.cooldownMs));
    setInterruptOnNewMove(b.interruptOnNewMove);
    setMinDeltaDraft(String(b.minEvalDeltaCp));
  }, [b]);

  const buildDraftPatch = (): Partial<CoachBroadcastConfigDto> => {
    const parsedSession = Number.parseInt(sessionIdDraft, 10);
    const parsedDebounce = Number.parseInt(debounceDraft, 10);
    const parsedCooldown = Number.parseInt(cooldownDraft, 10);
    const parsedDelta = Number.parseInt(minDeltaDraft, 10);
    return {
      targetKind,
      endpointUrl: endpointUrl.trim(),
      sessionId: Number.isFinite(parsedSession) ? parsedSession : 0,
      authHeader: authHeader.trim(),
      webhookTemplate: webhookTemplate.trim() || DEFAULT_BROADCAST_WEBHOOK_TEMPLATE,
      autoNarrate,
      triggerMode,
      safetyMode,
      debounceMs: Number.isFinite(parsedDebounce) ? parsedDebounce : 900,
      cooldownMs: Number.isFinite(parsedCooldown) ? parsedCooldown : 3500,
      interruptOnNewMove,
      minEvalDeltaCp: Number.isFinite(parsedDelta) ? parsedDelta : 100,
    };
  };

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
    setToggling(true);
    setErrorMsg(null);
    try {
      const next = await coachBroadcastSetConfig({
        ...buildDraftPatch(),
        enabled: !b.enabled,
      });
      onConfigUpdated(next);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setToggling(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setErrorMsg(null);
    setSaveNotice(null);
    try {
      const next = await coachBroadcastSetConfig(buildDraftPatch());
      onConfigUpdated(next);
      setSaveNotice('直播数字人配置已保存');
      window.setTimeout(() => setSaveNotice(null), 2400);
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
    <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-3">
      {/* 头部标题与总开关 */}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <Radio className="w-4 h-4 text-[var(--xq-accent-crimson)] shrink-0" />
          <span className="font-semibold text-[0.8125rem] xq-text-primary">
            直播数字人自动讲棋
          </span>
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
            <span>{b.enabled ? (b.autoNarrate ? '直播中 · 自动解说' : '已开启 · 手动触发') : '未开启'}</span>
          </span>
        </div>

        <button
          type="button"
          disabled={toggling}
          onClick={handleToggleEnabled}
          className={`px-3 py-1 rounded-md text-xs font-medium cursor-pointer disabled:opacity-60 ${
            b.enabled ? 'xq-btn-option-active' : 'xq-btn-secondary'
          }`}
        >
          {toggling ? '切换中…' : b.enabled ? '关闭直播推送' : '开启直播推送'}
        </button>
      </div>

      <p className="text-[11px] xq-text-muted leading-relaxed">
        盘面落子稳定后自动生成短句口播，按句流式推送至外部数字人（LiveTalking / Webhook）与本机 OBS 透明字幕源；支持切换右侧栏其他页签时后台持续解说。
      </p>

      {!isCoachConfigured(config) ? (
        <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-jade)]/35 bg-[var(--xq-accent-jade)]/8 text-[11px] xq-text-secondary leading-relaxed">
          当前未配置大模型，将自动启用<strong className="xq-text-primary mx-0.5">本地规则模板播报</strong>（0 延迟免 Key，严格遵守合规模式）；在上方配置快模型后即可升级为 AI 拟人解说。
        </div>
      ) : classifyCoachModel(config.model)?.kind === 'reasoning' ? (
        <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-amber)]/45 bg-[var(--xq-accent-amber)]/10 text-[11px] text-[var(--xq-accent-amber)] leading-relaxed flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>
            当前模型（{config.model}）为深度思考模型，首字较慢且直播易滞后；建议在上方改用 deepseek-chat / qwen-turbo / gpt-4o-mini 等快模型。
          </span>
        </div>
      ) : null}

      {/* 对接目标预设 */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-semibold xq-text-secondary">输出目标</div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {BROADCAST_TARGET_PRESETS.map((preset) => {
            const active = targetKind === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectTarget(preset.id)}
                className={`p-2 rounded-lg border text-left transition-colors cursor-pointer ${
                  active
                    ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/10'
                    : 'xq-border bg-[var(--xq-bg-surface)] hover:bg-[var(--xq-bg-hover)]'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span
                    className={`text-xs font-semibold truncate ${
                      active ? 'text-[var(--xq-accent-gold)]' : 'xq-text-primary'
                    }`}
                  >
                    {preset.label}
                  </span>
                  {preset.badge && (
                    <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] shrink-0">
                      {preset.badge}
                    </span>
                  )}
                </div>
                <div className="text-[10.5px] xq-text-muted mt-0.5 leading-snug">{preset.hint}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 外部数字人连接参数 */}
      {targetKind !== 'local-stream-only' && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div className="sm:col-span-2 space-y-1">
            <label className="block text-[11px] font-semibold xq-text-secondary">
              {targetKind === 'live-talking' ? 'LiveTalking /human 接口地址' : 'Webhook POST 地址'}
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

          {targetKind === 'live-talking' ? (
            <div className="space-y-1">
              <label className="block text-[11px] font-semibold xq-text-secondary">
                Session ID
              </label>
              <input
                type="number"
                value={sessionIdDraft}
                onChange={(e) => setSessionIdDraft(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] text-xs font-mono-tabular xq-text-primary focus:outline-none focus:border-[var(--xq-accent-gold)]"
              />
            </div>
          ) : (
            <div className="space-y-1">
              <label className="block text-[11px] font-semibold xq-text-secondary">
                Authorization（可选）
              </label>
              <input
                type="password"
                value={authHeader}
                onChange={(e) => setAuthHeader(e.target.value)}
                placeholder="Bearer xxx"
                className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] text-xs font-mono-tabular xq-text-primary focus:outline-none focus:border-[var(--xq-accent-gold)]"
              />
            </div>
          )}
        </div>
      )}

      {/* Webhook 自定义 JSON 模板 */}
      {targetKind === 'generic-webhook' && (
        <div className="space-y-1.5">
          <button
            type="button"
            onClick={() => setShowAdvancedTemplate((v) => !v)}
            className="text-[11px] font-medium xq-text-secondary hover:text-[var(--xq-text-primary)] inline-flex items-center gap-1 cursor-pointer"
          >
            <span>自定义 JSON Payload 模板</span>
            {showAdvancedTemplate ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
          {showAdvancedTemplate && (
            <div className="space-y-1">
              <textarea
                rows={3}
                value={webhookTemplate}
                onChange={(e) => setWebhookTemplate(e.target.value)}
                className="w-full p-2 rounded-md border xq-border bg-[var(--xq-bg-surface)] text-[11px] font-mono-tabular xq-text-primary focus:outline-none focus:border-[var(--xq-accent-gold)]"
              />
              <div className="flex items-center justify-between gap-2 flex-wrap text-[10.5px] xq-text-muted">
                <span>
                  可用变量：<code className="xq-text-secondary">{'{{text}}'}</code>、
                  <code className="xq-text-secondary">{'{{ply}}'}</code>、
                  <code className="xq-text-secondary">{'{{interrupt}}'}</code>、
                  <code className="xq-text-secondary">{'{{emotion}}'}</code>、
                  <code className="xq-text-secondary">{'{{opening}}'}</code>、
                  <code className="xq-text-secondary">{'{{eval_zh}}'}</code>（自动安全转义 JSON）
                </span>
                <button
                  type="button"
                  onClick={() => setWebhookTemplate(DEFAULT_BROADCAST_WEBHOOK_TEMPLATE)}
                  className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer shrink-0"
                >
                  恢复默认模板
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 触发策略与合规安全模式 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
        <div className="space-y-1">
          <div className="text-[11px] font-semibold xq-text-secondary">自动触发节奏</div>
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
              每步自动解说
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
              仅关键波动/漏着
            </button>
          </div>
        </div>

        <div className="space-y-1">
          <div className="text-[11px] font-semibold xq-text-secondary flex items-center gap-1">
            <Shield className="w-3 h-3 text-[var(--xq-accent-jade)]" />
            <span>直播合规模式</span>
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
              观战/转播（析主变）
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
              自弈安全（禁报招）
            </button>
          </div>
        </div>
      </div>

      {/* 防抖 / 冷却 / 打断控制 */}
      <div className="flex items-center justify-between flex-wrap gap-2 text-[11px]">
        <div className="flex items-center gap-3 flex-wrap">
          <label className="inline-flex items-center gap-1.5 xq-text-secondary">
            <span>防抖(ms)</span>
            <input
              type="number"
              min={300}
              max={5000}
              step={100}
              value={debounceDraft}
              onChange={(e) => setDebounceDraft(e.target.value)}
              className="w-16 px-1.5 py-0.5 rounded border xq-border bg-[var(--xq-bg-surface)] font-mono-tabular xq-text-primary"
            />
          </label>
          <label className="inline-flex items-center gap-1.5 xq-text-secondary">
            <span>冷却(ms)</span>
            <input
              type="number"
              min={500}
              max={30000}
              step={500}
              value={cooldownDraft}
              onChange={(e) => setCooldownDraft(e.target.value)}
              className="w-16 px-1.5 py-0.5 rounded border xq-border bg-[var(--xq-bg-surface)] font-mono-tabular xq-text-primary"
            />
          </label>
          {triggerMode === 'key-moments' && (
            <label className="inline-flex items-center gap-1.5 xq-text-secondary">
              <span>波动阈值(cp)</span>
              <input
                type="number"
                min={30}
                max={500}
                step={20}
                value={minDeltaDraft}
                onChange={(e) => setMinDeltaDraft(e.target.value)}
                className="w-16 px-1.5 py-0.5 rounded border xq-border bg-[var(--xq-bg-surface)] font-mono-tabular xq-text-primary"
              />
            </label>
          )}
        </div>

        <div className="flex items-center gap-3">
          <label className="inline-flex items-center gap-1.5 cursor-pointer xq-text-secondary">
            <input
              type="checkbox"
              checked={autoNarrate}
              onChange={(e) => setAutoNarrate(e.target.checked)}
              className="accent-[var(--xq-accent-gold)]"
            />
            <span>落子自动讲棋</span>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer xq-text-secondary">
            <input
              type="checkbox"
              checked={interruptOnNewMove}
              onChange={(e) => setInterruptOnNewMove(e.target.checked)}
              className="accent-[var(--xq-accent-gold)]"
            />
            <span>新棋打断旧口播</span>
          </label>
        </div>
      </div>

      {/* 内置 OBS 透明字幕源 + 本地 SSE 事件流地址 */}
      <div className="p-2.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] space-y-1.5">
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="font-semibold xq-text-secondary inline-flex items-center gap-1.5">
            <Tv className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
            <span>OBS 透明字幕浏览器源（开启直播推送即自动可用）</span>
          </span>
          <span className="text-[10.5px] xq-text-muted">
            {config.localServerRunning ? '● 本地服务运行中' : '○ 开启推送后启动'}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
          <code className="font-mono-tabular xq-text-secondary truncate">
            {config.broadcastOverlayUrl}
          </code>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => handleCopy('overlay', config.broadcastOverlayUrl)}
              className="px-2 py-0.5 rounded xq-btn-secondary text-[11px] inline-flex items-center gap-1 cursor-pointer"
            >
              {copiedUrl === 'overlay' ? (
                <Check className="w-3 h-3 text-[var(--xq-accent-jade)]" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
              <span>{copiedUrl === 'overlay' ? '已复制' : '复制 OBS 字幕地址'}</span>
            </button>
            <button
              type="button"
              onClick={() => handleCopy('events', config.broadcastEventsUrl)}
              className="px-2 py-0.5 rounded xq-btn-secondary text-[11px] inline-flex items-center gap-1 cursor-pointer"
            >
              {copiedUrl === 'events' ? (
                <Check className="w-3 h-3 text-[var(--xq-accent-jade)]" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
              <span>{copiedUrl === 'events' ? '已复制' : '复制 SSE 流'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* 保存与测试动作条 */}
      <div className="pt-2 border-t xq-border flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="px-3 py-1.5 rounded-md xq-btn-primary text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
            <span>{saving ? '保存中…' : '保存直播配置'}</span>
          </button>

          <button
            type="button"
            disabled={testing}
            onClick={handleTest}
            className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {testing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
            )}
            <span>{testing ? '推送中…' : '发送测试口播'}</span>
          </button>
        </div>

        {saveNotice && (
          <span className="text-xs text-[var(--xq-accent-jade)] font-medium">✓ {saveNotice}</span>
        )}
      </div>

      {testResult && (
        <div
          className={`px-2.5 py-2 rounded-md border text-xs leading-relaxed ${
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
        <div className="px-2.5 py-2 rounded-md border border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/10 text-xs text-[var(--xq-accent-crimson)]">
          {errorMsg}
        </div>
      )}
    </div>
  );
};
