import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  Compass,
  CornerDownLeft,
  Eye,
  EyeOff,
  FolderTree,
  GitFork,
  HardDrive,
  Search,
  Sparkles,
  Upload,
  X,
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
  // 多源开局库扩展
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
  cloudBookChannel?: 'locked' | 'free' | 'pro';
  onEnableCloudBook?: () => void;
  onOpenAccount?: () => void;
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

function getBadgeChipStyle(badge?: string): string {
  switch (badge) {
    case '陷阱':
      return 'text-[var(--xq-accent-crimson)] border-[var(--xq-accent-crimson)]/35 bg-[var(--xq-accent-crimson)]/10 font-medium';
    case '激烈':
      return 'text-[var(--xq-accent-amber)] border-[var(--xq-accent-amber)]/35 bg-[var(--xq-accent-amber)]/10 font-medium';
    case '主流':
      return 'text-[var(--xq-accent-jade)] border-[var(--xq-accent-jade)]/35 bg-[var(--xq-accent-jade)]/10 font-medium';
    case '古谱':
      return 'text-[var(--xq-accent-gold)] border-[var(--xq-accent-gold)]/35 bg-[var(--xq-accent-gold)]/10 font-medium';
    case '稳健':
    default:
      return 'xq-text-secondary border-[var(--xq-border-subtle)] bg-[var(--xq-bg-canvas)]/70';
  }
}

export const OpeningBookPanel: React.FC<OpeningBookPanelProps> = React.memo(({
  turn,
  currentPly,
  activeMoves: _activeMoves,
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
  cloudBookEnabled: _cloudBookEnabled = false,
  cloudBookChannel: _cloudBookChannel,
  onEnableCloudBook: _onEnableCloudBook,
  onOpenAccount: _onOpenAccount,
  cloudBookStatus: _cloudBookStatus = 'disabled',
  cloudBookMoves: _cloudBookMoves = [],
  cloudBookMessage: _cloudBookMessage = null,
  onRefreshCloudBook: _onRefreshCloudBook,
  onOpenSettingsModal: _onOpenSettingsModal,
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
  const [presetsExpanded, setPresetsExpanded] = useState<boolean>(() => currentPly === 0);

  useEffect(() => {
    setPresetsExpanded(currentPly === 0);
  }, [currentPly === 0]);

  useEffect(() => {
    return () => {
      onHoverOpeningMove(null);
    };
  }, [onHoverOpeningMove]);

  const effectiveSourceMode: OpeningSourceMode =
    sourceMode === 'cloud' || (sourceMode === 'external' && externalBooks.length === 0)
      ? 'builtin'
      : sourceMode;

  useEffect(() => {
    if (effectiveSourceMode !== sourceMode && onChangeSourceMode) {
      onChangeSourceMode('builtin');
    }
  }, [effectiveSourceMode, sourceMode, onChangeSourceMode]);

  const filteredPresets = useMemo(() => {
    if (categoryFilter === 'all') return OPENING_PRESETS;
    return OPENING_PRESETS.filter((p) => p.category === categoryFilter);
  }, [categoryFilter]);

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

  const handleUploadExternalBooks = async (files: File[]) => {
    if (!onMountExternalBookFiles || files.length === 0) return;
    const res = await onMountExternalBookFiles(files);
    if (res.errors.length > 0) {
      setExternalUploadNote(res.errors[0]);
    } else if (res.added > 0) {
      setExternalUploadNote(`已挂载 ${res.added} 份本地开局库`);
      onChangeSourceMode?.('external');
    }
  };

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

  /**
   * 桌面不编造数据：
   * - `builtin`（内置定式树）：着法 + 目标体系 + 风格微章，不伪造频次与胜率；
   * - `personal`（我的谱库）：真实统计占比与红/和/黑三段胜率条；
   * - `external`（外挂 .bin/.obk）：权重占比，仅文件自带胜率时画胜率条。
   */
  const renderMoveStatList = (
    movesList: OpeningMoveStat[],
    emptyHint: string,
    mode: OpeningSourceMode,
  ) => {
    if (movesList.length === 0) {
      return (
        <div className="px-3.5 py-5 text-center text-xs xq-text-muted leading-relaxed">
          {emptyHint}
        </div>
      );
    }

    const headerRightLabel = mode === 'builtin' ? '风格' : '占比 · 胜率';

    return (
      <>
        <div className="px-3 py-1 bg-[var(--xq-bg-canvas)]/70 flex items-center justify-between text-[11.5px] font-medium xq-text-muted">
          <span>候选着法</span>
          <span className="font-mono-tabular">{headerRightLabel}</span>
        </div>

        {movesList.map((mv, idx) => {
          const isBuiltin = mode === 'builtin';
          const showFreq = !isBuiltin && mv.frequencyPct > 0;
          const showWinrateBar = !isBuiltin && Boolean(mv.hasRealWinrate);
          const hoverScoreText = showFreq
            ? `${mv.frequencyPct}%`
            : mv.badge
              ? `${mv.badge} · ${mv.notation}`
              : mv.notation;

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
              title="悬停棋盘预览 · 点击走入此变着"
              className="w-full px-3 py-1.5 text-left hover:bg-[var(--xq-bg-hover)] transition-colors cursor-pointer space-y-1 group"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`font-serif-sc font-bold text-[0.875rem] min-w-[3.75rem] whitespace-nowrap shrink-0 transition-colors ${
                      turn === 'red'
                        ? 'text-[var(--xq-accent-crimson)]'
                        : 'xq-text-primary group-hover:text-[var(--xq-accent-gold)]'
                    }`}
                  >
                    {mv.notation}
                  </span>
                  <span className="text-xs xq-text-secondary truncate">
                    {mv.targetOpeningName}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0 text-xs">
                  {mv.badge && (
                    <span
                      className={`px-1.5 py-0.2 rounded border text-[11px] leading-snug whitespace-nowrap ${getBadgeChipStyle(
                        mv.badge,
                      )}`}
                    >
                      {mv.badge}
                    </span>
                  )}
                  {showFreq && (
                    <span className="font-mono-tabular font-semibold xq-text-primary min-w-[2.4rem] text-right">
                      {mv.frequencyPct}%
                    </span>
                  )}
                </div>
              </div>

              {showWinrateBar && (
                <div className="pl-[4.25rem] flex items-center gap-2">
                  <div className="flex-1 h-1.5 rounded-full overflow-hidden flex bg-[var(--xq-bg-canvas)] border border-[var(--xq-border-subtle)]">
                    <div
                      style={{ width: `${mv.redWinPct}%` }}
                      className="h-full bg-[var(--xq-eval-red)]"
                    />
                    {mv.drawPct > 0 && (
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
                  <span className="text-[11px] font-mono-tabular xq-text-muted shrink-0">
                    红{mv.redWinPct} 和{mv.drawPct} 黑{mv.blackWinPct}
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
      {/* 紧凑单行顶栏：数据源切换 + 目录范围 / 外挂库挂载入口 */}
      {onChangeSourceMode && (
        <div className="px-3 py-1.5 border-b xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-0.5 p-0.5 rounded-md bg-[var(--xq-bg-surface)] border xq-border text-xs shrink-0">
            {(
              [
                { id: 'builtin' as const, label: '内置定式' },
                { id: 'personal' as const, label: '我的谱库' },
                ...(externalBooks.length > 0
                  ? [{ id: 'external' as const, label: `外挂 (${externalBooks.length})` }]
                  : []),
              ]
            ).map((src) => (
              <button
                key={src.id}
                type="button"
                onClick={() => onChangeSourceMode(src.id)}
                className={`px-2 py-0.5 rounded cursor-pointer whitespace-nowrap transition-colors ${
                  effectiveSourceMode === src.id
                    ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                    : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                }`}
              >
                {src.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 min-w-0 shrink-0">
            {effectiveSourceMode === 'personal' && onChangePrivateTreeFolderId && (
              <div className="w-[7rem] shrink-0">
                <ThemeSelect
                  ariaLabel="选择聚合棋谱范围"
                  value={privateTreeFolderId}
                  onChange={onChangePrivateTreeFolderId}
                  menuAlign="right"
                  triggerClassName="px-2 py-0.5 text-xs"
                  menuMinWidthClass="min-w-[8.5rem]"
                  options={personalFolderOptions}
                />
              </div>
            )}
            {onMountExternalBookFiles && (
              <label
                title="挂载本地 .bin / .obk 开局库文件"
                className="h-6 px-2 rounded-md xq-btn-ghost xq-text-secondary hover:text-[var(--xq-text-primary)] text-xs inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Upload className="w-3 h-3 text-[var(--xq-accent-gold)]" />
                <span>{externalBooks.length > 0 ? '加库' : '挂库'}</span>
                <input
                  type="file"
                  multiple
                  accept=".bin,.obk"
                  className="hidden"
                  onChange={(e) => {
                    const files = e.target.files ? Array.from(e.target.files) : [];
                    e.target.value = '';
                    void handleUploadExternalBooks(files);
                  }}
                />
              </label>
            )}
          </div>
        </div>
      )}

      {/* ==================== 视图 1：内置开局定式库 ==================== */}
      {effectiveSourceMode === 'builtin' && (
        <>
          {/* 精简定式身份条（1~2 行，把主空间留给候选着法表） */}
          <div className="px-3 py-2 border-b xq-border bg-[var(--xq-bg-canvas)]/55 space-y-1 shrink-0">
            {matchedNode ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="font-serif-sc font-bold text-sm xq-text-primary truncate">
                      {matchedNode.openingName}
                    </span>
                    {isMirroredMatch && (
                      <span className="px-1 py-0.2 rounded bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] text-[10.5px] font-medium whitespace-nowrap shrink-0">
                        镜像
                      </span>
                    )}
                  </div>
                  <span className="text-[11.5px] font-mono-tabular xq-text-muted shrink-0">
                    第{matchedNode.plyDepth}手 · {matchedNode.category}
                  </span>
                </div>
                {matchedNode.comment && (
                  <p
                    title={matchedNode.comment}
                    className="text-xs xq-text-muted leading-snug line-clamp-2"
                  >
                    {matchedNode.comment}
                  </p>
                )}
              </>
            ) : (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold xq-text-secondary inline-flex items-center gap-1.5">
                    <Compass className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                    <span>已脱离内置定式 · 自由中盘</span>
                  </span>
                  <span className="text-[11.5px] font-mono-tabular xq-text-muted shrink-0">
                    第{currentPly}手
                  </span>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap text-xs">
                  {lastMatchedInfo && (
                    <button
                      type="button"
                      onClick={() => onJumpToPly(lastMatchedInfo.ply)}
                      className="px-2 py-0.5 rounded-md xq-btn-secondary text-xs inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <CornerDownLeft className="w-3 h-3 text-[var(--xq-accent-gold)]" />
                      <span>
                        退回「{lastMatchedInfo.openingName}」第{lastMatchedInfo.ply}手
                      </span>
                    </button>
                  )}
                  {personalMatchedNode &&
                    personalMatchedNode.nextMoves.length > 0 &&
                    onChangeSourceMode && (
                      <button
                        type="button"
                        onClick={() => onChangeSourceMode('personal')}
                        className="px-2 py-0.5 rounded-md xq-btn-ghost text-xs text-[var(--xq-accent-jade)] hover:underline cursor-pointer whitespace-nowrap"
                      >
                        我的谱库有 {personalMatchedNode.nextMoves.length} 路续着 →
                      </button>
                    )}
                  {externalMatchedMoves.length > 0 && onChangeSourceMode && (
                    <button
                      type="button"
                      onClick={() => onChangeSourceMode('external')}
                      className="px-2 py-0.5 rounded-md xq-btn-ghost text-xs text-[var(--xq-accent-gold)] hover:underline cursor-pointer whitespace-nowrap"
                    >
                      外挂库有 {externalMatchedMoves.length} 路续着 →
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto xq-scrollbar divide-y divide-[var(--xq-border-subtle)]">
            {matchedNode && matchedNode.nextMoves.length > 0 ? (
              renderMoveStatList(matchedNode.nextMoves, '', 'builtin')
            ) : matchedNode ? (
              <div className="px-3.5 py-4 text-center space-y-1">
                <div className="flex items-center justify-center gap-1.5 text-xs font-medium xq-text-secondary">
                  <GitFork className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                  <span>已达当前定式末梢</span>
                </div>
                <p className="text-xs xq-text-muted leading-relaxed">
                  可开启上方实时引擎或切换「我的谱库」继续深研中局变着。
                </p>
              </div>
            ) : null}

            {/* 经典布局模板（第 0 手展开，行棋后默认折叠防误覆盖当前对局） */}
            <div className="px-3 py-2.5 space-y-2 bg-[var(--xq-bg-canvas)]/35">
              <button
                type="button"
                onClick={() => setPresetsExpanded((prev) => !prev)}
                className="w-full flex items-center justify-between text-xs font-medium xq-text-secondary hover:text-[var(--xq-text-primary)] cursor-pointer"
              >
                <span className="flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                  <span>经典布局模板</span>
                </span>
                <span className="flex items-center gap-1 text-[11.5px] font-mono-tabular xq-text-muted">
                  <span>{filteredPresets.length} 套</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform ${
                      presetsExpanded ? 'rotate-180' : ''
                    }`}
                  />
                </span>
              </button>

              {presetsExpanded && (
                <>
                  <div className="flex flex-wrap items-center gap-1">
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
                        className={`px-2 py-0.5 rounded text-[11.5px] cursor-pointer whitespace-nowrap shrink-0 ${
                          categoryFilter === cat.id ? 'xq-btn-option-active' : 'xq-btn-option'
                        }`}
                      >
                        {cat.label}
                      </button>
                    ))}
                  </div>

                  <div className="space-y-1">
                    {filteredPresets.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        title={preset.summary}
                        onClick={() => onApplyOpeningPreset(preset)}
                        className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)]/80 hover:border-[var(--xq-accent-gold)]/60 hover:bg-[var(--xq-bg-hover)] transition-colors flex items-center justify-between gap-2 text-left cursor-pointer group"
                      >
                        <div className="min-w-0">
                          <div className="font-serif-sc font-semibold text-[0.8125rem] xq-text-primary truncate group-hover:text-[var(--xq-accent-gold)] transition-colors">
                            {preset.title}
                          </div>
                          <div className="text-[11px] xq-text-muted truncate">
                            {preset.category} · {preset.difficulty} · {preset.moves.length}手
                          </div>
                        </div>
                        <span className="text-[11.5px] xq-text-muted group-hover:text-[var(--xq-accent-gold)] whitespace-nowrap shrink-0">
                          载入 →
                        </span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
        </>
      )}

      {/* ==================== 视图 2：我的谱库聚合树 ==================== */}
      {effectiveSourceMode === 'personal' && (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          <div className="px-3 py-2 border-b xq-border bg-[var(--xq-bg-canvas)]/55 space-y-1 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-xs xq-text-primary flex items-center gap-1.5 min-w-0">
                <FolderTree className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                <span className="truncate">
                  {personalMatchedNode ? personalMatchedNode.openingName : '个人谱库开局树'}
                </span>
                {personalMatchedNode && isPersonalMirrored && (
                  <span className="px-1 py-0.2 rounded bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] text-[10.5px] font-medium whitespace-nowrap shrink-0">
                    镜像
                  </span>
                )}
              </span>
              <span
                title={`已聚合 ${personalTreeStats.sourceGamesCount} 局对局，共 ${personalTreeStats.nodeCount} 个局面节点`}
                className="text-[11.5px] font-mono-tabular xq-text-muted shrink-0"
              >
                {personalTreeStats.sourceGamesCount} 局
              </span>
            </div>
            {!personalMatchedNode && (
              <p className="text-xs xq-text-muted leading-snug">
                当前目录暂未收录此盘面，可切换右上角目录范围或存入新对局后自动聚合。
              </p>
            )}
          </div>
          <div className="flex-1 overflow-y-auto xq-scrollbar divide-y divide-[var(--xq-border-subtle)]">
            {personalMatchedNode
              ? renderMoveStatList(
                  personalMatchedNode.nextMoves,
                  '所选棋谱已行至该分支末梢。',
                  'personal',
                )
              : renderMoveStatList([], '暂无匹配的个人棋谱续着。', 'personal')}
          </div>
        </div>
      )}

      {/* ==================== 视图 3：本地外挂开局库 (.bin / .obk) ==================== */}
      {effectiveSourceMode === 'external' && (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          <div className="px-3 py-2 border-b xq-border bg-[var(--xq-bg-canvas)]/55 space-y-1.5 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-xs xq-text-primary flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                <span>外挂开局库</span>
                {externalMatchedMoves.length > 0 && isExternalMirrored && (
                  <span className="px-1 py-0.2 rounded bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] text-[10.5px] font-medium whitespace-nowrap">
                    镜像
                  </span>
                )}
              </span>
              <span className="text-[11.5px] font-mono-tabular xq-text-muted">
                {externalBooks.length} 份已挂载
              </span>
            </div>

            {externalUploadNote && (
              <div className="text-xs text-[var(--xq-accent-gold)] leading-snug">
                {externalUploadNote}
              </div>
            )}

            {externalBooks.length > 0 && (
              <div className="flex flex-wrap gap-1 text-[11.5px]">
                {externalBooks.map((bk) => (
                  <span
                    key={bk.id}
                    className="px-2 py-0.5 rounded border xq-border bg-[var(--xq-bg-surface)] inline-flex items-center gap-1.5 max-w-full"
                  >
                    <span className="truncate font-mono-tabular xq-text-secondary">
                      {bk.fileName} ({bk.entryCount})
                    </span>
                    {onRemoveExternalBook && (
                      <button
                        type="button"
                        onClick={() => onRemoveExternalBook(bk.id)}
                        title={`卸载 ${bk.fileName}`}
                        aria-label={`卸载 ${bk.fileName}`}
                        className="xq-text-muted hover:text-[var(--xq-accent-crimson)] cursor-pointer shrink-0"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto xq-scrollbar divide-y divide-[var(--xq-border-subtle)]">
            {renderMoveStatList(
              externalMatchedMoves,
              externalMatchedBookNames.length > 0
                ? '当前外挂库招法不适用于此局面。'
                : '当前外挂库未收录此局面。',
              'external',
            )}
          </div>
        </div>
      )}

      {/* 底部唯一联动条：搜同形局 / 同体系名局（去重，全视图统一入口） */}
      <div className="px-3 py-1.5 border-t xq-border bg-[var(--xq-bg-surface)] flex items-center justify-between gap-2 text-xs shrink-0">
        {onOpenPositionSearch ? (
          <button
            type="button"
            onClick={onOpenPositionSearch}
            className="text-[var(--xq-accent-jade)] hover:underline inline-flex items-center gap-1 cursor-pointer whitespace-nowrap font-mono-tabular"
            title="按当前盘面指纹检索棋谱库同形对局（含左右镜像同形）"
          >
            <Search className="w-3 h-3" />
            <span>搜同形局 ({positionHitsCount})</span>
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          onClick={() => onOpenMatchingLibrary(activeMatchKeyword)}
          className="text-[var(--xq-accent-gold)] hover:underline inline-flex items-center gap-1 cursor-pointer whitespace-nowrap font-mono-tabular"
          title="前往棋谱库查阅同体系整局名局"
        >
          <BookOpen className="w-3.5 h-3.5" />
          <span>同体系名局 ({matchedLibraryCount})</span>
        </button>
      </div>
    </div>
  );
});
