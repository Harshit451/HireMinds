const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const User = require('../src/models/User');

const databaseName = 'hireminds_dev';
const password = 'SyntheticPassword42';
const authority = `mongodb+srv://hireminds_dev_user:${password}@cluster0.example.test`;
const uri = `${authority}/${databaseName}?retryWrites=true&w=majority&authSource=admin`;
const { Binary, UUID } = mongoose.mongo;
const collectionUUID = new UUID('228d016e-e8ce-4ccb-a0f2-32d489afa7ab');
const emailIndex = { key: { email: 1 }, name: 'email_1', unique: true };
const readyMessage = 'Verified the completed unique email index.';
const unavailableMessage = 'The required completed unique email index could not be verified.';
const dbModule = require.resolve('../src/config/db');

function mockDatabase(t, options = {}) {
  delete require.cache[dbModule];
  const db = require(dbModule);
  const connection = mongoose.connection;
  const events = ['connected', 'disconnected', 'error'];
  const originalListeners = new Map(events.map(event => [event, connection.listeners(event)]));
  const logs = ['log', 'warn', 'error'].map(level => t.mock.method(console, level, () => {}));
  const { MongoClient } = mongoose.mongo;
  const connect = t.mock.method(MongoClient.prototype, 'connect', async function () {
    this.topology = { description: { type: 'ReplicaSetWithPrimary' } };
    return this;
  });
  const close = t.mock.method(MongoClient.prototype, 'close', async () => {});
  const unexpectedOperation = t.mock.fn(() => {
    throw new Error('Startup must only use collection metadata and the exact listIndexes command');
  });
  for (const method of ['createCollection', 'createIndexes', 'syncIndexes']) {
    t.mock.method(User, method, unexpectedOperation);
  }
  const runCursorCommand = t.mock.fn(() => ({
    toArray: async () => options.indexes ?? [emailIndex],
  }));
  const listCollections = t.mock.fn(() => ({
    toArray: async () => options.collections ?? [{ name: 'users', type: 'collection', info: { uuid: collectionUUID } }],
  }));
  const selectDatabase = t.mock.method(MongoClient.prototype, 'db', function () {
    return {
      databaseName: options.databaseName ?? databaseName,
      collection: () => ({
        createIndex: unexpectedOperation,
        createIndexes: unexpectedOperation,
        dropIndex: unexpectedOperation,
        dropIndexes: unexpectedOperation,
        listIndexes: unexpectedOperation,
      }),
      createCollection: unexpectedOperation,
      listCollections,
      runCursorCommand,
      command: unexpectedOperation,
    };
  });
  const mongooseConnect = t.mock.method(mongoose, 'connect');
  process.env.MONGODB_URI = uri;

  t.after(async () => {
    for (const [event, listeners] of originalListeners) {
      for (const listener of connection.listeners(event)) {
        if (!listeners.includes(listener)) connection.removeListener(event, listener);
      }
    }
    if (connection.readyState === 1) await connection.close();
    delete process.env.MONGODB_URI;
    delete require.cache[dbModule];
  });

  return { ...db, logs, connect, close, unexpectedOperation, listCollections, runCursorCommand, selectDatabase, mongooseConnect };
}

function assertNoDatabaseOperations(db) {
  assert.equal(db.listCollections.mock.callCount(), 0);
  assert.equal(db.runCursorCommand.mock.callCount(), 0);
  assert.equal(db.unexpectedOperation.mock.callCount(), 0);
}

function assertSanitized(logs, expectedMessage) {
  const output = logs.flatMap(log => log.mock.calls.map(call => call.arguments.join(' '))).join('\n');
  assert.ok(output.includes(expectedMessage));
  assert.ok(!output.includes(password), 'Synthetic password appeared in logs');
  assert.ok(!output.includes(uri), 'Synthetic URI appeared in logs');
  assert.ok(!output.includes('hireminds_dev_user'), 'Synthetic username appeared in logs');
}

function assertIndexUnavailable(db) {
  assert.equal(db.getDBStatus(), 'connected');
  assert.equal(db.runCursorCommand.mock.callCount(), 1);
  assert.equal(db.unexpectedOperation.mock.callCount(), 0);
  assertSanitized(db.logs, unavailableMessage);
  assert.ok(!db.logs[0].mock.calls.some(call => call.arguments[0].includes(readyMessage)));
}

test('missing or blank MONGODB_URI keeps the database not_configured', async t => {
  const db = mockDatabase(t);
  delete process.env.MONGODB_URI;
  await db.connectDB();
  process.env.MONGODB_URI = '   ';
  await db.connectDB();
  assert.equal(db.getDBStatus(), 'not_configured');
  assert.equal(db.mongooseConnect.mock.callCount(), 0);
  assertNoDatabaseOperations(db);
});

test('unsafe MongoDB URIs are rejected before reaching Mongoose', async t => {
  const db = mockDatabase(t);
  const invalidUris = {
    'wrong database': `${authority}/another_db`,
    'missing database': `${authority}/?authSource=admin`,
    'additional path segment': `${authority}/${databaseName}/`,
    'dot segments': `${authority}/other/../${databaseName}`,
    'encoded database': `${authority}/hireminds%5fdev`,
    'wrong username': uri.replace('hireminds_dev_user', 'synthetic_other_user'),
    'missing password': uri.replace(password, ''),
    'malformed percent escape': uri.replace(password, '%ZZ'),
    'encoded NUL in password': uri.replace(password, 'Synthetic%00Password'),
    'encoded space in password': uri.replace(password, 'Synthetic%20Password'),
    'encoded control character in password': uri.replace(password, 'Synthetic%1FPassword'),
    'raw whitespace in password': uri.replace(password, 'Synthetic Password'),
    'unsupported punctuation in password': uri.replace(password, 'Synthetic-Password'),
    'encoded punctuation in password': uri.replace(password, 'Synthetic%40Password'),
    'non-SRV scheme': uri.replace('mongodb+srv:', 'mongodb:'),
    'multiple SRV hosts': uri.replace('cluster0.example.test', 'cluster0.example.test,other.example.test'),
    'SRV with a port': uri.replace('cluster0.example.test', 'cluster0.example.test:27017'),
    'invalid DNS label': uri.replace('cluster0.example.test', 'cluster0.example.test-'),
    'database override': `${uri}&dbName=another_db`,
    'wrong auth source': `${authority}/${databaseName}?authSource=another_db`,
    'case-insensitive duplicate option': `${uri}&AUTHSOURCE=admin`,
    'TLS disabled': `${uri}&TLS=false`,
    'TLS alias disabled': `${uri}&ssl=false`,
    'TLS verification disabled': `${uri}&tlsAllowInvalidCertificates=true`,
    'TLS hostname verification disabled': `${uri}&tlsAllowInvalidHostnames=true`,
    'insecure TLS': `${uri}&tlsInsecure=true`,
    'timeout override': `${uri}&socketTimeoutMS=0`,
    'automatic indexing override': `${uri}&autoIndex=true`,
    'write concern weakened': `${authority}/${databaseName}?w=0`,
  };
  for (const [label, value] of Object.entries(invalidUris)) {
    await t.test(label, async () => {
      process.env.MONGODB_URI = value;
      await db.connectDB();
      assert.equal(db.getDBStatus(), 'disconnected');
      assert.equal(db.mongooseConnect.mock.callCount(), 0);
      assertNoDatabaseOperations(db);
    });
  }
  assertSanitized(db.logs, 'Rejected MongoDB URI');
});

test('accepts the exact template, pins the database and awaits read-only index verification', async t => {
  const db = mockDatabase(t);
  let signalCommandStarted;
  let finishCommand;
  let metadataReadFirst = false;
  const commandStarted = new Promise(resolve => { signalCommandStarted = resolve; });
  db.runCursorCommand.mock.mockImplementation(() => ({
    toArray: () => new Promise(resolve => {
      metadataReadFirst = db.listCollections.mock.callCount() === 1;
      finishCommand = resolve;
      signalCommandStarted();
    }),
  }));
  let finished = false;
  const first = db.connectDB().then(() => { finished = true; });
  const second = db.connectDB();
  assert.equal(db.getDBStatus(), 'connecting');

  await commandStarted;
  try {
    assert.equal(db.getDBStatus(), 'connected');
    assert.equal(finished, false);
    assert.equal(db.mongooseConnect.mock.callCount(), 1);
    assert.deepEqual(db.mongooseConnect.mock.calls[0].arguments[1], {
      dbName: databaseName,
      authSource: 'admin',
      tls: true,
      tlsAllowInvalidCertificates: false,
      tlsAllowInvalidHostnames: false,
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 5000,
      socketTimeoutMS: 10000,
      bufferCommands: false,
      autoCreate: false,
      autoIndex: false,
      autoSearchIndex: false,
    });
    assert.deepEqual(db.selectDatabase.mock.calls[0].arguments, [databaseName]);
    assert.deepEqual(db.listCollections.mock.calls[0].arguments, [
      { name: 'users', type: 'collection' },
      { nameOnly: false, readPreference: 'primary', maxTimeMS: 5000 },
    ]);
    assert.equal(db.unexpectedOperation.mock.callCount(), 0);
    assert.equal(db.runCursorCommand.mock.callCount(), 1);
    assert.equal(metadataReadFirst, true);
    const [command, options] = db.runCursorCommand.mock.calls[0].arguments;
    assert.deepEqual(command, {
      listIndexes: 'users',
      includeBuildUUIDs: true,
      cursor: {},
      maxTimeMS: 5000,
    });
    assert.deepEqual(options, { readPreference: 'primary' });
  } finally {
    finishCommand([emailIndex]);
    await Promise.all([first, second]);
  }
  assertSanitized(db.logs, readyMessage);

  const client = mongoose.connection.getClient();
  assert.equal(client.options.rejectUnauthorized, true);
  client.emit('topologyDescriptionChanged', { newDescription: { type: 'ReplicaSetNoPrimary' } });
  assert.equal(db.getDBStatus(), 'disconnected');
  client.emit('topologyDescriptionChanged', { newDescription: { type: 'ReplicaSetWithPrimary' } });
  assert.equal(db.getDBStatus(), 'connected');
  await User.init();
  assert.equal(db.listCollections.mock.callCount(), 1);
  assert.equal(db.runCursorCommand.mock.callCount(), 1);
  assert.equal(db.unexpectedOperation.mock.callCount(), 0);
});

test('the Atlas appName option remains accepted', async t => {
  const db = mockDatabase(t);
  process.env.MONGODB_URI = `${uri}&appName=Cluster0`;
  await db.connectDB();
  assert.equal(db.getDBStatus(), 'connected');
  assert.equal(db.runCursorCommand.mock.callCount(), 1);
  assert.equal(db.unexpectedOperation.mock.callCount(), 0);
});

test('resolved database mismatch closes the connection without collection or index commands', async t => {
  const db = mockDatabase(t, { databaseName: 'unexpected_db' });
  await db.connectDB();
  assert.equal(db.connect.mock.callCount(), 1);
  assert.equal(db.close.mock.callCount(), 1);
  assert.equal(db.getDBStatus(), 'disconnected');
  assertNoDatabaseOperations(db);
  assertSanitized(db.logs, 'Resolved database did not match');
});

test('a missing users collection prevents an implicit collection creation', async t => {
  const db = mockDatabase(t, { collections: [] });
  await db.connectDB();
  await User.init();
  assert.equal(db.getDBStatus(), 'connected');
  assert.equal(db.listCollections.mock.callCount(), 1);
  assert.equal(db.runCursorCommand.mock.callCount(), 0);
  assert.equal(db.unexpectedOperation.mock.callCount(), 0);
  assertSanitized(db.logs, 'existing users collection is required');
});

test('missing or invalid collection UUID prevents any index command', async t => {
  const invalidUuids = {
    'missing UUID': undefined,
    'string UUID': collectionUUID.toHexString(),
    'legacy BSON subtype': new Binary(Buffer.alloc(16), Binary.SUBTYPE_UUID_OLD),
    'incorrect BSON UUID length': new Binary(Buffer.alloc(15), Binary.SUBTYPE_UUID),
  };
  for (const [label, uuid] of Object.entries(invalidUuids)) {
    await t.test(label, async inner => {
      const db = mockDatabase(inner, { collections: [{ name: 'users', type: 'collection', info: { uuid } }] });
      await db.connectDB();
      await User.init();
      assert.equal(db.listCollections.mock.callCount(), 1);
      assert.equal(db.runCursorCommand.mock.callCount(), 0);
      assert.equal(db.unexpectedOperation.mock.callCount(), 0);
      assertSanitized(db.logs, 'no valid BSON UUID');
    });
  }
});

test('startup reports missing, incompatible or unfinished email indexes without a fallback', async t => {
  const cases = {
    'missing email index': [{ name: '_id_', key: { _id: 1 } }],
    'non-unique email index': [{ ...emailIndex, unique: false }],
    'wrong indexed field': [{ ...emailIndex, key: { username: 1 } }],
    'descending email index': [{ ...emailIndex, key: { email: -1 } }],
    'compound index': [{ ...emailIndex, key: { email: 1, role: 1 } }],
    'sparse index': [{ ...emailIndex, sparse: true }],
    'partial index': [{ ...emailIndex, partialFilterExpression: { email: { $exists: true } } }],
    'incompatible collation': [{ ...emailIndex, collation: { locale: 'en', strength: 2 } }],
    'wrapped in-progress build': [{ spec: emailIndex, buildUUID: collectionUUID }],
    'top-level build UUID': [{ ...emailIndex, buildUUID: collectionUUID }],
    'other index build metadata': [{ ...emailIndex, indexBuildInfo: { buildUUID: collectionUUID } }],
  };
  for (const [label, indexes] of Object.entries(cases)) {
    await t.test(label, async inner => {
      const db = mockDatabase(inner, { indexes });
      await db.connectDB();
      await User.init();
      assertIndexUnavailable(db);
    });
  }
});

test('index inspection failure is sanitized and distinct from connection status', async t => {
  const db = mockDatabase(t);
  db.runCursorCommand.mock.mockImplementation(() => ({
    toArray: async () => { throw new Error(uri); },
  }));
  await db.connectDB();
  await User.init();
  assertIndexUnavailable(db);
});

test('signup checks the index again and returns 503 after successful startup verification', async t => {
  const db = mockDatabase(t);
  process.env.JWT_SECRET = 'a'.repeat(64);
  delete process.env.JWT_EXPIRES_IN;
  t.after(() => { delete process.env.JWT_SECRET; });
  const { signup } = require('../src/controllers/authController');
  const lookup = t.mock.method(User, 'findOne', db.unexpectedOperation);
  const save = t.mock.method(User.prototype, 'save', db.unexpectedOperation);
  const respond = t.mock.fn();
  const response = { status: t.mock.fn(() => ({ json: respond })) };

  await db.connectDB();
  assertSanitized(db.logs, readyMessage);
  db.runCursorCommand.mock.mockImplementation(() => ({ toArray: async () => [] }));
  await signup({
    body: { name: 'Synthetic User', email: 'synthetic@example.test', password: 'OfflinePassword123' },
  }, response);

  assert.equal(db.runCursorCommand.mock.callCount(), 2);
  assert.deepEqual(db.runCursorCommand.mock.calls[1].arguments, db.runCursorCommand.mock.calls[0].arguments);
  assert.deepEqual(response.status.mock.calls[0].arguments, [503]);
  assert.deepEqual(respond.mock.calls[0].arguments, [{
    status: 'error',
    message: 'Database index configuration is unavailable.',
  }]);
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(save.mock.callCount(), 0);
  assert.equal(db.unexpectedOperation.mock.callCount(), 0);
});

test('connection failure is sanitized and prevents collection or index commands', async t => {
  const db = mockDatabase(t);
  db.connect.mock.mockImplementation(async () => { throw new Error(uri); });
  await db.connectDB();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(db.getDBStatus(), 'disconnected');
  assertNoDatabaseOperations(db);
  assertSanitized(db.logs, 'Failed to connect to MongoDB Atlas');
});
