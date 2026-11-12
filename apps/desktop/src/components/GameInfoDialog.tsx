import { useEffect, useState, type ChangeEvent } from "react";

export type GameInfoFields = {
  red: string;
  black: string;
  event: string;
  site: string;
  date: string;
  result: string;
  opening: string;
};

export type GameInfoDialogProps = {
  open: boolean;
  title?: string;
  initial: GameInfoFields;
  onClose: () => void;
  onSave: (fields: GameInfoFields) => void | Promise<void>;
  /** Optional deep links (session editor only; omit for library row edit). */
  onEditFen?: () => void;
  onOpenNewGame?: () => void;
};

const RESULT_OPTIONS = [
  { value: "*", label: "未定 *" },
  { value: "1-0", label: "红胜 1-0" },
  { value: "0-1", label: "黑胜 0-1" },
  { value: "1/2-1/2", label: "和棋 1/2-1/2" },
] as const;

export function emptyGameInfo(): GameInfoFields {
  return {
    red: "",
    black: "",
    event: "",
    site: "",
    date: "",
    result: "*",
    opening: "",
  };
}

export function gameInfoFromHeaders(
  headers: Record<string, string>,
  result = "*",
): GameInfoFields {
  return {
    red: headers.Red ?? "",
    black: headers.Black ?? "",
    event: headers.Event ?? "",
    site: headers.Site ?? "",
    date: headers.Date ?? "",
    result: result || headers.Result || "*",
    opening: headers.Opening ?? "",
  };
}

export function headersFromGameInfo(
  fields: GameInfoFields,
  base: Record<string, string> = {},
): { headers: Record<string, string>; result: string } {
  const headers = { ...base };
  const setOrClear = (key: string, value: string) => {
    const v = value.trim();
    if (v) headers[key] = v;
    else delete headers[key];
  };
  setOrClear("Red", fields.red);
  setOrClear("Black", fields.black);
  setOrClear("Event", fields.event);
  setOrClear("Site", fields.site);
  setOrClear("Date", fields.date);
  setOrClear("Opening", fields.opening);
  const result = fields.result.trim() || "*";
  headers.Result = result;
  return { headers, result };
}

export function GameInfoDialog({
  open,
  title = "编辑棋局",
  initial,
  onClose,
  onSave,
  onEditFen,
  onOpenNewGame,
}: GameInfoDialogProps) {
  const [fields, setFields] = useState<GameInfoFields>(initial);
  const [busy, setBusy] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    if (open) {
      setFields(initial);
      setMoreOpen(Boolean(initial.site.trim() || initial.opening.trim()));
    }
  }, [open, initial]);

  if (!open) return null;

  const set =
    (key: keyof GameInfoFields) =>
    (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      setFields((f) => ({ ...f, [key]: e.target.value }));
    };

  return (
    <div
      className="xq-modal"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="xq-modal__card xq-modal__card--game-info">
        <header className="xq-panel__head">
          <h2>{title}</h2>
          <button type="button" className="xq-btn" onClick={onClose}>
            关闭
          </button>
        </header>
        {(onEditFen || onOpenNewGame) && (
          <div className="xq-game-info__links">
            {onEditFen ? (
              <button
                type="button"
                className="xq-btn"
                onClick={() => {
                  onClose();
                  onEditFen();
                }}
              >
                编辑局面…
              </button>
            ) : null}
            {onOpenNewGame ? (
              <button
                type="button"
                className="xq-btn"
                onClick={() => {
                  onClose();
                  onOpenNewGame();
                }}
              >
                新开或导入…
              </button>
            ) : null}
          </div>
        )}
        <div className="xq-game-info__grid">
          <label className="xq-game-info__field">
            <span>红方</span>
            <input
              className="xq-input"
              value={fields.red}
              onChange={set("red")}
              autoComplete="off"
            />
          </label>
          <label className="xq-game-info__field">
            <span>黑方</span>
            <input
              className="xq-input"
              value={fields.black}
              onChange={set("black")}
              autoComplete="off"
            />
          </label>
          <label className="xq-game-info__field">
            <span>赛事</span>
            <input
              className="xq-input"
              value={fields.event}
              onChange={set("event")}
              autoComplete="off"
            />
          </label>
          <label className="xq-game-info__field">
            <span>日期</span>
            <input
              className="xq-input"
              value={fields.date}
              onChange={set("date")}
              placeholder="yyyy.mm.dd"
              autoComplete="off"
            />
          </label>
          <label className="xq-game-info__field">
            <span>结果</span>
            <select
              className="xq-input"
              value={fields.result}
              onChange={set("result")}
            >
              {RESULT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <button
          type="button"
          className="xq-btn xq-game-info__more-toggle"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((o) => !o)}
        >
          {moreOpen ? "收起更多" : "更多（地点 / 开局）"}
        </button>
        {moreOpen ? (
          <div className="xq-game-info__grid">
            <label className="xq-game-info__field">
              <span>地点</span>
              <input
                className="xq-input"
                value={fields.site}
                onChange={set("site")}
                autoComplete="off"
              />
            </label>
            <label className="xq-game-info__field xq-game-info__field--wide">
              <span>开局</span>
              <input
                className="xq-input"
                value={fields.opening}
                onChange={set("opening")}
                autoComplete="off"
              />
            </label>
          </div>
        ) : null}
        <div className="xq-engine__actions">
          <button
            type="button"
            className="xq-btn xq-btn--primary"
            disabled={busy}
            onClick={() => {
              void (async () => {
                setBusy(true);
                try {
                  await onSave(fields);
                  onClose();
                } catch {
                  /* keep dialog open; caller reports status */
                } finally {
                  setBusy(false);
                }
              })();
            }}
          >
            保存
          </button>
          <button type="button" className="xq-btn" onClick={onClose}>
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
