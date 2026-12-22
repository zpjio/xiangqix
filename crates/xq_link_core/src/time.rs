use std::collections::VecDeque;

use serde::{Deserialize, Serialize};
use xq_rules::Color;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeControl {
    pub base_ms: u64,
    pub increment_ms: u64,
    pub per_move_ms: Option<u64>,
    pub byoyomi_ms: Option<u64>,
}

impl Default for TimeControl {
    fn default() -> Self {
        Self {
            base_ms: 1_800_000,
            increment_ms: 5_000,
            per_move_ms: None,
            byoyomi_ms: None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchBudget {
    pub soft_ms: u64,
    pub hard_ms: u64,
    pub wtime_ms: u64,
    pub btime_ms: u64,
    pub inc_ms: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ComplexityInputs {
    pub legal_move_count: usize,
    pub is_recapture: bool,
    pub is_book_hit: bool,
    pub bestmove_changes: u32,
    pub eval_swing_cp: i32,
    pub is_mate: bool,
}

#[derive(Clone, Debug, Default)]
pub struct LatencyTracker {
    samples: VecDeque<u64>,
}

impl LatencyTracker {
    pub fn record(&mut self, ms: u64) {
        if self.samples.len() >= 32 {
            self.samples.pop_front();
        }
        self.samples.push_back(ms);
    }

    pub fn p95_ms(&self) -> u64 {
        let len = self.samples.len();
        if len == 0 {
            return 120;
        }
        let mut buf = [0u64; 32];
        let n = len.min(32);
        for (dst, &src) in buf[..n].iter_mut().zip(self.samples.iter()) {
            *dst = src;
        }
        buf[..n].sort_unstable();
        let idx = ((n as f64 * 0.95).ceil() as usize)
            .saturating_sub(1)
            .min(n - 1);
        buf[idx]
    }
}

#[derive(Clone, Debug)]
pub struct TimeManager {
    pub control: TimeControl,
    pub our_remaining_ms: u64,
    pub opp_remaining_ms: u64,
    pub safety_margin_ms: u64,
    pub latency: LatencyTracker,
}

impl TimeManager {
    pub fn new(control: TimeControl) -> Self {
        Self {
            our_remaining_ms: control.base_ms,
            opp_remaining_ms: control.base_ms,
            control,
            safety_margin_ms: 250,
            latency: LatencyTracker::default(),
        }
    }

    pub fn reset(&mut self, control: TimeControl) {
        self.control = control;
        self.our_remaining_ms = control.base_ms;
        self.opp_remaining_ms = control.base_ms;
        self.latency = LatencyTracker::default();
    }

    pub fn on_our_move_done(&mut self, elapsed_ms: u64) {
        self.our_remaining_ms = self
            .our_remaining_ms
            .saturating_sub(elapsed_ms)
            .saturating_add(self.control.increment_ms);
    }

    pub fn on_opp_move_done(&mut self, elapsed_ms: u64) {
        self.opp_remaining_ms = self
            .opp_remaining_ms
            .saturating_sub(elapsed_ms)
            .saturating_add(self.control.increment_ms);
    }

    pub fn record_pipeline_latency(&mut self, ms: u64) {
        self.latency.record(ms);
    }

    pub fn allocate_budget(
        &self,
        ply: u32,
        cx: &ComplexityInputs,
        style_cap_ms: u64,
    ) -> SearchBudget {
        self.allocate_budget_for_side(ply, cx, style_cap_ms, Color::Red)
    }

    pub fn allocate_budget_for_side(
        &self,
        ply: u32,
        cx: &ComplexityInputs,
        style_cap_ms: u64,
        our_side: Color,
    ) -> SearchBudget {
        let p95 = self.latency.p95_ms();
        let overhead = p95.saturating_add(self.safety_margin_ms);

        let mut cap = self.our_remaining_ms.saturating_sub(overhead);
        if let Some(pm) = self.control.per_move_ms {
            cap = cap.min(pm.saturating_sub(overhead));
        }
        if let Some(byo) = self.control.byoyomi_ms {
            if self.our_remaining_ms <= byo {
                cap = cap.min(byo.saturating_sub(overhead));
            }
        }
        let hard_ms = cap.min(style_cap_ms.max(200)).max(60);

        let k_complex = if cx.is_mate {
            0.15
        } else if cx.is_book_hit || cx.legal_move_count <= 2 {
            0.25
        } else if cx.is_recapture {
            0.55
        } else {
            let change_bonus = (cx.bestmove_changes.min(4) as f64) * 0.2;
            let swing_bonus = ((cx.eval_swing_cp.abs() / 150).min(2) as f64) * 0.25;
            (1.0 + change_bonus + swing_bonus).clamp(0.25, 2.0)
        };

        let moves_left = (55u64.saturating_sub(ply as u64 / 2)).max(15);
        let base_slice = (self.our_remaining_ms as f64 / moves_left as f64) * k_complex;
        let min_slice = 120.0f64.min(hard_ms as f64);
        let soft_ms = (base_slice.clamp(min_slice, hard_ms as f64)).round() as u64;

        let (wtime_ms, btime_ms) = match our_side {
            Color::Red => (
                self.our_remaining_ms.max(100),
                self.opp_remaining_ms.max(100),
            ),
            Color::Black => (
                self.opp_remaining_ms.max(100),
                self.our_remaining_ms.max(100),
            ),
        };

        SearchBudget {
            soft_ms: soft_ms.min(hard_ms),
            hard_ms,
            wtime_ms,
            btime_ms,
            inc_ms: self.control.increment_ms,
        }
    }
}
