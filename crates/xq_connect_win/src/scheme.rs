//! Own scheme-pack format (not Shark `.skcc` / `Connect.dat`).

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::{BoardGeometry, ConnectSchemeMeta, GrayImage, Template};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SchemeTemplateEntry {
    /// FEN piece letter or `.` for empty.
    pub piece: String,
    /// Relative path under the scheme directory (typically `*.pgm`).
    pub file: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SchemeManifest {
    pub name: String,
    pub platform: String,
    #[serde(default)]
    pub origin_x: Option<u32>,
    #[serde(default)]
    pub origin_y: Option<u32>,
    #[serde(default)]
    pub cell_w: Option<u32>,
    #[serde(default)]
    pub cell_h: Option<u32>,
    #[serde(default)]
    pub window_w: Option<u32>,
    #[serde(default)]
    pub window_h: Option<u32>,
    #[serde(default)]
    pub templates: Vec<SchemeTemplateEntry>,
    /// Optional content hashes for acceptance notes (hex or any string).
    #[serde(default)]
    pub template_hashes: std::collections::BTreeMap<String, String>,
}

#[derive(Clone, Debug)]
pub struct LoadedScheme {
    pub meta: ConnectSchemeMeta,
    pub manifest: SchemeManifest,
    pub templates: Vec<Template>,
    pub geometry: Option<BoardGeometry>,
}

pub fn load_scheme_pack(dir: &Path) -> Result<LoadedScheme, String> {
    let manifest_path = dir.join("manifest.json");
    let raw = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("read {}: {e}", manifest_path.display()))?;
    let manifest: SchemeManifest =
        serde_json::from_str(&raw).map_err(|e| format!("parse manifest.json: {e}"))?;

    let mut templates = Vec::new();
    for entry in &manifest.templates {
        let piece = entry
            .piece
            .chars()
            .next()
            .ok_or_else(|| format!("empty piece in {}", entry.file))?;
        let path = dir.join(&entry.file);
        let image = load_pgm(&path)?;
        templates.push(Template {
            id: entry.piece.clone(),
            piece,
            image,
        });
    }

    let geometry = match (
        manifest.origin_x,
        manifest.origin_y,
        manifest.cell_w,
        manifest.cell_h,
    ) {
        (Some(ox), Some(oy), Some(cw), Some(ch)) if cw > 0 && ch > 0 => Some(BoardGeometry {
            origin_x: ox,
            origin_y: oy,
            cell_w: cw,
            cell_h: ch,
        }),
        _ => None,
    };

    Ok(LoadedScheme {
        meta: ConnectSchemeMeta {
            name: manifest.name.clone(),
            platform: manifest.platform.clone(),
            templates_dir: dir.to_string_lossy().into_owned(),
        },
        manifest,
        templates,
        geometry,
    })
}

/// List immediate child dirs that contain `manifest.json`.
pub fn list_scheme_dirs(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let Ok(rd) = fs::read_dir(root) else {
        return out;
    };
    for ent in rd.flatten() {
        let path = ent.path();
        if path.is_dir() && path.join("manifest.json").is_file() {
            out.push(path);
        }
    }
    out.sort();
    out
}

pub fn save_manifest(dir: &Path, manifest: &SchemeManifest) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let path = dir.join("manifest.json");
    let raw = serde_json::to_string_pretty(manifest).map_err(|e| e.to_string())?;
    fs::write(&path, raw).map_err(|e| format!("write {}: {e}", path.display()))
}

/// Save a template as PGM and append/update the manifest entry.
pub fn save_template_pgm(
    dir: &Path,
    piece: char,
    image: &GrayImage,
    manifest: &mut SchemeManifest,
) -> Result<PathBuf, String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmpl_dir = dir.join("templates");
    fs::create_dir_all(&tmpl_dir).map_err(|e| e.to_string())?;
    let file_name = format!("{piece}.pgm");
    let rel = format!("templates/{file_name}");
    let path = dir.join(&rel);
    save_pgm(&path, image)?;

    let piece_s = piece.to_string();
    if let Some(existing) = manifest.templates.iter_mut().find(|t| t.piece == piece_s) {
        existing.file = rel.clone();
    } else {
        manifest.templates.push(SchemeTemplateEntry {
            piece: piece_s,
            file: rel,
        });
    }
    save_manifest(dir, manifest)?;
    Ok(path)
}

pub fn load_pgm(path: &Path) -> Result<GrayImage, String> {
    let bytes = fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    parse_pgm(&bytes)
}

pub fn save_pgm(path: &Path, image: &GrayImage) -> Result<(), String> {
    let mut out = format!("P5\n{} {}\n255\n", image.width, image.height).into_bytes();
    out.extend_from_slice(&image.pixels);
    fs::write(path, out).map_err(|e| format!("write {}: {e}", path.display()))
}

fn parse_pgm(bytes: &[u8]) -> Result<GrayImage, String> {
    let mut i = 0usize;
    let magic = read_token(bytes, &mut i)?;
    if magic != "P5" {
        return Err(format!("expected P5 PGM, got {magic}"));
    }
    let w: u32 = read_token(bytes, &mut i)?
        .parse()
        .map_err(|_| "bad PGM width".to_string())?;
    let h: u32 = read_token(bytes, &mut i)?
        .parse()
        .map_err(|_| "bad PGM height".to_string())?;
    let maxv: u32 = read_token(bytes, &mut i)?
        .parse()
        .map_err(|_| "bad PGM maxval".to_string())?;
    if maxv != 255 {
        return Err(format!("only maxval 255 supported, got {maxv}"));
    }
    // Single whitespace after maxval
    if i < bytes.len() && matches!(bytes[i], b' ' | b'\n' | b'\r' | b'\t') {
        i += 1;
    }
    let need = (w as usize).saturating_mul(h as usize);
    if bytes.len() - i < need {
        return Err("truncated PGM pixel data".into());
    }
    Ok(GrayImage {
        width: w,
        height: h,
        pixels: bytes[i..i + need].to_vec(),
    })
}

fn read_token(bytes: &[u8], i: &mut usize) -> Result<String, String> {
    loop {
        while *i < bytes.len() && matches!(bytes[*i], b' ' | b'\n' | b'\r' | b'\t') {
            *i += 1;
        }
        if *i < bytes.len() && bytes[*i] == b'#' {
            while *i < bytes.len() && bytes[*i] != b'\n' {
                *i += 1;
            }
            continue;
        }
        break;
    }
    let start = *i;
    while *i < bytes.len() && !matches!(bytes[*i], b' ' | b'\n' | b'\r' | b'\t') {
        *i += 1;
    }
    if start == *i {
        return Err("unexpected EOF in PGM header".into());
    }
    String::from_utf8(bytes[start..*i].to_vec()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;

    #[test]
    fn pgm_roundtrip_and_load_pack() {
        let dir = env::temp_dir().join(format!("xq_scheme_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("templates")).unwrap();

        let img = GrayImage::new(3, 3, 200);
        save_pgm(&dir.join("templates/R.pgm"), &img).unwrap();

        let mut man = SchemeManifest {
            name: "demo".into(),
            platform: "custom".into(),
            origin_x: Some(0),
            origin_y: Some(0),
            cell_w: Some(8),
            cell_h: Some(8),
            window_w: None,
            window_h: None,
            templates: vec![SchemeTemplateEntry {
                piece: "R".into(),
                file: "templates/R.pgm".into(),
            }],
            template_hashes: Default::default(),
        };
        save_manifest(&dir, &man).unwrap();

        let loaded = load_scheme_pack(&dir).unwrap();
        assert_eq!(loaded.templates.len(), 1);
        assert_eq!(loaded.templates[0].piece, 'R');
        assert_eq!(loaded.geometry.unwrap().cell_w, 8);

        man.cell_w = Some(16);
        save_template_pgm(&dir, 'r', &GrayImage::new(2, 2, 40), &mut man).unwrap();
        let loaded2 = load_scheme_pack(&dir).unwrap();
        assert_eq!(loaded2.templates.len(), 2);
        let _ = fs::remove_dir_all(&dir);
    }
}
