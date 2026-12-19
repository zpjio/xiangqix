import React from 'react';
import {
  Bell,
  Cloud,
  Link2,
  RefreshCw,
  Search,
  User,
} from 'lucide-react';
import {
  ActiveModalId,
  WorkspaceMode,
} from '../types/xiangqi';

interface TitlebarProps {
  workspace: WorkspaceMode;
  isConnected?: boolean;
  linkTone?: 'idle' | 'observe' | 'autoplay' | 'paused';
  unreadConnectCount?: number;
  cloudSignedIn?: boolean;
  cloudSyncing?: boolean;
  cloudNickname?: string;
  cloudEmailBound?: boolean;
  cloudMaskedEmail?: string | null;
  unreadInboxCount?: number;
  onChangeWorkspace: (ws: WorkspaceMode) => void;
  onOpenModal: (modal: ActiveModalId) => void;
}

export const Titlebar: React.FC<TitlebarProps> = React.memo(({
  workspace,
  isConnected = false,
  linkTone = 'idle',
  unreadConnectCount = 0,
  cloudSignedIn = false,
  cloudSyncing = false,
  cloudNickname,
  cloudEmailBound = false,
  cloudMaskedEmail,
  unreadInboxCount = 0,
  onChangeWorkspace,
  onOpenModal,
}) => {
  const navItems: { id: WorkspaceMode; label: string }[] = [
    { id: 'study', label: '拆棋复盘' },
    { id: 'play', label: '实战对弈' },
    { id: 'setup', label: '局面编辑' },
  ];

  const avatarInitial = cloudNickname
    ? Array.from(cloudNickname.trim())[0]?.toUpperCase() || ''
    : '';

  return (
    <header className="h-10 px-3 border-b xq-surface flex items-center justify-between flex-nowrap gap-3 select-none shrink-0 z-40">
      {/* Zone 1: 品牌印记 + 三大工作空间分段控制器 */}
      <div className="flex items-center gap-3 shrink-0 min-w-0">
        <a
          href="#study"
          onClick={(e) => {
            e.preventDefault();
            onChangeWorkspace('study');
          }}
          className="font-serif-sc font-bold text-sm tracking-wide xq-text-primary whitespace-nowrap shrink-0 flex items-center gap-2"
        >
          <img src="/xq-logo.svg" alt="象棋X" className="w-6 h-6 shrink-0" draggable={false} />
          <span>象棋X</span>
        </a>

        <nav
          aria-label="桌面工作空间"
          className="flex items-center p-0.5 rounded-lg bg-[var(--xq-bg-canvas)] border xq-border shrink-0"
        >
          {navItems.map((item) => {
            const isActive = workspace === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangeWorkspace(item.id)}
                className={`px-2.5 py-0.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-[var(--xq-bg-elevated)] text-[var(--xq-accent-gold)] font-semibold shadow-2xs'
                    : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Zone 2: 全局命令搜索框（Linear / Raycast 规范） */}
      <button
        type="button"
        onClick={() => onOpenModal('command-palette')}
        title="打开全局命令面板 (Ctrl/Cmd+K)"
        className="hidden sm:flex flex-1 max-w-xs h-7 px-2.5 rounded-md bg-[var(--xq-bg-canvas)]/80 hover:bg-[var(--xq-bg-hover)] border xq-border items-center justify-between gap-2 text-xs xq-text-muted transition-colors cursor-pointer min-w-0"
      >
        <span className="flex items-center gap-1.5 min-w-0 truncate">
          <Search className="w-3.5 h-3.5 shrink-0 opacity-75" />
          <span className="truncate">命令、棋谱或快捷操作…</span>
        </span>
        <kbd className="font-mono-tabular text-xs px-1 rounded bg-[var(--xq-bg-surface)] border xq-border xq-text-secondary shrink-0">
          {typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)
            ? '⌘K'
            : 'Ctrl K'}
        </kbd>
      </button>

      {/* Zone 3: 高频实时会话状态胶囊与账号 */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => onOpenModal('link')}
          title="连线外部象棋窗口或全屏同步至拆棋复盘"
          className={`h-7 px-2.5 rounded-md text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
            !isConnected
              ? 'xq-btn-secondary'
              : linkTone === 'paused'
                ? 'xq-btn-option-active'
                : linkTone === 'autoplay'
                  ? 'xq-btn-danger font-semibold'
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
                : linkTone === 'autoplay'
                  ? '自动走棋中'
                  : unreadConnectCount > 0
                    ? `观棋同步 (${unreadConnectCount})`
                    : '观棋同步'
              : '连线'}
          </span>
        </button>

        {cloudSignedIn && (
          <button
            type="button"
            onClick={() => onOpenModal('inbox')}
            title={unreadInboxCount > 0 ? `消息中心（${unreadInboxCount} 条未读）` : '消息中心'}
            aria-label="消息中心"
            className="relative w-7 h-7 rounded-md xq-btn-ghost flex items-center justify-center shrink-0 cursor-pointer"
          >
            <Bell className="w-4 h-4 opacity-85" />
            {unreadInboxCount > 0 && (
              <span
                className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-1 rounded-full bg-[var(--xq-accent-gold)] text-black text-xs font-bold flex items-center justify-center leading-none scale-75 origin-top-right"
                aria-hidden="true"
              >
                {unreadInboxCount > 9 ? '9+' : unreadInboxCount}
              </span>
            )}
          </button>
        )}

        <button
          type="button"
          onClick={() => onOpenModal('account')}
          aria-label={cloudSignedIn ? '个人中心与云同步' : '登录与云同步'}
          title={
            cloudSignedIn
              ? cloudEmailBound
                ? `账号与云同步：${cloudNickname || '已登录'} · ${cloudMaskedEmail ? `已绑定邮箱 ${cloudMaskedEmail}` : '邮箱已绑定'}${cloudSyncing ? '（同步中…）' : ''}`
                : `账号与云同步：${cloudNickname || '已登录'} · 建议绑定邮箱，方便换设备找回棋谱${cloudSyncing ? '（同步中…）' : ''}`
              : '登录并跨端同步棋谱（可选）'
          }
          className="relative h-7 px-2 rounded-md xq-btn-ghost flex items-center gap-1.5 text-xs shrink-0 cursor-pointer"
        >
          {cloudSignedIn ? (
            <span className="relative inline-flex items-center justify-center w-5 h-5 rounded-full bg-[var(--xq-accent-gold)]/18 border border-[var(--xq-accent-gold)]/45 text-[var(--xq-accent-gold)] font-semibold text-[11px] leading-none shrink-0">
              {avatarInitial ? (
                <span aria-hidden="true">{avatarInitial}</span>
              ) : (
                <User className="w-3 h-3" aria-hidden="true" />
              )}
              <span
                className={`absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full ring-2 ring-[var(--xq-bg-surface)] ${
                  cloudSyncing
                    ? 'bg-[var(--xq-accent-jade)] animate-pulse'
                    : cloudEmailBound
                      ? 'bg-[var(--xq-accent-jade)]'
                      : 'bg-[var(--xq-accent-amber)]'
                }`}
                aria-hidden="true"
              />
            </span>
          ) : cloudSyncing ? (
            <RefreshCw className="w-3.5 h-3.5 text-[var(--xq-accent-jade)] animate-spin shrink-0" />
          ) : (
            <Cloud className="w-4 h-4 opacity-80 shrink-0" />
          )}
          {cloudSignedIn && cloudNickname && (
            <span className="hidden md:inline max-w-[6rem] truncate xq-text-secondary">
              {cloudNickname}
            </span>
          )}
          {cloudSignedIn && cloudSyncing && (
            <RefreshCw
              className="w-3 h-3 text-[var(--xq-accent-jade)] animate-spin shrink-0"
              aria-hidden="true"
            />
          )}
        </button>
      </div>
    </header>
  );
});
