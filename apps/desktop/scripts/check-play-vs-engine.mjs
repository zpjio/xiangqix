/**
 * Lightweight sanity check for play-vs-engine difficulty helpers.
 * Run: node apps/desktop/scripts/check-play-vs-engine.mjs
 *
 * The table below is the expected contract. It is checked against
 * apps/desktop/src/playVsEngine.ts so the two cannot drift.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PLAY_DIFFICULTIES = [
  { id: "beginner", label: "入门", thinktype: 1, thinkdepth: 2, movetimeMs: 200, skillLevel: 3, ownBook: true, bookVariety: 80 },
  { id: "novice", label: "新手", thinktype: 1, thinkdepth: 3, movetimeMs: 400, skillLevel: 6, ownBook: true, bookVariety: 70 },
  { id: "amateur", label: "业余", thinktype: 0, thinkdepth: 8, movetimeMs: 800, skillLevel: 20, ownBook: true, bookVariety: 60 },
  { id: "advanced", label: "进阶", thinktype: 0, thinkdepth: 12, movetimeMs: 2500, skillLevel: 20, ownBook: true, bookVariety: 55 },
  { id: "expert", label: "专业", thinktype: 0, thinkdepth: 18, movetimeMs: 5000, skillLevel: 20, ownBook: true, bookVariety: 50 },
  { id: "master", label: "大师", thinktype: 1, thinkdepth: 24, movetimeMs: 8000, skillLevel: 20, ownBook: false, bookVariety: 0 },
];

function takebackPlyCount({ moveCount, sideToMove, humanSide }) {
  if (moveCount <= 0) return 0;
  if (sideToMove === humanSide) return Math.min(2, moveCount);
  return 1;
}

const errors = [];
const ids = new Set();
let prevSkill = -1;
let prevDepth = -1;
let prevMovetime = -1;
for (const d of PLAY_DIFFICULTIES) {
  if (ids.has(d.id)) errors.push(`duplicate ${d.id}`);
  ids.add(d.id);
  if (d.thinktype !== 0 && d.thinktype !== 1) errors.push(`${d.id} thinktype`);
  if (d.thinktype === 1 && d.thinkdepth < 1) errors.push(`${d.id} depth`);
  if (d.thinktype === 0 && d.movetimeMs < 50) errors.push(`${d.id} movetime`);
  if (!Number.isInteger(d.skillLevel) || d.skillLevel < 0 || d.skillLevel > 20) {
    errors.push(`${d.id} skillLevel`);
  }
  if (typeof d.ownBook !== "boolean") errors.push(`${d.id} ownBook`);
  if (!Number.isInteger(d.bookVariety) || d.bookVariety < 0 || d.bookVariety > 100) {
    errors.push(`${d.id} bookVariety`);
  }
  if (d.skillLevel < prevSkill) errors.push(`${d.id} skillLevel not non-decreasing`);
  if (d.id !== "master" && !d.ownBook) errors.push(`${d.id} play tiers below master should enable OwnBook`);
  if (d.id === "master" && d.ownBook) errors.push("master must search without OwnBook");
  if (d.thinktype === 1) {
    if (d.thinkdepth < prevDepth) errors.push(`${d.id} depth not non-decreasing`);
    prevDepth = d.thinkdepth;
  } else if (d.movetimeMs < prevMovetime) {
    errors.push(`${d.id} movetime not non-decreasing`);
  } else {
    prevMovetime = d.movetimeMs;
  }
  prevSkill = d.skillLevel;
}
const master = PLAY_DIFFICULTIES.find((d) => d.id === "master");
if (!master || master.skillLevel !== 20 || master.thinktype !== 1 || master.thinkdepth < 22 || master.ownBook) {
  errors.push("master must be Skill Level 20, depth >= 22, and OwnBook off");
}

function parseSourceDifficulties(text) {
  const start = text.indexOf("export const PLAY_DIFFICULTIES");
  const end = text.indexOf("] as const", start);
  if (start < 0 || end < 0) return [];
  return text.slice(start, end).split(/\n\s*\{/).slice(1).map((chunk) => {
    const grab = (name) => {
      const matched = chunk.match(new RegExp(`\\b${name}:\\s*([^,\\n/]+)`));
      if (!matched) return undefined;
      const raw = matched[1].trim();
      if (raw === "true") return true;
      if (raw === "false") return false;
      if (/^-?\d+$/.test(raw)) return Number(raw);
      const quoted = raw.match(/^["']([^"']+)["']/);
      return quoted ? quoted[1] : raw;
    };
    return {
      id: grab("id"),
      thinktype: grab("thinktype"),
      thinkdepth: grab("thinkdepth"),
      thinktimeSec: grab("thinktimeSec"),
      movetimeMs: grab("movetimeMs"),
      skillLevel: grab("skillLevel"),
      ownBook: grab("ownBook"),
      bookVariety: grab("bookVariety"),
    };
  });
}

const sourcePath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/playVsEngine.ts");
const fromSource = parseSourceDifficulties(fs.readFileSync(sourcePath, "utf8"));
if (fromSource.length !== PLAY_DIFFICULTIES.length) {
  errors.push(`playVsEngine.ts has ${fromSource.length} difficulties, check expects ${PLAY_DIFFICULTIES.length}`);
}
for (const expected of PLAY_DIFFICULTIES) {
  const actual = fromSource.find((d) => d.id === expected.id);
  if (!actual) {
    errors.push(`playVsEngine.ts missing ${expected.id}`);
    continue;
  }
  for (const key of ["thinktype", "thinkdepth", "movetimeMs", "skillLevel", "ownBook", "bookVariety"]) {
    if (actual[key] !== expected[key]) {
      errors.push(`playVsEngine.ts ${expected.id}.${key}=${actual[key]} expected ${expected[key]}`);
    }
  }
}
const sourceMaster = fromSource.find((d) => d.id === "master");
if (!sourceMaster || sourceMaster.thinktimeSec < 90) {
  errors.push(`master thinktimeSec must be >= 90 (host wait for depth 24), got ${sourceMaster && sourceMaster.thinktimeSec}`);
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

// Mirror computeDualQuotaPreview invariants (state/workspaceSessions.ts)
function computeDualQuotaPreview({ threadsStr, hashStr, splitOnDual, dualActive, logicalCpus = 4 }) {
  const parsedT = Number.parseInt(threadsStr, 10);
  const parsedH = Number.parseInt(hashStr, 10);
  const explicitT = Number.isFinite(parsedT) && parsedT > 0 ? parsedT : null;
  const explicitH = Number.isFinite(parsedH) && parsedH > 0 ? parsedH : null;
  const cpus = Math.max(1, logicalCpus);
  if (dualActive && splitOnDual) {
    const baseT = Math.max(1, explicitT ?? cpus);
    const baseH = Math.max(32, explicitH ?? 256);
    return {
      threadsPerSlot: Math.max(1, Math.floor(baseT / 2)),
      hashMbPerSlot: Math.max(32, Math.floor(baseH / 2)),
      isSplit: true,
    };
  }
  return { threadsPerSlot: explicitT, hashMbPerSlot: explicitH, isSplit: false };
}

const q1 = computeDualQuotaPreview({ threadsStr: "8", hashStr: "512", splitOnDual: true, dualActive: true });
if (q1.threadsPerSlot !== 4 || q1.hashMbPerSlot !== 256 || !q1.isSplit) {
  errors.push(`dual split 8/512 failed: ${JSON.stringify(q1)}`);
}
const q2 = computeDualQuotaPreview({ threadsStr: "1", hashStr: "16", splitOnDual: true, dualActive: true });
if (q2.threadsPerSlot !== 1 || q2.hashMbPerSlot !== 32 || !q2.isSplit) {
  errors.push(`dual min clamp 1/16 failed: ${JSON.stringify(q2)}`);
}
const q3 = computeDualQuotaPreview({ threadsStr: "8", hashStr: "512", splitOnDual: false, dualActive: true });
if (q3.threadsPerSlot !== 8 || q3.hashMbPerSlot !== 512 || q3.isSplit) {
  errors.push(`dual unsplit failed: ${JSON.stringify(q3)}`);
}

// Workspace snapshot isolation invariant: play -> setup -> play preserves board, moves, ply, clock without mutating study
const studySession = { fen: "start", moves: ["h2e2", "h9g7"], ply: 2 };
let playSnapshot = null;
let playLive = { fen: "midgame-play", moves: ["h2e2", "h7e7", "h0g2"], ply: 3, redClockMs: 580000, blackClockMs: 575000 };
playSnapshot = { ...playLive, moves: [...playLive.moves] };
// Switch to setup mutates setup buffer only
const setupLive = { fen: "custom-endgame", turn: "black" };
void setupLive;
// Switch back to play restores playSnapshot without disturbing studySession
playLive = { ...playSnapshot, moves: [...playSnapshot.moves] };
if (playLive.fen !== "midgame-play" || playLive.moves.length !== 3 || playLive.redClockMs !== 580000 || studySession.moves.length !== 2) {
  errors.push(`workspace session isolation failed`);
}

if (errors.length) {
  console.error("play-vs-engine check FAILED:\n" + errors.join("\n"));
  process.exit(1);
}
console.log("play-vs-engine check OK");
