use serde::{Deserialize, Serialize};

use crate::{InputAction, InputPlan, MouseButton, MoveGesture, ScreenPx};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MotionProfile {
    pub move_duration_min_ms: u32,
    pub move_duration_max_ms: u32,
    pub press_hold_min_ms: u32,
    pub press_hold_max_ms: u32,
    pub click_gap_min_ms: u32,
    pub click_gap_max_ms: u32,
    pub jitter_px: f64,
    pub curve_arc_ratio: f64,
    pub restore_cursor: bool,
}

impl Default for MotionProfile {
    fn default() -> Self {
        Self {
            move_duration_min_ms: 140,
            move_duration_max_ms: 280,
            press_hold_min_ms: 45,
            press_hold_max_ms: 95,
            click_gap_min_ms: 70,
            click_gap_max_ms: 160,
            jitter_px: 2.0,
            curve_arc_ratio: 0.08,
            restore_cursor: false,
        }
    }
}

struct Rng64(u64);

impl Rng64 {
    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn unit(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / ((1u64 << 53) as f64)
    }

    fn range_f64(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.unit()
    }

    fn range_u32(&mut self, lo: u32, hi: u32) -> u32 {
        if hi <= lo {
            return lo;
        }
        let span = (hi - lo) as u64 + 1;
        lo + (self.next_u64() % span) as u32
    }
}

pub fn build_move_plan(
    origin_cursor: Option<ScreenPx>,
    from: ScreenPx,
    to: ScreenPx,
    gesture: MoveGesture,
    profile: &MotionProfile,
    seed: u64,
) -> InputPlan {
    let mut rng = Rng64(seed ^ 0x5851_4c49_4e4b);
    let mut actions = Vec::new();

    let jitter_endpoint = |p: ScreenPx, r: &mut Rng64| -> ScreenPx {
        let j = profile.jitter_px.clamp(0.0, 4.0);
        ScreenPx {
            x: p.x + r.range_f64(-j, j),
            y: p.y + r.range_f64(-j, j),
        }
    };

    let p_from = jitter_endpoint(from, &mut rng);
    let p_to = jitter_endpoint(to, &mut rng);
    let start = origin_cursor.unwrap_or(p_from);

    append_curved_move(&mut actions, start, p_from, profile, &mut rng, false);

    match gesture {
        MoveGesture::Click => {
            actions.push(InputAction::MouseDown(MouseButton::Left));
            let hold1 = rng.range_u32(profile.press_hold_min_ms, profile.press_hold_max_ms);
            actions.push(InputAction::WaitMs(hold1.max(12)));
            actions.push(InputAction::MouseUp(MouseButton::Left));

            let gap = rng.range_u32(profile.click_gap_min_ms, profile.click_gap_max_ms);
            actions.push(InputAction::WaitMs(gap.max(15)));

            append_curved_move(&mut actions, p_from, p_to, profile, &mut rng, false);
            actions.push(InputAction::MouseDown(MouseButton::Left));
            let hold2 = rng.range_u32(profile.press_hold_min_ms, profile.press_hold_max_ms);
            actions.push(InputAction::WaitMs(hold2.max(12)));
            actions.push(InputAction::MouseUp(MouseButton::Left));
        }
        MoveGesture::Drag => {
            actions.push(InputAction::MouseDown(MouseButton::Left));
            let grab_hold = rng.range_u32(profile.press_hold_min_ms, profile.press_hold_max_ms);
            actions.push(InputAction::WaitMs(grab_hold.max(18)));
            append_curved_move(&mut actions, p_from, p_to, profile, &mut rng, true);
            let drop_hold = rng.range_u32(15, 35);
            actions.push(InputAction::WaitMs(drop_hold));
            actions.push(InputAction::MouseUp(MouseButton::Left));
        }
    }

    if profile.restore_cursor {
        if let Some(orig) = origin_cursor {
            actions.push(InputAction::WaitMs(rng.range_u32(15, 30)));
            actions.push(InputAction::MoveTo {
                pos: orig,
                step_delay_ms: 8,
                dragging: false,
            });
        }
    }

    InputPlan {
        actions,
        target_from: p_from,
        target_to: p_to,
        gesture,
    }
}

/// Build a single-click plan targeting `to` only (used when `from` is already selected).
pub fn build_target_only_click_plan(
    origin_cursor: Option<ScreenPx>,
    to: ScreenPx,
    profile: &MotionProfile,
    seed: u64,
) -> InputPlan {
    let mut rng = Rng64(seed ^ 0x5851_544f_4e4c);
    let mut actions = Vec::new();
    let j = profile.jitter_px.clamp(0.0, 4.0);
    let p_to = ScreenPx {
        x: to.x + rng.range_f64(-j, j),
        y: to.y + rng.range_f64(-j, j),
    };
    let start = origin_cursor.unwrap_or(p_to);
    append_curved_move(&mut actions, start, p_to, profile, &mut rng, false);
    actions.push(InputAction::MouseDown(MouseButton::Left));
    let hold = rng.range_u32(profile.press_hold_min_ms, profile.press_hold_max_ms);
    actions.push(InputAction::WaitMs(hold.max(12)));
    actions.push(InputAction::MouseUp(MouseButton::Left));
    if profile.restore_cursor {
        if let Some(orig) = origin_cursor {
            actions.push(InputAction::WaitMs(rng.range_u32(15, 30)));
            actions.push(InputAction::MoveTo {
                pos: orig,
                step_delay_ms: 8,
                dragging: false,
            });
        }
    }
    InputPlan {
        actions,
        target_from: p_to,
        target_to: p_to,
        gesture: MoveGesture::Click,
    }
}

fn append_curved_move(
    actions: &mut Vec<InputAction>,
    a: ScreenPx,
    b: ScreenPx,
    profile: &MotionProfile,
    rng: &mut Rng64,
    dragging: bool,
) {
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let dist = (dx * dx + dy * dy).sqrt();
    if dist < 1.5 {
        actions.push(InputAction::MoveTo {
            pos: b,
            step_delay_ms: 8,
            dragging,
        });
        return;
    }

    // Fitts's-law distance scaling so 1-square pushes do not spend the same time as full-board sweeps.
    let dist_scale = (dist / 350.0).sqrt().clamp(0.35, 1.25);
    let base_dur = rng.range_u32(profile.move_duration_min_ms, profile.move_duration_max_ms) as f64;
    let dur = ((base_dur * dist_scale).round() as u32).max(20);
    let steps = ((dur / 12) as usize).clamp(4, 24);
    let step_delay = (dur / steps as u32).max(5);

    let nx = -dy / dist;
    let ny = dx / dist;
    let sign = if rng.next_u64() & 1 == 0 { 1.0 } else { -1.0 };
    let arc = dist * profile.curve_arc_ratio * rng.range_f64(0.4, 1.1) * sign;

    for i in 1..=steps {
        let t = i as f64 / steps as f64;
        // Smooth cubic ease-in-out
        let ease = t * t * (3.0 - 2.0 * t);
        let perp = 4.0 * ease * (1.0 - ease) * arc;
        let micro_j = if i < steps {
            rng.range_f64(-0.9, 0.9)
        } else {
            0.0
        };
        let pos = ScreenPx {
            x: a.x + dx * ease + nx * perp + micro_j,
            y: a.y + dy * ease + ny * perp + micro_j,
        };
        actions.push(InputAction::MoveTo {
            pos,
            step_delay_ms: step_delay,
            dragging,
        });
    }
}
