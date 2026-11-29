const mongoose = require('mongoose');
const User = require('../models/User');
const { READ_TIMEOUT_MS, isDatabaseUnavailable } = require('../config/db');
const { hashPassword, comparePassword } = require('../utils/password');
const { generateToken, validateAuthConfig } = require('../utils/jwt');

/**
 * Precomputed, structurally valid dummy bcrypt hash (12 salt rounds)
 * used to mitigate timing-based account enumeration attacks when a user is not found.
 */
const DUMMY_BCRYPT_HASH = '$2b$12$vOKwn8OkQzdWpEA/E.uvnuz0iDD.gHbHIf23ghN/Lg11IofGuoRAO';

/**
 * Practical email regex matching the User model specification.
 */
const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

/**
 * Allowed fields for signup requests to prevent mass-assignment vulnerabilities.
 */
const ALLOWED_SIGNUP_FIELDS = new Set(['name', 'email', 'password', 'role', 'company']);

/**
 * Allowed fields for signin requests.
 */
const ALLOWED_SIGNIN_FIELDS = new Set(['email', 'password']);

/**
 * Serializes a Mongoose User document or plain user object into the approved safe response format.
 * Guarantees that internal fields (_id, __v, passwordHash) are never leaked.
 *
 * @param {object} user - User document or object.
 * @returns {object} Safe serialized user object.
 */
function serializeUser(user) {
  const id = user._id ? user._id.toString() : (user.id ? String(user.id) : '');
  const createdAt = user.createdAt ? new Date(user.createdAt).toISOString() : new Date().toISOString();

  return {
    id,
    name: user.name || '',
    email: user.email || '',
    role: user.role || 'seeker',
    company: user.company || '',
    avatar: user.avatar || '',
    createdAt,
  };
}

/**
 * Checks whether MongoDB is connected and ready.
 *
 * @returns {boolean} True if readyState is 1 (connected), false otherwise.
 */
async function hasUniqueEmailIndex() {
  try {
    const cursor = User.db.db.runCursorCommand({
      listIndexes: User.collection.collectionName,
      includeBuildUUIDs: true,
      cursor: {},
      maxTimeMS: READ_TIMEOUT_MS,
    }, { readPreference: 'primary' });
    const indexes = await cursor.toArray();
    // In-progress replicated builds are returned as { spec, buildUUID }.
    return indexes.some(index => !index.buildUUID && index.unique === true &&
      index.key && Object.keys(index.key).length === 1 &&
      [1, -1].includes(index.key.email) && !index.sparse && !index.partialFilterExpression &&
      (!index.collation || index.collation.locale === 'simple'));
  } catch {
    return false;
  }
}

function isDBConnected() {
  return mongoose.connection.readyState === 1;
}

/**
 * POST /api/auth/signup
 * Registers a new user, hashes password, saves document, and returns a JWT with safe user info.
 */
async function signup(req, res, next) {
  // 1. Request body must be a non-null, non-array object
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({
      status: 'error',
      message: 'Request body must be a valid JSON object.',
    });
  }

  // 2. Reject unexpected fields to prevent mass-assignment
  const receivedKeys = Object.keys(req.body);
  for (const key of receivedKeys) {
    if (!ALLOWED_SIGNUP_FIELDS.has(key)) {
      return res.status(400).json({
        status: 'error',
        message: `Unexpected field "${key}" in signup request.`,
      });
    }
  }

  const { name, email, password, role, company } = req.body;

  // 3. Validate input field types (reject objects, arrays, etc.)
  if (typeof name !== 'string' || typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({
      status: 'error',
      message: 'Name, email, and password must be strings.',
    });
  }

  if (role !== undefined && typeof role !== 'string') {
    return res.status(400).json({
      status: 'error',
      message: 'Role must be a string.',
    });
  }

  if (company !== undefined && typeof company !== 'string') {
    return res.status(400).json({
      status: 'error',
      message: 'Company must be a string.',
    });
  }

  // 4. Validate name
  const trimmedName = name.trim();
  if (trimmedName.length === 0) {
    return res.status(400).json({
      status: 'error',
      message: 'Name is required and cannot be empty.',
    });
  }
  if (trimmedName.length > 100) {
    return res.status(400).json({
      status: 'error',
      message: 'Name cannot exceed 100 characters.',
    });
  }

  // 5. Normalize and validate email
  const normalizedEmail = email.trim().toLowerCase();
  if (!EMAIL_REGEX.test(normalizedEmail)) {
    return res.status(400).json({
      status: 'error',
      message: 'Please provide a valid email address.',
    });
  }

  // 6. Validate password (preserve exact value without trimming)
  if (password.length < 6) {
    return res.status(400).json({
      status: 'error',
      message: 'Password must be at least 6 characters long.',
    });
  }
  if (Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({
      status: 'error',
      message: 'Password cannot exceed 72 UTF-8 bytes.',
    });
  }

  // 7. Validate role
  const effectiveRole = role ? role.trim() : 'seeker';
  if (effectiveRole !== 'seeker' && effectiveRole !== 'recruiter') {
    return res.status(400).json({
      status: 'error',
      message: 'Role must be either "seeker" or "recruiter".',
    });
  }

  // 8. Validate company for recruiters
  let effectiveCompany = '';
  if (effectiveRole === 'recruiter') {
    if (!company || typeof company !== 'string' || company.trim().length === 0) {
      return res.status(400).json({
        status: 'error',
        message: 'Company name is required for recruiters.',
      });
    }
    effectiveCompany = company.trim();
  }

  // 9. Check MongoDB connection readiness
  if (!isDBConnected()) {
    return res.status(503).json({
      status: 'error',
      message: 'Database service is currently unavailable. Please try again later.',
    });
  }

  // 10. Validate JWT configuration before creating database records
  try {
    validateAuthConfig();
  } catch (err) {
    return res.status(500).json({
      status: 'error',
      message: 'Authentication service configuration error.',
    });
  }

  // 11. Verify index readiness and check whether email already exists
  if (!await hasUniqueEmailIndex()) {
    return res.status(503).json({
      status: 'error',
      message: 'Database index configuration is unavailable.',
    });
  }

  try {
    const existingUser = await User.findOne({ email: normalizedEmail }, null, { maxTimeMS: READ_TIMEOUT_MS, collation: { locale: 'simple' } });
    if (existingUser) {
      return res.status(409).json({
        status: 'error',
        message: 'An account with this email address already exists.',
      });
    }

    // 12. Hash password asynchronously
    const passwordHash = await hashPassword(password);

    // 13. Construct new User document
    const user = new User({
      name: trimmedName,
      email: normalizedEmail,
      passwordHash,
      role: effectiveRole,
      company: effectiveCompany,
    });

    // 14. Validate document before saving
    await user.validate();

    // 15. Generate token using new document ObjectId BEFORE persisting
    // If token generation fails, no orphaned user document is created.
    const token = generateToken(user._id);

    // 16. Persist user document
    // A lost acknowledgement can leave the insert outcome unknown.
    await user.save();

    // 17. Return HTTP 201 Created with safe user serialization and token
    return res.status(201).json({
      success: true,
      user: serializeUser(user),
      token,
    });
  } catch (err) {
    // Handle MongoDB duplicate key error code 11000 safely (concurrent signup race condition)
    if (err && err.code === 11000) {
      return res.status(409).json({
        status: 'error',
        message: 'An account with this email address already exists.',
      });
    }

    if (isDatabaseUnavailable(err)) {
      return res.status(503).json({
        status: 'error',
        message: 'Database connection was lost during registration. Please try again.',
      });
    }

    return res.status(500).json({
      status: 'error',
      message: 'An unexpected internal error occurred during registration.',
    });
  }
}

/**
 * POST /api/auth/signin
 * Authenticates user credentials, verifies password, and returns a signed JWT.
 */
async function signin(req, res, next) {
  // 1. Request body must be a non-null, non-array object
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({
      status: 'error',
      message: 'Request body must be a valid JSON object.',
    });
  }

  // 2. Reject unexpected fields
  const receivedKeys = Object.keys(req.body);
  for (const key of receivedKeys) {
    if (!ALLOWED_SIGNIN_FIELDS.has(key)) {
      return res.status(400).json({
        status: 'error',
        message: `Unexpected field "${key}" in signin request.`,
      });
    }
  }

  const { email, password } = req.body;

  // 3. Validate input field types
  if (typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({
      status: 'error',
      message: 'Email and password must be strings.',
    });
  }

  // 4. Validate email
  const normalizedEmail = email.trim().toLowerCase();
  if (normalizedEmail.length === 0 || !EMAIL_REGEX.test(normalizedEmail)) {
    return res.status(400).json({
      status: 'error',
      message: 'A valid email address is required.',
    });
  }

  // 5. Validate password (preserve exact case and whitespace)
  if (password.length === 0) {
    return res.status(400).json({
      status: 'error',
      message: 'Password is required.',
    });
  }
  if (Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({
      status: 'error',
      message: 'Password cannot exceed 72 UTF-8 bytes.',
    });
  }

  // 6. Check MongoDB connection readiness
  if (!isDBConnected()) {
    return res.status(503).json({
      status: 'error',
      message: 'Database service is currently unavailable. Please try again later.',
    });
  }

  // 7. Validate JWT configuration
  try {
    validateAuthConfig();
  } catch (err) {
    return res.status(500).json({
      status: 'error',
      message: 'Authentication service configuration error.',
    });
  }

  try {
    // 8. Retrieve user with explicit passwordHash selection
    const user = await User.findOne({ email: normalizedEmail }, null, { maxTimeMS: READ_TIMEOUT_MS, collation: { locale: 'simple' } }).select('+passwordHash');

    // 9. Timing-based account enumeration mitigation:
    // When user is not found, perform dummy bcrypt comparison to reduce observable timing differences.
    if (!user) {
      await comparePassword(password, DUMMY_BCRYPT_HASH);
      return res.status(401).json({
        status: 'error',
        message: 'Invalid email or password',
      });
    }

    // 10. Compare candidate password against stored passwordHash
    let isMatch = false;
    try {
      isMatch = await comparePassword(password, user.passwordHash);
    } catch (cmpErr) {
      // Propagate unexpected internal comparison failures as HTTP 500
      return res.status(500).json({
        status: 'error',
        message: 'An unexpected internal error occurred during credential verification.',
      });
    }

    if (!isMatch) {
      return res.status(401).json({
        status: 'error',
        message: 'Invalid email or password',
      });
    }

    // 11. Generate JWT using authenticated user ObjectId
    const token = generateToken(user._id);

    // 12. Return HTTP 200 with safe user serialization and token
    return res.status(200).json({
      success: true,
      user: serializeUser(user),
      token,
    });
  } catch (err) {
    if (isDatabaseUnavailable(err)) {
      return res.status(503).json({
        status: 'error',
        message: 'Database connection was lost during signin. Please try again.',
      });
    }

    return res.status(500).json({
      status: 'error',
      message: 'An unexpected internal error occurred during signin.',
    });
  }
}

/**
 * GET /api/auth/me
 * Retrieves current authenticated user from req.user (populated by requireAuth middleware).
 */
async function getCurrentUser(req, res, next) {
  if (!req.user) {
    return res.status(401).json({
      status: 'error',
      message: 'Not authenticated.',
    });
  }

  return res.status(200).json({
    success: true,
    user: serializeUser(req.user),
  });
}

module.exports = {
  signup,
  signin,
  getCurrentUser,
  serializeUser,
};
