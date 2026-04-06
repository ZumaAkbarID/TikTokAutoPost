'use strict';

const fs = require('fs');
const path = require('path');
const lockfile = require('proper-lockfile');
const { v4: uuidv4 } = require('uuid');
const config = require('../config');
const logger = require('./logger');

const ACCOUNTS_FILE = path.join(config.storage.dataDir, 'accounts.json');
const COOKIES_DIR = path.join(config.storage.dataDir, 'cookies');
const SESSIONS_DIR = path.join(config.storage.dataDir, 'sessions');


function ensureDirs() {
  for (const dir of [config.storage.dataDir, COOKIES_DIR, SESSIONS_DIR, config.storage.uploadDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (!fs.existsSync(ACCOUNTS_FILE)) {
    fs.writeFileSync(ACCOUNTS_FILE, JSON.stringify([]), 'utf-8');
  }
}

ensureDirs();


function readAccountsFile() {
  const raw = fs.readFileSync(ACCOUNTS_FILE, 'utf-8');
  return JSON.parse(raw);
}

function writeAccountsFile(accounts) {
  fs.writeFileSync(ACCOUNTS_FILE, JSON.stringify(accounts, null, 2), 'utf-8');
}

async function withLock(fn) {
  let release;
  try {
    release = await lockfile.lock(ACCOUNTS_FILE, { retries: { retries: 5, minTimeout: 100 } });
    return await fn();
  } finally {
    if (release) release();
  }
}

async function getAllAccounts() {
  return readAccountsFile();
}

async function getAccountById(id) {
  const accounts = readAccountsFile();
  return accounts.find((a) => a.id === id) || null;
}

async function createAccount({ username, proxy = null, notes = '' }) {
  return withLock(async () => {
    const accounts = readAccountsFile();
    const exists = accounts.find((a) => a.username === username);
    if (exists) throw new Error(`Account with username "${username}" already exists`);

    const account = {
      id: uuidv4(),
      username,
      proxy,
      notes,
      cookieFile: null,
      sessionDir: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastUsedAt: null,
      status: 'active',
    };

    accounts.push(account);
    writeAccountsFile(accounts);
    logger.info(`Account created: ${account.username} (${account.id})`);
    return account;
  });
}

async function updateAccount(id, updates) {
  return withLock(async () => {
    const accounts = readAccountsFile();
    const idx = accounts.findIndex((a) => a.id === id);
    if (idx === -1) throw new Error(`Account not found: ${id}`);

    accounts[idx] = { ...accounts[idx], ...updates, updatedAt: new Date().toISOString() };
    writeAccountsFile(accounts);
    return accounts[idx];
  });
}

async function deleteAccount(id) {
  return withLock(async () => {
    const accounts = readAccountsFile();
    const account = accounts.find((a) => a.id === id);
    if (!account) throw new Error(`Account not found: ${id}`);

    const cookiePath = getCookiePath(id);
    const sessionPath = getSessionDir(id);
    if (fs.existsSync(cookiePath)) fs.unlinkSync(cookiePath);
    if (fs.existsSync(sessionPath)) fs.rmSync(sessionPath, { recursive: true, force: true });

    const filtered = accounts.filter((a) => a.id !== id);
    writeAccountsFile(filtered);
    logger.info(`Account deleted: ${account.username} (${id})`);
    return account;
  });
}

function getCookiePath(accountId) {
  return path.join(COOKIES_DIR, `${accountId}.json`);
}

function getSessionDir(accountId) {
  return path.join(SESSIONS_DIR, accountId);
}

async function saveCookies(accountId, cookies) {
  const cookiePath = getCookiePath(accountId);
  fs.writeFileSync(cookiePath, JSON.stringify(cookies, null, 2), 'utf-8');
  await updateAccount(accountId, { cookieFile: cookiePath });
  logger.info(`Cookies saved for account: ${accountId}`);
}

async function loadCookies(accountId) {
  const cookiePath = getCookiePath(accountId);
  if (!fs.existsSync(cookiePath)) return null;
  const raw = fs.readFileSync(cookiePath, 'utf-8');
  return JSON.parse(raw);
}

async function deleteCookies(accountId) {
  const cookiePath = getCookiePath(accountId);
  if (fs.existsSync(cookiePath)) fs.unlinkSync(cookiePath);
  await updateAccount(accountId, { cookieFile: null });
}

module.exports = {
  getAllAccounts,
  getAccountById,
  createAccount,
  updateAccount,
  deleteAccount,
  saveCookies,
  loadCookies,
  deleteCookies,
  getCookiePath,
  getSessionDir,
};
