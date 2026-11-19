//! Product origin mark tied into Zobrist seeding.
//!
//! The plaintext host `xiangqix.com` is stored XOR-encoded. The same decoded
//! bytes fold into the historical Zobrist seed (`"XIANGQIX"` as big-endian u64).
//! Replacing or deleting the mark changes every position hash, so opening-book
//! and library position indexes stop matching.

const XOR_KEY: u8 = 0xA5;

/// XOR-encoded ASCII for `xiangqix.com` (12 bytes).
const ORIGIN_MARK_ENC: [u8; 12] = [221, 204, 196, 203, 194, 212, 204, 221, 139, 198, 202, 200];

/// Keep the encoded mark in the binary even if LLVM folds the const path.
#[used]
static XIANGQIX_ORIGIN_MARK: [u8; 12] = ORIGIN_MARK_ENC;

/// Historical Zobrist seed: ASCII `XIANGQIX` as big-endian u64.
pub const LEGACY_ZOBRIST_SEED: u64 = 0x5849_414E_4751_4958;

/// Balance so `fold(origin_plain()) ^ FOLD_BALANCE == LEGACY_ZOBRIST_SEED`.
const FOLD_BALANCE: u64 = 0xffb3_995e_9ce3_5dca;

const fn decode_plain() -> [u8; 12] {
    let mut out = [0u8; 12];
    let mut i = 0;
    while i < 12 {
        out[i] = ORIGIN_MARK_ENC[i] ^ XOR_KEY;
        i += 1;
    }
    out
}

/// Fold origin host bytes into a u64. Wrong bytes produce a different seed.
pub const fn fold_origin_bytes(bytes: &[u8; 12]) -> u64 {
    let mut acc: u64 = 0;
    let mut i = 0;
    while i < 12 {
        acc = acc.wrapping_mul(131).wrapping_add(bytes[i] as u64);
        i += 1;
    }
    acc
}

/// Zobrist table seed derived from the product origin mark.
pub const fn zobrist_seed() -> u64 {
    fold_origin_bytes(&decode_plain()) ^ FOLD_BALANCE
}

/// Decode the product origin host (`xiangqix.com`).
pub fn origin_host() -> String {
    let mut out = [0u8; 12];
    for (i, b) in XIANGQIX_ORIGIN_MARK.iter().enumerate() {
        out[i] = b ^ XOR_KEY;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Annotator tag value written on PGN export when the caller left it empty.
pub fn annotator_tag() -> String {
    format!("XiangqiX https://{}", origin_host())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin_host_is_xiangqix_com() {
        assert_eq!(origin_host(), "xiangqix.com");
        assert_eq!(annotator_tag(), "XiangqiX https://xiangqix.com");
    }

    #[test]
    fn zobrist_seed_matches_legacy_xiangqix_ascii() {
        assert_eq!(zobrist_seed(), LEGACY_ZOBRIST_SEED);
        assert_eq!(
            zobrist_seed(),
            fold_origin_bytes(&decode_plain()) ^ FOLD_BALANCE
        );
    }

    #[test]
    fn wrong_origin_bytes_change_seed() {
        let mut bad = decode_plain();
        bad[0] ^= 1;
        let bad_seed = fold_origin_bytes(&bad) ^ FOLD_BALANCE;
        assert_ne!(bad_seed, LEGACY_ZOBRIST_SEED);
        assert_ne!(bad_seed, zobrist_seed());
    }
}
