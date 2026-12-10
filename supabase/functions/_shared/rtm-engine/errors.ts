// RTM engine error catalogue (D-045, spec §5.8). Pure: shared by the edge functions, the console and tests.
// Every failure recorded on an event or dispatch carries one of these codes.

export type ErrorCode =
  | 'INVALID_JSON' | 'PAYLOAD_TOO_LARGE' | 'MISSING_FIELD' | 'INVALID_FIELD'
  | 'UNAUTHORIZED' | 'FORBIDDEN' | 'SOURCE_MISMATCH' | 'SOURCE_INACTIVE' | 'EVENT_NOT_ALLOWED_FOR_SOURCE'
  | 'EVENT_UNKNOWN' | 'EVENT_INACTIVE' | 'PAYLOAD_INVALID' | 'DUPLICATE_EVENT' | 'RATE_LIMITED' | 'DAILY_LIMIT_REACHED'
  | 'NOT_FOUND' | 'NO_MAPPING' | 'CONDITION_NOT_MET' | 'TEMPLATE_INACTIVE' | 'TEMPLATE_NOT_APPROVED'
  | 'RECIPIENT_NOT_FOUND' | 'INVALID_CONTACT' | 'NO_ENDPOINT' | 'CONSENT_MISSING' | 'SUPPRESSED'
  | 'RATE_LIMITED_RECIPIENT' | 'CHANNEL_DAILY_CAP' | 'MISSING_VARIABLE' | 'INVALID_VARIABLE' | 'TEMPLATE_SYNTAX'
  | 'CONTENT_INVALID' | 'CHANNEL_NOT_CONFIGURED' | 'PROVIDER_ERROR' | 'PROVIDER_REJECTED' | 'DELIVERY_TIMEOUT'
  | 'WORKSPACE_SUSPENDED' | 'ENGINE_ERROR';

export type ErrorInfo = { message: string; retryable: boolean; http?: number };

export const ERRORS: Record<ErrorCode, ErrorInfo> = {
  INVALID_JSON: { message: 'Body must be valid JSON', retryable: false, http: 400 },
  PAYLOAD_TOO_LARGE: { message: 'Request body is larger than 64 KB', retryable: false, http: 413 },
  MISSING_FIELD: { message: 'A required field is missing', retryable: false, http: 422 },
  INVALID_FIELD: { message: 'A field has the wrong type or format', retryable: false, http: 422 },
  UNAUTHORIZED: { message: 'Missing, invalid, expired or revoked API key', retryable: false, http: 401 },
  FORBIDDEN: { message: 'Not allowed', retryable: false, http: 403 },
  SOURCE_MISMATCH: { message: 'source does not match the API key', retryable: false, http: 403 },
  SOURCE_INACTIVE: { message: 'This source system is disabled', retryable: false, http: 403 },
  EVENT_NOT_ALLOWED_FOR_SOURCE: { message: 'This source may not send this event', retryable: false, http: 403 },
  EVENT_UNKNOWN: { message: 'Event is not in the event registry', retryable: false, http: 422 },
  EVENT_INACTIVE: { message: 'Event is inactive in the event registry', retryable: false, http: 422 },
  PAYLOAD_INVALID: { message: 'Payload failed the event schema', retryable: false, http: 422 },
  DUPLICATE_EVENT: { message: 'Event already received; not processed again', retryable: false, http: 200 },
  RATE_LIMITED: { message: 'Rate limit reached for this source', retryable: true, http: 429 },
  DAILY_LIMIT_REACHED: { message: 'Daily event limit reached', retryable: true, http: 429 },
  NOT_FOUND: { message: 'Not found', retryable: false, http: 404 },
  NO_MAPPING: { message: 'No active template is mapped to this event', retryable: false },
  CONDITION_NOT_MET: { message: 'Mapping condition did not match this event', retryable: false },
  TEMPLATE_INACTIVE: { message: 'Mapped template is inactive', retryable: false },
  TEMPLATE_NOT_APPROVED: { message: 'Mapped template has no approved version', retryable: false },
  RECIPIENT_NOT_FOUND: { message: 'No customer found for this event', retryable: false },
  INVALID_CONTACT: { message: 'Contact details are not valid for this channel', retryable: false },
  NO_ENDPOINT: { message: 'Customer has no active device or address on this channel', retryable: false },
  CONSENT_MISSING: { message: 'Customer has not consented to marketing on this channel', retryable: false },
  SUPPRESSED: { message: 'Customer is on the exclusion list for this channel', retryable: false },
  RATE_LIMITED_RECIPIENT: { message: 'Per-customer frequency limit reached for this template', retryable: false },
  CHANNEL_DAILY_CAP: { message: 'Workspace daily cap for this channel reached', retryable: false },
  MISSING_VARIABLE: { message: 'A required template variable is missing', retryable: false },
  INVALID_VARIABLE: { message: 'A template variable has an invalid value', retryable: false },
  TEMPLATE_SYNTAX: { message: 'Template has a syntax error', retryable: false },
  CONTENT_INVALID: { message: 'Rendered content is not valid for the channel', retryable: false },
  CHANNEL_NOT_CONFIGURED: { message: 'This channel is not available yet in this workspace', retryable: false },
  PROVIDER_ERROR: { message: 'Provider or network error', retryable: true },
  PROVIDER_REJECTED: { message: 'Provider rejected the message', retryable: false },
  DELIVERY_TIMEOUT: { message: 'No final delivery status within 24 hours', retryable: false },
  WORKSPACE_SUSPENDED: { message: 'This workspace is suspended', retryable: false, http: 403 },
  ENGINE_ERROR: { message: 'Unexpected processing error', retryable: true },
};

export function isErrorCode(x: unknown): x is ErrorCode {
  return typeof x === 'string' && Object.prototype.hasOwnProperty.call(ERRORS, x);
}

export type FieldError = { field: string; message: string };

export class RtmError extends Error {
  code: ErrorCode;
  fields?: FieldError[];
  constructor(code: ErrorCode, message?: string, fields?: FieldError[]) {
    super(message ?? ERRORS[code].message);
    this.code = code;
    this.fields = fields;
  }
}

/** Retry delay for attempt n (1-based): 30 s · 2^(n-1), max 8 min, ±20 % jitter. */
export function backoffSeconds(attempt: number, rand: () => number = Math.random): number {
  const base = Math.min(30 * 2 ** Math.max(0, attempt - 1), 480);
  return Math.round(base * (0.8 + 0.4 * rand()));
}

export const MAX_ATTEMPTS = 5;
