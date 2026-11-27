import { useMemo, useState, useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  BarChart3,
  Bell,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Monitor,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Tablet,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { Button, Card } from '@/components/ui';
import { useAuth } from '@/contexts/AuthContext';
import {
  fetchWebAnalyticsSites,
  createWebAnalyticsSite,
  deleteWebAnalyticsSite,
  verifySiteConnection,
  fetchWebAnalyticsEvents,
  WEB_ANALYTICS_EVENT_LIMIT,
  fetchWebPushSubscribers,
  deleteWebPushSubscriber,
  clearTestPushSubscribers,
  sendTestWebPushNotification,
  verifyRemoteWebPushDeployment,
  fetchBehavioralSessions,
  fetchFrictionSignals,
  purgeStaleFakeEvents,
} from '@/lib/web-analytics';
import { computeWebAnalyticsMetrics, filterWebEvents } from '@/lib/web-analytics-metrics';
import { WebAnalyticsOverview } from '@/components/analytics/WebAnalyticsOverview';
import { SessionIntelligenceTab } from '@/components/analytics/SessionIntelligenceTab';
import { DeveloperCopilotTab } from '@/components/analytics/DeveloperCopilotTab';
import type { WebAnalyticsSite, WebAnalyticsEvent } from '@/lib/web-analytics-types';

export function WebAnalyticsPage() {
  const { tenantId, environment } = useAuth();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<
    'dashboard' | 'sessions' | 'implementation' | 'settings'
  >('dashboard');
  const [selectedSiteId, setSelectedSiteId] = useState<string>('');
  const [registerModalOpen, setRegisterModalOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [isCheckingPushDeployment, setIsCheckingPushDeployment] = useState(false);
  const [pushDeploymentResult, setPushDeploymentResult] = useState<{
    configured: boolean;
    swReachable: boolean;
    liveSubscribersCount: number;
    message: string;
    checkedUrl: string;
    details?: string;
  } | null>(null);

  // Strict Hourly Auto-Refresh options only (1h, 3h, 6h, 24h, Off) - Default: 1 Hour
  const [savedAutoRefreshMs, setSavedAutoRefreshMs] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(`marbee_web_analytics_refresh_${tenantId}`);
      if (saved) return Number(saved);
    } catch {}
    return 1 * 60 * 60 * 1000;
  });
  const [autoRefreshMs, setAutoRefreshMs] = useState<number>(savedAutoRefreshMs);
  const [isManualRefreshing, setIsManualRefreshing] = useState(false);

  // Editable Site Settings (for dirty tracking)
  const [siteAllowedOrigins, setSiteAllowedOrigins] = useState<string>('');
  const [savedSiteAllowedOrigins, setSavedSiteAllowedOrigins] = useState<string>('');
  const [anonymizeIp, setAnonymizeIp] = useState<boolean>(true);
  const [savedAnonymizeIp, setSavedAnonymizeIp] = useState<boolean>(true);
  const [respectDnt, setRespectDnt] = useState<boolean>(false);
  const [savedRespectDnt, setSavedRespectDnt] = useState<boolean>(false);
  const [autoPageviews, setAutoPageviews] = useState<boolean>(true);
  const [savedAutoPageviews, setSavedAutoPageviews] = useState<boolean>(true);
  const [webPushEnabled, setWebPushEnabled] = useState<boolean>(false);
  const [savedWebPushEnabled, setSavedWebPushEnabled] = useState<boolean>(false);

  // Web Push Live Test State
  const [isSubscribingPush, setIsSubscribingPush] = useState(false);
  const [isSendingTestPush, setIsSendingTestPush] = useState<string | null>(null);
  const [testPushMsg, setTestPushMsg] = useState<string | null>(null);

  // Date Range Filtering
  type DatePreset = 'today' | 'yesterday' | '7d' | '30d' | '90d' | 'custom';
  const [datePreset, setDatePreset] = useState<DatePreset>('7d');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');

  // Dashboard Filters
  const [filterDevice, setFilterDevice] = useState('');
  const [filterBrowser, setFilterBrowser] = useState('');
  const [filterSource, setFilterSource] = useState('');

  const dateRange = useMemo(() => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (datePreset === 'today') return { from: today, to: now };
    if (datePreset === 'yesterday') {
      const y = new Date(today); y.setDate(y.getDate() - 1);
      const ye = new Date(today); ye.setMilliseconds(-1);
      return { from: y, to: ye };
    }
    if (datePreset === '7d') { const f = new Date(today); f.setDate(f.getDate() - 7); return { from: f, to: now }; }
    if (datePreset === '30d') { const f = new Date(today); f.setDate(f.getDate() - 30); return { from: f, to: now }; }
    if (datePreset === '90d') { const f = new Date(today); f.setDate(f.getDate() - 90); return { from: f, to: now }; }
    if (datePreset === 'custom' && customFrom && customTo) {
      return { from: new Date(customFrom), to: new Date(customTo + 'T23:59:59') };
    }
    // default last 7d
    const f = new Date(today); f.setDate(f.getDate() - 7);
    return { from: f, to: now };
  }, [datePreset, customFrom, customTo]);


  const [newSiteName, setNewSiteName] = useState('');
  const [newSiteDomain, setNewSiteDomain] = useState('');
  const [allowedOriginsStr, setAllowedOriginsStr] = useState('');

  // Verifier State
  const [isVerifying, setIsVerifying] = useState(false);
  const [verificationResult, setVerificationResult] = useState<{
    verified: boolean;
    lastEvent?: WebAnalyticsEvent;
    receivedAt?: string;
    domain?: string;
    error?: string;
  } | null>(null);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3500);
  };

  const clearAllFilters = () => {
    setFilterDevice('');
    setFilterBrowser('');
    setFilterSource('');
  };

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    showToast(`Copied ${label} to clipboard`);
  };

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(id);
    showToast('Copied to clipboard');
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const { data: sites = [], isLoading: isSitesLoading, refetch: refetchSites } = useQuery({
    queryKey: ['web-analytics-sites', tenantId, environment],
    queryFn: () => fetchWebAnalyticsSites(tenantId, environment),
    enabled: Boolean(tenantId),
  });

  // Auto-select first site if none selected
  useEffect(() => {
    if (sites.length > 0 && !selectedSiteId) {
      setSelectedSiteId(sites[0].siteId);
    }
  }, [sites, selectedSiteId]);

  const currentSite = useMemo(() => {
    return sites.find((s) => s.siteId === selectedSiteId) || sites[0] || null;
  }, [sites, selectedSiteId]);

  // Sync site settings when currentSite changes
  useEffect(() => {
    if (currentSite) {
      const origStr = (currentSite.allowedOrigins || []).join(', ');
      setSiteAllowedOrigins(origStr);
      setSavedSiteAllowedOrigins(origStr);
      const anon = currentSite.settings?.anonymizeIp ?? true;
      setAnonymizeIp(anon);
      setSavedAnonymizeIp(anon);
      const dnt = currentSite.settings?.respectDoNotTrack ?? false;
      setRespectDnt(dnt);
      setSavedRespectDnt(dnt);
      const apv = currentSite.settings?.autoPageviews ?? true;
      setAutoPageviews(apv);
      setSavedAutoPageviews(apv);
      const wp = currentSite.settings?.webPushEnabled ?? false;
      setWebPushEnabled(wp);
      setSavedWebPushEnabled(wp);
    }
  }, [currentSite?.siteId]);

  // On mount, purge stale v1 events that contained hardcoded Bengaluru/India/Chrome fallbacks
  useEffect(() => {
    if (!currentSite) return;
    purgeStaleFakeEvents(currentSite.siteId);
  }, [currentSite?.siteId]);

  // Dirty State Checker (Has any setting changed?)
  const hasUnsavedChanges = useMemo(() => {
    const refreshChanged = autoRefreshMs !== savedAutoRefreshMs;
    const originsChanged = siteAllowedOrigins !== savedSiteAllowedOrigins;
    const anonChanged = anonymizeIp !== savedAnonymizeIp;
    const dntChanged = respectDnt !== savedRespectDnt;
    const apvChanged = autoPageviews !== savedAutoPageviews;
    const wpChanged = webPushEnabled !== savedWebPushEnabled;
    return refreshChanged || originsChanged || anonChanged || dntChanged || apvChanged || wpChanged;
  }, [
    autoRefreshMs,
    savedAutoRefreshMs,
    siteAllowedOrigins,
    savedSiteAllowedOrigins,
    anonymizeIp,
    savedAnonymizeIp,
    respectDnt,
    savedRespectDnt,
    autoPageviews,
    savedAutoPageviews,
    webPushEnabled,
    savedWebPushEnabled,
  ]);

  const handleSaveAllSettings = () => {
    try {
      localStorage.setItem(`marbee_web_analytics_refresh_${tenantId}`, String(autoRefreshMs));
      setSavedAutoRefreshMs(autoRefreshMs);
      setSavedSiteAllowedOrigins(siteAllowedOrigins);
      setSavedAnonymizeIp(anonymizeIp);
      setSavedRespectDnt(respectDnt);
      setSavedAutoPageviews(autoPageviews);
      setSavedWebPushEnabled(webPushEnabled);

      // Persist to site storage if current site exists
      if (currentSite) {
        try {
          const key = `marbee_web_analytics_sites_v1_${tenantId}_${environment}`;
          const raw = localStorage.getItem(key);
          if (raw) {
            const list: WebAnalyticsSite[] = JSON.parse(raw);
            const originsList = siteAllowedOrigins
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);
            const updated = list.map((s) =>
              s.siteId === currentSite.siteId
                ? {
                    ...s,
                    allowedOrigins: originsList.length > 0 ? originsList : s.allowedOrigins,
                    settings: {
                      ...s.settings,
                      anonymizeIp,
                      respectDoNotTrack: respectDnt,
                      autoPageviews,
                      webPushEnabled,
                    },
                    updatedAt: new Date().toISOString(),
                  }
                : s
            );
            localStorage.setItem(key, JSON.stringify(updated));
            void queryClient.invalidateQueries({ queryKey: ['web-analytics-sites', tenantId, environment] });
            refetchSites();
          }
        } catch {}
      }

      showToast('All web settings saved');
    } catch {}
  };

  const handleCancelChanges = () => {
    setAutoRefreshMs(savedAutoRefreshMs);
    setSiteAllowedOrigins(savedSiteAllowedOrigins);
    setAnonymizeIp(savedAnonymizeIp);
    setRespectDnt(savedRespectDnt);
    setAutoPageviews(savedAutoPageviews);
    setWebPushEnabled(savedWebPushEnabled);
    showToast('Changes discarded');
  };

  // Web Push Subscribers Query (Auto-syncs every 3s)
  const { data: subscribers = [], refetch: refetchSubscribers } = useQuery({
    queryKey: ['web-push-subscribers', tenantId, environment, currentSite?.siteId],
    queryFn: () => fetchWebPushSubscribers(tenantId, environment, currentSite?.siteId),
    enabled: Boolean(tenantId),
    refetchInterval: 3000,
  });

  const handleVerifyRemotePush = async () => {
    if (!currentSite) return;
    setIsCheckingPushDeployment(true);
    setPushDeploymentResult(null);
    try {
      const result = await verifyRemoteWebPushDeployment(tenantId, environment, currentSite.domain, currentSite.siteId);
      setPushDeploymentResult(result);
      if (result.configured) {
        showToast(result.message);
      } else {
        showToast('Web Push is not yet active on live site');
      }
    } catch {
      setPushDeploymentResult({
        configured: false,
        swReachable: false,
        liveSubscribersCount: 0,
        checkedUrl: `https://${currentSite.domain.replace(/^https?:\/\//, '')}/sw.js`,
        message: 'Could not connect to remote website. Please check website domain and CORS settings.',
      });
    } finally {
      setIsCheckingPushDeployment(false);
    }
  };

  const handleTestWebPushDevice = async (_optinPage = '/') => {
    if (!currentSite) return;
    setIsSubscribingPush(true);
    setTestPushMsg(null);
    try {
      if (!('Notification' in window)) {
        showToast('Push notifications not supported in this browser');
        setTestPushMsg('Push notifications are not supported in this browser.');
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        showToast('Notification permission denied by browser');
        setTestPushMsg('Notification permission was not granted.');
        return;
      }

      // D-022: a real token for THIS browser (Firebase web config of the default provider),
      // registered in the subscriber table, then a real FCM send from the server.
      const { fetchWebPushRuntimeConfig } = await import('@/lib/web-push-config');
      const { runPushTestWithWelcome } = await import('@/lib/web-push-sdk');
      const runtime = await fetchWebPushRuntimeConfig(tenantId, environment);
      if (!runtime) {
        const msg = 'Web Push is not configured: add the Firebase web config + VAPID key in Settings → Channels → Web Push.';
        showToast(msg);
        setTestPushMsg(msg);
        return;
      }
      const result = await runPushTestWithWelcome(runtime);
      showToast(result.message);
      setTestPushMsg(result.sent ? `✓ ${result.message}` : `Not delivered: ${result.message}`);
      void queryClient.invalidateQueries({ queryKey: ['web-push-subscribers', tenantId, environment, currentSite?.siteId] });
      refetchSubscribers();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Web push registration failed';
      showToast(msg);
      setTestPushMsg(`Error: ${msg}`);
    } finally {
      setIsSubscribingPush(false);
    }
  };

  const handleSimulateVisitorOptin = async (pagePath: string) => {
    // D-022: fake subscribers are no longer written to the real table (they were targeted
    // like real devices). Subscribe for real: open the site, or use Test Web Push here.
    showToast(`Simulation is off — open ${pagePath} on your site and allow notifications to add a real subscriber.`);
  };

  const handleClearTestTokens = async () => {
    try {
      await clearTestPushSubscribers(tenantId, environment);
      void queryClient.invalidateQueries({ queryKey: ['web-push-subscribers', tenantId, environment, currentSite?.siteId] });
      await refetchSubscribers();
      showToast('Cleared all test tokens. Only real device tokens remain.');
    } catch {
      showToast('Failed to clear test tokens');
    }
  };

  const handleSendDirectTestPush = async (token?: string) => {
    setIsSendingTestPush(token || 'all');
    try {
      const res = await sendTestWebPushNotification({
        title: '🚀 Marbee Campaign Web Push Test',
        body: `Campaign test blast delivered to token ${token ? token.substring(0, 14) + '…' : 'all active subscribers'} at ${new Date().toLocaleTimeString()}.`,
        clickUrl: window.location.href,
        tenantId,
        environment,
        fcmToken: token,
      });
      showToast(res.message);
      if (res.autoDeactivated) {
        void queryClient.invalidateQueries({ queryKey: ['web-push-subscribers', tenantId, environment, currentSite?.siteId] });
        refetchSubscribers();
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Push test failed');
    } finally {
      setIsSendingTestPush(null);
    }
  };

  const handleDeleteSubscriberToken = async (id: string, token?: string) => {
    try {
      await deleteWebPushSubscriber(tenantId, environment, id, token);
      showToast('Subscriber token removed');
      void queryClient.invalidateQueries({ queryKey: ['web-push-subscribers', tenantId, environment, currentSite?.siteId] });
      refetchSubscribers();
    } catch {
      showToast('Failed to delete subscriber token');
    }
  };

  const { data: eventWindow, refetch: refetchMetrics, dataUpdatedAt, error: metricsError, isLoading: isMetricsLoading } = useQuery({
    queryKey: ['web-analytics-events', tenantId, environment, currentSite?.siteId, dateRange.from.toISOString(), dateRange.to.toISOString()],
    // Ranges that end "now" are re-read up to the moment of each (auto-)refresh.
    queryFn: () => {
      if (!currentSite) return null;
      const live = datePreset !== 'yesterday' && datePreset !== 'custom';
      return fetchWebAnalyticsEvents(tenantId, environment, currentSite.siteId, live ? { from: dateRange.from, to: new Date() } : dateRange);
    },
    enabled: Boolean(currentSite?.siteId),
    refetchInterval: savedAutoRefreshMs > 0 ? savedAutoRefreshMs : false,
    staleTime: 5000,
  });

  // All numbers come from the events of the selected range (definitions: lib/web-analytics-metrics.ts).
  const metrics = useMemo(
    () => (eventWindow ? computeWebAnalyticsMetrics(eventWindow.events, eventWindow.range, eventWindow.activeVisitorsNow) : null),
    [eventWindow],
  );

  // Device / browser / source filters select whole sessions; every number is recomputed, never scaled.
  const filteredMetrics = useMemo(() => {
    if (!eventWindow) return null;
    if (!filterDevice && !filterBrowser && !filterSource) return metrics;
    const events = filterWebEvents(eventWindow.events, { device: filterDevice, browser: filterBrowser, source: filterSource });
    return computeWebAnalyticsMetrics(events, eventWindow.range, eventWindow.activeVisitorsNow);
  }, [eventWindow, metrics, filterDevice, filterBrowser, filterSource]);

  // Behavioral Sessions & Friction Queries
  const { data: behavioralSessions = [], refetch: refetchBehavioralSessions } = useQuery({
    queryKey: ['behavioral-sessions', currentSite?.siteId],
    queryFn: () => (currentSite ? fetchBehavioralSessions(currentSite.siteId) : []),
    enabled: Boolean(currentSite?.siteId),
  });

  const { data: frictionSignals = [] } = useQuery({
    queryKey: ['friction-signals', currentSite?.siteId],
    queryFn: () => (currentSite ? fetchFrictionSignals(currentSite.siteId) : []),
    enabled: Boolean(currentSite?.siteId),
  });

  // Reporting window label
  const reportingWindowLabel = useMemo(() => {
    const fmt = (d: Date) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    return `${fmt(dateRange.from)} – ${fmt(dateRange.to)}`;
  }, [dateRange]);

  // Real-time cross-tab & cross-window sync
  useEffect(() => {
    let channel: BroadcastChannel | null = null;
    try {
      if (typeof window.BroadcastChannel === 'function') {
        channel = new BroadcastChannel('marbee_analytics_stream');
        channel.onmessage = () => {
          void refetchMetrics();
          void refetchSites();
          void refetchBehavioralSessions();
        };
      }
    } catch {}

    const onStorage = (e: StorageEvent) => {
      if (e.key && (e.key.includes('marbee_web_analytics_events') || e.key.includes('marbee_web_push_subscribers'))) {
        void refetchMetrics();
        void refetchSites();
        void refetchSubscribers();
        void refetchBehavioralSessions();
      }
    };
    window.addEventListener('storage', onStorage);

    return () => {
      if (channel) channel.close();
      window.removeEventListener('storage', onStorage);
    };
  }, [refetchMetrics, refetchSites, refetchSubscribers, refetchBehavioralSessions]);


  const handleManualRefresh = async () => {
    setIsManualRefreshing(true);
    try {
      await Promise.all([refetchMetrics(), refetchSites(), refetchBehavioralSessions()]);
      showToast('Metrics refreshed');
    } finally {
      setTimeout(() => setIsManualRefreshing(false), 300);
    }
  };

  const createSiteMutation = useMutation({
    mutationFn: async () => {
      const origins = allowedOriginsStr
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return await createWebAnalyticsSite(tenantId, environment, {
        name: newSiteName.trim(),
        domain: newSiteDomain.trim(),
        allowedOrigins: origins.length > 0 ? origins : undefined,
      });
    },
    onSuccess: (newSite) => {
      setRegisterModalOpen(false);
      setNewSiteName('');
      setNewSiteDomain('');
      setAllowedOriginsStr('');
      setSelectedSiteId(newSite.siteId);
      showToast(`Website "${newSite.name}" registered!`);
      void queryClient.invalidateQueries({ queryKey: ['web-analytics-sites', tenantId, environment] });
      refetchSites();
    },
    onError: (err) => {
      showToast(err instanceof Error ? err.message : 'Could not register the website');
    },
  });

  const deleteSiteMutation = useMutation({
    mutationFn: async (siteId: string) => {
      await deleteWebAnalyticsSite(tenantId, environment, siteId);
    },
    onSuccess: () => {
      showToast('Deleted website tracking profile');
      void queryClient.invalidateQueries({ queryKey: ['web-analytics-sites', tenantId, environment] });
      refetchSites();
    },
  });

  const handleRunVerification = async () => {
    if (!currentSite) return;
    setIsVerifying(true);
    setVerificationResult(null);

    try {
      const res = await verifySiteConnection(currentSite.siteId);
      setVerificationResult(res);
      if (res.verified) {
        showToast('Connection verified! Real events received.');
        refetchSites();
        refetchMetrics();
      } else {
        showToast('Verification check: No events received yet.');
      }
    } catch {
      setVerificationResult({ verified: false, error: 'Verification check timeout' });
    } finally {
      setIsVerifying(false);
    }
  };

  const currentDomainClean = currentSite
    ? currentSite.domain.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
    : 'example.com';



  // D-022: the website SDK talks only to Marbee's push-subscribe function with this site's
  // public key (origin-checked). The old snippet relayed tokens through a public ntfy.sh
  // topic — removed.
  const marbeeOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const functionsBase = `${String(import.meta.env.VITE_SUPABASE_URL ?? '').replace(/\/$/, '')}/functions/v1`;
  const webPushSwCode = currentSite
    ? `// Marbee Web Push service worker for ${currentSite.name}.
// Save this file as /marbee-push-sw.js in the ROOT of ${currentDomainClean}.
importScripts('${marbeeOrigin}/sdk/v1/marbee-push-sw-core.js');`
    : '';

  const webPushSnippetCode = currentSite
    ? `<!-- Marbee Web Push (shows a soft opt-in prompt, then the browser's own prompt) -->
<script async src="${marbeeOrigin}/sdk/v1/marbee-push.js"
  data-site="${currentSite.siteId}"
  data-write-key="${currentSite.writeKey}"
  data-api="${functionsBase}"></script>
<!-- Own button instead of the automatic prompt: add data-prompt="manual" and call
     MarbeePush.subscribe() on click. -->`
    : '';

  const handleDownloadSwJs = () => {
    if (!webPushSwCode) return;
    const blob = new Blob([webPushSwCode], { type: 'application/javascript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'marbee-push-sw.js';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('Downloaded marbee-push-sw.js');
  };

  return (
    <div className="space-y-6">
      {/* Toast Notification */}
      {toastMsg && (
        <div className="fixed bottom-6 right-6 z-[100] flex items-center gap-2.5 rounded-2xl border border-slate-700 bg-slate-900 px-5 py-3 text-xs font-bold text-white shadow-2xl animate-in slide-in-from-bottom-5">
          <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Web Analytics</h1>
          <p className="mt-1 text-sm text-slate-500">Visitors, sessions and traffic sources for your websites.</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {sites.length > 0 && (
            <select
              value={selectedSiteId}
              onChange={(e) => setSelectedSiteId(e.target.value)}
              aria-label="Website"
              className="h-9 max-w-[260px] rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-800 hover:border-slate-300 focus:outline-hidden focus:ring-2 focus:ring-brand-500/30"
            >
              {sites.map((s) => (
                <option key={s.id} value={s.siteId}>{s.name} · {s.domain}</option>
              ))}
            </select>
          )}
          {currentSite && (
            <a
              href={currentSite.domain.startsWith('http') ? currentSite.domain : `https://${currentSite.domain}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:bg-slate-50 hover:text-slate-800"
              title={`Open ${currentSite.domain}`}
              aria-label={`Open ${currentSite.domain} in a new tab`}
            >
              <ExternalLink className="h-4 w-4" />
            </a>
          )}
          <select
            value={autoRefreshMs}
            onChange={(e) => setAutoRefreshMs(Number(e.target.value))}
            aria-label="Auto-refresh"
            className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-700 hover:border-slate-300 focus:outline-hidden focus:ring-2 focus:ring-brand-500/30"
          >
            <option value={1 * 60 * 60 * 1000}>Auto-refresh: 1 h</option>
            <option value={3 * 60 * 60 * 1000}>Auto-refresh: 3 h</option>
            <option value={6 * 60 * 60 * 1000}>Auto-refresh: 6 h</option>
            <option value={24 * 60 * 60 * 1000}>Auto-refresh: 24 h</option>
            <option value={0}>Auto-refresh: off</option>
          </select>
          <Button variant="secondary" onClick={handleManualRefresh} disabled={isManualRefreshing} className="h-9" title="Refresh now">
            <RefreshCw className={`mr-1.5 h-4 w-4 ${isManualRefreshing ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          {hasUnsavedChanges && (
            <>
              <Button variant="secondary" onClick={handleCancelChanges} className="h-9" title="Discard changes">
                <RotateCcw className="mr-1.5 h-4 w-4" />
                Discard
              </Button>
              <Button onClick={handleSaveAllSettings} className="h-9">
                <Check className="mr-1.5 h-4 w-4" />
                Save changes
              </Button>
            </>
          )}
          <Button variant={hasUnsavedChanges ? 'secondary' : 'primary'} onClick={() => setRegisterModalOpen(true)} className="h-9">
            <Plus className="mr-1.5 h-4 w-4" />
            Add website
          </Button>
        </div>
      </div>

      {/* Tab Navigation */}
      <nav className="flex items-center gap-1 border-b border-slate-200" aria-label="Web Analytics sections">
        {[
          { id: 'dashboard', label: 'Overview', icon: BarChart3 },
          { id: 'sessions', label: 'Sessions', icon: Activity },
          { id: 'implementation', label: 'Setup & Web Push', icon: Code2 },
          { id: 'settings', label: 'Settings', icon: Shield },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id as typeof activeTab)}
              aria-current={active ? 'page' : undefined}
              className={`-mb-px flex items-center gap-2 border-b-2 px-3 py-2.5 text-sm font-medium whitespace-nowrap transition ${
                active ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Icon className="h-4 w-4" />
              {tab.label}
              {tab.id === 'settings' && hasUnsavedChanges && <span className="h-2 w-2 rounded-full bg-amber-500" aria-label="Unsaved changes" />}
            </button>
          );
        })}
      </nav>

      {/* NO SITES EMPTY STATE */}
      {sites.length === 0 && !isSitesLoading ? (
        <Card className="p-16 text-center space-y-4 rounded-2xl border-dashed">
          <Globe className="mx-auto h-12 w-12 text-slate-300" />
          <h3 className="text-base font-bold text-slate-900">No Websites Configured Yet</h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
            Enter your website URL to generate your custom copy-paste JavaScript SDK snippet and start collecting real-time visitor analytics.
          </p>
          <Button
            onClick={() => setRegisterModalOpen(true)}
            className="bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs h-9 px-5 rounded-xl shadow-2xs"
          >
            <Plus className="mr-1.5 h-3.5 w-3.5" />
            Register Your First Website
          </Button>
        </Card>
      ) : (
        <>
          {activeTab === 'dashboard' && (
            <WebAnalyticsOverview
              metrics={filteredMetrics}
              loading={isMetricsLoading}
              error={metricsError}
              truncatedLimit={eventWindow?.truncated ? WEB_ANALYTICS_EVENT_LIMIT : null}
              windowLabel={reportingWindowLabel}
              updatedAt={dataUpdatedAt}
              datePreset={datePreset}
              onDatePreset={setDatePreset}
              customFrom={customFrom}
              customTo={customTo}
              onCustomFrom={setCustomFrom}
              onCustomTo={setCustomTo}
              filterDevice={filterDevice}
              filterBrowser={filterBrowser}
              filterSource={filterSource}
              onFilterDevice={setFilterDevice}
              onFilterBrowser={setFilterBrowser}
              onFilterSource={setFilterSource}
              onClearFilters={clearAllFilters}
            />
          )}

          {activeTab === 'sessions' && (
            <SessionIntelligenceTab sessions={behavioralSessions} frictionSignals={frictionSignals} />
          )}

          {/* TAB 4: IMPLEMENTATION (SDK & WEBPUSH) */}
          {activeTab === 'implementation' && currentSite && (
            <div className="space-y-8 animate-in fade-in">
              <DeveloperCopilotTab
                site={currentSite}
                onCopy={(text, label) => copyToClipboard(text, label)}
              />

              {/* ── WEB PUSH NOTIFICATIONS SDK & SUBSCRIPTIONS HUB ── */}
              <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs space-y-6">
                <div className="flex items-center justify-between border-b border-slate-100 pb-4 flex-wrap gap-4">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-purple-50 text-purple-700 border border-purple-200 shrink-0">
                      <Bell className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-bold text-slate-900">Web Push Notifications — SDK & Token Ingestion</h3>
                        {webPushEnabled ? (
                          <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10px] font-bold text-emerald-700 border border-emerald-200 flex items-center gap-1">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                            Web Push Active
                          </span>
                        ) : (
                          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-bold text-slate-600">
                            Disabled
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Capture browser push subscription tokens from site visitors and target them directly in Web Push campaigns and automated Journeys.
                      </p>
                    </div>
                  </div>

                  {/* Enable Web Push Toggle */}
                  <div className="flex items-center gap-3">
                    <label className="relative inline-flex items-center cursor-pointer">
                      <input
                        type="checkbox"
                        checked={webPushEnabled}
                        onChange={(e) => setWebPushEnabled(e.target.checked)}
                        className="sr-only peer"
                      />
                      <div className="w-11 h-6 bg-slate-200 peer-focus:outline-hidden rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-purple-600" />
                    </label>
                    <span className="text-xs font-bold text-slate-800">
                      {webPushEnabled ? 'Enabled' : 'Enable Web Push'}
                    </span>
                  </div>
                </div>

                {!webPushEnabled ? (
                  /* Disabled Banner */
                  <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/60 p-8 text-center space-y-3">
                    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-purple-100 text-purple-700">
                      <Bell className="h-6 w-6" />
                    </div>
                    <h4 className="text-sm font-bold text-slate-900">Web Push Notifications are Currently Disabled</h4>
                    <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
                      Enable Web Push to generate service worker files, embed permission prompt snippets, capture visitor device tokens into your subscribers table, and send browser notifications from Campaigns.
                    </p>
                    <Button
                      onClick={() => setWebPushEnabled(true)}
                      className="bg-purple-600 hover:bg-purple-700 text-white font-semibold text-xs h-9 px-4 rounded-xl shadow-2xs"
                    >
                      <Plus className="mr-1.5 h-3.5 w-3.5" />
                      Enable Web Push for {currentSite.name}
                    </Button>
                  </div>
                ) : (
                  /* ENABLED FULL CONFIGURATION & TESTING HUB */
                  <div className="space-y-6 animate-in fade-in">
                    {/* Web Push 3-Step Setup Guide */}
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="rounded-xl border border-purple-200 bg-purple-50/40 p-3.5 space-y-1.5">
                        <div className="flex items-center gap-2">
                          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-purple-600 text-[10px] font-bold text-white">1</span>
                          <h4 className="text-xs font-bold text-slate-900">Add Service Worker</h4>
                        </div>
                        <p className="text-[11px] text-slate-600 leading-relaxed">
                          Save the script below as <code className="font-mono text-purple-700 bg-purple-100 px-1 py-0.5 rounded">/marbee-push-sw.js</code> in your website public root.
                        </p>
                      </div>

                      <div className="rounded-xl border border-purple-200 bg-purple-50/40 p-3.5 space-y-1.5">
                        <div className="flex items-center gap-2">
                          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-purple-600 text-[10px] font-bold text-white">2</span>
                          <h4 className="text-xs font-bold text-slate-900">Embed Opt-in Script</h4>
                        </div>
                        <p className="text-[11px] text-slate-600 leading-relaxed">
                          Paste the subscription code in your website to request permission and ingest device tokens.
                        </p>
                      </div>

                      <div className="rounded-xl border border-purple-200 bg-purple-50/40 p-3.5 space-y-1.5">
                        <div className="flex items-center gap-2">
                          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-purple-600 text-[10px] font-bold text-white">3</span>
                          <h4 className="text-xs font-bold text-slate-900">Test Connection</h4>
                        </div>
                        <p className="text-[11px] text-slate-600 leading-relaxed">
                          Click <strong>Test Web Push</strong> below to register this device and fire a real browser notification.
                        </p>
                      </div>
                    </div>

                    {/* Step 1: Service Worker Snippet */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-xs text-slate-900">Step 1: Service Worker Code</span>
                          <span className="font-mono text-[11px] text-purple-700 bg-purple-50 border border-purple-200 px-2 py-0.5 rounded-md">
                            /marbee-push-sw.js
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Button
                            onClick={handleDownloadSwJs}
                            className="bg-purple-600 hover:bg-purple-700 text-white font-semibold text-xs h-7 px-2.5 rounded-lg shadow-2xs"
                            title="Download marbee-push-sw.js"
                          >
                            <Download className="mr-1 h-3 w-3" />
                            Download sw.js
                          </Button>
                          <Button
                            onClick={() => handleCopy('swCode', webPushSwCode)}
                            className="bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 font-semibold text-xs h-7 px-2.5 rounded-lg shadow-2xs"
                          >
                            {copiedKey === 'swCode' ? (
                              <>
                                <Check className="mr-1 h-3 w-3 text-emerald-600" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="mr-1 h-3 w-3" />
                                Copy
                              </>
                            )}
                          </Button>
                        </div>
                      </div>
                      <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 font-mono text-xs text-purple-300 overflow-x-auto shadow-inner max-h-48">
                        <pre>{webPushSwCode}</pre>
                      </div>
                    </div>

                    {/* Step 2: Client Web Push Opt-in Script */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-xs text-slate-900">Step 2: Client Subscription & Opt-in Script</span>
                          <span className="text-[11px] text-slate-500">Embed in your website pages</span>
                        </div>
                        <Button
                          onClick={() => handleCopy('pushSnippet', webPushSnippetCode)}
                          className="bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 font-semibold text-xs h-7 px-2.5 rounded-lg shadow-2xs"
                        >
                          {copiedKey === 'pushSnippet' ? (
                            <>
                              <Check className="mr-1 h-3 w-3 text-emerald-600" />
                              Copied Script
                            </>
                          ) : (
                            <>
                              <Copy className="mr-1 h-3 w-3" />
                              Copy Opt-in Script
                            </>
                          )}
                        </Button>
                      </div>
                      <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 font-mono text-xs text-emerald-300 overflow-x-auto shadow-inner max-h-48">
                        <pre>{webPushSnippetCode}</pre>
                      </div>
                    </div>

                    {/* Step 3: Deployment Verification & Diagnostic Push Testing */}
                    <div className="rounded-xl border border-purple-200 bg-gradient-to-br from-purple-50/60 to-slate-50 p-5 space-y-4">
                      {/* Section A: Remote Website Verification */}
                      <div className="flex items-center justify-between flex-wrap gap-3 pb-3 border-b border-purple-100">
                        <div>
                          <div className="flex items-center gap-2">
                            <h4 className="font-bold text-xs text-slate-900 flex items-center gap-1.5">
                              <ShieldCheck className="h-4 w-4 text-purple-600" />
                              Step 3: Verify Web Push on Remote Website
                            </h4>
                            <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-bold text-purple-800">
                              Live Site Probe
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-600 mt-0.5">
                            Checks if <code className="font-mono text-purple-700 bg-purple-100/70 px-1 py-0.5 rounded">https://{currentDomainClean}/sw.js</code> is deployed and if live subscriber tokens are arriving from your website.
                          </p>
                        </div>

                        <Button
                          onClick={handleVerifyRemotePush}
                          disabled={isCheckingPushDeployment}
                          className="bg-purple-600 hover:bg-purple-700 text-white font-bold text-xs h-9 px-4 rounded-xl shadow-md transition-all active:scale-95"
                        >
                          <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${isCheckingPushDeployment ? 'animate-spin' : ''}`} />
                          {isCheckingPushDeployment ? 'Probing Website…' : '🔍 Verify Website Connection'}
                        </Button>
                      </div>

                      {/* Remote Verification Result Box */}
                      {pushDeploymentResult && (
                        <div
                          className={`rounded-xl border p-4 space-y-2 animate-in zoom-in-95 ${
                            pushDeploymentResult.configured
                              ? 'border-emerald-200 bg-emerald-50/60 text-emerald-950'
                              : 'border-amber-200 bg-amber-50/60 text-amber-950'
                          }`}
                        >
                          <div className="flex items-center gap-2 font-bold text-xs">
                            {pushDeploymentResult.configured ? (
                              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                            ) : (
                              <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0" />
                            )}
                            <span>{pushDeploymentResult.message}</span>
                          </div>

                          {pushDeploymentResult.details && (
                            <p className="text-[11px] text-slate-600 pl-6 leading-relaxed">
                              {pushDeploymentResult.details}
                            </p>
                          )}

                          <div className="mt-2 rounded-lg bg-white/90 p-2.5 text-[11px] font-mono text-slate-700 border border-slate-200/80 flex items-center justify-between flex-wrap gap-2">
                            <span><strong>Target SW URL:</strong> {pushDeploymentResult.checkedUrl}</span>
                            <span><strong>Service Worker:</strong> {pushDeploymentResult.swReachable ? '✅ Reachable' : '❌ Not Detected'}</span>
                            <span><strong>Live Site Subscribers:</strong> {pushDeploymentResult.liveSubscribersCount}</span>
                          </div>
                        </div>
                      )}

                      {/* Section B: In-Dashboard Diagnostic Tools */}
                      <div className="space-y-2 pt-1">
                        <div className="flex items-center justify-between flex-wrap gap-2">
                          <div>
                            <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                              <Zap className="h-3.5 w-3.5 text-indigo-600" />
                              Local Admin Browser Diagnostic & Opt-in Simulation
                            </span>
                            <span className="text-[11px] text-slate-500 block">
                              Test browser notification display on this computer or simulate multi-page opt-ins.
                            </span>
                          </div>

                          <Button
                            variant="secondary"
                            onClick={() => handleTestWebPushDevice('/')}
                            disabled={isSubscribingPush}
                            className="bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 font-semibold text-xs h-8 px-3 rounded-lg shadow-2xs"
                          >
                            <Bell className={`mr-1.5 h-3.5 w-3.5 ${isSubscribingPush ? 'animate-bounce' : ''}`} />
                            {isSubscribingPush ? 'Registering…' : 'Test Notification on This Admin Device'}
                          </Button>
                        </div>

                        {/* Quick Multi-Page Opt-in Simulator */}
                        <div className="flex items-center gap-1.5 pt-2 flex-wrap">
                          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                            Simulate Visitor Opt-in:
                          </span>
                          {['/pricing', '/checkout', '/products/featured', '/blog/guide'].map((path) => (
                            <button
                              key={path}
                              type="button"
                              onClick={() => handleSimulateVisitorOptin(path)}
                              className="rounded-md border border-purple-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-purple-700 hover:bg-purple-50 transition"
                              title={`Simulate visitor clicking Allow on ${path}`}
                            >
                              + {path}
                            </button>
                          ))}
                        </div>

                        {testPushMsg && (
                          <div className={`p-2.5 rounded-lg text-xs font-semibold flex items-center gap-2 animate-in fade-in ${
                            testPushMsg.includes('✓') || testPushMsg.includes('Success')
                              ? 'bg-emerald-100/70 text-emerald-800 border border-emerald-200'
                              : 'bg-amber-100/70 text-amber-800 border border-amber-200'
                          }`}>
                            <CheckCircle2 className="h-4 w-4 shrink-0" />
                            <span>{testPushMsg}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* ── 3. LIVE CAPTURED SUBSCRIBERS TABLE ── */}
                    <div className="space-y-3 pt-2">
                      <div className="flex items-center justify-between border-b border-slate-200 pb-2 flex-wrap gap-2">
                        <div className="flex items-center gap-2">
                          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                            Live Ingested Push Subscribers & Tokens
                          </h4>
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                            {subscribers.length} total
                          </span>
                          <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-700 border border-emerald-200">
                            {subscribers.filter(s => s.subscriptionStatus === 'active').length} active
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          <Button
                            variant="secondary"
                            onClick={handleClearTestTokens}
                            className="h-7 px-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-red-600 transition"
                            title="Remove test tokens from table"
                          >
                            <Trash2 className="mr-1 h-3 w-3 text-slate-400" />
                            Clear Test Tokens
                          </Button>
                          <Button
                            variant="secondary"
                            onClick={() => refetchSubscribers()}
                            className="h-7 px-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                            title="Refresh subscribers"
                          >
                            <RefreshCw className="h-3 w-3 text-slate-500" />
                          </Button>
                        </div>
                      </div>

                      {/* Subscribers Table with Website, Opt-in Page and Delivery Status */}
                      {subscribers.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 p-6 text-center text-xs text-slate-500 space-y-2">
                          <p>No push subscriber tokens recorded yet for this website.</p>
                          <p className="text-[11px] text-slate-400">
                            Click <strong>Test Notification on This Admin Device</strong> or paste the embed snippet on your website.
                          </p>
                        </div>
                      ) : (
                        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-2xs">
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                              <thead className="border-b border-slate-200 bg-slate-50 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                                <tr>
                                  <th className="px-4 py-2.5">Device & Browser</th>
                                  <th className="px-4 py-2.5">Origin Website</th>
                                  <th className="px-4 py-2.5">Opt-in Page</th>
                                  <th className="px-4 py-2.5">Opt-in</th>
                                  <th className="px-4 py-2.5">Delivery Status</th>
                                  <th className="px-4 py-2.5">Test Token</th>
                                  <th className="px-4 py-2.5">Push Token</th>
                                  <th className="px-4 py-2.5">Subscribed</th>
                                  <th className="px-4 py-2.5 text-right">Actions</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
                                {subscribers.map((sub) => {
                                  const isFailed = sub.subscriptionStatus === 'inactive' || sub.lastDeliveryStatus === 'failed';
                                  const isTest = Boolean(sub.isTestToken || sub.fcmToken.startsWith('TEST_TOKEN_') || sub.fcmToken.startsWith('fcm_sim_') || sub.fcmToken.startsWith('live_netlify_') || sub.fcmToken.startsWith('mb_push_'));
                                  return (
                                    <tr key={sub.id} className="hover:bg-slate-50/80 transition">
                                      <td className="px-4 py-2.5">
                                        <div className="flex items-center gap-2">
                                          {sub.device === 'mobile' ? (
                                            <Smartphone className="h-3.5 w-3.5 text-purple-600 shrink-0" />
                                          ) : sub.device === 'tablet' ? (
                                            <Tablet className="h-3.5 w-3.5 text-purple-600 shrink-0" />
                                          ) : (
                                            <Monitor className="h-3.5 w-3.5 text-purple-600 shrink-0" />
                                          )}
                                          <div>
                                            <span className="font-bold text-slate-900 block">{sub.browser}</span>
                                            <span className="text-[10px] text-slate-400">{sub.os}</span>
                                          </div>
                                        </div>
                                      </td>
                                      <td className="px-4 py-2.5 font-medium text-slate-800">
                                        <div className="flex items-center gap-1">
                                          <Globe className="h-3 w-3 text-slate-400" />
                                          <span>{sub.websiteDomain || currentSite.domain}</span>
                                        </div>
                                      </td>
                                      <td className="px-4 py-2.5">
                                        <span className="font-mono text-[11px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-100 rounded-md px-1.5 py-0.5">
                                          {sub.optinPage || '/'}
                                        </span>
                                      </td>
                                      <td className="px-4 py-2.5">
                                        {sub.optinStatus === 'denied' ? (
                                          <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-bold text-red-700 border border-red-200">
                                            <X className="h-2.5 w-2.5" />
                                            No
                                          </span>
                                        ) : (
                                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 border border-emerald-200">
                                            <Check className="h-2.5 w-2.5" />
                                            Yes
                                          </span>
                                        )}
                                      </td>
                                      <td className="px-4 py-2.5">
                                        {isFailed ? (
                                          <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-bold text-red-700 border border-red-200" title={sub.lastFailureReason || 'Delivery failed'}>
                                            <X className="h-2.5 w-2.5 text-red-500" />
                                            Inactive (Failed)
                                          </span>
                                        ) : (
                                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 border border-emerald-200">
                                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                            Active
                                          </span>
                                        )}
                                      </td>
                                      <td className="px-4 py-2.5">
                                        {isTest ? (
                                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700 border border-amber-200" title="Diagnostic test token">
                                            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                                            Yes
                                          </span>
                                        ) : (
                                          <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-bold text-blue-700 border border-blue-200" title="Real browser subscriber token">
                                            <Check className="h-2.5 w-2.5 text-blue-600" />
                                            Live Device
                                          </span>
                                        )}
                                      </td>
                                      <td className="px-4 py-2.5 font-mono text-[11px]">
                                        <div className="flex items-center gap-1.5">
                                          <span className="bg-slate-100 px-2 py-0.5 rounded text-slate-800 font-mono text-[10px] max-w-[130px] truncate" title={sub.fcmToken}>
                                            {sub.fcmToken.length > 18 ? `${sub.fcmToken.substring(0, 15)}…` : sub.fcmToken}
                                          </span>
                                          <span className="text-[9px] font-semibold text-slate-400">
                                            ({sub.fcmToken.length}c)
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() => handleCopy(`tok_${sub.id}`, sub.fcmToken)}
                                            className="text-slate-400 hover:text-indigo-600 p-0.5 transition"
                                            title="Copy full token string"
                                          >
                                            {copiedKey === `tok_${sub.id}` ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                                          </button>
                                        </div>
                                      </td>
                                      <td className="px-4 py-2.5 text-slate-600 text-[11px] whitespace-nowrap">
                                        {new Date(sub.createdAt).toLocaleString(undefined, {
                                          year: 'numeric',
                                          month: 'short',
                                          day: 'numeric',
                                          hour: '2-digit',
                                          minute: '2-digit',
                                        })}
                                      </td>
                                      <td className="px-4 py-2.5 text-right">
                                        <div className="flex items-center justify-end gap-1.5">
                                          <button
                                            type="button"
                                            onClick={() => handleSendDirectTestPush(sub.fcmToken)}
                                            disabled={isSendingTestPush === sub.fcmToken}
                                            className="inline-flex items-center justify-center h-7 w-7 rounded-lg text-purple-700 bg-purple-50 hover:bg-purple-100 border border-purple-200 shadow-2xs hover:scale-105 active:scale-95 transition"
                                            title="Test Push Notification on this Device"
                                          >
                                            <Send className={`h-3.5 w-3.5 ${isSendingTestPush === sub.fcmToken ? 'animate-pulse text-purple-400' : ''}`} />
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => handleDeleteSubscriberToken(sub.id, sub.fcmToken)}
                                            className="inline-flex items-center justify-center h-7 w-7 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 border border-transparent hover:border-red-200 transition"
                                            title="Delete token"
                                          >
                                            <Trash2 className="h-3.5 w-3.5" />
                                          </button>
                                        </div>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Auto-Deactivation & Campaign Delivery Integration Notice */}
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4 flex items-start gap-3">
                        <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                        <div className="text-xs space-y-1">
                          <h5 className="font-bold text-amber-950">Automatic Failed Delivery Deactivation</h5>
                          <p className="text-amber-900/80 leading-relaxed text-[11px]">
                            If a web push delivery fails (such as when a user clears site permissions or an endpoint expires), Marbee automatically updates the token status to <strong>Inactive</strong>, preventing broken sends in future campaigns.
                          </p>
                        </div>
                      </div>

                      <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-4 flex items-start gap-3">
                        <Sparkles className="h-4 w-4 text-indigo-600 shrink-0 mt-0.5" />
                        <div className="text-xs space-y-1">
                          <h5 className="font-bold text-indigo-950">Campaign & Journey Targeting</h5>
                          <p className="text-indigo-900/80 leading-relaxed text-[11px]">
                            All active tokens from <code className="font-mono bg-indigo-100 px-1 py-0.5 rounded text-indigo-950">web_push_subscribers</code> are seamlessly available when selecting the <strong>Web Push</strong> channel in Campaigns and Journey builder.
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 5: SITE SETTINGS (WITH LIVE STREAM) */}
          {activeTab === 'settings' && currentSite && (
            <div className="space-y-8 animate-in fade-in">
              {/* Connection Verification & Live Stream Ingestion Debugger */}
              <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs space-y-5">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3 flex-wrap gap-3">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200">
                      <Radio className="h-4 w-4 text-emerald-600 animate-pulse" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">Live Stream & Connection Verifier</h3>
                      <p className="text-xs text-slate-500">
                        Verifies that real tracking events are arriving live from <strong className="text-slate-800">{currentSite.domain}</strong>.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      onClick={handleRunVerification}
                      disabled={isVerifying}
                      className="bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs h-9 px-4 rounded-xl shadow-2xs"
                    >
                      <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${isVerifying ? 'animate-spin' : ''}`} />
                      {isVerifying ? 'Checking Stream…' : 'Test Connection'}
                    </Button>
                  </div>
                </div>

                {/* Verification Result Banner */}
                {verificationResult && (
                  <div
                    className={`rounded-xl border p-4 space-y-2 animate-in zoom-in-95 ${
                      verificationResult.verified
                        ? 'border-emerald-200 bg-emerald-50/50 text-emerald-950'
                        : 'border-amber-200 bg-amber-50/50 text-amber-950'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold text-xs">
                      {verificationResult.verified ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                      ) : (
                        <ShieldAlert className="h-4 w-4 text-amber-600" />
                      )}
                      <span>
                        {verificationResult.verified
                          ? `✅ Analytics Configured & Verified Active!`
                          : '⚠️ No Live Events Detected for this Site'}
                      </span>
                    </div>

                    {verificationResult.verified && verificationResult.lastEvent && (
                      <div className="rounded-lg bg-white p-3 text-xs font-mono text-slate-700 border border-emerald-100 space-y-1">
                        <p><strong>Verified Origin:</strong> {verificationResult.domain || currentSite.domain}</p>
                        <p><strong>Received At:</strong> {new Date(verificationResult.receivedAt || Date.now()).toLocaleTimeString()}</p>
                      </div>
                    )}
                  </div>
                )}

              </div>

              {/* Site Settings & Origin Security */}
              <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs space-y-6">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Site Settings & Origin Security</h3>
                    <p className="text-xs text-slate-500">Configure origin allowlists, privacy options, and behavioral tracking features.</p>
                  </div>

                  {hasUnsavedChanges && (
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={handleCancelChanges}
                        className="h-8 px-2.5 text-xs font-semibold rounded-lg"
                      >
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        onClick={handleSaveAllSettings}
                        className="h-8 px-3 text-xs font-bold rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white shadow-md shadow-emerald-500/30 animate-pulse"
                      >
                        <Save className="mr-1.5 h-3.5 w-3.5" />
                        Save Changes
                      </Button>
                    </div>
                  )}
                </div>

                <div className="space-y-4 text-xs">
                  {/* Domain & Allowed Origins Form */}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="font-semibold text-slate-700">Tracked Domain Origin</label>
                      <input
                        value={currentSite.domain}
                        disabled
                        className="h-9 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-mono text-slate-500 cursor-not-allowed"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="font-semibold text-slate-700">Allowed Origin Domains (comma separated)</label>
                      <input
                        value={siteAllowedOrigins}
                        onChange={(e) => setSiteAllowedOrigins(e.target.value)}
                        placeholder="example.com, www.example.com, localhost:5173"
                        className="h-9 w-full rounded-xl border border-slate-200 px-3 text-xs font-mono text-slate-800 focus:border-indigo-500 focus:outline-hidden"
                      />
                    </div>
                  </div>

                  {/* Privacy & Feature Toggles */}
                  <div className="border-t border-slate-100 pt-4 space-y-3">
                    <h4 className="font-bold text-slate-900 text-xs uppercase tracking-wider text-slate-500">
                      Privacy & Data Ingestion Controls
                    </h4>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="flex items-start gap-3 rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 cursor-pointer hover:bg-slate-50 transition">
                        <input
                          type="checkbox"
                          checked={anonymizeIp}
                          onChange={(e) => setAnonymizeIp(e.target.checked)}
                          className="mt-0.5 h-4 w-4 rounded-md border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <div className="space-y-0.5">
                          <span className="font-semibold text-slate-900">GDPR SHA-256 IP Anonymization</span>
                          <p className="text-[11px] text-slate-500">Hash and discard raw client IP addresses before storage.</p>
                        </div>
                      </label>

                      <label className="flex items-start gap-3 rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 cursor-pointer hover:bg-slate-50 transition">
                        <input
                          type="checkbox"
                          checked={respectDnt}
                          onChange={(e) => setRespectDnt(e.target.checked)}
                          className="mt-0.5 h-4 w-4 rounded-md border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <div className="space-y-0.5">
                          <span className="font-semibold text-slate-900">Respect Do Not Track (DNT / GPC)</span>
                          <p className="text-[11px] text-slate-500">Automatically skip tracking if user sends DNT header.</p>
                        </div>
                      </label>

                      <label className="flex items-start gap-3 rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 cursor-pointer hover:bg-slate-50 transition">
                        <input
                          type="checkbox"
                          checked={autoPageviews}
                          onChange={(e) => setAutoPageviews(e.target.checked)}
                          className="mt-0.5 h-4 w-4 rounded-md border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <div className="space-y-0.5">
                          <span className="font-semibold text-slate-900">Automatic SPA Route Transition Tracking</span>
                          <p className="text-[11px] text-slate-500">Automatically log virtual pageviews on React/Vue route changes.</p>
                        </div>
                      </label>
                    </div>
                  </div>
                </div>

                {/* Danger Zone: Delete Site */}
                <div className="border-t border-slate-100 pt-4 flex items-center justify-between">
                  <div>
                    <h4 className="text-xs font-bold text-rose-600">Delete Site Tracking Profile</h4>
                    <p className="text-[11px] text-slate-400">Permanently delete this tracking site and all metrics.</p>
                  </div>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      if (confirm(`Are you sure you want to delete "${currentSite.name}"?`)) {
                        deleteSiteMutation.mutate(currentSite.siteId);
                      }
                    }}
                    className="text-rose-600 hover:bg-rose-50 font-semibold text-xs h-8 px-3 rounded-xl"
                  >
                    <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                    Delete Site
                  </Button>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* REGISTER WEBSITE MODAL */}
      {registerModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl space-y-4 animate-in zoom-in-95">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <Globe className="h-4 w-4 text-indigo-600" />
                <h3 className="text-sm font-bold text-slate-900">Add New Website</h3>
              </div>
              <button
                type="button"
                onClick={() => setRegisterModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="space-y-1">
                <label className="font-semibold text-slate-700">Website Name *</label>
                <input
                  value={newSiteName}
                  onChange={(e) => setNewSiteName(e.target.value)}
                  placeholder="e.g. My Netlify App"
                  className="h-9 w-full rounded-xl border border-slate-200 px-3 text-xs focus:border-indigo-500 focus:outline-hidden"
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-slate-700">Website Domain / URL *</label>
                <input
                  value={newSiteDomain}
                  onChange={(e) => setNewSiteDomain(e.target.value)}
                  placeholder="e.g. neon-daffodil-06870a.netlify.app"
                  className="h-9 w-full rounded-xl border border-slate-200 px-3 text-xs font-mono focus:border-indigo-500 focus:outline-hidden"
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-slate-700">
                  Allowed Origins (optional)
                </label>
                <input
                  value={allowedOriginsStr}
                  onChange={(e) => setAllowedOriginsStr(e.target.value)}
                  placeholder="neon-daffodil-06870a.netlify.app, localhost:5173"
                  className="h-9 w-full rounded-xl border border-slate-200 px-3 text-xs font-mono focus:border-indigo-500 focus:outline-hidden"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
              <Button
                variant="ghost"
                onClick={() => setRegisterModalOpen(false)}
                className="font-semibold text-xs h-8 px-3 rounded-lg"
              >
                Cancel
              </Button>
              <Button
                onClick={() => createSiteMutation.mutate()}
                disabled={!newSiteName.trim() || !newSiteDomain.trim() || createSiteMutation.isPending}
                className="bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs h-8 px-4 rounded-lg shadow-2xs"
              >
                {createSiteMutation.isPending ? 'Adding…' : 'Generate Tracking Code'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
