import express from 'express';
import { authenticate } from '../middlewares/auth.js';
import {
  getDashboardOverview,
  listIncidents,
  getIncidentDetail,
  createIncidentManual,
  updateIncident,
  getIncidentMapPoints,
  listVolunteers,
  createVolunteer,
  updateVolunteer,
  listLocations,
  upsertLocation,
  deleteLocation,
  getAnalytics,
  getConfigAndHealth,
  updateConfig,
  runHealthCheck,
  getQrOnboarding,
  testBotTurn,
  purgeExpiredData,
  listAccessAccounts,
  upsertAccessAccount,
  checkStorageBucket,
  proxyIncidentPhoto
} from '../controllers/jathre.controller.js';

const router = express.Router();

// Lightweight in-memory sliding-window rate limiter for Jathre endpoints
const rateBuckets = new Map();
function jathreRateLimit({ windowMs = 60000, max = 120 } = {}) {
  return (req, res, next) => {
    const key = `${req.user?.id || req.ip}:${req.baseUrl}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key) || [];
    const recent = bucket.filter((ts) => now - ts < windowMs);
    if (recent.length >= max) {
      return res.status(429).json({
        success: false,
        message: 'Too many requests. Please slow down.'
      });
    }
    recent.push(now);
    rateBuckets.set(key, recent);
    return next();
  };
}

router.use(authenticate);
router.use(jathreRateLimit({ windowMs: 60000, max: 180 }));

router.get('/overview', getDashboardOverview);
router.get('/analytics', getAnalytics);
router.get('/map', getIncidentMapPoints);

router.get('/incidents', listIncidents);
router.post('/incidents', createIncidentManual);
router.get('/incidents/:id', getIncidentDetail);
router.patch('/incidents/:id', updateIncident);

router.get('/volunteers', listVolunteers);
router.post('/volunteers', createVolunteer);
router.patch('/volunteers/:id', updateVolunteer);

router.get('/locations', listLocations);
router.post('/locations', upsertLocation);
router.put('/locations/:id', upsertLocation);
router.delete('/locations/:id', deleteLocation);

router.get('/config', getConfigAndHealth);
router.put('/config', updateConfig);
router.post('/config/health-check', runHealthCheck);
router.get('/qr-onboarding', getQrOnboarding);
router.post('/bot/test-turn', testBotTurn);
router.post('/retention/purge', purgeExpiredData);
router.get('/access-accounts', listAccessAccounts);
router.post('/access-accounts', upsertAccessAccount);
router.post('/storage/check', checkStorageBucket);
router.get('/media/:mediaId', proxyIncidentPhoto);

export default router;
