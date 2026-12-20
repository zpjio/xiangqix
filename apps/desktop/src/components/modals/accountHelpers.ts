export const LEGAL_VERSION = '2026-11';

export function formatTimeMs(ms?: number | null): string {
  if (!ms) return '尚未同步';
  try {
    return new Date(ms).toLocaleString('zh-CN', {
      hour12: false,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '刚刚';
  }
}

export function formatExpiryDate(ms?: number | null): string | null {
  if (!ms) return null;
  try {
    return new Date(ms).toLocaleDateString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    return null;
  }
}

export function platformLabel(platform: string): string {
  switch (platform) {
    case 'desktop-mac':
      return 'macOS 桌面端';
    case 'desktop-win':
      return 'Windows 桌面端';
    case 'desktop-linux':
      return 'Linux 桌面端';
    case 'weapp':
      return '微信小程序';
    case 'h5':
      return '移动网页端';
    case 'ios':
      return 'iOS 端';
    case 'android':
      return 'Android 端';
    default:
      return platform;
  }
}

export function formatEmailAuthError(err: unknown, fallback: string): string {
  const msg = err instanceof Error ? err.message : String(err);
  const codeMatch = msg.match(/^\[([a-z0-9_]+)\]/i);
  const code = codeMatch?.[1]?.toLowerCase() ?? '';
  switch (code) {
    case 'otp_invalid':
    case 'invalid_otp':
      return '验证码不正确，请核对邮件中的数字';
    case 'otp_expired_or_missing':
    case 'otp_expired':
      return '验证码已过期或不存在，请重新获取';
    case 'otp_purpose_mismatch':
      return '验证码用途不匹配，请重新获取验证码';
    case 'rate_limited':
    case 'otp_cooldown':
    case 'too_many_requests':
      return '发送或尝试过于频繁，请稍后再试';
    case 'invalid_email':
      return '请输入有效的邮箱地址';
    case 'email_login_disabled':
      return '当前服务器暂未开放邮箱登录，请使用微信扫码登录';
    case 'email_not_bound':
    case 'user_not_found':
      return '该邮箱尚未关联云端账号，请核对邮箱地址或先在微信小程序绑定该邮箱';
    case 'email_already_bound':
    case 'identity_conflict':
      return '该邮箱已绑定其他账号，请更换邮箱或直接使用该邮箱登录';
    case 'invalid_eviction_token':
      return '设备替换凭证已过期或已使用，请重新验证登录';
    default:
      return msg || fallback;
  }
}
