import { useEffect, useRef } from 'react';
import { exportPgn } from '../engineBridge';
import type { GameReviewProfile } from '../gameReview';
import { isTauriRuntime } from '../hostEngine';
import { applyUiScale, applyUiTheme, loadPrefs, savePrefs, type EngineProtocolPref, type EngineProfilePref, type StartupAnalysisMode } from '../prefs';
import { movesToUciList, resultToPgnToken, startFenFromSession } from '../sessionLoad';
import type {
  ActiveModalId,
  AppTheme,
  BoardTheme,
  Camp,
  ChessClockPresetId,
  DepthCeiling,
  SyncStudyStrength,
  FontScale,
  FontScheme,
  GameMetadata,
  ImpactEffect,
  MoveRecord,
  MoveTreeState,
  Piece,
  Position,
  WorkspaceMode,
} from '../types/xiangqi';
import { countTreeVariations, formatMoveTreeToPgn } from '../utils/moveTree';
import { formatGameToPgn, getSafeLegalMovesForPiece } from '../utils/xiangqiRules';

export interface UseAppSideEffectsArgs {
  appTheme: AppTheme;
  fontScale: FontScale;
  soundEnabled: boolean;
  boardTheme: BoardTheme;
  fontScheme: FontScheme;
  useTraditionalChar: boolean;
  showBoardCoordinates: boolean;
  multiPvCount: number;
  depthCeiling: DepthCeiling;
  syncStudyStrength: SyncStudyStrength;
  engineThreads: string;
  engineHashMb: string;
  enginePath: string;
  engineWorkDir: string;
  evalFile: string;
  secondaryEnginePath: string;
  compareMode: boolean;
  engineProtocol: EngineProtocolPref;
  secondaryEngineProtocol: EngineProtocolPref;
  splitDualResources: boolean;
  engineProfiles: EngineProfilePref[];
  threatRadarEnabled: boolean;
  flipped: boolean;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  wideThreeCol: boolean;
  gameReviewProfile: GameReviewProfile;
  clockPresetId: ChessClockPresetId;
  cloudBookEnabled: boolean;
  cloudBookEndpoint: string;
  playUseOpeningBook: boolean;
  playFullStrengthMoveTimeMs: import('../playVsEngine').FullStrengthMoveTimeMs;
  autoDownloadUpdate: boolean;
  startupAnalysisMode: StartupAnalysisMode;
  lastAnalysisEnabled: boolean;
  impactEffect: ImpactEffect | null;
  setImpactEffect: React.Dispatch<React.SetStateAction<ImpactEffect | null>>;
  importBannerMessage: string | null;
  setImportBannerMessage: React.Dispatch<React.SetStateAction<string | null>>;
  pieces: Piece[];
  selectedPieceId: string | null;
  workspace: WorkspaceMode;
  isBotThinking: boolean;
  turn: Camp;
  setLegalTargets: React.Dispatch<React.SetStateAction<Position[]>>;
  activeModal: ActiveModalId;
  studyMoveTree: MoveTreeState;
  activeMovesList: MoveRecord[];
  metadata: GameMetadata;
  sessionStartPieces: Piece[];
  sessionStartTurn: Camp;
  setExportedPgn: React.Dispatch<React.SetStateAction<string>>;
}

export function useAppSideEffects(args: UseAppSideEffectsArgs) {
  const {
    appTheme, fontScale, soundEnabled, boardTheme, fontScheme, useTraditionalChar, showBoardCoordinates,
    multiPvCount, depthCeiling, syncStudyStrength, engineThreads, engineHashMb,
    enginePath, engineWorkDir, evalFile,
    secondaryEnginePath, compareMode, engineProtocol, secondaryEngineProtocol, splitDualResources, engineProfiles,
    threatRadarEnabled, flipped, sidebarCollapsed, sidebarWidth, wideThreeCol, gameReviewProfile, clockPresetId,
    cloudBookEnabled, cloudBookEndpoint, playUseOpeningBook, playFullStrengthMoveTimeMs, autoDownloadUpdate, startupAnalysisMode, lastAnalysisEnabled, impactEffect, setImpactEffect,
    importBannerMessage, setImportBannerMessage, pieces, selectedPieceId, workspace, isBotThinking, turn,
    setLegalTargets, activeModal, studyMoveTree, activeMovesList, metadata, sessionStartPieces,
    sessionStartTurn, setExportedPgn,
  } = args;

  const prefsSavedOnceRef = useRef(false);
  useEffect(() => {
    const html = document.documentElement;
    html.setAttribute('data-theme', appTheme);
    html.setAttribute('data-font-scale', fontScale);
    if (appTheme === 'dark') html.classList.add('dark');
    else html.classList.remove('dark');
    applyUiTheme(appTheme);
    applyUiScale(fontScale);
    if (!prefsSavedOnceRef.current) {
      prefsSavedOnceRef.current = true;
      return;
    }
    savePrefs({
      ...loadPrefs(),
      uiTheme: appTheme,
      uiScale: fontScale,
      soundEnabled,
      boardTheme,
      fontScheme,
      useTraditionalChar,
      showBoardCoordinates,
      multipv: multiPvCount,
      depthCeiling,
      engineDepthPreset: depthCeiling ?? 24,
      syncStudyStrength,
      threads: engineThreads,
      hashMb: engineHashMb,
      enginePath,
      engineWorkDir,
      evalFile,
      secondaryEnginePath,
      compareMode,
      engineProtocol,
      secondaryEngineProtocol,
      splitDualResources,
      engineProfiles,
      threatRadar: threatRadarEnabled,
      flipped,
      sidebarOpen: !sidebarCollapsed,
      sidebarWidth,
      wideThreeCol,
      gameReviewProfile,
      clockPresetId,
      cloudBookEnabled,
      cloudBookEndpoint,
      playUseOpeningBook,
      playFullStrengthMoveTimeMs,
      autoDownloadUpdate,
      startupAnalysisMode,
      lastAnalysisEnabled,
    });
  }, [
    appTheme, fontScale, soundEnabled, boardTheme, fontScheme, useTraditionalChar, showBoardCoordinates,
    multiPvCount, depthCeiling, syncStudyStrength, engineThreads, engineHashMb,
    enginePath, engineWorkDir, evalFile,
    secondaryEnginePath, compareMode, engineProtocol, secondaryEngineProtocol, splitDualResources, engineProfiles,
    threatRadarEnabled, flipped, sidebarCollapsed, sidebarWidth, wideThreeCol, gameReviewProfile, clockPresetId,
    cloudBookEnabled, cloudBookEndpoint, playUseOpeningBook, playFullStrengthMoveTimeMs, autoDownloadUpdate,
    startupAnalysisMode, lastAnalysisEnabled,
  ]);

  useEffect(() => {
    if (!impactEffect) return;
    const t = window.setTimeout(() => setImpactEffect((prev) => (prev?.id === impactEffect.id ? null : prev)), 750);
    return () => window.clearTimeout(t);
  }, [impactEffect, setImpactEffect]);

  useEffect(() => {
    if (!importBannerMessage) return;
    const t = window.setTimeout(() => setImportBannerMessage(null), 4800);
    return () => window.clearTimeout(t);
  }, [importBannerMessage, setImportBannerMessage]);

  useEffect(() => {
    const selected = pieces.find((p) => p.id === selectedPieceId) || null;
    if (!selected || workspace === 'setup' || isBotThinking || selected.camp !== turn) {
      setLegalTargets([]);
      return;
    }
    setLegalTargets(getSafeLegalMovesForPiece(selected, pieces));
  }, [selectedPieceId, pieces, turn, workspace, isBotThinking, setLegalTargets]);

  useEffect(() => {
    if (activeModal !== 'fen-pgn') return;
    let cancelled = false;
    void (async () => {
      const startFen = startFenFromSession(activeMovesList, sessionStartPieces, sessionStartTurn);
      if (workspace === 'study' && countTreeVariations(studyMoveTree) > 0) {
        if (!cancelled) setExportedPgn(formatMoveTreeToPgn(metadata, studyMoveTree, startFen, true, true));
        return;
      }
      const ucis = movesToUciList(activeMovesList);
      if (isTauriRuntime() && (ucis.length > 0 || activeMovesList.length === 0)) {
        const text = await exportPgn(
          ucis,
          resultToPgnToken(metadata.result),
          { Event: metadata.event, Date: metadata.date, Red: metadata.redPlayer, Black: metadata.blackPlayer, Opening: metadata.opening, FEN: startFen },
          activeMovesList.map((m) => (typeof m.evalScore === 'number' && Number.isFinite(m.evalScore) ? Math.round(m.evalScore * 100) : null)),
        );
        if (!cancelled && text) {
          setExportedPgn(text);
          return;
        }
      }
      if (!cancelled) setExportedPgn(formatGameToPgn(metadata, activeMovesList, startFen));
    })();
    return () => {
      cancelled = true;
    };
  }, [activeModal, workspace, studyMoveTree, activeMovesList, metadata, sessionStartPieces, sessionStartTurn, setExportedPgn]);
}
