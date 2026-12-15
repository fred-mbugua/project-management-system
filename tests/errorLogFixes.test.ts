import fs from 'fs';
import path from 'path';

jest.mock('uuid', () => ({
  v4: () => '12345678-1234-4123-8123-123456789012',
}));

jest.mock('puppeteer-core', () => ({
  __esModule: true,
  default: {},
}));

const mockLoggerInstance = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  fatal: jest.fn(),
  child: jest.fn(),
};
mockLoggerInstance.child.mockReturnValue(mockLoggerInstance);

jest.mock('../src/utils/logger', () => ({
  __esModule: true,
  logger: mockLoggerInstance,
  default: mockLoggerInstance,
}));

const mockSendMail = jest.fn();
jest.mock('nodemailer', () => ({
  __esModule: true,
  default: {
    createTransport: jest.fn(() => ({
      sendMail: mockSendMail,
    })),
  },
}));

const mockPoolQuery = jest.fn();
const mockPoolConnect = jest.fn();
const mockPoolOn = jest.fn();

jest.mock('pg', () => ({
  Pool: jest.fn(() => ({
    query: mockPoolQuery,
    connect: mockPoolConnect,
    on: mockPoolOn,
  })),
}));

jest.mock('axios', () => ({
  __esModule: true,
  default: {
    post: jest.fn(),
    get: jest.fn(),
  },
}));

import axios from 'axios';
import nodemailer from 'nodemailer';
import {
  query,
  withTransaction,
  isPreExecutionConnectionError,
  isReadOnlyQuery,
  isRetryableQueryError,
} from '../src/config/database';
import { EmailService, isTransientEmailError } from '../src/services/email.service';
import PlatformPaymentSettingsModel, {
  isPlaceholderCredential,
  normalizePaypalEnvironment,
} from '../src/models/platformSettings.model';
import { SubscriptionController } from '../src/controllers/SubscriptionController';
import maintenanceController from '../src/controllers/MaintenanceController';
import { MaintenanceFrequency, TaxType, UserRole } from '../src/models/types';

const mockedAxiosPost = axios.post as jest.MockedFunction<typeof axios.post>;

function createMockReqRes(overrides: Record<string, any> = {}) {
  const flashCalls: Array<{ type: string; msg: string }> = [];
  const req: any = {
    params: {},
    body: {},
    query: {},
    headers: {},
    xhr: false,
    tenantId: 'tenant-1',
    user: {
      id: 'user-1',
      tenantId: 'tenant-1',
      role: UserRole.TENANT_OWNER,
      projectScope: 'ALL',
      permissions: { maintenance: 'manage' },
    },
    flash: (type: string, msg: string) => {
      flashCalls.push({ type, msg });
    },
    ...overrides,
  };

  const res: any = {
    statusCode: 200,
    redirectedTo: null as string | null,
    jsonBody: null as any,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    redirect(url: string) {
      this.redirectedTo = url;
    },
    json(body: any) {
      this.jsonBody = body;
    },
  };

  const next = jest.fn();
  return { req, res, next, flashCalls };
}

describe('1. Maintenance Frequency CUSTOM Enum & MaintenanceController.create', () => {
  beforeEach(() => {
    mockPoolQuery.mockReset();
    jest.clearAllMocks();
  });

  test('schema.sql, prisma/schema.prisma, and migrate_recurring_and_payments.ts include CUSTOM frequency', () => {
    const schemaSql = fs.readFileSync(path.resolve(process.cwd(), 'src/models/schema.sql'), 'utf8');
    const prismaSchema = fs.readFileSync(path.resolve(process.cwd(), 'prisma/schema.prisma'), 'utf8');
    const migrationTs = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scripts/migrate_recurring_and_payments.ts'),
      'utf8'
    );

    expect(schemaSql).toContain("ALTER TYPE maintenance_frequency ADD VALUE IF NOT EXISTS 'CUSTOM'");
    expect(migrationTs).toContain("ALTER TYPE maintenance_frequency ADD VALUE IF NOT EXISTS 'CUSTOM'");
    expect(prismaSchema).toMatch(/enum MaintenanceFrequency[\s\S]*CUSTOM/);
  });

  test('create accepts CUSTOM frequency with valid intervalMonths and inserts into maintenance_schedules', async () => {
    mockPoolQuery
      // client ownership check
      .mockResolvedValueOnce({ rows: [{ id: 'client-1' }], rowCount: 1 })
      // project ownership check
      .mockResolvedValueOnce({ rows: [{ id: 'proj-1' }], rowCount: 1 })
      // INSERT INTO maintenance_schedules
      .mockResolvedValueOnce({ rows: [{ id: 'sched-custom-1' }], rowCount: 1 });

    const { req, res, next, flashCalls } = createMockReqRes({
      body: {
        title: 'Bi-Monthly Server Retainer',
        clientId: 'client-1',
        projectId: 'proj-1',
        frequency: 'CUSTOM',
        intervalMonths: '2',
        chargeAmount: '15000',
        taxRate: '16',
        startDate: '2027-01-15',
        nextDueDate: '2027-01-15',
        autoSendEmail: 'on',
      },
    });

    await maintenanceController.create(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.redirectedTo).toBe('/maintenance');
    expect(flashCalls.some((f) => f.type === 'success')).toBe(true);

    const insertCall = mockPoolQuery.mock.calls[2];
    expect(insertCall[0]).toContain('INSERT INTO maintenance_schedules');
    expect(insertCall[1][4]).toBe(MaintenanceFrequency.CUSTOM);
    expect(insertCall[1][5]).toBe(2);
    expect(insertCall[1][6]).toBe(15000);
    expect(insertCall[1][7]).toBe(TaxType.VAT_16);
    expect(insertCall[1][8]).toBe(16);
  });

  test('create rejects invalid frequency, invalid custom interval, and cross-tenant client without 500 error', async () => {
    // Invalid frequency
    mockPoolQuery.mockResolvedValueOnce({ rows: [{ id: 'client-1' }], rowCount: 1 });
    const badFreq = createMockReqRes({
      body: {
        title: 'Test',
        clientId: 'client-1',
        frequency: 'EVERY_DAY',
        chargeAmount: '1000',
        startDate: '2027-01-01',
      },
    });
    await maintenanceController.create(badFreq.req, badFreq.res, badFreq.next);
    expect(badFreq.next).not.toHaveBeenCalled();
    expect(badFreq.flashCalls[0].type).toBe('error');
    expect(badFreq.flashCalls[0].msg).toContain('Invalid billing cadence');

    // Invalid custom interval
    mockPoolQuery.mockResolvedValueOnce({ rows: [{ id: 'client-1' }], rowCount: 1 });
    const badInterval = createMockReqRes({
      body: {
        title: 'Test',
        clientId: 'client-1',
        frequency: 'CUSTOM',
        intervalMonths: '0',
        chargeAmount: '1000',
        startDate: '2027-01-01',
      },
    });
    await maintenanceController.create(badInterval.req, badInterval.res, badInterval.next);
    expect(badInterval.next).not.toHaveBeenCalled();
    expect(badInterval.flashCalls[0].type).toBe('error');
    expect(badInterval.flashCalls[0].msg).toContain('Custom interval months');

    // Cross-tenant client rejected
    mockPoolQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const crossTenant = createMockReqRes({
      body: {
        title: 'Test',
        clientId: 'foreign-client',
        frequency: 'MONTHLY',
        chargeAmount: '1000',
        startDate: '2027-01-01',
      },
    });
    await maintenanceController.create(crossTenant.req, crossTenant.res, crossTenant.next);
    expect(crossTenant.next).not.toHaveBeenCalled();
    expect(crossTenant.flashCalls[0].type).toBe('error');
    expect(crossTenant.flashCalls[0].msg).toContain('does not belong');
  });
});

describe('2. EmailService Timeout Resilience, Retries, Header Formatting & Templates', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    mockSendMail.mockReset();
    jest.clearAllMocks();
    process.env.SMTP_HOST = 'smtp.gmail.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_USER = 'sender@example.com';
    process.env.SMTP_PASS = 'app-password-value';
    process.env.SMTP_FROM = 'PM & ERP SaaS <sender@example.com>';
    process.env.APP_NAME = 'PM & ERP SaaS';
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  test('isTransientEmailError distinguishes transient timeouts from permanent auth errors', () => {
    expect(isTransientEmailError(new Error('Timeout'))).toBe(true);
    expect(isTransientEmailError({ code: 'ETIMEDOUT', message: 'Connection timed out' })).toBe(true);
    expect(isTransientEmailError({ responseCode: 421, message: 'Service temporarily unavailable' })).toBe(true);
    expect(isTransientEmailError({ code: 'EAUTH', responseCode: 535, message: 'Invalid login' })).toBe(false);
  });

  test('configures realistic SMTP timeouts (>=15s) and TLS 1.2+, sanitizes From header, and retries transient Timeout', async () => {
    const service = new EmailService({ maxRetries: 2, retryBaseDelayMs: 5 });

    const transportConfig = (nodemailer.createTransport as jest.Mock).mock.calls[0][0];
    expect(transportConfig.connectionTimeout).toBeGreaterThanOrEqual(15000);
    expect(transportConfig.greetingTimeout).toBeGreaterThanOrEqual(15000);
    expect(transportConfig.socketTimeout).toBeGreaterThanOrEqual(30000);
    expect(transportConfig.tls.minVersion).toBe('TLSv1.2');

    mockSendMail
      .mockRejectedValueOnce(new Error('Timeout'))
      .mockResolvedValueOnce({ messageId: '<ok@example.com>' });

    const sent = await service.sendEmail({
      stream: 'TEST',
      to: 'client@example.com\r\nBcc: evil@example.com',
      subject: 'Test Reminder',
      html: '<p>Hello</p>',
    });

    expect(sent).toBe(true);
    expect(mockSendMail).toHaveBeenCalledTimes(2);
    const mailPayload = mockSendMail.mock.calls[0][0];
    // Must extract email cleanly without double angle brackets
    expect(mailPayload.from).toBe('"PM & ERP SaaS" <sender@example.com>');
    expect(mailPayload.replyTo).toBe('sender@example.com');
    expect(mailPayload.to).not.toContain('\r');
    expect(mailPayload.to).not.toContain('\n');
  });

  test('does not retry permanent SMTP authentication errors', async () => {
    const service = new EmailService({ maxRetries: 2, retryBaseDelayMs: 5 });
    mockSendMail.mockRejectedValueOnce(Object.assign(new Error('Invalid login'), { code: 'EAUTH', responseCode: 535 }));

    const sent = await service.sendEmail({
      stream: 'TEST',
      to: 'client@example.com',
      subject: 'Test',
      html: '<p>Hi</p>',
    });

    expect(sent).toBe(false);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  test('generateSubscriptionReminderEmailHtml renders without raw EJS tags and escapes XSS', () => {
    const service = new EmailService({ maxRetries: 0, retryBaseDelayMs: 1 });
    const html = service.generateSubscriptionReminderEmailHtml({
      tenantName: 'Acme <script>alert(1)</script>',
      recipientName: 'Owner',
      planName: 'Pro',
      daysRemaining: 2,
      expiryDateFormatted: 'Dec 10, 2026',
      amountFormatted: 'KES 5,000',
      paymentUrl: 'https://example.com/pay?x="><script>',
      paymentInstructions: 'Paybill 123456',
    });

    expect(html).not.toContain('<%');
    expect(html).not.toContain('%>');
    expect(html).toContain('Paybill 123456');
    expect(html).not.toContain('<script>alert(1)</script>');
  });
});

describe('3. PayPal Environment Pairing & invalid_client Handling', () => {
  beforeEach(() => {
    mockPoolQuery.mockReset();
    mockedAxiosPost.mockReset();
    jest.clearAllMocks();
  });

  test('isPlaceholderCredential and normalizePaypalEnvironment work accurately', () => {
    expect(isPlaceholderCredential('your_paypal_client_id_here')).toBe(true);
    expect(isPlaceholderCredential('   ')).toBe(true);
    expect(isPlaceholderCredential('AaT00eSklmRealClientId')).toBe(false);
    expect(normalizePaypalEnvironment('PRODUCTION ')).toBe('production');
    expect(normalizePaypalEnvironment('sandbox')).toBe('sandbox');
  });

  test('PlatformPaymentSettingsModel keeps DB credentials and environment paired and trims whitespace', async () => {
    mockPoolQuery.mockResolvedValueOnce({
      rows: [
        {
          id: 'default',
          paypal_enabled: true,
          paypal_environment: 'production',
          paypal_business_email: ' merchant@example.com ',
          paypal_client_id: '  LiveClientId123456  ',
          paypal_client_secret: '  LiveSecret123456  ',
          paypal_currency: ' usd ',
          paypal_exchange_rate: '130.50',
        },
      ],
      rowCount: 1,
    });

    const settings = await PlatformPaymentSettingsModel.getSettings();
    expect(settings.paypalEnvironment).toBe('production');
    expect(settings.paypalClientId).toBe('LiveClientId123456');
    expect(settings.paypalClientSecret).toBe('LiveSecret123456');
    expect(settings.paypalCurrency).toBe('USD');
    expect(settings.paypalExchangeRate).toBe(130.5);
  });

  test('createPaypalOrder handles 401 invalid_client cleanly with 503 and no secret leakage', async () => {
    const controller = new SubscriptionController();
    mockPoolQuery
      // Invoice lookup
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'inv-1',
            invoice_number: 'SUB-INV-2026-100001',
            status: 'UNPAID',
            total_amount: '5200.00',
            plan_name: 'Professional',
            tenant_name: 'Acme',
          },
        ],
        rowCount: 1,
      })
      // PlatformPaymentSettingsModel.getSettings()
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'default',
            paypal_enabled: true,
            paypal_environment: 'sandbox',
            paypal_client_id: 'LiveClientIdSentToSandbox',
            paypal_client_secret: 'SuperSecretValueNeverLogMe',
            paypal_currency: 'USD',
            paypal_exchange_rate: '130.00',
          },
        ],
        rowCount: 1,
      });

    mockedAxiosPost.mockRejectedValueOnce({
      response: {
        status: 401,
        data: { error: 'invalid_client', error_description: 'Client Authentication failed' },
      },
    });

    const { req, res } = createMockReqRes({ body: { invoiceId: 'inv-1' } });
    await controller.createPaypalOrder(req, res);

    expect(res.statusCode).toBe(503);
    expect(res.jsonBody.success).toBe(false);
    expect(res.jsonBody.code).toBe('PAYPAL_AUTH_ERROR');
    expect(JSON.stringify(res.jsonBody)).not.toContain('SuperSecretValueNeverLogMe');

    const errorLogPayload = JSON.stringify(mockLoggerInstance.error.mock.calls);
    expect(errorLogPayload).not.toContain('SuperSecretValueNeverLogMe');
  });

  test('createPaypalOrder caches OAuth2 token across consecutive calls and capturePaypalOrder validates orderId', async () => {
    const controller = new SubscriptionController();
    const invoiceRow = {
      id: 'inv-2',
      invoice_number: 'SUB-INV-2026-100002',
      status: 'UNPAID',
      total_amount: '2600.00',
      plan_name: 'Starter',
      tenant_name: 'Acme',
    };
    const settingsRow = {
      id: 'default',
      paypal_enabled: true,
      paypal_environment: 'production',
      paypal_client_id: 'CachedLiveClientId123',
      paypal_client_secret: 'CachedLiveSecret123',
      paypal_currency: 'USD',
      paypal_exchange_rate: '130.00',
    };

    mockPoolQuery
      .mockResolvedValueOnce({ rows: [invoiceRow], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [settingsRow], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [invoiceRow], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [settingsRow], rowCount: 1 });

    mockedAxiosPost
      // First call: OAuth token + create order
      .mockResolvedValueOnce({ data: { access_token: 'tok-live-1', expires_in: 3600 } } as any)
      .mockResolvedValueOnce({ data: { id: 'ORDER-1' } } as any)
      // Second call: reuses cached token, only creates order
      .mockResolvedValueOnce({ data: { id: 'ORDER-2' } } as any);

    const ctx1 = createMockReqRes({ body: { invoiceId: 'inv-2' } });
    await controller.createPaypalOrder(ctx1.req, ctx1.res);
    expect(ctx1.res.jsonBody.orderId).toBe('ORDER-1');

    const ctx2 = createMockReqRes({ body: { invoiceId: 'inv-2' } });
    await controller.createPaypalOrder(ctx2.req, ctx2.res);
    expect(ctx2.res.jsonBody.orderId).toBe('ORDER-2');

    // Only 1 OAuth call + 2 order calls = 3 total axios.post calls
    expect(mockedAxiosPost).toHaveBeenCalledTimes(3);

    // Invalid orderId with path traversal rejected
    const badCapture = createMockReqRes({ body: { invoiceId: 'inv-2', orderId: '../v1/evil' } });
    await controller.capturePaypalOrder(badCapture.req, badCapture.res);
    expect(badCapture.res.statusCode).toBe(400);
  });
});

describe('4. PostgreSQL Connection Timeout Retry & Safe Transaction Release', () => {
  const originalRetries = process.env.DB_QUERY_MAX_RETRIES;
  const originalDelay = process.env.DB_QUERY_RETRY_DELAY_MS;

  beforeEach(() => {
    mockPoolQuery.mockReset();
    mockPoolConnect.mockReset();
    jest.clearAllMocks();
    process.env.DB_QUERY_MAX_RETRIES = '2';
    process.env.DB_QUERY_RETRY_DELAY_MS = '5';
  });

  afterAll(() => {
    process.env.DB_QUERY_MAX_RETRIES = originalRetries;
    process.env.DB_QUERY_RETRY_DELAY_MS = originalDelay;
  });

  test('classifies pre-execution timeouts vs mid-query disconnects safely for reads vs writes', () => {
    const connTimeoutErr = new Error('Connection terminated due to connection timeout');
    const unexpectedDropErr = new Error('Connection terminated unexpectedly');
    const syntaxErr = new Error('invalid input value for enum maintenance_frequency: "CUSTOM"');

    expect(isPreExecutionConnectionError(connTimeoutErr)).toBe(true);
    expect(isReadOnlyQuery('SELECT * FROM tenant_subscriptions')).toBe(true);
    expect(isReadOnlyQuery('INSERT INTO maintenance_schedules VALUES ($1)')).toBe(false);
    expect(isReadOnlyQuery('SELECT * FROM accounts FOR UPDATE')).toBe(false);

    // Pre-execution timeout is safe to retry for both SELECT and INSERT
    expect(isRetryableQueryError(connTimeoutErr, 'SELECT 1')).toBe(true);
    expect(isRetryableQueryError(connTimeoutErr, 'INSERT INTO x VALUES ($1)')).toBe(true);

    // Unexpected mid-query disconnect only retries read-only SELECTs, never writes
    expect(isRetryableQueryError(unexpectedDropErr, 'SELECT 1')).toBe(true);
    expect(isRetryableQueryError(unexpectedDropErr, 'UPDATE tenants SET is_active = FALSE')).toBe(false);

    // Schema/enum errors never retry
    expect(isRetryableQueryError(syntaxErr, 'INSERT INTO maintenance_schedules VALUES ($1)')).toBe(false);
  });

  test('query() retries automatically on Connection terminated due to connection timeout and succeeds', async () => {
    mockPoolQuery
      .mockRejectedValueOnce(new Error('Connection terminated due to connection timeout'))
      .mockResolvedValueOnce({ rows: [{ ok: true }], rowCount: 1 });

    const res = await query('SELECT ts.id FROM tenant_subscriptions ts');

    expect(res.rows[0].ok).toBe(true);
    expect(mockPoolQuery).toHaveBeenCalledTimes(2);
    expect(mockLoggerInstance.warn).toHaveBeenCalledTimes(1);
    expect(mockLoggerInstance.error).not.toHaveBeenCalled();
  });

  test('withTransaction() destroys client on connection drop instead of returning broken socket to pool', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({}) // BEGIN
      .mockRejectedValueOnce(new Error('Connection terminated unexpectedly'));
    const clientRelease = jest.fn();

    mockPoolConnect.mockResolvedValueOnce({
      query: clientQuery,
      release: clientRelease,
    });

    await expect(
      withTransaction(async (client) => {
        await client.query('UPDATE tenants SET is_active = FALSE');
      })
    ).rejects.toThrow('Connection terminated unexpectedly');

    expect(clientRelease).toHaveBeenCalledWith(true);
  });
});
