import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  BookOpen,
  Check,
  CircleHelp,
  Columns3,
  Eye,
  Moon,
  Settings,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { ActiveModalId, AppTheme, WorkspaceMode } from '../types/xiangqi';

interface ActivityRailProps {
  workspace: WorkspaceMode;
  activeModal?: ActiveModalId;
  appTheme: AppTheme;
  soundEnabled: boolean;
  libraryCount: number;
  hasUpdate?: boolean;
  latestVersion?: string | null;
  wideThreeCol?: boolean;
  onToggleWideThreeCol?: () => void;
  onOpenModal: (modal: ActiveModalId) => void;
  onToggleSound: () => void;
  onChangeTheme: (theme: AppTheme) => void;
}

const THEME_OPTIONS: { id: AppTheme; label: string; desc: string }[] = [
  { id: 'dark', label: '深色夜案', desc: '低眩光暗墨底色' },
  { id: 'light', label: '清朗浅色', desc: '柔和素纸高对比' },
  { id: 'eyecare', label: '温润护眼', desc: '低蓝光暖羊皮纸' },
];

export const ActivityRail: React.FC<ActivityRailProps> = React.memo(({
  workspace,
  activeModal = null,
  appTheme,
  soundEnabled,
  libraryCount,
  hasUpdate = false,
  latestVersion = null,
  wideThreeCol = false,
  onToggleWideThreeCol,
  onOpenModal,
  onToggleSound,
  onChangeTheme,
}) => {
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const themeAnchorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!themeMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (themeAnchorRef.current && !themeAnchorRef.current.contains(e.target as Node)) {
        setThemeMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setThemeMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [themeMenuOpen]);

  return (
    <aside
      aria-label="左侧快捷工具轨"
      className="w-12 h-full border-r xq-surface flex flex-col items-center justify-between py-2.5 shrink-0 select-none z-30"
    >
      {/* 上半区：高频资源与宽屏布局 */}
      <div className="flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={() => onOpenModal('library')}
          title={`棋谱库（共 ${libraryCount} 局）· 浏览经典名局、古谱与自存复盘`}
          aria-label="棋谱库"
          className={`relative w-9 h-9 rounded-lg flex items-center justify-center cursor-pointer ${
            activeModal === 'library' ? 'xq-btn-option-active' : 'xq-btn-ghost'
          }`}
        >
          {activeModal === 'library' && (
            <span className="absolute -left-1.5 top-2 bottom-2 w-0.5 rounded-r bg-[var(--xq-accent-gold)]" aria-hidden="true" />
          )}
          <BookOpen className="w-[18px] h-[18px] text-[var(--xq-accent-gold)]" />
          {libraryCount > 0 && (
            <span
              className="absolute -bottom-0.5 right-0 px-1 rounded-sm bg-[var(--xq-bg-elevated)] border xq-border font-mono-tabular text-xs leading-none scale-75 origin-bottom-right xq-text-muted"
              aria-hidden="true"
            >
              {libraryCount > 99 ? '99+' : libraryCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => onOpenModal('fen-pgn')}
          title="导入 / 导出 FEN · PGN · XQF 棋谱或图片识别局面"
          aria-label="导入或导出棋谱"
          className={`relative w-9 h-9 rounded-lg flex items-center justify-center cursor-pointer ${
            activeModal === 'fen-pgn' ? 'xq-btn-option-active' : 'xq-btn-ghost'
          }`}
        >
          {activeModal === 'fen-pgn' && (
            <span className="absolute -left-1.5 top-2 bottom-2 w-0.5 rounded-r bg-[var(--xq-accent-gold)]" aria-hidden="true" />
          )}
          <ArrowLeftRight className="w-[18px] h-[18px]" />
        </button>

        {workspace === 'study' && onToggleWideThreeCol && (
          <button
            type="button"
            onClick={onToggleWideThreeCol}
            title={
              wideThreeCol
                ? '退出宽屏三栏研究模式（收起左侧定式/参考栏）'
                : '开启宽屏三栏研究模式（左侧定式参考 · 中间棋盘 · 右侧分析与棋谱，建议 ≥1440px 屏幕）'
            }
            aria-label="切换宽屏三栏模式"
            aria-pressed={wideThreeCol}
            className={`hidden min-[1440px]:flex w-9 h-9 rounded-lg items-center justify-center cursor-pointer ${
              wideThreeCol ? 'xq-btn-option-active' : 'xq-btn-ghost'
            }`}
          >
            <Columns3 className="w-[18px] h-[18px]" />
          </button>
        )}
      </div>

      {/* 下半区：系统偏好与帮助设置 */}
      <div className="flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={onToggleSound}
          title={soundEnabled ? '落子音效：开启（点击静音）' : '落子音效：已静音（点击开启）'}
          aria-label={soundEnabled ? '关闭落子音效' : '开启落子音效'}
          className="w-9 h-9 rounded-lg xq-btn-ghost flex items-center justify-center cursor-pointer"
        >
          {soundEnabled ? (
            <Volume2 className="w-[18px] h-[18px] text-[var(--xq-accent-gold)]" />
          ) : (
            <VolumeX className="w-[18px] h-[18px] xq-text-muted" />
          )}
        </button>

        {/* 三态主题直选 Popover（替代不可预测的盲点循环） */}
        <div ref={themeAnchorRef} className="relative">
          <button
            type="button"
            onClick={() => setThemeMenuOpen((o) => !o)}
            title="选择界面配色主题（深色夜案 / 清朗浅色 / 温润护眼）"
            aria-label="选择界面配色主题"
            aria-expanded={themeMenuOpen}
            className={`w-9 h-9 rounded-lg flex items-center justify-center cursor-pointer ${
              themeMenuOpen ? 'xq-btn-option-active' : 'xq-btn-ghost'
            }`}
          >
            {appTheme === 'dark' ? (
              <Moon className="w-[18px] h-[18px] text-[var(--xq-accent-gold)]" />
            ) : appTheme === 'light' ? (
              <Sun className="w-[18px] h-[18px] text-[var(--xq-accent-gold)]" />
            ) : (
              <Eye className="w-[18px] h-[18px] text-[var(--xq-accent-jade)]" />
            )}
          </button>

          {themeMenuOpen && (
            <div
              role="menu"
              aria-label="界面配色主题"
              className="absolute left-12 bottom-0 w-48 p-1.5 rounded-xl border xq-border-strong bg-[var(--xq-bg-elevated)] shadow-xl z-50 space-y-0.5"
            >
              <div className="px-2 py-1 text-xs font-semibold xq-text-muted">界面主题</div>
              {THEME_OPTIONS.map((opt) => {
                const active = appTheme === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    onClick={() => {
                      onChangeTheme(opt.id);
                      setThemeMenuOpen(false);
                    }}
                    className={`w-full px-2 py-1.5 rounded-lg text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                      active
                        ? 'bg-[var(--xq-btn-option-active-bg)] text-[var(--xq-btn-option-active-text)]'
                        : 'hover:bg-[var(--xq-bg-hover)] xq-text-primary'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold leading-tight">{opt.label}</div>
                      <div className="text-xs xq-text-muted leading-tight mt-0.5">{opt.desc}</div>
                    </div>
                    {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => onOpenModal('help')}
          title="帮助与用户手册 (F1 / ?)"
          aria-label="帮助与用户手册"
          className={`relative w-9 h-9 rounded-lg flex items-center justify-center cursor-pointer ${
            activeModal === 'help' ? 'xq-btn-option-active' : 'xq-btn-ghost'
          }`}
        >
          {activeModal === 'help' && (
            <span className="absolute -left-1.5 top-2 bottom-2 w-0.5 rounded-r bg-[var(--xq-accent-gold)]" aria-hidden="true" />
          )}
          <CircleHelp className="w-[18px] h-[18px]" />
        </button>

        <button
          type="button"
          onClick={() => onOpenModal('settings')}
          title={
            hasUpdate && latestVersion
              ? `外观、引擎与关于设置（发现新版本 ${/^[vV]/.test(latestVersion) ? latestVersion : `v${latestVersion}`}）`
              : '外观、引擎与关于设置'
          }
          aria-label="设置"
          className={`relative w-9 h-9 rounded-lg flex items-center justify-center cursor-pointer ${
            activeModal === 'settings' ? 'xq-btn-option-active' : 'xq-btn-ghost'
          }`}
        >
          {activeModal === 'settings' && (
            <span className="absolute -left-1.5 top-2 bottom-2 w-0.5 rounded-r bg-[var(--xq-accent-gold)]" aria-hidden="true" />
          )}
          <Settings className="w-[18px] h-[18px]" />
          {hasUpdate && (
            <span
              className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[var(--xq-accent-gold)] ring-2 ring-[var(--xq-bg-surface)]"
              aria-hidden="true"
            />
          )}
        </button>
      </div>
    </aside>
  );
});
