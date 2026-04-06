'use strict';

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * TikTok Manual Upload Test Script
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Standalone test — no queue, no worker, no Redis required.
 * Directly launches Playwright and walks through a TikTok upload.
 *
 * Usage:
 *   node upload_test.js [account_id]
 *
 * If no account_id is provided, uses the first registered account.
 * If no session exists, pauses for manual login.
 * ─────────────────────────────────────────────────────────────────────────────
 */

require('dotenv').config();

const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const readline = require('readline');

// ── Reuse project utilities ───────────────────────────────────────────────────
const storage = require('./utils/storage');
const { getDesktopProfile, buildStealthScript } = require('./automation/fingerprint');
const { loadCookies, saveCookies, isSessionValid } = require('./automation/auth');
const { detectCaptcha } = require('./automation/captcha');
const { humanType, humanClick, randomDelay, microDelay } = require('./automation/humanBehavior');

// ── Post Options ─────────────────────────────────────────────────────────────
/**
 * Edit POST_OPTIONS to configure every aspect of the upload.
 * All fields have sensible defaults — only change what you need.
 */
const POST_OPTIONS = {
  // ── Video file ────────────────────────────────────────────────────────────
  videoPath: path.resolve('./example/video.mp4'),

  // ── Caption & hashtags ────────────────────────────────────────────────────
  // Hashtags are appended to caption, separated by space. Omit '#'.
  caption: 'Test Upload Video',
  hashtags: ['test', 'automation', 'playwright', 'fyp', 'okejos'],

  // ── Visibility ────────────────────────────────────────────────────────────
  // 'everyone' | 'friends' | 'only_me'
  visibility: 'friends',

  // ── Location ─────────────────────────────────────────────────────────────
  // Keyword to search; the first result is selected. Set '' to skip.
  location: 'condong catur',

  // ── Schedule ─────────────────────────────────────────────────────────────
  // enabled: true  → schedule instead of posting immediately.
  // datetime: ISO string, must be a future date/time.
  // Minutes snap to 5-min intervals: 00, 05, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55.
  schedule: {
    enabled: true,
    datetime: '2026-04-10T14:00:00',
  },

  // ── Permissions ('Show more' section) ────────────────────────────────────
  allowComment: true,
  allowReuse: true,

  // ── Disclosures ('Show more' section) ────────────────────────────────────
  discloseContent: true,   // 'Disclose post content' toggle, if true, one of yourBrand or brandedContent must be true
  yourBrand: false,   // checkbox — only visible when discloseContent: true
  brandedContent: true,   // checkbox — only visible when discloseContent: true

  // ── AI-Generated Content ──────────────────────────────────────────────────
  aigcLabel: true,
};

// ── Internal constants ────────────────────────────────────────────────────────
const COOKIE_FILE = path.resolve('./example/cookie.json');
const LOGS_DIR = path.resolve('./logs');
const SESSION_DIR = path.resolve('./data/sessions/test-session');
const TIKTOK_UPLOAD_URL = 'https://www.tiktok.com/tiktokstudio/upload?from=webapp';

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Convert Chrome extension cookie format → Playwright format.
 * Chrome ext uses: expirationDate (float), sameSite string variants, extra fields.
 * Playwright uses: expires (number), sameSite: 'Strict'|'Lax'|'None'.
 */
function normalizeCookies(rawCookies) {
  const sameSiteMap = {
    'no_restriction': 'None',
    'lax': 'Lax',
    'strict': 'Strict',
    'unspecified': 'None',
  };

  return rawCookies.map((c) => {
    const cookie = {
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path || '/',
      secure: c.secure ?? true,
      httpOnly: c.httpOnly ?? false,
    };

    // expirationDate (Chrome) → expires (Playwright)
    if (c.expirationDate) {
      cookie.expires = Math.floor(c.expirationDate);
    } else if (!c.session) {
      cookie.expires = -1;
    }
    // session cookies: omit expires entirely

    // Normalize sameSite
    const raw = (c.sameSite || '').toLowerCase();
    cookie.sameSite = sameSiteMap[raw] || 'None';

    return cookie;
  });
}

/** Load and normalize cookies from example/cookie.json */
function loadExampleCookies() {
  if (!fs.existsSync(COOKIE_FILE)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(COOKIE_FILE, 'utf-8'));
    return normalizeCookies(Array.isArray(raw) ? raw : []);
  } catch (e) {
    warn(`Failed to parse ${COOKIE_FILE}: ${e.message}`);
    return null;
  }
}

/** Ensure directories exist */
function ensureDirs() {
  for (const dir of [LOGS_DIR, SESSION_DIR, path.dirname(POST_OPTIONS.videoPath)]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/** Step logger — clear, numbered output */
let _stepNum = 0;
function step(msg) {
  _stepNum++;
  console.log(`\n[STEP ${_stepNum}] ${msg}`);
}

function log(msg) { console.log(`         ${msg}`); }
function warn(msg) { console.warn(`  ⚠️  ${msg}`); }
function ok(msg) { console.log(`  ✅  ${msg}`); }
function fail(msg) { console.error(`  ❌  ${msg}`); }

/** Save a screenshot to /logs */
async function screenshot(page, name) {
  const filePath = path.join(LOGS_DIR, `${name}-${Date.now()}.png`);
  try {
    await page.screenshot({ path: filePath, fullPage: true });
    log(`📸 Screenshot saved: ${path.basename(filePath)}`);
  } catch (e) {
    warn(`Could not take screenshot: ${e.message}`);
  }
  return filePath;
}

/** Pause and wait for ENTER key */
function waitForEnter(prompt) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log(`\n  👉 ${prompt}\n`);
    rl.question('     Press ENTER when ready... ', () => {
      rl.close();
      resolve();
    });
  });
}

/**
 * Try to find a selector, retrying up to maxRetries times.
 * Each attempt waits up to `timeoutMs` before giving up and retrying.
 * @param {import('playwright').Page | import('playwright').Frame} ctx
 * @param {string} selector
 * @param {number} maxRetries
 * @param {number} timeoutMs    - Per-attempt timeout (ms)
 * @param {number} retryDelayMs - Wait between attempts (ms)
 */
async function waitForSelectorWithRetry(ctx, selector, maxRetries = 3, timeoutMs = 20000, retryDelayMs = 3000) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const el = await ctx.waitForSelector(selector, { timeout: timeoutMs, state: 'attached' });
      if (el) return el;
    } catch {
      if (attempt < maxRetries) {
        warn(`Selector not found (attempt ${attempt}/${maxRetries}): ${selector} — retrying in ${retryDelayMs}ms...`);
        await randomDelay(retryDelayMs - 300, retryDelayMs + 300);
      }
    }
  }
  throw new Error(`Selector not found after ${maxRetries} attempts: ${selector}`);
}

/**
 * Navigate to a URL and wait until the page is truly ready.
 * Uses 'networkidle' to ensure JS-rendered content has loaded.
 * Falls back gracefully if networkidle times out (slow connection).
 * @param {import('playwright').Page} page
 * @param {string} url
 */
async function gotoAndWait(page, url) {
  log(`→ ${url}`);
  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
    log('Page fully loaded (networkidle)');
  } catch {
    // networkidle timed out — page may still be usable, continue cautiously
    warn('networkidle timeout — page may still be loading. Waiting 5s extra...');
    await randomDelay(5000, 7000);
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  ensureDirs();

  console.log('');
  console.log('══════════════════════════════════════════════════');
  console.log('   TikTok Upload Test Script');
  console.log('══════════════════════════════════════════════════');

  // ── Load account ────────────────────────────────────────────────────────────
  step('Loading account configuration');

  const argAccountId = process.argv[2];
  let account = null;

  if (argAccountId) {
    account = await storage.getAccountById(argAccountId);
    if (!account) {
      fail(`Account not found: ${argAccountId}`);
      process.exit(1);
    }
    ok(`Using account: ${account.username} (${account.id})`);
  } else {
    const all = await storage.getAllAccounts();
    if (all.length === 0) {
      warn('No accounts registered. Running in anonymous session mode.');
      // Create a pseudo-account for fingerprint / session dir
      account = { id: 'test-session', username: 'test', proxy: null };
    } else {
      account = all[0];
      ok(`No account_id given — using first account: ${account.username} (${account.id})`);
    }
  }

  // ── Validate video file ─────────────────────────────────────────────────────
  step('Validating video file');
  if (!fs.existsSync(POST_OPTIONS.videoPath)) {
    fail(`Video file not found: ${POST_OPTIONS.videoPath}`);
    fail('Create the directory and place your video there: ./example/video.mp4');
    process.exit(1);
  }
  const videoStat = fs.statSync(POST_OPTIONS.videoPath);
  ok(`Video found: ${POST_OPTIONS.videoPath} (${(videoStat.size / 1024 / 1024).toFixed(1)} MB)`);

  // ── Launch browser ──────────────────────────────────────────────────────────
  step('Launching Chromium browser (headless: false)');

  // Upload page MUST use a desktop profile.
  // Mobile UA causes TikTok to redirect to the app via tiktokstudio.onelink.me
  const profile = getDesktopProfile(account.id);

  log(`Device profile: ${profile.name}`);
  log(`User-agent:     ${profile.userAgent.slice(0, 80)}...`);

  // Use account-specific session dir, or fallback test-session dir
  const userDataDir = account.id === 'test-session'
    ? SESSION_DIR
    : path.resolve(`./data/sessions/${account.id}`);

  fs.mkdirSync(userDataDir, { recursive: true });

  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    slowMo: 150,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-blink-features=AutomationControlled',
      '--disable-infobars',
      '--disable-dev-shm-usage',
      '--lang=en-US',
    ],
    userAgent: profile.userAgent,
    viewport: profile.viewport,
    deviceScaleFactor: profile.deviceScaleFactor,
    isMobile: profile.isMobile,
    hasTouch: profile.hasTouch,
    locale: profile.locale,
    timezoneId: profile.timezone,
    colorScheme: profile.colorScheme,
    extraHTTPHeaders: {
      'Accept-Language': `${profile.locale},en;q=0.9`,
      'sec-ch-ua-mobile': '?0',  // Desktop: not mobile
    },
  });

  // Inject stealth scripts
  await context.addInitScript(buildStealthScript(profile));

  // Block ONLY external deep link redirect domains.
  // These trigger the "Open xdg-open?" OS dialog and stall the script.
  // ⚠️  Do NOT block tiktok.com paths — /tiktokstudio/upload is the real upload page!
  await context.route('**/*.onelink.me/**', (route) => {
    log(`🚫 Blocked deep link: ${route.request().url()}`);
    route.abort();
  });
  await context.route('**/*.app.link/**', (route) => {
    log(`🚫 Blocked deep link: ${route.request().url()}`);
    route.abort();
  });
  ok('Browser launched');

  let page = null;

  try {
    // ── Load cookies from example/cookie.json ────────────────────────────────
    step(`Loading cookies from ${COOKIE_FILE}`);

    let cookiesInjected = false;
    const exampleCookies = loadExampleCookies();

    if (exampleCookies && exampleCookies.length > 0) {
      await context.addCookies(exampleCookies);
      cookiesInjected = true;
      const sessionNames = exampleCookies
        .filter((c) => ['sessionid', 'sessionid_ss', 'sid_guard', 'uid_tt'].includes(c.name))
        .map((c) => c.name);
      ok(`Injected ${exampleCookies.length} cookies from example/cookie.json`);
      log(`Session cookies found: ${sessionNames.join(', ') || 'none'}`);
    } else {
      warn(`${COOKIE_FILE} not found or empty — will fall back to manual login`);

      // Fallback: try storage cookies if account is registered
      if (account.id !== 'test-session') {
        const loaded = await loadCookies(account.id, context);
        if (loaded) {
          cookiesInjected = true;
          ok('Cookies loaded from account storage');
        }
      }
    }

    // ── Open TikTok upload page ───────────────────────────────────────────────
    step(`Navigating to ${TIKTOK_UPLOAD_URL}`);

    page = await context.newPage();
    page.setDefaultTimeout(90000); // Generous timeout for slow connections

    await gotoAndWait(page, TIKTOK_UPLOAD_URL);
    await randomDelay(2000, 3000);

    // ── Captcha check (early) ─────────────────────────────────────────────────
    if (await detectCaptcha(page)) {
      console.log('\n  🚨 CAPTCHA DETECTED');
      await screenshot(page, 'captcha-detected');
      await waitForEnter('Solve the captcha in the browser, then press ENTER to continue');
    }

    // ── Session check ─────────────────────────────────────────────────────────
    step('Verifying TikTok session');

    const sessionOk = await isSessionValid(context);

    if (!sessionOk) {
      if (cookiesInjected) {
        warn('Cookies were injected but session still appears invalid');
        warn('Cookies may be expired or tied to a different region/device');
        log(`Current URL: ${page.url()}`);
        await screenshot(page, 'session-invalid');
        await waitForEnter('You can try logging in manually in the browser, then press ENTER to continue (or CTRL+C to abort)');
      } else {
        warn('Not logged in — pausing for manual login');
        log(`Current URL: ${page.url()}`);
        await screenshot(page, 'before-login');
        await waitForEnter('Log into TikTok in the browser window, then press ENTER to continue');
      }

      // Navigate to upload page after login
      log('Navigating to upload page...');
      await gotoAndWait(page, TIKTOK_UPLOAD_URL);
      await randomDelay(2000, 3000);
    } else {
      ok('Session is valid — logged in successfully');
    }

    // ── Screenshot before upload ──────────────────────────────────────────────
    step('Taking pre-upload screenshot');
    await screenshot(page, 'before-upload');

    // ── Find upload form (handle iframe) ──────────────────────────────────────
    step('Locating upload form');

    let uploadCtx = page;

    // Strategy: race between finding file input on main page vs inside an iframe.
    // TikTok sometimes wraps the form in an iframe, sometimes not.
    // We probe both simultaneously and use whichever resolves first.
    log('Scanning for upload form (main page or iframe)...');

    try {
      // First, give the page time to render dynamic content
      await page.waitForLoadState('domcontentloaded', { timeout: 30000 }).catch(() => { });

      // Try to detect an iframe containing the upload form
      const iframeEl = await page.waitForSelector(
        'iframe[src*="upload"], iframe[src*="creator"], iframe[src*="studio"]',
        { timeout: 12000, state: 'attached' }
      );

      if (iframeEl) {
        // Wait for the iframe to fully load before accessing its frame
        await iframeEl.waitForElementState('visible').catch(() => { });
        await randomDelay(1500, 2500);

        const frame = await iframeEl.contentFrame();
        if (frame) {
          // Verify the iframe actually contains the file input before committing
          try {
            await frame.waitForSelector('input[type="file"]', { timeout: 15000, state: 'attached' });
            uploadCtx = frame;
            log('Upload form found inside <iframe> ✓');
          } catch {
            warn('iframe found but no file input inside — falling back to main page');
          }
        }
      }
    } catch {
      // No iframe found — form is on main page
      log('No upload iframe found — checking main page directly');
    }

    // If still on main page, wait for its file input explicitly
    if (uploadCtx === page) {
      log('Waiting for file input on main page...');
      try {
        await page.waitForSelector('input[type="file"]', { timeout: 30000, state: 'attached' });
        log('Upload form found on main page ✓');
      } catch (e) {
        warn(`File input not immediately visible: ${e.message}`);
        warn('Taking debug screenshot and continuing...');
        await screenshot(page, 'debug-no-file-input');
      }
    }

    // ── Upload video file ─────────────────────────────────────────────────────
    step('Uploading video file');
    log(`File: ${POST_OPTIONS.videoPath}`);

    const fileInput = await waitForSelectorWithRetry(uploadCtx, 'input[type="file"]');
    await fileInput.setInputFiles(POST_OPTIONS.videoPath);
    ok('Video file set on input');

    log('Waiting for TikTok to process the video...');
    await randomDelay(4000, 6000);

    // ── Captcha check after upload ────────────────────────────────────────────
    if (await detectCaptcha(page)) {
      console.log('\n  🚨 CAPTCHA DETECTED after upload');
      await screenshot(page, 'captcha-after-upload');
      await waitForEnter('Solve the captcha in the browser, then press ENTER to continue');
    }

    // Wait for processing indicator to disappear
    log('Polling for video processing to complete (max 2 min)...');
    await waitForProcessingComplete(uploadCtx, page);
    ok('Video processing complete');

    await screenshot(page, 'after-upload');

    // ── Dismiss "Turn on automatic content checks?" modal ─────────────────────
    // This modal appears after video selection. We always click "Turn on".
    await dismissContentCheckModal(page);


    // ── Fill caption ──────────────────────────────────────────────────────────
    step('Filling caption');

    // Build full caption string from POST_OPTIONS
    const fullCaption = POST_OPTIONS.hashtags.length > 0
      ? `${POST_OPTIONS.caption} ${POST_OPTIONS.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)).join(' ')}`
      : POST_OPTIONS.caption;

    log(`Caption: "${fullCaption}"`);
    await randomDelay(1500, 2500);

    let captionFilled = false;

    // Strategy 1: TikTok Studio DraftJS editor inside [data-e2e="caption_container"]
    try {
      const captionLocator = uploadCtx.locator('[data-e2e="caption_container"] .public-DraftEditor-content');
      await captionLocator.waitFor({ timeout: 15000, state: 'visible' });
      await captionLocator.click({ timeout: 10000 });
      await microDelay();
      await uploadCtx.keyboard.press('Control+a');
      await microDelay();
      await uploadCtx.keyboard.press('Backspace');
      await microDelay();
      await uploadCtx.keyboard.type(fullCaption, { delay: 60 });
      captionFilled = true;
      ok('Caption filled via DraftEditor locator');
    } catch (e) {
      warn(`Strategy 1 (DraftEditor) failed: ${e.message}`);
    }

    // Strategy 2: JS click+focus fallback
    if (!captionFilled) {
      try {
        const focused = await uploadCtx.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (!el) return false;
          el.click(); el.focus(); return true;
        }, '[data-e2e="caption_container"] .public-DraftEditor-content');
        if (focused) {
          await microDelay();
          await uploadCtx.keyboard.press('Control+a');
          await microDelay();
          await uploadCtx.keyboard.press('Backspace');
          await microDelay();
          await uploadCtx.keyboard.type(fullCaption, { delay: 60 });
          captionFilled = true;
          ok('Caption filled via JS click+focus fallback');
        }
      } catch (e) {
        warn(`Strategy 2 (JS focus) failed: ${e.message}`);
      }
    }

    if (!captionFilled) {
      warn('Could not fill caption automatically — pausing for manual input');
      await waitForEnter('Type your caption manually in the browser, then press ENTER');
    }

    await randomDelay(1500, 2500);

    // ── Apply post options (visibility, location, schedule, permissions, disclosures) ──
    step('Applying post options');
    await applyPostOptions(uploadCtx, page, POST_OPTIONS);
    await randomDelay(1000, 1500);

    // ── Click Post ────────────────────────────────────────────────────────────
    step('Clicking Post button');

    let postClicked = false;

    // Dismiss any joyride overlay still present
    await dismissJoyrideOverlay(uploadCtx);

    // Scroll post button into view
    await uploadCtx.evaluate(() => {
      const btn = document.querySelector('[data-e2e="post_video_button"]');
      if (btn) btn.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    await randomDelay(800, 1200);
    await screenshot(page, 'before-post-click');

    // Strategy 1: locator.click()
    try {
      await uploadCtx.locator('[data-e2e="post_video_button"]').click({ timeout: 15000 });
      postClicked = true;
      ok('Post button clicked via locator.click()');
    } catch {
      warn('locator.click blocked — fallback to JS evaluate');
      const clicked = await uploadCtx.evaluate(() => {
        const btn = document.querySelector('[data-e2e="post_video_button"]');
        if (btn) { btn.click(); return true; }
        return false;
      });
      if (clicked) {
        postClicked = true;
        ok('Post button clicked via JS evaluate (overlay bypass)');
      }
    }

    if (!postClicked) {
      fail('Could not find Post button — pausing for manual click');
      await waitForEnter('Click the Post button manually, then press ENTER');
    }

    await randomDelay(2000, 3000);

    // ── Captcha check after posting ───────────────────────────────────────────
    if (await detectCaptcha(page)) {
      console.log('\n  🚨 CAPTCHA DETECTED after post click');
      await screenshot(page, 'captcha-after-post');
      await waitForEnter('Solve the captcha in the browser, then press ENTER to continue');
    }

    // ── Wait for success ──────────────────────────────────────────────────────
    step('Waiting for post success indicator');
    const result = await waitForSuccess(page);
    await screenshot(page, 'after-post');

    if (result.success) {
      ok(`Post ${result.status === 'under_review' ? 'submitted (under review)' : 'successful'}!`);
      if (result.postUrl) log(`URL: ${result.postUrl}`);
      if (POST_OPTIONS.schedule.enabled) log('Note: Scheduled post — visible at scheduled time.');

      // Refresh cookies
      if (account.id !== 'test-session') {
        await saveCookies(account.id, context);
        log('Session cookies refreshed on disk');
      }
    } else {
      fail(`Post may have failed: ${result.error}`);
    }

    console.log('');
    console.log('══════════════════════════════════════════════════');
    console.log('   Test Complete!');
    if (result.success) {
      console.log('   🎉 Upload succeeded');
    } else {
      console.log('   ⚠️  Upload may have failed — check screenshot in /logs');
    }
    console.log('══════════════════════════════════════════════════');
    console.log('');

    log('Closing browser in 5 seconds...');
    await randomDelay(5000, 5000);

  } finally {
    if (page && !page.isClosed()) await page.close().catch(() => { });
    await context.close().catch(() => { });

  }
}




// ── Wait Helpers ──────────────────────────────────────────────────────────────

/**
 * Detect and dismiss TikTok's "Turn on automatic content checks?" modal.
 * This modal appears after uploading a video. We always click "Turn on".
 * Safe to call even if modal is not shown (will return quickly).
 * @param {import('playwright').Page} page
 */
async function dismissContentCheckModal(page) {
  try {
    // Wait briefly for the modal to appear (it shows ~1-2s after upload)
    const modal = await page.waitForSelector(
      '.TUXModal-overlay, [role="dialog"]',
      { timeout: 6000, state: 'visible' }
    );

    if (!modal) return;

    // Check if this is the content check modal by looking for expected text
    const modalText = await modal.textContent().catch(() => '');
    if (!modalText.includes('content check') && !modalText.includes('automatic')) {
      log('Unknown modal detected — ignoring (not the content check modal)');
      return;
    }

    log('📋 "Turn on automatic content checks?" modal detected');

    // Click the primary "Turn on" button inside the modal
    const turnOnBtn = await page.$('.TUXModal button[data-type="primary"], [role="dialog"] button[data-type="primary"]');
    if (turnOnBtn) {
      await randomDelay(500, 1000);
      await humanClick(page, turnOnBtn);
      ok('Clicked "Turn on" on content check modal');
      await randomDelay(800, 1500);
    } else {
      // Fallback: find by button text
      const buttons = await page.$$('button');
      for (const btn of buttons) {
        const text = (await btn.textContent() || '').trim().toLowerCase();
        if (text === 'turn on') {
          await humanClick(page, btn);
          ok('Clicked "Turn on" (text fallback)');
          await randomDelay(800, 1500);
          break;
        }
      }
    }
  } catch {
    // Modal didn't appear — that's fine, continue
  }
}

/**
 * Dismiss React Joyride onboarding overlay if present.
 * TikTok shows a full-page tutorial overlay in headless mode that
 * intercepts ALL pointer events, blocking button clicks.
 * @param {import('playwright').Page|Frame} uploadCtx
 */
async function dismissJoyrideOverlay(uploadCtx) {
  try {
    const overlay = await uploadCtx.$('[data-test-id="overlay"], .react-joyride__overlay');
    if (!overlay) return;

    log('🎓 React Joyride overlay detected — dismissing...');

    // Method 1: Click skip/close button in the tooltip
    const skipBtn = await uploadCtx.$(
      '[data-test-id="button-skip"], .react-joyride__tooltip button[data-action="skip"], .react-joyride__tooltip button[data-action="close"]'
    );
    if (skipBtn) {
      await skipBtn.click().catch(() => { });
      ok('Dismissed joyride via skip button');
      await randomDelay(500, 1000);
      return;
    }

    // Method 2: Press Escape
    await uploadCtx.keyboard.press('Escape');
    await randomDelay(400, 800);

    // Method 3: Remove/disable overlay via JS (nuclear option)
    const removed = await uploadCtx.evaluate(() => {
      const portal = document.getElementById('react-joyride-portal');
      if (portal) { portal.remove(); return true; }
      const ol = document.querySelector('[data-test-id="overlay"]');
      if (ol) { ol.style.pointerEvents = 'none'; return true; }
      return false;
    });

    if (removed) {
      ok('Dismissed joyride overlay via DOM manipulation');
      await randomDelay(300, 600);
    }
  } catch {
    // No overlay or already dismissed
  }
}

/**
 * Poll until TikTok's video processing spinner disappears.
 */
async function waitForProcessingComplete(uploadCtx, page) {
  const maxMs = 120_000;
  const pollMs = 2_500;
  let elapsed = 0;

  while (elapsed < maxMs) {
    await randomDelay(pollMs - 300, pollMs + 300);
    elapsed += pollMs;

    // Captcha check during processing
    if (await detectCaptcha(page)) {
      console.log('\n  🚨 CAPTCHA DETECTED during processing');
      await waitForEnter('Solve the captcha in the browser, then press ENTER to continue');
    }

    try {
      const spinner = await uploadCtx.$('[class*="processing"], [class*="converting"], [class*="loading"]');
      if (!spinner) {
        return; // Processing done
      }
      const visible = await spinner.isVisible().catch(() => false);
      if (!visible) return;
    } catch {
      return; // Assume done if query fails
    }

    const elapsed_s = Math.round(elapsed / 1000);
    process.stdout.write(`\r         Processing... ${elapsed_s}s elapsed`);
  }

  process.stdout.write('\n');
  warn('Processing did not complete within 2 minutes — continuing anyway');
}

/**
 * Extract text from the "Content may be restricted" or generic error modal.
 * Returns null if no such modal is visible.
 * @param {import('playwright').Page} page
 */
async function detectRestrictionModal(page) {
  try {
    // The modal is identifiable by its warning icon and specific title
    const modal = await page.$('.TUXModal[role="dialog"], [role="dialog"].TUXModal');
    if (!modal) return null;

    const titleEl = await modal.$('h1');
    const title = titleEl ? (await titleEl.textContent() || '').trim() : '';

    // Only handle the restriction/warning modal
    if (!title.includes('restricted') && !title.includes('violation') && !title.includes('Content')) {
      return null;
    }

    // Extract violation reason title
    const reasonTitleEl = await modal.$('.modal-reason .reason-title span, [class*="reason-title"] span');
    const reason = reasonTitleEl ? (await reasonTitleEl.textContent() || '').trim() : 'Unknown violation';

    // Extract violation detail text
    const reasonDetailEl = await modal.$('.modal-reason .reason-detail span, [class*="reason-detail"] span');
    const detail = reasonDetailEl ? (await reasonDetailEl.textContent() || '').trim() : '';

    return { title, reason, detail };
  } catch {
    return null;
  }
}

/**
 * Wait for TikTok to redirect away from /upload (success signal).
 * After redirect to /tiktokstudio/content, extract the first (newest) post URL.
 * Also watches for the "Content may be restricted" warning modal.
 */
async function waitForSuccess(page) {
  const POLL_MS = 1500;
  const MAX_WAIT = 60_000;
  let elapsed = 0;

  while (elapsed < MAX_WAIT) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    elapsed += POLL_MS;

    // ── Check for restriction / violation modal ──────────────────────────────
    const restriction = await detectRestrictionModal(page);
    if (restriction) {
      fail('TikTok flagged this video — upload blocked by content policy');
      fail(`Modal title   : ${restriction.title}`);
      fail(`Violation     : ${restriction.reason}`);
      if (restriction.detail) {
        const lines = restriction.detail.match(/.{1,90}/g) || [restriction.detail];
        lines.forEach((l) => fail(`              ${l.trim()}`));
      }
      return { success: false, error: `Content restricted: ${restriction.reason}`, restriction };
    }

    // ── Check for generic TikTok error toast / message ───────────────────────
    try {
      const errEl = await page.$('[class*="error-msg"], [class*="toast-error"], [class*="alert-error"]');
      if (errEl && await errEl.isVisible()) {
        const errText = (await errEl.textContent() || '').trim();
        if (errText) return { success: false, error: `TikTok error: ${errText}` };
      }
    } catch { /* ignore */ }

    // ── Check if redirected to content page ──────────────────────────────────
    const url = page.url();
    const onContentPage = url.includes('tiktokstudio/content') || url.includes('/tiktokstudio') && !url.includes('/upload');
    const redirectedAway = !url.includes('/upload') && !url.includes('tiktokstudio');

    if (onContentPage) {
      process.stdout.write('\n');
      log('Redirected to content page — extracting post URL...');
      const result = await extractLatestPostUrl(page);
      return result;
    }

    if (redirectedAway) {
      process.stdout.write('\n');
      return { success: true, postUrl: url, status: 'published' };
    }

    process.stdout.write(`\r         Waiting for TikTok response... ${Math.round(elapsed / 1000)}s`);
  }

  process.stdout.write('\n');

  // Last-chance checks
  const restriction = await detectRestrictionModal(page);
  if (restriction) {
    fail(`Content restricted: ${restriction.reason}`);
    return { success: false, error: `Content restricted: ${restriction.reason}`, restriction };
  }

  // Maybe we're already on the content page late
  const finalUrl = page.url();
  if (finalUrl.includes('tiktokstudio/content')) {
    return await extractLatestPostUrl(page);
  }

  return { success: false, error: 'Timed out waiting for redirect — still on upload page' };
}

/**
 * After redirect to /tiktokstudio/content, find the first (most recently uploaded)
 * post in the table and extract its URL + status.
 *
 * Selectors confirmed from real TikTok Studio content page HTML:
 * - Video link : [data-tt="components_PostInfoCell_a"] → a[href*="/video/"]
 * - Under review: [data-tt="components_PublishStageLabel_TUXText"] with "Content under review"
 * - Published   : date label [data-tt="components_PublishStageLabel_FlexCenter"]
 */
async function extractLatestPostUrl(page) {
  try {
    // Wait for content table rows to load
    await page.waitForSelector('[data-tt="components_PostInfoCell_a"]', { timeout: 15_000 });
    await randomDelay(1000, 1500); // Let rows settle

    // Grab the first video link (topmost = most recently uploaded)
    const postData = await page.evaluate(() => {
      const links = document.querySelectorAll('[data-tt="components_PostInfoCell_a"]');
      if (!links.length) return null;

      const firstLink = links[0];
      const href = firstLink.getAttribute('href') || '';

      // Walk up to find the row container, then check status
      const row = firstLink.closest('[data-tt="components_PostTable_Absolute"]') ||
        firstLink.closest('[data-tt="components_RowLayout_FlexRow"]') ||
        firstLink.parentElement?.parentElement?.parentElement;

      let status = 'published';
      let statusText = '';

      if (row) {
        const reviewLabel = row.querySelector('[data-tt="components_PublishStageLabel_TUXText"]');
        if (reviewLabel) {
          statusText = reviewLabel.textContent.trim();
          if (statusText.toLowerCase().includes('review') || statusText.toLowerCase().includes('processing')) {
            status = 'under_review';
          }
        } else {
          // Check for date label (published posts show a date)
          const dateLabel = row.querySelector('[data-tt="components_PublishStageLabel_FlexCenter"]');
          if (dateLabel) statusText = dateLabel.textContent.trim();
        }
      }

      return { href, status, statusText };
    });

    if (!postData || !postData.href) {
      return { success: true, postUrl: page.url(), status: 'unknown', note: 'Could not extract video link from content table' };
    }

    // Build full URL from relative href (e.g. /@user/video/ID → https://www.tiktok.com/@user/video/ID)
    const postUrl = postData.href.startsWith('http')
      ? postData.href
      : `https://www.tiktok.com${postData.href}`;

    if (postData.status === 'under_review') {
      ok(`Post submitted — currently under review (privacy: Only me until approved)`);
      ok(`Status : ${postData.statusText}`);
    } else {
      ok(`Post published successfully`);
      if (postData.statusText) ok(`Date   : ${postData.statusText}`);
    }

    ok(`URL    : ${postUrl}`);

    return {
      success: true,
      postUrl,
      status: postData.status,
      statusText: postData.statusText,
    };
  } catch (e) {
    warn(`Could not extract post URL from content page: ${e.message}`);
    return { success: true, postUrl: page.url(), status: 'unknown' };
  }
}

// ── Post Options Helpers ──────────────────────────────────────────────────────

/**
 * Orchestrator: apply all post option settings after caption is filled.
 * Handles visibility, location, schedule, show-more permissions, and disclosures.
 */
async function applyPostOptions(uploadCtx, page, opts) {
  // Visibility
  if (opts.visibility && opts.visibility !== 'everyone') {
    try { await setVisibility(uploadCtx, opts.visibility); } catch (e) { warn(`setVisibility failed: ${e.message}`); }
  } else {
    log('Visibility: Everyone (default)');
  }

  // Location
  if (opts.location && opts.location.trim()) {
    try { await setLocation(uploadCtx, opts.location); } catch (e) { warn(`setLocation failed: ${e.message}`); }
  }

  // Schedule
  try { await setSchedule(uploadCtx, page, opts.schedule); } catch (e) { warn(`setSchedule failed: ${e.message}`); }

  // Permissions + disclosures require "Show more" to be expanded
  const needsExpand = !opts.allowComment || !opts.allowReuse ||
    opts.discloseContent || opts.aigcLabel;
  if (needsExpand) {
    try { await expandShowMore(uploadCtx); } catch (e) { warn(`expandShowMore failed: ${e.message}`); }
  }

  // Permissions
  try { await setPermissions(uploadCtx, opts); } catch (e) { warn(`setPermissions failed: ${e.message}`); }

  // Disclosures + AIGC
  try { await setDisclosures(uploadCtx, opts); } catch (e) { warn(`setDisclosures failed: ${e.message}`); }
}

/**
 * Set the "Who can watch this video" visibility dropdown.
 * opts.visibility: 'everyone' | 'friends' | 'only_me'
 */
async function setVisibility(uploadCtx, visibility) {
  const valueMap = { everyone: '"0"', friends: '"2"', only_me: '"1"' };
  const dataValue = valueMap[visibility];
  if (!dataValue) { warn(`Unknown visibility: ${visibility}`); return; }

  // Click the combobox trigger inside the visibility container
  const trigger = uploadCtx.locator('[data-e2e="video_visibility_container"] [role="combobox"]');
  await trigger.waitFor({ timeout: 10000, state: 'visible' });
  await trigger.click();
  await randomDelay(600, 900);

  // Wait for the floating listbox to appear then click the matching option
  await uploadCtx.waitForSelector('[role="listbox"]', { timeout: 8000 });
  const option = uploadCtx.locator(`[role="option"][data-value='${dataValue}']`);
  await option.waitFor({ timeout: 8000, state: 'visible' });
  await option.click();
  await microDelay();
  ok(`Visibility set to: ${visibility}`);
}

/**
 * Set the location by typing a keyword and selecting the first result.
 */
async function setLocation(uploadCtx, keyword) {
  const searchInput = uploadCtx.locator('[data-e2e="poi_container"] .Select__searchInput');
  await searchInput.waitFor({ timeout: 10000, state: 'visible' });

  // Click to open
  const trigger = uploadCtx.locator('[data-e2e="poi_container"] [role="combobox"]');
  await trigger.click();
  await randomDelay(400, 700);

  // Type the keyword
  await searchInput.fill(keyword);
  await randomDelay(1200, 1800); // Wait for search results to load

  // Wait for listbox and click first option
  await uploadCtx.waitForSelector('[role="listbox"] [role="option"]', { timeout: 10000 });
  const firstOption = uploadCtx.locator('[role="listbox"] [role="option"]').first();
  await firstOption.waitFor({ timeout: 6000, state: 'visible' });
  const locationText = await firstOption.locator('.Select__itemLabel').textContent().catch(() => keyword);
  await firstOption.click();
  await microDelay();
  ok(`Location set to: ${locationText.trim()}`);
}

/**
 * Handle the schedule radio + date/time pickers.
 * If schedule.enabled is false, ensures "Now" is selected (default).
 */
async function setSchedule(uploadCtx, page, schedule) {
  if (!schedule || !schedule.enabled) {
    // Ensure "Now" radio is selected (click its parent label)
    try {
      const nowLabel = uploadCtx.locator('label.Radio__root').filter({ hasText: /^Now$/ });
      if (await nowLabel.count()) {
        const radioInput = nowLabel.locator('input[name="postSchedule"]');
        const checked = await radioInput.evaluate((el) => el.checked).catch(() => true);
        if (!checked) await nowLabel.click();
      }
    } catch { /* already selected */ }
    log('Schedule: Post Now (default)');
    return;
  }

  // Parse the target datetime
  const dt = new Date(schedule.datetime);
  if (isNaN(dt.getTime())) { warn(`Invalid schedule.datetime: ${schedule.datetime}`); return; }

  const targetYear = dt.getFullYear();
  const targetMonth = dt.getMonth() + 1; // 1-indexed
  const targetDay = dt.getDate();
  const targetHour = dt.getHours();
  // Snap minute to nearest 5-min interval
  const targetMin = Math.round(dt.getMinutes() / 5) * 5 % 60;

  log(`Schedule: ${dt.toLocaleString()} → H:${targetHour} M:${targetMin} (snapped)`);

  // ── Click the Schedule radio ──────────────────────────────────────────────
  // TikTok uses styled radios — the <input> is visually hidden; click the parent <label>
  let radioClicked = false;
  try {
    const scheduleLabel = uploadCtx.locator('label.Radio__root').filter({ hasText: /^Schedule$/ });
    await scheduleLabel.waitFor({ timeout: 10000, state: 'visible' });
    await scheduleLabel.click();
    radioClicked = true;
    ok('Schedule radio clicked via label');
  } catch (e) {
    warn(`Label click failed (${e.message}) — trying JS evaluate`);
  }

  if (!radioClicked) {
    // JS fallback: dispatch click + change on the hidden input
    const clicked = await uploadCtx.evaluate(() => {
      const radio = document.querySelector('input[name="postSchedule"][value="schedule"]');
      if (!radio) return false;
      radio.click();
      radio.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    });
    if (clicked) ok('Schedule radio clicked via JS evaluate');
    else { warn('Could not click Schedule radio'); return; }
  }

  await randomDelay(800, 1200);

  // ── Handle consent modal (may or may not appear) ─────────────────────────
  try {
    const modal = page.locator('.TUXModal[role="dialog"]');
    const modalVisible = await modal.isVisible().catch(() => false);
    if (modalVisible) {
      const allowBtn = page.locator('.common-modal-footer button[data-type="primary"]');
      if (await allowBtn.isVisible()) {
        await allowBtn.click();
        await randomDelay(600, 900);
        ok('Schedule consent modal dismissed (Allow clicked)');
      }
    }
  } catch { /* modal didn't appear — that's fine */ }

  // Wait for the scheduled-picker to actually appear
  await uploadCtx.waitForSelector('.jsx-2483585186.scheduled-picker', { timeout: 10000, state: 'visible' });
  await randomDelay(500, 800);

  // ── Set Date ──────────────────────────────────────────────────────────────
  // First input in picker = Time (clock icon), second = Date (calendar icon)
  const dateInput = uploadCtx.locator('.jsx-2483585186.scheduled-picker .TUXTextInputCore-input[readonly]').nth(1);
  await dateInput.waitFor({ timeout: 10000, state: 'visible' });
  await dateInput.click();
  await randomDelay(500, 700);

  // Navigate calendar months until target month/year matches
  const MAX_NAV = 12;
  for (let i = 0; i < MAX_NAV; i++) {
    const monthText = await uploadCtx.locator('.jsx-1793871833.month-title').textContent().catch(() => '');
    const yearText = await uploadCtx.locator('.jsx-1793871833.year-title').textContent().catch(() => '');
    const curMonth = new Date(`${monthText} 1 ${yearText}`).getMonth() + 1;
    const curYear = parseInt(yearText, 10);

    if (curYear === targetYear && curMonth === targetMonth) break;

    // Navigate forward or backward
    const needForward = curYear < targetYear || (curYear === targetYear && curMonth < targetMonth);
    const arrows = await uploadCtx.$$('.jsx-1793871833.arrow');
    if (needForward && arrows[1]) {
      await arrows[1].click();
    } else if (!needForward && arrows[0]) {
      await arrows[0].click();
    }
    await randomDelay(300, 500);
  }

  // Click the target day
  const days = await uploadCtx.$$('.jsx-1793871833 .day.valid');
  for (const dayEl of days) {
    const text = (await dayEl.textContent() || '').trim();
    if (parseInt(text, 10) === targetDay) {
      await dayEl.click();
      break;
    }
  }
  await randomDelay(400, 600);

  // ── Set Time ──────────────────────────────────────────────────────────────
  const timeInput = uploadCtx.locator('.jsx-2483585186.scheduled-picker .TUXTextInputCore-input[readonly]').first();
  await timeInput.waitFor({ timeout: 8000, state: 'visible' });
  await timeInput.click();
  await randomDelay(500, 700);

  // Click the correct hour in the left scroll list
  const hourEls = await uploadCtx.$$('.tiktok-timepicker-option-text.tiktok-timepicker-left');
  for (const el of hourEls) {
    const t = (await el.textContent() || '').trim();
    if (parseInt(t, 10) === targetHour) { await el.click(); break; }
  }
  await microDelay();

  // Click the correct minute in the right scroll list
  const minStr = String(targetMin).padStart(2, '0');
  const minEls = await uploadCtx.$$('.tiktok-timepicker-option-text.tiktok-timepicker-right');
  for (const el of minEls) {
    const t = (await el.textContent() || '').trim();
    if (t === minStr) { await el.click(); break; }
  }

  // Close time picker by clicking outside
  await uploadCtx.keyboard.press('Escape');

  await randomDelay(400, 600);
  ok(`Schedule set: ${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(targetDay).padStart(2, '0')} ${String(targetHour).padStart(2, '0')}:${minStr}`);
}

/**
 * Expand the "Show more" / advanced settings section if collapsed.
 */
async function expandShowMore(uploadCtx) {
  const container = uploadCtx.locator('[data-e2e="advanced_settings_container"]');
  const exists = await container.count();
  if (!exists) return;

  const collapsed = await container.evaluate((el) => el.classList.contains('collapsed'));
  if (collapsed) {
    const btn = container.locator('.more-btn');
    await btn.click();
    await randomDelay(600, 900);
    log('Expanded "Show more" settings');
  }
}

/**
 * Set the "Allow users to:" permission checkboxes
 * (allowComment, allowReuse) inside the options-form section.
 */
async function setPermissions(uploadCtx, opts) {
  // The options-form may be hidden until Show more is expanded
  const permContainer = uploadCtx.locator('[data-e2e="user_perm_container"]');
  const exists = await permContainer.count();
  if (!exists) return;

  const checkboxes = await permContainer.locator('input[type="checkbox"]').all();
  // First checkbox = Comment, second = Reuse of content
  if (checkboxes[0]) {
    const isChecked = await checkboxes[0].isChecked().catch(() => true);
    if (isChecked !== opts.allowComment) {
      await checkboxes[0].click();
      await microDelay();
    }
  }
  if (checkboxes[1]) {
    const isChecked = await checkboxes[1].isChecked().catch(() => true);
    if (isChecked !== opts.allowReuse) {
      await checkboxes[1].click();
      await microDelay();
    }
  }
  log(`Permissions: comment=${opts.allowComment}, reuse=${opts.allowReuse}`);
}

/**
 * Set disclosure toggles: Disclose post content, Your brand, Branded content, AIGC.
 */
async function setDisclosures(uploadCtx, opts) {
  // TikTok's Switch component: Switch__content intercepts pointer events.
  // Click .Switch__content (visible div) and read state via aria-checked.
  const getSwitchState = async (locator) => {
    return locator.getAttribute('aria-checked').then((v) => v === 'true').catch(() => false);
  };

  // TikTok's Checkbox: Checkbox__iconWrapper intercepts clicks on the hidden input.
  // Click Checkbox__inputWrapper (the visible container) and read aria-checked.
  const getCheckState = async (locator) => {
    return locator.getAttribute('aria-checked').then((v) => v === 'true').catch(() => false);
  };
  const clickCheckbox = async (wrapper) => {
    await wrapper.click();
    await microDelay();
  };

  // ── Disclose post content toggle ──
  const discloseContent = uploadCtx.locator('[data-e2e="disclose_content_container"] .Switch__content');
  if (await discloseContent.count()) {
    const isOn = await getSwitchState(discloseContent);
    if (isOn !== !!opts.discloseContent) {
      await discloseContent.click();
      await randomDelay(500, 800);
    }
    log(`Disclose content: ${opts.discloseContent}`);

    // Brand checkboxes only visible when discloseContent is on
    if (opts.discloseContent) {
      await randomDelay(400, 600); // wait for checkboxes to render

      // Validation: at least one brand option must be true, or TikTok will block posting
      if (!opts.yourBrand && !opts.brandedContent) {
        warn('discloseContent=true but both yourBrand and brandedContent are false — auto-enabling yourBrand to prevent validation error');
        opts = { ...opts, yourBrand: true };
      }

      // Each brand item: .jsx-4041535456 has two title-line containers with labels
      // Click Checkbox__inputWrapper (blocks input); read aria-checked on it
      const brandWrappers = uploadCtx.locator('.jsx-4041535456 .Checkbox__inputWrapper');
      const wrapperCount = await brandWrappers.count();

      if (wrapperCount >= 1) {
        // First = Your brand
        const w0 = brandWrappers.nth(0);
        const isYourBrand = await getCheckState(w0);
        if (isYourBrand !== !!opts.yourBrand) { await clickCheckbox(w0); }
        log(`Your brand: ${opts.yourBrand}`);
      }
      if (wrapperCount >= 2) {
        // Second = Branded content
        const w1 = brandWrappers.nth(1);
        const isBranded = await getCheckState(w1);
        if (isBranded !== !!opts.brandedContent) { await clickCheckbox(w1); }
        log(`Branded content: ${opts.brandedContent}`);
      }
    }
  }

  // ── AI-generated content toggle ──
  const aigcContent = uploadCtx.locator('[data-e2e="aigc_container"] .Switch__content');
  if (await aigcContent.count()) {
    const isOn = await getSwitchState(aigcContent);
    if (isOn !== !!opts.aigcLabel) {
      await aigcContent.click();
      await randomDelay(300, 500);
    }
    log(`AIGC label: ${opts.aigcLabel}`);
  }
}

// ── Run ───────────────────────────────────────────────────────────────────────

main().catch((err) => {
  console.error('\n  ❌ Fatal error:', err.message);
  console.error(err.stack);
  process.exit(1);
});
