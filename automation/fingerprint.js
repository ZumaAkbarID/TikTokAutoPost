'use strict';

/**
 * Fingerprint rotation system.
 *
 * Provides realistic mobile device profiles to make Playwright sessions
 * appear as genuine mobile browsers (Android Chrome / iOS Safari-like).
 * A consistent profile is assigned per account session to avoid
 * mid-session fingerprint shifts (which look suspicious).
 */

const DEVICE_PROFILES = [
  {
    name: 'Samsung Galaxy S23 Ultra',
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    locale: 'en-US',
    timezone: 'America/New_York',
    platform: 'Android',
    colorScheme: 'dark',
  },
  {
    name: 'Google Pixel 8',
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
    viewport: { width: 393, height: 851 },
    deviceScaleFactor: 2.75,
    isMobile: true,
    hasTouch: true,
    locale: 'en-US',
    timezone: 'America/Los_Angeles',
    platform: 'Android',
    colorScheme: 'dark',
  },
  {
    name: 'Samsung Galaxy S22',
    userAgent:
      'Mozilla/5.0 (Linux; Android 13; SM-S901B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Mobile Safari/537.36',
    viewport: { width: 360, height: 780 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    locale: 'en-GB',
    timezone: 'Europe/London',
    platform: 'Android',
    colorScheme: 'light',
  },
  {
    name: 'OnePlus 11',
    userAgent:
      'Mozilla/5.0 (Linux; Android 13; CPH2449) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36',
    viewport: { width: 412, height: 919 },
    deviceScaleFactor: 2.625,
    isMobile: true,
    hasTouch: true,
    locale: 'en-IN',
    timezone: 'Asia/Kolkata',
    platform: 'Android',
    colorScheme: 'dark',
  },
  {
    name: 'Xiaomi Redmi Note 12',
    userAgent:
      'Mozilla/5.0 (Linux; Android 13; 23028RA60L) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36',
    viewport: { width: 393, height: 873 },
    deviceScaleFactor: 2.75,
    isMobile: true,
    hasTouch: true,
    locale: 'id-ID',
    timezone: 'Asia/Jakarta',
    platform: 'Android',
    colorScheme: 'dark',
  },
];

const DESKTOP_PROFILES = [
  {
    name: 'Windows Chrome 124',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    locale: 'en-US',
    timezone: 'America/New_York',
    platform: 'Win32',
    colorScheme: 'dark',
  },
  {
    name: 'macOS Chrome 124',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    isMobile: false,
    hasTouch: false,
    locale: 'en-US',
    timezone: 'America/Los_Angeles',
    platform: 'MacIntel',
    colorScheme: 'dark',
  },
  {
    name: 'Linux Chrome 124',
    userAgent:
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    viewport: { width: 1366, height: 768 },
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    locale: 'en-US',
    timezone: 'Asia/Jakarta',
    platform: 'Linux x86_64',
    colorScheme: 'dark',
  },
];

/**
 * Get a deterministic profile for a given account ID.
 * Same account always gets the same profile (consistent fingerprint).
 * @param {string} accountId
 * @returns {Object} device profile
 */
function getProfileForAccount(accountId) {
  const hash = accountId.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0);
  const profile = DEVICE_PROFILES[hash % DEVICE_PROFILES.length];
  return { ...profile };
}

/**
 * Get a random profile (for one-off sessions like cookie export).
 */
function getRandomProfile() {
  return { ...DEVICE_PROFILES[Math.floor(Math.random() * DEVICE_PROFILES.length)] };
}

/**
 * Get a deterministic desktop profile for upload page use.
 * Desktop UA is required — mobile UA causes TikTok to redirect to the app.
 * @param {string} accountId
 */
function getDesktopProfile(accountId) {
  const hash = accountId.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0);
  return { ...DESKTOP_PROFILES[hash % DESKTOP_PROFILES.length] };
}

/**
 * Build the stealth scripts to inject into every page.
 * These mask headless/automation indicators.
 * @param {Object} profile - device profile
 * @returns {string} JavaScript to inject
 */
function buildStealthScript(profile) {
  return `
    // 1. Override navigator.webdriver
    Object.defineProperty(navigator, 'webdriver', {
      get: () => undefined,
      configurable: true,
    });

    // 2. Override navigator.plugins (headless has 0 plugins)
    Object.defineProperty(navigator, 'plugins', {
      get: () => {
        const arr = [
          { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
          { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai', description: '' },
          { name: 'Native Client', filename: 'internal-nacl-plugin', description: '' },
        ];
        arr.__proto__ = PluginArray.prototype;
        return arr;
      },
      configurable: true,
    });

    // 3. Override navigator.languages
    Object.defineProperty(navigator, 'languages', {
      get: () => ['${profile.locale}', 'en'],
      configurable: true,
    });

    // 4. Spoof WebGL renderer (fingerprint masking)
    const getParameter = WebGLRenderingContext.prototype.getParameter;
    WebGLRenderingContext.prototype.getParameter = function(parameter) {
      if (parameter === 37445) return 'Intel Inc.';
      if (parameter === 37446) return 'Intel Iris OpenGL Engine';
      return getParameter.call(this, parameter);
    };

    // 5. Override platform
    Object.defineProperty(navigator, 'platform', {
      get: () => '${profile.platform}',
      configurable: true,
    });

    // 6. Mask chrome headless via window.chrome
    if (!window.chrome) {
      window.chrome = { runtime: {} };
    }

    // 7. Prevent automation detection via permissions
    const originalQuery = window.navigator.permissions && window.navigator.permissions.query;
    if (originalQuery) {
      window.navigator.permissions.query = (parameters) =>
        parameters.name === 'notifications'
          ? Promise.resolve({ state: Notification.permission })
          : originalQuery(parameters);
    }

    // 8. Override toString for function detection
    const nativeToString = Function.prototype.toString;
    Function.prototype.toString = function() {
      if (this === window.navigator.permissions.query) {
        return 'function query() { [native code] }';
      }
      return nativeToString.call(this);
    };
  `;
}

module.exports = { getProfileForAccount, getRandomProfile, getDesktopProfile, buildStealthScript, DEVICE_PROFILES, DESKTOP_PROFILES };
