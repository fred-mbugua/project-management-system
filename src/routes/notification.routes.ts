import { Router } from 'express';
import notificationController from '../controllers/NotificationController';
import { requireAuth } from '../middleware/auth';
import { limiters } from '../middleware/rateLimit';

const router = Router();

// Notifications are personal to the signed-in user
router.use(requireAuth);

// Inbox & settings page
router.get('/', notificationController.showInbox);

// JSON feed for the navbar bell and the inbox page
router.get('/feed', notificationController.feed);
router.get('/unread-count', notificationController.unreadCount);
router.post('/read-all', notificationController.markAllRead);
router.post('/clear-read', notificationController.clearRead);
router.post('/:id/read', notificationController.markRead);
router.post('/:id/delete', notificationController.remove);

// Preferences
router.get('/preferences', notificationController.getPreferences);
router.post('/preferences', notificationController.updatePreferences);
router.post('/email-preferences', notificationController.updateEmailPreferences);

// Firebase Cloud Messaging device registration
router.get('/push-config', notificationController.pushConfig);
router.post('/devices', notificationController.registerDevice);
router.post('/devices/remove', notificationController.unregisterDevice);
router.post('/test', limiters.outboundMessaging, notificationController.sendTest);

export default router;
