import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  Check,
  FileCode,
  FilePlus,
  LayoutTemplate,
  Mail,
  MessageSquare,
  Smartphone,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { Button } from '@/components/ui';
import {
  channelLabel,
  createContentTemplate,
  emptyContentForChannel,
  templateErrorText,
  type ContentChannel,
  type TemplateContent,
} from '@/lib/content-templates';
import { useTenantScope } from '@/contexts/AuthContext';
import { PREBUILT_EMAIL_TEMPLATES } from '@/lib/email-templates-library';
import { DEFAULT_EMAIL_THEME } from '@/lib/email-builder-types';
import { fillBrand } from '@/lib/email-samples';
import { useFormBrand } from '@/lib/form-consent';
import { cleanEmailHtml } from '@/lib/html-safety';
import { renderBlocksToHtml, renderBlocksToPlainText } from '@/lib/email-renderer';
import { convertHtmlToPlainText } from '@/lib/email-builder-sync';

type Props = {
  open: boolean;
  onClose: () => void;
};

type CreationMethod = 'empty' | 'basic' | 'import';

/** Space or Enter does what a click does. */
const onEnter = (e: React.KeyboardEvent<HTMLElement>) => {
  if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
  e.preventDefault();
  e.currentTarget.click();
};

export function CreateTemplateModal({ open, onClose }: Props) {
  const { tenantId, environment } = useTenantScope();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const company = useFormBrand(tenantId, environment, open).data?.name;

  // Wizard Step: 1 = Channel, 2 = Email Config (Name + Versions), 3 = Starter Method
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [channel, setChannel] = useState<ContentChannel>('email');
  const [name, setName] = useState('');

  // Version Checkboxes (AMP, Text). HTML is required and always on.
  const [enableAmp, setEnableAmp] = useState(true);
  const [enableText, setEnableText] = useState(true);

  // Starter Method
  const [method, setMethod] = useState<CreationMethod>('empty');
  const [importedHtml, setImportedHtml] = useState('');
  const [error, setError] = useState('');

  // Every time the modal opens, start a brand-new template from scratch.
  useEffect(() => {
    if (open) {
      setStep(1);
      setChannel('email');
      setName('');
      setEnableAmp(true);
      setEnableText(true);
      setMethod('empty');
      setImportedHtml('');
      setError('');
    }
  }, [open]);

  const createMutation = useMutation({
    mutationFn: async () => {
      const templateName = name.trim() || `New ${channelLabel(channel)} template`;
      const enabledVersions: Array<'html' | 'amp' | 'text'> = ['html'];
      if (enableAmp) enabledVersions.push('amp');
      if (enableText) enabledVersions.push('text');

      let initialContent: TemplateContent;

      if (channel === 'email') {
        if (method === 'basic') {
          // Prebuilt basic template
          const base = PREBUILT_EMAIL_TEMPLATES[0];
          const theme = { ...DEFAULT_EMAIL_THEME, ...base.theme };
          const blocks = fillBrand(base.blocks, company);
          initialContent = {
            subject: base.subject || 'Welcome to our newsletter',
            preheader: base.preheader || 'Discover the latest updates',
            html_body: renderBlocksToHtml(blocks, theme),
            text_body: renderBlocksToPlainText(blocks),
            amp_html: '',
            enabled_versions: enabledVersions,
            builder_state: { blocks, theme },
          };
        } else if (method === 'import') {
          if (!importedHtml.trim()) throw new Error('Paste the HTML of your email first.');
          if (!/<[a-z!]/i.test(importedHtml)) throw new Error('This does not look like HTML. Paste the code of the email.');
          const html = cleanEmailHtml(importedHtml).html;
          initialContent = {
            subject: templateName,
            html_body: html,
            text_body: convertHtmlToPlainText(html),
            amp_html: '',
            enabled_versions: enabledVersions,
          };
        } else {
          // Empty Email from scratch with clean empty canvas
          initialContent = {
            subject: '',
            preheader: '',
            html_body: '',
            text_body: '',
            amp_html: '',
            enabled_versions: enabledVersions,
            builder_state: {
              blocks: [],
            },
          };
        }
      } else {
        // SMS / WhatsApp / Web Push / RCS — always start empty, from scratch.
        initialContent = emptyContentForChannel(channel);
      }

      const res = await createContentTemplate(tenantId, environment, templateName, channel, { content: initialContent });
      if (!res.template) throw new Error(res.error ?? 'The template was not created.');
      return res.template;
    },
    onMutate: () => setError(''),
    onSuccess: (template) => {
      queryClient.invalidateQueries({ queryKey: ['content-templates'] });
      onClose();
      navigate(`/content/templates/${template.id}`);
    },
    onError: (err: Error) => setError(templateErrorText(err.message)),
  });

  const CHANNELS: Array<{ id: ContentChannel; label: string; icon: typeof Mail; desc: string; color: string; bg: string }> = [
    { id: 'email', label: 'Email', icon: Mail, desc: 'Responsive HTML, AMP & Plain Text Studio', color: 'text-sky-600', bg: 'bg-sky-50' },
    { id: 'rcs', label: 'RCS', icon: Smartphone, desc: 'Android Messages Rich Cards & Carousels', color: 'text-violet-600', bg: 'bg-violet-50' },
    { id: 'sms', label: 'SMS', icon: Smartphone, desc: 'DLT Registered Carrier SMS Text', color: 'text-amber-600', bg: 'bg-amber-50' },
    { id: 'whatsapp', label: 'WhatsApp', icon: MessageSquare, desc: 'Templates to register with Meta', color: 'text-green-600', bg: 'bg-green-50' },
    { id: 'web_push', label: 'Web Push', icon: Bell, desc: 'Browser Push Notifications', color: 'text-indigo-600', bg: 'bg-indigo-50' },
  ];

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !createMutation.isPending) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, createMutation.isPending]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm animate-in fade-in">
      <div role="dialog" aria-modal="true" aria-label="Create template" className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        {/* Modal Top Header */}
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div className="flex items-center gap-3">
            {step > 1 && (
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setStep((step - 1) as 1 | 2);
                }}
                aria-label="Back"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 transition"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                {step === 1
                  ? 'Select Message Channel'
                  : step === 2
                  ? 'Template Name & Versions'
                  : 'Choose Starter Template'}
              </h2>
              <p className="text-xs text-slate-500">Step {step} of {channel === 'email' ? 3 : 2}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* STEP 1: CHANNEL SELECTOR */}
          {step === 1 && (
            <div className="space-y-4">
              <span className="text-xs font-semibold text-slate-700">Choose message channel:</span>
              <div className="grid gap-3 sm:grid-cols-2">
                {CHANNELS.map((c) => {
                  const Icon = c.icon;
                  const isSel = channel === c.id;
                  return (
                    <button
                      type="button"
                      key={c.id}
                      aria-pressed={isSel}
                      onClick={() => setChannel(c.id)}
                      className={`group cursor-pointer rounded-xl border p-4 text-left transition-all ${
                        isSel
                          ? 'border-brand-500 bg-brand-50/50 ring-2 ring-brand-100 shadow-xs'
                          : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${c.bg} ${c.color}`}>
                          <Icon className="h-5 w-5" />
                        </div>
                        <div>
                          <h4 className="text-sm font-semibold text-slate-900 group-hover:text-brand-700">
                            {c.label}
                          </h4>
                          <p className="mt-0.5 text-xs text-slate-500 leading-snug">{c.desc}</p>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* STEP 2: TEMPLATE NAME & VERSIONS CHECKBOXES */}
          {step === 2 && (
            <div className="space-y-5">
              {/* Name Input */}
              <div className="space-y-1.5">
                <label htmlFor="new-template-name" className="text-xs font-semibold text-slate-700">Template Name</label>
                <input
                  id="new-template-name"
                  maxLength={120}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Welcome Series, Product Launch Digest"
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-hidden"
                  autoFocus
                />
              </div>

              {/* Version Checkboxes (Only for Email) */}
              {channel === 'email' ? (
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
                  <div>
                    <span className="text-xs font-semibold text-slate-800">Select Versions to Enable</span>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Check which email formats and editor views you want to activate for this template:
                    </p>
                  </div>

                  <div className="space-y-2 pt-1">
                    {/* HTML Checkbox */}
                    <div className="flex items-center justify-between p-2.5 rounded-lg border border-slate-200 bg-white">
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-5 w-5 items-center justify-center rounded-md border border-brand-600 bg-brand-600 text-white">
                          <Check className="h-3.5 w-3.5" />
                        </div>
                        <div>
                          <span className="text-xs font-semibold text-slate-900">HTML Version</span>
                          <span className="block text-[11px] text-slate-500">Standard responsive HTML email with visual designer</span>
                        </div>
                      </div>
                      <span className="text-[11px] font-semibold text-brand-600 bg-brand-50 px-2 py-0.5 rounded">Required</span>
                    </div>

                    {/* AMP Checkbox */}
                    <div
                      role="checkbox"
                      aria-checked={enableAmp}
                      tabIndex={0}
                      onKeyDown={onEnter}
                      onClick={() => setEnableAmp(!enableAmp)}
                      className="flex items-center justify-between p-2.5 rounded-lg border border-slate-200 bg-white cursor-pointer hover:border-brand-500 transition"
                    >
                      <div className="flex items-center gap-2.5">
                        <div className={`flex h-5 w-5 items-center justify-center rounded-md border ${enableAmp ? 'bg-brand-600 border-brand-600 text-white' : 'border-slate-300 bg-white'}`}>
                          {enableAmp && <Check className="h-3.5 w-3.5" />}
                        </div>
                        <div>
                          <span className="text-xs font-semibold text-slate-900">AMP Version</span>
                          <span className="block text-[11px] text-slate-500">Interactive dynamic AMP for Gmail, Yahoo & Mail.ru</span>
                        </div>
                      </div>
                      <Zap className="h-4 w-4 text-amber-500" />
                    </div>

                    {/* Text Version Checkbox */}
                    <div
                      role="checkbox"
                      aria-checked={enableText}
                      tabIndex={0}
                      onKeyDown={onEnter}
                      onClick={() => setEnableText(!enableText)}
                      className="flex items-center justify-between p-2.5 rounded-lg border border-slate-200 bg-white cursor-pointer hover:border-brand-500 transition"
                    >
                      <div className="flex items-center gap-2.5">
                        <div className={`flex h-5 w-5 items-center justify-center rounded-md border ${enableText ? 'bg-brand-600 border-brand-600 text-white' : 'border-slate-300 bg-white'}`}>
                          {enableText && <Check className="h-3.5 w-3.5" />}
                        </div>
                        <div>
                          <span className="text-xs font-semibold text-slate-900">Text Version</span>
                          <span className="block text-[11px] text-slate-500">Clean plain text fallback for accessibility and deliverability</span>
                        </div>
                      </div>
                      <FileCode className="h-4 w-4 text-slate-400" />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
                  Ready to launch into the <strong>{channelLabel(channel)}</strong> visual editor.
                </div>
              )}
            </div>
          )}

          {/* STEP 3 (FOR EMAIL): STARTER METHOD OPTIONS (Matching User Specification) */}
          {step === 3 && channel === 'email' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-brand-100 bg-brand-50/70 p-4 space-y-1">
                <p className="text-xs font-semibold text-brand-700 leading-relaxed">
                  Choose how to start, then change the content in the studio. You can copy the finished HTML to any email service.
                </p>
              </div>

              <div className="space-y-3">
                {/* Option 1: Empty Email */}
                <div
                  role="radio"
                  aria-checked={method === 'empty'}
                  tabIndex={0}
                  onKeyDown={onEnter}
                  onClick={() => setMethod('empty')}
                  className={`cursor-pointer rounded-xl border p-4 transition-all ${
                    method === 'empty'
                      ? 'border-brand-500 bg-brand-50/40 ring-2 ring-brand-100 shadow-xs'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-brand-700">
                      <FilePlus className="h-4 w-4" />
                    </div>
                    <div>
                      <h4 className="text-sm font-semibold text-slate-900">Empty Email</h4>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Create an email from scratch by using Blocks and Modules
                      </p>
                    </div>
                  </div>
                </div>

                {/* Option 2: Create from Basic Templates */}
                <div
                  role="radio"
                  aria-checked={method === 'basic'}
                  tabIndex={0}
                  onKeyDown={onEnter}
                  onClick={() => setMethod('basic')}
                  className={`cursor-pointer rounded-xl border p-4 transition-all ${
                    method === 'basic'
                      ? 'border-brand-500 bg-brand-50/40 ring-2 ring-brand-100 shadow-xs'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-brand-700">
                      <LayoutTemplate className="h-4 w-4" />
                    </div>
                    <div>
                      <h4 className="text-sm font-semibold text-slate-900">Create from Basic Templates</h4>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Quick start with basic templates
                      </p>
                    </div>
                  </div>
                </div>

                {/* Option 3: Browse / Import Design */}
                <div
                  role="radio"
                  aria-checked={method === 'import'}
                  tabIndex={0}
                  onKeyDown={onEnter}
                  onClick={() => setMethod('import')}
                  className={`cursor-pointer rounded-xl border p-4 transition-all ${
                    method === 'import'
                      ? 'border-brand-500 bg-brand-50/40 ring-2 ring-brand-100 shadow-xs'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
                      <Upload className="h-4 w-4" />
                    </div>
                    <div className="flex-1">
                      <h4 className="text-sm font-semibold text-slate-900">Browse : Import design</h4>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Continue working with your existing email designs
                      </p>

                      {method === 'import' && (
                        <div className="mt-3 space-y-1.5" onClick={(e) => e.stopPropagation()}>
                          <label htmlFor="import-html" className="text-xs font-semibold text-slate-700">Paste HTML Code:</label>
                          <textarea
                            id="import-html"
                            value={importedHtml}
                            onChange={(e) => setImportedHtml(e.target.value)}
                            rows={3}
                            placeholder="<html><body><h1>Your custom HTML</h1></body></html>"
                            className="w-full rounded-lg border border-slate-200 p-2 text-xs text-slate-800 focus:border-brand-500 focus:outline-hidden"
                          />
                          <p className="text-[11px] text-slate-500">Scripts and other unsafe code are removed.</p>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {error && (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </p>
          )}
        </div>

        {/* Modal Footer */}
        <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 px-6 py-4 bg-slate-50/60">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>

          {step === 1 ? (
            <Button
              onClick={() => setStep(2)}
              className="gap-1"
            >
              <span>Next</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          ) : step === 2 && channel === 'email' ? (
            <Button
              onClick={() => {
                setStep(3);
              }}
              className="gap-1"
            >
              <span>Next</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          ) : (
            <Button
              onClick={() => createMutation.mutate()}
              disabled={createMutation.isPending}
            >
              {createMutation.isPending ? 'Launching Studio…' : 'Create & Open Studio →'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
