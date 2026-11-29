const jwt = require('jsonwebtoken');

/**
 * Standard application-wide JWT settings.
 */
const ISSUER = 'hireminds-api';
const AUDIENCE = 'hireminds-client';
const ALGORITHM = 'HS256';
const DEFAULT_EXPIRES_IN = '24h';
const MAX_EXPIRES_IN_SECONDS = 86400; // 24 hours in seconds

/**
 * Expected 64-character hexadecimal format for a 256-bit secret.
 * NOTE: Format and length validation alone cannot prove true randomness of a secret.
 * It is a structural defense against accidental use of short, weak, or placeholder secrets.
 */
const SECRET_REGEX = /^[0-9a-fA-F]{64}$/;

/**
 * 24-character hexadecimal pattern matching standard MongoDB ObjectIds.
 */
const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;

/**
 * Supported explicit duration format: positive integer followed by s, m, h, or d.
 */
const EXPIRES_IN_REGEX = /^([1-9][0-9]*)(s|m|h|d)$/;

/**
 * Reads and validates the JWT_SECRET from environment variables.
 *
 * @returns {string} The validated 64-character hexadecimal secret.
 * @throws {Error} Sanitized configuration error if missing, empty, or malformed.
 */
function getValidatedSecret() {
  const secret = process.env.JWT_SECRET;

  if (!secret || typeof secret !== 'string' || secret.trim().length === 0) {
    throw new Error('JWT_SECRET is not configured. A 64-character hexadecimal secret is required.');
  }

  const trimmed = secret.trim();
  if (!SECRET_REGEX.test(trimmed)) {
    throw new Error('Invalid JWT_SECRET. Secret must be a 64-character hexadecimal string representing 32 random bytes.');
  }

  return trimmed;
}

/**
 * Validates and converts the configured or default token expiration string into seconds,
 * ensuring it does not exceed the approved 24-hour maximum lifetime.
 *
 * @param {string|undefined} expiresInValue - The candidate expiration string.
 * @returns {string} The validated expiration string (e.g., '24h', '1h', '30m').
 * @throws {Error} If the format is invalid or exceeds 24 hours.
 */
function parseAndValidateExpiresIn(expiresInValue) {
  const value = (expiresInValue !== undefined && expiresInValue !== null) ? String(expiresInValue).trim() : DEFAULT_EXPIRES_IN;

  if (value.length === 0) {
    throw new Error('Invalid JWT_EXPIRES_IN. Expiration cannot be empty.');
  }

  const match = value.match(EXPIRES_IN_REGEX);
  if (!match) {
    throw new Error('Invalid JWT_EXPIRES_IN format. Must be a positive integer followed by an explicit time unit (s, m, h, d), e.g. "24h".');
  }

  const count = parseInt(match[1], 10);
  const unit = match[2];

  let seconds = 0;
  switch (unit) {
    case 's':
      seconds = count;
      break;
    case 'm':
      seconds = count * 60;
      break;
    case 'h':
      seconds = count * 3600;
      break;
    case 'd':
      seconds = count * 86400;
      break;
    default:
      throw new Error(`Unsupported time unit: ${unit}`);
  }

  if (seconds <= 0) {
    throw new Error('JWT expiration must be greater than zero.');
  }

  if (seconds > MAX_EXPIRES_IN_SECONDS) {
    throw new Error(`JWT expiration exceeds the approved maximum lifetime of 24 hours (${MAX_EXPIRES_IN_SECONDS} seconds).`);
  }

  return value;
}

/**
 * Validates JWT authentication configuration (secret and expiration)
 * without exposing or returning sensitive values.
 *
 * @throws {Error} Sanitized configuration error if JWT_SECRET or JWT_EXPIRES_IN is invalid.
 */
function validateAuthConfig() {
  getValidatedSecret();
  parseAndValidateExpiresIn(process.env.JWT_EXPIRES_IN);
}

/**
 * Validates a user ID and converts it to a standard 24-character hexadecimal string.
 *
 * @param {any} userId - A MongoDB ObjectId instance or 24-character hex string.
 * @returns {string} Validated 24-character hex string.
 * @throws {Error} If userId is missing, empty, or not a valid 24-character hex ObjectId.
 */
function validateUserId(userId) {
  if (!userId) {
    throw new Error('User ID is required for token generation.');
  }

  const idStr = (typeof userId === 'object' && userId !== null && typeof userId.toString === 'function')
    ? userId.toString()
    : String(userId);

  if (!OBJECT_ID_REGEX.test(idStr)) {
    throw new Error('Invalid user ID: must be a valid 24-character hexadecimal ObjectId.');
  }

  return idStr;
}

/**
 * Generates a signed JWT token containing minimal claims.
 *
 * @param {any} userId - MongoDB ObjectId or 24-character hexadecimal string.
 * @returns {string} Signed JWT access token.
 * @throws {Error} If configuration is invalid or user ID is malformed.
 */
function generateToken(userId) {
  const sub = validateUserId(userId);
  const secret = getValidatedSecret();
  const expiresIn = parseAndValidateExpiresIn(process.env.JWT_EXPIRES_IN);

  // Payload contains strictly minimal claims. No roles, emails, or personal data.
  const payload = { sub };

  return jwt.sign(payload, secret, {
    algorithm: ALGORITHM,
    expiresIn,
    issuer: ISSUER,
    audience: AUDIENCE,
  });
}

/**
 * Verifies a JWT access token and returns its verified minimal claims.
 *
 * @param {string} token - The raw JWT token string.
 * @returns {object|null} The verified claims ({ sub, iat, exp, iss, aud }) or null if invalid/expired.
 * @throws {Error} Only throws sanitized configuration errors if JWT_SECRET is missing or invalid.
 */
function verifyToken(token) {
  if (typeof token !== 'string' || token.trim().length === 0) {
    return null;
  }

  // Validates server configuration first. Throws if server configuration is broken.
  const secret = getValidatedSecret();

  try {
    const decoded = jwt.verify(token.trim(), secret, {
      algorithms: [ALGORITHM],
      issuer: ISSUER,
      audience: AUDIENCE,
    });

    // Verify required claims are present
    if (!decoded.sub || decoded.iat === undefined || decoded.iat === null || decoded.exp === undefined || decoded.exp === null || !decoded.iss || !decoded.aud) {
      return null;
    }

    // Verify subject is a valid 24-character hex ObjectId string
    if (typeof decoded.sub !== 'string' || !OBJECT_ID_REGEX.test(decoded.sub)) {
      return null;
    }

    // Verify iat and exp are finite integer numeric values
    if (typeof decoded.iat !== 'number' || !Number.isInteger(decoded.iat)) {
      return null;
    }
    if (typeof decoded.exp !== 'number' || !Number.isInteger(decoded.exp)) {
      return null;
    }

    // Reject issued-at timestamps more than 60 seconds in the future (clock skew guard)
    const currentTimestamp = Math.floor(Date.now() / 1000);
    if (decoded.iat > currentTimestamp + 60) {
      return null;
    }

    // Reject zero or negative token lifetimes (exp must be strictly greater than iat)
    if (decoded.exp <= decoded.iat) {
      return null;
    }

    // Verify declared token lifetime does not exceed maximum allowable lifetime (24 hours)
    if (decoded.exp - decoded.iat > MAX_EXPIRES_IN_SECONDS) {
      return null;
    }

    // Return only verified minimal claims
    return {
      sub: decoded.sub,
      iat: decoded.iat,
      exp: decoded.exp,
      iss: decoded.iss,
      aud: decoded.aud,
    };
  } catch (err) {
    // Return null for any token verification failure (expired, tampered, invalid signature, etc.)
    return null;
  }
}

module.exports = {
  generateToken,
  verifyToken,
  validateAuthConfig,
  ISSUER,
  AUDIENCE,
  ALGORITHM,
  MAX_EXPIRES_IN_SECONDS,
  DEFAULT_EXPIRES_IN,
};
