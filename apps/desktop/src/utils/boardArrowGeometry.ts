export interface ArrowGeometryOptions {
  step?: number;
  strokeWidth: number;
  labelRatio?: number;
  scoreText?: string;
}

export interface ArrowLabelPlacement {
  x: number;
  y: number;
  boxWidth: number;
  boxHeight: number;
  fontSize: number;
}

export interface ArrowGeometry {
  isShort: boolean;
  shaftX1: number;
  shaftY1: number;
  shaftX2: number;
  shaftY2: number;
  tipX: number;
  tipY: number;
  headPoints: string;
  headPath: string;
  unifiedPath: string;
  label: ArrowLabelPlacement | null;
}

const BOARD_VIEWBOX_WIDTH = 900;
const BOARD_VIEWBOX_HEIGHT = 1000;
const BOARD_CENTER_X = BOARD_VIEWBOX_WIDTH / 2;
const BOARD_CENTER_Y = BOARD_VIEWBOX_HEIGHT / 2;
const LABEL_VIEWBOX_MARGIN = 8;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function fmt(n: number): string {
  return n.toFixed(2);
}

export function computeArrowGeometry(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  options: ArrowGeometryOptions,
): ArrowGeometry | null {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy);
  if (!Number.isFinite(dist) || dist < 1) {
    return null;
  }

  const step = options.step ?? 95;
  const labelRatio = options.labelRatio ?? 0.5;
  const ux = dx / dist;
  const uy = dy / dist;
  const isShort = dist <= step * 1.45;

  let startTrim = isShort ? 16 : 26;
  let endTrim = isShort ? 8 : 16;
  const minSpan = 12;
  if (dist <= startTrim + endTrim + minSpan) {
    const available = Math.max(0, dist - minSpan);
    const totalTrim = startTrim + endTrim;
    if (totalTrim > 0) {
      const scale = available / totalTrim;
      startTrim *= scale;
      endTrim *= scale;
    } else {
      startTrim = 0;
      endTrim = 0;
    }
  }

  const shaftX1 = x1 + ux * startTrim;
  const shaftY1 = y1 + uy * startTrim;
  const tipX = x2 - ux * endTrim;
  const tipY = y2 - uy * endTrim;

  const rawHeadLen = isShort ? 25 : options.strokeWidth >= 10 ? 30 : 23;
  const maxHeadLen = Math.max(10, (dist - startTrim - endTrim) * 0.62);
  const headLen = Math.min(rawHeadLen, maxHeadLen);
  const headHalfW = isShort ? 13.5 : options.strokeWidth >= 10 ? 15.5 : 12;
  const barbIndent = headLen * 0.22;
  const neckDistFromTip = headLen - barbIndent;

  const shaftHalfW = Math.max(2, options.strokeWidth / 2);
  const tailHalfW = shaftHalfW * 0.86;

  // 虚线箭杆止于箭头内凹颈部中心，与倒钩箭头严丝合缝
  const neckCenterX = tipX - ux * neckDistFromTip;
  const neckCenterY = tipY - uy * neckDistFromTip;
  const shaftX2 = neckCenterX;
  const shaftY2 = neckCenterY;

  const baseX = tipX - ux * headLen;
  const baseY = tipY - uy * headLen;
  const nx = -uy;
  const ny = ux;
  const wingLX = baseX + nx * headHalfW;
  const wingLY = baseY + ny * headHalfW;
  const wingRX = baseX - nx * headHalfW;
  const wingRY = baseY - ny * headHalfW;

  const neckLX = neckCenterX + nx * shaftHalfW;
  const neckLY = neckCenterY + ny * shaftHalfW;
  const neckRX = neckCenterX - nx * shaftHalfW;
  const neckRY = neckCenterY - ny * shaftHalfW;

  const tailLX = shaftX1 + nx * tailHalfW;
  const tailLY = shaftY1 + ny * tailHalfW;
  const tailRX = shaftX1 - nx * tailHalfW;
  const tailRY = shaftY1 - ny * tailHalfW;

  const headPoints = `${fmt(tipX)},${fmt(tipY)} ${fmt(wingLX)},${fmt(wingLY)} ${fmt(wingRX)},${fmt(wingRY)}`;
  const headPath = `M ${fmt(tipX)} ${fmt(tipY)} L ${fmt(wingLX)} ${fmt(wingLY)} L ${fmt(neckCenterX)} ${fmt(neckCenterY)} L ${fmt(wingRX)} ${fmt(wingRY)} Z`;
  // sweep-flag=0 在 SVG Y轴向下坐标系中使尾部圆弧向 -u 方向凸出
  const unifiedPath = `M ${fmt(tailLX)} ${fmt(tailLY)} L ${fmt(neckLX)} ${fmt(neckLY)} L ${fmt(wingLX)} ${fmt(wingLY)} L ${fmt(tipX)} ${fmt(tipY)} L ${fmt(wingRX)} ${fmt(wingRY)} L ${fmt(neckRX)} ${fmt(neckRY)} L ${fmt(tailRX)} ${fmt(tailRY)} A ${fmt(tailHalfW)} ${fmt(tailHalfW)} 0 0 0 ${fmt(tailLX)} ${fmt(tailLY)} Z`;

  let label: ArrowLabelPlacement | null = null;
  if (options.scoreText !== undefined && options.scoreText.length > 0) {
    if (!isShort) {
      const boxWidth = Math.max(58, options.scoreText.length * 8.6 + 16);
      const boxHeight = 24;
      const fontSize = 12.5;
      const rawX = x1 + dx * labelRatio;
      const rawY = y1 + dy * labelRatio;
      const minX = boxWidth / 2 + LABEL_VIEWBOX_MARGIN;
      const maxX = BOARD_VIEWBOX_WIDTH - boxWidth / 2 - LABEL_VIEWBOX_MARGIN;
      const minY = boxHeight / 2 + LABEL_VIEWBOX_MARGIN;
      const maxY = BOARD_VIEWBOX_HEIGHT - boxHeight / 2 - LABEL_VIEWBOX_MARGIN;
      label = {
        x: clamp(rawX, minX, maxX),
        y: clamp(rawY, minY, maxY),
        boxWidth,
        boxHeight,
        fontSize,
      };
    } else {
      const boxWidth = Math.max(48, options.scoreText.length * 7.8 + 12);
      const boxHeight = 21;
      const fontSize = 11.5;
      const midX = x1 + dx * 0.5;
      const midY = y1 + dy * 0.5;
      const offset = 28;
      const candAX = midX + nx * offset;
      const candAY = midY + ny * offset;
      const candBX = midX - nx * offset;
      const candBY = midY - ny * offset;
      const distA = Math.hypot(candAX - BOARD_CENTER_X, candAY - BOARD_CENTER_Y);
      const distB = Math.hypot(candBX - BOARD_CENTER_X, candBY - BOARD_CENTER_Y);
      const chosenX = distA <= distB ? candAX : candBX;
      const chosenY = distA <= distB ? candAY : candBY;
      const minX = boxWidth / 2 + LABEL_VIEWBOX_MARGIN;
      const maxX = BOARD_VIEWBOX_WIDTH - boxWidth / 2 - LABEL_VIEWBOX_MARGIN;
      const minY = boxHeight / 2 + LABEL_VIEWBOX_MARGIN;
      const maxY = BOARD_VIEWBOX_HEIGHT - boxHeight / 2 - LABEL_VIEWBOX_MARGIN;
      label = {
        x: clamp(chosenX, minX, maxX),
        y: clamp(chosenY, minY, maxY),
        boxWidth,
        boxHeight,
        fontSize,
      };
    }
  }

  return {
    isShort,
    shaftX1,
    shaftY1,
    shaftX2,
    shaftY2,
    tipX,
    tipY,
    headPoints,
    headPath,
    unifiedPath,
    label,
  };
}
