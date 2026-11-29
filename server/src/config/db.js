const mongoose = require('mongoose');

// Track database connection states: 'not_configured' | 'connecting' | 'connected' | 'disconnected'
let dbState = 'not_configured';

/**
 * Returns current database connection status
 * @returns {'not_configured' | 'connecting' | 'connected' | 'disconnected'}
 */
function getDBStatus() {
  if (mongoose.connection.readyState === 1) {
    return 'connected';
  }
  if (mongoose.connection.readyState === 2) {
    return 'connecting';
  }
  return dbState;
}

/**
 * Connect to MongoDB Atlas using Mongoose
 */
async function connectDB() {
  const uri = process.env.MONGODB_URI;

  if (!uri || !uri.trim()) {
    dbState = 'not_configured';
    console.warn('[MongoDB] MONGODB_URI is not configured in environment variables. Server will continue with database status: not_configured.');
    return;
  }

  dbState = 'connecting';

  // Event listeners for connection lifecycle
  mongoose.connection.on('connected', () => {
    dbState = 'connected';
    console.log('[MongoDB] Connected successfully.');
  });

  mongoose.connection.on('error', () => {
    dbState = 'disconnected';
    console.error('[MongoDB] Connection error.');
  });

  mongoose.connection.on('disconnected', () => {
    dbState = 'disconnected';
    console.warn('[MongoDB] Connection disconnected.');
  });

  try {
    await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 5000,
      socketTimeoutMS: 10000,
      bufferCommands: false,
    });
    dbState = 'connected';
  } catch (err) {
    dbState = 'disconnected';
    console.error('[MongoDB] Failed to connect to MongoDB Atlas. Ensure your IP is whitelisted and credentials are correct.');
  }
}

const READ_TIMEOUT_MS = 5000;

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
  isDatabaseUnavailable,
  connectDB,
  getDBStatus,
};
