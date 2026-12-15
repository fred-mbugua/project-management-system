// The public email preference page (/e/p/:token): billing links can't unsubscribe, product
// updates can be unsubscribed from or subscribed to, and subscribing needs an explicit button
// press (consent), never a plain link visit.

import express from 'express';
import type { AddressInfo } from 'net';

jest.mock('puppeteer-core', () => ({ __esModule: true, default: {} }));
const mockLogger: any = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), fatal: jest.fn(), child: jest.fn() };
mockLogger.child.mockReturnValue(mockLogger);
jest.mock('../src/utils/logger', () => ({ __esModule: true, logger: mockLogger, default: mockLogger }));
jest.mock('../src/config/database', () => ({ query: jest.fn(), pool: {} }));
jest.mock('../src/queue/jobQueue', () => ({ JobQueue: { dispatch: jest.fn(), enqueue: jest.fn() } }));
jest.mock('../src/models/broadcast.model', () => ({ ...jest.requireActual('../src/models/broadcast.model'), BroadcastModel: {} }));

const status = { all: false, account: false, projectInvites: false, platformUpdates: false, orgs: [] as any[] };
const mockRecordConsent = jest.fn();
const mockAdd = jest.fn();
const mockModel = {
  status: jest.fn(async () => status),
  tenantName: jest.fn(async () => 'Acme Builders'),
  recordUpdatesConsent: (...a: any[]) => mockRecordConsent(...a),
  add: (...a: any[]) => mockAdd(...a),
  remove: jest.fn(),
  addPlatformUpdates: jest.fn(),
  blockingScope: jest.fn(),
};
jest.mock('../src/models/emailSuppression.model', () => ({ __esModule: true, default: mockModel, EmailSuppressionModel: mockModel }));

import router from '../src/routes/broadcastPublic.routes';
import { createPreferenceToken } from '../src/services/emailPreferences.service';

let base = '';
let server: any;

beforeAll(async () => {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use('/e', router);
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => {
  Object.assign(status, { all: false, platformUpdates: false, projectInvites: false });
  mockRecordConsent.mockReset();
  mockAdd.mockReset();
});

const page = async (token: string) => (await fetch(`${base}/e/p/${token}`)).text();
const post = (token: string, body: Record<string, string>) =>
  fetch(`${base}/e/p/${token}`, { method: 'POST', body: new URLSearchParams(body), redirect: 'manual' });

describe('email preference page', () => {
  test('product updates: subscribed users see Unsubscribe', async () => {
    const html = await page(createPreferenceToken('jane@example.com', 'PLATFORM_UPDATES'));
    expect(html).toContain('Unsubscribe from product updates');
    expect(html).not.toContain('Subscribe to product updates');
  });

  test('product updates: users who are not subscribed see Subscribe, and visiting changes nothing', async () => {
    status.platformUpdates = true;
    const html = await page(createPreferenceToken('jane@example.com', 'PLATFORM_UPDATES'));
    expect(html).toContain('Subscribe to product updates');
    expect(html).toContain('value="subscribe-updates"');
    expect(mockRecordConsent).not.toHaveBeenCalled();
  });

  test('Unsubscribe from product updates works from any link', async () => {
    const res = await post(createPreferenceToken('owner@example.com', 'ACCOUNT'), { action: 'unsubscribe-updates' });
    expect(res.status).toBe(303);
    expect(mockModel.addPlatformUpdates).toHaveBeenCalledWith('owner@example.com', null);
  });

  test('pressing Subscribe records consent', async () => {
    const res = await post(createPreferenceToken('jane@example.com', 'PLATFORM_UPDATES'), { action: 'subscribe-updates' });
    expect(res.status).toBe(303);
    expect(mockRecordConsent).toHaveBeenCalledWith('jane@example.com', null, 'LINK');
  });

  test('old billing links explain billing emails are always sent, and one-click does nothing', async () => {
    const account = createPreferenceToken('owner@example.com', 'ACCOUNT');
    expect(await page(account)).toContain('Billing emails');
    const accountHtml = await page(account);
    expect(accountHtml).not.toContain('value="stream"');
    // The product-updates button on this page must act on product updates, not on billing.
    expect(accountHtml).toContain('value="unsubscribe-updates"');
    const org = createPreferenceToken('client@example.com', 'ORG', 'tenant-1');
    const orgHtml = await page(org);
    expect(orgHtml).toContain('Invoices, receipts and payment reminders from Acme Builders are billing emails');
    expect(orgHtml).not.toContain('<form');
    const res = await post(org, { 'List-Unsubscribe': 'One-Click' });
    expect(res.status).toBe(200);
    expect(mockAdd).not.toHaveBeenCalled();
  });

  test('project invitations can still be unsubscribed from', async () => {
    const html = await page(createPreferenceToken('jane@example.com', 'PROJECT_INVITES'));
    expect(html).toContain('Unsubscribe from project invitations');
    expect(html).toContain('Unsubscribe from all optional emails');
  });
});
