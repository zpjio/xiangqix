/**
 * Product marketing / support URLs for 象棋X desktop.
 *
 * Leave empty until the official site / support channel / download page
 * and update manifest are published. UI disables buttons when empty.
 *
 * Update manifest JSON (hosted at UPDATE_MANIFEST_URL):
 * ```json
 * { "version": "1.0.1", "downloadUrl": "", "notes": "" }
 * ```
 * `downloadUrl` overrides DOWNLOAD_URL when non-empty.
 */

/** Official website (官网). */
export const WEBSITE_URL = "";

/** Customer support / 联系客服 (mailto, chat page, or form). */
export const SUPPORT_URL = "";

export const SUPPORT_LABEL = "联系客服";

/**
 * Fallback download page when the manifest has no `downloadUrl`.
 * Filled in later when the release channel is ready.
 */
export const DOWNLOAD_URL = "";

/**
 * Remote version.json for lightweight update checks.
 * Mirrored in `src-tauri/src/app_update.rs` — keep both in sync.
 */
export const UPDATE_MANIFEST_URL = "";

export function hasUrl(url: string): boolean {
  return url.trim().length > 0;
}
