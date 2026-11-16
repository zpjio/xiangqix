import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightCircle,
  Check,
  CheckCircle2,
  Copy,
  Grid,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { PIECE_LABELS, PIECE_QUOTA_LIST } from '../constants/xiangqiConstants';
import { Camp, Piece, PieceType, SetupValidationResult } from '../types/xiangqi';
import { piecesToFen } from '../utils/xiangqiRules';

interface SetupWorkbenchProps {
  pieces: Piece[];
  useTraditionalChar: boolean;
  setupSelectedTemplate: { camp: Camp; type: PieceType } | null;
  setupTurn: Camp;
  validation: SetupValidationResult;
  setupPlacementError?: string | null;
  onSelectSetupTemplate: (template: { camp: Camp; type: PieceType } | null) => void;
  onChangeSetupTurn: (camp: Camp) => void;
  onClearSetupToKings: () => void;
  onResetSetupInitial: () => void;
  onFinishSetup: () => void;
}

export const SetupWorkbench: React.FC<SetupWorkbenchProps> = React.memo(({
  pieces,
  useTraditionalChar,
  setupSelectedTemplate,
  setupTurn,
  validation,
  setupPlacementError = null,
  onSelectSetupTemplate,
  onChangeSetupTurn,
  onClearSetupToKings,
  onResetSetupInitial,
  onFinishSetup,
}) => {
  const [copiedFen, setCopiedFen] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const getRemainingCount = (camp: Camp, type: PieceType, max: number) => {
    const onBoard = pieces.filter((p) => p.camp === camp && p.type === type).length;
    return Math.max(0, max - onBoard);
  };

  const isPositionValid = validation.isValid;
  const currentFen = piecesToFen(pieces, setupTurn);

  const handleCopyFen = () => {
    navigator.clipboard?.writeText(currentFen).catch(() => {});
    setCopiedFen(true);
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      setCopiedFen(false);
    }, 1500);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden text-[0.8125rem]">
      <div className="px-3.5 py-2.5 border-b xq-border flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2">
          <Grid className="w-4 h-4 text-[var(--xq-accent-gold)]" />
          <span className="font-semibold text-[0.9375rem]">摆子编辑工坊</span>
        </div>
        <span className="text-xs xq-text-muted">点选子力落子 · 点盘面子移除（将帅除外）</span>
      </div>

      <div className="flex-1 overflow-y-auto no-scrollbar p-3.5 space-y-3">
        <div
          className={`px-2.5 py-1.5 rounded-md border flex items-center justify-between gap-2 ${
            isPositionValid
              ? 'border-[var(--xq-accent-jade)]/35 bg-[var(--xq-accent-jade)]/10 text-[var(--xq-accent-jade)]'
              : 'border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/10 text-[var(--xq-accent-crimson)]'
          }`}
        >
          <div className="flex items-center gap-1.5 font-medium min-w-0">
            {isPositionValid ? (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="leading-snug">
              {isPositionValid
                ? `局面可转入复盘（盘面共 ${pieces.length} 枚棋子）`
                : validation.reason || '当前摆盘不符合象棋规例'}
            </span>
          </div>
          <span className="font-mono-tabular text-xs opacity-85 shrink-0">
            {setupTurn === 'red' ? '红先' : '黑先'}
          </span>
        </div>

        {setupPlacementError && (
          <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-amber)]/45 bg-[var(--xq-accent-amber)]/12 text-[var(--xq-accent-amber)] flex items-center gap-1.5 text-xs font-medium">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>{setupPlacementError}</span>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5">
          {(['red', 'black'] as const).map((camp) => (
            <div key={camp} className="space-y-1.5">
              <div className="text-xs font-semibold xq-text-secondary text-center pb-1 border-b xq-border">
                {camp === 'red' ? '红方子力库' : '黑方子力库'}
              </div>
              <div className="space-y-1">
                {PIECE_QUOTA_LIST.map(({ type, max }) => {
                  const remain = getRemainingCount(camp, type, max);
                  const isSelected =
                    setupSelectedTemplate?.camp === camp &&
                    setupSelectedTemplate?.type === type;
                  const label = useTraditionalChar
                    ? PIECE_LABELS[camp][type].traditional
                    : PIECE_LABELS[camp][type].simplified;
                  const isGeneralReposition = type === 'general' && remain <= 0;
                  const disabled = remain <= 0 && type !== 'general';
                  const selectedClass =
                    camp === 'red'
                      ? 'border-[var(--xq-accent-crimson)] bg-[var(--xq-accent-crimson)]/14'
                      : 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/15';
                  return (
                    <button
                      key={`setup-${camp}-${type}`}
                      type="button"
                      disabled={disabled}
                      title={
                        isGeneralReposition
                          ? camp === 'red'
                            ? '点击后点选红方九宫空位可调整红帅站位'
                            : '点击后点选黑方九宫空位可调整黑将站位'
                          : undefined
                      }
                      onClick={() =>
                        onSelectSetupTemplate(isSelected ? null : { camp, type })
                      }
                      className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md border transition-colors ${
                        disabled
                          ? 'opacity-40 cursor-not-allowed xq-border'
                          : isSelected
                          ? `${selectedClass} cursor-pointer`
                          : 'xq-border hover:bg-[var(--xq-bg-hover)] cursor-pointer'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className={`font-serif-sc font-bold w-6 h-6 rounded-full flex items-center justify-center border text-xs ${
                            camp === 'red'
                              ? 'text-[var(--xq-engraved-red)] bg-[var(--xq-piece-boxwood-2)] border-[var(--xq-engraved-red)]/45'
                              : 'text-[var(--xq-engraved-gold)] bg-[var(--xq-piece-ebony-2)] border-[var(--xq-engraved-gold)]/45'
                          }`}
                        >
                          {label}
                        </span>
                        <span className="font-medium xq-text-primary">
                          {camp === 'red' ? '红' : '黑'}
                          {label}
                        </span>
                      </div>
                      <span className="font-mono-tabular text-xs xq-text-secondary">
                        {isGeneralReposition ? '可调位' : `余 ${remain}`}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="xq-text-secondary font-medium">设定先行方</span>
            <div className="grid grid-cols-2 gap-1.5 w-[11.5rem]">
              <button
                type="button"
                onClick={() => onChangeSetupTurn('red')}
                className={`py-1 rounded-md text-center cursor-pointer ${
                  setupTurn === 'red' ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                红方先行
              </button>
              <button
                type="button"
                onClick={() => onChangeSetupTurn('black')}
                className={`py-1 rounded-md text-center cursor-pointer ${
                  setupTurn === 'black' ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                黑方先行
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onClearSetupToKings}
              className="px-2.5 py-1.5 rounded-md xq-btn-secondary flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5 opacity-80" />
              <span>仅留将帅</span>
            </button>
            <button
              type="button"
              onClick={onResetSetupInitial}
              className="px-2.5 py-1.5 rounded-md xq-btn-secondary flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 opacity-80" />
              <span>恢复初始棋盘</span>
            </button>
          </div>
        </div>

        <div className="p-2 rounded-md border xq-border bg-[var(--xq-bg-canvas)]/70 flex items-center justify-between gap-2">
          <code className="font-mono-tabular text-xs xq-text-secondary truncate">
            {currentFen}
          </code>
          <button
            type="button"
            onClick={handleCopyFen}
            title="复制当前摆子 FEN"
            className="px-2 py-1 rounded text-xs xq-btn-secondary flex items-center gap-1 shrink-0 cursor-pointer"
          >
            {copiedFen ? (
              <>
                <Check className="w-3 h-3 text-[var(--xq-accent-jade)]" />
                <span>已复制</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3 opacity-80" />
                <span>复制 FEN</span>
              </>
            )}
          </button>
        </div>
      </div>

      <div className="p-3.5 border-t xq-border shrink-0 bg-[var(--xq-bg-surface)]">
        <button
          type="button"
          disabled={!isPositionValid}
          onClick={onFinishSetup}
          title={isPositionValid ? '转入复盘分析，不会自动开始引擎分析' : '红帅与黑将都在盘上后才能完成'}
          className="w-full py-2.5 px-4 rounded-lg xq-btn-primary disabled:opacity-45 text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer shadow-sm disabled:cursor-not-allowed"
        >
          <ArrowRightCircle className="w-4 h-4" />
          <span>完成摆子 · 转入复盘分析</span>
        </button>
      </div>
    </div>
  );
});
