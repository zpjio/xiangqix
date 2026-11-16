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
  piecesSnapshot: Piece[];
}

export type BoardTheme = 'xuan-rosewood' | 'imperial-lacquer' | 'song-celadon';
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
  isGhostPreview?: boolean;
  isSecondaryEngine?: boolean;
  isConsensus?: boolean;
}

export interface MultiPVLine {
  multipv: number;
  depth: number;
  /** UCI seldepth for the same search, when the engine reports it. */
  selDepth?: number;
  scoreCp: number;
  mate?: number;
  nps: number; // kN/s
  nodes?: number;
  /** UCI time (ms) attached to the info line, when reported. */
  timeMs?: number;
  hashfull: number; // ‰
  pvMoves: string[];
  firstMove: {
    from: Position;
    to: Position;
    notation: string;
  };
  summaryText: string;
}

export type EngineSearchMode = 'depth' | 'movetime' | 'infinite';

export type WorkspaceMode =
  | 'study'
  | 'opening'
  | 'challenge'
  | 'play'
  | 'setup';

export type HandicapType = 'even' | 'move-first' | 'left-horse' | 'two-horses';
export type PlayOpponentMode = 'ai' | 'local-pvp';
export type EngineSkillTier = 'scholar' | 'strategist' | 'grandmaster' | 'deity';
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
}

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
  bookSeries: string;
  difficulty: '★★☆ · 进阶' | '★★★ · 高难' | '★★★★ · 绝杀';
  expectedPlies: number;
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
  result: '红胜' | '黑胜' | '和棋' | '进行中';
  opening: string;
  pliesCount: number;
  accuracyRed: number;
  accuracyBlack: number;
  isFavorite: boolean;
  category: 'master' | 'ancient' | 'user' | 'recent';
  fen?: string;
  baseFen?: string;
  movesData?: CompactLibraryMove[];
}

export interface CompactLibraryMove {
  from: Position;
  to: Position;
  evalScore?: number;
  quality?: MoveQuality;
  nag?: MoveNag;
  comment?: string;
}

export type FileImportFormat = 'pgn' | 'fen' | 'xqf' | 'json-backup';

/** Parse result from a local 棋谱 file (PGN / FEN / 明文 XQF). */
export interface ParsedImportSession {
  format: Exclude<FileImportFormat, 'json-backup'>;
  fileName: string;
  basePieces: Piece[];
  baseTurn: Camp;
  moves: MoveRecord[];
  finalPieces: Piece[];
  finalTurn: Camp;
  metadata: Partial<GameMetadata>;
  warning?: string;
}

export interface LibraryBackupBundle {
  schemaVersion: 1;
  app: 'xiangqix';
  exportedAt: string;
  games: LibraryGameItem[];
}

export type LibraryBackupImportStrategy = 'merge' | 'replace';

export type OpeningBookCategory =
  | '初始布局'
  | '中炮体系'
  | '仙人指路'
  | '飞相局'
  | '起马局';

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

export interface OpeningPresetLine {
  id: string;
  title: string;
  category: OpeningBookCategory;
  matchKeyword: string;
  difficulty: '基础' | '进阶' | '经典';
  summary: string;
  moves: { from: Position; to: Position }[];
}

export type OpeningPanelSubMode = 'explorer' | 'drill';
export type OpeningDrillStatus = 'idle' | 'drilling' | 'mistake' | 'completed';

export interface OpeningDrillProgress {
  bestAccuracyPct: number;
  completedCount: number;
  lastPracticedAt: string;
}

export interface OpeningDrillRuntime {
  presetId: string;
  playerCamp: Camp;
  stepIndex: number;
  attempts: number;
  mistakes: number;
  status: OpeningDrillStatus;
  feedback: string | null;
}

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
