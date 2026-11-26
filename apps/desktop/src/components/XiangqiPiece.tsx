import React from 'react';
import { FontScheme, Piece, XiangqiThemeId } from '../types/xiangqi';
import { DEFAULT_XIANGQI_THEME_ID, getXiangqiTheme } from '../themes/xiangqiThemes';
import { PIECE_LABELS } from '../utils/xiangqiRules';

interface XiangqiPieceProps {
  piece: Piece;
  isSelected?: boolean;
  isLastMove?: boolean;
  isInCheck?: boolean;
  isAlertShaking?: boolean;
  themeId?: XiangqiThemeId;
  fontScheme: FontScheme;
  useTraditionalChar: boolean;
  onClick?: () => void;
  onSelectIntersection?: (row: number, col: number) => void;
  sizeClass?: string;
}

const FONT_CLASS_MAP: Record<FontScheme, string> = {
  'kaiti-serif': 'font-serif-sc font-black',
  'calligraphy-brush': 'font-calligraphy font-normal',
  'seal-script': 'font-cursive font-normal',
};

const BLACK_OCTAGON_POINTS = '50,12 77,23 88,50 77,77 50,88 23,77 12,50 23,23';

export const XiangqiPiece: React.FC<XiangqiPieceProps> = React.memo(({
  piece,
  isSelected = false,
  isLastMove = false,
  isInCheck = false,
  isAlertShaking = false,
  themeId = DEFAULT_XIANGQI_THEME_ID,
  fontScheme,
  useTraditionalChar,
  onClick,
  onSelectIntersection,
  sizeClass = 'w-full h-full',
}) => {
  const theme = getXiangqiTheme(themeId);
  const isRed = piece.camp === 'red';
  const labelObj = PIECE_LABELS[piece.camp][piece.type];
  const char = useTraditionalChar ? labelObj.traditional : labelObj.simplified;

  const surfaceClass = isRed ? theme.piece.redSurfaceClass : theme.piece.blackSurfaceClass;
  const charClass = isRed ? theme.piece.redCharClass : theme.piece.blackCharClass;
  const ringColor = isRed ? theme.piece.redRingColor : theme.piece.blackRingColor;
  const rimHighlight = isRed ? theme.piece.redRimHighlight : theme.piece.blackRimHighlight;
  const isGeneral = piece.type === 'general';

  const handleClick = () => {
    if (onSelectIntersection) {
      onSelectIntersection(piece.row, piece.col);
    } else {
      onClick?.();
    }
  };

  return (
    <div
      className={`relative flex items-center justify-center ${sizeClass} ${
        isSelected ? 'z-30' : 'z-10'
      }`}
    >
      {/* 选中态独立盘面分离投影：停留在原交叉点平面，随棋子悬浮微微呼应 */}
      {isSelected && (
        <span
          aria-hidden="true"
          className="absolute inset-[4%] rounded-full pointer-events-none xq-piece-selected-shadow"
        />
      )}

      {/* 将军状态朱砂警示环（选中时让位于鎏金光晕） */}
      {isInCheck && !isSelected && (
        <span
          className="absolute -inset-1.5 rounded-full border-2 border-[#C8372D] shadow-[0_0_12px_rgba(200,55,45,0.68)] pointer-events-none"
          aria-hidden="true"
        />
      )}

      <button
        type="button"
        onClick={handleClick}
        aria-label={`${isRed ? '红方' : '黑方'}${char}`}
        className={`group relative w-full h-full rounded-full select-none cursor-pointer flex items-center justify-center transition-transform duration-150 ease-out focus-visible:outline-2 focus-visible:outline-[var(--xq-accent-gold)] ${surfaceClass} ${
          isSelected
            ? 'xq-piece-selected-float ring-2 ring-[#E8C55A]'
            : 'hover:-translate-y-0.5 active:translate-y-0'
        } ${isAlertShaking ? 'animate-illegal-shake' : ''}`}
      >
        {/* 选中态外扩鎏金脉冲光晕 */}
        {isSelected && (
          <>
            <span
              className="absolute -inset-1 rounded-full border border-[#F2D272]/85 pointer-events-none xq-piece-selected-halo"
              aria-hidden="true"
            />
            <span
              className="absolute -inset-0.5 rounded-full border border-[#FFF3C4]/45 pointer-events-none"
              aria-hidden="true"
            />
          </>
        )}

        {/* 上一手落点微弱鎏金内衬光（主标识由棋盘四隅折角框承担） */}
        {isLastMove && !isSelected && !isInCheck && (
          <span
            className="absolute -inset-0.5 rounded-full border border-[#D4AF37]/45 pointer-events-none"
            aria-hidden="true"
          />
        )}

        {/* SVG 阴刻纹饰层：红方“双弦重环·四极海棠星”，黑方“外圆内八角·玄甲虎符” */}
        <svg
          viewBox="0 0 100 100"
          className="absolute inset-0 w-full h-full pointer-events-none"
          aria-hidden="true"
        >
          <circle cx="50" cy="50" r="46.5" fill="none" stroke={rimHighlight} strokeWidth="1" />
          <circle
            cx="50"
            cy="50"
            r="42"
            fill="none"
            stroke={ringColor}
            strokeWidth="2.2"
            strokeOpacity="0.88"
          />

          {isRed ? (
            <g>
              <circle
                cx="50"
                cy="50"
                r="37.2"
                fill="none"
                stroke={ringColor}
                strokeWidth={isGeneral ? '1.3' : '0.95'}
                strokeDasharray={isGeneral ? '5 2.5' : undefined}
                strokeOpacity="0.68"
              />
              <polygon points="50,5.5 52,8 50,10.5 48,8" fill={ringColor} fillOpacity="0.85" />
              <polygon points="50,89.5 52,92 50,94.5 48,92" fill={ringColor} fillOpacity="0.85" />
              <polygon points="5.5,50 8,48 10.5,50 8,52" fill={ringColor} fillOpacity="0.85" />
              <polygon points="89.5,50 92,48 94.5,50 92,52" fill={ringColor} fillOpacity="0.85" />
            </g>
          ) : (
            <g>
              <polygon
                points={BLACK_OCTAGON_POINTS}
                fill="none"
                stroke={ringColor}
                strokeWidth={isGeneral ? '1.4' : '1.05'}
                strokeLinejoin="round"
                strokeOpacity="0.72"
              />
              <rect x="48.6" y="6.8" width="2.8" height="2.8" fill={ringColor} fillOpacity="0.8" />
              <rect x="48.6" y="90.4" width="2.8" height="2.8" fill={ringColor} fillOpacity="0.8" />
              <rect x="6.8" y="48.6" width="2.8" height="2.8" fill={ringColor} fillOpacity="0.8" />
              <rect x="90.4" y="48.6" width="2.8" height="2.8" fill={ringColor} fillOpacity="0.8" />
            </g>
          )}

          {isGeneral && (
            <circle
              cx="50"
              cy="50"
              r="31"
              fill="none"
              stroke={ringColor}
              strokeWidth="0.6"
              strokeDasharray="2 3"
              strokeOpacity="0.45"
            />
          )}

          <text
            x="50"
            y="50"
            textAnchor="middle"
            dominantBaseline="central"
            fill="currentColor"
            fontSize={49}
            className={`select-none pointer-events-none ${FONT_CLASS_MAP[fontScheme]} ${charClass}`}
          >
            {char}
          </text>
        </svg>
      </button>
    </div>
  );
});
