import React, { useEffect, useState } from 'react';
import {
  Bell,
  CheckCheck,
  Crown,
  ExternalLink,
  Loader2,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { openExternalUrl } from '../../appBridge';
import {
  cloudMessagesDelete,
  cloudMessagesList,
  cloudMessagesMarkRead,
  isCloudDesktopRuntime,
  type CloudInboxMessage,
  type CloudMessageCategory,
} from '../../cloudBridge';

export interface InboxModalProps {
  cloudSignedIn?: boolean;
  onClose: () => void;
  onOpenAccount: () => void;
  onUnreadCountChange?: (count: number) => void;
}

const CATEGORY_META: Record<CloudMessageCategory, { label: string; cls: string }> = {
  membership: {
    label: '会员',
    cls: 'bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)]',
  },
  promo: {
    label: '优惠',
    cls: 'bg-rose-500/15 text-rose-400',
  },
  content: {
    label: '谱库',
    cls: 'bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]',
  },
  system: {
    label: '系统',
    cls: 'bg-white/10 xq-text-secondary',
  },
};

function formatMsgTime(ms: number): string {
  try {
    return new Date(ms).toLocaleString('zh-CN', {
      hour12: false,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export const InboxModal: React.FC<InboxModalProps> = ({
  cloudSignedIn = false,
  onClose,
  onOpenAccount,
  onUnreadCountChange,
}) => {
  const [messages, setMessages] = useState<CloudInboxMessage[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadInbox = async () => {
    if (!cloudSignedIn || !isCloudDesktopRuntime()) return;
    setLoading(true);
    setError(null);
    try {
      const res = await cloudMessagesList(40);
      setMessages(res.messages);
      setUnreadCount(res.unreadCount);
      onUnreadCountChange?.(res.unreadCount);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadInbox();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cloudSignedIn]);

  const handleMarkOneRead = async (msg: CloudInboxMessage) => {
    if (msg.read) return;
    setMessages((prev) =>
      prev.map((m) => (m.id === msg.id && m.source === msg.source ? { ...m, read: true } : m)),
    );
    const nextUnread = Math.max(0, unreadCount - 1);
    setUnreadCount(nextUnread);
    onUnreadCountChange?.(nextUnread);
    try {
      const res = await cloudMessagesMarkRead({
        items: [{ id: msg.id, source: msg.source }],
      });
      setUnreadCount(res.unreadCount);
      onUnreadCountChange?.(res.unreadCount);
    } catch {
      // Non-fatal
    }
  };

  const handleMarkAllRead = async () => {
    if (unreadCount === 0) return;
    setMessages((prev) => prev.map((m) => ({ ...m, read: true })));
    setUnreadCount(0);
    onUnreadCountChange?.(0);
    try {
      const res = await cloudMessagesMarkRead({ all: true });
      setUnreadCount(res.unreadCount);
      onUnreadCountChange?.(res.unreadCount);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleDelete = async (msg: CloudInboxMessage) => {
    setMessages((prev) => prev.filter((m) => !(m.id === msg.id && m.source === msg.source)));
    if (!msg.read) {
      const nextUnread = Math.max(0, unreadCount - 1);
      setUnreadCount(nextUnread);
      onUnreadCountChange?.(nextUnread);
    }
    try {
      await cloudMessagesDelete(msg.source, msg.id);
    } catch {
      // Non-fatal
    }
  };

  const visibleMessages = filter === 'unread' ? messages.filter((m) => !m.read) : messages;

  return (
    <div className="flex flex-col max-h-[82vh]">
      <header className="px-5 py-3.5 border-b xq-border flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <Bell className="w-4 h-4 text-[var(--xq-accent-gold)]" />
          <h2 className="text-sm font-semibold xq-text-primary">消息中心</h2>
          {unreadCount > 0 && (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)]">
              {unreadCount} 条未读
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-md xq-btn-secondary cursor-pointer"
          aria-label="关闭"
        >
          <X className="w-4 h-4" />
        </button>
      </header>

      <div className="p-4 space-y-3 overflow-y-auto xq-scrollbar">
        {!cloudSignedIn ? (
          <div className="py-10 text-center space-y-3">
            <div className="text-xs xq-text-secondary">
              登录后即可接收会员通知、到期提醒、版本公告与双端同步动态。
            </div>
            <button
              type="button"
              onClick={onOpenAccount}
              className="px-4 py-1.5 rounded-md xq-btn-primary text-xs cursor-pointer"
            >
              前往登录
            </button>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => setFilter('all')}
                  className={`px-2.5 py-1 rounded-md border cursor-pointer ${
                    filter === 'all' ? 'xq-btn-option-active' : 'xq-btn-option'
                  }`}
                >
                  全部 ({messages.length})
                </button>
                <button
                  type="button"
                  onClick={() => setFilter('unread')}
                  className={`px-2.5 py-1 rounded-md border cursor-pointer ${
                    filter === 'unread' ? 'xq-btn-option-active' : 'xq-btn-option'
                  }`}
                >
                  未读 ({unreadCount})
                </button>
              </div>
              <div className="flex items-center gap-2">
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleMarkAllRead()}
                    className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    <span>全部已读</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void loadInbox()}
                  className="p-1.5 rounded-md xq-btn-secondary cursor-pointer disabled:opacity-50"
                  title="刷新消息"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {error && (
              <div className="p-2.5 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-400">
                {error}
              </div>
            )}

            {loading && messages.length === 0 ? (
              <div className="py-12 text-center text-xs xq-text-muted flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>正在加载消息…</span>
              </div>
            ) : visibleMessages.length === 0 ? (
              <div className="py-12 text-center text-xs xq-text-muted">
                {filter === 'unread' ? '暂无未读消息' : '暂无站内信通知'}
              </div>
            ) : (
              <div className="space-y-2.5">
                {visibleMessages.map((msg) => {
                  const cat = CATEGORY_META[msg.category] ?? CATEGORY_META.system;
                  return (
                    <div
                      key={`${msg.source}:${msg.id}`}
                      onClick={() => void handleMarkOneRead(msg)}
                      className={`p-3.5 rounded-xl border transition-colors ${
                        msg.read
                          ? 'xq-border xq-elevated opacity-85'
                          : 'border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/5'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {!msg.read && (
                            <span
                              className="w-2 h-2 rounded-full bg-[var(--xq-accent-gold)] shrink-0"
                              aria-label="未读"
                            />
                          )}
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 ${cat.cls}`}>
                            {cat.label}
                          </span>
                          <span className="text-xs font-semibold xq-text-primary truncate">
                            {msg.title}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-[10.5px] xq-text-muted font-mono">
                            {formatMsgTime(msg.createdAt)}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDelete(msg);
                            }}
                            className="p-1 rounded xq-text-muted hover:text-red-400 cursor-pointer"
                            title="删除"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="mt-1.5 text-xs xq-text-secondary leading-relaxed whitespace-pre-wrap">
                        {msg.body}
                      </div>

                      {msg.actionType !== 'none' && (
                        <div className="mt-2.5 flex items-center gap-2">
                          {msg.actionType === 'open_url' && msg.actionTarget ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleMarkOneRead(msg);
                                void openExternalUrl(msg.actionTarget!);
                              }}
                              className="px-3 py-1 rounded-md xq-btn-secondary text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                            >
                              <ExternalLink className="w-3 h-3" />
                              <span>{msg.actionLabel || '查看详情'}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleMarkOneRead(msg);
                                onOpenAccount();
                              }}
                              className="px-3 py-1 rounded-md xq-btn-primary text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                            >
                              <Crown className="w-3 h-3" />
                              <span>{msg.actionLabel || '前往查看'}</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
