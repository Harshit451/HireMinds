const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { generateToken, verifyToken, validateAuthConfig, ISSUER, AUDIENCE, ALGORITHM, MAX_EXPIRES_IN_SECONDS } = require('../src/utils/jwt');

// 64-character hexadecimal test secrets (32 bytes entropy)
const VALID_TEST_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const ALT_TEST_SECRET = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

// Standard 24-character hex MongoDB ObjectId test string
const VALID_OBJECT_ID = '507f1f77bcf86cd799439011';

// Setup and teardown helpers to isolate process.env modifications
function setupEnv() {
  process.env.JWT_SECRET = VALID_TEST_SECRET;
  delete process.env.JWT_EXPIRES_IN;
}

function restoreEnv(savedSecret, savedExpiresIn) {
  if (savedSecret !== undefined) {
    process.env.JWT_SECRET = savedSecret;
  } else {
    delete process.env.JWT_SECRET;
  }

  if (savedExpiresIn !== undefined) {
    process.env.JWT_EXPIRES_IN = savedExpiresIn;
  } else {
    delete process.env.JWT_EXPIRES_IN;
  }
}

test('1. A valid MongoDB ObjectId produces a signed JWT', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const objectId = new mongoose.Types.ObjectId(VALID_OBJECT_ID);
  const token = generateToken(objectId);

  assert.strictEqual(typeof token, 'string');
  assert.strictEqual(token.split('.').length, 3);

  restoreEnv(origSecret, origExpiresIn);
});

test('2. A valid ObjectId string produces a signed JWT', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const token = generateToken(VALID_OBJECT_ID);
  assert.strictEqual(typeof token, 'string');
  assert.strictEqual(token.split('.').length, 3);

  restoreEnv(origSecret, origExpiresIn);
});

test('3. A valid token can be verified', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const token = generateToken(VALID_OBJECT_ID);
  const claims = verifyToken(token);

  assert.ok(claims !== null);
  assert.strictEqual(typeof claims, 'object');

  restoreEnv(origSecret, origExpiresIn);
});

test('4. Verified subject matches the original user ID', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const token = generateToken(VALID_OBJECT_ID);
  const claims = verifyToken(token);

  assert.strictEqual(claims.sub, VALID_OBJECT_ID);

  restoreEnv(origSecret, origExpiresIn);
});

test('5. Token uses HS256', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const token = generateToken(VALID_OBJECT_ID);
  const decodedHeader = jwt.decode(token, { complete: true }).header;

  assert.strictEqual(decodedHeader.alg, ALGORITHM);
  assert.strictEqual(decodedHeader.typ, 'JWT');

  restoreEnv(origSecret, origExpiresIn);
});

test('6. Token contains the expected issuer', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const token = generateToken(VALID_OBJECT_ID);
  const claims = verifyToken(token);

  assert.strictEqual(claims.iss, ISSUER);

  restoreEnv(origSecret, origExpiresIn);
});

test('7. Token contains the expected audience', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const token = generateToken(VALID_OBJECT_ID);
  const claims = verifyToken(token);

  assert.strictEqual(claims.aud, AUDIENCE);

  restoreEnv(origSecret, origExpiresIn);
});

test('8. Token contains an issued-at claim', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const token = generateToken(VALID_OBJECT_ID);
  const claims = verifyToken(token);

  assert.strictEqual(typeof claims.iat, 'number');
  assert.ok(claims.iat > 0);

  restoreEnv(origSecret, origExpiresIn);
});

test('9. Token contains an expiration claim', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const token = generateToken(VALID_OBJECT_ID);
  const claims = verifyToken(token);

  assert.strictEqual(typeof claims.exp, 'number');
  assert.ok(claims.exp > claims.iat);

  restoreEnv(origSecret, origExpiresIn);
});

test('10. Default expiration is 24 hours', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const token = generateToken(VALID_OBJECT_ID);
  const claims = verifyToken(token);

  const duration = claims.exp - claims.iat;
  assert.strictEqual(duration, 86400); // 24 hours in seconds

  restoreEnv(origSecret, origExpiresIn);
});

test('11. Valid shorter expiration configuration works', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();
  process.env.JWT_EXPIRES_IN = '1h';

  const token = generateToken(VALID_OBJECT_ID);
  const claims = verifyToken(token);

  const duration = claims.exp - claims.iat;
  assert.strictEqual(duration, 3600); // 1 hour in seconds

  restoreEnv(origSecret, origExpiresIn);
});

test('12. Expired tokens are rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  // Create an already-expired token directly
  const expiredToken = jwt.sign(
    { sub: VALID_OBJECT_ID },
    VALID_TEST_SECRET,
    {
      algorithm: ALGORITHM,
      expiresIn: '-1s',
      issuer: ISSUER,
      audience: AUDIENCE,
    }
  );

  const result = verifyToken(expiredToken);
  assert.strictEqual(result, null);

  restoreEnv(origSecret, origExpiresIn);
});

test('13. Tampered tokens are rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const token = generateToken(VALID_OBJECT_ID);
  const parts = token.split('.');

  // Alter payload byte
  const tamperedPayload = Buffer.from('{"sub":"507f1f77bcf86cd799439099"}').toString('base64url');
  const tamperedToken = `${parts[0]}.${tamperedPayload}.${parts[2]}`;

  assert.strictEqual(verifyToken(tamperedToken), null);

  restoreEnv(origSecret, origExpiresIn);
});

test('14. Tokens signed with a different secret are rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  // Token signed with alternate secret
  const foreignToken = jwt.sign(
    { sub: VALID_OBJECT_ID },
    ALT_TEST_SECRET,
    {
      algorithm: ALGORITHM,
      expiresIn: '1h',
      issuer: ISSUER,
      audience: AUDIENCE,
    }
  );

  // Verifying against VALID_TEST_SECRET must reject
  assert.strictEqual(verifyToken(foreignToken), null);

  restoreEnv(origSecret, origExpiresIn);
});

test('15. Unsupported algorithms are rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  // Token signed with none or unsupported alg
  const noneToken = jwt.sign(
    { sub: VALID_OBJECT_ID, iss: ISSUER, aud: AUDIENCE },
    '',
    { algorithm: 'none', expiresIn: '1h' }
  );

  assert.strictEqual(verifyToken(noneToken), null);

  restoreEnv(origSecret, origExpiresIn);
});

test('16. Unsigned tokens are rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const unsignedToken = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(`{"sub":"${VALID_OBJECT_ID}"}`).toString('base64url')}.`;
  assert.strictEqual(verifyToken(unsignedToken), null);

  restoreEnv(origSecret, origExpiresIn);
});

test('17. Incorrect issuer is rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const badIssuerToken = jwt.sign(
    { sub: VALID_OBJECT_ID },
    VALID_TEST_SECRET,
    {
      algorithm: ALGORITHM,
      expiresIn: '1h',
      issuer: 'untrusted-issuer',
      audience: AUDIENCE,
    }
  );

  assert.strictEqual(verifyToken(badIssuerToken), null);

  restoreEnv(origSecret, origExpiresIn);
});

test('18. Incorrect audience is rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const badAudToken = jwt.sign(
    { sub: VALID_OBJECT_ID },
    VALID_TEST_SECRET,
    {
      algorithm: ALGORITHM,
      expiresIn: '1h',
      issuer: ISSUER,
      audience: 'untrusted-client',
    }
  );

  assert.strictEqual(verifyToken(badAudToken), null);

  restoreEnv(origSecret, origExpiresIn);
});

test('19. Missing expiration claim is rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  // Create token without exp claim
  const noExpToken = jwt.sign(
    { sub: VALID_OBJECT_ID, iat: Math.floor(Date.now() / 1000) },
    VALID_TEST_SECRET,
    {
      algorithm: ALGORITHM,
      issuer: ISSUER,
      audience: AUDIENCE,
    }
  );

  assert.strictEqual(verifyToken(noExpToken), null);

  restoreEnv(origSecret, origExpiresIn);
});

test('20. Missing or invalid subject is rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  // Missing sub
  const noSubToken = jwt.sign(
    { iat: Math.floor(Date.now() / 1000) },
    VALID_TEST_SECRET,
    {
      algorithm: ALGORITHM,
      expiresIn: '1h',
      issuer: ISSUER,
      audience: AUDIENCE,
    }
  );
  assert.strictEqual(verifyToken(noSubToken), null);

  // Non-ObjectId sub
  const badSubToken = jwt.sign(
    { sub: 'invalid-not-an-objectid' },
    VALID_TEST_SECRET,
    {
      algorithm: ALGORITHM,
      expiresIn: '1h',
      issuer: ISSUER,
      audience: AUDIENCE,
    }
  );
  assert.strictEqual(verifyToken(badSubToken), null);

  restoreEnv(origSecret, origExpiresIn);
});

test('21. Missing JWT_SECRET produces a safe configuration error', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  delete process.env.JWT_SECRET;

  assert.throws(
    () => generateToken(VALID_OBJECT_ID),
    { message: /JWT_SECRET is not configured/ }
  );

  assert.throws(
    () => verifyToken('some.dummy.token'),
    { message: /JWT_SECRET is not configured/ }
  );

  restoreEnv(origSecret, origExpiresIn);
});

test('22. Weak, malformed, or placeholder secrets are rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;

  const weakSecrets = [
    'short',
    'your_jwt_secret_here',
    '1234567890abcdef', // only 16 hex chars
    'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', // not hex
    '   ',
  ];

  for (const weak of weakSecrets) {
    process.env.JWT_SECRET = weak;
    assert.throws(
      () => generateToken(VALID_OBJECT_ID),
      { message: /JWT_SECRET/ }
    );
    assert.throws(
      () => verifyToken('some.dummy.token'),
      { message: /JWT_SECRET/ }
    );
  }

  restoreEnv(origSecret, origExpiresIn);
});

test('23. Empty or malformed token inputs are rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const badInputs = ['', '   ', null, undefined, 12345, {}, []];
  for (const input of badInputs) {
    assert.strictEqual(verifyToken(input), null);
  }

  restoreEnv(origSecret, origExpiresIn);
});

test('24. Invalid user IDs are rejected during generation', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const invalidUserIds = [
    '',
    null,
    undefined,
    'short-id',
    '507f1f77bcf86cd7994390zz', // non-hex
    '507f1f77bcf86cd799439011111', // too long
    12345,
    {},
  ];

  for (const badId of invalidUserIds) {
    assert.throws(
      () => generateToken(badId),
      { message: /user ID/i }
    );
  }

  restoreEnv(origSecret, origExpiresIn);
});

test('25. Invalid expiration configuration is rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const badExpires = ['', 'invalid', '0h', '-5m', '10x'];
  for (const exp of badExpires) {
    process.env.JWT_EXPIRES_IN = exp;
    assert.throws(
      () => generateToken(VALID_OBJECT_ID),
      { message: /JWT_EXPIRES_IN/ }
    );
  }

  restoreEnv(origSecret, origExpiresIn);
});

test('26. Ambiguous numeric expiration strings are rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const numericStrings = ['3600', '86400', '100'];
  for (const num of numericStrings) {
    process.env.JWT_EXPIRES_IN = num;
    assert.throws(
      () => generateToken(VALID_OBJECT_ID),
      { message: /JWT_EXPIRES_IN format/ }
    );
  }

  restoreEnv(origSecret, origExpiresIn);
});

test('27. Expiration exceeding the approved maximum is rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const excessiveExpires = ['25h', '2d', '1441m', '86401s'];
  for (const exp of excessiveExpires) {
    process.env.JWT_EXPIRES_IN = exp;
    assert.throws(
      () => generateToken(VALID_OBJECT_ID),
      { message: /exceeds the approved maximum lifetime/ }
    );
  }

  restoreEnv(origSecret, origExpiresIn);
});

test('28. Tokens exceeding the approved maximum lifetime are rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  // Create a token with lifetime of 25 hours (90000 seconds)
  const now = Math.floor(Date.now() / 1000);
  const excessiveToken = jwt.sign(
    { sub: VALID_OBJECT_ID, iat: now, exp: now + 90000 },
    VALID_TEST_SECRET,
    {
      algorithm: ALGORITHM,
      issuer: ISSUER,
      audience: AUDIENCE,
    }
  );

  assert.strictEqual(verifyToken(excessiveToken), null);

  restoreEnv(origSecret, origExpiresIn);
});

test('29. Token payload contains only approved claims', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const token = generateToken(VALID_OBJECT_ID);
  const claims = verifyToken(token);

  const keys = Object.keys(claims).sort();
  assert.deepStrictEqual(keys, ['aud', 'exp', 'iat', 'iss', 'sub']);

  restoreEnv(origSecret, origExpiresIn);
});

test('30. Token payload does not contain sensitive user information', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const token = generateToken(VALID_OBJECT_ID);
  const decoded = jwt.decode(token);

  assert.strictEqual(decoded.password, undefined);
  assert.strictEqual(decoded.passwordHash, undefined);
  assert.strictEqual(decoded.email, undefined);
  assert.strictEqual(decoded.name, undefined);
  assert.strictEqual(decoded.role, undefined);
  assert.strictEqual(decoded.company, undefined);

  restoreEnv(origSecret, origExpiresIn);
});

test('31. Successful configuration validation passes with valid environment', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  assert.doesNotThrow(() => validateAuthConfig());

  restoreEnv(origSecret, origExpiresIn);
});

test('32. Configuration validation throws error when JWT_SECRET is missing or invalid', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;

  delete process.env.JWT_SECRET;
  assert.throws(() => validateAuthConfig(), { message: /JWT_SECRET/ });

  process.env.JWT_SECRET = 'short_or_invalid_secret';
  assert.throws(() => validateAuthConfig(), { message: /JWT_SECRET/ });

  restoreEnv(origSecret, origExpiresIn);
});

test('33. Token with non-integer timestamp claims is rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const now = Math.floor(Date.now() / 1000);
  const tokenFloatIat = jwt.sign(
    { sub: VALID_OBJECT_ID, iat: now - 0.5, exp: now + 3600 },
    VALID_TEST_SECRET,
    { algorithm: ALGORITHM, issuer: ISSUER, audience: AUDIENCE }
  );

  assert.strictEqual(verifyToken(tokenFloatIat), null);
  const fractionalExp = jwt.sign({ sub: VALID_OBJECT_ID, iat: now, exp: now + 3600.5 },
    VALID_TEST_SECRET, { algorithm: ALGORITHM, issuer: ISSUER, audience: AUDIENCE });
  assert.strictEqual(verifyToken(fractionalExp), null);

  restoreEnv(origSecret, origExpiresIn);
});

test('34. Token with future issued-at timestamp (> 60s in future) is rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const futureNow = Math.floor(Date.now() / 1000) + 120; // 2 minutes in future
  const tokenFuture = jwt.sign(
    { sub: VALID_OBJECT_ID, iat: futureNow, exp: futureNow + 3600 },
    VALID_TEST_SECRET,
    { algorithm: ALGORITHM, issuer: ISSUER, audience: AUDIENCE }
  );

  assert.strictEqual(verifyToken(tokenFuture), null);

  restoreEnv(origSecret, origExpiresIn);
});

test('35. Token with zero or negative lifetime (exp <= iat) is rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const now = Math.floor(Date.now() / 1000);
  const tokenZeroLifetime = jwt.sign(
    { sub: VALID_OBJECT_ID, iat: now + 30, exp: now + 30 },
    VALID_TEST_SECRET,
    { algorithm: ALGORITHM, issuer: ISSUER, audience: AUDIENCE }
  );

  assert.strictEqual(verifyToken(tokenZeroLifetime), null);
  const negativeLifetime = jwt.sign({ sub: VALID_OBJECT_ID, iat: now + 30, exp: now + 20 },
    VALID_TEST_SECRET, { algorithm: ALGORITHM, issuer: ISSUER, audience: AUDIENCE });
  assert.strictEqual(verifyToken(negativeLifetime), null);

  restoreEnv(origSecret, origExpiresIn);
});

test('36. Token with missing issued-at claim is rejected', () => {
  const origSecret = process.env.JWT_SECRET;
  const origExpiresIn = process.env.JWT_EXPIRES_IN;
  setupEnv();

  const now = Math.floor(Date.now() / 1000);
  const tokenNoIat = jwt.sign(
    { sub: VALID_OBJECT_ID, exp: now + 3600 },
    VALID_TEST_SECRET,
    { algorithm: ALGORITHM, issuer: ISSUER, audience: AUDIENCE, noTimestamp: true }
  );

  assert.strictEqual(verifyToken(tokenNoIat), null);

  restoreEnv(origSecret, origExpiresIn);
});
