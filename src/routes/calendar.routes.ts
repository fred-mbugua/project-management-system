// ══════════════════════════════════════════════════════════════════════
// Calendar Routes
// ══════════════════════════════════════════════════════════════════════

import { Router } from 'express';
import calendarController from '../controllers/CalendarController';
import { requireAuth } from '../middleware/auth';
import { resolveTenant } from '../middleware/tenant';
import { requireModuleAccess } from '../middleware/rbac';

const router = Router();

router.use(requireAuth, resolveTenant);

router.get('/', requireModuleAccess('calendar', 'view'), calendarController.index);
router.get('/api/events', requireModuleAccess('calendar', 'view'), calendarController.apiEvents);
router.post('/events', requireModuleAccess('calendar', 'manage'), calendarController.createEvent);
router.post('/events/:id/delete', requireModuleAccess('calendar', 'manage'), calendarController.deleteEvent);

// Universal .ics exports & revocable feed management
router.get('/export.ics', requireModuleAccess('calendar', 'view'), calendarController.exportFullIcs);
router.get('/events/:type/:id/export.ics', requireModuleAccess('calendar', 'view'), calendarController.exportSingleEventIcs);
router.post('/integrations/ical/rotate', requireModuleAccess('calendar', 'view'), calendarController.rotateIcalToken);
router.post('/integrations/ical/preferences', requireModuleAccess('calendar', 'view'), calendarController.updateIcalPreferences);

// Direct Google Calendar OAuth 2.0 & Push Sync
router.get('/integrations/google/connect', requireModuleAccess('calendar', 'view'), calendarController.connectGoogleCalendar);
router.get('/integrations/google/callback', requireModuleAccess('calendar', 'view'), calendarController.googleCalendarCallback);
router.post('/integrations/google/sync', requireModuleAccess('calendar', 'view'), calendarController.syncGoogleCalendar);
router.post('/integrations/google/disconnect', requireModuleAccess('calendar', 'view'), calendarController.disconnectGoogleCalendar);

export default router;
