'use strict';

const path = require('path');
const fs = require('fs');
const logger = require('../utils/logger');
const storage = require('../utils/storage');
const { launchBrowser, closeBrowser } = require('../automation/browser');
const { uploadVideo } = require('../automation/uploader');
const { acquireAccountLock } = require('./concurrencyManager');

function deleteVideoFile(videoPath, reason) {
  if (!videoPath) return;
  try {
    if (fs.existsSync(videoPath)) {
      fs.unlinkSync(videoPath);
      logger.info('Video file deleted', { videoPath, reason });
    }
  } catch (e) {
    logger.warn('Could not delete video file', { videoPath, error: e.message });
  }
}

/**
 * Main job processor — called by the BullMQ Worker for each job.
 *
 * @param {import('bullmq').Job} job
 * @returns {Promise<Object>} Result object stored as job returnvalue
 */
async function processUploadJob(job) {
  const { jobId, accountId, videoPath, caption, hashtags, postOptions = {} } = job.data;

  logger.info('Processing upload job', { jobId, accountId });

  const CLEANUP_DELAY_MS = 30 * 60 * 1000; // 30 minutes
  const cleanupTimer = setTimeout(
    () => deleteVideoFile(videoPath, 'safety-net-30min'),
    CLEANUP_DELAY_MS
  );
  cleanupTimer.unref(); // don't keep process alive for this timer alone

  await job.updateProgress(5);

  const account = await storage.getAccountById(accountId);
  if (!account) {
    throw new Error(`Account not found: ${accountId}`);
  }
  if (account.status !== 'active') {
    throw new Error(`Account is not active: ${accountId} (status: ${account.status})`);
  }

  const releaseLock = await acquireAccountLock(accountId);
  if (!releaseLock) {
    throw new Error(`Account ${accountId} is busy. Job will be retried.`);
  }

  let context = null;
  let result = null;

  try {
    await job.updateProgress(15);

    logger.info('Launching browser for job', { jobId, accountId });
    const { context: browserContext } = await launchBrowser(account);
    context = browserContext;

    await job.updateProgress(30);

    logger.info('Starting upload flow', { jobId, accountId });
    result = await uploadVideo(context, { accountId, videoPath, caption, hashtags, postOptions });

    await job.updateProgress(90);

    await storage.updateAccount(accountId, { lastUsedAt: new Date().toISOString() });

  } catch (err) {
    logger.error('Job processor error', { jobId, accountId, error: err.message });
    throw err;
  } finally {
    if (releaseLock) await releaseLock();
    if (context) await closeBrowser(context);
  }

  await job.updateProgress(100);

  if (!result.success) {
    throw new Error(result.error || 'Upload failed for unknown reason');
  }

  clearTimeout(cleanupTimer);
  deleteVideoFile(videoPath, 'upload-success');


  logger.info('Job completed successfully', { jobId, accountId, postUrl: result.postUrl });

  return {
    success: true,
    jobId,
    accountId,
    postUrl: result.postUrl,
    completedAt: new Date().toISOString(),
  };
}

module.exports = { processUploadJob };
