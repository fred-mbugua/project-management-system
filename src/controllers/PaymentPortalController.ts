// ══════════════════════════════════════════════════════════════════════
// Public Client Payment Portal Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { PaymentPortalService } from '../services/paymentPortal.service';
import { pdfService } from '../services/pdf.service';
import { formatKES, resolveDocumentTaxMeta } from '../utils/taxCalculator';
import { formatCurrency } from '../utils/currencies';
import logger from '../utils/logger';
import { simulatedPaymentsAllowed } from '../utils/paymentSimulation';
import { startInvoiceCardCheckout, completeInvoiceCardPayment } from '../services/tenantGateway.service';
import { InvoiceModel } from '../models/invoice.model';

function cardNotice(state: unknown, msg: unknown): { type: 'success' | 'error' | 'info'; text: string } | null {
  switch (String(state || '')) {
    case 'paid':
      return { type: 'success', text: 'Card payment received. Thank you!' };
    case 'failed':
      return { type: 'error', text: 'The card payment did not go through. You have not been charged; please try again or use another option.' };
    case 'pending':
      return { type: 'info', text: 'We are confirming your card payment. This page will show it as paid once confirmed.' };
    case 'error': {
      const text = typeof msg === 'string' && msg.length <= 200 ? msg : 'Card checkout could not start. Please try again.';
      return { type: 'error', text };
    }
    default:
      return null;
  }
}

const portalLogger = logger.child('PaymentPortalController');

export class PaymentPortalController {
  showPortal = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await PaymentPortalService.getPortalPageData(String(req.params.token));
      if (!data) {
        res.status(404).render('pages/errors/error', {
          layout: 'layouts/auth',
          title: 'Invoice unavailable',
          errorCode: 404,
          errorMessage: 'This invoice payment link is not yet published or has expired.',
          appName: 'Payment Portal',
        });
        return;
      }

      res.render('pages/portal/pay', {
        layout: false,
        title: `Pay invoice ${data.invoice.invoice_number} | ${data.invoice.tenant_name}`,
        invoice: data.invoice,
        items: data.items,
        latestPayment: data.latestPayment,
        completedPayments: data.completedPayments,
        c2bEnabled: data.c2bEnabled,
        c2bShortcode: data.c2bShortcode,
        allowSimulatedPayments: simulatedPaymentsAllowed(),
        portalChannels: data.portalChannels,
        cardNotice: cardNotice(req.query.card, req.query.msg),
        taxMeta: resolveDocumentTaxMeta(data.invoice),
        formatKES,
        formatCurrency,
      });
    } catch (error) {
      portalLogger.error('Failed to load public payment portal', { error: String(error) });
      next(error);
    }
  };

  initiateMpesaStk = async (req: Request, res: Response): Promise<void> => {
    try {
      const outcome = await PaymentPortalService.initiateMpesaStk(String(req.params.token), req.body || {});
      res.status(outcome.statusCode).json(outcome.payload);
    } catch (err: any) {
      portalLogger.error('M-Pesa STK push error', { error: err?.message });
      res.status(500).json({ success: false, message: 'Could not send M-Pesa STK Push. Please try again.' });
    }
  };

  verifyC2bCode = async (req: Request, res: Response): Promise<void> => {
    try {
      const code = String(req.body?.mpesaCode || req.body?.transactionRef || '').trim();
      const outcome = await PaymentPortalService.verifyC2bCode(String(req.params.token), code);
      res.status(outcome.statusCode).json(outcome.payload);
    } catch (err: any) {
      portalLogger.error('verifyC2bCode error', { error: err?.message });
      res.status(500).json({ success: false, message: 'Could not verify M-Pesa confirmation code.' });
    }
  };

  checkStatus = async (req: Request, res: Response): Promise<void> => {
    try {
      const outcome = await PaymentPortalService.checkPaymentStatus(String(req.params.token));
      res.status(outcome.statusCode).json(outcome.payload);
    } catch {
      res.status(500).json({ success: false, message: 'Status check failed' });
    }
  };

  /** POST /pay/:token/card: send the client to the gateway's hosted card checkout. */
  startCardCheckout = async (req: Request, res: Response): Promise<void> => {
    const token = String(req.params.token || '');
    const back = `/pay/${encodeURIComponent(token)}`;
    try {
      const out = await startInvoiceCardCheckout(token);
      if (out.ok) {
        res.redirect(303, out.redirectUrl);
        return;
      }
      res.redirect(303, `${back}?card=error&msg=${encodeURIComponent(out.message)}`);
    } catch (err: any) {
      portalLogger.error('Card checkout start error', { error: err?.message });
      res.redirect(303, `${back}?card=error`);
    }
  };

  /** GET /pay/:token/card/return?reference=: Paystack sends the client back here. */
  cardReturn = async (req: Request, res: Response): Promise<void> => {
    const token = String(req.params.token || '');
    const back = `/pay/${encodeURIComponent(token)}`;
    try {
      const reference = String(req.query.reference || req.query.trxref || '');
      const result = await completeInvoiceCardPayment(reference);
      const invoice = result.invoiceId ? await InvoiceModel.findByPublicTokenWithDetails(token) : null;
      const matches = Boolean(invoice && invoice.id === result.invoiceId);
      const state = !matches ? 'pending' : result.outcome === 'PAID' ? 'paid' : result.outcome === 'FAILED' ? 'failed' : 'pending';
      res.redirect(303, `${back}?card=${state}`);
    } catch (err: any) {
      portalLogger.error('Card return error', { error: err?.message });
      res.redirect(303, `${back}?card=pending`);
    }
  };

  confirmPayment = async (req: Request, res: Response): Promise<void> => {
    try {
      const outcome = await PaymentPortalService.confirmPayment(String(req.params.token), req.body || {});
      res.status(outcome.statusCode).json(outcome.payload);
    } catch (err: any) {
      portalLogger.error('Confirm payment error', { error: err?.message });
      res.status(500).json({ success: false, message: 'Could not record payment.' });
    }
  };

  downloadInvoice = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = String(req.params.token || '').trim();
      const result = await PaymentPortalService.buildPublicInvoicePdf(token);
      if (!result) {
        res.status(404).send('Invoice not found');
        return;
      }

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Length', result.pdfBuffer.length);
      res.end(result.pdfBuffer);
    } catch (error) {
      portalLogger.error('Failed to download public invoice PDF', { error: String(error) });
      next(error);
    }
  };

  downloadReceipt = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const outcome = await PaymentPortalService.buildReceiptPayload(String(req.params.token));
      if (outcome.status === 'NOT_FOUND') {
        res.status(404).send('Invoice not found');
        return;
      }
      if (outcome.status === 'NO_PAYMENT') {
        res.status(400).send('No completed payment found for this invoice.');
        return;
      }

      await pdfService.generateReceiptPdf(outcome.payload, res);
    } catch (error) {
      portalLogger.error('Failed to download receipt', { error: String(error) });
      next(error);
    }
  };

  downloadPaymentReceipt = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = String(req.params.token);
      const paymentId = String(req.params.paymentId);
      const outcome = await PaymentPortalService.buildReceiptPayload(token, paymentId);
      if (outcome.status === 'NOT_FOUND') {
        res.status(404).send('Invoice not found');
        return;
      }
      if (outcome.status === 'NO_PAYMENT') {
        res.status(404).send('Completed payment receipt not found for this invoice.');
        return;
      }

      await pdfService.generateReceiptPdf(outcome.payload, res);
    } catch (error) {
      portalLogger.error('Failed to download payment receipt', { error: String(error) });
      next(error);
    }
  };
}

export default new PaymentPortalController();
