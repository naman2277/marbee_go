// "Create with AI" for forms. The AI is asked through ai-gateway: signed-in members only, with the workspace's own key or
// Marbee's key paid with AI credits (D-018, D-095). The browser never holds a key.
import { aiComplete } from './ai-gateway';
import { draftFromAi, FORM_AI_SYSTEM, formAiPrompt, type AiFormDraft } from './form-ai-draft';
import { generateBannerDataUrl, uploadBannerDataUrl, type FormBanner } from './form-design';

export type { AiFormDraft } from './form-ai-draft';

type GenerateOptions = { generateBanner?: boolean; tenantId?: string; environment?: string };

const WITHOUT = 'You can still start from a template or a blank form.';

/** What went wrong, in words that say what to do next. */
function explain(status: number, error: string): string {
  if (status === 503 || /no ai key/i.test(error)) return `AI is not set up for this workspace yet. Add a key under Settings, AI Engine. ${WITHOUT}`;
  if (/credit/i.test(error)) return `There are no AI credits left. Add credits, or your own key under Settings, AI Engine. ${WITHOUT}`;
  if (/key was rejected|could not be decrypted/i.test(error)) return `The AI key does not work any more. Please check it under Settings, AI Engine. ${WITHOUT}`;
  return `${error.replace(/[.\s]*$/, '.')} ${WITHOUT}`;
}

export async function generateFormWithAi(prompt: string, options?: GenerateOptions): Promise<AiFormDraft> {
  const request = prompt.trim().slice(0, 4000);
  if (!request) throw new Error('Describe the form you want to create');
  const r = await aiComplete({ tenantId: options?.tenantId, environment: options?.environment, systemPrompt: FORM_AI_SYSTEM, userMessage: formAiPrompt(request), temperature: 0.4, maxTokens: 4000 });
  if (!r.ok) throw new Error(explain(r.status, r.error));
  const draft = draftFromAi(r.text, request, options?.generateBanner ?? true);
  if (!draft) throw new Error('The AI did not give a usable form. Please try again, or describe it in other words.');
  return draft;
}

/** A banner in the form's colours with its title. Drawn here, not by AI. */
export async function generateAndUploadBanner(draft: AiFormDraft, tenantId: string, environment: string): Promise<FormBanner> {
  if (draft.banner.image_url) return { ...draft.banner, enabled: true };
  const dataUrl = generateBannerDataUrl(draft.theme.preset);
  // Names in other scripts are fine as a title, not in a file address.
  const file = draft.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'form';
  const uploaded = await uploadBannerDataUrl(dataUrl, tenantId, environment, file).catch(() => null);
  return { ...draft.banner, enabled: true, image_url: uploaded ?? dataUrl };
}

export const AI_FORM_EXAMPLES = [
  'Webinar registration for a fintech conference with company, job title, and dietary preferences',
  'B2B demo request form — work email, company size dropdown, and use case textarea',
  'Restaurant table reservation with date, party size, and special requests',
  'Employee satisfaction survey with department select and anonymous feedback',
  'Real estate lead form with budget range, preferred location, and move-in timeline',
  'Fitness studio membership inquiry with fitness goals and experience level',
];
