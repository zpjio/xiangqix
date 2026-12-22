import type { BoardGeometryDto } from '../types/link';

const MAX_FEEDBACK_LONG_EDGE = 1280;
const TARGET_MAX_DATA_URL_LEN = 680_000; // ~500KB binary JPEG

function projectBoardCorner(
  h: number[][],
  bf: number,
  br: number,
): { x: number; y: number } | null {
  if (!h || h.length < 3) return null;
  const r0 = h[0];
  const r1 = h[1];
  const r2 = h[2];
  if (!r0 || !r1 || !r2) return null;
  const nx = (r0[0] ?? 0) * bf + (r0[1] ?? 0) * br + (r0[2] ?? 0);
  const ny = (r1[0] ?? 0) * bf + (r1[1] ?? 0) * br + (r1[2] ?? 0);
  const nw = (r2[0] ?? 0) * bf + (r2[1] ?? 0) * br + (r2[2] ?? 0);
  if (Math.abs(nw) < 1e-9) return null;
  return { x: nx / nw, y: ny / nw };
}

function computePrivacyBoardCropRect(
  geometry: BoardGeometryDto | null | undefined,
  imgWidth: number,
  imgHeight: number,
  padCells = 0.65,
): { sx: number; sy: number; sw: number; sh: number } | null {
  if (!geometry?.h_img_from_board || imgWidth <= 0 || imgHeight <= 0) return null;
  const corners: [number, number][] = [
    [-padCells, -padCells],
    [8 + padCells, -padCells],
    [8 + padCells, 9 + padCells],
    [-padCells, 9 + padCells],
  ];
  const projected = corners.map(([bf, br]) =>
    projectBoardCorner(geometry.h_img_from_board, bf, br),
  );
  if (projected.some((pt) => !pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y))) {
    return null;
  }
  const xs = projected.map((pt) => pt!.x);
  const ys = projected.map((pt) => pt!.y);
  const minX = Math.max(0, Math.floor(Math.min(...xs)));
  const minY = Math.max(0, Math.floor(Math.min(...ys)));
  const maxX = Math.min(imgWidth, Math.ceil(Math.max(...xs)));
  const maxY = Math.min(imgHeight, Math.ceil(Math.max(...ys)));
  const sw = maxX - minX;
  const sh = maxY - minY;
  if (sw < 32 || sh < 32) return null;
  return { sx: minX, sy: minY, sw, sh };
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('无法读取待反馈的棋盘画面'));
    img.src = src;
  });
}

/**
 * 裁剪并压缩用于视觉模型优化的棋盘反馈图片：
 * - 若已定位棋盘几何，仅裁剪棋盘区域（剥离窗口外的聊天记录、头像和桌面背景）；
 * - 长边限制在 1280px 内，JPEG 压缩控制在 ~500KB 以内。
 */
export async function prepareVisionFeedbackImage(
  imageSrc: string,
  geometry?: BoardGeometryDto | null,
): Promise<{ dataUrl: string; cropped: boolean }> {
  const img = await loadImageElement(imageSrc);
  const natW = img.naturalWidth;
  const natH = img.naturalHeight;
  if (natW <= 0 || natH <= 0) {
    throw new Error('画面尺寸无效，无法提交反馈');
  }

  const crop = computePrivacyBoardCropRect(geometry, natW, natH);
  const sx = crop ? crop.sx : 0;
  const sy = crop ? crop.sy : 0;
  const sw = crop ? crop.sw : natW;
  const sh = crop ? crop.sh : natH;

  const longEdge = Math.max(sw, sh);
  const scale = longEdge > MAX_FEEDBACK_LONG_EDGE ? MAX_FEEDBACK_LONG_EDGE / longEdge : 1;
  const outW = Math.max(1, Math.round(sw * scale));
  const outH = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法初始化画布以压缩棋盘画面');
  }
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);

  let dataUrl = canvas.toDataURL('image/jpeg', 0.82);
  if (dataUrl.length > TARGET_MAX_DATA_URL_LEN) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.7);
  }
  if (dataUrl.length > TARGET_MAX_DATA_URL_LEN) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.56);
  }

  return { dataUrl, cropped: Boolean(crop) };
}

/**
 * 归一化外部应用名（严禁传入 window_title，避免泄露聊天对象或网页标题）。
 */
export function normalizeFeedbackAppName(
  rawAppName: string | null | undefined,
  sourceKind?: 'window' | 'monitor' | 'camera' | 'image_upload',
): string | null {
  if (sourceKind === 'camera') return 'camera';
  if (sourceKind === 'monitor') return 'monitor';
  if (sourceKind === 'image_upload') return 'image_upload';
  const cleaned = (rawAppName ?? '')
    .trim()
    .replace(/\.(exe|app)$/i, '')
    .trim();
  if (!cleaned) return null;
  if (/^(wechat|weixin|微信)$/i.test(cleaned)) return 'WeChat';
  return cleaned.slice(0, 64);
}
