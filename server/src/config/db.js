const mongoose = require('mongoose');

// This integration is scoped to the dedicated development database.
const DEVELOPMENT_DB_NAME = 'hireminds_dev';
const DEVELOPMENT_DB_USER = 'hireminds_dev_user';
// The provisioned development credential uses only ASCII letters and digits.
const DEVELOPMENT_DB_PASSWORD = /^[A-Za-z0-9]+$/;
const SRV_HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const SAFE_URI_OPTIONS = new Map([
  ['appname', value => value.length > 0 && Buffer.byteLength(value, 'utf8') <= 128],
  ['authsource', value => value === 'admin'],
  ['retrywrites', value => value === 'true'],
  ['tls', value => value === 'true'],
  ['w', value => value === 'majority'],
]);
const READ_TIMEOUT_MS = 5000;

let dbState = 'not_configured';
let databaseVerified = false;
let initialization;

function isSafeDevelopmentUri(uri) {
  try {
    const url = new URL(uri);
    const expectedTarget = `mongodb+srv://${url.username}:${url.password}@${url.hostname}/${DEVELOPMENT_DB_NAME}`;
    // Compare the raw target as well, since URL parsing normalizes dot segments.
    if (/[\s#\\]/u.test(uri) || uri.split('?', 1)[0] !== expectedTarget ||
        !SRV_HOST.test(url.hostname) || url.username !== DEVELOPMENT_DB_USER ||
        !DEVELOPMENT_DB_PASSWORD.test(url.password)) {
      return false;
    }

    const seen = new Set();
    for (const [name, value] of url.searchParams) {
      const key = name.toLowerCase();
      if (seen.has(key) || !SAFE_URI_OPTIONS.get(key)?.(value)) {
        return false;
      }
      seen.add(key);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns current database connection status
 * @returns {'not_configured' | 'connecting' | 'connected' | 'disconnected'}
 */
function getDBStatus() {
  if (databaseVerified) {
    return mongoose.connection.readyState === 1 ? 'connected' : 'disconnected';
  }
  return dbState;
}

/**
 * Connect to MongoDB Atlas using Mongoose
 */
async function connectDB() {
  if (initialization) {
    return initialization;
  }

  const uri = process.env.MONGODB_URI;

  if (!uri || !uri.trim()) {
    dbState = 'not_configured';
    console.warn('[MongoDB] MONGODB_URI is not configured in environment variables. Server will continue with database status: not_configured.');
    return;
  }

  if (!isSafeDevelopmentUri(uri)) {
    dbState = 'disconnected';
    console.error('[MongoDB] Rejected MongoDB URI outside the HireMinds development configuration.');
    return;
  }

  dbState = 'connecting';
  initialization = initializeDatabase(uri);
  return initialization;
}

async function initializeDatabase(uri) {
  const connection = mongoose.connection;
  connection.on('connected', () => {
    if (databaseVerified) {
      console.log('[MongoDB] Reconnected to the HireMinds development database.');
    }
  });
  connection.on('error', () => {
    console.error('[MongoDB] Connection error.');
  });
  connection.on('disconnected', () => {
    console.warn('[MongoDB] Connection disconnected.');
  });

  try {
    // Auth routes register User before startup. These options apply before Mongoose opens the connection.
    await mongoose.connect(uri, {
      dbName: DEVELOPMENT_DB_NAME,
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
  } catch {
    dbState = 'disconnected';
    console.error('[MongoDB] Failed to connect to MongoDB Atlas.');
    return;
  }

  const database = connection.db;
  if (database?.databaseName !== DEVELOPMENT_DB_NAME) {
    dbState = 'disconnected';
    console.error('[MongoDB] Resolved database did not match the HireMinds development database.');
    try {
      await connection.close();
    } catch {
      console.error('[MongoDB] Failed to close the rejected connection.');
    }
    return;
  }

  databaseVerified = true;
  console.log('[MongoDB] Connected to the verified HireMinds development database.');

  try {
    const User = require('../models/User');
    const collectionName = User.collection.collectionName;
    const [collection] = await database.listCollections(
      { name: collectionName, type: 'collection' },
      { nameOnly: false, readPreference: 'primary', maxTimeMS: READ_TIMEOUT_MS }
    ).toArray();
    if (!collection) {
      console.error('[MongoDB] The existing users collection is required for index verification.');
      return;
    }

    const collectionUUID = collection.info?.uuid;
    const { Binary } = mongoose.mongo;
    if (!(collectionUUID instanceof Binary) ||
        collectionUUID.sub_type !== Binary.SUBTYPE_UUID || collectionUUID.length() !== 16) {
      console.error('[MongoDB] The users collection metadata has no valid BSON UUID.');
      return;
    }

    if (!await hasUniqueEmailIndex(database, collectionName)) {
      console.error('[MongoDB] The required completed unique email index could not be verified.');
      return;
    }
    console.log('[MongoDB] Verified the completed unique email index.');
  } catch {
    console.error('[MongoDB] The users collection metadata could not be verified for index readiness.');
  }
}

async function hasUniqueEmailIndex(database, collectionName) {
  try {
    const cursor = database.runCursorCommand({
      listIndexes: collectionName,
      includeBuildUUIDs: true,
      cursor: {},
      maxTimeMS: READ_TIMEOUT_MS,
    }, { readPreference: 'primary' });
    const indexes = await cursor.toArray();
    // In-progress builds are reported with build metadata and may wrap the index spec.
    return indexes.some(index => !index.buildUUID && !index.indexBuildInfo && !index.spec &&
      index.unique === true && index.key && Object.keys(index.key).length === 1 &&
      index.key.email === 1 && !index.sparse && !index.partialFilterExpression &&
      (!index.collation || index.collation.locale === 'simple'));
  } catch {
    return false;
  }
}

function isDatabaseUnavailable(err) {
  const driver = mongoose.mongo;
  return err instanceof driver.MongoNetworkError ||
    err instanceof driver.MongoServerSelectionError ||
    err instanceof mongoose.Error.MongooseServerSelectionError ||
    err instanceof driver.MongoOperationTimeoutError ||
    err instanceof driver.MongoNotConnectedError ||
    err instanceof driver.MongoTopologyClosedError ||
    err instanceof driver.MongoClientClosedError ||
    ['MongoWaitQueueTimeoutError', 'MongoPoolClearedError', 'MongoPoolClosedError'].includes(err?.name) ||
    (err instanceof driver.MongoServerError && (
      [50, 91, 189, 262, 10107, 11600, 11602, 13435, 13436].includes(err.code) ||
      err.errInfo?.wtimeout === true
    ));
}

module.exports = {
  READ_TIMEOUT_MS,
  hasUniqueEmailIndex,
  isDatabaseUnavailable,
  connectDB,
  getDBStatus,
};
