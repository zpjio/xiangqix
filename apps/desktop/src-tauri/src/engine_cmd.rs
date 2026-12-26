use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, AppHandle, Emitter, State};
use xq_cloudbook::{query_board_at, CloudQueryResult, DEFAULT_CLOUD_ADDR};
use xq_pgn::Game;
use xq_rules::{Move, Position, START_FEN};
use xq_uci_host_desktop::{
    engine_dir, resolve_default_engine, EngineConfig, EngineControl, EngineHost, EngineProtocol,
    HostError,
};
use xq_uci_wire::{EngineLine, EngineOption, Score, ScoreBound};

pub const BUILTIN_ENGINE_ID: &str = "builtin://xiangqix-engine";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ResolvedEngine {
    Builtin,
    External(PathBuf),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SlotId {
    Primary,
    Secondary,
}

impl SlotId {
    fn as_str(self) -> &'static str {
        match self {
            SlotId::Primary => "primary",
            SlotId::Secondary => "secondary",
        }
    }

    fn info_event(self) -> &'static str {
        match self {
            SlotId::Primary => "engine://info",
            SlotId::Secondary => "engine://secondary-info",
        }
    }

    fn bestmove_event(self) -> &'static str {
        match self {
            SlotId::Primary => "engine://bestmove",
            SlotId::Secondary => "engine://secondary-bestmove",
        }
    }

    fn label(self) -> &'static str {
        match self {
            SlotId::Primary => "主引擎",
            SlotId::Secondary => "第二引擎",
        }
    }
}

pub struct EngineSlot {
    pub slot: SlotId,
    pub host: Mutex<Option<EngineHost>>,
    pub ctrl: Mutex<Option<EngineControl>>,
    /// Bumped to cancel in-flight stream loops.
    pub stream_gen: AtomicU64,
    pub program: Mutex<Option<PathBuf>>,
    pub explicit_builtin: AtomicBool,
    pub working_dir: Mutex<Option<PathBuf>>,
    pub eval_file: Mutex<Option<String>>,
    pub protocol_pref: Mutex<Option<EngineProtocol>>,
    pub detected_protocol: Mutex<Option<EngineProtocol>>,
    pub engine_name: Mutex<Option<String>>,
}

impl EngineSlot {
    fn new(slot: SlotId) -> Self {
        Self {
            slot,
            host: Mutex::new(None),
            ctrl: Mutex::new(None),
            stream_gen: AtomicU64::new(0),
            program: Mutex::new(None),
            explicit_builtin: AtomicBool::new(false),
            working_dir: Mutex::new(None),
            eval_file: Mutex::new(None),
            protocol_pref: Mutex::new(None),
            detected_protocol: Mutex::new(None),
            engine_name: Mutex::new(None),
        }
    }

    fn configured_program(&self) -> Option<PathBuf> {
        self.program
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .filter(|p| p.exists())
    }

    pub(crate) fn resolve_target(&self) -> Result<ResolvedEngine, String> {
        if self.explicit_builtin.load(Ordering::SeqCst) {
            return Ok(ResolvedEngine::Builtin);
        }
        let explicit = self.configured_program();
        match self.slot {
            SlotId::Primary => {
                if let Some(p) = explicit {
                    Ok(ResolvedEngine::External(p))
                } else if let Some(p) = resolve_default_engine() {
                    Ok(ResolvedEngine::External(p))
                } else {
                    Ok(ResolvedEngine::Builtin)
                }
            }
            SlotId::Secondary => explicit
                .map(ResolvedEngine::External)
                .ok_or_else(|| "未配置第二引擎。请在设置中选择本机可执行文件。".to_string()),
        }
    }

    fn shutdown(&self) {
        self.stream_gen.fetch_add(1, Ordering::SeqCst);
        stop_ctrl(&self.ctrl);
        if let Ok(mut guard) = self.ctrl.lock() {
            *guard = None;
        }
        if let Ok(mut guard) = self.host.lock() {
            if let Some(old) = guard.take() {
                let _ = old.quit();
            }
        }
    }
}

#[derive(Clone, Debug)]
pub struct ResourceBudget {
    pub threads: Option<u32>,
    pub hash_mb: Option<u32>,
    pub split_on_dual: bool,
}

impl Default for ResourceBudget {
    fn default() -> Self {
        Self {
            threads: None,
            hash_mb: None,
            split_on_dual: true,
        }
    }
}

pub struct EngineState {
    pub primary: EngineSlot,
    pub secondary: EngineSlot,
    pub budget: Mutex<ResourceBudget>,
    pub dual_active: AtomicBool,
    pub last_was_split: AtomicBool,
    pub link_observe_active: AtomicBool,
    /// Bumped to cancel in-flight whole-game review loops.
    pub review_gen: AtomicU64,
    /// Verified path to bundled builtin `.xqnn` (not user `EvalFile` for external engines).
    pub builtin_eval_file: Mutex<Option<PathBuf>>,
    pub builtin_eval_error: Mutex<Option<String>>,
    /// Verified path and loaded handle to bundled official `.xqbook` opening book.
    pub builtin_book_file: Mutex<Option<PathBuf>>,
    pub builtin_book: Mutex<Option<Arc<xiangqix_engine::OpeningBook>>>,
    /// Verified directory containing bundled `.xqtb` endgame tablebase shards,
    /// or path to an encrypted `.xqpack` tablebase bundle.
    pub builtin_tb_dir: Mutex<Option<PathBuf>>,
    pub builtin_tb_shards: Mutex<usize>,
    /// Zero-IPC in-process `EmbeddedEngineHost` for instant tactical explain & move review.
    pub builtin_inprocess: Mutex<Option<Arc<xiangqix_engine::EmbeddedEngineHost>>>,
    /// Serializes exclusive options/search access on the shared in-process host.
    pub inprocess_search_lock: Mutex<()>,
    /// Desktop `AppHandle` for resolving Tier 2 OS Keyring keys when hot-loading `.xqpack`.
    pub app_handle: Mutex<Option<tauri::AppHandle>>,
}

impl Default for EngineState {
    fn default() -> Self {
        Self {
            primary: EngineSlot::new(SlotId::Primary),
            secondary: EngineSlot::new(SlotId::Secondary),
            budget: Mutex::new(ResourceBudget::default()),
            dual_active: AtomicBool::new(false),
            last_was_split: AtomicBool::new(false),
            link_observe_active: AtomicBool::new(false),
            review_gen: AtomicU64::new(0),
            builtin_eval_file: Mutex::new(None),
            builtin_eval_error: Mutex::new(None),
            builtin_book_file: Mutex::new(None),
            builtin_book: Mutex::new(None),
            builtin_tb_dir: Mutex::new(None),
            builtin_tb_shards: Mutex::new(0),
            builtin_inprocess: Mutex::new(None),
            inprocess_search_lock: Mutex::new(()),
            app_handle: Mutex::new(None),
        }
    }
}

impl EngineState {
    pub(crate) fn set_app_handle(&self, app: tauri::AppHandle) {
        if let Ok(mut guard) = self.app_handle.lock() {
            *guard = Some(app);
        }
    }

    pub(crate) fn app_handle(&self) -> Option<tauri::AppHandle> {
        self.app_handle.lock().ok().and_then(|g| g.clone())
    }

    pub(crate) fn resolved_tablebase_path(&self) -> Option<PathBuf> {
        if let Ok(tb_dir) = std::env::var("XIANGQIX_TB_PATH") {
            let trimmed = tb_dir.trim();
            if !trimmed.is_empty() {
                return Some(PathBuf::from(trimmed));
            }
        }
        self.builtin_tb_dir.lock().ok().and_then(|g| g.clone())
    }

    pub(crate) fn is_primary_builtin(&self) -> bool {
        matches!(self.primary.resolve_target(), Ok(ResolvedEngine::Builtin))
    }

    /// Lazily initializes and returns the in-process `EmbeddedEngineHost` (with bundled `.xqnn`, `.xqbook`, and `.xqtb` if available).
    pub fn ensure_inprocess_host(
        &self,
    ) -> Result<Arc<xiangqix_engine::EmbeddedEngineHost>, String> {
        let mut guard = self
            .builtin_inprocess
            .lock()
            .map_err(|_| "in-process engine lock poisoned".to_string())?;
        if let Some(existing) = guard.as_ref() {
            return Ok(Arc::clone(existing));
        }
        let host = Arc::new(xiangqix_engine::EmbeddedEngineHost::start(
            xiangqix_engine::SearchConfig {
                hash_mb: 32,
                threads: 1,
                ..xiangqix_engine::SearchConfig::default()
            },
        ));
        let app_opt = self.app_handle();
        let eval_path = self.builtin_eval_file.lock().ok().and_then(|g| g.clone());
        if let Some(path) = eval_path {
            if let Err(e) = apply_eval_asset_to_host(&host, &path, app_opt.as_ref()) {
                eprintln!("xiangqix builtin eval warning: {e}");
            }
        }
        let book_path = self.builtin_book_file.lock().ok().and_then(|g| g.clone());
        if let Some(path) = book_path {
            if let Err(e) = apply_book_asset_to_host(&host, &path, app_opt.as_ref()) {
                eprintln!("xiangqix builtin book warning: {e}");
            }
        }
        if let Some(tb_path) = self.resolved_tablebase_path() {
            if let Err(e) = apply_tablebase_asset_to_host(&host, &tb_path, app_opt.as_ref()) {
                eprintln!("xiangqix builtin tablebase warning: {e}");
            }
        }
        *guard = Some(Arc::clone(&host));
        Ok(host)
    }
}

pub(crate) fn load_xqpack_to_host(
    host: &xiangqix_engine::EmbeddedEngineHost,
    path: &std::path::Path,
    expected_kind: Option<xiangqix_engine::PackAssetKind>,
    app: Option<&tauri::AppHandle>,
) -> Result<xiangqix_engine::PackHeader, String> {
    let data =
        std::fs::read(path).map_err(|e| format!("读取加密资产包 {} 失败：{e}", path.display()))?;
    let hdr = xiangqix_engine::inspect_pack_header(&data)?;
    if let Some(exp) = expected_kind {
        if hdr.asset_kind != exp {
            return Err(format!(
                "资产包类型不匹配（{}）：期望 {}，实际 {}",
                path.display(),
                exp.name(),
                hdr.asset_kind.name()
            ));
        }
    }
    let key = crate::asset_keys::resolve_pack_key(app, hdr.key_id)?;
    host.apply_option(xiangqix_engine::EngineOptionUpdate::LoadPackBytes {
        data: Arc::from(data),
        key,
    })?;
    Ok(hdr)
}

pub(crate) fn apply_eval_asset_to_host(
    host: &xiangqix_engine::EmbeddedEngineHost,
    path: &std::path::Path,
    app: Option<&tauri::AppHandle>,
) -> Result<(), String> {
    if crate::engine_net::is_xqpack_path(path) {
        load_xqpack_to_host(host, path, Some(xiangqix_engine::PackAssetKind::Nnue), app).map(|_| ())
    } else {
        let s = path
            .to_str()
            .ok_or_else(|| format!("非法权重路径：{}", path.display()))?;
        host.apply_option(xiangqix_engine::EngineOptionUpdate::EvalFile(s.to_string()))
    }
}

pub(crate) fn apply_book_asset_to_host(
    host: &xiangqix_engine::EmbeddedEngineHost,
    path: &std::path::Path,
    app: Option<&tauri::AppHandle>,
) -> Result<(), String> {
    if crate::engine_net::is_xqpack_path(path) {
        load_xqpack_to_host(host, path, Some(xiangqix_engine::PackAssetKind::Book), app).map(|_| ())
    } else {
        let s = path
            .to_str()
            .ok_or_else(|| format!("非法开局库路径：{}", path.display()))?;
        host.apply_option(xiangqix_engine::EngineOptionUpdate::BookFile(s.to_string()))
    }
}

pub(crate) fn apply_tablebase_asset_to_host(
    host: &xiangqix_engine::EmbeddedEngineHost,
    path: &std::path::Path,
    app: Option<&tauri::AppHandle>,
) -> Result<(), String> {
    if crate::engine_net::is_xqpack_path(path) {
        load_xqpack_to_host(
            host,
            path,
            Some(xiangqix_engine::PackAssetKind::Tablebase),
            app,
        )
        .map(|_| ())
    } else {
        let s = path
            .to_str()
            .ok_or_else(|| format!("非法残局库路径：{}", path.display()))?;
        host.apply_option(xiangqix_engine::EngineOptionUpdate::TablebasePath(
            s.to_string(),
        ))
    }
}

fn stop_ctrl(ctrl_lock: &Mutex<Option<EngineControl>>) {
    let ctrl = ctrl_lock.lock().ok().and_then(|g| g.clone());
    if let Some(c) = ctrl {
        let _ = c.stop();
    }
}

fn protocol_to_str(proto: EngineProtocol) -> &'static str {
    match proto {
        EngineProtocol::Uci => "uci",
        EngineProtocol::Ucci => "ucci",
    }
}

fn parse_protocol_pref(raw: Option<&str>) -> Result<Option<EngineProtocol>, String> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(v) if v.eq_ignore_ascii_case("auto") => Ok(None),
        Some(v) if v.eq_ignore_ascii_case("uci") => Ok(Some(EngineProtocol::Uci)),
        Some(v) if v.eq_ignore_ascii_case("ucci") => Ok(Some(EngineProtocol::Ucci)),
        Some(other) => Err(format!("不支持的引擎协议：{other}")),
    }
}

fn protocol_pref_str(pref: Option<EngineProtocol>) -> String {
    match pref {
        None => "auto".into(),
        Some(p) => protocol_to_str(p).into(),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct QuotaAllocation {
    threads: Option<u32>,
    hash_mb: Option<u32>,
    is_split: bool,
}

/// Unified default transposition-table size (MB) aligned with Link AutoPlay (safe on 8GB machines).
const DEFAULT_STUDY_HASH_MB: u32 = 128;

/// Fair default thread share for Study analysis so a single engine never saturates
/// all logical CPUs / hyperthreads on 4-core laptops or starves Link vision threads.
fn default_study_threads(logical_cpus: u32, link_observe: bool) -> u32 {
    let half = logical_cpus.max(1) / 2;
    if link_observe {
        half.saturating_sub(1).clamp(1, 3)
    } else {
        half.clamp(1, 4)
    }
}

const MAX_SAFE_HASH_MB: u32 = 2048;
const MAX_PGN_PARSE_BYTES: usize = 4 * 1024 * 1024;

fn compute_slot_allocation(
    budget: &ResourceBudget,
    dual_active: bool,
    _was_split: bool,
    link_observe: bool,
    logical_cpus: u32,
) -> QuotaAllocation {
    let cpus = logical_cpus.max(1);
    let base_t = budget
        .threads
        .unwrap_or_else(|| default_study_threads(cpus, link_observe))
        .clamp(1, cpus);
    let base_h = budget
        .hash_mb
        .unwrap_or(DEFAULT_STUDY_HASH_MB)
        .clamp(16, MAX_SAFE_HASH_MB);
    if dual_active && budget.split_on_dual {
        return QuotaAllocation {
            threads: Some((base_t / 2).max(1)),
            hash_mb: Some((base_h / 2).clamp(32, MAX_SAFE_HASH_MB / 2)),
            is_split: true,
        };
    }
    QuotaAllocation {
        threads: Some(base_t),
        hash_mb: Some(base_h),
        is_split: false,
    }
}

static ALLOWED_PICKED_BINARIES: std::sync::OnceLock<
    std::sync::Mutex<std::collections::HashSet<PathBuf>>,
> = std::sync::OnceLock::new();
static ALLOWED_PICKED_EVAL_FILES: std::sync::OnceLock<
    std::sync::Mutex<std::collections::HashSet<PathBuf>>,
> = std::sync::OnceLock::new();

fn record_picked_binary(path: &std::path::Path) {
    let canon = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if let Ok(mut set) = ALLOWED_PICKED_BINARIES
        .get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
        .lock()
    {
        set.insert(canon);
    }
}

fn record_picked_eval_file(path: &std::path::Path) {
    let canon = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if let Ok(mut set) = ALLOWED_PICKED_EVAL_FILES
        .get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
        .lock()
    {
        set.insert(canon);
    }
}

fn is_under_app_dirs(app: &tauri::AppHandle, canon: &std::path::Path) -> bool {
    use tauri::Manager as _;
    let dirs = [
        app.path().app_data_dir().ok(),
        app.path().app_local_data_dir().ok(),
        app.path().resource_dir().ok(),
    ];
    for dir_opt in dirs.into_iter().flatten() {
        let base = std::fs::canonicalize(&dir_opt).unwrap_or(dir_opt);
        if canon.starts_with(&base) {
            return true;
        }
    }
    false
}

fn validate_engine_path_authorized(
    app: &tauri::AppHandle,
    existing_program: Option<&std::path::Path>,
    path: &std::path::Path,
) -> Result<(), String> {
    let canon = std::fs::canonicalize(path)
        .map_err(|e| format!("引擎路径不可访问（{}）：{e}", path.display()))?;
    if is_under_app_dirs(app, &canon) {
        return Ok(());
    }
    if let Some(prev) = existing_program {
        let prev_canon = std::fs::canonicalize(prev).unwrap_or_else(|_| prev.to_path_buf());
        if prev_canon == canon {
            return Ok(());
        }
    }
    if let Ok(set) = ALLOWED_PICKED_BINARIES
        .get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
        .lock()
    {
        if set.contains(&canon) {
            return Ok(());
        }
    }
    Err("为防止任意可执行文件执行，外部引擎必须通过应用内文件选择器或内置引擎导入功能指定".into())
}

fn validate_eval_file_authorized(
    app: &tauri::AppHandle,
    existing_eval: Option<&str>,
    raw_path: &str,
) -> Result<(), String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let path = std::path::Path::new(trimmed);
    let canon = std::fs::canonicalize(path)
        .map_err(|e| format!("评估权重路径不可访问（{}）：{e}", path.display()))?;
    if is_under_app_dirs(app, &canon) {
        return Ok(());
    }
    if let Some(prev) = existing_eval.map(str::trim).filter(|s| !s.is_empty()) {
        let prev_canon =
            std::fs::canonicalize(prev).unwrap_or_else(|_| std::path::PathBuf::from(prev));
        if prev_canon == canon {
            return Ok(());
        }
    }
    if let Ok(set) = ALLOWED_PICKED_EVAL_FILES
        .get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
        .lock()
    {
        if set.contains(&canon) {
            return Ok(());
        }
    }
    Err("为防止任意文件读取，外部评估权重（.nnue）必须通过应用内文件选择器指定".into())
}

fn validate_external_engine_path(slot_label: &str, path: &std::path::Path) -> Result<(), String> {
    if !path.exists() {
        return Err(format!("{slot_label}路径不存在：{}", path.display()));
    }
    if !path.is_file() {
        return Err(format!(
            "{slot_label}路径不是可执行文件：{}",
            path.display()
        ));
    }
    if let Some(ext) = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
    {
        match ext.as_str() {
            "7z" | "zip" | "rar" | "tar" | "gz" => {
                return Err(format!(
                    "{slot_label}不能直接运行压缩包（.{ext}），请先解压并选择其中的引擎可执行文件，或使用「导入压缩包」：{}",
                    path.display()
                ));
            }
            "nnue" => {
                return Err(format!(
                    "{slot_label}需要选择引擎可执行文件，而不是 .nnue 权重文件（请将权重与引擎置于同一目录）：{}",
                    path.display()
                ));
            }
            "txt" | "md" | "pdf" | "pgn" => {
                return Err(format!(
                    "{slot_label}不支持文档或棋谱文件（.{ext}），请选择本地 UCI / UCCI 引擎可执行文件：{}",
                    path.display()
                ));
            }
            _ => {}
        }
    }
    Ok(())
}

#[cfg(unix)]
fn ensure_external_executable(path: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(meta) = std::fs::metadata(path) {
        let mut perms = meta.permissions();
        if (perms.mode() & 0o111) == 0 {
            perms.set_mode(perms.mode() | 0o755);
            let _ = std::fs::set_permissions(path, perms);
        }
    }
}

#[cfg(not(unix))]
fn ensure_external_executable(_path: &std::path::Path) {}

fn host_platform_label() -> String {
    let os = match std::env::consts::OS {
        "macos" => "macOS",
        "windows" => "Windows",
        "linux" => "Linux",
        other => other,
    };
    format!("{os} ({})", std::env::consts::ARCH)
}

fn format_engine_start_error(slot_label: &str, _desc: &str, err: HostError) -> String {
    let platform = host_platform_label();
    match err {
        HostError::Timeout => format!(
            "{slot_label}启动或协议握手超时，请确认文件为当前 {platform} 可用的 UCI / UCCI 引擎，且同目录包含所需权重文件（如 engine.nnue）"
        ),
        HostError::Io(io_err) if io_err.kind() == std::io::ErrorKind::PermissionDenied => format!(
            "{slot_label}无执行权限或被系统安全策略拦截（{platform}）：{io_err}"
        ),
        HostError::Io(io_err)
            if matches!(
                io_err.raw_os_error(),
                Some(8) | Some(86) | Some(193) | Some(216)
            ) =>
        {
            format!(
                "{slot_label}可执行文件格式与当前系统 {platform} 不兼容（{io_err}），请更换对应平台与 CPU 架构的构建"
            )
        }
        HostError::Protocol(msg) => {
            if msg.contains("signal 4")
                || msg.contains("code -1073741795")
                || msg.contains("code 3221225501")
            {
                format!(
                    "{slot_label}触发非法指令（SIGILL / CPU 指令集不兼容，当前 {platform}）：请改用 AVX2、BMI2 或通用版构建（避免 AVX-512 版本），或点击「排查指南」"
                )
            } else if msg.contains("signal 9")
                || (cfg!(target_os = "macos") && msg.contains("engine exited (None)"))
            {
                if cfg!(target_os = "macos") {
                    format!(
                        "{slot_label}被系统安全策略拦截终止（SIGKILL / {platform}）：请在访达右键该文件选择「打开」放行后重试，或使用「导入压缩包」"
                    )
                } else {
                    format!(
                        "{slot_label}被系统强制终止（SIGKILL / {platform}）：请检查安全软件拦截或系统内存限制"
                    )
                }
            } else if msg.contains("signal 11")
                || msg.contains("signal 6")
                || msg.contains("code -1073741819")
            {
                format!(
                    "{slot_label}运行异常崩溃（{platform} / {msg}）：请检查同目录权重文件（如 .nnue）是否完整并确认引擎版本兼容"
                )
            } else {
                format!("{slot_label}协议握手或运行异常：{msg}")
            }
        }
        other => format!("{slot_label}启动失败：{other}"),
    }
}

impl EngineState {
    pub(crate) fn slot(&self, id: SlotId) -> &EngineSlot {
        match id {
            SlotId::Primary => &self.primary,
            SlotId::Secondary => &self.secondary,
        }
    }

    /// Gracefully stop and quit all running engine child processes and in-process hosts (used on app exit).
    pub fn shutdown_all(&self) {
        self.review_gen.fetch_add(1, Ordering::SeqCst);
        self.primary.shutdown();
        self.secondary.shutdown();
        if let Ok(mut guard) = self.builtin_inprocess.lock() {
            if let Some(host) = guard.take() {
                host.shutdown();
            }
        }
    }

    pub(crate) fn configure_slot_sync(
        &self,
        id: SlotId,
        args: EngineConfigArgs,
    ) -> Result<EngineConfigDto, String> {
        let slot = self.slot(id);
        let trimmed = args.path.trim();
        if trimmed.is_empty() {
            slot.shutdown();
            slot.explicit_builtin.store(false, Ordering::SeqCst);
            *slot.program.lock().map_err(|e| e.to_string())? = None;
            *slot.working_dir.lock().map_err(|e| e.to_string())? = None;
            *slot.eval_file.lock().map_err(|e| e.to_string())? = None;
            if let Some(ref p) = args.protocol {
                *slot.protocol_pref.lock().map_err(|e| e.to_string())? =
                    parse_protocol_pref(Some(p))?;
            }
            *slot.engine_name.lock().map_err(|e| e.to_string())? = None;
            *slot.detected_protocol.lock().map_err(|e| e.to_string())? = None;
            return read_slot_config_dto(self, slot);
        }
        if trimmed == BUILTIN_ENGINE_ID {
            slot.shutdown();
            slot.explicit_builtin.store(true, Ordering::SeqCst);
            *slot.program.lock().map_err(|e| e.to_string())? = None;
            *slot.working_dir.lock().map_err(|e| e.to_string())? = None;
            *slot.eval_file.lock().map_err(|e| e.to_string())? = None;
            *slot.protocol_pref.lock().map_err(|e| e.to_string())? = Some(EngineProtocol::Uci);
            *slot.engine_name.lock().map_err(|e| e.to_string())? =
                Some(xiangqix_engine::ENGINE_DISPLAY_NAME.to_string());
            *slot.detected_protocol.lock().map_err(|e| e.to_string())? = Some(EngineProtocol::Uci);
            return read_slot_config_dto(self, slot);
        }
        let path = PathBuf::from(trimmed);
        validate_external_engine_path(slot.slot.label(), &path)?;
        let proto_pref = if let Some(ref p) = args.protocol {
            parse_protocol_pref(Some(p))?
        } else {
            *slot.protocol_pref.lock().map_err(|e| e.to_string())?
        };
        slot.explicit_builtin.store(false, Ordering::SeqCst);
        *slot.program.lock().map_err(|e| e.to_string())? = Some(path.clone());
        *slot.working_dir.lock().map_err(|e| e.to_string())? = args
            .working_dir
            .as_ref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .or_else(|| Some(engine_dir(&path)));
        *slot.eval_file.lock().map_err(|e| e.to_string())? = args
            .eval_file
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        *slot.protocol_pref.lock().map_err(|e| e.to_string())? = proto_pref;
        slot.shutdown();
        *slot.engine_name.lock().map_err(|e| e.to_string())? = None;
        *slot.detected_protocol.lock().map_err(|e| e.to_string())? = None;
        read_slot_config_dto(self, slot)
    }

    fn current_allocation(&self) -> Result<QuotaAllocation, String> {
        let budget = self.budget.lock().map_err(|e| e.to_string())?.clone();
        let dual_active = self.dual_active.load(Ordering::SeqCst);
        let was_split = self.last_was_split.load(Ordering::SeqCst);
        let link_observe = self.link_observe_active.load(Ordering::SeqCst);
        let cpus = thread::available_parallelism()
            .map(|n| n.get() as u32)
            .unwrap_or(4);
        Ok(compute_slot_allocation(
            &budget,
            dual_active,
            was_split,
            link_observe,
            cpus,
        ))
    }

    fn apply_allocation_to_running_slot(&self, id: SlotId, alloc: QuotaAllocation, cpus: u32) {
        if is_builtin_slot(self, id) {
            if let Ok(guard) = self.builtin_inprocess.lock() {
                if let Some(host) = guard.as_ref() {
                    sync_inprocess_allocation(host, alloc, cpus);
                }
            }
            return;
        }
        let slot = self.slot(id);
        let Ok(mut guard) = slot.host.lock() else {
            return;
        };
        let Some(host) = guard.as_mut() else {
            return;
        };
        // Do not send `setoption name Threads/Hash` while a search is actively running
        // (UCI requires engines to be idle for TT resize / thread reallocation).
        // Active streams sync allocation right after `stop_and_drain`.
        if host.is_searching() {
            return;
        }
        sync_host_allocation(host, alloc, cpus);
    }
}

fn sync_host_allocation(host: &mut EngineHost, alloc: QuotaAllocation, logical_cpus: u32) {
    let fallback_t = default_study_threads(logical_cpus, false);
    if let Some(t) = alloc.threads {
        let _ = host.set_option_if_changed("Threads", &t.to_string());
    } else if host.has_applied_option("Threads") {
        let _ = host.set_option_if_changed("Threads", &fallback_t.to_string());
    }
    if let Some(h) = alloc.hash_mb {
        let _ = host.set_option_if_changed("Hash", &h.to_string());
    } else if host.has_applied_option("Hash") {
        let _ = host.set_option_if_changed("Hash", &DEFAULT_STUDY_HASH_MB.to_string());
    }
}

fn is_builtin_slot(state: &EngineState, id: SlotId) -> bool {
    matches!(state.slot(id).resolve_target(), Ok(ResolvedEngine::Builtin))
}

fn sync_inprocess_allocation(
    host: &xiangqix_engine::EmbeddedEngineHost,
    alloc: QuotaAllocation,
    logical_cpus: u32,
) {
    let threads = alloc
        .threads
        .unwrap_or_else(|| default_study_threads(logical_cpus, false))
        .clamp(1, logical_cpus.max(1)) as usize;
    let _ = host.apply_option(xiangqix_engine::EngineOptionUpdate::Threads(threads));
    let hash_mb = alloc
        .hash_mb
        .unwrap_or(DEFAULT_STUDY_HASH_MB)
        .clamp(16, MAX_SAFE_HASH_MB) as usize;
    let _ = host.apply_option(xiangqix_engine::EngineOptionUpdate::HashMb(hash_mb));
}

fn apply_inprocess_option(
    host: &xiangqix_engine::EmbeddedEngineHost,
    name: &str,
    value: &str,
) -> Result<(), String> {
    use xiangqix_engine::EngineOptionUpdate as Opt;
    let key = name.trim().to_ascii_lowercase();
    let val = value.trim();
    let parse_bool = |v: &str| v.eq_ignore_ascii_case("true") || v == "1";
    let max_threads = thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .max(1);
    let opt = match key.as_str() {
        "hash" => Opt::HashMb(
            val.parse::<usize>()
                .map_err(|e| format!("invalid Hash: {e}"))?
                .clamp(16, MAX_SAFE_HASH_MB as usize),
        ),
        "threads" => Opt::Threads(
            val.parse::<usize>()
                .map_err(|e| format!("invalid Threads: {e}"))?
                .clamp(1, max_threads),
        ),
        "multipv" => Opt::MultiPv(
            val.parse::<u32>()
                .map_err(|e| format!("invalid MultiPV: {e}"))?,
        ),
        "skill level" => Opt::SkillLevel(
            val.parse::<u8>()
                .map_err(|e| format!("invalid Skill Level: {e}"))?,
        ),
        "uci_limitstrength" => Opt::LimitStrength(parse_bool(val)),
        "uci_elo" => Opt::UciElo(
            val.parse::<u16>()
                .map_err(|e| format!("invalid UCI_Elo: {e}"))?,
        ),
        "move overhead" => Opt::MoveOverheadMs(
            val.parse::<u64>()
                .map_err(|e| format!("invalid Move Overhead: {e}"))?,
        ),
        "use nnue" => Opt::UseNnue(parse_bool(val)),
        "evalfile" => Opt::EvalFile(val.to_string()),
        "ownbook" => Opt::OwnBook(parse_bool(val)),
        "bookfile" => Opt::BookFile(val.to_string()),
        "bookvariety" => Opt::BookVariety(
            val.parse::<u8>()
                .map_err(|e| format!("invalid BookVariety: {e}"))?,
        ),
        "tablebasepath" => Opt::TablebasePath(val.to_string()),
        "contempt" => Opt::Contempt(
            val.parse::<i32>()
                .map_err(|e| format!("invalid Contempt: {e}"))?,
        ),
        "uci_showwdl" => Opt::ShowWdl(parse_bool(val)),
        "clear hash" => Opt::ClearHash,
        // Ignore unknown/external-only options (e.g. Ponder) without failing builtin host
        _ => return Ok(()),
    };
    host.apply_option(opt)
}

fn search_line_to_dto(line: &xiangqix_engine::SearchLine) -> AnalysisLineDto {
    let pv_uci: Vec<String> = line.pv.iter().map(|m| m.to_uci()).collect();
    let bestmove = pv_uci.first().cloned().unwrap_or_default();
    let score_cp = if let Some(m) = line.mate_in {
        if m > 0 {
            100_000 - m
        } else {
            -100_000 - m
        }
    } else {
        line.score_cp
    };
    AnalysisLineDto {
        multipv: line.multipv,
        depth: line.depth,
        seldepth: line.seldepth,
        score_cp,
        nodes: line.nodes,
        nps: (line.nps > 0).then_some(line.nps),
        time_ms: Some(line.time_ms),
        hashfull: Some(line.hashfull),
        pv: pv_uci.join(" "),
        bestmove,
        bound: None,
    }
}

fn build_inprocess_limits(
    opts: &AnalyzeOpts,
    default_thinktype: u8,
) -> xiangqix_engine::SearchLimits {
    let thinktype = opts.thinktype.unwrap_or(default_thinktype);
    let thinktime = opts.thinktime_sec.unwrap_or(1).max(1);
    let thinkdepth = opts
        .thinkdepth
        .unwrap_or(if default_thinktype == 2 { 24 } else { 12 });
    let movetime = opts
        .movetime_ms
        .unwrap_or_else(|| thinktime.saturating_mul(1000))
        .max(50);
    let mut limits = xiangqix_engine::SearchLimits::default();
    if thinktype == 1 {
        limits.depth = Some(thinkdepth);
        // Always enforce a wall-clock safety ceiling on depth-bounded searches so
        // complex middlegames can never block the in-process engine indefinitely.
        limits.movetime_ms = Some(thinktime.saturating_mul(1000));
    } else if thinktype == 0 {
        limits.movetime_ms = Some(movetime);
    } else if thinktype == 3 {
        // Budgeted analysis: stop at whichever of depth or movetime is reached first,
        // with a 55% soft target so stable positions converge early.
        limits.depth = Some(thinkdepth);
        limits.movetime_ms = Some(movetime);
        limits.soft_movetime_ms = Some((movetime.saturating_mul(55) / 100).max(50));
    } else {
        limits.infinite = true;
    }
    limits
}

fn analyze_builtin_inprocess(
    state_arc: &EngineState,
    opts: &AnalyzeOpts,
    allow_strength_and_book: bool,
) -> Result<AnalysisResultDto, String> {
    let host = state_arc.ensure_inprocess_host()?;
    // Signal any in-flight search to exit before waiting on the exclusive lock.
    host.stop();
    let _search_guard = state_arc
        .inprocess_search_lock
        .lock()
        .map_err(|e| e.to_string())?;
    host.stop();
    if let Ok(alloc) = state_arc.current_allocation() {
        let cpus = thread::available_parallelism()
            .map(|n| n.get() as u32)
            .unwrap_or(4);
        sync_inprocess_allocation(&host, alloc, cpus);
    }
    let multipv = opts.multipv.unwrap_or(1).clamp(1, 8);
    host.apply_option(xiangqix_engine::EngineOptionUpdate::MultiPv(multipv))?;
    if allow_strength_and_book {
        let limit = opts.limit_strength.unwrap_or(false);
        host.apply_option(xiangqix_engine::EngineOptionUpdate::LimitStrength(limit))?;
        if limit {
            let elo = opts.uci_elo.unwrap_or(1800).clamp(800, 2800);
            host.apply_option(xiangqix_engine::EngineOptionUpdate::UciElo(elo))?;
        }
        let skill = opts.skill_level.unwrap_or(20).min(20) as u8;
        host.apply_option(xiangqix_engine::EngineOptionUpdate::SkillLevel(skill))?;
        let own_book = opts.own_book.unwrap_or(false);
        host.apply_option(xiangqix_engine::EngineOptionUpdate::OwnBook(own_book))?;
        if own_book {
            let variety = opts.book_variety.unwrap_or(50).min(100) as u8;
            host.apply_option(xiangqix_engine::EngineOptionUpdate::BookVariety(variety))?;
        }
    } else {
        host.apply_option(xiangqix_engine::EngineOptionUpdate::LimitStrength(false))?;
        host.apply_option(xiangqix_engine::EngineOptionUpdate::SkillLevel(20))?;
        host.apply_option(xiangqix_engine::EngineOptionUpdate::OwnBook(false))?;
    }
    if opts.new_game {
        host.new_game()?;
    }
    let pos = xiangqix_engine::Position::from_fen(opts.fen.trim())?;
    let limits = build_inprocess_limits(opts, 0);
    let outcome = host.search_blocking(pos, limits, |_| {})?;
    let bestmove = outcome.bestmove.to_uci();
    let ponder = outcome.ponder.map(|m| m.to_uci());
    let mut lines: Vec<AnalysisLineDto> = normalize_pv_lines(
        outcome.lines.iter().map(search_line_to_dto).collect(),
        multipv as usize,
    );
    if lines.is_empty() {
        lines.push(AnalysisLineDto {
            multipv: 1,
            depth: 0,
            seldepth: 0,
            score_cp: 0,
            nodes: outcome.nodes,
            nps: None,
            time_ms: None,
            hashfull: None,
            pv: bestmove.clone(),
            bestmove: bestmove.clone(),
            bound: None,
        });
    }
    Ok(AnalysisResultDto {
        lines,
        bestmove,
        ponder,
    })
}

/// Apply UCI strength options (`Skill Level`, `UCI_LimitStrength`, `UCI_Elo`).
/// Missing/None restores full strength so play weakness cannot leak into analysis/review.
fn apply_strength_options(
    host: &mut EngineHost,
    skill_level: Option<u32>,
    limit_strength: Option<bool>,
    uci_elo: Option<u16>,
) -> Result<(), String> {
    let limit = limit_strength.unwrap_or(false);
    let _ = host.set_option_if_changed("UCI_LimitStrength", if limit { "true" } else { "false" });
    if limit {
        let elo = uci_elo.unwrap_or(1800).clamp(800, 2800);
        let _ = host.set_option_if_changed("UCI_Elo", &elo.to_string());
    }
    let level = skill_level.unwrap_or(20).min(20);
    host.set_option_if_changed("Skill Level", &level.to_string())
        .map_err(|e| e.to_string())
}

/// Apply UCI OwnBook / BookVariety. Missing OwnBook → false so analysis stays pure search.
fn apply_own_book(
    host: &mut EngineHost,
    own_book: Option<bool>,
    book_variety: Option<u32>,
) -> Result<(), String> {
    let enabled = own_book.unwrap_or(false);
    host.set_option_if_changed("OwnBook", if enabled { "true" } else { "false" })
        .map_err(|e| e.to_string())?;
    if enabled {
        let variety = book_variety.unwrap_or(50).min(100);
        host.set_option_if_changed("BookVariety", &variety.to_string())
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Host wait budget: always above movetime, with headroom for drain / bestmove latency.
fn search_timeout_for_movetime(movetime_ms: u64) -> Duration {
    Duration::from_millis(movetime_ms.saturating_add(20_000).max(30_000))
}

pub(crate) fn build_engine_config(
    target: &ResolvedEngine,
    work_override: Option<PathBuf>,
    proto_pref: Option<EngineProtocol>,
) -> Result<EngineConfig, String> {
    match target {
        ResolvedEngine::Builtin => {
            let exe = std::env::current_exe().map_err(|e| format!("无法定位内置引擎路径：{e}"))?;
            let mut cfg = EngineConfig::new(exe);
            cfg.args = vec!["--builtin-engine".to_string()];
            cfg.working_dir = work_override
                .filter(|p| p.is_dir())
                .or_else(|| Some(engine_dir(&cfg.program)));
            cfg.protocol_preference = Some(EngineProtocol::Uci);
            Ok(cfg)
        }
        ResolvedEngine::External(program) => {
            let mut cfg = EngineConfig::new(program.clone());
            cfg.working_dir = Some(
                work_override
                    .filter(|p| p.is_dir())
                    .unwrap_or_else(|| engine_dir(program)),
            );
            cfg.protocol_preference = proto_pref;
            Ok(cfg)
        }
    }
}

pub(crate) fn resolve_primary_engine_config(state: &EngineState) -> Result<EngineConfig, String> {
    let target = state.primary.resolve_target()?;
    let work = state
        .primary
        .working_dir
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let proto_pref = *state
        .primary
        .protocol_pref
        .lock()
        .map_err(|e| e.to_string())?;
    let mut cfg = build_engine_config(&target, work, proto_pref)?;
    cfg.auto_restart = true;
    Ok(cfg)
}

fn read_slot_config_dto(state: &EngineState, slot: &EngineSlot) -> Result<EngineConfigDto, String> {
    let target_opt = slot.resolve_target().ok();
    let is_builtin = matches!(target_opt, Some(ResolvedEngine::Builtin));
    let mut path = slot
        .program
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|p| p.display().to_string());
    if is_builtin && path.is_none() {
        path = Some(BUILTIN_ENGINE_ID.to_string());
    }
    let working_dir = slot
        .working_dir
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|p| p.display().to_string());
    let eval_file = slot.eval_file.lock().map_err(|e| e.to_string())?.clone();
    let resolved = target_opt.as_ref().map(|t| match t {
        ResolvedEngine::Builtin => BUILTIN_ENGINE_ID.to_string(),
        ResolvedEngine::External(p) => p.display().to_string(),
    });
    let available = resolved.is_some();
    let mut engine_name = slot.engine_name.lock().map_err(|e| e.to_string())?.clone();
    if engine_name.is_none() && is_builtin {
        engine_name = Some(xiangqix_engine::ENGINE_DISPLAY_NAME.to_string());
    }
    if is_builtin {
        if let Some(file) = state
            .builtin_eval_file
            .lock()
            .map_err(|e| e.to_string())?
            .as_ref()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
        {
            let base = engine_name
                .clone()
                .unwrap_or_else(|| xiangqix_engine::ENGINE_DISPLAY_NAME.to_string());
            if !base.contains(file) {
                engine_name = Some(format!("{base} · {file}"));
            }
        }
    }
    let proto_pref = *slot.protocol_pref.lock().map_err(|e| e.to_string())?;
    let detected = *slot.detected_protocol.lock().map_err(|e| e.to_string())?;
    let detected_protocol = detected
        .or(if is_builtin {
            Some(EngineProtocol::Uci)
        } else {
            None
        })
        .map(|p| protocol_to_str(p).to_string());
    let builtin_book_entries = state
        .builtin_book
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|b| b.len_entries())
        .unwrap_or(0);
    let builtin_book_name = if builtin_book_entries > 0 {
        state
            .builtin_book_file
            .lock()
            .map_err(|e| e.to_string())?
            .as_ref()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            .map(|s| s.to_string())
    } else {
        None
    };
    let builtin_tb_ready = state.resolved_tablebase_path().is_some();
    let builtin_tb_shards = *state.builtin_tb_shards.lock().map_err(|e| e.to_string())?;
    Ok(EngineConfigDto {
        path,
        working_dir,
        eval_file,
        resolved,
        available,
        is_builtin,
        engine_name,
        protocol: protocol_pref_str(proto_pref),
        detected_protocol,
        builtin_book_name,
        builtin_book_entries,
        builtin_tb_ready,
        builtin_tb_shards,
    })
}

fn start_slot(state: &EngineState, id: SlotId) -> Result<String, String> {
    let slot = state.slot(id);
    let target = slot.resolve_target()?;
    let work = slot.working_dir.lock().map_err(|e| e.to_string())?.clone();
    let eval = slot.eval_file.lock().map_err(|e| e.to_string())?.clone();
    let proto_pref = *slot.protocol_pref.lock().map_err(|e| e.to_string())?;
    let alloc = state.current_allocation()?;

    let cfg = build_engine_config(&target, work, proto_pref)?;
    let desc = match &target {
        ResolvedEngine::Builtin => BUILTIN_ENGINE_ID.to_string(),
        ResolvedEngine::External(p) => p.display().to_string(),
    };
    if let ResolvedEngine::External(ref p) = target {
        ensure_external_executable(p);
    }

    slot.stream_gen.fetch_add(1, Ordering::SeqCst);
    stop_ctrl(&slot.ctrl);

    let mut guard = slot.host.lock().map_err(|e| e.to_string())?;
    if let Some(old) = guard.take() {
        let _ = old.quit();
    }
    if let Ok(mut c) = slot.ctrl.lock() {
        *c = None;
    }

    // V6.5b: Builtin engine runs 100% in-process via EmbeddedEngineHost (zero child process / IPC).
    if matches!(target, ResolvedEngine::Builtin) {
        let net = state
            .builtin_eval_file
            .lock()
            .map_err(|e| e.to_string())?
            .clone();
        let host = state.ensure_inprocess_host()?;
        let app_opt = state.app_handle();
        match net {
            Some(p) => {
                let pstr = p.display().to_string();
                apply_eval_asset_to_host(&host, &p, app_opt.as_ref()).map_err(|e| {
                    format!(
                        "{} 内置权重 EvalFile 加载失败（{pstr}）：{e}",
                        slot.slot.label()
                    )
                })?;
                host.apply_option(xiangqix_engine::EngineOptionUpdate::UseNnue(true))
                    .map_err(|e| {
                        format!(
                            "{} 内置权重 Use NNUE 启用失败（{pstr}）：{e}",
                            slot.slot.label()
                        )
                    })?;
                eprintln!("xiangqix builtin net (in-process): {pstr}");
            }
            None => {
                let detail = state
                    .builtin_eval_error
                    .lock()
                    .map_err(|e| e.to_string())?
                    .clone()
                    .unwrap_or_else(|| "内置权重未就绪".to_string());
                return Err(format!(
                    "{} 无法启动：{detail}。请运行 ./scripts/fetch-engine-net.sh 后重试。",
                    slot.slot.label()
                ));
            }
        }
        let cpus = thread::available_parallelism()
            .map(|n| n.get() as u32)
            .unwrap_or(4);
        sync_inprocess_allocation(&host, alloc, cpus);

        let mut engine_name = Some(xiangqix_engine::ENGINE_DISPLAY_NAME.to_string());
        if let Some(file) = state
            .builtin_eval_file
            .lock()
            .map_err(|e| e.to_string())?
            .as_ref()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
        {
            let base = engine_name.unwrap_or_else(|| "XiangqiX Engine".to_string());
            engine_name = Some(format!("{base} · {file}"));
        }
        *slot.engine_name.lock().map_err(|e| e.to_string())? = engine_name;
        *slot.detected_protocol.lock().map_err(|e| e.to_string())? = Some(EngineProtocol::Uci);
        state.last_was_split.store(alloc.is_split, Ordering::SeqCst);
        return Ok(format!("started {desc} (in-process)"));
    }

    let mut host = EngineHost::start(cfg)
        .map_err(|e| format_engine_start_error(slot.slot.label(), &desc, e))?;
    if let Some(ef) = eval {
        if !ef.is_empty() {
            let _ = host.set_option("EvalFile", &ef);
        }
    }
    if let Some(t) = alloc.threads {
        let _ = host.set_option("Threads", &t.to_string());
    }
    if let Some(h) = alloc.hash_mb {
        let _ = host.set_option("Hash", &h.to_string());
    }

    let ctrl = host.control();
    let engine_name = host.engine_name().map(str::to_string);
    let detected = host.protocol();
    *guard = Some(host);
    *slot.ctrl.lock().map_err(|e| e.to_string())? = Some(ctrl);
    *slot.engine_name.lock().map_err(|e| e.to_string())? = engine_name;
    *slot.detected_protocol.lock().map_err(|e| e.to_string())? = Some(detected);
    state.last_was_split.store(alloc.is_split, Ordering::SeqCst);
    Ok(format!("started {desc} ({})", protocol_to_str(detected)))
}

fn ensure_slot(state: &EngineState, id: SlotId) -> Result<(), String> {
    let slot = state.slot(id);
    let need = {
        let guard = slot.host.lock().map_err(|e| e.to_string())?;
        guard.is_none()
    };
    if need {
        start_slot(state, id)?;
    }
    Ok(())
}

#[derive(Clone, Serialize)]
pub struct AnalysisLineDto {
    pub multipv: u32,
    pub depth: u32,
    pub seldepth: u32,
    pub score_cp: i32,
    pub nodes: u64,
    /// Raw UCI/UCCI `nps` from the engine; `None`/0 means the engine did not send it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nps: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time_ms: Option<u64>,
    pub hashfull: Option<u32>,
    pub pv: String,
    pub bestmove: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bound: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct AnalysisResultDto {
    pub lines: Vec<AnalysisLineDto>,
    pub bestmove: String,
    pub ponder: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamInfoEvent {
    pub slot: String,
    pub gen: u64,
    pub fen: String,
    pub protocol: String,
    pub lines: Vec<AnalysisLineDto>,
    pub hashfull: Option<u32>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamBestmoveEvent {
    pub slot: String,
    pub gen: u64,
    pub fen: String,
    pub bestmove: String,
    pub ponder: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineErrorEvent {
    pub slot: String,
    pub gen: u64,
    pub fen: String,
    pub message: String,
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum EngineChannelEvent {
    Info(StreamInfoEvent),
    Bestmove(StreamBestmoveEvent),
    Error(EngineErrorEvent),
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreatDto {
    pub from: String,
    pub to: String,
    pub kind: String,
    pub gain_cp: i32,
}

#[derive(Clone, Deserialize)]
pub struct AnalyzeOpts {
    pub fen: String,
    pub movetime_ms: Option<u64>,
    pub multipv: Option<u32>,
    pub ponder: Option<bool>,
    /// 0=movetime, 1=depth, 2=infinite stream (AnalyzeOpts / UCI thinktype)
    pub thinktype: Option<u8>,
    pub thinktime_sec: Option<u64>,
    pub thinkdepth: Option<u32>,
    /// UCI `Skill Level` (0..=20). Omit / None → restore full strength (20) so
    /// play-vs-engine weakness never leaks into analysis streams.
    #[serde(default)]
    pub skill_level: Option<u32>,
    /// UCI `UCI_LimitStrength` — calibrated human-like sparring strength limiter.
    #[serde(default)]
    pub limit_strength: Option<bool>,
    /// UCI `UCI_Elo` (800..=2800) when `limit_strength` is enabled.
    #[serde(default)]
    pub uci_elo: Option<u16>,
    /// UCI `OwnBook`. Omit / None → false so analysis / review stay pure search.
    #[serde(default)]
    pub own_book: Option<bool>,
    /// UCI `BookVariety` (0..=100). Used when `own_book` is true.
    #[serde(default)]
    pub book_variety: Option<u32>,
    /// Explicitly reset hash table (`ucinewgame`/`uccinewgame`) before this search.
    #[serde(default)]
    pub new_game: bool,
}

#[derive(Deserialize)]
pub struct SetOptionArgs {
    pub name: String,
    pub value: String,
}

#[derive(Deserialize)]
pub struct EngineConfigArgs {
    pub path: String,
    pub working_dir: Option<String>,
    pub eval_file: Option<String>,
    pub protocol: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceBudgetArgs {
    pub threads: Option<u32>,
    pub hash_mb: Option<u32>,
    pub split_on_dual: bool,
    pub dual_active: bool,
    #[serde(default)]
    pub link_observe_active: bool,
    #[serde(default)]
    pub release_idle_workers: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceBudgetResult {
    pub threads_per_slot: Option<u32>,
    pub hash_mb_per_slot: Option<u32>,
    pub is_split: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineConfigDto {
    pub path: Option<String>,
    pub working_dir: Option<String>,
    pub eval_file: Option<String>,
    pub resolved: Option<String>,
    pub available: bool,
    pub is_builtin: bool,
    /// UCI/UCCI `id name` captured after the host started; None before first analysis.
    pub engine_name: Option<String>,
    pub protocol: String,
    pub detected_protocol: Option<String>,
    pub builtin_book_name: Option<String>,
    pub builtin_book_entries: usize,
    pub builtin_tb_ready: bool,
    pub builtin_tb_shards: usize,
}

fn score_to_cp(score: Option<Score>) -> i32 {
    match score {
        Some(Score::Cp(cp)) => cp,
        Some(Score::Mate(m)) if m > 0 => 100_000 - m,
        Some(Score::Mate(m)) => -100_000 - m,
        None => 0,
    }
}

fn bound_to_str(bound: Option<ScoreBound>) -> Option<String> {
    match bound {
        Some(ScoreBound::Lowerbound) => Some("lowerbound".to_string()),
        Some(ScoreBound::Upperbound) => Some("upperbound".to_string()),
        _ => None,
    }
}

fn is_single_ply_bound(dto: &AnalysisLineDto) -> bool {
    dto.bound.is_some() && dto.pv.split_whitespace().count() <= 1
}

/// Deduplicates PV lines by first move (`bestmove`), keeps the strongest/deepest exact entry,
/// sorts strictly by side-to-move `score_cp` descending, and reassigns contiguous `multipv` 1..=N.
fn normalize_pv_lines(raw: Vec<AnalysisLineDto>, max_count: usize) -> Vec<AnalysisLineDto> {
    if raw.is_empty() || max_count == 0 {
        return Vec::new();
    }
    let mut by_move: std::collections::HashMap<String, AnalysisLineDto> =
        std::collections::HashMap::with_capacity(raw.len());
    let mut unnamed: Vec<AnalysisLineDto> = Vec::new();

    for line in raw {
        let key = line.bestmove.trim().to_ascii_lowercase();
        if key.is_empty() {
            unnamed.push(line);
            continue;
        }
        match by_move.get(&key) {
            None => {
                by_move.insert(key, line);
            }
            Some(existing) => {
                let replace = if line.depth != existing.depth {
                    // Prefer higher depth unless the newer line is a noisy 1-ply bound
                    // trying to overwrite a complete multi-move exact PV.
                    line.depth > existing.depth
                        && !(existing.bound.is_none()
                            && existing.pv.split_whitespace().count() > 1
                            && is_single_ply_bound(&line))
                } else if existing.bound.is_some() != line.bound.is_some() {
                    line.bound.is_none()
                } else {
                    line.pv.len() > existing.pv.len()
                        || (line.pv.len() == existing.pv.len() && line.score_cp > existing.score_cp)
                };
                if replace {
                    by_move.insert(key, line);
                }
            }
        }
    }

    let mut lines: Vec<AnalysisLineDto> = if by_move.is_empty() {
        unnamed
    } else {
        by_move.into_values().collect()
    };

    lines.sort_by(|a, b| {
        b.score_cp
            .cmp(&a.score_cp)
            .then_with(|| b.depth.cmp(&a.depth))
            .then_with(|| a.bound.is_some().cmp(&b.bound.is_some()))
            .then_with(|| a.multipv.cmp(&b.multipv))
    });
    lines.truncate(max_count);
    for (idx, line) in lines.iter_mut().enumerate() {
        line.multipv = (idx as u32) + 1;
    }
    lines
}

/// Assembles MultiPV streaming updates into depth-atomic, deduplicated, score-ordered snapshots.
/// Prevents mixed-depth duplicate moves, score inversions, and depth 1–3 first-frame flicker.
struct MultiPvSnapshotAssembler {
    expected_pv: usize,
    started_at: Instant,
    committed_depth: u32,
    committed_lines: Vec<AnalysisLineDto>,
    staging_depth: u32,
    staging_by_pv: Vec<Option<AnalysisLineDto>>,
    staging_started_at: Instant,
    last_emit: Option<Instant>,
    latest_hashfull: Option<u32>,
}

impl MultiPvSnapshotAssembler {
    fn new(multipv: u32, now: Instant) -> Self {
        let expected_pv = multipv.clamp(1, 8) as usize;
        Self {
            expected_pv,
            started_at: now,
            committed_depth: 0,
            committed_lines: Vec::new(),
            staging_depth: 0,
            staging_by_pv: vec![None; expected_pv],
            staging_started_at: now,
            last_emit: None,
            latest_hashfull: None,
        }
    }

    fn apply_telemetry(
        &mut self,
        nodes: Option<u64>,
        nps: Option<u64>,
        hashfull: Option<u32>,
        time_ms: Option<u64>,
        seldepth: Option<u32>,
        now: Instant,
    ) -> Option<(Vec<AnalysisLineDto>, Option<u32>)> {
        if let Some(h) = hashfull {
            self.latest_hashfull = Some(h);
        }
        let target = self
            .committed_lines
            .first_mut()
            .or_else(|| self.staging_by_pv.iter_mut().flatten().next());
        let first = target?;
        if let Some(n) = nodes {
            first.nodes = n;
        }
        if nps.is_some() {
            first.nps = nps;
        }
        if hashfull.is_some() {
            first.hashfull = hashfull;
        }
        if time_ms.is_some() {
            first.time_ms = time_ms;
        }
        if let Some(sd) = seldepth {
            first.seldepth = first.seldepth.max(sd);
        }
        if !self.committed_lines.is_empty()
            && self
                .last_emit
                .is_some_and(|t| now.duration_since(t) >= Duration::from_millis(80))
        {
            self.last_emit = Some(now);
            return Some((self.committed_lines.clone(), self.latest_hashfull));
        }
        None
    }

    fn push(
        &mut self,
        dto: AnalysisLineDto,
        now: Instant,
    ) -> Option<(Vec<AnalysisLineDto>, Option<u32>)> {
        if let Some(h) = dto.hashfull {
            self.latest_hashfull = Some(h);
        }
        let idx = dto.multipv.saturating_sub(1) as usize;
        if idx >= self.expected_pv || dto.bestmove.trim().is_empty() {
            return None;
        }

        // Ignore 1-ply aspiration fail-high/fail-low lines when a complete exact PV already exists.
        if is_single_ply_bound(&dto) {
            if let Some(existing) = self
                .staging_by_pv
                .get(idx)
                .and_then(|x| x.as_ref())
                .or_else(|| self.committed_lines.get(idx))
            {
                if existing.bound.is_none()
                    && existing.pv.split_whitespace().count() > 1
                    && existing.depth >= dto.depth.saturating_sub(1)
                {
                    return None;
                }
            }
        }

        let mut promoted_prev_staging = false;
        if dto.depth > self.staging_depth {
            // If the previous staging depth never filled all `expected_pv` slots (e.g. a position
            // with fewer legal moves than MultiPV), commit it before advancing to the next depth.
            if self.staging_depth > 0 && self.staging_depth > self.committed_depth {
                let prev_lines: Vec<AnalysisLineDto> =
                    self.staging_by_pv.iter().flatten().cloned().collect();
                if !prev_lines.is_empty() {
                    self.committed_lines = normalize_pv_lines(prev_lines, self.expected_pv);
                    self.committed_depth = self.staging_depth;
                    promoted_prev_staging = true;
                }
            }
            self.staging_depth = dto.depth;
            self.staging_by_pv = vec![None; self.expected_pv];
            self.staging_started_at = now;
        } else if dto.depth < self.staging_depth {
            // Stale lower-depth line arriving late; ignore.
            return None;
        }

        // Store into staging slot, protecting exact multi-move PV from 1-ply bound overwrite.
        let should_store = !matches!(
            &self.staging_by_pv[idx],
            Some(prev)
                if prev.bound.is_none()
                    && prev.pv.split_whitespace().count() > 1
                    && is_single_ply_bound(&dto)
        );
        if should_store {
            self.staging_by_pv[idx] = Some(dto);
        }

        let staging_lines: Vec<AnalysisLineDto> =
            self.staging_by_pv.iter().flatten().cloned().collect();
        let staging_complete = staging_lines.len() >= self.expected_pv
            && !staging_lines.iter().any(is_single_ply_bound);

        if staging_complete {
            self.committed_lines = normalize_pv_lines(staging_lines, self.expected_pv);
            self.committed_depth = self.staging_depth;
            let pass_min_depth_gate = self.last_emit.is_some()
                || self.committed_depth >= 4
                || now.duration_since(self.started_at) >= Duration::from_millis(120);
            let pass_throttle = self.last_emit.is_none()
                || self.committed_depth >= 10
                || self
                    .last_emit
                    .is_some_and(|t| now.duration_since(t) >= Duration::from_millis(50));
            if pass_min_depth_gate && pass_throttle && !self.committed_lines.is_empty() {
                self.last_emit = Some(now);
                return Some((self.committed_lines.clone(), self.latest_hashfull));
            }
            return None;
        }

        if promoted_prev_staging && !self.committed_lines.is_empty() {
            let pass_min_depth_gate = self.last_emit.is_some()
                || self.committed_depth >= 4
                || now.duration_since(self.started_at) >= Duration::from_millis(120);
            if pass_min_depth_gate {
                self.last_emit = Some(now);
                return Some((self.committed_lines.clone(), self.latest_hashfull));
            }
        }

        // Early fallback when a position has fewer legal moves than requested MultiPV or search is slow.
        if self.last_emit.is_none()
            && !staging_lines.is_empty()
            && now.duration_since(self.started_at) >= Duration::from_millis(140)
        {
            let snapshot = normalize_pv_lines(staging_lines.clone(), self.expected_pv);
            if !snapshot.is_empty() {
                self.last_emit = Some(now);
                return Some((snapshot, self.latest_hashfull));
            }
        }

        // High-depth partial fallback: after 350ms on depth >= 14, emit a deduplicated,
        // score-sorted merged preview without overwriting `committed_depth`.
        if self.staging_depth >= 14
            && !staging_lines.is_empty()
            && now.duration_since(self.staging_started_at) >= Duration::from_millis(350)
            && self.last_emit.map_or(true, |t| {
                now.duration_since(t) >= Duration::from_millis(150)
            })
        {
            let mut merged = staging_lines;
            merged.extend(self.committed_lines.iter().cloned());
            let snapshot = normalize_pv_lines(merged, self.expected_pv);
            if !snapshot.is_empty() {
                self.last_emit = Some(now);
                return Some((snapshot, self.latest_hashfull));
            }
        }

        None
    }

    fn flush_final(&mut self) -> Option<(Vec<AnalysisLineDto>, Option<u32>)> {
        let staging_lines: Vec<AnalysisLineDto> =
            self.staging_by_pv.iter().flatten().cloned().collect();
        let best = if staging_lines.len() >= self.expected_pv {
            normalize_pv_lines(staging_lines, self.expected_pv)
        } else if !staging_lines.is_empty() && self.staging_depth > self.committed_depth {
            let mut merged = staging_lines;
            merged.extend(self.committed_lines.iter().cloned());
            normalize_pv_lines(merged, self.expected_pv)
        } else if !self.committed_lines.is_empty() {
            normalize_pv_lines(self.committed_lines.clone(), self.expected_pv)
        } else if !staging_lines.is_empty() {
            normalize_pv_lines(staging_lines, self.expected_pv)
        } else {
            Vec::new()
        };
        if best.is_empty() {
            None
        } else {
            Some((best, self.latest_hashfull))
        }
    }
}

fn info_to_dto(info: &xq_uci_wire::Info, fallback_multipv: u32) -> AnalysisLineDto {
    AnalysisLineDto {
        multipv: info.multipv.unwrap_or(fallback_multipv),
        depth: info.depth.unwrap_or(0),
        seldepth: info.seldepth.unwrap_or(0),
        score_cp: score_to_cp(info.score),
        nodes: info.nodes.unwrap_or(0),
        nps: info.nps,
        time_ms: info.time_ms,
        hashfull: info.hashfull,
        pv: info.pv.join(" "),
        bestmove: info.pv.first().cloned().unwrap_or_default(),
        bound: bound_to_str(info.bound),
    }
}

#[derive(Default)]
struct TrailingTelemetry {
    nodes: Option<u64>,
    nps: Option<u64>,
    hashfull: Option<u32>,
    time_ms: Option<u64>,
    seldepth: Option<u32>,
}

fn fold_infos(multipv: u32, infos: &[xq_uci_wire::Info]) -> (Vec<AnalysisLineDto>, Option<u32>) {
    let now = Instant::now();
    let mut assembler = MultiPvSnapshotAssembler::new(multipv, now);
    let mut hashfull = None;
    let mut last_telemetry: Option<TrailingTelemetry> = None;

    for info in infos {
        if let Some(h) = info.hashfull {
            hashfull = Some(h);
        }
        if info.pv.is_empty() {
            if info.nodes.is_some()
                || info.nps.is_some()
                || info.hashfull.is_some()
                || info.time_ms.is_some()
                || info.seldepth.is_some()
            {
                let prev = last_telemetry.unwrap_or_default();
                last_telemetry = Some(TrailingTelemetry {
                    nodes: info.nodes.or(prev.nodes),
                    nps: info.nps.or(prev.nps),
                    hashfull: info.hashfull.or(prev.hashfull),
                    time_ms: info.time_ms.or(prev.time_ms),
                    seldepth: info.seldepth.or(prev.seldepth),
                });
            }
            continue;
        }
        let dto = info_to_dto(info, 1);
        assembler.push(dto, now);
        // Reset pending trailing telemetry once a newer PV arrives with its own metrics.
        last_telemetry = None;
    }

    let (mut lines, asm_hf) = assembler
        .flush_final()
        .unwrap_or_else(|| (Vec::new(), None));
    if let (Some(first), Some(t)) = (lines.first_mut(), last_telemetry) {
        if let Some(n) = t.nodes {
            first.nodes = n;
        }
        if t.nps.is_some() {
            first.nps = t.nps;
        }
        if t.hashfull.is_some() {
            first.hashfull = t.hashfull;
        }
        if t.time_ms.is_some() {
            first.time_ms = t.time_ms;
        }
        if let Some(sd) = t.seldepth {
            first.seldepth = first.seldepth.max(sd);
        }
    }
    (lines, hashfull.or(asm_hf))
}

#[tauri::command]
pub fn engine_status(state: State<'_, Arc<EngineState>>) -> Result<String, String> {
    match state.primary.resolve_target() {
        Ok(ResolvedEngine::Builtin) => Ok(format!("engine={BUILTIN_ENGINE_ID}")),
        Ok(ResolvedEngine::External(p)) => Ok(format!("engine={}", p.display())),
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn engine_use_builtin(
    state: State<'_, Arc<EngineState>>,
) -> Result<EngineConfigDto, String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        state_arc.configure_slot_sync(
            SlotId::Primary,
            EngineConfigArgs {
                path: BUILTIN_ENGINE_ID.to_string(),
                working_dir: None,
                eval_file: None,
                protocol: Some("uci".to_string()),
            },
        )
    })
    .await
    .map_err(|e| format!("切换至内置引擎失败：{e}"))?
}

#[tauri::command]
pub fn engine_get_config(state: State<'_, Arc<EngineState>>) -> Result<EngineConfigDto, String> {
    read_slot_config_dto(state.inner(), &state.primary)
}

fn validate_uci_option_safe(
    app: &tauri::AppHandle,
    existing_eval: Option<&str>,
    name: &str,
    value: &str,
) -> Result<(), String> {
    let lower = name.trim().to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "debug log file"
            | "logfile"
            | "log file"
            | "syzygypath"
            | "egbbpath"
            | "gaviotatbpath"
            | "experience file"
            | "expfile"
            | "learning file"
    ) {
        return Err(format!("出于安全策略，禁止通过 IPC 修改引擎选项「{name}」"));
    }
    if matches!(lower.as_str(), "evalfile" | "evalfilebig" | "evalfilesmall") {
        validate_eval_file_authorized(app, existing_eval, value)?;
    } else if matches!(lower.as_str(), "bookfile" | "tablebasepath") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            let path = std::path::Path::new(trimmed);
            let canon = std::fs::canonicalize(path)
                .map_err(|e| format!("引擎资源路径不可访问（{}）：{e}", path.display()))?;
            if !is_under_app_dirs(app, &canon) {
                return Err(format!(
                    "出于安全策略，引擎选项「{name}」仅允许指向应用资源目录内的文件"
                ));
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn engine_set_config(
    app: tauri::AppHandle,
    state: State<'_, Arc<EngineState>>,
    args: EngineConfigArgs,
) -> Result<EngineConfigDto, String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = args.path.trim();
        if !trimmed.is_empty() && trimmed != BUILTIN_ENGINE_ID {
            let existing = state_arc
                .primary
                .program
                .lock()
                .ok()
                .and_then(|g| g.clone());
            validate_engine_path_authorized(
                &app,
                existing.as_deref(),
                std::path::Path::new(trimmed),
            )?;
        }
        if let Some(ref eval_p) = args.eval_file {
            let existing_eval = state_arc
                .primary
                .eval_file
                .lock()
                .ok()
                .and_then(|g| g.clone());
            validate_eval_file_authorized(&app, existing_eval.as_deref(), eval_p)?;
        }
        state_arc.configure_slot_sync(SlotId::Primary, args)
    })
    .await
    .map_err(|e| format!("更新引擎配置失败：{e}"))?
}

#[tauri::command]
pub fn engine_get_secondary_config(
    state: State<'_, Arc<EngineState>>,
) -> Result<EngineConfigDto, String> {
    read_slot_config_dto(state.inner(), &state.secondary)
}

#[tauri::command]
pub async fn engine_set_secondary_config(
    app: tauri::AppHandle,
    state: State<'_, Arc<EngineState>>,
    args: EngineConfigArgs,
) -> Result<EngineConfigDto, String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = args.path.trim();
        if !trimmed.is_empty() && trimmed != BUILTIN_ENGINE_ID {
            let existing = state_arc
                .secondary
                .program
                .lock()
                .ok()
                .and_then(|g| g.clone());
            validate_engine_path_authorized(
                &app,
                existing.as_deref(),
                std::path::Path::new(trimmed),
            )?;
        }
        if let Some(ref eval_p) = args.eval_file {
            let existing_eval = state_arc
                .secondary
                .eval_file
                .lock()
                .ok()
                .and_then(|g| g.clone());
            validate_eval_file_authorized(&app, existing_eval.as_deref(), eval_p)?;
        }
        state_arc.configure_slot_sync(SlotId::Secondary, args)
    })
    .await
    .map_err(|e| format!("更新第二引擎配置失败：{e}"))?
}

#[tauri::command]
pub async fn engine_set_resource_budget(
    state: State<'_, Arc<EngineState>>,
    args: ResourceBudgetArgs,
) -> Result<ResourceBudgetResult, String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let was_split = state_arc.last_was_split.load(Ordering::SeqCst);
        {
            let mut b = state_arc.budget.lock().map_err(|e| e.to_string())?;
            b.threads = args.threads.filter(|&t| t > 0);
            b.hash_mb = args
                .hash_mb
                .filter(|&h| h > 0)
                .map(|h| h.clamp(16, MAX_SAFE_HASH_MB));
            b.split_on_dual = args.split_on_dual;
        }
        state_arc
            .dual_active
            .store(args.dual_active, Ordering::SeqCst);
        state_arc
            .link_observe_active
            .store(args.link_observe_active, Ordering::SeqCst);
        if args.release_idle_workers {
            if let Ok(guard) = state_arc.builtin_inprocess.lock() {
                if let Some(host) = guard.as_ref() {
                    let _ = host.release_idle_workers();
                }
            }
        }
        let budget = state_arc.budget.lock().map_err(|e| e.to_string())?.clone();
        let cpus = thread::available_parallelism()
            .map(|n| n.get() as u32)
            .unwrap_or(4);
        let alloc = compute_slot_allocation(
            &budget,
            args.dual_active,
            was_split,
            args.link_observe_active,
            cpus,
        );
        state_arc
            .last_was_split
            .store(alloc.is_split, Ordering::SeqCst);
        state_arc.apply_allocation_to_running_slot(SlotId::Primary, alloc, cpus);
        state_arc.apply_allocation_to_running_slot(SlotId::Secondary, alloc, cpus);
        Ok(ResourceBudgetResult {
            threads_per_slot: alloc.threads,
            hash_mb_per_slot: alloc.hash_mb,
            is_split: alloc.is_split,
        })
    })
    .await
    .map_err(|e| format!("更新引擎算力配额失败：{e}"))?
}

#[tauri::command]
pub async fn engine_pick_binary() -> Result<Option<String>, String> {
    let dialog = rfd::AsyncFileDialog::new().set_title("选择 UCI / UCCI 引擎可执行文件");
    #[cfg(target_os = "windows")]
    let dialog = dialog.add_filter("引擎可执行文件 (*.exe)", &["exe"]);
    let picked = dialog.pick_file().await;
    let Some(handle) = picked else {
        return Ok(None);
    };
    crate::engine_install::validate_engine_binary_file(handle.path())?;
    record_picked_binary(handle.path());
    Ok(Some(handle.path().display().to_string()))
}

#[tauri::command]
pub async fn engine_pick_eval_file() -> Result<Option<String>, String> {
    let picked = rfd::AsyncFileDialog::new()
        .set_title("选择 NNUE / EvalFile")
        .add_filter("NNUE", &["nnue"])
        .pick_file()
        .await;
    let Some(handle) = picked else {
        return Ok(None);
    };
    let ext = handle
        .path()
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !handle.path().is_file() || ext != "nnue" {
        return Err("请选择 .nnue 格式的权重文件。".to_string());
    }
    record_picked_eval_file(handle.path());
    Ok(Some(handle.path().display().to_string()))
}

#[tauri::command]
pub async fn engine_start(state: State<'_, Arc<EngineState>>) -> Result<String, String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || start_slot(&state_arc, SlotId::Primary))
        .await
        .map_err(|e| format!("启动引擎任务失败：{e}"))?
}

fn builtin_engine_options() -> Vec<EngineOption> {
    let spin = |name: &str, def: &str, min: &str, max: &str| EngineOption {
        name: name.to_string(),
        opt_type: "spin".to_string(),
        default: Some(def.to_string()),
        min: Some(min.to_string()),
        max: Some(max.to_string()),
        vars: Vec::new(),
    };
    let check = |name: &str, def: &str| EngineOption {
        name: name.to_string(),
        opt_type: "check".to_string(),
        default: Some(def.to_string()),
        min: None,
        max: None,
        vars: Vec::new(),
    };
    let string_opt = |name: &str| EngineOption {
        name: name.to_string(),
        opt_type: "string".to_string(),
        default: Some(String::new()),
        min: None,
        max: None,
        vars: Vec::new(),
    };
    vec![
        spin("Hash", "64", "1", "4096"),
        spin("Threads", "1", "1", "64"),
        spin("MultiPV", "1", "1", "10"),
        spin("Skill Level", "20", "0", "20"),
        check("UCI_LimitStrength", "false"),
        spin("UCI_Elo", "2200", "800", "2800"),
        check("Use NNUE", "true"),
        string_opt("EvalFile"),
        check("OwnBook", "false"),
        spin("BookVariety", "50", "0", "100"),
        string_opt("TablebasePath"),
        spin("Contempt", "0", "-100", "100"),
        check("UCI_ShowWDL", "false"),
    ]
}

#[tauri::command]
pub async fn engine_options(
    state: State<'_, Arc<EngineState>>,
) -> Result<Vec<EngineOption>, String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        if is_builtin_slot(&state_arc, SlotId::Primary) {
            return Ok(builtin_engine_options());
        }
        ensure_slot(&state_arc, SlotId::Primary)?;
        let guard = state_arc.primary.host.lock().map_err(|e| e.to_string())?;
        let host = guard.as_ref().ok_or("engine not started")?;
        Ok(host.listed_options().to_vec())
    })
    .await
    .map_err(|e| format!("读取引擎选项任务失败：{e}"))?
}

#[tauri::command]
pub async fn engine_set_option(
    app: tauri::AppHandle,
    state: State<'_, Arc<EngineState>>,
    args: SetOptionArgs,
) -> Result<(), String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let existing_eval = state_arc
            .primary
            .eval_file
            .lock()
            .ok()
            .and_then(|g| g.clone());
        validate_uci_option_safe(&app, existing_eval.as_deref(), &args.name, &args.value)?;
        if is_builtin_slot(&state_arc, SlotId::Primary) {
            let host = state_arc.ensure_inprocess_host()?;
            return apply_inprocess_option(&host, &args.name, &args.value);
        }
        ensure_slot(&state_arc, SlotId::Primary)?;
        let mut guard = state_arc.primary.host.lock().map_err(|e| e.to_string())?;
        let host = guard.as_mut().ok_or("engine not started")?;
        host.set_option(&args.name, &args.value)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("设置引擎选项任务失败：{e}"))?
}

struct StreamLoopConfig {
    slot_id: SlotId,
    gen: u64,
    fen: String,
    multipv: u32,
    protocol: String,
    channel: Option<Channel<EngineChannelEvent>>,
}

fn run_stream_loop(app: AppHandle, state: Arc<EngineState>, cfg: StreamLoopConfig) {
    let StreamLoopConfig {
        slot_id,
        gen,
        fen,
        multipv,
        protocol,
        channel,
    } = cfg;
    let slot = state.slot(slot_id);
    let slot_name = slot_id.as_str();
    let info_event = slot_id.info_event();
    let bestmove_event = slot_id.bestmove_event();

    let mut assembler = MultiPvSnapshotAssembler::new(multipv, Instant::now());

    let emit_lines = |lines: Vec<AnalysisLineDto>, hashfull: Option<u32>| {
        if lines.is_empty() {
            return;
        }
        let payload = StreamInfoEvent {
            slot: slot_name.to_string(),
            gen,
            fen: fen.clone(),
            protocol: protocol.clone(),
            lines,
            hashfull,
        };
        if let Some(ch) = channel.as_ref() {
            let _ = ch.send(EngineChannelEvent::Info(payload));
        } else {
            let _ = app.emit(info_event, payload);
        }
    };

    loop {
        if slot.stream_gen.load(Ordering::SeqCst) != gen {
            break;
        }
        let poll_timeout = Duration::from_millis(20);
        let line = {
            let Ok(mut guard) = slot.host.lock() else {
                break;
            };
            let Some(host) = guard.as_mut() else {
                break;
            };
            host.poll_line(poll_timeout)
        };
        if slot.stream_gen.load(Ordering::SeqCst) != gen {
            break;
        }
        match line {
            Ok(Some(EngineLine::Info(info))) => {
                let now = Instant::now();
                if info.pv.is_empty() {
                    if let Some((lines, hashfull)) = assembler.apply_telemetry(
                        info.nodes,
                        info.nps,
                        info.hashfull,
                        info.time_ms,
                        info.seldepth,
                        now,
                    ) {
                        emit_lines(lines, hashfull);
                    }
                    continue;
                }
                let dto = info_to_dto(&info, 1);
                if let Some((lines, hashfull)) = assembler.push(dto, now) {
                    emit_lines(lines, hashfull);
                }
            }
            Ok(Some(EngineLine::BestMove(bm))) => {
                if let Some((lines, hashfull)) = assembler.flush_final() {
                    emit_lines(lines, hashfull);
                }
                let payload = StreamBestmoveEvent {
                    slot: slot_name.to_string(),
                    gen,
                    fen: fen.clone(),
                    bestmove: bm.mv,
                    ponder: bm.ponder,
                };
                if let Some(ch) = channel.as_ref() {
                    let _ = ch.send(EngineChannelEvent::Bestmove(payload));
                } else {
                    let _ = app.emit(bestmove_event, payload);
                }
                break;
            }
            Ok(Some(_)) | Ok(None) => {}
            Err(err) => {
                if slot.stream_gen.load(Ordering::SeqCst) == gen {
                    let payload = EngineErrorEvent {
                        slot: slot_name.to_string(),
                        gen,
                        fen: fen.clone(),
                        message: err.to_string(),
                    };
                    if let Some(ch) = channel.as_ref() {
                        let _ = ch.send(EngineChannelEvent::Error(payload));
                    } else {
                        let _ = app.emit("engine://error", payload);
                    }
                }
                break;
            }
        }
    }
}

fn start_slot_stream(
    app: AppHandle,
    state_arc: Arc<EngineState>,
    id: SlotId,
    opts: AnalyzeOpts,
    channel: Option<Channel<EngineChannelEvent>>,
) -> Result<u64, String> {
    Position::from_fen(&opts.fen)?;
    let slot = state_arc.slot(id);
    let default_multipv = match id {
        SlotId::Primary => 3,
        SlotId::Secondary => 1,
    };
    let multipv = opts.multipv.unwrap_or(default_multipv).clamp(1, 8);
    let gen = slot.stream_gen.fetch_add(1, Ordering::SeqCst) + 1;
    if id == SlotId::Primary {
        // Cancel any in-flight whole-game review so it does not compete for Primary.
        state_arc.review_gen.fetch_add(1, Ordering::SeqCst);
    }
    stop_ctrl(&slot.ctrl);

    // V6.5b: Zero-IPC in-process streaming for Builtin engine.
    if is_builtin_slot(&state_arc, id) {
        let host = state_arc.ensure_inprocess_host()?;
        host.stop();
        let _search_guard = state_arc
            .inprocess_search_lock
            .lock()
            .map_err(|e| e.to_string())?;
        host.stop();
        if let Ok(alloc) = state_arc.current_allocation() {
            let cpus = thread::available_parallelism()
                .map(|n| n.get() as u32)
                .unwrap_or(4);
            sync_inprocess_allocation(&host, alloc, cpus);
        }
        host.apply_option(xiangqix_engine::EngineOptionUpdate::MultiPv(multipv))?;
        host.apply_option(xiangqix_engine::EngineOptionUpdate::LimitStrength(false))?;
        host.apply_option(xiangqix_engine::EngineOptionUpdate::SkillLevel(20))?;
        host.apply_option(xiangqix_engine::EngineOptionUpdate::OwnBook(false))?;

        let pos = xiangqix_engine::Position::from_fen(opts.fen.trim())?;
        let limits = build_inprocess_limits(&opts, 2);
        let slot_name = id.as_str().to_string();
        let info_event = id.info_event();
        let bestmove_event = id.bestmove_event();
        let state_info = Arc::clone(&state_arc);
        let state_done = Arc::clone(&state_arc);
        let app_info = app.clone();
        let app_done = app;
        let fen_info = opts.fen.clone();
        let fen_done = opts.fen;
        let ch_info = channel.clone();
        let ch_done = channel;

        let mut assembler = MultiPvSnapshotAssembler::new(multipv, Instant::now());

        host.start_search(
            pos,
            limits,
            move |line| {
                if state_info.slot(id).stream_gen.load(Ordering::SeqCst) != gen {
                    return;
                }
                let dto = search_line_to_dto(line);
                if let Some((lines, hashfull)) = assembler.push(dto, Instant::now()) {
                    let payload = StreamInfoEvent {
                        slot: slot_name.clone(),
                        gen,
                        fen: fen_info.clone(),
                        protocol: "uci".to_string(),
                        lines,
                        hashfull: hashfull.or(Some(line.hashfull)),
                    };
                    if let Some(ch) = ch_info.as_ref() {
                        let _ = ch.send(EngineChannelEvent::Info(payload));
                    } else {
                        let _ = app_info.emit(info_event, payload);
                    }
                }
            },
            move |outcome| {
                if state_done.slot(id).stream_gen.load(Ordering::SeqCst) != gen {
                    return;
                }
                if !outcome.lines.is_empty() {
                    let final_lines: Vec<AnalysisLineDto> = normalize_pv_lines(
                        outcome.lines.iter().map(search_line_to_dto).collect(),
                        multipv as usize,
                    );
                    let hashfull = outcome.lines.first().map(|l| l.hashfull);
                    let info_payload = StreamInfoEvent {
                        slot: id.as_str().to_string(),
                        gen,
                        fen: fen_done.clone(),
                        protocol: "uci".to_string(),
                        lines: final_lines,
                        hashfull,
                    };
                    if let Some(ch) = ch_done.as_ref() {
                        let _ = ch.send(EngineChannelEvent::Info(info_payload));
                    } else {
                        let _ = app_done.emit(info_event, info_payload);
                    }
                }
                let payload = StreamBestmoveEvent {
                    slot: id.as_str().to_string(),
                    gen,
                    fen: fen_done,
                    bestmove: outcome.bestmove.to_uci(),
                    ponder: outcome.ponder.map(|m| m.to_uci()),
                };
                if let Some(ch) = ch_done.as_ref() {
                    let _ = ch.send(EngineChannelEvent::Bestmove(payload));
                } else {
                    let _ = app_done.emit(bestmove_event, payload);
                }
            },
        )?;
        return Ok(gen);
    }

    ensure_slot(&state_arc, id)?;

    let protocol_str = {
        let mut guard = slot.host.lock().map_err(|e| e.to_string())?;
        let host = guard.as_mut().ok_or("engine not started")?;
        host.stop_and_drain(Duration::from_millis(800))
            .map_err(|e| e.to_string())?;
        if let Ok(alloc) = state_arc.current_allocation() {
            let cpus = thread::available_parallelism()
                .map(|n| n.get() as u32)
                .unwrap_or(4);
            sync_host_allocation(host, alloc, cpus);
        }
        host.set_option_if_changed("MultiPV", &multipv.to_string())
            .map_err(|e| e.to_string())?;
        if let Some(p) = opts.ponder {
            host.set_option_if_changed("Ponder", if p { "true" } else { "false" })
                .map_err(|e| e.to_string())?;
        }
        // Streams are analysis / peek — full strength, no opening book.
        apply_strength_options(host, None, None, None)?;
        apply_own_book(host, None, None)?;
        host.position_fen(&opts.fen, &[])
            .map_err(|e| e.to_string())?;
        let thinktype = opts.thinktype.unwrap_or(2);
        let thinkdepth = opts.thinkdepth.unwrap_or(24);
        let movetime = opts.movetime_ms.unwrap_or(3000).max(50);
        if thinktype == 1 {
            host.go_depth(thinkdepth).map_err(|e| e.to_string())?;
        } else if thinktype == 0 || thinktype == 3 {
            host.go_movetime_start(movetime)
                .map_err(|e| e.to_string())?;
        } else {
            host.go_infinite().map_err(|e| e.to_string())?;
        }
        protocol_to_str(host.protocol()).to_string()
    };

    let state_bg = Arc::clone(&state_arc);
    let fen_bg = opts.fen;
    thread::spawn(move || {
        run_stream_loop(
            app,
            state_bg,
            StreamLoopConfig {
                slot_id: id,
                gen,
                fen: fen_bg,
                multipv,
                protocol: protocol_str,
                channel,
            },
        );
    });

    Ok(gen)
}

fn stop_slot(state_arc: &EngineState, id: SlotId) -> Result<(), String> {
    if id == SlotId::Primary {
        state_arc.review_gen.fetch_add(1, Ordering::SeqCst);
    }
    let slot = state_arc.slot(id);
    slot.stream_gen.fetch_add(1, Ordering::SeqCst);
    stop_ctrl(&slot.ctrl);
    if is_builtin_slot(state_arc, id) {
        if let Ok(guard) = state_arc.builtin_inprocess.lock() {
            if let Some(host) = guard.as_ref() {
                host.stop();
            }
        }
        return Ok(());
    }
    let mut guard = slot.host.lock().map_err(|e| e.to_string())?;
    if let Some(host) = guard.as_mut() {
        host.stop_and_drain(Duration::from_millis(800))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn engine_analyze(
    state: State<'_, Arc<EngineState>>,
    opts: AnalyzeOpts,
) -> Result<AnalysisResultDto, String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        Position::from_fen(&opts.fen)?;
        let slot = state_arc.slot(SlotId::Primary);
        slot.stream_gen.fetch_add(1, Ordering::SeqCst);
        state_arc.review_gen.fetch_add(1, Ordering::SeqCst);
        stop_ctrl(&slot.ctrl);
        if is_builtin_slot(&state_arc, SlotId::Primary) {
            return analyze_builtin_inprocess(&state_arc, &opts, true);
        }
        ensure_slot(&state_arc, SlotId::Primary)?;
        let multipv = opts.multipv.unwrap_or(1).clamp(1, 8);
        let thinktype = opts.thinktype.unwrap_or(0);
        let thinktime = opts.thinktime_sec.unwrap_or(1).max(1);
        let thinkdepth = opts.thinkdepth.unwrap_or(12);
        let movetime = opts.movetime_ms.unwrap_or(thinktime.saturating_mul(1000));

        let mut guard = slot.host.lock().map_err(|e| e.to_string())?;
        let host = guard.as_mut().ok_or("engine not started")?;
        host.stop_and_drain(Duration::from_millis(800))
            .map_err(|e| e.to_string())?;
        if let Ok(alloc) = state_arc.current_allocation() {
            let cpus = thread::available_parallelism()
                .map(|n| n.get() as u32)
                .unwrap_or(4);
            sync_host_allocation(host, alloc, cpus);
        }
        host.set_option_if_changed("MultiPV", &multipv.to_string())
            .map_err(|e| e.to_string())?;
        if let Some(p) = opts.ponder {
            host.set_option_if_changed("Ponder", if p { "true" } else { "false" })
                .map_err(|e| e.to_string())?;
        }
        apply_strength_options(host, opts.skill_level, opts.limit_strength, opts.uci_elo)?;
        apply_own_book(host, opts.own_book, opts.book_variety)?;
        if opts.new_game {
            host.new_game().map_err(|e| e.to_string())?;
        }
        host.position_fen(&opts.fen, &[])
            .map_err(|e| e.to_string())?;

        // Depth searches use thinktime_sec as host wait budget (not a forced think pad).
        // When the budget expires, the host stops the search and still returns
        // the best move of the last finished iteration.
        let timeout = if thinktype == 1 {
            Duration::from_secs(thinktime.max(30))
        } else {
            search_timeout_for_movetime(movetime)
        };
        let (bm, infos) = if thinktype == 1 {
            host.go_thinktype(1, thinktime, thinkdepth, timeout)
                .map_err(|e| e.to_string())?
        } else {
            host.go_movetime_infos(movetime, timeout)
                .map_err(|e| e.to_string())?
        };

        let (mut lines, _) = fold_infos(multipv, &infos);
        if lines.is_empty() {
            lines.push(AnalysisLineDto {
                multipv: 1,
                depth: 0,
                seldepth: 0,
                score_cp: 0,
                nodes: 0,
                nps: None,
                time_ms: None,
                hashfull: None,
                pv: bm.mv.clone(),
                bestmove: bm.mv.clone(),
                bound: None,
            });
        }

        Ok(AnalysisResultDto {
            lines,
            bestmove: bm.mv,
            ponder: bm.ponder,
        })
    })
    .await
    .map_err(|e| format!("引擎分析任务失败：{e}"))?
}

/// Start continuous MultiPV analysis; emits `engine://info` until stop / new stream.
#[tauri::command]
pub async fn engine_analyze_stream(
    app: AppHandle,
    state: State<'_, Arc<EngineState>>,
    opts: AnalyzeOpts,
) -> Result<u64, String> {
    let state_arc = Arc::clone(state.inner());
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        start_slot_stream(app_clone, state_arc, SlotId::Primary, opts, None)
    })
    .await
    .map_err(|e| format!("启动实时分析任务失败：{e}"))?
}

/// Start continuous MultiPV analysis over a dedicated Tauri v2 IPC Channel.
#[tauri::command]
pub async fn engine_analyze_channel(
    app: AppHandle,
    state: State<'_, Arc<EngineState>>,
    opts: AnalyzeOpts,
    on_event: Channel<EngineChannelEvent>,
) -> Result<u64, String> {
    let state_arc = Arc::clone(state.inner());
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        start_slot_stream(app_clone, state_arc, SlotId::Primary, opts, Some(on_event))
    })
    .await
    .map_err(|e| format!("启动流式分析通道失败：{e}"))?
}

#[tauri::command]
pub async fn engine_stop(state: State<'_, Arc<EngineState>>) -> Result<(), String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || stop_slot(&state_arc, SlotId::Primary))
        .await
        .map_err(|e| format!("停止引擎任务失败：{e}"))?
}

#[tauri::command]
pub async fn engine_new_game(state: State<'_, Arc<EngineState>>) -> Result<(), String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        state_arc.review_gen.fetch_add(1, Ordering::SeqCst);
        for id in [SlotId::Primary, SlotId::Secondary] {
            let slot = state_arc.slot(id);
            slot.stream_gen.fetch_add(1, Ordering::SeqCst);
            stop_ctrl(&slot.ctrl);
            let mut guard = slot.host.lock().map_err(|e| e.to_string())?;
            if let Some(host) = guard.as_mut() {
                host.stop_and_drain(Duration::from_millis(800))
                    .map_err(|e| e.to_string())?;
                host.new_game().map_err(|e| e.to_string())?;
            }
        }
        if let Ok(guard) = state_arc.builtin_inprocess.lock() {
            if let Some(host) = guard.as_ref() {
                let _ = host.new_game();
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("重置引擎新局失败：{e}"))?
}

#[tauri::command]
pub fn rules_start_fen() -> String {
    START_FEN.to_string()
}

#[tauri::command]
pub fn rules_legal_moves(fen: String) -> Result<Vec<String>, String> {
    let pos = Position::from_fen(&fen)?;
    Ok(pos.legal_moves().into_iter().map(|m| m.to_uci()).collect())
}

#[tauri::command]
pub fn rules_apply_move(fen: String, uci: String) -> Result<String, String> {
    let mut pos = Position::from_fen(&fen)?;
    let mv = Move::from_uci(&uci).ok_or_else(|| format!("bad uci {uci}"))?;
    pos.apply(mv)?;
    Ok(pos.to_fen())
}

/// Replay all UCI moves in one IPC call and return `moves.len() + 1` FEN strings.
#[tauri::command]
pub fn rules_replay_all(
    start_fen: Option<String>,
    moves: Vec<String>,
) -> Result<Vec<String>, String> {
    let fen = start_fen.unwrap_or_else(|| START_FEN.to_string());
    let mut pos = Position::from_fen(&fen)?;
    let mut fens = Vec::with_capacity(moves.len() + 1);
    fens.push(pos.to_fen());
    for uci in &moves {
        let mv = Move::from_uci(uci).ok_or_else(|| format!("bad uci {uci}"))?;
        pos.apply(mv)?;
        fens.push(pos.to_fen());
    }
    Ok(fens)
}

/// Replay UCI plies from a start FEN (or default start) up to `ply` (0 = start).
#[tauri::command]
pub fn rules_replay(
    start_fen: Option<String>,
    moves: Vec<String>,
    ply: u32,
) -> Result<String, String> {
    let fen = start_fen.unwrap_or_else(|| START_FEN.to_string());
    let mut pos = Position::from_fen(&fen)?;
    let n = ply.min(moves.len() as u32) as usize;
    for uci in moves.iter().take(n) {
        let mv = Move::from_uci(uci).ok_or_else(|| format!("bad uci {uci}"))?;
        pos.apply(mv)?;
    }
    Ok(pos.to_fen())
}

#[tauri::command]
pub fn rules_tactical_threats(fen: String) -> Result<Vec<ThreatDto>, String> {
    let pos = Position::from_fen(&fen)?;
    Ok(pos
        .analyze_tactical_threats()
        .into_iter()
        .map(|t| ThreatDto {
            from: t.from.to_uci(),
            to: t.to.to_uci(),
            kind: t.kind.to_string(),
            gain_cp: t.gain_cp,
        })
        .collect())
}

#[tauri::command]
pub async fn pgn_parse(text: String) -> Result<serde_json::Value, String> {
    if text.len() > MAX_PGN_PARSE_BYTES {
        return Err(format!(
            "PGN 文本过大（超过 {} MiB 上限）",
            MAX_PGN_PARSE_BYTES / (1024 * 1024)
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut games = Game::parse_multi(&text)?;
        if games.is_empty() {
            return Err("未解析到对局".into());
        }
        let game_count = games.len();
        let g = games.remove(0);
        let end = g.replay_from_start()?;
        Ok(serde_json::json!({
            "headers": g.headers,
            "moves": g.moves,
            "result": g.result,
            "endFen": end.to_fen(),
            "startFen": g.headers.get("FEN").cloned().unwrap_or_else(|| START_FEN.to_string()),
            "gameCount": game_count,
            "evalsCp": g.evals_cp,
        }))
    })
    .await
    .map_err(|e| format!("解析 PGN 任务失败：{e}"))?
}

#[tauri::command]
pub fn pgn_export(
    moves: Vec<String>,
    result: Option<String>,
    headers: Option<std::collections::BTreeMap<String, String>>,
    evals_cp: Option<Vec<Option<i32>>>,
) -> String {
    let mut map = headers.unwrap_or_default();
    map.entry("Event".into())
        .or_insert_with(|| "XiangqiX".into());
    if let Some(evals) = evals_cp {
        Game::from_moves_with_evals(moves, result, map, evals).export()
    } else {
        Game::from_moves(moves, result, map).export()
    }
}

#[tauri::command]
pub async fn engine_secondary_start(state: State<'_, Arc<EngineState>>) -> Result<String, String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || start_slot(&state_arc, SlotId::Secondary))
        .await
        .map_err(|e| format!("启动第二引擎任务失败：{e}"))?
}

/// Set an option on the secondary engine (Threads / Hash / ...). Starts the
/// host on demand so prefs can be applied right after the path is configured.
#[tauri::command]
pub async fn engine_secondary_set_option(
    app: tauri::AppHandle,
    state: State<'_, Arc<EngineState>>,
    args: SetOptionArgs,
) -> Result<(), String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let existing_eval = state_arc
            .secondary
            .eval_file
            .lock()
            .ok()
            .and_then(|g| g.clone());
        validate_uci_option_safe(&app, existing_eval.as_deref(), &args.name, &args.value)?;
        if is_builtin_slot(&state_arc, SlotId::Secondary) {
            let host = state_arc.ensure_inprocess_host()?;
            return apply_inprocess_option(&host, &args.name, &args.value);
        }
        ensure_slot(&state_arc, SlotId::Secondary)?;
        let mut guard = state_arc.secondary.host.lock().map_err(|e| e.to_string())?;
        let host = guard.as_mut().ok_or("secondary engine not started")?;
        host.set_option(&args.name, &args.value)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("设置第二引擎选项任务失败：{e}"))?
}

/// Second analyze stream on the user-supplied binary. Emits `engine://secondary-info`.
#[tauri::command]
pub async fn engine_secondary_analyze_stream(
    app: AppHandle,
    state: State<'_, Arc<EngineState>>,
    opts: AnalyzeOpts,
) -> Result<u64, String> {
    let state_arc = Arc::clone(state.inner());
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        start_slot_stream(app_clone, state_arc, SlotId::Secondary, opts, None)
    })
    .await
    .map_err(|e| format!("启动第二引擎分析任务失败：{e}"))?
}

/// Second analyze stream over a dedicated Tauri v2 IPC Channel.
#[tauri::command]
pub async fn engine_secondary_analyze_channel(
    app: AppHandle,
    state: State<'_, Arc<EngineState>>,
    opts: AnalyzeOpts,
    on_event: Channel<EngineChannelEvent>,
) -> Result<u64, String> {
    let state_arc = Arc::clone(state.inner());
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        start_slot_stream(
            app_clone,
            state_arc,
            SlotId::Secondary,
            opts,
            Some(on_event),
        )
    })
    .await
    .map_err(|e| format!("启动第二引擎分析通道失败：{e}"))?
}

#[tauri::command]
pub async fn engine_secondary_stop(state: State<'_, Arc<EngineState>>) -> Result<(), String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || stop_slot(&state_arc, SlotId::Secondary))
        .await
        .map_err(|e| format!("停止第二引擎任务失败：{e}"))?
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewGameProgressDto {
    pub ply: usize,
    pub total_plies: usize,
    pub red_cp: i32,
    pub score_cp: i32,
    pub bestmove: String,
    pub depth: Option<u32>,
    pub eta_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewGameErrorDto {
    pub message: String,
}

#[derive(Clone, Serialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum ReviewGameChannelEvent {
    Progress(ReviewGameProgressDto),
    Done,
    Error(ReviewGameErrorDto),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewGameChannelArgs {
    pub start_fen: Option<String>,
    pub moves: Vec<String>,
    pub opts: AnalyzeOpts,
}

fn stm_side_from_fen(fen: &str) -> char {
    fen.split_whitespace()
        .nth(1)
        .and_then(|s| s.chars().next())
        .unwrap_or('w')
}

fn score_to_red_cp(score_cp: i32, stm: char) -> i32 {
    // Position::from_fen accepts w/r/R as red to move.
    if matches!(stm, 'w' | 'W' | 'r' | 'R') {
        score_cp
    } else {
        -score_cp
    }
}

fn analyze_fen_blocking(
    state_arc: &EngineState,
    opts: &AnalyzeOpts,
) -> Result<AnalysisResultDto, String> {
    let slot = state_arc.slot(SlotId::Primary);
    slot.stream_gen.fetch_add(1, Ordering::SeqCst);
    stop_ctrl(&slot.ctrl);
    if is_builtin_slot(state_arc, SlotId::Primary) {
        if opts.thinktype == Some(2) {
            return Err("review channel does not support thinktype=2 (infinite)".into());
        }
        return analyze_builtin_inprocess(state_arc, opts, false);
    }
    ensure_slot(state_arc, SlotId::Primary)?;
    let multipv = opts.multipv.unwrap_or(1).clamp(1, 8);
    let thinktype = opts.thinktype.unwrap_or(0);
    let thinktime = opts.thinktime_sec.unwrap_or(1).max(1);
    let thinkdepth = opts.thinkdepth.unwrap_or(12);
    let movetime = opts.movetime_ms.unwrap_or(thinktime.saturating_mul(1000));

    let mut guard = slot.host.lock().map_err(|e| e.to_string())?;
    let host = guard.as_mut().ok_or("engine not started")?;
    host.stop_and_drain(Duration::from_millis(800))
        .map_err(|e| e.to_string())?;
    if let Ok(alloc) = state_arc.current_allocation() {
        let cpus = thread::available_parallelism()
            .map(|n| n.get() as u32)
            .unwrap_or(4);
        sync_host_allocation(host, alloc, cpus);
    }
    host.set_option_if_changed("MultiPV", &multipv.to_string())
        .map_err(|e| e.to_string())?;
    if let Some(p) = opts.ponder {
        host.set_option_if_changed("Ponder", if p { "true" } else { "false" })
            .map_err(|e| e.to_string())?;
    }
    // Game-review one-shots always run at full strength without opening book.
    apply_strength_options(host, None, None, None)?;
    apply_own_book(host, None, None)?;
    if opts.new_game {
        host.new_game().map_err(|e| e.to_string())?;
    }
    host.position_fen(&opts.fen, &[])
        .map_err(|e| e.to_string())?;

    let timeout = if thinktype == 1 {
        Duration::from_secs(30)
    } else {
        search_timeout_for_movetime(movetime)
    };
    let (bm, infos) = if thinktype == 1 {
        host.go_thinktype(1, thinktime, thinkdepth, timeout)
            .map_err(|e| e.to_string())?
    } else if thinktype == 2 {
        return Err("review channel does not support thinktype=2 (infinite)".into());
    } else {
        host.go_movetime_infos(movetime, timeout)
            .map_err(|e| e.to_string())?
    };

    let (mut lines, _) = fold_infos(multipv, &infos);
    if lines.is_empty() {
        lines.push(AnalysisLineDto {
            multipv: 1,
            depth: 0,
            seldepth: 0,
            score_cp: 0,
            nodes: 0,
            nps: None,
            time_ms: None,
            hashfull: None,
            pv: bm.mv.clone(),
            bestmove: bm.mv.clone(),
            bound: None,
        });
    }

    Ok(AnalysisResultDto {
        lines,
        bestmove: bm.mv,
        ponder: bm.ponder,
    })
}

/// In-process explainable position diagnosis (zero subprocess IPC).
#[tauri::command]
pub async fn engine_explain_position(
    state: State<'_, Arc<EngineState>>,
    fen: String,
) -> Result<serde_json::Value, String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let host = state_arc.ensure_inprocess_host()?;
        let _search_guard = state_arc
            .inprocess_search_lock
            .lock()
            .map_err(|e| e.to_string())?;
        let pos = xiangqix_engine::Position::from_fen(fen.trim())?;
        let report = host.explain_position(pos)?;
        serde_json::from_str(&report.to_json())
            .map_err(|e| format!("failed to parse position report JSON: {e}"))
    })
    .await
    .map_err(|e| format!("局面诊断任务失败：{e}"))?
}

/// In-process move-vs-bestmove comparative tactical explanation (zero subprocess IPC).
#[tauri::command]
pub async fn engine_review_move(
    state: State<'_, Arc<EngineState>>,
    fen: String,
    played_uci: String,
    depth: Option<u32>,
    movetime_ms: Option<u64>,
) -> Result<serde_json::Value, String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let host = state_arc.ensure_inprocess_host()?;
        let _search_guard = state_arc
            .inprocess_search_lock
            .lock()
            .map_err(|e| e.to_string())?;
        let pos = xiangqix_engine::Position::from_fen(fen.trim())?;
        let mv = xiangqix_engine::Move::from_uci(played_uci.trim())
            .ok_or_else(|| format!("非法 UCI 着法：{played_uci}"))?;
        let limits = xiangqix_engine::SearchLimits {
            depth: depth.map(|d| d.clamp(1, 20)).or(Some(8)),
            movetime_ms,
            ..xiangqix_engine::SearchLimits::default()
        };
        let review = host.review_move(pos, mv, limits)?;
        serde_json::from_str(&review.to_json())
            .map_err(|e| format!("failed to parse move review JSON: {e}"))
    })
    .await
    .map_err(|e| format!("着法复盘解释任务失败：{e}"))?
}

/// Whole-game review: validate FENs once, analyze plies end→start for hash locality, stream progress.
#[tauri::command]
pub async fn engine_review_game_channel(
    state: State<'_, Arc<EngineState>>,
    args: ReviewGameChannelArgs,
    on_event: Channel<ReviewGameChannelEvent>,
) -> Result<(), String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let my_review_gen = state_arc.review_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let fen = args
            .start_fen
            .clone()
            .unwrap_or_else(|| START_FEN.to_string());
        let fens = rules_replay_all_internal(&fen, &args.moves)?;
        let total = fens.len();
        let started = Instant::now();
        let mut done = 0usize;

        for ply in (0..total).rev() {
            if state_arc.review_gen.load(Ordering::SeqCst) != my_review_gen {
                return Ok(());
            }
            let mut single = args.opts.clone();
            single.fen = fens[ply].clone();
            single.new_game = done == 0;
            let result = match analyze_fen_blocking(&state_arc, &single) {
                Ok(result) => result,
                Err(message) => {
                    if state_arc.review_gen.load(Ordering::SeqCst) != my_review_gen {
                        return Ok(());
                    }
                    let _ = on_event.send(ReviewGameChannelEvent::Error(ReviewGameErrorDto {
                        message,
                    }));
                    return Ok(());
                }
            };
            if state_arc.review_gen.load(Ordering::SeqCst) != my_review_gen {
                return Ok(());
            }
            done += 1;
            let line = result.lines.first();
            let score_cp = line.map(|l| l.score_cp).unwrap_or(0);
            let depth = line.map(|l| l.depth);
            let stm = stm_side_from_fen(&single.fen);
            let red_cp = score_to_red_cp(score_cp, stm);
            let elapsed_ms = started.elapsed().as_millis() as u64;
            let eta_ms = if done > 0 {
                Some(
                    elapsed_ms
                        .saturating_mul((total - done) as u64)
                        .saturating_div(done as u64),
                )
            } else {
                None
            };
            if on_event
                .send(ReviewGameChannelEvent::Progress(ReviewGameProgressDto {
                    ply,
                    total_plies: total,
                    red_cp,
                    score_cp,
                    bestmove: result.bestmove,
                    depth,
                    eta_ms,
                }))
                .is_err()
            {
                return Ok(());
            }
        }
        if state_arc.review_gen.load(Ordering::SeqCst) == my_review_gen {
            let _ = on_event.send(ReviewGameChannelEvent::Done);
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("整局复盘通道失败：{e}"))?
}

fn rules_replay_all_internal(start_fen: &str, moves: &[String]) -> Result<Vec<String>, String> {
    let mut pos = Position::from_fen(start_fen)?;
    let mut fens = Vec::with_capacity(moves.len() + 1);
    fens.push(pos.to_fen());
    for uci in moves {
        let mv = Move::from_uci(uci).ok_or_else(|| format!("bad uci {uci}"))?;
        pos.apply(mv)?;
        fens.push(pos.to_fen());
    }
    Ok(fens)
}

#[tauri::command]
pub async fn cloud_query(fen: String, addr: Option<String>) -> Result<CloudQueryResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let pos = Position::from_fen(&fen)?;
        let base = addr.unwrap_or_else(|| DEFAULT_CLOUD_ADDR.to_string());
        query_board_at(&base, &pos.to_fen())
    })
    .await
    .map_err(|e| format!("云库查询任务失败：{e}"))?
}

/// UCI/UCCI thinktype help for AnalyzeOpts parity.
#[tauri::command]
pub fn parity_thinktype_help() -> String {
    "AnalyzeOpts.thinktype: 0=movetime (thinktime_sec / movetime_ms), 1=depth (thinkdepth), ponder → setoption Ponder, skill_level → setoption Skill Level (default 20), own_book/book_variety → OwnBook (default false), hashfull from info; thinktype=2 → go infinite stream. MultiPV via AnalyzeOpts.multipv.".into()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XqpackLoadResultDto {
    pub asset_kind: String,
    pub version: u32,
    pub key_id: u32,
    pub plain_len: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentifyOpeningDto {
    pub opening_name_zh: Option<String>,
    pub matched_ply: Option<usize>,
}

/// Loads an encrypted `.xqpack` asset (NNUE / Book / Tablebase) into the in-process engine strictly in memory.
/// When `key_hex` is omitted or blank, resolves the key via `asset_keys::resolve_pack_key`.
#[tauri::command]
pub async fn engine_load_xqpack(
    app: tauri::AppHandle,
    state: State<'_, Arc<EngineState>>,
    path: String,
    key_hex: Option<String>,
) -> Result<XqpackLoadResultDto, String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        const MAX_XQPACK_BYTES: u64 = 512 * 1024 * 1024;
        let canon = std::fs::canonicalize(path.trim())
            .map_err(|e| format!("无法访问 .xqpack 路径（{}）：{e}", path.trim()))?;
        let is_xqpack_ext = canon
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("xqpack"))
            .unwrap_or(false);
        if !is_xqpack_ext || !is_under_app_dirs(&app, &canon) {
            return Err("只允许加载应用资产目录内的 .xqpack 加密资源包".into());
        }
        let meta =
            std::fs::metadata(&canon).map_err(|e| format!("读取 .xqpack 元数据失败：{e}"))?;
        if !meta.is_file() || meta.len() > MAX_XQPACK_BYTES {
            return Err("资源包文件无效或体积超出安全上限（512 MiB）".into());
        }
        let host = state_arc.ensure_inprocess_host()?;
        let data = std::fs::read(&canon)
            .map_err(|e| format!("读取 .xqpack 失败（{}）：{e}", canon.display()))?;
        let hdr = xiangqix_engine::inspect_pack_header(&data)?;
        let key = match key_hex.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(hex) => xiangqix_engine::parse_key_hex(hex)?,
            None => crate::asset_keys::resolve_pack_key(Some(&app), hdr.key_id)?,
        };
        host.apply_option(xiangqix_engine::EngineOptionUpdate::LoadPackBytes {
            data: Arc::from(data),
            key,
        })?;
        Ok(XqpackLoadResultDto {
            asset_kind: hdr.asset_kind.name().to_string(),
            version: hdr.version,
            key_id: hdr.key_id,
            plain_len: hdr.plain_len,
        })
    })
    .await
    .map_err(|e| format!("加载加密资源包失败：{e}"))?
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookProbeMoveDto {
    pub uci: String,
    pub weight: u16,
    pub win_permille: Option<u16>,
    pub frequency_pct: u8,
}

pub(crate) fn probe_builtin_book_entries(
    state: &EngineState,
    fen: &str,
) -> Result<Vec<BookProbeMoveDto>, String> {
    let book = state
        .builtin_book
        .lock()
        .map_err(|_| "builtin book lock poisoned".to_string())?
        .clone();
    let Some(book) = book else {
        return Ok(Vec::new());
    };
    let pos = xiangqix_engine::Position::from_fen(fen.trim())?;
    let entries = book.probe_all(&pos);
    if entries.is_empty() {
        return Ok(Vec::new());
    }
    let total_weight: u64 = entries.iter().map(|e| e.weight as u64).sum::<u64>().max(1);
    Ok(entries
        .into_iter()
        .map(|e| BookProbeMoveDto {
            uci: e.mv.to_uci(),
            weight: e.weight,
            win_permille: (e.win_permille != xiangqix_engine::book::WIN_PERMILLE_UNKNOWN
                && e.win_permille <= 1000)
                .then_some(e.win_permille),
            frequency_pct: (((e.weight as u64) * 100 + total_weight / 2) / total_weight)
                .clamp(1, 100) as u8,
        })
        .collect())
}

/// Probes the bundled official `.xqbook` opening book for `fen`.
#[tauri::command]
pub fn engine_probe_book(
    state: State<'_, Arc<EngineState>>,
    fen: String,
) -> Result<Vec<BookProbeMoveDto>, String> {
    probe_builtin_book_entries(&state, &fen)
}

/// Identifies the deepest classical Chinese Xiangqi opening name (`openingNameZh`) along a move list.
#[tauri::command]
pub fn engine_identify_opening(
    start_fen: Option<String>,
    moves_uci: Vec<String>,
) -> Result<IdentifyOpeningDto, String> {
    let start_str = start_fen
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(START_FEN);
    let pos = xiangqix_engine::Position::from_fen(start_str)?;
    if moves_uci.is_empty() {
        return Ok(IdentifyOpeningDto {
            opening_name_zh: xiangqix_engine::identify_opening(&pos).map(str::to_string),
            matched_ply: None,
        });
    }
    let mut moves = Vec::with_capacity(moves_uci.len());
    for u in &moves_uci {
        let mv = xiangqix_engine::Move::from_uci(u.trim())
            .ok_or_else(|| format!("非法 UCI 着法：{u}"))?;
        moves.push(mv);
    }
    let matched = xiangqix_engine::identify_opening_from_moves(&pos, &moves);
    Ok(IdentifyOpeningDto {
        opening_name_zh: matched.map(|(_, name)| name.to_string()),
        matched_ply: matched.map(|(ply, _)| ply),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dual_engine_quota_splits_and_restores() {
        let budget = ResourceBudget {
            threads: None,
            hash_mb: None,
            split_on_dual: true,
        };
        // Default fair share on 8-thread CPU is 4 threads / 128MB Hash; dual split halves to 2 / 64MB.
        let split = compute_slot_allocation(&budget, true, false, false, 8);
        assert_eq!(split.threads, Some(2));
        assert_eq!(split.hash_mb, Some(64));
        assert!(split.is_split);

        let restored = compute_slot_allocation(&budget, false, true, false, 8);
        assert_eq!(restored.threads, Some(4));
        assert_eq!(restored.hash_mb, Some(128));
        assert!(!restored.is_split);

        // Observe mode reserves extra headroom for capture + vision threads.
        let observe = compute_slot_allocation(&budget, false, false, true, 8);
        assert_eq!(observe.threads, Some(3));
        assert!(!observe.is_split);

        let explicit = ResourceBudget {
            threads: Some(6),
            hash_mb: Some(512),
            split_on_dual: true,
        };
        let split_exp = compute_slot_allocation(&explicit, true, false, false, 16);
        assert_eq!(split_exp.threads, Some(3));
        assert_eq!(split_exp.hash_mb, Some(256));

        let unsplit = ResourceBudget {
            threads: Some(6),
            hash_mb: Some(512),
            split_on_dual: false,
        };
        let nosplit = compute_slot_allocation(&unsplit, true, false, false, 16);
        assert_eq!(nosplit.threads, Some(6));
        assert_eq!(nosplit.hash_mb, Some(512));
        assert!(!nosplit.is_split);
    }

    #[test]
    fn default_study_threads_scales_fairly_by_cpu_count() {
        assert_eq!(default_study_threads(4, false), 2);
        assert_eq!(default_study_threads(8, false), 4);
        assert_eq!(default_study_threads(16, false), 4);
        assert_eq!(default_study_threads(4, true), 1);
        assert_eq!(default_study_threads(8, true), 3);
        assert_eq!(default_study_threads(16, true), 3);
    }

    #[test]
    fn build_inprocess_limits_supports_budget_mode() {
        let opts = AnalyzeOpts {
            fen: String::new(),
            multipv: Some(2),
            ponder: Some(false),
            thinktype: Some(3),
            thinktime_sec: None,
            thinkdepth: Some(18),
            movetime_ms: Some(1200),
            skill_level: None,
            limit_strength: None,
            uci_elo: None,
            own_book: None,
            book_variety: None,
            new_game: false,
        };
        let limits = build_inprocess_limits(&opts, 2);
        assert!(!limits.infinite);
        assert_eq!(limits.depth, Some(18));
        assert_eq!(limits.movetime_ms, Some(1200));
        assert_eq!(limits.soft_movetime_ms, Some(660));
    }

    #[test]
    fn fold_infos_preserves_pv_across_currmove_and_heartbeat_lines() {
        use xq_uci_wire::{parse_line, EngineLine};
        let raw = [
            "info depth 16 seldepth 22 multipv 1 score cp 45 nodes 50000 nps 120000 hashfull 80 pv h2e2 h9g7",
            "info depth 16 seldepth 20 multipv 2 score cp 12 nodes 50000 nps 120000 pv b0c2 b9c7",
            "info depth 17 currmove h2e2 currmovenumber 1",
            "info depth 17 currmove b0c2 currmovenumber 2",
            "info nodes 82000 nps 140000 hashfull 110 time 600",
        ];
        let infos: Vec<xq_uci_wire::Info> = raw
            .iter()
            .filter_map(|l| match parse_line(l) {
                EngineLine::Info(i) => Some(i),
                _ => None,
            })
            .collect();
        let (lines, hf) = fold_infos(2, &infos);
        assert_eq!(hf, Some(110));
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].multipv, 1);
        assert_eq!(lines[0].depth, 16);
        assert_eq!(lines[0].score_cp, 45);
        assert_eq!(lines[0].bestmove, "h2e2");
        assert_eq!(lines[0].pv, "h2e2 h9g7");
        assert_eq!(lines[0].nodes, 82000);
        assert_eq!(lines[0].nps, Some(140000));
        assert_eq!(lines[1].multipv, 2);
        assert_eq!(lines[1].bestmove, "b0c2");
    }

    #[test]
    fn score_to_cp_encodes_mate_zero_as_mated_and_orders_mates_strictly() {
        assert_eq!(score_to_cp(Some(Score::Mate(1))), 99_999);
        assert_eq!(score_to_cp(Some(Score::Mate(3))), 99_997);
        assert_eq!(score_to_cp(Some(Score::Mate(-3))), -99_997);
        assert_eq!(score_to_cp(Some(Score::Mate(-1))), -99_999);
        assert_eq!(score_to_cp(Some(Score::Mate(0))), -100_000);
        assert!(score_to_cp(Some(Score::Mate(1))) > score_to_cp(Some(Score::Mate(3))));
        assert!(score_to_cp(Some(Score::Mate(-3))) > score_to_cp(Some(Score::Mate(-1))));
        assert!(score_to_cp(Some(Score::Mate(-1))) > score_to_cp(Some(Score::Mate(0))));
    }

    #[test]
    fn multipv_assembler_prevents_mixed_depth_duplicates_and_inversions() {
        let t0 = Instant::now();
        let mut asm = MultiPvSnapshotAssembler::new(2, t0);
        let mk = |multipv: u32, depth: u32, score_cp: i32, pv: &str, bound: Option<&str>| {
            let bestmove = pv.split_whitespace().next().unwrap_or("").to_string();
            AnalysisLineDto {
                multipv,
                depth,
                seldepth: depth,
                score_cp,
                nodes: 1000,
                nps: Some(50_000),
                time_ms: Some(10),
                hashfull: Some(5),
                pv: pv.to_string(),
                bestmove,
                bound: bound.map(str::to_string),
            }
        };

        // Depth 1..3 held back by min-depth gate before 120ms
        assert!(asm.push(mk(1, 2, 30, "h2e2 h9g7", None), t0).is_none());
        assert!(asm.push(mk(2, 2, 10, "b0c2 b9c7", None), t0).is_none());

        // Complete depth 10 emits atomically
        assert!(asm
            .push(
                mk(1, 10, 40, "h2e2 h9g7", None),
                t0 + Duration::from_millis(20)
            )
            .is_none());
        let (lines10, _) = asm
            .push(
                mk(2, 10, 25, "b0c2 b9c7", None),
                t0 + Duration::from_millis(25),
            )
            .expect("depth 10 should emit once complete");
        assert_eq!(lines10.len(), 2);
        assert_eq!(lines10[0].bestmove, "h2e2");
        assert_eq!(lines10[1].bestmove, "b0c2");

        // Depth 11 multipv 1 promotes b0c2 ahead of h2e2: must NOT emit duplicate b0c2!
        assert!(asm
            .push(
                mk(1, 11, 55, "b0c2 b9c7 h2e2", None),
                t0 + Duration::from_millis(80)
            )
            .is_none());

        // 1-ply upperbound at depth 11 for slot 2 must NOT overwrite or trigger commit
        assert!(asm
            .push(
                mk(2, 11, 15, "h2e2", Some("upperbound")),
                t0 + Duration::from_millis(90)
            )
            .is_none());

        // Exact depth 11 multipv 2 completes the atomic iteration cleanly
        let (lines11, _) = asm
            .push(
                mk(2, 11, 35, "h2e2 h9g7", None),
                t0 + Duration::from_millis(100),
            )
            .expect("depth 11 should emit atomically");
        assert_eq!(lines11.len(), 2);
        assert_eq!(lines11[0].bestmove, "b0c2");
        assert_eq!(lines11[0].score_cp, 55);
        assert_eq!(lines11[1].bestmove, "h2e2");
        assert_eq!(lines11[1].score_cp, 35);
    }

    #[test]
    fn fold_infos_deduplicates_promoted_move_and_protects_exact_pv_from_1ply_bound() {
        use xq_uci_wire::{parse_line, EngineLine};
        let raw = [
            "info depth 14 multipv 1 score cp 40 pv h2e2 h9g7 h0g2",
            "info depth 14 multipv 2 score cp 35 pv b0c2 b9c7 b2e2",
            "info depth 15 multipv 1 score cp 52 pv b0c2 b9c7 h2e2",
            "info depth 15 multipv 2 score cp 10 upperbound pv h2e2",
        ];
        let infos: Vec<xq_uci_wire::Info> = raw
            .iter()
            .filter_map(|l| match parse_line(l) {
                EngineLine::Info(i) => Some(i),
                _ => None,
            })
            .collect();
        let (lines, _) = fold_infos(2, &infos);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].bestmove, "b0c2");
        assert_eq!(lines[0].score_cp, 52);
        assert_eq!(lines[1].bestmove, "h2e2");
        // Preserves depth-14 exact multi-move PV rather than the 1-ply upperbound
        assert_eq!(lines[1].pv, "h2e2 h9g7 h0g2");
        assert!(lines[1].bound.is_none());
    }

    #[test]
    fn builtin_engine_default_and_switch_work_cleanly() {
        let state = EngineState::default();
        let dto = read_slot_config_dto(&state, &state.primary).unwrap();
        assert!(dto.available);
        assert!(dto.is_builtin);
        assert_eq!(dto.resolved.as_deref(), Some(BUILTIN_ENGINE_ID));
        assert_eq!(dto.detected_protocol.as_deref(), Some("uci"));

        let tmp =
            std::env::temp_dir().join(format!("xiangqix_fake_ext_engine_{}", std::process::id()));
        std::fs::write(&tmp, b"stub").unwrap();
        let ext_dto = state
            .configure_slot_sync(
                SlotId::Primary,
                EngineConfigArgs {
                    path: tmp.display().to_string(),
                    working_dir: None,
                    eval_file: None,
                    protocol: None,
                },
            )
            .unwrap();
        assert!(!ext_dto.is_builtin);
        assert_eq!(
            ext_dto.resolved.as_deref(),
            Some(tmp.to_string_lossy().as_ref())
        );

        let back_dto = state
            .configure_slot_sync(
                SlotId::Primary,
                EngineConfigArgs {
                    path: BUILTIN_ENGINE_ID.to_string(),
                    working_dir: None,
                    eval_file: None,
                    protocol: Some("uci".to_string()),
                },
            )
            .unwrap();
        assert!(back_dto.is_builtin);
        assert_eq!(back_dto.resolved.as_deref(), Some(BUILTIN_ENGINE_ID));
        let _ = std::fs::remove_file(&tmp);
    }

    #[test]
    fn engine_movegen_matches_xq_rules_golden_oracle() {
        use xiangqix_engine::movegen::{generate_legal, MoveList};
        use xiangqix_engine::Position as EnginePos;

        let mut fens = vec![
            START_FEN.to_string(),
            // Flying general + pinned pieces + cannon screens + knight legs + elephant eyes
            "4k4/4a4/4b4/4n4/4c4/4R4/9/9/9/4K4 w - - 0 1".to_string(),
            "r1bakab1r/9/1cn2nc2/p1p1p1p1p/9/2P6/P3P1P1P/1C2C1N2/9/RNBAKABR1 b - - 1 2".to_string(),
            "2bak4/4a4/4b4/p3R3p/9/2N6/P3P3P/4C4/4A4/2BAK4 w - - 0 15".to_string(),
            // Cross-river pawns (rank 4 and rank 5 asymmetry) & double checks
            "3k5/4a4/4b4/1C2n4/2p1P4/2P1p4/9/4N4/4R4/4K4 w - - 0 1".to_string(),
            "3k5/4a4/4b4/1C2n4/2p1P4/2P1p4/9/4N4/4R4/4K4 b - - 0 1".to_string(),
        ];

        for line in include_str!("../../../../fixtures/fens.txt").lines() {
            let trimmed = line.trim();
            if !trimmed.is_empty() && !trimmed.starts_with('#') {
                fens.push(trimmed.to_string());
            }
        }

        for fen in fens {
            let oracle = Position::from_fen(&fen).expect("oracle fen");
            let mut oracle_moves: Vec<String> = oracle
                .legal_moves()
                .into_iter()
                .map(|m| m.to_uci())
                .collect();
            oracle_moves.sort();

            let mut eng_pos = EnginePos::from_fen(&fen).expect("engine fen");
            let mut eng_list = MoveList::new();
            generate_legal(&mut eng_pos, &mut eng_list);
            let mut eng_moves: Vec<String> =
                eng_list.as_slice().iter().map(|m| m.to_uci()).collect();
            eng_moves.sort();

            assert_eq!(eng_moves, oracle_moves, "parity mismatch on FEN: {fen}");
        }
    }

    #[test]
    fn configure_slot_rejects_directories_archives_and_nnue() {
        let state = EngineState::default();
        let pid = std::process::id();
        let base_dir = std::env::temp_dir().join(format!("xiangqix_slot_val_{pid}"));
        std::fs::create_dir_all(&base_dir).unwrap();

        let dir_err = state
            .configure_slot_sync(
                SlotId::Secondary,
                EngineConfigArgs {
                    path: base_dir.display().to_string(),
                    working_dir: None,
                    eval_file: None,
                    protocol: None,
                },
            )
            .unwrap_err();
        assert!(
            dir_err.contains("不是可执行文件"),
            "unexpected error: {dir_err}"
        );

        let archive_path = base_dir.join("uci-engine.7z");
        std::fs::write(&archive_path, b"7z").unwrap();
        let archive_err = state
            .configure_slot_sync(
                SlotId::Secondary,
                EngineConfigArgs {
                    path: archive_path.display().to_string(),
                    working_dir: None,
                    eval_file: None,
                    protocol: None,
                },
            )
            .unwrap_err();
        assert!(
            archive_err.contains("压缩包"),
            "unexpected error: {archive_err}"
        );

        let nnue_path = base_dir.join("engine.nnue");
        std::fs::write(&nnue_path, b"nnue").unwrap();
        let nnue_err = state
            .configure_slot_sync(
                SlotId::Secondary,
                EngineConfigArgs {
                    path: nnue_path.display().to_string(),
                    working_dir: None,
                    eval_file: None,
                    protocol: None,
                },
            )
            .unwrap_err();
        assert!(nnue_err.contains(".nnue"), "unexpected error: {nnue_err}");

        let _ = std::fs::remove_dir_all(&base_dir);
    }

    #[test]
    fn builtin_primary_and_external_secondary_slots_stay_isolated() {
        let state = EngineState::default();
        let pid = std::process::id();
        let ext_bin = std::env::temp_dir().join(format!("xiangqix_sec_stub_{pid}"));
        std::fs::write(&ext_bin, b"#!/bin/sh\n").unwrap();

        let primary_dto = state
            .configure_slot_sync(
                SlotId::Primary,
                EngineConfigArgs {
                    path: BUILTIN_ENGINE_ID.to_string(),
                    working_dir: None,
                    eval_file: None,
                    protocol: Some("uci".to_string()),
                },
            )
            .unwrap();
        assert!(primary_dto.is_builtin);
        assert_eq!(primary_dto.resolved.as_deref(), Some(BUILTIN_ENGINE_ID));

        let secondary_dto = state
            .configure_slot_sync(
                SlotId::Secondary,
                EngineConfigArgs {
                    path: ext_bin.display().to_string(),
                    working_dir: None,
                    eval_file: None,
                    protocol: None,
                },
            )
            .unwrap();
        assert!(!secondary_dto.is_builtin);
        assert!(secondary_dto.available);
        assert_eq!(
            secondary_dto.resolved.as_deref(),
            Some(ext_bin.to_string_lossy().as_ref())
        );

        assert_eq!(
            state.primary.resolve_target().unwrap(),
            ResolvedEngine::Builtin
        );
        assert_eq!(
            state.secondary.resolve_target().unwrap(),
            ResolvedEngine::External(ext_bin.clone())
        );

        ensure_external_executable(&ext_bin);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&ext_bin).unwrap().permissions().mode();
            assert_ne!(mode & 0o111, 0, "expected executable bit to be set");
        }

        let _ = std::fs::remove_file(&ext_bin);
    }

    #[test]
    fn format_start_error_explains_sigill_sigkill_and_bad_exec_format() {
        let sigill_msg = format_engine_start_error(
            "第二引擎",
            "/tmp/uci-engine",
            HostError::Protocol("engine exited (signal 4)".into()),
        );
        assert!(
            sigill_msg.contains("SIGILL"),
            "unexpected msg: {sigill_msg}"
        );
        assert!(
            sigill_msg.contains("CPU 指令集不兼容"),
            "unexpected msg: {sigill_msg}"
        );

        let sigkill_msg = format_engine_start_error(
            "第二引擎",
            "/tmp/uci-engine",
            HostError::Protocol("engine exited (signal 9)".into()),
        );
        if cfg!(target_os = "macos") {
            assert!(
                sigkill_msg.contains("访达右键"),
                "unexpected msg: {sigkill_msg}"
            );
        } else {
            assert!(
                sigkill_msg.contains("SIGKILL"),
                "unexpected msg: {sigkill_msg}"
            );
        }

        let legacy_none_msg = format_engine_start_error(
            "第二引擎",
            "/tmp/uci-engine",
            HostError::Protocol("engine exited (None)".into()),
        );
        if cfg!(target_os = "macos") {
            assert!(
                legacy_none_msg.contains("访达右键"),
                "unexpected msg: {legacy_none_msg}"
            );
        } else {
            assert!(
                legacy_none_msg.contains("协议握手或运行异常"),
                "unexpected msg: {legacy_none_msg}"
            );
        }

        let enoexec_msg = format_engine_start_error(
            "第二引擎",
            "/tmp/uci-engine.exe",
            HostError::Io(std::io::Error::from_raw_os_error(8)),
        );
        assert!(
            enoexec_msg.contains("不兼容"),
            "unexpected msg: {enoexec_msg}"
        );
    }

    #[test]
    fn inprocess_builtin_analyze_works_without_subprocess() {
        let state = EngineState::default();
        assert!(is_builtin_slot(&state, SlotId::Primary));
        let opts = AnalyzeOpts {
            fen: START_FEN.to_string(),
            movetime_ms: None,
            multipv: Some(2),
            ponder: None,
            thinktype: Some(1),
            thinktime_sec: Some(2),
            thinkdepth: Some(2),
            skill_level: None,
            limit_strength: None,
            uci_elo: None,
            own_book: Some(false),
            book_variety: None,
            new_game: true,
        };
        let res = analyze_fen_blocking(&state, &opts).expect("in-process builtin analyze");
        assert_eq!(res.bestmove.len(), 4, "bestmove={}", res.bestmove);
        assert!(!res.lines.is_empty());
        assert!(
            state.primary.host.lock().unwrap().is_none(),
            "should not spawn subprocess"
        );
        state.shutdown_all();
    }

    #[test]
    fn inprocess_xqpack_decrypt_and_opening_id_work() {
        let book = xiangqix_engine::OpeningBook::init_builtin();
        let raw_book = book.to_binary_bytes();
        let key = [0x5Au8; 32];
        let nonce = [0x11u8; 12];
        let packed = xiangqix_engine::pack_asset(
            xiangqix_engine::PackAssetKind::Book,
            9,
            &key,
            &nonce,
            &raw_book,
        );
        let state = EngineState::default();
        let host = state.ensure_inprocess_host().expect("inprocess host");
        host.apply_option(xiangqix_engine::EngineOptionUpdate::LoadPackBytes {
            data: Arc::from(packed),
            key,
        })
        .expect("in-memory xqpack load should succeed");
        state.shutdown_all();

        let id_res = engine_identify_opening(
            None,
            vec![
                "h2e2".to_string(),
                "h9g7".to_string(),
                "h0g2".to_string(),
                "i9h9".to_string(),
                "i0h0".to_string(),
                "b9c7".to_string(),
                "c3c4".to_string(),
                "g6g5".to_string(),
                "h0h6".to_string(),
                "g7f5".to_string(),
            ],
        )
        .expect("opening id should succeed");
        assert_eq!(
            id_res.opening_name_zh.as_deref(),
            Some("中炮过河车对屏风马左马盘河")
        );
        assert_eq!(id_res.matched_ply, Some(10));
    }

    #[test]
    fn bundled_xqbook_and_tablebase_probe_when_staged() {
        let manifest = crate::engine_net::manifest().expect("manifest");
        let book_file = manifest
            .book_file
            .as_deref()
            .unwrap_or("xiangqix_book_v7.xqbook");
        // 加密内置资产在运行时由 load_xqpack_to_host 走内存解密，不能按明文路径直读；
        // 其解密正确性由引擎侧 round-trip 测试与 asset_catalog 验包测试覆盖。
        if book_file.ends_with(".xqpack") {
            return;
        }
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
        let book_path = root.join("books").join(book_file);
        let tb_dir = root.join("tablebase");
        if !book_path.is_file() || !tb_dir.is_dir() {
            return;
        }

        let book = xiangqix_engine::OpeningBook::load_from_file(&book_path).expect("load xqbook");
        assert!(book.len_entries() >= 10_000);

        let state = EngineState::default();
        *state.builtin_book_file.lock().unwrap() = Some(book_path.clone());
        *state.builtin_book.lock().unwrap() = Some(Arc::new(book));
        *state.builtin_tb_dir.lock().unwrap() = Some(tb_dir);
        *state.builtin_tb_shards.lock().unwrap() = 25;

        let dto = read_slot_config_dto(&state, &state.primary).expect("read dto");
        assert_eq!(dto.builtin_book_name.as_deref(), Some(book_file));
        assert!(dto.builtin_book_entries >= 10_000);
        assert!(dto.builtin_tb_ready);
        assert_eq!(dto.builtin_tb_shards, 25);

        let probed = probe_builtin_book_entries(&state, START_FEN).expect("probe builtin book");
        assert!(
            probed.len() >= 10,
            "expected >= 10 ply-0 book moves, got {}",
            probed.len()
        );
        let sum_pct: u32 = probed.iter().map(|m| m.frequency_pct as u32).sum();
        assert!(sum_pct >= 80, "expected valid frequency sum, got {sum_pct}");

        let host = state.ensure_inprocess_host().expect("inprocess host");
        host.apply_option(xiangqix_engine::EngineOptionUpdate::OwnBook(true))
            .expect("enable own book");
        let start_pos = xiangqix_engine::Position::from_fen(START_FEN).unwrap();
        let outcome = host
            .search_blocking(
                start_pos,
                xiangqix_engine::SearchLimits {
                    depth: Some(1),
                    ..xiangqix_engine::SearchLimits::default()
                },
                |_| {},
            )
            .expect("book search");
        assert_eq!(outcome.bestmove.to_uci().len(), 4);

        // KRvK exact endgame tablebase hit (legal off-file KRvK position).
        let krvk_fen = "3k5/9/9/9/9/9/9/9/2R6/4K4 w - - 0 1";
        let krvk_opts = AnalyzeOpts {
            fen: krvk_fen.to_string(),
            movetime_ms: None,
            multipv: Some(1),
            ponder: None,
            thinktype: Some(1),
            thinktime_sec: Some(2),
            thinkdepth: Some(1),
            skill_level: None,
            limit_strength: None,
            uci_elo: None,
            own_book: Some(false),
            book_variety: None,
            new_game: true,
        };
        let krvk_res = analyze_fen_blocking(&state, &krvk_opts).expect("krvk tb analyze");
        assert!(
            !krvk_res.lines.is_empty() && krvk_res.lines[0].score_cp >= 20_000,
            "expected winning TB score >= 20000 cp for KRvK, got {:?} bestmove={}",
            krvk_res.lines.first().map(|l| l.score_cp),
            krvk_res.bestmove
        );
        state.shutdown_all();
    }

    #[test]
    fn compute_slot_allocation_clamps_extreme_hash_mb() {
        let budget = ResourceBudget {
            threads: Some(64),
            hash_mb: Some(999_999),
            split_on_dual: false,
        };
        let alloc = compute_slot_allocation(&budget, false, false, false, 8);
        assert_eq!(alloc.threads, Some(8));
        assert_eq!(alloc.hash_mb, Some(MAX_SAFE_HASH_MB));

        let split_budget = ResourceBudget {
            threads: Some(8),
            hash_mb: Some(999_999),
            split_on_dual: true,
        };
        let split_alloc = compute_slot_allocation(&split_budget, true, false, false, 8);
        assert_eq!(split_alloc.hash_mb, Some(MAX_SAFE_HASH_MB / 2));
    }
}
