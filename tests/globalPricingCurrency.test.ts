import fs from 'fs';
import path from 'path';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ejs = require('ejs') as { renderFile: (filePath: string, data: Record<string, any>) => Promise<string> };

jest.mock('uuid', () => ({
  v4: () => '12345678-1234-4123-8123-123456789012',
}));

jest.mock('../src/config/database', () => ({
  query: jest.fn(),
  getClient: jest.fn(),
  withTransaction: jest.fn(),
  testConnection: jest.fn(),
  pool: { on: jest.fn() },
  default: {},
}));

import {
  normalizePricingCurrency,
  extractCountryCodeFromHeaders,
  resolvePricingCurrencyForRequest,
  resolveUsdPrice,
  formatPlanPrice,
  pricingCurrencyMiddleware,
  PRICING_CURRENCY_COOKIE,
} from '../src/utils/pricingCurrency';
import { SubscriptionService } from '../src/services/subscription.service';
import { SubscriptionModel } from '../src/models/subscription.model';
import PlatformPaymentSettingsModel from '../src/models/platformSettings.model';
import { formatKES } from '../src/utils/taxCalculator';

describe('Cloudflare Geo-Currency & Override Resolution', () => {
  test('extracts valid country codes from Cloudflare CF-IPCountry and ignores XX/T1 sentinels', () => {
    expect(extractCountryCodeFromHeaders({ 'cf-ipcountry': 'US' })).toBe('US');
    expect(extractCountryCodeFromHeaders({ 'cf-ipcountry': 'ke' })).toBe('KE');
    expect(extractCountryCodeFromHeaders({ 'x-country-code': 'GB' })).toBe('GB');
    expect(extractCountryCodeFromHeaders({ 'cf-ipcountry': 'XX' })).toBeNull();
    expect(extractCountryCodeFromHeaders({ 'cf-ipcountry': 'T1' })).toBeNull();
    expect(extractCountryCodeFromHeaders({ 'cf-ipcountry': '<script>' })).toBeNull();
  });

  test('resolves KES for Kenya and USD for visitors outside Kenya with strict override priority', () => {
    // 1) Cloudflare US visitor -> USD (no timezone hint needed)
    const usRes = resolvePricingCurrencyForRequest({
      headers: { 'cf-ipcountry': 'US' },
      query: {},
      cookies: {},
    } as any);
    expect(usRes).toEqual({
      currency: 'USD',
      source: 'geo',
      countryCode: 'US',
      needsTimezoneHint: false,
    });

    // 2) Cloudflare Kenya visitor -> KES
    const keRes = resolvePricingCurrencyForRequest({
      headers: { 'cf-ipcountry': 'KE' },
      query: {},
      cookies: {},
    } as any);
    expect(keRes).toEqual({
      currency: 'KES',
      source: 'geo',
      countryCode: 'KE',
      needsTimezoneHint: false,
    });

    // 3) Cookie override beats geo header (e.g. Kenyan user prefers USD)
    const cookieRes = resolvePricingCurrencyForRequest({
      headers: { 'cf-ipcountry': 'KE' },
      query: {},
      cookies: { [PRICING_CURRENCY_COOKIE]: 'USD' },
    } as any);
    expect(cookieRes.currency).toBe('USD');
    expect(cookieRes.source).toBe('cookie');

    // 4) Query param ?currency=KES beats both cookie and geo
    const queryRes = resolvePricingCurrencyForRequest({
      headers: { 'cf-ipcountry': 'GB' },
      query: { currency: 'kes' },
      cookies: { [PRICING_CURRENCY_COOKIE]: 'USD' },
    } as any);
    expect(queryRes.currency).toBe('KES');
    expect(queryRes.source).toBe('query');

    // 5) No headers/cookies -> defaults to KES with needsTimezoneHint=true
    const localRes = resolvePricingCurrencyForRequest({
      headers: {},
      query: {},
      cookies: {},
    } as any);
    expect(localRes.currency).toBe('KES');
    expect(localRes.needsTimezoneHint).toBe(true);
  });

  test('normalizePricingCurrency rejects arbitrary values', () => {
    expect(normalizePricingCurrency('USD')).toBe('USD');
    expect(normalizePricingCurrency('kes')).toBe('KES');
    expect(normalizePricingCurrency('EUR')).toBeNull();
    expect(normalizePricingCurrency("USD'; DROP TABLE--")).toBeNull();
  });

  test('middleware attaches locals, sets Vary: CF-IPCountry, and persists query override cookie', () => {
    const mw = pricingCurrencyMiddleware(true);
    const req: any = {
      headers: { 'cf-ipcountry': 'DE' },
      query: { currency: 'USD' },
      cookies: {},
    };
    const res: any = {
      locals: {},
      cookie: jest.fn(),
      vary: jest.fn(),
    };
    const next = jest.fn();

    mw(req, res, next);

    expect(res.locals.pricingCurrency).toBe('USD');
    expect(res.locals.visitorCountryCode).toBe('DE');
    expect(res.vary).toHaveBeenCalledWith('CF-IPCountry');
    expect(res.cookie).toHaveBeenCalledWith(
      PRICING_CURRENCY_COOKIE,
      'USD',
      expect.objectContaining({ sameSite: 'lax', secure: true, path: '/' })
    );
    expect(next).toHaveBeenCalled();
  });
});

describe('Fixed USD Plan Pricing + Exchange Rate Fallback & PayPal Checkout Alignment', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('uses fixed USD price when configured and falls back cleanly to KES/rate conversion when null', () => {
    // Fixed explicit USD prices (Option 2A)
    expect(resolveUsdPrice(500, 5, 130)).toBe(5);
    expect(resolveUsdPrice(1000, '10.00', 130)).toBe(10);
    expect(resolveUsdPrice(1500, 15.5, 130)).toBe(15.5);

    // Exchange-rate fallback when explicit priceUsd is null/blank
    expect(resolveUsdPrice(1300, null, 130)).toBe(10);
    expect(resolveUsdPrice(500, '', 130)).toBe(3.85);
    expect(resolveUsdPrice(10, null, 130, 0.1)).toBe(0.1);

    expect(formatPlanPrice(5, 'USD')).toBe('$5');
    expect(formatPlanPrice(5.5, 'USD')).toBe('$5.50');
    expect(formatPlanPrice(1000, 'KES')).toBe('KES 1,000');
  });

  test('PayPal order creation charges the exact fixed plan price_usd when configured', async () => {
    jest.spyOn(SubscriptionModel, 'findSubscriptionInvoiceWithDetails').mockResolvedValue({
      id: 'sub-inv-1',
      invoice_number: 'SUB-INV-2026-1001',
      status: 'UNPAID',
      total_amount: '1000.00',
      plan_name: 'Professional',
      plan_price_usd: '10.00',
      interval_months: 1,
      tenant_name: 'Global Agency LLC',
      tenant_email: 'billing@globalagency.test',
    });
    jest.spyOn(PlatformPaymentSettingsModel, 'getSettings').mockResolvedValue({
      paypalEnabled: true,
      paypalCurrency: 'USD',
      paypalExchangeRate: 130,
      paypalClientId: '',
      paypalClientSecret: '',
      paypalEnvironment: 'sandbox',
    } as any);

    const svc = new SubscriptionService();
    const res = await svc.createPaypalOrder('ten-1', 'sub-inv-1');

    expect(res.statusCode).toBe(200);
    expect(res.payload.success).toBe(true);
    expect(res.payload.currency).toBe('USD');
    // Uses exact fixed $10.00 instead of 1000/130 = $7.69
    expect(res.payload.amountValue).toBe('10.00');
  });
});

describe('Marketing & Subscription Views Render USD Globally and Align Checkout Tabs', () => {
  const viewsRoot = path.resolve(__dirname, '..', 'src', 'views');

  const samplePlans = [
    { id: 'p1', name: 'Starter', tier: 'STARTER', monthlyPrice: 500, price: 500, priceUsd: 5, usdPrice: 5, frequency: 'MONTHLY', maxUsers: 1, maxProjects: 10, maxStorageMb: 500 },
    { id: 'p2', name: 'Professional', tier: 'PROFESSIONAL', monthlyPrice: 1000, price: 1000, priceUsd: 10, usdPrice: 10, frequency: 'MONTHLY', maxUsers: 3, maxProjects: 30, maxStorageMb: 1024 },
    { id: 'p3', name: 'Enterprise', tier: 'ENTERPRISE', monthlyPrice: 1500, price: 1500, priceUsd: 15, usdPrice: 15, frequency: 'MONTHLY', maxUsers: 10, maxProjects: 50, maxStorageMb: 2048 },
  ];

  test('marketing/index.ejs and marketing/pricing.ejs display USD prices & copy for non-Kenya visitors and include KES/USD switcher', async () => {
    const homeUsdHtml = await ejs.renderFile(path.join(viewsRoot, 'pages/marketing/index.ejs'), {
      plans: samplePlans,
      payPerDoc: { enabled: true, invoicePrice: 10, quotationPrice: 10, invoicePriceUsd: 0.1, quotationPriceUsd: 0.1, freeEmails: 5, freeWhatsapp: 0 },
      pricingCurrency: 'USD',
      formatPlanPrice,
    });

    expect(homeUsdHtml).toContain('Priced monthly in USD.');
    expect(homeUsdHtml).toContain('$5');
    expect(homeUsdHtml).toContain('$10');
    expect(homeUsdHtml).toContain('$15');
    expect(homeUsdHtml).toContain('data-set-pricing-currency="KES"');
    expect(homeUsdHtml).toContain('data-set-pricing-currency="USD"');

    const pricingUsdHtml = await ejs.renderFile(path.join(viewsRoot, 'pages/marketing/pricing.ejs'), {
      plans: samplePlans,
      payPerDoc: { enabled: true, invoicePrice: 10, quotationPrice: 10, invoicePriceUsd: 0.1, quotationPriceUsd: 0.1, freeEmails: 5, freeWhatsapp: 0 },
      pricingCurrency: 'USD',
      formatPlanPrice,
    });

    expect(pricingUsdHtml).toContain('Plans are billed monthly in USD');
    expect(pricingUsdHtml).toContain('$10 / mo');
    expect(pricingUsdHtml).toContain('Pay by card, PayPal or M-Pesa.');
    expect(pricingUsdHtml).toContain('data-price-kes="KES 1,000"');
    expect(pricingUsdHtml).toContain('data-price-usd="$10"');
  });

  test('subscription/pay.ejs defaults to PayPal/Card tab for USD visitors and M-Pesa tab for KES visitors', async () => {
    const baseData = {
      tenant: { name: 'Global LLC', phone: '' },
      invoice: {
        id: 'inv-sub-1',
        invoice_number: 'SUB-INV-2026-0001',
        status: 'UNPAID',
        total_amount: '1000',
        plan_name: 'Professional',
        plan_price_usd: '10',
        due_date: new Date(),
        interval_months: 1,
      },
      invoiceUsdAmount: 10,
      hasFixedUsdPrice: true,
      exchangeRate: 130,
      paymentSettings: {
        mpesaEnabled: true,
        mpesaEnvironment: 'production',
        mpesaShortcode: '174379',
        mpesaShortcodeType: 'PAYBILL',
        cardEnabled: true,
        cardProvider: 'PAYSTACK',
        paypalEnabled: true,
        paypalCurrency: 'USD',
        paypalExchangeRate: 130,
        paypalClientId: 'live_client_id',
        paypalBusinessEmail: 'pay@test.com',
        paypalEnvironment: 'production',
      },
      ownerPhone: '',
      savedCards: [],
      paystackConfigured: true,
      paystackCurrency: 'KES',
      formatKES,
    };

    const usdPayHtml = await ejs.renderFile(path.join(viewsRoot, 'pages/subscription/pay.ejs'), {
      ...baseData,
      pricingCurrency: 'USD',
    });
    expect(usdPayHtml).toContain('$10.00 USD');
    expect(usdPayHtml).toContain('Fixed USD Plan Price');
    expect(usdPayHtml).toMatch(/id="tab-btn-paypal-pay"[^>]*class="tab-btn active"|class="tab-btn active"[^>]*id="tab-btn-paypal-pay"/);

    const kesPayHtml = await ejs.renderFile(path.join(viewsRoot, 'pages/subscription/pay.ejs'), {
      ...baseData,
      pricingCurrency: 'KES',
    });
    expect(kesPayHtml).toMatch(/id="tab-btn-mpesa-stk"[^>]*class="tab-btn active"|class="tab-btn active"[^>]*id="tab-btn-mpesa-stk"/);
  });

  test('auth/register.ejs includes KES/USD pricing toggle and renders USD pay-per-document & plan prices', async () => {
    const regUsdHtml = await ejs.renderFile(path.join(viewsRoot, 'pages/auth/register.ejs'), {
      plans: samplePlans,
      requestedPlan: 'pay_per_doc',
      payPerDocEnabled: true,
      payPerInvoicePrice: 10,
      payPerInvoicePriceUsd: 0.1,
      exchangeRate: 130,
      pricingCurrency: 'USD',
      needsTimezoneCurrencyHint: false,
    });

    expect(regUsdHtml).toContain('data-set-pricing-currency="KES"');
    expect(regUsdHtml).toContain('data-set-pricing-currency="USD"');
    expect(regUsdHtml).toContain('$0.10');
    expect(regUsdHtml).toContain('Pay per PDF · $0.10/doc');
    expect(regUsdHtml).toContain('data-plan-price-kes="KES 10 / doc"');
    expect(regUsdHtml).toContain('data-plan-price-usd="$0.10 / doc"');
    expect(regUsdHtml).toContain('data-plan-price-usd="$10 / mo"');
    expect(regUsdHtml).not.toMatch(/<style\b|\sstyle\s*=|\son[a-z]+\s*=/i);
  });

  test('auth/login.ejs and layouts/auth.ejs include KES/USD pricing toggle and render USD per-doc price & global copy', async () => {
    const loginUsdHtml = await ejs.renderFile(path.join(viewsRoot, 'pages/auth/login.ejs'), {
      payPerDocEnabled: true,
      payPerInvoicePrice: 10,
      payPerInvoicePriceUsd: 0.1,
      exchangeRate: 130,
      pricingCurrency: 'USD',
      needsTimezoneCurrencyHint: false,
      assetVersion: 'test',
    });

    expect(loginUsdHtml).toContain('data-set-pricing-currency="KES"');
    expect(loginUsdHtml).toContain('data-set-pricing-currency="USD"');
    expect(loginUsdHtml).toContain('data-price-kes="KES 10"');
    expect(loginUsdHtml).toContain('data-price-usd="$0.10"');
    expect(loginUsdHtml).toContain('$0.10</span>/doc');
    expect(loginUsdHtml).toContain('/js/auth-login.js');
    expect(loginUsdHtml).not.toMatch(/<style\b|\sstyle\s*=|\son[a-z]+\s*=/i);

    const authLayoutUsdHtml = await ejs.renderFile(path.join(viewsRoot, 'layouts/auth.ejs'), {
      title: 'Sign In',
      appName: 'PM & ERP',
      currentYear: 2026,
      assetVersion: 'test',
      pricingCurrency: 'USD',
      style: '',
      script: '',
      body: loginUsdHtml,
      messages: {},
      flash: {},
    });

    expect(authLayoutUsdHtml).toContain('Invoicing, project tracking, and global billing.');
    expect(authLayoutUsdHtml).toContain('Pay links by email, WhatsApp or SMS; PayPal, card and bank transfer');
    expect(authLayoutUsdHtml).toContain('data-copy-kes="Invoicing, project tracking, and M-Pesa billing."');
    expect(authLayoutUsdHtml).not.toMatch(/<style\b|\sstyle\s*=|\son[a-z]+\s*=/i);
  });

  test('modified client scripts obey strict DOM safety (zero innerHTML / alert / confirm)', () => {
    for (const rel of [
      'public/js/landing.js',
      'public/js/admin-plans.js',
      'public/js/subscription-index.js',
      'public/js/subscription-pay.js',
      'public/js/auth-register.js',
      'public/js/auth-login.js',
    ]) {
      const content = fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
      expect(content).not.toMatch(/\.innerHTML\s*=/);
      expect(content).not.toMatch(/\.outerHTML\s*=/);
      expect(content).not.toMatch(/insertAdjacentHTML\s*\(/);
      expect(content).not.toMatch(/\b(?:window\.)?(?:alert|confirm|prompt)\s*\(/);
    }
  });
});
