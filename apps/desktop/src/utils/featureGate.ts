import type { CloudAccountStatus } from '../cloudBridge';

export type DailyQuotaFeature =
  | 'gameReview'
  | 'visionRecognize'
  | 'aiCoach'
  | 'aiCoachByok'
  | 'aiCoachCloud';

export type AiCoachChannel = 'byok' | 'cloud';

export interface DailyFeatureQuotaResult {
  allowed: boolean;
  usedToday: number;
  /** null means unlimited */
  limit: number | null;
  remaining: number | null;
  tier: 'guest' | 'free' | 'pro';
  reason?: string;
}

export interface CloudBookAccess {
  allowed: boolean;
  channel: 'locked' | 'free' | 'pro';
  reason?: string;
}

const DAILY_USAGE_STORAGE_KEY = 'xq_daily_feature_usage_v1';

export const GUEST_DAILY_GAME_REVIEW_LIMIT = 1;
export const FREE_DAILY_GAME_REVIEW_LIMIT = 3;
export const GUEST_DAILY_VISION_LIMIT = 2;
export const FREE_DAILY_VISION_FALLBACK_LIMIT = 5;
export const FREE_DAILY_AI_COACH_CLOUD_LIMIT = 3;
export const FREE_DAILY_AI_COACH_BYOK_LIMIT = 10;
/** Backward-compatible alias for cloud hosted AI coach trial limit. */
export const FREE_DAILY_AI_COACH_TRIAL_LIMIT = FREE_DAILY_AI_COACH_CLOUD_LIMIT;

export function isProAccount(status: CloudAccountStatus | null | undefined): boolean {
  if (!status?.signedIn) return false;
  const planCode = status.entitlements?.planCode;
  return Boolean(planCode && planCode !== 'free');
}

export function getLocalDayKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

interface StoredDailyUsage {
  day: string;
  counts: Partial<Record<DailyQuotaFeature, number>>;
}

function readStoredUsage(now: Date = new Date()): StoredDailyUsage {
  const day = getLocalDayKey(now);
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { day, counts: {} };
    }
    const raw = window.localStorage.getItem(DAILY_USAGE_STORAGE_KEY);
    if (!raw) return { day, counts: {} };
    const parsed = JSON.parse(raw) as Partial<StoredDailyUsage>;
    if (!parsed || parsed.day !== day || !parsed.counts || typeof parsed.counts !== 'object') {
      return { day, counts: {} };
    }
    return { day, counts: parsed.counts };
  } catch {
    return { day, counts: {} };
  }
}

export function getDailyUsageCount(feature: DailyQuotaFeature, now: Date = new Date()): number {
  const stored = readStoredUsage(now);
  const value = stored.counts[feature];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function recordDailyUsage(feature: DailyQuotaFeature, now: Date = new Date()): number {
  const stored = readStoredUsage(now);
  const current =
    typeof stored.counts[feature] === 'number' && Number.isFinite(stored.counts[feature])
      ? Math.max(0, Math.floor(stored.counts[feature]!))
      : 0;
  const next = current + 1;
  const updated: StoredDailyUsage = {
    day: stored.day,
    counts: {
      ...stored.counts,
      [feature]: next,
    },
  };
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(DAILY_USAGE_STORAGE_KEY, JSON.stringify(updated));
    }
  } catch {
    // Ignore storage quota or private mode failures.
  }
  return next;
}

export function getGameReviewQuota(
  status: CloudAccountStatus | null | undefined,
  usedToday: number = getDailyUsageCount('gameReview'),
): DailyFeatureQuotaResult {
  const used = Math.max(0, Math.floor(usedToday));
  if (isProAccount(status)) {
    return {
      allowed: true,
      usedToday: used,
      limit: null,
      remaining: null,
      tier: 'pro',
    };
  }
  if (status?.signedIn) {
    const limit = FREE_DAILY_GAME_REVIEW_LIMIT;
    const remaining = Math.max(0, limit - used);
    return {
      allowed: used < limit,
      usedToday: used,
      limit,
      remaining,
      tier: 'free',
      reason:
        used >= limit
          ? `今日免费整局复盘次数（${limit} 局）已用完，升级 Pro 会员可不限次复盘`
          : undefined,
    };
  }
  const limit = GUEST_DAILY_GAME_REVIEW_LIMIT;
  const remaining = Math.max(0, limit - used);
  return {
    allowed: used < limit,
    usedToday: used,
    limit,
    remaining,
    tier: 'guest',
    reason:
      used >= limit
        ? `游客每日可免费体验 ${limit} 局整局复盘，登录后每日可享 ${FREE_DAILY_GAME_REVIEW_LIMIT} 局（Pro 会员不限次）`
        : undefined,
  };
}

export function getVisionQuota(
  status: CloudAccountStatus | null | undefined,
  usedToday: number = getDailyUsageCount('visionRecognize'),
): DailyFeatureQuotaResult {
  const used = Math.max(0, Math.floor(usedToday));
  if (isProAccount(status)) {
    const configured = status?.entitlements?.features?.visionDaily;
    if (typeof configured === 'number' && configured > 0) {
      const remaining = Math.max(0, configured - used);
      return {
        allowed: used < configured,
        usedToday: used,
        limit: configured,
        remaining,
        tier: 'pro',
        reason:
          used >= configured
            ? `今日 AI 识谱配额（${configured} 次）已达上限，明天自动重置`
            : undefined,
      };
    }
    return {
      allowed: true,
      usedToday: used,
      limit: null,
      remaining: null,
      tier: 'pro',
    };
  }
  if (status?.signedIn) {
    const configured = status.entitlements?.features?.visionDaily;
    const limit =
      typeof configured === 'number' && configured > 0
        ? configured
        : FREE_DAILY_VISION_FALLBACK_LIMIT;
    const remaining = Math.max(0, limit - used);
    return {
      allowed: used < limit,
      usedToday: used,
      limit,
      remaining,
      tier: 'free',
      reason:
        used >= limit
          ? `今日免费 AI 识谱次数（${limit} 次）已用完，升级 Pro 会员享每日高配额`
          : undefined,
    };
  }
  const limit = GUEST_DAILY_VISION_LIMIT;
  const remaining = Math.max(0, limit - used);
  return {
    allowed: used < limit,
    usedToday: used,
    limit,
    remaining,
    tier: 'guest',
    reason:
      used >= limit
        ? `游客每日可体验 ${limit} 次棋盘识谱，登录后可享更多额度`
        : undefined,
  };
}

export function getCloudBookAccess(
  status: CloudAccountStatus | null | undefined,
): CloudBookAccess {
  if (!status?.signedIn) {
    return {
      allowed: false,
      channel: 'locked',
      reason: '登录账号后即可启用云开局库查询（本地内置库、私人树与外挂库免登录可用）',
    };
  }
  if (
    isProAccount(status) ||
    status.entitlements?.features?.cloudBookChannel?.toLowerCase() === 'pro'
  ) {
    return {
      allowed: true,
      channel: 'pro',
    };
  }
  return {
    allowed: true,
    channel: 'free',
  };
}

export function canUseCompareMode(status: CloudAccountStatus | null | undefined): boolean {
  return isProAccount(status);
}

export function getMaxMultiPv(status: CloudAccountStatus | null | undefined): 2 | 3 {
  return isProAccount(status) ? 3 : 2;
}

export function getAiCoachQuota(
  status: CloudAccountStatus | null | undefined,
  usedToday?: number,
  channel: AiCoachChannel = 'byok',
): DailyFeatureQuotaResult {
  const featureKey: DailyQuotaFeature = channel === 'cloud' ? 'aiCoachCloud' : 'aiCoachByok';
  const rawUsed = usedToday ?? getDailyUsageCount(featureKey);
  const used = Math.max(0, Math.floor(rawUsed));
  if (isProAccount(status) || status?.entitlements?.features?.aiCoach === true) {
    return {
      allowed: true,
      usedToday: used,
      limit: null,
      remaining: null,
      tier: 'pro',
    };
  }
  if (status?.signedIn) {
    const limit =
      channel === 'cloud'
        ? FREE_DAILY_AI_COACH_CLOUD_LIMIT
        : FREE_DAILY_AI_COACH_BYOK_LIMIT;
    const remaining = Math.max(0, limit - used);
    const channelLabel = channel === 'cloud' ? '官方云端 AI 教练' : '自配 Key / 本地模型 AI 教练';
    return {
      allowed: used < limit,
      usedToday: used,
      limit,
      remaining,
      tier: 'free',
      reason:
        used >= limit
          ? `今日${channelLabel}免费体验次数（${limit} 次）已用完，升级 Pro 会员解锁不限次讲棋与整盘复盘`
          : undefined,
    };
  }
  return {
    allowed: false,
    usedToday: used,
    limit: 0,
    remaining: 0,
    tier: 'guest',
    reason: `登录账号即可每日免费体验 ${FREE_DAILY_AI_COACH_BYOK_LIMIT} 次自配 Key / 本地模型讲棋（官方云端 ${FREE_DAILY_AI_COACH_CLOUD_LIMIT} 次，Pro 会员不限次）`,
  };
}

export function canCustomizeBattlePoster(
  status: CloudAccountStatus | null | undefined,
): boolean {
  return isProAccount(status);
}
