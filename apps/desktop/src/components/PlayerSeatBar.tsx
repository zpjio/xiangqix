import React, { useEffect, useState } from 'react';
import { Clock, Pause, Pencil } from 'lucide-react';
import { PIECE_LABELS } from '../constants/xiangqiConstants';
import { Camp, MaterialAdvantagePiece } from '../types/xiangqi';

interface PlayerSeatBarProps {
  camp: Camp;
  playerName: string;
  subtitle?: string;
  isTurn: boolean;
  isInCheck: boolean;
  materialDiff: number; // 该方净子力分差（大于 0.4 时显示）
  advantagePieces?: MaterialAdvantagePiece[];
  useTraditionalChar?: boolean;
  clockMs?: number | null;
  clockInitialMs?: number;
  clockActive?: boolean;
  clockPaused?: boolean;
  clockIncrementEvent?: { deltaMs: number; seq: number } | null;
  onEditGameInfo?: () => void;
  /** 席位条右侧、子力信息之前的附加控件。 */
  trailing?: React.ReactNode;
}

function formatClockMs(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 10_000) {
    const secs = Math.floor(safe / 1000);
    const tenths = Math.floor((safe % 1000) / 100);
    return `00:0${secs}.${tenths}`;
  }
  const totalSec = Math.ceil(safe / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const PlayerSeatBar: React.FC<PlayerSeatBarProps> = React.memo(({
  camp,
  playerName,
  subtitle,
  isTurn,
  isInCheck,
  materialDiff,
  advantagePieces = [],
  useTraditionalChar = true,
  clockMs = null,
  clockInitialMs = 0,
  clockActive = false,
  clockPaused = false,
  clockIncrementEvent = null,
  onEditGameInfo,
  trailing,
}) => {
  const isRed = camp === 'red';
  const isCriticalClock = clockMs !== null && clockMs <= 10_000;
  const isWarningClock = clockMs !== null && clockMs > 10_000 && clockMs <= 30_000;
  const isClockRunning = clockActive && !clockPaused;
  const clockProgressPct =
    clockMs !== null && clockInitialMs > 0
      ? Math.max(0, Math.min(100, (clockMs / clockInitialMs) * 100))
      : null;

  const [visibleInc, setVisibleInc] = useState<{ label: string; seq: number } | null>(null);
  useEffect(() => {
    if (!clockIncrementEvent || clockIncrementEvent.deltaMs <= 0) {
      setVisibleInc(null);
      return;
    }
    const secs = Math.round(clockIncrementEvent.deltaMs / 1000);
    if (secs <= 0) return;
    setVisibleInc({ label: `+${secs}s`, seq: clockIncrementEvent.seq });
    const t = window.setTimeout(() => {
      setVisibleInc((prev) => (prev?.seq === clockIncrementEvent.seq ? null : prev));
    }, 900);
    return () => window.clearTimeout(t);
  }, [clockIncrementEvent?.seq, clockIncrementEvent?.deltaMs]);

  const advantageTitle =
    advantagePieces.length > 0
      ? `净多子力：${advantagePieces
          .map((item) => {
            const lbl = useTraditionalChar
              ? PIECE_LABELS[camp][item.type].traditional
              : PIECE_LABELS[camp][item.type].simplified;
            return item.count > 1 ? `${lbl}×${item.count}` : lbl;
          })
          .join(' ')}`
      : undefined;

  return (
    <div className="w-full px-1 py-0.5 flex items-center justify-between gap-2 select-none min-w-0">
      {/* 左侧：轻量红/黑标识 + 棋手姓名 + 赛事/难度副标 */}
      <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
        <span
          className={`w-5 h-5 rounded-full flex items-center justify-center text-xs font-bold border shrink-0 ${
            isRed
              ? 'bg-[var(--xq-accent-crimson)]/12 text-[var(--xq-accent-crimson)] border-[var(--xq-accent-crimson)]/40'
              : 'bg-[var(--xq-eval-black)] text-[#EFE6D8] border-[var(--xq-border-strong)]'
          }`}
        >
          {isRed ? '红' : '黑'}
        </span>

        {onEditGameInfo ? (
          <button
            type="button"
            onClick={onEditGameInfo}
            title="点击编辑对局信息（红黑棋手、赛事与开局）"
            aria-label="编辑对局信息"
            className="text-left min-w-0 group cursor-pointer flex items-center gap-1.5"
          >
            <span className="text-sm font-semibold truncate group-hover:underline">
              {playerName}
            </span>
            {subtitle && (
              <span className="text-xs xq-text-muted truncate inline">
                · {subtitle}
              </span>
            )}
            <Pencil
              className="w-3 h-3 shrink-0 xq-text-muted opacity-0 group-hover:opacity-100 group-hover:text-[var(--xq-accent-gold)] transition-opacity"
              aria-hidden="true"
            />
          </button>
        ) : (
          <div className="text-left min-w-0 flex items-center gap-1.5">
            <span className="text-sm font-semibold truncate">{playerName}</span>
            {subtitle && (
              <span className="text-xs xq-text-muted truncate inline">
                · {subtitle}
              </span>
            )}
          </div>
        )}
      </div>

      {/* 右侧：净多子力构成 · 子力分差 · 行棋态 · 将军提示 · 棋钟倒计时 */}
      <div className="flex items-center gap-2 shrink-0 text-xs">
        {trailing}
        {advantagePieces.length > 0 && (
          <div
            title={advantageTitle}
            className="flex items-center gap-1 shrink-0"
          >
            {advantagePieces.map((item) => {
              const char = useTraditionalChar
                ? PIECE_LABELS[camp][item.type].traditional
                : PIECE_LABELS[camp][item.type].simplified;
              return (
                <span
                  key={`${camp}-${item.type}`}
                  className="inline-flex items-center gap-0.5"
                >
                  <span
                    className={`w-[1.125rem] h-[1.125rem] rounded-full flex items-center justify-center text-[0.6875rem] font-serif-sc font-bold border leading-none ${
                      isRed
                        ? 'bg-[var(--xq-piece-boxwood-2)]/70 text-[var(--xq-engraved-red)] border-[var(--xq-engraved-red)]/45'
                        : 'bg-[var(--xq-piece-ebony-2)]/85 text-[var(--xq-engraved-gold)] border-[var(--xq-engraved-gold)]/45'
                    }`}
                  >
                    {char}
                  </span>
                  {item.count > 1 && (
                    <span className="font-mono-tabular text-[0.6875rem] xq-text-muted">
                      ×{item.count}
                    </span>
                  )}
                </span>
              );
            })}
          </div>
        )}

        {materialDiff > 0.4 && (
          <span className="font-mono-tabular text-xs font-medium xq-text-secondary">
            +{materialDiff.toFixed(1)}
          </span>
        )}

        {isInCheck && (
          <span className="px-1.5 py-0.5 rounded bg-[var(--xq-eval-red)] text-[#F4EFE2] text-xs font-semibold whitespace-nowrap">
            将军
          </span>
        )}

        {isTurn && (
          <span
            className={`text-xs font-semibold whitespace-nowrap ${
              isRed ? 'text-[var(--xq-accent-crimson)]' : 'text-[var(--xq-accent-gold)]'
            }`}
          >
            行棋中
          </span>
        )}

        {clockMs !== null && (
          <div className="relative inline-flex items-center shrink-0">
            {visibleInc && (
              <span
                key={visibleInc.seq}
                aria-hidden="true"
                className="xq-clock-inc-float pointer-events-none absolute -top-4 right-1 font-mono-tabular text-[11px] font-bold text-[var(--xq-accent-jade)] drop-shadow-xs whitespace-nowrap"
              >
                {visibleInc.label}
              </span>
            )}
            <span
              title={
                clockPaused
                  ? '棋钟已暂停'
                  : isClockRunning
                    ? isCriticalClock
                      ? '读秒冲刺中（不足 10 秒）'
                      : isWarningClock
                        ? '剩余时间不足 30 秒'
                        : '计时中'
                    : '等待对方走棋'
              }
              className={`relative overflow-hidden px-2 py-0.5 rounded border font-mono-tabular text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-all duration-200 ${
                clockPaused
                  ? 'border-[var(--xq-accent-gold)]/40 bg-[var(--xq-accent-gold)]/8 text-[var(--xq-accent-gold)]'
                  : isClockRunning
                    ? isCriticalClock
                      ? 'xq-clock-critical-pulse border-[var(--xq-accent-crimson)]/75 bg-[var(--xq-accent-crimson)]/18 text-[var(--xq-accent-crimson)] shadow-xs'
                      : isWarningClock
                        ? 'border-[var(--xq-accent-amber)]/70 bg-[var(--xq-accent-amber)]/14 text-[var(--xq-accent-amber)] shadow-xs'
                        : 'border-[var(--xq-accent-gold)]/65 bg-[var(--xq-bg-elevated)] xq-text-primary shadow-xs'
                    : 'xq-border bg-[var(--xq-bg-surface)] xq-text-muted opacity-85'
              }`}
            >
              {clockPaused ? (
                <Pause className="w-3 h-3 shrink-0" />
              ) : isClockRunning ? (
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 xq-clock-live-dot ${
                    isCriticalClock
                      ? 'bg-[var(--xq-accent-crimson)]'
                      : isWarningClock
                        ? 'bg-[var(--xq-accent-amber)]'
                        : 'bg-[var(--xq-accent-gold)]'
                  }`}
                />
              ) : (
                <Clock className="w-3 h-3 shrink-0 opacity-75" />
              )}
              <span className="tracking-tight">{formatClockMs(clockMs)}</span>
              {clockPaused && <span className="text-[10px] font-sans font-medium opacity-85">暂停</span>}
              {clockProgressPct !== null && (
                <span
                  aria-hidden="true"
                  className={`absolute left-0 bottom-0 h-[2px] transition-[width] duration-150 ease-linear ${
                    clockPaused
                      ? 'bg-[var(--xq-accent-gold)]/55'
                      : isClockRunning
                        ? isCriticalClock
                          ? 'bg-[var(--xq-accent-crimson)]'
                          : isWarningClock
                            ? 'bg-[var(--xq-accent-amber)]'
                            : 'bg-[var(--xq-accent-gold)]'
                        : 'bg-[var(--xq-border-strong)]/60'
                  }`}
                  style={{ width: `${clockProgressPct}%` }}
                />
              )}
            </span>
          </div>
        )}
      </div>
    </div>
  );
});
