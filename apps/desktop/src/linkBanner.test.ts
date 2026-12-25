import { describe, expect, it } from 'vitest';
import { initialLinkUiState, linkReducer } from './hooks/useLinkController';
import { deriveLinkTelemetryAlert } from './components/link/LinkPanel';

describe('deriveLinkTelemetryAlert & registeredHotkey state', () => {
  const baseDiag = {
    fps: 12,
    latencyP95Ms: 66,
    recognizer: 'template',
    hasTemplates: true,
    piecesReady: true,
    isAnimating: false,
    followStatus: 'unchanged',
  };

  it('returns null when confidence and latency are healthy or absent', () => {
    expect(deriveLinkTelemetryAlert({ confidencePct: 99, diagnostics: baseDiag })).toBeNull();
    expect(
      deriveLinkTelemetryAlert({
        confidencePct: 85,
        diagnostics: { ...baseDiag, latencyP95Ms: 300 },
      }),
    ).toBeNull();
    expect(deriveLinkTelemetryAlert({ confidencePct: null, diagnostics: null })).toBeNull();
  });

  it('alerts on low confidence (< 85%) and prioritizes it over high latency', () => {
    const lowConf = deriveLinkTelemetryAlert({
      confidencePct: 78,
      diagnostics: { ...baseDiag, latencyP95Ms: 360 },
    });
    expect(lowConf?.kind).toBe('low_confidence');
    expect(lowConf?.label).toBe('画面偏模糊 78%');
  });

  it('alerts on high latency (> 300ms) when confidence is healthy', () => {
    const highLat = deriveLinkTelemetryAlert({
      confidencePct: 96,
      diagnostics: { ...baseDiag, latencyP95Ms: 345 },
    });
    expect(highLat?.kind).toBe('high_latency');
    expect(highLat?.label).toBe('延迟偏高 345ms');
  });

  it('applies consecutive-tick hysteresis for high latency in linkReducer', () => {
    const diagEvent = (latencyP95Ms: number) =>
      ({
        type: 'event',
        event: {
          type: 'diagnostics',
          fps: 12,
          latency_p95_ms: latencyP95Ms,
          recognizer: 'template',
          has_templates: true,
          pieces_ready: true,
          is_animating: false,
          follow_status: 'unchanged',
          confidence_pct: 98,
        },
      }) as const;

    let s = linkReducer(initialLinkUiState, {
      type: 'session_started',
      targetLabel: '测试窗口',
    });
    s = linkReducer(s, diagEvent(340));
    expect(deriveLinkTelemetryAlert(s)).toBeNull();
    s = linkReducer(s, diagEvent(340));
    expect(deriveLinkTelemetryAlert(s)).toBeNull();
    s = linkReducer(s, diagEvent(340));
    expect(deriveLinkTelemetryAlert(s)?.kind).toBe('high_latency');

    // Stays active inside hysteresis band (251..300ms)
    s = linkReducer(s, diagEvent(270));
    expect(deriveLinkTelemetryAlert(s)?.kind).toBe('high_latency');

    // Clears once latency drops to <= 250ms
    s = linkReducer(s, diagEvent(250));
    expect(deriveLinkTelemetryAlert(s)).toBeNull();
  });

  it('tracks registeredHotkey in linkReducer and resets on session_stopped', () => {
    let s = linkReducer(initialLinkUiState, {
      type: 'session_started',
      targetLabel: '测试窗口',
    });
    expect(s.registeredHotkey).toBeNull();

    s = linkReducer(s, {
      type: 'set_registered_hotkey',
      hotkey: 'CommandOrControl+Alt+P',
    });
    expect(s.registeredHotkey).toBe('CommandOrControl+Alt+P');

    s = linkReducer(s, { type: 'session_stopped' });
    expect(s.registeredHotkey).toBeNull();
  });

  it('preserves state reference across steady healthy diagnostics ticks with newly deserialized diagnosis objects', () => {
    let s = linkReducer(initialLinkUiState, {
      type: 'session_started',
      targetLabel: '测试窗口',
    });
    const makeDiag = (fps: number, latency: number) => ({
      type: 'event' as const,
      event: {
        type: 'diagnostics' as const,
        fps,
        latency_p95_ms: latency,
        recognizer: 'fused',
        has_templates: true,
        pieces_ready: true,
        is_animating: false,
        follow_status: 'unchanged',
        confidence_pct: 98,
        diagnosis: {
          stage: 'ready' as const,
          stageMessage: '识别正常',
          rawFen: 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1',
          redCount: 16,
          blackCount: 16,
          problemSquares: [],
        },
      },
    });

    const first = linkReducer(s, makeDiag(8, 52));
    // Subsequent 1Hz tick with a brand-new diagnosis object and mild healthy fps/latency jitter
    // must return the exact same state reference so App.tsx skips wasted full-tree re-renders.
    const second = linkReducer(first, makeDiag(7, 64));
    expect(second).toBe(first);
  });
});
