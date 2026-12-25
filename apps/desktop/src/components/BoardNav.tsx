import React from 'react';
import {
  ArrowUpDown,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Eraser,
  Lightbulb,
  Pause,
  Play,
  Radar,
  RotateCcw,
  Undo2,
} from 'lucide-react';
import { WorkspaceMode } from '../types/xiangqi';

interface BoardNavProps {
  workspace: WorkspaceMode;
  currentPly: number;
  totalPlies: number;
  isReplaying: boolean;
  isVariationActive?: boolean;
  isSpoilerMasked?: boolean;
  isBotThinking?: boolean;
  isGameTerminal?: boolean;
  flipped?: boolean;
  disabled?: boolean;
  hideReplay?: boolean;
  hasBoardAnnotations?: boolean;
  onClearBoardAnnotations?: () => void;
  canStepNavigate?: boolean;
  stepNavigateDisabledReason?: string;
  canNewGame?: boolean;
  newGameDisabledReason?: string;
  canUndo?: boolean;
  undoDisabledReason?: string;
  undoLabelTitle?: string;
  canHint?: boolean;
  isHintActive?: boolean;
  hintDisabledReason?: string;
  onJumpPly: (ply: number) => void;
  onToggleReplay: () => void;
  onNewGame: () => void;
  onFlipBoard: () => void;
  onUndoMove: () => void;
  threatRadarEnabled?: boolean;
  onToggleThreatRadar?: () => void;
  onTriggerHint: () => void;
}

export const BoardNav: React.FC<BoardNavProps> = React.memo(({
  workspace,
  currentPly,
  totalPlies,
  isReplaying,
  isVariationActive = false,
  isSpoilerMasked = false,
  isBotThinking = false,
  isGameTerminal = false,
  flipped = false,
  disabled = false,
  hideReplay = false,
  hasBoardAnnotations = false,
  onClearBoardAnnotations,
  canStepNavigate = true,
  stepNavigateDisabledReason,
  canNewGame,
  newGameDisabledReason,
  canUndo,
  undoDisabledReason,
  undoLabelTitle,
  canHint,
  isHintActive = false,
  hintDisabledReason,
  onJumpPly,
  onToggleReplay,
  onNewGame,
  onFlipBoard,
  onUndoMove,
  threatRadarEnabled = false,
  onToggleThreatRadar,
  onTriggerHint,
}) => {
  const showReplay =
    !hideReplay && workspace === 'study' && !isSpoilerMasked && totalPlies > 0;
  const newGameLabel = workspace === 'play' ? '重开' : '新局';
  const defaultNewGameTitle =
    workspace === 'play'
      ? '按当前对战与让子设置重新开局'
      : '重置为32子标准开局（清空当前拆棋分支）';

  const stepBlocked = disabled || !canStepNavigate;
  const isPrevDisabled = stepBlocked || currentPly <= 0;
  const isNextDisabled = stepBlocked || currentPly >= totalPlies;
  const isEndDisabled = isNextDisabled || isSpoilerMasked;
  const isNewGameDisabled =
    disabled || (canNewGame !== undefined ? !canNewGame : false);
  const isUndoDisabled =
    disabled || (canUndo !== undefined ? !canUndo : currentPly <= 0);
  const isHintDisabled =
    disabled || (canHint !== undefined ? !canHint : false);

  const prevDisabledTitle = stepBlocked
    ? stepNavigateDisabledReason || '当前模式暂不可前后步进'
    : '已位于开局起点';
  const nextDisabledTitle = stepBlocked
    ? stepNavigateDisabledReason || '当前模式暂不可前后步进'
    : '已位于末步';
  const endDisabledTitle = isSpoilerMasked
    ? '讲棋防剧透已开启 · 已锁定「末步」以防剧透，请用「下一步 (→)」逐手推演'
    : nextDisabledTitle;

  const renderProgressReadout = () => {
    if (workspace === 'play') {
      if (isBotThinking) {
        return (
          <span
            title="电脑正在计算应手"
            className="px-1.5 py-0.5 text-xs font-mono-tabular text-[var(--xq-accent-gold)] whitespace-nowrap"
          >
            思考中…
          </span>
        );
      }
      if (!isGameTerminal) {
        return (
          <span
            title={
              stepNavigateDisabledReason ||
              '实战进行中请使用右侧「悔棋」撤回着法 · 终局后可前后步进回顾'
            }
            className="px-1.5 py-0.5 text-xs font-mono-tabular xq-text-secondary whitespace-nowrap"
          >
            {totalPlies === 0 ? '待落子' : `第 ${totalPlies} 手`}
          </span>
        );
      }
      return (
        <span
          title="对局已结束 · 可使用左右方向键或步进按钮回顾各手"
          className="px-1.5 py-0.5 text-xs font-mono-tabular text-[var(--xq-accent-gold)] whitespace-nowrap"
        >
          {currentPly}/{totalPlies}
        </span>
      );
    }

    if (isSpoilerMasked) {
      return (
        <span
          title="防剧透模式开启中 · 已隐去总手数与后续分支"
          className="px-1.5 py-0.5 text-xs font-mono-tabular text-[var(--xq-accent-gold)] whitespace-nowrap"
        >
          第 {currentPly} 手
        </span>
      );
    }

    if (isVariationActive) {
      return (
        <span
          title={`当前处于分支变着第 ${currentPly} 手（该分支共 ${totalPlies} 手）`}
          className="px-1.5 py-0.5 text-xs font-mono-tabular text-[var(--xq-accent-gold)] whitespace-nowrap"
        >
          支线 {currentPly}/{totalPlies}
        </span>
      );
    }

    return (
      <span
        title={`当前第 ${currentPly} 手 / 共 ${totalPlies} 手`}
        className="px-1.5 py-0.5 text-xs font-mono-tabular xq-text-secondary whitespace-nowrap"
      >
        {currentPly}/{totalPlies}
      </span>
    );
  };

  return (
    <div className="w-full px-2 py-1 rounded-lg border xq-surface flex items-center justify-between flex-wrap gap-1.5 select-none shadow-2xs">
      {/* 左侧步进导航与手数进度 */}
      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          disabled={isPrevDisabled}
          onClick={() => onJumpPly(0)}
          title={isPrevDisabled ? prevDisabledTitle : '回到开局起点 (Home)'}
          className="p-1 rounded flex items-center justify-center hover:bg-[var(--xq-bg-hover)] disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <ChevronFirst className="w-4 h-4" />
        </button>

        <button
          type="button"
          disabled={isPrevDisabled}
          onClick={() => onJumpPly(Math.max(0, currentPly - 1))}
          title={isPrevDisabled ? prevDisabledTitle : '上一步 (←)'}
          className="p-1 rounded flex items-center justify-center hover:bg-[var(--xq-bg-hover)] disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>

        {renderProgressReadout()}

        {showReplay && (
          <button
            type="button"
            disabled={disabled}
            onClick={onToggleReplay}
            title={
              isReplaying
                ? '暂停自动播放'
                : currentPly >= totalPlies
                ? '从头自动回放棋谱'
                : '自动播放后续着法'
            }
            className={`px-1.5 py-1 rounded-md text-[0.8125rem] flex items-center justify-center gap-1 whitespace-nowrap transition-colors ${
              disabled ? 'opacity-35 cursor-not-allowed' : 'cursor-pointer'
            } ${
              isReplaying
                ? 'xq-btn-primary shadow-2xs'
                : 'hover:bg-[var(--xq-bg-hover)] xq-text-secondary'
            }`}
          >
            {isReplaying ? (
              <>
                <Pause className="w-3.5 h-3.5 fill-current" />
                <span>暂停</span>
              </>
            ) : (
              <Play className="w-3.5 h-3.5 fill-current" />
            )}
          </button>
        )}

        <button
          type="button"
          disabled={isNextDisabled}
          onClick={() => onJumpPly(Math.min(totalPlies, currentPly + 1))}
          title={isNextDisabled ? nextDisabledTitle : '下一步 (→)'}
          className="p-1 rounded flex items-center justify-center hover:bg-[var(--xq-bg-hover)] disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <ChevronRight className="w-4 h-4" />
        </button>

        <button
          type="button"
          disabled={isEndDisabled}
          onClick={() => onJumpPly(totalPlies)}
          title={isEndDisabled ? endDisabledTitle : '跳至末步 (End)'}
          className="p-1 rounded flex items-center justify-center hover:bg-[var(--xq-bg-hover)] disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <ChevronLast className="w-4 h-4" />
        </button>
      </div>

      {/* 右侧盘面操作：清标注（按需） · 新局/重开 · 翻转 · 悔棋（仅对弈） · 支招（支持显隐切换） */}
      <div className="flex items-center gap-1 flex-wrap justify-end">
        {hasBoardAnnotations && onClearBoardAnnotations && (
          <button
            type="button"
            onClick={onClearBoardAnnotations}
            title={
              workspace === 'study'
                ? '清空当前步右键手绘箭头与标圈（右键金 · Shift红 · Alt绿 · Alt+Shift蓝）'
                : '清空右键手绘箭头与标圈（或左键点击空位自动清空）'
            }
            className="px-1.5 lg:px-2 py-1 rounded-md xq-btn-option-active text-[0.8125rem] flex items-center gap-1 whitespace-nowrap cursor-pointer"
          >
            <Eraser className="w-3.5 h-3.5" />
            <span>清标注</span>
          </button>
        )}

        <button
          type="button"
          disabled={isNewGameDisabled}
          onClick={onNewGame}
          title={
            isNewGameDisabled
              ? newGameDisabledReason || '当前已是初始局面，无需重置'
              : defaultNewGameTitle
          }
          className={`px-1.5 lg:px-2 py-1 rounded-md xq-btn-ghost text-[0.8125rem] flex items-center gap-1 whitespace-nowrap ${
            isNewGameDisabled ? 'opacity-35 cursor-not-allowed' : 'cursor-pointer'
          }`}
        >
          <RotateCcw className="w-3.5 h-3.5 opacity-80" />
          <span>{newGameLabel}</span>
        </button>

        <button
          type="button"
          onClick={onFlipBoard}
          title={
            flipped
              ? '翻转棋盘：当前黑方在下，点击切换红方在下 (F)'
              : '翻转棋盘：当前红方在下，点击切换黑方在下 (F)'
          }
          className={`px-1.5 lg:px-2 py-1 rounded-md text-[0.8125rem] flex items-center gap-1 whitespace-nowrap cursor-pointer ${
            flipped ? 'xq-btn-option-active' : 'xq-btn-ghost'
          }`}
        >
          <ArrowUpDown className="w-3.5 h-3.5 opacity-80" />
          <span>翻转</span>
        </button>

        {workspace === 'play' && (
          <button
            type="button"
            disabled={isUndoDisabled}
            onClick={onUndoMove}
            title={
              isUndoDisabled
                ? undoDisabledReason || '当前暂无可悔着法'
                : undoLabelTitle || '悔棋'
            }
            className={`px-1.5 lg:px-2 py-1 rounded-md xq-btn-ghost text-[0.8125rem] flex items-center gap-1 whitespace-nowrap ${
              isUndoDisabled ? 'opacity-35 cursor-not-allowed' : 'cursor-pointer'
            }`}
          >
            <Undo2 className="w-3.5 h-3.5 opacity-80" />
            <span>悔棋</span>
          </button>
        )}

        {workspace === 'study' && onToggleThreatRadar && (
          <button
            type="button"
            onClick={onToggleThreatRadar}
            title="在棋盘上用红色虚线标出对方下一手最有威胁的吃子或将军。不占用引擎。"
            className={`px-1.5 lg:px-2 py-1 rounded-md text-[0.8125rem] flex items-center gap-1 whitespace-nowrap cursor-pointer ${
              threatRadarEnabled ? 'xq-btn-danger font-semibold' : 'xq-btn-ghost'
            }`}
          >
            <Radar className="w-3.5 h-3.5 opacity-80" />
            <span>预警</span>
          </button>
        )}

        {workspace !== 'study' && (
          <button
            type="button"
            disabled={isHintDisabled}
            onClick={onTriggerHint}
            title={
              isHintDisabled
                ? hintDisabledReason || '当前局面不可支招'
                : isHintActive
                ? '点击收起棋盘支招箭头'
                : '在棋盘高亮显示当前局面最佳支招'
            }
            className={`px-1.5 lg:px-2 py-1 rounded-md text-[0.8125rem] flex items-center gap-1 whitespace-nowrap ${
              isHintDisabled
                ? 'xq-btn-ghost opacity-35 cursor-not-allowed'
                : isHintActive
                ? 'xq-btn-option-active cursor-pointer'
                : 'xq-btn-ghost cursor-pointer'
            }`}
          >
            <Lightbulb className="w-3.5 h-3.5" />
            <span>{isHintActive ? '收起支招' : '支招'}</span>
          </button>
        )}
      </div>
    </div>
  );
});
