import { useEffect, useRef, useState } from "react";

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

export function EnginePanel({
  analyzing,
  onStart,
  onStop,
  onConfigure,
  lines,
  realEngine,
  thinkMode,
}: EnginePanelProps) {
  const hashfull = lines[0]?.hashfull;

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

      <p className="xq-engine__hint">
        {analyzing
          ? realEngine
            ? thinkMode === "infinite"
              ? "流式多变分析中…"
              : "引擎计算中…"
            : "预览 · 模拟多变"
          : realEngine
            ? "引擎已就绪"
            : "未配置引擎 · 请打开配置"}
        {hashfull != null ? ` · 哈希占用 ${hashfull}` : ""}
      </p>
      <ul className="xq-engine__lines">
        {lines.length === 0 ? (
          <li className="xq-engine__empty">等待引擎输出…</li>
        ) : (
          lines.map((line) => (
            <li key={line.multipv} className="xq-engine__line">
              <span className="xq-engine__mpv">#{line.multipv}</span>
              <span className="xq-engine__score">{formatScore(line.scoreCp)}</span>
              <span className="xq-engine__meta">
                深度{line.depth} · {line.nodes.toLocaleString()}节点
                {line.hashfull != null ? ` · 哈希${line.hashfull}` : ""}
              </span>
              <span className="xq-engine__pv">{line.pv}</span>
            </li>
          ))
        )}
      </ul>
    </section>
  );
}
