// ══════════════════════════════════════════════════════════════════════
// Invoice Routes
// ══════════════════════════════════════════════════════════════════════

import { Router } from 'express';
import invoiceController from '../controllers/InvoiceController';
import { requireAuth } from '../middleware/auth';
import { resolveTenant } from '../middleware/tenant';
import { uploadDocument, verifyUpload } from '../middleware/upload';
import { requireModuleAccess } from '../middleware/rbac';
import { limiters } from '../middleware/rateLimit';

const router = Router();

router.use(requireAuth, resolveTenant);

router.get('/', requireModuleAccess('invoices', 'view'), invoiceController.index);
router.get('/new', requireModuleAccess('invoices', 'manage'), invoiceController.showNew);
router.post('/new', requireModuleAccess('invoices', 'manage'), invoiceController.create);
router.get('/:id', requireModuleAccess('invoices', 'view'), invoiceController.show);
router.post('/:id/customize', requireModuleAccess('invoices', 'manage'), invoiceController.customize);
router.post('/:id/toggle-vat', requireModuleAccess('invoices', 'manage'), invoiceController.toggleVat);
router.get('/:id/pdf', requireModuleAccess('invoices', 'view'), invoiceController.downloadPdf);
router.get('/:id/receipt', requireModuleAccess('invoices', 'view'), invoiceController.downloadFullReceipt);
router.get('/:id/payments/:paymentId/receipt', requireModuleAccess('invoices', 'view'), invoiceController.downloadPaymentReceipt);
router.post('/:id/send-receipt', limiters.outboundMessaging, requireModuleAccess('invoices', 'manage'), invoiceController.sendFullReceipt);
router.post('/:id/payments/:paymentId/send-receipt', limiters.outboundMessaging, requireModuleAccess('invoices', 'manage'), invoiceController.sendPaymentReceipt);
router.post('/:id/unlock/mpesa-stk', limiters.paymentInitiation, requireModuleAccess('invoices', 'view'), invoiceController.initiateDocUnlockStk);
router.get('/:id/unlock/status', requireModuleAccess('invoices', 'view'), invoiceController.checkDocUnlockStatus);
router.post('/:id/unlock/confirm', requireModuleAccess('invoices', 'view'), invoiceController.confirmDocUnlock);
router.post('/:id/status', requireModuleAccess('invoices', 'manage'), invoiceController.updateStatus);
router.get('/:id/edit', requireModuleAccess('invoices', 'manage'), invoiceController.showEdit);
router.post('/:id/edit', requireModuleAccess('invoices', 'manage'), invoiceController.update);
router.post('/:id/delete', requireModuleAccess('invoices', 'manage'), invoiceController.deleteInvoice);
router.post('/:id/payments/manual', requireModuleAccess('invoices', 'manage'), uploadDocument.single('proofDocument'), verifyUpload('document', (req) => `/invoices/${encodeURIComponent(String(req.params.id))}`), invoiceController.recordManualPayment);
router.post('/:id/send-reminder', limiters.outboundMessaging, requireModuleAccess('invoices', 'manage'), invoiceController.sendReminder);
router.post('/:id/etims/retry', requireModuleAccess('invoices', 'manage'), invoiceController.retryEtims);

export default router;
