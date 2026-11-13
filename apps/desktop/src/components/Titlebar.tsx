import React from 'react';
import {
  BookOpen,
  Command,
  Eye,
  FileCode2,
  Link2,
  Moon,
  SlidersHorizontal,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ActiveModalId, AppTheme, WorkspaceMode } from '../types/xiangqi';

interface TitlebarProps {
  workspace: WorkspaceMode;
  appTheme: AppTheme;
  soundEnabled: boolean;
  isConnected?: boolean;
  libraryCount?: number;
  onChangeWorkspace: (ws: WorkspaceMode) => void;
  onOpenModal: (modal: ActiveModalId) => void;
  onToggleSound: () => void;
  onToggleTheme: () => void;
}

export const Titlebar: React.FC<TitlebarProps> = React.memo(({
  workspace,
  appTheme,
  soundEnabled,
  isConnected = false,
  libraryCount = 0,
  onChangeWorkspace,
  onOpenModal,
  onToggleSound,
  onToggleTheme,
}) => {
  const navItems: { id: WorkspaceMode; label: string }[] = [
    { id: 'study', label: '复盘分析' },
    { id: 'opening', label: '开局研习' },
    { id: 'challenge', label: '残局题库' },
    { id: 'play', label: '人机对弈' },
    { id: 'setup', label: '摆子编辑' },
  ];

  const themeTooltip =
    appTheme === 'dark'
      ? '当前：深色夜案（点击切换至清朗浅色）'
      : appTheme === 'light'
      ? '当前：清朗浅色（点击切换至温润护眼）'
      : '当前：温润护眼（点击切换至深色夜案）';

  return (
    <header className="min-h-13 py-1.5 px-5 lg:px-6 border-b xq-surface flex items-center justify-between gap-4 xl:gap-8 select-none shrink-0 z-40">
      <a
        href="#study"
        onClick={(e) => {
          e.preventDefault();
          onChangeWorkspace('study');
        }}
        className="font-serif-sc font-bold text-base tracking-wide xq-text-primary whitespace-nowrap shrink-0 flex items-center gap-2.5"
      >
        <span className="w-6 h-6 rounded-md bg-[var(--xq-eval-red)] inline-flex items-center justify-center text-[#F6F1E7] text-xs font-bold shadow-xs">
          象
        </span>
        <span>象棋X</span>
      </a>

      <nav className="flex items-center gap-4 xl:gap-6 text-sm font-medium min-w-0">
        {navItems.map((item) => {
          const isActive = workspace === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChangeWorkspace(item.id)}
              className={`py-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
                isActive
                  ? 'border-[var(--xq-accent-gold)] text-[var(--xq-accent-gold)] font-semibold'
                  : 'border-transparent xq-text-secondary hover:text-[var(--xq-text-primary)]'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => onOpenModal('fen-pgn')}
          title="导入或导出 FEN / PGN 棋谱与图片识别局面"
          className="px-3 py-1.5 rounded-md xq-btn-secondary text-[0.8125rem] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <FileCode2 className="w-3.5 h-3.5 opacity-80" />
          <span>导入 / 导出</span>
        </button>

        <button
          type="button"
          onClick={() => onOpenModal('library')}
          title="浏览已保存的棋谱"
          className="px-3 py-1.5 rounded-md xq-btn-secondary text-[0.8125rem] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <BookOpen className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
          <span>棋谱库</span>
          <span className="font-mono-tabular text-xs xq-text-muted">({libraryCount})</span>
        </button>

        <button
          type="button"
          onClick={() => onOpenModal('connect')}
          title="连线外部象棋平台同步至复盘分析"
          className={`px-3 py-1.5 rounded-md text-[0.8125rem] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
            isConnected ? 'xq-btn-engine-on' : 'xq-btn-secondary'
          }`}
        >
          {isConnected ? (
            <span className="w-2 h-2 rounded-full bg-[#F4EFE2] animate-pulse" />
          ) : (
            <Link2 className="w-3.5 h-3.5 opacity-80" />
          )}
          <span>{isConnected ? '连线中' : '连线'}</span>
        </button>

        <span
          className="w-px h-4 bg-[var(--xq-border-subtle)] mx-0.5 shrink-0"
          aria-hidden="true"
        />

        <button
          type="button"
          onClick={() => onOpenModal('command-palette')}
          title="命令面板 (Ctrl/Cmd+K)"
          className="px-2.5 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Command className="w-3.5 h-3.5 opacity-80" />
          <span className="font-mono-tabular text-xs xq-text-secondary">⌘K</span>
        </button>

        <button
          type="button"
          onClick={onToggleSound}
          title={soundEnabled ? '落子音效：开启（点击静音）' : '落子音效：已静音（点击开启）'}
          className="p-1.5 rounded-md xq-btn-secondary cursor-pointer"
        >
          {soundEnabled ? (
            <Volume2 className="w-4 h-4 text-[var(--xq-accent-gold)]" />
          ) : (
            <VolumeX className="w-4 h-4 xq-text-muted" />
          )}
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          title={themeTooltip}
          aria-label={themeTooltip}
          className="p-1.5 rounded-md xq-btn-secondary cursor-pointer"
        >
          {appTheme === 'dark' ? (
            <Moon className="w-4 h-4 text-[var(--xq-accent-gold)]" />
          ) : appTheme === 'light' ? (
            <Sun className="w-4 h-4 text-[var(--xq-accent-gold)]" />
          ) : (
            <Eye className="w-4 h-4 text-[var(--xq-accent-jade)]" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onOpenModal('settings')}
          title="外观、引擎与关于设置"
          className="p-1.5 rounded-md xq-btn-secondary cursor-pointer"
        >
          <SlidersHorizontal className="w-4 h-4 opacity-85" />
        </button>
      </div>
    </header>
  );
});
