import { supabase } from './supabase';
import { computeWebAnalyticsMetrics } from './web-analytics-metrics';
import { logAudit } from './audit';
import type {
  WebAnalyticsSite,
  WebAnalyticsEvent,
  WebAnalyticsMetrics,
  WebPushSubscriber,
} from './web-analytics-types';

const STORAGE_SITES_KEY = 'marbee_web_analytics_sites_v1';
// Version v2 bumped to force-flush old events that had hardcoded Bengaluru/India fallbacks
const STORAGE_EVENTS_KEY = 'marbee_web_analytics_events_v2';

/**
 * Call once on analytics page mount to remove stale v1 event cache entries
 * that contained hardcoded Bengaluru / India / 'Chrome' fallbacks.
 */
export function purgeStaleFakeEvents(siteId: string): void {
  try {
    const oldKey = `marbee_web_analytics_events_v1_${siteId}`;
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(oldKey);
    }
  } catch {
    // ignore storage errors
  }
}

function getStoredSites(tenantId: string, environment: string): WebAnalyticsSite[] {
  try {
    const raw = localStorage.getItem(`${STORAGE_SITES_KEY}_${tenantId}_${environment}`);
    if (raw) return JSON.parse(raw);
  } catch (e) {
    console.warn('Analytics storage read error:', e);
  }

  const defaultSite: WebAnalyticsSite = {
    id: 'was_k6anf9',
    tenantId,
    environment,
    siteId: 'site_k6anf9',
    name: 'Marbee Web App',
    domain: 'localhost:5173',
    allowedOrigins: ['localhost:5173', '127.0.0.1:5173', 'marbee.io', 'www.marbee.io'],
    writeKey: 'mb_live_k6anf99841',
    verificationToken: 'vtok_k6anf9',
    status: 'active',
    lastEventAt: new Date().toISOString(),
    totalPageviews: 0,
    totalEvents: 0,
    totalSessions: 0,
    settings: {
      autoPageviews: true,
      autoClicks: true,
      autoScroll: true,
      respectDoNotTrack: false,
      anonymizeIp: true,
      consentMode: 'opt_in',
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  saveStoredSites(tenantId, environment, [defaultSite]);
  return [defaultSite];
}

function saveStoredSites(tenantId: string, environment: string, list: WebAnalyticsSite[]) {
  try {
    localStorage.setItem(`${STORAGE_SITES_KEY}_${tenantId}_${environment}`, JSON.stringify(list));
  } catch (e) {
    console.warn('Analytics storage write error:', e);
  }
}

function getStoredEvents(siteId: string): WebAnalyticsEvent[] {
  try {
    const raw = localStorage.getItem(`${STORAGE_EVENTS_KEY}_${siteId}`);
    if (raw) return JSON.parse(raw);
  } catch (e) {
    console.warn('Events storage read error:', e);
  }
  return [];
}

function saveStoredEvents(siteId: string, list: WebAnalyticsEvent[]) {
  try {
    localStorage.setItem(`${STORAGE_EVENTS_KEY}_${siteId}`, JSON.stringify(list.slice(-500)));
  } catch (e) {
    console.warn('Events storage write error:', e);
  }
}

/** Fetch all registered analytics tracking sites for a tenant */
export async function fetchWebAnalyticsSites(
  tenantId: string,
  environment: string
): Promise<WebAnalyticsSite[]> {
  try {
    const { data, error } = await supabase
      .from('web_analytics_sites')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('environment', environment)
      .neq('status', 'archived')
      .order('created_at', { ascending: false });

    if (!error && data && data.length > 0) {
      const mapped: WebAnalyticsSite[] = data.map((d: Record<string, unknown>) => ({
        id: String(d.id),
        tenantId: String(d.tenant_id),
        environment: String(d.environment),
        siteId: String(d.site_id),
        name: String(d.name),
        domain: String(d.domain),
        allowedOrigins: (d.allowed_origins as string[]) || [],
        writeKey: String(d.write_key),
        verificationToken: String(d.verification_token),
        status: d.status as WebAnalyticsSite['status'],
        lastEventAt: d.last_event_at ? String(d.last_event_at) : null,
        totalPageviews: Number(d.total_pageviews || 0),
        totalEvents: Number(d.total_events || 0),
        totalSessions: Number(d.total_sessions || 0),
        settings: (d.settings as WebAnalyticsSite['settings']) || {
          autoPageviews: true,
          autoClicks: true,
          autoScroll: true,
          respectDoNotTrack: false,
          anonymizeIp: true,
          consentMode: 'opt_in',
        },
        createdAt: String(d.created_at),
        updatedAt: String(d.updated_at),
      }));
      saveStoredSites(tenantId, environment, mapped);
      return mapped;
    }
  } catch {
    // fallback to storage
  }

  return getStoredSites(tenantId, environment);
}

/** Lowercase alphanumeric token from the browser's CSPRNG (not Math.random). */
function randomToken(length: number): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  // 252 = largest multiple of 36 below 256 → no modulo bias
  let out = '';
  for (let i = 0; out.length < length; i += 1) {
    const b = i < bytes.length ? bytes[i] : crypto.getRandomValues(new Uint8Array(1))[0];
    if (b < 252) out += alphabet[b % 36];
  }
  return out;
}

/** Register a new site */
export async function createWebAnalyticsSite(
  tenantId: string,
  environment: string,
  input: {
    name: string;
    domain: string;
    allowedOrigins?: string[];
  }
): Promise<WebAnalyticsSite> {
  const cleanDomain = input.domain.replace(/^https?:\/\//, '').replace(/\/$/, '').toLowerCase();
  // Cryptographically random ids (SEC-02). site_id is globally unique in the DB (sql/85).
  const siteId = `site_${randomToken(12)}`;
  const writeKey = `mb_live_${randomToken(32)}`;
  const verificationToken = `vtok_${randomToken(16)}`;

  const allowedOrigins = input.allowedOrigins && input.allowedOrigins.length > 0
    ? input.allowedOrigins
    : [cleanDomain, `www.${cleanDomain}`, 'localhost:5173'];

  const newSite: WebAnalyticsSite = {
    id: `was_${Date.now()}`,
    tenantId,
    environment,
    siteId,
    name: input.name.trim(),
    domain: cleanDomain,
    allowedOrigins,
    writeKey,
    verificationToken,
    status: 'pending_verification',
    lastEventAt: null,
    totalPageviews: 0,
    totalEvents: 0,
    totalSessions: 0,
    settings: {
      autoPageviews: true,
      autoClicks: true,
      autoScroll: true,
      respectDoNotTrack: false,
      anonymizeIp: true,
      consentMode: 'opt_in',
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  // Save to the database FIRST and fail loudly. Previously the row was sent with a
  // non-UUID id ("was_<timestamp>"), the insert always failed, the error was ignored,
  // and the site lived only in localStorage — so the server never recognised its key
  // and every analytics/event call from that website was refused. (Found 2026-11-20.)
  const { data: saved, error: saveError } = await supabase
    .from('web_analytics_sites')
    .insert({
      tenant_id: tenantId,
      environment,
      site_id: newSite.siteId,
      name: newSite.name,
      domain: newSite.domain,
      allowed_origins: newSite.allowedOrigins,
      write_key: newSite.writeKey,
      verification_token: newSite.verificationToken,
      status: newSite.status,
      settings: newSite.settings,
    })
    .select('id, created_at, updated_at')
    .single();
  if (saveError || !saved) {
    throw new Error(`Could not register the site: ${saveError?.message ?? 'no row returned'}`);
  }
  newSite.id = String(saved.id);
  newSite.createdAt = String(saved.created_at ?? newSite.createdAt);
  newSite.updatedAt = String(saved.updated_at ?? newSite.updatedAt);

  const current = getStoredSites(tenantId, environment);
  saveStoredSites(tenantId, environment, [newSite, ...current]);

  void logAudit({
    tenantId,
    environment,
    action: 'create',
    resourceType: 'web_analytics_site',
    resourceId: newSite.siteId,
    resourceName: newSite.name,
  });

  return newSite;
}

/** Delete a tracked site */
export async function deleteWebAnalyticsSite(
  tenantId: string,
  environment: string,
  siteId: string
): Promise<void> {
  try {
    await supabase.from('web_analytics_events').delete().eq('site_id', siteId);
    await supabase.from('web_analytics_sites').delete().eq('site_id', siteId).eq('tenant_id', tenantId);
  } catch {}

  const current = getStoredSites(tenantId, environment);
  saveStoredSites(tenantId, environment, current.filter((s) => s.siteId !== siteId));
  try {
    localStorage.removeItem(`${STORAGE_EVENTS_KEY}_${siteId}`);
  } catch {}

  void logAudit({
    tenantId,
    environment,
    action: 'delete',
    resourceType: 'web_analytics_site',
    resourceId: siteId,
    resourceName: 'Web Analytics Site',
  });
}

/** Ingest Web Analytics Events Batch */
export async function ingestWebAnalyticsEvents(payload: {
  site_id: string;
  origin: string;
  events: Partial<WebAnalyticsEvent>[];
}): Promise<{ success: boolean; processed: number; message?: string }> {
  const { site_id, origin, events } = payload;
  const now = new Date().toISOString();

  const formattedEvents: WebAnalyticsEvent[] = events.map((e, idx) => ({
    id: `evt_${Date.now()}_${idx}`,
    tenantId: '00000000-0000-0000-0000-000000000001',
    environment: 'production',
    siteId: site_id,
    eventId: e.eventId || `eid_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    sessionId: e.sessionId || 'sess_default',
    anonymousId: e.anonymousId || 'anon_user',
    eventName: e.eventName || 'pageview',
    url: e.url || '/',
    path: e.path || '/',
    hostname: e.hostname || 'localhost',
    referrer: e.referrer || null,
    referrerDomain: e.referrerDomain || null,
    utmSource: e.utmSource || null,
    utmMedium: e.utmMedium || null,
    utmCampaign: e.utmCampaign || null,
    pageTitle: e.pageTitle || document?.title || '',
    screenResolution: e.screenResolution || null,
    viewportSize: e.viewportSize || null,
    language: e.language || (typeof navigator !== 'undefined' ? navigator.language : null) || null,
    timezone: e.timezone || (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : null) || null,
    userAgent: e.userAgent || (typeof navigator !== 'undefined' ? navigator.userAgent : null) || null,
    deviceType: e.deviceType || 'unknown',
    browser: e.browser || 'Unknown',
    os: e.os || 'Unknown',
    countryCode: e.countryCode || null,
    countryName: e.countryName || null,
    city: e.city || null,
    ipHash: e.ipHash || null,
    isBot: false,
    properties: e.properties || {},
    clientTimestamp: e.clientTimestamp || now,
    serverTimestamp: now,
  }));

  // Append to local store
  const existing = getStoredEvents(site_id);
  saveStoredEvents(site_id, [...existing, ...formattedEvents]);

  // Update site status to active
  try {
    const raw = localStorage.getItem(`${STORAGE_SITES_KEY}_00000000-0000-0000-0000-000000000001_production`);
    if (raw) {
      const sites: WebAnalyticsSite[] = JSON.parse(raw);
      const updated = sites.map((s) =>
        s.siteId === site_id
          ? {
              ...s,
              status: 'active' as const,
              lastEventAt: now,
              totalEvents: s.totalEvents + formattedEvents.length,
              totalPageviews: s.totalPageviews + formattedEvents.filter((ev) => ev.eventName === 'pageview').length,
            }
          : s
      );
      localStorage.setItem(`${STORAGE_SITES_KEY}_00000000-0000-0000-0000-000000000001_production`, JSON.stringify(updated));
    }
  } catch {}

  // Persist directly to Supabase web_analytics_events table
  try {
    const records = formattedEvents.map((e) => ({
      tenant_id: e.tenantId,
      environment: e.environment,
      site_id: e.siteId,
      event_id: e.eventId,
      session_id: e.sessionId,
      anonymous_id: e.anonymousId,
      customer_id: e.customerId || null,
      event_name: e.eventName,
      url: e.url,
      path: e.path,
      hostname: e.hostname,
      referrer: e.referrer,
      referrer_domain: e.referrerDomain,
      utm_source: e.utmSource,
      utm_medium: e.utmMedium,
      utm_campaign: e.utmCampaign,
      page_title: e.pageTitle,
      screen_resolution: e.screenResolution,
      viewport_size: e.viewportSize,
      language: e.language,
      timezone: e.timezone,
      user_agent: e.userAgent,
      device_type: e.deviceType,
      browser: e.browser,
      os: e.os,
      country_code: e.countryCode,
      country_name: e.countryName,
      city: e.city,
      ip_hash: e.ipHash,
      is_bot: e.isBot,
      properties: e.properties,
      client_timestamp: e.clientTimestamp,
      server_timestamp: e.serverTimestamp,
    }));
    await supabase.from('web_analytics_events').upsert(records, { onConflict: 'tenant_id,site_id,event_id' });
  } catch {}

  // RPC if connected
  try {
    await supabase.rpc('collect_web_analytics_batch', {
      p_site_id: site_id,
      p_origin: origin,
      p_events: formattedEvents,
    });
  } catch {}

  return { success: true, processed: formattedEvents.length };
}

/** Verify Site Connection - Checks if live events have arrived from the origin domain */
export async function verifySiteConnection(
  siteId: string
): Promise<{
  verified: boolean;
  lastEvent?: WebAnalyticsEvent;
  receivedAt?: string;
  domain?: string;
  error?: string;
}> {
  try {
    const { data: supaEvents } = await supabase
      .from('web_analytics_events')
      .select('*')
      .eq('site_id', siteId)
      .order('server_timestamp', { ascending: false })
      .limit(1);

    if (supaEvents && supaEvents.length > 0) {
      const row = supaEvents[0];
      return {
        verified: true,
        lastEvent: {
          id: row.id,
          tenantId: row.tenant_id,
          environment: row.environment,
          siteId: row.site_id,
          eventId: row.event_id,
          sessionId: row.session_id,
          anonymousId: row.anonymous_id,
          eventName: row.event_name,
          url: row.url,
          path: row.path,
          hostname: row.hostname,
          pageTitle: row.page_title,
          serverTimestamp: row.server_timestamp,
          clientTimestamp: row.client_timestamp,
          countryName: row.country_name,
          city: row.city,
          deviceType: row.device_type,
          browser: row.browser,
          os: row.os,
        } as WebAnalyticsEvent,
        receivedAt: row.server_timestamp,
        domain: row.hostname || row.url,
      };
    }
  } catch {}

  const events = getStoredEvents(siteId);

  if (events.length === 0) {
    return {
      verified: false,
      error: 'No events received yet. Embed the tracking script in <head>, visit your website, and click Check Connection.',
    };
  }

  const latest = events[events.length - 1];
  return {
    verified: true,
    lastEvent: latest,
    receivedAt: latest.serverTimestamp,
    domain: latest.hostname,
  };
}

/** Most events one dashboard load reads for a date range (10 PostgREST pages). */
export const WEB_ANALYTICS_EVENT_LIMIT = 10_000;
const PAGE = 1000;

/* eslint-disable @typescript-eslint/no-explicit-any */
function mapEventRow(d: any): WebAnalyticsEvent {
  return {
    id: String(d.id),
    tenantId: String(d.tenant_id),
    environment: String(d.environment || 'production'),
    siteId: String(d.site_id),
    eventId: String(d.event_id),
    sessionId: d.session_id ? String(d.session_id) : '',
    anonymousId: String(d.anonymous_id),
    customerId: d.customer_id || undefined,
    eventName: String(d.event_name),
    url: String(d.url),
    path: String(d.path || '/'),
    hostname: String(d.hostname || ''),
    referrer: d.referrer || null,
    referrerDomain: d.referrer_domain || null,
    utmSource: d.utm_source || null,
    utmMedium: d.utm_medium || null,
    utmCampaign: d.utm_campaign || null,
    utmContent: d.utm_content || null,
    utmTerm: d.utm_term || null,
    pageTitle: d.page_title || '',
    screenResolution: d.screen_resolution || '',
    viewportSize: d.viewport_size || '',
    language: d.language || '',
    timezone: d.timezone || '',
    userAgent: d.user_agent || '',
    deviceType: d.device_type || 'desktop',
    browser: d.browser || 'Unknown',
    os: d.os || 'Other',
    countryCode: d.country_code || null,
    countryName: d.country_name || null,
    city: d.city || null,
    ipHash: d.ip_hash || '',
    isBot: Boolean(d.is_bot),
    properties: (d.properties as Record<string, any>) || {},
    clientTimestamp: String(d.client_timestamp || d.server_timestamp),
    serverTimestamp: String(d.server_timestamp),
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export type WebAnalyticsEventWindow = {
  events: WebAnalyticsEvent[];
  /** True when the range holds more than WEB_ANALYTICS_EVENT_LIMIT events (newest are kept). */
  truncated: boolean;
  activeVisitorsNow: number;
  /** Events of the last 5 minutes (for "Active now" under device/browser/source filters). */
  liveEvents: WebAnalyticsEvent[];
  /** The range that was actually read. */
  range: { from: Date; to: Date };
};

/**
 * Events of one site inside [from, to], read from the database newest first.
 * The range is filtered on the server (was: the oldest 1,000 events ever, then
 * filtered in the browser, so busy sites never showed recent data). Errors are
 * thrown, never replaced by browser-cached events.
 */
export async function fetchWebAnalyticsEvents(
  tenantId: string,
  environment: string,
  siteId: string,
  dateRange: { from: Date; to: Date },
): Promise<WebAnalyticsEventWindow> {
  const events: WebAnalyticsEvent[] = [];
  let truncated = false;
  for (let offset = 0; offset < WEB_ANALYTICS_EVENT_LIMIT; offset += PAGE) {
    const { data, error } = await supabase
      .from('web_analytics_events')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('environment', environment)
      .eq('site_id', siteId)
      .gte('server_timestamp', dateRange.from.toISOString())
      .lte('server_timestamp', dateRange.to.toISOString())
      .order('server_timestamp', { ascending: false })
      .range(offset, offset + PAGE - 1);
    if (error) throw error;
    const rows = data ?? [];
    events.push(...rows.map(mapEventRow));
    if (rows.length < PAGE) break;
    if (offset + PAGE >= WEB_ANALYTICS_EVENT_LIMIT) truncated = true;
  }

  // "Active now": distinct visitors in the last 5 minutes, paged like the range query.
  const liveEvents: WebAnalyticsEvent[] = [];
  const liveSince = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  for (let offset = 0; offset < WEB_ANALYTICS_EVENT_LIMIT; offset += PAGE) {
    const { data: live, error: liveError } = await supabase
      .from('web_analytics_events')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('environment', environment)
      .eq('site_id', siteId)
      .eq('is_bot', false)
      .gte('server_timestamp', liveSince)
      .order('server_timestamp', { ascending: false })
      .range(offset, offset + PAGE - 1);
    if (liveError) throw liveError;
    liveEvents.push(...(live ?? []).map(mapEventRow));
    if ((live ?? []).length < PAGE) break;
  }
  const activeVisitorsNow = new Set(liveEvents.map((e) => e.anonymousId)).size;

  return { events: events.filter((e) => !e.isBot), truncated, activeVisitorsNow, liveEvents, range: dateRange };
}

/** Dashboard numbers for a date range (see web-analytics-metrics.ts for definitions). */
export async function fetchWebAnalyticsMetrics(
  tenantId: string,
  environment: string,
  siteId: string,
  dateRange: { from: Date; to: Date },
): Promise<WebAnalyticsMetrics> {
  const w = await fetchWebAnalyticsEvents(tenantId, environment, siteId, dateRange);
  return computeWebAnalyticsMetrics(w.events, dateRange, w.activeVisitorsNow);
}

// ==========================================
// WEB PUSH SUBSCRIBERS (D-022: database only)
// ==========================================
// Subscribers live in web_push_subscribers (RLS: own workspace only). Website visitors
// subscribe through the push SDK -> push-subscribe; expired tokens are pruned by the
// push worker. (The old localStorage / dev-API / public ntfy.sh relay is gone.)

type SubscriberRow = {
  id: string;
  tenant_id: string;
  environment: string;
  customer_id: string | null;
  fcm_token: string;
  browser: string | null;
  os: string | null;
  device: string | null;
  permission_status: string | null;
  subscription_status: string;
  last_seen: string | null;
  created_at: string;
};

const SUBSCRIBER_COLUMNS =
  'id, tenant_id, environment, customer_id, fcm_token, browser, os, device, permission_status, subscription_status, last_seen, created_at';

function mapSubscriber(r: SubscriberRow): WebPushSubscriber {
  const status = r.subscription_status === 'active' ? 'active' : r.subscription_status === 'invalid' ? 'expired' : 'inactive';
  return {
    id: r.id,
    tenantId: r.tenant_id,
    environment: r.environment,
    optinStatus: r.permission_status === 'denied' ? 'denied' : 'yes',
    fcmToken: r.fcm_token,
    customerId: r.customer_id,
    browser: r.browser ?? 'Unknown',
    os: r.os ?? 'Unknown',
    device: r.device ?? 'desktop',
    permissionStatus: r.permission_status ?? 'granted',
    subscriptionStatus: status,
    isTestToken: false,
    lastDeliveryStatus: r.subscription_status === 'invalid' ? 'failed' : 'untested',
    lastFailureReason: r.subscription_status === 'invalid' ? 'Subscription expired - pruned by the push worker' : null,
    lastSeen: r.last_seen ?? r.created_at,
    createdAt: r.created_at,
  };
}

/** Registered Web Push subscribers for a workspace (newest first, max 500). */
export async function fetchWebPushSubscribers(
  tenantId: string,
  environment: string,
  _siteId?: string,
): Promise<WebPushSubscriber[]> {
  if (!tenantId) return [];
  const { data, error } = await supabase
    .from('web_push_subscribers')
    .select(SUBSCRIBER_COLUMNS)
    .eq('tenant_id', tenantId)
    .eq('environment', environment)
    .order('created_at', { ascending: false })
    .limit(500);
  if (error) throw new Error(`Could not load push subscribers: ${error.message}`);
  return ((data ?? []) as SubscriberRow[]).map(mapSubscriber);
}

const TEST_TOKEN_PREFIXES = ['TEST_TOKEN_', 'fcm_sim_', 'live_netlify_', 'mb_push_', 'mb_tok_'];

/** Remove simulated / test tokens only (made-up tokens from older test buttons). Real
 *  subscribers — including unsubscribed ones and their delivery history — are kept. */
export async function clearTestPushSubscribers(tenantId: string, environment: string): Promise<void> {
  const { error } = await supabase
    .from('web_push_subscribers')
    .delete()
    .eq('tenant_id', tenantId)
    .eq('environment', environment)
    .or(TEST_TOKEN_PREFIXES.map((p) => `fcm_token.like.${p}*`).join(','));
  if (error) throw new Error(error.message);
}

/** Register THIS browser (a signed-in member testing push inside Marbee). */
export async function registerWebPushSubscriber(payload: {
  tenantId: string;
  environment: string;
  siteId?: string;
  websiteDomain?: string;
  optinPage?: string;
  optinStatus?: 'yes' | 'granted' | 'pending' | 'denied';
  fcmToken: string;
  customerId?: string | null;
  browser?: string;
  os?: string;
  device?: string;
  permissionStatus?: string;
  isTestToken?: boolean;
  endpoint?: string;
  p256dh?: string;
  auth?: string;
}): Promise<WebPushSubscriber> {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const { data, error } = await supabase
    .from('web_push_subscribers')
    .upsert(
      {
        tenant_id: payload.tenantId,
        environment: payload.environment,
        fcm_token: payload.fcmToken,
        customer_id: payload.customerId || null,
        browser: payload.browser || (/Edg/i.test(ua) ? 'Edge' : /Firefox/i.test(ua) ? 'Firefox' : /Safari/i.test(ua) && !/Chrome/i.test(ua) ? 'Safari' : 'Chrome'),
        os: payload.os || null,
        device: payload.device || (/Mobile|Android|iPhone/i.test(ua) ? 'mobile' : 'desktop'),
        permission_status: payload.permissionStatus || 'granted',
        subscription_status: 'active',
        token_invalidated_at: null,
        last_seen: new Date().toISOString(),
      },
      { onConflict: 'tenant_id,environment,fcm_token' },
    )
    .select(SUBSCRIBER_COLUMNS)
    .single();
  if (error) throw new Error(`Could not save subscription: ${error.message}`);
  return mapSubscriber(data as SubscriberRow);
}

/** Kept for existing callers: delivery results are recorded server-side now (push worker). */
export async function markPushSubscriberDeliveryResult(
  _tenantId: string,
  _environment: string,
  _fcmTokenOrId: string,
  delivered: boolean,
): Promise<{ success: boolean; status: WebPushSubscriber['subscriptionStatus'] }> {
  return { success: true, status: delivered ? 'active' : 'inactive' };
}

/** Is the push service worker reachable on the live website, and has anyone subscribed? */
export async function verifyRemoteWebPushDeployment(
  tenantId: string,
  environment: string,
  domain: string,
  _siteId?: string,
): Promise<{
  configured: boolean;
  swReachable: boolean;
  liveSubscribersCount: number;
  message: string;
  checkedUrl: string;
  details?: string;
}> {
  const cleanDomain = domain.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const swUrl = `https://${cleanDomain}/marbee-push-sw.js`;
  let swReachable = false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(swUrl, { method: 'HEAD', mode: 'no-cors', signal: controller.signal });
    clearTimeout(timer);
    swReachable = res.type === 'opaque' || res.ok;
  } catch {
    swReachable = false;
  }
  const { count } = await supabase
    .from('web_push_subscribers')
    .select('id', { count: 'exact', head: true })
    .eq('tenant_id', tenantId)
    .eq('environment', environment)
    .eq('subscription_status', 'active');
  const live = count ?? 0;
  if (live > 0) {
    return {
      configured: true, swReachable, liveSubscribersCount: live, checkedUrl: swUrl,
      message: `Web Push is live: ${live} active subscriber(s) in this environment.`,
    };
  }
  return {
    configured: false, swReachable, liveSubscribersCount: 0, checkedUrl: swUrl,
    message: swReachable
      ? `Service worker found at ${swUrl}, but nobody has subscribed yet. Add the script tag and allow notifications on ${cleanDomain}.`
      : `Could not confirm ${swUrl}. Upload marbee-push-sw.js to your website root and add the script tag.`,
    details: 'Browsers do not let one site read another site\'s files, so this check is only a hint. The subscriber count is what counts.',
  };
}

/** Remove one subscriber in this workspace. */
export async function deleteWebPushSubscriber(
  tenantId: string,
  environment: string,
  subscriberId: string,
  _fcmToken?: string,
): Promise<void> {
  const { error } = await supabase
    .from('web_push_subscribers')
    .delete()
    .eq('tenant_id', tenantId)
    .eq('environment', environment)
    .eq('id', subscriberId);
  if (error) throw new Error(error.message);
}

/** Send a real test push to one subscriber through channel-send (server-side FCM). */
export async function sendTestWebPushNotification(payload: {
  title: string;
  body: string;
  iconUrl?: string;
  clickUrl?: string;
  tag?: string;
  tenantId?: string;
  environment?: string;
  fcmToken?: string;
}): Promise<{ ok: boolean; message: string; autoDeactivated?: boolean }> {
  if (!payload.tenantId || !payload.environment || !payload.fcmToken) {
    return { ok: false, message: 'Pick a subscriber to send a test push to.' };
  }
  const { invokeFunction } = await import('./functions');
  const result = await invokeFunction<{ success?: boolean; status?: string; error?: string }>('channel-send', {
    action: 'send',
    tenant_id: payload.tenantId,
    environment: payload.environment,
    fcm_token: payload.fcmToken,
    title: payload.title,
    body: payload.body,
    icon_url: payload.iconUrl,
    click_action: payload.clickUrl,
    tag: payload.tag || 'marbee-test-push',
  });
  if (result.ok && result.data?.status === 'delivered') return { ok: true, message: 'Test push sent via Firebase.' };
  const err = result.data?.error ?? result.error ?? 'Push send failed';
  return { ok: false, message: err, autoDeactivated: /pruned|expired/i.test(err) };
}

// ==========================================
// BEHAVIORAL SESSIONS & FRICTION ENGINE
// ==========================================

/** Fetch last N real sessions from Supabase web_analytics_sessions + web_analytics_events */
export async function fetchBehavioralSessions(
  siteId: string,
  limit = 50,
  offset = 0
): Promise<import('./web-analytics-types').BehavioralSession[]> {
  try {
    // Primary: fetch from Supabase sessions table (real data from SDK)
    const { data: sessionRows, error: sessErr } = await supabase
      .from('web_analytics_sessions')
      .select('*')
      .eq('site_id', siteId)
      .eq('is_bot', false)
      .order('start_time', { ascending: false })
      .range(offset, offset + limit - 1);

    if (sessErr) throw new Error(sessErr.message);

    if (!sessionRows || sessionRows.length === 0) {
      // Fallback: reconstruct from raw events if sessions table is empty
      return buildSessionsFromEvents(siteId, limit, offset);
    }

    // Map Supabase session rows to BehavioralSession
    const sessionIds = sessionRows.map((r: any) => r.session_id);
    let eventMap: Record<string, any[]> = {};
    try {
      const { data: rawEvents } = await supabase
        .from('web_analytics_events')
        .select('*')
        .in('session_id', sessionIds)
        .order('server_timestamp', { ascending: true });
      if (rawEvents) {
        rawEvents.forEach((ev: any) => {
          if (!eventMap[ev.session_id]) eventMap[ev.session_id] = [];
          eventMap[ev.session_id].push({
            eventName: ev.event_name,
            path: ev.path || '/',
            url: ev.url,
            pageTitle: ev.page_title,
            timestamp: ev.client_timestamp || ev.server_timestamp,
            properties: ev.properties || {},
          });
        });
      }
    } catch {}

    return sessionRows.map((row: any) => {
      const pages: string[] = row.pages_visited || (row.landing_page ? [row.landing_page] : ['/']);
      const durationSec = row.duration_sec || 0;
      const activeTimeSec = row.active_time_sec || 0;

      // Intent score from real metrics
      let intent = 20;
      if ((row.page_count || 0) >= 3) intent += 15;
      if ((row.max_scroll_depth || 0) >= 75) intent += 15;
      if (row.converted) intent = Math.max(85, intent + 30);
      if ((row.click_count || 0) >= 5) intent += 10;
      if ((row.form_submit_count || 0) > 0) intent += 15;
      if (pages.some((p) => p.includes('pricing') || p.includes('plan'))) intent += 15;
      if (pages.some((p) => p.includes('checkout') || p.includes('pay'))) intent += 20;
      if (durationSec > 120) intent += 10;
      intent = Math.min(100, Math.max(5, intent));

      // Persona
      let persona = 'Explorer';
      if (row.converted && intent >= 80) persona = 'High-Intent Buyer';
      else if ((row.rage_click_count || 0) > 0) persona = 'Frustrated User';
      else if (pages.some((p) => p.includes('pricing'))) persona = 'Deal Seeker';
      else if ((row.page_count || 0) >= 4 || durationSec > 300) persona = 'In-Depth Researcher';

      // Friction signals from real metrics
      const frictionSignals: import('./web-analytics-types').FrictionSignal[] = [];
      if ((row.rage_click_count || 0) > 0) {
        frictionSignals.push({
          id: `fr_rage_${row.session_id}`,
          type: 'rage_click',
          severity: row.rage_click_count >= 3 ? 'high' : 'medium',
          pagePath: row.landing_page || '/',
          details: `${row.rage_click_count} rage click(s) detected`,
          timestamp: row.start_time,
          repeatCount: row.rage_click_count,
        });
      }
      if ((row.js_error_count || 0) > 0) {
        frictionSignals.push({
          id: `fr_jserr_${row.session_id}`,
          type: 'js_error',
          severity: 'critical',
          pagePath: row.exit_page || '/',
          details: `${row.js_error_count} JavaScript error(s) encountered`,
          timestamp: row.end_time,
          repeatCount: row.js_error_count,
        });
      }

      // AI Summary
      let aiSummary = '';
      if (row.converted) {
        aiSummary = `Converted via ${row.utm_source || row.referrer_domain || 'Direct'}: completed goal across ${row.page_count} pages.`;
      } else if (frictionSignals.length > 0) {
        aiSummary = `Visitor encountered ${frictionSignals.length} friction signal(s) (${frictionSignals.map((f) => f.type).join(', ')}).`;
      } else if (intent >= 70) {
        aiSummary = `High-intent session (${intent}/100): explored ${pages.join(' → ')}.`;
      } else {
        const geo = [row.city, row.country_name].filter(Boolean).join(', ');
        aiSummary = `${geo ? `Visitor from ${geo}` : 'Anonymous visitor'} on ${row.os || 'Unknown'} (${row.browser || 'Unknown'}), viewed ${row.page_count} page(s).`;
      }

      return {
        id: row.session_id,
        siteId: row.site_id,
        tenantId: row.tenant_id,
        anonymousId: row.anonymous_id,
        userId: null,
        startTime: row.start_time,
        endTime: row.end_time,
        durationSec,
        activeTimeSec,
        device: {
          type: row.device_type || 'desktop',
          os: row.os || 'Unknown',
          browser: row.browser || 'Unknown',
          screen: null,
        },
        geo: {
          country: row.country_name || null,
          city: row.city || null,
        },
        attribution: {
          source: row.utm_source || (row.referrer ? new URL('http://x/' + row.referrer).hostname : null) || 'Direct',
          medium: row.utm_medium || 'none',
          campaign: row.utm_campaign || undefined,
          landingPage: row.landing_page || '/',
          exitPage: row.exit_page || '/',
        },
        pageviews: row.page_count || 1,
        eventsCount: (row.click_count || 0) + (row.page_count || 0) + (row.form_submit_count || 0),
        pagesVisited: pages,
        attention: {
          maxScrollDepth: row.max_scroll_depth || 0,
          scrollVelocity: 0,
          dwellTimeSec: durationSec,
          activeReadingTimeSec: activeTimeSec,
          timeOnSections: {},
          elementsExposed: [],
          ctaExposureDurationSec: 0,
        },
        frictionSignals,
        intentScore: intent,
        intentCategory: intent >= 80 ? 'ultra_high' : intent >= 65 ? 'high' : intent >= 40 ? 'medium' : 'low',
        persona,
        converted: Boolean(row.converted),
        conversionGoal: undefined,
        revenue: 0,
        errorsCount: row.js_error_count || 0,
        aiSummary,
        replaysAvailable: false,
        activities: eventMap[row.session_id] || [
          { eventName: 'session_start', path: row.landing_page || '/', timestamp: row.start_time },
          ...(row.pages_visited || []).map((p: string) => ({ eventName: 'pageview', path: p, timestamp: row.start_time })),
          { eventName: 'session_end', path: row.exit_page || '/', timestamp: row.end_time },
        ],
      } as import('./web-analytics-types').BehavioralSession;
    });
  } catch (e) {
    console.warn('[Marbee] fetchBehavioralSessions fallback to localStorage:', e);
    return buildSessionsFromEvents(siteId, limit, offset);
  }
}

/** Total session count for pagination */
export async function fetchSessionCount(siteId: string): Promise<number> {
  try {
    const { count } = await supabase
      .from('web_analytics_sessions')
      .select('*', { count: 'exact', head: true })
      .eq('site_id', siteId)
      .eq('is_bot', false);
    return count || 0;
  } catch {
    return 0;
  }
}

/** Fallback: build sessions from raw events in localStorage / Supabase events table */
async function buildSessionsFromEvents(
  siteId: string,
  limit: number,
  offset: number
): Promise<import('./web-analytics-types').BehavioralSession[]> {
  const events = getStoredEvents(siteId);
  if (events.length === 0) return [];

  const sessionMap = new Map<string, typeof events>();
  events.forEach((ev) => {
    const sid = ev.sessionId || 'sess_default';
    if (!sessionMap.has(sid)) sessionMap.set(sid, []);
    sessionMap.get(sid)!.push(ev);
  });

  const sessions: import('./web-analytics-types').BehavioralSession[] = [];

  sessionMap.forEach((evList, sid) => {
    const sorted = [...evList].sort(
      (a, b) => new Date(a.serverTimestamp || a.clientTimestamp).getTime() - new Date(b.serverTimestamp || b.clientTimestamp).getTime()
    );
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const pages = Array.from(new Set(sorted.map((e) => e.path || '/')));
    const durationSec = Math.round(
      (new Date(last.serverTimestamp || last.clientTimestamp).getTime() - new Date(first.serverTimestamp || first.clientTimestamp).getTime()) / 1000
    );

    let maxScroll = 0;
    sorted.forEach((e) => {
      const props = (e.properties as any) || {};
      if (e.eventName === 'scroll_depth' && typeof props.depth_pct === 'number') {
        maxScroll = Math.max(maxScroll, props.depth_pct);
      }
    });

    let intent = 20 + Math.min(pages.length * 10, 40) + (maxScroll >= 75 ? 20 : 0) + (durationSec > 120 ? 10 : 0);
    intent = Math.min(100, intent);

    sessions.push({
      id: sid,
      siteId,
      tenantId: first.tenantId || '',
      anonymousId: first.anonymousId,
      userId: null,
      startTime: first.clientTimestamp || first.serverTimestamp,
      endTime: last.clientTimestamp || last.serverTimestamp,
      durationSec: Math.max(0, durationSec),
      activeTimeSec: 0,
      device: {
        type: first.deviceType || 'desktop',
        os: first.os || 'Unknown',
        browser: first.browser || 'Unknown',
        screen: first.screenResolution || null,
      },
      geo: { country: first.countryName || null, city: first.city || null },
      attribution: {
        source: first.utmSource || first.referrerDomain || 'Direct',
        medium: first.utmMedium || 'none',
        campaign: first.utmCampaign || undefined,
        landingPage: pages[0] || '/',
        exitPage: pages[pages.length - 1] || '/',
      },
      pageviews: sorted.filter((e) => e.eventName === 'pageview').length || 1,
      eventsCount: sorted.length,
      pagesVisited: pages,
      attention: {
        maxScrollDepth: maxScroll,
        scrollVelocity: 0,
        dwellTimeSec: durationSec,
        activeReadingTimeSec: 0,
        timeOnSections: {},
        elementsExposed: [],
        ctaExposureDurationSec: 0,
      },
      frictionSignals: [],
      intentScore: intent,
      intentCategory: intent >= 80 ? 'ultra_high' : intent >= 65 ? 'high' : intent >= 40 ? 'medium' : 'low',
      persona: 'Explorer',
      converted: false,
      revenue: 0,
      errorsCount: 0,
      aiSummary: `Session on ${pages.join(' → ')} for ${durationSec}s.`,
      replaysAvailable: false,
      activities: sorted.map((e) => ({
        eventName: e.eventName,
        path: e.path,
        url: e.url,
        pageTitle: e.pageTitle ?? undefined,
        timestamp: e.clientTimestamp || e.serverTimestamp,
        properties: e.properties,
      })),
    });
  });

  return sessions
    .sort((a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime())
    .slice(offset, offset + limit);
}

export function fetchFrictionSignals(siteId: string): import('./web-analytics-types').FrictionSignal[] {
  const frictionKey = `marbee_web_friction_signals_v1_${siteId}`;
  try {
    const raw = localStorage.getItem(frictionKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {}
  return [];
}
