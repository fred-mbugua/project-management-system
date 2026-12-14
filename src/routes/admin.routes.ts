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

// Platform Email (SMTP) & WhatsApp Business API Configuration
router.get('/notifications', adminController.getNotificationSettings);
router.post('/notifications', adminController.updateNotificationSettings);
router.post('/notifications/test-email', limiters.outboundMessaging, adminController.testPlatformEmail);
router.post('/notifications/test-whatsapp', limiters.outboundMessaging, adminController.testPlatformWhatsapp);
// TODO(security): Enforce CSRF synchronizer token when global CSRF middleware is enabled
router.post('/notifications/whatsapp-webhook/rotate', adminController.rotatePlatformWhatsappWebhook);

// Platform Analytics (traffic, tenant usage, billing & payment exports)
router.get('/analytics', analyticsController.index);
router.get('/analytics/export', analyticsController.export);

// System Error Diagnostics
router.get('/error-logs', auditController.errorLogs);

export default router;
