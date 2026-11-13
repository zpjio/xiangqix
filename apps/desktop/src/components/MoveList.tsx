import React from 'react';
import { Check, GitBranch, RefreshCw, Star, Unplug, X } from 'lucide-react';
import { ExternalConnectState, GameMetadata, MoveQuality, MoveRecord } from '../types/xiangqi';

interface MoveListProps {
  mainMoves: MoveRecord[];
  variationMoves: MoveRecord[] | null;
  branchOriginPly: number | null;
  currentPly: number;
  metadata: GameMetadata;
  connectState?: ExternalConnectState;
  onSelectPly: (ply: number, useVariation?: boolean) => void;
  onPromoteVariationToMain: () => void;
  onDiscardVariation: () => void;
  onOpenGameInfo: () => void;
  onToggleFavorite: () => void;
  onSaveGame?: () => void;
  onSyncNextExternalMove?: () => void;
  onDisconnectExternal?: () => void;
}

export const MoveList: React.FC<MoveListProps> = React.memo(({
  mainMoves,
  variationMoves,
  branchOriginPly,
  currentPly,
  metadata,
  connectState,
  onSelectPly,
  onPromoteVariationToMain,
  onDiscardVariation,
  onOpenGameInfo,
  onToggleFavorite,
  onSaveGame,
  onSyncNextExternalMove,
  onDisconnectExternal,
}) => {
  const getQualityBadgeStyle = (q?: MoveQuality) => {
    switch (q) {
      case '妙':
        return 'text-[var(--xq-badge-best)] border-[var(--xq-badge-best)]/40 bg-[var(--xq-badge-best)]/12 font-semibold';
      case '优':
        return 'text-[var(--xq-badge-good)] border-[var(--xq-badge-good)]/35 bg-[var(--xq-badge-good)]/10';
      case '良':
        return 'xq-text-secondary border-[var(--xq-border-subtle)] bg-[var(--xq-bg-elevated)]';
      case '缓':
        return 'text-[var(--xq-badge-mistake)] border-[var(--xq-badge-mistake)]/40 bg-[var(--xq-badge-mistake)]/12 font-medium';
      case '败':
        return 'text-[var(--xq-badge-blunder)] border-[var(--xq-badge-blunder)]/50 bg-[var(--xq-badge-blunder)]/15 font-semibold';
      default:
        return '';
    }
  };

  // 将单列手数配对为「红黑双栏回合行」(Round 1: ply 1 Red + ply 2 Black)
  const rounds: {
    roundNumber: number;
    redMove?: MoveRecord;
    blackMove?: MoveRecord;
  }[] = [];

  for (let i = 0; i < mainMoves.length; i += 2) {
    rounds.push({
      roundNumber: Math.floor(i / 2) + 1,
      redMove: mainMoves[i],
      blackMove: mainMoves[i + 1],
    });
  }

  const activeMoveList = variationMoves || mainMoves;
  const activeMoveRecord = currentPly > 0 ? activeMoveList[currentPly - 1] : null;

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      {/* 对局信息条：红方 vs 黑方 · 开局 · 收藏 */}
      <div className="px-4 py-2.5 border-b xq-border flex items-center justify-between gap-2 text-[13px] shrink-0">
        <button
          type="button"
          onClick={onOpenGameInfo}
          className="text-left min-w-0 hover:underline cursor-pointer truncate"
        >
          <span className="font-semibold text-[#EF4444]">{metadata.redPlayer}</span>
          <span className="xq-text-muted mx-1.5">vs</span>
          <span className="font-semibold">{metadata.blackPlayer}</span>
          <span className="xq-text-muted mx-1.5">·</span>
          <span className="text-xs xq-text-secondary">{metadata.opening}</span>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onSaveGame}
          title="保存或更新棋谱库中的本局"
          className="px-2.5 py-1 rounded-md cursor-pointer flex items-center gap-1.5 text-xs xq-btn-secondary"
        >
          <span>保存</span>
        </button>
        <button
          type="button"
          onClick={onToggleFavorite}
          title={metadata.isFavorite ? '已收藏' : '仅对已保存的棋谱收藏'}
          className={`px-2.5 py-1 rounded-md cursor-pointer flex items-center gap-1.5 text-xs shrink-0 ${
            metadata.isFavorite ? 'xq-btn-option-active' : 'xq-btn-secondary'
          }`}
        >
          <Star
            className={`w-3.5 h-3.5 ${
              metadata.isFavorite ? 'fill-current' : 'xq-text-muted'
            }`}
          />
          <span>{metadata.isFavorite ? '已收藏' : '收藏'}</span>
        </button>
        </div>
      </div>

      {/* 若处于外部平台连线观棋中，在棋谱顶部显示轻量连线同步条 */}
      {connectState?.connected && (
        <div className="px-4 py-2 border-b border-[#10B981]/40 bg-[#10B981]/10 flex items-center justify-between gap-2 text-xs shrink-0">
          <div className="flex items-center gap-1.5 text-[#10B981] font-medium min-w-0">
            <span className="w-2 h-2 rounded-full bg-[#10B981] animate-pulse shrink-0" />
            <span className="truncate">
              正在同步：{connectState.platformLabel}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onSyncNextExternalMove?.()}
              className="px-2.5 py-1 rounded-md xq-btn-engine-on text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className="w-3 h-3" />
              <span>同步下一手</span>
            </button>
            <button
              type="button"
              onClick={() => onDisconnectExternal?.()}
              className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <Unplug className="w-3 h-3" />
              <span>断开</span>
            </button>
          </div>
        </div>
      )}

      {/* 若存在无感内联推演支线，在顶部显示推演支线控制台 */}
      {variationMoves && branchOriginPly !== null && (
        <div className="px-4 py-2 border-b border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/12 flex items-center justify-between gap-2 text-xs shrink-0">
          <div className="flex items-center gap-1.5 text-[var(--xq-accent-gold)] font-medium min-w-0">
            <GitBranch className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              自第 {branchOriginPly} 手分叉推演中（共 {variationMoves.length} 手）
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onPromoteVariationToMain}
              className="px-2.5 py-1 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <Check className="w-3 h-3" />
              <span>升为主线</span>
            </button>
            <button
              type="button"
              onClick={onDiscardVariation}
              className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <X className="w-3 h-3" />
              <span>回主谱</span>
            </button>
          </div>
        </div>
      )}

      {/* 棋谱表头（连续平整数据表格，对齐回合、红方着法/评估、黑方着法/评估） */}
      <div className="grid grid-cols-12 items-center px-3 py-1.5 border-b xq-border bg-[var(--xq-bg-canvas)] text-xs font-medium xq-text-muted shrink-0">
        <div className="col-span-2 text-center">回合</div>
        <div className="col-span-5 px-2 flex items-center justify-between">
          <span>红方着法</span>
          <span>评估</span>
        </div>
        <div className="col-span-5 px-2 flex items-center justify-between">
          <span>黑方着法</span>
          <span>评估</span>
        </div>
      </div>

      {/* 双栏回合制着法表格主体 */}
      <div className="flex-1 overflow-y-auto divide-y divide-[var(--xq-border-subtle)] text-[13px]">
        {/* 0. 初始阵列行 */}
        <button
          type="button"
          onClick={() => onSelectPly(0, false)}
          className={`w-full px-4 py-2 text-left flex items-center justify-between transition-colors cursor-pointer ${
            currentPly === 0
              ? 'bg-[var(--xq-bg-active)] font-semibold text-[var(--xq-accent-gold)]'
              : 'hover:bg-[var(--xq-bg-hover)] xq-text-secondary'
          }`}
        >
          <span>0. 初始棋盘（开局局面）</span>
          <span className="font-mono-tabular text-xs xq-text-muted">—</span>
        </button>

        {rounds.map((r, idx) => {
          const isRedSelected =
            !variationMoves && r.redMove && currentPly === r.redMove.ply;
          const isBlackSelected =
            !variationMoves && r.blackMove && currentPly === r.blackMove.ply;

          const showBranchHere =
            variationMoves &&
            branchOriginPly !== null &&
            (r.redMove?.ply === branchOriginPly || r.blackMove?.ply === branchOriginPly);

          return (
            <React.Fragment key={`round-${r.roundNumber}`}>
              <div
                className={`grid grid-cols-12 items-center px-2 ${
                  idx % 2 === 1 ? 'bg-[var(--xq-bg-canvas)]/45' : ''
                }`}
              >
                {/* 回合序号 */}
                <div className="col-span-2 py-2 text-center font-mono-tabular text-xs xq-text-muted">
                  {r.roundNumber}.
                </div>

                {/* 红方着法单元格 */}
                <div className="col-span-5">
                  {r.redMove && (
                    <button
                      type="button"
                      onClick={() => onSelectPly(r.redMove!.ply, false)}
                      className={`w-full px-2.5 py-1.5 rounded-md text-left flex items-center justify-between transition-colors cursor-pointer ${
                        isRedSelected
                          ? 'bg-[var(--xq-bg-active)] ring-1 ring-inset ring-[var(--xq-accent-gold)]'
                          : 'hover:bg-[var(--xq-bg-hover)]'
                      }`}
                    >
                      <span className="font-serif-sc font-bold text-sm text-[#EF4444]">
                        {r.redMove.notation}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {r.redMove.quality && (
                          <span
                            className={`px-1.5 py-0.5 text-[11px] leading-none rounded border ${getQualityBadgeStyle(
                              r.redMove.quality
                            )}`}
                          >
                            {r.redMove.quality}
                          </span>
                        )}
                        {typeof r.redMove.evalScore === 'number' && (
                          <span className="font-mono-tabular text-xs xq-text-secondary w-9 text-right">
                            {r.redMove.evalScore >= 0
                              ? `+${r.redMove.evalScore.toFixed(1)}`
                              : r.redMove.evalScore.toFixed(1)}
                          </span>
                        )}
                      </div>
                    </button>
                  )}
                </div>

                {/* 黑方着法单元格 */}
                <div className="col-span-5">
                  {r.blackMove ? (
                    <button
                      type="button"
                      onClick={() => onSelectPly(r.blackMove!.ply, false)}
                      className={`w-full px-2.5 py-1.5 rounded-md text-left flex items-center justify-between transition-colors cursor-pointer ${
                        isBlackSelected
                          ? 'bg-[var(--xq-bg-active)] ring-1 ring-inset ring-[var(--xq-accent-gold)]'
                          : 'hover:bg-[var(--xq-bg-hover)]'
                      }`}
                    >
                      <span className="font-serif-sc font-bold text-sm xq-text-primary">
                        {r.blackMove.notation}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {r.blackMove.quality && (
                          <span
                            className={`px-1.5 py-0.5 text-[11px] leading-none rounded border ${getQualityBadgeStyle(
                              r.blackMove.quality
                            )}`}
                          >
                            {r.blackMove.quality}
                          </span>
                        )}
                        {typeof r.blackMove.evalScore === 'number' && (
                          <span className="font-mono-tabular text-xs xq-text-secondary w-9 text-right">
                            {r.blackMove.evalScore >= 0
                              ? `+${r.blackMove.evalScore.toFixed(1)}`
                              : r.blackMove.evalScore.toFixed(1)}
                          </span>
                        )}
                      </div>
                    </button>
                  ) : (
                    <div className="px-2.5 py-1.5 text-xs xq-text-muted">—</div>
                  )}
                </div>
              </div>

              {/* 内联推演支线展示盒 (紧贴分叉回合下方展开) */}
              {showBranchHere && variationMoves && (
                <div className="mx-3 my-1.5 p-2.5 rounded-lg border border-[var(--xq-accent-gold)]/50 bg-[var(--xq-accent-gold)]/10 space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-[var(--xq-accent-gold)]">
                    <span className="flex items-center gap-1 font-medium">
                      <GitBranch className="w-3.5 h-3.5" />
                      <span>内联推演支线（盘面落子自动生成）：</span>
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {variationMoves.slice(branchOriginPly).map((vm) => (
                      <button
                        key={`var-ply-${vm.ply}`}
                        type="button"
                        onClick={() => onSelectPly(vm.ply, true)}
                        className={`px-2.5 py-1 rounded text-xs font-serif-sc font-bold border transition-colors cursor-pointer ${
                          currentPly === vm.ply
                            ? 'bg-[var(--xq-accent-gold)] text-[#121316] border-[var(--xq-accent-gold)]'
                            : 'bg-[var(--xq-bg-surface)] xq-border hover:border-[var(--xq-accent-gold)]'
                        }`}
                      >
                        {vm.ply}手·{vm.notation}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </React.Fragment>
          );
        })}
      </div>

      {/* 底部：当前手战术批注与正着提示卡 */}
      <div className="px-4 py-2.5 border-t xq-border bg-[var(--xq-bg-canvas)] text-xs shrink-0">
        {activeMoveRecord ? (
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-serif-sc font-bold text-sm">
                第 {activeMoveRecord.ply} 手 · {activeMoveRecord.notation}
              </span>
              {activeMoveRecord.bestAlternative && (
                <span className="text-xs text-[#10B981] font-medium">
                  推荐正着：{activeMoveRecord.bestAlternative}
                </span>
              )}
            </div>
            <p className="text-xs xq-text-secondary leading-relaxed">
              {activeMoveRecord.comment ||
                '双方在此处平稳运子，可在任意历史手直接在棋盘走子生成推演分支。'}
            </p>
          </div>
        ) : (
          <p className="text-xs xq-text-muted">
            开局整阵就绪 · 点击棋盘任意棋子或右侧变例即可自然推演
          </p>
        )}
      </div>
    </div>
  );
});
