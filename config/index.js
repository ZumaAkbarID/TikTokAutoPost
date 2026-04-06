'use strict';

require('dotenv').config();
const path = require('path');

/**
 * Centralized configuration — all values come from environment variables.
 */
const config = {
  api: {
    port: parseInt(process.env.PORT || '3000', 10),
    apiKey: process.env.API_KEY || '',
  },

  redis: {
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD || undefined,
  },

  worker: {
    concurrency: parseInt(process.env.WORKER_CONCURRENCY || '3', 10),
    maxJobsPerAccount: parseInt(process.env.MAX_JOBS_PER_ACCOUNT || '1', 10),
  },

  storage: {
    dataDir: path.resolve(process.env.DATA_DIR || './data'),
    uploadDir: path.resolve(process.env.UPLOAD_DIR || './uploads'),
    deleteVideoAfterUpload: process.env.DELETE_VIDEO_AFTER_UPLOAD !== 'false',
  },

  browser: {
    headless: process.env.BROWSER_HEADLESS !== 'false',
    timeout: parseInt(process.env.BROWSER_TIMEOUT || '60000', 10),
    pageTimeout: parseInt(process.env.PAGE_TIMEOUT || '30000', 10),
  },

  captcha: {
    provider: process.env.CAPTCHA_PROVIDER || '', // '2captcha' | 'anticaptcha' | ''
    apiKey: process.env.CAPTCHA_API_KEY || '',
  },

  logging: {
    level: process.env.LOG_LEVEL || 'info',
    logDir: path.resolve(process.env.LOG_DIR || './logs'),
  },
  job: {
    maxAttempts: parseInt(process.env.JOB_MAX_ATTEMPTS || '3', 10),
    retryDelay: parseInt(process.env.JOB_RETRY_DELAY || '5000', 10),
    timeout: parseInt(process.env.JOB_TIMEOUT || '120000', 10),
  },
};

if (!config.api.apiKey) {
  console.warn('[CONFIG] WARNING: API_KEY is not set. All endpoints are unprotected!');
}

module.exports = config;
