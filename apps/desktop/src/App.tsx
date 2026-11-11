import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Board, pvToArrow, type SquareRef } from "./components/Board";
import { ConnectPanel } from "./components/ConnectPanel";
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
import { MoveList, type MoveEntry } from "./components/MoveList";
import { EngineSettings } from "./components/EngineSettings";
import {
  analyzeFen,
  analyzeFenStream,
  applyMoveFen,
  cloudQuery,
  exportPgn,
  getEngineConfig,
  isTauriRuntime,
  legalMoves,
  listEngineOptions,
  onEngineBestmove,
  onEngineInfo,
  parsePgn,
  pickEngineBinary,
  pickEvalFile,
  probeEngine,
  replayToPly,
  setEngineConfig,
  setEngineOption,
  startEngine,
  stopEngine,
  type EngineOptionDto,
} from "./engineBridge";
import {
  START_FEN,
  boardToFen,
  cloneBoard,
  parseFen,
  squareToUci,
  type BoardGrid,
  type Side,
} from "./fen";
import { playMoveSound, unlockMoveSounds } from "./moveSound";
import { loadPrefs, savePrefs } from "./prefs";
import "./App.css";

const IS_TAURI = isTauriRuntime();

type GameState = {
  board: BoardGrid;
  side: Side;
  /** Full mainline from startFen (never truncated on ply scrub). */
  moves: MoveEntry[];
  /** Viewing ply; board shows position after this many moves. */
  viewPly: number;
  startFen: string;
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
  };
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pgnPasteOpen, setPgnPasteOpen] = useState(false);
  const [pgnPaste, setPgnPaste] = useState("");
  const [fenDraft, setFenDraft] = useState(START_FEN);
  const [cloudText, setCloudText] = useState("");
  const [engineOptions, setEngineOptions] = useState<EngineOptionDto[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fenRef = useRef(START_FEN);
  const analyzingRef = useRef(false);
  const selectPlyRef = useRef<(ply: number) => void>(() => undefined);
  const gameRef = useRef(game);
  gameRef.current = game;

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
  ]);

  const allowMock = !IS_TAURI;
  const mockLines = useMockAnalysis(analyzing && !useRealEngine && allowMock);
  const lines = useRealEngine ? liveLines : mockLines;

  const fen = useMemo(
    () => boardToFen(game.board, game.side),
    [game.board, game.side],
  );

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
  ]);

  useEffect(() => {
    analyzingRef.current = analyzing;
  }, [analyzing]);

  const arrows = useMemo(
    () =>
      lines
        .map((l, i) => pvToArrow(l.pv, i))
        .filter((a): a is NonNullable<typeof a> => !!a),
    [lines],
  );

  useEffect(() => {
    setFenDraft(fen);
  }, [fen]);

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
      }
      const s = await probeEngine();
      if (s) {
        setUseRealEngine(true);
        setStatus(`引擎可用 · ${s}`);
        const cfg = await getEngineConfig();
        if (cfg?.resolved) setEnginePath((p) => p || cfg.resolved || "");
      } else if (IS_TAURI) {
        setUseRealEngine(false);
        setStatus("未配置引擎 · 打开「配置引擎」选择 Pikafish");
      } else {
        setUseRealEngine(false);
        setStatus("预览模式 · 浏览器无引擎（模拟 MultiPV）");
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
      unBm = await onEngineBestmove(({ bestmove, ponder: p }) => {
        setStatus(
          `bestmove ${bestmove}${p ? ` ponder ${p}` : ""}`,
        );
        setAnalyzing(false);
      });
    })();
    return () => {
      unInfo?.();
      unBm?.();
    };
  }, []);

  const loadFen = useCallback((text: string) => {
    try {
      const { board, side } = parseFen(text.trim());
      setGame({
        board,
        side,
        moves: [],
        viewPly: 0,
        startFen: text.trim(),
        lastMove: null,
      });
      setSelected(null);
      setHints([]);
      setLiveLines([]);
      setStatus("已载入 FEN");
    } catch (e) {
      setStatus(`FEN 无效：${String(e)}`);
    }
  }, []);

  const resetPosition = useCallback(() => {
    setGame(initialState());
    setSelected(null);
    setHints([]);
    setAnalyzing(false);
    setLiveLines([]);
    void stopEngine();
    setStatus("已复位到开局");
  }, []);

  const selectPly = useCallback(
    async (ply: number) => {
      const target = Math.max(0, Math.min(ply, game.moves.length));
      const ucis = game.moves.map((m) => m.uci);
      let nextFen =
        (await replayToPly(game.startFen, ucis, target)) ?? null;
      if (!nextFen) {
        // Local fallback: re-parse start and skip rules if not in Tauri
        try {
          nextFen = game.startFen;
          // Best-effort: only jump to start or end without rules
          if (target === game.moves.length && game.moves.length > 0) {
            nextFen = boardToFen(game.board, game.side);
          } else if (target === 0) {
            nextFen = game.startFen;
          } else {
            setStatus("ply 跳转需 Tauri / rules_replay");
            return;
          }
        } catch {
          setStatus("ply 跳转失败");
          return;
        }
      }
      const { board, side } = parseFen(nextFen);
      const lm =
        target > 0
          ? lastMoveFromUci(game.moves[target - 1]?.uci)
          : null;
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
      setStatus(`复盘至第 ${target} 手`);
    },
    [game.board, game.moves, game.side, game.startFen],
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
          ? `引擎已配置 · ${cfg.resolved}`
          : "引擎配置已保存，但未能解析可执行文件",
      );
      setSettingsOpen(false);
    } catch (e) {
      setUseRealEngine(false);
      setStatus(`配置失败：${String(e)}`);
    }
  }, [applyEngineOptions, enginePath, engineWorkDir, evalFile]);

  const runAnalysis = useCallback(async () => {
    if (IS_TAURI && !useRealEngine) {
      setStatus("未配置引擎 · 请先打开「配置引擎」");
      setSettingsOpen(true);
      return;
    }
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
        setStatus("流式 MultiPV 运行中");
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
      setStatus(
        `bestmove ${result.bestmove}${result.ponder ? ` ponder ${result.ponder}` : ""}`,
      );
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
    thinkMode,
    thinkdepth,
    thinktimeSec,
    useRealEngine,
  ]);

  // On position change while streaming: stop + restart infinite analysis
  useEffect(() => {
    if (!useRealEngine || !analyzingRef.current || thinkMode !== "infinite") {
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
        if (!cancelled) setStatus("局面已变 · 已重发 go infinite");
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fen, multipv, ponder, thinkMode, useRealEngine]);

  const stopAnalysis = useCallback(async () => {
    setAnalyzing(false);
    if (useRealEngine) {
      try {
        await stopEngine();
      } catch {
        /* ignore */
      }
    }
    setStatus("已停止分析");
  }, [useRealEngine]);

  const onSquareClick = useCallback(
    async (sq: SquareRef) => {
      unlockMoveSounds();
      // Truncate future if scrubbing mid-game then moving
      const baseMoves = game.moves.slice(0, game.viewPly);

      if (!selected) {
        const piece = game.board[sq.rank][sq.file];
        if (!piece) return;
        setSelected(sq);
        playMoveSound("select");
        const fromUci = squareToUci(sq.file, sq.rank);
        const legal = await legalMoves(fen);
        if (legal) {
          setHints(
            legal
              .filter((m) => m.startsWith(fromUci))
              .map((m) => uciToSq(m.slice(2, 4)))
              .filter((s): s is SquareRef => !!s),
          );
        } else {
          setHints([]);
        }
        setStatus(`已选 ${fromUci}`);
        return;
      }

      if (selected.file === sq.file && selected.rank === sq.rank) {
        setSelected(null);
        setHints([]);
        setStatus("取消选择");
        return;
      }

      const captured = !!game.board[sq.rank][sq.file];
      const uci = `${squareToUci(selected.file, selected.rank)}${squareToUci(sq.file, sq.rank)}`;
      const applied = await applyMoveFen(fen, uci);
      if (applied) {
        const { board, side } = parseFen(applied);
        const nextMoves = [
          ...baseMoves,
          { ply: baseMoves.length + 1, uci },
        ];
        setGame({
          board,
          side,
          moves: nextMoves,
          viewPly: nextMoves.length,
          startFen: game.startFen,
          lastMove: { from: selected, to: sq },
        });
        setSelected(null);
        setHints([]);
        playMoveSound(captured ? "capture" : "move");
        setStatus(`走子 ${uci}`);
        return;
      }

      const fromPiece = game.board[selected.rank][selected.file];
      if (!fromPiece) {
        setSelected(null);
        setHints([]);
        return;
      }
      const next = cloneBoard(game.board);
      next[selected.rank][selected.file] = null;
      next[sq.rank][sq.file] = fromPiece;
      const nextMoves = [...baseMoves, { ply: baseMoves.length + 1, uci }];
      setGame({
        board: next,
        side: game.side === "red" ? "black" : "red",
        moves: nextMoves,
        viewPly: nextMoves.length,
        startFen: game.startFen,
        lastMove: { from: selected, to: sq },
      });
      setSelected(null);
      setHints([]);
      playMoveSound(captured ? "capture" : "move");
      setStatus(`走子 ${uci}（本地 mock）`);
    },
    [fen, game, selected],
  );

  const importPgnText = useCallback(
    async (text: string) => {
      const parsed = await parsePgn(text);
      if (!parsed) {
        setStatus("PGN 解析失败（需 Tauri）");
        return;
      }
      const start = parsed.startFen ?? START_FEN;
      const { board, side } = parseFen(parsed.endFen);
      setGame({
        board,
        side,
        moves: parsed.moves.map((uci, i) => ({ ply: i + 1, uci })),
        viewPly: parsed.moves.length,
        startFen: start,
        lastMove: lastMoveFromUci(
          parsed.moves.length > 0
            ? parsed.moves[parsed.moves.length - 1]
            : undefined,
        ),
      });
      setStatus(`已导入 ${parsed.moves.length} 手 · 可点着法复盘`);
    },
    [],
  );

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

  const doExportPgn = useCallback(async () => {
    const text =
      (await exportPgn(game.moves.map((m) => m.uci))) ??
      game.moves.map((m) => m.uci).join(" ");
    void navigator.clipboard?.writeText(text);
    setStatus("PGN 已复制");
  }, [game.moves]);

  const doCloud = useCallback(async () => {
    const res = await cloudQuery(fen);
    if (!res) {
      setStatus("云库需 Tauri + 网络");
      return;
    }
    setCloudText(res.raw.slice(0, 200));
    setStatus(`云库 ${res.status} · ${res.moves.length} moves`);
  }, [fen]);

  const onSetOption = useCallback(async (name: string, value: string) => {
    try {
      await setEngineOption(name, value);
      setStatus(`setoption ${name}=${value}`);
    } catch (e) {
      setStatus(`setoption 失败：${String(e)}`);
    }
  }, []);

  selectPlyRef.current = (ply: number) => {
    void selectPly(ply);
  };

  const actions: PaletteAction[] = useMemo(
    () => [
      { id: "analysis.start", label: "开始分析", hint: "引擎", run: () => void runAnalysis() },
      { id: "analysis.stop", label: "停止分析", hint: "引擎", run: () => void stopAnalysis() },
      {
        id: "engine.configure",
        label: "配置引擎",
        hint: "引擎",
        run: () => setSettingsOpen(true),
      },
      { id: "position.reset", label: "复位开局", hint: "棋盘", run: resetPosition },
      {
        id: "board.flip",
        label: "翻转棋盘",
        hint: "棋盘",
        run: () => {
          setFlipped((f) => !f);
          setStatus("已翻转棋盘");
        },
      },
      {
        id: "fen.apply",
        label: "应用 FEN 草稿",
        hint: "棋盘",
        run: () => loadFen(fenDraft),
      },
      {
        id: "fen.copy",
        label: "复制当前 FEN",
        hint: "剪贴板",
        run: () => {
          void navigator.clipboard?.writeText(fen).then(() => setStatus("FEN 已复制"));
        },
      },
      { id: "pgn.import", label: "导入 PGN", hint: "棋谱", run: () => void importPgn() },
      {
        id: "pgn.importFile",
        label: "导入 PGN 文件",
        hint: "棋谱",
        run: importPgnFile,
      },
      { id: "pgn.export", label: "导出 PGN", hint: "棋谱", run: () => void doExportPgn() },
      { id: "cloud.query", label: "查询云库", hint: "chessdb", run: () => void doCloud() },
    ],
    [
      doCloud,
      doExportPgn,
      fen,
      fenDraft,
      importPgn,
      importPgnFile,
      loadFen,
      resetPosition,
      runAnalysis,
      stopAnalysis,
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
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        selectPlyRef.current(Math.max(0, g.viewPly - 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        selectPlyRef.current(Math.min(g.moves.length, g.viewPly + 1));
      } else if (e.key === "Home") {
        e.preventDefault();
        selectPlyRef.current(0);
      } else if (e.key === "End") {
        e.preventDefault();
        selectPlyRef.current(g.moves.length);
      } else if (e.key.toLowerCase() === "f" && !mod) {
        e.preventDefault();
        setFlipped((v) => !v);
        setStatus("已翻转棋盘");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [paletteOpen]);

  return (
    <div className="xq-app">
      <header className="xq-titlebar">
        <div className="xq-brand">
          <span className="xq-brand__name">象棋X</span>
          <span className="xq-brand__sub">XiangqiX</span>
          {!IS_TAURI ? (
            <span className="xq-brand__badge" title="Vite 无引擎预览">
              预览
            </span>
          ) : null}
        </div>
        <div className="xq-engine__actions">
          <button
            type="button"
            className="xq-btn xq-btn--ghost"
            onClick={() => setSettingsOpen(true)}
          >
            配置引擎
          </button>
          <button
            type="button"
            className="xq-btn xq-btn--ghost"
            onClick={() => setPaletteOpen(true)}
            title="Ctrl/Cmd+K"
          >
            命令面板
          </button>
        </div>
      </header>

      <div className="xq-shell">
        <main className="xq-canvas" aria-label="棋盘区">
          <Board
            board={game.board}
            selected={selected}
            lastMove={game.lastMove}
            hints={hints}
            arrows={arrows}
            flipped={flipped}
            onSquareClick={(sq) => void onSquareClick(sq)}
          />
        </main>

        <aside className="xq-sidebar" aria-label="分析侧栏">
          <section className="xq-panel" aria-label="FEN">
            <header className="xq-panel__head">
              <h2>局面</h2>
              <div className="xq-engine__actions">
                <button
                  type="button"
                  className="xq-btn"
                  onClick={() => {
                    setFlipped((f) => !f);
                    setStatus("已翻转棋盘");
                  }}
                  title="F"
                >
                  翻转
                </button>
                <button type="button" className="xq-btn" onClick={() => loadFen(fenDraft)}>
                  应用 FEN
                </button>
              </div>
            </header>
            <textarea
              className="xq-fen"
              rows={3}
              value={fenDraft}
              onChange={(e) => setFenDraft(e.target.value)}
            />
            {cloudText ? <p className="xq-engine__hint">{cloudText}</p> : null}
          </section>
          <MoveList
            moves={game.moves}
            currentPly={game.viewPly}
            onSelectPly={(ply) => void selectPly(ply)}
          />
          <EnginePanel
            analyzing={analyzing}
            onStart={() => void runAnalysis()}
            onStop={() => void stopAnalysis()}
            lines={lines}
            realEngine={useRealEngine}
            multipv={multipv}
            onMultipv={setMultipv}
            thinkMode={thinkMode}
            onThinkMode={setThinkMode}
            thinktimeSec={thinktimeSec}
            onThinktimeSec={setThinktimeSec}
            thinkdepth={thinkdepth}
            onThinkdepth={setThinkdepth}
            ponder={ponder}
            onPonder={setPonder}
            options={engineOptions}
            onSetOption={(n, v) => void onSetOption(n, v)}
          />
          <ConnectPanel onApplyFen={loadFen} onStatus={setStatus} />
        </aside>
      </div>

      <footer className="xq-status" role="status">
        <span>{status}</span>
        <span className="xq-status__fen" title={fen}>
          {game.side === "red" ? "红" : "黑"} · ply {game.viewPly}/{game.moves.length} ·{" "}
          {fen.split(" ")[0]}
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
        path={enginePath}
        workDir={engineWorkDir}
        evalFile={evalFile}
        threads={threads}
        hashMb={hashMb}
        rememberFen={rememberFen}
        onPath={setEnginePath}
        onWorkDir={setEngineWorkDir}
        onEvalFile={setEvalFile}
        onThreads={setThreads}
        onHashMb={setHashMb}
        onRememberFen={setRememberFen}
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
        onSave={() => void saveEngineSettings()}
        onClose={() => setSettingsOpen(false)}
      />

      {pgnPasteOpen ? (
        <div className="xq-modal" role="dialog" aria-modal="true" aria-label="导入 PGN">
          <div className="xq-modal__card">
            <header className="xq-panel__head">
              <h2>导入 PGN</h2>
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
              placeholder="粘贴 PGN / ICCS 着法"
            />
            <div className="xq-engine__actions">
              <button
                type="button"
                className="xq-btn xq-btn--primary"
                onClick={() => {
                  void importPgnText(pgnPaste).then(() => setPgnPasteOpen(false));
                }}
              >
                导入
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
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default App;
