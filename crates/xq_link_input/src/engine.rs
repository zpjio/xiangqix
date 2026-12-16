use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use crate::{
    InputAction, InputCaps, InputError, InputPlan, MouseButton, MoveGesture, PointerDriver,
    ScreenPx,
};

const POINTER_RECLAIM_TOLERANCE_PX: f64 = 4.0;
const CURSOR_SETTLE_DELTA_PX: f64 = 6.0;
const USER_TAKEOVER_DRIFT_PX: f64 = 36.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TopmostCheck {
    /// Target window is topmost at all test points and currently has input focus.
    TopmostAndFocused,
    /// Target window is topmost/visible at all test points, but lacks input focus.
    TopmostUnfocused,
    /// Target window is covered at one or more test points, minimized, or off-space.
    Covered,
}

impl TopmostCheck {
    pub fn is_visible(self) -> bool {
        matches!(
            self,
            TopmostCheck::TopmostAndFocused | TopmostCheck::TopmostUnfocused
        )
    }
}

pub trait PlatformBackend: Send {
    fn capabilities(&self) -> InputCaps;
    fn cursor(&self) -> Option<ScreenPx>;
    fn check_topmost(&self, window_id: u64, points: &[ScreenPx]) -> TopmostCheck;
    fn activate_window(&mut self, window_id: u64) -> Result<(), InputError>;
    fn move_pointer(&mut self, pos: ScreenPx, dragging: bool) -> Result<(), InputError>;
    fn button(&mut self, pos: ScreenPx, btn: MouseButton, down: bool) -> Result<(), InputError>;
}

pub struct ActuatorEngine<B: PlatformBackend> {
    backend: B,
    last_pos: Option<ScreenPx>,
    activate_timeout_ms: u64,
    settle_ms: u64,
    settle_unfocused_ms: u64,
}

impl<B: PlatformBackend> ActuatorEngine<B> {
    pub fn new(backend: B) -> Self {
        Self {
            backend,
            last_pos: None,
            activate_timeout_ms: 900,
            settle_ms: 90,
            settle_unfocused_ms: 20,
        }
    }

    #[cfg(test)]
    fn with_timings(backend: B, activate_timeout_ms: u64, settle_ms: u64) -> Self {
        Self {
            backend,
            last_pos: None,
            activate_timeout_ms,
            settle_ms,
            settle_unfocused_ms: settle_ms.min(20),
        }
    }

    fn ensure_window_ready(
        &mut self,
        expected_window_id: Option<u64>,
        pts: &[ScreenPx],
        abort_flag: &AtomicBool,
    ) -> Result<TopmostCheck, InputError> {
        let Some(wid) = expected_window_id else {
            return Ok(TopmostCheck::TopmostAndFocused);
        };
        let initial = self.backend.check_topmost(wid, pts);
        if initial == TopmostCheck::TopmostAndFocused {
            return Ok(initial);
        }

        let _ = self.backend.activate_window(wid);
        let started = Instant::now();
        let timeout = Duration::from_millis(self.activate_timeout_ms);
        let mut retried = false;
        let mut poll_step: u32 = 0;

        let target_settle_ms = if initial == TopmostCheck::TopmostUnfocused {
            self.settle_unfocused_ms
        } else {
            self.settle_ms
        };

        while started.elapsed() < timeout {
            if abort_flag.load(Ordering::Relaxed) {
                return Err(InputError::Aborted);
            }
            let status = self.backend.check_topmost(wid, pts);
            if status.is_visible() {
                if target_settle_ms > 0 {
                    sleep_abortable(Duration::from_millis(target_settle_ms), abort_flag)?;
                }
                let post = self.backend.check_topmost(wid, pts);
                if post.is_visible() {
                    return Ok(post);
                }
            }
            if !retried && started.elapsed() >= Duration::from_millis(220) {
                retried = true;
                let _ = self.backend.activate_window(wid);
            }
            let poll_ms = match poll_step {
                0..=2 => 10,
                3..=6 => 15,
                _ => 25,
            };
            poll_step = poll_step.saturating_add(1);
            sleep_abortable(Duration::from_millis(poll_ms), abort_flag)?;
        }

        if abort_flag.load(Ordering::Relaxed) {
            return Err(InputError::Aborted);
        }
        let final_status = self.backend.check_topmost(wid, pts);
        if final_status.is_visible() {
            Ok(final_status)
        } else {
            Err(InputError::TargetNotForeground)
        }
    }

    fn wait_for_cursor_settle(
        &self,
        target: ScreenPx,
        abort_flag: &AtomicBool,
    ) -> Result<bool, InputError> {
        let initial = self.backend.cursor();
        if !needs_pointer_reclaim(initial, target) {
            return Ok(false);
        }
        // Brief yield to distinguish async OS MoveTo lag from active user mouse movement.
        sleep_abortable(Duration::from_millis(10), abort_flag)?;
        let after_yield = self.backend.cursor();
        if !needs_pointer_reclaim(after_yield, target) {
            return Ok(false);
        }
        if let (Some(p0), Some(p1)) = (initial, after_yield) {
            if cursor_distance_px(p0, p1) <= 1.0 {
                // Cursor is stationary (not actively moved by user); reclaim immediately.
                return Ok(true);
            }
        }

        let started = Instant::now();
        let mut prev = after_yield;
        let mut calm_since: Option<Instant> = None;
        while started.elapsed() < Duration::from_millis(1200) {
            if abort_flag.load(Ordering::Relaxed) {
                return Err(InputError::Aborted);
            }
            sleep_abortable(Duration::from_millis(25), abort_flag)?;
            let cur = self.backend.cursor();
            if let (Some(p), Some(c)) = (prev, cur) {
                if cursor_distance_px(p, c) <= CURSOR_SETTLE_DELTA_PX {
                    let since = *calm_since.get_or_insert_with(Instant::now);
                    if since.elapsed() >= Duration::from_millis(120) {
                        return Ok(true);
                    }
                } else {
                    calm_since = None;
                }
            }
            prev = cur;
        }
        Err(InputError::UserIntervened)
    }
}

impl<B: PlatformBackend> PointerDriver for ActuatorEngine<B> {
    fn capabilities(&self) -> InputCaps {
        self.backend.capabilities()
    }

    fn cursor(&self) -> Option<ScreenPx> {
        self.backend.cursor()
    }

    fn execute(
        &mut self,
        plan: &InputPlan,
        expected_window_id: Option<u64>,
        abort_flag: &AtomicBool,
    ) -> Result<(), InputError> {
        let caps = self.backend.capabilities();
        if caps.requires_permission && !caps.permission_granted {
            return Err(InputError::PermissionDenied(caps.note));
        }

        let _initial_top = self.ensure_window_ready(
            expected_window_id,
            &[plan.target_from, plan.target_to],
            abort_flag,
        )?;

        let mut expected_cursor: Option<ScreenPx> = None;
        let mut pressed: Option<MouseButton> = None;
        let mut scheduled_at = Instant::now();
        let mut move_steps: usize = 0;

        let res = (|| -> Result<(), InputError> {
            for action in &plan.actions {
                if abort_flag.load(Ordering::Relaxed) {
                    return Err(InputError::Aborted);
                }
                match *action {
                    InputAction::MoveTo {
                        pos,
                        step_delay_ms,
                        dragging,
                    } => {
                        move_steps += 1;
                        if move_steps % 3 == 0 {
                            if let (Some(prev_exp), Some(actual)) =
                                (expected_cursor, self.backend.cursor())
                            {
                                if cursor_distance_px(actual, prev_exp) > USER_TAKEOVER_DRIFT_PX {
                                    return Err(InputError::UserIntervened);
                                }
                            }
                        }
                        if dragging && pressed.is_none() {
                            self.backend.button(pos, MouseButton::Left, true)?;
                            pressed = Some(MouseButton::Left);
                        }
                        self.backend.move_pointer(pos, dragging)?;
                        self.last_pos = Some(pos);
                        expected_cursor = Some(pos);
                        if let Some(rem) = next_step_sleep(
                            &mut scheduled_at,
                            Instant::now(),
                            Duration::from_millis(step_delay_ms as u64),
                        ) {
                            sleep_abortable(rem, abort_flag)?;
                        }
                    }
                    InputAction::MouseDown(btn) => {
                        let pos = expected_cursor
                            .or(self.last_pos)
                            .unwrap_or(plan.target_from);
                        let drifted = self.wait_for_cursor_settle(pos, abort_flag)?;
                        let status = if let Some(wid) = expected_window_id {
                            let cur = self.backend.check_topmost(wid, &[pos]);
                            if cur.is_visible() {
                                cur
                            } else {
                                self.ensure_window_ready(Some(wid), &[pos], abort_flag)?
                            }
                        } else {
                            TopmostCheck::TopmostAndFocused
                        };
                        if drifted
                            || needs_pointer_reclaim(self.backend.cursor(), pos)
                            || status == TopmostCheck::TopmostUnfocused
                        {
                            self.backend.move_pointer(pos, false)?;
                            sleep_abortable(Duration::from_millis(12), abort_flag)?;
                        }
                        self.backend.button(pos, btn, true)?;
                        pressed = Some(btn);
                        scheduled_at = Instant::now();
                    }
                    InputAction::MouseUp(btn) => {
                        let pos = expected_cursor.or(self.last_pos).unwrap_or(plan.target_to);
                        if let Some(wid) = expected_window_id {
                            if pressed.is_some()
                                && !self.backend.check_topmost(wid, &[pos]).is_visible()
                            {
                                return Err(InputError::TargetNotForeground);
                            }
                        }
                        if needs_pointer_reclaim(self.backend.cursor(), pos) {
                            let dragging = pressed == Some(MouseButton::Left);
                            self.backend.move_pointer(pos, dragging)?;
                            sleep_abortable(Duration::from_millis(10), abort_flag)?;
                            if let Some(wid) = expected_window_id {
                                if pressed.is_some()
                                    && !self.backend.check_topmost(wid, &[pos]).is_visible()
                                {
                                    return Err(InputError::TargetNotForeground);
                                }
                            }
                        }
                        self.backend.button(pos, btn, false)?;
                        if pressed == Some(btn) {
                            pressed = None;
                        }
                        scheduled_at = Instant::now();
                    }
                    InputAction::WaitMs(ms) => {
                        sleep_abortable(Duration::from_millis(ms as u64), abort_flag)?;
                        scheduled_at = Instant::now();
                    }
                }
            }
            Ok(())
        })();

        if res.is_err() {
            if let Some(btn) = pressed.take() {
                let mut release_pos = expected_cursor.or(self.last_pos).unwrap_or(plan.target_to);
                // On mid-drag abort/error, return to target_from before releasing Left so
                // the chess client cancels the drag instead of dropping on an intermediate square.
                if plan.gesture == MoveGesture::Drag && btn == MouseButton::Left {
                    let can_cancel_at_origin = expected_window_id.map_or(true, |wid| {
                        self.backend
                            .check_topmost(wid, &[plan.target_from])
                            .is_visible()
                    });
                    if can_cancel_at_origin {
                        let _ = self.backend.move_pointer(plan.target_from, true);
                        release_pos = plan.target_from;
                    }
                }
                let _ = self.backend.button(release_pos, btn, false);
            }
        }
        res
    }
}

#[cfg(target_os = "windows")]
fn sleep_precise_chunk(dur: Duration) {
    // Use Windows 10 1803+ high-resolution waitable timer to avoid the default 15.6 ms tick.
    const CREATE_WAITABLE_TIMER_HIGH_RESOLUTION: u32 = 0x0000_0002;
    const TIMER_ALL_ACCESS: u32 = 0x001F_0003;
    const INFINITE: u32 = 0xFFFF_FFFF;

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateWaitableTimerExW(
            lp_timer_attributes: *const std::ffi::c_void,
            lp_timer_name: *const u16,
            dw_flags: u32,
            dw_desired_access: u32,
        ) -> isize;
        fn SetWaitableTimer(
            h_timer: isize,
            lp_due_time: *const i64,
            l_period: i32,
            pfn_completion_routine: *const std::ffi::c_void,
            lp_arg_to_completion_routine: *const std::ffi::c_void,
            f_resume: i32,
        ) -> i32;
        fn WaitForSingleObject(h_handle: isize, dw_milliseconds: u32) -> u32;
        fn CloseHandle(h_object: isize) -> i32;
    }

    let h = unsafe {
        CreateWaitableTimerExW(
            std::ptr::null(),
            std::ptr::null(),
            CREATE_WAITABLE_TIMER_HIGH_RESOLUTION,
            TIMER_ALL_ACCESS,
        )
    };
    if h == 0 {
        thread::sleep(dur);
        return;
    }
    let ticks_100ns = -((dur.as_nanos() / 100).max(1) as i64);
    let ok = unsafe {
        SetWaitableTimer(
            h,
            &ticks_100ns,
            0,
            std::ptr::null(),
            std::ptr::null(),
            0,
        )
    };
    if ok != 0 {
        unsafe {
            let _ = WaitForSingleObject(h, INFINITE);
        }
    } else {
        thread::sleep(dur);
    }
    unsafe {
        let _ = CloseHandle(h);
    }
}

#[cfg(not(target_os = "windows"))]
fn sleep_precise_chunk(dur: Duration) {
    thread::sleep(dur);
}

fn sleep_abortable(dur: Duration, abort_flag: &AtomicBool) -> Result<(), InputError> {
    let deadline = Instant::now() + dur;
    while let Some(rem) = deadline.checked_duration_since(Instant::now()) {
        if abort_flag.load(Ordering::Relaxed) {
            return Err(InputError::Aborted);
        }
        if rem <= Duration::from_micros(1500) {
            while Instant::now() < deadline {
                if abort_flag.load(Ordering::Relaxed) {
                    return Err(InputError::Aborted);
                }
                std::hint::spin_loop();
            }
            break;
        }
        let sleep_chunk = rem
            .saturating_sub(Duration::from_micros(1000))
            .min(Duration::from_millis(25));
        if sleep_chunk.is_zero() {
            std::hint::spin_loop();
        } else {
            sleep_precise_chunk(sleep_chunk);
        }
    }
    Ok(())
}

pub fn cursor_distance_px(a: ScreenPx, b: ScreenPx) -> f64 {
    ((a.x - b.x).powi(2) + (a.y - b.y).powi(2)).sqrt()
}

pub fn needs_pointer_reclaim(actual: Option<ScreenPx>, target: ScreenPx) -> bool {
    actual.is_some_and(|c| cursor_distance_px(c, target) > POINTER_RECLAIM_TOLERANCE_PX)
}

pub fn next_step_sleep(
    scheduled_at: &mut Instant,
    now: Instant,
    step_delay: Duration,
) -> Option<Duration> {
    *scheduled_at += step_delay;
    scheduled_at.checked_duration_since(now)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{build_move_plan, MotionProfile, MoveGesture};

    struct MockBackend {
        topmost_seq: Vec<TopmostCheck>,
        idx: std::cell::Cell<usize>,
        topmost_calls: std::cell::Cell<usize>,
        activated: u32,
        cursor_pos: Option<ScreenPx>,
        events: Vec<String>,
        abort_on_move_idx: Option<usize>,
        abort_flag_ref: Option<std::sync::Arc<AtomicBool>>,
        inject_user_drift_on_move_idx: Option<usize>,
    }

    impl MockBackend {
        fn new(topmost_seq: Vec<TopmostCheck>) -> Self {
            Self {
                topmost_seq,
                idx: std::cell::Cell::new(0),
                topmost_calls: std::cell::Cell::new(0),
                activated: 0,
                cursor_pos: None,
                events: Vec::new(),
                abort_on_move_idx: None,
                abort_flag_ref: None,
                inject_user_drift_on_move_idx: None,
            }
        }
    }

    impl PlatformBackend for MockBackend {
        fn capabilities(&self) -> InputCaps {
            InputCaps {
                foreground: true,
                background: false,
                drag: true,
                requires_permission: false,
                permission_granted: true,
                note: "mock".to_string(),
            }
        }

        fn cursor(&self) -> Option<ScreenPx> {
            self.cursor_pos
        }

        fn check_topmost(&self, _window_id: u64, _points: &[ScreenPx]) -> TopmostCheck {
            let i = self.idx.get();
            self.topmost_calls.set(self.topmost_calls.get() + 1);
            let v = self
                .topmost_seq
                .get(i)
                .copied()
                .unwrap_or_else(|| *self.topmost_seq.last().unwrap_or(&TopmostCheck::Covered));
            self.idx.set(i + 1);
            v
        }

        fn activate_window(&mut self, _window_id: u64) -> Result<(), InputError> {
            self.activated += 1;
            self.events.push("activate".to_string());
            Ok(())
        }

        fn move_pointer(&mut self, pos: ScreenPx, dragging: bool) -> Result<(), InputError> {
            self.cursor_pos = Some(pos);
            self.events.push(format!("move:{dragging}"));
            let move_count = self
                .events
                .iter()
                .filter(|e| e.starts_with("move:"))
                .count();
            if let Some(drift_idx) = self.inject_user_drift_on_move_idx {
                if move_count == drift_idx {
                    self.cursor_pos = Some(ScreenPx {
                        x: pos.x + 120.0,
                        y: pos.y + 80.0,
                    });
                }
            }
            if let (Some(trigger), Some(flag)) = (self.abort_on_move_idx, &self.abort_flag_ref) {
                if move_count >= trigger {
                    flag.store(true, Ordering::Relaxed);
                }
            }
            Ok(())
        }

        fn button(
            &mut self,
            pos: ScreenPx,
            btn: MouseButton,
            down: bool,
        ) -> Result<(), InputError> {
            self.events.push(format!(
                "btn:{btn:?}:{down}:{:.0},{:.0}",
                pos.x.round(),
                pos.y.round()
            ));
            Ok(())
        }
    }

    #[test]
    fn covered_window_activates_and_executes_click() {
        let backend = MockBackend::new(vec![
            TopmostCheck::Covered,
            TopmostCheck::TopmostAndFocused,
            TopmostCheck::TopmostAndFocused,
        ]);
        let mut engine = ActuatorEngine::with_timings(backend, 300, 10);
        let plan = build_move_plan(
            None,
            ScreenPx { x: 100.0, y: 100.0 },
            ScreenPx { x: 200.0, y: 200.0 },
            MoveGesture::Click,
            &MotionProfile::default(),
            42,
        );
        let abort = AtomicBool::new(false);
        engine
            .execute(&plan, Some(123), &abort)
            .expect("activates & clicks");
        assert_eq!(engine.backend.activated, 1);
        assert_eq!(
            engine
                .backend
                .events
                .iter()
                .filter(|e| e.starts_with("btn:"))
                .count(),
            4
        );
    }

    #[test]
    fn permanently_covered_window_returns_target_not_foreground() {
        let backend = MockBackend::new(vec![TopmostCheck::Covered]);
        let mut engine = ActuatorEngine::with_timings(backend, 60, 0);
        let plan = build_move_plan(
            None,
            ScreenPx { x: 100.0, y: 100.0 },
            ScreenPx { x: 200.0, y: 200.0 },
            MoveGesture::Click,
            &MotionProfile::default(),
            42,
        );
        let abort = AtomicBool::new(false);
        let err = engine.execute(&plan, Some(123), &abort).unwrap_err();
        assert!(matches!(err, InputError::TargetNotForeground));
        assert!(engine.backend.activated >= 1);
    }

    #[test]
    fn abort_mid_drag_returns_to_origin_and_releases_pressed_button() {
        let abort = std::sync::Arc::new(AtomicBool::new(false));
        let mut backend = MockBackend::new(vec![TopmostCheck::TopmostAndFocused]);
        backend.abort_on_move_idx = Some(4);
        backend.abort_flag_ref = Some(abort.clone());
        let mut engine = ActuatorEngine::with_timings(backend, 100, 0);
        let plan = build_move_plan(
            None,
            ScreenPx { x: 100.0, y: 100.0 },
            ScreenPx { x: 300.0, y: 300.0 },
            MoveGesture::Drag,
            &MotionProfile::default(),
            9,
        );
        let err = engine.execute(&plan, Some(1), &abort).unwrap_err();
        assert!(matches!(err, InputError::Aborted));
        let last = engine.backend.events.last().map(String::as_str).unwrap();
        assert!(
            last.starts_with("btn:Left:false:"),
            "expected Left release, got {last}"
        );
        let expected_origin = format!(
            "btn:Left:false:{:.0},{:.0}",
            plan.target_from.x.round(),
            plan.target_from.y.round()
        );
        assert_eq!(last, expected_origin);
    }

    #[test]
    fn unfocused_visible_window_activates_once_without_redundant_mouse_down_activation() {
        let backend = MockBackend::new(vec![TopmostCheck::TopmostUnfocused]);
        let mut engine = ActuatorEngine::with_timings(backend, 300, 10);
        let plan = build_move_plan(
            None,
            ScreenPx { x: 100.0, y: 100.0 },
            ScreenPx { x: 200.0, y: 200.0 },
            MoveGesture::Click,
            &MotionProfile::default(),
            42,
        );
        let abort = AtomicBool::new(false);
        engine
            .execute(&plan, Some(123), &abort)
            .expect("executes cleanly on unfocused visible window");
        assert_eq!(engine.backend.activated, 1);
    }

    #[test]
    fn user_takeover_during_trajectory_returns_user_intervened() {
        let mut backend = MockBackend::new(vec![TopmostCheck::TopmostAndFocused]);
        backend.inject_user_drift_on_move_idx = Some(2);
        let mut engine = ActuatorEngine::with_timings(backend, 100, 0);
        let plan = build_move_plan(
            Some(ScreenPx { x: 10.0, y: 10.0 }),
            ScreenPx { x: 200.0, y: 200.0 },
            ScreenPx { x: 300.0, y: 300.0 },
            MoveGesture::Click,
            &MotionProfile::default(),
            7,
        );
        let abort = AtomicBool::new(false);
        let err = engine.execute(&plan, Some(1), &abort).unwrap_err();
        assert!(matches!(err, InputError::UserIntervened));
    }

    #[test]
    fn next_step_sleep_catches_up_after_overshoot() {
        let t0 = Instant::now();
        let mut scheduled = t0;
        let step = Duration::from_millis(12);
        let now_after_stall = t0 + Duration::from_millis(200);
        for _ in 0..16 {
            assert_eq!(next_step_sleep(&mut scheduled, now_after_stall, step), None);
        }
        assert_eq!(
            next_step_sleep(&mut scheduled, now_after_stall, step),
            Some(Duration::from_millis(4))
        );
    }

    #[test]
    fn needs_pointer_reclaim_detects_drift_above_threshold() {
        let target = ScreenPx { x: 400.0, y: 300.0 };
        assert!(!needs_pointer_reclaim(None, target));
        assert!(!needs_pointer_reclaim(
            Some(ScreenPx { x: 402.0, y: 302.0 }),
            target
        ));
        assert!(needs_pointer_reclaim(
            Some(ScreenPx { x: 410.0, y: 300.0 }),
            target
        ));
    }
}
