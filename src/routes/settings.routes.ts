import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import settingsController from '../controllers/SettingsController';
import smsSettingsController from '../controllers/SmsSettingsController';
import { requireAuth } from '../middleware/auth';
import { resolveTenant } from '../middleware/tenant';
import { requireModuleAccess } from '../middleware/rbac';
import { uploadLogo, verifyUpload } from '../middleware/upload';
import { limiters } from '../middleware/rateLimit';

const router = Router();

router.use(requireAuth, resolveTenant);

router.get('/', requireModuleAccess('settings', 'view'), settingsController.index);

// SMS messaging (own gateway or paid platform SMS)
router.get('/sms', requireModuleAccess('settings', 'view'), smsSettingsController.index);
router.post('/sms', requireModuleAccess('settings', 'manage'), smsSettingsController.update);
router.post('/sms/test', limiters.outboundMessaging, requireModuleAccess('settings', 'manage'), smsSettingsController.test);

// Safe Multer upload middleware with flash error reporting
const handleLogoUpload = (req: Request, res: Response, next: NextFunction) => {
  uploadLogo.single('logo')(req, res, (err: any) => {
    if (err) {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          req.flash('error', 'Uploaded logo exceeds the 5MB size limit. Please choose a smaller image.');
          return res.redirect('/settings');
        }
        req.flash('error', `Upload error: ${err.message}`);
        return res.redirect('/settings');
      }
      req.flash('error', err.message || 'Failed to upload logo.');
      return res.redirect('/settings');
    }
    if (!req.body) {
      req.body = {};
    }
    next();
  });
};

router.post('/', requireModuleAccess('settings', 'manage'), handleLogoUpload, verifyUpload('image', () => '/settings'), settingsController.update);
router.post('/test-payment', requireModuleAccess('settings', 'manage'), settingsController.testPaymentConfig);
router.post('/register-c2b', requireModuleAccess('settings', 'manage'), settingsController.registerC2bUrls);
router.post('/etims/activate', requireModuleAccess('settings', 'manage'), settingsController.activateEtims);
router.post('/etims/disconnect', requireModuleAccess('settings', 'manage'), settingsController.disconnectEtims);
router.post('/test-email', limiters.outboundMessaging, requireModuleAccess('settings', 'manage'), settingsController.testEmailConfig);
router.post('/test-whatsapp', limiters.outboundMessaging, requireModuleAccess('settings', 'manage'), settingsController.testWhatsappConfig);
// TODO(security): Enforce CSRF synchronizer token when global CSRF middleware is enabled
router.post('/whatsapp-webhook/rotate', requireModuleAccess('settings', 'manage'), settingsController.rotateWhatsappWebhook);

export default router;
