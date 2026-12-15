import { Router } from 'express';
import projectController from '../controllers/ProjectController';
import { requireAuth } from '../middleware/auth';
import { resolveTenant } from '../middleware/tenant';
import { requireModuleAccess, hasModulePermission } from '../middleware/rbac';
import { UserRole } from '../models/types';
import type { Request, Response, NextFunction } from 'express';
import { uploadDocument, verifyUpload } from '../middleware/upload';
import { limiters } from '../middleware/rateLimit';

const router = Router();

router.use(requireAuth, resolveTenant);

/** Client accounts follow projects read-only: they comment from the project workspace, never edit here. */
function blockClientWrites(req: Request, res: Response, next: NextFunction): void {
  if (
    req.method !== 'GET' &&
    req.user?.role === UserRole.CLIENT_PORTAL &&
    !hasModulePermission(req.user, 'projects', 'manage')
  ) {
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      res.status(403).json({ error: 'Access denied', message: 'Clients cannot modify projects.' });
      return;
    }
    req.flash('error', 'Clients cannot modify projects. Use the project workspace to leave notes or propose changes.');
    res.redirect('/workspace');
    return;
  }
  next();
}
router.use(blockClientWrites);

router.get('/', requireModuleAccess('projects', 'view'), projectController.index);
router.get('/new', requireModuleAccess('projects', 'manage'), projectController.showNew);
router.post('/new', requireModuleAccess('projects', 'manage'), projectController.create);
router.get('/:id', requireModuleAccess('projects', 'view'), projectController.show);
router.get('/:id/edit', requireModuleAccess('projects', 'manage'), projectController.showEdit);
router.post('/:id/edit', requireModuleAccess('projects', 'manage'), projectController.update);
router.post('/:id/tasks', requireModuleAccess('projects', 'view'), projectController.addTask);
router.post('/:id/tasks/:taskId/edit', requireModuleAccess('projects', 'view'), projectController.updateTask);
router.post('/:id/tasks/:taskId/status', requireModuleAccess('projects', 'view'), projectController.updateTaskStatus);
router.get('/:id/gantt/export', requireModuleAccess('projects', 'view'), projectController.exportGantt);
router.post('/:id/tasks/:taskId/schedule', requireModuleAccess('projects', 'view'), projectController.updateTaskSchedule);
router.get('/:id/documents/:docId/preview', requireModuleAccess('projects', 'view'), projectController.previewDocument);
router.get('/:id/documents/:docId/preview-data', requireModuleAccess('projects', 'view'), projectController.previewDocumentData);
router.get('/:id/documents/:docId/download', requireModuleAccess('projects', 'view'), projectController.downloadDocument);
router.post('/:id/documents', requireModuleAccess('projects', 'view'), uploadDocument.single('document'), verifyUpload('document', (req) => `/projects/${encodeURIComponent(String(req.params.id))}`), projectController.uploadDocument);
router.post('/:id/documents/:docId/delete', requireModuleAccess('projects', 'manage'), projectController.deleteDocument);
router.post('/:id/members', requireModuleAccess('projects', 'manage'), projectController.addMember);
router.post('/:id/members/:memberId/delete', requireModuleAccess('projects', 'manage'), projectController.removeMember);
router.post('/:id/invites', requireModuleAccess('projects', 'manage'), projectController.createInvites);
router.post('/:id/invites/:inviteId/resend', limiters.outboundMessaging, requireModuleAccess('projects', 'manage'), projectController.resendInvite);
router.post('/:id/invites/:inviteId/revoke', requireModuleAccess('projects', 'manage'), projectController.revokeInvite);
router.post('/:id/feedback/:feedbackId/respond', requireModuleAccess('projects', 'manage'), projectController.respondToProposal);
router.post('/:id/feedback/mark-read', requireModuleAccess('projects', 'manage'), projectController.markFeedbackRead);
router.post('/:id/tasks/:taskId/delete', requireModuleAccess('projects', 'manage'), projectController.deleteTask);
router.post('/:id/delete', requireModuleAccess('projects', 'manage'), projectController.deleteProject);

export default router;
