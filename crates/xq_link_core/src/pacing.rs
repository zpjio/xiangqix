use xq_link_input::{
    build_move_plan, build_target_only_click_plan, InputPlan, MotionProfile, MoveGesture, ScreenPx,
};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PacingParams {
    pub mu_opening_ms: f64,
    pub mu_midgame_ms: f64,
    pub mu_endgame_ms: f64,
    pub sigma: f64,
    pub min_ms: u64,
    pub max_ms: u64,
    pub motion: MotionProfile,
}

impl Default for PacingParams {
    fn default() -> Self {
        Self {
            mu_opening_ms: 650.0,
            mu_midgame_ms: 1650.0,
            mu_endgame_ms: 1100.0,
            sigma: 0.30,
            min_ms: 400,
            max_ms: 7500,
            motion: MotionProfile::default(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Pacer {
    state: u64,
    params: PacingParams,
}

impl Pacer {
    pub fn new(seed: u64, params: PacingParams) -> Self {
        Self {
            state: seed ^ 0x4C49_4E4B_5041_4345,
            params,
        }
    }

    pub fn set_params(&mut self, params: PacingParams) {
        self.params = params;
    }

    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn unit(&mut self) -> f64 {
        let u = (self.next_u64() >> 11) as f64 / ((1u64 << 53) as f64);
        u.clamp(1e-7, 1.0 - 1e-7)
    }

    fn normal_sample(&mut self) -> f64 {
        let u1 = self.unit();
        let u2 = self.unit();
        (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
    }

    /// LogNormal think-time floor strictly clamped below `hard_budget_ms`.
    pub fn think_floor_ms(&mut self, ply: u32, complexity: f64, hard_budget_ms: u64) -> u64 {
        let base_mu = if ply <= 16 {
            self.params.mu_opening_ms
        } else if ply <= 60 {
            self.params.mu_midgame_ms
        } else {
            self.params.mu_endgame_ms
        };
        let cx = complexity.clamp(0.20, 1.8);
        let target = (base_mu * cx).max(50.0);
        let z = self.normal_sample();
        let sampled = target * (self.params.sigma * z).exp();
        let upper = self.params.max_ms.min(hard_budget_ms);
        let effective_min = if cx < 0.5 {
            ((self.params.min_ms as f64) * cx.clamp(0.25, 1.0)).round() as u64
        } else {
            self.params.min_ms
        };
        let lower = effective_min.min(upper);
        (sampled.round() as u64).clamp(lower, upper)
    }

    pub fn build_plan(
        &mut self,
        origin_cursor: Option<ScreenPx>,
        from: ScreenPx,
        to: ScreenPx,
        gesture: MoveGesture,
    ) -> InputPlan {
        let seed = self.next_u64();
        build_move_plan(origin_cursor, from, to, gesture, &self.params.motion, seed)
    }

    pub fn build_target_only_plan(
        &mut self,
        origin_cursor: Option<ScreenPx>,
        to: ScreenPx,
    ) -> InputPlan {
        let seed = self.next_u64();
        build_target_only_click_plan(origin_cursor, to, &self.params.motion, seed)
    }
}
