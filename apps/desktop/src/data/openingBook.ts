import {
  Camp,
  LibraryGameItem,
  OpeningBookCategory,
  OpeningBookLookupResult,
  OpeningBookNode,
  OpeningMoveStat,
  OpeningPresetLine,
  Piece,
  Position,
} from '../types/xiangqi';
import { mirrorPiecesHorizontally } from '../utils/moveTree';
import {
  createInitialPieces,
  formatChineseMoveNotation,
  getPieceAt,
  getPositionKeyFromPieces,
} from '../utils/xiangqiRules';

interface OpeningLineDefinition {
  openingName: string;
  category: OpeningBookCategory;
  matchKeyword: string;
  totalGames: number;
  comment: string;
  path: [number, number, number, number][]; // [fromRow, fromCol, toRow, toCol]
  edgeStats: {
    frequencyPct: number;
    redWinPct: number;
    drawPct: number;
    blackWinPct: number;
    badge?: '主流' | '稳健' | '激烈' | '陷阱' | '古谱';
  };
}

function applyStep(pieces: Piece[], from: Position, to: Position): Piece[] {
  const moving = getPieceAt(pieces, from.row, from.col);
  if (!moving) return pieces;
  return pieces
    .filter((p) => !(p.row === to.row && p.col === to.col))
    .map((p) => (p.id === moving.id ? { ...p, row: to.row, col: to.col } : p));
}

const OPENING_LINE_DEFINITIONS: OpeningLineDefinition[] = [
  // ==================== 1. 炮二平五（中炮体系） ====================
  {
    openingName: '中炮局（当头炮）',
    category: '中炮体系',
    matchKeyword: '中炮',
    totalGames: 48620,
    comment: '象棋第一主流先手开局，直指黑方中路弱点，气势宏大、攻守变化极多。',
    path: [[7, 7, 7, 4]],
    edgeStats: { frequencyPct: 42, redWinPct: 39, drawPct: 37, blackWinPct: 24, badge: '主流' },
  },

  // 1a. 中炮对屏风马
  {
    openingName: '中炮对屏风马',
    category: '中炮体系',
    matchKeyword: '屏风马',
    totalGames: 24180,
    comment: '黑方跳八路马固守中卒，双马相互照应如屏风，为对抗中炮最稳固的正着体系。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
    ],
    edgeStats: { frequencyPct: 46, redWinPct: 36, drawPct: 41, blackWinPct: 23, badge: '主流' },
  },
  {
    openingName: '中炮对屏风马（红正马）',
    category: '中炮体系',
    matchKeyword: '屏风马',
    totalGames: 21400,
    comment: '红方紧随跳起正马护中兵、亮出直车要道，双方步入现代布局经典通道。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
    ],
    edgeStats: { frequencyPct: 84, redWinPct: 37, drawPct: 40, blackWinPct: 23, badge: '主流' },
  },
  {
    openingName: '中炮对屏风马（黑双马出车）',
    category: '中炮体系',
    matchKeyword: '屏风马',
    totalGames: 16890,
    comment: '黑方先亮右直车抢占胁道，兼顾进卒与平炮兑车两种主流防线。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
    ],
    edgeStats: { frequencyPct: 68, redWinPct: 35, drawPct: 42, blackWinPct: 23, badge: '主流' },
  },
  {
    openingName: '中炮直车对屏风马',
    category: '中炮体系',
    matchKeyword: '屏风马',
    totalGames: 15240,
    comment: '红方出直车准备随时过河或抢先占位，中局争夺主要围绕七路兵卒展开。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
    ],
    edgeStats: { frequencyPct: 76, redWinPct: 36, drawPct: 41, blackWinPct: 23, badge: '主流' },
  },
  {
    openingName: '中炮横车对屏风马',
    category: '中炮体系',
    matchKeyword: '屏风马',
    totalGames: 3420,
    comment: '红方起右横车灵活调往肋道或左翼，讲究子力快速穿插与阵型转换。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 8, 8],
    ],
    edgeStats: { frequencyPct: 16, redWinPct: 37, drawPct: 40, blackWinPct: 23, badge: '稳健' },
  },
  {
    openingName: '中炮直车对屏风马 · 黑跳双正马',
    category: '中炮体系',
    matchKeyword: '屏风马',
    totalGames: 13900,
    comment: '黑方完成双马守中阵型，后续红方可在「过河车」与「七路兵」间抉择进攻节奏。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
    ],
    edgeStats: { frequencyPct: 82, redWinPct: 35, drawPct: 42, blackWinPct: 23, badge: '主流' },
  },
  {
    openingName: '中炮过河车对屏风马',
    category: '中炮体系',
    matchKeyword: '屏风马',
    totalGames: 8420,
    comment: '红车直插黑方卒林线，既可平车压马又可护兵强攻，历代全国冠军赛最激烈变例之一。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [9, 7, 3, 7],
    ],
    edgeStats: { frequencyPct: 45, redWinPct: 38, drawPct: 39, blackWinPct: 23, badge: '激烈' },
  },
  {
    openingName: '中炮过河车对屏风马平炮兑车',
    category: '中炮体系',
    matchKeyword: '平炮兑车',
    totalGames: 5310,
    comment: '黑方平炮兑车借势反击红方过河强车，衍生出「左马盘河」「急进中兵」两大经典名谱体系。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [9, 7, 3, 7],
      [2, 7, 2, 8],
    ],
    edgeStats: { frequencyPct: 62, redWinPct: 36, drawPct: 41, blackWinPct: 23, badge: '主流' },
  },
  {
    openingName: '中炮过河车平炮兑车 · 进七兵',
    category: '中炮体系',
    matchKeyword: '平炮兑车',
    totalGames: 3120,
    comment: '红方不急于平车压马，先挺七兵活通七路马并邀兑7卒，走法稳健而富有张力。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [9, 7, 3, 7],
      [2, 7, 2, 8],
      [6, 2, 5, 2],
    ],
    edgeStats: { frequencyPct: 58, redWinPct: 36, drawPct: 42, blackWinPct: 22, badge: '主流' },
  },
  {
    openingName: '中炮过河车平炮兑车进七兵 · 黑退马',
    category: '中炮体系',
    matchKeyword: '平炮兑车',
    totalGames: 1480,
    comment: '黑方跳起或回马避兑保边线，待机反捉红方过河车，进入细腻的中局互缠。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [9, 7, 3, 7],
      [2, 7, 2, 8],
      [6, 2, 5, 2],
      [2, 6, 4, 5],
    ],
    edgeStats: { frequencyPct: 38, redWinPct: 35, drawPct: 43, blackWinPct: 22, badge: '激烈' },
  },
  {
    openingName: '中炮过河车平炮兑车进七兵 · 黑飞象',
    category: '中炮体系',
    matchKeyword: '平炮兑车',
    totalGames: 1240,
    comment: '黑方先行补起高象稳固中防，防止红车压马后直接突破中路。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [9, 7, 3, 7],
      [2, 7, 2, 8],
      [6, 2, 5, 2],
      [0, 2, 2, 4],
    ],
    edgeStats: { frequencyPct: 34, redWinPct: 36, drawPct: 42, blackWinPct: 22, badge: '稳健' },
  },
  {
    openingName: '中炮过河车急进中兵',
    category: '中炮体系',
    matchKeyword: '急进中兵',
    totalGames: 1940,
    comment: '红方强行冲起中兵发起中路闪击，搏杀极为激烈，要求计算精准不留破绽。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [9, 7, 3, 7],
      [2, 7, 2, 8],
      [6, 4, 5, 4],
    ],
    edgeStats: { frequencyPct: 34, redWinPct: 41, drawPct: 31, blackWinPct: 28, badge: '激烈' },
  },
  {
    openingName: '中炮过河车急进中兵 · 黑马7进6盘河',
    category: '中炮体系',
    matchKeyword: '急进中兵',
    totalGames: 1120,
    comment: '黑方跃马盘河迎击中兵冲锋，宁弃中卒也要抢出子力反攻红方薄弱翼侧。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [9, 7, 3, 7],
      [2, 7, 2, 8],
      [6, 4, 5, 4],
      [2, 6, 4, 5],
    ],
    edgeStats: { frequencyPct: 48, redWinPct: 40, drawPct: 32, blackWinPct: 28, badge: '激烈' },
  },
  {
    openingName: '中炮过河车急进中兵 · 黑补象固中',
    category: '中炮体系',
    matchKeyword: '急进中兵',
    totalGames: 680,
    comment: '黑方先飞象夯实中路防线，与红中兵对峙，准备退炮打车解围。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [9, 7, 3, 7],
      [2, 7, 2, 8],
      [6, 4, 5, 4],
      [0, 2, 2, 4],
    ],
    edgeStats: { frequencyPct: 31, redWinPct: 39, drawPct: 34, blackWinPct: 27, badge: '稳健' },
  },
  {
    openingName: '中炮过河车对屏风马飞象固中',
    category: '中炮体系',
    matchKeyword: '屏风马',
    totalGames: 2150,
    comment: '黑方先行飞象巩固中路，避开平炮兑车的尖锐变化，局势趋向沉稳互纠。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [9, 7, 3, 7],
      [0, 2, 2, 4],
    ],
    edgeStats: { frequencyPct: 24, redWinPct: 37, drawPct: 41, blackWinPct: 22, badge: '稳健' },
  },
  {
    openingName: '中炮过河车对屏风马 · 挺7卒',
    category: '中炮体系',
    matchKeyword: '屏风马',
    totalGames: 1350,
    comment: '黑方直接挺起7卒制马，意在迅速兑子简化并展开左翼反击。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [9, 7, 3, 7],
      [3, 6, 4, 6],
    ],
    edgeStats: { frequencyPct: 14, redWinPct: 37, drawPct: 40, blackWinPct: 23 },
  },
  {
    openingName: '中炮进七兵对屏风马',
    category: '中炮体系',
    matchKeyword: '屏风马',
    totalGames: 7180,
    comment: '红方先挺七兵疏通马路，缓步试探黑方两翼进卒选择，稳健而富于弹性。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [6, 2, 5, 2],
    ],
    edgeStats: { frequencyPct: 38, redWinPct: 35, drawPct: 44, blackWinPct: 21, badge: '稳健' },
  },
  {
    openingName: '中炮进七兵对屏风马挺7卒',
    category: '中炮体系',
    matchKeyword: '屏风马',
    totalGames: 4860,
    comment: '黑方对挺7卒活通左翼象眼与马路，演变为经典的「双头蛇」对「中炮七兵」阵地战。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [6, 2, 5, 2],
      [3, 6, 4, 6],
    ],
    edgeStats: { frequencyPct: 67, redWinPct: 35, drawPct: 43, blackWinPct: 22, badge: '主流' },
  },
  {
    openingName: '五九炮对屏风马',
    category: '中炮体系',
    matchKeyword: '屏风马',
    totalGames: 2680,
    comment: '红方跳起七路正马准备甩炮平九路（五九炮），配合亮左直车施压黑右翼。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [6, 2, 5, 2],
      [3, 6, 4, 6],
      [9, 1, 7, 2],
    ],
    edgeStats: { frequencyPct: 54, redWinPct: 36, drawPct: 42, blackWinPct: 22, badge: '主流' },
  },
  {
    openingName: '五九炮对屏风马高左炮（双炮封锁）',
    category: '中炮体系',
    matchKeyword: '屏风马',
    totalGames: 1590,
    comment: '黑方升炮巡河或补士稳住阵脚，红方平八路炮到边线九路，借左直车形成五九炮典范阵型。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [6, 2, 5, 2],
      [3, 6, 4, 6],
      [9, 1, 7, 2],
      [0, 5, 1, 4],
      [7, 1, 7, 0],
    ],
    edgeStats: { frequencyPct: 44, redWinPct: 37, drawPct: 42, blackWinPct: 21, badge: '主流' },
  },
  {
    openingName: '五七炮进三兵对屏风马',
    category: '中炮体系',
    matchKeyword: '屏风马',
    totalGames: 3250,
    comment: '活通右翼三路马路，常转化为「五七炮进三兵」稳步压迫阵型。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [6, 6, 5, 6],
    ],
    edgeStats: { frequencyPct: 17, redWinPct: 34, drawPct: 45, blackWinPct: 21, badge: '稳健' },
  },
  {
    openingName: '五七炮进三兵对屏风马 · 挺7卒',
    category: '中炮体系',
    matchKeyword: '屏风马',
    totalGames: 2040,
    comment: '黑方抢挺7卒阻止红三兵与七路马连携，红方平八路炮至七路构成五七炮。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [0, 1, 2, 2],
      [6, 6, 5, 6],
      [3, 6, 4, 6],
      [7, 1, 7, 2],
    ],
    edgeStats: { frequencyPct: 51, redWinPct: 35, drawPct: 44, blackWinPct: 21, badge: '主流' },
  },
  {
    openingName: '中炮巡河炮对屏风马',
    category: '中炮体系',
    matchKeyword: '巡河炮',
    totalGames: 2940,
    comment: '红方平边兵之前先架巡河炮或左炮过宫，注重双翼子力联防。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [3, 6, 4, 6],
    ],
    edgeStats: { frequencyPct: 18, redWinPct: 34, drawPct: 43, blackWinPct: 23, badge: '稳健' },
  },
  {
    openingName: '中炮巡河炮对屏风马（炮八进二）',
    category: '中炮体系',
    matchKeyword: '巡河炮',
    totalGames: 1890,
    comment: '红方扬起左炮巡河，既可平炮打车打马，又能保兵防黑卒渡河，杨官璘等大师名局常用。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [9, 8, 9, 7],
      [3, 6, 4, 6],
      [7, 1, 5, 1],
    ],
    edgeStats: { frequencyPct: 49, redWinPct: 36, drawPct: 43, blackWinPct: 21, badge: '古谱' },
  },
  {
    openingName: '中炮对屏风马 · 缓出直车（进七兵）',
    category: '中炮体系',
    matchKeyword: '屏风马',
    totalGames: 2430,
    comment: '红方先挺七兵再决定出车时机，避免黑方过早平炮兑车套路。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [6, 2, 5, 2],
    ],
    edgeStats: { frequencyPct: 8, redWinPct: 35, drawPct: 43, blackWinPct: 22 },
  },

  // 1b. 顺手炮
  {
    openingName: '顺手炮',
    category: '中炮体系',
    matchKeyword: '顺',
    totalGames: 11840,
    comment: '《橘中秘》推崇的刚猛对攻布局：黑方同方向架中炮，双方对攻节奏极快。',
    path: [
      [7, 7, 7, 4],
      [2, 7, 2, 4],
    ],
    edgeStats: { frequencyPct: 24, redWinPct: 44, drawPct: 30, blackWinPct: 26, badge: '古谱' },
  },
  {
    openingName: '顺炮正马对正马',
    category: '中炮体系',
    matchKeyword: '顺',
    totalGames: 9320,
    comment: '双方互跳正马亮出大车，即将围绕「直车」与「横车」展开激烈对杀。',
    path: [
      [7, 7, 7, 4],
      [2, 7, 2, 4],
      [9, 7, 7, 6],
      [0, 7, 2, 6],
    ],
    edgeStats: { frequencyPct: 79, redWinPct: 43, drawPct: 31, blackWinPct: 26, badge: '主流' },
  },
  {
    openingName: '顺炮直车对横车',
    category: '中炮体系',
    matchKeyword: '顺',
    totalGames: 5640,
    comment: '红直车封锁肋道，黑方起横车占肋反击，《橘中秘》与现代特大对局常青树。',
    path: [
      [7, 7, 7, 4],
      [2, 7, 2, 4],
      [9, 7, 7, 6],
      [0, 7, 2, 6],
      [9, 8, 9, 7],
      [0, 8, 1, 8],
    ],
    edgeStats: { frequencyPct: 58, redWinPct: 45, drawPct: 29, blackWinPct: 26, badge: '激烈' },
  },
  {
    openingName: '顺炮直车过河压马',
    category: '中炮体系',
    matchKeyword: '顺',
    totalGames: 3810,
    comment: '红方直车抢先过河压制黑方7路马，黑方需以横车占肋迅速展开对攻。',
    path: [
      [7, 7, 7, 4],
      [2, 7, 2, 4],
      [9, 7, 7, 6],
      [0, 7, 2, 6],
      [9, 8, 9, 7],
      [0, 8, 1, 8],
      [9, 7, 3, 7],
    ],
    edgeStats: { frequencyPct: 72, redWinPct: 46, drawPct: 28, blackWinPct: 26, badge: '激烈' },
  },
  {
    openingName: '顺炮横车占肋反击',
    category: '中炮体系',
    matchKeyword: '顺',
    totalGames: 2920,
    comment: '黑横车直插四路肋道要津，形成典型的双翼互攻激战局面。',
    path: [
      [7, 7, 7, 4],
      [2, 7, 2, 4],
      [9, 7, 7, 6],
      [0, 7, 2, 6],
      [9, 8, 9, 7],
      [0, 8, 1, 8],
      [9, 7, 3, 7],
      [1, 8, 1, 3],
    ],
    edgeStats: { frequencyPct: 64, redWinPct: 43, drawPct: 30, blackWinPct: 27, badge: '主流' },
  },
  {
    openingName: '顺炮直车对横车 · 跳双正马护中',
    category: '中炮体系',
    matchKeyword: '顺',
    totalGames: 1840,
    comment: '红方不急于车压马后贪吃中卒，稳跳八路正马亮出左车形成双车夹击之势。',
    path: [
      [7, 7, 7, 4],
      [2, 7, 2, 4],
      [9, 7, 7, 6],
      [0, 7, 2, 6],
      [9, 8, 9, 7],
      [0, 8, 1, 8],
      [9, 7, 3, 7],
      [1, 8, 1, 3],
      [9, 1, 7, 2],
    ],
    edgeStats: { frequencyPct: 52, redWinPct: 44, drawPct: 30, blackWinPct: 26, badge: '主流' },
  },
  {
    openingName: '顺炮双直车（缓开车）',
    category: '中炮体系',
    matchKeyword: '顺',
    totalGames: 3680,
    comment: '黑方改走直车争夺同一肋道，避开横车早期弱点，战局偏稳健细密。',
    path: [
      [7, 7, 7, 4],
      [2, 7, 2, 4],
      [9, 7, 7, 6],
      [0, 7, 2, 6],
      [9, 8, 9, 7],
      [0, 8, 0, 7],
    ],
    edgeStats: { frequencyPct: 42, redWinPct: 40, drawPct: 35, blackWinPct: 25, badge: '稳健' },
  },
  {
    openingName: '顺炮双直车 · 红巡河车对黑过河',
    category: '中炮体系',
    matchKeyword: '顺',
    totalGames: 1750,
    comment: '现代顺炮缓开车流行下法：红方出贴身车或巡河车稳守要道，与黑车争夺先手。',
    path: [
      [7, 7, 7, 4],
      [2, 7, 2, 4],
      [9, 7, 7, 6],
      [0, 7, 2, 6],
      [9, 8, 9, 7],
      [0, 8, 0, 7],
      [6, 2, 5, 2],
    ],
    edgeStats: { frequencyPct: 44, redWinPct: 39, drawPct: 37, blackWinPct: 24, badge: '主流' },
  },
  {
    openingName: '顺炮横车对直车',
    category: '中炮体系',
    matchKeyword: '顺',
    totalGames: 2180,
    comment: '红方主动起右横车占肋，黑方改用直车反封锁，双方在肋道与边线展开迂回战。',
    path: [
      [7, 7, 7, 4],
      [2, 7, 2, 4],
      [9, 7, 7, 6],
      [0, 7, 2, 6],
      [9, 8, 8, 8],
    ],
    edgeStats: { frequencyPct: 18, redWinPct: 41, drawPct: 33, blackWinPct: 26, badge: '激烈' },
  },

  // 1c. 中炮对反宫马 / 单提马 / 三步虎 / 龟背炮
  {
    openingName: '中炮对单提马转反宫马',
    category: '中炮体系',
    matchKeyword: '反宫马',
    totalGames: 7420,
    comment: '黑方先跳2路马预留士角炮，构建柔中带刚的反宫马反击阵形。',
    path: [
      [7, 7, 7, 4],
      [0, 1, 2, 2],
    ],
    edgeStats: { frequencyPct: 16, redWinPct: 38, drawPct: 39, blackWinPct: 23 },
  },
  {
    openingName: '中炮对反宫马（红正马）',
    category: '中炮体系',
    matchKeyword: '反宫马',
    totalGames: 6510,
    comment: '红方照常跳起二路正马抢占出车通道，等待黑方士角炮或边马定型。',
    path: [
      [7, 7, 7, 4],
      [0, 1, 2, 2],
      [9, 7, 7, 6],
    ],
    edgeStats: { frequencyPct: 86, redWinPct: 37, drawPct: 40, blackWinPct: 23, badge: '主流' },
  },
  {
    openingName: '中炮对反宫马标准阵型',
    category: '中炮体系',
    matchKeyword: '反宫马',
    totalGames: 5840,
    comment: '胡荣华等名家发扬光大的反击体系：炮8平6兼护中卒与亮车，弹性极强。',
    path: [
      [7, 7, 7, 4],
      [0, 1, 2, 2],
      [9, 7, 7, 6],
      [2, 7, 2, 5],
    ],
    edgeStats: { frequencyPct: 74, redWinPct: 36, drawPct: 40, blackWinPct: 24, badge: '主流' },
  },
  {
    openingName: '中炮直车对反宫马',
    category: '中炮体系',
    matchKeyword: '反宫马',
    totalGames: 4120,
    comment: '红方亮出直车准备抢过河或进七兵，黑方随后跃起正马完成反宫马堡垒。',
    path: [
      [7, 7, 7, 4],
      [0, 1, 2, 2],
      [9, 7, 7, 6],
      [2, 7, 2, 5],
      [9, 8, 9, 7],
      [0, 7, 2, 6],
    ],
    edgeStats: { frequencyPct: 78, redWinPct: 36, drawPct: 41, blackWinPct: 23, badge: '主流' },
  },
  {
    openingName: '中炮急冲七兵对反宫马',
    category: '中炮体系',
    matchKeyword: '反宫马',
    totalGames: 2340,
    comment: '红方进七兵限制黑右马发展，黑方通常挺7卒或补象巩固中防。',
    path: [
      [7, 7, 7, 4],
      [0, 1, 2, 2],
      [9, 7, 7, 6],
      [2, 7, 2, 5],
      [9, 8, 9, 7],
      [0, 7, 2, 6],
      [6, 2, 5, 2],
    ],
    edgeStats: { frequencyPct: 52, redWinPct: 36, drawPct: 41, blackWinPct: 23, badge: '稳健' },
  },
  {
    openingName: '中炮对单提马正阵',
    category: '中炮体系',
    matchKeyword: '单提马',
    totalGames: 1980,
    comment: '黑方跳边马（马8进9）避开红车过河压马，守势浑厚且暗藏退炮亮车反击。',
    path: [
      [7, 7, 7, 4],
      [0, 1, 2, 2],
      [9, 7, 7, 6],
      [0, 7, 2, 8],
    ],
    edgeStats: { frequencyPct: 14, redWinPct: 38, drawPct: 40, blackWinPct: 22, badge: '稳健' },
  },
  {
    openingName: '中炮对龟背炮（保中阵）',
    category: '中炮体系',
    matchKeyword: '龟背炮',
    totalGames: 1420,
    comment: '古谱与民间常见怪阵：黑方退炮底线准备平中护卒或调翼，阵型坚韧但略显局促。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [2, 7, 0, 7],
    ],
    edgeStats: { frequencyPct: 6, redWinPct: 43, drawPct: 36, blackWinPct: 21, badge: '古谱' },
  },
  {
    openingName: '中炮对三步虎',
    category: '中炮体系',
    matchKeyword: '三步虎',
    totalGames: 1650,
    comment: '黑方先亮边车炮或跳马后迅速平炮兑车，出子极快适合快棋乱战。',
    path: [
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [2, 7, 2, 8],
    ],
    edgeStats: { frequencyPct: 9, redWinPct: 39, drawPct: 38, blackWinPct: 23 },
  },

  // 1d. 列手炮 & 陷阱警示
  {
    openingName: '列手炮（大列手炮）',
    category: '中炮体系',
    matchKeyword: '列手炮',
    totalGames: 5910,
    comment: '黑方反方向架起中炮，双方放弃部分边防直接互搏中路，着法凶险锐利。',
    path: [
      [7, 7, 7, 4],
      [2, 1, 2, 4],
    ],
    edgeStats: { frequencyPct: 12, redWinPct: 46, drawPct: 27, blackWinPct: 27, badge: '激烈' },
  },
  {
    openingName: '大列手炮双正马对攻',
    category: '中炮体系',
    matchKeyword: '列手炮',
    totalGames: 3420,
    comment: '《梅花谱》等古谱核心阵势：黑跳起马2进3护中反击，红方快出直车强攻。',
    path: [
      [7, 7, 7, 4],
      [2, 1, 2, 4],
      [9, 7, 7, 6],
      [0, 1, 2, 2],
    ],
    edgeStats: { frequencyPct: 68, redWinPct: 45, drawPct: 28, blackWinPct: 27, badge: '古谱' },
  },
  {
    openingName: '中炮对挺中卒（失先陷阱）',
    category: '中炮体系',
    matchKeyword: '中炮',
    totalGames: 1260,
    comment: '警示陷阱着：黑方过早挺5卒脱离中炮与双马保护，红方空头炮或中兵进攻威力大增。',
    path: [
      [7, 7, 7, 4],
      [3, 4, 4, 4],
    ],
    edgeStats: { frequencyPct: 2, redWinPct: 58, drawPct: 24, blackWinPct: 18, badge: '陷阱' },
  },

  // ==================== 2. 兵七进一（仙人指路） ====================
  {
    openingName: '仙人指路',
    category: '仙人指路',
    matchKeyword: '仙人指路',
    totalGames: 29450,
    comment: '现代大赛最流行先手试探着：先挺七兵活马，投石问路观察黑方应手后再定格局。',
    path: [[6, 2, 5, 2]],
    edgeStats: { frequencyPct: 26, redWinPct: 36, drawPct: 42, blackWinPct: 22, badge: '主流' },
  },
  {
    openingName: '仙人指路对卒底炮',
    category: '仙人指路',
    matchKeyword: '卒底炮',
    totalGames: 14820,
    comment: '黑方以炮2平3瞄准红七路兵线，为应对仙人指路的第一针锋相对大阵。',
    path: [
      [6, 2, 5, 2],
      [2, 1, 2, 2],
    ],
    edgeStats: { frequencyPct: 48, redWinPct: 35, drawPct: 42, blackWinPct: 23, badge: '主流' },
  },
  {
    openingName: '仙人指路转中炮对卒底炮',
    category: '仙人指路',
    matchKeyword: '卒底炮',
    totalGames: 7920,
    comment: '红方果断架起中炮转入攻杀，与黑方左炮右马形成激烈反先争夺战。',
    path: [
      [6, 2, 5, 2],
      [2, 1, 2, 2],
      [7, 7, 7, 4],
    ],
    edgeStats: { frequencyPct: 54, redWinPct: 37, drawPct: 39, blackWinPct: 24, badge: '激烈' },
  },
  {
    openingName: '仙人指路转中炮对卒底炮 · 跳马护中',
    category: '仙人指路',
    matchKeyword: '卒底炮',
    totalGames: 5120,
    comment: '黑方马8进7守中，红马二进三护中兵，形成中炮七兵对卒底炮还击经典局面。',
    path: [
      [6, 2, 5, 2],
      [2, 1, 2, 2],
      [7, 7, 7, 4],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
    ],
    edgeStats: { frequencyPct: 72, redWinPct: 37, drawPct: 39, blackWinPct: 24, badge: '主流' },
  },
  {
    openingName: '仙人指路飞相局对卒底炮',
    category: '仙人指路',
    matchKeyword: '卒底炮',
    totalGames: 4860,
    comment: '红方飞起三路相稳固底防，控制局势转入细腻的相持拉锯战。',
    path: [
      [6, 2, 5, 2],
      [2, 1, 2, 2],
      [9, 6, 7, 4],
    ],
    edgeStats: { frequencyPct: 31, redWinPct: 33, drawPct: 46, blackWinPct: 21, badge: '稳健' },
  },
  {
    openingName: '仙人指路飞相局对卒底炮 · 双方正马',
    category: '仙人指路',
    matchKeyword: '卒底炮',
    totalGames: 2980,
    comment: '黑跳8路马稳守，红顺出正马待机亮车，特大慢棋高和率稳健布局。',
    path: [
      [6, 2, 5, 2],
      [2, 1, 2, 2],
      [9, 6, 7, 4],
      [0, 7, 2, 6],
      [9, 1, 7, 2],
    ],
    edgeStats: { frequencyPct: 62, redWinPct: 32, drawPct: 48, blackWinPct: 20, badge: '稳健' },
  },
  {
    openingName: '仙人指路金钩炮对卒底炮',
    category: '仙人指路',
    matchKeyword: '金钩炮',
    totalGames: 1460,
    comment: '红方炮二平七（金钩炮）直瞄黑方左翼，暗伏亮直车抢攻三路要道。',
    path: [
      [6, 2, 5, 2],
      [2, 1, 2, 2],
      [7, 7, 7, 2],
    ],
    edgeStats: { frequencyPct: 11, redWinPct: 36, drawPct: 41, blackWinPct: 23, badge: '激烈' },
  },
  {
    openingName: '仙人指路对挺卒（对兵局）',
    category: '仙人指路',
    matchKeyword: '对兵局',
    totalGames: 8410,
    comment: '黑方毫不示弱挺起7卒对峙，双方多进入稳健散手与中盘柔功较量。',
    path: [
      [6, 2, 5, 2],
      [3, 6, 4, 6],
    ],
    edgeStats: { frequencyPct: 30, redWinPct: 34, drawPct: 45, blackWinPct: 21, badge: '稳健' },
  },
  {
    openingName: '对兵局转中炮',
    category: '仙人指路',
    matchKeyword: '对兵局',
    totalGames: 4120,
    comment: '对挺七兵后红方转架中炮，先手优势常聚焦于中路与三七路兵线转换。',
    path: [
      [6, 2, 5, 2],
      [3, 6, 4, 6],
      [7, 7, 7, 4],
    ],
    edgeStats: { frequencyPct: 44, redWinPct: 35, drawPct: 43, blackWinPct: 22, badge: '主流' },
  },
  {
    openingName: '对兵局互飞相象',
    category: '仙人指路',
    matchKeyword: '对兵局',
    totalGames: 2260,
    comment: '双方互飞三路相象试探，结构工整，常见于全国个人赛顶层高手细腻较量。',
    path: [
      [6, 2, 5, 2],
      [3, 6, 4, 6],
      [9, 6, 7, 4],
    ],
    edgeStats: { frequencyPct: 28, redWinPct: 32, drawPct: 48, blackWinPct: 20, badge: '稳健' },
  },
  {
    openingName: '仙人指路对起马',
    category: '仙人指路',
    matchKeyword: '仙人指路',
    totalGames: 5220,
    comment: '黑方跳八路正马还原屏风马架构，布局稳重而不失弹性。',
    path: [
      [6, 2, 5, 2],
      [0, 7, 2, 6],
    ],
    edgeStats: { frequencyPct: 22, redWinPct: 36, drawPct: 43, blackWinPct: 21 },
  },
  {
    openingName: '仙人指路对飞象',
    category: '仙人指路',
    matchKeyword: '仙人指路',
    totalGames: 2680,
    comment: '黑方飞起3路象稳守底盘，暂不暴露中炮或卒底炮去向，柔中求变。',
    path: [
      [6, 2, 5, 2],
      [0, 2, 2, 4],
    ],
    edgeStats: { frequencyPct: 12, redWinPct: 35, drawPct: 44, blackWinPct: 21, badge: '稳健' },
  },

  // ==================== 3. 相三进五（飞相局） ====================
  {
    openingName: '飞相局',
    category: '飞相局',
    matchKeyword: '飞相',
    totalGames: 20160,
    comment: '以守为攻的儒雅体系：先飞三路相巩固中防与双翼，等待后手先表态再相机反击。',
    path: [[9, 6, 7, 4]],
    edgeStats: { frequencyPct: 18, redWinPct: 33, drawPct: 46, blackWinPct: 21, badge: '稳健' },
  },
  {
    openingName: '飞相局对左中炮',
    category: '飞相局',
    matchKeyword: '飞相',
    totalGames: 10240,
    comment: '黑方针锋相对架起左中炮抢占中路，为迎战飞相局最强硬反击策略。',
    path: [
      [9, 6, 7, 4],
      [2, 1, 2, 4],
    ],
    edgeStats: { frequencyPct: 48, redWinPct: 34, drawPct: 44, blackWinPct: 22, badge: '主流' },
  },
  {
    openingName: '飞相局对左中炮 · 红跳正马',
    category: '飞相局',
    matchKeyword: '飞相',
    totalGames: 8420,
    comment: '红方跳起正马稳护中路，随后在进七兵与出直车之间从容调度。',
    path: [
      [9, 6, 7, 4],
      [2, 1, 2, 4],
      [9, 7, 7, 6],
    ],
    edgeStats: { frequencyPct: 79, redWinPct: 34, drawPct: 45, blackWinPct: 21, badge: '主流' },
  },
  {
    openingName: '飞相局对左中炮（双方正马亮车）',
    category: '飞相局',
    matchKeyword: '飞相',
    totalGames: 6850,
    comment: '双方顺畅出动主力车马，许银川、吕钦等特大对局中常见高精准度平稳转换。',
    path: [
      [9, 6, 7, 4],
      [2, 1, 2, 4],
      [9, 7, 7, 6],
      [0, 1, 2, 2],
      [9, 8, 9, 7],
      [0, 0, 0, 1],
    ],
    edgeStats: { frequencyPct: 71, redWinPct: 33, drawPct: 47, blackWinPct: 20, badge: '稳健' },
  },
  {
    openingName: '飞相局对过宫炮',
    category: '飞相局',
    matchKeyword: '飞相',
    totalGames: 5620,
    comment: '黑方平8路炮至4路（过宫炮）协调双车，形成稳健对攻态势。',
    path: [
      [9, 6, 7, 4],
      [2, 7, 2, 3],
    ],
    edgeStats: { frequencyPct: 27, redWinPct: 32, drawPct: 47, blackWinPct: 21 },
  },
  {
    openingName: '飞相局对进挺卒',
    category: '飞相局',
    matchKeyword: '飞相',
    totalGames: 4300,
    comment: '黑方先挺7路卒限制红相发展方向，局面多呈对称拉锯。',
    path: [
      [9, 6, 7, 4],
      [3, 6, 4, 6],
    ],
    edgeStats: { frequencyPct: 25, redWinPct: 33, drawPct: 46, blackWinPct: 21 },
  },
  {
    openingName: '飞相局对士角炮',
    category: '飞相局',
    matchKeyword: '飞相',
    totalGames: 3180,
    comment: '黑方平士角炮兼顾出车与反击中路，布局结构灵活富于变化。',
    path: [
      [9, 6, 7, 4],
      [2, 7, 2, 5],
    ],
    edgeStats: { frequencyPct: 16, redWinPct: 33, drawPct: 46, blackWinPct: 21, badge: '稳健' },
  },
  {
    openingName: '飞相局对右中炮（同向）',
    category: '飞相局',
    matchKeyword: '飞相',
    totalGames: 2490,
    comment: '黑方以8路炮直架当头炮，意在抢攻红方三路底相一翼。',
    path: [
      [9, 6, 7, 4],
      [2, 7, 2, 4],
    ],
    edgeStats: { frequencyPct: 12, redWinPct: 35, drawPct: 43, blackWinPct: 22 },
  },

  // ==================== 4. 马二进三（起马局） ====================
  {
    openingName: '起马局',
    category: '起马局',
    matchKeyword: '起马',
    totalGames: 10340,
    comment: '先出正马暗伏横车或平炮，讲究柔性与后发制人，常能还原转入中炮或屏风马阵地。',
    path: [[9, 7, 7, 6]],
    edgeStats: { frequencyPct: 9, redWinPct: 35, drawPct: 43, blackWinPct: 22, badge: '稳健' },
  },
  {
    openingName: '起马对挺卒',
    category: '起马局',
    matchKeyword: '起马',
    totalGames: 4820,
    comment: '黑方挺7路卒钳制红三路马前冲，双方在兵卒线上角力，战略变化隐蔽深沉。',
    path: [
      [9, 7, 7, 6],
      [3, 6, 4, 6],
    ],
    edgeStats: { frequencyPct: 47, redWinPct: 34, drawPct: 44, blackWinPct: 22, badge: '主流' },
  },
  {
    openingName: '起马转中炮对挺卒',
    category: '起马局',
    matchKeyword: '起马',
    totalGames: 2910,
    comment: '红方八路炮平中路架起左中炮，形成经典半开放式对攻体系。',
    path: [
      [9, 7, 7, 6],
      [3, 6, 4, 6],
      [7, 1, 7, 4],
    ],
    edgeStats: { frequencyPct: 58, redWinPct: 36, drawPct: 41, blackWinPct: 23 },
  },
  {
    openingName: '起马对左中炮',
    category: '起马局',
    matchKeyword: '起马',
    totalGames: 2540,
    comment: '黑方反先架起左中炮抢占中路主动权，红方多以屏风马阵型稳健迎战。',
    path: [
      [9, 7, 7, 6],
      [2, 1, 2, 4],
    ],
    edgeStats: { frequencyPct: 24, redWinPct: 34, drawPct: 42, blackWinPct: 24, badge: '激烈' },
  },
  {
    openingName: '起马转单提马对卒底炮',
    category: '起马局',
    matchKeyword: '起马',
    totalGames: 1960,
    comment: '黑方同样出卒底炮瞄准七兵，红方既可反架中炮也可出直车形成对峙。',
    path: [
      [9, 7, 7, 6],
      [2, 1, 2, 2],
    ],
    edgeStats: { frequencyPct: 19, redWinPct: 34, drawPct: 44, blackWinPct: 22 },
  },

  // ==================== 5. 炮二平六（过宫炮） ====================
  {
    openingName: '过宫炮',
    category: '过宫炮',
    matchKeyword: '过宫炮',
    totalGames: 6820,
    comment: '先手把二路炮平至六路士角侧，让出右翼直车大路并凝聚左翼炮力，极具弹性。',
    path: [[7, 7, 7, 3]],
    edgeStats: { frequencyPct: 7, redWinPct: 35, drawPct: 43, blackWinPct: 22, badge: '稳健' },
  },
  {
    openingName: '过宫炮对起马',
    category: '过宫炮',
    matchKeyword: '过宫炮',
    totalGames: 3410,
    comment: '黑方稳健跳起八路正马巩固中卒，双方各自出车进入对称布局通道。',
    path: [
      [7, 7, 7, 3],
      [0, 7, 2, 6],
    ],
    edgeStats: { frequencyPct: 49, redWinPct: 34, drawPct: 44, blackWinPct: 22, badge: '主流' },
  },
  {
    openingName: '过宫炮进七兵对起马',
    category: '过宫炮',
    matchKeyword: '过宫炮',
    totalGames: 2150,
    comment: '红方亮直车并挺七兵活马，借助六路炮力在左翼谋求渗透。',
    path: [
      [7, 7, 7, 3],
      [0, 7, 2, 6],
      [9, 7, 7, 6],
      [0, 8, 0, 7],
      [6, 2, 5, 2],
    ],
    edgeStats: { frequencyPct: 58, redWinPct: 35, drawPct: 43, blackWinPct: 22, badge: '主流' },
  },
  {
    openingName: '过宫炮对中炮',
    category: '过宫炮',
    matchKeyword: '过宫炮',
    totalGames: 2120,
    comment: '黑方直接架起中炮反客为主，红方顺势跳正马补士成反宫马阵形伺机反击。',
    path: [
      [7, 7, 7, 3],
      [2, 1, 2, 4],
    ],
    edgeStats: { frequencyPct: 31, redWinPct: 35, drawPct: 41, blackWinPct: 24, badge: '激烈' },
  },
  {
    openingName: '过宫炮对挺卒',
    category: '过宫炮',
    matchKeyword: '过宫炮',
    totalGames: 1380,
    comment: '黑方挺7卒试探红方出子次序，红方多出直车或补仕巩固底盘。',
    path: [
      [7, 7, 7, 3],
      [3, 6, 4, 6],
    ],
    edgeStats: { frequencyPct: 20, redWinPct: 34, drawPct: 45, blackWinPct: 21 },
  },

  // ==================== 6. 炮二平四（士角炮） ====================
  {
    openingName: '士角炮',
    category: '士角炮',
    matchKeyword: '士角炮',
    totalGames: 4920,
    comment: '先手架士角炮兼顾护中与亮车，退可转反宫马，进可随时平中炮或上车胁马。',
    path: [[7, 7, 7, 5]],
    edgeStats: { frequencyPct: 5, redWinPct: 34, drawPct: 44, blackWinPct: 22, badge: '稳健' },
  },
  {
    openingName: '士角炮对起马',
    category: '士角炮',
    matchKeyword: '士角炮',
    totalGames: 2480,
    comment: '黑方跳正马亮直车，双方节奏沉稳，常转为中盘对攻与子力调度较量。',
    path: [
      [7, 7, 7, 5],
      [0, 7, 2, 6],
    ],
    edgeStats: { frequencyPct: 51, redWinPct: 34, drawPct: 44, blackWinPct: 22, badge: '主流' },
  },
  {
    openingName: '士角炮对中炮',
    category: '士角炮',
    matchKeyword: '士角炮',
    totalGames: 1840,
    comment: '黑方架起左中炮夺中路，红方正马亮直车并挺七兵形成标准反击格局。',
    path: [
      [7, 7, 7, 5],
      [2, 1, 2, 4],
      [9, 7, 7, 6],
      [0, 1, 2, 2],
    ],
    edgeStats: { frequencyPct: 37, redWinPct: 34, drawPct: 43, blackWinPct: 23, badge: '激烈' },
  },

  // ==================== 7. 炮二平七（金钩炮）等补充 ====================
  {
    openingName: '金钩炮开局',
    category: '中炮体系',
    matchKeyword: '金钩炮',
    totalGames: 2140,
    comment: '亦称鸳鸯炮先手原型，直接瞄准黑三路马卒线，布局冷门却攻势暗藏锋芒。',
    path: [[7, 7, 7, 2]],
    edgeStats: { frequencyPct: 3, redWinPct: 35, drawPct: 40, blackWinPct: 25 },
  },
];

let cachedOpeningMap: Map<string, OpeningBookNode> | null = null;

export function getOpeningBookMap(): Map<string, OpeningBookNode> {
  if (cachedOpeningMap) return cachedOpeningMap;

  const map = new Map<string, OpeningBookNode>();
  const basePieces = createInitialPieces('even');
  const rootKey = getPositionKeyFromPieces(basePieces, 'red');

  map.set(rootKey, {
    positionKey: rootKey,
    openingName: '标准初始局面（32子整阵）',
    category: '初始布局',
    matchKeyword: '',
    plyDepth: 0,
    totalGames: 114360,
    comment: '先手第一着决定全盘基调：中炮最为凌厉，仙人指路重弹性，飞相局守中带攻。',
    nextMoves: [],
  });

  for (const def of OPENING_LINE_DEFINITIONS) {
    let currPieces = basePieces.map((p) => ({ ...p }));
    let currTurn: Camp = 'red';

    for (let i = 0; i < def.path.length; i++) {
      const [fr, fc, tr, tc] = def.path[i];
      const from = { row: fr, col: fc };
      const to = { row: tr, col: tc };
      const parentKey = getPositionKeyFromPieces(currPieces, currTurn);
      const moving = getPieceAt(currPieces, fr, fc);
      if (!moving) break;
      const notation = formatChineseMoveNotation(moving, from, to);

      const nextPieces = applyStep(currPieces, from, to);
      const nextTurn: Camp = currTurn === 'red' ? 'black' : 'red';
      const childKey = getPositionKeyFromPieces(nextPieces, nextTurn);

      const isFinalStep = i === def.path.length - 1;
      if (isFinalStep) {
        if (!map.has(childKey)) {
          map.set(childKey, {
            positionKey: childKey,
            openingName: def.openingName,
            category: def.category,
            matchKeyword: def.matchKeyword,
            plyDepth: def.path.length,
            totalGames: def.totalGames,
            comment: def.comment,
            nextMoves: [],
          });
        }

        const parentNode = map.get(parentKey);
        if (parentNode) {
          const alreadyExists = parentNode.nextMoves.some(
            (m) =>
              m.from.row === from.row &&
              m.from.col === from.col &&
              m.to.row === to.row &&
              m.to.col === to.col
          );
          if (!alreadyExists) {
            const stat: OpeningMoveStat = {
              from,
              to,
              notation,
              frequencyPct: def.edgeStats.frequencyPct,
              redWinPct: def.edgeStats.redWinPct,
              drawPct: def.edgeStats.drawPct,
              blackWinPct: def.edgeStats.blackWinPct,
              targetOpeningName: def.openingName,
              badge: def.edgeStats.badge,
            };
            parentNode.nextMoves.push(stat);
            parentNode.nextMoves.sort((a, b) => b.frequencyPct - a.frequencyPct);
          }
        }
      }

      currPieces = nextPieces;
      currTurn = nextTurn;
    }
  }

  cachedOpeningMap = map;
  return map;
}

const openingLookupWeakCache = new WeakMap<
  Piece[],
  { red?: OpeningBookLookupResult | null; black?: OpeningBookLookupResult | null }
>();

function buildMirroredOpeningNode(
  node: OpeningBookNode,
  currentPieces: Piece[],
  currentKey: string
): OpeningBookNode {
  const mirroredMoves: OpeningMoveStat[] = node.nextMoves.map((mv) => {
    const mFrom: Position = { row: mv.from.row, col: 8 - mv.from.col };
    const mTo: Position = { row: mv.to.row, col: 8 - mv.to.col };
    const moving = getPieceAt(currentPieces, mFrom.row, mFrom.col);
    const notation = moving
      ? formatChineseMoveNotation(moving, mFrom, mTo)
      : mv.notation;
    return {
      ...mv,
      from: mFrom,
      to: mTo,
      notation,
    };
  });

  return {
    ...node,
    positionKey: currentKey,
    nextMoves: mirroredMoves,
  };
}

/**
 * 盘面指纹定式查询（默认同时匹配左右镜像同形并标注 isMirrored）
 */
export function lookupOpeningBookMatch(
  pieces: Piece[],
  turn: Camp
): OpeningBookLookupResult | null {
  let cachedEntry = openingLookupWeakCache.get(pieces);
  if (cachedEntry && turn in cachedEntry) {
    return cachedEntry[turn] ?? null;
  }

  const map = getOpeningBookMap();
  const exactKey = getPositionKeyFromPieces(pieces, turn);
  const exactNode = map.get(exactKey);
  let result: OpeningBookLookupResult | null = null;

  if (exactNode) {
    result = { node: exactNode, isMirrored: false };
  } else {
    const mirroredPieces = mirrorPiecesHorizontally(pieces);
    const mirroredKey = getPositionKeyFromPieces(mirroredPieces, turn);
    const mirroredNode = map.get(mirroredKey);
    if (mirroredNode) {
      result = {
        node: buildMirroredOpeningNode(mirroredNode, pieces, exactKey),
        isMirrored: true,
      };
    }
  }

  if (!cachedEntry) {
    cachedEntry = {};
    openingLookupWeakCache.set(pieces, cachedEntry);
  }
  cachedEntry[turn] = result;
  return result;
}

export function lookupOpeningBookNode(pieces: Piece[], turn: Camp): OpeningBookNode | null {
  return lookupOpeningBookMatch(pieces, turn)?.node ?? null;
}

export function countMatchingLibraryGames(games: LibraryGameItem[], keyword: string): number {
  const kw = keyword.trim().toLowerCase();
  if (!kw) return games.length;
  return games.filter(
    (g) =>
      g.opening.toLowerCase().includes(kw) ||
      g.event.toLowerCase().includes(kw) ||
      g.redPlayer.toLowerCase().includes(kw) ||
      g.blackPlayer.toLowerCase().includes(kw)
  ).length;
}

export const OPENING_PRESETS: OpeningPresetLine[] = [
  {
    id: 'preset-zhongpao-pingfeng',
    title: '中炮过河车对屏风马',
    category: '中炮体系',
    matchKeyword: '屏风马',
    difficulty: '经典',
    summary: '现代象棋攻防最高峰（8手直达平炮兑车焦点）',
    moves: [
      { from: { row: 7, col: 7 }, to: { row: 7, col: 4 } },
      { from: { row: 0, col: 7 }, to: { row: 2, col: 6 } },
      { from: { row: 9, col: 7 }, to: { row: 7, col: 6 } },
      { from: { row: 0, col: 8 }, to: { row: 0, col: 7 } },
      { from: { row: 9, col: 8 }, to: { row: 9, col: 7 } },
      { from: { row: 0, col: 1 }, to: { row: 2, col: 2 } },
      { from: { row: 9, col: 7 }, to: { row: 3, col: 7 } },
      { from: { row: 2, col: 7 }, to: { row: 2, col: 8 } },
    ],
  },
  {
    id: 'preset-zhongpao-qibing',
    title: '中炮进七兵对屏风马挺7卒',
    category: '中炮体系',
    matchKeyword: '屏风马',
    difficulty: '进阶',
    summary: '柔中带刚、结构完整的现代主流阵地战（8手）',
    moves: [
      { from: { row: 7, col: 7 }, to: { row: 7, col: 4 } },
      { from: { row: 0, col: 7 }, to: { row: 2, col: 6 } },
      { from: { row: 9, col: 7 }, to: { row: 7, col: 6 } },
      { from: { row: 0, col: 8 }, to: { row: 0, col: 7 } },
      { from: { row: 9, col: 8 }, to: { row: 9, col: 7 } },
      { from: { row: 0, col: 1 }, to: { row: 2, col: 2 } },
      { from: { row: 6, col: 2 }, to: { row: 5, col: 2 } },
      { from: { row: 3, col: 6 }, to: { row: 4, col: 6 } },
    ],
  },
  {
    id: 'preset-shunpao',
    title: '顺炮直车对横车占肋',
    category: '中炮体系',
    matchKeyword: '顺',
    difficulty: '经典',
    summary: '《橘中秘》对攻经典，直车横车双翼交错搏杀（8手）',
    moves: [
      { from: { row: 7, col: 7 }, to: { row: 7, col: 4 } },
      { from: { row: 2, col: 7 }, to: { row: 2, col: 4 } },
      { from: { row: 9, col: 7 }, to: { row: 7, col: 6 } },
      { from: { row: 0, col: 7 }, to: { row: 2, col: 6 } },
      { from: { row: 9, col: 8 }, to: { row: 9, col: 7 } },
      { from: { row: 0, col: 8 }, to: { row: 1, col: 8 } },
      { from: { row: 9, col: 7 }, to: { row: 3, col: 7 } },
      { from: { row: 1, col: 8 }, to: { row: 1, col: 3 } },
    ],
  },
  {
    id: 'preset-fangong',
    title: '中炮对反宫马',
    category: '中炮体系',
    matchKeyword: '反宫马',
    difficulty: '基础',
    summary: '士角炮护中反击，结构紧凑富有弹性（4手）',
    moves: [
      { from: { row: 7, col: 7 }, to: { row: 7, col: 4 } },
      { from: { row: 0, col: 1 }, to: { row: 2, col: 2 } },
      { from: { row: 9, col: 7 }, to: { row: 7, col: 6 } },
      { from: { row: 2, col: 7 }, to: { row: 2, col: 5 } },
    ],
  },
  {
    id: 'preset-guibeipao',
    title: '中炮对龟背炮',
    category: '中炮体系',
    matchKeyword: '龟背炮',
    difficulty: '进阶',
    summary: '古谱名阵保中稳守，退炮底线待机转换（4手）',
    moves: [
      { from: { row: 7, col: 7 }, to: { row: 7, col: 4 } },
      { from: { row: 0, col: 7 }, to: { row: 2, col: 6 } },
      { from: { row: 9, col: 7 }, to: { row: 7, col: 6 } },
      { from: { row: 2, col: 7 }, to: { row: 0, col: 7 } },
    ],
  },
  {
    id: 'preset-xianren',
    title: '仙人指路转中炮对卒底炮',
    category: '仙人指路',
    matchKeyword: '卒底炮',
    difficulty: '基础',
    summary: '特大慢棋第一流行试探阵式（5手定调）',
    moves: [
      { from: { row: 6, col: 2 }, to: { row: 5, col: 2 } },
      { from: { row: 2, col: 1 }, to: { row: 2, col: 2 } },
      { from: { row: 7, col: 7 }, to: { row: 7, col: 4 } },
      { from: { row: 0, col: 7 }, to: { row: 2, col: 6 } },
      { from: { row: 9, col: 7 }, to: { row: 7, col: 6 } },
    ],
  },
  {
    id: 'preset-xianren-feixiang',
    title: '仙人指路飞相局对卒底炮',
    category: '仙人指路',
    matchKeyword: '卒底炮',
    difficulty: '进阶',
    summary: '以柔克刚控局代表体系，双翼稳步推进（5手）',
    moves: [
      { from: { row: 6, col: 2 }, to: { row: 5, col: 2 } },
      { from: { row: 2, col: 1 }, to: { row: 2, col: 2 } },
      { from: { row: 9, col: 6 }, to: { row: 7, col: 4 } },
      { from: { row: 0, col: 7 }, to: { row: 2, col: 6 } },
      { from: { row: 9, col: 1 }, to: { row: 7, col: 2 } },
    ],
  },
  {
    id: 'preset-feixiang',
    title: '飞相局对左中炮',
    category: '飞相局',
    matchKeyword: '飞相',
    difficulty: '进阶',
    summary: '稳健控局与中炮反击的精细较量（6手）',
    moves: [
      { from: { row: 9, col: 6 }, to: { row: 7, col: 4 } },
      { from: { row: 2, col: 1 }, to: { row: 2, col: 4 } },
      { from: { row: 9, col: 7 }, to: { row: 7, col: 6 } },
      { from: { row: 0, col: 1 }, to: { row: 2, col: 2 } },
      { from: { row: 9, col: 8 }, to: { row: 9, col: 7 } },
      { from: { row: 0, col: 0 }, to: { row: 0, col: 1 } },
    ],
  },
  {
    id: 'preset-qima',
    title: '起马转中炮对挺卒',
    category: '起马局',
    matchKeyword: '起马',
    difficulty: '基础',
    summary: '柔性起马后发制人，转架左中炮拉开中路战线（3手）',
    moves: [
      { from: { row: 9, col: 7 }, to: { row: 7, col: 6 } },
      { from: { row: 3, col: 6 }, to: { row: 4, col: 6 } },
      { from: { row: 7, col: 1 }, to: { row: 7, col: 4 } },
    ],
  },
  {
    id: 'preset-guogongpao',
    title: '过宫炮进七兵对起马',
    category: '过宫炮',
    matchKeyword: '过宫炮',
    difficulty: '进阶',
    summary: '凝聚单翼炮力、灵活让车道的现代弹性布局（5手）',
    moves: [
      { from: { row: 7, col: 7 }, to: { row: 7, col: 3 } },
      { from: { row: 0, col: 7 }, to: { row: 2, col: 6 } },
      { from: { row: 9, col: 7 }, to: { row: 7, col: 6 } },
      { from: { row: 0, col: 8 }, to: { row: 0, col: 7 } },
      { from: { row: 6, col: 2 }, to: { row: 5, col: 2 } },
    ],
  },
  {
    id: 'preset-shijiaopao',
    title: '士角炮对中炮',
    category: '士角炮',
    matchKeyword: '士角炮',
    difficulty: '基础',
    summary: '稳固中路护中兵，借势亮车转入平稳中局（4手）',
    moves: [
      { from: { row: 7, col: 7 }, to: { row: 7, col: 5 } },
      { from: { row: 2, col: 1 }, to: { row: 2, col: 4 } },
      { from: { row: 9, col: 7 }, to: { row: 7, col: 6 } },
      { from: { row: 0, col: 1 }, to: { row: 2, col: 2 } },
    ],
  },
];
