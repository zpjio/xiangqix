// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(any(target_os = "linux", test))]
fn should_disable_dmabuf(
    force_dmabuf: bool,
    already_set: bool,
    xdg_session_type: Option<&str>,
    wayland_display_set: bool,
    nvidia_driver_present: bool,
) -> bool {
    if force_dmabuf || already_set {
        return false;
    }
    let is_wayland = xdg_session_type
        .map(|v| v.trim().eq_ignore_ascii_case("wayland"))
        .unwrap_or(false)
        || wayland_display_set;
    is_wayland || nvidia_driver_present
}

/// Guard WebKitGTK against Wayland / NVIDIA DMABUF renderer black screens and crashes.
/// Must execute before GTK / Tauri initializes.
#[cfg(target_os = "linux")]
fn apply_linux_webkit_workarounds() {
    let force_dmabuf = std::env::var_os("XIANGQIX_FORCE_DMABUF").is_some();
    let already_set = std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_some();
    let xdg_session = std::env::var("XDG_SESSION_TYPE").ok();
    let wayland_display_set = std::env::var_os("WAYLAND_DISPLAY").is_some();
    let nvidia_present = std::path::Path::new("/proc/driver/nvidia/version").exists();
    if should_disable_dmabuf(
        force_dmabuf,
        already_set,
        xdg_session.as_deref(),
        wayland_display_set,
        nvidia_present,
    ) {
        // Executed single-threaded at process startup before spawning any worker threads.
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

/// macOS has no `PR_SET_PDEATHSIG` / JobObject equivalent in
/// `xq_uci_host_desktop::os_guard`, so a `--builtin-engine` child can outlive a
/// killed parent (e.g. an interrupted `cargo test`) and block the next e2e run.
/// Watch the parent pid and exit as soon as it changes.
#[cfg(target_os = "macos")]
fn watch_parent_exit() {
    extern "C" {
        fn getppid() -> i32;
    }
    let parent = unsafe { getppid() };
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(500));
        if unsafe { getppid() } != parent {
            std::process::exit(0);
        }
    });
}

/// Linux uses `PR_SET_PDEATHSIG` and Windows a kill-on-close JobObject; both
/// are set up by the host's `spawn_guarded`, so no watchdog is needed there.
#[cfg(not(target_os = "macos"))]
fn watch_parent_exit() {}

fn main() {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--builtin-engine")) {
        watch_parent_exit();
        xiangqix_engine::uci::run_stdio_with_key_resolver(
            xiangqix_desktop_lib::asset_keys::builtin_uci_key_resolver(),
        );
        return;
    }

    #[cfg(target_os = "linux")]
    apply_linux_webkit_workarounds();

    xiangqix_desktop_lib::run()
}

#[cfg(test)]
mod tests {
    use super::should_disable_dmabuf;

    #[test]
    fn dmabuf_guard_respects_overrides_and_detects_wayland_nvidia() {
        assert!(!should_disable_dmabuf(
            true,
            false,
            Some("wayland"),
            true,
            true
        ));
        assert!(!should_disable_dmabuf(
            false,
            true,
            Some("wayland"),
            true,
            true
        ));
        assert!(should_disable_dmabuf(
            false,
            false,
            Some("Wayland"),
            false,
            false
        ));
        assert!(should_disable_dmabuf(
            false,
            false,
            Some("x11"),
            true,
            false
        ));
        assert!(should_disable_dmabuf(
            false,
            false,
            Some("x11"),
            false,
            true
        ));
        assert!(!should_disable_dmabuf(
            false,
            false,
            Some("x11"),
            false,
            false
        ));
    }
}
