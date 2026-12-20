//! Live broadcast commentary engine for external digital humans (LiveTalking,
//! generic HTTP webhooks, and OBS/SSE overlays).
//!
//! Pure, deterministic logic with zero I/O:
//! - Anti-cheating safety modes (`Spectator` vs `SelfPlaySafe`)
//! - Engine-eval-driven emotion inference (`calm` / `excited` / `surprised` / `tense`)
//! - Oral, Markdown-free short-sentence prompt builder
//! - Streaming `SentenceChunker` for low-latency incremental TTS/avatar push
//! - Safe JSON payload builders for LiveTalking (`/human`) and custom webhooks

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::evidence::{MaterialSummary, PositionEvidence};
use crate::prompt::ChatMessage;

/// Compliance & fairness boundary for live streaming.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum BroadcastSafetyMode {
    /// Commentary for tournaments, replays, or spectating (best moves & PV allowed).
    #[default]
    Spectator,
    /// Commentary during the streamer's own live game: strictly strips engine
    /// candidate moves & best-move hints so next-move suggestions are never leaked.
    SelfPlaySafe,
}

/// Which moves should trigger automatic live narration.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum BroadcastTriggerMode {
    /// Narrate every stabilized move (subject to debounce & cooldown).
    #[default]
    EveryMove,
    /// Only narrate significant eval swings, tactical blunders/brilliancies, checks/mates, or opening transitions.
    KeyMoments,
}

/// External digital human / live-stream output target.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum BroadcastTargetKind {
    /// Open-source LiveTalking HTTP `/human` API (`type: "echo"`).
    #[default]
    LiveTalking,
    /// Any commercial or custom digital-human HTTP POST webhook with JSON template.
    GenericWebhook,
    /// Broadcast only to the built-in local SSE `/live/events` and OBS `/live/overlay`.
    LocalStreamOnly,
}

/// Emotion hint inferred from chess dynamics, forwarded to digital humans for expression/tone control.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum BroadcastEmotion {
    #[default]
    Calm,
    Excited,
    Surprised,
    Tense,
}

impl BroadcastEmotion {
    pub fn as_str(self) -> &'static str {
        match self {
            BroadcastEmotion::Calm => "calm",
            BroadcastEmotion::Excited => "excited",
            BroadcastEmotion::Surprised => "surprised",
            BroadcastEmotion::Tense => "tense",
        }
    }

    pub fn label_zh(self) -> &'static str {
        match self {
            BroadcastEmotion::Calm => "沉稳",
            BroadcastEmotion::Excited => "振奋",
            BroadcastEmotion::Surprised => "惊叹",
            BroadcastEmotion::Tense => "紧张",
        }
    }
}

/// Structured payload for one spoken broadcast segment.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BroadcastPayload {
    pub text: String,
    pub ply: u32,
    pub interrupt: bool,
    pub emotion: BroadcastEmotion,
    pub opening: Option<String>,
    pub eval_zh: Option<String>,
    pub is_final: bool,
}

pub const DEFAULT_LIVETALKING_URL: &str = "http://127.0.0.1:8010/human";
pub const DEFAULT_WEBHOOK_TEMPLATE: &str = r#"{"text": {{text}}, "ply": {{ply}}, "interrupt": {{interrupt}}, "emotion": {{emotion}}, "opening": {{opening}}, "evalZh": {{eval_zh}}}"#;

/// Infer an appropriate digital-human emotion from verified chess evidence & eval swing.
pub fn infer_broadcast_emotion(
    evidence: &PositionEvidence,
    safety_mode: BroadcastSafetyMode,
    eval_delta_cp: Option<i32>,
) -> BroadcastEmotion {
    if evidence.is_checkmate_or_stalemate {
        return BroadcastEmotion::Excited;
    }
    if evidence.in_check {
        return BroadcastEmotion::Tense;
    }
    if safety_mode == BroadcastSafetyMode::SelfPlaySafe {
        // In self-play safe mode, never react to engine mate/eval/blunder signals
        // so emotion changes cannot act as a covert side-channel hint.
        return BroadcastEmotion::Calm;
    }
    if let Some(top) = evidence.candidates.first() {
        if let Some(m) = top.mate {
            if m.abs() <= 6 {
                return BroadcastEmotion::Tense;
            }
        }
    }
    if let Some(ref cmp) = evidence.move_comparison {
        if cmp.loss_cp.unwrap_or(0) >= 150 || matches!(cmp.quality.as_deref(), Some("败")) {
            return BroadcastEmotion::Surprised;
        }
        if matches!(cmp.quality.as_deref(), Some("妙")) {
            return BroadcastEmotion::Excited;
        }
    }
    if let Some(delta) = eval_delta_cp {
        let abs = delta.abs();
        if abs >= 180 {
            return BroadcastEmotion::Surprised;
        }
        if abs >= 90 {
            return BroadcastEmotion::Excited;
        }
    }
    BroadcastEmotion::Calm
}

const LIVE_BROADCAST_SYSTEM_SPECTATOR_ZH: &str = r#"你是「象棋X」直播间的专业中国象棋 AI 解说员，正在通过数字人进行实时语音口播。
你必须严格遵守以下直播口播铁律：
1. 纯中文象棋口语输出：严禁使用任何 Markdown 符号（不要出现 **、#、*、-、•、>、反引号、编号列表）、破折号（——）、省略号（……）或括号注释；严禁念出英文格子坐标（如 b7、g3、h2e2）或国际象棋术语（如骑士、主教、城堡、皇后、王车易位），棋子位置一律用中文路数表述（如「三路红兵」「6路黑马」）。
2. 严禁念出引擎数字评分与子力分值：绝对不要说出「+100分」「评分高达+9.93」「+1.20」「cp」等机械数值，一律改用自然象棋口语（如「多一兵」「多一大子」「略占先手」「明显占优」「胜势已定」）。
3. 短句快节奏：总字数严格控制在 35–80 字之间，只说 2 句完整自然的短句，每句用句号或感叹号收尾，不要长篇大论。
4. 严格忠于已验证证据：只能引用下方提供的着法、中文纵线记谱、局势与威胁，严禁编造证据之外的变化或吃子，不要重复最近刚说过的套话。
示范风格：红方炮二平五架起中炮，直接瞄准中路要道。黑方接下来可考虑跳马稳守，双方开局争夺紧凑。"#;

const LIVE_BROADCAST_SYSTEM_SELF_PLAY_SAFE_ZH: &str = r#"你是「象棋X」直播间的中国象棋氛围解说员，正在为主播本人的实战对局进行数字人实时伴随口播。
你必须严格遵守以下合规与口播铁律：
1. 绝对禁止泄密与支招：严禁推荐下一步具体着法、严禁提示对手漏着或隐藏杀招，只点评已经走出的着法、盘面子力格局与整体攻防氛围。
2. 纯中文象棋口语输出：严禁使用任何 Markdown 符号（不要出现 **、#、*、-、•、>、反引号或编号列表）、破折号（——）、省略号（……）或括号注释；严禁念出英文格子坐标（如 b7、g3、h2e2）、国际象棋术语（如骑士、主教、城堡、皇后）或任何数字评分/子力分值（如 +100分、+9.93），一律用自然中文象棋口语表述。
3. 短句快节奏：总字数严格控制在 30–70 字之间，只说 2 句完整自然的短句，用句号或感叹号收尾，便于数字人即时口播。
4. 严格忠于已验证盘面：只能描述下方给出的已走着法、子力与即时局面，严禁脑补未发生的招法。
示范风格：红方果断走出一手炮二平五，中路攻势迅速展开。目前双方大子相当，看黑方如何稳健应对。"#;

/// Convert engine evaluation into natural spoken Chinese Xiangqi commentary (zero raw decimal/cp numbers).
pub fn format_oral_eval_zh(red_cp: Option<i32>, mate: Option<i32>) -> String {
    if let Some(m) = mate {
        if m > 0 {
            return if m <= 3 {
                "红方即将绝杀".to_string()
            } else {
                "红方暗藏绝杀之势".to_string()
            };
        } else if m < 0 {
            return if m.unsigned_abs() <= 3 {
                "黑方即将绝杀".to_string()
            } else {
                "黑方暗藏绝杀之势".to_string()
            };
        }
    }
    if let Some(cp) = red_cp {
        let abs = cp.abs();
        if abs <= 35 {
            return "双方势均力敌".to_string();
        }
        let side = if cp > 0 { "红方" } else { "黑方" };
        return match abs {
            36..=120 => format!("{side}略占先手"),
            121..=280 => format!("{side}明显占优"),
            281..=550 => format!("{side}优势很大"),
            _ => format!("{side}胜势已定"),
        };
    }
    "局势胶着".to_string()
}

/// Convert material counts into a concise, human-sounding Chinese Xiangqi summary (no `+100分` or full inventory dumps).
pub fn format_oral_material_zh(material: &MaterialSummary) -> String {
    let dr = material.red.rooks as i32 - material.black.rooks as i32;
    let d_minor = (material.red.knights as i32 + material.red.cannons as i32)
        - (material.black.knights as i32 + material.black.cannons as i32);
    let dp = material.red.pawns as i32 - material.black.pawns as i32;

    if dr == 0 && d_minor == 0 {
        return match dp {
            0 => "双方子力大体相当".to_string(),
            1 => "双方大子相当，红方多一兵".to_string(),
            -1 => "双方大子相当，黑方多一卒".to_string(),
            n if n > 1 => format!("双方大子相当，红方多{}兵", n),
            n => format!("双方大子相当，黑方多{}卒", -n),
        };
    }
    if dr > 0 && d_minor >= 0 {
        return "红方多车占优".to_string();
    }
    if dr < 0 && d_minor <= 0 {
        return "黑方多车占优".to_string();
    }
    if dr == 0 && d_minor > 0 {
        return if d_minor == 1 {
            "红方多一大子".to_string()
        } else {
            "红方大子占优".to_string()
        };
    }
    if dr == 0 && d_minor < 0 {
        return if d_minor == -1 {
            "黑方多一大子".to_string()
        } else {
            "黑方大子占优".to_string()
        };
    }
    if material.red_diff_cp >= 150 {
        "红方子力占优".to_string()
    } else if material.red_diff_cp <= -150 {
        "黑方子力占优".to_string()
    } else {
        "双方子力各有千秋".to_string()
    }
}

fn is_score_parenthetical(inner: &str) -> bool {
    let s = inner.trim();
    if s.is_empty() {
        return false;
    }
    let has_digit = s.chars().any(|c| c.is_ascii_digit());
    if !has_digit {
        return false;
    }
    let lower = s.to_ascii_lowercase();
    lower.contains("cp")
        || s.contains('+')
        || s.contains('-')
        || s.contains("净得")
        || s.contains("子力差")
        || s.contains("评分")
        || s.contains("分值")
        || s.ends_with('分')
}

/// Remove engine score/centipawn annotations such as `（+100分）`, `(+9.93)`, `（净得约 50 分）`,
/// `评分高达+9.93`, and standalone `+120cp` / `+9.93` tokens so TTS never reads raw numbers aloud.
fn strip_score_annotations(raw: &str) -> String {
    // Pass 1: drop parenthetical score annotations like `（+100分）` or `(+9.93)`
    let chars: Vec<char> = raw.chars().collect();
    let mut pass1 = String::with_capacity(raw.len());
    let mut i = 0;
    while i < chars.len() {
        let open = chars[i];
        if open == '（' || open == '(' {
            let close = if open == '（' { '）' } else { ')' };
            if let Some(rel_end) = chars[i + 1..].iter().position(|&c| c == close) {
                let end = i + 1 + rel_end;
                let inner: String = chars[i + 1..end].iter().collect();
                if is_score_parenthetical(&inner) {
                    i = end + 1;
                    continue;
                }
            }
        }
        pass1.push(open);
        i += 1;
    }

    // Pass 2: strip inline signed score phrases like `评分高达+9.93` or standalone `+100分` / `+9.93` / `+120cp`
    let pchars: Vec<char> = pass1.chars().collect();
    let mut pass2 = String::with_capacity(pass1.len());
    let mut j = 0;
    while j < pchars.len() {
        let ch = pchars[j];
        if (ch == '+' || ch == '-' || ch == '＋' || ch == '－')
            && j + 1 < pchars.len()
            && pchars[j + 1].is_ascii_digit()
        {
            let mut k = j + 1;
            let mut has_dot = false;
            while k < pchars.len() && (pchars[k].is_ascii_digit() || pchars[k] == '.') {
                if pchars[k] == '.' {
                    has_dot = true;
                }
                k += 1;
            }
            // Optional trailing unit: `分`, `cp`, `CP`
            let mut has_unit = false;
            if k < pchars.len() && pchars[k] == '分' {
                k += 1;
                has_unit = true;
            } else if k + 1 < pchars.len()
                && pchars[k].eq_ignore_ascii_case(&'c')
                && pchars[k + 1].eq_ignore_ascii_case(&'p')
            {
                k += 2;
                has_unit = true;
            }
            if has_dot || has_unit || ch == '+' || ch == '＋' {
                // Also trim dangling lead-in phrase like `评分高达` / `评分达` / `评分约` / `评分为` / `评分`
                for prefix in [
                    "评分高达",
                    "评分已达",
                    "评分达",
                    "评分约",
                    "评分为",
                    "引擎评分",
                    "评分",
                    "评估高达",
                    "评估为",
                    "子力差",
                ] {
                    if let Some(trimmed) = pass2.strip_suffix(prefix) {
                        let new_len = trimmed.len();
                        pass2.truncate(new_len);
                        break;
                    }
                }
                j = k;
                continue;
            }
        }
        pass2.push(ch);
        j += 1;
    }

    pass2
}

/// Build OpenAI-compatible messages for live digital-human oral commentary.
pub fn build_live_broadcast_messages(
    evidence: &PositionEvidence,
    safety_mode: BroadcastSafetyMode,
    emotion: BroadcastEmotion,
    eval_delta_cp: Option<i32>,
    recent_utterances: &[String],
) -> Vec<ChatMessage> {
    let mut lines = Vec::new();
    lines.push("【直播实时盘面证据】".to_string());
    lines.push(format!(
        "- 轮到：{}｜阶段：{}{}｜氛围建议：{}",
        evidence.side_to_move_zh,
        evidence.phase_zh,
        if evidence.is_checkmate_or_stalemate {
            "（已分胜负/无子可动）"
        } else if evidence.in_check {
            "（正在被将军）"
        } else {
            ""
        },
        emotion.label_zh()
    ));

    if let Some(ref opening) = evidence.opening_name_zh {
        lines.push(format!("- 当前定式：{opening}"));
    }

    lines.push(format!(
        "- 子力格局：{}",
        format_oral_material_zh(&evidence.material)
    ));

    if !evidence.recent_moves_wxf.is_empty() {
        let tail_start = evidence.recent_moves_wxf.len().saturating_sub(4);
        lines.push(format!(
            "- 最近落子：{}",
            evidence.recent_moves_wxf[tail_start..].join(" → ")
        ));
    }

    match safety_mode {
        BroadcastSafetyMode::Spectator => {
            if let Some(delta) = eval_delta_cp {
                if delta.abs() >= 80 {
                    let trend = if delta > 0 {
                        "红方形势明显走高"
                    } else {
                        "黑方形势明显走高"
                    };
                    lines.push(format!("- 局势变化：{trend}"));
                }
            }
            if !evidence.threats.is_empty() {
                let first = &evidence.threats[0];
                lines.push(format!(
                    "- 即时威胁：{}",
                    strip_score_annotations(&first.summary_zh)
                ));
            }
            if let Some(ref cmp) = evidence.move_comparison {
                let played = cmp.played_wxf.as_deref().unwrap_or("本手实战着法");
                let best = cmp.best_wxf.as_deref().unwrap_or("无");
                lines.push(format!(
                    "- 刚走一手对比：第 {} 手实战「{}」（评级：{}），正着「{}」",
                    cmp.ply,
                    played,
                    cmp.quality.as_deref().unwrap_or("常规"),
                    best
                ));
            }
            if let Some(top) = evidence.candidates.first() {
                let pv_short: Vec<&str> = top.pv_wxf.iter().take(3).map(String::as_str).collect();
                lines.push(format!(
                    "- 引擎形势：{}｜主要思路：{}",
                    format_oral_eval_zh(top.red_cp, top.mate),
                    if pv_short.is_empty() {
                        "保持稳健".to_string()
                    } else {
                        pv_short.join("、")
                    }
                ));
            }
        }
        BroadcastSafetyMode::SelfPlaySafe => {
            // Hard isolation: omit engine candidates, best-move recommendations, and tactical hints.
            if let Some(top) = evidence.candidates.first() {
                let macro_trend = match (top.mate, top.red_cp) {
                    (Some(m), _) if m > 0 => "红方攻势极猛",
                    (Some(m), _) if m < 0 => "黑方攻势极猛",
                    (_, Some(cp)) if cp >= 180 => "红方整体占优",
                    (_, Some(cp)) if cp <= -180 => "黑方整体占优",
                    _ => "双方势均力敌",
                };
                lines.push(format!("- 宏观局势：{macro_trend}（禁止透露具体招法）"));
            }
        }
    }

    let recent: Vec<&str> = recent_utterances
        .iter()
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .rev()
        .take(2)
        .collect();
    if !recent.is_empty() {
        lines.push(format!(
            "- 最近刚播报过（请换说法避免重复）：{}",
            recent.join(" / ")
        ));
    }

    lines.push("\n请直接输出 2–3 句自然流畅的直播口播台词，不要加任何前缀或符号。".to_string());

    let system = match safety_mode {
        BroadcastSafetyMode::Spectator => LIVE_BROADCAST_SYSTEM_SPECTATOR_ZH,
        BroadcastSafetyMode::SelfPlaySafe => LIVE_BROADCAST_SYSTEM_SELF_PLAY_SAFE_ZH,
    };

    vec![
        ChatMessage {
            role: "system".to_string(),
            content: system.to_string(),
        },
        ChatMessage {
            role: "user".to_string(),
            content: lines.join("\n"),
        },
    ]
}

/// Strip `<think>...</think>` / `<thinking>...</thinking>` reasoning blocks (including unclosed trailing tags)
/// so internal chain-of-thought from reasoning models is never spoken aloud or shown as subtitles.
pub fn strip_think_tags(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while !rest.is_empty() {
        let lower = rest.to_ascii_lowercase();
        let open_pos = lower
            .find("<think>")
            .map(|p| (p, "<think>".len(), "</think>"))
            .into_iter()
            .chain(
                lower
                    .find("<thinking>")
                    .map(|p| (p, "<thinking>".len(), "</thinking>")),
            )
            .min_by_key(|(p, _, _)| *p);

        match open_pos {
            Some((start, open_len, close_tag)) => {
                out.push_str(&rest[..start]);
                let after_open = &rest[start + open_len..];
                let after_open_lower = after_open.to_ascii_lowercase();
                if let Some(close_pos) = after_open_lower.find(close_tag) {
                    rest = &after_open[close_pos + close_tag.len()..];
                } else {
                    // Unclosed <think> block: drop trailing thought monologue completely.
                    break;
                }
            }
            None => {
                out.push_str(rest);
                break;
            }
        }
    }
    out
}

/// Deterministic zero-LLM oral commentary renderer for live digital-human broadcast.
///
/// Used both as a zero-config out-of-the-box narrator (no API key required) and as an
/// automatic fallback whenever the configured LLM times out or fails during a live stream.
/// Strictly honors `BroadcastSafetyMode::SelfPlaySafe` by never leaking engine scores or best moves.
pub fn render_template_broadcast_narration(
    evidence: &PositionEvidence,
    safety_mode: BroadcastSafetyMode,
    eval_delta_cp: Option<i32>,
) -> String {
    let mut parts: Vec<String> = Vec::new();
    let moved_side_zh = if evidence.side_to_move == "black" {
        "红方"
    } else {
        "黑方"
    };

    if let Some(last_move) = evidence.recent_moves_wxf.last() {
        if let Some(ref opening) = evidence.opening_name_zh {
            if evidence.phase_zh == "开局" && evidence.recent_moves_wxf.len() <= 10 {
                parts.push(format!("{moved_side_zh}走出{last_move}，进入{opening}。"));
            } else {
                parts.push(format!("{moved_side_zh}走出{last_move}。"));
            }
        } else {
            parts.push(format!("{moved_side_zh}走出{last_move}。"));
        }
    } else if let Some(ref opening) = evidence.opening_name_zh {
        parts.push(format!(
            "当前进入{opening}，轮到{}行棋。",
            evidence.side_to_move_zh
        ));
    } else {
        parts.push(format!(
            "当前处于{}阶段，轮到{}行棋。",
            evidence.phase_zh, evidence.side_to_move_zh
        ));
    }

    if evidence.is_checkmate_or_stalemate {
        parts.push("绝杀已成，本局胜负已分！".to_string());
        return sanitize_for_speech(&parts.join(""));
    }

    if evidence.in_check {
        parts.push("这一步直接将军，盘面顿时紧张起来！".to_string());
    }

    match safety_mode {
        BroadcastSafetyMode::SelfPlaySafe => {
            if !evidence.in_check {
                parts.push(format!(
                    "目前{}，轮到{}应对。",
                    format_oral_material_zh(&evidence.material),
                    evidence.side_to_move_zh
                ));
            }
        }
        BroadcastSafetyMode::Spectator => {
            if let Some(ref cmp) = evidence.move_comparison {
                match cmp.quality.as_deref() {
                    Some("妙") => parts.push("这步棋堪称妙着！".to_string()),
                    Some("败") => parts.push("可惜这步出现明显漏着，局势波动很大！".to_string()),
                    Some("缓") => parts.push("这手略显偏缓。".to_string()),
                    Some("疑") => parts.push("这步选择值得商榷。".to_string()),
                    _ => {}
                }
            } else if let Some(delta) = eval_delta_cp {
                if delta >= 120 {
                    parts.push("红方形势明显走高！".to_string());
                } else if delta <= -120 {
                    parts.push("黑方抓住机会反先！".to_string());
                }
            }

            if let Some(top) = evidence.candidates.first() {
                let oral_eval = format_oral_eval_zh(top.red_cp, top.mate);
                if let Some(first_pv) = top.pv_wxf.first() {
                    parts.push(format!("目前{oral_eval}，接下来可关注{first_pv}。"));
                } else {
                    parts.push(format!("目前{oral_eval}。"));
                }
            } else if !evidence.in_check {
                parts.push(format!(
                    "当前{}。",
                    format_oral_material_zh(&evidence.material)
                ));
            }
        }
    }

    sanitize_for_speech(&parts.join(""))
}

/// Sanitize Markdown tokens, `<think>` blocks, raw engine score numbers (`+100分`, `+9.93`, `cp`),
/// and TTS-unfriendly punctuation (`——`, `……`) so external digital humans sound like a natural broadcaster.
pub fn sanitize_for_speech(raw: &str) -> String {
    let no_think = strip_think_tags(raw);
    let stripped = strip_score_annotations(&no_think);
    let normalized = stripped
        .replace("——", "，")
        .replace("--", "，")
        .replace("……", "，")
        .replace("...", "，");

    let mut out = String::with_capacity(normalized.len());
    for ch in normalized.chars() {
        match ch {
            '*' | '#' | '`' | '~' | '_' | '【' | '】' => {
                // Skip Markdown emphasis/heading/code and prompt bracket symbols.
            }
            '>' if out.is_empty() || out.ends_with(['。', '！', '？', '，']) => {
                // Skip Markdown blockquote markers.
            }
            '•' | '·' => {
                if !out.ends_with(' ') && !out.is_empty() {
                    out.push('，');
                }
            }
            '\r' => {}
            '\n' => {
                if !out.ends_with(['。', '！', '？', '，', '；']) && !out.is_empty() {
                    out.push('。');
                }
            }
            _ => out.push(ch),
        }
    }
    let mut trimmed = out.trim();
    // Strip leading bullet or numbered list prefixes like "- ", "1. ", "2、"
    loop {
        if let Some(rest) = trimmed
            .strip_prefix("- ")
            .or_else(|| trimmed.strip_prefix("— "))
            .or_else(|| trimmed.strip_prefix("• "))
            .or_else(|| trimmed.strip_prefix("> "))
        {
            trimmed = rest.trim_start();
            continue;
        }
        let bytes = trimmed.as_bytes();
        let mut digit_end = 0;
        while digit_end < bytes.len() && bytes[digit_end].is_ascii_digit() {
            digit_end += 1;
        }
        if digit_end > 0 && digit_end <= 2 {
            let after_digits = &trimmed[digit_end..];
            if let Some(rest) = after_digits
                .strip_prefix(". ")
                .or_else(|| after_digits.strip_prefix("、"))
                .or_else(|| after_digits.strip_prefix("）"))
                .or_else(|| after_digits.strip_prefix(") "))
            {
                trimmed = rest.trim_start();
                continue;
            }
        }
        break;
    }

    // Collapse duplicate or awkward adjacent Chinese punctuation (e.g. "。。" -> "。", "，！" -> "！")
    let mut compact = String::with_capacity(trimmed.len());
    for ch in trimmed.chars() {
        let is_punct = matches!(ch, '。' | '！' | '？' | '；' | '，');
        if is_punct {
            if compact.is_empty() {
                continue;
            }
            if let Some(last) = compact.chars().last() {
                if last == ch {
                    continue;
                }
                if last == '，' && matches!(ch, '。' | '！' | '？' | '；') {
                    compact.pop();
                } else if matches!(last, '。' | '！' | '？' | '；') && ch == '，' {
                    continue;
                }
            }
        }
        compact.push(ch);
    }
    compact.trim().to_string()
}

fn is_strong_boundary(ch: char) -> bool {
    matches!(ch, '。' | '！' | '？' | '；' | '!' | '?' | ';' | '\n')
}

fn is_soft_boundary(ch: char) -> bool {
    // Never split on Chinese enumeration comma `、` so parallel terms like `车、马、炮` stay intact.
    matches!(ch, '，' | ',' | '：' | ':')
}

/// Detect raw 4-char UCI square pairs such as `h2e2` or `b9c7`.
fn contains_raw_uci_move(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() < 4 {
        return false;
    }
    for i in 0..=bytes.len() - 4 {
        let left_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
        let right_ok = i + 4 == bytes.len() || !bytes[i + 4].is_ascii_alphanumeric();
        if left_ok
            && right_ok
            && (b'a'..=b'i').contains(&bytes[i].to_ascii_lowercase())
            && bytes[i + 1].is_ascii_digit()
            && (b'a'..=b'i').contains(&bytes[i + 2].to_ascii_lowercase())
            && bytes[i + 3].is_ascii_digit()
        {
            return true;
        }
    }
    false
}

/// Quality gate for live digital-human spoken segments.
///
/// Rejects weak-model refusals, English-only drift, raw UCI coordinates, or
/// international-chess terminology leakage so the caller can fall back to the
/// deterministic Xiangqi template narrator instead of speaking broken output.
pub fn is_valid_broadcast_segment(seg: &str) -> bool {
    let trimmed = seg.trim();
    if trimmed.is_empty() || !has_speakable_chars(trimmed) {
        return false;
    }
    if contains_raw_uci_move(trimmed) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    for bad in [
        "作为ai",
        "作为人工智能",
        "语言模型",
        "无法判断",
        "抱歉，我无法",
        "抱歉,我无法",
        "王车易位",
        "国际象棋",
        "<think",
        "</think",
        "```",
    ] {
        if lower.contains(bad) {
            return false;
        }
    }
    let mut cjk_count = 0usize;
    let mut ascii_alpha = 0usize;
    for ch in trimmed.chars() {
        if ('\u{4E00}'..='\u{9FFF}').contains(&ch) {
            cjk_count += 1;
        } else if ch.is_ascii_alphabetic() {
            ascii_alpha += 1;
        }
    }
    if cjk_count < 3 {
        return false;
    }
    if ascii_alpha > 12 && ascii_alpha > cjk_count {
        return false;
    }
    true
}

fn has_speakable_chars(s: &str) -> bool {
    s.chars().any(|c| {
        !c.is_whitespace()
            && !matches!(
                c,
                '。' | '！'
                    | '？'
                    | '；'
                    | '，'
                    | '、'
                    | '：'
                    | '.'
                    | '!'
                    | '?'
                    | ';'
                    | ','
                    | ':'
                    | '-'
                    | '—'
            )
    })
}

/// Incremental sentence chunker for low-latency digital-human streaming.
///
/// Emits a spoken segment as soon as a strong sentence boundary appears, or
/// when a soft pause (comma/colon) appears after at least `soft_min_chars`
/// characters have accumulated.
#[derive(Debug)]
pub struct SentenceChunker {
    buf: String,
    strong_min_chars: usize,
    soft_min_chars: usize,
    max_chars: usize,
    in_think: bool,
    tag_buf: String,
}

impl Default for SentenceChunker {
    fn default() -> Self {
        Self::new(28, 56)
    }
}

impl SentenceChunker {
    pub fn new(soft_min_chars: usize, max_chars: usize) -> Self {
        Self {
            buf: String::new(),
            strong_min_chars: 8,
            soft_min_chars: soft_min_chars.max(8),
            max_chars: max_chars.max(20),
            in_think: false,
            tag_buf: String::new(),
        }
    }

    fn push_normal_char(&mut self, ch: char, emitted: &mut Vec<String>) {
        if matches!(ch, '*' | '#' | '`' | '~' | '\r') {
            return;
        }
        self.buf.push(ch);
        let char_count = self.buf.chars().count();

        if is_strong_boundary(ch) {
            let min_strong = if ch == '\n' { 4 } else { self.strong_min_chars };
            if char_count >= min_strong {
                let cleaned = sanitize_for_speech(&self.buf);
                self.buf.clear();
                if has_speakable_chars(&cleaned) {
                    emitted.push(cleaned);
                }
            }
            return;
        }

        if is_soft_boundary(ch) && char_count >= self.soft_min_chars {
            let cleaned = sanitize_for_speech(&self.buf);
            self.buf.clear();
            if has_speakable_chars(&cleaned) {
                emitted.push(cleaned);
            }
            return;
        }

        if char_count >= self.max_chars {
            // Prefer backtracking to the last soft boundary in the second half to avoid mid-word cuts.
            let half_byte = self
                .buf
                .char_indices()
                .nth(char_count / 2)
                .map(|(idx, _)| idx)
                .unwrap_or(0);
            if let Some(rel_idx) = self.buf[half_byte..].rfind(is_soft_boundary) {
                let split_at = half_byte
                    + rel_idx
                    + self.buf[half_byte + rel_idx..]
                        .chars()
                        .next()
                        .map(char::len_utf8)
                        .unwrap_or(0);
                let head = self.buf[..split_at].to_string();
                let tail = self.buf[split_at..].to_string();
                let cleaned = sanitize_for_speech(&head);
                self.buf = tail;
                if has_speakable_chars(&cleaned) {
                    emitted.push(cleaned);
                }
            } else {
                let cleaned = sanitize_for_speech(&self.buf);
                self.buf.clear();
                if has_speakable_chars(&cleaned) {
                    emitted.push(cleaned);
                }
            }
        }
    }

    /// Push a streaming LLM delta and return zero or more speakable segments ready for immediate dispatch.
    /// Automatically suppresses `<think>...</think>` / `<thinking>...</thinking>` reasoning blocks across chunks.
    pub fn push(&mut self, delta: &str) -> Vec<String> {
        let mut emitted = Vec::new();
        for ch in delta.chars() {
            if self.in_think {
                if !self.tag_buf.is_empty() {
                    self.tag_buf.push(ch);
                    let lower = self.tag_buf.to_ascii_lowercase();
                    if lower == "</think>" || lower == "</thinking>" {
                        self.in_think = false;
                        self.tag_buf.clear();
                    } else if !"</think>".starts_with(&lower) && !"</thinking>".starts_with(&lower)
                    {
                        self.tag_buf.clear();
                        if ch == '<' {
                            self.tag_buf.push('<');
                        }
                    }
                } else if ch == '<' {
                    self.tag_buf.push('<');
                }
                continue;
            }

            if !self.tag_buf.is_empty() {
                self.tag_buf.push(ch);
                let lower = self.tag_buf.to_ascii_lowercase();
                if lower == "<think>" || lower == "<thinking>" {
                    self.in_think = true;
                    self.tag_buf.clear();
                } else if !"<think>".starts_with(&lower) && !"<thinking>".starts_with(&lower) {
                    let pending = std::mem::take(&mut self.tag_buf);
                    for p in pending.chars() {
                        self.push_normal_char(p, &mut emitted);
                    }
                }
                continue;
            }

            if ch == '<' {
                self.tag_buf.push('<');
                continue;
            }

            self.push_normal_char(ch, &mut emitted);
        }
        emitted
    }

    /// Flush any remaining buffered text when the LLM stream finishes.
    pub fn flush(&mut self) -> Option<String> {
        if !self.in_think && !self.tag_buf.is_empty() {
            let lower = self.tag_buf.to_ascii_lowercase();
            if !"<think>".starts_with(&lower) && !"<thinking>".starts_with(&lower) {
                self.buf.push_str(&self.tag_buf);
            }
        }
        self.tag_buf.clear();
        if self.buf.trim().is_empty() {
            self.buf.clear();
            return None;
        }
        let cleaned = sanitize_for_speech(&self.buf);
        self.buf.clear();
        if has_speakable_chars(&cleaned) {
            Some(cleaned)
        } else {
            None
        }
    }
}

/// Build the JSON payload for LiveTalking `POST /human` (`type: "echo"`).
pub fn build_livetalking_body(payload: &BroadcastPayload, session_id: i64) -> String {
    json!({
        "text": payload.text,
        "type": "echo",
        "interrupt": payload.interrupt,
        "sessionid": session_id,
    })
    .to_string()
}

/// Render a user-defined JSON webhook template using JSON-safe placeholder substitution.
///
/// Supported placeholders:
/// `{{text}}`, `{{ply}}`, `{{interrupt}}`, `{{emotion}}`, `{{opening}}`, `{{eval_zh}}`, `{{is_final}}`.
pub fn render_webhook_body(template: &str, payload: &BroadcastPayload) -> Result<String, String> {
    let tpl = if template.trim().is_empty() {
        DEFAULT_WEBHOOK_TEMPLATE
    } else {
        template.trim()
    };

    let text_json = serde_json::to_string(&payload.text).map_err(|e| e.to_string())?;
    let emotion_json =
        serde_json::to_string(payload.emotion.as_str()).map_err(|e| e.to_string())?;
    let opening_json = serde_json::to_string(payload.opening.as_deref().unwrap_or(""))
        .map_err(|e| e.to_string())?;
    let eval_json = serde_json::to_string(payload.eval_zh.as_deref().unwrap_or(""))
        .map_err(|e| e.to_string())?;

    let rendered = tpl
        .replace("{{text}}", &text_json)
        .replace("{{ply}}", &payload.ply.to_string())
        .replace(
            "{{interrupt}}",
            if payload.interrupt { "true" } else { "false" },
        )
        .replace("{{emotion}}", &emotion_json)
        .replace("{{opening}}", &opening_json)
        .replace("{{eval_zh}}", &eval_json)
        .replace(
            "{{is_final}}",
            if payload.is_final { "true" } else { "false" },
        );

    // Verify rendered payload is valid JSON before sending.
    serde_json::from_str::<Value>(&rendered)
        .map_err(|e| format!("自定义 Webhook JSON 模板渲染后格式无效：{e}"))?;
    Ok(rendered)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::evidence::{build_position_evidence, EngineCandidateInput, MoveComparisonInput};
    use xq_rules::START_FEN;

    #[test]
    fn sentence_chunker_streams_on_strong_and_soft_boundaries_without_markdown() {
        let mut chunker = SentenceChunker::new(12, 48);
        let mut out = Vec::new();
        out.extend(chunker.push("**红方**走出一手炮二平五，"));
        // 11 chars before comma -> waits until enough chars or strong boundary
        out.extend(chunker.push("直接瞄准中兵！"));
        out.extend(chunker.push("黑方跳马防守，稳住中路阵型，接下来准备出车。"));
        if let Some(tail) = chunker.flush() {
            out.push(tail);
        }

        assert!(out.len() >= 2, "expected multiple segments, got {out:?}");
        for seg in &out {
            assert!(!seg.contains('*'), "markdown should be stripped: {seg}");
            assert!(!seg.contains('#'), "markdown should be stripped: {seg}");
        }
        assert!(out[0].contains("红方走出一手炮二平五"));
    }

    #[test]
    fn self_play_safe_mode_strips_candidates_and_best_moves() {
        let cmp = MoveComparisonInput {
            ply: 1,
            played_uci: "h2e2".to_string(),
            best_uci: Some("b2e2".to_string()),
            quality: Some("好".to_string()),
            loss_cp: Some(10),
            pre_red_cp: Some(25),
            post_red_cp: Some(30),
        };
        let ev = build_position_evidence(
            START_FEN,
            Some(START_FEN),
            &["h2e2".to_string()],
            Some("中炮局"),
            &[EngineCandidateInput {
                multipv: 1,
                depth: 18,
                red_cp: Some(35),
                mate: None,
                pv_uci: vec!["h2e2".to_string(), "h9g7".to_string()],
            }],
            Some(&cmp),
        )
        .unwrap();

        let safe_msgs = build_live_broadcast_messages(
            &ev,
            BroadcastSafetyMode::SelfPlaySafe,
            BroadcastEmotion::Calm,
            Some(5),
            &[],
        );
        assert!(safe_msgs[0].content.contains("绝对禁止泄密与支招"));
        assert!(!safe_msgs[1].content.contains("主要思路"));
        assert!(!safe_msgs[1].content.contains("正着"));

        let spec_msgs = build_live_broadcast_messages(
            &ev,
            BroadcastSafetyMode::Spectator,
            BroadcastEmotion::Excited,
            Some(120),
            &["红方中炮开局很稳健。".to_string()],
        );
        assert!(spec_msgs[1].content.contains("主要思路"));
        assert!(spec_msgs[1].content.contains("红方中炮开局很稳健"));
    }

    #[test]
    fn emotion_inference_reacts_to_eval_swings_and_respects_self_play_safe() {
        let ev = build_position_evidence(START_FEN, Some(START_FEN), &[], None, &[], None).unwrap();
        assert_eq!(
            infer_broadcast_emotion(&ev, BroadcastSafetyMode::Spectator, Some(20)),
            BroadcastEmotion::Calm
        );
        assert_eq!(
            infer_broadcast_emotion(&ev, BroadcastSafetyMode::Spectator, Some(110)),
            BroadcastEmotion::Excited
        );
        assert_eq!(
            infer_broadcast_emotion(&ev, BroadcastSafetyMode::Spectator, Some(-220)),
            BroadcastEmotion::Surprised
        );
        // SelfPlaySafe must not leak eval swings as emotion shifts.
        assert_eq!(
            infer_broadcast_emotion(&ev, BroadcastSafetyMode::SelfPlaySafe, Some(-350)),
            BroadcastEmotion::Calm
        );
    }

    #[test]
    fn sentence_chunker_and_sanitizer_strip_think_tags_across_chunks() {
        let mut chunker = SentenceChunker::new(12, 48);
        let mut out = Vec::new();
        out.extend(chunker.push("<thi"));
        out.extend(chunker.push("nk>内部思考：先算一下炮二平五..."));
        out.extend(chunker.push("不应该被念出来。</thi"));
        out.extend(chunker.push("nk>红方炮二平五，直接架起中炮！"));
        if let Some(tail) = chunker.flush() {
            out.push(tail);
        }
        let joined = out.join("");
        assert!(
            !joined.contains("内部思考"),
            "think content leaked: {joined}"
        );
        assert!(!joined.contains("think"), "think tag leaked: {joined}");
        assert_eq!(joined, "红方炮二平五，直接架起中炮！");

        assert_eq!(
            sanitize_for_speech("<THINK>草稿</THINK>黑方跳马稳守。"),
            "黑方跳马稳守。"
        );
        assert_eq!(
            sanitize_for_speech("红方出车。<think>未闭合的思考"),
            "红方出车。"
        );
    }

    #[test]
    fn template_broadcast_fallback_respects_self_play_safe() {
        let cmp = MoveComparisonInput {
            ply: 1,
            played_uci: "h2e2".to_string(),
            best_uci: Some("b2e2".to_string()),
            quality: Some("败".to_string()),
            loss_cp: Some(260),
            pre_red_cp: Some(30),
            post_red_cp: Some(-230),
        };
        let ev = build_position_evidence(
            START_FEN,
            Some(START_FEN),
            &["h2e2".to_string()],
            Some("中炮局"),
            &[EngineCandidateInput {
                multipv: 1,
                depth: 18,
                red_cp: Some(-230),
                mate: None,
                pv_uci: vec!["h9g7".to_string()],
            }],
            Some(&cmp),
        )
        .unwrap();

        let safe_text =
            render_template_broadcast_narration(&ev, BroadcastSafetyMode::SelfPlaySafe, Some(-260));
        assert!(safe_text.contains("炮二平五"));
        assert!(!safe_text.contains("漏着"));
        assert!(!safe_text.contains("可关注"));
        assert!(!safe_text.contains("马8进7"));

        let spec_text =
            render_template_broadcast_narration(&ev, BroadcastSafetyMode::Spectator, Some(-260));
        assert!(spec_text.contains("炮二平五"));
        assert!(spec_text.contains("漏着"));
    }

    #[test]
    fn sanitize_for_speech_strips_list_prefixes_and_duplicate_punctuation() {
        assert_eq!(
            sanitize_for_speech("1. **红方**炮二平五！！"),
            "红方炮二平五！"
        );
        assert_eq!(sanitize_for_speech("2、黑方跳马防守。。"), "黑方跳马防守。");
    }

    #[test]
    fn livetalking_and_webhook_builders_produce_valid_escaped_json() {
        let payload = BroadcastPayload {
            text: "红方\"炮二平五\"，气势如虹！".to_string(),
            ply: 5,
            interrupt: true,
            emotion: BroadcastEmotion::Excited,
            opening: Some("中炮对屏风马".to_string()),
            eval_zh: Some("红优（+1.20）".to_string()),
            is_final: false,
        };

        let lt_raw = build_livetalking_body(&payload, 42);
        let lt_val: Value = serde_json::from_str(&lt_raw).unwrap();
        assert_eq!(lt_val["type"], "echo");
        assert_eq!(lt_val["interrupt"], true);
        assert_eq!(lt_val["sessionid"], 42);
        assert_eq!(lt_val["text"], payload.text);

        let wh_raw = render_webhook_body(DEFAULT_WEBHOOK_TEMPLATE, &payload).unwrap();
        let wh_val: Value = serde_json::from_str(&wh_raw).unwrap();
        assert_eq!(wh_val["ply"], 5);
        assert_eq!(wh_val["emotion"], "excited");
        assert_eq!(wh_val["opening"], "中炮对屏风马");
    }

    #[test]
    fn sanitize_for_speech_strips_engine_scores_markdown_and_dashes() {
        let raw = "红方中局占优，子力多一卒（+100分）！看主变首选：**炮四进七**！黑马1退3都难救危局，评分高达+9.93！——**不贪快，以势压人！**";
        let cleaned = sanitize_for_speech(raw);
        assert!(!cleaned.contains("+100"), "cp leaked: {cleaned}");
        assert!(!cleaned.contains("9.93"), "decimal score leaked: {cleaned}");
        assert!(!cleaned.contains('*'), "markdown leaked: {cleaned}");
        assert!(!cleaned.contains("——"), "em-dash leaked: {cleaned}");
        assert!(cleaned.contains("子力多一卒！"));
        assert!(cleaned.contains("炮四进七！"));
        assert!(cleaned.contains("不贪快，以势压人！"));
    }

    #[test]
    fn live_broadcast_prompt_and_template_never_emit_raw_cp_or_decimal_scores() {
        let ev = build_position_evidence(
            START_FEN,
            Some(START_FEN),
            &["h2e2".to_string()],
            Some("中炮局"),
            &[EngineCandidateInput {
                multipv: 1,
                depth: 20,
                red_cp: Some(993),
                mate: None,
                pv_uci: vec!["h9g7".to_string()],
            }],
            None,
        )
        .unwrap();

        let msgs = build_live_broadcast_messages(
            &ev,
            BroadcastSafetyMode::Spectator,
            BroadcastEmotion::Excited,
            Some(300),
            &[],
        );
        assert!(
            !msgs[1].content.contains("9.93"),
            "raw decimal score in prompt: {}",
            msgs[1].content
        );
        assert!(
            !msgs[1].content.contains("子力差"),
            "raw cp diff in prompt: {}",
            msgs[1].content
        );
        assert!(msgs[1].content.contains("红方胜势已定"));

        let tpl =
            render_template_broadcast_narration(&ev, BroadcastSafetyMode::Spectator, Some(300));
        assert!(
            !tpl.contains("9.93"),
            "raw decimal score in template: {tpl}"
        );
        assert!(!tpl.contains("子力差"), "raw cp diff in template: {tpl}");
        assert!(tpl.contains("红方胜势已定"));
    }

    #[test]
    fn default_chunker_keeps_short_exclamations_and_enumeration_commas_intact() {
        let mut chunker = SentenceChunker::default();
        let mut out = Vec::new();
        out.extend(chunker.push("好棋！红方车、马、炮三子归边，攻势非常紧凑。"));
        if let Some(tail) = chunker.flush() {
            out.push(tail);
        }
        assert_eq!(
            out.len(),
            1,
            "should emit one coherent sentence, got {out:?}"
        );
        assert_eq!(out[0], "好棋！红方车、马、炮三子归边，攻势非常紧凑。");
    }

    #[test]
    fn broadcast_quality_gate_rejects_uci_refusals_and_english_drift() {
        assert!(is_valid_broadcast_segment(
            "红方炮二平五架起中炮，顺势瞄准中路要道。"
        ));
        assert!(!is_valid_broadcast_segment(
            "红方走出 h2e2，接下来黑方应对。"
        ));
        assert!(!is_valid_broadcast_segment(
            "抱歉，作为AI语言模型我无法判断当前局面。"
        ));
        assert!(!is_valid_broadcast_segment(
            "Red plays cannon to center file with strong initiative."
        ));
        assert!(!is_valid_broadcast_segment("红方准备王车易位保护老帅。"));
    }
}
