import { gamesSaveTextFile, isTauriRuntime } from '../engineBridge';
import {
  linkGetConfig,
  linkPermissionsStatus,
  linkRecentDiagnostics,
  modelListCatalog,
} from '../linkBridge';
import type { EngineInstallStatus } from '../types/xiangqi';

export type DiagnosticLevel = 'error' | 'warn';
export type DiagnosticSource =
  | 'window.error'
  | 'unhandledrejection'
  | 'console.error'
  | 'console.warn'
  | 'link';

export interface DiagnosticEntry {
  ts: string;
  level: DiagnosticLevel;
  source: DiagnosticSource;
  message: string;
}

export interface DiagnosticReportOptions {
  appVersion: string;
  engineStatus?: EngineInstallStatus;
  engineLabel?: string;
  updateStatus?: string | null;
  latestVersion?: string | null;
  now?: Date;
}

export const MAX_DIAGNOSTIC_ENTRIES = 120;
const MAX_MESSAGE_CHARS = 500;

const diagnosticBuffer: DiagnosticEntry[] = [];
let captureInstalled = false;

/**
 * Redact sensitive values (tokens, emails, local user home directories, chess FEN strings)
 * before storing or exporting diagnostic lines.
 */
export function sanitizeDiagnosticText(input: string): string {
  if (!input) return '';
  let text = input
    .replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');

  // 1. JWT tokens (three base64url segments starting with eyJ)
  text = text.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g,
    '[REDACTED_JWT]',
  );

  // 2. Bearer tokens
  text = text.replace(
    /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
    '$1[REDACTED]',
  );

  // 3. Common secret / token key-value pairs in URLs, JSON, or headers
  text = text.replace(
    /((?:["'])?(?:api[_-]?key|auth[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|token|password|passwd|secret|authorization|cookie)(?:["'])?\s*[:=]\s*(?:["'])?)([^\s"',;&}]+)/gi,
    '$1[REDACTED]',
  );

  // 3b. Standalone provider API keys (OpenAI/DeepSeek sk-..., Google AIza...)
  text = text.replace(/\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_API_KEY]');
  text = text.replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_API_KEY]');

  // 3c. Embedded share / handoff payloads carrying full games or private metadata
  text = text.replace(/#share=[A-Za-z0-9_-]{12,}/g, '#share=[REDACTED]');
  text = text.replace(/xiangqix:\/\/handoff\/pgn\/[^\s"'<>]+/gi, 'xiangqix://handoff/pgn/[REDACTED]');

  // 4. Email addresses
  text = text.replace(
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    '[REDACTED_EMAIL]',
  );

  // 5. OS user home paths (macOS, Linux, Windows)
  text = text.replace(/\/Users\/[^/\s'"`<>]+/g, '/Users/[USER]');
  text = text.replace(/\/home\/[^/\s'"`<>]+/g, '/home/[USER]');
  text = text.replace(/([A-Za-z]):\\Users\\[^\\\s'"`<>]+/g, '$1:\\Users\\[USER]');

  // 6. Xiangqi FEN strings (10 ranks separated by '/')
  text = text.replace(
    /\b(?:[rnbakcpRNBAKCP1-9]{1,9}\/){9}[rnbakcpRNBAKCP1-9]{1,9}(?:\s+[wb](?:\s+-\s+-\s+\d+\s+\d+)?)?\b/g,
    '[REDACTED_FEN]',
  );

  text = text.replace(/[ \t]{2,}/g, ' ').trim();
  if (text.length > MAX_MESSAGE_CHARS) {
    text = `${text.slice(0, MAX_MESSAGE_CHARS)}…`;
  }
  return text;
}

function formatUnknownValue(value: unknown): string {
  if (value instanceof Error) {
    const base = value.message ? `${value.name}: ${value.message}` : value.name;
    const firstStackLine = value.stack
      ?.split('\n')
      .slice(1, 3)
      .map((line) => line.trim())
      .join(' | ');
    return firstStackLine ? `${base} (${firstStackLine})` : base;
  }
  if (typeof value === 'string') return value;
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null ||
    value === undefined
  ) {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

export function recordDiagnosticEntry(
  level: DiagnosticLevel,
  source: DiagnosticSource,
  rawMessage: string,
  now: Date = new Date(),
): void {
  const sanitized = sanitizeDiagnosticText(rawMessage);
  if (!sanitized) return;
  if (diagnosticBuffer.length >= MAX_DIAGNOSTIC_ENTRIES) {
    diagnosticBuffer.shift();
  }
  diagnosticBuffer.push({
    ts: now.toISOString(),
    level,
    source,
    message: sanitized,
  });
}

export function getDiagnosticEntries(): DiagnosticEntry[] {
  return diagnosticBuffer.slice();
}

export function clearDiagnosticEntries(): void {
  diagnosticBuffer.length = 0;
}

/**
 * Install lightweight global error/warning listeners once at app startup.
 * Keeps only a bounded in-memory ring buffer of sanitized entries.
 */
export function installDiagnosticsCapture(): void {
  if (captureInstalled || typeof window === 'undefined') return;
  captureInstalled = true;

  window.addEventListener('error', (event: ErrorEvent) => {
    try {
      const loc = event.filename
        ? ` @ ${event.filename}:${event.lineno ?? 0}:${event.colno ?? 0}`
        : '';
      const detail = event.error
        ? formatUnknownValue(event.error)
        : event.message || 'Unknown error';
      recordDiagnosticEntry('error', 'window.error', `${detail}${loc}`);
    } catch {
      // Never break runtime error handling
    }
  });

  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    try {
      recordDiagnosticEntry(
        'error',
        'unhandledrejection',
        formatUnknownValue(event.reason),
      );
    } catch {
      // Never break promise rejection handling
    }
  });

  const origError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    try {
      const msg = args.map(formatUnknownValue).join(' ');
      recordDiagnosticEntry('error', 'console.error', msg);
    } catch {
      // ignore
    }
    origError(...args);
  };

  const origWarn = console.warn.bind(console);
  console.warn = (...args: unknown[]) => {
    try {
      const msg = args.map(formatUnknownValue).join(' ');
      recordDiagnosticEntry('warn', 'console.warn', msg);
    } catch {
      // ignore
    }
    origWarn(...args);
  };
}

export function formatDiagnosticFilename(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
  ].join('');
  const hm = `${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `xiangqix-diagnostics-${stamp}-${hm}.txt`;
}

export async function buildDiagnosticReport(
  options: DiagnosticReportOptions,
): Promise<string> {
  const now = options.now ?? new Date();
  const tauri = isTauriRuntime();
  const lines: string[] = [
    '# XiangqiX 脱敏诊断报告',
    `生成时间: ${now.toISOString()}`,
    '',
    '## 1. 应用与系统环境',
    `- 应用版本: ${options.appVersion || 'unknown'}`,
    `- 运行环境: ${tauri ? 'Tauri Desktop' : 'Browser Preview'}`,
  ];

  if (typeof navigator !== 'undefined') {
    lines.push(`- 平台信息: ${sanitizeDiagnosticText(navigator.platform || 'unknown')}`);
    lines.push(`- 语言区域: ${navigator.language || 'unknown'}`);
    lines.push(`- User-Agent: ${sanitizeDiagnosticText(navigator.userAgent || 'unknown')}`);
  }
  if (typeof window !== 'undefined') {
    const screenInfo =
      typeof window.screen !== 'undefined'
        ? `${window.screen.width}x${window.screen.height}`
        : 'unknown';
    lines.push(
      `- 窗口/屏幕: viewport ${window.innerWidth}x${window.innerHeight}, screen ${screenInfo}, dpr ${window.devicePixelRatio ?? 1}`,
    );
  }

  lines.push('');
  lines.push('## 2. 引擎与更新状态');
  lines.push(`- 引擎状态: ${options.engineStatus ?? 'unknown'}`);
  if (options.engineLabel) {
    lines.push(`- 当前引擎: ${sanitizeDiagnosticText(options.engineLabel)}`);
  }
  if (options.updateStatus) {
    lines.push(
      `- 更新检查: ${options.updateStatus}${options.latestVersion ? ` (latest: ${options.latestVersion})` : ''}`,
    );
  }

  if (tauri) {
    const [permRes, cfgRes, modelsRes, linkDiagRes] = await Promise.allSettled([
      linkPermissionsStatus(),
      linkGetConfig(),
      modelListCatalog(false),
      linkRecentDiagnostics(25),
    ]);

    lines.push('');
    lines.push('## 3. 连线权限与视觉模型');
    if (permRes.status === 'fulfilled') {
      const p = permRes.value;
      lines.push(
        `- 权限状态: screenRecording=${p.screenRecording}, accessibility=${p.accessibility}, camera=${p.camera ?? 'n/a'}`,
      );
    } else {
      lines.push('- 权限状态: 获取失败');
    }

    if (cfgRes.status === 'fulfilled') {
      const c = cfgRes.value;
      lines.push(
        `- 连线配置: mode=${c.mode}, style=${c.style}, recognition=${c.recognition}, syncBoard=${c.syncBoard ?? true}, autoMiniOnAutoPlay=${c.autoMiniOnAutoPlay ?? false}`,
      );
      lines.push(
        `- 高级配置: activeModelId=${c.advanced.activeModelId ?? 'default'}, moveGesture=${c.advanced.moveGesture}, debounceFrames=${c.advanced.debounceFrames}, enablePonder=${c.advanced.enablePonder}`,
      );
    } else {
      lines.push('- 连线配置: 获取失败');
    }

    if (modelsRes.status === 'fulfilled') {
      const installed = modelsRes.value.filter((m) => m.installed);
      if (installed.length === 0) {
        lines.push('- 已装视觉模型: (无)');
      } else {
        const summary = installed
          .map((m) => `${m.id}[${m.task}${m.active ? ',active' : ''}]`)
          .join(', ');
        lines.push(`- 已装视觉模型: ${summary}`);
      }
    } else {
      lines.push('- 已装视觉模型: 获取失败');
    }

    lines.push('');
    lines.push('## 4. 最近连线会话摘要与告警（脱敏）');
    if (linkDiagRes.status === 'fulfilled' && linkDiagRes.value) {
      const d = linkDiagRes.value;
      if (!d.sessionId) {
        lines.push('- 最近会话: (暂无连线会话记录)');
      } else {
        lines.push(
          `- 最近会话: ${sanitizeDiagnosticText(d.sessionId)} (历史保留 ${d.sessionCount} 份)`,
        );
        lines.push(
          `- 事件统计: total=${d.totalEvents}, confirmed=${d.positionConfirmedCount}, planned=${d.actionPlannedCount}, executed=${d.actionExecutedCount}, warnings=${d.warningCount}`,
        );
        if (d.lastState) {
          const reasonSuffix = d.lastReason
            ? ` (${sanitizeDiagnosticText(d.lastReason)})`
            : '';
          lines.push(`- 最终状态: ${d.lastState}${reasonSuffix}`);
        }
        if (d.lastConfidencePct !== null || d.lastFps !== null) {
          lines.push(
            `- 视觉末帧: confidence=${d.lastConfidencePct ?? 'n/a'}%, fps=${d.lastFps ?? 'n/a'}, p95=${d.lastLatencyP95Ms ?? 'n/a'}ms, recognizer=${d.lastRecognizer ?? 'n/a'}`,
          );
        }
        if (d.recentIssues.length === 0) {
          lines.push('- 近期连线告警: (无)');
        } else {
          lines.push(`- 近期连线告警 (${d.recentIssues.length} 条去重后):`);
          for (const issue of d.recentIssues) {
            const tsText =
              issue.tsMs > 0 ? new Date(issue.tsMs).toISOString() : 'unknown';
            const repeat = issue.count > 1 ? ` (×${issue.count})` : '';
            lines.push(
              `  [${tsText}] [${issue.kind}] ${sanitizeDiagnosticText(issue.message)}${repeat}`,
            );
          }
        }
      }
    } else {
      lines.push('- 最近会话: 获取失败');
    }
  }

  const entries = getDiagnosticEntries();
  lines.push('');
  lines.push(`## ${tauri ? '5' : '3'}. 近期运行异常（脱敏，最多保留 ${MAX_DIAGNOSTIC_ENTRIES} 条）`);
  if (entries.length === 0) {
    lines.push('(无近期异常记录)');
  } else {
    for (const entry of entries) {
      lines.push(
        `[${entry.ts}] [${entry.level.toUpperCase()}] [${entry.source}] ${entry.message}`,
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

export async function copyDiagnosticReport(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // macOS WKWebView may reject async clipboard writes after user-gesture expiry;
      // fall through to the hidden textarea + execCommand('copy') fallback below.
    }
  }
  if (typeof document === 'undefined') return false;
  const el = document.createElement('textarea');
  try {
    el.value = text;
    el.setAttribute('readonly', 'true');
    el.style.position = 'fixed';
    el.style.top = '-9999px';
    el.style.left = '-9999px';
    el.style.opacity = '0';
    el.style.pointerEvents = 'none';
    document.body.appendChild(el);
    el.focus();
    el.select();
    el.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    if (el.parentNode) {
      el.parentNode.removeChild(el);
    }
  }
}

export async function exportDiagnosticReport(
  text: string,
  now: Date = new Date(),
): Promise<{ method: 'tauri' | 'browser' | 'cancelled'; savedPath?: string }> {
  const filename = formatDiagnosticFilename(now);
  if (isTauriRuntime()) {
    const savedPath = await gamesSaveTextFile(filename, text, '诊断文本', ['txt']);
    if (!savedPath) {
      return { method: 'cancelled' };
    }
    return { method: 'tauri', savedPath };
  }

  if (typeof document !== 'undefined' && typeof URL !== 'undefined') {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } finally {
      URL.revokeObjectURL(url);
    }
    return { method: 'browser' };
  }

  return { method: 'cancelled' };
}
