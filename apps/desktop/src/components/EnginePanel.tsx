import { useEffect, useMemo, useRef, useState } from "react";
import { parseFen } from "../fen";
import {
  describeEval,
  formatEval,
  toRedAdvantageCp,
} from "../formatEval";
import { chinesePvParts } from "../notation";

export type MultiPvLine = {
  multipv: number;
  depth: number;
  scoreCp: number;
  nodes: number;
  hashfull?: number;
  pv: string;
};

export type ThinkMode = "movetime" | "depth" | "infinite";

type EnginePanelProps = {
  analyzing: boolean;
  onStart: () => void;
  onStop: () => void;
  onConfigure: () => void;
  lines: MultiPvLine[];
  realEngine: boolean;
  thinkMode: ThinkMode;
  /** Current board FEN — used to render PV in Chinese notation. */
  fen: string;
  /** Click a MultiPV line → enter explore and play first UCI. */
  onPvClick?: (line: MultiPvLine) => void;
};

const MOCK_PVS = [
  "h2e2 h9g7 h0g2",
  "b2e2 b9c7 b0c2",
  "a3a4 a9a8 a0a1",
];

const HERO_PV_PLIES = 8;
const CAND_PV_PLIES = 4;

/** Fake UCI-style MultiPV stream while analyzing. */
export function useMockAnalysis(analyzing: boolean): MultiPvLine[] {
  const [lines, setLines] = useState<MultiPvLine[]>([]);
  const depthRef = useRef(1);

  useEffect(() => {
    if (!analyzing) {
      depthRef.current = 1;
      return;
    }

    setLines(
      MOCK_PVS.map((pv, i) => ({
        multipv: i + 1,
        depth: 1,
        scoreCp: 24 - i * 18,
        nodes: 1200,
        hashfull: 10,
        pv,
      })),
    );

    const id = window.setInterval(() => {
      depthRef.current += 1;
      const d = depthRef.current;
      setLines(
        MOCK_PVS.map((pv, i) => ({
          multipv: i + 1,
          depth: d,
          scoreCp: Math.round(20 - i * 16 + Math.sin(d / 3 + i) * 12),
          nodes: Math.round(800 * d * (1 + i * 0.15)),
          hashfull: Math.min(999, d * 8),
          pv,
        })),
      );
    }, 450);

    return () => window.clearInterval(id);
  }, [analyzing]);

  return lines;
}

function statusLabel(
  analyzing: boolean,
  realEngine: boolean,
  thinkMode: ThinkMode,
): string {
  if (!analyzing) {
    return realEngine ? "引擎已就绪" : "未配置引擎 · 请打开配置";
  }
  if (!realEngine) return "预览 · 模拟多变";
  if (thinkMode === "infinite") return "分析中";
  return "计算中";
}

function sideFromFen(fen: string): "red" | "black" {
  try {
    return parseFen(fen).side;
  } catch {
    return "red";
  }
}

function PvTokens({
  parts,
  emphasizeFirst = false,
}: {
  parts: string[];
  emphasizeFirst?: boolean;
}) {
  if (parts.length === 0) {
    return <span className="xq-engine__ply xq-engine__ply--muted">—</span>;
  }
  return (
    <div className="xq-engine__pv">
      {parts.map((part, i) => (
        <span
          key={`${i}-${part}`}
          className={
            emphasizeFirst && i === 0
              ? "xq-engine__ply xq-engine__ply--best"
              : part === "…"
                ? "xq-engine__ply xq-engine__ply--muted"
                : "xq-engine__ply"
          }
        >
          {part}
        </span>
      ))}
    </div>
  );
}

export function EnginePanel({
  analyzing,
  onStart,
  onStop,
  onConfigure,
  lines,
  realEngine,
  thinkMode,
  fen,
  onPvClick,
}: EnginePanelProps) {
  const sorted = useMemo(
    () => [...lines].sort((a, b) => a.multipv - b.multipv),
    [lines],
  );
  const hero = sorted[0];
  const candidates = sorted.slice(1);
  const side = useMemo(() => sideFromFen(fen), [fen]);
  const depth = hero?.depth;
  const nodes = hero?.nodes;

  const heroParts = useMemo(
    () => (hero ? chinesePvParts(fen, hero.pv, HERO_PV_PLIES) : []),
    [fen, hero],
  );
  const bestMove = heroParts[0] && heroParts[0] !== "…" ? heroParts[0] : null;
  const heroContinuation = bestMove ? heroParts.slice(1) : heroParts;

  const candidateRendered = useMemo(
    () =>
      candidates.map((line) => {
        const parts = chinesePvParts(fen, line.pv, CAND_PV_PLIES);
        const first = parts[0] && parts[0] !== "…" ? parts[0] : null;
        return {
          ...line,
          first,
          rest: first ? parts.slice(1) : parts,
        };
      }),
    [candidates, fen],
  );

  const heroPlain =
    hero != null
      ? describeEval(toRedAdvantageCp(hero.scoreCp, side))
      : null;
  const heroNumeric =
    hero != null ? formatEval(hero.scoreCp, true) : null;

  return (
    <section className="xq-panel xq-engine" aria-label="引擎分析">
      <header className="xq-panel__head">
        <h2>引擎</h2>
        <div className="xq-engine__actions">
          <button
            type="button"
            className="xq-btn xq-btn--primary"
            disabled={analyzing}
            onClick={onStart}
          >
            开始分析
          </button>
          <button
            type="button"
            className="xq-btn"
            disabled={!analyzing}
            onClick={onStop}
          >
            停止
          </button>
          <button
            type="button"
            className="xq-btn xq-btn--icon"
            onClick={onConfigure}
            title="配置"
            aria-label="配置"
          >
            ⚙
          </button>
        </div>
      </header>

      <div className="xq-engine__status" aria-live="polite">
        <span className="xq-engine__status-main">
          {statusLabel(analyzing, realEngine, thinkMode)}
        </span>
        {(analyzing || sorted.length > 0) && depth != null ? (
          <span className="xq-engine__status-stats">
            深度 {depth}
            {nodes != null ? ` · ${(nodes / 1000).toFixed(nodes >= 10000 ? 0 : 1)}k` : ""}
          </span>
        ) : null}
      </div>

      {sorted.length === 0 ? (
        <p className="xq-engine__empty">等待引擎输出…</p>
      ) : (
        <>
          {hero ? (
            <button
              type="button"
              className={
                onPvClick
                  ? "xq-engine__hero xq-engine__hero--clickable"
                  : "xq-engine__hero"
              }
              aria-label="推荐着法"
              title={onPvClick ? "进入推演并走此着" : undefined}
              disabled={!onPvClick}
              onClick={() => onPvClick?.(hero)}
            >
              <div className="xq-engine__hero-top">
                <span className="xq-engine__hero-label">推荐</span>
                <span className="xq-engine__best">{bestMove ?? "—"}</span>
              </div>
              <div className="xq-engine__hero-eval">
                <span className="xq-engine__judgment">{heroPlain}</span>
                <span className="xq-engine__hero-meta">
                  {heroNumeric}
                  {depth != null ? ` · d${depth}` : ""}
                </span>
              </div>
              {heroContinuation.length > 0 ? (
                <PvTokens parts={heroContinuation} />
              ) : null}
            </button>
          ) : null}

          {candidateRendered.length > 0 ? (
            <ul className="xq-engine__lines">
              {candidateRendered.map((line) => (
                <li key={line.multipv}>
                  <button
                    type="button"
                    className={
                      onPvClick
                        ? "xq-engine__line xq-engine__line--clickable"
                        : "xq-engine__line"
                    }
                    title={onPvClick ? "进入推演并走此着" : undefined}
                    disabled={!onPvClick}
                    onClick={() => {
                      const raw = sorted.find((l) => l.multipv === line.multipv);
                      if (raw) onPvClick?.(raw);
                    }}
                  >
                    <span className="xq-engine__mpv">{line.multipv}</span>
                    <span className="xq-engine__score">
                      {formatEval(line.scoreCp, true)}
                    </span>
                    <span className="xq-engine__cand-move">
                      {line.first ?? "—"}
                    </span>
                    <PvTokens parts={line.rest} />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </section>
  );
}
