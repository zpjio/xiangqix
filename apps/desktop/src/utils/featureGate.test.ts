import { describe, expect, it } from 'vitest';
import type { CloudAccountStatus } from '../cloudBridge';
import {
  canCustomizeBattlePoster,
  canUseCompareMode,
  FREE_DAILY_AI_COACH_BYOK_LIMIT,
  FREE_DAILY_AI_COACH_CLOUD_LIMIT,
  FREE_DAILY_GAME_REVIEW_LIMIT,
  FREE_DAILY_VISION_FALLBACK_LIMIT,
  getAiCoachQuota,
  getCloudBookAccess,
  getGameReviewQuota,
  getLocalDayKey,
  getMaxMultiPv,
  getVisionQuota,
  GUEST_DAILY_GAME_REVIEW_LIMIT,
  GUEST_DAILY_VISION_LIMIT,
  isProAccount,
} from './featureGate';

function makeStatus(
  signedIn: boolean,
  planCode: string = 'free',
  overrides?: Partial<{
    visionDaily: number;
    cloudBookChannel: string;
  }>,
): CloudAccountStatus {
  return {
    apiBase: 'https://api.xiangqix.test',
    deviceId: 'dev_test_1',
    platform: 'desktop-mac',
    deviceName: 'Mac Test',
    signedIn,
    user: signedIn ? { userId: 'u1', nickname: '棋友', avatarUrl: null, providers: [], syncSeq: 0, createdAt: 0 } : null,
    entitlements: signedIn
      ? {
          planCode,
          planName: planCode === 'free' ? '免费版' : '象棋X Pro',
          expiresAt: null,
          features: {
            maxSyncedGames: planCode === 'free' ? 100 : 5000,
            maxDevices: planCode === 'free' ? 2 : 5,
            syncReview: planCode !== 'free',
            cloudBookChannel: overrides?.cloudBookChannel ?? (planCode === 'free' ? 'free' : 'pro'),
            visionDaily: overrides?.visionDaily ?? (planCode === 'free' ? 10 : 100),
            snapshotDays: planCode === 'free' ? 0 : 30,
          },
          usage: {
            syncedGames: 0,
            activeDevices: 1,
            visionUsedToday: 0,
          },
        }
      : null,
    serverMeta: null,
    syncCursor: 0,
    lastSyncAt: null,
    dirtyCount: 0,
    localLibraryCount: 0,
    syncing: false,
    lastError: null,
  };
}

describe('featureGate', () => {
  it('identifies Pro accounts accurately', () => {
    expect(isProAccount(null)).toBe(false);
    expect(isProAccount(makeStatus(false, 'member'))).toBe(false);
    expect(isProAccount(makeStatus(true, 'free'))).toBe(false);
    expect(isProAccount(makeStatus(true, 'member'))).toBe(true);
    expect(isProAccount(makeStatus(true, 'member_yearly'))).toBe(true);
  });

  it('enforces game review daily quotas for guest, free, and Pro', () => {
    const guest0 = getGameReviewQuota(null, 0);
    expect(guest0.allowed).toBe(true);
    expect(guest0.limit).toBe(GUEST_DAILY_GAME_REVIEW_LIMIT);
    expect(guest0.remaining).toBe(1);

    const guest1 = getGameReviewQuota(null, 1);
    expect(guest1.allowed).toBe(false);
    expect(guest1.remaining).toBe(0);
    expect(guest1.reason).toContain('游客');

    const free2 = getGameReviewQuota(makeStatus(true, 'free'), 2);
    expect(free2.allowed).toBe(true);
    expect(free2.limit).toBe(FREE_DAILY_GAME_REVIEW_LIMIT);
    expect(free2.remaining).toBe(1);

    const free3 = getGameReviewQuota(makeStatus(true, 'free'), 3);
    expect(free3.allowed).toBe(false);
    expect(free3.reason).toContain('Pro');

    const pro99 = getGameReviewQuota(makeStatus(true, 'member'), 99);
    expect(pro99.allowed).toBe(true);
    expect(pro99.limit).toBeNull();
    expect(pro99.remaining).toBeNull();
  });

  it('enforces vision recognition daily quotas from entitlements', () => {
    const guest1 = getVisionQuota(null, 1);
    expect(guest1.allowed).toBe(true);
    expect(guest1.limit).toBe(GUEST_DAILY_VISION_LIMIT);

    const guest2 = getVisionQuota(null, 2);
    expect(guest2.allowed).toBe(false);

    const freeWithConfigured = getVisionQuota(makeStatus(true, 'free', { visionDaily: 8 }), 7);
    expect(freeWithConfigured.allowed).toBe(true);
    expect(freeWithConfigured.limit).toBe(8);

    const freeFallback = getVisionQuota(makeStatus(true, 'free', { visionDaily: 0 }), 4);
    expect(freeFallback.allowed).toBe(true);
    expect(freeFallback.limit).toBe(FREE_DAILY_VISION_FALLBACK_LIMIT);

    const pro100 = getVisionQuota(makeStatus(true, 'member', { visionDaily: 100 }), 99);
    expect(pro100.allowed).toBe(true);
    expect(pro100.remaining).toBe(1);

    const proUnlimited = getVisionQuota(makeStatus(true, 'member', { visionDaily: 0 }), 500);
    expect(proUnlimited.allowed).toBe(true);
    expect(proUnlimited.limit).toBeNull();
  });

  it('gates cloud opening book, compare mode, and Multi-PV 3', () => {
    expect(getCloudBookAccess(null).allowed).toBe(false);
    expect(getCloudBookAccess(null).channel).toBe('locked');
    expect(getCloudBookAccess(makeStatus(true, 'free')).channel).toBe('free');
    expect(getCloudBookAccess(makeStatus(true, 'member')).channel).toBe('pro');

    expect(canUseCompareMode(null)).toBe(false);
    expect(canUseCompareMode(makeStatus(true, 'free'))).toBe(false);
    expect(canUseCompareMode(makeStatus(true, 'member'))).toBe(true);

    expect(getMaxMultiPv(null)).toBe(2);
    expect(getMaxMultiPv(makeStatus(true, 'free'))).toBe(2);
    expect(getMaxMultiPv(makeStatus(true, 'member'))).toBe(3);
  });

  it('enforces AI coach dual-tier trial quotas (BYOK 10/day, cloud 3/day) for guest, free, and Pro', () => {
    const guest = getAiCoachQuota(null, 0, 'byok');
    expect(guest.allowed).toBe(false);
    expect(guest.tier).toBe('guest');
    expect(guest.reason).toContain('登录');

    const byok9 = getAiCoachQuota(makeStatus(true, 'free'), 9, 'byok');
    expect(byok9.allowed).toBe(true);
    expect(byok9.limit).toBe(FREE_DAILY_AI_COACH_BYOK_LIMIT);
    expect(byok9.remaining).toBe(1);

    const byok10 = getAiCoachQuota(makeStatus(true, 'free'), 10, 'byok');
    expect(byok10.allowed).toBe(false);
    expect(byok10.remaining).toBe(0);
    expect(byok10.reason).toContain('Pro');

    const cloud2 = getAiCoachQuota(makeStatus(true, 'free'), 2, 'cloud');
    expect(cloud2.allowed).toBe(true);
    expect(cloud2.limit).toBe(FREE_DAILY_AI_COACH_CLOUD_LIMIT);
    expect(cloud2.remaining).toBe(1);

    const cloud3 = getAiCoachQuota(makeStatus(true, 'free'), 3, 'cloud');
    expect(cloud3.allowed).toBe(false);
    expect(cloud3.remaining).toBe(0);

    const pro = getAiCoachQuota(makeStatus(true, 'member'), 50, 'byok');
    expect(pro.allowed).toBe(true);
    expect(pro.limit).toBeNull();
    expect(pro.tier).toBe('pro');
  });

  it('gates custom battle poster watermark and signature to Pro accounts', () => {
    expect(canCustomizeBattlePoster(null)).toBe(false);
    expect(canCustomizeBattlePoster(makeStatus(true, 'free'))).toBe(false);
    expect(canCustomizeBattlePoster(makeStatus(true, 'member'))).toBe(true);
  });

  it('formats local day key deterministically', () => {
    expect(getLocalDayKey(new Date(2026, 11, 20))).toBe('2026-12-20');
  });
});
