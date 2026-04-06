'use strict';

const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const router = express.Router();
const { addUploadJob } = require('../../queue/producer');
const storage = require('../../utils/storage');
const config = require('../../config');
const logger = require('../../utils/logger');
const { isAccountLocked } = require('../../worker/concurrencyManager');

fs.mkdirSync(config.storage.uploadDir, { recursive: true });

const upload = multer({
  dest: config.storage.uploadDir,
  limits: {
    fileSize: 500 * 1024 * 1024, // 500 MB max
  },
  fileFilter: (req, file, cb) => {
    const allowed = ['.mp4', '.mov', '.avi', '.webm'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error(`File type not allowed: ${ext}. Allowed: ${allowed.join(', ')}`));
    }
  },
});

function renameUploadedFile(file) {
  const ext = path.extname(file.originalname).toLowerCase() || '.mp4';
  const dest = `${file.path}${ext}`;
  fs.renameSync(file.path, dest);
  return dest;
}

/**
 * POST /upload
 * Submit a new video upload job.
 *
 * Multipart/form-data fields:
 *   - video (file)           : MP4/MOV video file
 *   - account_id             : ID of the TikTok account to upload from
 *   - caption                : Video caption text
 *   - hashtags               : Comma-separated hashtags (optional, without #)
 *   - priority               : Job priority number (optional, default 0; lower = higher priority)
 *
 * Post-option fields (all optional):
 *   - visibility             : 'everyone' | 'friends' | 'only_me'  (default: everyone)
 *   - location               : Location search keyword (empty = skip)
 *   - schedule_enabled       : 'true' | 'false'  — schedule instead of posting immediately
 *   - schedule_datetime      : ISO datetime string e.g. '2026-04-10T14:00:00' (required when schedule_enabled=true)
 *   - allow_comment          : 'true' | 'false'  (default: true)
 *   - allow_reuse            : 'true' | 'false'  (default: true)
 *   - disclose_content       : 'true' | 'false'  — "Disclose post content" toggle
 *   - your_brand             : 'true' | 'false'  — "Your brand" checkbox (requires disclose_content=true)
 *   - branded_content        : 'true' | 'false'  — "Branded content" checkbox (requires disclose_content=true)
 *   - aigc_label             : 'true' | 'false'  — AI-generated content label
 */
router.post('/', upload.single('video'), async (req, res, next) => {
  let videoPath = null;

  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No video file uploaded (field: video)' });
    }

    videoPath = renameUploadedFile(req.file);

    const { account_id, caption, hashtags: hashtagsRaw, priority } = req.body;

    if (!account_id) {
      return res.status(400).json({ success: false, error: 'account_id is required' });
    }
    if (!caption) {
      return res.status(400).json({ success: false, error: 'caption is required' });
    }

    const account = await storage.getAccountById(account_id);
    if (!account) {
      return res.status(404).json({ success: false, error: `Account not found: ${account_id}` });
    }
    if (account.status !== 'active') {
      return res.status(400).json({ success: false, error: `Account is not active: ${account.username}` });
    }

    const cookies = await storage.loadCookies(account_id);
    if (!cookies || cookies.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No cookies found for this account. Run scripts/exportCookies.js or POST /accounts/:id/cookies first.',
      });
    }

    const busy = await isAccountLocked(account_id);
    if (busy) {
      logger.warn('Upload rejected — account busy', { account_id });
      return res.status(429).json({
        success: false,
        error: 'This account is currently processing another upload. Wait for it to finish.',
      });
    }

    const hashtags = hashtagsRaw
      ? hashtagsRaw.split(',').map((h) => h.trim()).filter(Boolean)
      : [];
    const jobPriority = parseInt(priority, 10) || 0;

    const toBool = (val, defaultVal) => {
      if (val === undefined || val === null || val === '') return defaultVal;
      return val === 'true' || val === true;
    };

    const {
      visibility,
      location,
      schedule_enabled,
      schedule_datetime,
      allow_comment,
      allow_reuse,
      disclose_content,
      your_brand,
      branded_content,
      aigc_label,
    } = req.body;

    const postOptions = {};
    if (visibility) postOptions.visibility = visibility;
    if (location) postOptions.location = location;
    if (schedule_enabled !== undefined) {
      postOptions.schedule = {
        enabled: toBool(schedule_enabled, false),
        datetime: schedule_datetime || '',
      };
    }
    if (allow_comment !== undefined) postOptions.allowComment = toBool(allow_comment, true);
    if (allow_reuse !== undefined) postOptions.allowReuse = toBool(allow_reuse, true);
    if (disclose_content !== undefined) postOptions.discloseContent = toBool(disclose_content, false);
    if (your_brand !== undefined) postOptions.yourBrand = toBool(your_brand, false);
    if (branded_content !== undefined) postOptions.brandedContent = toBool(branded_content, false);
    if (aigc_label !== undefined) postOptions.aigcLabel = toBool(aigc_label, false);

    // TikTok requires at least one brand option when disclose_content is enabled.
    if (postOptions.discloseContent && !postOptions.yourBrand && !postOptions.brandedContent) {
      return res.status(400).json({
        success: false,
        error: 'When disclose_content is true, at least one of your_brand or branded_content must also be true.',
      });
    }


    const { jobId } = await addUploadJob({
      accountId: account_id,
      videoPath,
      caption,
      hashtags,
      priority: jobPriority,
      postOptions,
    });

    logger.info('Upload job created', { jobId, account_id, caption: caption.slice(0, 50) });

    res.status(202).json({
      success: true,
      jobId,
      message: 'Upload job queued. Use GET /status/:jobId to track progress.',
      account: { id: account.id, username: account.username },
    });
  } catch (err) {
    if (videoPath && fs.existsSync(videoPath)) {
      try { fs.unlinkSync(videoPath); } catch { /* ignore */ }
    }
    next(err);
  }
});

module.exports = router;
