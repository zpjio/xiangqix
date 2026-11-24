import { invoke } from '@tauri-apps/api/core';

export function isCloudDesktopRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export interface CloudUserProfile {
  userId: string;
  nickname: string;
  avatarUrl?: string | null;
  providers: string[];
  syncSeq: number;
  createdAt: number;
}

export interface CloudPlanFeatures {
  maxSyncedGames: number;
  maxDevices: number;
  syncReview: boolean;
  cloudBookChannel: string;
  visionDaily: number;
  snapshotDays: number;
}

export interface CloudUsage {
  syncedGames: number;
  activeDevices: number;
  visionUsedToday: number;
}

export interface CloudEntitlements {
  planCode: string;
  planName: string;
  expiresAt?: number | null;
  features: CloudPlanFeatures;
  usage: CloudUsage;
}

export interface CloudMetaFeatures {
  syncEnabled: boolean;
  weappLoginEnabled: boolean;
  qrWeappLoginEnabled: boolean;
  emailLoginEnabled: boolean;
  emailBindEnabled?: boolean;
  smsLoginEnabled: boolean;
  redeemUiEnabled: boolean;
  cloudBooksEnabled: boolean;
  visionEnabled: boolean;
  loginNudgesEnabled: boolean;
}

export interface CloudServerMeta {
  service: string;
  apiVersion: string;
  protocolVersion: number;
  loginMethods: string[];
  minClientVersions: {
    desktop: string;
    weapp: string;
    h5: string;
  };
  features: CloudMetaFeatures;
  serverTimeMs: number;
}

export interface CloudAccountStatus {
  signedIn: boolean;
  apiBase: string;
  deviceId: string;
  platform: string;
  deviceName: string;
  user: CloudUserProfile | null;
  entitlements: CloudEntitlements | null;
  serverMeta: CloudServerMeta | null;
  syncCursor: number;
  lastSyncAt: number | null;
  dirtyCount: number;
  localLibraryCount: number;
  syncing: boolean;
  lastError: string | null;
}

export interface CloudSyncRunReport {
  pushed: number;
  pulled: number;
  conflicts: number;
  quotaRejected: number;
  dirtyRemaining: number;
  syncCursor: number;
  syncedAt: number;
  entitlements: CloudEntitlements | null;
}

export interface CloudQrTicket {
  ticketId: string;
  pollSecret: string;
  qrImageUrl: string;
  scene: string;
  expiresAt: number;
}

export type CloudQrStatus = 'pending' | 'scanned' | 'approved' | 'rejected' | 'expired';

export type AccountLinkStrategy = 'merge' | 'keepOffline';

export interface CloudQrPollResult {
  ticketId: string;
  status: CloudQrStatus;
  expiresAt: number;
  auth?: {
    user: CloudUserProfile;
    sessionId: string;
  } | null;
  needsAccountChoice?: boolean;
  localLibraryCount?: number;
  dirtyCount?: number;
  previousUserId?: string | null;
  isFirstLink?: boolean;
}

export interface CloudOtpSendResult {
  sent: boolean;
  cooldownSec: number;
  expiresInSec: number;
}

export interface CloudDeviceInfo {
  sessionId?: string | null;
  deviceId: string;
  deviceName: string;
  platform: string;
  appVersion: string;
  lastSeenAt?: number | null;
  isCurrent: boolean;
}

export interface CloudRedeemResult {
  redeemed: boolean;
  planCode: string;
  expiresAt?: number | null;
}

export async function cloudGetStatus(): Promise<CloudAccountStatus | null> {
  if (!isCloudDesktopRuntime()) return null;
  return await invoke<CloudAccountStatus>('cloud_get_status');
}

export async function cloudSetApiBase(apiBase: string): Promise<CloudAccountStatus> {
  return await invoke<CloudAccountStatus>('cloud_set_api_base', { apiBase });
}

export async function cloudFetchMeta(): Promise<CloudServerMeta> {
  return await invoke<CloudServerMeta>('cloud_fetch_meta');
}

export async function cloudQrCreate(): Promise<CloudQrTicket> {
  return await invoke<CloudQrTicket>('cloud_qr_create');
}

export async function cloudQrPoll(
  ticketId: string,
  pollSecret: string,
): Promise<CloudQrPollResult> {
  return await invoke<CloudQrPollResult>('cloud_qr_poll', { ticketId, pollSecret });
}

export async function cloudCompletePendingAuth(
  strategy: AccountLinkStrategy,
): Promise<CloudAccountStatus> {
  return await invoke<CloudAccountStatus>('cloud_complete_pending_auth', { strategy });
}

export async function cloudCancelPendingAuth(): Promise<void> {
  await invoke<void>('cloud_cancel_pending_auth');
}

export async function cloudEmailSend(email: string): Promise<CloudOtpSendResult> {
  return await invoke<CloudOtpSendResult>('cloud_email_send', { email });
}

/** Bind an email to the signed-in account (no new session is issued). */
export async function cloudEmailBind(email: string, code: string): Promise<CloudUserProfile> {
  return await invoke<CloudUserProfile>('cloud_email_bind', { email, code });
}

export async function cloudSyncNow(): Promise<CloudSyncRunReport> {
  return await invoke<CloudSyncRunReport>('cloud_sync_now');
}

export async function cloudRefreshEntitlements(): Promise<CloudEntitlements> {
  return await invoke<CloudEntitlements>('cloud_refresh_entitlements');
}

export async function cloudListDevices(): Promise<CloudDeviceInfo[]> {
  return await invoke<CloudDeviceInfo[]>('cloud_list_devices');
}

export async function cloudRevokeDevice(sessionId: string): Promise<void> {
  await invoke<void>('cloud_revoke_device', { sessionId });
}

export async function cloudRedeemCode(code: string): Promise<CloudRedeemResult> {
  return await invoke<CloudRedeemResult>('cloud_redeem_code', { code });
}

export async function cloudLogout(allDevices = false): Promise<void> {
  await invoke<void>('cloud_logout', { allDevices });
}

export interface CloudContentPackSummary {
  id: string;
  slug: string;
  title: string;
  subtitle: string;
  description: string;
  category: string;
  tier: 'free' | 'member' | string;
  version: number;
  tags: string[];
  gameCount: number;
  publishedAt?: number | null;
  updatedAt: number;
  entitled: boolean;
  installedVersion?: number | null;
  hasUpdate: boolean;
}

export interface CloudContentPackList {
  packs: CloudContentPackSummary[];
  latestVersion: number;
  serverTimeMs: number;
}

export interface CloudContentPackDownloadReport {
  packSlug: string;
  packTitle: string;
  packVersion: number;
  folderId: string;
  imported: number;
  skippedDuplicates: number;
}

export async function cloudListContentPacks(): Promise<CloudContentPackList> {
  return await invoke<CloudContentPackList>('cloud_list_content_packs');
}

export async function cloudDownloadContentPack(
  packKey: string,
): Promise<CloudContentPackDownloadReport> {
  return await invoke<CloudContentPackDownloadReport>('cloud_download_content_pack', { packKey });
}
