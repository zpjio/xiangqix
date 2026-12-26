import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookmarkPlus,
  BookMarked,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  CopyPlus,
  Crosshair,
  Eye,
  EyeOff,
  FlipHorizontal2,
  GitBranch,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Play,
  Scissors,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { MOVE_NAG_OPTIONS } from '../constants/xiangqiConstants';
import type { LinkUiState } from '../types/link';
import {
  Camp,
  GameMetadata,
  MoveNag,
  MoveQuality,
  MoveRecord,
  MoveTreeNode,
  MoveTreeState,
  Piece,
} from '../types/xiangqi';
import { formatRedEvalLabel } from '../utils/evalFormat';
import {
  countHiddenFuturePliesAndBranches,
  countTreeVariations,
  formatVariationLabel,
  getActiveBranchTimeline,
  getActiveSiblingContext,
  getMainlineNodes,
  hasNonEmptyAnnotations,
} from '../utils/moveTree';

interface MoveListProps {
  moveTree?: MoveTreeState;
  mainMoves: MoveRecord[];
  variationMoves: MoveRecord[] | null;
  branchOriginPly: number | null;
  currentPly: number;
  metadata: GameMetadata;
  linkUiState?: LinkUiState;
  isDetachedFromLive?: boolean;
  linkLiveTipPly?: number;
  lectureSpoilerMask?: boolean;
  onToggleLectureSpoilerMask?: () => void;
  onSelectPly: (ply: number, useVariation?: boolean) => void;
  onSelectNode?: (nodeId: string) => void;
  onPromoteVariationNode?: (nodeId: string, toGlobalMainline?: boolean) => void;
  onReorderVariationNode?: (nodeId: string, delta: -1 | 1) => void;
  onDeleteVariationNode?: (nodeId: string) => void;
  onTruncateAfterNode?: (nodeId: string) => void;
  onPromoteVariationToMain: () => void;
  onDiscardVariation: () => void;
  onReturnToMainline?: () => void;
  onOpenGameInfo: () => void;
  onUpdateMoveAnnotation?: (
    ply: number,
    isVariation: boolean,
    nag: MoveNag | undefined,
    comment: string,
    nodeId?: string
  ) => void;
  onToggleFavorite: () => void;
  onSaveToLibrary?: () => void;
  onSaveAsNewToLibrary?: () => void;
  canSaveToLibrary?: boolean;
  isExistingUserSave?: boolean;
  autoSaveState?: 'idle' | 'saving' | 'saved';
  isLibraryLinked?: boolean;
  onOpenOpeningTab?: () => void;
  onLoadSampleGame: () => void;
  onOpenImportModal: () => void;
  onOpenExportModal?: () => void;
  onOpenLibraryModal: () => void;
  onMirrorMoveTree?: () => void;
  onPlayFromPosition?: (override?: { pieces: Piece[]; turn: Camp }) => void;
  onEditPosition?: (override?: { pieces: Piece[]; turn: Camp }) => void;
  onCopyFen?: (override?: { pieces: Piece[]; turn: Camp }) => void;
  onAnalyzeThisGame?: () => void;
  hasCompletedReview?: boolean;
}

function isTableHighlightQuality(q?: MoveQuality): boolean {
  return q === '妙' || q === '缓' || q === '败';
}

function getEvalScoreTextClass(evalScore?: number, mateIn?: number): string {
  if (typeof mateIn === 'number') {
    return mateIn > 0 ? 'text-[var(--xq-accent-crimson)]/90 font-medium' : 'xq-text-primary font-medium';
  }
  if (typeof evalScore === 'number') {
    if (evalScore >= 0.35) return 'text-[var(--xq-accent-crimson)]/85';
    if (evalScore <= -0.35) return 'xq-text-primary';
  }
  return 'xq-text-muted';
}

function getQualityBadgeStyle(q?: MoveQuality): string {
  switch (q) {
    case '妙':
      return 'text-[var(--xq-badge-best)] border-[var(--xq-badge-best)]/45 bg-[var(--xq-badge-best)]/12 font-semibold';
    case '优':
      return 'text-[var(--xq-badge-best)] border-[var(--xq-badge-best)]/30 bg-[var(--xq-badge-best)]/8';
    case '良':
      return 'xq-text-secondary border-[var(--xq-border-subtle)] bg-[var(--xq-bg-elevated)]';
    case '缓':
      return 'text-[var(--xq-badge-inaccuracy)] border-[var(--xq-badge-inaccuracy)]/40 bg-[var(--xq-badge-inaccuracy)]/12 font-medium';
    case '败':
      return 'text-[var(--xq-badge-blunder)] border-[var(--xq-badge-blunder)]/50 bg-[var(--xq-badge-blunder)]/15 font-semibold';
    default:
      return '';
  }
}

interface MoveRoundRowProps {
  roundNumber: number;
  isOddRow: boolean;
  redMove?: MoveRecord;
  blackMove?: MoveRecord;
  redNodeId?: string;
  blackNodeId?: string;
  redSiblingCount: number;
  blackSiblingCount: number;
  isRedSelected: boolean;
  isBlackSelected: boolean;
  isRedOnActivePath: boolean;
  isBlackOnActivePath: boolean;
  maskDetails?: boolean;
  showEvalColumn?: boolean;
  activeRowRef?: React.RefObject<HTMLDivElement | null>;
  onSelectPly: (ply: number, useVariation?: boolean) => void;
  onSelectNode?: (nodeId: string) => void;
  onMoveContextMenu?: (
    e: React.MouseEvent,
    info: { move: MoveRecord; nodeId?: string; isVariation: boolean; branchRootId?: string }
  ) => void;
}

const MoveRoundRow: React.FC<MoveRoundRowProps> = React.memo(
  ({
    roundNumber,
    isOddRow,
    redMove,
    blackMove,
    redNodeId,
    blackNodeId,
    redSiblingCount,
    blackSiblingCount,
    isRedSelected,
    isBlackSelected,
    isRedOnActivePath,
    isBlackOnActivePath,
    maskDetails = false,
    showEvalColumn = true,
    activeRowRef,
    onSelectPly,
    onSelectNode,
    onMoveContextMenu,
  }) => {
    const redHasDrawings = !maskDetails && hasNonEmptyAnnotations(redMove?.annotations);
    const blackHasDrawings = !maskDetails && hasNonEmptyAnnotations(blackMove?.annotations);

    return (
      <div
        ref={isRedSelected || isBlackSelected ? activeRowRef : undefined}
        className={`grid grid-cols-[2.25rem_minmax(0,1fr)_minmax(0,1fr)] items-center px-1.5 ${
          isOddRow ? 'bg-[var(--xq-bg-canvas)]/45' : ''
        }`}
      >
        {/* 回合序号 */}
        <div className="py-1 text-center font-mono-tabular text-xs xq-text-muted">
          {roundNumber}.
        </div>

        {/* 红方着法单元格 */}
        <div className="min-w-0">
          {redMove && (
            <button
              type="button"
              onClick={() => {
                if (onSelectNode && redNodeId) {
                  onSelectNode(redNodeId);
                } else {
                  onSelectPly(redMove.ply, false);
                }
              }}
              onContextMenu={(e) =>
                onMoveContextMenu?.(e, {
                  move: redMove,
                  nodeId: redNodeId,
                  isVariation: false,
                })
              }
              className={`w-full px-1.5 py-1 rounded-md text-left flex items-center justify-between gap-1 transition-colors cursor-pointer ${
                isRedSelected
                  ? 'bg-[var(--xq-bg-active)] ring-1 ring-inset ring-[var(--xq-accent-gold)]'
                  : isRedOnActivePath
                  ? 'hover:bg-[var(--xq-bg-hover)]'
                  : 'opacity-75 hover:opacity-100 hover:bg-[var(--xq-bg-hover)]'
              }`}
            >
              <span className="font-semibold text-[0.875rem] tracking-tight text-[var(--xq-accent-crimson)] whitespace-nowrap flex items-center gap-0.5 shrink-0">
                <span>{redMove.notation}</span>
                {!maskDetails && redMove.nag && (
                  <span className="font-mono-tabular text-xs font-bold text-[var(--xq-accent-gold)] shrink-0">
                    {redMove.nag}
                  </span>
                )}
                {!maskDetails && redSiblingCount > 0 && (
                  <span
                    title={`此处含 ${redSiblingCount} 条分支变着`}
                    className="inline-flex items-center text-[var(--xq-accent-gold)] ml-0.5 shrink-0"
                  >
                    <GitBranch className="w-2.5 h-2.5" aria-label={`含 ${redSiblingCount} 条分支变着`} />
                  </span>
                )}
                {!maskDetails && redMove.comment && (
                  <MessageSquare
                    className="w-2.5 h-2.5 text-[var(--xq-accent-gold)] opacity-85 ml-0.5 shrink-0"
                    aria-label="含文字批注"
                  />
                )}
                {redHasDrawings && (
                  <Crosshair
                    className="w-2.5 h-2.5 text-[var(--xq-accent-jade)] opacity-85 ml-0.5 shrink-0"
                    aria-label="含棋盘画线标注"
                  />
                )}
              </span>
              {showEvalColumn && (
                <div className="flex items-center gap-1 shrink-0">
                  {!maskDetails && isTableHighlightQuality(redMove.quality) && (
                    <span
                      className={`px-1 py-0.5 text-[11px] leading-none rounded border ${getQualityBadgeStyle(
                        redMove.quality
                      )}`}
                    >
                      {redMove.quality}
                    </span>
                  )}
                  <span
                    className={`font-mono-tabular text-xs min-w-[2.15rem] text-right ${
                      maskDetails
                        ? 'xq-text-muted'
                        : getEvalScoreTextClass(redMove.evalScore, redMove.mateIn)
                    }`}
                  >
                    {maskDetails
                      ? '?'
                      : typeof redMove.mateIn === 'number' || typeof redMove.evalScore === 'number'
                      ? formatRedEvalLabel(redMove.evalScore ?? 0, redMove.mateIn, {
                          style: 'table',
                        })
                      : '—'}
                  </span>
                </div>
              )}
            </button>
          )}
        </div>

        {/* 黑方着法单元格 */}
        <div className="min-w-0">
          {blackMove ? (
            <button
              type="button"
              onClick={() => {
                if (onSelectNode && blackNodeId) {
                  onSelectNode(blackNodeId);
                } else {
                  onSelectPly(blackMove.ply, false);
                }
              }}
              onContextMenu={(e) =>
                onMoveContextMenu?.(e, {
                  move: blackMove,
                  nodeId: blackNodeId,
                  isVariation: false,
                })
              }
              className={`w-full px-1.5 py-1 rounded-md text-left flex items-center justify-between gap-1 transition-colors cursor-pointer ${
                isBlackSelected
                  ? 'bg-[var(--xq-bg-active)] ring-1 ring-inset ring-[var(--xq-accent-gold)]'
                  : isBlackOnActivePath
                  ? 'hover:bg-[var(--xq-bg-hover)]'
                  : 'opacity-75 hover:opacity-100 hover:bg-[var(--xq-bg-hover)]'
              }`}
            >
              <span className="font-semibold text-[0.875rem] tracking-tight xq-text-primary whitespace-nowrap flex items-center gap-0.5 shrink-0">
                <span>{blackMove.notation}</span>
                {!maskDetails && blackMove.nag && (
                  <span className="font-mono-tabular text-xs font-bold text-[var(--xq-accent-gold)] shrink-0">
                    {blackMove.nag}
                  </span>
                )}
                {!maskDetails && blackSiblingCount > 0 && (
                  <span
                    title={`此处含 ${blackSiblingCount} 条分支变着`}
                    className="inline-flex items-center text-[var(--xq-accent-gold)] ml-0.5 shrink-0"
                  >
                    <GitBranch className="w-2.5 h-2.5" aria-label={`含 ${blackSiblingCount} 条分支变着`} />
                  </span>
                )}
                {!maskDetails && blackMove.comment && (
                  <MessageSquare
                    className="w-2.5 h-2.5 text-[var(--xq-accent-gold)] opacity-85 ml-0.5 shrink-0"
                    aria-label="含文字批注"
                  />
                )}
                {blackHasDrawings && (
                  <Crosshair
                    className="w-2.5 h-2.5 text-[var(--xq-accent-jade)] opacity-85 ml-0.5 shrink-0"
                    aria-label="含棋盘画线标注"
                  />
                )}
              </span>
              {showEvalColumn && (
                <div className="flex items-center gap-1 shrink-0">
                  {!maskDetails && isTableHighlightQuality(blackMove.quality) && (
                    <span
                      className={`px-1 py-0.5 text-[11px] leading-none rounded border ${getQualityBadgeStyle(
                        blackMove.quality
                      )}`}
                    >
                      {blackMove.quality}
                    </span>
                  )}
                  <span
                    className={`font-mono-tabular text-xs min-w-[2.15rem] text-right ${
                      maskDetails
                        ? 'xq-text-muted'
                        : getEvalScoreTextClass(blackMove.evalScore, blackMove.mateIn)
                    }`}
                  >
                    {maskDetails
                      ? '?'
                      : typeof blackMove.mateIn === 'number' ||
                        typeof blackMove.evalScore === 'number'
                      ? formatRedEvalLabel(blackMove.evalScore ?? 0, blackMove.mateIn, {
                          style: 'table',
                        })
                      : '—'}
                  </span>
                </div>
              )}
            </button>
          ) : (
            <div className="px-1.5 py-1 text-xs xq-text-muted">—</div>
          )}
        </div>
      </div>
    );
  }
);

interface VariationBranchBlockProps {
  tree: MoveTreeState;
  branchStartNode: MoveTreeNode;
  branchIndex: number; // 1 = 变着1, 2 = 变着2...
  siblingCount: number; // 同层变着总数（不含主线）
  depth: number;
  showInlineComments?: boolean;
  activePathSet: Set<string>;
  activeVarNodeRef?: React.RefObject<HTMLButtonElement | null>;
  collapsedIds: Set<string>;
  onToggleCollapse: (nodeId: string) => void;
  onSelectNode: (nodeId: string) => void;
  onPromoteVariationNode?: (nodeId: string, toGlobalMainline?: boolean) => void;
  onReorderVariationNode?: (nodeId: string, delta: -1 | 1) => void;
  onDeleteVariationNode?: (nodeId: string) => void;
  onMoveContextMenu?: (
    e: React.MouseEvent,
    info: { move: MoveRecord; nodeId?: string; isVariation: boolean; branchRootId?: string }
  ) => void;
}

const VariationBranchBlock: React.FC<VariationBranchBlockProps> = React.memo(
  ({
    tree,
    branchStartNode,
    branchIndex,
    siblingCount,
    depth,
    showInlineComments = false,
    activePathSet,
    activeVarNodeRef,
    collapsedIds,
    onToggleCollapse,
    onSelectNode,
    onPromoteVariationNode,
    onReorderVariationNode,
    onDeleteVariationNode,
    onMoveContextMenu,
  }) => {
    // Walk the primary spine of this branch (following childrenIds[0]) and record any sub-forks along the way
    const { spineNodes, subForks } = useMemo(() => {
      const spine: MoveTreeNode[] = [];
      const forks: { parentNode: MoveTreeNode; altNodes: MoveTreeNode[] }[] = [];
      let curr: MoveTreeNode | undefined = branchStartNode;
      const visited = new Set<string>();

      while (curr && curr.move && !visited.has(curr.id)) {
        visited.add(curr.id);
        spine.push(curr);

        if (curr.childrenIds.length > 0) {
          const nextMainId: string = curr.childrenIds[0];
          const nextMain: MoveTreeNode | undefined = tree.nodes[nextMainId];
          if (curr.childrenIds.length > 1) {
            const alts = curr.childrenIds
              .slice(1)
              .map((id) => tree.nodes[id])
              .filter((n): n is MoveTreeNode => Boolean(n && n.move));
            if (alts.length > 0) {
              forks.push({ parentNode: curr, altNodes: alts });
            }
          }
          curr = nextMain;
        } else {
          break;
        }
      }

      return { spineNodes: spine, subForks: forks };
    }, [tree.nodes, branchStartNode]);

    const isCollapsed = collapsedIds.has(branchStartNode.id);
    const isBranchOnActivePath = activePathSet.has(branchStartNode.id);
    const branchCode = formatVariationLabel(branchIndex, depth);
    const startRound = Math.floor((branchStartNode.ply - 1) / 2) + 1;
    const startTurnLabel =
      branchStartNode.move?.piece.camp === 'red'
        ? `${startRound}.`
        : `${startRound}...`;

    return (
      <div
        className={`${
          depth > 0
            ? 'mt-1.5 pl-2.5 border-l border-[var(--xq-border-subtle)]'
            : ''
        }`}
      >
        <div
          className={`p-1.5 rounded-md border transition-colors ${
            isBranchOnActivePath
              ? 'border-[var(--xq-accent-gold)]/55 bg-[var(--xq-accent-gold)]/10'
              : 'xq-border bg-[var(--xq-bg-surface)]/85'
          }`}
        >
          {/* 分支头部与操作行 */}
          <div className="flex items-center justify-between gap-1.5 flex-wrap mb-1">
            <button
              type="button"
              onClick={() => onToggleCollapse(branchStartNode.id)}
              title={isCollapsed ? '展开此变着分支' : '折叠此变着分支'}
              className="flex items-center gap-1 text-xs font-medium cursor-pointer text-[var(--xq-accent-gold)] hover:underline whitespace-nowrap"
            >
              {isCollapsed ? (
                <ChevronRight className="w-3 h-3 shrink-0" />
              ) : (
                <ChevronDown className="w-3 h-3 shrink-0" />
              )}
              <span className="font-mono-tabular font-semibold">{branchCode}</span>
              <span className="xq-text-muted font-mono-tabular">
                ({startTurnLabel} 共{spineNodes.length}手)
              </span>
            </button>

            <div className="flex items-center gap-0.5 shrink-0">
              {branchIndex > 1 && onReorderVariationNode && (
                <button
                  type="button"
                  onClick={() => onReorderVariationNode(branchStartNode.id, -1)}
                  title="上移此变例优先级"
                  className="px-1.5 py-0.5 rounded xq-btn-ghost xq-text-secondary hover:text-[var(--xq-text-primary)] text-[11px] flex items-center gap-0.5 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <ArrowUp className="w-2.5 h-2.5" />
                  <span>上移</span>
                </button>
              )}
              {branchIndex < siblingCount && onReorderVariationNode && (
                <button
                  type="button"
                  onClick={() => onReorderVariationNode(branchStartNode.id, 1)}
                  title="下移此变例优先级"
                  className="px-1.5 py-0.5 rounded xq-btn-ghost xq-text-secondary hover:text-[var(--xq-text-primary)] text-[11px] flex items-center gap-0.5 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <ArrowDown className="w-2.5 h-2.5" />
                  <span>下移</span>
                </button>
              )}
              {onPromoteVariationNode && (
                <button
                  type="button"
                  onClick={() =>
                    onPromoteVariationNode(branchStartNode.id, depth === 0)
                  }
                  title={
                    depth === 0
                      ? '将此分支提升为主线着法（原主线自动转为变着保留）'
                      : '将此子变提升为上级分支首选续着'
                  }
                  className="px-1.5 py-0.5 rounded xq-btn-ghost xq-text-secondary text-[11px] flex items-center gap-0.5 cursor-pointer whitespace-nowrap shrink-0 hover:text-[var(--xq-accent-gold)]"
                >
                  <Check className="w-2.5 h-2.5 text-[var(--xq-accent-gold)]" />
                  <span>{depth === 0 ? '升为主线' : '设为正变'}</span>
                </button>
              )}
              {onDeleteVariationNode && (
                <button
                  type="button"
                  onClick={() => onDeleteVariationNode(branchStartNode.id)}
                  title="删除此变着分支"
                  className="p-1 rounded xq-btn-ghost xq-text-muted hover:text-[var(--xq-accent-crimson)] cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          {/* 展开时的变着着法序列与子分支 */}
          {!isCollapsed && (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-1">
                {spineNodes.map((node, idx) => {
                  const mv = node.move!;
                  const isCurrent = tree.activeNodeId === node.id;
                  const rNum = Math.floor((node.ply - 1) / 2) + 1;
                  const showNum =
                    idx === 0 || mv.piece.camp === 'red';
                  const prefix = showNum
                    ? mv.piece.camp === 'red'
                      ? `${rNum}.`
                      : `${rNum}...`
                    : '';
                  const hasDraw = hasNonEmptyAnnotations(
                    node.annotations ?? mv.annotations
                  );

                  return (
                    <button
                      key={node.id}
                      ref={isCurrent ? activeVarNodeRef : undefined}
                      type="button"
                      onClick={() => onSelectNode(node.id)}
                      onContextMenu={(e) =>
                        onMoveContextMenu?.(e, {
                          move: mv,
                          nodeId: node.id,
                          isVariation: true,
                          branchRootId: branchStartNode.id,
                        })
                      }
                      className={`px-1.5 py-0.5 rounded text-xs font-serif-sc font-bold border transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${
                        isCurrent
                          ? 'bg-[var(--xq-btn-primary-bg)] text-[var(--xq-btn-primary-text)] border-[var(--xq-btn-primary-border)]'
                          : activePathSet.has(node.id)
                          ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] border-[var(--xq-accent-gold)]/50'
                          : 'bg-[var(--xq-bg-canvas)] xq-border hover:border-[var(--xq-accent-gold)]/60 xq-text-primary'
                      }`}
                    >
                      {prefix && (
                        <span className="font-mono-tabular text-[11px] opacity-75">
                          {prefix}
                        </span>
                      )}
                      <span
                        className={
                          !isCurrent && mv.piece.camp === 'red'
                            ? 'text-[var(--xq-accent-crimson)]'
                            : ''
                        }
                      >
                        {mv.notation}
                      </span>
                      {idx === 0 &&
                        (typeof mv.mateIn === 'number' || typeof mv.evalScore === 'number') && (
                          <span className="font-mono-tabular text-[10px] opacity-75">
                            {formatRedEvalLabel(mv.evalScore ?? 0, mv.mateIn, {
                              style: 'table',
                            })}
                          </span>
                        )}
                      {mv.nag && (
                        <span className="font-mono-tabular text-[11px] text-[var(--xq-accent-gold)]">
                          {mv.nag}
                        </span>
                      )}
                      {mv.comment && (
                        <MessageSquare className="w-2.5 h-2.5 opacity-85 shrink-0" />
                      )}
                      {hasDraw && (
                        <Crosshair className="w-2.5 h-2.5 text-[var(--xq-accent-jade)] opacity-85 shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>

              {/* 仅在「谱中展开批注」开启时内联展示变着批注预览，默认点击着法在底部批注栏阅读 */}
              {showInlineComments && spineNodes.some((n) => n.move?.comment) && (
                <div className="text-[11px] xq-text-secondary px-1 leading-snug">
                  {spineNodes
                    .filter((n) => n.move?.comment)
                    .slice(0, 2)
                    .map((n) => `${n.move!.notation}：${n.move!.comment}`)
                    .join(' ｜ ')}
                </div>
              )}

              {/* 递归渲染嵌套子变例 */}
              {subForks.map((fork) => (
                <div key={`subfork-${fork.parentNode.id}`} className="space-y-1">
                  {fork.altNodes.map((altNode, altIdx) => (
                    <VariationBranchBlock
                      key={altNode.id}
                      tree={tree}
                      branchStartNode={altNode}
                      branchIndex={altIdx + 1}
                      siblingCount={fork.altNodes.length}
                      depth={depth + 1}
                      showInlineComments={showInlineComments}
                      activePathSet={activePathSet}
                      activeVarNodeRef={activeVarNodeRef}
                      collapsedIds={collapsedIds}
                      onToggleCollapse={onToggleCollapse}
                      onSelectNode={onSelectNode}
                      onPromoteVariationNode={onPromoteVariationNode}
                      onReorderVariationNode={onReorderVariationNode}
                      onDeleteVariationNode={onDeleteVariationNode}
                      onMoveContextMenu={onMoveContextMenu}
                    />
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }
);

export const MoveList: React.FC<MoveListProps> = React.memo(
  ({
    moveTree,
    mainMoves,
    variationMoves,
    branchOriginPly,
    currentPly,
    metadata,
    linkUiState,
    isDetachedFromLive = false,
    linkLiveTipPly = 0,
    lectureSpoilerMask = false,
    onToggleLectureSpoilerMask,
    onSelectPly,
    onSelectNode,
    onPromoteVariationNode,
    onReorderVariationNode,
    onDeleteVariationNode,
    onTruncateAfterNode,
    onPromoteVariationToMain,
    onDiscardVariation,
    onReturnToMainline,
    onOpenGameInfo,
    onUpdateMoveAnnotation,
    onToggleFavorite,
    onSaveToLibrary,
    onSaveAsNewToLibrary,
    canSaveToLibrary = true,
    isExistingUserSave = false,
    autoSaveState = 'idle',
    isLibraryLinked = false,
    onOpenOpeningTab,
    onLoadSampleGame,
    onOpenImportModal,
    onOpenExportModal,
    onOpenLibraryModal,
    onMirrorMoveTree,
    onPlayFromPosition,
    onEditPosition,
    onCopyFen,
  }) => {
    const [savedNotice, setSavedNotice] = useState(false);
    const [moreMenuOpen, setMoreMenuOpen] = useState(false);
    const moreMenuRef = useRef<HTMLDivElement | null>(null);
    const [moveCtxMenu, setMoveCtxMenu] = useState<{
      x: number;
      y: number;
      move: MoveRecord;
      nodeId?: string;
      isVariation: boolean;
      branchRootId?: string;
    } | null>(null);
    const moveCtxMenuRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
      if (!moveCtxMenu) return;
      const close = () => setMoveCtxMenu(null);
      const onPointerDown = (e: PointerEvent) => {
        if (moveCtxMenuRef.current && !moveCtxMenuRef.current.contains(e.target as Node)) {
          setMoveCtxMenu(null);
        }
      };
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') setMoveCtxMenu(null);
      };
      window.addEventListener('pointerdown', onPointerDown);
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('scroll', close, true);
      return () => {
        window.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('scroll', close, true);
      };
    }, [moveCtxMenu]);
    useEffect(() => {
      if (!moreMenuOpen) return;
      const onPointerDown = (e: PointerEvent) => {
        if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
          setMoreMenuOpen(false);
        }
      };
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') setMoreMenuOpen(false);
      };
      window.addEventListener('pointerdown', onPointerDown);
      window.addEventListener('keydown', onKeyDown);
      return () => {
        window.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('keydown', onKeyDown);
      };
    }, [moreMenuOpen]);
    const [editingNote, setEditingNote] = useState(false);
    const [draftNag, setDraftNag] = useState<MoveNag | undefined>(undefined);
    const [draftComment, setDraftComment] = useState('');
    const [collapsedVarIds, setCollapsedVarIds] = useState<Set<string>>(new Set());
    const [showInlineComments, setShowInlineComments] = useState(false);
    const savedNoticeTimerRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (savedNoticeTimerRef.current !== null) {
          window.clearTimeout(savedNoticeTimerRef.current);
        }
      };
    }, []);

    const handleToggleCollapseVar = useCallback((nodeId: string) => {
      setCollapsedVarIds((prev) => {
        const next = new Set(prev);
        if (next.has(nodeId)) next.delete(nodeId);
        else next.add(nodeId);
        return next;
      });
    }, []);

    const mainlineNodes = useMemo(
      () => (moveTree ? getMainlineNodes(moveTree) : []),
      [moveTree]
    );

    const activeTimeline = useMemo(
      () => (moveTree ? getActiveBranchTimeline(moveTree) : null),
      [moveTree]
    );

    const activePathSet = useMemo(() => {
      const s = new Set<string>();
      if (activeTimeline) {
        activeTimeline.timelineNodes.forEach((n) => s.add(n.id));
      }
      return s;
    }, [activeTimeline]);

    const siblingContext = useMemo(
      () => (moveTree ? getActiveSiblingContext(moveTree) : null),
      [moveTree]
    );

    const totalVariationCount = useMemo(
      () => (moveTree ? countTreeVariations(moveTree) : variationMoves ? 1 : 0),
      [moveTree, variationMoves]
    );

    const allVariationStartIds = useMemo(() => {
      if (!moveTree) return [] as string[];
      const ids: string[] = [];
      for (const node of Object.values(moveTree.nodes)) {
        if (node.childrenIds.length > 1) {
          for (const altId of node.childrenIds.slice(1)) {
            if (moveTree.nodes[altId]?.move) ids.push(altId);
          }
        }
      }
      return ids;
    }, [moveTree]);

    const areAllVariationsCollapsed =
      allVariationStartIds.length > 0 &&
      allVariationStartIds.every((id) => collapsedVarIds.has(id));

    const handleToggleAllVariations = () => {
      if (allVariationStartIds.length === 0) return;
      if (areAllVariationsCollapsed) {
        setCollapsedVarIds(new Set());
      } else {
        setCollapsedVarIds(new Set(allVariationStartIds));
      }
    };

    const isFutureMasked = Boolean(lectureSpoilerMask);

    const hiddenStats = useMemo(() => {
      if (!moveTree) {
        return { futurePliesCount: 0, futureBranchCount: 0, immediateChildren: [] };
      }
      return countHiddenFuturePliesAndBranches(moveTree, moveTree.activeNodeId);
    }, [moveTree]);

    // 将主线手数配对为「红黑双栏回合行」(Round 1: ply 1 Red + ply 2 Black)，并附带各自的分叉兄弟变例
    const rounds = useMemo(() => {
      const list: {
        roundNumber: number;
        redMove?: MoveRecord;
        blackMove?: MoveRecord;
        redNode?: MoveTreeNode;
        blackNode?: MoveTreeNode;
        redAltNodes: MoveTreeNode[];
        blackAltNodes: MoveTreeNode[];
      }[] = [];

      if (moveTree && mainlineNodes.length > 0) {
        for (let i = 0; i < mainlineNodes.length; i += 2) {
          const rNode = mainlineNodes[i];
          const bNode = mainlineNodes[i + 1];
          const rParent = rNode?.parentId ? moveTree.nodes[rNode.parentId] : undefined;
          const bParent = bNode?.parentId ? moveTree.nodes[bNode.parentId] : undefined;

          const redAltNodes =
            rParent && rParent.childrenIds.length > 1
              ? rParent.childrenIds
                  .slice(1)
                  .map((id) => moveTree.nodes[id])
                  .filter((n): n is MoveTreeNode => Boolean(n && n.move))
              : [];

          const blackAltNodes =
            bParent && bParent.childrenIds.length > 1
              ? bParent.childrenIds
                  .slice(1)
                  .map((id) => moveTree.nodes[id])
                  .filter((n): n is MoveTreeNode => Boolean(n && n.move))
              : [];

          list.push({
            roundNumber: Math.floor(i / 2) + 1,
            redMove: rNode?.move || undefined,
            blackMove: bNode?.move || undefined,
            redNode: rNode,
            blackNode: bNode,
            redAltNodes,
            blackAltNodes,
          });
        }
        return list;
      }

      for (let i = 0; i < mainMoves.length; i += 2) {
        list.push({
          roundNumber: Math.floor(i / 2) + 1,
          redMove: mainMoves[i],
          blackMove: mainMoves[i + 1],
          redAltNodes: [],
          blackAltNodes: [],
        });
      }
      return list;
    }, [moveTree, mainlineNodes, mainMoves]);

    const visibleRounds = useMemo(() => {
      if (!isFutureMasked) return rounds;
      if (currentPly <= 0) return [];

      const list: {
        roundNumber: number;
        redMove?: MoveRecord;
        blackMove?: MoveRecord;
        redNode?: MoveTreeNode;
        blackNode?: MoveTreeNode;
        redAltNodes: MoveTreeNode[];
        blackAltNodes: MoveTreeNode[];
      }[] = [];

      if (moveTree && activeTimeline) {
        const activeSlice = activeTimeline.timelineNodes.slice(0, currentPly);
        for (let i = 0; i < activeSlice.length; i += 2) {
          const rNode = activeSlice[i];
          const bNode = activeSlice[i + 1];
          list.push({
            roundNumber: Math.floor(i / 2) + 1,
            redMove: rNode?.move || undefined,
            blackMove: bNode?.move || undefined,
            redNode: rNode,
            blackNode: bNode,
            redAltNodes: [],
            blackAltNodes: [],
          });
        }
        return list;
      }

      const fallbackSource = variationMoves || mainMoves;
      const activeSlice = fallbackSource.slice(0, currentPly);
      for (let i = 0; i < activeSlice.length; i += 2) {
        list.push({
          roundNumber: Math.floor(i / 2) + 1,
          redMove: activeSlice[i],
          blackMove: activeSlice[i + 1],
          redAltNodes: [],
          blackAltNodes: [],
        });
      }
      return list;
    }, [rounds, isFutureMasked, currentPly, moveTree, activeTimeline, variationMoves, mainMoves]);

    // 当前选中的着法节点（无论是主线还是任意层级的嵌套变着）
    const activeNode = moveTree ? moveTree.nodes[moveTree.activeNodeId] : undefined;
    const isEditingVariation = activeTimeline
      ? activeTimeline.isVariationActive
      : Boolean(variationMoves && currentPly <= variationMoves.length);

    const activeMoveRecord: MoveRecord | null = useMemo(() => {
      if (activeNode && activeNode.move) {
        return {
          ...activeNode.move,
          annotations: activeNode.annotations ?? activeNode.move.annotations,
        };
      }
      const fallbackList = variationMoves || mainMoves;
      return currentPly > 0 ? fallbackList[currentPly - 1] || null : null;
    }, [activeNode, variationMoves, mainMoves, currentPly]);

    const activeRowRef = useRef<HTMLDivElement | null>(null);
    const activeVarNodeRef = useRef<HTMLButtonElement | null>(null);
    const rootNode = moveTree ? moveTree.nodes[moveTree.rootId] : undefined;
    const isAtRootNode = Boolean(moveTree && activeNode && activeNode.id === moveTree.rootId);
    const rootCommentText = rootNode?.comment?.trim() || '';
    const activeNodeHasChildren = Boolean(activeNode && activeNode.childrenIds.length > 0);

    // Track in-progress note edits so stepping to another move auto-commits instead of silently discarding text.
    const editingDraftRef = useRef<{
      editing: boolean;
      nodeId?: string;
      ply: number;
      isVariation: boolean;
      nag: MoveNag | undefined;
      comment: string;
      initialNag: MoveNag | undefined;
      initialComment: string;
    }>({
      editing: false,
      ply: 0,
      isVariation: false,
      nag: undefined,
      comment: '',
      initialNag: undefined,
      initialComment: '',
    });
    const updateAnnotationRef = useRef(onUpdateMoveAnnotation);
    updateAnnotationRef.current = onUpdateMoveAnnotation;

    useEffect(() => {
      if (isEditingVariation && activeVarNodeRef.current) {
        activeVarNodeRef.current.scrollIntoView({ block: 'nearest', behavior: 'auto' });
      } else {
        activeRowRef.current?.scrollIntoView({ block: 'nearest', behavior: 'auto' });
      }
    }, [currentPly, moveTree?.activeNodeId, isEditingVariation]);

    const activeSelectionKey = moveTree?.activeNodeId ?? `ply-${currentPly}`;
    const prevSelectionKeyRef = useRef(activeSelectionKey);

    useEffect(() => {
      if (prevSelectionKeyRef.current !== activeSelectionKey) {
        prevSelectionKeyRef.current = activeSelectionKey;
        const draft = editingDraftRef.current;
        if (draft.editing && updateAnnotationRef.current) {
          const trimmedDraft = draft.comment.trim();
          const changed =
            trimmedDraft !== draft.initialComment.trim() || draft.nag !== draft.initialNag;
          if (changed) {
            updateAnnotationRef.current(
              draft.ply,
              draft.isVariation,
              draft.nag,
              trimmedDraft,
              draft.nodeId,
            );
          }
        }
        editingDraftRef.current.editing = false;
        setEditingNote(false);
      }
      const nextNag = activeMoveRecord?.nag;
      const nextComment = activeMoveRecord ? activeMoveRecord.comment || '' : rootCommentText;
      setDraftNag(nextNag);
      setDraftComment(nextComment);
    }, [
      activeSelectionKey,
      activeMoveRecord?.nag,
      activeMoveRecord?.comment,
      rootCommentText,
    ]);

    useEffect(() => {
      editingDraftRef.current.editing = editingNote;
      editingDraftRef.current.nag = draftNag;
      editingDraftRef.current.comment = draftComment;
    }, [editingNote, draftNag, draftComment]);

    // Flush unsaved note draft on unmount (e.g. switching from MoveList tab to Review/Opening tab).
    useEffect(() => {
      return () => {
        const draft = editingDraftRef.current;
        if (draft.editing && updateAnnotationRef.current) {
          const trimmedDraft = draft.comment.trim();
          const changed =
            trimmedDraft !== draft.initialComment.trim() || draft.nag !== draft.initialNag;
          if (changed) {
            updateAnnotationRef.current(
              draft.ply,
              draft.isVariation,
              draft.nag,
              trimmedDraft,
              draft.nodeId,
            );
          }
          draft.editing = false;
        }
      };
    }, []);

    const handleOpenMoveContextMenu = useCallback(
      (
        e: React.MouseEvent,
        info: { move: MoveRecord; nodeId?: string; isVariation: boolean; branchRootId?: string },
      ) => {
        if (isFutureMasked) return;
        e.preventDefault();
        e.stopPropagation();
        if (onSelectNode && info.nodeId) {
          onSelectNode(info.nodeId);
        } else {
          onSelectPly(info.move.ply, info.isVariation);
        }
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const menuW = 188;
        const menuH = 260;
        setMoveCtxMenu({
          x: Math.max(8, Math.min(e.clientX, vw - menuW - 8)),
          y: Math.max(8, Math.min(e.clientY, vh - menuH - 8)),
          ...info,
        });
      },
      [isFutureMasked, onSelectNode, onSelectPly],
    );

    const beginEditingNoteFor = (
      targetMove: MoveRecord | null,
      targetNodeId?: string,
      targetIsVariation = false,
    ) => {
      const targetNag = targetMove?.nag;
      const targetComment = targetMove ? targetMove.comment || '' : rootCommentText;
      editingDraftRef.current = {
        editing: true,
        nodeId: targetNodeId ?? activeNode?.id ?? moveTree?.rootId,
        ply: targetMove?.ply ?? 0,
        isVariation: targetIsVariation,
        nag: targetNag,
        comment: targetComment,
        initialNag: targetNag,
        initialComment: targetComment,
      };
      setDraftNag(targetNag);
      setDraftComment(targetComment);
      setEditingNote(true);
    };

    const beginEditingNote = () => {
      beginEditingNoteFor(activeMoveRecord, activeNode?.id ?? moveTree?.rootId, isEditingVariation);
    };

    const handleCancelNote = () => {
      editingDraftRef.current.editing = false;
      setDraftNag(activeMoveRecord?.nag);
      setDraftComment(activeMoveRecord ? activeMoveRecord.comment || '' : rootCommentText);
      setEditingNote(false);
    };

    const handleSaveNote = () => {
      if (!onUpdateMoveAnnotation) return;
      if (!activeMoveRecord && !isAtRootNode) return;
      editingDraftRef.current.editing = false;
      onUpdateMoveAnnotation(
        activeMoveRecord?.ply ?? 0,
        isEditingVariation,
        activeMoveRecord ? draftNag : undefined,
        draftComment.trim(),
        activeNode?.id ?? moveTree?.rootId
      );
      setEditingNote(false);
    };

    const rootAnnotationsCount = useMemo(() => {
      if (!moveTree) return 0;
      const rootAnn = moveTree.nodes[moveTree.rootId]?.annotations;
      return (rootAnn?.arrows?.length || 0) + (rootAnn?.circles?.length || 0);
    }, [moveTree]);

    const activeNodeAnnotationsCount = useMemo(() => {
      const ann = activeNode?.annotations ?? activeMoveRecord?.annotations;
      return (ann?.arrows?.length || 0) + (ann?.circles?.length || 0);
    }, [activeNode, activeMoveRecord]);

    const hasAnyEvalOrQuality = useMemo(
      () =>
        mainMoves.some(
          (m) =>
            typeof m.evalScore === 'number' ||
            typeof m.mateIn === 'number' ||
            Boolean(m.quality),
        ),
      [mainMoves],
    );
    const showEvalColumn = hasAnyEvalOrQuality || isFutureMasked;
    const displayOpeningLabel =
      metadata.opening && !/^导入\s*(PGN|FEN|XQF)/i.test(metadata.opening.trim())
        ? metadata.opening.trim()
        : '';

    return (
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {/* 对局信息条：红方 vs 黑方 · 编辑 · 存局 · 收藏 · 更多 */}
        <div className="px-3.5 py-1.5 border-b xq-border flex flex-wrap items-center justify-between gap-2 text-[0.8125rem] shrink-0">
          <button
            type="button"
            onClick={onOpenGameInfo}
            title="点击编辑对局信息（红黑棋手、赛事、开局与结果）"
            aria-label="编辑对局信息"
            className="text-left min-w-0 flex-1 group cursor-pointer flex items-center gap-1.5"
          >
            <span className="min-w-0 truncate group-hover:underline">
              <span className="font-semibold text-[var(--xq-accent-crimson)]">
                {metadata.redPlayer}
              </span>
              <span className="xq-text-muted mx-1.5">vs</span>
              <span className="font-semibold">{metadata.blackPlayer}</span>
              {displayOpeningLabel && (
                <>
                  <span className="xq-text-muted mx-1.5">·</span>
                  <span className="text-xs xq-text-secondary">{displayOpeningLabel}</span>
                </>
              )}
            </span>
            <Pencil
              className="w-3 h-3 shrink-0 xq-text-muted opacity-55 group-hover:opacity-100 group-hover:text-[var(--xq-accent-gold)] transition-all"
              aria-hidden="true"
            />
          </button>

          <span
            className="w-px h-3.5 bg-[var(--xq-border-subtle)] shrink-0"
            aria-hidden="true"
          />

          <div className="flex items-center gap-1 shrink-0">
            {totalVariationCount > 0 && !isFutureMasked && (
              <button
                type="button"
                onClick={handleToggleAllVariations}
                title={
                  areAllVariationsCollapsed
                    ? `当前已折叠 ${totalVariationCount} 条分支变着，点击全部展开`
                    : `本局共 ${totalVariationCount} 条分支变着，点击全部折叠`
                }
                className="h-6 px-1.5 rounded-md xq-btn-secondary text-[var(--xq-accent-gold)] font-mono-tabular text-xs inline-flex items-center gap-0.5 cursor-pointer shrink-0 whitespace-nowrap"
              >
                <GitBranch className="w-3 h-3" />
                <span>{totalVariationCount}变</span>
              </button>
            )}
            {isExistingUserSave ? (
              <span
                title="已关联自存棋谱，走子、变着与批注改动会自动保存"
                className="h-6 px-1.5 inline-flex items-center gap-1 text-[11px] xq-text-muted select-none shrink-0 whitespace-nowrap"
              >
                {autoSaveState === 'saving' ? (
                  <span>保存中…</span>
                ) : (
                  <>
                    <Check className="w-3 h-3 text-[var(--xq-accent-jade)] opacity-80" />
                    <span>已保存</span>
                  </>
                )}
              </span>
            ) : onSaveToLibrary ? (
              <button
                type="button"
                disabled={!canSaveToLibrary}
                onClick={() => {
                  onSaveToLibrary();
                  setSavedNotice(true);
                  if (savedNoticeTimerRef.current !== null) {
                    window.clearTimeout(savedNoticeTimerRef.current);
                  }
                  savedNoticeTimerRef.current = window.setTimeout(() => {
                    savedNoticeTimerRef.current = null;
                    setSavedNotice(false);
                  }, 1600);
                }}
                title={
                  !canSaveToLibrary
                    ? '走子或导入局面后即可存入棋谱库'
                    : '将当前对局、变着树与全部批注保存至棋谱库「自存对局」'
                }
                className={`h-6 px-1.5 rounded-md flex items-center gap-1 text-xs leading-none shrink-0 whitespace-nowrap ${
                  canSaveToLibrary
                    ? 'xq-btn-secondary cursor-pointer'
                    : 'xq-btn-secondary opacity-45 cursor-not-allowed'
                }`}
              >
                {savedNotice ? (
                  <Check className="w-3 h-3 text-[var(--xq-accent-jade)]" />
                ) : (
                  <BookmarkPlus className="w-3 h-3 text-[var(--xq-accent-gold)]" />
                )}
                <span>{savedNotice ? '已入库' : '存局'}</span>
              </button>
            ) : null}

            {isLibraryLinked && (
              <button
                type="button"
                onClick={onToggleFavorite}
                aria-label={metadata.isFavorite ? '取消收藏' : '星标收藏'}
                title={
                  metadata.isFavorite
                    ? '已加入「我的收藏」（点击取消星标）'
                    : '标记为「我的收藏」星标'
                }
                className={`w-6 h-6 rounded-md flex items-center justify-center text-xs shrink-0 cursor-pointer transition-colors ${
                  metadata.isFavorite
                    ? 'xq-btn-option-active'
                    : 'xq-btn-ghost xq-text-secondary hover:text-[var(--xq-text-primary)]'
                }`}
              >
                <Star
                  className={`w-3.5 h-3.5 ${
                    metadata.isFavorite ? 'fill-current' : 'xq-text-muted'
                  }`}
                />
              </button>
            )}

            {onToggleLectureSpoilerMask && lectureSpoilerMask && (
              <button
                type="button"
                onClick={onToggleLectureSpoilerMask}
                aria-label="关闭讲棋防剧透遮罩并展开谱面"
                aria-pressed={true}
                title="讲棋防剧透已开启：点击或按 G 退出遮罩"
                className="h-6 px-1.5 rounded-md xq-btn-option-active flex items-center gap-1 text-[11px] leading-none shrink-0 cursor-pointer whitespace-nowrap"
              >
                <EyeOff className="w-3 h-3" />
                <span>防剧透</span>
              </button>
            )}

            <div ref={moreMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setMoreMenuOpen((o) => !o)}
                aria-label="更多棋谱操作"
                aria-expanded={moreMenuOpen}
                title="更多操作（左右镜像整谱、分享与导出）"
                className={`w-6 h-6 rounded-md flex items-center justify-center text-xs shrink-0 cursor-pointer transition-colors ${
                  moreMenuOpen
                    ? 'xq-btn-option-active'
                    : 'xq-btn-ghost xq-text-secondary hover:text-[var(--xq-text-primary)]'
                }`}
              >
                <MoreHorizontal className="w-3.5 h-3.5" />
              </button>
              {moreMenuOpen && (
                <div
                  role="menu"
                  aria-label="棋谱操作"
                  className="absolute right-0 top-7 w-44 p-1 rounded-lg border xq-border-strong bg-[var(--xq-bg-elevated)] shadow-xl z-40 space-y-0.5 text-xs"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setShowInlineComments((v) => !v);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-md text-left flex items-center justify-between gap-2 hover:bg-[var(--xq-bg-hover)] xq-text-primary cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2">
                      <MessageSquare className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                      <span>{showInlineComments ? '收起谱中批注' : '谱中展开批注'}</span>
                    </span>
                    {showInlineComments && (
                      <Check className="w-3 h-3 text-[var(--xq-accent-jade)] shrink-0" />
                    )}
                  </button>
                  {onToggleLectureSpoilerMask && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onToggleLectureSpoilerMask();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-md text-left flex items-center justify-between gap-2 hover:bg-[var(--xq-bg-hover)] xq-text-primary cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        {lectureSpoilerMask ? (
                          <EyeOff className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                        ) : (
                          <Eye className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                        )}
                        <span>{lectureSpoilerMask ? '退出防剧透' : '讲棋防剧透'}</span>
                      </span>
                      <kbd className="font-mono-tabular text-[10px] xq-text-muted">G</kbd>
                    </button>
                  )}
                  {onMirrorMoveTree && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onMirrorMoveTree();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-md text-left flex items-center justify-between gap-2 hover:bg-[var(--xq-bg-hover)] xq-text-primary cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <FlipHorizontal2 className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                        <span>左右镜像整谱</span>
                      </span>
                      <kbd className="font-mono-tabular text-[10px] xq-text-muted">X</kbd>
                    </button>
                  )}
                  {onPlayFromPosition && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onPlayFromPosition();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-md text-left flex items-center gap-2 hover:bg-[var(--xq-bg-hover)] xq-text-primary cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5 text-[var(--xq-accent-jade)] shrink-0" />
                      <span>从此步人机演练</span>
                    </button>
                  )}
                  {onEditPosition && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onEditPosition();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-md text-left flex items-center gap-2 hover:bg-[var(--xq-bg-hover)] xq-text-primary cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                      <span>以当前局面摆子</span>
                    </button>
                  )}
                  {onCopyFen && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onCopyFen();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-md text-left flex items-center justify-between gap-2 hover:bg-[var(--xq-bg-hover)] xq-text-primary cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Copy className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                        <span>复制当前 FEN</span>
                      </span>
                      <kbd className="font-mono-tabular text-[10px] xq-text-muted">⇧⌘C</kbd>
                    </button>
                  )}
                  {onOpenExportModal && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onOpenExportModal();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-md text-left flex items-center justify-between gap-2 hover:bg-[var(--xq-bg-hover)] xq-text-primary cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Share2 className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                        <span>分享与导出</span>
                      </span>
                      <kbd className="font-mono-tabular text-[10px] xq-text-muted">E</kbd>
                    </button>
                  )}
                  {isExistingUserSave && onSaveAsNewToLibrary && canSaveToLibrary && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onSaveAsNewToLibrary();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-md text-left flex items-center gap-2 hover:bg-[var(--xq-bg-hover)] xq-text-primary cursor-pointer"
                    >
                      <CopyPlus className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                      <span>另存为新谱</span>
                    </button>
                  )}
                  {onTruncateAfterNode && activeNode && activeNodeHasChildren && !isFutureMasked && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onTruncateAfterNode(activeNode.id);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-md text-left flex items-center gap-2 hover:bg-[var(--xq-bg-hover)] text-[var(--xq-accent-crimson)] cursor-pointer"
                    >
                      <Scissors className="w-3.5 h-3.5 shrink-0" />
                      <span>删当前手之后着法</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>


        {/* 分叉点快捷切变条（当当前手存在兄弟变着或下一步存在分叉时展示，支持 ↑/↓ 键切变；若处于遮罩中则不剧透分支） */}
        {siblingContext && onSelectNode && !isFutureMasked && (
          <div
            title="支持按 ↑ / ↓ 方向键快速切换同手分支"
            className="px-3 py-1.5 border-b border-[var(--xq-accent-gold)]/40 bg-[var(--xq-bg-canvas)] flex flex-wrap items-center gap-1.5 text-xs shrink-0"
          >
            <span className="text-[var(--xq-accent-gold)] font-medium flex items-center gap-1 whitespace-nowrap shrink-0">
              <GitBranch className="w-3 h-3" />
              <span>
                {siblingContext.mode === 'self'
                  ? `第 ${siblingContext.forkPly} 手分支`
                  : `下一手 (${siblingContext.forkPly}手) 分支`}
              </span>
            </span>
            <div className="flex items-center gap-1 flex-wrap">
              {siblingContext.options.map((opt) => (
                <button
                  key={opt.nodeId}
                  type="button"
                  onClick={() => onSelectNode(opt.nodeId)}
                  className={`px-2 py-0.5 rounded font-serif-sc font-bold text-xs cursor-pointer transition-colors inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${
                    opt.isCurrent && siblingContext.mode === 'self'
                      ? 'xq-btn-option-active'
                      : 'xq-btn-option'
                  }`}
                >
                  <span className="font-mono-tabular text-[11px] opacity-80">
                    {opt.label}:
                  </span>
                  <span>{opt.notation}</span>
                  {opt.nag && (
                    <span className="font-mono-tabular text-[11px] text-[var(--xq-accent-gold)]">
                      {opt.nag}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 若当前正处于变着分支内，显示分支操作栏（升为主线 / 回主谱 / 删此变） */}
        {isEditingVariation && !isFutureMasked && (
          <div className="px-3.5 py-1.5 border-b border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/12 flex flex-wrap items-center justify-between gap-2 text-[0.8125rem] shrink-0">
            <div className="flex items-center gap-1.5 text-[var(--xq-accent-gold)] font-medium min-w-0">
              <GitBranch className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                当前位于第 {(activeTimeline?.branchOriginPly ?? branchOriginPly ?? 0) + 1}{' '}
                手分支变着（本支共{' '}
                {activeTimeline
                  ? activeTimeline.timelineMoves.length
                  : variationMoves?.length || 0}{' '}
                手）
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={onPromoteVariationToMain}
                title="将当前所在的变着分支提升为全局主线（原主线自动保留为分支）"
                className="px-2 py-0.5 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Check className="w-3 h-3" />
                <span>升为主线</span>
              </button>
              {onReturnToMainline && (
                <button
                  type="button"
                  onClick={onReturnToMainline}
                  title={
                    linkUiState?.active
                      ? '跳到主谱最新同步手并继续跟谱（保留当前变着）'
                      : '返回主谱分叉处（保留当前变着分支不删除）'
                  }
                  className="px-2 py-0.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <span>
                    {linkUiState?.active && linkLiveTipPly > 0
                      ? `回主谱（第 ${linkLiveTipPly} 手）`
                      : '回主谱'}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={onDiscardVariation}
                title="删除当前所在的变着分支并返回主谱"
                className="px-2 py-0.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 hover:text-[var(--xq-accent-crimson)]"
              >
                <X className="w-3 h-3" />
                <span>删此变</span>
              </button>
            </div>
          </div>
        )}

        {/* 连线观棋中若脱离最新同步手（在末尾续着推演或回看历史），显示一键回主谱栏 */}
        {isDetachedFromLive && !isEditingVariation && !isFutureMasked && onReturnToMainline && (
          <div className="px-3.5 py-1.5 border-b border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/12 flex flex-wrap items-center justify-between gap-2 text-[0.8125rem] shrink-0">
            <div className="flex items-center gap-1.5 text-[var(--xq-accent-gold)] font-medium min-w-0">
              <GitBranch className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                当前正在推演或回看（实盘最新第 {linkLiveTipPly} 手）
              </span>
            </div>
            <button
              type="button"
              onClick={onReturnToMainline}
              title="跳到外部棋盘最新同步手并继续跟谱（保留您的推演记录）"
              className="px-2 py-0.5 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>回主谱</span>
            </button>
          </div>
        )}

        {/* 棋谱表头（与回合行严格同宽对齐） */}
        {(rounds.length > 0 || totalVariationCount > 0) && (
          <div className="grid grid-cols-[2.25rem_minmax(0,1fr)_minmax(0,1fr)] items-center px-1.5 py-1 border-b xq-border bg-[var(--xq-bg-canvas)] text-xs font-medium xq-text-muted shrink-0">
            <div className="text-center">回合</div>
            <div className="px-1.5 flex items-center justify-between">
              <span>红方着法</span>
              {showEvalColumn && (
                <span title="引擎评估分（正值红优，负值黑优）">评估</span>
              )}
            </div>
            <div className="px-1.5 flex items-center justify-between">
              <span>黑方着法</span>
              {showEvalColumn && (
                <span title="引擎评估分（正值红优，负值黑优）">评估</span>
              )}
            </div>
          </div>
        )}

        {/* 双栏回合制主线表格 + 分叉处缩进嵌套变着树块 */}
        <div className="flex-1 min-h-[5.5rem] overflow-y-auto xq-scrollbar divide-y divide-[var(--xq-border-subtle)] text-[0.8125rem]">
          {/* 0. 初始阵列行（与回合序号列严格对齐） */}
          {(rounds.length > 0 || totalVariationCount > 0) && (
            <button
              type="button"
              onClick={() => {
                if (onSelectNode && moveTree) {
                  onSelectNode(moveTree.rootId);
                } else {
                  onSelectPly(0, false);
                }
              }}
              className={`w-full grid grid-cols-[2.25rem_minmax(0,1fr)_auto] items-center px-1.5 py-1.5 text-left transition-colors cursor-pointer ${
                currentPly === 0
                  ? 'bg-[var(--xq-bg-active)] font-semibold text-[var(--xq-accent-gold)]'
                  : 'hover:bg-[var(--xq-bg-hover)] xq-text-secondary'
              }`}
            >
              <span className="text-center font-mono-tabular text-xs xq-text-muted">0.</span>
              <span className="px-1.5 flex items-center gap-1.5 min-w-0">
                <span className="truncate">初始局面</span>
                {rootCommentText && !isFutureMasked && (
                  <MessageSquare
                    className="w-3 h-3 text-[var(--xq-accent-gold)] opacity-85 shrink-0"
                    aria-label="含开局总评"
                  />
                )}
                {rootAnnotationsCount > 0 && !isFutureMasked && (
                  <span className="text-[var(--xq-accent-jade)] font-mono-tabular text-[11px] flex items-center gap-0.5 shrink-0">
                    <Crosshair className="w-2.5 h-2.5" />
                    <span>{rootAnnotationsCount}标注</span>
                  </span>
                )}
              </span>
              <span className="px-1.5 font-mono-tabular text-xs xq-text-muted text-right min-w-[2.15rem]">
                {isFutureMasked ? '?' : '—'}
              </span>
            </button>
          )}

          {/* 空棋谱快捷起点引导（首次进入标准开局或新局时显示） */}
          {rounds.length === 0 && totalVariationCount === 0 && (
            <div className="p-3.5 space-y-2.5">
              <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
                <div className="font-medium text-sm xq-text-primary">
                  已就绪，可从以下任意方式开始拆棋复盘：
                </div>
                <p className="text-xs xq-text-muted leading-relaxed">
                  直接在左侧棋盘走子，或回退到任意手改走新着即可自动创建多分支变着树；右键画线标圈随步自动保存。
                </p>
                <div className="grid grid-cols-1 gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={onLoadSampleGame}
                    className="w-full px-2.5 py-1.5 rounded-md xq-btn-option-active text-[0.8125rem] flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <span className="flex items-center gap-1.5 min-w-0 truncate">
                      <Sparkles className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">载入示范名局（王天一 vs 郑惟桐）</span>
                    </span>
                    <span className="text-xs opacity-80 shrink-0">含多分支变例</span>
                  </button>

                  <div className={`grid ${onOpenOpeningTab ? 'grid-cols-3' : 'grid-cols-2'} gap-1.5`}>
                    {onOpenOpeningTab && (
                      <button
                        type="button"
                        onClick={onOpenOpeningTab}
                        className="px-2 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <BookMarked className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                        <span>开局定式</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onOpenImportModal}
                      className="px-2 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <Upload className="w-3.5 h-3.5 opacity-85" />
                      <span>导入 / 识盘</span>
                    </button>
                    <button
                      type="button"
                      onClick={onOpenLibraryModal}
                      className="px-2 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <BookOpen className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                      <span>棋谱库</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {visibleRounds.map((r, idx) => {
            const isRedSelected = moveTree
              ? Boolean(r.redNode && moveTree.activeNodeId === r.redNode.id)
              : Boolean(
                  (isFutureMasked || !variationMoves) &&
                    r.redMove &&
                    currentPly === r.redMove.ply
                );
            const isBlackSelected = moveTree
              ? Boolean(r.blackNode && moveTree.activeNodeId === r.blackNode.id)
              : Boolean(
                  (isFutureMasked || !variationMoves) &&
                    r.blackMove &&
                    currentPly === r.blackMove.ply
                );

            const isRedOnActivePath =
              !moveTree || !r.redNode || activePathSet.has(r.redNode.id);
            const isBlackOnActivePath =
              !moveTree || !r.blackNode || activePathSet.has(r.blackNode.id);

            const hasRoundVariations =
              !isFutureMasked &&
              (r.redAltNodes.length > 0 || r.blackAltNodes.length > 0);

            return (
              <React.Fragment key={`round-${r.roundNumber}`}>
                <MoveRoundRow
                  roundNumber={r.roundNumber}
                  isOddRow={idx % 2 === 1}
                  redMove={r.redMove}
                  blackMove={r.blackMove}
                  redNodeId={r.redNode?.id}
                  blackNodeId={r.blackNode?.id}
                  redSiblingCount={isFutureMasked ? 0 : r.redAltNodes.length}
                  blackSiblingCount={isFutureMasked ? 0 : r.blackAltNodes.length}
                  isRedSelected={isRedSelected}
                  isBlackSelected={isBlackSelected}
                  isRedOnActivePath={isRedOnActivePath}
                  isBlackOnActivePath={isBlackOnActivePath}
                  maskDetails={isFutureMasked}
                  showEvalColumn={showEvalColumn}
                  activeRowRef={
                    isRedSelected || isBlackSelected ? activeRowRef : undefined
                  }
                  onSelectPly={onSelectPly}
                  onSelectNode={onSelectNode}
                  onMoveContextMenu={handleOpenMoveContextMenu}
                />

                {/* 主线回合内联文字批注摘录（默认收起以保持回合表紧凑，可在「更多 → 谱中展开批注」开启） */}
                {showInlineComments &&
                  !isFutureMasked &&
                  (r.redMove?.comment || r.blackMove?.comment) && (
                  <div className="px-3.5 py-1 bg-[var(--xq-bg-canvas)]/50 space-y-0.5 text-[11.5px] xq-text-secondary">
                    {r.redMove?.comment && (
                      <button
                        type="button"
                        onClick={() => {
                          if (onSelectNode && r.redNode) onSelectNode(r.redNode.id);
                          else onSelectPly(r.redMove!.ply, false);
                        }}
                        className="w-full text-left truncate hover:text-[var(--xq-text-primary)] cursor-pointer flex items-center gap-1.5"
                      >
                        <MessageSquare className="w-2.5 h-2.5 text-[var(--xq-accent-gold)] shrink-0" />
                        <span className="text-[var(--xq-accent-crimson)] font-medium shrink-0">
                          {r.redMove.notation}：
                        </span>
                        <span className="truncate">{r.redMove.comment}</span>
                      </button>
                    )}
                    {r.blackMove?.comment && (
                      <button
                        type="button"
                        onClick={() => {
                          if (onSelectNode && r.blackNode) onSelectNode(r.blackNode.id);
                          else onSelectPly(r.blackMove!.ply, false);
                        }}
                        className="w-full text-left truncate hover:text-[var(--xq-text-primary)] cursor-pointer flex items-center gap-1.5"
                      >
                        <MessageSquare className="w-2.5 h-2.5 text-[var(--xq-accent-gold)] shrink-0" />
                        <span className="xq-text-primary font-medium shrink-0">
                          {r.blackMove.notation}：
                        </span>
                        <span className="truncate">{r.blackMove.comment}</span>
                      </button>
                    )}
                  </div>
                )}

                {/* 紧贴当前主线回合下方：缩进嵌套变着树块（支持红方分叉、黑方分叉及无限层级子变） */}
                {moveTree && onSelectNode && hasRoundVariations && (
                  <div className="px-2.5 py-1.5 bg-[var(--xq-bg-canvas)]/75 space-y-1.5">
                    {r.redAltNodes.map((altNode, altIdx) => (
                      <VariationBranchBlock
                        key={altNode.id}
                        tree={moveTree}
                        branchStartNode={altNode}
                        branchIndex={altIdx + 1}
                        siblingCount={r.redAltNodes.length}
                        depth={0}
                        showInlineComments={showInlineComments}
                        activePathSet={activePathSet}
                        activeVarNodeRef={activeVarNodeRef}
                        collapsedIds={collapsedVarIds}
                        onToggleCollapse={handleToggleCollapseVar}
                        onSelectNode={onSelectNode}
                        onPromoteVariationNode={onPromoteVariationNode}
                        onReorderVariationNode={onReorderVariationNode}
                        onDeleteVariationNode={onDeleteVariationNode}
                        onMoveContextMenu={handleOpenMoveContextMenu}
                      />
                    ))}
                    {r.blackAltNodes.map((altNode, altIdx) => (
                      <VariationBranchBlock
                        key={altNode.id}
                        tree={moveTree}
                        branchStartNode={altNode}
                        branchIndex={altIdx + 1}
                        siblingCount={r.blackAltNodes.length}
                        depth={0}
                        showInlineComments={showInlineComments}
                        activePathSet={activePathSet}
                        activeVarNodeRef={activeVarNodeRef}
                        collapsedIds={collapsedVarIds}
                        onToggleCollapse={handleToggleCollapseVar}
                        onSelectNode={onSelectNode}
                        onPromoteVariationNode={onPromoteVariationNode}
                        onReorderVariationNode={onReorderVariationNode}
                        onDeleteVariationNode={onDeleteVariationNode}
                        onMoveContextMenu={handleOpenMoveContextMenu}
                      />
                    ))}
                  </div>
                )}
              </React.Fragment>
            );
          })}

          {/* 极简讲棋防剧透遮罩提示条（隐去后续着法、分值与画线；棋盘仍可自由试走） */}
          {isFutureMasked && (
            <div className="px-3.5 py-2.5 bg-[var(--xq-bg-elevated)]/85">
              <button
                type="button"
                onClick={onToggleLectureSpoilerMask}
                className="w-full px-3 py-2 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] hover:bg-[var(--xq-bg-hover)] transition-colors flex items-center justify-between gap-2 text-xs cursor-pointer"
              >
                <span className="flex items-center gap-1.5 xq-text-primary min-w-0 truncate">
                  <EyeOff className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                  <span className="truncate">
                    已开启讲棋防剧透 · 隐去后续
                    {hiddenStats.futurePliesCount > 0
                      ? ` ${hiddenStats.futurePliesCount} 手`
                      : '着法'}
                    与引擎分值 · 可在棋盘自由试走
                  </span>
                </span>
                <span className="text-[var(--xq-accent-gold)] font-medium whitespace-nowrap shrink-0">
                  按 G 或点此展开
                </span>
              </button>
            </div>
          )}
        </div>

        {/* 底部：当前手战术批注、随手保存画线标注状态与单步/开局总评原地编辑器 */}
        {(activeMoveRecord ||
          mainMoves.length > 0 ||
          isFutureMasked ||
          rootAnnotationsCount > 0 ||
          rootCommentText ||
          canSaveToLibrary ||
          editingNote) && (
        <div
          className={`px-3.5 ${
            editingNote ||
            isFutureMasked ||
            Boolean(activeMoveRecord?.comment) ||
            (!activeMoveRecord && Boolean(rootCommentText))
              ? 'py-2'
              : 'py-1.5'
          } border-t xq-border bg-[var(--xq-bg-canvas)] text-[0.8125rem] shrink-0 max-h-[42%] overflow-y-auto xq-scrollbar`}
        >
          {editingNote && !isFutureMasked && onUpdateMoveAnnotation && (activeMoveRecord || isAtRootNode) ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="font-serif-sc font-bold text-[0.8125rem]">
                    {activeMoveRecord
                      ? `批注第 ${activeMoveRecord.ply} 手 · ${activeMoveRecord.notation}${
                          isEditingVariation ? ' (变着)' : ''
                        }`
                      : '开局 / 残局总评（第 0 手）'}
                  </span>
                  {activeMoveRecord && (
                    <div className="flex items-center gap-1">
                      {MOVE_NAG_OPTIONS.map((opt) => {
                        const active = draftNag === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            title={opt.desc}
                            onClick={() => setDraftNag(active ? undefined : opt.id)}
                            className={`px-1.5 py-0.5 rounded font-mono-tabular text-xs cursor-pointer ${
                              active ? 'xq-btn-option-active' : 'xq-btn-option'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                <textarea
                  rows={3}
                  value={draftComment}
                  onChange={(e) => setDraftComment(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      handleSaveNote();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      handleCancelNote();
                    }
                  }}
                  placeholder={
                    activeMoveRecord
                      ? '输入本手战略意图、战术杀法或失误原因（Ctrl+Enter 保存，切手自动保存）…'
                      : '输入开局背景、残局题干要点或整体复盘总评（Ctrl+Enter 保存）…'
                  }
                  className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] text-xs xq-text-primary focus:outline-none focus:border-[var(--xq-accent-gold)] resize-y min-h-[3.5rem]"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={handleCancelNote}
                    className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveNote}
                    className="px-2.5 py-1 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <Check className="w-3 h-3" />
                    <span>保存批注</span>
                  </button>
                </div>
              </div>
          ) : activeMoveRecord ? (
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                    <span className="font-serif-sc font-bold text-[0.8125rem] whitespace-nowrap">
                      第 {activeMoveRecord.ply} 手 · {activeMoveRecord.notation}
                      {!isFutureMasked && activeMoveRecord.nag
                        ? ` ${activeMoveRecord.nag}`
                        : ''}
                    </span>
                    {!isFutureMasked && activeMoveRecord.quality && (
                      <span
                        className={`px-1 py-0.5 text-[11px] leading-none rounded border shrink-0 ${getQualityBadgeStyle(
                          activeMoveRecord.quality
                        )}`}
                      >
                        {activeMoveRecord.quality}
                      </span>
                    )}
                    {!isFutureMasked && isEditingVariation && (
                      <span className="px-1.5 py-0.2 rounded bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] font-mono-tabular text-[11px] shrink-0">
                        变着
                      </span>
                    )}
                    {!isFutureMasked && activeNodeAnnotationsCount > 0 && (
                      <span
                        title="右键画线与圆圈标注已自动绑定保存在当前着法节点（右键金 / Shift红 / Alt绿 / Alt+Shift蓝）"
                        className="px-1.5 py-0.2 rounded bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] font-mono-tabular text-[11px] flex items-center gap-0.5 shrink-0"
                      >
                        <Crosshair className="w-2.5 h-2.5" />
                        <span>{activeNodeAnnotationsCount}画线</span>
                      </span>
                    )}
                  </div>
                  {!isFutureMasked && onUpdateMoveAnnotation && (
                    <button
                      type="button"
                      onClick={beginEditingNote}
                      title="编辑当前手文字批注与棋评符号（右键盘面画线标圈将随节点自动保存）"
                      className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Pencil className="w-3 h-3 opacity-80" />
                      <span>
                        {activeMoveRecord.comment || activeMoveRecord.nag
                          ? '改批注'
                          : '加批注'}
                      </span>
                    </button>
                  )}
                </div>
                {!isFutureMasked &&
                  activeMoveRecord.bestAlternative &&
                  activeMoveRecord.bestAlternative !== activeMoveRecord.notation && (
                    <div className="text-xs text-[var(--xq-accent-jade)] font-medium">
                      推荐正着：{activeMoveRecord.bestAlternative}
                    </div>
                  )}
                {(isFutureMasked || activeMoveRecord.comment) && (
                  <p
                    onClick={() => {
                      if (isFutureMasked || !onUpdateMoveAnnotation) return;
                      beginEditingNote();
                    }}
                    className={`text-xs xq-text-secondary leading-relaxed whitespace-pre-wrap break-words ${
                      !isFutureMasked && onUpdateMoveAnnotation
                        ? 'cursor-pointer hover:text-[var(--xq-text-primary)]'
                        : ''
                    }`}
                  >
                    {isFutureMasked
                      ? '讲棋防剧透遮罩已开启 · 已隐去文字批注、推荐正着与画线标注（棋盘可自由试走与临时画线）。'
                      : activeMoveRecord.comment}
                  </p>
                )}
              </div>
          ) : (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                  <span className="font-serif-sc font-bold text-[0.8125rem] xq-text-primary">
                    第 0 手 · 初始局面
                  </span>
                  {!isFutureMasked && rootAnnotationsCount > 0 && (
                    <span
                      title="右键画线与圆圈标注已自动保存在开局局面（右键金 / Shift红 / Alt绿 / Alt+Shift蓝）"
                      className="px-1.5 py-0.2 rounded bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] font-mono-tabular text-[11px] flex items-center gap-0.5 shrink-0"
                    >
                      <Crosshair className="w-2.5 h-2.5" />
                      <span>已存 {rootAnnotationsCount} 处标注</span>
                    </span>
                  )}
                </div>
                {!isFutureMasked && isAtRootNode && onUpdateMoveAnnotation && (
                  <button
                    type="button"
                    onClick={beginEditingNote}
                    title="为开局或残局排局添加总评与题干说明"
                    className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Pencil className="w-3 h-3 opacity-80" />
                    <span>{rootCommentText ? '改总评' : '加总评'}</span>
                  </button>
                )}
              </div>
              {isFutureMasked ? (
                <p className="text-xs xq-text-muted leading-snug">
                  讲棋防剧透遮罩已开启 · 可直接在棋盘试走推演或右键临时画线
                </p>
              ) : rootCommentText ? (
                <p
                  onClick={() => {
                    if (isAtRootNode && onUpdateMoveAnnotation) beginEditingNote();
                  }}
                  className="text-xs xq-text-secondary leading-relaxed whitespace-pre-wrap break-words cursor-pointer hover:text-[var(--xq-text-primary)]"
                >
                  {rootCommentText}
                </p>
              ) : (
                <p className="text-xs xq-text-muted leading-snug">
                  开局整阵就绪 · 支持任意手分叉走子生成变着树，右键拖动画箭头/单击标圈随步自动保存
                </p>
              )}
            </div>
          )}
        </div>
        )}

        {/* 着法单元格右键上下文菜单（对标 ChessBase / Lichess / En Croissant） */}
        {moveCtxMenu && (() => {
          const ctxNode =
            moveTree && moveCtxMenu.nodeId ? moveTree.nodes[moveCtxMenu.nodeId] : undefined;
          const ctxHasChildren = Boolean(ctxNode && ctxNode.childrenIds.length > 0);
          const ctxPositionOverride = {
            pieces: moveCtxMenu.move.piecesSnapshot,
            turn: (moveCtxMenu.move.piece.camp === 'red' ? 'black' : 'red') as Camp,
          };
          return (
            <div
              ref={moveCtxMenuRef}
              role="menu"
              aria-label={`第 ${moveCtxMenu.move.ply} 手快捷操作`}
              style={{ left: `${moveCtxMenu.x}px`, top: `${moveCtxMenu.y}px` }}
              className="fixed z-50 w-44 p-1 rounded-lg border xq-border-strong bg-[var(--xq-bg-elevated)] shadow-2xl space-y-0.5 text-xs"
            >
              <div className="px-2 py-1 text-[11px] font-medium xq-text-muted border-b xq-border mb-0.5 truncate">
                第 {moveCtxMenu.move.ply} 手 · {moveCtxMenu.move.notation}
              </div>
              {onUpdateMoveAnnotation && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const info = moveCtxMenu;
                    setMoveCtxMenu(null);
                    beginEditingNoteFor(info.move, info.nodeId, info.isVariation);
                  }}
                  className="w-full px-2 py-1.5 rounded-md text-left flex items-center gap-2 hover:bg-[var(--xq-bg-hover)] xq-text-primary cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                  <span>
                    {moveCtxMenu.move.comment || moveCtxMenu.move.nag ? '修改批注' : '添加批注'}
                  </span>
                </button>
              )}
              {onPlayFromPosition && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoveCtxMenu(null);
                    onPlayFromPosition(ctxPositionOverride);
                  }}
                  className="w-full px-2 py-1.5 rounded-md text-left flex items-center gap-2 hover:bg-[var(--xq-bg-hover)] xq-text-primary cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 text-[var(--xq-accent-jade)] shrink-0" />
                  <span>从此步人机演练</span>
                </button>
              )}
              {onEditPosition && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoveCtxMenu(null);
                    onEditPosition(ctxPositionOverride);
                  }}
                  className="w-full px-2 py-1.5 rounded-md text-left flex items-center gap-2 hover:bg-[var(--xq-bg-hover)] xq-text-primary cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                  <span>以当前局面摆子</span>
                </button>
              )}
              {onCopyFen && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoveCtxMenu(null);
                    onCopyFen(ctxPositionOverride);
                  }}
                  className="w-full px-2 py-1.5 rounded-md text-left flex items-center gap-2 hover:bg-[var(--xq-bg-hover)] xq-text-primary cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                  <span>复制此步 FEN</span>
                </button>
              )}
              {moveCtxMenu.isVariation && moveCtxMenu.branchRootId && onPromoteVariationNode && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const targetId = moveCtxMenu.branchRootId!;
                    setMoveCtxMenu(null);
                    onPromoteVariationNode(targetId, true);
                  }}
                  className="w-full px-2 py-1.5 rounded-md text-left flex items-center gap-2 hover:bg-[var(--xq-bg-hover)] xq-text-primary cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                  <span>此分支升为主线</span>
                </button>
              )}
              {moveCtxMenu.isVariation && moveCtxMenu.branchRootId && onDeleteVariationNode && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const targetId = moveCtxMenu.branchRootId!;
                    setMoveCtxMenu(null);
                    onDeleteVariationNode(targetId);
                  }}
                  className="w-full px-2 py-1.5 rounded-md text-left flex items-center gap-2 hover:bg-[var(--xq-bg-hover)] text-[var(--xq-accent-crimson)] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  <span>删除此变着分支</span>
                </button>
              )}
              {ctxHasChildren && moveCtxMenu.nodeId && onTruncateAfterNode && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const targetId = moveCtxMenu.nodeId!;
                    setMoveCtxMenu(null);
                    onTruncateAfterNode(targetId);
                  }}
                  className="w-full px-2 py-1.5 rounded-md text-left flex items-center gap-2 hover:bg-[var(--xq-bg-hover)] text-[var(--xq-accent-crimson)] cursor-pointer"
                >
                  <Scissors className="w-3.5 h-3.5 shrink-0" />
                  <span>删此步之后着法</span>
                </button>
              )}
            </div>
          );
        })()}
      </div>
    );
  }
);
