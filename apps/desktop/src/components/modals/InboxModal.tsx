import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Cloud,
  Crown,
  ExternalLink,
  Inbox,
  Loader2,
  Monitor,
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
  onOpenHandoffPgn?: (pgn: string, title?: string, targetPly?: number) => Promise<boolean> | boolean;
  onUnreadCountChange?: (count: number) => void;
}

const HANDOFF_PGN_PREFIX = 'xiangqix://handoff/pgn/';

interface DecodedHandoffTarget {
  pgn: string;
  ply?: number;
}

function decodeDesktopHandoffTarget(target: string): DecodedHandoffTarget | null {
  if (!target.startsWith(HANDOFF_PGN_PREFIX)) return null;
  const rest = target.slice(HANDOFF_PGN_PREFIX.length).trim();
  if (!rest) return null;
  const qIdx = rest.indexOf('?');
  const raw = (qIdx >= 0 ? rest.slice(0, qIdx) : rest).trim();
  if (!raw) return null;
  let ply: number | undefined;
  if (qIdx >= 0) {
    const params = new URLSearchParams(rest.slice(qIdx + 1));
    const rawPly = params.get('ply');
    if (rawPly !== null && rawPly.trim() !== '') {
      const parsedPly = Number(rawPly);
      if (Number.isInteger(parsedPly) && parsedPly >= 0) {
        ply = parsedPly;
      }
    }
  }
  try {
    const padded = raw.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (raw.length % 4)) % 4);
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    const text = new TextDecoder('utf-8').decode(bytes).trim();
    return text ? { pgn: text, ply } : null;
  } catch {
    return null;
  }
}

const INBOX_PAGE_LIMIT = 40;
const COLLAPSE_CHAR_THRESHOLD = 140;
const COLLAPSE_LINE_THRESHOLD = 3;

const CATEGORY_ORDER: CloudMessageCategory[] = ['membership', 'promo', 'content', 'system'];

const CATEGORY_META: Record<CloudMessageCategory, { label: string; cls: string }> = {
  membership: {
    label: '会员',
    cls: 'bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)]',
  },
  promo: {
    label: '优惠',
    cls: 'bg-[var(--xq-accent-crimson)]/15 text-[var(--xq-accent-crimson)]',
  },
  content: {
    label: '谱库',
    cls: 'bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]',
  },
  system: {
    label: '系统',
    cls: 'bg-[var(--xq-bg-hover)] xq-text-secondary',
  },
};

function messageKey(msg: Pick<CloudInboxMessage, 'source' | 'id'>): string {
  return `${msg.source}:${msg.id}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatFullMsgTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatMsgTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';

  const now = new Date();
  const diffMs = now.getTime() - ms;
  if (diffMs >= 0 && diffMs < 60_000) return '刚刚';
  if (diffMs >= 60_000 && diffMs < 3_600_000) {
    return `${Math.floor(diffMs / 60_000)} 分钟前`;
  }

  const timePart = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;

  if (ms >= startOfToday) return `今天 ${timePart}`;
  if (ms >= startOfYesterday) return `昨天 ${timePart}`;
  if (d.getFullYear() === now.getFullYear()) {
    return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${timePart}`;
  }
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function isLongMessageBody(body: string): boolean {
  if (body.length > COLLAPSE_CHAR_THRESHOLD) return true;
  return body.split('\n').length > COLLAPSE_LINE_THRESHOLD;
}

export const InboxModal: React.FC<InboxModalProps> = ({
  cloudSignedIn = false,
  onClose,
  onOpenAccount,
  onOpenHandoffPgn,
  onUnreadCountChange,
}) => {
  const [messages, setMessages] = useState<CloudInboxMessage[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | CloudMessageCategory>('all');
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [deletingKeys, setDeletingKeys] = useState<Record<string, boolean>>({});
  const [markingAll, setMarkingAll] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const desktopRuntime = isCloudDesktopRuntime();
  const mountedRef = useRef(true);
  const loadRequestIdRef = useRef(0);
  const unreadCountRef = useRef(0);
  const messagesRef = useRef<CloudInboxMessage[]>([]);
  const inFlightReadKeysRef = useRef<Set<string>>(new Set());
  const inFlightDeleteKeysRef = useRef<Set<string>>(new Set());
  const onUnreadCountChangeRef = useRef(onUnreadCountChange);

  useEffect(() => {
    onUnreadCountChangeRef.current = onUnreadCountChange;
  }, [onUnreadCountChange]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const syncUnreadCount = useCallback((next: number) => {
    const normalized = Math.max(0, next);
    unreadCountRef.current = normalized;
    setUnreadCount(normalized);
    onUnreadCountChangeRef.current?.(normalized);
  }, []);

  const loadInbox = useCallback(async () => {
    if (!cloudSignedIn || !desktopRuntime) return;
    const reqId = ++loadRequestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await cloudMessagesList(INBOX_PAGE_LIMIT);
      if (!mountedRef.current || reqId !== loadRequestIdRef.current) return;
      messagesRef.current = res.messages;
      setMessages(res.messages);
      syncUnreadCount(res.unreadCount);
    } catch (e) {
      if (!mountedRef.current || reqId !== loadRequestIdRef.current) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mountedRef.current && reqId === loadRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, [cloudSignedIn, desktopRuntime, syncUnreadCount]);

  useEffect(() => {
    if (!cloudSignedIn) {
      setMessages([]);
      setError(null);
      setCategoryFilter('all');
      setFilter('all');
      syncUnreadCount(0);
      return;
    }
    void loadInbox();
  }, [cloudSignedIn, loadInbox, syncUnreadCount]);

  const handleMarkOneRead = useCallback(
    async (msg: CloudInboxMessage) => {
      if (msg.read) return;
      const key = messageKey(msg);
      if (inFlightReadKeysRef.current.has(key)) return;
      inFlightReadKeysRef.current.add(key);

      setError(null);
      setMessages((prev) =>
        prev.map((m) => (m.id === msg.id && m.source === msg.source ? { ...m, read: true } : m)),
      );
      syncUnreadCount(unreadCountRef.current - 1);

      try {
        const res = await cloudMessagesMarkRead({
          items: [{ id: msg.id, source: msg.source }],
        });
        if (!mountedRef.current) return;
        syncUnreadCount(res.unreadCount);
      } catch (e) {
        if (!mountedRef.current) return;
        setMessages((prev) =>
          prev.map((m) => (m.id === msg.id && m.source === msg.source ? { ...m, read: false } : m)),
        );
        syncUnreadCount(unreadCountRef.current + 1);
        setError(e instanceof Error ? e.message : `标记已读失败：${String(e)}`);
      } finally {
        inFlightReadKeysRef.current.delete(key);
      }
    },
    [syncUnreadCount],
  );

  const handleMarkAllRead = useCallback(async () => {
    if (unreadCountRef.current === 0 || markingAll) return;
    const prevMessages = messagesRef.current;
    const prevUnread = unreadCountRef.current;

    setMarkingAll(true);
    setError(null);
    setMessages((prev) => prev.map((m) => ({ ...m, read: true })));
    syncUnreadCount(0);

    try {
      const res = await cloudMessagesMarkRead({ all: true });
      if (!mountedRef.current) return;
      syncUnreadCount(res.unreadCount);
    } catch (e) {
      if (!mountedRef.current) return;
      messagesRef.current = prevMessages;
      setMessages(prevMessages);
      syncUnreadCount(prevUnread);
      setError(e instanceof Error ? e.message : `全部已读失败：${String(e)}`);
    } finally {
      if (mountedRef.current) {
        setMarkingAll(false);
      }
    }
  }, [markingAll, syncUnreadCount]);

  const handleDelete = useCallback(
    async (msg: CloudInboxMessage) => {
      const key = messageKey(msg);
      if (inFlightDeleteKeysRef.current.has(key)) return;
      inFlightDeleteKeysRef.current.add(key);
      setDeletingKeys((prev) => ({ ...prev, [key]: true }));
      setError(null);

      const prevMessages = messagesRef.current;
      const targetIndex = prevMessages.findIndex(
        (m) => m.id === msg.id && m.source === msg.source,
      );
      const removedItem = targetIndex >= 0 ? prevMessages[targetIndex] : msg;
      const wasUnread = !removedItem.read;

      setMessages((prev) => prev.filter((m) => !(m.id === msg.id && m.source === msg.source)));
      if (wasUnread) {
        syncUnreadCount(unreadCountRef.current - 1);
      }

      try {
        await cloudMessagesDelete(msg.source, msg.id);
      } catch (e) {
        if (!mountedRef.current) return;
        setMessages((prev) => {
          if (prev.some((m) => m.id === removedItem.id && m.source === removedItem.source)) {
            return prev;
          }
          const next = [...prev];
          const insertAt =
            targetIndex >= 0 ? Math.min(targetIndex, next.length) : next.length;
          next.splice(insertAt, 0, removedItem);
          return next;
        });
        if (wasUnread) {
          syncUnreadCount(unreadCountRef.current + 1);
        }
        setError(e instanceof Error ? e.message : `删除消息失败：${String(e)}`);
      } finally {
        inFlightDeleteKeysRef.current.delete(key);
        if (mountedRef.current) {
          setDeletingKeys((prev) => {
            if (!prev[key]) return prev;
            const next = { ...prev };
            delete next[key];
            return next;
          });
        }
      }
    },
    [syncUnreadCount],
  );

  const availableCategories = useMemo(() => {
    const present = new Set<CloudMessageCategory>();
    for (const m of messages) {
      if (m.category in CATEGORY_META) {
        present.add(m.category);
      }
    }
    return CATEGORY_ORDER.filter((cat) => present.has(cat));
  }, [messages]);

  const effectiveCategoryFilter: 'all' | CloudMessageCategory =
    categoryFilter !== 'all' && availableCategories.includes(categoryFilter)
      ? categoryFilter
      : 'all';

  const visibleMessages = useMemo(() => {
    return messages.filter((m) => {
      if (filter === 'unread' && m.read) return false;
      if (effectiveCategoryFilter !== 'all' && m.category !== effectiveCategoryFilter) {
        return false;
      }
      return true;
    });
  }, [messages, filter, effectiveCategoryFilter]);

  const handleCardClick = (msg: CloudInboxMessage) => {
    if (msg.read) return;
    const selection = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
    if (selection && selection.trim().length > 0) return;
    void handleMarkOneRead(msg);
  };

  const toggleExpand = (msg: CloudInboxMessage, e: React.MouseEvent) => {
    e.stopPropagation();
    const key = messageKey(msg);
    const nextExpanded = !expandedKeys[key];
    setExpandedKeys((prev) => ({ ...prev, [key]: nextExpanded }));
    if (nextExpanded && !msg.read) {
      void handleMarkOneRead(msg);
    }
  };

  const renderActionButton = (msg: CloudInboxMessage) => {
    if (msg.actionType === 'none') return null;

    if (msg.actionType === 'open_url') {
      const target = msg.actionTarget?.trim();
      if (!target) return null;
      const handoff = decodeDesktopHandoffTarget(target);
      if (handoff && onOpenHandoffPgn) {
        return (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void handleMarkOneRead(msg);
              void Promise.resolve(onOpenHandoffPgn(handoff.pgn, msg.title, handoff.ply)).then((ok) => {
                if (ok) onClose();
              });
            }}
            className="px-3 py-1 rounded-md xq-btn-primary text-xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Monitor className="w-3 h-3" />
            <span>{msg.actionLabel || '立即打开续拆'}</span>
          </button>
        );
      }
      if (handoff) return null;
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void handleMarkOneRead(msg);
            void openExternalUrl(target);
          }}
          className="px-3 py-1 rounded-md xq-btn-secondary text-xs font-medium flex items-center gap-1 cursor-pointer"
        >
          <ExternalLink className="w-3 h-3" />
          <span>{msg.actionLabel || '查看详情'}</span>
        </button>
      );
    }

    if (msg.actionType === 'open_sync') {
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void handleMarkOneRead(msg);
            onOpenAccount();
          }}
          className="px-3 py-1 rounded-md xq-btn-secondary text-xs font-medium flex items-center gap-1 cursor-pointer"
        >
          <Cloud className="w-3 h-3 text-[var(--xq-accent-azure)]" />
          <span>{msg.actionLabel || '查看云同步'}</span>
        </button>
      );
    }

    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void handleMarkOneRead(msg);
          onOpenAccount();
        }}
        className="px-3 py-1 rounded-md xq-btn-primary text-xs font-medium flex items-center gap-1 cursor-pointer"
      >
        <Crown className="w-3 h-3" />
        <span>{msg.actionLabel || '查看会员'}</span>
      </button>
    );
  };

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <header className="px-5 py-3.5 border-b xq-border flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <Bell className="w-4 h-4 text-[var(--xq-accent-gold)]" />
          <h2 className="text-sm font-semibold xq-text-primary">消息中心</h2>
          {unreadCount > 0 && (
            <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)]">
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

      {cloudSignedIn && desktopRuntime && (
        <div className="px-4 py-2.5 border-b xq-border shrink-0 space-y-2">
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
            <div className="flex items-center gap-1.5">
              {unreadCount > 0 && (
                <button
                  type="button"
                  disabled={markingAll}
                  onClick={() => void handleMarkAllRead()}
                  className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  {markingAll ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCheck className="w-3.5 h-3.5" />
                  )}
                  <span>全部已读</span>
                </button>
              )}
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadInbox()}
                className="p-1.5 rounded-md xq-btn-secondary cursor-pointer disabled:opacity-50"
                title="刷新消息"
                aria-label="刷新消息"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {availableCategories.length >= 2 && (
            <div className="flex items-center gap-1.5 flex-wrap text-xs">
              <button
                type="button"
                onClick={() => setCategoryFilter('all')}
                className={`px-2 py-0.5 rounded-full border cursor-pointer transition-colors ${
                  effectiveCategoryFilter === 'all' ? 'xq-btn-option-active' : 'xq-btn-option'
                }`}
              >
                全部分类
              </button>
              {availableCategories.map((catKey) => {
                const meta = CATEGORY_META[catKey];
                const active = effectiveCategoryFilter === catKey;
                return (
                  <button
                    key={catKey}
                    type="button"
                    onClick={() => setCategoryFilter(catKey)}
                    className={`px-2 py-0.5 rounded-full border cursor-pointer transition-colors ${
                      active ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    {meta.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div className="flex-1 min-h-0 p-4 space-y-2.5 overflow-y-auto xq-scrollbar">
        {!cloudSignedIn ? (
          <div className="py-10 text-center space-y-3 flex flex-col items-center">
            <div className="w-10 h-10 rounded-full bg-[var(--xq-accent-gold)]/12 text-[var(--xq-accent-gold)] flex items-center justify-center">
              <Bell className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <div className="text-sm font-medium xq-text-primary">登录账号，接收重要通知</div>
              <div className="text-xs xq-text-secondary">
                登录后即可查看会员提醒、版本公告、谱库上新与双端同步动态。
              </div>
            </div>
            <button
              type="button"
              onClick={onOpenAccount}
              className="px-4 py-1.5 rounded-md xq-btn-primary text-xs font-medium cursor-pointer"
            >
              前往登录
            </button>
          </div>
        ) : !desktopRuntime ? (
          <div className="py-12 text-center space-y-2 flex flex-col items-center">
            <div className="w-10 h-10 rounded-full bg-[var(--xq-bg-hover)] xq-text-muted flex items-center justify-center">
              <Inbox className="w-5 h-5" />
            </div>
            <div className="text-xs xq-text-muted">
              当前为浏览器预览环境，站内信仅在桌面客户端中可用。
            </div>
          </div>
        ) : (
          <>
            {error && (
              <div className="p-2.5 rounded-lg border border-[var(--xq-accent-crimson)]/35 bg-[var(--xq-accent-crimson)]/10 text-xs text-[var(--xq-accent-crimson)]">
                {error}
              </div>
            )}

            {loading && messages.length === 0 ? (
              <div className="py-12 text-center text-xs xq-text-muted flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>正在加载消息…</span>
              </div>
            ) : visibleMessages.length === 0 ? (
              <div className="py-12 text-center space-y-2 flex flex-col items-center">
                <div className="w-10 h-10 rounded-full bg-[var(--xq-bg-hover)] xq-text-muted flex items-center justify-center">
                  {filter === 'unread' ? (
                    <CheckCheck className="w-5 h-5 text-[var(--xq-accent-jade)]" />
                  ) : (
                    <Inbox className="w-5 h-5" />
                  )}
                </div>
                <div className="text-xs xq-text-muted">
                  {filter === 'unread'
                    ? '已读完所有未读消息'
                    : effectiveCategoryFilter !== 'all'
                      ? '该分类下暂无消息'
                      : '暂无站内信通知'}
                </div>
              </div>
            ) : (
              <>
                <div className="space-y-2.5">
                  {visibleMessages.map((msg) => {
                    const key = messageKey(msg);
                    const cat = CATEGORY_META[msg.category] ?? CATEGORY_META.system;
                    const longBody = isLongMessageBody(msg.body);
                    const expanded = Boolean(expandedKeys[key]);
                    const isDeleting = Boolean(deletingKeys[key]);
                    const actionNode = renderActionButton(msg);

                    return (
                      <div
                        key={key}
                        onClick={() => handleCardClick(msg)}
                        title={msg.read ? undefined : '点击标记为已读'}
                        className={`p-3.5 rounded-xl border transition-colors ${
                          msg.read
                            ? 'xq-border xq-elevated opacity-85'
                            : 'border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/5 hover:border-[var(--xq-accent-gold)]/70 cursor-pointer'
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
                            <span
                              className={`px-1.5 py-0.5 rounded text-xs font-medium shrink-0 ${cat.cls}`}
                            >
                              {cat.label}
                            </span>
                            <span className="text-xs font-semibold xq-text-primary truncate">
                              {msg.title}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span
                              className="text-xs xq-text-muted font-mono"
                              title={formatFullMsgTime(msg.createdAt)}
                            >
                              {formatMsgTime(msg.createdAt)}
                            </span>
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleDelete(msg);
                              }}
                              className="p-1 rounded xq-text-muted hover:text-[var(--xq-accent-crimson)] hover:bg-[var(--xq-accent-crimson)]/10 transition-colors cursor-pointer disabled:opacity-40"
                              title="删除"
                              aria-label="删除消息"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div
                          className={`mt-1.5 text-xs xq-text-secondary leading-relaxed whitespace-pre-wrap ${
                            longBody && !expanded ? 'line-clamp-3' : ''
                          }`}
                        >
                          {msg.body}
                        </div>

                        {(longBody || actionNode) && (
                          <div className="mt-2.5 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">{actionNode}</div>
                            {longBody && (
                              <button
                                type="button"
                                onClick={(e) => toggleExpand(msg, e)}
                                className="text-xs xq-text-muted hover:xq-text-primary flex items-center gap-0.5 cursor-pointer"
                              >
                                {expanded ? (
                                  <>
                                    <span>收起</span>
                                    <ChevronUp className="w-3.5 h-3.5" />
                                  </>
                                ) : (
                                  <>
                                    <span>展开全文</span>
                                    <ChevronDown className="w-3.5 h-3.5" />
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {messages.length >= INBOX_PAGE_LIMIT && (
                  <div className="pt-1 text-center text-xs xq-text-muted">
                    仅显示最近 {INBOX_PAGE_LIMIT} 条通知
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
};
