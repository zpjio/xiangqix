import { describe, expect, it } from 'vitest';
import { initialLinkUiState, linkReducer } from './hooks/useLinkController';
import { defaultLinkConfig, normalizeLinkConfig, normalizeLinkMode } from './linkBridge';

describe('linkReducer', () => {
  it('defaults to observe mode and non-active autoplay', () => {
    expect(initialLinkUiState.mode).toBe('observe');
    expect(initialLinkUiState.autoplayActive).toBe(false);
    expect(defaultLinkConfig().mode).toBe('observe');
  });

  it('normalizes deprecated assist mode to observe', () => {
    expect(normalizeLinkMode('assist')).toBe('observe');
    expect(normalizeLinkMode('observe')).toBe('observe');
    expect(normalizeLinkMode('auto_play')).toBe('auto_play');
    expect(normalizeLinkConfig({ ...defaultLinkConfig(), mode: 'assist' }).mode).toBe('observe');
  });

  it('tracks session start, state_changed, position_confirmed, decision, and stop', () => {
    let s = linkReducer(initialLinkUiState, {
      type: 'session_started',
      targetLabel: '测试窗口',
    });
    expect(s.active).toBe(true);
    expect(s.sessionState).toBe('acquiring');
    expect(s.targetLabel).toBe('测试窗口');

    s = linkReducer(s, {
      type: 'event',
      event: {
        type: 'state_changed',
        state: 'tracking',
        phase: 'our_turn',
        mode: 'observe',
        our_side: 'red',
        epoch: 3,
        autoplay_active: false,
        reason: null,
      },
    });
    expect(s.sessionState).toBe('tracking');
    expect(s.ourSide).toBe('red');
    expect(s.epoch).toBe(3);

    s = linkReducer(s, {
      type: 'event',
      event: {
        type: 'position_confirmed',
        fen: 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1',
        uci: 'h2e2',
        wxf: '炮二平五',
        ply: 1,
        orientation: 'red_bottom',
        geometry: { h_img_from_board: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], cell_pitch_x: 50, cell_pitch_y: 50 },
        is_new_game: false,
        by_us: true,
        confidence_pct: 96,
      },
    });
    expect(s.ply).toBe(1);
    expect(s.confidencePct).toBe(96);

    s = linkReducer(s, {
      type: 'event',
      event: {
        type: 'decision',
        epoch: 3,
        uci: 'h2e2',
        source: 'local_book',
        score_cp: 25,
        budget_ms: 1500,
      },
    });
    expect(s.decisionUci).toBe('h2e2');
    expect(s.decisionSource).toBe('local_book');

    s = linkReducer(s, {
      type: 'event',
      event: {
        type: 'position_confirmed',
        fen: 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR b - - 1 1',
        uci: 'h2e2',
        wxf: '炮二平五',
        ply: 2,
        orientation: 'red_bottom',
        geometry: { h_img_from_board: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], cell_pitch_x: 50, cell_pitch_y: 50 },
        is_new_game: false,
        by_us: true,
        confidence_pct: 97,
      },
    });
    expect(s.decisionUci).toBeNull();
    expect(s.decisionSource).toBeNull();

    s = linkReducer(s, { type: 'session_stopped' });
    expect(s.active).toBe(false);
    expect(s.sessionState).toBe('idle');
  });

  it('tracks autoplay active flag and resync prompt cleanly', () => {
    let s = linkReducer(initialLinkUiState, {
      type: 'session_started',
      targetLabel: '测试窗口',
    });
    s = linkReducer(s, {
      type: 'event',
      event: {
        type: 'state_changed',
        state: 'tracking',
        phase: 'acting',
        mode: 'auto_play',
        our_side: 'red',
        epoch: 4,
        autoplay_active: true,
        reason: null,
      },
    });
    expect(s.autoplayActive).toBe(true);
    expect(s.autoplaySessionConfirmed).toBe(true);

    s = linkReducer(s, {
      type: 'event',
      event: {
        type: 'resync_suggested',
        fen: '4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1',
        message: '局面跳跃，请确认',
      },
    });
    expect(s.resyncPrompt?.message).toBe('局面跳跃，请确认');
  });
});
