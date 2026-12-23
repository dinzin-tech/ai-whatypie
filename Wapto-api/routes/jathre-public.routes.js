import express from 'express';
import multer from 'multer';
import {
  getPublicInit,
  getPublicLocations,
  uploadPublicPhoto,
  createPublicIncident,
  checkPublicTicketStatus
} from '../controllers/jathre-public.controller.js';

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 }
});

const publicRateBuckets = new Map();
function publicRateLimit({ windowMs = 60000, max = 60 } = {}) {
  return (req, res, next) => {
    const key = req.ip || 'unknown';
    const now = Date.now();
    const bucket = (publicRateBuckets.get(key) || []).filter((ts) => now - ts < windowMs);
    if (bucket.length >= max) {
      return res.status(429).json({ success: false, message: 'Too many requests, please wait a moment.' });
    }
    bucket.push(now);
    publicRateBuckets.set(key, bucket);
    return next();
  };
}

router.use(publicRateLimit({ windowMs: 60000, max: 90 }));

router.get('/init', getPublicInit);
router.get('/locations', getPublicLocations);
router.post('/upload', upload.single('photo'), uploadPublicPhoto);
router.post('/incidents', createPublicIncident);
router.get('/tickets/status', checkPublicTicketStatus);

export default router;
