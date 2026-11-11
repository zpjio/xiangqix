import { useEffect, useState } from "react";
import {
  connectClassifyImage,
  connectListPlatforms,
  connectPickBoardImage,
  type ConnectPlatformDto,
} from "../engineBridge";

export type ImageBoardDialogProps = {
  open: boolean;
  onClose: () => void;
  onLoaded: (fen: string, startAnalysis: boolean) => void;
  onStatus: (msg: string) => void;
};

/**
 * Low-frequency: classify a client screenshot into FEN (not physical photos).
 */
export function ImageBoardDialog({
  open,
  onClose,
  onLoaded,
  onStatus,
}: ImageBoardDialogProps) {
  const [platforms, setPlatforms] = useState<ConnectPlatformDto[]>([]);
  const [platformId, setPlatformId] = useState("tiantian_pc");
  const [side, setSide] = useState<"w" | "b">("w");
  const [path, setPath] = useState("");
  const [originX, setOriginX] = useState(0);
  const [originY, setOriginY] = useState(0);
  const [cell, setCell] = useState(32);
  const [useManualGeo, setUseManualGeo] = useState(false);
  const [startAnalysis, setStartAnalysis] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    void (async () => {
      const list = await connectListPlatforms();
      setPlatforms(list);
      const p = list.find((x) => x.id === platformId);
      if (p?.defaultCell) setCell(p.defaultCell);
    })();
  }, [open, platformId]);

  if (!open) return null;

  const pick = async () => {
    setError("");
    const picked = await connectPickBoardImage();
    if (picked) {
      setPath(picked);
      onStatus(`已选择截图 · ${picked.split(/[/\\]/).pop() ?? picked}`);
    } else {
      setError("未选择文件（浏览器预览请使用桌面壳选图）");
    }
  };

  const classify = async () => {
    if (!path) {
      setError("请先选择截图");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await connectClassifyImage({
        path,
        platform: platformId,
        side,
        ...(useManualGeo
          ? { originX, originY, cell }
          : {}),
      });
      onStatus(
        `识图成功 · ${result.pieceCount} 子 · ${result.fen.split(" ")[0]}`,
      );
      onLoaded(result.fen, startAnalysis);
      onClose();
    } catch (e) {
      const msg = String(e).replace(/^Error:\s*/, "");
      setError(msg);
      onStatus(`识图失败：${msg}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="xq-modal"
      role="dialog"
      aria-modal="true"
      aria-label="从图片识别"
    >
      <div className="xq-modal__card">
        <header className="xq-panel__head">
          <h2>从图片识别</h2>
          <button type="button" className="xq-btn" onClick={onClose}>
            关闭
          </button>
        </header>
        <p className="xq-engine__hint">
          仅支持天天 / JJ 等<strong>客户端截图</strong>（需已采样方案模板）。实体棋盘照片暂不支持。
        </p>
        <div className="xq-engine__opts">
          <label>
            平台方案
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
            下一手
            <select
              value={side}
              onChange={(e) => setSide(e.target.value as "w" | "b")}
            >
              <option value="w">红方</option>
              <option value="b">黑方</option>
            </select>
          </label>
        </div>
        <div className="xq-engine__actions">
          <button type="button" className="xq-btn" onClick={() => void pick()}>
            选择截图
          </button>
          <span className="xq-engine__hint">
            {path ? path.split(/[/\\]/).pop() : "未选择文件"}
          </span>
        </div>
        <label className="xq-engine__hint">
          <input
            type="checkbox"
            checked={useManualGeo}
            onChange={(e) => setUseManualGeo(e.target.checked)}
          />{" "}
          手动原点 / 格宽
        </label>
        {useManualGeo ? (
          <div className="xq-engine__opts">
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
        ) : null}
        <label className="xq-engine__hint">
          <input
            type="checkbox"
            checked={startAnalysis}
            onChange={(e) => setStartAnalysis(e.target.checked)}
          />{" "}
          载入后开始分析
        </label>
        {error ? <p className="xq-engine__hint">{error}</p> : null}
        <div className="xq-engine__actions">
          <button
            type="button"
            className="xq-btn xq-btn--primary"
            disabled={busy || !path}
            onClick={() => void classify()}
          >
            {busy ? "识别中…" : "识别并载入"}
          </button>
        </div>
      </div>
    </div>
  );
}
