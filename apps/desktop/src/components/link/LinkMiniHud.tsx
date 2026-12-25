import React from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Eye,
  Grid3x3,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Unplug,
  X,
  Zap,
} from 'lucide-react';
import { formatHotkeyLabel } from '../../linkBridge';
import type { LinkMode, LinkUiState, StylePreset } from '../../types/link';
import type { BoardTheme, Piece, Position } from '../../types/xiangqi';
import { MiniXiangqiBoard } from './MiniXiangqiBoard';
import {
  deriveFullPowerUpgradeSuggestion,
  deriveLinkBannerPresentation,
  derivePauseGuidance,
} from './LinkPanel';

export interface LinkMiniHudProps {
  uiState: LinkUiState;
  stylePreset?: StylePreset;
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
  plannedAutoMove?: { from: Position; to: Position; notation?: string } | null;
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
  pendingAutoPlayRiskConfirm?: boolean;
  onConfirmAutoPlayRisk?: () => void;
  onCancelAutoPlayRisk?: () => void;
  onUpgradeToFullPower?: () => void;
  onDismissFullPowerSuggestion?: () => void;
  onSwitchMode?: (mode: LinkMode) => void;
  onToggleSideToMove?: () => void;
  onToggleOurSide?: () => void;
  onExpand: () => void;
  onPause: () => void;
  onResume: () => void;
  onActivateTargetWindow?: () => void;
  onQuickResync?: () => void;
  onOpenCalibrate?: () => void;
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
  stylePreset,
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
  plannedAutoMove = null,
  lastMoveNotation,
  recommendedMoveNotation,
  engineEval,
  engineDepth: _engineDepth,
  canSwitchAutoPlay = false,
  modeSwitching = false,
  pendingAutoPlayRiskConfirm = false,
  onConfirmAutoPlayRisk,
  onCancelAutoPlayRisk,
  onUpgradeToFullPower,
  onDismissFullPowerSuggestion,
  onSwitchMode,
  onToggleSideToMove,
  onToggleOurSide,
  onExpand,
  onPause,
  onResume,
  onActivateTargetWindow,
  onQuickResync,
  onOpenCalibrate: _onOpenCalibrate,
  onDisconnect,
}) => {
  const p = deriveLinkBannerPresentation(uiState);
  const pauseGuidance = derivePauseGuidance(p.isPaused, uiState.lastWarning);
  const fullPowerSuggestion = onUpgradeToFullPower
    ? deriveFullPowerUpgradeSuggestion(uiState, stylePreset)
    : null;
  const hotkeyLabel = formatHotkeyLabel(uiState.registeredHotkey || emergencyHotkey);
  const canActivateWindow =
    uiState.sourceKind === 'window' && uiState.targetWindowId != null;

  const evalSummary = formatEvalText(
    engineEval,
    uiState.decisionScoreCp,
    studyAnalysisEnabled,
  );

  const sideToMoveToken = uiState.lastFen?.trim().split(/\s+/)[1];
  const sideToMove =
    sideToMoveToken === 'w' ? 'red' : sideToMoveToken === 'b' ? 'black' : null;
  const effectiveOurSide: 'red' | 'black' | null = p.isAutoPlay
    ? (uiState.ourSide ?? (uiState.lastOrientation === 'black_bottom' ? 'black' : uiState.lastOrientation === 'red_bottom' ? 'red' : null))
    : null;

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

  const showAlertStrip =
    Boolean(pauseGuidance && !pauseGuidance.isRoutineManual) || p.needsResync;
  const alertText = pauseGuidance && !pauseGuidance.isRoutineManual
    ? pauseGuidance.text
    : p.needsResync
      ? '暂时无法识别外部棋盘，请确认无遮挡'
      : null;

  const boardArrow = p.isAutoPlay ? plannedAutoMove : recommendedMove;
  const plannedNotation = plannedAutoMove?.notation ?? null;

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col justify-between xq-canvas select-none p-2.5 gap-2">
      {/* 顶行：状态灯 + 模式与阶段 + 目标名 | 小棋盘 / 展开（支持拖拽移动浮窗） */}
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
              className="text-[0.68rem] xq-text-muted truncate max-w-[92px]"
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
              title={
                showMiniBoard
                  ? '收起小棋盘（切换为极简控制条）'
                  : p.isAutoPlay
                    ? '展开小棋盘（可查看同步局面与预落子箭头）'
                    : '展开小棋盘（含推荐着法箭头）'
              }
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

      {/* 中行：首次切自动确认 / 明确异常告警 / 棋手信息条 */}
      {pendingAutoPlayRiskConfirm ? (
        <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border border-[var(--xq-accent-crimson)]/45 bg-[var(--xq-accent-crimson)]/10 text-[0.7rem] min-w-0">
          <span className="flex items-center gap-1.5 min-w-0 xq-text-primary">
            <ShieldAlert className="w-3.5 h-3.5 text-[var(--xq-accent-crimson)] shrink-0" />
            <span className="truncate" title={`将自动操控鼠标落子，随时按 ${hotkeyLabel} 或甩至左上角急停`}>
              自动操控鼠标落子 · 按 {hotkeyLabel} 急停
            </span>
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onCancelAutoPlayRisk}
              className="h-5 px-1.5 rounded xq-btn-secondary text-[0.68rem] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={modeSwitching}
              onClick={onConfirmAutoPlayRisk}
              className="h-5 px-2 rounded xq-btn-primary text-[0.68rem] font-medium cursor-pointer disabled:opacity-60"
            >
              开启
            </button>
          </div>
        </div>
      ) : showAlertStrip && alertText ? (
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
          ) : p.needsResync && onQuickResync ? (
            <button
              type="button"
              disabled={resyncing}
              onClick={onQuickResync}
              className="h-5 px-2 rounded xq-btn-option-active text-[0.68rem] font-medium flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-60"
            >
              <RefreshCw className={`w-2.5 h-2.5 ${resyncing ? 'animate-spin' : ''}`} />
              <span>{resyncing ? '重试中…' : '重试'}</span>
            </button>
          ) : null}
        </div>
      ) : fullPowerSuggestion && onUpgradeToFullPower ? (
        <div className="flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/12 text-[0.72rem] min-w-0">
          <span
            className="flex items-center gap-1.5 min-w-0 text-[var(--xq-accent-gold)]"
            title={fullPowerSuggestion.text}
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate font-medium">{fullPowerSuggestion.miniText}</span>
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onUpgradeToFullPower}
              className="h-5 px-2 rounded xq-btn-option-active text-[0.68rem] font-medium cursor-pointer shrink-0"
            >
              切全力
            </button>
            {onDismissFullPowerSuggestion && (
              <button
                type="button"
                onClick={onDismissFullPowerSuggestion}
                aria-label="关闭全力模式建议"
                className="p-0.5 rounded xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg border xq-border bg-[var(--xq-bg-surface)]/75 text-xs min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            {!p.isAutoPlay && recommendedMoveNotation ? (
              <>
                <span className="inline-flex items-center gap-1 text-[0.8rem] font-bold text-[var(--xq-accent-jade)] truncate">
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">推荐 {recommendedMoveNotation}</span>
                </span>
                {uiState.ply > 0 && (
                  <span
                    className="text-[0.66rem] xq-text-muted shrink-0"
                    title={lastMoveNotation ? `上一手：${lastMoveNotation}` : undefined}
                  >
                    第{uiState.ply}手
                  </span>
                )}
              </>
            ) : p.isAutoPlay && plannedNotation ? (
              <span className="inline-flex items-center gap-1 text-[0.78rem] font-semibold text-[var(--xq-accent-gold)] truncate">
                <Zap className="w-3 h-3 shrink-0" />
                <span className="truncate">准备走 {plannedNotation}</span>
              </span>
            ) : uiState.ply === 0 && uiState.sessionState !== 'tracking' ? (
              <span className="truncate xq-text-secondary text-[0.74rem]">
                已连接 · 请在外部窗口进入对局
              </span>
            ) : (
              <span className="truncate xq-text-primary font-medium text-[0.76rem]">
                {lastMoveNotation
                  ? `第 ${uiState.ply} 手 · ${lastMoveNotation}`
                  : uiState.ply > 0
                    ? `第 ${uiState.ply} 手`
                    : '等待开局…'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {p.isAutoPlay && effectiveOurSide && onToggleOurSide && (
              <button
                type="button"
                disabled={resyncing}
                onClick={onToggleOurSide}
                title={`当前我方执${effectiveOurSide === 'red' ? '红' : '黑'}，点击一键切换`}
                className={`px-1.5 py-0.5 rounded border text-[0.65rem] font-medium cursor-pointer disabled:opacity-60 ${
                  effectiveOurSide === 'red'
                    ? 'border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/12 text-[var(--xq-accent-crimson)]'
                    : 'xq-border bg-[var(--xq-bg-canvas)] xq-text-primary'
                }`}
              >
                {effectiveOurSide === 'red' ? '执红' : '执黑'}
              </button>
            )}
            {sideToMove && onToggleSideToMove && (
              <button
                type="button"
                disabled={resyncing}
                onClick={onToggleSideToMove}
                title={`当前轮到${sideToMove === 'red' ? '红方' : '黑方'}走棋，点击一键切换`}
                className={`px-1.5 py-0.5 rounded border text-[0.65rem] font-medium cursor-pointer disabled:opacity-60 ${
                  sideToMove === 'red'
                    ? 'border-[var(--xq-accent-crimson)]/35 bg-[var(--xq-accent-crimson)]/10 text-[var(--xq-accent-crimson)]'
                    : 'xq-border bg-[var(--xq-bg-elevated)] xq-text-primary'
                }`}
              >
                {sideToMove === 'red' ? '红走' : '黑走'}
              </button>
            )}
            {evalSummary && (
              <span
                className={`px-1.5 py-0.5 rounded border text-[0.66rem] font-mono-tabular font-medium shrink-0 ${evalBadgeCls}`}
              >
                {evalSummary.text}
              </span>
            )}
          </div>
        </div>
      )}

      {showMiniBoard && (
        <MiniXiangqiBoard
          pieces={pieces}
          flipped={flipped}
          boardTheme={boardTheme}
          useTraditionalChar={useTraditionalChar}
          lastMove={lastMove}
          recommendedMove={boardArrow}
          arrowVariant={p.isAutoPlay ? 'autoplay' : 'observe'}
          ourSide={effectiveOurSide}
          paused={p.isPaused}
          waitingLabel={
            uiState.ply === 0 && uiState.sessionState !== 'tracking'
              ? '等待外部进入对局…'
              : null
          }
        />
      )}

      {/* 底行：极简核心控制（暂停/继续 · 切模式 · 常驻急停提示 | 断开） */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {p.isPaused ? (
            <button
              type="button"
              disabled={resyncing}
              onClick={onResume}
              className="h-7 px-3 rounded-md xq-btn-primary text-xs font-medium flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-60 disabled:cursor-wait"
            >
              {resyncing ? (
                <RefreshCw className="w-3 h-3 animate-spin" />
              ) : (
                <Play className="w-3 h-3 fill-current" />
              )}
              <span>{resyncing ? '恢复中…' : p.isAutoPlay ? '继续走棋' : '继续观棋'}</span>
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
              className="h-7 px-2 rounded-md xq-btn-secondary text-[0.72rem] flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-50"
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

          {p.isAutoPlay && (
            <span
              className="inline-flex items-center gap-1 text-[0.66rem] xq-text-muted truncate"
              title={`急停热键：${hotkeyLabel}（也可将鼠标快速甩至屏幕左上角暂停）`}
            >
              <span className="shrink-0">急停</span>
              <kbd className="px-1 py-0.5 rounded border xq-border bg-[var(--xq-bg-surface)] font-mono-tabular text-[0.64rem] xq-text-secondary shrink-0">
                {hotkeyLabel}
              </kbd>
            </span>
          )}
        </div>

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
  );
};
