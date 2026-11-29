const express = require('express');
const router = express.Router();
const { signup, signin, getCurrentUser } = require('../controllers/authController');
const { requireAuth } = require('../middleware/authMiddleware');
const { signinLimiter, signupLimiter } = require('../middleware/authRateLimiter');

/**
 * Authentication Routes mounted under /api/auth
 */

// POST /api/auth/signup - User registration with dedicated rate limiting
router.post('/signup', signupLimiter, signup);

// POST /api/auth/signin - User authentication with dedicated rate limiting
router.post('/signin', signinLimiter, signin);

// GET /api/auth/me - Retrieve current authenticated user profile
router.get('/me', requireAuth, getCurrentUser);

module.exports = router;
