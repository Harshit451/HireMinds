const mongoose = require('mongoose');
const { verifyToken } = require('../utils/jwt');
const User = require('../models/User');
const { READ_TIMEOUT_MS, isDatabaseUnavailable } = require('../config/db');

/**
 * Authentication Middleware
 * Validates Bearer access token, checks database connectivity,
 * retrieves the active user from MongoDB, and attaches it to req.user.
 */
async function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;

  // Reject missing or non-string authorization headers
  if (!authHeader || typeof authHeader !== 'string') {
    res.setHeader('WWW-Authenticate', 'Bearer error="missing_token"');
    return res.status(401).json({
      status: 'error',
      message: 'Authentication token is required.',
    });
  }

  // Parse Bearer scheme case-insensitively
  const count = req.rawHeaders.filter((name, i) => i % 2 === 0 && name.toLowerCase() === 'authorization').length;
  const match = count === 1 && /^Bearer +([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(authHeader);
  if (!match) {
    res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
    return res.status(401).json({
      status: 'error',
      message: 'Invalid authorization format. Expected "Bearer <token>".',
    });
  }

  const token = match[1].trim();
  // Ensure token is not empty or containing whitespace (exactly one non-empty token)
  if (token.length === 0 || /\s/.test(token)) {
    res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
    return res.status(401).json({
      status: 'error',
      message: 'Invalid authorization token format.',
    });
  }

  // Verify token cryptographically
  let decoded;
  try {
    decoded = verifyToken(token);
  } catch (err) {
    // JWT configuration failure is an internal server error (HTTP 500), not an invalid credential
    return res.status(500).json({
      status: 'error',
      message: 'Authentication service configuration error.',
    });
  }

  if (!decoded) {
    res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
    return res.status(401).json({
      status: 'error',
      message: 'Invalid, expired, or tampered authentication token.',
    });
  }

  // Check MongoDB connection readiness before querying
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({
      status: 'error',
      message: 'Database service is currently unavailable. Please try again later.',
    });
  }

  // Retrieve current active user from database using verified token subject (ObjectId)
  try {
    const user = await User.findById(decoded.sub, null, { maxTimeMS: READ_TIMEOUT_MS });

    if (!user) {
      res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
      return res.status(401).json({
        status: 'error',
        message: 'Authenticated user account no longer exists or has been removed.',
      });
    }

    // Attach user to req.user (passwordHash is select: false by default in schema)
    req.user = user;
    next();
  } catch (err) {
    if (isDatabaseUnavailable(err)) {
      return res.status(503).json({ status: 'error', message: 'Database service is currently unavailable.' });
    }
    return res.status(500).json({
      status: 'error',
      message: 'An error occurred while verifying user authentication.',
    });
  }
}

module.exports = {
  requireAuth,
};
