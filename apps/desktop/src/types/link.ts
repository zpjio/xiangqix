export type LinkMode = 'observe' | 'assist' | 'auto_play';
export type StylePreset = 'fast' | 'balanced' | 'calm';
export type RecognitionMode = 'auto' | 'template_only' | 'ai_enhanced';
export type MoveGesture = 'click' | 'drag';
export type Orientation = 'red_bottom' | 'black_bottom';
export type OrientationMode = 'auto' | Orientation;
export type OurSideChoice = 'auto' | 'red' | 'black';
export type SessionState =
  | 'idle'
  | 'acquiring'
  | 'calibrating'
  | 'syncing'
  | 'tracking'
  | 'reacquiring'
  | 'game_over'
  | 'paused';
export type TurnPhase =
  | 'opponent_turn'
  | 'our_turn'
  | 'deciding'
  | 'pacing'
  | 'acting'
  | 'verifying';
export type DecisionSource = 'local_book' | 'cloud_book' | 'engine' | 'ponder_hit';
export type PermissionState = 'granted' | 'denied' | 'not_required';

export type AutoPlayRiskAck =
  | { status: 'none' }
  | { status: 'accepted'; version: number; accepted_at_unix_ms: number };

export type SelectionPolicy =
  | 'best'
  | { weighted_random: { top_k: number; temperature: number } };

export interface TimeControlConfig {
  baseMs: number;
  incrementMs: number;
  perMoveMs: number | null;
  byoyomiMs: number | null;
}

export interface AdvancedLinkConfig {
  timeControl: TimeControlConfig;
  useCloudBook: boolean;
  cloudBookEndpoint: string | null;
  cloudTimeoutMs: number;
  bookMaxPly: number;
  bookPolicy: SelectionPolicy;
  bookScoreDropLimitCp: number;
  enablePonder: boolean;
  emergencyHotkey: string;
  moveGesture: MoveGesture;
  restoreCursor: boolean;
  animationWaitMs: number;
  debounceFrames: number;
  mintimeMs: number;
  modelMirrorUrl: string | null;
  activeModelId: string | null;
  exportDatasetOptIn: boolean;
  autoContinueNewGame: boolean;
}

export interface LinkConfig {
  schemaVersion: number;
  brand: string;
  mode: LinkMode;
  style: StylePreset;
  useOpeningBook: boolean;
  recognition: RecognitionMode;
  syncBoard: boolean;
  syncStudyAnalysis: boolean | null;
  autoMiniOnAutoPlay: boolean;
  autoplayRiskAck: AutoPlayRiskAck;
  advanced: AdvancedLinkConfig;
}

export type RecognitionStage =
  | 'capture_error'
  | 'grid_not_found'
  | 'learning_skin'
  | 'piece_uncertain'
  | 'rule_invalid'
  | 'ready';

export interface ProblemSquareDto {
  square: string;
  top1: string;
  top2?: string | null;
  confPct: number;
  reason: string;
}

export interface RecognitionDiagnosisDto {
  stage: RecognitionStage;
  stageMessage: string;
  rawFen: string | null;
  redCount: number;
  blackCount: number;
  problemSquares: ProblemSquareDto[];
  captureSuspended?: boolean;
}

export interface SquareCorrectionDto {
  square: string;
  piece: string | null;
}

export interface CorrectPreviewSquaresArgs {
  spec?: SourceSpecDto | null;
  profileId?: string | null;
  orientation: Orientation;
  corrections: SquareCorrectionDto[];
  geometryOverride?: BoardGeometryDto | null;
  preferredStm?: string | null;
}

export interface BoardGeometryDto {
  h_img_from_board: number[][];
  cell_pitch_x: number;
  cell_pitch_y: number;
}

export interface ScreenRectDto {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TargetWindowDto {
  id: number;
  title: string;
  appName: string;
  pid: number;
  bounds: ScreenRectDto;
}

export interface TargetCandidateWindowDto {
  window: TargetWindowDto;
  boardScore: number | null;
  requiresElevation?: boolean;
  thumbnailBase64?: string | null;
}

export interface TargetMonitorDto {
  id: number;
  name: string;
  bounds: ScreenRectDto;
  dpiScale: number;
  isPrimary: boolean;
}

export interface TargetCameraDto {
  deviceIndex: number;
  name: string;
  isContinuityOrVirtual?: boolean;
}

export interface CameraSpecDto {
  deviceIndex: number;
  width: number;
  height: number;
}

export interface LinkPermissionsDto {
  screenRecording: PermissionState;
  accessibility: PermissionState;
  camera?: PermissionState;
  note: string;
}

export interface TargetsListDto {
  windows: TargetCandidateWindowDto[];
  monitors: TargetMonitorDto[];
  cameras?: TargetCameraDto[];
  cameraUnavailableReason?: string | null;
  permissions: LinkPermissionsDto;
  inputReady: boolean;
  inputNote: string;
  isElevated?: boolean;
  canRelaunchElevated?: boolean;
  recommendedWindowId: number | null;
  hiddenWindowCount?: number;
}

export type SourceSpecDto =
  | { kind: 'window'; value: number }
  | { kind: 'monitor'; value: number }
  | { kind: 'camera'; value: CameraSpecDto };

export interface LinkStatusSnapshotDto {
  active: boolean;
  state: SessionState;
  autoplayActive: boolean;
  sessionDir: string | null;
  registeredHotkey: string | null;
}

export interface ProfileSummaryDto {
  id: string;
  name: string;
  appName: string;
  hasTemplates: boolean;
  orientation: Orientation | null;
}

export interface TargetProfileDto {
  schemaVersion: number;
  brand: string;
  id: string;
  name: string;
  appName: string;
  titleRegex: string;
  geometry: BoardGeometryDto | null;
  orientation: Orientation | null;
  moveGesture: MoveGesture;
  animationWaitMs: number;
  recognition: RecognitionMode;
}

export interface BookSummaryDto {
  name: string;
  path: string;
  entries: number;
}

export interface ModelCatalogItemDto {
  id: string;
  name: string;
  task: string;
  input: number;
  license: string;
  size: number;
  installed: boolean;
  active: boolean;
  localPath: string | null;
  sourceNote: string;
}

export interface ModelInstallProgressDto {
  modelId: string;
  phase: string;
  message: string;
  loaded: number;
  total: number;
}

export interface StaticRecognitionResultDto {
  fen: string;
  pieceCount: number;
  emptyCount: number;
  orientation: Orientation;
  confidencePct: number | null;
  geometry: BoardGeometryDto;
  sourceUsed: 'template' | 'detector' | 'fused';
  validSetup: boolean;
  warnings: string[];
}

export type LinkEventDto =
  | {
      type: 'state_changed';
      state: SessionState;
      phase: TurnPhase | null;
      mode: LinkMode;
      our_side: string | null;
      epoch: number;
      autoplay_active: boolean;
      reason: string | null;
    }
  | {
      type: 'position_confirmed';
      fen: string;
      uci: string | null;
      wxf: string | null;
      ply: number;
      truncate_to_ply?: number | null;
      orientation: Orientation;
      geometry: BoardGeometryDto;
      is_new_game: boolean;
      by_us: boolean;
      confidence_pct: number | null;
    }
  | {
      type: 'analysis';
      epoch: number;
      depth: number;
      score_cp: number;
      pv: string[];
      nps: number | null;
    }
  | {
      type: 'decision';
      epoch: number;
      uci: string;
      source: DecisionSource;
      score_cp: number | null;
      budget_ms: number;
    }
  | {
      type: 'action_planned';
      epoch: number;
      uci: string;
      delay_ms: number;
    }
  | {
      type: 'action_done';
      epoch: number;
      uci: string;
      ok: boolean;
      message: string | null;
    }
  | {
      type: 'resync_suggested';
      fen: string;
      message: string;
    }
  | {
      type: 'orientation_changed';
      orientation: Orientation;
      our_side: string | null;
    }
  | {
      type: 'game_over';
      result: string;
      reason: string;
    }
  | {
      type: 'warning';
      message: string;
    }
  | {
      type: 'diagnostics';
      fps: number;
      latency_p95_ms: number;
      confidence_pct: number | null;
      recognizer: string;
      has_templates?: boolean;
      pieces_ready?: boolean;
      is_animating?: boolean;
      follow_status?: string;
      orientation?: Orientation | null;
      recognized_fen?: string | null;
      recognized_piece_count?: number | null;
      diagnosis?: RecognitionDiagnosisDto | null;
    }
  | {
      type: 'preview';
      jpeg_base64: string;
      width: number;
      height: number;
      geometry: BoardGeometryDto | null;
    };

export interface LinkGameOverSummary {
  result: string;
  reason: string;
  ply: number;
  ourMoves: number;
  mode: LinkMode;
  ourSide: 'red' | 'black' | null;
}

export interface LinkUiState {
  active: boolean;
  sessionState: SessionState;
  turnPhase: TurnPhase | null;
  mode: LinkMode;
  ourSide: 'red' | 'black' | null;
  autoplayActive: boolean;
  autoplaySessionConfirmed: boolean;
  registeredHotkey: string | null;
  targetLabel: string;
  sourceSpec?: SourceSpecDto | null;
  sourceKind?: SourceSpecDto['kind'];
  targetWindowId?: number | null;
  epoch: number;
  ply: number;
  autoPlayMovesThisGame?: number;
  lastGameOver?: LinkGameOverSummary | null;
  lastFen: string | null;
  lastOrientation: Orientation | null;
  orientationMode: OrientationMode;
  ourSideChoice: OurSideChoice;
  confidencePct: number | null;
  decisionUci: string | null;
  decisionSource: DecisionSource | null;
  decisionScoreCp: number | null;
  budgetMs: number | null;
  resyncPrompt: { fen: string; message: string } | null;
  lastWarning: string | null;
  preview: {
    jpegBase64: string;
    width: number;
    height: number;
    geometry: BoardGeometryDto | null;
  } | null;
  diagnostics: {
    fps: number;
    latencyP95Ms: number;
    recognizer: string;
    hasTemplates: boolean;
    piecesReady: boolean;
    isAnimating: boolean;
    followStatus: string;
    orientation?: Orientation | null;
    recognizedFen?: string | null;
    recognizedPieceCount?: number | null;
    diagnosis?: RecognitionDiagnosisDto | null;
  } | null;
  highLatencyStreak?: number;
  highLatencyAlertActive?: boolean;
  unreadCount: number;
}

export interface VisionResyncResultDto {
  fen: string;
  orientation: Orientation;
  diagnosis?: RecognitionDiagnosisDto | null;
}

export interface TargetPreviewDto {
  jpegBase64: string;
  width: number;
  height: number;
  geometry: BoardGeometryDto | null;
  orientation: Orientation;
  piecesReady: boolean;
  confidencePct: number | null;
  recognizedFen: string | null;
  recognizedPieceCount: number | null;
  hasTemplates: boolean;
  hasDetector: boolean;
  diagnosis?: RecognitionDiagnosisDto | null;
}
