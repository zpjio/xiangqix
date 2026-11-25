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
  const isAutoPlay = uiState.mode === 'auto_play';
  const needsGuide =
    Boolean(uiState.resyncPrompt) ||
    uiState.sessionState === 'syncing' ||
    uiState.sessionState === 'acquiring';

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

  const preview = uiState.preview;
  const gridLocked = Boolean(preview?.geometry);
  const piecesReady = Boolean(uiState.diagnostics?.piecesReady);
  const hasTemplates = Boolean(uiState.diagnostics?.hasTemplates);
  const isAnimating = Boolean(uiState.diagnostics?.isAnimating);
  const followStatus = uiState.diagnostics?.followStatus ?? '';
  const confPct = uiState.confidencePct;
  const followLabel = (() => {
    switch (followStatus) {
      case 'animating':
      case 'settling':
        return '走子动画/画面变动中，等待静止后再确认';
      case 'pending':
        return '已看到候选着法，防抖确认中';
      case 'confirmed':
      case 'verified':
        return '已确认着法并跟进';
      case 'unchanged':
        return piecesReady ? '盘面相对同步点无变化（外部走子后应改变）' : '等待识别';
      case 'ambiguous':
        return '着法歧义，暂未确认';
      case 'unreachable':
        return '识别局面与当前棋步暂无法衔接，确认稳定后将自动同步';
      case 'board_jump':
        return '已自动同步到外部切换后的局面';
      case 'new_game':
      case 'new_game_pending':
        return followStatus === 'new_game'
          ? '已检测到新开一局并同步'
          : '疑似新开一局，确认中';
      case 'resync':
        return '识别局面与棋步无法衔接，可再点「同步当前画面」';
      case 'synced':
        return '已同步，等待外部走子';
      default:
        return followStatus ? `跟谱状态：${followStatus}` : '跟谱状态采集中';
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
      {needsGuide && (
        <div className="rounded-lg border border-[var(--xq-accent-gold)]/40 bg-[var(--xq-accent-gold)]/10 px-3 py-2.5 space-y-1.5">
          <div className="text-xs font-medium text-[var(--xq-accent-gold)]">
            {uiState.resyncPrompt ? '局面不同步 — 同步外部画面即可' : '尚未完成同步 — 同步外部画面即可'}
          </div>
          {uiState.resyncPrompt?.message && (
            <p className="text-[0.7rem] xq-text-secondary leading-relaxed">
              {uiState.resyncPrompt.message}
            </p>
          )}
          <ol className="text-[0.72rem] xq-text-secondary space-y-0.5 list-decimal list-inside leading-relaxed">
            <li>对照上方预览，确认是外部象棋窗口，朝向选对</li>
            <li>
              等「棋子识别」就绪且画面相对静止，点「同步当前画面」（开局或中局均可）
            </li>
            <li>象棋X拆棋会自动拉齐；之后实时跟谱，无需在象棋X里追着摆子</li>
          </ol>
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

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[0.72rem]">
        <div
          className={`rounded-md border px-2.5 py-1.5 ${
            gridLocked
              ? 'border-[var(--xq-accent-jade)]/40 bg-[var(--xq-accent-jade)]/10'
              : 'xq-border bg-[var(--xq-bg-surface)]'
          }`}
        >
          <div className="font-medium xq-text-primary">
            棋盘网格：{gridLocked ? '已锁定' : '未找到'}
          </div>
          <div className="xq-text-muted mt-0.5">只说明位置对了，不等于棋子已识别</div>
        </div>
        <div
          className={`rounded-md border px-2.5 py-1.5 ${
            piecesReady
              ? 'border-[var(--xq-accent-jade)]/40 bg-[var(--xq-accent-jade)]/10'
              : 'border-[var(--xq-accent-gold)]/40 bg-[var(--xq-accent-gold)]/10'
          }`}
        >
          <div className="font-medium xq-text-primary">
            棋子识别：
            {piecesReady
              ? `已就绪${confPct != null ? `（约 ${confPct}%）` : ''}`
              : hasTemplates
                ? `模板在，但置信度偏低${confPct != null ? `（${confPct}%）` : ''}`
                : '未就绪（还不能跟谱）'}
          </div>
          <div className="xq-text-muted mt-0.5">
            {piecesReady
              ? '可点下方同步；之后外部走子会跟进拆棋'
              : '等待识别就绪，或外部仍是开局时点同步以建立模板'}
          </div>
        </div>
        <div
          className={`rounded-md border px-2.5 py-1.5 sm:col-span-2 ${
            isAnimating || followStatus === 'settling'
              ? 'border-[var(--xq-accent-gold)]/40 bg-[var(--xq-accent-gold)]/10'
              : followStatus === 'confirmed' || followStatus === 'pending'
                ? 'border-[var(--xq-accent-jade)]/40 bg-[var(--xq-accent-jade)]/10'
                : 'xq-border bg-[var(--xq-bg-surface)]'
          }`}
        >
          <div className="font-medium xq-text-primary">
            跟谱：
            {isAnimating || followStatus === 'settling'
              ? '等待画面静止'
              : followStatus === 'pending'
                ? '确认着法中'
                : followStatus === 'confirmed'
                  ? '已跟进'
                  : followStatus === 'unchanged'
                    ? '监视中'
                    : '—'}
          </div>
          <div className="xq-text-muted mt-0.5">{followLabel}</div>
        </div>
      </div>

      <div className="space-y-2.5 rounded-lg border xq-border p-3 bg-[var(--xq-bg-surface)]">
        <div className="flex flex-wrap items-center gap-2">
          <div className="space-y-1 min-w-[8.5rem] flex-1">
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
          {isAutoPlay && (
            <div className="space-y-1 min-w-[7rem] flex-1">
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
          )}
        </div>

        <button
          type="button"
          disabled={!uiState.active || busy}
          onClick={() => void syncFromVision()}
          className="w-full px-3 py-2 rounded-md xq-btn-primary text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>同步当前画面</span>
        </button>

        <p className="text-[0.68rem] xq-text-muted leading-relaxed">
          开局或中局均可：按外部窗口识别结果对齐，象棋X拆棋自动跟上，并持续实时跟谱。
        </p>

        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex items-center gap-1 text-[0.7rem] xq-text-muted hover:xq-text-secondary cursor-pointer"
        >
          <ChevronDown
            className={`w-3.5 h-3.5 transition-transform ${showAdvanced ? 'rotate-180' : ''}`}
          />
          <span>高级：手动局面码 / 采样模板 / 导出样本</span>
        </button>

        {showAdvanced && (
          <div className="space-y-2 pt-1 border-t xq-border">
            <p className="text-[0.68rem] xq-text-muted leading-relaxed">
              一般不用；连线请用上方「同步当前画面」。以下仅供专家纠错或首次建模板。
            </p>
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
                  象棋X盘面
                </button>
              </div>
            </div>
            <input
              type="text"
              value={fenInput}
              onChange={(e) => setFenInput(e.target.value)}
              placeholder="局面码 FEN"
              className="w-full px-2.5 py-1.5 rounded border xq-border bg-[var(--xq-bg-canvas)] text-xs font-mono-tabular xq-text-primary focus:outline-none"
            />
            <label className="space-y-1 block">
              <span className="text-[0.7rem] xq-text-muted block">模板方案名</span>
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
                className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-45"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>同步此局面码</span>
              </button>
              <button
                type="button"
                disabled={!uiState.active || busy}
                onClick={() => void sampleTemplates(fenInput)}
                className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-45"
              >
                <Crosshair className="w-3.5 h-3.5" />
                <span>用此局面采样模板</span>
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
        )}
      </div>
    </div>
  );
};
