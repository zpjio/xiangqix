import React, { useEffect, useMemo, useState } from 'react';
import { Camera, ChevronDown, Crosshair, Database, RefreshCw } from 'lucide-react';
import {
  linkCaptureTemplatesFromFen,
  linkExportDataset,
  linkResyncFen,
  linkResyncVision,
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
  onSynced?: () => void;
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
  onSynced,
  onStatus,
}) => {
  const isAutoPlay = uiState.mode === 'auto_play';

  const [fenInput, setFenInput] = useState(
    uiState.resyncPrompt?.fen ?? uiState.lastFen ?? INITIAL_FEN,
  );
  const [orient, setOrient] = useState<Orientation>(uiState.lastOrientation ?? 'red_bottom');
  const [ourSide, setOurSide] = useState<'red' | 'black'>(uiState.ourSide ?? 'red');
  const [profileName, setProfileName] = useState(selectedProfileId ?? 'default');
  const [busy, setBusy] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  useEffect(() => {
    if (uiState.resyncPrompt?.fen) {
      setFenInput(uiState.resyncPrompt.fen);
    }
  }, [uiState.resyncPrompt?.fen]);

  useEffect(() => {
    if (uiState.lastOrientation) {
      setOrient(uiState.lastOrientation);
    }
  }, [uiState.lastOrientation]);

  useEffect(() => {
    if (uiState.ourSide) {
      setOurSide(uiState.ourSide);
    }
  }, [uiState.ourSide]);

  useEffect(() => {
    setProfileName(selectedProfileId ?? 'default');
  }, [selectedProfileId]);

  const preview = uiState.preview;
  const gridLocked = Boolean(preview?.geometry);
  const piecesReady = Boolean(uiState.diagnostics?.piecesReady);
  const isAnimating = Boolean(uiState.diagnostics?.isAnimating);
  const followStatus = uiState.diagnostics?.followStatus ?? '';
  const confPct = uiState.confidencePct;
  const statusShort = (() => {
    if (isAnimating || followStatus === 'settling' || followStatus === 'animating') {
      return '画面变动中';
    }
    switch (followStatus) {
      case 'pending':
        return '确认中';
      case 'confirmed':
      case 'verified':
        return '已跟进';
      case 'unchanged':
      case 'synced':
        return '监视中';
      case 'ambiguous':
        return '着法歧义';
      case 'unreachable':
        return '等待同步';
      case 'board_jump':
        return '已重同步';
      case 'new_game':
        return '新局已同步';
      case 'new_game_pending':
        return '确认新局中';
      case 'resync':
        return '待同步';
      default:
        return '采集中';
    }
  })();
  const gridLines = useMemo(
    () => buildGridLines(preview?.geometry ?? null),
    [preview?.geometry],
  );

  const syncFromVision = async () => {
    setBusy(true);
    try {
      const fen = await linkResyncVision(isAutoPlay ? ourSide : undefined, orient);
      setFenInput(fen);
      onStatus('已按外部画面同步；象棋X拆棋会拉齐该局面，之后实时跟谱');
      onSynced?.();
    } catch (e) {
      onStatus(
        `同步失败：${String(e)}。请等棋子识别就绪且画面静止后再试（无需在象棋X摆盘）`,
      );
    } finally {
      setBusy(false);
    }
  };

  const syncWithFen = async (fen: string, label: string) => {
    setBusy(true);
    try {
      setFenInput(fen);
      await linkResyncFen(fen, isAutoPlay ? ourSide : undefined, orient);
      onStatus(`${label}：已对齐跟踪局面`);
      onSynced?.();
    } catch (e) {
      onStatus(`同步失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const sampleTemplates = async (fen: string) => {
    setBusy(true);
    try {
      const pid = profileName.trim() || 'default';
      const useFen = fen.trim() || INITIAL_FEN;
      setFenInput(useFen);
      await linkCaptureTemplatesFromFen(pid, useFen, orient);
      await onRefreshProfiles?.();
      onStatus(`已从当前画面采样并保存模板至方案「${pid}」（实时识别已切换）`);
    } catch (e) {
      onStatus(`采样模板失败：${String(e)}`);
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
      {uiState.resyncPrompt && (
        <div className="rounded-md border border-[var(--xq-accent-gold)]/40 bg-[var(--xq-accent-gold)]/10 px-2.5 py-1.5 text-xs text-[var(--xq-accent-gold)]">
          局面不同步，等待识别稳定后点下方「同步当前画面」即可
        </div>
      )}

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
                    stroke="var(--xq-accent-jade)"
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
            <div>启动连线后显示实时画面预览</div>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-xs xq-text-muted">
        <span>
          网格：
          <span className={gridLocked ? 'text-[var(--xq-accent-jade)]' : ''}>
            {gridLocked ? '已锁定' : '未找到'}
          </span>
        </span>
        <span>
          棋子：
          <span className={piecesReady ? 'text-[var(--xq-accent-jade)]' : 'text-[var(--xq-accent-gold)]'}>
            {piecesReady
              ? `已就绪${confPct != null ? ` ${confPct}%` : ''}`
              : '未就绪'}
          </span>
        </span>
        <span>
          状态：<span className="xq-text-secondary">{statusShort}</span>
        </span>
      </div>

      <div className="space-y-2.5 rounded-lg border xq-border p-3 bg-[var(--xq-bg-surface)]">
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1 min-w-[7.5rem] flex-1">
            <span className="text-[0.7rem] xq-text-muted block">朝向</span>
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
          {isAutoPlay && (
            <div className="space-y-1 min-w-[6rem] flex-1">
              <span className="text-[0.7rem] xq-text-muted block">我方</span>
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
          )}
          <button
            type="button"
            disabled={!uiState.active || busy}
            onClick={() => void syncFromVision()}
            className="px-3.5 py-1.5 rounded-md xq-btn-primary text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45 shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>同步当前画面</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex items-center gap-1 text-[0.7rem] xq-text-muted hover:text-[var(--xq-text-secondary)] cursor-pointer"
        >
          <ChevronDown
            className={`w-3.5 h-3.5 transition-transform ${showAdvanced ? 'rotate-180' : ''}`}
          />
          <span>高级纠错</span>
        </button>

        {showAdvanced && (
          <div className="space-y-2 pt-2 border-t xq-border">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[0.7rem] xq-text-muted">局面码（FEN）</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setFenInput(INITIAL_FEN)}
                  className="px-2 py-0.5 rounded xq-btn-secondary text-[0.68rem] cursor-pointer"
                >
                  开局
                </button>
                <button
                  type="button"
                  onClick={() => setFenInput(currentBoardFen)}
                  className="px-2 py-0.5 rounded xq-btn-secondary text-[0.68rem] cursor-pointer"
                >
                  当前盘面
                </button>
              </div>
            </div>
            <input
              type="text"
              value={fenInput}
              onChange={(e) => setFenInput(e.target.value)}
              placeholder="FEN"
              className="w-full px-2.5 py-1.5 rounded border xq-border bg-[var(--xq-bg-canvas)] text-xs font-mono-tabular xq-text-primary focus:outline-none"
            />
            <label className="space-y-1 block">
              <span className="text-[0.7rem] xq-text-muted block">方案名</span>
              <input
                type="text"
                list="xq-link-profiles"
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
                className="w-full px-2 py-1 rounded border xq-border bg-[var(--xq-bg-canvas)] text-xs xq-text-primary"
              />
              <datalist id="xq-link-profiles">
                {profiles.map((p) => (
                  <option key={p.id} value={p.id} />
                ))}
              </datalist>
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!uiState.active || busy}
                onClick={() => void syncWithFen(fenInput.trim(), '已按手动局面码同步')}
                className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-45"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>按 FEN 同步</span>
              </button>
              <button
                type="button"
                disabled={!uiState.active || busy}
                onClick={() => void sampleTemplates(fenInput)}
                className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-45"
              >
                <Crosshair className="w-3.5 h-3.5" />
                <span>采样模板</span>
              </button>
              <button
                type="button"
                disabled={!uiState.active || busy}
                onClick={() => void doExportDataset()}
                className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-45"
              >
                <Database className="w-3.5 h-3.5" />
                <span>导出样本</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
