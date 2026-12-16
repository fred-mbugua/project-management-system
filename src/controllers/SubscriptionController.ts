// ══════════════════════════════════════════════════════════════════════
// Subscription Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { SubscriptionService, PayPalClientAuthError } from '../services/subscription.service';
import PaystackBillingService, { formatCardLabel } from '../services/paystackBilling.service';
import { TenantCardModel } from '../models/tenantCard.model';
import { SubscriptionModel } from '../models/subscription.model';
import ActionLogService from '../services/actionLog.service';
import { AuditAction } from '../models/types';
import logger from '../utils/logger';
import { formatKES } from '../utils/taxCalculator';
import { simulatedPaymentsAllowed } from '../utils/paymentSimulation';

const subLogger = logger.child('SubscriptionController');

export class SubscriptionController {
  private service = new SubscriptionService();

  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        req.flash('error', 'Organization context required.');
        res.redirect('/auth/login');
        return;
      }

      const data = await this.service.getSubscriptionDashboard(tenantId);
      if (!data) {
        req.flash('error', 'Organization not found.');
        res.redirect('/auth/login');
        return;
      }

      res.render('pages/subscription/index', {
        title: 'Subscription & billing',
        ...data,
        formatKES,
      });
    } catch (error) {
      subLogger.error('Failed to load tenant subscription dashboard', { error: String(error) });
      next(error);
    }
  };

  showPayPage = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        req.flash('error', 'Organization context required.');
        res.redirect('/auth/login');
        return;
      }

      const data = await this.service.preparePayPageData(tenantId, req.query.planId as string | undefined);
      if (!data) {
        req.flash('error', 'Organization not found.');
        res.redirect('/auth/login');
        return;
      }

      res.render('pages/subscription/pay', {
        title: 'Renew workspace subscription',
        ...data,
        fromCreate: req.query.from === 'create',
        allowSimulatedPayments: simulatedPaymentsAllowed(),
        formatKES,
      });
    } catch (error) {
      subLogger.error('Failed to render subscription pay page', { error: String(error) });
      next(error);
    }
  };

  initiateMpesaStk = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.status(401).json({ success: false, message: 'Authentication required' });
        return;
      }

      const { invoiceId, phoneNumber } = req.body || {};
      const outcome = await this.service.initiateMpesaStk(tenantId, invoiceId, phoneNumber);
      res.status(outcome.statusCode).json(outcome.payload);
    } catch (error: any) {
      subLogger.error('Failed to initiate M-Pesa STK push', { error: error.message });
      res.status(500).json({ success: false, message: 'Failed to initiate M-Pesa prompt. Please try again.' });
    }
  };

  createPaypalOrder = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.status(401).json({ success: false, message: 'Authentication required' });
        return;
      }

      const outcome = await this.service.createPaypalOrder(tenantId, req.body?.invoiceId);
      res.status(outcome.statusCode).json(outcome.payload);
    } catch (error: any) {
      if (error instanceof PayPalClientAuthError) {
        res.status(503).json({
          success: false,
          code: 'PAYPAL_AUTH_ERROR',
          message: error.message,
        });
        return;
      }
      subLogger.error('Failed to create PayPal order', {
        status: error.response?.status,
        error: error.response?.data || error.message,
      });
      res.status(502).json({
        success: false,
        message: 'Failed to initialize PayPal order. Please try again or use M-Pesa.',
      });
    }
  };

  capturePaypalOrder = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.status(401).json({ success: false, message: 'Authentication required' });
        return;
      }

      const outcome = await this.service.capturePaypalOrder(
        tenantId,
        req.body?.invoiceId,
        req.body?.orderId
      );
      if ('flashSuccess' in outcome && outcome.flashSuccess) {
        req.flash('success', outcome.flashSuccess);
      }
      res.status(outcome.statusCode).json(outcome.payload);
    } catch (error: any) {
      if (error instanceof PayPalClientAuthError) {
        res.status(503).json({
          success: false,
          code: 'PAYPAL_AUTH_ERROR',
          message: error.message,
        });
        return;
      }
      subLogger.error('Failed to capture PayPal payment', {
        status: error.response?.status,
        error: error.response?.data || error.message,
      });
      res.status(502).json({
        success: false,
        message: 'Failed to capture PayPal payment. Please contact support if funds were deducted.',
      });
    }
  };

  verifyPayment = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.status(401).json({ success: false, message: 'Authentication required' });
        return;
      }

      const outcome = await this.service.verifyPayment(tenantId, req.body || {});
      if (outcome.flashSuccess) {
        req.flash('success', outcome.flashSuccess);
      }
      res.status(outcome.statusCode).json(outcome.payload);
    } catch (error: any) {
      subLogger.error('Payment verification failed', { error: error.message });
      res.status(500).json({ success: false, message: 'Payment processing failed. Please try again.' });
    }
  };

  checkInvoiceStatus = async (req: Request, res: Response): Promise<void> => {
    try {
      const outcome = await this.service.checkInvoiceStatus(
        String(req.params.invoiceId),
        String(req.tenantId || '')
      );
      res.status(outcome.statusCode).json(outcome.payload);
    } catch {
      res.status(500).json({ success: false, message: 'Status check failed' });
    }
  };

  initializePaystackCheckout = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.status(401).json({ success: false, message: 'Authentication required' });
        return;
      }

      const { invoiceId, saveCard, setAsDefault } = req.body || {};
      if (!invoiceId || typeof invoiceId !== 'string') {
        res.status(400).json({ success: false, message: 'Invoice ID is required.' });
        return;
      }

      const outcome = await PaystackBillingService.initializeSubscriptionCheckout({
        tenantId,
        invoiceId,
        saveCard: saveCard !== false && saveCard !== 'false',
        setAsDefault: setAsDefault !== false && setAsDefault !== 'false',
      });
      res.status(outcome.statusCode).json(outcome.payload);
    } catch (error: any) {
      subLogger.error('Failed to initialize Paystack checkout', { error: error?.message });
      res.status(500).json({ success: false, message: 'Could not start Paystack card checkout.' });
    }
  };

  chargeSavedPaystackCard = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.status(401).json({ success: false, message: 'Authentication required' });
        return;
      }

      const { invoiceId, cardId } = req.body || {};
      if (!invoiceId || typeof invoiceId !== 'string') {
        res.status(400).json({ success: false, message: 'Invoice ID is required.' });
        return;
      }

      const outcome = await PaystackBillingService.chargeSavedCard({
        tenantId,
        invoiceId,
        cardId: typeof cardId === 'string' && cardId.trim() ? cardId.trim() : null,
        chargeType: 'SAVED_CARD_MANUAL',
      });

      if (outcome.success) {
        req.flash('success', outcome.message);
        await ActionLogService.record(req, {
          action: AuditAction.PAYMENT,
          entityType: 'SUBSCRIPTION',
          entityId: invoiceId,
          description: outcome.message,
          metadata: {
            reference: outcome.reference,
            cardId: outcome.card?.id,
            last4: outcome.card?.last4,
          },
        });
      }

      res.status(outcome.statusCode).json({
        success: outcome.success,
        message: outcome.message,
        errorMessage: outcome.errorMessage,
        gatewayResponse: outcome.gatewayResponse,
        reference: outcome.reference,
        redirectUrl: outcome.redirectUrl,
      });
    } catch (error: any) {
      subLogger.error('Failed to charge saved Paystack card', { error: error?.message });
      res.status(500).json({
        success: false,
        message: 'Could not process saved card payment. Please try again.',
        errorMessage: 'Could not process saved card payment. Please try again.',
      });
    }
  };

  handlePaystackCallback = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.redirect('/auth/login');
        return;
      }

      const ref = String(req.query.reference || req.query.trxref || '').trim();
      if (!ref) {
        req.flash('error', 'Paystack payment was cancelled or returned without a reference.');
        res.redirect('/subscription/pay');
        return;
      }

      const result = await PaystackBillingService.verifyAndProcessTransaction(ref, tenantId);
      if (result.success) {
        req.flash('success', result.message);
      } else {
        req.flash('error', result.message);
      }
      res.redirect(result.redirectUrl);
    } catch (error: any) {
      subLogger.error('Paystack callback processing error', { error: error?.message });
      req.flash('error', 'Could not verify your Paystack card transaction. Please try again.');
      res.redirect('/subscription/pay');
    }
  };

  initializeAddCard = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.status(401).json({ success: false, message: 'Authentication required' });
        return;
      }

      const setAsDefault = req.body?.setAsDefault !== false && req.body?.setAsDefault !== 'false';
      const outcome = await PaystackBillingService.initializeAddCardCheckout({
        tenantId,
        tenantEmail: req.tenant?.email || null,
        setAsDefault,
      });
      res.status(outcome.statusCode).json(outcome.payload);
    } catch (error: any) {
      subLogger.error('Failed to initialize Paystack add-card checkout', { error: error?.message });
      res.status(500).json({ success: false, message: 'Could not start card verification.' });
    }
  };

  setDefaultCard = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      const cardId = String(req.params.cardId || '').trim();
      if (!tenantId || !cardId) {
        req.flash('error', 'Invalid card selection.');
        res.redirect('/subscription');
        return;
      }

      const updated = await TenantCardModel.setDefaultCardTx(cardId, tenantId);
      if (!updated) {
        if (req.xhr || req.headers.accept?.includes('application/json')) {
          res.status(404).json({ success: false, message: 'Saved card not found.' });
          return;
        }
        req.flash('error', 'Saved card not found.');
        res.redirect('/subscription');
        return;
      }

      const label = formatCardLabel(updated.cardBrand, updated.last4);
      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'PAYMENT_CARD',
        entityId: updated.id,
        description: `Set ${label} as the default billing card`,
      });

      if (req.xhr || req.headers.accept?.includes('application/json')) {
        res.json({ success: true, message: `${label} is now your default billing card.` });
        return;
      }
      req.flash('success', `${label} is now your default billing card for automated renewals.`);
      res.redirect('/subscription#saved-cards');
    } catch (error: any) {
      subLogger.error('Failed to set default saved card', { error: error?.message });
      req.flash('error', 'Could not update default card.');
      res.redirect('/subscription');
    }
  };

  removeCard = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      const cardId = String(req.params.cardId || '').trim();
      if (!tenantId || !cardId) {
        req.flash('error', 'Invalid card selection.');
        res.redirect('/subscription');
        return;
      }

      const removed = await TenantCardModel.removeCardTx(cardId, tenantId);
      if (!removed) {
        if (req.xhr || req.headers.accept?.includes('application/json')) {
          res.status(404).json({ success: false, message: 'Saved card not found.' });
          return;
        }
        req.flash('error', 'Saved card not found.');
        res.redirect('/subscription');
        return;
      }

      const label = formatCardLabel(removed.cardBrand, removed.last4);
      await ActionLogService.record(req, {
        action: AuditAction.DELETE,
        entityType: 'PAYMENT_CARD',
        entityId: removed.id,
        description: `Removed saved payment card ${label}`,
      });

      if (req.xhr || req.headers.accept?.includes('application/json')) {
        res.json({ success: true, message: `Removed ${label}.` });
        return;
      }
      req.flash('success', `Removed ${label} from your workspace.`);
      res.redirect('/subscription#saved-cards');
    } catch (error: any) {
      subLogger.error('Failed to remove saved card', { error: error?.message });
      req.flash('error', 'Could not remove saved card.');
      res.redirect('/subscription');
    }
  };

  toggleAutoRenew = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.redirect('/auth/login');
        return;
      }

      const enabled =
        req.body?.autoRenew === 'true' ||
        req.body?.autoRenew === '1' ||
        req.body?.autoRenew === 'on' ||
        req.body?.autoRenew === true;

      await SubscriptionModel.setAutoRenew(tenantId, enabled);
      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'SUBSCRIPTION',
        entityId: tenantId,
        description: `${enabled ? 'Enabled' : 'Disabled'} automated subscription card renewals`,
      });

      req.flash(
        'success',
        enabled
          ? 'Automated card renewal enabled. Your default saved card will be billed automatically at renewal.'
          : 'Automated card renewal paused. You can still renew manually anytime.'
      );
      res.redirect('/subscription#saved-cards');
    } catch (error: any) {
      subLogger.error('Failed to toggle auto-renew', { error: error?.message });
      req.flash('error', 'Could not update auto-renewal preference.');
      res.redirect('/subscription');
    }
  };

  changePlan = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      const { planId } = req.body || {};

      if (!tenantId || !planId) {
        req.flash('error', 'Plan selection is required.');
        res.redirect('/subscription');
        return;
      }

      const check = await this.service.validatePlanChange(planId);
      if (!check.valid) {
        req.flash('error', check.error || 'Selected subscription plan is not available.');
        res.redirect('/subscription');
        return;
      }

      res.redirect(`/subscription/pay?planId=${planId}`);
    } catch (error) {
      subLogger.error('Failed to change subscription plan', { error: String(error) });
      next(error);
    }
  };

  switchToPayPerDoc = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.redirect('/auth/login');
        return;
      }

      const result = await this.service.switchToPayPerDoc(tenantId);
      if (!result.success) {
        req.flash('error', result.error || 'Unable to switch billing mode.');
        res.redirect('/subscription');
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'SUBSCRIPTION',
        entityId: tenantId,
        description: 'Switched workspace to Pay-Per-Document mode (Invoices & Quotations only)',
      });

      req.flash(
        'success',
        `Workspace switched to Pay-Per-Document mode. Pay KES ${result.payPerInvoicePrice} per invoice or KES ${result.payPerQuotationPrice} per quotation when ready to download.`
      );
      res.redirect('/invoices/new');
    } catch (error) {
      subLogger.error('Failed to switch to Pay-Per-Document mode', { error: String(error) });
      next(error);
    }
  };

  cancelSubscription = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        req.flash('error', 'Organization context required.');
        res.redirect('/auth/login');
        return;
      }

      const outcome = await this.service.cancelSubscription(
        tenantId,
        req.user?.id,
        req.user?.firstName || 'Owner'
      );

      if (outcome.status === 'NOT_FOUND') {
        req.flash('error', 'Organization not found.');
        res.redirect('/subscription');
        return;
      }
      if (outcome.status === 'EXEMPT') {
        req.flash('info', 'Your organization is whitelisted from subscription fees and does not need cancellation.');
        res.redirect('/subscription');
        return;
      }

      req.flash(
        'warning',
        'Your subscription has been cancelled. Creating new transactions (invoices, quotations, expenses) and printing or downloading documents is restricted until you renew your subscription.'
      );
      res.redirect('/subscription');
    } catch (error) {
      subLogger.error('Failed to cancel subscription', { error: String(error) });
      req.flash(
        'error',
        'Failed to cancel subscription: ' + (error instanceof Error ? error.message : String(error))
      );
      res.redirect('/subscription');
    }
  };
}

export const subscriptionController = new SubscriptionController();
export default subscriptionController;
