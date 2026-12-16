use xq_link_core::event::ExternalGameEvent;
use xq_link_vision::{BoardGeometry, RgbaFrame};
use xq_rules::Color;

/// Crop strictly to the board interior (5%..95% of `BoardGeometry::outer_bounds`, or
/// 15%..85% of the full frame if geometry is unavailable) so external sidebar controls
/// like 「认输」/「求和」 buttons never enter OCR.
pub fn crop_board_interior(
    frame: &RgbaFrame,
    geometry: Option<&BoardGeometry>,
) -> Option<(Vec<u8>, u32, u32)> {
    if frame.width == 0 || frame.height == 0 {
        return None;
    }
    let expected = (frame.width as usize)
        .checked_mul(frame.height as usize)
        .and_then(|n| n.checked_mul(4))?;
    if frame.data.len() < expected {
        return None;
    }

    let (x0, y0, w, h) = if let Some(geom) = geometry {
        let b = geom.outer_bounds(frame.width, frame.height);
        let pad_x = b.width / 20;
        let pad_y = b.height / 20;
        let rx0 = b.x.saturating_add(pad_x).min(frame.width.saturating_sub(1));
        let ry0 =
            b.y.saturating_add(pad_y)
                .min(frame.height.saturating_sub(1));
        let rw = b
            .width
            .saturating_sub(pad_x * 2)
            .min(frame.width.saturating_sub(rx0));
        let rh = b
            .height
            .saturating_sub(pad_y * 2)
            .min(frame.height.saturating_sub(ry0));
        (rx0, ry0, rw, rh)
    } else {
        let rx0 = (frame.width * 15) / 100;
        let ry0 = (frame.height * 15) / 100;
        let rw = ((frame.width * 70) / 100).min(frame.width.saturating_sub(rx0));
        let rh = ((frame.height * 70) / 100).min(frame.height.saturating_sub(ry0));
        (rx0, ry0, rw, rh)
    };

    if w < 32 || h < 32 {
        return None;
    }

    let mut out = Vec::with_capacity((w as usize) * (h as usize) * 4);
    let stride = (frame.width as usize) * 4;
    let row_bytes = (w as usize) * 4;
    for row in 0..h {
        let sy = (y0 + row) as usize;
        let start = sy * stride + (x0 as usize) * 4;
        out.extend_from_slice(&frame.data[start..start + row_bytes]);
    }
    Some((out, w, h))
}

fn compact_normalized_text(raw: &str) -> String {
    raw.chars()
        .filter(|ch| {
            !ch.is_whitespace()
                && !matches!(
                    ch,
                    '，' | '。'
                        | '！'
                        | '？'
                        | '：'
                        | '；'
                        | '、'
                        | '（'
                        | '）'
                        | '【'
                        | '】'
                        | '《'
                        | '》'
                        | ','
                        | '.'
                        | '!'
                        | '?'
                        | ':'
                        | ';'
                        | '('
                        | ')'
                        | '['
                        | ']'
                )
        })
        .flat_map(|ch| ch.to_lowercase())
        .collect()
}

fn side_result(winner: Color) -> &'static str {
    match winner {
        Color::Red => "1-0",
        Color::Black => "0-1",
    }
}

/// Classify recognized overlay text inside the board interior into either a non-terminal
/// draw offer warning or a terminal game outcome.
pub fn classify_overlay_text(text: &str, our_side: Option<Color>) -> Option<ExternalGameEvent> {
    let compact = compact_normalized_text(text);
    if compact.is_empty() {
        return None;
    }
    let lower_spaced = text.to_lowercase();

    let has_terminal_draw_phrase = [
        "双方和棋",
        "协议和棋",
        "双方同意和棋",
        "本局和棋",
        "和棋结束",
        "平局",
        "和局",
        "不变作和",
        "自然限着",
    ]
    .iter()
    .any(|kw| compact.contains(kw))
        || ["draw agreed", "game drawn"]
            .iter()
            .any(|kw| lower_spaced.contains(kw));

    let has_offer_marker = [
        "请求和棋",
        "对方请求和棋",
        "对方求和",
        "申请和棋",
        "是否同意",
        "同意和棋",
        "提和",
    ]
    .iter()
    .any(|kw| compact.contains(kw))
        || ["draw offer", "agree to a draw"]
            .iter()
            .any(|kw| lower_spaced.contains(kw));

    if has_offer_marker && !has_terminal_draw_phrase {
        return Some(ExternalGameEvent::DrawOffer {
            message: "检测到外部棋盘提示对方请求和棋，请在外部客户端确认处理".to_string(),
        });
    }

    // Explicit side terminal verdicts
    if [
        "红方胜",
        "红胜",
        "红方获胜",
        "红棋胜",
        "黑方认输",
        "黑认输",
        "黑方投降",
        "黑方超时",
        "黑超时",
    ]
    .iter()
    .any(|kw| compact.contains(kw))
        || ["red wins", "black resigned", "black resigns"]
            .iter()
            .any(|kw| lower_spaced.contains(kw))
    {
        let reason = if compact.contains("黑") && compact.contains("认输") {
            "黑方认输"
        } else if compact.contains("黑") && compact.contains("超时") {
            "黑方超时判负"
        } else {
            "红方获胜（外部终局结算）"
        };
        return Some(ExternalGameEvent::Terminal {
            result: "1-0".to_string(),
            reason: reason.to_string(),
        });
    }

    if [
        "黑方胜",
        "黑胜",
        "黑方获胜",
        "黑棋胜",
        "红方认输",
        "红认输",
        "红方投降",
        "红方超时",
        "红超时",
    ]
    .iter()
    .any(|kw| compact.contains(kw))
        || ["black wins", "red resigned", "red resigns"]
            .iter()
            .any(|kw| lower_spaced.contains(kw))
    {
        let reason = if compact.contains("红") && compact.contains("认输") {
            "红方认输"
        } else if compact.contains("红") && compact.contains("超时") {
            "红方超时判负"
        } else {
            "黑方获胜（外部终局结算）"
        };
        return Some(ExternalGameEvent::Terminal {
            result: "0-1".to_string(),
            reason: reason.to_string(),
        });
    }

    if has_terminal_draw_phrase {
        let reason = if compact.contains("不变作和") {
            "双方不变作和"
        } else if compact.contains("自然限着") {
            "自然限着判和"
        } else {
            "双方协议和棋"
        };
        return Some(ExternalGameEvent::Terminal {
            result: "1/2-1/2".to_string(),
            reason: reason.to_string(),
        });
    }

    let has_settlement_context = [
        "再来一局",
        "复盘",
        "确定",
        "继续",
        "退出",
        "本局",
        "得分",
        "积分",
        "对局结束",
        "战绩",
        "返回大厅",
        "比赛结束",
        "收藏棋谱",
    ]
    .iter()
    .any(|kw| compact.contains(kw))
        || ["play again", "rematch", "game over", "review"]
            .iter()
            .any(|kw| lower_spaced.contains(kw));

    if has_settlement_context {
        if compact.contains("先胜") {
            return Some(ExternalGameEvent::Terminal {
                result: "1-0".to_string(),
                reason: "对局结束（红先胜）".to_string(),
            });
        }
        if compact.contains("先负") {
            return Some(ExternalGameEvent::Terminal {
                result: "0-1".to_string(),
                reason: "对局结束（红先负）".to_string(),
            });
        }
        if compact.contains("先和") {
            return Some(ExternalGameEvent::Terminal {
                result: "1/2-1/2".to_string(),
                reason: "对局结束（先和）".to_string(),
            });
        }
    }

    if compact.contains("和棋")
        && !compact.contains("请求")
        && !compact.contains("申请")
        && !compact.contains("拒绝")
        && !compact.contains("是否")
        && has_settlement_context
    {
        return Some(ExternalGameEvent::Terminal {
            result: "1/2-1/2".to_string(),
            reason: "双方和棋（外部终局结算）".to_string(),
        });
    }

    // Relative verdicts resolved against calibrated `our_side`
    if let Some(side) = our_side {
        if ["对方认输", "对手认输", "对方已认输", "对方投降"]
            .iter()
            .any(|kw| compact.contains(kw))
            || lower_spaced.contains("opponent resigned")
        {
            let loser_label = match side.opposite() {
                Color::Red => "红方认输",
                Color::Black => "黑方认输",
            };
            return Some(ExternalGameEvent::Terminal {
                result: side_result(side).to_string(),
                reason: loser_label.to_string(),
            });
        }
        if ["对方超时", "对手超时"]
            .iter()
            .any(|kw| compact.contains(kw))
        {
            let loser_label = match side.opposite() {
                Color::Red => "红方超时判负",
                Color::Black => "黑方超时判负",
            };
            return Some(ExternalGameEvent::Terminal {
                result: side_result(side).to_string(),
                reason: loser_label.to_string(),
            });
        }
        if ["我方认输", "您已认输", "你已认输", "本方认输", "已认输"]
            .iter()
            .any(|kw| compact.contains(kw))
            || lower_spaced.contains("you resigned")
        {
            let loser_label = match side {
                Color::Red => "红方认输",
                Color::Black => "黑方认输",
            };
            return Some(ExternalGameEvent::Terminal {
                result: side_result(side.opposite()).to_string(),
                reason: loser_label.to_string(),
            });
        }
        if ["我方超时", "您已超时", "你已超时", "本方超时"]
            .iter()
            .any(|kw| compact.contains(kw))
        {
            let loser_label = match side {
                Color::Red => "红方超时判负",
                Color::Black => "黑方超时判负",
            };
            return Some(ExternalGameEvent::Terminal {
                result: side_result(side.opposite()).to_string(),
                reason: loser_label.to_string(),
            });
        }
        if has_settlement_context {
            if ["您获胜", "你赢了", "恭喜获胜", "本局获胜", "胜利", "获胜"]
                .iter()
                .any(|kw| compact.contains(kw))
                || lower_spaced.contains("you win")
                || lower_spaced.contains("victory")
            {
                let winner_label = match side {
                    Color::Red => "红方获胜（外部终局结算）",
                    Color::Black => "黑方获胜（外部终局结算）",
                };
                return Some(ExternalGameEvent::Terminal {
                    result: side_result(side).to_string(),
                    reason: winner_label.to_string(),
                });
            }
            if ["您失败", "你输了", "惜败", "败北", "失败"]
                .iter()
                .any(|kw| compact.contains(kw))
                || lower_spaced.contains("you lose")
                || lower_spaced.contains("defeat")
            {
                let winner_label = match side.opposite() {
                    Color::Red => "红方获胜（外部终局结算）",
                    Color::Black => "黑方获胜（外部终局结算）",
                };
                return Some(ExternalGameEvent::Terminal {
                    result: side_result(side.opposite()).to_string(),
                    reason: winner_label.to_string(),
                });
            }
        }
    }

    None
}

#[cfg(target_os = "macos")]
mod mac_backend {
    use std::ffi::{c_char, CStr};

    extern "C" {
        fn xq_mac_ocr_rgba(rgba: *const u8, width: u32, height: u32) -> *mut c_char;
        fn xq_mac_ocr_free(ptr: *mut c_char);
    }

    pub fn recognize(rgba: &[u8], width: u32, height: u32) -> Option<String> {
        let ptr = unsafe { xq_mac_ocr_rgba(rgba.as_ptr(), width, height) };
        if ptr.is_null() {
            return None;
        }
        let text = unsafe { CStr::from_ptr(ptr) }
            .to_string_lossy()
            .into_owned();
        unsafe { xq_mac_ocr_free(ptr) };
        if text.trim().is_empty() {
            None
        } else {
            Some(text)
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod fallback_backend {
    use std::path::PathBuf;
    use std::process::{Child, Command, Stdio};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{Duration, Instant};

    use image::{ImageFormat, RgbaImage};

    static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempPngGuard(PathBuf);
    impl Drop for TempPngGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    fn write_temp_png(rgba: &[u8], width: u32, height: u32) -> Option<TempPngGuard> {
        let img = RgbaImage::from_raw(width, height, rgba.to_vec())?;
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let path =
            std::env::temp_dir().join(format!("xq_link_ocr_{}_{}.png", std::process::id(), seq));
        img.save_with_format(&path, ImageFormat::Png).ok()?;
        Some(TempPngGuard(path))
    }

    fn wait_with_timeout(mut child: Child, timeout: Duration) -> Option<String> {
        let deadline = Instant::now() + timeout;
        loop {
            match child.try_wait() {
                Ok(Some(status)) => {
                    if !status.success() {
                        return None;
                    }
                    let out = child.wait_with_output().ok()?;
                    let text = String::from_utf8_lossy(&out.stdout).into_owned();
                    return if text.trim().is_empty() {
                        None
                    } else {
                        Some(text)
                    };
                }
                Ok(None) => {
                    if Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        return None;
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    pub fn recognize(rgba: &[u8], width: u32, height: u32) -> Option<String> {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let guard = write_temp_png(rgba, width, height)?;
        let path_escaped = guard.0.to_string_lossy().replace('\'', "''");
        let ps_script = format!(
            concat!(
                "$ErrorActionPreference='Stop';",
                "Add-Type -AssemblyName System.Runtime.WindowsRuntime;",
                "$null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime];",
                "$null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics,ContentType=WindowsRuntime];",
                "$null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime];",
                "$asTaskGeneric=([System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object{{$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'}})[0];",
                "function Await($op,$t){{$asTaskGeneric.MakeGenericMethod($t).Invoke($null,@($op)).GetAwaiter().GetResult()}};",
                "$f=Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync('{0}')) ([Windows.Storage.StorageFile]);",
                "$s=Await ($f.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType]);",
                "$d=Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($s)) ([Windows.Graphics.Imaging.BitmapDecoder]);",
                "$b=Await ($d.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap]);",
                "$e=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages();",
                "if($e -ne $null){{$r=Await ($e.RecognizeAsync($b)) ([Windows.Media.Ocr.OcrResult]);Write-Output $r.Text}}"
            ),
            path_escaped
        );
        let child = Command::new("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
                &ps_script,
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        wait_with_timeout(child, Duration::from_millis(3_000))
    }

    #[cfg(target_os = "linux")]
    pub fn recognize(rgba: &[u8], width: u32, height: u32) -> Option<String> {
        let guard = write_temp_png(rgba, width, height)?;
        let path_str = guard.0.to_string_lossy().into_owned();
        for langs in ["chi_sim+eng", "eng"] {
            if let Ok(child) = Command::new("tesseract")
                .args([path_str.as_str(), "stdout", "-l", langs, "--psm", "6"])
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
            {
                if let Some(txt) = wait_with_timeout(child, Duration::from_millis(1_500)) {
                    return Some(txt);
                }
            }
        }
        None
    }

    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    pub fn recognize(_rgba: &[u8], _width: u32, _height: u32) -> Option<String> {
        None
    }
}

pub fn scan_board_overlay(
    frame: &RgbaFrame,
    geometry: Option<&BoardGeometry>,
    our_side: Option<Color>,
) -> Option<ExternalGameEvent> {
    let (cropped, w, h) = crop_board_interior(frame, geometry)?;
    #[cfg(target_os = "macos")]
    let raw_text = mac_backend::recognize(&cropped, w, h)?;
    #[cfg(not(target_os = "macos"))]
    let raw_text = fallback_backend::recognize(&cropped, w, h)?;

    classify_overlay_text(&raw_text, our_side)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_explicit_resign_and_timeout_verdicts() {
        assert_eq!(
            classify_overlay_text("黑方认输  再来一局", Some(Color::Red)),
            Some(ExternalGameEvent::Terminal {
                result: "1-0".to_string(),
                reason: "黑方认输".to_string(),
            })
        );
        assert_eq!(
            classify_overlay_text("红方超时判负", None),
            Some(ExternalGameEvent::Terminal {
                result: "0-1".to_string(),
                reason: "红方超时判负".to_string(),
            })
        );
    }

    #[test]
    fn classifies_relative_verdicts_with_settlement_guard() {
        assert_eq!(
            classify_overlay_text("对方认输  确定", Some(Color::Black)),
            Some(ExternalGameEvent::Terminal {
                result: "0-1".to_string(),
                reason: "红方认输".to_string(),
            })
        );
        // Relative victory without settlement context should not trigger.
        assert_eq!(classify_overlay_text("胜利", Some(Color::Red)), None);
        assert_eq!(
            classify_overlay_text("您获胜  再来一局  复盘", Some(Color::Red)),
            Some(ExternalGameEvent::Terminal {
                result: "1-0".to_string(),
                reason: "红方获胜（外部终局结算）".to_string(),
            })
        );
    }

    #[test]
    fn distinguishes_non_terminal_draw_offer_from_terminal_draw() {
        assert_eq!(
            classify_overlay_text("对方请求和棋  同意  拒绝", Some(Color::Red)),
            Some(ExternalGameEvent::DrawOffer {
                message: "检测到外部棋盘提示对方请求和棋，请在外部客户端确认处理".to_string(),
            })
        );
        assert_eq!(
            classify_overlay_text("双方协议和棋  再来一局", Some(Color::Red)),
            Some(ExternalGameEvent::Terminal {
                result: "1/2-1/2".to_string(),
                reason: "双方协议和棋".to_string(),
            })
        );
    }

    #[test]
    fn ignores_sidebar_button_noise_and_crops_board_interior() {
        assert_eq!(
            classify_overlay_text("认输 求和 悔棋 设置", Some(Color::Red)),
            None
        );

        let frame = RgbaFrame::new(1000, 800, vec![0; 1000 * 800 * 4]).expect("frame");
        let geom = BoardGeometry::from_affine(200.0, 100.0, 50.0, 60.0);
        let (_, cw, ch) = crop_board_interior(&frame, Some(&geom)).expect("crop");
        assert!(cw > 300 && cw < 500);
        assert!(ch > 400 && ch < 650);
    }

    #[test]
    fn classifies_tiantian_xiangqi_settlement_first_move_verdicts() {
        assert_eq!(
            classify_overlay_text(
                "对局结束\n双炮轮锤 先负 周博\n关闭 收藏棋谱",
                Some(Color::Black)
            ),
            Some(ExternalGameEvent::Terminal {
                result: "0-1".to_string(),
                reason: "对局结束（红先负）".to_string(),
            })
        );
        assert_eq!(
            classify_overlay_text("对局结束 张三 先胜 李四 收藏棋谱", Some(Color::Red)),
            Some(ExternalGameEvent::Terminal {
                result: "1-0".to_string(),
                reason: "对局结束（红先胜）".to_string(),
            })
        );
        assert_eq!(
            classify_overlay_text("对局结束 张三 先和 李四 收藏棋谱", Some(Color::Red)),
            Some(ExternalGameEvent::Terminal {
                result: "1/2-1/2".to_string(),
                reason: "对局结束（先和）".to_string(),
            })
        );
        assert_eq!(classify_overlay_text("先负", Some(Color::Red)), None);
    }
}
