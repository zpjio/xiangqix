import {
  OpeningBookCategory,
  OpeningBookNode,
  OpeningMoveStat,
  OpeningPresetLine,
  Piece,
  Position,
} from '../types/xiangqi';
import {
  createInitialPieces,
  formatChineseMoveNotation,
  getPieceAt,
  getPositionKeyFromPieces,
} from '../utils/xiangqiRules';

type Coord = [number, number, number, number];
type Badge = NonNullable<OpeningMoveStat['badge']>;

interface StepMeta {
  mv: Coord;
  name?: string;
  comment?: string;
  badge?: Badge;
  category?: OpeningBookCategory;
  keyword?: string;
}

interface LineSpec {
  category: OpeningBookCategory;
  keyword: string;
  name: string;
  comment: string;
  badge?: Badge;
  steps: StepMeta[];
}

const ZERO = {
  totalGames: 0,
  frequencyPct: 0,
  redWinPct: 0,
  drawPct: 0,
  blackWinPct: 0,
} as const;

function clonePieces(pieces: Piece[]): Piece[] {
  return pieces.map((p) => ({ ...p }));
}

function applyCoord(pieces: Piece[], mv: Coord): Piece[] {
  const moving = getPieceAt(pieces, mv[0], mv[1]);
  if (!moving) {
    throw new Error(`opening book: no piece at ${mv[0]},${mv[1]}`);
  }
  return pieces
    .filter((p) => !(p.row === mv[2] && p.col === mv[3]))
    .map((p) => (p.id === moving.id ? { ...p, row: mv[2], col: mv[3] } : p));
}

function emptyNode(
  key: string,
  name: string,
  category: OpeningBookCategory,
  keyword: string,
  depth: number,
  comment: string,
): OpeningBookNode {
  return {
    positionKey: key,
    openingName: name,
    category,
    matchKeyword: keyword,
    plyDepth: depth,
    totalGames: ZERO.totalGames,
    comment,
    nextMoves: [],
  };
}

function buildMap(lines: LineSpec[]): Map<string, OpeningBookNode> {
  const map = new Map<string, OpeningBookNode>();
  const rootPieces = createInitialPieces();
  const rootKey = getPositionKeyFromPieces(rootPieces, 'red');
  map.set(
    rootKey,
    emptyNode(
      rootKey,
      '标准开局',
      '初始布局',
      '标准开局',
      0,
      '红方先行。可走中炮、左中炮、仙人指路、飞相或起马。胜率需云库原始字段，此处不编造。',
    ),
  );

  for (const line of lines) {
    let pieces = clonePieces(rootPieces);
    let turn: 'red' | 'black' = 'red';
    let depth = 0;
    for (const step of line.steps) {
      const parentKey = getPositionKeyFromPieces(pieces, turn);
      const parent = map.get(parentKey);
      if (!parent) {
        throw new Error(`opening book: missing parent ${parentKey}`);
      }
      const moving = getPieceAt(pieces, step.mv[0], step.mv[1]);
      if (!moving) {
        throw new Error(
          `opening book: ${line.name} missing piece ${step.mv.join(',')} at ply ${depth}`,
        );
      }
      const from: Position = { row: step.mv[0], col: step.mv[1] };
      const to: Position = { row: step.mv[2], col: step.mv[3] };
      const notation = formatChineseMoveNotation(moving, from, to);
      const nextPieces = applyCoord(pieces, step.mv);
      const nextTurn: 'red' | 'black' = turn === 'red' ? 'black' : 'red';
      depth += 1;
      const nextKey = getPositionKeyFromPieces(nextPieces, nextTurn);
      const name = step.name || line.name;
      const comment = step.comment || line.comment;
      const category = step.category || line.category;
      const keyword = step.keyword || line.keyword;
      if (!map.has(nextKey)) {
        map.set(
          nextKey,
          emptyNode(nextKey, name, category, keyword, depth, comment),
        );
      }
      const stat: OpeningMoveStat = {
        from,
        to,
        notation,
        frequencyPct: ZERO.frequencyPct,
        redWinPct: ZERO.redWinPct,
        drawPct: ZERO.drawPct,
        blackWinPct: ZERO.blackWinPct,
        targetOpeningName: name,
        badge: step.badge || line.badge,
      };
      const dup = parent.nextMoves.some(
        (m) => m.from.row === from.row && m.from.col === from.col && m.to.row === to.row && m.to.col === to.col,
      );
      if (!dup) parent.nextMoves.push(stat);
      pieces = nextPieces;
      turn = nextTurn;
    }
  }
  return map;
}

const SCREEN_PREFIX: StepMeta[] = [
  { mv: [7, 7, 7, 4], name: '中炮局', comment: '炮二平五，直取中路。', badge: '主流', keyword: '中炮' },
  { mv: [0, 7, 2, 6], name: '中炮对屏风马', comment: '黑马8进7，准备屏风。', badge: '主流' },
  { mv: [9, 7, 7, 6], name: '中炮对屏风马', comment: '红马二进三，活通右翼。', badge: '主流' },
  { mv: [0, 8, 0, 7], name: '中炮对屏风马', comment: '黑车9平8，亮出右车。', badge: '主流' },
  { mv: [9, 8, 9, 7], name: '中炮对屏风马', comment: '红车一平二，直车对屏风。', badge: '主流' },
];

const LINES: LineSpec[] = [
  {
    category: '中炮体系',
    keyword: '中炮',
    name: '中炮局',
    comment: '炮二平五。',
    badge: '主流',
    steps: [{ mv: [7, 7, 7, 4], name: '中炮局', comment: '当头炮，中路施压。', badge: '主流', keyword: '中炮' }],
  },
  {
    category: '中炮体系',
    keyword: '屏风马',
    name: '中炮过河车对屏风马',
    comment: '过河车对屏风马，黑方平炮兑车。',
    badge: '主流',
    steps: [
      ...SCREEN_PREFIX,
      { mv: [0, 1, 2, 2], name: '中炮对屏风马', comment: '黑马2进3，屏风马成形。', badge: '主流' },
      { mv: [9, 7, 3, 7], name: '中炮过河车对屏风马', comment: '车二进六，骑河捉炮。', badge: '激烈' },
      { mv: [2, 7, 2, 8], name: '中炮过河车平炮兑车', comment: '炮8平9，平炮兑车，避开骑河车锋芒。', badge: '主流', keyword: '平炮兑车' },
    ],
  },
  {
    category: '中炮体系',
    keyword: '进七兵',
    name: '中炮进七兵对屏风马',
    comment: '红不急过河，先挺七兵。',
    badge: '稳健',
    steps: [
      ...SCREEN_PREFIX,
      { mv: [0, 1, 2, 2], name: '中炮对屏风马', comment: '屏风马成形。', badge: '主流' },
      { mv: [6, 2, 5, 2], name: '中炮进七兵对屏风马', comment: '兵七进一，制马并缓开车。', badge: '稳健', keyword: '进七兵' },
      { mv: [3, 6, 4, 6], name: '中炮进七兵对屏风马挺7卒', comment: '卒7进1，对挺活马。', badge: '稳健', keyword: '挺7卒' },
    ],
  },
  {
    category: '中炮体系',
    keyword: '急进中兵',
    name: '急进中兵',
    comment: '屏风马成形后红挺中兵，争取中路空间。',
    badge: '激烈',
    steps: [
      ...SCREEN_PREFIX,
      { mv: [0, 1, 2, 2], name: '中炮对屏风马', comment: '屏风马成形。', badge: '主流' },
      { mv: [6, 4, 5, 4], name: '急进中兵', comment: '兵五进一，急进中兵。', badge: '激烈', keyword: '急进中兵' },
    ],
  },
  {
    category: '中炮体系',
    keyword: '进三兵',
    name: '中炮对屏风马进三兵',
    comment: '红兵三进一，先手活通三路线。',
    badge: '稳健',
    steps: [
      ...SCREEN_PREFIX,
      { mv: [0, 1, 2, 2], name: '中炮对屏风马', comment: '屏风马成形。', badge: '主流' },
      { mv: [6, 6, 5, 6], name: '中炮对屏风马进三兵', comment: '兵三进一。', badge: '稳健' },
    ],
  },
  {
    category: '中炮体系',
    keyword: '飞象固中',
    name: '飞象固中',
    comment: '黑不急进左马，先飞象巩固中路。',
    badge: '稳健',
    steps: [
      ...SCREEN_PREFIX,
      { mv: [0, 2, 2, 4], name: '飞象固中', comment: '象7进5，飞象固中。', badge: '稳健', keyword: '飞象固中' },
    ],
  },
  {
    category: '中炮体系',
    keyword: '巡河炮',
    name: '巡河炮',
    comment: '屏风马成形后红炮八进二，巡河待命。',
    badge: '稳健',
    steps: [
      ...SCREEN_PREFIX,
      { mv: [0, 1, 2, 2], name: '中炮对屏风马', comment: '屏风马成形。', badge: '主流' },
      { mv: [7, 1, 5, 1], name: '巡河炮', comment: '炮八进二，巡河炮。', badge: '稳健', keyword: '巡河炮' },
    ],
  },
  {
    category: '中炮体系',
    keyword: '顺手炮',
    name: '顺炮直车对横车',
    comment: '黑炮8平5还中炮，右车横出占肋。',
    badge: '激烈',
    steps: [
      { mv: [7, 7, 7, 4], name: '中炮局', comment: '炮二平五。', badge: '主流' },
      { mv: [2, 7, 2, 4], name: '顺手炮', comment: '炮8平5，顺手炮对攻。', badge: '激烈', keyword: '顺手炮' },
      { mv: [9, 7, 7, 6], name: '顺手炮', comment: '马二进三。', badge: '激烈' },
      { mv: [0, 7, 2, 6], name: '顺手炮', comment: '马8进7。', badge: '激烈' },
      { mv: [9, 8, 9, 7], name: '顺炮直车对横车', comment: '车一平二，直车。', badge: '激烈' },
      { mv: [0, 8, 1, 8], name: '顺炮直车对横车', comment: '车9进1，横车。', badge: '激烈', keyword: '横车' },
      { mv: [9, 7, 3, 7], name: '顺炮直车对横车', comment: '车二进六过河。', badge: '激烈' },
      { mv: [1, 8, 1, 3], name: '顺炮直车对横车占肋', comment: '车9平4，横车占肋。', badge: '激烈', keyword: '占肋' },
    ],
  },
  {
    category: '中炮体系',
    keyword: '顺炮直车',
    name: '顺炮双直车',
    comment: '双方都出直车，对攻更明快。',
    badge: '激烈',
    steps: [
      { mv: [7, 7, 7, 4], name: '中炮局', comment: '炮二平五。', badge: '主流' },
      { mv: [2, 7, 2, 4], name: '顺手炮', comment: '炮8平5。', badge: '激烈' },
      { mv: [9, 7, 7, 6], name: '顺手炮', comment: '马二进三。', badge: '激烈' },
      { mv: [0, 7, 2, 6], name: '顺手炮', comment: '马8进7。', badge: '激烈' },
      { mv: [9, 8, 9, 7], name: '顺炮双直车', comment: '车一平二。', badge: '激烈' },
      { mv: [0, 8, 0, 7], name: '顺炮双直车', comment: '车9平8，双直车对峙。', badge: '激烈', keyword: '双直车' },
    ],
  },
  {
    category: '中炮体系',
    keyword: '反宫马',
    name: '中炮对反宫马',
    comment: '黑先跳右马，再炮8平6，士角炮反宫。',
    badge: '稳健',
    steps: [
      { mv: [7, 7, 7, 4], name: '中炮局', comment: '炮二平五。', badge: '主流' },
      { mv: [0, 1, 2, 2], name: '中炮对反宫马', comment: '马2进3。', badge: '稳健' },
      { mv: [9, 7, 7, 6], name: '中炮对反宫马', comment: '马二进三。', badge: '稳健' },
      { mv: [2, 7, 2, 5], name: '中炮对反宫马', comment: '炮8平6，反宫马成形。', badge: '稳健', keyword: '反宫马' },
    ],
  },
  {
    category: '中炮体系',
    keyword: '列手炮',
    name: '列手炮',
    comment: '黑炮2平5，与红中炮异侧对打。',
    badge: '激烈',
    steps: [
      { mv: [7, 7, 7, 4], name: '中炮局', comment: '炮二平五。', badge: '主流' },
      { mv: [2, 1, 2, 4], name: '列手炮', comment: '炮2平5，列手炮。', badge: '激烈', keyword: '列手炮' },
    ],
  },
  {
    category: '中炮体系',
    keyword: '挺中卒',
    name: '挺中卒',
    comment: '中炮之后黑卒5进1，中卒轻进，易被借势。',
    badge: '陷阱',
    steps: [
      { mv: [7, 7, 7, 4], name: '中炮局', comment: '炮二平五。', badge: '主流' },
      { mv: [3, 4, 4, 4], name: '挺中卒', comment: '卒5进1。中卒早进，中路空隙留给对方借用。', badge: '陷阱', keyword: '挺中卒' },
    ],
  },
  {
    category: '仙人指路',
    keyword: '仙人指路',
    name: '仙人指路',
    comment: '兵七进一，试探而非立即当头炮。',
    badge: '稳健',
    steps: [
      { mv: [6, 2, 5, 2], name: '仙人指路', comment: '兵七进一，仙人指路。', badge: '稳健', keyword: '仙人指路' },
    ],
  },
  {
    category: '仙人指路',
    keyword: '卒底炮',
    name: '仙人指路对卒底炮',
    comment: '黑炮2进1，卒底炮应仙人指路。',
    badge: '古谱',
    steps: [
      { mv: [6, 2, 5, 2], name: '仙人指路', comment: '兵七进一。', badge: '稳健' },
      { mv: [2, 1, 2, 2], name: '卒底炮', comment: '炮2进1，卒底炮。', badge: '古谱', keyword: '卒底炮' },
      { mv: [7, 7, 7, 4], name: '仙人指路转中炮对卒底炮', comment: '炮二平五，转为中炮。', badge: '主流', keyword: '转中炮' },
    ],
  },
  {
    category: '仙人指路',
    keyword: '飞相',
    name: '仙人指路对卒底炮飞相',
    comment: '卒底炮之后红改飞相，不立即架中炮。',
    badge: '稳健',
    steps: [
      { mv: [6, 2, 5, 2], name: '仙人指路', comment: '兵七进一。', badge: '稳健' },
      { mv: [2, 1, 2, 2], name: '卒底炮', comment: '炮2进1。', badge: '古谱' },
      { mv: [9, 6, 7, 4], name: '仙人指路对卒底炮飞相', comment: '相三进五。', badge: '稳健' },
    ],
  },
  {
    category: '仙人指路',
    keyword: '对兵',
    name: '仙人指路对兵',
    comment: '黑卒7进1，对兵。',
    badge: '稳健',
    steps: [
      { mv: [6, 2, 5, 2], name: '仙人指路', comment: '兵七进一。', badge: '稳健' },
      { mv: [3, 6, 4, 6], name: '对兵', comment: '卒7进1，对兵。', badge: '稳健', keyword: '对兵' },
    ],
  },
  {
    category: '仙人指路',
    keyword: '起马',
    name: '仙人指路黑起马',
    comment: '黑马8进7，起马应仙人指路。',
    badge: '稳健',
    steps: [
      { mv: [6, 2, 5, 2], name: '仙人指路', comment: '兵七进一。', badge: '稳健' },
      { mv: [0, 7, 2, 6], name: '仙人指路黑起马', comment: '马8进7。', badge: '稳健', keyword: '起马' },
    ],
  },
  {
    category: '飞相局',
    keyword: '飞相局',
    name: '飞相局',
    comment: '相三进五，先固中路。',
    badge: '稳健',
    steps: [
      { mv: [9, 6, 7, 4], name: '飞相局', comment: '相三进五，飞相局。', badge: '稳健', keyword: '飞相局' },
    ],
  },
  {
    category: '飞相局',
    keyword: '左中炮',
    name: '飞相局对左中炮',
    comment: '黑炮2平5还击，红出直车。',
    badge: '主流',
    steps: [
      { mv: [9, 6, 7, 4], name: '飞相局', comment: '相三进五。', badge: '稳健' },
      { mv: [2, 1, 2, 4], name: '飞相局对左中炮', comment: '炮2平5，左中炮。', badge: '主流', keyword: '左中炮' },
      { mv: [9, 7, 7, 6], name: '飞相局对左中炮', comment: '马二进三。', badge: '主流' },
      { mv: [0, 7, 2, 6], name: '飞相局对左中炮', comment: '马8进7。', badge: '主流' },
      { mv: [9, 8, 9, 7], name: '飞相局对左中炮', comment: '车一平二。', badge: '主流' },
      { mv: [0, 8, 0, 7], name: '飞相局对左中炮', comment: '车9平8。', badge: '主流', keyword: '飞相局对左中炮' },
    ],
  },
  {
    category: '飞相局',
    keyword: '过宫炮',
    name: '飞相局对过宫炮',
    comment: '黑炮8平3，过宫炮侧击。',
    badge: '古谱',
    steps: [
      { mv: [9, 6, 7, 4], name: '飞相局', comment: '相三进五。', badge: '稳健' },
      { mv: [2, 7, 2, 3], name: '过宫炮', comment: '炮8平3，过宫炮。', badge: '古谱', keyword: '过宫炮' },
    ],
  },
  {
    category: '飞相局',
    keyword: '挺卒',
    name: '飞相局对挺卒',
    comment: '黑卒7进1，先活马路。',
    badge: '稳健',
    steps: [
      { mv: [9, 6, 7, 4], name: '飞相局', comment: '相三进五。', badge: '稳健' },
      { mv: [3, 6, 4, 6], name: '挺卒', comment: '卒7进1。', badge: '稳健', keyword: '挺卒' },
    ],
  },
  {
    category: '起马局',
    keyword: '起马局',
    name: '起马局',
    comment: '马二进三，起马局。',
    badge: '稳健',
    steps: [
      { mv: [9, 7, 7, 6], name: '起马局', comment: '马二进三，起马局。', badge: '稳健', keyword: '起马局' },
    ],
  },
  {
    category: '起马局',
    keyword: '起马转中炮',
    name: '起马转中炮',
    comment: '起马后黑挺7卒，红炮八平五转入中炮。',
    badge: '主流',
    steps: [
      { mv: [9, 7, 7, 6], name: '起马局', comment: '马二进三。', badge: '稳健' },
      { mv: [3, 6, 4, 6], name: '起马局', comment: '卒7进1。', badge: '稳健' },
      { mv: [7, 1, 7, 4], name: '起马转中炮', comment: '炮八平五，起马转中炮。', badge: '主流', keyword: '起马转中炮' },
    ],
  },
  {
    category: '中炮体系',
    keyword: '左中炮',
    name: '左中炮',
    comment: '炮八平五，从左侧架中炮。',
    badge: '主流',
    steps: [
      { mv: [7, 1, 7, 4], name: '左中炮', comment: '炮八平五，左中炮。', badge: '主流', keyword: '左中炮' },
    ],
  },
];

const BOOK_MAP: Map<string, OpeningBookNode> = buildMap(LINES);

export function getOpeningBookMap(): Map<string, OpeningBookNode> {
  return BOOK_MAP;
}

export function lookupOpeningBookNode(
  positionKey: string,
): OpeningBookNode | null {
  return BOOK_MAP.get(positionKey) ?? null;
}

export function countMatchingLibraryGames(
  games: { opening?: string; event?: string }[],
  keyword: string,
): number {
  const needle = keyword.trim();
  if (!needle) return 0;
  return games.filter((game) => {
    const hay = `${game.opening || ''} ${game.event || ''}`;
    return hay.includes(needle);
  }).length;
}

function coords(list: Coord[]): { from: Position; to: Position }[] {
  return list.map(([fr, fc, tr, tc]) => ({
    from: { row: fr, col: fc },
    to: { row: tr, col: tc },
  }));
}

export const OPENING_PRESETS: OpeningPresetLine[] = [
  {
    id: 'zhongpao-guoheche-pingpao',
    title: '中炮过河车对屏风马',
    category: '中炮体系',
    matchKeyword: '平炮兑车',
    difficulty: '经典',
    summary: '八手至平炮兑车',
    moves: coords([
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [9, 7, 3, 7],
      [2, 7, 2, 8],
    ]),
  },
  {
    id: 'zhongpao-jinqibing',
    title: '中炮进七兵对屏风马挺7卒',
    category: '中炮体系',
    matchKeyword: '挺7卒',
    difficulty: '进阶',
    summary: '进七兵对挺7卒',
    moves: coords([
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [6, 2, 5, 2],
      [3, 6, 4, 6],
    ]),
  },
  {
    id: 'shunpao-hengche-zhanlei',
    title: '顺炮直车对横车占肋',
    category: '中炮体系',
    matchKeyword: '占肋',
    difficulty: '经典',
    summary: '直车过河，横车占肋',
    moves: coords([
      [7, 7, 7, 4],
      [2, 7, 2, 4],
      [9, 7, 7, 6],
      [0, 7, 2, 6],
      [9, 8, 9, 7],
      [0, 8, 1, 8],
      [9, 7, 3, 7],
      [1, 8, 1, 3],
    ]),
  },
  {
    id: 'xianren-zhuan-zhongpao',
    title: '仙人指路转中炮对卒底炮',
    category: '仙人指路',
    matchKeyword: '转中炮',
    difficulty: '基础',
    summary: '三手转入中炮',
    moves: coords([
      [6, 2, 5, 2],
      [2, 1, 2, 2],
      [7, 7, 7, 4],
    ]),
  },
  {
    id: 'feixiang-zuozhongpao',
    title: '飞相局对左中炮',
    category: '飞相局',
    matchKeyword: '飞相局对左中炮',
    difficulty: '进阶',
    summary: '六手直车对左中炮',
    moves: coords([
      [9, 6, 7, 4],
      [2, 1, 2, 4],
      [9, 7, 7, 6],
      [0, 7, 2, 6],
      [9, 8, 9, 7],
      [0, 8, 0, 7],
    ]),
  },
  {
    id: 'zhongpao-fangongma',
    title: '中炮对反宫马',
    category: '中炮体系',
    matchKeyword: '反宫马',
    difficulty: '基础',
    summary: '四手形成反宫马',
    moves: coords([
      [7, 7, 7, 4],
      [0, 1, 2, 2],
      [9, 7, 7, 6],
      [2, 7, 2, 5],
    ]),
  },
  {
    id: 'qima-zhuan-zhongpao',
    title: '起马转中炮',
    category: '起马局',
    matchKeyword: '起马转中炮',
    difficulty: '基础',
    summary: '三手由起马转入中炮',
    moves: coords([
      [9, 7, 7, 6],
      [3, 6, 4, 6],
      [7, 1, 7, 4],
    ]),
  },
];
