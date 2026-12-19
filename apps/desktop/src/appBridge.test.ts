import { describe, expect, it } from 'vitest';
import {
  DAILY_UPDATE_CHECK_INTERVAL_MS,
  getValidCachedUpdate,
  isNewerVersion,
  openExternalUrl,
  parseSemver,
  isOfficialOssDirectHost,
  parseUpdateManifest,
  resolveUpdateDownloadUrl,
  rewriteDlUrl,
  rewriteToProxy,
  sanitizeHttpsUrl,
  shouldRunDailyUpdateCheck,
} from './appBridge';
import { DOWNLOAD_URL, WEBSITE_URL } from './productLinks';

describe('appBridge version & update helpers', () => {
  it('parses semver strings and compares versions accurately', () => {
    expect(parseSemver('1.0.0')).toEqual([1, 0, 0]);
    expect(parseSemver('v1.2.3')).toEqual([1, 2, 3]);
    expect(parseSemver('V2.4')).toEqual([2, 4, 0]);
    expect(parseSemver('1.2.3-beta.1+build')).toEqual([1, 2, 3]);
    expect(parseSemver('invalid')).toBeNull();

    expect(isNewerVersion('1.0.1', '1.0.0')).toBe(true);
    expect(isNewerVersion('v1.2.0', '1.1.9')).toBe(true);
    expect(isNewerVersion('1.0.0', '1.0.0')).toBe(false);
    expect(isNewerVersion('1.0.0', '1.0.1')).toBe(false);
  });

  it('sanitizes https URLs and rejects insecure or malformed schemes', () => {
    expect(sanitizeHttpsUrl('  https://xiangqix.com/dl  ')).toBe('https://xiangqix.com/dl');
    expect(sanitizeHttpsUrl('http://xiangqix.com')).toBeNull();
    expect(sanitizeHttpsUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeHttpsUrl('')).toBeNull();
    expect(sanitizeHttpsUrl(null)).toBeNull();
  });

  it('parses valid update manifests including platform-specific URLs', () => {
    const res = parseUpdateManifest(
      '1.0.0',
      {
        version: '1.1.0',
        downloadUrl: 'https://xiangqix.com/download',
        platforms: {
          macos: 'https://xiangqix.com/dl/mac.dmg',
          windows: 'https://xiangqix.com/dl/win.exe',
        },
        sha256: { macos: 'a'.repeat(64), windows: 'bad' },
        notes: '  新增用户手册与版本提示  ',
      },
      'macos',
    );
    expect(res.hasUpdate).toBe(true);
    expect(res.status).toBe('ok');
    expect(res.latest).toBe('1.1.0');
    expect(res.downloadUrl).toBe('https://api.xiangqix.com/v1/download/dl/mac.dmg');
    expect(res.sha256).toBe('a'.repeat(64));
    expect(parseUpdateManifest('1.0.0', { version: '1.1.0', sha256: { macos: 'a'.repeat(64) } }, 'windows').sha256).toBeNull();
    expect(res.notes).toBe('新增用户手册与版本提示');
    expect(res.message).toBe('发现新版本 v1.1.0');
  });

  it('prefers internal proxy download URL over public platforms URL', () => {
    const res = parseUpdateManifest(
      '1.0.0',
      {
        version: '1.1.0',
        internalDownloadBase: 'https://api.xiangqix.com/v1/download/',
        objectKeys: {
          macos: 'dl/1.1.0/XiangqiX-1.1.0-universal.dmg',
          windows: 'dl/1.1.0/XiangqiX-1.1.0-setup.exe',
        },
        platforms: {
          macos: 'https://xiangqix.com/dl/1.1.0/XiangqiX-1.1.0-universal.dmg',
        },
        sha256: { macos: 'a'.repeat(64) },
      },
      'macos',
    );
    expect(res.hasUpdate).toBe(true);
    expect(res.downloadUrl).toBe(
      'https://api.xiangqix.com/v1/download/dl/1.1.0/XiangqiX-1.1.0-universal.dmg',
    );

    // 代理 base 非 https 时不启用，回退 platforms URL
    const fallback = parseUpdateManifest(
      '1.0.0',
      {
        version: '1.1.0',
        internalDownloadBase: 'http://api.xiangqix.com/v1/download',
        objectKeys: { macos: 'dl/1.1.0/mac.dmg' },
        platforms: { macos: 'https://xiangqix.com/dl/mac.dmg' },
      },
      'macos',
    );
    expect(fallback.downloadUrl).toBe('https://api.xiangqix.com/v1/download/dl/mac.dmg');
  });

  it('rewrites official OSS links to the internal proxy and never returns direct OSS downloads', () => {
    expect(isOfficialOssDirectHost('https://www.xiangqix.com/dl/a.dmg')).toBe(true);
    expect(isOfficialOssDirectHost('https://dl.xiangqix.com/xqnn/a.xqnn')).toBe(true);
    expect(isOfficialOssDirectHost('https://bucket.oss-cn-beijing.aliyuncs.com/a.dmg')).toBe(true);
    expect(isOfficialOssDirectHost('https://api.xiangqix.com/v1/download/dl/a.dmg')).toBe(false);
    expect(isOfficialOssDirectHost('https://dashscope.aliyuncs.com/compatible-mode/v1')).toBe(false);

    expect(rewriteToProxy('https://www.xiangqix.com/assets/v7/a.xqpack')).toBe(
      'https://api.xiangqix.com/v1/download/assets/v7/a.xqpack',
    );
    expect(rewriteDlUrl('https://xiangqix.com/dl/1.1.0/mac.dmg')).toBe(
      'https://api.xiangqix.com/v1/download/dl/1.1.0/mac.dmg',
    );
    expect(
      rewriteDlUrl('https://cdn.xiangqix.com/dl/1.1.0/mac.dmg?auth_key=x'),
    ).toBe('https://cdn.xiangqix.com/dl/1.1.0/mac.dmg?auth_key=x');
    expect(rewriteDlUrl('https://github.com/zpjio/x/releases/mac.dmg')).toBeNull();

    // 即使清单里 internalDownloadBase 指向 OSS 公网域名，也必须忽略并改写 platforms。
    const res = parseUpdateManifest(
      '1.0.0',
      {
        version: '1.2.0',
        internalDownloadBase: 'https://www.xiangqix.com',
        objectKeys: { macos: 'dl/1.2.0/mac.dmg' },
        platforms: {
          macos: 'https://www.xiangqix.com/dl/1.2.0/mac.dmg',
          windows: 'https://dl.xiangqix.com/dl/1.2.0/win.exe',
        },
      },
      'macos',
    );
    expect(res.downloadUrl).toBe('https://api.xiangqix.com/v1/download/dl/1.2.0/mac.dmg');
    expect(res.downloadUrl).not.toContain('www.xiangqix.com');
    expect(parseUpdateManifest('1.0.0', {
      version: '1.2.0',
      platforms: { windows: 'https://dl.xiangqix.com/dl/1.2.0/win.exe' },
    }, 'windows').downloadUrl).toBe('https://api.xiangqix.com/v1/download/dl/1.2.0/win.exe');

    expect(
      resolveUpdateDownloadUrl({
        current: '1.0.0',
        latest: '1.2.0',
        hasUpdate: true,
        downloadUrl: 'https://www.xiangqix.com/dl/1.2.0/mac.dmg',
        sha256: null,
        notes: null,
        status: 'ok',
        message: '发现新版本 v1.2.0',
      }),
    ).toBe('https://api.xiangqix.com/v1/download/dl/1.2.0/mac.dmg');
  });

  it('handles up-to-date manifests, invalid payloads, and non-https fallbacks', () => {
    const upToDate = parseUpdateManifest('1.0.0', { version: '1.0.0' }, 'macos');
    expect(upToDate.hasUpdate).toBe(false);
    expect(upToDate.status).toBe('up_to_date');

    const badPayload = parseUpdateManifest('1.0.0', 'not-an-object', 'macos');
    expect(badPayload.hasUpdate).toBe(false);
    expect(badPayload.status).toBe('error');

    const missingVer = parseUpdateManifest('1.0.0', { version: '   ' }, 'macos');
    expect(missingVer.hasUpdate).toBe(false);
    expect(missingVer.status).toBe('error');

    const unsafeUrl = parseUpdateManifest(
      '1.0.0',
      {
        version: '1.0.2',
        downloadUrl: 'javascript:alert(1)',
        platforms: { windows: 'http://xiangqix.com/win.exe' },
      },
      'windows',
    );
    expect(unsafeUrl.hasUpdate).toBe(true);
    expect(unsafeUrl.downloadUrl).toBe(DOWNLOAD_URL);
  });

  it('resolves download URLs with fallback chain', () => {
    expect(
      resolveUpdateDownloadUrl({
        current: '1.0.0',
        latest: '1.0.1',
        hasUpdate: true,
        downloadUrl: 'https://xiangqix.com/release',
        sha256: null,
        notes: null,
        status: 'ok',
        message: '发现新版本 v1.0.1',
      }),
    ).toBe('https://xiangqix.com/release');

    expect(
      resolveUpdateDownloadUrl(
        {
          current: '1.0.0',
          latest: '1.0.1',
          hasUpdate: true,
          downloadUrl: 'http://insecure.example',
          sha256: null,
          notes: null,
          status: 'ok',
          message: '发现新版本 v1.0.1',
        },
        {
          websiteUrl: WEBSITE_URL,
          supportUrl: '',
          downloadUrl: 'https://xiangqix.com/dl',
          updateManifestUrl: '',
        },
      ),
    ).toBe('https://xiangqix.com/dl');

    expect(resolveUpdateDownloadUrl(null)).toBe(DOWNLOAD_URL);
  });

  it('rejects empty, http, and javascript URLs in openExternalUrl', async () => {
    await expect(openExternalUrl('')).rejects.toThrow('地址暂未开放');
    await expect(openExternalUrl('http://xiangqix.com')).rejects.toThrow('不支持的链接协议');
    await expect(openExternalUrl('javascript:alert(1)')).rejects.toThrow('不支持的链接协议');
  });

  it('schedules daily update checks every 24h and handles clock rollbacks', () => {
    const now = 1_700_000_000_000;
    expect(shouldRunDailyUpdateCheck(null, now)).toBe(true);
    expect(shouldRunDailyUpdateCheck(Number.NaN, now)).toBe(true);
    expect(shouldRunDailyUpdateCheck(now - 1000, now)).toBe(false);
    expect(shouldRunDailyUpdateCheck(now - (DAILY_UPDATE_CHECK_INTERVAL_MS - 1), now)).toBe(false);
    expect(shouldRunDailyUpdateCheck(now - DAILY_UPDATE_CHECK_INTERVAL_MS, now)).toBe(true);
    expect(shouldRunDailyUpdateCheck(now - DAILY_UPDATE_CHECK_INTERVAL_MS - 60_000, now)).toBe(true);
    expect(shouldRunDailyUpdateCheck(now + 60_000, now)).toBe(true);
  });

  it('hydrates valid cached updates and ignores stale or non-update caches', () => {
    const cachedNewer = {
      lastCheckedAt: 1_700_000_000_000,
      result: {
        current: '1.0.0',
        latest: '1.1.0',
        hasUpdate: true,
        downloadUrl: 'https://xiangqix.com/dl/mac.dmg',
        sha256: 'a'.repeat(64),
        notes: '性能提升',
        status: 'ok',
        message: '发现新版本 v1.1.0',
      },
    };
    const valid = getValidCachedUpdate(cachedNewer, '1.0.0');
    expect(valid?.hasUpdate).toBe(true);
    expect(valid?.latest).toBe('1.1.0');
    expect(valid?.downloadUrl).toBe('https://api.xiangqix.com/v1/download/dl/mac.dmg');

    expect(getValidCachedUpdate(cachedNewer, '1.1.0')).toBeNull();
    expect(getValidCachedUpdate(cachedNewer, '1.2.0')).toBeNull();
    expect(getValidCachedUpdate(null, '1.0.0')).toBeNull();
    expect(
      getValidCachedUpdate(
        {
          lastCheckedAt: 1_700_000_000_000,
          result: {
            current: '1.0.0',
            latest: '1.0.0',
            hasUpdate: false,
            downloadUrl: null,
            sha256: null,
            notes: null,
            status: 'up_to_date',
            message: '已是最新版本',
          },
        },
        '1.0.0',
      ),
    ).toBeNull();

    const unsafeCached = {
      lastCheckedAt: 1_700_000_000_000,
      result: {
        ...cachedNewer.result,
        downloadUrl: 'http://insecure.example/mac.dmg',
      },
    };
    expect(getValidCachedUpdate(unsafeCached, '1.0.0')?.downloadUrl).toBe(DOWNLOAD_URL);
  });
});
