// ══════════════════════════════════════════════════════════════════════
// Public Client Payment Portal Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { PaymentPortalService } from '../services/paymentPortal.service';
import { pdfService } from '../services/pdf.service';
import { formatKES, resolveDocumentTaxMeta } from '../utils/taxCalculator';
import { formatCurrency } from '../utils/currencies';
import logger from '../utils/logger';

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
