import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  Cloud,
  CloudOff,
  Compass,
  CornerDownLeft,
  Eye,
  EyeOff,
  FolderTree,
  GitFork,
  HardDrive,
  RefreshCw,
  Search,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  Camp,
  CloudBookStatus,
  ExternalOpeningBookDataset,
  LibraryFolder,
  MoveRecord,
  MultiPVArrow,
  OpeningBookCategory,
  OpeningBookNode,
  OpeningMoveStat,
  OpeningPresetLine,
  OpeningSourceMode,
  Position,
} from '../types/xiangqi';
import { OPENING_PRESETS } from '../data/openingBook';
import { ThemeSelect } from './ThemeSelect';

interface OpeningBookPanelProps {
  turn: Camp;
  currentPly: number;
  activeMoves: MoveRecord[];
  matchedNode: OpeningBookNode | null;
  lastMatchedInfo: {
    ply: number;
    openingName: string;
    category: string;
    matchKeyword: string;
  } | null;
  matchedLibraryCount: number;
  activeMatchKeyword: string;
  isMirroredMatch?: boolean;
  positionHitsCount?: number;
  // P2 多源开局库扩展
  sourceMode?: OpeningSourceMode;
  onChangeSourceMode?: (mode: OpeningSourceMode) => void;
  privateTreeFolderId?: string;
  onChangePrivateTreeFolderId?: (folderId: string) => void;
  libraryFolders?: LibraryFolder[];
  personalTreeStats?: { nodeCount: number; sourceGamesCount: number };
  personalMatchedNode?: OpeningBookNode | null;
  isPersonalMirrored?: boolean;
  externalBooks?: ExternalOpeningBookDataset[];
  externalMatchedMoves?: OpeningMoveStat[];
  isExternalMirrored?: boolean;
  externalMatchedBookNames?: string[];
  onMountExternalBookFiles?: (files: File[]) => Promise<{ added: number; errors: string[] }>;
  onRemoveExternalBook?: (bookId: string) => void;
  cloudBookEnabled?: boolean;
  onEnableCloudBook?: () => void;
  cloudBookStatus?: CloudBookStatus;
  cloudBookMoves?: OpeningMoveStat[];
  cloudBookMessage?: string | null;
  onRefreshCloudBook?: () => void;
  onOpenSettingsModal?: () => void;
  // 交互回调
  onSelectOpeningMove: (from: Position, to: Position) => void;
  onHoverOpeningMove: (arrow: MultiPVArrow | null) => void;
  onJumpToPly: (ply: number) => void;
  onApplyOpeningPreset: (preset: OpeningPresetLine) => void;
  onOpenMatchingLibrary: (keyword: string) => void;
  onOpenPositionSearch?: () => void;
  masked?: boolean;
  onRevealMasked?: () => void;
}

type CategoryFilter = 'all' | Exclude<OpeningBookCategory, '初始布局'>;

export const OpeningBookPanel: React.FC<OpeningBookPanelProps> = React.memo(({
  turn,
  currentPly,
  activeMoves,
  matchedNode,
  lastMatchedInfo,
  matchedLibraryCount,
  activeMatchKeyword,
  isMirroredMatch = false,
  positionHitsCount = 0,
  sourceMode = 'builtin',
  onChangeSourceMode,
  privateTreeFolderId = 'all',
  onChangePrivateTreeFolderId,
  libraryFolders = [],
  personalTreeStats = { nodeCount: 0, sourceGamesCount: 0 },
  personalMatchedNode = null,
  isPersonalMirrored = false,
  externalBooks = [],
  externalMatchedMoves = [],
  isExternalMirrored = false,
  externalMatchedBookNames = [],
  onMountExternalBookFiles,
  onRemoveExternalBook,
  cloudBookEnabled = false,
  onEnableCloudBook,
  cloudBookStatus = 'disabled',
  cloudBookMoves = [],
  cloudBookMessage = null,
  onRefreshCloudBook,
  onOpenSettingsModal,
  onSelectOpeningMove,
  onHoverOpeningMove,
  onJumpToPly,
  onApplyOpeningPreset,
  onOpenMatchingLibrary,
  onOpenPositionSearch,
  masked = false,
  onRevealMasked,
}) => {
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [externalUploadNote, setExternalUploadNote] = useState<string | null>(null);

  const filteredPresets = useMemo(() => {
    if (categoryFilter === 'all') return OPENING_PRESETS;
    return OPENING_PRESETS.filter((p) => p.category === categoryFilter);
  }, [categoryFilter]);

  const visibleBreadcrumbs = useMemo(() => {
    const limit = Math.min(currentPly, activeMoves.length, 10);
    return activeMoves.slice(0, limit);
  }, [activeMoves, currentPly]);

  const personalFolderOptions = useMemo(() => {
    const base = [
      { value: 'all', label: '全库对局' },
      { value: 'favorite', label: '我的收藏' },
      { value: 'master', label: '现代名局' },
      { value: 'ancient', label: '古谱名局' },
      { value: 'user', label: '自存对局' },
    ];
    const custom = libraryFolders.map((f) => ({
      value: f.id,
      label: `专题：${f.name}`,
    }));
    return [...base, ...custom];
  }, [libraryFolders]);

  if (masked) {
    return (
      <div className="flex-1 overflow-y-auto xq-scrollbar p-4 flex flex-col justify-center items-center text-center space-y-3 text-[0.8125rem]">
        <div className="w-10 h-10 rounded-full border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-center text-[var(--xq-accent-gold)]">
          <EyeOff className="w-5 h-5" />
        </div>
        <div className="space-y-1 max-w-[19rem]">
          <div className="font-semibold text-[0.9375rem] xq-text-primary">
            已开启讲棋防剧透遮罩
          </div>
          <p className="text-xs xq-text-muted leading-relaxed">
            为避免剧透当前体系后续定式着法与胜率分布，已暂隐开局定式参考面板。
          </p>
        </div>
        {onRevealMasked && (
          <button
            type="button"
            onClick={onRevealMasked}
            className="px-3.5 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
            <span>展开谱面与定式参考 (G)</span>
          </button>
        )}
      </div>
    );
  }

  const getBadgeTextStyle = (badge?: string) => {
    switch (badge) {
      case '陷阱':
        return 'text-[var(--xq-accent-crimson)] font-semibold';
      case '激烈':
        return 'text-[var(--xq-accent-amber)] font-medium';
      case '主流':
        return 'text-[var(--xq-accent-jade)] font-medium';
      case '古谱':
        return 'text-[var(--xq-accent-gold)] font-medium';
      case '稳健':
      default:
        return 'xq-text-secondary';
    }
  };

  /**
   * 桌面不编造数据：
   * - `builtin`（内置定式树）：只展示着法、目标体系与定性徽章，不展示假频率/假胜率条；
   * - `personal`（私人聚合树）：展示真实对局统计的频次与红/和/黑三段胜率条；
   * - `external`（外挂 .bin/.obk）：展示权重占比%，仅文件自带胜率时画胜率条；
   * - `cloud`（chessdb 云库）：始终展示中文着法与真实 score；仅当返回真实 winrate 时画红/黑两段胜率条（无和棋分项就不画和段）。
   */
  const renderMoveStatList = (
    movesList: OpeningMoveStat[],
    emptyHint: string,
    mode: OpeningSourceMode
  ) => {
    if (movesList.length === 0) {
      return (
        <div className="p-4 text-center text-xs xq-text-muted leading-relaxed">
          {emptyHint}
        </div>
      );
    }
    const headerRightLabel =
      mode === 'builtin'
        ? '定式标签'
        : mode === 'cloud'
        ? '云库分值 / 胜率'
        : '频次 / 分布';

    return (
      <>
        <div className="px-3.5 py-1.5 bg-[var(--xq-bg-surface)] flex items-center justify-between text-xs xq-text-muted">
          <span>后续着法（悬停预览 · 点击走入分支）</span>
          <span className="font-mono-tabular">{headerRightLabel}</span>
        </div>

        {movesList.map((mv, idx) => {
          const isBuiltin = mode === 'builtin';
          const isCloud = mode === 'cloud';
          const showFreq = !isBuiltin && mv.frequencyPct > 0;
          const showWinrateBar = !isBuiltin && Boolean(mv.hasRealWinrate);
          const showTwoSegmentOnly = isCloud && mv.drawPct === 0;
          const hoverScoreText =
            isCloud && typeof mv.cloudScore === 'number'
              ? `${mv.cloudScore > 0 ? '+' : ''}${mv.cloudScore}`
              : showFreq
              ? `${mv.frequencyPct}%`
              : mv.badge || mv.notation;

          return (
            <button
              key={`${mv.from.row}-${mv.from.col}-${mv.to.row}-${mv.to.col}-${idx}`}
              type="button"
              onMouseEnter={() =>
                onHoverOpeningMove({
                  rank: idx + 1,
                  from: mv.from,
                  to: mv.to,
                  scoreText: hoverScoreText,
                  notation: mv.notation,
                  isGhostPreview: true,
                })
              }
              onMouseLeave={() => onHoverOpeningMove(null)}
              onClick={() => {
                onHoverOpeningMove(null);
                onSelectOpeningMove(mv.from, mv.to);
              }}
              className="w-full px-3.5 py-2 text-left hover:bg-[var(--xq-bg-hover)] transition-colors cursor-pointer space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`font-serif-sc font-bold text-sm shrink-0 ${
                      turn === 'red' ? 'text-[var(--xq-accent-crimson)]' : 'xq-text-primary'
                    }`}
                  >
                    {mv.notation}
                  </span>
                  <span className="text-[0.8125rem] xq-text-secondary truncate">
                    {mv.targetOpeningName}
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0 text-xs">
                  {mv.badge && (
                    <span className={getBadgeTextStyle(mv.badge)}>{mv.badge}</span>
                  )}
                  {showFreq && (
                    <span className="font-mono-tabular font-semibold xq-text-primary min-w-[2.4rem] text-right">
                      {mv.frequencyPct}%
                    </span>
                  )}
                  {isCloud && typeof mv.cloudScore === 'number' && !showFreq && (
                    <span className="font-mono-tabular font-semibold xq-text-primary min-w-[2.8rem] text-right">
                      {mv.cloudScore > 0 ? `+${mv.cloudScore}` : mv.cloudScore}
                    </span>
                  )}
                </div>
              </div>

              {showWinrateBar && (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex-1 min-w-[6rem] h-1.5 rounded-full overflow-hidden flex bg-[var(--xq-bg-canvas)] border border-[var(--xq-border-subtle)]">
                    <div
                      style={{ width: `${mv.redWinPct}%` }}
                      className="h-full bg-[var(--xq-eval-red)]"
                    />
                    {!showTwoSegmentOnly && (
                      <div
                        style={{ width: `${mv.drawPct}%` }}
                        className="h-full bg-[#7A756D]"
                      />
                    )}
                    <div
                      style={{ width: `${mv.blackWinPct}%` }}
                      className="h-full bg-[var(--xq-eval-black)]"
                    />
                  </div>
                  <span className="text-xs font-mono-tabular xq-text-muted shrink-0">
                    {showTwoSegmentOnly
                      ? `红${mv.redWinPct}% · 黑${mv.blackWinPct}%`
                      : `红${mv.redWinPct}% · 和${mv.drawPct}% · 黑${mv.blackWinPct}%`}
                  </span>
                </div>
              )}
            </button>
          );
        })}
      </>
    );
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden text-[0.8125rem]">
      {/* 顶部栏：实时识别摘要 + 以局搜谱 / 同开局名局联动 */}
      <div className="px-3.5 py-2 border-b xq-border bg-[var(--xq-bg-surface)] flex items-center justify-between gap-2 shrink-0">
        <span className="text-xs font-medium xq-text-secondary truncate">
          多源开局参考
        </span>
        <div className="flex items-center gap-3 shrink-0">
          {onOpenPositionSearch && (
            <button
              type="button"
              onClick={onOpenPositionSearch}
              className="text-xs text-[var(--xq-accent-jade)] hover:underline flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 font-mono-tabular"
              title="按当前盘面指纹检索棋谱库同形对局（含左右镜像同形）"
            >
              <Search className="w-3 h-3" />
              <span>搜同形局 ({positionHitsCount})</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenMatchingLibrary(activeMatchKeyword)}
            className="text-xs text-[var(--xq-accent-gold)] hover:underline flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 font-mono-tabular"
            title="前往棋谱库查阅同开局整局名局"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>同开局 ({matchedLibraryCount})</span>
          </button>
        </div>
      </div>

      {/* P2 数据源切换条：内置库 | 私人树 | 外挂库 | 云库 */}
      {onChangeSourceMode && (
        <div className="px-3.5 py-1.5 border-b xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between gap-2 shrink-0 flex-wrap">
          <div className="flex items-center gap-1 p-0.5 rounded-md bg-[var(--xq-bg-surface)] border xq-border text-xs">
            {(
              [
                { id: 'builtin', label: '内置库' },
                { id: 'personal', label: '私人树' },
                {
                  id: 'external',
                  label: externalBooks.length > 0 ? `外挂 (${externalBooks.length})` : '外挂库',
                },
                { id: 'cloud', label: cloudBookEnabled ? '云库 · 开' : '云库' },
              ] as const
            ).map((src) => (
              <button
                key={src.id}
                type="button"
                onClick={() => onChangeSourceMode(src.id)}
                className={`px-2 py-0.5 rounded cursor-pointer whitespace-nowrap transition-colors ${
                  sourceMode === src.id
                    ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                    : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                }`}
              >
                {src.label}
              </button>
            ))}
          </div>

          {sourceMode === 'personal' && onChangePrivateTreeFolderId && (
            <div className="w-[7.5rem] shrink-0">
              <ThemeSelect
                ariaLabel="选择聚合棋谱范围"
                value={privateTreeFolderId}
                onChange={onChangePrivateTreeFolderId}
                menuAlign="right"
                triggerClassName="px-2 py-1 text-xs"
                menuMinWidthClass="min-w-[8.5rem]"
                options={personalFolderOptions}
              />
            </div>
          )}
        </div>
      )}

      {/* 着法路径面包屑 */}
      {visibleBreadcrumbs.length > 0 && (
        <div className="px-3.5 py-1.5 border-b xq-border bg-[var(--xq-bg-canvas)] flex items-center gap-1 overflow-x-auto no-scrollbar text-xs shrink-0">
          <button
            type="button"
            onClick={() => onJumpToPly(0)}
            className={`px-1.5 py-0.5 rounded cursor-pointer whitespace-nowrap shrink-0 ${
              currentPly === 0
                ? 'text-[var(--xq-accent-gold)] font-semibold'
                : 'xq-text-muted hover:text-[var(--xq-text-primary)]'
            }`}
          >
            初始
          </button>
          {visibleBreadcrumbs.map((mv) => (
            <React.Fragment key={mv.ply}>
              <span className="xq-text-muted shrink-0">›</span>
              <button
                type="button"
                onClick={() => onJumpToPly(mv.ply)}
                className={`px-1.5 py-0.5 rounded font-serif-sc cursor-pointer whitespace-nowrap shrink-0 ${
                  currentPly === mv.ply
                    ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                    : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                }`}
              >
                {mv.ply}.{mv.notation}
              </button>
            </React.Fragment>
          ))}
        </div>
      )}

      {/* ==================== 视图 1：内置开局定式库 ==================== */}
      {sourceMode === 'builtin' && (
        <>
          <div className="px-3.5 py-2.5 border-b xq-border bg-[var(--xq-bg-canvas)]/70 space-y-1.5 shrink-0">
            {matchedNode ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="font-serif-sc font-bold text-[0.9375rem] xq-text-primary truncate">
                      {matchedNode.openingName}
                    </span>
                    {isMirroredMatch && (
                      <span className="text-xs text-[var(--xq-accent-gold)] font-medium whitespace-nowrap shrink-0">
                        · 镜像同形
                      </span>
                    )}
                  </div>
                  <span className="text-xs font-mono-tabular xq-text-muted shrink-0">
                    第 {matchedNode.plyDepth} 手定式
                  </span>
                </div>

                <div className="flex items-center gap-1.5 text-xs xq-text-secondary flex-wrap">
                  <span>{matchedNode.category}</span>
                  <span aria-hidden="true">·</span>
                  <span>轮到{turn === 'red' ? '红方' : '黑方'}</span>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => onOpenMatchingLibrary(matchedNode.matchKeyword)}
                    className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer"
                  >
                    查同局谱 ({matchedLibraryCount}) →
                  </button>
                </div>

                <p className="text-[0.8125rem] xq-text-muted leading-relaxed">
                  {matchedNode.comment}
                </p>
              </>
            ) : (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-sm xq-text-secondary font-semibold">
                    <Compass className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                    <span>当前局面已脱离标准开局定式</span>
                  </div>
                  <span className="text-xs font-mono-tabular xq-text-muted shrink-0">
                    第 {currentPly} 手
                  </span>
                </div>
                <p className="text-[0.8125rem] xq-text-muted leading-relaxed">
                  {lastMatchedInfo
                    ? `已步入自由中盘较量（本谱最后命中定式：${lastMatchedInfo.openingName} · 第 ${lastMatchedInfo.ply} 手）。`
                    : '当前盘面非标准开局或已超出预设开局深度，可回退定式节点或载入下方主流定式骨架。'}
                </p>
                {lastMatchedInfo && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={() => onJumpToPly(lastMatchedInfo.ply)}
                      className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <CornerDownLeft className="w-3 h-3 text-[var(--xq-accent-gold)]" />
                      <span>
                        退回「{lastMatchedInfo.openingName}」（第 {lastMatchedInfo.ply} 手）
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenMatchingLibrary(lastMatchedInfo.matchKeyword)}
                      className="text-xs text-[var(--xq-accent-gold)] hover:underline cursor-pointer whitespace-nowrap"
                    >
                      查棋谱库同体系 ({matchedLibraryCount}) →
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto xq-scrollbar divide-y divide-[var(--xq-border-subtle)]">
            {matchedNode && matchedNode.nextMoves.length > 0 ? (
              renderMoveStatList(matchedNode.nextMoves, '', 'builtin')
            ) : matchedNode ? (
              <div className="p-3.5 space-y-1.5 text-center">
                <div className="flex items-center justify-center gap-1.5 text-sm font-medium xq-text-secondary">
                  <GitFork className="w-4 h-4 text-[var(--xq-accent-gold)]" />
                  <span>已达当前定式末梢节点</span>
                </div>
                <p className="text-[0.8125rem] xq-text-muted leading-relaxed">
                  后续已全面转入中局争夺，可结合上方引擎推荐主变或查阅棋谱库同类实战继续深研。
                </p>
              </div>
            ) : null}

            {/* 经典开局定式骨架 */}
            <div className="p-3.5 space-y-2.5 bg-[var(--xq-bg-canvas)]/40">
              <div className="flex items-center justify-between text-[0.8125rem] font-medium xq-text-secondary">
                <span className="flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                  <span>经典开局定式骨架</span>
                </span>
                <span className="text-xs font-mono-tabular xq-text-muted">
                  {filteredPresets.length} / {OPENING_PRESETS.length} 套
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: '全部' },
                    { id: '中炮体系', label: '中炮' },
                    { id: '仙人指路', label: '仙人指路' },
                    { id: '飞相局', label: '飞相局' },
                    { id: '起马局', label: '起马局' },
                    { id: '过宫炮', label: '过宫炮' },
                    { id: '士角炮', label: '士角炮' },
                  ] as const
                ).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setCategoryFilter(cat.id)}
                    className={`px-2 py-0.5 rounded text-xs cursor-pointer whitespace-nowrap shrink-0 ${
                      categoryFilter === cat.id ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>

              <div className="space-y-1.5">
                {filteredPresets.map((preset) => (
                  <div
                    key={preset.id}
                    className="p-2.5 rounded-lg xq-btn-option flex items-center justify-between gap-2"
                  >
                    <button
                      type="button"
                      onClick={() => onApplyOpeningPreset(preset)}
                      className="flex-1 min-w-0 text-left cursor-pointer"
                    >
                      <div className="font-serif-sc font-semibold text-sm xq-text-primary truncate">
                        {preset.title}
                      </div>
                      <div className="text-xs xq-text-muted truncate mt-0.5 font-normal">
                        {preset.category} · {preset.difficulty} · {preset.moves.length} 手
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => onApplyOpeningPreset(preset)}
                      className="px-2.5 py-1 rounded text-xs xq-btn-secondary cursor-pointer whitespace-nowrap shrink-0"
                    >
                      载入复盘
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {/* ==================== 视图 2：私人专题开局聚合树 ==================== */}
      {sourceMode === 'personal' && (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          <div className="px-3.5 py-2.5 border-b xq-border bg-[var(--xq-bg-canvas)]/70 space-y-1 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-sm xq-text-primary flex items-center gap-1.5">
                <FolderTree className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                <span>
                  {personalMatchedNode
                    ? personalMatchedNode.openingName
                    : '个人棋谱开局聚合树'}
                </span>
                {personalMatchedNode && isPersonalMirrored && (
                  <span className="text-xs text-[var(--xq-accent-gold)] font-normal whitespace-nowrap">
                    · 镜像同形
                  </span>
                )}
              </span>
              <span className="text-xs font-mono-tabular xq-text-muted shrink-0">
                {personalTreeStats.sourceGamesCount} 局 · {personalTreeStats.nodeCount} 节点
              </span>
            </div>
            <p className="text-xs xq-text-muted leading-relaxed">
              {personalMatchedNode
                ? personalMatchedNode.comment
                : '当前专题棋谱在前 24 手变着树中暂未收录到此盘面；可切换上方汇总目录或将新对局存入专题后自动更新。'}
            </p>
          </div>
          <div className="flex-1 overflow-y-auto xq-scrollbar divide-y divide-[var(--xq-border-subtle)]">
            {personalMatchedNode
              ? renderMoveStatList(
                  personalMatchedNode.nextMoves,
                  '所选专题棋谱已行至该分支末梢。',
                  'personal'
                )
              : renderMoveStatList([], '暂无匹配的私人专题后续着法。', 'personal')}
          </div>
        </div>
      )}

      {/* ==================== 视图 3：本地外挂开局库 (.bin / .obk) ==================== */}
      {sourceMode === 'external' && (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          <div className="px-3.5 py-2.5 border-b xq-border bg-[var(--xq-bg-canvas)]/70 space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="font-semibold text-sm xq-text-primary flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                <span>本地外挂开局库 (.bin / .obk)</span>
                {externalMatchedMoves.length > 0 && isExternalMirrored && (
                  <span className="text-xs text-[var(--xq-accent-gold)] font-normal whitespace-nowrap">
                    · 镜像命中
                  </span>
                )}
              </span>
              {onMountExternalBookFiles && (
                <label className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap">
                  <Upload className="w-3 h-3 text-[var(--xq-accent-gold)]" />
                  <span>挂载 .bin / .obk</span>
                  <input
                    type="file"
                    multiple
                    accept=".bin,.obk"
                    className="hidden"
                    onChange={async (e) => {
                      const files = e.target.files ? Array.from(e.target.files) : [];
                      e.target.value = '';
                      if (files.length === 0) return;
                      const res = await onMountExternalBookFiles(files);
                      if (res.errors.length > 0) {
                        setExternalUploadNote(res.errors[0]);
                      } else {
                        setExternalUploadNote(`已成功挂载 ${res.added} 份本地开局库`);
                      }
                    }}
                  />
                </label>
              )}
            </div>

            {externalUploadNote && (
              <div className="text-xs text-[var(--xq-accent-gold)] leading-relaxed">
                {externalUploadNote}
              </div>
            )}

            {externalBooks.length > 0 && (
              <div className="space-y-1 text-xs">
                {externalBooks.map((bk) => (
                  <div
                    key={bk.id}
                    className="px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] flex items-center justify-between gap-2"
                  >
                    <span className="truncate font-mono-tabular">
                      {bk.fileName} · {bk.entryCount} 条着法
                    </span>
                    {onRemoveExternalBook && (
                      <button
                        type="button"
                        onClick={() => onRemoveExternalBook(bk.id)}
                        className="text-xs xq-text-muted hover:text-[var(--xq-accent-crimson)] cursor-pointer whitespace-nowrap"
                      >
                        卸载
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto xq-scrollbar divide-y divide-[var(--xq-border-subtle)]">
            {externalBooks.length === 0 ? (
              <div className="p-4 text-center space-y-2 text-xs xq-text-muted">
                <p className="leading-relaxed">
                  支持挂载本地 Polyglot `.bin` 或未加密兵河 `.obk` 开局库，完全在本地离线解析与 Zobrist 查库（绝不捆绑三方版权文件）。
                </p>
              </div>
            ) : (
              renderMoveStatList(
                externalMatchedMoves,
                externalMatchedBookNames.length > 0
                  ? '外挂库返回招法与当前规则冲突。'
                  : '当前已挂载的外挂开局库未收录此盘面 Zobrist 指纹（支持左右镜像自动检出）。',
                'external'
              )
            )}
          </div>
        </div>
      )}

      {/* ==================== 视图 4：可选云库查询（默认关闭） ==================== */}
      {sourceMode === 'cloud' && (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          <div className="px-3.5 py-2.5 border-b xq-border bg-[var(--xq-bg-canvas)]/70 space-y-1.5 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-sm xq-text-primary flex items-center gap-1.5">
                {cloudBookEnabled ? (
                  <Cloud className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
                ) : (
                  <CloudOff className="w-3.5 h-3.5 xq-text-muted" />
                )}
                <span>公开云库只读参考</span>
              </span>
              {cloudBookEnabled && onRefreshCloudBook && (
                <button
                  type="button"
                  onClick={onRefreshCloudBook}
                  disabled={cloudBookStatus === 'loading'}
                  className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${cloudBookStatus === 'loading' ? 'animate-spin' : ''}`}
                  />
                  <span>{cloudBookStatus === 'loading' ? '查询中…' : '刷新'}</span>
                </button>
              )}
            </div>
            <p className="text-xs xq-text-muted leading-relaxed">
              {cloudBookMessage ||
                (cloudBookEnabled
                  ? '已开启按需云库查询，断网时自动降级回本地库。'
                  : '为保护隐私与离线稳定性，公开云库默认关闭（断网下本地内置库、私人树与外挂库 100% 可用）。')}
            </p>
          </div>

          <div className="flex-1 overflow-y-auto xq-scrollbar divide-y divide-[var(--xq-border-subtle)]">
            {!cloudBookEnabled ? (
              <div className="p-5 flex flex-col items-center justify-center text-center space-y-3 text-xs">
                <p className="xq-text-secondary leading-relaxed max-w-[18rem]">
                  开启后仅在您停留在「云库」参考面板时发送当前局面 FEN 进行只读查询。
                </p>
                <div className="flex items-center gap-2 flex-wrap justify-center">
                  {onEnableCloudBook && (
                    <button
                      type="button"
                      onClick={onEnableCloudBook}
                      className="px-3 py-1.5 rounded-md xq-btn-primary cursor-pointer whitespace-nowrap"
                    >
                      开启公开云库查询
                    </button>
                  )}
                  {onOpenSettingsModal && (
                    <button
                      type="button"
                      onClick={onOpenSettingsModal}
                      className="px-3 py-1.5 rounded-md xq-btn-secondary cursor-pointer whitespace-nowrap"
                    >
                      前往设置配置端点
                    </button>
                  )}
                </div>
              </div>
            ) : cloudBookStatus === 'loading' ? (
              <div className="p-6 text-center text-xs xq-text-muted">
                正在向云库请求当前局面的推荐着法与分值…
              </div>
            ) : (
              renderMoveStatList(
                cloudBookMoves,
                cloudBookMessage || '云库暂未返回当前局面招法。',
                'cloud'
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
});
