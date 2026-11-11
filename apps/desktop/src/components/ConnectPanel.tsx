import { useState } from "react";

export type ConnectPanelProps = {
  onApplyFen: (fen: string) => void;
  onStatus: (msg: string) => void;
};

/**
 * Desktop 连线面板（P4 Wave B）：方案 / 标定参数 / 模拟或 sidecar 推送。
 * Win32 真截窗在 Windows + `xq-connect` sidecar；此处驱动 FEN 进分析壳。
 */
export function ConnectPanel({ onApplyFen, onStatus }: ConnectPanelProps) {
  const [scheme, setScheme] = useState("demo-mock");
  const [originX, setOriginX] = useState(40);
  const [originY, setOriginY] = useState(40);
  const [cell, setCell] = useState(32);
  const [running, setRunning] = useState(false);
  const [lastMsg, setLastMsg] = useState("");

  const start = () => {
    setRunning(true);
    const msg = `连线已启动 · ${scheme} · origin=(${originX},${originY}) cell=${cell}`;
    setLastMsg(msg);
    onStatus(msg);
  };

  const stop = () => {
    setRunning(false);
    setLastMsg("连线已暂停");
    onStatus("连线已暂停");
  };

  const injectDemoFen = () => {
    const fen =
      "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";
    onApplyFen(fen);
    setLastMsg("已注入 sidecar 样例 FEN（开局）");
    onStatus("连线 → 分析壳：样例 FEN");
  };

  return (
    <section className="xq-panel" aria-label="连线">
      <header className="xq-panel__head">
        <h2>连线</h2>
        <div className="xq-engine__actions">
          <button
            type="button"
            className="xq-btn xq-btn--primary"
            disabled={running}
            onClick={start}
          >
            开始
          </button>
          <button type="button" className="xq-btn" disabled={!running} onClick={stop}>
            暂停
          </button>
        </div>
      </header>
      <div className="xq-engine__opts">
        <label>
          方案
          <select value={scheme} onChange={(e) => setScheme(e.target.value)}>
            <option value="demo-mock">demo-mock</option>
            <option value="custom">custom</option>
          </select>
        </label>
        <label>
          originX
          <input
            type="number"
            value={originX}
            onChange={(e) => setOriginX(Number(e.target.value) || 0)}
          />
        </label>
        <label>
          originY
          <input
            type="number"
            value={originY}
            onChange={(e) => setOriginY(Number(e.target.value) || 0)}
          />
        </label>
        <label>
          cell
          <input
            type="number"
            value={cell}
            onChange={(e) => setCell(Number(e.target.value) || 1)}
          />
        </label>
      </div>
      <button type="button" className="xq-btn" onClick={injectDemoFen}>
        注入样例 FEN
      </button>
      {lastMsg ? <p className="xq-engine__hint">{lastMsg}</p> : null}
      <p className="xq-engine__hint">
        Windows：`xq-connect` sidecar（stdio JSON）推送 BoardFen；本面板驱动分析。
      </p>
    </section>
  );
}
