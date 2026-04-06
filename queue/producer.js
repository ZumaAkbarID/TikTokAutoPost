'use strict';

const { v4: uuidv4 } = require('uuid');
const { getQueue } = require('./client');
const logger = require('../utils/logger');

/**
 * Add a new upload job to the queue.
 *
 * @param {Object} jobData
 * @param {string} jobData.accountId   - Target TikTok account ID
 * @param {string} jobData.videoPath   - Absolute path to local video file
 * @param {string} jobData.caption     - Video caption text
 * @param {string[]} [jobData.hashtags] - Optional hashtags (without #)
 * @param {number} [jobData.priority]  - Job priority (lower = higher priority)
 * @returns {Promise<{ jobId: string }>}
 */
async function addUploadJob({ accountId, videoPath, caption, hashtags = [], priority = 0 }) {
  const queue = getQueue();
  const jobId = uuidv4();

  const job = await queue.add(
    'upload',
    {
      jobId,
      accountId,
      videoPath,
      caption,
      hashtags,
      createdAt: new Date().toISOString(),
    },
    {
      jobId,
      priority,
    }
  );

  logger.info('Upload job queued', { jobId, accountId, caption: caption.slice(0, 50) });
  return { jobId: job.id };
}

/**
 * Get job state and result by ID.
 * @param {string} jobId
 */
async function getJobStatus(jobId) {
  const queue = getQueue();
  const job = await queue.getJob(jobId);
  if (!job) return null;

  const state = await job.getState();
  return {
    jobId: job.id,
    state,
    data: job.data,
    result: job.returnvalue || null,
    failedReason: job.failedReason || null,
    attemptsMade: job.attemptsMade,
    timestamp: job.timestamp,
    processedOn: job.processedOn,
    finishedOn: job.finishedOn,
  };
}

module.exports = { addUploadJob, getJobStatus };
