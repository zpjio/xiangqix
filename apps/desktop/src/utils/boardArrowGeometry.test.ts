import { describe, expect, it } from 'vitest';
import { computeArrowGeometry } from './boardArrowGeometry';

const STEP = 95;
const OFFSET_X = 70;
const OFFSET_Y = 72;

describe('computeArrowGeometry', () => {
  it('returns null for zero-length or sub-pixel arrows', () => {
    expect(computeArrowGeometry(200, 200, 200, 200, { strokeWidth: 10.5 })).toBeNull();
    expect(computeArrowGeometry(200, 200, 200.4, 200.4, { strokeWidth: 10.5 })).toBeNull();
  });

  it('handles orthogonal adjacent moves (dist = 95) with sleek unified path, barbed head, and snug label offset', () => {
    const x1 = OFFSET_X + 4 * STEP;
    const y1 = OFFSET_Y + 5 * STEP;
    const x2 = x1;
    const y2 = y1 - STEP; // up 1 intersection, dist = 95

    const geom = computeArrowGeometry(x1, y1, x2, y2, {
      step: STEP,
      strokeWidth: 10.5,
      scoreText: '+0.45',
    });

    expect(geom).not.toBeNull();
    expect(geom!.isShort).toBe(true);
    expect(geom!.shaftY1).toBeCloseTo(y1 - 16, 4);
    expect(geom!.tipY).toBeCloseTo(y2 + 8, 4);
    expect(geom!.shaftY1).toBeGreaterThan(geom!.shaftY2);
    expect(geom!.shaftY2).toBeGreaterThan(geom!.tipY);
    expect(geom!.unifiedPath.startsWith('M ')).toBe(true);
    expect(geom!.unifiedPath.endsWith('Z')).toBe(true);
    expect(geom!.unifiedPath).toContain(' A ');
    expect(geom!.headPath.startsWith('M ')).toBe(true);
    expect(geom!.headPath.endsWith('Z')).toBe(true);
    expect(geom!.label).not.toBeNull();
    // Horizontal offset perpendicular to vertical arrow
    expect(Math.abs(geom!.label!.x - x1)).toBeCloseTo(28, 4);
    expect(geom!.label!.boxHeight).toBe(21);
    expect(geom!.label!.fontSize).toBe(11.5);
  });

  it('treats adjacent diagonal moves (dist ~ 134) as short arrows', () => {
    const x1 = OFFSET_X + 4 * STEP;
    const y1 = OFFSET_Y + 8 * STEP;
    const x2 = OFFSET_X + 5 * STEP;
    const y2 = OFFSET_Y + 9 * STEP;

    const geom = computeArrowGeometry(x1, y1, x2, y2, {
      step: STEP,
      strokeWidth: 10.5,
      scoreText: '-0.12',
    });

    expect(geom).not.toBeNull();
    expect(geom!.isShort).toBe(true);
    expect(geom!.label).not.toBeNull();
  });

  it('places labels along the shaft at labelRatio for long moves', () => {
    const x1 = OFFSET_X + 1 * STEP;
    const y1 = OFFSET_Y + 7 * STEP;
    const x2 = OFFSET_X + 5 * STEP; // dist = 380
    const y2 = y1;

    const geom = computeArrowGeometry(x1, y1, x2, y2, {
      step: STEP,
      strokeWidth: 10.5,
      labelRatio: 0.46,
      scoreText: '+1.20',
    });

    expect(geom).not.toBeNull();
    expect(geom!.isShort).toBe(false);
    expect(geom!.label).not.toBeNull();
    expect(geom!.label!.x).toBeCloseTo(x1 + (x2 - x1) * 0.46, 4);
    expect(geom!.label!.y).toBeCloseTo(y1, 4);
    expect(geom!.label!.boxHeight).toBe(24);
    expect(geom!.label!.fontSize).toBe(12.5);
  });

  it('prefers board interior and clamps labels inside viewBox on edge adjacent moves', () => {
    // Leftmost column (col = 0), moving vertically from row 1 to row 0
    const x1 = OFFSET_X; // 70
    const y1 = OFFSET_Y + 1 * STEP;
    const x2 = OFFSET_X;
    const y2 = OFFSET_Y;

    const geom = computeArrowGeometry(x1, y1, x2, y2, {
      step: STEP,
      strokeWidth: 10.5,
      scoreText: '+2.34',
    });

    expect(geom).not.toBeNull();
    expect(geom!.isShort).toBe(true);
    expect(geom!.label).not.toBeNull();
    // Should choose +x (interior, closer to 450) rather than -x (42)
    expect(geom!.label!.x).toBeGreaterThan(x1);
    const halfW = geom!.label!.boxWidth / 2;
    const halfH = geom!.label!.boxHeight / 2;
    expect(geom!.label!.x).toBeGreaterThanOrEqual(halfW + 8);
    expect(geom!.label!.x).toBeLessThanOrEqual(900 - halfW - 8);
    expect(geom!.label!.y).toBeGreaterThanOrEqual(halfH + 8);
    expect(geom!.label!.y).toBeLessThanOrEqual(1000 - halfH - 8);
  });
});
