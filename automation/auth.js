'use strict';

const logger = require('../utils/logger');
const storage = require('../utils/storage');

/**
 * Load cookies from disk and inject them into a Playwright browser context.
 * @param {string} accountId
 * @param {import('playwright').BrowserContext} context
 * @returns {Promise<boolean>} true if cookies were loaded
 */
async function loadCookies(accountId, context) {
  const cookies = await storage.loadCookies(accountId);

  if (!cookies || cookies.length === 0) {
    logger.warn('No cookies found for account', { accountId });
    return false;
  }

  const now = Date.now() / 1000;
  const validCookies = cookies.filter((c) => !c.expires || c.expires === -1 || c.expires > now);

  if (validCookies.length === 0) {
    logger.warn('All cookies expired for account', { accountId });
    return false;
  }

  const SAMESITE_MAP = {
    no_restriction: 'None',
    unspecified: 'None',
    lax: 'Lax',
    strict: 'Strict',
    none: 'None',
  };

  const normalized = validCookies.map((c) => {
    const raw = (c.sameSite || '').toLowerCase();
    const sameSite = SAMESITE_MAP[raw] || 'None';
    return { ...c, sameSite };
  });

  await context.addCookies(normalized);
  logger.info(`Loaded ${validCookies.length} cookies for account`, { accountId });
  return true;
}

/**
 * Save current cookies from context to disk.
 * @param {string} accountId
 * @param {import('playwright').BrowserContext} context
 */
async function saveCookies(accountId, context) {
  const cookies = await context.cookies();
  await storage.saveCookies(accountId, cookies);
  logger.info(`Saved ${cookies.length} cookies for account`, { accountId });
}

/**
 * Check if session appears valid by looking for key TikTok auth cookies.
 * @param {import('playwright').BrowserContext} context
 * @returns {Promise<boolean>}
 */
async function isSessionValid(context) {
  const cookies = await context.cookies('https://www.tiktok.com');

  const sessionCookieNames = ['sessionid', 'sessionid_ss', 'sid_guard', 'uid_tt'];
  const found = cookies.filter((c) => sessionCookieNames.includes(c.name));

  if (found.length === 0) return false;

  const now = Date.now() / 1000;
  const allValid = found.every((c) => !c.expires || c.expires === -1 || c.expires > now);

  return allValid;
}

module.exports = { loadCookies, saveCookies, isSessionValid };
