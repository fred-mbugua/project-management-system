import { Router } from 'express';
import paymentPortalController from '../controllers/PaymentPortalController';

const router = Router();

// Public Payment Portal routes (No session/login required)
router.get('/:token', paymentPortalController.showPortal);
router.get('/:token/invoice', paymentPortalController.downloadInvoice);
router.post('/:token/mpesa-stk', paymentPortalController.initiateMpesaStk);
router.post('/:token/verify-c2b', paymentPortalController.verifyC2bCode);
router.get('/:token/status', paymentPortalController.checkStatus);
router.post('/:token/confirm', paymentPortalController.confirmPayment);
router.get('/:token/receipt', paymentPortalController.downloadReceipt);
router.get('/:token/payments/:paymentId/receipt', paymentPortalController.downloadPaymentReceipt);

export default router;
