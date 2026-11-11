import { useEffect, useRef, useState } from "react";
import {
  connectCalibrate,
  connectPoll,
  connectSelectScheme,
  connectStart,
  connectStop,
} from "../engineBridge";

export type ConnectPanelProps = {
  onApplyFen: (fen: string) => void;
  onStatus: (msg: string) => void;
};

/**
 * Desktop 连线面板（P4 Wave B）：方案 / 标定 / 开始 / 暂停。
 * Tauri 内走 `xq_connect_win` MockCapture 会话；Windows 亦可另开 `xq-connect`。
 */
export function ConnectPanel({ onApplyFen, onStatus }: ConnectPanelProps) {
  const [scheme, setScheme] = useState("demo-mock");
  const [originX, setOriginX] = useState(0);
  const [originY, setOriginY] = useState(0);
  const [cell, setCell] = useState(32);
  const [running, setRunning] = useState(false);
  const [lastMsg, setLastMsg] = useState("");
  const onApplyFenRef = useRef(onApplyFen);
  const onStatusRef = useRef(onStatus);
  onApplyFenRef.current = onApplyFen;
  onStatusRef.current = onStatus;

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      void (async () => {
        const events = await connectPoll();
        for (const ev of events) {
          if (ev.kind === "boardFen" && ev.fen) {
            onApplyFenRef.current(ev.fen);
            setLastMsg(`BoardFen ${ev.fen.split(" ")[0]}`);
            onStatusRef.current(`连线 FEN · ${ev.fen.split(" ")[0]}`);
          } else if (ev.kind === "moveUci" && ev.uci) {
            setLastMsg(`MoveUci ${ev.uci}`);
            onStatusRef.current(`连线着法 ${ev.uci}`);
          } else if (ev.message) {
            setLastMsg(ev.message);
          }
        }
      })();
    }, 400);
    return () => window.clearInterval(id);
  }, [running]);

  const start = async () => {
    const okScheme = await connectSelectScheme(scheme);
    const okCal = await connectCalibrate({ originX, originY, cell });
    const okStart = await connectStart();
    if (!okScheme || !okCal || !okStart) {
      // Browser Vite preview — UI-only mock loop
      setRunning(true);
      const msg = `连线预览（无 Tauri）· ${scheme} · origin=(${originX},${originY}) cell=${cell}`;
      setLastMsg(msg);
      onStatus(msg);
      return;
    }
    setRunning(true);
    const msg = `连线已启动 · ${scheme}`;
    setLastMsg(msg);
    onStatus(msg);
  };

  const stop = async () => {
    setRunning(false);
    await connectStop();
    setLastMsg("连线已暂停");
    onStatus("连线已暂停");
  };

  const injectDemoFen = () => {
    const fen =
      "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";
    onApplyFen(fen);
    setLastMsg("已注入样例 FEN（开局）");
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
            onClick={() => void start()}
          >
            开始
          </button>
          <button
            type="button"
            className="xq-btn"
            disabled={!running}
            onClick={() => void stop()}
          >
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
        进程内 MockCapture poll；Windows 亦可 `xq-connect` stdio sidecar。
      </p>
    </section>
  );
}
