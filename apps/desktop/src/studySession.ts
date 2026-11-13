import type { Camp, GameMetadata, MoveRecord, Piece } from './types/xiangqi';

export const STUDY_SESSION_KEY = 'xiangqix_study_session_v1';
export const CHALLENGE_SOLVED_KEY = 'xiangqix_challenges_solved_v1';

export type StudySnapshot = {
  pieces: Piece[];
  basePieces: Piece[];
  baseTurn: Camp;
  turn: Camp;
  mainMoves: MoveRecord[];
  variationMoves: MoveRecord[] | null;
  branchOriginPly: number | null;
  ply: number;
  metadata: GameMetadata;
  activeLibraryGameId: number | null;
  flipped: boolean;
};

export function loadStudySnapshot(): StudySnapshot | null {
  try {
    const raw = localStorage.getItem(STUDY_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StudySnapshot;
    if (!parsed || !Array.isArray(parsed.pieces) || !Array.isArray(parsed.mainMoves)) {
      return null;
    }
    return parsed;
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

export function loadSolvedChallengeIds(): string[] {
  try {
    const raw = localStorage.getItem(CHALLENGE_SOLVED_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function saveSolvedChallengeIds(ids: string[]): void {
  try {
    localStorage.setItem(CHALLENGE_SOLVED_KEY, JSON.stringify(ids));
  } catch {
    /* quota */
  }
}
