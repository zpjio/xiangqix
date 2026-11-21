#!/usr/bin/env node
/**
 * Zero-ops Xiangqi tactical puzzle miner powered by local Pikafish UCI (MultiPV=2).
 *
 * Scans single or multi-game ICCS/UCI PGN archives, replays mainline positions,
 * asks Pikafish for MultiPV=2 analysis, and extracts unique 1-3 move winning
 * tactical puzzles (unique forced mate or huge CP gain over 2nd-best move)
 * into a JSON file directly importable by `xiangqix-server` `/admin`.
 *
 * Usage:
 *   node scripts/mine-puzzles.mjs --pgn games.pgn --engine /path/to/pikafish --out pool.json
 *   node scripts/mine-puzzles.mjs --self-test
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

const INITIAL_FEN = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';
const ICCS_RE = /^[a-i][0-9][a-i][0-9]$/;

export function normalizeIccsMove(raw) {
  if (typeof raw !== 'string') return null;
  const clean = raw
    .trim()
    .replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9-]+$/g, '')
    .replace(/-/g, '')
    .toLowerCase();
  return ICCS_RE.test(clean) ? clean : null;
}

export function parseFenBoard(fen) {
  const parts = String(fen || '').trim().split(/\s+/);
  if (parts.length < 1 || !parts[0]) {
    throw new Error(`Invalid FEN: ${fen}`);
  }
  const rows = parts[0].split('/');
  if (rows.length !== 10) {
    throw new Error(`Expected 10 ranks in FEN, got ${rows.length}: ${fen}`);
  }
  const board = Array.from({ length: 10 }, () => Array(9).fill(''));
  for (let r = 0; r < 10; r += 1) {
    let col = 0;
    for (const ch of rows[r]) {
      if (ch >= '1' && ch <= '9') {
        col += Number(ch);
      } else if (/[rnbakcpRNBAKCP]/.test(ch)) {
        if (col >= 9) throw new Error(`Rank overflow in FEN row ${r}: ${fen}`);
        board[r][col] = ch;
        col += 1;
      } else {
        throw new Error(`Invalid piece char '${ch}' in FEN: ${fen}`);
      }
    }
    if (col !== 9) {
      throw new Error(`Incomplete rank ${r} (cols=${col}) in FEN: ${fen}`);
    }
  }
  const rawSide = (parts[1] || 'w').toLowerCase();
  const sideToMove = rawSide === 'b' ? 'black' : 'red';
  const halfmove = Number.parseInt(parts[4] || '0', 10) || 0;
  const fullmove = Number.parseInt(parts[5] || '1', 10) || 1;
  return { board, sideToMove, halfmove, fullmove };
}

export function serializeFen(state) {
  const rankStrs = state.board.map((row) => {
    let out = '';
    let empty = 0;
    for (const cell of row) {
      if (!cell) {
        empty += 1;
      } else {
        if (empty > 0) {
          out += String(empty);
          empty = 0;
        }
        out += cell;
      }
    }
    if (empty > 0) out += String(empty);
    return out;
  });
  const sideChar = state.sideToMove === 'black' ? 'b' : 'w';
  return `${rankStrs.join('/')} ${sideChar} - - ${state.halfmove} ${state.fullmove}`;
}

export function applyIccsMove(state, rawMove) {
  const mv = normalizeIccsMove(rawMove);
  if (!mv) {
    throw new Error(`Invalid ICCS move token: ${rawMove}`);
  }
  const fc = mv.charCodeAt(0) - 97;
  const fr = 9 - Number(mv[1]);
  const tc = mv.charCodeAt(2) - 97;
  const tr = 9 - Number(mv[3]);

  const piece = state.board[fr]?.[fc];
  if (!piece) {
    throw new Error(`No piece on source square '${mv.slice(0, 2)}' for move ${mv}`);
  }
  const isRedPiece = piece >= 'A' && piece <= 'Z';
  const expectedRed = state.sideToMove === 'red';
  if (isRedPiece !== expectedRed) {
    throw new Error(
      `Piece '${piece}' does not belong to sideToMove=${state.sideToMove} on move ${mv}`
    );
  }

  const nextBoard = state.board.map((row) => row.slice());
  const captured = nextBoard[tr][tc];
  nextBoard[tr][tc] = piece;
  nextBoard[fr][fc] = '';

  const nextSide = expectedRed ? 'black' : 'red';
  const isPawnMove = piece.toLowerCase() === 'p';
  const nextHalf = captured || isPawnMove ? 0 : state.halfmove + 1;
  const nextFull = expectedRed ? state.fullmove : state.fullmove + 1;

  return {
    board: nextBoard,
    sideToMove: nextSide,
    halfmove: nextHalf,
    fullmove: nextFull,
  };
}

function stripPgnCommentsAndVariations(movetext) {
  let out = '';
  let braceDepth = 0;
  let parenDepth = 0;
  for (const ch of movetext) {
    if (ch === '{') {
      braceDepth += 1;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      out += ' ';
    } else if (braceDepth === 0 && ch === '(') {
      parenDepth += 1;
    } else if (braceDepth === 0 && ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      out += ' ';
    } else if (braceDepth === 0 && parenDepth === 0) {
      out += ch;
    }
  }
  return out;
}

export function parsePgnGames(rawText) {
  const chunks = [];
  let current = [];
  let sawMovetext = false;

  for (const line of String(rawText || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    const isHeader = trimmed.startsWith('[') && trimmed.endsWith(']');
    if (isHeader && sawMovetext && current.length > 0) {
      const block = current.join('\n').trim();
      if (block) chunks.push(block);
      current = [];
      sawMovetext = false;
    }
    if (trimmed && !isHeader) sawMovetext = true;
    if (trimmed || current.length > 0) current.push(line.trimEnd());
  }
  const tail = current.join('\n').trim();
  if (tail) chunks.push(tail);

  const games = [];
  for (const chunk of chunks) {
    const headers = {};
    const bodyLines = [];
    for (const line of chunk.split('\n')) {
      const trimmed = line.trim();
      const m = trimmed.match(/^\[([A-Za-z0-9_]+)\s+"(.*)"\]$/);
      if (m) {
        headers[m[1].toLowerCase()] = m[2].replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim();
      } else {
        bodyLines.push(line);
      }
    }
    const stripped = stripPgnCommentsAndVariations(bodyLines.join('\n'));
    const moves = [];
    for (const rawTok of stripped.split(/\s+/)) {
      if (!rawTok || rawTok.endsWith('.') || rawTok.startsWith('$')) continue;
      const tok = rawTok.includes('.') ? rawTok.slice(rawTok.lastIndexOf('.') + 1) : rawTok;
      if (!tok || ['1-0', '0-1', '1/2-1/2', '*'].includes(tok)) continue;
      const iccs = normalizeIccsMove(tok);
      if (iccs) moves.push(iccs);
    }
    if (moves.length > 0) {
      games.push({
        event: headers.event || headers.title || '公开赛对局',
        red: headers.red || headers.white || '红方',
        black: headers.black || '黑方',
        startFen: headers.fen || INITIAL_FEN,
        moves,
      });
    }
  }
  return games;
}

export function scoreToEquivCp(scoreType, scoreValue) {
  if (scoreType === 'mate') {
    if (scoreValue > 0) return 30000 - scoreValue * 100;
    if (scoreValue < 0) return -30000 - scoreValue * 100;
    return -30000;
  }
  return Number(scoreValue) || 0;
}

export function evaluateUniquePuzzle(pvMap, options) {
  const { minCp = 400, minGap = 200, maxPlies = 5 } = options;
  const pv1 = pvMap.get(1);
  const pv2 = pvMap.get(2);
  if (!pv1 || !pv2 || !Array.isArray(pv1.moves) || pv1.moves.length === 0) {
    return null;
  }

  let isForcedMate = false;
  let solutionLen = 1;
  if (pv1.scoreType === 'mate') {
    const mateMoves = pv1.scoreValue;
    const maxMateMoves = Math.ceil(maxPlies / 2);
    if (mateMoves < 1 || mateMoves > maxMateMoves) return null;
    isForcedMate = true;
    solutionLen = Math.min(maxPlies, Math.max(1, mateMoves * 2 - 1), pv1.moves.length);
  } else if (pv1.scoreType === 'cp') {
    if (pv1.scoreValue < minCp) return null;
    const avail = Math.min(maxPlies, pv1.moves.length);
    solutionLen = avail >= 3 ? 3 : 1;
  } else {
    return null;
  }

  // Must end on the solver's move (odd number of plies).
  if (solutionLen % 2 === 0 && solutionLen > 1) {
    solutionLen -= 1;
  }

  const pv1Equiv = scoreToEquivCp(pv1.scoreType, pv1.scoreValue);
  const pv2Equiv = scoreToEquivCp(pv2.scoreType, pv2.scoreValue);
  if (pv1Equiv - pv2Equiv < minGap) {
    return null;
  }

  const solutionIccs = [];
  for (let i = 0; i < solutionLen; i += 1) {
    const clean = normalizeIccsMove(pv1.moves[i]);
    if (!clean) return null;
    solutionIccs.push(clean);
  }

  const moveSteps = Math.ceil(solutionIccs.length / 2);
  let difficulty = '进阶';
  let stars = 2;
  if (isForcedMate && moveSteps === 1) {
    difficulty = '基础';
    stars = 1;
  } else if (moveSteps >= 3 || (!isForcedMate && pv1.scoreValue >= 700)) {
    difficulty = '高难';
    stars = 3;
  }

  return {
    isForcedMate,
    moveSteps,
    difficulty,
    stars,
    solutionIccs,
    pv1Score: `${pv1.scoreType}:${pv1.scoreValue}`,
    pv2Score: `${pv2.scoreType}:${pv2.scoreValue}`,
  };
}

export function buildPuzzleRecord({ fen, sideToMove, evalResult, sourceLabel, indexLabel }) {
  const sideZh = sideToMove === 'black' ? '黑先' : '红先';
  const kindLabel = evalResult.isForcedMate
    ? `${evalResult.moveSteps}步成杀`
    : `唯一妙手优势`;
  const title = `${sideZh}${kindLabel} · ${indexLabel}`;
  const hintIdea = evalResult.isForcedMate
    ? `${sideZh}，${evalResult.moveSteps}步内可强行绝杀，请找出唯一正着`
    : `${sideZh}，唯一致胜连续手段（次优着分差显著）`;

  return {
    title,
    category: 'tactics',
    difficulty: evalResult.difficulty,
    stars: evalResult.stars,
    fen,
    sideToMove,
    solutionIccs: evalResult.solutionIccs,
    hintIdea,
    source: sourceLabel,
  };
}

function parseInfoLine(line) {
  if (!line.startsWith('info ')) return null;
  const tokens = line.trim().split(/\s+/);
  let multipv = 1;
  let scoreType = null;
  let scoreValue = 0;
  let moves = null;

  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok === 'multipv' && i + 1 < tokens.length) {
      multipv = Number.parseInt(tokens[i + 1], 10) || 1;
      i += 1;
    } else if (tok === 'score' && i + 2 < tokens.length) {
      const kind = tokens[i + 1];
      if (kind === 'cp' || kind === 'mate') {
        scoreType = kind;
        scoreValue = Number.parseInt(tokens[i + 2], 10) || 0;
        i += 2;
      }
    } else if (tok === 'pv') {
      moves = tokens.slice(i + 1);
      break;
    }
  }
  if (!scoreType || !moves || moves.length === 0) return null;
  // Ignore lowerbound/upperbound unstable aspiration lines
  if (tokens.includes('lowerbound') || tokens.includes('upperbound')) return null;
  return { multipv, scoreType, scoreValue, moves };
}

class PikafishClient {
  constructor(enginePath) {
    this.proc = spawn(enginePath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.rl = readline.createInterface({ input: this.proc.stdout });
    this.waiter = null;
    this.pvMap = new Map();

    this.proc.on('error', (err) => {
      if (this.waiter) {
        const reject = this.waiter.reject;
        this.waiter = null;
        reject(err);
      }
    });

    this.rl.on('line', (line) => {
      const info = parseInfoLine(line);
      if (info) {
        this.pvMap.set(info.multipv, info);
      }
      if (this.waiter && line.startsWith(this.waiter.prefix)) {
        const resolve = this.waiter.resolve;
        this.waiter = null;
        resolve(line);
      }
    });
  }

  send(cmd) {
    this.proc.stdin.write(`${cmd}\n`);
  }

  waitFor(prefix, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiter) this.waiter = null;
        reject(new Error(`Timeout waiting for engine '${prefix}'`));
      }, timeoutMs);
      this.waiter = {
        prefix,
        resolve: (line) => {
          clearTimeout(timer);
          resolve(line);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
    });
  }

  async init() {
    this.send('uci');
    await this.waitFor('uciok');
    this.send('setoption name MultiPV value 2');
    this.send('setoption name Threads value 1');
    this.send('setoption name Hash value 64');
    this.send('isready');
    await this.waitFor('readyok');
  }

  async analyzeFen(fen, depth, movetimeMs) {
    this.pvMap.clear();
    this.send(`position fen ${fen}`);
    if (movetimeMs > 0) {
      this.send(`go movetime ${movetimeMs}`);
    } else {
      this.send(`go depth ${depth}`);
    }
    await this.waitFor('bestmove', 30000);
    return new Map(this.pvMap);
  }

  close() {
    try {
      this.send('quit');
    } catch {
      // Ignore closed pipe
    }
    this.rl.close();
    this.proc.kill();
  }
}

function parseCliArgs(argv) {
  const args = {
    pgnPaths: [],
    engine: process.env.PIKAFISH_PATH || '',
    out: './mined-puzzles.json',
    maxPuzzles: 200,
    depth: 12,
    movetime: 0,
    minCp: 400,
    minGap: 200,
    maxPlies: 5,
    minStartPly: 14,
    source: '机算战术精选',
    selfTest: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
      i += 1;
      return argv[i];
    };
    if (a === '--pgn') args.pgnPaths.push(next());
    else if (a === '--engine') args.engine = next();
    else if (a === '--out') args.out = next();
    else if (a === '--max-puzzles') args.maxPuzzles = Math.max(1, Number.parseInt(next(), 10));
    else if (a === '--depth') args.depth = Math.max(4, Number.parseInt(next(), 10));
    else if (a === '--movetime') args.movetime = Math.max(50, Number.parseInt(next(), 10));
    else if (a === '--min-cp') args.minCp = Math.max(100, Number.parseInt(next(), 10));
    else if (a === '--min-gap') args.minGap = Math.max(50, Number.parseInt(next(), 10));
    else if (a === '--max-plies') args.maxPlies = Math.min(7, Math.max(1, Number.parseInt(next(), 10)));
    else if (a === '--min-start-ply') args.minStartPly = Math.max(0, Number.parseInt(next(), 10));
    else if (a === '--source') args.source = next();
    else if (a === '--self-test') args.selfTest = true;
    else if (a === '-h' || a === '--help') {
      console.log(
        [
          'Usage:',
          '  node scripts/mine-puzzles.mjs --pgn <file-or-dir> --engine <pikafish> [options]',
          '  node scripts/mine-puzzles.mjs --self-test',
          '',
          'Options:',
          '  --out <path>         Output JSON path (default: ./mined-puzzles.json)',
          '  --max-puzzles <n>    Max puzzles to mine (default: 200)',
          '  --depth <n>          Pikafish search depth (default: 12)',
          '  --movetime <ms>      Search time in ms instead of fixed depth',
          '  --min-cp <cp>        Min PV1 centipawn score when non-mate (default: 400)',
          '  --min-gap <cp>       Min gap between PV1 & PV2 for uniqueness (default: 200)',
          '  --max-plies <n>      Max solution plies (default: 5 = 3 moves)',
          '  --min-start-ply <n>  Skip early opening plies (default: 14)',
          '  --source <label>     Source label stored in puzzle metadata',
        ].join('\n')
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown flag: ${a}`);
    }
  }
  return args;
}

function collectPgnFiles(inputs) {
  const files = [];
  for (const p of inputs) {
    const abs = path.resolve(p);
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(abs)) {
        if (entry.toLowerCase().endsWith('.pgn')) {
          files.push(path.join(abs, entry));
        }
      }
    } else {
      files.push(abs);
    }
  }
  return files;
}

export function runSelfTest() {
  const samplePgn = [
    '[Event "测试杀局"]',
    '[Red "甲"]',
    '[Black "乙"]',
    '[FEN "4k4/3ap4/4a4/9/9/9/2R6/4C4/9/4K4 w - - 0 1"]',
    '',
    '1. c3c9 e9d9 1-0',
    '',
    '[Event "标准开局示例"]',
    '1. h2-e2 h9-g7 2. h0g2 i9h9 *',
  ].join('\n');

  const games = parsePgnGames(samplePgn);
  if (games.length !== 2) {
    throw new Error(`Expected 2 parsed games, got ${games.length}`);
  }

  let st = parseFenBoard(games[0].startFen);
  const startFen = serializeFen(st);
  if (startFen !== '4k4/3ap4/4a4/9/9/9/2R6/4C4/9/4K4 w - - 0 1') {
    throw new Error(`Roundtrip FEN mismatch: ${startFen}`);
  }
  st = applyIccsMove(st, games[0].moves[0]);
  const afterMoveFen = serializeFen(st);
  if (afterMoveFen !== '2R1k4/3ap4/4a4/9/9/9/9/4C4/9/4K4 b - - 1 1') {
    throw new Error(`Unexpected FEN after c3c9: ${afterMoveFen}`);
  }

  const uniquePv = new Map([
    [1, parseInfoLine('info depth 12 multipv 1 score mate 1 nodes 100 pv c3c9')],
    [2, parseInfoLine('info depth 12 multipv 2 score cp 45 nodes 100 pv e2e5')],
  ]);
  const uniqueRes = evaluateUniquePuzzle(uniquePv, { minCp: 400, minGap: 200, maxPlies: 5 });
  if (!uniqueRes || !uniqueRes.isForcedMate || uniqueRes.solutionIccs[0] !== 'c3c9') {
    throw new Error(`Expected unique mate puzzle result, got ${JSON.stringify(uniqueRes)}`);
  }

  const ambiguousPv = new Map([
    [1, parseInfoLine('info depth 12 multipv 1 score cp 520 nodes 100 pv c3c9 e9d9 c9d9')],
    [2, parseInfoLine('info depth 12 multipv 2 score cp 480 nodes 100 pv e2e5')],
  ]);
  const ambiguousRes = evaluateUniquePuzzle(ambiguousPv, { minCp: 400, minGap: 200, maxPlies: 5 });
  if (ambiguousRes !== null) {
    throw new Error('Expected ambiguous multi-solution position to be rejected');
  }

  const built = buildPuzzleRecord({
    fen: startFen,
    sideToMove: 'red',
    evalResult: uniqueRes,
    sourceLabel: '自测题库',
    indexLabel: '#1',
  });
  if (
    built.title !== '红先1步成杀 · #1' ||
    built.stars !== 1 ||
    built.difficulty !== '基础' ||
    built.solutionIccs.length !== 1
  ) {
    throw new Error(`Unexpected puzzle record: ${JSON.stringify(built)}`);
  }

  console.log('mine-puzzles self-test passed (PGN parser, ICCS replay, FEN, MultiPV uniqueness filter).');
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.selfTest) {
    runSelfTest();
    return;
  }

  if (args.pgnPaths.length === 0) {
    throw new Error('请通过 --pgn <文件或目录> 指定包含 ICCS/UCI 着法的 PGN 棋谱');
  }
  if (!args.engine) {
    throw new Error('请通过 --engine <pikafish路径> 或环境变量 PIKAFISH_PATH 指定本地皮卡鱼引擎');
  }
  if (!fs.existsSync(args.engine)) {
    throw new Error(`找不到引擎可执行文件：${args.engine}`);
  }

  const pgnFiles = collectPgnFiles(args.pgnPaths);
  if (pgnFiles.length === 0) {
    throw new Error('未在指定路径找到 .pgn 文件');
  }

  const client = new PikafishClient(args.engine);
  await client.init();

  const seenBoards = new Set();
  const puzzles = [];

  try {
    for (const file of pgnFiles) {
      if (puzzles.length >= args.maxPuzzles) break;
      const content = fs.readFileSync(file, 'utf8');
      const games = parsePgnGames(content);

      for (const game of games) {
        if (puzzles.length >= args.maxPuzzles) break;
        let state;
        try {
          state = parseFenBoard(game.startFen);
        } catch {
          continue;
        }

        let cooldown = 0;
        for (let ply = 0; ply < game.moves.length; ply += 1) {
          if (puzzles.length >= args.maxPuzzles) break;
          const currentFen = serializeFen(state);
          const boardKey = `${currentFen.split(' ').slice(0, 2).join(' ')}`;

          if (ply >= args.minStartPly && cooldown === 0 && !seenBoards.has(boardKey)) {
            seenBoards.add(boardKey);
            const pvMap = await client.analyzeFen(currentFen, args.depth, args.movetime);
            const evalRes = evaluateUniquePuzzle(pvMap, args);
            if (evalRes) {
              puzzles.push(
                buildPuzzleRecord({
                  fen: currentFen,
                  sideToMove: state.sideToMove,
                  evalResult: evalRes,
                  sourceLabel: args.source,
                  indexLabel: `#${puzzles.length + 1}`,
                })
              );
              cooldown = 4;
              console.log(
                `[${puzzles.length}/${args.maxPuzzles}] mined ${evalRes.solutionIccs.join(' ')} (${evalRes.pv1Score} vs ${evalRes.pv2Score})`
              );
            }
          } else if (cooldown > 0) {
            cooldown -= 1;
          }

          try {
            state = applyIccsMove(state, game.moves[ply]);
          } catch {
            break;
          }
        }
      }
    }
  } finally {
    client.close();
  }

  const outPath = path.resolve(args.out);
  fs.writeFileSync(outPath, `${JSON.stringify({ puzzles }, null, 2)}\n`, 'utf8');
  console.log(`Done: mined ${puzzles.length} unique tactical puzzles -> ${outPath}`);
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname;

if (isEntrypoint) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
