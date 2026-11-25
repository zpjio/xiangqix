import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Link2, Lock, Play, ShieldCheck, Square, X } from 'lucide-react';
import {
  linkGetRiskNotice,
  linkListBooks,
  linkListProfiles,
  linkListTargets,
  linkOpenPermissionSettings,
  modelListCatalog,
  onModelInstallProgress,
} from '../../linkBridge';
import type {
  BookSummaryDto,
  LinkConfig,
  LinkMode,
  LinkUiState,
  ModelCatalogItemDto,
  ProfileSummaryDto,
  RiskNoticeDto,
  SourceSpecDto,
  TargetsListDto,
} from '../../types/link';
import { ThemeSelect } from '../ThemeSelect';
import { AutoPlayConfirmModal } from './AutoPlayConfirmModal';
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
    if (!parsed?.spec?.kind || parsed.spec.value == null) return null;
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
  canLinkObserve: boolean;
  canLinkAutoPlay: boolean;
  onStartLink: (spec: SourceSpecDto, label: string, profileId?: string | null) => Promise<void>;
  onStopLink: () => Promise<void>;
  onUpdateLinkConfig: (next: LinkConfig) => Promise<LinkConfig>;
  onChangeLinkMode: (mode: LinkMode) => Promise<LinkConfig>;
  onAcceptAutoplayRisk: () => Promise<LinkConfig>;
  onConfirmAutoplaySession: (confirmed: boolean) => Promise<void>;
  onOpenCloudAccountModal: () => void;
  onStatus: (msg: string) => void;
  onClose: () => void;
}

export const LinkModal: React.FC<LinkModalProps> = ({
  uiState,
  linkConfig,
  currentBoardFen,
  canLinkObserve,
  canLinkAutoPlay,
  onStartLink,
  onStopLink,
  onUpdateLinkConfig,
  onChangeLinkMode,
  onAcceptAutoplayRisk,
  onConfirmAutoplaySession,
  onOpenCloudAccountModal,
  onStatus,
  onClose,
}) => {
  const [tab, setTab] = useState<'setup' | 'calibrate'>(
    uiState.resyncPrompt ? 'calibrate' : 'setup',
  );

  // Jump to calibrate when host nudges for FEN sync (e.g. Sync button while Syncing).
  useEffect(() => {
    if (uiState.resyncPrompt) {
      setTab('calibrate');
    }
  }, [uiState.resyncPrompt]);
  const [targets, setTargets] = useState<TargetsListDto | null>(null);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [selectedSpec, setSelectedSpec] = useState<SourceSpecDto | null>(null);
  const [selectedLabel, setSelectedLabel] = useState('');
  const [replayPath, setReplayPath] = useState('');
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [models, setModels] = useState<ModelCatalogItemDto[]>([]);
  const [books, setBooks] = useState<BookSummaryDto[]>([]);
  const [profiles, setProfiles] = useState<ProfileSummaryDto[]>([]);
  const [modelProgressMsg, setModelProgressMsg] = useState<string | null>(null);
  const [riskModal, setRiskModal] = useState<RiskNoticeDto | null>(null);
  const [starting, setStarting] = useState(false);
  const [probeHint, setProbeHint] = useState<string | null>(null);
  /** Once the user picks a target, auto-recommend must not overwrite it. */
  const userPickedRef = useRef(false);

  const applyTargetList = useCallback(
    (res: TargetsListDto, probed: boolean) => {
      setTargets(res);
      // Drop sticky window pick if that window id no longer exists (app relaunch).
      if (userPickedRef.current && selectedSpec?.kind === 'window') {
        const stillThere = res.windows.some((w) => w.window.id === selectedSpec.value);
        if (!stillThere) {
          userPickedRef.current = false;
          setSelectedSpec(null);
          setSelectedLabel('');
          setProbeHint('上次窗口已失效，请重新点选或「自动识窗」。');
        }
      }
      const scored = res.windows.filter((w) => w.boardScore != null);
      if (probed) {
        if (res.recommendedWindowId != null && !userPickedRef.current) {
          const hit = res.windows.find((w) => w.window.id === res.recommendedWindowId);
          if (hit) {
            setSelectedSpec({ kind: 'window', value: hit.window.id });
            setSelectedLabel(hit.window.title);
            setProbeHint('已自动选中置信度明显更高的棋盘窗口，可直接一键连线。');
            return;
          }
        }
        if (scored.length > 1) {
          setProbeHint(`找到 ${scored.length} 个疑似棋盘窗口，请点选其中一个确认。`);
        } else if (scored.length === 1 && !userPickedRef.current) {
          const only = scored[0]!;
          setSelectedSpec({ kind: 'window', value: only.window.id });
          setSelectedLabel(only.window.title);
          setProbeHint('找到 1 个疑似棋盘窗口，已帮你选中，可直接一键连线。');
        } else if (scored.length === 0) {
          setProbeHint(
            res.windows.length > 0
              ? '未在窗口画面中识别到棋盘，请手动点选目标窗口；仍不行再展开下方全屏。'
              : '未发现外部窗口。请打开象棋软件后点「自动识窗」，或展开全屏作为后备。',
          );
        } else {
          setProbeHint(null);
        }
      } else if (!userPickedRef.current && !selectedSpec) {
        setProbeHint(
          res.windows.length > 0
            ? '请点选要连线的窗口，或点「自动识窗」探测棋盘。'
            : '未发现外部窗口。可先打开象棋软件再刷新，或使用全屏后备。',
        );
      }
    },
    [selectedSpec],
  );

  const refreshTargets = useCallback(
    async (probe: boolean) => {
      setLoadingTargets(true);
      if (probe) {
        setProbeHint('正在探测各窗口是否含棋盘…');
      }
      try {
        const res = await linkListTargets(probe);
        applyTargetList(res, probe);
      } catch (e) {
        onStatus(`枚举目标失败：${String(e)}`);
        setProbeHint('枚举窗口失败，请检查屏幕录制权限后重试。');
      } finally {
        setLoadingTargets(false);
      }
    },
    [applyTargetList, onStatus],
  );

  const refreshModels = useCallback(async (remote: boolean) => {
    const list = await modelListCatalog(remote).catch(() => []);
    setModels(list);
  }, []);

  const refreshBooks = useCallback(async () => {
    const list = await linkListBooks().catch(() => []);
    setBooks(list);
  }, []);

  const refreshProfiles = useCallback(async () => {
    const list = await linkListProfiles().catch(() => []);
    setProfiles(list);
  }, []);

  useEffect(() => {
    const sticky = loadStickyTarget();
    if (sticky) {
      userPickedRef.current = true;
      setSelectedSpec(sticky.spec);
      setSelectedLabel(sticky.label);
      setProbeHint('已恢复上次选择的目标，可直接一键连线；需要换窗时再点「自动识窗」。');
      // Refresh the list only — do not re-probe and overwrite the sticky pick.
      void refreshTargets(false);
    } else {
      void refreshTargets(true);
    }
    void refreshModels(false);
    void refreshBooks();
    void refreshProfiles();
    let unlisten: (() => void) | undefined;
    void onModelInstallProgress((p) => {
      const pct = p.total > 0 ? ` (${Math.round((p.loaded / p.total) * 100)}%)` : '';
      setModelProgressMsg(`${p.message}${pct}`);
      if (p.phase === 'ready') {
        setTimeout(() => setModelProgressMsg(null), 2500);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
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

  const handleSelectTarget = useCallback((spec: SourceSpecDto, label: string) => {
    userPickedRef.current = true;
    setSelectedSpec(spec);
    setSelectedLabel(label);
    setProbeHint(null);
    saveStickyTarget(spec, label);
  }, []);

  const handleOneClickStart = async () => {
    if (!canLinkObserve) {
      requireAccount('连线需登录后使用（免费账号即可观棋）');
      return;
    }
    setStarting(true);
    try {
      let spec = selectedSpec;
      let label = selectedLabel;
      if (!spec) {
        const probed = await linkListTargets(true);
        applyTargetList(probed, true);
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
      await onStartLink(spec, label, selectedProfileId);
      onClose();
    } catch (e) {
      onStatus(`启动连线失败：${String(e)}`);
    } finally {
      setStarting(false);
    }
  };

  const handleModeSelect = async (mode: LinkMode) => {
    if (mode === 'observe' || mode === 'assist') {
      if (!canLinkObserve) {
        requireAccount('连线需登录后使用（免费账号即可观棋）');
        return;
      }
      await onChangeLinkMode('observe');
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
    const notice = await linkGetRiskNotice();
    if (!notice.accepted || !uiState.autoplaySessionConfirmed) {
      setRiskModal(notice);
      return;
    }
    await onChangeLinkMode('auto_play');
  };

  const perms = targets?.permissions;
  const needsScreenPerm = perms?.screenRecording === 'denied';
  const needsAccessPerm = perms?.accessibility === 'denied';

  return (
    <div className="p-5 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Link2 className="w-5 h-5 text-[var(--xq-accent-gold)]" />
          <div>
            <h2 className="font-serif-sc font-bold text-base xq-text-primary">象棋X 自动连线</h2>
            <p className="text-xs xq-text-muted">
              跨平台截窗识局 · 合法着法防抖 · 默认安全观棋
            </p>
          </div>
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
                {starting ? '启动中…' : canLinkObserve ? '一键连线' : '登录后连线'}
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

        <div className="flex items-center gap-2 text-xs">
          <span className="xq-text-muted">方案:</span>
          <ThemeSelect
            value={selectedProfileId ?? ''}
            options={[
              { value: '', label: '自动识别（零配置）' },
              ...profiles.map((p) => ({ value: p.id, label: p.name })),
            ]}
            onChange={(next) => setSelectedProfileId(next || null)}
            ariaLabel="模板方案"
            menuAlign="right"
            triggerClassName="px-2.5 py-1 text-xs"
          />
        </div>
      </div>

      {tab === 'setup' ? (
        <div className="space-y-4">
          <LinkModePicker
            mode={linkConfig.mode}
            isActiveSession={uiState.active}
            autoplaySessionConfirmed={uiState.autoplaySessionConfirmed}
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
              selectedLabel={selectedLabel}
              probeHint={probeHint}
              replayPath={replayPath}
              onChangeReplayPath={setReplayPath}
              onSelect={handleSelectTarget}
              onRefresh={(probe) => void refreshTargets(probe)}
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
              onStatus={onStatus}
            />
          </div>
        </div>
      ) : (
        <LinkCalibrateView
          uiState={uiState}
          profiles={profiles}
          selectedProfileId={selectedProfileId}
          currentBoardFen={currentBoardFen}
          onRefreshProfiles={refreshProfiles}
          onStatus={onStatus}
        />
      )}

      <div className="pt-1 flex items-center justify-between text-[0.7rem] xq-text-muted border-t xq-border">
        <span className="flex items-center gap-1">
          <ShieldCheck className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
          <span>观棋默认零干预 · 急停热键 {linkConfig.advanced.emergencyHotkey}</span>
        </span>
        <span>xiangqix.com</span>
      </div>

      {riskModal && (
        <AutoPlayConfirmModal
          riskText={riskModal.text}
          alreadyAccepted={riskModal.accepted}
          onCancel={() => setRiskModal(null)}
          onConfirm={async () => {
            if (!riskModal.accepted) {
              await onAcceptAutoplayRisk();
            }
            await onConfirmAutoplaySession(true);
            await onChangeLinkMode('auto_play');
            setRiskModal(null);
            onStatus(
              uiState.active
                ? '已确认并开启自动走棋'
                : '已确认本次会话启用自动走棋，点击「一键连线」即可启动',
            );
          }}
        />
      )}
    </div>
  );
};
