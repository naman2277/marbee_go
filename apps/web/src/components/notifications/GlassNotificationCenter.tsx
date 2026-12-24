import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Bell, Check, CheckCheck, Globe, Layers, Megaphone, ShieldCheck, Trash2, X, Zap } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/AuthContext';
import {
  fetchNotifications,
  markNotificationAsRead as markReadApi,
  markAllNotificationsAsRead as markAllReadApi,
  deleteNotification as deleteNotifApi,
  clearAllNotifications as clearNotifsApi,
  subscribeNotifications,
  type AppNotification,
} from '@/lib/notifications';

function formatTimeAgo(isoString: string): string {
  const diffMs = Date.now() - new Date(isoString).getTime();
  const mins = Math.floor(diffMs / (1000 * 60));
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

const CATEGORY_META = {
  web_push: { icon: Globe, label: 'Web Push' },
  campaign: { icon: Megaphone, label: 'Campaigns' },
  audience: { icon: Layers, label: 'Audiences' },
  security: { icon: ShieldCheck, label: 'Security' },
  system: { icon: Zap, label: 'System' },
};
type Category = keyof typeof CATEGORY_META;
const categoryOf = (n: AppNotification): Category => (n.category in CATEGORY_META ? n.category : 'system');

type Filter = 'all' | 'unread' | Category;

export function GlassNotificationCenter({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const { tenantId, environment, user } = useAuth();
  const userId = user?.id ?? null;
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<Filter>('all');
  const [confirmClear, setConfirmClear] = useState(false);

  const { data: notifications = [], isLoading, isError, refetch } = useQuery({
    queryKey: ['notifications', tenantId, environment, userId],
    queryFn: () => fetchNotifications(tenantId, environment, userId),
    enabled: Boolean(tenantId),
    refetchInterval: isOpen ? 30000 : false,
  });

  // Live INSERT stream — refresh the list the instant a notification lands
  useEffect(() => {
    if (!tenantId) return;
    const unsub = subscribeNotifications(tenantId, userId, () => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    });
    return unsub;
  }, [tenantId, userId, queryClient]);

  const markReadMutation = useMutation({
    mutationFn: (id: string) => markReadApi(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  });

  const markAllReadMutation = useMutation({
    mutationFn: () => markAllReadApi(tenantId, environment, userId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteNotifApi(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  });

  const clearAllMutation = useMutation({
    mutationFn: () => clearNotifsApi(tenantId, environment, userId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  });

  // Escape closes the question first, then the panel
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (confirmClear) setConfirmClear(false); else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, confirmClear, onClose]);
  useEffect(() => {
    if (isOpen) queryClient.invalidateQueries({ queryKey: ['notifications'] }); else setConfirmClear(false);
  }, [isOpen, queryClient]);

  const unreadCount = notifications.filter((n) => !n.read).length;
  const actionFailed = markReadMutation.isError || markAllReadMutation.isError || deleteMutation.isError || clearAllMutation.isError;

  // A tab per kind only when there is more than one kind to choose from
  const kinds = (Object.keys(CATEGORY_META) as Category[]).filter((c) => notifications.some((n) => categoryOf(n) === c));
  const tabs: { id: Filter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'unread', label: unreadCount ? `Unread (${unreadCount})` : 'Unread' },
    ...(kinds.length > 1 ? kinds.map((id) => ({ id, label: CATEGORY_META[id].label })) : []),
  ];
  const active: Filter = tabs.some((x) => x.id === filter) ? filter : 'all';
  const shown = notifications.filter((n) => active === 'all' || (active === 'unread' ? !n.read : categoryOf(n) === active));
  const today = new Date().toDateString();
  const isToday = (n: AppNotification) => new Date(n.timestamp).toDateString() === today;
  const groups = [
    { title: 'Today', items: shown.filter(isToday) },
    { title: 'Earlier', items: shown.filter((n) => !isToday(n)) },
  ].filter((g) => g.items.length > 0);

  const open = (n: AppNotification) => {
    if (!n.read) markReadMutation.mutate(n.id);
    if (n.actionUrl) { onClose(); navigate(n.actionUrl); }
  };

  if (!isOpen) return null;

  const iconButton = 'rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-brand-600';

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-end p-3 sm:p-4">
      <div className="fixed inset-0 bg-slate-900/20" onClick={onClose} />

      <div role="dialog" aria-modal="true" aria-label="Notifications" className="relative z-10 flex max-h-[85vh] w-full max-w-sm flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center gap-1 px-4 pt-3">
          <h3 className="flex-1 text-sm font-semibold text-slate-900">Notifications</h3>
          {unreadCount > 0 && (
            <button type="button" onClick={() => markAllReadMutation.mutate()} disabled={markAllReadMutation.isPending} className={iconButton} title="Mark all as read" aria-label="Mark all as read">
              <CheckCheck className="h-4 w-4" />
            </button>
          )}
          {notifications.length > 0 && (
            <button type="button" onClick={() => setConfirmClear(true)} className={iconButton} title="Delete all" aria-label="Delete all notifications">
              <Trash2 className="h-4 w-4" />
            </button>
          )}
          <button type="button" autoFocus onClick={onClose} className={iconButton} title="Close" aria-label="Close notifications">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex gap-4 overflow-x-auto overflow-y-hidden border-b border-slate-200 px-4 no-scrollbar">
          {tabs.map((x) => (
            <button key={x.id} type="button" aria-pressed={active === x.id} onClick={() => setFilter(x.id)}
              className={cn('whitespace-nowrap border-b-2 py-2 text-xs font-medium transition', active === x.id ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800')}>
              {x.label}
            </button>
          ))}
        </div>

        {confirmClear && (
          <div role="alert" className="border-b border-slate-200 bg-slate-50 px-4 py-3">
            <p className="text-xs text-slate-700">Delete all notifications? Alerts shared with your team are deleted for them too.</p>
            <div className="mt-2 flex gap-2">
              <button type="button" onClick={() => { setConfirmClear(false); clearAllMutation.mutate(); }} className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">Delete all</button>
              <button type="button" onClick={() => setConfirmClear(false)} className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
            </div>
          </div>
        )}
        {actionFailed && <p role="alert" className="border-b border-slate-200 px-4 py-2 text-xs text-red-600">That did not work. Please try again.</p>}

        <div className="flex-1 overflow-y-auto">
          {isLoading ? (
            <p className="py-12 text-center text-xs text-slate-500">Loading…</p>
          ) : isError && notifications.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              <p>Notifications could not be loaded.</p>
              <button type="button" onClick={() => refetch()} className="mt-2 font-semibold text-brand-700 hover:underline">Try again</button>
            </div>
          ) : shown.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <Bell className="mx-auto h-6 w-6 text-slate-300" />
              <p className="mt-2 text-sm font-medium text-slate-700">{active === 'unread' ? 'You are all caught up' : 'No notifications yet'}</p>
            </div>
          ) : groups.map((g) => (
            <section key={g.title}>
              <h4 className="px-4 pb-1 pt-3 text-[11px] font-medium text-slate-400">{g.title}</h4>
              <ul>
                {g.items.map((n) => {
                  const Icon = CATEGORY_META[categoryOf(n)].icon;
                  return (
                    <li key={n.id} className="group relative hover:bg-slate-50">
                      <button type="button" onClick={() => open(n)} className="flex w-full items-start gap-3 px-4 py-2.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600">
                        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500" title={CATEGORY_META[categoryOf(n)].label}><Icon className="h-3.5 w-3.5" /></span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-baseline gap-2">
                            <span className={cn('min-w-0 flex-1 truncate text-xs', n.read ? 'font-medium text-slate-600' : 'font-semibold text-slate-900')}>{n.title}</span>
                            <span className="shrink-0 text-[11px] text-slate-400 group-focus-within:invisible group-hover:invisible pointer-coarse:invisible">{formatTimeAgo(n.timestamp)}</span>
                          </span>
                          <span className="mt-0.5 line-clamp-2 break-words text-xs text-slate-500">{n.message}</span>
                          {n.actionUrl && <span className="mt-1 block text-xs font-medium text-brand-700 group-hover:underline">{n.actionLabel || 'View'}</span>}
                        </span>
                        <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', !n.read && 'bg-brand-600')}>{!n.read && <span className="sr-only">Unread</span>}</span>
                      </button>
                      <span className="absolute right-8 top-1.5 flex rounded-lg bg-slate-50 opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
                        {!n.read && <button type="button" onClick={() => markReadMutation.mutate(n.id)} className={cn(iconButton, 'p-1')} title="Mark as read" aria-label={`Mark as read: ${n.title}`}><Check className="h-3.5 w-3.5" /></button>}
                        <button type="button" onClick={() => deleteMutation.mutate(n.id)} className={cn(iconButton, 'p-1')} title="Delete" aria-label={`Delete: ${n.title}`}><Trash2 className="h-3.5 w-3.5" /></button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
