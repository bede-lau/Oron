export type OpenAIApiErrorKind = 'unavailable' | 'http' | 'timeout' | 'network' | 'protocol' | 'lifecycle';

/** A transport or provider failure with safe, machine-readable response metadata. */
export class OpenAIApiError extends Error {
  readonly name = 'OpenAIApiError';
  readonly kind: OpenAIApiErrorKind;
  readonly details: { status?: number; code?: string; requestId?: string; retryAfterMs?: number; eventType?: string };
  constructor(
    message: string,
    kind: OpenAIApiErrorKind,
    details: { status?: number; code?: string; requestId?: string; retryAfterMs?: number; eventType?: string } = {},
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.kind = kind;
    this.details = details;
  }
}

export type OpenAIApiClientOptions = {
  /** Inject the existing runtime key. This module never reads, logs, or persists credentials. */
  apiKey: string;
  /** For isolated tests; production defaults to the native fetch implementation. */
  fetcher?: typeof fetch;
  /** Per-request deadline in milliseconds. */
  timeoutMs?: number;
};

/** Local configuration check only; it does not test API access or account entitlement. */
export function isOpenAIApiKeyConfigured(apiKey: unknown): apiKey is string {
  return typeof apiKey === 'string' && apiKey.trim().length > 0;
}

export function requiredApiKey(apiKey: string): string {
  if (!isOpenAIApiKeyConfigured(apiKey)) throw new OpenAIApiError('OpenAI API key is unavailable.', 'unavailable');
  return apiKey;
}

export function requestSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function toOpenAIApiError(error: unknown): OpenAIApiError {
  if (error instanceof OpenAIApiError) return error;
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    return new OpenAIApiError('OpenAI request timed out.', 'timeout', {}, { cause: error });
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return new OpenAIApiError('OpenAI request was cancelled.', 'network', {}, { cause: error });
  }
  return new OpenAIApiError('OpenAI request failed before a response was received.', 'network', {}, { cause: error });
}

export async function parseOpenAIError(response: Response): Promise<OpenAIApiError> {
  let message = `OpenAI request failed with HTTP ${response.status}.`;
  let code: string | undefined;
  try {
    const body = await response.clone().json() as { error?: { message?: unknown; code?: unknown; type?: unknown } };
    if (typeof body.error?.message === 'string') message = body.error.message.slice(0, 500);
    const rawCode = body.error?.code ?? body.error?.type;
    if (typeof rawCode === 'string') code = rawCode.slice(0, 120);
  } catch { /* Keep the status-based message when the body is not JSON. */ }
  const retryHeader = response.headers.get('retry-after');
  let retryAfterMs: number | undefined;
  if (retryHeader) {
    const seconds = Number(retryHeader);
    const date = Date.parse(retryHeader);
    if (Number.isFinite(seconds) && seconds >= 0) retryAfterMs = Math.ceil(seconds * 1000);
    else if (Number.isFinite(date)) retryAfterMs = Math.max(0, date - Date.now());
  }
  return new OpenAIApiError(message, 'http', {
    status: response.status,
    code,
    requestId: response.headers.get('x-request-id') ?? undefined,
    retryAfterMs,
  });
}

export function assertRecord(value: unknown, context: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new OpenAIApiError(`OpenAI returned an invalid ${context} response.`, 'protocol');
  }
  return value as Record<string, unknown>;
}
