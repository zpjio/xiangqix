use std::env;
use std::fs;
use std::path::PathBuf;

fn parse_seed_hex(raw: &str) -> Result<[u8; 32], String> {
    let s = raw.trim();
    if s.len() != 64 {
        return Err(format!(
            "XIANGQIX_ASSET_KEY_SEED must be 64 hex chars, got {}",
            s.len()
        ));
    }
    let mut out = [0u8; 32];
    for i in 0..32 {
        out[i] = u8::from_str_radix(&s[i * 2..i * 2 + 2], 16)
            .map_err(|_| format!("XIANGQIX_ASSET_KEY_SEED invalid hex at byte {i}"))?;
    }
    Ok(out)
}

fn derive_split_mask(seed: &[u8; 32]) -> [u8; 32] {
    // Deterministic pure-std SplitMix64 stream so no raw 32-byte seed literal appears in binary.
    let mut state = 0x9e37_79b9_7f4a_7c15u64;
    for chunk in seed.chunks_exact(4) {
        let w = u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]) as u64;
        state ^= w.wrapping_mul(0xbf58_476d_1ce4_e5b9);
        state = state.rotate_left(19).wrapping_add(0x94d0_49bb_1331_11eb);
    }
    let mut mask = [0u8; 32];
    for i in 0..4 {
        state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^= z >> 31;
        mask[i * 8..i * 8 + 8].copy_from_slice(&z.to_le_bytes());
    }
    mask
}

fn format_byte_array(bytes: &[u8; 32]) -> String {
    let parts: Vec<String> = bytes.iter().map(|b| format!("0x{b:02x}")).collect();
    format!("[{}]", parts.join(", "))
}

fn generate_asset_key_material() {
    println!("cargo:rerun-if-env-changed=XIANGQIX_ASSET_KEY_SEED");
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR missing"));
    let dest = out_dir.join("asset_key_material.rs");

    let content = match env::var("XIANGQIX_ASSET_KEY_SEED") {
        Ok(raw) if !raw.trim().is_empty() => {
            let seed = parse_seed_hex(&raw).expect("invalid XIANGQIX_ASSET_KEY_SEED");
            let mask_a = derive_split_mask(&seed);
            let mut mask_b = [0u8; 32];
            for i in 0..32 {
                mask_b[i] = seed[i] ^ mask_a[i];
            }
            format!(
                "pub const HAS_PROD_SEED: bool = true;\n\
                 pub const SEED_MASK_A: [u8; 32] = {};\n\
                 pub const SEED_MASK_B: [u8; 32] = {};\n",
                format_byte_array(&mask_a),
                format_byte_array(&mask_b),
            )
        }
        _ => String::from(
            "pub const HAS_PROD_SEED: bool = false;\n\
             pub const SEED_MASK_A: [u8; 32] = [0u8; 32];\n\
             pub const SEED_MASK_B: [u8; 32] = [0u8; 32];\n",
        ),
    };

    fs::write(&dest, content).expect("failed to write asset_key_material.rs");
}

fn generate_entitlement_pubkey() {
    println!("cargo:rerun-if-env-changed=XIANGQIX_ENTITLEMENT_PUBKEY_HEX");
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR missing"));
    let dest = out_dir.join("entitlement_pubkey.rs");

    let content = match env::var("XIANGQIX_ENTITLEMENT_PUBKEY_HEX") {
        Ok(raw) if !raw.trim().is_empty() => {
            let pk = parse_seed_hex(&raw).expect("invalid XIANGQIX_ENTITLEMENT_PUBKEY_HEX");
            format!(
                "pub const HAS_ENTITLEMENT_PUBKEY: bool = true;\n\
                 pub const ENTITLEMENT_PUBKEY: [u8; 32] = {};\n",
                format_byte_array(&pk),
            )
        }
        _ => String::from(
            "pub const HAS_ENTITLEMENT_PUBKEY: bool = false;\n\
             pub const ENTITLEMENT_PUBKEY: [u8; 32] = [0u8; 32];\n",
        ),
    };

    fs::write(&dest, content).expect("failed to write entitlement_pubkey.rs");
}

fn embed_macos_dev_info_plist() {
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let profile = env::var("PROFILE").unwrap_or_default();
    if target_os == "macos" && profile == "debug" {
        let manifest_dir =
            PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR missing"));
        let plist = manifest_dir.join("Info.plist");
        println!("cargo:rerun-if-changed={}", plist.display());
        if plist.exists() {
            println!("cargo:rustc-link-arg-bins=-Wl,-sectcreate");
            println!("cargo:rustc-link-arg-bins=-Wl,__TEXT");
            println!("cargo:rustc-link-arg-bins=-Wl,__info_plist");
            println!("cargo:rustc-link-arg-bins=-Wl,{}", plist.display());
        }
    }
}

fn main() {
    generate_asset_key_material();
    generate_entitlement_pubkey();
    embed_macos_dev_info_plist();
    tauri_build::build()
}
