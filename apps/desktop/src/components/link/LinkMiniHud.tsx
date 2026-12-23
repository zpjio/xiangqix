import React from 'react';
import {
  AlertTriangle,
  Crosshair,
  ExternalLink,
  Eye,
  Grid3x3,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Unplug,
  Zap,
} from 'lucide-react';
import { formatHotkeyLabel } from '../../linkBridge';
import type { LinkMode, LinkUiState } from '../../types/link';
import type { BoardTheme, Piece, Position } from '../../types/xiangqi';
import { MiniXiangqiBoard } from './MiniXiangqiBoard';
import {
  deriveLinkBannerPresentation,
  derivePauseGuidance,
} from './LinkPanel';

export interface LinkMiniHudProps {
  uiState: LinkUiState;
  emergencyHotkey: string;
  resyncing?: boolean;
  studyAnalysisEnabled?: boolean;
  pieces?: Piece[];
  flipped?: boolean;
  boardTheme?: BoardTheme;
  useTraditionalChar?: boolean;
  showMiniBoard?: boolean;
  onToggleMiniBoard?: () => void;
  lastMove?: { from: Position; to: Position } | null;
  recommendedMove?: { from: Position; to: Position; notation?: string } | null;
  lastMoveNotation?: string | null;
  recommendedMoveNotation?: string | null;
  engineEval?: {
    scoreCp: number | null;
    mateIn?: number;
    hasEngineScore: boolean;
  };
  engineDepth?: number | null;
  canSwitchAutoPlay?: boolean;
  modeSwitching?: boolean;
  onSwitchMode?: (mode: LinkMode) => void;
  onExpand: () => void;
  onPause: () => void;
  onResume: () => void;
  onActivateTargetWindow?: () => void;
  onQuickResync?: () => void;
  onOpenCalibrate: () => void;
  onDisconnect: () => void;
}

function formatEvalText(
  engineEval?: LinkMiniHudProps['engineEval'],
  decisionScoreCp?: number | null,
  studyAnalysisEnabled = false,
): { text: string; tone: 'red' | 'black' | 'even' | 'none' } | null {
  if (engineEval?.hasEngineScore) {
    if (typeof engineEval.mateIn === 'number' && engineEval.mateIn !== 0) {
      const side = engineEval.mateIn > 0 ? '红' : '黑';
      return {
        text: `${side}杀${Math.abs(engineEval.mateIn)}`,
        tone: engineEval.mateIn > 0 ? 'red' : 'black',
      };
    }
    if (typeof engineEval.scoreCp === 'number' && Number.isFinite(engineEval.scoreCp)) {
      const v = engineEval.scoreCp;
      if (Math.abs(v) < 0.2) return { text: '均势', tone: 'even' };
      return v > 0
        ? { text: `红优 +${v.toFixed(1)}`, tone: 'red' }
        : { text: `黑优 +${Math.abs(v).toFixed(1)}`, tone: 'black' };
    }
  }
  if (typeof decisionScoreCp === 'number' && Number.isFinite(decisionScoreCp)) {
    const pawns = decisionScoreCp / 100;
    if (Math.abs(pawns) < 0.2) return { text: '均势', tone: 'even' };
    return pawns > 0
      ? { text: `红优 +${pawns.toFixed(1)}`, tone: 'red' }
      : { text: `黑优 +${Math.abs(pawns).toFixed(1)}`, tone: 'black' };
  }
  if (studyAnalysisEnabled) {
    return { text: '计算中…', tone: 'none' };
  }
  return null;
}

export const LinkMiniHud: React.FC<LinkMiniHudProps> = ({
  uiState,
  emergencyHotkey,
  resyncing = false,
  studyAnalysisEnabled = false,
  pieces = [],
  flipped = false,
  boardTheme = 'xuan-rosewood',
  useTraditionalChar = true,
  showMiniBoard = false,
  onToggleMiniBoard,
  lastMove = null,
  recommendedMove = null,
  lastMoveNotation,
  recommendedMoveNotation,
  engineEval,
  engineDepth: _engineDepth,
  canSwitchAutoPlay = false,
  modeSwitching = false,
  onSwitchMode,
  onExpand,
  onPause,
  onResume,
  onActivateTargetWindow,
  onQuickResync,
  onOpenCalibrate,
  onDisconnect,
}) => {
  const p = deriveLinkBannerPresentation(uiState);
  const pauseGuidance = derivePauseGuidance(p.isPaused, uiState.lastWarning);
  const hotkeyLabel = formatHotkeyLabel(emergencyHotkey);
  const canActivateWindow =
    uiState.sourceKind === 'window' && uiState.targetWindowId != null;

  const evalSummary = formatEvalText(
    engineEval,
    uiState.decisionScoreCp,
    studyAnalysisEnabled,
  );

  const dotCls =
    p.tone === 'autoplay'
      ? 'bg-[var(--xq-accent-crimson)] animate-pulse'
      : p.tone === 'observe'
        ? 'bg-[var(--xq-accent-jade)] animate-pulse'
        : p.tone === 'warning'
          ? 'bg-[var(--xq-accent-gold)] animate-pulse'
          : 'bg-[var(--xq-accent-gold)]';

  const evalBadgeCls =
    evalSummary?.tone === 'red'
      ? 'text-[var(--xq-accent-crimson)] bg-[var(--xq-accent-crimson)]/12 border-[var(--xq-accent-crimson)]/30'
      : evalSummary?.tone === 'black'
        ? 'text-[var(--xq-accent-jade)] bg-[var(--xq-accent-jade)]/12 border-[var(--xq-accent-jade)]/30'
        : 'xq-text-secondary bg-[var(--xq-bg-elevated)] xq-border';

  const alertText = pauseGuidance?.text ?? (p.needsResync ? '画面需校准或重新识别' : null);

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col justify-between xq-canvas select-none p-2.5 gap-2">
      {/* 顶行：状态灯 + 阶段 + 目标名 + 展开按钮（支持拖拽移动浮窗） */}
      <div
        data-tauri-drag-region
        className="flex items-center justify-between gap-2 min-w-0 cursor-move"
      >
        <div
          data-tauri-drag-region
          className="flex items-center gap-1.5 min-w-0 text-xs"
        >
          <span className={`w-2 h-2 rounded-full shrink-0 ${dotCls}`} />
          <span className="font-semibold xq-text-primary shrink-0">
            {p.isAutoPlay ? '自动走棋' : '观棋'}
          </span>
          <span className="xq-text-muted shrink-0">·</span>
          <span className="xq-text-secondary truncate" title={p.stateLabel}>
            {p.stateLabel}
          </span>
          {uiState.targetLabel && (
            <span
              className="text-[0.68rem] xq-text-muted truncate max-w-[96px]"
              title={uiState.targetLabel}
            >
              ({uiState.targetLabel})
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onToggleMiniBoard && (
            <button
              type="button"
              onClick={onToggleMiniBoard}
              aria-pressed={showMiniBoard}
              title={showMiniBoard ? '收起迷你棋盘（切换为极简控制条）' : '展开迷你同步棋盘（含推荐着法箭头）'}
              className={`h-6 px-2 rounded-md text-[0.72rem] flex items-center gap-1 cursor-pointer shrink-0 transition-colors ${
                showMiniBoard
                  ? 'bg-[var(--xq-accent-gold)]/20 text-[var(--xq-accent-gold)] border border-[var(--xq-accent-gold)]/45'
                  : 'xq-btn-secondary'
              }`}
            >
              <Grid3x3 className="w-3 h-3" />
              <span>{showMiniBoard ? '收起盘' : '小棋盘'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onExpand}
            title="展开完整主窗口"
            className="h-6 px-2 rounded-md xq-btn-secondary text-[0.72rem] flex items-center gap-1 cursor-pointer shrink-0"
          >
            <Maximize2 className="w-3 h-3" />
            <span>展开</span>
          </button>
        </div>
      </div>

      {/* 中行：异常告警优先；否则显示紧凑评估（仅开启拆棋分析或已有决策分值时展示） + 最新着法 */}
      {alertText ? (
        <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/12 text-[0.72rem] min-w-0">
          <span className="flex items-center gap-1.5 min-w-0 text-[var(--xq-accent-gold)]">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate" title={alertText}>
              {alertText}
            </span>
          </span>
          {pauseGuidance?.suggestObserve && p.isAutoPlay && onSwitchMode ? (
            <button
              type="button"
              disabled={modeSwitching}
              onClick={() => onSwitchMode('observe')}
              className="h-5 px-2 rounded xq-btn-option-active text-[0.68rem] font-medium flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-60"
            >
              <Eye className="w-2.5 h-2.5" />
              <span>改为观棋</span>
            </button>
          ) : pauseGuidance?.needsWindowWake &&
          canActivateWindow &&
          onActivateTargetWindow ? (
            <button
              type="button"
              disabled={resyncing}
              onClick={onActivateTargetWindow}
              className="h-5 px-2 rounded xq-btn-option-active text-[0.68rem] font-medium flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-60"
            >
              <ExternalLink className="w-2.5 h-2.5" />
              <span>切回继续</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onQuickResync ?? onOpenCalibrate}
              className="h-5 px-2 rounded xq-btn-option-active text-[0.68rem] font-medium flex items-center gap-1 cursor-pointer shrink-0"
            >
              {onQuickResync ? (
                <RefreshCw className={`w-2.5 h-2.5 ${resyncing ? 'animate-spin' : ''}`} />
              ) : (
                <Crosshair className="w-2.5 h-2.5" />
              )}
              <span>{resyncing ? '识别中…' : '重识别'}</span>
            </button>
          )}
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border xq-border bg-[var(--xq-bg-surface)]/75 text-xs min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            {!p.isAutoPlay && recommendedMoveNotation ? (
              <span className="inline-flex items-center gap-1 text-[0.82rem] font-bold text-[var(--xq-accent-jade)] truncate">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">推荐：{recommendedMoveNotation}</span>
              </span>
            ) : uiState.ply === 0 && uiState.sessionState !== 'tracking' ? (
              <span className="truncate xq-text-secondary">
                已连接 · 请在外部窗口进入对局
              </span>
            ) : (
              <span className="truncate xq-text-primary font-medium">
                {lastMoveNotation
                  ? `第 ${uiState.ply} 手 · ${lastMoveNotation}`
                  : uiState.ply > 0
                    ? `第 ${uiState.ply} 手`
                    : '等待开局…'}
              </span>
            )}
          </div>
          {evalSummary && (
            <span
              className={`px-1.5 py-0.5 rounded border text-[0.68rem] font-mono-tabular font-medium shrink-0 ${evalBadgeCls}`}
            >
              {evalSummary.text}
            </span>
          )}
        </div>
      )}

      {showMiniBoard && (
        <MiniXiangqiBoard
          pieces={pieces}
          flipped={flipped}
          boardTheme={boardTheme}
          useTraditionalChar={useTraditionalChar}
          lastMove={lastMove}
          recommendedMove={recommendedMove}
          waitingLabel={
            uiState.ply === 0 && uiState.sessionState !== 'tracking'
              ? '等待外部进入对局…'
              : null
          }
        />
      )}

      {/* 底行：核心高频控制（暂停/继续 + 常驻急停快捷键提示 · 断开） */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {p.isPaused ? (
            <button
              type="button"
              onClick={onResume}
              className="h-7 px-3 rounded-md xq-btn-primary text-xs font-medium flex items-center gap-1 cursor-pointer shrink-0"
            >
              <Play className="w-3 h-3" />
              <span>继续</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onPause}
              title={`按 ${hotkeyLabel} 或将鼠标甩至左上角也可急停`}
              className={`h-7 px-3 rounded-md text-xs font-medium flex items-center gap-1 cursor-pointer shrink-0 ${
                p.tone === 'autoplay' ? 'xq-btn-danger' : 'xq-btn-secondary'
              }`}
            >
              <Pause className="w-3 h-3" />
              <span>暂停</span>
            </button>
          )}

          {canSwitchAutoPlay && onSwitchMode && (
            <button
              type="button"
              disabled={modeSwitching}
              onClick={() => onSwitchMode(p.isAutoPlay ? 'observe' : 'auto_play')}
              title={p.isAutoPlay ? '切换为仅观棋提示（不再操控鼠标）' : '切换为自动走棋'}
              className="h-7 px-2.5 rounded-md xq-btn-secondary text-[0.72rem] flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-50"
            >
              {p.isAutoPlay ? (
                <>
                  <Eye className="w-3 h-3 text-[var(--xq-accent-jade)]" />
                  <span>切观棋</span>
                </>
              ) : (
                <>
                  <Zap className="w-3 h-3 text-[var(--xq-accent-gold)]" />
                  <span>切自动</span>
                </>
              )}
            </button>
          )}

          {p.isAutoPlay && !canSwitchAutoPlay && (
            <span
              className="inline-flex items-center gap-1 text-[0.68rem] xq-text-muted truncate"
              title={`急停热键：${hotkeyLabel}（也可将鼠标快速甩至屏幕左上角暂停）`}
            >
              <span className="shrink-0">急停</span>
              <kbd className="px-1.5 py-0.5 rounded border xq-border bg-[var(--xq-bg-surface)] font-mono-tabular text-[0.66rem] xq-text-secondary shrink-0">
                {hotkeyLabel}
              </kbd>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {onQuickResync && (
            <button
              type="button"
              disabled={resyncing}
              onClick={onQuickResync}
              aria-label="重新识别当前棋盘"
              title="立即重新识别外部棋盘并同步（无需展开校准）"
              className="w-7 h-7 rounded-md xq-btn-secondary flex items-center justify-center cursor-pointer shrink-0 disabled:opacity-55"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${resyncing ? 'animate-spin' : ''}`} />
            </button>
          )}
          <button
            type="button"
            onClick={onDisconnect}
            title="断开连线并还原主窗口"
            className="h-7 px-2.5 rounded-md xq-btn-secondary hover:text-[var(--xq-accent-crimson)] hover:border-[var(--xq-accent-crimson)]/45 text-xs flex items-center gap-1 cursor-pointer shrink-0"
          >
            <Unplug className="w-3 h-3" />
            <span>断开</span>
          </button>
        </div>
      </div>
    </div>
  );
};
