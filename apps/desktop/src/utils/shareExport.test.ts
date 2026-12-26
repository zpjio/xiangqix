import { describe, expect, it } from 'vitest';
import {
  buildPositionShareCopy,
  buildReferralInviteCopy,
  buildReferralInviteUrl,
  buildReviewShareCopy,
  buildShareToken,
  buildShareUrl,
  parseShareUrlFromText,
} from './shareExport';
import { DEFAULT_STUDY_METADATA, INITIAL_FEN } from '../constants/xiangqiConstants';

describe('shareExport growth & organic sharing helpers', () => {
  it('injects ?ref= before #share= when referralCode is provided and still round-trips', () => {
    const url = buildShareUrl({
      baseFen: INITIAL_FEN,
      moves: [],
      currentPly: 0,
      flipped: false,
      metadata: { ...DEFAULT_STUDY_METADATA, opening: '中炮过河车' },
      referralCode: 'REF-AB12CD',
    });
    expect(url).toContain('?ref=REF-AB12CD#share=');
    const decoded = parseShareUrlFromText(url);
    expect(decoded).not.toBeNull();
    expect(decoded?.metadata.opening).toBe('中炮过河车');
  });

  it('omits ?ref= when referralCode is empty or null', () => {
    const url = buildShareUrl({
      baseFen: INITIAL_FEN,
      moves: [],
      currentPly: 0,
      flipped: false,
      metadata: DEFAULT_STUDY_METADATA,
      referralCode: null,
    });
    expect(url).not.toContain('ref=');
    expect(url).toContain('#share=');
  });

  it('builds a #share= token compatible with cloud share snapshots', () => {
    const token = buildShareToken({
      baseFen: INITIAL_FEN,
      moves: [],
      currentPly: 0,
      flipped: false,
      metadata: DEFAULT_STUDY_METADATA,
    });
    expect(token.startsWith('#share=')).toBe(true);
    expect(parseShareUrlFromText(token)).not.toBeNull();
  });

  it('formats position share copy cleanly and preserves parseable share URL', () => {
    const shareUrl = buildShareUrl({
      baseFen: INITIAL_FEN,
      moves: [],
      currentPly: 0,
      flipped: false,
      metadata: { ...DEFAULT_STUDY_METADATA, opening: '屏风马平炮兑车' },
      referralCode: 'REF-XYZ9',
    });
    const copy = buildPositionShareCopy({
      shareUrl,
      currentPly: 18,
      totalPlies: 42,
      metadata: { ...DEFAULT_STUDY_METADATA, opening: '屏风马平炮兑车' },
      isWeappDirect: true,
    });
    expect(copy).toContain('屏风马平炮兑车 · 第 18 手');
    expect(copy).toContain('点开直达「象棋X练棋助手」续拆');
    expect(copy).toContain(shareUrl);
    expect(parseShareUrlFromText(copy)).not.toBeNull();
  });

  it('formats review highlight copy with accuracy and brilliant move count', () => {
    const copy = buildReviewShareCopy({
      shareUrl: 'https://wxaurl.cn/demo123',
      totalPlies: 64,
      accuracyRed: 92,
      accuracyBlack: 81,
      brilliantCount: 2,
      metadata: DEFAULT_STUDY_METADATA,
      openingName: '中炮进七兵对屏风马',
      isWeappDirect: true,
    });
    expect(copy).toContain('妙手频出，一局尽显棋艺风骨。');
    expect(copy).toContain('中炮进七兵对屏风马（共 64 手）｜红方精准度 92% · 黑方精准度 81% · 2 步妙手');
    expect(copy).toContain('https://wxaurl.cn/demo123');
  });

  it('builds referral invite URL and ready-to-paste invite message', () => {
    expect(buildReferralInviteUrl('REF-7788')).toContain('?ref=REF-7788');
    const invite = buildReferralInviteCopy('REF-7788');
    expect(invite).toContain('7 天 Pro');
    expect(invite).toContain('?ref=REF-7788');
    expect(invite).toContain('REF-7788');
  });

  it('rejects oversized share tokens and sanitizes malformed metadata / prototype keys', () => {
    const huge = `#share=${'A'.repeat(70_000)}`;
    expect(parseShareUrlFromText(huge)).toBeNull();

    const payload = {
      v: 1,
      r: { bad: true },
      b: '黑方测试',
      m: ['h2e2'],
      mt: {
        rootId: 'root',
        activeNodeId: 'root',
        nodes: {
          root: { id: 'root', parentId: null, childrenIds: [] },
          __proto__: { id: '__proto__', parentId: 'root', childrenIds: [] },
        },
      },
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const parsed = parseShareUrlFromText(`https://xiangqix.com/#share=${encoded}`);
    expect(parsed).not.toBeNull();
    expect(parsed!.metadata.redPlayer).toBeUndefined();
    expect(parsed!.metadata.blackPlayer).toBe('黑方测试');
    expect(Object.prototype.hasOwnProperty.call(parsed!.moveTree?.nodes ?? {}, '__proto__')).toBe(false);
  });
});
