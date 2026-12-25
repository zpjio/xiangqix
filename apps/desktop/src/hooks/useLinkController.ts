import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { recordDiagnosticEntry } from '../utils/diagnostics';
import { isTauriRuntime } from '../engineBridge';
import { boardFenWithHistory, moveToUci, parseUciMove } from '../fenAdapter';
import {
  defaultLinkConfig,
  linkAcceptAutoplayRisk,
  linkActivateTargetWindow,
  linkConfirmAutoplaySession,
  linkGetConfig,
  linkPause,
  linkResume,
  linkResyncFen,
  linkResyncVision,
  linkSetConfig,
  linkSetMode,
  linkSetOrientation,
  linkStart,
  linkStop,
} from '../linkBridge';
import type { PendingLinkMove } from '../sessionLoad';
import type {
  LinkConfig,
  LinkEventDto,
  LinkMode,
  LinkUiState,
  OrientationMode,
  OurSideChoice,
  SessionState,
  SourceSpecDto,
} from '../types/link';
import type {
  Camp,
  GameMetadata,
  GameTerminalState,
  MoveRecord,
  MoveTreeState,
  MultiPVArrow,
  MultiPVLine,
  Piece,
  WorkspaceMode,
} from '../types/xiangqi';
import {
  MOVE_TREE_ROOT_ID,
  appendOrPromoteMainlineMoveAt,
  buildMoveTreeFromLinearMoves,
  getBoardStateAtNode,
  getMainlineMoves,
  getMainlineNodes,
} from '../utils/moveTree';
import {
  formatChineseMoveNotation,
  getPieceAt,
  getSafeLegalMovesForPiece,
  isCampInCheck,
  parseFenToPieces,
} from '../utils/xiangqiRules';

const LINK_DRAIN_BATCH_LIMIT = 8;

export type LinkModeSwitchResult = 'ok' | 'needs_risk_ack' | 'failed';

const MINI_BOARD_PREF_KEY_OBSERVE = 'xq_link_mini_board_observe_v1';
const MINI_BOARD_PREF_KEY_AUTOPLAY = 'xq_link_mini_board_autoplay_v1';
export const AUTO_MINI_USER_PREF_KEY = 'xq_link_auto_mini_user_pref';

export function getDefaultMiniShowBoard(mode: LinkMode): boolean {
  return mode !== 'auto_play';
}

export function loadMiniShowBoardPref(mode: LinkMode): boolean {
  const key =
    mode === 'auto_play' ? MINI_BOARD_PREF_KEY_AUTOPLAY : MINI_BOARD_PREF_KEY_OBSERVE;
  try {
    const raw = localStorage.getItem(key);
    if (raw === '1') return true;
    if (raw === '0') return false;
  } catch {
    // ignore storage errors
  }
  return getDefaultMiniShowBoard(mode);
}

export function saveMiniShowBoardPref(mode: LinkMode, show: boolean): void {
  const key =
    mode === 'auto_play' ? MINI_BOARD_PREF_KEY_AUTOPLAY : MINI_BOARD_PREF_KEY_OBSERVE;
  try {
    localStorage.setItem(key, show ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

export function resolveEffectiveAutoMiniOnAutoPlay(
  configAutoMini: boolean,
  hasExplicitUserPref?: boolean,
): boolean {
  if (hasExplicitUserPref !== undefined) {
    return hasExplicitUserPref ? configAutoMini : true;
  }
  try {
    const explicit = localStorage.getItem(AUTO_MINI_USER_PREF_KEY) === 'explicit';
    return explicit ? configAutoMini : true;
  } catch {
    return configAutoMini;
  }
}

const LINK_CONNECTING_STATES: ReadonlySet<SessionState> = new Set([
  'idle',
  'acquiring',
  'calibrating',
  'syncing',
  'reacquiring',
]);

export function isLinkRecognitionReady(
  uiState: Pick<LinkUiState, 'sessionState' | 'diagnostics'>,
): boolean {
  return uiState.sessionState === 'tracking' || Boolean(uiState.diagnostics?.piecesReady);
}

export function shouldAutoCloseLinkModal(params: {
  prevSessionState: SessionState;
  sessionState: SessionState;
  active: boolean;
  mode: LinkMode;
  piecesReady: boolean;
  closeOnAutoplayReady: boolean;
}): boolean {
  if (
    LINK_CONNECTING_STATES.has(params.prevSessionState) &&
    params.sessionState === 'tracking'
  ) {
    return true;
  }
  if (
    params.closeOnAutoplayReady &&
    params.active &&
    params.mode === 'auto_play' &&
    (params.sessionState === 'tracking' || params.piecesReady)
  ) {
    return true;
  }
  return false;
}

export function shouldReturnAfterAccountLogin(params: {
  activeModal: string | null;
  returnModal: string | null;
  pendingAccountChoice: boolean;
  wasSignedIn: boolean;
  isSignedIn: boolean;
  wasCanAutoPlay: boolean;
  isCanAutoPlay: boolean;
  wasCanCamera?: boolean;
  isCanCamera?: boolean;
  requirePro?: boolean;
  wasPro?: boolean;
  isPro?: boolean;
}): 'signed_in' | 'upgraded' | null {
  if (params.activeModal !== 'account' || !params.returnModal || params.pendingAccountChoice) {
    return null;
  }
  const wasPro = Boolean(params.wasPro ?? (params.wasCanAutoPlay || params.wasCanCamera));
  const isPro = Boolean(params.isPro ?? (params.isCanAutoPlay || params.isCanCamera));
  const upgraded =
    (!wasPro && isPro) ||
    (!params.wasCanAutoPlay && params.isCanAutoPlay) ||
    (params.wasCanCamera === false && params.isCanCamera === true);

  if (params.requirePro) {
    if (!params.wasSignedIn && params.isSignedIn && isPro) {
      return 'signed_in';
    }
    if (upgraded) {
      return 'upgraded';
    }
    return null;
  }

  if (!params.wasSignedIn && params.isSignedIn) {
    return 'signed_in';
  }
  if (
    upgraded &&
    (params.returnModal === 'link' || params.wasPro !== undefined || params.isPro !== undefined)
  ) {
    return 'upgraded';
  }
  return null;
}

export function resolveEffectiveStudyAnalysis(
  config: Pick<LinkConfig, 'syncBoard' | 'syncStudyAnalysis'>,
  mode: LinkMode,
): boolean {
  if (!config.syncBoard) return false;
  if (config.syncStudyAnalysis !== null) return config.syncStudyAnalysis;
  return mode !== 'auto_play';
}

type LivePreviewSnapshot = LinkUiState['preview'];
let currentLivePreview: LivePreviewSnapshot = null;
let pendingLivePreview: LivePreviewSnapshot = null;
let livePreviewRafId: number | null = null;
const livePreviewListeners = new Set<() => void>();

function notifyLivePreviewListeners() {
  for (const fn of livePreviewListeners) {
    fn();
  }
}

export function publishLiveLinkPreview(next: LivePreviewSnapshot) {
  if (next === null) {
    if (livePreviewRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(livePreviewRafId);
      livePreviewRafId = null;
    }
    pendingLivePreview = null;
    if (currentLivePreview !== null) {
      currentLivePreview = null;
      notifyLivePreviewListeners();
    }
    return;
  }
  pendingLivePreview = next;
  if (typeof requestAnimationFrame !== 'function') {
    currentLivePreview = pendingLivePreview;
    pendingLivePreview = null;
    notifyLivePreviewListeners();
    return;
  }
  if (livePreviewRafId !== null) return;
  livePreviewRafId = requestAnimationFrame(() => {
    livePreviewRafId = null;
    if (pendingLivePreview !== null) {
      currentLivePreview = pendingLivePreview;
      pendingLivePreview = null;
      notifyLivePreviewListeners();
    }
  });
}

function subscribeLiveLinkPreview(listener: () => void) {
  livePreviewListeners.add(listener);
  return () => {
    livePreviewListeners.delete(listener);
  };
}

function getLiveLinkPreviewSnapshot(): LivePreviewSnapshot {
  return currentLivePreview;
}

export function useLiveLinkPreview(): LivePreviewSnapshot {
  return useSyncExternalStore(
    subscribeLiveLinkPreview,
    getLiveLinkPreviewSnapshot,
    getLiveLinkPreviewSnapshot,
  );
}

export const initialLinkUiState: LinkUiState = {
  active: false,
  sessionState: 'idle',
  turnPhase: null,
  mode: 'observe',
  ourSide: null,
  autoplayActive: false,
  autoplaySessionConfirmed: false,
  registeredHotkey: null,
  targetLabel: '',
  sourceSpec: null,
  targetWindowId: null,
  epoch: 0,
  ply: 0,
  autoPlayMovesThisGame: 0,
  lastGameOver: null,
  lastFen: null,
  lastOrientation: null,
  orientationMode: 'auto',
  ourSideChoice: 'auto',
  confidencePct: null,
  decisionUci: null,
  decisionSource: null,
  decisionScoreCp: null,
  budgetMs: null,
  resyncPrompt: null,
  lastWarning: null,
  preview: null,
  diagnostics: null,
  highLatencyStreak: 0,
  highLatencyAlertActive: false,
  unreadCount: 0,
};

export type LinkUiAction =
  | {
      type: 'session_started';
      targetLabel: string;
      sourceSpec?: SourceSpecDto | null;
      sourceKind?: SourceSpecDto['kind'];
      targetWindowId?: number | null;
      orientationMode?: OrientationMode;
      ourSideChoice?: OurSideChoice;
    }
  | { type: 'session_stopped' }
  | { type: 'event'; event: LinkEventDto }
  | { type: 'set_unread'; count: number }
  | { type: 'set_autoplay_confirmed'; confirmed: boolean }
  | { type: 'set_registered_hotkey'; hotkey: string | null }
  | { type: 'set_orientation_pref'; orientationMode?: OrientationMode; ourSideChoice?: OurSideChoice }
  | { type: 'clear_resync_prompt' }
  | { type: 'dismiss_game_over_suggestion' };

function sameRecognitionDiagnosis(
  a: NonNullable<LinkUiState['diagnostics']>['diagnosis'],
  b: NonNullable<LinkUiState['diagnostics']>['diagnosis'],
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.stage !== b.stage ||
    a.stageMessage !== b.stageMessage ||
    a.rawFen !== b.rawFen ||
    a.redCount !== b.redCount ||
    a.blackCount !== b.blackCount ||
    Boolean(a.captureSuspended) !== Boolean(b.captureSuspended) ||
    a.problemSquares.length !== b.problemSquares.length
  ) {
    return false;
  }
  for (let i = 0; i < a.problemSquares.length; i += 1) {
    const pa = a.problemSquares[i]!;
    const pb = b.problemSquares[i]!;
    if (
      pa.square !== pb.square ||
      pa.top1 !== pb.top1 ||
      pa.confPct !== pb.confPct ||
      pa.reason !== pb.reason
    ) {
      return false;
    }
  }
  return true;
}

export function linkReducer(state: LinkUiState, action: LinkUiAction): LinkUiState {
  switch (action.type) {
    case 'session_started':
      return {
        ...initialLinkUiState,
        active: true,
        sessionState: 'acquiring',
        targetLabel: action.targetLabel,
        sourceSpec: action.sourceSpec ?? null,
        sourceKind: action.sourceKind,
        targetWindowId: action.targetWindowId ?? null,
        orientationMode: action.orientationMode ?? state.orientationMode,
        ourSideChoice: action.ourSideChoice ?? state.ourSideChoice,
      };
    case 'session_stopped':
      return {
        ...initialLinkUiState,
      };
    case 'set_unread':
      return { ...state, unreadCount: action.count };
    case 'set_autoplay_confirmed':
      return { ...state, autoplaySessionConfirmed: action.confirmed };
    case 'set_registered_hotkey':
      return { ...state, registeredHotkey: action.hotkey };
    case 'set_orientation_pref':
      return {
        ...state,
        orientationMode: action.orientationMode ?? state.orientationMode,
        ourSideChoice: action.ourSideChoice ?? state.ourSideChoice,
      };
    case 'clear_resync_prompt':
      return { ...state, resyncPrompt: null };
    case 'dismiss_game_over_suggestion':
      return state.lastGameOver ? { ...state, lastGameOver: null } : state;
    case 'event': {
      const ev = action.event;
      switch (ev.type) {
        case 'state_changed': {
          const leftGameOver =
            ev.state === 'tracking' ||
            ev.state === 'syncing' ||
            ev.state === 'acquiring' ||
            ev.state === 'calibrating' ||
            ev.state === 'idle';
          return {
            ...state,
            active: ev.state !== 'idle',
            sessionState: ev.state,
            turnPhase: ev.phase,
            mode: ev.mode,
            ourSide:
              ev.our_side === 'red' || ev.our_side === 'black' ? ev.our_side : state.ourSide,
            epoch: ev.epoch,
            autoplayActive: ev.autoplay_active,
            autoplaySessionConfirmed: ev.autoplay_active
              ? true
              : ev.mode !== 'auto_play'
                ? false
                : state.autoplaySessionConfirmed,
            lastGameOver: leftGameOver ? null : state.lastGameOver,
            lastWarning: ev.reason ?? (ev.state === 'tracking' ? null : state.lastWarning),
          };
        }
        case 'position_confirmed': {
          const prevOurMoves = ev.is_new_game ? 0 : (state.autoPlayMovesThisGame ?? 0);
          const nextOurMoves =
            ev.by_us && state.mode === 'auto_play' ? prevOurMoves + 1 : prevOurMoves;
          return {
            ...state,
            ply: ev.ply,
            autoPlayMovesThisGame: nextOurMoves,
            lastGameOver: ev.is_new_game ? null : state.lastGameOver,
            lastFen: ev.fen,
            lastOrientation: ev.orientation,
            confidencePct: ev.confidence_pct ?? state.confidencePct,
            decisionUci: null,
            decisionSource: null,
            decisionScoreCp: null,
            budgetMs: null,
            resyncPrompt: null,
          };
        }
        case 'decision':
          return {
            ...state,
            decisionUci: ev.uci,
            decisionSource: ev.source,
            decisionScoreCp: ev.score_cp,
            budgetMs: ev.budget_ms,
          };
        case 'resync_suggested':
          return {
            ...state,
            resyncPrompt: { fen: ev.fen, message: ev.message },
          };
        case 'orientation_changed':
          return {
            ...state,
            lastOrientation: ev.orientation,
            ourSide:
              ev.our_side === 'red' || ev.our_side === 'black' ? ev.our_side : state.ourSide,
          };
        case 'warning':
          return {
            ...state,
            lastWarning: ev.message,
          };
        case 'diagnostics': {
          const nextConf = ev.confidence_pct ?? state.confidencePct;
          const nextOrient = ev.orientation ?? state.lastOrientation;
          const prevHighLatencyStreak = state.highLatencyStreak ?? 0;
          const prevHighLatencyActive = state.highLatencyAlertActive ?? false;
          let nextHighLatencyStreak = prevHighLatencyStreak;
          let nextHighLatencyActive = prevHighLatencyActive;
          if (ev.latency_p95_ms > 300) {
            nextHighLatencyStreak = Math.min(prevHighLatencyStreak + 1, 3);
            if (nextHighLatencyStreak >= 3) {
              nextHighLatencyActive = true;
            }
          } else if (ev.latency_p95_ms <= 250) {
            nextHighLatencyStreak = 0;
            nextHighLatencyActive = false;
          } else if (!prevHighLatencyActive) {
            nextHighLatencyStreak = 0;
          }
          const nextDiag = {
            fps: ev.fps,
            latencyP95Ms: ev.latency_p95_ms,
            recognizer: ev.recognizer,
            hasTemplates: Boolean(ev.has_templates),
            piecesReady: Boolean(ev.pieces_ready),
            isAnimating: Boolean(ev.is_animating),
            followStatus: ev.follow_status ?? '',
            orientation: ev.orientation ?? null,
            recognizedFen: ev.recognized_fen ?? null,
            recognizedPieceCount: ev.recognized_piece_count ?? null,
            diagnosis: ev.diagnosis ?? null,
          };
          const prev = state.diagnostics;
          const sameCoreDiag =
            prev !== null &&
            nextConf === state.confidencePct &&
            nextOrient === state.lastOrientation &&
            nextHighLatencyStreak === prevHighLatencyStreak &&
            nextHighLatencyActive === prevHighLatencyActive &&
            prev.recognizer === nextDiag.recognizer &&
            prev.hasTemplates === nextDiag.hasTemplates &&
            prev.piecesReady === nextDiag.piecesReady &&
            prev.isAnimating === nextDiag.isAnimating &&
            prev.followStatus === nextDiag.followStatus &&
            prev.orientation === nextDiag.orientation &&
            prev.recognizedFen === nextDiag.recognizedFen &&
            prev.recognizedPieceCount === nextDiag.recognizedPieceCount &&
            sameRecognitionDiagnosis(prev.diagnosis, nextDiag.diagnosis);
          const steadyHealthyTelemetry =
            prev !== null &&
            !prevHighLatencyActive &&
            !nextHighLatencyActive &&
            prevHighLatencyStreak === 0 &&
            nextHighLatencyStreak === 0 &&
            prev.latencyP95Ms <= 250 &&
            nextDiag.latencyP95Ms <= 250 &&
            prev.piecesReady &&
            nextDiag.piecesReady &&
            !prev.isAnimating &&
            !nextDiag.isAnimating &&
            prev.fps > 0 &&
            nextDiag.fps > 0;
          if (
            sameCoreDiag &&
            (steadyHealthyTelemetry ||
              (prev.fps === nextDiag.fps && prev.latencyP95Ms === nextDiag.latencyP95Ms))
          ) {
            return state;
          }
          return {
            ...state,
            confidencePct: nextConf,
            lastOrientation: nextOrient,
            highLatencyStreak: nextHighLatencyStreak,
            highLatencyAlertActive: nextHighLatencyActive,
            diagnostics: nextDiag,
          };
        }
        case 'preview':
          return {
            ...state,
            preview: {
              jpegBase64: ev.jpeg_base64,
              width: ev.width,
              height: ev.height,
              geometry: ev.geometry,
            },
          };
        case 'game_over': {
          const effectiveOurSide: 'red' | 'black' | null =
            state.ourSide ??
            (state.lastOrientation === 'black_bottom'
              ? 'black'
              : state.lastOrientation === 'red_bottom'
                ? 'red'
                : null);
          return {
            ...state,
            sessionState: 'game_over',
            autoplayActive: false,
            lastGameOver: {
              result: ev.result,
              reason: ev.reason,
              ply: state.ply,
              ourMoves: state.autoPlayMovesThisGame ?? 0,
              mode: state.mode,
              ourSide: effectiveOurSide,
            },
            lastWarning: `对局结束（${ev.result}）：已入最近对局，也可保存当前棋谱`,
          };
        }
        default:
          return state;
      }
    }
  }
}

function applyUciLocally(
  pieces: Piece[],
  turn: Camp,
  uci: string,
): { nextPieces: Piece[]; nextTurn: Camp; record: MoveRecord } | null {
  const parsed = parseUciMove(uci);
  if (!parsed) return null;
  const moving = getPieceAt(pieces, parsed.from.row, parsed.from.col);
  if (!moving || moving.camp !== turn) return null;
  const legal = getSafeLegalMovesForPiece(moving, pieces);
  if (!legal.some((sq) => sq.row === parsed.to.row && sq.col === parsed.to.col)) {
    return null;
  }
  const captured = getPieceAt(pieces, parsed.to.row, parsed.to.col);
  const nextPieces = pieces
    .filter((pc) => !(pc.row === parsed.to.row && pc.col === parsed.to.col))
    .map((pc) =>
      pc.id === moving.id ? { ...pc, row: parsed.to.row, col: parsed.to.col } : pc,
    );
  const nextTurn: Camp = moving.camp === 'red' ? 'black' : 'red';
  const record: MoveRecord = {
    ply: 0,
    piece: { ...moving },
    from: parsed.from,
    to: parsed.to,
    captured: captured ? { ...captured } : undefined,
    notation: formatChineseMoveNotation(moving, parsed.from, parsed.to, pieces),
    inCheck: isCampInCheck(nextPieces, nextTurn) !== null,
    piecesSnapshot: nextPieces.map((pc) => ({ ...pc })),
  };
  return { nextPieces, nextTurn, record };
}

export function applyLinkMoveToStudyTree(
  tree: MoveTreeState,
  sessionStartPieces: Piece[],
  sessionStartTurn: Camp,
  ev: PendingLinkMove,
  liveTipNodeId?: string,
):
  | {
      kind: 'reset';
      nextTree: MoveTreeState;
      nextLiveTipNodeId: string;
      nextPieces: Piece[];
      nextTurn: Camp;
    }
  | {
      kind: 'trimmed' | 'applied';
      nextTree: MoveTreeState;
      nextLiveTipNodeId: string;
      nextPieces: Piece[];
      nextTurn: Camp;
      preserveBoard: boolean;
    }
  | null {
  if (ev.truncateToPly !== undefined) {
    const trimmedMoves = getMainlineMoves(tree).slice(0, ev.truncateToPly);
    const baseTree = buildMoveTreeFromLinearMoves(trimmedMoves, undefined, trimmedMoves.length);
    const baseNodes = getMainlineNodes(baseTree);
    const anchorId =
      baseNodes.length > 0 ? baseNodes[baseNodes.length - 1]!.id : baseTree.rootId;
    const tipBoard = getBoardStateAtNode(baseTree, anchorId, sessionStartPieces, sessionStartTurn);
    if (!ev.uci) {
      return {
        kind: 'trimmed',
        nextTree: baseTree,
        nextLiveTipNodeId: anchorId,
        nextPieces: tipBoard.pieces,
        nextTurn: tipBoard.turn,
        preserveBoard: false,
      };
    }
    const applied = applyUciLocally(tipBoard.pieces, tipBoard.turn, ev.uci);
    if (!applied) return null;
    const appended = appendOrPromoteMainlineMoveAt(baseTree, anchorId, applied.record, {
      preserveActive: false,
    });
    return {
      kind: 'applied',
      nextTree: appended.tree,
      nextLiveTipNodeId: appended.nodeId,
      nextPieces: applied.nextPieces,
      nextTurn: applied.nextTurn,
      preserveBoard: false,
    };
  }

  if (ev.isNewGame || !ev.uci) {
    if (!ev.fen) return null;
    const parsed = parseFenToPieces(ev.fen);
    if (!parsed) return null;
    const nextTree = buildMoveTreeFromLinearMoves([], undefined, 0);
    return {
      kind: 'reset',
      nextTree,
      nextLiveTipNodeId: nextTree.rootId,
      nextPieces: parsed.pieces,
      nextTurn: parsed.turn,
    };
  }

  const mainNodes = getMainlineNodes(tree);
  const fallbackAnchorId =
    mainNodes.length > 0 ? mainNodes[mainNodes.length - 1]!.id : tree.rootId;
  const anchorId = liveTipNodeId && tree.nodes[liveTipNodeId] ? liveTipNodeId : fallbackAnchorId;
  const anchorBoard = getBoardStateAtNode(tree, anchorId, sessionStartPieces, sessionStartTurn);
  const isDetached = tree.activeNodeId !== anchorId;
  // Always append against the authoritative live anchor so exploration or review never blocks sync.
  const applied = applyUciLocally(anchorBoard.pieces, anchorBoard.turn, ev.uci);
  if (!applied) {
    // If the live mainline diverged from the backend tracker (e.g. stm_uncertain
    // side-to-move correction or missed ply), self-heal from the authoritative FEN
    // instead of permanently deadlocking the UI board.
    if (!isDetached && ev.fen) {
      const parsed = parseFenToPieces(ev.fen);
      if (parsed) {
        const nextTree = buildMoveTreeFromLinearMoves([], undefined, 0);
        return {
          kind: 'reset',
          nextTree,
          nextLiveTipNodeId: nextTree.rootId,
          nextPieces: parsed.pieces,
          nextTurn: parsed.turn,
        };
      }
    }
    return null;
  }
  const appended = appendOrPromoteMainlineMoveAt(tree, anchorId, applied.record, {
    preserveActive: isDetached,
  });
  return {
    kind: 'applied',
    nextTree: appended.tree,
    nextLiveTipNodeId: appended.nodeId,
    nextPieces: applied.nextPieces,
    nextTurn: applied.nextTurn,
    preserveBoard: isDetached,
  };
}

export interface PendingMoveQualityEntry {
  fen: string;
  ply: number;
  mover: Camp;
  beforeRedCp: number;
  playedUci: string;
  bestUci: string;
}

export function computeLinkPendingQuality(params: {
  prePieces: Piece[];
  preTurn: Camp;
  preMainMoves: MoveRecord[];
  postPieces: Piece[];
  postTurn: Camp;
  postMainMoves: MoveRecord[];
  sessionStartTurn: Camp;
  uci: string;
  liveAnalysis: { fen: string; lines: MultiPVLine[] };
}): { isBest: boolean; pendingEntry: PendingMoveQualityEntry } | null {
  const preFen = boardFenWithHistory(
    params.prePieces,
    params.preTurn,
    params.preMainMoves,
    params.preMainMoves.length,
    params.sessionStartTurn,
  );
  if (params.liveAnalysis.fen !== preFen) return null;

  const top =
    params.liveAnalysis.lines.find((l) => l.multipv === 1) ?? params.liveAnalysis.lines[0];
  if (!top?.firstMove) return null;

  const parsed = parseUciMove(params.uci);
  if (!parsed) return null;

  const playedUci = moveToUci(parsed.from, parsed.to);
  const bestUci = moveToUci(top.firstMove.from, top.firstMove.to);
  const postFen = boardFenWithHistory(
    params.postPieces,
    params.postTurn,
    params.postMainMoves,
    params.postMainMoves.length,
    params.sessionStartTurn,
  );

  return {
    isBest: playedUci === bestUci,
    pendingEntry: {
      fen: postFen,
      ply: params.postMainMoves.length,
      mover: params.preTurn,
      beforeRedCp: Math.round(top.scoreCp * 100),
      playedUci,
      bestUci,
    },
  };
}

/**
 * Maps a Link backend `game_over` event to an optional frontend `manualTerminalOutcome`
 * (used for draw / perpetual-check / resign / timeout verdicts while leaving checkmate/stalemate to `detectTerminal`)
 * and normalized study metadata result.
 */
export function mapLinkGameOverToTerminalOutcome(
  result: string,
  reason: string,
): { outcome: GameTerminalState | null; resultLabel: GameMetadata['result'] | null } {
  if (result === '1/2-1/2') {
    const kind: GameTerminalState['kind'] =
      reason.includes('60') || reason.includes('自然限着')
        ? 'draw-60moves'
        : reason.includes('重复')
          ? 'draw-repetition'
          : reason.includes('死和') || reason.includes('无进攻')
            ? 'draw-insufficient'
            : 'draw-agreement';
    return {
      outcome: { kind, reasonText: reason || '按象棋规例自动判和' },
      resultLabel: '和棋',
    };
  }
  if (result === '1-0') {
    const outcome: GameTerminalState | null = reason.includes('长将')
      ? { kind: 'perpetual-check', winner: 'red', loser: 'black', reasonText: reason }
      : reason.includes('认输') || reason.includes('投子')
        ? { kind: 'resign', winner: 'red', loser: 'black', reasonText: reason }
        : reason.includes('超时')
          ? { kind: 'timeout', winner: 'red', loser: 'black', reasonText: reason }
          : null;
    return {
      outcome,
      resultLabel: '红胜',
    };
  }
  if (result === '0-1') {
    const outcome: GameTerminalState | null = reason.includes('长将')
      ? { kind: 'perpetual-check', winner: 'black', loser: 'red', reasonText: reason }
      : reason.includes('认输') || reason.includes('投子')
        ? { kind: 'resign', winner: 'black', loser: 'red', reasonText: reason }
        : reason.includes('超时')
          ? { kind: 'timeout', winner: 'black', loser: 'red', reasonText: reason }
          : null;
    return {
      outcome,
      resultLabel: '黑胜',
    };
  }
  return { outcome: null, resultLabel: null };
}

export interface UseLinkControllerParams {
  workspace: WorkspaceMode;
  workspaceRef: React.MutableRefObject<WorkspaceMode>;
  pieces: Piece[];
  turn: Camp;
  sessionStartPieces: Piece[];
  sessionStartTurn: Camp;
  rememberSessionStart: (pieces: Piece[], turn: Camp) => void;
  setStudyResetNonce: React.Dispatch<React.SetStateAction<number>>;
  applyStudyMoveTree: (tree: MoveTreeState, basePieces?: Piece[], baseTurn?: Camp) => void;
  studyMoveTree: MoveTreeState;
  setSelectedPieceId: React.Dispatch<React.SetStateAction<string | null>>;
  setHintArrow?: React.Dispatch<React.SetStateAction<MultiPVArrow | null>>;
  setFlipped: React.Dispatch<React.SetStateAction<boolean>>;
  setStatusMessage: React.Dispatch<React.SetStateAction<string>>;
  setWorkspace: React.Dispatch<React.SetStateAction<WorkspaceMode>>;
  setIsAnalyzing?: React.Dispatch<React.SetStateAction<boolean>>;
  liveAnalysisRef?: React.MutableRefObject<{ fen: string; lines: MultiPVLine[] }>;
  pendingQualityRef?: React.MutableRefObject<PendingMoveQualityEntry[]>;
  onLinkGameOver?: (
    outcome: GameTerminalState | null,
    resultLabel: GameMetadata['result'] | null,
  ) => void;
  onClearLinkTerminal?: () => void;
}

export function useLinkController({
  workspace,
  workspaceRef,
  pieces,
  turn,
  sessionStartPieces,
  sessionStartTurn,
  rememberSessionStart,
  setStudyResetNonce,
  applyStudyMoveTree,
  studyMoveTree,
  setSelectedPieceId,
  setHintArrow,
  setFlipped,
  setStatusMessage,
  setWorkspace,
  setIsAnalyzing,
  liveAnalysisRef,
  pendingQualityRef,
  onLinkGameOver,
  onClearLinkTerminal,
}: UseLinkControllerParams) {
  const [uiState, dispatch] = useReducer(linkReducer, initialLinkUiState);
  const [config, setConfig] = useState<LinkConfig>(defaultLinkConfig);
  const [resyncing, setResyncing] = useState(false);
  const resyncingRef = useRef(false);
  const [modeSwitching, setModeSwitching] = useState(false);
  const modeSwitchingRef = useRef(false);
  const uiStateRef = useRef<LinkUiState>(uiState);
  uiStateRef.current = uiState;
  const configRef = useRef<LinkConfig>(config);
  configRef.current = config;
  const activeRef = useRef<boolean>(uiState.active);
  activeRef.current = uiState.active;
  const uiModeRef = useRef<LinkMode>(initialLinkUiState.mode);
  uiModeRef.current = uiState.mode;
  const pendingMovesRef = useRef<PendingLinkMove[]>([]);
  const [drainPaused, setDrainPaused] = useState(false);
  const [queueVersion, setQueueVersion] = useState(0);
  const [liveTipNodeId, setLiveTipNodeId] = useState<string>(MOVE_TREE_ROOT_ID);
  const liveTipNodeIdRef = useRef<string>(MOVE_TREE_ROOT_ID);
  const isDrainingRef = useRef(false);
  const sessionNonceRef = useRef(0);
  const sessionDesiredActiveRef = useRef(false);
  const boardStateRef = useRef({ pieces, turn });
  boardStateRef.current = { pieces, turn };
  const sessionStartRef = useRef({ pieces: sessionStartPieces, turn: sessionStartTurn });
  sessionStartRef.current = { pieces: sessionStartPieces, turn: sessionStartTurn };
  const studyMoveTreeRef = useRef(studyMoveTree);
  studyMoveTreeRef.current = studyMoveTree;
  const onLinkGameOverRef = useRef(onLinkGameOver);
  onLinkGameOverRef.current = onLinkGameOver;
  const onClearLinkTerminalRef = useRef(onClearLinkTerminal);
  onClearLinkTerminalRef.current = onClearLinkTerminal;

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void linkGetConfig()
      .then((cfg) => setConfig(cfg))
      .catch(() => {});
  }, []);

  const applyLinkMove = useCallback(
    (ev: PendingLinkMove): boolean => {
      if (workspaceRef.current !== 'study') {
        return false;
      }
      const tree = studyMoveTreeRef.current;
      const anchorBefore = liveTipNodeIdRef.current;
      const detachedBefore =
        tree.nodes[anchorBefore] !== undefined && tree.activeNodeId !== anchorBefore;
      const mainNodesBefore = getMainlineNodes(tree);
      const fallbackAnchorId =
        mainNodesBefore.length > 0 ? mainNodesBefore[mainNodesBefore.length - 1]!.id : tree.rootId;
      const resolvedAnchorId = tree.nodes[anchorBefore] ? anchorBefore : fallbackAnchorId;
      const preMainMoves = getMainlineMoves(tree);
      const anchorBoard = getBoardStateAtNode(
        tree,
        resolvedAnchorId,
        sessionStartRef.current.pieces,
        sessionStartRef.current.turn,
      );
      const result = applyLinkMoveToStudyTree(
        tree,
        sessionStartRef.current.pieces,
        sessionStartRef.current.turn,
        ev,
        anchorBefore,
      );
      if (!result) {
        if (detachedBefore && !ev.isNewGame && ev.uci && ev.truncateToPly === undefined) {
          setStatusMessage('主谱无法续着外部着法，请点「回主谱」后再同步');
        }
        return false;
      }

      liveTipNodeIdRef.current = result.nextLiveTipNodeId;
      setLiveTipNodeId(result.nextLiveTipNodeId);

      if (result.kind === 'reset') {
        if (pendingQualityRef) pendingQualityRef.current = [];
        onClearLinkTerminalRef.current?.();
        sessionStartRef.current = { pieces: result.nextPieces, turn: result.nextTurn };
        rememberSessionStart(result.nextPieces, result.nextTurn);
        setStudyResetNonce((n) => n + 1);
        boardStateRef.current = { pieces: result.nextPieces, turn: result.nextTurn };
        studyMoveTreeRef.current = result.nextTree;
        applyStudyMoveTree(result.nextTree, result.nextPieces, result.nextTurn);
        setSelectedPieceId(null);
        if (ev.orientation) {
          setFlipped(ev.orientation === 'black_bottom');
        }
        return true;
      }

      let nextTreeToApply = result.nextTree;
      if (
        result.kind === 'applied' &&
        !result.preserveBoard &&
        ev.truncateToPly === undefined &&
        !ev.isNewGame &&
        ev.uci &&
        liveAnalysisRef &&
        pendingQualityRef
      ) {
        const postMainMoves = getMainlineMoves(result.nextTree);
        const qualityRes = computeLinkPendingQuality({
          prePieces: anchorBoard.pieces,
          preTurn: anchorBoard.turn,
          preMainMoves,
          postPieces: result.nextPieces,
          postTurn: result.nextTurn,
          postMainMoves,
          sessionStartTurn: sessionStartRef.current.turn,
          uci: ev.uci,
          liveAnalysis: liveAnalysisRef.current,
        });
        if (qualityRes) {
          pendingQualityRef.current = [
            ...pendingQualityRef.current.filter((p) => p.ply !== qualityRes.pendingEntry.ply),
            qualityRes.pendingEntry,
          ];
          if (qualityRes.isBest) {
            const tipNode = nextTreeToApply.nodes[result.nextLiveTipNodeId];
            if (tipNode?.move) {
              nextTreeToApply = {
                ...nextTreeToApply,
                nodes: {
                  ...nextTreeToApply.nodes,
                  [result.nextLiveTipNodeId]: {
                    ...tipNode,
                    move: { ...tipNode.move, quality: '妙' },
                  },
                },
              };
            }
          }
        }
      }

      studyMoveTreeRef.current = nextTreeToApply;
      if (result.preserveBoard) {
        // Keep the exploration/review board; only grow the live mainline in the tree.
        applyStudyMoveTree(
          nextTreeToApply,
          sessionStartRef.current.pieces,
          sessionStartRef.current.turn,
        );
      } else {
        boardStateRef.current = {
          pieces: result.nextPieces,
          turn: result.nextTurn,
        };
        applyStudyMoveTree(
          nextTreeToApply,
          sessionStartRef.current.pieces,
          sessionStartRef.current.turn,
        );
        setSelectedPieceId(null);
      }
      if (ev.orientation) {
        setFlipped(ev.orientation === 'black_bottom');
      }
      return true;
    },
    [
      workspaceRef,
      rememberSessionStart,
      setStudyResetNonce,
      applyStudyMoveTree,
      setSelectedPieceId,
      setFlipped,
      setStatusMessage,
      liveAnalysisRef,
      pendingQualityRef,
    ],
  );

  // Drain queued moves in batches (local apply, no per-move IPC).
  useEffect(() => {
    if (
      workspace !== 'study' ||
      !uiState.active ||
      uiState.unreadCount === 0 ||
      drainPaused ||
      isDrainingRef.current
    ) {
      return;
    }
    if (pendingMovesRef.current.length === 0) return;
    isDrainingRef.current = true;
    try {
      let applied = 0;
      while (applied < LINK_DRAIN_BATCH_LIMIT && pendingMovesRef.current.length > 0) {
        const nextEv = pendingMovesRef.current[0];
        if (!nextEv) break;
        const ok = applyLinkMove(nextEv);
        if (!ok) {
          setDrainPaused(true);
          break;
        }
        pendingMovesRef.current.shift();
        applied += 1;
      }
      dispatch({ type: 'set_unread', count: pendingMovesRef.current.length });
    } finally {
      isDrainingRef.current = false;
    }
  }, [workspace, uiState.active, uiState.unreadCount, drainPaused, queueVersion, applyLinkMove]);

  const handleLinkEvent = useCallback(
    (ev: LinkEventDto) => {
      if (ev.type === 'preview') {
        publishLiveLinkPreview({
          jpegBase64: ev.jpeg_base64,
          width: ev.width,
          height: ev.height,
          geometry: ev.geometry,
        });
        return;
      }
      dispatch({ type: 'event', event: ev });
      if (ev.type === 'position_confirmed') {
        setHintArrow?.(null);
        if (!configRef.current.syncBoard) {
          return;
        }
        const nextPending: PendingLinkMove = {
          uci: ev.uci ?? undefined,
          fen: ev.fen,
          truncateToPly: ev.truncate_to_ply ?? undefined,
          isNewGame: ev.is_new_game,
          orientation: ev.orientation,
        };
        // Full-board reset (new game, foreign board switch, or vision resync)
        // authoritatively supersedes any earlier queued events so a stale move
        // can never head-of-line block subsequent UI updates.
        if ((nextPending.isNewGame || !nextPending.uci) && nextPending.truncateToPly === undefined) {
          pendingMovesRef.current = [nextPending];
        } else {
          pendingMovesRef.current.push(nextPending);
        }
        setDrainPaused(false);
        setQueueVersion((v) => v + 1);
        dispatch({ type: 'set_unread', count: pendingMovesRef.current.length });
        if (workspaceRef.current !== 'study') {
          setStatusMessage('连线发现新局面/着法，切回「拆棋复盘」将自动同步');
        }
      } else if (ev.type === 'decision') {
        // AutoPlay only: Observe uses study MultiPV arrows instead.
        if (uiModeRef.current !== 'auto_play' || !configRef.current.syncBoard) return;
        const parsed = parseUciMove(ev.uci);
        if (parsed) {
          const cur = boardStateRef.current;
          const moving = getPieceAt(cur.pieces, parsed.from.row, parsed.from.col);
          const scoreText =
            ev.score_cp !== null
              ? `${ev.score_cp >= 0 ? '+' : ''}${(ev.score_cp / 100).toFixed(2)}`
              : ev.source;
          setHintArrow?.({
            rank: 1,
            from: parsed.from,
            to: parsed.to,
            scoreText,
            notation: moving
              ? formatChineseMoveNotation(moving, parsed.from, parsed.to, cur.pieces)
              : '',
          });
        }
      } else if (ev.type === 'orientation_changed') {
        if (configRef.current.syncBoard) {
          setFlipped(ev.orientation === 'black_bottom');
        }
      } else if (ev.type === 'warning') {
        recordDiagnosticEntry('warn', 'link', ev.message);
        setStatusMessage(ev.message);
      } else if (ev.type === 'game_over') {
        setStatusMessage(`对局结束（${ev.result}）：已入最近对局，也可保存当前棋谱`);
        if (configRef.current.syncBoard) {
          const mapped = mapLinkGameOverToTerminalOutcome(ev.result, ev.reason);
          onLinkGameOverRef.current?.(mapped.outcome, mapped.resultLabel);
        }
      } else if (ev.type === 'state_changed') {
        const mode = ev.mode === 'assist' ? 'observe' : ev.mode;
        uiModeRef.current = mode;
        setConfig((prev) => (prev.mode === mode ? prev : { ...prev, mode }));
        if (ev.reason) {
          const state = ev.state as string;
          if (state === 'error' || state === 'paused') {
            recordDiagnosticEntry(
              state === 'error' ? 'error' : 'warn',
              'link',
              `[${state}] ${ev.reason}`,
            );
          }
          setStatusMessage(ev.reason);
        }
      }
    },
    [workspaceRef, setStatusMessage, setHintArrow, setFlipped],
  );

  const orientationPrefRef = useRef<{
    orientationMode: OrientationMode;
    ourSideChoice: OurSideChoice;
  }>({
    orientationMode: 'auto',
    ourSideChoice: 'auto',
  });

  const setOrientationPref = useCallback(
    (next: { orientationMode?: OrientationMode; ourSideChoice?: OurSideChoice }) => {
      if (next.orientationMode !== undefined) {
        orientationPrefRef.current.orientationMode = next.orientationMode;
      }
      if (next.ourSideChoice !== undefined) {
        orientationPrefRef.current.ourSideChoice = next.ourSideChoice;
      }
      dispatch({ type: 'set_orientation_pref', ...next });
    },
    [],
  );

  const startSession = useCallback(
    async (
      spec: SourceSpecDto,
      label: string,
      profileId: string | null = null,
      wantAutoPlay?: boolean,
      initialOrientation?: OrientationMode,
      initialOurSide?: OurSideChoice,
    ) => {
      const myNonce = ++sessionNonceRef.current;
      sessionDesiredActiveRef.current = true;
      const startWithAutoPlay = wantAutoPlay ?? configRef.current.mode === 'auto_play';
      const orientPref = initialOrientation ?? orientationPrefRef.current.orientationMode;
      const sidePref = initialOurSide ?? orientationPrefRef.current.ourSideChoice;
      orientationPrefRef.current = {
        orientationMode: orientPref,
        ourSideChoice: sidePref,
      };
      const curConfig = configRef.current;
      if (curConfig.syncBoard) {
        onClearLinkTerminalRef.current?.();
      }
      pendingMovesRef.current = [];
      setDrainPaused(false);
      liveTipNodeIdRef.current = MOVE_TREE_ROOT_ID;
      setLiveTipNodeId(MOVE_TREE_ROOT_ID);
      setHintArrow?.(null);
      dispatch({
        type: 'session_started',
        targetLabel: label,
        sourceSpec: spec,
        sourceKind: spec.kind,
        targetWindowId: spec.kind === 'window' ? spec.value : null,
        orientationMode: orientPref,
        ourSideChoice: sidePref,
      });
      let snap;
      try {
        snap = await linkStart(
          spec,
          profileId,
          handleLinkEvent,
          startWithAutoPlay,
          orientPref === 'auto' ? null : orientPref,
          sidePref === 'auto' ? null : sidePref,
        );
      } catch (e) {
        if (sessionNonceRef.current === myNonce) {
          publishLiveLinkPreview(null);
      dispatch({ type: 'session_stopped' });
        }
        throw e;
      }
      if (sessionNonceRef.current !== myNonce) {
        // Only stop the backend if superseded by stopSession; a newer startSession
        // replaces the backend session on its own and must not be killed by this stale call.
        if (!sessionDesiredActiveRef.current) {
          void linkStop().catch(() => {});
        }
        return;
      }
      const autoplayOn = Boolean(snap.autoplayActive);
      dispatch({ type: 'set_autoplay_confirmed', confirmed: autoplayOn });
      dispatch({ type: 'set_registered_hotkey', hotkey: snap.registeredHotkey ?? null });
      const latestConfig = configRef.current;
      if (latestConfig.syncBoard) {
        setWorkspace('study');
      }
      const effectiveMode: LinkMode = autoplayOn ? 'auto_play' : 'observe';
      uiModeRef.current = effectiveMode;
      setIsAnalyzing?.(resolveEffectiveStudyAnalysis(latestConfig, effectiveMode));
      if (autoplayOn && !snap.registeredHotkey) {
        setStatusMessage(
          `已开启自动走棋：${label}（系统全局热键注册受限，仍支持按急停热键或将鼠标移至屏幕左上角暂停）`,
        );
      } else if (autoplayOn) {
        setStatusMessage(`已开启连线并启动自动走棋：${label}`);
      } else if (startWithAutoPlay && spec.kind !== 'window') {
        setStatusMessage(
          `已开启连线（${spec.kind === 'camera' ? '摄像头' : '全屏'}仅支持观棋模式）：${label}`,
        );
      } else {
        setStatusMessage(`已开启连线（观棋）：${label}`);
      }
    },
    [handleLinkEvent, setWorkspace, setStatusMessage, setHintArrow, setIsAnalyzing],
  );

  const stopSession = useCallback(async () => {
    sessionNonceRef.current += 1;
    sessionDesiredActiveRef.current = false;
    try {
      await linkStop();
    } catch (e) {
      setStatusMessage(`断开连线异常：${String(e)}`);
    }
    if (pendingQualityRef) pendingQualityRef.current = [];
    pendingMovesRef.current = [];
    setDrainPaused(false);
    liveTipNodeIdRef.current = MOVE_TREE_ROOT_ID;
    setLiveTipNodeId(MOVE_TREE_ROOT_ID);
    setHintArrow?.(null);
    orientationPrefRef.current = { orientationMode: 'auto', ourSideChoice: 'auto' };
    publishLiveLinkPreview(null);
      dispatch({ type: 'session_stopped' });
    setStatusMessage('已断开连线');
  }, [setStatusMessage, setHintArrow, pendingQualityRef]);

  const pauseSession = useCallback(async () => {
    try {
      await linkPause();
    } catch (e) {
      setStatusMessage(`暂停连线失败：${String(e)}`);
    }
  }, [setStatusMessage]);

  const resyncSession = useCallback(
    async (): Promise<boolean> => {
      if (resyncingRef.current) return true;
      resyncingRef.current = true;
      setResyncing(true);
      try {
        const { orientationMode, ourSideChoice } = orientationPrefRef.current;
        const orient = orientationMode === 'auto' ? null : orientationMode;
        const side = ourSideChoice === 'auto' ? undefined : ourSideChoice;
        await linkResyncVision(side, orient, false);
        const stillPausedAutoPlay =
          uiStateRef.current.sessionState === 'paused' &&
          uiStateRef.current.mode === 'auto_play';
        setStatusMessage(
          stillPausedAutoPlay
            ? '已同步当前盘面，确认无误后点击「继续走棋」'
            : '已同步当前棋盘画面',
        );
        return true;
      } catch {
        setStatusMessage('暂未识别到完整棋盘，请确认外部棋盘无遮挡后重试');
        return false;
      } finally {
        resyncingRef.current = false;
        setResyncing(false);
      }
    },
    [setStatusMessage],
  );

  const resumeSession = useCallback(async (): Promise<boolean> => {
    if (resyncingRef.current) return true;
    resyncingRef.current = true;
    setResyncing(true);
    try {
      const isAutoPlay = uiStateRef.current.mode === 'auto_play';
      const { orientationMode, ourSideChoice } = orientationPrefRef.current;
      const orient = orientationMode === 'auto' ? null : orientationMode;
      const side = ourSideChoice === 'auto' ? undefined : ourSideChoice;
      let syncedCleanly = false;
      try {
        await linkResyncVision(side, orient, false);
        syncedCleanly = true;
      } catch {
        // Transient animation, popup clearing, or lobby screen: fall back gently
        // to linkResume() so the live frame loop catches up without popping modals.
      }
      await linkResume();
      setStatusMessage(
        syncedCleanly
          ? isAutoPlay
            ? '已继续走棋'
            : '已继续观棋'
          : isAutoPlay
            ? '已继续走棋，正在自动对齐画面…'
            : '已继续观棋，正在自动对齐画面…',
      );
      return true;
    } catch (e) {
      setStatusMessage(`恢复运行失败：${String(e)}`);
      return false;
    } finally {
      resyncingRef.current = false;
      setResyncing(false);
    }
  }, [setStatusMessage]);

  const updateConfig = useCallback(
    async (next: LinkConfig) => {
      const saved = await linkSetConfig(next);
      setConfig(saved);
      configRef.current = saved;
      if (!saved.syncBoard) {
        pendingMovesRef.current = [];
        setDrainPaused(false);
        dispatch({ type: 'set_unread', count: 0 });
      }
      if (activeRef.current) {
        setIsAnalyzing?.(resolveEffectiveStudyAnalysis(saved, uiModeRef.current));
      }
      return saved;
    },
    [setIsAnalyzing],
  );

  const changeMode = useCallback(
    async (mode: LinkMode) => {
      const updated = await linkSetMode(mode);
      setConfig(updated);
      configRef.current = updated;
      const effectiveMode: LinkMode = updated.mode === 'assist' ? 'observe' : updated.mode;
      if (activeRef.current) {
        setIsAnalyzing?.(resolveEffectiveStudyAnalysis(updated, effectiveMode));
      }
      return updated;
    },
    [setIsAnalyzing],
  );

  const acceptAutoplayRisk = useCallback(async () => {
    const updated = await linkAcceptAutoplayRisk();
    setConfig(updated);
    configRef.current = updated;
    return updated;
  }, []);

  const confirmAutoplaySession = useCallback(
    async (confirmed: boolean) => {
      await linkConfirmAutoplaySession(confirmed);
      dispatch({ type: 'set_autoplay_confirmed', confirmed });
      if (activeRef.current) {
        setIsAnalyzing?.(
          resolveEffectiveStudyAnalysis(configRef.current, confirmed ? 'auto_play' : 'observe'),
        );
      }
    },
    [setIsAnalyzing],
  );

  const snapToLiveTip = useCallback(() => {
    setHintArrow?.(null);
    setDrainPaused(false);
    setQueueVersion((v) => v + 1);
    const tipId = liveTipNodeIdRef.current;
    const tree = studyMoveTreeRef.current;
    if (!tipId || !tree.nodes[tipId] || tree.activeNodeId === tipId) {
      return;
    }
    const snappedTree: MoveTreeState = { ...tree, activeNodeId: tipId };
    const tipBoard = getBoardStateAtNode(
      snappedTree,
      tipId,
      sessionStartRef.current.pieces,
      sessionStartRef.current.turn,
    );
    studyMoveTreeRef.current = snappedTree;
    boardStateRef.current = { pieces: tipBoard.pieces, turn: tipBoard.turn };
    applyStudyMoveTree(snappedTree, undefined, undefined);
    setSelectedPieceId(null);
  }, [applyStudyMoveTree, setHintArrow, setSelectedPieceId]);

  /**
   * Atomic mode switch between Observe and AutoPlay:
   * - Enforces explicit first-time risk acceptance (never silently auto-accepts).
   * - Confirms session BEFORE SetMode(AutoPlay) to avoid spurious warning/flicker.
   * - Snaps detached Study board back to the live external tip.
   * - Reconciles live vision (non-destructive history-preserving) so the tracker FEN &
   *   side-to-move are verified against the screen immediately after switching.
   */
  const switchMode = useCallback(
    async (
      targetMode: LinkMode,
      options?: { acceptRisk?: boolean },
    ): Promise<LinkModeSwitchResult> => {
      const normalized: LinkMode = targetMode === 'auto_play' ? 'auto_play' : 'observe';
      if (modeSwitchingRef.current) return 'failed';
      if (activeRef.current && uiModeRef.current === normalized) {
        snapToLiveTip();
        return 'ok';
      }
      if (
        normalized === 'auto_play' &&
        configRef.current.autoplayRiskAck?.status === 'none' &&
        !options?.acceptRisk
      ) {
        return 'needs_risk_ack';
      }
      modeSwitchingRef.current = true;
      setModeSwitching(true);
      setHintArrow?.(null);
      try {
        const wasActive = activeRef.current;
        const wasPaused = uiStateRef.current.sessionState === 'paused';
        const neededResync =
          Boolean(uiStateRef.current.resyncPrompt) ||
          uiStateRef.current.sessionState === 'reacquiring';

        if (normalized === 'observe') {
          const updated = await linkSetMode('observe');
          setConfig(updated);
          configRef.current = updated;
          if (wasActive) {
            setIsAnalyzing?.(resolveEffectiveStudyAnalysis(updated, 'observe'));
            snapToLiveTip();
            if (neededResync) {
              const { orientationMode, ourSideChoice } = orientationPrefRef.current;
              const orient = orientationMode === 'auto' ? null : orientationMode;
              const side = ourSideChoice === 'auto' ? undefined : ourSideChoice;
              try {
                await linkResyncVision(side, orient, false);
              } catch {
                // Non-fatal: Observe will continue tracking on next clean frame.
              }
            }
          }
          setStatusMessage('已切换为观棋模式');
          return 'ok';
        }

        // Switching to AutoPlay: accept risk (when explicitly confirmed) & confirm session
        // BEFORE SetMode so backend never rejects SetMode with a transient warning.
        if (configRef.current.autoplayRiskAck?.status === 'none' || options?.acceptRisk) {
          const riskUpdated = await linkAcceptAutoplayRisk();
          setConfig(riskUpdated);
          configRef.current = riskUpdated;
        }

        if (wasActive) {
          await linkConfirmAutoplaySession(true);
          dispatch({ type: 'set_autoplay_confirmed', confirmed: true });
        }
        const updated = await linkSetMode('auto_play');
        setConfig(updated);
        configRef.current = updated;

        if (wasActive) {
          setIsAnalyzing?.(resolveEffectiveStudyAnalysis(updated, 'auto_play'));
          snapToLiveTip();
          const { orientationMode, ourSideChoice } = orientationPrefRef.current;
          const orient = orientationMode === 'auto' ? null : orientationMode;
          const side = ourSideChoice === 'auto' ? undefined : ourSideChoice;
          let reconciled = false;
          try {
            await linkResyncVision(side, orient, false);
            reconciled = true;
            if (wasPaused) {
              await linkResume();
            }
          } catch {
            if (wasPaused) {
              try {
                await linkResume();
              } catch {
                /* ignore */
              }
            }
          }
          setStatusMessage(
            reconciled ? '已切换为自动走棋并同步当前局面' : '已切换为自动走棋',
          );
        } else {
          setStatusMessage('已选择自动走棋模式');
        }
        return 'ok';
      } catch (e) {
        setStatusMessage(
          `切换${normalized === 'auto_play' ? '自动走棋' : '观棋'}失败：${String(e)}`,
        );
        return 'failed';
      } finally {
        modeSwitchingRef.current = false;
        setModeSwitching(false);
      }
    },
    [setHintArrow, setIsAnalyzing, setStatusMessage, snapToLiveTip],
  );

  const resumeDrain = useCallback(() => {
    setDrainPaused(false);
  }, []);

  const liveTipPly = studyMoveTree.nodes[liveTipNodeId]?.ply ?? 0;
  const sideToggleInFlightRef = useRef(false);
  const toggleSideToMove = useCallback(async () => {
    if (sideToggleInFlightRef.current || resyncingRef.current) return;
    const fen = uiState.lastFen?.trim();
    if (!uiState.active || !fen) return;
    const parts = fen.split(/\s+/);
    if (parts.length < 2 || (parts[1] !== 'w' && parts[1] !== 'b')) return;
    const nextSide = parts[1] === 'w' ? 'b' : 'w';
    parts[1] = nextSide;
    const nextFen = parts.join(' ');
    sideToggleInFlightRef.current = true;
    try {
      await linkResyncFen(
        nextFen,
        uiState.ourSide ?? undefined,
        uiState.lastOrientation ?? undefined,
      );
      setStatusMessage(
        nextSide === 'w' ? '已切换为当前红方走棋' : '已切换为当前黑方走棋',
      );
    } catch (e) {
      setStatusMessage(`切换走子方失败：${String(e)}`);
    } finally {
      sideToggleInFlightRef.current = false;
    }
  }, [uiState.active, uiState.lastFen, uiState.ourSide, uiState.lastOrientation, setStatusMessage]);

  const ourSideToggleInFlightRef = useRef(false);
  const toggleOurSide = useCallback(async () => {
    if (ourSideToggleInFlightRef.current || resyncingRef.current || !uiStateRef.current.active) {
      return;
    }
    const curState = uiStateRef.current;
    const currentSide: 'red' | 'black' =
      curState.ourSide ?? (curState.lastOrientation === 'black_bottom' ? 'black' : 'red');
    const nextSide: 'red' | 'black' = currentSide === 'red' ? 'black' : 'red';
    const orient =
      orientationPrefRef.current.orientationMode === 'auto'
        ? null
        : orientationPrefRef.current.orientationMode;
    ourSideToggleInFlightRef.current = true;
    try {
      await linkSetOrientation(orient, nextSide);
      orientationPrefRef.current.ourSideChoice = nextSide;
      dispatch({ type: 'set_orientation_pref', ourSideChoice: nextSide });
      setStatusMessage(nextSide === 'red' ? '已切换为我方执红' : '已切换为我方执黑');
    } catch (e) {
      setStatusMessage(`切换我方执色失败：${String(e)}`);
    } finally {
      ourSideToggleInFlightRef.current = false;
    }
  }, [setStatusMessage]);

  const windowWakeInFlightRef = useRef(false);
  const activateTargetWindow = useCallback(
    async (options?: { resumeAfter?: boolean }): Promise<boolean> => {
      if (windowWakeInFlightRef.current || resyncingRef.current) return true;
      const wid = uiState.targetWindowId;
      if (!uiState.active || wid == null) return false;
      windowWakeInFlightRef.current = true;
      try {
        await linkActivateTargetWindow(wid);
        if (!options?.resumeAfter) return true;
        // Brief settle so OS window manager raises the target window before resume captures.
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 180);
        });
        if (!activeRef.current) return false;
        return await resumeSession();
      } catch (e) {
        setStatusMessage(`切回目标窗口失败：${String(e)}`);
        return false;
      } finally {
        windowWakeInFlightRef.current = false;
      }
    },
    [uiState.active, uiState.targetWindowId, resumeSession, setStatusMessage],
  );

  const dismissGameOverSuggestion = useCallback(() => {
    dispatch({ type: 'dismiss_game_over_suggestion' });
  }, []);

  const isDetachedFromLive =
    uiState.active &&
    liveTipNodeId !== MOVE_TREE_ROOT_ID &&
    studyMoveTree.activeNodeId !== liveTipNodeId;

  return useMemo(
    () => ({
      uiState,
      config,
      resyncing,
      modeSwitching,
      drainPaused,
      liveTipNodeId,
      liveTipPly,
      isDetachedFromLive,
      resumeDrain,
      snapToLiveTip,
      startSession,
      stopSession,
      pauseSession,
      resumeSession,
      resyncSession,
      toggleSideToMove,
      toggleOurSide,
      activateTargetWindow,
      setOrientationPref,
      updateConfig,
      changeMode,
      switchMode,
      acceptAutoplayRisk,
      confirmAutoplaySession,
      dismissGameOverSuggestion,
    }),
    [
      uiState,
      config,
      resyncing,
      modeSwitching,
      drainPaused,
      liveTipNodeId,
      liveTipPly,
      isDetachedFromLive,
      resumeDrain,
      snapToLiveTip,
      startSession,
      stopSession,
      pauseSession,
      resumeSession,
      resyncSession,
      toggleSideToMove,
      toggleOurSide,
      activateTargetWindow,
      setOrientationPref,
      updateConfig,
      changeMode,
      switchMode,
      acceptAutoplayRisk,
      confirmAutoplaySession,
      dismissGameOverSuggestion,
    ],
  );
}
