// ══════════════════════════════════════════════════════════════════════
// Calendar Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { CalendarService } from '../services/calendar.service';
import { CalendarIntegrationService } from '../services/calendarIntegration.service';
import { hasModulePermission } from '../middleware/rbac';
import ActionLogService from '../services/actionLog.service';
import { AuditAction } from '../models/types';
import logger from '../utils/logger';

const calLogger = logger.child('CalendarController');

function parseDateParam(raw: any, fallback: Date): Date {
  if (!raw) return fallback;
  const dt = new Date(String(raw));
  return isNaN(dt.getTime()) ? fallback : dt;
}

export class CalendarController {
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const isSuper = req.user?.role === 'SUPER_ADMIN';
      const tenantId = req.tenantId;
      if (!tenantId && !isSuper) {
        res.redirect('/auth/login');
        return;
      }

      const now = new Date();
      const rangeStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const rangeEnd = new Date(now.getFullYear(), now.getMonth() + 3, 0, 23, 59, 59);

      const [events, lookups, integrations] = await Promise.all([
        CalendarService.getTimelineEvents({
          user: req.user,
          tenantId,
          startDate: rangeStart,
          endDate: rangeEnd,
        }),
        CalendarService.getFormLookups(req.user, tenantId),
        tenantId && req.user?.id
          ? CalendarIntegrationService.getIntegrationsStatus({ tenantId, userId: req.user.id })
          : Promise.resolve(null),
      ]);

      const metrics = CalendarService.computeSummaryMetrics(events, now);
      const canManageCalendar = hasModulePermission(req.user, 'calendar', 'manage');

      res.render('pages/calendar/index', {
        title: 'Operations calendar',
        events,
        metrics,
        clients: lookups.clients,
        projects: lookups.projects,
        integrations,
        canManageCalendar,
      });
    } catch (error) {
      calLogger.error('Failed to load calendar page', { error: String(error) });
      next(error);
    }
  };

  apiEvents = async (req: Request, res: Response): Promise<void> => {
    try {
      const now = new Date();
      const defaultStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const defaultEnd = new Date(now.getFullYear(), now.getMonth() + 2, 0, 23, 59, 59);
      const startDate = parseDateParam(req.query.start, defaultStart);
      let endDate = parseDateParam(req.query.end, defaultEnd);

      // Enforce valid ascending date window capped at 400 days (covers full leap year + padding safely)
      const MAX_SPAN_MS = 400 * 24 * 60 * 60 * 1000;
      if (endDate.getTime() < startDate.getTime()) {
        endDate = new Date(startDate.getTime() + 31 * 24 * 60 * 60 * 1000);
      } else if (endDate.getTime() - startDate.getTime() > MAX_SPAN_MS) {
        endDate = new Date(startDate.getTime() + MAX_SPAN_MS);
      }

      const events = await CalendarService.getTimelineEvents({
        user: req.user,
        tenantId: req.tenantId,
        startDate,
        endDate,
      });

      const coversToday = startDate.getTime() <= now.getTime() && endDate.getTime() >= now.getTime();
      const metrics = coversToday ? CalendarService.computeSummaryMetrics(events, now) : null;
      res.json({
        success: true,
        metrics,
        events: events.map((ev) => ({
          ...ev,
          dateIso: ev.date.toISOString(),
          endDateIso: ev.endDate ? ev.endDate.toISOString() : null,
        })),
      });
    } catch (error: any) {
      calLogger.error('Failed to fetch calendar API events', { error: error?.message });
      res.status(500).json({ success: false, message: 'Failed to load calendar events.' });
    }
  };

  createEvent = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId || !req.user?.id) {
        res.status(401).json({ success: false, message: 'Authentication required.' });
        return;
      }

      const outcome = await CalendarService.createCustomEvent({
        tenantId,
        userId: req.user.id,
        body: req.body || {},
      });

      if (!outcome.success) {
        res.status(400).json({ success: false, message: outcome.error });
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.CREATE,
        entityType: 'CALENDAR_EVENT',
        entityId: outcome.event.id,
        description: `Scheduled calendar event "${outcome.event.title}"`,
      });

      res.status(201).json({ success: true, event: outcome.event, message: 'Event added to calendar.' });
    } catch (error: any) {
      calLogger.error('Failed to create calendar event', { error: error?.message });
      res.status(500).json({ success: false, message: 'Failed to save event.' });
    }
  };

  deleteEvent = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.status(401).json({ success: false, message: 'Authentication required.' });
        return;
      }

      const deleted = await CalendarService.deleteCustomEvent(String(req.params.id), tenantId);
      if (!deleted) {
        res.status(404).json({ success: false, message: 'Event not found.' });
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.DELETE,
        entityType: 'CALENDAR_EVENT',
        entityId: String(req.params.id),
        description: 'Deleted custom calendar event',
      });

      res.json({ success: true, message: 'Event removed from calendar.' });
    } catch (error: any) {
      calLogger.error('Failed to delete calendar event', { error: error?.message });
      res.status(500).json({ success: false, message: 'Failed to delete event.' });
    }
  };

  exportFullIcs = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ics = await CalendarIntegrationService.generateUserExportIcs({
        user: req.user,
        tenantId: req.tenantId,
        tenantName: req.tenant?.name,
      });
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="operations-calendar.ics"');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(ics);
    } catch (error) {
      calLogger.error('Failed to export full .ics calendar', { error: String(error) });
      next(error);
    }
  };

  exportSingleEventIcs = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await CalendarIntegrationService.generateSingleEventIcs({
        user: req.user,
        tenantId: req.tenantId,
        type: String(req.params.type || ''),
        id: String(req.params.id || ''),
      });
      if (!result.found || !result.ics) {
        res.status(404).send('Event not found');
        return;
      }
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename || 'event.ics'}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(result.ics);
    } catch (error) {
      calLogger.error('Failed to export single event .ics', { error: String(error) });
      next(error);
    }
  };

  publicIcsFeed = async (req: Request, res: Response): Promise<void> => {
    try {
      const rawToken = String(req.params.token || '').replace(/\.ics$/i, '');
      const result = await CalendarIntegrationService.generateFeedIcsByToken(rawToken);
      if (!result.found || !result.ics) {
        res.status(404).type('text/plain').send('Calendar feed not found or revoked.');
        return;
      }
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(result.ics);
    } catch (error: any) {
      calLogger.error('Public iCal feed error', { error: error?.message });
      res.status(500).type('text/plain').send('Unable to generate calendar feed.');
    }
  };

  rotateIcalToken = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId || !req.user?.id) {
        res.status(401).json({ success: false, message: 'Authentication required.' });
        return;
      }
      const urls = await CalendarIntegrationService.rotateFeedToken(tenantId, req.user.id);
      res.json({
        success: true,
        ...urls,
        message: 'Calendar feed URL regenerated. Previously shared links have been revoked.',
      });
    } catch (error: any) {
      calLogger.error('Failed to rotate iCal token', { error: error?.message });
      res.status(500).json({ success: false, message: 'Failed to regenerate calendar feed URL.' });
    }
  };

  updateIcalPreferences = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId || !req.user?.id) {
        res.status(401).json({ success: false, message: 'Authentication required.' });
        return;
      }
      const feed = await CalendarIntegrationService.updateFeedPreferences(tenantId, req.user.id, req.body || {});
      res.json({ success: true, feed, message: 'iCal feed preferences updated.' });
    } catch (error: any) {
      calLogger.error('Failed to update iCal preferences', { error: error?.message });
      res.status(500).json({ success: false, message: 'Failed to update feed preferences.' });
    }
  };

  connectGoogleCalendar = async (req: Request, res: Response): Promise<void> => {
    try {
      const prepared = await CalendarIntegrationService.prepareGoogleCalendarConnect();
      if (!prepared.configured || !prepared.authUrl || !prepared.oauthSession) {
        req.flash(
          'warning',
          'Google OAuth is not configured by the platform administrator yet. You can still subscribe using the iCal feed URL.'
        );
        res.redirect('/calendar');
        return;
      }
      (req.session as any).googleCalendarOauth = prepared.oauthSession;
      req.session.save(() => {
        res.redirect(prepared.authUrl!);
      });
    } catch (error: any) {
      calLogger.error('Failed to start Google Calendar OAuth', { error: error?.message });
      req.flash('error', 'Could not start Google Calendar connection.');
      res.redirect('/calendar');
    }
  };

  googleCalendarCallback = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId || !req.user?.id) {
        res.redirect('/auth/login');
        return;
      }
      const oauthSession = (req.session as any).googleCalendarOauth;
      delete (req.session as any).googleCalendarOauth;

      const outcome = await CalendarIntegrationService.completeGoogleCalendarCallback({
        tenantId,
        userId: req.user.id,
        oauthSession,
        returnedState: String(req.query.state || ''),
        code: String(req.query.code || ''),
        oauthError: String(req.query.error || ''),
      });

      if (!outcome.success) {
        req.flash('error', outcome.error || 'Could not connect Google Calendar.');
        res.redirect('/calendar');
        return;
      }

      req.flash(
        'success',
        `Google Calendar connected${outcome.email ? ` (${outcome.email})` : ''}. Click "Sync Google Calendar" to push upcoming deadlines.`
      );
      res.redirect('/calendar');
    } catch (error: any) {
      calLogger.error('Google Calendar OAuth callback error', { error: error?.message });
      req.flash('error', 'Failed to complete Google Calendar authorization.');
      res.redirect('/calendar');
    }
  };

  syncGoogleCalendar = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId || !req.user?.id) {
        res.status(401).json({ success: false, message: 'Authentication required.' });
        return;
      }
      const outcome = await CalendarIntegrationService.syncToGoogleCalendar({
        tenantId,
        user: req.user,
      });
      res.status(outcome.success ? 200 : 400).json(outcome);
    } catch (error: any) {
      calLogger.error('Google Calendar sync failed', { error: error?.message });
      res.status(500).json({ success: false, message: 'Google Calendar sync failed.' });
    }
  };

  disconnectGoogleCalendar = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId || !req.user?.id) {
        res.status(401).json({ success: false, message: 'Authentication required.' });
        return;
      }
      await CalendarIntegrationService.disconnectGoogleCalendar(tenantId, req.user.id);
      res.json({ success: true, message: 'Google Calendar disconnected.' });
    } catch (error: any) {
      calLogger.error('Failed to disconnect Google Calendar', { error: error?.message });
      res.status(500).json({ success: false, message: 'Failed to disconnect Google Calendar.' });
    }
  };
}

export default new CalendarController();
