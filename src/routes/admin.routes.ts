// ══════════════════════════════════════════════════════════════════════
// Admin Routes (Platform Management)
// Restricted strictly to SUPER_ADMIN
// ══════════════════════════════════════════════════════════════════════

import { Router } from 'express';
import adminController from '../controllers/AdminController';
import auditController from '../controllers/AuditController';
import analyticsController from '../controllers/AnalyticsController';
import { requireAuth } from '../middleware/auth';
import { requireSuperAdmin } from '../middleware/rbac';
import { limiters } from '../middleware/rateLimit';
import { queueController } from '../controllers/QueueController';
import { adminMessagingController as msg } from '../controllers/AdminMessagingController';
import { platformMaintenanceController as maint } from '../controllers/PlatformMaintenanceController';
import adminPaymentSharingController from '../controllers/AdminPaymentSharingController';

const router = Router();

// Apply authentication and super admin guard to all admin routes
router.use(requireAuth, requireSuperAdmin);

// Tenants Management & Account Control
router.get('/tenants', adminController.listTenants);
router.get('/tenants/new', adminController.showNewTenant);
router.post('/tenants/new', adminController.handleCreateTenant);
router.post('/tenants/:id/suspend', adminController.suspendTenant);
router.post('/tenants/:id/activate', adminController.activateTenant);
router.post('/tenants/:id/toggle-whitelist', adminController.toggleTenantWhitelist);
router.post('/tenants/:id/subscription', adminController.updateTenantSubscription);
router.post('/tenants/scan-subscriptions', adminController.scanSubscriptions);

// Background job queue monitoring (JSON)
router.get('/queue', queueController.stats);
router.post('/queue/retry', queueController.retry);

// Subscription Plans Management
router.get('/plans', adminController.listPlans);
router.post('/plans', adminController.createPlan);
router.post('/plans/:id', adminController.updatePlan);
router.post('/plans/:id/toggle', adminController.togglePlanStatus);

// Platform Payment Gateways Configuration
router.get('/payment-settings', adminController.getPaymentSettings);
router.post('/payment-settings', adminController.updatePaymentSettings);
router.post('/payment-settings/register-c2b', adminController.registerPlatformC2b);

// Shared payment channels (tenants collecting through the platform's gateway accounts)
router.get('/payment-sharing', adminPaymentSharingController.index);
router.post('/payment-sharing/:tenantId/grant', adminPaymentSharingController.setGrant);
router.get('/payment-sharing/collections', adminPaymentSharingController.collections);
router.post('/payment-sharing/collections/payout', adminPaymentSharingController.markPaidOut);

// Platform Email (SMTP) & WhatsApp Business API Configuration
router.get('/notifications', adminController.getNotificationSettings);
router.post('/notifications', adminController.updateNotificationSettings);
router.post('/notifications/test-email', limiters.outboundMessaging, adminController.testPlatformEmail);
router.post('/notifications/test-whatsapp', limiters.outboundMessaging, adminController.testPlatformWhatsapp);
// TODO(security): Enforce CSRF synchronizer token when global CSRF middleware is enabled
router.post('/notifications/whatsapp-webhook/rotate', adminController.rotatePlatformWhatsappWebhook);

// Platform SMS providers, pricing & usage
router.get('/sms', msg.smsIndex);
router.post('/sms', msg.smsUpdate);
router.post('/sms/test', limiters.outboundMessaging, msg.smsTest);

// Email broadcasts (promotions, notices, changelog)
router.get('/broadcasts', msg.broadcastsIndex);
router.get('/broadcasts/new', msg.broadcastNew);
router.post('/broadcasts/new', msg.broadcastSave);
router.post('/broadcasts/audience-count', msg.broadcastAudienceCount);
router.post('/broadcasts/render-preview', msg.broadcastRenderPreview);
router.post('/broadcasts/test', limiters.outboundMessaging, msg.broadcastTest);
router.get('/broadcasts/:id', msg.broadcastShow);
router.get('/broadcasts/:id/edit', msg.broadcastEdit);
router.post('/broadcasts/:id/edit', msg.broadcastSave);
router.get('/broadcasts/:id/preview', msg.broadcastPreview);
router.get('/broadcasts/:id/export', msg.broadcastExport);
router.post('/broadcasts/:id/:action', msg.broadcastAction);

// Scheduled platform maintenance (banner, optional edit lockdown, optional email notice)
router.get('/maintenance', maint.index);
router.get('/maintenance/health', maint.health);
router.get('/maintenance/new', maint.showNew);
router.post('/maintenance/new', maint.save);
router.post('/maintenance/render-preview', maint.renderPreview);
router.post('/maintenance/audience-count', maint.audienceCount);
router.post('/maintenance/test', limiters.outboundMessaging, maint.sendTest);
router.get('/maintenance/:id/edit', maint.showEdit);
router.post('/maintenance/:id/edit', maint.save);
router.post('/maintenance/:id/:action', maint.action);

// Platform Analytics (traffic, tenant usage, billing & payment exports)
router.get('/analytics', analyticsController.index);
router.get('/analytics/export', analyticsController.export);

// System Error Diagnostics
router.get('/error-logs', auditController.errorLogs);

export default router;
