import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookmarkPlus,
  BookOpenCheck,
  Check,
  Copy,
  Crown,
  KeyRound,
  Loader2,
  MessageSquareText,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Send,
  Settings2,
  Sparkles,
  Square,
} from 'lucide-react';

import {
  buildPositionCacheKey,
  buildReviewCacheKey,
  COACH_REQUEST_CANCELLED,
  cloudCoachQuota,
  coachCancelRequest,
  coachExplainGameReview,
  coachExplainPosition,
  coachGetConfig,
  coachSetConfig,
  getCoachProviderPreset,
  isCoachConfigured,
  isUsingCloudCoach,
  onCoachStreamChunk,
  subscribeCoachConfigChanged,
  tokenizeCoachInlineText,
  type CloudCoachQuotaDto,
  type CoachConfigDto,
  type CoachHistoryMessage,
  type CoachStyle,
  type EngineCandidateInput,
  type MoveComparisonInput,
} from '../coachBridge';
import type { LiveCoachBroadcastState } from '../hooks/useLiveCoachBroadcast';
import type { MoveRecord, MultiPVArrow, Position } from '../types/xiangqi';
import { FREE_DAILY_AI_COACH_CLOUD_LIMIT } from '../utils/featureGate';

export interface CoachPendingAction {
  type: 'position' | 'review';
  nonce: number;
  question?: string;
}

export interface CoachLegalMoveTarget {
  from: Position;
  to: Position;
  notation: string;
  kind: 'current' | 'alternative';
  moveRecord?: MoveRecord;
}

export interface AiCoachPanelProps {
  isVisible?: boolean;
  currentFen: string;
  startFen: string;
  movesUci: string[];
  reviewStartFen?: string;
  reviewMovesUci?: string[];
  currentPly: number;
  totalPlies?: number;
  currentNodeId?: string;
  isVariationActive?: boolean;
  currentMoveRecord?: MoveRecord | null;
  openingNameZh?: string | null;
  redPlayer?: string;
  blackPlayer?: string;
  resultText?: string;
  candidates: EngineCandidateInput[];
  moveComparison: MoveComparisonInput | null;
  reviewJson?: string | null;
  hasCompletedReview: boolean;
  isEngineReady?: boolean;
  isEngineAnalyzing?: boolean;
  onStartEngineAnalysis?: () => void;
  onJumpToPly?: (ply: number) => void;
  onSaveCommentaryToNote?: (
    ply: number,
    rawCommentary: string,
    nodeId?: string,
    isVar?: boolean,
  ) => void;
  legalMoveLookup?: Map<string, CoachLegalMoveTarget>;
  onHoverCoachMove?: (arrow: MultiPVArrow | null) => void;
  onPlayCoachMove?: (target: CoachLegalMoveTarget) => void;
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
  mode: 'position' | 'review';
  ply: number | null;
  fen: string;
  style: CoachStyle;
  question: string | null;
}

interface CoachThreadItem {
  id: string;
  mode: 'position' | 'review';
  ply: number | null;
  nodeId?: string;
  isVariation?: boolean;
  fen: string;
  gameSig: string;
  style: CoachStyle;
  question: string | null;
  content: string;
  meta: string;
  fromCache: boolean;
  cloudFollowupUnsupported?: boolean;
}

function buildProviderSig(cfg: CoachConfigDto): string {
  return `${cfg.provider}|${cfg.baseUrl}|${cfg.model}|${cfg.hasApiKey ? '1' : '0'}`;
}

const MAX_SESSION_CACHE = 40;
const MAX_THREAD_ITEMS = 12;

const STYLE_OPTIONS: { value: CoachStyle; label: string }[] = [
  { value: 'concise', label: '要点' },
  { value: 'teaching', label: '教学' },
  { value: 'commentary', label: '解说' },
];

const STYLE_LABELS: Record<CoachStyle, string> = {
  concise: '要点',
  teaching: '教学',
  commentary: '解说',
};

function qualityBadgeClass(quality?: string | null): string {
  switch (quality) {
    case '败':
      return 'bg-[var(--xq-accent-crimson)]/15 text-[var(--xq-accent-crimson)] border-[var(--xq-accent-crimson)]/35';
    case '缓':
    case '疑':
      return 'bg-[var(--xq-accent-amber)]/15 text-[var(--xq-accent-amber)] border-[var(--xq-accent-amber)]/35';
    case '妙':
    case '优':
      return 'bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] border-[var(--xq-accent-jade)]/35';
    default:
      return 'bg-[var(--xq-bg-subtle)] xq-text-secondary xq-border';
  }
}

interface InlineRenderOpts {
  maxPly: number;
  onJumpToPly?: (ply: number) => void;
  moveLookup?: Map<string, CoachLegalMoveTarget>;
  moveNotations?: ReadonlySet<string>;
  onHoverMove?: (arrow: MultiPVArrow | null) => void;
  onPlayMove?: (target: CoachLegalMoveTarget) => void;
}

/** Render inline tokens: **bold**, clickable `第 N 手` ply links, and clickable/hoverable legal moves. */
function renderInteractiveSegment(
  text: string,
  opts: InlineRenderOpts,
  keyPrefix: string,
): React.ReactNode {
  const tokens = tokenizeCoachInlineText(text, {
    maxPly: opts.maxPly,
    moveNotations: opts.moveNotations,
  });
  if (tokens.length === 1 && tokens[0].kind === 'text') return text;
  return tokens.map((tok, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (tok.kind === 'ply' && opts.onJumpToPly) {
      return (
        <button
          key={key}
          type="button"
          onClick={() => opts.onJumpToPly?.(tok.ply)}
          title={`点击跳转至第 ${tok.ply} 手`}
          className="inline px-1 mx-0.5 rounded bg-[var(--xq-accent-gold)]/12 text-[var(--xq-accent-gold)] hover:bg-[var(--xq-accent-gold)]/22 underline decoration-[var(--xq-accent-gold)]/45 underline-offset-2 font-mono-tabular cursor-pointer transition-colors"
        >
          {tok.text}
        </button>
      );
    }
    if (tok.kind === 'move' && opts.moveLookup) {
      const target = opts.moveLookup.get(tok.notation);
      if (target) {
        const isAlt = target.kind === 'alternative';
        const scoreLabel = isAlt ? `正着 ${target.notation}` : `预览 ${target.notation}`;
        const titleText = opts.onPlayMove
          ? isAlt
            ? `点击退回上一步并试走推荐正着「${target.notation}」（悬停预览）`
            : `点击在主棋盘试走「${target.notation}」（悬停预览）`
          : `悬停在棋盘预览「${target.notation}」`;
        return (
          <button
            key={key}
            type="button"
            onMouseEnter={() =>
              opts.onHoverMove?.({
                rank: 1,
                from: target.from,
                to: target.to,
                scoreText: scoreLabel,
                notation: target.notation,
                isGhostPreview: true,
              })
            }
            onMouseLeave={() => opts.onHoverMove?.(null)}
            onClick={() => opts.onPlayMove?.(target)}
            title={titleText}
            className={`inline px-1 mx-0.5 rounded border transition-colors ${
              opts.onPlayMove ? 'cursor-pointer' : 'cursor-default'
            } ${
              isAlt
                ? 'bg-[var(--xq-accent-gold)]/12 text-[var(--xq-accent-gold)] border-[var(--xq-accent-gold)]/35 hover:bg-[var(--xq-accent-gold)]/22'
                : 'bg-[var(--xq-accent-jade)]/12 text-[var(--xq-accent-jade)] border-[var(--xq-accent-jade)]/35 hover:bg-[var(--xq-accent-jade)]/22'
            }`}
          >
            {tok.text}
          </button>
        );
      }
    }
    return <React.Fragment key={key}>{tok.text}</React.Fragment>;
  });
}

function renderInlineRich(text: string, opts: InlineRenderOpts): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold xq-text-primary">
          {renderInteractiveSegment(part.slice(2, -2), opts, `b${idx}`)}
        </strong>
      );
    }
    return (
      <React.Fragment key={idx}>
        {renderInteractiveSegment(part, opts, `t${idx}`)}
      </React.Fragment>
    );
  });
}

/** Lightweight structured renderer for streaming coach commentary with interactive ply & move links. */
const FormattedCommentary: React.FC<{
  text: string;
  streaming: boolean;
  maxPly: number;
  onJumpToPly?: (ply: number) => void;
  moveLookup?: Map<string, CoachLegalMoveTarget>;
  onHoverMove?: (arrow: MultiPVArrow | null) => void;
  onPlayMove?: (target: CoachLegalMoveTarget) => void;
}> = React.memo(({ text, streaming, maxPly, onJumpToPly, moveLookup, onHoverMove, onPlayMove }) => {
  const moveNotations = useMemo(() => {
    if (!moveLookup || moveLookup.size === 0) return undefined;
    return new Set(moveLookup.keys());
  }, [moveLookup]);

  const inlineOpts = useMemo<InlineRenderOpts>(
    () => ({
      maxPly,
      onJumpToPly,
      moveLookup,
      moveNotations,
      onHoverMove,
      onPlayMove,
    }),
    [maxPly, onJumpToPly, moveLookup, moveNotations, onHoverMove, onPlayMove],
  );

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
              {renderInlineRich(heading, inlineOpts)}
              {cursor}
            </div>
          );
        }

        if (/^[-*•]\s+/.test(line)) {
          const body = line.replace(/^[-*•]\s+/, '');
          return (
            <div key={idx} className="flex items-start gap-1.5 pl-1">
              <span className="mt-[0.55em] w-1 h-1 rounded-full bg-[var(--xq-accent-gold)] shrink-0" />
              <span className="flex-1">
                {renderInlineRich(body, inlineOpts)}
                {cursor}
              </span>
            </div>
          );
        }

        return (
          <p key={idx}>
            {renderInlineRich(line, inlineOpts)}
            {cursor}
          </p>
        );
      })}
    </div>
  );
});

export const AiCoachPanel: React.FC<AiCoachPanelProps> = ({
  isVisible = true,
  currentFen,
  startFen,
  movesUci,
  reviewStartFen,
  reviewMovesUci,
  currentPly,
  totalPlies,
  currentNodeId,
  isVariationActive = false,
  currentMoveRecord = null,
  openingNameZh,
  redPlayer,
  blackPlayer,
  resultText,
  candidates,
  moveComparison,
  reviewJson,
  hasCompletedReview,
  isEngineAnalyzing = false,
  onStartEngineAnalysis,
  onJumpToPly,
  onSaveCommentaryToNote,
  legalMoveLookup,
  onHoverCoachMove,
  onPlayCoachMove,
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
  const [thread, setThread] = useState<CoachThreadItem[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savedNoteId, setSavedNoteId] = useState<string | null>(null);
  const hasCoachAccess = Boolean(cloudSignedIn || canUseAiCoach);

  const activeRequestIdRef = useRef<string | null>(null);
  const activeItemIdRef = useRef<string | null>(null);
  const providerSigRef = useRef<string>('');
  const lastRecalledCacheKeyRef = useRef<string>('');
  const cacheRef = useRef<Map<string, CachedCommentary>>(new Map());
  const stageEndRef = useRef<HTMLDivElement | null>(null);

  const effectiveTotalPlies = totalPlies ?? movesUci.length;
  const effectiveReviewStartFen = reviewStartFen ?? startFen;
  const effectiveReviewMoves = reviewMovesUci ?? movesUci;
  const gameSig = useMemo(() => {
    const head = effectiveReviewMoves.slice(0, 2).join(',');
    return `${effectiveReviewStartFen.trim()}|${redPlayer ?? ''}|${blackPlayer ?? ''}|${head}`;
  }, [effectiveReviewStartFen, redPlayer, blackPlayer, effectiveReviewMoves]);

  // Clear board preview arrow when hiding tab, stepping to another position, or unmounting.
  useEffect(() => {
    onHoverCoachMove?.(null);
  }, [isVisible, currentFen, onHoverCoachMove]);
  useEffect(() => {
    return () => {
      onHoverCoachMove?.(null);
    };
  }, [onHoverCoachMove]);

  // Reset active thread when switching to a genuinely different game (cached entries remain warm).
  const prevGameSigRef = useRef<string>(gameSig);
  useEffect(() => {
    if (prevGameSigRef.current === gameSig) return;
    prevGameSigRef.current = gameSig;
    if (loadingMode === null) {
      setThread([]);
      setErrorMsg(null);
      lastRecalledCacheKeyRef.current = '';
    }
  }, [gameSig, loadingMode]);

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
        const targetId = activeItemIdRef.current;
        if (!targetId) return;
        setThread((prev) =>
          prev.map((item) =>
            item.id === targetId ? { ...item, content: item.content + chunk.delta } : item,
          ),
        );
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

  // Instant 0ms recall when revisiting a position that was already explained in this session.
  useEffect(() => {
    if (loadingMode !== null) return;
    if (currentCacheKey === lastRecalledCacheKeyRef.current) return;
    lastRecalledCacheKeyRef.current = currentCacheKey;
    const hit = cacheRef.current.get(currentCacheKey);
    if (hit && hit.mode === 'position') {
      setThread([
        {
          id: `recall-${Date.now()}`,
          mode: 'position',
          ply: currentPly,
          nodeId: currentNodeId,
          isVariation: isVariationActive,
          fen: currentFen,
          gameSig,
          style: hit.style,
          question: hit.question,
          content: hit.commentary,
          meta: hit.meta,
          fromCache: true,
        },
      ]);
      setErrorMsg(null);
    }
  }, [currentCacheKey, loadingMode, currentPly, currentNodeId, isVariationActive, currentFen, gameSig]);

  const putCache = useCallback((key: string, entry: CachedCommentary) => {
    const map = cacheRef.current;
    if (map.has(key)) map.delete(key);
    map.set(key, entry);
    if (map.size > MAX_SESSION_CACHE) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  }, []);

  const handleStyleChange = useCallback(
    (nextStyle: CoachStyle) => {
      if (nextStyle === style) return;
      setStyle(nextStyle);
      void coachSetConfig({ style: nextStyle }).catch(() => {});
    },
    [style],
  );

  const bestMoveLabel = currentMoveRecord?.bestAlternative || null;
  const moveQuality = currentMoveRecord?.quality ?? moveComparison?.quality ?? null;

  const readyQuickPrompts = useMemo(() => {
    const list: Array<{ label: string; prompt: string }> = [];
    if (moveQuality && ['缓', '败', '疑'].includes(moveQuality)) {
      list.push({
        label: `为什么这步是${moveQuality}着？`,
        prompt: `为什么第 ${currentPly} 手被评为「${moveQuality}」？实战着法的问题出在哪里？`,
      });
      list.push({
        label: bestMoveLabel ? `正着「${bestMoveLabel}」好在哪里？` : '引擎推荐正着好在哪里？',
        prompt: bestMoveLabel
          ? `对比实战与推荐正着「${bestMoveLabel}」，这步正着抓住了什么关键矛盾？`
          : '对比实战着法与引擎推荐正着，核心思路差异是什么？',
      });
    }
    if (candidates.length >= 2 && list.length < 3) {
      list.push({
        label: '对比前两条推荐变着',
        prompt: '对比引擎前两条候选主变的优劣、各自意图与适用风格。',
      });
    }
    if (list.length < 2) {
      list.push({
        label: '当前双方攻防计划是什么？',
        prompt: '结合当前盘面，简述双方最紧迫的攻防矛盾与下一步行棋计划。',
      });
    }
    if (list.length < 3) {
      list.push({
        label: currentPly > 0 ? '盘面有哪些隐藏威胁？' : '先手方应如何布局展开？',
        prompt:
          currentPly > 0
            ? '当前盘面存在哪些直接或潜在的战术威胁（捉子、牵制、叫杀）需要注意？'
            : '当前局面先手方应优先争夺哪些要点，后续如何展开子力？',
      });
    }
    return list.slice(0, 3);
  }, [moveQuality, currentPly, bestMoveLabel, candidates.length]);

  const followUpPrompts = useMemo(() => {
    const latest = thread[thread.length - 1];
    if (!latest) return [];
    if (latest.mode === 'review') {
      return [
        { label: '最该复盘哪一步？', prompt: '本局最值得重点复盘的 1 个关键转折点是哪一手？为什么？' },
        { label: '给 2 条实战改进建议', prompt: '针对本局暴露的弱点，给出 2 条最实用的实战改进建议。' },
      ];
    }
    const list: Array<{ label: string; prompt: string }> = [];
    if (moveQuality && ['缓', '败', '疑'].includes(moveQuality) && !latest.question?.includes('正着')) {
      list.push({
        label: bestMoveLabel ? `正着「${bestMoveLabel}」意图？` : '正着意图是什么？',
        prompt: bestMoveLabel
          ? `请展开说明推荐正着「${bestMoveLabel}」的战术意图与后续应对。`
          : '请展开说明引擎推荐正着的战术意图与后续应对。',
      });
    }
    list.push({
      label: '推演后续几步变化',
      prompt: '基于当前主变，把接下来最关键的 2–3 步攻防来回用大白话讲清楚。',
    });
    if (list.length < 2) {
      list.push({
        label: '一句话总结核心要点',
        prompt: '用一句话提炼当前局面最应该记住的棋理要点。',
      });
    }
    return list.slice(0, 2);
  }, [thread, moveQuality, bestMoveLabel]);

  const buildHistoryFromThread = useCallback(
    (items: CoachThreadItem[], mode: 'position' | 'review'): CoachHistoryMessage[] => {
      const relevant = items.filter((item) =>
        mode === 'position'
          ? item.mode === 'position' && item.fen === currentFen && item.content.trim().length > 0
          : item.mode === 'review' && item.gameSig === gameSig && item.content.trim().length > 0,
      );
      const msgs: CoachHistoryMessage[] = [];
      for (const item of relevant.slice(-2)) {
        if (item.question) {
          msgs.push({ role: 'user', content: item.question });
        }
        msgs.push({ role: 'assistant', content: item.content });
      }
      return msgs.slice(-4);
    },
    [currentFen, gameSig],
  );

  // Auto-scroll to newest reply as messages arrive.
  useEffect(() => {
    if (thread.length > 0 && isVisible) {
      stageEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [thread.length, loadingMode, isVisible]);

  const handleCancel = useCallback(async () => {
    const rid = activeRequestIdRef.current;
    const itemId = activeItemIdRef.current;
    activeRequestIdRef.current = null;
    activeItemIdRef.current = null;
    const wasMode = loadingMode;
    setLoadingMode(null);
    if (itemId) {
      setThread((prev) =>
        prev
          .map((item) => {
            if (item.id !== itemId) return item;
            if (!item.content.trim()) return null;
            return {
              ...item,
              meta:
                wasMode === 'review'
                  ? '整盘复盘 · 已停止生成'
                  : `第 ${item.ply ?? currentPly} 手 · 已停止生成`,
            };
          })
          .filter((item): item is CoachThreadItem => item !== null),
      );
    }
    await coachCancelRequest(rid ?? undefined);
  }, [loadingMode, currentPly]);

  const handleExplainPosition = useCallback(
    async (opts?: {
      overrideQuestion?: string;
      bypassCache?: boolean;
      appendToThread?: boolean;
      replaceItemId?: string;
    }) => {
      if (!hasCoachAccess) {
        onOpenMembership?.();
        return;
      }
      const usedInputQuestion = opts?.overrideQuestion === undefined;
      const effectiveQuestion = (usedInputQuestion ? question : opts.overrideQuestion ?? '').trim();
      if (usedInputQuestion && question.length > 0) {
        setQuestion('');
      }

      const replaceIdx = opts?.replaceItemId
        ? thread.findIndex((it) => it.id === opts.replaceItemId)
        : -1;
      const priorItems =
        replaceIdx >= 0 ? thread.slice(0, replaceIdx) : opts?.appendToThread ? thread : [];
      const history =
        opts?.appendToThread || replaceIdx > 0
          ? buildHistoryFromThread(priorItems, 'position')
          : [];
      const prevAssistantContent =
        priorItems.length > 0
          ? priorItems[priorItems.length - 1]?.content.trim() ?? ''
          : '';
      const cacheKey = buildPositionCacheKey(
        currentFen,
        style,
        effectiveQuestion,
        candidates,
        moveComparison,
      );

      if (!opts?.bypassCache && history.length === 0) {
        const cached = cacheRef.current.get(cacheKey);
        if (cached && cached.mode === 'position') {
          const item: CoachThreadItem = {
            id: `pos-cache-${Date.now()}`,
            mode: 'position',
            ply: currentPly,
            nodeId: currentNodeId,
            isVariation: isVariationActive,
            fen: currentFen,
            gameSig,
            style: cached.style,
            question: cached.question,
            content: cached.commentary,
            meta: cached.meta,
            fromCache: true,
          };
          setThread((prev) => {
            if (replaceIdx >= 0) {
              const next = [...prev];
              next[replaceIdx] = item;
              return next;
            }
            return opts?.appendToThread ? [...prev.slice(-(MAX_THREAD_ITEMS - 1)), item] : [item];
          });
          setErrorMsg(null);
          return;
        }
      }

      const requestId = `pos-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const itemId = opts?.replaceItemId ?? `item-${requestId}`;
      activeRequestIdRef.current = requestId;
      activeItemIdRef.current = itemId;
      setLoadingMode('position');
      setErrorMsg(null);

      const placeholderItem: CoachThreadItem = {
        id: itemId,
        mode: 'position',
        ply: currentPly,
        nodeId: currentNodeId,
        isVariation: isVariationActive,
        fen: currentFen,
        gameSig,
        style,
        question: effectiveQuestion || null,
        content: '',
        meta: `第 ${currentPly} 手 · 正在生成讲解…`,
        fromCache: false,
      };
      setThread((prev) => {
        if (replaceIdx >= 0) {
          const next = [...prev];
          next[replaceIdx] = placeholderItem;
          return next;
        }
        return opts?.appendToThread
          ? [...prev.slice(-(MAX_THREAD_ITEMS - 1)), placeholderItem]
          : [placeholderItem];
      });

      try {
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
          history: history.length > 0 ? history : undefined,
        });
        if (activeRequestIdRef.current !== requestId) return;
        const secs = (resp.elapsedMs / 1000).toFixed(1);
        const candPart =
          resp.evidence.candidates.length > 0 ? ` · ${resp.evidence.candidates.length}变` : '';
        const meta = `第 ${currentPly} 手 · ${resp.evidence.phaseZh}${candPart} · ${secs}s`;
        const duplicateCloudFollowup =
          usingCloud &&
          history.length > 0 &&
          effectiveQuestion.length > 0 &&
          prevAssistantContent.length > 0 &&
          resp.commentary.trim() === prevAssistantContent;
        setThread((prev) =>
          prev.map((item) =>
            item.id === itemId
              ? {
                  ...item,
                  content: resp.commentary,
                  meta,
                  fromCache: Boolean(resp.serverCached),
                  cloudFollowupUnsupported: duplicateCloudFollowup,
                }
              : item,
          ),
        );
        if (usingCloud) {
          refreshCloudQuota();
        }
        if (history.length === 0 && !duplicateCloudFollowup) {
          putCache(cacheKey, {
            commentary: resp.commentary,
            meta,
            mode: 'position',
            ply: currentPly,
            fen: currentFen,
            style,
            question: effectiveQuestion || null,
          });
        }
      } catch (e) {
        if (activeRequestIdRef.current !== requestId) return;
        const msg = String(e);
        setThread((prev) =>
          prev
            .map((item) => {
              if (item.id !== itemId) return item;
              if (!item.content.trim()) return null;
              return {
                ...item,
                meta: msg.includes(COACH_REQUEST_CANCELLED)
                  ? `第 ${currentPly} 手 · 已停止生成`
                  : `第 ${currentPly} 手 · 生成中断`,
              };
            })
            .filter((item): item is CoachThreadItem => item !== null),
        );
        if (!msg.includes(COACH_REQUEST_CANCELLED)) {
          setErrorMsg(msg);
        }
      } finally {
        if (activeRequestIdRef.current === requestId) {
          activeRequestIdRef.current = null;
          activeItemIdRef.current = null;
          setLoadingMode(null);
        }
      }
    },
    [
      question,
      thread,
      buildHistoryFromThread,
      currentFen,
      style,
      candidates,
      moveComparison,
      currentPly,
      currentNodeId,
      isVariationActive,
      gameSig,
      startFen,
      movesUci,
      openingNameZh,
      putCache,
      hasCoachAccess,
      usingCloud,
      refreshCloudQuota,
      onOpenMembership,
      liveBroadcast,
    ],
  );

  const handleExplainReview = useCallback(
    async (opts?: {
      overrideQuestion?: string;
      bypassCache?: boolean;
      appendToThread?: boolean;
      replaceItemId?: string;
    }) => {
      if (!hasCoachAccess) {
        onOpenMembership?.();
        return;
      }
      const usedInputQuestion = opts?.overrideQuestion === undefined;
      const effectiveQuestion = (usedInputQuestion ? question : opts.overrideQuestion ?? '').trim();
      if (usedInputQuestion && question.length > 0) {
        setQuestion('');
      }

      const replaceIdx = opts?.replaceItemId
        ? thread.findIndex((it) => it.id === opts.replaceItemId)
        : -1;
      const priorItems =
        replaceIdx >= 0 ? thread.slice(0, replaceIdx) : opts?.appendToThread ? thread : [];
      const history =
        opts?.appendToThread || replaceIdx > 0
          ? buildHistoryFromThread(priorItems, 'review')
          : [];
      const prevAssistantContent =
        priorItems.length > 0
          ? priorItems[priorItems.length - 1]?.content.trim() ?? ''
          : '';
      const cacheKey = buildReviewCacheKey(
        effectiveReviewStartFen,
        effectiveReviewMoves,
        reviewJson,
        style,
        effectiveQuestion,
      );

      if (!opts?.bypassCache && history.length === 0) {
        const cached = cacheRef.current.get(cacheKey);
        if (cached && cached.mode === 'review') {
          const item: CoachThreadItem = {
            id: `rev-cache-${Date.now()}`,
            mode: 'review',
            ply: null,
            fen: currentFen,
            gameSig,
            style: cached.style,
            question: cached.question,
            content: cached.commentary,
            meta: cached.meta,
            fromCache: true,
          };
          setThread((prev) => {
            if (replaceIdx >= 0) {
              const next = [...prev];
              next[replaceIdx] = item;
              return next;
            }
            return opts?.appendToThread ? [...prev.slice(-(MAX_THREAD_ITEMS - 1)), item] : [item];
          });
          setErrorMsg(null);
          return;
        }
      }

      const requestId = `rev-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const itemId = opts?.replaceItemId ?? `item-${requestId}`;
      activeRequestIdRef.current = requestId;
      activeItemIdRef.current = itemId;
      setLoadingMode('review');
      setErrorMsg(null);

      const placeholderItem: CoachThreadItem = {
        id: itemId,
        mode: 'review',
        ply: null,
        fen: currentFen,
        gameSig,
        style,
        question: effectiveQuestion || null,
        content: '',
        meta: '整盘复盘 · 正在生成总结…',
        fromCache: false,
      };
      setThread((prev) => {
        if (replaceIdx >= 0) {
          const next = [...prev];
          next[replaceIdx] = placeholderItem;
          return next;
        }
        return opts?.appendToThread
          ? [...prev.slice(-(MAX_THREAD_ITEMS - 1)), placeholderItem]
          : [placeholderItem];
      });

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
          startFen: effectiveReviewStartFen,
          movesUci: effectiveReviewMoves,
          reviewJson: reviewJson ?? null,
          userQuestion: effectiveQuestion || null,
          style,
          maxTurningPoints: 5,
          history: history.length > 0 ? history : undefined,
        });
        if (activeRequestIdRef.current !== requestId) return;
        const secs = (resp.elapsedMs / 1000).toFixed(1);
        const meta = `整盘复盘 · ${resp.evidence.totalPlies} 手 · ${resp.evidence.turningPoints.length} 转折 · ${secs}s`;
        const duplicateCloudFollowup =
          usingCloud &&
          history.length > 0 &&
          effectiveQuestion.length > 0 &&
          prevAssistantContent.length > 0 &&
          resp.commentary.trim() === prevAssistantContent;
        setThread((prev) =>
          prev.map((item) =>
            item.id === itemId
              ? {
                  ...item,
                  content: resp.commentary,
                  meta,
                  fromCache: Boolean(resp.serverCached),
                  cloudFollowupUnsupported: duplicateCloudFollowup,
                }
              : item,
          ),
        );
        if (usingCloud) {
          refreshCloudQuota();
        }
        if (history.length === 0 && !duplicateCloudFollowup) {
          putCache(cacheKey, {
            commentary: resp.commentary,
            meta,
            mode: 'review',
            ply: null,
            fen: currentFen,
            style,
            question: effectiveQuestion || null,
          });
        }
      } catch (e) {
        if (activeRequestIdRef.current !== requestId) return;
        const msg = String(e);
        setThread((prev) =>
          prev
            .map((item) => {
              if (item.id !== itemId) return item;
              if (!item.content.trim()) return null;
              return {
                ...item,
                meta: msg.includes(COACH_REQUEST_CANCELLED)
                  ? '整盘复盘 · 已停止生成'
                  : '整盘复盘 · 生成中断',
              };
            })
            .filter((item): item is CoachThreadItem => item !== null),
        );
        if (!msg.includes(COACH_REQUEST_CANCELLED)) {
          setErrorMsg(msg);
        }
      } finally {
        if (activeRequestIdRef.current === requestId) {
          activeRequestIdRef.current = null;
          activeItemIdRef.current = null;
          setLoadingMode(null);
        }
      }
    },
    [
      redPlayer,
      blackPlayer,
      resultText,
      openingNameZh,
      effectiveReviewStartFen,
      effectiveReviewMoves,
      reviewJson,
      question,
      thread,
      buildHistoryFromThread,
      currentFen,
      gameSig,
      style,
      putCache,
      hasCoachAccess,
      usingCloud,
      refreshCloudQuota,
      onOpenMembership,
      liveBroadcast,
    ],
  );

  // Execute contextual actions triggered from GameReviewPanel
  const consumedNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!pendingAction || pendingAction.nonce === consumedNonceRef.current) return;
    if (!config) return;
    consumedNonceRef.current = pendingAction.nonce;
    onConsumePendingAction?.();
    if (!hasCoachAccess || !configured) return;
    if (pendingAction.type === 'review') {
      void handleExplainReview({ overrideQuestion: '' });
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

  const handleCopyItem = async (item: CoachThreadItem) => {
    if (!item.content) return;
    try {
      await navigator.clipboard.writeText(item.content);
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId((prev) => (prev === item.id ? null : prev)), 1600);
    } catch {
      // Clipboard may be unavailable outside secure context.
    }
  };

  const handleSaveItemToNote = (item: CoachThreadItem) => {
    if (!onSaveCommentaryToNote || !item.content || item.mode !== 'position') return;
    const targetPly = item.ply ?? currentPly;
    onSaveCommentaryToNote(targetPly, item.content, item.nodeId, item.isVariation);
    setSavedNoteId(item.id);
    window.setTimeout(() => setSavedNoteId((prev) => (prev === item.id ? null : prev)), 2000);
  };

  const latestItem = thread.length > 0 ? thread[thread.length - 1] : null;
  const isStalePosition =
    latestItem !== null &&
    loadingMode === null &&
    latestItem.mode === 'position' &&
    latestItem.fen !== currentFen;
  const isStyleChanged =
    latestItem !== null &&
    loadingMode === null &&
    !isStalePosition &&
    latestItem.style !== style;

  const handleSendInput = useCallback(
    (overridePrompt?: string) => {
      const q = (overridePrompt ?? question).trim();
      if (latestItem && latestItem.mode === 'review' && latestItem.gameSig === gameSig && q) {
        void handleExplainReview({ overrideQuestion: q, appendToThread: true });
        if (overridePrompt === undefined) setQuestion('');
        return;
      }
      const continueCurrentPosition =
        Boolean(latestItem && latestItem.mode === 'position' && latestItem.fen === currentFen);
      void handleExplainPosition({
        overrideQuestion: overridePrompt,
        appendToThread: continueCurrentPosition && q.length > 0,
      });
    },
    [question, latestItem, gameSig, currentFen, handleExplainReview, handleExplainPosition],
  );

  const isAuthError = Boolean(
    errorMsg && (errorMsg.includes('API Key') || errorMsg.includes('配置') || errorMsg.includes('401')),
  );

  const currentMoveNotations = useMemo(() => {
    if (!legalMoveLookup || legalMoveLookup.size === 0) return undefined;
    return new Set(legalMoveLookup.keys());
  }, [legalMoveLookup]);

  const positionCardSubtitle = useMemo(() => {
    if (candidates.length > 0) {
      return `${candidates.length} 条引擎主变就绪${
        moveQuality ? ` · 含「${moveQuality}」手复盘对比` : ''
      }`;
    }
    if (moveComparison) {
      return bestMoveLabel
        ? `已关联复盘数据（实战 vs 正着 ${bestMoveLabel}）`
        : '已关联复盘评分与着法对比';
    }
    return '基于静态棋形与即时威胁讲解（开启引擎更精准）';
  }, [candidates.length, moveQuality, moveComparison, bestMoveLabel]);

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[var(--xq-bg-surface)]">
      {/* 1. 单行顶部状态栏：风格胶囊（自动持久化） + 模型状态入口 + 重置话题 */}
      <div className="px-3 py-1.5 border-b xq-border flex items-center justify-between gap-2 shrink-0 bg-[var(--xq-bg-canvas)]/50">
        <div
          role="radiogroup"
          aria-label="讲解风格"
          className="inline-flex items-center p-0.5 rounded-md bg-[var(--xq-bg-surface)] border xq-border text-xs shrink-0"
        >
          {STYLE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={style === opt.value}
              onClick={() => handleStyleChange(opt.value)}
              className={`px-2 py-0.5 rounded cursor-pointer whitespace-nowrap transition-colors ${
                style === opt.value
                  ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                  : 'xq-text-muted hover:text-[var(--xq-text-primary)]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 min-w-0 shrink-0">
          {liveBroadcast?.enabled && (
            <button
              type="button"
              disabled={liveBroadcast.togglingEnabled}
              onClick={() => void liveBroadcast.setBroadcastEnabled(false)}
              title="点击下播（停止直播 AI 讲棋推流）"
              className="h-6 px-2 rounded-full border border-[var(--xq-accent-crimson)]/50 bg-[var(--xq-accent-crimson)]/12 text-[var(--xq-accent-crimson)] hover:bg-[var(--xq-accent-crimson)]/18 text-xs inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0 disabled:opacity-60"
            >
              <Radio className="w-3 h-3 shrink-0 animate-pulse" />
              <span>{liveBroadcast.togglingEnabled ? '切换中' : '下播'}</span>
            </button>
          )}

          {hasCoachAccess ? (
            (() => {
              const providerLabel = usingCloud
                ? '云端教练'
                : config
                  ? getCoachProviderPreset(config.provider)?.label || '自定义模型'
                  : '配置模型';
              const creditsSuffix =
                usingCloud && cloudQuota?.creditsBalance && cloudQuota.creditsBalance > 0
                  ? ` · 算力点 ${cloudQuota.creditsBalance}`
                  : '';
              const quotaShort =
                usingCloud && cloudQuota && cloudQuota.dailyLimit > 0
                  ? ` · ${cloudQuota.remainingToday}/${cloudQuota.dailyLimit}`
                  : '';
              const settingsTitle = usingCloud
                ? cloudQuota && cloudQuota.dailyLimit > 0
                  ? `象棋X 云端 AI 教练（今日剩余 ${cloudQuota.remainingToday}/${cloudQuota.dailyLimit} 次${creditsSuffix} · 点击切换或配置自配模型/直播推流）`
                  : '象棋X 云端 AI 教练（点击切换或配置自配模型/直播推流）'
                : configured && config?.model
                  ? `${providerLabel} · ${config.model}（点击配置 AI 模型与直播推流）`
                  : '配置 AI 模型与直播推流';
              return (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  title={settingsTitle}
                  className={`px-2 py-0.5 rounded-full border text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 max-w-[165px] ${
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
                  <span className="truncate font-mono-tabular">
                    {configured ? `${providerLabel}${quotaShort}` : '配置模型'}
                  </span>
                  <Settings2 className="w-3 h-3 shrink-0 opacity-75" />
                </button>
              );
            })()
          ) : (
            <button
              type="button"
              onClick={() => onOpenMembership?.()}
              title="登录免费使用 AI 教练讲棋"
              className="px-2 py-0.5 rounded-full border border-[var(--xq-accent-gold)]/50 bg-[var(--xq-accent-gold)]/10 text-[var(--xq-accent-gold)] hover:bg-[var(--xq-accent-gold)]/18 text-xs inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0"
            >
              <Crown className="w-3 h-3 shrink-0" />
              <span>登录使用</span>
            </button>
          )}

          {thread.length > 0 && loadingMode === null && (
            <button
              type="button"
              onClick={() => {
                setThread([]);
                setErrorMsg(null);
              }}
              title="清空当前对话，返回快捷讲解入口"
              className="w-6 h-6 rounded-md xq-btn-ghost xq-text-muted hover:text-[var(--xq-text-primary)] flex items-center justify-center cursor-pointer shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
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

      {/* 2. 中部滚动主舞台：首次引导 / 就绪上下文区 / 多轮对话流 */}
      <div className="flex-1 min-h-0 overflow-y-auto xq-scrollbar px-3.5 py-3 space-y-2.5">
        {/* 盘面变化提示条（按 FEN 严格判定，兼容同手数变着与换局） */}
        {hasCoachAccess && isStalePosition && (
          <div className="px-2.5 py-1.5 rounded-lg border border-[var(--xq-accent-gold)]/35 bg-[var(--xq-accent-gold)]/10 flex items-center justify-between gap-2 text-xs">
            <span className="xq-text-secondary truncate">
              盘面已切至
              {currentPly > 0 ? (
                <>
                  第 <strong className="xq-text-primary">{currentPly}</strong> 手
                  {currentMoveRecord ? ` ${currentMoveRecord.notation}` : ''}
                </>
              ) : (
                <strong className="xq-text-primary"> 初始局面</strong>
              )}
            </span>
            <button
              type="button"
              onClick={() => void handleExplainPosition({ overrideQuestion: '' })}
              className="px-2 py-0.5 rounded xq-btn-primary text-xs shrink-0 cursor-pointer"
            >
              讲当前局面
            </button>
          </div>
        )}

        {/* 风格切换提示条（不擅自扣额度，1 键按新风格重讲） */}
        {hasCoachAccess && isStyleChanged && latestItem && (
          <div className="px-2.5 py-1.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between gap-2 text-xs">
            <span className="xq-text-secondary truncate">
              已切至「<strong className="xq-text-primary">{STYLE_LABELS[style]}</strong>」风格
            </span>
            <button
              type="button"
              onClick={() => {
                if (latestItem.mode === 'review') {
                  void handleExplainReview({ overrideQuestion: latestItem.question ?? '' });
                } else {
                  void handleExplainPosition({ overrideQuestion: latestItem.question ?? '' });
                }
              }}
              className="px-2 py-0.5 rounded xq-btn-secondary text-xs shrink-0 cursor-pointer hover:border-[var(--xq-accent-gold)]"
            >
              按新风格重讲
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

        {/* 状态 0：未登录 -> 引导登录 */}
        {!hasCoachAccess ? (
          <div className="p-4 rounded-xl border border-[var(--xq-accent-gold)]/35 bg-[var(--xq-bg-canvas)] space-y-3">
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] flex items-center justify-center shrink-0">
                <Crown className="w-4 h-4" />
              </div>
              <div className="space-y-0.5">
                <div className="text-[13px] font-semibold xq-text-primary">
                  AI 教练讲棋 · 登录免费使用
                </div>
                <p className="text-xs xq-text-secondary leading-relaxed">
                  {`登录账号即可免费不限次使用自配 Key / 本地模型，并每日免费体验 ${FREE_DAILY_AI_COACH_CLOUD_LIMIT} 次官方云端免配置 AI 教练。`}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => onOpenMembership?.()}
              className="w-full py-2 px-3 rounded-lg xq-btn-primary text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <span>登录免费使用</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>

            <div className="text-xs xq-text-muted text-center">
              支持 DeepSeek · 通义千问 · OpenAI · 本地 Ollama
            </div>
          </div>
        ) : !configured && thread.length === 0 && loadingMode === null ? (
          <div className="p-4 rounded-xl border xq-border bg-[var(--xq-bg-canvas)] space-y-3">
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] flex items-center justify-center shrink-0">
                <Sparkles className="w-4 h-4" />
              </div>
              <div className="space-y-0.5">
                <div className="text-[13px] font-semibold xq-text-primary">象棋 AI 教练</div>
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
        ) : thread.length === 0 && loadingMode === null ? (
          /* 状态 B：就绪态 -> 聚焦手上下文条 + 双核心动作卡 + 语境快捷提问组 */
          <div className="space-y-3">
            {/* 当前聚焦局面上下文条 */}
            <div className="px-3 py-2 rounded-lg border xq-border bg-[var(--xq-bg-canvas)]/80 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                {currentMoveRecord ? (
                  <>
                    <span className="xq-text-muted font-mono-tabular shrink-0">
                      第 {currentPly} 手
                    </span>
                    <span
                      className={`font-semibold shrink-0 ${
                        currentMoveRecord.piece.camp === 'red'
                          ? 'text-[var(--xq-piece-red-ink,#e06c64)]'
                          : 'xq-text-primary'
                      }`}
                    >
                      {currentMoveRecord.notation}
                    </span>
                    {moveQuality && (
                      <span
                        className={`px-1 py-0.2 rounded border text-[10.5px] font-medium shrink-0 ${qualityBadgeClass(
                          moveQuality,
                        )}`}
                      >
                        {moveQuality}
                      </span>
                    )}
                    {bestMoveLabel && (
                      <span className="xq-text-muted truncate">
                        · 正着{' '}
                        <strong className="font-medium text-[var(--xq-accent-jade)]">
                          {bestMoveLabel}
                        </strong>
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    <span className="font-medium xq-text-primary shrink-0">
                      {effectiveTotalPlies > 0 ? '初始局面' : '残局 / 开局研究'}
                    </span>
                    {openingNameZh && (
                      <span className="xq-text-muted truncate">· {openingNameZh}</span>
                    )}
                  </>
                )}
              </div>

              {candidates.length > 0 ? (
                <span className="text-[11px] text-[var(--xq-accent-jade)] shrink-0 font-mono-tabular">
                  {candidates.length}变就绪
                </span>
              ) : !isEngineAnalyzing && onStartEngineAnalysis ? (
                <button
                  type="button"
                  onClick={onStartEngineAnalysis}
                  title="开启实时引擎分析，为 AI 教练提供精准候选主变"
                  className="px-2 py-0.5 rounded border xq-border bg-[var(--xq-bg-surface)] hover:border-[var(--xq-accent-gold)] text-[11px] xq-text-secondary hover:text-[var(--xq-text-primary)] inline-flex items-center gap-1 shrink-0 cursor-pointer transition-colors"
                >
                  <Play className="w-2.5 h-2.5 fill-current text-[var(--xq-accent-gold)]" />
                  <span>开启引擎</span>
                </button>
              ) : null}
            </div>

            {/* 双核心动作卡 */}
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => void handleExplainPosition({ overrideQuestion: '' })}
                className="w-full p-3 rounded-xl border xq-border bg-[var(--xq-bg-canvas)] hover:border-[var(--xq-accent-gold)]/70 hover:bg-[var(--xq-bg-hover)]/40 text-left transition-all cursor-pointer group"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded-lg bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] flex items-center justify-center shrink-0">
                      <Sparkles className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold xq-text-primary group-hover:text-[var(--xq-accent-gold)] transition-colors truncate">
                        讲解当前局面{currentPly > 0 ? `（第 ${currentPly} 手）` : ''}
                      </div>
                      <div className="text-[11.5px] xq-text-muted mt-0.5 truncate">
                        {positionCardSubtitle}
                      </div>
                    </div>
                  </div>
                  <ArrowRight className="w-3.5 h-3.5 xq-text-muted group-hover:text-[var(--xq-accent-gold)] shrink-0" />
                </div>
              </button>

              <button
                type="button"
                disabled={effectiveReviewMoves.length === 0}
                onClick={() => void handleExplainReview({ overrideQuestion: '' })}
                className="w-full p-3 rounded-xl border xq-border bg-[var(--xq-bg-canvas)] hover:border-[var(--xq-accent-jade)]/70 hover:bg-[var(--xq-bg-hover)]/40 text-left transition-all cursor-pointer group disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded-lg bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] flex items-center justify-center shrink-0">
                      <BookOpenCheck className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold xq-text-primary group-hover:text-[var(--xq-accent-jade)] transition-colors">
                        总结整盘复盘
                      </div>
                      <div className="text-[11.5px] xq-text-muted mt-0.5 truncate">
                        {effectiveReviewMoves.length === 0
                          ? '走子或导入棋谱后可用'
                          : hasCompletedReview
                            ? '已关联复盘报告，剖析胜负手与漏着（支持点击手数跳步）'
                            : `基于当前 ${effectiveReviewMoves.length} 手棋谱点评`}
                      </div>
                    </div>
                  </div>
                  <ArrowRight className="w-3.5 h-3.5 xq-text-muted group-hover:text-[var(--xq-accent-jade)] shrink-0" />
                </div>
              </button>
            </div>

            {/* 语境快捷提问组（内聚在就绪区，消除大片空白割裂感） */}
            <div className="pt-1 space-y-1.5">
              <div className="px-0.5 text-[11px] xq-text-muted flex items-center gap-1">
                <MessageSquareText className="w-3 h-3 opacity-75" />
                <span>直接追问当前局面</span>
              </div>
              <div className="space-y-1">
                {readyQuickPrompts.map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={() => void handleExplainPosition({ overrideQuestion: chip.prompt })}
                    className="w-full px-2.5 py-1.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)]/50 hover:bg-[var(--xq-bg-hover)]/50 hover:border-[var(--xq-accent-gold)]/55 text-left text-xs xq-text-secondary hover:text-[var(--xq-text-primary)] flex items-center justify-between gap-2 transition-colors cursor-pointer group"
                  >
                    <span className="truncate">{chip.label}</span>
                    <ArrowRight className="w-3 h-3 opacity-0 group-hover:opacity-80 text-[var(--xq-accent-gold)] shrink-0 transition-opacity" />
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          /* 状态 C：多轮对话流卡片 */
          <div className="space-y-2.5">
            {thread.map((item, idx) => {
              const isStreamingItem =
                loadingMode !== null && idx === thread.length - 1 && item.id === activeItemIdRef.current;
              const isCurrentFenItem = item.mode === 'position' && item.fen === currentFen;
              const canSaveNote = Boolean(
                onSaveCommentaryToNote &&
                  item.mode === 'position' &&
                  item.content.trim().length > 0 &&
                  !item.cloudFollowupUnsupported &&
                  !isStreamingItem,
              );
              const isNoteSaved = savedNoteId === item.id;
              const isCopied = copiedId === item.id;

              return (
                <div
                  key={item.id}
                  className="rounded-xl border xq-border bg-[var(--xq-bg-canvas)] overflow-hidden"
                >
                  {item.question && (
                    <div className="px-3 py-1.5 border-b xq-border bg-[var(--xq-bg-surface)]/75 flex items-start gap-1.5 text-xs">
                      <span className="shrink-0 font-medium text-[var(--xq-accent-gold)]">问</span>
                      <span className="xq-text-primary break-words leading-relaxed">
                        {renderInteractiveSegment(
                          item.question,
                          {
                            maxPly: effectiveTotalPlies,
                            onJumpToPly,
                            moveLookup: isCurrentFenItem ? legalMoveLookup : undefined,
                            moveNotations: isCurrentFenItem ? currentMoveNotations : undefined,
                            onHoverMove: isCurrentFenItem ? onHoverCoachMove : undefined,
                            onPlayMove: isCurrentFenItem ? onPlayCoachMove : undefined,
                          },
                          `q-${item.id}`,
                        )}
                      </span>
                    </div>
                  )}

                  <div className="px-3 py-1.5 border-b xq-border flex items-center justify-between gap-2 bg-[var(--xq-bg-subtle)]/45">
                    <div className="flex items-center gap-1.5 min-w-0 text-[11.5px] xq-text-muted">
                      {isStreamingItem ? (
                        <Loader2 className="w-3 h-3 animate-spin text-[var(--xq-accent-gold)] shrink-0" />
                      ) : (
                        <Sparkles className="w-3 h-3 text-[var(--xq-accent-gold)] shrink-0" />
                      )}
                      <span className="truncate font-mono-tabular">{item.meta}</span>
                      {item.fromCache && (
                        <span className="px-1 py-0.2 rounded text-[10px] font-medium bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] shrink-0">
                          秒开
                        </span>
                      )}
                    </div>

                    {!isStreamingItem && item.content && (
                      <div className="flex items-center gap-0.5 shrink-0">
                        {canSaveNote && (
                          <button
                            type="button"
                            onClick={() => handleSaveItemToNote(item)}
                            title={`一键存入第 ${item.ply ?? currentPly} 手棋谱批注`}
                            className={`px-1.5 py-0.5 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer transition-colors ${
                              isNoteSaved
                                ? 'text-[var(--xq-accent-jade)] bg-[var(--xq-accent-jade)]/12'
                                : 'xq-text-muted hover:text-[var(--xq-accent-gold)] hover:bg-[var(--xq-bg-hover)]'
                            }`}
                          >
                            {isNoteSaved ? (
                              <>
                                <Check className="w-3 h-3" />
                                <span>已存批注</span>
                              </>
                            ) : (
                              <>
                                <BookmarkPlus className="w-3 h-3" />
                                <span>存批注</span>
                              </>
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (item.mode === 'review') {
                              void handleExplainReview({
                                overrideQuestion: item.question ?? '',
                                bypassCache: true,
                                replaceItemId: item.id,
                              });
                            } else {
                              void handleExplainPosition({
                                overrideQuestion: item.question ?? '',
                                bypassCache: true,
                                replaceItemId: item.id,
                              });
                            }
                          }}
                          title="重新生成此条回答（跳过缓存）"
                          className="p-1 rounded xq-text-muted hover:text-[var(--xq-text-primary)] hover:bg-[var(--xq-bg-hover)] cursor-pointer"
                        >
                          <RefreshCw className="w-3 h-3" />
                        </button>
                        {!item.cloudFollowupUnsupported && (
                          <button
                            type="button"
                            onClick={() => void handleCopyItem(item)}
                            title="复制讲解内容"
                            className="p-1 rounded xq-text-muted hover:text-[var(--xq-text-primary)] hover:bg-[var(--xq-bg-hover)] cursor-pointer"
                          >
                            {isCopied ? (
                              <Check className="w-3 h-3 text-[var(--xq-accent-jade)]" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="p-3">
                    {item.cloudFollowupUnsupported ? (
                      <div className="space-y-2 text-xs">
                        <p className="xq-text-secondary leading-relaxed">
                          当前连接的云端教练服务版本暂未支持多轮自由追问（服务端返回了与上一轮相同的通用缓存讲解）。
                        </p>
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={onOpenSettings}
                            className="px-2.5 py-1 rounded-md xq-btn-secondary hover:border-[var(--xq-accent-gold)] text-xs cursor-pointer"
                          >
                            切换自配模型 / Ollama
                          </button>
                          <span className="text-[11px] xq-text-muted">
                            或待云端服务更新部署后即可直接追问
                          </span>
                        </div>
                      </div>
                    ) : item.content ? (
                      <FormattedCommentary
                        text={item.content}
                        streaming={isStreamingItem}
                        maxPly={effectiveTotalPlies}
                        onJumpToPly={onJumpToPly}
                        moveLookup={isCurrentFenItem ? legalMoveLookup : undefined}
                        onHoverMove={isCurrentFenItem ? onHoverCoachMove : undefined}
                        onPlayMove={isCurrentFenItem ? onPlayCoachMove : undefined}
                      />
                    ) : isStreamingItem ? (
                      <div className="flex items-center gap-2 py-1.5 text-xs xq-text-muted">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--xq-accent-gold)]" />
                        <span>正在结合棋理与引擎主变思考中…</span>
                      </div>
                    ) : (
                      <div className="py-1 text-xs xq-text-muted">
                        暂无讲解内容，可点击下方按钮重新生成。
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div ref={stageEndRef} />
      </div>

      {/* 3. 底部固定对话输入坞（对话态快捷追问芯片 + 圆角输入框 + 发送/停止内嵌按钮） */}
      <div className="px-3.5 py-2.5 border-t xq-border bg-[var(--xq-bg-canvas)]/70 space-y-2 shrink-0">
        {hasCoachAccess && configured && loadingMode === null && thread.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {isStalePosition && (
              <button
                type="button"
                onClick={() => void handleExplainPosition({ overrideQuestion: '' })}
                className="px-2 py-0.5 rounded-full border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/10 text-xs text-[var(--xq-accent-gold)] inline-flex items-center gap-1 transition-colors cursor-pointer"
              >
                <Sparkles className="w-3 h-3" />
                <span>讲第 {currentPly} 手</span>
              </button>
            )}
            {latestItem?.mode !== 'review' && effectiveReviewMoves.length > 0 && (
              <button
                type="button"
                onClick={() => void handleExplainReview({ overrideQuestion: '' })}
                className="px-2 py-0.5 rounded-full border xq-border bg-[var(--xq-bg-surface)] text-xs xq-text-primary hover:border-[var(--xq-accent-jade)] inline-flex items-center gap-1 transition-colors cursor-pointer"
              >
                <BookOpenCheck className="w-3 h-3 text-[var(--xq-accent-jade)]" />
                <span>总结整盘</span>
              </button>
            )}
            {!isStalePosition &&
              followUpPrompts.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  onClick={() => handleSendInput(chip.prompt)}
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
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                loadingMode === null &&
                hasCoachAccess &&
                configured
              ) {
                e.preventDefault();
                handleSendInput();
              }
            }}
            placeholder={
              !hasCoachAccess
                ? '登录后即可使用 AI 教练讲棋'
                : !configured
                  ? '请先配置 AI 模型'
                  : thread.length > 0 && !isStalePosition
                    ? '继续追问这一步的细节或后续变化…'
                    : '追问这步棋、变化或计划…'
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
              onClick={() => handleSendInput()}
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
