//! Key resolution & Tier 2 OS Keyring persistence for encrypted `.xqpack` assets.
//!
//! Key ID namespace:
//! - `0x0000` (`KEY_ID_DEV`): open-source/local development deterministic key (never production).
//! - `0x0001..=0x0FFF` (Tier 1): official offline assets derived from build-time CI secret
//!   `XIANGQIX_ASSET_KEY_SEED` (split XOR masks in `$OUT_DIR/asset_key_material.rs`).
//! - `0x1000..=0xFFFF` (Tier 2): member / cloud-issued keys stored in OS Keyring (`asset_keys_v1`)
//!   and never revoked on logout or membership expiration.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

mod generated {
    include!(concat!(env!("OUT_DIR"), "/asset_key_material.rs"));
}

const KEYRING_SERVICE: &str = "com.xiangqix.desktop";
const KEYRING_ACCOUNT: &str = "asset_keys_v1";
const VAULT_FALLBACK_FILE: &str = "keys.vault.json";
static VAULT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

struct Zeroize32([u8; 32]);

impl Drop for Zeroize32 {
    fn drop(&mut self) {
        for b in &mut self.0 {
            unsafe {
                std::ptr::write_volatile(b, 0);
            }
        }
        std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
    }
}

pub fn has_prod_seed() -> bool {
    generated::HAS_PROD_SEED
}

fn derive_prod_tier1_key(key_id: u32) -> Result<[u8; 32], String> {
    if !generated::HAS_PROD_SEED {
        return Err(format!(
            "当前构建未注入官方发行密钥（key_id={key_id}，开源自编译模式仅支持明文或 key_id=0 测试包）"
        ));
    }
    let mut seed = Zeroize32([0u8; 32]);
    for (i, dst) in seed.0.iter_mut().enumerate() {
        *dst = generated::SEED_MASK_A[i] ^ generated::SEED_MASK_B[i];
    }
    Ok(xiangqix_engine::derive_tier1_key(&seed.0, key_id))
}

fn env_override_pack_key() -> Option<Result<[u8; 32], String>> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let raw = std::env::var("XIANGQIX_PACK_KEY").ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(xiangqix_engine::parse_key_hex(trimmed))
}

pub fn is_tier1_key_id(key_id: u32) -> bool {
    (xiangqix_engine::KEY_ID_TIER1_MIN..=xiangqix_engine::KEY_ID_TIER1_MAX).contains(&key_id)
}

pub fn is_tier2_key_id(key_id: u32) -> bool {
    (xiangqix_engine::KEY_ID_TIER2_MIN..=xiangqix_engine::KEY_ID_TIER2_MAX).contains(&key_id)
}

/// Persistent Tier 2 key vault (`OS Keyring` in release builds + `0600` fallback file).
/// Keys stored here are NEVER removed on logout or membership expiration so locally
/// downloaded assets remain usable offline indefinitely.
pub struct AssetKeyVault;

impl AssetKeyVault {
    #[cfg(target_os = "macos")]
    fn keyring_entry() -> Option<keyring::Entry> {
        if cfg!(debug_assertions) {
            None
        } else {
            keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT).ok()
        }
    }

    #[cfg(not(target_os = "macos"))]
    fn keyring_entry() -> Option<keyring::Entry> {
        keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT).ok()
    }

    fn fallback_path(app: &AppHandle) -> Result<PathBuf, String> {
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("无法解析应用数据目录：{e}"))?
            .join("assets");
        Ok(dir.join(VAULT_FALLBACK_FILE))
    }

    fn read_map_from_file(path: &Path) -> BTreeMap<u32, String> {
        let Ok(raw) = fs::read_to_string(path) else {
            return BTreeMap::new();
        };
        serde_json::from_str::<BTreeMap<u32, String>>(&raw).unwrap_or_default()
    }

    fn write_map_to_file(path: &Path, map: &BTreeMap<u32, String>) -> Result<(), String> {
        let json = serde_json::to_string_pretty(map).map_err(|e| e.to_string())?;
        crate::download::atomic_write_bytes(path, json.as_bytes())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }

    fn load_map(app: &AppHandle) -> BTreeMap<u32, String> {
        if let Some(entry) = Self::keyring_entry() {
            if let Ok(raw) = entry.get_password() {
                if let Ok(parsed) = serde_json::from_str::<BTreeMap<u32, String>>(&raw) {
                    return parsed;
                }
            }
        }
        Self::fallback_path(app)
            .map(|p| Self::read_map_from_file(&p))
            .unwrap_or_default()
    }

    fn save_map(app: &AppHandle, map: &BTreeMap<u32, String>) -> Result<(), String> {
        let json = serde_json::to_string(map).map_err(|e| e.to_string())?;
        let fallback = Self::fallback_path(app)?;
        if let Some(entry) = Self::keyring_entry() {
            if entry.set_password(&json).is_ok() {
                let _ = fs::remove_file(&fallback);
                return Ok(());
            }
        }
        Self::write_map_to_file(&fallback, map)
    }

    pub fn save_key(app: &AppHandle, key_id: u32, key_hex: &str) -> Result<(), String> {
        let _ = xiangqix_engine::parse_key_hex(key_hex)?;
        let normalized = key_hex.trim().to_ascii_lowercase();
        let _guard = VAULT_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut map = Self::load_map(app);
        map.insert(key_id, normalized);
        Self::save_map(app, &map)
    }

    pub fn get_key(app: &AppHandle, key_id: u32) -> Option<[u8; 32]> {
        let map = Self::load_map(app);
        let hex = map.get(&key_id)?;
        xiangqix_engine::parse_key_hex(hex).ok()
    }

    pub fn get_key_keyring_only(key_id: u32) -> Option<[u8; 32]> {
        let entry = Self::keyring_entry()?;
        let raw = entry.get_password().ok()?;
        let map = serde_json::from_str::<BTreeMap<u32, String>>(&raw).ok()?;
        let hex = map.get(&key_id)?;
        xiangqix_engine::parse_key_hex(hex).ok()
    }

    pub fn has_key(app: &AppHandle, key_id: u32) -> bool {
        Self::get_key(app, key_id).is_some()
    }

    pub fn list_key_ids(app: &AppHandle) -> Vec<u32> {
        Self::load_map(app).keys().copied().collect()
    }
}

/// Resolves the 32-byte ChaCha20-Poly1305 key for `key_id` strictly in memory.
pub fn resolve_pack_key(app: Option<&AppHandle>, key_id: u32) -> Result<[u8; 32], String> {
    if key_id == xiangqix_engine::KEY_ID_DEV {
        return Ok(xiangqix_engine::derive_dev_key());
    }
    if is_tier1_key_id(key_id) {
        if generated::HAS_PROD_SEED {
            return derive_prod_tier1_key(key_id);
        }
        if let Some(env_res) = env_override_pack_key() {
            return env_res;
        }
        return derive_prod_tier1_key(key_id);
    }
    if is_tier2_key_id(key_id) {
        if let Some(app_handle) = app {
            if let Some(k) = AssetKeyVault::get_key(app_handle, key_id) {
                return Ok(k);
            }
        } else if let Some(k) = AssetKeyVault::get_key_keyring_only(key_id) {
            return Ok(k);
        }
        if let Some(env_res) = env_override_pack_key() {
            return env_res;
        }
        return Err(format!(
            "缺少会员/云端资产密钥（key_id={key_id}），请登录账号并在「引擎设置 → 官方资产包」中重新获取授权"
        ));
    }
    if let Some(env_res) = env_override_pack_key() {
        return env_res;
    }
    Err(format!("未知资产密钥槽位 key_id={key_id}"))
}

/// In-process key resolver for `--builtin-engine` UCI child execution (Dev + Tier 1).
pub fn builtin_uci_key_resolver() -> xiangqix_engine::uci::PackKeyResolver {
    std::sync::Arc::new(|key_id| resolve_pack_key(None, key_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    #[test]
    fn engine_derive_tier1_key_matches_sha2_reference() {
        let seed = [0xABu8; 32];
        let key_id = 42u32;
        let got = xiangqix_engine::derive_tier1_key(&seed, key_id);

        let mut h = Sha256::new();
        h.update(b"xiangqix-asset-key-v1:");
        h.update(seed);
        h.update(key_id.to_le_bytes());
        let expected: [u8; 32] = h.finalize().into();

        assert_eq!(got, expected);
    }

    #[test]
    fn dev_key_slot_resolves_and_unknown_tier2_rejects() {
        let dev = resolve_pack_key(None, xiangqix_engine::KEY_ID_DEV).expect("dev key");
        assert_eq!(dev, xiangqix_engine::derive_dev_key());

        // Tier 2 without app/env key must fail cleanly without leaking keys.
        if std::env::var_os("XIANGQIX_PACK_KEY").is_none() {
            let err = resolve_pack_key(None, xiangqix_engine::KEY_ID_TIER2_MIN).unwrap_err();
            assert!(err.contains("4096") || err.contains("密钥"));
        }

        if has_prod_seed() {
            let k1 = resolve_pack_key(None, xiangqix_engine::KEY_ID_TIER1_MIN)
                .expect("Tier 1 key must resolve when XIANGQIX_ASSET_KEY_SEED is compiled in");
            assert_ne!(k1, dev);
        }
    }

    /// 官方发行包的 seed 由 build.rs 拆成双掩码写入，运行时重组后必须能解开
    /// 真实内置的 key_id=1 资产。无 seed 的开源自编译构建跳过（仅支持明文/dev 包）。
    #[test]
    fn compiled_seed_unlocks_real_builtin_packs() {
        if !has_prod_seed() {
            return;
        }
        let key = resolve_pack_key(None, xiangqix_engine::KEY_ID_TIER1_MIN)
            .expect("Tier 1 key must resolve when XIANGQIX_ASSET_KEY_SEED is compiled in");
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
        let cases = [
            (root.join("nets/xiangqix_v7_0.xqpack"), "nnue"),
            (root.join("books/xiangqix_book_v7.xqpack"), "book"),
            (root.join("tablebase/xiangqix_tb_v7.xqpack"), "tb"),
        ];
        for (path, kind) in cases {
            if !path.is_file() {
                continue;
            }
            let data = fs::read(&path).expect("read builtin pack");
            let (hdr, plain) = xiangqix_engine::unpack_asset(&data, &key)
                .unwrap_or_else(|e| panic!("{} 解密失败：{e}", path.display()));
            assert_eq!(hdr.key_id, xiangqix_engine::KEY_ID_TIER1_MIN);
            assert_eq!(hdr.asset_kind.name(), kind);
            assert_eq!(plain.len(), hdr.plain_len as usize);
            println!("{}: decrypted {} bytes", path.display(), plain.len());
        }
    }

    #[test]
    fn vault_file_roundtrip_preserves_tier2_keys() {
        let dir = std::env::temp_dir().join(format!(
            "xq_vault_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let vault_path = dir.join("keys.vault.json");
        let mut map = BTreeMap::new();
        let sample_hex = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        map.insert(4096u32, sample_hex.to_string());
        AssetKeyVault::write_map_to_file(&vault_path, &map).unwrap();

        let loaded = AssetKeyVault::read_map_from_file(&vault_path);
        assert_eq!(loaded.get(&4096u32).map(String::as_str), Some(sample_hex));
        let _ = fs::remove_dir_all(&dir);
    }
}
