'use strict';

/**
 * Sleep for a random duration between min and max milliseconds.
 * @param {number} min
 * @param {number} max
 */
function randomDelay(min = 500, max = 1500) {
  const ms = Math.floor(Math.random() * (max - min + 1)) + min;
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Short micro-delay (simulates reaction time between actions).
 */
function microDelay() {
  return randomDelay(80, 250);
}

/**
 * Type text into a selector character-by-character with human-like speed.
 * @param {import('playwright').Page} page
 * @param {string} selector
 * @param {string} text
 */
async function humanType(page, selector, text) {
  await page.click(selector);
  await microDelay();

  for (const char of text) {
    await page.type(selector, char, { delay: Math.floor(Math.random() * 80) + 40 });

    if (Math.random() < 0.05) {
      await randomDelay(300, 800);
    }
  }
  await microDelay();
}

/**
 * Move mouse to element with slight random offset, then click.
 * @param {import('playwright').Page} page
 * @param {string | import('playwright').Locator} target - Selector string or Locator
 */
async function humanClick(page, target) {
  const locator = typeof target === 'string' ? page.locator(target) : target;
  const box = await locator.boundingBox();

  if (!box) {
    await locator.click();
    return;
  }

  const offsetX = Math.floor(Math.random() * (box.width * 0.6)) - box.width * 0.3;
  const offsetY = Math.floor(Math.random() * (box.height * 0.6)) - box.height * 0.3;

  const targetX = box.x + box.width / 2 + offsetX;
  const targetY = box.y + box.height / 2 + offsetY;

  await page.mouse.move(targetX - 50 + Math.random() * 30, targetY - 20 + Math.random() * 20, { steps: 8 });
  await microDelay();
  await page.mouse.move(targetX, targetY, { steps: 5 });
  await microDelay();
  await page.mouse.click(targetX, targetY);
  await microDelay();
}

/**
 * Simulate natural scrolling behavior on a page.
 * @param {import('playwright').Page} page
 * @param {number} [direction=1] - 1 for down, -1 for up
 */
async function simulateScroll(page, direction = 1) {
  const scrollAmount = (Math.floor(Math.random() * 300) + 100) * direction;
  await page.mouse.wheel(0, scrollAmount);
  await randomDelay(200, 600);
}

/**
 * Simulate reading a page (idle time + occasional scroll).
 * @param {import('playwright').Page} page
 * @param {number} [duration=3000] - Approx ms to simulate reading
 */
async function simulateReading(page, duration = 3000) {
  const scrollCount = Math.floor(duration / 1200);
  for (let i = 0; i < scrollCount; i++) {
    await randomDelay(800, 1500);
    if (Math.random() > 0.4) {
      await simulateScroll(page);
    }
  }
}

module.exports = {
  randomDelay,
  microDelay,
  humanType,
  humanClick,
  simulateScroll,
  simulateReading,
};
