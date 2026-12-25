import { describe, expect, it } from 'vitest';
import { initialLinkUiState, linkReducer } from './hooks/useLinkController';
import {
  deriveFullPowerUpgradeSuggestion,
  deriveLinkTelemetryAlert,
} from './components/link/LinkPanel';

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

describe('deriveFullPowerUpgradeSuggestion & linkReducer game_over tracking', () => {
  const sampleGeom = {
    h_img_from_board: [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
    cell_pitch_x: 50,
    cell_pitch_y: 50,
  };

  function simulateAutoPlayGameOver(opts: {
    mode?: 'auto_play' | 'observe';
    ourSide?: 'red' | 'black';
    ourMoves: number;
    totalPly: number;
    result: string;
    reason: string;
  }) {
    let s = linkReducer(initialLinkUiState, {
      type: 'session_started',
      targetLabel: '测试对局',
    });
    s = linkReducer(s, {
      type: 'event',
      event: {
        type: 'state_changed',
        state: 'tracking',
        phase: 'our_turn',
        mode: opts.mode ?? 'auto_play',
        our_side: opts.ourSide ?? 'red',
        epoch: 1,
        autoplay_active: (opts.mode ?? 'auto_play') === 'auto_play',
        reason: null,
      },
    });
    for (let i = 1; i <= opts.totalPly; i += 1) {
      const byUs = i <= opts.ourMoves * 2 && i % 2 === 1;
      s = linkReducer(s, {
        type: 'event',
        event: {
          type: 'position_confirmed',
          fen: 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1',
          uci: 'h2e2',
          wxf: '炮二平五',
          ply: i,
          orientation: (opts.ourSide ?? 'red') === 'red' ? 'red_bottom' : 'black_bottom',
          geometry: sampleGeom,
          is_new_game: i === 1,
          by_us: byUs,
          confidence_pct: 98,
        },
      });
    }
    return linkReducer(s, {
      type: 'event',
      event: {
        type: 'game_over',
        result: opts.result,
        reason: opts.reason,
      },
    });
  }

  it('suggests upgrading to Full Power after a completed AutoPlay loss or draw on fast/balanced', () => {
    const lossState = simulateAutoPlayGameOver({
      ourSide: 'red',
      ourMoves: 15,
      totalPly: 30,
      result: '0-1',
      reason: '无合法着法（绝杀或困毙）',
    });
    const lossSug = deriveFullPowerUpgradeSuggestion(lossState, 'balanced');
    expect(lossSug?.outcome).toBe('loss');
    expect(lossSug?.currentStyleLabel).toBe('均衡');
    expect(lossSug?.text).toContain('全力');

    const drawState = simulateAutoPlayGameOver({
      ourSide: 'black',
      ourMoves: 12,
      totalPly: 24,
      result: '1/2-1/2',
      reason: '自然限着 60 回合判和',
    });
    const drawSug = deriveFullPowerUpgradeSuggestion(drawState, 'fast');
    expect(drawSug?.outcome).toBe('draw');
    expect(drawSug?.currentStyleLabel).toBe('快棋');
    expect(drawSug?.text).toContain('全力');
  });

  it('does NOT suggest on win, already calm, timeout loss, observe mode, or short drop-in game', () => {
    const winState = simulateAutoPlayGameOver({
      ourSide: 'red',
      ourMoves: 15,
      totalPly: 30,
      result: '1-0',
      reason: '无合法着法（绝杀或困毙）',
    });
    expect(deriveFullPowerUpgradeSuggestion(winState, 'balanced')).toBeNull();

    const lossState = simulateAutoPlayGameOver({
      ourSide: 'red',
      ourMoves: 15,
      totalPly: 30,
      result: '0-1',
      reason: '无合法着法（绝杀或困毙）',
    });
    expect(deriveFullPowerUpgradeSuggestion(lossState, 'calm')).toBeNull();

    const timeoutLoss = simulateAutoPlayGameOver({
      ourSide: 'red',
      ourMoves: 15,
      totalPly: 30,
      result: '0-1',
      reason: '红方超时判负',
    });
    expect(deriveFullPowerUpgradeSuggestion(timeoutLoss, 'balanced')).toBeNull();

    const observeLoss = simulateAutoPlayGameOver({
      mode: 'observe',
      ourSide: 'red',
      ourMoves: 15,
      totalPly: 30,
      result: '0-1',
      reason: '无合法着法（绝杀或困毙）',
    });
    expect(deriveFullPowerUpgradeSuggestion(observeLoss, 'balanced')).toBeNull();

    const shortDropIn = simulateAutoPlayGameOver({
      ourSide: 'red',
      ourMoves: 2,
      totalPly: 14,
      result: '0-1',
      reason: '无合法着法（绝杀或困毙）',
    });
    expect(deriveFullPowerUpgradeSuggestion(shortDropIn, 'balanced')).toBeNull();
  });

  it('clears the suggestion on dismiss or when a new game starts', () => {
    const lossState = simulateAutoPlayGameOver({
      ourSide: 'red',
      ourMoves: 10,
      totalPly: 20,
      result: '0-1',
      reason: '无合法着法（绝杀或困毙）',
    });
    expect(deriveFullPowerUpgradeSuggestion(lossState, 'balanced')).not.toBeNull();

    const dismissed = linkReducer(lossState, { type: 'dismiss_game_over_suggestion' });
    expect(deriveFullPowerUpgradeSuggestion(dismissed, 'balanced')).toBeNull();

    const nextGame = linkReducer(lossState, {
      type: 'event',
      event: {
        type: 'state_changed',
        state: 'tracking',
        phase: 'our_turn',
        mode: 'auto_play',
        our_side: 'red',
        epoch: 2,
        autoplay_active: true,
        reason: null,
      },
    });
    expect(nextGame.lastGameOver).toBeNull();
    expect(deriveFullPowerUpgradeSuggestion(nextGame, 'balanced')).toBeNull();
  });
});
