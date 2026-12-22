import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  BookmarkPlus,
  BookMarked,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Eye,
  EyeOff,
  FlipHorizontal2,
  GitBranch,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Share2,
  Sparkles,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { MOVE_NAG_OPTIONS } from '../constants/xiangqiConstants';
import type { LinkUiState } from '../types/link';
import {
  GameMetadata,
  MoveNag,
  MoveQuality,
  MoveRecord,
  MoveTreeNode,
  MoveTreeState,
} from '../types/xiangqi';
import {
  countHiddenFuturePliesAndBranches,
  countTreeVariations,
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
  onAnalyzeThisGame?: () => void;
  hasCompletedReview?: boolean;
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
  }) => {
    const redHasDrawings = !maskDetails && hasNonEmptyAnnotations(redMove?.annotations);
    const blackHasDrawings = !maskDetails && hasNonEmptyAnnotations(blackMove?.annotations);

    return (
      <div
        ref={isRedSelected || isBlackSelected ? activeRowRef : undefined}
        className={`grid grid-cols-12 items-center px-2 ${
          isOddRow ? 'bg-[var(--xq-bg-canvas)]/45' : ''
        }`}
      >
        {/* 回合序号 */}
        <div className="col-span-2 py-1 text-center font-mono-tabular text-xs xq-text-muted">
          {roundNumber}.
        </div>

        {/* 红方着法单元格 */}
        <div className="col-span-5">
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
              className={`w-full px-2 py-1 rounded-md text-left flex items-center justify-between gap-1 transition-colors cursor-pointer ${
                isRedSelected
                  ? 'bg-[var(--xq-bg-active)] ring-1 ring-inset ring-[var(--xq-accent-gold)]'
                  : isRedOnActivePath
                  ? 'hover:bg-[var(--xq-bg-hover)]'
                  : 'opacity-75 hover:opacity-100 hover:bg-[var(--xq-bg-hover)]'
              }`}
            >
              <span className="font-semibold text-[0.875rem] tracking-tight text-[var(--xq-accent-crimson)] whitespace-nowrap flex items-center gap-0.5 min-w-0">
                <span className="truncate">{redMove.notation}</span>
                {!maskDetails && redMove.nag && (
                  <span className="font-mono-tabular text-xs font-bold text-[var(--xq-accent-gold)] shrink-0">
                    {redMove.nag}
                  </span>
                )}
                {!maskDetails && redSiblingCount > 0 && (
                  <span
                    title={`此处含 ${redSiblingCount} 条分支变着`}
                    className="ml-0.5 px-1 py-0.2 rounded bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] font-mono-tabular text-[10px] leading-tight shrink-0"
                  >
                    +{redSiblingCount}变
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
                  {!maskDetails && redMove.quality && (
                    <span
                      className={`px-1 py-0.5 text-xs leading-none rounded border ${getQualityBadgeStyle(
                        redMove.quality
                      )}`}
                    >
                      {redMove.quality}
                    </span>
                  )}
                  <span className="font-mono-tabular text-xs xq-text-secondary min-w-[2.4rem] text-right">
                    {maskDetails
                      ? '?'
                      : typeof redMove.evalScore !== 'number'
                      ? '—'
                      : redMove.evalScore >= 0
                      ? `+${redMove.evalScore.toFixed(1)}`
                      : redMove.evalScore.toFixed(1)}
                  </span>
                </div>
              )}
            </button>
          )}
        </div>

        {/* 黑方着法单元格 */}
        <div className="col-span-5">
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
              className={`w-full px-2 py-1 rounded-md text-left flex items-center justify-between gap-1 transition-colors cursor-pointer ${
                isBlackSelected
                  ? 'bg-[var(--xq-bg-active)] ring-1 ring-inset ring-[var(--xq-accent-gold)]'
                  : isBlackOnActivePath
                  ? 'hover:bg-[var(--xq-bg-hover)]'
                  : 'opacity-75 hover:opacity-100 hover:bg-[var(--xq-bg-hover)]'
              }`}
            >
              <span className="font-semibold text-[0.875rem] tracking-tight xq-text-primary whitespace-nowrap flex items-center gap-0.5 min-w-0">
                <span className="truncate">{blackMove.notation}</span>
                {!maskDetails && blackMove.nag && (
                  <span className="font-mono-tabular text-xs font-bold text-[var(--xq-accent-gold)] shrink-0">
                    {blackMove.nag}
                  </span>
                )}
                {!maskDetails && blackSiblingCount > 0 && (
                  <span
                    title={`此处含 ${blackSiblingCount} 条分支变着`}
                    className="ml-0.5 px-1 py-0.2 rounded bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] font-mono-tabular text-[10px] leading-tight shrink-0"
                  >
                    +{blackSiblingCount}变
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
                  {!maskDetails && blackMove.quality && (
                    <span
                      className={`px-1 py-0.5 text-xs leading-none rounded border ${getQualityBadgeStyle(
                        blackMove.quality
                      )}`}
                    >
                      {blackMove.quality}
                    </span>
                  )}
                  <span className="font-mono-tabular text-xs xq-text-secondary min-w-[2.4rem] text-right">
                    {maskDetails
                      ? '?'
                      : typeof blackMove.evalScore !== 'number'
                      ? '—'
                      : blackMove.evalScore >= 0
                      ? `+${blackMove.evalScore.toFixed(1)}`
                      : blackMove.evalScore.toFixed(1)}
                  </span>
                </div>
              )}
            </button>
          ) : (
            <div className="px-2 py-1 text-xs xq-text-muted">—</div>
          )}
        </div>
      </div>
    );
  }
);

interface VariationBranchBlockProps {
  tree: MoveTreeState;
  branchStartNode: MoveTreeNode;
  branchIndex: number; // 1 = A变, 2 = B变...
  depth: number;
  activePathSet: Set<string>;
  collapsedIds: Set<string>;
  onToggleCollapse: (nodeId: string) => void;
  onSelectNode: (nodeId: string) => void;
  onPromoteVariationNode?: (nodeId: string, toGlobalMainline?: boolean) => void;
  onReorderVariationNode?: (nodeId: string, delta: -1 | 1) => void;
  onDeleteVariationNode?: (nodeId: string) => void;
}

const VariationBranchBlock: React.FC<VariationBranchBlockProps> = React.memo(
  ({
    tree,
    branchStartNode,
    branchIndex,
    depth,
    activePathSet,
    collapsedIds,
    onToggleCollapse,
    onSelectNode,
    onPromoteVariationNode,
    onReorderVariationNode,
    onDeleteVariationNode,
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
    const branchCode =
      depth === 0
        ? `${String.fromCharCode(64 + branchIndex)}变`
        : `子变${branchIndex}`;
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

            <div className="flex items-center gap-1 shrink-0">
              {branchIndex > 1 && onReorderVariationNode && (
                <button
                  type="button"
                  onClick={() => onReorderVariationNode(branchStartNode.id, -1)}
                  title="上移此变例优先级"
                  className="px-1.5 py-0.5 rounded xq-btn-secondary text-[11px] flex items-center gap-0.5 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <ArrowUp className="w-2.5 h-2.5" />
                  <span>上移</span>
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
                  className="px-1.5 py-0.5 rounded xq-btn-secondary text-[11px] flex items-center gap-0.5 cursor-pointer whitespace-nowrap shrink-0 hover:text-[var(--xq-accent-gold)]"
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
                  className="p-0.5 rounded xq-btn-secondary text-[11px] hover:text-[var(--xq-accent-crimson)] cursor-pointer shrink-0"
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
                      type="button"
                      onClick={() => onSelectNode(node.id)}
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

              {/* 若当前分支中某步自身有简短批注，内联显示首条重点批注预览 */}
              {spineNodes.some((n) => n.move?.comment) && (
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
                      depth={depth + 1}
                      activePathSet={activePathSet}
                      collapsedIds={collapsedIds}
                      onToggleCollapse={onToggleCollapse}
                      onSelectNode={onSelectNode}
                      onPromoteVariationNode={onPromoteVariationNode}
                      onReorderVariationNode={onReorderVariationNode}
                      onDeleteVariationNode={onDeleteVariationNode}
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
    onPromoteVariationToMain,
    onDiscardVariation,
    onReturnToMainline,
    onOpenGameInfo,
    onUpdateMoveAnnotation,
    onToggleFavorite,
    onSaveToLibrary,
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
    onAnalyzeThisGame,
    hasCompletedReview = false,
  }) => {
    const [savedNotice, setSavedNotice] = useState(false);
    const [moreMenuOpen, setMoreMenuOpen] = useState(false);
    const moreMenuRef = useRef<HTMLDivElement | null>(null);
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
    const savedNoticeTimerRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (savedNoticeTimerRef.current !== null) {
          window.clearTimeout(savedNoticeTimerRef.current);
        }
      };
    }, []);

    const handleToggleCollapseVar = (nodeId: string) => {
      setCollapsedVarIds((prev) => {
        const next = new Set(prev);
        if (next.has(nodeId)) next.delete(nodeId);
        else next.add(nodeId);
        return next;
      });
    };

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

    useEffect(() => {
      activeRowRef.current?.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    }, [currentPly, moveTree?.activeNodeId]);

    useEffect(() => {
      setEditingNote(false);
      setDraftNag(activeMoveRecord?.nag);
      setDraftComment(activeMoveRecord?.comment || '');
    }, [
      currentPly,
      moveTree?.activeNodeId,
      activeMoveRecord?.nag,
      activeMoveRecord?.comment,
    ]);

    const handleSaveNote = () => {
      if (!activeMoveRecord || !onUpdateMoveAnnotation) return;
      onUpdateMoveAnnotation(
        activeMoveRecord.ply,
        isEditingVariation,
        draftNag,
        draftComment.trim(),
        activeNode?.id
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
      () => mainMoves.some((m) => typeof m.evalScore === 'number' || Boolean(m.quality)),
      [mainMoves],
    );
    const showEvalColumn = hasAnyEvalOrQuality || isFutureMasked;
    const displayOpeningLabel =
      metadata.opening && !/^导入\s*(PGN|FEN|XQF)/i.test(metadata.opening.trim())
        ? metadata.opening.trim()
        : '';

    return (
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {/* 对局信息条：红方 vs 黑方 · 讲棋遮罩 · 存局 · 收藏 · 分享 */}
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
            {totalVariationCount > 0 && !isFutureMasked && (
              <span
                title={`本局棋谱树共包含 ${totalVariationCount} 条分支变着`}
                className="text-[var(--xq-accent-gold)] font-mono-tabular text-xs flex items-center gap-0.5 shrink-0"
              >
                <GitBranch className="w-3 h-3" />
                <span>{totalVariationCount}变</span>
              </span>
            )}
            <Pencil
              className="w-3 h-3 shrink-0 xq-text-muted opacity-70 group-hover:opacity-100 group-hover:text-[var(--xq-accent-gold)] transition-all"
              aria-hidden="true"
            />
          </button>

          <div className="flex items-center gap-1 shrink-0">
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
                </div>
              )}
            </div>
          </div>
        </div>


        {/* 分叉点快捷切变条（当当前手存在兄弟变着或下一步存在分叉时展示，支持 ↑/↓ 键切变；若处于遮罩中则不剧透分支） */}
        {siblingContext && onSelectNode && !isFutureMasked && (
          <div className="px-3 py-1.5 border-b border-[var(--xq-accent-gold)]/40 bg-[var(--xq-bg-canvas)] flex flex-wrap items-center justify-between gap-1.5 text-xs shrink-0">
              <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                <span className="text-[var(--xq-accent-gold)] font-medium flex items-center gap-1 whitespace-nowrap shrink-0">
                  <GitBranch className="w-3 h-3" />
                  <span>
                    {siblingContext.mode === 'self'
                      ? `第 ${siblingContext.forkPly} 手切变`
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
              <span className="font-mono-tabular text-[11px] xq-text-muted whitespace-nowrap shrink-0">
                ↑/↓ 切变
              </span>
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

        {/* 棋谱表头（有棋谱或变着时展示） */}
        {(rounds.length > 0 || totalVariationCount > 0) && (
          <div className="grid grid-cols-12 items-center px-3 py-1 border-b xq-border bg-[var(--xq-bg-canvas)] text-xs font-medium xq-text-muted shrink-0">
            <div className="col-span-2 text-center">回合</div>
            <div className="col-span-5 px-2 flex items-center justify-between">
              <span>红方着法</span>
              {showEvalColumn && <span>评估</span>}
            </div>
            <div className="col-span-5 px-2 flex items-center justify-between">
              <span>黑方着法</span>
              {showEvalColumn && <span>评估</span>}
            </div>
          </div>
        )}

        {/* 双栏回合制主线表格 + 分叉处缩进嵌套变着树块 */}
        <div className="flex-1 min-h-[5.5rem] overflow-y-auto xq-scrollbar divide-y divide-[var(--xq-border-subtle)] text-[0.8125rem]">
          {/* 0. 初始阵列行（有棋谱或变着时展示，空局直接进入起步引导） */}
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
              className={`w-full px-3.5 py-1.5 text-left flex items-center justify-between transition-colors cursor-pointer ${
                currentPly === 0
                  ? 'bg-[var(--xq-bg-active)] font-semibold text-[var(--xq-accent-gold)]'
                  : 'hover:bg-[var(--xq-bg-hover)] xq-text-secondary'
              }`}
            >
              <span className="flex items-center gap-1.5">
                <span>0. 初始棋盘（32子标准开局）</span>
                {rootAnnotationsCount > 0 && !isFutureMasked && (
                  <span className="text-[var(--xq-accent-jade)] font-mono-tabular text-[11px] flex items-center gap-0.5">
                    <Crosshair className="w-2.5 h-2.5" />
                    <span>{rootAnnotationsCount}标注</span>
                  </span>
                )}
              </span>
              <span className="font-mono-tabular text-xs xq-text-muted">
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
                  直接在左侧棋盘走子，或回退到任意手走新着自动创建 A变 / B变 多分支变着树；右键画线标圈随步自动保存。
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
                />

                {/* 紧贴当前主线回合下方：缩进嵌套变着树块（支持红方分叉、黑方分叉及无限层级子变） */}
                {moveTree && onSelectNode && hasRoundVariations && (
                  <div className="px-2.5 py-1.5 bg-[var(--xq-bg-canvas)]/75 space-y-1.5">
                    {r.redAltNodes.map((altNode, altIdx) => (
                      <VariationBranchBlock
                        key={altNode.id}
                        tree={moveTree}
                        branchStartNode={altNode}
                        branchIndex={altIdx + 1}
                        depth={0}
                        activePathSet={activePathSet}
                        collapsedIds={collapsedVarIds}
                        onToggleCollapse={handleToggleCollapseVar}
                        onSelectNode={onSelectNode}
                        onPromoteVariationNode={onPromoteVariationNode}
                        onReorderVariationNode={onReorderVariationNode}
                        onDeleteVariationNode={onDeleteVariationNode}
                      />
                    ))}
                    {r.blackAltNodes.map((altNode, altIdx) => (
                      <VariationBranchBlock
                        key={altNode.id}
                        tree={moveTree}
                        branchStartNode={altNode}
                        branchIndex={altIdx + 1}
                        depth={0}
                        activePathSet={activePathSet}
                        collapsedIds={collapsedVarIds}
                        onToggleCollapse={handleToggleCollapseVar}
                        onSelectNode={onSelectNode}
                        onPromoteVariationNode={onPromoteVariationNode}
                        onReorderVariationNode={onReorderVariationNode}
                        onDeleteVariationNode={onDeleteVariationNode}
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

        {/* 底部：当前手战术批注、随手保存画线标注状态与单步棋评原地编辑器（空盘引导态下省略重复提示） */}
        {(activeMoveRecord || mainMoves.length > 0 || isFutureMasked || rootAnnotationsCount > 0) && (
        <div className="px-3.5 py-2 border-t xq-border bg-[var(--xq-bg-canvas)] text-[0.8125rem] shrink-0 max-h-[42%] overflow-y-auto xq-scrollbar">
          {activeMoveRecord ? (
            editingNote && !isFutureMasked && onUpdateMoveAnnotation ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="font-serif-sc font-bold text-[0.8125rem]">
                    批注第 {activeMoveRecord.ply} 手 · {activeMoveRecord.notation}
                    {isEditingVariation ? ' (变着)' : ''}
                  </span>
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
                </div>
                <textarea
                  rows={2}
                  value={draftComment}
                  onChange={(e) => setDraftComment(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      handleSaveNote();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setEditingNote(false);
                    }
                  }}
                  placeholder="输入本手战略意图、战术杀法或失误原因（Ctrl+Enter 保存）…"
                  className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] text-xs xq-text-primary focus:outline-none focus:border-[var(--xq-accent-gold)] resize-none"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setDraftNag(activeMoveRecord.nag);
                      setDraftComment(activeMoveRecord.comment || '');
                      setEditingNote(false);
                    }}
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
            ) : (
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                    <span className="font-serif-sc font-bold text-[0.8125rem]">
                      第 {activeMoveRecord.ply} 手 · {activeMoveRecord.notation}
                      {!isFutureMasked && activeMoveRecord.nag
                        ? ` ${activeMoveRecord.nag}`
                        : ''}
                    </span>
                    {!isFutureMasked && isEditingVariation && (
                      <span className="px-1.5 py-0.2 rounded bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] font-mono-tabular text-[11px]">
                        变着节点
                      </span>
                    )}
                    {!isFutureMasked && activeNodeAnnotationsCount > 0 && (
                      <span
                        title="右键画线与圆圈标注已自动绑定保存在当前着法节点"
                        className="px-1.5 py-0.2 rounded bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] font-mono-tabular text-[11px] flex items-center gap-0.5"
                      >
                        <Crosshair className="w-2.5 h-2.5" />
                        <span>已存 {activeNodeAnnotationsCount} 处画线</span>
                      </span>
                    )}
                    {!isFutureMasked && activeMoveRecord.bestAlternative && (
                      <span className="text-xs text-[var(--xq-accent-jade)] font-medium truncate">
                        推荐正着：{activeMoveRecord.bestAlternative}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {!isFutureMasked && onAnalyzeThisGame && mainMoves.length >= 6 && !hasCompletedReview && (
                      <button
                        type="button"
                        onClick={onAnalyzeThisGame}
                        title="对当前全盘执行引擎复盘，生成精准度、走势图与关键失误报告"
                        className="px-2 py-0.5 rounded xq-btn-option-active text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Sparkles className="w-3 h-3" />
                        <span>整局复盘</span>
                      </button>
                    )}
                    {!isFutureMasked && onUpdateMoveAnnotation && (
                      <button
                        type="button"
                        onClick={() => {
                          setDraftNag(activeMoveRecord.nag);
                          setDraftComment(activeMoveRecord.comment || '');
                          setEditingNote(true);
                        }}
                        title="编辑当前手文字批注与棋评符号（右键盘面画线标圈将随节点自动保存）"
                        className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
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
                </div>
                {(isFutureMasked || activeMoveRecord.comment) && (
                  <p
                    onClick={() => {
                      if (isFutureMasked || !onUpdateMoveAnnotation) return;
                      setDraftNag(activeMoveRecord.nag);
                      setDraftComment(activeMoveRecord.comment || '');
                      setEditingNote(true);
                    }}
                    className={`text-xs xq-text-secondary leading-snug line-clamp-2 ${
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
            )
          ) : (
            <div className="flex items-center justify-between gap-2 text-xs xq-text-muted">
              <span>
                {isFutureMasked
                  ? '讲棋防剧透遮罩已开启 · 可直接在棋盘试走推演或右键临时画线'
                  : '开局整阵就绪 · 支持任意手分叉走子生成变着树，右键拖动画箭头/单击标圈随步自动保存'}
              </span>
              {!isFutureMasked && rootAnnotationsCount > 0 && (
                <span className="font-mono-tabular text-[11px] text-[var(--xq-accent-jade)] shrink-0">
                  已存 {rootAnnotationsCount} 处开局标注
                </span>
              )}
            </div>
          )}
        </div>
        )}
      </div>
    );
  }
);
