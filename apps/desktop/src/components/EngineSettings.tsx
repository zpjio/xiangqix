import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ThinkMode } from "./EnginePanel";
import type { UiScale } from "../prefs";
import {
  PLAY_DIFFICULTIES,
  type PlayDifficultyId,
  type PlayHumanSideChoice,
} from "../playVsEngine";
import {
  ConnectPanel,
  type ConnectActiveInfo,
} from "./ConnectPanel";
import {
  checkAppUpdate,
  getAppVersion,
  getProductLinks,
  openExternalUrl,
  type ProductLinks,
  type UpdateCheckResult,
} from "../appBridge";
import { SUPPORT_LABEL, hasUrl } from "../productLinks";

export type SettingsTab = "engine" | "display" | "connect" | "help" | "about";

type EngineSettingsProps = {
  open: boolean;
  tab: SettingsTab;
  onTab: (t: SettingsTab) => void;
  path: string;
  workDir: string;
  evalFile: string;
  threads: string;
  hashMb: string;
  rememberFen: boolean;
  multipv: number;
  thinkMode: ThinkMode;
  thinktimeSec: number;
  thinkdepth: number;
  ponder: boolean;
  uiScale: UiScale;
  soundEnabled: boolean;
  playHumanSide: PlayHumanSideChoice;
  playDifficulty: PlayDifficultyId;
  playPeekAnalysis: boolean;
  onPath: (v: string) => void;
  onWorkDir: (v: string) => void;
  onEvalFile: (v: string) => void;
  onThreads: (v: string) => void;
  onHashMb: (v: string) => void;
  onRememberFen: (v: boolean) => void;
  onMultipv: (n: number) => void;
  onThinkMode: (m: ThinkMode) => void;
  onThinktimeSec: (n: number) => void;
  onThinkdepth: (n: number) => void;
  onPonder: (v: boolean) => void;
  onUiScale: (s: UiScale) => void;
  onSoundEnabled: (v: boolean) => void;
  onPlayHumanSide: (v: PlayHumanSideChoice) => void;
  onPlayDifficulty: (v: PlayDifficultyId) => void;
  onPlayPeekAnalysis: (v: boolean) => void;
  onPickBinary: () => void;
  onPickEval: () => void;
  onInstallRecommended: () => void;
  onOpenReleasePage: () => void;
  installBusy?: boolean;
  engineReady?: boolean;
  onSave: () => void;
  onClose: () => void;
  onApplyFen: (fen: string) => void;
  onStatus: (msg: string) => void;
  requestBestmove?: (fen: string) => Promise<string | null>;
  onSpectateFen?: (fen: string) => void;
  onConnectActiveChange?: (info: ConnectActiveInfo) => void;
  /** When incremented while on about tab (or after open), auto-run update check. */
  checkUpdateNonce?: number;
};

const TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: "engine", label: "引擎" },
  { id: "display", label: "显示" },
  { id: "connect", label: "连线" },
  { id: "help", label: "说明" },
  { id: "about", label: "关于" },
];

function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section className="xq-settings__section">
      <h3>{title}</h3>
      {hint ? <p className="xq-engine__hint">{hint}</p> : null}
      {children}
    </section>
  );
}

export function EngineSettings({
  open,
  tab,
  onTab,
  path,
  workDir,
  evalFile,
  threads,
  hashMb,
  rememberFen,
  multipv,
  thinkMode,
  thinktimeSec,
  thinkdepth,
  ponder,
  uiScale,
  soundEnabled,
  playHumanSide,
  playDifficulty,
  playPeekAnalysis,
  onPath,
  onWorkDir,
  onEvalFile,
  onThreads,
  onHashMb,
  onRememberFen,
  onMultipv,
  onThinkMode,
  onThinktimeSec,
  onThinkdepth,
  onPonder,
  onUiScale,
  onSoundEnabled,
  onPlayHumanSide,
  onPlayDifficulty,
  onPlayPeekAnalysis,
  onPickBinary,
  onPickEval,
  onInstallRecommended,
  onOpenReleasePage,
  installBusy = false,
  engineReady = false,
  onSave,
  onClose,
  onApplyFen,
  onStatus,
  requestBestmove,
  onSpectateFen,
  onConnectActiveChange,
  checkUpdateNonce = 0,
}: EngineSettingsProps) {
  const [appVersion, setAppVersion] = useState("…");
  const [links, setLinks] = useState<ProductLinks | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(
    null,
  );
  const handledUpdateNonce = useRef(0);
  const appVersionRef = useRef(appVersion);
  appVersionRef.current = appVersion;

  const runCheckUpdate = useCallback(async () => {
    setUpdateBusy(true);
    try {
      const result = await checkAppUpdate();
      setUpdateResult(result);
      onStatus(result.message);
    } catch (e) {
      const message = `检查更新失败：${String(e)}`;
      setUpdateResult({
        current: appVersionRef.current,
        latest: null,
        hasUpdate: false,
        downloadUrl: null,
        notes: null,
        status: "error",
        message,
      });
      onStatus(message);
    } finally {
      setUpdateBusy(false);
    }
  }, [onStatus]);

  const openLink = useCallback(
    async (url: string, label: string) => {
      if (!hasUrl(url)) {
        onStatus(`${label}地址暂未开放`);
        return;
      }
      try {
        await openExternalUrl(url);
      } catch (e) {
        onStatus(`${label}：${String(e)}`);
      }
    },
    [onStatus],
  );

  useEffect(() => {
    if (!open || tab !== "about") return;
    let cancelled = false;
    void (async () => {
      const [ver, product] = await Promise.all([
        getAppVersion(),
        getProductLinks(),
      ]);
      if (cancelled) return;
      setAppVersion(ver);
      setLinks(product);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, tab]);

  useEffect(() => {
    if (!open || tab !== "about" || checkUpdateNonce <= 0) return;
    if (handledUpdateNonce.current === checkUpdateNonce) return;
    handledUpdateNonce.current = checkUpdateNonce;
    void runCheckUpdate();
  }, [checkUpdateNonce, open, tab, runCheckUpdate]);

  if (!open) return null;

  const websiteUrl = links?.websiteUrl ?? "";
  const supportUrl = links?.supportUrl ?? "";
  const downloadUrl =
    updateResult?.downloadUrl?.trim() || links?.downloadUrl || "";

  return (
    <div className="xq-modal" role="dialog" aria-modal="true" aria-label="配置">
      <div className="xq-modal__card xq-modal__card--settings">
        <header className="xq-panel__head">
          <h2>配置</h2>
          <button type="button" className="xq-btn" onClick={onClose}>
            关闭
          </button>
        </header>

        <nav className="xq-settings__tabs" aria-label="配置分区">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={
                tab === t.id
                  ? "xq-settings__tab xq-settings__tab--active"
                  : "xq-settings__tab"
              }
              onClick={() => onTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>

        {tab === "engine" ? (
          <>
            <Section
              title="推荐引擎"
              hint={
                engineReady
                  ? "引擎已就绪。也可重新安装官方推荐版本，或展开下方高级选项手动指定。"
                  : "安装包不捆绑引擎。一键从官方 GitHub 下载 Pikafish 到本机并自动启用。"
              }
            >
              <div className="xq-engine__actions">
                <button
                  type="button"
                  className="xq-btn xq-btn--primary"
                  onClick={onInstallRecommended}
                  disabled={installBusy}
                >
                  {installBusy
                    ? "安装中…"
                    : engineReady
                      ? "重新安装推荐引擎"
                      : "一键安装并启用 Pikafish"}
                </button>
                <button
                  type="button"
                  className="xq-btn xq-btn--ghost"
                  onClick={onOpenReleasePage}
                  disabled={installBusy}
                  title="https://github.com/official-pikafish/Pikafish/releases/latest"
                >
                  官方下载页
                </button>
              </div>
              <p className="xq-engine__hint">
                一键安装失败时，可打开官方下载页自行获取，再在下方「高级」中选择可执行文件。
              </p>
            </Section>

            <Section title="分析参数" hint="常用 · 开始分析时使用；也可随时调整。">
              <div className="xq-engine__opts">
                <label>
                  多变线路
                  <select
                    value={multipv}
                    onChange={(e) => onMultipv(Number(e.target.value))}
                  >
                    {[1, 2, 3, 4, 5].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  思考方式
                  <select
                    value={thinkMode}
                    onChange={(e) => onThinkMode(e.target.value as ThinkMode)}
                  >
                    <option value="infinite">持续分析</option>
                    <option value="movetime">限时</option>
                    <option value="depth">限深度</option>
                  </select>
                </label>
                {thinkMode === "movetime" ? (
                  <label>
                    秒数
                    <input
                      type="number"
                      min={1}
                      max={60}
                      value={thinktimeSec}
                      onChange={(e) =>
                        onThinktimeSec(Number(e.target.value) || 1)
                      }
                    />
                  </label>
                ) : null}
                {thinkMode === "depth" ? (
                  <label>
                    深度
                    <input
                      type="number"
                      min={1}
                      max={40}
                      value={thinkdepth}
                      onChange={(e) =>
                        onThinkdepth(Number(e.target.value) || 8)
                      }
                    />
                  </label>
                ) : null}
              </div>
            </Section>

            <Section
              title="人机对弈默认"
              hint="常用 · 新开人机时预填；对局中改难度/偷看对下一手立即生效（换边仅影响下次开局）。"
            >
              <fieldset className="xq-newgame__fieldset">
                <legend>我方</legend>
                <div className="xq-newgame__row">
                  {(
                    [
                      ["red", "红"],
                      ["black", "黑"],
                      ["random", "随机"],
                    ] as const
                  ).map(([id, label]) => (
                    <label key={id} className="xq-newgame__choice">
                      <input
                        type="radio"
                        name="xq-settings-play-side"
                        checked={playHumanSide === id}
                        onChange={() => onPlayHumanSide(id)}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <fieldset className="xq-newgame__fieldset">
                <legend>难度</legend>
                <div className="xq-newgame__row xq-newgame__row--wrap">
                  {PLAY_DIFFICULTIES.map((d) => (
                    <label key={d.id} className="xq-newgame__choice">
                      <input
                        type="radio"
                        name="xq-settings-play-diff"
                        checked={playDifficulty === d.id}
                        onChange={() => onPlayDifficulty(d.id)}
                      />
                      {d.label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <label className="xq-engine__check">
                <input
                  type="checkbox"
                  checked={playPeekAnalysis}
                  onChange={(e) => onPlayPeekAnalysis(e.target.checked)}
                />
                默认偷看思路
              </label>
            </Section>

            <details className="xq-settings__advanced">
              <summary>高级：路径与宿主参数</summary>
              <p className="xq-engine__hint">
                手动指定引擎、线程/哈希等；改路径后需点「保存并应用」。
              </p>
              <div className="xq-engine__opts xq-engine__opts--engine">
                <label>
                  可执行文件
                  <input
                    type="text"
                    value={path}
                    onChange={(e) => onPath(e.target.value)}
                  />
                </label>
                <button type="button" className="xq-btn" onClick={onPickBinary}>
                  浏览…
                </button>
                <label>
                  工作目录
                  <input
                    type="text"
                    value={workDir}
                    onChange={(e) => onWorkDir(e.target.value)}
                    placeholder="默认同引擎目录"
                  />
                </label>
                <label>
                  评估文件（NNUE）
                  <input
                    type="text"
                    value={evalFile}
                    onChange={(e) => onEvalFile(e.target.value)}
                  />
                </label>
                <button type="button" className="xq-btn" onClick={onPickEval}>
                  浏览评估文件…
                </button>
              </div>
              <div className="xq-engine__opts">
                <label>
                  线程数
                  <input
                    type="text"
                    value={threads}
                    onChange={(e) => onThreads(e.target.value)}
                    placeholder="默认"
                  />
                </label>
                <label>
                  哈希（MB）
                  <input
                    type="text"
                    value={hashMb}
                    onChange={(e) => onHashMb(e.target.value)}
                    placeholder="默认"
                  />
                </label>
                <label className="xq-engine__check">
                  <input
                    type="checkbox"
                    checked={ponder}
                    onChange={(e) => onPonder(e.target.checked)}
                  />
                  后台思考
                </label>
                <label className="xq-engine__check">
                  <input
                    type="checkbox"
                    checked={rememberFen}
                    onChange={(e) => onRememberFen(e.target.checked)}
                  />
                  记住最后局面
                </label>
              </div>
            </details>

            <div className="xq-engine__actions">
              <button
                type="button"
                className="xq-btn xq-btn--primary"
                onClick={onSave}
              >
                保存并应用
              </button>
            </div>
          </>
        ) : null}

        {tab === "display" ? (
          <>
            <Section
              title="界面字号"
              hint="照顾阅读舒适度；棋盘格子随窗口自适应，不随字号强制放大。"
            >
              <div className="xq-engine__opts">
                <label>
                  字号档位
                  <select
                    value={uiScale}
                    onChange={(e) => onUiScale(e.target.value as UiScale)}
                  >
                    <option value="standard">标准</option>
                    <option value="large">大</option>
                    <option value="xlarge">特大</option>
                  </select>
                </label>
              </div>
            </Section>
            <Section
              title="走子音效"
              hint="程序化木击音（选中 / 走子 / 吃子 / 非法 / 将军 / 将死）；可关。"
            >
              <label className="xq-engine__check">
                <input
                  type="checkbox"
                  checked={soundEnabled}
                  onChange={(e) => onSoundEnabled(e.target.checked)}
                />
                启用走子音效
              </label>
            </Section>
          </>
        ) : null}

        {tab === "connect" ? (
          <Section
            title="连线"
            hint="默认观棋：镜像并持续分析。自动检测或点选目标窗，点左下角「車」标定；对弈模式可选自动走棋。"
          >
            <ConnectPanel
              embedded
              onApplyFen={onApplyFen}
              onStatus={onStatus}
              requestBestmove={requestBestmove}
              onSpectateFen={onSpectateFen}
              onConnectActiveChange={onConnectActiveChange}
            />
          </Section>
        ) : null}

        {tab === "help" ? (
          <Section title="操作说明">
            <ul className="xq-settings__help">
              <li>单击己方棋子选中，再点目标格走子；再点同一格取消。</li>
              <li>空位合法点为圆点，可吃子目标为圆环。</li>
              <li>非法落子会提示并播放错误音，选中保留以便改点。</li>
              <li>
                快捷键：<kbd>Ctrl/Cmd+K</kbd> 命令面板 · <kbd>F</kbd> 翻转 ·{" "}
                <kbd>←</kbd>/<kbd>→</kbd> 复盘。
              </li>
              <li>
                开始/停止分析（同一开关）、推演、编辑、连线在顶栏常显；翻转与新开一局在棋盘下方（亦可按
                F）。
              </li>
              <li>推演中「采用到主线」在棋谱区，不重复占顶栏。</li>
              <li>
                人机对弈：棋盘下「新开一局」或命令面板；默认我方/难度/偷看在配置 →
                引擎常用区。
              </li>
              <li>
                命令面板「从图片导入局面」：本地模板匹配截图→FEN（需先采样方案模板）；也可粘贴剪贴板图片。
              </li>
              <li>未配置引擎时开始分析会提示配置，不会伪装成功。</li>
            </ul>
          </Section>
        ) : null}

        {tab === "about" ? (
          <>
            <Section
              title="象棋X / XiangqiX"
              hint="跨平台象棋分析宿主。版本与官网、客服、下载入口集中于此；下载与更新清单地址后期补充。"
            >
              <p className="xq-about__version">
                当前版本 <strong>{appVersion}</strong>
              </p>
              <div className="xq-engine__actions">
                <button
                  type="button"
                  className="xq-btn xq-btn--primary"
                  onClick={() => void runCheckUpdate()}
                  disabled={updateBusy}
                >
                  {updateBusy ? "检查中…" : "检查更新"}
                </button>
              </div>
              {updateResult ? (
                <p
                  className={
                    updateResult.hasUpdate
                      ? "xq-about__status xq-about__status--update"
                      : "xq-about__status"
                  }
                  role="status"
                >
                  {updateResult.message}
                  {updateResult.notes ? ` · ${updateResult.notes}` : null}
                </p>
              ) : (
                <p className="xq-engine__hint">
                  检查更新会拉取远程版本清单；未配置时提示暂未开放。
                </p>
              )}
            </Section>
            <Section title="链接" hint="未公布的地址按钮不可用，后期补常量即可启用。">
              <div className="xq-about__links">
                <button
                  type="button"
                  className="xq-btn"
                  disabled={!hasUrl(websiteUrl)}
                  onClick={() => void openLink(websiteUrl, "官方网站")}
                  title={hasUrl(websiteUrl) ? websiteUrl : "地址暂未开放"}
                >
                  官方网站
                </button>
                <button
                  type="button"
                  className="xq-btn"
                  disabled={!hasUrl(supportUrl)}
                  onClick={() => void openLink(supportUrl, SUPPORT_LABEL)}
                  title={hasUrl(supportUrl) ? supportUrl : "地址暂未开放"}
                >
                  {SUPPORT_LABEL}
                </button>
                <button
                  type="button"
                  className="xq-btn"
                  disabled={!hasUrl(downloadUrl)}
                  onClick={() => void openLink(downloadUrl, "下载")}
                  title={hasUrl(downloadUrl) ? downloadUrl : "下载地址暂未开放"}
                >
                  前往下载
                </button>
              </div>
              {!hasUrl(websiteUrl) &&
              !hasUrl(supportUrl) &&
              !hasUrl(downloadUrl) ? (
                <p className="xq-engine__hint">官网、客服与下载地址暂未开放。</p>
              ) : null}
            </Section>
          </>
        ) : null}
      </div>
    </div>
  );
}
