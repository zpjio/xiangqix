import type { Camp, CompactMoveTree, GameMetadata, MoveRecord, Piece } from './types/xiangqi';

export const STUDY_SESSION_KEY = 'xiangqix_study_session_v1';
/** Soft ceiling for persisted study JSON (~2.5 MiB). Above this we strip snapshots. */
export const STUDY_SNAPSHOT_MAX_CHARS = 2_500_000;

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

export type SaveStudySnapshotResult = 'ok' | 'quota' | 'too_large';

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

/** Drop per-move board snapshots to shrink localStorage payload. */
export function slimStudySnapshot(snap: StudySnapshot): StudySnapshot {
  const strip = (moves: MoveRecord[] | null): MoveRecord[] | null => {
    if (!moves) return null;
    return moves.map((m) => {
      const { piecesSnapshot: _drop, ...rest } = m;
      return rest as MoveRecord;
    });
  };
  return {
    ...snap,
    mainMoves: strip(snap.mainMoves) ?? [],
    variationMoves: strip(snap.variationMoves),
  };
}

export function saveStudySnapshot(snap: StudySnapshot): SaveStudySnapshotResult {
  try {
    let payload: StudySnapshot = snap;
    let json = JSON.stringify(payload);
    if (json.length > STUDY_SNAPSHOT_MAX_CHARS) {
      payload = slimStudySnapshot(snap);
      json = JSON.stringify(payload);
    }
    if (json.length > STUDY_SNAPSHOT_MAX_CHARS) {
      return 'too_large';
    }
    localStorage.setItem(STUDY_SESSION_KEY, json);
    return 'ok';
  } catch {
    return 'quota';
  }
}
