import React from 'react';
import type { Camp, Piece, PieceType, Position } from '../../types/xiangqi';

export interface MiniXiangqiBoardProps {
  pieces: Piece[];
  flipped?: boolean;
  lastMove?: { from: Position; to: Position } | null;
  recommendedMove?: { from: Position; to: Position; notation?: string } | null;
  waitingLabel?: string | null;
}

const PIECE_LABEL: Record<Camp, Record<PieceType, string>> = {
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

const CELL = 28;
const PAD_X = 22;
const PAD_Y = 20;
const BOARD_W = PAD_X * 2 + CELL * 8; // 268
const BOARD_H = PAD_Y * 2 + CELL * 9; // 292

function toXY(pos: Position, flipped: boolean): { x: number; y: number } {
  const c = flipped ? 8 - pos.col : pos.col;
  const r = flipped ? 9 - pos.row : pos.row;
  return {
    x: PAD_X + c * CELL,
    y: PAD_Y + r * CELL,
  };
}

export const MiniXiangqiBoard: React.FC<MiniXiangqiBoardProps> = React.memo(({
  pieces,
  flipped = false,
  lastMove = null,
  recommendedMove = null,
  waitingLabel = null,
}) => {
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
    const startInset = Math.min(10, len * 0.25);
    const endInset = Math.min(12, len * 0.28);
    return {
      x1: p1.x + ux * startInset,
      y1: p1.y + uy * startInset,
      x2: p2.x - ux * endInset,
      y2: p2.y - uy * endInset,
    };
  })();

  const lastFrom = lastMove ? toXY(lastMove.from, flipped) : null;
  const lastTo = lastMove ? toXY(lastMove.to, flipped) : null;

  return (
    <div className="relative flex-1 min-h-0 flex items-center justify-center rounded-lg border xq-border bg-[#261e17] overflow-hidden p-1">
      <svg
        viewBox={`0 0 ${BOARD_W} ${BOARD_H}`}
        className="w-full h-full max-w-full max-h-full select-none"
        role="img"
        aria-label="迷你同步棋盘"
      >
        <defs>
          <marker
            id="xq-mini-arrow-head"
            markerWidth="7"
            markerHeight="7"
            refX="5.2"
            refY="3.5"
            orient="auto"
          >
            <polygon points="0 0.6, 6.4 3.5, 0 6.4" fill="#22c55e" />
          </marker>
        </defs>

        {/* 木纹底板 */}
        <rect
          x={6}
          y={6}
          width={BOARD_W - 12}
          height={BOARD_H - 12}
          rx={8}
          fill="#d9b98b"
          stroke="#8a6842"
          strokeWidth={1.5}
        />

        {/* 外边框 */}
        <rect
          x={PAD_X - 3}
          y={PAD_Y - 3}
          width={CELL * 8 + 6}
          height={CELL * 9 + 6}
          fill="none"
          stroke="#6b4c2a"
          strokeWidth={1.4}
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
              stroke="#6b4c2a"
              strokeWidth={r === 0 || r === 9 ? 1.2 : 0.9}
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
                stroke="#6b4c2a"
                strokeWidth={1.2}
              />
            );
          }
          return (
            <g key={`v-${c}`}>
              <line
                x1={x}
                y1={PAD_Y}
                x2={x}
                y2={PAD_Y + CELL * 4}
                stroke="#6b4c2a"
                strokeWidth={0.9}
              />
              <line
                x1={x}
                y1={PAD_Y + CELL * 5}
                x2={x}
                y2={PAD_Y + CELL * 9}
                stroke="#6b4c2a"
                strokeWidth={0.9}
              />
            </g>
          );
        })}

        {/* 九宫斜线 */}
        <g stroke="#6b4c2a" strokeWidth={0.9}>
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

        {/* 楚河 汉界 */}
        <text
          x={PAD_X + CELL * 2}
          y={PAD_Y + CELL * 4.5 + 4}
          textAnchor="middle"
          fontSize="11"
          fill="#6b4c2a"
          opacity={0.78}
          fontFamily="serif"
        >
          楚河
        </text>
        <text
          x={PAD_X + CELL * 6}
          y={PAD_Y + CELL * 4.5 + 4}
          textAnchor="middle"
          fontSize="11"
          fill="#6b4c2a"
          opacity={0.78}
          fontFamily="serif"
        >
          汉界
        </text>

        {/* 上一步起止高亮 */}
        {lastFrom && (
          <circle
            cx={lastFrom.x}
            cy={lastFrom.y}
            r={6}
            fill="rgba(217, 155, 42, 0.35)"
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
            strokeWidth={2}
          />
        )}

        {/* 棋子 */}
        {pieces.map((piece) => {
          const { x, y } = toXY(piece, flipped);
          const isRed = piece.camp === 'red';
          const label = PIECE_LABEL[piece.camp][piece.type];
          return (
            <g
              key={piece.id}
              style={{
                transform: `translate(${x}px, ${y}px)`,
                transition: 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
                willChange: 'transform',
              }}
            >
              <circle
                r={11.6}
                fill={isRed ? '#fbf2e1' : '#f1ece2'}
                stroke={isRed ? '#b8322a' : '#26303d'}
                strokeWidth={1.5}
              />
              <circle
                r={9.5}
                fill="none"
                stroke={isRed ? 'rgba(184, 50, 42, 0.35)' : 'rgba(38, 48, 61, 0.3)'}
                strokeWidth={0.7}
              />
              <text
                y={4.2}
                textAnchor="middle"
                fontSize="12.5"
                fontWeight="700"
                fill={isRed ? '#b8322a' : '#18202c'}
                fontFamily="serif"
              >
                {label}
              </text>
            </g>
          );
        })}

        {/* 推荐着法绿色箭头 */}
        {arrowCoords && (
          <g pointerEvents="none">
            <line
              x1={arrowCoords.x1}
              y1={arrowCoords.y1}
              x2={arrowCoords.x2}
              y2={arrowCoords.y2}
              stroke="rgba(16, 24, 18, 0.45)"
              strokeWidth={5.2}
              strokeLinecap="round"
            />
            <line
              x1={arrowCoords.x1}
              y1={arrowCoords.y1}
              x2={arrowCoords.x2}
              y2={arrowCoords.y2}
              stroke="#22c55e"
              strokeWidth={3.2}
              strokeLinecap="round"
              markerEnd="url(#xq-mini-arrow-head)"
            />
          </g>
        )}
      </svg>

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
