import express from 'express';
import {
  renderFiveStarCheckoutPage,
  initFiveStarCheckoutPayment,
  completeFiveStarCheckoutPayment
} from '../controllers/fivestar-checkout.controller.js';

const router = express.Router();

router.get('/:token', renderFiveStarCheckoutPage);
router.post('/:token/init-payment', initFiveStarCheckoutPayment);
router.post('/:token/complete', completeFiveStarCheckoutPayment);

export default router;
