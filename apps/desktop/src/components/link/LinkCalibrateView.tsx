import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  ChevronDown,
  Crosshair,
  Database,
  Eye,
  EyeOff,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { PIECE_LABELS } from '../../constants/xiangqiConstants';
import {
  linkCaptureTemplatesFromFen,
  linkExportDataset,
  linkPreviewTarget,
  linkResyncFen,
  linkResyncVision,
  linkSetOrientation,
} from '../../linkBridge';
import type {
  BoardGeometryDto,
  LinkMode,
  LinkUiState,
  Orientation,
  OrientationMode,
  OurSideChoice,
  ProfileSummaryDto,
  SourceSpecDto,
  TargetPreviewDto,
} from '../../types/link';
import { INITIAL_FEN, parseFenToPieces } from '../../utils/xiangqiRules';

export interface LinkCalibrateViewProps {
  uiState: LinkUiState;
  profiles: ProfileSummaryDto[];
  selectedProfileId: string | null;
  selectedSpec: SourceSpecDto | null;
  selectedLabel?: string;
  linkMode: LinkMode;
  currentBoardFen: string;
  onChangeOrientationPref?: (next: {
    orientationMode?: OrientationMode;
    ourSideChoice?: OurSideChoice;
  }) => void;
  onRefreshProfiles?: () => Promise<void>;
  onBackToSetup?: () => void;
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
  selectedSpec,
  selectedLabel,
  linkMode,
  currentBoardFen,
  onChangeOrientationPref,
  onRefreshProfiles,
  onBackToSetup,
  onSynced,
  onStatus,
}) => {
  const showOurSideSelector = linkMode === 'auto_play' || uiState.mode === 'auto_play';

  const [fenInput, setFenInput] = useState(
    uiState.resyncPrompt?.fen ?? uiState.lastFen ?? INITIAL_FEN,
  );
  const [fallbackOrientMode, setFallbackOrientMode] = useState<OrientationMode>(
    uiState.orientationMode,
  );
  const [fallbackOurSide, setFallbackOurSide] = useState<OurSideChoice>(uiState.ourSideChoice);
  const orientMode = onChangeOrientationPref ? uiState.orientationMode : fallbackOrientMode;
  const ourSideChoice = onChangeOrientationPref ? uiState.ourSideChoice : fallbackOurSide;

  const [profileName, setProfileName] = useState(selectedProfileId ?? 'default');
  const [busy, setBusy] = useState(false);
  const [showPiecesOverlay, setShowPiecesOverlay] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [staticPreview, setStaticPreview] = useState<TargetPreviewDto | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewReqIdRef = useRef(0);

  useEffect(() => {
    if (uiState.resyncPrompt?.fen) {
      setFenInput(uiState.resyncPrompt.fen);
    }
  }, [uiState.resyncPrompt?.fen]);

  useEffect(() => {
    setProfileName(selectedProfileId ?? 'default');
  }, [selectedProfileId]);

  const fetchStaticPreview = useCallback(async () => {
    if (uiState.active || !selectedSpec) return;
    const reqId = ++previewReqIdRef.current;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const res = await linkPreviewTarget(
        selectedSpec,
        selectedProfileId,
        orientMode === 'auto' ? null : orientMode,
      );
      if (reqId !== previewReqIdRef.current) return;
      setStaticPreview(res);
    } catch (e) {
      if (reqId !== previewReqIdRef.current) return;
      setStaticPreview(null);
      setPreviewError(`获取预览失败：${String(e)}`);
    } finally {
      if (reqId === previewReqIdRef.current) {
        setPreviewLoading(false);
      }
    }
  }, [uiState.active, selectedSpec, selectedProfileId, orientMode]);

  useEffect(() => {
    if (uiState.active || !selectedSpec) {
      previewReqIdRef.current++;
      setPreviewLoading(false);
      if (uiState.active) {
        setStaticPreview(null);
        setPreviewError(null);
      }
      return;
    }
    void fetchStaticPreview();
  }, [uiState.active, selectedSpec, fetchStaticPreview]);

  const activePreview = uiState.active ? uiState.preview : staticPreview;
  const gridLocked = Boolean(activePreview?.geometry);
  const activePiecesReady = uiState.active
    ? Boolean(uiState.diagnostics?.piecesReady)
    : Boolean(staticPreview?.piecesReady);
  const liveOrientation: Orientation =
    orientMode === 'auto'
      ? uiState.active
        ? (uiState.diagnostics?.orientation ?? uiState.lastOrientation ?? 'red_bottom')
        : (staticPreview?.orientation ?? 'red_bottom')
      : orientMode;
  const isAnimating = uiState.active ? Boolean(uiState.diagnostics?.isAnimating) : false;
  const followStatus = uiState.active ? (uiState.diagnostics?.followStatus ?? '') : '';
  const confPct = uiState.active ? uiState.confidencePct : (staticPreview?.confidencePct ?? null);
  const recognizedFen = uiState.active
    ? (uiState.diagnostics?.recognizedFen ?? null)
    : (staticPreview?.recognizedFen ?? null);
  const recognizedPieceCount = uiState.active
    ? (uiState.diagnostics?.recognizedPieceCount ?? null)
    : (staticPreview?.recognizedPieceCount ?? null);
  const activeHasTemplates = uiState.active
    ? Boolean(uiState.diagnostics?.hasTemplates)
    : Boolean(staticPreview?.hasTemplates);
  const activeHasDetector = uiState.active
    ? Boolean(
        uiState.diagnostics?.recognizer &&
          uiState.diagnostics.recognizer !== 'template_no_ai' &&
          uiState.diagnostics.recognizer !== 'none',
      )
    : Boolean(staticPreview?.hasDetector);

  const effectiveOurSide: 'red' | 'black' =
    ourSideChoice === 'auto'
      ? liveOrientation === 'black_bottom'
        ? 'black'
        : 'red'
      : ourSideChoice;

  const statusShort = (() => {
    if (!uiState.active) {
      if (previewLoading) return '采集中';
      if (activePiecesReady) return '就绪（未连线）';
      return gridLocked ? '已定位（未连线）' : '未连线';
    }
    if (isAnimating || followStatus === 'settling' || followStatus === 'animating') {
      return '画面变动中';
    }
    switch (followStatus) {
      case 'pending':
        return '确认中';
      case 'confirmed':
      case 'verified':
        return '已跟进';
      case 'flipped':
        return '方向已翻转';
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
    () => buildGridLines(activePreview?.geometry ?? null),
    [activePreview?.geometry],
  );

  const overlayPieces = useMemo(() => {
    if (!showPiecesOverlay || !activePreview?.geometry || !recognizedFen) return [];
    const parsed = parseFenToPieces(recognizedFen);
    if (!parsed) return [];
    const geom = activePreview.geometry;
    const radius = Math.max(8, Math.min(geom.cell_pitch_x, geom.cell_pitch_y) * 0.34);
    const items: {
      key: string;
      x: number;
      y: number;
      r: number;
      label: string;
      camp: 'red' | 'black';
    }[] = [];
    for (const pc of parsed.pieces) {
      const bf = liveOrientation === 'red_bottom' ? pc.col : 8 - pc.col;
      const br = liveOrientation === 'red_bottom' ? pc.row : 9 - pc.row;
      const pt = projectBoardPoint(geom.h_img_from_board, bf, br);
      if (!pt) continue;
      items.push({
        key: `${pc.row}-${pc.col}`,
        x: pt.x,
        y: pt.y,
        r: radius,
        label: PIECE_LABELS[pc.camp][pc.type].simplified,
        camp: pc.camp,
      });
    }
    return items;
  }, [showPiecesOverlay, activePreview?.geometry, recognizedFen, liveOrientation]);

  const setNotice = (kind: 'ok' | 'err', text: string) => {
    setFeedback({ kind, text });
    onStatus(text);
  };

  const handleChangeOrientMode = async (next: OrientationMode) => {
    if (onChangeOrientationPref) {
      onChangeOrientationPref({ orientationMode: next });
    } else {
      setFallbackOrientMode(next);
    }
    const label =
      next === 'auto'
        ? '已切回自动朝向识别'
        : `已锁定棋盘朝向：${next === 'black_bottom' ? '黑方在下' : '红方在下'}`;
    if (!uiState.active) {
      setNotice('ok', label);
      return;
    }
    try {
      await linkSetOrientation(
        next === 'auto' ? null : next,
        showOurSideSelector ? ourSideChoice : undefined,
      );
      setNotice('ok', label);
    } catch (e) {
      setNotice('err', `切换朝向失败：${String(e)}`);
    }
  };

  const handleChangeOurSide = async (next: OurSideChoice) => {
    if (onChangeOrientationPref) {
      onChangeOrientationPref({ ourSideChoice: next });
    } else {
      setFallbackOurSide(next);
    }
    const label =
      next === 'auto'
        ? '我方执色已设为跟随棋盘下方'
        : `我方执色已切换为${next === 'black' ? '黑方' : '红方'}`;
    if (!uiState.active) {
      setNotice('ok', label);
      return;
    }
    try {
      await linkSetOrientation(orientMode === 'auto' ? null : orientMode, next);
      setNotice('ok', label);
    } catch (e) {
      setNotice('err', `切换我方执色失败：${String(e)}`);
    }
  };

  const reidentify = async (resetTemplates: boolean) => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await linkResyncVision(
        showOurSideSelector ? ourSideChoice : undefined,
        orientMode === 'auto' ? null : orientMode,
        resetTemplates,
      );
      setFenInput(res.fen);
      const orientText = res.orientation === 'black_bottom' ? '黑方在下' : '红方在下';
      setNotice(
        'ok',
        resetTemplates
          ? `已重置棋子模板并重新识别（${orientText}）`
          : `已重新识别外部画面（${orientText}）并同步`,
      );
      onSynced?.();
    } catch (e) {
      setNotice('err', `${resetTemplates ? '重置模板' : '重新识别'}失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const syncWithFen = async (fen: string, label: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      setFenInput(fen);
      await linkResyncFen(fen, showOurSideSelector ? effectiveOurSide : undefined, liveOrientation);
      setNotice('ok', `${label}：已对齐跟踪局面`);
      onSynced?.();
    } catch (e) {
      setNotice('err', `同步失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const sampleTemplates = async (fen: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      const pid = profileName.trim() || 'default';
      const useFen = fen.trim() || INITIAL_FEN;
      setFenInput(useFen);
      await linkCaptureTemplatesFromFen(pid, useFen, liveOrientation);
      await onRefreshProfiles?.();
      setNotice('ok', `已从当前画面采样并保存模板至方案「${pid}」`);
    } catch (e) {
      setNotice('err', `采样模板失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const doExportDataset = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const fen = uiState.lastFen ?? fenInput.trim();
      const outPath = await linkExportDataset(fen, liveOrientation);
      setNotice('ok', `已导出本机标注样本：${outPath}`);
    } catch (e) {
      setNotice('err', `导出标注样本失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const topCampLabel = liveOrientation === 'black_bottom' ? '红方（上）' : '黑方（上）';
  const botCampLabel = liveOrientation === 'black_bottom' ? '黑方（下）' : '红方（下）';

  return (
    <div className="space-y-3">
      {uiState.resyncPrompt && (
        <div className="rounded-md border border-[var(--xq-accent-gold)]/40 bg-[var(--xq-accent-gold)]/10 px-2.5 py-1.5 text-xs text-[var(--xq-accent-gold)]">
          画面或朝向可能变化，点击下方「重新识别」即可一键对齐
        </div>
      )}

      <div className="rounded-lg border xq-border bg-[var(--xq-bg-canvas)] p-2.5 flex flex-col items-center justify-center min-h-44 relative overflow-hidden gap-1.5">
        {activePreview ? (
          <>
            <div className="w-full flex items-center justify-between gap-2 text-[0.68rem]">
              <span
                className={`px-1.5 py-0.5 rounded border xq-border bg-[var(--xq-bg-surface)] ${
                  liveOrientation === 'black_bottom'
                    ? 'text-[var(--xq-accent-crimson)]'
                    : 'xq-text-secondary'
                }`}
              >
                {topCampLabel}
              </span>
              {!uiState.active && selectedLabel && (
                <span className="truncate xq-text-muted max-w-[14rem]" title={selectedLabel}>
                  预览：{selectedLabel}
                </span>
              )}
              <button
                type="button"
                onClick={() => setShowPiecesOverlay((v) => !v)}
                disabled={!recognizedFen || !gridLocked}
                title="在预览网格上显示当前识别出的棋子，便于核对是否认准"
                className={`px-2 py-0.5 rounded border text-[0.68rem] flex items-center gap-1 cursor-pointer disabled:opacity-40 ${
                  showPiecesOverlay ? 'xq-btn-option-active' : 'xq-btn-secondary'
                }`}
              >
                {showPiecesOverlay ? (
                  <EyeOff className="w-3 h-3" />
                ) : (
                  <Eye className="w-3 h-3" />
                )}
                <span>核对棋子</span>
              </button>
            </div>

            <div className="relative inline-block max-w-full">
              <img
                src={`data:image/jpeg;base64,${activePreview.jpegBase64}`}
                alt="连线画面预览"
                className="max-h-60 w-auto rounded block"
              />
              {gridLines.length > 0 && (
                <svg
                  viewBox={`0 0 ${activePreview.width} ${activePreview.height}`}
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
                      strokeWidth={Math.max(1.5, activePreview.width / 280)}
                      strokeOpacity={0.8}
                    />
                  ))}
                  {overlayPieces.map((pc) => (
                    <g key={pc.key}>
                      <circle
                        cx={pc.x}
                        cy={pc.y}
                        r={pc.r}
                        fill="var(--xq-bg-surface)"
                        fillOpacity={0.9}
                        stroke={
                          pc.camp === 'red'
                            ? 'var(--xq-accent-crimson)'
                            : 'var(--xq-text-primary)'
                        }
                        strokeWidth={Math.max(1.5, activePreview.width / 320)}
                      />
                      <text
                        x={pc.x}
                        y={pc.y}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fontSize={pc.r * 1.15}
                        fontWeight="bold"
                        fill={
                          pc.camp === 'red'
                            ? 'var(--xq-accent-crimson)'
                            : 'var(--xq-text-primary)'
                        }
                      >
                        {pc.label}
                      </text>
                    </g>
                  ))}
                </svg>
              )}
            </div>

            <div className="w-full flex items-center justify-between gap-2 text-[0.68rem]">
              <span
                className={`px-1.5 py-0.5 rounded border xq-border bg-[var(--xq-bg-surface)] ${
                  liveOrientation === 'black_bottom'
                    ? 'xq-text-secondary'
                    : 'text-[var(--xq-accent-crimson)]'
                }`}
              >
                {botCampLabel}
              </span>
              <span className="xq-text-muted">状态：{statusShort}</span>
            </div>
          </>
        ) : !uiState.active && !selectedSpec ? (
          <div className="text-xs xq-text-muted text-center space-y-2 py-2">
            <Camera className="w-6 h-6 mx-auto opacity-60" />
            <div>尚未选择目标窗口，请先在「目标与设置」点选棋盘窗口</div>
            {onBackToSetup && (
              <button
                type="button"
                onClick={onBackToSetup}
                className="px-3 py-1 rounded-md xq-btn-secondary text-xs cursor-pointer"
              >
                去选择窗口
              </button>
            )}
          </div>
        ) : !uiState.active && previewLoading ? (
          <div className="text-xs xq-text-muted text-center space-y-1.5 py-2">
            <RefreshCw className="w-5 h-5 mx-auto opacity-70 animate-spin" />
            <div>正在获取「{selectedLabel || '目标窗口'}」画面预览…</div>
          </div>
        ) : !uiState.active && previewError ? (
          <div className="text-xs text-[var(--xq-accent-gold)] text-center space-y-1.5 px-3 py-2">
            <div>{previewError}</div>
          </div>
        ) : (
          <div className="text-xs xq-text-muted text-center space-y-1">
            <Camera className="w-6 h-6 mx-auto opacity-60" />
            <div>正在等待连线画面帧…</div>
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
          朝向：
          <span className="xq-text-primary">
            {liveOrientation === 'black_bottom' ? '黑方在下' : '红方在下'}
          </span>
          <span className="ml-0.5">({orientMode === 'auto' ? '自动' : '锁定'})</span>
        </span>
        <span>
          识别：
          <span
            className={
              activePiecesReady ? 'text-[var(--xq-accent-jade)]' : 'text-[var(--xq-accent-gold)]'
            }
          >
            {activePiecesReady
              ? `就绪${confPct != null ? ` ${confPct}%` : ''}${recognizedPieceCount != null ? ` · ${recognizedPieceCount}子` : ''}`
              : '未就绪'}
          </span>
        </span>
      </div>

      {gridLocked && !activePiecesReady && (
        <div className="rounded-md border border-[var(--xq-accent-gold)]/40 bg-[var(--xq-accent-gold)]/10 px-2.5 py-1.5 text-[0.72rem] text-[var(--xq-accent-gold)]">
          {!activeHasTemplates && !activeHasDetector
            ? `尚未学习该棋盘棋子：请在开局（或刚走第一手）时点「${uiState.active ? '重新识别' : '刷新预览'}」，或${uiState.active ? '' : '连线后'}展开「高级纠错」按当前盘面校准一次（学会后自动记住）`
            : `棋子识别置信度不足，请确认棋盘静止且无弹窗遮挡后点「${uiState.active ? '重新识别' : '刷新预览'}」`}
        </div>
      )}

      <div className="space-y-2.5 rounded-lg border xq-border p-3 bg-[var(--xq-bg-surface)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-[0.7rem] xq-text-muted shrink-0">朝向</span>
            <div className="inline-flex rounded-md border xq-border bg-[var(--xq-bg-canvas)] p-0.5 gap-0.5">
              {(
                [
                  { id: 'auto', label: '自动' },
                  { id: 'red_bottom', label: '红下' },
                  { id: 'black_bottom', label: '黑下' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={busy}
                  onClick={() => void handleChangeOrientMode(opt.id)}
                  className={`px-2 py-0.5 rounded text-xs cursor-pointer ${
                    orientMode === opt.id
                      ? 'xq-btn-option-active'
                      : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {showOurSideSelector && (
            <div className="flex items-center gap-1.5">
              <span className="text-[0.7rem] xq-text-muted shrink-0">我方</span>
              <div className="inline-flex rounded-md border xq-border bg-[var(--xq-bg-canvas)] p-0.5 gap-0.5">
                {(
                  [
                    { id: 'auto', label: '跟随下方' },
                    { id: 'red', label: '执红' },
                    { id: 'black', label: '执黑' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={busy}
                    onClick={() => void handleChangeOurSide(opt.id)}
                    className={`px-2 py-0.5 rounded text-xs cursor-pointer ${
                      ourSideChoice === opt.id
                        ? 'xq-btn-option-active'
                        : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {uiState.active ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void reidentify(false)}
              className="w-full px-3.5 py-1.5 rounded-md xq-btn-primary text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
              <span>重新识别</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={!selectedSpec || previewLoading}
              onClick={() => void fetchStaticPreview()}
              className="w-full px-3.5 py-1.5 rounded-md xq-btn-primary text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${previewLoading ? 'animate-spin' : ''}`} />
              <span>刷新预览</span>
            </button>
          )}
        </div>

        {feedback && (
          <div
            className={`text-xs px-2.5 py-1.5 rounded-md border ${
              feedback.kind === 'err'
                ? 'border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/10 text-[var(--xq-accent-crimson)]'
                : 'border-[var(--xq-accent-jade)]/40 bg-[var(--xq-accent-jade)]/10 text-[var(--xq-accent-jade)]'
            }`}
          >
            {feedback.text}
          </div>
        )}

        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex items-center gap-1 text-[0.7rem] xq-text-muted hover:text-[var(--xq-text-secondary)] cursor-pointer"
        >
          <ChevronDown
            className={`w-3.5 h-3.5 transition-transform ${showAdvanced ? 'rotate-180' : ''}`}
          />
          <span>高级纠错（手动 FEN / 方案保存）</span>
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
                onClick={() => void reidentify(true)}
                title="更换外部棋盘皮肤或识别错乱时，清空旧棋子模板并从当前画面重新学习"
                className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-45"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>重置棋子模板（换皮肤）</span>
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
