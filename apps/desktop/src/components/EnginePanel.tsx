import { useEffect, useMemo, useRef, useState } from "react";
import { formatChinesePv } from "../notation";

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
};

const MOCK_PVS = [
  "h2e2 h9g7 h0g2",
  "b2e2 b9c7 b0c2",
  "a3a4 a9a8 a0a1",
];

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

function formatScore(cp: number): string {
  const pawns = (cp / 100).toFixed(2);
  return cp >= 0 ? `+${pawns}` : pawns;
}

/** UCI hashfull is 0–1000 (permille). */
function formatHashfull(h: number): string {
  return `${(h / 10).toFixed(h >= 100 ? 0 : 1)}%`;
}

function formatNodes(n: number): string {
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}亿`;
  if (n >= 10_000) {
    const wan = n / 10_000;
    return `${wan >= 100 ? wan.toFixed(0) : wan.toFixed(1)}万`;
  }
  return n.toLocaleString("zh-CN");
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

export function EnginePanel({
  analyzing,
  onStart,
  onStop,
  onConfigure,
  lines,
  realEngine,
  thinkMode,
  fen,
}: EnginePanelProps) {
  const hashfull = lines[0]?.hashfull;
  const depth = lines[0]?.depth;
  const nodes = lines[0]?.nodes;

  const rendered = useMemo(
    () =>
      lines.map((line) => ({
        ...line,
        pvZh: formatChinesePv(fen, line.pv, 12),
      })),
    [fen, lines],
  );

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
        {analyzing || lines.length > 0 ? (
          <span className="xq-engine__status-stats">
            {depth != null ? <span>深度 {depth}</span> : null}
            {nodes != null ? <span>{formatNodes(nodes)} 节点</span> : null}
            {hashfull != null ? (
              <span>哈希 {formatHashfull(hashfull)}</span>
            ) : null}
          </span>
        ) : null}
      </div>

      <ul className="xq-engine__lines">
        {rendered.length === 0 ? (
          <li className="xq-engine__empty">等待引擎输出…</li>
        ) : (
          rendered.map((line) => (
            <li key={line.multipv} className="xq-engine__line">
              <div className="xq-engine__line-head">
                <span className="xq-engine__mpv">{line.multipv}</span>
                <span className="xq-engine__score">
                  {formatScore(line.scoreCp)}
                </span>
                {line.depth !== depth ? (
                  <span className="xq-engine__meta">d{line.depth}</span>
                ) : null}
              </div>
              <p className="xq-engine__pv" title={line.pv}>
                {line.pvZh || line.pv}
              </p>
            </li>
          ))
        )}
      </ul>
    </section>
  );
}
