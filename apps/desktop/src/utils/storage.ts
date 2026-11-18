import { INITIAL_LIBRARY_GAMES } from '../data/catalogRegistry';
import type {
  LibraryFolder,
  LibraryGameItem,
  MistakeCardItem,
} from '../types/xiangqi';

export const LIBRARY_STORAGE_KEY = 'xiangqix_library_v1';
export const FOLDERS_STORAGE_KEY = 'xiangqix_folders_v1';
export const MISTAKES_STORAGE_KEY = 'xiangqix_mistakes_v1';
export const BUILTIN_META_OVERRIDES_KEY = 'xiangqix_builtin_library_meta_v1';

export interface BuiltinLibraryOverride {
  isFavorite?: boolean;
  folderIds?: string[];
  tags?: string[];
  deleted?: boolean;
}

function safeSetLocalStorage(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

export function readBuiltinLibraryOverrides(): Record<string, BuiltinLibraryOverride> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(BUILTIN_META_OVERRIDES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, BuiltinLibraryOverride>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function writeBuiltinLibraryOverrides(
  overrides: Record<string, BuiltinLibraryOverride>
): void {
  safeSetLocalStorage(BUILTIN_META_OVERRIDES_KEY, overrides);
}

export function getBuiltinLibraryGamesWithOverrides(): LibraryGameItem[] {
  const overrides = readBuiltinLibraryOverrides();
  const items: LibraryGameItem[] = [];
  for (const g of INITIAL_LIBRARY_GAMES) {
    const ov = overrides[g.id];
    if (ov?.deleted) continue;
    items.push({
      ...g,
      isFavorite: ov?.isFavorite !== undefined ? ov.isFavorite : g.isFavorite,
      ...(ov?.folderIds ? { folderIds: ov.folderIds } : {}),
      ...(ov?.tags ? { tags: ov.tags } : {}),
    });
  }
  return items;
}

export function readStoredLibraryGames(): LibraryGameItem[] {
  return getBuiltinLibraryGamesWithOverrides();
}

export function writeStoredLibraryGames(_games: LibraryGameItem[]): void {
  // 桌面端用户自存/导入对局持久化在 Rust/SQLite (games.sqlite)；内置条目覆盖写入 BUILTIN_META_OVERRIDES_KEY
}

export function readStoredFolders(): LibraryFolder[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(FOLDERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (f): f is LibraryFolder =>
        Boolean(f && typeof f.id === 'string' && typeof f.name === 'string' && f.kind === 'custom')
    );
  } catch {
    return [];
  }
}

export function writeStoredFolders(folders: LibraryFolder[]): void {
  const customOnly = folders.filter((f) => f.kind === 'custom');
  safeSetLocalStorage(FOLDERS_STORAGE_KEY, customOnly);
}

export function readStoredMistakeCards(): MistakeCardItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(MISTAKES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (c): c is MistakeCardItem =>
        Boolean(
          c &&
            typeof c.id === 'string' &&
            typeof c.fen === 'string' &&
            c.wrongMove?.from &&
            c.wrongMove?.to &&
            c.bestMove?.from &&
            c.bestMove?.to
        )
    );
  } catch {
    return [];
  }
}

export function writeStoredMistakeCards(cards: MistakeCardItem[]): void {
  safeSetLocalStorage(MISTAKES_STORAGE_KEY, cards);
}
