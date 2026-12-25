import React, { useCallback, useMemo, useRef, useState } from 'react';
import { cpToWinProbability, type PlyEval } from '../gameReview';
import { MoveRecord } from '../types/xiangqi';
import {
  decodeRedCpToEval,
  encodeEvalToRedCp,
  formatRedEvalLabel,
} from '../utils/evalFormat';

interface EvalGraphProps {
  moves: MoveRecord[];
  currentPly: number;
  onSelectPly: (ply: number) => void;
  /** Red-advantage pawns at ply 0 from completed game review. */
  startScore?: number | null;
  startMateIn?: number;
  /** True when a whole-game review has produced scores. */
  hasReviewScores?: boolean;
  /** Live per-ply evals streamed during a running review (may contain nulls). */
  liveEvals?: (PlyEval | null)[] | null;
  /** True while whole-game review is actively scanning. */
  isRunning?: boolean;
}

interface PlotPoint {
  ply: number;
  score: number;
  mateIn?: number;
  redCp: number;
  winRateRed: number;
  quality?: MoveRecord['quality'];
  camp?: MoveRecord['piece']['camp'];
  notation?: string;
}

export const EvalGraph: React.FC<EvalGraphProps> = React.memo(({
  moves,
  currentPly,
  onSelectPly,
  startScore,
  startMateIn,
  hasReviewScores = false,
  liveEvals = null,
  isRunning = false,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingRef = useRef(false);
  const [hoverPly, setHoverPly] = useState<number | null>(null);

  const width = 500;
  const height = 88;
  const padLeft = 32;
  const padRight = 8;
  const padTop = 8;
  const padBottom = 8;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const midY = padTop + plotH / 2;

  const points = useMemo<(PlotPoint | null)[]>(() => {
    const total = moves.length + 1;
    const out: (PlotPoint | null)[] = Array.from({ length: total }, () => null);

    // Prefer liveEvals while running or when available from completed reviewRuntime
    if (liveEvals && liveEvals.length > 0) {
      for (let ply = 0; ply < total; ply += 1) {
        const ev = liveEvals[ply];
        if (!ev || !Number.isFinite(ev.redCp)) continue;
        const decoded = decodeRedCpToEval(ev.redCp);
        const mv = ply > 0 ? moves[ply - 1] : undefined;
        out[ply] = {
          ply,
          score: decoded.scorePawns,
          mateIn: decoded.mateIn,
          redCp: ev.redCp,
          winRateRed: cpToWinProbability(ev.redCp),
          quality: mv?.quality,
          camp: mv?.piece.camp,
          notation: mv?.notation,
        };
      }
      return out;
    }

    if (!hasReviewScores || typeof startScore !== 'number' || !Number.isFinite(startScore)) {
      return out;
    }

    const startRedCp = encodeEvalToRedCp(startScore, startMateIn);
    out[0] = {
      ply: 0,
      score: startScore,
      mateIn: startMateIn,
      redCp: startRedCp,
      winRateRed: cpToWinProbability(startRedCp),
    };

    for (const m of moves) {
      const hasVal =
        typeof m.mateIn === 'number' ||
        (typeof m.evalScore === 'number' && Number.isFinite(m.evalScore));
      if (!hasVal) continue;
      const sc = typeof m.evalScore === 'number' ? m.evalScore : startScore;
      const redCp = encodeEvalToRedCp(sc, m.mateIn);
      out[m.ply] = {
        ply: m.ply,
        score: sc,
        mateIn: m.mateIn,
        redCp,
        winRateRed: cpToWinProbability(redCp),
        quality: m.quality,
        camp: m.piece.camp,
        notation: m.notation,
      };
    }

    return out;
  }, [moves, liveEvals, hasReviewScores, startScore, startMateIn]);

  const populatedPoints = useMemo(
    () => points.filter((p): p is PlotPoint => p !== null),
    [points],
  );

  const canPlot = populatedPoints.length > 0 && (hasReviewScores || isRunning);
  const maxPlies = Math.max(1, moves.length);
  const toX = useCallback(
    (ply: number) => padLeft + (Math.min(maxPlies, Math.max(0, ply)) / maxPlies) * plotW,
    [maxPlies, plotW],
  );
  const toY = useCallback(
    (winRateRed: number) => {
      const clamped = Math.max(0.02, Math.min(0.98, winRateRed));
      return padTop + (1 - clamped) * plotH;
    },
    [plotH],
  );

  // Build contiguous polyline & area segments so partial scans render smoothly without fake bridges.
  const segments = useMemo(() => {
    const segs: PlotPoint[][] = [];
    let current: PlotPoint[] = [];
    for (const pt of points) {
      if (pt) {
        current.push(pt);
      } else if (current.length > 0) {
        segs.push(current);
        current = [];
      }
    }
    if (current.length > 0) segs.push(current);
    return segs;
  }, [points]);

  const plyFromClientX = useCallback(
    (clientX: number): number | null => {
      const el = svgRef.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return null;
      const xSvg = ((clientX - rect.left) / rect.width) * width;
      const frac = Math.max(0, Math.min(1, (xSvg - padLeft) / plotW));
      return Math.round(frac * maxPlies);
    },
    [maxPlies, plotW],
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.button !== 0) return;
      const targetPly = plyFromClientX(e.clientX);
      if (targetPly === null) return;
      draggingRef.current = true;
      setHoverPly(targetPly);
      onSelectPly(targetPly);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    },
    [plyFromClientX, onSelectPly],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const targetPly = plyFromClientX(e.clientX);
      if (targetPly === null) return;
      setHoverPly(targetPly);
      if (draggingRef.current) {
        onSelectPly(targetPly);
      }
    },
    [plyFromClientX, onSelectPly],
  );

  const handlePointerUp = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    draggingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  }, []);

  if (!canPlot) {
    return (
      <div className="w-full px-3 py-3 rounded-lg border xq-surface select-none">
        <div className="flex items-center justify-between text-xs mb-1">
          <span className="font-medium xq-text-secondary">整局胜率走势图</span>
          <span className="font-mono-tabular xq-text-muted">
            手数 {currentPly}/{moves.length}
          </span>
        </div>
        <p className="text-xs xq-text-muted leading-relaxed py-3 text-center">
          完成棋谱分析后显示局势图（不会用子力启发式冒充引擎分）。
        </p>
      </div>
    );
  }

  const activePoint =
    (hoverPly !== null ? points[hoverPly] : null) ?? points[currentPly] ?? null;
  const readoutText = activePoint
    ? activePoint.ply === 0
      ? `开局 · ${formatRedEvalLabel(activePoint.score, activePoint.mateIn, { style: 'signed' })}`
      : `第${activePoint.ply}手 ${activePoint.notation ?? ''}${
          activePoint.quality ? `(${activePoint.quality})` : ''
        } · ${formatRedEvalLabel(activePoint.score, activePoint.mateIn, { style: 'signed' })}`
    : `手数 ${currentPly}/${moves.length}`;

  // Show dots on key moves (mistakes / brilliant / current / hovered) so long 120-ply games stay crisp.
  const highlightPoints = populatedPoints.filter(
    (pt) =>
      pt.ply === currentPly ||
      pt.ply === hoverPly ||
      pt.quality === '败' ||
      pt.quality === '缓' ||
      pt.quality === '妙',
  );

  return (
    <div className="w-full px-3 py-2 rounded-lg border xq-surface select-none">
      <div className="flex items-center justify-between gap-2 text-xs mb-1">
        <span className="font-medium xq-text-secondary truncate">
          {isRunning ? '实时胜率走势（扫描中…）' : '整局胜率走势（点击或拖拽跳手）'}
        </span>
        <span className="font-mono-tabular xq-text-muted shrink-0 truncate max-w-[55%]">
          {readoutText}
        </span>
      </div>

      <div className="relative w-full h-[80px]">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${width} ${height}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onPointerLeave={() => {
            draggingRef.current = false;
            setHoverPly(null);
          }}
          className="w-full h-full overflow-visible cursor-crosshair touch-none"
        >
          <defs>
            <linearGradient id="evalAreaRedWin" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#C8372D" stopOpacity="0.44" />
              <stop offset="50%" stopColor="#C8372D" stopOpacity="0.06" />
              <stop offset="100%" stopColor="#2A2421" stopOpacity="0.34" />
            </linearGradient>
          </defs>

          <text x="2" y="16" className="text-[11px] fill-[#C8372D] font-serif-sc font-bold">
            红优
          </text>
          <text x="2" y={midY + 3} className="text-[10px] fill-[#827363] font-mono-tabular">
            均势
          </text>
          <text
            x="2"
            y={height - 5}
            className="text-[11px] fill-[#827363] font-serif-sc font-bold"
          >
            黑优
          </text>

          <line
            x1={padLeft}
            y1={midY}
            x2={width - padRight}
            y2={midY}
            stroke="var(--xq-border-strong)"
            strokeWidth="1"
            strokeDasharray="3 3"
          />

          {segments.map((seg, sIdx) => {
            if (seg.length === 1) {
              const p = seg[0];
              return (
                <circle
                  key={`seg-dot-${sIdx}-${p.ply}`}
                  cx={toX(p.ply)}
                  cy={toY(p.winRateRed)}
                  r={2.5}
                  fill="#C8372D"
                />
              );
            }
            const lineCoords = seg.map((p) => `${toX(p.ply)},${toY(p.winRateRed)}`).join(' ');
            const areaCoords = `${toX(seg[0].ply)},${midY} ${lineCoords} ${toX(
              seg[seg.length - 1].ply,
            )},${midY}`;
            return (
              <g key={`seg-${sIdx}-${seg[0].ply}`}>
                <polygon points={areaCoords} fill="url(#evalAreaRedWin)" />
                <polyline
                  fill="none"
                  stroke="#C8372D"
                  strokeWidth="2"
                  points={lineCoords}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </g>
            );
          })}

          {/* 悬停虚线十字准星 */}
          {hoverPly !== null && hoverPly !== currentPly && (
            <line
              x1={toX(hoverPly)}
              y1={padTop}
              x2={toX(hoverPly)}
              y2={height - padBottom}
              stroke="var(--xq-text-muted)"
              strokeOpacity="0.6"
              strokeWidth="1"
              strokeDasharray="2 2"
            />
          )}

          {/* 当前手金色标尺 */}
          <line
            x1={toX(currentPly)}
            y1={padTop - 2}
            x2={toX(currentPly)}
            y2={height - padBottom + 2}
            stroke="#D4AF37"
            strokeWidth="1.5"
          />

          {/* 关键节点标记（当前手 / 悬停手 / 妙 / 缓 / 败） */}
          {highlightPoints.map((pt) => {
            const cx = toX(pt.ply);
            const cy = toY(pt.winRateRed);
            const isCurrent = pt.ply === currentPly;
            const isHovered = pt.ply === hoverPly;
            return (
              <circle
                key={`graph-pt-${pt.ply}`}
                cx={cx}
                cy={cy}
                r={isCurrent ? 4.5 : isHovered ? 4 : 3.2}
                fill={
                  isCurrent
                    ? '#D4AF37'
                    : pt.quality === '败'
                      ? 'var(--xq-badge-blunder)'
                      : pt.quality === '缓'
                        ? 'var(--xq-badge-inaccuracy)'
                        : pt.quality === '妙'
                          ? 'var(--xq-badge-best)'
                          : '#EFE6D8'
                }
                stroke="#18120E"
                strokeWidth="1"
              />
            );
          })}
        </svg>
      </div>
    </div>
  );
});
