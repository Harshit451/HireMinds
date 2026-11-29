const rateLimit = require('express-rate-limit');

/**
 * Rate Limiting Middleware for Authentication Routes.
 *
 * NOTE: For local development, this uses the default in-memory store.
 * Before deploying to Render or any reverse-proxy infrastructure, verify trust proxy
 * settings so client IP addresses are accurately resolved without trusting spoofed headers.
 * Note that per-IP limits alone do not fully prevent distributed brute-force attacks,
 * but mitigate automated credential stuffing and single-source password spraying.
 */

// Signin rate limiter: 10 attempts per 15 minutes per IP
const signinLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // 10 attempts per window
  standardHeaders: true, // Return standard RateLimit-* headers
  legacyHeaders: false, // Disable X-RateLimit-* headers
  statusCode: 429,
  message: {
    status: 'error',
    message: 'Too many signin attempts from this IP address. Please try again after 15 minutes.',
  },
});

// Signup rate limiter: 5 registration attempts per hour per IP
const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5, // 5 attempts per window
  standardHeaders: true,
  legacyHeaders: false,
  statusCode: 429,
  message: {
    status: 'error',
    message: 'Too many accounts created from this IP address. Please try again after an hour.',
  },
});

/**
 * Test helper to reset in-memory hit counts for local IPs.
 */
function resetLimiters() {
  const ips = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
  for (const ip of ips) {
    if (signinLimiter.resetKey) signinLimiter.resetKey(ip);
    if (signupLimiter.resetKey) signupLimiter.resetKey(ip);
  }
}

module.exports = {
  signinLimiter,
  signupLimiter,
  resetLimiters,
};
