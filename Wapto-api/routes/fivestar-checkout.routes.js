import express from 'express';
import {
  renderFiveStarCheckoutPage,
  initFiveStarCheckoutPayment,
  completeFiveStarCheckoutPayment,
  renderFiveStarOrderMenuPage,
  renderFiveStarOrderMenuByCode,
  trackFiveStarOrder,
  createFiveStarOrderSession
} from '../controllers/fivestar-checkout.controller.js';

const router = express.Router();

router.get('/checkout/:token', renderFiveStarCheckoutPage);
router.post('/checkout/:token/init-payment', initFiveStarCheckoutPayment);
router.post('/checkout/:token/complete', completeFiveStarCheckoutPayment);

router.get('/m/:code', renderFiveStarOrderMenuByCode);
router.get('/order', renderFiveStarOrderMenuPage);
router.get('/order/track', trackFiveStarOrder);
router.post('/order/create-session', createFiveStarOrderSession);

export default router;
