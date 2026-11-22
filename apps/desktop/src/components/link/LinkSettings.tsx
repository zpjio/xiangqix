import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  FileArchive,
  FolderPlus,
  HardDrive,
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

export interface LinkSettingsProps {
  config: LinkConfig;
  isActiveSession: boolean;
  autoplaySessionConfirmed: boolean;
  models: ModelCatalogItemDto[];
  books: BookSummaryDto[];
  profiles: ProfileSummaryDto[];
  modelProgressMsg: string | null;
  onChangeConfig: (next: LinkConfig) => Promise<void>;
  onSelectMode: (mode: LinkMode) => Promise<void>;
  onRefreshModels: (remote: boolean) => Promise<void>;
  onRefreshBooks: () => Promise<void>;
  onRefreshProfiles: () => Promise<void>;
  onStatus: (msg: string) => void;
}

export const LinkSettings: React.FC<LinkSettingsProps> = ({
  config,
  isActiveSession,
  autoplaySessionConfirmed,
  models,
  books,
  profiles,
  modelProgressMsg,
  onChangeConfig,
  onSelectMode,
  onRefreshModels,
  onRefreshBooks,
  onRefreshProfiles,
  onStatus,
}) => {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const patchConfig = (patch: Partial<LinkConfig>) => {
    void onChangeConfig({ ...config, ...patch });
  };

  const patchAdvanced = (patch: Partial<LinkConfig['advanced']>) => {
    void onChangeConfig({
      ...config,
      advanced: { ...config.advanced, ...patch },
    });
  };

  const modeOptions: { id: LinkMode; label: string; desc: string }[] = [
    { id: 'observe', label: '观棋', desc: '仅识别同步，不操作鼠标' },
    { id: 'assist', label: '辅助', desc: '显示棋盘建议箭头' },
    { id: 'auto_play', label: '自动走棋', desc: '需风险确认并前台走子' },
  ];

  const styleOptions: { id: StylePreset; label: string }[] = [
    { id: 'fast', label: '快速' },
    { id: 'balanced', label: '均衡' },
    { id: 'calm', label: '从容' },
  ];

  const recOptions: { id: RecognitionMode; label: string }[] = [
    { id: 'auto', label: '自动混合' },
    { id: 'template_only', label: '纯模板' },
    { id: 'ai_enhanced', label: 'AI 增强' },
  ];

  return (
    <div className="space-y-4">
      {/* 极简 4 项日常配置 */}
      <div className="grid grid-cols-1 gap-3">
        {/* 1. 模式 */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium xq-text-primary">1. 连线模式</span>
            <span className="text-[0.7rem] xq-text-muted">
              {config.mode === 'auto_play'
                ? isActiveSession && !autoplaySessionConfirmed
                  ? '需会话确认'
                  : '自动走棋已启用'
                : '默认安全观棋'}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {modeOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => void onSelectMode(opt.id)}
                className={`px-2.5 py-2 rounded-lg border text-left cursor-pointer ${
                  config.mode === opt.id ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                <div className="text-xs font-medium">{opt.label}</div>
                <div className="text-[0.6875rem] xq-text-muted truncate">{opt.desc}</div>
              </button>
            ))}
          </div>
        </div>

        {/* 2. 风格档位 */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium xq-text-primary">2. 节律风格档位</span>
            <span className="text-[0.7rem] xq-text-muted">自动推导用时分布与鼠标移动节奏</span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {styleOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => patchConfig({ style: opt.id })}
                className={`px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer ${
                  config.style === opt.id ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* 3. 开局库优先 + 4. 识别增强 */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <span className="text-xs font-medium xq-text-primary block">3. 开局库优先</span>
            <button
              type="button"
              onClick={() => patchConfig({ useOpeningBook: !config.useOpeningBook })}
              className={`w-full px-3 py-1.5 rounded-lg border text-xs flex items-center justify-between cursor-pointer ${
                config.useOpeningBook ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              <span>{config.useOpeningBook ? '已开启（本地库 → 云库 → 引擎）' : '已关闭（直连引擎）'}</span>
              <span className="font-mono-tabular text-[0.7rem]">
                {config.useOpeningBook ? 'ON' : 'OFF'}
              </span>
            </button>
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-medium xq-text-primary block">4. 识别增强</span>
            <div className="grid grid-cols-3 gap-1">
              {recOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => patchConfig({ recognition: opt.id })}
                  className={`px-2 py-1.5 rounded-lg border text-[0.75rem] font-medium cursor-pointer ${
                    config.recognition === opt.id ? 'xq-btn-option-active' : 'xq-btn-option'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* 折叠高级设置 */}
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
          <span>高级设置（时控 · 模型按需下载 · 开局库构建 · 方案与热键）</span>
        </button>

        {advancedOpen && (
          <div className="mt-3 space-y-4 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] p-3 text-xs">
            {/* 时控与热键 */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <label className="space-y-1">
                <span className="text-[0.7rem] xq-text-muted block">局时（秒）</span>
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
                <span className="text-[0.7rem] xq-text-muted block">步加秒</span>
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
                <span className="text-[0.7rem] xq-text-muted block">开局库最大手数</span>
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
                <span className="text-[0.7rem] xq-text-muted block">走棋手势</span>
                <ThemeSelect<MoveGesture>
                  value={config.advanced.moveGesture}
                  options={[
                    { value: 'click', label: '两点点击' },
                    { value: 'drag', label: '按住拖拽' },
                  ]}
                  onChange={(v) => patchAdvanced({ moveGesture: v })}
                  ariaLabel="走棋手势"
                  containerClassName="w-full"
                  triggerClassName="px-2 py-1 text-xs bg-[var(--xq-bg-surface)]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-[0.7rem] xq-text-muted block">全局急停热键</span>
                <input
                  type="text"
                  value={config.advanced.emergencyHotkey}
                  onChange={(e) => patchAdvanced({ emergencyHotkey: e.target.value })}
                  className="w-full px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] font-mono-tabular xq-text-primary"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[0.7rem] xq-text-muted block">模型清单镜像 URL（可选）</span>
                <input
                  type="text"
                  value={config.advanced.modelMirrorUrl ?? ''}
                  placeholder="https://xiangqix.com/models/manifest.json"
                  onChange={(e) =>
                    patchAdvanced({
                      modelMirrorUrl: e.target.value.trim() ? e.target.value.trim() : null,
                    })
                  }
                  className="w-full px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] xq-text-primary"
                />
              </label>
            </div>

            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.advanced.useCloudBook}
                  onChange={(e) => patchAdvanced({ useCloudBook: e.target.checked })}
                />
                <span>启用云库兜底 (800ms)</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.advanced.enablePonder}
                  onChange={(e) => patchAdvanced({ enablePonder: e.target.checked })}
                />
                <span>启用 Ponder 后台预测</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.advanced.restoreCursor}
                  onChange={(e) => patchAdvanced({ restoreCursor: e.target.checked })}
                />
                <span>走完复位指针</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.advanced.exportDatasetOptIn}
                  onChange={(e) => patchAdvanced({ exportDatasetOptIn: e.target.checked })}
                />
                <span>保存本机自动标注样本</span>
              </label>
            </div>

            {/* AI 识别模型按需下载 */}
            <div className="border-t xq-border pt-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-medium xq-text-primary flex items-center gap-1.5">
                  <HardDrive className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                  <span>识别模型（按需下载 · 签名校验 · 基础版零依赖）</span>
                </span>
                <button
                  type="button"
                  onClick={() => void onRefreshModels(true)}
                  className="px-2 py-0.5 rounded xq-btn-secondary text-[0.7rem] flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>拉取官方清单</span>
                </button>
              </div>
              {modelProgressMsg && (
                <div className="text-[0.75rem] text-[var(--xq-accent-gold)]">{modelProgressMsg}</div>
              )}
              <div className="space-y-1.5">
                {models.map((m) => (
                  <div
                    key={m.id}
                    className="p-2 rounded border xq-border bg-[var(--xq-bg-surface)] flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-medium xq-text-primary truncate">{m.name}</div>
                      <div className="text-[0.6875rem] xq-text-muted">
                        {(m.size / (1024 * 1024)).toFixed(1)} MB · {m.license} · {m.sourceNote}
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
                          <span>{busyAction === m.id ? '安装中…' : '下载安装'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* 本地开局库 & 方案 ZIP */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t xq-border pt-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-medium xq-text-primary">本地开局库 (.xqbook.sqlite)</span>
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
                    className="px-2 py-0.5 rounded xq-btn-secondary text-[0.7rem] flex items-center gap-1 cursor-pointer"
                  >
                    <FolderPlus className="w-3 h-3" />
                    <span>从 PGN 构建</span>
                  </button>
                </div>
                {books.length === 0 ? (
                  <div className="text-[0.7rem] xq-text-muted">暂无本地库，当前将查云库与引擎</div>
                ) : (
                  <div className="space-y-1">
                    {books.map((b) => (
                      <div key={b.path} className="text-[0.7rem] xq-text-secondary">
                        {b.name}（{b.entries} 项）
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-medium xq-text-primary">本机方案与模板</span>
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
                    className="px-2 py-0.5 rounded xq-btn-secondary text-[0.7rem] flex items-center gap-1 cursor-pointer"
                  >
                    <FileArchive className="w-3 h-3" />
                    <span>导入 ZIP</span>
                  </button>
                </div>
                {profiles.length === 0 ? (
                  <div className="text-[0.7rem] xq-text-muted">无历史方案，可在「校准与预览」采样保存</div>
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
