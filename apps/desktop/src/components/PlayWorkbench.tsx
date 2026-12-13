import React from 'react';
import { ArrowRightCircle, Clock, Flag, Pause, Play, Scale, Swords } from 'lucide-react';
import { CHESS_CLOCK_PRESETS } from '../constants/xiangqiConstants';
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
  playUseOpeningBook: boolean;
  playCustomPosition: { pieces: Piece[]; turn: Camp } | null;
  clockPresetId: ChessClockPresetId;
  clockPaused: boolean;
  turn: Camp;
  mainMoves: MoveRecord[];
  isBotThinking: boolean;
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
  onChangePlayUseOpeningBook: (enabled: boolean) => void;
  onChangeClockPreset: (presetId: ChessClockPresetId) => void;
  onToggleClockPaused: () => void;
  onOfferDraw: () => void;
  onResign: () => void;
  onAnalyzeThisGame: () => void;
  onTransferPlayToStudy: () => void;
}

export const PlayWorkbench: React.FC<PlayWorkbenchProps> = React.memo(({
  playOpponentMode,
  playHumanCamp,
  handicap,
  skillTier,
  playUseOpeningBook,
  playCustomPosition,
  clockPresetId,
  clockPaused,
  turn,
  mainMoves,
  isBotThinking,
  effectiveTerminal,
  playActionNotice,
  onStartPlayGame,
  onChangeSkillTier,
  onChangePlayUseOpeningBook,
  onChangeClockPreset,
  onToggleClockPaused,
  onOfferDraw,
  onResign,
  onAnalyzeThisGame,
  onTransferPlayToStudy,
}) => {
  return (
    <div className="flex-1 overflow-y-auto xq-scrollbar p-4 space-y-4 text-[13px]">
      <div className="flex items-center justify-between border-b xq-border pb-2.5">
        <div className="flex items-center gap-2">
          <Swords className="w-4 h-4 text-[var(--xq-accent-gold)]" />
          <span className="font-semibold text-sm">对弈实战设置</span>
        </div>
        <span className="text-xs xq-text-muted">
          {playCustomPosition
            ? '当前按编辑摆子残局开弈'
            : playOpponentMode === 'local-pvp'
              ? '本地双人面对面'
              : '支持开局随机与悔棋'}
        </span>
      </div>

      {playCustomPosition && (
        <div className="p-2.5 rounded-lg border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/10 flex items-center justify-between gap-2 text-xs">
          <span className="xq-text-primary">当前使用「局面编辑」设定的自定义盘面开弈</span>
          <button
            type="button"
            onClick={() =>
              onStartPlayGame(playOpponentMode, playHumanCamp, handicap, skillTier, true)
            }
            className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer shrink-0"
          >
            恢复标准起手
          </button>
        </div>
      )}

      {/* 对战形态与执方 */}
      <div className="space-y-1.5">
        <label className="block xq-text-secondary font-medium">
          1. 对战模式与执方（点击立即重开）
        </label>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onStartPlayGame('ai', playHumanCamp, handicap, skillTier)}
            className={`p-2.5 rounded-lg text-left cursor-pointer ${
              playOpponentMode === 'ai' ? 'xq-btn-option-active' : 'xq-btn-option'
            }`}
          >
            <div className="font-semibold">人机对弈</div>
            <div className="text-xs xq-text-muted mt-0.5 font-normal">可选执红或执黑对战电脑</div>
          </button>
          <button
            type="button"
            onClick={() => onStartPlayGame('local-pvp', playHumanCamp, handicap, skillTier)}
            className={`p-2.5 rounded-lg text-left cursor-pointer ${
              playOpponentMode === 'local-pvp' ? 'xq-btn-option-active' : 'xq-btn-option'
            }`}
          >
            <div className="font-semibold">本地双人对弈</div>
            <div className="text-xs xq-text-muted mt-0.5 font-normal">同屏轮流走子 · 棋钟仲裁</div>
          </button>
        </div>
        {playOpponentMode === 'ai' && (
          <div className="grid grid-cols-2 gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => onStartPlayGame('ai', 'red', handicap, skillTier)}
              className={`py-2 px-2.5 rounded-md text-center text-xs font-medium cursor-pointer ${
                playHumanCamp === 'red' ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              我方执红（先手）
            </button>
            <button
              type="button"
              onClick={() => onStartPlayGame('ai', 'black', handicap, skillTier)}
              className={`py-2 px-2.5 rounded-md text-center text-xs font-medium cursor-pointer ${
                playHumanCamp === 'black' ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              我方执黑（后手）
            </button>
          </div>
        )}
      </div>

      {/* 让子设置 */}
      <div className="space-y-1.5">
        <label className="block xq-text-secondary font-medium">2. 开局让子（点击立即重开）</label>
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              { id: 'even', title: '分先', desc: '双方满子，红方先行' },
              { id: 'move-first', title: '让先', desc: '双方满子，黑方先行' },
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
              onClick={() => onStartPlayGame(playOpponentMode, playHumanCamp, h.id, skillTier, true)}
              className={`p-2.5 rounded-lg text-left cursor-pointer ${
                handicap === h.id && !playCustomPosition ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              <div className="font-semibold">{h.title}</div>
              <div className="text-xs xq-text-muted mt-0.5 font-normal">{h.desc}</div>
            </button>
          ))}
        </div>
      </div>

      {/* 棋力档位选择（仅人机模式） */}
      {playOpponentMode === 'ai' && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="xq-text-secondary font-medium">3. 电脑棋力</label>
            <label className="flex items-center gap-1.5 text-xs xq-text-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={playUseOpeningBook}
                onChange={(e) => onChangePlayUseOpeningBook(e.target.checked)}
                className="w-3.5 h-3.5 accent-[var(--xq-accent-primary)]"
              />
              <span>使用开局库</span>
            </label>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {(
              [
                { id: 'scholar', label: '初级' },
                { id: 'strategist', label: '中级' },
                { id: 'grandmaster', label: '高级' },
                { id: 'deity', label: '大师' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => onChangeSkillTier(t.id)}
                className={`py-2 rounded-md text-center cursor-pointer ${
                  skillTier === t.id ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 棋钟赛制与暂停 */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label className="xq-text-secondary font-medium flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
            <span>{playOpponentMode === 'ai' ? '4.' : '3.'} 棋钟赛制（末10秒提示音）</span>
          </label>
          {clockPresetId !== 'none' && (
            <button
              type="button"
              onClick={onToggleClockPaused}
              className="px-2 py-0.5 rounded border xq-border xq-elevated hover:bg-[var(--xq-bg-hover)] text-xs flex items-center gap-1 cursor-pointer"
            >
              {clockPaused ? (
                <>
                  <Play className="w-3 h-3 text-[var(--xq-accent-jade)]" />
                  <span>继续计时</span>
                </>
              ) : (
                <>
                  <Pause className="w-3 h-3 text-[var(--xq-accent-gold)]" />
                  <span>暂停</span>
                </>
              )}
            </button>
          )}
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          {CHESS_CLOCK_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => onChangeClockPreset(preset.id)}
              title={preset.label}
              className={`py-1.5 rounded-md text-center font-mono-tabular cursor-pointer ${
                clockPresetId === preset.id ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              {preset.shortLabel}
            </button>
          ))}
        </div>
      </div>

      {/* 认输与提和 */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={!!effectiveTerminal || isBotThinking}
          onClick={onOfferDraw}
          className="py-1.5 px-2.5 rounded-lg border xq-border xq-elevated hover:bg-[var(--xq-bg-hover)] disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-1.5 text-xs font-medium cursor-pointer"
        >
          <Scale className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
          <span>{playOpponentMode === 'local-pvp' ? '双方议和' : '向电脑提和'}</span>
        </button>
        <button
          type="button"
          disabled={!!effectiveTerminal || isBotThinking}
          onClick={onResign}
          className="py-1.5 px-2.5 rounded-lg border border-[var(--xq-accent-crimson)]/40 text-[var(--xq-accent-crimson)] hover:bg-[var(--xq-accent-crimson)]/10 disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-1.5 text-xs font-medium cursor-pointer"
        >
          <Flag className="w-3.5 h-3.5" />
          <span>
            {playOpponentMode === 'local-pvp'
              ? `${turn === 'red' ? '红方' : '黑方'}认输`
              : '认输'}
          </span>
        </button>
      </div>

      {playActionNotice && (
        <div className="px-2.5 py-1.5 rounded border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/10 text-xs text-[var(--xq-accent-gold)]">
          {playActionNotice}
        </div>
      )}

      {/* 当前实战着法记录 */}
      <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
        <div className="flex items-center justify-between text-xs xq-text-secondary">
          <span>已走手数：{mainMoves.length} 手</span>
          {isBotThinking && (
            <span className="text-[var(--xq-accent-gold)] font-medium">电脑思考中…</span>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto xq-scrollbar">
          {mainMoves.length === 0 ? (
            <span className="text-xs xq-text-muted">
              请在左侧棋盘点击或拖拽{turn === 'red' ? '红' : '黑'}方棋子走棋
            </span>
          ) : (
            mainMoves.map((m) => (
              <span key={m.ply} className="px-2 py-0.5 rounded border xq-border font-serif-sc text-xs">
                {m.ply}.{m.notation}
              </span>
            ))
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <button
          type="button"
          disabled={mainMoves.length < 1}
          onClick={onAnalyzeThisGame}
          title={mainMoves.length < 1 ? '至少需要一着棋' : '退出对弈并对当前主线做棋谱分析'}
          className="w-full py-2 rounded-md xq-btn-primary text-xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          分析本局
        </button>
        <button
          type="button"
          onClick={onTransferPlayToStudy}
          className="w-full py-2 rounded-md xq-btn-secondary text-xs cursor-pointer flex items-center justify-center gap-1.5"
        >
          <ArrowRightCircle className="w-3.5 h-3.5" />
          <span>
            {mainMoves.length > 0 ? `携带 ${mainMoves.length} 手实战转入拆棋复盘` : '转入拆棋复盘'}
          </span>
        </button>
      </div>
    </div>
  );
});
