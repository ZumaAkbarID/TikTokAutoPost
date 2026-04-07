'use strict';

const path = require('path');
const fs = require('fs');
const logger = require('../utils/logger');
const config = require('../config');
const { loadCookies, saveCookies, isSessionValid } = require('./auth');
const { detectCaptcha, solveCaptcha } = require('./captcha');
const { humanType, humanClick, randomDelay, microDelay, simulateReading } = require('./humanBehavior');

const TIKTOK_UPLOAD_URL = 'https://www.tiktok.com/tiktokstudio/upload?from=webapp';

const SELECTORS = {
  fileInput: 'input[type="file"]',
  captionEditor: '[data-e2e="caption_container"] .public-DraftEditor-content',
  postButton: '[data-e2e="post_video_button"]',
  restrictionModal: '.TUXModal[role="dialog"]',
  loginButton: '[href*="login"]',
  profileAvatar: '[class*="avatar"]',
  userMenuTrigger: '[data-e2e="profile-icon"]',
};

/**
 * Main TikTok upload automation flow.
 *
 * @param {import('playwright').BrowserContext} context
 * @param {Object}    jobData
 * @param {string}    jobData.accountId
 * @param {string}    jobData.videoPath
 * @param {string}    jobData.caption
 * @param {string[]}  jobData.hashtags
 * @param {Object}    [jobData.postOptions]              Extended upload settings
 * @param {string}    [jobData.postOptions.visibility]   'everyone'|'friends'|'only_me'
 * @param {string}    [jobData.postOptions.location]     Location keyword to search
 * @param {Object}    [jobData.postOptions.schedule]     { enabled, datetime }
 * @param {boolean}   [jobData.postOptions.allowComment] default true
 * @param {boolean}   [jobData.postOptions.allowReuse]   default true
 * @param {boolean}   [jobData.postOptions.discloseContent]
 * @param {boolean}   [jobData.postOptions.yourBrand]
 * @param {boolean}   [jobData.postOptions.brandedContent]
 * @param {boolean}   [jobData.postOptions.aigcLabel]
 * @returns {Promise<{ success: boolean, postUrl?: string, error?: string }>}
 */
async function uploadVideo(context, jobData) {
  const { accountId, videoPath, caption, hashtags = [], postOptions = {} } = jobData;
  let page = null;

  try {
    const cookiesLoaded = await loadCookies(accountId, context);
    if (!cookiesLoaded) {
      return { success: false, error: 'No valid cookies found. Please run scripts/exportCookies.js first.' };
    }

    await context.route('**/*.onelink.me/**', (route) => {
      logger.debug('Blocked deep link', { url: route.request().url() });
      route.abort();
    });
    await context.route('**/*.app.link/**', (route) => {
      logger.debug('Blocked deep link', { url: route.request().url() });
      route.abort();
    });

    page = await context.newPage();
    page.setDefaultTimeout(config.browser.pageTimeout);

    logger.info('Navigating to TikTok upload page', { accountId, url: TIKTOK_UPLOAD_URL });

    try {
      await page.goto(TIKTOK_UPLOAD_URL, {
        waitUntil: 'networkidle',
        timeout: 90_000,
      });
    } catch {
      logger.warn('networkidle timeout — page may still be loading, waiting 5s extra', { accountId });
      await randomDelay(5000, 5000);
    }

    if (await detectCaptcha(page)) {
      logger.warn('Captcha on landing', { accountId });
      const solved = await solveCaptcha(page);
      if (!solved) {
        return { success: false, error: 'Captcha could not be solved on landing page' };
      }
      await randomDelay(1500, 2500);
    }

    const sessionOk = await isSessionValid(context);
    if (!sessionOk) {
      return { success: false, error: 'Session expired. Re-import cookies via POST /accounts/:id/cookies' };
    }
    logger.info('Locating upload form', { accountId });

    let uploadCtx = page;
    try {
      const iframeEl = await page.waitForSelector('iframe[src*="upload"]', { timeout: 8000 });
      if (iframeEl) {
        const frame = await iframeEl.contentFrame();
        if (frame) {
          uploadCtx = frame;
          logger.debug('Upload form is inside iframe', { accountId });
        }
      }
    } catch {
      logger.debug('Upload form is on main page', { accountId });
    }

    try {
      await uploadCtx.waitForSelector(SELECTORS.fileInput, { timeout: 30_000, state: 'attached' });
    } catch {
      logger.warn('File input not immediately visible, retrying...', { accountId });
      await randomDelay(3000, 3000);
      await uploadCtx.waitForSelector(SELECTORS.fileInput, { timeout: 30_000, state: 'attached' });
    }

    await simulateReading(page, 1000);

    logger.info('Uploading video file', { accountId, videoPath });

    const fileInput = uploadCtx.locator(SELECTORS.fileInput);
    await fileInput.setInputFiles(videoPath);
    await randomDelay(3000, 5000);

    if (await detectCaptcha(page)) {
      logger.warn('Captcha after file selection', { accountId });
      const solved = await solveCaptcha(page);
      if (!solved) {
        return { success: false, error: 'Captcha could not be solved after file selection' };
      }
    }

    logger.info('Waiting for video processing', { accountId });
    await waitForUploadComplete(uploadCtx, page, accountId);

    await dismissContentCheckModal(page, accountId);

    const fullCaption = buildCaption(caption, hashtags);
    logger.info('Filling caption', { accountId, caption: fullCaption.slice(0, 80) });

    await randomDelay(1500, 2500);
    await fillCaption(uploadCtx, fullCaption, accountId);

    await randomDelay(1500, 2500);

    if (postOptions && Object.keys(postOptions).length > 0) {
      logger.info('Applying post options', { accountId });
      await applyPostOptions(uploadCtx, page, postOptions, accountId);
      await randomDelay(1000, 1500);
    }

    logger.info('Clicking Post button', { accountId });
    await clickPostButton(uploadCtx, page, accountId);

    logger.info('Waiting for post confirmation', { accountId });
    const result = await waitForPostSuccess(page, accountId);

    await saveCookies(accountId, context);

    if (result.success) {
      logger.info('Upload successful', { accountId, postUrl: result.postUrl });
    }


    return result;

  } catch (err) {
    logger.error('Upload flow error', { accountId, error: err.message, stack: err.stack });

    if (page) {
      try {
        const screenshotDir = path.join(config.storage.dataDir, 'screenshots');
        fs.mkdirSync(screenshotDir, { recursive: true });
        const screenshotPath = path.join(screenshotDir, `error-${accountId}-${Date.now()}.png`);
        await page.screenshot({ path: screenshotPath, fullPage: true });
        logger.info('Error screenshot saved', { path: screenshotPath });
      } catch { /* ignore screenshot errors */ }
    }

    return { success: false, error: err.message };

  } finally {
    if (page && !page.isClosed()) {
      await page.close();
    }
  }
}

async function fillCaption(uploadCtx, fullCaption, accountId) {
  const captionSel = SELECTORS.captionEditor;

  try {
    const captionLocator = uploadCtx.locator(captionSel);
    await captionLocator.waitFor({ timeout: 15_000, state: 'visible' });
    await captionLocator.click({ timeout: 10_000 });
    await microDelay();

    await uploadCtx.keyboard.press('Control+a');
    await microDelay();
    await uploadCtx.keyboard.press('Backspace');
    await microDelay();

    await uploadCtx.keyboard.type(fullCaption, { delay: 60 });
    logger.debug('Caption filled via DraftEditor locator', { accountId });
    return;
  } catch (e) {
    logger.warn('Caption Strategy 1 (DraftEditor locator) failed', { accountId, error: e.message });
  }

  try {
    const focused = await uploadCtx.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return false;
      el.click();
      el.focus();
      return true;
    }, captionSel);

    if (focused) {
      await microDelay();
      await uploadCtx.keyboard.press('Control+a');
      await microDelay();
      await uploadCtx.keyboard.press('Backspace');
      await microDelay();
      await uploadCtx.keyboard.type(fullCaption, { delay: 60 });
      logger.debug('Caption filled via JS click+focus fallback', { accountId });
      return;
    }
  } catch (e) {
    logger.warn('Caption Strategy 2 (JS click+focus) failed', { accountId, error: e.message });
  }

  try {
    await uploadCtx.waitForSelector('[contenteditable="true"]', { timeout: 10_000, state: 'visible' });
    const editables = await uploadCtx.$$('[contenteditable="true"]');
    for (const el of editables) {
      const visible = await el.isVisible().catch(() => false);
      if (visible) {
        await el.click();
        await microDelay();
        await uploadCtx.keyboard.press('Control+a');
        await microDelay();
        await uploadCtx.keyboard.press('Backspace');
        await microDelay();
        await uploadCtx.keyboard.type(fullCaption, { delay: 60 });
        logger.debug('Caption filled via contenteditable fallback', { accountId });
        return;
      }
    }
  } catch (e) {
    logger.warn('Caption Strategy 3 (contenteditable) failed', { accountId, error: e.message });
  }

  logger.warn('Could not fill caption — all strategies failed', { accountId });
}
async function clickPostButton(uploadCtx, page, accountId) {
  await dismissJoyrideOverlay(uploadCtx, accountId);
  await uploadCtx.waitForSelector(
    `${SELECTORS.postButton}:not([disabled]):not([aria-disabled="true"])`,
    { timeout: 15_000, state: 'attached' }
  );

  await randomDelay(2000, 3000);

  await uploadCtx.evaluate((sel) => {
    const btn = document.querySelector(sel);
    if (btn) btn.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, SELECTORS.postButton);
  await randomDelay(800, 1200);

  try {
    await uploadCtx.locator(SELECTORS.postButton).click({ timeout: 10_000 });
    logger.debug('Post button clicked via locator.click()', { accountId });
    await randomDelay(2000, 3000);
    return;
  } catch (e) {
    logger.warn('Post Strategy 1 (locator.click) failed — overlay may be blocking, trying JS click', { accountId });
  }

  try {
    const clicked = await uploadCtx.evaluate((sel) => {
      const btn = document.querySelector(sel);
      if (!btn) return false;
      btn.click();
      return true;
    }, SELECTORS.postButton);

    if (clicked) {
      logger.debug('Post button clicked via JS evaluate (overlay bypass)', { accountId });
      await randomDelay(2000, 3000);
      return;
    }
  } catch (e) {
    logger.warn('Post Strategy 2 (JS evaluate) failed', { accountId, error: e.message });
  }

  try {
    const clicked = await uploadCtx.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button'));
      const postBtn = buttons.find((b) => b.textContent.trim() === 'Post');
      if (postBtn) { postBtn.click(); return true; }
      return false;
    });
    if (clicked) {
      logger.debug('Post button clicked via text match JS evaluate', { accountId });
      await randomDelay(2000, 3000);
      return;
    }
  } catch (e) {
    logger.warn('Post Strategy 3 (text JS evaluate) failed', { accountId, error: e.message });
  }

  throw new Error('Could not click Post button — button found but all click strategies failed');
}

async function dismissJoyrideOverlay(uploadCtx, accountId) {
  try {
    const overlay = await uploadCtx.$('[data-test-id="overlay"], .react-joyride__overlay');
    if (!overlay) return;

    logger.debug('React Joyride overlay detected — dismissing', { accountId });

    const skipBtn = await uploadCtx.$(
      '[data-test-id="button-skip"], .react-joyride__tooltip button[data-action="skip"], .react-joyride__tooltip button[data-action="close"]'
    );
    if (skipBtn) {
      await skipBtn.click().catch(() => { });
      logger.debug('Dismissed joyride via skip button', { accountId });
      await randomDelay(500, 1000);
      return;
    }

    await uploadCtx.keyboard.press('Escape');
    await randomDelay(400, 800);

    const removed = await uploadCtx.evaluate(() => {
      const portal = document.getElementById('react-joyride-portal');
      if (portal) { portal.remove(); return true; }
      const overlay = document.querySelector('[data-test-id="overlay"]');
      if (overlay) {
        overlay.style.pointerEvents = 'none';
        return true;
      }
      return false;
    });

    if (removed) {
      logger.debug('Dismissed joyride overlay via DOM manipulation', { accountId });
      await randomDelay(300, 600);
    }
  } catch {
    // Overlay not found or already gone — continue
  }
}

async function dismissContentCheckModal(page, accountId) {
  try {
    const modal = await page.waitForSelector(
      '.TUXModal-overlay, [role="dialog"]',
      { timeout: 6000, state: 'visible' }
    );
    if (!modal) return;

    const modalText = await modal.textContent().catch(() => '');
    if (!modalText.includes('content check') && !modalText.includes('automatic')) {
      return;
    }

    logger.debug('Dismissing automatic content checks modal', { accountId });

    const turnOnBtn = await page.$(
      '.TUXModal button[data-type="primary"], [role="dialog"] button[data-type="primary"]'
    );
    if (turnOnBtn) {
      await randomDelay(500, 1000);
      await turnOnBtn.click();
      logger.debug('Clicked "Turn on" in content check modal', { accountId });
      await randomDelay(800, 1500);
    } else {
      const buttons = await page.$$('button');
      for (const btn of buttons) {
        const text = (await btn.textContent() || '').trim().toLowerCase();
        if (text === 'turn on') {
          await btn.click();
          logger.debug('Clicked "Turn on" via text fallback', { accountId });
          await randomDelay(800, 1500);
          break;
        }
      }
    }
  } catch {
    // Modal didnt appear, thats fine
  }
}

async function detectRestrictionModal(page) {
  try {
    const modal = await page.$('.TUXModal[role="dialog"]');
    if (!modal) return null;

    const titleEl = await modal.$('h1');
    const title = titleEl ? (await titleEl.textContent() || '').trim() : '';

    if (!title.includes('restricted') && !title.includes('violation') && !title.includes('Content')) {
      return null;
    }

    const reasonTitleEl = await modal.$('.modal-reason .reason-title span, [class*="reason-title"] span');
    const reason = reasonTitleEl ? (await reasonTitleEl.textContent() || '').trim() : 'Unknown violation';

    const reasonDetailEl = await modal.$('.modal-reason .reason-detail span, [class*="reason-detail"] span');
    const detail = reasonDetailEl ? (await reasonDetailEl.textContent() || '').trim() : '';

    return { title, reason, detail };
  } catch {
    return null;
  }
}

async function waitForUploadComplete(frame, page, accountId) {
  const maxMs = 300_000; // 5 minutes
  const pollMs = 5_000;
  let elapsed = 0;

  while (elapsed < maxMs) {
    await randomDelay(pollMs - 400, pollMs + 400);
    elapsed += pollMs;

    if (await detectCaptcha(page)) {
      logger.warn('Captcha during video processing', { accountId });
      await solveCaptcha(page);
    }

    try {
      const spinner = await frame.$('[class*="processing"], [class*="converting"], [class*="loading"]');
      if (!spinner) {
        logger.debug('Video processing complete', { accountId });
        return;
      }
      const visible = await spinner.isVisible().catch(() => false);
      if (!visible) return;
    } catch {
      return;
    }
  }

  logger.warn('Video processing did not complete within 120s — continuing anyway', { accountId });
}

async function waitForPostSuccess(page, accountId) {
  const POLL_MS = 1500;
  const MAX_WAIT = 120_000;
  let elapsed = 0;

  while (elapsed < MAX_WAIT) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    elapsed += POLL_MS;

    const restriction = await detectRestrictionModal(page);
    if (restriction) {
      logger.error('TikTok content restriction detected', {
        accountId,
        modalTitle: restriction.title,
        violation: restriction.reason,
        detail: restriction.detail,
      });
      return { success: false, error: `Content restricted: ${restriction.reason}`, restriction };
    }

    try {
      const errEl = await page.$('[class*="error-msg"], [class*="toast-error"], [class*="alert-error"]');
      if (errEl && await errEl.isVisible()) {
        const errText = (await errEl.textContent() || '').trim();
        if (errText) return { success: false, error: `TikTok error: ${errText}` };
      }
    } catch { /* ignore */ }

    const url = page.url();

    if (url.includes('tiktokstudio/content')) {
      logger.info('Redirected to content page — extracting post URL', { accountId });
      return await extractLatestPostUrl(page, accountId);
    }
    if (url.includes('tiktokstudio') && !url.includes('/upload')) {
      logger.info('Redirected to TikTok Studio (non-upload page)', { accountId, url });
      return await extractLatestPostUrl(page, accountId);
    }

    if (!url.includes('/upload') && !url.includes('tiktokstudio')) {
      return { success: true, postUrl: url, status: 'published' };
    }
  }

  const restriction = await detectRestrictionModal(page);
  if (restriction) {
    logger.error('Content restriction (final check)', { accountId, violation: restriction.reason });
    return { success: false, error: `Content restricted: ${restriction.reason}`, restriction };
  }

  const finalUrl = page.url();
  if (finalUrl.includes('tiktokstudio/content')) {
    return await extractLatestPostUrl(page, accountId);
  }

  return { success: false, error: 'Post timeout — still on upload page after 60s' };
}

async function extractLatestPostUrl(page, accountId) {
  try {
    await page.waitForSelector('[data-tt="components_PostInfoCell_a"]', { timeout: 15_000 });
    await randomDelay(1000, 1500);

    const postData = await page.evaluate(() => {
      const links = document.querySelectorAll('[data-tt="components_PostInfoCell_a"]');
      if (!links.length) return null;

      const firstLink = links[0];
      const href = firstLink.getAttribute('href') || '';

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
          const dateLabel = row.querySelector('[data-tt="components_PublishStageLabel_FlexCenter"]');
          if (dateLabel) statusText = dateLabel.textContent.trim();
        }
      }

      return { href, status, statusText };
    });

    if (!postData || !postData.href) {
      logger.warn('Could not extract post URL from content table', { accountId });
      return { success: true, postUrl: page.url(), status: 'unknown' };
    }

    const postUrl = postData.href.startsWith('http')
      ? postData.href
      : `https://www.tiktok.com${postData.href}`;

    logger.info('Post URL extracted', {
      accountId,
      postUrl,
      status: postData.status,
      statusText: postData.statusText,
    });

    return {
      success: true,
      postUrl,
      status: postData.status,
      statusText: postData.statusText,
    };
  } catch (e) {
    logger.warn('extractLatestPostUrl failed', { accountId, error: e.message });
    return { success: true, postUrl: page.url(), status: 'unknown' };
  }
}

function buildCaption(caption, hashtags = []) {
  if (!hashtags || hashtags.length === 0) return caption;
  const tags = hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)).join(' ');
  return `${caption} ${tags}`.trim();
}

async function applyPostOptions(uploadCtx, page, opts, accountId) {
  if (opts.visibility && opts.visibility !== 'everyone') {
    try { await poSetVisibility(uploadCtx, opts.visibility, accountId); }
    catch (e) { logger.warn('setVisibility failed', { accountId, error: e.message }); }
  }

  if (opts.location && opts.location.trim()) {
    try { await poSetLocation(uploadCtx, opts.location, accountId); }
    catch (e) { logger.warn('setLocation failed', { accountId, error: e.message }); }
  }

  try { await poSetSchedule(uploadCtx, page, opts.schedule, accountId); }
  catch (e) { logger.warn('setSchedule failed', { accountId, error: e.message }); }

  const needsExpand = opts.allowComment === false || opts.allowReuse === false ||
    opts.discloseContent || opts.aigcLabel;
  if (needsExpand) {
    try { await poExpandShowMore(uploadCtx, accountId); }
    catch (e) { logger.warn('expandShowMore failed', { accountId, error: e.message }); }
  }

  try { await poSetPermissions(uploadCtx, opts, accountId); }
  catch (e) { logger.warn('setPermissions failed', { accountId, error: e.message }); }

  try { await poSetDisclosures(uploadCtx, opts, accountId); }
  catch (e) { logger.warn('setDisclosures failed', { accountId, error: e.message }); }
}

async function poSetVisibility(uploadCtx, visibility, accountId) {
  const valueMap = { everyone: '"0"', friends: '"2"', only_me: '"1"' };
  const dataValue = valueMap[visibility];
  if (!dataValue) { logger.warn(`Unknown visibility: ${visibility}`, { accountId }); return; }

  const trigger = uploadCtx.locator('[data-e2e="video_visibility_container"] [role="combobox"]');
  await trigger.waitFor({ timeout: 10_000, state: 'visible' });
  await trigger.click();
  await randomDelay(600, 900);

  await uploadCtx.waitForSelector('[role="listbox"]', { timeout: 8_000 });
  const option = uploadCtx.locator(`[role="option"][data-value='${dataValue}']`);
  await option.waitFor({ timeout: 8_000, state: 'visible' });
  await option.click();
  logger.info('Visibility set', { accountId, visibility });
}

async function poSetLocation(uploadCtx, keyword, accountId) {
  const trigger = uploadCtx.locator('[data-e2e="poi_container"] [role="combobox"]');
  await trigger.waitFor({ timeout: 10_000, state: 'visible' });
  await trigger.click();
  await randomDelay(400, 700);

  const searchInput = uploadCtx.locator('[data-e2e="poi_container"] .Select__searchInput');
  await searchInput.fill(keyword);
  await randomDelay(1200, 1800);

  await uploadCtx.waitForSelector('[role="listbox"] [role="option"]', { timeout: 10_000 });
  const firstOption = uploadCtx.locator('[role="listbox"] [role="option"]').first();
  await firstOption.waitFor({ timeout: 6_000, state: 'visible' });
  const locationText = await firstOption.locator('.Select__itemLabel').textContent().catch(() => keyword);
  await firstOption.click();
  logger.info('Location set', { accountId, location: locationText.trim() });
}

async function poSetSchedule(uploadCtx, page, schedule, accountId) {
  if (!schedule || !schedule.enabled) {
    try {
      const nowLabel = uploadCtx.locator('label.Radio__root').filter({ hasText: /^Now$/ });
      if (await nowLabel.count()) {
        const radioInput = nowLabel.locator('input[name="postSchedule"]');
        const checked = await radioInput.evaluate((el) => el.checked).catch(() => true);
        if (!checked) await nowLabel.click();
      }
    } catch { /* already selected */ }
    return;
  }

  const dt = new Date(schedule.datetime);
  if (isNaN(dt.getTime())) { logger.warn('Invalid schedule datetime', { accountId }); return; }

  const targetYear = dt.getFullYear();
  const targetMonth = dt.getMonth() + 1;
  const targetDay = dt.getDate();
  const targetHour = dt.getHours();
  const targetMin = Math.round(dt.getMinutes() / 5) * 5 % 60;

  let radioClicked = false;
  try {
    const scheduleLabel = uploadCtx.locator('label.Radio__root').filter({ hasText: /^Schedule$/ });
    await scheduleLabel.waitFor({ timeout: 10_000, state: 'visible' });
    await scheduleLabel.click();
    radioClicked = true;
    logger.debug('Schedule radio clicked via label', { accountId });
  } catch (e) {
    logger.warn('Label click failed, trying JS evaluate', { accountId, error: e.message });
  }

  if (!radioClicked) {
    const clicked = await uploadCtx.evaluate(() => {
      const radio = document.querySelector('input[name="postSchedule"][value="schedule"]');
      if (!radio) return false;
      radio.click();
      radio.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    });
    if (!clicked) { logger.warn('Could not click Schedule radio', { accountId }); return; }
  }

  await randomDelay(800, 1200);

  try {
    const modal = page.locator('.TUXModal[role="dialog"]');
    if (await modal.isVisible().catch(() => false)) {
      const allowBtn = page.locator('.common-modal-footer button[data-type="primary"]');
      if (await allowBtn.isVisible()) {
        await allowBtn.click();
        await randomDelay(600, 900);
        logger.debug('Schedule consent modal dismissed', { accountId });
      }
    }
  } catch { /* no modal */ }

  await uploadCtx.waitForSelector('.jsx-2483585186.scheduled-picker', { timeout: 10_000, state: 'visible' });
  await randomDelay(500, 800);

  const dateInput = uploadCtx.locator('.jsx-2483585186.scheduled-picker .TUXTextInputCore-input[readonly]').nth(1);
  await dateInput.waitFor({ timeout: 10_000, state: 'visible' });
  await dateInput.click();
  await randomDelay(500, 700);

  for (let i = 0; i < 12; i++) {
    const monthText = await uploadCtx.locator('.jsx-1793871833.month-title').textContent().catch(() => '');
    const yearText = await uploadCtx.locator('.jsx-1793871833.year-title').textContent().catch(() => '');
    const curMonth = new Date(`${monthText} 1 ${yearText}`).getMonth() + 1;
    const curYear = parseInt(yearText, 10);
    if (curYear === targetYear && curMonth === targetMonth) break;
    const needForward = curYear < targetYear || (curYear === targetYear && curMonth < targetMonth);
    const arrows = await uploadCtx.$$('.jsx-1793871833.arrow');
    if (needForward && arrows[1]) await arrows[1].click();
    else if (!needForward && arrows[0]) await arrows[0].click();
    await randomDelay(300, 500);
  }

  const days = await uploadCtx.$$('.jsx-1793871833 .day.valid');
  for (const dayEl of days) {
    if (parseInt((await dayEl.textContent() || '').trim(), 10) === targetDay) {
      await dayEl.click(); break;
    }
  }
  await randomDelay(400, 600);

  const timeInput = uploadCtx.locator('.jsx-2483585186.scheduled-picker .TUXTextInputCore-input[readonly]').first();
  await timeInput.waitFor({ timeout: 8_000, state: 'visible' });
  await timeInput.click();
  await randomDelay(500, 700);

  const hourEls = await uploadCtx.$$('.tiktok-timepicker-option-text.tiktok-timepicker-left');
  for (const el of hourEls) {
    if (parseInt((await el.textContent() || '').trim(), 10) === targetHour) { await el.click(); break; }
  }

  const minStr = String(targetMin).padStart(2, '0');
  const minEls = await uploadCtx.$$('.tiktok-timepicker-option-text.tiktok-timepicker-right');
  for (const el of minEls) {
    if ((await el.textContent() || '').trim() === minStr) { await el.click(); break; }
  }

  await uploadCtx.keyboard.press('Escape');
  await randomDelay(400, 600);
  logger.info('Schedule set', { accountId, datetime: schedule.datetime });
}

async function poExpandShowMore(uploadCtx, accountId) {
  const container = uploadCtx.locator('[data-e2e="advanced_settings_container"]');
  if (!await container.count()) return;
  const collapsed = await container.evaluate((el) => el.classList.contains('collapsed'));
  if (collapsed) {
    await container.locator('.more-btn').click();
    await randomDelay(600, 900);
    logger.debug('Expanded Show more settings', { accountId });
  }
}

async function poSetPermissions(uploadCtx, opts, accountId) {
  const permContainer = uploadCtx.locator('[data-e2e="user_perm_container"]');
  if (!await permContainer.count()) return;
  const checkboxes = await permContainer.locator('input[type="checkbox"]').all();
  if (checkboxes[0] && opts.allowComment !== undefined) {
    const isChecked = await checkboxes[0].isChecked().catch(() => true);
    if (isChecked !== opts.allowComment) { await checkboxes[0].click(); await randomDelay(200, 400); }
  }
  if (checkboxes[1] && opts.allowReuse !== undefined) {
    const isChecked = await checkboxes[1].isChecked().catch(() => true);
    if (isChecked !== opts.allowReuse) { await checkboxes[1].click(); await randomDelay(200, 400); }
  }
  logger.debug('Permissions set', { accountId, allowComment: opts.allowComment, allowReuse: opts.allowReuse });
}

async function poSetDisclosures(uploadCtx, opts, accountId) {
  const getSwitchState = async (loc) =>
    loc.getAttribute('aria-checked').then((v) => v === 'true').catch(() => false);

  const getCheckState = async (loc) =>
    loc.getAttribute('aria-checked').then((v) => v === 'true').catch(() => false);

  const discloseContent = uploadCtx.locator('[data-e2e="disclose_content_container"] .Switch__content');
  if (await discloseContent.count()) {
    const isOn = await getSwitchState(discloseContent);
    if (isOn !== !!opts.discloseContent) {
      await discloseContent.click();
      await randomDelay(500, 800);
    }
    if (opts.discloseContent) {
      await randomDelay(400, 600);

      if (!opts.yourBrand && !opts.brandedContent) {
        logger.warn('discloseContent=true but both brand options are false — auto-enabling yourBrand', { accountId });
        opts = { ...opts, yourBrand: true };
      }

      const brandWrappers = uploadCtx.locator('.jsx-4041535456 .Checkbox__inputWrapper');
      const wrapperCount = await brandWrappers.count();

      if (wrapperCount >= 1) {
        const w0 = brandWrappers.nth(0);
        const isYourBrand = await getCheckState(w0);
        if (isYourBrand !== !!opts.yourBrand) { await w0.click(); await randomDelay(200, 300); }
      }
      if (wrapperCount >= 2) {
        const w1 = brandWrappers.nth(1);
        const isBranded = await getCheckState(w1);
        if (isBranded !== !!opts.brandedContent) { await w1.click(); await randomDelay(200, 300); }
      }
    }
  }

  const aigcContent = uploadCtx.locator('[data-e2e="aigc_container"] .Switch__content');
  if (await aigcContent.count()) {
    const isOn = await getSwitchState(aigcContent);
    if (isOn !== !!opts.aigcLabel) {
      await aigcContent.click();
      await randomDelay(300, 500);
    }
  }
  logger.debug('Disclosures set', { accountId, discloseContent: opts.discloseContent, aigcLabel: opts.aigcLabel });
}

module.exports = { uploadVideo };

