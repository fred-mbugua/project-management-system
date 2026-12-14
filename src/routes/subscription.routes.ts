// ══════════════════════════════════════════════════════════════════════
// Subscription & Billing Routes
// ══════════════════════════════════════════════════════════════════════

import { Router } from 'express';
import subscriptionController from '../controllers/SubscriptionController';
import { requireAuth } from '../middleware/auth';
import { resolveTenant } from '../middleware/tenant';
import { requireRole } from '../middleware/rbac';
import { UserRole } from '../models/types';
import { limiters } from '../middleware/rateLimit';

const router = Router();

// Apply authentication and tenant resolution to all subscription routes
router.use(requireAuth, resolveTenant);

// Exempted (whitelisted) workspaces never see billing / subscription pages
router.use((req, res, next) => {
  if ((req as any).subscriptionExempt && req.user?.role !== UserRole.SUPER_ADMIN) {
    res.redirect('/dashboard');
    return;
  }
  next();
});

// Tenant Subscription Management Dashboard
router.get(
  '/',
  requireRole(UserRole.SUPER_ADMIN, UserRole.TENANT_OWNER),
  subscriptionController.index
);

// Subscription Renewal Payment Page (Accessible even when subscription is expired)
router.get('/pay', subscriptionController.showPayPage);
router.get('/renew', subscriptionController.showPayPage);

// Payment Initiation & Verification
router.post('/mpesa-stk', limiters.paymentInitiation, subscriptionController.initiateMpesaStk);
router.post('/paypal/create-order', limiters.paymentInitiation, subscriptionController.createPaypalOrder);
router.post('/paypal/capture-order', subscriptionController.capturePaypalOrder);
router.post('/paystack/initialize', limiters.paymentInitiation, subscriptionController.initializePaystackCheckout);
router.post('/paystack/charge-saved', limiters.paymentInitiation, subscriptionController.chargeSavedPaystackCard);
router.get('/paystack/callback', subscriptionController.handlePaystackCallback);
router.post('/verify-payment', subscriptionController.verifyPayment);
router.get('/status/:invoiceId', subscriptionController.checkInvoiceStatus);

// Saved Payment Cards & Auto-Renewal Management (Paystack)
router.post(
  '/cards/add',
  requireRole(UserRole.SUPER_ADMIN, UserRole.TENANT_OWNER),
  subscriptionController.initializeAddCard
);
router.post(
  '/cards/:cardId/default',
  requireRole(UserRole.SUPER_ADMIN, UserRole.TENANT_OWNER),
  subscriptionController.setDefaultCard
);
router.post(
  '/cards/:cardId/delete',
  requireRole(UserRole.SUPER_ADMIN, UserRole.TENANT_OWNER),
  subscriptionController.removeCard
);
router.post(
  '/auto-renew',
  requireRole(UserRole.SUPER_ADMIN, UserRole.TENANT_OWNER),
  subscriptionController.toggleAutoRenew
);

// Change / Upgrade Plan
router.post(
  '/change-plan',
  requireRole(UserRole.SUPER_ADMIN, UserRole.TENANT_OWNER),
  subscriptionController.changePlan
);

// Switch to Pay-Per-Document mode (Invoices & Quotations only)
router.post(
  '/switch-pay-per-doc',
  requireRole(UserRole.SUPER_ADMIN, UserRole.TENANT_OWNER),
  subscriptionController.switchToPayPerDoc
);

// Cancel Subscription
router.post(
  '/cancel',
  requireRole(UserRole.SUPER_ADMIN, UserRole.TENANT_OWNER),
  subscriptionController.cancelSubscription
);

export default router;
