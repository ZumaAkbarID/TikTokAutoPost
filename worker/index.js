'use strict';

require('dotenv').config();

const { Worker } = require('bullmq');
const config = require('../config');
const logger = require('../utils/logger');
const { redisConnection } = require('../queue/client');
const { processUploadJob } = require('./processor');

logger.info('Starting TikTok Auto-Post Worker', {
  concurrency: config.worker.concurrency,
  redis: `${config.redis.host}:${config.redis.port}`,
});

const worker = new Worker(
  'tiktok-upload',
  async (job) => {
    return processUploadJob(job);
  },
  {
    connection: redisConnection,
    concurrency: config.worker.concurrency,
    lockDuration: config.job.timeout + 30000, // Lock slightly longer than job timeout
    stalledInterval: 30000,
    maxStalledCount: 1,
  }
);

worker.on('active', (job) => {
  logger.info('Job started', { jobId: job.id, accountId: job.data.accountId });
});

worker.on('completed', (job, result) => {
  logger.info('Job completed', { jobId: job.id, result });
});

worker.on('failed', (job, err) => {
  logger.error('Job failed', {
    jobId: job?.id,
    accountId: job?.data?.accountId,
    attempt: job?.attemptsMade,
    maxAttempts: config.job.maxAttempts,
    error: err.message,
  });
});

worker.on('error', (err) => {
  logger.error('Worker error', { error: err.message });
});

worker.on('stalled', (jobId) => {
  logger.warn('Job stalled — worker may have crashed', { jobId });
});

async function shutdown(signal) {
  logger.info(`Received ${signal} — shutting down worker gracefully...`);
  await worker.close();
  logger.info('Worker shut down cleanly');
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception in worker', { error: err.message, stack: err.stack });
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled rejection in worker', { reason: String(reason) });
});
