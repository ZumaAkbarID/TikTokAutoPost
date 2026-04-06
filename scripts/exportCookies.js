'use strict';

/**
 * Cookie Export Helper Script
 *
 * Launch a NON-headless browser, navigate to TikTok,
 * and wait for the user to manually log in.
 * Then export all cookies to disk for the specified account.
 *
 * Usage:
 *   node scripts/exportCookies.js <account_id>
 *
 * Example:
 *   node scripts/exportCookies.js abc123
 */

require('dotenv').config();

const { chromium } = require('playwright');
const readline = require('readline');
const storage = require('../utils/storage');
const { getRandomProfile, buildStealthScript } = require('../automation/fingerprint');
const { getSessionDir } = require('../utils/storage');
const config = require('../config');

async function main() {
  const accountId = process.argv[2];

  if (!accountId) {
    console.error('\n❌ Usage: node scripts/exportCookies.js <account_id>\n');
    console.error('   First create an account via: POST /accounts\n');
    process.exit(1);
  }

  const account = await storage.getAccountById(accountId);
  if (!account) {
    console.error(`\n❌ Account not found: ${accountId}\n`);
    console.error('   Create it first via: POST /accounts\n');
    process.exit(1);
  }

  console.log(`\n🚀 Launching browser for account: ${account.username} (${accountId})`);
  console.log('   A browser window will open. Log into TikTok manually.\n');

  const profile = getRandomProfile();
  const userDataDir = getSessionDir(accountId);

  // Always launch NON-headless for manual login
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    args: [
      '--no-sandbox',
      '--disable-blink-features=AutomationControlled',
      '--disable-infobars',
    ],
    userAgent: profile.userAgent,
    viewport: { width: 412, height: 915 },
    isMobile: true,
    hasTouch: true,
    locale: profile.locale,
    timezoneId: profile.timezone,
  });

  await context.addInitScript(buildStealthScript(profile));

  const page = await context.newPage();
  await page.goto('https://www.tiktok.com/login', { waitUntil: 'domcontentloaded' });

  // Wait for user input
  await waitForUserConfirmation('👉 Log in to TikTok in the browser window, then press ENTER here to export cookies...');

  // Check for auth cookies
  const cookies = await context.cookies('https://www.tiktok.com');
  const sessionCookies = cookies.filter((c) =>
    ['sessionid', 'sessionid_ss', 'sid_guard', 'uid_tt'].includes(c.name)
  );

  if (sessionCookies.length === 0) {
    console.error('\n❌ No TikTok session cookies found. Are you sure you logged in?\n');
    await context.close();
    process.exit(1);
  }

  await storage.saveCookies(accountId, cookies);
  console.log(`\n✅ Exported ${cookies.length} cookies for account: ${account.username}`);
  console.log(`   Session cookies found: ${sessionCookies.map((c) => c.name).join(', ')}\n`);

  await context.close();
  console.log('🎉 Done! You can now start uploading.\n');
  process.exit(0);
}

function waitForUserConfirmation(prompt) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log(`\n${prompt}\n`);
    rl.question('', () => {
      rl.close();
      resolve();
    });
  });
}

main().catch((err) => {
  console.error('\n❌ Export failed:', err.message);
  process.exit(1);
});
