import express from 'express';
import * as workspaceController from '../controllers/workspace.controller.js';
import { authenticate } from '../middlewares/auth.js';
import { checkPermission } from '../middlewares/permission.js';

const router = express.Router();

router.use(authenticate);

const allowAgentWorkspaceRead = (req, res, next) => {
  if (req.user?.role === 'agent') {
    return next();
  }
  return checkPermission('view.workspace')(req, res, next);
};

router.get('/connected', allowAgentWorkspaceRead, workspaceController.getConnectedWorkspaces);
router.post('/', checkPermission('create.workspace'), workspaceController.createWorkspace);
router.get('/', allowAgentWorkspaceRead, workspaceController.getWorkspaces);
router.get('/:id', allowAgentWorkspaceRead, workspaceController.getWorkspaceById);
router.patch('/:id', checkPermission('update.workspace'), workspaceController.updateWorkspace);
router.delete('/:id', checkPermission('delete.workspace'), workspaceController.deleteWorkspace);

export default router;
