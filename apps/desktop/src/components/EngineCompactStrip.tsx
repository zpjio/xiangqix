import React from 'react';
import { ChevronDown, Play, Square } from 'lucide-react';
import { useEngineTelemetry } from '../state/engineTelemetryStore';
import type { MultiPVLine } from '../types/xiangqi';
import { formatRedEvalLabel } from '../utils/evalFormat';

interface EngineCompactStripProps {
  isAnalyzing: boolean;
  analysisDisabled?: boolean;
  analysisBlockedReason?: string | null;
  masked?: boolean;
  topLine: MultiPVLine | null;
  streamDepth: number;
  onToggleAnalysis: () => void;
  onExpand: () => void;
}

function formatCompactEval(line: MultiPVLine): string {
  return formatRedEvalLabel(line.scoreCp, line.mate, {
    style: 'compact',
    bound: line.bound,
  });
}

export const EngineCompactStrip: React.FC<EngineCompactStripProps> = React.memo(({
  isAnalyzing,
  analysisDisabled = false,
  analysisBlockedReason = null,
  masked = false,
  topLine,
  streamDepth,
  onToggleAnalysis,
  onExpand,
}) => {
  const liveTelemetry = useEngineTelemetry('primary');
  const evalText = masked
    ? '防剧透已遮罩'
    : topLine
      ? formatCompactEval(topLine)
      : analysisBlockedReason
        ? '已暂停'
        : isAnalyzing
          ? '推演中…'
          : '待分析';
  const topMove = !masked && topLine?.pvMoves?.[0] ? topLine.pvMoves[0] : '';
  const depth = Math.max(topLine?.depth ?? 0, liveTelemetry.depth, streamDepth || 0);

  return (
    <section
      aria-label="引擎估值摘要条"
      className="h-8 px-3 border-b xq-border bg-[var(--xq-bg-canvas)]/55 flex items-center justify-between gap-2 text-xs shrink-0 select-none"
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <button
          type="button"
          onClick={onToggleAnalysis}
          disabled={analysisDisabled && !isAnalyzing}
          title={
            analysisBlockedReason
              ? analysisBlockedReason
              : isAnalyzing
                ? '停止实时分析（快捷键 A）'
                : '开始实时分析（快捷键 A）'
          }
          className={`w-5 h-5 rounded flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
            isAnalyzing ? 'xq-btn-engine-on' : 'xq-btn-primary'
          }`}
        >
          {isAnalyzing ? (
            <Square className="w-2.5 h-2.5 fill-current" />
          ) : (
            <Play className="w-2.5 h-2.5 fill-current" />
          )}
        </button>

        <span
          className={`font-mono-tabular font-semibold whitespace-nowrap ${
            masked ? 'text-[var(--xq-accent-gold)]' : 'xq-text-primary'
          }`}
        >
          {evalText}
        </span>

        {topMove && (
          <span className="font-serif-sc font-semibold text-[var(--xq-accent-gold)] truncate">
            {topMove}
          </span>
        )}

        {depth > 0 && !masked && (
          <span className="font-mono-tabular xq-text-muted shrink-0">{depth}层</span>
        )}
      </div>

      <button
        type="button"
        onClick={onExpand}
        title="展开引擎多变例分析舱"
        className="px-1.5 py-0.5 rounded xq-btn-ghost flex items-center gap-1 text-xs shrink-0 cursor-pointer"
      >
        <span>展开引擎</span>
        <ChevronDown className="w-3.5 h-3.5" />
      </button>
    </section>
  );
});
