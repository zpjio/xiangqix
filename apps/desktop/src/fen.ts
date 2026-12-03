/** Minimal Xiangqi FEN side-to-move helper used by gameReview / playVsEngine. */

export type Side = "red" | "black";

/** Extract side-to-move from a FEN string (defaults to red). */
export function parseFen(fen: string): { side: Side } {
  const parts = fen.trim().split(/\s+/);
  const stm = (parts[1] ?? "w").toLowerCase();
  return { side: stm === "b" ? "black" : "red" };
}
