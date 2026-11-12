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
  if (level === "warn") return "建议重拍";
  if (level === "fail") return "需重做";
  return "";
}

/** Drop HWND / capture jargon from status lines shown on the default path. */
function plainStatus(raw: string): string {
  return raw
    .replace(/\s*·\s*Win32\s*截窗/gi, "")
    .replace(/\s*·\s*当前为\s*MockCapture/gi, "（预览模式）")
    .replace(/\s*\(0x[0-9a-f]+\)/gi, "")
    .replace(/\bHWND\s+[0-9a-fx]+\b/gi, "")
    .replace(/\bcapture\s*=\s*\w+/gi, "")
    .replace(/\s*·\s*started\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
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
      const title = label.trim() || "象棋窗口";
      setAttachedLabel(title);
      const msg = plainStatus(message) || `已连上「${title}」`;
      setLastMsg(msg);
      onStatus(msg);
    },
    [onStatus],
  );

  const platformLabel = useCallback(
    (id: string) => platforms.find((p) => p.id === id)?.displayName ?? id,
    [platforms],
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
            // Keep move signal quiet on the status bar (FEN update already speaks).
          } else if (ev.message) {
            const userFacing =
              ev.message.includes("重新拍摄") ||
              ev.message.includes("大小变了") ||
              ev.message.includes("最小化") ||
              ev.message.includes("过暗") ||
              ev.message.includes("过亮");
            if (userFacing) {
              const msg = plainStatus(ev.message);
              setLastMsg(msg);
              onStatusRef.current(msg);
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
    setLastMsg("已取消");
    onStatus("已取消");
  };

  const beginConnectFlow = async () => {
    const hits = await connectDetectTargets();
    setDetectHits(hits);
    if (hits.length === 1) {
      const h = hits[0];
      setPlatformId(h.platformId);
      const msg = await connectAttachWindow(h.hwnd);
      applyAttach(h.hwnd, h.title, msg ?? `已连上「${h.title}」`);
      const forPlatform = userSchemes.filter((s) => s.platform === h.platformId);
      if (forPlatform.length > 0) {
        const best = forPlatform[0];
        if (best.healthLevel === "fail") {
          const tip = `「${best.name}」需要重新对准或拍摄`;
          setLastMsg(tip);
          onStatus(tip);
          setWizardStep(2);
          setActiveScheme(best);
          return;
        }
        if (best.healthLevel === "warn") {
          const go = window.confirm(
            `「${best.name}」可能不太稳。\n确定：仍要连线\n取消：先去修改`,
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
      const tip = "没找到象棋窗口。请先打开对局，再点继续；或点一下棋盘窗口。";
      setLastMsg(tip);
      onStatus(tip);
      return;
    }
    setWizardStep(1);
    setLastMsg(`找到 ${hits.length} 个窗口，请选一个`);
  };

  /**
   * Always re-bind a live client window for the scheme's platform.
   * Prefer fresh detect over a stale hwnd from another app.
   */
  const ensureAttachedForPlatform = async (
    platform: string,
  ): Promise<boolean> => {
    const hits = await connectDetectTargets();
    setDetectHits(hits);
    const match =
      hits.find((h) => h.platformId === platform && !h.experimental) ??
      hits.find((h) => h.platformId === platform) ??
      null;
    if (match) {
      const msg = await connectAttachWindow(match.hwnd);
      applyAttach(match.hwnd, match.title, msg ?? `已连上「${match.title}」`);
      setPlatformId(match.platformId);
      const mode = await connectCaptureMode();
      setCaptureMode(mode);
      return true;
    }

    const res = await connectAutoDetect(platform);
    if (res?.hwnd != null) {
      const w = res.windows.find((x) => x.hwnd === res.hwnd);
      applyAttach(res.hwnd, w?.title ?? "", res.message);
      setWindows(res.windows);
      const mode = await connectCaptureMode();
      setCaptureMode(mode);
      return true;
    }

    // Last resort: previously selected hwnd (may be wrong platform).
    if (hwnd !== "") {
      const msg = await connectAttachWindow(Number(hwnd));
      applyAttach(
        Number(hwnd),
        attachedLabel || "象棋窗口",
        msg ?? "已连上窗口",
      );
      const mode = await connectCaptureMode();
      setCaptureMode(mode);
      return true;
    }

    const tip =
      "请先打开对应客户端，或点一下棋盘窗口，再使用这个方案。";
    setLastMsg(tip);
    onStatus(tip);
    setWizardStep(1);
    return false;
  };

  const loadAndStartScheme = async (scheme: ConnectSchemeDto) => {
    setLastMsg(`正在连上「${scheme.name}」…`);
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
    if (!healthRes) {
      const tip = "检查方案失败。请确认窗口已打开，或重新对准后再试。";
      setLastMsg(tip);
      onStatus(tip);
      setWizardStep(2);
      return;
    }
    setHealth(healthRes);
    if (healthRes?.sideToMove === "w" || healthRes?.sideToMove === "b") {
      setSideHint(healthRes.sideToMove);
      await connectSetSide(healthRes.sideToMove);
    } else {
      await connectSetSide(sideHint);
    }
    if (healthRes?.level === "fail") {
      const tip = healthRes.message || `「${scheme.name}」需要重新对准或拍摄`;
      setLastMsg(tip);
      onStatus(tip);
      setWizardStep(2);
      return;
    }
    if (healthRes?.level === "warn") {
      const go = window.confirm(
        `「${scheme.name}」可能不太稳。\n确定：仍要连线\n取消：先去修改`,
      );
      if (!go) {
        setWizardStep(2);
        return;
      }
    }
    const started = await connectStart();
    const mode = await connectCaptureMode();
    setCaptureMode(mode);
    setRunning(true);
    setWizardStep(null);
    const previewNote =
      mode === "mock" ? "（当前为预览，无法截真实窗口）" : "";
    const msg =
      plainStatus(started ?? "") ||
      `已用「${scheme.name}」开始连线${previewNote}`;
    const finalMsg = previewNote && !msg.includes("预览") ? `${msg}${previewNote}` : msg;
    setLastMsg(finalMsg);
    onStatus(finalMsg);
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
    const tip = plainStatus(res?.message ?? "") || "没找到窗口，请点一下棋盘窗口";
    setLastMsg(tip);
    onStatus(tip);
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
          点「开始连线」自动找窗；第一次会引导对准棋盘并保存方案
          {captureMode === "mock" ? "（预览模式）" : ""}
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
                <option value="spectate">观棋（只分析）</option>
                <option value="play">对弈（可自动走）</option>
              </select>
            </label>
            <label>
              轮到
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
              方案「{activeScheme.name}」
              {healthBadge(activeScheme.healthLevel)
                ? ` · ${healthBadge(activeScheme.healthLevel)}`
                : ""}
              {attachedLabel ? ` · 窗口「${attachedLabel}」` : ""}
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
                重新对准
              </button>
            </p>
          ) : (
            <p className="xq-engine__hint">
              {attachedLabel
                ? `已连上「${attachedLabel}」`
                : "还没连上象棋窗口"}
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
                  <p>打开对局或观战窗，点「继续」；找不到再点一下棋盘窗口。</p>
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
                      title="用鼠标点一下客户端棋盘"
                    >
                      点一下棋盘窗口
                    </button>
                    {picking ? (
                      <button
                        type="button"
                        className="xq-btn"
                        onClick={() => void cancelPick()}
                      >
                        取消
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {wizardStep === 2 ? (
                <div className="xq-connect-wizard__body">
                  <h3>对准棋盘</h3>
                  <p>
                    点棋盘<strong>左下角红車</strong>中心。格子又扁又长时，勾选后再点右上角黑車。
                  </p>
                  <label className="xq-connect-wizard__check">
                    <input
                      type="checkbox"
                      checked={unequalCells}
                      onChange={(e) => setUnequalCells(e.target.checked)}
                    />{" "}
                    格子宽高不一样
                  </label>
                  {preview?.previewDataUrl ? (
                    <div className="xq-connect-preview">
                      <img
                        src={preview.previewDataUrl}
                        alt="窗口预览"
                        width={240}
                      />
                      <span>
                        {preview.originX != null || preview.originY != null
                          ? "已对准"
                          : "对准后这里会更新预览"}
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
                      去点紅車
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
                        取消
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {wizardStep === 3 ? (
                <div className="xq-connect-wizard__body">
                  <h3>拍一张开局样子</h3>
                  <p>
                    棋盘摆成<strong>开局</strong>（或刚开一两手），点「拍摄」，记住棋子长什么样。
                  </p>
                  {openingHint ? (
                    <p className="xq-engine__hint">{openingHint}</p>
                  ) : null}
                  {health ? (
                    <p className="xq-engine__hint">
                      {healthBadge(health.level)
                        ? `${healthBadge(health.level)} · `
                        : ""}
                      {health.message}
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
                    记住窗口大小（变了就提醒重拍）
                  </label>
                  {connectMode === "play" ? (
                    <label>
                      自动走棋时
                      <select
                        value={moveGesture}
                        onChange={(e) =>
                          setMoveGesture(e.target.value as "click" | "drag")
                        }
                      >
                        <option value="click">点两下走棋</option>
                        <option value="drag">拖过去</option>
                      </select>
                    </label>
                  ) : null}
                  {health ? (
                    <p className="xq-engine__hint">
                      {health.level === "ok"
                        ? "看起来正常，可以开始"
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
                      先保存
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
                第一次设置
              </button>
            </div>
          )}

          {userSchemes.length > 0 && wizardStep == null ? (
            <div className="xq-connect-schemes">
              <h3 className="xq-connect-schemes__title">我的方案</h3>
              <p className="xq-engine__hint">
                点方案名称会自动找对应窗口并开始；找不到会请你点一下棋盘。
              </p>
              <ul>
                {userSchemes.map((s) => (
                  <li key={s.path}>
                    <button
                      type="button"
                      className="xq-btn xq-btn--primary"
                      disabled={running}
                      title={`使用并连上${platformLabel(s.platform)}`}
                      onClick={() => void loadAndStartScheme(s)}
                    >
                      使用「{s.name}」
                    </button>
                    <span className="xq-engine__hint">
                      {platformLabel(s.platform)}
                      {healthBadge(s.healthLevel)
                        ? ` · ${healthBadge(s.healthLevel)}`
                        : ""}
                    </span>
                    <button
                      type="button"
                      className="xq-btn"
                      disabled={running}
                      onClick={() =>
                        void connectExportSchemeZip(s.path).then((p) => {
                          if (p) {
                            const tip = "方案已导出";
                            setLastMsg(tip);
                            onStatus(tip);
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
                      onStatus(`已导入「${s.name}」`);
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
                棋盘左上角 X
                <input
                  type="number"
                  value={originX}
                  onChange={(e) => setOriginX(Number(e.target.value) || 0)}
                />
              </label>
              <label>
                棋盘左上角 Y
                <input
                  type="number"
                  value={originY}
                  onChange={(e) => setOriginY(Number(e.target.value) || 0)}
                />
              </label>
              <label>
                一格宽度
                <input
                  type="number"
                  value={cell}
                  onChange={(e) => setCell(Number(e.target.value) || 1)}
                />
              </label>
              <label>
                连续相同帧才认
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
                局面最短间隔 ms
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
                等走子动画 ms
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
