/**
 * Lightweight sanity check for play-vs-engine difficulty helpers.
 * Run: node apps/desktop/scripts/check-play-vs-engine.mjs
 *
 * Mirrors invariants in playVsEngine.ts (no TS loader required).
 */

const PLAY_DIFFICULTIES = [
  { id: "beginner", label: "入门", thinktype: 1, thinkdepth: 2, movetimeMs: 200 },
  { id: "novice", label: "新手", thinktype: 1, thinkdepth: 4, movetimeMs: 400 },
  { id: "amateur", label: "业余", thinktype: 0, thinkdepth: 8, movetimeMs: 1000 },
  { id: "advanced", label: "进阶", thinktype: 0, thinkdepth: 12, movetimeMs: 2000 },
  { id: "expert", label: "专业", thinktype: 0, thinkdepth: 16, movetimeMs: 4000 },
  { id: "master", label: "大师", thinktype: 0, thinkdepth: 20, movetimeMs: 8000 },
];

function takebackPlyCount({ moveCount, sideToMove, humanSide }) {
  if (moveCount <= 0) return 0;
  if (sideToMove === humanSide) return Math.min(2, moveCount);
  return 1;
}

const errors = [];
const ids = new Set();
for (const d of PLAY_DIFFICULTIES) {
  if (ids.has(d.id)) errors.push(`duplicate ${d.id}`);
  ids.add(d.id);
  if (d.thinktype !== 0 && d.thinktype !== 1) errors.push(`${d.id} thinktype`);
  if (d.thinktype === 1 && d.thinkdepth < 1) errors.push(`${d.id} depth`);
  if (d.thinktype === 0 && d.movetimeMs < 50) errors.push(`${d.id} movetime`);
}

const tb = [
  takebackPlyCount({ moveCount: 0, sideToMove: "red", humanSide: "red" }),
  takebackPlyCount({ moveCount: 1, sideToMove: "black", humanSide: "red" }),
  takebackPlyCount({ moveCount: 2, sideToMove: "red", humanSide: "red" }),
  takebackPlyCount({ moveCount: 3, sideToMove: "black", humanSide: "red" }),
];
if (JSON.stringify(tb) !== JSON.stringify([0, 1, 2, 1])) {
  errors.push(`takebackPlyCount got ${JSON.stringify(tb)}`);
}

if (errors.length) {
  console.error("play-vs-engine check FAILED:\n" + errors.join("\n"));
  process.exit(1);
}
console.log("play-vs-engine check OK");
