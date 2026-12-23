// Settings for the human check, robots and input cleaning. The rules themselves are in
// supabase/functions/_shared/form-rules.ts and are enforced by the form-submit function; nothing here is a security boundary.

export type CaptchaProvider =
  | 'none'
  | 'smart_math'
  | 'proof_of_work'
  | 'turnstile'
  | 'hcaptcha'
  | 'recaptcha_v3';

/** When the challenge is shown: to everyone, or only to traffic that scores as risky. */
export type CaptchaTrigger = 'always' | 'suspicious';

export type CaptchaDifficulty = 'easy' | 'medium' | 'hard';

export type CaptchaConfig = {
  provider?: CaptchaProvider;
  /** Set when somebody chose "None" on a form that still has the old builder switch. */
  off?: boolean;
  trigger?: CaptchaTrigger;
  difficulty?: CaptchaDifficulty;
  /** Public site key for the hosted providers. Safe to ship to the browser. */
  site_key?: string;
  /**
   * Name of a `secret` global variable holding the provider's secret key,
   * e.g. `TURNSTILE_SECRET`. Referenced by name so rotation is central and the
   * secret itself never lands in form settings.
   */
  secret_variable?: string;
  /** reCAPTCHA v3 only: minimum score to accept, 0–1. */
  score_threshold?: number;
  /** How long an issued challenge stays valid. */
  ttl_seconds?: number;
  label?: string;
  align?: 'left' | 'center' | 'right' | 'full';
};

export type BotProtectionConfig = {
  /** Hidden field real users never fill. Filled ⇒ silently accepted, never stored. */
  honeypot_enabled?: boolean;
  honeypot_field?: string;
  /** Reject submissions completed faster than a human plausibly could. */
  min_fill_seconds?: number;
  /** Reject stale sessions — the form page sat open for too long. */
  max_fill_seconds?: number;
  /** Single-use signed token per render, defeating replay of a captured POST. */
  require_nonce?: boolean;
  rate_limit_per_minute?: number;
  rate_limit_per_hour?: number;
  rate_limit_per_day?: number;
  /** Drop an identical payload seen again inside this window. 0 disables. */
  duplicate_window_minutes?: number;
  /** Reject known throwaway mailbox domains. */
  block_disposable_email?: boolean;
  /** Require the Origin/Referer to match the embed allowlist. */
  enforce_origin?: boolean;
  blocked_ips?: string[];
};

/** What to do when a value matches a known attack signature. */
export type InjectionAction = 'off' | 'flag' | 'block';

export type InputHardeningConfig = {
  /** Drop keys that are not declared fields on the form. */
  strict_field_whitelist?: boolean;
  /** Hard cap on any single answer's length, in characters. */
  max_field_length?: number;
  /** Cap on the whole payload, in kilobytes. */
  max_payload_kb?: number;
  /** Strip HTML tags from answers — the real defence against stored XSS. */
  sanitize_html?: boolean;
  /** Reject NUL and other control characters. */
  reject_control_chars?: boolean;
  /** Tripwire for probing attempts. Defence in depth, not the primary control. */
  injection_scan?: InjectionAction;
};

export type FormSecurityConfig = {
  captcha?: CaptchaConfig;
  bot?: BotProtectionConfig;
  input?: InputHardeningConfig;
};

// -----------------------------------------------------------------------------
// Provider metadata
// -----------------------------------------------------------------------------

export const CAPTCHA_PROVIDERS: Array<{
  value: CaptchaProvider;
  label: string;
  hint: string;
  /** Needs a site key + secret from a third party. */
  hosted: boolean;
}> = [
  {
    value: 'none',
    label: 'None',
    hint: 'No question. The hidden trap, the fill time and the limits still protect the form.',
    hosted: false,
  },
  {
    value: 'smart_math',
    label: 'Math challenge',
    hint: 'A short sum. Works at once, no account needed. Stops simple robots.',
    hosted: false,
  },
  {
    value: 'proof_of_work',
    label: 'Invisible check',
    hint: 'The browser solves a small puzzle by itself. Visitors see nothing. No account needed.',
    hosted: false,
  },
  {
    value: 'turnstile',
    label: 'Cloudflare Turnstile',
    hint: 'Recommended against real attacks. Free, usually invisible. Needs two keys from Cloudflare.',
    hosted: true,
  },
  {
    value: 'hcaptcha',
    label: 'hCaptcha',
    hint: 'Interactive challenge with strong bot detection. Needs an hCaptcha site key and secret.',
    hosted: true,
  },
  {
    value: 'recaptcha_v3',
    label: 'reCAPTCHA v3',
    hint: 'Invisible scoring from Google. Submissions below your threshold are rejected.',
    hosted: true,
  },
];

export const DIFFICULTY_LABEL: Record<CaptchaDifficulty, string> = {
  easy: 'Small sums. For the invisible check: a moment of work.',
  medium: 'Plus and minus up to 20. The invisible check takes well under a second.',
  hard: 'Larger numbers. The invisible check takes about a second, longer on old phones.',
};
