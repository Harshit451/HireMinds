import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { before, after, test } from 'node:test';

const LOCAL_API = 'http://127.0.0.1:5000/api';
const HTTPS_API = 'https://hireminds-api.example.test/api';
const TOKEN = 'synthetic.header.signature';
const PASSWORD = '  sample pass  ';
const USER = {
  id: '0123456789abcdef01234567',
  name: 'Sample User',
  email: 'sample@example.test',
  role: 'seeker',
  company: '',
  avatar: '',
  createdAt: '2026-01-01T00:00:00.000Z',
};
const SIGNUP = { name: '  Sample User  ', email: ' SAMPLE@EXAMPLE.TEST ', password: PASSWORD };
const SIGNIN = { email: SIGNUP.email, password: PASSWORD };

const actualFetch = globalThis.fetch;
let unexpectedFetches = 0;
let ApiError;
let createHttpClient;
let createAuthService;
before(async () => {
  globalThis.fetch = () => {
    unexpectedFetches++;
    throw new Error('Real fetch is disabled in these offline tests.');
  };
  ({ ApiError, createHttpClient } = await import('../src/lib/http.js'));
  ({ createAuthService } = await import('../src/services/auth.js'));
});
after(() => {
  globalThis.fetch = actualFetch;
  assert.equal(unexpectedFetches, 0);
});

function authResponse(status, user = USER) {
  return Response.json({ success: true, user, token: TOKEN }, { status });
}

function fixture(respond, options = {}) {
  const calls = [];
  const config = {
    baseUrl: LOCAL_API,
    ...options,
    fetchImpl: async (url, init) => {
      calls.push({ url, ...init });
      return respond(url, init);
    },
  };
  return { auth: createAuthService(config), request: createHttpClient(config), calls };
}

function expectError(promise, code, status = null) {
  return assert.rejects(promise, { name: 'ApiError', code, status });
}

test('configuration resolves relative endpoints for development and HTTPS production', async () => {
  for (const [baseUrl, production] of [[LOCAL_API, false], [`${LOCAL_API}/`, false], [HTTPS_API, true], [`${HTTPS_API}/`, true]]) {
    const { request, calls } = fixture(() => Response.json([]), { baseUrl, production });
    assert.deepEqual(await request('jobs'), []);
    assert.equal(calls[0].url, `${baseUrl.replace(/\/$/, '')}/jobs`);
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].credentials, 'omit');
  }
});

test('invalid configuration rejects before fetch', async () => {
  for (const baseUrl of [undefined, 'invalid', 'https://[::/api', 'ftp://example.test/api',
    'http://example.test/api', 'http://localhost:5000/api', 'http://127.1:5000/api',
    'https://demo:sample@example.test/api', 'https://@example.test/api', `${HTTPS_API}?`,
    `${HTTPS_API}#section`, 'https://example.test/v1/api', 'https://example.test/extra/../api',
    'https://example.test/api%2f', 'https://example.test/API', `${HTTPS_API}\n`]) {
    const { request, calls } = fixture(() => Response.json([]), { baseUrl });
    await expectError(request('jobs'), 'configuration');
    assert.equal(calls.length, 0);
  }
  const { request, calls } = fixture(() => Response.json([]), { production: true });
  await expectError(request('jobs'), 'configuration');
  assert.equal(calls.length, 0);
});

test('rejects an invalid timeout configuration before fetch', async () => {
  for (const timeoutMs of [0, -1, 1.5, Infinity, 120_001]) {
    const { request, calls } = fixture(() => Response.json([]), { timeoutMs });
    await expectError(request('jobs'), 'configuration');
    assert.equal(calls.length, 0);
  }
});

test('prevents credentials from reaching external, traversing or public endpoints', async () => {
  const { request, calls } = fixture(() => Response.json([]));
  for (const endpoint of ['https://external.example.test/auth/me', '//external.example.test/auth/me',
    '/auth/me', 'api/auth/me', '../me', 'auth/../me', 'auth/./me', 'auth/%2e%2e/me',
    'auth/%252e%252e/me', 'auth%2fme', 'auth\\me', 'auth/me?next=other', 'auth/me#part', 'auth/me\n']) {
    await expectError(request(endpoint, { token: TOKEN }), 'invalid_request');
  }
  for (const endpoint of ['auth/signup', 'auth/signin']) {
    await expectError(request(endpoint, { token: TOKEN }), 'invalid_request');
  }
  assert.equal(calls.length, 0);

  await request('jobs', { headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.deepEqual(calls[0].headers, { Accept: 'application/json' });
});

test('requests reject redirects and send a Bearer token only to the configured API', async () => {
  const { auth, calls } = fixture((url, init) => {
    assert.equal(url, `${HTTPS_API}/auth/me`);
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
    // Native fetch rejects a redirect when redirect is set to error.
    throw new TypeError('synthetic redirect failure');
  }, { baseUrl: HTTPS_API, production: true });
  await expectError(auth.me(TOKEN), 'network');
  assert.equal(calls.length, 1);

  const redirected = fixture(() => ({ redirected: true, status: 200, ok: true, json: () => ({}) }));
  await expectError(redirected.auth.me(TOKEN), 'invalid_response', 200);
});

test('seeker signup normalizes input, filters form fields and returns separate credentials', async () => {
  const { auth, calls } = fixture(() => authResponse(201, {
    ...USER, passwordHash: 'synthetic-hash', _id: USER.id, __v: 0, token: TOKEN,
  }));
  const result = await auth.signup({ ...SIGNUP, role: ' seeker ', company: 'ignored',
    confirmPassword: PASSWORD, agreed: true, avatar: 'ignored', id: USER.id, passwordHash: 'ignored', metadata: {} });
  assert.deepEqual(result, { user: USER, token: TOKEN });
  const [call] = calls;
  assert.equal(call.url, `${LOCAL_API}/auth/signup`);
  assert.equal(call.method, 'POST');
  assert.deepEqual(call.headers, { Accept: 'application/json', 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(call.body), {
    name: USER.name, email: USER.email, password: PASSWORD, company: '', role: 'seeker',
  });
});

test('signup defaults omitted or empty-string roles and trims recruiter company', async () => {
  const recruiter = { ...USER, role: 'recruiter', company: 'Example Co' };
  const { auth, calls } = fixture((_, { body }) => authResponse(201, JSON.parse(body).role === 'recruiter' ? recruiter : USER));
  await auth.signup(SIGNUP);
  await auth.signup({ ...SIGNUP, role: '' });
  assert.deepEqual(await auth.signup({ ...SIGNUP, role: ' recruiter ', company: ' Example Co ' }), {
    user: recruiter, token: TOKEN,
  });
  assert.deepEqual(calls.map(({ body }) => {
    const { role, company } = JSON.parse(body);
    return [role, company];
  }), [['seeker', ''], ['seeker', ''], ['recruiter', 'Example Co']]);
});

test('signup rejects invalid fields and recruiter company before sending', async () => {
  const { auth, calls } = fixture(() => authResponse(201));
  for (const values of [{ name: '   ' }, { name: 'x'.repeat(101) }, { name: 9 }, { email: 'a@localhost' },
    { email: [] }, { password: {} }, { password: 'short' }, { role: 'admin' }, { role: ' ' },
    { role: 'Recruiter' }, { role: null }, { company: 1 }, { role: 'recruiter' },
    { role: 'recruiter', company: '  ' }, { role: 'recruiter', company: null }]) {
    await expectError(auth.signup({ ...SIGNUP, ...values }), 'validation');
  }
  await expectError(auth.signup([]), 'validation');
  await expectError(auth.signup({ ...SIGNUP, password: '😀😀' }), 'validation');
  assert.equal(calls.length, 0);
  await auth.signup({ ...SIGNUP, name: 'x'.repeat(100), password: '😀😀😀' });
  assert.equal(calls.length, 1);
});

test('signup and signin accept 72 UTF-8 bytes and reject 73 with multibyte passwords', async () => {
  const { auth, calls } = fixture((url) => authResponse(url.endsWith('/signup') ? 201 : 200));
  for (const password of ['x'.repeat(72), '😀'.repeat(18)]) {
    await auth.signup({ ...SIGNUP, password });
    await auth.signin({ ...SIGNIN, password });
  }
  for (const password of ['x'.repeat(73), `${'😀'.repeat(18)}x`]) {
    await expectError(auth.signup({ ...SIGNUP, password }), 'validation');
    await expectError(auth.signin({ ...SIGNIN, password }), 'validation');
  }
  assert.equal(calls.length, 4);
});

test('signin allows a nonempty short password and submits only normalized email and exact password', async () => {
  const { auth, calls } = fixture(() => authResponse(200, { ...USER, passwordHash: 'ignored' }));
  const password = ' x ';
  assert.deepEqual(await auth.signin({ ...SIGNIN, password, role: 'recruiter', token: TOKEN }), { user: USER, token: TOKEN });
  const [call] = calls;
  assert.equal(call.url, `${LOCAL_API}/auth/signin`);
  assert.equal(call.method, 'POST');
  assert.deepEqual(call.headers, { Accept: 'application/json', 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(call.body), { email: USER.email, password });
  for (const input of [null, { ...SIGNIN, password: '' }, { ...SIGNIN, password: 1 }, { ...SIGNIN, email: 'bad' }]) {
    await expectError(auth.signin(input), 'validation');
  }
  assert.equal(calls.length, 1);
});

test('signin maps unknown-account and wrong-password responses to the same credential error', async () => {
  for (const message of ['unknown account', 'wrong password']) {
    const { auth } = fixture(() => Response.json({ message }, { status: 401 }));
    await assert.rejects(auth.signin(SIGNIN), {
      name: 'ApiError', status: 401, code: 'invalid_credentials', message: 'Invalid email or password.',
    });
  }
});

test('me sends an explicit Bearer token with no body and returns only the projected user', async () => {
  const { auth, calls } = fixture(() => Response.json({ success: true, user: { ...USER, __v: 0 } }));
  assert.deepEqual(await auth.me(TOKEN), { user: USER });
  const [call] = calls;
  assert.equal(call.url, `${LOCAL_API}/auth/me`);
  assert.equal(call.method, 'GET');
  assert.equal(Object.hasOwn(call, 'body'), false);
  assert.deepEqual(call.headers, { Accept: 'application/json', Authorization: `Bearer ${TOKEN}` });

  const extraToken = fixture(() => authResponse(200));
  assert.deepEqual(await extraToken.auth.me(TOKEN), { user: USER });
});

test('me rejects absent or malformed tokens locally and surfaces backend session rejection', async () => {
  const local = fixture(() => authResponse(200));
  for (const token of [undefined, null, '', '   ', 'bad', `${TOKEN}\n`, `Bearer ${TOKEN}`, 'x.y.', 'x.y.=']) {
    await expectError(local.auth.me(token), 'unauthenticated');
  }
  assert.equal(local.calls.length, 0);
  for (const message of ['Expired token', 'Invalid token', 'Account removed']) {
    const { auth } = fixture(() => Response.json({ message }, { status: 401 }));
    await expectError(auth.me(TOKEN), 'unauthenticated', 401);
  }
});

test('HTTP errors retain status and safe categories without reflecting response text', async () => {
  for (const [status, code] of [[400, 'validation'], [403, 'forbidden'], [409, 'duplicate_account'],
    [413, 'payload_too_large'], [429, 'rate_limited'], [500, 'server_error'], [503, 'unavailable'], [502, 'http_error']]) {
    const { auth, calls } = fixture(() => new Response(`<html>${PASSWORD} ${TOKEN} private database detail</html>`, { status }));
    await assert.rejects(auth.signup(SIGNUP), (error) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, status);
      assert.equal(error.code, code);
      assert.equal(error.cause, undefined);
      assert.doesNotMatch(`${error.stack} ${JSON.stringify(error)}`, /sample pass|synthetic\.header|<html>|private database detail/);
      return true;
    });
    assert.equal(calls.length, 1);
  }
  const throttled = fixture(() => Response.json({ status: 'error' }, { status: 429 }));
  await expectError(throttled.auth.signin(SIGNIN), 'rate_limited', 429);
  const unavailable = fixture(() => Response.json({ status: 'error' }, { status: 503 }));
  await expectError(unavailable.auth.me(TOKEN), 'unavailable', 503);
});

test('success requires the exact status, parseable JSON and the expected envelope', async () => {
  const malformedResponse = fixture(() => undefined);
  await expectError(malformedResponse.auth.me(TOKEN), 'invalid_response');
  const wrongSignup = fixture(() => authResponse(200));
  await expectError(wrongSignup.auth.signup(SIGNUP), 'invalid_response', 200);
  const wrongSignin = fixture(() => authResponse(201));
  await expectError(wrongSignin.auth.signin(SIGNIN), 'invalid_response', 201);
  const noContent = fixture(() => new Response(null, { status: 204 }));
  await expectError(noContent.auth.me(TOKEN), 'invalid_response', 204);
  for (const body of ['', '{ broken', '<html>Loading</html>']) {
    const { auth } = fixture(() => new Response(body));
    await expectError(auth.signin(SIGNIN), 'invalid_response', 200);
  }
  for (const payload of [null, [], { success: false, user: USER, token: TOKEN }, { success: true },
    { success: true, user: USER }, { success: true, user: USER, token: 'malformed' }]) {
    const { auth } = fixture((url) => Response.json(payload, { status: url.endsWith('/signup') ? 201 : 200 }));
    await expectError(auth.signup(SIGNUP), 'invalid_response', 201);
    await expectError(auth.signin(SIGNIN), 'invalid_response', 200);
  }
});

test('public users require contract-compatible field types, roles, identifiers and timestamps', async () => {
  for (const values of [{ id: 'not-an-object-id' }, { id: `${USER.id}\n` }, { name: '' },
    { email: 'invalid' }, { role: 'admin' }, { company: null }, { role: 'recruiter', company: '' },
    { avatar: undefined }, { createdAt: 0 }, { createdAt: '2026-02-31T00:00:00.000Z' }]) {
    const { auth } = fixture(() => authResponse(200, { ...USER, ...values }));
    await expectError(auth.me(TOKEN), 'invalid_response', 200);
  }
});

test('fetch rejections become safe network errors and are never retried', async () => {
  const { auth, calls } = fixture(() => { throw new Error(`${PASSWORD} ${TOKEN}`); });
  await assert.rejects(auth.signup(SIGNUP), { name: 'ApiError', code: 'network', status: null,
    message: 'Could not reach the HireMinds API.' });
  assert.equal(calls.length, 1);
  const interruptedBody = fixture(() => new Response(new ReadableStream({
    start(controller) { controller.error(new TypeError(TOKEN)); },
  }), { status: 201 }));
  await assert.rejects(interruptedBody.auth.signup(SIGNUP), { name: 'ApiError', code: 'network', status: 201,
    message: 'Could not read the complete HireMinds API response.' });
  assert.equal(interruptedBody.calls.length, 1);
});

test('the timeout aborts a pending fetch or body read, with no replay', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const respond of [() => new Promise(() => {}), () => ({ status: 201, ok: true,
    json: () => new Promise(() => {}) })]) {
    const { auth, calls } = fixture(respond, { timeoutMs: 20 });
    const controller = new AbortController();
    const result = auth.signup(SIGNUP, { signal: controller.signal });
    await Promise.resolve();
    t.mock.timers.tick(20);
    await expectError(result, 'timeout');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].signal.aborted, true);
    assert.deepEqual(getEventListeners(controller.signal, 'abort'), []);
  }
});

test('caller cancellation works before fetch, during fetch and during response parsing', async () => {
  for (const stage of ['before', 'fetch', 'body']) {
    const controller = new AbortController();
    const never = () => new Promise(() => {});
    let startBody;
    const bodyStarted = new Promise((resolve) => { startBody = resolve; });
    const { auth, calls } = fixture(() => stage === 'body' ? {
      status: 200, ok: true, json() { startBody(); return never(); },
    } : never());
    if (stage === 'before') controller.abort();
    const result = auth.me(TOKEN, { signal: controller.signal });
    if (stage === 'body') await bodyStarted;
    controller.abort(new Error(TOKEN));
    await assert.rejects(result, { name: 'ApiError', code: 'cancelled', status: null,
      message: 'The request was cancelled.' });
    assert.equal(calls.length, stage === 'before' ? 0 : 1);
    if (calls.length) assert.equal(calls[0].signal.aborted, true);
    assert.deepEqual(getEventListeners(controller.signal, 'abort'), []);
  }
});

test('completed requests clear their deadline and remove the caller listener', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const status of [200, 503]) {
    const { auth, calls } = fixture(() => authResponse(status), { timeoutMs: 20 });
    const controller = new AbortController();
    const result = auth.me(TOKEN, { signal: controller.signal });
    if (status === 200) await result;
    else await expectError(result, 'unavailable', 503);
    assert.deepEqual(getEventListeners(controller.signal, 'abort'), []);
    controller.abort();
    t.mock.timers.tick(20);
    assert.equal(calls[0].signal.aborted, false);
  }
});
