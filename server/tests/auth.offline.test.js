const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { gzipSync, deflateSync } = require('node:zlib');
const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const authRoutes = require('../src/routes/auth');
const User = require('../src/models/User');
const { generateToken, ISSUER, AUDIENCE, ALGORITHM } = require('../src/utils/jwt');
const { hashPassword } = require('../src/utils/password');
const { resetLimiters } = require('../src/middleware/authRateLimiter');
const { errorHandler, notFound } = require('../src/middleware/errorHandler');

const TEST_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const VALID_OBJECT_ID = '507f1f77bcf86cd799439011';

// Ephemeral Express test server
function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
  app.post('/_test/request', (req, res) => res.json({
    body: req.body,
    query: req.query,
    ip: req.ip,
    socketIp: req.socket.remoteAddress,
    ips: req.ips,
  }));
  app.use('/api/auth', authRoutes);
  app.use(notFound);
  app.use(errorHandler);
  return app;
}

function makeRequest(server, options, body = null) {
  return new Promise((resolve, reject) => {
    const port = server.address().port;
    const reqOptions = {
      hostname: '127.0.0.1',
      port,
      path: options.path,
      method: options.method || 'GET',
      headers: options.rawHeaders || {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    };

    const req = http.request(reqOptions, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(data);
        } catch {
          json = data;
        }
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: json,
        });
      });
    });

    req.on('error', reject);

    if (body !== null) {
      if (typeof body === 'string' || Buffer.isBuffer(body)) {
        req.write(body);
      } else {
        req.write(JSON.stringify(body));
      }
    }
    req.end();
  });
}

function assertRateLimitHeaders(response, limit, windowSeconds, remaining) {
  const { headers } = response;
  assert.equal(headers['ratelimit-limit'], String(limit));
  assert.equal(headers['ratelimit-remaining'], String(remaining));
  assert.equal(headers['ratelimit-policy'], `${limit};w=${windowSeconds}`);
  for (const name of response.status === 429 ? ['ratelimit-reset', 'retry-after'] : ['ratelimit-reset']) {
    assert.match(headers[name], /^\d+$/);
    assert.ok(Number(headers[name]) > 0 && Number(headers[name]) <= windowSeconds, `${name} must be within the configured window`);
  }
}

test('Offline Auth Test Suite', async (t) => {
  let server;
  let savedEnv;
  let originalReadyState;
  let originalFindOne;
  let originalFindById;
  let originalSave;
  let originalInit;
  const originalDb = User.db.db;
  const emailIndex = { key: { email: 1 }, unique: true };
  const credentials = { email: 'person@example.com', password: 'Password123' };
  const registration = { ...credentials, name: 'Person', role: 'seeker' };
  const post = (route, body) => makeRequest(server, { path: '/api/auth/' + route, method: 'POST' }, body);
  let indexes;

  t.before(() => {
    savedEnv = {
      JWT_SECRET: process.env.JWT_SECRET,
      JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN,
    };

    originalReadyState = mongoose.connection.readyState;
    originalFindOne = User.findOne;
    originalFindById = User.findById;
    originalSave = User.prototype.save;
    originalInit = User.init;

    // Simulate connected database by default in mocks
    Object.defineProperty(mongoose.connection, 'readyState', {
      value: 1,
      configurable: true,
      writable: true,
    });

    User.init = async () => {};

    const app = createTestApp();
    server = http.createServer(app);
    return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  });

  t.after(() => {
    if (savedEnv.JWT_SECRET !== undefined) {
      process.env.JWT_SECRET = savedEnv.JWT_SECRET;
    } else {
      delete process.env.JWT_SECRET;
    }

    if (savedEnv.JWT_EXPIRES_IN !== undefined) {
      process.env.JWT_EXPIRES_IN = savedEnv.JWT_EXPIRES_IN;
    } else {
      delete process.env.JWT_EXPIRES_IN;
    }

    Object.defineProperty(mongoose.connection, 'readyState', {
      value: originalReadyState,
      configurable: true,
      writable: true,
    });

    User.findOne = originalFindOne;
    User.findById = originalFindById;
    User.prototype.save = originalSave;
    User.init = originalInit;

    User.db.db = originalDb;
    return new Promise((resolve) => server.close(resolve));
  });

  t.beforeEach(() => {
    indexes = [emailIndex];
    User.db.db = { runCursorCommand(command, options) {
      assert.equal(command.listIndexes, User.collection.collectionName);
      assert.equal(command.includeBuildUUIDs, true);
      assert.equal(command.maxTimeMS, 5000);
      assert.equal(options.readPreference, 'primary');
      return { toArray: async () => indexes };
    } };
    resetLimiters();
    process.env.JWT_SECRET = TEST_SECRET;
    delete process.env.JWT_EXPIRES_IN;
    mongoose.connection.readyState = 1;
    User.findOne = originalFindOne;
    User.findById = originalFindById;
    User.prototype.save = originalSave;
    User.init = originalInit;
  });

  // ============================================
  // SIGNUP TESTS
  // ============================================

  await t.test('1. Signup rejects missing request body or non-object body', async () => {
    const resEmpty = await makeRequest(server, { method: 'POST', path: '/api/auth/signup', headers: { 'Content-Type': 'text/plain' } }, '');
    assert.strictEqual(resEmpty.status, 400);

    const resArray = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, []);
    assert.strictEqual(resArray.status, 400);
  });

  await t.test('2. Signup rejects unexpected or privilege-related fields (mass-assignment guard)', async () => {
    const res = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, {
      name: 'Hacker User',
      email: 'hacker@example.com',
      password: 'password123',
      role: 'seeker',
      isAdmin: true, // Unexpected field
    });

    assert.strictEqual(res.status, 400);
    assert.match(res.body.message, /Unexpected field/);
  });

  await t.test('3. Signup rejects non-string credentials and NoSQL injection attempts', async () => {
    const resObj = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, {
      name: 'User',
      email: { $gt: '' }, // Object injection
      password: 'password123',
    });
    assert.strictEqual(resObj.status, 400);

    const resNum = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, {
      name: 12345,
      email: 'user@example.com',
      password: 'password123',
    });
    assert.strictEqual(resNum.status, 400);
  });

  await t.test('4. Signup rejects invalid name, email, or password', async () => {
    // Empty name
    const resName = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, {
      name: '   ',
      email: 'test@example.com',
      password: 'password123',
    });
    assert.strictEqual(resName.status, 400);

    resetLimiters();
    // Invalid email
    const resEmail = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, {
      name: 'Test User',
      email: 'invalid-email',
      password: 'password123',
    });
    assert.strictEqual(resEmail.status, 400);

    resetLimiters();
    // Short password (< 6 chars)
    const resShortPw = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, {
      name: 'Test User',
      email: 'test@example.com',
      password: '12345',
    });
    assert.strictEqual(resShortPw.status, 400);

    resetLimiters();
    // Password > 72 bytes
    const resLongPw = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, {
      name: 'Test User',
      email: 'test@example.com',
      password: 'A'.repeat(73),
    });
    assert.strictEqual(resLongPw.status, 400);
  });

  await t.test('5. Signup rejects unsupported roles and recruiter without company', async () => {
    // Unsupported role (admin)
    const resAdmin = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, {
      name: 'Admin User',
      email: 'admin@example.com',
      password: 'password123',
      role: 'admin',
    });
    assert.strictEqual(resAdmin.status, 400);

    resetLimiters();
    // Recruiter without company
    const resRecruiterNoCo = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, {
      name: 'Recruiter User',
      email: 'recruiter@example.com',
      password: 'password123',
      role: 'recruiter',
      company: '',
    });
    assert.strictEqual(resRecruiterNoCo.status, 400);
  });

  await t.test('6. Signup returns 503 when database is unavailable', async (t) => {
    mongoose.connection.readyState = 0; // Disconnected
    const inspectIndexes = t.mock.method(User.db.db, 'runCursorCommand');

    const res = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, {
      name: 'Test User',
      email: 'test@example.com',
      password: 'password123',
      role: 'seeker',
    });

    assert.strictEqual(res.status, 503);
    assert.match(res.body.message, /Database service is currently unavailable/);
    assert.equal(inspectIndexes.mock.callCount(), 0);
  });

  await t.test('7. Signup returns 500 when JWT configuration is broken before DB write', async () => {
    delete process.env.JWT_SECRET; // Break config

    const res = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, {
      name: 'Test User',
      email: 'test@example.com',
      password: 'password123',
      role: 'seeker',
    });

    assert.strictEqual(res.status, 500);
    assert.match(res.body.message, /Authentication service configuration error/);
  });

  await t.test('8. Signup returns 409 when email already exists', async () => {
    User.findOne = async () => ({ _id: VALID_OBJECT_ID, email: 'existing@example.com' });

    const res = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, {
      name: 'Existing User',
      email: 'existing@example.com',
      password: 'password123',
      role: 'seeker',
    });

    assert.strictEqual(res.status, 409);
    assert.match(res.body.message, /already exists/);
  });

  await t.test('9. Signup handles concurrent MongoDB duplicate key error (code 11000)', async () => {
    User.findOne = async () => null;
    User.prototype.save = async () => {
      const err = new Error('E11000 duplicate key error');
      err.code = 11000;
      throw err;
    };

    const res = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, {
      name: 'Race User',
      email: 'race@example.com',
      password: 'password123',
      role: 'seeker',
    });

    assert.strictEqual(res.status, 409);
    assert.match(res.body.message, /already exists/);
  });

  await t.test('10. Successful mocked signup returns 201 with safe user and token', async () => {
    User.findOne = async () => null;
    User.prototype.save = async function () {
      return this;
    };

    const res = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, {
      name: 'Successful Seeker',
      email: 'seeker@example.com',
      password: 'password123',
      role: 'seeker',
    });

    assert.strictEqual(res.status, 201);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(typeof res.body.token, 'string');
    assert.strictEqual(res.body.user.name, 'Successful Seeker');
    assert.strictEqual(res.body.user.email, 'seeker@example.com');
    assert.strictEqual(res.body.user.role, 'seeker');
    assert.strictEqual(res.body.user.passwordHash, undefined);
    assert.strictEqual(res.body.user._id, undefined);
  });

  await t.test('Successful recruiter signup returns normalized public data and a signed token', async t => {
    const email = 'recruiter@example.test';
    const createdAt = new Date('2026-01-01T00:00:00.000Z');
    const verifyIndex = t.mock.method(User.db.db, 'runCursorCommand');
    const lookup = t.mock.method(User, 'findOne', async () => null);
    const save = t.mock.method(User.prototype, 'save', async function () {
      assert.equal(verifyIndex.mock.callCount(), 1);
      this.createdAt = createdAt;
      this.__v = 0;
      return this;
    });
    const res = await post('signup', {
      ...registration,
      name: ' Example Recruiter ',
      email: ' Recruiter@Example.Test ',
      role: 'recruiter',
      company: ' Example Company ',
    });

    assert.equal(res.status, 201);
    assert.equal(verifyIndex.mock.callCount(), 1);
    assert.equal(lookup.mock.callCount(), 1);
    assert.deepEqual(lookup.mock.calls[0].arguments[0], { email });
    assert.equal(save.mock.callCount(), 1);
    const saved = save.mock.calls[0].this;
    assert.equal(saved.email, email);
    assert.equal(saved.role, 'recruiter');
    assert.equal(saved.company, 'Example Company');
    assert.equal(bcrypt.getRounds(saved.passwordHash), 12);
    assert.equal(await bcrypt.compare(registration.password, saved.passwordHash), true);
    assert.deepEqual(Object.keys(res.body).sort(), ['success', 'token', 'user']);
    assert.equal(res.body.success, true);
    assert.deepEqual(res.body.user, {
      id: saved._id.toString(),
      name: 'Example Recruiter',
      email,
      role: 'recruiter',
      company: 'Example Company',
      avatar: '',
      createdAt: createdAt.toISOString(),
    });
    const claims = jwt.verify(res.body.token, TEST_SECRET, {
      algorithms: [ALGORITHM], issuer: ISSUER, audience: AUDIENCE,
    });
    assert.equal(claims.sub, saved._id.toString());
    assert.equal(claims.iss, ISSUER);
    assert.equal(claims.aud, AUDIENCE);
    assert.ok(Number.isInteger(claims.iat));
    assert.equal(claims.exp - claims.iat, 24 * 60 * 60);
  });

  // ============================================
  // SIGNIN TESTS
  // ============================================

  await t.test('11. Signin rejects missing or invalid input types', async () => {
    const resEmpty = await makeRequest(server, { method: 'POST', path: '/api/auth/signin' }, {});
    assert.strictEqual(resEmpty.status, 400);

    const resNonString = await makeRequest(server, { method: 'POST', path: '/api/auth/signin' }, {
      email: { $gt: '' },
      password: 'password123',
    });
    assert.strictEqual(resNonString.status, 400);
  });

  await t.test('12. Signin rejects nonexistent account with generic 401', async (t) => {
    const comparison = t.mock.method(bcrypt, 'compare');
    User.findOne = () => ({
      select: async () => null,
    });

    const res = await makeRequest(server, { method: 'POST', path: '/api/auth/signin' }, {
      email: 'nonexistent@example.com',
      password: 'password123',
    });

    assert.strictEqual(res.status, 401);
    assert.strictEqual(res.body.message, 'Invalid email or password');
    assert.equal(comparison.mock.callCount(), 1);
    const [candidate, hash] = comparison.mock.calls[0].arguments;
    assert.equal(candidate, 'password123');
    assert.equal(bcrypt.getRounds(hash), 12);
    assert.equal(await bcrypt.compare('HireMinds dummy comparison fixture', hash), true);
  });

  await t.test('13. Signin rejects incorrect password with generic 401', async () => {
    const hash = await hashPassword('CorrectPassword123');
    User.findOne = () => ({
      select: async () => ({
        _id: new mongoose.Types.ObjectId(VALID_OBJECT_ID),
        name: 'Jane Doe',
        email: 'user@example.com',
        role: 'seeker',
        passwordHash: hash,
        toJSON: () => ({ id: VALID_OBJECT_ID, name: 'Jane Doe', email: 'user@example.com', role: 'seeker' }),
      }),
    });

    const res = await makeRequest(server, { method: 'POST', path: '/api/auth/signin' }, {
      email: 'user@example.com',
      password: 'WrongPassword!',
    });

    assert.strictEqual(res.status, 401);
    assert.strictEqual(res.body.message, 'Invalid email or password');
  });

  await t.test('14. Successful mocked signin returns 200 with token and safe user', async () => {
    const hash = await hashPassword('CorrectPassword123');
    User.findOne = () => ({
      select: async () => ({
        _id: new mongoose.Types.ObjectId(VALID_OBJECT_ID),
        name: 'Jane Doe',
        email: 'user@example.com',
        role: 'seeker',
        passwordHash: hash,
        toJSON: () => ({ id: VALID_OBJECT_ID, name: 'Jane Doe', email: 'user@example.com', role: 'seeker' }),
      }),
    });

    const res = await makeRequest(server, { method: 'POST', path: '/api/auth/signin' }, {
      email: 'user@example.com',
      password: 'CorrectPassword123',
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(typeof res.body.token, 'string');
    assert.strictEqual(res.body.user.email, 'user@example.com');
    assert.strictEqual(res.body.user.passwordHash, undefined);
  });

  // ============================================
  // AUTHENTICATION MIDDLEWARE & CURRENT USER TESTS
  // ============================================

  await t.test('15. Middleware rejects missing or malformed Authorization header', async () => {
    // Missing header
    const resMissing = await makeRequest(server, { method: 'GET', path: '/api/auth/me' });
    assert.strictEqual(resMissing.status, 401);
    assert.match(resMissing.headers['www-authenticate'], /Bearer error="missing_token"/);

    // Unsupported scheme
    const resBasic = await makeRequest(server, { method: 'GET', path: '/api/auth/me', headers: { Authorization: 'Basic dXNlcjpwYXNz' } });
    assert.strictEqual(resBasic.status, 401);
    assert.match(resBasic.headers['www-authenticate'], /Bearer error="invalid_token"/);
  });

  await t.test('16. Middleware rejects expired or invalid tokens', async () => {
    const expiredToken = jwt.sign(
      { sub: VALID_OBJECT_ID },
      TEST_SECRET,
      { algorithm: ALGORITHM, expiresIn: '-1s', issuer: ISSUER, audience: AUDIENCE }
    );

    const res = await makeRequest(server, {
      method: 'GET',
      path: '/api/auth/me',
      headers: { Authorization: `Bearer ${expiredToken}` },
    });

    assert.strictEqual(res.status, 401);
    assert.match(res.body.message, /Invalid, expired, or tampered/);
  });

  await t.test('17. Middleware returns 503 when database is unavailable', async (t) => {
    const validToken = generateToken(VALID_OBJECT_ID);
    mongoose.connection.readyState = 0; // Disconnected
    const lookup = t.mock.method(User, 'findById', async () => null);

    const res = await makeRequest(server, {
      method: 'GET',
      path: '/api/auth/me',
      headers: { Authorization: `Bearer ${validToken}` },
    });

    assert.strictEqual(res.status, 503);
    assert.match(res.body.message, /Database service is currently unavailable/);
    assert.equal(lookup.mock.callCount(), 0);
  });

  await t.test('18. Middleware rejects nonexistent or deleted user with 401', async () => {
    const validToken = generateToken(VALID_OBJECT_ID);
    User.findById = async () => null;

    const res = await makeRequest(server, {
      method: 'GET',
      path: '/api/auth/me',
      headers: { Authorization: `Bearer ${validToken}` },
    });

    assert.strictEqual(res.status, 401);
    assert.match(res.body.message, /no longer exists/);
  });

  await t.test('19. GET /api/auth/me returns 200 with safe user on valid token', async () => {
    const validToken = generateToken(VALID_OBJECT_ID);
    User.findById = async () => ({
      _id: new mongoose.Types.ObjectId(VALID_OBJECT_ID),
      name: 'Current User',
      email: 'current@example.com',
      role: 'seeker',
      company: '',
      avatar: '',
      createdAt: new Date().toISOString(),
    });

    const res = await makeRequest(server, {
      method: 'GET',
      path: '/api/auth/me',
      headers: { Authorization: `Bearer ${validToken}` },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.user.name, 'Current User');
    assert.strictEqual(res.body.user.email, 'current@example.com');
    assert.strictEqual(res.body.user.id, VALID_OBJECT_ID);
    assert.strictEqual(res.body.user.passwordHash, undefined);
  });

  // ============================================
  // RATE LIMITING TESTS
  // ============================================

  await t.test('20. Signin rate limiter blocks requests exceeding configured limit (HTTP 429)', async () => {
    User.findOne = () => ({
      select: async () => null,
    });

    // Make 10 requests (the limit)
    for (let i = 0; i < 10; i++) {
      const res = await makeRequest(server, { method: 'POST', path: '/api/auth/signin' }, {
        email: 'limit@example.com',
        password: 'password123',
      });
      assert.strictEqual(res.status, 401);
      assertRateLimitHeaders(res, 10, 900, 9 - i);
    }

    // 11th request must receive HTTP 429
    const blockedRes = await makeRequest(server, { method: 'POST', path: '/api/auth/signin' }, {
      email: 'limit@example.com',
      password: 'password123',
    });

    assert.strictEqual(blockedRes.status, 429);
    assert.match(blockedRes.body.message, /Too many signin attempts/);
    assert.deepEqual(blockedRes.body, {
      status: 'error',
      message: 'Too many signin attempts from this IP address. Please try again after 15 minutes.',
    });
    assertRateLimitHeaders(blockedRes, 10, 900, 0);
    const signupRes = await post('signup', {});
    assert.equal(signupRes.status, 400);
    assertRateLimitHeaders(signupRes, 5, 3600, 4);
  });

  await t.test('21. Signup rate limiter blocks requests exceeding configured limit (HTTP 429)', async () => {
    User.findOne = async () => ({ _id: VALID_OBJECT_ID });

    // Make 5 requests (the limit)
    for (let i = 0; i < 5; i++) {
      const res = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, {
        name: 'User',
        email: 'existing@example.com',
        password: 'password123',
        role: 'seeker',
      });
      assert.strictEqual(res.status, 409);
      assertRateLimitHeaders(res, 5, 3600, 4 - i);
    }

    // 6th request must receive HTTP 429
    const blockedRes = await makeRequest(server, { method: 'POST', path: '/api/auth/signup' }, {
      name: 'User',
      email: 'existing@example.com',
      password: 'password123',
      role: 'seeker',
    });

    assert.strictEqual(blockedRes.status, 429);
    assert.match(blockedRes.body.message, /Too many accounts created/);
    assert.deepEqual(blockedRes.body, {
      status: 'error',
      message: 'Too many accounts created from this IP address. Please try again after an hour.',
    });
    assertRateLimitHeaders(blockedRes, 5, 3600, 0);
    const signinRes = await post('signin', {});
    assert.equal(signinRes.status, 400);
    assertRateLimitHeaders(signinRes, 10, 900, 9);
  });

  await t.test('Untrusted forwarded address leaves the socket IP and rate-limit identity intact', async () => {
    const headers = { 'X-Forwarded-For': '192.0.2.20' };
    const probe = await makeRequest(server, { method: 'POST', path: '/_test/request', headers }, {});
    assert.equal(probe.status, 200);
    assert.match(probe.body.socketIp, /^(?:::ffff:)?127\.0\.0\.1$/i);
    assert.equal(probe.body.ip, probe.body.socketIp);
    assert.deepEqual(probe.body.ips, []);

    const first = await post('signup', {});
    assert.equal(first.status, 400);
    assertRateLimitHeaders(first, 5, 3600, 4);
    const forwarded = await makeRequest(server, { method: 'POST', path: '/api/auth/signup', headers }, {});
    assert.equal(forwarded.status, 400);
    assertRateLimitHeaders(forwarded, 5, 3600, 3);
  });

  async function assertSignupStopsAtIndexCheck(t) {
    const lookup = t.mock.method(User, 'findOne', async () => null);
    const save = t.mock.method(User.prototype, 'save', async () => {});
    const res = await post('signup', registration);
    assert.equal(res.status, 503);
    assert.deepEqual(res.body, {
      status: 'error',
      message: 'Database index configuration is unavailable.',
    });
    assert.equal(lookup.mock.callCount(), 0);
    assert.equal(save.mock.callCount(), 0);
  }

  for (const [name, entries] of Object.entries({
    missing: [], nonunique: [{ key: { email: 1 } }],
    compound: [{ ...emailIndex, key: { email: 1, role: 1 } }],
    sparse: [{ ...emailIndex, sparse: true }],
    partial: [{ ...emailIndex, partialFilterExpression: { role: 'seeker' } }],
    collation: [{ ...emailIndex, collation: { locale: 'en' } }],
    unfinished: [{ spec: emailIndex, buildUUID: 'building' }],
  })) {
    await t.test('Signup refuses ' + name + ' email index', async (t) => {
      indexes = entries;
      await assertSignupStopsAtIndexCheck(t);
    });
  }

  await t.test('Index inspection failure prevents signup', async (t) => {
    User.db.db.runCursorCommand = () => ({
      toArray: async () => { throw new Error('private detail'); },
    });
    await assertSignupStopsAtIndexCheck(t);
  });

  await t.test('Signing failure during a disconnect returns 500 without persistence', async (t) => {
    User.findOne = async () => null;
    const save = t.mock.method(User.prototype, 'save', async () => {});
    const sign = t.mock.method(jwt, 'sign', () => {
      mongoose.connection.readyState = 0;
      throw new Error('private detail');
    });
    const res = await post('signup', registration);
    assert.equal(res.status, 500);
    assert.equal(sign.mock.callCount(), 1);
    assert.equal(save.mock.callCount(), 0);
    assert.doesNotMatch(JSON.stringify(res.body), /private detail|stack/);
  });

  for (const exists of [false, true]) {
    await t.test('Bcrypt failure returns 500 with account present = ' + exists, async (t) => {
      const user = exists ? { passwordHash: await hashPassword(credentials.password) } : null;
      User.findOne = () => ({ select: async () => user });
      t.mock.method(bcrypt, 'compare', () => { throw new Error('private detail'); });
      const res = await post('signin', credentials);
      assert.equal(res.status, 500);
      assert.doesNotMatch(JSON.stringify(res.body), /private detail|stack/);
    });
  }

  await t.test('Signin checks database readiness before lookup', async (t) => {
    mongoose.connection.readyState = 0;
    const lookup = t.mock.method(User, 'findOne', () => ({ select: async () => null }));
    const res = await post('signin', credentials);
    assert.equal(res.status, 503);
    assert.match(res.body.message, /Database service is currently unavailable/);
    assert.equal(lookup.mock.callCount(), 0);
  });

  const lookupFailures = [
    { name: 'driver connection loss', state: 0, status: 503, error: new mongoose.mongo.MongoNotConnectedError('private detail') },
    { name: 'Mongoose server selection failure', state: 1, status: 503, error: new mongoose.Error.MongooseServerSelectionError('private detail') },
    { name: 'network failure', state: 1, status: 503, error: new mongoose.mongo.MongoNetworkError('private detail') },
    { name: 'query timeout', state: 1, status: 503, error: new mongoose.mongo.MongoServerError({ code: 50, errmsg: 'private detail' }) },
    { name: 'unexpected error while connected', state: 1, status: 500, error: new Error('private detail') },
    { name: 'unexpected error while disconnected', state: 0, status: 500, error: new Error('private detail') },
  ];
  for (const route of ['signup', 'signin', 'me']) {
    for (const { name, state, status, error } of lookupFailures) {
      await t.test(route + ' handles ' + name + ' during lookup', async (t) => {
        function fail() {
          mongoose.connection.readyState = state;
          throw error;
        }
        const lookup = () => {
          return route === 'signin' ? { select: fail } : fail();
        };
        const query = t.mock.method(User, route === 'me' ? 'findById' : 'findOne', lookup);
        const res = route === 'me' ? await makeRequest(server, { path: '/api/auth/me',
          headers: { Authorization: 'bearer ' + generateToken(VALID_OBJECT_ID) } }) :
          await post(route, route === 'signup' ? registration : credentials);
        assert.equal(query.mock.callCount(), 1);
        assert.equal(query.mock.calls[0].arguments[2].maxTimeMS, 5000);
        assert.equal(res.status, status);
        assert.doesNotMatch(JSON.stringify(res.body), /private detail|stack/);
      });
    }
  }

  await t.test('Duplicate authorization fields receive a Bearer challenge', async (t) => {
    const bearer = 'Bearer ' + generateToken(VALID_OBJECT_ID);
    const lookup = t.mock.method(User, 'findById', async () => ({
      _id: new mongoose.Types.ObjectId(VALID_OBJECT_ID),
      name: 'Current User',
      email: credentials.email,
      role: 'seeker',
    }));
    const single = await makeRequest(server, { path: '/api/auth/me', rawHeaders:
      ['Host', 'localhost', 'Authorization', bearer] });
    assert.equal(single.status, 200);
    assert.equal(single.body.user.id, VALID_OBJECT_ID);
    assert.equal(lookup.mock.callCount(), 1);
    const res = await makeRequest(server, { path: '/api/auth/me', rawHeaders:
      ['Host', 'localhost', 'Authorization', bearer, 'aUtHoRiZaTiOn', bearer] });
    assert.equal(res.status, 401);
    assert.match(res.headers['www-authenticate'], /invalid_token/);
    assert.equal(lookup.mock.callCount(), 1);
  });

  for (const mode of ['production', 'development']) {
    await t.test('Auth fallback sanitizes errors in ' + mode, async (t) => {
      const originalMode = process.env.NODE_ENV;
      t.after(() => {
        if (originalMode === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = originalMode;
      });
      process.env.NODE_ENV = mode;
      const app = express();
      app.get('/api/auth/error', () => { throw new Error('private detail'); });
      app.use(errorHandler);
      const listener = app.listen(0, '127.0.0.1');
      await require('node:events').once(listener, 'listening');
      t.after(() => new Promise(resolve => listener.close(resolve)));
      const res = await makeRequest(listener, { path: '/API/AUTH/error' });
      assert.equal(res.status, 500);
      assert.doesNotMatch(JSON.stringify(res.body), /private detail|stack/);
    });
  }

  await t.test('Oversized JSON receives 413', async () => {
    const res = await post('signin', { data: 'synthetic-private-marker' + 'a'.repeat(110000) });
    assert.equal(res.status, 413);
    assert.match(res.headers['content-type'], /^application\/json\b/);
    assert.deepEqual(res.body, {
      status: 'error',
      message: 'Request payload exceeds allowable size limit.',
    });
    assert.doesNotMatch(JSON.stringify(res.body), /synthetic-private-marker|stack|entity\.too\.large/);
  });

  await t.test('Express decodes nested extended form fields and nested query parameters', async () => {
    const res = await makeRequest(server, {
      method: 'POST',
      path: '/_test/request?filter%5Brole%5D=recruiter',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    }, new URLSearchParams({ 'profile[name]': 'Example' }).toString());
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.body, { profile: { name: 'Example' } });
    assert.deepEqual(res.body.query, { filter: { role: 'recruiter' } });
  });

  for (const [encoding, compress] of [['gzip', gzipSync], ['deflate', deflateSync]]) {
    await t.test(`Express decodes ${encoding}-compressed JSON`, async () => {
      const payload = { profile: { name: 'Example' } };
      const res = await makeRequest(server, {
        method: 'POST',
        path: '/_test/request',
        headers: { 'Content-Encoding': encoding },
      }, compress(JSON.stringify(payload)));
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.body, payload);
    });
  }

  await t.test('22. Health endpoint remains operational and unaffected by rate limiting', async () => {
    const res = await makeRequest(server, { method: 'GET', path: '/api/health' });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.status, 'ok');
  });

  await t.test('23. 404 behavior remains operational for undefined routes', async () => {
    const res = await makeRequest(server, { method: 'GET', path: '/api/nonexistent-route' });
    assert.strictEqual(res.status, 404);
    assert.match(res.body.message, /Not Found/);
  });

  await t.test('24. Malformed JSON receives a safe 400 error without exposing stack traces', async () => {
    const res = await makeRequest(server, {
      method: 'POST',
      path: '/api/auth/signin',
      headers: { 'Content-Type': 'application/json' },
    }, '{ invalid json syntax ');

    assert.strictEqual(res.status, 400);
    assert.match(res.body.message, /Malformed JSON/);
    assert.strictEqual(res.body.stack, undefined);
  });
});
