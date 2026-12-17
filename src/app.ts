// ══════════════════════════════════════════════════════════════════════
// PM & ERP SaaS - Express Application Entry Point
// Multi-Tenant Project Management, Invoicing & ERP System
// ══════════════════════════════════════════════════════════════════════

import { resolveDocumentPaymentOptions, buildMpesaPaymentLine } from './utils/paymentOptions';
import express from 'express';
import path from 'path';
import fs from 'fs';
import session from 'express-session';
import cookieParser from 'cookie-parser';
import flash from 'connect-flash';
import expressLayouts from 'express-ejs-layouts';
import helmet from 'helmet';
import cors from 'cors';
import morgan from 'morgan';
import compression from 'compression';
import connectPgSimple from 'connect-pg-simple';

import appConfig from './config/app';
import { pool } from './config/database';
import logger from './utils/logger';
import { notFoundHandler, globalErrorHandler } from './middleware/errorHandler';
import authRoutes from './routes/auth.routes';
import dashboardRoutes from './routes/dashboard.routes';
import adminRoutes from './routes/admin.routes';
import projectRoutes from './routes/project.routes';
import clientRoutes from './routes/client.routes';
import invoiceRoutes from './routes/invoice.routes';
import quotationRoutes from './routes/quotation.routes';
import expenseRoutes from './routes/expense.routes';
import assetRoutes from './routes/asset.routes';
import accountingRoutes from './routes/accounting.routes';
import teamRoutes from './routes/team.routes';
import maintenanceRoutes from './routes/maintenance.routes';
import calendarRoutes from './routes/calendar.routes';
import calendarController from './controllers/CalendarController';
import settingsRoutes from './routes/settings.routes';
import auditRoutes from './routes/audit.routes';
import profileRoutes from './routes/profile.routes';
import paymentPortalRoutes from './routes/paymentPortal.routes';
import notificationRoutes from './routes/notification.routes';
import searchRoutes from './routes/search.routes';
import { inviteRouter, workspaceRouter } from './routes/workspace.routes';
import { handleDarajaDocUnlockCallback } from './services/docUnlock.service';
import {
  handleDarajaC2bValidation,
  handleDarajaC2bConfirmation,
  handleDarajaTenantStkCallback,
} from './services/mpesaC2b.service';
import {
  handlePlatformC2bValidation,
  handlePlatformC2bConfirmation,
  handlePlatformSubscriptionStkCallback,
} from './services/platformMpesaC2b.service';
import PaystackBillingService from './services/paystackBilling.service';
import {
  handlePlatformWhatsappWebhookVerify,
  handlePlatformWhatsappWebhookEvent,
  handleTenantWhatsappWebhookVerify,
  handleTenantWhatsappWebhookEvent,
  whatsappWebhookVerifyRateLimiter,
  whatsappWebhookEventRateLimiter,
} from './services/whatsappWebhook.service';
import subscriptionRoutes from './routes/subscription.routes';
import marketingRoutes from './routes/marketing.routes';
import docsRoutes from './routes/docs.routes';
import { DocsService } from './services/docs.service';
import { seoHeaders } from './middleware/seo';
import broadcastPublicRoutes from './routes/broadcastPublic.routes';
import { registerStaticAssetMiddleware } from './utils/staticAssets';
import {
  formatCurrency,
  POPULAR_CURRENCIES,
  OTHER_WORLD_CURRENCIES,
} from './utils/currencies';
import { pricingCurrencyMiddleware } from './utils/pricingCurrency';
import { analyticsTrackerMiddleware, handleConsent, flushAnalyticsBuffer } from './services/analyticsTracker.service';
import { crossSiteRequestGuard } from './middleware/requestOrigin';
import { platformMaintenance } from './middleware/platformMaintenance';
import { PlatformMaintenanceService } from './services/platformMaintenance.service';
import { limiters } from './middleware/rateLimit';
import { runSecurityConfigChecks } from './config/securityChecks';
import { ensureBackgroundJobsSchema } from './scripts/migrate_background_jobs';
import type { StartedWorker } from './worker';
import { handleTenantPaystackWebhook } from './services/tenantGateway.service';

runSecurityConfigChecks();

const app = express();
const PgSession = connectPgSimple(session);

// Trust first proxy in production (e.g. Nginx, Cloudflare, Traefik)
app.set('trust proxy', 1);

// ──────────────────────────────────────────────
// View Engine Configuration
// ──────────────────────────────────────────────

const srcViewsDir = path.join(__dirname, '..', 'src', 'views');
const localViewsDir = path.join(__dirname, 'views');
const viewsDir = (fs.existsSync(srcViewsDir) && process.env.NODE_ENV !== 'production')
  ? srcViewsDir
  : (fs.existsSync(localViewsDir) ? localViewsDir : srcViewsDir);

app.set('view engine', 'ejs');
app.set('views', viewsDir);
app.use(expressLayouts);
app.set('layout', 'layouts/main');
app.set('layout extractScripts', true);
app.set('layout extractStyles', true);

// ──────────────────────────────────────────────
// Core Middleware Stack
// ──────────────────────────────────────────────

// Security headers
app.use(
  helmet({
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://unicons.iconscout.com', 'https://cdn.jsdelivr.net', 'https://*.paypal.com', 'https://*.paypalobjects.com'],
        styleSrcAttr: ["'self'", "'unsafe-inline'"],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'https://unicons.iconscout.com'],
        scriptSrc: [
          "'self'",
          'https://cdn.jsdelivr.net',
          'https://www.paypal.com',
          'https://*.paypal.com',
          'https://*.paypalobjects.com',
          'https://js.paystack.co',
          'https://static.cloudflareinsights.com',
          'https://*.cloudflareinsights.com',
          'https://www.gstatic.com',
        ],
        scriptSrcAttr: ["'none'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:', 'https://*.paypalobjects.com', 'https://*.paypal.com'],
        connectSrc: [
          "'self'",
          'https://www.paypal.com',
          'https://*.paypal.com',
          'https://www.sandbox.paypal.com',
          'https://*.paypalobjects.com',
          'https://api.paystack.co',
          'https://checkout.paystack.com',
          'https://cloudflareinsights.com',
          'https://*.cloudflareinsights.com',
          'https://www.gstatic.com',
          'https://fcm.googleapis.com',
          'https://fcmregistrations.googleapis.com',
          'https://firebaseinstallations.googleapis.com',
        ],
        frameSrc: [
          "'self'",
          'https://www.paypal.com',
          'https://*.paypal.com',
          'https://www.sandbox.paypal.com',
          'https://*.paypalobjects.com',
          'https://checkout.paystack.com',
          'https://standard.paystack.co',
        ],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
        // Invoice card payments post to /pay/:token/card, which redirects to Paystack's hosted
        // checkout; browsers apply form-action to that redirect too.
        formAction: ["'self'", 'https://checkout.paystack.com'],
      },
    },
  })
);

// CORS
app.use(cors({ origin: appConfig.appUrl, credentials: true }));

// Compression
app.use(compression());

// Request logging
if (appConfig.nodeEnv === 'development') {
  app.use(morgan('dev'));
}

// Body parsing (preserve rawBody buffer for HMAC webhook signature verification such as Paystack)
app.use(
  express.json({
    limit: '10mb',
    verify: (req: any, _res, buf) => {
      if (buf && buf.length > 0) {
        req.rawBody = buf;
      }
    },
  })
);
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Cookie parsing
app.use(cookieParser(appConfig.sessionSecret));

// Reject state-changing requests coming from other sites (CSRF), before any handler runs
app.use(crossSiteRequestGuard);

// Coarse flood guard on writes (per instance). Provider webhooks under /api/ have their own checks.
app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS' || req.path.startsWith('/api/')) {
    next();
    return;
  }
  limiters.globalWrites(req, res, next);
});

// Geo-aware global pricing display currency (KES for Kenya, USD outside Kenya)
app.use(pricingCurrencyMiddleware(appConfig.nodeEnv === 'production'));

// Keep private areas (tenant data, payment links, uploads) out of search engines
app.use(seoHeaders);

// Static files & PWA assets (serves Webpack-obfuscated public/obfuscated/{js,css,sw.js} in production)
registerStaticAssetMiddleware(app, {
  publicDir: path.join(__dirname, '..', 'public'),
  nodeEnv: appConfig.nodeEnv,
  useObfuscatedOverride: process.env.USE_OBFUSCATED_ASSETS,
});

// ──────────────────────────────────────────────
// Session Configuration (PostgreSQL-backed)
// ──────────────────────────────────────────────

app.use(
  session({
    store: new PgSession({
      pool,
      tableName: 'user_sessions',
      createTableIfMissing: true,
    }),
    secret: appConfig.sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      secure: appConfig.nodeEnv === 'production',
      httpOnly: true,
      maxAge: appConfig.sessionMaxAge,
      sameSite: 'lax',
    },
    name: 'pmerp.sid',
  })
);

// Flash messages
app.use(flash());

// ──────────────────────────────────────────────
// Global Template Variables
// ──────────────────────────────────────────────

app.use((req, res, next) => {
  // Flash messages available in all templates
  res.locals.success = req.flash('success');
  res.locals.error = req.flash('error');
  res.locals.info = req.flash('info');
  res.locals.warning = req.flash('warning');

  // App metadata
  res.locals.appName = appConfig.appName;
  res.locals.appUrl = appConfig.appUrl;
  res.locals.currentYear = new Date().getFullYear();
  res.locals.currentPath = req.path;
  // Help centre article for the current in-app page ("Guide for this page" in the sidebar)
  res.locals.docsHelpUrl = DocsService.helpUrlForPath(req.path);
  // Platform admin guides are restricted; the sidebar shows this one only to platform admins.
  res.locals.docsAdminHelpUrl = DocsService.helpUrlForPath(req.path, { admin: true });

  // Currency helpers available in all templates
  res.locals.formatCurrency = formatCurrency;
  res.locals.resolveDocumentPaymentOptions = resolveDocumentPaymentOptions;
  res.locals.buildMpesaPaymentLine = buildMpesaPaymentLine;
  // Turns enum values such as IN_PROGRESS or TENANT_ADMIN into "In progress" / "Tenant admin"
  res.locals.humanize = (value: unknown): string => {
    const text = String(value ?? '').replace(/_/g, ' ').trim().toLowerCase();
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
  };
  res.locals.popularCurrencies = POPULAR_CURRENCIES;
  res.locals.otherWorldCurrencies = OTHER_WORLD_CURRENCIES;

  // Defaults (overridden by auth/tenant middleware)
  res.locals.isAuthenticated = false;
  res.locals.currentUser = null;
  res.locals.tenant = null;
  res.locals.isSuperAdmin = false;

  next();
});

// ──────────────────────────────────────────────
// Route Registration
// ──────────────────────────────────────────────

// Scheduled platform maintenance: banner state for templates, and (when the admin halts edits)
// refuses create / edit / delete requests from everyone but platform admins.
app.use(platformMaintenance);

// Privacy-aware page view tracking (records after the response finishes)
app.use(analyticsTrackerMiddleware);
// Cookie notice choice (accept / decline analytics cookies)
app.post('/analytics/consent', handleConsent);

// Public routes (no auth required)
app.use('/', marketingRoutes);
app.use('/docs', docsRoutes);
app.use('/auth', authRoutes);
app.use('/pay', paymentPortalRoutes);
app.use('/invite', inviteRouter);
// Email broadcast tracking & unsubscribe (public, token-based)
app.use('/e', broadcastPublicRoutes);
app.get('/calendar/feed/:token', calendarController.publicIcsFeed);
app.post('/api/payments/doc-unlock/stk-callback', handleDarajaDocUnlockCallback);
app.post('/api/payments/doc-unlock/mpesa-callback', handleDarajaDocUnlockCallback);
app.post('/api/payments/stk/callback', handleDarajaTenantStkCallback);
app.post('/api/payments/mpesa/callback', handleDarajaTenantStkCallback);
// Safaricom-compliant C2B URLs (without reserved word "mpesa") + legacy aliases
app.post('/api/payments/c2b/:webhookToken/validate', handleDarajaC2bValidation);
app.post('/api/payments/c2b/:webhookToken/confirm', handleDarajaC2bConfirmation);
app.post('/api/payments/mpesa/c2b/:webhookToken/validation', handleDarajaC2bValidation);
app.post('/api/payments/mpesa/c2b/:webhookToken/confirmation', handleDarajaC2bConfirmation);
app.post('/api/payments/subscription/stk-callback', handlePlatformSubscriptionStkCallback);
app.post('/api/payments/subscription/mpesa-callback', handlePlatformSubscriptionStkCallback);
app.post('/subscription/mpesa-callback', handlePlatformSubscriptionStkCallback);
app.post('/api/payments/platform/c2b/:webhookToken/validate', handlePlatformC2bValidation);
app.post('/api/payments/platform/c2b/:webhookToken/confirm', handlePlatformC2bConfirmation);
app.post('/api/payments/platform/mpesa/c2b/:webhookToken/validation', handlePlatformC2bValidation);
app.post('/api/payments/platform/mpesa/c2b/:webhookToken/confirmation', handlePlatformC2bConfirmation);
app.post('/api/payments/platform/paystack/webhook', PaystackBillingService.handlePaystackWebhook);
app.post('/api/payments/tenant/paystack/:webhookToken/webhook', handleTenantPaystackWebhook);
// Meta WhatsApp Business Cloud API Webhooks (Platform-level & Tenant-custom)
app.get('/api/webhooks/whatsapp/platform/:webhookToken', whatsappWebhookVerifyRateLimiter, handlePlatformWhatsappWebhookVerify);
app.post('/api/webhooks/whatsapp/platform/:webhookToken', whatsappWebhookEventRateLimiter, handlePlatformWhatsappWebhookEvent);
app.get('/api/webhooks/whatsapp/tenant/:webhookToken', whatsappWebhookVerifyRateLimiter, handleTenantWhatsappWebhookVerify);
app.post('/api/webhooks/whatsapp/tenant/:webhookToken', whatsappWebhookEventRateLimiter, handleTenantWhatsappWebhookEvent);

// Protected routes
app.use('/dashboard', dashboardRoutes);
app.use('/admin', adminRoutes);
app.use('/projects', projectRoutes);
app.use('/clients', clientRoutes);
app.use('/invoices', invoiceRoutes);
app.use('/quotations', quotationRoutes);
app.use('/expenses', expenseRoutes);
app.use('/assets', assetRoutes);
app.use('/accounting', accountingRoutes);
app.use('/team', teamRoutes);
app.use('/maintenance', maintenanceRoutes);
app.use('/calendar', calendarRoutes);
app.use('/settings', settingsRoutes);
app.use('/profile', profileRoutes);
app.use('/subscription', subscriptionRoutes);
app.use('/audit-logs', auditRoutes);
app.use('/notifications', notificationRoutes);
app.use('/search', searchRoutes);
app.use('/workspace', workspaceRouter);

// Live maintenance state for open pages (lets a locked page unlock when the admin ends maintenance early)
app.get('/platform-status', async (_req, res) => {
  const live = await PlatformMaintenanceService.getLive();
  res.set('Cache-Control', 'no-store');
  res.json({
    maintenance: Boolean(live.active),
    lockdown: live.lockdown,
    lockdownEndsAt: live.lockdownEndsAt ? live.lockdownEndsAt.toISOString() : null,
  });
});

// Health check
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ──────────────────────────────────────────────
// Process-Wide Error Catchers
// ──────────────────────────────────────────────

process.on('unhandledRejection', (reason: any) => {
  logger.error('Unhandled Promise Rejection', {
    reason: reason?.message || String(reason),
    stack: reason?.stack,
  });
});

process.on('uncaughtException', (err: Error) => {
  logger.fatal('Uncaught Process Exception', {
    message: err.message,
    stack: err.stack,
  });
});

// ──────────────────────────────────────────────
// Error Handling
// ──────────────────────────────────────────────

app.use(notFoundHandler);
app.use(globalErrorHandler);

// ──────────────────────────────────────────────
// Server Startup
// ──────────────────────────────────────────────

const PORT = appConfig.port;

// Background jobs (emails, WhatsApp, receipt PDFs, push, scheduled billing) are processed by a
// worker. By default one runs inside this process so nothing is ever left unprocessed; the PM2
// config sets START_EMBEDDED_WORKER=false on the web app and runs dist/worker.js separately,
// which keeps PDF rendering and slow provider APIs off the web servers. Running several
// embedded workers is safe: jobs are claimed with SKIP LOCKED and cron slots are deduplicated.
const startEmbeddedWorker = process.env.START_EMBEDDED_WORKER !== 'false';
let embeddedWorker: StartedWorker | null = null;

const server = app.listen(PORT, () => {
  logger.info(`🚀 ${appConfig.appName} is running`, {
    port: PORT,
    env: appConfig.nodeEnv,
    url: `http://localhost:${PORT}`,
    embeddedWorker: startEmbeddedWorker,
  });

  ensureBackgroundJobsSchema().catch((err) =>
    logger.error('Could not prepare background job tables', { error: err?.message })
  );

  if (startEmbeddedWorker) {
    // Lazy import keeps worker-only code (cron, handlers) out of web-only processes.
    import('./worker')
      .then(({ startWorker }) => startWorker({ embedded: true }))
      .then((w) => {
        embeddedWorker = w;
      })
      .catch((err) => logger.error('Embedded background worker failed to start', { error: err?.message }));
  }
});

// Graceful shutdown: stop taking connections, let in-flight requests and jobs finish.
let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Received ${signal}, shutting down gracefully`);
  const forceExit = setTimeout(() => process.exit(1), 30_000);
  forceExit.unref();
  server.close();
  try {
    await Promise.allSettled([embeddedWorker?.stop(), flushAnalyticsBuffer()]);
    await pool.end();
  } finally {
    process.exit(0);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

export default app;
