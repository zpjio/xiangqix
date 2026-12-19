import { useCallback, useEffect, useRef, useState } from 'react';

import {
  COACH_REQUEST_CANCELLED,
  coachBroadcastNarrateMove,
  coachBroadcastSetConfig,
  coachBroadcastStatus,
  coachBroadcastStop,
  coachGetConfig,
  evaluateLiveNarrationTrigger,
  isCoachConfigured,
  onCoachBroadcastStatus,
  subscribeCoachConfigChanged,
  type BroadcastEmotion,
  type BroadcastSafetyMode,
  type CoachConfigDto,
  type EngineCandidateInput,
  type MoveComparisonInput,
} from '../coachBridge';

export interface LiveBroadcastLogItem {
  id: string;
  ply: number;
  text: string;
  emotion: BroadcastEmotion;
  segmentsPushed: number;
  elapsedMs: number;
  tsMs: number;
  usedTemplateFallback?: boolean;
}

export interface LiveCoachBroadcastState {
  config: CoachConfigDto | null;
  configured: boolean;
  entitled: boolean;
  endpointConfigured: boolean;
  togglingEnabled: boolean;
  enabled: boolean;
  autoNarrate: boolean;
  narrating: boolean;
  sentSegments: number;
  failedSegments: number;
  lastError: string | null;
  lastLatencyMs: number | null;
  recentLogs: LiveBroadcastLogItem[];
  setBroadcastEnabled: (nextEnabled: boolean) => Promise<boolean>;
  toggleAutoNarrate: () => Promise<void>;
  toggleSafetyMode: () => Promise<void>;
  narrateNow: () => Promise<void>;
  stopNarration: () => Promise<void>;
}

export interface UseLiveCoachBroadcastParams {
  currentFen: string;
  startFen: string;
  movesUci: string[];
  currentPly: number;
  openingNameZh?: string | null;
  candidates: EngineCandidateInput[];
  moveComparison: MoveComparisonInput | null;
  /** Suspend automatic narration in non-gameplay workspaces (e.g., board setup). */
  pausedByWorkspace?: boolean;
  /** Whether the user holds Annual / Lifetime membership required for live broadcast. */
  entitled?: boolean;
}

const MAX_RECENT_LOGS = 6;

/**
 * Always-mounted live auto-narrator controller.
 *
 * Lives at `WorkspaceRightSidebar` level so switching right-sidebar tabs
 * (e.g., to Moves or Review while streaming) never interrupts digital-human commentary.
 */
export function useLiveCoachBroadcast(
  params: UseLiveCoachBroadcastParams,
): LiveCoachBroadcastState {
  const { currentFen, currentPly, pausedByWorkspace = false, entitled = true } = params;

  const [config, setConfig] = useState<CoachConfigDto | null>(null);
  const [togglingEnabled, setTogglingEnabled] = useState(false);
  const [narrating, setNarrating] = useState(false);
  const [sentSegments, setSentSegments] = useState(0);
  const [failedSegments, setFailedSegments] = useState(0);
  const [lastError, setLastError] = useState<string | null>(null);
  const [lastLatencyMs, setLastLatencyMs] = useState<number | null>(null);
  const [recentLogs, setRecentLogs] = useState<LiveBroadcastLogItem[]>([]);

  // Latest board snapshot refs so debounced timers always read fresh engine evals.
  const latestRef = useRef(params);
  latestRef.current = params;

  const lastNarratedSigRef = useRef<string>('');
  const lastEvalCpRef = useRef<number | null>(null);
  const lastOpeningRef = useRef<string | null>(null);
  const lastTriggerAtRef = useRef<number>(0);
  const inFlightRef = useRef<boolean>(false);
  const pendingAfterInFlightRef = useRef<boolean>(false);
  const activeRequestIdRef = useRef<string | null>(null);
  const recentUtterancesRef = useRef<string[]>([]);
  const debounceTimerRef = useRef<number | null>(null);
  const cooldownTimerRef = useRef<number | null>(null);
  const runNarrationRef = useRef<
    (opts: { force?: boolean; interrupt?: boolean; configOverride?: CoachConfigDto }) => Promise<void>
  >(async () => {});

  const clearScheduledTimers = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (cooldownTimerRef.current !== null) {
      window.clearTimeout(cooldownTimerRef.current);
      cooldownTimerRef.current = null;
    }
  }, []);

  // Sync config + initial broadcast stats
  useEffect(() => {
    let active = true;
    coachGetConfig()
      .then((cfg) => {
        if (active) setConfig(cfg);
      })
      .catch(() => {});

    coachBroadcastStatus()
      .then((st) => {
        if (!active) return;
        setSentSegments(st.stats.sentSegments);
        setFailedSegments(st.stats.failedSegments);
        setLastError(st.stats.lastError ?? null);
        setLastLatencyMs(st.stats.lastLatencyMs ?? null);
      })
      .catch(() => {});

    const unsubCfg = subscribeCoachConfigChanged((next) => {
      if (active) setConfig(next);
    });

    let unsubStatus: (() => void) | null = null;
    onCoachBroadcastStatus((ev) => {
      if (!active) return;
      setSentSegments(ev.sentSegments);
      setFailedSegments(ev.failedSegments);
      setLastError(ev.lastError ?? null);
      if (typeof ev.lastLatencyMs === 'number') {
        setLastLatencyMs(ev.lastLatencyMs);
      }
    })
      .then((fn) => {
        if (active) unsubStatus = fn;
        else fn();
      })
      .catch(() => {});

    return () => {
      active = false;
      clearScheduledTimers();
      unsubCfg();
      unsubStatus?.();
    };
  }, [clearScheduledTimers]);

  const configured = isCoachConfigured(config);
  const broadcast = config?.broadcast;
  const endpointConfigured = Boolean(
    broadcast &&
      (broadcast.targetKind === 'local-stream-only' || broadcast.endpointUrl.trim().length > 0),
  );
  const enabled = Boolean(entitled && broadcast?.enabled);
  const autoNarrate = Boolean(broadcast?.autoNarrate);

  const runNarration = useCallback(
    async (opts: { force?: boolean; interrupt?: boolean; configOverride?: CoachConfigDto }) => {
      const effectiveConfig = opts.configOverride ?? config;
      if (!entitled || !effectiveConfig || !effectiveConfig.broadcast.enabled) return;
      const cur = latestRef.current;
      const top = cur.candidates[0];
      const topRedCp = typeof top?.redCp === 'number' ? top.redCp : null;
      const evalDeltaCp =
        topRedCp !== null && lastEvalCpRef.current !== null
          ? topRedCp - lastEvalCpRef.current
          : null;
      const openingChanged =
        Boolean(cur.openingNameZh) && cur.openingNameZh !== lastOpeningRef.current;

      if (!opts.force) {
        const decision = evaluateLiveNarrationTrigger({
          triggerMode: effectiveConfig.broadcast.triggerMode,
          minEvalDeltaCp: effectiveConfig.broadcast.minEvalDeltaCp,
          ply: cur.currentPly,
          evalDeltaCp,
          topMate: typeof top?.mate === 'number' ? top.mate : null,
          moveQuality: cur.moveComparison?.quality ?? null,
          openingChanged,
        });
        if (!decision.shouldNarrate) {
          if (topRedCp !== null) lastEvalCpRef.current = topRedCp;
          if (cur.openingNameZh) lastOpeningRef.current = cur.openingNameZh;
          return;
        }
        const elapsedSinceLast = Date.now() - lastTriggerAtRef.current;
        if (!decision.urgent && elapsedSinceLast < effectiveConfig.broadcast.cooldownMs) {
          const waitMs = Math.max(80, effectiveConfig.broadcast.cooldownMs - elapsedSinceLast + 40);
          if (cooldownTimerRef.current !== null) {
            window.clearTimeout(cooldownTimerRef.current);
          }
          cooldownTimerRef.current = window.setTimeout(() => {
            cooldownTimerRef.current = null;
            if (!latestRef.current.pausedByWorkspace) {
              void runNarrationRef.current({ force: false });
            }
          }, waitMs);
          return;
        }
        if (inFlightRef.current && !effectiveConfig.broadcast.interruptOnNewMove && !decision.urgent) {
          pendingAfterInFlightRef.current = true;
          return;
        }
      }

      const sig = `${cur.currentPly}|${cur.currentFen}`;
      if (!opts.force && sig === lastNarratedSigRef.current) {
        return;
      }

      if (cooldownTimerRef.current !== null) {
        window.clearTimeout(cooldownTimerRef.current);
        cooldownTimerRef.current = null;
      }
      pendingAfterInFlightRef.current = false;

      const shouldInterrupt = Boolean(
        opts.interrupt ?? (inFlightRef.current && effectiveConfig.broadcast.interruptOnNewMove),
      );
      lastNarratedSigRef.current = sig;
      lastTriggerAtRef.current = Date.now();
      if (topRedCp !== null) lastEvalCpRef.current = topRedCp;
      if (cur.openingNameZh) lastOpeningRef.current = cur.openingNameZh;

      const requestId = `live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      activeRequestIdRef.current = requestId;
      inFlightRef.current = true;
      setNarrating(true);
      setLastError(null);

      try {
        const resp = await coachBroadcastNarrateMove({
          requestId,
          ply: cur.currentPly,
          fen: cur.currentFen,
          startFen: cur.startFen,
          movesUci: cur.movesUci.slice(0, cur.currentPly),
          openingNameZh: cur.openingNameZh ?? null,
          candidates: cur.candidates,
          moveComparison: cur.moveComparison,
          evalDeltaCp,
          interrupt: shouldInterrupt,
          recentUtterances: recentUtterancesRef.current.slice(-2),
        });
        if (activeRequestIdRef.current !== requestId) return;
        const trimmed = resp.commentary.trim();
        if (trimmed) {
          recentUtterancesRef.current = [...recentUtterancesRef.current.slice(-2), trimmed];
          setRecentLogs((prev) => [
            {
              id: `${cur.currentPly}-${Date.now()}`,
              ply: cur.currentPly,
              text: trimmed,
              emotion: resp.emotion,
              segmentsPushed: resp.segmentsPushed,
              elapsedMs: resp.elapsedMs,
              tsMs: Date.now(),
              usedTemplateFallback: Boolean(resp.usedTemplateFallback),
            },
            ...prev.slice(0, MAX_RECENT_LOGS - 1),
          ]);
        }
      } catch (e) {
        if (activeRequestIdRef.current !== requestId) return;
        const msg = String(e);
        if (!msg.includes(COACH_REQUEST_CANCELLED)) {
          setLastError(msg);
        }
      } finally {
        if (activeRequestIdRef.current === requestId) {
          activeRequestIdRef.current = null;
          inFlightRef.current = false;
          setNarrating(false);
          if (pendingAfterInFlightRef.current && !latestRef.current.pausedByWorkspace) {
            pendingAfterInFlightRef.current = false;
            const latestSnap = latestRef.current;
            const latestSig = `${latestSnap.currentPly}|${latestSnap.currentFen}`;
            if (latestSig !== lastNarratedSigRef.current) {
              if (cooldownTimerRef.current !== null) {
                window.clearTimeout(cooldownTimerRef.current);
              }
              cooldownTimerRef.current = window.setTimeout(() => {
                cooldownTimerRef.current = null;
                void runNarrationRef.current({ force: false });
              }, 120);
            }
          }
        }
      }
    },
    [config, entitled],
  );
  runNarrationRef.current = runNarration;

  // Watch stabilized board moves when live auto-narration is active.
  useEffect(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (!enabled || !autoNarrate || pausedByWorkspace || currentPly <= 0) {
      return;
    }
    const sig = `${currentPly}|${currentFen}`;
    if (sig === lastNarratedSigRef.current) {
      return;
    }
    const delay = broadcast?.debounceMs ?? 900;
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void runNarration({ force: false });
    }, delay);

    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [enabled, autoNarrate, pausedByWorkspace, currentPly, currentFen, broadcast?.debounceMs, runNarration]);

  const toggleAutoNarrate = useCallback(async () => {
    if (!entitled || !config) return;
    const next = !config.broadcast.autoNarrate;
    const updated = await coachBroadcastSetConfig({ autoNarrate: next });
    setConfig(updated);
  }, [config, entitled]);

  const toggleSafetyMode = useCallback(async () => {
    if (!entitled || !config) return;
    const next: BroadcastSafetyMode =
      config.broadcast.safetyMode === 'spectator' ? 'self-play-safe' : 'spectator';
    const updated = await coachBroadcastSetConfig({ safetyMode: next });
    setConfig(updated);
  }, [config, entitled]);

  const narrateNow = useCallback(async () => {
    await runNarration({ force: true, interrupt: true });
  }, [runNarration]);

  const stopNarration = useCallback(async () => {
    clearScheduledTimers();
    pendingAfterInFlightRef.current = false;
    activeRequestIdRef.current = null;
    inFlightRef.current = false;
    setNarrating(false);
    await coachBroadcastStop();
  }, [clearScheduledTimers]);

  const setBroadcastEnabled = useCallback(
    async (nextEnabled: boolean): Promise<boolean> => {
      if (!entitled || !config) return false;
      setTogglingEnabled(true);
      setLastError(null);
      try {
        clearScheduledTimers();
        pendingAfterInFlightRef.current = false;
        lastNarratedSigRef.current = '';
        lastTriggerAtRef.current = 0;
        if (!nextEnabled) {
          activeRequestIdRef.current = null;
          inFlightRef.current = false;
          setNarrating(false);
          await coachBroadcastStop().catch(() => {});
        }
        const updated = await coachBroadcastSetConfig(
          nextEnabled ? { enabled: true, autoNarrate: true } : { enabled: false },
        );
        setConfig(updated);
        if (
          nextEnabled &&
          updated.broadcast.enabled &&
          updated.broadcast.autoNarrate &&
          !latestRef.current.pausedByWorkspace
        ) {
          void runNarration({ force: true, interrupt: true, configOverride: updated });
        }
        return Boolean(updated.broadcast.enabled);
      } catch (e) {
        setLastError(String(e));
        return false;
      } finally {
        setTogglingEnabled(false);
      }
    },
    [clearScheduledTimers, config, entitled, runNarration],
  );

  return {
    config,
    configured,
    entitled,
    endpointConfigured,
    togglingEnabled,
    enabled,
    autoNarrate,
    narrating,
    sentSegments,
    failedSegments,
    lastError,
    lastLatencyMs,
    recentLogs,
    setBroadcastEnabled,
    toggleAutoNarrate,
    toggleSafetyMode,
    narrateNow,
    stopNarration,
  };
}
