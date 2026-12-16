import { Router } from 'express';
import paymentPortalController from '../controllers/PaymentPortalController';
import { limiters } from '../middleware/rateLimit';

const router = Router();

// Public Payment Portal routes (No session/login required)
router.get('/:token', paymentPortalController.showPortal);
router.get('/:token/invoice', paymentPortalController.downloadInvoice);
router.post('/:token/mpesa-stk', limiters.paymentInitiation, paymentPortalController.initiateMpesaStk);
router.post('/:token/verify-c2b', limiters.paymentInitiation, paymentPortalController.verifyC2bCode);
router.get('/:token/status', paymentPortalController.checkStatus);
router.post('/:token/confirm', limiters.paymentInitiation, paymentPortalController.confirmPayment);
router.post('/:token/card', limiters.paymentInitiation, paymentPortalController.startCardCheckout);
router.get('/:token/card/return', paymentPortalController.cardReturn);
router.get('/:token/receipt', paymentPortalController.downloadReceipt);
router.get('/:token/payments/:paymentId/receipt', paymentPortalController.downloadPaymentReceipt);

export default router;
