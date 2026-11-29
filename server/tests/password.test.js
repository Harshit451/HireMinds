const test = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword, comparePassword } = require('../src/utils/password');
const User = require('../src/models/User');

test('1. A valid password produces a bcrypt hash', async () => {
  const hash = await hashPassword('ValidPassword123!');
  assert.strictEqual(typeof hash, 'string');
  assert.strictEqual(hash.length, 60);
});

test('2. Generated hash has the expected bcrypt structure', async () => {
  const hash = await hashPassword('ValidPassword123!');
  assert.match(hash, /^\$2[aby]\$[0-9]{2}\$[A-Za-z0-9./]{53}$/);
});

test('3. Generated hash differs from the plaintext password', async () => {
  const plaintext = 'MyPlaintextPassword123';
  const hash = await hashPassword(plaintext);
  assert.notStrictEqual(hash, plaintext);
  assert.ok(!hash.includes(plaintext));
});

test('4. Hashing the same password twice produces different hashes', async () => {
  const plaintext = 'RepeatPassword123';
  const hash1 = await hashPassword(plaintext);
  const hash2 = await hashPassword(plaintext);
  assert.notStrictEqual(hash1, hash2);
});

test('5. Generated hash uses 12 salt rounds', async () => {
  const hash = await hashPassword('ValidPassword123!');
  assert.match(hash, /^\$2[aby]\$12\$/);
  const parts = hash.split('$');
  const cost = parseInt(parts[2], 10);
  assert.strictEqual(cost, 12);
});

test('6. Correct password passes verification', async () => {
  const plaintext = 'CorrectHorseBatteryStaple1';
  const hash = await hashPassword(plaintext);
  const isMatch = await comparePassword(plaintext, hash);
  assert.strictEqual(isMatch, true);
});

test('7. Incorrect password fails verification', async () => {
  const plaintext = 'CorrectPassword1';
  const hash = await hashPassword(plaintext);
  const isMatch = await comparePassword('IncorrectPassword2', hash);
  assert.strictEqual(isMatch, false);
});

test('8. Non-string password input is rejected', async () => {
  const invalidInputs = [null, undefined, 12345, true, {}, [], () => {}];
  for (const input of invalidInputs) {
    await assert.rejects(
      async () => await hashPassword(input),
      { name: 'TypeError', message: 'Password must be a string' }
    );
  }
});

test('9. Empty password is rejected', async () => {
  await assert.rejects(
    async () => await hashPassword(''),
    { name: 'Error', message: 'Password cannot be empty' }
  );
});

test('10. Password shorter than six characters is rejected during hashing', async () => {
  const shortPasswords = ['1', '12', '123', '1234', '12345'];
  for (const pw of shortPasswords) {
    await assert.rejects(
      async () => await hashPassword(pw),
      { name: 'Error', message: 'Password must be at least 6 characters long' }
    );
  }
});

test('11. Password containing exactly 72 UTF-8 bytes is accepted', async () => {
  const exact72Bytes = 'A'.repeat(72);
  assert.strictEqual(Buffer.byteLength(exact72Bytes, 'utf8'), 72);
  const hash = await hashPassword(exact72Bytes);
  assert.strictEqual(await comparePassword(exact72Bytes, hash), true);
});

test('12. Password exceeding 72 UTF-8 bytes is rejected during hashing', async () => {
  const exceeding72Bytes = 'A'.repeat(73);
  assert.strictEqual(Buffer.byteLength(exceeding72Bytes, 'utf8'), 73);
  await assert.rejects(
    async () => await hashPassword(exceeding72Bytes),
    { name: 'Error', message: 'Password cannot exceed 72 UTF-8 bytes' }
  );
});

test('13. Password exceeding 72 UTF-8 bytes is rejected during comparison', async () => {
  const validHash = await hashPassword('ValidPassword123');
  const exceeding72Bytes = 'A'.repeat(73);
  const result = await comparePassword(exceeding72Bytes, validHash);
  assert.strictEqual(result, false);
});

test('14. Multibyte Unicode passwords are handled correctly', async () => {
  // Key emoji '🔑' is 4 bytes in UTF-8. 18 emojis = 72 bytes.
  const validUnicodePassword = '🔑'.repeat(18);
  assert.strictEqual(Buffer.byteLength(validUnicodePassword, 'utf8'), 72);
  const hash = await hashPassword(validUnicodePassword);
  assert.strictEqual(await comparePassword(validUnicodePassword, hash), true);

  // 19 emojis = 76 bytes (> 72 bytes). Must be rejected.
  const exceedingUnicodePassword = '🔑'.repeat(19);
  assert.strictEqual(Buffer.byteLength(exceedingUnicodePassword, 'utf8'), 76);
  await assert.rejects(
    async () => await hashPassword(exceedingUnicodePassword),
    { name: 'Error', message: 'Password cannot exceed 72 UTF-8 bytes' }
  );
});

test('15. Leading and trailing spaces are preserved', async () => {
  const passwordWithSpaces = '   padded password 123   ';
  const hash = await hashPassword(passwordWithSpaces);

  // Matching with exact spaces succeeds
  assert.strictEqual(await comparePassword(passwordWithSpaces, hash), true);

  // Trimmed version must NOT match
  assert.strictEqual(await comparePassword(passwordWithSpaces.trim(), hash), false);
});

test('16. Password case sensitivity is preserved', async () => {
  const mixedCase = 'CaseSensitivePassword123';
  const hash = await hashPassword(mixedCase);

  assert.strictEqual(await comparePassword(mixedCase, hash), true);
  assert.strictEqual(await comparePassword(mixedCase.toLowerCase(), hash), false);
  assert.strictEqual(await comparePassword(mixedCase.toUpperCase(), hash), false);
});

test('17. Malformed hashes return false safely', async () => {
  const malformedHashes = [
    '',
    'not-a-hash',
    '$2b$12$',
    '$2b$12$short',
    '$2b$12$toolong'.padEnd(100, 'x'),
    '$1$12$abcdefghijklmnopqrstuvwxyz1234567890abcdefghijklmnopqr',
    null,
    undefined,
    12345,
    {},
  ];

  for (const badHash of malformedHashes) {
    const result = await comparePassword('ValidPassword123', badHash);
    assert.strictEqual(result, false);
  }
});

test('18. Invalid bcrypt cost parameters are rejected', async () => {
  // Cost 02 and 03 are below the bcrypt specification minimum of 4
  const cost02Hash = '$2b$02$EixZaYVK1fsbw1ZfbX3OXePaWxn96p36WQoeG6Lruj3vjPGga31lW';
  const cost03Hash = '$2b$03$EixZaYVK1fsbw1ZfbX3OXePaWxn96p36WQoeG6Lruj3vjPGga31lW';

  assert.strictEqual(await comparePassword('ValidPassword123', cost02Hash), false);
  assert.strictEqual(await comparePassword('ValidPassword123', cost03Hash), false);
});

test('19. Excessively expensive bcrypt cost parameters are rejected without attempting expensive hashing', async () => {
  // Costs 15 and 31 exceed the application-level supported range of 4 through 14
  const cost15Hash = '$2b$15$EixZaYVK1fsbw1ZfbX3OXePaWxn96p36WQoeG6Lruj3vjPGga31lW';
  const cost31Hash = '$2b$31$EixZaYVK1fsbw1ZfbX3OXePaWxn96p36WQoeG6Lruj3vjPGga31lW';

  const startTime = Date.now();
  const res15 = await comparePassword('ValidPassword123', cost15Hash);
  const res31 = await comparePassword('ValidPassword123', cost31Hash);
  const elapsed = Date.now() - startTime;

  assert.strictEqual(res15, false);
  assert.strictEqual(res31, false);
  // Must return almost instantaneously without computing cost 15 or 31
  assert.ok(elapsed < 200, `Expected instant rejection, took ${elapsed}ms`);
});

test('20. Generated hashes satisfy the existing User model validation', async () => {
  const hash = await hashPassword('ValidUserPassword123!');
  const user = new User({
    name: 'Validated User',
    email: 'valid.user@example.com',
    passwordHash: hash,
    role: 'seeker',
  });

  await assert.doesNotReject(async () => await user.validate());
});

test('21. Unexpected internal bcrypt execution failure propagates a sanitized error', async () => {
  const bcrypt = require('bcryptjs');
  const originalCompare = bcrypt.compare;
  bcrypt.compare = async () => {
    throw new Error('Internal worker thread execution failure');
  };

  try {
    const validHash = '$2b$12$EixZaYVK1fsbw1ZfbX3OXePaWxn96p36WQoeG6Lruj3vjPGga31lW';
    await assert.rejects(
      async () => await comparePassword('ValidPassword123', validHash),
      {
        name: 'Error',
        message: 'Password comparison failed due to an unexpected internal error',
      }
    );
  } finally {
    bcrypt.compare = originalCompare;
  }
});
