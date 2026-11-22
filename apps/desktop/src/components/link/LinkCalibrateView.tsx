import React, { useMemo, useState } from 'react';
import { Camera, Crosshair, Database, RefreshCw } from 'lucide-react';
import {
  linkCaptureTemplatesFromFen,
  linkExportDataset,
  linkResyncFen,
} from '../../linkBridge';
import type { BoardGeometryDto, LinkUiState, Orientation, ProfileSummaryDto } from '../../types/link';
import { INITIAL_FEN } from '../../utils/xiangqiRules';
import { ThemeSelect } from '../ThemeSelect';

export interface LinkCalibrateViewProps {
  uiState: LinkUiState;
  profiles: ProfileSummaryDto[];
  selectedProfileId: string | null;
  currentBoardFen: string;
  onRefreshProfiles?: () => Promise<void>;
  onStatus: (msg: string) => void;
}

function projectBoardPoint(
  h: number[][],
  bf: number,
  br: number,
): { x: number; y: number } | null {
  if (!h || h.length < 3) return null;
  const r0 = h[0]!;
  const r1 = h[1]!;
  const r2 = h[2]!;
  const nx = r0[0]! * bf + r0[1]! * br + r0[2]!;
  const ny = r1[0]! * bf + r1[1]! * br + r1[2]!;
  const nw = r2[0]! * bf + r2[1]! * br + r2[2]!;
  if (Math.abs(nw) < 1e-9) return null;
  return { x: nx / nw, y: ny / nw };
}

function buildGridLines(geom: BoardGeometryDto | null) {
  if (!geom) return [];
  const lines: { x1: number; y1: number; x2: number; y2: number }[] = [];
  for (let r = 0; r < 10; r++) {
    const a = projectBoardPoint(geom.h_img_from_board, 0, r);
    const b = projectBoardPoint(geom.h_img_from_board, 8, r);
    if (a && b) lines.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
  }
  for (let f = 0; f < 9; f++) {
    const a = projectBoardPoint(geom.h_img_from_board, f, 0);
    const b = projectBoardPoint(geom.h_img_from_board, f, 9);
    if (a && b) lines.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
  }
  return lines;
}

export const LinkCalibrateView: React.FC<LinkCalibrateViewProps> = ({
  uiState,
  profiles,
  selectedProfileId,
  currentBoardFen,
  onRefreshProfiles,
  onStatus,
}) => {
  const [fenInput, setFenInput] = useState(
    uiState.resyncPrompt?.fen ?? uiState.lastFen ?? INITIAL_FEN,
  );
  const [orient, setOrient] = useState<Orientation>(uiState.lastOrientation ?? 'red_bottom');
  const [ourSide, setOurSide] = useState<'red' | 'black'>(uiState.ourSide ?? 'red');
  const [profileName, setProfileName] = useState(selectedProfileId ?? 'default');
  const [busy, setBusy] = useState(false);

  const preview = uiState.preview;
  const gridLines = useMemo(
    () => buildGridLines(preview?.geometry ?? null),
    [preview?.geometry],
  );

  const doSampleTemplates = async () => {
    setBusy(true);
    try {
      const pid = profileName.trim() || 'default';
      await linkCaptureTemplatesFromFen(pid, fenInput.trim(), orient);
      await onRefreshProfiles?.();
      onStatus(`已从当前画面采样并保存模板至方案「${pid}」（实时识别已切换）`);
    } catch (e) {
      onStatus(`采样模板失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const doResyncFen = async () => {
    setBusy(true);
    try {
      await linkResyncFen(fenInput.trim(), ourSide);
      onStatus('已提交 FEN 手动校准同步');
    } catch (e) {
      onStatus(`同步失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const doExportDataset = async () => {
    setBusy(true);
    try {
      const fen = uiState.lastFen ?? fenInput.trim();
      const outPath = await linkExportDataset(fen, orient);
      onStatus(`已导出本机标注样本：${outPath}`);
    } catch (e) {
      onStatus(`导出标注样本失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="rounded-lg border xq-border bg-[var(--xq-bg-canvas)] p-2.5 flex items-center justify-center min-h-44 relative overflow-hidden">
        {preview ? (
          <div className="relative inline-block max-w-full">
            <img
              src={`data:image/jpeg;base64,${preview.jpegBase64}`}
              alt="连线画面预览"
              className="max-h-60 w-auto rounded block"
            />
            {gridLines.length > 0 && (
              <svg
                viewBox={`0 0 ${preview.width} ${preview.height}`}
                className="absolute inset-0 w-full h-full pointer-events-none"
              >
                {gridLines.map((ln, idx) => (
                  <line
                    key={idx}
                    x1={ln.x1}
                    y1={ln.y1}
                    x2={ln.x2}
                    y2={ln.y2}
                    stroke="#2dd4bf"
                    strokeWidth={Math.max(1.5, preview.width / 280)}
                    strokeOpacity={0.85}
                  />
                ))}
              </svg>
            )}
          </div>
        ) : (
          <div className="text-xs xq-text-muted text-center space-y-1">
            <Camera className="w-6 h-6 mx-auto opacity-60" />
            <div>启动连线后，此处将每 2 秒刷新采集画面与定位网格叠加</div>
          </div>
        )}
      </div>

      <div className="space-y-2 rounded-lg border xq-border p-3 bg-[var(--xq-bg-surface)]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium xq-text-primary">局面校准与模板采样</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setFenInput(INITIAL_FEN)}
              className="px-2 py-0.5 rounded xq-btn-secondary text-[0.7rem] cursor-pointer"
            >
              填入开局
            </button>
            <button
              type="button"
              onClick={() => setFenInput(currentBoardFen)}
              className="px-2 py-0.5 rounded xq-btn-secondary text-[0.7rem] cursor-pointer"
            >
              填入当前盘面
            </button>
          </div>
        </div>

        <input
          type="text"
          value={fenInput}
          onChange={(e) => setFenInput(e.target.value)}
          placeholder="输入局面 FEN"
          className="w-full px-2.5 py-1.5 rounded border xq-border bg-[var(--xq-bg-canvas)] text-xs font-mono-tabular xq-text-primary focus:outline-none"
        />

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
          <div className="space-y-1">
            <span className="text-[0.7rem] xq-text-muted block">棋盘朝向</span>
            <ThemeSelect<Orientation>
              value={orient}
              options={[
                { value: 'red_bottom', label: '红方在下' },
                { value: 'black_bottom', label: '黑方在下' },
              ]}
              onChange={setOrient}
              ariaLabel="棋盘朝向"
              containerClassName="w-full"
              triggerClassName="px-2 py-1 text-xs"
            />
          </div>
          <div className="space-y-1">
            <span className="text-[0.7rem] xq-text-muted block">我方执色</span>
            <ThemeSelect<'red' | 'black'>
              value={ourSide}
              options={[
                { value: 'red', label: '红方' },
                { value: 'black', label: '黑方' },
              ]}
              onChange={setOurSide}
              ariaLabel="我方执色"
              containerClassName="w-full"
              triggerClassName="px-2 py-1 text-xs"
            />
          </div>
          <label className="space-y-1">
            <span className="text-[0.7rem] xq-text-muted block">模板方案名</span>
            <input
              type="text"
              list="xq-link-profiles"
              value={profileName}
              onChange={(e) => setProfileName(e.target.value)}
              className="w-full px-2 py-1 rounded border xq-border bg-[var(--xq-bg-canvas)] xq-text-primary"
            />
            <datalist id="xq-link-profiles">
              {profiles.map((p) => (
                <option key={p.id} value={p.id} />
              ))}
            </datalist>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            disabled={!uiState.active || busy}
            onClick={() => void doSampleTemplates()}
            className="px-3 py-1.5 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-45"
          >
            <Crosshair className="w-3.5 h-3.5" />
            <span>用 FEN 采样模板</span>
          </button>
          <button
            type="button"
            disabled={!uiState.active || busy}
            onClick={() => void doResyncFen()}
            className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-45"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>同步此 FEN</span>
          </button>
          <button
            type="button"
            disabled={!uiState.active || busy}
            onClick={() => void doExportDataset()}
            className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-45"
          >
            <Database className="w-3.5 h-3.5" />
            <span>导出标注样本</span>
          </button>
        </div>
      </div>
    </div>
  );
};
