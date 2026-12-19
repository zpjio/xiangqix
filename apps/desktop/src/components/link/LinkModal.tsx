import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Link2, Lock, Play, Square, X } from 'lucide-react';
import {
  formatHotkeyLabel,
  linkListBooks,
  linkListProfiles,
  linkListTargets,
  linkOpenPermissionSettings,
  modelListCatalog,
  onModelInstallProgress,
} from '../../linkBridge';
import type { SyncStudyStrength } from '../../types/xiangqi';
import type {
  BookSummaryDto,
  LinkConfig,
  LinkMode,
  LinkUiState,
  ModelCatalogItemDto,
  OrientationMode,
  OurSideChoice,
  ProfileSummaryDto,
  SessionState,
  SourceSpecDto,
  TargetsListDto,
} from '../../types/link';
import {
  isLinkRecognitionReady,
  shouldAutoCloseLinkModal,
} from '../../hooks/useLinkController';
import { ThemeSelect } from '../ThemeSelect';
import { LinkCalibrateView } from './LinkCalibrateView';
import { LinkModePicker, LinkSettings } from './LinkSettings';
import { LinkTargetPicker } from './LinkTargetPicker';

const LAST_TARGET_KEY = 'xiangqix_link_last_target_v1';

type StickyTarget = { spec: SourceSpecDto; label: string };

function loadStickyTarget(): StickyTarget | null {
  try {
    const raw = localStorage.getItem(LAST_TARGET_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StickyTarget;
    if (
      !parsed?.spec ||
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
  onChangeOrientationPref?: (next: {
    orientationMode?: OrientationMode;
    ourSideChoice?: OurSideChoice;
  }) => void;
  onUpdateLinkConfig: (next: LinkConfig) => Promise<LinkConfig>;
  onChangeLinkMode: (mode: LinkMode) => Promise<LinkConfig>;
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
  canLinkAutoPlay,
  onStartLink,
  onStopLink,
  onChangeOrientationPref,
  onUpdateLinkConfig,
  onChangeLinkMode,
  onAcceptAutoplayRisk,
  onConfirmAutoplaySession,
  onOpenCloudAccountModal,
  syncStudyStrength = 'standard',
  onChangeSyncStudyStrength,
  onStatus,
  onClose,
}) => {
  const [tab, setTab] = useState<'setup' | 'calibrate'>(
    uiState.resyncPrompt ? 'calibrate' : (initialTab ?? 'setup'),
  );

  // Jump to calibrate when host nudges for FEN sync or when opened directly into calibrate.
  useEffect(() => {
    if (uiState.resyncPrompt) {
      setTab('calibrate');
    }
  }, [uiState.resyncPrompt]);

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
  const [books, setBooks] = useState<BookSummaryDto[]>([]);
  const [profiles, setProfiles] = useState<ProfileSummaryDto[]>([]);
  const [modelProgressMsg, setModelProgressMsg] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [probeHint, setProbeHint] = useState<string | null>(null);
  const [showAllWindows, setShowAllWindows] = useState(false);
  const [closeOnAutoplayReady, setCloseOnAutoplayReady] = useState(false);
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
    const changed = prev?.kind !== spec?.kind || prev?.value !== spec?.value;
    selectedSpecRef.current = spec;
    setSelectedSpec(spec);
    setSelectedLabel(label);
    if (prev !== null && changed) {
      // Switching to a different external window/platform resets manual profile
      // selection back to automatic skin matching so old-platform templates never leak.
      setSelectedProfileId(null);
    }
  }, []);

  const applyTargetList = useCallback(
    (res: TargetsListDto, probed: boolean) => {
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
      }
      const scored = res.windows.filter((w) => w.boardScore != null);
      if (probed) {
        if (res.recommendedWindowId != null && !userPickedRef.current) {
          const hit = res.windows.find((w) => w.window.id === res.recommendedWindowId);
          if (hit) {
            setSelection({ kind: 'window', value: hit.window.id }, hit.window.title);
            setProbeHint('已自动选中棋盘窗口');
            return;
          }
        }
        if (scored.length > 1) {
          setProbeHint(`找到 ${scored.length} 个疑似棋盘，请点选`);
        } else if (scored.length === 1 && !userPickedRef.current) {
          const only = scored[0]!;
          setSelection({ kind: 'window', value: only.window.id }, only.window.title);
          setProbeHint('已自动选中棋盘窗口');
        } else if (scored.length === 0) {
          setProbeHint(
            res.windows.length > 0
              ? '未自动识别到棋盘，请手动点选'
              : '未发现可用窗口，请先打开象棋软件',
          );
        } else {
          setProbeHint(null);
        }
      } else if (!userPickedRef.current && !selectedSpecRef.current) {
        setProbeHint(
          res.windows.length > 0
            ? '请点选棋盘窗口，或点「刷新」'
            : '未发现可用窗口，请先打开象棋软件',
        );
      }
    },
    [setSelection],
  );

  const refreshTargets = useCallback(
    async (includeAllOverride?: boolean) => {
      const reqId = ++refreshReqIdRef.current;
      setLoadingTargets(true);
      setProbeHint('正在探测窗口…');
      try {
        const res = await linkListTargets(true, includeAllOverride ?? showAllWindows);
        if (!mountedRef.current || reqId !== refreshReqIdRef.current) return;
        applyTargetList(res, true);
      } catch (e) {
        if (!mountedRef.current || reqId !== refreshReqIdRef.current) return;
        onStatus(`枚举目标失败：${String(e)}`);
        setProbeHint('枚举窗口失败，请检查屏幕录制权限后重试。');
      } finally {
        if (mountedRef.current && reqId === refreshReqIdRef.current) {
          setLoadingTargets(false);
        }
      }
    },
    [applyTargetList, onStatus, showAllWindows],
  );

  const refreshModels = useCallback(async (remote: boolean) => {
    const list = await modelListCatalog(remote).catch(() => []);
    if (mountedRef.current) setModels(list);
  }, []);

  const refreshBooks = useCallback(async () => {
    const list = await linkListBooks().catch(() => []);
    if (mountedRef.current) setBooks(list);
  }, []);

  const refreshProfiles = useCallback(async () => {
    const list = await linkListProfiles().catch(() => []);
    if (mountedRef.current) setProfiles(list);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const sticky = loadStickyTarget();
    if (sticky) {
      userPickedRef.current = true;
      setSelection(sticky.spec, sticky.label);
      setProbeHint('已恢复上次窗口');
    }
    void refreshTargets(false);
    void refreshModels(false);
    void refreshBooks();
    void refreshProfiles();
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    let clearMsgTimer: ReturnType<typeof setTimeout> | undefined;
    void onModelInstallProgress((p) => {
      if (cancelled) return;
      const pct = p.total > 0 ? ` (${Math.round((p.loaded / p.total) * 100)}%)` : '';
      setModelProgressMsg(`${p.message}${pct}`);
      if (p.phase === 'ready') {
        if (clearMsgTimer) clearTimeout(clearMsgTimer);
        clearMsgTimer = setTimeout(() => {
          if (!cancelled) setModelProgressMsg(null);
        }, 2500);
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
      if (clearMsgTimer) clearTimeout(clearMsgTimer);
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

  const handleOneClickStart = async () => {
    if (!canLinkObserve) {
      requireAccount('连线需登录后使用（免费账号即可观棋）');
      return;
    }
    setStarting(true);
    try {
      let spec = selectedSpecRef.current;
      let label = selectedLabel;
      if (!spec) {
        const reqId = ++refreshReqIdRef.current;
        const probed = await linkListTargets(true, showAllWindows);
        if (!mountedRef.current) return;
        if (reqId === refreshReqIdRef.current) {
          applyTargetList(probed, true);
        }
        if (probed.recommendedWindowId != null) {
          const hit = probed.windows.find((w) => w.window.id === probed.recommendedWindowId);
          spec = { kind: 'window', value: probed.recommendedWindowId };
          label = hit?.window.title ?? '推荐窗口';
        } else {
          const scored = probed.windows.filter((w) => w.boardScore != null);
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
      userPickedRef.current = true;
      saveStickyTarget(spec, label);
      const wantAutoPlay =
        canLinkAutoPlay && linkConfig.mode === 'auto_play' && spec.kind === 'window';
      await onStartLink(
        spec,
        label,
        selectedProfileId,
        wantAutoPlay,
        uiState.orientationMode,
        uiState.ourSideChoice,
      );
      onCloseRef.current();
    } catch (e) {
      onStatus(`启动连线失败：${String(e)}`);
    } finally {
      if (mountedRef.current) setStarting(false);
    }
  };

  const handleModeSelect = async (mode: LinkMode) => {
    if (mode === 'observe' || mode === 'assist') {
      if (!canLinkObserve) {
        requireAccount('连线需登录后使用（免费账号即可观棋）');
        return;
      }
      try {
        setCloseOnAutoplayReady(false);
        await onChangeLinkMode('observe');
      } catch (e) {
        onStatus(`切换观棋模式失败：${String(e)}`);
      }
      return;
    }
    if (!canLinkAutoPlay) {
      requireAccount(
        canLinkObserve
          ? '自动走棋为付费会员功能，请升级会员后启用'
          : '自动走棋需登录并升级付费会员',
      );
      return;
    }
    try {
      await onAcceptAutoplayRisk();
      const latest = uiStateRef.current;
      if (latest.active) {
        await onConfirmAutoplaySession(true);
      }
      await onChangeLinkMode('auto_play');
      if (latest.active) {
        if (isLinkRecognitionReady(uiStateRef.current)) {
          onStatus('已开启自动走棋');
          onCloseRef.current();
        } else {
          setCloseOnAutoplayReady(true);
          onStatus('已开启自动走棋，识别就绪后自动开始');
        }
      }
    } catch (e) {
      onStatus(`切换自动走棋失败：${String(e)}`);
    }
  };

  const perms = targets?.permissions;
  const needsScreenPerm = perms?.screenRecording === 'denied';
  const needsAccessPerm = perms?.accessibility === 'denied';

  return (
    <div className="p-5 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Link2 className="w-5 h-5 text-[var(--xq-accent-gold)]" />
          <h2 className="font-serif-sc font-bold text-base xq-text-primary">外部连线</h2>
        </div>
        <div className="flex items-center gap-2">
          {uiState.active ? (
            <button
              type="button"
              onClick={() => void onStopLink()}
              className="px-3 py-1.5 rounded-md xq-btn-danger text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Square className="w-3.5 h-3.5" />
              <span>断开连线</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={starting}
              onClick={() => void handleOneClickStart()}
              className="px-3.5 py-1.5 rounded-md xq-btn-primary text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {canLinkObserve ? (
                <Play className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              <span>
                {starting
                  ? '启动中…'
                  : !canLinkObserve
                    ? '登录后连线'
                    : canLinkAutoPlay &&
                        linkConfig.mode === 'auto_play' &&
                        selectedSpec?.kind !== 'monitor'
                      ? '连线并自动走棋'
                      : '开始连线'}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="p-1.5 rounded-md xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 系统权限引导（macOS 屏幕录制 / 辅助功能） */}
      {(needsScreenPerm || needsAccessPerm) && (
        <div className="rounded-lg border border-[var(--xq-accent-gold)]/50 bg-[var(--xq-accent-gold)]/10 p-3 text-xs flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 xq-text-primary">
            <AlertTriangle className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
            <span>{perms?.note}</span>
          </div>
          <div className="flex items-center gap-1.5">
            {needsScreenPerm && (
              <button
                type="button"
                onClick={() => void linkOpenPermissionSettings('screen')}
                className="px-2.5 py-1 rounded xq-btn-primary text-xs cursor-pointer"
              >
                打开屏幕录制设置
              </button>
            )}
            {needsAccessPerm && (
              <button
                type="button"
                onClick={() => void linkOpenPermissionSettings('accessibility')}
                className="px-2.5 py-1 rounded xq-btn-secondary text-xs cursor-pointer"
              >
                打开辅助功能设置
              </button>
            )}
          </div>
        </div>
      )}

      {/* 输入能力说明（如纯 Wayland 无 DISPLAY 时自动走棋不可用） */}
      {targets && targets.inputReady === false && targets.inputNote ? (
        <div className="rounded-lg border border-[var(--xq-accent-gold)]/40 bg-[var(--xq-accent-gold)]/8 p-3 text-xs flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0 mt-0.5" />
          <div>
            <div className="font-medium xq-text-primary">自动走棋输入暂不可用</div>
            <div className="xq-text-muted mt-0.5">{targets.inputNote}</div>
          </div>
        </div>
      ) : null}

      {/* 页签切换 */}
      <div className="flex items-center justify-between border-b xq-border pb-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('setup')}
            className={`px-3 py-1 rounded-md text-xs font-medium cursor-pointer ${
              tab === 'setup' ? 'xq-btn-option-active border' : 'xq-text-secondary'
            }`}
          >
            目标与设置
          </button>
          <button
            type="button"
            onClick={() => setTab('calibrate')}
            className={`px-3 py-1 rounded-md text-xs font-medium cursor-pointer ${
              tab === 'calibrate' ? 'xq-btn-option-active border' : 'xq-text-secondary'
            }`}
          >
            校准与预览
          </button>
        </div>

        {profiles.length > 0 && (
          <div className="flex items-center gap-2 text-xs">
            <span className="xq-text-muted">方案:</span>
            <ThemeSelect
              value={selectedProfileId ?? ''}
              options={[
                { value: '', label: '自动识别' },
                ...profiles.map((p) => ({ value: p.id, label: p.name })),
              ]}
              onChange={(next) => setSelectedProfileId(next || null)}
              ariaLabel="模板方案"
              menuAlign="right"
              triggerClassName="px-2.5 py-1 text-xs"
            />
          </div>
        )}
      </div>

      {tab === 'setup' ? (
        <div className="space-y-4">
          <LinkModePicker
            mode={linkConfig.mode}
            canLinkObserve={canLinkObserve}
            canLinkAutoPlay={canLinkAutoPlay}
            onSelectMode={handleModeSelect}
            onRequireAccount={() =>
              requireAccount(
                canLinkObserve
                  ? '自动走棋为付费会员功能，请升级会员后启用'
                  : '连线需登录后使用（免费账号即可观棋）',
              )
            }
          />

          <div className="border-t xq-border pt-3">
            <LinkTargetPicker
              targets={targets}
              loading={loadingTargets}
              selectedSpec={selectedSpec}
              probeHint={probeHint}
              showAllWindows={showAllWindows}
              onSelect={handleSelectTarget}
              onRefresh={() => void refreshTargets()}
              onToggleShowAllWindows={() => {
                const next = !showAllWindows;
                setShowAllWindows(next);
                void refreshTargets(next);
              }}
            />
          </div>

          <div className="border-t xq-border pt-3">
            <LinkSettings
              config={linkConfig}
              models={models}
              books={books}
              profiles={profiles}
              modelProgressMsg={modelProgressMsg}
              onChangeConfig={async (next) => {
                await onUpdateLinkConfig(next);
              }}
              onRefreshModels={refreshModels}
              onRefreshBooks={refreshBooks}
              onRefreshProfiles={refreshProfiles}
              syncStudyStrength={syncStudyStrength}
              onChangeSyncStudyStrength={onChangeSyncStudyStrength}
              onStatus={onStatus}
            />
          </div>
        </div>
      ) : (
        <LinkCalibrateView
          uiState={uiState}
          profiles={profiles}
          selectedProfileId={selectedProfileId}
          selectedSpec={selectedSpec}
          selectedLabel={selectedLabel}
          linkMode={linkConfig.mode}
          currentBoardFen={currentBoardFen}
          onChangeOrientationPref={onChangeOrientationPref}
          onRefreshProfiles={refreshProfiles}
          onBackToSetup={() => setTab('setup')}
          onSynced={onClose}
          onStatus={onStatus}
        />
      )}

      <div className="pt-2 text-[0.7rem] xq-text-muted border-t xq-border">
        <span>
          急停快捷键：{formatHotkeyLabel(linkConfig.advanced.emergencyHotkey)} · 自动走棋时将鼠标移至屏幕左上角亦可紧急暂停
        </span>
      </div>
    </div>
  );
};
