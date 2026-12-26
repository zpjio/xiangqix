import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildDiagnosticReport,
  clearDiagnosticEntries,
  formatDiagnosticFilename,
  getDiagnosticEntries,
  MAX_DIAGNOSTIC_ENTRIES,
  recordDiagnosticEntry,
  sanitizeDiagnosticText,
} from './diagnostics';

describe('diagnostics', () => {
  beforeEach(() => {
    clearDiagnosticEntries();
  });

  it('redacts sensitive credentials, emails, local paths, and FEN strings', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const raw = [
      `Authorization: Bearer super_secret_token_12345`,
      `jwt=${jwt}`,
      `api_key=sk-live-abcdef123456`,
      `user=alice.zhang@example.com`,
      `mac=/Users/alice/Documents/xiangqi.pgn`,
      `win=C:\\Users\\Alice\\AppData\\Local\\XiangqiX\\db.sqlite`,
      `fen=rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1`,
    ].join(' ');

    const cleaned = sanitizeDiagnosticText(raw);

    expect(cleaned).not.toContain('super_secret_token_12345');
    expect(cleaned).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');
    expect(cleaned).not.toContain('sk-live-abcdef123456');
    expect(cleaned).not.toContain('alice.zhang@example.com');
    expect(cleaned).not.toContain('/Users/alice');
    expect(cleaned).not.toContain('C:\\Users\\Alice');
    expect(cleaned).not.toContain('rnbakabnr/9/');

    expect(cleaned).toContain('[REDACTED]');
    expect(cleaned).toContain('[REDACTED_JWT]');
    expect(cleaned).toContain('[REDACTED_EMAIL]');
    expect(cleaned).toContain('/Users/[USER]');
    expect(cleaned).toContain('C:\\Users\\[USER]');
    expect(cleaned).toContain('[REDACTED_FEN]');
  });

  it('caps the in-memory ring buffer at MAX_DIAGNOSTIC_ENTRIES', () => {
    const total = MAX_DIAGNOSTIC_ENTRIES + 25;
    for (let i = 0; i < total; i += 1) {
      recordDiagnosticEntry(
        'error',
        'console.error',
        `error #${i}`,
        new Date(1_700_000_000_000 + i * 1000),
      );
    }

    const entries = getDiagnosticEntries();
    expect(entries).toHaveLength(MAX_DIAGNOSTIC_ENTRIES);
    expect(entries[0].message).toBe('error #25');
    expect(entries[entries.length - 1].message).toBe(`error #${total - 1}`);
  });

  it('builds a clean report when empty and includes sanitized entries when present', async () => {
    const fixedDate = new Date('2026-12-22T08:30:00.000Z');
    const emptyReport = await buildDiagnosticReport({
      appVersion: '1.9.0',
      engineStatus: 'ready',
      engineLabel: 'Pikafish',
      updateStatus: 'up_to_date',
      now: fixedDate,
    });

    expect(emptyReport).toContain('# XiangqiX 脱敏诊断报告');
    expect(emptyReport).toContain('- 应用版本: 1.9.0');
    expect(emptyReport).toContain('- 引擎状态: ready');
    expect(emptyReport).toContain('(无近期异常记录)');

    recordDiagnosticEntry(
      'warn',
      'console.warn',
      'failed to load /Users/bob/secret.png for bob@example.com',
      fixedDate,
    );
    const reportWithLogs = await buildDiagnosticReport({
      appVersion: '1.9.0',
      now: fixedDate,
    });
    expect(reportWithLogs).toContain('[WARN] [console.warn]');
    expect(reportWithLogs).toContain('/Users/[USER]/secret.png');
    expect(reportWithLogs).toContain('[REDACTED_EMAIL]');
    expect(reportWithLogs).not.toContain('bob@example.com');
  });

  it('records and sanitizes link warning entries in the diagnostic report', async () => {
    const fixedDate = new Date('2026-12-23T04:10:09.000Z');
    recordDiagnosticEntry(
      'warn',
      'link',
      '目标窗口未置顶且未能自动切到前台 [诊断: covered_by=XiangqiX(self,layer=0,alpha=1.00)]',
      fixedDate,
    );
    const report = await buildDiagnosticReport({
      appVersion: '1.9.5',
      now: fixedDate,
    });
    expect(report).toContain('[WARN] [link]');
    expect(report).toContain('covered_by=XiangqiX(self,layer=0,alpha=1.00)');
    expect(report).not.toContain('(无近期异常记录)');
  });

  it('formats diagnostic export filename deterministically', () => {
    const d = new Date(2026, 11, 22, 9, 5, 0);
    expect(formatDiagnosticFilename(d)).toBe('xiangqix-diagnostics-20261222-0905.txt');
  });

  it('redacts standalone API keys, auth_key, cookies, share hashes, and handoff payloads', () => {
    const raw =
      'key=sk-proj-abcdef1234567890XYZ google=AIzaSyA1234567890abcdefghijk auth_key=mysecret123 cookie=sid=abc123 https://xiangqix.com/#share=eyJ2IjoxLCJmIjoiaW5pdCJ9 xiangqix://handoff/pgn/abc123def456';
    const clean = sanitizeDiagnosticText(raw);
    expect(clean).not.toContain('sk-proj-abcdef1234567890XYZ');
    expect(clean).not.toContain('AIzaSyA1234567890abcdefghijk');
    expect(clean).not.toContain('mysecret123');
    expect(clean).not.toContain('sid=abc123');
    expect(clean).not.toContain('eyJ2IjoxLCJmIjoiaW5pdCJ9');
    expect(clean).not.toContain('abc123def456');
    expect(clean).toContain('[REDACTED_API_KEY]');
    expect(clean).toContain('#share=[REDACTED]');
    expect(clean).toContain('xiangqix://handoff/pgn/[REDACTED]');
  });
});
