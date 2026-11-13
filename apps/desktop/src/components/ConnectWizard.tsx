/**
 * Connect wizard using new xiangqix-ui visual classes; calls real Tauri connect_* APIs.
 */
import { useCallback, useEffect, useState } from "react";
import { Link2, RefreshCw, X } from "lucide-react";
import {
  connectArmPickWindow,
  connectAttachWindow,
  connectAutoDetect,
  connectListPlatforms,
  connectListWindows,
  connectPreviewFrame,
  connectStart,
  connectStop,
  isTauriRuntime,
  type ConnectPlatformDto,
  type ConnectWindowDto,
} from "../engineBridge";
import type { ExternalConnectState, ExternalPlatformId } from "../types/xiangqi";

type Props = {
  connectState: ExternalConnectState;
  onClose: () => void;
  onUpdateConnectState: (next: ExternalConnectState) => void;
  onConnectedEnterStudy: () => void;
  onStatus?: (msg: string) => void;
  onPullOnce?: () => Promise<string>;
};

function mapPlatformId(id: string): ExternalPlatformId {
  if (id.includes("jj")) return "jj";
  if (id.includes("emu") || id.includes("mock")) return "emulator";
  return "tiantian";
}

export function ConnectWizard({
  connectState,
  onClose,
  onUpdateConnectState,
  onConnectedEnterStudy,
  onStatus,
  onPullOnce,
}: Props) {
  const [platforms, setPlatforms] = useState<ConnectPlatformDto[]>([]);
  const [platformId, setPlatformId] = useState("tiantian_pc");
  const [windows, setWindows] = useState<ConnectWindowDto[]>([]);
  const [hwnd, setHwnd] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [autoAnalyze, setAutoAnalyze] = useState(connectState.autoAnalyze);
  const [previewNote, setPreviewNote] = useState("");

  const refresh = useCallback(async () => {
    const list = await connectListPlatforms();
    setPlatforms(list);
    if (list[0] && !list.find((p) => p.id === platformId)) {
      setPlatformId(list[0].id);
    }
    const wins = await connectListWindows(platformId);
    setWindows(wins);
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
        const frame = await connectPreviewFrame();
        if (frame) setPreviewNote("已捕获预览帧");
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

      {!isTauriRuntime() && (
        <p className="text-xs text-[var(--xq-accent-gold)]">
          当前为浏览器预览：连线 API 不可用。
        </p>
      )}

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
        <select
          className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
          value={platformId}
          onChange={(e) => setPlatformId(e.target.value)}
        >
          {(platforms.length ? platforms : [{ id: "tiantian_pc", displayName: "天天象棋" }]).map(
            (p) => (
              <option key={p.id} value={p.id}>
                {p.displayName || p.id}
              </option>
            ),
          )}
        </select>
      </div>

      <div className="space-y-2">
        <span className="font-semibold xq-text-secondary">窗口</span>
        <select
          className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
          value={hwnd ?? ""}
          onChange={(e) =>
            setHwnd(e.target.value === "" ? null : Number(e.target.value))
          }
        >
          <option value="">（自动检测 / 点选窗口）</option>
          {windows.map((w) => (
            <option key={w.hwnd} value={w.hwnd}>
              {w.title || `HWND ${w.hwnd}`}
            </option>
          ))}
        </select>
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
          <span className="text-xs xq-text-muted">当前状态：未连接</span>
        )}
        <div className="flex items-center gap-2">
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
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-md xq-btn-secondary cursor-pointer"
          >
            取消
          </button>
          {!connectState.connected ? (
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
}
