'use strict';

const config = require('../../config');

/**
 * Simple API key authentication middleware.
 * Checks for `X-API-Key` header matching the configured API_KEY.
 */
function apiKeyAuth(req, res, next) {
  const providedKey = req.headers['x-api-key'];

  if (!providedKey) {
    return res.status(401).json({
      success: false,
      error: 'Missing X-API-Key header',
    });
  }

  if (providedKey !== config.api.apiKey) {
    return res.status(403).json({
      success: false,
      error: 'Invalid API key',
    });
  }

  next();
}

module.exports = apiKeyAuth;
