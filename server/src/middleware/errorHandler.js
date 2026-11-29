/**
 * 404 Not Found Middleware
 */
function notFound(req, res, next) {
  const error = new Error(`Not Found - ${req.originalUrl}`);
  res.status(404);
  next(error);
}

/**
 * Centralized Error Handling Middleware
 */
function errorHandler(err, req, res, next) {
  // Handle body-parser malformed JSON syntax errors
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      status: 'error',
      message: 'Malformed JSON payload in request body.',
    });
  }

  // Handle oversized request entity (payload too large)
  if (err.type === 'entity.too.large' || err.status === 413) {
    return res.status(413).json({
      status: 'error',
      message: 'Request payload exceeds allowable size limit.',
    });
  }

  const statusCode = res.statusCode === 200 ? (err.status || 500) : res.statusCode;
  res.status(statusCode);

  // Sanitize 500 internal server error messages to prevent leakage
  let message = err.message || 'Internal Server Error';
  const isAuthRoute = /^\/api\/auth(?:[/?]|$)/i.test(req.originalUrl);
  if (statusCode === 500 && (isAuthRoute || process.env.NODE_ENV === 'production')) {
    message = 'An unexpected internal error occurred.';
  }

  const response = {
    status: 'error',
    message,
  };

  // Do not expose stack traces through authentication routes or in production

  if (process.env.NODE_ENV !== 'production' && !isAuthRoute) {
    response.stack = err.stack;
  }

  res.json(response);
}

module.exports = {
  notFound,
  errorHandler,
};
