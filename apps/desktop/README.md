# XiangqiX desktop (Tauri 2 + Vite + React)

CA4 WebUI mock for XiangqiX / 象棋X: board-first layout, move list, mock MultiPV engine panel, command palette (`Ctrl/Cmd+K`). Pure TS FEN board — no Shark binaries, no real Pikafish yet (L1 later).

```bash
npm install
npm run build       # Vite web bundle
npm run tauri dev   # needs Linux Tauri prerequisites (webkit2gtk, etc.)
```
