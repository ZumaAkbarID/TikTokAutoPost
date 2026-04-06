'use strict';

const Redis = require('ioredis');
const config = require('../config');
const logger = require('../utils/logger');

let _redis = null;

function getRedis() {
  if (!_redis) {
    _redis = new Redis({
      host: config.redis.host,
      port: config.redis.port,
      password: config.redis.password,
      lazyConnect: true,
      retryStrategy: (times) => Math.min(times * 200, 5000),
    });
    _redis.on('error', (err) => logger.error('Redis (lock) error', { error: err.message }));
  }
  return _redis;
}

const LOCK_PREFIX = 'tiktok:account:lock:';
const LOCK_TTL_MS = 180000; // 3 minutes — covers job timeout

/**
 * Acquire a per-account execution lock.
 * Returns a release function, or null if the account is already busy.
 *
 * @param {string} accountId
 * @returns {Promise<(() => Promise<void>) | null>}
 */
async function acquireAccountLock(accountId) {
  const redis = getRedis();
  const key = `${LOCK_PREFIX}${accountId}`;

  // SET key value NX PX ttl — only sets if not already set
  const result = await redis.set(key, '1', 'NX', 'PX', LOCK_TTL_MS);

  if (result !== 'OK') {
    logger.warn('Account already has an active job (lock held)', { accountId });
    return null;
  }

  logger.debug('Account lock acquired', { accountId });

  // Return release function
  return async () => {
    await redis.del(key);
    logger.debug('Account lock released', { accountId });
  };
}

/**
 * Check if an account currently has an active job.
 * @param {string} accountId
 * @returns {Promise<boolean>}
 */
async function isAccountLocked(accountId) {
  const redis = getRedis();
  const key = `${LOCK_PREFIX}${accountId}`;
  const val = await redis.get(key);
  return val !== null;
}

module.exports = { acquireAccountLock, isAccountLocked };
