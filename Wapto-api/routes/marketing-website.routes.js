import express from 'express';
import {
  getAdminWebsite,
  updateAdminWebsiteDraft,
  publishAdminWebsite,
  revertAdminWebsite,
  uploadWebsiteImage,
  listAdminBlogs,
  createAdminBlog,
  updateAdminBlog,
  deleteAdminBlog,
  listAdminLeads,
  updateAdminLead,
  deleteAdminLead,
} from '../controllers/marketing-website.controller.js';
import { authenticate } from '../middlewares/auth.js';
import { checkPermission } from '../middlewares/permission.js';
import { uploader } from '../utils/upload.js';

const router = express.Router();

router.use(authenticate);

router.get('/', checkPermission('update.landing_page'), getAdminWebsite);
router.put('/draft', checkPermission('update.landing_page'), updateAdminWebsiteDraft);
router.post('/publish', checkPermission('update.landing_page'), publishAdminWebsite);
router.post('/revert', checkPermission('update.landing_page'), revertAdminWebsite);
router.post(
  '/upload-image',
  checkPermission('update.landing_page'),
  uploader('marketing').single('image'),
  uploadWebsiteImage
);

router.get('/blogs', checkPermission('update.landing_page'), listAdminBlogs);
router.post('/blogs', checkPermission('update.landing_page'), createAdminBlog);
router.put('/blogs/:id', checkPermission('update.landing_page'), updateAdminBlog);
router.delete('/blogs/:id', checkPermission('update.landing_page'), deleteAdminBlog);

router.get('/leads', checkPermission('update.landing_page'), listAdminLeads);
router.put('/leads/:id', checkPermission('update.landing_page'), updateAdminLead);
router.delete('/leads/:id', checkPermission('update.landing_page'), deleteAdminLead);

export default router;
