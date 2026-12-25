import { describe, expect, it } from 'vitest';
import {
  applyLinkMoveToStudyTree,
  computeLinkPendingQuality,
  getDefaultMiniShowBoard,
  initialLinkUiState,
  isLinkRecognitionReady,
  linkReducer,
  mapLinkGameOverToTerminalOutcome,
  resolveEffectiveAutoMiniOnAutoPlay,
  resolveEffectiveStudyAnalysis,
  shouldAutoCloseLinkModal,
  shouldReturnAfterAccountLogin,
} from './hooks/useLinkController';
import {
  defaultLinkConfig,
  formatHotkeyLabel,
  normalizeLinkConfig,
  normalizeLinkMode,
} from './linkBridge';
import { deriveLinkBannerPresentation, derivePauseGuidance } from './components/link/LinkPanel';
import { computeBoardCropRect } from './components/link/RecognizeImageModal';
import {
  appendOrSelectMoveInTree,
  buildMoveTreeFromLinearMoves,
  getMainlineMoves,
  getMainlineNodes,
  selectNodeInTree,
} from './utils/moveTree';
import {
  INITIAL_FEN,
  buildBoardGrid,
  computeDrawRuleStatus,
  formatChineseMoveNotation,
  getPieceAt,
  isCampInCheck,
  parseFenToPieces,
  resolveAutoPlayRuleOutcome,
} from './utils/xiangqiRules';
import { boardFenWithHistory, parseUciMove } from './fenAdapter';
import type { MoveRecord, MultiPVLine } from './types/xiangqi';

describe('linkReducer', () => {
  it('defaults to observe mode and non-active autoplay', () => {
    expect(initialLinkUiState.mode).toBe('observe');
    expect(initialLinkUiState.autoplayActive).toBe(false);
    const def = defaultLinkConfig();
    expect(def.mode).toBe('observe');
    expect(def.syncBoard).toBe(true);
    expect(def.syncStudyAnalysis).toBeNull();
    expect(def.autoMiniOnAutoPlay).toBe(false);
    expect(def.advanced.autoContinueNewGame).toBe(false);
  });

  it('normalizes deprecated assist mode and missing sync fields', () => {
    expect(normalizeLinkMode('assist')).toBe('observe');
    expect(normalizeLinkMode('observe')).toBe('observe');
    expect(normalizeLinkMode('auto_play')).toBe('auto_play');
    expect(normalizeLinkConfig({ ...defaultLinkConfig(), mode: 'assist' }).mode).toBe('observe');

    const legacy = {
      ...defaultLinkConfig(),
      advanced: { ...defaultLinkConfig().advanced },
    } as Record<string, unknown>;
    delete legacy.syncBoard;
    delete legacy.syncStudyAnalysis;
    delete legacy.autoMiniOnAutoPlay;
    delete (legacy.advanced as Record<string, unknown>).autoContinueNewGame;
    const normalized = normalizeLinkConfig(legacy as unknown as ReturnType<typeof defaultLinkConfig>);
    expect(normalized.syncBoard).toBe(true);
    expect(normalized.syncStudyAnalysis).toBeNull();
    expect(normalized.autoMiniOnAutoPlay).toBe(false);
    expect(normalized.advanced.autoContinueNewGame).toBe(false);
  });

  it('resolves effective study analysis cleanly across syncBoard and modes', () => {
    expect(resolveEffectiveStudyAnalysis({ syncBoard: true, syncStudyAnalysis: null }, 'observe')).toBe(true);
    expect(resolveEffectiveStudyAnalysis({ syncBoard: true, syncStudyAnalysis: null }, 'auto_play')).toBe(false);
    expect(resolveEffectiveStudyAnalysis({ syncBoard: true, syncStudyAnalysis: true }, 'auto_play')).toBe(true);
    expect(resolveEffectiveStudyAnalysis({ syncBoard: true, syncStudyAnalysis: false }, 'observe')).toBe(false);
    expect(resolveEffectiveStudyAnalysis({ syncBoard: false, syncStudyAnalysis: true }, 'observe')).toBe(false);
    expect(resolveEffectiveStudyAnalysis({ syncBoard: false, syncStudyAnalysis: null }, 'observe')).toBe(false);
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

  it('persists orientationMode and ourSideChoice across reducer actions', () => {
    let s = linkReducer(initialLinkUiState, {
      type: 'set_orientation_pref',
      orientationMode: 'black_bottom',
      ourSideChoice: 'black',
    });
    expect(s.orientationMode).toBe('black_bottom');
    expect(s.ourSideChoice).toBe('black');

    s = linkReducer(s, {
      type: 'session_started',
      targetLabel: '测试窗口',
    });
    expect(s.orientationMode).toBe('black_bottom');
    expect(s.ourSideChoice).toBe('black');

    s = linkReducer(s, { type: 'session_stopped' });
    expect(s.orientationMode).toBe('auto');
    expect(s.ourSideChoice).toBe('auto');
  });
});

describe('link modal close and post-login return helpers', () => {
  it('detects recognition ready when tracking or piecesReady', () => {
    expect(isLinkRecognitionReady(initialLinkUiState)).toBe(false);
    expect(
      isLinkRecognitionReady({
        sessionState: 'tracking',
        diagnostics: null,
      }),
    ).toBe(true);
    expect(
      isLinkRecognitionReady({
        sessionState: 'syncing',
        diagnostics: {
          fps: 2,
          latencyP95Ms: 800,
          recognizer: 'template',
          hasTemplates: true,
          piecesReady: true,
          isAnimating: false,
          followStatus: 'unchanged',
        },
      }),
    ).toBe(true);
  });

  it('auto-closes LinkModal on transition to tracking and on AutoPlay readiness, without closing reopened tracking modal', () => {
    // Connecting -> tracking auto-closes
    expect(
      shouldAutoCloseLinkModal({
        prevSessionState: 'syncing',
        sessionState: 'tracking',
        active: true,
        mode: 'observe',
        piecesReady: true,
        closeOnAutoplayReady: false,
      }),
    ).toBe(true);

    // Already tracking on reopen does NOT auto-close
    expect(
      shouldAutoCloseLinkModal({
        prevSessionState: 'tracking',
        sessionState: 'tracking',
        active: true,
        mode: 'auto_play',
        piecesReady: true,
        closeOnAutoplayReady: false,
      }),
    ).toBe(false);

    // Selecting AutoPlay while warming up auto-closes once piecesReady becomes true
    expect(
      shouldAutoCloseLinkModal({
        prevSessionState: 'syncing',
        sessionState: 'syncing',
        active: true,
        mode: 'auto_play',
        piecesReady: false,
        closeOnAutoplayReady: true,
      }),
    ).toBe(false);
    expect(
      shouldAutoCloseLinkModal({
        prevSessionState: 'syncing',
        sessionState: 'syncing',
        active: true,
        mode: 'auto_play',
        piecesReady: true,
        closeOnAutoplayReady: true,
      }),
    ).toBe(true);
  });

  it('returns to LinkModal after account login or Pro upgrade only when pendingAccountChoice is clear', () => {
    expect(
      shouldReturnAfterAccountLogin({
        activeModal: 'account',
        returnModal: 'link',
        pendingAccountChoice: true,
        wasSignedIn: false,
        isSignedIn: true,
        wasCanAutoPlay: false,
        isCanAutoPlay: false,
      }),
    ).toBeNull();

    expect(
      shouldReturnAfterAccountLogin({
        activeModal: 'account',
        returnModal: 'link',
        pendingAccountChoice: false,
        wasSignedIn: false,
        isSignedIn: true,
        wasCanAutoPlay: false,
        isCanAutoPlay: false,
      }),
    ).toBe('signed_in');

    expect(
      shouldReturnAfterAccountLogin({
        activeModal: 'account',
        returnModal: 'link',
        pendingAccountChoice: false,
        wasSignedIn: true,
        isSignedIn: true,
        wasCanAutoPlay: false,
        isCanAutoPlay: true,
      }),
    ).toBe('upgraded');

    expect(
      shouldReturnAfterAccountLogin({
        activeModal: 'account',
        returnModal: 'link',
        pendingAccountChoice: false,
        wasSignedIn: true,
        isSignedIn: true,
        wasCanAutoPlay: false,
        isCanAutoPlay: false,
        wasCanCamera: false,
        isCanCamera: true,
      }),
    ).toBe('upgraded');

    expect(
      shouldReturnAfterAccountLogin({
        activeModal: 'account',
        returnModal: 'fen-pgn',
        pendingAccountChoice: false,
        wasSignedIn: false,
        isSignedIn: true,
        wasCanAutoPlay: false,
        isCanAutoPlay: false,
      }),
    ).toBe('signed_in');

    expect(
      shouldReturnAfterAccountLogin({
        activeModal: 'account',
        returnModal: 'close',
        pendingAccountChoice: false,
        wasSignedIn: false,
        isSignedIn: true,
        wasCanAutoPlay: false,
        isCanAutoPlay: false,
      }),
    ).toBe('signed_in');

    expect(
      shouldReturnAfterAccountLogin({
        activeModal: 'account',
        returnModal: 'close',
        pendingAccountChoice: false,
        wasSignedIn: false,
        isSignedIn: true,
        wasCanAutoPlay: false,
        isCanAutoPlay: false,
        requirePro: true,
        wasPro: false,
        isPro: false,
      }),
    ).toBeNull();

    expect(
      shouldReturnAfterAccountLogin({
        activeModal: 'account',
        returnModal: 'close',
        pendingAccountChoice: false,
        wasSignedIn: false,
        isSignedIn: true,
        wasCanAutoPlay: false,
        isCanAutoPlay: false,
        requirePro: true,
        wasPro: false,
        isPro: true,
      }),
    ).toBe('signed_in');

    expect(
      shouldReturnAfterAccountLogin({
        activeModal: 'account',
        returnModal: 'fen-pgn',
        pendingAccountChoice: false,
        wasSignedIn: true,
        isSignedIn: true,
        wasCanAutoPlay: false,
        isCanAutoPlay: false,
        requirePro: true,
        wasPro: false,
        isPro: true,
      }),
    ).toBe('upgraded');

    expect(
      shouldReturnAfterAccountLogin({
        activeModal: 'account',
        returnModal: null,
        pendingAccountChoice: false,
        wasSignedIn: false,
        isSignedIn: true,
        wasCanAutoPlay: false,
        isCanAutoPlay: false,
      }),
    ).toBeNull();
  });

  it('revises last mid-slide move via truncateToPly without losing earlier moves', () => {
    const start = parseFenToPieces(INITIAL_FEN)!;
    let tree = buildMoveTreeFromLinearMoves([], undefined, 0);

    // Play 3 plies: h2e2, a9a8, b0c2, then a mid-slide wrong move on ply 4 (a8d8)
    for (const uci of ['h2e2', 'a9a8', 'b0c2', 'a8d8']) {
      const res = applyLinkMoveToStudyTree(tree, start.pieces, start.turn, { uci });
      expect(res).not.toBeNull();
      tree = res!.nextTree;
    }
    expect(getMainlineMoves(tree).map((m) => m.notation)).toHaveLength(4);

    // Revise ply 4 (truncateToPly = 3) to real rook slide a8g8 without losing plies 1..3
    const revised = applyLinkMoveToStudyTree(tree, start.pieces, start.turn, {
      uci: 'a8g8',
      truncateToPly: 3,
      isNewGame: false,
    });
    expect(revised?.kind).toBe('applied');
    const finalMoves = getMainlineMoves(revised!.nextTree);
    expect(finalMoves).toHaveLength(4);
    expect(finalMoves[0]!.from).toEqual({ row: 7, col: 7 }); // h2e2 preserved
    expect(finalMoves[3]!.from).toEqual({ row: 1, col: 0 }); // a8g8
    expect(finalMoves[3]!.to).toEqual({ row: 1, col: 6 });
  });

  it('keeps live sync unbroken when user explores ahead of liveTipNodeId or reviews history', () => {
    const start = parseFenToPieces(INITIAL_FEN)!;
    let tree = buildMoveTreeFromLinearMoves([], undefined, 0);
    let liveTipId = tree.rootId;

    // 1. Live board plays ply 1: h2e2
    const ply1 = applyLinkMoveToStudyTree(
      tree,
      start.pieces,
      start.turn,
      { uci: 'h2e2' },
      liveTipId,
    )!;
    expect(ply1.kind).toBe('applied');
    tree = ply1.nextTree;
    liveTipId = ply1.nextLiveTipNodeId;

    // 2. User explores 2 hypothetical moves ahead of liveTipNodeId (b9c7, b0c2)
    let explorePieces = ply1.nextPieces;
    const playUserMove = (fr: number, fc: number, tr: number, tc: number) => {
      const mvPiece = getPieceAt(explorePieces, fr, fc)!;
      const cap = getPieceAt(explorePieces, tr, tc);
      const nextPieces = explorePieces
        .filter((p) => !(p.row === tr && p.col === tc))
        .map((p) => (p.id === mvPiece.id ? { ...p, row: tr, col: tc } : p));
      const nextTurn = mvPiece.camp === 'red' ? ('black' as const) : ('red' as const);
      void buildBoardGrid(nextPieces);
      const added = appendOrSelectMoveInTree(tree, {
        ply: 0,
        piece: { ...mvPiece },
        from: { row: fr, col: fc },
        to: { row: tr, col: tc },
        captured: cap ? { ...cap } : undefined,
        notation: formatChineseMoveNotation(mvPiece, { row: fr, col: fc }, { row: tr, col: tc }, explorePieces),
        inCheck: isCampInCheck(nextPieces, nextTurn) !== null,
        piecesSnapshot: nextPieces,
      });
      tree = added.tree;
      explorePieces = nextPieces;
    };
    playUserMove(0, 1, 2, 2); // 馬2进3
    playUserMove(9, 1, 7, 2); // 马八进七
    const userExploreActiveId = tree.activeNodeId;
    expect(userExploreActiveId).not.toBe(liveTipId);

    // 3. External board plays a different ply 2 (h9g7): must attach at liveTipId,
    // promote h9g7 to childrenIds[0], demote user's branch to childrenIds[1],
    // preserve user's activeNodeId, and NOT fail or block sync!
    const ply2 = applyLinkMoveToStudyTree(
      tree,
      start.pieces,
      start.turn,
      { uci: 'h9g7' },
      liveTipId,
    );
    expect(ply2?.kind).toBe('applied');
    if (!ply2 || ply2.kind !== 'applied') throw new Error('expected applied ply2');
    expect(ply2.preserveBoard).toBe(true);
    expect(ply2.nextTree.activeNodeId).toBe(userExploreActiveId);
    expect(ply2.nextTree.nodes[liveTipId]!.childrenIds).toHaveLength(2);
    expect(ply2.nextTree.nodes[liveTipId]!.childrenIds[0]).toBe(ply2.nextLiveTipNodeId);
    expect(getMainlineNodes(ply2.nextTree)).toHaveLength(2);
    expect(getMainlineMoves(ply2.nextTree)[1]!.from).toEqual({ row: 0, col: 7 }); // h9g7

    // 4. History review: user clicks back to ply 1 (mainline, NOT a variation),
    // then external board plays ply 3 (b0c2). Must append at liveTipId and preserve activeNodeId!
    const ply1NodeId = getMainlineNodes(ply2.nextTree)[0]!.id;
    const reviewingTree = selectNodeInTree(ply2.nextTree, ply1NodeId);
    const ply3 = applyLinkMoveToStudyTree(
      reviewingTree,
      start.pieces,
      start.turn,
      { uci: 'b0c2' },
      ply2.nextLiveTipNodeId,
    );
    expect(ply3?.kind).toBe('applied');
    if (!ply3 || ply3.kind !== 'applied') throw new Error('expected applied ply3');
    expect(ply3.preserveBoard).toBe(true);
    expect(ply3.nextTree.activeNodeId).toBe(ply1NodeId);
    expect(getMainlineNodes(ply3.nextTree)).toHaveLength(3);
  });

  it('self-heals from authoritative FEN when a live UCI move diverges from local board turn', () => {
    // Midgame board initially synced as red-to-move, then backend corrects stm_uncertain
    // and emits a black move along with the authoritative post-move FEN.
    const midFen = '3ak4/9/4R4/9/9/9/9/9/9/4K4 w - - 0 1';
    const afterBlackMoveFen = '3a1k3/9/4R4/9/9/9/9/9/9/4K4 w - - 0 2';
    const start = parseFenToPieces(midFen)!;
    const tree = buildMoveTreeFromLinearMoves([], undefined, 0);

    const res = applyLinkMoveToStudyTree(
      tree,
      start.pieces,
      start.turn,
      { uci: 'e9f9', fen: afterBlackMoveFen, isNewGame: false },
      tree.rootId,
    );
    expect(res?.kind).toBe('reset');
    if (!res || res.kind !== 'reset') throw new Error('expected self-heal reset');
    expect(res.nextTurn).toBe('red');
    expect(res.nextPieces.some((p) => p.camp === 'black' && p.type === 'general' && p.row === 0 && p.col === 5)).toBe(true);
  });

  it('formats emergency hotkey labels cleanly for macOS and Windows/Linux', () => {
    expect(formatHotkeyLabel('CommandOrControl+Alt+P', true)).toBe('⌘ + ⌥ + P');
    expect(formatHotkeyLabel('CommandOrControl+Alt+P', false)).toBe('Ctrl + Alt + P');
    expect(formatHotkeyLabel('CmdOrCtrl+Shift+s', true)).toBe('⌘ + ⇧ + S');
  });

  it('maps Link game_over verdicts and auto-adjudicates Play draw rules', () => {
    const rep = mapLinkGameOverToTerminalOutcome('1/2-1/2', '三次重复局面判和');
    expect(rep.resultLabel).toBe('和棋');
    expect(rep.outcome?.kind).toBe('draw-repetition');

    const limit60 = mapLinkGameOverToTerminalOutcome('1/2-1/2', '自然限着 60 回合判和');
    expect(limit60.outcome?.kind).toBe('draw-60moves');

    const insufficient = mapLinkGameOverToTerminalOutcome('1/2-1/2', '双方无进攻子力死和');
    expect(insufficient.outcome?.kind).toBe('draw-insufficient');

    const mate = mapLinkGameOverToTerminalOutcome('1-0', '无合法着法（绝杀或困毙）');
    expect(mate.resultLabel).toBe('红胜');
    expect(mate.outcome).toBeNull();

    const resignRedWin = mapLinkGameOverToTerminalOutcome('1-0', '黑方认输');
    expect(resignRedWin.resultLabel).toBe('红胜');
    expect(resignRedWin.outcome).toEqual({
      kind: 'resign',
      winner: 'red',
      loser: 'black',
      reasonText: '黑方认输',
    });

    const timeoutBlackWin = mapLinkGameOverToTerminalOutcome('0-1', '红方超时判负');
    expect(timeoutBlackWin.resultLabel).toBe('黑胜');
    expect(timeoutBlackWin.outcome).toEqual({
      kind: 'timeout',
      winner: 'black',
      loser: 'red',
      reasonText: '红方超时判负',
    });

    const perpWin = mapLinkGameOverToTerminalOutcome('0-1', '红方单方长将违例判负');
    expect(perpWin.resultLabel).toBe('黑胜');
    expect(perpWin.outcome).toEqual({
      kind: 'perpetual-check',
      winner: 'black',
      loser: 'red',
      reasonText: '红方单方长将违例判负',
    });

    // Play auto-adjudication priority: perpetual check > repetition > 60-move > insufficient
    expect(
      resolveAutoPlayRuleOutcome({
        halfmoveNoCapture: 120,
        noCaptureRounds: 60,
        repetitionCount: 3,
        canClaim60MoveDraw: true,
        canClaimRepetitionDraw: false,
        perpetualCheckCamp: 'red',
        canClaimInsufficientDraw: true,
      }),
    ).toMatchObject({ kind: 'perpetual-check', winner: 'black', loser: 'red' });

    expect(
      resolveAutoPlayRuleOutcome({
        halfmoveNoCapture: 44,
        noCaptureRounds: 22,
        repetitionCount: 3,
        canClaim60MoveDraw: false,
        canClaimRepetitionDraw: true,
        perpetualCheckCamp: null,
        canClaimInsufficientDraw: false,
      }),
    ).toMatchObject({ kind: 'draw-repetition' });

    expect(
      resolveAutoPlayRuleOutcome({
        halfmoveNoCapture: 120,
        noCaptureRounds: 60,
        repetitionCount: 1,
        canClaim60MoveDraw: true,
        canClaimRepetitionDraw: false,
        perpetualCheckCamp: null,
        canClaimInsufficientDraw: false,
      }),
    ).toMatchObject({ kind: 'draw-60moves' });

    expect(
      resolveAutoPlayRuleOutcome({
        halfmoveNoCapture: 4,
        noCaptureRounds: 2,
        repetitionCount: 1,
        canClaim60MoveDraw: false,
        canClaimRepetitionDraw: false,
        perpetualCheckCamp: null,
        canClaimInsufficientDraw: true,
      }),
    ).toMatchObject({ kind: 'draw-insufficient' });

    expect(
      resolveAutoPlayRuleOutcome({
        halfmoveNoCapture: 4,
        noCaptureRounds: 2,
        repetitionCount: 2,
        canClaim60MoveDraw: false,
        canClaimRepetitionDraw: false,
        perpetualCheckCamp: null,
        canClaimInsufficientDraw: false,
      }),
    ).toBeNull();
  });

  it('end-to-end computeDrawRuleStatus + resolveAutoPlayRuleOutcome adjudicates quiet 3x repetition, perpetual check, and mutual perpetual check', () => {
    const playSequence = (
      fen: string,
      steps: Array<[number, number, number, number, boolean]>,
    ) => {
      const parsed = parseFenToPieces(fen)!;
      let board = parsed.pieces.map((p) => ({ ...p }));
      const records: MoveRecord[] = [];
      steps.forEach(([fr, fc, tr, tc, inCheck], idx) => {
        const piece = getPieceAt(board, fr, fc)!;
        board = board
          .filter((p) => !(p.row === tr && p.col === tc))
          .map((p) => (p.id === piece.id ? { ...p, row: tr, col: tc } : p));
        records.push({
          ply: idx + 1,
          piece: { ...piece },
          from: { row: fr, col: fc },
          to: { row: tr, col: tc },
          notation: '',
          inCheck,
          piecesSnapshot: board.map((p) => ({ ...p })),
        });
      });
      return { basePieces: parsed.pieces, baseTurn: parsed.turn, records };
    };

    // 1) Quiet 3x repetition (idle rook shuttle, no checks) -> draw-repetition
    const quiet = playSequence(
      '4k4/9/9/9/9/9/9/9/4R4/3K5 w - - 0 1',
      [
        [8, 4, 8, 5, false],
        [0, 4, 0, 5, false],
        [8, 5, 8, 4, false],
        [0, 5, 0, 4, false],
        [8, 4, 8, 5, false],
        [0, 4, 0, 5, false],
        [8, 5, 8, 4, false],
        [0, 5, 0, 4, false],
      ],
    );
    const quietStatus = computeDrawRuleStatus(
      quiet.basePieces,
      quiet.baseTurn,
      quiet.records,
      quiet.records.length,
    );
    expect(quietStatus.repetitionCount).toBe(3);
    expect(quietStatus.perpetualCheckCamp).toBeNull();
    expect(resolveAutoPlayRuleOutcome(quietStatus)).toMatchObject({
      kind: 'draw-repetition',
    });

    // 2) Single-side perpetual check (Red checks on every move, Black never checks) -> Black wins
    const perp = playSequence(
      '4k4/9/9/9/9/9/9/9/5R3/4K4 w - - 0 1',
      [
        [8, 5, 8, 4, true],
        [0, 4, 0, 5, false],
        [8, 4, 8, 5, true],
        [0, 5, 0, 4, false],
        [8, 5, 8, 4, true],
        [0, 4, 0, 5, false],
        [8, 4, 8, 5, true],
        [0, 5, 0, 4, false],
      ],
    );
    const perpStatus = computeDrawRuleStatus(
      perp.basePieces,
      perp.baseTurn,
      perp.records,
      perp.records.length,
    );
    expect(perpStatus.perpetualCheckCamp).toBe('red');
    expect(resolveAutoPlayRuleOutcome(perpStatus)).toMatchObject({
      kind: 'perpetual-check',
      winner: 'black',
    });

    // 3) Mutual perpetual check -> draw-repetition (both sides check every move)
    const mutual = playSequence(
      '3k5/9/9/9/9/9/9/9/4R4/4K4 w - - 0 1',
      [
        [8, 4, 8, 3, true],
        [0, 3, 0, 4, true],
        [8, 3, 8, 4, true],
        [0, 4, 0, 3, true],
        [8, 4, 8, 3, true],
        [0, 3, 0, 4, true],
        [8, 3, 8, 4, true],
        [0, 4, 0, 3, true],
      ],
    );
    const mutualStatus = computeDrawRuleStatus(
      mutual.basePieces,
      mutual.baseTurn,
      mutual.records,
      mutual.records.length,
    );
    expect(mutualStatus.perpetualCheckCamp).toBeNull();
    expect(resolveAutoPlayRuleOutcome(mutualStatus)).toMatchObject({
      kind: 'draw-repetition',
    });
  });

  it('formats emergency hotkeys cleanly on macOS and Windows/Linux', () => {
    expect(formatHotkeyLabel('CommandOrControl+Alt+P', true)).toBe('⌘ + ⌥ + P');
    expect(formatHotkeyLabel('CommandOrControl+Alt+P', false)).toBe('Ctrl + Alt + P');
    expect(formatHotkeyLabel('Control+Alt+P', false)).toBe('Ctrl + Alt + P');
  });

  it('updates lastOrientation and diagnostics metadata on orientation_changed without clearing ply', () => {
    let s = linkReducer(initialLinkUiState, {
      type: 'session_started',
      targetLabel: '测试窗口',
    });
    s = linkReducer(s, {
      type: 'event',
      event: {
        type: 'position_confirmed',
        fen: INITIAL_FEN,
        uci: 'h2e2',
        wxf: '炮二平五',
        ply: 1,
        truncate_to_ply: null,
        orientation: 'red_bottom',
        geometry: { h_img_from_board: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], cell_pitch_x: 50, cell_pitch_y: 50 },
        is_new_game: false,
        by_us: true,
        confidence_pct: 95,
      },
    });
    s = linkReducer(s, {
      type: 'event',
      event: {
        type: 'diagnostics',
        fps: 4,
        latency_p95_ms: 80,
        confidence_pct: 96,
        recognizer: 'template',
        has_templates: true,
        pieces_ready: true,
        is_animating: false,
        follow_status: 'flipped',
        orientation: 'black_bottom',
        recognized_fen: INITIAL_FEN,
        recognized_piece_count: 32,
      },
    });
    expect(s.lastOrientation).toBe('black_bottom');
    expect(s.diagnostics?.recognizedPieceCount).toBe(32);
    expect(s.diagnostics?.recognizedFen).toBe(INITIAL_FEN);

    s = linkReducer(s, {
      type: 'event',
      event: {
        type: 'orientation_changed',
        orientation: 'red_bottom',
        our_side: 'red',
      },
    });
    expect(s.lastOrientation).toBe('red_bottom');
    expect(s.ourSide).toBe('red');
    expect(s.ply).toBe(1);
    expect(s.active).toBe(true);
  });

  it('derives four-state LinkSessionBar presentation across observe, autoplay, paused, and resync', () => {
    expect(
      deriveLinkBannerPresentation({
        sessionState: 'tracking',
        mode: 'observe',
        autoplayActive: false,
        resyncPrompt: null,
      }),
    ).toMatchObject({
      tone: 'observe',
      isPaused: false,
      isAutoPlay: false,
      needsResync: false,
      badgeText: '观棋 · 跟踪中',
      primaryActionLabel: '暂停观棋',
      calibrateLabel: '手动校准',
    });

    expect(
      deriveLinkBannerPresentation({
        sessionState: 'tracking',
        mode: 'auto_play',
        autoplayActive: true,
        resyncPrompt: null,
      }),
    ).toMatchObject({
      tone: 'autoplay',
      isPaused: false,
      isAutoPlay: true,
      needsResync: false,
      badgeText: '自动走棋 · 运行中',
      primaryActionLabel: '暂停走棋',
      calibrateLabel: '手动校准',
    });

    expect(
      deriveLinkBannerPresentation({
        sessionState: 'tracking',
        mode: 'observe',
        autoplayActive: false,
        resyncPrompt: null,
      }),
    ).toMatchObject({
      tone: 'observe',
      quickResyncMode: false,
      calibrateLabel: '手动校准',
    });

    expect(
      deriveLinkBannerPresentation({
        sessionState: 'paused',
        mode: 'auto_play',
        autoplayActive: false,
        resyncPrompt: null,
      }),
    ).toMatchObject({
      tone: 'paused',
      isPaused: true,
      isAutoPlay: true,
      quickResyncMode: true,
      badgeText: '自动走棋 · 已暂停',
      primaryActionLabel: '继续走棋',
      calibrateLabel: '重试',
    });

    expect(
      deriveLinkBannerPresentation({
        sessionState: 'paused',
        mode: 'observe',
        autoplayActive: false,
        resyncPrompt: null,
      }),
    ).toMatchObject({
      tone: 'paused',
      isPaused: true,
      isAutoPlay: false,
      quickResyncMode: true,
      badgeText: '观棋 · 已暂停',
      primaryActionLabel: '继续观棋',
      calibrateLabel: '重试',
    });

    expect(
      deriveLinkBannerPresentation({
        sessionState: 'tracking',
        mode: 'observe',
        autoplayActive: false,
        resyncPrompt: { fen: INITIAL_FEN, message: 'desync' },
      }),
    ).toMatchObject({
      tone: 'warning',
      needsResync: true,
      quickResyncMode: true,
      calibrateLabel: '重试',
    });

    expect(
      deriveLinkBannerPresentation({
        sessionState: 'reacquiring',
        mode: 'auto_play',
        autoplayActive: true,
        resyncPrompt: null,
      }),
    ).toMatchObject({
      tone: 'autoplay',
      needsResync: true,
      quickResyncMode: true,
      calibrateLabel: '重试',
    });
  });

  it('stores pause reason in lastWarning and clears it upon resuming tracking', () => {
    const reason =
      '目标窗口权限高于象棋X（可能以管理员身份运行），Windows UIPI 会拦截自动走棋；请右键以管理员身份运行象棋X后重试';
    const paused = linkReducer(initialLinkUiState, {
      type: 'event',
      event: {
        type: 'state_changed',
        state: 'paused',
        phase: 'acting',
        mode: 'auto_play',
        our_side: 'red',
        epoch: 3,
        autoplay_active: false,
        reason,
      },
    });
    expect(paused.lastWarning).toBe(reason);

    const resumed = linkReducer(paused, {
      type: 'event',
      event: {
        type: 'state_changed',
        state: 'tracking',
        phase: 'our_turn',
        mode: 'auto_play',
        our_side: 'red',
        epoch: 3,
        autoplay_active: true,
        reason: null,
      },
    });
    expect(resumed.lastWarning).toBeNull();
  });
});

describe('computeLinkPendingQuality', () => {
  it('marks best move immediately and queues post-FEN entry when live analysis matches pre-FEN', () => {
    const startParsed = parseFenToPieces(INITIAL_FEN)!;
    const preFen = boardFenWithHistory(startParsed.pieces, 'red', [], 0, 'red');
    const parsedUci = parseUciMove('h2e2')!; // 炮二平五
    const moving = getPieceAt(startParsed.pieces, parsedUci.from.row, parsedUci.from.col)!;
    const postPieces = startParsed.pieces.map((p) =>
      p.id === moving.id ? { ...p, row: parsedUci.to.row, col: parsedUci.to.col } : p,
    );
    const postRecord: MoveRecord = {
      ply: 1,
      piece: { ...moving },
      from: parsedUci.from,
      to: parsedUci.to,
      notation: formatChineseMoveNotation(moving, parsedUci.from, parsedUci.to, startParsed.pieces),
      inCheck: false,
      piecesSnapshot: postPieces,
    };
    const topLine: MultiPVLine = {
      multipv: 1,
      depth: 12,
      selDepth: 16,
      scoreCp: 0.35,
      nps: 500,
      hashfull: 0,
      pvMoves: ['炮二平五'],
      firstMove: { from: parsedUci.from, to: parsedUci.to, notation: '炮二平五' },
      summaryText: '双方均势',
    };

    const res = computeLinkPendingQuality({
      prePieces: startParsed.pieces,
      preTurn: 'red',
      preMainMoves: [],
      postPieces,
      postTurn: 'black',
      postMainMoves: [postRecord],
      sessionStartTurn: 'red',
      uci: 'h2e2',
      liveAnalysis: { fen: preFen, lines: [topLine] },
    });

    expect(res).not.toBeNull();
    expect(res!.isBest).toBe(true);
    expect(res!.pendingEntry).toEqual({
      fen: boardFenWithHistory(postPieces, 'black', [postRecord], 1, 'red'),
      ply: 1,
      mover: 'red',
      beforeRedCp: 35,
      playedUci: 'h2e2',
      bestUci: 'h2e2',
    });
  });

  it('queues non-best move with isBest=false for subsequent quality classification', () => {
    const startParsed = parseFenToPieces(INITIAL_FEN)!;
    const preFen = boardFenWithHistory(startParsed.pieces, 'red', [], 0, 'red');
    const bestParsed = parseUciMove('h2e2')!;
    const playedParsed = parseUciMove('b0c2')!; // 马八进七
    const moving = getPieceAt(startParsed.pieces, playedParsed.from.row, playedParsed.from.col)!;
    const postPieces = startParsed.pieces.map((p) =>
      p.id === moving.id ? { ...p, row: playedParsed.to.row, col: playedParsed.to.col } : p,
    );
    const postRecord: MoveRecord = {
      ply: 1,
      piece: { ...moving },
      from: playedParsed.from,
      to: playedParsed.to,
      notation: formatChineseMoveNotation(moving, playedParsed.from, playedParsed.to, startParsed.pieces),
      inCheck: false,
      piecesSnapshot: postPieces,
    };
    const topLine: MultiPVLine = {
      multipv: 1,
      depth: 12,
      selDepth: 16,
      scoreCp: 0.4,
      nps: 500,
      hashfull: 0,
      pvMoves: ['炮二平五'],
      firstMove: { from: bestParsed.from, to: bestParsed.to, notation: '炮二平五' },
      summaryText: '双方均势',
    };

    const res = computeLinkPendingQuality({
      prePieces: startParsed.pieces,
      preTurn: 'red',
      preMainMoves: [],
      postPieces,
      postTurn: 'black',
      postMainMoves: [postRecord],
      sessionStartTurn: 'red',
      uci: 'b0c2',
      liveAnalysis: { fen: preFen, lines: [topLine] },
    });

    expect(res).not.toBeNull();
    expect(res!.isBest).toBe(false);
    expect(res!.pendingEntry.playedUci).toBe('b0c2');
    expect(res!.pendingEntry.bestUci).toBe('h2e2');
  });

  it('returns null when live analysis FEN does not match pre-move FEN', () => {
    const startParsed = parseFenToPieces(INITIAL_FEN)!;
    const parsedUci = parseUciMove('h2e2')!;
    const moving = getPieceAt(startParsed.pieces, parsedUci.from.row, parsedUci.from.col)!;
    const postPieces = startParsed.pieces.map((p) =>
      p.id === moving.id ? { ...p, row: parsedUci.to.row, col: parsedUci.to.col } : p,
    );
    const postRecord: MoveRecord = {
      ply: 1,
      piece: { ...moving },
      from: parsedUci.from,
      to: parsedUci.to,
      notation: '炮二平五',
      inCheck: false,
      piecesSnapshot: postPieces,
    };
    const topLine: MultiPVLine = {
      multipv: 1,
      depth: 12,
      selDepth: 16,
      scoreCp: 0.35,
      nps: 500,
      hashfull: 0,
      pvMoves: ['炮二平五'],
      firstMove: { from: parsedUci.from, to: parsedUci.to, notation: '炮二平五' },
      summaryText: '双方均势',
    };

    const res = computeLinkPendingQuality({
      prePieces: startParsed.pieces,
      preTurn: 'red',
      preMainMoves: [],
      postPieces,
      postTurn: 'black',
      postMainMoves: [postRecord],
      sessionStartTurn: 'red',
      uci: 'h2e2',
      liveAnalysis: { fen: 'stale-fen', lines: [topLine] },
    });

    expect(res).toBeNull();
  });
});

describe('computeBoardCropRect', () => {
  it('crops phone screenshot to padded board region using homography', () => {
    // 1080x2340 phone screenshot with board at x:[140..940], y:[520..1420] (100px per cell)
    const geom = {
      h_img_from_board: [
        [100, 0, 140],
        [0, 100, 520],
        [0, 0, 1],
      ],
      cell_pitch_x: 100,
      cell_pitch_y: 100,
    };
    const rect = computeBoardCropRect(geom, 1080, 2340);
    expect(rect).toEqual({
      sx: 75,
      sy: 455,
      sw: 930,
      sh: 1030,
    });
  });

  it('returns null when board already fills >= 94% of the image', () => {
    const geom = {
      h_img_from_board: [
        [100, 0, 65],
        [0, 100, 65],
        [0, 0, 1],
      ],
      cell_pitch_x: 100,
      cell_pitch_y: 100,
    };
    expect(computeBoardCropRect(geom, 930, 1030)).toBeNull();
  });

  it('returns null for missing or degenerate geometry', () => {
    expect(computeBoardCropRect(null, 1080, 2340)).toBeNull();
    expect(
      computeBoardCropRect(
        {
          h_img_from_board: [
            [0, 0, 0],
            [0, 0, 0],
            [0, 0, 0],
          ],
          cell_pitch_x: 0,
          cell_pitch_y: 0,
        },
        1080,
        2340,
      ),
    ).toBeNull();
  });
});

describe('Phase 3 link banner turnPhase, pause guidance & targetWindowId', () => {
  it('maps all 6 autoplay turnPhase values and null fallback in deriveLinkBannerPresentation', () => {
    const expected: Array<[NonNullable<typeof initialLinkUiState.turnPhase> | null, string]> = [
      ['opponent_turn', '对方落子中'],
      ['our_turn', '轮到我方'],
      ['deciding', '思考中'],
      ['pacing', '准备落子'],
      ['acting', '落子中'],
      ['verifying', '核对中'],
      [null, '运行中'],
    ];
    for (const [turnPhase, label] of expected) {
      const p = deriveLinkBannerPresentation({
        sessionState: 'tracking',
        mode: 'auto_play',
        autoplayActive: true,
        resyncPrompt: null,
        turnPhase,
      });
      expect(p.tone).toBe('autoplay');
      expect(p.stateLabel).toBe(label);
      expect(p.badgeText).toBe(`自动走棋 · ${label}`);
    }
  });

  it('derives scenario-specific pause guidance and window-wake eligibility', () => {
    expect(derivePauseGuidance(false, '已急停')).toBeNull();
    expect(derivePauseGuidance(true, null)).toBeNull();
    expect(derivePauseGuidance(true, '   ')).toBeNull();

    expect(derivePauseGuidance(true, '连线已暂停')).toMatchObject({
      needsWindowWake: false,
      isRoutineManual: true,
    });
    expect(derivePauseGuidance(true, '检测到新对局已就绪，自动走棋已暂停')).toEqual({
      text: '检测到新对局已就绪，准备好后点「继续走棋」',
      needsWindowWake: false,
    });
    expect(derivePauseGuidance(true, '检测到外部切换了对局/棋盘，已同步当前盘面并暂停自动走棋')).toEqual({
      text: '外部已切换对局并同步盘面，确认后点「继续走棋」',
      needsWindowWake: false,
    });
    expect(derivePauseGuidance(true, '外部棋盘持续被弹窗遮挡，已安全暂停自动走棋')).toEqual({
      text: '外部棋盘被弹窗遮挡，关闭遮挡后点继续',
      needsWindowWake: false,
    });
    expect(derivePauseGuidance(true, '触发急停热键暂停')).toEqual({
      text: '已急停暂停，准备好后点右侧继续',
      needsWindowWake: false,
    });
    expect(derivePauseGuidance(true, '检测到人工移动鼠标')).toEqual({
      text: '检测到人工操作鼠标，已暂停，准备好后点继续',
      needsWindowWake: false,
    });
    expect(derivePauseGuidance(true, '缺少系统输入权限，已暂停自动走棋')).toEqual({
      text: '缺少系统输入权限，请打开连线设置检查授权',
      needsWindowWake: false,
      suggestSettings: true,
    });
    expect(derivePauseGuidance(true, '目标窗口已被其他应用遮挡')).toEqual({
      text: '目标窗口被遮挡或切走，请切回外部窗口后继续',
      needsWindowWake: true,
    });
    expect(derivePauseGuidance(true, '目标窗口已最小化或切换桌面')).toEqual({
      text: '目标窗口被遮挡或切走，请切回外部窗口后继续',
      needsWindowWake: true,
    });
    expect(derivePauseGuidance(true, '目标棋盘丢失，已暂停')).toEqual({
      text: '外部棋盘窗口已关闭或丢失，请切回外部窗口后继续',
      needsWindowWake: true,
    });
    expect(derivePauseGuidance(true, '外部客户端未接受着法，已暂停自动走棋')).toEqual({
      text: '自动落子未生效（若在旁观他人对局，建议改为观棋）',
      needsWindowWake: false,
      suggestObserve: true,
    });
    expect(derivePauseGuidance(true, '自定义暂停原因')).toEqual({
      text: '自定义暂停原因',
      needsWindowWake: false,
    });
  });

  it('provides sensible per-mode mini-board and auto-mini defaults', () => {
    expect(getDefaultMiniShowBoard('observe')).toBe(true);
    expect(getDefaultMiniShowBoard('assist')).toBe(true);
    expect(getDefaultMiniShowBoard('auto_play')).toBe(false);

    // AutoPlay defaults to entering mini bar unless user explicitly turned it off
    expect(resolveEffectiveAutoMiniOnAutoPlay(false, false)).toBe(true);
    expect(resolveEffectiveAutoMiniOnAutoPlay(true, false)).toBe(true);
    expect(resolveEffectiveAutoMiniOnAutoPlay(false, true)).toBe(false);
    expect(resolveEffectiveAutoMiniOnAutoPlay(true, true)).toBe(true);
  });

  it('stores targetWindowId on session_started and clears it on session_stopped', () => {
    const started = linkReducer(initialLinkUiState, {
      type: 'session_started',
      targetLabel: '天天象棋',
      sourceKind: 'window',
      targetWindowId: 4242,
    });
    expect(started.targetWindowId).toBe(4242);

    const stopped = linkReducer(started, { type: 'session_stopped' });
    expect(stopped.targetWindowId).toBeNull();
  });

  it('defaults useCloudBook to false in defaultLinkConfig', () => {
    expect(defaultLinkConfig().advanced.useCloudBook).toBe(false);
  });
});
