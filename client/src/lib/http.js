const DEFAULT_TIMEOUT_MS = 75_000;
const MAX_TIMEOUT_MS = 120_000;
const API_BASE = /^https?:\/\/[^/?#\\]+\/api\/?$/i;
const LOCAL_HTTP_BASE = /^http:\/\/127\.0\.0\.1(?::[0-9]+)?\/api\/?$/i;
const ENDPOINT_PATH = /^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/i;
const COMPACT_JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

const HTTP_ERRORS = {
  400: ['validation', 'Check the submitted information and try again.'],
  401: ['unauthenticated', 'Sign in to continue.'],
  403: ['forbidden', 'You do not have permission to perform this action.'],
  409: ['conflict', 'The request conflicts with an existing record.'],
  413: ['payload_too_large', 'The submitted request is too large.'],
  429: ['rate_limited', 'Too many requests. Wait before trying again.'],
  500: ['server_error', 'The service encountered an error. Please try again later.'],
  503: ['unavailable', 'The service is temporarily unavailable. Please try again later.'],
};

/** Safe to display. status is the HTTP response status, or null before a response. */
export class ApiError extends Error {
  constructor(code, message, status = null) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

/** Checks compact JWT syntax only. The API verifies authenticity and expiration. */
export function isCompactJwt(token) {
  return typeof token === 'string' && COMPACT_JWT.test(token) && !/\s/.test(token);
}

function resolveEndpoint(baseUrl, production, endpoint) {
  let base;
  try {
    if (typeof baseUrl === 'string' && API_BASE.test(baseUrl) && !/[\s@]/.test(baseUrl)) {
      base = new URL(baseUrl);
    }
  } catch {
    // Report configuration failures without exposing the configured value.
  }
  if (!base || !['/api', '/api/'].includes(base.pathname) ||
      (base.protocol !== 'https:' && (production || !LOCAL_HTTP_BASE.test(baseUrl)))) {
    throw new ApiError('configuration', 'The HireMinds API URL is missing or invalid.');
  }

  if (typeof endpoint !== 'string' || !ENDPOINT_PATH.test(endpoint) || /\s/.test(endpoint) ||
      /^api(?:\/|$)/i.test(endpoint)) {
    throw new ApiError('invalid_request', 'Invalid HireMinds API endpoint.');
  }

  base.pathname = '/api/';
  const url = new URL(endpoint, base);
  if (url.origin !== base.origin || url.pathname !== `/api/${endpoint}`) {
    throw new ApiError('invalid_request', 'Invalid HireMinds API endpoint.');
  }
  return url.href;
}

function httpError(status) {
  const [code, message] = HTTP_ERRORS[status] ?? ['http_error', 'The request failed. Please try again later.'];
  return new ApiError(code, message, status);
}

/**
 * Creates an isolated JSON request function. Endpoints are relative to /api.
 * The deadline covers fetch and JSON parsing (75 seconds by default, at most 120).
 * A token is opt-in for protected requests. Redirects and ambient cookies are disabled.
 */
export function createHttpClient({
  baseUrl = import.meta.env?.VITE_API_BASE_URL,
  production = false,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  return async function request(endpoint, { method = 'GET', body, token, signal, expectedStatus = 200 } = {}) {
    const url = resolveEndpoint(baseUrl, import.meta.env?.PROD || production, endpoint);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
      throw new ApiError('configuration', 'The HireMinds API request timeout is invalid.');
    }
    if (token !== undefined && (!isCompactJwt(token) || /^auth\/(?:signup|signin)$/i.test(endpoint))) {
      throw new ApiError('invalid_request', 'Invalid authorization for this API request.');
    }
    const cancelled = () => new ApiError('cancelled', 'The request was cancelled.');
    if (signal?.aborted) throw cancelled();

    const headers = { Accept: 'application/json' };
    if (token !== undefined) headers.Authorization = `Bearer ${token}`;
    let jsonBody;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      try {
        jsonBody = JSON.stringify(body);
      } catch {
        throw new ApiError('invalid_request', 'The request body could not be encoded.');
      }
    }

    if (signal?.aborted) throw cancelled();
    const controller = new AbortController();
    let rejectInterrupted;
    const interrupted = new Promise((_, reject) => { rejectInterrupted = reject; });
    const interrupt = (error) => {
      rejectInterrupted(error);
      controller.abort();
    };
    const onAbort = () => interrupt(cancelled());
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => interrupt(new ApiError('timeout', 'The request timed out.')), timeoutMs);

    try {
      const send = async () => {
        let response;
        try {
          response = await fetchImpl(url, {
            method,
            headers,
            ...(jsonBody === undefined ? {} : { body: jsonBody }),
            credentials: 'omit',
            redirect: 'error',
            cache: 'no-store',
            signal: controller.signal,
          });
        } catch {
          throw new ApiError('network', 'Could not reach the HireMinds API.');
        }

        if (!response || typeof response.ok !== 'boolean' || !Number.isInteger(response.status) ||
            typeof response.json !== 'function') {
          throw new ApiError('invalid_response', 'The API returned an unexpected response.');
        }
        if (response.redirected || !response.ok || response.status !== expectedStatus) {
          // Release an unread native response body without retaining its contents.
          void response.body?.cancel().catch(() => {});
          if (response.redirected || response.ok) {
            throw new ApiError('invalid_response', 'The API returned an unexpected response.', response.status);
          }
          throw httpError(response.status);
        }

        try {
          return await response.json();
        } catch (error) {
          if (!(error instanceof SyntaxError)) {
            throw new ApiError('network', 'Could not read the complete HireMinds API response.', response.status);
          }
          throw new ApiError('invalid_response', 'The API returned an unreadable response.', response.status);
        }
      };

      return await Promise.race([interrupted, send()]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  };
}
