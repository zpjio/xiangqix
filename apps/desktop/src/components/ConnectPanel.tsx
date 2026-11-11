import { useCallback, useEffect, useRef, useState } from "react";
import {
  connectAttachWindow,
  connectCalibrate,
  connectCaptureMode,
  connectListPlatforms,
  connectListWindows,
  connectPlayMove,
  connectPoll,
  connectSampleTemplates,
  connectSelectScheme,
  connectSetClickInterval,
  connectSetSide,
  connectStart,
  connectStop,
  type ConnectPlatformDto,
  type ConnectWindowDto,
} from "../engineBridge";

export type ConnectMode = "spectate" | "play";

export type ConnectActiveInfo = {
  running: boolean;
  mode: ConnectMode;
};

export type ConnectPanelProps = {
  onApplyFen: (fen: string) => void;
  onStatus: (msg: string) => void;
  /** When true, always show controls (used inside Settings). */
  embedded?: boolean;
  /** Short analyze → bestmove for auto-move. Return null to skip play. */
  requestBestmove?: (fen: string) => Promise<string | null>;
  /** Spectate: load FEN then continuous engine analysis (no clicks). */
  onSpectateFen?: (fen: string) => void;
  /** Notify parent when connect running/mode changes (board lock). */
  onConnectActiveChange?: (info: ConnectActiveInfo) => void;
};

function fenSide(fen: string): "w" | "b" | null {
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 2) return null;
  if (parts[1] === "w" || parts[1] === "b") return parts[1];
  return null;
}

/**
 * 连线面板 — 观棋（默认）/ 对弈识别；可选自动走棋。
 */
export function ConnectPanel({
  onApplyFen,
  onStatus,
  embedded = false,
  requestBestmove,
  onSpectateFen,
  onConnectActiveChange,
}: ConnectPanelProps) {
  const [open, setOpen] = useState(embedded);
  const [platforms, setPlatforms] = useState<ConnectPlatformDto[]>([]);
  const [platformId, setPlatformId] = useState("tiantian_pc");
  const [windows, setWindows] = useState<ConnectWindowDto[]>([]);
  const [hwnd, setHwnd] = useState<number | "">("");
  const [originX, setOriginX] = useState(0);
  const [originY, setOriginY] = useState(0);
  const [cell, setCell] = useState(32);
  const [running, setRunning] = useState(false);
  const [connectMode, setConnectMode] = useState<ConnectMode>("spectate");
  const [autoplay, setAutoplay] = useState(false);
  const [playAs, setPlayAs] = useState<"w" | "b">("w");
  const [sideHint, setSideHint] = useState<"w" | "b">("w");
  const [clickMs, setClickMs] = useState(150);
  const [captureMode, setCaptureMode] = useState("mock");
  const [lastMsg, setLastMsg] = useState("");
  const onApplyFenRef = useRef(onApplyFen);
  const onStatusRef = useRef(onStatus);
  const requestBestmoveRef = useRef(requestBestmove);
  const onSpectateFenRef = useRef(onSpectateFen);
  const onConnectActiveChangeRef = useRef(onConnectActiveChange);
  const autoplayRef = useRef(autoplay);
  const playAsRef = useRef(playAs);
  const connectModeRef = useRef(connectMode);
  const playingRef = useRef(false);
  onApplyFenRef.current = onApplyFen;
  onStatusRef.current = onStatus;
  requestBestmoveRef.current = requestBestmove;
  onSpectateFenRef.current = onSpectateFen;
  onConnectActiveChangeRef.current = onConnectActiveChange;
  autoplayRef.current = autoplay;
  playAsRef.current = playAs;
  connectModeRef.current = connectMode;

  useEffect(() => {
    void (async () => {
      const list = await connectListPlatforms();
      setPlatforms(list);
      const mode = await connectCaptureMode();
      setCaptureMode(mode);
    })();
  }, []);

  useEffect(() => {
    const p = platforms.find((x) => x.id === platformId);
    if (p?.defaultCell) setCell(p.defaultCell);
  }, [platformId, platforms]);

  useEffect(() => {
    onConnectActiveChangeRef.current?.({ running, mode: connectMode });
  }, [running, connectMode]);

  useEffect(() => {
    if (connectMode === "spectate") {
      setAutoplay(false);
    }
  }, [connectMode]);

  const refreshWindows = useCallback(async () => {
    const list = await connectListWindows(platformId);
    setWindows(list);
    if (list.length === 1) setHwnd(list[0].hwnd);
  }, [platformId]);

  const applySide = useCallback(async (side: "w" | "b") => {
    setSideHint(side);
    await connectSetSide(side);
  }, []);

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      void (async () => {
        const events = await connectPoll();
        for (const ev of events) {
          if (ev.kind === "boardFen" && ev.fen) {
            onApplyFenRef.current(ev.fen);
            const side = fenSide(ev.fen);
            if (side) setSideHint(side);
            setLastMsg(`BoardFen ${ev.fen.split(" ")[0]}`);
            onStatusRef.current(`连线 FEN · ${ev.fen.split(" ")[0]}`);

            if (connectModeRef.current === "spectate") {
              onSpectateFenRef.current?.(ev.fen);
              continue;
            }

            if (
              autoplayRef.current &&
              side &&
              side === playAsRef.current &&
              requestBestmoveRef.current &&
              !playingRef.current
            ) {
              playingRef.current = true;
              try {
                const bm = await requestBestmoveRef.current(ev.fen);
                if (bm) {
                  const ok = await connectPlayMove(bm);
                  const msg = ok ? `自动走棋 ${bm}` : `自动走棋失败 ${bm}`;
                  setLastMsg(msg);
                  onStatusRef.current(msg);
                }
              } finally {
                playingRef.current = false;
              }
            }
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
    const platform = platforms.find((p) => p.id === platformId);
    const name = platform?.displayName ?? platformId;
    await connectSelectScheme({
      name,
      platform: platformId,
      templatesDir: "",
    });
    if (hwnd !== "") {
      const attachMsg = await connectAttachWindow(Number(hwnd));
      if (attachMsg) {
        setLastMsg(attachMsg);
        onStatus(attachMsg);
      }
    }
    await connectCalibrate({ originX, originY, cell });
    await connectSetSide(sideHint);
    if (connectMode === "play") {
      await connectSetClickInterval(clickMs);
    }
    const started = await connectStart();
    const mode = await connectCaptureMode();
    setCaptureMode(mode);
    setRunning(true);
    const modeLabel = connectMode === "spectate" ? "观棋" : "对弈";
    const msg =
      started ??
      `连线已启动 · ${modeLabel} · ${platformId} · capture=${mode}`;
    setLastMsg(msg);
    onStatus(msg);
  };

  const stop = async () => {
    setRunning(false);
    await connectStop();
    setLastMsg("连线已暂停");
    onStatus("连线已暂停");
  };

  const sample = async () => {
    const n = await connectSampleTemplates(true);
    const msg =
      n == null
        ? "模板采样失败（需先标定且可截帧）"
        : `已采样 ${n} 个棋子模板并写入方案目录`;
    setLastMsg(msg);
    onStatus(msg);
  };

  const injectDemoFen = () => {
    const fen =
      "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";
    onApplyFen(fen);
    setSideHint("w");
    void connectSetSide("w");
    setLastMsg("已注入样例 FEN（开局）");
    onStatus("连线 → 分析壳：样例 FEN");
    if (connectMode === "spectate" && running) {
      onSpectateFen?.(fen);
    }
  };

  const showBody = embedded || open;

  return (
    <section
      className={
        embedded ? "xq-connect xq-connect--embedded" : "xq-panel xq-connect"
      }
      aria-label="连线"
    >
      {!embedded ? (
        <header className="xq-panel__head">
          <h2>连线</h2>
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
          观棋 / 对弈 · capture={captureMode}
          {captureMode === "mock" ? "（非 Windows 真窗时为 Mock）" : ""}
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
            <button
              type="button"
              className="xq-btn"
              onClick={() => void refreshWindows()}
            >
              刷新窗口
            </button>
          </div>
          <div className="xq-engine__opts">
            <label>
              模式
              <select
                value={connectMode}
                disabled={running}
                onChange={(e) =>
                  setConnectMode(e.target.value as ConnectMode)
                }
              >
                <option value="spectate">观棋（分析）</option>
                <option value="play">对弈识别</option>
              </select>
            </label>
            <label>
              平台
              <select
                value={platformId}
                onChange={(e) => setPlatformId(e.target.value)}
              >
                {platforms.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName}
                  </option>
                ))}
              </select>
            </label>
            <label>
              窗口
              <select
                value={hwnd === "" ? "" : String(hwnd)}
                onChange={(e) =>
                  setHwnd(e.target.value ? Number(e.target.value) : "")
                }
              >
                <option value="">（未选择）</option>
                {windows.map((w) => (
                  <option key={w.hwnd} value={w.hwnd}>
                    {w.title.slice(0, 48)}
                  </option>
                ))}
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
            <label>
              下一手
              <select
                value={sideHint}
                onChange={(e) =>
                  void applySide(e.target.value as "w" | "b")
                }
              >
                <option value="w">红方</option>
                <option value="b">黑方</option>
              </select>
            </label>
            {connectMode === "play" ? (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={autoplay}
                    onChange={(e) => setAutoplay(e.target.checked)}
                  />{" "}
                  自动走棋
                </label>
                <label>
                  执
                  <select
                    value={playAs}
                    onChange={(e) => setPlayAs(e.target.value as "w" | "b")}
                  >
                    <option value="w">红</option>
                    <option value="b">黑</option>
                  </select>
                </label>
                <label>
                  点击间隔 ms
                  <input
                    type="number"
                    value={clickMs}
                    onChange={(e) =>
                      setClickMs(Number(e.target.value) || 150)
                    }
                  />
                </label>
              </>
            ) : (
              <p className="xq-engine__hint">
                观棋：镜像局面并持续引擎分析；不自动点击客户端。
              </p>
            )}
          </div>
          <div className="xq-engine__actions xq-connect__actions">
            <button
              type="button"
              className="xq-btn"
              onClick={() => void sample()}
            >
              开局采样模板
            </button>
            <button type="button" className="xq-btn" onClick={injectDemoFen}>
              注入样例 FEN
            </button>
          </div>
          {lastMsg ? <p className="xq-engine__hint">{lastMsg}</p> : null}
        </>
      )}
    </section>
  );
}
