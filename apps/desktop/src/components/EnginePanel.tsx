import { useEffect, useRef, useState } from "react";
import type { EngineOptionDto } from "../engineBridge";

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
  lines: MultiPvLine[];
  realEngine: boolean;
  multipv: number;
  onMultipv: (n: number) => void;
  thinkMode: ThinkMode;
  onThinkMode: (m: ThinkMode) => void;
  thinktimeSec: number;
  onThinktimeSec: (n: number) => void;
  thinkdepth: number;
  onThinkdepth: (n: number) => void;
  ponder: boolean;
  onPonder: (v: boolean) => void;
  options: EngineOptionDto[];
  onSetOption: (name: string, value: string) => void;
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

const OPTION_LABEL: Record<string, string> = {
  Threads: "线程",
  Hash: "哈希(MB)",
  EvalFile: "评估文件",
  MultiPV: "多变线路",
  Ponder: "后台思考",
};

export function EnginePanel({
  analyzing,
  onStart,
  onStop,
  lines,
  realEngine,
  multipv,
  onMultipv,
  thinkMode,
  onThinkMode,
  thinktimeSec,
  onThinktimeSec,
  thinkdepth,
  onThinkdepth,
  ponder,
  onPonder,
  options,
  onSetOption,
}: EnginePanelProps) {
  const hashfull = lines[0]?.hashfull;
  const writable = options.filter((o) =>
    ["Threads", "Hash", "EvalFile", "MultiPV", "Ponder"].includes(o.name),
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
        </div>
      </header>

      <div className="xq-engine__opts">
        <label>
          多变线路
          <select
            value={multipv}
            onChange={(e) => onMultipv(Number(e.target.value))}
          >
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label>
          思考方式
          <select
            value={thinkMode}
            onChange={(e) => onThinkMode(e.target.value as ThinkMode)}
          >
            <option value="infinite">持续分析</option>
            <option value="movetime">限时</option>
            <option value="depth">限深度</option>
          </select>
        </label>
        {thinkMode === "movetime" ? (
          <label>
            秒数
            <input
              type="number"
              min={1}
              max={60}
              value={thinktimeSec}
              onChange={(e) => onThinktimeSec(Number(e.target.value) || 1)}
            />
          </label>
        ) : null}
        {thinkMode === "depth" ? (
          <label>
            深度
            <input
              type="number"
              min={1}
              max={40}
              value={thinkdepth}
              onChange={(e) => onThinkdepth(Number(e.target.value) || 8)}
            />
          </label>
        ) : null}
        <label className="xq-engine__check">
          <input
            type="checkbox"
            checked={ponder}
            onChange={(e) => onPonder(e.target.checked)}
          />
          后台思考
        </label>
      </div>

      {writable.length > 0 ? (
        <div className="xq-engine__opts xq-engine__opts--engine">
          {writable.map((opt) => (
            <label key={opt.name}>
              {OPTION_LABEL[opt.name] ?? opt.name}
              <input
                type="text"
                defaultValue={opt.default ?? ""}
                title={`${opt.opt_type}${opt.min != null ? ` ${opt.min}..${opt.max}` : ""}`}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v) onSetOption(opt.name, v);
                }}
              />
            </label>
          ))}
          <p className="xq-engine__hint">
            共 {options.length} 项引擎选项 · 常用项失焦后写回
          </p>
        </div>
      ) : null}

      <p className="xq-engine__hint">
        {analyzing
          ? realEngine
            ? thinkMode === "infinite"
              ? "流式多变分析中…"
              : "引擎计算中…"
            : "预览 · 模拟多变"
          : realEngine
            ? "引擎已就绪"
            : "未配置引擎 · 请「配置引擎」"}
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
