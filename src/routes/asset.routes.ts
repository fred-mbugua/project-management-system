// ══════════════════════════════════════════════════════════════════════
// Project Asset Routes
// Assets live under projects, so they follow the projects permission.
// Client portal accounts never see the tenant's asset register.
// ══════════════════════════════════════════════════════════════════════

import { Router, Request, Response, NextFunction } from 'express';
import assetController from '../controllers/AssetController';
import { requireAuth } from '../middleware/auth';
import { resolveTenant } from '../middleware/tenant';
import { requireModuleAccess } from '../middleware/rbac';
import { UserRole } from '../models/types';
import { uploadSpreadsheet, verifyUpload } from '../middleware/upload';
import { limiters } from '../middleware/rateLimit';

const router = Router();

router.use(requireAuth, resolveTenant);

function blockClientPortal(req: Request, res: Response, next: NextFunction): void {
  if (req.user?.role === UserRole.CLIENT_PORTAL) {
    req.flash('error', 'Equipment issued for your projects is listed in each project workspace.');
    res.redirect('/workspace');
    return;
  }
  next();
}
router.use(blockClientPortal);

router.get('/', requireModuleAccess('projects', 'view'), assetController.index);
router.get('/new', requireModuleAccess('projects', 'manage'), assetController.showNew);
router.post('/new', requireModuleAccess('projects', 'manage'), assetController.create);
router.get('/export', limiters.dataExport, requireModuleAccess('projects', 'view'), assetController.export);
router.get('/import', requireModuleAccess('projects', 'manage'), assetController.showImport);
router.get('/import/template', requireModuleAccess('projects', 'manage'), assetController.template);
router.post(
  '/import',
  limiters.fileImport,
  requireModuleAccess('projects', 'manage'),
  uploadSpreadsheet('file', '/assets/import'),
  verifyUpload('spreadsheet', () => '/assets/import'),
  assetController.uploadImport
);
router.get('/import/:importId', requireModuleAccess('projects', 'manage'), assetController.showImportPreview);
router.post('/import/:importId/confirm', requireModuleAccess('projects', 'manage'), assetController.confirmImport);
router.post('/link-client/:clientId', requireModuleAccess('clients', 'manage'), assetController.linkClient);
router.get('/:id', requireModuleAccess('projects', 'view'), assetController.show);
router.get('/:id/edit', requireModuleAccess('projects', 'manage'), assetController.showEdit);
router.post('/:id/edit', requireModuleAccess('projects', 'manage'), assetController.update);
router.post('/:id/assign', requireModuleAccess('projects', 'manage'), assetController.assign);
router.post('/:id/release', requireModuleAccess('projects', 'manage'), assetController.release);
router.post('/:id/return', requireModuleAccess('projects', 'manage'), assetController.returnToClient);
router.post('/:id/delete', requireModuleAccess('projects', 'manage'), assetController.delete);

export default router;
