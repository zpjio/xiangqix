//! OS-level child process lifecycle guards so UCI/UCCI engines cannot survive
//! an ungraceful host crash, abort, or task-manager termination.

use std::process::{Child, Command};

/// Configure parent-death signal before `Command::spawn` (Linux).
#[cfg(target_os = "linux")]
pub fn configure_command_before_spawn(cmd: &mut Command) {
    use std::os::unix::process::CommandExt;

    const PR_SET_PDEATHSIG: std::ffi::c_int = 1;
    const SIGTERM: std::ffi::c_int = 15;

    extern "C" {
        fn prctl(
            option: std::ffi::c_int,
            arg2: std::ffi::c_ulong,
            arg3: std::ffi::c_ulong,
            arg4: std::ffi::c_ulong,
            arg5: std::ffi::c_ulong,
        ) -> std::ffi::c_int;
        fn getpid() -> i32;
        fn getppid() -> i32;
        fn kill(pid: i32, sig: std::ffi::c_int) -> std::ffi::c_int;
    }

    let expected_ppid = unsafe { getpid() };
    unsafe {
        cmd.pre_exec(move || {
            let rc = prctl(PR_SET_PDEATHSIG, SIGTERM as std::ffi::c_ulong, 0, 0, 0);
            if rc != 0 {
                return Err(std::io::Error::last_os_error());
            }
            if getppid() != expected_ppid {
                let _ = kill(getpid(), SIGTERM);
            }
            Ok(())
        });
    }
}

/// Configure parent-death signal before `Command::spawn` (no-op on non-Linux).
#[cfg(not(target_os = "linux"))]
pub fn configure_command_before_spawn(_cmd: &mut Command) {}

/// Spawn an engine child process with OS-level lifecycle guards and cross-process
/// handle/thread safety.
///
/// - On Linux, `PR_SET_PDEATHSIG` binds to the *spawning thread* rather than the
///   calling process (`man 2 prctl`). Invoking `spawn()` inside short-lived worker
///   threads (such as Tokio `spawn_blocking`) would send `SIGTERM` to the engine as
///   soon as the worker thread idles out (~10s). Routing all spawns through a single
///   process-lifetime spawner thread guarantees `PR_SET_PDEATHSIG` fires only when
///   the host process itself terminates.
/// - On Windows/macOS, serializing `spawn()` avoids concurrent handle inheritance
///   races across multiple engine slots (`CreateProcess` with `bInheritHandles`).
#[cfg(target_os = "linux")]
pub fn spawn_guarded(cmd: Command) -> std::io::Result<Child> {
    use std::sync::{mpsc, OnceLock};

    type SpawnReq = (Command, mpsc::SyncSender<std::io::Result<Child>>);
    static SPAWNER: OnceLock<mpsc::Sender<SpawnReq>> = OnceLock::new();

    let tx = SPAWNER.get_or_init(|| {
        let (req_tx, req_rx) = mpsc::channel::<SpawnReq>();
        std::thread::Builder::new()
            .name("xq-uci-spawner".to_string())
            .spawn(move || {
                while let Ok((mut cmd, reply_tx)) = req_rx.recv() {
                    configure_command_before_spawn(&mut cmd);
                    let _ = reply_tx.send(cmd.spawn());
                }
            })
            .expect("failed to spawn xq-uci-spawner thread");
        req_tx
    });

    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    tx.send((cmd, reply_tx)).map_err(|_| {
        std::io::Error::new(
            std::io::ErrorKind::BrokenPipe,
            "engine spawner thread stopped",
        )
    })?;
    reply_rx.recv().map_err(|_| {
        std::io::Error::new(
            std::io::ErrorKind::BrokenPipe,
            "engine spawner thread dropped response",
        )
    })?
}

/// Spawn an engine child process with OS-level lifecycle guards and serialized
/// handle creation across engine slots.
#[cfg(not(target_os = "linux"))]
pub fn spawn_guarded(mut cmd: Command) -> std::io::Result<Child> {
    use std::sync::{Mutex, OnceLock};

    static SPAWN_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    let lock = SPAWN_LOCK.get_or_init(|| Mutex::new(()));
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());

    configure_command_before_spawn(&mut cmd);
    let child = cmd.spawn()?;
    bind_child_after_spawn(&child);
    Ok(child)
}

/// Bind spawned engine child to a kill-on-close Windows JobObject.
#[cfg(windows)]
pub fn bind_child_after_spawn(child: &Child) {
    use std::os::windows::io::AsRawHandle;
    use std::sync::OnceLock;

    type BOOL = i32;
    type HANDLE = *mut std::ffi::c_void;
    type DWORD = u32;

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: i32 = 9;
    const JOB_OBJECT_LIMIT_BREAKAWAY_OK: u32 = 0x0000_0800;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;

    #[repr(C)]
    #[allow(non_snake_case)]
    struct JobObjectBasicLimitInformation {
        PerProcessUserTimeLimit: i64,
        PerJobUserTimeLimit: i64,
        LimitFlags: DWORD,
        MinimumWorkingSetSize: usize,
        MaximumWorkingSetSize: usize,
        ActiveProcessLimit: DWORD,
        Affinity: usize,
        PriorityClass: DWORD,
        SchedulingClass: DWORD,
    }

    #[repr(C)]
    #[allow(non_snake_case)]
    struct IoCounters {
        ReadOperationCount: u64,
        WriteOperationCount: u64,
        OtherOperationCount: u64,
        ReadTransferCount: u64,
        WriteTransferCount: u64,
        OtherTransferCount: u64,
    }

    #[repr(C)]
    #[allow(non_snake_case)]
    struct JobObjectExtendedLimitInformation {
        BasicLimitInformation: JobObjectBasicLimitInformation,
        IoInfo: IoCounters,
        ProcessMemoryLimit: usize,
        JobMemoryLimit: usize,
        PeakProcessMemoryUsed: usize,
        PeakJobMemoryUsed: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(lpJobAttributes: *mut std::ffi::c_void, lpName: *const u16) -> HANDLE;
        fn SetInformationJobObject(
            hJob: HANDLE,
            JobObjectInformationClass: i32,
            lpJobObjectInformation: *const std::ffi::c_void,
            cbJobObjectInformationLength: DWORD,
        ) -> BOOL;
        fn AssignProcessToJobObject(hJob: HANDLE, hProcess: HANDLE) -> BOOL;
        fn CloseHandle(hObject: HANDLE) -> BOOL;
    }

    struct JobHandle(HANDLE);
    unsafe impl Send for JobHandle {}
    unsafe impl Sync for JobHandle {}

    static KILL_ON_CLOSE_JOB: OnceLock<Option<JobHandle>> = OnceLock::new();

    let job_opt = KILL_ON_CLOSE_JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
        if job.is_null() {
            return None;
        }
        let mut info: JobObjectExtendedLimitInformation = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
        let ok = SetInformationJobObject(
            job,
            JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
            (&info as *const JobObjectExtendedLimitInformation).cast(),
            std::mem::size_of::<JobObjectExtendedLimitInformation>() as DWORD,
        );
        if ok == 0 {
            let _ = CloseHandle(job);
            return None;
        }
        Some(JobHandle(job))
    });

    if let Some(job) = job_opt {
        unsafe {
            let _ = AssignProcessToJobObject(job.0, child.as_raw_handle().cast());
        }
    }
}

/// Bind spawned engine child to parent lifetime (no-op outside Windows).
/// Linux uses a dedicated spawner path and never calls this helper.
#[cfg(all(not(windows), not(target_os = "linux")))]
pub fn bind_child_after_spawn(_child: &Child) {}
