import { ApiError, createHttpClient, isCompactJwt } from '../lib/http.js';

const EMAIL_PATTERN = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;
const ROLES = new Set(['seeker', 'recruiter']);
const utf8 = new TextEncoder();

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalidInput(message) {
  return new ApiError('validation', message);
}

function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!EMAIL_PATTERN.test(email)) throw invalidInput('Enter a valid email address.');
  return email;
}

function validatePassword(password, minimum) {
  if (typeof password !== 'string' || password.length < minimum) {
    throw invalidInput(minimum === 6 ? 'Use a password with at least 6 characters.' : 'Enter your password.');
  }
  if (utf8.encode(password).length > 72) throw invalidInput('Password cannot exceed 72 UTF-8 bytes.');
}

function signupBody(input) {
  if (!isObject(input)) throw invalidInput('Enter valid signup information.');
  const { name, email, password, role, company } = input;
  const trimmedName = typeof name === 'string' ? name.trim() : '';
  if (!trimmedName || trimmedName.length > 100) {
    throw invalidInput('Enter a name with 1 to 100 characters.');
  }
  const normalizedEmail = normalizeEmail(email);
  validatePassword(password, 6);
  if (role !== undefined && typeof role !== 'string') throw invalidInput('Choose a valid account role.');
  const effectiveRole = role ? role.trim() : 'seeker';
  if (!ROLES.has(effectiveRole)) throw invalidInput('Choose a valid account role.');
  if (company !== undefined && typeof company !== 'string') throw invalidInput('Enter a valid company name.');
  const effectiveCompany = effectiveRole === 'recruiter' ? company?.trim() : '';
  if (effectiveRole === 'recruiter' && !effectiveCompany) throw invalidInput('Enter a company name.');
  return { name: trimmedName, email: normalizedEmail, password, role: effectiveRole, company: effectiveCompany };
}

function signinBody(input) {
  if (!isObject(input)) throw invalidInput('Enter valid signin information.');
  const email = normalizeEmail(input.email);
  const { password } = input;
  validatePassword(password, 1);
  return { email, password };
}

function isIsoTimestamp(value) {
  if (typeof value !== 'string') return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function readAuthResponse(payload, status, withToken) {
  const invalid = () => new ApiError('invalid_response', 'The API returned an invalid authentication response.', status);
  if (!isObject(payload) || payload.success !== true || !isObject(payload.user)) throw invalid();

  const { id, name, email, role, company, avatar, createdAt } = payload.user;
  if (typeof id !== 'string' || id.length !== 24 || !OBJECT_ID_PATTERN.test(id) ||
      typeof name !== 'string' || !name.trim() || name.length > 100 ||
      typeof email !== 'string' || email !== email.trim().toLowerCase() || !EMAIL_PATTERN.test(email) ||
      !ROLES.has(role) || typeof company !== 'string' || (role === 'recruiter' && !company.trim()) ||
      typeof avatar !== 'string' || !isIsoTimestamp(createdAt)) {
    throw invalid();
  }

  const user = { id, name, email, role, company, avatar, createdAt };
  if (!withToken) return { user };
  if (!isCompactJwt(payload.token)) throw invalid();
  return { user, token: payload.token };
}

/** Creates an auth service using the options accepted by createHttpClient. */
export function createAuthService(options) {
  const request = createHttpClient(options);

  return {
    /** signup({ name, email, password, role?, company? }, { signal }?) -> Promise<{ user, token }> */
    async signup(input, { signal } = {}) {
      const body = signupBody(input);
      const status = 201;
      let payload;
      try {
        payload = await request('auth/signup', { method: 'POST', body, signal, expectedStatus: status });
      } catch (error) {
        if (error.status === 409) {
          throw new ApiError('duplicate_account', 'An account with this email address already exists.', 409);
        }
        throw error;
      }
      return readAuthResponse(payload, status, true);
    },

    /** signin({ email, password }, { signal }?) -> Promise<{ user, token }> */
    async signin(input, { signal } = {}) {
      const body = signinBody(input);
      let payload;
      try {
        payload = await request('auth/signin', { method: 'POST', body, signal });
      } catch (error) {
        if (error.status === 401) throw new ApiError('invalid_credentials', 'Invalid email or password.', 401);
        throw error;
      }
      return readAuthResponse(payload, 200, true);
    },

    /** me(token, { signal }?) -> Promise<{ user }> */
    async me(token, { signal } = {}) {
      if (!isCompactJwt(token)) throw new ApiError('unauthenticated', 'Sign in to continue.');
      const payload = await request('auth/me', { token, signal });
      return readAuthResponse(payload, 200, false);
    },
  };
}
