import { Channel, invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  BookSummaryDto,
  CorrectPreviewSquaresArgs,
  LinkConfig,
  LinkEventDto,
  LinkMode,
  LinkPermissionsDto,
  LinkStatusSnapshotDto,
  ModelCatalogItemDto,
  ModelInstallProgressDto,
  Orientation,
  OurSideChoice,
  ProfileSummaryDto,
  SourceSpecDto,
  StaticRecognitionResultDto,
  TargetPreviewDto,
  TargetProfileDto,
  TargetsListDto,
  VisionResyncResultDto,
} from './types/link';

function inTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function requireTauri(action: string): void {
  if (!inTauri()) {
    throw new Error(`浏览器预览无法${action}，请使用桌面客户端`);
  }
}

/** Collapse deprecated `assist` into `observe` (hints are always shown). */
export function normalizeLinkMode(mode: LinkMode): Exclude<LinkMode, 'assist'> {
  return mode === 'assist' ? 'observe' : mode;
}

export function normalizeLinkConfig(config: LinkConfig): LinkConfig {
  const mode = normalizeLinkMode(config.mode);
  const syncBoard = config.syncBoard ?? true;
  const syncStudyAnalysis = config.syncStudyAnalysis ?? null;
  const autoMiniOnAutoPlay = config.autoMiniOnAutoPlay ?? false;
  const autoContinueNewGame = config.advanced.autoContinueNewGame ?? false;
  if (
    mode === config.mode &&
    syncBoard === config.syncBoard &&
    syncStudyAnalysis === config.syncStudyAnalysis &&
    autoMiniOnAutoPlay === config.autoMiniOnAutoPlay &&
    autoContinueNewGame === config.advanced.autoContinueNewGame
  ) {
    return config;
  }
  return {
    ...config,
    mode,
    syncBoard,
    syncStudyAnalysis,
    autoMiniOnAutoPlay,
    advanced:
      autoContinueNewGame === config.advanced.autoContinueNewGame
        ? config.advanced
        : { ...config.advanced, autoContinueNewGame },
  };
}

export function defaultLinkConfig(): LinkConfig {
  return {
    schemaVersion: 1,
    brand: 'xiangqix.com',
    mode: 'observe',
    style: 'balanced',
    useOpeningBook: true,
    recognition: 'auto',
    syncBoard: true,
    syncStudyAnalysis: null,
    autoMiniOnAutoPlay: false,
    autoplayRiskAck: { status: 'none' },
    advanced: {
      timeControl: {
        baseMs: 1_800_000,
        incrementMs: 5_000,
        perMoveMs: null,
        byoyomiMs: null,
      },
      useCloudBook: false,
      cloudBookEndpoint: null,
      cloudTimeoutMs: 1800,
      bookMaxPly: 20,
      bookPolicy: { weighted_random: { top_k: 6, temperature: 1.0 } },
      bookScoreDropLimitCp: 40,
      enablePonder: true,
      emergencyHotkey: 'CommandOrControl+Alt+P',
      moveGesture: 'click',
      restoreCursor: false,
      animationWaitMs: 120,
      debounceFrames: 1,
      mintimeMs: 80,
      modelMirrorUrl: null,
      activeModelId: null,
      exportDatasetOptIn: false,
      autoContinueNewGame: false,
    },
  };
}

export async function linkListTargets(
  detectBoards = true,
  includeAll = false,
): Promise<TargetsListDto> {
  if (!inTauri()) {
    return {
      windows: [],
      monitors: [],
      cameras: [],
      permissions: {
        screenRecording: 'not_required',
        accessibility: 'not_required',
        camera: 'not_required',
        note: '浏览器预览模式无法截取桌面窗口',
      },
      inputReady: false,
      inputNote: '仅桌面客户端支持连线与自动走棋',
      isElevated: false,
      canRelaunchElevated: false,
      recommendedWindowId: null,
      hiddenWindowCount: 0,
    };
  }
  return invoke<TargetsListDto>('link_list_targets', { detectBoards, includeAll });
}

export async function linkPreviewTarget(
  spec: SourceSpecDto,
  profileId?: string | null,
  orientationOverride?: Orientation | null,
): Promise<TargetPreviewDto> {
  requireTauri('预览目标窗口');
  return invoke<TargetPreviewDto>('link_preview_target', {
    spec,
    profileId: profileId ?? null,
    orientationOverride: orientationOverride ?? null,
  });
}

export async function linkActivateTargetWindow(windowId: number): Promise<void> {
  requireTauri('切换外部窗口');
  await invoke('link_activate_target_window', { windowId });
}

export async function linkCorrectPreviewSquares(
  args: CorrectPreviewSquaresArgs,
): Promise<TargetPreviewDto> {
  requireTauri('纠错预览棋子');
  return invoke<TargetPreviewDto>('link_correct_preview_squares', { args });
}

export async function linkStart(
  spec: SourceSpecDto,
  profileId: string | null,
  onEvent: (ev: LinkEventDto) => void,
  autoPlay = false,
  initialOrientation?: Orientation | null,
  initialOurSide?: OurSideChoice | null,
): Promise<LinkStatusSnapshotDto> {
  requireTauri('启动连线');
  const ch = new Channel<LinkEventDto>();
  ch.onmessage = onEvent;
  return invoke<LinkStatusSnapshotDto>('link_start', {
    args: {
      spec,
      profileId,
      autoPlay,
      initialOrientation: initialOrientation ?? null,
      initialOurSide: initialOurSide ?? null,
    },
    onEvent: ch,
  });
}

export async function linkStop(): Promise<void> {
  if (!inTauri()) return;
  await invoke('link_stop');
}

export async function linkPause(): Promise<void> {
  requireTauri('暂停连线');
  await invoke('link_pause');
}

export async function linkResume(): Promise<void> {
  requireTauri('恢复连线');
  await invoke('link_resume');
}

export async function linkAcceptAutoplayRisk(): Promise<LinkConfig> {
  requireTauri('确认风险告知');
  return invoke<LinkConfig>('link_accept_autoplay_risk');
}

export async function linkConfirmAutoplaySession(confirmed: boolean): Promise<void> {
  requireTauri('切换自动走棋会话确认');
  await invoke('link_confirm_autoplay_session', { confirmed });
}

export async function linkResyncFen(
  fen: string,
  ourSide?: 'red' | 'black',
  orientation?: 'red_bottom' | 'black_bottom',
): Promise<void> {
  requireTauri('校准局面');
  await invoke('link_resync_fen', {
    fen,
    ourSide: ourSide ?? null,
    orientation: orientation ?? null,
  });
}

/**
 * Re-locate and re-identify the live external-window recognition (any position).
 * Passing `orientation = null` enables automatic RedBottom/BlackBottom detection;
 * passing `resetTemplates = true` clears stale piece templates first.
 */
export async function linkResyncVision(
  ourSide?: 'red' | 'black' | 'auto',
  orientation?: 'red_bottom' | 'black_bottom' | null,
  resetTemplates = false,
): Promise<VisionResyncResultDto> {
  requireTauri('重新识别');
  return invoke<VisionResyncResultDto>('link_resync_vision', {
    ourSide: ourSide ?? null,
    orientation: orientation ?? null,
    resetTemplates,
  });
}

export async function linkSetOrientation(
  orientation: Orientation | null,
  ourSide?: 'red' | 'black' | 'auto' | null,
): Promise<void> {
  requireTauri('切换朝向设置');
  await invoke('link_set_orientation', {
    orientation,
    ourSide: ourSide ?? null,
  });
}

export async function linkSetPreviewEnabled(enabled: boolean): Promise<void> {
  if (!inTauri()) return;
  await invoke('link_set_preview_enabled', { enabled }).catch(() => {});
}

export async function linkGetConfig(): Promise<LinkConfig> {
  if (!inTauri()) return defaultLinkConfig();
  return normalizeLinkConfig(await invoke<LinkConfig>('link_get_config'));
}

export async function linkSetConfig(config: LinkConfig): Promise<LinkConfig> {
  const normalized = normalizeLinkConfig(config);
  if (!inTauri()) return normalized;
  return normalizeLinkConfig(await invoke<LinkConfig>('link_set_config', { config: normalized }));
}

export async function linkSetMode(mode: LinkMode): Promise<LinkConfig> {
  const normalized = normalizeLinkMode(mode);
  if (!inTauri()) {
    return { ...defaultLinkConfig(), mode: normalized };
  }
  return normalizeLinkConfig(await invoke<LinkConfig>('link_set_mode', { mode: normalized }));
}

export async function linkPermissionsStatus(): Promise<LinkPermissionsDto> {
  if (!inTauri()) {
    return {
      screenRecording: 'not_required',
      accessibility: 'not_required',
      camera: 'not_required',
      note: '浏览器预览模式',
    };
  }
  return invoke<LinkPermissionsDto>('link_permissions_status');
}

export interface LinkDiagnosticsIssueDto {
  tsMs: number;
  kind: string;
  message: string;
  count: number;
}

export interface LinkDiagnosticsSummaryDto {
  sessionId: string | null;
  sessionCount: number;
  totalEvents: number;
  positionConfirmedCount: number;
  actionPlannedCount: number;
  actionExecutedCount: number;
  warningCount: number;
  lastState: string | null;
  lastReason: string | null;
  lastConfidencePct: number | null;
  lastFps: number | null;
  lastLatencyP95Ms: number | null;
  lastRecognizer: string | null;
  recentIssues: LinkDiagnosticsIssueDto[];
}

export async function linkRecentDiagnostics(
  maxEvents = 25,
): Promise<LinkDiagnosticsSummaryDto | null> {
  if (!inTauri()) {
    return null;
  }
  return invoke<LinkDiagnosticsSummaryDto>('link_recent_diagnostics', {
    maxEvents,
  });
}

export async function linkOpenPermissionSettings(kind: 'screen' | 'accessibility' | 'camera'): Promise<void> {
  requireTauri('打开系统设置');
  await invoke('link_open_permission_settings', { kind });
}

export async function linkRelaunchApp(elevated = false): Promise<void> {
  requireTauri(elevated ? '以管理员身份重启' : '重启应用');
  await invoke('link_relaunch_app', { elevated });
}

export type LinkRestartReason = 'screen_permission' | 'elevate';

const LINK_REOPEN_AFTER_RESTART_KEY = 'xiangqix_link_reopen_after_restart_v1';
const LINK_REOPEN_TTL_MS = 5 * 60 * 1000;

interface StoredLinkReopenState {
  reason: LinkRestartReason;
  createdAt: number;
  modalOpened: boolean;
}

function readLinkReopenState(now = Date.now()): StoredLinkReopenState | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LINK_REOPEN_AFTER_RESTART_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredLinkReopenState>;
    if (
      (parsed.reason !== 'screen_permission' && parsed.reason !== 'elevate') ||
      typeof parsed.createdAt !== 'number'
    ) {
      localStorage.removeItem(LINK_REOPEN_AFTER_RESTART_KEY);
      return null;
    }
    if (now - parsed.createdAt > LINK_REOPEN_TTL_MS || parsed.createdAt > now + 60_000) {
      localStorage.removeItem(LINK_REOPEN_AFTER_RESTART_KEY);
      return null;
    }
    return {
      reason: parsed.reason,
      createdAt: parsed.createdAt,
      modalOpened: Boolean(parsed.modalOpened),
    };
  } catch {
    return null;
  }
}

export function markLinkReopenAfterRestart(reason: LinkRestartReason, now = Date.now()): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const payload: StoredLinkReopenState = { reason, createdAt: now, modalOpened: false };
    localStorage.setItem(LINK_REOPEN_AFTER_RESTART_KEY, JSON.stringify(payload));
  } catch {
    /* ignore storage quota */
  }
}

export function clearLinkReopenAfterRestart(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(LINK_REOPEN_AFTER_RESTART_KEY);
  } catch {
    /* ignore */
  }
}

/** Called once on App mount to auto-reopen LinkModal after a permission/elevation restart. */
export function consumeLinkReopenModalFlag(now = Date.now()): LinkRestartReason | null {
  const state = readLinkReopenState(now);
  if (!state || state.modalOpened) return null;
  try {
    localStorage.setItem(
      LINK_REOPEN_AFTER_RESTART_KEY,
      JSON.stringify({ ...state, modalOpened: true }),
    );
  } catch {
    /* ignore */
  }
  return state.reason;
}

/** Called once inside LinkModal mount to inspect why the app just restarted and clear the flag. */
export function consumeLinkRestartHint(now = Date.now()): LinkRestartReason | null {
  const state = readLinkReopenState(now);
  clearLinkReopenAfterRestart();
  return state?.reason ?? null;
}

export async function linkListProfiles(): Promise<ProfileSummaryDto[]> {
  if (!inTauri()) return [];
  return invoke<ProfileSummaryDto[]>('link_list_profiles');
}

export async function linkSaveProfile(profile: TargetProfileDto): Promise<TargetProfileDto> {
  requireTauri('保存方案');
  return invoke<TargetProfileDto>('link_save_profile', { profile });
}

export async function linkDeleteProfile(profileId: string): Promise<void> {
  requireTauri('删除方案');
  await invoke('link_delete_profile', { profileId });
}

export async function linkExportProfileZip(profileId: string): Promise<string | null> {
  requireTauri('导出方案');
  return invoke<string | null>('link_export_profile_zip', { profileId });
}

export async function linkImportProfileZip(): Promise<ProfileSummaryDto | null> {
  requireTauri('导入方案');
  return invoke<ProfileSummaryDto | null>('link_import_profile_zip');
}

export async function linkCaptureTemplatesFromFen(
  profileId: string,
  fen: string,
  orientation: Orientation,
): Promise<void> {
  requireTauri('采样棋子模板');
  await invoke('link_capture_templates_from_fen', { profileId, fen, orientation });
}

export async function linkPickBoardImage(): Promise<string | null> {
  requireTauri('选择图片');
  return invoke<string | null>('link_pick_board_image');
}

export async function linkRecognizeImage(opts: {
  path?: string;
  base64Bytes?: string;
  profileId?: string;
  sideToMove?: 'red' | 'black';
}): Promise<StaticRecognitionResultDto> {
  requireTauri('图片识图');
  return invoke<StaticRecognitionResultDto>('link_recognize_image', {
    args: {
      path: opts.path ?? null,
      base64Bytes: opts.base64Bytes ?? null,
      profileId: opts.profileId ?? null,
      sideToMove: opts.sideToMove ?? 'red',
    },
  });
}

export async function linkExportDataset(fen: string, orientation: Orientation): Promise<string> {
  requireTauri('导出标注样本');
  return invoke<string>('link_export_dataset', { fen, orientation });
}

export async function linkListBooks(): Promise<BookSummaryDto[]> {
  if (!inTauri()) return [];
  return invoke<BookSummaryDto[]>('link_list_books');
}

export async function linkBuildBookFromPgn(
  bookName?: string,
  maxPly?: number,
): Promise<{ gamesProcessed: number; movesIndexed: number; uniqueEntries: number } | null> {
  requireTauri('从 PGN 构建开局库');
  return invoke('link_build_book_from_pgn', {
    bookName: bookName ?? null,
    maxPly: maxPly ?? null,
  });
}

export async function modelListCatalog(refreshRemote = false): Promise<ModelCatalogItemDto[]> {
  if (!inTauri()) return [];
  return invoke<ModelCatalogItemDto[]>('model_list_catalog', { refreshRemote });
}

export async function modelInstall(modelId: string): Promise<ModelCatalogItemDto> {
  requireTauri('下载识别模型');
  return invoke<ModelCatalogItemDto>('model_install', { modelId });
}

export async function modelUninstall(modelId: string): Promise<void> {
  requireTauri('卸载识别模型');
  await invoke('model_uninstall', { modelId });
}

export async function modelSetActive(
  modelId: string | null,
  active?: boolean,
): Promise<void> {
  requireTauri('切换识别模型');
  await invoke('model_set_active', { modelId, active: active ?? null });
}

export async function onModelInstallProgress(
  handler: (payload: ModelInstallProgressDto) => void,
): Promise<UnlistenFn> {
  if (!inTauri()) return () => {};
  return listen('link://model-progress', (ev) => {
    handler(ev.payload as ModelInstallProgressDto);
  });
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunk) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunk)));
  }
  return btoa(parts.join(''));
}

/**
 * Formats an emergency hotkey string (e.g. `CommandOrControl+Alt+P`) for the host OS.
 */
export function formatHotkeyLabel(raw: string, isMac?: boolean): string {
  const mac =
    isMac ??
    (typeof navigator !== 'undefined' &&
      /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || ''));
  const parts = raw
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return raw;
  const mapped = parts.map((tok) => {
    const low = tok.toLowerCase();
    if (mac) {
      if (
        low === 'commandorcontrol' ||
        low === 'cmdorctrl' ||
        low === 'command' ||
        low === 'cmd' ||
        low === 'super' ||
        low === 'meta'
      ) {
        return '⌘';
      }
      if (low === 'alt' || low === 'option') return '⌥';
      if (low === 'shift') return '⇧';
      if (low === 'control' || low === 'ctrl') return '⌃';
    } else {
      if (
        low === 'commandorcontrol' ||
        low === 'cmdorctrl' ||
        low === 'control' ||
        low === 'ctrl'
      ) {
        return 'Ctrl';
      }
      if (low === 'alt' || low === 'option') return 'Alt';
      if (low === 'shift') return 'Shift';
      if (low === 'super' || low === 'meta') return 'Win';
    }
    return tok.length === 1 ? tok.toUpperCase() : tok;
  });
  return mac ? mapped.join('') : mapped.join('+');
}

export async function linkSetMiniWindowMode(
  enabled: boolean,
  showBoard = false,
): Promise<boolean> {
  if (!inTauri()) {
    return enabled;
  }
  return invoke<boolean>('window_set_link_mini_mode', { enabled, showBoard });
}

export async function linkSetWindowAlwaysOnTop(enabled: boolean): Promise<boolean> {
  if (!inTauri()) {
    return enabled;
  }
  return invoke<boolean>('window_set_always_on_top', { enabled });
}

export async function linkReleasePreviewCamera(): Promise<void> {
  if (!inTauri()) {
    return;
  }
  await invoke('link_release_preview_camera');
}
