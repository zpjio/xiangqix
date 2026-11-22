/**
 * Product URLs & update manifest configuration for 象棋X desktop.
 *
 * Update manifest JSON (hosted at UPDATE_MANIFEST_URL):
 * ```json
 * {
 *   "version": "1.0.1",
 *   "downloadUrl": "https://xiangqix.com",
 *   "platforms": { "macos": "...", "windows": "...", "linux": "..." },
 *   "notes": ""
 * }
 * ```
 * `platforms.<os>` and `downloadUrl` override DOWNLOAD_URL when non-empty https:// URLs.
 */

/** Official website (官网). */
export const WEBSITE_URL = "https://xiangqix.com";

export const WEBSITE_LABEL = "xiangqix.com";

/** Legal terms & privacy policy URLs (用户协议 / 隐私政策). */
export const TERMS_URL = "https://xiangqix.com/terms";

export const PRIVACY_URL = "https://xiangqix.com/privacy";

/** External UCI / UCCI engines guide URL on the official website. */
export const ENGINES_GUIDE_URL = "https://xiangqix.com/engines";

/** Customer support / 联系客服 (mailto, chat page, or form). */
export const SUPPORT_URL = "";

export const SUPPORT_LABEL = "联系客服";

/**
 * Fallback download page when the manifest has no `downloadUrl`.
 */
export const DOWNLOAD_URL = "https://xiangqix.com";

/**
 * Remote version.json for lightweight update checks.
 * Mirrored in `src-tauri/src/app_update.rs` — keep both in sync.
 */
export const UPDATE_MANIFEST_URL = "https://xiangqix.com/version.json";

export function hasUrl(url: string): boolean {
  return url.trim().length > 0;
}
