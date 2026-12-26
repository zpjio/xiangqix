import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowRightCircle, RotateCcw, Scale, Share2, X } from 'lucide-react';
import {
  AppTheme,
  BoardAnnotationColor,
  BoardAnnotationSnapshot,
  BoardTheme,
  BoardUserArrow,
  BoardUserCircle,
  Camp,
  CheckAttackLine,
  CheckSealEffect,
  FontScheme,
  GameTerminalState,
  ImpactEffect,
  MoveRecord,
  MultiPVArrow,
  Piece,
  PieceType,
  Position,
  WorkspaceMode,
} from '../types/xiangqi';
import { PIECE_GLIDE_MS } from '../constants/xiangqiConstants';
import { getXiangqiTheme } from '../themes/xiangqiThemes';
import {
  BLACK_ROAD_NUMERALS,
  RED_ROAD_NUMERALS,
  buildBoardGrid,
  isCampInCheck,
  isSetupPiecePlacementAllowed,
} from '../utils/xiangqiRules';
import { computeArrowGeometry } from '../utils/boardArrowGeometry';
import { XiangqiPiece } from './XiangqiPiece';

export interface ReviewMistakeOverlay {
  playedFrom: Position;
  playedTo: Position;
  playedQuality: '缓' | '败';
  bestArrow: MultiPVArrow;
}

interface BoardProps {
  pieces: Piece[];
  turn?: Camp;
  selectedPieceId: string | null;
  legalMoves: Position[];
  lastMove: MoveRecord | null;
  multiPvArrows?: MultiPVArrow[];
  secondaryPvArrow?: MultiPVArrow | null;
  threatArrow?: MultiPVArrow | null;
  reviewOverlay?: ReviewMistakeOverlay | null;
  hoveredArrow?: MultiPVArrow | null;
  hintArrow?: MultiPVArrow | null;
  showBestMoveBadge?: boolean;
  impactEffect?: ImpactEffect | null;
  redCheckPos?: Position | null;
  blackCheckPos?: Position | null;
  checkAttackLines?: CheckAttackLine[];
  checkSealEffect?: CheckSealEffect | null;
  illegalCheckCamp?: Camp | null;
  illegalMoveWarning?: string | null;
  terminalOutcome?: GameTerminalState | null;
  terminalDismissed?: boolean;
  onDismissTerminal?: () => void;
  onRestoreTerminal?: () => void;
  onTerminalPrimaryAction?: () => void;
  terminalPrimaryLabel?: string;
  onTerminalExtraAction?: () => void;
  terminalExtraLabel?: string;
  onTerminalRestartAction?: () => void;
  terminalRestartLabel?: string;
  onTerminalShareAction?: () => void;
  drawClaimPrompt?: {
    kind: '60moves' | 'repetition' | 'insufficient' | 'perpetual-check';
    label: string;
    detail: string;
    isViolationAlert?: boolean;
  } | null;
  onAcceptDrawClaim?: () => void;
  onDismissDrawClaim?: () => void;
  onStepBackFromViolation?: () => void;
  boardTheme: BoardTheme;
  appTheme?: AppTheme;
  fontScheme: FontScheme;
  useTraditionalChar: boolean;
  showCoordinates?: boolean;
  flipped: boolean;
  workspace: WorkspaceMode;
  setupTemplate?: { camp: Camp; type: PieceType } | null;
  isVariationActive?: boolean;
  isBotThinking?: boolean;
  annotationResetKey?: string | number;
  initialAnnotations?: BoardAnnotationSnapshot;
  clearAnnotationsNonce?: number;
  onUserAnnotationsChange?: (hasAnnotations: boolean) => void;
  onAnnotationsSnapshotChange?: (snapshot: BoardAnnotationSnapshot) => void;
  onUserEditedAnnotations?: (snapshot: BoardAnnotationSnapshot) => void;
  onSelectIntersection: (row: number, col: number) => void;
  onEnsureSelectedPiece?: (pieceId: string) => void;
  onDropMove?: (from: Position, to: Position) => void;
  onWheelStep?: (delta: -1 | 1) => void;
}

const STEP = 95;
const OFFSET_X = 70;
const OFFSET_Y = 72;
// 棋盘交叉格占宽比 (STEP / 900) 与单元格宽比 (9.4%) 之比，用于 FLIP 合成器平移动画
const CELL_STEP_PCT = (STEP / (900 * 0.094)) * 100;

const USER_ANNOTATION_HEX: Record<BoardAnnotationColor, string> = {
  gold: '#E0B048',
  jade: '#2B9B74',
  crimson: '#D9483B',
  azure: '#5B8FD9',
};

function getTerminalCopy(outcome: GameTerminalState) {
  switch (outcome.kind) {
    case 'checkmate':
      return {
        seal: '絕殺',
        badge: `絕殺 · ${outcome.winner === 'red' ? '紅勝' : '黑勝'}`,
        title: outcome.winner === 'red' ? '红方获胜' : '黑方获胜',
        desc:
          outcome.reasonText ||
          `${outcome.loser === 'red' ? '红帅' : '黑将'}已无着可应，棋局告终`,
      };
    case 'stalemate':
      return {
        seal: '困斃',
        badge: `困斃 · ${outcome.winner === 'red' ? '紅勝' : '黑勝'}`,
        title: outcome.winner === 'red' ? '红方获胜' : '黑方获胜',
        desc:
          outcome.reasonText ||
          `${outcome.loser === 'red' ? '红方' : '黑方'}无子可动，按象棋规例判负`,
      };
    case 'draw-60moves':
      return {
        seal: '限著和',
        badge: '限著 · 和棋',
        title: '双方和棋',
        desc: outcome.reasonText || '连续 60 回合无吃子，按自然限着裁定和棋',
      };
    case 'draw-repetition':
      return {
        seal: '重複和',
        badge: '重複 · 和棋',
        title: '双方和棋',
        desc: outcome.reasonText || '同一局面第三次重复出现，按棋规判和',
      };
    case 'draw-agreement':
      return {
        seal: '協議和',
        badge: '議和 · 和棋',
        title: '双方和棋',
        desc: outcome.reasonText || '双方协议达成和棋',
      };
    case 'draw-insufficient':
      return {
        seal: '死和',
        badge: '死和 · 和棋',
        title: '双方和棋',
        desc: outcome.reasonText || '双方均无有效进攻子力，按死和判和',
      };
    case 'perpetual-check':
      return {
        seal: '長將負',
        badge: `長將 · ${outcome.winner === 'red' ? '紅勝' : '黑勝'}`,
        title: outcome.winner === 'red' ? '红方获胜' : '黑方获胜',
        desc:
          outcome.reasonText ||
          `${outcome.loser === 'red' ? '红方' : '黑方'}单方连续长将违例不变，判对方获胜`,
      };
    case 'resign':
      return {
        seal: '認輸',
        badge: `認輸 · ${outcome.winner === 'red' ? '紅勝' : '黑勝'}`,
        title: outcome.winner === 'red' ? '红方获胜' : '黑方获胜',
        desc:
          outcome.reasonText ||
          `${outcome.loser === 'red' ? '红方' : '黑方'}主动认输，棋局结束`,
      };
    case 'timeout':
      return {
        seal: '超時',
        badge: `超時 · ${outcome.winner === 'red' ? '紅勝' : '黑勝'}`,
        title: outcome.winner === 'red' ? '红方获胜' : '黑方获胜',
        desc:
          outcome.reasonText ||
          `${outcome.loser === 'red' ? '红方' : '黑方'}棋钟超时，判对方获胜`,
      };
  }
}

interface BoardSurfacePalette {
  surfaceStart: string;
  surfaceMid: string;
  surfaceEnd: string;
  inkLine: string;
  riverText: string;
  sealRed: string;
  frameClass: string;
}

function getBoardSurfacePalette(
  boardTheme: BoardTheme,
  appTheme: AppTheme
): BoardSurfacePalette {
  if (boardTheme === 'xuan-rosewood') {
    if (appTheme === 'eyecare') {
      return {
        surfaceStart: '#D2BA91',
        surfaceMid: '#C8AF84',
        surfaceEnd: '#B89C6D',
        inkLine: '#2D2821',
        riverText: '#3A3126',
        sealRed: '#962B28',
        frameClass: 'zitan-board-frame border-[#614737]',
      };
    }
    if (appTheme === 'dark') {
      return {
        surfaceStart: '#D2BA91',
        surfaceMid: '#C6AB7D',
        surfaceEnd: '#B49565',
        inkLine: '#28201B',
        riverText: '#372920',
        sealRed: '#962B28',
        frameClass: 'zitan-board-frame border-[#543828]',
      };
    }
    return {
      surfaceStart: '#DEC8A1',
      surfaceMid: '#D3B88B',
      surfaceEnd: '#C2A271',
      inkLine: '#2B221C',
      riverText: '#3A2B21',
      sealRed: '#962B28',
      frameClass: 'zitan-board-frame border-[#5B3E2D]',
    };
  }

  if (boardTheme === 'imperial-lacquer') {
    if (appTheme === 'eyecare' || appTheme === 'light') {
      return {
        surfaceStart: '#2A1D19',
        surfaceMid: '#211613',
        surfaceEnd: '#19100E',
        inkLine: '#C6A358',
        riverText: '#CFA952',
        sealRed: '#A3332C',
        frameClass:
          'bg-[#1D1310] border-[#6B5129] shadow-[var(--xq-frame-shadow)]',
      };
    }
    return {
      surfaceStart: '#231715',
      surfaceMid: '#1B110F',
      surfaceEnd: '#140C0B',
      inkLine: '#C49F52',
      riverText: '#CFA952',
      sealRed: '#A8332B',
      frameClass:
        'bg-[#160E0C] border-[#664C24] shadow-[var(--xq-frame-shadow)]',
    };
  }

  // 'song-celadon'
  if (appTheme === 'eyecare') {
    return {
      surfaceStart: '#C9CEBE',
      surfaceMid: '#BCC3B1',
      surfaceEnd: '#AAB39E',
      inkLine: '#2A3126',
      riverText: '#313B2C',
      sealRed: '#962B28',
      frameClass:
        'bg-[#293129] border-[#526052] shadow-[var(--xq-frame-shadow)]',
    };
  }
  if (appTheme === 'dark') {
    return {
      surfaceStart: '#C2CDC3',
      surfaceMid: '#B4C1B5',
      surfaceEnd: '#A1B0A3',
      inkLine: '#243028',
      riverText: '#2C3B31',
      sealRed: '#962B28',
      frameClass:
        'bg-[#1E2621] border-[#425247] shadow-[var(--xq-frame-shadow)]',
    };
  }
  return {
    surfaceStart: '#CFD8CF',
    surfaceMid: '#C2CEC3',
    surfaceEnd: '#B0BEB2',
    inkLine: '#243028',
    riverText: '#2C3B31',
    sealRed: '#962B28',
    frameClass:
      'bg-[#242D27] border-[#4B5C50] shadow-[var(--xq-frame-shadow)]',
  };
}

const FIDUCIAL_POSITIONS: [number, number][] = [
  [2, 1],
  [2, 7],
  [7, 1],
  [7, 7],
  [3, 0],
  [3, 2],
  [3, 4],
  [3, 6],
  [3, 8],
  [6, 0],
  [6, 2],
  [6, 4],
  [6, 6],
  [6, 8],
];

const ImpactDustBurst: React.FC<{ camp: Camp; isCapture: boolean; effectId: number }> = React.memo(({
  camp,
  isCapture,
  effectId,
}) => {
  const particles = useMemo(() => {
    const count = isCapture ? 16 : 10;
    return Array.from({ length: count }).map((_, idx) => {
      const seed = ((effectId * 31 + idx * 17) % 97) / 97;
      const baseAngle = (idx / count) * Math.PI * 2 + (seed - 0.5) * 0.42;
      const minRadius = isCapture ? 22 : 18;
      const maxRadius = isCapture ? 48 : 34;
      const dist = minRadius + seed * (maxRadius - minRadius);

      const tx = `${Math.round(Math.cos(baseAngle) * dist)}px`;
      const ty = `${Math.round(Math.sin(baseAngle) * dist)}px`;
      const rot = `${Math.round((seed - 0.5) * 260)}deg`;
      const dur = `${Math.round((isCapture ? 500 : 420) + seed * 160)}ms`;
      const scale = (0.75 + seed * 0.6).toFixed(2);

      const isWoodSplinter = idx % 3 === 0;
      let colorClass = 'bg-[#C8372D]';
      if (isWoodSplinter) {
        colorClass = idx % 2 === 0 ? 'bg-[#DFC196]' : 'bg-[#8C5A36]';
      } else if (camp === 'black' && idx % 2 === 1) {
        colorClass = 'bg-[#D4AF37]';
      }

      return {
        key: `dust-${effectId}-${idx}`,
        isWoodSplinter,
        colorClass,
        style: {
          '--tx': tx,
          '--ty': ty,
          '--rot': rot,
          '--dur': dur,
          '--scale': scale,
          animationDelay: `${(idx % 4) * 12}ms`,
        } as React.CSSProperties,
      };
    });
  }, [effectId, isCapture, camp]);

  return (
    <div
      key={`burst-${effectId}`}
      className="absolute inset-0 pointer-events-none flex items-center justify-center z-20"
      aria-hidden="true"
    >
      <span
        className={`absolute w-10 h-10 rounded-full border animate-impact-ring ${
          isCapture
            ? 'border-[#C8372D]/85 shadow-[0_0_10px_rgba(200,55,45,0.45)]'
            : camp === 'red'
            ? 'border-[#A62626]/65'
            : 'border-[#D4AF37]/65'
        }`}
      />
      {particles.map((p) => (
        <span
          key={p.key}
          style={p.style}
          className={`absolute animate-dust-particle ${p.colorClass} ${
            p.isWoodSplinter ? 'w-1.5 h-0.5 rounded-[1px]' : 'w-1 h-1 rounded-full'
          }`}
        />
      ))}
    </div>
  );
});

/* ==================== 第 1 层：静态盘面纹理与网格 SVG（独立缓存，隔离 feTurbulence 重栅格化） ==================== */
const StaticBoardSurface: React.FC<{
  boardTheme: BoardTheme;
  appTheme: AppTheme;
  flipped: boolean;
  showCoordinates: boolean;
}> = React.memo(({ boardTheme, appTheme, flipped, showCoordinates }) => {
  const themeColors = getBoardSurfacePalette(boardTheme, appTheme);
    const topNumerals = flipped ? [...RED_ROAD_NUMERALS].reverse() : BLACK_ROAD_NUMERALS;
    const bottomNumerals = flipped ? [...BLACK_ROAD_NUMERALS].reverse() : RED_ROAD_NUMERALS;

    const renderFiducialMark = (row: number, col: number) => {
      const cx = OFFSET_X + col * STEP;
      const cy = OFFSET_Y + row * STEP;
      const gap = 7;
      const len = 16;
      const paths: string[] = [];

      if (col > 0) {
        paths.push(
          `M ${cx - gap - len} ${cy - gap} L ${cx - gap} ${cy - gap} L ${cx - gap} ${cy - gap - len}`
        );
        paths.push(
          `M ${cx - gap - len} ${cy + gap} L ${cx - gap} ${cy + gap} L ${cx - gap} ${cy + gap + len}`
        );
      }
      if (col < 8) {
        paths.push(
          `M ${cx + gap + len} ${cy - gap} L ${cx + gap} ${cy - gap} L ${cx + gap} ${cy - gap - len}`
        );
        paths.push(
          `M ${cx + gap + len} ${cy + gap} L ${cx + gap} ${cy + gap} L ${cx + gap} ${cy + gap + len}`
        );
      }

      return (
        <path
          key={`mark-${row}-${col}`}
          d={paths.join(' ')}
          fill="none"
          stroke={themeColors.inkLine}
          strokeWidth="2"
          strokeLinecap="square"
          strokeOpacity="0.82"
        />
      );
    };

    return (
      <svg
        viewBox="0 0 900 1000"
        className="w-full h-full block pointer-events-none"
        style={{ contain: 'layout paint style' }}
        aria-label="中国象棋九路十线传统棋盘"
      >
        <defs>
          <radialGradient id="xuanSurfaceGrad" cx="50%" cy="48%" r="65%">
            <stop offset="0%" stopColor={themeColors.surfaceStart} />
            <stop offset="65%" stopColor={themeColors.surfaceMid} />
            <stop offset="100%" stopColor={themeColors.surfaceEnd} />
          </radialGradient>

          <filter id="xuanPaperNoise" x="0%" y="0%" width="100%" height="100%">
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.04"
              numOctaves="4"
              result="noise"
            />
            <feColorMatrix
              type="matrix"
              values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0.045 0"
              in="noise"
              result="softNoise"
            />
            <feBlend in="SourceGraphic" in2="softNoise" mode="multiply" />
          </filter>
        </defs>

        {/* 棋盘底板 */}
        <rect
          x="0"
          y="0"
          width="900"
          height="1000"
          fill="url(#xuanSurfaceGrad)"
          filter="url(#xuanPaperNoise)"
        />

        {/* 盘内顶部与底部路数坐标（可在设置中心开关） */}
        {showCoordinates && (
          <g className="font-serif-sc text-[22px] font-bold select-none" opacity="0.78">
            {Array.from({ length: 9 }).map((_, col) => {
              const x = OFFSET_X + col * STEP;
              return (
                <React.Fragment key={`coord-${col}`}>
                  <text
                    x={x}
                    y={38}
                    textAnchor="middle"
                    fill={themeColors.inkLine}
                    className="font-mono-tabular"
                  >
                    {topNumerals[col]}
                  </text>
                  <text x={x} y={978} textAnchor="middle" fill={themeColors.inkLine}>
                    {bottomNumerals[col]}
                  </text>
                </React.Fragment>
              );
            })}
          </g>
        )}

        {/* 外围双层重框 */}
        <rect
          x={OFFSET_X - 12}
          y={OFFSET_Y - 12}
          width={8 * STEP + 24}
          height={9 * STEP + 24}
          fill="none"
          stroke={themeColors.inkLine}
          strokeWidth="5"
          strokeOpacity="0.9"
        />
        <rect
          x={OFFSET_X}
          y={OFFSET_Y}
          width={8 * STEP}
          height={9 * STEP}
          fill="none"
          stroke={themeColors.inkLine}
          strokeWidth="2.4"
          strokeOpacity="0.9"
        />

        {/* 十条横线 */}
        {Array.from({ length: 10 }).map((_, r) => {
          const y = OFFSET_Y + r * STEP;
          return (
            <line
              key={`h-line-${r}`}
              x1={OFFSET_X}
              y1={y}
              x2={OFFSET_X + 8 * STEP}
              y2={y}
              stroke={themeColors.inkLine}
              strokeWidth={r === 0 || r === 4 || r === 5 || r === 9 ? '2.6' : '2'}
              strokeOpacity="0.86"
            />
          );
        })}

        {/* 内部七条纵线 */}
        {Array.from({ length: 7 }).map((_, idx) => {
          const c = idx + 1;
          const x = OFFSET_X + c * STEP;
          return (
            <g key={`v-line-${c}`}>
              <line
                x1={x}
                y1={OFFSET_Y}
                x2={x}
                y2={OFFSET_Y + 4 * STEP}
                stroke={themeColors.inkLine}
                strokeWidth="2"
                strokeOpacity="0.85"
              />
              <line
                x1={x}
                y1={OFFSET_Y + 5 * STEP}
                x2={x}
                y2={OFFSET_Y + 9 * STEP}
                stroke={themeColors.inkLine}
                strokeWidth="2"
                strokeOpacity="0.85"
              />
            </g>
          );
        })}

        {/* 南北九宫米字斜线 */}
        <g
          stroke={themeColors.inkLine}
          strokeWidth="2"
          strokeOpacity="0.82"
          strokeDasharray="6 3"
        >
          <line
            x1={OFFSET_X + 3 * STEP}
            y1={OFFSET_Y}
            x2={OFFSET_X + 5 * STEP}
            y2={OFFSET_Y + 2 * STEP}
          />
          <line
            x1={OFFSET_X + 5 * STEP}
            y1={OFFSET_Y}
            x2={OFFSET_X + 3 * STEP}
            y2={OFFSET_Y + 2 * STEP}
          />
          <line
            x1={OFFSET_X + 3 * STEP}
            y1={OFFSET_Y + 7 * STEP}
            x2={OFFSET_X + 5 * STEP}
            y2={OFFSET_Y + 9 * STEP}
          />
          <line
            x1={OFFSET_X + 5 * STEP}
            y1={OFFSET_Y + 7 * STEP}
            x2={OFFSET_X + 3 * STEP}
            y2={OFFSET_Y + 9 * STEP}
          />
        </g>

        {/* 九宫中心中军宝座菱形花饰 */}
        {[1, 8].map((centerRow) => {
          const cx = OFFSET_X + 4 * STEP;
          const cy = OFFSET_Y + centerRow * STEP;
          return (
            <polygon
              key={`palace-gem-${centerRow}`}
              points={`${cx},${cy - 8} ${cx + 8},${cy} ${cx},${cy + 8} ${cx - 8},${cy}`}
              fill={themeColors.inkLine}
              fillOpacity="0.32"
            />
          );
        })}

        {/* 14个炮位与兵卒位传统直角折角标 */}
        {FIDUCIAL_POSITIONS.map(([r, c]) => renderFiducialMark(r, c))}

        {/* 楚河汉界书法榜书与闲章 */}
        <g className="select-none pointer-events-none">
          <text
            x={OFFSET_X + 1.85 * STEP}
            y={OFFSET_Y + 4.64 * STEP}
            textAnchor="middle"
            fill={themeColors.riverText}
            fillOpacity="0.86"
            className="font-calligraphy text-[52px] tracking-[0.28em]"
          >
            楚河
          </text>
          <g
            transform={`translate(${OFFSET_X + 4 * STEP - 18}, ${
              OFFSET_Y + 4.5 * STEP - 18
            })`}
          >
            <rect
              width="36"
              height="36"
              rx="3"
              fill={themeColors.sealRed}
              fillOpacity="0.82"
            />
            <rect
              x="2.5"
              y="2.5"
              width="31"
              height="31"
              fill="none"
              stroke="#F4EFE6"
              strokeWidth="1"
              strokeOpacity="0.7"
            />
            <text
              x="18"
              y="15"
              textAnchor="middle"
              fill="#F4EFE6"
              className="font-serif-sc text-xs font-bold"
            >
              觀棋
            </text>
            <text
              x="18"
              y="28"
              textAnchor="middle"
              fill="#F4EFE6"
              className="font-serif-sc text-xs font-bold"
            >
              不語
            </text>
          </g>
          <text
            x={OFFSET_X + 6.25 * STEP}
            y={OFFSET_Y + 4.64 * STEP}
            textAnchor="middle"
            fill={themeColors.riverText}
            fillOpacity="0.86"
            className="font-calligraphy text-[52px] tracking-[0.28em]"
          >
            漢界
          </text>
        </g>
      </svg>
    );
  }
);

/** 构建围绕某交叉点的四隅折角定位框 SVG 路径（对齐 craft） */
function buildCornerBracketsPath(cx: number, cy: number, halfSize: number, arm: number): string {
  const x1 = cx - halfSize;
  const x2 = cx + halfSize;
  const y1 = cy - halfSize;
  const y2 = cy + halfSize;
  return [
    `M ${x1} ${y1 + arm} L ${x1} ${y1} L ${x1 + arm} ${y1}`,
    `M ${x2 - arm} ${y1} L ${x2} ${y1} L ${x2} ${y1 + arm}`,
    `M ${x1} ${y2 - arm} L ${x1} ${y2} L ${x1 + arm} ${y2}`,
    `M ${x2 - arm} ${y2} L ${x2} ${y2} L ${x2} ${y2 - arm}`,
  ].join(' ');
}

/* ==================== 第 2 层：盘面底层指示层（上一步轨迹 & 交点圆环，位于棋子下方） ==================== */
const BoardUnderlayLayer: React.FC<{
  flipped: boolean;
  lastMove: MoveRecord | null;
  lastMoveStrokes: {
    lastMoveFromStroke: string;
    lastMoveToStroke: string;
    lastMoveTrailStroke: string;
  };
  userCircles: BoardUserCircle[];
}> = React.memo(({ flipped, lastMove, lastMoveStrokes, userCircles }) => {
  const toVisualCoord = (row: number, col: number) => ({
    vRow: flipped ? 9 - row : row,
    vCol: flipped ? 8 - col : col,
  });

  return (
    <svg
      viewBox="0 0 900 1000"
      className="absolute inset-0 w-full h-full pointer-events-none"
      aria-hidden="true"
    >
      {/* 上一步：起止四隅折角框 + 带箭头方向轨迹（对齐 craft，描边随雅集套系） */}
      {lastMove &&
        (() => {
          const vf = toVisualCoord(lastMove.from.row, lastMove.from.col);
          const vt = toVisualCoord(lastMove.to.row, lastMove.to.col);
          const x1 = OFFSET_X + vf.vCol * STEP;
          const y1 = OFFSET_Y + vf.vRow * STEP;
          const x2 = OFFSET_X + vt.vCol * STEP;
          const y2 = OFFSET_Y + vt.vRow * STEP;
          const dx = x2 - x1;
          const dy = y2 - y1;
          const dist = Math.hypot(dx, dy);
          let trail: {
            sx: number;
            sy: number;
            ex: number;
            ey: number;
            arrowPoints: string;
          } | null = null;
          if (dist > 44) {
            const ux = dx / dist;
            const uy = dy / dist;
            const startTrim = 26;
            const endTrim = 49;
            if (dist > startTrim + endTrim + 8) {
              const sx = x1 + ux * startTrim;
              const sy = y1 + uy * startTrim;
              const tipX = x2 - ux * endTrim;
              const tipY = y2 - uy * endTrim;
              const headLen = 13;
              const headHalfW = 7;
              const baseX = tipX - ux * headLen;
              const baseY = tipY - uy * headLen;
              const px = -uy * headHalfW;
              const py = ux * headHalfW;
              trail = {
                sx,
                sy,
                ex: baseX,
                ey: baseY,
                arrowPoints: `${tipX},${tipY} ${baseX + px},${baseY + py} ${baseX - px},${baseY - py}`,
              };
            }
          }
          const fromStroke = lastMoveStrokes.lastMoveFromStroke;
          const toStroke = lastMoveStrokes.lastMoveToStroke;
          const trailStroke = lastMoveStrokes.lastMoveTrailStroke;
          return (
            <g className="pointer-events-none">
              <circle cx={x1} cy={y1} r="20" fill={fromStroke} fillOpacity="0.09" />
              <circle cx={x1} cy={y1} r="7" fill={fromStroke} fillOpacity="0.78" />
              <circle
                cx={x1}
                cy={y1}
                r="12"
                fill="none"
                stroke={fromStroke}
                strokeWidth="1.6"
                strokeOpacity="0.45"
              />
              <path
                d={buildCornerBracketsPath(x1, y1, 29, 11)}
                fill="none"
                stroke={fromStroke}
                strokeWidth="3.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeOpacity="0.86"
              />
              {trail && (
                <>
                  <line
                    x1={trail.sx}
                    y1={trail.sy}
                    x2={trail.ex}
                    y2={trail.ey}
                    stroke={trailStroke}
                    strokeWidth="3"
                    strokeDasharray="8 5"
                    strokeLinecap="round"
                    strokeOpacity="0.76"
                  />
                  <polygon points={trail.arrowPoints} fill={trailStroke} fillOpacity="0.88" />
                </>
              )}
              <path
                d={buildCornerBracketsPath(x2, y2, 47, 15)}
                fill="none"
                stroke={toStroke}
                strokeWidth="4.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeOpacity="0.94"
              />
            </g>
          );
        })()}

      {/* 右键手绘交点标注圆环 */}
      {userCircles.map((circle) => {
        const vc = toVisualCoord(circle.pos.row, circle.pos.col);
        const cx = OFFSET_X + vc.vCol * STEP;
        const cy = OFFSET_Y + vc.vRow * STEP;
        return (
          <circle
            key={circle.id}
            cx={cx}
            cy={cy}
            r="43"
            fill="none"
            stroke={USER_ANNOTATION_HEX[circle.color]}
            strokeWidth="4.5"
            strokeOpacity="0.88"
            className="pointer-events-none"
          />
        );
      })}
    </svg>
  );
});

/* ==================== 第 3.5 层：前景指示箭头层（位于棋子之上，避免相邻棋子遮挡推荐箭头） ==================== */
const OverlayArrowLayer: React.FC<{
  flipped: boolean;
  checkAttackLines: CheckAttackLine[];
  multiPvArrows: MultiPVArrow[];
  secondaryPvArrow: MultiPVArrow | null;
  threatArrow: MultiPVArrow | null;
  reviewOverlay: ReviewMistakeOverlay | null;
  hoveredArrow: MultiPVArrow | null;
  hintArrow: MultiPVArrow | null;
  userArrows: BoardUserArrow[];
  previewUserArrow: { from: Position; to: Position; color: BoardAnnotationColor } | null;
}> = React.memo(
  ({
    flipped,
    checkAttackLines,
    multiPvArrows,
    secondaryPvArrow,
    threatArrow,
    reviewOverlay,
    hoveredArrow,
    hintArrow,
    userArrows,
    previewUserArrow,
  }) => {
    const toVisualCoord = (row: number, col: number) => ({
      vRow: flipped ? 9 - row : row,
      vCol: flipped ? 8 - col : col,
    });

    const renderSvgArrow = (
      arrow: MultiPVArrow,
      key: string,
      color: string,
      isDashed = false,
      strokeW = '12',
      labelRatio = 0.5
    ) => {
      const vf = toVisualCoord(arrow.from.row, arrow.from.col);
      const vt = toVisualCoord(arrow.to.row, arrow.to.col);
      const x1 = OFFSET_X + vf.vCol * STEP;
      const y1 = OFFSET_Y + vf.vRow * STEP;
      const x2 = OFFSET_X + vt.vCol * STEP;
      const y2 = OFFSET_Y + vt.vRow * STEP;
      const numericStroke = Number.parseFloat(strokeW) || 12;
      const geom = computeArrowGeometry(x1, y1, x2, y2, {
        step: STEP,
        strokeWidth: numericStroke,
        labelRatio,
        scoreText: arrow.scoreText,
      });
      if (!geom) return null;

      return (
        <g key={key} className="pointer-events-none">
          <g
            opacity={isDashed ? 0.88 : 0.9}
            filter="url(#xq-arrow-shadow)"
          >
            {isDashed ? (
              <>
                <line
                  x1={geom.shaftX1}
                  y1={geom.shaftY1}
                  x2={geom.shaftX2}
                  y2={geom.shaftY2}
                  stroke="#14100E"
                  strokeWidth={numericStroke + 3}
                  strokeLinecap="round"
                  strokeDasharray="11 7"
                  strokeOpacity="0.52"
                />
                <line
                  x1={geom.shaftX1}
                  y1={geom.shaftY1}
                  x2={geom.shaftX2}
                  y2={geom.shaftY2}
                  stroke={color}
                  strokeWidth={strokeW}
                  strokeLinecap="round"
                  strokeDasharray="11 7"
                />
                <path
                  d={geom.headPath}
                  fill={color}
                  stroke="#14100E"
                  strokeWidth="1.6"
                  strokeOpacity="0.55"
                  strokeLinejoin="round"
                  paintOrder="stroke fill"
                />
              </>
            ) : (
              <>
                <path
                  d={geom.unifiedPath}
                  fill={color}
                  stroke="#14100E"
                  strokeWidth="1.8"
                  strokeOpacity="0.58"
                  strokeLinejoin="round"
                  paintOrder="stroke fill"
                />
                <line
                  x1={geom.shaftX1}
                  y1={geom.shaftY1}
                  x2={geom.shaftX2}
                  y2={geom.shaftY2}
                  stroke="#FFF8E8"
                  strokeOpacity="0.22"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </>
            )}
          </g>
          {geom.label && (
            <g
              transform={`translate(${geom.label.x}, ${geom.label.y})`}
              filter="url(#xq-arrow-shadow)"
            >
              <rect
                x={-geom.label.boxWidth / 2}
                y={-geom.label.boxHeight / 2}
                width={geom.label.boxWidth}
                height={geom.label.boxHeight}
                rx={geom.label.boxHeight / 2}
                fill="#171311"
                fillOpacity="0.9"
                stroke={color}
                strokeWidth="1.25"
                strokeOpacity="0.88"
              />
              <text
                x="0"
                y="0.5"
                textAnchor="middle"
                dominantBaseline="central"
                fill="#F4EFE2"
                fontSize={geom.label.fontSize}
                className="font-mono-tabular font-semibold"
              >
                {arrow.scoreText}
              </text>
            </g>
          )}
        </g>
      );
    };

    const renderUserArrow = (
      from: Position,
      to: Position,
      color: BoardAnnotationColor,
      key: string,
      isPreview = false
    ) => {
      if (from.row === to.row && from.col === to.col) return null;
      const vf = toVisualCoord(from.row, from.col);
      const vt = toVisualCoord(to.row, to.col);
      const x1 = OFFSET_X + vf.vCol * STEP;
      const y1 = OFFSET_Y + vf.vRow * STEP;
      const x2 = OFFSET_X + vt.vCol * STEP;
      const y2 = OFFSET_Y + vt.vRow * STEP;
      const geom = computeArrowGeometry(x1, y1, x2, y2, {
        step: STEP,
        strokeWidth: 9.5,
      });
      if (!geom) return null;
      const hex = USER_ANNOTATION_HEX[color];
      return (
        <g
          key={key}
          opacity={isPreview ? 0.62 : 0.88}
          filter={isPreview ? undefined : 'url(#xq-arrow-shadow)'}
          className="pointer-events-none"
        >
          {isPreview ? (
            <>
              <line
                x1={geom.shaftX1}
                y1={geom.shaftY1}
                x2={geom.shaftX2}
                y2={geom.shaftY2}
                stroke="#14100E"
                strokeWidth="12.5"
                strokeLinecap="round"
                strokeDasharray="10 6"
                strokeOpacity="0.4"
              />
              <line
                x1={geom.shaftX1}
                y1={geom.shaftY1}
                x2={geom.shaftX2}
                y2={geom.shaftY2}
                stroke={hex}
                strokeWidth="9.5"
                strokeLinecap="round"
                strokeDasharray="10 6"
              />
              <path
                d={geom.headPath}
                fill={hex}
                stroke="#14100E"
                strokeWidth="1.6"
                strokeOpacity="0.45"
                strokeLinejoin="round"
                paintOrder="stroke fill"
              />
            </>
          ) : (
            <path
              d={geom.unifiedPath}
              fill={hex}
              stroke="#14100E"
              strokeWidth="1.8"
              strokeOpacity="0.54"
              strokeLinejoin="round"
              paintOrder="stroke fill"
            />
          )}
        </g>
      );
    };

    return (
      <svg
        viewBox="0 0 900 1000"
        className="absolute inset-0 w-full h-full pointer-events-none z-[35]"
        aria-hidden="true"
      >
        <defs>
          <filter id="xq-arrow-shadow" x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow
              dx="0"
              dy="2.5"
              stdDeviation="2.2"
              floodColor="#120E0B"
              floodOpacity="0.42"
            />
          </filter>
          <marker
            id="arrow-threat"
            viewBox="0 0 10 10"
            refX="7"
            refY="5"
            markerWidth="5.5"
            markerHeight="5.5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.2 L 9 5 L 0 8.8 z" fill="#C93A2E" fillOpacity="0.92" />
          </marker>
        </defs>

        {/* 照将（将军）攻击线脉动：从照将子连向受将帅/将 */}
        {checkAttackLines.map((ray, idx) => {
          const vf = toVisualCoord(ray.from.row, ray.from.col);
          const vt = toVisualCoord(ray.to.row, ray.to.col);
          const x1 = OFFSET_X + vf.vCol * STEP;
          const y1 = OFFSET_Y + vf.vRow * STEP;
          const x2 = OFFSET_X + vt.vCol * STEP;
          const y2 = OFFSET_Y + vt.vRow * STEP;
          return (
            <g key={`check-ray-${idx}-${ray.from.row}-${ray.from.col}`} className="pointer-events-none">
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke="#E03126"
                strokeWidth="7"
                strokeLinecap="round"
                strokeOpacity="0.24"
              />
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke="#F59E0B"
                strokeWidth="3.2"
                strokeLinecap="round"
                strokeDasharray="10 8"
                markerEnd="url(#arrow-threat)"
                className="animate-check-ray"
              />
              <circle
                cx={x1}
                cy={y1}
                r="40"
                fill="none"
                stroke="#E03126"
                strokeWidth="2.4"
                strokeDasharray="6 5"
                strokeOpacity="0.72"
              />
            </g>
          );
        })}

        {/* MultiPV 引擎主变/次变箭头层 */}
        {multiPvArrows.map((arrow) =>
          renderSvgArrow(
            arrow,
            `pv-arrow-${arrow.rank}`,
            arrow.rank === 1 ? 'var(--xq-accent-jade)' : '#B87D1E',
            arrow.rank !== 1,
            arrow.isConsensus ? '11.5' : arrow.rank === 1 ? '10.5' : '7',
            arrow.rank === 1 ? 0.46 : arrow.rank === 2 ? 0.64 : 0.34
          )
        )}

        {/* 双擎对比模式：副引擎首推着法天青蓝箭头 */}
        {secondaryPvArrow &&
          renderSvgArrow(
            secondaryPvArrow,
            'secondary-engine-arrow',
            'var(--xq-accent-azure)',
            false,
            '9.5',
            0.64
          )}

        {/* 对手威胁雷达箭头 */}
        {threatArrow &&
          renderSvgArrow(threatArrow, 'threat-arrow', '#C93A2E', true, '8.5')}

        {/* 复盘失误对比覆盖层：实战失误虚线轨迹 + 引擎错失正着翠绿实线箭头 */}
        {reviewOverlay && (() => {
          const mistakeColor =
            reviewOverlay.playedQuality === '败' ? '#D6453A' : '#D9942A';
          const pf = toVisualCoord(
            reviewOverlay.playedFrom.row,
            reviewOverlay.playedFrom.col,
          );
          const pt = toVisualCoord(
            reviewOverlay.playedTo.row,
            reviewOverlay.playedTo.col,
          );
          const px1 = OFFSET_X + pf.vCol * STEP;
          const py1 = OFFSET_Y + pf.vRow * STEP;
          const px2 = OFFSET_X + pt.vCol * STEP;
          const py2 = OFFSET_Y + pt.vRow * STEP;

          const bf = toVisualCoord(
            reviewOverlay.bestArrow.from.row,
            reviewOverlay.bestArrow.from.col,
          );
          const bx1 = OFFSET_X + bf.vCol * STEP;
          const by1 = OFFSET_Y + bf.vRow * STEP;
          const sameOrigin =
            reviewOverlay.bestArrow.from.row === reviewOverlay.playedFrom.row &&
            reviewOverlay.bestArrow.from.col === reviewOverlay.playedFrom.col;

          return (
            <g key="review-mistake-overlay" className="pointer-events-none">
              {/* 实战失误轨迹：虚线连接原位与落点，直观标出「误走路径」 */}
              <line
                x1={px1}
                y1={py1}
                x2={px2}
                y2={py2}
                stroke="#14100E"
                strokeWidth="6.5"
                strokeLinecap="round"
                strokeDasharray="8 7"
                strokeOpacity="0.32"
              />
              <line
                x1={px1}
                y1={py1}
                x2={px2}
                y2={py2}
                stroke={mistakeColor}
                strokeWidth="4.2"
                strokeLinecap="round"
                strokeDasharray="8 7"
                strokeOpacity="0.72"
              />
              <circle
                cx={px1}
                cy={py1}
                r="14"
                fill={mistakeColor}
                fillOpacity="0.16"
                stroke={mistakeColor}
                strokeWidth="2.4"
                strokeOpacity="0.82"
              />
              {/* 同子应改走别处时，在原位叠一圈淡翠绿虚环以锚定「正着起点」 */}
              {sameOrigin && (
                <circle
                  cx={bx1}
                  cy={by1}
                  r="22"
                  fill="none"
                  stroke="var(--xq-accent-jade)"
                  strokeWidth="2.4"
                  strokeDasharray="5 4"
                  strokeOpacity="0.78"
                />
              )}
              {renderSvgArrow(
                reviewOverlay.bestArrow,
                'review-best-arrow',
                'var(--xq-accent-jade)',
                false,
                '10.5',
                0.48,
              )}
            </g>
          );
        })()}

        {/* 锦囊提示箭头 */}
        {hintArrow &&
          renderSvgArrow(hintArrow, 'hint-arrow', '#CFA952', false, '11')}

        {/* 悬停幽灵预览箭头 */}
        {hoveredArrow &&
          renderSvgArrow(hoveredArrow, 'hovered-arrow', '#CFA952', false, '11')}

        {/* 右键手绘战术箭头与拖动预览 */}
        {userArrows.map((ua) => renderUserArrow(ua.from, ua.to, ua.color, ua.id, false))}
        {previewUserArrow &&
          renderUserArrow(
            previewUserArrow.from,
            previewUserArrow.to,
            previewUserArrow.color,
            'user-arrow-preview',
            true
          )}
      </svg>
    );
  }
);

/* ==================== 第 3 层：记忆化 90 交点与立体棋子单元格 ==================== */
const IntersectionCell: React.FC<{
  row: number;
  col: number;
  leftPct: number;
  topPct: number;
  piece: Piece | null;
  isSelected: boolean;
  isLegalTarget: boolean;
  isDragTargetHover: boolean;
  isBeingDragged: boolean;
  isDraggablePiece: boolean;
  glideOffset?: { dxPct: number; dyPct: number };
  glideSettling?: boolean;
  isLastMoveDest: boolean;
  moveQualityBadge?: '妙' | '缓' | '败' | null;
  impactCamp: Camp | null;
  impactIsCapture: boolean;
  impactId: number | null;
  shouldPlayLandAnim?: boolean;
  isPieceInCheck: boolean;
  isAlertShaking: boolean;
  setupValidEmpty?: boolean;
  setupInvalidEmpty?: boolean;
  boardTheme: BoardTheme;
  fontScheme: FontScheme;
  useTraditionalChar: boolean;
  onSelectIntersection: (row: number, col: number) => void;
}> = React.memo(
  ({
    row,
    col,
    leftPct,
    topPct,
    piece,
    isSelected,
    isLegalTarget,
    isDragTargetHover,
    isBeingDragged,
    isDraggablePiece,
    glideOffset,
    glideSettling = false,
    isLastMoveDest,
    moveQualityBadge = null,
    impactCamp,
    impactIsCapture,
    impactId,
    shouldPlayLandAnim = false,
    isPieceInCheck,
    isAlertShaking,
    setupValidEmpty = false,
    setupInvalidEmpty = false,
    boardTheme,
    fontScheme,
    useTraditionalChar,
    onSelectIntersection,
  }) => {
    return (
      <div
        style={{
          left: `${leftPct}%`,
          top: `${topPct}%`,
          width: '9.4%',
          height: '8.46%',
        }}
        className={`absolute -translate-x-1/2 -translate-y-1/2 flex items-center justify-center ${
          glideOffset ? 'z-30' : ''
        }`}
      >
        {impactId !== null && impactCamp && (
          <ImpactDustBurst
            camp={impactCamp}
            isCapture={impactIsCapture}
            effectId={impactId}
          />
        )}

        {isDragTargetHover && (
          <span
            aria-hidden="true"
            className="absolute -inset-1.5 rounded-full border-2 border-[#CFA952] bg-[#CFA952]/18 shadow-[0_0_12px_rgba(207,169,82,0.55)] pointer-events-none z-20"
          />
        )}

        {!piece && (
          <button
            type="button"
            onClick={() => onSelectIntersection(row, col)}
            aria-label={`交叉点 第${row + 1}横 第${col + 1}路`}
            className={`w-full h-full rounded-full flex items-center justify-center group focus:outline-none ${
              setupInvalidEmpty ? 'cursor-not-allowed' : 'cursor-pointer'
            }`}
          >
            {isLegalTarget ? (
              <span className="relative flex items-center justify-center w-5 h-5">
                <span className="w-3.5 h-3.5 rounded-full bg-[#3A684F] border border-[#CFA952] shadow-[0_0_6px_rgba(58,104,79,0.68)] transition-transform group-hover:scale-125" />
              </span>
            ) : setupValidEmpty ? (
              <span className="w-3 h-3 rounded-full bg-[#2B9B74]/35 border border-[#2B9B74]/75 transition-transform group-hover:scale-125" />
            ) : setupInvalidEmpty ? (
              <span className="w-2.5 h-2.5 rounded-full bg-transparent group-hover:bg-[#C8372D]/35 transition-colors" />
            ) : (
              <span className="w-2 h-2 rounded-full bg-transparent group-hover:bg-[#962B28]/25 transition-colors" />
            )}
          </button>
        )}

        {piece && (
          <div
            style={
              glideOffset
                ? {
                    transform: glideSettling
                      ? 'translate3d(0, 0, 0)'
                      : `translate3d(${glideOffset.dxPct}%, ${glideOffset.dyPct}%, 0)`,
                    transition: glideSettling
                      ? `transform ${PIECE_GLIDE_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`
                      : 'none',
                    willChange: 'transform',
                  }
                : undefined
            }
            className={`relative w-full h-full flex items-center justify-center ${
              isBeingDragged ? 'opacity-25' : ''
            } ${isDraggablePiece ? 'touch-none' : ''}`}
          >
            <div
              key={piece.id}
              className={`relative w-full h-full flex items-center justify-center ${
                shouldPlayLandAnim && !glideOffset ? 'animate-piece-land' : ''
              }`}
            >
              <XiangqiPiece
                piece={piece}
                isSelected={isSelected}
                isLastMove={isLastMoveDest}
                isInCheck={isPieceInCheck}
                isAlertShaking={isAlertShaking}
                themeId={boardTheme}
                fontScheme={fontScheme}
                useTraditionalChar={useTraditionalChar}
                onSelectIntersection={onSelectIntersection}
              />

              {moveQualityBadge === '妙' && (
                <span
                  aria-label="引擎最佳着法（妙）"
                  title="妙着（高价值最佳着法）"
                  className="absolute -top-[5%] -right-[5%] z-[35] pointer-events-none w-[38%] h-[38%] min-w-[18px] min-h-[18px] max-w-[24px] max-h-[24px] flex items-center justify-center drop-shadow-[0_2px_4px_rgba(12,8,5,0.58)]"
                >
                  <svg viewBox="0 0 100 100" className="w-full h-full" aria-hidden="true">
                    <defs>
                      <radialGradient id="xq-best-star-jade" cx="35%" cy="30%" r="70%">
                        <stop offset="0%" stopColor="#3CB98C" />
                        <stop offset="55%" stopColor="#2B9B74" />
                        <stop offset="100%" stopColor="#1C6F52" />
                      </radialGradient>
                    </defs>
                    <circle cx="50" cy="50" r="48" fill="#16110D" fillOpacity="0.55" />
                    <circle cx="50" cy="50" r="45.5" fill="#EDE0C2" />
                    <circle cx="50" cy="50" r="39.5" fill="url(#xq-best-star-jade)" />
                    <circle
                      cx="50"
                      cy="50"
                      r="35"
                      fill="none"
                      stroke="#FAF4E4"
                      strokeOpacity="0.32"
                      strokeWidth="1.6"
                    />
                    <g transform="translate(0, 1.5)">
                      <polygon
                        transform="translate(0, 2)"
                        points="50,24 57.6,39.5 74.8,41.9 62.4,54.1 65.3,71.2 50,63.1 34.7,71.2 37.6,54.1 25.2,41.9 42.4,39.5"
                        fill="#124734"
                        fillOpacity="0.55"
                        stroke="#124734"
                        strokeOpacity="0.4"
                        strokeWidth="2.4"
                        strokeLinejoin="round"
                      />
                      <polygon
                        points="50,24 57.6,39.5 74.8,41.9 62.4,54.1 65.3,71.2 50,63.1 34.7,71.2 37.6,54.1 25.2,41.9 42.4,39.5"
                        fill="#FAF4E4"
                        stroke="#FAF4E4"
                        strokeWidth="2.2"
                        strokeLinejoin="round"
                      />
                    </g>
                  </svg>
                </span>
              )}

              {(moveQualityBadge === '缓' || moveQualityBadge === '败') && (
                <span
                  aria-label={moveQualityBadge === '败' ? '败着（明显失误）' : '缓着（有更佳正着）'}
                  title={moveQualityBadge === '败' ? '败着（明显失误）' : '缓着（有更佳正着）'}
                  className="absolute -top-[5%] -right-[5%] z-[35] pointer-events-none w-[38%] h-[38%] min-w-[18px] min-h-[18px] max-w-[24px] max-h-[24px] flex items-center justify-center drop-shadow-[0_2px_4px_rgba(12,8,5,0.62)]"
                >
                  <svg viewBox="0 0 100 100" className="w-full h-full" aria-hidden="true">
                    <defs>
                      <radialGradient
                        id={moveQualityBadge === '败' ? 'xq-medal-blunder' : 'xq-medal-inaccuracy'}
                        cx="35%"
                        cy="30%"
                        r="70%"
                      >
                        {moveQualityBadge === '败' ? (
                          <>
                            <stop offset="0%" stopColor="#EC594D" />
                            <stop offset="55%" stopColor="#CC382C" />
                            <stop offset="100%" stopColor="#941E15" />
                          </>
                        ) : (
                          <>
                            <stop offset="0%" stopColor="#EDB14A" />
                            <stop offset="55%" stopColor="#D68E22" />
                            <stop offset="100%" stopColor="#9E6210" />
                          </>
                        )}
                      </radialGradient>
                    </defs>
                    <circle cx="50" cy="50" r="48" fill="#16110D" fillOpacity="0.58" />
                    <circle cx="50" cy="50" r="45.5" fill="#EDE0C2" />
                    <circle
                      cx="50"
                      cy="50"
                      r="39.5"
                      fill={`url(#${
                        moveQualityBadge === '败' ? 'xq-medal-blunder' : 'xq-medal-inaccuracy'
                      })`}
                    />
                    <circle
                      cx="50"
                      cy="50"
                      r="35"
                      fill="none"
                      stroke="#FAF4E4"
                      strokeOpacity="0.32"
                      strokeWidth="1.6"
                    />
                    <text
                      x="50"
                      y="53"
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#FAF4E4"
                      fontSize="41"
                      fontWeight="800"
                      fontFamily="ui-sans-serif, system-ui, -apple-system, sans-serif"
                      letterSpacing="-2"
                    >
                      {moveQualityBadge === '败' ? '??' : '?!'}
                    </text>
                  </svg>
                </span>
              )}

              {isLegalTarget && (
                <button
                  type="button"
                  onClick={() => onSelectIntersection(row, col)}
                  aria-label={`吃掉${piece.camp === 'red' ? '红' : '黑'}子`}
                  className="absolute -inset-1 z-40 cursor-pointer pointer-events-auto flex items-center justify-center"
                >
                  <span className="w-full h-full rounded-full border-2 border-[#C8372D] shadow-[0_0_12px_rgba(200,55,45,0.85)]" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }
);

export const Board: React.FC<BoardProps> = React.memo(
  ({
    pieces,
    turn,
    selectedPieceId,
    legalMoves,
    lastMove,
    multiPvArrows = [],
    secondaryPvArrow = null,
    threatArrow = null,
    reviewOverlay = null,
    hoveredArrow = null,
    hintArrow = null,
    showBestMoveBadge = false,
    impactEffect = null,
    redCheckPos: propRedCheckPos,
    blackCheckPos: propBlackCheckPos,
    checkAttackLines = [],
    checkSealEffect = null,
    illegalCheckCamp = null,
    illegalMoveWarning = null,
    terminalOutcome = null,
    terminalDismissed = false,
    onDismissTerminal,
    onRestoreTerminal,
    onTerminalPrimaryAction,
    terminalPrimaryLabel = '拆棋复盘',
    onTerminalExtraAction,
    terminalExtraLabel,
    onTerminalRestartAction,
    terminalRestartLabel = '重开一局',
    onTerminalShareAction,
    drawClaimPrompt = null,
    onAcceptDrawClaim,
    onDismissDrawClaim,
    onStepBackFromViolation,
    boardTheme,
    appTheme = 'dark',
    fontScheme,
    useTraditionalChar,
    showCoordinates = true,
    flipped,
    workspace,
    setupTemplate = null,
    isVariationActive = false,
    isBotThinking = false,
    annotationResetKey,
    initialAnnotations,
    clearAnnotationsNonce = 0,
    onUserAnnotationsChange,
    onAnnotationsSnapshotChange,
    onUserEditedAnnotations,
    onSelectIntersection,
    onEnsureSelectedPiece,
    onDropMove,
    onWheelStep,
  }) => {
    const themeColors = getBoardSurfacePalette(boardTheme, appTheme);
    const canvasRef = useRef<HTMLDivElement | null>(null);
    const lastWheelStepAtRef = useRef<number>(0);

    const handleCanvasWheel = useCallback(
      (e: React.WheelEvent<HTMLDivElement>) => {
        if (!onWheelStep || e.ctrlKey || e.metaKey) return;
        if (dragCandidateRef.current?.active || rightDrawRef.current) return;
        if (Math.abs(e.deltaY) < 4 || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
        const now = Date.now();
        if (now - lastWheelStepAtRef.current < 90) return;
        lastWheelStepAtRef.current = now;
        onWheelStep(e.deltaY > 0 ? 1 : -1);
      },
      [onWheelStep],
    );

    const boardGrid = useMemo(() => buildBoardGrid(pieces), [pieces]);

    const legalTargetSet = useMemo(() => {
      const set = new Set<number>();
      for (let i = 0; i < legalMoves.length; i++) {
        set.add(legalMoves[i].row * 9 + legalMoves[i].col);
      }
      return set;
    }, [legalMoves]);

    const { redCheckPos, blackCheckPos } = useMemo(() => {
      if (propRedCheckPos !== undefined || propBlackCheckPos !== undefined) {
        return {
          redCheckPos: propRedCheckPos ?? null,
          blackCheckPos: propBlackCheckPos ?? null,
        };
      }
      return {
        redCheckPos: isCampInCheck(pieces, 'red', boardGrid),
        blackCheckPos: isCampInCheck(pieces, 'black', boardGrid),
      };
    }, [propRedCheckPos, propBlackCheckPos, pieces, boardGrid]);

    const anyCheckPos = redCheckPos || blackCheckPos;
    const terminalCopy = terminalOutcome ? getTerminalCopy(terminalOutcome) : null;

    // ==================== FLIP 平滑滑移状态 ====================
    const prevPositionsRef = useRef<Map<string, Position>>(new Map());
    const prevFlippedRef = useRef<boolean>(flipped);
    const justDraggedRef = useRef<{ id: string; at: number } | null>(null);
    const [glideOffsets, setGlideOffsets] = useState<
      Record<string, { dxPct: number; dyPct: number }>
    >({});
    const [glideSettling, setGlideSettling] = useState(false);
    const [skipLandImpactId, setSkipLandImpactId] = useState<number | null>(null);
    const impactIdRef = useRef<number | null>(impactEffect?.id ?? null);
    impactIdRef.current = impactEffect?.id ?? null;

    useLayoutEffect(() => {
      const nextMap = new Map<string, Position>();
      for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i];
        nextMap.set(p.id, { row: p.row, col: p.col });
      }

      const flippedChanged = prevFlippedRef.current !== flipped;
      const hadPrev = prevPositionsRef.current.size > 0;
      const reducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

      const computed: Record<string, { dxPct: number; dyPct: number }> = {};

      if (hadPrev && !flippedChanged && !reducedMotion) {
        for (let i = 0; i < pieces.length; i++) {
          const p = pieces[i];
          const prev = prevPositionsRef.current.get(p.id);
          if (!prev || (prev.row === p.row && prev.col === p.col)) continue;
          if (
            justDraggedRef.current &&
            justDraggedRef.current.id === p.id &&
            Date.now() - justDraggedRef.current.at < 320
          ) {
            continue;
          }
          const vPrevRow = flipped ? 9 - prev.row : prev.row;
          const vPrevCol = flipped ? 8 - prev.col : prev.col;
          const vCurrRow = flipped ? 9 - p.row : p.row;
          const vCurrCol = flipped ? 8 - p.col : p.col;
          computed[p.id] = {
            dxPct: (vPrevCol - vCurrCol) * CELL_STEP_PCT,
            dyPct: (vPrevRow - vCurrRow) * CELL_STEP_PCT,
          };
        }
      }

      prevPositionsRef.current = nextMap;
      prevFlippedRef.current = flipped;

      if (Object.keys(computed).length === 0) {
        setGlideOffsets({});
        setGlideSettling(false);
        return;
      }

      // FLIP 平滑滑移已接管落子动画，抑制随后的 animate-piece-land 二次弹跳
      if (impactIdRef.current !== null) {
        setSkipLandImpactId(impactIdRef.current);
      }
      setGlideOffsets(computed);
      setGlideSettling(false);

      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setGlideSettling(true);
        });
      });
      const clearTimer = window.setTimeout(() => {
        setGlideOffsets({});
        setGlideSettling(false);
      }, PIECE_GLIDE_MS + 40);

      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
        window.clearTimeout(clearTimer);
      };
    }, [pieces, flipped]);

    // ==================== 右键战术标注（箭头 & 圆环，支持随节点自动存取） ====================
    const [userArrows, setUserArrows] = useState<BoardUserArrow[]>(
      () => initialAnnotations?.arrows || []
    );
    const [userCircles, setUserCircles] = useState<BoardUserCircle[]>(
      () => initialAnnotations?.circles || []
    );
    const [previewUserArrow, setPreviewUserArrow] = useState<{
      from: Position;
      to: Position;
      color: BoardAnnotationColor;
    } | null>(null);
    const userEditedFlagRef = useRef(false);
    const prevClearNonceRef = useRef(clearAnnotationsNonce);

    // 当切换手数/分支节点 (annotationResetKey) 时，恢复该节点已保存的画线标注
    useEffect(() => {
      userEditedFlagRef.current = false;
      setUserArrows(initialAnnotations?.arrows || []);
      setUserCircles(initialAnnotations?.circles || []);
      setPreviewUserArrow(null);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [annotationResetKey]);

    // 当点击底栏「清标注」按钮时，清空当前节点的标注并写回节点
    useEffect(() => {
      if (clearAnnotationsNonce !== prevClearNonceRef.current) {
        prevClearNonceRef.current = clearAnnotationsNonce;
        userEditedFlagRef.current = true;
        setUserArrows([]);
        setUserCircles([]);
        setPreviewUserArrow(null);
      }
    }, [clearAnnotationsNonce]);

    const clearUserAnnotations = useCallback(() => {
      userEditedFlagRef.current = true;
      setUserArrows([]);
      setUserCircles([]);
      setPreviewUserArrow(null);
    }, []);

    // ==================== 拖拽走子 & 右键绘制 Pointer 状态机 ====================
    const canDragPieces =
      workspace !== 'setup' && !terminalOutcome && !isBotThinking && !!turn;

    const dragCandidateRef = useRef<{
      pointerId: number;
      piece: Piece;
      startX: number;
      startY: number;
      active: boolean;
    } | null>(null);

    const rightDrawRef = useRef<{
      pointerId: number;
      startRow: number;
      startCol: number;
      color: BoardAnnotationColor;
    } | null>(null);

    const suppressNextClickRef = useRef(false);
    const dragOverlayRef = useRef<HTMLDivElement | null>(null);
    const dragPosRef = useRef<{ xPct: number; yPct: number }>({ xPct: 0, yPct: 0 });
    const [dragVisual, setDragVisual] = useState<{
      piece: Piece;
      hoverRow: number;
      hoverCol: number;
    } | null>(null);

    const getBoardCoordsFromClient = useCallback(
      (clientX: number, clientY: number) => {
        const el = canvasRef.current;
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        const relX = (clientX - rect.left) / rect.width;
        const relY = (clientY - rect.top) / rect.height;
        const xNorm = relX * 900;
        const yNorm = relY * 1000;
        const vCol = Math.max(0, Math.min(8, Math.round((xNorm - OFFSET_X) / STEP)));
        const vRow = Math.max(0, Math.min(9, Math.round((yNorm - OFFSET_Y) / STEP)));
        const row = flipped ? 9 - vRow : vRow;
        const col = flipped ? 8 - vCol : vCol;
        return {
          row,
          col,
          xPct: Math.max(0, Math.min(100, relX * 100)),
          yPct: Math.max(0, Math.min(100, relY * 100)),
        };
      },
      [flipped]
    );

    const handleCanvasPointerDown = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        const coords = getBoardCoordsFromClient(e.clientX, e.clientY);
        if (!coords) return;

        if (e.button === 2) {
          e.preventDefault();
          const color: BoardAnnotationColor =
            e.altKey && e.shiftKey
              ? 'azure'
              : e.altKey
              ? 'jade'
              : e.shiftKey
              ? 'crimson'
              : 'gold';
          rightDrawRef.current = {
            pointerId: e.pointerId,
            startRow: coords.row,
            startCol: coords.col,
            color,
          };
          setPreviewUserArrow({
            from: { row: coords.row, col: coords.col },
            to: { row: coords.row, col: coords.col },
            color,
          });
          try {
            canvasRef.current?.setPointerCapture(e.pointerId);
          } catch {
            // Ignore pointer capture restriction
          }
          return;
        }

        if (e.button === 0 && canDragPieces) {
          const piece = boardGrid[coords.row * 9 + coords.col];
          if (piece && piece.camp === turn) {
            dragCandidateRef.current = {
              pointerId: e.pointerId,
              piece,
              startX: e.clientX,
              startY: e.clientY,
              active: false,
            };
          }
        }
      },
      [getBoardCoordsFromClient, canDragPieces, boardGrid, turn]
    );

    const handleCanvasPointerMove = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (rightDrawRef.current && rightDrawRef.current.pointerId === e.pointerId) {
          const coords = getBoardCoordsFromClient(e.clientX, e.clientY);
          if (coords) {
            const { startRow, startCol, color } = rightDrawRef.current;
            setPreviewUserArrow((prev) =>
              prev && prev.to.row === coords.row && prev.to.col === coords.col
                ? prev
                : {
                    from: { row: startRow, col: startCol },
                    to: { row: coords.row, col: coords.col },
                    color,
                  }
            );
          }
          return;
        }

        const cand = dragCandidateRef.current;
        if (cand && cand.pointerId === e.pointerId) {
          if (!cand.active) {
            const dist = Math.hypot(e.clientX - cand.startX, e.clientY - cand.startY);
            if (dist < 6) return;
            cand.active = true;
            try {
              canvasRef.current?.setPointerCapture(e.pointerId);
            } catch {
              // Ignore pointer capture restriction
            }
            onEnsureSelectedPiece?.(cand.piece.id);
          }
          const coords = getBoardCoordsFromClient(e.clientX, e.clientY);
          if (coords) {
            dragPosRef.current = { xPct: coords.xPct, yPct: coords.yPct };
            const overlayEl = dragOverlayRef.current;
            if (overlayEl) {
              overlayEl.style.left = `${coords.xPct}%`;
              overlayEl.style.top = `${coords.yPct}%`;
            }
            setDragVisual((prev) =>
              prev &&
              prev.piece.id === cand.piece.id &&
              prev.hoverRow === coords.row &&
              prev.hoverCol === coords.col
                ? prev
                : {
                    piece: cand.piece,
                    hoverRow: coords.row,
                    hoverCol: coords.col,
                  }
            );
          }
        }
      },
      [getBoardCoordsFromClient, onEnsureSelectedPiece]
    );

    const handleCanvasPointerEnd = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (rightDrawRef.current && rightDrawRef.current.pointerId === e.pointerId) {
          const { startRow, startCol, color } = rightDrawRef.current;
          rightDrawRef.current = null;
          setPreviewUserArrow(null);
          try {
            if (canvasRef.current?.hasPointerCapture(e.pointerId)) {
              canvasRef.current.releasePointerCapture(e.pointerId);
            }
          } catch {
            // Ignore release error
          }

          if (e.type === 'pointerup') {
            const coords = getBoardCoordsFromClient(e.clientX, e.clientY);
            if (coords) {
              userEditedFlagRef.current = true;
              if (coords.row === startRow && coords.col === startCol) {
                setUserCircles((prev) => {
                  const idx = prev.findIndex(
                    (c) => c.pos.row === startRow && c.pos.col === startCol
                  );
                  if (idx >= 0) {
                    if (prev[idx].color === color) {
                      return prev.filter((_, i) => i !== idx);
                    }
                    return prev.map((c, i) => (i === idx ? { ...c, color } : c));
                  }
                  return [
                    ...prev,
                    {
                      id: `uc-${startRow}-${startCol}-${Date.now()}`,
                      pos: { row: startRow, col: startCol },
                      color,
                    },
                  ];
                });
              } else {
                setUserArrows((prev) => {
                  const idx = prev.findIndex(
                    (a) =>
                      a.from.row === startRow &&
                      a.from.col === startCol &&
                      a.to.row === coords.row &&
                      a.to.col === coords.col
                  );
                  if (idx >= 0) {
                    if (prev[idx].color === color) {
                      return prev.filter((_, i) => i !== idx);
                    }
                    return prev.map((a, i) => (i === idx ? { ...a, color } : a));
                  }
                  return [
                    ...prev,
                    {
                      id: `ua-${startRow}-${startCol}-${coords.row}-${coords.col}-${Date.now()}`,
                      from: { row: startRow, col: startCol },
                      to: { row: coords.row, col: coords.col },
                      color,
                    },
                  ];
                });
              }
            }
          }
          return;
        }

        const cand = dragCandidateRef.current;
        if (cand && cand.pointerId === e.pointerId) {
          const wasActive = cand.active;
          const dragPiece = cand.piece;
          dragCandidateRef.current = null;
          setDragVisual(null);
          try {
            if (canvasRef.current?.hasPointerCapture(e.pointerId)) {
              canvasRef.current.releasePointerCapture(e.pointerId);
            }
          } catch {
            // Ignore release error
          }

          if (wasActive) {
            suppressNextClickRef.current = true;
            window.setTimeout(() => {
              suppressNextClickRef.current = false;
            }, 60);

            if (e.type === 'pointerup') {
              const coords = getBoardCoordsFromClient(e.clientX, e.clientY);
              if (
                coords &&
                (coords.row !== dragPiece.row || coords.col !== dragPiece.col)
              ) {
                justDraggedRef.current = { id: dragPiece.id, at: Date.now() };
                onDropMove?.(
                  { row: dragPiece.row, col: dragPiece.col },
                  { row: coords.row, col: coords.col }
                );
              }
            }
          }
        }
      },
      [getBoardCoordsFromClient, onDropMove]
    );

    const handleIntersectionSelectWrapped = useCallback(
      (row: number, col: number) => {
        if (suppressNextClickRef.current) return;
        const targetPiece = boardGrid[row * 9 + col];
        if (
          workspace !== 'study' &&
          !targetPiece &&
          !legalTargetSet.has(row * 9 + col) &&
          (userArrows.length > 0 || userCircles.length > 0)
        ) {
          clearUserAnnotations();
        }
        onSelectIntersection(row, col);
      },
      [
        workspace,
        boardGrid,
        legalTargetSet,
        userArrows.length,
        userCircles.length,
        clearUserAnnotations,
        onSelectIntersection,
      ]
    );

    const modeRimClass = isVariationActive
      ? 'ring-2 ring-[#CFA952] shadow-[0_0_18px_rgba(207,169,82,0.22)]'
      : workspace === 'setup'
      ? 'ring-2 ring-[#BD7738]'
      : '';

    const verticalReserve = workspace === 'setup' ? 'calc(44px + 0.75rem)' : 'calc(84px + 1.75rem)';
    const horizontalReserve = workspace === 'study' ? 'calc(54px + 0.75rem)' : '20px';
    const hasUserAnnotations = userArrows.length > 0 || userCircles.length > 0;
    const prevHadAnnotationsRef = useRef(false);

    useEffect(() => {
      onUserAnnotationsChange?.(hasUserAnnotations);
      const snapshot = { arrows: userArrows, circles: userCircles };
      if (hasUserAnnotations || prevHadAnnotationsRef.current) {
        onAnnotationsSnapshotChange?.(snapshot);
      }
      if (userEditedFlagRef.current) {
        userEditedFlagRef.current = false;
        onUserEditedAnnotations?.(snapshot);
      }
      prevHadAnnotationsRef.current = hasUserAnnotations;
    }, [
      hasUserAnnotations,
      userArrows,
      userCircles,
      onUserAnnotationsChange,
      onAnnotationsSnapshotChange,
      onUserEditedAnnotations,
    ]);

    return (
      <div className="relative flex items-center justify-center gap-3 select-none">
        {/* 桌面棋盘主体容器：基于 cqh/cqw 容器自适应 */}
        <div
          className="relative transition-all xq-board-stage-width"
          style={
            {
              '--xq-v-reserve': verticalReserve,
              '--xq-h-reserve': horizontalReserve,
            } as React.CSSProperties
          }
        >
          <div
            className={`relative rounded-xl p-2.5 border-2 transition-all duration-200 ${themeColors.frameClass} ${modeRimClass}`}
          >
            {/* 四个传统黄铜回纹包角 */}
            <span className="absolute top-1.5 left-1.5 w-4 h-4 border-t-2 border-l-2 border-[#CFA952]/45 pointer-events-none" />
            <span className="absolute top-1.5 right-1.5 w-4 h-4 border-t-2 border-r-2 border-[#CFA952]/45 pointer-events-none" />
            <span className="absolute bottom-1.5 left-1.5 w-4 h-4 border-b-2 border-l-2 border-[#CFA952]/45 pointer-events-none" />
            <span className="absolute bottom-1.5 right-1.5 w-4 h-4 border-b-2 border-r-2 border-[#CFA952]/45 pointer-events-none" />

            {/* 终局或将军角标（终局印章收起后可点按再现） */}
            {terminalCopy ? (
              <button
                type="button"
                onClick={onRestoreTerminal}
                title="点击查看终局结果卡片"
                className="absolute top-3 right-4 z-40 px-2.5 py-0.5 rounded bg-[#962B28] text-[#F4EFE2] text-xs font-serif-sc font-bold tracking-widest shadow-md border border-[#CFA952]/65 cursor-pointer hover:bg-[#AA332E] transition-colors"
              >
                {terminalCopy.badge}
              </button>
            ) : (
              anyCheckPos && (
                <div className="absolute top-3 right-4 z-40 px-2.5 py-0.5 rounded bg-[#B83A32] text-[#F4EFE2] text-xs font-serif-sc font-bold tracking-widest shadow-md border border-[#CFA952]/55 pointer-events-none">
                  將軍
                </div>
              )
            )}

            {/* 内联推演支线激活提示角标 */}
            {isVariationActive && (
              <div className="absolute top-3 left-4 z-40 px-2 py-0.5 rounded bg-[#CFA952] text-[#18120E] text-xs font-semibold shadow pointer-events-none">
                推演分支中
              </div>
            )}

            {/* 内部盘面画布 (宽高比 9:10) */}
            <div
              ref={canvasRef}
              onContextMenu={(e) => e.preventDefault()}
              onWheel={dragVisual ? undefined : handleCanvasWheel}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerEnd}
              onPointerCancel={handleCanvasPointerEnd}
              onLostPointerCapture={handleCanvasPointerEnd}
              className={`relative w-full aspect-[9/10] rounded-lg overflow-hidden shadow-inner ${
                canDragPieces ? 'touch-none' : ''
              }`}
            >
              <StaticBoardSurface
                boardTheme={boardTheme}
                appTheme={appTheme}
                flipped={flipped}
                showCoordinates={showCoordinates}
              />

              <BoardUnderlayLayer
                flipped={flipped}
                lastMove={lastMove}
                lastMoveStrokes={getXiangqiTheme(boardTheme).board}
                userCircles={userCircles}
              />

              {/* 60 回合自然限着 / 三次重复 / 死和 / 单方长将违例 提示卡 */}
              {drawClaimPrompt && !terminalOutcome && (
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  className="absolute top-3 left-1/2 -translate-x-1/2 z-40 w-[min(94%,25rem)] pointer-events-auto"
                >
                  <div
                    className={`rounded-lg border px-3.5 py-2.5 shadow-[0_12px_28px_rgba(12,10,8,0.62)] flex items-center justify-between gap-2.5 ${
                      drawClaimPrompt.isViolationAlert
                        ? 'border-[#C8372D]/85 bg-[#241312]/95'
                        : 'border-[#CFA952]/70 bg-[#1B1613]/94'
                    }`}
                  >
                    <div className="min-w-0">
                      <div
                        className={`flex items-center gap-1.5 text-xs font-semibold ${
                          drawClaimPrompt.isViolationAlert
                            ? 'text-[#F5B0A8]'
                            : 'text-[#EED38A]'
                        }`}
                      >
                        {drawClaimPrompt.isViolationAlert ? (
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[#E05347]" />
                        ) : (
                          <Scale className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span className="truncate">{drawClaimPrompt.label}</span>
                      </div>
                      <p
                        className={`text-xs truncate mt-0.5 ${
                          drawClaimPrompt.isViolationAlert
                            ? 'text-[#D99B94]'
                            : 'text-[#C5A880]'
                        }`}
                      >
                        {drawClaimPrompt.detail}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {drawClaimPrompt.isViolationAlert ? (
                        onStepBackFromViolation && (
                          <button
                            type="button"
                            onClick={onStepBackFromViolation}
                            className="px-2.5 py-1 rounded xq-btn-primary text-xs whitespace-nowrap cursor-pointer"
                          >
                            退回变着
                          </button>
                        )
                      ) : (
                        onAcceptDrawClaim && (
                          <button
                            type="button"
                            onClick={onAcceptDrawClaim}
                            className="px-2.5 py-1 rounded xq-btn-primary text-xs whitespace-nowrap cursor-pointer"
                          >
                            判和
                          </button>
                        )
                      )}
                      {onDismissDrawClaim && (
                        <button
                          type="button"
                          onClick={onDismissDrawClaim}
                          className="px-2 py-1 rounded xq-btn-secondary text-xs whitespace-nowrap cursor-pointer"
                        >
                          {drawClaimPrompt.isViolationAlert ? '忽略' : '继续'}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* 棋盘非法走子 / 错题盲测反馈浮条（全穿透点击，不遮挡走子） */}
              {!terminalOutcome && illegalMoveWarning && (
                <div
                  role="status"
                  aria-live="polite"
                  className="absolute top-3 left-1/2 -translate-x-1/2 z-50 max-w-[92%] pointer-events-none"
                >
                  <div className="px-3 py-1 rounded-md border border-[var(--xq-accent-amber)]/75 bg-[#1B1613]/92 text-[#EED38A] text-xs font-medium shadow-lg flex items-center gap-1.5 whitespace-nowrap max-w-full">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[var(--xq-accent-amber)]" />
                    <span className="truncate">{illegalMoveWarning}</span>
                  </div>
                </div>
              )}

              {/* 将军瞬态书法朱印（全穿透点击，不遮挡落子） */}
              {checkSealEffect && !terminalOutcome && (
                <div
                  key={`check-seal-${checkSealEffect.id}`}
                  aria-hidden="true"
                  className="absolute top-[15%] left-1/2 -translate-x-1/2 z-40 pointer-events-none"
                >
                  <div className="animate-check-seal px-5 py-2 rounded-lg border-2 border-[#CFA952]/75 bg-[#8B2420]/92 shadow-[0_10px_24px_rgba(16,12,8,0.52)] flex flex-col items-center gap-0.5">
                    <span className="font-calligraphy text-4xl leading-none tracking-[0.22em] text-[#F4EFE2] drop-shadow">
                      將軍
                    </span>
                    <span className="text-xs font-serif-sc tracking-widest text-[#EED38A]">
                      {checkSealEffect.camp === 'red' ? '紅帥受將 · 須應將' : '黑將受將 · 須應將'}
                    </span>
                  </div>
                </div>
              )}

              {/* 将死 / 绝杀 / 困毙 / 限着重复和棋 / 认输 / 超时 终局印章 */}
              {terminalOutcome && terminalCopy && !terminalDismissed && (
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-40 w-[min(92%,22.5rem)] pointer-events-auto"
                >
                  <div className="animate-endgame-seal relative rounded-xl border-2 border-[#CFA952]/75 bg-[#1B1613]/94 px-5 py-4 text-center shadow-[0_18px_42px_rgba(12,10,8,0.68)]">
                    {onDismissTerminal && (
                      <button
                        type="button"
                        onClick={onDismissTerminal}
                        title="收起印章继续查看棋盘"
                        className="absolute top-2 right-2 p-1 rounded-md text-[#C5A880] hover:text-[#F4EFE2] hover:bg-white/10 cursor-pointer transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}

                    <div className="inline-flex items-center justify-center px-3 py-0.5 rounded border border-[#CFA952]/50 bg-[#962B28]/90 font-calligraphy text-2xl tracking-[0.25em] text-[#F4EFE2] mb-2">
                      {terminalCopy.seal}
                    </div>

                    <div className="text-base font-serif-sc font-bold text-[#F4EFE2]">
                      {terminalCopy.title}
                    </div>
                    <p className="mt-1 text-[0.8125rem] text-[#C5A880]">{terminalCopy.desc}</p>

                    <div className="mt-3.5 flex items-center justify-center gap-2 flex-wrap">
                      {onTerminalExtraAction && terminalExtraLabel && (
                        <button
                          type="button"
                          onClick={onTerminalExtraAction}
                          className="px-3 py-1.5 rounded-md xq-btn-engine-on text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <ArrowRightCircle className="w-3.5 h-3.5" />
                          <span>{terminalExtraLabel}</span>
                        </button>
                      )}
                      {onTerminalPrimaryAction && (
                        <button
                          type="button"
                          onClick={onTerminalPrimaryAction}
                          className="px-3 py-1.5 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <ArrowRightCircle className="w-3.5 h-3.5" />
                          <span>{terminalPrimaryLabel}</span>
                        </button>
                      )}
                      {onTerminalRestartAction && (
                        <button
                          type="button"
                          onClick={onTerminalRestartAction}
                          className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <RotateCcw className="w-3.5 h-3.5 opacity-80" />
                          <span>{terminalRestartLabel}</span>
                        </button>
                      )}
                      {onTerminalShareAction && (
                        <button
                          type="button"
                          onClick={onTerminalShareAction}
                          className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <Share2 className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                          <span>分享本局</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* 第三层：90 个记忆化交叉点与立体棋子 */}
              <div className="absolute inset-0">
                {Array.from({ length: 10 }).map((_, row) =>
                  Array.from({ length: 9 }).map((__, col) => {
                    const vRow = flipped ? 9 - row : row;
                    const vCol = flipped ? 8 - col : col;
                    const leftPct = ((OFFSET_X + vCol * STEP) / 900) * 100;
                    const topPct = ((OFFSET_Y + vRow * STEP) / 1000) * 100;

                    const idx = row * 9 + col;
                    const piece = boardGrid[idx];
                    const isSelected = piece
                      ? piece.id === selectedPieceId ||
                        (workspace === 'setup' &&
                          setupTemplate?.type === 'general' &&
                          piece.type === 'general' &&
                          piece.camp === setupTemplate.camp)
                      : false;
                    const isLegalTarget = legalTargetSet.has(idx);
                    const isDragTargetHover =
                      dragVisual !== null &&
                      dragVisual.hoverRow === row &&
                      dragVisual.hoverCol === col &&
                      isLegalTarget;
                    const isBeingDragged =
                      dragVisual !== null && piece !== null && dragVisual.piece.id === piece.id;
                    const isDraggablePiece =
                      canDragPieces && piece !== null && piece.camp === turn;
                    const isLastMoveDest =
                      lastMove?.to.row === row && lastMove?.to.col === col;
                    const moveQualityBadge: '妙' | '缓' | '败' | null =
                      showBestMoveBadge &&
                      isLastMoveDest &&
                      (lastMove?.quality === '妙' ||
                        lastMove?.quality === '缓' ||
                        lastMove?.quality === '败')
                        ? lastMove.quality
                        : null;
                    const isImpactHere =
                      impactEffect !== null &&
                      impactEffect.row === row &&
                      impactEffect.col === col;
                    const isPieceInCheck =
                      piece !== null &&
                      piece.type === 'general' &&
                      ((piece.camp === 'red' && redCheckPos !== null) ||
                        (piece.camp === 'black' && blackCheckPos !== null));
                    const isAlertShaking =
                      piece !== null &&
                      piece.type === 'general' &&
                      illegalCheckCamp === piece.camp;
                    const isRestrictedSetupPiece =
                      workspace === 'setup' &&
                      !piece &&
                      setupTemplate !== null &&
                      (setupTemplate.type === 'general' ||
                        setupTemplate.type === 'advisor' ||
                        setupTemplate.type === 'elephant' ||
                        setupTemplate.type === 'soldier');
                    const setupAllowed = isRestrictedSetupPiece
                      ? isSetupPiecePlacementAllowed(
                          setupTemplate.camp,
                          setupTemplate.type,
                          row,
                          col
                        ).allowed
                      : true;

                    return (
                      <IntersectionCell
                        key={`intersection-${row}-${col}`}
                        row={row}
                        col={col}
                        leftPct={leftPct}
                        topPct={topPct}
                        piece={piece}
                        isSelected={isSelected}
                        isLegalTarget={isLegalTarget}
                        isDragTargetHover={isDragTargetHover}
                        isBeingDragged={isBeingDragged}
                        isDraggablePiece={isDraggablePiece}
                        glideOffset={piece ? glideOffsets[piece.id] : undefined}
                        glideSettling={glideSettling}
                        isLastMoveDest={isLastMoveDest}
                        moveQualityBadge={moveQualityBadge}
                        impactCamp={isImpactHere ? impactEffect.camp : null}
                        impactIsCapture={isImpactHere ? impactEffect.isCapture : false}
                        impactId={isImpactHere ? impactEffect.id : null}
                        shouldPlayLandAnim={
                          isImpactHere && impactEffect.id !== skipLandImpactId
                        }
                        isPieceInCheck={isPieceInCheck}
                        isAlertShaking={isAlertShaking}
                        setupValidEmpty={isRestrictedSetupPiece && setupAllowed}
                        setupInvalidEmpty={isRestrictedSetupPiece && !setupAllowed}
                        boardTheme={boardTheme}
                        fontScheme={fontScheme}
                        useTraditionalChar={useTraditionalChar}
                        onSelectIntersection={handleIntersectionSelectWrapped}
                      />
                    );
                  })
                )}
              </div>

              <OverlayArrowLayer
                flipped={flipped}
                checkAttackLines={checkAttackLines}
                multiPvArrows={multiPvArrows}
                secondaryPvArrow={secondaryPvArrow}
                threatArrow={threatArrow}
                reviewOverlay={reviewOverlay}
                hoveredArrow={hoveredArrow}
                hintArrow={hintArrow}
                userArrows={userArrows}
                previewUserArrow={previewUserArrow}
              />

              {/* 第四层：拖拽中的悬浮实体棋子（跟随指针零延迟，DOM Ref 驱动避免 60Hz 重渲染） */}
              {dragVisual && (
                <div
                  ref={dragOverlayRef}
                  aria-hidden="true"
                  style={{
                    left: `${dragPosRef.current.xPct}%`,
                    top: `${dragPosRef.current.yPct}%`,
                    width: '9.4%',
                    height: '8.46%',
                  }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none z-50 scale-110 drop-shadow-[0_14px_20px_rgba(0,0,0,0.55)]"
                >
                  <XiangqiPiece
                    piece={dragVisual.piece}
                    isSelected
                    themeId={boardTheme}
                    fontScheme={fontScheme}
                    useTraditionalChar={useTraditionalChar}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }
);
