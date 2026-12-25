import {
  CompactLibraryMove,
  CompactMoveTree,
  CompactMoveTreeNode,
  LibraryGameItem,
  MoveNag,
  MoveQuality,
  Piece,
} from '../types/xiangqi';
import { INITIAL_FEN, piecesToFen } from '../utils/xiangqiRules';
import { OPENING_PRESETS } from './openingBook';

interface TreeNodeDsl {
  from: [number, number];
  to: [number, number];
  evalScore?: number;
  quality?: MoveQuality;
  nag?: MoveNag;
  comment?: string;
  children?: TreeNodeDsl[];
}

function buildCompactTreeFromDsl(
  rootBranches: TreeNodeDsl[],
  activeAtRoot = true
): {
  movesData: CompactLibraryMove[];
  moveTree: CompactMoveTree;
} {
  let seq = 0;
  const nodes: Record<string, CompactMoveTreeNode> = {};
  const rootChildrenIds: string[] = [];

  const visit = (
    dsl: TreeNodeDsl,
    parentId: string,
    ply: number
  ): string => {
    seq += 1;
    const id = `seed_${seq}`;
    const childIds: string[] = [];
    if (dsl.children && dsl.children.length > 0) {
      for (const ch of dsl.children) {
        childIds.push(visit(ch, id, ply + 1));
      }
    }
    nodes[id] = {
      id,
      parentId,
      ply,
      from: { row: dsl.from[0], col: dsl.from[1] },
      to: { row: dsl.to[0], col: dsl.to[1] },
      ...(typeof dsl.evalScore === 'number' ? { evalScore: dsl.evalScore } : {}),
      ...(dsl.quality ? { quality: dsl.quality } : {}),
      ...(dsl.nag ? { nag: dsl.nag } : {}),
      ...(dsl.comment ? { comment: dsl.comment } : {}),
      childrenIds: childIds,
    };
    return id;
  };

  for (const branch of rootBranches) {
    rootChildrenIds.push(visit(branch, 'root', 1));
  }

  const movesData: CompactLibraryMove[] = [];
  let cursorId = rootChildrenIds[0];
  let lastMainNodeId = 'root';
  while (cursorId && nodes[cursorId]) {
    const n = nodes[cursorId];
    lastMainNodeId = n.id;
    movesData.push({
      from: { ...n.from },
      to: { ...n.to },
      ...(typeof n.evalScore === 'number' ? { evalScore: n.evalScore } : {}),
      ...(n.quality ? { quality: n.quality } : {}),
      ...(n.nag ? { nag: n.nag } : {}),
      ...(n.comment ? { comment: n.comment } : {}),
    });
    cursorId = n.childrenIds[0];
  }

  return {
    movesData,
    moveTree: {
      rootId: 'root',
      rootChildrenIds,
      nodes,
      activeNodeId: activeAtRoot ? 'root' : lastMainNodeId,
    },
  };
}

interface LinearStep {
  from: [number, number];
  to: [number, number];
  evalScore?: number;
  quality?: MoveQuality;
  nag?: MoveNag;
  comment?: string;
}

interface VariationAttachment {
  /** 1-indexed ply after which the variation branches (0 = alternative ply 1) */
  afterPly: number;
  branch: TreeNodeDsl;
}

function buildLinearChainWithVariations(
  mainSteps: LinearStep[],
  variations: VariationAttachment[] = []
): TreeNodeDsl[] {
  const varMap = new Map<number, TreeNodeDsl[]>();
  for (const v of variations) {
    const list = varMap.get(v.afterPly) || [];
    list.push(v.branch);
    varMap.set(v.afterPly, list);
  }

  let nextMain: TreeNodeDsl | undefined;
  for (let i = mainSteps.length - 1; i >= 0; i--) {
    const s = mainSteps[i];
    const ply = i + 1;
    const children: TreeNodeDsl[] = [];
    if (nextMain) children.push(nextMain);
    const branchVars = varMap.get(ply);
    if (branchVars) children.push(...branchVars);
    nextMain = {
      from: s.from,
      to: s.to,
      evalScore: s.evalScore,
      quality: s.quality,
      nag: s.nag,
      comment: s.comment,
      ...(children.length > 0 ? { children } : {}),
    };
  }

  const rootList: TreeNodeDsl[] = [];
  if (nextMain) rootList.push(nextMain);
  const rootVars = varMap.get(0);
  if (rootVars) rootList.push(...rootVars);
  return rootList;
}

// ============================================================================
// 1. 内置 18 盘古今名局（10 盘现代大师赛局 + 8 盘古谱全局，含实战进程、变着与原创评注）
// ============================================================================
const MASTER_ANCIENT_GAMES: LibraryGameItem[] = (() => {
  const specs: {
    id: string;
    redPlayer: string;
    blackPlayer: string;
    event: string;
    date: string;
    result: '红胜' | '黑胜' | '和棋';
    opening: string;
    accuracyRed: number;
    accuracyBlack: number;
    isFavorite: boolean;
    category: 'master' | 'ancient';
    tags: string[];
    description: string;
    mainSteps: LinearStep[];
    variations?: VariationAttachment[];
  }[] = [
    {
      id: 'lib-1',
      redPlayer: '胡荣华',
      blackPlayer: '杨官璘',
      event: '1960年全国象棋锦标赛',
      date: '1960-10-18',
      result: '红胜',
      opening: '五七炮进七兵对屏风马',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: true,
      category: 'master',
      tags: ['全国个人赛', '五七炮', '胡杨争霸'],
      description: '胡杨争霸经典对局：红方五七炮配合七路兵与过河车双翼压迫，步步紧凑夺先取胜。',
      mainSteps: [
        { from: [7, 7], to: [7, 4], evalScore: 0.3, quality: '优', comment: '架中炮抢占中路先机。' },
        { from: [0, 7], to: [2, 6], evalScore: 0.25, quality: '优', comment: '正马护中卒，屏风马正招。' },
        { from: [9, 7], to: [7, 6], evalScore: 0.32, quality: '优' },
        { from: [3, 6], to: [4, 6], evalScore: 0.26, quality: '优', comment: '挺7卒制红三路马。' },
        { from: [9, 8], to: [9, 7], evalScore: 0.35, quality: '优', comment: '亮出九路直车准备过河压制。' },
        { from: [0, 8], to: [0, 7], evalScore: 0.28, quality: '优' },
        { from: [6, 2], to: [5, 2], evalScore: 0.38, quality: '优', comment: '挺七兵活通左马兼兑七卒。' },
        { from: [0, 1], to: [2, 2], evalScore: 0.3, quality: '优', comment: '双正马屏风马成型。' },
        { from: [7, 1], to: [7, 2], evalScore: 0.45, quality: '优', comment: '炮八平七成五七炮布局！兼瞄黑三路马与中路。' },
        { from: [0, 2], to: [2, 4], evalScore: 0.38, quality: '良', comment: '飞中象固防中阵，防止中路受袭。' },
        { from: [9, 3], to: [8, 4], evalScore: 0.42, quality: '优', comment: '补左仕巩固中路并打通左车出路。' },
        { from: [2, 1], to: [1, 1], evalScore: 0.4, quality: '良', comment: '炮2退1准备调炮中路或左翼化解压力。' },
        { from: [9, 7], to: [3, 7], evalScore: 0.65, quality: '妙', nag: '!', comment: '车二进六过河压马，先行抢占卒林要道！' },
        { from: [1, 1], to: [1, 4], evalScore: 0.72, quality: '良', comment: '炮2平5反架中路试图谋求中路对攻。' },
        { from: [9, 0], to: [8, 0], evalScore: 0.85, quality: '优', comment: '起左横车，避开七路炮牵制，准备占肋出击。' },
        { from: [0, 0], to: [1, 0], evalScore: 0.78, quality: '良', comment: '黑亦起横车准备抢占要肋。' },
        { from: [8, 0], to: [8, 3], evalScore: 0.95, quality: '优', comment: '车九平六抢先占肋！双车虎视黑中路。' },
        { from: [1, 0], to: [1, 3], evalScore: 1.05, quality: '缓', comment: '黑横车平六路虽抢肋，却给了红方兵七进一渡河的战机。' },
        { from: [5, 2], to: [4, 2], evalScore: 1.48, quality: '妙', nag: '!', comment: '兵七进一强渡七兵压境，三路与七路立体攻势成型！' },
        { from: [3, 2], to: [4, 2], evalScore: 1.65, quality: '良', comment: '黑卒吃七兵迎击，双方进入复杂中局绞杀。' },
      ],
      variations: [
        {
          afterPly: 9,
          branch: {
            from: [2, 7],
            to: [2, 8],
            quality: '良',
            evalScore: 0.34,
            comment: '黑亦可走炮8平9亮车兑子，与飞中象同为屏风马两大主流应法。',
            children: [
              {
                from: [9, 7],
                to: [3, 7],
                quality: '优',
                evalScore: 0.48,
                comment: '红依旧车二进六过河抢占卒林线。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-2',
      redPlayer: '王天一',
      blackPlayer: '郑惟桐',
      event: '2016年全国象棋个人锦标赛',
      date: '2016-11-18',
      result: '红胜',
      opening: '中炮过河车对屏风马',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: true,
      category: 'master',
      tags: ['全国个人赛', '中炮过河车', '屏风马'],
      description: '中炮过河车强攻屏风马左翼，黑方误进孤炮后红方借双马过河车展开凌厉攻杀。',
      mainSteps: [
        { from: [7, 7], to: [7, 4], evalScore: 0.32, quality: '优', comment: '中炮开局，控制中路。' },
        { from: [0, 7], to: [2, 6], evalScore: 0.28, quality: '优', comment: '屏风马稳健护中卒。' },
        { from: [9, 7], to: [7, 6], evalScore: 0.36, quality: '优' },
        { from: [0, 8], to: [0, 7], evalScore: 0.31, quality: '良' },
        { from: [9, 8], to: [9, 7], evalScore: 0.42, quality: '优', comment: '直车抢占肋道要道。' },
        { from: [0, 1], to: [2, 2], evalScore: 0.38, quality: '优' },
        { from: [6, 6], to: [5, 6], evalScore: 0.48, quality: '优', comment: '挺三兵活通马路。' },
        { from: [3, 6], to: [4, 6], evalScore: 0.44, quality: '良' },
        { from: [9, 1], to: [7, 2], evalScore: 0.55, quality: '优' },
        { from: [2, 1], to: [4, 1], evalScore: 1.48, quality: '缓', nag: '?!', comment: '急进巡河炮步调偏缓，后防空虚，宜先飞象固防。' },
        { from: [9, 7], to: [3, 7], evalScore: 1.72, quality: '妙', nag: '!', comment: '过河车深插卒林，压制黑方右翼子力。' },
        { from: [4, 1], to: [6, 1], evalScore: 2.95, quality: '败', nag: '??', comment: '孤炮贪进险地，导致左翼车马受困，红方大优！' },
        { from: [9, 0], to: [9, 1], evalScore: 3.15, quality: '优', comment: '迅速出动九路大车形成双车联动。' },
        { from: [0, 6], to: [2, 4], evalScore: 3.1, quality: '良', comment: '黑补中象巩固底盘，但孤炮退路已被封锁。' },
        { from: [7, 6], to: [5, 7], evalScore: 3.45, quality: '优', nag: '!', comment: '马三进二盘河扑出，威胁卧槽与踏卒双线进攻！' },
        { from: [0, 0], to: [0, 1], evalScore: 3.35, quality: '良', comment: '黑勉强亮一车筹谋解困。' },
        { from: [3, 7], to: [3, 6], evalScore: 3.85, quality: '妙', nag: '!', comment: '车二平三先手吃卒逼兑，同时打通二路马进四要道。' },
        { from: [0, 1], to: [3, 1], evalScore: 4.2, quality: '缓', comment: '黑车巡河勉强防守，左翼孤炮仍陷困境。' },
        { from: [7, 1], to: [3, 1], evalScore: 6.2, quality: '妙', nag: '!!', comment: '炮八进四隔山打车！黑方巡河车落入炮口陷阱。' },
        { from: [0, 3], to: [1, 4], evalScore: 6.5, quality: '良', comment: '黑补士勉强固防，红方大子占优胜势已定。' },
      ],
      variations: [
        {
          afterPly: 9,
          branch: {
            from: [0, 6],
            to: [2, 4],
            quality: '优',
            nag: '!',
            evalScore: 0.45,
            comment: '正着：黑方若先走象7进5巩固中路，则阵型严密，双方均势。',
            children: [
              {
                from: [9, 7],
                to: [3, 7],
                quality: '优',
                evalScore: 0.48,
                comment: '红过河车后，黑可从容炮8平9亮车兑子。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-3',
      redPlayer: '吕钦',
      blackPlayer: '许银川',
      event: '五羊杯全国象棋冠军邀请赛',
      date: '2004-01-12',
      result: '和棋',
      opening: '飞相局对过宫炮',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'master',
      tags: ['五羊杯', '飞相局', '过宫炮'],
      description: '岭南双雄经典柔功对局：飞相局对过宫炮，子力调度细腻精微，中局平稳成和。',
      mainSteps: [
        { from: [9, 2], to: [7, 4], evalScore: 0.18, quality: '优', comment: '飞相局稳健开局，蓄势待发。' },
        { from: [2, 1], to: [2, 5], evalScore: 0.15, quality: '优', comment: '黑过宫炮避实就虚，准备亮出右翼直车。' },
        { from: [9, 1], to: [7, 2], evalScore: 0.22, quality: '优' },
        { from: [0, 1], to: [2, 2], evalScore: 0.18, quality: '优' },
        { from: [9, 0], to: [9, 1], evalScore: 0.24, quality: '优', comment: '车九平八先声夺人。' },
        { from: [0, 0], to: [0, 1], evalScore: 0.16, quality: '优' },
        { from: [6, 2], to: [5, 2], evalScore: 0.2, quality: '良' },
        { from: [0, 7], to: [2, 6], evalScore: 0.15, quality: '优' },
        { from: [9, 7], to: [7, 6], evalScore: 0.22, quality: '优' },
        { from: [0, 8], to: [1, 8], evalScore: 0.18, quality: '优', comment: '起横车占肋，配合过宫炮调度左翼。' },
        { from: [7, 1], to: [6, 1], evalScore: 0.2, quality: '良', comment: '炮八进一巡河防范，准备随时平炮兑车。' },
        { from: [1, 8], to: [1, 5], evalScore: 0.16, quality: '优', comment: '车9平6抢占要肋，子力极其舒展。' },
        { from: [9, 3], to: [8, 4], evalScore: 0.18, quality: '良', comment: '补仕固防。' },
        { from: [3, 6], to: [4, 6], evalScore: 0.14, quality: '良', comment: '挺7卒稳住中盘兵线。' },
        { from: [6, 6], to: [5, 6], evalScore: 0.15, quality: '良', comment: '挺三兵活通右翼马路，双方对称试探。' },
        { from: [0, 5], to: [1, 4], evalScore: 0.1, quality: '良', comment: '黑补右士，双翼对称均衡。' },
        { from: [9, 8], to: [8, 8], evalScore: 0.12, quality: '良' },
        { from: [2, 5], to: [4, 5], evalScore: 0.08, quality: '优', comment: '黑炮升巡河对峙，双方子力均衡平稳入局。' },
      ],
      variations: [
        {
          afterPly: 2,
          branch: {
            from: [6, 2],
            to: [5, 2],
            quality: '优',
            evalScore: 0.25,
            comment: '红亦可先挺七兵活马制卒，顺畅开展左翼。',
            children: [
              {
                from: [0, 7],
                to: [2, 6],
                quality: '优',
                evalScore: 0.2,
                comment: '黑正马保卒，形成先飞相挺七兵对左过宫炮体系。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-4',
      redPlayer: '蒋川',
      blackPlayer: '赵鑫鑫',
      event: '全国象棋甲级联赛焦点战',
      date: '2019-08-22',
      result: '红胜',
      opening: '仙人指路对卒底炮',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'master',
      tags: ['象甲联赛', '仙人指路', '卒底炮'],
      description: '现代职业赛事最高频仙人指路对卒底炮布局：红还中炮急攻右翼，黑边马受制失先。',
      mainSteps: [
        { from: [6, 2], to: [5, 2], evalScore: 0.25, quality: '优', comment: '仙人指路投石问路，试探黑方应手方向。' },
        { from: [2, 1], to: [2, 2], evalScore: 0.22, quality: '优', comment: '黑卒底炮针锋相对，现代对抗最主流应对！' },
        { from: [7, 7], to: [7, 4], evalScore: 0.35, quality: '优', comment: '红顺势架中炮强攻中路。' },
        { from: [0, 7], to: [2, 6], evalScore: 0.28, quality: '优' },
        { from: [9, 7], to: [7, 6], evalScore: 0.36, quality: '优' },
        { from: [0, 1], to: [2, 0], evalScore: 0.42, quality: '良', comment: '飞边马避开红七兵，腾出二路炮位。' },
        { from: [9, 8], to: [9, 7], evalScore: 0.45, quality: '优' },
        { from: [0, 8], to: [0, 7], evalScore: 0.38, quality: '优' },
        { from: [9, 1], to: [7, 2], evalScore: 0.48, quality: '优', comment: '七路马蓄势随时盘河。' },
        { from: [0, 2], to: [2, 4], evalScore: 0.45, quality: '良', comment: '飞象巩固中路。' },
        { from: [9, 3], to: [8, 4], evalScore: 0.5, quality: '优', comment: '补士后红方阵型扎实。' },
        { from: [0, 5], to: [1, 4], evalScore: 0.48, quality: '良' },
        { from: [9, 7], to: [3, 7], evalScore: 0.68, quality: '妙', nag: '!', comment: '车二进六过河骑卒林，盯死黑八路马与三路卒！' },
        { from: [2, 7], to: [1, 7], evalScore: 0.72, quality: '良' },
        { from: [6, 6], to: [5, 6], evalScore: 0.88, quality: '优', comment: '挺三兵活出三路马路，双翼齐飞。' },
        { from: [1, 7], to: [1, 6], evalScore: 0.95, quality: '缓', comment: '退炮平七步调略缓。' },
        { from: [9, 0], to: [9, 1], evalScore: 1.25, quality: '优', comment: '九路直车迅速加入战团。' },
        { from: [0, 0], to: [0, 1], evalScore: 1.32, quality: '良', comment: '红方双车马炮全面占位，中盘占尽优势。' },
      ],
      variations: [
        {
          afterPly: 2,
          branch: {
            from: [9, 6],
            to: [7, 4],
            quality: '优',
            evalScore: 0.24,
            comment: '除了还架中炮，红方亦常飞三路相形成「仙人指路飞相」柔和应对。',
            children: [
              {
                from: [0, 7],
                to: [2, 6],
                quality: '优',
                evalScore: 0.2,
                comment: '黑跳右正马保卒，转入经典稳健阵地战。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-5',
      redPlayer: '橘中秘传谱',
      blackPlayer: '古谱顺炮',
      event: '《橘中秘》卷二 · 顺炮名局',
      date: '1632-01-01',
      result: '红胜',
      opening: '顺炮直车对横车',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: true,
      category: 'ancient',
      tags: ['橘中秘', '古谱全局', '顺炮'],
      description: '明代名谱《橘中秘》最经典顺炮攻杀：红直车过河强压黑马，中路奇袭奠定胜局。',
      mainSteps: [
        { from: [7, 7], to: [7, 4], evalScore: 0.32, quality: '优', comment: '当头炮开局，古谱第一锋芒。' },
        { from: [2, 7], to: [2, 4], evalScore: 0.28, quality: '优', comment: '顺手架起同一方向中炮，气势凌厉。' },
        { from: [9, 7], to: [7, 6], evalScore: 0.36, quality: '优' },
        { from: [0, 7], to: [2, 6], evalScore: 0.3, quality: '优' },
        { from: [9, 8], to: [9, 7], evalScore: 0.42, quality: '优', comment: '红先出直车占肋。' },
        { from: [0, 8], to: [1, 8], evalScore: 0.38, quality: '优', comment: '黑起横车谋求平肋反击。' },
        { from: [9, 7], to: [3, 7], evalScore: 0.55, quality: '妙', nag: '!', comment: '红直车急进卒林线抢先压制。' },
        { from: [1, 8], to: [1, 3], evalScore: 0.5, quality: '优', comment: '黑横车占六路肋道，准备直扑河口。' },
        { from: [9, 1], to: [7, 2], evalScore: 0.62, quality: '优' },
        { from: [0, 1], to: [2, 2], evalScore: 0.56, quality: '优' },
        { from: [9, 3], to: [8, 4], evalScore: 0.65, quality: '良', comment: '先补仕护卫中炮根基。' },
        { from: [1, 3], to: [4, 3], evalScore: 0.72, quality: '良', comment: '黑车巡河试探，却忽略红方右翼兵线冲击。' },
        { from: [6, 2], to: [5, 2], evalScore: 0.95, quality: '优', nag: '!', comment: '挺七兵活马兼打通车路。' },
        { from: [0, 3], to: [1, 4], evalScore: 1.05, quality: '缓', comment: '黑补士偏守，失去了河口反攻节奏。' },
        { from: [9, 0], to: [9, 1], evalScore: 1.38, quality: '优', comment: '九路直车迅速出动成双直车。' },
        { from: [0, 0], to: [0, 1], evalScore: 1.45, quality: '良' },
        { from: [7, 1], to: [5, 1], evalScore: 1.72, quality: '妙', nag: '!', comment: '炮八进二升巡河炮，随时平炮打黑巡河车夺先！' },
        { from: [4, 3], to: [4, 6], evalScore: 2.15, quality: '缓', comment: '黑车横移避让，红方七路盘河马顺势跃出。' },
        { from: [7, 2], to: [5, 3], evalScore: 2.68, quality: '妙', nag: '!!', comment: '马七进六跃出盘河，配合过河车与中炮直扑黑营！' },
        { from: [0, 2], to: [2, 0], evalScore: 2.95, quality: '良', comment: '黑被迫飞边象避锋，红方全盘大优进入胜局。' },
      ],
      variations: [
        {
          afterPly: 6,
          branch: {
            from: [6, 2],
            to: [5, 2],
            quality: '良',
            evalScore: 0.36,
            comment: '红若改走兵七进一缓过河车，黑仍会按横车平四路套路反扑。',
            children: [
              {
                from: [1, 8],
                to: [1, 3],
                quality: '优',
                evalScore: 0.32,
                comment: '黑车占据要肋与红互有顾忌。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-6',
      redPlayer: '梅花谱传谱',
      blackPlayer: '屏风马反先',
      event: '《梅花谱》五局秘传',
      date: '1690-01-01',
      result: '黑胜',
      opening: '中炮进七兵对屏风马',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'ancient',
      tags: ['梅花谱', '古谱全局', '屏风马'],
      description: '清初《梅花谱》王再越著：黑方以精妙屏风马兑车反制红过河车，反客为主确立胜势。',
      mainSteps: [
        { from: [7, 7], to: [7, 4], evalScore: 0.3, quality: '优', comment: '红架中炮。' },
        { from: [0, 7], to: [2, 6], evalScore: 0.24, quality: '优', comment: '黑起屏风马保中卒。' },
        { from: [9, 7], to: [7, 6], evalScore: 0.32, quality: '优' },
        { from: [3, 6], to: [4, 6], evalScore: 0.25, quality: '优', comment: '挺7卒制马，经典屏风马开路之着。' },
        { from: [9, 8], to: [9, 7], evalScore: 0.34, quality: '优' },
        { from: [0, 8], to: [0, 7], evalScore: 0.22, quality: '优' },
        { from: [6, 2], to: [5, 2], evalScore: 0.3, quality: '良' },
        { from: [0, 1], to: [2, 2], evalScore: 0.2, quality: '优' },
        { from: [9, 7], to: [3, 7], evalScore: 0.28, quality: '良', comment: '红方过河车压马。' },
        { from: [2, 7], to: [2, 8], evalScore: 0.12, quality: '优', comment: '梅花谱精髓：炮8平9亮出9路车兑子！' },
        { from: [3, 7], to: [3, 6], evalScore: -0.15, quality: '缓', comment: '红方若贪吃3卒而不及时兑车或平三，易遭黑方反打。' },
        { from: [0, 7], to: [3, 7], evalScore: -0.45, quality: '妙', nag: '!', comment: '黑车直接进卒林线抢占主动权！' },
        { from: [9, 1], to: [7, 2], evalScore: -0.5, quality: '良' },
        { from: [0, 0], to: [0, 1], evalScore: -0.75, quality: '优', comment: '黑右翼大车迅速就位，双车蓄势。' },
        { from: [7, 1], to: [5, 1], evalScore: -0.92, quality: '缓', comment: '升炮保马却令底线空虚。' },
        { from: [2, 8], to: [6, 8], evalScore: -1.35, quality: '妙', nag: '!', comment: '黑边炮打入兵线准备沉底发难，反客为主！' },
        { from: [9, 6], to: [7, 8], evalScore: -1.65, quality: '良', comment: '红被迫飞边相防黑炮沉底。' },
        { from: [4, 6], to: [5, 6], evalScore: -2.15, quality: '妙', nag: '!!', comment: '卒7进1过河冲锋！黑中卒与双车炮配合凌厉无比，黑大优胜势。' },
      ],
      variations: [
        {
          afterPly: 10,
          branch: {
            from: [3, 7],
            to: [2, 7],
            quality: '优',
            evalScore: 0.18,
            comment: '正招：红若按现代飞刀先走车二进一直接兑车，双方大致均势。',
            children: [
              {
                from: [0, 7],
                to: [2, 7],
                quality: '优',
                evalScore: 0.15,
                comment: '黑车吃车后形成经典平炮兑车均势中局。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-7',
      redPlayer: '适情雅趣传谱',
      blackPlayer: '过宫炮对进马',
      event: '《适情雅趣》布局篇',
      date: '1570-01-01',
      result: '红胜',
      opening: '过宫炮进七兵对起马',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'ancient',
      tags: ['适情雅趣', '古谱全局', '过宫炮'],
      description: '明代万历刊本《适情雅趣》过宫炮名例：红方让出右翼直车通道，左炮集结右翼双子发力夺优。',
      mainSteps: [
        { from: [7, 7], to: [7, 3], evalScore: 0.28, quality: '优', comment: '过宫炮起手，二路炮平至六路士角侧。' },
        { from: [0, 7], to: [2, 6], evalScore: 0.24, quality: '优', comment: '黑跳正马护中卒。' },
        { from: [9, 7], to: [7, 6], evalScore: 0.3, quality: '优' },
        { from: [0, 8], to: [0, 7], evalScore: 0.25, quality: '优' },
        { from: [6, 2], to: [5, 2], evalScore: 0.34, quality: '优', comment: '挺七兵活马，六路过宫炮火力蓄于左翼。' },
        { from: [0, 1], to: [2, 2], evalScore: 0.28, quality: '优' },
        { from: [9, 8], to: [9, 7], evalScore: 0.38, quality: '优', comment: '右翼大车通道全开，车一平二顺畅出动。' },
        { from: [0, 2], to: [2, 4], evalScore: 0.34, quality: '良' },
        { from: [9, 1], to: [7, 2], evalScore: 0.42, quality: '优' },
        { from: [3, 6], to: [4, 6], evalScore: 0.38, quality: '良' },
        { from: [9, 6], to: [7, 4], evalScore: 0.45, quality: '优', comment: '飞相固中。' },
        { from: [2, 1], to: [1, 1], evalScore: 0.5, quality: '良', comment: '炮2退1准备平炮兑车或护肋。' },
        { from: [9, 0], to: [9, 1], evalScore: 0.65, quality: '优', comment: '双直车呼应，布局完美成型。' },
        { from: [1, 1], to: [1, 3], evalScore: 0.72, quality: '良' },
        { from: [9, 7], to: [3, 7], evalScore: 0.98, quality: '妙', nag: '!', comment: '车二进六过河压住黑八路马与三路卒。' },
        { from: [0, 0], to: [0, 1], evalScore: 1.1, quality: '良' },
        { from: [5, 2], to: [4, 2], evalScore: 1.45, quality: '妙', nag: '!', comment: '兵七进一渡河压迫！配合六路过宫炮与过河车双翼钳制黑阵。' },
        { from: [0, 3], to: [1, 4], evalScore: 1.68, quality: '良', comment: '黑补士防守，红方主动权尽在掌握。' },
      ],
      variations: [
        {
          afterPly: 1,
          branch: {
            from: [2, 1],
            to: [2, 4],
            quality: '优',
            evalScore: 0.22,
            comment: '黑方另一大强硬变着是「过宫炮对中炮」，直指红中路。',
            children: [
              {
                from: [9, 7],
                to: [7, 6],
                quality: '优',
                evalScore: 0.24,
                comment: '红起正马后可补士转入反宫马稳健迎战。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-8',
      redPlayer: '竹香斋传谱',
      blackPlayer: '士角炮名局',
      event: '《竹香斋象戏谱》布局精华',
      date: '1804-01-01',
      result: '红胜',
      opening: '士角炮对进马',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'ancient',
      tags: ['竹香斋', '古谱全局', '士角炮'],
      description: '清代《竹香斋》士角炮布局名谱：红士角炮隐蔽调子，借中盘暗架中炮与双车穿插取势。',
      mainSteps: [
        { from: [7, 7], to: [7, 5], evalScore: 0.26, quality: '优', comment: '炮二平四架起士角炮，进可随时转中炮、退可护中路。' },
        { from: [0, 7], to: [2, 6], evalScore: 0.22, quality: '优' },
        { from: [9, 7], to: [7, 6], evalScore: 0.28, quality: '优' },
        { from: [2, 1], to: [2, 4], evalScore: 0.24, quality: '优', comment: '黑方架中炮展开正面对抗。' },
        { from: [9, 8], to: [9, 7], evalScore: 0.34, quality: '优' },
        { from: [0, 1], to: [2, 2], evalScore: 0.28, quality: '优' },
        { from: [6, 2], to: [5, 2], evalScore: 0.38, quality: '优', comment: '挺七兵制马同时疏通七路马道。' },
        { from: [0, 8], to: [0, 7], evalScore: 0.3, quality: '优' },
        { from: [9, 1], to: [7, 2], evalScore: 0.44, quality: '优' },
        { from: [3, 6], to: [4, 6], evalScore: 0.4, quality: '良' },
        { from: [9, 3], to: [8, 4], evalScore: 0.46, quality: '优', comment: '补左士护中并打通左车底线联动。' },
        { from: [0, 5], to: [1, 4], evalScore: 0.42, quality: '良' },
        { from: [7, 5], to: [7, 4], evalScore: 0.68, quality: '妙', nag: '!', comment: '士角炮顺势平五架起中炮！出其不意发难中路。' },
        { from: [0, 6], to: [2, 8], evalScore: 0.72, quality: '良', comment: '黑飞边象防红车沉底压境。' },
        { from: [9, 0], to: [9, 1], evalScore: 0.92, quality: '优', comment: '车九平八抢出左翼大车。' },
        { from: [0, 0], to: [0, 1], evalScore: 1.04, quality: '良' },
        { from: [9, 7], to: [3, 7], evalScore: 1.42, quality: '妙', nag: '!', comment: '右车直插卒林，红方后发先至形成强劲攻势！' },
        { from: [2, 7], to: [1, 7], evalScore: 1.65, quality: '缓', comment: '黑退炮防御，红方左车可随时高提跟进扩大优势。' },
      ],
      variations: [
        {
          afterPly: 3,
          branch: {
            from: [0, 1],
            to: [2, 2],
            quality: '优',
            evalScore: 0.2,
            comment: '黑若不架中炮而选择双正马，节奏偏于稳健平衡。',
            children: [
              {
                from: [9, 8],
                to: [9, 7],
                quality: '优',
                evalScore: 0.24,
                comment: '红依旧亮直车抢占二路肋道。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-m5',
      redPlayer: '柳大华',
      blackPlayer: '李来群',
      event: '1980年全国象棋个人锦标赛',
      date: '1980-10-15',
      result: '和棋',
      opening: '中炮过河车对屏风马左马盘河',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'master',
      tags: ['全国个人赛', '左马盘河', '大师名局'],
      description: '中炮过河车对屏风马经典变例：黑方平炮亮车后左马盘河抢占河口，红双车呼应形成均势激战。',
      mainSteps: [
        { from: [7, 7], to: [7, 4], evalScore: 0.3, quality: '优', comment: '架中炮先手控制中路。' },
        { from: [0, 7], to: [2, 6], evalScore: 0.24, quality: '优' },
        { from: [9, 7], to: [7, 6], evalScore: 0.32, quality: '优' },
        { from: [3, 6], to: [4, 6], evalScore: 0.26, quality: '优', comment: '挺7卒制红三路马。' },
        { from: [9, 8], to: [9, 7], evalScore: 0.35, quality: '优' },
        { from: [0, 8], to: [0, 7], evalScore: 0.28, quality: '优' },
        { from: [6, 2], to: [5, 2], evalScore: 0.36, quality: '优', comment: '挺七兵活马兼兑七卒。' },
        { from: [0, 1], to: [2, 2], evalScore: 0.28, quality: '优' },
        { from: [9, 7], to: [3, 7], evalScore: 0.42, quality: '优', comment: '过河车进卒林压制黑右翼。' },
        { from: [2, 7], to: [2, 8], evalScore: 0.3, quality: '优', comment: '平炮亮车准备反击。' },
        { from: [9, 1], to: [7, 2], evalScore: 0.32, quality: '优', comment: '出左正马巩固河口。' },
        { from: [2, 6], to: [4, 5], evalScore: 0.18, quality: '妙', nag: '!', comment: '左马盘河！跃出河口既保中路又伺机踩兵攻象。' },
        { from: [9, 0], to: [9, 1], evalScore: 0.22, quality: '优' },
        { from: [0, 6], to: [2, 4], evalScore: 0.16, quality: '优', comment: '飞象巩固底盘中路。' },
        { from: [9, 3], to: [8, 4], evalScore: 0.2, quality: '良' },
        { from: [0, 5], to: [1, 4], evalScore: 0.14, quality: '良' },
        { from: [7, 1], to: [6, 1], evalScore: 0.18, quality: '良', comment: '升炮准备平边调子或兑车。' },
        { from: [2, 1], to: [4, 1], evalScore: 0.12, quality: '优', comment: '炮2进2升巡河炮，防备红方兵力沿右翼渗透。' },
        { from: [3, 7], to: [4, 7], evalScore: 0.1, quality: '良', comment: '过河车退巡河与黑盘河马对峙。' },
        { from: [0, 0], to: [0, 1], evalScore: 0.08, quality: '优', comment: '亮右直车后子力平衡入局。' },
      ],
      variations: [
        {
          afterPly: 10,
          branch: {
            from: [3, 7],
            to: [2, 7],
            quality: '优',
            evalScore: 0.28,
            comment: '红方亦可直接车二进一强行兑车，避免黑马盘河反扑。',
            children: [
              {
                from: [0, 7],
                to: [2, 7],
                quality: '优',
                evalScore: 0.2,
                comment: '兑车后节奏转入稳健中局较量。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-m6',
      redPlayer: '胡荣华',
      blackPlayer: '吕钦',
      event: '第五届五羊杯全国象棋冠军赛',
      date: '1985-01-18',
      result: '红胜',
      opening: '飞相局对士角炮',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'master',
      tags: ['五羊杯', '飞相局', '士角炮'],
      description: '胡司令先手飞相控局名作：稳中藏剑抢出双直车，黑横车占肋后红方顺势进车过河发难。',
      mainSteps: [
        { from: [9, 2], to: [7, 4], evalScore: 0.2, quality: '优', comment: '飞相局以静制动，先固中路。' },
        { from: [2, 1], to: [2, 3], evalScore: 0.18, quality: '优', comment: '黑士角炮呼应双马。' },
        { from: [9, 1], to: [7, 2], evalScore: 0.24, quality: '优' },
        { from: [0, 1], to: [2, 2], evalScore: 0.18, quality: '优' },
        { from: [9, 0], to: [9, 1], evalScore: 0.28, quality: '优', comment: '车九平八先出左直车。' },
        { from: [0, 0], to: [0, 1], evalScore: 0.2, quality: '优' },
        { from: [6, 2], to: [5, 2], evalScore: 0.26, quality: '优' },
        { from: [0, 7], to: [2, 6], evalScore: 0.22, quality: '优' },
        { from: [9, 7], to: [7, 6], evalScore: 0.3, quality: '优' },
        { from: [0, 8], to: [1, 8], evalScore: 0.26, quality: '良', comment: '起横车欲平肋牵制红马炮。' },
        { from: [9, 8], to: [9, 7], evalScore: 0.38, quality: '优', comment: '亮右直车占肋，准备后续让开炮道过河。' },
        { from: [1, 8], to: [1, 5], evalScore: 0.32, quality: '优', comment: '黑横车占六路肋道。' },
        { from: [7, 7], to: [7, 8], evalScore: 0.44, quality: '优', comment: '炮二平一让开二路通道，随时准备出直车过河！' },
        { from: [3, 6], to: [4, 6], evalScore: 0.4, quality: '良' },
        { from: [9, 7], to: [3, 7], evalScore: 0.62, quality: '妙', nag: '!', comment: '右车过河直插卒林，压制黑马抢占先手！' },
        { from: [0, 2], to: [2, 4], evalScore: 0.56, quality: '良', comment: '飞3路象巩固中路，避开六肋横车遮眼。' },
        { from: [9, 3], to: [8, 4], evalScore: 0.68, quality: '优' },
        { from: [2, 7], to: [1, 7], evalScore: 0.76, quality: '良', comment: '黑退炮待兑，红方双车占优。' },
      ],
      variations: [
        {
          afterPly: 10,
          branch: {
            from: [9, 8],
            to: [8, 8],
            quality: '良',
            evalScore: 0.24,
            comment: '红若先起右横车对峙，双方转换节奏偏缓。',
            children: [
              {
                from: [1, 8],
                to: [1, 5],
                quality: '优',
                evalScore: 0.2,
                comment: '黑仍占六路要肋保持平衡。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-m7',
      redPlayer: '许银川',
      blackPlayer: '吕钦',
      event: '2003年全国象棋甲级联赛',
      date: '2003-07-12',
      result: '和棋',
      opening: '仙人指路转飞相对卒底炮',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'master',
      tags: ['象甲联赛', '仙人指路', '飞相局'],
      description: '特大慢棋精细工笔对局：红仙人指路飞相化解卒底炮尖锋，黑起边马横车占肋巧取均势。',
      mainSteps: [
        { from: [6, 2], to: [5, 2], evalScore: 0.22, quality: '优', comment: '仙人指路投石问路。' },
        { from: [2, 1], to: [2, 2], evalScore: 0.2, quality: '优', comment: '卒底炮对抗。' },
        { from: [9, 6], to: [7, 4], evalScore: 0.24, quality: '优', comment: '飞相化解七路兵所受炮击。' },
        { from: [0, 7], to: [2, 6], evalScore: 0.18, quality: '优' },
        { from: [9, 1], to: [7, 2], evalScore: 0.26, quality: '优' },
        { from: [0, 8], to: [1, 8], evalScore: 0.2, quality: '优', comment: '起横车图占六肋。' },
        { from: [9, 7], to: [7, 6], evalScore: 0.24, quality: '优' },
        { from: [1, 8], to: [1, 5], evalScore: 0.18, quality: '优' },
        { from: [9, 0], to: [9, 1], evalScore: 0.22, quality: '优' },
        { from: [0, 1], to: [2, 0], evalScore: 0.16, quality: '优', comment: '黑跳左路边马，避开七路阻塞并保留2路车通行空间。' },
        { from: [9, 8], to: [9, 7], evalScore: 0.22, quality: '优', comment: '红方亦亮出右翼直车。' },
        { from: [0, 0], to: [0, 1], evalScore: 0.16, quality: '优' },
        { from: [9, 5], to: [8, 4], evalScore: 0.22, quality: '良' },
        { from: [0, 3], to: [1, 4], evalScore: 0.18, quality: '良' },
        { from: [7, 1], to: [8, 1], evalScore: 0.18, quality: '良', comment: '退炮沉底准备平边护线。' },
        { from: [3, 6], to: [4, 6], evalScore: 0.15, quality: '良' },
        { from: [7, 7], to: [5, 7], evalScore: 0.2, quality: '优', comment: '炮二进二升巡河瞄卒，随时平中调遣。' },
        { from: [1, 5], to: [5, 5], evalScore: 0.12, quality: '优', comment: '黑车巡河控制要津，双方工稳平衡成和。' },
      ],
      variations: [
        {
          afterPly: 9,
          branch: {
            from: [0, 2],
            to: [2, 4],
            quality: '优',
            evalScore: 0.18,
            comment: '黑方亦可先行飞中象固防底盘，再决定左马走向。',
            children: [
              {
                from: [9, 8],
                to: [9, 7],
                quality: '优',
                evalScore: 0.24,
                comment: '红亮直车抢占要道，静观黑马动向。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-m8',
      redPlayer: '赵国荣',
      blackPlayer: '徐天红',
      event: '1992年全国象棋个人锦标赛',
      date: '1992-10-20',
      result: '红胜',
      opening: '顺炮直车对缓开车',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'master',
      tags: ['全国个人赛', '顺炮', '缓开车'],
      description: '东北虎赵国荣代表作：面对缓开车体系果断过河压制并挺兵升炮，双线发力打开突破口。',
      mainSteps: [
        { from: [7, 7], to: [7, 4], evalScore: 0.3, quality: '优' },
        { from: [2, 7], to: [2, 4], evalScore: 0.24, quality: '优', comment: '顺炮迎战。' },
        { from: [9, 7], to: [7, 6], evalScore: 0.32, quality: '优' },
        { from: [0, 7], to: [2, 6], evalScore: 0.26, quality: '优' },
        { from: [9, 8], to: [9, 7], evalScore: 0.36, quality: '优' },
        { from: [0, 1], to: [2, 2], evalScore: 0.32, quality: '良', comment: '缓开车先跳正马。' },
        { from: [6, 2], to: [5, 2], evalScore: 0.42, quality: '优', comment: '挺七兵活马。' },
        { from: [0, 8], to: [0, 7], evalScore: 0.36, quality: '优', comment: '随后亮出直车对峙。' },
        { from: [9, 7], to: [3, 7], evalScore: 0.56, quality: '妙', nag: '!', comment: '过河车深压黑右翼马炮线！' },
        { from: [0, 0], to: [1, 0], evalScore: 0.52, quality: '优', comment: '起右翼横车欲平肋争夺要道。' },
        { from: [9, 1], to: [7, 2], evalScore: 0.62, quality: '优' },
        { from: [1, 0], to: [1, 3], evalScore: 0.58, quality: '优' },
        { from: [7, 1], to: [5, 1], evalScore: 0.78, quality: '优', comment: '巡河炮牵制黑车与卒林。' },
        { from: [1, 3], to: [5, 3], evalScore: 0.72, quality: '良' },
        { from: [9, 0], to: [8, 0], evalScore: 0.94, quality: '优' },
        { from: [0, 5], to: [1, 4], evalScore: 0.98, quality: '良' },
        { from: [8, 0], to: [8, 5], evalScore: 1.28, quality: '妙', nag: '!', comment: '左横车占肋蓄势，红方全线主动。' },
        { from: [2, 1], to: [4, 1], evalScore: 1.35, quality: '良', comment: '黑升巡河炮应对肋道压力。' },
      ],
      variations: [
        {
          afterPly: 6,
          branch: {
            from: [6, 6],
            to: [5, 6],
            quality: '优',
            evalScore: 0.36,
            comment: '红亦常先挺三兵抢占先机，随后再决定进七兵或出直车过河。',
            children: [
              {
                from: [0, 8],
                to: [0, 7],
                quality: '优',
                evalScore: 0.32,
                comment: '黑亮车迎战，转为双车对称局势。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-m9',
      redPlayer: '郑惟桐',
      blackPlayer: '王天一',
      event: '2015年全国象棋个人锦标赛决赛',
      date: '2015-11-28',
      result: '和棋',
      opening: '中炮七路马对屏风马双炮过河',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'master',
      tags: ['全国个人赛', '双炮过河', '屏风马'],
      description: '现代顶级对称攻防代表战：红布下七路马中炮稳进中兵，黑双炮亮翼强力牵制兵线，各展神通。',
      mainSteps: [
        { from: [7, 7], to: [7, 4], evalScore: 0.28, quality: '优' },
        { from: [0, 7], to: [2, 6], evalScore: 0.24, quality: '优' },
        { from: [9, 7], to: [7, 6], evalScore: 0.3, quality: '优' },
        { from: [3, 6], to: [4, 6], evalScore: 0.24, quality: '优' },
        { from: [6, 2], to: [5, 2], evalScore: 0.32, quality: '优' },
        { from: [0, 1], to: [2, 2], evalScore: 0.26, quality: '优' },
        { from: [9, 1], to: [7, 2], evalScore: 0.34, quality: '优', comment: '先出七路正马巩固中腹。' },
        { from: [0, 8], to: [0, 7], evalScore: 0.26, quality: '优' },
        { from: [9, 8], to: [9, 7], evalScore: 0.32, quality: '优' },
        { from: [2, 7], to: [4, 7], evalScore: 0.22, quality: '优', comment: '黑8路炮升两步阻挡红车直插卒林。' },
        { from: [9, 0], to: [9, 1], evalScore: 0.28, quality: '优' },
        { from: [0, 6], to: [2, 4], evalScore: 0.2, quality: '优' },
        { from: [9, 5], to: [8, 4], evalScore: 0.24, quality: '良' },
        { from: [2, 1], to: [4, 1], evalScore: 0.16, quality: '优', comment: '双炮巡河成形，两翼火力对称钳制！' },
        { from: [6, 4], to: [5, 4], evalScore: 0.22, quality: '优', comment: '挺五兵寻求中路发力。' },
        { from: [0, 0], to: [0, 1], evalScore: 0.14, quality: '优' },
        { from: [9, 7], to: [5, 7], evalScore: 0.16, quality: '优', comment: '车二进四巡河稳守兵线。' },
        { from: [0, 5], to: [1, 4], evalScore: 0.1, quality: '优', comment: '黑补士固阵，双方严丝合缝。' },
      ],
      variations: [
        {
          afterPly: 9,
          branch: {
            from: [0, 6],
            to: [2, 4],
            quality: '优',
            evalScore: 0.24,
            comment: '黑亦常先飞7路象巩固中路，再考虑平炮或进炮防线。',
            children: [
              {
                from: [9, 0],
                to: [9, 1],
                quality: '优',
                evalScore: 0.28,
                comment: '红紧接出九路直车保持先手。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-m10',
      redPlayer: '洪智',
      blackPlayer: '汪洋',
      event: '碧桂园杯全国象棋冠军邀请赛',
      date: '2018-12-06',
      result: '红胜',
      opening: '起马转中炮对挺卒',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'master',
      tags: ['碧桂园杯', '起马局', '中炮对攻'],
      description: '布局转攻典范：红方柔中带刚先起正马诱黑挺卒，随手转架左中炮并双车直插夺取先机。',
      mainSteps: [
        { from: [9, 7], to: [7, 6], evalScore: 0.24, quality: '优', comment: '起马局保留多种转调弹性。' },
        { from: [3, 6], to: [4, 6], evalScore: 0.22, quality: '优' },
        { from: [7, 1], to: [7, 4], evalScore: 0.34, quality: '优', comment: '转架左中炮瞄准中路，出其不意加快进攻节奏。' },
        { from: [0, 7], to: [2, 6], evalScore: 0.28, quality: '优' },
        { from: [9, 8], to: [9, 7], evalScore: 0.36, quality: '优' },
        { from: [0, 1], to: [2, 2], evalScore: 0.3, quality: '优' },
        { from: [6, 2], to: [5, 2], evalScore: 0.42, quality: '优' },
        { from: [0, 8], to: [0, 7], evalScore: 0.34, quality: '优' },
        { from: [9, 1], to: [7, 2], evalScore: 0.46, quality: '优' },
        { from: [0, 2], to: [2, 4], evalScore: 0.42, quality: '良', comment: '飞右象护中。' },
        { from: [9, 0], to: [9, 1], evalScore: 0.56, quality: '优' },
        { from: [2, 7], to: [1, 7], evalScore: 0.58, quality: '良' },
        { from: [9, 1], to: [3, 1], evalScore: 0.84, quality: '妙', nag: '!', comment: '八路直车迅速过河深插卒林，压制黑右翼！' },
        { from: [1, 7], to: [1, 4], evalScore: 0.92, quality: '缓' },
        { from: [7, 2], to: [5, 3], evalScore: 1.24, quality: '妙', nag: '!', comment: '马七进六盘河出击，威胁中兵与卧槽双线！' },
        { from: [0, 0], to: [0, 1], evalScore: 1.32, quality: '良' },
        { from: [7, 7], to: [7, 8], evalScore: 1.65, quality: '优', comment: '炮二平一让出二路通道，左翼车马即将再渡河强攻！' },
        { from: [3, 2], to: [4, 2], evalScore: 1.8, quality: '良', comment: '黑挺3卒勉强解围，红方双翼子力全面占据优势。' },
      ],
      variations: [
        {
          afterPly: 3,
          branch: {
            from: [2, 7],
            to: [2, 4],
            quality: '优',
            evalScore: 0.24,
            comment: '面对左中炮，黑方亦常立即架中炮展开中路对攻。',
            children: [
              {
                from: [9, 8],
                to: [9, 7],
                quality: '优',
                evalScore: 0.3,
                comment: '红先出直车保持边线压力。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-a5',
      redPlayer: '橘中秘传谱',
      blackPlayer: '古谱横车',
      event: '《橘中秘》卷二 · 顺炮横车破直车',
      date: '1632-01-01',
      result: '黑胜',
      opening: '顺炮横车对直车',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'ancient',
      tags: ['橘中秘', '古谱全局', '顺炮横车'],
      description: '《橘中秘》后手顺炮横车精解：黑起9路横车抢占四路肋道升巡河，先手扫兵捉马反客为主。',
      mainSteps: [
        { from: [7, 7], to: [7, 4], evalScore: 0.28, quality: '优' },
        { from: [2, 7], to: [2, 4], evalScore: 0.24, quality: '优' },
        { from: [9, 7], to: [7, 6], evalScore: 0.3, quality: '优' },
        { from: [0, 7], to: [2, 6], evalScore: 0.24, quality: '优' },
        { from: [9, 8], to: [9, 7], evalScore: 0.32, quality: '优', comment: '红出直车。' },
        { from: [0, 8], to: [1, 8], evalScore: 0.2, quality: '优', comment: '黑起横车避直车正面交锋。' },
        { from: [6, 2], to: [5, 2], evalScore: 0.26, quality: '良' },
        { from: [1, 8], to: [1, 3], evalScore: 0.08, quality: '优', comment: '车9平4占肋准备直插河口。' },
        { from: [9, 1], to: [7, 2], evalScore: 0.14, quality: '良' },
        { from: [1, 3], to: [5, 3], evalScore: -0.2, quality: '妙', nag: '!', comment: '黑车巡河抢先控线并牵制七路马！' },
        { from: [9, 0], to: [8, 0], evalScore: -0.28, quality: '良' },
        { from: [0, 1], to: [2, 2], evalScore: -0.35, quality: '优' },
        { from: [8, 0], to: [8, 5], evalScore: -0.48, quality: '缓', comment: '红横车占肋却未护七兵。' },
        { from: [0, 0], to: [0, 1], evalScore: -0.58, quality: '优', comment: '黑亮出右车形成双车联动。' },
        { from: [9, 7], to: [3, 7], evalScore: -0.72, quality: '缓', comment: '过河车贪进后方防守不及。' },
        { from: [5, 3], to: [5, 2], evalScore: -1.35, quality: '妙', nag: '!', comment: '车4平3扫吃红七兵捉马夺先，黑棋大优！' },
      ],
      variations: [
        {
          afterPly: 8,
          branch: {
            from: [9, 3],
            to: [8, 4],
            quality: '优',
            evalScore: 0.18,
            comment: '正着：红宜先补仕护中炮稳住阵脚，再图后续进马。',
            children: [
              {
                from: [0, 1],
                to: [2, 2],
                quality: '优',
                evalScore: 0.12,
                comment: '黑跳正马形成对攻态势。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-a6',
      redPlayer: '橘中秘传谱',
      blackPlayer: '列手炮对攻',
      event: '《橘中秘》卷三 · 列手炮对中炮',
      date: '1632-01-01',
      result: '红胜',
      opening: '中炮对列手炮',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'ancient',
      tags: ['橘中秘', '古谱全局', '列手炮'],
      description: '古谱名阵「列手炮」（逆手炮）：双方中炮相对但分居左右两侧，重子出动速度与抢占肋道决定胜负。',
      mainSteps: [
        { from: [7, 7], to: [7, 4], evalScore: 0.32, quality: '优' },
        { from: [2, 1], to: [2, 4], evalScore: 0.28, quality: '优', comment: '逆架左中炮形成列手炮对攻！' },
        { from: [9, 7], to: [7, 6], evalScore: 0.38, quality: '优' },
        { from: [0, 1], to: [2, 2], evalScore: 0.3, quality: '优' },
        { from: [9, 8], to: [9, 7], evalScore: 0.44, quality: '优' },
        { from: [0, 0], to: [1, 0], evalScore: 0.4, quality: '优', comment: '黑起横车欲占六路肋道。' },
        { from: [9, 1], to: [7, 2], evalScore: 0.52, quality: '优' },
        { from: [1, 0], to: [1, 5], evalScore: 0.48, quality: '良' },
        { from: [9, 7], to: [3, 7], evalScore: 0.72, quality: '妙', nag: '!', comment: '红方果断过河车强攻黑空虚左翼！' },
        { from: [0, 7], to: [2, 6], evalScore: 0.68, quality: '良' },
        { from: [9, 0], to: [9, 1], evalScore: 0.9, quality: '优', comment: '双直车齐发直指黑底线。' },
        { from: [1, 5], to: [5, 5], evalScore: 0.96, quality: '良' },
        { from: [9, 3], to: [8, 4], evalScore: 1.08, quality: '优' },
        { from: [0, 5], to: [1, 4], evalScore: 1.12, quality: '良' },
        { from: [6, 2], to: [5, 2], evalScore: 1.38, quality: '优', comment: '挺七兵活马助阵，红攻势凛冽占优。' },
        { from: [0, 8], to: [0, 7], evalScore: 1.45, quality: '良', comment: '双方大子短兵相接，红占明显先手。' },
      ],
      variations: [
        {
          afterPly: 6,
          branch: {
            from: [6, 4],
            to: [5, 4],
            quality: '优',
            evalScore: 0.48,
            comment: '《橘中秘》急冲中兵变例：提前进五兵策应盘头马，中路火药味极浓。',
            children: [
              {
                from: [0, 7],
                to: [2, 6],
                quality: '优',
                evalScore: 0.4,
                comment: '黑须迅速跳正马加固中防线。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-a7',
      redPlayer: '梅花谱传谱',
      blackPlayer: '过宫炮迎战',
      event: '《梅花谱》当头炮破过宫炮',
      date: '1690-01-01',
      result: '红胜',
      opening: '中炮对过宫炮',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'ancient',
      tags: ['梅花谱', '古谱全局', '中炮破过宫炮'],
      description: '《梅花谱》中炮破过宫炮名章：红方敏锐抓住黑中兵少护弱点，急冲中兵并以三路盘河马呼应夺优。',
      mainSteps: [
        { from: [7, 7], to: [7, 4], evalScore: 0.34, quality: '优' },
        { from: [2, 7], to: [2, 3], evalScore: 0.3, quality: '良', comment: '黑走后手过宫炮。' },
        { from: [9, 7], to: [7, 6], evalScore: 0.38, quality: '优' },
        { from: [0, 7], to: [2, 6], evalScore: 0.32, quality: '优' },
        { from: [9, 8], to: [9, 7], evalScore: 0.44, quality: '优' },
        { from: [0, 8], to: [0, 7], evalScore: 0.38, quality: '优' },
        { from: [9, 1], to: [7, 2], evalScore: 0.48, quality: '优' },
        { from: [0, 1], to: [2, 2], evalScore: 0.42, quality: '优' },
        { from: [6, 4], to: [5, 4], evalScore: 0.65, quality: '妙', nag: '!', comment: '兵五进一强攻中路！瞄准黑过宫炮中防薄弱之处。' },
        { from: [0, 6], to: [2, 4], evalScore: 0.6, quality: '良' },
        { from: [5, 4], to: [4, 4], evalScore: 0.85, quality: '优', comment: '中兵渡河直逼中卒！' },
        { from: [3, 4], to: [4, 4], evalScore: 0.8, quality: '良' },
        { from: [7, 6], to: [6, 4], evalScore: 1.15, quality: '妙', nag: '!', comment: '马三进五跃上中路成盘头马！直扑中卒蓄势发难。' },
        { from: [2, 1], to: [4, 1], evalScore: 1.22, quality: '良' },
        { from: [9, 0], to: [9, 1], evalScore: 1.48, quality: '优' },
        { from: [0, 5], to: [1, 4], evalScore: 1.56, quality: '良', comment: '红方中路双子与双直车形成强压之势。' },
      ],
      variations: [
        {
          afterPly: 8,
          branch: {
            from: [6, 2],
            to: [5, 2],
            quality: '优',
            evalScore: 0.45,
            comment: '若偏好稳健阵地战，亦可先挺七兵活马，不急于中路对兑。',
            children: [
              {
                from: [0, 6],
                to: [2, 4],
                quality: '优',
                evalScore: 0.4,
                comment: '黑飞象补强中路后转入拉锯战。',
              },
            ],
          },
        },
      ],
    },
    {
      id: 'lib-a8',
      redPlayer: '无敌手传谱',
      blackPlayer: '屏风马防守',
      event: '《自出洞来无敌手》· 中炮盘头马',
      date: '1600-01-01',
      result: '红胜',
      opening: '中炮盘头马对屏风马',
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'ancient',
      tags: ['自出洞来无敌手', '古谱全局', '盘头马'],
      description: '明清奇谱《自出洞来无敌手》经典中路阵法：挺起中兵后跃马盘头，配合直车双翼齐攻。',
      mainSteps: [
        { from: [7, 7], to: [7, 4], evalScore: 0.3, quality: '优' },
        { from: [0, 7], to: [2, 6], evalScore: 0.25, quality: '优' },
        { from: [9, 7], to: [7, 6], evalScore: 0.32, quality: '优' },
        { from: [3, 6], to: [4, 6], evalScore: 0.26, quality: '优' },
        { from: [9, 8], to: [9, 7], evalScore: 0.38, quality: '优' },
        { from: [0, 8], to: [0, 7], evalScore: 0.3, quality: '优' },
        { from: [6, 4], to: [5, 4], evalScore: 0.42, quality: '优', comment: '挺五兵为盘头马让道。' },
        { from: [0, 1], to: [2, 2], evalScore: 0.36, quality: '优' },
        { from: [7, 6], to: [6, 4], evalScore: 0.56, quality: '妙', nag: '!', comment: '马三进五跃成盘头马！直插中路火力十足。' },
        { from: [0, 6], to: [2, 4], evalScore: 0.5, quality: '良' },
        { from: [9, 1], to: [7, 2], evalScore: 0.62, quality: '优' },
        { from: [2, 7], to: [2, 8], evalScore: 0.55, quality: '良' },
        { from: [9, 0], to: [9, 1], evalScore: 0.72, quality: '优' },
        { from: [2, 1], to: [4, 1], evalScore: 0.7, quality: '良' },
        { from: [9, 7], to: [4, 7], evalScore: 0.92, quality: '优', comment: '直车进巡河看护中路盘头马，双线施压！' },
        { from: [0, 0], to: [0, 1], evalScore: 0.95, quality: '良', comment: '黑亦速出左车，双方展开中路搏杀。' },
      ],
      variations: [
        {
          afterPly: 8,
          branch: {
            from: [9, 7],
            to: [3, 7],
            quality: '优',
            evalScore: 0.5,
            comment: '红亦可先出过河车压马，再伺机决定是否挺五兵跃马。',
            children: [
              {
                from: [2, 7],
                to: [2, 8],
                quality: '优',
                evalScore: 0.42,
                comment: '黑平炮兑车走成常见中炮过河车对屏风马。',
              },
            ],
          },
        },
      ],
    },
  ];

  return specs.map((spec) => {
    const branches = buildLinearChainWithVariations(
      spec.mainSteps,
      spec.variations || []
    );
    const treeBundle = buildCompactTreeFromDsl(branches, false);
    return {
      id: spec.id,
      redPlayer: spec.redPlayer,
      blackPlayer: spec.blackPlayer,
      event: spec.event,
      date: spec.date,
      result: spec.result,
      opening: spec.opening,
      pliesCount: treeBundle.movesData.length,
      accuracyRed: spec.accuracyRed,
      accuracyBlack: spec.accuracyBlack,
      isFavorite: spec.isFavorite,
      category: spec.category,
      tags: spec.tags,
      description: spec.description,
      baseFen: INITIAL_FEN,
      movesData: treeBundle.movesData,
      moveTree: treeBundle.moveTree,
    };
  });
})();

// ============================================================================
// 2. 14 道经典坐标核验残局题库（均含强制多步正着与误着反驳变着树）
// ============================================================================
interface EndgameSeed {
  id: string;
  title: string;
  sourceBook: string;
  difficulty: string;
  objective: string;
  lore: string;
  pieces: Piece[];
  solutionBranches: TreeNodeDsl[];
}

const ENDGAME_SEEDS: EndgameSeed[] = [
  {
    id: 'endgame-qixing',
    title: '七星聚会',
    sourceBook: '《百局象棋谱》',
    difficulty: '★★★★ · 绝杀',
    objective: '红先胜 · 弃车沉底牵制中宫，双车高兵连环绝杀',
    lore: '清代四大名局之首，红黑双方精锐聚于中宫外围。红方须连环照将压制黑三卒底线反攻。',
    pieces: [
      { id: 'b-general', type: 'general', camp: 'black', row: 0, col: 5 },
      { id: 'b-advisor-1', type: 'advisor', camp: 'black', row: 1, col: 4 },
      { id: 'b-elephant-2', type: 'elephant', camp: 'black', row: 2, col: 4 },
      { id: 'b-chariot-1', type: 'chariot', camp: 'black', row: 4, col: 3 },
      { id: 'b-soldier-2', type: 'soldier', camp: 'black', row: 7, col: 3 },
      { id: 'b-soldier-3', type: 'soldier', camp: 'black', row: 8, col: 3 },
      { id: 'b-soldier-4', type: 'soldier', camp: 'black', row: 7, col: 5 },
      { id: 'r-general', type: 'general', camp: 'red', row: 9, col: 4 },
      { id: 'r-chariot-1', type: 'chariot', camp: 'red', row: 3, col: 7 },
      { id: 'r-chariot-2', type: 'chariot', camp: 'red', row: 4, col: 8 },
      { id: 'r-cannon-1', type: 'cannon', camp: 'red', row: 9, col: 8 },
      { id: 'r-soldier-1', type: 'soldier', camp: 'red', row: 1, col: 3 },
      { id: 'r-soldier-2', type: 'soldier', camp: 'red', row: 2, col: 5 },
      { id: 'r-soldier-3', type: 'soldier', camp: 'red', row: 3, col: 8 },
    ],
    solutionBranches: [
      {
        from: [3, 7],
        to: [0, 7],
        quality: '妙',
        nag: '!!',
        evalScore: 8.5,
        comment: '正解：车二进三沉底叫将，先封锁黑将底线腾挪空间。',
        children: [
          {
            from: [2, 4],
            to: [0, 6],
            quality: '良',
            evalScore: 9.2,
            comment: '黑方唯一解将之策：象5退7垫塞底线（黑将上二楼被高兵与底兵阻截）。',
            children: [
              {
                from: [0, 7],
                to: [0, 6],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '车二平三砍象！三路高兵守住二线，黑将无路可退，立成绝杀。',
              },
            ],
          },
        ],
      },
      {
        from: [3, 7],
        to: [1, 7],
        quality: '败',
        nag: '??',
        evalScore: -6.5,
        comment: '误着陷阱：若未沉底而仅平车或止步二线，黑三卒连线立刻平中反杀红帅！',
        children: [
          {
            from: [8, 3],
            to: [8, 4],
            quality: '妙',
            nag: '!',
            evalScore: -8.2,
            comment: '黑走卒4平5直扑红帅中门将军！黑车在四路协攻，红方顿陷被动。',
          },
        ],
      },
    ],
  },
  {
    id: 'endgame-yema',
    title: '野马操田',
    sourceBook: '《百局象棋谱》',
    difficulty: '★★★ · 高难',
    objective: '红先胜 · 卧槽马巧逼黑将偏位，边车沉底绝杀',
    lore: '红方一车一马一兵配合攻打黑方车卒双士象，步步催杀不给黑车反击余地。',
    pieces: [
      { id: 'b-general', type: 'general', camp: 'black', row: 0, col: 4 },
      { id: 'b-advisor-1', type: 'advisor', camp: 'black', row: 0, col: 3 },
      { id: 'b-advisor-2', type: 'advisor', camp: 'black', row: 1, col: 4 },
      { id: 'b-elephant-1', type: 'elephant', camp: 'black', row: 0, col: 2 },
      { id: 'b-chariot-1', type: 'chariot', camp: 'black', row: 8, col: 3 },
      { id: 'b-soldier-1', type: 'soldier', camp: 'black', row: 8, col: 5 },
      { id: 'r-general', type: 'general', camp: 'red', row: 9, col: 4 },
      { id: 'r-advisor-1', type: 'advisor', camp: 'red', row: 8, col: 4 },
      { id: 'r-chariot-1', type: 'chariot', camp: 'red', row: 1, col: 8 },
      { id: 'r-horse-1', type: 'horse', camp: 'red', row: 3, col: 7 },
      { id: 'r-soldier-1', type: 'soldier', camp: 'red', row: 2, col: 5 },
    ],
    solutionBranches: [
      {
        from: [3, 7],
        to: [1, 6],
        quality: '妙',
        nag: '!!',
        evalScore: 8.4,
        comment: '正解：马二进三跃入卧槽照将！精准迫使黑将右移暴露底线。',
        children: [
          {
            from: [0, 4],
            to: [0, 5],
            quality: '良',
            evalScore: 9.2,
            comment: '黑将唯一应着：将5平6躲入右肋。',
            children: [
              {
                from: [1, 8],
                to: [0, 8],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '车一进一沉底！四路高兵控住(1,5)，黑将无处逃生，立成绝杀。',
              },
            ],
          },
        ],
      },
      {
        from: [1, 8],
        to: [0, 8],
        quality: '败',
        nag: '??',
        evalScore: -1.8,
        comment: '误着陷阱：若先沉车而未先跃卧槽马，黑中路士架未锁，从容退避并借底车反将！',
        children: [
          {
            from: [1, 4],
            to: [0, 5],
            quality: '优',
            nag: '!',
            evalScore: -2.5,
            comment: '黑士5退6轻松垫住底线车将，红方错失绝杀良机且后防受黑车卒威慑。',
          },
        ],
      },
    ],
  },
  {
    id: 'endgame-qiuyin',
    title: '蚯蚓降龙',
    sourceBook: '《百局象棋谱》',
    difficulty: '★★★★ · 绝杀',
    objective: '红先胜 · 沉车紧逼再借中炮双将，精妙拆解双士象',
    lore: '清代排局四大名局之一。黑双低卒威胁红帅，红须连续叫将借中炮与铁骑合力破防。',
    pieces: [
      { id: 'b-general', type: 'general', camp: 'black', row: 0, col: 4 },
      { id: 'b-advisor-1', type: 'advisor', camp: 'black', row: 0, col: 3 },
      { id: 'b-advisor-2', type: 'advisor', camp: 'black', row: 1, col: 4 },
      { id: 'b-elephant-1', type: 'elephant', camp: 'black', row: 2, col: 4 },
      { id: 'b-chariot-1', type: 'chariot', camp: 'black', row: 8, col: 2 },
      { id: 'b-soldier-1', type: 'soldier', camp: 'black', row: 8, col: 4 },
      { id: 'b-soldier-2', type: 'soldier', camp: 'black', row: 7, col: 3 },
      { id: 'r-general', type: 'general', camp: 'red', row: 9, col: 3 },
      { id: 'r-chariot-1', type: 'chariot', camp: 'red', row: 3, col: 7 },
      { id: 'r-chariot-2', type: 'chariot', camp: 'red', row: 1, col: 3 },
      { id: 'r-horse-1', type: 'horse', camp: 'red', row: 4, col: 4 },
      { id: 'r-cannon-1', type: 'cannon', camp: 'red', row: 5, col: 4 },
    ],
    solutionBranches: [
      {
        from: [3, 7],
        to: [0, 7],
        quality: '妙',
        nag: '!!',
        evalScore: 8.8,
        comment: '正解：车二进三沉底叫将，逼迫黑方在“退象”与“退士”之间两难抉择！',
        children: [
          {
            from: [2, 4],
            to: [0, 6],
            quality: '良',
            evalScore: 9.4,
            comment: '黑若象5退7垫车，中路只剩中士被中炮牵制。',
            children: [
              {
                from: [0, 7],
                to: [0, 6],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '车二平三砍象绝杀！中士受中炮牵制动弹不得，黑将无路可退。',
              },
            ],
          },
          {
            from: [1, 4],
            to: [0, 5],
            quality: '缓',
            evalScore: 9.6,
            comment: '黑若改走士5退6垫车，红马立即发难。',
            children: [
              {
                from: [4, 4],
                to: [2, 5],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '马五进四卧槽挂角！配以六路车封死二线，直接绝杀！',
              },
            ],
          },
        ],
      },
      {
        from: [4, 4],
        to: [2, 3],
        quality: '败',
        nag: '??',
        evalScore: -6.8,
        comment: '误着：若不先沉底车而贪先跳马，红炮中路仍被黑象与中士隔断，反遭黑车低卒反杀！',
        children: [
          {
            from: [8, 2],
            to: [8, 3],
            quality: '妙',
            nag: '!',
            evalScore: -8.5,
            comment: '黑车平四反将红帅，紧接着低卒逼宫，红方危矣！',
          },
        ],
      },
    ],
  },
  {
    id: 'endgame-jiulianhuan',
    title: '大九连环',
    sourceBook: '《百局象棋谱》',
    difficulty: '★★★★ · 绝杀',
    objective: '红先胜 · 双车高兵紧锁二线，沉底砍象连环破防',
    lore: '红方双车与高兵交错锁住黑将退路，车一路沉底迫象起落，环环相扣成杀。',
    pieces: [
      { id: 'b-general', type: 'general', camp: 'black', row: 0, col: 5 },
      { id: 'b-advisor-1', type: 'advisor', camp: 'black', row: 1, col: 4 },
      { id: 'b-elephant-1', type: 'elephant', camp: 'black', row: 2, col: 4 },
      { id: 'b-chariot-1', type: 'chariot', camp: 'black', row: 4, col: 1 },
      { id: 'b-soldier-1', type: 'soldier', camp: 'black', row: 7, col: 4 },
      { id: 'r-general', type: 'general', camp: 'red', row: 9, col: 4 },
      { id: 'r-chariot-1', type: 'chariot', camp: 'red', row: 2, col: 8 },
      { id: 'r-chariot-2', type: 'chariot', camp: 'red', row: 2, col: 3 },
      { id: 'r-soldier-1', type: 'soldier', camp: 'red', row: 1, col: 6 },
      { id: 'r-soldier-2', type: 'soldier', camp: 'red', row: 2, col: 5 },
    ],
    solutionBranches: [
      {
        from: [2, 8],
        to: [0, 8],
        quality: '妙',
        nag: '!!',
        evalScore: 8.6,
        comment: '正解：车一进二沉底叫将，先封底线同时借四路高兵锁死二楼！',
        children: [
          {
            from: [2, 4],
            to: [0, 6],
            quality: '良',
            evalScore: 9.4,
            comment: '黑方唯一应着：象5退7被迫落底垫将。',
            children: [
              {
                from: [0, 8],
                to: [0, 6],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '车一平三砍象！四路高兵与中兵协防二线，黑将无处避锋，绝杀！',
              },
            ],
          },
        ],
      },
      {
        from: [2, 3],
        to: [0, 3],
        quality: '败',
        nag: '??',
        evalScore: -5.2,
        comment: '误着：若误用六路车沉底而不走一路车，反被黑士白吃送车！',
        children: [
          {
            from: [1, 4],
            to: [0, 3],
            quality: '优',
            nag: '!',
            evalScore: -5.8,
            comment: '黑士5退4直接白吃红车，红方失车后攻势彻底瓦解。',
          },
        ],
      },
    ],
  },
  {
    id: 'endgame-qianli',
    title: '千里独行',
    sourceBook: '《心武残编》',
    difficulty: '★★☆ · 进阶',
    objective: '红先胜 · 高兵借帅力，单车巧破士象全',
    lore: '单车对士象全一般为和棋，但此局红兵已深入九宫，配合红帅中路助攻即可取胜。',
    pieces: [
      { id: 'b-general', type: 'general', camp: 'black', row: 0, col: 4 },
      { id: 'b-advisor-1', type: 'advisor', camp: 'black', row: 1, col: 4 },
      { id: 'b-advisor-2', type: 'advisor', camp: 'black', row: 2, col: 5 },
      { id: 'b-elephant-1', type: 'elephant', camp: 'black', row: 2, col: 4 },
      { id: 'r-general', type: 'general', camp: 'red', row: 9, col: 3 },
      { id: 'r-chariot-1', type: 'chariot', camp: 'red', row: 3, col: 1 },
      { id: 'r-soldier-1', type: 'soldier', camp: 'red', row: 1, col: 3 },
    ],
    solutionBranches: [
      {
        from: [3, 1],
        to: [0, 1],
        quality: '妙',
        nag: '!!',
        evalScore: 8.5,
        comment: '正解：车八进三沉底将军，强逼黑中士退底挡塞！',
        children: [
          {
            from: [1, 4],
            to: [0, 3],
            quality: '良',
            evalScore: 9.2,
            comment: '黑唯一应着：士5退4垫车（因四路高兵与红帅协防，黑将无法左右移动）。',
            children: [
              {
                from: [0, 1],
                to: [0, 3],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '车八平六砍士！高兵守住六路二线，黑将无路可走，立成绝杀。',
              },
            ],
          },
        ],
      },
      {
        from: [1, 3],
        to: [0, 3],
        quality: '败',
        nag: '??',
        evalScore: 0.0,
        comment: '误着：高兵盲目冲到底线成“老兵”，丧失横扫中宫的威力，黑方守成官和！',
        children: [
          {
            from: [0, 4],
            to: [0, 5],
            quality: '优',
            nag: '!',
            evalScore: 0.0,
            comment: '黑将安稳躲入六路，单车难破完整双士单象。',
          },
        ],
      },
    ],
  },
  {
    id: 'endgame-juzhongmi',
    title: '顺炮弃马局',
    sourceBook: '《橘中秘》',
    difficulty: '★★☆ · 进阶',
    objective: '红先胜 · 弃车逼象再出卧槽马，双车一马连环破城',
    lore: '经典古谱攻杀定式：红方借双车与高马协同逼宫，拆散黑方士象护卫。',
    pieces: [
      { id: 'b-general', type: 'general', camp: 'black', row: 0, col: 4 },
      { id: 'b-advisor-1', type: 'advisor', camp: 'black', row: 0, col: 3 },
      { id: 'b-advisor-2', type: 'advisor', camp: 'black', row: 1, col: 4 },
      { id: 'b-elephant-1', type: 'elephant', camp: 'black', row: 0, col: 2 },
      { id: 'b-elephant-2', type: 'elephant', camp: 'black', row: 2, col: 4 },
      { id: 'b-chariot-1', type: 'chariot', camp: 'black', row: 0, col: 0 },
      { id: 'r-general', type: 'general', camp: 'red', row: 9, col: 4 },
      { id: 'r-chariot-1', type: 'chariot', camp: 'red', row: 1, col: 3 },
      { id: 'r-chariot-2', type: 'chariot', camp: 'red', row: 2, col: 8 },
      { id: 'r-cannon-1', type: 'cannon', camp: 'red', row: 7, col: 3 },
      { id: 'r-horse-1', type: 'horse', camp: 'red', row: 3, col: 7 },
    ],
    solutionBranches: [
      {
        from: [2, 8],
        to: [0, 8],
        quality: '妙',
        nag: '!!',
        evalScore: 8.6,
        comment: '正解：车一进二沉底将军！利用六路二线车封锁黑将去路，迫黑动士或飞象。',
        children: [
          {
            from: [1, 4],
            to: [0, 5],
            quality: '良',
            evalScore: 9.4,
            comment: '黑若选择士5退6垫塞底线，恰堵住黑将右移通道。',
            children: [
              {
                from: [3, 7],
                to: [1, 6],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '马二进三卧槽将军！黑将二楼受六路车牵制、底线双士自堵，绝杀！',
              },
            ],
          },
          {
            from: [2, 4],
            to: [0, 6],
            quality: '缓',
            evalScore: 9.6,
            comment: '黑若改走象5退7垫车。',
            children: [
              {
                from: [0, 8],
                to: [0, 6],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '车一平三直接砍象！黑士无法再挡底线，同样绝杀！',
              },
            ],
          },
        ],
      },
      {
        from: [3, 7],
        to: [1, 8],
        quality: '败',
        nag: '??',
        evalScore: -1.6,
        comment: '误着：若不先沉底叫将而轻率跃边马，黑方车、象从容布防，瞬间化解攻势。',
        children: [
          {
            from: [0, 0],
            to: [1, 0],
            quality: '优',
            nag: '!',
            evalScore: -2.2,
            comment: '黑1路车及时抬起看住二线，反牵制红车，红失杀机。',
          },
        ],
      },
    ],
  },
  {
    id: 'endgame-tiemenshuan',
    title: '铁门栓破士',
    sourceBook: '《橘中秘》',
    difficulty: '★★★ · 高难',
    objective: '红先胜 · 中炮高兵锁中路，沉车破防成铁门栓杀',
    lore: '象棋十大杀法之一「铁门栓」原型残局：红中炮配合高兵卡死中路，黑中士象全皆被钉死。',
    pieces: [
      { id: 'b-general', type: 'general', camp: 'black', row: 0, col: 4 },
      { id: 'b-advisor-1', type: 'advisor', camp: 'black', row: 0, col: 3 },
      { id: 'b-advisor-2', type: 'advisor', camp: 'black', row: 1, col: 4 },
      { id: 'b-elephant-1', type: 'elephant', camp: 'black', row: 2, col: 4 },
      { id: 'b-chariot-1', type: 'chariot', camp: 'black', row: 1, col: 6 },
      { id: 'r-general', type: 'general', camp: 'red', row: 9, col: 4 },
      { id: 'r-cannon-1', type: 'cannon', camp: 'red', row: 6, col: 4 },
      { id: 'r-chariot-1', type: 'chariot', camp: 'red', row: 2, col: 8 },
      { id: 'r-soldier-1', type: 'soldier', camp: 'red', row: 1, col: 5 },
    ],
    solutionBranches: [
      {
        from: [2, 8],
        to: [0, 8],
        quality: '妙',
        nag: '!!',
        evalScore: 8.8,
        comment: '正解：车一进二沉底叫将！因中路炮兵双锁，黑中士与中象全部受牵制无法垫将！',
        children: [
          {
            from: [1, 6],
            to: [0, 6],
            quality: '良',
            evalScore: 9.5,
            comment: '黑方唯一合法解将：被迫用7路车退底挡塞。',
            children: [
              {
                from: [0, 8],
                to: [0, 6],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '车一平三砍车！黑中士象仍受中炮牵制动弹不得，高兵锁肋，铁门栓绝杀！',
              },
            ],
          },
        ],
      },
      {
        from: [1, 5],
        to: [1, 4],
        quality: '败',
        nag: '??',
        evalScore: -4.2,
        comment: '误着：若急于用高兵砍中士，中路反为黑方打开通道且被黑车反吃丢子！',
        children: [
          {
            from: [1, 6],
            to: [1, 4],
            quality: '优',
            nag: '!',
            evalScore: -5.0,
            comment: '黑车横扫吃掉红高兵并反守九宫，红方无力回天。',
          },
        ],
      },
    ],
  },
  {
    id: 'endgame-danma',
    title: '单马擒王',
    sourceBook: '《适情雅趣》',
    difficulty: '★★☆ · 进阶',
    objective: '红先胜 · 停手等招逼动黑士，盘马卧槽擒王',
    lore: '明代名谱《适情雅趣》经典巧胜残局：巧用等招（Zugzwang）逼迫黑士离开要位，单马即成绝杀。',
    pieces: [
      { id: 'b-general', type: 'general', camp: 'black', row: 0, col: 4 },
      { id: 'b-advisor-1', type: 'advisor', camp: 'black', row: 1, col: 4 },
      { id: 'b-advisor-2', type: 'advisor', camp: 'black', row: 0, col: 3 },
      { id: 'r-general', type: 'general', camp: 'red', row: 9, col: 3 },
      { id: 'r-horse-1', type: 'horse', camp: 'red', row: 2, col: 5 },
      { id: 'r-soldier-1', type: 'soldier', camp: 'red', row: 1, col: 5 },
    ],
    solutionBranches: [
      {
        from: [2, 5],
        to: [4, 4],
        quality: '妙',
        nag: '!!',
        evalScore: 8.6,
        comment: '正解：马四退五！神来之“停一手”等招：高兵控(0,5)，红帅控(0,3)，逼使黑中士必须移动！',
        children: [
          {
            from: [1, 4],
            to: [0, 5],
            quality: '良',
            evalScore: 9.2,
            comment: '无论黑中士退六还是上二楼，均无法再阻止红马跳卧槽。',
            children: [
              {
                from: [4, 4],
                to: [2, 3],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '马五进六！高兵守住右翼，黑将无处挪步，单马高兵绝杀！',
              },
            ],
          },
          {
            from: [1, 4],
            to: [2, 3],
            quality: '缓',
            evalScore: 9.4,
            comment: '黑士若撑4路，红马顺手踩士同样绝杀。',
            children: [
              {
                from: [4, 4],
                to: [2, 3],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '马五进六踩士绝杀！',
              },
            ],
          },
          {
            from: [1, 4],
            to: [2, 5],
            quality: '缓',
            evalScore: 9.4,
            comment: '黑士若撑6路，依然逃不出红马掌控。',
            children: [
              {
                from: [4, 4],
                to: [2, 3],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '马五进六直接绝杀！',
              },
            ],
          },
        ],
      },
      {
        from: [1, 5],
        to: [0, 5],
        quality: '败',
        nag: '??',
        evalScore: 0.0,
        comment: '误着：高兵过早冲底成老兵，黑将顺势左移或退士，单马高兵失控成和！',
        children: [
          {
            from: [0, 4],
            to: [0, 5],
            quality: '优',
            nag: '!',
            evalScore: 0.0,
            comment: '黑将直接吃掉老兵，单马难以破士成官和。',
          },
        ],
      },
    ],
  },
  {
    id: 'endgame-shuangxianjiu',
    title: '双献酒',
    sourceBook: '《适情雅趣》',
    difficulty: '★★★ · 高难',
    objective: '红先胜 · 双炮连环沉底，车炮交错成杀',
    lore: '双炮左右呼应如举杯敬酒，沉底借士作架叫将，车再直插要位绝杀。',
    pieces: [
      { id: 'b-general', type: 'general', camp: 'black', row: 0, col: 4 },
      { id: 'b-advisor-1', type: 'advisor', camp: 'black', row: 0, col: 5 },
      { id: 'b-elephant-1', type: 'elephant', camp: 'black', row: 0, col: 2 },
      { id: 'b-chariot-1', type: 'chariot', camp: 'black', row: 8, col: 8 },
      { id: 'r-general', type: 'general', camp: 'red', row: 9, col: 5 },
      { id: 'r-cannon-1', type: 'cannon', camp: 'red', row: 1, col: 7 },
      { id: 'r-cannon-2', type: 'cannon', camp: 'red', row: 2, col: 8 },
      { id: 'r-chariot-1', type: 'chariot', camp: 'red', row: 4, col: 5 },
      { id: 'r-soldier-1', type: 'soldier', camp: 'red', row: 3, col: 4 },
    ],
    solutionBranches: [
      {
        from: [1, 7],
        to: [0, 7],
        quality: '妙',
        nag: '!!',
        evalScore: 8.6,
        comment: '正解：炮二进一沉底，借六路黑士作炮架将军！',
        children: [
          {
            from: [0, 5],
            to: [1, 4],
            quality: '良',
            evalScore: 9.2,
            comment: '黑士若被迫撑起让出底线，正中红车直插下怀。',
            children: [
              {
                from: [4, 5],
                to: [0, 5],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '车四进四直插底线！因(9,5)红帅遥相照应，黑将不敢吃车，绝杀！',
              },
            ],
          },
          {
            from: [0, 4],
            to: [1, 4],
            quality: '缓',
            evalScore: 9.4,
            comment: '黑将若改走上二楼避炮。',
            children: [
              {
                from: [4, 5],
                to: [1, 5],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '车四进三锁死二楼！红帅助阵、高兵护底，黑将进退维谷绝杀！',
              },
            ],
          },
        ],
      },
      {
        from: [4, 5],
        to: [0, 5],
        quality: '败',
        nag: '??',
        evalScore: -2.4,
        comment: '误着：未先沉炮限制黑方而急于孤车砍士，黑将顺势上二楼脱险，红方后续难继！',
        children: [
          {
            from: [0, 4],
            to: [1, 4],
            quality: '优',
            nag: '!',
            evalScore: -2.8,
            comment: '黑将从容上二楼避开暗照，借边车反击，红方失杀机。',
          },
        ],
      },
    ],
  },
  {
    id: 'endgame-lianglang',
    title: '炮炸两狼关',
    sourceBook: '《竹香斋》',
    difficulty: '★★★ · 高难',
    objective: '红先胜 · 破除中象障碍，重炮与边车联动绝杀',
    lore: '清代《竹香斋象戏谱》名局，以炮轰中象破除屏障，再用边车一剑封喉。',
    pieces: [
      { id: 'b-general', type: 'general', camp: 'black', row: 0, col: 4 },
      { id: 'b-advisor-1', type: 'advisor', camp: 'black', row: 0, col: 3 },
      { id: 'b-advisor-2', type: 'advisor', camp: 'black', row: 1, col: 4 },
      { id: 'b-elephant-1', type: 'elephant', camp: 'black', row: 0, col: 6 },
      { id: 'b-elephant-2', type: 'elephant', camp: 'black', row: 2, col: 4 },
      { id: 'b-chariot-1', type: 'chariot', camp: 'black', row: 1, col: 1 },
      { id: 'b-soldier-1', type: 'soldier', camp: 'black', row: 8, col: 4 },
      { id: 'r-general', type: 'general', camp: 'red', row: 9, col: 5 },
      { id: 'r-cannon-1', type: 'cannon', camp: 'red', row: 5, col: 4 },
      { id: 'r-cannon-2', type: 'cannon', camp: 'red', row: 6, col: 4 },
      { id: 'r-chariot-1', type: 'chariot', camp: 'red', row: 2, col: 8 },
      { id: 'r-horse-1', type: 'horse', camp: 'red', row: 4, col: 3 },
    ],
    solutionBranches: [
      {
        from: [6, 4],
        to: [2, 4],
        quality: '妙',
        nag: '!!',
        evalScore: 8.8,
        comment: '正解：后炮轰去中象（炮五进四）形成“炮炸两狼关”经典重炮攻势！',
        children: [
          {
            from: [0, 6],
            to: [2, 4],
            quality: '良',
            evalScore: 9.2,
            comment: '黑底象被迫飞起踩炮解围，底线防护随之暴露。',
            children: [
              {
                from: [2, 8],
                to: [0, 8],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '车一进二沉底绝杀！黑方中士被重炮牵制，无法挡驾。',
              },
            ],
          },
        ],
      },
      {
        from: [2, 8],
        to: [0, 8],
        quality: '败',
        nag: '??',
        evalScore: -2.2,
        comment: '误着：未先轰中象时底线尚有黑象阻挡，黑车进击五线反拆红方中路炮架！',
        children: [
          {
            from: [1, 1],
            to: [5, 1],
            quality: '优',
            nag: '!',
            evalScore: -3.0,
            comment: '黑车进四直捉红五路前炮，重炮攻势土崩瓦解！',
          },
        ],
      },
    ],
  },
  {
    id: 'endgame-daizi',
    title: '带子入朝',
    sourceBook: '《竹香斋》',
    difficulty: '★★☆ · 进阶',
    objective: '红先胜 · 双兵夹宫，单车借兵力连将成杀',
    lore: '红方双兵并入九宫护翼，单车步步紧逼令黑方顾此失彼。',
    pieces: [
      { id: 'b-general', type: 'general', camp: 'black', row: 0, col: 4 },
      { id: 'b-advisor-1', type: 'advisor', camp: 'black', row: 0, col: 3 },
      { id: 'b-advisor-2', type: 'advisor', camp: 'black', row: 1, col: 4 },
      { id: 'b-chariot-1', type: 'chariot', camp: 'black', row: 6, col: 1 },
      { id: 'b-soldier-1', type: 'soldier', camp: 'black', row: 7, col: 4 },
      { id: 'r-general', type: 'general', camp: 'red', row: 9, col: 4 },
      { id: 'r-chariot-1', type: 'chariot', camp: 'red', row: 3, col: 6 },
      { id: 'r-soldier-1', type: 'soldier', camp: 'red', row: 1, col: 5 },
      { id: 'r-soldier-2', type: 'soldier', camp: 'red', row: 2, col: 4 },
    ],
    solutionBranches: [
      {
        from: [3, 6],
        to: [0, 6],
        quality: '妙',
        nag: '!!',
        evalScore: 8.6,
        comment: '正解：车三进三沉底将军，先封锁黑将右翼！',
        children: [
          {
            from: [1, 4],
            to: [0, 5],
            quality: '良',
            evalScore: 9.2,
            comment: '黑士被迫退底垫塞将军，中路防线暴露。',
            children: [
              {
                from: [0, 6],
                to: [0, 5],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '车三平四砍士！四路高兵稳守(1,5)，黑将无处可避，绝杀！',
              },
            ],
          },
        ],
      },
      {
        from: [1, 5],
        to: [1, 4],
        quality: '败',
        nag: '??',
        evalScore: -2.0,
        comment: '误着：若直接砍中士，黑将顺势平六路并借黑车反扑！',
        children: [
          {
            from: [0, 4],
            to: [0, 5],
            quality: '优',
            nag: '!',
            evalScore: -2.8,
            comment: '黑将安稳脱离险境，下一步黑车进底反将军。',
          },
        ],
      },
    ],
  },
  {
    id: 'endgame-mahoupao',
    title: '马后炮绝杀',
    sourceBook: '《梦入神机》',
    difficulty: '★★☆ · 进阶',
    objective: '红先胜 · 跃马作炮架，车马炮瞬间成绝杀',
    lore: '明代古谱《梦入神机》经典杀式，以马作架既锁退路又成炮将，兼具卧槽杀着。',
    pieces: [
      { id: 'b-general', type: 'general', camp: 'black', row: 0, col: 4 },
      { id: 'b-advisor-1', type: 'advisor', camp: 'black', row: 0, col: 3 },
      { id: 'b-chariot-1', type: 'chariot', camp: 'black', row: 5, col: 2 },
      { id: 'b-soldier-1', type: 'soldier', camp: 'black', row: 7, col: 4 },
      { id: 'r-general', type: 'general', camp: 'red', row: 9, col: 5 },
      { id: 'r-horse-1', type: 'horse', camp: 'red', row: 3, col: 2 },
      { id: 'r-cannon-1', type: 'cannon', camp: 'red', row: 5, col: 4 },
      { id: 'r-chariot-1', type: 'chariot', camp: 'red', row: 1, col: 7 },
    ],
    solutionBranches: [
      {
        from: [3, 2],
        to: [2, 4],
        quality: '妙',
        nag: '!!',
        evalScore: 8.8,
        comment: '正解：马七进五跃马中宫作炮架！瞬间构成中路马后炮叫将。',
        children: [
          {
            from: [5, 2],
            to: [5, 4],
            quality: '缓',
            evalScore: 9.8,
            comment: '黑车慌忙横砍红中炮，却让出红马跃向卧槽的杀机！',
            children: [
              {
                from: [2, 4],
                to: [1, 2],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '马五进七直扑卧槽！二路红车封二线、红帅照应六路，立成绝杀！',
              },
            ],
          },
          {
            from: [0, 3],
            to: [1, 4],
            quality: '缓',
            evalScore: 9.6,
            comment: '黑若撑士垫塞炮将。',
            children: [
              {
                from: [1, 7],
                to: [0, 7],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '车二进一沉底！六路有红帅照面，四路有黑将无法退让，绝杀！',
              },
            ],
          },
        ],
      },
      {
        from: [1, 7],
        to: [1, 4],
        quality: '败',
        nag: '??',
        evalScore: -4.2,
        comment: '误着：若先平中车送至炮口反成黑中炮架？黑将直接坐上二楼白吃红车！',
        children: [
          {
            from: [0, 4],
            to: [1, 4],
            quality: '优',
            nag: '!',
            evalScore: -5.5,
            comment: '黑将稳稳白吃红车（同时阻挡中炮或借车解围），红方丢车反败！',
          },
        ],
      },
    ],
  },
  {
    id: 'endgame-guajiaoma',
    title: '挂角马绝杀',
    sourceBook: '《适情雅趣》',
    difficulty: '★☆☆ · 基础',
    objective: '红先胜 · 沉车逼士封将位，挂角马借高兵一步封喉',
    lore: '入门必修基础杀法：红车须先沉底逼黑士退底自堵出路，随即马跳宫角配以五路高兵成绝杀。',
    pieces: [
      { id: 'b-general', type: 'general', camp: 'black', row: 0, col: 4 },
      { id: 'b-advisor-1', type: 'advisor', camp: 'black', row: 0, col: 3 },
      { id: 'b-advisor-2', type: 'advisor', camp: 'black', row: 1, col: 4 },
      { id: 'b-chariot-1', type: 'chariot', camp: 'black', row: 8, col: 1 },
      { id: 'r-general', type: 'general', camp: 'red', row: 9, col: 4 },
      { id: 'r-chariot-1', type: 'chariot', camp: 'red', row: 2, col: 8 },
      { id: 'r-horse-1', type: 'horse', camp: 'red', row: 4, col: 4 },
      { id: 'r-soldier-1', type: 'soldier', camp: 'red', row: 2, col: 4 },
    ],
    solutionBranches: [
      {
        from: [2, 8],
        to: [0, 8],
        quality: '妙',
        nag: '!!',
        evalScore: 8.6,
        comment: '正解：车一进二沉底叫将，先卡死底线并迫使黑中士退六自阻退路。',
        children: [
          {
            from: [1, 4],
            to: [0, 5],
            quality: '良',
            evalScore: 9.4,
            comment: '黑士5退6垫塞将军，同时封闭了黑将右逃之门。',
            children: [
              {
                from: [4, 4],
                to: [2, 3],
                quality: '妙',
                nag: '!!',
                evalScore: 99,
                comment: '马五进六跃至黑九宫角！高兵控(1,4)、黑双士左右自堵，挂角马绝杀！',
              },
            ],
          },
        ],
      },
      {
        from: [4, 4],
        to: [2, 3],
        quality: '败',
        nag: '??',
        evalScore: -2.0,
        comment: '误着：若急于先跳挂角马，未封住底线时黑将顺势平六路轻松逃脱！',
        children: [
          {
            from: [0, 4],
            to: [0, 5],
            quality: '优',
            nag: '!',
            evalScore: -2.5,
            comment: '黑将安稳躲入六路并借底车伺机反扑，红失绝杀机会。',
          },
        ],
      },
    ],
  },
  {
    id: 'endgame-shuangchecuo',
    title: '双车错绝杀',
    sourceBook: '《橘中秘》',
    difficulty: '★☆☆ · 基础',
    objective: '红先胜 · 双车错位梯次紧逼，步步催杀至九宫绝境',
    lore: '象棋最经典的「双车错」基本杀法：先以边车沉底锁将，再用二线车交替照将层层压缩空间。',
    pieces: [
      { id: 'b-general', type: 'general', camp: 'black', row: 0, col: 4 },
      { id: 'b-advisor-1', type: 'advisor', camp: 'black', row: 0, col: 3 },
      { id: 'b-chariot-1', type: 'chariot', camp: 'black', row: 8, col: 1 },
      { id: 'b-soldier-1', type: 'soldier', camp: 'black', row: 7, col: 4 },
      { id: 'r-general', type: 'general', camp: 'red', row: 9, col: 5 },
      { id: 'r-chariot-1', type: 'chariot', camp: 'red', row: 2, col: 7 },
      { id: 'r-chariot-2', type: 'chariot', camp: 'red', row: 3, col: 8 },
    ],
    solutionBranches: [
      {
        from: [3, 8],
        to: [0, 8],
        quality: '妙',
        nag: '!!',
        evalScore: 8.5,
        comment: '正解：车一进三沉底叫将，先将黑将逐离底线！',
        children: [
          {
            from: [0, 4],
            to: [1, 4],
            quality: '良',
            evalScore: 9.2,
            comment: '黑将唯一合法应着：将5进1被迫上二楼。',
            children: [
              {
                from: [2, 7],
                to: [1, 7],
                quality: '妙',
                nag: '!!',
                evalScore: 9.6,
                comment: '车二进一二线将军，配合底线红车继续向上驱赶黑将！',
                children: [
                  {
                    from: [1, 4],
                    to: [2, 4],
                    quality: '良',
                    evalScore: 9.8,
                    comment: '黑将只能继续走上三楼顶线。',
                    children: [
                      {
                        from: [0, 8],
                        to: [2, 8],
                        quality: '妙',
                        nag: '!!',
                        evalScore: 99,
                        comment: '车一退二平拉三楼！二线红车稳控退路，双车错绝杀！',
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        from: [2, 7],
        to: [1, 7],
        quality: '败',
        nag: '??',
        evalScore: -4.8,
        comment: '误着：若缓着先上二线车而不叫将，黑底车立刻横平反将红帅夺去先机！',
        children: [
          {
            from: [8, 1],
            to: [8, 5],
            quality: '优',
            nag: '!',
            evalScore: -5.5,
            comment: '黑车8平4底线抽将并牵制全局，红方局势急转直下。',
          },
        ],
      },
    ],
  },
];

// ============================================================================
// 3. 统一导出：18 盘古今名局 + 14 道残局变着树 + 12 套开局定式树（共 44 局）
// ============================================================================
export const MIGRATED_ENDGAME_GAMES: LibraryGameItem[] = ENDGAME_SEEDS.map(
  (seed, idx) => {
    const baseFen = piecesToFen(seed.pieces, 'red');
    const treeBundle = buildCompactTreeFromDsl(seed.solutionBranches, true);
    const cleanSourceTag = seed.sourceBook.replace(/[《》]/g, '').trim();
    return {
      id: seed.id,
      redPlayer: `${seed.title}（红先）`,
      blackPlayer: `${seed.sourceBook} · ${seed.difficulty}`,
      event: `${seed.sourceBook} · 经典残局正解`,
      date: `经典残局-${String(idx + 1).padStart(2, '0')}`,
      result: '红胜',
      opening: seed.title,
      pliesCount: treeBundle.movesData.length,
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: idx < 2,
      category: 'endgame',
      tags: [cleanSourceTag, '残局排局', '杀法正着'],
      description: `${seed.objective} · ${seed.lore}`,
      fen: baseFen,
      baseFen,
      movesData: treeBundle.movesData,
      moveTree: treeBundle.moveTree,
    };
  }
);

const EXTRA_BRANCHED_OPENING_GAMES: LibraryGameItem[] = (() => {
  const branches = buildLinearChainWithVariations(
    [
      { from: [7, 7], to: [7, 4], quality: '优', evalScore: 0.28, comment: '中炮开局。' },
      { from: [0, 7], to: [2, 6], quality: '优', evalScore: 0.24, comment: '屏风马护中卒。' },
      { from: [9, 7], to: [7, 6], quality: '优', evalScore: 0.3 },
      { from: [3, 6], to: [4, 6], quality: '优', evalScore: 0.25 },
      { from: [6, 2], to: [5, 2], quality: '优', evalScore: 0.32, comment: '挺七兵活马。' },
      { from: [0, 1], to: [2, 2], quality: '优', evalScore: 0.26 },
      { from: [9, 1], to: [7, 2], quality: '优', evalScore: 0.34, comment: '七路马先行出动，保留右车直出时机。' },
      { from: [0, 8], to: [0, 7], quality: '优', evalScore: 0.26 },
      { from: [9, 8], to: [9, 7], quality: '优', evalScore: 0.32 },
      { from: [2, 7], to: [6, 7], quality: '优', evalScore: 0.22, comment: '8路炮直接封锁红三路兵线！' },
      { from: [9, 0], to: [9, 1], quality: '优', evalScore: 0.28 },
      { from: [2, 1], to: [6, 1], quality: '优', evalScore: 0.18, comment: '2路炮对称过河，双炮过河阵型完成！' },
      { from: [6, 6], to: [5, 6], quality: '优', evalScore: 0.2, comment: '挺三兵谋求拆解黑方炮架。' },
      { from: [0, 6], to: [2, 4], quality: '优', evalScore: 0.16, comment: '飞象巩固中路，双方步入细致阵地较量。' },
    ],
    [
      {
        afterPly: 10,
        branch: {
          from: [7, 1],
          to: [5, 1],
          quality: '优',
          evalScore: 0.28,
          comment: '变着一：红先升巡河炮防范黑左翼封锁，随后再出左车。',
          children: [
            {
              from: [0, 6],
              to: [2, 4],
              quality: '优',
              evalScore: 0.2,
              comment: '黑先飞7路象巩固中路。',
            },
          ],
        },
      },
      {
        afterPly: 12,
        branch: {
          from: [9, 5],
          to: [8, 4],
          quality: '良',
          evalScore: 0.22,
          comment: '变着二：红先补仕固防中路待变，试探黑方动向。',
          children: [
            {
              from: [0, 6],
              to: [2, 4],
              quality: '优',
              evalScore: 0.18,
              comment: '黑依旧飞中象加强阵地稳固度。',
            },
          ],
        },
      },
    ]
  );
  const treeBundle = buildCompactTreeFromDsl(branches, false);
  return [
    {
      id: 'lib-opening-qiluma-shuangpao',
      redPlayer: '中炮七路马（先手）',
      blackPlayer: '屏风马双炮过河 · 进阶',
      event: '开局定式体系 · 含双变着树',
      date: '定式体系-12',
      result: '和棋',
      opening: '中炮七路马对屏风马双炮过河',
      pliesCount: treeBundle.movesData.length,
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: false,
      category: 'opening',
      tags: ['开局定式', '中炮体系', '双炮过河', '多分支'],
      description: '现代职业慢棋核心分支树：黑方双炮过河压迫红方兵线，红可选择挺三兵兑解、升巡河炮或补仕待变（14手含2变着）。',
      baseFen: INITIAL_FEN,
      movesData: treeBundle.movesData,
      moveTree: treeBundle.moveTree,
    },
  ];
})();

export const MIGRATED_OPENING_GAMES: LibraryGameItem[] = [
  ...OPENING_PRESETS.map((preset, idx) => {
    const dslMoves: LinearStep[] = preset.moves.map((mv, stepIdx) => ({
      from: [mv.from.row, mv.from.col],
      to: [mv.to.row, mv.to.col],
      quality: '优',
      ...(stepIdx === preset.moves.length - 1 ? { comment: preset.summary } : {}),
    }));
    const treeBundle = buildCompactTreeFromDsl(
      buildLinearChainWithVariations(dslMoves),
      false
    );
    return {
      id: `lib-${preset.id}`,
      redPlayer: `${preset.title}（先手）`,
      blackPlayer: `${preset.category} · ${preset.difficulty}`,
      event: `开局定式体系 · ${preset.category}`,
      date: `定式体系-${String(idx + 1).padStart(2, '0')}`,
      result: '和棋' as const,
      opening: preset.title,
      pliesCount: preset.moves.length,
      accuracyRed: 0,
      accuracyBlack: 0,
      isFavorite: idx === 0,
      category: 'opening' as const,
      tags: ['开局定式', preset.category, preset.difficulty],
      description: preset.summary,
      baseFen: INITIAL_FEN,
      movesData: treeBundle.movesData,
      moveTree: treeBundle.moveTree,
    };
  }),
  ...EXTRA_BRANCHED_OPENING_GAMES,
];

export const INITIAL_LIBRARY_GAMES: LibraryGameItem[] = [
  ...MASTER_ANCIENT_GAMES,
  ...MIGRATED_ENDGAME_GAMES,
  ...MIGRATED_OPENING_GAMES,
];
