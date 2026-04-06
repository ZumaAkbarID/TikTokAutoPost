'use strict';

const express = require('express');
const router = express.Router();
const storage = require('../../utils/storage');
const logger = require('../../utils/logger');

/**
 * POST /accounts
 * Register a new TikTok account.
 *
 * Body: { username, proxy?, notes? }
 */
router.post('/', async (req, res, next) => {
  try {
    const { username, proxy, notes } = req.body;

    if (!username || typeof username !== 'string') {
      return res.status(400).json({ success: false, error: 'username is required' });
    }

    const account = await storage.createAccount({ username: username.trim(), proxy, notes });
    res.status(201).json({ success: true, account });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /accounts
 * List all registered accounts.
 */
router.get('/', async (req, res, next) => {
  try {
    const accounts = await storage.getAllAccounts();

    // Strip sensitive internal fields
    const sanitized = accounts.map(({ cookieFile: _cf, ...rest }) => rest);
    res.json({ success: true, count: sanitized.length, accounts: sanitized });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /accounts/:id
 * Get single account details.
 */
router.get('/:id', async (req, res, next) => {
  try {
    const account = await storage.getAccountById(req.params.id);
    if (!account) return res.status(404).json({ success: false, error: 'Account not found' });

    const { cookieFile: _cf, ...rest } = account;
    res.json({ success: true, account: rest });
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /accounts/:id
 * Remove an account and all its cookies/session data.
 */
router.delete('/:id', async (req, res, next) => {
  try {
    const account = await storage.deleteAccount(req.params.id);
    res.json({ success: true, message: `Account ${account.username} deleted` });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /accounts/:id/cookies
 * Import cookies for an account.
 *
 * Accepts TWO formats — both work:
 *
 * 1. Cookie Editor export (Chrome/Firefox extension):
 *    Array of objects with { name, value, domain, expirationDate, sameSite, ... }
 *
 * 2. Playwright format (already converted):
 *    Array of objects with { name, value, domain, expires, sameSite, ... }
 *
 * Body: { cookies: [ ...cookieObjects ] }
 */
router.post('/:id/cookies', async (req, res, next) => {
  try {
    const account = await storage.getAccountById(req.params.id);
    if (!account) return res.status(404).json({ success: false, error: 'Account not found' });

    const { cookies } = req.body;
    if (!Array.isArray(cookies) || cookies.length === 0) {
      return res.status(400).json({ success: false, error: 'cookies must be a non-empty array' });
    }

    // Convert Cookie Editor format → Playwright format
    const SAMESITE_MAP = {
      no_restriction: 'None',
      lax: 'Lax',
      strict: 'Strict',
      unspecified: 'None',
    };

    const converted = cookies.map((c) => {
      // Detect if already Playwright format (has `expires` not `expirationDate`)
      const isCookieEditor = 'expirationDate' in c && !('expires' in c);

      if (!isCookieEditor) return c; // Already Playwright format — pass through

      const sameSiteRaw = (c.sameSite || '').toLowerCase();
      const sameSite = SAMESITE_MAP[sameSiteRaw] || 'None';

      return {
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path || '/',
        expires: c.expirationDate ? Math.floor(c.expirationDate) : -1,
        httpOnly: c.httpOnly || false,
        secure: c.secure !== undefined ? c.secure : true,
        sameSite,
      };
    });

    await storage.saveCookies(req.params.id, converted);

    const SESSION_KEYS = ['sessionid', 'sessionid_ss', 'sid_guard', 'uid_tt'];
    const found = converted.filter((c) => SESSION_KEYS.includes(c.name)).map((c) => c.name);

    logger.info('Cookies imported via API', { accountId: req.params.id, count: converted.length, sessionCookies: found });

    res.json({
      success: true,
      message: `${converted.length} cookies imported for ${account.username}`,
      sessionCookies: found,
      warning: found.length === 0 ? 'No session cookies found — login may fail' : undefined,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /accounts/:id/cookies
 * Clear cookies for an account (forces re-login).
 */
router.delete('/:id/cookies', async (req, res, next) => {
  try {
    const account = await storage.getAccountById(req.params.id);
    if (!account) return res.status(404).json({ success: false, error: 'Account not found' });

    await storage.deleteCookies(req.params.id);
    res.json({ success: true, message: `Cookies cleared for ${account.username}` });
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /accounts/:id
 * Update account metadata (proxy, notes, status).
 */
router.patch('/:id', async (req, res, next) => {
  try {
    const account = await storage.getAccountById(req.params.id);
    if (!account) return res.status(404).json({ success: false, error: 'Account not found' });

    const allowedFields = ['proxy', 'notes', 'status'];
    const updates = {};
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    }

    const updated = await storage.updateAccount(req.params.id, updates);
    const { cookieFile: _cf, ...rest } = updated;
    res.json({ success: true, account: rest });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
