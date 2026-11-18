import React from 'react';
import { PIECE_LABELS } from '../constants/xiangqiConstants';
import { Piece, Position } from '../types/xiangqi';

interface MiniBoardPreviewProps {
  pieces: Piece[];
  highlightFrom?: Position;
  highlightTo?: Position;
  flipped?: boolean;
  useTraditionalChar?: boolean;
  className?: string;
}

const PAD_X = 24;
const PAD_Y = 24;
const CELL = 32;
const WIDTH = PAD_X * 2 + CELL * 8; // 304
const HEIGHT = PAD_Y * 2 + CELL * 9; // 336

export const MiniBoardPreview: React.FC<MiniBoardPreviewProps> = React.memo(({
  pieces,
  highlightFrom,
  highlightTo,
  flipped = false,
  useTraditionalChar = false,
  className = '',
}) => {
  const toSvgCoord = (row: number, col: number) => {
    const r = flipped ? 9 - row : row;
    const c = flipped ? 8 - col : col;
    return {
      x: PAD_X + c * CELL,
      y: PAD_Y + r * CELL,
    };
  };

  const renderPalaceDiagonals = (startRow: number) => {
    const tl = toSvgCoord(startRow, 3);
    const br = toSvgCoord(startRow + 2, 5);
    const tr = toSvgCoord(startRow, 5);
    const bl = toSvgCoord(startRow + 2, 3);
    return (
      <>
        <line x1={tl.x} y1={tl.y} x2={br.x} y2={br.y} />
        <line x1={tr.x} y1={tr.y} x2={bl.x} y2={bl.y} />
      </>
    );
  };

  const fromPt = highlightFrom ? toSvgCoord(highlightFrom.row, highlightFrom.col) : null;
  const toPt = highlightTo ? toSvgCoord(highlightTo.row, highlightTo.col) : null;

  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      className={`w-full h-auto block select-none rounded-lg border xq-border bg-[var(--xq-bg-canvas)] ${className}`}
      role="img"
      aria-label="棋盘局面静态预览"
    >
      {/* 棋盘线框 */}
      <g
        stroke="var(--xq-border-strong)"
        strokeWidth={1.1}
        strokeOpacity={0.68}
        fill="none"
      >
        <rect
          x={PAD_X - 4}
          y={PAD_Y - 4}
          width={CELL * 8 + 8}
          height={CELL * 9 + 8}
          strokeWidth={1.6}
          rx={2}
        />
        {/* 10 条横线 */}
        {Array.from({ length: 10 }, (_, r) => {
          const y = PAD_Y + r * CELL;
          return <line key={`hr-${r}`} x1={PAD_X} y1={y} x2={PAD_X + CELL * 8} y2={y} />;
        })}
        {/* 边线竖线 */}
        <line x1={PAD_X} y1={PAD_Y} x2={PAD_X} y2={PAD_Y + CELL * 9} />
        <line
          x1={PAD_X + CELL * 8}
          y1={PAD_Y}
          x2={PAD_X + CELL * 8}
          y2={PAD_Y + CELL * 9}
        />
        {/* 中间 7 条竖线（楚河汉界断开） */}
        {Array.from({ length: 7 }, (_, i) => {
          const x = PAD_X + (i + 1) * CELL;
          return (
            <g key={`vr-${i}`}>
              <line x1={x} y1={PAD_Y} x2={x} y2={PAD_Y + CELL * 4} />
              <line x1={x} y1={PAD_Y + CELL * 5} x2={x} y2={PAD_Y + CELL * 9} />
            </g>
          );
        })}
        {/* 九宫斜线 */}
        {renderPalaceDiagonals(0)}
        {renderPalaceDiagonals(7)}
      </g>

      {/* 楚河汉界文字 */}
      <g
        fill="var(--xq-text-muted)"
        fillOpacity={0.55}
        fontSize={12}
        fontFamily="serif"
        textAnchor="middle"
        dominantBaseline="central"
      >
        <text x={PAD_X + CELL * 2} y={PAD_Y + CELL * 4.5}>
          楚河
        </text>
        <text x={PAD_X + CELL * 6} y={PAD_Y + CELL * 4.5}>
          漢界
        </text>
      </g>

      {/* 着法起止亮点提示 */}
      {fromPt && (
        <circle
          cx={fromPt.x}
          cy={fromPt.y}
          r={6}
          fill="none"
          stroke="var(--xq-accent-gold)"
          strokeWidth={1.8}
          strokeDasharray="3 2"
        />
      )}
      {toPt && (
        <circle
          cx={toPt.x}
          cy={toPt.y}
          r={14.5}
          fill="none"
          stroke="var(--xq-accent-gold)"
          strokeWidth={2}
        />
      )}

      {/* 棋子 */}
      <g>
        {pieces.map((p) => {
          const { x, y } = toSvgCoord(p.row, p.col);
          const isRed = p.camp === 'red';
          const pieceMeta = PIECE_LABELS[p.camp][p.type];
          const label = useTraditionalChar ? pieceMeta.traditional : pieceMeta.simplified;
          return (
            <g key={p.id} transform={`translate(${x}, ${y})`}>
              <circle
                r={12.5}
                fill="var(--xq-bg-elevated)"
                stroke={isRed ? 'var(--xq-accent-crimson)' : 'var(--xq-border-strong)'}
                strokeWidth={1.4}
              />
              <circle
                r={10.2}
                fill="none"
                stroke={isRed ? 'var(--xq-accent-crimson)' : 'var(--xq-text-secondary)'}
                strokeWidth={0.6}
                strokeOpacity={0.5}
              />
              <text
                x={0}
                y={0.6}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={13.5}
                fontWeight={700}
                fontFamily="serif"
                fill={isRed ? 'var(--xq-accent-crimson)' : 'var(--xq-text-primary)'}
              >
                {label}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
});
