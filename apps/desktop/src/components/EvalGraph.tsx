import { useCallback, useMemo, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { matePlyFromCp, redFillFraction } from "../formatEval";
import type { PlyEval } from "../gameReview";

type EvalGraphProps = {
  evals: (PlyEval | null)[];
  currentPly: number;
  onSelectPly: (ply: number) => void;
  /** When running, show how far scoring has gone. */
  progressLabel?: string | null;
};

/**
 * Compact eval graph under BoardNav — red advantage above midline.
 * Click / drag near a ply to navigate (docs/game-review.md).
 */
export function EvalGraph({
  evals,
  currentPly,
  onSelectPly,
  progressLabel,
}: EvalGraphProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const n = Math.max(1, evals.length - 1);

  const points = useMemo(() => {
    const pts: { ply: number; y: number; known: boolean }[] = [];
    for (let i = 0; i < evals.length; i++) {
      const ev = evals[i];
      if (!ev) {
        pts.push({ ply: i, y: 0.5, known: false });
        continue;
      }
      const mate = matePlyFromCp(ev.redCp);
      const y =
        mate != null
          ? mate > 0
            ? 0.02
            : 0.98
          : 1 - redFillFraction(ev.redCp);
      pts.push({ ply: i, y, known: true });
    }
    return pts;
  }, [evals]);

  const pathD = useMemo(() => {
    const known = points.filter((p) => p.known);
    if (known.length === 0) return "";
    return known
      .map((p, i) => {
        const x = n === 0 ? 0 : (p.ply / n) * 100;
        const y = p.y * 100;
        return `${i === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`;
      })
      .join(" ");
  }, [points, n]);

  const plyFromClientX = useCallback(
    (clientX: number) => {
      const el = svgRef.current;
      if (!el || evals.length === 0) return 0;
      const rect = el.getBoundingClientRect();
      const t = rect.width <= 0 ? 0 : (clientX - rect.left) / rect.width;
      const ply = Math.round(Math.min(1, Math.max(0, t)) * n);
      return Math.min(evals.length - 1, Math.max(0, ply));
    },
    [evals.length, n],
  );

  const onPointer = useCallback(
    (e: ReactPointerEvent<SVGSVGElement>) => {
      if (evals.length === 0) return;
      onSelectPly(plyFromClientX(e.clientX));
    },
    [evals.length, onSelectPly, plyFromClientX],
  );

  if (evals.length === 0) return null;

  const cursorX = n === 0 ? 0 : (currentPly / n) * 100;

  return (
    <section className="xq-eval-graph" aria-label="局势图">
      <header className="xq-eval-graph__head">
        <h3 className="xq-eval-graph__title">局势图</h3>
        {progressLabel ? (
          <span className="xq-eval-graph__meta">{progressLabel}</span>
        ) : (
          <span className="xq-eval-graph__meta">红上 · 黑下</span>
        )}
      </header>
      <svg
        ref={svgRef}
        className="xq-eval-graph__svg"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        role="img"
        aria-label="红方优势曲线"
        onPointerDown={onPointer}
        onPointerMove={(e) => {
          if (e.buttons === 1) onPointer(e);
        }}
      >
        <line
          className="xq-eval-graph__mid"
          x1="0"
          y1="50"
          x2="100"
          y2="50"
        />
        {pathD ? (
          <path className="xq-eval-graph__path" d={pathD} fill="none" />
        ) : null}
        <line
          className="xq-eval-graph__cursor"
          x1={cursorX}
          y1="0"
          x2={cursorX}
          y2="100"
        />
      </svg>
    </section>
  );
}
