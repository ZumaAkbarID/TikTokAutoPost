'use strict';

const { Queue, QueueEvents } = require('bullmq');
const config = require('../config');
const logger = require('../utils/logger');

const redisConnection = {
  host: config.redis.host,
  port: config.redis.port,
  password: config.redis.password,
  maxRetriesPerRequest: null, // Required by BullMQ
};

// Singleton queue instance
let _queue = null;
let _queueEvents = null;

function getQueue() {
  if (!_queue) {
    _queue = new Queue('tiktok-upload', {
      connection: redisConnection,
      defaultJobOptions: {
        attempts: config.job.maxAttempts,
        backoff: {
          type: 'exponential',
          delay: config.job.retryDelay,
        },
        removeOnComplete: { count: 500 },
        removeOnFail: { count: 200 },
        timeout: config.job.timeout,
      },
    });

    _queue.on('error', (err) => {
      logger.error('Queue error', { error: err.message });
    });

    logger.info('BullMQ queue initialized', { name: 'tiktok-upload' });
  }
  return _queue;
}

function getQueueEvents() {
  if (!_queueEvents) {
    _queueEvents = new QueueEvents('tiktok-upload', { connection: redisConnection });
    logger.info('BullMQ QueueEvents initialized');
  }
  return _queueEvents;
}

module.exports = { getQueue, getQueueEvents, redisConnection };
