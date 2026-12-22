import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightCircle,
  ArrowUpDown,
  Check,
  CheckCircle2,
  Copy,
  Eraser,
  FlipHorizontal2,
  Grid,
  RotateCcw,
  Swords,
  Trash2,
  X,
} from 'lucide-react';
import { PIECE_LABELS, PIECE_QUOTA_LIST } from '../constants/xiangqiConstants';
import { Camp, Piece, PieceType, SetupValidationResult } from '../types/xiangqi';
import { piecesToFen } from '../utils/xiangqiRules';

type CopyFeedbackState = 'idle' | 'copied' | 'failed';

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', 'true');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    el.style.pointerEvents = 'none';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

interface SetupWorkbenchProps {
  pieces: Piece[];
  useTraditionalChar: boolean;
  setupSelectedTemplate: { camp: Camp; type: PieceType } | null;
  setupTurn: Camp;
  validation: SetupValidationResult;
  setupPlacementError?: string | null;
  flipped?: boolean;
  hasBoardAnnotations?: boolean;
  onSelectSetupTemplate: (template: { camp: Camp; type: PieceType } | null) => void;
  onChangeSetupTurn: (camp: Camp) => void;
  onClearSetupToKings: () => void;
  onResetSetupInitial: () => void;
  onMirrorSetup: () => void;
  onFlipBoard?: () => void;
  onClearBoardAnnotations?: () => void;
  onApplySetupFen: (fenText: string) => boolean;
  onFinishSetup: () => void;
  onFinishSetupToPlay?: () => void;
}

export const SetupWorkbench: React.FC<SetupWorkbenchProps> = React.memo(({
  pieces,
  useTraditionalChar,
  setupSelectedTemplate,
  setupTurn,
  validation,
  setupPlacementError = null,
  flipped = false,
  hasBoardAnnotations = false,
  onSelectSetupTemplate,
  onChangeSetupTurn,
  onClearSetupToKings,
  onResetSetupInitial,
  onMirrorSetup,
  onFlipBoard,
  onClearBoardAnnotations,
  onApplySetupFen,
  onFinishSetup,
  onFinishSetupToPlay,
}) => {
  const [copiedFen, setCopiedFen] = useState<CopyFeedbackState>('idle');
  const [fenDraft, setFenDraft] = useState('');
  const [showFenInput, setShowFenInput] = useState(false);
  const [fenDraftError, setFenDraftError] = useState<string | null>(null);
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

  const selectedTemplateLabel = setupSelectedTemplate
    ? `${setupSelectedTemplate.camp === 'red' ? '红' : '黑'}${
        useTraditionalChar
          ? PIECE_LABELS[setupSelectedTemplate.camp][setupSelectedTemplate.type].traditional
          : PIECE_LABELS[setupSelectedTemplate.camp][setupSelectedTemplate.type].simplified
      }`
    : null;

  const handleCopyFen = async () => {
    const ok = await copyTextToClipboard(currentFen);
    setCopiedFen(ok ? 'copied' : 'failed');
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      setCopiedFen('idle');
    }, 1500);
  };

  const handleLoadFenSubmit = () => {
    const trimmed = fenDraft.trim();
    if (!trimmed) {
      setFenDraftError('请先粘贴 FEN 局面编码');
      return;
    }
    const ok = onApplySetupFen(trimmed);
    if (!ok) {
      setFenDraftError('FEN 格式不合法：请检查 10 行九路盘面编码');
      return;
    }
    setFenDraftError(null);
    setFenDraft('');
    setShowFenInput(false);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden text-[0.8125rem]">
      {/* 顶栏 */}
      <div className="px-3.5 py-2 border-b xq-border flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2">
          <Grid className="w-4 h-4 text-[var(--xq-accent-gold)]" />
          <span className="font-semibold text-[0.9375rem]">局面编辑</span>
        </div>
        <span className="text-xs xq-text-muted">点选子力落子 · 点盘面子移除</span>
      </div>

      {/* 中间可滚动内容区 */}
      <div className="flex-1 overflow-y-auto xq-scrollbar p-3 space-y-2.5">
        {/* 合法性状态条 */}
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
            <span className="leading-snug text-xs">
              {isPositionValid
                ? `局面合法（共 ${pieces.length} 子）`
                : validation.reason || '当前摆盘不符合象棋规例'}
            </span>
          </div>
          {!isPositionValid && validation.inactiveCampInCheck ? (
            <button
              type="button"
              onClick={() => onChangeSetupTurn(validation.inactiveCampInCheck!)}
              className="px-2 py-0.5 rounded text-xs font-medium bg-[var(--xq-accent-crimson)]/18 hover:bg-[var(--xq-accent-crimson)]/28 cursor-pointer whitespace-nowrap shrink-0"
            >
              切为{validation.inactiveCampInCheck === 'red' ? '红先' : '黑先'}
            </button>
          ) : (
            <span className="font-mono-tabular text-xs opacity-85 shrink-0">
              {setupTurn === 'red' ? '红先' : '黑先'}
            </span>
          )}
        </div>

        {setupPlacementError && (
          <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-amber)]/45 bg-[var(--xq-accent-amber)]/12 text-[var(--xq-accent-amber)] flex items-center gap-1.5 text-xs font-medium">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>{setupPlacementError}</span>
          </div>
        )}

        {selectedTemplateLabel && (
          <div className="px-2.5 py-1 rounded-md border border-[var(--xq-accent-gold)]/40 bg-[var(--xq-accent-gold)]/10 flex items-center justify-between gap-2 text-xs">
            <span className="xq-text-primary">
              当前选子：<strong className="text-[var(--xq-accent-gold)]">{selectedTemplateLabel}</strong>
              <span className="xq-text-muted ml-1.5">点击棋盘空位落子</span>
            </span>
            <button
              type="button"
              onClick={() => onSelectSetupTemplate(null)}
              className="xq-text-muted hover:text-[var(--xq-text-primary)] flex items-center gap-0.5 cursor-pointer shrink-0"
            >
              <X className="w-3 h-3" />
              <span>取消</span>
            </button>
          </div>
        )}

        {/* 双列紧凑棋子库存 */}
        <div className="grid grid-cols-2 gap-2">
          {/* 红方子力列 */}
          <div className="space-y-1">
            <div className="text-xs font-semibold xq-text-secondary text-center pb-0.5 border-b xq-border">
              红方子力库
            </div>
            <div className="space-y-1">
              {PIECE_QUOTA_LIST.map(({ type, max }) => {
                const remain = getRemainingCount('red', type, max);
                const isSelected =
                  setupSelectedTemplate?.camp === 'red' &&
                  setupSelectedTemplate?.type === type;
                const label = useTraditionalChar
                  ? PIECE_LABELS.red[type].traditional
                  : PIECE_LABELS.red[type].simplified;
                const isGeneralReposition = type === 'general' && remain <= 0;
                const disabled = remain <= 0 && type !== 'general';

                return (
                  <button
                    key={`setup-r-${type}`}
                    type="button"
                    disabled={disabled}
                    title={
                      isGeneralReposition
                        ? '点击后点选红方九宫空位可调整红帅站位'
                        : undefined
                    }
                    onClick={() =>
                      onSelectSetupTemplate(
                        isSelected ? null : { camp: 'red', type }
                      )
                    }
                    className={`w-full flex items-center justify-between px-2 py-1 rounded-md border transition-colors ${
                      disabled
                        ? 'opacity-40 cursor-not-allowed xq-border'
                        : isSelected
                        ? 'border-[var(--xq-accent-crimson)] bg-[var(--xq-accent-crimson)]/14 cursor-pointer'
                        : 'xq-border hover:bg-[var(--xq-bg-hover)] cursor-pointer'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="font-serif-sc font-bold text-[var(--xq-engraved-red)] bg-[var(--xq-piece-boxwood-2)] w-5 h-5 rounded-full flex items-center justify-center border border-[var(--xq-engraved-red)]/45 text-[0.7rem]">
                        {label}
                      </span>
                      <span className="font-medium xq-text-primary text-xs">
                        红{label}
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

          {/* 黑方子力列 */}
          <div className="space-y-1">
            <div className="text-xs font-semibold xq-text-secondary text-center pb-0.5 border-b xq-border">
              黑方子力库
            </div>
            <div className="space-y-1">
              {PIECE_QUOTA_LIST.map(({ type, max }) => {
                const remain = getRemainingCount('black', type, max);
                const isSelected =
                  setupSelectedTemplate?.camp === 'black' &&
                  setupSelectedTemplate?.type === type;
                const label = useTraditionalChar
                  ? PIECE_LABELS.black[type].traditional
                  : PIECE_LABELS.black[type].simplified;
                const isGeneralReposition = type === 'general' && remain <= 0;
                const disabled = remain <= 0 && type !== 'general';

                return (
                  <button
                    key={`setup-b-${type}`}
                    type="button"
                    disabled={disabled}
                    title={
                      isGeneralReposition
                        ? '点击后点选黑方九宫空位可调整黑将站位'
                        : undefined
                    }
                    onClick={() =>
                      onSelectSetupTemplate(
                        isSelected ? null : { camp: 'black', type }
                      )
                    }
                    className={`w-full flex items-center justify-between px-2 py-1 rounded-md border transition-colors ${
                      disabled
                        ? 'opacity-40 cursor-not-allowed xq-border'
                        : isSelected
                        ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/15 cursor-pointer'
                        : 'xq-border hover:bg-[var(--xq-bg-hover)] cursor-pointer'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="font-serif-sc font-bold text-[var(--xq-engraved-gold)] bg-[var(--xq-piece-ebony-2)] w-5 h-5 rounded-full flex items-center justify-center border border-[var(--xq-engraved-gold)]/45 text-[0.7rem]">
                        {label}
                      </span>
                      <span className="font-medium xq-text-primary text-xs">
                        黑{label}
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
        </div>

        {/* 先行方与快捷重置/镜像 */}
        <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="xq-text-secondary font-medium text-xs">设定先行方</span>
            <div className="grid grid-cols-2 gap-1.5 w-[11rem]">
              <button
                type="button"
                onClick={() => onChangeSetupTurn('red')}
                className={`py-1 rounded-md text-xs text-center cursor-pointer ${
                  setupTurn === 'red' ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                红方先行
              </button>
              <button
                type="button"
                onClick={() => onChangeSetupTurn('black')}
                className={`py-1 rounded-md text-xs text-center cursor-pointer ${
                  setupTurn === 'black' ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                黑方先行
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={onClearSetupToKings}
              className="px-2 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5 opacity-80 shrink-0" />
              <span>仅留将帅</span>
            </button>
            <button
              type="button"
              onClick={onResetSetupInitial}
              className="px-2 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5 opacity-80 shrink-0" />
              <span>初始棋盘</span>
            </button>
            <button
              type="button"
              onClick={onMirrorSetup}
              title="左右镜像翻转当前棋盘子力分布"
              className="px-2 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <FlipHorizontal2 className="w-3.5 h-3.5 opacity-80 shrink-0" />
              <span>左右镜像</span>
            </button>
            {onFlipBoard && (
              <button
                type="button"
                onClick={onFlipBoard}
                title={
                  flipped
                    ? '当前黑方在下 · 点击切换为红方在下 (F)'
                    : '当前红方在下 · 点击切换为黑方在下 (F)'
                }
                className={`px-2 py-1.5 rounded-md text-xs flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap ${
                  flipped ? 'xq-btn-option-active' : 'xq-btn-secondary'
                }`}
              >
                <ArrowUpDown className="w-3.5 h-3.5 opacity-80 shrink-0" />
                <span>{flipped ? '视角:黑下' : '上下翻转'}</span>
              </button>
            )}
          </div>

          {hasBoardAnnotations && onClearBoardAnnotations && (
            <button
              type="button"
              onClick={onClearBoardAnnotations}
              className="w-full px-2 py-1.5 rounded-md xq-btn-option-active text-xs flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Eraser className="w-3.5 h-3.5 shrink-0" />
              <span>清空盘面手绘标注</span>
            </button>
          )}
        </div>

        {/* 局面码快捷操作（折叠长串编码，按需展开粘贴） */}
        <div className="px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]/70 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs xq-text-muted">局面码（可选）</span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setShowFenInput((prev) => !prev);
                  setFenDraftError(null);
                }}
                aria-expanded={showFenInput}
                className={`px-2 py-1 rounded text-xs cursor-pointer whitespace-nowrap ${
                  showFenInput ? 'xq-btn-option-active' : 'xq-btn-secondary'
                }`}
              >
                粘贴局面码
              </button>
              <button
                type="button"
                onClick={() => void handleCopyFen()}
                title="复制当前摆子局面码（FEN）"
                className="px-2 py-1 rounded text-xs xq-btn-secondary flex items-center gap-1 shrink-0 cursor-pointer whitespace-nowrap"
              >
                {copiedFen === 'copied' ? (
                  <>
                    <Check className="w-3 h-3 text-[var(--xq-accent-jade)]" />
                    <span>已复制</span>
                  </>
                ) : copiedFen === 'failed' ? (
                  <span>复制失败</span>
                ) : (
                  <>
                    <Copy className="w-3 h-3 opacity-80" />
                    <span>复制局面码</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {showFenInput && (
            <div className="space-y-1.5 pt-1.5 border-t xq-border">
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={fenDraft}
                  onChange={(e) => {
                    setFenDraft(e.target.value);
                    if (fenDraftError) setFenDraftError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleLoadFenSubmit();
                    }
                  }}
                  placeholder="粘贴局面码（FEN）并回车上盘编辑…"
                  className="flex-1 min-w-0 px-2.5 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] font-mono-tabular text-xs xq-text-primary focus:outline-none focus:border-[var(--xq-accent-gold)]"
                />
                <button
                  type="button"
                  onClick={handleLoadFenSubmit}
                  className="px-2.5 py-1 rounded xq-btn-primary text-xs shrink-0 cursor-pointer whitespace-nowrap"
                >
                  上盘
                </button>
              </div>
              {fenDraftError && (
                <div className="text-xs text-[var(--xq-accent-crimson)]">{fenDraftError}</div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 底部主行动区：转入拆棋复盘 / 直接以此局实战对弈 */}
      <div className="p-3 border-t xq-border shrink-0 bg-[var(--xq-bg-surface)] space-y-2">
        <button
          type="button"
          disabled={!isPositionValid}
          onClick={onFinishSetup}
          className="w-full py-2 px-4 rounded-lg xq-btn-primary disabled:opacity-45 text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer shadow-sm"
        >
          <ArrowRightCircle className="w-4 h-4" />
          <span>完成编辑 · 转入拆棋复盘</span>
        </button>

        {onFinishSetupToPlay && (
          <button
            type="button"
            disabled={!isPositionValid}
            onClick={onFinishSetupToPlay}
            className="w-full py-1.5 px-4 rounded-lg xq-btn-secondary disabled:opacity-45 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Swords className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
            <span>以此局面开启实战对弈</span>
          </button>
        )}
      </div>
    </div>
  );
});
