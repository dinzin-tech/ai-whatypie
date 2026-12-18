import express from 'express';
import {
  renderAbhayaCheckoutPage,
  initAbhayaCheckoutPayment,
  completeAbhayaCheckoutPayment,
  getAbhayaCheckoutStatus,
  razorpayCallbackRedirect,
  renderAbhayaShopPage,
  renderAbhayaShopByCode,
  checkAbhayaCoupon,
  trackAbhayaOrder,
  serveAbhayaCatalogMedia,
  createAbhayaShopSession,
  getAbhayaSessionInfo
} from '../controllers/abhayavastra-checkout.controller.js';

const router = express.Router();

router.use((req, res, next) => {
  if (!req.path.startsWith('/media/')) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
  }
  next();
});

router.get('/session-info/:code', getAbhayaSessionInfo);
router.get('/checkout/:token', renderAbhayaCheckoutPage);
router.post('/checkout/:token/init-payment', initAbhayaCheckoutPayment);
router.post('/checkout/:token/complete', completeAbhayaCheckoutPayment);
router.get('/checkout/:token/status', getAbhayaCheckoutStatus);
router.post('/checkout/:token/callback', razorpayCallbackRedirect);
router.get('/checkout/:token/callback', razorpayCallbackRedirect);

router.get('/m/:code', renderAbhayaShopByCode);
router.get('/shop', renderAbhayaShopPage);
router.post('/coupon/check', checkAbhayaCoupon);
router.get('/order/track', trackAbhayaOrder);
router.get('/media/:file', serveAbhayaCatalogMedia);
router.post('/order/create-session', createAbhayaShopSession);

export default router;
