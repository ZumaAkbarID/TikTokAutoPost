'use strict';

/**
 * Proxy utility — parse and rotate proxy configurations.
 * Proxy format in account config:
 *   Single proxy:  "http://user:pass@host:port"
 *   Rotation:      ["socks5://host1:port", "http://host2:port"]
 */

/**
 * Parse a proxy URL string into a Playwright-compatible proxy object.
 * @param {string} proxyUrl
 * @returns {{ server: string, username?: string, password?: string } | null}
 */
function parseProxy(proxyUrl) {
  if (!proxyUrl) return null;

  try {
    const url = new URL(proxyUrl);
    const proxy = { server: `${url.protocol}//${url.hostname}:${url.port}` };
    if (url.username) proxy.username = decodeURIComponent(url.username);
    if (url.password) proxy.password = decodeURIComponent(url.password);
    return proxy;
  } catch {
    return null;
  }
}

/**
 * Get the next proxy for an account (round-robin if multiple).
 * @param {Object} account - Account object from storage
 * @param {Map<string, number>} rotationState - Mutable map tracking current index per account
 * @returns {{ server: string, username?: string, password?: string } | null}
 */
function getNextProxy(account, rotationState = new Map()) {
  const { proxy } = account;
  if (!proxy) return null;

  if (typeof proxy === 'string') {
    return parseProxy(proxy);
  }

  if (Array.isArray(proxy) && proxy.length > 0) {
    const currentIndex = rotationState.get(account.id) || 0;
    const selected = proxy[currentIndex % proxy.length];
    rotationState.set(account.id, currentIndex + 1);
    return parseProxy(selected);
  }

  return null;
}

module.exports = { parseProxy, getNextProxy };
