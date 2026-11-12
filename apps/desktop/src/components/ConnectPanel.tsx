import { useCallback, useEffect, useRef, useState } from "react";
import {
  connectArmPickDualOrigin,
  connectArmPickOrigin,
  connectArmPickWindow,
  connectAttachWindow,
  connectAutoDetect,
  connectCalibrate,
  connectCancelPick,
  connectCaptureMode,
  connectDeleteUserScheme,
  connectDetectTargets,
  connectExportSchemeZip,
  connectImportSchemeZip,
  connectListPlatforms,
  connectListUserSchemes,
  connectPlayMove,
  connectPoll,
  connectPollPick,
  connectPreviewFrame,
  connectSaveUserScheme,
  connectSchemeHealth,
  connectSelectScheme,
  connectSetClickInterval,
  connectSetLockSize,
  connectSetMintime,
  connectSetMoveGesture,
  connectSetSide,
  connectSetStableFrames,
  connectSetWaitAnimate,
  connectStart,
  connectStop,
  type ConnectDetectTargetDto,
  type ConnectPlatformDto,
  type ConnectPreviewDto,
  type ConnectSchemeDto,
  type ConnectSchemeHealthDto,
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
  embedded?: boolean;
  requestBestmove?: (fen: string) => Promise<string | null>;
  onSpectateFen?: (fen: string) => void;
  onConnectActiveChange?: (info: ConnectActiveInfo) => void;
};

type WizardStep = 1 | 2 | 3 | 4 | null;

function fenSide(fen: string): "w" | "b" | null {
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 2) return null;
  if (parts[1] === "w" || parts[1] === "b") return parts[1];
  return null;
}

function healthBadge(level?: string | null): string {
  if (level === "ok") return "可用";
  if (level === "warn") return "建议重采";
  if (level === "fail") return "不合格";
  return "未体检";
}

/**
 * 连线面板 — 极简四步向导 + 我的方案；高级项折叠。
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
  const [detectHits, setDetectHits] = useState<ConnectDetectTargetDto[]>([]);
  const [hwnd, setHwnd] = useState<number | "">("");
  const [attachedLabel, setAttachedLabel] = useState("");
  const [originX, setOriginX] = useState(0);
  const [originY, setOriginY] = useState(0);
  const [cell, setCell] = useState(32);
  const [running, setRunning] = useState(false);
  const [connectMode, setConnectMode] = useState<ConnectMode>("spectate");
  const [picking, setPicking] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [autoplay, setAutoplay] = useState(false);
  const [playAs, setPlayAs] = useState<"w" | "b">("w");
  const [sideHint, setSideHint] = useState<"w" | "b">("w");
  const [clickMs, setClickMs] = useState(150);
  const [mintimeMs, setMintimeMs] = useState(80);
  const [waitAnimateMs, setWaitAnimateMs] = useState(0);
  const [stableFrames, setStableFrames] = useState(2);
  const [lockSize, setLockSize] = useState(true);
  const [moveGesture, setMoveGesture] = useState<"click" | "drag">("click");
  const [unequalCells, setUnequalCells] = useState(false);
  const [captureMode, setCaptureMode] = useState("mock");
  const [lastMsg, setLastMsg] = useState("");
  const [wizardStep, setWizardStep] = useState<WizardStep>(null);
  const [userSchemes, setUserSchemes] = useState<ConnectSchemeDto[]>([]);
  const [activeScheme, setActiveScheme] = useState<ConnectSchemeDto | null>(
    null,
  );
  const [schemeName, setSchemeName] = useState("");
  const [preview, setPreview] = useState<ConnectPreviewDto | null>(null);
  const [health, setHealth] = useState<ConnectSchemeHealthDto | null>(null);
  const [openingHint, setOpeningHint] = useState("");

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

  const refreshUserSchemes = useCallback(async () => {
    const list = await connectListUserSchemes();
    setUserSchemes(list);
  }, []);

  useEffect(() => {
    void (async () => {
      const list = await connectListPlatforms();
      setPlatforms(list);
      const mode = await connectCaptureMode();
      setCaptureMode(mode);
      await refreshUserSchemes();
    })();
  }, [refreshUserSchemes]);

  useEffect(() => {
    const p = platforms.find((x) => x.id === platformId);
    if (p?.defaultCell) setCell(p.defaultCell);
    if (p?.assumeAnimation) {
      setWaitAnimateMs(120);
      void connectSetWaitAnimate(120);
    }
  }, [platformId, platforms]);

  useEffect(() => {
    onConnectActiveChangeRef.current?.({ running, mode: connectMode });
  }, [running, connectMode]);

  useEffect(() => {
    if (connectMode === "spectate") setAutoplay(false);
  }, [connectMode]);

  const applyAttach = useCallback(
    (nextHwnd: number, label: string, message: string) => {
      setHwnd(nextHwnd);
      setAttachedLabel(label || `HWND ${nextHwnd.toString(16)}`);
      setLastMsg(message);
      onStatus(message);
    },
    [onStatus],
  );

  const refreshPreview = useCallback(async () => {
    const p = await connectPreviewFrame();
    setPreview(p);
  }, []);

  useEffect(() => {
    if (!picking) return;
    const id = window.setInterval(() => {
      void (async () => {
        const res = await connectPollPick();
        if (!res) return;
        if (res.status === "waiting") {
          if (res.message) setLastMsg(res.message);
          return;
        }
        setPicking(false);
        if (res.status === "picked") {
          if (res.hwnd != null) {
            applyAttach(res.hwnd, res.title ?? "", res.message ?? "已点选");
          }
          if (res.originX != null && res.originY != null) {
            setOriginX(res.originX);
            setOriginY(res.originY);
            if (wizardStep === 2) setWizardStep(3);
          } else if (wizardStep === 1 && res.hwnd != null) {
            setWizardStep(2);
          }
          if (res.message) {
            setLastMsg(res.message);
            onStatusRef.current(res.message);
          }
          void refreshPreview();
        } else if (res.message) {
          setLastMsg(res.message);
          onStatusRef.current(res.message);
        }
      })();
    }, 50);
    return () => window.clearInterval(id);
  }, [applyAttach, picking, refreshPreview, wizardStep]);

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
            setLastMsg(`局面已更新`);
            onStatusRef.current(`连线 · 局面已更新`);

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
            setLastMsg(`着法 ${ev.uci}`);
            onStatusRef.current(`连线着法 ${ev.uci}`);
          } else if (ev.message) {
            setLastMsg(ev.message);
            if (
              ev.message.includes("重新拍摄") ||
              ev.message.includes("大小变了")
            ) {
              onStatusRef.current(ev.message);
            }
          }
        }
      })();
    }, 400);
    return () => window.clearInterval(id);
  }, [running]);

  const startPickWindow = async () => {
    const msg = await connectArmPickWindow();
    if (msg) {
      setLastMsg(msg);
      onStatus(msg);
    }
    setPicking(true);
  };

  const startPickOrigin = async () => {
    const msg = unequalCells
      ? await connectArmPickDualOrigin()
      : await connectArmPickOrigin(cell);
    if (msg) {
      setLastMsg(msg);
      onStatus(msg);
    }
    setPicking(true);
  };

  const cancelPick = async () => {
    await connectCancelPick();
    setPicking(false);
    setLastMsg("已取消点选");
    onStatus("已取消点选");
  };

  const beginConnectFlow = async () => {
    const hits = await connectDetectTargets();
    setDetectHits(hits);
    if (hits.length === 1) {
      const h = hits[0];
      setPlatformId(h.platformId);
      const msg = await connectAttachWindow(h.hwnd);
      applyAttach(h.hwnd, h.title, msg ?? "已附加");
      const forPlatform = userSchemes.filter((s) => s.platform === h.platformId);
      if (forPlatform.length > 0) {
        const best = forPlatform[0];
        if (best.healthLevel === "fail") {
          setLastMsg("已有方案不合格，请重新修改");
          onStatus("已有方案不合格，请重新修改");
          setWizardStep(2);
          setActiveScheme(best);
          return;
        }
        if (best.healthLevel === "warn") {
          const go = window.confirm(
            `${best.healthMessage ?? "当前方案可能不稳定"}。仍要连线，还是去修改？\n确定=仍要连线，取消=去修改`,
          );
          if (!go) {
            setWizardStep(2);
            setActiveScheme(best);
            return;
          }
        }
        await loadAndStartScheme(best);
        return;
      }
      setWizardStep(2);
      setSchemeName(
        `${h.platformName.replace(/\s+/g, "")}-${window.screen.width}x${window.screen.height}`,
      );
      return;
    }
    if (hits.length === 0) {
      setWizardStep(1);
      setLastMsg("未找到象棋窗口，请打开对局后再继续，或点选目标窗");
      onStatus("未找到象棋窗口");
      return;
    }
    setWizardStep(1);
    setLastMsg(`检测到 ${hits.length} 个窗口，请选择其一`);
  };

  const ensureAttachedForPlatform = async (
    platform: string,
  ): Promise<boolean> => {
    if (hwnd !== "") {
      const msg = await connectAttachWindow(Number(hwnd));
      if (msg) applyAttach(Number(hwnd), attachedLabel, msg);
      return true;
    }
    const hits = await connectDetectTargets();
    const match =
      hits.find((h) => h.platformId === platform && !h.experimental) ??
      hits.find((h) => h.platformId === platform) ??
      null;
    if (match) {
      const msg = await connectAttachWindow(match.hwnd);
      applyAttach(match.hwnd, match.title, msg ?? "已附加");
      setPlatformId(match.platformId);
      return true;
    }
    const res = await connectAutoDetect(platform);
    if (res?.hwnd != null) {
      const w = res.windows.find((x) => x.hwnd === res.hwnd);
      applyAttach(res.hwnd, w?.title ?? "", res.message);
      setWindows(res.windows);
      return true;
    }
    setLastMsg(
      res?.message ?? "请先点选目标棋盘窗口，再加载方案",
    );
    onStatus(res?.message ?? "请先点选目标棋盘窗口");
    setWizardStep(1);
    return false;
  };

  const loadAndStartScheme = async (scheme: ConnectSchemeDto) => {
    await connectSelectScheme({
      name: scheme.name,
      platform: scheme.platform,
      templatesDir: scheme.path,
    });
    setActiveScheme(scheme);
    setPlatformId(scheme.platform);
    const attached = await ensureAttachedForPlatform(scheme.platform);
    if (!attached) return;

    await connectSetLockSize(scheme.lockClientSize ?? true);
    await connectSetMoveGesture(
      scheme.moveGesture === "drag" ? "drag" : "click",
    );
    await connectSetMintime(mintimeMs);
    await connectSetWaitAnimate(waitAnimateMs);
    await connectSetStableFrames(stableFrames);
    if (connectMode === "play") {
      await connectSetClickInterval(clickMs);
    }
    const healthRes = await connectSchemeHealth(scheme.path);
    setHealth(healthRes);
    if (healthRes?.sideToMove === "w" || healthRes?.sideToMove === "b") {
      setSideHint(healthRes.sideToMove);
      await connectSetSide(healthRes.sideToMove);
    } else {
      await connectSetSide(sideHint);
    }
    if (healthRes?.level === "fail") {
      setLastMsg(healthRes.message);
      onStatus(healthRes.message);
      setWizardStep(2);
      return;
    }
    if (healthRes?.level === "warn") {
      const go = window.confirm(
        `${healthRes.message}\n仍要连线 / 取消去修改`,
      );
      if (!go) {
        setWizardStep(2);
        return;
      }
    }
    const started = await connectStart();
    setCaptureMode(await connectCaptureMode());
    setRunning(true);
    setWizardStep(null);
    const msg = started
      ? `已使用「${scheme.name}」开始连线`
      : `已开始 · ${scheme.name}`;
    setLastMsg(msg);
    onStatus(msg);
  };

  const wizardContinueWindow = async () => {
    if (hwnd !== "") {
      setWizardStep(2);
      void refreshPreview();
      return;
    }
    const res = await connectAutoDetect(platformId);
    if (res?.hwnd != null) {
      const w = res.windows.find((x) => x.hwnd === res.hwnd);
      applyAttach(res.hwnd, w?.title ?? "", res.message);
      setWindows(res.windows);
      setWizardStep(2);
      void refreshPreview();
      return;
    }
    setWindows(res?.windows ?? []);
    setLastMsg(res?.message ?? "请点选目标窗");
    onStatus(res?.message ?? "请点选目标窗");
  };

  const wizardSample = async () => {
    await connectCalibrate({ originX, originY, cell });
    await connectSetLockSize(lockSize);
    await connectSetMoveGesture(moveGesture);
    const name =
      schemeName.trim() ||
      `${platformId}-${window.screen.width}x${window.screen.height}`;
    setSchemeName(name);
    const saved = await connectSaveUserScheme({
      name,
      platform: platformId,
      lockClientSize: lockSize,
      moveGesture,
      sample: true,
    });
    if (!saved) {
      setLastMsg("拍摄或保存失败，请确认已定位且窗口可见");
      onStatus("拍摄失败");
      return;
    }
    setActiveScheme(saved);
    await refreshUserSchemes();
    const h = await connectSchemeHealth(saved.path);
    setHealth(h);
    if (h?.openingMessage) setOpeningHint(h.openingMessage);
    if (h?.sideToMove === "w" || h?.sideToMove === "b") {
      setSideHint(h.sideToMove);
      await connectSetSide(h.sideToMove);
    }
    const statusText = h?.openingMessage
      ? `${h.openingMessage} · 已认出 ${h.pieceCount} 子`
      : `已采样并保存「${saved.name}」`;
    setLastMsg(statusText);
    onStatus(statusText);
    setWizardStep(4);
    void refreshPreview();
  };

  const wizardSaveAndStart = async (startAfter: boolean) => {
    if (!activeScheme) {
      await wizardSample();
    }
    const scheme = activeScheme;
    if (!scheme && !activeScheme) {
      // sample sets activeScheme async — reload list
      await refreshUserSchemes();
    }
    const list = await connectListUserSchemes();
    const use =
      list.find((s) => s.name === schemeName) ??
      list[0] ??
      activeScheme;
    if (!use) {
      setLastMsg("没有可保存的方案");
      return;
    }
    setActiveScheme(use);
    setWizardStep(null);
    if (startAfter) {
      await loadAndStartScheme(use);
    } else {
      setLastMsg(`已保存「${use.name}」`);
      onStatus(`已保存「${use.name}」`);
    }
  };

  const stop = async () => {
    setRunning(false);
    await connectStop();
    setLastMsg("连线已暂停");
    onStatus("连线已暂停");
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
          观棋 / 对弈 · 开始连线自动识窗
          {captureMode === "mock" ? "（非 Windows 为 Mock）" : ""}
        </p>
      ) : (
        <>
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
              下一手
              <select
                value={sideHint}
                onChange={(e) => {
                  const s = e.target.value as "w" | "b";
                  setSideHint(s);
                  void connectSetSide(s);
                }}
              >
                <option value="w">红方</option>
                <option value="b">黑方</option>
              </select>
            </label>
          </div>

          {activeScheme ? (
            <p className="xq-engine__hint">
              使用方案「{activeScheme.name}」· {healthBadge(activeScheme.healthLevel)}
              {" · "}
              <button
                type="button"
                className="xq-btn xq-btn--link"
                disabled={running}
                onClick={() => {
                  setWizardStep(2);
                  setSchemeName(activeScheme.name);
                }}
              >
                更换/重新拍摄
              </button>
            </p>
          ) : (
            <p className="xq-engine__hint">
              {attachedLabel
                ? `已附加：${attachedLabel}`
                : "尚未附加目标窗口"}
              {originX || originY
                ? ` · 原点 (${originX},${originY})`
                : ""}
            </p>
          )}

          {wizardStep != null ? (
            <div className="xq-connect-wizard" aria-label="连线向导">
              <ol className="xq-connect-wizard__steps">
                <li className={wizardStep >= 1 ? "is-on" : ""}>窗口</li>
                <li className={wizardStep >= 2 ? "is-on" : ""}>定位</li>
                <li className={wizardStep >= 3 ? "is-on" : ""}>拍摄</li>
                <li className={wizardStep >= 4 ? "is-on" : ""}>保存</li>
              </ol>

              {wizardStep === 1 ? (
                <div className="xq-connect-wizard__body">
                  <h3>找到象棋窗口</h3>
                  <p>请打开对局或观战窗口，然后点继续。我们会自动寻找。</p>
                  {detectHits.length > 1 ? (
                    <label>
                      选择窗口
                      <select
                        value={hwnd === "" ? "" : String(hwnd)}
                        onChange={(e) => {
                          const v = e.target.value
                            ? Number(e.target.value)
                            : "";
                          setHwnd(v);
                          if (v !== "") {
                            const hit = detectHits.find((x) => x.hwnd === v);
                            if (hit) {
                              setPlatformId(hit.platformId);
                              void connectAttachWindow(v).then((msg) => {
                                applyAttach(v, hit.title, msg ?? "");
                              });
                            }
                          }
                        }}
                      >
                        <option value="">（请选择）</option>
                        {detectHits.map((h) => (
                          <option key={`${h.platformId}-${h.hwnd}`} value={h.hwnd}>
                            {h.platformName} · {h.title.slice(0, 36)}
                            {h.experimental ? "（实验）" : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <div className="xq-engine__actions xq-connect__actions">
                    <button
                      type="button"
                      className="xq-btn xq-btn--primary"
                      disabled={picking}
                      onClick={() => void wizardContinueWindow()}
                    >
                      继续
                    </button>
                    <button
                      type="button"
                      className="xq-btn"
                      disabled={picking}
                      onClick={() => void startPickWindow()}
                      title="用鼠标点一下棋盘窗口"
                    >
                      用鼠标点一下棋盘窗口
                    </button>
                    {picking ? (
                      <button
                        type="button"
                        className="xq-btn"
                        onClick={() => void cancelPick()}
                      >
                        取消点选
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {wizardStep === 2 ? (
                <div className="xq-connect-wizard__body">
                  <h3>对准棋盘</h3>
                  <p>
                    点客户端棋盘<strong>左下角红方車</strong>的中心。
                  </p>
                  <label className="xq-connect-wizard__check">
                    <input
                      type="checkbox"
                      checked={unequalCells}
                      onChange={(e) => setUnequalCells(e.target.checked)}
                    />{" "}
                    棋盘格子宽高不同（需再点右上角黑車）
                  </label>
                  {preview?.previewDataUrl ? (
                    <div className="xq-connect-preview">
                      <img
                        src={preview.previewDataUrl}
                        alt="截图预览"
                        width={240}
                      />
                      <span>
                        {preview.width}×{preview.height}
                        {preview.originX != null
                          ? ` · 原点 (${preview.originX},${preview.originY})`
                          : ""}
                      </span>
                    </div>
                  ) : null}
                  <div className="xq-engine__actions xq-connect__actions">
                    <button
                      type="button"
                      className="xq-btn xq-btn--primary"
                      disabled={picking}
                      onClick={() => void startPickOrigin()}
                    >
                      我去点击
                    </button>
                    <button
                      type="button"
                      className="xq-btn"
                      onClick={() => void refreshPreview()}
                    >
                      刷新预览
                    </button>
                    <button
                      type="button"
                      className="xq-btn"
                      onClick={() => setWizardStep(3)}
                      disabled={!originX && !originY}
                    >
                      下一步
                    </button>
                    {picking ? (
                      <button
                        type="button"
                        className="xq-btn"
                        onClick={() => void cancelPick()}
                      >
                        取消点选
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {wizardStep === 3 ? (
                <div className="xq-connect-wizard__body">
                  <h3>拍一张开局样子</h3>
                  <p>
                    请把棋盘摆成<strong>开局</strong>（或刚开局），点「拍摄」。用来记住棋子长什么样。
                  </p>
                  {openingHint ? (
                    <p className="xq-engine__hint">{openingHint}</p>
                  ) : null}
                  {health ? (
                    <p className="xq-engine__hint">
                      体检：{healthBadge(health.level)} · {health.message}
                    </p>
                  ) : null}
                  <div className="xq-engine__actions xq-connect__actions">
                    <button
                      type="button"
                      className="xq-btn xq-btn--primary"
                      onClick={() => void wizardSample()}
                    >
                      拍摄
                    </button>
                    <button
                      type="button"
                      className="xq-btn"
                      onClick={() => setWizardStep(2)}
                    >
                      上一步
                    </button>
                  </div>
                </div>
              ) : null}

              {wizardStep === 4 ? (
                <div className="xq-connect-wizard__body">
                  <h3>起个名字保存</h3>
                  <label>
                    方案名称
                    <input
                      type="text"
                      value={schemeName}
                      onChange={(e) => setSchemeName(e.target.value)}
                    />
                  </label>
                  <label className="xq-connect-wizard__check">
                    <input
                      type="checkbox"
                      checked={lockSize}
                      onChange={(e) => setLockSize(e.target.checked)}
                    />{" "}
                    锁定窗口大小（变了就提示重采）
                  </label>
                  {connectMode === "play" ? (
                    <label>
                      走棋方式
                      <select
                        value={moveGesture}
                        onChange={(e) =>
                          setMoveGesture(e.target.value as "click" | "drag")
                        }
                      >
                        <option value="click">点按棋子</option>
                        <option value="drag">拖动棋子</option>
                      </select>
                    </label>
                  ) : null}
                  {health ? (
                    <p className="xq-engine__hint">
                      {health.level === "ok"
                        ? "方案看起来正常"
                        : health.message}
                      {health.openingMessage
                        ? ` · ${health.openingMessage}`
                        : ""}
                    </p>
                  ) : null}
                  <div className="xq-engine__actions xq-connect__actions">
                    <button
                      type="button"
                      className="xq-btn xq-btn--primary"
                      onClick={() => void wizardSaveAndStart(true)}
                    >
                      保存并开始
                    </button>
                    <button
                      type="button"
                      className="xq-btn"
                      onClick={() => void wizardSaveAndStart(false)}
                    >
                      仅保存
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="xq-engine__actions xq-connect__actions">
              <button
                type="button"
                className="xq-btn xq-btn--primary"
                disabled={running || picking}
                onClick={() => void beginConnectFlow()}
              >
                开始连线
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
                disabled={running}
                onClick={() => {
                  setWizardStep(1);
                  void beginConnectFlow();
                }}
              >
                新建方案
              </button>
            </div>
          )}

          {userSchemes.length > 0 && wizardStep == null ? (
            <div className="xq-connect-schemes">
              <h3 className="xq-connect-schemes__title">我的方案</h3>
              <ul>
                {userSchemes.map((s) => (
                  <li key={s.path}>
                    <button
                      type="button"
                      className="xq-btn"
                      disabled={running}
                      onClick={() => void loadAndStartScheme(s)}
                    >
                      {s.name}
                    </button>
                    <span className="xq-engine__hint">
                      {healthBadge(s.healthLevel)} · {s.platform}
                    </span>
                    <button
                      type="button"
                      className="xq-btn"
                      disabled={running}
                      onClick={() =>
                        void connectExportSchemeZip(s.path).then((p) => {
                          if (p) {
                            setLastMsg(`已导出 ${p}`);
                            onStatus(`已导出 ${p}`);
                          }
                        })
                      }
                    >
                      导出
                    </button>
                    <button
                      type="button"
                      className="xq-btn"
                      disabled={running}
                      onClick={() =>
                        void connectDeleteUserScheme(s.path).then((ok) => {
                          if (ok) void refreshUserSchemes();
                        })
                      }
                    >
                      删除
                    </button>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className="xq-btn"
                disabled={running}
                onClick={() =>
                  void connectImportSchemeZip().then((s) => {
                    if (s) {
                      void refreshUserSchemes();
                      setLastMsg(`已导入「${s.name}」`);
                    }
                  })
                }
              >
                导入方案
              </button>
            </div>
          ) : null}

          <div className="xq-engine__actions xq-connect__actions">
            <button
              type="button"
              className="xq-btn"
              onClick={() => setShowAdvanced((v) => !v)}
            >
              {showAdvanced ? "收起更多设置" : "更多设置"}
            </button>
          </div>

          {showAdvanced ? (
            <div className="xq-engine__opts">
              <label>
                平台
                <select
                  value={platformId}
                  onChange={(e) => setPlatformId(e.target.value)}
                >
                  {platforms.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName}
                      {p.experimental ? "（实验）" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                窗口列表
                <select
                  value={hwnd === "" ? "" : String(hwnd)}
                  onChange={(e) => {
                    const v = e.target.value ? Number(e.target.value) : "";
                    setHwnd(v);
                    if (v !== "") {
                      const w = windows.find((x) => x.hwnd === v);
                      void connectAttachWindow(v).then((msg) => {
                        if (msg) applyAttach(v, w?.title ?? "", msg);
                      });
                    }
                  }}
                >
                  <option value="">（未选择）</option>
                  {windows.map((w) => (
                    <option key={w.hwnd} value={w.hwnd}>
                      {w.title.slice(0, 40)}
                      {w.exeName ? ` · ${w.exeName}` : ""}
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
                稳定帧数
                <input
                  type="number"
                  value={stableFrames}
                  onChange={(e) => {
                    const n = Number(e.target.value) || 2;
                    setStableFrames(n);
                    void connectSetStableFrames(n);
                  }}
                />
              </label>
              <label>
                mintime ms
                <input
                  type="number"
                  value={mintimeMs}
                  onChange={(e) => {
                    const n = Number(e.target.value) || 0;
                    setMintimeMs(n);
                    void connectSetMintime(n);
                  }}
                />
              </label>
              <label>
                等动画 ms
                <input
                  type="number"
                  value={waitAnimateMs}
                  onChange={(e) => {
                    const n = Number(e.target.value) || 0;
                    setWaitAnimateMs(n);
                    void connectSetWaitAnimate(n);
                  }}
                />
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
                      onChange={(e) =>
                        setPlayAs(e.target.value as "w" | "b")
                      }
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
              ) : null}
            </div>
          ) : null}
          {lastMsg ? <p className="xq-engine__hint">{lastMsg}</p> : null}
        </>
      )}
    </section>
  );
}
