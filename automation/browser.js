'use strict';

const { chromium } = require('playwright');
const path = require('path');
const config = require('../config');
const logger = require('../utils/logger');
const { getProfileForAccount, buildStealthScript } = require('./fingerprint');
const { getNextProxy } = require('../utils/proxy');
const { getSessionDir } = require('../utils/storage');

// Shared proxy rotation state (per process)
const proxyRotationState = new Map();

/**
 * Launch a Playwright persistent browser context for a given account.
 *
 * Uses:
 *  - Per-account user data directory (session isolation + cookie persistence)
 *  - Mobile device fingerprint matching the account's profile
 *  - Stealth script injections on every page
 *  - Optional proxy from account config
 *
 * @param {Object} account - Account object from storage
 * @returns {Promise<{ browser: import('playwright').Browser, context: import('playwright').BrowserContext }>}
 */
async function launchBrowser(account) {
  const profile = getProfileForAccount(account.id);
  const proxy = getNextProxy(account, proxyRotationState);
  const userDataDir = getSessionDir(account.id);

  logger.info('Launching browser', {
    accountId: account.id,
    profile: profile.name,
    headless: config.browser.headless,
    proxy: proxy ? proxy.server : 'none',
  });

  // Stealth chromium launch args
  const launchArgs = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-blink-features=AutomationControlled',
    '--disable-infobars',
    '--disable-dev-shm-usage',
    '--disable-accelerated-2d-canvas',
    '--no-first-run',
    '--no-zygote',
    '--disable-gpu',
    '--disable-features=VizDisplayCompositor',
    '--lang=en-US',
  ];

  const contextOptions = {
    userAgent: profile.userAgent,
    viewport: profile.viewport,
    deviceScaleFactor: profile.deviceScaleFactor,
    isMobile: profile.isMobile,
    hasTouch: profile.hasTouch,
    locale: profile.locale,
    timezoneId: profile.timezone,
    colorScheme: profile.colorScheme,
    permissions: ['geolocation', 'notifications'],
    extraHTTPHeaders: {
      'Accept-Language': `${profile.locale},en;q=0.9`,
      'sec-ch-ua-mobile': '?1',
    },
  };

  if (proxy) {
    contextOptions.proxy = proxy;
  }

  // Use system Chromium on Docker/VPS if env var is set, otherwise use Playwright's bundled binary
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined;
  if (executablePath) {
    logger.info('Using system Chromium executable', { executablePath });
  }

  // Use persistent context (survives browser restarts, keeps session cookies on disk)
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: config.browser.headless,
    executablePath,
    args: launchArgs,
    timeout: config.browser.timeout,
    ...contextOptions,
  });

  // Inject stealth scripts into every new page before it loads
  const stealthScript = buildStealthScript(profile);
  await context.addInitScript(stealthScript);

  // Intercept and block unnecessary resources to speed up page loads
  await context.route('**/*.{png,jpg,jpeg,gif,webp,svg,woff,woff2,ttf}', async (route) => {
    const url = route.request().url();
    // Allow TikTok CDN assets that may be required for the upload form
    if (url.includes('tiktok.com') && (url.includes('upload') || url.includes('webcast'))) {
      await route.continue();
    } else {
      await route.abort();
    }
  });

  logger.info('Browser context created', { accountId: account.id });

  return { context };
}

/**
 * Close a browser context gracefully.
 * @param {import('playwright').BrowserContext} context
 */
async function closeBrowser(context) {
  try {
    await context.close();
    logger.debug('Browser context closed');
  } catch (err) {
    logger.warn('Error closing browser context', { error: err.message });
  }
}

module.exports = { launchBrowser, closeBrowser };
