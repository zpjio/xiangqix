import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightCircle,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Clock,
  Cpu,
  Flag,
  Pause,
  Play,
  Scale,
  Settings2,
  Swords,
  Zap,
} from 'lucide-react';
import { CHESS_CLOCK_PRESETS } from '../constants/xiangqiConstants';
import {
  DEFAULT_FULL_STRENGTH_MOVETIME_MS,
  FULL_STRENGTH_MOVETIME_OPTIONS,
  type FullStrengthMoveTimeMs,
} from '../playVsEngine';
import type {
  Camp,
  ChessClockPresetId,
  EngineSkillTier,
  GameTerminalState,
  HandicapType,
  MoveRecord,
  Piece,
  PlayOpponentMode,
} from '../types/xiangqi';

export interface PlayWorkbenchProps {
  playOpponentMode: PlayOpponentMode;
  playHumanCamp: Camp;
  handicap: HandicapType;
  skillTier: EngineSkillTier;
  playUseOpeningBook?: boolean;
  playFullStrengthMoveTimeMs?: FullStrengthMoveTimeMs;
  effectiveThreads?: number | null;
  effectiveHashMb?: number | null;
  engineIsBuiltin?: boolean;
  engineLabel?: string;
  builtinTbReady?: boolean;
  playCustomPosition: { pieces: Piece[]; turn: Camp } | null;
  clockPresetId: ChessClockPresetId;
  clockPaused: boolean;
  turn: Camp;
  mainMoves: MoveRecord[];
  currentPly: number;
  isBotThinking: boolean;
  isEvaluatingDraw: boolean;
  effectiveTerminal: GameTerminalState | null;
  playActionNotice: string | null;
  onStartPlayGame: (
    mode: PlayOpponentMode,
    humanCamp: Camp,
    handicap: HandicapType,
    tier: EngineSkillTier,
    clearCustom?: boolean,
  ) => void;
  onChangeSkillTier: (tier: EngineSkillTier) => void;
  onChangePlayUseOpeningBook?: (enabled: boolean) => void;
  onChangePlayFullStrengthMoveTimeMs?: (ms: FullStrengthMoveTimeMs) => void;
  onPlayMoveNow?: () => void;
  onOpenEngineSettings?: () => void;
  onChangeClockPreset: (presetId: ChessClockPresetId) => void;
  onToggleClockPaused: () => void;
  onOfferDraw: () => void;
  onResign: () => void;
  onJumpPly: (ply: number) => void;
  onAnalyzeThisGame: () => void;
  onTransferPlayToStudy: () => void;
}

interface PendingRestartAction {
  label: string;
  mode: PlayOpponentMode;
  humanCamp: Camp;
  handicap: HandicapType;
  tier: EngineSkillTier;
  clearCustom?: boolean;
}

interface MoveRoundRow {
  round: number;
  red?: MoveRecord;
  black?: MoveRecord;
}

const SKILL_TIER_LABELS: Record<EngineSkillTier, string> = {
  scholar: '入门',
  novice: '新手',
  strategist: '业余',
  advanced: '进阶',
  grandmaster: '大师',
  deity: '全力',
};

const SKILL_TIER_OPTIONS: Array<{
  id: EngineSkillTier;
  label: string;
  title: string;
}> = [
  { id: 'scholar', label: '入门', title: '入门 · 适合刚接触象棋的新手' },
  { id: 'novice', label: '新手', title: '新手 · 初识杀法与基础子力配合' },
  { id: 'strategist', label: '业余', title: '业余 · 业余中坚水平，推荐起步' },
  { id: 'advanced', label: '进阶', title: '进阶 · 业余高段 / 俱乐部强手水平' },
  { id: 'grandmaster', label: '大师', title: '大师 · 地方大师级强度' },
  { id: 'deity', label: '全力', title: '全力 · 解除限力，按时间预算全力搜索' },
];

const HANDICAP_LABELS: Record<HandicapType, string> = {
  even: '分先',
  'move-first': '让先',
  'left-horse': '让左马',
  'two-horses': '让双马',
};

function groupMovesIntoRounds(moves: MoveRecord[]): MoveRoundRow[] {
  const rows: MoveRoundRow[] = [];
  for (const move of moves) {
    if (move.piece.camp === 'red') {
      rows.push({ round: rows.length + 1, red: move });
    } else {
      const last = rows[rows.length - 1];
      if (last && !last.black) {
        last.black = move;
      } else {
        rows.push({ round: rows.length + 1, black: move });
      }
    }
  }
  return rows;
}

export const PlayWorkbench: React.FC<PlayWorkbenchProps> = React.memo(({
  playOpponentMode,
  playHumanCamp,
  handicap,
  skillTier,
  playUseOpeningBook = true,
  playFullStrengthMoveTimeMs = DEFAULT_FULL_STRENGTH_MOVETIME_MS,
  effectiveThreads,
  effectiveHashMb,
  engineIsBuiltin = true,
  engineLabel,
  builtinTbReady = false,
  playCustomPosition,
  clockPresetId,
  clockPaused,
  turn,
  mainMoves,
  currentPly,
  isBotThinking,
  isEvaluatingDraw,
  effectiveTerminal,
  playActionNotice,
  onStartPlayGame,
  onChangeSkillTier,
  onChangePlayUseOpeningBook,
  onChangePlayFullStrengthMoveTimeMs,
  onPlayMoveNow,
  onOpenEngineSettings,
  onChangeClockPreset,
  onToggleClockPaused,
  onOfferDraw,
  onResign,
  onJumpPly,
  onAnalyzeThisGame,
  onTransferPlayToStudy,
}) => {
  const isGameInProgress = mainMoves.length > 0 && !effectiveTerminal;
  const [setupExpanded, setSetupExpanded] = useState<boolean>(() => !isGameInProgress);
  const [pendingRestart, setPendingRestart] = useState<PendingRestartAction | null>(null);
  const prevInProgressRef = useRef<boolean>(isGameInProgress);
  const moveListEndRef = useRef<HTMLDivElement | null>(null);
  const prevMovesLenRef = useRef<number>(mainMoves.length);

  // 对局开始时自动折叠配置区把首屏留给操作栏与着法区；终局或重开回 0 手时自动展开。
  useEffect(() => {
    const prev = prevInProgressRef.current;
    if (prev !== isGameInProgress) {
      prevInProgressRef.current = isGameInProgress;
      setSetupExpanded(!isGameInProgress);
      if (!isGameInProgress) {
        setPendingRestart(null);
      }
    }
  }, [isGameInProgress]);

  // 新落子时自动平滑滚动到着法表底部。
  useEffect(() => {
    if (mainMoves.length > prevMovesLenRef.current) {
      moveListEndRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    prevMovesLenRef.current = mainMoves.length;
  }, [mainMoves.length]);

  const activeClockShortLabel = useMemo(() => {
    return CHESS_CLOCK_PRESETS.find((p) => p.id === clockPresetId)?.shortLabel ?? '不限时';
  }, [clockPresetId]);

  const configSummary = useMemo(() => {
    const parts: string[] = [];
    if (playOpponentMode === 'ai') {
      parts.push('人机');
      parts.push(playHumanCamp === 'red' ? '执红' : '执黑');
      parts.push(SKILL_TIER_LABELS[skillTier]);
    } else {
      parts.push('双人');
    }
    parts.push(playCustomPosition ? '自定义残局' : HANDICAP_LABELS[handicap]);
    if (clockPresetId !== 'none') {
      parts.push(activeClockShortLabel);
    }
    return parts.join(' · ');
  }, [
    playOpponentMode,
    playHumanCamp,
    skillTier,
    playCustomPosition,
    handicap,
    clockPresetId,
    activeClockShortLabel,
  ]);

  const moveRounds = useMemo(() => groupMovesIntoRounds(mainMoves), [mainMoves]);

  const requestStartOrConfirm = (action: PendingRestartAction) => {
    if (isGameInProgress) {
      setPendingRestart(action);
      return;
    }
    setPendingRestart(null);
    onStartPlayGame(
      action.mode,
      action.humanCamp,
      action.handicap,
      action.tier,
      action.clearCustom,
    );
  };

  const handleSelectMode = (nextMode: PlayOpponentMode) => {
    if (nextMode === playOpponentMode) return;
    requestStartOrConfirm({
      label: nextMode === 'ai' ? '人机对弈' : '本地双人对弈',
      mode: nextMode,
      humanCamp: playHumanCamp,
      handicap,
      tier: skillTier,
    });
  };

  const handleSelectHumanCamp = (nextCamp: Camp) => {
    if (playOpponentMode === 'ai' && nextCamp === playHumanCamp) return;
    requestStartOrConfirm({
      label: nextCamp === 'red' ? '我方执红（先手）' : '我方执黑（后手）',
      mode: 'ai',
      humanCamp: nextCamp,
      handicap,
      tier: skillTier,
    });
  };

  const handleSelectHandicap = (nextHandicap: HandicapType) => {
    if (playCustomPosition) return;
    if (nextHandicap === handicap) return;
    requestStartOrConfirm({
      label: `开局让子 · ${HANDICAP_LABELS[nextHandicap]}`,
      mode: playOpponentMode,
      humanCamp: playHumanCamp,
      handicap: nextHandicap,
      tier: skillTier,
      clearCustom: true,
    });
  };

  const handleConfirmRestart = () => {
    if (!pendingRestart) return;
    const action = pendingRestart;
    setPendingRestart(null);
    onStartPlayGame(
      action.mode,
      action.humanCamp,
      action.handicap,
      action.tier,
      action.clearCustom,
    );
  };

  const canReviewMoves = Boolean(effectiveTerminal) && mainMoves.length > 0;

  return (
    <div className="flex-1 min-h-0 flex flex-col p-3.5 gap-3 text-[13px] overflow-hidden">
      {/* 顶部标题 */}
      <div className="flex items-center justify-between border-b xq-border pb-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Swords className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
          <span className="font-semibold text-sm truncate">实战对弈</span>
        </div>
        <span className="text-xs xq-text-muted truncate">
          {playCustomPosition
            ? '编辑残局开弈'
            : playOpponentMode === 'local-pvp'
              ? '本地双人面对面'
              : '支持开局库与悔棋'}
        </span>
      </div>

      {/* 可折叠的对局配置卡片（对局进行中自动收起，释放首屏空间） */}
      <div className="rounded-lg border xq-border xq-elevated overflow-hidden shrink-0">
        <button
          type="button"
          onClick={() => setSetupExpanded((v) => !v)}
          aria-expanded={setupExpanded}
          className="w-full px-3 py-2 flex items-center justify-between gap-2 hover:bg-[var(--xq-bg-hover)] transition-colors cursor-pointer text-left"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <Settings2 className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
            <span className="text-xs font-semibold xq-text-primary shrink-0">对局配置</span>
            <span className="text-xs xq-text-muted truncate">· {configSummary}</span>
          </div>
          {setupExpanded ? (
            <ChevronUp className="w-3.5 h-3.5 xq-text-muted shrink-0" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 xq-text-muted shrink-0" />
          )}
        </button>

        {setupExpanded && (
          <div className="px-3 pb-3 pt-1.5 border-t xq-border space-y-3 max-h-[54vh] overflow-y-auto xq-scrollbar">
            {playCustomPosition && (
              <div className="p-2 rounded-md border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/10 flex items-center justify-between gap-2 text-xs">
                <span className="xq-text-primary">当前使用「局面编辑」自定义残局开弈</span>
                <button
                  type="button"
                  onClick={() =>
                    requestStartOrConfirm({
                      label: '恢复标准起手',
                      mode: playOpponentMode,
                      humanCamp: playHumanCamp,
                      handicap,
                      tier: skillTier,
                      clearCustom: true,
                    })
                  }
                  className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer shrink-0 font-medium"
                >
                  恢复标准起手
                </button>
              </div>
            )}

            {/* 切换配置触发重开时的内联二次确认 */}
            {pendingRestart && (
              <div className="p-2.5 rounded-md border border-[var(--xq-accent-crimson)]/45 bg-[var(--xq-accent-crimson)]/10 space-y-2 text-xs">
                <div className="flex items-start gap-1.5 xq-text-primary">
                  <AlertTriangle className="w-3.5 h-3.5 text-[var(--xq-accent-crimson)] shrink-0 mt-0.5" />
                  <span>
                    当前已走 {mainMoves.length} 手，切换到「{pendingRestart.label}」将重新开局，是否确认？
                  </span>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setPendingRestart(null)}
                    className="px-2.5 py-1 rounded border xq-border xq-elevated hover:bg-[var(--xq-bg-hover)] cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmRestart}
                    className="px-2.5 py-1 rounded bg-[var(--xq-accent-crimson)] text-white hover:opacity-90 cursor-pointer font-medium"
                  >
                    确认重开
                  </button>
                </div>
              </div>
            )}

            {/* 1. 对战模式与执方 */}
            <div className="space-y-1.5">
              <label className="block text-xs xq-text-secondary font-medium">
                1. 对战模式与执方
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => handleSelectMode('ai')}
                  className={`p-2 rounded-lg text-left cursor-pointer ${
                    playOpponentMode === 'ai' ? 'xq-btn-option-active' : 'xq-btn-option'
                  }`}
                >
                  <div className="font-semibold text-xs">人机对弈</div>
                  <div className="text-[11px] xq-text-muted mt-0.5 font-normal">执红或执黑对战电脑</div>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectMode('local-pvp')}
                  className={`p-2 rounded-lg text-left cursor-pointer ${
                    playOpponentMode === 'local-pvp' ? 'xq-btn-option-active' : 'xq-btn-option'
                  }`}
                >
                  <div className="font-semibold text-xs">本地双人对弈</div>
                  <div className="text-[11px] xq-text-muted mt-0.5 font-normal">同屏轮流走子 · 棋钟</div>
                </button>
              </div>
              {playOpponentMode === 'ai' && (
                <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => handleSelectHumanCamp('red')}
                    className={`py-1.5 px-2 rounded-md text-center text-xs font-medium cursor-pointer ${
                      playHumanCamp === 'red' ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    我方执红（先手）
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectHumanCamp('black')}
                    className={`py-1.5 px-2 rounded-md text-center text-xs font-medium cursor-pointer ${
                      playHumanCamp === 'black' ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    我方执黑（后手）
                  </button>
                </div>
              )}
            </div>

            {/* 2. 开局让子 */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs xq-text-secondary font-medium">2. 开局让子</label>
                {playCustomPosition && (
                  <span className="text-[11px] xq-text-muted">残局模式下不可用</span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    { id: 'even', title: '分先', desc: '满子，红方先行' },
                    { id: 'move-first', title: '让先', desc: '满子，黑方先行' },
                    {
                      id: 'left-horse',
                      title: '让左马',
                      desc:
                        playOpponentMode === 'ai' && playHumanCamp === 'black'
                          ? '红方撤去左马'
                          : '黑方撤去左马',
                    },
                    {
                      id: 'two-horses',
                      title: '让双马',
                      desc:
                        playOpponentMode === 'ai' && playHumanCamp === 'black'
                          ? '红方撤去双马'
                          : '黑方撤去双马',
                    },
                  ] as const
                ).map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    disabled={Boolean(playCustomPosition)}
                    onClick={() => handleSelectHandicap(h.id)}
                    className={`p-2 rounded-lg text-left ${
                      playCustomPosition
                        ? 'xq-btn-option opacity-45 cursor-not-allowed'
                        : handicap === h.id
                          ? 'xq-btn-option-active cursor-pointer'
                          : 'xq-btn-option cursor-pointer'
                    }`}
                  >
                    <div className="font-semibold text-xs">{h.title}</div>
                    <div className="text-[11px] xq-text-muted mt-0.5 font-normal">{h.desc}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* 3. 电脑棋力（仅人机模式） */}
            {playOpponentMode === 'ai' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs xq-text-secondary font-medium">3. 电脑棋力</label>
                  {skillTier === 'deity' && (
                    <span className="text-[11px] xq-text-muted font-mono-tabular">
                      {clockPresetId === 'none'
                        ? `不限力 · ${(playFullStrengthMoveTimeMs / 1000).toFixed(0)}秒/步`
                        : '不限力 · 随棋钟分配'}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {SKILL_TIER_OPTIONS.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      title={t.title}
                      onClick={() => onChangeSkillTier(t.id)}
                      className={`py-1.5 px-2 rounded-md text-center text-xs font-medium cursor-pointer ${
                        skillTier === t.id ? 'xq-btn-option-active' : 'xq-btn-option'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                {/* 全力专属：单步用时 + 算力状态透传 */}
                {skillTier === 'deity' && (
                  <div className="rounded-md border xq-border bg-[var(--xq-bg-canvas)]/70 p-2 space-y-2">
                    {clockPresetId === 'none' ? (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="xq-text-secondary font-medium">全力单步用时</span>
                          <span className="xq-text-muted">思考中可点「立即落子」</span>
                        </div>
                        <div className="grid grid-cols-4 gap-1">
                          {FULL_STRENGTH_MOVETIME_OPTIONS.map((opt) => (
                            <button
                              key={opt.ms}
                              type="button"
                              onClick={() => onChangePlayFullStrengthMoveTimeMs?.(opt.ms)}
                              className={`py-1 rounded text-center text-[11px] font-mono-tabular cursor-pointer ${
                                playFullStrengthMoveTimeMs === opt.ms
                                  ? 'xq-btn-option-active'
                                  : 'xq-btn-option'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="text-[11px] xq-text-secondary leading-relaxed">
                        已启用棋钟（{activeClockShortLabel}），全力档将按剩余时间与加秒动态分配思考用时。
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-1.5 border-t xq-border text-[11px]">
                      <div className="flex items-center gap-1.5 min-w-0 xq-text-muted">
                        <Cpu className="w-3 h-3 text-[var(--xq-accent-gold)] shrink-0" />
                        <span className="truncate font-mono-tabular">
                          {engineIsBuiltin ? '内置 NNUE' : engineLabel || '外部引擎'} ·{' '}
                          {effectiveThreads ?? 4}核 / {effectiveHashMb ?? 128}MB
                          {builtinTbReady ? ' · 残局库' : ''}
                        </span>
                      </div>
                      {onOpenEngineSettings && (
                        <button
                          type="button"
                          onClick={onOpenEngineSettings}
                          className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer shrink-0 font-medium"
                        >
                          调整算力
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* 电脑开局库开关 */}
                {onChangePlayUseOpeningBook && (
                  <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]/50">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <BookOpen className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-medium xq-text-primary leading-tight">
                          电脑使用开局库
                        </div>
                        <div className="text-[10px] xq-text-muted leading-tight mt-0.5 truncate">
                          {playUseOpeningBook
                            ? skillTier === 'deity'
                              ? '开启 · 全力档仅走主线最优谱着'
                              : '开启 · 开局更贴近实战谱着'
                            : '关闭 · 引擎从第 1 手纯计算'}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={playUseOpeningBook}
                      aria-label="电脑使用开局库"
                      onClick={() => onChangePlayUseOpeningBook(!playUseOpeningBook)}
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                        playUseOpeningBook
                          ? 'bg-[var(--xq-accent-gold)]'
                          : 'bg-[var(--xq-border-strong)]'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform ${
                          playUseOpeningBook ? 'translate-x-4.5' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* 4. 棋钟赛制 */}
            <div className="space-y-1.5">
              <label className="text-xs xq-text-secondary font-medium flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                <span>{playOpponentMode === 'ai' ? '4.' : '3.'} 棋钟赛制（末10秒提示音）</span>
              </label>
              <div className="grid grid-cols-4 gap-1.5">
                {CHESS_CLOCK_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onChangeClockPreset(preset.id)}
                    title={preset.label}
                    className={`py-1.5 rounded-md text-center text-xs font-mono-tabular cursor-pointer ${
                      clockPresetId === preset.id ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    {preset.shortLabel}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 常驻对局控制栏（思考中可立即落子 / 提和 / 认输 / 计时暂停） */}
      <div className="flex items-center gap-1.5 shrink-0">
        {isBotThinking && playOpponentMode === 'ai' && !effectiveTerminal && onPlayMoveNow ? (
          <button
            type="button"
            onClick={onPlayMoveNow}
            title="立即终止当前深度搜索，让电脑直接走出已算出的最佳着法"
            className="flex-1 py-1.5 px-2 rounded-lg border border-[var(--xq-accent-gold)]/55 bg-[var(--xq-accent-gold)]/12 text-[var(--xq-accent-gold)] hover:bg-[var(--xq-accent-gold)]/20 flex items-center justify-center gap-1.5 text-xs font-medium cursor-pointer"
          >
            <Zap className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">立即落子</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={!!effectiveTerminal || isBotThinking || isEvaluatingDraw}
            onClick={onOfferDraw}
            className="flex-1 py-1.5 px-2 rounded-lg border xq-border xq-elevated hover:bg-[var(--xq-bg-hover)] disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-1.5 text-xs font-medium cursor-pointer"
          >
            <Scale className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
            <span className="truncate">
              {isEvaluatingDraw
                ? '评估中…'
                : playOpponentMode === 'local-pvp'
                  ? '双方议和'
                  : '向电脑提和'}
            </span>
          </button>
        )}
        <button
          type="button"
          disabled={!!effectiveTerminal}
          onClick={onResign}
          title={isBotThinking ? '立即终止电脑思考并认输' : undefined}
          className="flex-1 py-1.5 px-2 rounded-lg border border-[var(--xq-accent-crimson)]/40 text-[var(--xq-accent-crimson)] hover:bg-[var(--xq-accent-crimson)]/10 disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-1.5 text-xs font-medium cursor-pointer"
        >
          <Flag className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            {playOpponentMode === 'local-pvp'
              ? `${turn === 'red' ? '红方' : '黑方'}认输`
              : '认输'}
          </span>
        </button>
        {clockPresetId !== 'none' && !effectiveTerminal && (
          <button
            type="button"
            onClick={onToggleClockPaused}
            title={clockPaused ? '继续棋钟计时' : '暂停棋钟计时'}
            className="py-1.5 px-2.5 rounded-lg border xq-border xq-elevated hover:bg-[var(--xq-bg-hover)] flex items-center justify-center gap-1 text-xs cursor-pointer shrink-0"
          >
            {clockPaused ? (
              <>
                <Play className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
                <span>继续</span>
              </>
            ) : (
              <>
                <Pause className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                <span>暂停</span>
              </>
            )}
          </button>
        )}
      </div>

      {playActionNotice && (
        <div className="px-2.5 py-1.5 rounded border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/10 text-xs text-[var(--xq-accent-gold)] shrink-0">
          {playActionNotice}
        </div>
      )}

      {/* 弹性高度红/黑双列回合着法记录 */}
      <div className="flex-1 min-h-[140px] rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex flex-col overflow-hidden">
        <div className="px-3 py-2 border-b xq-border flex items-center justify-between text-xs xq-text-secondary shrink-0">
          <div className="flex items-center gap-2">
            <span className="font-medium">着法记录</span>
            <span className="font-mono-tabular xq-text-muted">{mainMoves.length} 手</span>
          </div>
          {isBotThinking ? (
            <span className="text-[var(--xq-accent-gold)] font-medium">电脑思考中…</span>
          ) : canReviewMoves ? (
            <span className="text-[11px] xq-text-muted">点击着法回看</span>
          ) : (
            <span className="text-[11px] xq-text-muted">
              {effectiveTerminal ? '已终局' : `轮到${turn === 'red' ? '红' : '黑'}方`}
            </span>
          )}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto xq-scrollbar p-2">
          {mainMoves.length === 0 ? (
            <div className="h-full flex items-center justify-center text-center px-3 text-xs xq-text-muted">
              请在左侧棋盘点击或拖拽{turn === 'red' ? '红' : '黑'}方棋子走棋
            </div>
          ) : (
            <div className="space-y-0.5">
              {moveRounds.map((row) => (
                <div
                  key={row.round}
                  className="grid grid-cols-[2.25rem_1fr_1fr] items-center gap-1 text-xs"
                >
                  <span className="font-mono-tabular xq-text-muted text-right pr-1 select-none">
                    {row.round}.
                  </span>
                  {row.red ? (
                    canReviewMoves ? (
                      <button
                        type="button"
                        onClick={() => onJumpPly(row.red!.ply)}
                        className={`px-2 py-1 rounded text-left font-serif-sc transition-colors cursor-pointer ${
                          currentPly === row.red.ply
                            ? 'bg-[var(--xq-accent-crimson)]/18 text-[var(--xq-accent-crimson)] font-semibold border border-[var(--xq-accent-crimson)]/35'
                            : 'hover:bg-[var(--xq-bg-hover)] xq-text-primary'
                        }`}
                      >
                        {row.red.notation}
                      </button>
                    ) : (
                      <span
                        className={`px-2 py-1 rounded font-serif-sc ${
                          currentPly === row.red.ply
                            ? 'bg-[var(--xq-accent-crimson)]/14 text-[var(--xq-accent-crimson)] font-semibold'
                            : 'xq-text-primary'
                        }`}
                      >
                        {row.red.notation}
                      </span>
                    )
                  ) : (
                    <span className="px-2 py-1 xq-text-muted select-none">…</span>
                  )}

                  {row.black ? (
                    canReviewMoves ? (
                      <button
                        type="button"
                        onClick={() => onJumpPly(row.black!.ply)}
                        className={`px-2 py-1 rounded text-left font-serif-sc transition-colors cursor-pointer ${
                          currentPly === row.black.ply
                            ? 'bg-[var(--xq-accent-gold)]/20 text-[var(--xq-accent-gold)] font-semibold border border-[var(--xq-accent-gold)]/40'
                            : 'hover:bg-[var(--xq-bg-hover)] xq-text-primary'
                        }`}
                      >
                        {row.black.notation}
                      </button>
                    ) : (
                      <span
                        className={`px-2 py-1 rounded font-serif-sc ${
                          currentPly === row.black.ply
                            ? 'bg-[var(--xq-accent-gold)]/16 text-[var(--xq-accent-gold)] font-semibold'
                            : 'xq-text-primary'
                        }`}
                      >
                        {row.black.notation}
                      </span>
                    )
                  ) : (
                    <span />
                  )}
                </div>
              ))}
              <div ref={moveListEndRef} />
            </div>
          )}
        </div>
      </div>

      {/* 底部复盘入口 */}
      <div className="flex flex-col gap-1.5 shrink-0">
        <button
          type="button"
          disabled={mainMoves.length < 1}
          onClick={onAnalyzeThisGame}
          title={mainMoves.length < 1 ? '至少需要一着棋' : '携带当前对局转入拆棋并自动生成全盘复盘分析报告'}
          className="w-full py-2 rounded-md xq-btn-primary text-xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed font-medium"
        >
          {effectiveTerminal ? '一键复盘本局（生成分析报告）' : '分析本局'}
        </button>
        <button
          type="button"
          onClick={onTransferPlayToStudy}
          className="w-full py-2 rounded-md xq-btn-secondary text-xs cursor-pointer flex items-center justify-center gap-1.5"
        >
          <ArrowRightCircle className="w-3.5 h-3.5" />
          <span>
            {mainMoves.length > 0
              ? effectiveTerminal
                ? `仅转入拆棋（${mainMoves.length} 手）`
                : `携带 ${mainMoves.length} 手实战转入拆棋复盘`
              : '转入拆棋复盘'}
          </span>
        </button>
      </div>
    </div>
  );
});
