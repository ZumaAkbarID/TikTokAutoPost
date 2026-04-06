'use strict';

const axios = require('axios');
const logger = require('../utils/logger');
const config = require('../config');
const { randomDelay } = require('./humanBehavior');

const CAPTCHA_SELECTORS = [
  'iframe[src*="captcha"]',
  '#captcha-verify-image',
  '.captcha_verify_container',
  '[class*="captcha"]',
  '#secsdk-captcha-drag-wrapper',
  '.verify-captcha-submit-button',
];

/**
 * Check if a captcha is currently visible on the page.
 * @param {import('playwright').Page} page
 * @returns {Promise<boolean>}
 */
async function detectCaptcha(page) {
  for (const selector of CAPTCHA_SELECTORS) {
    try {
      const el = await page.$(selector);
      if (el) {
        const visible = await el.isVisible();
        if (visible) {
          logger.warn('Captcha detected', { selector });
          return true;
        }
      }
    } catch {
      // Selector query failed, continue
    }
  }
  return false;
}

/**
 * Attempt to solve captcha using configured provider.
 *
 * @param {import('playwright').Page} page
 * @returns {Promise<boolean>} true if solved, false if failed/disabled
 */
async function solveCaptcha(page) {
  const { provider, apiKey } = config.captcha;

  if (!provider || !apiKey) {
    logger.warn('Captcha detected but no solver configured. Waiting 30s for manual solve...');
    await randomDelay(25000, 35000);
    return !(await detectCaptcha(page));
  }

  logger.info(`Attempting captcha solve via provider: ${provider}`);

  try {
    if (provider === '2captcha') {
      return await solve2Captcha(page, apiKey);
    } else if (provider === 'anticaptcha') {
      return await solveAntiCaptcha(page, apiKey);
    }
  } catch (err) {
    logger.error('Captcha solve failed', { provider, error: err.message });
  }

  return false;
}

async function solve2Captcha(page, apiKey) {
  const url = page.url();
  const screenshot = await page.screenshot({ type: 'png' });

  const submitRes = await axios.post('https://2captcha.com/in.php', {
    key: apiKey,
    method: 'base64',
    body: screenshot.toString('base64'),
    json: 1,
  });

  if (!submitRes.data.request) {
    throw new Error('2captcha submission failed: ' + JSON.stringify(submitRes.data));
  }

  const taskId = submitRes.data.request;
  logger.info('2captcha task submitted', { taskId });

  for (let i = 0; i < 24; i++) {
    await randomDelay(5000, 7000);
    const resultRes = await axios.get('https://2captcha.com/res.php', {
      params: { key: apiKey, action: 'get', id: taskId, json: 1 },
    });

    if (resultRes.data.status === 1) {
      logger.info('2captcha solved', { taskId });
      return true;
    }

    if (resultRes.data.request !== 'CAPCHA_NOT_READY') {
      throw new Error('2captcha error: ' + resultRes.data.request);
    }
  }

  throw new Error('2captcha timeout waiting for solution');
}

async function solveAntiCaptcha(page, apiKey) {
  const url = page.url();

  const createRes = await axios.post('https://api.anti-captcha.com/createTask', {
    clientKey: apiKey,
    task: {
      type: 'NoCaptchaTaskProxyless',
      websiteURL: url,
      websiteKey: '',
    },
  });

  if (createRes.data.errorId !== 0) {
    throw new Error('Anti-Captcha create failed: ' + createRes.data.errorDescription);
  }

  const taskId = createRes.data.taskId;
  logger.info('Anti-Captcha task created', { taskId });

  for (let i = 0; i < 24; i++) {
    await randomDelay(5000, 7000);
    const resultRes = await axios.post('https://api.anti-captcha.com/getTaskResult', {
      clientKey: apiKey,
      taskId,
    });

    if (resultRes.data.status === 'ready') {
      logger.info('Anti-Captcha solved', { taskId });
      return true;
    }

    if (resultRes.data.errorId !== 0) {
      throw new Error('Anti-Captcha error: ' + resultRes.data.errorDescription);
    }
  }

  throw new Error('Anti-Captcha timeout waiting for solution');
}

module.exports = { detectCaptcha, solveCaptcha };
