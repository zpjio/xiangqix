import { useCallback, useEffect, useMemo, useState } from "react";
import { Board, type SquareRef } from "./components/Board";
import {
  CommandPalette,
  type PaletteAction,
} from "./components/CommandPalette";
import {
  EnginePanel,
  useMockAnalysis,
} from "./components/EnginePanel";
import { MoveList, type MoveEntry } from "./components/MoveList";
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

function App() {
  const [game, setGame] = useState<GameState>(initialState);
  const [selected, setSelected] = useState<SquareRef | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [status, setStatus] = useState("就绪 · 本地 FEN 棋盘（无引擎）");

  const lines = useMockAnalysis(analyzing);
  const fen = useMemo(
    () => boardToFen(game.board, game.side),
    [game.board, game.side],
  );

  const resetPosition = useCallback(() => {
    setGame(initialState());
    setSelected(null);
    setAnalyzing(false);
    setStatus("已复位到开局");
  }, []);

  const flipSideHint = useCallback(() => {
    setStatus(
      game.side === "red" ? "轮到红方" : "轮到黑方",
    );
  }, [game.side]);

  const onSquareClick = useCallback(
    (sq: SquareRef) => {
      if (!selected) {
        const piece = game.board[sq.rank][sq.file];
        if (!piece) return;
        setSelected(sq);
        setStatus(`已选 ${squareToUci(sq.file, sq.rank)}`);
        return;
      }

      if (selected.file === sq.file && selected.rank === sq.rank) {
        setSelected(null);
        setStatus("取消选择");
        return;
      }

      // Client-side mock move: relocate piece, no legality yet (wasm/FFI later).
      const fromPiece = game.board[selected.rank][selected.file];
      if (!fromPiece) {
        setSelected(null);
        return;
      }

      const next = cloneBoard(game.board);
      next[selected.rank][selected.file] = null;
      next[sq.rank][sq.file] = fromPiece;

      const uci = `${squareToUci(selected.file, selected.rank)}${squareToUci(sq.file, sq.rank)}`;
      const ply = game.moves.length + 1;
      const entry: MoveEntry = { ply, uci };

      setGame({
        board: next,
        side: game.side === "red" ? "black" : "red",
        moves: [...game.moves, entry],
        lastMove: { from: selected, to: sq },
      });
      setSelected(null);
      setStatus(`走子 ${uci}`);
    },
    [game, selected],
  );

  const actions: PaletteAction[] = useMemo(
    () => [
      {
        id: "analysis.start",
        label: "开始分析",
        hint: "引擎",
        run: () => {
          setAnalyzing(true);
          setStatus("模拟分析中…");
        },
      },
      {
        id: "analysis.stop",
        label: "停止分析",
        hint: "引擎",
        run: () => {
          setAnalyzing(false);
          setStatus("已停止分析");
        },
      },
      {
        id: "position.reset",
        label: "复位开局",
        hint: "棋盘",
        run: resetPosition,
      },
      {
        id: "fen.copy",
        label: "复制当前 FEN",
        hint: "剪贴板",
        run: () => {
          void navigator.clipboard?.writeText(fen).then(
            () => setStatus("FEN 已复制"),
            () => setStatus(fen),
          );
        },
      },
      {
        id: "side.hint",
        label: "显示行棋方",
        run: flipSideHint,
      },
    ],
    [fen, flipSideHint, resetPosition],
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
            onSquareClick={onSquareClick}
          />
        </main>

        <aside className="xq-sidebar" aria-label="分析侧栏">
          <MoveList
            moves={game.moves}
            currentPly={game.moves.length}
            onSelectPly={(ply) =>
              setStatus(`跳转到第 ${ply} 手（回顾占位）`)
            }
          />
          <EnginePanel
            analyzing={analyzing}
            onStart={() => {
              setAnalyzing(true);
              setStatus("模拟分析中…");
            }}
            onStop={() => {
              setAnalyzing(false);
              setStatus("已停止分析");
            }}
            lines={lines}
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
