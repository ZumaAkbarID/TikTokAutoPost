'use strict';

require('dotenv').config();

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');

const config = require('../config');
const logger = require('../utils/logger');
const apiKeyAuth = require('./middleware/auth');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');
const { registerQueueEvents } = require('../queue/events');

const app = express();

app.use(helmet());
app.use(cors());

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

const limiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 60,            // 60 requests per minute per IP
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests, slow down.' },
});
app.use(limiter);

app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    logger.info('HTTP', {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      ms: Date.now() - start,
    });
  });
  next();
});

app.get('/health', (req, res) => {
  res.json({
    success: true,
    status: 'ok',
    service: 'tiktok-auto-post',
    timestamp: new Date().toISOString(),
  });
});

app.use('/upload', apiKeyAuth);
app.use('/status', apiKeyAuth);
app.use('/accounts', apiKeyAuth);

app.use('/upload', require('./routes/upload'));
app.use('/status', require('./routes/jobs'));
app.use('/accounts', require('./routes/accounts'));

app.use(notFoundHandler);

app.use(errorHandler);

const server = app.listen(config.api.port, () => {
  logger.info(`API server started`, {
    port: config.api.port,
    env: process.env.NODE_ENV || 'development',
    authEnabled: !!config.api.apiKey,
  });
});

registerQueueEvents();

async function shutdown(signal) {
  logger.info(`Received ${signal} — shutting down API server...`);
  server.close(() => {
    logger.info('HTTP server closed');
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception in API server', { error: err.message, stack: err.stack });
  process.exit(1);
});

module.exports = app;
