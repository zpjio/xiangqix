import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Camera,
  Eye,
  Link2,
  Lock,
  PictureInPicture2,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  X,
  Zap,
} from 'lucide-react';
import {
  clearLinkReopenAfterRestart,
  consumeLinkRestartHint,
  formatHotkeyLabel,
  linkListProfiles,
  linkListTargets,
  linkOpenPermissionSettings,
  linkPermissionsStatus,
  linkPreviewTarget,
  linkReleasePreviewCamera,
  linkRelaunchApp,
  linkSetPreviewEnabled,
  markLinkReopenAfterRestart,
  modelListCatalog,
  onModelInstallProgress,
  type LinkRestartReason,
} from '../../linkBridge';
import type { SyncStudyStrength } from '../../types/xiangqi';
import type {
  LinkConfig,
  LinkMode,
  LinkUiState,
  ModelCatalogItemDto,
  ModelInstallProgressDto,
  OrientationMode,
  OurSideChoice,
  ProfileSummaryDto,
  SessionState,
  SourceSpecDto,
  TargetPreviewDto,
  TargetsListDto,
} from '../../types/link';
import {
  isLinkRecognitionReady,
  shouldAutoCloseLinkModal,
  useLiveLinkPreview,
  type LinkModeSwitchResult,
} from '../../hooks/useLinkController';
import { buildGridLines, LinkCalibrateView } from './LinkCalibrateView';
import {
  LinkAdvancedSettings,
  LinkQuickSettings,
} from './LinkSettings';
import { LinkTargetPicker } from './LinkTargetPicker';

const LAST_TARGET_KEY = 'xiangqix_link_last_target_v1';
const PROFILE_BY_TARGET_KEY = 'xiangqix_link_profile_by_target_v1';
const REMOTE_MODEL_CATALOG_COOLDOWN_MS = 10 * 60 * 1000;
let lastRemoteModelCatalogAt = 0;

function loadSavedProfileForTarget(label: string): string | null {
  if (!label) return null;
  try {
    const raw = localStorage.getItem(PROFILE_BY_TARGET_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, string>;
    const val = map[label];
    return typeof val === 'string' && val.length > 0 ? val : null;
  } catch {
    return null;
  }
}

function saveProfileForTarget(label: string, profileId: string | null) {
  if (!label) return;
  try {
    const raw = localStorage.getItem(PROFILE_BY_TARGET_KEY);
    const map: Record<string, string> = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    if (profileId) {
      map[label] = profileId;
    } else {
      delete map[label];
    }
    localStorage.setItem(PROFILE_BY_TARGET_KEY, JSON.stringify(map));
  } catch {
    /* ignore quota */
  }
}

type StickyTarget = { spec: SourceSpecDto; label: string };
type LinkModalTab = 'setup' | 'calibrate' | 'advanced';

function windowListSignature(res: TargetsListDto): string {
  const wins = res.windows
    .map(
      (w) =>
        `${w.window.id}:${Math.round(w.window.bounds.width)}x${Math.round(w.window.bounds.height)}`,
    )
    .sort()
    .join(',');
  const cams = (res.cameras ?? []).map((c) => c.deviceIndex).join(',');
  return `${wins}|${cams}`;
}

function sameSourceSpec(a: SourceSpecDto | null, b: SourceSpecDto | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'camera' && b.kind === 'camera') {
    return (
      a.value.deviceIndex === b.value.deviceIndex &&
      a.value.width === b.value.width &&
      a.value.height === b.value.height
    );
  }
  return a.value === b.value;
}

function loadStickyTarget(): StickyTarget | null {
  try {
    const raw = localStorage.getItem(LAST_TARGET_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StickyTarget;
    if (!parsed?.spec) return null;
    if (parsed.spec.kind === 'camera') {
      const v = parsed.spec.value;
      if (!v || typeof v.deviceIndex !== 'number') return null;
      return {
        spec: {
          kind: 'camera',
          value: {
            deviceIndex: v.deviceIndex,
            width: typeof v.width === 'number' && v.width > 0 ? v.width : 1280,
            height: typeof v.height === 'number' && v.height > 0 ? v.height : 720,
          },
        },
        label: typeof parsed.label === 'string' ? parsed.label : '',
      };
    }
    if (
      (parsed.spec.kind !== 'window' && parsed.spec.kind !== 'monitor') ||
      typeof parsed.spec.value !== 'number'
    ) {
      return null;
    }
    return {
      spec: parsed.spec,
      label: typeof parsed.label === 'string' ? parsed.label : '',
    };
  } catch {
    return null;
  }
}

function isBrowserAppName(appName: string): boolean {
  const lower = appName.trim().toLowerCase();
  return (
    lower.includes('chrome') ||
    lower.includes('safari') ||
    lower.includes('edge') ||
    lower.includes('firefox') ||
    lower.includes('arc') ||
    lower.includes('brave') ||
    lower.includes('opera') ||
    lower.includes('vivaldi') ||
    lower.includes('浏览器')
  );
}

function saveStickyTarget(spec: SourceSpecDto, label: string) {
  try {
    localStorage.setItem(LAST_TARGET_KEY, JSON.stringify({ spec, label }));
  } catch {
    /* ignore quota */
  }
}

export interface LinkModalProps {
  uiState: LinkUiState;
  linkConfig: LinkConfig;
  currentBoardFen: string;
  initialTab?: 'setup' | 'calibrate';
  canLinkObserve: boolean;
  canLinkCamera?: boolean;
  canLinkAutoPlay: boolean;
  onStartLink: (
    spec: SourceSpecDto,
    label: string,
    profileId?: string | null,
    autoPlay?: boolean,
    initialOrientation?: OrientationMode,
    initialOurSide?: OurSideChoice,
  ) => Promise<void>;
  onStopLink: () => Promise<void>;
  onResumeLink?: () => Promise<boolean>;
  onEnterMiniMode?: () => void;
  onChangeOrientationPref?: (next: {
    orientationMode?: OrientationMode;
    ourSideChoice?: OurSideChoice;
  }) => void;
  onUpdateLinkConfig: (next: LinkConfig) => Promise<LinkConfig>;
  onChangeLinkMode: (mode: LinkMode) => Promise<LinkConfig>;
  onSwitchLinkMode?: (
    mode: LinkMode,
    options?: { acceptRisk?: boolean },
  ) => Promise<LinkModeSwitchResult>;
  onAcceptAutoplayRisk: () => Promise<LinkConfig>;
  onConfirmAutoplaySession: (confirmed: boolean) => Promise<void>;
  onOpenCloudAccountModal: () => void;
  syncStudyStrength?: SyncStudyStrength;
  onChangeSyncStudyStrength?: (strength: SyncStudyStrength) => void;
  onStatus: (msg: string) => void;
  onClose: () => void;
}

export const LinkModal: React.FC<LinkModalProps> = ({
  uiState,
  linkConfig,
  currentBoardFen,
  initialTab,
  canLinkObserve,
  canLinkCamera = true,
  canLinkAutoPlay,
  onStartLink,
  onStopLink,
  onResumeLink,
  onEnterMiniMode,
  onChangeOrientationPref,
  onUpdateLinkConfig,
  onChangeLinkMode,
  onSwitchLinkMode,
  onAcceptAutoplayRisk,
  onConfirmAutoplaySession,
  onOpenCloudAccountModal,
  syncStudyStrength = 'standard',
  onChangeSyncStudyStrength,
  onStatus,
  onClose,
}) => {
  const [tab, setTab] = useState<LinkModalTab>(initialTab ?? 'setup');

  useEffect(() => {
    if (initialTab) {
      setTab(initialTab);
    }
  }, [initialTab]);

  const [targets, setTargets] = useState<TargetsListDto | null>(null);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [selectedSpec, setSelectedSpec] = useState<SourceSpecDto | null>(null);
  const [selectedLabel, setSelectedLabel] = useState('');
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [models, setModels] = useState<ModelCatalogItemDto[]>([]);
  const [pendingAutoPlayConfirm, setPendingAutoPlayConfirm] = useState(false);
  const pendingAutoPlayStartRef = useRef(false);
  const prevTabRef = useRef<LinkModalTab>(tab);
  const [profiles, setProfiles] = useState<ProfileSummaryDto[]>([]);
  const [modelProgressMap, setModelProgressMap] = useState<Record<string, ModelInstallProgressDto>>({});
  const [starting, setStarting] = useState(false);
  const [switchingTarget, setSwitchingTarget] = useState(false);
  const [probeHint, setProbeHint] = useState<string | null>(null);
  const [closeOnAutoplayReady, setCloseOnAutoplayReady] = useState(false);
  const [relaunching, setRelaunching] = useState(false);
  const [restartHint, setRestartHint] = useState<LinkRestartReason | null>(() =>
    consumeLinkRestartHint(),
  );
  const [miniPreview, setMiniPreview] = useState<TargetPreviewDto | null>(null);
  const [miniPreviewLoading, setMiniPreviewLoading] = useState(false);
  const [miniPreviewError, setMiniPreviewError] = useState<string | null>(null);
  const miniPreviewReqIdRef = useRef(0);

  /** Once the user picks a target, auto-recommend must not overwrite it. */
  const userPickedRef = useRef(false);
  const selectedSpecRef = useRef<SourceSpecDto | null>(null);
  const uiStateRef = useRef<LinkUiState>(uiState);
  uiStateRef.current = uiState;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const prevSessionStateRef = useRef<SessionState>(uiState.sessionState);
  const mountedRef = useRef(true);
  const refreshReqIdRef = useRef(0);
  const refreshInFlightRef = useRef(false);
  const livePreview = useLiveLinkPreview();
  const effectiveLivePreview = livePreview ?? uiState.preview;
  const miniPreviewFetchedAtRef = useRef(0);
  const lastRefreshAtRef = useRef(0);
  const lastWindowSigRef = useRef('');
  const modelRefreshReqIdRef = useRef(0);

  // Single authoritative owner of linkSetPreviewEnabled; also pauses when window is hidden/minimized.
  useEffect(() => {
    if (!uiState.active || tab === 'advanced') return;
    const syncPreviewState = () => {
      void linkSetPreviewEnabled(!document.hidden);
    };
    syncPreviewState();
    document.addEventListener('visibilitychange', syncPreviewState);
    return () => {
      document.removeEventListener('visibilitychange', syncPreviewState);
      void linkSetPreviewEnabled(false);
    };
  }, [uiState.active, tab]);

  useEffect(() => {
    const prevSessionState = prevSessionStateRef.current;
    prevSessionStateRef.current = uiState.sessionState;
    if (
      shouldAutoCloseLinkModal({
        prevSessionState,
        sessionState: uiState.sessionState,
        active: uiState.active,
        mode: linkConfig.mode,
        piecesReady: Boolean(uiState.diagnostics?.piecesReady),
        closeOnAutoplayReady,
      })
    ) {
      setCloseOnAutoplayReady(false);
      onCloseRef.current();
    }
  }, [
    uiState.sessionState,
    uiState.active,
    uiState.diagnostics?.piecesReady,
    linkConfig.mode,
    closeOnAutoplayReady,
  ]);

  const setSelection = useCallback((spec: SourceSpecDto | null, label: string) => {
    const prev = selectedSpecRef.current;
    const changed = !sameSourceSpec(prev, spec);
    selectedSpecRef.current = spec;
    setSelectedSpec(spec);
    setSelectedLabel(label);
    if (prev !== null && changed) {
      setSelectedProfileId(loadSavedProfileForTarget(label));
      setMiniPreview(null);
      setMiniPreviewError(null);
    } else if (prev === null && label) {
      const saved = loadSavedProfileForTarget(label);
      if (saved) setSelectedProfileId(saved);
    }
  }, []);

  const selectedCameraLocked = selectedSpec?.kind === 'camera' && !canLinkCamera;
  const selectedWindowCandidate =
    selectedSpec?.kind === 'window'
      ? targets?.windows.find((w) => w.window.id === selectedSpec.value) ?? null
      : null;
  const selectedAppName =
    selectedSpec?.kind === 'camera'
      ? 'camera'
      : selectedSpec?.kind === 'monitor'
        ? 'monitor'
        : (selectedWindowCandidate?.window.appName ?? null);
  const activeVisionModelId = models.find((m) => m.active)?.id ?? null;
  const isSwitchingTarget =
    uiState.active &&
    selectedSpec != null &&
    (uiState.sourceSpec != null
      ? !sameSourceSpec(uiState.sourceSpec, selectedSpec)
      : Boolean(selectedLabel && selectedLabel !== uiState.targetLabel));

  const fetchMiniPreview = useCallback(async () => {
    if (uiState.active || !selectedSpec || selectedCameraLocked) return;
    const reqId = ++miniPreviewReqIdRef.current;
    setMiniPreviewLoading(true);
    setMiniPreviewError(null);
    try {
      const res = await linkPreviewTarget(
        selectedSpec,
        selectedProfileId,
        uiState.orientationMode === 'auto' ? null : uiState.orientationMode,
      );
      if (!mountedRef.current || reqId !== miniPreviewReqIdRef.current) return;
      miniPreviewFetchedAtRef.current = Date.now();
      setMiniPreview(res);
      if (selectedSpec.kind === 'window') {
        const winId = selectedSpec.value;
        const detected = Boolean(res.piecesReady);
        setTargets((prev) => {
          if (!prev) return prev;
          let changed = false;
          const nextWindows = prev.windows.map((item) => {
            if (item.window.id !== winId) return item;
            const nextScore = detected ? Math.max(item.boardScore ?? 0, 0.85) : null;
            if (
              item.thumbnailBase64 === res.jpegBase64 &&
              item.boardScore === nextScore
            ) {
              return item;
            }
            changed = true;
            return {
              ...item,
              thumbnailBase64: res.jpegBase64,
              boardScore: nextScore,
            };
          });
          const nextRecId =
            !detected && prev.recommendedWindowId === winId ? null : prev.recommendedWindowId;
          if (!changed && nextRecId === prev.recommendedWindowId) return prev;
          return {
            ...prev,
            recommendedWindowId: nextRecId,
            windows: nextWindows,
          };
        });
      }
    } catch (e) {
      if (!mountedRef.current || reqId !== miniPreviewReqIdRef.current) return;
      setMiniPreview(null);
      setMiniPreviewError(String(e).replace(/^Error:\s*/, ''));
    } finally {
      if (mountedRef.current && reqId === miniPreviewReqIdRef.current) {
        setMiniPreviewLoading(false);
      }
    }
  }, [uiState.active, selectedSpec, selectedCameraLocked, selectedProfileId, uiState.orientationMode]);

  useEffect(() => {
    if (selectedCameraLocked) {
      setMiniPreview(null);
      setMiniPreviewError(null);
      setMiniPreviewLoading(false);
      void linkReleasePreviewCamera().catch(() => {});
      return;
    }
    if (selectedSpec?.kind !== 'camera') {
      void linkReleasePreviewCamera().catch(() => {});
    }
    if (tab !== 'setup' || uiState.active || !selectedSpec) return;
    void fetchMiniPreview();
  }, [tab, uiState.active, selectedSpec, selectedCameraLocked, fetchMiniPreview]);

  useEffect(() => {
    return () => {
      void linkReleasePreviewCamera().catch(() => {});
    };
  }, []);

  const applyTargetList = useCallback(
    (res: TargetsListDto, probed: boolean) => {
      lastWindowSigRef.current = windowListSignature(res);
      lastRefreshAtRef.current = Date.now();
      setTargets(res);
      const currentSpec = selectedSpecRef.current;
      // Drop sticky window pick if that window id no longer exists (app relaunch).
      if (userPickedRef.current && currentSpec?.kind === 'window') {
        const stillThere = res.windows.some((w) => w.window.id === currentSpec.value);
        if (!stillThere) {
          userPickedRef.current = false;
          setSelection(null, '');
          setProbeHint('上次窗口已失效，请重新点选');
        }
      } else if (userPickedRef.current && currentSpec?.kind === 'camera') {
        const stillThere = (res.cameras ?? []).some(
          (c) => c.deviceIndex === currentSpec.value.deviceIndex,
        );
        if (!stillThere) {
          userPickedRef.current = false;
          setSelection(null, '');
          setProbeHint('上次选择的摄像头已断开，请重新点选');
        }
      } else if (userPickedRef.current && currentSpec?.kind === 'monitor') {
        const stillThere = res.monitors.some((m) => m.id === currentSpec.value);
        if (!stillThere) {
          userPickedRef.current = false;
          setSelection(null, '');
          setProbeHint('上次选择的屏幕已断开，请重新点选');
        }
      }
      const scored = res.windows.filter(
        (w) => w.boardScore != null && w.boardScore >= 0.35,
      );
      if (probed) {
        if (res.recommendedWindowId != null && !userPickedRef.current) {
          const hit = res.windows.find((w) => w.window.id === res.recommendedWindowId);
          if (hit) {
            setSelection({ kind: 'window', value: hit.window.id }, hit.window.title);
            setProbeHint('已自动选中');
            return;
          }
        }
        if (scored.length === 1 && !userPickedRef.current) {
          const only = scored[0]!;
          setSelection({ kind: 'window', value: only.window.id }, only.window.title);
          setProbeHint('已自动选中');
          return;
        }
        // Only restore the previous target if it is actually live in the current scan.
        if (!userPickedRef.current && !selectedSpecRef.current) {
          const sticky = loadStickyTarget();
          if (sticky?.spec.kind === 'window') {
            const hit = res.windows.find((w) => w.window.id === sticky.spec.value);
            const hasBoard = hit?.boardScore != null && hit.boardScore >= 0.35;
            const staleBrowserTab =
              hit != null &&
              isBrowserAppName(hit.window.appName) &&
              Boolean(sticky.label) &&
              hit.window.title !== sticky.label &&
              !hasBoard;
            if (hit && !staleBrowserTab) {
              userPickedRef.current = true;
              setSelection({ kind: 'window', value: hit.window.id }, hit.window.title);
              setProbeHint('已恢复上次窗口');
              return;
            }
          } else if (sticky?.spec.kind === 'camera') {
            const cameraSpec = sticky.spec;
            const hit = (res.cameras ?? []).find(
              (c) => c.deviceIndex === cameraSpec.value.deviceIndex,
            );
            if (hit) {
              userPickedRef.current = true;
              setSelection(cameraSpec, `摄像头：${hit.name}`);
              setProbeHint('已恢复上次摄像头');
              return;
            }
          } else if (sticky?.spec.kind === 'monitor') {
            const hit = res.monitors.find((m) => m.id === sticky.spec.value);
            if (hit) {
              userPickedRef.current = true;
              setSelection(sticky.spec, `全屏：${hit.name}`);
              setProbeHint('已恢复上次屏幕');
              return;
            }
          }
        }
        if (scored.length > 1) {
          setProbeHint(`识别到 ${scored.length} 个棋盘`);
        } else if (scored.length === 0) {
          setProbeHint(
            res.windows.length > 0
              ? '未见棋盘，可直接点选'
              : '未发现窗口，请先打开象棋',
          );
        } else {
          setProbeHint(null);
        }
      } else if (!userPickedRef.current && !selectedSpecRef.current) {
        setProbeHint(
          res.windows.length > 0
            ? '请点选目标窗口'
            : '未发现窗口，请先打开象棋',
        );
      }
    },
    [setSelection],
  );

  const refreshTargets = useCallback(
    async (silent = false) => {
      const reqId = ++refreshReqIdRef.current;
      refreshInFlightRef.current = true;
      if (!silent) {
        setLoadingTargets(true);
        setProbeHint('扫描中…');
      }
      try {
        const res = await linkListTargets(true, false);
        if (!mountedRef.current || reqId !== refreshReqIdRef.current) return;
        applyTargetList(res, true);
      } catch (e) {
        if (!mountedRef.current || reqId !== refreshReqIdRef.current) return;
        if (!silent) {
          onStatus(`枚举目标失败：${String(e)}`);
          setProbeHint('枚举窗口失败，请检查屏幕录制权限后重试。');
        }
      } finally {
        if (reqId === refreshReqIdRef.current) {
          refreshInFlightRef.current = false;
          if (mountedRef.current && !silent) {
            setLoadingTargets(false);
          }
        }
      }
    },
    [applyTargetList, onStatus],
  );

  // Auto-refresh targets & selected preview when the app regains focus/visibility,
  // when returning from calibrate/advanced tabs, and via lightweight metadata-only polling.
  useEffect(() => {
    const prevTab = prevTabRef.current;
    prevTabRef.current = tab;
    if (tab !== 'setup') return;

    if (prevTab !== 'setup' && !uiState.active) {
      void refreshTargets(true);
      if (selectedSpecRef.current) {
        void fetchMiniPreview();
      }
    }

    if (uiState.active) return;

    const triggerActiveRefresh = () => {
      if (document.hidden || refreshInFlightRef.current) return;
      if (Date.now() - lastRefreshAtRef.current < 1800) return;
      void refreshTargets(true);
      if (selectedSpecRef.current) {
        void fetchMiniPreview();
      }
    };
    const onVisibility = () => {
      if (!document.hidden) triggerActiveRefresh();
    };
    window.addEventListener('focus', triggerActiveRefresh);
    document.addEventListener('visibilitychange', onVisibility);

    const timer = setInterval(() => {
      if (document.hidden || refreshInFlightRef.current) {
        return;
      }
      void linkListTargets(false, false)
        .then((quick) => {
          if (!mountedRef.current || refreshInFlightRef.current) return;
          if (windowListSignature(quick) !== lastWindowSigRef.current) {
            void refreshTargets(true);
          }
        })
        .catch(() => {});
    }, 3500);

    return () => {
      window.removeEventListener('focus', triggerActiveRefresh);
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(timer);
    };
  }, [tab, uiState.active, refreshTargets, fetchMiniPreview]);

  const refreshModels = useCallback(async (remote: boolean) => {
    const reqId = ++modelRefreshReqIdRef.current;
    try {
      if (remote) {
        lastRemoteModelCatalogAt = Date.now();
      }
      const list = await modelListCatalog(remote);
      if (mountedRef.current && reqId === modelRefreshReqIdRef.current) {
        setModels(list);
      }
    } catch {
      // Keep existing catalog list on transient fetch/read errors.
    }
  }, []);

  const refreshProfiles = useCallback(async () => {
    const list = await linkListProfiles().catch(() => []);
    if (mountedRef.current) setProfiles(list);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    if (uiState.active && uiState.sourceSpec) {
      userPickedRef.current = true;
      setSelection(uiState.sourceSpec, uiState.targetLabel);
      setProbeHint('当前正在连线，点选其他目标可直接切换');
    }
    void refreshTargets(false);
    void refreshModels(false).then(() => {
      if (
        mountedRef.current &&
        Date.now() - lastRemoteModelCatalogAt >= REMOTE_MODEL_CATALOG_COOLDOWN_MS
      ) {
        void refreshModels(true);
      }
    });
    void refreshProfiles();
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    const clearTimers = new Map<string, ReturnType<typeof setTimeout>>();
    void onModelInstallProgress((p) => {
      if (cancelled) return;
      const prevTimer = clearTimers.get(p.modelId);
      if (prevTimer) {
        clearTimeout(prevTimer);
        clearTimers.delete(p.modelId);
      }
      if (p.phase === 'error') {
        setModelProgressMap((prev) => {
          if (!(p.modelId in prev)) return prev;
          const next = { ...prev };
          delete next[p.modelId];
          return next;
        });
        return;
      }
      setModelProgressMap((prev) => ({ ...prev, [p.modelId]: p }));
      if (p.phase === 'ready' || p.phase === 'done') {
        void refreshModels(false);
        const timer = setTimeout(() => {
          clearTimers.delete(p.modelId);
          if (!cancelled) {
            setModelProgressMap((prev) => {
              if (!(p.modelId in prev)) return prev;
              const next = { ...prev };
              delete next[p.modelId];
              return next;
            });
          }
        }, 2500);
        clearTimers.set(p.modelId, timer);
      }
    }).then((fn) => {
      if (cancelled) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    return () => {
      cancelled = true;
      mountedRef.current = false;
      clearTimers.forEach((t) => clearTimeout(t));
      clearTimers.clear();
      unlisten?.();
    };
    // Intentionally once on mount — avoid re-probing when selection changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const requireAccount = useCallback(
    (msg: string) => {
      onStatus(msg);
      onOpenCloudAccountModal();
    },
    [onOpenCloudAccountModal, onStatus],
  );

  const handleSelectTarget = useCallback(
    (spec: SourceSpecDto, label: string) => {
      userPickedRef.current = true;
      setSelection(spec, label);
      setProbeHint(null);
      saveStickyTarget(spec, label);
    },
    [setSelection],
  );

  const handleClearTarget = useCallback(() => {
    userPickedRef.current = true;
    miniPreviewReqIdRef.current += 1;
    setSelection(null, '');
    setMiniPreview(null);
    setMiniPreviewError(null);
    setProbeHint('请点选目标窗口');
  }, [setSelection]);

  const handleOneClickStart = async (modeOverride?: LinkMode) => {
    if (!canLinkObserve) {
      requireAccount('连线需登录后使用（免费账号即可观棋）');
      return;
    }
    const switching = uiStateRef.current.active;
    setStarting(true);
    setSwitchingTarget(switching);
    try {
      let spec = selectedSpecRef.current;
      let label = selectedLabel;
      let latestTargets = targets;
      if (!spec) {
        const reqId = ++refreshReqIdRef.current;
        const probed = await linkListTargets(true, false);
        if (!mountedRef.current) return;
        latestTargets = probed;
        if (reqId === refreshReqIdRef.current) {
          applyTargetList(probed, true);
        }
        if (probed.recommendedWindowId != null) {
          const hit = probed.windows.find((w) => w.window.id === probed.recommendedWindowId);
          spec = { kind: 'window', value: probed.recommendedWindowId };
          label = hit?.window.title ?? '推荐窗口';
        } else {
          const scored = probed.windows.filter((w) => w.boardScore != null && w.boardScore >= 0.35);
          if (scored.length > 1) {
            onStatus(`找到 ${scored.length} 个疑似棋盘，请先在列表中点选确认再连线`);
            return;
          }
          if (scored.length === 1) {
            spec = { kind: 'window', value: scored[0]!.window.id };
            label = scored[0]!.window.title;
          } else {
            onStatus('未自动找到棋盘窗口，请手动点选目标（或展开全屏后备）后再连线');
            return;
          }
        }
      }
      if (spec.kind === 'camera' && !canLinkCamera) {
        requireAccount(
          canLinkObserve
            ? '摄像头俯拍观棋为 Pro 会员功能，请升级会员后使用'
            : '摄像头俯拍观棋需登录并升级 Pro 会员',
        );
        return;
      }
      userPickedRef.current = true;
      saveStickyTarget(spec, label);
      const requestedMode = modeOverride ?? linkConfig.mode;
      if (requestedMode === 'auto_play' && spec.kind === 'window') {
        if (!canLinkAutoPlay) {
          requireAccount(
            canLinkObserve
              ? '自动走棋为付费会员功能，请升级会员后启用'
              : '自动走棋需登录并升级付费会员',
          );
          return;
        }
        if (linkConfig.autoplayRiskAck?.status === 'none') {
          pendingAutoPlayStartRef.current = true;
          setPendingAutoPlayConfirm(true);
          return;
        }
        if (linkConfig.mode !== 'auto_play') {
          await applyAutoPlayMode();
        }
      } else if (
        (requestedMode === 'observe' || requestedMode === 'assist') &&
        linkConfig.mode === 'auto_play'
      ) {
        await onChangeLinkMode('observe');
      }
      const wantAutoPlay =
        canLinkAutoPlay && requestedMode === 'auto_play' && spec.kind === 'window';
      if (wantAutoPlay && spec.kind === 'window' && latestTargets?.canRelaunchElevated) {
        const windowId = spec.value;
        const candidate = latestTargets.windows.find((w) => w.window.id === windowId);
        if (candidate?.requiresElevation) {
          onStatus('所选窗口以管理员权限运行，请先点上方「以管理员身份重启」后再启用自动走棋');
          return;
        }
      }
      if (switching) {
        await onStopLink();
        if (!mountedRef.current) return;
      }
      await onStartLink(
        spec,
        label,
        selectedProfileId,
        wantAutoPlay,
        switching ? 'auto' : uiState.orientationMode,
        switching ? 'auto' : uiState.ourSideChoice,
      );
      onCloseRef.current();
    } catch (e) {
      onStatus(`${switching ? '切换连线失败' : '启动连线失败'}：${String(e)}`);
    } finally {
      if (mountedRef.current) {
        setStarting(false);
        setSwitchingTarget(false);
      }
    }
  };

  const applyAutoPlayMode = async () => {
    setPendingAutoPlayConfirm(false);
    try {
      const latest = uiStateRef.current;
      if (latest.active && onSwitchLinkMode) {
        await onSwitchLinkMode('auto_play', { acceptRisk: true });
      } else {
        await onAcceptAutoplayRisk();
        if (latest.active) {
          await onConfirmAutoplaySession(true);
        }
        await onChangeLinkMode('auto_play');
      }
      if (latest.active) {
        if (isLinkRecognitionReady(uiStateRef.current)) {
          onStatus('已开启自动走棋');
          onCloseRef.current();
        } else {
          setCloseOnAutoplayReady(true);
          onStatus('已开启自动走棋，识别就绪后自动开始');
        }
      }
      if (pendingAutoPlayStartRef.current && !latest.active) {
        pendingAutoPlayStartRef.current = false;
        void handleOneClickStart('auto_play');
      }
    } catch (e) {
      pendingAutoPlayStartRef.current = false;
      onStatus(`切换自动走棋失败：${String(e)}`);
    }
  };

  const perms = targets?.permissions;
  const needsScreenPerm = perms?.screenRecording === 'denied';
  const needsAccessPerm = perms?.accessibility === 'denied';
  const needsCameraPerm = perms?.camera === 'denied';

  const needsElevationForSelected = Boolean(
    selectedWindowCandidate?.requiresElevation && targets?.canRelaunchElevated,
  );

  // Poll macOS TCC status every 1s (and immediately on window focus) while a permission
  // banner is visible so Accessibility grants unlock AutoPlay live without an app restart.
  useEffect(() => {
    if (!needsScreenPerm && !needsAccessPerm && !needsCameraPerm) return;
    let active = true;
    let announcedAccess = false;
    let announcedScreen = false;
    let announcedCamera = false;
    const pollPermissions = () => {
      if (document.hidden) return;
      void linkPermissionsStatus()
        .then((nextPerms) => {
          if (!active || !mountedRef.current) return;
          const accessJustGranted =
            needsAccessPerm && !announcedAccess && nextPerms.accessibility === 'granted';
          const screenJustGranted =
            needsScreenPerm && !announcedScreen && nextPerms.screenRecording === 'granted';
          const cameraJustGranted =
            needsCameraPerm && !announcedCamera && nextPerms.camera === 'granted';
          if (accessJustGranted) announcedAccess = true;
          if (screenJustGranted) announcedScreen = true;
          if (cameraJustGranted) announcedCamera = true;
          setTargets((prev) => {
            if (!prev) return prev;
            const prevScreen = prev.permissions.screenRecording;
            const prevAccess = prev.permissions.accessibility;
            const prevCamera = prev.permissions.camera;
            const changed =
              prevScreen !== nextPerms.screenRecording ||
              prevAccess !== nextPerms.accessibility ||
              prevCamera !== nextPerms.camera ||
              prev.permissions.note !== nextPerms.note;
            if (!changed) return prev;
            return {
              ...prev,
              permissions: nextPerms,
              inputReady:
                nextPerms.accessibility === 'granted' ? true : prev.inputReady,
              inputNote:
                nextPerms.accessibility === 'granted'
                  ? 'macOS 前台指针已就绪'
                  : prev.inputNote,
            };
          });
          if (accessJustGranted) {
            onStatus('辅助功能权限已实时生效，无需重启即可自动走棋');
          }
          if (screenJustGranted) {
            setRestartHint(null);
            void refreshTargets();
          }
          if (cameraJustGranted) {
            onStatus('摄像头权限已开启，正在刷新设备列表');
            void refreshTargets();
          }
        })
        .catch(() => {});
    };
    const timer = setInterval(pollPermissions, 2500);
    window.addEventListener('focus', pollPermissions);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', pollPermissions);
    };
  }, [needsScreenPerm, needsAccessPerm, needsCameraPerm, onStatus, refreshTargets]);

  const handleRelaunch = useCallback(
    async (elevated: boolean) => {
      setRelaunching(true);
      if (selectedSpecRef.current) {
        saveStickyTarget(selectedSpecRef.current, selectedLabel);
      }
      markLinkReopenAfterRestart(elevated ? 'elevate' : 'screen_permission');
      try {
        await linkRelaunchApp(elevated);
      } catch (e) {
        clearLinkReopenAfterRestart();
        onStatus(String(e));
        if (mountedRef.current) setRelaunching(false);
      }
    },
    [onStatus, selectedLabel],
  );

  const activeMiniPreview = uiState.active ? effectiveLivePreview : miniPreview;
  const miniGridLines = useMemo(
    () => buildGridLines(activeMiniPreview?.geometry ?? null),
    [activeMiniPreview?.geometry],
  );
  const miniReady = uiState.active
    ? Boolean(uiState.diagnostics?.piecesReady)
    : Boolean(miniPreview?.piecesReady);
  const instantPreviewBase64 =
    activeMiniPreview?.jpegBase64 ?? selectedWindowCandidate?.thumbnailBase64 ?? null;
  const hasActiveModel = models.some((m) => m.active);
  const hotkeyText = formatHotkeyLabel(linkConfig.advanced.emergencyHotkey);
  const isCameraTarget = selectedSpec?.kind === 'camera';
  const isObserveOnlyTarget = isCameraTarget || selectedSpec?.kind === 'monitor';
  const autoPlayDisabledReason = isCameraTarget
    ? '摄像头仅支持观棋'
    : selectedSpec?.kind === 'monitor'
      ? '显示器仅支持观棋'
      : undefined;
  const cameraNeedsCornerCalibration = Boolean(
    isCameraTarget && activeMiniPreview && !activeMiniPreview.geometry,
  );

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* 固定顶栏：聚焦主任务，弱化二级设置入口 */}
      <header className="px-5 py-3 border-b xq-border flex items-center justify-between gap-3 shrink-0 bg-[var(--xq-bg-surface)]/60">
        <div className="flex items-center gap-2 min-w-0">
          {tab !== 'setup' ? (
            <>
              <button
                type="button"
                onClick={() => setTab('setup')}
                className="px-2 py-1 rounded-md xq-btn-secondary text-xs inline-flex items-center gap-1 cursor-pointer shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>返回</span>
              </button>
              <h2 className="font-serif-sc font-bold text-base xq-text-primary shrink-0">
                {tab === 'calibrate' ? '手动校准（高级）' : '识别与高级设置'}
              </h2>
            </>
          ) : (
            <>
              <Link2 className="w-4.5 h-4.5 text-[var(--xq-accent-gold)] shrink-0" />
              <h2 className="font-serif-sc font-bold text-base xq-text-primary shrink-0">外部连线</h2>
              {uiState.active && (
                <span
                  className={`text-[0.68rem] px-1.5 py-0.5 rounded font-medium shrink-0 ${
                    uiState.sessionState === 'paused'
                      ? 'bg-[var(--xq-accent-amber)]/15 text-[var(--xq-accent-amber)]'
                      : uiState.mode === 'auto_play'
                        ? 'bg-[var(--xq-accent-crimson)]/15 text-[var(--xq-accent-crimson)]'
                        : 'bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]'
                  }`}
                >
                  {uiState.sessionState === 'paused'
                    ? '已暂停'
                    : uiState.mode === 'auto_play'
                      ? '自动走棋中'
                      : '观棋中'}
                </span>
              )}
              {targets?.isElevated && (
                <span className="text-[0.65rem] px-1.5 py-0.5 rounded bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] font-medium shrink-0">
                  管理员
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {tab === 'setup' && (
            <button
              type="button"
              onClick={() => setTab('advanced')}
              className="px-2.5 py-1 rounded-md xq-text-secondary hover:text-[var(--xq-text-primary)] hover:bg-[var(--xq-bg-canvas)] text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              title={hasActiveModel ? '高级设置（AI 视觉模型已启用）' : '高级设置'}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>高级设置</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="p-1.5 rounded-md xq-text-muted hover:text-[var(--xq-text-primary)] hover:bg-[var(--xq-bg-canvas)] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* 单条高优先级系统告警槽（避免多张权限/提权卡片堆叠占满首屏） */}
      {needsScreenPerm || needsAccessPerm ? (
        <div className="px-5 py-2 border-b border-[var(--xq-accent-gold)]/40 bg-[var(--xq-accent-gold)]/10 text-xs flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <AlertTriangle className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
            <div className="min-w-0">
              <span className="font-medium xq-text-primary">
                {needsScreenPerm && needsAccessPerm
                  ? '需开启「屏幕录制」与「辅助功能」权限'
                  : needsScreenPerm
                    ? '需开启「屏幕录制」权限以识别棋盘（勾选后需重启）'
                    : '需开启「辅助功能」权限以自动走棋（勾选即刻生效）'}
              </span>
              {perms?.note?.includes('xiangqix-desktop') && (
                <span className="ml-1 text-[0.7rem] xq-text-muted">（开发版显示为 xiangqix-desktop）</span>
              )}
              {restartHint === 'screen_permission' && needsScreenPerm && (
                <div className="text-[0.68rem] text-[var(--xq-accent-gold)] mt-0.5">
                  重启后仍未生效？请在系统设置选中「象棋X」点「-」移除后重新添加再重启。
                </div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {needsScreenPerm && (
              <button
                type="button"
                onClick={() => void linkOpenPermissionSettings('screen')}
                className="px-2.5 py-1 rounded xq-btn-secondary text-[0.7rem] cursor-pointer"
              >
                屏幕录制设置
              </button>
            )}
            {needsAccessPerm && (
              <button
                type="button"
                onClick={() => void linkOpenPermissionSettings('accessibility')}
                className="px-2.5 py-1 rounded xq-btn-secondary text-[0.7rem] cursor-pointer"
              >
                辅助功能设置
              </button>
            )}
            {needsScreenPerm && (
              <button
                type="button"
                disabled={relaunching}
                onClick={() => void handleRelaunch(false)}
                className="px-2.5 py-1 rounded xq-btn-primary text-[0.7rem] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <RotateCw className={`w-3 h-3 ${relaunching ? 'animate-spin' : ''}`} />
                <span>{relaunching ? '重启中…' : '已开启，立即重启'}</span>
              </button>
            )}
          </div>
        </div>
      ) : needsElevationForSelected ? (
        <div className="px-5 py-2 border-b border-[var(--xq-accent-gold)]/40 bg-[var(--xq-accent-gold)]/10 text-xs flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <ShieldAlert className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
            <span className="xq-text-primary truncate">
              <strong className="font-medium">所选窗口以管理员权限运行</strong>
              <span className="xq-text-muted ml-1.5">自动走棋需以管理员身份重启象棋X（观棋不受影响）</span>
            </span>
          </div>
          <button
            type="button"
            disabled={relaunching}
            onClick={() => void handleRelaunch(true)}
            className="px-2.5 py-1 rounded xq-btn-primary text-[0.7rem] inline-flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RotateCw className={`w-3 h-3 ${relaunching ? 'animate-spin' : ''}`} />
            <span>{relaunching ? '等待授权…' : '以管理员身份重启'}</span>
          </button>
        </div>
      ) : targets && targets.inputReady === false && targets.inputNote ? (
        <div className="px-5 py-2 border-b border-[var(--xq-accent-gold)]/35 bg-[var(--xq-accent-gold)]/8 text-xs flex items-center gap-2 shrink-0">
          <AlertTriangle className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
          <span className="xq-text-primary font-medium">自动走棋输入暂不可用：</span>
          <span className="xq-text-muted truncate">{targets.inputNote}</span>
        </div>
      ) : null}

      {/* 主体工作区：各页签独立自适应视口 */}
      <div className="flex-1 min-h-0 overflow-hidden p-5">
        {tab === 'setup' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 h-full min-h-0">
            {/* 左栏：专心选窗口（大图缩略图 + 底部其他采集方式） */}
            <div className="lg:col-span-7 flex flex-col min-h-0">
              <LinkTargetPicker
                className="flex-1 min-h-0"
                targets={targets}
                loading={loadingTargets}
                selectedSpec={selectedSpec}
                stickyWindowId={
                  (() => {
                    const st = loadStickyTarget();
                    return st?.spec.kind === 'window' ? st.spec.value : null;
                  })()
                }
                stickyTargetLabel={loadStickyTarget()?.label ?? null}
                probeHint={probeHint}
                onSelect={handleSelectTarget}
                onClearSelection={handleClearTarget}
                onRefresh={() => void refreshTargets()}
                onOpenCameraPermission={() => void linkOpenPermissionSettings('camera')}
                canLinkCamera={canLinkCamera}
              />
            </div>

            {/* 右栏：一体化“确认并开始”操作台（画面预览 → 状态引导 → 模式 → 主按钮 → 更多选项） */}
            <div className="lg:col-span-5 flex flex-col gap-3 min-h-0 overflow-y-auto xq-scrollbar pr-0.5">
              <div className="rounded-xl border xq-border bg-[var(--xq-bg-canvas)] p-3 space-y-2.5 shrink-0">
                <div className="flex items-center justify-between gap-2 text-[0.72rem]">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="font-semibold xq-text-primary truncate"
                      title={selectedLabel || '窗口画面预览'}
                    >
                      {selectedLabel || '窗口画面预览'}
                    </span>
                    {activeMiniPreview ? (
                      <span
                        className={`px-1.5 py-0.5 rounded text-[0.65rem] font-medium shrink-0 ${
                          miniReady
                            ? 'bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]'
                            : activeMiniPreview.geometry
                              ? 'bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)]'
                              : 'bg-[var(--xq-bg-surface)] xq-text-secondary border xq-border'
                        }`}
                      >
                        {miniReady
                          ? '✓ 已识别棋盘'
                          : activeMiniPreview.geometry
                            ? '已定位棋盘'
                            : '等待开局'}
                      </span>
                    ) : (
                      instantPreviewBase64 &&
                      miniPreviewLoading && (
                        <span className="px-1.5 py-0.5 rounded text-[0.65rem] bg-[var(--xq-bg-surface)] xq-text-muted shrink-0">
                          检测棋盘中…
                        </span>
                      )
                    )}
                  </div>
                  {!selectedCameraLocked && selectedSpec && (
                    <div className="flex items-center gap-1 shrink-0">
                      {!uiState.active && (
                        <button
                          type="button"
                          disabled={miniPreviewLoading}
                          onClick={() => void fetchMiniPreview()}
                          title="刷新当前窗口画面"
                          className="p-1 rounded xq-btn-secondary cursor-pointer disabled:opacity-45"
                        >
                          <RefreshCw className={`w-3 h-3 ${miniPreviewLoading ? 'animate-spin' : ''}`} />
                        </button>
                      )}
                      {cameraNeedsCornerCalibration && (
                        <button
                          type="button"
                          onClick={() => setTab('calibrate')}
                          className="px-2 py-0.5 rounded text-[0.68rem] inline-flex items-center gap-0.5 cursor-pointer xq-btn-primary"
                        >
                          <span>标定四角</span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="h-48 rounded-lg border xq-border bg-[var(--xq-bg-surface)]/50 flex items-center justify-center overflow-hidden relative">
                  {selectedCameraLocked ? (
                    <div className="text-center px-4 space-y-2">
                      <Lock className="w-5 h-5 mx-auto text-[var(--xq-accent-gold)]" />
                      <div className="text-xs font-medium xq-text-primary">
                        摄像头俯拍观棋为 Pro 会员功能
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          requireAccount(
                            canLinkObserve
                              ? '摄像头俯拍观棋为 Pro 会员功能，请升级会员后使用'
                              : '摄像头俯拍观棋需登录并升级 Pro 会员',
                          )
                        }
                        className="px-3 py-1 rounded-md xq-btn-primary text-[0.7rem] font-medium cursor-pointer"
                      >
                        {canLinkObserve ? '升级 Pro 解锁' : '登录并升级'}
                      </button>
                    </div>
                  ) : activeMiniPreview ? (
                    <div className="relative inline-block max-w-full max-h-full">
                      <img
                        src={`data:image/jpeg;base64,${activeMiniPreview.jpegBase64}`}
                        alt="所选窗口实时画面"
                        className="max-h-46 max-w-full w-auto rounded block select-none object-contain"
                        draggable={false}
                      />
                      {miniGridLines.length > 0 && (
                        <svg
                          viewBox={`0 0 ${activeMiniPreview.width} ${activeMiniPreview.height}`}
                          className="absolute inset-0 w-full h-full pointer-events-none"
                        >
                          {miniGridLines.map((ln, idx) => (
                            <line
                              key={idx}
                              x1={ln.x1}
                              y1={ln.y1}
                              x2={ln.x2}
                              y2={ln.y2}
                              stroke="var(--xq-accent-jade)"
                              strokeWidth={Math.max(1.5, activeMiniPreview.width / 240)}
                              strokeOpacity={0.8}
                            />
                          ))}
                        </svg>
                      )}
                    </div>
                  ) : instantPreviewBase64 ? (
                    <div className="relative inline-block max-w-full max-h-full">
                      <img
                        src={`data:image/jpeg;base64,${instantPreviewBase64}`}
                        alt="所选窗口预览"
                        className="max-h-46 max-w-full w-auto rounded block select-none object-contain"
                        draggable={false}
                      />
                    </div>
                  ) : !selectedSpec ? (
                    <div className="text-[0.74rem] xq-text-muted text-center px-4 space-y-1.5">
                      <Camera className="w-5 h-5 mx-auto opacity-55" />
                      <div>在左侧点一下你的象棋窗口</div>
                      <div className="text-[0.68rem] opacity-80">选中后会在这里直接显示窗口画面</div>
                    </div>
                  ) : miniPreviewLoading ? (
                    <div className="text-[0.72rem] xq-text-muted text-center space-y-1">
                      <RefreshCw className="w-4 h-4 mx-auto opacity-70 animate-spin" />
                      <div>正在同步窗口画面…</div>
                    </div>
                  ) : miniPreviewError ? (
                    <div className="text-[0.7rem] text-[var(--xq-accent-gold)] text-center px-3">
                      {miniPreviewError}
                    </div>
                  ) : (
                    <div className="text-[0.72rem] xq-text-muted text-center space-y-1">
                      <Camera className="w-5 h-5 mx-auto opacity-55" />
                      <div>等待画面帧…</div>
                    </div>
                  )}
                </div>

                {/* 一句大白话状态引导 */}
                {!selectedCameraLocked && selectedSpec && !uiState.active && (
                  <div className="text-[0.7rem] leading-snug px-0.5 xq-text-secondary">
                    {miniReady ? (
                      <span className="text-[var(--xq-accent-jade)]">
                        已识别到棋盘，点击下方即可直接开始。
                      </span>
                    ) : activeMiniPreview && !activeMiniPreview.geometry && !cameraNeedsCornerCalibration ? (
                      <span className="xq-text-muted">
                        当前非对局画面，进入对局后将自动识别。
                      </span>
                    ) : activeMiniPreview?.geometry ? (
                      <span className="xq-text-muted">
                        已定位到棋盘区域，点击下方即可开始连线。
                      </span>
                    ) : null}
                  </div>
                )}
              </div>

              {/* 首次开启自动走棋：就地内嵌确认，确认后直接启动 */}
              {pendingAutoPlayConfirm && (
                <div className="rounded-xl border border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/8 p-3 space-y-2 text-xs shrink-0">
                  <div className="xq-text-primary leading-relaxed">
                    首次开启自动走棋：将自动操控鼠标落子（请遵守平台规则）。随时把鼠标甩到屏幕左上角或按{' '}
                    <kbd className="px-1 py-0.5 rounded border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular text-[0.68rem]">
                      {hotkeyText}
                    </kbd>{' '}
                    即可立即暂停。
                  </div>
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        pendingAutoPlayStartRef.current = false;
                        setPendingAutoPlayConfirm(false);
                      }}
                      className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => void applyAutoPlayMode()}
                      className="px-3 py-1 rounded-md xq-btn-primary text-xs font-medium cursor-pointer"
                    >
                      了解并开始自动走棋
                    </button>
                  </div>
                </div>
              )}

              {/* 直达双按钮：一步开始观棋或自动走棋，省去“先选模式再点开始” */}
              <div className="space-y-2 shrink-0">
                {uiState.active ? (
                  <div className="space-y-2">
                    {isSwitchingTarget && (
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={starting || selectedCameraLocked}
                          onClick={() => void handleOneClickStart('observe')}
                          className={`py-2.5 px-3 rounded-xl text-xs font-semibold flex flex-col items-center justify-center gap-0.5 cursor-pointer disabled:opacity-45 ${
                            canLinkAutoPlay && !isObserveOnlyTarget
                              ? 'xq-btn-secondary'
                              : 'xq-btn-primary'
                          }`}
                        >
                          <span className="inline-flex items-center gap-1">
                            <Eye className="w-3.5 h-3.5" />
                            <span>{starting ? '切换中…' : '切换并观棋'}</span>
                          </span>
                          <span
                            className={`text-[0.65rem] font-normal ${
                              canLinkAutoPlay && !isObserveOnlyTarget
                                ? 'xq-text-muted'
                                : 'opacity-85'
                            }`}
                          >
                            提示招法，不动鼠标
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={starting || isObserveOnlyTarget}
                          onClick={() => void handleOneClickStart('auto_play')}
                          className={`py-2.5 px-3 rounded-xl text-xs font-semibold flex flex-col items-center justify-center gap-0.5 cursor-pointer disabled:opacity-45 ${
                            canLinkAutoPlay && !isObserveOnlyTarget
                              ? 'xq-btn-primary'
                              : 'xq-btn-secondary'
                          }`}
                        >
                          <span className="inline-flex items-center gap-1">
                            {canLinkAutoPlay && !isObserveOnlyTarget ? (
                              <Zap className="w-3.5 h-3.5" />
                            ) : (
                              <Lock className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                            )}
                            <span>{starting ? '切换中…' : '切换并自动走棋'}</span>
                          </span>
                          <span
                            className={`text-[0.65rem] font-normal ${
                              canLinkAutoPlay && !isObserveOnlyTarget
                                ? 'opacity-85'
                                : 'xq-text-muted'
                            }`}
                          >
                            {isObserveOnlyTarget
                              ? autoPlayDisabledReason
                              : canLinkAutoPlay
                                ? '识别并自动替你走'
                                : '会员可用'}
                          </span>
                        </button>
                      </div>
                    )}
                    {!isSwitchingTarget && (
                      <div className="grid grid-cols-2 gap-2">
                        {!isObserveOnlyTarget && onSwitchLinkMode && (
                          <button
                            type="button"
                            disabled={starting}
                            onClick={() => {
                              const nextMode: LinkMode =
                                uiState.mode === 'auto_play' ? 'observe' : 'auto_play';
                              if (nextMode === 'auto_play') {
                                if (!canLinkAutoPlay) {
                                  requireAccount(
                                    canLinkObserve
                                      ? '自动走棋为付费会员功能，请升级会员后启用'
                                      : '自动走棋需登录并升级付费会员',
                                  );
                                  return;
                                }
                                if (linkConfig.autoplayRiskAck?.status === 'none') {
                                  setPendingAutoPlayConfirm(true);
                                  return;
                                }
                              }
                              void onSwitchLinkMode(nextMode).then((res) => {
                                if (res === 'needs_risk_ack') {
                                  setPendingAutoPlayConfirm(true);
                                } else if (res === 'ok') {
                                  onCloseRef.current();
                                }
                              });
                            }}
                            className="py-2 px-3 rounded-xl xq-btn-secondary text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
                          >
                            {uiState.mode === 'auto_play' ? (
                              <>
                                <Eye className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
                                <span>切换为观棋</span>
                              </>
                            ) : (
                              <>
                                {canLinkAutoPlay ? (
                                  <Zap className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                                ) : (
                                  <Lock className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                                )}
                                <span>切换为自动走棋</span>
                              </>
                            )}
                          </button>
                        )}
                        {onEnterMiniMode && (
                          <button
                            type="button"
                            disabled={starting}
                            onClick={() => onEnterMiniMode()}
                            className={`py-2 px-3 rounded-xl xq-btn-primary text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45 ${
                              isObserveOnlyTarget || !onSwitchLinkMode ? 'col-span-2' : ''
                            }`}
                          >
                            <PictureInPicture2 className="w-3.5 h-3.5" />
                            <span>进入迷你浮窗</span>
                          </button>
                        )}
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={starting}
                      onClick={() => void onStopLink()}
                      className="w-full py-2 px-4 rounded-xl xq-btn-secondary hover:text-[var(--xq-accent-crimson)] hover:border-[var(--xq-accent-crimson)]/45 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Square className="w-3.5 h-3.5" />
                      <span>断开连线</span>
                    </button>
                  </div>
                ) : !selectedSpec ? (
                  <div className="w-full py-2.5 px-4 rounded-xl border border-dashed xq-border text-xs xq-text-muted text-center">
                    请先在左侧点一下你的象棋窗口
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={starting || selectedCameraLocked}
                      onClick={() => void handleOneClickStart('observe')}
                      className={`py-2.5 px-3 rounded-xl text-xs font-semibold flex flex-col items-center justify-center gap-0.5 cursor-pointer disabled:opacity-45 ${
                        canLinkAutoPlay && !isObserveOnlyTarget
                          ? 'xq-btn-secondary'
                          : 'xq-btn-primary'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 text-[0.8rem]">
                        {canLinkObserve && !selectedCameraLocked ? (
                          <Eye
                            className={`w-3.5 h-3.5 ${
                              canLinkAutoPlay && !isObserveOnlyTarget
                                ? 'text-[var(--xq-accent-jade)]'
                                : ''
                            }`}
                          />
                        ) : (
                          <Lock className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {starting && !switchingTarget
                            ? '启动中…'
                            : !canLinkObserve
                              ? '登录后观棋'
                              : selectedCameraLocked
                                ? '升级解锁'
                                : '开始观棋'}
                        </span>
                      </span>
                      <span
                        className={`text-[0.65rem] font-normal ${
                          canLinkAutoPlay && !isObserveOnlyTarget
                            ? 'xq-text-muted'
                            : 'opacity-85'
                        }`}
                      >
                        提示招法，不动鼠标
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={starting || isObserveOnlyTarget}
                      onClick={() => void handleOneClickStart('auto_play')}
                      className={`py-2.5 px-3 rounded-xl text-xs font-semibold flex flex-col items-center justify-center gap-0.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                        canLinkAutoPlay && !isObserveOnlyTarget
                          ? 'xq-btn-primary'
                          : 'xq-btn-secondary'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 text-[0.8rem]">
                        {canLinkAutoPlay && !isObserveOnlyTarget ? (
                          <Zap className="w-3.5 h-3.5" />
                        ) : (
                          <Lock className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                        )}
                        <span>{starting && !switchingTarget ? '启动中…' : '开始自动走棋'}</span>
                      </span>
                      <span
                        className={`text-[0.65rem] font-normal ${
                          canLinkAutoPlay && !isObserveOnlyTarget
                            ? 'opacity-85'
                            : 'xq-text-muted'
                        }`}
                      >
                        {isObserveOnlyTarget
                          ? autoPlayDisabledReason
                          : canLinkAutoPlay
                            ? '识别并自动替你走'
                            : canLinkObserve
                              ? '会员可用'
                              : '登录升级可用'}
                      </span>
                    </button>
                  </div>
                )}

                {!isObserveOnlyTarget && canLinkAutoPlay && (
                  <div className="text-[0.68rem] xq-text-muted text-center leading-snug">
                    自动走棋时，鼠标甩至左上角或按{' '}
                    <kbd className="px-1 py-0.2 rounded border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular text-[0.65rem] xq-text-secondary whitespace-nowrap">
                      {hotkeyText}
                    </kbd>{' '}
                    立即暂停
                  </div>
                )}
              </div>

              <LinkQuickSettings
                config={linkConfig}
                observeOnly={isObserveOnlyTarget}
                onChangeConfig={async (next) => {
                  await onUpdateLinkConfig(next);
                }}
                syncStudyStrength={syncStudyStrength}
                onChangeSyncStudyStrength={onChangeSyncStudyStrength}
                onStatus={onStatus}
              />
            </div>
          </div>
        )}

        {tab === 'calibrate' && (
          <LinkCalibrateView
            uiState={uiState}
            profiles={profiles}
            selectedProfileId={selectedProfileId}
            selectedSpec={selectedSpec}
            selectedLabel={selectedLabel}
            selectedAppName={selectedAppName}
            activeModelId={activeVisionModelId}
            linkMode={linkConfig.mode}
            currentBoardFen={currentBoardFen}
            initialStaticPreview={miniPreview}
            initialStaticPreviewFetchedAt={miniPreviewFetchedAtRef.current}
            onStaticPreviewChange={setMiniPreview}
            onChangeOrientationPref={onChangeOrientationPref}
            onRefreshProfiles={refreshProfiles}
            onBackToSetup={() => setTab('setup')}
            onResumeLink={onResumeLink}
            onSynced={onClose}
            onStatus={onStatus}
          />
        )}

        {tab === 'advanced' && (
          <div className="h-full overflow-y-auto xq-scrollbar pr-1">
            <LinkAdvancedSettings
              config={linkConfig}
              models={models}
              profiles={profiles}
              selectedProfileId={selectedProfileId}
              onSelectProfileId={(id) => {
                setSelectedProfileId(id);
                saveProfileForTarget(selectedLabel, id);
              }}
              modelProgressMap={modelProgressMap}
              syncStudyStrength={syncStudyStrength}
              onChangeSyncStudyStrength={onChangeSyncStudyStrength}
              onChangeConfig={async (next) => {
                await onUpdateLinkConfig(next);
              }}
              onRefreshModels={refreshModels}
              onRefreshProfiles={refreshProfiles}
              onOpenCalibrate={() => setTab('calibrate')}
              onStatus={onStatus}
            />
          </div>
        )}
      </div>
    </div>
  );
};
