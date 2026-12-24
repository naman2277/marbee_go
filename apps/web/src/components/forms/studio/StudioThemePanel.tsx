import { useState } from 'react';
import { ShieldCheck, Sparkles, Upload } from 'lucide-react';
import { Button } from '@/components/ui';
import { PanelSection } from '@/components/landing-pages/studio/StudioFields';
import { DEFAULT_FORM_THEME, FORM_THEME_PRESETS, generateBannerDataUrl, uploadBannerDataUrl, type FormBanner, type FormTheme, type FormThemePreset, type FormThemeRadius, type FormThemeStyle } from '@/lib/form-design';
import { uploadFormAsset } from '@/lib/assets';
import type { FormSettings } from '@/lib/forms';
import { CAPTCHA_PROVIDERS, type CaptchaProvider } from '@/lib/form-security';
import { captchaSetup } from '../../../../../../supabase/functions/_shared/form-rules';

type Props = { settings: FormSettings; /** The form's own code decides about its look. */ html?: boolean; onChange: (patch: Partial<FormSettings>) => void; onOpenSecurity: () => void; formName: string; tenantId: string; environment: string };
const pill = (on: boolean) => `min-h-9 rounded-lg border px-2 text-center text-xs font-medium ${on ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'}`;
const text = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20';

/** One place decides about the human check: security.captcha. The old switch is kept in step for old copies of the page. */
export function withCaptcha(settings: FormSettings, patch: Partial<NonNullable<NonNullable<FormSettings['security']>['captcha']>>): Partial<FormSettings> {
  const captcha = { ...settings.security?.captcha, ...patch }, provider = captcha.provider ?? 'none';
  return { captcha_enabled: provider !== 'none', captcha_type: provider === 'smart_math' ? 'smart_math' : 'turnstile', security: { ...settings.security, captcha: { ...captcha, provider, off: provider === 'none' } } };
}

export function StudioThemePanel({ settings, html, onChange, onOpenSecurity, formName, tenantId, environment }: Props) {
  const theme: FormTheme = { ...DEFAULT_FORM_THEME, ...settings.theme }, banner: FormBanner = settings.banner ?? { enabled: false };
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState('');
  const setTheme = (p: Partial<FormTheme>) => onChange({ theme: { ...theme, ...p } }), setBanner = (p: Partial<FormBanner>) => onChange({ banner: { ...banner, ...p } });
  const captcha = captchaSetup(settings as Record<string, unknown>);

  const make = async () => {
    setBusy(true); setProblem('');
    const url = generateBannerDataUrl(theme.preset);
    const up = await uploadBannerDataUrl(url, tenantId, environment, formName.replace(/[^a-z0-9]+/gi, '-').toLowerCase()).catch(() => null);
    setBanner({ enabled: true, image_url: up ?? url }); setBusy(false);
  };
  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type) || file.size > 5 * 1048576) { setProblem('Please choose a JPG, PNG, WebP or GIF up to 5 MB.'); return; }
    setBusy(true); setProblem('');
    const res = await uploadFormAsset(tenantId, environment, file).catch((e: Error) => ({ publicUrl: undefined, error: e.message }));
    setBusy(false);
    if (res.publicUrl) setBanner({ enabled: true, image_url: res.publicUrl }); else setProblem(('error' in res && res.error) || 'The picture could not be uploaded.');
  };
  return (
    <div>
      {html ? <p className="px-1 pb-3 text-xs text-slate-600">Colours, corners and banner of this form are in its code. Change them under “Code”.</p> : <>
      <PanelSection title="Colour">
        <div className="grid grid-cols-2 gap-2">
          {(Object.keys(FORM_THEME_PRESETS) as FormThemePreset[]).map((k) => <button key={k} type="button" aria-pressed={theme.preset === k} onClick={() => setTheme({ preset: k })} className={`flex items-center gap-2 ${pill(theme.preset === k)}`}><span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: FORM_THEME_PRESETS[k].accent }} />{FORM_THEME_PRESETS[k].label}</button>)}
        </div>
      </PanelSection>
      <PanelSection title="Corners">
        <div className="grid grid-cols-3 gap-2">{([['md', 'Small'], ['lg', 'Medium'], ['xl', 'Round']] as Array<[FormThemeRadius, string]>).map(([k, l]) => <button key={k} type="button" aria-pressed={theme.radius === k} onClick={() => setTheme({ radius: k })} className={pill(theme.radius === k)}>{l}</button>)}</div>
      </PanelSection>
      <PanelSection title="Surface">
        <div className="grid grid-cols-3 gap-2">{([['minimal', 'Plain'], ['card', 'Card'], ['glass', 'Glass']] as Array<[FormThemeStyle, string]>).map(([k, l]) => <button key={k} type="button" aria-pressed={theme.style === k} onClick={() => setTheme({ style: k })} className={pill(theme.style === k)}>{l}</button>)}</div>
      </PanelSection>
      <PanelSection title="Banner" defaultOpen={banner.enabled}>
        <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700"><input type="checkbox" checked={banner.enabled} onChange={(e) => setBanner({ enabled: e.target.checked })} className="h-4 w-4 accent-brand-600" /> Show a banner above the form</label>
        {banner.enabled && (
          <div className="space-y-2">
            <input aria-label="Banner title" value={banner.headline ?? ''} onChange={(e) => setBanner({ headline: e.target.value })} placeholder={formName} className={text} />
            <input aria-label="Banner text" value={banner.subheadline ?? ''} onChange={(e) => setBanner({ subheadline: e.target.value })} placeholder="Short text (optional)" className={text} />
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={() => void make()} disabled={busy} className="text-xs"><Sparkles className="mr-1 h-3 w-3" /> Make one</Button>
              <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 has-focus-visible:ring-2 has-focus-visible:ring-brand-500"><Upload className="h-3 w-3" /> {busy ? 'Working…' : 'Upload'}<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" disabled={busy} onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} /></label>
              {banner.image_url && <Button variant="ghost" size="sm" className="text-xs" onClick={() => setBanner({ image_url: undefined })}>Remove picture</Button>}
            </div>
            {problem && <p role="alert" className="text-xs text-red-700">{problem}</p>}
            {banner.image_url && <img src={banner.image_url} alt="" className="h-20 w-full rounded-lg object-cover" />}
          </div>
        )}
      </PanelSection>
      </>}
      <PanelSection title="Human check (captcha)">
        <select aria-label="Human check" value={captcha.provider} onChange={(e) => onChange(withCaptcha(settings, { provider: e.target.value as CaptchaProvider }))} className={text}>
          {CAPTCHA_PROVIDERS.map((p) => <option key={p.value} value={p.value}>{p.label}{p.hosted ? ' (needs keys)' : ''}</option>)}
        </select>
        <p className="flex gap-1.5 text-xs text-slate-600"><ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden />{CAPTCHA_PROVIDERS.find((p) => p.value === captcha.provider)?.hint}</p>
        <button type="button" onClick={onOpenSecurity} className="text-xs font-semibold text-brand-700 hover:underline">All protection settings</button>
      </PanelSection>
    </div>
  );
}
