import React, { useCallback, useEffect, useState } from 'react';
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

  const refreshTargets = useCallback(async (probe: boolean) => {
    setLoadingTargets(true);
    try {
      const res = await linkListTargets(probe);
      setTargets(res);
      if (res.recommendedWindowId) {
        const hit = res.windows.find((w) => w.window.id === res.recommendedWindowId);
        if (hit) {
          setSelectedSpec({ kind: 'window', value: hit.window.id });
          setSelectedLabel(hit.window.title);
        }
      } else if (!selectedSpec && res.monitors.length > 0) {
        const primary = res.monitors.find((m) => m.isPrimary) ?? res.monitors[0]!;
        setSelectedSpec({ kind: 'monitor', value: primary.id });
        setSelectedLabel(`全屏：${primary.name}`);
      }
    } catch (e) {
      onStatus(`枚举目标失败：${String(e)}`);
    } finally {
      setLoadingTargets(false);
    }
  }, [selectedSpec, onStatus]);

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
    void refreshTargets(false);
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
  }, [refreshTargets, refreshModels, refreshBooks, refreshProfiles]);

  const requireAccount = useCallback(
    (msg: string) => {
      onStatus(msg);
      onOpenCloudAccountModal();
    },
    [onOpenCloudAccountModal, onStatus],
  );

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
        setTargets(probed);
        if (probed.recommendedWindowId) {
          const hit = probed.windows.find((w) => w.window.id === probed.recommendedWindowId);
          spec = { kind: 'window', value: probed.recommendedWindowId };
          label = hit?.window.title ?? '推荐窗口';
        } else if (probed.monitors.length > 0) {
          const mon = probed.monitors.find((m) => m.isPrimary) ?? probed.monitors[0]!;
          spec = { kind: 'monitor', value: mon.id };
          label = `全屏：${mon.name}`;
        }
      }
      if (!spec) {
        onStatus('未能自动定位可用窗口或显示器，请手动选择目标');
        return;
      }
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
              replayPath={replayPath}
              onChangeReplayPath={setReplayPath}
              onSelect={(spec, label) => {
                setSelectedSpec(spec);
                setSelectedLabel(label);
              }}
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
