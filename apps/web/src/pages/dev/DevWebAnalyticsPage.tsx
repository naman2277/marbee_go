import { useMemo, useState } from 'react';
import { WebAnalyticsOverview, type DatePreset } from '@/components/analytics/WebAnalyticsOverview';
import { computeWebAnalyticsMetrics, filterWebEvents } from '@/lib/web-analytics-metrics';
import type { WebAnalyticsEvent } from '@/lib/web-analytics-types';

/** Dev-only harness: the Web Analytics Overview with generated sample events (never stored). */
function sampleEvents(): WebAnalyticsEvent[] {
  const pages = ['/', '/collections/new', '/products/aurora-sneaker', '/cart', '/checkout', '/blog/size-guide'];
  const sources: [string | null, string | null, string | null][] = [
    [null, null, null], ['google', 'organic', null], ['instagram', 'social', 'diwali_drop'], ['newsletter', 'email', 'nov_week4'], [null, null, null],
  ];
  const cities = [['IN', 'India', 'Mumbai', 'Maharashtra'], ['IN', 'India', 'Bengaluru', 'Karnataka'], ['IN', 'India', 'Delhi', 'Delhi'], ['AE', 'United Arab Emirates', 'Dubai', 'Dubai']];
  const out: WebAnalyticsEvent[] = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const now = Date.now();
  for (let s = 0; s < 420; s++) {
    const start = now - Math.floor(rnd() * 7 * 86_400_000);
    const visitor = `v${Math.floor(rnd() * 260)}`;
    const [utmSource, utmMedium, utmCampaign] = sources[Math.floor(rnd() * sources.length)];
    const mobile = rnd() < 0.62;
    const [cc, cn, city, region] = cities[Math.floor(rnd() * cities.length)];
    const views = rnd() < 0.42 ? 1 : 2 + Math.floor(rnd() * 4);
    for (let v = 0; v < views; v++) {
      const at = new Date(start + v * (30_000 + rnd() * 90_000)).toISOString();
      const base = {
        id: `${s}-${v}`, tenantId: 't', environment: 'production', siteId: 'demo', eventId: `${s}-${v}`, sessionId: `s${s}`, anonymousId: visitor,
        url: 'https://demo.test', hostname: 'demo.test', referrer: null, referrerDomain: utmSource ? `${utmSource}.com` : null,
        utmSource, utmMedium, utmCampaign, utmContent: null, utmTerm: null, pageTitle: '', screenResolution: '', viewportSize: '',
        language: 'en-IN', timezone: 'Asia/Kolkata', userAgent: '', deviceType: mobile ? 'mobile' : 'desktop', browser: mobile ? 'Safari' : 'Chrome', os: '',
        countryCode: cc, countryName: cn, city, ipHash: '', isBot: false, properties: { region }, clientTimestamp: at, serverTimestamp: at,
      } as Omit<WebAnalyticsEvent, 'eventName' | 'path'>;
      out.push({ ...base, eventName: 'pageview', path: pages[Math.min(pages.length - 1, v === 0 ? Math.floor(rnd() * 3) : Math.floor(rnd() * pages.length))] });
      if (v === views - 1 && views > 3 && rnd() < 0.3) out.push({ ...base, id: `${s}-p`, eventId: `${s}-p`, eventName: 'purchase', path: '/checkout' });
      if (rnd() < 0.2) out.push({ ...base, id: `${s}-${v}-c`, eventId: `${s}-${v}-c`, eventName: 'add_to_cart', path: '/cart' });
    }
  }
  return out;
}

export function DevWebAnalyticsPage() {
  const events = useMemo(sampleEvents, []);
  const [preset, setPreset] = useState<DatePreset>('7d');
  const [device, setDevice] = useState('');
  const [browser, setBrowser] = useState('');
  const [source, setSource] = useState('');
  const range = useMemo(() => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const days = preset === 'today' ? 0 : preset === '30d' ? 30 : preset === '90d' ? 90 : 7;
    return { from: new Date(today.getTime() - days * 86_400_000), to: now };
  }, [preset]);
  const metrics = useMemo(
    () => computeWebAnalyticsMetrics(filterWebEvents(events, { device, browser, source }), range, 3),
    [events, range, device, browser, source],
  );
  return (
    <div className="min-h-screen bg-slate-50 p-6">
      <div className="mx-auto max-w-7xl space-y-4">
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">Dev harness — generated sample events, nothing is stored.</p>
        <WebAnalyticsOverview
          metrics={metrics} loading={false} error={null} truncatedLimit={null}
          windowLabel={`${range.from.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} – ${range.to.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`}
          updatedAt={Date.now()} datePreset={preset} onDatePreset={setPreset}
          customFrom="" customTo="" onCustomFrom={() => {}} onCustomTo={() => {}}
          filterDevice={device} filterBrowser={browser} filterSource={source}
          onFilterDevice={setDevice} onFilterBrowser={setBrowser} onFilterSource={setSource}
          onClearFilters={() => { setDevice(''); setBrowser(''); setSource(''); }}
        />
      </div>
    </div>
  );
}
