import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpenCheck,
  Check,
  Copy,
  Crown,
  KeyRound,
  Loader2,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Send,
  Settings2,
  Sparkles,
  Square,
} from 'lucide-react';

import {
  buildPositionCacheKey,
  COACH_REQUEST_CANCELLED,
  cloudCoachQuota,
  coachCancelRequest,
  coachExplainGameReview,
  coachExplainPosition,
  coachGetConfig,
  getCoachProviderPreset,
  isCoachConfigured,
  isUsingCloudCoach,
  onCoachStreamChunk,
  subscribeCoachConfigChanged,
  type CloudCoachQuotaDto,
  type CoachConfigDto,
  type CoachStyle,
  type EngineCandidateInput,
  type MoveComparisonInput,
} from '../coachBridge';
import type { LiveCoachBroadcastState } from '../hooks/useLiveCoachBroadcast';
import {
  FREE_DAILY_AI_COACH_TRIAL_LIMIT,
  getDailyUsageCount,
  recordDailyUsage,
} from '../utils/featureGate';
import { ThemeSelect } from './ThemeSelect';

export interface CoachPendingAction {
  type: 'position' | 'review';
  nonce: number;
  question?: string;
}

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
  pendingAction?: CoachPendingAction | null;
  onConsumePendingAction?: () => void;
  cloudSignedIn?: boolean;
  canUseAiCoach?: boolean;
  onOpenMembership?: () => void;
  onOpenSettings: () => void;
  onMcpRunningChange?: (running: boolean) => void;
  liveBroadcast?: LiveCoachBroadcastState;
}

interface CachedCommentary {
  commentary: string;
  meta: string;
  ply: number;
  fen: string;
  question: string | null;
}

function buildProviderSig(cfg: CoachConfigDto): string {
  return `${cfg.provider}|${cfg.baseUrl}|${cfg.model}|${cfg.hasApiKey ? '1' : '0'}`;
}

const MAX_SESSION_CACHE = 30;

const STYLE_OPTIONS: { value: CoachStyle; label: string }[] = [
  { value: 'concise', label: '要点' },
  { value: 'teaching', label: '教学' },
  { value: 'commentary', label: '解说' },
];

/** Render inline **bold** segments safely without dangerouslySetInnerHTML. */
function renderInlineBold(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  if (parts.length === 1) return text;
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold xq-text-primary">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

/** Lightweight structured renderer for streaming coach commentary. */
const FormattedCommentary: React.FC<{ text: string; streaming: boolean }> = React.memo(
  ({ text, streaming }) => {
    const lines = text.split('\n');
    return (
      <div className="space-y-1.5 text-[12.5px] leading-[1.7] xq-text-primary break-words">
        {lines.map((rawLine, idx) => {
          const line = rawLine.trim();
          const isLast = idx === lines.length - 1;
          const cursor =
            streaming && isLast ? (
              <span className="inline-block w-1.5 h-3.5 ml-0.5 align-middle bg-[var(--xq-accent-gold)] animate-pulse" />
            ) : null;

          if (!line) {
            return <div key={idx} className="h-1" />;
          }

          if (/^#{1,4}\s+/.test(line)) {
            const heading = line.replace(/^#{1,4}\s+/, '');
            return (
              <div
                key={idx}
                className="pt-1 font-semibold text-[12.5px] text-[var(--xq-accent-gold)]"
              >
                {renderInlineBold(heading)}
                {cursor}
              </div>
            );
          }

          if (/^[-*•]\s+/.test(line)) {
            const body = line.replace(/^[-*•]\s+/, '');
            return (
              <div key={idx} className="flex items-start gap-1.5 pl-1">
                <span className="mt-[0.5em] w-1 h-1 rounded-full bg-[var(--xq-accent-gold)] shrink-0" />
                <span className="flex-1">
                  {renderInlineBold(body)}
                  {cursor}
                </span>
              </div>
            );
          }

          return (
            <p key={idx}>
              {renderInlineBold(line)}
              {cursor}
            </p>
          );
        })}
      </div>
    );
  },
);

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
  pendingAction,
  onConsumePendingAction,
  cloudSignedIn = false,
  canUseAiCoach = true,
  onOpenMembership,
  onOpenSettings,
  onMcpRunningChange,
  liveBroadcast,
}) => {
  const [config, setConfig] = useState<CoachConfigDto | null>(null);
  const [style, setStyle] = useState<CoachStyle>('teaching');
  const [question, setQuestion] = useState('');
  const [loadingMode, setLoadingMode] = useState<'position' | 'review' | null>(null);
  const [commentary, setCommentary] = useState<string | null>(null);
  const [commentaryMeta, setCommentaryMeta] = useState<string | null>(null);
  const [commentaryPly, setCommentaryPly] = useState<number | null>(null);
  const [commentaryQuestion, setCommentaryQuestion] = useState<string | null>(null);
  const [commentaryFromCache, setCommentaryFromCache] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [trialUsedToday, setTrialUsedToday] = useState<number>(() => getDailyUsageCount('aiCoach'));
  const isTrialUser = !canUseAiCoach && cloudSignedIn;
  const trialRemaining = Math.max(0, FREE_DAILY_AI_COACH_TRIAL_LIMIT - trialUsedToday);
  const hasCoachAccess = canUseAiCoach || (isTrialUser && trialRemaining > 0);

  const activeRequestIdRef = useRef<string | null>(null);
  const providerSigRef = useRef<string>('');
  const lastRecalledCacheKeyRef = useRef<string>('');
  const cacheRef = useRef<Map<string, CachedCommentary>>(new Map());
  const stageEndRef = useRef<HTMLDivElement | null>(null);

  // Initial config load + live subscription when user saves in Settings modal
  useEffect(() => {
    let active = true;
    coachGetConfig()
      .then((cfg) => {
        if (!active) return;
        providerSigRef.current = buildProviderSig(cfg);
        setConfig(cfg);
        setStyle(cfg.style);
        onMcpRunningChange?.(cfg.mcpRunning);
      })
      .catch(() => {});

    const unsubscribe = subscribeCoachConfigChanged((nextCfg) => {
      if (!active) return;
      setConfig(nextCfg);
      setStyle(nextCfg.style);
      const nextSig = buildProviderSig(nextCfg);
      if (nextSig !== providerSigRef.current) {
        providerSigRef.current = nextSig;
        setErrorMsg(null);
      }
      onMcpRunningChange?.(nextCfg.mcpRunning);
    });

    return () => {
      active = false;
      unsubscribe();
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

  const configured = isCoachConfigured(config);
  const usingCloud = isUsingCloudCoach(config);
  const [cloudQuota, setCloudQuota] = useState<CloudCoachQuotaDto | null>(null);

  const refreshCloudQuota = useCallback(() => {
    cloudCoachQuota()
      .then((q) => {
        if (q) setCloudQuota(q);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!usingCloud || !hasCoachAccess) {
      setCloudQuota(null);
      return;
    }
    refreshCloudQuota();
  }, [usingCloud, hasCoachAccess, refreshCloudQuota]);

  const currentCacheKey = useMemo(
    () => buildPositionCacheKey(currentFen, style, '', candidates, moveComparison),
    [currentFen, style, candidates, moveComparison],
  );

  // Instant 0ms recall when revisiting a ply that was already explained in this session.
  useEffect(() => {
    if (loadingMode !== null) return;
    if (currentCacheKey === lastRecalledCacheKeyRef.current) return;
    lastRecalledCacheKeyRef.current = currentCacheKey;
    const hit = cacheRef.current.get(currentCacheKey);
    if (hit) {
      setCommentary(hit.commentary);
      setCommentaryMeta(hit.meta);
      setCommentaryPly(hit.ply);
      setCommentaryQuestion(hit.question);
      setCommentaryFromCache(true);
      setErrorMsg(null);
    }
  }, [currentCacheKey, loadingMode]);

  const putCache = useCallback((key: string, entry: CachedCommentary) => {
    const map = cacheRef.current;
    if (map.has(key)) map.delete(key);
    map.set(key, entry);
    if (map.size > MAX_SESSION_CACHE) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  }, []);

  const quickPrompts = useMemo(() => {
    const list: Array<{ label: string; prompt: string }> = [];
    if (moveComparison?.quality && ['缓', '败', '疑'].includes(moveComparison.quality)) {
      list.push({
        label: `为什么是${moveComparison.quality}着？`,
        prompt: `为什么第 ${moveComparison.ply} 手被评为「${moveComparison.quality}」？和引擎推荐着法的核心区别是什么？`,
      });
    }
    if (candidates.length >= 2) {
      list.push({ label: '对比前两变着', prompt: '对比引擎前两条候选主变的优劣与适用风格。' });
    }
    if (list.length === 0) {
      list.push({
        label: '分析当前攻防计划',
        prompt: '结合当前盘面，简述双方最紧迫的攻防矛盾与下一步计划。',
      });
    }
    return list.slice(0, 2);
  }, [moveComparison, candidates.length]);

  const handleCancel = useCallback(async () => {
    const rid = activeRequestIdRef.current;
    activeRequestIdRef.current = null;
    const wasMode = loadingMode;
    setLoadingMode(null);
    setCommentary((prev) => (prev && prev.trim().length > 0 ? prev : null));
    setCommentaryMeta((prev) =>
      wasMode === 'review'
        ? '整盘复盘 · 已停止生成'
        : prev && prev.includes('正在流式生成')
          ? `第 ${currentPly} 手 · 已停止生成`
          : prev,
    );
    await coachCancelRequest(rid ?? undefined);
  }, [loadingMode, currentPly]);

  const handleExplainPosition = useCallback(
    async (opts?: { overrideQuestion?: string; bypassCache?: boolean }) => {
      if (!hasCoachAccess) {
        onOpenMembership?.();
        return;
      }
      const usedInputQuestion = opts?.overrideQuestion === undefined;
      const effectiveQuestion = (usedInputQuestion ? question : opts.overrideQuestion ?? '').trim();
      if (usedInputQuestion && question.length > 0) {
        setQuestion('');
      }
      const cacheKey = buildPositionCacheKey(
        currentFen,
        style,
        effectiveQuestion,
        candidates,
        moveComparison,
      );

      if (!opts?.bypassCache) {
        const cached = cacheRef.current.get(cacheKey);
        if (cached) {
          setCommentary(cached.commentary);
          setCommentaryMeta(cached.meta);
          setCommentaryPly(cached.ply);
          setCommentaryQuestion(cached.question);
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
      setCommentaryQuestion(effectiveQuestion || null);
      setCommentaryFromCache(false);

      try {
        // Yield any in-flight live broadcast LLM call so manual follow-ups don't queue/rate-limit behind it.
        if (liveBroadcast?.enabled && liveBroadcast.narrating) {
          await liveBroadcast.stopNarration().catch(() => {});
          if (activeRequestIdRef.current !== requestId) return;
        }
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
        const meta = `第 ${currentPly} 手 · ${resp.evidence.phaseZh} · ${resp.evidence.candidates.length} 条主变 · ${resp.model} · ${secs}s`;
        setCommentary(resp.commentary);
        setCommentaryMeta(meta);
        setCommentaryPly(currentPly);
        setCommentaryQuestion(effectiveQuestion || null);
        setCommentaryFromCache(false);
        if (isTrialUser) {
          setTrialUsedToday(recordDailyUsage('aiCoach'));
        }
        if (usingCloud) {
          refreshCloudQuota();
        }
        putCache(cacheKey, {
          commentary: resp.commentary,
          meta,
          ply: currentPly,
          fen: currentFen,
          question: effectiveQuestion || null,
        });
      } catch (e) {
        if (activeRequestIdRef.current !== requestId) return;
        const msg = String(e);
        setCommentary((prev) => (prev && prev.trim().length > 0 ? prev : null));
        if (msg.includes(COACH_REQUEST_CANCELLED)) {
          setCommentaryMeta(`第 ${currentPly} 手 · 已停止生成`);
          return;
        }
        setCommentaryMeta((prev) =>
          prev && prev.includes('正在流式生成') ? `第 ${currentPly} 手 · 生成失败` : prev,
        );
        setErrorMsg(msg);
      } finally {
        if (activeRequestIdRef.current === requestId) {
          activeRequestIdRef.current = null;
          setLoadingMode(null);
        }
      }
    },
    [
      question,
      currentFen,
      style,
      candidates,
      moveComparison,
      currentPly,
      startFen,
      movesUci,
      openingNameZh,
      putCache,
      hasCoachAccess,
      isTrialUser,
      usingCloud,
      refreshCloudQuota,
      onOpenMembership,
      liveBroadcast,
    ],
  );

  const handleExplainReview = useCallback(async () => {
    if (!hasCoachAccess) {
      onOpenMembership?.();
      return;
    }
    const effectiveQuestion = question.trim();
    if (question.length > 0) {
      setQuestion('');
    }
    const requestId = `rev-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    activeRequestIdRef.current = requestId;
    setLoadingMode('review');
    setErrorMsg(null);
    setCommentary('');
    setCommentaryMeta('整盘复盘 · 正在流式生成总结…');
    setCommentaryPly(null);
    setCommentaryQuestion(effectiveQuestion || null);
    setCommentaryFromCache(false);

    try {
      if (liveBroadcast?.enabled && liveBroadcast.narrating) {
        await liveBroadcast.stopNarration().catch(() => {});
        if (activeRequestIdRef.current !== requestId) return;
      }
      const resp = await coachExplainGameReview({
        requestId,
        redPlayer: redPlayer ?? '红方',
        blackPlayer: blackPlayer ?? '黑方',
        result: resultText ?? '',
        openingNameZh: openingNameZh ?? null,
        startFen: reviewStartFen ?? startFen,
        movesUci: reviewMovesUci ?? movesUci,
        reviewJson: reviewJson ?? null,
        userQuestion: effectiveQuestion || null,
        style,
        maxTurningPoints: 5,
      });
      if (activeRequestIdRef.current !== requestId) return;
      const secs = (resp.elapsedMs / 1000).toFixed(1);
      setCommentary(resp.commentary);
      setCommentaryMeta(
        `整盘复盘 · ${resp.evidence.totalPlies} 手 · ${resp.evidence.turningPoints.length} 个转折点 · ${resp.model} · ${secs}s`,
      );
      if (isTrialUser) {
        setTrialUsedToday(recordDailyUsage('aiCoach'));
      }
      if (usingCloud) {
        refreshCloudQuota();
      }
    } catch (e) {
      if (activeRequestIdRef.current !== requestId) return;
      const msg = String(e);
      setCommentary((prev) => (prev && prev.trim().length > 0 ? prev : null));
      if (msg.includes(COACH_REQUEST_CANCELLED)) {
        setCommentaryMeta('整盘复盘 · 已停止生成');
        return;
      }
      setCommentaryMeta((prev) =>
        prev && prev.includes('正在流式生成') ? '整盘复盘 · 生成失败' : prev,
      );
      setErrorMsg(msg);
    } finally {
      if (activeRequestIdRef.current === requestId) {
        activeRequestIdRef.current = null;
        setLoadingMode(null);
      }
    }
  }, [
    redPlayer,
    blackPlayer,
    resultText,
    openingNameZh,
    reviewStartFen,
    startFen,
    reviewMovesUci,
    movesUci,
    reviewJson,
    question,
    style,
    hasCoachAccess,
    isTrialUser,
    usingCloud,
    refreshCloudQuota,
    onOpenMembership,
    liveBroadcast,
  ]);

  // Execute contextual actions triggered from GameReviewPanel
  const consumedNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!pendingAction || pendingAction.nonce === consumedNonceRef.current) return;
    if (!config) return; // Wait until config loads
    consumedNonceRef.current = pendingAction.nonce;
    onConsumePendingAction?.();
    if (!hasCoachAccess || !configured) return; // Let user see lock/onboarding card cleanly
    if (pendingAction.type === 'review') {
      void handleExplainReview();
    } else {
      void handleExplainPosition({ overrideQuestion: pendingAction.question ?? '' });
    }
  }, [
    pendingAction,
    config,
    hasCoachAccess,
    configured,
    onConsumePendingAction,
    handleExplainPosition,
    handleExplainReview,
  ]);

  const handleCopyCommentary = async () => {
    if (!commentary) return;
    try {
      await navigator.clipboard.writeText(commentary);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard may be unavailable outside secure context.
    }
  };

  const isStalePly =
    commentary !== null &&
    loadingMode === null &&
    commentaryPly !== null &&
    commentaryPly !== currentPly;

  const isAuthError = Boolean(
    errorMsg && (errorMsg.includes('API Key') || errorMsg.includes('配置') || errorMsg.includes('401')),
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[var(--xq-bg-surface)]">
      {/* 1. 单行顶部状态栏：盘面上下文 + 轻量风格切换 + 模型配置入口 */}
      <div className="px-3.5 py-2 border-b xq-border flex items-center justify-between gap-2 shrink-0 bg-[var(--xq-bg-canvas)]/50">
        <div className="flex items-center gap-1.5 min-w-0 text-xs">
          <span className="font-semibold xq-text-primary shrink-0">
            {currentPly > 0 ? `第 ${currentPly} 手` : '初始局面'}
          </span>
          {openingNameZh && (
            <span
              className="text-xs xq-text-muted truncate"
              title={openingNameZh}
            >
              · {openingNameZh}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {liveBroadcast && (
            <button
              type="button"
              disabled={liveBroadcast.togglingEnabled}
              onClick={() => {
                if (!liveBroadcast.entitled) {
                  onOpenMembership?.();
                  return;
                }
                if (liveBroadcast.enabled) {
                  void liveBroadcast.setBroadcastEnabled(false);
                  return;
                }
                if (!liveBroadcast.endpointConfigured) {
                  onOpenSettings();
                  return;
                }
                void liveBroadcast.setBroadcastEnabled(true);
              }}
              title={
                !liveBroadcast.entitled
                  ? '年卡 / 终身版专属：开启直播 AI 讲棋推流'
                  : liveBroadcast.enabled
                    ? '点击下播（停止直播 AI 讲棋推流）'
                    : liveBroadcast.endpointConfigured
                      ? '一键开播（落子自动推送 AI 讲棋解说）'
                      : '前往设置配置直播 AI 讲棋推流接口'
              }
              className={`h-6 px-2 rounded-full border text-xs inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0 disabled:opacity-60 ${
                liveBroadcast.enabled
                  ? 'border-[var(--xq-accent-crimson)]/50 bg-[var(--xq-accent-crimson)]/12 text-[var(--xq-accent-crimson)] hover:bg-[var(--xq-accent-crimson)]/18'
                  : 'xq-border bg-[var(--xq-bg-surface)] xq-text-secondary hover:border-[var(--xq-accent-gold)] hover:text-[var(--xq-text-primary)]'
              }`}
            >
              <Radio
                className={`w-3 h-3 shrink-0 ${
                  liveBroadcast.enabled ? 'animate-pulse' : 'opacity-75'
                }`}
              />
              <span>
                {liveBroadcast.togglingEnabled
                  ? '切换中'
                  : liveBroadcast.enabled
                    ? '下播'
                    : '开播'}
              </span>
            </button>
          )}

          <ThemeSelect
            ariaLabel="讲解风格"
            value={style}
            onChange={setStyle}
            menuAlign="right"
            containerClassName="w-[4.25rem] shrink-0"
            triggerClassName="h-6 px-2 py-0 text-xs"
            menuMinWidthClass="min-w-[5rem]"
            options={STYLE_OPTIONS}
          />

          {hasCoachAccess ? (
            (() => {
              const providerLabel = usingCloud
                ? '象棋X 云端教练'
                : config
                  ? getCoachProviderPreset(config.provider)?.label || '自定义模型'
                  : '配置模型';
              const quotaSuffix =
                usingCloud && cloudQuota && cloudQuota.dailyLimit > 0
                  ? ` · 今日 ${cloudQuota.remainingToday}/${cloudQuota.dailyLimit}`
                  : '';
              const settingsTitle = usingCloud
                ? cloudQuota && cloudQuota.dailyLimit > 0
                  ? `象棋X 云端 AI 教练（今日剩余 ${cloudQuota.remainingToday}/${cloudQuota.dailyLimit} 次 · 点击切换或配置本地模型）`
                  : '象棋X 云端 AI 教练（点击切换或配置本地模型）'
                : configured && config?.model
                  ? `${providerLabel} · ${config.model}（点击配置 AI 模型与直播推流）`
                  : '配置 AI 模型与直播推流';
              return (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  title={settingsTitle}
                  className={`px-2 py-0.5 rounded-full border text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 ${
                    usingCloud ? 'max-w-[215px]' : 'max-w-[140px]'
                  } ${
                    configured
                      ? 'xq-border bg-[var(--xq-bg-surface)] hover:border-[var(--xq-accent-gold)] xq-text-secondary hover:text-[var(--xq-text-primary)]'
                      : 'border-[var(--xq-accent-amber)]/50 bg-[var(--xq-accent-amber)]/10 text-[var(--xq-accent-amber)] hover:bg-[var(--xq-accent-amber)]/15'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      configured ? 'bg-[var(--xq-accent-jade)]' : 'bg-[var(--xq-accent-amber)]'
                    }`}
                  />
                  <span className="truncate">
                    {configured ? `${providerLabel}${quotaSuffix}` : '配置模型'}
                  </span>
                  <Settings2 className="w-3 h-3 shrink-0 opacity-75" />
                </button>
              );
            })()
          ) : (
            <button
              type="button"
              onClick={() => onOpenMembership?.()}
              title="升级 Pro 会员解锁 AI 教练讲棋"
              className="px-2 py-0.5 rounded-full border border-[var(--xq-accent-gold)]/50 bg-[var(--xq-accent-gold)]/10 text-[var(--xq-accent-gold)] hover:bg-[var(--xq-accent-gold)]/18 text-xs inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0"
            >
              <Crown className="w-3 h-3 shrink-0" />
              <span>Pro 会员</span>
            </button>
          )}
        </div>
      </div>

      {/* 1.5 直播数字人实时状态控制条（仅在开启直播推送时展开） */}
      {liveBroadcast?.enabled && (
        <div className="px-3.5 py-2 border-b xq-border bg-[var(--xq-accent-crimson)]/6 space-y-1.5 shrink-0">
          <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
            <div className="flex items-center gap-1.5 min-w-0">
              <Radio
                className={`w-3.5 h-3.5 shrink-0 ${
                  liveBroadcast.narrating
                    ? 'text-[var(--xq-accent-crimson)] animate-pulse'
                    : liveBroadcast.autoNarrate
                      ? 'text-[var(--xq-accent-jade)]'
                      : 'text-[var(--xq-accent-gold)]'
                }`}
              />
              <span className="font-semibold xq-text-primary shrink-0">
                {liveBroadcast.narrating
                  ? '播报中…'
                  : liveBroadcast.autoNarrate
                    ? '自动跟手中'
                    : '已暂停'}
              </span>
              <span className="xq-text-muted font-mono-tabular truncate">
                {liveBroadcast.sentSegments} 句
                {liveBroadcast.lastLatencyMs != null ? ` · ${liveBroadcast.lastLatencyMs}ms` : ''}
              </span>
            </div>

            <div className="flex items-center gap-1 flex-wrap shrink-0">
              <button
                type="button"
                onClick={() => void liveBroadcast.toggleSafetyMode()}
                title="切换观战/自弈防作弊模式"
                className={`px-1.5 py-0.5 rounded text-xs font-medium border cursor-pointer ${
                  liveBroadcast.config?.broadcast.safetyMode === 'self-play-safe'
                    ? 'border-[var(--xq-accent-jade)]/50 bg-[var(--xq-accent-jade)]/12 text-[var(--xq-accent-jade)]'
                    : 'xq-border bg-[var(--xq-bg-surface)] xq-text-secondary'
                }`}
              >
                {liveBroadcast.config?.broadcast.safetyMode === 'self-play-safe'
                  ? '自弈安全'
                  : '观战'}
              </button>
              <button
                type="button"
                onClick={() => void liveBroadcast.toggleAutoNarrate()}
                title={liveBroadcast.autoNarrate ? '暂停落子自动讲棋' : '恢复落子自动讲棋'}
                className="px-1.5 py-0.5 rounded xq-btn-secondary text-xs inline-flex items-center gap-1 cursor-pointer"
              >
                {liveBroadcast.autoNarrate ? (
                  <>
                    <Pause className="w-3 h-3" />
                    <span>暂停</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3 h-3 text-[var(--xq-accent-jade)]" />
                    <span>恢复</span>
                  </>
                )}
              </button>
              {liveBroadcast.narrating ? (
                <button
                  type="button"
                  onClick={() => void liveBroadcast.stopNarration()}
                  title="立即停止当前播报并清空待播队列"
                  className="px-2 py-0.5 rounded bg-[var(--xq-accent-crimson)]/15 text-[var(--xq-accent-crimson)] hover:bg-[var(--xq-accent-crimson)]/25 text-xs inline-flex items-center gap-1 cursor-pointer"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  <span>停止</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void liveBroadcast.narrateNow()}
                  title={
                    configured
                      ? '立即推送当前局面的 AI 讲棋播报'
                      : '立即使用本地规则模板推送当前局面播报（免模型）'
                  }
                  className="px-2 py-0.5 rounded xq-btn-primary text-xs cursor-pointer"
                >
                  播当前
                </button>
              )}
              <button
                type="button"
                onClick={onOpenSettings}
                title="直播 AI 讲棋推流与触发节奏设置"
                className="p-1 rounded xq-btn-secondary cursor-pointer"
              >
                <Settings2 className="w-3 h-3" />
              </button>
            </div>
          </div>

          {liveBroadcast.lastError && (
            <div className="text-xs text-[var(--xq-accent-crimson)] truncate" title={liveBroadcast.lastError}>
              推送异常：{liveBroadcast.lastError}
            </div>
          )}

          {!liveBroadcast.lastError && liveBroadcast.recentLogs[0] && (
            <div className="text-xs xq-text-secondary line-clamp-2 leading-snug">
              <span className="text-xs xq-text-muted mr-1">
                [第{liveBroadcast.recentLogs[0].ply}手
                {liveBroadcast.recentLogs[0].usedTemplateFallback ? '·模板' : ''}]
              </span>
              {liveBroadcast.recentLogs[0].text}
            </div>
          )}
        </div>
      )}

      {/* 2. 中部滚动主舞台：首次引导 / 就绪快捷卡 / 流式讲解区 */}
      <div className="flex-1 min-h-0 overflow-y-auto xq-scrollbar px-3.5 py-3 space-y-2.5">
        {/* 盘面步数变化提示条（无干扰 1 键刷新） */}
        {hasCoachAccess && isStalePly && (
          <div className="px-2.5 py-1.5 rounded-lg border border-[var(--xq-accent-gold)]/35 bg-[var(--xq-accent-gold)]/10 flex items-center justify-between gap-2 text-xs">
            <span className="xq-text-secondary truncate">
              盘面已切至第 <strong className="xq-text-primary">{currentPly}</strong> 手（下方为第{' '}
              {commentaryPly} 手）
            </span>
            <button
              type="button"
              onClick={() => handleExplainPosition({ overrideQuestion: '' })}
              className="px-2 py-0.5 rounded xq-btn-primary text-xs shrink-0 cursor-pointer"
            >
              讲第 {currentPly} 手
            </button>
          </div>
        )}

        {/* 错误提示卡 */}
        {errorMsg && (
          <div className="p-2.5 rounded-lg border border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/10 space-y-2">
            <div className="text-xs text-[var(--xq-accent-crimson)] leading-relaxed break-words">
              {errorMsg}
            </div>
            {isAuthError && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="px-2.5 py-1 rounded-md xq-btn-primary text-xs inline-flex items-center gap-1 cursor-pointer"
              >
                <KeyRound className="w-3 h-3" />
                <span>前往设置中心配置 API Key</span>
              </button>
            )}
          </div>
        )}

        {isTrialUser && trialRemaining > 0 && (
          <div className="px-2.5 py-1.5 rounded-lg border border-[var(--xq-accent-gold)]/30 bg-[var(--xq-accent-gold)]/8 flex items-center justify-between gap-2 text-[11px]">
            <span className="xq-text-secondary">
              免费体验 · 今日剩余{' '}
              <strong className="xq-text-primary font-mono-tabular">
                {trialRemaining}/{FREE_DAILY_AI_COACH_TRIAL_LIMIT}
              </strong>{' '}
              次
            </span>
            <button
              type="button"
              onClick={() => onOpenMembership?.()}
              className="text-[var(--xq-accent-gold)] hover:underline font-medium cursor-pointer shrink-0"
            >
              升级 Pro 不限次
            </button>
          </div>
        )}

        {/* 状态 0：游客或今日免费体验次数已用完 -> 引导登录 / 升级 */}
        {!hasCoachAccess ? (
          <div className="p-4 rounded-xl border border-[var(--xq-accent-gold)]/35 bg-[var(--xq-bg-canvas)] space-y-3">
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] flex items-center justify-center shrink-0">
                <Crown className="w-4 h-4" />
              </div>
              <div className="space-y-0.5">
                <div className="text-[13px] font-semibold xq-text-primary">
                  {cloudSignedIn ? '今日免费体验已用完' : 'AI 教练讲棋 · 登录免费体验'}
                </div>
                <p className="text-xs xq-text-secondary leading-relaxed">
                  {cloudSignedIn
                    ? `免费账号每日可体验 ${FREE_DAILY_AI_COACH_TRIAL_LIMIT} 次讲棋，升级 Pro 会员即可畅享不限次单步攻防讲解与整盘复盘总结。`
                    : `登录账号即可每日免费体验 ${FREE_DAILY_AI_COACH_TRIAL_LIMIT} 次 AI 教练讲棋（Pro 会员不限次），结合引擎主变与中文棋理校验。`}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => onOpenMembership?.()}
              className="w-full py-2 px-3 rounded-lg xq-btn-primary text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <span>{cloudSignedIn ? '升级 Pro 会员解锁不限次' : '登录免费体验 / 升级 Pro'}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>

            <div className="text-xs xq-text-muted text-center">
              支持 DeepSeek · 通义千问 · OpenAI · 本地 Ollama
            </div>
          </div>
        ) : !configured && commentary === null && loadingMode === null ? (
          <div className="p-4 rounded-xl border xq-border bg-[var(--xq-bg-canvas)] space-y-3">
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] flex items-center justify-center shrink-0">
                <Sparkles className="w-4 h-4" />
              </div>
              <div className="space-y-0.5">
                <div className="text-[13px] font-semibold xq-text-primary">
                  象棋 AI 教练
                </div>
                <p className="text-xs xq-text-secondary leading-relaxed">
                  结合引擎主变讲解每步攻防棋理与整盘复盘。
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onOpenSettings}
              className="w-full py-2 px-3 rounded-lg xq-btn-primary text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <span>配置 AI 模型</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>

            <div className="text-xs xq-text-muted text-center">
              支持 DeepSeek · 通义千问 · OpenAI · 本地 Ollama
            </div>
          </div>
        ) : commentary === null && loadingMode === null ? (
          /* 状态 B：已配置但尚未提问 -> 双核心入口卡 */
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => handleExplainPosition({ overrideQuestion: '' })}
              className="w-full p-3 rounded-xl border xq-border bg-[var(--xq-bg-canvas)] hover:border-[var(--xq-accent-gold)]/70 hover:bg-[var(--xq-bg-hover)]/40 text-left transition-all cursor-pointer group"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] flex items-center justify-center shrink-0">
                    <Sparkles className="w-3.5 h-3.5" />
                  </div>
                  <div>
                    <div className="text-xs font-semibold xq-text-primary group-hover:text-[var(--xq-accent-gold)] transition-colors">
                      讲解当前局面{currentPly > 0 ? `（第 ${currentPly} 手）` : ''}
                    </div>
                    <div className="text-xs xq-text-muted mt-0.5">
                      {candidates.length > 0
                        ? `${candidates.length} 条引擎主变就绪${moveComparison?.quality ? ` · ${moveComparison.quality}` : ''}`
                        : '基于当前盘面讲解（开启引擎更精准）'}
                    </div>
                  </div>
                </div>
                <ArrowRight className="w-3.5 h-3.5 xq-text-muted group-hover:text-[var(--xq-accent-gold)] shrink-0" />
              </div>
            </button>

            <button
              type="button"
              disabled={movesUci.length === 0}
              onClick={() => handleExplainReview()}
              className="w-full p-3 rounded-xl border xq-border bg-[var(--xq-bg-canvas)] hover:border-[var(--xq-accent-jade)]/70 hover:bg-[var(--xq-bg-hover)]/40 text-left transition-all cursor-pointer group disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] flex items-center justify-center shrink-0">
                    <BookOpenCheck className="w-3.5 h-3.5" />
                  </div>
                  <div>
                    <div className="text-xs font-semibold xq-text-primary group-hover:text-[var(--xq-accent-jade)] transition-colors">
                      总结整盘复盘
                    </div>
                    <div className="text-xs xq-text-muted mt-0.5">
                      {movesUci.length === 0
                        ? '走子或导入棋谱后可用'
                        : hasCompletedReview
                          ? '已关联复盘报告，剖析胜负手与漏着'
                          : `基于当前 ${movesUci.length} 手棋谱点评`}
                    </div>
                  </div>
                </div>
                <ArrowRight className="w-3.5 h-3.5 xq-text-muted group-hover:text-[var(--xq-accent-jade)] shrink-0" />
              </div>
            </button>
          </div>
        ) : (
          /* 状态 C：流式/已完成讲解内容卡片 */
          <div className="rounded-xl border xq-border bg-[var(--xq-bg-canvas)] overflow-hidden">
            <div className="px-3 py-2 border-b xq-border flex items-center justify-between gap-2 bg-[var(--xq-bg-subtle)]/50">
              <div className="flex items-center gap-1.5 min-w-0 text-xs xq-text-muted">
                {loadingMode !== null ? (
                  <Loader2 className="w-3 h-3 animate-spin text-[var(--xq-accent-gold)] shrink-0" />
                ) : (
                  <Sparkles className="w-3 h-3 text-[var(--xq-accent-gold)] shrink-0" />
                )}
                <span className="truncate">{commentaryMeta || 'AI 教练讲解'}</span>
                {commentaryFromCache && (
                  <span className="px-1.5 py-0.2 rounded text-xs font-medium bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] shrink-0">
                    秒开
                  </span>
                )}
              </div>

              {loadingMode === null && commentary && (
                <div className="flex items-center gap-1 shrink-0">
                  {commentaryPly !== null && (
                    <button
                      type="button"
                      onClick={() =>
                        handleExplainPosition({
                          overrideQuestion: commentaryQuestion ?? '',
                          bypassCache: true,
                        })
                      }
                      title="重新生成（跳过缓存）"
                      className="p-1 rounded xq-text-muted hover:text-[var(--xq-text-primary)] hover:bg-[var(--xq-bg-hover)] cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleCopyCommentary}
                    title="复制讲解内容"
                    className="p-1 rounded xq-text-muted hover:text-[var(--xq-text-primary)] hover:bg-[var(--xq-bg-hover)] cursor-pointer"
                  >
                    {copied ? (
                      <Check className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              )}
            </div>

            {commentaryQuestion && (
              <div className="px-3 py-1.5 border-b xq-border bg-[var(--xq-bg-surface)]/70 flex items-start gap-1.5 text-xs">
                <span className="shrink-0 font-medium text-[var(--xq-accent-gold)]">追问</span>
                <span className="xq-text-secondary break-words leading-relaxed">
                  {commentaryQuestion}
                </span>
              </div>
            )}

            <div className="p-3">
              {commentary ? (
                <FormattedCommentary text={commentary} streaming={loadingMode !== null} />
              ) : loadingMode !== null ? (
                <div className="flex items-center gap-2 py-2 text-xs xq-text-muted">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--xq-accent-gold)]" />
                  <span>正在结合引擎主变思考中…</span>
                </div>
              ) : (
                <div className="py-1 text-xs xq-text-muted">
                  暂无讲解内容，可点击下方「讲当前」或输入问题重新生成。
                </div>
              )}
            </div>
          </div>
        )}
        <div ref={stageEndRef} />
      </div>

      {/* 3. 底部固定对话输入坞（快捷芯片 + 圆角输入框 + 发送/停止内嵌按钮） */}
      <div className="px-3.5 py-2.5 border-t xq-border bg-[var(--xq-bg-canvas)]/70 space-y-2 shrink-0">
        {hasCoachAccess && configured && loadingMode === null && (
          <div className="flex flex-wrap gap-1">
            {commentary !== null && (
              <>
                <button
                  type="button"
                  onClick={() => handleExplainPosition({ overrideQuestion: '' })}
                  className="px-2 py-0.5 rounded-full border xq-border bg-[var(--xq-bg-surface)] text-xs xq-text-primary hover:border-[var(--xq-accent-gold)] inline-flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <Sparkles className="w-3 h-3 text-[var(--xq-accent-gold)]" />
                  <span>讲当前</span>
                </button>
                <button
                  type="button"
                  disabled={movesUci.length === 0}
                  onClick={() => handleExplainReview()}
                  className="px-2 py-0.5 rounded-full border xq-border bg-[var(--xq-bg-surface)] text-xs xq-text-primary hover:border-[var(--xq-accent-jade)] inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-45"
                >
                  <BookOpenCheck className="w-3 h-3 text-[var(--xq-accent-jade)]" />
                  <span>总结整盘</span>
                </button>
              </>
            )}
            {(commentary === null || isStalePly) &&
              quickPrompts.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  onClick={() => {
                    void handleExplainPosition({ overrideQuestion: chip.prompt });
                  }}
                  className="px-2 py-0.5 rounded-full border xq-border bg-[var(--xq-bg-surface)] text-xs xq-text-secondary hover:border-[var(--xq-accent-gold)]/70 hover:text-[var(--xq-text-primary)] transition-colors cursor-pointer"
                >
                  {chip.label}
                </button>
              ))}
          </div>
        )}

        <div className="relative flex items-center">
          <input
            type="text"
            value={question}
            disabled={!hasCoachAccess || !configured}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && loadingMode === null && hasCoachAccess && configured) {
                e.preventDefault();
                void handleExplainPosition();
              }
            }}
            placeholder={
              !canUseAiCoach
                ? '升级 Pro 会员后可用 AI 教练讲棋'
                : configured
                  ? '追问这步棋、变化或计划…'
                  : '请先配置 AI 模型'
            }
            className="w-full pl-3 pr-10 py-2 rounded-lg border xq-border bg-[var(--xq-bg-surface)] text-xs xq-text-primary placeholder:xq-text-muted focus:outline-none focus:border-[var(--xq-accent-gold)] disabled:opacity-60"
          />

          {loadingMode !== null ? (
            <button
              type="button"
              onClick={handleCancel}
              title="停止生成"
              className="absolute right-1.5 w-7 h-7 rounded-md bg-[var(--xq-accent-crimson)]/15 text-[var(--xq-accent-crimson)] hover:bg-[var(--xq-accent-crimson)]/25 flex items-center justify-center cursor-pointer transition-colors"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              disabled={!hasCoachAccess || !configured}
              onClick={() => handleExplainPosition()}
              title="发送给 AI 教练"
              className="absolute right-1.5 w-7 h-7 rounded-md xq-btn-primary flex items-center justify-center cursor-pointer disabled:opacity-40"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
