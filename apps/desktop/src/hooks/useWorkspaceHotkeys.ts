import type React from 'react';
import { useEffect } from 'react';
import type {
  ActiveModalId,
  AppTheme,
  Camp,
  EngineInstallStatus,
  GameTerminalState,
  HelpManualTab,
  MoveRecord,
  MoveTreeState,
  MultiPVLine,
  Piece,
  Position,
  StudyRightTab,
  WorkspaceMode,
} from '../types/xiangqi';
import { cycleSiblingVariation } from '../utils/moveTree';
import { hasAnyLegalMoves } from '../utils/xiangqiRules';

export interface UseWorkspaceHotkeysParams {
  activeModal: ActiveModalId;
  workspace: WorkspaceMode;
  currentPly: number;
  studyMoveTree: MoveTreeState;
  variationMoves: MoveRecord[] | null;
  mainMoves: MoveRecord[];
  lectureSpoilerMask: boolean;
  mistakeDrillActive: boolean;
  isBotThinking: boolean;
  effectiveTerminal: GameTerminalState | null;
  engineStatus: EngineInstallStatus;
  analysisFresh: boolean;
  multiPvLines: MultiPVLine[];
  compareMode: boolean;
  bothEnginesReady: boolean;
  pieces: Piece[];
  turn: Camp;
  setActiveModal: React.Dispatch<React.SetStateAction<ActiveModalId>>;
  onOpenModal: (
    id: ActiveModalId,
    opts?: {
      importMode?: 'fen-pgn' | 'image';
      ioTab?: 'import' | 'export';
      libraryCategory?: string;
      helpTab?: HelpManualTab;
    },
  ) => void;
  onSwitchWorkspace: (ws: WorkspaceMode) => void;
  onJumpPly: (ply: number, useVar?: boolean) => void;
  applyStudyMoveTree: (tree: MoveTreeState) => void;
  onToggleLectureSpoilerMask: () => void;
  onMirrorStudyTree: () => void;
  onTriggerHint: () => void;
  onToggleCompareMode: () => void;
  onToggleLiveAnalysis?: () => void;
  onSelectRightTab?: (tab: StudyRightTab) => void;
  onCopyCurrentFen?: () => void;
  onExecuteMoveOnBoard: (from: Position, to: Position) => void;
  setAppTheme: React.Dispatch<React.SetStateAction<AppTheme>>;
  setFlipped: React.Dispatch<React.SetStateAction<boolean>>;
  setShowBoardCoordinates: React.Dispatch<React.SetStateAction<boolean>>;
}

export function useWorkspaceHotkeys({
  activeModal,
  workspace,
  currentPly,
  studyMoveTree,
  variationMoves,
  mainMoves,
  lectureSpoilerMask,
  mistakeDrillActive,
  isBotThinking,
  effectiveTerminal,
  engineStatus,
  analysisFresh,
  multiPvLines,
  pieces,
  turn,
  setActiveModal,
  onOpenModal,
  onSwitchWorkspace,
  onJumpPly,
  applyStudyMoveTree,
  onToggleLectureSpoilerMask,
  onMirrorStudyTree,
  onTriggerHint,
  onToggleCompareMode,
  onToggleLiveAnalysis,
  onSelectRightTab,
  onCopyCurrentFen,
  onExecuteMoveOnBoard,
  setAppTheme,
  setFlipped,
  setShowBoardCoordinates,
}: UseWorkspaceHotkeysParams) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setActiveModal((prev) => (prev === 'command-palette' ? null : 'command-palette'));
        return;
      }
      if (activeModal === 'command-palette') {
        const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
        const input = e.target as HTMLInputElement | null;
        const query = tag === 'input' ? (input?.value ?? '') : '';
        if (query.trim()) return;
        const key = e.key.toLowerCase();
        const workspaces: WorkspaceMode[] = ['study', 'play', 'setup'];
        if (key >= '1' && key <= '3') {
          e.preventDefault();
          onSwitchWorkspace(workspaces[Number(key) - 1]);
          setActiveModal(null);
        } else if (key === 'k') {
          e.preventDefault();
          onOpenModal('library', { libraryCategory: 'endgame' });
        } else if (key === 'w') {
          e.preventDefault();
          onOpenModal('library', { libraryCategory: 'mistakes' });
        } else if (key === 'g') {
          e.preventDefault();
          onToggleLectureSpoilerMask();
          setActiveModal(null);
        } else if (key === 'x') {
          e.preventDefault();
          onSwitchWorkspace('study');
          onMirrorStudyTree();
          setActiveModal(null);
        } else if (key === 'm') {
          e.preventDefault();
          setActiveModal('game-info');
        } else if (key === 'e') {
          e.preventDefault();
          onOpenModal('fen-pgn', { importMode: 'fen-pgn', ioTab: 'export' });
        } else if (key === 'f') {
          e.preventDefault();
          onOpenModal('fen-pgn', { importMode: 'fen-pgn', ioTab: 'import' });
        } else if (key === 'i') {
          e.preventDefault();
          onOpenModal('fen-pgn', { importMode: 'image', ioTab: 'import' });
        } else if (key === 'l') {
          e.preventDefault();
          setActiveModal('link');
        } else if (key === 'h') {
          e.preventDefault();
          onTriggerHint();
          setActiveModal(null);
        } else if (key === 't') {
          e.preventDefault();
          setAppTheme((prev) =>
            prev === 'dark' ? 'light' : prev === 'light' ? 'eyecare' : 'dark',
          );
        } else if (key === 'y') {
          e.preventDefault();
          setAppTheme('eyecare');
        } else if (key === 'n') {
          e.preventDefault();
          setShowBoardCoordinates((prev) => !prev);
          setActiveModal(null);
        } else if (key === 'c') {
          e.preventDefault();
          onToggleCompareMode();
          setActiveModal(null);
        } else if (e.key === '?') {
          e.preventDefault();
          onOpenModal('help');
        }
        return;
      }
      if (activeModal) return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        (e.code === 'KeyC' || e.key.toLowerCase() === 'c')
      ) {
        if (onCopyCurrentFen) {
          e.preventDefault();
          onCopyCurrentFen();
        }
        return;
      }
      if (e.altKey && !e.metaKey && !e.ctrlKey && workspace === 'study' && onSelectRightTab) {
        const tabMap: Record<string, StudyRightTab> = {
          Digit1: 'moves',
          Digit2: 'opening',
          Digit3: 'review',
          Digit4: 'coach',
          '1': 'moves',
          '2': 'opening',
          '3': 'review',
          '4': 'coach',
        };
        const targetTab = tabMap[e.code] ?? tabMap[e.key];
        if (targetTab) {
          e.preventDefault();
          onSelectRightTab(targetTab);
          return;
        }
      }

      if (e.key === 'ArrowLeft') {
        if (workspace === 'setup' || isBotThinking || (workspace === 'play' && !effectiveTerminal)) {
          return;
        }
        e.preventDefault();
        onJumpPly(currentPly - 1, !!variationMoves);
      } else if (e.key === 'ArrowRight') {
        if (workspace === 'setup' || isBotThinking || (workspace === 'play' && !effectiveTerminal)) {
          return;
        }
        e.preventDefault();
        onJumpPly(currentPly + 1, !!variationMoves);
      } else if (e.key === 'Home') {
        if (workspace === 'setup' || isBotThinking || (workspace === 'play' && !effectiveTerminal)) {
          return;
        }
        e.preventDefault();
        onJumpPly(0, !!variationMoves);
      } else if (e.key === 'ArrowUp' && workspace === 'study') {
        if (isBotThinking) return;
        e.preventDefault();
        const nextTree = cycleSiblingVariation(studyMoveTree, 'prev');
        if (nextTree !== studyMoveTree) applyStudyMoveTree(nextTree);
      } else if (e.key === 'ArrowDown' && workspace === 'study') {
        if (isBotThinking) return;
        e.preventDefault();
        const nextTree = cycleSiblingVariation(studyMoveTree, 'next');
        if (nextTree !== studyMoveTree) applyStudyMoveTree(nextTree);
      } else if (e.key === 'End') {
        if (
          workspace === 'setup' ||
          isBotThinking ||
          (workspace === 'play' && !effectiveTerminal) ||
          (workspace === 'study' && (lectureSpoilerMask || mistakeDrillActive))
        ) {
          return;
        }
        e.preventDefault();
        onJumpPly((variationMoves || mainMoves).length, !!variationMoves);
      } else if (!e.metaKey && !e.ctrlKey && e.key.toLowerCase() === 'g' && workspace === 'study') {
        e.preventDefault();
        onToggleLectureSpoilerMask();
      } else if (!e.metaKey && !e.ctrlKey && e.key.toLowerCase() === 'x' && workspace === 'study') {
        e.preventDefault();
        onMirrorStudyTree();
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'a' && workspace === 'study') {
        e.preventDefault();
        onToggleLiveAnalysis?.();
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'c' && workspace === 'study') {
        e.preventDefault();
        onToggleCompareMode();
      } else if (
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        e.key.toLowerCase() === 'h' &&
        (workspace === 'study' || workspace === 'play')
      ) {
        e.preventDefault();
        onTriggerHint();
      } else if (!e.metaKey && !e.ctrlKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setFlipped((prev) => !prev);
      } else if (!e.metaKey && !e.ctrlKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setShowBoardCoordinates((prev) => !prev);
      } else if (e.key === 'F1' || (!e.metaKey && !e.ctrlKey && e.key === '?')) {
        e.preventDefault();
        onOpenModal('help');
      } else if (
        e.key === ' ' &&
        workspace === 'study' &&
        !lectureSpoilerMask &&
        !mistakeDrillActive &&
        !isBotThinking &&
        !effectiveTerminal &&
        engineStatus === 'ready' &&
        hasAnyLegalMoves(pieces, turn)
      ) {
        e.preventDefault();
        const best = analysisFresh ? multiPvLines[0]?.firstMove : undefined;
        if (best) onExecuteMoveOnBoard(best.from, best.to);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeModal,
    workspace,
    currentPly,
    studyMoveTree,
    variationMoves,
    mainMoves,
    lectureSpoilerMask,
    mistakeDrillActive,
    isBotThinking,
    effectiveTerminal,
    engineStatus,
    analysisFresh,
    multiPvLines,
    pieces,
    turn,
    setActiveModal,
    onOpenModal,
    onSwitchWorkspace,
    onJumpPly,
    applyStudyMoveTree,
    onToggleLectureSpoilerMask,
    onMirrorStudyTree,
    onTriggerHint,
    onToggleCompareMode,
    onToggleLiveAnalysis,
    onSelectRightTab,
    onCopyCurrentFen,
    onExecuteMoveOnBoard,
    setAppTheme,
    setFlipped,
    setShowBoardCoordinates,
  ]);
}
