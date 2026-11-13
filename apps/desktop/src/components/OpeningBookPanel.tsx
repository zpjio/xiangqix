import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRightCircle, BookOpen, Compass } from 'lucide-react';
import {
  OPENING_PRESETS,
  getOpeningBookMap,
  lookupOpeningBookNode,
} from '../data/openingBook';
import { cloudQuery } from '../engineBridge';
import {
  Camp,
  MoveRecord,
  OpeningBookCategory,
  OpeningDrillProgress,
  OpeningPresetLine,
  Piece,
  Position,
} from '../types/xiangqi';
import {
  formatChineseMoveNotation,
  getPositionKeyFromPieces,
  getPieceAt,
  piecesToFen,
} from '../utils/xiangqiRules';
import { parseUciMove } from '../fenAdapter';

const DRILL_KEY = 'xiangqix_opening_drills_v1';

type FilterId = '全部' | '中炮' | '仙人指路' | '飞相局' | '起马局';

const FILTERS: { id: FilterId; category: OpeningBookCategory | null }[] = [
  { id: '全部', category: null },
  { id: '中炮', category: '中炮体系' },
  { id: '仙人指路', category: '仙人指路' },
  { id: '飞相局', category: '飞相局' },
  { id: '起马局', category: '起马局' },
];

export type DrillGuard = (from: Position, to: Position) => boolean;

interface OpeningBookPanelProps {
  mode: 'full' | 'compact';
  pieces: Piece[];
  turn: Camp;
  moves: MoveRecord[];
  onPlayMove: (from: Position, to: Position) => void;
  onPreviewMove: (from: Position | null, to: Position | null) => void;
  onTransferToStudy: () => void;
  onEnterOpening?: () => void;
  onResetLine?: () => void;
  onDrillActiveChange?: (active: boolean) => void;
  onDrillGuardChange?: (guard: DrillGuard | null) => void;
}

interface CloudStatMove {
  uci: string;
  score?: number | null;
  winrate?: string | null;
}

function loadProgress(): Record<string, OpeningDrillProgress> {
  try {
    const raw = localStorage.getItem(DRILL_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, OpeningDrillProgress>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveProgress(next: Record<string, OpeningDrillProgress>) {
  try {
    localStorage.setItem(DRILL_KEY, JSON.stringify(next));
  } catch {
    /* ignore quota */
  }
}

function sameSquare(a: Position, b: Position): boolean {
  return a.row === b.row && a.col === b.col;
}

function uciToSquares(uci: string): { from: Position; to: Position } | null {
  if (uci.length < 4) return null;
  const file = (ch: string) => ch.charCodeAt(0) - 'a'.charCodeAt(0);
  const fromCol = file(uci[0]);
  const fromRank = Number(uci[1]);
  const toCol = file(uci[2]);
  const toRank = Number(uci[3]);
  if ([fromCol, toCol].some((n) => n < 0 || n > 8)) return null;
  if ([fromRank, toRank].some((n) => Number.isNaN(n) || n < 0 || n > 9)) return null;
  return {
    from: { row: 9 - fromRank, col: fromCol },
    to: { row: 9 - toRank, col: toCol },
  };
}

export const OpeningBookPanel: React.FC<OpeningBookPanelProps> = React.memo(({
  mode,
  pieces,
  turn,
  moves,
  onPlayMove,
  onPreviewMove,
  onTransferToStudy,
  onEnterOpening,
  onResetLine,
  onDrillActiveChange,
  onDrillGuardChange,
}) => {
  const book = useMemo(() => getOpeningBookMap(), []);
  const positionKey = useMemo(
    () => getPositionKeyFromPieces(pieces, turn),
    [pieces, turn],
  );
  const node = lookupOpeningBookNode(positionKey);
  const [filter, setFilter] = useState<FilterId>('全部');
  const [presetId, setPresetId] = useState<string>(OPENING_PRESETS[0].id);
  const [playerCamp, setPlayerCamp] = useState<Camp>('red');
  const [drilling, setDrilling] = useState(false);
  const [mistake, setMistake] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [attempts, setAttempts] = useState(0);
  const [mistakes, setMistakes] = useState(0);
  const [progress, setProgress] = useState<Record<string, OpeningDrillProgress>>(() => loadProgress());
  const [cloudMoves, setCloudMoves] = useState<CloudStatMove[]>([]);

  const preset = OPENING_PRESETS.find((p) => p.id === presetId) || OPENING_PRESETS[0];
  const completed = drilling && moves.length >= preset.moves.length && !mistake;

  useEffect(() => {
    onDrillActiveChange?.(drilling && !mistake && !completed);
  }, [drilling, mistake, completed, onDrillActiveChange]);

  useEffect(() => {
    if (!drilling || mistake || completed) {
      onDrillGuardChange?.(null);
      return;
    }
    const guard: DrillGuard = (from, to) => {
      if (turn !== playerCamp) {
        setFeedback('请等待定式应手');
        return false;
      }
      const expected = preset.moves[moves.length];
      if (!expected) return false;
      setAttempts((n) => n + 1);
      if (sameSquare(from, expected.from) && sameSquare(to, expected.to)) {
        setFeedback(null);
        setMistake(null);
        return true;
      }
      setMistakes((n) => n + 1);
      setMistake(`这不是「${preset.title}」的下一步。定式停在走子之前。`);
      setFeedback('着法与定式不符，未落入棋盘。');
      return false;
    };
    onDrillGuardChange?.(guard);
    return () => onDrillGuardChange?.(null);
  }, [
    drilling,
    mistake,
    completed,
    turn,
    playerCamp,
    preset,
    moves.length,
    onDrillGuardChange,
  ]);

  useEffect(() => {
    if (!drilling || mistake || completed) return;
    if (turn === playerCamp) return;
    const expected = preset.moves[moves.length];
    if (!expected) return;
    const timer = window.setTimeout(() => {
      onPlayMove(expected.from, expected.to);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [drilling, mistake, completed, turn, playerCamp, preset, moves.length, onPlayMove]);

  useEffect(() => {
    if (!completed) return;
    const tries = Math.max(1, attempts);
    const accuracy = Math.max(0, Math.round((100 * (tries - mistakes)) / tries));
    setProgress((prev) => {
      const old = prev[preset.id];
      const next: OpeningDrillProgress = {
        bestAccuracyPct: Math.max(old?.bestAccuracyPct ?? 0, accuracy),
        completedCount: (old?.completedCount ?? 0) + 1,
        lastPracticedAt: new Date().toISOString(),
      };
      const merged = { ...prev, [preset.id]: next };
      saveProgress(merged);
      return merged;
    });
    setDrilling(false);
    setFeedback(`「${preset.title}」对练完成。`);
  }, [completed, attempts, mistakes, preset]);

  useEffect(() => {
    let cancelled = false;
    setCloudMoves([]);
    const fen = piecesToFen(pieces, turn);
    void cloudQuery(fen).then((res) => {
      if (cancelled || !res) return;
      const withStats = (res.moves || []).filter(
        (m) =>
          (typeof m.score === 'number' && Number.isFinite(m.score)) ||
          (typeof m.winrate === 'string' && m.winrate.length > 0),
      );
      setCloudMoves(withStats);
    });
    return () => {
      cancelled = true;
    };
  }, [pieces, turn]);

  const filterCategory = FILTERS.find((f) => f.id === filter)?.category ?? null;

  const nextMoves = (node?.nextMoves || []).filter((move) => {
    if (!filterCategory) return true;
    const childPieces = pieces
      .filter((p) => !(p.row === move.to.row && p.col === move.to.col))
      .map((p) =>
        p.row === move.from.row && p.col === move.from.col
          ? { ...p, row: move.to.row, col: move.to.col }
          : p,
      );
    const childTurn: Camp = turn === 'red' ? 'black' : 'red';
    const child = book.get(getPositionKeyFromPieces(childPieces, childTurn));
    return child?.category === filterCategory;
  });

  const startDrill = (line: OpeningPresetLine, camp: Camp) => {
    onResetLine?.();
    setPresetId(line.id);
    setPlayerCamp(camp);
    setDrilling(true);
    setMistake(null);
    setFeedback(camp === 'red' ? '轮到你走定式。' : '黑方对练：红方将按定式先走。');
    setAttempts(0);
    setMistakes(0);
    onEnterOpening?.();
  };

  if (mode === 'compact') {
    return (
      <div className="px-4 py-3 border-b xq-border space-y-1.5 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <BookOpen className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
            <span className="text-sm font-semibold truncate">
              {node ? node.openingName : '未收录定式'}
            </span>
          </div>
          <button
            type="button"
            onClick={onEnterOpening}
            className="px-2 py-1 rounded-md xq-btn-secondary text-xs cursor-pointer shrink-0"
          >
            去精练
          </button>
        </div>
        <p className="text-xs xq-text-muted leading-relaxed">
          {node ? node.comment : '当前局面不在内置开局树中。'}
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden text-[0.8125rem]">
      <div className="px-3.5 py-2.5 border-b xq-border space-y-2 shrink-0">
        <div className="flex items-center gap-2">
          <Compass className="w-4 h-4 text-[var(--xq-accent-gold)]" />
          <span className="font-semibold text-[0.9375rem]">开局研习</span>
        </div>
        <div className="flex flex-wrap gap-1 text-xs xq-text-secondary">
          <span>标准开局</span>
          {moves.map((m) => (
            <span key={`crumb-${m.ply}`}>
              <span aria-hidden="true"> / </span>
              {m.notation}
            </span>
          ))}
        </div>
        <div>
          <div className="font-serif-sc font-bold text-base">
            {node?.openingName || '未收录定式'}
          </div>
          <p className="text-xs xq-text-muted leading-relaxed mt-0.5">
            {node?.comment || '此局面没有内置后续着法。可直接在棋盘走子，或载入下方定式。'}
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`px-2 py-0.5 rounded text-xs cursor-pointer ${
                filter === f.id ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              {f.id}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto no-scrollbar p-3.5 space-y-3">
        <div className="space-y-1.5">
          <div className="text-xs font-semibold xq-text-secondary">内置后续着法</div>
          {nextMoves.length === 0 ? (
            <p className="text-xs xq-text-muted">这一层没有符合筛选的内置着法。</p>
          ) : (
            nextMoves.map((move) => (
              <button
                key={`${move.notation}-${move.to.row}-${move.to.col}`}
                type="button"
                disabled={drilling && !mistake}
                onMouseEnter={() => onPreviewMove(move.from, move.to)}
                onMouseLeave={() => onPreviewMove(null, null)}
                onClick={() => {
                  onPreviewMove(null, null);
                  onPlayMove(move.from, move.to);
                }}
                className="w-full px-2.5 py-2 rounded-md xq-btn-option text-left flex items-center justify-between gap-2 cursor-pointer disabled:opacity-40"
              >
                <span className="font-serif-sc font-semibold">{move.notation}</span>
                <span className="text-xs xq-text-muted truncate">
                  {move.targetOpeningName}
                  {move.badge ? ` · ${move.badge}` : ''}
                </span>
              </button>
            ))
          )}
        </div>

        {cloudMoves.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-xs font-semibold xq-text-secondary">云库</div>
            {cloudMoves.map((move) => {
              const squares = uciToSquares(move.uci);
              // UCI → board move → Chinese notation on the current position.
              const parsed = parseUciMove(move.uci);
              const piece = parsed ? getPieceAt(pieces, parsed.from.row, parsed.from.col) : null;
              const notation =
                parsed && piece
                  ? formatChineseMoveNotation(piece, parsed.from, parsed.to)
                  : move.uci;
              // chessdb winrate is a single percentage for the side to play;
              // split it into the red/black bar shares, no invented draw value.
              const wr = move.winrate ? Number.parseFloat(move.winrate) : NaN;
              const hasWinrate = Number.isFinite(wr) && wr >= 0 && wr <= 100;
              const redShare = hasWinrate
                ? turn === 'red'
                  ? wr
                  : 100 - wr
                : 0;
              return (
                <button
                  key={`cloud-${move.uci}`}
                  type="button"
                  disabled={!squares || (drilling && !mistake)}
                  onMouseEnter={() =>
                    squares && onPreviewMove(squares.from, squares.to)
                  }
                  onMouseLeave={() => onPreviewMove(null, null)}
                  onClick={() => {
                    if (!squares) return;
                    onPreviewMove(null, null);
                    onPlayMove(squares.from, squares.to);
                  }}
                  className="w-full px-2.5 py-2 rounded-md xq-btn-option text-left space-y-1.5 cursor-pointer disabled:opacity-40"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-serif-sc font-semibold">{notation}</span>
                    <span className="text-xs xq-text-muted shrink-0">
                      云库
                      {typeof move.score === 'number' && Number.isFinite(move.score)
                        ? ` · 分 ${move.score}`
                        : ''}
                      {hasWinrate ? ` · 胜率 ${move.winrate}%` : ''}
                    </span>
                  </div>
                  {hasWinrate && (
                    <div className="flex items-center gap-2">
                      <div className="flex-1 min-w-[6rem] h-1.5 rounded-full overflow-hidden flex bg-[var(--xq-bg-canvas)] border border-[var(--xq-border-subtle)]">
                        <div
                          style={{ width: `${redShare}%` }}
                          className="h-full bg-[var(--xq-eval-red)]"
                        />
                        <div
                          style={{ width: `${100 - redShare}%` }}
                          className="h-full bg-[var(--xq-eval-black)]"
                        />
                      </div>
                      <span className="text-xs font-mono-tabular xq-text-muted shrink-0">
                        红{Math.round(redShare)}% · 黑{Math.round(100 - redShare)}%
                      </span>
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        )}

        <div className="space-y-1.5">
          <div className="text-xs font-semibold xq-text-secondary">定式对练</div>
          <p className="text-xs xq-text-muted">
            对手应手取自下一手定式，约 0.45 秒后落下，不调用引擎。
          </p>
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => setPlayerCamp('red')}
              className={`px-2 py-0.5 rounded text-xs cursor-pointer ${
                playerCamp === 'red' ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              我执红
            </button>
            <button
              type="button"
              onClick={() => setPlayerCamp('black')}
              className={`px-2 py-0.5 rounded text-xs cursor-pointer ${
                playerCamp === 'black' ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              我执黑
            </button>
          </div>
          {OPENING_PRESETS.map((line) => {
            const stat = progress[line.id];
            return (
              <button
                key={line.id}
                type="button"
                onClick={() => startDrill(line, playerCamp)}
                className={`w-full px-2.5 py-2 rounded-md text-left cursor-pointer ${
                  presetId === line.id ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{line.title}</span>
                  <span className="text-xs xq-text-muted">{line.moves.length} 手</span>
                </div>
                <div className="text-xs xq-text-muted mt-0.5">
                  {line.summary}
                  {stat
                    ? ` · 完成 ${stat.completedCount} 次 · 最好 ${stat.bestAccuracyPct}%`
                    : ''}
                </div>
              </button>
            );
          })}
          {feedback && <p className="text-xs text-[var(--xq-accent-gold)]">{feedback}</p>}
          {mistake && <p className="text-xs text-[var(--xq-accent-crimson)]">{mistake}</p>}
        </div>
      </div>

      <div className="p-3.5 border-t xq-border shrink-0">
        <button
          type="button"
          onClick={onTransferToStudy}
          className="w-full py-2.5 px-4 rounded-lg xq-btn-primary text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer"
        >
          <ArrowRightCircle className="w-4 h-4" />
          <span>
            {moves.length > 0
              ? `携带 ${moves.length} 手定式转入复盘分析`
              : '转入复盘分析'}
          </span>
        </button>
      </div>
    </div>
  );
});
