//! Anti-hallucination prompt builders for Xiangqi position and game-review commentary.

use serde::{Deserialize, Serialize};

use crate::evidence::{GameReviewEvidence, PositionEvidence};

/// Presentation style for AI chess commentary.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CoachStyle {
    /// Short, punchy bullet points (fastest & lowest tokens).
    Concise,
    /// Structured chess-theory coaching (default).
    #[default]
    Teaching,
    /// Vivid broadcast-style commentary.
    Commentary,
}

impl CoachStyle {
    fn guidance_zh(self) -> &'static str {
        match self {
            CoachStyle::Concise => {
                "输出风格：简洁要点。控制在 180 字以内，用 3 条短要点依次说明「局势判断」「关键威胁/失误原因」「推荐着法意图」。"
            }
            CoachStyle::Teaching => {
                "输出风格：棋理教学。控制在 350 字以内，逻辑清晰地解释当前子力与攻防矛盾、实战着法与引擎推荐着法的差别，并给出 1 条可落地的思考习惯建议。"
            }
            CoachStyle::Commentary => {
                "输出风格：讲棋解说。控制在 320 字以内，语气生动自然、贴近象棋大师直播口播，但仍须严格忠于已验证的着法与评估证据；请用「多一兵」「略占先手」「明显占优」「胜势已定」等自然棋语表达局势，不要念出「+100分」「+9.93」等机械引擎数字，也尽量避免多余的 Markdown 符号。"
            }
        }
    }
}

/// OpenAI-compatible chat message payload.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

const ANTI_HALLUCINATION_SYSTEM_ZH: &str = r#"你是「象棋X」内置的中国象棋 AI 讲棋教练。
你必须严格遵守以下反幻觉铁律：
1. 只能引用下方「已验证局面证据」中提供的着法、中文纵线记谱、主变（PV）、子力对比、战术威胁与引擎评分。
2. 严禁自行脑补或编造未在证据中出现的后续着法、吃子或杀棋；如果证据里没有给出某步变化，就不要猜测。
3. 所有着法与棋子位置必须使用中国象棋中文纵线/路数表述（如「炮二平五」「马8进7」「八路红炮」「三路红兵」「6路黑马」），严禁出现任何英文格子坐标、UCI 记谱（如 b7、g3、e2、f4、h2e2）或国际象棋术语（如皇后、骑士、主教、城堡、王车易位），也不要把红黑行棋方搞反。
4. 重点讲人话、讲棋理：直接进入分析重点，不要寒暄客套或复读题目，严格控制篇幅在字数上限以内，不要机械复读 FEN 字符串。"#;

fn sanitize_chat_history(history: &[ChatMessage]) -> Vec<ChatMessage> {
    let mut cleaned: Vec<ChatMessage> = history
        .iter()
        .filter_map(|msg| {
            let role = match msg.role.trim() {
                "user" => "user",
                "assistant" => "assistant",
                _ => return None,
            };
            let content: String = msg
                .content
                .chars()
                .filter(|c| !c.is_control() || *c == '\n' || *c == ' ')
                .take(500)
                .collect();
            let trimmed = content.trim();
            if trimmed.is_empty() {
                return None;
            }
            Some(ChatMessage {
                role: role.to_string(),
                content: trimmed.to_string(),
            })
        })
        .collect();
    if cleaned.len() > 4 {
        cleaned = cleaned.split_off(cleaned.len() - 4);
    }
    cleaned
}

fn assemble_multi_turn_messages(
    base_context: String,
    history: &[ChatMessage],
    user_question: Option<&str>,
    default_ask: &str,
) -> Vec<ChatMessage> {
    let cleaned = sanitize_chat_history(history);
    let current_ask = user_question
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|q| format!("用户追问：{q}"))
        .unwrap_or_else(|| default_ask.to_string());

    if cleaned.is_empty() {
        return vec![
            ChatMessage {
                role: "system".to_string(),
                content: ANTI_HALLUCINATION_SYSTEM_ZH.to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: format!("{base_context}\n\n{current_ask}"),
            },
        ];
    }

    let mut msgs = vec![ChatMessage {
        role: "system".to_string(),
        content: ANTI_HALLUCINATION_SYSTEM_ZH.to_string(),
    }];

    let mut iter = cleaned.into_iter().peekable();
    if let Some(first) = iter.peek() {
        if first.role == "user" {
            let first_msg = iter.next().unwrap();
            msgs.push(ChatMessage {
                role: "user".to_string(),
                content: format!("{base_context}\n\n用户首轮提问：{}", first_msg.content),
            });
        } else {
            msgs.push(ChatMessage {
                role: "user".to_string(),
                content: format!("{base_context}\n\n{default_ask}"),
            });
        }
    }

    for msg in iter {
        if let Some(last) = msgs.last_mut() {
            if last.role == msg.role {
                last.content.push('\n');
                last.content.push_str(&msg.content);
                continue;
            }
        }
        msgs.push(msg);
    }

    if let Some(last) = msgs.last_mut() {
        if last.role == "user" {
            last.content.push_str("\n\n");
            last.content.push_str(&current_ask);
        } else {
            msgs.push(ChatMessage {
                role: "user".to_string(),
                content: current_ask,
            });
        }
    }

    msgs
}

/// Build OpenAI-compatible system + user messages for single-position coaching.
pub fn build_position_coach_messages(
    evidence: &PositionEvidence,
    style: CoachStyle,
    user_question: Option<&str>,
) -> Vec<ChatMessage> {
    build_position_coach_messages_with_history(evidence, style, user_question, &[])
}

/// Build OpenAI-compatible multi-turn messages for single-position coaching.
pub fn build_position_coach_messages_with_history(
    evidence: &PositionEvidence,
    style: CoachStyle,
    user_question: Option<&str>,
    history: &[ChatMessage],
) -> Vec<ChatMessage> {
    let mut lines = Vec::new();
    lines.push("【已验证局面证据】".to_string());
    lines.push(format!(
        "- 当前行棋方：{}（合法着法数：{}，阶段：{}{}）",
        evidence.side_to_move_zh,
        evidence.legal_move_count,
        evidence.phase_zh,
        if evidence.in_check {
            "，正处于被将军状态"
        } else {
            ""
        }
    ));
    if let Some(ref opening) = evidence.opening_name_zh {
        lines.push(format!("- 开局定式：{opening}"));
    }
    lines.push(format!("- 子力情况：{}", evidence.material.summary_zh));
    if !evidence.major_pieces_zh.is_empty() {
        lines.push(format!("- 大子站位：{}", evidence.major_pieces_zh));
    }

    if !evidence.recent_moves_wxf.is_empty() {
        lines.push(format!(
            "- 最近着法：{}",
            evidence.recent_moves_wxf.join(" → ")
        ));
    }

    if !evidence.threats.is_empty() {
        lines.push("- 规则引擎检测到的即时战术威胁：".to_string());
        for t in &evidence.threats {
            lines.push(format!("  * {}", t.summary_zh));
        }
    } else {
        lines.push("- 规则引擎检测到的即时战术威胁：当前无直接捉子或将军威胁。".to_string());
    }

    if let Some(ref cmp) = evidence.move_comparison {
        let played = cmp.played_wxf.as_deref().unwrap_or("本手实战着法");
        let best = cmp.best_wxf.as_deref().unwrap_or("无");
        let played_side = if evidence.side_to_move == "red" {
            "黑方"
        } else {
            "红方"
        };
        let loss_part = match cmp.loss_cp {
            Some(cp) => format!("，失分约 {cp} 分"),
            None => String::new(),
        };
        lines.push(format!(
            "- 上一手（第 {} 手，由{}所走）复盘对比：实战走「{}」（评级：{}{}），当时{}推荐正着为「{}」（走前：{} → 走后：{}）；注意当前已轮到{}行棋，切勿混淆上一手与当前轮走方。",
            cmp.ply,
            played_side,
            played,
            cmp.quality.as_deref().unwrap_or("未评级"),
            loss_part,
            played_side,
            best,
            cmp.pre_score_zh.as_deref().unwrap_or("未知"),
            cmp.post_score_zh.as_deref().unwrap_or("未知"),
            evidence.side_to_move_zh,
        ));
    }

    if let Some(ref probe) = evidence.hypothetical_probe {
        lines.push(format!(
            "- 【用户假设着法规则推演（已校验）】：{}",
            probe.summary_zh
        ));
    }

    if !evidence.candidates.is_empty() {
        lines.push("- 引擎候选主变（已通过 xq_rules 合法性校验）：".to_string());
        for c in &evidence.candidates {
            let pv = if c.pv_wxf.is_empty() {
                "无".to_string()
            } else {
                c.pv_wxf.join(" → ")
            };
            lines.push(format!(
                "  * 候选 {}（深度 {}，{}）：{}",
                c.multipv, c.depth, c.score_text_zh, pv
            ));
        }
    } else {
        lines.push(
            "- 引擎候选主变：当前未提供引擎搜索结果，仅基于静态棋形、子力与即时威胁讲解。"
                .to_string(),
        );
    }

    lines.push(String::new());
    lines.push(style.guidance_zh().to_string());

    assemble_multi_turn_messages(
        lines.join("\n"),
        history,
        user_question,
        "请基于以上已验证证据，为当前局面给出清晰、有棋理的讲解。",
    )
}

/// Build OpenAI-compatible system + user messages for whole-game review coaching.
pub fn build_game_review_coach_messages(
    evidence: &GameReviewEvidence,
    style: CoachStyle,
    user_question: Option<&str>,
) -> Vec<ChatMessage> {
    build_game_review_coach_messages_with_history(evidence, style, user_question, &[])
}

/// Build OpenAI-compatible multi-turn messages for whole-game review coaching.
pub fn build_game_review_coach_messages_with_history(
    evidence: &GameReviewEvidence,
    style: CoachStyle,
    user_question: Option<&str>,
    history: &[ChatMessage],
) -> Vec<ChatMessage> {
    let mut lines = Vec::new();
    lines.push("【已验证整盘复盘证据】".to_string());
    lines.push(format!(
        "- 对阵：{}（红） vs {}（黑）｜总手数：{} 手｜结果：{}",
        evidence.red_player,
        evidence.black_player,
        evidence.total_plies,
        if evidence.result.is_empty() {
            "进行中"
        } else {
            &evidence.result
        }
    ));
    if let Some(ref opening) = evidence.opening_name_zh {
        lines.push(format!("- 开局定式：{opening}"));
    }
    lines.push(format!(
        "- 失误统计：红方失误/缓手 {} 次，黑方失误/缓手 {} 次",
        evidence.red_mistake_count, evidence.black_mistake_count
    ));

    if !evidence.phases.is_empty() {
        lines.push("- 分阶段表现：".to_string());
        for p in &evidence.phases {
            let rs = p
                .red_score
                .map(|v| format!("{v:.0}"))
                .unwrap_or_else(|| "—".to_string());
            let bs = p
                .black_score
                .map(|v| format!("{v:.0}"))
                .unwrap_or_else(|| "—".to_string());
            lines.push(format!(
                "  * {}：红方 {} 分（{} 处失误），黑方 {} 分（{} 处失误）",
                p.label, rs, p.red_mistakes, bs, p.black_mistakes
            ));
        }
    }

    if !evidence.turning_points.is_empty() {
        lines.push("- 关键转折点（按回合顺序，均已验证中文纵线记谱）：".to_string());
        for tp in &evidence.turning_points {
            let best = tp.best_wxf.as_deref().unwrap_or("无");
            let motifs = if tp.motif_labels_zh.is_empty() {
                String::new()
            } else {
                format!("，战术标签：{}", tp.motif_labels_zh.join("、"))
            };
            lines.push(format!(
                "  * 第 {} 手（{}）：实战「{}」被评为「{}」（失分约 {} 分，{} → {}），推荐正着「{}」{}",
                tp.ply,
                tp.side_zh,
                tp.played_wxf,
                tp.quality,
                tp.loss_cp,
                tp.pre_score_zh.as_deref().unwrap_or("未知"),
                tp.post_score_zh.as_deref().unwrap_or("未知"),
                best,
                motifs
            ));
        }
    } else {
        lines.push("- 关键转折点：本盘暂无显著大漏着，整体对局较平稳。".to_string());
    }

    lines.push(format!(
        "- 终局状态：{}",
        evidence.final_position.material.summary_zh
    ));

    lines.push(String::new());
    lines.push(style.guidance_zh().to_string());

    assemble_multi_turn_messages(
        lines.join("\n"),
        history,
        user_question,
        "请基于以上已验证的整盘复盘证据，总结本局胜负分水岭、逐一点评最关键的 2–3 个转折点（引用步数时请标注「第 N 手」），并给出 2 条具体的棋力提升建议。",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::evidence::{build_position_evidence, EngineCandidateInput};
    use xq_rules::START_FEN;

    #[test]
    fn position_prompt_includes_verified_wxf_and_guardrails() {
        let ev = build_position_evidence(
            START_FEN,
            Some(START_FEN),
            &[],
            None,
            &[EngineCandidateInput {
                multipv: 1,
                depth: 16,
                red_cp: Some(32),
                mate: None,
                pv_uci: vec!["h2e2".to_string(), "h9g7".to_string()],
            }],
            None,
        )
        .unwrap();
        let msgs =
            build_position_coach_messages(&ev, CoachStyle::Teaching, Some("开局走中炮好吗？"));
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].role, "system");
        assert!(msgs[0].content.contains("反幻觉"));
        assert!(msgs[1].content.contains("炮二平五 → 马8进7"));
        assert!(msgs[1].content.contains("开局走中炮好吗？"));
    }

    #[test]
    fn move_comparison_omits_zero_loss_when_loss_cp_is_none() {
        use crate::evidence::MoveComparisonInput;
        let cmp = MoveComparisonInput {
            ply: 1,
            played_uci: "h2e2".to_string(),
            best_uci: Some("b2e2".to_string()),
            quality: Some("缓".to_string()),
            loss_cp: None,
            pre_red_cp: Some(20),
            post_red_cp: Some(-80),
        };
        let ev = build_position_evidence(
            START_FEN,
            Some(START_FEN),
            &["h2e2".to_string()],
            None,
            &[],
            Some(&cmp),
        )
        .unwrap();
        let msgs = build_position_coach_messages(&ev, CoachStyle::Concise, None);
        assert!(!msgs[1].content.contains("失分约 0 分"));
        assert!(msgs[1].content.contains("评级：缓）"));
    }

    #[test]
    fn multi_turn_history_maintains_strict_alternation_and_caps_at_four() {
        let ev = build_position_evidence(START_FEN, Some(START_FEN), &[], None, &[], None).unwrap();
        let history = vec![
            ChatMessage {
                role: "system".to_string(),
                content: "injected".to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: "最早一问".to_string(),
            },
            ChatMessage {
                role: "assistant".to_string(),
                content: "最早一答".to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: "第一轮追问".to_string(),
            },
            ChatMessage {
                role: "assistant".to_string(),
                content: "第一轮回答".to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: "第二轮追问".to_string(),
            },
            ChatMessage {
                role: "assistant".to_string(),
                content: "第二轮回答".to_string(),
            },
        ];
        let msgs = build_position_coach_messages_with_history(
            &ev,
            CoachStyle::Teaching,
            Some("第三轮追问"),
            &history,
        );
        // system + user(context+q1) + assistant(a1) + user(q2) + assistant(a2) + user(q3)
        assert_eq!(msgs.len(), 6);
        assert_eq!(msgs[0].role, "system");
        assert_eq!(msgs[1].role, "user");
        assert_eq!(msgs[2].role, "assistant");
        assert_eq!(msgs[3].role, "user");
        assert_eq!(msgs[4].role, "assistant");
        assert_eq!(msgs[5].role, "user");
        assert!(!msgs[1].content.contains("injected"));
        assert!(!msgs[1].content.contains("最早一问"));
        assert!(msgs[1].content.contains("第一轮追问"));
        assert!(msgs[5].content.contains("第三轮追问"));
    }
}
