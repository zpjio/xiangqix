import React, { useEffect, useState } from 'react';
import {
  CircleHelp,
  Download,
  ExternalLink,
  Globe,
  RefreshCw,
  Settings,
  X,
} from 'lucide-react';
import type { UpdateCheckResult } from '../../appBridge';
import { WEBSITE_LABEL } from '../../productLinks';
import type { HelpManualTab } from '../../types/xiangqi';

export interface HelpManualModalProps {
  initialHelpTab?: HelpManualTab;
  appVersion: string;
  websiteUrl: string;
  updateInfo: UpdateCheckResult | null;
  updateChecking: boolean;
  hasManualCheckResult: boolean;
  lastCheckedAt?: number | null;
  onCheckForUpdates: () => void;
  onOpenWebsite: () => void;
  onOpenDownloadPage: () => void;
  onOpenSettingsFromHelp: () => void;
  onClose: () => void;
}

const TABS: { id: HelpManualTab; label: string }[] = [
  { id: 'quickstart', label: '快速上手' },
  { id: 'study-play', label: '拆棋与对弈' },
  { id: 'library-link', label: '棋谱・连线・同步' },
  { id: 'shortcuts', label: '快捷键一览' },
  { id: 'about', label: '关于与更新' },
];

function formatVersionLabel(v: string): string {
  const trimmed = v.trim();
  if (!trimmed) return 'v1.0.0';
  return /^[vV]/.test(trimmed) ? trimmed : `v${trimmed}`;
}

function formatLastCheckedTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const HelpManualModal: React.FC<HelpManualModalProps> = ({
  initialHelpTab = 'quickstart',
  appVersion,
  websiteUrl,
  updateInfo,
  updateChecking,
  hasManualCheckResult,
  lastCheckedAt = null,
  onCheckForUpdates,
  onOpenWebsite,
  onOpenDownloadPage,
  onOpenSettingsFromHelp,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<HelpManualTab>(initialHelpTab);

  useEffect(() => {
    setActiveTab(initialHelpTab);
  }, [initialHelpTab]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const hasUpdate = Boolean(updateInfo?.hasUpdate && updateInfo.latest);
  const displaySiteUrl = websiteUrl.trim() || `https://${WEBSITE_LABEL}`;

  return (
    <div className="p-5 space-y-3.5 text-[0.8125rem]">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-2 border-b xq-border pb-2.5">
        <div className="flex items-center flex-wrap gap-2">
          <CircleHelp className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
          <h3 className="text-base font-semibold">帮助与用户手册</h3>
          <span className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-canvas)] border xq-border font-mono-tabular text-xs xq-text-secondary">
            {formatVersionLabel(appVersion)}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenWebsite}
            title={`访问官网 ${displaySiteUrl}`}
            className="px-2 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
            <span>{WEBSITE_LABEL}</span>
            <ExternalLink className="w-3 h-3 opacity-75 shrink-0" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭帮助"
            className="p-1 rounded hover:bg-[var(--xq-bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Tab Bar */}
      <div className="flex items-center flex-wrap gap-1.5">
        {TABS.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`relative px-2.5 py-1 rounded-md text-xs cursor-pointer whitespace-nowrap ${
                isActive ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              <span>{tab.label}</span>
              {tab.id === 'about' && hasUpdate && (
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--xq-accent-gold)] ml-1.5 align-middle" />
              )}
            </button>
          );
        })}
      </div>

      {/* Content */}
      <div className="max-h-[56vh] overflow-y-auto xq-scrollbar pr-1 space-y-2.5 leading-relaxed">
        {activeTab === 'quickstart' && (
          <>
            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="font-semibold xq-text-primary">三大核心工作空间</div>
              <ul className="space-y-1 xq-text-secondary list-disc pl-4">
                <li>
                  <span className="font-medium xq-text-primary">拆棋复盘</span>：嵌套着法树推演、逐节点手绘箭头/标圈与批注、MultiPV 实时分析、整局复盘报告与开局定式参考。
                </li>
                <li>
                  <span className="font-medium xq-text-primary">实战对弈</span>：人机对弈（自选执红/执黑与棋力）或本地双人，支持让子、棋钟加秒（5+3 / 10+5 / 20+10）与终局转入复盘。
                </li>
                <li>
                  <span className="font-medium xq-text-primary">局面编辑</span>：按子力配额点击布子、载入 FEN、左右镜像或上下翻盘校验后，直接进入复盘或开局实战。
                </li>
              </ul>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="font-semibold xq-text-primary">引擎配置必读（不捆绑内置引擎）</span>
                <button
                  type="button"
                  onClick={onOpenSettingsFromHelp}
                  className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                  <span>前往设置配置引擎</span>
                </button>
              </div>
              <p className="xq-text-secondary">
                象棋X 是桌面分析宿主，安装包不附带引擎二进制与 NNUE 权重。未配置引擎时不会用模拟结果顶替分析。
              </p>
              <ol className="space-y-1 xq-text-secondary list-decimal pl-4">
                <li>打开右上角「设置」，点击「一键下载并安装引擎」自动拉取官方 Pikafish 到本机数据目录；</li>
                <li>或手动指定本机已有的 UCI / UCCI 引擎可执行文件（支持保存多引擎档案与双擎并行对比）；</li>
                <li>备选环境变量：<code className="px-1 py-0.5 rounded bg-[var(--xq-bg-elevated)] font-mono-tabular text-xs">XIANGQIX_ENGINE=/path/to/Pikafish</code>。</li>
              </ol>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="font-semibold xq-text-primary">「开始分析」与「复盘报告」的区别</div>
              <ul className="space-y-1 xq-text-secondary list-disc pl-4">
                <li>
                  <span className="font-medium xq-text-primary">开始分析</span>：仅对当前盘面开启实时 MultiPV 推演，棋盘即时显示主变箭头与分值，不会切换页签。
                </li>
                <li>
                  <span className="font-medium xq-text-primary">复盘报告（棋谱分析）</span>：对整局主线逐手批处理评分，生成局势图、开/中/残简报与错漏着列表，支持浅/标准档位与错题重演。
                </li>
              </ul>
            </div>
          </>
        )}

        {activeTab === 'study-play' && (
          <>
            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="font-semibold xq-text-primary">着法树、标注与讲棋模式</div>
              <ul className="space-y-1 xq-text-secondary list-disc pl-4">
                <li>在任意历史手改走即可自动生成嵌套变着分支；支持「升为主变」、调序或删除分支，按 <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">↑</kbd> / <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">↓</kbd> 切换同层变着。</li>
                <li>右键拖拽棋盘绘制战术箭头、右键单击交点标圈，可随当前着法节点独立保存并随 PGN（<code className="font-mono-tabular text-xs">[%cal]/[%csl]</code>）导出。</li>
                <li>支持每步文字批注与 NAG 棋评符号（<code className="font-mono-tabular text-xs">$1~$6</code>）；按 <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">G</kbd> 开关讲棋防剧透遮罩，按 <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">X</kbd> 一键左右镜像整棵着法树。</li>
              </ul>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="font-semibold xq-text-primary">引擎分析模式与双擎对比</div>
              <ul className="space-y-1 xq-text-secondary list-disc pl-4">
                <li>右侧分析舱支持三模式切换：<span className="font-medium xq-text-primary">限深 (18/24/30)</span>、<span className="font-medium xq-text-primary">限时 (3s/5s)</span> 与 <span className="font-medium xq-text-primary">无限</span>，配置重启后保留。</li>
                <li>悬停 MultiPV 候选主变可在棋盘预览后续着法，点击「存入变着」直接收入着法树；按 <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">Space</kbd> 直接走出当前最佳着。</li>
                <li>配置第二引擎后，按 <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">C</kbd> 开启双擎并行对比，并可在设置内勾选 CPU 线程与 Hash 内存自动均分。</li>
              </ul>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="font-semibold xq-text-primary">实战对弈与开局定式参考</div>
              <ul className="space-y-1 xq-text-secondary list-disc pl-4">
                <li>人机对弈可选执红/执黑、让子（分先/让先/让左马/让双马）与棋力档位；也可从「局面编辑」携带当前盘面直接开弈。</li>
                <li>右侧「定式参考」支持切换四源：<span className="font-medium xq-text-primary">内置库</span>（含左右镜像查找）、<span className="font-medium xq-text-primary">私人树</span>（聚合自存棋谱）、<span className="font-medium xq-text-primary">外挂库</span>（挂载本地 <code className="font-mono-tabular text-xs">.bin/.obk</code>）及设置内开启的<span className="font-medium xq-text-primary">云库</span>。</li>
              </ul>
            </div>
          </>
        )}

        {activeTab === 'library-link' && (
          <>
            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="font-semibold xq-text-primary">棋谱库、错题本与备份</div>
              <ul className="space-y-1 xq-text-secondary list-disc pl-4">
                <li>内置古谱残局/经典名局与本机 SQLite 自存棋谱，支持自定义文件夹、标签筛选、棋盘缩略预览、全库<span className="font-medium xq-text-primary">搜同形（含左右镜像）</span>及错题本盲走特训。</li>
                <li>库顶栏「备份与同步」支持全库 JSON 备份导出与合并去重/覆盖恢复，也支持跨设备离线同步文件导入导出。</li>
              </ul>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="font-semibold xq-text-primary">导入、识图与战报分享</div>
              <ul className="space-y-1 xq-text-secondary list-disc pl-4">
                <li>支持点击或直接拖拽 <code className="font-mono-tabular text-xs">.pgn</code>（含嵌套 RAV）、<code className="font-mono-tabular text-xs">.fen</code>、<code className="font-mono-tabular text-xs">.txt</code>、<code className="font-mono-tabular text-xs">.xqf</code> 与 <code className="font-mono-tabular text-xs">.json</code> 备份进入窗口导入，自动兼容 UTF-8 与 GB18030 编码。</li>
                <li>支持截图/图片识图还原局面；导出页可生成 <code className="font-mono-tabular text-xs">1080×1400</code> 高清战报图 PNG、<code className="font-mono-tabular text-xs">#share=</code> 分享片段、标准 PGN 与微信纯中文棋谱。</li>
              </ul>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="font-semibold xq-text-primary">自动连线（默认观棋）与可选云同步</div>
              <ul className="space-y-1 xq-text-secondary list-disc pl-4">
                <li>顶栏「连线」可绑定外部象棋窗口或区域截图，默认以只读<span className="font-medium xq-text-primary">观棋分析</span>同步至拆棋复盘；启用自动走棋前须手动阅读风险告知并二次确认。</li>
                <li>macOS 需授予「屏幕录制」与（自动走棋时）「辅助功能」权限；Windows 若目标端以管理员运行需保持同权限；可在连线设置按需下载轻量 ONNX 识别模型。</li>
                <li>账号与云同步为可选项，不设注册锁；仅用于跨设备同步您主动保存的棋谱与错题记录。</li>
              </ul>
            </div>
          </>
        )}

        {activeTab === 'shortcuts' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="font-semibold xq-text-primary">全局与界面</div>
              <div className="space-y-1 text-xs">
                {[
                  ['Ctrl/Cmd + K', '打开 / 关闭命令面板'],
                  ['F1 / ?', '打开帮助与用户手册'],
                  ['F', '上下翻转棋盘视角'],
                  ['N', '显示 / 隐藏路数坐标'],
                ].map(([key, desc]) => (
                  <div key={key} className="flex items-center justify-between gap-2">
                    <span className="xq-text-secondary">{desc}</span>
                    <kbd className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-elevated)] border xq-border font-mono-tabular text-[11px] xq-text-primary shrink-0">
                      {key}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="font-semibold xq-text-primary">步进与拆棋推演</div>
              <div className="space-y-1 text-xs">
                {[
                  ['← / →', '退一步 / 进一步'],
                  ['Home / End', '跳至开局 / 终局'],
                  ['↑ / ↓', '切换同层兄弟变着'],
                  ['Space', '走出当前引擎最佳着'],
                  ['G', '开关讲棋防剧透遮罩'],
                  ['X', '左右镜像整棵着法树'],
                ].map(([key, desc]) => (
                  <div key={key} className="flex items-center justify-between gap-2">
                    <span className="xq-text-secondary">{desc}</span>
                    <kbd className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-elevated)] border xq-border font-mono-tabular text-[11px] xq-text-primary shrink-0">
                      {key}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="font-semibold xq-text-primary">命令面板单键直达（打开 ⌘K 后）</div>
              <div className="space-y-1 text-xs">
                {[
                  ['1 / 2 / 3', '复盘 / 实战 / 局面编辑'],
                  ['C / H', '双擎对比 / 引擎支招'],
                  ['K / W', '残局排局 / 错题局面库'],
                  ['E / F / I', '导出 / 导入 / 图片识谱'],
                  ['L / M', '自动连线 / 对局信息'],
                  ['T / Y', '循环主题 / 温润护眼模式'],
                ].map(([key, desc]) => (
                  <div key={key} className="flex items-center justify-between gap-2">
                    <span className="xq-text-secondary">{desc}</span>
                    <kbd className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-elevated)] border xq-border font-mono-tabular text-[11px] xq-text-primary shrink-0">
                      {key}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="font-semibold xq-text-primary">鼠标与拖放操作</div>
              <ul className="space-y-1 text-xs xq-text-secondary list-disc pl-4">
                <li>左键点击或拖拽走子；右键拖拽画战术箭头，右键单击交点标圈。</li>
                <li>将 <code className="font-mono-tabular">.pgn / .fen / .xqf / .json</code> 文件直接拖入应用窗口即可导入。</li>
                <li>悬停着法列表或 MultiPV 主变行即可即时预览盘面走法。</li>
              </ul>
            </div>
          </div>
        )}

        {activeTab === 'about' && (
          <>
            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between flex-wrap gap-3">
              <div className="flex items-center gap-3">
                <img
                  src="/xq-logo.svg"
                  alt="象棋X"
                  className="w-10 h-10 shrink-0"
                  draggable={false}
                />
                <div>
                  <div className="font-serif-sc font-bold text-sm xq-text-primary">
                    象棋X / XiangqiX Desktop
                  </div>
                  <div className="text-xs xq-text-secondary font-mono-tabular">
                    当前版本 {formatVersionLabel(appVersion)}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenWebsite}
                className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Globe className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                <span>访问官网 {WEBSITE_LABEL}</span>
                <ExternalLink className="w-3 h-3 opacity-75" />
              </button>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="space-y-0.5">
                  <div className="font-semibold xq-text-primary">版本状态与更新下载</div>
                  <div className="text-[11px] xq-text-muted font-mono-tabular">
                    每日自动检查更新
                    {lastCheckedAt && formatLastCheckedTime(lastCheckedAt)
                      ? ` · 上次检查：${formatLastCheckedTime(lastCheckedAt)}`
                      : ''}
                  </div>
                  <div className="text-xs xq-text-secondary font-mono-tabular">
                    当前运行：{formatVersionLabel(appVersion)}
                    {hasUpdate && updateInfo?.latest ? (
                      <span className="ml-2 text-[var(--xq-accent-gold)] font-semibold">
                        · 发现新版本 {formatVersionLabel(updateInfo.latest)}
                      </span>
                    ) : hasManualCheckResult && updateInfo ? (
                      updateInfo.status === 'up_to_date' ? (
                        <span className="ml-2 text-[var(--xq-accent-jade)] font-medium">
                          · ✓ 已是最新版本
                        </span>
                      ) : (
                        <span className="ml-2 text-[var(--xq-accent-amber)]">
                          · {updateInfo.message}
                        </span>
                      )
                    ) : null}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={updateChecking}
                    onClick={onCheckForUpdates}
                    className="px-2.5 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${updateChecking ? 'animate-spin' : ''}`}
                    />
                    <span>{updateChecking ? '检查中…' : '检查更新'}</span>
                  </button>
                  {hasUpdate && (
                    <button
                      type="button"
                      onClick={onOpenDownloadPage}
                      className="px-3 py-1.5 rounded-md xq-btn-primary text-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>前往下载新版本</span>
                    </button>
                  )}
                </div>
              </div>

              {hasUpdate && updateInfo?.notes && (
                <div className="p-2 rounded border xq-border bg-[var(--xq-bg-elevated)] text-xs xq-text-secondary">
                  更新说明：{updateInfo.notes}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Footer */}
      <div className="pt-2.5 border-t xq-border flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 text-xs xq-text-muted font-mono-tabular">
          <button
            type="button"
            onClick={onOpenWebsite}
            className="hover:text-[var(--xq-accent-gold)] hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            <span>{WEBSITE_LABEL}</span>
            <ExternalLink className="w-3 h-3" />
          </button>
          <span aria-hidden="true">·</span>
          <span>{formatVersionLabel(appVersion)}</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenSettingsFromHelp}
            className="px-3 py-1.5 rounded-md xq-btn-secondary text-[0.8125rem] cursor-pointer"
          >
            打开设置
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-md xq-btn-primary text-[0.8125rem] cursor-pointer"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
};
