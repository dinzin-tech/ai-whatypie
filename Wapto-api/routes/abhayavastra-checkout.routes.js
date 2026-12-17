import express from 'express';
import {
  renderAbhayaCheckoutPage,
  initAbhayaCheckoutPayment,
  completeAbhayaCheckoutPayment,
  renderAbhayaShopPage,
  renderAbhayaShopByCode,
  checkAbhayaCoupon,
  trackAbhayaOrder,
  serveAbhayaCatalogMedia,
  createAbhayaShopSession
} from '../controllers/abhayavastra-checkout.controller.js';

const router = express.Router();

router.get('/checkout/:token', renderAbhayaCheckoutPage);
router.post('/checkout/:token/init-payment', initAbhayaCheckoutPayment);
router.post('/checkout/:token/complete', completeAbhayaCheckoutPayment);

router.get('/m/:code', renderAbhayaShopByCode);
router.get('/shop', renderAbhayaShopPage);
router.post('/coupon/check', checkAbhayaCoupon);
router.get('/order/track', trackAbhayaOrder);
router.get('/media/:file', serveAbhayaCatalogMedia);
router.post('/order/create-session', createAbhayaShopSession);

export default router;
