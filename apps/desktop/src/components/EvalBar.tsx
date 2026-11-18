import React from 'react';

interface EvalBarProps {
  /** Red-advantage score in pawns when known; omit for empty/neutral state. */
  scoreCp?: number | null;
  secondaryScoreCp?: number | null;
  compareMode?: boolean;
  mateIn?: number; // 正数为红杀N，负数为黑杀N
  flipped?: boolean;
  heightClass?: string;
  labelOverride?: string;
  /** Whether the score is from the engine (live or review). */
  hasEngineScore?: boolean;
  masked?: boolean;
}

export const EvalBar: React.FC<EvalBarProps> = React.memo(({
  scoreCp,
  secondaryScoreCp = null,
  compareMode = false,
  mateIn,
  flipped = false,
  heightClass = 'h-full',
  labelOverride,
  hasEngineScore,
  masked = false,
}) => {
  const hasScore =
    !masked &&
    (hasEngineScore === true ||
      mateIn !== undefined ||
      (typeof scoreCp === 'number' && Number.isFinite(scoreCp)));

  const toRedPercent = (cp: number) => {
    const clamped = Math.max(-8, Math.min(8, cp));
    return Math.round(50 + (clamped / 8) * 45);
  };

  let redPercent = 50;
  if (masked) {
    redPercent = 50;
  } else if (hasScore) {
    if (mateIn !== undefined) {
      redPercent = mateIn > 0 ? 96 : 4;
    } else if (typeof scoreCp === 'number') {
      redPercent = toRedPercent(scoreCp);
    }
  }

  const secondaryRedPercent =
    !masked && compareMode && secondaryScoreCp !== null && Number.isFinite(secondaryScoreCp)
      ? toRedPercent(secondaryScoreCp)
      : null;

  const formatCompactScore = (val: number) => {
    const abs = Math.abs(val);
    const sign = val > 0 ? '+' : val < 0 ? '-' : '';
    if (abs >= 10) {
      return `${sign}${Math.round(abs)}`;
    }
    return `${sign}${abs.toFixed(1)}`;
  };

  const compactText = masked
    ? '?'
    : labelOverride ??
      (!hasScore
        ? '—'
        : mateIn !== undefined
        ? `杀${Math.abs(mateIn)}`
        : formatCompactScore(scoreCp ?? 0));

  const fullTooltipText = masked
    ? '防剧透遮罩中（已隐藏局势分值）'
    : labelOverride ??
      (!hasScore
        ? '暂无引擎评估（开始分析或完成棋谱分析后显示）'
        : mateIn !== undefined
        ? mateIn > 0
          ? `红方杀 (${mateIn}步)`
          : `黑方杀 (${Math.abs(mateIn)}步)`
        : compareMode && secondaryScoreCp !== null
        ? `主引擎评估：${(scoreCp ?? 0) >= 0 ? '+' : ''}${(scoreCp ?? 0).toFixed(2)} · 副引擎评估：${
            secondaryScoreCp >= 0 ? '+' : ''
          }${secondaryScoreCp.toFixed(2)}`
        : `${(scoreCp ?? 0) >= 0 ? '+' : ''}${(scoreCp ?? 0).toFixed(2)}`);

  const isRedAdv = masked
    ? true
    : !hasScore
    ? true
    : mateIn !== undefined
    ? mateIn > 0
    : (scoreCp ?? 0) >= 0;
  const placeAtBottom = isRedAdv !== flipped;

  return (
    <div
      data-component="EvalBar.tsx"
      className={`relative w-[2.75rem] shrink-0 rounded-lg overflow-hidden border xq-border flex flex-col select-none shadow-inner ${heightClass}`}
      title={hasScore && !masked ? `当前局面评估：${fullTooltipText}` : fullTooltipText}
    >
      {/* 顶部区域（默认黑方在顶，翻转后红方在顶） */}
      <div
        style={{
          height: flipped ? `${redPercent}%` : `${100 - redPercent}%`,
        }}
        className={`w-full transition-[height] duration-200 ${
          flipped ? 'bg-[var(--xq-eval-red)]' : 'bg-[var(--xq-eval-black)]'
        }`}
      />
      {/* 底部区域 */}
      <div
        style={{
          height: flipped ? `${100 - redPercent}%` : `${redPercent}%`,
        }}
        className={`w-full transition-[height] duration-200 ${
          flipped ? 'bg-[var(--xq-eval-black)]' : 'bg-[var(--xq-eval-red)]'
        }`}
      />

      {/* 均势中线刻度 */}
      <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-[1px] bg-[#CFA952]/60 pointer-events-none" />

      {/* 双擎对比模式：副引擎评估水位天青蓝参考刻度线 */}
      {secondaryRedPercent !== null && (
        <div
          style={{
            top: flipped
              ? `${secondaryRedPercent}%`
              : `${100 - secondaryRedPercent}%`,
          }}
          className="absolute inset-x-0 -translate-y-1/2 h-[2.5px] bg-[var(--xq-accent-azure)] shadow-[0_0_5px_rgba(91,143,217,0.75)] pointer-events-none transition-[top] duration-200"
        />
      )}

      {/* 阵营微标（固定在与分值相对的另一端，互不挤压） */}
      <span
        className={`absolute inset-x-0 text-center text-xs font-medium text-[#EFE6D8]/75 pointer-events-none ${
          placeAtBottom ? 'top-1.5' : 'bottom-1.5'
        }`}
      >
        {placeAtBottom ? (flipped ? '红' : '黑') : flipped ? '黑' : '红'}
      </span>

      {/* 评估分值（置于优势方一端，带半透明衬底确保跨分界线时依然清晰完整） */}
      <div
        className={`absolute inset-x-0.5 flex flex-col items-center gap-0.5 pointer-events-none ${
          placeAtBottom ? 'bottom-1.5' : 'top-1.5'
        }`}
      >
        <span className="px-1 py-0.5 rounded bg-[#181512]/78 text-xs font-mono-tabular font-bold tracking-tight leading-none text-[#F4EFE2] whitespace-nowrap">
          {compactText}
        </span>
        {!masked && compareMode && secondaryScoreCp !== null && (
          <span className="px-1 py-0.5 rounded bg-[#1F3559]/90 border border-[var(--xq-accent-azure)]/60 text-[0.6875rem] font-mono-tabular font-semibold leading-none text-[#CBDFF8] whitespace-nowrap">
            {formatCompactScore(secondaryScoreCp)}
          </span>
        )}
      </div>
    </div>
  );
});
