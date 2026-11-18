/**
 * Connect wizard using new xiangqix-ui visual classes; calls real Tauri connect_* APIs.
 */
import React, { useCallback, useEffect, useState } from "react";
import { Image as ImageIcon, Info, Link2, RefreshCw, X } from "lucide-react";
import {
  connectArmPickWindow,
  connectAttachWindow,
  connectAutoDetect,
  connectGetCapabilities,
  connectListPlatforms,
  connectListWindows,
  connectPreviewFrameBytes,
  connectStart,
  connectStop,
  isTauriRuntime,
  type ConnectCapabilityDto,
  type ConnectPlatformDto,
  type ConnectWindowDto,
} from "../engineBridge";
import type { ExternalConnectState, ExternalPlatformId } from "../types/xiangqi";
import { ThemeSelect } from "./ThemeSelect";

type Props = {
  connectState: ExternalConnectState;
  onClose: () => void;
  onUpdateConnectState: (next: ExternalConnectState) => void;
  onConnectedEnterStudy: () => void;
  onStatus?: (msg: string) => void;
  onPullOnce?: () => Promise<string>;
  onOpenImageImport?: () => void;
};

function mapPlatformId(id: string): ExternalPlatformId {
  if (id.includes("jj")) return "jj";
  if (id.includes("emu") || id.includes("mock")) return "emulator";
  return "tiantian";
}

export const ConnectWizard = React.memo(function ConnectWizard({
  connectState,
  onClose,
  onUpdateConnectState,
  onConnectedEnterStudy,
  onStatus,
  onPullOnce,
  onOpenImageImport,
}: Props) {
  const [capabilities, setCapabilities] = useState<ConnectCapabilityDto | null>(null);
  const [platforms, setPlatforms] = useState<ConnectPlatformDto[]>([]);
  const [platformId, setPlatformId] = useState("tiantian_pc");
  const [windows, setWindows] = useState<ConnectWindowDto[]>([]);
  const [hwnd, setHwnd] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [autoAnalyze, setAutoAnalyze] = useState(connectState.autoAnalyze);
  const [previewNote, setPreviewNote] = useState("");

  const inTauri = isTauriRuntime();
  const isVisionOnly = inTauri && capabilities !== null && capabilities.tier !== "full";

  const refresh = useCallback(async () => {
    const caps = await connectGetCapabilities();
    setCapabilities(caps);
    const list = await connectListPlatforms();
    setPlatforms(list);
    if (list[0] && !list.find((p) => p.id === platformId)) {
      setPlatformId(list[0].id);
    }
    if (!caps || caps.canPickWindow) {
      const wins = await connectListWindows(platformId);
      setWindows(wins);
    } else {
      setWindows([]);
    }
  }, [platformId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const doConnect = async () => {
    setBusy(true);
    setError("");
    try {
      if (!isTauriRuntime()) {
        throw new Error("浏览器预览无法连线 · 请使用桌面客户端");
      }
      let target = hwnd;
      if (target == null) {
        const auto = await connectAutoDetect(platformId);
        if (auto?.hwnd != null) target = auto.hwnd;
      }
      if (target == null) {
        await connectArmPickWindow();
        throw new Error("请点一下象棋客户端窗口，然后重试连接");
      }
      await connectAttachWindow(target);
      try {
        await connectStart();
      } catch (startErr) {
        throw new Error(
          String(startErr).replace(/^Error:\s*/, "") || "连线会话启动失败",
        );
      }
      try {
        const bytes = await connectPreviewFrameBytes(240);
        if (bytes && bytes.byteLength > 0) setPreviewNote("已捕获预览帧");
      } catch {
        /* preview is optional */
      }
      const plat = platforms.find((p) => p.id === platformId);
      onUpdateConnectState({
        connected: true,
        platform: mapPlatformId(platformId),
        platformLabel: plat?.displayName || platformId,
        autoAnalyze,
      });
      onStatus?.(`已连线 · ${plat?.displayName || platformId}`);
      onConnectedEnterStudy();
      onClose();
    } catch (e) {
      setError(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setBusy(false);
    }
  };

  const doDisconnect = async () => {
    setBusy(true);
    try {
      await connectStop();
    } catch {
      /* ignore */
    }
    onUpdateConnectState({ ...connectState, connected: false });
    onStatus?.("已断开连线");
    setBusy(false);
    onClose();
  };

  return (
    <div className="p-5 space-y-4 text-xs">
      <div className="flex items-center justify-between border-b xq-border pb-3">
        <div className="flex items-center gap-2">
          <Link2 className="w-4 h-4 text-[var(--xq-accent-gold)]" />
          <div>
            <h3 className="text-[15px] font-semibold">连线外部棋盘同步分析</h3>
            <p className="text-xs xq-text-muted">
              连接成功后复用「复盘分析」工作台；需桌面壳与平台方案
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded hover:bg-[var(--xq-bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {!inTauri && (
        <p className="text-xs text-[var(--xq-accent-gold)]">
          当前为浏览器预览：连线 API 不可用。
        </p>
      )}

      {isVisionOnly && capabilities ? (
        <div className="p-3.5 rounded-lg border border-[var(--xq-accent-amber)]/40 bg-[var(--xq-accent-amber)]/10 space-y-2">
          <div className="flex items-start gap-2">
            <Info className="w-4 h-4 text-[var(--xq-accent-amber)] shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold text-[13px]">{capabilities.summary}</div>
              <p className="text-xs xq-text-secondary leading-relaxed">{capabilities.guidance}</p>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold xq-text-secondary">平台</span>
              <button
                type="button"
                className="xq-btn-secondary px-2 py-1 rounded-md flex items-center gap-1 cursor-pointer"
                onClick={() => void refresh()}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                刷新
              </button>
            </div>
            <ThemeSelect
              value={platformId}
              onChange={setPlatformId}
              ariaLabel="选择连线平台"
              options={(platforms.length ? platforms : [{ id: "tiantian_pc", displayName: "天天象棋" }]).map(
                (p) => ({ value: p.id, label: p.displayName || p.id }),
              )}
              triggerClassName="px-2.5 py-1.5"
            />
          </div>

          <div className="space-y-2">
            <span className="font-semibold xq-text-secondary">窗口</span>
            <ThemeSelect
              value={hwnd === null ? '' : String(hwnd)}
              onChange={(v) => setHwnd(v === '' ? null : Number(v))}
              ariaLabel="选择目标窗口"
              options={[
                { value: '', label: '（自动检测 / 点选窗口）' },
                ...windows.map((w) => ({
                  value: String(w.hwnd),
                  label: w.title || `HWND ${w.hwnd}`,
                })),
              ]}
              triggerClassName="px-2.5 py-1.5"
            />
            {previewNote ? (
              <p className="text-xs xq-text-muted">{previewNote}</p>
            ) : null}
          </div>

          <label className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between cursor-pointer">
            <div>
              <div className="font-semibold text-[13px]">同步后自动分析</div>
              <div className="text-xs xq-text-muted">外部局面变化时启动引擎主变</div>
            </div>
            <input
              type="checkbox"
              checked={autoAnalyze}
              onChange={(e) => setAutoAnalyze(e.target.checked)}
              className="w-4 h-4 accent-[var(--xq-accent-primary)]"
            />
          </label>
        </>
      )}

      {error ? (
        <p className="text-xs text-red-400 whitespace-pre-wrap">{error}</p>
      ) : null}

      <div className="flex items-center justify-between pt-2 border-t xq-border">
        {connectState.connected ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void doDisconnect()}
            className="px-3.5 py-1.5 rounded-md xq-btn-danger cursor-pointer"
          >
            断开当前连线
          </button>
        ) : (
          <span className="text-xs xq-text-muted">
            {isVisionOnly ? "当前模式：截图识局" : "当前状态：未连接"}
          </span>
        )}
        <div className="flex items-center gap-2">
          {!isVisionOnly && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (!onPullOnce) return;
                setBusy(true);
                void onPullOnce()
                  .then((msg) => onStatus?.(msg))
                  .catch((err) => onStatus?.(String(err)))
                  .finally(() => setBusy(false));
              }}
              className="px-3.5 py-1.5 rounded-md xq-btn-secondary cursor-pointer"
            >
              拉取一手
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-md xq-btn-secondary cursor-pointer"
          >
            {isVisionOnly ? "关闭" : "取消"}
          </button>
          {isVisionOnly ? (
            onOpenImageImport ? (
              <button
                type="button"
                onClick={onOpenImageImport}
                className="px-4 py-1.5 rounded-md xq-btn-primary cursor-pointer flex items-center gap-1.5"
              >
                <ImageIcon className="w-3.5 h-3.5" />
                <span>打开截图识局</span>
              </button>
            ) : null
          ) : !connectState.connected ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void doConnect()}
              className="px-4 py-1.5 rounded-md xq-btn-primary cursor-pointer"
            >
              {busy ? "连接中…" : "连接并进入复盘"}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
});
