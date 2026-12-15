use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use crate::{InputAction, InputCaps, InputError, InputPlan, MouseButton, PointerDriver, ScreenPx};

const POINTER_RECLAIM_TOLERANCE_PX: f64 = 4.0;
const CURSOR_SETTLE_DELTA_PX: f64 = 6.0;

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
}

impl<B: PlatformBackend> ActuatorEngine<B> {
    pub fn new(backend: B) -> Self {
        Self {
            backend,
            last_pos: None,
            activate_timeout_ms: 900,
            settle_ms: 160,
        }
    }

    #[cfg(test)]
    fn with_timings(backend: B, activate_timeout_ms: u64, settle_ms: u64) -> Self {
        Self {
            backend,
            last_pos: None,
            activate_timeout_ms,
            settle_ms,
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

        while started.elapsed() < timeout {
            if abort_flag.load(Ordering::Relaxed) {
                return Err(InputError::Aborted);
            }
            let status = self.backend.check_topmost(wid, pts);
            if status.is_visible() {
                if self.settle_ms > 0 {
                    sleep_abortable(Duration::from_millis(self.settle_ms), abort_flag)?;
                }
                let post = self.backend.check_topmost(wid, pts);
                if post.is_visible() {
                    return Ok(post);
                }
            }
            if !retried && started.elapsed() >= Duration::from_millis(250) {
                retried = true;
                let _ = self.backend.activate_window(wid);
            }
            thread::sleep(Duration::from_millis(40));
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
        if !needs_pointer_reclaim(self.backend.cursor(), target) {
            return Ok(false);
        }
        let started = Instant::now();
        let mut prev = self.backend.cursor();
        let mut calm_since: Option<Instant> = None;
        while started.elapsed() < Duration::from_millis(1200) {
            if abort_flag.load(Ordering::Relaxed) {
                return Err(InputError::Aborted);
            }
            thread::sleep(Duration::from_millis(30));
            if abort_flag.load(Ordering::Relaxed) {
                return Err(InputError::Aborted);
            }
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
        Ok(true)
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

        let initial_top = self.ensure_window_ready(
            expected_window_id,
            &[plan.target_from, plan.target_to],
            abort_flag,
        )?;

        // Focus-safe priming: if the window is topmost & visible but did not take OS focus
        // (e.g., Linux focus-on-click WM or Electron canvas), move to target_from and brief-dwell
        // so the windowing system registers pointer focus cleanly before MouseDown.
        if initial_top == TopmostCheck::TopmostUnfocused {
            self.backend.move_pointer(plan.target_from, false)?;
            self.last_pos = Some(plan.target_from);
            sleep_abortable(Duration::from_millis(25), abort_flag)?;
        }

        let mut expected_cursor: Option<ScreenPx> = None;
        let mut pressed: Option<MouseButton> = None;
        let mut scheduled_at = Instant::now();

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
                        let status =
                            self.ensure_window_ready(expected_window_id, &[pos], abort_flag)?;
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
                        }
                        if let Some(wid) = expected_window_id {
                            if pressed.is_some()
                                && !self.backend.check_topmost(wid, &[pos]).is_visible()
                            {
                                return Err(InputError::TargetNotForeground);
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
                let pos = expected_cursor.or(self.last_pos).unwrap_or(plan.target_to);
                let _ = self.backend.button(pos, btn, false);
            }
        }
        res
    }
}

fn sleep_abortable(dur: Duration, abort_flag: &AtomicBool) -> Result<(), InputError> {
    let deadline = Instant::now() + dur;
    while let Some(rem) = deadline.checked_duration_since(Instant::now()) {
        if abort_flag.load(Ordering::Relaxed) {
            return Err(InputError::Aborted);
        }
        thread::sleep(rem.min(Duration::from_millis(25)));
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
        activated: u32,
        cursor_pos: Option<ScreenPx>,
        events: Vec<String>,
        abort_on_move_idx: Option<usize>,
        abort_flag_ref: Option<std::sync::Arc<AtomicBool>>,
    }

    impl MockBackend {
        fn new(topmost_seq: Vec<TopmostCheck>) -> Self {
            Self {
                topmost_seq,
                idx: std::cell::Cell::new(0),
                activated: 0,
                cursor_pos: None,
                events: Vec::new(),
                abort_on_move_idx: None,
                abort_flag_ref: None,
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
            if let (Some(trigger), Some(flag)) = (self.abort_on_move_idx, &self.abort_flag_ref) {
                if self
                    .events
                    .iter()
                    .filter(|e| e.starts_with("move:"))
                    .count()
                    >= trigger
                {
                    flag.store(true, Ordering::Relaxed);
                }
            }
            Ok(())
        }

        fn button(
            &mut self,
            _pos: ScreenPx,
            btn: MouseButton,
            down: bool,
        ) -> Result<(), InputError> {
            self.events.push(format!("btn:{btn:?}:{down}"));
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
    fn abort_mid_drag_releases_pressed_button() {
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
        assert_eq!(
            engine.backend.events.last().map(String::as_str),
            Some("btn:Left:false")
        );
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
