/**
 * Cross-runtime parity & WASM ABI gate for XiangqiX canonical Rust core (`xq_wasm.wasm`).
 * Run: node apps/desktop/scripts/check-rules-parity.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmPath = path.resolve(__dirname, "../public/xq_wasm.wasm");

if (!fs.existsSync(wasmPath)) {
  console.error(`Missing ${wasmPath}. Run ./scripts/build-wasm.sh first.`);
  process.exit(1);
}

const bytes = fs.readFileSync(wasmPath);

// ABI 4 embeds xiangqix-engine wasm ABI 4, which polls a host clock inside its search
// loop. The import is mandatory: without it instantiation fails before any op runs.
const EXPECTED_ABI = 4;
const { instance } = await WebAssembly.instantiate(bytes, {
  env: { xiangqix_now_ms: () => performance.now() },
});
const exp = instance.exports;

// Fail the gate on a stale artifact instead of silently exercising the wrong surface.
const abi = exp.xq_wasm_abi_version();
if (abi !== EXPECTED_ABI) {
  console.error(
    `xq_wasm ABI ${abi} != expected ${EXPECTED_ABI}. Rebuild with ./scripts/build-wasm.sh.`,
  );
  process.exit(1);
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function callWasm(op, payload) {
  const opBytes = encoder.encode(op);
  const reqBytes = encoder.encode(JSON.stringify(payload));
  const opPtr = exp.xq_wasm_alloc(opBytes.length);
  const reqPtr = exp.xq_wasm_alloc(reqBytes.length);

  try {
    new Uint8Array(exp.memory.buffer, opPtr, opBytes.length).set(opBytes);
    new Uint8Array(exp.memory.buffer, reqPtr, reqBytes.length).set(reqBytes);

    const packed = exp.xq_wasm_call(
      opPtr,
      opBytes.length,
      reqPtr,
      reqBytes.length,
    );
    const outPtr = Number((packed >> 32n) & 0xffffffffn);
    const outLen = Number(packed & 0xffffffffn);
    try {
      const jsonStr = decoder.decode(
        new Uint8Array(exp.memory.buffer, outPtr, outLen),
      );
      return JSON.parse(jsonStr);
    } finally {
      exp.xq_wasm_dealloc(outPtr, outLen);
    }
  } finally {
    exp.xq_wasm_dealloc(opPtr, opBytes.length);
    exp.xq_wasm_dealloc(reqPtr, reqBytes.length);
  }
}

const START_FEN =
  "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";

// 1. Setup validation cases
{
  const okStart = callWasm("validate_setup", { fen: START_FEN });
  assert.equal(okStart.ok, true);
  assert.equal(okStart.valid, true);
  assert.equal(okStart.hasBothGenerals, true);
  assert.equal(okStart.generalsFacing, false);

  const facing = callWasm("validate_setup", {
    fen: "4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1",
  });
  assert.equal(facing.valid, false);
  assert.equal(facing.generalsFacing, true);

  const badElephant = callWasm("validate_setup", {
    fen: "4k4/9/9/9/2B6/9/9/9/9/3K5 w - - 0 1",
  });
  assert.equal(badElephant.valid, false);

  const badAdvisor = callWasm("validate_setup", {
    fen: "4k4/9/9/9/9/9/9/9/3A5/3K5 w - - 0 1",
  });
  assert.equal(badAdvisor.valid, false);

  const inactiveCheck = callWasm("validate_setup", {
    fen: "4k4/4R4/9/9/9/9/9/9/9/3K5 w - - 0 1",
  });
  assert.equal(inactiveCheck.valid, false);
  assert.equal(inactiveCheck.inactiveCampInCheck, "black");

  const quotaOverflow = callWasm("validate_setup", {
    fen: "4k4/9/9/9/9/9/R8/R8/R8/4K4 w - - 0 1",
  });
  assert.equal(quotaOverflow.valid, false);
}

// 2. WXF notation roundtrips (standard + tandem + multi-column tandem pawns)
{
  const f1 = callWasm("format_wxf", { fen: START_FEN, uci: "h2e2" });
  assert.equal(f1.wxf, "炮二平五");
  const p1 = callWasm("parse_wxf", { fen: START_FEN, token: "炮二平五" });
  assert.equal(p1.uci, "h2e2");

  const fen3 = "3k5/9/4P4/4P4/4P4/9/9/9/9/4K4 w - - 0 1";
  for (const [uci, wxf] of [
    ["e7e8", "前兵进一"],
    ["e6d6", "中兵平六"],
    ["e5d5", "后兵平六"],
  ]) {
    const f = callWasm("format_wxf", { fen: fen3, uci });
    assert.equal(f.wxf, wxf);
    const p = callWasm("parse_wxf", { fen: fen3, token: wxf });
    assert.equal(p.uci, uci);
  }

  const fenMulti = "3k5/9/5P1P1/5P1P1/9/9/9/9/9/4K4 w - - 0 1";
  for (const uci of ["h7h8", "h6i6", "f7f8", "f6e6"]) {
    const f = callWasm("format_wxf", { fen: fenMulti, uci });
    assert.equal(f.ok, true);
    const p = callWasm("parse_wxf", { fen: fenMulti, token: f.wxf });
    assert.equal(p.uci, uci);
  }
}

// 3. Draw adjudication: perpetual check vs threefold draw vs 60-move draw vs insufficient material
{
  const perp = callWasm("adjudicate_history", {
    startFen: "4ka3/R8/9/3R5/9/9/9/9/9/5K3 w - - 0 1",
    movesUci: ["d6e6", "e9d9", "e6d6", "d9e9", "d6e6", "e9d9", "e6d6", "d9e9"],
  });
  assert.equal(perp.repetitionCount, 3);
  assert.equal(perp.perpetualCheckViolator, "red");
  assert.equal(perp.isThreefoldRepetition, false);
  assert.equal(perp.naturalHalfmoves, 4);

  const quietFen = "4k4/9/9/9/9/9/9/9/9/3K5 w - - 0 1";
  const draw3 = callWasm("adjudicate_history", {
    startFen: quietFen,
    movesUci: ["d0d1", "e9e8", "d1d0", "e8e9", "d0d1", "e9e8", "d1d0", "e8e9"],
  });
  assert.equal(draw3.repetitionCount, 3);
  assert.equal(draw3.perpetualCheckViolator ?? null, null);
  assert.equal(draw3.isThreefoldRepetition, true);
  assert.equal(draw3.insufficientMaterial, true);

  const seq120 = [];
  for (let i = 0; i < 30; i++) {
    seq120.push("d0d1", "e9e8", "d1d0", "e8e9");
  }
  const draw60 = callWasm("adjudicate_history", {
    startFen: quietFen,
    movesUci: seq120,
  });
  assert.equal(draw60.naturalHalfmoves, 120);
  assert.equal(draw60.isDrawBy60Moves, true);
}

// 4. Zobrist horizontal symmetry
{
  const kStart = callWasm("position_keys", { fen: START_FEN });
  assert.equal(kStart.isSymmetric, true);
  assert.equal(kStart.exactHex, kStart.mirrorHex);

  const kRight = callWasm("position_keys", {
    fen: "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR b - - 0 1",
  });
  const kLeft = callWasm("position_keys", {
    fen: "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/4C2C1/9/RNBAKABNR b - - 0 1",
  });
  assert.equal(kRight.isSymmetric, false);
  assert.equal(kRight.mirrorHex, kLeft.exactHex);
}

// 5. PGN parse / export round-trip (minimal)
{
  const parsed = callWasm("pgn_parse", {
    text: '[Event "XiangqiX test"]\n\n1. h2e2 h7e7 *\n',
  });
  assert.equal(parsed.ok, true);
  assert.ok(Array.isArray(parsed.moves));
  assert.ok(parsed.moves.length >= 1);
  const exported = callWasm("pgn_export", {
    moves: parsed.moves,
    result: parsed.result ?? "*",
    headers: parsed.headers ?? { Event: "XiangqiX test" },
  });
  assert.equal(exported.ok, true);
  assert.ok(typeof exported.pgn === "string" && exported.pgn.length > 10);
}

console.log("rules-parity WASM check OK");
