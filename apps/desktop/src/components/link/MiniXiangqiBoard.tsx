import React from 'react';
import type { BoardTheme, Camp, Piece, PieceType, Position } from '../../types/xiangqi';

export interface MiniXiangqiBoardProps {
  pieces: Piece[];
  flipped?: boolean;
  boardTheme?: BoardTheme;
  useTraditionalChar?: boolean;
  lastMove?: { from: Position; to: Position } | null;
  recommendedMove?: { from: Position; to: Position; notation?: string } | null;
  arrowVariant?: 'observe' | 'autoplay';
  ourSide?: Camp | null;
  paused?: boolean;
  waitingLabel?: string | null;
}

const PIECE_LABEL_TRAD: Record<Camp, Record<PieceType, string>> = {
  red: {
    general: '帅',
    advisor: '仕',
    elephant: '相',
    horse: '傌',
    chariot: '俥',
    cannon: '炮',
    soldier: '兵',
  },
  black: {
    general: '将',
    advisor: '士',
    elephant: '象',
    horse: '馬',
    chariot: '車',
    cannon: '砲',
    soldier: '卒',
  },
};

const PIECE_LABEL_SIMP: Record<Camp, Record<PieceType, string>> = {
  red: {
    general: '帅',
    advisor: '仕',
    elephant: '相',
    horse: '马',
    chariot: '车',
    cannon: '炮',
    soldier: '兵',
  },
  black: {
    general: '将',
    advisor: '士',
    elephant: '象',
    horse: '马',
    chariot: '车',
    cannon: '炮',
    soldier: '卒',
  },
};

interface MiniPalette {
  outerBg: string;
  frameStroke: string;
  surfaceStart: string;
  surfaceEnd: string;
  lineColor: string;
  riverColor: string;
  redFill: string;
  redStroke: string;
  redText: string;
  blackFill: string;
  blackStroke: string;
  blackText: string;
}

function getMiniPalette(theme: BoardTheme): MiniPalette {
  if (theme === 'imperial-lacquer') {
    return {
      outerBg: '#19110E',
      frameStroke: '#7D5E2F',
      surfaceStart: '#2C1E19',
      surfaceEnd: '#1B110E',
      lineColor: '#C6A358',
      riverColor: '#CFA952',
      redFill: '#FDF4E3',
      redStroke: '#C93D33',
      redText: '#B82E25',
      blackFill: '#EFEAE0',
      blackStroke: '#2E3A4A',
      blackText: '#1A232E',
    };
  }
  if (theme === 'song-celadon') {
    return {
      outerBg: '#222B25',
      frameStroke: '#4E5F53',
      surfaceStart: '#CFD8CF',
      surfaceEnd: '#B2C0B3',
      lineColor: '#2B3B31',
      riverColor: '#2C3B31',
      redFill: '#FCF4E6',
      redStroke: '#B5332A',
      redText: '#A82921',
      blackFill: '#F2EFE8',
      blackStroke: '#24302A',
      blackText: '#17211C',
    };
  }
  // xuan-rosewood
  return {
    outerBg: '#261B14',
    frameStroke: '#8A673A',
    surfaceStart: '#DEC8A1',
    surfaceEnd: '#C4A374',
    lineColor: '#5B3E22',
    riverColor: '#54381E',
    redFill: '#FCF3E2',
    redStroke: '#B8322A',
    redText: '#B02A22',
    blackFill: '#F2EDE3',
    blackStroke: '#26303D',
    blackText: '#18202C',
  };
}

const CELL = 28;
const PAD_X = 20;
const PAD_Y = 18;
const BOARD_W = PAD_X * 2 + CELL * 8; // 264
const BOARD_H = PAD_Y * 2 + CELL * 9; // 288

// Standard Xiangqi star-marker intersections: cannons (row 2/7) and soldiers (row 3/6)
const STAR_POINTS: Array<{ row: number; col: number }> = [
  { row: 2, col: 1 },
  { row: 2, col: 7 },
  { row: 3, col: 0 },
  { row: 3, col: 2 },
  { row: 3, col: 4 },
  { row: 3, col: 6 },
  { row: 3, col: 8 },
  { row: 6, col: 0 },
  { row: 6, col: 2 },
  { row: 6, col: 4 },
  { row: 6, col: 6 },
  { row: 6, col: 8 },
  { row: 7, col: 1 },
  { row: 7, col: 7 },
];

function toXY(pos: Position, flipped: boolean): { x: number; y: number } {
  const c = flipped ? 8 - pos.col : pos.col;
  const r = flipped ? 9 - pos.row : pos.row;
  return {
    x: PAD_X + c * CELL,
    y: PAD_Y + r * CELL,
  };
}

function renderStarMarker(x: number, y: number, col: number, color: string, key: string) {
  const g = 2.6;
  const arm = 4.2;
  const left = col > 0;
  const right = col < 8;
  const segs: string[] = [];
  if (left) {
    segs.push(`M${x - g - arm},${y - g} H${x - g} V${y - g - arm}`);
    segs.push(`M${x - g - arm},${y + g} H${x - g} V${y + g + arm}`);
  }
  if (right) {
    segs.push(`M${x + g + arm},${y - g} H${x + g} V${y - g - arm}`);
    segs.push(`M${x + g + arm},${y + g} H${x + g} V${y + g + arm}`);
  }
  return <path key={key} d={segs.join(' ')} fill="none" stroke={color} strokeWidth={0.85} opacity={0.75} />;
}

export const MiniXiangqiBoard: React.FC<MiniXiangqiBoardProps> = React.memo(({
  pieces,
  flipped = false,
  boardTheme = 'xuan-rosewood',
  useTraditionalChar = true,
  lastMove = null,
  recommendedMove = null,
  arrowVariant = 'observe',
  ourSide = null,
  paused = false,
  waitingLabel = null,
}) => {
  const pal = getMiniPalette(boardTheme);
  const labelMap = useTraditionalChar ? PIECE_LABEL_TRAD : PIECE_LABEL_SIMP;
  const arrowColor = arrowVariant === 'autoplay' ? '#e5a93c' : '#22c55e';
  const arrowRingFill =
    arrowVariant === 'autoplay' ? 'rgba(229, 169, 60, 0.16)' : 'rgba(34, 197, 94, 0.14)';
  const markerId = arrowVariant === 'autoplay' ? 'xq-mini-arrow-head-auto' : 'xq-mini-arrow-head';
  const ourSideAtBottom =
    ourSide !== null ? (flipped ? ourSide === 'black' : ourSide === 'red') : null;

  const arrowCoords = (() => {
    if (!recommendedMove) return null;
    const p1 = toXY(recommendedMove.from, flipped);
    const p2 = toXY(recommendedMove.to, flipped);
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) return null;
    const ux = dx / len;
    const uy = dy / len;
    const startInset = Math.min(9, len * 0.22);
    const endInset = Math.min(11.5, len * 0.26);
    return {
      x1: p1.x + ux * startInset,
      y1: p1.y + uy * startInset,
      x2: p2.x - ux * endInset,
      y2: p2.y - uy * endInset,
      tx: p2.x,
      ty: p2.y,
    };
  })();

  const lastFrom = lastMove ? toXY(lastMove.from, flipped) : null;
  const lastTo = lastMove ? toXY(lastMove.to, flipped) : null;

  return (
    <div
      className="relative flex-1 min-h-0 flex items-center justify-center rounded-lg border xq-border overflow-hidden p-1"
      style={{ backgroundColor: pal.outerBg }}
    >
      <svg
        viewBox={`0 0 ${BOARD_W} ${BOARD_H}`}
        className="w-full h-full max-w-full max-h-full select-none"
        role="img"
        aria-label="迷你同步棋盘"
      >
        <defs>
          <linearGradient id="xq-mini-board-surface" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={pal.surfaceStart} />
            <stop offset="100%" stopColor={pal.surfaceEnd} />
          </linearGradient>
          <marker
            id={markerId}
            markerWidth="5.4"
            markerHeight="5.4"
            refX="4.3"
            refY="2.7"
            orient="auto"
          >
            <polygon points="0 0.5, 5.1 2.7, 0 4.9" fill={arrowColor} />
          </marker>
        </defs>

        {/* 盘面底板 */}
        <rect
          x={4}
          y={4}
          width={BOARD_W - 8}
          height={BOARD_H - 8}
          rx={7}
          fill="url(#xq-mini-board-surface)"
          stroke={pal.frameStroke}
          strokeWidth={1.4}
        />

        {/* 外边框 */}
        <rect
          x={PAD_X - 3.2}
          y={PAD_Y - 3.2}
          width={CELL * 8 + 6.4}
          height={CELL * 9 + 6.4}
          fill="none"
          stroke={pal.lineColor}
          strokeWidth={1.3}
          opacity={0.9}
        />

        {/* 横线 (10 条) */}
        {Array.from({ length: 10 }, (_, r) => {
          const y = PAD_Y + r * CELL;
          return (
            <line
              key={`h-${r}`}
              x1={PAD_X}
              y1={y}
              x2={PAD_X + CELL * 8}
              y2={y}
              stroke={pal.lineColor}
              strokeWidth={r === 0 || r === 9 ? 1.15 : 0.85}
              opacity={0.85}
            />
          );
        })}

        {/* 竖线 (左右边贯通，中间在楚河汉界断开) */}
        {Array.from({ length: 9 }, (_, c) => {
          const x = PAD_X + c * CELL;
          if (c === 0 || c === 8) {
            return (
              <line
                key={`v-${c}`}
                x1={x}
                y1={PAD_Y}
                x2={x}
                y2={PAD_Y + CELL * 9}
                stroke={pal.lineColor}
                strokeWidth={1.15}
                opacity={0.85}
              />
            );
          }
          return (
            <g key={`v-${c}`} stroke={pal.lineColor} strokeWidth={0.85} opacity={0.85}>
              <line x1={x} y1={PAD_Y} x2={x} y2={PAD_Y + CELL * 4} />
              <line x1={x} y1={PAD_Y + CELL * 5} x2={x} y2={PAD_Y + CELL * 9} />
            </g>
          );
        })}

        {/* 九宫斜线 */}
        <g stroke={pal.lineColor} strokeWidth={0.85} opacity={0.8}>
          <line x1={PAD_X + CELL * 3} y1={PAD_Y} x2={PAD_X + CELL * 5} y2={PAD_Y + CELL * 2} />
          <line x1={PAD_X + CELL * 5} y1={PAD_Y} x2={PAD_X + CELL * 3} y2={PAD_Y + CELL * 2} />
          <line
            x1={PAD_X + CELL * 3}
            y1={PAD_Y + CELL * 7}
            x2={PAD_X + CELL * 5}
            y2={PAD_Y + CELL * 9}
          />
          <line
            x1={PAD_X + CELL * 5}
            y1={PAD_Y + CELL * 7}
            x2={PAD_X + CELL * 3}
            y2={PAD_Y + CELL * 9}
          />
        </g>

        {/* 炮位 / 兵卒位十字花 */}
        {STAR_POINTS.map((pt, idx) => {
          const x = PAD_X + pt.col * CELL;
          const y = PAD_Y + pt.row * CELL;
          return renderStarMarker(x, y, pt.col, pal.lineColor, `star-${idx}`);
        })}

        {/* 楚河 汉界 */}
        <text
          x={PAD_X + CELL * 2}
          y={PAD_Y + CELL * 4.5}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize="10.5"
          letterSpacing="2"
          fill={pal.riverColor}
          opacity={0.72}
          fontFamily="serif"
        >
          楚河
        </text>
        <text
          x={PAD_X + CELL * 6}
          y={PAD_Y + CELL * 4.5}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize="10.5"
          letterSpacing="2"
          fill={pal.riverColor}
          opacity={0.72}
          fontFamily="serif"
        >
          汉界
        </text>

        {/* 上一步起止高亮 */}
        {lastFrom && (
          <circle
            cx={lastFrom.x}
            cy={lastFrom.y}
            r={5.5}
            fill="rgba(217, 155, 42, 0.32)"
            stroke="#d99b2a"
            strokeWidth={1.3}
          />
        )}
        {lastTo && (
          <circle
            cx={lastTo.x}
            cy={lastTo.y}
            r={12.8}
            fill="none"
            stroke="#d99b2a"
            strokeWidth={1.8}
          />
        )}

        {/* 棋子 */}
        {pieces.map((piece) => {
          const { x, y } = toXY(piece, flipped);
          const isRed = piece.camp === 'red';
          const label = labelMap[piece.camp][piece.type];
          return (
            <g
              key={piece.id}
              style={{
                transform: `translate(${x}px, ${y}px)`,
                transition: 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
                willChange: 'transform',
              }}
            >
              {/* 轻量投影（无 filter 开销） */}
              <circle cy={1.3} r={11.5} fill="rgba(0, 0, 0, 0.24)" />
              <circle
                r={11.4}
                fill={isRed ? pal.redFill : pal.blackFill}
                stroke={isRed ? pal.redStroke : pal.blackStroke}
                strokeWidth={1.45}
              />
              <circle
                r={9.3}
                fill="none"
                stroke={isRed ? pal.redStroke : pal.blackStroke}
                strokeOpacity={0.32}
                strokeWidth={0.7}
              />
              <text
                y={0.4}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize="12.2"
                fontWeight="700"
                fill={isRed ? pal.redText : pal.blackText}
                fontFamily="serif"
              >
                {label}
              </text>
            </g>
          );
        })}

        {/* 推荐 / 预落子半透明箭头（观棋为绿色，自动走棋为金色） */}
        {arrowCoords && (
          <g pointerEvents="none" opacity={0.82}>
            <circle
              cx={arrowCoords.tx}
              cy={arrowCoords.ty}
              r={12.4}
              fill={arrowRingFill}
              stroke={arrowColor}
              strokeWidth={1.2}
              strokeDasharray="3 2"
            />
            <line
              x1={arrowCoords.x1}
              y1={arrowCoords.y1}
              x2={arrowCoords.x2}
              y2={arrowCoords.y2}
              stroke="rgba(10, 20, 14, 0.38)"
              strokeWidth={4.2}
              strokeLinecap="round"
            />
            <line
              x1={arrowCoords.x1}
              y1={arrowCoords.y1}
              x2={arrowCoords.x2}
              y2={arrowCoords.y2}
              stroke={arrowColor}
              strokeWidth={2.6}
              strokeLinecap="round"
              markerEnd={`url(#${markerId})`}
            />
          </g>
        )}
      </svg>

      {ourSide && ourSideAtBottom !== null && !waitingLabel && (
        <span
          className={`absolute right-2 ${ourSideAtBottom ? 'bottom-1.5' : 'top-1.5'} px-1.5 py-0.5 rounded bg-black/65 backdrop-blur-xs border border-white/12 text-[0.62rem] font-medium text-white/90 pointer-events-none`}
        >
          我方 · {ourSide === 'red' ? '红' : '黑'}
        </span>
      )}

      {paused && !waitingLabel && (
        <span className="absolute left-2 top-1.5 px-1.5 py-0.5 rounded bg-black/65 backdrop-blur-xs border border-[var(--xq-accent-amber)]/45 text-[0.62rem] font-medium text-[var(--xq-accent-amber)] pointer-events-none">
          已暂停
        </span>
      )}

      {waitingLabel && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/45 pointer-events-none">
          <span className="px-2.5 py-1 rounded-full bg-black/75 border border-white/15 text-[0.72rem] text-white/90">
            {waitingLabel}
          </span>
        </div>
      )}
    </div>
  );
});
MiniXiangqiBoard.displayName = 'MiniXiangqiBoard';
