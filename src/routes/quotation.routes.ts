// ══════════════════════════════════════════════════════════════════════
// Quotation Routes
// ══════════════════════════════════════════════════════════════════════

import { Router } from 'express';
import quotationController from '../controllers/QuotationController';
import { requireAuth } from '../middleware/auth';
import { resolveTenant } from '../middleware/tenant';
import { requireModuleAccess } from '../middleware/rbac';
import { limiters } from '../middleware/rateLimit';

const router = Router();

router.use(requireAuth, resolveTenant);

router.get('/', requireModuleAccess('quotations', 'view'), quotationController.index);
router.get('/new', requireModuleAccess('quotations', 'manage'), quotationController.showNew);
router.post('/new', requireModuleAccess('quotations', 'manage'), quotationController.create);
router.get('/:id', requireModuleAccess('quotations', 'view'), quotationController.show);
router.get('/:id/pdf', requireModuleAccess('quotations', 'view'), quotationController.downloadPdf);
router.post('/:id/unlock/mpesa-stk', limiters.paymentInitiation, requireModuleAccess('quotations', 'view'), quotationController.initiateDocUnlockStk);
router.get('/:id/unlock/status', requireModuleAccess('quotations', 'view'), quotationController.checkDocUnlockStatus);
router.post('/:id/unlock/confirm', requireModuleAccess('quotations', 'view'), quotationController.confirmDocUnlock);
router.get('/:id/edit', requireModuleAccess('quotations', 'manage'), quotationController.showEdit);
router.post('/:id/edit', requireModuleAccess('quotations', 'manage'), quotationController.update);
router.post('/:id/update-tax', requireModuleAccess('quotations', 'manage'), quotationController.updateTax);
router.post('/:id/delete', requireModuleAccess('quotations', 'manage'), quotationController.deleteQuotation);
router.post('/:id/convert', requireModuleAccess('quotations', 'manage'), quotationController.convertToInvoice);

export default router;

