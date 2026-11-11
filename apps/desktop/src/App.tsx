import { useCallback, useEffect, useMemo, useState } from "react";
import { Board, pvToArrow, type SquareRef } from "./components/Board";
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
import {
  analyzeFen,
  applyMoveFen,
  cloudQuery,
  exportPgn,
  legalMoves,
  parsePgn,
  probeEngine,
  startEngine,
  stopEngine,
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
import "./App.css";

type GameState = {
  board: BoardGrid;
  side: Side;
  moves: MoveEntry[];
  lastMove: { from: SquareRef; to: SquareRef } | null;
};

function initialState(): GameState {
  const { board, side } = parseFen(START_FEN);
  return { board, side, moves: [], lastMove: null };
}

function uciToSq(uci: string): SquareRef | null {
  if (uci.length < 2) return null;
  const file = uci.charCodeAt(0) - 97;
  const rank = Number(uci[1]);
  if (file < 0 || file > 8 || Number.isNaN(rank)) return null;
  return { file, rank };
}

function App() {
  const [game, setGame] = useState<GameState>(initialState);
  const [selected, setSelected] = useState<SquareRef | null>(null);
  const [hints, setHints] = useState<SquareRef[]>([]);
  const [analyzing, setAnalyzing] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [status, setStatus] = useState("就绪");
  const [useRealEngine, setUseRealEngine] = useState(false);
  const [liveLines, setLiveLines] = useState<MultiPvLine[]>([]);
  const [multipv, setMultipv] = useState(3);
  const [thinkMode, setThinkMode] = useState<ThinkMode>("movetime");
  const [thinktimeSec, setThinktimeSec] = useState(1);
  const [thinkdepth, setThinkdepth] = useState(12);
  const [ponder, setPonder] = useState(false);
  const [fenDraft, setFenDraft] = useState(START_FEN);
  const [cloudText, setCloudText] = useState("");

  const mockLines = useMockAnalysis(analyzing && !useRealEngine);
  const lines = useRealEngine ? liveLines : mockLines;

  const fen = useMemo(
    () => boardToFen(game.board, game.side),
    [game.board, game.side],
  );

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
    void probeEngine().then((s) => {
      if (s) {
        setUseRealEngine(true);
        setStatus(`引擎可用 · ${s}`);
      } else {
        setUseRealEngine(false);
        setStatus("就绪 · 无引擎时使用模拟分析");
      }
    });
  }, []);

  const loadFen = useCallback((text: string) => {
    try {
      const { board, side } = parseFen(text.trim());
      setGame({ board, side, moves: [], lastMove: null });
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
    setStatus("已复位到开局");
  }, []);

  const runAnalysis = useCallback(async () => {
    setAnalyzing(true);
    if (!useRealEngine) {
      setStatus("模拟分析中…");
      return;
    }
    setStatus("引擎分析中…");
    setLiveLines([]);
    try {
      await startEngine();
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
    } catch (e) {
      setUseRealEngine(false);
      setStatus(`引擎失败，回退模拟：${String(e)}`);
    } finally {
      setAnalyzing(false);
    }
  }, [fen, multipv, ponder, thinkMode, thinkdepth, thinktimeSec, useRealEngine]);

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
      if (!selected) {
        const piece = game.board[sq.rank][sq.file];
        if (!piece) return;
        setSelected(sq);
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

      const uci = `${squareToUci(selected.file, selected.rank)}${squareToUci(sq.file, sq.rank)}`;
      const applied = await applyMoveFen(fen, uci);
      if (applied) {
        const { board, side } = parseFen(applied);
        setGame({
          board,
          side,
          moves: [...game.moves, { ply: game.moves.length + 1, uci }],
          lastMove: { from: selected, to: sq },
        });
        setSelected(null);
        setHints([]);
        setStatus(`走子 ${uci}`);
        return;
      }

      // Fallback mock move when Rust rules unavailable (browser)
      const fromPiece = game.board[selected.rank][selected.file];
      if (!fromPiece) {
        setSelected(null);
        setHints([]);
        return;
      }
      const next = cloneBoard(game.board);
      next[selected.rank][selected.file] = null;
      next[sq.rank][sq.file] = fromPiece;
      setGame({
        board: next,
        side: game.side === "red" ? "black" : "red",
        moves: [...game.moves, { ply: game.moves.length + 1, uci }],
        lastMove: { from: selected, to: sq },
      });
      setSelected(null);
      setHints([]);
      setStatus(`走子 ${uci}（本地 mock）`);
    },
    [fen, game, selected],
  );

  const importPgn = useCallback(async () => {
    const text = window.prompt("粘贴 PGN / ICCS 着法");
    if (!text) return;
    const parsed = await parsePgn(text);
    if (!parsed) {
      setStatus("PGN 解析失败（需 Tauri）");
      return;
    }
    loadFen(parsed.endFen);
    setGame((g) => ({
      ...g,
      moves: parsed.moves.map((uci, i) => ({ ply: i + 1, uci })),
    }));
    setStatus(`已导入 ${parsed.moves.length} 手`);
  }, [loadFen]);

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

  const actions: PaletteAction[] = useMemo(
    () => [
      { id: "analysis.start", label: "开始分析", hint: "引擎", run: () => void runAnalysis() },
      { id: "analysis.stop", label: "停止分析", hint: "引擎", run: () => void stopAnalysis() },
      { id: "position.reset", label: "复位开局", hint: "棋盘", run: resetPosition },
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
      { id: "pgn.export", label: "导出 PGN", hint: "棋谱", run: () => void doExportPgn() },
      { id: "cloud.query", label: "查询云库", hint: "chessdb", run: () => void doCloud() },
    ],
    [doCloud, doExportPgn, fen, fenDraft, importPgn, loadFen, resetPosition, runAnalysis, stopAnalysis],
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="xq-app">
      <header className="xq-titlebar">
        <div className="xq-brand">
          <span className="xq-brand__name">象棋X</span>
          <span className="xq-brand__sub">XiangqiX</span>
        </div>
        <button
          type="button"
          className="xq-btn xq-btn--ghost"
          onClick={() => setPaletteOpen(true)}
          title="Ctrl/Cmd+K"
        >
          命令面板
        </button>
      </header>

      <div className="xq-shell">
        <main className="xq-canvas" aria-label="棋盘区">
          <Board
            board={game.board}
            selected={selected}
            lastMove={game.lastMove}
            hints={hints}
            arrows={arrows}
            onSquareClick={(sq) => void onSquareClick(sq)}
          />
        </main>

        <aside className="xq-sidebar" aria-label="分析侧栏">
          <section className="xq-panel" aria-label="FEN">
            <header className="xq-panel__head">
              <h2>局面</h2>
              <button type="button" className="xq-btn" onClick={() => loadFen(fenDraft)}>
                应用 FEN
              </button>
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
            currentPly={game.moves.length}
            onSelectPly={(ply) => setStatus(`第 ${ply} 手`)}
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
          />
        </aside>
      </div>

      <footer className="xq-status" role="status">
        <span>{status}</span>
        <span className="xq-status__fen" title={fen}>
          {game.side === "red" ? "红" : "黑"} · {fen.split(" ")[0]}
        </span>
      </footer>

      <CommandPalette
        open={paletteOpen}
        actions={actions}
        onClose={() => setPaletteOpen(false)}
      />
    </div>
  );
}

export default App;
