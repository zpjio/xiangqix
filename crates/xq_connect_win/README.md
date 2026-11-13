# xq_connect_win

Clean-room connect / 连线 sidecar for XiangqiX.

- SAD template match → FEN / move diff
- Platform registry: `tiantian_pc`, `jj_pc`, `custom` (title + process name)
- Scheme packs under repo `schemes/` (`manifest.json` + PGM)
- Feature `win32-capture`: PrintWindow/BitBlt, EnumWindows, WindowFromPoint pick, SendInput auto-move
- Tests use `MockCapture` / `MockBoardInput`

Does **not** ship third-party preset `.skcc` / `Connect.dat`. See `docs/connect-parity.md`.
