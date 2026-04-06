'use strict';

const express = require('express');
const router = express.Router();
const { getJobStatus } = require('../../queue/producer');

/**
 * GET /status/:jobId
 * Get the current status and result of an upload job.
 */
router.get('/:jobId', async (req, res, next) => {
  try {
    const status = await getJobStatus(req.params.jobId);

    if (!status) {
      return res.status(404).json({
        success: false,
        error: `Job not found: ${req.params.jobId}`,
      });
    }

    res.json({
      success: true,
      job: status,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
