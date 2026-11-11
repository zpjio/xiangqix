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
  /** When true, always show controls (used inside Settings). */
  embedded?: boolean;
};

/**
 * 连线面板 — v1.0 标为实验（进程内 MockCapture，非生产截窗）。
 * Win32 真窗 / 方案包属 v1.1+。
 */
export function ConnectPanel({
  onApplyFen,
  onStatus,
  embedded = false,
}: ConnectPanelProps) {
  const [open, setOpen] = useState(embedded);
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
            onStatusRef.current(`连线（实验）FEN · ${ev.fen.split(" ")[0]}`);
          } else if (ev.kind === "moveUci" && ev.uci) {
            setLastMsg(`MoveUci ${ev.uci}`);
            onStatusRef.current(`连线（实验）着法 ${ev.uci}`);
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
      setRunning(true);
      const msg = `连线实验预览（Mock）· ${scheme}`;
      setLastMsg(msg);
      onStatus(msg);
      return;
    }
    setRunning(true);
    const msg = `连线实验已启动（MockCapture，非真截窗）· ${scheme}`;
    setLastMsg(msg);
    onStatus(msg);
  };

  const stop = async () => {
    setRunning(false);
    await connectStop();
    setLastMsg("连线实验已暂停");
    onStatus("连线实验已暂停");
  };

  const injectDemoFen = () => {
    const fen =
      "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";
    onApplyFen(fen);
    setLastMsg("已注入样例 FEN（开局）");
    onStatus("连线（实验）→ 分析壳：样例 FEN");
  };

  const showBody = embedded || open;

  return (
    <section
      className={embedded ? "xq-connect xq-connect--embedded" : "xq-panel xq-connect"}
      aria-label="连线实验"
    >
      {!embedded ? (
        <header className="xq-panel__head">
          <h2>连线（实验）</h2>
          <button
            type="button"
            className="xq-btn"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
          >
            {open ? "收起" : "展开"}
          </button>
        </header>
      ) : null}
      {!showBody ? (
        <p className="xq-engine__hint">
          v1.0 非正式功能：当前为 Mock 演示。真截窗见后续版本。
        </p>
      ) : (
        <>
          <div className="xq-engine__actions xq-connect__actions">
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
          <div className="xq-engine__opts">
            <label>
              方案
              <select value={scheme} onChange={(e) => setScheme(e.target.value)}>
                <option value="demo-mock">演示模拟</option>
                <option value="custom">自定义</option>
              </select>
            </label>
            <label>
              原点 X
              <input
                type="number"
                value={originX}
                onChange={(e) => setOriginX(Number(e.target.value) || 0)}
              />
            </label>
            <label>
              原点 Y
              <input
                type="number"
                value={originY}
                onChange={(e) => setOriginY(Number(e.target.value) || 0)}
              />
            </label>
            <label>
              格宽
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
        </>
      )}
    </section>
  );
}
