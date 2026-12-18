import React, { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Download,
  FileArchive,
  FolderPlus,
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
import type { SyncStudyStrength } from '../../types/xiangqi';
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
  canLinkObserve: boolean;
  canLinkAutoPlay: boolean;
  onSelectMode: (mode: LinkMode) => Promise<void>;
  onRequireAccount: () => void;
}

export const LinkModePicker: React.FC<LinkModePickerProps> = ({
  mode,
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
      desc: '同步棋谱与实时分析',
      locked: !canLinkObserve,
      lockHint: '登录后可用',
    },
    {
      id: 'auto_play',
      label: '自动走棋',
      desc: '识别局面并自动落子',
      locked: !canLinkAutoPlay,
      lockHint: canLinkObserve ? '付费会员可用' : '登录升级后可用',
    },
  ];

  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium xq-text-primary">连线模式</div>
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
  syncStudyStrength?: SyncStudyStrength;
  onChangeSyncStudyStrength?: (strength: SyncStudyStrength) => void;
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
  syncStudyStrength = 'standard',
  onChangeSyncStudyStrength,
  onStatus,
}) => {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [bookMaxPlyDraft, setBookMaxPlyDraft] = useState(String(config.advanced.bookMaxPly));
  const [baseSecDraft, setBaseSecDraft] = useState(
    String(Math.round(config.advanced.timeControl.baseMs / 1000)),
  );
  const [incSecDraft, setIncSecDraft] = useState(
    String(Math.round(config.advanced.timeControl.incrementMs / 1000)),
  );
  const [mirrorUrlDraft, setMirrorUrlDraft] = useState(config.advanced.modelMirrorUrl ?? '');

  useEffect(() => {
    setBookMaxPlyDraft(String(config.advanced.bookMaxPly));
  }, [config.advanced.bookMaxPly]);
  useEffect(() => {
    setBaseSecDraft(String(Math.round(config.advanced.timeControl.baseMs / 1000)));
  }, [config.advanced.timeControl.baseMs]);
  useEffect(() => {
    setIncSecDraft(String(Math.round(config.advanced.timeControl.incrementMs / 1000)));
  }, [config.advanced.timeControl.incrementMs]);
  useEffect(() => {
    setMirrorUrlDraft(config.advanced.modelMirrorUrl ?? '');
  }, [config.advanced.modelMirrorUrl]);

  const showAutoPlayStyle = config.mode === 'auto_play';
  const effectiveStudyAnalysis =
    config.syncBoard && (config.syncStudyAnalysis ?? config.mode !== 'auto_play');

  const patchConfig = (patch: Partial<LinkConfig>) => {
    void onChangeConfig({ ...config, ...patch }).catch((e) => {
      onStatus(`保存设置失败：${String(e)}`);
    });
  };

  const patchAdvanced = (patch: Partial<LinkConfig['advanced']>) => {
    void onChangeConfig({
      ...config,
      advanced: { ...config.advanced, ...patch },
    }).catch((e) => {
      onStatus(`保存高级设置失败：${String(e)}`);
    });
  };

  const commitBookMaxPly = () => {
    const parsed = Number(bookMaxPlyDraft.trim());
    const next = Number.isFinite(parsed)
      ? Math.max(0, Math.min(60, Math.round(parsed)))
      : config.advanced.bookMaxPly;
    setBookMaxPlyDraft(String(next));
    if (next !== config.advanced.bookMaxPly) {
      patchAdvanced({ bookMaxPly: next });
    }
  };

  const commitBaseSec = () => {
    const parsed = Number(baseSecDraft.trim());
    const nextMs = (Number.isFinite(parsed) && parsed >= 10 ? Math.round(parsed) : 600) * 1000;
    setBaseSecDraft(String(Math.round(nextMs / 1000)));
    if (nextMs !== config.advanced.timeControl.baseMs) {
      patchAdvanced({
        timeControl: { ...config.advanced.timeControl, baseMs: nextMs },
      });
    }
  };

  const commitIncSec = () => {
    const parsed = Number(incSecDraft.trim());
    const nextMs = (Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : 0) * 1000;
    setIncSecDraft(String(Math.round(nextMs / 1000)));
    if (nextMs !== config.advanced.timeControl.incrementMs) {
      patchAdvanced({
        timeControl: { ...config.advanced.timeControl, incrementMs: nextMs },
      });
    }
  };

  const commitMirrorUrl = () => {
    const trimmed = mirrorUrlDraft.trim();
    const next = trimmed ? trimmed : null;
    if (next !== config.advanced.modelMirrorUrl) {
      void onChangeConfig({
        ...config,
        advanced: { ...config.advanced, modelMirrorUrl: next },
      }).catch((e) => {
        onStatus(`模型备用地址无效：${String(e)}`);
        setMirrorUrlDraft(config.advanced.modelMirrorUrl ?? '');
      });
    }
  };

  const styleOptions: { id: StylePreset; label: string }[] = [
    { id: 'fast', label: '偏快' },
    { id: 'balanced', label: '适中' },
    { id: 'calm', label: '偏慢' },
  ];

  const recOptions: { id: RecognitionMode; label: string }[] = [
    { id: 'auto', label: '自动' },
    { id: 'template_only', label: '模板' },
    { id: 'ai_enhanced', label: 'AI' },
  ];

  return (
    <div className="space-y-3">
      {showAutoPlayStyle && (
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs font-medium xq-text-primary shrink-0">走子速度</span>
          <div className="grid grid-cols-3 gap-1.5 w-48">
            {styleOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => patchConfig({ style: opt.id })}
                className={`px-2 py-1 rounded-md border text-xs text-center cursor-pointer ${
                  config.style === opt.id ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={config.useOpeningBook}
            onChange={(e) => patchConfig({ useOpeningBook: e.target.checked })}
          />
          <span>使用开局库</span>
        </label>
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={config.syncBoard}
            onChange={(e) => patchConfig({ syncBoard: e.target.checked })}
          />
          <span>同步主棋盘</span>
        </label>
        <label
          className={`flex items-center gap-1.5 ${
            config.syncBoard ? 'cursor-pointer' : 'opacity-50 cursor-not-allowed'
          }`}
        >
          <input
            type="checkbox"
            disabled={!config.syncBoard}
            checked={effectiveStudyAnalysis}
            onChange={(e) => {
              const autoDefault = config.mode !== 'auto_play';
              const next = e.target.checked === autoDefault ? null : e.target.checked;
              patchConfig({ syncStudyAnalysis: next });
            }}
          />
          <span>同步拆棋分析</span>
        </label>
      </div>

      {effectiveStudyAnalysis && onChangeSyncStudyStrength && (
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs font-medium xq-text-primary shrink-0">同步分析强度</span>
          <div className="grid grid-cols-3 gap-1.5 w-48">
            {(
              [
                { id: 'fast', label: '快速' },
                { id: 'standard', label: '标准' },
                { id: 'deep', label: '深度' },
              ] as Array<{ id: SyncStudyStrength; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeSyncStudyStrength(opt.id)}
                className={`px-2 py-1 rounded-md border text-xs text-center cursor-pointer ${
                  syncStudyStrength === opt.id ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="border-t xq-border pt-2.5">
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
        </button>

        {advancedOpen && (
          <div className="mt-2.5 space-y-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] p-3 text-xs">
            <div className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="space-y-1">
                  <FieldLabel>鼠标方式</FieldLabel>
                  <ThemeSelect<MoveGesture>
                    value={config.advanced.moveGesture}
                    options={[
                      { value: 'click', label: '点击' },
                      { value: 'drag', label: '拖动' },
                    ]}
                    onChange={(v) => patchAdvanced({ moveGesture: v })}
                    ariaLabel="鼠标方式"
                    containerClassName="w-full"
                    triggerClassName="px-2 py-1 text-xs bg-[var(--xq-bg-surface)]"
                  />
                </div>
                <label className="space-y-1">
                  <FieldLabel hint="前多少手优先查开局库，常见 16～24">开局库手数</FieldLabel>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={bookMaxPlyDraft}
                    onChange={(e) => setBookMaxPlyDraft(e.target.value)}
                    onBlur={commitBookMaxPly}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                    className="w-full px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] xq-text-primary"
                  />
                </label>
              </div>

              <div className="flex flex-wrap gap-x-4 gap-y-1.5 pt-0.5">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.advanced.useCloudBook}
                    onChange={(e) => patchAdvanced({ useCloudBook: e.target.checked })}
                  />
                  <span className="flex items-center gap-1">
                    云端开局库
                    <FieldHint text="本地库未命中时，最多等约 1.8 秒查网络开局库" />
                  </span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.advanced.enablePonder}
                    onChange={(e) => patchAdvanced({ enablePonder: e.target.checked })}
                  />
                  <span>预先算棋</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.advanced.restoreCursor}
                    onChange={(e) => patchAdvanced({ restoreCursor: e.target.checked })}
                  />
                  <span>落子后归位</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.advanced.autoContinueNewGame}
                    onChange={(e) =>
                      patchAdvanced({ autoContinueNewGame: e.target.checked })
                    }
                  />
                  <span className="flex items-center gap-1">
                    新局自动续走
                    <FieldHint text="默认关闭（终局后暂停）。开启后检测到外部新局自动继续，不自动点外部按钮。" />
                  </span>
                </label>
              </div>
            </div>

            <div className="border-t xq-border pt-2.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-medium xq-text-primary">识别方式</span>
                  <div className="inline-flex gap-1">
                    {recOptions.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => patchConfig({ recognition: opt.id })}
                        className={`px-2 py-0.5 rounded border text-[0.7rem] cursor-pointer ${
                          config.recognition === opt.id ? 'xq-btn-option-active' : 'xq-btn-option'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void onRefreshModels(true)}
                  className="px-2 py-0.5 rounded xq-btn-secondary text-[0.7rem] flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>刷新模型</span>
                </button>
              </div>
              {modelProgressMsg && (
                <div className="text-[0.7rem] text-[var(--xq-accent-gold)]">{modelProgressMsg}</div>
              )}
              {models.length === 0 ? (
                <div className="text-[0.7rem] xq-text-muted">默认内置识别；深色或特殊棋盘可刷新下载 AI 模型</div>
              ) : (
                <div className="space-y-1">
                  {models.map((m) => (
                    <div
                      key={m.id}
                      className="px-2 py-1.5 rounded border xq-border bg-[var(--xq-bg-surface)] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <span
                          className="font-medium xq-text-primary truncate block"
                          title={m.name !== friendlyModelName(m.name) ? m.name : undefined}
                        >
                          {friendlyModelName(m.name)}
                        </span>
                        <span className="text-[0.65rem] xq-text-muted">
                          {(m.size / (1024 * 1024)).toFixed(0)} MB · {m.installed ? '已安装' : '未安装'}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {m.installed ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                void modelSetActive(m.active ? null : m.id)
                                  .then(() => onRefreshModels(false))
                                  .catch((e) => onStatus(`切换模型失败：${String(e)}`));
                              }}
                              className={`px-2 py-0.5 rounded text-[0.7rem] cursor-pointer ${
                                m.active ? 'xq-btn-engine-on' : 'xq-btn-secondary'
                              }`}
                            >
                              {m.active ? '使用中' : '启用'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                void modelUninstall(m.id)
                                  .then(() => onRefreshModels(false))
                                  .catch((e) => onStatus(`卸载模型失败：${String(e)}`));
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
                            className="px-2 py-0.5 rounded xq-btn-primary text-[0.7rem] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <Download className="w-3 h-3" />
                            <span>{busyAction === m.id ? '安装中…' : '下载'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t xq-border pt-2.5">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium xq-text-primary">自建开局库</span>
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
                  <div className="text-[0.68rem] xq-text-muted">暂无</div>
                ) : (
                  <div className="space-y-0.5">
                    {books.map((b) => (
                      <div key={b.path} className="text-[0.7rem] xq-text-secondary">
                        {b.name}（{b.entries} 条）
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium xq-text-primary">识别方案</span>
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
                  <div className="text-[0.68rem] xq-text-muted">暂无</div>
                ) : (
                  <div className="space-y-0.5">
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

            <details className="border-t xq-border pt-2">
              <summary className="text-[0.7rem] xq-text-muted cursor-pointer hover:text-[var(--xq-text-secondary)]">
                更多参数
              </summary>
              <div className="mt-2 space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <label className="space-y-1">
                    <FieldLabel>对局总时间（秒）</FieldLabel>
                    <input
                      type="number"
                      min={10}
                      value={baseSecDraft}
                      onChange={(e) => setBaseSecDraft(e.target.value)}
                      onBlur={commitBaseSec}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                      className="w-full px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] xq-text-primary"
                    />
                  </label>
                  <label className="space-y-1">
                    <FieldLabel>每步加时（秒）</FieldLabel>
                    <input
                      type="number"
                      min={0}
                      value={incSecDraft}
                      onChange={(e) => setIncSecDraft(e.target.value)}
                      onBlur={commitIncSec}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                      className="w-full px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] xq-text-primary"
                    />
                  </label>
                  <label className="space-y-1">
                    <FieldLabel>模型备用地址</FieldLabel>
                    <input
                      type="text"
                      value={mirrorUrlDraft}
                      placeholder="留空"
                      onChange={(e) => setMirrorUrlDraft(e.target.value)}
                      onBlur={commitMirrorUrl}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                      className="w-full px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] xq-text-primary"
                    />
                  </label>
                </div>
                <label className="flex items-center gap-1.5 cursor-pointer text-[0.7rem] xq-text-muted">
                  <input
                    type="checkbox"
                    checked={config.advanced.exportDatasetOptIn}
                    onChange={(e) => patchAdvanced({ exportDatasetOptIn: e.target.checked })}
                  />
                  <span>保存识别样本到本机</span>
                </label>
              </div>
            </details>
          </div>
        )}
      </div>
    </div>
  );
};
