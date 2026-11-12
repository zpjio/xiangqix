import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Board,
  pvToArrow,
  type MoveAnim,
  type SquareRef,
} from "./components/Board";
import {
  BoardNav,
  REVIEW_SPEED_CYCLE,
  REVIEW_SPEED_LABEL,
  REVIEW_SPEED_MS,
  type ReviewSpeed,
} from "./components/BoardNav";
import {
  CommandPalette,
  type PaletteAction,
} from "./components/CommandPalette";
import {
  EnginePanel,
  useMockAnalysis,
  type MultiPvLine,
  type ThinkMode,
} from "./components/EnginePanel";
import { EvalBar } from "./components/EvalBar";
import { EvalGraph } from "./components/EvalGraph";
import { GameReviewPanel } from "./components/GameReviewPanel";
import { MoveList, type MoveEntry } from "./components/MoveList";
import type { ConnectActiveInfo } from "./components/ConnectPanel";
import { EngineOnboard } from "./components/EngineOnboard";
import {
  EngineSettings,
  type SettingsTab,
} from "./components/EngineSettings";
import { ImageBoardDialog } from "./components/ImageBoardDialog";
import {
  GameLibraryDialog,
  type GameLibraryScope,
} from "./components/GameLibraryDialog";
import {
  GameInfoDialog,
  gameInfoFromHeaders,
  headersFromGameInfo,
} from "./components/GameInfoDialog";
import {
  NewGameDialog,
  type NewGameMode,
  type NewGamePlayOpts,
} from "./components/NewGameDialog";
import { SetupTray } from "./components/SetupTray";
import {
  analyzeFen,
  analyzeFenStream,
  applyMoveFen,
  cloudQuery,
  exportPgn,
  gamesImportPgnFile,
  gamesSavePgnText,
  gamesSetPinned,
  gamesUpsert,
  getEngineConfig,
  getEngineInstallStatus,
  installRecommendedEngine,
  isTauriRuntime,
  legalMoves,
  listEngineOptions,
  onEngineBestmove,
  onEngineInfo,
  onEngineInstallProgress,
  openPikafishReleasePage,
  parsePgn,
  bytesToBase64,
  connectClassifyImage,
  pickEngineBinary,
  pickEvalFile,
  probeEngine,
  replayToPly,
  setEngineConfig,
  setEngineOption,
  startEngine,
  stopEngine,
  type EngineOptionDto,
  type GameRecord,
} from "./engineBridge";
import {
  cancelEngineQuietly,
  emptyRuntime,
  mockScorePosition,
  parseReviewJson,
  runGameReview,
  runtimeFromSnapshot,
  scoreWithEngine,
  serializeReview,
  snapshotFromRuntime,
  type GameReviewProfile,
  type GameReviewRuntime,
} from "./gameReview";
import {
  analyzeOptsForDifficulty,
  difficultyById,
  resolveHumanSide,
  takebackPlyCount,
  type PlayDifficultyId,
  type PlayHumanSideChoice,
  type PlayState,
} from "./playVsEngine";
import {
  FILES,
  KINGS_ONLY_FEN,
  RANKS,
  START_FEN,
  boardToFen,
  cloneBoard,
  parseFen,
  pieceLabel,
  pieceSide,
  squareToUci,
  type BoardGrid,
  type PieceChar,
  type Side,
} from "./fen";
import {
  playMoveSound,
  setMoveSoundEnabled,
  unlockMoveSounds,
} from "./moveSound";
import { formatChineseMove } from "./notation";
import {
  applyUiScale,
  loadPrefs,
  savePrefs,
  type UiScale,
} from "./prefs";
import {
  localOutcome,
  setupPlacementCheck,
  validateSetupPosition,
} from "./rules";
import "./App.css";

const IS_TAURI = isTauriRuntime();

/** Status-bar label: basename only, not a full engine= path. */
function shortEngineLabel(raw: string): string {
  const path = raw.replace(/^engine=/i, "").trim();
  const base = path.split(/[/\\]/).filter(Boolean).pop();
  return base && base.length > 0 ? base : path;
}
/** Keep in sync with `--xq-move-ms` in App.css. */
const MOVE_ANIM_MS = 200;
/** Large-step review jump (PageUp / PageDown). */
const REVIEW_JUMP_PLIES = 10;

function findKing(board: BoardGrid, side: Side): SquareRef | null {
  const target: PieceChar = side === "red" ? "K" : "k";
  for (let rank = 0; rank < RANKS; rank++) {
    for (let file = 0; file < FILES; file++) {
      if (board[rank][file] === target) return { file, rank };
    }
  }
  return null;
}

type GameState = {
  board: BoardGrid;
  side: Side;
  /** Full mainline from startFen (never truncated on ply scrub). */
  moves: MoveEntry[];
  /** Viewing ply; board shows position after this many moves. */
  viewPly: number;
  startFen: string;
  lastMove: { from: SquareRef; to: SquareRef } | null;
  /** PGN-XQ headers for export / library (Red, Black, Event, …). */
  headers: Record<string, string>;
  result: string;
  /** Bound history/library row when opened or saved; null = unsaved session. */
  storeId: number | null;
  storeSource: "history" | "library" | null;
  /** Favorited in local store (survives history prune). */
  pinned: boolean;
};

/** Sandbox line forked from mainline (推演). */
type ExploreState = {
  rootFen: string;
  rootPly: number;
  moves: MoveEntry[];
  viewPly: number;
  board: BoardGrid;
  side: Side;
  lastMove: { from: SquareRef; to: SquareRef } | null;
};

function initialState(): GameState {
  const { board, side } = parseFen(START_FEN);
  return {
    board,
    side,
    moves: [],
    viewPly: 0,
    startFen: START_FEN,
    lastMove: null,
    headers: {},
    result: "*",
    storeId: null,
    storeSource: null,
    pinned: false,
  };
}

function headersFromRecord(g: GameRecord): Record<string, string> {
  const h: Record<string, string> = { ...(g.headers ?? {}) };
  if (g.event) h.Event = g.event;
  if (g.date) h.Date = g.date;
  if (g.red) h.Red = g.red;
  if (g.black) h.Black = g.black;
  if (g.startFen && g.startFen !== START_FEN) h.FEN = g.startFen;
  else delete h.FEN;
  if (g.result) h.Result = g.result;
  return h;
}

function gameSummary(
  headers: Record<string, string>,
  result: string,
  pinned = false,
): string {
  const red = headers.Red || "红方";
  const black = headers.Black || "黑方";
  const bits = [
    pinned ? "★" : null,
    `${red} vs ${black}`,
    result || "*",
    headers.Event || null,
  ].filter(Boolean);
  return bits.join(" · ");
}

function uciToSq(uci: string): SquareRef | null {
  if (uci.length < 2) return null;
  const file = uci.charCodeAt(0) - 97;
  const rank = Number(uci[1]);
  if (file < 0 || file > 8 || Number.isNaN(rank)) return null;
  return { file, rank };
}

function lastMoveFromUci(uci: string | undefined): {
  from: SquareRef;
  to: SquareRef;
} | null {
  if (!uci || uci.length < 4) return null;
  const from = uciToSq(uci.slice(0, 2));
  const to = uciToSq(uci.slice(2, 4));
  if (!from || !to) return null;
  return { from, to };
}

/** Attach Chinese notation (`san`) to each UCI ply from `startFen`. */
function annotateMoves(startFen: string, ucis: string[]): MoveEntry[] {
  let fen = startFen;
  const out: MoveEntry[] = [];
  for (let i = 0; i < ucis.length; i++) {
    const uci = ucis[i]!;
    let san = uci;
    try {
      const { board } = parseFen(fen);
      san = formatChineseMove(board, uci);
    } catch {
      /* keep uci */
    }
    out.push({ ply: i + 1, uci, san });
    const next = localApplyUnchecked(fen, uci);
    if (!next) break;
    fen = next;
  }
  return out;
}

/** Apply UCI without re-checking legality (for replaying known lines). */
function localApplyUnchecked(fen: string, uci: string): string | null {
  try {
    const { board, side } = parseFen(fen);
    if (uci.length < 4) return null;
    const from = uciToSq(uci.slice(0, 2));
    const to = uciToSq(uci.slice(2, 4));
    if (!from || !to) return null;
    const piece = board[from.rank][from.file];
    if (!piece) return null;
    const next = board.map((row) => [...row]) as BoardGrid;
    next[from.rank][from.file] = null;
    next[to.rank][to.file] = piece;
    return boardToFen(next, side === "red" ? "black" : "red");
  } catch {
    return null;
  }
}

function statusForOutcome(
  moveLabel: string,
  fenAfter: string,
): { text: string; sound: "move" | "capture" | "check" | "mate" | null } {
  const outcome = localOutcome(fenAfter);
  if (outcome.kind === "checkmate") {
    return {
      text: `将死 · ${outcome.winner === "red" ? "红" : "黑"}方胜 · ${moveLabel}`,
      sound: "mate",
    };
  }
  if (outcome.kind === "stalemate") {
    return {
      text: `困毙 · 对方无子可动 · ${moveLabel}`,
      sound: "mate",
    };
  }
  if (outcome.check) {
    return { text: `将军 · ${moveLabel}`, sound: "check" };
  }
  return { text: moveLabel, sound: null };
}

function App() {
  const initialPrefs = useMemo(() => loadPrefs(), []);
  const [game, setGame] = useState<GameState>(initialState);
  const [selected, setSelected] = useState<SquareRef | null>(null);
  const [hints, setHints] = useState<SquareRef[]>([]);
  const [analyzing, setAnalyzing] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [status, setStatus] = useState("就绪");
  const [useRealEngine, setUseRealEngine] = useState(false);
  const [liveLines, setLiveLines] = useState<MultiPvLine[]>([]);
  const [multipv, setMultipv] = useState(initialPrefs.multipv);
  const [thinkMode, setThinkMode] = useState<ThinkMode>(initialPrefs.thinkMode);
  const [thinktimeSec, setThinktimeSec] = useState(initialPrefs.thinktimeSec);
  const [thinkdepth, setThinkdepth] = useState(initialPrefs.thinkdepth);
  const [ponder, setPonder] = useState(initialPrefs.ponder);
  const [flipped, setFlipped] = useState(initialPrefs.flipped);
  const [enginePath, setEnginePath] = useState(initialPrefs.enginePath);
  const [engineWorkDir, setEngineWorkDir] = useState(initialPrefs.engineWorkDir);
  const [evalFile, setEvalFile] = useState(initialPrefs.evalFile);
  const [threads, setThreads] = useState(initialPrefs.threads);
  const [hashMb, setHashMb] = useState(initialPrefs.hashMb);
  const [rememberFen, setRememberFen] = useState(initialPrefs.rememberFen);
  const [uiScale, setUiScale] = useState<UiScale>(initialPrefs.uiScale);
  const [soundEnabled, setSoundEnabled] = useState(initialPrefs.soundEnabled);
  const [sidebarOpen, setSidebarOpen] = useState(initialPrefs.sidebarOpen);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("engine");
  const [checkUpdateNonce, setCheckUpdateNonce] = useState(0);
  const [pgnPasteOpen, setPgnPasteOpen] = useState(false);
  const [pgnPaste, setPgnPaste] = useState("");
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryScope, setLibraryScope] =
    useState<GameLibraryScope>("history");
  const [gameInfoOpen, setGameInfoOpen] = useState(false);
  const [fenEditOpen, setFenEditOpen] = useState(false);
  const [imageBoardOpen, setImageBoardOpen] = useState(false);
  const [editMenuOpen, setEditMenuOpen] = useState(false);
  const [fenDraft, setFenDraft] = useState(START_FEN);
  const [cloudText, setCloudText] = useState("");
  const [engineOptions, setEngineOptions] = useState<EngineOptionDto[]>([]);
  const [rejectSq, setRejectSq] = useState<SquareRef | null>(null);
  const [moveAnim, setMoveAnim] = useState<MoveAnim | null>(null);
  const [onboardOpen, setOnboardOpen] = useState(false);
  const [installBusy, setInstallBusy] = useState(false);
  const [installProgressText, setInstallProgressText] = useState("");
  const [installProgressPct, setInstallProgressPct] = useState<number | null>(
    null,
  );
  const [installError, setInstallError] = useState<string | null>(null);
  const [mateBanner, setMateBanner] = useState<string | null>(null);
  const [connectActive, setConnectActive] = useState<ConnectActiveInfo>({
    running: false,
    mode: "spectate",
  });
  const [explore, setExplore] = useState<ExploreState | null>(null);
  const resettingRef = useRef(false);
  const [play, setPlay] = useState<PlayState | null>(null);
  /** Free-placement setup mode (摆子); mutually exclusive with explore/play. */
  const [setup, setSetup] = useState<{
    hand: PieceChar | null;
    /** Board square the hand was lifted from; null if from inventory. */
    handFrom: SquareRef | null;
    sideToMove: Side;
    /** Snapshot to restore on 取消. */
    restore: GameState;
  } | null>(null);
  const [newGameOpen, setNewGameOpen] = useState(false);
  const [newGameInitialMode, setNewGameInitialMode] =
    useState<NewGameMode>("analysis");
  const [playHumanSidePref, setPlayHumanSidePref] =
    useState<PlayHumanSideChoice>(initialPrefs.playHumanSide);
  const [playDifficultyPref, setPlayDifficultyPref] =
    useState<PlayDifficultyId>(initialPrefs.playDifficulty);
  const [playPeekPref, setPlayPeekPref] = useState(
    initialPrefs.playPeekAnalysis,
  );
  const [reviewPlaying, setReviewPlaying] = useState(false);
  const [reviewSpeed, setReviewSpeed] = useState<ReviewSpeed>(
    initialPrefs.reviewSpeed,
  );
  const [gameReviewProfile, setGameReviewProfile] =
    useState<GameReviewProfile>(initialPrefs.gameReviewProfile);
  const [gameReview, setGameReview] = useState<GameReviewRuntime>(() =>
    emptyRuntime(),
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fenRef = useRef(START_FEN);
  const analyzingRef = useRef(false);
  const reviewPlayingRef = useRef(false);
  /** Bumped on every pause/stop so in-flight auto selectPly is ignored. */
  const reviewGenRef = useRef(0);
  /** Bumped to cancel in-flight whole-game analysis. */
  const gameReviewGenRef = useRef(0);
  const gameReviewRef = useRef(gameReview);
  const selectPlyRef = useRef<(ply: number) => Promise<void>>(async () => undefined);
  const gameRef = useRef(game);
  const exploreRef = useRef<ExploreState | null>(null);
  const playRef = useRef<PlayState | null>(null);
  const moveAnimTimer = useRef<number | null>(null);
  const rejectTimer = useRef<number | null>(null);
  const spectateDebounce = useRef<number | null>(null);
  const spectateActiveRef = useRef(false);
  const linesRef = useRef<MultiPvLine[]>([]);
  gameRef.current = game;
  exploreRef.current = explore;
  playRef.current = play;
  gameReviewRef.current = gameReview;
  spectateActiveRef.current =
    connectActive.running && connectActive.mode === "spectate";

  useEffect(() => {
    applyUiScale(uiScale);
  }, [uiScale]);

  useEffect(() => {
    setMoveSoundEnabled(soundEnabled);
  }, [soundEnabled]);

  useEffect(() => {
    savePrefs({
      multipv,
      thinkMode,
      thinktimeSec,
      thinkdepth,
      ponder,
      flipped,
      enginePath,
      engineWorkDir,
      evalFile,
      threads,
      hashMb,
      rememberFen,
      lastFen: rememberFen ? fenRef.current : "",
      uiScale,
      sidebarOpen,
      soundEnabled,
      playHumanSide: playHumanSidePref,
      playDifficulty: playDifficultyPref,
      playPeekAnalysis: playPeekPref,
      reviewSpeed,
      gameReviewProfile,
    });
  }, [
    multipv,
    thinkMode,
    thinktimeSec,
    thinkdepth,
    ponder,
    flipped,
    enginePath,
    engineWorkDir,
    evalFile,
    threads,
    hashMb,
    rememberFen,
    uiScale,
    sidebarOpen,
    soundEnabled,
    playHumanSidePref,
    playDifficultyPref,
    playPeekPref,
    reviewSpeed,
    gameReviewProfile,
  ]);

  const allowMock = !IS_TAURI;
  const mockLines = useMockAnalysis(analyzing && !useRealEngine && allowMock);
  const lines = useRealEngine ? liveLines : mockLines;
  linesRef.current = lines;

  const displayBoard = explore?.board ?? game.board;
  const displaySide = explore?.side ?? game.side;
  const displayLastMove = explore?.lastMove ?? game.lastMove;
  const displayMoves = explore?.moves ?? game.moves;
  const displayViewPly = explore?.viewPly ?? game.viewPly;

  const fen = useMemo(
    () => boardToFen(displayBoard, displaySide),
    [displayBoard, displaySide],
  );

  const checkSq = useMemo(() => {
    const outcome = localOutcome(fen);
    const inCheck =
      (outcome.kind === "ongoing" && outcome.check) ||
      outcome.kind === "checkmate";
    if (!inCheck) return null;
    return findKing(displayBoard, displaySide);
  }, [fen, displayBoard, displaySide]);

  const spectateLocked =
    connectActive.running && connectActive.mode === "spectate";

  useEffect(() => {
    fenRef.current = fen;
    if (rememberFen) {
      savePrefs({
        multipv,
        thinkMode,
        thinktimeSec,
        thinkdepth,
        ponder,
        flipped,
        enginePath,
        engineWorkDir,
        evalFile,
        threads,
        hashMb,
        rememberFen,
        lastFen: fen,
        uiScale,
        sidebarOpen,
        soundEnabled,
        playHumanSide: playHumanSidePref,
        playDifficulty: playDifficultyPref,
        playPeekAnalysis: playPeekPref,
        reviewSpeed,
        gameReviewProfile,
      });
    }
  }, [
    fen,
    rememberFen,
    multipv,
    thinkMode,
    thinktimeSec,
    thinkdepth,
    ponder,
    flipped,
    enginePath,
    engineWorkDir,
    evalFile,
    threads,
    hashMb,
    gameReviewProfile,
    uiScale,
    sidebarOpen,
    soundEnabled,
    playHumanSidePref,
    playDifficultyPref,
    playPeekPref,
    reviewSpeed,
  ]);

  useEffect(() => {
    analyzingRef.current = analyzing;
  }, [analyzing]);

  useEffect(() => {
    reviewPlayingRef.current = reviewPlaying;
  }, [reviewPlaying]);

  const showPlayEngineUi = !play || play.peekAnalysis;

  const arrows = useMemo(() => {
    if (!showPlayEngineUi) return [];
    return lines
      .map((l, i) => pvToArrow(l.pv, i))
      .filter((a): a is NonNullable<typeof a> => !!a);
  }, [lines, showPlayEngineUi]);

  /** MultiPV 1 UCI score for the board eval bar (null when no lines). */
  const liveEvalCp = useMemo(() => {
    if (!showPlayEngineUi || lines.length === 0) return null;
    const primary =
      lines.find((l) => l.multipv === 1) ??
      [...lines].sort((a, b) => a.multipv - b.multipv)[0];
    return primary?.scoreCp ?? null;
  }, [lines, showPlayEngineUi]);

  /** Prefer whole-game review eval while scrubbing a reviewed game. */
  const mainEvalCp = useMemo(() => {
    const ev = gameReview.evals[displayViewPly];
    if (
      (gameReview.status === "done" || gameReview.status === "running") &&
      ev
    ) {
      // Stored scoreCp is side-to-move relative at that ply.
      return ev.scoreCp;
    }
    return liveEvalCp;
  }, [displayViewPly, gameReview.evals, gameReview.status, liveEvalCp]);

  const qualityByPly = useMemo(() => {
    const map: Record<number, string> = {};
    for (const a of gameReview.annotations) {
      map[a.ply] = a.quality;
    }
    return map;
  }, [gameReview.annotations]);

  const clearGameReview = useCallback(() => {
    gameReviewGenRef.current += 1;
    const next = emptyRuntime(gameReviewGenRef.current);
    gameReviewRef.current = next;
    setGameReview(next);
  }, []);

  /** Session wins: done review → JSON; otherwise "" clears stale DB review_json. */
  const reviewJsonForSave = useCallback((): string => {
    const snap = snapshotFromRuntime(gameReviewRef.current);
    return snap ? serializeReview(snap) : "";
  }, []);

  useEffect(() => {
    setFenDraft(fen);
  }, [fen]);

  useEffect(() => {
    return () => {
      if (moveAnimTimer.current != null) window.clearTimeout(moveAnimTimer.current);
      if (rejectTimer.current != null) window.clearTimeout(rejectTimer.current);
    };
  }, []);

  useEffect(() => {
    void (async () => {
      if (initialPrefs.rememberFen && initialPrefs.lastFen) {
        try {
          const { board, side } = parseFen(initialPrefs.lastFen.trim());
          setGame({
            board,
            side,
            moves: [],
            viewPly: 0,
            startFen: initialPrefs.lastFen.trim(),
            lastMove: null,
            headers: {},
            result: "*",
            storeId: null,
            storeSource: null,
            pinned: false,
          });
        } catch {
          /* ignore */
        }
      }
      if (IS_TAURI && initialPrefs.enginePath) {
        try {
          await setEngineConfig({
            path: initialPrefs.enginePath,
            workingDir: initialPrefs.engineWorkDir || undefined,
            evalFile: initialPrefs.evalFile || undefined,
          });
        } catch {
          /* path may be stale */
        }
      } else if (IS_TAURI) {
        const installed = await getEngineInstallStatus();
        if (installed?.installed && installed.path) {
          try {
            await setEngineConfig({
              path: installed.path,
              evalFile: installed.evalFile || undefined,
            });
            setEnginePath(installed.path);
            if (installed.evalFile) setEvalFile(installed.evalFile);
          } catch {
            /* ignore */
          }
        }
      }
      const s = await probeEngine();
      if (s) {
        setUseRealEngine(true);
        setStatus(`引擎可用 · ${shortEngineLabel(s)}`);
        const cfg = await getEngineConfig();
        if (cfg?.resolved) setEnginePath((p) => p || cfg.resolved || "");
      } else if (IS_TAURI) {
        setUseRealEngine(false);
        setStatus("未配置引擎 · 可一键安装 Pikafish");
        setOnboardOpen(true);
      } else {
        setUseRealEngine(false);
        setStatus("预览模式 · 浏览器无引擎（模拟多变）");
      }
    })();
  }, [initialPrefs]);

  useEffect(() => {
    let unInfo: (() => void) | undefined;
    let unBm: (() => void) | undefined;
    void (async () => {
      unInfo = await onEngineInfo(({ lines: next }) => {
        setLiveLines(next);
      });
      unBm = await onEngineBestmove(({ bestmove }) => {
        let label = bestmove;
        try {
          const { board } = parseFen(fenRef.current);
          label = formatChineseMove(board, bestmove);
        } catch {
          /* keep uci */
        }
        setStatus(`推荐着法 ${label}`);
        setAnalyzing(false);
      });
    })();
    return () => {
      unInfo?.();
      unBm?.();
    };
  }, []);

  const openSettings = useCallback((tab: SettingsTab = "engine") => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);

  const playMoveAnim = useCallback(
    (
      from: SquareRef,
      to: SquareRef,
      piece: PieceChar,
      captured: PieceChar | null = null,
    ) => {
      if (moveAnimTimer.current != null) {
        window.clearTimeout(moveAnimTimer.current);
      }
      setMoveAnim({ from, to, piece, captured });
      moveAnimTimer.current = window.setTimeout(() => {
        setMoveAnim(null);
        moveAnimTimer.current = null;
      }, MOVE_ANIM_MS);
    },
    [],
  );

  const flashReject = useCallback((sq: SquareRef) => {
    if (rejectTimer.current != null) window.clearTimeout(rejectTimer.current);
    setRejectSq(sq);
    rejectTimer.current = window.setTimeout(() => {
      setRejectSq(null);
      rejectTimer.current = null;
    }, 120);
  }, []);

  const loadFen = useCallback((text: string) => {
    try {
      const { board, side } = parseFen(text.trim());
      reviewPlayingRef.current = false;
      reviewGenRef.current += 1;
      setReviewPlaying(false);
      clearGameReview();
      setExplore(null);
      playRef.current = null;
      setPlay(null);
      setSetup(null);
      setGame({
        board,
        side,
        moves: [],
        viewPly: 0,
        startFen: text.trim(),
        lastMove: null,
        headers: text.trim() !== START_FEN ? { FEN: text.trim() } : {},
        result: "*",
        storeId: null,
        storeSource: null,
        pinned: false,
      });
      setSelected(null);
      setHints([]);
      setLiveLines([]);
      setMoveAnim(null);
      setMateBanner(null);
      setStatus("已载入局面");
    } catch (e) {
      setStatus(`局面无效：${String(e)}`);
    }
  }, [clearGameReview]);

  const enterSetupKingsOnly = useCallback(() => {
    if (connectActive.running) {
      setStatus("连线运行中 · 请先停止连线再摆子");
      return;
    }
    reviewPlayingRef.current = false;
    reviewGenRef.current += 1;
    setReviewPlaying(false);
    clearGameReview();
    exploreRef.current = null;
    setExplore(null);
    playRef.current = null;
    setPlay(null);
    void stopEngine();
    setAnalyzing(false);
    setLiveLines([]);
    const restore: GameState = {
      ...gameRef.current,
      board: cloneBoard(gameRef.current.board),
      moves: gameRef.current.moves.map((m) => ({ ...m })),
      headers: { ...gameRef.current.headers },
      lastMove: gameRef.current.lastMove
        ? {
            from: { ...gameRef.current.lastMove.from },
            to: { ...gameRef.current.lastMove.to },
          }
        : null,
    };
    const { board, side } = parseFen(KINGS_ONLY_FEN);
    setGame({
      board,
      side,
      moves: [],
      viewPly: 0,
      startFen: KINGS_ONLY_FEN,
      lastMove: null,
      headers: { FEN: KINGS_ONLY_FEN },
      result: "*",
      storeId: null,
      storeSource: null,
      pinned: false,
    });
    setSetup({
      hand: null,
      handFrom: null,
      sideToMove: "red",
      restore,
    });
    setSelected(null);
    setHints([]);
    setMoveAnim(null);
    setMateBanner(null);
    setStatus("摆子模式 · 点右侧棋子放置；点盘上子可收回重摆");
  }, [clearGameReview, connectActive.running]);

  const cancelSetup = useCallback(() => {
    const snap = setup?.restore;
    if (snap) {
      setGame({
        ...snap,
        board: cloneBoard(snap.board),
        moves: snap.moves.map((m) => ({ ...m })),
        headers: { ...snap.headers },
        lastMove: snap.lastMove
          ? { from: { ...snap.lastMove.from }, to: { ...snap.lastMove.to } }
          : null,
      });
    }
    setSetup(null);
    setSelected(null);
    setHints([]);
    setStatus("已取消摆子");
  }, [setup]);

  const completeSetup = useCallback(() => {
    if (!setup) return;
    // Put held piece back before validating.
    let board = cloneBoard(game.board);
    if (setup.hand && setup.handFrom) {
      board[setup.handFrom.rank][setup.handFrom.file] = setup.hand;
    } else if (setup.hand) {
      setStatus("请先落下手中棋子再完成");
      return;
    }
    const fen = boardToFen(board, setup.sideToMove);
    const check = validateSetupPosition(fen);
    if (!check.ok) {
      setStatus(`无法完成摆子：${check.reason}`);
      return;
    }
    const parsed = parseFen(fen);
    setGame({
      board: parsed.board,
      side: parsed.side,
      moves: [],
      viewPly: 0,
      startFen: fen,
      lastMove: null,
      headers: fen !== START_FEN ? { FEN: fen } : {},
      result: "*",
      storeId: null,
      storeSource: null,
      pinned: false,
    });
    setSetup(null);
    setSelected(null);
    setHints([]);
    setStatus("摆子完成 · 可开始分析");
  }, [game.board, setup]);

  const clearSetupBoard = useCallback(() => {
    const { board } = parseFen(KINGS_ONLY_FEN);
    const side = setup?.sideToMove ?? "red";
    setGame((g) => ({
      ...g,
      board,
      side,
      moves: [],
      viewPly: 0,
      lastMove: null,
    }));
    setSetup((s) =>
      s ? { ...s, hand: null, handFrom: null } : s,
    );
    setSelected(null);
    setHints([]);
    setStatus("已清空为仅将帅");
  }, [setup?.sideToMove]);

  const loadSetupStartPosition = useCallback(() => {
    const { board, side } = parseFen(START_FEN);
    setGame((g) => ({
      ...g,
      board,
      side,
      moves: [],
      viewPly: 0,
      lastMove: null,
      headers: {},
      result: "*",
    }));
    setSetup((s) =>
      s
        ? { ...s, hand: null, handFrom: null, sideToMove: side }
        : s,
    );
    setSelected(null);
    setHints([]);
    setStatus("已恢复初始棋盘");
  }, []);

  const importBoardImageClipboard = useCallback(async () => {
    if (!IS_TAURI) {
      setStatus("粘贴棋盘图需桌面端");
      return;
    }
    try {
      if (!navigator.clipboard?.read) {
        setStatus("当前环境无法读取剪贴板图片");
        return;
      }
      const items = await navigator.clipboard.read();
      let imageBase64: string | null = null;
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith("image/"));
        if (!type) continue;
        const blob = await item.getType(type);
        const buf = new Uint8Array(await blob.arrayBuffer());
        imageBase64 = bytesToBase64(buf);
        break;
      }
      if (!imageBase64) {
        setStatus("剪贴板中没有图片（请先复制棋盘截图）");
        return;
      }
      const result = await connectClassifyImage({
        imageBase64,
        platform: "custom",
        side: "w",
      });
      loadFen(result.fen);
      setStatus(
        `已从图片识别局面（${result.pieceCount} 子）· 本地模板匹配，未使用云端`,
      );
    } catch (e) {
      setStatus(`粘贴识别失败：${String(e)}`);
    }
  }, [loadFen]);

  const saveCurrentToHistory = useCallback(async (origin = "played") => {
    const g = gameRef.current;
    if (g.moves.length < 1) return false;
    const saved = await gamesUpsert({
      source: "history",
      origin,
      pinned: g.pinned,
      red: g.headers.Red ?? "",
      black: g.headers.Black ?? "",
      event: g.headers.Event ?? "",
      date: g.headers.Date ?? "",
      result: g.result || g.headers.Result || "*",
      startFen: g.startFen,
      movesUci: g.moves.map((m) => m.uci),
      headers: g.headers,
      reviewJson: reviewJsonForSave(),
    });
    return Boolean(saved);
  }, [reviewJsonForSave]);

  const saveCurrentGame = useCallback(async () => {
    const g = gameRef.current;
    if (g.moves.length < 1 && !g.storeId) {
      setStatus("当前无着法可保存");
      return false;
    }
    const source: "history" | "library" =
      g.storeSource === "history" || g.storeSource === "library"
        ? g.storeSource
        : "library";
    const saved = await gamesUpsert({
      id: g.storeId ?? undefined,
      source,
      origin: "played",
      pinned: g.pinned,
      red: g.headers.Red ?? "",
      black: g.headers.Black ?? "",
      event: g.headers.Event ?? "",
      date: g.headers.Date ?? "",
      result: g.result || g.headers.Result || "*",
      startFen: g.startFen,
      movesUci: g.moves.map((m) => m.uci),
      headers: g.headers,
      reviewJson: reviewJsonForSave(),
    });
    if (!saved) {
      setStatus("保存失败（需桌面端）");
      return false;
    }
    setGame((cur) => ({
      ...cur,
      storeId: saved.id,
      storeSource: source,
      pinned: saved.pinned,
    }));
    setStatus(
      g.storeId
        ? `已更新棋局 #${saved.id}`
        : `已保存到${source === "history" ? "历史" : "棋谱库"} #${saved.id}`,
    );
    return true;
  }, [reviewJsonForSave]);

  const saveAsLibrary = useCallback(async () => {
    const g = gameRef.current;
    if (g.moves.length < 1) {
      setStatus("当前无着法可另存");
      return false;
    }
    const saved = await gamesUpsert({
      source: "library",
      origin: "played",
      pinned: g.pinned,
      red: g.headers.Red ?? "",
      black: g.headers.Black ?? "",
      event: g.headers.Event ?? "",
      date: g.headers.Date ?? "",
      result: g.result || g.headers.Result || "*",
      startFen: g.startFen,
      movesUci: g.moves.map((m) => m.uci),
      headers: g.headers,
      reviewJson: reviewJsonForSave(),
    });
    if (!saved) {
      setStatus("另存失败（需桌面端）");
      return false;
    }
    setGame((cur) => ({
      ...cur,
      storeId: saved.id,
      storeSource: "library",
      pinned: saved.pinned,
    }));
    setStatus(`已另存到棋谱库 #${saved.id}`);
    return true;
  }, [reviewJsonForSave]);

  const toggleFavorite = useCallback(async () => {
    const g = gameRef.current;
    const wantPinned = !g.pinned;
    const storeId = g.storeId;
    const storeSource: "history" | "library" =
      g.storeSource === "history" || g.storeSource === "library"
        ? g.storeSource
        : "library";

    if (storeId == null) {
      if (g.moves.length < 1) {
        setStatus("请先走子或导入棋谱再收藏");
        return;
      }
      const saved = await gamesUpsert({
        source: storeSource,
        origin: "played",
        pinned: wantPinned,
        red: g.headers.Red ?? "",
        black: g.headers.Black ?? "",
        event: g.headers.Event ?? "",
        date: g.headers.Date ?? "",
        result: g.result || g.headers.Result || "*",
        startFen: g.startFen,
        movesUci: g.moves.map((m) => m.uci),
        headers: g.headers,
        reviewJson: reviewJsonForSave(),
      });
      if (!saved) {
        setStatus("收藏失败（需桌面端）");
        return;
      }
      setGame((cur) => ({
        ...cur,
        storeId: saved.id,
        storeSource,
        pinned: saved.pinned,
      }));
      setStatus(wantPinned ? `已收藏并保存 #${saved.id}` : "已取消收藏");
      return;
    }

    const next = await gamesSetPinned(storeId, wantPinned);
    if (!next) {
      setStatus("收藏失败（需桌面端）");
      return;
    }
    setGame((cur) => ({ ...cur, pinned: next.pinned }));
    setStatus(next.pinned ? "已收藏（历史淘汰时保留）" : "已取消收藏");
  }, [reviewJsonForSave]);

  const resetPosition = useCallback(() => {
    if (resettingRef.current) return;
    resettingRef.current = true;
    void (async () => {
      try {
        const snapshot = gameRef.current;
        if (snapshot.moves.length >= 1) {
          const saved = await gamesUpsert({
            source: "history",
            origin: "played",
            pinned: snapshot.pinned,
            red: snapshot.headers.Red ?? "",
            black: snapshot.headers.Black ?? "",
            event: snapshot.headers.Event ?? "",
            date: snapshot.headers.Date ?? "",
            result: snapshot.result || snapshot.headers.Result || "*",
            startFen: snapshot.startFen,
            movesUci: snapshot.moves.map((m) => m.uci),
            headers: snapshot.headers,
          });
          if (saved) setStatus("已保存到历史并新开一局");
          else setStatus("已新开一局（历史保存失败或非桌面端）");
        } else {
          setStatus("已新开一局");
        }
        reviewPlayingRef.current = false;
        reviewGenRef.current += 1;
        setReviewPlaying(false);
        clearGameReview();
        setGame(initialState());
        setExplore(null);
        playRef.current = null;
        setPlay(null);
        setSetup(null);
        setSelected(null);
        setHints([]);
        setAnalyzing(false);
        setLiveLines([]);
        setMoveAnim(null);
        setMateBanner(null);
        void stopEngine();
      } finally {
        resettingRef.current = false;
      }
    })();
  }, [clearGameReview]);

  const openNewGameDialog = useCallback((mode: NewGameMode = "analysis") => {
    reviewPlayingRef.current = false;
    reviewGenRef.current += 1;
    setReviewPlaying(false);
    setNewGameInitialMode(mode);
    setNewGameOpen(true);
  }, []);

  const applyMainlineMove = useCallback(
    async (
      fromFen: string,
      boardBefore: BoardGrid,
      uci: string,
      base: GameState,
      statusPrefix?: string,
    ): Promise<{ ok: boolean; fenAfter: string | null; mate: boolean }> => {
      const applied = await applyMoveFen(fromFen, uci);
      if (!applied) return { ok: false, fenAfter: null, mate: false };
      const san = formatChineseMove(boardBefore, uci);
      const { board: nextBoard, side: nextSide } = parseFen(applied);
      const from = uciToSq(uci.slice(0, 2));
      const to = uciToSq(uci.slice(2, 4));
      if (!from || !to) return { ok: false, fenAfter: null, mate: false };
      const movingPiece = boardBefore[from.rank][from.file] as PieceChar | null;
      const capturedPiece = boardBefore[to.rank][to.file] as PieceChar | null;
      const baseMoves = base.moves.slice(0, base.viewPly);
      const nextMoves = [
        ...baseMoves,
        { ply: baseMoves.length + 1, uci, san },
      ];
      clearGameReview();
      setGame({
        ...base,
        board: nextBoard,
        side: nextSide,
        moves: nextMoves,
        viewPly: nextMoves.length,
        startFen: base.startFen,
        lastMove: { from, to },
      });
      setSelected(null);
      setHints([]);
      if (!playRef.current?.peekAnalysis) setLiveLines([]);
      if (movingPiece) {
        playMoveAnim(from, to, movingPiece, capturedPiece);
      }
      const outcome = statusForOutcome(san, applied);
      const captured = !!capturedPiece;
      if (outcome.sound === "mate" || outcome.sound === "check") {
        playMoveSound(captured ? "capture" : "move");
        window.setTimeout(() => {
          if (outcome.sound) playMoveSound(outcome.sound);
        }, 90);
      } else {
        playMoveSound(captured ? "capture" : "move");
      }
      const text = statusPrefix
        ? `${statusPrefix}${outcome.text}`
        : outcome.text;
      setStatus(text);
      const mate = outcome.sound === "mate";
      if (mate) setMateBanner(text);
      return { ok: true, fenAfter: applied, mate };
    },
    [clearGameReview, playMoveAnim],
  );

  const exitPlay = useCallback((message = "已退出人机对弈") => {
    const p = playRef.current;
    if (p) {
      playRef.current = null;
      setPlay(null);
      void stopEngine();
      setAnalyzing(false);
      setSelected(null);
      setHints([]);
      setStatus(message);
    }
  }, []);

  const requestEnginePlayMove = useCallback(async () => {
    const p = playRef.current;
    const g = gameRef.current;
    if (!p || exploreRef.current) return;
    if (g.viewPly !== g.moves.length) return;
    if (g.side === p.humanSide) return;
    const outcome = localOutcome(boardToFen(g.board, g.side));
    if (outcome.kind !== "ongoing") return;
    if (p.engineThinking) return;

    const gen = p.searchGen + 1;
    const nextPlay: PlayState = {
      ...p,
      engineThinking: true,
      searchGen: gen,
    };
    playRef.current = nextPlay;
    setPlay(nextPlay);
    setStatus("引擎思考中…");

    const fromFen = boardToFen(g.board, g.side);
    const boardBefore = g.board;
    const diff = difficultyById(p.difficultyId);
    const opts = analyzeOptsForDifficulty(p.difficultyId);

    try {
      let bestmove: string | null = null;
      if (IS_TAURI && useRealEngine) {
        await startEngine();
        if (threads.trim()) await setEngineOption("Threads", threads.trim());
        if (hashMb.trim()) await setEngineOption("Hash", hashMb.trim());
        if (!playRef.current || playRef.current.searchGen !== gen) return;
        const result = await analyzeFen({
          fen: fromFen,
          ...opts,
        });
        if (!playRef.current || playRef.current.searchGen !== gen) return;
        bestmove = result.bestmove || null;
        if (playRef.current.peekAnalysis && result.lines.length) {
          setLiveLines(result.lines);
        }
      } else if (allowMock) {
        const legal = await legalMoves(fromFen);
        await new Promise((r) =>
          window.setTimeout(r, Math.min(600, Math.max(120, diff.movetimeMs / 4))),
        );
        if (!playRef.current || playRef.current.searchGen !== gen) return;
        bestmove = legal[0] ?? null;
      } else {
        playRef.current = null;
        setPlay(null);
        setStatus("人机对弈需要已配置引擎");
        return;
      }

      if (!bestmove || bestmove === "(none)" || bestmove === "0000") {
        const idle = {
          ...(playRef.current ?? p),
          engineThinking: false,
          suppressEngineReply: true,
        };
        playRef.current = idle;
        setPlay(idle);
        setStatus("引擎无着可走");
        return;
      }

      const applied = await applyMainlineMove(
        fromFen,
        boardBefore,
        bestmove,
        gameRef.current,
        "引擎 · ",
      );
      const after = playRef.current;
      if (after && after.searchGen === gen) {
        const idle = {
          ...after,
          engineThinking: false,
          suppressEngineReply: !applied.ok,
        };
        playRef.current = idle;
        setPlay(idle);
      }
      if (!applied.ok) {
        setStatus(`引擎着法无效 ${bestmove}`);
      }
    } catch (e) {
      if (playRef.current && playRef.current.searchGen === gen) {
        const idle = {
          ...playRef.current,
          engineThinking: false,
          suppressEngineReply: true,
        };
        playRef.current = idle;
        setPlay(idle);
      }
      setStatus(`引擎失败：${String(e)}`);
    }
  }, [
    allowMock,
    applyMainlineMove,
    hashMb,
    threads,
    useRealEngine,
  ]);

  const forceEngineMove = useCallback(async () => {
    const p = playRef.current;
    if (!p?.engineThinking) return;
    setStatus("立即走棋…");
    await stopEngine();
    // Blocking analyzeFen returns after stop; effect/searchGen handles apply.
  }, []);

  const takebackPlay = useCallback(async () => {
    const p = playRef.current;
    const g = gameRef.current;
    if (!p) {
      setStatus("当前不在人机对弈");
      return;
    }
    const drop = takebackPlyCount({
      moveCount: g.moves.length,
      sideToMove: g.side,
      humanSide: p.humanSide,
    });
    if (drop <= 0) {
      setStatus("无法再悔棋");
      return;
    }
    const gen = p.searchGen + 1;
    const nextPlay: PlayState = {
      ...p,
      engineThinking: false,
      searchGen: gen,
      suppressEngineReply: false,
    };
    playRef.current = nextPlay;
    setPlay(nextPlay);
    void stopEngine();
    const target = g.moves.length - drop;
    const ucis = g.moves.map((m) => m.uci);
    const nextFen = await replayToPly(g.startFen, ucis, target);
    if (!nextFen) {
      setStatus("悔棋失败");
      return;
    }
    const { board, side } = parseFen(nextFen);
    const kept = g.moves.slice(0, target);
    const lm =
      target > 0 ? lastMoveFromUci(kept[target - 1]?.uci) : null;
    setGame({
      ...g,
      board,
      side,
      moves: kept,
      viewPly: kept.length,
      lastMove: lm,
    });
    setSelected(null);
    setHints([]);
    setLiveLines([]);
    setMateBanner(null);
    setMoveAnim(null);
    setStatus(`悔棋 · 回至第 ${kept.length} 手`);
  }, []);

  const runAnalysisRef = useRef<(() => Promise<void>) | null>(null);
  const startGameReviewRef = useRef<(() => Promise<void>) | null>(null);

  const cancelGameReview = useCallback(async () => {
    gameReviewGenRef.current += 1;
    await cancelEngineQuietly();
    setGameReview((prev) => {
      if (prev.status !== "running") return prev;
      const next: GameReviewRuntime = {
        ...prev,
        status: "cancelled",
        gen: gameReviewGenRef.current,
      };
      gameReviewRef.current = next;
      return next;
    });
    setAnalyzing(false);
    setStatus("已取消棋谱分析");
  }, []);

  const analyzeThisGame = useCallback(() => {
    exitPlay("已结束人机 · 开始棋谱分析");
    setMateBanner(null);
    window.setTimeout(() => {
      void startGameReviewRef.current?.();
    }, 0);
  }, [exitPlay]);

  const enterPlay = useCallback(
    (opts: NewGamePlayOpts): boolean => {
      if (connectActive.running) {
        setStatus("连线运行中 · 请先停止连线再人机对弈");
        return false;
      }
      if (setup) {
        setStatus("摆子中 · 请先完成或取消摆子再人机对弈");
        return false;
      }
      reviewPlayingRef.current = false;
      reviewGenRef.current += 1;
      setReviewPlaying(false);
      clearGameReview();
      if (exploreRef.current) {
        exploreRef.current = null;
        setExplore(null);
      }
      void stopEngine();
      setAnalyzing(false);
      setLiveLines([]);
      setMateBanner(null);
      setSelected(null);
      setHints([]);

      setPlayHumanSidePref(opts.humanSide);
      setPlayDifficultyPref(opts.difficultyId);

      const humanSide = resolveHumanSide(opts.humanSide);
      if (!opts.fromCurrent) {
        setGame(initialState());
      } else {
        const g = gameRef.current;
        // Truncate future plies after scrub so play starts from viewed position.
        if (g.viewPly < g.moves.length) {
          setGame({
            ...g,
            moves: g.moves.slice(0, g.viewPly),
            viewPly: g.viewPly,
          });
        }
      }

      // Human plays black → flip so black is at bottom (Wizard default).
      if (humanSide === "black") {
        setFlipped(true);
      } else if (humanSide === "red") {
        setFlipped(false);
      }

      const next: PlayState = {
        humanSide,
        difficultyId: opts.difficultyId,
        engineThinking: false,
        peekAnalysis: playPeekPref,
        searchGen: 0,
        suppressEngineReply: false,
      };
      playRef.current = next;
      setPlay(next);
      const label = difficultyById(opts.difficultyId).label;
      setStatus(
        `人机对弈 · 我方${humanSide === "red" ? "红" : "黑"} · ${label}`,
      );
      return true;
    },
    [clearGameReview, connectActive.running, playPeekPref, setup],
  );

  const selectPly = useCallback(
    async (ply: number) => {
      const ex = exploreRef.current;
      if (ex) {
        const target = Math.max(0, Math.min(ply, ex.moves.length));
        const ucis = ex.moves.map((m) => m.uci);
        const nextFen = await replayToPly(ex.rootFen, ucis, target);
        if (!nextFen) {
          setStatus("推演跳转失败（着法不合规）");
          return;
        }
        const { board, side } = parseFen(nextFen);
        const lm =
          target > 0 ? lastMoveFromUci(ex.moves[target - 1]?.uci) : null;
        setExplore({
          ...ex,
          board,
          side,
          viewPly: target,
          lastMove: lm,
        });
        setSelected(null);
        setHints([]);
        setLiveLines([]);
        setMoveAnim(null);
        if (lm) {
          const piece = board[lm.to.rank][lm.to.file] as PieceChar | null;
          if (piece) playMoveAnim(lm.from, lm.to, piece);
        }
        setStatus(`推演 · 第 ${target} 手`);
        return;
      }
      const target = Math.max(0, Math.min(ply, game.moves.length));
      const ucis = game.moves.map((m) => m.uci);
      const nextFen = await replayToPly(game.startFen, ucis, target);
      if (!nextFen) {
        setStatus("复盘跳转失败（着法不合规）");
        return;
      }
      const { board, side } = parseFen(nextFen);
      const lm =
        target > 0 ? lastMoveFromUci(game.moves[target - 1]?.uci) : null;
      setGame((g) => ({
        ...g,
        board,
        side,
        viewPly: target,
        lastMove: lm,
      }));
      setSelected(null);
      setHints([]);
      setLiveLines([]);
      setMoveAnim(null);
      if (lm) {
        const piece = board[lm.to.rank][lm.to.file] as PieceChar | null;
        if (piece) playMoveAnim(lm.from, lm.to, piece);
      }
      setStatus(`复盘至第 ${target} 手`);
    },
    [game.moves, game.startFen, playMoveAnim],
  );

  /** Sync pause/stop so in-flight auto ticks see it immediately. */
  const pauseReview = useCallback(() => {
    reviewPlayingRef.current = false;
    reviewGenRef.current += 1;
    setReviewPlaying(false);
  }, []);

  /** Manual navigation pauses auto-review; auto steps do not. */
  const navigatePly = useCallback(
    (ply: number, opts?: { auto?: boolean }) => {
      if (!opts?.auto) pauseReview();
      return selectPly(ply);
    },
    [pauseReview, selectPly],
  );

  const cycleReviewSpeed = useCallback(() => {
    setReviewSpeed((cur) => {
      const i = REVIEW_SPEED_CYCLE.indexOf(cur);
      const next =
        REVIEW_SPEED_CYCLE[(i + 1) % REVIEW_SPEED_CYCLE.length] ?? "normal";
      setStatus(`回放速度 · ${REVIEW_SPEED_LABEL[next]}`);
      return next;
    });
  }, []);

  const toggleReview = useCallback(async () => {
    if (reviewPlayingRef.current) {
      reviewPlayingRef.current = false;
      reviewGenRef.current += 1;
      setReviewPlaying(false);
      setStatus("已暂停自动回放");
      return;
    }
    const ex = exploreRef.current;
    const g = gameRef.current;
    const len = ex?.moves.length ?? g.moves.length;
    const ply = ex?.viewPly ?? g.viewPly;
    if (len < 1) {
      setStatus("当前无着法可回放");
      return;
    }
    if (connectActive.running) {
      setStatus("连线运行中 · 请先停止连线再回放");
      return;
    }
    if (playRef.current) {
      setStatus("人机对弈中 · 请先退出人机再回放");
      return;
    }
    if (ply >= len) {
      await selectPly(0);
    }
    if (analyzingRef.current) {
      setAnalyzing(false);
      try {
        await stopEngine();
      } catch {
        /* ignore */
      }
    }
    reviewGenRef.current += 1;
    reviewPlayingRef.current = true;
    setReviewPlaying(true);
    setStatus("自动回放中…");
  }, [connectActive.running, selectPly]);

  useEffect(() => {
    if (!reviewPlaying) return;
    let cancelled = false;
    let timer: number | undefined;
    const genAtStart = reviewGenRef.current;
    const schedule = () => {
      timer = window.setTimeout(() => {
        void (async () => {
          if (
            cancelled ||
            !reviewPlayingRef.current ||
            genAtStart !== reviewGenRef.current
          ) {
            return;
          }
          const ex = exploreRef.current;
          const g = gameRef.current;
          const ply = ex?.viewPly ?? g.viewPly;
          const len = ex?.moves.length ?? g.moves.length;
          if (ply >= len) {
            reviewPlayingRef.current = false;
            setReviewPlaying(false);
            setStatus("回放结束");
            return;
          }
          const stepGen = reviewGenRef.current;
          await selectPly(ply + 1);
          if (
            cancelled ||
            !reviewPlayingRef.current ||
            stepGen !== reviewGenRef.current
          ) {
            return;
          }
          const ply2 = exploreRef.current?.viewPly ?? gameRef.current.viewPly;
          const len2 =
            exploreRef.current?.moves.length ?? gameRef.current.moves.length;
          if (ply2 >= len2) {
            reviewPlayingRef.current = false;
            setReviewPlaying(false);
            setStatus("回放结束");
            return;
          }
          schedule();
        })();
      }, REVIEW_SPEED_MS[reviewSpeed]);
    };
    schedule();
    return () => {
      cancelled = true;
      if (timer != null) window.clearTimeout(timer);
    };
  }, [reviewPlaying, reviewSpeed, selectPly]);

  useEffect(() => {
    if (connectActive.running && reviewPlayingRef.current) {
      reviewPlayingRef.current = false;
      reviewGenRef.current += 1;
      setReviewPlaying(false);
      setStatus("连线已开始 · 已停止自动回放");
    }
  }, [connectActive.running]);

  const exitExplore = useCallback(() => {
    pauseReview();
    const ex = exploreRef.current;
    // Clear ref before any selectPly so we restore mainline, not the sandbox.
    exploreRef.current = null;
    setExplore(null);
    setSelected(null);
    setHints([]);
    setLiveLines([]);
    setMoveAnim(null);
    if (ex) {
      // Mainline `game` was frozen during explore; re-sync board to root ply.
      void selectPly(ex.rootPly);
      setStatus("已退出推演 · 主谱未改");
    } else {
      setStatus("已退出推演");
    }
  }, [pauseReview, selectPly]);

  const commitExplore = useCallback(() => {
    const ex = exploreRef.current;
    if (!ex) return;
    pauseReview();
    const g = gameRef.current;
    const prefix = g.moves.slice(0, ex.rootPly);
    const merged = [
      ...prefix,
      ...ex.moves.map((m, i) => ({
        ...m,
        ply: prefix.length + i + 1,
      })),
    ];
    setGame({
      board: ex.board,
      side: ex.side,
      moves: merged,
      viewPly: merged.length,
      startFen: g.startFen,
      lastMove: ex.lastMove,
      headers: g.headers,
      result: g.result,
      storeId: g.storeId,
      storeSource: g.storeSource,
      pinned: g.pinned,
    });
    setExplore(null);
    clearGameReview();
    setSelected(null);
    setHints([]);
    setLiveLines([]);
    setStatus(`已采用推演 · 共 ${merged.length} 手`);
  }, [clearGameReview, pauseReview]);

  const applyExploreMove = useCallback(
    async (
      fromFen: string,
      boardBefore: BoardGrid,
      uci: string,
      base: ExploreState,
    ): Promise<boolean> => {
      const applied = await applyMoveFen(fromFen, uci);
      if (!applied) return false;
      const san = formatChineseMove(boardBefore, uci);
      const { board, side } = parseFen(applied);
      const from = uciToSq(uci.slice(0, 2));
      const to = uciToSq(uci.slice(2, 4));
      if (!from || !to) return false;
      const movingPiece = boardBefore[from.rank][from.file] as PieceChar | null;
      const capturedPiece = boardBefore[to.rank][to.file] as PieceChar | null;
      const baseMoves = base.moves.slice(0, base.viewPly);
      const nextMoves = [
        ...baseMoves,
        { ply: baseMoves.length + 1, uci, san },
      ];
      const next: ExploreState = {
        ...base,
        board,
        side,
        moves: nextMoves,
        viewPly: nextMoves.length,
        lastMove: { from, to },
      };
      setExplore(next);
      setSelected(null);
      setHints([]);
      setLiveLines([]);
      if (movingPiece) {
        playMoveAnim(from, to, movingPiece, capturedPiece);
      }
      const outcome = statusForOutcome(san, applied);
      const captured = !!capturedPiece;
      if (outcome.sound === "mate" || outcome.sound === "check") {
        playMoveSound(captured ? "capture" : "move");
        window.setTimeout(() => {
          if (outcome.sound) playMoveSound(outcome.sound);
        }, 90);
      } else {
        playMoveSound(captured ? "capture" : "move");
      }
      setStatus(`推演 · ${outcome.text}`);
      if (outcome.sound === "mate") setMateBanner(outcome.text);
      return true;
    },
    [playMoveAnim],
  );

  const enterExplore = useCallback(
    async (firstUci?: string) => {
      if (spectateLocked) {
        setStatus("观棋连线中 · 请先暂停连线再推演");
        return;
      }
      if (playRef.current) {
        setStatus("人机对弈中 · 请先退出人机再推演");
        return;
      }
      if (setup) {
        setStatus("摆子中 · 请先完成或取消摆子再推演");
        return;
      }
      reviewPlayingRef.current = false;
      reviewGenRef.current += 1;
      setReviewPlaying(false);
      const g = gameRef.current;
      const rootFen = boardToFen(g.board, g.side);
      let next: ExploreState = {
        rootFen,
        rootPly: g.viewPly,
        moves: [],
        viewPly: 0,
        board: g.board,
        side: g.side,
        lastMove: null,
      };
      setExplore(next);
      setSelected(null);
      setHints([]);
      setLiveLines([]);
      setMoveAnim(null);
      if (firstUci) {
        const ok = await applyExploreMove(rootFen, g.board, firstUci, next);
        if (!ok) {
          setStatus(`推演失败 · 非法着法 ${firstUci}`);
          return;
        }
        setStatus(`推演 · 已走推荐着`);
      } else {
        setStatus("推演中 · 可替红黑双方走子");
      }
    },
    [applyExploreMove, setup, spectateLocked],
  );

  const playEngineBestInExplore = useCallback(async () => {
    const ex = exploreRef.current;
    if (!ex) {
      setStatus("请先进入推演");
      return;
    }
    const hero = [...linesRef.current].sort((a, b) => a.multipv - b.multipv)[0];
    const uci = hero?.pv.trim().split(/\s+/)[0];
    if (!uci) {
      setStatus("暂无引擎推荐着法");
      return;
    }
    const fromFen = boardToFen(ex.board, ex.side);
    const ok = await applyExploreMove(fromFen, ex.board, uci, ex);
    if (!ok) setStatus(`无法走出推荐着 ${uci}`);
  }, [applyExploreMove]);

  const onPvClick = useCallback(
    (line: MultiPvLine) => {
      if (spectateLocked) {
        setStatus("观棋连线中 · 请先暂停连线再推演");
        return;
      }
      if (playRef.current) {
        setStatus("人机对弈中 · 请先退出人机再推演");
        return;
      }
      const uci = line.pv.trim().split(/\s+/)[0];
      if (!uci) return;
      const ex = exploreRef.current;
      if (ex) {
        void applyExploreMove(
          boardToFen(ex.board, ex.side),
          ex.board,
          uci,
          ex,
        );
      } else {
        void enterExplore(uci);
      }
    },
    [applyExploreMove, enterExplore, spectateLocked],
  );

  const applyEngineOptions = useCallback(async () => {
    if (threads.trim()) await setEngineOption("Threads", threads.trim());
    if (hashMb.trim()) await setEngineOption("Hash", hashMb.trim());
  }, [hashMb, threads]);

  const saveEngineSettings = useCallback(async () => {
    if (!IS_TAURI) {
      setStatus("浏览器预览无法配置本机引擎");
      setSettingsOpen(false);
      return;
    }
    if (!enginePath.trim()) {
      setStatus("请填写引擎路径");
      return;
    }
    try {
      const cfg = await setEngineConfig({
        path: enginePath.trim(),
        workingDir: engineWorkDir.trim() || undefined,
        evalFile: evalFile.trim() || undefined,
      });
      await startEngine();
      await applyEngineOptions();
      const opts = await listEngineOptions();
      setEngineOptions(opts);
      setUseRealEngine(Boolean(cfg.available));
      setStatus(
        cfg.resolved
          ? `引擎已配置 · ${shortEngineLabel(cfg.resolved)}`
          : "引擎配置已保存，但未能解析可执行文件",
      );
      setSettingsOpen(false);
    } catch (e) {
      setUseRealEngine(false);
      setStatus(`配置失败：${String(e)}`);
    }
  }, [applyEngineOptions, enginePath, engineWorkDir, evalFile]);

  const applyInstalledEngine = useCallback(
    async (cfg: {
      path?: string | null;
      workingDir?: string | null;
      evalFile?: string | null;
      resolved?: string | null;
      available: boolean;
    }) => {
      if (cfg.path) setEnginePath(cfg.path);
      if (cfg.workingDir) setEngineWorkDir(cfg.workingDir);
      if (cfg.evalFile) setEvalFile(cfg.evalFile);
      setUseRealEngine(Boolean(cfg.available));
      try {
        await startEngine();
        await applyEngineOptions();
        const opts = await listEngineOptions();
        setEngineOptions(opts);
      } catch {
        /* start may still succeed on next analyze */
      }
      setStatus(
        cfg.resolved
          ? `引擎已启用 · ${shortEngineLabel(cfg.resolved)}`
          : "引擎已安装，请开始分析",
      );
      setOnboardOpen(false);
      setInstallError(null);
    },
    [applyEngineOptions],
  );

  const runInstallRecommended = useCallback(async () => {
    if (!IS_TAURI) {
      setInstallError("请在桌面端安装包中使用一键安装");
      setOnboardOpen(true);
      return;
    }
    setInstallBusy(true);
    setInstallError(null);
    setInstallProgressText("准备下载…");
    setInstallProgressPct(null);
    const un = await onEngineInstallProgress((ev) => {
      setInstallProgressText(ev.message);
      if (ev.total > 0) {
        setInstallProgressPct(
          Math.min(100, Math.round((ev.loaded / ev.total) * 100)),
        );
      } else {
        setInstallProgressPct(null);
      }
    });
    try {
      const cfg = await installRecommendedEngine();
      await applyInstalledEngine(cfg);
      setSettingsOpen(false);
    } catch (e) {
      setInstallError(String(e));
      setStatus(`安装失败：${String(e)}`);
      setOnboardOpen(true);
    } finally {
      un?.();
      setInstallBusy(false);
    }
  }, [applyInstalledEngine]);

  const startGameReview = useCallback(async () => {
    if (connectActive.running) {
      setStatus("连线运行中 · 请先停止连线再棋谱分析");
      return;
    }
    if (playRef.current) {
      setStatus("人机对弈中 · 请先退出或用「分析本局」");
      return;
    }
    if (exploreRef.current) {
      exploreRef.current = null;
      setExplore(null);
    }
    const g = gameRef.current;
    if (g.moves.length < 1) {
      setStatus("主线无着法 · 无法棋谱分析");
      return;
    }
    if (IS_TAURI && !useRealEngine && !allowMock) {
      setStatus("未配置引擎 · 可一键安装 Pikafish");
      setOnboardOpen(true);
      return;
    }

    reviewPlayingRef.current = false;
    reviewGenRef.current += 1;
    setReviewPlaying(false);
    await cancelEngineQuietly();
    setLiveLines([]);
    setAnalyzing(true);

    const gen = ++gameReviewGenRef.current;
    const profile = gameReviewProfile;
    const ucis = g.moves.map((m) => m.uci);
    const totalPlies = ucis.length + 1;
    const running: GameReviewRuntime = {
      status: "running",
      gen,
      profile,
      donePlies: 0,
      totalPlies,
      evals: Array.from({ length: totalPlies }, () => null),
      annotations: [],
      report: null,
    };
    gameReviewRef.current = running;
    setGameReview(running);
    setStatus(`棋谱分析中… 0/${totalPlies}`);

    const fens: string[] = [];
    for (let ply = 0; ply < totalPlies; ply++) {
      const fenAt =
        (await replayToPly(g.startFen, ucis, ply)) ?? g.startFen;
      fens.push(fenAt);
    }

    const useMock = !useRealEngine && allowMock;
    try {
      if (!useMock) {
        await startEngine();
        await applyEngineOptions();
      }
      const result = await runGameReview({
        startFen: g.startFen,
        moves: ucis,
        fens,
        profile,
        gen,
        isCancelled: () => gameReviewGenRef.current !== gen,
        scorePosition: async (fenPos) => {
          if (useMock) return mockScorePosition(fenPos);
          return scoreWithEngine(fenPos, profile);
        },
        onProgress: ({ donePlies, totalPlies: total, evals }) => {
          if (gameReviewGenRef.current !== gen) return;
          setGameReview((prev) => {
            if (prev.gen !== gen) return prev;
            const next = { ...prev, donePlies, totalPlies: total, evals };
            gameReviewRef.current = next;
            return next;
          });
          setStatus(`棋谱分析中… ${donePlies}/${total}`);
        },
      });
      if (gameReviewGenRef.current !== gen) return;
      gameReviewRef.current = result;
      setGameReview(result);
      setAnalyzing(false);
      if (result.status === "done") {
        setStatus(
          `棋谱分析完成 · ${result.report?.mistakes.length ?? 0} 处失误`,
        );
        const snap = snapshotFromRuntime(result);
        if (snap && g.storeId != null) {
          const source =
            g.storeSource === "history" || g.storeSource === "library"
              ? g.storeSource
              : "library";
          void gamesUpsert({
            id: g.storeId,
            source,
            origin: "played",
            pinned: g.pinned,
            red: g.headers.Red ?? "",
            black: g.headers.Black ?? "",
            event: g.headers.Event ?? "",
            date: g.headers.Date ?? "",
            result: g.result || g.headers.Result || "*",
            startFen: g.startFen,
            movesUci: ucis,
            headers: g.headers,
            reviewJson: serializeReview(snap),
          });
        }
      } else if (result.status === "cancelled") {
        setStatus("已取消棋谱分析");
      }
    } catch (e) {
      if (gameReviewGenRef.current === gen) {
        setAnalyzing(false);
        setGameReview((prev) =>
          prev.gen === gen ? { ...prev, status: "cancelled" } : prev,
        );
        setStatus(`棋谱分析失败：${String(e)}`);
      }
    }
  }, [
    allowMock,
    applyEngineOptions,
    connectActive.running,
    gameReviewProfile,
    useRealEngine,
  ]);

  startGameReviewRef.current = startGameReview;

  const runAnalysis = useCallback(async () => {
    if (setup) {
      setStatus("摆子中 · 请先完成或取消摆子再分析");
      return;
    }
    if (playRef.current) {
      setStatus("人机对弈中 · 请用「偷看思路」或先退出人机");
      return;
    }
    if (gameReviewRef.current.status === "running") {
      setStatus("棋谱分析进行中 · 请先取消");
      return;
    }
    if (IS_TAURI && !useRealEngine) {
      setStatus("未配置引擎 · 可一键安装 Pikafish");
      setOnboardOpen(true);
      return;
    }
    reviewPlayingRef.current = false;
    reviewGenRef.current += 1;
    setReviewPlaying(false);
    setAnalyzing(true);
    if (!useRealEngine && allowMock) {
      setStatus("预览 · 模拟分析中…");
      return;
    }
    setStatus("引擎分析中…");
    setLiveLines([]);
    try {
      await startEngine();
      await applyEngineOptions();
      if (engineOptions.length === 0) {
        const opts = await listEngineOptions();
        setEngineOptions(opts);
      }
      if (thinkMode === "infinite") {
        await analyzeFenStream({ fen, multipv, ponder });
        setStatus("分析中");
        return;
      }
      const result = await analyzeFen({
        fen,
        multipv,
        ponder,
        thinktype: thinkMode === "depth" ? 1 : 0,
        thinktimeSec,
        thinkdepth,
        movetimeMs: thinktimeSec * 1000,
      });
      setLiveLines(result.lines);
      {
        let label = result.bestmove;
        try {
          const { board } = parseFen(fen);
          label = formatChineseMove(board, result.bestmove);
        } catch {
          /* keep uci */
        }
        setStatus(`推荐着法 ${label}`);
      }
      setAnalyzing(false);
    } catch (e) {
      setAnalyzing(false);
      setStatus(`引擎失败：${String(e)}（未回退模拟）`);
    }
  }, [
    allowMock,
    applyEngineOptions,
    engineOptions.length,
    fen,
    multipv,
    ponder,
    setup,
    thinkMode,
    thinkdepth,
    thinktimeSec,
    useRealEngine,
  ]);

  runAnalysisRef.current = runAnalysis;

  const togglePlayPeek = useCallback(() => {
    const p = playRef.current;
    if (!p) return;
    const next = { ...p, peekAnalysis: !p.peekAnalysis };
    playRef.current = next;
    setPlay(next);
    setPlayPeekPref(next.peekAnalysis);
    if (!next.peekAnalysis) setLiveLines([]);
    setStatus(next.peekAnalysis ? "已开启偷看思路" : "已关闭偷看思路");
  }, []);

  /** Pref only — does not swap seats mid-game. */
  const onPlayHumanSidePref = useCallback((v: PlayHumanSideChoice) => {
    setPlayHumanSidePref(v);
  }, []);

  const onPlayDifficultyPref = useCallback((v: PlayDifficultyId) => {
    setPlayDifficultyPref(v);
    const p = playRef.current;
    if (!p) return;
    const next: PlayState = {
      ...p,
      difficultyId: v,
      suppressEngineReply: false,
    };
    playRef.current = next;
    setPlay(next);
    setStatus(`人机难度 · ${difficultyById(v).label}（下一手生效）`);
  }, []);

  const onPlayPeekPref = useCallback((v: boolean) => {
    setPlayPeekPref(v);
    const p = playRef.current;
    if (!p) return;
    const next: PlayState = { ...p, peekAnalysis: v };
    playRef.current = next;
    setPlay(next);
    if (!v) setLiveLines([]);
    setStatus(v ? "已开启偷看思路" : "已关闭偷看思路");
  }, []);

  // Engine replies when it is the engine's turn in 人机对弈.
  useEffect(() => {
    if (!play) return;
    if (play.engineThinking || play.suppressEngineReply) return;
    if (explore) return;
    if (game.viewPly !== game.moves.length) return;
    if (game.side === play.humanSide) return;
    const outcome = localOutcome(boardToFen(game.board, game.side));
    if (outcome.kind !== "ongoing") return;
    void requestEnginePlayMove();
  }, [
    play,
    explore,
    game.side,
    game.viewPly,
    game.moves.length,
    game.board,
    requestEnginePlayMove,
  ]);

  useEffect(() => {
    if (
      !useRealEngine ||
      !analyzingRef.current ||
      thinkMode !== "infinite" ||
      reviewPlayingRef.current ||
      gameReviewRef.current.status === "running"
    ) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        await stopEngine();
        if (cancelled) return;
        setLiveLines([]);
        await analyzeFenStream({
          fen: fenRef.current,
          multipv,
          ponder,
        });
        if (!cancelled) setStatus("局面已变 · 已重新开始持续分析");
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fen, multipv, ponder, thinkMode, useRealEngine]);

  const stopAnalysis = useCallback(async () => {
    if (gameReviewRef.current.status === "running") {
      await cancelGameReview();
      return;
    }
    setAnalyzing(false);
    if (useRealEngine) {
      try {
        await stopEngine();
      } catch {
        /* ignore */
      }
    }
    setStatus("已停止分析");
  }, [cancelGameReview, useRealEngine]);

  const onSpectateFen = useCallback(
    (connectFen: string) => {
      if (IS_TAURI && !useRealEngine) {
        setStatus("观棋分析需要已配置引擎");
        return;
      }
      if (!useRealEngine && allowMock) {
        setStatus("预览模式 · 观棋仅镜像局面（无引擎）");
        return;
      }
      if (spectateDebounce.current != null) {
        window.clearTimeout(spectateDebounce.current);
      }
      spectateDebounce.current = window.setTimeout(() => {
        void (async () => {
          try {
            setThinkMode("infinite");
            setAnalyzing(true);
            await startEngine();
            await applyEngineOptions();
            await stopEngine();
            setLiveLines([]);
            await analyzeFenStream({
              fen: connectFen,
              multipv,
              ponder,
            });
            setStatus("观棋 · 流式分析中");
          } catch (e) {
            setAnalyzing(false);
            setStatus(`观棋分析失败：${String(e)}`);
          }
        })();
      }, 120);
    },
    [allowMock, applyEngineOptions, multipv, ponder, useRealEngine],
  );

  const onConnectActiveChange = useCallback(
    (info: ConnectActiveInfo) => {
      const wasSpectateRunning = spectateActiveRef.current;
      setConnectActive(info);
      const nowSpectate = info.running && info.mode === "spectate";
      if (!nowSpectate) {
        if (spectateDebounce.current != null) {
          window.clearTimeout(spectateDebounce.current);
          spectateDebounce.current = null;
        }
        if (wasSpectateRunning && analyzingRef.current) {
          void stopAnalysis();
        }
      }
    },
    [stopAnalysis],
  );

  const selectPiece = useCallback(
    async (sq: SquareRef) => {
      const board = explore?.board ?? game.board;
      const side = explore?.side ?? game.side;
      const piece = board[sq.rank][sq.file];
      if (!piece) return;
      if (pieceSide(piece) !== side) {
        setStatus(`轮到${side === "red" ? "红" : "黑"}方`);
        return;
      }
      const p = playRef.current;
      if (p && !explore && pieceSide(piece) !== p.humanSide) {
        setStatus(`人机对弈 · 请走${p.humanSide === "red" ? "红" : "黑"}方`);
        return;
      }
      if (p && !explore && p.engineThinking) {
        setStatus("引擎思考中…");
        return;
      }
      if (p && !explore && game.viewPly !== game.moves.length) {
        setStatus("请先回到最新手再走子");
        return;
      }
      setSelected(sq);
      playMoveSound("select");
      const fromUci = squareToUci(sq.file, sq.rank);
      const legal = await legalMoves(fen);
      setHints(
        legal
          .filter((m) => m.startsWith(fromUci))
          .map((m) => uciToSq(m.slice(2, 4)))
          .filter((s): s is SquareRef => !!s),
      );
      setStatus(
        explore
          ? `推演 · 已选 ${fromUci}`
          : p
            ? `人机 · 已选 ${fromUci}`
            : `已选 ${fromUci}`,
      );
    },
    [explore, fen, game.board, game.moves.length, game.side, game.viewPly],
  );

  const onSquareClick = useCallback(
    async (sq: SquareRef) => {
      unlockMoveSounds();
      if (setup) {
        const board = cloneBoard(game.board);
        const existing = board[sq.rank][sq.file];
        if (setup.hand) {
          if (
            setup.handFrom &&
            setup.handFrom.file === sq.file &&
            setup.handFrom.rank === sq.rank
          ) {
            board[sq.rank][sq.file] = setup.hand;
            setGame((g) => ({
              ...g,
              board,
              side: setup.sideToMove,
              lastMove: null,
            }));
            setSetup((s) =>
              s ? { ...s, hand: null, handFrom: null } : s,
            );
            setSelected(null);
            setHints([]);
            setStatus("已放回");
            return;
          }
          const place = setupPlacementCheck(setup.hand, sq);
          if (!place.ok) {
            flashReject(sq);
            setStatus(place.reason);
            return;
          }
          if (
            existing &&
            (existing === "K" || existing === "k") &&
            setup.hand !== "K" &&
            setup.hand !== "k"
          ) {
            flashReject(sq);
            setStatus("请先拿起将帅再放置其他棋子");
            return;
          }
          board[sq.rank][sq.file] = setup.hand;
          setGame((g) => ({
            ...g,
            board,
            side: setup.sideToMove,
            lastMove: null,
          }));
          setSetup((s) =>
            s ? { ...s, hand: null, handFrom: null } : s,
          );
          setSelected(null);
          setHints([]);
          setStatus(`已放置 ${pieceLabel(setup.hand)}`);
          return;
        }
        if (existing) {
          // Kings: pick up to relocate within palace. Others: return to inventory.
          if (existing === "K" || existing === "k") {
            board[sq.rank][sq.file] = null;
            setGame((g) => ({
              ...g,
              board,
              side: setup.sideToMove,
              lastMove: null,
            }));
            setSetup((s) =>
              s
                ? {
                    ...s,
                    hand: existing,
                    handFrom: { file: sq.file, rank: sq.rank },
                  }
                : s,
            );
            setSelected({ file: sq.file, rank: sq.rank });
            setHints([]);
            setStatus(`已拿起 ${pieceLabel(existing)} · 点九宫落点`);
            return;
          }
          board[sq.rank][sq.file] = null;
          setGame((g) => ({
            ...g,
            board,
            side: setup.sideToMove,
            lastMove: null,
          }));
          setSetup((s) =>
            s ? { ...s, hand: null, handFrom: null } : s,
          );
          setSelected(null);
          setHints([]);
          setStatus(`已收回 ${pieceLabel(existing)} · 可从右侧重新摆`);
          return;
        }
        setStatus("请先点右侧棋子或盘上子");
        setSelected(null);
        setHints([]);
        return;
      }
      const ex = exploreRef.current;
      const p = playRef.current;
      const board = ex?.board ?? game.board;
      const side = ex?.side ?? game.side;

      if (p && !ex && (p.engineThinking || side !== p.humanSide)) {
        if (!selected) {
          setStatus(
            p.engineThinking
              ? "引擎思考中…"
              : `轮到引擎（${side === "red" ? "红" : "黑"}方）`,
          );
          return;
        }
      }

      if (!selected) {
        await selectPiece(sq);
        return;
      }

      if (selected.file === sq.file && selected.rank === sq.rank) {
        setSelected(null);
        setHints([]);
        setStatus("取消选择");
        return;
      }

      const targetPiece = board[sq.rank][sq.file];
      if (targetPiece && pieceSide(targetPiece) === side) {
        await selectPiece(sq);
        return;
      }

      const uci = `${squareToUci(selected.file, selected.rank)}${squareToUci(sq.file, sq.rank)}`;

      if (ex) {
        pauseReview();
        const ok = await applyExploreMove(
          boardToFen(ex.board, ex.side),
          ex.board,
          uci,
          ex,
        );
        if (!ok) {
          playMoveSound("illegal");
          flashReject(sq);
          setStatus(`不合规着法 ${uci}`);
        }
        return;
      }

      if (p) {
        if (p.engineThinking || side !== p.humanSide) {
          playMoveSound("illegal");
          flashReject(sq);
          setStatus("人机对弈中不可代走引擎方");
          return;
        }
        if (game.viewPly !== game.moves.length) {
          playMoveSound("illegal");
          flashReject(sq);
          setStatus("请先回到最新手再走子");
          return;
        }
      }

      pauseReview();
      const result = await applyMainlineMove(fen, board, uci, game);
      if (!result.ok) {
        playMoveSound("illegal");
        flashReject(sq);
        setStatus(`不合规着法 ${uci}`);
      }
    },
    [
      applyExploreMove,
      applyMainlineMove,
      fen,
      flashReject,
      game,
      pauseReview,
      selectPiece,
      selected,
      setup,
    ],
  );

  const importPgnText = useCallback(async (text: string): Promise<boolean> => {
    const parsed = await parsePgn(text);
    if (!parsed) {
      setStatus("棋谱解析失败（需桌面端）");
      return false;
    }
    const start = parsed.startFen ?? START_FEN;
    const { board, side } = parseFen(parsed.endFen);
    const moves = annotateMoves(start, parsed.moves);
    const headers = { ...(parsed.headers ?? {}) };
    const result = parsed.result ?? headers.Result ?? "*";
    reviewPlayingRef.current = false;
    reviewGenRef.current += 1;
    setReviewPlaying(false);
    clearGameReview();
    setExplore(null);
    playRef.current = null;
    setPlay(null);
    setSetup(null);
    void stopEngine();
    setAnalyzing(false);
    setGame({
      board,
      side,
      moves,
      viewPly: moves.length,
      startFen: start,
      lastMove: lastMoveFromUci(
        parsed.moves.length > 0
          ? parsed.moves[parsed.moves.length - 1]
          : undefined,
      ),
      headers,
      result,
      storeId: null,
      storeSource: null,
      pinned: false,
    });
    setSelected(null);
    setHints([]);
    setMateBanner(null);
    const extra =
      (parsed.gameCount ?? 1) > 1
        ? ` · 文件含 ${parsed.gameCount} 局，已载入第 1 局（多局请用棋谱库导入）`
        : "";
    setStatus(`已导入 ${moves.length} 手 · 可点着法复盘${extra}`);
    return true;
  }, [clearGameReview]);

  const openGameRecord = useCallback((rec: GameRecord) => {
    const start = rec.startFen || START_FEN;
    const ucis = rec.movesUci.trim()
      ? rec.movesUci.trim().split(/\s+/)
      : [];
    const moves = annotateMoves(start, ucis);
    const storeSource =
      rec.source === "history" || rec.source === "library"
        ? rec.source
        : "library";
    void (async () => {
      const end = (await replayToPly(start, ucis, ucis.length)) ?? start;
      const p = parseFen(end);
      setGame({
        board: p.board,
        side: p.side,
        moves,
        viewPly: moves.length,
        startFen: start,
        lastMove: lastMoveFromUci(
          ucis.length > 0 ? ucis[ucis.length - 1] : undefined,
        ),
        headers: headersFromRecord(rec),
        result: rec.result || "*",
        storeId: rec.id,
        storeSource,
        pinned: rec.pinned,
      });
      setExplore(null);
      playRef.current = null;
      setPlay(null);
      setSetup(null);
      reviewPlayingRef.current = false;
      reviewGenRef.current += 1;
      setReviewPlaying(false);
      const snap = parseReviewJson(rec.reviewJson);
      if (snap) {
        const gen = ++gameReviewGenRef.current;
        const restored = runtimeFromSnapshot(snap, gen);
        gameReviewRef.current = restored;
        setGameReview(restored);
      } else {
        clearGameReview();
      }
      setSelected(null);
      setHints([]);
      setLiveLines([]);
      setMateBanner(null);
      void stopEngine();
      setAnalyzing(false);
      setStatus(
        `已打开 ${rec.red || "红方"} vs ${rec.black || "黑方"} · ${moves.length} 手${
          rec.pinned ? " · 已收藏" : ""
        }${snap ? " · 已恢复棋谱分析" : ""}`,
      );
    })();
  }, [clearGameReview]);

  const applyGameInfo = useCallback(
    async (fields: Parameters<typeof headersFromGameInfo>[0]) => {
      const { headers, result } = headersFromGameInfo(fields, game.headers);
      setGame((g) => ({ ...g, headers, result }));
      setStatus("棋局信息已更新");
    },
    [game.headers],
  );

  const deleteLastMove = useCallback(async () => {
    if (explore) {
      setStatus("推演中请先退出再删主谱末手");
      return;
    }
    pauseReview();
    const g = gameRef.current;
    if (g.moves.length < 1) {
      setStatus("没有可删除的着法");
      return;
    }
    const nextMoves = g.moves.slice(0, -1);
    const ucis = nextMoves.map((m) => m.uci);
    const end =
      (await replayToPly(g.startFen, ucis, ucis.length)) ?? g.startFen;
    const p = parseFen(end);
    setGame({
      ...g,
      board: p.board,
      side: p.side,
      moves: nextMoves,
      viewPly: nextMoves.length,
      lastMove: lastMoveFromUci(
        ucis.length > 0 ? ucis[ucis.length - 1] : undefined,
      ),
    });
    clearGameReview();
    setSelected(null);
    setHints([]);
    setLiveLines([]);
    setMateBanner(null);
    setStatus(`已删除末手 · 剩 ${nextMoves.length} 手`);
  }, [clearGameReview, explore, pauseReview]);

  const truncateToViewPly = useCallback(async () => {
    if (explore) {
      setStatus("推演中请先退出再截断主谱");
      return;
    }
    pauseReview();
    const g = gameRef.current;
    if (g.viewPly >= g.moves.length) {
      setStatus("已在末手，无需截断");
      return;
    }
    const nextMoves = g.moves.slice(0, g.viewPly);
    const ucis = nextMoves.map((m) => m.uci);
    const end =
      (await replayToPly(g.startFen, ucis, ucis.length)) ?? g.startFen;
    const p = parseFen(end);
    setGame({
      ...g,
      board: p.board,
      side: p.side,
      moves: nextMoves,
      viewPly: nextMoves.length,
      lastMove: lastMoveFromUci(
        ucis.length > 0 ? ucis[ucis.length - 1] : undefined,
      ),
    });
    clearGameReview();
    setSelected(null);
    setHints([]);
    setLiveLines([]);
    setMateBanner(null);
    setStatus(`已截断到第 ${nextMoves.length} 手`);
  }, [clearGameReview, explore, pauseReview]);

  const importPgn = useCallback(() => {
    setPgnPaste("");
    setPgnPasteOpen(true);
  }, []);

  const importPgnFile = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const onPgnFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      const text = await file.text();
      await importPgnText(text);
    },
    [importPgnText],
  );

  const openLibrary = useCallback((scope: GameLibraryScope = "all") => {
    setLibraryScope(scope);
    setLibraryOpen(true);
  }, []);

  const evalsCpForExport = useCallback((): (number | null)[] | undefined => {
    const rt = gameReviewRef.current;
    if (rt.status !== "done" || rt.evals.length < 2) return undefined;
    return rt.evals.slice(1).map((e) => (e ? e.redCp : null));
  }, []);

  const doExportPgn = useCallback(async () => {
    const text =
      (await exportPgn(
        game.moves.map((m) => m.uci),
        game.result || "*",
        game.headers,
        evalsCpForExport(),
      )) ?? game.moves.map((m) => m.uci).join(" ");
    void navigator.clipboard?.writeText(text);
    setStatus("棋谱已复制");
  }, [evalsCpForExport, game.headers, game.moves, game.result]);

  const doExportPgnFile = useCallback(async () => {
    if (game.moves.length < 1) {
      setStatus("当前无着法可导出");
      return;
    }
    const text =
      (await exportPgn(
        game.moves.map((m) => m.uci),
        game.result || "*",
        game.headers,
        evalsCpForExport(),
      )) ?? "";
    if (!text) {
      setStatus("导出失败（需桌面端）");
      return;
    }
    const path = await gamesSavePgnText(text);
    if (!path) {
      setStatus("已取消导出");
      return;
    }
    setStatus(`已导出：${path}`);
  }, [evalsCpForExport, game]);

  const doCloud = useCallback(async () => {
    const res = await cloudQuery(fen);
    if (!res) {
      setStatus("云库需桌面端与网络");
      return;
    }
    setCloudText(res.raw.slice(0, 200));
    setStatus(`云库 ${res.status} · ${res.moves.length} 着`);
  }, [fen]);

  selectPlyRef.current = (ply: number) => selectPly(ply);

  const toggleFlip = useCallback(() => {
    setFlipped((f) => !f);
    setStatus("已翻转棋盘");
  }, []);

  const toggleSidebar = useCallback(() => {
    setSidebarOpen((o) => {
      const next = !o;
      setStatus(next ? "已显示侧栏" : "已隐藏侧栏");
      return next;
    });
  }, []);

  const actions: PaletteAction[] = useMemo(
    () => [
      {
        id: "analysis.start",
        label: "开始分析",
        hint: "引擎",
        run: () => void runAnalysis(),
      },
      {
        id: "analysis.stop",
        label: "停止分析",
        hint: "引擎",
        run: () => void stopAnalysis(),
      },
      {
        id: "explore.enter",
        label: explore ? "退出推演" : "进入推演",
        hint: "推演",
        run: () => {
          if (explore) exitExplore();
          else void enterExplore();
        },
      },
      {
        id: "explore.commit",
        label: "采用推演到主线",
        hint: "推演",
        run: () => commitExplore(),
      },
      {
        id: "explore.best",
        label: "走出引擎最佳着",
        hint: "推演 · Space",
        run: () => void playEngineBestInExplore(),
      },
      {
        id: "play.start",
        label: play ? "退出人机对弈" : "人机对弈",
        hint: "人机",
        run: () => {
          if (play) exitPlay();
          else openNewGameDialog("play");
        },
      },
      {
        id: "play.takeback",
        label: "悔棋",
        hint: "人机",
        run: () => void takebackPlay(),
      },
      {
        id: "play.peek",
        label: play?.peekAnalysis ? "关闭偷看思路" : "偷看思路",
        hint: "人机",
        run: () => togglePlayPeek(),
      },
      {
        id: "play.force",
        label: "立即走棋",
        hint: "人机 · Space",
        run: () => void forceEngineMove(),
      },
      {
        id: "play.analyze",
        label: "分析本局",
        hint: "人机 · 棋谱分析",
        run: () => analyzeThisGame(),
      },
      {
        id: "review.game",
        label: "棋谱分析",
        hint: "整局复盘",
        run: () => void startGameReview(),
      },
      {
        id: "review.cancel",
        label: "取消棋谱分析",
        hint: "整局复盘",
        run: () => void cancelGameReview(),
      },
      {
        id: "settings.open",
        label: "打开配置",
        hint: "设置",
        run: () => openSettings("engine"),
      },
      {
        id: "settings.display",
        label: "界面字号",
        hint: "显示",
        run: () => openSettings("display"),
      },
      {
        id: "settings.connect",
        label: "连线",
        hint: "连线",
        run: () => openSettings("connect"),
      },
      {
        id: "settings.about",
        label: "关于 / 版本",
        hint: "关于",
        run: () => openSettings("about"),
      },
      {
        id: "app.checkUpdate",
        label: "检查更新",
        hint: "关于",
        run: () => {
          openSettings("about");
          setCheckUpdateNonce((n) => n + 1);
        },
      },
      {
        id: "sidebar.toggle",
        label: sidebarOpen ? "隐藏侧栏" : "显示侧栏",
        hint: "布局",
        run: () => toggleSidebar(),
      },
      {
        id: "position.reset",
        label: "新开 / 导入",
        hint: "棋盘",
        run: () => openNewGameDialog("analysis"),
      },
      {
        id: "position.import",
        label: "导入棋谱…",
        hint: "新开",
        run: () => openNewGameDialog("import"),
      },
      {
        id: "position.setup",
        label: setup ? "完成摆子" : "仅将帅后摆子",
        hint: "摆子",
        run: () => {
          if (setup) completeSetup();
          else enterSetupKingsOnly();
        },
      },
      ...(setup
        ? [
            {
              id: "position.setupCancel",
              label: "取消摆子",
              hint: "摆子",
              run: () => cancelSetup(),
            } satisfies PaletteAction,
          ]
        : []),
      {
        id: "ply.first",
        label: "到开局",
        hint: "Home",
        run: () => void navigatePly(0),
      },
      {
        id: "ply.prev",
        label: "上一手局面",
        hint: "←",
        run: () => void navigatePly(Math.max(0, displayViewPly - 1)),
      },
      {
        id: "ply.next",
        label: "下一手局面",
        hint: "→",
        run: () =>
          void navigatePly(
            Math.min(displayMoves.length, displayViewPly + 1),
          ),
      },
      {
        id: "ply.last",
        label: "到末手",
        hint: "End",
        run: () => void navigatePly(displayMoves.length),
      },
      {
        id: "ply.jumpBack",
        label: "回退十手",
        hint: "PageUp",
        run: () =>
          void navigatePly(Math.max(0, displayViewPly - REVIEW_JUMP_PLIES)),
      },
      {
        id: "ply.jumpForward",
        label: "前进十手",
        hint: "PageDown",
        run: () =>
          void navigatePly(
            Math.min(displayMoves.length, displayViewPly + REVIEW_JUMP_PLIES),
          ),
      },
      {
        id: "ply.reviewToggle",
        label: reviewPlaying ? "暂停自动回放" : "自动回放",
        hint: "Space",
        run: () => void toggleReview(),
      },
      {
        id: "ply.reviewSpeed",
        label: `回放速度 · ${REVIEW_SPEED_LABEL[reviewSpeed]}`,
        hint: "慢/中/快",
        run: () => cycleReviewSpeed(),
      },
      {
        id: "board.flip",
        label: "翻转棋盘",
        hint: "棋盘 · F",
        run: () => toggleFlip(),
      },
      {
        id: "game.editInfo",
        label: "编辑棋局",
        hint: "棋谱",
        run: () => setGameInfoOpen(true),
      },
      {
        id: "game.newOrImport",
        label: "新开或导入…",
        hint: "编辑",
        run: () => openNewGameDialog("analysis"),
      },
      {
        id: "game.save",
        label: "保存棋局",
        hint: "棋谱库",
        run: () => void saveCurrentGame(),
      },
      {
        id: "game.saveAsLibrary",
        label: "另存到棋谱库",
        hint: "棋谱库",
        run: () => void saveAsLibrary(),
      },
      {
        id: "game.favorite",
        label: game.pinned ? "取消收藏" : "收藏棋局",
        hint: "收藏",
        run: () => void toggleFavorite(),
      },
      {
        id: "game.favorites",
        label: "收藏列表",
        hint: "收藏",
        run: () => openLibrary("pinned"),
      },
      {
        id: "game.deleteLast",
        label: "删除末手",
        hint: "棋谱",
        run: () => void deleteLastMove(),
      },
      {
        id: "game.truncateView",
        label: "截断到当前回顾手",
        hint: "棋谱",
        run: () => void truncateToViewPly(),
      },
      {
        id: "fen.edit",
        label: "编辑局面",
        hint: "棋盘 · FEN",
        run: () => setFenEditOpen(true),
      },
      {
        id: "fen.fromImage",
        label: "从图片识别局面",
        hint: "编辑 · 对话框",
        run: () => setImageBoardOpen(true),
      },
      {
        id: "fen.apply",
        label: "应用局面草稿",
        hint: "棋盘",
        run: () => loadFen(fenDraft),
      },
      {
        id: "fen.copy",
        label: "复制当前局面",
        hint: "剪贴板",
        run: () => {
          void navigator.clipboard?.writeText(fen).then(() => setStatus("局面已复制"));
        },
      },
      {
        id: "fen.fromClipboardImage",
        label: "粘贴棋盘图为局面",
        hint: "剪贴板 · ⌘⇧V",
        run: () => void importBoardImageClipboard(),
      },
      {
        id: "pgn.import",
        label: "导入棋谱",
        hint: "棋谱",
        run: () => void importPgn(),
      },
      {
        id: "pgn.importFile",
        label: "导入棋谱文件",
        hint: "棋谱",
        run: importPgnFile,
      },
      {
        id: "pgn.export",
        label: "导出棋谱",
        hint: "剪贴板",
        run: () => void doExportPgn(),
      },
      {
        id: "pgn.exportFile",
        label: "导出棋谱文件",
        hint: "棋谱库",
        run: () => void doExportPgnFile(),
      },
      {
        id: "games.history",
        label: "历史对局",
        hint: "棋谱库",
        run: () => openLibrary("history"),
      },
      {
        id: "games.library",
        label: "棋谱库",
        hint: "棋谱库",
        run: () => openLibrary("library"),
      },
      {
        id: "games.importLibrary",
        label: "导入到棋谱库",
        hint: "棋谱库",
        run: () => {
          void (async () => {
            const ids = await gamesImportPgnFile("library");
            if (ids.length === 0) {
              setStatus("已取消或未导入");
              return;
            }
            setStatus(`已导入 ${ids.length} 局到棋谱库`);
            openLibrary("library");
          })();
        },
      },
      {
        id: "games.saveHistory",
        label: "保存到历史",
        hint: "历史",
        run: () => {
          void saveCurrentToHistory("played").then((ok) => {
            setStatus(ok ? "已保存到历史" : "保存失败（空棋谱或非桌面端）");
          });
        },
      },
      {
        id: "cloud.query",
        label: "查询云库",
        hint: "云库",
        run: () => void doCloud(),
      },
    ],
    [
      analyzeThisGame,
      cancelGameReview,
      cancelSetup,
      commitExplore,
      completeSetup,
      deleteLastMove,
      doCloud,
      doExportPgn,
      doExportPgnFile,
      enterExplore,
      enterSetupKingsOnly,
      exitExplore,
      exitPlay,
      explore,
      fen,
      fenDraft,
      displayMoves.length,
      displayViewPly,
      forceEngineMove,
      importBoardImageClipboard,
      importPgn,
      importPgnFile,
      loadFen,
      openLibrary,
      openNewGameDialog,
      startGameReview,
      openSettings,
      play,
      playEngineBestInExplore,
      runAnalysis,
      saveAsLibrary,
      saveCurrentGame,
      saveCurrentToHistory,
      navigatePly,
      cycleReviewSpeed,
      reviewPlaying,
      reviewSpeed,
      setup,
      sidebarOpen,
      stopAnalysis,
      takebackPlay,
      toggleFavorite,
      toggleFlip,
      togglePlayPeek,
      toggleReview,
      toggleSidebar,
      truncateToViewPly,
      game.pinned,
    ],
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      if (typing || paletteOpen) return;
      const g = gameRef.current;
      const ex = exploreRef.current;
      const ply = ex?.viewPly ?? g.viewPly;
      const len = ex?.moves.length ?? g.moves.length;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        pauseReview();
        void selectPlyRef.current(Math.max(0, ply - 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        pauseReview();
        void selectPlyRef.current(Math.min(len, ply + 1));
      } else if (e.key === "Home") {
        e.preventDefault();
        pauseReview();
        void selectPlyRef.current(0);
      } else if (e.key === "End") {
        e.preventDefault();
        pauseReview();
        void selectPlyRef.current(len);
      } else if (e.key === "PageUp") {
        e.preventDefault();
        pauseReview();
        void selectPlyRef.current(Math.max(0, ply - REVIEW_JUMP_PLIES));
      } else if (e.key === "PageDown") {
        e.preventDefault();
        pauseReview();
        void selectPlyRef.current(Math.min(len, ply + REVIEW_JUMP_PLIES));
      } else if (e.key === " " && ex) {
        e.preventDefault();
        void playEngineBestInExplore();
      } else if (e.key === " " && playRef.current?.engineThinking) {
        e.preventDefault();
        void forceEngineMove();
      } else if (e.key === " " && !ex && !playRef.current) {
        e.preventDefault();
        void toggleReview();
      } else if (e.key.toLowerCase() === "f" && !mod) {
        e.preventDefault();
        toggleFlip();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === "v") {
        e.preventDefault();
        void importBoardImageClipboard();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    forceEngineMove,
    importBoardImageClipboard,
    paletteOpen,
    pauseReview,
    playEngineBestInExplore,
    toggleReview,
    toggleFlip,
  ]);

  return (
    <div
      className={`xq-app${sidebarOpen ? "" : " xq-app--sidebar-collapsed"}${
        explore ? " xq-app--explore" : ""
      }${play ? " xq-app--play" : ""}${setup ? " xq-app--setup" : ""}`}
    >
      <header className="xq-titlebar">
        <div className="xq-brand">
          <span className="xq-brand__name">象棋X</span>
          <span className="xq-brand__sub">XiangqiX</span>
          {!IS_TAURI ? (
            <span className="xq-brand__badge" title="浏览器预览（无本机引擎）">
              预览
            </span>
          ) : null}
        </div>
        <div className="xq-titlebar__actions">
          <div className="xq-titlebar__group" role="group" aria-label="分析">
            {play ? (
              <>
                <button
                  type="button"
                  className={
                    play.engineThinking ? "xq-btn xq-btn--primary" : "xq-btn"
                  }
                  disabled={!play.engineThinking}
                  title="立即走棋 · Space"
                  aria-label="立即走棋"
                  onClick={() => void forceEngineMove()}
                >
                  立即走棋
                </button>
                <button
                  type="button"
                  className={
                    play.peekAnalysis ? "xq-btn xq-btn--mode" : "xq-btn"
                  }
                  aria-pressed={play.peekAnalysis}
                  title="偷看引擎思路（单 PV）"
                  onClick={() => togglePlayPeek()}
                >
                  {play.peekAnalysis ? "关闭偷看" : "偷看思路"}
                </button>
                <button
                  type="button"
                  className="xq-btn xq-btn--mode"
                  aria-pressed
                  title="退出人机对弈"
                  onClick={() => exitPlay()}
                >
                  退出人机
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={
                    analyzing ? "xq-btn" : "xq-btn xq-btn--primary"
                  }
                  aria-pressed={analyzing}
                  title={analyzing ? "停止分析" : "开始分析"}
                  aria-label={analyzing ? "停止分析" : "开始分析"}
                  onClick={() =>
                    analyzing ? void stopAnalysis() : void runAnalysis()
                  }
                >
                  {analyzing ? "停止分析" : "开始分析"}
                </button>
                <button
                  type="button"
                  className={explore ? "xq-btn xq-btn--mode" : "xq-btn"}
                  disabled={(spectateLocked && !explore) || !!play}
                  aria-pressed={!!explore}
                  title={
                    explore
                      ? "退出推演（主谱不变）"
                      : spectateLocked
                        ? "观棋连线中不可推演"
                        : "推演：替红黑双方试走，不改主谱"
                  }
                  onClick={() => {
                    if (explore) exitExplore();
                    else void enterExplore();
                  }}
                >
                  {explore ? "退出推演" : "推演"}
                </button>
              </>
            )}
          </div>
          <div className="xq-titlebar__group" role="group" aria-label="编辑">
            <div className="xq-menu">
              <button
                type="button"
                className="xq-btn"
                aria-expanded={editMenuOpen}
                aria-haspopup="menu"
                onClick={() => setEditMenuOpen((o) => !o)}
                onBlur={(e) => {
                  const next = e.relatedTarget as Node | null;
                  if (!e.currentTarget.parentElement?.contains(next)) {
                    setEditMenuOpen(false);
                  }
                }}
              >
                编辑
              </button>
              {editMenuOpen ? (
                <div className="xq-menu__list" role="menu">
                  <button
                    type="button"
                    className="xq-menu__item"
                    role="menuitem"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setEditMenuOpen(false);
                      openNewGameDialog("analysis");
                    }}
                  >
                    新开或导入…
                  </button>
                  <button
                    type="button"
                    className="xq-menu__item"
                    role="menuitem"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setEditMenuOpen(false);
                      setGameInfoOpen(true);
                    }}
                  >
                    编辑棋局
                  </button>
                  <button
                    type="button"
                    className="xq-menu__item"
                    role="menuitem"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setEditMenuOpen(false);
                      void toggleFavorite();
                    }}
                  >
                    {game.pinned ? "取消收藏" : "收藏棋局"}
                  </button>
                  <button
                    type="button"
                    className="xq-menu__item"
                    role="menuitem"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setEditMenuOpen(false);
                      setFenEditOpen(true);
                    }}
                  >
                    编辑局面
                  </button>
                  <button
                    type="button"
                    className="xq-menu__item"
                    role="menuitem"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setEditMenuOpen(false);
                      setImageBoardOpen(true);
                    }}
                  >
                    从图片识别
                  </button>
                </div>
              ) : null}
            </div>
          </div>
          <div className="xq-titlebar__group" role="group" aria-label="连线">
            <button
              type="button"
              className="xq-btn"
              onClick={() => openSettings("connect")}
              aria-pressed={connectActive.running}
              title={
                connectActive.running
                  ? "连线运行中 · 打开连线面板"
                  : "打开连线"
              }
            >
              {connectActive.running ? "连线中" : "连线"}
            </button>
          </div>
          <div className="xq-titlebar__group" role="group" aria-label="工具">
            <button
              type="button"
              className="xq-btn xq-btn--icon"
              onClick={() => openSettings("engine")}
              title="配置"
              aria-label="配置"
            >
              ⚙
            </button>
            <button
              type="button"
              className="xq-btn xq-btn--icon"
              onClick={() => setPaletteOpen(true)}
              title="命令面板 · Ctrl/Cmd+K"
              aria-label="命令面板 · Ctrl/Cmd+K"
            >
              ⌘
            </button>
          </div>
        </div>
      </header>

      <div className="xq-shell">
        <main className="xq-canvas" aria-label="棋盘区">
          <div className="xq-board-stage">
            <div className={setup ? "xq-setup-row" : undefined}>
              <div
                className={
                  mainEvalCp != null
                    ? "xq-board-with-eval xq-board-with-eval--bar"
                    : "xq-board-with-eval xq-board-with-eval--bar xq-board-with-eval--idle"
                }
              >
                <div
                  className="xq-eval-bar-slot"
                  aria-hidden={mainEvalCp == null}
                >
                  <EvalBar
                    scoreCp={mainEvalCp}
                    sideToMove={displaySide}
                    flipped={flipped}
                  />
                </div>
                <Board
                  board={displayBoard}
                  selected={selected}
                  lastMove={displayLastMove}
                  hints={hints}
                  arrows={arrows}
                  flipped={flipped}
                  sideToMove={displaySide}
                  rejectSq={rejectSq}
                  checkSq={checkSq}
                  moveAnim={moveAnim}
                  interactive={
                    !spectateLocked &&
                    !(play?.engineThinking)
                  }
                  onSquareClick={onSquareClick}
                />
              </div>
              {setup ? (
                <SetupTray
                  board={game.board}
                  hand={setup.hand}
                  sideToMove={setup.sideToMove}
                  onSelectPiece={(piece) => {
                    // Holding a king lifted from the board: put it back before
                    // taking an inventory piece (kings are not in the tray).
                    if (
                      setup.hand &&
                      setup.handFrom &&
                      (setup.hand === "K" || setup.hand === "k")
                    ) {
                      const from = setup.handFrom;
                      const held = setup.hand;
                      setGame((g) => {
                        const board = cloneBoard(g.board);
                        board[from.rank][from.file] = held;
                        return {
                          ...g,
                          board,
                          side: setup.sideToMove,
                          lastMove: null,
                        };
                      });
                    }
                    setSetup((s) =>
                      s
                        ? {
                            ...s,
                            hand: piece,
                            handFrom: null,
                          }
                        : s,
                    );
                    setSelected(null);
                    setHints([]);
                    if (piece) setStatus(`已选 ${pieceLabel(piece)}`);
                    else setStatus("已取消选择");
                  }}
                  onSideToMove={(side) => {
                    setSetup((s) => (s ? { ...s, sideToMove: side } : s));
                    setGame((g) => ({ ...g, side }));
                  }}
                  onClearBoard={clearSetupBoard}
                  onLoadStart={loadSetupStartPosition}
                  onDone={completeSetup}
                  onCancel={cancelSetup}
                />
              ) : null}
            </div>
            {explore ? (
              <p className="xq-explore-cue" role="status">
                推演中 · 退出不改主谱
              </p>
            ) : null}
            {play ? (
              <div className="xq-play-cue" role="status">
                <p>
                  人机对弈 · 我方
                  {play.humanSide === "red" ? "红" : "黑"} ·{" "}
                  {difficultyById(play.difficultyId).label}
                  {play.engineThinking ? " · 引擎思考中" : ""}
                </p>
                <div className="xq-play-cue__actions">
                  <button
                    type="button"
                    className="xq-btn"
                    disabled={game.moves.length === 0}
                    onClick={() => void takebackPlay()}
                  >
                    悔棋
                  </button>
                  <button
                    type="button"
                    className="xq-btn"
                    onClick={() => analyzeThisGame()}
                  >
                    分析本局
                  </button>
                </div>
              </div>
            ) : null}
            <BoardNav
              viewPly={displayViewPly}
              moveCount={displayMoves.length}
              flipped={flipped}
              reviewPlaying={reviewPlaying}
              reviewSpeed={reviewSpeed}
              onFirst={() => void navigatePly(0)}
              onPrev={() =>
                void navigatePly(Math.max(0, displayViewPly - 1))
              }
              onNext={() =>
                void navigatePly(
                  Math.min(displayMoves.length, displayViewPly + 1),
                )
              }
              onLast={() => void navigatePly(displayMoves.length)}
              onJumpBack={() =>
                void navigatePly(
                  Math.max(0, displayViewPly - REVIEW_JUMP_PLIES),
                )
              }
              onJumpForward={() =>
                void navigatePly(
                  Math.min(
                    displayMoves.length,
                    displayViewPly + REVIEW_JUMP_PLIES,
                  ),
                )
              }
              onToggleReview={() => void toggleReview()}
              onCycleReviewSpeed={cycleReviewSpeed}
              onFlip={toggleFlip}
              onNewGame={() => openNewGameDialog(play ? "play" : "analysis")}
            />
            {!explore &&
            !play &&
            !setup &&
            (gameReview.status === "running" ||
              gameReview.status === "done" ||
              gameReview.evals.some(Boolean)) ? (
              <EvalGraph
                evals={gameReview.evals}
                currentPly={displayViewPly}
                onSelectPly={(ply) => void navigatePly(ply)}
                progressLabel={
                  gameReview.status === "running"
                    ? `${gameReview.donePlies}/${gameReview.totalPlies}`
                    : null
                }
              />
            ) : null}
            {mateBanner ? (
              <div className="xq-mate-banner" role="alertdialog" aria-live="assertive">
                <p className="xq-mate-banner__text">{mateBanner}</p>
                {play ? (
                  <button
                    type="button"
                    className="xq-btn xq-btn--primary"
                    onClick={() => analyzeThisGame()}
                  >
                    分析本局
                  </button>
                ) : null}
                <button
                  type="button"
                  className="xq-btn"
                  onClick={() => setMateBanner(null)}
                >
                  知道了
                </button>
              </div>
            ) : null}
          </div>
        </main>

        {sidebarOpen ? (
          <aside className="xq-sidebar" aria-label="分析侧栏">
            <button
              type="button"
              className="xq-sidebar__collapse"
              onClick={toggleSidebar}
              title="隐藏侧栏"
              aria-label="隐藏侧栏"
            >
              ‹
            </button>
            <MoveList
              moves={displayMoves}
              currentPly={displayViewPly}
              onSelectPly={(ply) => void navigatePly(ply)}
              badge={
                setup
                  ? "摆子"
                  : explore
                    ? "推演"
                    : play
                      ? "人机"
                      : undefined
              }
              emptyHint={
                explore
                  ? "推演中 · 点击棋子替红黑双方试走"
                  : play
                    ? `人机对弈 · 请走${play.humanSide === "red" ? "红" : "黑"}方`
                    : "点击己方棋子再点目标格走子"
              }
              onCommit={explore ? commitExplore : undefined}
              onExit={
                explore
                  ? exitExplore
                  : play
                    ? () => exitPlay()
                    : undefined
              }
              exitLabel={play && !explore ? "退出人机" : "退出推演"}
              summary={
                explore || play
                  ? undefined
                  : gameSummary(game.headers, game.result, game.pinned)
              }
              onEditGame={
                explore || play ? undefined : () => setGameInfoOpen(true)
              }
              pinned={explore || play ? false : game.pinned}
              onToggleFavorite={
                explore || play ? undefined : () => void toggleFavorite()
              }
              qualityByPly={
                explore || play || gameReview.annotations.length === 0
                  ? undefined
                  : qualityByPly
              }
            />
            {!explore && !play ? (
              <GameReviewPanel
                review={gameReview}
                profile={gameReviewProfile}
                onProfile={setGameReviewProfile}
                onSelectPly={(ply) => void navigatePly(ply)}
                onCancel={() => void cancelGameReview()}
                onStart={
                  gameReview.status === "done"
                    ? () => void startGameReview()
                    : undefined
                }
                moveLabel={(ply, ann) => {
                  const m = game.moves.find((x) => x.ply === ply);
                  return m?.san ?? ann.played;
                }}
              />
            ) : null}
            {play && !play.peekAnalysis ? (
              <p className="xq-engine__hint">
                人机对弈中 · 默认隐藏推荐箭头。顶栏可开「偷看思路」。
              </p>
            ) : (
              <EnginePanel
                analyzing={analyzing && gameReview.status !== "running"}
                onConfigure={() => openSettings("engine")}
                lines={lines}
                realEngine={useRealEngine}
                thinkMode={thinkMode}
                fen={fen}
                onPvClick={onPvClick}
              />
            )}
            {cloudText ? (
              <p className="xq-engine__hint xq-sidebar__cloud">{cloudText}</p>
            ) : null}
          </aside>
        ) : (
          <button
            type="button"
            className="xq-sidebar__reopen"
            onClick={toggleSidebar}
            title="显示侧栏"
            aria-label="显示侧栏"
          >
            ›
          </button>
        )}
      </div>

      <footer className="xq-status" role="status">
        <span className="xq-status__msg">{status}</span>
        <span className="xq-status__meta" title={fen}>
          {setup
            ? "摆子 · "
            : explore
              ? "推演 · "
              : play
                ? "人机 · "
                : ""}
          {(setup?.sideToMove ?? displaySide) === "red" ? "红走" : "黑走"} ·{" "}
          {displayViewPly}/
          {displayMoves.length}
        </span>
      </footer>

      <input
        ref={fileInputRef}
        type="file"
        accept=".pgn,text/plain"
        hidden
        onChange={(e) => void onPgnFile(e.target.files?.[0])}
      />

      <CommandPalette
        open={paletteOpen}
        actions={actions}
        onClose={() => setPaletteOpen(false)}
      />

      <EngineSettings
        open={settingsOpen}
        tab={settingsTab}
        onTab={setSettingsTab}
        checkUpdateNonce={checkUpdateNonce}
        path={enginePath}
        workDir={engineWorkDir}
        evalFile={evalFile}
        threads={threads}
        hashMb={hashMb}
        rememberFen={rememberFen}
        multipv={multipv}
        thinkMode={thinkMode}
        thinktimeSec={thinktimeSec}
        thinkdepth={thinkdepth}
        ponder={ponder}
        uiScale={uiScale}
        soundEnabled={soundEnabled}
        playHumanSide={playHumanSidePref}
        playDifficulty={playDifficultyPref}
        playPeekAnalysis={playPeekPref}
        onPath={setEnginePath}
        onWorkDir={setEngineWorkDir}
        onEvalFile={setEvalFile}
        onThreads={setThreads}
        onHashMb={setHashMb}
        onRememberFen={setRememberFen}
        onMultipv={setMultipv}
        onThinkMode={setThinkMode}
        onThinktimeSec={setThinktimeSec}
        onThinkdepth={setThinkdepth}
        onPonder={setPonder}
        onUiScale={setUiScale}
        onSoundEnabled={setSoundEnabled}
        onPlayHumanSide={onPlayHumanSidePref}
        onPlayDifficulty={onPlayDifficultyPref}
        onPlayPeekAnalysis={onPlayPeekPref}
        onPickBinary={() => {
          void pickEngineBinary().then((p) => {
            if (p) setEnginePath(p);
          });
        }}
        onPickEval={() => {
          void pickEvalFile().then((p) => {
            if (p) setEvalFile(p);
          });
        }}
        onInstallRecommended={() => void runInstallRecommended()}
        onOpenReleasePage={() => {
          void openPikafishReleasePage();
        }}
        installBusy={installBusy}
        engineReady={useRealEngine}
        onSave={() => void saveEngineSettings()}
        onClose={() => setSettingsOpen(false)}
        onApplyFen={loadFen}
        onStatus={setStatus}
        onSpectateFen={onSpectateFen}
        onConnectActiveChange={onConnectActiveChange}
        requestBestmove={async (connectFen) => {
          if (IS_TAURI && !useRealEngine) {
            setStatus("自动走棋需要已配置引擎");
            return null;
          }
          if (!useRealEngine && allowMock) {
            return null;
          }
          try {
            await startEngine();
            await applyEngineOptions();
            const result = await analyzeFen({
              fen: connectFen,
              multipv: 1,
              ponder: false,
              thinktype: 0,
              thinktimeSec: Math.min(thinktimeSec, 2),
              movetimeMs: Math.min(thinktimeSec, 2) * 1000,
            });
            if (result.lines.length) setLiveLines(result.lines);
            return result.bestmove || null;
          } catch (e) {
            setStatus(`自动走棋分析失败：${String(e)}`);
            return null;
          }
        }}
      />

      <EngineOnboard
        open={onboardOpen}
        busy={installBusy}
        progressText={installProgressText}
        progressPct={installProgressPct}
        error={installError}
        onInstall={() => void runInstallRecommended()}
        onBrowse={() => {
          setOnboardOpen(false);
          openSettings("engine");
        }}
        onOpenRelease={() => {
          void openPikafishReleasePage();
        }}
        onDismiss={() => setOnboardOpen(false)}
      />

      <ImageBoardDialog
        open={imageBoardOpen}
        onClose={() => setImageBoardOpen(false)}
        onStatus={setStatus}
        onLoaded={(nextFen, startAnalysis) => {
          loadFen(nextFen);
          if (startAnalysis) {
            window.setTimeout(() => {
              void runAnalysis();
            }, 0);
          }
        }}
      />

      <NewGameDialog
        open={newGameOpen}
        initialMode={newGameInitialMode}
        humanSide={playHumanSidePref}
        difficultyId={playDifficultyPref}
        canFromCurrent={
          game.moves.length > 0 || game.startFen.trim() !== START_FEN
        }
        onClose={() => setNewGameOpen(false)}
        onStartAnalysis={() => {
          resetPosition();
        }}
        onStartSetup={() => {
          enterSetupKingsOnly();
        }}
        onEditFen={() => {
          setFenDraft(fen);
          setFenEditOpen(true);
        }}
        onStartPlay={(opts) => enterPlay(opts)}
        onImportPgnText={(text) => importPgnText(text)}
        onImportPgnFile={() => {
          importPgnFile();
        }}
        onImportImage={() => {
          setImageBoardOpen(true);
        }}
        onOpenLibrary={() => {
          openLibrary("library");
        }}
      />

      {fenEditOpen ? (
        <div
          className="xq-modal"
          role="dialog"
          aria-modal="true"
          aria-label="编辑局面"
        >
          <div className="xq-modal__card">
            <header className="xq-panel__head">
              <h2>编辑局面</h2>
              <button
                type="button"
                className="xq-btn"
                onClick={() => setFenEditOpen(false)}
              >
                关闭
              </button>
            </header>
            <p className="xq-engine__hint">粘贴 FEN 后应用；也可复制当前局面。</p>
            <textarea
              className="xq-fen"
              rows={4}
              value={fenDraft}
              onChange={(e) => setFenDraft(e.target.value)}
            />
            <div className="xq-engine__actions">
              <button
                type="button"
                className="xq-btn xq-btn--primary"
                onClick={() => {
                  loadFen(fenDraft);
                  setFenEditOpen(false);
                }}
              >
                应用局面
              </button>
              <button
                type="button"
                className="xq-btn"
                onClick={() => {
                  void navigator.clipboard?.writeText(fen).then(() => {
                    setStatus("局面已复制");
                  });
                }}
              >
                复制当前
              </button>
              <button
                type="button"
                className="xq-btn"
                onClick={() => {
                  setFenEditOpen(false);
                  openNewGameDialog("analysis");
                }}
              >
                新开一局
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {pgnPasteOpen ? (
        <div
          className="xq-modal"
          role="dialog"
          aria-modal="true"
          aria-label="导入棋谱"
        >
          <div className="xq-modal__card">
            <header className="xq-panel__head">
              <h2>导入棋谱</h2>
              <button
                type="button"
                className="xq-btn"
                onClick={() => setPgnPasteOpen(false)}
              >
                关闭
              </button>
            </header>
            <textarea
              className="xq-fen"
              rows={8}
              value={pgnPaste}
              onChange={(e) => setPgnPaste(e.target.value)}
              placeholder="粘贴棋谱或 ICCS 着法"
            />
            <div className="xq-engine__actions">
              <button
                type="button"
                className="xq-btn xq-btn--primary"
                onClick={() => {
                  void importPgnText(pgnPaste).then(() => setPgnPasteOpen(false));
                }}
              >
                导入到当前
              </button>
              <button
                type="button"
                className="xq-btn"
                onClick={() => {
                  setPgnPasteOpen(false);
                  importPgnFile();
                }}
              >
                选择文件…
              </button>
              <button
                type="button"
                className="xq-btn"
                onClick={() => {
                  setPgnPasteOpen(false);
                  openLibrary("library");
                }}
              >
                打开棋谱库…
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <GameLibraryDialog
        open={libraryOpen}
        initialScope={libraryScope}
        onClose={() => setLibraryOpen(false)}
        onOpenGame={openGameRecord}
        onStatus={setStatus}
      />

      <GameInfoDialog
        open={gameInfoOpen}
        initial={gameInfoFromHeaders(game.headers, game.result)}
        onClose={() => setGameInfoOpen(false)}
        onSave={applyGameInfo}
        onEditFen={() => {
          setFenDraft(fen);
          setFenEditOpen(true);
        }}
        onOpenNewGame={() => openNewGameDialog("analysis")}
      />
    </div>
  );
}

export default App;
