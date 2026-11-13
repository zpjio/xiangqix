//! Own scheme-pack format (not third-party `.skcc` / `Connect.dat`).

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::{BoardGeometry, ConnectSchemeMeta, GrayImage, Template};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SchemeTemplateEntry {
    /// FEN piece letter or `.` for empty.
    pub piece: String,
    /// Relative path under the scheme directory (typically `*.pgm`).
    pub file: String,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MoveGesture {
    #[default]
    Click,
    Drag,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SchemeHealthLevel {
    Ok,
    Warn,
    Fail,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SchemeHealthReport {
    pub level: SchemeHealthLevel,
    pub message: String,
    pub piece_count: u32,
    pub template_count: u32,
    #[serde(default)]
    pub reasons: Vec<String>,
}

impl SchemeHealthReport {
    pub fn ok(message: impl Into<String>, piece_count: u32, template_count: u32) -> Self {
        Self {
            level: SchemeHealthLevel::Ok,
            message: message.into(),
            piece_count,
            template_count,
            reasons: Vec::new(),
        }
    }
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
    #[serde(default)]
    pub lock_client_size: bool,
    #[serde(default)]
    pub move_gesture: MoveGesture,
    #[serde(default)]
    pub created_at_unix: Option<u64>,
    #[serde(default)]
    pub updated_at_unix: Option<u64>,
    #[serde(default)]
    pub last_health: Option<SchemeHealthReport>,
}

impl SchemeManifest {
    pub fn new(name: impl Into<String>, platform: impl Into<String>) -> Self {
        let now = unix_now();
        Self {
            name: name.into(),
            platform: platform.into(),
            origin_x: None,
            origin_y: None,
            cell_w: None,
            cell_h: None,
            window_w: None,
            window_h: None,
            templates: Vec::new(),
            template_hashes: Default::default(),
            lock_client_size: true,
            move_gesture: MoveGesture::Click,
            created_at_unix: Some(now),
            updated_at_unix: Some(now),
            last_health: None,
        }
    }

    pub fn geometry(&self) -> Option<BoardGeometry> {
        match (self.origin_x, self.origin_y, self.cell_w, self.cell_h) {
            (Some(ox), Some(oy), Some(cw), Some(ch)) if cw > 0 && ch > 0 => Some(BoardGeometry {
                origin_x: ox,
                origin_y: oy,
                cell_w: cw,
                cell_h: ch,
            }),
            _ => None,
        }
    }

    pub fn touch_updated(&mut self) {
        self.updated_at_unix = Some(unix_now());
    }
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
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

    let geometry = manifest.geometry();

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
    manifest.touch_updated();
    save_manifest(dir, manifest)?;
    Ok(path)
}

/// Default root for read-only repo skeletons (`XIANGQIX_SCHEMES`).
pub fn default_schemes_root() -> PathBuf {
    if let Ok(p) = std::env::var("XIANGQIX_SCHEMES") {
        return PathBuf::from(p);
    }
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    for c in [
        cwd.join("schemes"),
        cwd.join("../../schemes"),
        cwd.join("../../../schemes"),
    ] {
        if c.is_dir() {
            return c;
        }
    }
    cwd.join("schemes")
}

/// User-writable schemes (`XIANGQIX_SCHEMES_USER` or app-data style).
pub fn default_user_schemes_root() -> PathBuf {
    if let Ok(p) = std::env::var("XIANGQIX_SCHEMES_USER") {
        return PathBuf::from(p);
    }
    if let Some(data) = std::env::var_os("XDG_DATA_HOME") {
        return PathBuf::from(data).join("xiangqix").join("schemes-user");
    }
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("xiangqix")
            .join("schemes-user");
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        return PathBuf::from(appdata).join("xiangqix").join("schemes-user");
    }
    std::env::temp_dir().join("xiangqix-schemes-user")
}

fn slugify(name: &str) -> String {
    let mut s: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else if c.is_whitespace() || c == '-' || c == '_' {
                '-'
            } else {
                '_'
            }
        })
        .collect();
    while s.contains("--") {
        s = s.replace("--", "-");
    }
    let s = s.trim_matches('-').to_string();
    if s.is_empty() {
        format!("scheme-{}", unix_now())
    } else {
        s
    }
}

/// Allocate a unique directory under the user schemes root.
pub fn allocate_user_scheme_dir(user_root: &Path, display_name: &str) -> Result<PathBuf, String> {
    fs::create_dir_all(user_root).map_err(|e| e.to_string())?;
    let base = slugify(display_name);
    for i in 0..1000 {
        let name = if i == 0 {
            base.clone()
        } else {
            format!("{base}-{i}")
        };
        let dir = user_root.join(&name);
        if !dir.exists() {
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            return Ok(dir);
        }
    }
    Err("无法分配方案目录名".into())
}

pub fn delete_scheme_dir(dir: &Path) -> Result<(), String> {
    if !dir.join("manifest.json").is_file() {
        return Err("不是有效的方案目录".into());
    }
    fs::remove_dir_all(dir).map_err(|e| format!("删除方案失败: {e}"))
}

/// Structural + optional dry-run health check.
pub fn evaluate_scheme_health(
    manifest: &SchemeManifest,
    templates: &[Template],
    dry_run_piece_count: Option<u32>,
    current_frame_size: Option<(u32, u32)>,
) -> SchemeHealthReport {
    let mut reasons: Vec<String> = Vec::new();
    let template_count = templates.len() as u32;

    if templates.is_empty() && manifest.templates.is_empty() {
        reasons.push("没有棋子模板，请重新拍摄开局".into());
    }

    let geo = manifest.geometry();
    match geo {
        None => reasons.push("缺少棋盘定位（原点/格宽）".into()),
        Some(g) if g.cell_w == 0 || g.cell_h == 0 => {
            reasons.push("格宽或格高无效".into());
        }
        Some(_) => {}
    }

    if let (Some(g), Some((fw, fh))) = (geo, current_frame_size) {
        let right = g.origin_x.saturating_add(9 * g.cell_w);
        let bottom = g.origin_y.saturating_add(10 * g.cell_h);
        if right > fw || bottom > fh {
            reasons.push("标定点超出窗口客户区".into());
        }
    }

    let hard = !reasons.is_empty()
        && reasons.iter().any(|r| {
            r.contains("没有棋子")
                || r.contains("缺少棋盘")
                || r.contains("无效")
                || r.contains("超出")
        });

    let mut soft = Vec::new();
    let unique_pieces: std::collections::BTreeSet<char> =
        templates.iter().map(|t| t.piece).collect();
    if !templates.is_empty() && unique_pieces.len() < 8 {
        soft.push(format!(
            "模板种类偏少（{} 种），识别可能不稳",
            unique_pieces.len()
        ));
    }

    if let Some(pc) = dry_run_piece_count {
        if pc < 20 {
            soft.push(format!("干跑只认出 {pc} 子，建议重新拍摄"));
        }
    }

    if manifest.lock_client_size {
        if let (Some(ew), Some(eh), Some((cw, ch))) =
            (manifest.window_w, manifest.window_h, current_frame_size)
        {
            if ew != cw || eh != ch {
                soft.push(format!(
                    "窗口尺寸已变（方案 {ew}×{eh}，当前 {cw}×{ch}），建议重新拍摄"
                ));
            }
        }
    }

    reasons.extend(soft.clone());

    if hard || (templates.is_empty() && manifest.templates.is_empty()) || geo.is_none() {
        return SchemeHealthReport {
            level: SchemeHealthLevel::Fail,
            message: "方案不合格，请重新定位或拍摄".into(),
            piece_count: dry_run_piece_count.unwrap_or(0),
            template_count,
            reasons,
        };
    }

    if !soft.is_empty() {
        return SchemeHealthReport {
            level: SchemeHealthLevel::Warn,
            message: "方案可能不稳定，建议重新修改后再连".into(),
            piece_count: dry_run_piece_count.unwrap_or(0),
            template_count,
            reasons,
        };
    }

    SchemeHealthReport::ok(
        "方案看起来正常",
        dry_run_piece_count.unwrap_or(0),
        template_count,
    )
}

/// Export scheme directory to a zip file (own format; not `.skcc`).
pub fn export_scheme_zip(scheme_dir: &Path, zip_path: &Path) -> Result<(), String> {
    if !scheme_dir.join("manifest.json").is_file() {
        return Err("不是有效的方案目录".into());
    }
    let file = fs::File::create(zip_path).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipWriter::new(file);
    let opts = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    add_dir_to_zip(&mut zip, scheme_dir, scheme_dir, opts)?;
    zip.finish().map_err(|e| e.to_string())?;
    Ok(())
}

fn add_dir_to_zip<W: Write + std::io::Seek>(
    zip: &mut zip::ZipWriter<W>,
    root: &Path,
    dir: &Path,
    opts: zip::write::SimpleFileOptions,
) -> Result<(), String> {
    for ent in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let ent = ent.map_err(|e| e.to_string())?;
        let path = ent.path();
        let rel = path
            .strip_prefix(root)
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .replace('\\', "/");
        if path.is_dir() {
            let name = if rel.ends_with('/') {
                rel
            } else {
                format!("{rel}/")
            };
            zip.add_directory(name, opts).map_err(|e| e.to_string())?;
            add_dir_to_zip(zip, root, &path, opts)?;
        } else {
            let mut f = fs::File::open(&path).map_err(|e| e.to_string())?;
            let mut buf = Vec::new();
            f.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            zip.start_file(rel, opts).map_err(|e| e.to_string())?;
            zip.write_all(&buf).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Import a scheme zip into `user_root`; returns the new directory.
pub fn import_scheme_zip(zip_path: &Path, user_root: &Path) -> Result<PathBuf, String> {
    let file = fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    let stem = zip_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("imported");
    let dest = allocate_user_scheme_dir(user_root, stem)?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry
            .enclosed_name()
            .ok_or_else(|| "zip 内含非法路径".to_string())?
            .to_path_buf();
        let out = dest.join(&name);
        if entry.is_dir() {
            fs::create_dir_all(&out).map_err(|e| e.to_string())?;
        } else {
            if let Some(parent) = out.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut outfile = fs::File::create(&out).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut outfile).map_err(|e| e.to_string())?;
        }
    }
    if !dest.join("manifest.json").is_file() {
        let _ = fs::remove_dir_all(&dest);
        return Err("zip 中缺少 manifest.json".into());
    }
    Ok(dest)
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

        let mut man = SchemeManifest::new("demo", "custom");
        man.origin_x = Some(0);
        man.origin_y = Some(0);
        man.cell_w = Some(8);
        man.cell_h = Some(8);
        man.templates = vec![SchemeTemplateEntry {
            piece: "R".into(),
            file: "templates/R.pgm".into(),
        }];
        save_manifest(&dir, &man).unwrap();

        let loaded = load_scheme_pack(&dir).unwrap();
        assert_eq!(loaded.templates.len(), 1);
        assert_eq!(loaded.templates[0].piece, 'R');
        assert_eq!(loaded.geometry.unwrap().cell_w, 8);

        man.cell_w = Some(16);
        save_template_pgm(&dir, 'r', &GrayImage::new(2, 2, 40), &mut man).unwrap();
        let loaded2 = load_scheme_pack(&dir).unwrap();
        assert_eq!(loaded2.templates.len(), 2);

        // Only 2 piece kinds → soft warn is expected; hard fail only without templates.
        let health = evaluate_scheme_health(&loaded2.manifest, &loaded2.templates, Some(32), None);
        assert_ne!(health.level, SchemeHealthLevel::Fail);

        let zip_path = env::temp_dir().join(format!("xq_scheme_{}.zip", std::process::id()));
        export_scheme_zip(&dir, &zip_path).unwrap();
        let user = env::temp_dir().join(format!("xq_user_schemes_{}", std::process::id()));
        let _ = fs::remove_dir_all(&user);
        let imported = import_scheme_zip(&zip_path, &user).unwrap();
        assert!(imported.join("manifest.json").is_file());

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&user);
        let _ = fs::remove_file(&zip_path);
    }

    #[test]
    fn health_fails_without_templates() {
        let man = SchemeManifest::new("empty", "custom");
        let h = evaluate_scheme_health(&man, &[], None, None);
        assert_eq!(h.level, SchemeHealthLevel::Fail);
    }
}
