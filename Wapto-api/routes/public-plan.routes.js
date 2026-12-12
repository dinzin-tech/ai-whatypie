import express from 'express';
import { getPublicPlans } from '../controllers/public-plan.controller.js';

const router = express.Router();

router.get('/', getPublicPlans);

export default router;
