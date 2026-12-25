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

/** Engine game-review quality labels. Best move is 妙; loss bands follow docs/game-review.md. */
export type MoveQuality = '妙' | '优' | '良' | '缓' | '败';

export type MoveNag = '!!' | '!' | '!?' | '?!' | '?' | '??';

export interface MoveRecord {
  ply: number;
  piece: Piece;
  from: Position;
  to: Position;
  captured?: Piece;
  notation: string; // 如 "炮二平五"
  /** Red-advantage pawns from a real engine review; unset until scored. */
  evalScore?: number;
  mateIn?: number; // 如 +3 表示红杀3
  quality?: MoveQuality;
  nag?: MoveNag; // 棋评符号 (!!, !, !?, ?!, ?, ??)
  bestAlternative?: string;
  bestFrom?: Position;
  bestTo?: Position;
  comment?: string;
  /** Structured tactical motifs identified by in-process explainable move review. */
  motifs?: Array<{ code: string; labelZh: string; detailZh: string; severity: number }>;
  annotations?: BoardAnnotationSnapshot; // 随步保存的棋盘画线与标点标注
  inCheck?: boolean; // 走后是否造成对方受将（用于 O(1) 和棋/长将计算）
  piecesSnapshot: Piece[];
}

export interface MoveTreeNode {
  id: string;
  parentId: string | null;
  ply: number; // 0 for root, 1..N for moves
  move: MoveRecord | null; // null only on root
  childrenIds: string[]; // childrenIds[0] is primary continuation, childrenIds[1..] are sibling variations
  comment?: string; // 根节点（第 0 手开局/残局总评）文字批注
  annotations?: BoardAnnotationSnapshot; // 节点级棋盘标注（含 root 第 0 手初始盘面标注）
}

export interface MoveTreeState {
  rootId: string;
  nodes: Record<string, MoveTreeNode>;
  activeNodeId: string;
}

export interface CompactMoveTreeNode {
  id: string;
  parentId: string;
  ply: number;
  from: Position;
  to: Position;
  notation?: string;
  evalScore?: number;
  mateIn?: number;
  quality?: MoveQuality;
  nag?: MoveNag;
  bestAlternative?: string;
  bestFrom?: Position;
  bestTo?: Position;
  comment?: string;
  motifs?: MoveRecord['motifs'];
  annotations?: BoardAnnotationSnapshot;
  childrenIds: string[];
}

export interface CompactMoveTree {
  rootId: string;
  rootChildrenIds: string[];
  rootComment?: string;
  rootAnnotations?: BoardAnnotationSnapshot;
  nodes: Record<string, CompactMoveTreeNode>;
  activeNodeId?: string;
}

export interface SiblingVariationOption {
  nodeId: string;
  index: number;
  label: string; // 如 "主变" / "A变" / "B变"
  ply: number;
  turn: Camp;
  notation: string;
  nag?: MoveNag;
  hasComment: boolean;
  hasAnnotations: boolean;
  isCurrent: boolean;
  isMainChild: boolean;
}

/** 捆绑雅集套系 id（棋盘 + 棋子同调）；与 craft XiangqiThemeId 对齐 */
export type BoardTheme = 'xuan-rosewood' | 'imperial-lacquer' | 'song-celadon';
export type XiangqiThemeId = BoardTheme;
/** 套系内部派生的棋子工艺；不再作为独立用户偏好 */
export type PieceCraftStyle = 'boxwood-ebony' | 'ebony-gilt' | 'mutton-jade';
export type FontScheme = 'kaiti-serif' | 'calligraphy-brush' | 'seal-script';
export type AppTheme = 'dark' | 'light' | 'eyecare';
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
  isSecondaryEngine?: boolean; // 双擎对比模式下副引擎天青蓝箭头
  isConsensus?: boolean; // 双擎首推一致时的共识合并箭头
}

export interface MultiPVLine {
  multipv: number;
  depth: number;
  /** UCI seldepth for the same search, when the engine reports it. */
  selDepth?: number;
  /** Red-advantage evaluation in pawns (`rawCp / 100` from Red's perspective; legacy property name kept for compatibility). */
  scoreCp: number;
  mate?: number;
  /** Red-centric score bound when the engine reported a UCI lowerbound/upperbound. */
  bound?: 'lowerbound' | 'upperbound';
  nps: number; // kN/s
  nodes?: number;
  /** UCI time (ms) attached to the info line, when reported. */
  timeMs?: number;
  hashfull: number; // ‰
  pvMoves: string[];
  pvSteps?: {
    from: Position;
    to: Position;
    notation: string;
  }[];
  firstMove: {
    from: Position;
    to: Position;
    notation: string;
  };
  summaryText: string;
}

export type EngineSearchMode = 'depth' | 'movetime' | 'infinite' | 'budget';

/** Study sync-analysis intensity while Link Observe mode is active. */
export type SyncStudyStrength = 'off' | 'fast' | 'standard' | 'deep';

/** Study-analysis depth cap. `null` means keep searching. */
export type DepthCeiling = 18 | 24 | 30 | null;

// 三大桌面工作空间 (Top Bar 导航：拆棋复盘 · 实战对弈 · 局面编辑)
export type WorkspaceMode =
  | 'study'      // 拆棋复盘（双栏棋谱 + 分支图谱 + 定式参考 + 残局推演 + 讲棋防剧透遮罩）
  | 'play'       // 实战对弈（支持人机/本地双人、传统让子与棋钟）
  | 'setup';     // 局面编辑（自由摆子、镜像翻转与 FEN 校验）

export type HandicapType = 'even' | 'move-first' | 'left-horse' | 'two-horses';
export type PlayOpponentMode = 'ai' | 'local-pvp';
export type EngineSkillTier =
  | 'scholar'
  | 'novice'
  | 'strategist'
  | 'advanced'
  | 'grandmaster'
  | 'deity';
export type EngineInstallStatus = 'missing' | 'installing' | 'ready';
export type EngineProtocol = 'UCI' | 'UCCI';

export interface EngineProfile {
  id: string;
  name: string;
  shortName: string;
  version: string;
  protocol: EngineProtocol;
  styleLabel: string;
  nnueFile: string;
  sizeMb: number;
  status: EngineInstallStatus;
  installProgress: number;
  isBuiltin?: boolean;
}

export type ActiveModalId =
  | null
  | 'command-palette'
  | 'library'
  | 'fen-pgn'
  | 'link'
  | 'game-info'
  | 'account'
  | 'inbox'
  | 'help'
  | 'settings';

export type HelpManualTab =
  | 'quickstart'
  | 'study-play'
  | 'library-link'
  | 'faq'
  | 'shortcuts'
  | 'about';

export type SettingsTabId = 'engine' | 'ai-coach' | 'appearance';

export type StudyRightTab = 'moves' | 'review' | 'opening' | 'coach';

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

export interface CompactLibraryMove {
  from: Position;
  to: Position;
  evalScore?: number;
  mateIn?: number;
  quality?: MoveQuality;
  nag?: MoveNag;
  comment?: string;
  motifs?: MoveRecord['motifs'];
  annotations?: BoardAnnotationSnapshot;
}

export type SyncStatus = 'local-only' | 'pending-push' | 'synced';

export interface LibraryFolder {
  id: string;
  name: string;
  kind: 'system' | 'custom';
  parentId?: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
  syncStatus?: SyncStatus;
}

export interface LibraryGameItem {
  id: string;
  redPlayer: string;
  blackPlayer: string;
  event: string;
  date: string;
  result: '红胜' | '黑胜' | '和棋' | '进行中';
  opening: string;
  pliesCount: number;
  accuracyRed: number;
  accuracyBlack: number;
  isFavorite: boolean;
  category: 'master' | 'ancient' | 'endgame' | 'opening' | 'user' | 'recent';
  description?: string;
  fen?: string;
  baseFen?: string;
  movesData?: CompactLibraryMove[];
  moveTree?: CompactMoveTree;
  // P1 SQLite & Metadata
  folderIds?: string[];
  tags?: string[];
  fingerprint?: string;
  materialSignature?: string;
  updatedAt?: string;
  deletedAt?: string | null;
  syncStatus?: SyncStatus;
  reviewJson?: string;
  uuid?: string;
  revision?: number;
}

export interface MistakeCardItem {
  id: string;
  sourceGameId?: string | null;
  sourceLabel: string;
  fen: string;
  wrongMove: {
    from: Position;
    to: Position;
    notation: string;
  };
  bestMove: {
    from: Position;
    to: Position;
    notation: string;
  };
  quality: '缓' | '败';
  scoreDrop: number;
  openingTag: string;
  comment?: string;
  reviewCount: number;
  mastered: boolean;
  lastReviewedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
  syncStatus?: SyncStatus;
}

export interface MistakeDrillState {
  active: boolean;
  queueIds: string[];
  currentIndex: number;
  hintRevealed: boolean;
  lastAttemptStatus: 'idle' | 'correct' | 'wrong';
  lastAttemptFeedback: string | null;
  solvedInSession: number;
}

export interface BatchImportOutcome {
  addedGames: LibraryGameItem[];
  addedCount: number;
  skippedDuplicateCount: number;
  failedFiles: { fileName: string; reason: string }[];
}

export type FileImportFormat = 'pgn' | 'fen' | 'xqf' | 'json-backup';

/** Parse result from a local 棋谱 file (PGN / FEN / 明文 XQF). */
export interface ParsedImportSession {
  format: Exclude<FileImportFormat, 'json-backup'>;
  fileName: string;
  basePieces: Piece[];
  baseTurn: Camp;
  moves: MoveRecord[];
  moveTree?: CompactMoveTree;
  finalPieces: Piece[];
  finalTurn: Camp;
  metadata: Partial<GameMetadata>;
  warning?: string;
}

export interface LibraryBackupBundle {
  schemaVersion: 1 | 2;
  app: 'xiangqix';
  exportedAt: string;
  games: LibraryGameItem[];
  folders?: LibraryFolder[];
  mistakeCards?: MistakeCardItem[];
}

export type LibraryBackupImportStrategy = 'merge' | 'replace';

export type OpeningBookCategory =
  | '初始布局'
  | '中炮体系'
  | '仙人指路'
  | '飞相局'
  | '起马局'
  | '过宫炮'
  | '士角炮';

export interface OpeningMoveStat {
  from: Position;
  to: Position;
  notation: string;
  frequencyPct: number;
  redWinPct: number;
  drawPct: number;
  blackWinPct: number;
  targetOpeningName: string;
  badge?: '主流' | '稳健' | '激烈' | '陷阱' | '古谱';
  /** 仅真实云库等只返回局面分时使用 */
  cloudScore?: number;
  hasRealWinrate?: boolean;
}

export interface OpeningBookNode {
  positionKey: string;
  openingName: string;
  category: OpeningBookCategory;
  matchKeyword: string;
  plyDepth: number;
  totalGames: number;
  comment: string;
  nextMoves: OpeningMoveStat[];
}

export interface OpeningBookLookupResult {
  node: OpeningBookNode;
  isMirrored: boolean;
}

export interface PositionSearchHit {
  gameId: string;
  game: LibraryGameItem;
  matchedPly: number;
  matchedNodeId: string;
  isMirrored: boolean;
  nextMoveNotation?: string;
  contextSnippet: string;
}

export interface OpeningPresetLine {
  id: string;
  title: string;
  category: OpeningBookCategory;
  matchKeyword: string;
  difficulty: '基础' | '进阶' | '经典';
  summary: string;
  moves: { from: Position; to: Position }[];
}

export type MaterialFilterId =
  | 'all'
  | 'chariot-horse-cannon'
  | 'chariot-horse'
  | 'chariot-cannon'
  | 'single-chariot'
  | 'horse-cannon'
  | 'pawn-endgame'
  | 'symmetric-full';

export interface MaterialFilterSpec {
  id: MaterialFilterId;
  label: string;
  description: string;
}

export type OpeningSourceMode = 'builtin' | 'personal' | 'external' | 'cloud';

export type ExternalBookFormat = 'bin' | 'obk';

export interface ExternalBookMoveEntry {
  from: Position;
  to: Position;
  altFrom?: Position;
  altTo?: Position;
  weight: number;
  winPct?: number;
  drawPct?: number;
  lossPct?: number;
  note?: string;
}

export interface ExternalOpeningBookDataset {
  id: string;
  fileName: string;
  format: ExternalBookFormat;
  fileSizeBytes: number;
  entryCount: number;
  positionCount: number;
  loadedAt: string;
  entriesByHash: Record<string, ExternalBookMoveEntry[]>;
  summaryNote: string;
}

export type CloudBookStatus = 'disabled' | 'idle' | 'loading' | 'ready' | 'empty' | 'error';

export interface CheckSealEffect {
  id: number;
  camp: Camp;
}

export interface CheckAttackLine {
  from: Position;
  to: Position;
}

export type GameTerminalKind =
  | 'checkmate'
  | 'stalemate'
  | 'draw-60moves'
  | 'draw-repetition'
  | 'draw-agreement'
  | 'draw-insufficient'
  | 'perpetual-check'
  | 'resign'
  | 'timeout';

export interface GameTerminalState {
  kind: GameTerminalKind;
  winner?: Camp;
  loser?: Camp;
  reasonText?: string;
}

export interface DrawRuleStatus {
  halfmoveNoCapture: number;
  noCaptureRounds: number;
  repetitionCount: number;
  canClaim60MoveDraw: boolean;
  canClaimRepetitionDraw: boolean;
  perpetualCheckCamp: Camp | null;
  canClaimInsufficientDraw: boolean;
}

export interface SetupValidationResult {
  isValid: boolean;
  reason: string | null;
  hasBothGenerals: boolean;
  generalsFacing: boolean;
  inactiveCampInCheck: Camp | null;
}

export interface MaterialAdvantagePiece {
  type: PieceType;
  count: number;
}

export type BoardAnnotationColor = 'gold' | 'jade' | 'crimson' | 'azure';

export interface BoardUserArrow {
  id: string;
  from: Position;
  to: Position;
  color: BoardAnnotationColor;
}

export interface BoardUserCircle {
  id: string;
  pos: Position;
  color: BoardAnnotationColor;
}

export interface BoardAnnotationSnapshot {
  arrows: BoardUserArrow[];
  circles: BoardUserCircle[];
}

export type ChessClockPresetId = 'none' | 'blitz-5-3' | 'rapid-10-5' | 'classical-20-10';

export interface ChessClockPreset {
  id: ChessClockPresetId;
  label: string;
  shortLabel: string;
  initialMs: number;
  incrementMs: number;
}
