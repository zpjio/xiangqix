import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Download,
  FileArchive,
  FolderPlus,
  HardDrive,
  Lock,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  linkBuildBookFromPgn,
  linkExportProfileZip,
  linkImportProfileZip,
  modelInstall,
  modelSetActive,
  modelUninstall,
} from '../../linkBridge';
import type {
  BookSummaryDto,
  LinkConfig,
  LinkMode,
  ModelCatalogItemDto,
  MoveGesture,
  ProfileSummaryDto,
  RecognitionMode,
  StylePreset,
} from '../../types/link';
import { ThemeSelect } from '../ThemeSelect';

/** Strip training-stack jargon (YOLOv9, 416, ONNX…) from catalog display names. */
function friendlyModelName(name: string): string {
  const cleaned = name
    .replace(/\s*\([^)]*(?:YOLO|yolo|ONNX|onnx|\b\d{3}\b)[^)]*\)\s*/g, ' ')
    .replace(/\bYOLOv?\d+[-\w.]*/gi, ' ')
    .replace(/\bONNX\b/gi, ' ')
    .replace(/\bXiangqiX\b/g, '象棋X')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+v(\d+)\s*$/i, '')
    .trim();
  return cleaned || name;
}

/** Small help icon with hover/focus tooltip for jargon. */
const FieldHint: React.FC<{ text: string }> = ({ text }) => (
  <span
    className="relative inline-flex items-center group/hint align-middle"
    tabIndex={0}
    aria-label={text}
  >
    <CircleHelp className="w-3 h-3 xq-text-muted cursor-help shrink-0" aria-hidden />
    <span
      role="tooltip"
      className="pointer-events-none absolute left-1/2 bottom-full z-30 mb-1.5 hidden w-max max-w-[15rem] -translate-x-1/2 rounded-md border xq-border bg-[var(--xq-bg-elevated,var(--xq-bg-surface))] px-2 py-1.5 text-[0.6875rem] leading-snug xq-text-secondary shadow-md group-hover/hint:block group-focus/hint:block"
    >
      {text}
    </span>
  </span>
);

const FieldLabel: React.FC<{
  children: React.ReactNode;
  hint?: string;
  className?: string;
}> = ({ children, hint, className = '' }) => (
  <span className={`text-[0.7rem] xq-text-muted flex items-center gap-1 ${className}`}>
    <span>{children}</span>
    {hint ? <FieldHint text={hint} /> : null}
  </span>
);

export interface LinkModePickerProps {
  mode: LinkMode;
  isActiveSession: boolean;
  autoplaySessionConfirmed: boolean;
  canLinkObserve: boolean;
  canLinkAutoPlay: boolean;
  onSelectMode: (mode: LinkMode) => Promise<void>;
  onRequireAccount: () => void;
}

export const LinkModePicker: React.FC<LinkModePickerProps> = ({
  mode,
  isActiveSession,
  autoplaySessionConfirmed,
  canLinkObserve,
  canLinkAutoPlay,
  onSelectMode,
  onRequireAccount,
}) => {
  const modeOptions: {
    id: LinkMode;
    label: string;
    desc: string;
    locked: boolean;
    lockHint: string;
  }[] = [
    {
      id: 'observe',
      label: '观棋',
      desc: '同步到拆棋复盘，双方引擎建议箭头，不指定我方',
      locked: !canLinkObserve,
      lockHint: '登录后可用（免费账号即可）',
    },
    {
      id: 'auto_play',
      label: '自动走棋',
      desc: '需指定我方、风险确认并前台走子',
      locked: !canLinkAutoPlay,
      lockHint: canLinkObserve ? 'Pro 年卡 / 终身版可用' : '登录并升级 Pro 年卡后可用',
    },
  ];

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium xq-text-primary">连线模式</span>
        <span className="text-[0.7rem] xq-text-muted">
          {mode === 'auto_play'
            ? isActiveSession && !autoplaySessionConfirmed
              ? '需会话确认'
              : '自动走棋已启用'
            : canLinkObserve
              ? '默认观棋（双边分析）'
              : '需登录后使用连线'}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        {modeOptions.map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => {
              if (opt.locked) {
                onRequireAccount();
                return;
              }
              void onSelectMode(opt.id);
            }}
            className={`px-2.5 py-2 rounded-lg border text-left cursor-pointer ${
              mode === opt.id || (opt.id === 'observe' && mode === 'assist')
                ? 'xq-btn-option-active'
                : 'xq-btn-option'
            } ${opt.locked ? 'opacity-75' : ''}`}
          >
            <div className="text-xs font-medium flex items-center gap-1">
              {opt.locked && <Lock className="w-3 h-3 text-[var(--xq-accent-gold)] shrink-0" />}
              <span>{opt.label}</span>
            </div>
            <div className="text-[0.6875rem] xq-text-muted truncate">
              {opt.locked ? opt.lockHint : opt.desc}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
};

export interface LinkSettingsProps {
  config: LinkConfig;
  models: ModelCatalogItemDto[];
  books: BookSummaryDto[];
  profiles: ProfileSummaryDto[];
  modelProgressMsg: string | null;
  onChangeConfig: (next: LinkConfig) => Promise<void>;
  onRefreshModels: (remote: boolean) => Promise<void>;
  onRefreshBooks: () => Promise<void>;
  onRefreshProfiles: () => Promise<void>;
  onStatus: (msg: string) => void;
}

export const LinkSettings: React.FC<LinkSettingsProps> = ({
  config,
  models,
  books,
  profiles,
  modelProgressMsg,
  onChangeConfig,
  onRefreshModels,
  onRefreshBooks,
  onRefreshProfiles,
  onStatus,
}) => {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const showAutoPlayStyle = config.mode === 'auto_play';

  const patchConfig = (patch: Partial<LinkConfig>) => {
    void onChangeConfig({ ...config, ...patch });
  };

  const patchAdvanced = (patch: Partial<LinkConfig['advanced']>) => {
    void onChangeConfig({
      ...config,
      advanced: { ...config.advanced, ...patch },
    });
  };

  const styleOptions: { id: StylePreset; label: string; desc: string }[] = [
    { id: 'fast', label: '偏快', desc: '思考短、落子快' },
    { id: 'balanced', label: '适中', desc: '默认推荐' },
    { id: 'calm', label: '偏慢', desc: '多想一会再走' },
  ];

  const recOptions: { id: RecognitionMode; label: string; desc: string }[] = [
    { id: 'auto', label: '自动', desc: '推荐' },
    { id: 'template_only', label: '模板', desc: '轻量' },
    { id: 'ai_enhanced', label: 'AI', desc: '需模型' },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3">
        {showAutoPlayStyle && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium xq-text-primary flex items-center gap-1">
                走子快慢
                <FieldHint text="只影响自动走棋：引擎想多久、鼠标挪多快。观棋无需设置。" />
              </span>
              <span className="text-[0.7rem] xq-text-muted">想多久、落子多快</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {styleOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => patchConfig({ style: opt.id })}
                  className={`px-2.5 py-2 rounded-lg border text-left cursor-pointer ${
                    config.style === opt.id ? 'xq-btn-option-active' : 'xq-btn-option'
                  }`}
                >
                  <div className="text-xs font-medium">{opt.label}</div>
                  <div className="text-[0.6875rem] xq-text-muted truncate">{opt.desc}</div>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <span className="text-xs font-medium xq-text-primary flex items-center gap-1">
              优先查开局库
              <FieldHint text="开局阶段先查本地库和网络库，没有合适着法再让引擎算，通常更快、更像人类开局。" />
            </span>
            <button
              type="button"
              onClick={() => patchConfig({ useOpeningBook: !config.useOpeningBook })}
              className={`w-full px-3 py-1.5 rounded-lg border text-xs flex items-center justify-between cursor-pointer ${
                config.useOpeningBook ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              <span>
                {config.useOpeningBook ? '开：先查库，再引擎' : '关：每步都用引擎'}
              </span>
              <span className="font-mono-tabular text-[0.7rem]">
                {config.useOpeningBook ? '开' : '关'}
              </span>
            </button>
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-medium xq-text-primary flex items-center gap-1">
              棋盘怎么认
              <FieldHint text="「自动」适合大多数软件；认不准深色皮肤时可改「AI」并在高级设置下载识别模型。「模板」最轻，不依赖外置模型。" />
            </span>
            <div className="grid grid-cols-3 gap-1">
              {recOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => patchConfig({ recognition: opt.id })}
                  className={`px-2 py-1.5 rounded-lg border text-left cursor-pointer ${
                    config.recognition === opt.id ? 'xq-btn-option-active' : 'xq-btn-option'
                  }`}
                >
                  <div className="text-[0.75rem] font-medium">{opt.label}</div>
                  <div className="text-[0.65rem] xq-text-muted">{opt.desc}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="border-t xq-border pt-3">
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          className="flex items-center gap-1.5 text-xs font-medium xq-text-secondary hover:text-[var(--xq-text-primary)] cursor-pointer"
        >
          {advancedOpen ? (
            <ChevronDown className="w-3.5 h-3.5" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5" />
          )}
          <span>高级设置</span>
          <span className="font-normal xq-text-muted">一般不用改 · 模型 / 自建库 / 热键</span>
        </button>

        {advancedOpen && (
          <div className="mt-3 space-y-4 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] p-3 text-xs">
            <p className="text-[0.7rem] xq-text-muted leading-snug">
              默认即可用。悬停
              <CircleHelp className="inline w-3 h-3 mx-0.5 align-text-bottom xq-text-muted" aria-hidden />
              可看简短说明；更细的说明见帮助手册「连线高级设置」。
            </p>

            <div className="space-y-2">
              <div className="text-[0.7rem] font-medium xq-text-secondary">自动走棋细项</div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <label className="space-y-1">
                  <FieldLabel hint="整盘可用的思考时间预算（秒）。自动走棋会按剩余时间分配每步想多久。">
                    对局总时间（秒）
                  </FieldLabel>
                  <input
                    type="number"
                    min={10}
                    value={Math.round(config.advanced.timeControl.baseMs / 1000)}
                    onChange={(e) =>
                      patchAdvanced({
                        timeControl: {
                          ...config.advanced.timeControl,
                          baseMs: Math.max(10, Number(e.target.value) || 600) * 1000,
                        },
                      })
                    }
                    className="w-full px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] xq-text-primary"
                  />
                </label>
                <label className="space-y-1">
                  <FieldLabel hint="每走完一步额外加上的秒数（类似网络对局的「加秒」）。">
                    每步加时（秒）
                  </FieldLabel>
                  <input
                    type="number"
                    min={0}
                    value={Math.round(config.advanced.timeControl.incrementMs / 1000)}
                    onChange={(e) =>
                      patchAdvanced({
                        timeControl: {
                          ...config.advanced.timeControl,
                          incrementMs: Math.max(0, Number(e.target.value) || 0) * 1000,
                        },
                      })
                    }
                    className="w-full px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] xq-text-primary"
                  />
                </label>
                <label className="space-y-1">
                  <FieldLabel hint="前多少手优先查开局库；超过后主要靠引擎。常见 16～24。">
                    开局库查到第几手
                  </FieldLabel>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={config.advanced.bookMaxPly}
                    onChange={(e) =>
                      patchAdvanced({ bookMaxPly: Math.max(0, Number(e.target.value) || 0) })
                    }
                    className="w-full px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] xq-text-primary"
                  />
                </label>
                <div className="space-y-1">
                  <FieldLabel hint="模拟你在外部软件里怎么点棋：先点起点再点终点，或按住拖过去。">
                    鼠标怎么走子
                  </FieldLabel>
                  <ThemeSelect<MoveGesture>
                    value={config.advanced.moveGesture}
                    options={[
                      { value: 'click', label: '点一下、再点一下' },
                      { value: 'drag', label: '按住拖过去' },
                    ]}
                    onChange={(v) => patchAdvanced({ moveGesture: v })}
                    ariaLabel="鼠标怎么走子"
                    containerClassName="w-full"
                    triggerClassName="px-2 py-1 text-xs bg-[var(--xq-bg-surface)]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="space-y-1">
                  <FieldLabel hint="一键暂停自动走棋。写法与系统快捷键类似，如 CommandOrControl+Alt+P。">
                    急停快捷键
                  </FieldLabel>
                  <input
                    type="text"
                    value={config.advanced.emergencyHotkey}
                    onChange={(e) => patchAdvanced({ emergencyHotkey: e.target.value })}
                    className="w-full px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] font-mono-tabular xq-text-primary"
                  />
                </label>
                <label className="space-y-1">
                  <FieldLabel hint="一般留空。官方下载慢或不可达时，可填备用清单地址；需懂技术再改。">
                    模型下载备用地址（可选）
                  </FieldLabel>
                  <input
                    type="text"
                    value={config.advanced.modelMirrorUrl ?? ''}
                    placeholder="通常留空即可"
                    onChange={(e) =>
                      patchAdvanced({
                        modelMirrorUrl: e.target.value.trim() ? e.target.value.trim() : null,
                      })
                    }
                    className="w-full px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] xq-text-primary"
                  />
                </label>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-x-5 sm:gap-y-2">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.advanced.useCloudBook}
                    onChange={(e) => patchAdvanced({ useCloudBook: e.target.checked })}
                  />
                  <span className="flex items-center gap-1">
                    本地库没有时查网络开局库
                    <FieldHint text="本地没有合适着法时，最多等约 0.8 秒向云端开局库再问一次；需要联网。" />
                  </span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.advanced.enablePonder}
                    onChange={(e) => patchAdvanced({ enablePonder: e.target.checked })}
                  />
                  <span className="flex items-center gap-1">
                    对方思考时预先算棋
                    <FieldHint text="对手走子期间后台先想下一步，轮到我时往往更快出着。会多占一点 CPU。" />
                  </span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.advanced.restoreCursor}
                    onChange={(e) => patchAdvanced({ restoreCursor: e.target.checked })}
                  />
                  <span className="flex items-center gap-1">
                    走完后鼠标回原位
                    <FieldHint text="自动走棋点完后，把鼠标移回动手前的位置，减少挡你视线。" />
                  </span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.advanced.exportDatasetOptIn}
                    onChange={(e) => patchAdvanced({ exportDatasetOptIn: e.target.checked })}
                  />
                  <span className="flex items-center gap-1">
                    保存识别样本到本机
                    <FieldHint text="把识别到的棋盘图样保存在本机，方便以后改进识别；不会自动上传。" />
                  </span>
                </label>
              </div>
            </div>

            <div className="border-t xq-border pt-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium xq-text-primary flex items-center gap-1.5">
                    <HardDrive className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                    <span>棋盘识别模型</span>
                    <FieldHint text="大多数浅色标准棋盘不用下载。深色皮肤、特殊界面认不准时，再下模型并在上方选「AI」。下载有签名校验，体积较小。" />
                  </div>
                  <div className="text-[0.65rem] xq-text-muted mt-0.5 pl-5">
                    默认不用 · 认不准再下载
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void onRefreshModels(true)}
                  className="px-2 py-0.5 rounded xq-btn-secondary text-[0.7rem] flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>刷新列表</span>
                </button>
              </div>
              {modelProgressMsg && (
                <div className="text-[0.75rem] text-[var(--xq-accent-gold)]">{modelProgressMsg}</div>
              )}
              <div className="space-y-1.5">
                {models.length === 0 ? (
                  <div className="text-[0.7rem] xq-text-muted">
                    暂无列表，可点「刷新列表」拉取官方模型。
                  </div>
                ) : (
                  models.map((m) => (
                    <div
                      key={m.id}
                      className="p-2 rounded border xq-border bg-[var(--xq-bg-surface)] flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div
                          className="font-medium xq-text-primary truncate"
                          title={m.name !== friendlyModelName(m.name) ? m.name : undefined}
                        >
                          {friendlyModelName(m.name)}
                        </div>
                        <div className="text-[0.6875rem] xq-text-muted">
                          约 {(m.size / (1024 * 1024)).toFixed(0)} MB
                          {m.installed ? ' · 已安装' : ' · 未安装'}
                          {m.sourceNote ? ` · ${m.sourceNote}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {m.installed ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                void modelSetActive(m.active ? null : m.id).then(() =>
                                  onRefreshModels(false),
                                );
                              }}
                              className={`px-2 py-1 rounded text-[0.7rem] cursor-pointer ${
                                m.active ? 'xq-btn-engine-on' : 'xq-btn-secondary'
                              }`}
                            >
                              {m.active ? '使用中' : '启用'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                void modelUninstall(m.id).then(() => onRefreshModels(false));
                              }}
                              className="p-1 rounded xq-btn-danger cursor-pointer"
                              title="卸载模型"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={busyAction === m.id}
                            onClick={() => {
                              setBusyAction(m.id);
                              void modelInstall(m.id)
                                .then(() => {
                                  onStatus(`模型 ${m.id} 安装完成`);
                                  return onRefreshModels(false);
                                })
                                .catch((e) => onStatus(`安装失败：${String(e)}`))
                                .finally(() => setBusyAction(null));
                            }}
                            className="px-2.5 py-1 rounded xq-btn-primary text-[0.7rem] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <Download className="w-3 h-3" />
                            <span>{busyAction === m.id ? '安装中…' : '下载'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t xq-border pt-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium xq-text-primary flex items-center gap-1 min-w-0">
                    自建开局库
                    <FieldHint text="从本机 PGN 棋谱生成私有开局库，连线时优先命中你的习惯着法。文件保存在本机。" />
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void linkBuildBookFromPgn('custom_book', config.advanced.bookMaxPly)
                        .then((st) => {
                          if (st) {
                            onStatus(
                              `已索引 ${st.gamesProcessed} 局 / ${st.movesIndexed} 手（去重 ${st.uniqueEntries} 项）`,
                            );
                            return onRefreshBooks();
                          }
                        })
                        .catch((e) => onStatus(`构建开局库失败：${String(e)}`));
                    }}
                    className="px-2 py-0.5 rounded xq-btn-secondary text-[0.7rem] flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <FolderPlus className="w-3 h-3" />
                    <span>从棋谱生成</span>
                  </button>
                </div>
                {books.length === 0 ? (
                  <div className="text-[0.7rem] xq-text-muted">还没有自建库，将使用网络库与引擎</div>
                ) : (
                  <div className="space-y-1">
                    {books.map((b) => (
                      <div key={b.path} className="text-[0.7rem] xq-text-secondary">
                        {b.name}（{b.entries} 条）
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium xq-text-primary flex items-center gap-1 min-w-0">
                    识别方案备份
                    <FieldHint text="在「校准与预览」里针对某软件采样的棋盘模板。可导出 ZIP 备份或换机导入。" />
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void linkImportProfileZip()
                        .then((p) => {
                          if (p) {
                            onStatus(`已导入方案「${p.name}」`);
                            return onRefreshProfiles();
                          }
                        })
                        .catch((e) => onStatus(`导入方案失败：${String(e)}`));
                    }}
                    className="px-2 py-0.5 rounded xq-btn-secondary text-[0.7rem] flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <FileArchive className="w-3 h-3" />
                    <span>导入</span>
                  </button>
                </div>
                {profiles.length === 0 ? (
                  <div className="text-[0.7rem] xq-text-muted">
                    暂无方案，可在「校准与预览」采样保存
                  </div>
                ) : (
                  <div className="space-y-1">
                    {profiles.map((p) => (
                      <div key={p.id} className="flex items-center justify-between gap-2 text-[0.7rem]">
                        <span className="truncate xq-text-secondary">
                          {p.name} {p.hasTemplates ? '· 含模板' : ''}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            void linkExportProfileZip(p.id)
                              .then((out) => {
                                if (out) onStatus(`已导出至 ${out}`);
                              })
                              .catch((e) => onStatus(`导出失败：${String(e)}`));
                          }}
                          className="px-1.5 py-0.5 rounded xq-btn-secondary cursor-pointer"
                        >
                          导出
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
