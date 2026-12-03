/** Convert UCI side-to-move score into 红方 advantage (cp). */
export function toRedAdvantageCp(
  scoreCp: number,
  sideToMove: "r" | "b" | "red" | "black",
): number {
  const redToMove = sideToMove === "r" || sideToMove === "red";
  return redToMove ? scoreCp : -scoreCp;
}
