import { useCallback, useEffect, useMemo, useState } from "react";
import {
  gamesDelete,
  gamesExportPgnFile,
  gamesImportPgn,
  gamesImportPgnFile,
  gamesList,
  gamesSetPinned,
  gamesUpsert,
  type GameRecord,
} from "../engineBridge";
import {
  GameInfoDialog,
  emptyGameInfo,
  type GameInfoFields,
} from "./GameInfoDialog";

export type GameLibraryScope = "all" | "history" | "library" | "pinned";

export type GameLibraryDialogProps = {
  open: boolean;
  initialScope?: GameLibraryScope;
  onClose: () => void;
  onOpenGame: (game: GameRecord) => void;
  onStatus: (msg: string) => void;
};

function titleFor(g: GameRecord): string {
  const red = g.red || "红方";
  const black = g.black || "黑方";
  return `${red} vs ${black}`;
}

function metaFor(g: GameRecord): string {
  const bits = [
    g.event || null,
    g.date || null,
    g.result || null,
    `${g.plyCount} 手`,
    g.source === "history" ? "历史" : "棋谱库",
  ].filter(Boolean);
  return bits.join(" · ");
}

export function GameLibraryDialog({
  open,
  initialScope = "all",
  onClose,
  onOpenGame,
  onStatus,
}: GameLibraryDialogProps) {
  const [scope, setScope] = useState<GameLibraryScope>(initialScope);
  const [player, setPlayer] = useState("");
  const [event, setEvent] = useState("");
  const [date, setDate] = useState("");
  const [result, setResult] = useState("");
  const [rows, setRows] = useState<GameRecord[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [editTarget, setEditTarget] = useState<GameRecord | null>(null);

  const editInitial = useMemo((): GameInfoFields => {
    if (!editTarget) return emptyGameInfo();
    const h = editTarget.headers ?? {};
    return {
      red: editTarget.red || h.Red || "",
      black: editTarget.black || h.Black || "",
      event: editTarget.event || h.Event || "",
      site: h.Site || "",
      date: editTarget.date || h.Date || "",
      result: editTarget.result || h.Result || "*",
      opening: h.Opening || "",
    };
  }, [editTarget]);

  const refresh = useCallback(async () => {
    const filter = {
      source:
        scope === "history" || scope === "library" ? scope : undefined,
      pinnedOnly: scope === "pinned" ? true : undefined,
      player: player.trim() || undefined,
      event: event.trim() || undefined,
      date: date.trim() || undefined,
      result: result.trim() || undefined,
      limit: 300,
    };
    const list = await gamesList(filter);
    setRows(list);
    if (selected != null && !list.some((g) => g.id === selected)) {
      setSelected(null);
    }
  }, [date, event, player, result, scope, selected]);

  useEffect(() => {
    if (!open) return;
    setScope(initialScope);
  }, [open, initialScope]);

  useEffect(() => {
    if (!open) return;
    void refresh();
  }, [open, refresh]);

  if (!open) return null;

  const selectedIds = selected != null ? [selected] : [];

  const importFile = async () => {
    setBusy(true);
    try {
      const ids = await gamesImportPgnFile("library");
      if (ids.length === 0) {
        onStatus("已取消或未导入");
      } else {
        onStatus(`已导入 ${ids.length} 局到棋谱库`);
        setScope("library");
        await refresh();
      }
    } finally {
      setBusy(false);
    }
  };

  const importPaste = async () => {
    if (!pasteText.trim()) return;
    setBusy(true);
    try {
      const ids = await gamesImportPgn(pasteText, "library");
      if (ids.length === 0) {
        onStatus("棋谱解析失败或未导入");
      } else {
        onStatus(`已导入 ${ids.length} 局到棋谱库`);
        setPasteOpen(false);
        setPasteText("");
        setScope("library");
        await refresh();
      }
    } finally {
      setBusy(false);
    }
  };

  const togglePin = async (g: GameRecord) => {
    const next = await gamesSetPinned(g.id, !g.pinned);
    if (!next) {
      onStatus("收藏失败（需桌面端）");
      return;
    }
    onStatus(next.pinned ? "已收藏" : "已取消收藏");
    await refresh();
  };

  const remove = async (g: GameRecord) => {
    const ok = await gamesDelete(g.id);
    if (!ok) {
      onStatus("删除失败");
      return;
    }
    onStatus("已删除");
    if (selected === g.id) setSelected(null);
    await refresh();
  };

  const saveEdit = async (fields: GameInfoFields) => {
    if (!editTarget) return;
    const source =
      editTarget.source === "history" || editTarget.source === "library"
        ? editTarget.source
        : "library";
    const movesUci = editTarget.movesUci.trim()
      ? editTarget.movesUci.trim().split(/\s+/)
      : [];
    const headers = { ...(editTarget.headers ?? {}) };
    if (fields.red.trim()) headers.Red = fields.red.trim();
    else delete headers.Red;
    if (fields.black.trim()) headers.Black = fields.black.trim();
    else delete headers.Black;
    if (fields.event.trim()) headers.Event = fields.event.trim();
    else delete headers.Event;
    if (fields.site.trim()) headers.Site = fields.site.trim();
    else delete headers.Site;
    if (fields.date.trim()) headers.Date = fields.date.trim();
    else delete headers.Date;
    if (fields.opening.trim()) headers.Opening = fields.opening.trim();
    else delete headers.Opening;
    headers.Result = fields.result.trim() || "*";
    const saved = await gamesUpsert({
      id: editTarget.id,
      source,
      origin: editTarget.origin || "imported",
      pinned: editTarget.pinned,
      red: fields.red,
      black: fields.black,
      event: fields.event,
      date: fields.date,
      result: fields.result || "*",
      startFen: editTarget.startFen,
      movesUci,
      headers,
    });
    if (!saved) {
      onStatus("保存失败（需桌面端）");
      throw new Error("save failed");
    }
    onStatus("棋局信息已更新");
    setEditTarget(null);
    await refresh();
  };

  const exportSelected = async () => {
    if (selectedIds.length === 0) {
      onStatus("请先选择一局");
      return;
    }
    setBusy(true);
    try {
      const path = await gamesExportPgnFile(selectedIds);
      if (!path) onStatus("已取消导出");
      else onStatus(`已导出：${path}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="xq-modal"
      role="dialog"
      aria-modal="true"
      aria-label="历史与棋谱库"
    >
      <div className="xq-modal__card xq-modal__card--library">
        <header className="xq-panel__head">
          <h2>历史与棋谱库</h2>
          <button type="button" className="xq-btn" onClick={onClose}>
            关闭
          </button>
        </header>

        <p className="xq-library__hint">
          历史对局自动保存；棋谱库用于导入多局 PGN。云库仍是局面查询，与此无关。
        </p>

        <div className="xq-library__scopes" role="tablist">
          {(
            [
              ["all", "全部"],
              ["history", "历史"],
              ["library", "棋谱库"],
              ["pinned", "收藏"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={scope === id}
              className={
                scope === id ? "xq-btn xq-btn--primary" : "xq-btn"
              }
              onClick={() => setScope(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="xq-library__filters">
          <input
            className="xq-input"
            placeholder="棋手"
            value={player}
            onChange={(e) => setPlayer(e.target.value)}
            aria-label="按棋手筛选"
          />
          <input
            className="xq-input"
            placeholder="赛事"
            value={event}
            onChange={(e) => setEvent(e.target.value)}
            aria-label="按赛事筛选"
          />
          <input
            className="xq-input"
            placeholder="日期"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            aria-label="按日期筛选"
          />
          <select
            className="xq-input"
            value={result}
            onChange={(e) => setResult(e.target.value)}
            aria-label="按结果筛选"
          >
            <option value="">结果（全部）</option>
            <option value="1-0">红胜</option>
            <option value="0-1">黑胜</option>
            <option value="1/2-1/2">和棋</option>
            <option value="*">未定</option>
          </select>
        </div>

        <div className="xq-library__actions">
          <button
            type="button"
            className="xq-btn"
            disabled={busy}
            onClick={() => void importFile()}
          >
            导入 PGN 文件…
          </button>
          <button
            type="button"
            className="xq-btn"
            disabled={busy}
            onClick={() => setPasteOpen((v) => !v)}
          >
            粘贴导入
          </button>
          <button
            type="button"
            className="xq-btn"
            disabled={busy || selectedIds.length === 0}
            onClick={() => void exportSelected()}
          >
            导出选中…
          </button>
        </div>

        {pasteOpen ? (
          <div className="xq-library__paste">
            <textarea
              className="xq-fen"
              rows={5}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="粘贴多局 PGN（ICCS）"
            />
            <button
              type="button"
              className="xq-btn xq-btn--primary"
              disabled={busy}
              onClick={() => void importPaste()}
            >
              导入到棋谱库
            </button>
          </div>
        ) : null}

        <ul className="xq-library__list" aria-label="对局列表">
          {rows.length === 0 ? (
            <li className="xq-library__empty">暂无对局</li>
          ) : (
            rows.map((g) => (
              <li
                key={g.id}
                className={
                  selected === g.id
                    ? "xq-library__row xq-library__row--selected"
                    : "xq-library__row"
                }
              >
                <button
                  type="button"
                  className="xq-library__main"
                  onClick={() => setSelected(g.id)}
                  onDoubleClick={() => {
                    onOpenGame(g);
                    onClose();
                  }}
                >
                  <span className="xq-library__title">
                    {g.pinned ? "★ " : ""}
                    {titleFor(g)}
                  </span>
                  <span className="xq-library__meta">{metaFor(g)}</span>
                </button>
                <div className="xq-library__row-actions">
                  <button
                    type="button"
                    className="xq-btn"
                    onClick={() => {
                      onOpenGame(g);
                      onClose();
                    }}
                  >
                    打开
                  </button>
                  <button
                    type="button"
                    className="xq-btn"
                    onClick={() => setEditTarget(g)}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className="xq-btn"
                    onClick={() => void togglePin(g)}
                  >
                    {g.pinned ? "取消收藏" : "收藏"}
                  </button>
                  <button
                    type="button"
                    className="xq-btn"
                    onClick={() => void remove(g)}
                  >
                    删除
                  </button>
                </div>
              </li>
            ))
          )}
        </ul>
      </div>

      <GameInfoDialog
        open={editTarget != null}
        title="编辑棋局"
        initial={editInitial}
        onClose={() => setEditTarget(null)}
        onSave={saveEdit}
      />
    </div>
  );
}
