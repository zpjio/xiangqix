export type Camp = 'red' | 'black';

export type PieceType =
  | 'general'   // 帅 / 将
  | 'advisor'   // 仕 / 士
  | 'elephant'  // 相 / 象
  | 'horse'     // 傌 / 馬
  | 'chariot'   // 俥 / 車
  | 'cannon'    // 炮 / 砲
  | 'soldier';  // 兵 / 卒

export interface Piece {
  id: string;
  type: PieceType;
  camp: Camp;
  row: number; // 0..9 (0 top/Black, 9 bottom/Red)
  col: number; // 0..8
}

export interface Position {
  row: number;
  col: number;
}

/** Engine game-review quality labels (docs/game-review.md). */
export type MoveQuality = '优' | '良' | '中' | '差' | '错';

export interface MoveRecord {
  ply: number;
  piece: Piece;
  from: Position;
  to: Position;
  captured?: Piece;
  notation: string; // 如 "炮二平五"
  /** Red-advantage pawns from engine review (or live analysis); unset until scored. */
  evalScore?: number;
  mateIn?: number; // 如 +3 表示红杀3
  quality?: MoveQuality;
  bestAlternative?: string; // 若为差/错着，记录引擎推荐正着
  bestFrom?: Position;
  bestTo?: Position;
  comment?: string;
  piecesSnapshot: Piece[];
}

export type BoardTheme = 'xuan-rosewood' | 'imperial-lacquer' | 'song-celadon';
export type PieceCraftStyle = 'boxwood-ebony' | 'ebony-gilt' | 'mutton-jade';
export type FontScheme = 'kaiti-serif' | 'calligraphy-brush' | 'seal-script';
export type AppTheme = 'dark' | 'light';
export type FontScale = 'standard' | 'large' | 'xlarge';

export interface ImpactEffect {
  id: number;
  row: number;
  col: number;
  camp: Camp;
  isCapture: boolean;
}

export interface MultiPVArrow {
  rank: number; // 1 = 主变, 2..3 = 次变
  from: Position;
  to: Position;
  scoreText: string;
  notation: string;
  isThreat?: boolean; // 对手威胁雷达虚线箭头
  isGhostPreview?: boolean; // 鼠标悬停幽灵预览箭头
}

export interface MultiPVLine {
  multipv: number;
  depth: number;
  scoreCp: number;
  mate?: number;
  nps: number; // kN/s
  hashfull: number; // ‰
  pvMoves: string[];
  firstMove: {
    from: Position;
    to: Position;
    notation: string;
  };
  summaryText: string;
}

// 四大纯粹工作空间 (Top Bar 导航)
export type WorkspaceMode =
  | 'study'      // 研习复盘（双栏棋谱 + 无感内联分支 + 整局复盘报告）
  | 'challenge'  // 古谱闯关（传世残局杀局挑战 + 锦囊提示）
  | 'play'       // 人机对弈（支持传统让子：平先 / 让先 / 让左马 / 让双马）
  | 'setup';     // 残局布阵（自由摆子与 FEN 工坊）

export type HandicapType = 'even' | 'move-first' | 'left-horse' | 'two-horses';
export type EngineSkillTier = 'scholar' | 'strategist' | 'grandmaster' | 'deity';
export type EngineInstallStatus = 'missing' | 'installing' | 'ready';

export type ActiveModalId =
  | null
  | 'command-palette'
  | 'library'
  | 'fen-pgn'
  | 'connect'
  | 'game-info'
  | 'settings';

export type ExternalPlatformId = 'tiantian' | 'jj' | 'emulator';

export interface ExternalConnectState {
  connected: boolean;
  platform: ExternalPlatformId;
  platformLabel: string;
  autoAnalyze: boolean;
}

export interface GameMetadata {
  redPlayer: string;
  blackPlayer: string;
  event: string;
  date: string;
  result: '红胜' | '黑胜' | '和棋' | '进行中';
  site: string;
  opening: string;
  isFavorite: boolean;
}

export interface ClassicalChallengeItem {
  id: string;
  title: string;
  sourceBook: string;
  difficulty: '★★☆ · 进阶' | '★★★ · 高难' | '★★★★ · 绝杀';
  objective: string;
  lore: string;
  initialTurn: Camp;
  pieces: () => Piece[];
  hintMove: {
    from: Position;
    to: Position;
    notation: string;
    explanation: string;
  };
}

export interface LibraryGameItem {
  id: string;
  redPlayer: string;
  blackPlayer: string;
  event: string;
  date: string;
  result: '红胜' | '黑胜' | '和棋';
  opening: string;
  pliesCount: number;
  accuracyRed: number;
  accuracyBlack: number;
  isFavorite: boolean;
  category: 'master' | 'ancient' | 'recent';
  fen?: string;
}
