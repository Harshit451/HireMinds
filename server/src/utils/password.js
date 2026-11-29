const bcrypt = require('bcryptjs');

/**
 * Default bcrypt cost parameter (salt rounds).
 * 12 rounds provides strong resistance to offline brute-force attacks
 * while keeping server hashing latency within reasonable limits (~250-400ms).
 */
const SALT_ROUNDS = 12;

/**
 * Minimum password character length.
 * Kept at 6 for backward compatibility with the existing frontend UI.
 */
const MIN_PASSWORD_LENGTH = 6;

/**
 * Maximum password byte length.
 * Bcrypt algorithm truncates passwords longer than 72 bytes.
 * Passwords exceeding 72 UTF-8 bytes are explicitly rejected to prevent silent truncation.
 */
const MAX_PASSWORD_BYTES = 72;

/**
 * Supported bcrypt cost parameter range during verification.
 * The standard bcrypt specification allows costs 4 to 31.
 * As an application-level resource protection measure against Denial of Service (DoS) attacks,
 * we restrict verification to costs 4 through 14. Hashes with costs > 14 are rejected
 * before calling bcrypt.compare to prevent CPU exhaustion.
 * NOTE: This is an application-level resource protection decision and may need adjustment
 * if the hashing policy changes later.
 */
const MIN_VERIFY_COST = 4;
const MAX_VERIFY_COST = 14;

/**
 * Regular expression validating expected bcrypt hash format:
 * - Prefix: $2a$, $2b$, or $2y$
 * - Cost: 2-digit integer followed by $
 * - Salt & Digest: 53 characters from the bcrypt base64 character set (./A-Za-z0-9)
 * Total length is exactly 60 characters.
 */
const BCRYPT_HASH_REGEX = /^\$2[aby]\$([0-9]{2})\$[A-Za-z0-9./]{53}$/;

/**
 * Hashes a plaintext password using bcrypt with 12 salt rounds.
 *
 * @param {string} password - The plaintext password to hash.
 * @returns {Promise<string>} The generated 60-character bcrypt hash.
 * @throws {TypeError} If password is not a string.
 * @throws {Error} If password is empty, shorter than 6 characters, or exceeds 72 UTF-8 bytes.
 */
async function hashPassword(password) {
  if (typeof password !== 'string') {
    throw new TypeError('Password must be a string');
  }

  if (password.length === 0) {
    throw new Error('Password cannot be empty');
  }

  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long`);
  }

  const byteLength = Buffer.byteLength(password, 'utf8');
  if (byteLength > MAX_PASSWORD_BYTES) {
    throw new Error(`Password cannot exceed ${MAX_PASSWORD_BYTES} UTF-8 bytes`);
  }

  // Generate hash asynchronously with the fixed work factor
  return await bcrypt.hash(password, SALT_ROUNDS);
}

/**
 * Verifies a plaintext password against a stored bcrypt hash.
 *
 * @param {string} password - The candidate plaintext password.
 * @param {string} passwordHash - The stored bcrypt hash to compare against.
 * @returns {Promise<boolean>} True if password matches, false for mismatch or malformed credential input.
 * @throws {Error} Sanitized error if an unexpected internal bcrypt execution failure occurs.
 */
async function comparePassword(password, passwordHash) {
  // Reject invalid input types safely
  if (typeof password !== 'string' || typeof passwordHash !== 'string') {
    return false;
  }

  // Reject empty inputs safely
  if (password.length === 0 || passwordHash.length === 0) {
    return false;
  }

  // Enforce 72-byte limit during comparison to prevent DoS
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    return false;
  }

  // Validate stored bcrypt hash format
  const match = passwordHash.match(BCRYPT_HASH_REGEX);
  if (!match) {
    return false;
  }

  // Validate embedded cost parameter within application-supported range [4..14]
  const cost = parseInt(match[1], 10);
  if (isNaN(cost) || cost < MIN_VERIFY_COST || cost > MAX_VERIFY_COST) {
    return false;
  }

  try {
    return await bcrypt.compare(password, passwordHash);
  } catch (err) {
    // Distinguish unexpected internal execution failures from ordinary credential mismatches.
    // Propagate a sanitized error without exposing raw exception details, passwords, or hashes.
    throw new Error('Password comparison failed due to an unexpected internal error');
  }
}

module.exports = {
  hashPassword,
  comparePassword,
};
