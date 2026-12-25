import { describe, expect, it } from 'vitest';
import {
  canUseAiCoach,
  canUseCameraLink,
  type CloudAccountStatus,
} from '../cloudBridge';
import {
  canUseCompareMode,
  FREE_DAILY_AI_COACH_CLOUD_LIMIT,
  FREE_DAILY_VISION_FALLBACK_LIMIT,
  getAiCoachQuota,
  getCloudBookAccess,
  getGameReviewQuota,
  getLocalDayKey,
  getMaxMultiPv,
  getVisionQuota,
  GUEST_DAILY_VISION_LIMIT,
  isProAccount,
  PRO_DAILY_AI_COACH_CLOUD_FALLBACK_LIMIT,
} from './featureGate';

function makeStatus(
  signedIn: boolean,
  planCode: string = 'free',
  overrides?: Partial<{
    visionDaily: number;
    cloudBookChannel: string;
    aiCoach: boolean;
    aiCoachDaily: number;
    linkAutoPlay: boolean;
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
            maxSyncedGames: planCode === 'free' ? 200 : 5000,
            maxDevices: planCode === 'free' ? 3 : 5,
            syncReview: planCode !== 'free',
            cloudBookChannel: overrides?.cloudBookChannel ?? (planCode === 'free' ? 'base' : 'pro'),
            visionDaily: overrides?.visionDaily ?? (planCode === 'free' ? 5 : 100),
            snapshotDays: planCode === 'free' ? 0 : 30,
            aiCoach: overrides?.aiCoach ?? true,
            aiCoachDaily:
              overrides?.aiCoachDaily ??
              (planCode === 'free' ? 3 : planCode === 'member_yearly' ? 30 : 15),
            linkAutoPlay: overrides?.linkAutoPlay ?? planCode === 'member_yearly',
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
  it('identifies Pro accounts accurately and never treats free+aiCoach as Pro', () => {
    expect(isProAccount(null)).toBe(false);
    expect(isProAccount(makeStatus(false, 'member'))).toBe(false);
    const freeWithCoach = makeStatus(true, 'free', { aiCoach: true, aiCoachDaily: 3 });
    expect(isProAccount(freeWithCoach)).toBe(false);
    expect(canUseAiCoach(freeWithCoach)).toBe(true);
    expect(canUseCameraLink(freeWithCoach)).toBe(false);

    const member = makeStatus(true, 'member');
    expect(isProAccount(member)).toBe(true);
    expect(canUseCameraLink(member)).toBe(true);

    const yearly = makeStatus(true, 'member_yearly');
    expect(isProAccount(yearly)).toBe(true);
    expect(canUseCameraLink(yearly)).toBe(true);
  });

  it('keeps desktop local game review unlimited for guest, free, and Pro', () => {
    const guest = getGameReviewQuota(null, 50);
    expect(guest.allowed).toBe(true);
    expect(guest.limit).toBeNull();
    expect(guest.tier).toBe('guest');

    const free = getGameReviewQuota(makeStatus(true, 'free'), 50);
    expect(free.allowed).toBe(true);
    expect(free.limit).toBeNull();
    expect(free.tier).toBe('free');

    const pro = getGameReviewQuota(makeStatus(true, 'member'), 99);
    expect(pro.allowed).toBe(true);
    expect(pro.limit).toBeNull();
    expect(pro.tier).toBe('pro');
  });

  it('enforces vision recognition daily quotas from entitlements (cloud API)', () => {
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

  it('opens MultiPV 3 to everyone while keeping cloud opening book & dual-engine gated', () => {
    expect(getCloudBookAccess(null).allowed).toBe(false);
    expect(getCloudBookAccess(null).channel).toBe('locked');
    expect(getCloudBookAccess(makeStatus(true, 'free')).channel).toBe('free');
    expect(getCloudBookAccess(makeStatus(true, 'member')).channel).toBe('pro');

    expect(canUseCompareMode(null)).toBe(false);
    expect(canUseCompareMode(makeStatus(true, 'free'))).toBe(false);
    expect(canUseCompareMode(makeStatus(true, 'member'))).toBe(true);

    expect(getMaxMultiPv(null)).toBe(3);
    expect(getMaxMultiPv(makeStatus(true, 'free'))).toBe(3);
    expect(getMaxMultiPv(makeStatus(true, 'member'))).toBe(3);
  });

  it('allows unlimited BYOK AI coach for signed-in users and enforces cloud daily quota', () => {
    const guest = getAiCoachQuota(null, 0, 'byok');
    expect(guest.allowed).toBe(false);
    expect(guest.tier).toBe('guest');
    expect(guest.reason).toContain('登录');

    const freeStatus = makeStatus(true, 'free', { aiCoach: true, aiCoachDaily: 3 });

    // BYOK is unlimited for free signed-in accounts
    const freeByok = getAiCoachQuota(freeStatus, 999, 'byok');
    expect(freeByok.allowed).toBe(true);
    expect(freeByok.limit).toBeNull();
    expect(freeByok.tier).toBe('free');

    // Cloud coach strictly respects aiCoachDaily even when aiCoach === true
    const cloud2 = getAiCoachQuota(freeStatus, 2, 'cloud');
    expect(cloud2.allowed).toBe(true);
    expect(cloud2.limit).toBe(FREE_DAILY_AI_COACH_CLOUD_LIMIT);
    expect(cloud2.remaining).toBe(1);
    expect(cloud2.tier).toBe('free');

    const cloud3 = getAiCoachQuota(freeStatus, 3, 'cloud');
    expect(cloud3.allowed).toBe(false);
    expect(cloud3.remaining).toBe(0);
    expect(cloud3.tier).toBe('free');
    expect(cloud3.reason).toContain('Pro');

    // Pro member cloud quota uses configured value (15/30) with fallback 15
    const proMember = makeStatus(true, 'member', { aiCoach: true, aiCoachDaily: 15 });
    expect(getAiCoachQuota(proMember, 14, 'cloud').allowed).toBe(true);
    expect(getAiCoachQuota(proMember, 15, 'cloud').allowed).toBe(false);
    expect(getAiCoachQuota(proMember, 15, 'cloud').limit).toBe(15);

    const proFallback = makeStatus(true, 'member', { aiCoach: true, aiCoachDaily: 0 });
    expect(getAiCoachQuota(proFallback, 10, 'cloud').limit).toBe(PRO_DAILY_AI_COACH_CLOUD_FALLBACK_LIMIT);

    const yearly = makeStatus(true, 'member_yearly', { aiCoach: true, aiCoachDaily: 30 });
    expect(getAiCoachQuota(yearly, 29, 'cloud').allowed).toBe(true);
    expect(getAiCoachQuota(yearly, 30, 'cloud').allowed).toBe(false);
  });

  it('formats local day key deterministically', () => {
    expect(getLocalDayKey(new Date(2026, 11, 20))).toBe('2026-12-20');
  });
});
