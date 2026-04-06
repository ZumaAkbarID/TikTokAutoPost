'use strict';

const { getQueueEvents } = require('./client');
const logger = require('../utils/logger');

/**
 * Register global queue event listeners for observability.
 * Call once at startup (from API server or worker).
 */
function registerQueueEvents() {
  const queueEvents = getQueueEvents();

  queueEvents.on('completed', ({ jobId, returnvalue }) => {
    logger.info('Job completed', { jobId, result: returnvalue });
  });

  queueEvents.on('failed', ({ jobId, failedReason }) => {
    logger.error('Job failed', { jobId, error: failedReason });
  });

  queueEvents.on('stalled', ({ jobId }) => {
    logger.warn('Job stalled (worker may have crashed)', { jobId });
  });

  queueEvents.on('progress', ({ jobId, data }) => {
    logger.debug('Job progress', { jobId, progress: data });
  });

  queueEvents.on('error', (err) => {
    logger.error('QueueEvents error', { error: err.message });
  });
}

module.exports = { registerQueueEvents };
