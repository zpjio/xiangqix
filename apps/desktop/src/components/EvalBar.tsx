import type { Side } from "../fen";
import {
  describeEval,
  formatEval,
  redFillFraction,
  toRedAdvantageCp,
} from "../formatEval";

type EvalBarProps = {
  /** UCI score from MultiPV 1 (side-to-move relative). Null = hide. */
  scoreCp: number | null;
  sideToMove: Side;
  /** When true, black is at the bottom — red fill grows from the top. */
  flipped?: boolean;
};

export function EvalBar({
  scoreCp,
  sideToMove,
  flipped = false,
}: EvalBarProps) {
  if (scoreCp == null) return null;

  const redAdv = toRedAdvantageCp(scoreCp, sideToMove);
  const redFrac = redFillFraction(redAdv);
  const plain = describeEval(redAdv);
  const plainShort = describeEval(redAdv, { compact: true });
  const numeric = formatEval(redAdv, true);
  const aria = `${plain}（${formatEval(redAdv)}）`;

  // Visual: black occupies the "top" end of the flex column when red is at bottom.
  // When flipped, red is at top — put red segment first in the column.
  const redHeight = `${(redFrac * 100).toFixed(2)}%`;
  const blackHeight = `${((1 - redFrac) * 100).toFixed(2)}%`;

  return (
    <div
      className={`xq-eval-bar${flipped ? " xq-eval-bar--flipped" : ""}`}
      role="meter"
      aria-label={aria}
      aria-valuetext={aria}
      title={`${plain} · ${numeric}`}
    >
      <div className="xq-eval-bar__track" aria-hidden>
        {flipped ? (
          <>
            <div className="xq-eval-bar__red" style={{ height: redHeight }} />
            <div className="xq-eval-bar__black" style={{ height: blackHeight }} />
          </>
        ) : (
          <>
            <div className="xq-eval-bar__black" style={{ height: blackHeight }} />
            <div className="xq-eval-bar__red" style={{ height: redHeight }} />
          </>
        )}
      </div>
      <span className="xq-eval-bar__label" aria-hidden>
        {[...plainShort].map((ch, i) => (
          <span key={`${ch}-${i}`} className="xq-eval-bar__label-ch">
            {ch}
          </span>
        ))}
      </span>
    </div>
  );
}
