import React from 'react';
import { MoveRecord } from '../types/xiangqi';

interface EvalGraphProps {
  moves: MoveRecord[];
  currentPly: number;
  onSelectPly: (ply: number) => void;
  /** Red-advantage pawns at ply 0 from completed game review. */
  startScore?: number | null;
  /** True when a whole-game review has produced scores. */
  hasReviewScores?: boolean;
}

export const EvalGraph: React.FC<EvalGraphProps> = React.memo(({
  moves,
  currentPly,
  onSelectPly,
  startScore,
  hasReviewScores = false,
}) => {
  const width = 500;
  const height = 80;
  const midY = height / 2;

  const scoredMoves = moves.filter(
    (m) => typeof m.evalScore === 'number' && Number.isFinite(m.evalScore)
  );
  const canPlot =
    hasReviewScores &&
    typeof startScore === 'number' &&
    Number.isFinite(startScore) &&
    scoredMoves.length > 0;

  if (!canPlot) {
    return (
      <div className="w-full px-3 py-3 rounded-lg border xq-surface select-none">
        <div className="flex items-center justify-between text-[11px] mb-1">
          <span className="font-medium xq-text-secondary">整局优劣势曲线</span>
          <span className="font-mono-tabular xq-text-muted">
            手数 {currentPly}/{moves.length}
          </span>
        </div>
        <p className="text-[11px] xq-text-muted leading-relaxed py-3 text-center">
          完成棋谱分析后显示局势图（不会用子力启发式冒充引擎分）。
        </p>
      </div>
    );
  }

  const points = [
    {
      ply: 0,
      score: startScore as number,
      quality: undefined as MoveRecord['quality'],
      camp: undefined as MoveRecord['piece']['camp'] | undefined,
      notation: undefined as string | undefined,
    },
    ...moves.map((m) => ({
      ply: m.ply,
      score: typeof m.evalScore === 'number' ? m.evalScore : (startScore as number),
      quality: m.quality,
      camp: m.piece.camp,
      notation: m.notation,
    })),
  ];

  const maxPlies = Math.max(12, points.length - 1);
  const toX = (ply: number) => 28 + (ply / maxPlies) * (width - 40);
  const toY = (score: number) => {
    const clamped = Math.max(-3.5, Math.min(3.5, score));
    return midY - (clamped / 3.5) * (midY - 9);
  };

  const lineCoords = points.map((p) => `${toX(p.ply)},${toY(p.score)}`).join(' ');
  const areaCoords = `${toX(0)},${midY} ${lineCoords} ${toX(
    points[points.length - 1].ply
  )},${midY}`;

  return (
    <div className="w-full px-3 py-2 rounded-lg border xq-surface select-none">
      <div className="flex items-center justify-between text-[11px] mb-1">
        <span className="font-medium xq-text-secondary">整局优劣势曲线（点击圆点跳手）</span>
        <span className="font-mono-tabular xq-text-muted">
          手数 {currentPly}/{moves.length}
        </span>
      </div>

      <div className="relative w-full h-[72px]">
        <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-full overflow-visible">
          <defs>
            <linearGradient id="evalAreaRed2" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#C8372D" stopOpacity="0.42" />
              <stop offset="50%" stopColor="#C8372D" stopOpacity="0.06" />
              <stop offset="100%" stopColor="#2A2421" stopOpacity="0.32" />
            </linearGradient>
          </defs>

          <text x="2" y="15" className="text-[10px] fill-[#C8372D] font-serif-sc font-bold">
            红优
          </text>
          <text x="2" y={midY + 3} className="text-[9px] fill-[#827363] font-mono-tabular">
            0.0
          </text>
          <text
            x="2"
            y={height - 5}
            className="text-[10px] fill-[#827363] font-serif-sc font-bold"
          >
            黑优
          </text>

          <line
            x1="28"
            y1={midY}
            x2={width - 8}
            y2={midY}
            stroke="var(--xq-border-strong)"
            strokeWidth="1"
            strokeDasharray="3 3"
          />

          <polygon points={areaCoords} fill="url(#evalAreaRed2)" />
          <polyline
            fill="none"
            stroke="#C8372D"
            strokeWidth="2"
            points={lineCoords}
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          <line
            x1={toX(currentPly)}
            y1={5}
            x2={toX(currentPly)}
            y2={height - 5}
            stroke="#D4AF37"
            strokeWidth="1.5"
          />

          {points.map((pt) => {
            const cx = toX(pt.ply);
            const cy = toY(pt.score);
            const isCurrent = pt.ply === currentPly;
            const isMistake = pt.quality === '缓' || pt.quality === '败';
            const signedScore = `${pt.score >= 0 ? '+' : ''}${pt.score.toFixed(2)}`;
            const tooltip =
              pt.ply === 0
                ? `开局局面 · 评分 ${signedScore}`
                : `第${pt.ply}手（${pt.camp === 'red' ? '红方' : '黑方'}）${pt.notation ?? ''}${
                    pt.quality ? ` · ${pt.quality}着` : ''
                  } · 评分 ${signedScore}`;

            return (
              <g
                key={`graph-pt-${pt.ply}`}
                className="cursor-pointer"
                onClick={() => onSelectPly(pt.ply)}
              >
                <title>{tooltip}</title>
                <circle cx={cx} cy={cy} r={8} fill="transparent" />
                <circle
                  cx={cx}
                  cy={cy}
                  r={isCurrent ? 4.5 : isMistake ? 4 : 2.5}
                  fill={
                    isCurrent
                      ? '#D4AF37'
                      : pt.quality === '败'
                        ? 'var(--xq-badge-blunder)'
                        : pt.quality === '缓'
                          ? 'var(--xq-badge-mistake)'
                          : pt.quality === '妙' || pt.quality === '优'
                            ? 'var(--xq-badge-best)'
                            : '#EFE6D8'
                  }
                  stroke="#18120E"
                  strokeWidth="1"
                />
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
});
