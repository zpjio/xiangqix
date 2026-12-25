import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  Crosshair,
  Eye,
  EyeOff,
  Flag,
  Play,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react';
import { PIECE_LABELS } from '../../constants/xiangqiConstants';
import {
  linkActivateTargetWindow,
  linkCaptureTemplatesFromFen,
  linkCorrectPreviewSquares,
  linkPreviewTarget,
  linkResyncFen,
  linkResyncVision,
  linkSetOrientation,
} from '../../linkBridge';
import { useLiveLinkPreview } from '../../hooks/useLinkController';
import type {
  BoardGeometryDto,
  LinkMode,
  LinkUiState,
  Orientation,
  OrientationMode,
  OurSideChoice,
  ProblemSquareDto,
  ProfileSummaryDto,
  RecognitionStage,
  SourceSpecDto,
  TargetPreviewDto,
} from '../../types/link';
import { INITIAL_FEN, parseFenToPieces } from '../../utils/xiangqiRules';
import { cloudSubmitVisionFeedback } from '../../cloudBridge';
import {
  normalizeFeedbackAppName,
  prepareVisionFeedbackImage,
} from '../../utils/visionFeedback';
import { FieldHint } from '../FieldHint';

export interface LinkCalibrateViewProps {
  uiState: LinkUiState;
  profiles: ProfileSummaryDto[];
  selectedProfileId: string | null;
  selectedSpec: SourceSpecDto | null;
  selectedLabel?: string;
  selectedAppName?: string | null;
  activeModelId?: string | null;
  linkMode: LinkMode;
  currentBoardFen: string;
  initialStaticPreview?: TargetPreviewDto | null;
  initialStaticPreviewFetchedAt?: number;
  onStaticPreviewChange?: (preview: TargetPreviewDto | null) => void;
  onChangeOrientationPref?: (next: {
    orientationMode?: OrientationMode;
    ourSideChoice?: OurSideChoice;
  }) => void;
  onRefreshProfiles?: () => Promise<void>;
  onBackToSetup?: () => void;
  onResumeLink?: () => Promise<boolean>;
  onSynced?: () => void;
  onStatus: (msg: string) => void;
}

export function projectBoardPoint(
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

export function buildGridLines(geom: BoardGeometryDto | null) {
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

function solveHomographyFrom4Corners(
  corners: [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number }],
): BoardGeometryDto | null {
  const boardPts: [number, number][] = [
    [0, 0],
    [8, 0],
    [8, 9],
    [0, 9],
  ];
  const a: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [bf, br] = boardPts[i]!;
    const { x, y } = corners[i]!;
    a.push([bf, br, 1, 0, 0, 0, -bf * x, -br * x]);
    b.push(x);
    a.push([0, 0, 0, bf, br, 1, -bf * y, -br * y]);
    b.push(y);
  }
  const n = 8;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
    }
    if (Math.abs(a[pivot]![col]!) < 1e-8) return null;
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    [b[col], b[pivot]] = [b[pivot]!, b[col]!];
    const div = a[col]![col]!;
    for (let j = col; j < n; j++) a[col]![j]! /= div;
    b[col]! /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = a[r]![col]!;
      for (let j = col; j < n; j++) a[r]![j]! -= factor * a[col]![j]!;
      b[r]! -= factor * b[col]!;
    }
  }
  const pitchX = (Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y) + Math.hypot(corners[2].x - corners[3].x, corners[2].y - corners[3].y)) / 16;
  const pitchY = (Math.hypot(corners[3].x - corners[0].x, corners[3].y - corners[0].y) + Math.hypot(corners[2].x - corners[1].x, corners[2].y - corners[1].y)) / 18;
  return {
    h_img_from_board: [
      [b[0]!, b[1]!, b[2]!],
      [b[3]!, b[4]!, b[5]!],
      [b[6]!, b[7]!, 1],
    ],
    cell_pitch_x: Math.max(8, pitchX),
    cell_pitch_y: Math.max(8, pitchY),
  };
}

const RED_PIECE_PICK_OPTIONS: { code: string; label: string }[] = [
  { code: 'K', label: '帅' },
  { code: 'A', label: '仕' },
  { code: 'B', label: '相' },
  { code: 'N', label: '马' },
  { code: 'R', label: '车' },
  { code: 'C', label: '炮' },
  { code: 'P', label: '兵' },
];

const BLACK_PIECE_PICK_OPTIONS: { code: string; label: string }[] = [
  { code: 'k', label: '将' },
  { code: 'a', label: '士' },
  { code: 'b', label: '象' },
  { code: 'n', label: '马' },
  { code: 'r', label: '车' },
  { code: 'c', label: '炮' },
  { code: 'p', label: '卒' },
];

export const LinkCalibrateView: React.FC<LinkCalibrateViewProps> = ({
  uiState,
  profiles: _profiles,
  selectedProfileId,
  selectedSpec,
  selectedLabel,
  selectedAppName = null,
  activeModelId = null,
  linkMode,
  currentBoardFen,
  initialStaticPreview = null,
  initialStaticPreviewFetchedAt = 0,
  onStaticPreviewChange,
  onChangeOrientationPref,
  onRefreshProfiles,
  onBackToSetup,
  onResumeLink,
  onSynced,
  onStatus,
}) => {
  const showOurSideSelector = linkMode === 'auto_play' || uiState.mode === 'auto_play';

  const [fallbackOrientMode, setFallbackOrientMode] = useState<OrientationMode>(
    uiState.orientationMode,
  );
  const [fallbackOurSide, setFallbackOurSide] = useState<OurSideChoice>(uiState.ourSideChoice);
  const orientMode = onChangeOrientationPref ? uiState.orientationMode : fallbackOrientMode;
  const ourSideChoice = onChangeOrientationPref ? uiState.ourSideChoice : fallbackOurSide;
  const [busy, setBusy] = useState(false);
  const [showPiecesOverlay, setShowPiecesOverlay] = useState(true);
  const [editingSquare, setEditingSquare] = useState<{ square: string; reason?: string } | null>(
    null,
  );
  const [adjustingGrid, setAdjustingGrid] = useState(false);
  const [cornerPts, setCornerPts] = useState<
    [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number }] | null
  >(null);
  const draggingCornerRef = useRef<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [hasCorrectedSquare, setHasCorrectedSquare] = useState(false);
  const [visionSampleState, setVisionSampleState] = useState<'idle' | 'submitting' | 'sent'>('idle');
  const initialPredictedFenRef = useRef<string | null>(null);

  const [staticPreview, setStaticPreviewState] = useState<TargetPreviewDto | null>(
    initialStaticPreview,
  );
  const setStaticPreview = useCallback(
    (next: TargetPreviewDto | null) => {
      setStaticPreviewState(next);
      onStaticPreviewChange?.(next);
    },
    [onStaticPreviewChange],
  );
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const livePreview = useLiveLinkPreview();
  const previewReqIdRef = useRef(0);
  const skippedInitialFetchRef = useRef(false);
  const cornerDragRafRef = useRef<number | null>(null);
  const pendingCornerDragRef = useRef<{ idx: number; x: number; y: number } | null>(null);

  useEffect(() => {
    return () => {
      if (cornerDragRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(cornerDragRafRef.current);
      }
    };
  }, []);



  const fetchStaticPreview = useCallback(async () => {
    if (uiState.active || !selectedSpec) return;
    const reqId = ++previewReqIdRef.current;
    initialPredictedFenRef.current = null;
    setHasCorrectedSquare(false);
    setVisionSampleState('idle');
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
  }, [uiState.active, selectedSpec, selectedProfileId, orientMode, setStaticPreview]);

  useEffect(() => {
    initialPredictedFenRef.current = null;
    setHasCorrectedSquare(false);
    setVisionSampleState('idle');
    if (uiState.active || !selectedSpec) {
      previewReqIdRef.current++;
      setPreviewLoading(false);
      if (uiState.active) {
        setStaticPreview(null);
        setPreviewError(null);
      }
      return;
    }
    if (
      !skippedInitialFetchRef.current &&
      initialStaticPreview &&
      initialStaticPreviewFetchedAt > 0 &&
      Date.now() - initialStaticPreviewFetchedAt < 2500
    ) {
      skippedInitialFetchRef.current = true;
      return;
    }
    skippedInitialFetchRef.current = true;
    void fetchStaticPreview();
  }, [
    uiState.active,
    selectedSpec,
    fetchStaticPreview,
    setStaticPreview,
    initialStaticPreview,
    initialStaticPreviewFetchedAt,
  ]);

  const activePreview = uiState.active ? (livePreview ?? uiState.preview) : staticPreview;
  const targetWindowId = selectedSpec?.kind === 'window' ? selectedSpec.value : null;
  const isCameraSource =
    selectedSpec?.kind === 'camera' ||
    uiState.sourceKind === 'camera' ||
    (uiState.active && uiState.targetLabel.startsWith('摄像头'));
  const gridLocked = Boolean(activePreview?.geometry);
  const activePiecesReady = uiState.active
    ? Boolean(uiState.diagnostics?.piecesReady)
    : Boolean(staticPreview?.piecesReady);
  const diagnosis = uiState.active
    ? (uiState.diagnostics?.diagnosis ?? null)
    : (staticPreview?.diagnosis ?? null);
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
  const displayFen = recognizedFen ?? diagnosis?.rawFen ?? null;
  useEffect(() => {
    if (!hasCorrectedSquare && displayFen) {
      initialPredictedFenRef.current = displayFen;
    }
  }, [hasCorrectedSquare, displayFen]);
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
      return isCameraSource ? '等待落子稳定' : '画面变动中';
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

  const activeGeometry = useMemo(() => {
    if (adjustingGrid && cornerPts) {
      return solveHomographyFrom4Corners(cornerPts) ?? activePreview?.geometry ?? null;
    }
    return activePreview?.geometry ?? null;
  }, [adjustingGrid, cornerPts, activePreview?.geometry]);

  const gridLines = useMemo(() => buildGridLines(activeGeometry), [activeGeometry]);

  const problemMap = useMemo(() => {
    const map = new Map<string, ProblemSquareDto>();
    for (const p of diagnosis?.problemSquares ?? []) {
      map.set(p.square, p);
    }
    return map;
  }, [diagnosis?.problemSquares]);

  const intersections = useMemo(() => {
    if (!activeGeometry || !showPiecesOverlay) return [];
    const pieceAtSq = new Map<string, { camp: 'red' | 'black'; label: string }>();
    if (displayFen) {
      const parsed = parseFenToPieces(displayFen);
      if (parsed) {
        for (const pc of parsed.pieces) {
          const sq = `${'abcdefghi'[pc.col]!}${9 - pc.row}`;
          pieceAtSq.set(sq, {
            camp: pc.camp,
            label: PIECE_LABELS[pc.camp][pc.type].simplified,
          });
        }
      }
    }
    const radius = Math.max(
      8,
      Math.min(activeGeometry.cell_pitch_x, activeGeometry.cell_pitch_y) * 0.34,
    );
    const items: {
      square: string;
      x: number;
      y: number;
      r: number;
      piece?: { camp: 'red' | 'black'; label: string };
      problem?: ProblemSquareDto;
    }[] = [];
    for (let row = 0; row < 10; row++) {
      for (let col = 0; col < 9; col++) {
        const bf = liveOrientation === 'red_bottom' ? col : 8 - col;
        const br = liveOrientation === 'red_bottom' ? row : 9 - row;
        const pt = projectBoardPoint(activeGeometry.h_img_from_board, bf, br);
        if (!pt) continue;
        const square = `${'abcdefghi'[col]!}${9 - row}`;
        items.push({
          square,
          x: pt.x,
          y: pt.y,
          r: radius,
          piece: pieceAtSq.get(square),
          problem: problemMap.get(square),
        });
      }
    }
    return items;
  }, [activeGeometry, showPiecesOverlay, displayFen, liveOrientation, problemMap]);

  const toggleAdjustGrid = () => {
    if (adjustingGrid) {
      setAdjustingGrid(false);
      setCornerPts(null);
      return;
    }
    const w = activePreview?.width ?? 640;
    const h = activePreview?.height ?? 480;
    const g = activePreview?.geometry;
    const p0 = g ? projectBoardPoint(g.h_img_from_board, 0, 0) : null;
    const p1 = g ? projectBoardPoint(g.h_img_from_board, 8, 0) : null;
    const p2 = g ? projectBoardPoint(g.h_img_from_board, 8, 9) : null;
    const p3 = g ? projectBoardPoint(g.h_img_from_board, 0, 9) : null;
    setCornerPts([
      p0 ?? { x: w * 0.15, y: h * 0.1 },
      p1 ?? { x: w * 0.85, y: h * 0.1 },
      p2 ?? { x: w * 0.85, y: h * 0.9 },
      p3 ?? { x: w * 0.15, y: h * 0.9 },
    ]);
    setEditingSquare(null);
    setAdjustingGrid(true);
  };

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const idx = draggingCornerRef.current;
    if (idx === null || !svgRef.current || !activePreview) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(0, Math.min(activePreview.width, ((e.clientX - rect.left) / rect.width) * activePreview.width));
    const y = Math.max(0, Math.min(activePreview.height, ((e.clientY - rect.top) / rect.height) * activePreview.height));
    pendingCornerDragRef.current = { idx, x, y };
    if (cornerDragRafRef.current !== null) return;
    cornerDragRafRef.current = requestAnimationFrame(() => {
      cornerDragRafRef.current = null;
      const pending = pendingCornerDragRef.current;
      if (!pending) return;
      pendingCornerDragRef.current = null;
      setCornerPts((prev) => {
        if (!prev) return prev;
        const next: typeof prev = [{ ...prev[0] }, { ...prev[1] }, { ...prev[2] }, { ...prev[3] }];
        next[pending.idx] = { x: pending.x, y: pending.y };
        return next;
      });
    });
  };

  const setNotice = (kind: 'ok' | 'err', text: string) => {
    setFeedback({ kind, text });
    onStatus(text);
  };

  const applySquareCorrection = async (square: string, pieceCode: string | null) => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await linkCorrectPreviewSquares({
        spec: uiState.active ? null : selectedSpec,
        profileId: selectedProfileId,
        orientation: liveOrientation,
        corrections: [{ square, piece: pieceCode }],
        geometryOverride: adjustingGrid ? activeGeometry : null,
        preferredStm: showOurSideSelector ? effectiveOurSide : null,
      });
      if (!uiState.active) {
        setStaticPreview(res);
      }
      setHasCorrectedSquare(true);
      setVisionSampleState('idle');

      const nextProb = !res.piecesReady
        ? res.diagnosis?.problemSquares?.find((p) => p.square !== square)
        : undefined;
      if (nextProb) {
        setShowPiecesOverlay(true);
        setEditingSquare({ square: nextProb.square, reason: nextProb.reason });
      } else {
        setEditingSquare(null);
      }
      setNotice(
        'ok',
        res.piecesReady
          ? '已修正选中棋子，识别已就绪（当前皮肤已自动记住）'
          : nextProb
            ? '已修正当前棋子，已自动定位下一处待核对棋子'
            : `已记录该棋子样本${res.diagnosis?.stageMessage ? ` · ${res.diagnosis.stageMessage}` : ''}`,
      );
    } catch (e) {
      setNotice('err', `应用棋子修正失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const applyManualGrid = async () => {
    if (!cornerPts) return;
    const geom = solveHomographyFrom4Corners(cornerPts);
    if (!geom) {
      setNotice('err', '四角坐标共线，请重新拖动角点');
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await linkCorrectPreviewSquares({
        spec: uiState.active ? null : selectedSpec,
        profileId: selectedProfileId,
        orientation: liveOrientation,
        corrections: [],
        geometryOverride: geom,
        preferredStm: showOurSideSelector ? effectiveOurSide : null,
      });
      if (!uiState.active) {
        setStaticPreview(res);
      }
      setAdjustingGrid(false);
      setCornerPts(null);
      setNotice(
        'ok',
        isCameraSource ? '已锁定摄像头四角透视棋盘' : '已按手动四角对齐棋盘',
      );
    } catch (e) {
      setNotice('err', `应用棋盘对齐失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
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
    const wasPaused = uiState.sessionState === 'paused';
    try {
      const res = await linkResyncVision(
        showOurSideSelector ? ourSideChoice : undefined,
        orientMode === 'auto' ? null : orientMode,
        resetTemplates,
      );

      const orientText = res.orientation === 'black_bottom' ? '黑方在下' : '红方在下';
      setNotice(
        'ok',
        resetTemplates
          ? `已重置棋子模板并重新识别（${orientText}）`
          : wasPaused && showOurSideSelector
            ? `已重新识别当前画面（${orientText}），核对无误后点击下方「确认并继续」`
            : `已重新识别外部画面（${orientText}）并同步`,
      );
      if (!wasPaused) {
        onSynced?.();
      }
    } catch (e) {
      setNotice('err', `${resetTemplates ? '重置模板' : '重新识别'}失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmAndResume = async () => {
    setBusy(true);
    try {
      if (onResumeLink) {
        await onResumeLink();
      }
      onSynced?.();
    } finally {
      setBusy(false);
    }
  };

  const handleActivateTargetWindow = async () => {
    if (targetWindowId == null) return;
    setBusy(true);
    setFeedback(null);
    try {
      await linkActivateTargetWindow(targetWindowId);
      await new Promise((resolve) => window.setTimeout(resolve, 350));
      if (uiState.active) {
        await reidentify(false);
      } else {
        await fetchStaticPreview();
      }
    } catch (e) {
      setNotice('err', `无法切到外部窗口：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const syncWithFen = async (fen: string, label: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      await linkResyncFen(fen, showOurSideSelector ? effectiveOurSide : undefined, liveOrientation);
      setNotice('ok', `${label}：已对齐跟踪局面`);
      onSynced?.();
    } catch (e) {
      setNotice('err', `同步失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitVisionFeedback = async () => {
    if (!activePreview?.jpegBase64 || visionSampleState === 'submitting') return;
    setVisionSampleState('submitting');
    setFeedback(null);
    try {
      const { dataUrl } = await prepareVisionFeedbackImage(
        `data:image/jpeg;base64,${activePreview.jpegBase64}`,
        activeGeometry,
      );
      const sourceKind = isCameraSource
        ? 'camera'
        : selectedSpec?.kind === 'monitor'
          ? 'monitor'
          : 'window';
      const appName = normalizeFeedbackAppName(selectedAppName, sourceKind);
      const predictedFen = initialPredictedFenRef.current ?? displayFen;
      const correctedFen =
        hasCorrectedSquare && displayFen && displayFen !== predictedFen ? displayFen : null;
      const res = await cloudSubmitVisionFeedback({
        imageDataUrl: dataUrl,
        source: 'link_calibrate',
        appName,
        predictedFen,
        correctedFen,
        orientation: liveOrientation,
        modelId: uiState.diagnostics?.recognizer ?? activeModelId ?? null,
        confidencePct: confPct != null ? Math.round(confPct) : null,
      });
      setVisionSampleState('sent');
      setNotice('ok', res.deduplicated ? '该样本已提交过，感谢反馈' : '已收到识别样本，感谢反馈');
    } catch (e) {
      setVisionSampleState('idle');
      setNotice('err', `反馈提交失败：${String(e)}`);
    }
  };

  const showVisionFeedbackEntry =
    Boolean(activePreview?.jpegBase64) &&
    (!activePiecesReady ||
      (confPct != null && confPct < 90) ||
      hasCorrectedSquare ||
      visionSampleState === 'sent');

  const calibrateFromStandardOpening = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const pid = selectedProfileId?.trim() || 'default';
      await linkCaptureTemplatesFromFen(pid, INITIAL_FEN, liveOrientation);
      await linkResyncFen(
        INITIAL_FEN,
        showOurSideSelector ? effectiveOurSide : undefined,
        liveOrientation,
      );
      await onRefreshProfiles?.();
      setNotice('ok', '已按标准开局完成模板学习并同步局面');
      onSynced?.();
    } catch (e) {
      setNotice('err', `按标准开局校准失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const topCampLabel = liveOrientation === 'black_bottom' ? '红方（上）' : '黑方（上）';
  const botCampLabel = liveOrientation === 'black_bottom' ? '黑方（下）' : '红方（下）';

  const stage: RecognitionStage =
    diagnosis?.stage ??
    (activePiecesReady ? 'ready' : gridLocked ? 'learning_skin' : activePreview ? 'grid_not_found' : 'capture_error');
  const step1Ok = Boolean(activePreview) && stage !== 'capture_error';
  const step2Ok = gridLocked && stage !== 'grid_not_found';
  const step3Ok = step2Ok && (stage === 'ready' || stage === 'rule_invalid');
  const step4Ok = stage === 'ready';

  const diagSteps = [
    { key: 'capture', label: '画面', ok: step1Ok, warn: false, err: !step1Ok && Boolean(activePreview) },
    { key: 'grid', label: '棋盘', ok: step2Ok, warn: false, err: step1Ok && !step2Ok },
    { key: 'pieces', label: '棋子', ok: step3Ok, warn: step2Ok && !step3Ok, err: false },
    { key: 'verify', label: '校验', ok: step4Ok, warn: false, err: stage === 'rule_invalid' },
  ];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 h-full min-h-0">
      {/* 左栏：大画布预览与直接操作 */}
      <div className="lg:col-span-7 flex flex-col min-h-0 rounded-xl border xq-border bg-[var(--xq-bg-canvas)] p-3 gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[0.7rem] shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`px-1.5 py-0.5 rounded border xq-border bg-[var(--xq-bg-surface)] shrink-0 ${
                liveOrientation === 'black_bottom'
                  ? 'text-[var(--xq-accent-crimson)]'
                  : 'xq-text-secondary'
              }`}
            >
              {topCampLabel}
            </span>
            {uiState.diagnostics?.recognizer && (
              <span
                className="px-1.5 py-0.5 rounded border xq-border bg-[var(--xq-bg-surface)] xq-text-muted shrink-0"
                title="当前生效的识别引擎"
              >
                {uiState.diagnostics.recognizer === 'fused'
                  ? '模板+AI'
                  : uiState.diagnostics.recognizer === 'detector'
                    ? 'AI'
                    : '模板'}
              </span>
            )}
            {isCameraSource && gridLocked && !adjustingGrid && (
              <span className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] font-medium shrink-0">
                四角已锁定
              </span>
            )}
            {!uiState.active && selectedLabel && (
              <span className="truncate xq-text-muted" title={selectedLabel}>
                {selectedLabel}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {isCameraSource && (
              <FieldHint text="建议固定支架俯拍、避免反光；手动标定四角后将锁定固定透视网格。" />
            )}
            <button
              type="button"
              onClick={toggleAdjustGrid}
              disabled={!activePreview || busy}
              title="拖动四个角点精确对齐棋盘外框交点"
              className={`px-2 py-1 rounded border text-[0.7rem] flex items-center gap-1 cursor-pointer disabled:opacity-40 ${
                adjustingGrid
                  ? 'xq-btn-option-active'
                  : isCameraSource && activePreview && !gridLocked
                    ? 'xq-btn-primary'
                    : 'xq-btn-secondary'
              }`}
            >
              <Crosshair className="w-3 h-3" />
              <span>
                {adjustingGrid ? '取消标定' : isCameraSource ? '标定四角' : '对齐棋盘'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowPiecesOverlay((v) => !v);
                setEditingSquare(null);
              }}
              disabled={!displayFen || !gridLocked}
              title="显示识别出的棋子并支持点击单个交点直接纠错"
              className={`px-2 py-1 rounded border text-[0.7rem] flex items-center gap-1 cursor-pointer disabled:opacity-40 ${
                showPiecesOverlay ? 'xq-btn-option-active' : 'xq-btn-secondary'
              }`}
            >
              {showPiecesOverlay ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
              <span>核对棋子</span>
            </button>
          </div>
        </div>

        {isCameraSource && !adjustingGrid && activePreview && !gridLocked && (
          <div className="flex items-center justify-between gap-2 text-[0.7rem] px-2.5 py-1.5 rounded-lg border border-[var(--xq-accent-gold)]/35 bg-[var(--xq-accent-gold)]/8 shrink-0">
            <span className="xq-text-secondary">
              尚未锁定棋盘透视，请点击右上角「标定四角」对齐实体棋盘
            </span>
          </div>
        )}

        {adjustingGrid && (
          <div className="flex items-center justify-between gap-2 text-[0.7rem] px-2.5 py-1.5 rounded-lg border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/10 shrink-0">
            <span className="xq-text-primary">
              拖动「左上 / 右上 / 右下 / 左下」圆点对齐棋盘四角交点
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {activePreview?.geometry && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    const g = activePreview.geometry;
                    if (!g) return;
                    const p0 = projectBoardPoint(g.h_img_from_board, 0, 0);
                    const p1 = projectBoardPoint(g.h_img_from_board, 8, 0);
                    const p2 = projectBoardPoint(g.h_img_from_board, 8, 9);
                    const p3 = projectBoardPoint(g.h_img_from_board, 0, 9);
                    if (p0 && p1 && p2 && p3) {
                      setCornerPts([p0, p1, p2, p3]);
                    }
                  }}
                  className="px-2 py-0.5 rounded xq-btn-secondary text-[0.7rem] cursor-pointer"
                >
                  还原自动
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void applyManualGrid()}
                className="px-2.5 py-0.5 rounded xq-btn-primary text-[0.7rem] flex items-center gap-1 cursor-pointer"
              >
                <Check className="w-3 h-3" />
                <span>应用对齐</span>
              </button>
            </div>
          </div>
        )}

        <div className="flex-1 min-h-0 flex items-center justify-center overflow-hidden">
          {activePreview ? (
            <div className="relative inline-block max-w-full max-h-full">
              <img
                src={`data:image/jpeg;base64,${activePreview.jpegBase64}`}
                alt="连线画面预览"
                className="max-h-[min(430px,54vh)] max-w-full w-auto rounded block select-none object-contain"
                draggable={false}
              />
              {(gridLines.length > 0 || adjustingGrid) && (
                <svg
                  ref={svgRef}
                  viewBox={`0 0 ${activePreview.width} ${activePreview.height}`}
                  onPointerMove={handleSvgPointerMove}
                  onPointerUp={(e) => {
                    draggingCornerRef.current = null;
                    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                      e.currentTarget.releasePointerCapture(e.pointerId);
                    }
                  }}
                  onPointerCancel={(e) => {
                    draggingCornerRef.current = null;
                    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                      e.currentTarget.releasePointerCapture(e.pointerId);
                    }
                  }}
                  className={`absolute inset-0 w-full h-full ${
                    showPiecesOverlay || adjustingGrid ? 'pointer-events-auto' : 'pointer-events-none'
                  }`}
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
                      className="pointer-events-none"
                    />
                  ))}
                  {!adjustingGrid &&
                    intersections.map((cell) => {
                      const isEditing = editingSquare?.square === cell.square;
                      const strokeW = Math.max(1.5, activePreview.width / 320);
                      return (
                        <g
                          key={cell.square}
                          onClick={() =>
                            setEditingSquare(
                              isEditing
                                ? null
                                : { square: cell.square, reason: cell.problem?.reason },
                            )
                          }
                          className="cursor-pointer"
                        >
                          <title>
                            {cell.square}
                            {cell.problem ? `：${cell.problem.reason} (${cell.problem.confPct}%)` : '（点击纠错）'}
                          </title>
                          <circle
                            cx={cell.x}
                            cy={cell.y}
                            r={cell.r * 1.05}
                            fill="transparent"
                          />
                          {cell.problem && (
                            <circle
                              cx={cell.x}
                              cy={cell.y}
                              r={cell.r * 1.18}
                              fill="none"
                              stroke={
                                cell.problem.confPct < 45
                                  ? 'var(--xq-accent-crimson)'
                                  : 'var(--xq-accent-gold)'
                              }
                              strokeWidth={strokeW * 1.3}
                            />
                          )}
                          {isEditing && (
                            <circle
                              cx={cell.x}
                              cy={cell.y}
                              r={cell.r * 1.28}
                              fill="none"
                              stroke="var(--xq-accent-jade)"
                              strokeWidth={strokeW * 1.4}
                            />
                          )}
                          {cell.piece && (
                            <>
                              <circle
                                cx={cell.x}
                                cy={cell.y}
                                r={cell.r}
                                fill="var(--xq-bg-surface)"
                                fillOpacity={0.9}
                                stroke={
                                  cell.piece.camp === 'red'
                                    ? 'var(--xq-accent-crimson)'
                                    : 'var(--xq-text-primary)'
                                }
                                strokeWidth={strokeW}
                              />
                              <text
                                x={cell.x}
                                y={cell.y}
                                textAnchor="middle"
                                dominantBaseline="central"
                                fontSize={cell.r * 1.15}
                                fontWeight="bold"
                                fill={
                                  cell.piece.camp === 'red'
                                    ? 'var(--xq-accent-crimson)'
                                    : 'var(--xq-text-primary)'
                                }
                              >
                                {cell.piece.label}
                              </text>
                            </>
                          )}
                        </g>
                      );
                    })}
                  {adjustingGrid && cornerPts && (
                    <polygon
                      points={cornerPts.map((pt) => `${pt.x},${pt.y}`).join(' ')}
                      fill="none"
                      stroke="var(--xq-accent-gold)"
                      strokeWidth={Math.max(1.5, activePreview.width / 300)}
                      strokeDasharray={`${Math.max(6, activePreview.width / 80)} ${Math.max(4, activePreview.width / 120)}`}
                      strokeOpacity={0.85}
                      className="pointer-events-none"
                    />
                  )}
                  {adjustingGrid &&
                    cornerPts?.map((pt, idx) => {
                      const handleR = Math.max(10, activePreview.width / 44);
                      const cornerLabels = ['左上', '右上', '右下', '左下'] as const;
                      return (
                        <g
                          key={idx}
                          className="cursor-grab active:cursor-grabbing"
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            draggingCornerRef.current = idx;
                            svgRef.current?.setPointerCapture?.(e.pointerId);
                          }}
                        >
                          <circle
                            cx={pt.x}
                            cy={pt.y}
                            r={handleR}
                            fill="var(--xq-accent-gold)"
                            fillOpacity={0.92}
                            stroke="var(--xq-bg-canvas)"
                            strokeWidth={Math.max(2, activePreview.width / 240)}
                          />
                          <text
                            x={pt.x}
                            y={pt.y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize={Math.max(8, handleR * 0.72)}
                            fontWeight="bold"
                            fill="var(--xq-bg-canvas)"
                            className="pointer-events-none select-none"
                          >
                            {cornerLabels[idx]}
                          </text>
                        </g>
                      );
                    })}
                </svg>
              )}
            </div>
          ) : !uiState.active && !selectedSpec ? (
            <div className="text-xs xq-text-muted text-center space-y-2 py-4">
              <Camera className="w-7 h-7 mx-auto opacity-60" />
              <div>尚未选择目标，请先在「快速连线」点选窗口或摄像头</div>
              {onBackToSetup && (
                <button
                  type="button"
                  onClick={onBackToSetup}
                  className="px-3 py-1 rounded-md xq-btn-secondary text-xs cursor-pointer"
                >
                  去选择目标
                </button>
              )}
            </div>
          ) : !uiState.active && previewLoading ? (
            <div className="text-xs xq-text-muted text-center space-y-1.5 py-4">
              <RefreshCw className="w-5 h-5 mx-auto opacity-70 animate-spin" />
              <div>正在获取「{selectedLabel || '目标窗口'}」画面预览…</div>
            </div>
          ) : !uiState.active && previewError ? (
            <div className="text-xs text-[var(--xq-accent-gold)] text-center space-y-1.5 px-3 py-4">
              <div>{previewError}</div>
            </div>
          ) : (
            <div className="text-xs xq-text-muted text-center space-y-1 py-4">
              <Camera className="w-7 h-7 mx-auto opacity-60" />
              <div>正在等待连线画面帧…</div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 text-[0.7rem] shrink-0">
          <span
            className={`px-1.5 py-0.5 rounded border xq-border bg-[var(--xq-bg-surface)] ${
              liveOrientation === 'black_bottom'
                ? 'xq-text-secondary'
                : 'text-[var(--xq-accent-crimson)]'
            }`}
          >
            {botCampLabel}
          </span>
          <span className="xq-text-muted truncate">
            {showPiecesOverlay && !adjustingGrid
              ? '点画布高亮棋子可直接修正并记住皮肤'
              : `状态：${statusShort}`}
          </span>
        </div>
      </div>

      {/* 右栏：固定诊断、控制与零抖动纠错检视器 */}
      <div className="lg:col-span-5 flex flex-col gap-3 min-h-0 overflow-y-auto xq-scrollbar pr-0.5">
        {uiState.resyncPrompt && (
          <div className="rounded-lg border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/10 px-3 py-2 text-xs text-[var(--xq-accent-gold)] shrink-0">
            画面或朝向可能变化，点击下方「重新识别」即可一键对齐
          </div>
        )}

        {/* 1. 四步诊断步进器 */}
        <div className="rounded-xl border xq-border bg-[var(--xq-bg-surface)] p-3 space-y-2.5 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold xq-text-primary">识别诊断</span>
            <span
              className={`text-[0.7rem] font-medium font-mono-tabular ${
                activePiecesReady ? 'text-[var(--xq-accent-jade)]' : 'text-[var(--xq-accent-gold)]'
              }`}
            >
              {activePiecesReady
                ? `就绪${confPct != null ? ` ${confPct}%` : ''}${recognizedPieceCount != null ? ` · ${recognizedPieceCount}子` : ''}`
                : diagnosis
                  ? `红${diagnosis.redCount} / 黑${diagnosis.blackCount}（需各≤16）`
                  : '未就绪'}
            </span>
          </div>

          <div className="grid grid-cols-4 gap-1.5">
            {diagSteps.map((st, idx) => (
              <div
                key={st.key}
                className={`rounded-md border px-2 py-1.5 text-center text-[0.68rem] flex flex-col items-center gap-0.5 ${
                  st.ok
                    ? 'border-[var(--xq-accent-jade)]/40 bg-[var(--xq-accent-jade)]/10 text-[var(--xq-accent-jade)]'
                    : st.err
                      ? 'border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/10 text-[var(--xq-accent-crimson)]'
                      : st.warn
                        ? 'border-[var(--xq-accent-gold)]/40 bg-[var(--xq-accent-gold)]/10 text-[var(--xq-accent-gold)]'
                        : 'xq-border bg-[var(--xq-bg-canvas)] xq-text-muted'
                }`}
              >
                <span className="inline-flex items-center gap-0.5 font-medium">
                  {st.ok ? <CheckCircle2 className="w-3 h-3" /> : <span>{idx + 1}.</span>}
                  <span>{st.label}</span>
                </span>
              </div>
            ))}
          </div>

          {!activePiecesReady && activePreview && (
            <div
              className={`rounded-lg border px-2.5 py-2 text-[0.7rem] space-y-1.5 ${
                stage === 'grid_not_found' || stage === 'rule_invalid' || stage === 'capture_error'
                  ? 'border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/10 text-[var(--xq-accent-crimson)]'
                  : 'border-[var(--xq-accent-gold)]/40 bg-[var(--xq-accent-gold)]/10 text-[var(--xq-accent-gold)]'
              }`}
            >
              <div className="leading-snug">
                {diagnosis?.stageMessage ??
                  (!activeHasTemplates && !activeHasDetector
                    ? `尚未学习该棋盘皮肤：请在开局时点「${uiState.active ? '重新识别' : '刷新预览'}」，或点击画布棋子修正`
                    : `棋子识别置信度不足，请确认棋盘无遮挡后点「${uiState.active ? '重新识别' : '刷新预览'}」`)}
              </div>
              {diagnosis?.problemSquares && diagnosis.problemSquares.length > 0 && gridLocked && (
                <div className="pt-0.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      const list = diagnosis.problemSquares;
                      const curIdx = editingSquare
                        ? list.findIndex((p) => p.square === editingSquare.square)
                        : -1;
                      const target = list[(curIdx + 1) % list.length]!;
                      setAdjustingGrid(false);
                      setShowPiecesOverlay(true);
                      setEditingSquare({ square: target.square, reason: target.reason });
                    }}
                    className="px-2.5 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] xq-text-primary hover:bg-[var(--xq-bg-canvas)] text-[0.7rem] cursor-pointer disabled:opacity-45"
                  >
                    {editingSquare
                      ? `定位下一处待核对棋子（共 ${diagnosis.problemSquares.length} 处）`
                      : `定位待核对棋子（${diagnosis.problemSquares.length} 处）`}
                  </button>
                </div>
              )}
              {diagnosis?.captureSuspended && targetWindowId != null && (
                <button
                  type="button"
                  disabled={busy || previewLoading}
                  onClick={() => void handleActivateTargetWindow()}
                  className="px-2.5 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] xq-text-primary hover:bg-[var(--xq-bg-canvas)] text-[0.7rem] cursor-pointer disabled:opacity-45"
                >
                  切到外部窗口唤醒画面
                </button>
              )}
            </div>
          )}

          <div className="flex items-center gap-2 pt-0.5">
            {uiState.active ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void reidentify(false)}
                  className={`flex-1 px-3 py-1.5 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45 ${
                    uiState.sessionState === 'paused' ? 'xq-btn-secondary' : 'xq-btn-primary'
                  }`}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                  <span>重新识别</span>
                </button>
                {uiState.sessionState === 'paused' && onResumeLink && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleConfirmAndResume()}
                    className="flex-1 px-3 py-1.5 rounded-md xq-btn-engine-on text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>{showOurSideSelector ? '确认并继续走棋' : '确认并继续观棋'}</span>
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                disabled={!selectedSpec || previewLoading}
                onClick={() => void fetchStaticPreview()}
                className="w-full px-3 py-1.5 rounded-md xq-btn-primary text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${previewLoading ? 'animate-spin' : ''}`} />
                <span>刷新预览画面</span>
              </button>
            )}
          </div>

          {showVisionFeedbackEntry && (
            <div className="pt-2 border-t xq-border flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[0.65rem] xq-text-muted leading-snug">
                  仅上传当前棋盘画面与识别数据用于模型优化
                </span>
                <button
                  type="button"
                  disabled={visionSampleState !== 'idle'}
                  onClick={() => void handleSubmitVisionFeedback()}
                  className={`px-2 py-1 rounded text-[0.68rem] inline-flex items-center gap-1 shrink-0 transition-colors ${
                    visionSampleState === 'sent'
                      ? 'text-[var(--xq-accent-jade)] bg-[var(--xq-accent-jade)]/10 cursor-default'
                      : 'xq-btn-secondary cursor-pointer disabled:opacity-50'
                  }`}
                >
                  {visionSampleState === 'sent' ? (
                    <Check className="w-3 h-3" />
                  ) : (
                    <Flag className="w-3 h-3" />
                  )}
                  <span>
                    {visionSampleState === 'submitting'
                      ? '提交中…'
                      : visionSampleState === 'sent'
                        ? '已反馈'
                        : '反馈识别有误'}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* 2. 朝向与执色 */}
        <div className="rounded-xl border xq-border bg-[var(--xq-bg-surface)] p-3 space-y-2 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs xq-text-secondary shrink-0">棋盘朝向</span>
            <div className="inline-flex rounded-md border xq-border bg-[var(--xq-bg-canvas)] p-0.5 gap-0.5">
              {(
                [
                  { id: 'auto', label: '自动' },
                  { id: 'red_bottom', label: '红方在下' },
                  { id: 'black_bottom', label: '黑方在下' },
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
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs xq-text-secondary shrink-0">我方执色</span>
              <div className="inline-flex rounded-md border xq-border bg-[var(--xq-bg-canvas)] p-0.5 gap-0.5">
                {(
                  [
                    { id: 'auto', label: '底部归我方' },
                    { id: 'red', label: '我执红' },
                    { id: 'black', label: '我执黑' },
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

        {/* 3. 选中棋子纠错器（红黑双行分组 + 独立设为空格） */}
        {showPiecesOverlay && !adjustingGrid && editingSquare && (() => {
          const editingCell = intersections.find((c) => c.square === editingSquare.square);
          const currentLabel = editingCell?.piece
            ? `${editingCell.piece.camp === 'red' ? '红' : '黑'}${editingCell.piece.label}`
            : '空格';
          return (
            <div className="rounded-xl border xq-border bg-[var(--xq-bg-surface)] p-3 space-y-2 shrink-0">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold xq-text-primary truncate">
                  {`当前识别：${currentLabel}${editingSquare.reason ? ` · ${editingSquare.reason}` : ''}`}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void applySquareCorrection(editingSquare.square, null)}
                    className="px-2 py-0.5 rounded border xq-border text-[0.7rem] xq-text-secondary hover:bg-[var(--xq-bg-canvas)] cursor-pointer disabled:opacity-45"
                  >
                    设为空格
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingSquare(null)}
                    className="xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer shrink-0"
                    aria-label="取消选中"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="grid grid-cols-7 gap-1">
                  {RED_PIECE_PICK_OPTIONS.map((opt) => (
                    <button
                      key={opt.code}
                      type="button"
                      disabled={busy}
                      onClick={() => void applySquareCorrection(editingSquare.square, opt.code)}
                      className="py-1 rounded border xq-border text-xs text-center cursor-pointer hover:bg-[var(--xq-bg-canvas)] disabled:opacity-45 text-[var(--xq-accent-crimson)] font-semibold"
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {BLACK_PIECE_PICK_OPTIONS.map((opt) => (
                    <button
                      key={opt.code}
                      type="button"
                      disabled={busy}
                      onClick={() => void applySquareCorrection(editingSquare.square, opt.code)}
                      className="py-1 rounded border xq-border text-xs text-center cursor-pointer hover:bg-[var(--xq-bg-canvas)] disabled:opacity-45 xq-text-primary font-semibold"
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          );
        })()}

        {feedback && (
          <div
            className={`text-xs px-3 py-2 rounded-lg border shrink-0 ${
              feedback.kind === 'err'
                ? 'border-[var(--xq-accent-crimson)]/40 bg-[var(--xq-accent-crimson)]/10 text-[var(--xq-accent-crimson)]'
                : 'border-[var(--xq-accent-jade)]/40 bg-[var(--xq-accent-jade)]/10 text-[var(--xq-accent-jade)]'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {/* 4. 快捷校准与重置（折叠） */}
        <div className="rounded-xl border xq-border bg-[var(--xq-bg-surface)] p-3 space-y-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="w-full flex items-center justify-between gap-2 text-xs font-medium xq-text-secondary hover:text-[var(--xq-text-primary)] cursor-pointer"
          >
            <span>快捷校准与重置</span>
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform ${showAdvanced ? 'rotate-180' : ''}`}
            />
          </button>

          {showAdvanced && (
            <div className="space-y-1.5 pt-2 border-t xq-border">
              <button
                type="button"
                disabled={!uiState.active || busy}
                onClick={() => void calibrateFromStandardOpening()}
                title="当外部棋盘处于标准开局时，一键学习全部棋子样式并同步局面"
                className="w-full px-2.5 py-1.5 rounded-md xq-btn-secondary text-[0.7rem] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
              >
                <Crosshair className="w-3 h-3" />
                <span>按标准开局校准</span>
              </button>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={!uiState.active || busy}
                  onClick={() => void syncWithFen(currentBoardFen, '已用主棋盘局面同步')}
                  title="将象棋X主棋盘当前摆好的局面同步为外部跟踪基准"
                  className="px-2 py-1.5 rounded-md xq-btn-secondary text-[0.7rem] flex items-center justify-center gap-1 cursor-pointer disabled:opacity-45"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>用主棋盘同步</span>
                </button>
                <button
                  type="button"
                  disabled={!uiState.active || busy}
                  onClick={() => void reidentify(true)}
                  title="更换外部棋盘皮肤或识别错乱时，清空旧棋子模板并从当前画面重新学习"
                  className="px-2 py-1.5 rounded-md xq-btn-secondary text-[0.7rem] flex items-center justify-center gap-1 cursor-pointer disabled:opacity-45"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>重置学习</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
