import React from 'react';
import { ChevronLeft } from 'lucide-react';
import type {
  AppTheme,
  BoardAnnotationSnapshot,
  BoardTheme,
  Camp,
  CheckAttackLine,
  CheckSealEffect,
  ChessClockPresetId,
  FontScheme,
  GameMetadata,
  GameTerminalState,
  HandicapType,
  ImpactEffect,
  MoveRecord,
  MoveTreeState,
  MultiPVArrow,
  Piece,
  PieceType,
  PlayOpponentMode,
  Position,
  WorkspaceMode,
} from '../types/xiangqi';
import type { MaterialStats } from '../utils/xiangqiRules';
import { Board, type ReviewMistakeOverlay } from './Board';
import { BoardNav } from './BoardNav';
import { EvalBar } from './EvalBar';
import { CHESS_CLOCK_PRESETS } from '../constants/xiangqiConstants';
import { MatchClockSeatBar, type MatchClockStore } from './MatchClockStrip';

export interface WorkspaceCenterStageProps {
  workspace: WorkspaceMode;
  flipped: boolean;
  turn: Camp;
  pieces: Piece[];
  mainMoves: MoveRecord[];
  activeMovesList: MoveRecord[];
  variationMoves: MoveRecord[] | null;
  currentPly: number;
  selectedPieceId: string | null;
  legalTargets: Position[];
  lastMove: MoveRecord | null;
  metadata: GameMetadata;
  playOpponentMode: PlayOpponentMode;
  playHumanCamp: Camp;
  handicap: HandicapType;
  playCustomPosition?: { pieces: Piece[]; turn: Camp } | null;
  clockStore: MatchClockStore;
  clockPresetId: ChessClockPresetId;
  isClockWorkspaceActive: boolean;
  clockPaused: boolean;
  inCheckCamp: Camp | null;
  materialStats: MaterialStats;
  useTraditionalChar: boolean;
  showBoardCoordinates: boolean;
  boardTheme: BoardTheme;
  appTheme: AppTheme;
  fontScheme: FontScheme;
  isStudySpoilerMasked: boolean;
  displayArrows: MultiPVArrow[];
  secondaryPvArrow: MultiPVArrow | null;
  threatArrow: MultiPVArrow | null;
  reviewOverlay?: ReviewMistakeOverlay | null;
  hideMoveQualityBadge?: boolean;
  threatRadarEnabled: boolean;
  onToggleThreatRadar: () => void;
  hoveredArrow: MultiPVArrow | null;
  hintArrow: MultiPVArrow | null;
  impactEffect: ImpactEffect | null;
  checkAttackLines: CheckAttackLine[];
  checkSealEffect: CheckSealEffect | null;
  illegalCheckCamp: Camp | null;
  illegalMoveWarning?: string | null;
  effectiveTerminal: GameTerminalState | null;
  terminalDismissed: boolean;
  drawClaimPrompt: {
    claimKey: string;
    kind: 'perpetual-check' | 'repetition' | '60moves' | 'insufficient';
    isViolationAlert: boolean;
    label: string;
    detail: string;
  } | null;
  currentEngineEval: {
    scoreCp: number | null;
    mateIn?: number;
    hasEngineScore: boolean;
  };
  secondaryScoreCp: number | null;
  compareActive: boolean;
  setupSelectedTemplate: { camp: Camp; type: PieceType } | null;
  isBotThinking: boolean;
  isReplaying: boolean;
  hasBoardAnnotations: boolean;
  studyMoveTree: MoveTreeState;
  studyResetNonce: number;
  studyBoardAnnotations?: BoardAnnotationSnapshot;
  clearAnnotationsNonce: number;
  canBoardStepNavigate: boolean;
  stepNavigateDisabledReason: string;
  canBoardNewGame: boolean;
  newGameDisabledReason: string;
  canBoardUndo: boolean;
  undoDisabledReason: string;
  undoLabelTitle: string;
  canBoardHint: boolean;
  hintDisabledReason: string;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onOpenGameInfo: () => void;
  onDismissTerminal: () => void;
  onRestoreTerminal: () => void;
  onEnterReviewTab: () => void;
  onTransferPlayToStudy: () => void;
  onAnalyzeThisGame: () => void;
  onNewGame: () => void;
  onAcceptDrawClaim: () => void;
  onDismissDrawClaim: () => void;
  onStepBackFromViolation: () => void;
  onUserAnnotationsChange: (has: boolean) => void;
  onAnnotationsSnapshotChange: (snap: BoardAnnotationSnapshot) => void;
  onUserEditedAnnotations: (snap: BoardAnnotationSnapshot) => void;
  onOpenExportModal: () => void;
  onSelectIntersection: (row: number, col: number) => void;
  onEnsureSelectedPiece: (pieceId: string) => void;
  onDropMove: (from: Position, to: Position) => void;
  onBoardNavJumpPly: (ply: number) => void;
  onToggleReplay: () => void;
  onFlipBoard: () => void;
  onUndoMove: () => void;
  onTriggerHint: () => void;
  onClearBoardAnnotations: () => void;
}

export const WorkspaceCenterStage: React.FC<WorkspaceCenterStageProps> = React.memo((props) => {
  const {
    workspace,
    flipped,
    turn,
    pieces,
    mainMoves,
    activeMovesList,
    variationMoves,
    currentPly,
    selectedPieceId,
    legalTargets,
    lastMove,
    metadata,
    playOpponentMode,
    playHumanCamp,
    handicap,
    playCustomPosition,
    clockStore,
    clockPresetId,
    isClockWorkspaceActive,
    clockPaused,
    inCheckCamp,
    materialStats,
    useTraditionalChar,
    showBoardCoordinates,
    boardTheme,
    appTheme,
    fontScheme,
    isStudySpoilerMasked,
    displayArrows,
    secondaryPvArrow,
    threatArrow,
    reviewOverlay = null,
    hideMoveQualityBadge = false,
    threatRadarEnabled,
    hoveredArrow,
    hintArrow,
    impactEffect,
    checkAttackLines,
    checkSealEffect,
    illegalCheckCamp,
    illegalMoveWarning = null,
    effectiveTerminal,
    terminalDismissed,
    drawClaimPrompt,
    currentEngineEval,
    secondaryScoreCp,
    compareActive,
    setupSelectedTemplate,
    isBotThinking,
    isReplaying,
    hasBoardAnnotations,
    studyMoveTree,
    studyResetNonce,
    studyBoardAnnotations,
    clearAnnotationsNonce,
    canBoardStepNavigate,
    stepNavigateDisabledReason,
    canBoardNewGame,
    newGameDisabledReason,
    canBoardUndo,
    undoDisabledReason,
    undoLabelTitle,
    canBoardHint,
    hintDisabledReason,
    sidebarCollapsed,
  } = props;

  const topCamp: Camp = flipped ? 'red' : 'black';
  const bottomCamp: Camp = flipped ? 'black' : 'red';
  const clockInitialMs =
    CHESS_CLOCK_PRESETS.find((p) => p.id === clockPresetId)?.initialMs ?? 0;
  const handicapText =
    handicap === 'even'
      ? '分先'
      : handicap === 'left-horse'
        ? '让左马'
        : handicap === 'two-horses'
          ? '让双马'
          : '让先';

  const seatPlayerName = (camp: Camp) => {
    if (workspace === 'play') {
      if (playOpponentMode === 'local-pvp') return camp === 'red' ? '红方棋手' : '黑方棋手';
      return camp === playHumanCamp
        ? `玩家（${camp === 'red' ? '红方' : '黑方'}）`
        : `电脑引擎（${camp === 'red' ? '红方' : '黑方'}）`;
    }
    return camp === 'black' ? metadata.blackPlayer : metadata.redPlayer;
  };

  return (
    <div className="flex-1 min-w-0 h-full overflow-hidden px-3 py-1 flex flex-col items-center justify-center relative [container-type:size]">
      <div className="w-fit max-w-full max-h-full flex flex-col items-stretch justify-center gap-1">
        {workspace !== 'setup' && (
          <MatchClockSeatBar
            store={clockStore}
            clockEnabled={clockPresetId !== 'none' && workspace === 'play'}
            clockInitialMs={clockInitialMs}
            camp={topCamp}
            playerName={seatPlayerName(topCamp)}
            subtitle={
              workspace === 'play'
                ? `${playCustomPosition ? '自定义残局' : handicapText}${playOpponentMode === 'local-pvp' ? ' · 本地双人' : ''}`
                : metadata.event
            }
            isTurn={turn === topCamp}
            isInCheck={inCheckCamp === topCamp}
            materialDiff={
              topCamp === 'black' ? -materialStats.netAdvantageRed : materialStats.netAdvantageRed
            }
            advantagePieces={
              topCamp === 'red'
                ? materialStats.redAdvantagePieces
                : materialStats.blackAdvantagePieces
            }
            useTraditionalChar={useTraditionalChar}
            clockActive={
              isClockWorkspaceActive && !clockPaused && !effectiveTerminal && turn === topCamp
            }
            clockPaused={clockPaused}
            onEditGameInfo={workspace === 'study' ? props.onOpenGameInfo : undefined}
          />
        )}

        <div className="flex items-stretch justify-center gap-2.5">
          {workspace === 'study' && (
            <div className="py-0.5 flex items-stretch">
              <EvalBar
                scoreCp={currentEngineEval.scoreCp}
                mateIn={currentEngineEval.mateIn}
                hasEngineScore={currentEngineEval.hasEngineScore}
                secondaryScoreCp={secondaryScoreCp}
                compareMode={compareActive}
                flipped={flipped}
                heightClass="h-full"
                masked={isStudySpoilerMasked}
              />
            </div>
          )}

          <Board
            pieces={pieces}
            turn={turn}
            selectedPieceId={selectedPieceId}
            legalMoves={workspace === 'setup' ? [] : legalTargets}
            lastMove={lastMove}
            multiPvArrows={workspace === 'study' && !isStudySpoilerMasked ? displayArrows : []}
            secondaryPvArrow={
              workspace === 'study' && compareActive && !isStudySpoilerMasked ? secondaryPvArrow : null
            }
            threatArrow={workspace === 'study' && !isStudySpoilerMasked ? threatArrow : null}
            reviewOverlay={
              workspace === 'study' && !isStudySpoilerMasked && !hideMoveQualityBadge
                ? reviewOverlay
                : null
            }
            hoveredArrow={isStudySpoilerMasked ? null : hoveredArrow}
            hintArrow={hintArrow}
            showBestMoveBadge={
              workspace === 'study' && !isStudySpoilerMasked && !hideMoveQualityBadge
            }
            impactEffect={impactEffect}
            checkAttackLines={checkAttackLines}
            checkSealEffect={checkSealEffect}
            illegalCheckCamp={illegalCheckCamp}
            illegalMoveWarning={illegalMoveWarning}
            terminalOutcome={effectiveTerminal}
            terminalDismissed={terminalDismissed}
            onDismissTerminal={props.onDismissTerminal}
            onRestoreTerminal={props.onRestoreTerminal}
            onTerminalPrimaryAction={
              workspace === 'study'
                ? props.onEnterReviewTab
                : workspace === 'play'
                  ? props.onTransferPlayToStudy
                  : undefined
            }
            terminalPrimaryLabel={workspace === 'study' ? '复盘报告' : '转入拆棋复盘'}
            onTerminalExtraAction={
              workspace === 'play' && mainMoves.length > 0 ? props.onAnalyzeThisGame : undefined
            }
            terminalExtraLabel={
              workspace === 'play' && mainMoves.length > 0 ? '转入复盘并扫描' : undefined
            }
            onTerminalRestartAction={props.onNewGame}
            terminalRestartLabel={workspace === 'play' ? '再来一局' : '新开一局'}
            drawClaimPrompt={drawClaimPrompt}
            onAcceptDrawClaim={props.onAcceptDrawClaim}
            onDismissDrawClaim={props.onDismissDrawClaim}
            onStepBackFromViolation={props.onStepBackFromViolation}
            boardTheme={boardTheme}
            appTheme={appTheme}
            fontScheme={fontScheme}
            useTraditionalChar={useTraditionalChar}
            showCoordinates={showBoardCoordinates}
            flipped={flipped}
            workspace={workspace}
            setupTemplate={workspace === 'setup' ? setupSelectedTemplate : null}
            isVariationActive={!!variationMoves}
            isBotThinking={isBotThinking}
            annotationResetKey={
              workspace === 'study'
                ? `study-${studyMoveTree.activeNodeId}-${studyResetNonce}-${
                    isStudySpoilerMasked ? 'masked' : 'open'
                  }`
                : `${workspace}-${currentPly}-${activeMovesList.length}-${variationMoves ? 'v' : 'm'}`
            }
            initialAnnotations={studyBoardAnnotations}
            clearAnnotationsNonce={clearAnnotationsNonce}
            onUserAnnotationsChange={props.onUserAnnotationsChange}
            onAnnotationsSnapshotChange={props.onAnnotationsSnapshotChange}
            onUserEditedAnnotations={props.onUserEditedAnnotations}
            onTerminalShareAction={props.onOpenExportModal}
            onSelectIntersection={props.onSelectIntersection}
            onEnsureSelectedPiece={props.onEnsureSelectedPiece}
            onDropMove={props.onDropMove}
            onWheelStep={
              workspace !== 'setup' &&
              canBoardStepNavigate &&
              !hideMoveQualityBadge &&
              !isBotThinking &&
              !isReplaying &&
              activeMovesList.length > 0
                ? (delta) => {
                    const nextPly = Math.max(
                      0,
                      Math.min(activeMovesList.length, currentPly + delta),
                    );
                    if (nextPly !== currentPly) {
                      props.onBoardNavJumpPly(nextPly);
                    }
                  }
                : undefined
            }
          />
        </div>

        {workspace !== 'setup' && (
          <MatchClockSeatBar
            store={clockStore}
            clockEnabled={clockPresetId !== 'none' && workspace === 'play'}
            clockInitialMs={clockInitialMs}
            camp={bottomCamp}
            playerName={seatPlayerName(bottomCamp)}
            subtitle={
              workspace === 'play' && playOpponentMode === 'ai' && bottomCamp !== playHumanCamp
                ? playCustomPosition
                  ? '自定义残局'
                  : handicapText
                : undefined
            }
            isTurn={turn === bottomCamp}
            isInCheck={inCheckCamp === bottomCamp}
            materialDiff={
              bottomCamp === 'red' ? materialStats.netAdvantageRed : -materialStats.netAdvantageRed
            }
            advantagePieces={
              bottomCamp === 'red'
                ? materialStats.redAdvantagePieces
                : materialStats.blackAdvantagePieces
            }
            useTraditionalChar={useTraditionalChar}
            clockActive={
              isClockWorkspaceActive && !clockPaused && !effectiveTerminal && turn === bottomCamp
            }
            clockPaused={clockPaused}
            onEditGameInfo={workspace === 'study' ? props.onOpenGameInfo : undefined}
          />
        )}

        {workspace !== 'setup' && (
          <BoardNav
            workspace={workspace}
            currentPly={currentPly}
            totalPlies={activeMovesList.length}
            isReplaying={isReplaying}
            isVariationActive={!!variationMoves}
            isSpoilerMasked={isStudySpoilerMasked}
            isBotThinking={isBotThinking}
            isGameTerminal={Boolean(effectiveTerminal)}
            flipped={flipped}
            hasBoardAnnotations={hasBoardAnnotations}
            onClearBoardAnnotations={props.onClearBoardAnnotations}
            canStepNavigate={canBoardStepNavigate}
            stepNavigateDisabledReason={stepNavigateDisabledReason}
            canNewGame={canBoardNewGame}
            newGameDisabledReason={newGameDisabledReason}
            canUndo={canBoardUndo}
            undoDisabledReason={undoDisabledReason}
            undoLabelTitle={undoLabelTitle}
            canHint={canBoardHint}
            isHintActive={Boolean(hintArrow)}
            hintDisabledReason={hintDisabledReason}
            onJumpPly={props.onBoardNavJumpPly}
            onToggleReplay={props.onToggleReplay}
            onNewGame={props.onNewGame}
            onFlipBoard={props.onFlipBoard}
            threatRadarEnabled={threatRadarEnabled}
            onToggleThreatRadar={workspace === 'study' ? props.onToggleThreatRadar : undefined}
            onUndoMove={props.onUndoMove}
            onTriggerHint={props.onTriggerHint}
          />
        )}
      </div>

      {sidebarCollapsed && (
        <button
          type="button"
          onClick={props.onExpandSidebar}
          title="展开右侧面板"
          className="flex absolute right-0 top-1/2 -translate-y-1/2 px-1.5 py-5 rounded-l-lg border border-r-0 xq-elevated hover:bg-[var(--xq-bg-hover)] shadow-lg flex-col items-center gap-1 cursor-pointer z-30"
        >
          <ChevronLeft className="w-4 h-4 text-[var(--xq-accent-gold)]" />
          <span className="text-xs [writing-mode:vertical-rl] tracking-widest xq-text-secondary">
            展开面板
          </span>
        </button>
      )}
    </div>
  );
});
