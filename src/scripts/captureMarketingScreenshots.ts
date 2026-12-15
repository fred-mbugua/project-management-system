// ══════════════════════════════════════════════════════════════════════
// Capture Real Application Screenshots for Public Marketing Pages
// Spins up an ephemeral 127.0.0.1 Express server rendering the exact
// production EJS views, stylesheets, client scripts, and email templates
// using realistic fictional Kenyan + global demo data (zero DB writes,
// zero real customer PII), then screenshots them via headless Chrome.
// ══════════════════════════════════════════════════════════════════════

import express, { Request, Response } from 'express';
import expressLayouts from 'express-ejs-layouts';
import http from 'http';
import fs from 'fs';
import path from 'path';
import puppeteer, { Browser, Page, ScreenshotOptions } from 'puppeteer-core';
import {
  formatCurrency,
  POPULAR_CURRENCIES,
  OTHER_WORLD_CURRENCIES,
} from '../utils/currencies';
import { formatKES } from '../utils/taxCalculator';
import {
  resolveDocumentPaymentOptions,
  buildMpesaPaymentLine,
} from '../utils/paymentOptions';
import emailService from '../services/email.service';

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const VIEWS_DIR = path.join(PROJECT_ROOT, 'src', 'views');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
const OUTPUT_DIR = path.join(PUBLIC_DIR, 'images', 'screenshots');

const ALLOWED_CHROME_PATHS = [
  '/usr/bin/google-chrome-stable',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
  '/snap/bin/chromium',
];

function resolveChromeBinary(): string {
  for (const candidate of ALLOWED_CHROME_PATHS) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error('Google Chrome / Chromium binary not found in allowed paths.');
}

function humanize(value: unknown): string {
  const s = String(value || '').replace(/_/g, ' ').trim();
  if (!s) return '';
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

// Crisp geometric brand mark for fictional demo workspace "Savanna Craft Digital"
const DEMO_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <rect width="64" height="64" rx="14" fill="#181b22"/>
  <path d="M18 42 L32 16 L46 42 Z" fill="none" stroke="#e8650a" stroke-width="5" stroke-linejoin="round"/>
  <circle cx="32" cy="36" r="5" fill="#f59e0b"/>
</svg>`;

// ─── Fictional Kenyan + International Demo Dataset (Zero Real PII) ───

const DEMO_TENANT = {
  id: 'demo-tenant-savanna-craft',
  name: 'Savanna Craft Digital',
  email: 'billing@savannacraft.co.ke',
  phone: '+254 712 409 811',
  address: '4th Floor, Acacia House, Westlands, Nairobi, Kenya',
  kraPin: 'P051948271K',
  logoUrl: '/demo-assets/savanna-logo.svg',
  primaryColor: '#c85206',
  defaultCurrency: 'KES',
  invoiceTemplate: 'modern',
  vatRegistered: true,
  darajaShortcode: '4082910',
  darajaShortcodeType: 'PAYBILL',
  paymentOptions: [
    {
      title: 'Bank transfer (KES / USD)',
      html: '<p>Bank: <strong>KCB Bank Kenya &middot; Westlands</strong></p><p>Account Name: <strong>Savanna Craft Digital Ltd</strong></p><p>KES A/C: <strong>1284 9021 7740</strong> &middot; SWIFT: <strong>KCBLKENX</strong></p>',
    },
    {
      title: 'International wire (GBP / EUR)',
      html: '<p>IBAN: <strong>GB29 CLJU 0413 0711 8942 10</strong></p><p>Beneficiary: <strong>Savanna Craft Digital Ltd</strong></p>',
    },
  ],
};

const DEMO_USER = {
  id: 'usr-wanjiru',
  tenantId: DEMO_TENANT.id,
  firstName: 'Wanjiru',
  lastName: 'Kamau',
  email: 'wanjiru@savannacraft.co.ke',
  role: 'TENANT_OWNER',
  avatarUrl: null,
};

const DEMO_CLIENTS = [
  {
    id: 'cli-coldchain',
    name: 'Rift Valley ColdChain Ltd',
    email: 'accounts@rvcoldchain.example',
    phone: '+254 722 814 390',
    address: 'Industrial Area, Moi South Lake Rd',
    city: 'Nakuru, Kenya',
    kra_pin: 'P051823410M',
  },
  {
    id: 'cli-alder',
    name: 'Alder & Finch Interiors',
    email: 'finance@alderfinch.example',
    phone: '+44 117 496 0284',
    address: '24 Clifton Arcade, Boyces Ave',
    city: 'Bristol, United Kingdom',
    kra_pin: 'GB-384910244',
  },
  {
    id: 'cli-crestline',
    name: 'Crestline Solar Works',
    email: 'procurement@crestlinesolar.example',
    phone: '+254 711 304 512',
    address: 'Mombasa Road Business Park, Block C',
    city: 'Nairobi, Kenya',
    kra_pin: 'P051649203R',
  },
  {
    id: 'cli-bluehaven',
    name: 'Bluehaven Marine Logistics',
    email: 'ap@bluehavenmarine.example',
    phone: '+971 4 519 8820',
    address: 'Office 904, JLT Cluster D',
    city: 'Dubai, UAE',
    kra_pin: 'TRN-1004829104',
  },
  {
    id: 'cli-northstar',
    name: 'Northstar Clinical Labs',
    email: 'billing@northstarlabs.example',
    phone: '+1 512 555 0194',
    address: '810 Congress Ave, Suite 420',
    city: 'Austin, TX, USA',
    kra_pin: 'EIN 84-2910455',
  },
  {
    id: 'cli-verbena',
    name: 'Verbena Atelier GmbH',
    email: 'buchhaltung@verbena-atelier.example',
    phone: '+49 89 4120 7741',
    address: 'Lindwurmstrasse 88',
    city: 'Munich, Germany',
    kra_pin: 'DE319482710',
  },
  {
    id: 'cli-nile',
    name: 'Nile Timber & Joinery',
    email: 'accounts@niletimber.example',
    phone: '+256 772 519 304',
    address: 'Plot 14, Ntinda Industrial Rd',
    city: 'Kampala, Uganda',
    kra_pin: 'TIN 1009482714',
  },
  {
    id: 'cli-kigali',
    name: 'Kigali Harvest Roasters',
    email: 'finance@kigaliharvest.example',
    phone: '+250 788 412 690',
    address: 'KG 11 Ave, Remera',
    city: 'Kigali, Rwanda',
    kra_pin: 'TIN 104829102',
  },
];

const DEMO_PROJECTS = [
  {
    id: 'prj-telemetry',
    code: 'PRJ-2026-019',
    name: 'Cold-Room Telemetry Portal',
    client_id: 'cli-coldchain',
    client_name: 'Rift Valley ColdChain Ltd',
    description: 'IoT sensor monitoring dashboard, SMS temperature alerts, and compliance reports.',
    status: 'IN_PROGRESS',
    budget: '1450000',
    start_date: '2026-11-10',
    end_date: '2027-01-24',
  },
  {
    id: 'prj-dispatch',
    code: 'PRJ-2026-021',
    name: 'Port Dispatch & Manifest App',
    client_id: 'cli-bluehaven',
    client_name: 'Bluehaven Marine Logistics',
    description: 'Mobile cargo clearance workflow for Dubai & Mombasa freight coordinators.',
    status: 'IN_PROGRESS',
    budget: '1920000',
    start_date: '2026-11-18',
    end_date: '2027-02-05',
  },
  {
    id: 'prj-solar',
    code: 'PRJ-2026-022',
    name: 'Microgrid Customer Billing Suite',
    client_id: 'cli-crestline',
    client_name: 'Crestline Solar Works',
    description: 'Automated metering, M-Pesa C2B reconciliation, and field technician portal.',
    status: 'IN_PROGRESS',
    budget: '2180000',
    start_date: '2026-11-02',
    end_date: '2027-01-30',
  },
  {
    id: 'prj-showroom',
    code: 'PRJ-2026-018',
    name: 'Showroom Booking & Spec Portal',
    client_id: 'cli-alder',
    client_name: 'Alder & Finch Interiors',
    description: 'Trade appointment scheduler and interactive finish catalogue for Bristol studio.',
    status: 'COMPLETED',
    budget: '1040000',
    start_date: '2026-09-12',
    end_date: '2026-12-04',
  },
  {
    id: 'prj-labs',
    code: 'PRJ-2026-024',
    name: 'Diagnostic Sample Chain Tracker',
    client_id: 'cli-northstar',
    client_name: 'Northstar Clinical Labs',
    description: 'Barcode custody log and clinic reporting dashboard.',
    status: 'PLANNING',
    budget: '2405000',
    start_date: '2026-12-18',
    end_date: '2027-03-10',
  },
];

const DEMO_TEAM = [
  {
    id: 'usr-wanjiru',
    first_name: 'Wanjiru',
    last_name: 'Kamau',
    email: 'wanjiru@savannacraft.co.ke',
    role: 'TENANT_OWNER',
    project_scope: 'ALL',
    phone: '+254 712 409 811',
    hourly_rate: '6500',
    mpesa_number: '0712 409 811',
    is_active: true,
    tenant_name: 'Nairobi, Kenya',
  },
  {
    id: 'usr-daniel',
    first_name: 'Daniel',
    last_name: 'Ochieng',
    email: 'daniel@savannacraft.co.ke',
    role: 'PROJECT_MANAGER',
    project_scope: 'ALL',
    phone: '+254 720 681 204',
    hourly_rate: '5200',
    mpesa_number: '0720 681 204',
    is_active: true,
    tenant_name: 'Kisumu, Kenya',
  },
  {
    id: 'usr-hannah',
    first_name: 'Hannah',
    last_name: 'Lindqvist',
    email: 'hannah@savannacraft.co.ke',
    role: 'ACCOUNTANT',
    project_scope: 'ALL',
    phone: '+44 7700 900412',
    hourly_rate: '5800',
    mpesa_number: '—',
    is_active: true,
    tenant_name: 'London, UK',
  },
  {
    id: 'usr-chidi',
    first_name: 'Chidi',
    last_name: 'Nwosu',
    email: 'chidi@savannacraft.co.ke',
    role: 'TEAM_MEMBER',
    project_scope: 'ASSIGNED',
    phone: '+234 803 412 7789',
    hourly_rate: '4600',
    mpesa_number: '—',
    is_active: true,
    tenant_name: 'Lagos, Nigeria',
  },
  {
    id: 'usr-amina',
    first_name: 'Amina',
    last_name: 'Hassan',
    email: 'amina@savannacraft.co.ke',
    role: 'TEAM_MEMBER',
    project_scope: 'ASSIGNED',
    phone: '+254 718 532 904',
    hourly_rate: '4400',
    mpesa_number: '0718 532 904',
    is_active: true,
    tenant_name: 'Mombasa, Kenya',
  },
  {
    id: 'usr-mateo',
    first_name: 'Mateo',
    last_name: 'Alvarez',
    email: 'mateo@savannacraft.co.ke',
    role: 'TEAM_MEMBER',
    project_scope: 'ASSIGNED',
    phone: '+34 612 340 891',
    hourly_rate: '5000',
    mpesa_number: '—',
    is_active: true,
    tenant_name: 'Madrid, Spain',
  },
];

// Multi-currency invoices list for Document History
const DEMO_INVOICES = [
  {
    id: 'inv-0218',
    invoice_number: 'INV-2026-0218',
    client_name: 'Rift Valley ColdChain Ltd',
    client_email: 'accounts@rvcoldchain.example',
    client_phone: '+254 722 814 390',
    client_address: 'Industrial Area, Moi South Lake Rd, Nakuru',
    client_kra_pin: 'P051823410M',
    project_code: 'PRJ-2026-019',
    project_name: 'Cold-Room Telemetry Portal',
    issue_date: '2026-12-08',
    due_date: '2026-12-28',
    currency: 'KES',
    subtotal: '590000',
    tax_amount: '94400',
    discount_amount: '0',
    total_amount: '684400',
    amount_paid: '300000',
    balance_due: '384400',
    status: 'PARTIALLY_PAID',
    public_token: '8c4a21f9e30b7d12',
    tax_type: 'VAT_16',
    pricing_mode: 'EXCLUSIVE',
  },
  {
    id: 'inv-0217',
    invoice_number: 'INV-2026-0217',
    client_name: 'Northstar Clinical Labs',
    client_email: 'billing@northstarlabs.example',
    client_phone: '+1 512 555 0194',
    project_code: 'PRJ-2026-024',
    project_name: 'Diagnostic Sample Chain Tracker',
    issue_date: '2026-12-04',
    due_date: '2026-12-20',
    currency: 'USD',
    subtotal: '8450',
    tax_amount: '0',
    discount_amount: '0',
    total_amount: '8450',
    amount_paid: '8450',
    balance_due: '0',
    status: 'PAID',
    public_token: '7f2e91c4a01b6e44',
    tax_type: 'EXEMPT',
    pricing_mode: 'EXCLUSIVE',
  },
  {
    id: 'inv-0216',
    invoice_number: 'INV-2026-0216',
    client_name: 'Verbena Atelier GmbH',
    client_email: 'buchhaltung@verbena-atelier.example',
    client_phone: '+49 89 4120 7741',
    client_address: 'Lindwurmstrasse 88, Munich, Germany',
    client_kra_pin: 'DE319482710',
    project_code: 'PRJ-2026-015',
    project_name: 'Lookbook & Wholesale Order Portal',
    issue_date: '2026-12-09',
    due_date: '2027-01-08',
    currency: 'EUR',
    subtotal: '5920',
    tax_amount: '0',
    discount_amount: '0',
    total_amount: '5920',
    amount_paid: '0',
    balance_due: '5920',
    status: 'SENT',
    public_token: '5a9d30e8b71c2f90',
    tax_type: 'EXEMPT',
    pricing_mode: 'EXCLUSIVE',
  },
  {
    id: 'inv-0215',
    invoice_number: 'INV-2026-0215',
    client_name: 'Alder & Finch Interiors',
    client_email: 'finance@alderfinch.example',
    client_phone: '+44 117 496 0284',
    project_code: 'PRJ-2026-018',
    project_name: 'Showroom Booking & Spec Portal',
    issue_date: '2026-11-29',
    due_date: '2026-12-13',
    currency: 'GBP',
    subtotal: '4850',
    tax_amount: '0',
    discount_amount: '0',
    total_amount: '4850',
    amount_paid: '4850',
    balance_due: '0',
    status: 'PAID',
    public_token: '3e1f48b2c09d7a61',
    tax_type: 'EXEMPT',
    pricing_mode: 'EXCLUSIVE',
  },
  {
    id: 'inv-0214',
    invoice_number: 'INV-2026-0214',
    client_name: 'Bluehaven Marine Logistics',
    client_email: 'ap@bluehavenmarine.example',
    client_phone: '+971 4 519 8820',
    project_code: 'PRJ-2026-021',
    project_name: 'Port Dispatch & Manifest App',
    issue_date: '2026-11-22',
    due_date: '2026-12-06',
    currency: 'AED',
    subtotal: '27400',
    tax_amount: '0',
    discount_amount: '0',
    total_amount: '27400',
    amount_paid: '27400',
    balance_due: '0',
    status: 'PAID',
    public_token: '9c8b14a5d22e3f01',
    tax_type: 'EXEMPT',
    pricing_mode: 'EXCLUSIVE',
  },
  {
    id: 'inv-0213',
    invoice_number: 'INV-2026-0213',
    client_name: 'Crestline Solar Works',
    client_email: 'procurement@crestlinesolar.example',
    client_phone: '+254 711 304 512',
    project_code: 'PRJ-2026-022',
    project_name: 'Microgrid Customer Billing Suite',
    issue_date: '2026-11-15',
    due_date: '2026-11-30',
    currency: 'KES',
    subtotal: '970000',
    tax_amount: '155200',
    discount_amount: '0',
    total_amount: '1125200',
    amount_paid: '1125200',
    balance_due: '0',
    status: 'PAID',
    public_token: '4b7d92f1e88a3c19',
    tax_type: 'VAT_16',
    pricing_mode: 'EXCLUSIVE',
  },
  {
    id: 'inv-0212',
    invoice_number: 'INV-2026-0212',
    client_name: 'Nile Timber & Joinery',
    client_email: 'accounts@niletimber.example',
    client_phone: '+256 772 519 304',
    project_code: 'PRJ-2026-014',
    project_name: 'Mill Inventory & Dispatch Portal',
    issue_date: '2026-11-04',
    due_date: '2026-11-20',
    currency: 'UGX',
    subtotal: '14600000',
    tax_amount: '0',
    discount_amount: '0',
    total_amount: '14600000',
    amount_paid: '14600000',
    balance_due: '0',
    status: 'PAID',
    public_token: '2a6c81d4f55e9b07',
    tax_type: 'EXEMPT',
    pricing_mode: 'EXCLUSIVE',
  },
  {
    id: 'inv-0211',
    invoice_number: 'INV-2026-0211',
    client_name: 'Kigali Harvest Roasters',
    client_email: 'finance@kigaliharvest.example',
    client_phone: '+250 788 412 690',
    project_code: 'PRJ-2026-016',
    project_name: 'Export Lot Traceability System',
    issue_date: '2026-10-28',
    due_date: '2026-11-27',
    currency: 'USD',
    subtotal: '3680',
    tax_amount: '0',
    discount_amount: '0',
    total_amount: '3680',
    amount_paid: '0',
    balance_due: '3680',
    status: 'OVERDUE',
    public_token: '6f9a03e7c14b8d52',
    tax_type: 'EXEMPT',
    pricing_mode: 'EXCLUSIVE',
  },
];

// Rich tasks for the Cold-Room Telemetry Portal Gantt & Overview
const DEMO_GANTT_TASKS = [
  {
    id: 'tsk-1',
    title: 'Cold-room sensor discovery & site audit',
    description: 'Audit 14 refrigeration bays across Nakuru and Naivasha depots.',
    status: 'COMPLETED',
    priority: 'HIGH',
    assigned_to_id: 'usr-daniel',
    first_name: 'Daniel',
    last_name: 'Ochieng',
    start_date: '2026-11-10',
    due_date: '2026-11-21',
    created_at: '2026-11-09',
    progress_pct: 100,
    depends_on_task_id: null,
    estimated_hours: 32,
    actual_hours: 30,
  },
  {
    id: 'tsk-2',
    title: 'Telemetry schema & alert rules architecture',
    description: 'Design MQTT ingestion queue and threshold alert logic.',
    status: 'COMPLETED',
    priority: 'HIGH',
    assigned_to_id: 'usr-chidi',
    first_name: 'Chidi',
    last_name: 'Nwosu',
    start_date: '2026-11-22',
    due_date: '2026-12-03',
    created_at: '2026-11-12',
    progress_pct: 100,
    depends_on_task_id: 'tsk-1',
    estimated_hours: 44,
    actual_hours: 42,
  },
  {
    id: 'tsk-3',
    title: 'UI design & depot floorplan heatmaps',
    description: 'Interactive floorplan cards, bay thresholds, and mobile layouts.',
    status: 'COMPLETED',
    priority: 'MEDIUM',
    assigned_to_id: 'usr-mateo',
    first_name: 'Mateo',
    last_name: 'Alvarez',
    start_date: '2026-11-24',
    due_date: '2026-12-08',
    created_at: '2026-11-15',
    progress_pct: 100,
    depends_on_task_id: 'tsk-1',
    estimated_hours: 40,
    actual_hours: 38,
  },
  {
    id: 'tsk-4',
    title: 'Live temperature stream & SMS/WhatsApp alerts',
    description: 'Real-time WebSocket feed and escalation alerts for out-of-range bays.',
    status: 'IN_PROGRESS',
    priority: 'URGENT',
    assigned_to_id: 'usr-chidi',
    first_name: 'Chidi',
    last_name: 'Nwosu',
    start_date: '2026-12-03',
    due_date: '2026-12-22',
    created_at: '2026-11-20',
    progress_pct: 72,
    depends_on_task_id: 'tsk-2',
    estimated_hours: 64,
    actual_hours: 46,
  },
  {
    id: 'tsk-5',
    title: 'Compliance PDF export & audit logs',
    description: 'Weekly KEBS & export cold-chain compliance reports.',
    status: 'IN_PROGRESS',
    priority: 'HIGH',
    assigned_to_id: 'usr-amina',
    first_name: 'Amina',
    last_name: 'Hassan',
    start_date: '2026-12-09',
    due_date: '2026-12-29',
    created_at: '2026-11-25',
    progress_pct: 55,
    depends_on_task_id: 'tsk-3',
    estimated_hours: 48,
    actual_hours: 26,
  },
  {
    id: 'tsk-6',
    title: 'Billing integration & SLA retainer setup',
    description: 'Link telemetry monitoring retainers to automated monthly invoicing.',
    status: 'IN_REVIEW',
    priority: 'MEDIUM',
    assigned_to_id: 'usr-hannah',
    first_name: 'Hannah',
    last_name: 'Lindqvist',
    start_date: '2026-12-05',
    due_date: '2026-12-19',
    created_at: '2026-12-01',
    progress_pct: 88,
    depends_on_task_id: 'tsk-2',
    estimated_hours: 24,
    actual_hours: 21,
  },
  {
    id: 'tsk-7',
    title: 'Depot operator UAT & field calibration',
    description: 'Run 5-day parallel monitoring trial with Nakuru cold-room leads.',
    status: 'TODO',
    priority: 'HIGH',
    assigned_to_id: 'usr-daniel',
    first_name: 'Daniel',
    last_name: 'Ochieng',
    start_date: '2026-12-28',
    due_date: '2027-01-12',
    created_at: '2026-12-04',
    progress_pct: 0,
    depends_on_task_id: 'tsk-4',
    estimated_hours: 36,
    actual_hours: 0,
  },
  {
    id: 'tsk-8',
    title: 'Production handover & client sign-off',
    description: 'Final commissioning report, handover pack, and milestone invoice.',
    status: 'TODO',
    priority: 'HIGH',
    assigned_to_id: 'usr-wanjiru',
    first_name: 'Wanjiru',
    last_name: 'Kamau',
    start_date: '2027-01-14',
    due_date: '2027-01-24',
    created_at: '2026-12-05',
    progress_pct: 0,
    depends_on_task_id: 'tsk-7',
    estimated_hours: 16,
    actual_hours: 0,
  },
];

function createPreviewServer(): Promise<{ server: http.Server; baseUrl: string }> {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', VIEWS_DIR);
  app.use(expressLayouts);
  app.set('layout', 'layouts/main');
  app.set('layout extractScripts', true);
  app.set('layout extractStyles', true);

  app.use(express.static(PUBLIC_DIR));

  // Fictional tenant SVG logo
  app.get('/demo-assets/savanna-logo.svg', (_req: Request, res: Response) => {
    res.type('image/svg+xml').send(DEMO_LOGO_SVG);
  });

  // Shared locals matching src/app.ts
  app.use((req: Request, res: Response, next) => {
    res.locals.success = [];
    res.locals.error = [];
    res.locals.info = [];
    res.locals.warning = [];
    res.locals.appName = 'PM & ERP SaaS';
    res.locals.appUrl = 'https://projects.freestylecodetechnologies.com';
    res.locals.assetVersion = '5.0';
    res.locals.currentYear = 2026;
    res.locals.currentPath = req.path;
    res.locals.docsHelpUrl = '/docs';
    res.locals.docsAdminHelpUrl = '/docs';
    res.locals.formatCurrency = formatCurrency;
    res.locals.formatKES = formatKES;
    res.locals.resolveDocumentPaymentOptions = resolveDocumentPaymentOptions;
    res.locals.buildMpesaPaymentLine = buildMpesaPaymentLine;
    res.locals.humanize = humanize;
    res.locals.popularCurrencies = POPULAR_CURRENCIES;
    res.locals.otherWorldCurrencies = OTHER_WORLD_CURRENCIES;
    res.locals.isAuthenticated = true;
    res.locals.currentUser = DEMO_USER;
    res.locals.tenant = DEMO_TENANT;
    res.locals.isSuperAdmin = false;
    res.locals.isPayPerDocMode = false;
    res.locals.isSubscriptionExpired = false;
    res.locals.isSubscriptionCancelled = false;
    res.locals.isSubscriptionRestricted = false;
    res.locals.subscriptionExempt = false;
    res.locals.payPerDocEnabled = true;
    res.locals.payPerInvoicePrice = 20;
    res.locals.payPerQuotationPrice = 20;
    res.locals.platformMaintenance = null;
    res.locals.hasModuleAccess = () => true;
    next();
  });

  // Mock quiet API routes used by client scripts on load
  app.get('/notifications/api/unread-count', (_req, res) => {
    res.json({ success: true, unreadCount: 3 });
  });
  app.get('/notifications/api/recent', (_req, res) => {
    res.json({ success: true, notifications: [] });
  });

  // 1. Dashboard
  app.get('/dashboard', (_req, res) => {
    res.render('pages/dashboard/index', {
      title: 'Dashboard',
      stats: {
        activeProjects: 9,
        totalProjects: 16,
        activeClients: 24,
        totalClients: 31,
        pendingTasks: 14,
        completedTasks: 68,
        formattedReceived: 'KES 4,860,000',
        formattedDue: 'KES 945,000',
      },
      recentProjects: DEMO_PROJECTS.slice(0, 5),
      recentInvoices: [
        { id: 'inv-0218', invoice_number: 'INV-2026-0218', client_name: 'Rift Valley ColdChain Ltd', total_amount: '684400', status: 'SENT' },
        { id: 'inv-0217', invoice_number: 'INV-2026-0217', client_name: 'Northstar Clinical Labs', total_amount: '1098500', status: 'PAID' },
        { id: 'inv-0216', invoice_number: 'INV-2026-0216', client_name: 'Verbena Atelier GmbH', total_amount: '828800', status: 'SENT' },
        { id: 'inv-0215', invoice_number: 'INV-2026-0215', client_name: 'Alder & Finch Interiors', total_amount: '795400', status: 'PAID' },
        { id: 'inv-0213', invoice_number: 'INV-2026-0213', client_name: 'Crestline Solar Works', total_amount: '1125200', status: 'PAID' },
      ],
      recentTasks: [
        { title: 'Live temperature stream & SMS/WhatsApp alerts', project_name: 'Cold-Room Telemetry Portal', first_name: 'Chidi', last_name: 'Nwosu', priority: 'URGENT', status: 'IN_PROGRESS' },
        { title: 'Compliance PDF export & audit logs', project_name: 'Cold-Room Telemetry Portal', first_name: 'Amina', last_name: 'Hassan', priority: 'HIGH', status: 'IN_PROGRESS' },
        { title: 'Container manifest barcode scanner', project_name: 'Port Dispatch & Manifest App', first_name: 'Daniel', last_name: 'Ochieng', priority: 'HIGH', status: 'IN_PROGRESS' },
        { title: 'Billing integration & SLA retainer setup', project_name: 'Microgrid Customer Billing Suite', first_name: 'Hannah', last_name: 'Lindqvist', priority: 'MEDIUM', status: 'IN_PROGRESS' },
        { title: 'Finish swatch selector & booking calendar', project_name: 'Showroom Booking & Spec Portal', first_name: 'Mateo', last_name: 'Alvarez', priority: 'MEDIUM', status: 'COMPLETED' },
      ],
    });
  });

  // 2. Invoice Detail (for Share Link Modal & Templates/Branding Customizer)
  app.get('/invoices/inv-0218', (_req, res) => {
    const base = DEMO_INVOICES[0];
    res.render('pages/invoices/show', {
      title: `Invoice ${base.invoice_number}`,
      invoice: {
        ...base,
        tenant_name: DEMO_TENANT.name,
        tenant_address: DEMO_TENANT.address,
        tenant_email: DEMO_TENANT.email,
        tenant_phone: DEMO_TENANT.phone,
        tenant_kra_pin: DEMO_TENANT.kraPin,
        tenant_logo_url: DEMO_TENANT.logoUrl,
        tenant_primary_color: DEMO_TENANT.primaryColor,
        tenant_invoice_template: 'modern',
        tenant_default_currency: 'KES',
        tenant_daraja_shortcode: DEMO_TENANT.darajaShortcode,
        tenant_daraja_shortcode_type: DEMO_TENANT.darajaShortcodeType,
        tenant_payment_options: DEMO_TENANT.paymentOptions,
        notes: 'Pay securely online via M-Pesa STK Push, Paybill 4082910 (Account: INV-2026-0218), or card.',
        terms: 'Balance payable within 20 days of milestone sign-off.',
        created_at: '2026-12-08T09:15:00Z',
      },
      items: [
        { description: 'IoT Cold-Room Telemetry Dashboard (Phase 2)', quantity: 1, unit_price: 340000, line_tax: 54400, line_total: 394400 },
        { description: 'Automated SMS & WhatsApp Alert Engine', quantity: 1, unit_price: 165000, line_tax: 26400, line_total: 191400 },
        { description: 'Nakuru Depot Field Commissioning (2 Days)', quantity: 2, unit_price: 42500, line_tax: 13600, line_total: 98600 },
      ],
      payments: [
        {
          id: 'pay-101',
          amount: '300000',
          status: 'COMPLETED',
          payment_method: 'MPESA_STK',
          mpesa_receipt_number: 'UL84K92MPX',
          mpesa_phone_number: '254722814390',
          receipt_number: 'RCP-2026-0412',
          payment_date: '2026-12-10T11:24:00Z',
          notes: 'Initial 44% mobilization settlement',
        },
      ],
      isDocLocked: false,
      etimsActive: false,
    });
  });

  // 2b. Branded Multi-Currency EUR Invoice for Templates & Branding showcase
  app.get('/invoices/inv-0216', (_req, res) => {
    const base = DEMO_INVOICES[2];
    res.render('pages/invoices/show', {
      title: `Invoice ${base.invoice_number}`,
      invoice: {
        ...base,
        template: 'creative',
        custom_color: '#0891B2',
        tenant_name: DEMO_TENANT.name,
        tenant_address: DEMO_TENANT.address,
        tenant_email: DEMO_TENANT.email,
        tenant_phone: DEMO_TENANT.phone,
        tenant_kra_pin: DEMO_TENANT.kraPin,
        tenant_logo_url: DEMO_TENANT.logoUrl,
        tenant_primary_color: '#0891B2',
        tenant_invoice_template: 'creative',
        tenant_default_currency: 'KES',
        tenant_payment_options: [DEMO_TENANT.paymentOptions[1]],
        notes: 'Zero-rated export of digital design & engineering services.',
        terms: 'Net 30 days via SEPA/SWIFT or online card payment link.',
        created_at: '2026-12-09T10:30:00Z',
      },
      items: [
        { description: 'Wholesale Buyer Portal — UX Architecture & Design System', quantity: 1, unit_price: 2650, line_tax: 0, line_total: 2650 },
        { description: 'Multi-Currency Catalogue & Order Export Module', quantity: 1, unit_price: 2420, line_tax: 0, line_total: 2420 },
        { description: 'QA Verification & Launch Support (10 hrs)', quantity: 10, unit_price: 85, line_tax: 0, line_total: 850 },
      ],
      payments: [],
      isDocLocked: false,
      etimsActive: false,
    });
  });

  // 3. Client Payment Link Portal (/pay/:token)
  app.get('/pay/8c4a21f9e30b7d12', (_req, res) => {
    const base = DEMO_INVOICES[0];
    res.render('pages/portal/pay', {
      layout: false,
      title: `Pay ${base.invoice_number} | ${DEMO_TENANT.name}`,
      invoice: {
        ...base,
        tenant_name: DEMO_TENANT.name,
        tenant_logo_url: DEMO_TENANT.logoUrl,
        tenant_primary_color: DEMO_TENANT.primaryColor,
        tenant_default_currency: 'KES',
        daraja_shortcode: DEMO_TENANT.darajaShortcode,
        daraja_shortcode_type: 'PAYBILL',
        daraja_environment: 'production',
        card_enabled: true,
        card_gateway_provider: 'Paystack / Visa & Mastercard',
      },
      items: [
        { description: 'IoT Cold-Room Telemetry Dashboard (Phase 2)', quantity: 1, line_total: 394400 },
        { description: 'Automated SMS & WhatsApp Alert Engine', quantity: 1, line_total: 191400 },
        { description: 'Nakuru Depot Field Commissioning (2 Days)', quantity: 2, line_total: 98600 },
      ],
      completedPayments: [
        {
          id: 'pay-101',
          receipt_number: 'RCP-2026-0412',
          amount: '300000',
          payment_date: '2026-12-10T11:24:00Z',
        },
      ],
      latestPayment: null,
      c2bEnabled: true,
      c2bShortcode: DEMO_TENANT.darajaShortcode,
    });
  });

  // 4. Real Outgoing Email Preview (actual HTML from EmailService)
  app.get('/demo-email/invoice', (_req, res) => {
    const realEmailHtml = emailService.generateInvoiceEmailHtml({
      tenantName: DEMO_TENANT.name,
      clientName: 'Northstar Clinical Labs',
      invoiceNumber: 'INV-2026-0217',
      totalAmountFormatted: '$8,450.00',
      dueDateFormatted: '20 Dec 2026',
      paymentUrl: 'https://projects.freestylecodetechnologies.com/pay/7f2e91c4a01b6e44',
      isPlatformManaged: true,
      platformName: 'PM & ERP SaaS',
      isReminder: false,
    });

    // Extract inner body styles & email container so we frame it inside a realistic inbox header
    const bodyMatch = realEmailHtml.match(/<div class="email-container">[\s\S]*<\/div>\s*<\/body>/);
    const emailCardHtml = bodyMatch
      ? bodyMatch[0].replace(/<\/body>$/, '')
      : realEmailHtml;
    const styleMatch = realEmailHtml.match(/<style>([\s\S]*?)<\/style>/);
    const emailStyles = styleMatch ? styleMatch[1] : '';

    res.type('text/html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Client Email Preview</title>
  <link rel="stylesheet" href="https://unicons.iconscout.com/release/v4.0.8/css/line.css">
  <style>
    ${emailStyles}
    * { box-sizing: border-box; }
    body { background: #eef1f5; padding: 20px; font-family: 'IBM Plex Sans', -apple-system, BlinkMacSystemFont, sans-serif; }
    .inbox-shell { max-width: 680px; margin: 0 auto; background: #ffffff; border-radius: 14px; border: 1px solid #d9dfe8; overflow: hidden; box-shadow: 0 12px 32px -12px rgba(15, 23, 42, 0.16); }
    .inbox-chrome { background: #f8fafc; border-bottom: 1px solid #e2e8f0; padding: 14px 20px; }
    .inbox-subject { font-size: 16px; font-weight: 700; color: #0f172a; margin: 0 0 10px 0; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .inbox-pill { font-size: 11px; font-weight: 600; background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; padding: 2px 8px; border-radius: 999px; white-space: nowrap; }
    .inbox-meta { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; font-size: 12.5px; color: #475569; }
    .inbox-meta strong { color: #0f172a; }
    .inbox-attachment { margin-top: 10px; display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; background: #ffffff; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 12px; font-weight: 600; color: #1e293b; }
    .inbox-attachment i { color: #c85206; font-size: 15px; }
    .inbox-viewport { background: #f1f5f9; padding: 14px 20px 22px; }
    .inbox-viewport .email-container { margin: 0 auto; box-shadow: 0 2px 8px rgba(15, 23, 42, 0.05); }
  </style>
</head>
<body>
  <div class="inbox-shell">
    <div class="inbox-chrome">
      <div class="inbox-subject">
        <span>Official Invoice INV-2026-0217 ($8,450.00) &mdash; Savanna Craft Digital</span>
        <span class="inbox-pill"><i class="uil uil-paperclip"></i> PDF Attached</span>
      </div>
      <div class="inbox-meta">
        <span><strong>From:</strong> Savanna Craft Digital &lt;billing@savannacraft.co.ke&gt;</span>
        <span><strong>To:</strong> accounts@northstarlabs.example &middot; 09:42 EAT</span>
      </div>
      <div class="inbox-attachment">
        <i class="uil uil-file-alt"></i>
        <span>INV-2026-0217_SavannaCraft.pdf (148 KB)</span>
      </div>
    </div>
    <div class="inbox-viewport">
      ${emailCardHtml}
    </div>
  </div>
</body>
</html>`);
  });

  // 5. Invoices Index (Document History)
  app.get('/invoices', (_req, res) => {
    res.render('pages/invoices/index', {
      title: 'Invoices',
      invoices: DEMO_INVOICES,
      filters: { search: '', startDate: '', endDate: '', status: '' },
      pagination: {
        page: 1,
        totalPages: 4,
        pages: [1, 2, 3, 4],
        total: 32,
        startIndex: 1,
        endIndex: 8,
        hasPrev: false,
        hasNext: true,
        baseUrl: '/invoices',
        query: {},
      },
    });
  });

  // 6. New Invoice (Multi-Currency Picker Showcase)
  app.get('/invoices/new', (_req, res) => {
    res.render('pages/invoices/new', {
      title: 'New Invoice',
      invoiceNumber: 'INV-2026-0219',
      clients: DEMO_CLIENTS,
      projects: DEMO_PROJECTS,
      preselectedProjectId: 'prj-labs',
      tenantDefaultCurrency: 'USD',
      tenantVatRegistered: true,
      defaultTaxType: 'EXEMPT',
      defaultPricingMode: 'EXCLUSIVE',
    });
  });

  // 7. Quotation Detail (Hero of /free-quotation-generator!)
  app.get('/quotations/qt-0109', (_req, res) => {
    res.render('pages/quotations/show', {
      title: 'Quotation QT-2026-0109',
      quotation: {
        id: 'qt-0109',
        quotation_number: 'QT-2026-0109',
        title: 'Showroom Booking Platform & 3D Specifier',
        status: 'SENT',
        currency: 'GBP',
        issue_date: '2026-12-12',
        created_at: '2026-12-12T08:40:00Z',
        updated_at: '2026-12-12T08:40:00Z',
        valid_until: '2027-01-11',
        subtotal: '7640',
        tax_amount: '0',
        discount_amount: '0',
        total_amount: '7640',
        tax_type: 'EXEMPT',
        pricing_mode: 'EXCLUSIVE',
        template: 'corporate',
        custom_color: '#1e3a5f',
        project_code: 'PRJ-2026-025',
        client_name: 'Alder & Finch Interiors',
        client_address: '24 Clifton Arcade, Boyces Ave',
        client_city: 'Bristol, United Kingdom',
        client_email: 'finance@alderfinch.example',
        client_phone: '+44 117 496 0284',
        client_kra_pin: 'GB-384910244',
        tenant_name: DEMO_TENANT.name,
        tenant_address: DEMO_TENANT.address,
        tenant_email: DEMO_TENANT.email,
        tenant_phone: DEMO_TENANT.phone,
        tenant_kra_pin: DEMO_TENANT.kraPin,
        tenant_logo_url: DEMO_TENANT.logoUrl,
        tenant_primary_color: '#1e3a5f',
        tenant_invoice_template: 'corporate',
        tenant_default_currency: 'KES',
        tenant_payment_options: [DEMO_TENANT.paymentOptions[1]],
        notes: 'Includes 2 rounds of interactive prototype reviews and handover training for your Bristol showroom team.',
        terms: '50% mobilization upon approval; 50% on UAT sign-off. Quotation valid for 30 days.',
      },
      items: [
        { description: 'Trade Showroom Appointment Scheduler & Calendar Sync', quantity: 1, unit_price: 2950, line_total: 2950 },
        { description: 'Interactive Material & Finish Swatch Catalogue (120 SKUs)', quantity: 1, unit_price: 3200, line_total: 3200 },
        { description: 'Automated PDF Spec Sheet Generator for Interior Designers', quantity: 1, unit_price: 1090, line_total: 1090 },
        { description: 'Deployment, SSL Hardening & Staff Onboarding (5 hrs)', quantity: 5, unit_price: 80, line_total: 400 },
      ],
      isDocLocked: false,
    });
  });

  // 8. New Quotation Builder
  app.get('/quotations/new', (_req, res) => {
    res.render('pages/quotations/new', {
      title: 'New Quotation',
      quotationNumber: 'QT-2026-0112',
      clients: DEMO_CLIENTS,
      projects: DEMO_PROJECTS,
      preselectedProjectId: 'prj-solar',
      tenantDefaultCurrency: 'KES',
      tenantVatRegistered: true,
      defaultTaxType: 'VAT_16',
      defaultPricingMode: 'EXCLUSIVE',
    });
  });

  // 9. Project Detail (Overview & Interactive Gantt Chart)
  const DEMO_ASSET_STATUS_LABELS = {
    AVAILABLE: 'Available',
    ASSIGNED: 'In use',
    UNDER_MAINTENANCE: 'Under maintenance',
    RETURNED_TO_CLIENT: 'Returned to client',
    RETIRED: 'Retired',
    LOST_DAMAGED: 'Lost / damaged',
  };
  const DEMO_ASSETS = [
    { id: 'ast-1', name: 'Temperature data logger', assetTag: 'RVC-0142', serialNumber: 'TL4-88213', modelName: 'TL-400', manufacturer: 'Testo', category: 'Sensors', labels: ['Cold room'], ownership: 'CLIENT', clientId: 'cli-coldchain', clientName: 'Rift Valley ColdChain Ltd', pendingClientName: null, projectCode: 'PRJ-2026-019', assignedUserName: 'Daniel Ochieng', expectedReturnDate: '2027-01-24', status: 'ASSIGNED' },
    { id: 'ast-2', name: 'Site survey laptop', assetTag: 'AST-0007', serialNumber: '5CG2481KQ7', modelName: 'EliteBook 840 G9', manufacturer: 'HP', category: 'IT equipment', labels: ['Field kit'], ownership: 'TENANT', clientId: null, clientName: null, pendingClientName: null, projectCode: 'PRJ-2026-019', assignedUserName: 'Wanjiru Kamau', expectedReturnDate: null, status: 'ASSIGNED' },
    { id: 'ast-8', name: 'LoRaWAN gateway kit (x2)', assetTag: 'AST-0014', serialNumber: 'RAK-7289-410', modelName: 'WisGate Edge Pro', manufacturer: 'RAKwireless', category: 'Networking', labels: ['Cold room', 'Field kit'], ownership: 'TENANT', clientId: null, clientName: null, pendingClientName: null, projectCode: 'PRJ-2026-019', assignedUserName: 'Chidi Nwosu', expectedReturnDate: null, status: 'ASSIGNED' },
    { id: 'ast-3', name: 'Handheld barcode scanner', assetTag: 'BML-SC-031', serialNumber: '21354B0402', modelName: 'TC52', manufacturer: 'Zebra', category: 'Scanners', labels: ['Port'], ownership: 'CLIENT', clientId: 'cli-bluehaven', clientName: 'Bluehaven Marine Logistics', pendingClientName: null, projectCode: 'PRJ-2026-021', assignedUserName: 'Chidi Nwosu', expectedReturnDate: '2027-02-05', status: 'ASSIGNED' },
    { id: 'ast-4', name: 'Smart meter test bench', assetTag: 'AST-0011', serialNumber: 'MTB-2024-118', modelName: 'MTB-3', manufacturer: 'Landis+Gyr', category: 'Test equipment', labels: [], ownership: 'TENANT', clientId: null, clientName: null, pendingClientName: null, projectCode: 'PRJ-2026-022', assignedUserName: null, expectedReturnDate: null, status: 'AVAILABLE' },
    { id: 'ast-5', name: 'Wireless PA system', assetTag: 'LEA-PA-04', serialNumber: 'EW-D-58114', modelName: 'EW-D', manufacturer: 'Sennheiser', category: 'Audio-visual', labels: ['Events'], ownership: 'CLIENT', clientId: null, clientName: null, pendingClientName: 'Lakeside Events & AV', projectCode: 'PRJ-2026-024', assignedUserName: 'Amina Hassan', expectedReturnDate: '2027-03-10', status: 'ASSIGNED' },
    { id: 'ast-6', name: 'Showroom display tablet', assetTag: 'AFI-TAB-02', serialNumber: 'R52W70ABC1', modelName: 'Galaxy Tab S9', manufacturer: 'Samsung', category: 'IT equipment', labels: [], ownership: 'CLIENT', clientId: 'cli-alder', clientName: 'Alder & Finch Interiors', pendingClientName: null, projectCode: 'PRJ-2026-018', assignedUserName: null, expectedReturnDate: null, status: 'RETURNED_TO_CLIENT' },
    { id: 'ast-7', name: 'Thermal imaging camera', assetTag: 'AST-0004', serialNumber: 'FLIR-E8-77310', modelName: 'E8-XT', manufacturer: 'FLIR', category: 'Test equipment', labels: ['Field kit'], ownership: 'TENANT', clientId: null, clientName: null, pendingClientName: null, projectCode: null, assignedUserName: null, expectedReturnDate: null, status: 'UNDER_MAINTENANCE' },
  ];

  app.get('/expenses/quotable', (_req, res) => {
    res.json({ success: true, items: [] });
  });

  app.get('/projects/prj-telemetry', (_req, res) => {
    res.render('pages/projects/show', {
      title: 'Cold-Room Telemetry Portal',
      project: DEMO_PROJECTS[0],
      tasks: DEMO_GANTT_TASKS,
      projectAssets: DEMO_ASSETS.filter((a) => a.projectCode === 'PRJ-2026-019'),
      assetStatusLabels: DEMO_ASSET_STATUS_LABELS,
      documents: [
        { id: 'doc-1', name: 'Nakuru_ColdRoom_Architecture_v2.pdf', file_size: 2480000, mime_type: 'application/pdf', created_at: '2026-11-18' },
        { id: 'doc-2', name: 'Sensor_Calibration_Checklist.xlsx', file_size: 420000, mime_type: 'application/vnd.ms-excel', created_at: '2026-12-03' },
      ],
      teamMembers: DEMO_TEAM.slice(0, 5).map((m) => ({
        user_id: m.id,
        first_name: m.first_name,
        last_name: m.last_name,
        email: m.email,
        role: m.role,
      })),
      availableUsers: DEMO_TEAM,
      assignableUsers: DEMO_TEAM,
      invoices: [DEMO_INVOICES[0]],
      quotations: [
        { id: 'qt-0098', quotation_number: 'QT-2026-0098', status: 'CONVERTED', total_amount: '1450000', valid_until: '2026-11-30' },
      ],
      expenses: [
        { id: 'exp-1', description: 'LoRaWAN Industrial Gateways (x4)', amount: '164000', expense_date: '2026-11-19', category: 'Hardware' },
      ],
      canModifyTasks: true,
      collaboration: {
        participants: [
          { id: 'cp-1', access_role: 'CLIENT', name: 'Samuel Kiprotich', email: 's.kiprotich@rvcoldchain.example' },
        ],
        invites: [],
        activity: [],
        feedback: [],
        unreadFeedbackCount: 0,
      },
    });
  });

  // 10. Operations Calendar + API events
  app.get('/calendar', (_req, res) => {
    res.render('pages/calendar/index', {
      title: 'Operations Calendar',
      canManageCalendar: true,
      metrics: {
        overdueCount: 1,
        todayCount: 3,
        next7DaysCount: 8,
        thisMonthCount: 19,
      },
      integrations: {
        google: {
          connected: true,
          oauthConfigured: true,
          externalEmail: 'wanjiru@savannacraft.co.ke',
          lastSyncedAt: '2026-12-15T08:15:00Z',
        },
        feed: {
          icalHttpsUrl: 'https://projects.freestylecodetechnologies.com/calendar/feed/demo-token.ics',
          webcalUrl: 'webcal://projects.freestylecodetechnologies.com/calendar/feed/demo-token.ics',
          includeProjects: true,
          includeTasks: true,
          includeInvoices: true,
          includeMaintenance: true,
          includeCustom: true,
        },
      },
      projects: DEMO_PROJECTS,
      clients: DEMO_CLIENTS,
    });
  });

  app.get('/calendar/api/events', (_req, res) => {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    const isoDay = (dayOffset: number) => {
      const d = new Date(y, m, Math.min(28, Math.max(1, dayOffset)));
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const todayDay = now.getDate();

    const events = [
      { id: 'ev-1', title: 'Task due: Telemetry SMS alerts', type: 'TASK', categoryLabel: 'Task Deadline', dateIso: isoDay(todayDay), allDay: true, detail: 'Cold-Room Telemetry Portal · Chidi Nwosu', link: '/projects/prj-telemetry' },
      { id: 'ev-2', title: 'Invoice due: INV-2026-0217 ($8,450)', type: 'INVOICE', categoryLabel: 'Invoice Due Date', dateIso: isoDay(todayDay), allDay: true, detail: 'Northstar Clinical Labs · Austin, USA', link: '/invoices/inv-0217' },
      { id: 'ev-3', title: 'Client UAT walkthrough (Bristol)', type: 'CUSTOM', categoryLabel: 'Meeting', dateIso: isoDay(todayDay), allDay: false, detail: 'Alder & Finch Interiors showroom handover review.', link: '/calendar' },
      { id: 'ev-4', title: 'Milestone: Billing SLA review', type: 'PROJECT', categoryLabel: 'Project Milestone', dateIso: isoDay(Math.min(28, todayDay + 3)), allDay: true, detail: 'Microgrid Customer Billing Suite · Crestline Solar', link: '/projects/prj-solar' },
      { id: 'ev-5', title: 'Maintenance SLA: Crestline Solar', type: 'MAINTENANCE', categoryLabel: 'Maintenance Renewal', dateIso: isoDay(Math.min(28, todayDay + 6)), allDay: true, detail: 'Quarterly cloud hosting & support retainer (KES 145,000)', link: '/maintenance' },
      { id: 'ev-6', title: 'Invoice due: INV-2026-0218 (KES 384k)', type: 'INVOICE', categoryLabel: 'Invoice Due Date', dateIso: isoDay(Math.min(28, todayDay + 10)), allDay: true, detail: 'Rift Valley ColdChain Ltd · Balance due', link: '/invoices/inv-0218' },
      { id: 'ev-7', title: 'Task due: Compliance PDF reports', type: 'TASK', categoryLabel: 'Task Deadline', dateIso: isoDay(Math.min(28, todayDay + 12)), allDay: true, detail: 'Cold-Room Telemetry Portal · Amina Hassan', link: '/projects/prj-telemetry' },
      { id: 'ev-8', title: 'Project kickoff: Northstar Labs', type: 'PROJECT', categoryLabel: 'Project Start', dateIso: isoDay(Math.max(2, todayDay - 5)), allDay: true, detail: 'Diagnostic Sample Chain Tracker ($18,500)', link: '/projects/prj-labs' },
      { id: 'ev-9', title: 'Invoice paid: Verbena Atelier (€5,920)', type: 'INVOICE', categoryLabel: 'Invoice Due Date', dateIso: isoDay(Math.max(4, todayDay - 2)), allDay: true, detail: 'Munich wholesale portal milestone', link: '/invoices/inv-0216' },
      { id: 'ev-10', title: 'Maintenance SLA: Bluehaven Marine', type: 'MAINTENANCE', categoryLabel: 'Maintenance Renewal', dateIso: isoDay(Math.min(28, todayDay + 14)), allDay: true, detail: 'Monthly dispatch server SLA (AED 4,800)', link: '/maintenance' },
    ];

    res.json({
      success: true,
      events,
      metrics: {
        overdueCount: 1,
        todayCount: 3,
        next7DaysCount: 8,
        thisMonthCount: 19,
      },
    });
  });

  // 11. Team & Role Permissions
  // Project assets register (equipment yours or issued by clients)
  app.get('/assets', (_req, res) => {
    const demoAssets = DEMO_ASSETS;
    res.render('pages/assets/index', {
      title: 'Assets',
      assets: demoAssets,
      total: demoAssets.length,
      stats: { total: 24, in_use: 15, client_held: 9, client_unlinked: 1 },
      projects: DEMO_PROJECTS.map((p) => ({ id: p.id, code: p.code, name: p.name })),
      clients: DEMO_CLIENTS.map((c) => ({ id: c.id, name: c.name })),
      assetLabels: ['Cold room', 'Events', 'Field kit', 'Port'],
      assetStatuses: ['AVAILABLE', 'ASSIGNED', 'UNDER_MAINTENANCE', 'RETURNED_TO_CLIENT', 'RETIRED', 'LOST_DAMAGED'],
      manualStatuses: ['AVAILABLE', 'UNDER_MAINTENANCE', 'RETIRED', 'LOST_DAMAGED'],
      assetStatusLabels: DEMO_ASSET_STATUS_LABELS,
      assetConditions: ['NEW', 'GOOD', 'FAIR', 'POOR', 'DAMAGED'],
      assetConditionLabels: { NEW: 'New', GOOD: 'Good', FAIR: 'Fair', POOR: 'Poor', DAMAGED: 'Damaged' },
      filters: { search: '', ownership: '', status: '', projectId: '', clientId: '', label: '' },
      query: {},
      pagination: {
        page: 1, totalPages: 1, pages: [1], total: demoAssets.length, startIndex: 1, endIndex: demoAssets.length,
        hasPrev: false, hasNext: false, baseUrl: '/assets', query: {},
      },
    });
  });

  app.get('/team', (_req, res) => {
    res.render('pages/team/index', {
      title: 'Team',
      members: DEMO_TEAM,
      payouts: [],
      filters: { search: '', startDate: '', endDate: '', role: '' },
      pagination: {
        page: 1,
        totalPages: 1,
        pages: [1],
        total: DEMO_TEAM.length,
        startIndex: 1,
        endIndex: DEMO_TEAM.length,
        hasPrev: false,
        hasNext: false,
        baseUrl: '/team',
        query: {},
      },
    });
  });

  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Failed to bind ephemeral preview server');
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function waitForPageReady(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const doc = (globalThis as any).document;
    if (doc && doc.fonts && doc.fonts.ready) {
      await doc.fonts.ready;
    }
  });
  await new Promise((r) => setTimeout(r, 350));
}

async function captureAll(): Promise<void> {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const { server, baseUrl } = await createPreviewServer();
  let browser: Browser | null = null;

  try {
    const chromePath = resolveChromeBinary();
    browser = await puppeteer.launch({
      executablePath: chromePath,
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
    });

    const page = await browser.newPage();
    // Dismiss cookie notice cleanly before any navigation
    await page.setCookie({
      name: 'pm_cookie_consent',
      value: 'accepted',
      url: baseUrl,
      path: '/',
    });

    const onlyFilter = process.argv.find((a) => a.startsWith('--only='))?.slice('--only='.length) || '';
    const snap = async (
      filename: string,
      opts: {
        url: string;
        width: number;
        height: number;
        dpr?: number;
        type?: 'webp' | 'png';
        quality?: number;
        beforeCapture?: () => Promise<void>;
        clipSelector?: string;
        clipRect?: { x: number; y: number; width: number; height: number };
      }
    ) => {
      if (onlyFilter && !filename.includes(onlyFilter)) {
        return;
      }
      await page.setViewport({
        width: opts.width,
        height: opts.height,
        deviceScaleFactor: opts.dpr ?? 2,
      });
      await page.goto(`${baseUrl}${opts.url}`, { waitUntil: 'networkidle0', timeout: 25000 });
      await waitForPageReady(page);
      if (opts.beforeCapture) {
        await opts.beforeCapture();
        await new Promise((r) => setTimeout(r, 250));
      }

      const outPath = path.join(OUTPUT_DIR, path.basename(filename));
      if (!outPath.startsWith(OUTPUT_DIR + path.sep)) {
        throw new Error(`Invalid output path: ${filename}`);
      }

      const screenshotOpts: ScreenshotOptions = {
        path: outPath,
        type: opts.type || 'webp',
      };
      if ((opts.type || 'webp') === 'webp') {
        screenshotOpts.quality = opts.quality ?? 88;
      }

      if (opts.clipSelector) {
        const el = await page.$(opts.clipSelector);
        if (!el) throw new Error(`Selector not found: ${opts.clipSelector}`);
        await el.screenshot(screenshotOpts);
      } else if (opts.clipRect) {
        screenshotOpts.clip = opts.clipRect;
        await page.screenshot(screenshotOpts);
      } else {
        await page.screenshot(screenshotOpts);
      }
      const stat = fs.statSync(outPath);
      console.log(`Captured ${filename} (${Math.round(stat.size / 1024)} KB)`);
    };

    // 1. Workspace Dashboard
    await snap('dashboard.webp', {
      url: '/dashboard',
      width: 1360,
      height: 820,
    });

    // 1b. Open Graph / Social Share Preview PNG (1200x630 exact)
    await snap('og-preview.png', {
      url: '/dashboard',
      width: 1200,
      height: 630,
      dpr: 1,
      type: 'png',
    });

    // 2. Client Payment Portal (/pay/:token)
    await snap('payment-portal.webp', {
      url: '/pay/8c4a21f9e30b7d12',
      width: 1180,
      height: 790,
    });

    // 3. Invoice Detail with Share Payment Link Modal open
    await snap('invoice-share-link.webp', {
      url: '/invoices/inv-0218',
      width: 1280,
      height: 820,
      beforeCapture: async () => {
        await page.click('#btnShareClientPayLink');
      },
    });

    // 4. Real Outgoing Client Email (from EmailService)
    await snap('invoice-email.webp', {
      url: '/demo-email/invoice',
      width: 740,
      height: 760,
      clipSelector: '.inbox-shell',
    });

    // 5. Templates & Branding Customizer + Creative Teal EUR Invoice
    await snap('templates-branding.webp', {
      url: '/invoices/inv-0216',
      width: 1340,
      height: 920,
      beforeCapture: async () => {
        await page.evaluate(() => {
          const doc = (globalThis as any).document;
          const win = (globalThis as any).window;
          const tplBtn = doc.querySelector('.template-btn[data-template="creative"]');
          if (tplBtn) tplBtn.click();
          const swatch = doc.querySelector('.color-swatch[data-color="#0891B2"]');
          if (swatch) swatch.click();
          const bar = doc.querySelector('.doc-customizer-bar');
          if (bar) {
            const top = bar.getBoundingClientRect().top + win.scrollY - 78;
            win.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
          }
        });
      },
    });

    // 6. Multi-Currency Invoice Editor with Searchable 160-Currency Dropdown Open
    await snap('multi-currency.webp', {
      url: '/invoices/new',
      width: 1260,
      height: 820,
      beforeCapture: async () => {
        await page.evaluate(() => {
          const doc = (globalThis as any).document;
          const Evt = (globalThis as any).Event;
          const clientSel = doc.getElementById('clientId');
          if (clientSel) {
            clientSel.value = 'cli-northstar';
            clientSel.dispatchEvent(new Evt('change', { bubbles: true }));
            const clientTriggerText = clientSel.closest('.ss-wrapper')?.querySelector('.ss-trigger-text');
            if (clientTriggerText) clientTriggerText.textContent = 'Northstar Clinical Labs (EIN 84-2910455)';
          }
          const title = doc.getElementById('title');
          if (title) title.value = 'Diagnostic Sample Chain Tracker — Milestone 1';
          const desc = doc.querySelector('input[name="itemDescriptions"]');
          const qty = doc.querySelector('input[name="itemQuantities"]');
          const price = doc.querySelector('input[name="itemUnitPrices"]');
          if (desc) desc.value = 'Cloud API Integration & Barcode Custody Dashboard';
          if (qty) qty.value = '1';
          if (price) {
            price.value = '8450';
            price.dispatchEvent(new Evt('input', { bubbles: true }));
          }
          const curSelect = doc.getElementById('documentCurrency');
          const wrapper = curSelect ? curSelect.closest('.ss-wrapper') : null;
          if (wrapper) {
            wrapper.scrollIntoView({ behavior: 'instant', block: 'center' });
            const trigger = wrapper.querySelector('.ss-trigger');
            if (trigger) trigger.click();
          }
        });
      },
    });

    // 7. Project Overview & Tasks (capture BEFORE Gantt so sessionStorage tab stays clean)
    await snap('project-overview.webp', {
      url: '/projects/prj-telemetry',
      width: 1380,
      height: 840,
      beforeCapture: async () => {
        await page.click('button[data-proj-tab="tasks"]');
        await new Promise((r) => setTimeout(r, 250));
      },
    });

    // 8. Interactive Gantt Chart (live project-gantt.js, Month zoom showing full schedule cleanly)
    await snap('gantt-chart.webp', {
      url: '/projects/prj-telemetry',
      width: 1380,
      height: 840,
      beforeCapture: async () => {
        await page.click('button[data-proj-tab="gantt"]');
        await new Promise((r) => setTimeout(r, 350));
        await page.evaluate(() => {
          const doc = (globalThis as any).document;
          const win = (globalThis as any).window;
          const monthBtn = doc.querySelector('.gantt-zoom-btn[data-gantt-zoom="month"]');
          if (monthBtn) monthBtn.click();
          const sec = doc.getElementById('projectGanttSection');
          if (sec) {
            const top = sec.getBoundingClientRect().top + win.scrollY - 76;
            win.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
          }
        });
        await new Promise((r) => setTimeout(r, 350));
      },
    });

    // 9. Document History (Multi-currency Invoices Directory)
    await snap('document-history.webp', {
      url: '/invoices',
      width: 1660,
      height: 860,
    });

    // 10. Quotation Detail + One-Click Convert to Invoice + Template Customizer
    await snap('quotation-detail.webp', {
      url: '/quotations/qt-0109',
      width: 1340,
      height: 920,
      beforeCapture: async () => {
        await page.evaluate(() => {
          const doc = (globalThis as any).document;
          const tplBtn = doc.querySelector('.template-btn[data-template="corporate"]');
          if (tplBtn) tplBtn.click();
          const swatch = doc.querySelector('.color-swatch[data-color="#2563EB"]');
          if (swatch) swatch.click();
        });
      },
    });

    // 11. Quotation Builder (Pre-filled realistic quote with live VAT calculation)
    await snap('quotation-builder.webp', {
      url: '/quotations/new',
      width: 1280,
      height: 860,
      beforeCapture: async () => {
        await page.evaluate(() => {
          const doc = (globalThis as any).document;
          const win = (globalThis as any).window;
          const Evt = (globalThis as any).Event;
          const clientSel = doc.getElementById('clientId');
          if (clientSel) {
            clientSel.value = 'cli-crestline';
            clientSel.dispatchEvent(new Evt('change', { bubbles: true }));
          }
          const title = doc.getElementById('title');
          if (title) title.value = 'Microgrid Customer Billing & M-Pesa Portal Proposal';
          const addBtn = doc.getElementById('btn-add-line-item');
          if (addBtn) {
            addBtn.click();
            addBtn.click();
          }
          const descs = doc.querySelectorAll('input[name="itemDescriptions"]');
          const qtys = doc.querySelectorAll('input[name="itemQuantities"]');
          const prices = doc.querySelectorAll('input[name="itemUnitPrices"]');
          const rows = [
            ['Smart Meter Data Ingestion & Tariff Engine', '1', '680000'],
            ['M-Pesa Paybill C2B Auto-Reconciliation & Alerts', '1', '420000'],
            ['Field Technician Mobile App & Training (3 Days)', '3', '85000'],
          ];
          rows.forEach(([d, q, p], idx) => {
            if (descs[idx]) descs[idx].value = d;
            if (qtys[idx]) qtys[idx].value = q;
            if (prices[idx]) {
              prices[idx].value = p;
              prices[idx].dispatchEvent(new Evt('input', { bubbles: true }));
            }
          });
          const summary = doc.querySelector('.invoice-live-summary');
          if (summary) summary.scrollIntoView({ behavior: 'instant', block: 'end' });
          win.scrollBy(0, 32);
        });
      },
    });

    // 12. Operations Calendar & Google/iCal Integrations
    await snap('calendar-sync.webp', {
      url: '/calendar',
      width: 1400,
      height: 840,
      beforeCapture: async () => {
        await new Promise((r) => setTimeout(r, 600));
      },
    });

    // 13. Team & Role-Based Permissions
    await snap('team-permissions.webp', {
      url: '/team',
      width: 1480,
      height: 780,
    });

    // 14. Project assets register (own and client-issued equipment)
    await snap('project-assets.webp', {
      url: '/assets',
      width: 1480,
      height: 820,
    });

    console.log(`\nAll marketing screenshots saved to ${OUTPUT_DIR}`);
  } finally {
    if (browser) await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

captureAll()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Failed to capture marketing screenshots:', err);
    process.exit(1);
  });
