import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export function isCloudDesktopRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export interface CloudUserProfile {
  userId: string;
  nickname: string;
  avatarUrl?: string | null;
  providers: string[];
  maskedEmail?: string | null;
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
  linkAutoPlay?: boolean;
  aiCoach?: boolean;
  aiCoachDaily?: number;
  liveBroadcast?: boolean;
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
  referralCode?: string | null;
  referredByBound?: boolean;
  referralCount?: number;
  referralRewardDays?: number;
  aiCreditsBalance?: number;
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
  billingEnabled?: boolean;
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
  authMethod?: 'qr' | 'email' | null;
  maskedEmail?: string | null;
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

/** Whether the signed-in account holds a paid Pro membership plan (`planCode !== 'free'`). */
export function isProAccount(status: CloudAccountStatus | null | undefined): boolean {
  if (!status?.signedIn) return false;
  const planCode = status.entitlements?.planCode;
  return Boolean(planCode && planCode !== 'free');
}

/**
 * Whether the signed-in account can access the AI Coach entry point
 * (BYOK / local Ollama is unlimited for signed-in users; official cloud coach follows daily quota + credits).
 * NOTE: This does NOT imply Pro membership — use `isProAccount(status)` for Pro gates.
 */
export function canUseAiCoach(status: CloudAccountStatus | null | undefined): boolean {
  if (!status?.signedIn) return false;
  const ent = status.entitlements;
  if (!ent) return true;
  if (typeof ent.features?.aiCoach === 'boolean') {
    return ent.features.aiCoach;
  }
  return true;
}

/** Whether the signed-in account has Pro membership (monthly+) for camera board observation. */
export function canUseCameraLink(status: CloudAccountStatus | null | undefined): boolean {
  if (!status?.signedIn) return false;
  return isProAccount(status) || status.entitlements?.features?.linkAutoPlay === true;
}

/** Whether the signed-in account has Annual / Lifetime entitlement for live digital-human broadcast. */
export function canUseLiveBroadcast(status: CloudAccountStatus | null | undefined): boolean {
  if (!status?.signedIn) return false;
  const ent = status.entitlements;
  if (!ent) return false;
  if (typeof ent.features?.liveBroadcast === 'boolean') {
    return ent.features.liveBroadcast;
  }
  return ent.features?.linkAutoPlay === true;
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

export type CloudEmailOtpPurpose = 'login' | 'bind';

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

export interface CloudDeviceLimitPayload {
  limit: number;
  currentActive: number;
  devices: CloudDeviceInfo[];
  evictionToken?: string | null;
  detail?: string | null;
}

export interface CloudAuthStepResult {
  outcome: 'signed_in' | 'needs_account_choice' | 'device_limit';
  status?: CloudAccountStatus | null;
  needsAccountChoice: boolean;
  localLibraryCount: number;
  dirtyCount: number;
  previousUserId?: string | null;
  isFirstLink: boolean;
  deviceLimit?: CloudDeviceLimitPayload | null;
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

export async function cloudEmailSend(
  email: string,
  purpose: CloudEmailOtpPurpose = 'bind',
): Promise<CloudOtpSendResult> {
  return await invoke<CloudOtpSendResult>('cloud_email_send', { email, purpose });
}

export async function cloudEmailVerify(
  email: string,
  code: string,
  agreedLegalVersion?: string,
): Promise<CloudAuthStepResult> {
  return await invoke<CloudAuthStepResult>('cloud_email_verify', {
    email,
    code,
    agreedLegalVersion: agreedLegalVersion ?? null,
  });
}

export async function cloudDeviceEvictLogin(params: {
  evictionToken: string;
  evictSessionIds: string[];
  evictAll?: boolean;
  email?: string;
}): Promise<CloudAuthStepResult> {
  return await invoke<CloudAuthStepResult>('cloud_device_evict_login', {
    evictionToken: params.evictionToken,
    evictSessionIds: params.evictSessionIds,
    evictAll: Boolean(params.evictAll),
    email: params.email ?? null,
  });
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

export type CloudBillingChannel = 'alipay' | 'wechat';
export type CloudBillingOrderStatus =
  | 'pending'
  | 'awaiting_approval'
  | 'paid'
  | 'expired'
  | 'rejected'
  | 'refunded';

export interface CloudBillingSku {
  code: string;
  name: string;
  description: string;
  planCode: string;
  durationDays?: number | null;
  priceCents: number;
  originalPriceCents?: number | null;
  badge?: string | null;
  recommended: boolean;
  includesLinkAutoPlay: boolean;
}

export interface CloudCatalogPlan {
  code: string;
  name: string;
  features: CloudPlanFeatures;
}

export interface CloudBillingSkusResponse {
  skus: CloudBillingSku[];
  channels: CloudBillingChannel[];
  plans?: CloudCatalogPlan[];
}

export interface CloudBillingOrder {
  orderId: string;
  outTradeNo: string;
  skuCode: string;
  skuName: string;
  planCode: string;
  durationDays?: number | null;
  amountCents: number;
  amountYuan: string;
  channel: CloudBillingChannel;
  status: CloudBillingOrderStatus;
  remarkCode?: string | null;
  qrImageUrl?: string | null;
  cashierUrl?: string | null;
  expiresAt: number;
  paidAt?: number | null;
  createdAt: number;
}

export interface CloudMarkPaidResult {
  orderId: string;
  status: CloudBillingOrderStatus;
  message: string;
}

export async function cloudBillingListSkus(): Promise<CloudBillingSkusResponse> {
  return await invoke<CloudBillingSkusResponse>('cloud_billing_list_skus');
}

export async function cloudBillingCreateOrder(
  skuCode: string,
  channel: CloudBillingChannel,
  couponCode?: string,
): Promise<CloudBillingOrder> {
  return await invoke<CloudBillingOrder>('cloud_billing_create_order', {
    skuCode,
    channel,
    couponCode: couponCode?.trim() ? couponCode.trim() : null,
  });
}

export async function cloudBillingMarkPaid(orderId: string): Promise<CloudMarkPaidResult> {
  return await invoke<CloudMarkPaidResult>('cloud_billing_mark_paid', { orderId });
}

export async function cloudBillingGetOrder(orderId: string): Promise<CloudBillingOrder> {
  return await invoke<CloudBillingOrder>('cloud_billing_get_order', { orderId });
}

export async function cloudBillingFetchQrcode(channel: CloudBillingChannel): Promise<string> {
  return await invoke<string>('cloud_billing_fetch_qrcode', { channel });
}

export type CloudMessageCategory = 'system' | 'membership' | 'promo' | 'content';
export type CloudMessageSource = 'direct' | 'campaign';
export type CloudMessageActionType = 'none' | 'open_upgrade' | 'open_url' | 'open_sync';

export interface CloudInboxMessage {
  id: string;
  source: CloudMessageSource;
  category: CloudMessageCategory;
  title: string;
  body: string;
  actionType: CloudMessageActionType;
  actionLabel?: string | null;
  actionTarget?: string | null;
  read: boolean;
  createdAt: number;
}

export interface CloudInboxListResponse {
  messages: CloudInboxMessage[];
  unreadCount: number;
}

export interface CloudUnreadCountResponse {
  unreadCount: number;
}

export async function cloudMessagesList(limit = 40): Promise<CloudInboxListResponse> {
  return await invoke<CloudInboxListResponse>('cloud_messages_list', { limit });
}

export async function cloudMessagesUnreadCount(): Promise<CloudUnreadCountResponse> {
  return await invoke<CloudUnreadCountResponse>('cloud_messages_unread_count');
}

export async function cloudMessagesMarkRead(params: {
  all?: boolean;
  items?: { id: string; source: CloudMessageSource }[];
}): Promise<CloudUnreadCountResponse> {
  return await invoke<CloudUnreadCountResponse>('cloud_messages_mark_read', {
    req: {
      all: Boolean(params.all),
      items: params.items ?? [],
    },
  });
}

export async function cloudMessagesDelete(
  source: CloudMessageSource,
  id: string,
): Promise<void> {
  await invoke<void>('cloud_messages_delete', { source, id });
}

export async function cloudLogout(allDevices = false): Promise<void> {
  await invoke<void>('cloud_logout', { allDevices });
}

export async function cloudDeleteAccount(): Promise<void> {
  await invoke<void>('cloud_delete_account');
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

export type VisionFeedbackSource = 'link_calibrate' | 'recognize_image';

export interface VisionFeedbackInput {
  imageDataUrl: string;
  source: VisionFeedbackSource;
  appName?: string | null;
  predictedFen?: string | null;
  correctedFen?: string | null;
  orientation?: 'red_bottom' | 'black_bottom' | null;
  modelId?: string | null;
  confidencePct?: number | null;
  note?: string | null;
}

export interface VisionFeedbackResponse {
  ok: boolean;
  id: string;
  ossKey: string;
  deduplicated: boolean;
  message: string;
}

export async function cloudSubmitVisionFeedback(
  input: VisionFeedbackInput,
): Promise<VisionFeedbackResponse> {
  return await invoke<VisionFeedbackResponse>('cloud_submit_vision_feedback', { input });
}

export interface CloudShareSnapshotResult {
  code: string;
  scene: string;
  urlLink?: string | null;
  shortUrl?: string | null;
}

export async function cloudCreateShareSnapshot(input: {
  token: string;
  withUrlLink?: boolean;
  referralCode?: string | null;
}): Promise<CloudShareSnapshotResult | null> {
  if (!isCloudDesktopRuntime()) return null;
  return await invoke<CloudShareSnapshotResult>('cloud_create_share_snapshot', { input });
}

export async function onCloudSessionInvalidated(
  listener: (reason: string) => void,
): Promise<() => void> {
  if (!isCloudDesktopRuntime()) {
    return () => {};
  }
  return await listen<string>('cloud-session-invalidated', (event) => {
    listener(event.payload || 'session_expired');
  });
}
