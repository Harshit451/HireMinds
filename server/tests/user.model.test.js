const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../src/models/User');

/**
 * Non-secret, correctly formatted dummy bcrypt hash fixture.
 * 60 characters: $2b$10$ followed by 53 base64 characters.
 */
const DUMMY_BCRYPT_HASH = '$2b$10$EixZaYVK1fsbw1ZfbX3OXePaWxn96p36WQoeG6Lruj3vjPGga31lW';

test('1. Valid job seeker passes validation', async () => {
  const user = new User({
    name: 'Jane Seeker',
    email: 'jane@example.com',
    passwordHash: DUMMY_BCRYPT_HASH,
    role: 'seeker',
  });
  await assert.doesNotReject(async () => await user.validate());
});

test('2. Valid recruiter with a company name passes validation', async () => {
  const user = new User({
    name: 'Bob Recruiter',
    email: 'bob@techcorp.com',
    passwordHash: DUMMY_BCRYPT_HASH,
    role: 'recruiter',
    company: 'TechCorp Solutions',
  });
  await assert.doesNotReject(async () => await user.validate());
});

test('3. Recruiter without a company fails validation', async () => {
  const user = new User({
    name: 'Bob Recruiter',
    email: 'bob@techcorp.com',
    passwordHash: DUMMY_BCRYPT_HASH,
    role: 'recruiter',
  });
  await assert.rejects(
    async () => await user.validate(),
    (err) => {
      assert.ok(err.errors.company, 'Expected validation error on company');
      return true;
    }
  );
});

test('4. Recruiter with an empty company fails validation', async () => {
  const user = new User({
    name: 'Bob Recruiter',
    email: 'bob@techcorp.com',
    passwordHash: DUMMY_BCRYPT_HASH,
    role: 'recruiter',
    company: '',
  });
  await assert.rejects(
    async () => await user.validate(),
    (err) => {
      assert.ok(err.errors.company, 'Expected validation error on company');
      return true;
    }
  );
});

test('5. Recruiter with a whitespace-only company fails validation', async () => {
  const user = new User({
    name: 'Bob Recruiter',
    email: 'bob@techcorp.com',
    passwordHash: DUMMY_BCRYPT_HASH,
    role: 'recruiter',
    company: '     ',
  });
  await assert.rejects(
    async () => await user.validate(),
    (err) => {
      assert.ok(err.errors.company, 'Expected validation error on company');
      return true;
    }
  );
});

test('6. Recruiter with a null company fails validation', async () => {
  const user = new User({
    name: 'Bob Recruiter',
    email: 'bob@techcorp.com',
    passwordHash: DUMMY_BCRYPT_HASH,
    role: 'recruiter',
    company: null,
  });
  await assert.rejects(
    async () => await user.validate(),
    (err) => {
      assert.ok(err.errors.company, 'Expected validation error on company');
      return true;
    }
  );
});

test('7. Missing name fails validation', async () => {
  const user = new User({
    email: 'jane@example.com',
    passwordHash: DUMMY_BCRYPT_HASH,
  });
  await assert.rejects(
    async () => await user.validate(),
    (err) => {
      assert.ok(err.errors.name, 'Expected validation error on name');
      return true;
    }
  );
});

test('8. Whitespace-only name fails validation', async () => {
  const user = new User({
    name: '    ',
    email: 'jane@example.com',
    passwordHash: DUMMY_BCRYPT_HASH,
  });
  await assert.rejects(
    async () => await user.validate(),
    (err) => {
      assert.ok(err.errors.name, 'Expected validation error on name');
      return true;
    }
  );
});

test('9. Name exceeding the maximum length fails validation', async () => {
  const user = new User({
    name: 'A'.repeat(101),
    email: 'jane@example.com',
    passwordHash: DUMMY_BCRYPT_HASH,
  });
  await assert.rejects(
    async () => await user.validate(),
    (err) => {
      assert.ok(err.errors.name, 'Expected validation error on name exceeding max length');
      return true;
    }
  );
});

test('10. Missing email fails validation', async () => {
  const user = new User({
    name: 'Jane Seeker',
    passwordHash: DUMMY_BCRYPT_HASH,
  });
  await assert.rejects(
    async () => await user.validate(),
    (err) => {
      assert.ok(err.errors.email, 'Expected validation error on email');
      return true;
    }
  );
});

test('11. Invalid email fails validation', async () => {
  const invalidEmails = ['invalid-email', 'jane@', '@domain.com', 'jane@domain', 'jane space@domain.com'];
  for (const email of invalidEmails) {
    const user = new User({
      name: 'Jane Seeker',
      email,
      passwordHash: DUMMY_BCRYPT_HASH,
    });
    await assert.rejects(
      async () => await user.validate(),
      (err) => {
        assert.ok(err.errors.email, `Expected email validation error for "${email}"`);
        return true;
      }
    );
  }
});

test('12. Valid email containing a plus sign passes validation', async () => {
  const user = new User({
    name: 'Jane Seeker',
    email: 'jane.doe+test@example.com',
    passwordHash: DUMMY_BCRYPT_HASH,
  });
  await assert.doesNotReject(async () => await user.validate());
});

test('13. Valid email containing a longer domain extension passes validation', async () => {
  const user = new User({
    name: 'Jane Seeker',
    email: 'contact@firm.engineering',
    passwordHash: DUMMY_BCRYPT_HASH,
  });
  await assert.doesNotReject(async () => await user.validate());
});

test('14. Email is correctly converted to lowercase and trimmed', async () => {
  const user = new User({
    name: 'Jane Seeker',
    email: '  Jane.Doe+Tag@EXAMPLE.Com  ',
    passwordHash: DUMMY_BCRYPT_HASH,
  });
  assert.strictEqual(user.email, 'jane.doe+tag@example.com');
  await assert.doesNotReject(async () => await user.validate());
});

test('15. Invalid role, such as admin, fails validation', async () => {
  const user = new User({
    name: 'Jane Seeker',
    email: 'jane@example.com',
    passwordHash: DUMMY_BCRYPT_HASH,
    role: 'admin',
  });
  await assert.rejects(
    async () => await user.validate(),
    (err) => {
      assert.ok(err.errors.role, 'Expected validation error on role');
      return true;
    }
  );
});

test('16. Default role is seeker', async () => {
  const user = new User({
    name: 'Jane Seeker',
    email: 'jane@example.com',
    passwordHash: DUMMY_BCRYPT_HASH,
  });
  assert.strictEqual(user.role, 'seeker');
  await assert.doesNotReject(async () => await user.validate());
});

test('17. Missing passwordHash fails validation', async () => {
  const user = new User({
    name: 'Jane Seeker',
    email: 'jane@example.com',
  });
  await assert.rejects(
    async () => await user.validate(),
    (err) => {
      assert.ok(err.errors.passwordHash, 'Expected validation error on passwordHash');
      return true;
    }
  );
});

test('18. Plaintext password supplied as passwordHash fails validation', async () => {
  const plaintextPasswords = ['SuperSecretPass123!', 'password', '12345678', 'bcrypt$hash$dummy'];
  for (const pw of plaintextPasswords) {
    const user = new User({
      name: 'Jane Seeker',
      email: 'jane@example.com',
      passwordHash: pw,
    });
    await assert.rejects(
      async () => await user.validate(),
      (err) => {
        assert.ok(err.errors.passwordHash, `Expected passwordHash format error for "${pw}"`);
        return true;
      }
    );
  }
});

test('19. Correctly formatted dummy bcrypt hash passes validation', async () => {
  const user = new User({
    name: 'Jane Seeker',
    email: 'jane@example.com',
    passwordHash: DUMMY_BCRYPT_HASH,
  });
  await assert.doesNotReject(async () => await user.validate());
});

test('20. Default avatar and company values work as expected', async () => {
  const user = new User({
    name: 'Jane Seeker',
    email: 'jane@example.com',
    passwordHash: DUMMY_BCRYPT_HASH,
  });
  assert.strictEqual(user.avatar, '');
  assert.strictEqual(user.company, '');
});

test('21. JSON serialization includes the string id', () => {
  const user = new User({
    name: 'Jane Seeker',
    email: 'jane@example.com',
    passwordHash: DUMMY_BCRYPT_HASH,
  });
  const json = user.toJSON();
  assert.strictEqual(typeof json.id, 'string');
  assert.strictEqual(json.id, user._id.toString());
});

test('22. JSON serialization excludes _id, __v, and passwordHash', () => {
  const user = new User({
    name: 'Jane Seeker',
    email: 'jane@example.com',
    passwordHash: DUMMY_BCRYPT_HASH,
  });
  const json = user.toJSON();
  assert.strictEqual(json._id, undefined);
  assert.strictEqual(json.__v, undefined);
  assert.strictEqual(json.passwordHash, undefined);
});

test('23. Object serialization also excludes sensitive fields', () => {
  const user = new User({
    name: 'Jane Seeker',
    email: 'jane@example.com',
    passwordHash: DUMMY_BCRYPT_HASH,
  });
  const obj = user.toObject();
  assert.strictEqual(typeof obj.id, 'string');
  assert.strictEqual(obj.id, user._id.toString());
  assert.strictEqual(obj._id, undefined);
  assert.strictEqual(obj.__v, undefined);
  assert.strictEqual(obj.passwordHash, undefined);
});

test('24. The schema defines the unique email index', () => {
  const emailPath = User.schema.path('email');
  assert.strictEqual(emailPath.options.unique, true);
});

test('25. The schema configures timestamps correctly', () => {
  assert.strictEqual(User.schema.options.timestamps, true);
  assert.ok(User.schema.path('createdAt'), 'createdAt path should exist');
  assert.ok(User.schema.path('updatedAt'), 'updatedAt path should exist');
});

test('26. The passwordHash field is excluded from normal queries by default at the schema configuration level', () => {
  const passwordHashPath = User.schema.path('passwordHash');
  assert.strictEqual(passwordHashPath.options.select, false);
});
