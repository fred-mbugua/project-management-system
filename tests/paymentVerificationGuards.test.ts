jest.mock('puppeteer-core', () => ({
  __esModule: true,
  default: { launch: jest.fn() },
}));
jest.mock('uuid', () => ({
  v4: () => '00000000-0000-4000-8000-000000000000',
}));

import axios from 'axios';
import { InvoiceModel } from '../src/models/invoice.model';
import { MpesaC2bModel } from '../src/models/mpesaC2b.model';
import PlatformCollectionModel from '../src/models/platformCollection.model';
import PlatformPaymentSettingsModel from '../src/models/platformSettings.model';
import * as mpesaC2b from '../src/services/mpesaC2b.service';
import { PaymentPortalService } from '../src/services/paymentPortal.service';
import { simulatedPaymentsAllowed } from '../src/utils/paymentSimulation';

const unpaidInvoice = {
  id: 'inv-1',
  tenant_id: 'tenant-1',
  invoice_number: 'INV-001',
  status: 'SENT',
  balance_due: '5000',
  total_amount: '5000',
  daraja_environment: 'sandbox',
  daraja_consumer_key: 'ck',
  daraja_consumer_secret: 'cs',
  daraja_passkey: 'pk',
  daraja_shortcode: '174379',
};

function mockRes() {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

describe('payment verification guards', () => {
  const originalEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    // The tenant collects with their own Daraja app and has card payments switched off.
    jest.spyOn(PlatformCollectionModel, 'getTenantGatewayConfig').mockResolvedValue({
      tenantId: 'tenant-1',
      tenantName: 'Tenant',
      tenantSlug: 'tenant',
      cardSource: 'OFF',
      stkSource: 'OWN',
      paystackWebhookToken: null,
      grants: new Set(),
    } as any);
    jest.spyOn(PlatformCollectionModel, 'findByGatewayReference').mockResolvedValue(null);
    jest.spyOn(PlatformPaymentSettingsModel, 'getSettings').mockResolvedValue({} as any);
  });

  test('simulated payments are never allowed in production', () => {
    process.env.NODE_ENV = 'production';
    expect(simulatedPaymentsAllowed()).toBe(false);
    process.env.NODE_ENV = 'development';
    expect(simulatedPaymentsAllowed()).toBe(true);
  });

  test.each(['CARD', 'MPESA_STK'])(
    'public portal refuses to settle an unverified %s payment in production',
    async (method) => {
      process.env.NODE_ENV = 'production';
      jest.spyOn(InvoiceModel, 'findByPublicTokenWithDetails').mockResolvedValue({ ...unpaidInvoice });
      const settle = jest.spyOn(mpesaC2b, 'reconcileInvoicePayment').mockResolvedValue({} as any);

      const out = await PaymentPortalService.confirmPayment('tok', {
        paymentMethod: method,
        transactionRef: 'FAKE123',
      });

      expect(out.statusCode).toBe(400);
      expect(out.payload.success).toBe(false);
      expect(settle).not.toHaveBeenCalled();
    }
  );

  test('public portal offers no card tab when the tenant has no card checkout', async () => {
    jest.spyOn(InvoiceModel, 'findByPublicTokenWithDetails').mockResolvedValue({ ...unpaidInvoice, card_enabled: true });
    jest.spyOn(InvoiceModel, 'findItemsByInvoiceId').mockResolvedValue([]);
    const { PaymentModel } = require('../src/models/payment.model');
    jest.spyOn(PaymentModel, 'findLatestCompletedByInvoice').mockResolvedValue(null);
    jest.spyOn(PaymentModel, 'findCompletedByInvoice').mockResolvedValue([]);

    const data = await PaymentPortalService.getPortalPageData('tok');
    expect(data?.invoice.card_enabled).toBe(false);
  });

  test('a forged STK success callback does not settle when Safaricom does not confirm it', async () => {
    jest.spyOn(MpesaC2bModel, 'findLatestPaymentByCheckoutId').mockResolvedValue({
      id: 'pay-1',
      tenant_id: 'tenant-1',
      invoice_id: 'inv-1',
      status: 'PENDING',
      amount: '5000',
      mpesa_checkout_request_id: 'ws_CO_REAL_ID',
    });
    jest.spyOn(InvoiceModel, 'findByPublicTokenWithDetails').mockResolvedValue({ ...unpaidInvoice });
    jest.spyOn(axios, 'get').mockResolvedValue({ data: { access_token: 'tok' } } as any);
    // Safaricom says the request was cancelled by the user.
    jest.spyOn(axios, 'post').mockResolvedValue({ data: { ResultCode: '1032', ResultDesc: 'Cancelled' } } as any);
    jest.spyOn(MpesaC2bModel, 'markPendingPaymentFailed').mockResolvedValue(undefined as any);

    const req: any = {
      body: {
        Body: {
          stkCallback: {
            CheckoutRequestID: 'ws_CO_REAL_ID',
            ResultCode: 0,
            CallbackMetadata: { Item: [{ Name: 'MpesaReceiptNumber', Value: 'FAKE999' }, { Name: 'Amount', Value: 5000 }] },
          },
        },
      },
    };
    const res = mockRes();
    await mpesaC2b.handleDarajaTenantStkCallback(req, res);

    // The callback body claimed success, but settlement waited on Safaricom's own STK query,
    // which reported a cancellation: the payment is marked failed instead of paid.
    expect((axios.post as jest.Mock).mock.calls[0][0]).toContain('/mpesa/stkpushquery/v1/query');
    expect(MpesaC2bModel.markPendingPaymentFailed).toHaveBeenCalledWith('pay-1', 'Cancelled');
    expect(res.status).toHaveBeenCalledWith(200);
  });
});
