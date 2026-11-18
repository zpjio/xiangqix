import type { Camp, CompactMoveTree, GameMetadata, MoveRecord, Piece } from './types/xiangqi';

export const STUDY_SESSION_KEY = 'xiangqix_study_session_v1';

export type StudySnapshot = {
  pieces: Piece[];
  basePieces: Piece[];
  baseTurn: Camp;
  turn: Camp;
  mainMoves: MoveRecord[];
  variationMoves: MoveRecord[] | null;
  branchOriginPly: number | null;
  moveTree?: CompactMoveTree;
  ply: number;
  metadata: GameMetadata;
  activeLibraryGameId: string | null;
  flipped: boolean;
};

export function loadStudySnapshot(): StudySnapshot | null {
  try {
    const raw = localStorage.getItem(STUDY_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StudySnapshot & { activeLibraryGameId?: string | number | null };
    if (!parsed || !Array.isArray(parsed.pieces) || !Array.isArray(parsed.mainMoves)) {
      return null;
    }
    const rawId = parsed.activeLibraryGameId;
    const activeLibraryGameId =
      typeof rawId === 'string'
        ? rawId
        : typeof rawId === 'number' && Number.isFinite(rawId)
          ? String(rawId)
          : null;
    return {
      ...parsed,
      activeLibraryGameId,
      moveTree:
        parsed.moveTree &&
        typeof parsed.moveTree === 'object' &&
        typeof parsed.moveTree.rootId === 'string' &&
        Array.isArray(parsed.moveTree.rootChildrenIds)
          ? parsed.moveTree
          : undefined,
    };
  } catch {
    return null;
  }
}

export function saveStudySnapshot(snap: StudySnapshot): void {
  try {
    localStorage.setItem(STUDY_SESSION_KEY, JSON.stringify(snap));
  } catch {
    /* quota */
  }
}
