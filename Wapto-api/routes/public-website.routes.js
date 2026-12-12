import express from 'express';
import {
  getPublicWebsite,
  getPublicWebsiteBlogs,
  getPublicWebsiteBlogBySlug,
  submitPublicWebsiteLead,
} from '../controllers/marketing-website.controller.js';

const router = express.Router();

router.get('/', getPublicWebsite);
router.get('/blogs', getPublicWebsiteBlogs);
router.get('/blogs/:slug', getPublicWebsiteBlogBySlug);
router.post('/leads', submitPublicWebsiteLead);

export default router;
