import React from 'react';
import {
  Bell,
  BookOpen,
  CircleHelp,
  Cloud,
  Command,
  Eye,
  FileCode2,
  Link2,
  Moon,
  RefreshCw,
  Settings,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  ActiveModalId,
  AppTheme,
  WorkspaceMode,
} from '../types/xiangqi';

interface TitlebarProps {
  workspace: WorkspaceMode;
  appTheme: AppTheme;
  soundEnabled: boolean;
  isConnected?: boolean;
  linkTone?: 'idle' | 'observe' | 'autoplay' | 'paused';
  unreadConnectCount?: number;
  libraryCount?: number;
  cloudSignedIn?: boolean;
  cloudSyncing?: boolean;
  cloudNickname?: string;
  cloudEmailBound?: boolean;
  cloudMaskedEmail?: string | null;
  unreadInboxCount?: number;
  hasUpdate?: boolean;
  latestVersion?: string | null;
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
  linkTone = 'idle',
  unreadConnectCount = 0,
  libraryCount = 0,
  cloudSignedIn = false,
  cloudSyncing = false,
  cloudNickname,
  cloudEmailBound = false,
  cloudMaskedEmail,
  unreadInboxCount = 0,
  hasUpdate = false,
  latestVersion = null,
  onChangeWorkspace,
  onOpenModal,
  onToggleSound,
  onToggleTheme,
}) => {
  const navItems: { id: WorkspaceMode; label: string }[] = [
    { id: 'study', label: '拆棋复盘' },
    { id: 'play', label: '实战对弈' },
    { id: 'setup', label: '局面编辑' },
  ];

  const themeTooltip =
    appTheme === 'dark'
      ? '当前：深色夜案（点击切换至清朗浅色）'
      : appTheme === 'light'
      ? '当前：清朗浅色（点击切换至温润护眼）'
      : '当前：温润护眼（点击切换至深色夜案）';

  return (
    <header className="min-h-12 py-1.5 px-3 lg:px-5 border-b xq-surface flex items-center justify-between flex-wrap gap-x-3 gap-y-1.5 select-none shrink-0 z-40">
      {/* Zone 1: 品牌印记 */}
      <div className="flex items-center shrink-0 pr-3 lg:pr-4 border-r border-[var(--xq-border-subtle)]">
        <a
          href="#study"
          onClick={(e) => {
            e.preventDefault();
            onChangeWorkspace('study');
          }}
          className="font-serif-sc font-bold text-base tracking-wide xq-text-primary whitespace-nowrap shrink-0 flex items-center gap-2.5"
        >
          <img src="/xq-logo.svg" alt="象棋X" className="w-8 h-8 shrink-0" draggable={false} />
          <span>象棋X</span>
        </a>
      </div>

      {/* Zone 2: 三大桌面工作空间导航（禁止挤压折叠或与右侧按钮重叠） */}
      <nav className="flex items-center gap-3.5 lg:gap-5 text-sm font-medium shrink-0">
        {navItems.map((item) => {
          const isActive = workspace === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChangeWorkspace(item.id)}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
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

      {/* Zone 3: 桌面右侧资源弹窗、可选云同步与系统工具 */}
      <div className="flex items-center gap-1 lg:gap-1.5 flex-wrap justify-end min-w-0">
        <button
          type="button"
          onClick={() => onOpenModal('fen-pgn')}
          title="导入或导出 FEN / PGN / XQF 棋谱与图片识别局面"
          className="px-2 lg:px-2.5 py-1 rounded-md xq-btn-secondary text-[0.8125rem] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <FileCode2 className="w-3.5 h-3.5 opacity-80 shrink-0" />
          <span>导入 / 导出</span>
        </button>

        <button
          type="button"
          onClick={() => onOpenModal('library')}
          title="浏览经典名局、古谱、残局排局、开局定式与自存复盘棋谱"
          className="px-2 lg:px-2.5 py-1 rounded-md xq-btn-secondary text-[0.8125rem] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <BookOpen className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
          <span>棋谱库</span>
          <span className="font-mono-tabular text-xs xq-text-muted">({libraryCount})</span>
        </button>

        <button
          type="button"
          onClick={() => onOpenModal('link')}
          title="连线外部象棋窗口或全屏同步至拆棋复盘"
          className={`px-2 lg:px-2.5 py-1 rounded-md text-[0.8125rem] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
            !isConnected
              ? 'xq-btn-secondary'
              : linkTone === 'paused'
                ? 'xq-btn-option-active'
                : linkTone === 'autoplay'
                  ? 'xq-btn-secondary border-[var(--xq-accent-crimson)]/45 text-[var(--xq-accent-crimson)]'
                  : 'xq-btn-engine-on'
          }`}
        >
          {isConnected ? (
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                linkTone === 'paused'
                  ? 'bg-[var(--xq-accent-amber)]'
                  : linkTone === 'autoplay'
                    ? 'bg-[var(--xq-accent-crimson)] animate-pulse'
                    : 'bg-[#F4EFE2] animate-pulse'
              }`}
            />
          ) : (
            <Link2 className="w-3.5 h-3.5 opacity-80 shrink-0" />
          )}
          <span>
            {isConnected
              ? linkTone === 'paused'
                ? unreadConnectCount > 0
                  ? `连线暂停 (${unreadConnectCount})`
                  : '连线暂停'
                : unreadConnectCount > 0
                  ? `连线中 (${unreadConnectCount})`
                  : '连线中'
              : '连线'}
          </span>
        </button>

        <span
          className="w-px h-4 bg-[var(--xq-border-subtle)] mx-0.5 shrink-0"
          aria-hidden="true"
        />

        <button
          type="button"
          onClick={() => onOpenModal('command-palette')}
          title="命令面板 (Ctrl/Cmd+K)"
          className="px-2 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Command className="w-3.5 h-3.5 opacity-80 shrink-0" />
          <span className="font-mono-tabular text-xs xq-text-secondary">⌘K</span>
        </button>

        <button
          type="button"
          onClick={onToggleSound}
          title={soundEnabled ? '落子音效：开启（点击静音）' : '落子音效：已静音（点击开启）'}
          className="p-1.5 rounded-md xq-btn-secondary shrink-0 cursor-pointer"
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
          className="p-1.5 rounded-md xq-btn-secondary shrink-0 cursor-pointer"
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
          onClick={() => onOpenModal('account')}
          title={
            cloudSignedIn
              ? cloudEmailBound
                ? `账号与云同步：${cloudNickname || '已登录'} · ${cloudMaskedEmail ? `已绑定邮箱 ${cloudMaskedEmail}` : '邮箱已绑定'}${cloudSyncing ? '（同步中…）' : ''}`
                : `账号与云同步：${cloudNickname || '已登录'} · 建议绑定邮箱，方便换设备找回棋谱${cloudSyncing ? '（同步中…）' : ''}`
              : '登录并跨端同步棋谱（可选）'
          }
          className="relative p-1.5 rounded-md xq-btn-secondary shrink-0 cursor-pointer"
        >
          {cloudSyncing ? (
            <RefreshCw className="w-4 h-4 text-[var(--xq-accent-jade)] animate-spin" />
          ) : (
            <Cloud
              className={`w-4 h-4 ${
                cloudSignedIn
                  ? cloudEmailBound
                    ? 'text-[var(--xq-accent-jade)]'
                    : 'text-[var(--xq-accent-amber)]'
                  : 'opacity-80'
              }`}
            />
          )}
          {cloudSignedIn && !cloudSyncing && (
            <span
              className={`absolute top-1 right-1 w-2 h-2 rounded-full ring-1 ring-[var(--xq-bg-canvas)] ${
                cloudEmailBound ? 'bg-[var(--xq-accent-jade)]' : 'bg-[var(--xq-accent-amber)]'
              }`}
              aria-hidden="true"
            />
          )}
        </button>

        {cloudSignedIn && (
          <button
            type="button"
            onClick={() => onOpenModal('inbox')}
            title={unreadInboxCount > 0 ? `消息中心（${unreadInboxCount} 条未读）` : '消息中心'}
            aria-label="消息中心"
            className="relative p-1.5 rounded-md xq-btn-secondary shrink-0 cursor-pointer"
          >
            <Bell className="w-4 h-4 opacity-85" />
            {unreadInboxCount > 0 && (
              <span
                className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-1 rounded-full bg-[var(--xq-accent-gold)] text-black text-[9px] font-bold flex items-center justify-center leading-none"
                aria-hidden="true"
              >
                {unreadInboxCount > 9 ? '9+' : unreadInboxCount}
              </span>
            )}
          </button>
        )}

        <button
          type="button"
          onClick={() => onOpenModal('help')}
          title="帮助与用户手册 (F1 / ?)"
          aria-label="帮助与用户手册"
          className="p-1.5 rounded-md xq-btn-secondary shrink-0 cursor-pointer"
        >
          <CircleHelp className="w-4 h-4 opacity-85" />
        </button>

        <button
          type="button"
          onClick={() => onOpenModal('settings')}
          title={
            hasUpdate && latestVersion
              ? `外观、引擎与关于设置（发现新版本 ${/^[vV]/.test(latestVersion) ? latestVersion : `v${latestVersion}`}）`
              : '外观、引擎与关于设置'
          }
          className="relative p-1.5 rounded-md xq-btn-secondary shrink-0 cursor-pointer"
        >
          <Settings className="w-4 h-4 opacity-85" />
          {hasUpdate && (
            <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-[var(--xq-accent-gold)]" />
          )}
        </button>
      </div>
    </header>
  );
});
