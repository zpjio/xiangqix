# xq_connect_win

连线 sidecar（P3）清洁室实现。

- `GrayImage` + SAD 模板匹配（可测）
- `ScreenCapture` / `MockCapture`
- `ConnectSession`：方案 → 标定 → poll → `ConnectEvent`
- 真实 Win32 `PrintWindow` / BitBlt：后续 feature `win32-capture`

不捆绑鲨鱼 `.skcc` / `Connect.dat`。见 `docs/connect-parity.md`。
